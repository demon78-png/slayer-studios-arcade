import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_FIRESTORE_DATABASE_ID,
  resolveFirestoreDatabaseId,
  validateGamesWorkerConfig,
} from './src/config';
import { checkIsAdminDetailed, resetJwkCacheForTesting } from './src/firebaseAuth';
import { commitGamePublishUpdate, readGameDocument } from './src/firestoreClient';
import {
  etagMatchesIfNoneMatch,
  parseHttpByteRange,
  runLifecycleMaintenance,
} from './src/lifecycle';
import { handleGamesWorkerRequest, MAX_JSON_BODY_BYTES } from './src/router';
import type {
  AuditLogRow,
  BuildGcTombstoneRow,
  D1DatabaseLike,
  D1PreparedStatementLike,
  D1RunResult,
  GameBuildFileRow,
  GameBuildRow,
  GameIdempotencyRow,
  GamePublishLockRow,
  GamePublishOperationRow,
  GamePublishStateRow,
  GamesWorkerEnv,
  R2BucketLike,
  R2GetOptionsLike,
  R2ObjectBodyLike,
  R2ObjectLike,
  R2PutOptionsLike,
  R2RangeLike,
  UploadIdempotencyRow,
} from './src/types';

const TEST_PROJECT = 'slayer-studio-arcade';
const TEST_NAMED_DB = 'ai-studio-slayerstudiosarc-711f42e6-b5e6-4e21-8247-e3273d1193df';
const TEST_ORIGIN = 'https://demon78-png.github.io';
const TEST_PREVIEW_SECRET = 'phase2a-test-secret-must-be-at-least-32-bytes-long!';
const BASE_NOW_MS = Date.parse('2026-12-31T12:00:00.000Z');
const VALID_HTML = new TextEncoder().encode('<!doctype html><html><body>0123456789ABCDEF</body></html>');

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i] ?? 0);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest('SHA-256', copy);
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

async function generateTestKeyPair(kid = 'p2a-kid-1'): Promise<{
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

async function signJwt(privateKey: CryptoKey, uid = 'admin_uid_1'): Promise<string> {
  const enc = new TextEncoder();
  const nowSec = Math.floor(BASE_NOW_MS / 1000);
  const h = toBase64Url(enc.encode(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: 'p2a-kid-1' })));
  const p = toBase64Url(
    enc.encode(
      JSON.stringify({
        iss: `https://securetoken.google.com/${TEST_PROJECT}`,
        aud: TEST_PROJECT,
        sub: uid,
        iat: nowSec - 10,
        exp: nowSec + 3600,
        auth_time: nowSec - 10,
        email: 'admin@example.test',
        email_verified: true,
      }),
    ),
  );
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

class Phase2AInMemoryD1 implements D1DatabaseLike {
  states = new Map<string, GamePublishStateRow>();
  locks = new Map<string, GamePublishLockRow>();
  operations = new Map<string, GamePublishOperationRow>();
  builds = new Map<string, GameBuildRow>();
  files = new Map<string, GameBuildFileRow>();
  idempotency = new Map<string, GameIdempotencyRow>();
  quotas = new Map<string, QuotaRow>();
  auditLogs: AuditLogRow[] = [];
  uploadIdempotency = new Map<string, UploadIdempotencyRow>();
  tombstones = new Map<string, BuildGcTombstoneRow>();
  failNextBuildInsert = false;
  failNextConfirmUnpublish = false;
  throwNextConfirmUnpublish = false;

  prepare(query: string): D1PreparedStatementLike {
    const db = this;
    const sql = query.replace(/\s+/g, ' ').trim();
    let params: unknown[] = [];
    const stmt: D1PreparedStatementLike = {
      bind(...values: unknown[]) {
        params = values;
        return stmt;
      },
      async first<T = Record<string, unknown>>(): Promise<T | null> {
        return db.execFirst(sql, params) as T | null;
      },
      async all<T = Record<string, unknown>>(): Promise<{ success: boolean; results?: T[] }> {
        return { success: true, results: db.execAll(sql, params) as T[] };
      },
      async run(): Promise<D1RunResult> {
        return db.execRun(sql, params);
      },
    };
    return stmt;
  }

  async batch(statements: D1PreparedStatementLike[]): Promise<D1RunResult[]> {
    const out: D1RunResult[] = [];
    for (const stmt of statements) {
      out.push(await stmt.run());
    }
    return out;
  }

  private execFirst(sql: string, p: unknown[]): unknown {
    if (sql.includes('FROM game_upload_idempotency WHERE idempotency_key = ?')) {
      return this.uploadIdempotency.get(String(p[0])) ?? null;
    }
    if (sql.includes('FROM game_publish_state s JOIN game_builds b')) {
      const [gameId, buildId, path] = p as [string, string, string];
      const s = this.states.get(gameId);
      if (!s || s.status !== 'published' || s.active_build_id !== buildId) return null;
      const b = this.builds.get(buildId);
      if (!b || b.game_id !== gameId || b.status !== 'published') return null;
      const f = this.files.get(`${buildId}::${path}`);
      if (!f || f.uploaded_at === null) return null;
      return { ...f };
    }
    if (sql.includes('FROM game_builds b JOIN game_build_files f')) {
      const [gameId, buildId, path] = p as [string, string, string];
      const b = this.builds.get(buildId);
      if (!b || b.game_id !== gameId) return null;
      if (!['ready', 'published', 'archived', 'unpublished'].includes(b.status)) return null;
      const f = this.files.get(`${buildId}::${path}`);
      if (!f || f.uploaded_at === null) return null;
      return { ...f };
    }
    if (sql.startsWith('SELECT idempotency_key, game_id, operation_type, fencing_token')) {
      return this.idempotency.get(String(p[0])) ?? null;
    }
    if (sql.startsWith('SELECT game_id, fencing_token, idempotency_key, operation_type, target_build_id')) {
      return this.locks.get(String(p[0])) ?? null;
    }
    if (sql.startsWith('SELECT game_id, last_fencing_token, active_build_id')) {
      return this.states.get(String(p[0])) ?? null;
    }
    if (sql.startsWith('SELECT build_id, game_id, storage_prefix, entry_point')) {
      const b = this.builds.get(String(p[1]));
      return b && b.game_id === String(p[0]) ? { ...b } : null;
    }
    throw new Error(`Unhandled execFirst: ${sql}`);
  }

  private execAll(sql: string, p: unknown[]): unknown[] {
    if (sql.includes("FROM game_builds WHERE status = 'uploading' AND expires_at < ?")) {
      const nowIso = String(p[0]);
      const limit = Number(p[1]);
      return Array.from(this.builds.values())
        .filter((b) => b.status === 'uploading' && b.expires_at < nowIso)
        .sort((a, b) => a.expires_at.localeCompare(b.expires_at))
        .slice(0, limit)
        .map((b) => ({ ...b }));
    }
    if (sql.includes("FROM game_builds b LEFT JOIN game_build_gc_tombstones t")) {
      const cutoff = String(p[0]);
      const limit = Number(p[1]);
      return Array.from(this.builds.values())
        .filter((b) => b.status === 'failed' && b.expires_at < cutoff && !this.tombstones.has(b.build_id))
        .sort((a, b) => a.expires_at.localeCompare(b.expires_at))
        .slice(0, limit)
        .map((b) => ({ ...b }));
    }
    if (sql.startsWith('SELECT object_key FROM game_build_files WHERE build_id = ?')) {
      const buildId = String(p[0]);
      return Array.from(this.files.values())
        .filter((f) => f.build_id === buildId)
        .map((f) => ({ object_key: f.object_key }));
    }
    if (sql.includes('FROM game_publish_locks WHERE lock_expires_at < ?')) {
      const nowIso = String(p[0]);
      const limit = Number(p[1]);
      return Array.from(this.locks.values())
        .filter((l) => l.lock_expires_at < nowIso)
        .slice(0, limit)
        .map((l) => ({ ...l }));
    }
    if (sql.includes('FROM audit_logs WHERE game_id = ?')) {
      const gameId = String(p[0]);
      return this.auditLogs.filter((r) => r.game_id === gameId);
    }
    throw new Error(`Unhandled execAll: ${sql}`);
  }

  private execRun(sql: string, p: unknown[]): D1RunResult {
    if (sql.startsWith('INSERT INTO audit_logs')) {
      const [auditId, gameId, buildId, actorUid, action, detailJson, createdAt] = p as [
        string,
        string | null,
        string | null,
        string | null,
        AuditLogRow['action'],
        string | null,
        string,
      ];
      this.auditLogs.push({
        audit_id: auditId,
        game_id: gameId,
        build_id: buildId,
        actor_uid: actorUid,
        action,
        detail_json: detailJson,
        created_at: createdAt,
      });
      return { success: true, meta: { changes: 1 } };
    }
    if (sql.startsWith('INSERT OR IGNORE INTO game_upload_idempotency')) {
      const [key, gameId, actorUid, buildId, hash, status, json, createdAt] = p as [
        string,
        string,
        string,
        string,
        string,
        number,
        string,
        string,
      ];
      if (!this.uploadIdempotency.has(key)) {
        this.uploadIdempotency.set(key, {
          idempotency_key: key,
          game_id: gameId,
          actor_uid: actorUid,
          build_id: buildId,
          request_hash: hash,
          response_status: status,
          response_json: json,
          created_at: createdAt,
        });
        return { success: true, meta: { changes: 1 } };
      }
      return { success: true, meta: { changes: 0 } };
    }
    if (sql.startsWith('INSERT OR IGNORE INTO game_build_gc_tombstones')) {
      const [buildId, gameId, count, purgedAt] = p as [string, string, number, string];
      if (!this.tombstones.has(buildId)) {
        this.tombstones.set(buildId, {
          build_id: buildId,
          game_id: gameId,
          deleted_object_count: count,
          purged_at: purgedAt,
        });
        return { success: true, meta: { changes: 1 } };
      }
      return { success: true, meta: { changes: 0 } };
    }
    if (sql.startsWith('INSERT OR IGNORE INTO game_quotas')) {
      const isGlobal = sql.includes("'global'");
      const date = String(p[0]);
      const subject = isGlobal ? '__global__' : String(p[1]);
      const scope = isGlobal ? 'global' : 'user';
      const nowIso = String(isGlobal ? p[1] : p[2]);
      const k = `${date}::${scope}::${subject}`;
      if (!this.quotas.has(k)) {
        this.quotas.set(k, {
          quota_date: date,
          scope,
          subject_id: subject,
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
      const byteSize = Number(p[0]);
      const nowIso = String(p[1]);
      const date = String(p[2]);
      const subject = isGlobal ? '__global__' : String(p[3]);
      const scope = isGlobal ? 'global' : 'user';
      const maxBuilds = Number(isGlobal ? p[3] : p[4]);
      const maxBytes = Number(isGlobal ? p[5] : p[6]);
      const q = this.quotas.get(`${date}::${scope}::${subject}`);
      if (!q || q.build_count + 1 > maxBuilds || q.byte_count + byteSize > maxBytes) {
        return { success: true, meta: { changes: 0 } };
      }
      q.build_count += 1;
      q.byte_count += byteSize;
      q.updated_at = nowIso;
      return { success: true, meta: { changes: 1 } };
    }
    if (sql.startsWith('UPDATE game_quotas SET build_count = MAX(0, build_count - 1)')) {
      const isGlobal = sql.includes("scope = 'global'");
      const byteSize = Number(p[0]);
      const nowIso = String(p[1]);
      const date = String(p[2]);
      const subject = isGlobal ? '__global__' : String(p[3]);
      const scope = isGlobal ? 'global' : 'user';
      const q = this.quotas.get(`${date}::${scope}::${subject}`);
      if (!q) return { success: true, meta: { changes: 0 } };
      q.build_count = Math.max(0, q.build_count - 1);
      q.byte_count = Math.max(0, q.byte_count - byteSize);
      q.updated_at = nowIso;
      return { success: true, meta: { changes: 1 } };
    }
    if (sql.startsWith('INSERT INTO game_builds')) {
      if (this.failNextBuildInsert) {
        this.failNextBuildInsert = false;
        throw new Error('D1_SIMULATED_INSERT_FAILURE');
      }
      const [buildId, gameId, storagePrefix, entryPoint, count, bytes, createdBy, createdAt, expiresAt] =
        p as [string, string, string, string, number, number, string, string, string];
      this.builds.set(buildId, {
        build_id: buildId,
        game_id: gameId,
        storage_prefix: storagePrefix,
        entry_point: entryPoint,
        status: 'uploading',
        publish_fencing_token: null,
        expected_file_count: count,
        expected_total_bytes: bytes,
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
      const [buildId, path, objectKey, contentType, sizeBytes, sha] = p as [
        string,
        string,
        string,
        string,
        number,
        string,
      ];
      this.files.set(`${buildId}::${path}`, {
        build_id: buildId,
        path,
        object_key: objectKey,
        content_type: contentType,
        size_bytes: sizeBytes,
        sha256_hex: sha,
        etag: null,
        uploaded_at: null,
      });
      return { success: true, meta: { changes: 1 } };
    }
    if (sql.startsWith("UPDATE game_builds SET status = 'failed'")) {
      const [gameId, buildId] = p as [string, string];
      const b = this.builds.get(buildId);
      if (!b || b.game_id !== gameId || b.status !== 'uploading') {
        return { success: true, meta: { changes: 0 } };
      }
      b.status = 'failed';
      return { success: true, meta: { changes: 1 } };
    }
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
      if (!s || this.locks.has(gameId)) return { success: true, meta: { changes: 0 } };
      s.last_fencing_token += 1;
      s.updated_at = nowIso;
      return { success: true, meta: { changes: 1 } };
    }
    if (sql.startsWith('INSERT INTO game_publish_locks')) {
      const [idempotencyKey, opType, targetBuildId, lockedBy, acquiredAt, expiresAt, gameId] = p as [
        string,
        'publish' | 'unpublish' | 'rollback',
        string | null,
        string,
        string,
        string,
        string,
        string,
      ];
      const s = this.states.get(gameId);
      if (!s || this.locks.has(gameId)) return { success: true, meta: { changes: 0 } };
      this.locks.set(gameId, {
        game_id: gameId,
        fencing_token: s.last_fencing_token,
        idempotency_key: idempotencyKey,
        operation_type: opType,
        target_build_id: targetBuildId,
        previous_build_id: s.active_build_id,
        previous_status: s.status,
        locked_by: lockedBy,
        lock_acquired_at: acquiredAt,
        lock_expires_at: expiresAt,
      });
      return { success: true, meta: { changes: 1 } };
    }
    if (sql.startsWith('INSERT INTO game_publish_operations')) {
      const [gameId, idempKey] = p as [string, string];
      const lock = this.locks.get(gameId);
      if (!lock || lock.idempotency_key !== idempKey) return { success: true, meta: { changes: 0 } };
      this.operations.set(`${gameId}::${lock.fencing_token}`, {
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
      if (!lock || lock.idempotency_key !== idempKey) return { success: true, meta: { changes: 0 } };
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
      const op = this.operations.get(`${gameId}::${token}`);
      if (!op || op.idempotency_key !== idempKey) return { success: true, meta: { changes: 0 } };
      op.outcome = 'ambiguous';
      op.last_error = reason;
      return { success: true, meta: { changes: 1 } };
    }
    if (sql.startsWith("UPDATE game_publish_state SET status = 'reconciling'")) {
      const [nowIso, gameId, token] = p as [string, string, number];
      const s = this.states.get(gameId);
      if (!s || s.last_fencing_token !== token) return { success: true, meta: { changes: 0 } };
      s.status = 'reconciling';
      s.updated_at = nowIso;
      return { success: true, meta: { changes: 1 } };
    }
    if (sql.startsWith('UPDATE game_publish_operations SET outcome = ?, firestore_update_time = ?')) {
      if (this.throwNextConfirmUnpublish) {
        this.throwNextConfirmUnpublish = false;
        throw new Error('D1_CONFIRM_UNPUBLISH_EXCEPTION');
      }
      if (this.failNextConfirmUnpublish) {
        return { success: true, meta: { changes: 0 } };
      }
      return { success: true, meta: { changes: 1 } };
    }
    if (sql.startsWith("UPDATE game_builds SET status = 'unpublished'")) {
      return { success: true, meta: { changes: 0 } };
    }
    if (sql.startsWith("UPDATE game_publish_state SET active_build_id = NULL, status = 'unpublished'")) {
      return { success: true, meta: { changes: 1 } };
    }
    if (sql.startsWith("UPDATE game_idempotency_keys SET status = 'completed'")) {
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
    throw new Error(`Unhandled execRun: ${sql}`);
  }
}

class RangeAwareInMemoryR2 implements R2BucketLike {
  objects = new Map<string, { bytes: Uint8Array; etag: string; contentType: string; cacheControl?: string }>();
  deletedKeys: string[] = [];

  async put(
    key: string,
    value: ReadableStream<Uint8Array> | ArrayBuffer | ArrayBufferView | Blob | string,
    options?: R2PutOptionsLike,
  ): Promise<R2ObjectLike | null> {
    if (options?.onlyIf?.etagDoesNotMatch === '*' && this.objects.has(key)) {
      return null;
    }
    const bytes = value instanceof Uint8Array ? value : new Uint8Array();
    const etag = `etag-${bytes.byteLength}`;
    this.objects.set(key, {
      bytes,
      etag,
      contentType: options?.httpMetadata?.contentType ?? 'application/octet-stream',
      cacheControl: options?.httpMetadata?.cacheControl,
    });
    return { key, size: bytes.byteLength, etag, httpMetadata: options?.httpMetadata };
  }

  async get(key: string, options?: R2GetOptionsLike): Promise<R2ObjectBodyLike | null> {
    const obj = this.objects.get(key);
    if (!obj) return null;
    let slice = obj.bytes;
    let range: R2RangeLike | undefined;
    if (options?.range && !(options.range instanceof Headers)) {
      const offset = options.range.offset ?? 0;
      const length = options.range.length ?? obj.bytes.byteLength - offset;
      slice = obj.bytes.subarray(offset, offset + length);
      range = { offset, length: slice.byteLength };
    }
    return {
      key,
      size: obj.bytes.byteLength,
      etag: obj.etag,
      httpMetadata: { contentType: obj.contentType, cacheControl: obj.cacheControl },
      range,
      body: streamFromBytes(slice),
    };
  }

  async head(key: string): Promise<R2ObjectLike | null> {
    const obj = this.objects.get(key);
    if (!obj) return null;
    return { key, size: obj.bytes.byteLength, etag: obj.etag };
  }

  async delete(key: string | string[]): Promise<void> {
    if (Array.isArray(key)) {
      for (const k of key) {
        this.deletedKeys.push(k);
        this.objects.delete(k);
      }
      return;
    }
    this.deletedKeys.push(key);
    this.objects.delete(key);
  }
}

describe('M12 Phase 2A refinements', () => {
  let db: Phase2AInMemoryD1;
  let bucket: RangeAwareInMemoryR2;
  let keyPair: { publicJwk: JsonWebKey & { kid: string }; privateKey: CryptoKey };
  let env: GamesWorkerEnv;
  let idCounter = 0;

  beforeEach(async () => {
    resetJwkCacheForTesting();
    db = new Phase2AInMemoryD1();
    bucket = new RangeAwareInMemoryR2();
    keyPair = await generateTestKeyPair();
    idCounter = 0;
    env = {
      FIREBASE_PROJECT_ID: TEST_PROJECT,
      FIRESTORE_DATABASE_ID: DEFAULT_FIRESTORE_DATABASE_ID,
      ALLOWED_ORIGINS: TEST_ORIGIN,
      GAME_UPLOADS_ENABLED: 'true',
      PREVIEW_TOKEN_SECRET: TEST_PREVIEW_SECRET,
      GAMES_DB: db,
      GAMES_BUCKET: bucket,
    };
  });

  const makeDeps = (fetchImpl?: typeof fetch) => ({
    getJwk: async () => keyPair.publicJwk,
    nowMs: () => BASE_NOW_MS,
    generateId: () => `id${++idCounter}`,
    fetchImpl:
      fetchImpl ??
      (async () =>
        new Response(JSON.stringify({ fields: { role: { stringValue: 'admin' } } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })),
  });

  describe('migration 0002 & config validation', () => {
    it('defines additive tables and indexes in 0002_lifecycle_and_audit.sql without destructive DDL', () => {
      const sql = readFileSync(
        resolve(process.cwd(), 'games-worker/migrations/0002_lifecycle_and_audit.sql'),
        'utf8',
      );
      expect(sql).toContain('CREATE TABLE IF NOT EXISTS audit_logs');
      expect(sql).toContain('CREATE TABLE IF NOT EXISTS game_upload_idempotency');
      expect(sql).toContain('CREATE TABLE IF NOT EXISTS game_build_gc_tombstones');
      expect(sql).toContain('CREATE INDEX IF NOT EXISTS idx_audit_logs_game_created');
      expect(sql).toContain('CREATE INDEX IF NOT EXISTS idx_game_builds_status_expires');
      expect(sql).not.toMatch(/\b(DROP|ALTER|DELETE|TRUNCATE)\b/i);
    });

    it('defaults FIRESTORE_DATABASE_ID to (default) and accepts valid named database IDs', () => {
      expect(resolveFirestoreDatabaseId(undefined)).toBe('(default)');
      expect(resolveFirestoreDatabaseId('')).toBe('(default)');
      expect(resolveFirestoreDatabaseId(TEST_NAMED_DB)).toBe(TEST_NAMED_DB);
      expect(resolveFirestoreDatabaseId('../bad-db')).toBeNull();
      expect(resolveFirestoreDatabaseId('UPPER_CASE')).toBeNull();

      const validNamed = validateGamesWorkerConfig({
        ...env,
        FIRESTORE_DATABASE_ID: TEST_NAMED_DB,
        CANONICAL_DELIVERY_ORIGIN: 'https://games.slayer.test',
      });
      expect(validNamed.ok).toBe(true);
      if (validNamed.ok) {
        expect(validNamed.config.firestoreDatabaseId).toBe(TEST_NAMED_DB);
        expect(validNamed.config.canonicalDeliveryOrigin).toBe('https://games.slayer.test');
      }

      const invalidCanonical = validateGamesWorkerConfig({
        ...env,
        CANONICAL_DELIVERY_ORIGIN: 'https://*.example.com',
      });
      expect(invalidCanonical).toEqual({ ok: false, reason: 'invalid_canonical_delivery_origin' });
    });

    it('routes staffRoles, readGameDocument, and commitGamePublishUpdate to the configured named Firestore database', async () => {
      const seenUrls: string[] = [];
      const seenNames: string[] = [];
      const mockFetch: typeof fetch = async (input, init) => {
        const url = String(input);
        seenUrls.push(url);
        if (init?.method === 'POST' && typeof init.body === 'string') {
          const parsed = JSON.parse(init.body) as { writes: Array<{ update: { name: string } }> };
          seenNames.push(parsed.writes[0]?.update.name ?? '');
          return new Response(JSON.stringify({ writeResults: [{ updateTime: '2026-12-31T12:00:01Z' }] }), {
            status: 200,
          });
        }
        if (url.includes('/staffRoles/')) {
          return new Response(JSON.stringify({ fields: { role: { stringValue: 'admin' } } }), { status: 200 });
        }
        return new Response(JSON.stringify({ updateTime: '2026-12-31T12:00:00Z', fields: {} }), { status: 200 });
      };

      const adminRes = await checkIsAdminDetailed(
        { uid: 'u1', email: 'a@b.test', emailVerified: true, token: 'tok' },
        TEST_PROJECT,
        mockFetch,
        2000,
        null,
        TEST_NAMED_DB,
      );
      expect(adminRes).toEqual({ ok: true, isAdmin: true });

      const readRes = await readGameDocument({
        projectId: TEST_PROJECT,
        databaseId: TEST_NAMED_DB,
        gameId: 'g1',
        callerIdToken: 'tok',
        fetchImpl: mockFetch,
      });
      expect(readRes.ok).toBe(true);

      const commitRes = await commitGamePublishUpdate({
        projectId: TEST_PROJECT,
        databaseId: TEST_NAMED_DB,
        gameId: 'g1',
        callerIdToken: 'tok',
        expectedUpdateTime: '2026-12-31T12:00:00Z',
        payload: {
          status: 'published',
          activeBuildId: 'bld_1',
          launchUrl: 'https://games.slayer.test/g/g1/bld_1/index.html',
          buildSizeBytes: 100,
          buildFileCount: 1,
          publishedAt: 'REQUEST_TIME',
          publishOperationId: 'idem-named-db-1',
          publishFencingToken: 1,
          updatedAt: '2026-12-31T12:00:00Z',
        },
        fetchImpl: mockFetch,
      });
      expect(commitRes.ok).toBe(true);
      expect(seenUrls.every((u) => u.includes(`/databases/${TEST_NAMED_DB}/`))).toBe(true);
      expect(seenNames[0]).toBe(`projects/${TEST_PROJECT}/databases/${TEST_NAMED_DB}/documents/games/g1`);
    });
  });

  describe('HTTP Range, ETag, and 304 delivery', () => {
    it('parses byte ranges strictly and rejects malformed or multipart ranges', () => {
      expect(parseHttpByteRange(null, 100)).toEqual({ ok: true, kind: 'none' });
      expect(parseHttpByteRange('bytes=0-9', 100)).toEqual({
        ok: true,
        kind: 'range',
        range: { start: 0, end: 9, length: 10 },
      });
      expect(parseHttpByteRange('bytes=90-', 100)).toEqual({
        ok: true,
        kind: 'range',
        range: { start: 90, end: 99, length: 10 },
      });
      expect(parseHttpByteRange('bytes=-15', 100)).toEqual({
        ok: true,
        kind: 'range',
        range: { start: 85, end: 99, length: 15 },
      });
      expect(parseHttpByteRange('bytes=0-1,2-3', 100)).toEqual({
        ok: false,
        reason: 'multipart_not_supported',
      });
      expect(parseHttpByteRange('bytes=120-130', 100)).toEqual({
        ok: false,
        reason: 'unsatisfiable',
      });
      expect(parseHttpByteRange('items=0-5', 100)).toEqual({
        ok: false,
        reason: 'invalid_syntax',
      });
    });

    it('matches ETag values including weak tags and wildcard', () => {
      expect(etagMatchesIfNoneMatch('"abc"', 'abc')).toBe(true);
      expect(etagMatchesIfNoneMatch('W/"abc"', 'abc')).toBe(true);
      expect(etagMatchesIfNoneMatch('*', 'abc')).toBe(true);
      expect(etagMatchesIfNoneMatch('"xyz"', 'abc')).toBe(false);
    });

    it('serves 206 Partial Content, 416 Range Not Satisfiable, and 304 Not Modified on active published builds', async () => {
      const key = 'games/g_range/bld_r1/index.html';
      await bucket.put(key, VALID_HTML, { httpMetadata: { contentType: 'text/html' } });
      db.states.set('g_range', {
        game_id: 'g_range',
        last_fencing_token: 1,
        active_build_id: 'bld_r1',
        status: 'published',
        firestore_update_time: null,
        updated_at: new Date(BASE_NOW_MS).toISOString(),
      });
      db.builds.set('bld_r1', {
        build_id: 'bld_r1',
        game_id: 'g_range',
        storage_prefix: 'games/g_range/bld_r1/',
        entry_point: 'index.html',
        status: 'published',
        publish_fencing_token: 1,
        expected_file_count: 1,
        expected_total_bytes: VALID_HTML.byteLength,
        uploaded_file_count: 1,
        uploaded_total_bytes: VALID_HTML.byteLength,
        created_by: 'admin_uid_1',
        created_at: new Date(BASE_NOW_MS).toISOString(),
        finalized_at: new Date(BASE_NOW_MS).toISOString(),
        expires_at: new Date(BASE_NOW_MS + 3600_000).toISOString(),
        published_at: new Date(BASE_NOW_MS).toISOString(),
      });
      db.files.set('bld_r1::index.html', {
        build_id: 'bld_r1',
        path: 'index.html',
        object_key: key,
        content_type: 'text/html',
        size_bytes: VALID_HTML.byteLength,
        sha256_hex: await sha256Hex(VALID_HTML),
        etag: `etag-${VALID_HTML.byteLength}`,
        uploaded_at: new Date(BASE_NOW_MS).toISOString(),
      });

      const partial = await handleGamesWorkerRequest(
        new Request('https://games.workers.dev/g/g_range/bld_r1/index.html', {
          headers: { Range: 'bytes=0-14' },
        }),
        env,
        makeDeps(),
      );
      expect(partial.status).toBe(206);
      expect(partial.headers.get('content-range')).toBe(`bytes 0-14/${VALID_HTML.byteLength}`);
      expect(partial.headers.get('accept-ranges')).toBe('bytes');
      expect(await partial.text()).toBe('<!doctype html>');

      const badRange = await handleGamesWorkerRequest(
        new Request('https://games.workers.dev/g/g_range/bld_r1/index.html', {
          headers: { Range: 'bytes=9999-' },
        }),
        env,
        makeDeps(),
      );
      expect(badRange.status).toBe(416);

      const notModified = await handleGamesWorkerRequest(
        new Request('https://games.workers.dev/g/g_range/bld_r1/index.html', {
          headers: { 'If-None-Match': `"etag-${VALID_HTML.byteLength}"` },
        }),
        env,
        makeDeps(),
      );
      expect(notModified.status).toBe(304);
      expect(notModified.headers.get('etag')).toBe(`etag-${VALID_HTML.byteLength}`);
    });
  });

  describe('upload-init idempotency, quota refund, UTF-8 body cap, and error boundary', () => {
    it('replays upload session creation for matching Idempotency-Key without charging quota twice', async () => {
      const token = await signJwt(keyPair.privateKey);
      const sha = await sha256Hex(VALID_HTML);
      const body = JSON.stringify({
        entryPoint: 'index.html',
        files: [{ path: 'index.html', contentType: 'text/html', sizeBytes: VALID_HTML.byteLength, sha256Hex: sha }],
      });

      const first = await handleGamesWorkerRequest(
        new Request('https://games.workers.dev/api/games/g_idem/uploads', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
            'Idempotency-Key': 'upload-idem-key-1',
          },
          body,
        }),
        env,
        makeDeps(),
      );
      expect(first.status).toBe(201);
      const firstJson = (await first.json()) as { buildId: string };

      const replay = await handleGamesWorkerRequest(
        new Request('https://games.workers.dev/api/games/g_idem/uploads', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
            'Idempotency-Key': 'upload-idem-key-1',
          },
          body,
        }),
        env,
        makeDeps(),
      );
      expect(replay.status).toBe(201);
      expect(((await replay.json()) as { buildId: string }).buildId).toBe(firstJson.buildId);
      expect(db.builds.size).toBe(1);
      expect(db.quotas.get('2026-12-31::global::__global__')?.build_count).toBe(1);

      const conflict = await handleGamesWorkerRequest(
        new Request('https://games.workers.dev/api/games/g_other/uploads', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
            'Idempotency-Key': 'upload-idem-key-1',
          },
          body,
        }),
        env,
        makeDeps(),
      );
      expect(conflict.status).toBe(409);
    });

    it('refunds reserved daily quota and returns sanitized 500 with X-Request-Id when createBuildSession fails', async () => {
      const token = await signJwt(keyPair.privateKey);
      const sha = await sha256Hex(VALID_HTML);
      db.failNextBuildInsert = true;

      const res = await handleGamesWorkerRequest(
        new Request('https://games.workers.dev/api/games/g_refund/uploads', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            entryPoint: 'index.html',
            files: [{ path: 'index.html', contentType: 'text/html', sizeBytes: VALID_HTML.byteLength, sha256Hex: sha }],
          }),
        }),
        env,
        makeDeps(),
      );
      expect(res.status).toBe(500);
      expect(res.headers.get('x-request-id')).toMatch(/^req_/);
      const errBody = (await res.json()) as { error: string; requestId: string };
      expect(errBody.error).toBe('Internal Games Worker error.');
      expect(db.quotas.get('2026-12-31::global::__global__')?.build_count).toBe(0);
      expect(db.quotas.get('2026-12-31::user::admin_uid_1')?.build_count).toBe(0);
      expect(db.auditLogs.some((r) => r.action === 'upload_quota_refund')).toBe(true);
    });

    it('rejects multi-byte JSON bodies exceeding MAX_JSON_BODY_BYTES in UTF-8 bytes', async () => {
      const token = await signJwt(keyPair.privateKey);
      // 45,000 3-byte CJK chars = 45,000 UTF-16 code units (<128 KiB) but >135,000 UTF-8 bytes (>128 KiB)
      const largeUnicode = '漢'.repeat(Math.ceil(MAX_JSON_BODY_BYTES / 3) + 100);
      const res = await handleGamesWorkerRequest(
        new Request('https://games.workers.dev/api/games/g_utf8/uploads', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ entryPoint: largeUnicode, files: [] }),
        }),
        env,
        makeDeps(),
      );
      expect(res.status).toBe(413);
    });

    it('never persists raw preview token in audit_logs when minting a preview token', async () => {
      const token = await signJwt(keyPair.privateKey);
      db.builds.set('bld_prev', {
        build_id: 'bld_prev',
        game_id: 'g_prev',
        storage_prefix: 'games/g_prev/bld_prev/',
        entry_point: 'index.html',
        status: 'ready',
        publish_fencing_token: null,
        expected_file_count: 1,
        expected_total_bytes: VALID_HTML.byteLength,
        uploaded_file_count: 1,
        uploaded_total_bytes: VALID_HTML.byteLength,
        created_by: 'admin_uid_1',
        created_at: new Date(BASE_NOW_MS).toISOString(),
        finalized_at: new Date(BASE_NOW_MS).toISOString(),
        expires_at: new Date(BASE_NOW_MS + 3600_000).toISOString(),
        published_at: null,
      });

      const res = await handleGamesWorkerRequest(
        new Request('https://games.workers.dev/api/games/g_prev/builds/bld_prev/preview-token', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
        }),
        env,
        makeDeps(),
      );
      expect(res.status).toBe(200);
      const json = (await res.json()) as { token: string };
      const audit = db.auditLogs.find((r) => r.action === 'preview_token_minted');
      expect(audit).toBeDefined();
      expect(audit?.detail_json).not.toContain(json.token);
      expect(audit?.detail_json).toContain('jti');
    });

    it('pauses delivery fail-closed if D1 confirmation throws after Firestore unpublish commits', async () => {
      const token = await signJwt(keyPair.privateKey);
      db.states.set('g_unpub_fail', {
        game_id: 'g_unpub_fail',
        last_fencing_token: 1,
        active_build_id: 'bld_live',
        status: 'published',
        firestore_update_time: '2026-12-31T11:00:00Z',
        updated_at: '2026-12-31T11:00:00Z',
      });
      db.throwNextConfirmUnpublish = true;

      const mockFs: typeof fetch = async (input, init) => {
        const url = String(input);
        if (url.includes('/staffRoles/')) {
          return new Response(JSON.stringify({ fields: { role: { stringValue: 'admin' } } }), { status: 200 });
        }
        if (init?.method === 'POST') {
          return new Response(JSON.stringify({ writeResults: [{ updateTime: '2026-12-31T12:00:00Z' }] }), {
            status: 200,
          });
        }
        return new Response(JSON.stringify({ updateTime: '2026-12-31T11:00:00Z', fields: {} }), { status: 200 });
      };

      const res = await handleGamesWorkerRequest(
        new Request('https://games.workers.dev/api/games/g_unpub_fail/unpublish', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
            'Idempotency-Key': 'unpub-confirm-err-1',
          },
          body: JSON.stringify({}),
        }),
        env,
        makeDeps(mockFs),
      );
      expect(res.status).toBe(503);
      expect(db.states.get('g_unpub_fail')?.status).toBe('reconciling');
      expect(db.auditLogs.some((r) => r.action === 'unpublish_confirm_failed')).toBe(true);
    });
  });

  describe('scheduled lifecycle maintenance & safe GC', () => {
    it('fails closed when D1 or R2 bindings are missing', async () => {
      const summary = await runLifecycleMaintenance({ GAME_UPLOADS_ENABLED: 'false' });
      expect(summary).toEqual({
        skipped: true,
        reason: 'missing_bindings',
        expiredUploadsMarkedFailed: 0,
        gcBuildsPurged: 0,
        gcObjectsDeleted: 0,
        expiredLocksDetected: 0,
      });
    });

    it('marks expired uploading builds failed, deletes ONLY failed builds past grace window, and never steals expired locks', async () => {
      const oldExpiredIso = new Date(BASE_NOW_MS - 30 * 3600_000).toISOString(); // 30h ago (>24h grace)
      const recentExpiredIso = new Date(BASE_NOW_MS - 2 * 3600_000).toISOString(); // 2h ago (<24h grace)

      // Build eligible for immediate mark-failed + GC in same pass (30h past expiry).
      db.builds.set('bld_old_uploading', {
        build_id: 'bld_old_uploading',
        game_id: 'g1',
        storage_prefix: 'games/g1/bld_old_uploading/',
        entry_point: 'index.html',
        status: 'uploading',
        publish_fencing_token: null,
        expected_file_count: 1,
        expected_total_bytes: 10,
        uploaded_file_count: 0,
        uploaded_total_bytes: 0,
        created_by: 'u1',
        created_at: oldExpiredIso,
        finalized_at: null,
        expires_at: oldExpiredIso,
        published_at: null,
      });
      db.files.set('bld_old_uploading::index.html', {
        build_id: 'bld_old_uploading',
        path: 'index.html',
        object_key: 'games/g1/bld_old_uploading/index.html',
        content_type: 'text/html',
        size_bytes: 10,
        sha256_hex: 'a'.repeat(64),
        etag: 'e1',
        uploaded_at: oldExpiredIso,
      });
      await bucket.put('games/g1/bld_old_uploading/index.html', VALID_HTML);

      // Recently expired uploading build: marked failed, NOT purged yet (<24h grace).
      db.builds.set('bld_recent_uploading', {
        build_id: 'bld_recent_uploading',
        game_id: 'g1',
        storage_prefix: 'games/g1/bld_recent_uploading/',
        entry_point: 'index.html',
        status: 'uploading',
        publish_fencing_token: null,
        expected_file_count: 1,
        expected_total_bytes: 10,
        uploaded_file_count: 0,
        uploaded_total_bytes: 0,
        created_by: 'u1',
        created_at: recentExpiredIso,
        finalized_at: null,
        expires_at: recentExpiredIso,
        published_at: null,
      });
      db.files.set('bld_recent_uploading::index.html', {
        build_id: 'bld_recent_uploading',
        path: 'index.html',
        object_key: 'games/g1/bld_recent_uploading/index.html',
        content_type: 'text/html',
        size_bytes: 10,
        sha256_hex: 'b'.repeat(64),
        etag: 'e2',
        uploaded_at: recentExpiredIso,
      });
      await bucket.put('games/g1/bld_recent_uploading/index.html', VALID_HTML);

      // Protected statuses MUST NEVER be touched even if old.
      for (const status of ['ready', 'published', 'archived', 'unpublished'] as const) {
        const id = `bld_${status}`;
        db.builds.set(id, {
          build_id: id,
          game_id: 'g1',
          storage_prefix: `games/g1/${id}/`,
          entry_point: 'index.html',
          status,
          publish_fencing_token: 1,
          expected_file_count: 1,
          expected_total_bytes: 10,
          uploaded_file_count: 1,
          uploaded_total_bytes: 10,
          created_by: 'u1',
          created_at: oldExpiredIso,
          finalized_at: oldExpiredIso,
          expires_at: oldExpiredIso,
          published_at: oldExpiredIso,
        });
        db.files.set(`${id}::index.html`, {
          build_id: id,
          path: 'index.html',
          object_key: `games/g1/${id}/index.html`,
          content_type: 'text/html',
          size_bytes: 10,
          sha256_hex: 'c'.repeat(64),
          etag: 'e3',
          uploaded_at: oldExpiredIso,
        });
        await bucket.put(`games/g1/${id}/index.html`, VALID_HTML);
      }

      // Expired publish lock MUST be detected and logged, NEVER deleted.
      db.locks.set('g_locked', {
        game_id: 'g_locked',
        fencing_token: 4,
        idempotency_key: 'stuck-op-1',
        operation_type: 'publish',
        target_build_id: 'bld_ready',
        previous_build_id: null,
        previous_status: 'draft',
        locked_by: 'u1',
        lock_acquired_at: oldExpiredIso,
        lock_expires_at: recentExpiredIso,
      });

      const summary = await runLifecycleMaintenance(env, {
        nowMs: BASE_NOW_MS,
        generateId: () => `gc${++idCounter}`,
      });

      expect(summary).toEqual({
        skipped: false,
        expiredUploadsMarkedFailed: 2,
        gcBuildsPurged: 1,
        gcObjectsDeleted: 1,
        expiredLocksDetected: 1,
      });
      expect(bucket.deletedKeys).toEqual(['games/g1/bld_old_uploading/index.html']);
      expect(bucket.objects.has('games/g1/bld_recent_uploading/index.html')).toBe(true);
      expect(bucket.objects.has('games/g1/bld_ready/index.html')).toBe(true);
      expect(bucket.objects.has('games/g1/bld_published/index.html')).toBe(true);
      expect(bucket.objects.has('games/g1/bld_archived/index.html')).toBe(true);
      expect(bucket.objects.has('games/g1/bld_unpublished/index.html')).toBe(true);
      expect(db.locks.has('g_locked')).toBe(true);
      expect(db.tombstones.has('bld_old_uploading')).toBe(true);
      expect(db.auditLogs.some((r) => r.action === 'expired_lock_detected')).toBe(true);
    });
  });
});
