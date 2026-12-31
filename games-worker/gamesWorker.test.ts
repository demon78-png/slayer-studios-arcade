import { beforeEach, describe, expect, it } from 'vitest';
import {
  buildGameDeliveryCsp,
  parseAllowedOrigins,
  PROVISIONAL_LIMITS,
  validateGamesWorkerConfig,
} from './src/config';
import {
  abortPublishOperation,
  acquirePublishLock,
  confirmPublishOperation,
  confirmUnpublishOperation,
  getBuild,
  getPublishLock,
  getPublishState,
  listPublishOperations,
  markOperationAmbiguous,
  reserveDailyBuildQuota,
  utcDayKey,
} from './src/d1Store';
import {
  checkIsAdminDetailed,
  JWK_REFRESH_COOLDOWN_MS,
  resetJwkCacheForTesting,
  verifyFirebaseIdToken,
} from './src/firebaseAuth';
import { commitGamePublishUpdate, readGameDocument } from './src/firestoreClient';
import { signPreviewToken, verifyPreviewToken } from './src/previewToken';
import {
  normalizeAndValidateGamePath,
  putImmutableVerifiedObject,
  validateMagicBytes,
  validateMimeForExtension,
} from './src/r2Store';
import { handleGamesWorkerRequest } from './src/router';
import type {
  D1DatabaseLike,
  D1PreparedStatementLike,
  D1RunResult,
  GameBuildFileRow,
  GameBuildRow,
  GameDeliveryStatus,
  GameIdempotencyRow,
  GamePublishLockRow,
  GamePublishOperationRow,
  GamePublishStateRow,
  GamesWorkerEnv,
  R2BucketLike,
  R2ObjectBodyLike,
  R2ObjectLike,
  R2PutOptionsLike,
} from './src/types';

const TEST_PROJECT = 'slayer-studio-arcade';
const TEST_ORIGIN = 'https://demon78-png.github.io';
const TEST_PREVIEW_SECRET = 'test-preview-secret-must-be-at-least-32-bytes-long!';
const TEST_OWNER_EMAIL = 'owner@example.test';
const BASE_NOW_MS = Date.parse('2026-12-30T12:00:00.000Z');
const BASE_NOW_SEC = Math.floor(BASE_NOW_MS / 1000);
const VALID_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);
const VALID_WASM = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
const VALID_HTML = new TextEncoder().encode('<!doctype html><html><body>Game</body></html>');
const SVG_PAYLOAD = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>');

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i] ?? 0);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const buf = new Uint8Array(bytes.byteLength);
  buf.set(bytes);
  const digest = await crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function streamFromBytes(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

function erroringStream(firstChunk: Uint8Array, errorMessage: string): ReadableStream<Uint8Array> {
  let sent = false;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (!sent) {
        sent = true;
        controller.enqueue(firstChunk);
        return;
      }
      controller.error(new Error(errorMessage));
    },
  });
}

async function generateTestKeyPair(kid = 'test-kid-1'): Promise<{
  publicJwk: JsonWebKey & { kid: string };
  privateKey: CryptoKey;
}> {
  const pair = (await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair;
  const pub = (await crypto.subtle.exportKey('jwk', pair.publicKey)) as JsonWebKey;
  return {
    publicJwk: { ...pub, kid, alg: 'RS256', use: 'sig' },
    privateKey: pair.privateKey,
  };
}

async function signJwt(
  privateKey: CryptoKey,
  payload: Record<string, unknown>,
  header: Record<string, unknown> = { alg: 'RS256', typ: 'JWT', kid: 'test-kid-1' },
): Promise<string> {
  const enc = new TextEncoder();
  const h = toBase64Url(enc.encode(JSON.stringify(header)));
  const p = toBase64Url(enc.encode(JSON.stringify(payload)));
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', privateKey, enc.encode(`${h}.${p}`));
  return `${h}.${p}.${toBase64Url(new Uint8Array(sig))}`;
}

interface QuotaRow {
  quota_date: string;
  scope: 'global' | 'user';
  subject_id: string;
  build_count: number;
  byte_count: number;
  updated_at: string;
}

class InMemoryGamesD1 implements D1DatabaseLike {
  states = new Map<string, GamePublishStateRow>();
  locks = new Map<string, GamePublishLockRow>();
  operations = new Map<string, GamePublishOperationRow>();
  builds = new Map<string, GameBuildRow>();
  files = new Map<string, GameBuildFileRow>();
  idempotency = new Map<string, GameIdempotencyRow>();
  quotas = new Map<string, QuotaRow>();

  private opKey(gameId: string, token: number): string {
    return `${gameId}::${token}`;
  }
  private fileKey(buildId: string, path: string): string {
    return `${buildId}::${path}`;
  }
  private quotaKey(date: string, scope: string, subject: string): string {
    return `${date}::${scope}::${subject}`;
  }

  prepare(query: string): D1PreparedStatementLike {
    const db = this;
    const normalized = query.replace(/\s+/g, ' ').trim();
    let params: unknown[] = [];

    const stmt: D1PreparedStatementLike = {
      bind(...values: unknown[]) {
        params = values;
        return stmt;
      },
      async first<T = Record<string, unknown>>(): Promise<T | null> {
        return db.execFirst(normalized, params) as T | null;
      },
      async all<T = Record<string, unknown>>(): Promise<{ success: boolean; results?: T[] }> {
        return { success: true, results: db.execAll(normalized, params) as T[] };
      },
      async run(): Promise<D1RunResult> {
        return db.execRun(normalized, params);
      },
    };
    return stmt;
  }

  async batch(statements: D1PreparedStatementLike[]): Promise<D1RunResult[]> {
    const results: D1RunResult[] = [];
    for (const stmt of statements) {
      results.push(await stmt.run());
    }
    return results;
  }

  private execFirst(sql: string, p: unknown[]): unknown {
    if (sql.startsWith('SELECT game_id, last_fencing_token, active_build_id')) {
      return this.states.get(String(p[0])) ?? null;
    }
    if (sql.startsWith('SELECT game_id, fencing_token, idempotency_key, operation_type, target_build_id')) {
      return this.locks.get(String(p[0])) ?? null;
    }
    if (sql.startsWith('SELECT idempotency_key, game_id, operation_type, fencing_token')) {
      return this.idempotency.get(String(p[0])) ?? null;
    }
    if (sql.startsWith('SELECT game_id, fencing_token, idempotency_key, build_id')) {
      const idempKey = String(p[0]);
      for (const op of this.operations.values()) {
        if (op.idempotency_key === idempKey) {
          return { ...op };
        }
      }
      return null;
    }
    if (sql.startsWith('SELECT build_id, game_id, storage_prefix, entry_point')) {
      const b = this.builds.get(String(p[1]));
      return b && b.game_id === String(p[0]) ? { ...b } : null;
    }
    if (sql.startsWith('SELECT build_id, path, object_key, content_type')) {
      const f = this.files.get(this.fileKey(String(p[0]), String(p[1])));
      return f ? { ...f } : null;
    }
    if (sql.startsWith('SELECT COUNT(*) AS remaining FROM game_build_files')) {
      const buildId = String(p[0]);
      let remaining = 0;
      for (const f of this.files.values()) {
        if (f.build_id === buildId && f.uploaded_at === null) {
          remaining++;
        }
      }
      return { remaining };
    }
    if (sql.includes('FROM game_publish_state s JOIN game_builds b')) {
      const [gameId, buildId, path] = p as [string, string, string];
      const s = this.states.get(gameId);
      if (!s || s.status !== 'published' || s.active_build_id !== buildId) return null;
      const b = this.builds.get(buildId);
      if (!b || b.game_id !== gameId || b.status !== 'published') return null;
      const f = this.files.get(this.fileKey(buildId, path));
      if (!f || f.uploaded_at === null) return null;
      return { ...f };
    }
    if (sql.includes('FROM game_builds b JOIN game_build_files f')) {
      const [gameId, buildId, path] = p as [string, string, string];
      const b = this.builds.get(buildId);
      if (!b || b.game_id !== gameId) return null;
      if (!['ready', 'published', 'archived', 'unpublished'].includes(b.status)) return null;
      const f = this.files.get(this.fileKey(buildId, path));
      if (!f || f.uploaded_at === null) return null;
      return { ...f };
    }
    throw new Error(`Unhandled execFirst SQL: ${sql}`);
  }

  private execAll(sql: string, p: unknown[]): unknown[] {
    if (sql.includes('FROM game_publish_operations WHERE game_id = ?')) {
      const gameId = String(p[0]);
      return Array.from(this.operations.values())
        .filter((op) => op.game_id === gameId)
        .sort((a, b) => a.fencing_token - b.fencing_token)
        .map((op) => ({ ...op }));
    }
    throw new Error(`Unhandled execAll SQL: ${sql}`);
  }

  private execRun(sql: string, p: unknown[]): D1RunResult {
    if (sql.startsWith('INSERT OR IGNORE INTO game_publish_state')) {
      const [gameId, nowIso] = p as [string, string];
      if (!this.states.has(gameId)) {
        this.states.set(gameId, {
          game_id: gameId,
          last_fencing_token: 0,
          active_build_id: null,
          status: 'draft',
          firestore_update_time: null,
          updated_at: nowIso,
        });
        return { success: true, meta: { changes: 1 } };
      }
      return { success: true, meta: { changes: 0 } };
    }
    if (sql.startsWith('UPDATE game_publish_state SET last_fencing_token = last_fencing_token + 1')) {
      const [nowIso, gameId] = p as [string, string, string];
      const s = this.states.get(gameId);
      if (!s || this.locks.has(gameId)) {
        return { success: true, meta: { changes: 0 } };
      }
      s.last_fencing_token += 1;
      s.updated_at = nowIso;
      return { success: true, meta: { changes: 1 } };
    }
    if (sql.startsWith('INSERT INTO game_publish_locks')) {
      // Matches hardened SELECT ... active_build_id, status ... FROM game_publish_state
      const [idempotencyKey, opType, targetBuildId, lockedBy, lockAcquiredAt, lockExpiresAt, gameId] =
        p as [string, 'publish' | 'unpublish' | 'rollback', string | null, string, string, string, string, string];
      if (this.locks.has(gameId)) {
        return { success: true, meta: { changes: 0 } };
      }
      const s = this.states.get(gameId);
      if (!s) return { success: true, meta: { changes: 0 } };
      for (const l of this.locks.values()) {
        if (l.game_id === gameId && l.fencing_token === s.last_fencing_token) {
          throw new Error('UNIQUE constraint failed: game_publish_locks.game_id, fencing_token');
        }
        if (l.idempotency_key === idempotencyKey) {
          throw new Error('UNIQUE constraint failed: game_publish_locks.idempotency_key');
        }
      }
      this.locks.set(gameId, {
        game_id: gameId,
        fencing_token: s.last_fencing_token,
        idempotency_key: idempotencyKey,
        operation_type: opType,
        target_build_id: targetBuildId,
        previous_build_id: s.active_build_id,
        previous_status: s.status,
        locked_by: lockedBy,
        lock_acquired_at: lockAcquiredAt,
        lock_expires_at: lockExpiresAt,
      });
      return { success: true, meta: { changes: 1 } };
    }
    if (sql.startsWith('INSERT INTO game_publish_operations')) {
      const [gameId, idempKey] = p as [string, string];
      const lock = this.locks.get(gameId);
      if (!lock || lock.idempotency_key !== idempKey) {
        return { success: true, meta: { changes: 0 } };
      }
      const k = this.opKey(gameId, lock.fencing_token);
      if (this.operations.has(k)) {
        throw new Error('UNIQUE constraint failed: game_publish_operations.game_id, fencing_token');
      }
      this.operations.set(k, {
        game_id: gameId,
        fencing_token: lock.fencing_token,
        idempotency_key: lock.idempotency_key,
        build_id: lock.target_build_id,
        previous_build_id: lock.previous_build_id,
        operation_type: lock.operation_type,
        outcome: 'pending',
        actor_uid: lock.locked_by,
        firestore_update_time: null,
        last_error: null,
        created_at: lock.lock_acquired_at,
        completed_at: null,
      });
      return { success: true, meta: { changes: 1 } };
    }
    if (sql.startsWith('INSERT INTO game_idempotency_keys')) {
      const [gameId, idempKey] = p as [string, string];
      const lock = this.locks.get(gameId);
      if (!lock || lock.idempotency_key !== idempKey) {
        return { success: true, meta: { changes: 0 } };
      }
      this.idempotency.set(idempKey, {
        idempotency_key: idempKey,
        game_id: gameId,
        operation_type: lock.operation_type,
        fencing_token: lock.fencing_token,
        status: 'pending',
        response_status: null,
        response_json: null,
        created_at: lock.lock_acquired_at,
        updated_at: lock.lock_acquired_at,
      });
      return { success: true, meta: { changes: 1 } };
    }
    if (sql.startsWith("UPDATE game_publish_operations SET outcome = 'ambiguous'")) {
      const [reason, gameId, token, idempKey] = p as [string, string, number, string];
      const op = this.operations.get(this.opKey(gameId, token));
      if (!op || op.idempotency_key !== idempKey) return { success: true, meta: { changes: 0 } };
      op.outcome = 'ambiguous';
      op.last_error = reason;
      return { success: true, meta: { changes: 1 } };
    }
    if (sql.startsWith("UPDATE game_publish_state SET status = 'reconciling'")) {
      const [nowIso, gameId, token, lGame, lToken, lIdemp] = p as [
        string,
        string,
        number,
        string,
        number,
        string,
      ];
      const lock = this.locks.get(lGame);
      if (!lock || lock.fencing_token !== lToken || lock.idempotency_key !== lIdemp) {
        return { success: true, meta: { changes: 0 } };
      }
      const s = this.states.get(gameId);
      if (!s || s.last_fencing_token !== token) return { success: true, meta: { changes: 0 } };
      s.status = 'reconciling';
      s.updated_at = nowIso;
      return { success: true, meta: { changes: 1 } };
    }
    if (sql.startsWith('UPDATE game_publish_operations SET outcome = ?, firestore_update_time = ?')) {
      const [outcome, updateTime, nowIso, gameId, token, idempKey, lGame, lToken, lIdemp] = p as [
        GamePublishOperationRow['outcome'],
        string | null,
        string,
        string,
        number,
        string,
        string,
        number,
        string,
      ];
      const lock = this.locks.get(lGame);
      if (!lock || lock.fencing_token !== lToken || lock.idempotency_key !== lIdemp) {
        return { success: true, meta: { changes: 0 } };
      }
      const op = this.operations.get(this.opKey(gameId, token));
      if (!op || op.idempotency_key !== idempKey) return { success: true, meta: { changes: 0 } };
      op.outcome = outcome;
      op.firestore_update_time = updateTime;
      op.completed_at = nowIso;
      return { success: true, meta: { changes: 1 } };
    }
    if (sql.startsWith('UPDATE game_publish_operations SET outcome = ?, last_error = ?')) {
      const [outcome, reason, nowIso, gameId, token, idempKey, lGame, lToken, lIdemp] = p as [
        GamePublishOperationRow['outcome'],
        string,
        string,
        string,
        number,
        string,
        string,
        number,
        string,
      ];
      const lock = this.locks.get(lGame);
      if (!lock || lock.fencing_token !== lToken || lock.idempotency_key !== lIdemp) {
        return { success: true, meta: { changes: 0 } };
      }
      const op = this.operations.get(this.opKey(gameId, token));
      if (!op || op.idempotency_key !== idempKey) return { success: true, meta: { changes: 0 } };
      op.outcome = outcome;
      op.last_error = reason;
      op.completed_at = nowIso;
      return { success: true, meta: { changes: 1 } };
    }
    if (sql.startsWith("UPDATE game_builds SET status = 'archived'")) {
      const [gameId, prevBuildId, targetBuildId, lGame, lToken, lIdemp] = p as [
        string,
        string,
        string,
        string,
        number,
        string,
      ];
      const lock = this.locks.get(lGame);
      if (!lock || lock.fencing_token !== lToken || lock.idempotency_key !== lIdemp) {
        return { success: true, meta: { changes: 0 } };
      }
      const b = this.builds.get(prevBuildId);
      if (!b || b.game_id !== gameId || prevBuildId === targetBuildId || b.status !== 'published') {
        return { success: true, meta: { changes: 0 } };
      }
      b.status = 'archived';
      return { success: true, meta: { changes: 1 } };
    }
    if (sql.startsWith("UPDATE game_builds SET status = 'published'")) {
      const [token, nowIso, gameId, buildId, lGame, lToken, lIdemp] = p as [
        number,
        string,
        string,
        string,
        string,
        number,
        string,
      ];
      const lock = this.locks.get(lGame);
      if (!lock || lock.fencing_token !== lToken || lock.idempotency_key !== lIdemp) {
        return { success: true, meta: { changes: 0 } };
      }
      const b = this.builds.get(buildId);
      if (
        !b ||
        b.game_id !== gameId ||
        !['ready', 'archived', 'unpublished', 'published'].includes(b.status)
      ) {
        return { success: true, meta: { changes: 0 } };
      }
      b.status = 'published';
      b.publish_fencing_token = token;
      b.published_at = nowIso;
      return { success: true, meta: { changes: 1 } };
    }
    if (sql.startsWith("UPDATE game_builds SET status = 'unpublished'")) {
      const [gameId, prevBuildId, lGame, lToken, lIdemp] = p as [string, string, string, number, string];
      const lock = this.locks.get(lGame);
      if (!lock || lock.fencing_token !== lToken || lock.idempotency_key !== lIdemp) {
        return { success: true, meta: { changes: 0 } };
      }
      const b = this.builds.get(prevBuildId);
      if (!b || b.game_id !== gameId) return { success: true, meta: { changes: 0 } };
      b.status = 'unpublished';
      return { success: true, meta: { changes: 1 } };
    }
    if (sql.startsWith("UPDATE game_publish_state SET active_build_id = ?, status = 'published'")) {
      const [targetBuildId, updateTime, nowIso, gameId, lGame, lToken, lIdemp] = p as [
        string,
        string | null,
        string,
        string,
        string,
        number,
        string,
      ];
      const lock = this.locks.get(lGame);
      if (!lock || lock.fencing_token !== lToken || lock.idempotency_key !== lIdemp) {
        return { success: true, meta: { changes: 0 } };
      }
      const s = this.states.get(gameId);
      if (!s) return { success: true, meta: { changes: 0 } };
      s.active_build_id = targetBuildId;
      s.status = 'published';
      s.firestore_update_time = updateTime;
      s.updated_at = nowIso;
      return { success: true, meta: { changes: 1 } };
    }
    if (sql.startsWith("UPDATE game_publish_state SET active_build_id = NULL, status = 'unpublished'")) {
      const [updateTime, nowIso, gameId, lGame, lToken, lIdemp] = p as [
        string | null,
        string,
        string,
        string,
        number,
        string,
      ];
      const lock = this.locks.get(lGame);
      if (!lock || lock.fencing_token !== lToken || lock.idempotency_key !== lIdemp) {
        return { success: true, meta: { changes: 0 } };
      }
      const s = this.states.get(gameId);
      if (!s) return { success: true, meta: { changes: 0 } };
      s.active_build_id = null;
      s.status = 'unpublished';
      s.firestore_update_time = updateTime;
      s.updated_at = nowIso;
      return { success: true, meta: { changes: 1 } };
    }
    if (sql.startsWith('UPDATE game_publish_state SET status = ?, updated_at = ?')) {
      const [status, nowIso, gameId, lGame, lToken, lIdemp] = p as [
        GameDeliveryStatus,
        string,
        string,
        string,
        number,
        string,
      ];
      const lock = this.locks.get(lGame);
      if (!lock || lock.fencing_token !== lToken || lock.idempotency_key !== lIdemp) {
        return { success: true, meta: { changes: 0 } };
      }
      const s = this.states.get(gameId);
      if (!s) return { success: true, meta: { changes: 0 } };
      s.status = status;
      s.updated_at = nowIso;
      return { success: true, meta: { changes: 1 } };
    }
    if (sql.startsWith('UPDATE game_idempotency_keys SET status =')) {
      const isCompleted = sql.includes("'completed'");
      const [respStatus, respJson, nowIso, idempKey, gameId, token] = p as [
        number,
        string,
        string,
        string,
        string,
        number,
      ];
      const row = this.idempotency.get(idempKey);
      if (!row || row.game_id !== gameId || row.fencing_token !== token) {
        return { success: true, meta: { changes: 0 } };
      }
      row.status = isCompleted ? 'completed' : 'failed';
      row.response_status = respStatus;
      row.response_json = respJson;
      row.updated_at = nowIso;
      return { success: true, meta: { changes: 1 } };
    }
    if (sql.startsWith('DELETE FROM game_publish_locks')) {
      const [gameId, token, idempKey] = p as [string, number, string];
      const lock = this.locks.get(gameId);
      if (!lock || lock.fencing_token !== token || lock.idempotency_key !== idempKey) {
        return { success: true, meta: { changes: 0 } };
      }
      this.locks.delete(gameId);
      return { success: true, meta: { changes: 1 } };
    }
    if (sql.startsWith('INSERT OR IGNORE INTO game_quotas (quota_date, scope, subject_id')) {
      const isGlobal = sql.includes("'global'");
      if (isGlobal) {
        const [date, nowIso] = p as [string, string];
        const k = this.quotaKey(date, 'global', '__global__');
        if (!this.quotas.has(k)) {
          this.quotas.set(k, {
            quota_date: date,
            scope: 'global',
            subject_id: '__global__',
            build_count: 0,
            byte_count: 0,
            updated_at: nowIso,
          });
          return { success: true, meta: { changes: 1 } };
        }
        return { success: true, meta: { changes: 0 } };
      }
      const [date, userId, nowIso] = p as [string, string, string];
      const k = this.quotaKey(date, 'user', userId);
      if (!this.quotas.has(k)) {
        this.quotas.set(k, {
          quota_date: date,
          scope: 'user',
          subject_id: userId,
          build_count: 0,
          byte_count: 0,
          updated_at: nowIso,
        });
        return { success: true, meta: { changes: 1 } };
      }
      return { success: true, meta: { changes: 0 } };
    }
    if (sql.startsWith('UPDATE game_quotas SET build_count = build_count + 1')) {
      const isGlobal = sql.includes("scope = 'global'");
      if (isGlobal) {
        const [byteSize, nowIso, date, maxBuilds, , maxBytes] = p as [
          number,
          string,
          string,
          number,
          number,
          number,
        ];
        const q = this.quotas.get(this.quotaKey(date, 'global', '__global__'));
        if (!q || q.build_count + 1 > maxBuilds || q.byte_count + byteSize > maxBytes) {
          return { success: true, meta: { changes: 0 } };
        }
        q.build_count += 1;
        q.byte_count += byteSize;
        q.updated_at = nowIso;
        return { success: true, meta: { changes: 1 } };
      }
      const [byteSize, nowIso, date, userId, maxBuilds, , maxBytes] = p as [
        number,
        string,
        string,
        string,
        number,
        number,
        number,
      ];
      const q = this.quotas.get(this.quotaKey(date, 'user', userId));
      if (!q || q.build_count + 1 > maxBuilds || q.byte_count + byteSize > maxBytes) {
        return { success: true, meta: { changes: 0 } };
      }
      q.build_count += 1;
      q.byte_count += byteSize;
      q.updated_at = nowIso;
      return { success: true, meta: { changes: 1 } };
    }
    if (sql.startsWith('INSERT INTO game_builds')) {
      const [
        buildId,
        gameId,
        storagePrefix,
        entryPoint,
        expectedCount,
        expectedBytes,
        createdBy,
        createdAt,
        expiresAt,
      ] = p as [string, string, string, string, number, number, string, string, string];
      this.builds.set(buildId, {
        build_id: buildId,
        game_id: gameId,
        storage_prefix: storagePrefix,
        entry_point: entryPoint,
        status: 'uploading',
        publish_fencing_token: null,
        expected_file_count: expectedCount,
        expected_total_bytes: expectedBytes,
        uploaded_file_count: 0,
        uploaded_total_bytes: 0,
        created_by: createdBy,
        created_at: createdAt,
        finalized_at: null,
        expires_at: expiresAt,
        published_at: null,
      });
      return { success: true, meta: { changes: 1 } };
    }
    if (sql.startsWith('INSERT INTO game_build_files')) {
      const [buildId, path, objectKey, contentType, sizeBytes, sha256] = p as [
        string,
        string,
        string,
        string,
        number,
        string,
      ];
      this.files.set(this.fileKey(buildId, path), {
        build_id: buildId,
        path,
        object_key: objectKey,
        content_type: contentType,
        size_bytes: sizeBytes,
        sha256_hex: sha256,
        etag: null,
        uploaded_at: null,
      });
      return { success: true, meta: { changes: 1 } };
    }
    if (sql.startsWith('UPDATE game_build_files SET etag = ?, uploaded_at = ?')) {
      const [etag, nowIso, buildId, path, activeBuildId, minExpiresAt] = p as [
        string,
        string,
        string,
        string,
        string?,
        string?,
      ];
      if (sql.includes("status = 'uploading' AND expires_at >= ?")) {
        const b = this.builds.get(String(activeBuildId ?? buildId));
        if (!b || b.status !== 'uploading' || b.expires_at < String(minExpiresAt ?? nowIso)) {
          return { success: true, meta: { changes: 0 } };
        }
      }
      const f = this.files.get(this.fileKey(buildId, path));
      if (!f || f.uploaded_at !== null) return { success: true, meta: { changes: 0 } };
      f.etag = etag;
      f.uploaded_at = nowIso;
      return { success: true, meta: { changes: 1 } };
    }
    if (sql.startsWith('UPDATE game_builds SET uploaded_file_count = uploaded_file_count + 1')) {
      const [sizeBytes, buildId, , path, etag, nowIso] = p as [
        number,
        string,
        string,
        string,
        string,
        string,
      ];
      const f = this.files.get(this.fileKey(buildId, path));
      const b = this.builds.get(buildId);
      if (!f || !b || f.etag !== etag || f.uploaded_at !== nowIso) {
        return { success: true, meta: { changes: 0 } };
      }
      b.uploaded_file_count += 1;
      b.uploaded_total_bytes += sizeBytes;
      return { success: true, meta: { changes: 1 } };
    }
    if (sql.startsWith("UPDATE game_builds SET status = 'ready'")) {
      const [nowIso, gameId, buildId] = p as [string, string, string, string?];
      const b = this.builds.get(buildId);
      if (!b || b.game_id !== gameId || b.status !== 'uploading') {
        return { success: true, meta: { changes: 0 } };
      }
      if (
        sql.includes('uploaded_file_count = expected_file_count') &&
        (b.uploaded_file_count !== b.expected_file_count ||
          b.uploaded_total_bytes !== b.expected_total_bytes)
      ) {
        return { success: true, meta: { changes: 0 } };
      }
      if (sql.includes('NOT EXISTS (SELECT 1 FROM game_build_files')) {
        for (const f of this.files.values()) {
          if (f.build_id === buildId && f.uploaded_at === null) {
            return { success: true, meta: { changes: 0 } };
          }
        }
      }
      b.status = 'ready';
      b.finalized_at = nowIso;
      return { success: true, meta: { changes: 1 } };
    }
    throw new Error(`Unhandled execRun SQL: ${sql}`);
  }
}

class InMemoryR2Bucket implements R2BucketLike {
  objects = new Map<string, { bytes: Uint8Array; etag: string; contentType?: string }>();
  deletedKeys: string[] = [];
  putCalls = 0;

  async put(
    key: string,
    value: ReadableStream<Uint8Array> | ArrayBuffer | ArrayBufferView | Blob | string,
    options?: R2PutOptionsLike,
  ): Promise<R2ObjectLike | null> {
    this.putCalls += 1;
    if (options?.onlyIf?.etagDoesNotMatch === '*' && this.objects.has(key)) {
      return null;
    }
    let bytes: Uint8Array;
    if (value instanceof ReadableStream) {
      const reader = value.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      for (;;) {
        const next = await reader.read();
        if (next.done) break;
        chunks.push(next.value);
        total += next.value.byteLength;
      }
      bytes = new Uint8Array(total);
      let off = 0;
      for (const c of chunks) {
        bytes.set(c, off);
        off += c.byteLength;
      }
    } else if (typeof value === 'string') {
      bytes = new TextEncoder().encode(value);
    } else if (value instanceof Blob) {
      bytes = new Uint8Array(await value.arrayBuffer());
    } else if (ArrayBuffer.isView(value)) {
      bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength).slice();
    } else {
      bytes = new Uint8Array(value).slice();
    }

    if (typeof options?.sha256 === 'string') {
      const actual = await sha256Hex(bytes);
      if (actual !== options.sha256.toLowerCase()) {
        throw new Error('R2 checksum mismatch: sha256 digest does not match uploaded content.');
      }
    }

    const etag = `etag_${this.objects.size + 1}`;
    this.objects.set(key, { bytes, etag, contentType: options?.httpMetadata?.contentType });
    return { key, size: bytes.byteLength, etag, httpMetadata: options?.httpMetadata };
  }

  async get(key: string): Promise<R2ObjectBodyLike | null> {
    const obj = this.objects.get(key);
    if (!obj) return null;
    return {
      key,
      size: obj.bytes.byteLength,
      etag: obj.etag,
      httpMetadata: { contentType: obj.contentType },
      body: streamFromBytes(obj.bytes),
    };
  }

  async head(key: string): Promise<R2ObjectLike | null> {
    const obj = this.objects.get(key);
    if (!obj) return null;
    return {
      key,
      size: obj.bytes.byteLength,
      etag: obj.etag,
      httpMetadata: { contentType: obj.contentType },
    };
  }

  async delete(key: string): Promise<void> {
    this.deletedKeys.push(key);
    this.objects.delete(key);
  }
}

describe('games-worker unit & security tests', () => {
  let db: InMemoryGamesD1;
  let bucket: InMemoryR2Bucket;
  let keyPair: { publicJwk: JsonWebKey & { kid: string }; privateKey: CryptoKey };
  let env: GamesWorkerEnv;
  let idSeq: number;

  beforeEach(async () => {
    resetJwkCacheForTesting();
    db = new InMemoryGamesD1();
    bucket = new InMemoryR2Bucket();
    keyPair = await generateTestKeyPair();
    idSeq = 0;
    env = {
      FIREBASE_PROJECT_ID: TEST_PROJECT,
      ALLOWED_ORIGINS: TEST_ORIGIN,
      GAME_UPLOADS_ENABLED: 'true',
      PREVIEW_TOKEN_SECRET: TEST_PREVIEW_SECRET,
      BOOTSTRAP_OWNER_EMAIL: TEST_OWNER_EMAIL,
      GAMES_DB: db,
      GAMES_BUCKET: bucket,
    };
  });

  const makeJwt = (overrides: Record<string, unknown> = {}, header?: Record<string, unknown>) =>
    signJwt(
      keyPair.privateKey,
      {
        iss: `https://securetoken.google.com/${TEST_PROJECT}`,
        aud: TEST_PROJECT,
        sub: 'admin_user_1',
        email: TEST_OWNER_EMAIL,
        email_verified: true,
        iat: BASE_NOW_SEC - 10,
        exp: BASE_NOW_SEC + 3600,
        ...overrides,
      },
      header,
    );

  const baseDeps = (overrides: Partial<Parameters<typeof handleGamesWorkerRequest>[2]> = {}) => ({
    getJwk: async (kid: string) => (kid === 'test-kid-1' ? keyPair.publicJwk : null),
    nowMs: () => BASE_NOW_MS,
    generateId: () => `id_${++idSeq}`,
    ...overrides,
  });

  function createMockFirestoreFetch() {
    let fsUpdateTime = '2026-12-30T12:00:00Z';
    let fsToken: number | null = null;
    let fsOpId: string | null = null;

    const fetchImpl: typeof fetch = async (input, init) => {
      const u = String(input);
      if (u.includes('/staffRoles/')) {
        return new Response(JSON.stringify({ fields: { role: { stringValue: 'admin' } } }), { status: 200 });
      }
      if (u.endsWith(':commit')) {
        const body = JSON.parse(String(init?.body)) as {
          writes: Array<{
            update: {
              fields: {
                publishFencingToken: { integerValue: string };
                publishOperationId: { stringValue: string };
              };
            };
            currentDocument: { updateTime: string };
          }>;
        };
        const write = body.writes[0];
        if (!write || write.currentDocument.updateTime !== fsUpdateTime) {
          return new Response(JSON.stringify({ error: { status: 'FAILED_PRECONDITION' } }), { status: 400 });
        }
        fsToken = Number.parseInt(write.update.fields.publishFencingToken.integerValue, 10);
        fsOpId = write.update.fields.publishOperationId.stringValue;
        fsUpdateTime = `2026-12-30T12:00:0${fsToken}Z`;
        return new Response(JSON.stringify({ writeResults: [{ updateTime: fsUpdateTime }] }), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          updateTime: fsUpdateTime,
          fields: {
            ...(fsToken !== null ? { publishFencingToken: { integerValue: String(fsToken) } } : {}),
            ...(fsOpId !== null ? { publishOperationId: { stringValue: fsOpId } } : {}),
          },
        }),
        { status: 200 },
      );
    };

    return {
      fetchImpl,
      getState: () => ({ fsUpdateTime, fsToken, fsOpId }),
      setState: (next: { fsUpdateTime?: string; fsToken?: number | null; fsOpId?: string | null }) => {
        if (next.fsUpdateTime !== undefined) fsUpdateTime = next.fsUpdateTime;
        if (next.fsToken !== undefined) fsToken = next.fsToken;
        if (next.fsOpId !== undefined) fsOpId = next.fsOpId;
      },
    };
  }

  async function initUploadSession(gameId: string, token: string, files: Array<{ path: string; contentType: string; bytes: Uint8Array }>) {
    const manifest = await Promise.all(
      files.map(async (f) => ({
        path: f.path,
        contentType: f.contentType,
        sizeBytes: f.bytes.byteLength,
        sha256Hex: await sha256Hex(f.bytes),
      })),
    );
    return handleGamesWorkerRequest(
      new Request(`https://games.workers.dev/api/games/${gameId}/uploads`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ entryPoint: files[0]?.path ?? 'index.html', files: manifest }),
      }),
      env,
      baseDeps(),
    );
  }

  async function uploadReadyBuild(gameId: string): Promise<string> {
    const token = await makeJwt();
    const htmlHash = await sha256Hex(VALID_HTML);
    const pngHash = await sha256Hex(VALID_PNG);

    const initRes = await initUploadSession(gameId, token, [
      { path: 'index.html', contentType: 'text/html', bytes: VALID_HTML },
      { path: 'assets/sprite.png', contentType: 'image/png', bytes: VALID_PNG },
    ]);
    expect(initRes.status).toBe(201);
    const initData = (await initRes.json()) as { buildId: string };

    const putHtml = await handleGamesWorkerRequest(
      new Request(`https://games.workers.dev/api/games/${gameId}/uploads/${initData.buildId}/files/index.html`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'text/html', 'X-File-Sha256': htmlHash },
        body: VALID_HTML,
      }),
      env,
      baseDeps(),
    );
    expect(putHtml.status).toBe(200);

    const putPng = await handleGamesWorkerRequest(
      new Request(`https://games.workers.dev/api/games/${gameId}/uploads/${initData.buildId}/files/assets/sprite.png`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'image/png', 'X-File-Sha256': pngHash },
        body: VALID_PNG,
      }),
      env,
      baseDeps(),
    );
    expect(putPng.status).toBe(200);

    const finRes = await handleGamesWorkerRequest(
      new Request(`https://games.workers.dev/api/games/${gameId}/uploads/${initData.buildId}/finalize`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      }),
      env,
      baseDeps(),
    );
    expect(finRes.status).toBe(200);
    return initData.buildId;
  }

  // ---------------------------------------------------------------------------
  // 1. Config, kill-switch & CORS
  // ---------------------------------------------------------------------------
  describe('config, kill-switch, and CORS', () => {
    it('returns 200 on /health without secrets or IDs even when disabled and unbound', async () => {
      const res = await handleGamesWorkerRequest(new Request('https://games.workers.dev/health'), {
        GAME_UPLOADS_ENABLED: 'false',
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as Record<string, unknown>;
      expect(body).toEqual({ ok: true, service: 'slayer-arcade-games-worker' });
    });

    it('fails closed with 503 on upload and delivery routes when GAME_UPLOADS_ENABLED is false', async () => {
      const disabledEnv = { ...env, GAME_UPLOADS_ENABLED: 'false' };
      const uploadRes = await handleGamesWorkerRequest(
        new Request('https://games.workers.dev/api/games/g1/uploads', { method: 'POST' }),
        disabledEnv,
      );
      const deliveryRes = await handleGamesWorkerRequest(
        new Request('https://games.workers.dev/g/g1/bld_1/index.html'),
        disabledEnv,
      );
      const previewRes = await handleGamesWorkerRequest(
        new Request('https://games.workers.dev/preview/tok/index.html'),
        disabledEnv,
      );
      expect(uploadRes.status).toBe(503);
      expect(deliveryRes.status).toBe(503);
      expect(previewRes.status).toBe(503);
    });

    it('rejects short PREVIEW_TOKEN_SECRET and missing D1/R2 bindings', () => {
      expect(validateGamesWorkerConfig({ ...env, PREVIEW_TOKEN_SECRET: 'short' })).toEqual({
        ok: false,
        reason: 'invalid_preview_token_secret',
      });
      expect(validateGamesWorkerConfig({ ...env, GAMES_DB: undefined })).toEqual({
        ok: false,
        reason: 'missing_games_db',
      });
      expect(validateGamesWorkerConfig({ ...env, GAMES_BUCKET: undefined })).toEqual({
        ok: false,
        reason: 'missing_games_bucket',
      });
    });

    it('rejects wildcard CORS origins, malformed limits, and malformed BOOTSTRAP_OWNER_EMAIL', () => {
      expect(parseAllowedOrigins('*').size).toBe(0);
      expect(validateGamesWorkerConfig({ ...env, ALLOWED_ORIGINS: '*' })).toEqual({
        ok: false,
        reason: 'invalid_allowed_origins',
      });
      expect(validateGamesWorkerConfig({ ...env, MAX_FILE_COUNT: '-5' })).toEqual({
        ok: false,
        reason: 'invalid_limit_config',
      });
      expect(validateGamesWorkerConfig({ ...env, MAX_FILE_COUNT: '999999' })).toEqual({
        ok: false,
        reason: 'invalid_limit_config',
      });
      expect(validateGamesWorkerConfig({ ...env, BOOTSTRAP_OWNER_EMAIL: 'not-an-email' })).toEqual({
        ok: false,
        reason: 'invalid_bootstrap_owner_email',
      });
    });

    it('allows exact configured origin on OPTIONS preflight', async () => {
      const res = await handleGamesWorkerRequest(
        new Request('https://games.workers.dev/api/games/g1/uploads', {
          method: 'OPTIONS',
          headers: { Origin: TEST_ORIGIN },
        }),
        env,
      );
      expect(res.status).toBe(204);
      expect(res.headers.get('access-control-allow-origin')).toBe(TEST_ORIGIN);
      expect(res.headers.get('vary')).toBe('Origin');
    });

    it('blocks disallowed origins on OPTIONS preflight and API requests', async () => {
      const preflight = await handleGamesWorkerRequest(
        new Request('https://games.workers.dev/api/games/g1/uploads', {
          method: 'OPTIONS',
          headers: { Origin: 'https://evil.example' },
        }),
        env,
      );
      expect(preflight.status).toBe(403);
      expect(preflight.headers.get('access-control-allow-origin')).toBeNull();

      const apiRes = await handleGamesWorkerRequest(
        new Request('https://games.workers.dev/api/games/g1/uploads', {
          method: 'POST',
          headers: { Origin: 'https://evil.example' },
        }),
        env,
      );
      expect(apiRes.status).toBe(403);
    });
  });

  // ---------------------------------------------------------------------------
  // 2. JWT validation & JWK cache/cooldown/timeout
  // ---------------------------------------------------------------------------
  describe('JWT validation and JWK caching', () => {
    it('rejects missing Bearer authorization header', async () => {
      const res = await verifyFirebaseIdToken({ authorizationHeader: null, projectId: TEST_PROJECT });
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.status).toBe(401);
    });

    it('rejects malformed JWT tokens', async () => {
      const res = await verifyFirebaseIdToken({
        authorizationHeader: 'Bearer not-a-jwt',
        projectId: TEST_PROJECT,
      });
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.status).toBe(401);
    });

    it('rejects unsupported signing algorithms', async () => {
      const tok = await makeJwt({}, { alg: 'HS256', typ: 'JWT', kid: 'test-kid-1' });
      const res = await verifyFirebaseIdToken({
        authorizationHeader: `Bearer ${tok}`,
        projectId: TEST_PROJECT,
        nowSeconds: BASE_NOW_SEC,
        getJwk: async () => keyPair.publicJwk,
      });
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.status).toBe(401);
    });

    it('rejects unknown signing key IDs', async () => {
      const tok = await makeJwt({}, { alg: 'RS256', typ: 'JWT', kid: 'missing-kid' });
      const res = await verifyFirebaseIdToken({
        authorizationHeader: `Bearer ${tok}`,
        projectId: TEST_PROJECT,
        nowSeconds: BASE_NOW_SEC,
        getJwk: async () => null,
      });
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.status).toBe(401);
    });

    it('rejects tokens signed with an untrusted key', async () => {
      const other = await generateTestKeyPair('test-kid-1');
      const tok = await signJwt(other.privateKey, {
        iss: `https://securetoken.google.com/${TEST_PROJECT}`,
        aud: TEST_PROJECT,
        sub: 'admin_user_1',
        email_verified: true,
        iat: BASE_NOW_SEC - 10,
        exp: BASE_NOW_SEC + 3600,
      });
      const res = await verifyFirebaseIdToken({
        authorizationHeader: `Bearer ${tok}`,
        projectId: TEST_PROJECT,
        nowSeconds: BASE_NOW_SEC,
        getJwk: async () => keyPair.publicJwk,
      });
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.status).toBe(401);
    });

    it('rejects wrong issuer and audience claims', async () => {
      const wrongIss = await makeJwt({ iss: 'https://securetoken.google.com/other-project' });
      const wrongAud = await makeJwt({ aud: 'other-project' });
      for (const tok of [wrongIss, wrongAud]) {
        const res = await verifyFirebaseIdToken({
          authorizationHeader: `Bearer ${tok}`,
          projectId: TEST_PROJECT,
          nowSeconds: BASE_NOW_SEC,
          getJwk: async () => keyPair.publicJwk,
        });
        expect(res.ok).toBe(false);
        if (!res.ok) expect(res.status).toBe(401);
      }
    });

    it('rejects expired tokens', async () => {
      const tok = await makeJwt({ exp: BASE_NOW_SEC - 1 });
      const res = await verifyFirebaseIdToken({
        authorizationHeader: `Bearer ${tok}`,
        projectId: TEST_PROJECT,
        nowSeconds: BASE_NOW_SEC,
        getJwk: async () => keyPair.publicJwk,
      });
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.status).toBe(401);
    });

    it('rejects future iat and auth_time claims beyond skew tolerance', async () => {
      const futureIat = await makeJwt({ iat: BASE_NOW_SEC + 120 });
      const futureAuth = await makeJwt({ auth_time: BASE_NOW_SEC + 120 });
      for (const tok of [futureIat, futureAuth]) {
        const res = await verifyFirebaseIdToken({
          authorizationHeader: `Bearer ${tok}`,
          projectId: TEST_PROJECT,
          nowSeconds: BASE_NOW_SEC,
          getJwk: async () => keyPair.publicJwk,
        });
        expect(res.ok).toBe(false);
        if (!res.ok) expect(res.status).toBe(401);
      }
    });

    it('rejects tokens with email_verified !== true with 403', async () => {
      const tok = await makeJwt({ email_verified: false });
      const res = await verifyFirebaseIdToken({
        authorizationHeader: `Bearer ${tok}`,
        projectId: TEST_PROJECT,
        nowSeconds: BASE_NOW_SEC,
        getJwk: async () => keyPair.publicJwk,
      });
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.status).toBe(403);
    });

    it('caches JWKs and applies refresh cooldown on unknown kids', async () => {
      let fetches = 0;
      const jwkFetch: typeof fetch = async () => {
        fetches += 1;
        return new Response(JSON.stringify({ keys: [keyPair.publicJwk] }), {
          status: 200,
          headers: { 'Cache-Control': 'public, max-age=3600' },
        });
      };

      const validTok = await makeJwt();
      const r1 = await verifyFirebaseIdToken({
        authorizationHeader: `Bearer ${validTok}`,
        projectId: TEST_PROJECT,
        nowSeconds: BASE_NOW_SEC,
        fetchImpl: jwkFetch,
      });
      const r2 = await verifyFirebaseIdToken({
        authorizationHeader: `Bearer ${validTok}`,
        projectId: TEST_PROJECT,
        nowSeconds: BASE_NOW_SEC + 10,
        fetchImpl: jwkFetch,
      });
      expect(r1.ok && r2.ok).toBe(true);
      expect(fetches).toBe(1);

      const unknownTok = await makeJwt({}, { alg: 'RS256', typ: 'JWT', kid: 'unknown-1' });
      const u1 = await verifyFirebaseIdToken({
        authorizationHeader: `Bearer ${unknownTok}`,
        projectId: TEST_PROJECT,
        nowSeconds: BASE_NOW_SEC + 10,
        fetchImpl: jwkFetch,
      });
      expect(u1.ok).toBe(false);
      expect(fetches).toBe(1);

      // Even after cooldown elapses on first request, repeated unknown kid does not stampede.
      const unknownTok2 = await makeJwt({}, { alg: 'RS256', typ: 'JWT', kid: 'unknown-2' });
      await verifyFirebaseIdToken({
        authorizationHeader: `Bearer ${unknownTok2}`,
        projectId: TEST_PROJECT,
        nowSeconds: BASE_NOW_SEC + Math.floor(JWK_REFRESH_COOLDOWN_MS / 1000) + 1,
        fetchImpl: jwkFetch,
      });
      expect(fetches).toBe(2);
    });

    it('returns 503 when upstream JWK fetch times out', async () => {
      const tok = await makeJwt();
      const res = await verifyFirebaseIdToken({
        authorizationHeader: `Bearer ${tok}`,
        projectId: TEST_PROJECT,
        nowSeconds: BASE_NOW_SEC,
        jwkTimeoutMs: 20,
        fetchImpl: async () => {
          const err = new Error('timed out');
          err.name = 'TimeoutError';
          throw err;
        },
      });
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.status).toBe(503);
    });
  });

  // ---------------------------------------------------------------------------
  // 3. Admin authorization (no hardcoded personal email fallback)
  // ---------------------------------------------------------------------------
  describe('admin authorization', () => {
    it('does not allow any hardcoded owner email when BOOTSTRAP_OWNER_EMAIL is unset', async () => {
      const res = await checkIsAdminDetailed(
        { uid: 'u_owner', email: TEST_OWNER_EMAIL, emailVerified: true, token: 'tok' },
        TEST_PROJECT,
        async () => new Response('{}', { status: 404 }),
        1000,
        null,
      );
      expect(res).toEqual({ ok: true, isAdmin: false });
    });

    it('allows explicitly configured BOOTSTRAP_OWNER_EMAIL case-insensitively only when verified', async () => {
      const verified = await checkIsAdminDetailed(
        { uid: 'u_owner', email: 'OWNER@EXAMPLE.TEST', emailVerified: true, token: 'tok' },
        TEST_PROJECT,
        async () => {
          throw new Error('should not call Firestore when bootstrap matches');
        },
        1000,
        TEST_OWNER_EMAIL,
      );
      expect(verified).toEqual({ ok: true, isAdmin: true });

      const unverified = await checkIsAdminDetailed(
        { uid: 'u_owner', email: TEST_OWNER_EMAIL, emailVerified: false, token: 'tok' },
        TEST_PROJECT,
        async () => new Response('{}', { status: 404 }),
        1000,
        TEST_OWNER_EMAIL,
      );
      expect(unverified).toEqual({ ok: true, isAdmin: false });
    });

    it('allows staffRoles/{uid} with role owner or admin', async () => {
      for (const role of ['owner', 'admin']) {
        const res = await checkIsAdminDetailed(
          { uid: 'staff_1', email: 'staff@example.test', emailVerified: true, token: 'tok' },
          TEST_PROJECT,
          async () => new Response(JSON.stringify({ fields: { role: { stringValue: role } } }), { status: 200 }),
        );
        expect(res).toEqual({ ok: true, isAdmin: true });
      }
    });

    it('denies staffRoles/{uid} with moderator role or missing document (404)', async () => {
      const mod = await checkIsAdminDetailed(
        { uid: 'mod_1', email: 'mod@example.test', emailVerified: true, token: 'tok' },
        TEST_PROJECT,
        async () =>
          new Response(JSON.stringify({ fields: { role: { stringValue: 'moderator' } } }), { status: 200 }),
      );
      const missing = await checkIsAdminDetailed(
        { uid: 'player_1', email: 'player@example.test', emailVerified: true, token: 'tok' },
        TEST_PROJECT,
        async () => new Response('{}', { status: 404 }),
      );
      expect(mod).toEqual({ ok: true, isAdmin: false });
      expect(missing).toEqual({ ok: true, isAdmin: false });
    });

    it('fails closed with 503 when Firestore staffRoles check returns 500 or times out', async () => {
      const envNoBootstrap = { ...env, BOOTSTRAP_OWNER_EMAIL: undefined };
      const tok = await makeJwt({ email: 'staff@example.test', sub: 'staff_1' });

      const errRes = await handleGamesWorkerRequest(
        new Request('https://games.workers.dev/api/games/g1/uploads', {
          method: 'POST',
          headers: { Authorization: `Bearer ${tok}` },
        }),
        envNoBootstrap,
        baseDeps({ fetchImpl: async () => new Response('boom', { status: 500 }) }),
      );
      expect(errRes.status).toBe(503);

      const timeoutRes = await handleGamesWorkerRequest(
        new Request('https://games.workers.dev/api/games/g1/uploads', {
          method: 'POST',
          headers: { Authorization: `Bearer ${tok}` },
        }),
        envNoBootstrap,
        baseDeps({
          fetchImpl: async () => {
            const err = new Error('timed out');
            err.name = 'TimeoutError';
            throw err;
          },
        }),
      );
      expect(timeoutRes.status).toBe(503);
    });

    it('authorizes admin routes via staffRoles/{uid} when BOOTSTRAP_OWNER_EMAIL is unset', async () => {
      const envNoBootstrap = { ...env, BOOTSTRAP_OWNER_EMAIL: undefined };
      const tok = await makeJwt({ email: 'staff@example.test', sub: 'staff_1' });
      const htmlHash = await sha256Hex(VALID_HTML);

      const res = await handleGamesWorkerRequest(
        new Request('https://games.workers.dev/api/games/g1/uploads', {
          method: 'POST',
          headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            entryPoint: 'index.html',
            files: [{ path: 'index.html', contentType: 'text/html', sizeBytes: VALID_HTML.byteLength, sha256Hex: htmlHash }],
          }),
        }),
        envNoBootstrap,
        baseDeps({
          fetchImpl: async () =>
            new Response(JSON.stringify({ fields: { role: { stringValue: 'admin' } } }), { status: 200 }),
        }),
      );
      expect(res.status).toBe(201);
    });
  });

  // ---------------------------------------------------------------------------
  // 4. Daily quotas
  // ---------------------------------------------------------------------------
  describe('daily build and byte quotas', () => {
    it('blocks build initialization with 429 when maxDailyBuilds is reached', async () => {
      env.MAX_DAILY_BUILDS = '1';
      const token = await makeJwt();
      const first = await initUploadSession('g1', token, [
        { path: 'index.html', contentType: 'text/html', bytes: VALID_HTML },
      ]);
      const second = await initUploadSession('g1', token, [
        { path: 'index.html', contentType: 'text/html', bytes: VALID_HTML },
      ]);
      expect(first.status).toBe(201);
      expect(second.status).toBe(429);
      expect(utcDayKey(BASE_NOW_MS)).toBe('2026-12-30');
    });

    it('blocks build initialization with 429 when maxDailyBytes would be exceeded', async () => {
      env.MAX_DAILY_BYTES = String(VALID_HTML.byteLength);
      const token = await makeJwt();
      const first = await initUploadSession('g1', token, [
        { path: 'index.html', contentType: 'text/html', bytes: VALID_HTML },
      ]);
      const second = await initUploadSession('g1', token, [
        { path: 'index.html', contentType: 'text/html', bytes: VALID_HTML },
      ]);
      expect(first.status).toBe(201);
      expect(second.status).toBe(429);
    });

    it('enforces global quota across distinct users', async () => {
      const nowIso = new Date(BASE_NOW_MS).toISOString();
      const r1 = await reserveDailyBuildQuota({
        db,
        quotaDate: '2026-12-30',
        userId: 'user_a',
        byteSize: 100,
        maxDailyBuilds: 1,
        maxDailyBytes: 1000,
        nowIso,
      });
      const r2 = await reserveDailyBuildQuota({
        db,
        quotaDate: '2026-12-30',
        userId: 'user_b',
        byteSize: 100,
        maxDailyBuilds: 1,
        maxDailyBytes: 1000,
        nowIso,
      });
      expect(r1).toEqual({ ok: true });
      expect(r2).toEqual({ ok: false, reason: 'quota_exceeded' });
    });
  });

  // ---------------------------------------------------------------------------
  // 5. Path, MIME & magic-byte validation
  // ---------------------------------------------------------------------------
  describe('path, MIME, and magic-byte validation', () => {
    it('rejects traversal, encoded traversal, absolute paths, and backslashes', () => {
      expect(normalizeAndValidateGamePath('../secret.html').ok).toBe(false);
      expect(normalizeAndValidateGamePath('assets/%2e%2e/index.html').ok).toBe(false);
      expect(normalizeAndValidateGamePath('/abs/index.html').ok).toBe(false);
      expect(normalizeAndValidateGamePath('assets\\sprite.png').ok).toBe(false);
      expect(normalizeAndValidateGamePath('index.html').ok).toBe(true);
    });

    it('blocks .svg, .svgz, and image/svg+xml MIME types', () => {
      expect(normalizeAndValidateGamePath('icons/logo.svg').ok).toBe(false);
      expect(normalizeAndValidateGamePath('icons/logo.svgz').ok).toBe(false);
      expect(validateMimeForExtension('.png', 'image/svg+xml').ok).toBe(false);
      expect(validateMimeForExtension('.html', 'application/xhtml+xml').ok).toBe(false);
    });

    it('rejects MIME/extension mismatches', () => {
      expect(validateMimeForExtension('.png', 'text/html').ok).toBe(false);
      expect(validateMimeForExtension('.wasm', 'image/png').ok).toBe(false);
      expect(validateMimeForExtension('.png', 'image/png; charset=binary').ok).toBe(true);
    });

    it('accepts valid PNG, WASM, and HTML magic bytes', () => {
      expect(validateMagicBytes(VALID_PNG, '.png', 'image/png').ok).toBe(true);
      expect(validateMagicBytes(VALID_WASM, '.wasm', 'application/wasm').ok).toBe(true);
      expect(validateMagicBytes(VALID_HTML, '.html', 'text/html').ok).toBe(true);
    });

    it('rejects disguised SVG payloads inside PNG, JSON, and HTML files', () => {
      expect(validateMagicBytes(SVG_PAYLOAD, '.png', 'image/png').ok).toBe(false);
      expect(validateMagicBytes(SVG_PAYLOAD, '.json', 'application/json').ok).toBe(false);
      expect(validateMagicBytes(SVG_PAYLOAD, '.html', 'text/html').ok).toBe(false);
    });

    it('rejects case-insensitive duplicate paths in upload manifest', async () => {
      const token = await makeJwt();
      const res = await initUploadSession('g1', token, [
        { path: 'index.html', contentType: 'text/html', bytes: VALID_HTML },
        { path: 'INDEX.html', contentType: 'text/html', bytes: VALID_HTML },
      ]);
      expect(res.status).toBe(400);
    });

    it('rejects SVG entries in upload manifest', async () => {
      const token = await makeJwt();
      const res = await initUploadSession('g1', token, [
        { path: 'index.html', contentType: 'text/html', bytes: VALID_HTML },
        { path: 'bad.svg', contentType: 'image/svg+xml', bytes: SVG_PAYLOAD },
      ]);
      expect(res.status).toBe(400);
    });
  });

  // ---------------------------------------------------------------------------
  // 6. R2 upload integrity & object safety
  // ---------------------------------------------------------------------------
  describe('R2 upload integrity and object safety', () => {
    it('returns 409 on conditional write returning null without deleting pre-existing object', async () => {
      const key = 'games/g1/bld_1/assets/sprite.png';
      const existing = new Uint8Array([...VALID_PNG, 0x01]);
      await bucket.put(key, existing, { httpMetadata: { contentType: 'image/png' } });

      const res = await putImmutableVerifiedObject({
        bucket,
        objectKey: key,
        body: streamFromBytes(VALID_PNG),
        expectedSizeBytes: VALID_PNG.byteLength,
        expectedSha256Hex: await sha256Hex(VALID_PNG),
        contentType: 'image/png',
        extension: '.png',
      });

      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.status).toBe(409);
        expect(res.createdByThisOp).toBe(false);
      }
      expect(bucket.deletedKeys).toHaveLength(0);
      expect((await bucket.head(key))?.size).toBe(existing.byteLength);
    });

    it('rejects bad magic bytes before any write reaches R2', async () => {
      const res = await putImmutableVerifiedObject({
        bucket,
        objectKey: 'games/g1/bld_1/assets/bad.png',
        body: streamFromBytes(SVG_PAYLOAD),
        expectedSizeBytes: SVG_PAYLOAD.byteLength,
        expectedSha256Hex: await sha256Hex(SVG_PAYLOAD),
        contentType: 'image/png',
        extension: '.png',
      });
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.status).toBe(422);
      expect(bucket.putCalls).toBe(0);
    });

    it('rejects SHA-256 mismatch with 422 and never marks D1 file as uploaded', async () => {
      const token = await makeJwt();
      const initRes = await initUploadSession('g_sha', token, [
        { path: 'index.html', contentType: 'text/html', bytes: VALID_HTML },
      ]);
      const { buildId } = (await initRes.json()) as { buildId: string };
      const goodHash = await sha256Hex(VALID_HTML);

      const badPut = await handleGamesWorkerRequest(
        new Request(`https://games.workers.dev/api/games/g_sha/uploads/${buildId}/files/index.html`, {
          method: 'PUT',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'text/html', 'X-File-Sha256': goodHash },
          body: new TextEncoder().encode('<!doctype html><html><body>Evil</body></html>'),
        }),
        env,
        baseDeps(),
      );
      expect(badPut.status).toBe(422);

      const finRes = await handleGamesWorkerRequest(
        new Request(`https://games.workers.dev/api/games/g_sha/uploads/${buildId}/finalize`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
        }),
        env,
        baseDeps(),
      );
      expect(finRes.status).toBe(409);
    });

    it('rejects stream underflow without marking object valid', async () => {
      const res = await putImmutableVerifiedObject({
        bucket,
        objectKey: 'games/g1/bld_1/assets/short.png',
        body: streamFromBytes(VALID_PNG),
        expectedSizeBytes: VALID_PNG.byteLength + 10,
        expectedSha256Hex: await sha256Hex(VALID_PNG),
        contentType: 'image/png',
        extension: '.png',
      });
      expect(res.ok).toBe(false);
      expect(bucket.deletedKeys).toHaveLength(0);
    });

    it('rejects stream overflow without marking object valid', async () => {
      const oversized = new Uint8Array([...VALID_PNG, 0x01, 0x02, 0x03]);
      const res = await putImmutableVerifiedObject({
        bucket,
        objectKey: 'games/g1/bld_1/assets/over.png',
        body: streamFromBytes(oversized),
        expectedSizeBytes: VALID_PNG.byteLength,
        expectedSha256Hex: await sha256Hex(VALID_PNG),
        contentType: 'image/png',
        extension: '.png',
      });
      expect(res.ok).toBe(false);
      expect(bucket.deletedKeys).toHaveLength(0);
    });

    it('rejects aborted upload streams without deleting existing objects', async () => {
      const res = await putImmutableVerifiedObject({
        bucket,
        objectKey: 'games/g1/bld_1/assets/abort.png',
        body: erroringStream(VALID_PNG, 'network_reset'),
        expectedSizeBytes: VALID_PNG.byteLength + 20,
        expectedSha256Hex: await sha256Hex(VALID_PNG),
        contentType: 'image/png',
        extension: '.png',
      });
      expect(res.ok).toBe(false);
      expect(bucket.deletedKeys).toHaveLength(0);
    });

    it('rejects upload when R2 returns an unexpected object size', async () => {
      const mismatchBucket: R2BucketLike = {
        put: async (key, _val, opts) => ({
          key,
          size: VALID_PNG.byteLength - 1,
          etag: 'etag_bad_size',
          httpMetadata: opts?.httpMetadata,
        }),
        get: async () => null,
        head: async () => null,
        delete: async () => {
          throw new Error('must never delete');
        },
      };
      const res = await putImmutableVerifiedObject({
        bucket: mismatchBucket,
        objectKey: 'games/g1/bld_1/assets/size.png',
        body: streamFromBytes(VALID_PNG),
        expectedSizeBytes: VALID_PNG.byteLength,
        expectedSha256Hex: await sha256Hex(VALID_PNG),
        contentType: 'image/png',
        extension: '.png',
      });
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.reason).toBe('uploaded_size_mismatch');
    });

    it('rejects duplicate upload of an already uploaded file with 409', async () => {
      const token = await makeJwt();
      const initRes = await initUploadSession('g_dup', token, [
        { path: 'index.html', contentType: 'text/html', bytes: VALID_HTML },
      ]);
      const { buildId } = (await initRes.json()) as { buildId: string };
      const hash = await sha256Hex(VALID_HTML);

      const first = await handleGamesWorkerRequest(
        new Request(`https://games.workers.dev/api/games/g_dup/uploads/${buildId}/files/index.html`, {
          method: 'PUT',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'text/html', 'X-File-Sha256': hash },
          body: VALID_HTML,
        }),
        env,
        baseDeps(),
      );
      const second = await handleGamesWorkerRequest(
        new Request(`https://games.workers.dev/api/games/g_dup/uploads/${buildId}/files/index.html`, {
          method: 'PUT',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'text/html', 'X-File-Sha256': hash },
          body: VALID_HTML,
        }),
        env,
        baseDeps(),
      );
      expect(first.status).toBe(200);
      expect(second.status).toBe(409);
    });
  });

  // ---------------------------------------------------------------------------
  // 7. Preview tokens
  // ---------------------------------------------------------------------------
  describe('preview token verification and delivery', () => {
    it('signs valid preview tokens and serves no-store/noindex/nosniff/CSP headers', async () => {
      const buildId = await uploadReadyBuild('g_prev');
      const adminToken = await makeJwt();
      const tokRes = await handleGamesWorkerRequest(
        new Request(`https://games.workers.dev/api/games/g_prev/builds/${buildId}/preview-token`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${adminToken}` },
        }),
        env,
        baseDeps(),
      );
      expect(tokRes.status).toBe(200);
      const { token } = (await tokRes.json()) as { token: string };

      const previewRes = await handleGamesWorkerRequest(
        new Request(`https://games.workers.dev/preview/${token}/index.html`),
        env,
        baseDeps(),
      );
      expect(previewRes.status).toBe(200);
      expect(previewRes.headers.get('cache-control')).toContain('no-store');
      expect(previewRes.headers.get('x-robots-tag')).toContain('noindex');
      expect(previewRes.headers.get('x-content-type-options')).toBe('nosniff');
      expect(previewRes.headers.get('content-security-policy')).toContain(`frame-ancestors ${TEST_ORIGIN}`);
    });

    it('rejects tampered preview token signature with 401', async () => {
      const signed = await signPreviewToken({
        secret: TEST_PREVIEW_SECRET,
        gameId: 'g1',
        buildId: 'bld_1',
        ttlSeconds: 900,
        nowSeconds: BASE_NOW_SEC,
      });
      const res = await handleGamesWorkerRequest(
        new Request(`https://games.workers.dev/preview/${signed.token}x/index.html`),
        env,
        baseDeps(),
      );
      expect(res.status).toBe(401);
    });

    it('rejects expired preview token with 403', async () => {
      const signed = await signPreviewToken({
        secret: TEST_PREVIEW_SECRET,
        gameId: 'g1',
        buildId: 'bld_1',
        ttlSeconds: 60,
        nowSeconds: BASE_NOW_SEC,
      });
      const res = await handleGamesWorkerRequest(
        new Request(`https://games.workers.dev/preview/${signed.token}/index.html`),
        env,
        baseDeps({ nowMs: () => BASE_NOW_MS + 61_000 }),
      );
      expect(res.status).toBe(403);
    });

    it('rejects preview token signed with a different secret', async () => {
      const signed = await signPreviewToken({
        secret: 'different-preview-secret-at-least-32-bytes-long!',
        gameId: 'g1',
        buildId: 'bld_1',
        ttlSeconds: 900,
        nowSeconds: BASE_NOW_SEC,
      });
      const res = await verifyPreviewToken({
        token: signed.token,
        secret: TEST_PREVIEW_SECRET,
        nowSeconds: BASE_NOW_SEC,
      });
      expect(res).toEqual({ ok: false, reason: 'invalid_signature' });
    });

    it('blocks preview-token issuance for uploading builds with 404', async () => {
      const token = await makeJwt();
      const initRes = await initUploadSession('g_uploading', token, [
        { path: 'index.html', contentType: 'text/html', bytes: VALID_HTML },
      ]);
      const { buildId } = (await initRes.json()) as { buildId: string };
      const res = await handleGamesWorkerRequest(
        new Request(`https://games.workers.dev/api/games/g_uploading/builds/${buildId}/preview-token`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
        }),
        env,
        baseDeps(),
      );
      expect(res.status).toBe(404);
    });
  });

  // ---------------------------------------------------------------------------
  // 8. D1 state machine, fencing & idempotency
  // ---------------------------------------------------------------------------
  describe('D1 fencing, concurrency, and idempotency', () => {
    it('allows two independent games to both allocate fencing token 1', async () => {
      const lockA = await acquirePublishLock({
        db,
        gameId: 'game-alpha',
        idempotencyKey: 'idem-alpha-1',
        operationType: 'publish',
        targetBuildId: 'bld_a1',
        actorUid: 'u1',
        nowIso: new Date(BASE_NOW_MS).toISOString(),
        lockExpiresAtIso: new Date(BASE_NOW_MS + 300_000).toISOString(),
      });
      const lockB = await acquirePublishLock({
        db,
        gameId: 'game-beta',
        idempotencyKey: 'idem-beta-1',
        operationType: 'publish',
        targetBuildId: 'bld_b1',
        actorUid: 'u1',
        nowIso: new Date(BASE_NOW_MS).toISOString(),
        lockExpiresAtIso: new Date(BASE_NOW_MS + 300_000).toISOString(),
      });
      expect(lockA.ok && lockA.fencingToken).toBe(1);
      expect(lockB.ok && lockB.fencingToken).toBe(1);
    });

    it('rejects concurrent lock acquisition on the same game with lock_held', async () => {
      await acquirePublishLock({
        db,
        gameId: 'game-lock',
        idempotencyKey: 'idem-lock-1',
        operationType: 'publish',
        targetBuildId: 'bld_1',
        actorUid: 'u1',
        nowIso: new Date(BASE_NOW_MS).toISOString(),
        lockExpiresAtIso: new Date(BASE_NOW_MS + 300_000).toISOString(),
      });
      const contested = await acquirePublishLock({
        db,
        gameId: 'game-lock',
        idempotencyKey: 'idem-lock-2',
        operationType: 'publish',
        targetBuildId: 'bld_2',
        actorUid: 'u1',
        nowIso: new Date(BASE_NOW_MS + 1000).toISOString(),
        lockExpiresAtIso: new Date(BASE_NOW_MS + 301_000).toISOString(),
      });
      expect(contested.ok).toBe(false);
      if (!contested.ok) expect(contested.reason).toBe('lock_held');
    });

    it('rejects stale fencing tokens on confirm, unpublish, abort, and markOperationAmbiguous', async () => {
      const nowIso = new Date(BASE_NOW_MS).toISOString();
      const b1 = await uploadReadyBuild('game-stale');
      await acquirePublishLock({
        db,
        gameId: 'game-stale',
        idempotencyKey: 'idem-stale-1',
        operationType: 'publish',
        targetBuildId: b1,
        actorUid: 'u1',
        nowIso,
        lockExpiresAtIso: new Date(BASE_NOW_MS + 300_000).toISOString(),
      });

      const confirm = await confirmPublishOperation({
        db,
        gameId: 'game-stale',
        fencingToken: 99,
        idempotencyKey: 'idem-stale-1',
        targetBuildId: b1,
        previousBuildId: null,
        firestoreUpdateTime: nowIso,
        outcome: 'committed',
        responseStatus: 200,
        responseJson: '{}',
        nowIso,
      });
      const unpub = await confirmUnpublishOperation({
        db,
        gameId: 'game-stale',
        fencingToken: 99,
        idempotencyKey: 'idem-stale-1',
        previousBuildId: b1,
        firestoreUpdateTime: nowIso,
        outcome: 'committed',
        responseStatus: 200,
        responseJson: '{}',
        nowIso,
      });
      const abort = await abortPublishOperation({
        db,
        gameId: 'game-stale',
        fencingToken: 99,
        idempotencyKey: 'idem-stale-1',
        outcome: 'aborted_not_committed',
        reason: 'stale',
        restoreStatus: 'draft',
        responseStatus: 409,
        responseJson: '{}',
        nowIso,
      });
      const amb = await markOperationAmbiguous({
        db,
        gameId: 'game-stale',
        fencingToken: 99,
        idempotencyKey: 'idem-stale-1',
        pauseDelivery: true,
        reason: 'stale',
        nowIso,
      });
      expect(confirm).toEqual({ ok: false, reason: 'stale_fencing_token' });
      expect(unpub).toEqual({ ok: false, reason: 'stale_fencing_token' });
      expect(abort).toEqual({ ok: false, reason: 'stale_fencing_token' });
      expect(amb).toEqual({ ok: false, reason: 'stale_fencing_token' });
    });

    it('replays completed publish idempotently when gameId, opType, and buildId match', async () => {
      const b1 = await uploadReadyBuild('game-idem');
      const token = await makeJwt();
      const mockFs = createMockFirestoreFetch();

      const p1 = await handleGamesWorkerRequest(
        new Request('https://games.workers.dev/api/games/game-idem/publish', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Idempotency-Key': 'idem-replay-1' },
          body: JSON.stringify({ buildId: b1 }),
        }),
        env,
        baseDeps({ fetchImpl: mockFs.fetchImpl }),
      );
      const p1Replay = await handleGamesWorkerRequest(
        new Request('https://games.workers.dev/api/games/game-idem/publish', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Idempotency-Key': 'idem-replay-1' },
          body: JSON.stringify({ buildId: b1 }),
        }),
        env,
        baseDeps({ fetchImpl: mockFs.fetchImpl }),
      );
      expect(p1.status).toBe(200);
      expect(p1Replay.status).toBe(200);
      expect(((await p1Replay.json()) as { fencingToken: number }).fencingToken).toBe(1);
    });

    it('rejects idempotency-key reuse for a different buildId with 409', async () => {
      const b1 = await uploadReadyBuild('game-idem-mismatch');
      const b2 = await uploadReadyBuild('game-idem-mismatch');
      const token = await makeJwt();
      const mockFs = createMockFirestoreFetch();

      const p1 = await handleGamesWorkerRequest(
        new Request('https://games.workers.dev/api/games/game-idem-mismatch/publish', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Idempotency-Key': 'idem-reuse-b' },
          body: JSON.stringify({ buildId: b1 }),
        }),
        env,
        baseDeps({ fetchImpl: mockFs.fetchImpl }),
      );
      const p2 = await handleGamesWorkerRequest(
        new Request('https://games.workers.dev/api/games/game-idem-mismatch/publish', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Idempotency-Key': 'idem-reuse-b' },
          body: JSON.stringify({ buildId: b2 }),
        }),
        env,
        baseDeps({ fetchImpl: mockFs.fetchImpl }),
      );
      expect(p1.status).toBe(200);
      expect(p2.status).toBe(409);
    });

    it('rejects idempotency-key reuse across different operations or games with 409', async () => {
      const b1 = await uploadReadyBuild('game-idem-op');
      const token = await makeJwt();
      const mockFs = createMockFirestoreFetch();

      await handleGamesWorkerRequest(
        new Request('https://games.workers.dev/api/games/game-idem-op/publish', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Idempotency-Key': 'idem-cross-1' },
          body: JSON.stringify({ buildId: b1 }),
        }),
        env,
        baseDeps({ fetchImpl: mockFs.fetchImpl }),
      );
      const crossOp = await handleGamesWorkerRequest(
        new Request('https://games.workers.dev/api/games/game-idem-op/rollback', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Idempotency-Key': 'idem-cross-1' },
          body: JSON.stringify({ buildId: b1 }),
        }),
        env,
        baseDeps({ fetchImpl: mockFs.fetchImpl }),
      );
      const crossGame = await handleGamesWorkerRequest(
        new Request('https://games.workers.dev/api/games/other-game/publish', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Idempotency-Key': 'idem-cross-1' },
          body: JSON.stringify({ buildId: b1 }),
        }),
        env,
        baseDeps({ fetchImpl: mockFs.fetchImpl }),
      );
      expect(crossOp.status).toBe(409);
      expect(crossGame.status).toBe(409);
    });

    it('preserves immutable operation history across publish b1 -> b2 -> rollback b1', async () => {
      const b1 = await uploadReadyBuild('game-hist');
      const b2 = await uploadReadyBuild('game-hist');
      const token = await makeJwt();
      const mockFs = createMockFirestoreFetch();

      const p1 = await handleGamesWorkerRequest(
        new Request('https://games.workers.dev/api/games/game-hist/publish', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Idempotency-Key': 'idem-hist-1' },
          body: JSON.stringify({ buildId: b1 }),
        }),
        env,
        baseDeps({ fetchImpl: mockFs.fetchImpl }),
      );
      const p2 = await handleGamesWorkerRequest(
        new Request('https://games.workers.dev/api/games/game-hist/publish', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Idempotency-Key': 'idem-hist-2' },
          body: JSON.stringify({ buildId: b2 }),
        }),
        env,
        baseDeps({ fetchImpl: mockFs.fetchImpl }),
      );
      const rb = await handleGamesWorkerRequest(
        new Request('https://games.workers.dev/api/games/game-hist/rollback', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Idempotency-Key': 'idem-hist-3' },
          body: JSON.stringify({ buildId: b1 }),
        }),
        env,
        baseDeps({ fetchImpl: mockFs.fetchImpl }),
      );
      expect(p1.status).toBe(200);
      expect(p2.status).toBe(200);
      expect(rb.status).toBe(200);
      expect((await getBuild(db, 'game-hist', b1))?.publish_fencing_token).toBe(3);
      expect((await getBuild(db, 'game-hist', b2))?.status).toBe('archived');
      const ops = await listPublishOperations(db, 'game-hist');
      expect(ops.map((o) => [o.fencing_token, o.build_id, o.operation_type])).toEqual([
        [1, b1, 'publish'],
        [2, b2, 'publish'],
        [3, b1, 'rollback'],
      ]);
    });

    it('rejects confirming publish for an uploading build in D1', async () => {
      const token = await makeJwt();
      const initRes = await initUploadSession('game-guard', token, [
        { path: 'index.html', contentType: 'text/html', bytes: VALID_HTML },
      ]);
      const { buildId } = (await initRes.json()) as { buildId: string };
      const nowIso = new Date(BASE_NOW_MS).toISOString();
      await acquirePublishLock({
        db,
        gameId: 'game-guard',
        idempotencyKey: 'idem-guard-1',
        operationType: 'publish',
        targetBuildId: buildId,
        actorUid: 'u1',
        nowIso,
        lockExpiresAtIso: new Date(BASE_NOW_MS + 300_000).toISOString(),
      });
      const res = await confirmPublishOperation({
        db,
        gameId: 'game-guard',
        fencingToken: 1,
        idempotencyKey: 'idem-guard-1',
        targetBuildId: buildId,
        previousBuildId: null,
        firestoreUpdateTime: nowIso,
        outcome: 'committed',
        responseStatus: 200,
        responseJson: '{}',
        nowIso,
      });
      expect(res).toEqual({ ok: false, reason: 'stale_fencing_token' });
    });
  });

  // ---------------------------------------------------------------------------
  // 9. Ambiguous Firestore outcomes & expired-lock reconciliation
  // ---------------------------------------------------------------------------
  describe('ambiguous Firestore outcomes and expired-lock reconciliation', () => {
    it('classifies Firestore 5xx, network failure, timeout, and malformed 2xx as ambiguous_timeout', async () => {
      const payload = {
        status: 'published' as const,
        activeBuildId: 'bld_1',
        launchUrl: 'https://games.workers.dev/g/g1/bld_1/index.html',
        buildSizeBytes: 100,
        buildFileCount: 1,
        publishedAt: 'REQUEST_TIME' as const,
        publishOperationId: 'op_test_01',
        publishFencingToken: 1,
        updatedAt: new Date(BASE_NOW_MS).toISOString(),
      };

      const r500 = await commitGamePublishUpdate({
        projectId: TEST_PROJECT,
        gameId: 'g1',
        callerIdToken: 'tok',
        expectedUpdateTime: '2026-12-30T12:00:00Z',
        payload,
        fetchImpl: async () => new Response('err', { status: 502 }),
      });
      const rNet = await commitGamePublishUpdate({
        projectId: TEST_PROJECT,
        gameId: 'g1',
        callerIdToken: 'tok',
        expectedUpdateTime: '2026-12-30T12:00:00Z',
        payload,
        fetchImpl: async () => {
          throw new TypeError('socket hang up');
        },
      });
      const rTimeout = await commitGamePublishUpdate({
        projectId: TEST_PROJECT,
        gameId: 'g1',
        callerIdToken: 'tok',
        expectedUpdateTime: '2026-12-30T12:00:00Z',
        payload,
        fetchImpl: async () => {
          const err = new Error('timed out');
          err.name = 'TimeoutError';
          throw err;
        },
      });
      const rBadJson = await commitGamePublishUpdate({
        projectId: TEST_PROJECT,
        gameId: 'g1',
        callerIdToken: 'tok',
        expectedUpdateTime: '2026-12-30T12:00:00Z',
        payload,
        fetchImpl: async () => new Response('{not-json', { status: 200 }),
      });

      for (const r of [r500, rNet, rTimeout, rBadJson]) {
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.outcome).toBe('ambiguous_timeout');
      }
    });

    it('rejects reading a malformed Firestore document response fail-closed', async () => {
      const res = await readGameDocument({
        projectId: TEST_PROJECT,
        gameId: 'g1',
        callerIdToken: 'tok',
        fetchImpl: async () => new Response(JSON.stringify({ fields: {} }), { status: 200 }),
      });
      expect(res).toEqual({ ok: false, reason: 'malformed' });
    });

    it('sends REQUEST_TIME server transforms for publishedAt and updatedAt without conflicting literal fields or updateMask entries', async () => {
      let capturedUrl = '';
      let capturedAuth = '';
      let capturedBody: {
        writes: Array<{
          update: { name: string; fields: Record<string, unknown> };
          updateMask: { fieldPaths: string[] };
          updateTransforms?: Array<{ fieldPath: string; setToServerValue: string }>;
          currentDocument: { updateTime: string };
        }>;
      } | null = null;

      const res = await commitGamePublishUpdate({
        projectId: TEST_PROJECT,
        gameId: 'g_transform',
        callerIdToken: 'caller-bearer-jwt',
        expectedUpdateTime: '2026-12-30T12:00:00Z',
        payload: {
          status: 'published',
          activeBuildId: 'bld_42',
          launchUrl: 'https://games.workers.dev/g/g_transform/bld_42/index.html',
          buildSizeBytes: 1234,
          buildFileCount: 2,
          publishedAt: 'REQUEST_TIME',
          publishOperationId: 'idem-transform-1',
          publishFencingToken: 7,
          updatedAt: '2026-12-30T12:00:01.000Z',
        },
        fetchImpl: async (input, init) => {
          capturedUrl = String(input);
          capturedAuth = new Headers(init?.headers).get('authorization') ?? '';
          capturedBody = JSON.parse(String(init?.body));
          return new Response(JSON.stringify({ writeResults: [{ updateTime: '2026-12-30T12:00:02Z' }] }), {
            status: 200,
          });
        },
      });

      expect(res).toEqual({ ok: true, updateTime: '2026-12-30T12:00:02Z' });
      expect(capturedUrl).toContain(`projects/${TEST_PROJECT}/databases/(default)/documents:commit`);
      expect(capturedAuth).toBe('Bearer caller-bearer-jwt');
      const write = capturedBody!.writes[0]!;
      expect(write.update.fields.updatedAt).toBeUndefined();
      expect(write.updateMask.fieldPaths).not.toContain('updatedAt');
      expect(write.update.fields.publishedAt).toBeUndefined();
      expect(write.updateMask.fieldPaths).not.toContain('publishedAt');
      expect(write.update.fields.storagePrefix).toBeUndefined();
      expect(write.update.fields.entryPoint).toBeUndefined();
      expect(write.updateMask.fieldPaths).not.toContain('storagePrefix');
      expect(write.updateMask.fieldPaths).not.toContain('entryPoint');
      expect(write.updateTransforms).toEqual([
        { fieldPath: 'publishedAt', setToServerValue: 'REQUEST_TIME' },
        { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
      ]);
      expect(write.update.fields.publishOperationId).toEqual({ stringValue: 'idem-transform-1' });
      expect(write.update.fields.publishFencingToken).toEqual({ integerValue: '7' });
      expect(write.currentDocument).toEqual({ updateTime: '2026-12-30T12:00:00Z' });
    });

    it('rejects mismatched status and publishedAt transitions before committing to Firestore', async () => {
      let fetchCalls = 0;
      const fetchSpy: typeof fetch = async () => {
        fetchCalls += 1;
        return new Response('should-not-be-called', { status: 500 });
      };
      const pubNull = await commitGamePublishUpdate({
        projectId: TEST_PROJECT,
        gameId: 'g_bad_pub_at',
        callerIdToken: 'caller-bearer-jwt',
        expectedUpdateTime: '2026-12-30T12:00:00Z',
        payload: {
          status: 'published',
          activeBuildId: 'bld_1',
          launchUrl: 'https://games.workers.dev/g/g_bad_pub_at/bld_1/index.html',
          buildSizeBytes: 100,
          buildFileCount: 1,
          publishedAt: null,
          publishOperationId: 'idem-bad-pub-1',
          publishFencingToken: 1,
          updatedAt: '2026-12-30T12:00:01.000Z',
        },
        fetchImpl: fetchSpy,
      });
      const unpubTransform = await commitGamePublishUpdate({
        projectId: TEST_PROJECT,
        gameId: 'g_bad_unpub_at',
        callerIdToken: 'caller-bearer-jwt',
        expectedUpdateTime: '2026-12-30T12:00:00Z',
        payload: {
          status: 'unpublished',
          activeBuildId: null,
          launchUrl: null,
          buildSizeBytes: null,
          buildFileCount: null,
          publishedAt: 'REQUEST_TIME',
          publishOperationId: 'idem-bad-unpub-1',
          publishFencingToken: 2,
          updatedAt: '2026-12-30T12:00:01.000Z',
        },
        fetchImpl: fetchSpy,
      });
      expect(pubNull).toEqual({
        ok: false,
        outcome: 'rejected',
        status: 400,
        reason: 'invalid_published_at_transition',
      });
      expect(unpubTransform).toEqual({
        ok: false,
        outcome: 'rejected',
        status: 400,
        reason: 'invalid_published_at_transition',
      });
      expect(fetchCalls).toBe(0);
    });

    it('rejects non-opaque publishOperationId (e.g. emails or short strings) before committing to Firestore', async () => {
      let fetchCalls = 0;
      const fetchSpy: typeof fetch = async () => {
        fetchCalls += 1;
        return new Response('should-not-be-called', { status: 500 });
      };
      for (const badOpId of ['short', 'user@example.test', 'has spaces/bad']) {
        const res = await commitGamePublishUpdate({
          projectId: TEST_PROJECT,
          gameId: 'g_bad_op',
          callerIdToken: 'caller-bearer-jwt',
          expectedUpdateTime: '2026-12-30T12:00:00Z',
          payload: {
            status: 'published',
            activeBuildId: 'bld_1',
            launchUrl: 'https://games.workers.dev/g/g_bad_op/bld_1/index.html',
            buildSizeBytes: 100,
            buildFileCount: 1,
            publishedAt: 'REQUEST_TIME',
            publishOperationId: badOpId,
            publishFencingToken: 1,
            updatedAt: '2026-12-30T12:00:01.000Z',
          },
          fetchImpl: fetchSpy,
        });
        expect(res).toEqual({
          ok: false,
          outcome: 'rejected',
          status: 400,
          reason: 'invalid_publish_operation_id',
        });
      }
      expect(fetchCalls).toBe(0);
    });

    it('commits status unpublished without storagePrefix or entryPoint on unpublish route', async () => {
      const b1 = await uploadReadyBuild('game-unpub-status');
      const token = await makeJwt();
      const mockFs = createMockFirestoreFetch();
      const capturedCommits: Array<{
        fields: Record<string, unknown>;
        fieldPaths: string[];
        updateTransforms?: Array<{ fieldPath: string; setToServerValue: string }>;
      }> = [];
      const trackingFetch: typeof fetch = async (input, init) => {
        if (String(input).endsWith(':commit')) {
          const parsed = JSON.parse(String(init?.body)) as {
            writes: Array<{
              update: { fields: Record<string, unknown> };
              updateMask: { fieldPaths: string[] };
              updateTransforms?: Array<{ fieldPath: string; setToServerValue: string }>;
            }>;
          };
          const w = parsed.writes[0]!;
          capturedCommits.push({
            fields: w.update.fields,
            fieldPaths: w.updateMask.fieldPaths,
            updateTransforms: w.updateTransforms,
          });
        }
        return mockFs.fetchImpl(input, init);
      };

      const pubRes = await handleGamesWorkerRequest(
        new Request('https://games.workers.dev/api/games/game-unpub-status/publish', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Idempotency-Key': 'idem-pub-stat-1' },
          body: JSON.stringify({ buildId: b1 }),
        }),
        env,
        baseDeps({ fetchImpl: trackingFetch }),
      );
      expect(pubRes.status).toBe(200);
      expect(((await pubRes.json()) as { publishedAt: string }).publishedAt).toBe('2026-12-30T12:00:01Z');

      const unpubRes = await handleGamesWorkerRequest(
        new Request('https://games.workers.dev/api/games/game-unpub-status/unpublish', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Idempotency-Key': 'idem-unpub-stat-2' },
          body: JSON.stringify({}),
        }),
        env,
        baseDeps({ fetchImpl: trackingFetch }),
      );
      expect(unpubRes.status).toBe(200);
      expect(capturedCommits).toHaveLength(2);
      expect(capturedCommits[0]!.fields.status).toEqual({ stringValue: 'published' });
      expect(capturedCommits[0]!.fields.publishedAt).toBeUndefined();
      expect(capturedCommits[0]!.fieldPaths).not.toContain('publishedAt');
      expect(capturedCommits[0]!.updateTransforms).toEqual([
        { fieldPath: 'publishedAt', setToServerValue: 'REQUEST_TIME' },
        { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
      ]);
      expect(capturedCommits[1]!.fields.status).toEqual({ stringValue: 'unpublished' });
      expect(capturedCommits[1]!.fields.publishedAt).toEqual({ nullValue: null });
      expect(capturedCommits[1]!.fieldPaths).toContain('publishedAt');
      expect(capturedCommits[1]!.updateTransforms).toEqual([
        { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
      ]);
      for (const commit of capturedCommits) {
        expect(commit.fields.storagePrefix).toBeUndefined();
        expect(commit.fields.entryPoint).toBeUndefined();
        expect(commit.fieldPaths).not.toContain('storagePrefix');
        expect(commit.fieldPaths).not.toContain('entryPoint');
      }
    });

    it('retains lock on ambiguous publish timeout and blocks retry after lock expiry', async () => {
      const b1 = await uploadReadyBuild('game-amb');
      const token = await makeJwt();
      const timeoutFetch: typeof fetch = async (input) => {
        if (String(input).endsWith(':commit')) {
          const err = new Error('timed out');
          err.name = 'TimeoutError';
          throw err;
        }
        return new Response(JSON.stringify({ updateTime: '2026-12-30T12:00:00Z', fields: {} }), { status: 200 });
      };

      const amb = await handleGamesWorkerRequest(
        new Request('https://games.workers.dev/api/games/game-amb/publish', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Idempotency-Key': 'idem-amb-pub' },
          body: JSON.stringify({ buildId: b1 }),
        }),
        env,
        baseDeps({ fetchImpl: timeoutFetch }),
      );
      expect(amb.status).toBe(504);
      expect(await getPublishLock(db, 'game-amb')).not.toBeNull();

      const afterExpiryMs = BASE_NOW_MS + PROVISIONAL_LIMITS.lockTtlSeconds * 1000 + 5_000;
      const retry = await handleGamesWorkerRequest(
        new Request('https://games.workers.dev/api/games/game-amb/publish', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Idempotency-Key': 'idem-amb-retry' },
          body: JSON.stringify({ buildId: b1 }),
        }),
        env,
        baseDeps({ nowMs: () => afterExpiryMs, fetchImpl: timeoutFetch }),
      );
      expect(retry.status).toBe(409);
      expect(((await retry.json()) as { code: string }).code).toBe('expired_lock_requires_reconciliation');
    });

    it('rejects reconciling an active non-expired lock with 409 lock_not_expired', async () => {
      const b1 = await uploadReadyBuild('game-active-rec');
      const token = await makeJwt();
      await acquirePublishLock({
        db,
        gameId: 'game-active-rec',
        idempotencyKey: 'idem-act-1',
        operationType: 'publish',
        targetBuildId: b1,
        actorUid: 'u1',
        nowIso: new Date(BASE_NOW_MS).toISOString(),
        lockExpiresAtIso: new Date(BASE_NOW_MS + 300_000).toISOString(),
      });
      const res = await handleGamesWorkerRequest(
        new Request('https://games.workers.dev/api/games/game-active-rec/reconcile', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
        }),
        env,
        baseDeps(),
      );
      expect(res.status).toBe(409);
      expect(((await res.json()) as { code: string }).code).toBe('lock_not_expired');
    });

    it('fails closed (503) and retains lock when reconcile cannot read Firestore', async () => {
      const b1 = await uploadReadyBuild('game-rec-503');
      const token = await makeJwt();
      await acquirePublishLock({
        db,
        gameId: 'game-rec-503',
        idempotencyKey: 'idem-rec-503',
        operationType: 'publish',
        targetBuildId: b1,
        actorUid: 'u1',
        nowIso: new Date(BASE_NOW_MS).toISOString(),
        lockExpiresAtIso: new Date(BASE_NOW_MS + 1000).toISOString(),
      });
      const res = await handleGamesWorkerRequest(
        new Request('https://games.workers.dev/api/games/game-rec-503/reconcile', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
        }),
        env,
        baseDeps({
          nowMs: () => BASE_NOW_MS + 2000,
          fetchImpl: async () => new Response('down', { status: 503 }),
        }),
      );
      expect(res.status).toBe(503);
      expect(await getPublishLock(db, 'game-rec-503')).not.toBeNull();
    });

    it('reconciles committed expired publish lock to committed_reconciled', async () => {
      const b1 = await uploadReadyBuild('game-rec-ok');
      const token = await makeJwt();
      await acquirePublishLock({
        db,
        gameId: 'game-rec-ok',
        idempotencyKey: 'idem-rec-ok',
        operationType: 'publish',
        targetBuildId: b1,
        actorUid: 'u1',
        nowIso: new Date(BASE_NOW_MS).toISOString(),
        lockExpiresAtIso: new Date(BASE_NOW_MS + 1000).toISOString(),
      });
      const res = await handleGamesWorkerRequest(
        new Request('https://games.workers.dev/api/games/game-rec-ok/reconcile', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
        }),
        env,
        baseDeps({
          nowMs: () => BASE_NOW_MS + 2000,
          fetchImpl: async () =>
            new Response(
              JSON.stringify({
                updateTime: '2026-12-30T12:00:01Z',
                fields: {
                  publishOperationId: { stringValue: 'idem-rec-ok' },
                  publishFencingToken: { integerValue: '1' },
                },
              }),
              { status: 200 },
            ),
        }),
      );
      expect(res.status).toBe(200);
      expect(((await res.json()) as { outcome: string }).outcome).toBe('committed_reconciled');
      expect(await getPublishLock(db, 'game-rec-ok')).toBeNull();
      expect((await getPublishState(db, 'game-rec-ok'))?.active_build_id).toBe(b1);
    });

    it('aborts expired lock and restores previous status when Firestore holds strictly lower token', async () => {
      const b1 = await uploadReadyBuild('game-rec-lower');
      const token = await makeJwt();
      const mockFs = createMockFirestoreFetch();
      await handleGamesWorkerRequest(
        new Request('https://games.workers.dev/api/games/game-rec-lower/publish', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Idempotency-Key': 'idem-low-1' },
          body: JSON.stringify({ buildId: b1 }),
        }),
        env,
        baseDeps({ fetchImpl: mockFs.fetchImpl }),
      );
      await acquirePublishLock({
        db,
        gameId: 'game-rec-lower',
        idempotencyKey: 'idem-low-2',
        operationType: 'unpublish',
        targetBuildId: null,
        actorUid: 'u1',
        nowIso: new Date(BASE_NOW_MS).toISOString(),
        lockExpiresAtIso: new Date(BASE_NOW_MS + 1000).toISOString(),
      });
      await markOperationAmbiguous({
        db,
        gameId: 'game-rec-lower',
        fencingToken: 2,
        idempotencyKey: 'idem-low-2',
        pauseDelivery: true,
        reason: 'timeout',
        nowIso: new Date(BASE_NOW_MS).toISOString(),
      });
      expect((await getPublishState(db, 'game-rec-lower'))?.status).toBe('reconciling');

      const rec = await handleGamesWorkerRequest(
        new Request('https://games.workers.dev/api/games/game-rec-lower/reconcile', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
        }),
        env,
        baseDeps({ nowMs: () => BASE_NOW_MS + 2000, fetchImpl: mockFs.fetchImpl }),
      );
      expect(rec.status).toBe(200);
      expect(((await rec.json()) as { outcome: string }).outcome).toBe('aborted_not_committed');
      expect((await getPublishState(db, 'game-rec-lower'))?.status).toBe('published');
      expect(await getPublishLock(db, 'game-rec-lower')).toBeNull();
    });

    it('fails closed (503) and retains lock when Firestore holds conflicting higher token', async () => {
      const b1 = await uploadReadyBuild('game-rec-conflict');
      const token = await makeJwt();
      await acquirePublishLock({
        db,
        gameId: 'game-rec-conflict',
        idempotencyKey: 'idem-conf-1',
        operationType: 'publish',
        targetBuildId: b1,
        actorUid: 'u1',
        nowIso: new Date(BASE_NOW_MS).toISOString(),
        lockExpiresAtIso: new Date(BASE_NOW_MS + 1000).toISOString(),
      });
      const rec = await handleGamesWorkerRequest(
        new Request('https://games.workers.dev/api/games/game-rec-conflict/reconcile', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
        }),
        env,
        baseDeps({
          nowMs: () => BASE_NOW_MS + 2000,
          fetchImpl: async () =>
            new Response(
              JSON.stringify({
                updateTime: '2026-12-30T12:00:05Z',
                fields: {
                  publishOperationId: { stringValue: 'some-other-op' },
                  publishFencingToken: { integerValue: '5' },
                },
              }),
              { status: 200 },
            ),
        }),
      );
      expect(rec.status).toBe(503);
      expect(((await rec.json()) as { code: string }).code).toBe('firestore_token_conflict');
      expect(await getPublishLock(db, 'game-rec-conflict')).not.toBeNull();
    });

    it('pauses delivery on ambiguous unpublish and reconciles committed unpublish', async () => {
      const b1 = await uploadReadyBuild('game-unpub-rec');
      const token = await makeJwt();
      const mockFs = createMockFirestoreFetch();

      await handleGamesWorkerRequest(
        new Request('https://games.workers.dev/api/games/game-unpub-rec/publish', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Idempotency-Key': 'idem-ur-1' },
          body: JSON.stringify({ buildId: b1 }),
        }),
        env,
        baseDeps({ fetchImpl: mockFs.fetchImpl }),
      );

      const timeoutCommit: typeof fetch = async (input) => {
        if (String(input).endsWith(':commit')) {
          mockFs.setState({ fsToken: 2, fsOpId: 'idem-ur-2', fsUpdateTime: '2026-12-30T12:00:02Z' });
          const err = new Error('timed out');
          err.name = 'TimeoutError';
          throw err;
        }
        return new Response(
          JSON.stringify({
            updateTime: mockFs.getState().fsUpdateTime,
            fields: {
              publishFencingToken: { integerValue: String(mockFs.getState().fsToken) },
              publishOperationId: { stringValue: String(mockFs.getState().fsOpId) },
            },
          }),
          { status: 200 },
        );
      };

      const unpub = await handleGamesWorkerRequest(
        new Request('https://games.workers.dev/api/games/game-unpub-rec/unpublish', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Idempotency-Key': 'idem-ur-2' },
          body: JSON.stringify({}),
        }),
        env,
        baseDeps({ fetchImpl: timeoutCommit }),
      );
      expect(unpub.status).toBe(504);
      expect((await getPublishState(db, 'game-unpub-rec'))?.status).toBe('reconciling');

      const blocked = await handleGamesWorkerRequest(
        new Request(`https://games.workers.dev/g/game-unpub-rec/${b1}/index.html`),
        env,
        baseDeps(),
      );
      expect(blocked.status).toBe(404);

      const afterExpiryMs = BASE_NOW_MS + PROVISIONAL_LIMITS.lockTtlSeconds * 1000 + 5_000;
      const rec = await handleGamesWorkerRequest(
        new Request('https://games.workers.dev/api/games/game-unpub-rec/reconcile', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
        }),
        env,
        baseDeps({ nowMs: () => afterExpiryMs, fetchImpl: mockFs.fetchImpl }),
      );
      expect(rec.status).toBe(200);
      expect(((await rec.json()) as { outcome: string }).outcome).toBe('committed_reconciled');
      expect((await getPublishState(db, 'game-unpub-rec'))?.status).toBe('unpublished');
    });

    it('rejects pausing delivery via markOperationAmbiguous when no matching lock exists', async () => {
      const b1 = await uploadReadyBuild('game-no-pause');
      const token = await makeJwt();
      const mockFs = createMockFirestoreFetch();
      await handleGamesWorkerRequest(
        new Request('https://games.workers.dev/api/games/game-no-pause/publish', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Idempotency-Key': 'idem-np-1' },
          body: JSON.stringify({ buildId: b1 }),
        }),
        env,
        baseDeps({ fetchImpl: mockFs.fetchImpl }),
      );
      // Lock is already released after commit; markOperationAmbiguous MUST NOT pause delivery!
      const res = await markOperationAmbiguous({
        db,
        gameId: 'game-no-pause',
        fencingToken: 1,
        idempotencyKey: 'idem-np-1',
        pauseDelivery: true,
        reason: 'late_error',
        nowIso: new Date(BASE_NOW_MS).toISOString(),
      });
      expect(res).toEqual({ ok: false, reason: 'stale_fencing_token' });
      expect((await getPublishState(db, 'game-no-pause'))?.status).toBe('published');
    });
  });

  // ---------------------------------------------------------------------------
  // 10. Delivery authorization & headers
  // ---------------------------------------------------------------------------
  describe('private published delivery authorization', () => {
    it('rejects delivery for unpublished builds with 404', async () => {
      const b1 = await uploadReadyBuild('g_deliv_unpub');
      const res = await handleGamesWorkerRequest(
        new Request(`https://games.workers.dev/g/g_deliv_unpub/${b1}/index.html`),
        env,
        baseDeps(),
      );
      expect(res.status).toBe(404);
    });

    it('rejects delivery when buildId does not match the active published build', async () => {
      const b1 = await uploadReadyBuild('g_deliv_old');
      const b2 = await uploadReadyBuild('g_deliv_old');
      const token = await makeJwt();
      const mockFs = createMockFirestoreFetch();

      await handleGamesWorkerRequest(
        new Request('https://games.workers.dev/api/games/g_deliv_old/publish', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Idempotency-Key': 'idem-do-1' },
          body: JSON.stringify({ buildId: b1 }),
        }),
        env,
        baseDeps({ fetchImpl: mockFs.fetchImpl }),
      );
      await handleGamesWorkerRequest(
        new Request('https://games.workers.dev/api/games/g_deliv_old/publish', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Idempotency-Key': 'idem-do-2' },
          body: JSON.stringify({ buildId: b2 }),
        }),
        env,
        baseDeps({ fetchImpl: mockFs.fetchImpl }),
      );

      const oldRes = await handleGamesWorkerRequest(
        new Request(`https://games.workers.dev/g/g_deliv_old/${b1}/index.html`),
        env,
        baseDeps(),
      );
      expect(oldRes.status).toBe(404);
    });

    it('rejects delivery with invalid encoded or normalized traversal paths', async () => {
      const encodedSlash = await handleGamesWorkerRequest(
        new Request('https://games.workers.dev/g/g1/bld_1/assets/..%2fsecret.html'),
        env,
        baseDeps(),
      );
      expect(encodedSlash.status).toBe(400);

      // WHATWG URL collapses %2e%2e/ before routing, failing closed with 404.
      const collapsed = await handleGamesWorkerRequest(
        new Request('https://games.workers.dev/g/g1/bld_1/%2e%2e/secret.html'),
        env,
        baseDeps(),
      );
      expect(collapsed.status).toBe(404);
    });

    it('serves active published build asset with CSP and nosniff headers', async () => {
      const b1 = await uploadReadyBuild('g_deliv_ok');
      const token = await makeJwt();
      const mockFs = createMockFirestoreFetch();
      await handleGamesWorkerRequest(
        new Request('https://games.workers.dev/api/games/g_deliv_ok/publish', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Idempotency-Key': 'idem-ok-1' },
          body: JSON.stringify({ buildId: b1 }),
        }),
        env,
        baseDeps({ fetchImpl: mockFs.fetchImpl }),
      );
      const res = await handleGamesWorkerRequest(
        new Request(`https://games.workers.dev/g/g_deliv_ok/${b1}/index.html`),
        env,
        baseDeps(),
      );
      expect(res.status).toBe(200);
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      expect(res.headers.get('referrer-policy')).toBe('no-referrer');
      expect(res.headers.get('content-security-policy')).toBe(
        buildGameDeliveryCsp(new Set([TEST_ORIGIN])),
      );
    });

    it('returns 404 for unknown asset paths within an active published build', async () => {
      const b1 = await uploadReadyBuild('g_deliv_missing');
      const token = await makeJwt();
      const mockFs = createMockFirestoreFetch();
      await handleGamesWorkerRequest(
        new Request('https://games.workers.dev/api/games/g_deliv_missing/publish', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Idempotency-Key': 'idem-miss-1' },
          body: JSON.stringify({ buildId: b1 }),
        }),
        env,
        baseDeps({ fetchImpl: mockFs.fetchImpl }),
      );
      const res = await handleGamesWorkerRequest(
        new Request(`https://games.workers.dev/g/g_deliv_missing/${b1}/nonexistent.js`),
        env,
        baseDeps(),
      );
      expect(res.status).toBe(404);
    });
  });
});
