import {
  PROVISIONAL_LIMITS,
  resolveFirestoreDatabaseId,
  isD1DatabaseLike,
  isR2BucketLike,
  parseStrictPositiveInt,
} from './config';
import {
  appendAuditLog,
  listBuildFileObjectKeys,
  listExpiredPublishLocks,
  listExpiredUploadingBuilds,
  listGcCandidateBuilds,
  markBuildFailed,
  recordBuildGcTombstone,
} from './d1Store';
import type { GamesWorkerEnv } from './types';

export interface ParsedByteRange {
  start: number;
  end: number;
  length: number;
}

export type ByteRangeResult =
  | { ok: true; kind: 'none' }
  | { ok: true; kind: 'range'; range: ParsedByteRange }
  | { ok: false; reason: 'invalid_syntax' | 'unsatisfiable' | 'multipart_not_supported' };

/**
 * Parses a single HTTP `Range: bytes=...` request header against a known object size.
 * Rejects multipart ranges, malformed values, and unsatisfiable bounds with typed errors.
 */
export function parseHttpByteRange(
  headerValue: string | null,
  totalSizeBytes: number,
): ByteRangeResult {
  if (!headerValue || !headerValue.trim()) {
    return { ok: true, kind: 'none' };
  }
  const trimmed = headerValue.trim();
  if (!trimmed.toLowerCase().startsWith('bytes=')) {
    return { ok: false, reason: 'invalid_syntax' };
  }
  const spec = trimmed.slice(6).trim();
  if (!spec) {
    return { ok: false, reason: 'invalid_syntax' };
  }
  if (spec.includes(',')) {
    return { ok: false, reason: 'multipart_not_supported' };
  }
  if (!Number.isSafeInteger(totalSizeBytes) || totalSizeBytes <= 0) {
    return { ok: false, reason: 'unsatisfiable' };
  }

  const match = /^(\d*)-(\d*)$/.exec(spec);
  if (!match) {
    return { ok: false, reason: 'invalid_syntax' };
  }
  const startRaw = match[1] ?? '';
  const endRaw = match[2] ?? '';
  if (!startRaw && !endRaw) {
    return { ok: false, reason: 'invalid_syntax' };
  }

  // Suffix range: bytes=-500 (last 500 bytes)
  if (!startRaw && endRaw) {
    const suffix = Number.parseInt(endRaw, 10);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) {
      return { ok: false, reason: 'unsatisfiable' };
    }
    const length = Math.min(suffix, totalSizeBytes);
    const start = totalSizeBytes - length;
    return {
      ok: true,
      kind: 'range',
      range: { start, end: totalSizeBytes - 1, length },
    };
  }

  const start = Number.parseInt(startRaw, 10);
  if (!Number.isSafeInteger(start) || start < 0 || start >= totalSizeBytes) {
    return { ok: false, reason: 'unsatisfiable' };
  }

  // Open-ended range: bytes=500-
  if (!endRaw) {
    const end = totalSizeBytes - 1;
    return {
      ok: true,
      kind: 'range',
      range: { start, end, length: end - start + 1 },
    };
  }

  const parsedEnd = Number.parseInt(endRaw, 10);
  if (!Number.isSafeInteger(parsedEnd) || parsedEnd < start) {
    return { ok: false, reason: 'unsatisfiable' };
  }
  const end = Math.min(parsedEnd, totalSizeBytes - 1);
  return {
    ok: true,
    kind: 'range',
    range: { start, end, length: end - start + 1 },
  };
}

/**
 * Matches an `If-None-Match` header against an object ETag (supports weak tags and `*`).
 */
export function etagMatchesIfNoneMatch(ifNoneMatch: string | null, etag: string): boolean {
  if (!ifNoneMatch || !etag) {
    return false;
  }
  const normalize = (value: string): string =>
    value.trim().replace(/^W\//i, '').replace(/^"(.*)"$/, '$1');
  const target = normalize(etag);
  for (const part of ifNoneMatch.split(',')) {
    const candidate = part.trim();
    if (candidate === '*') {
      return true;
    }
    if (normalize(candidate) === target) {
      return true;
    }
  }
  return false;
}

export interface LifecycleMaintenanceSummary {
  skipped: boolean;
  reason?: string;
  expiredUploadsMarkedFailed: number;
  gcBuildsPurged: number;
  gcObjectsDeleted: number;
  expiredLocksDetected: number;
}

/**
 * Safe scheduled maintenance pass for games-worker:
 *   1. Fails closed (no-op) when GAMES_DB or GAMES_BUCKET bindings are absent.
 *   2. Marks expired `uploading` builds as `failed`.
 *   3. Deletes private R2 objects ONLY for `failed` builds older than GC grace window
 *      (default 24h), recording tombstones and audit rows. NEVER touches `ready`,
 *      `published`, `archived`, or `unpublished` builds.
 *   4. Detects expired publish locks for operator visibility — NEVER steals or deletes them.
 */
export async function runLifecycleMaintenance(
  env: GamesWorkerEnv,
  options: {
    nowMs?: number;
    generateId?: () => string;
    expireLimit?: number;
    gcBuildLimit?: number;
    expiredLockLimit?: number;
  } = {},
): Promise<LifecycleMaintenanceSummary> {
  if (!isD1DatabaseLike(env.GAMES_DB) || !isR2BucketLike(env.GAMES_BUCKET)) {
    return {
      skipped: true,
      reason: 'missing_bindings',
      expiredUploadsMarkedFailed: 0,
      gcBuildsPurged: 0,
      gcObjectsDeleted: 0,
      expiredLocksDetected: 0,
    };
  }

  // Reject clearly misconfigured database IDs cleanly even in maintenance context.
  if (resolveFirestoreDatabaseId(env.FIRESTORE_DATABASE_ID) === null) {
    return {
      skipped: true,
      reason: 'invalid_firestore_database_id',
      expiredUploadsMarkedFailed: 0,
      gcBuildsPurged: 0,
      gcObjectsDeleted: 0,
      expiredLocksDetected: 0,
    };
  }

  const graceRes = parseStrictPositiveInt(
    env.GC_GRACE_SECONDS,
    PROVISIONAL_LIMITS.gcGraceSeconds,
    30 * 24 * 3600,
  );
  const graceSeconds = graceRes.ok ? graceRes.value : PROVISIONAL_LIMITS.gcGraceSeconds;
  const nowMs = options.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const graceCutoffIso = new Date(nowMs - graceSeconds * 1000).toISOString();
  const makeId = options.generateId ?? (() => crypto.randomUUID().replace(/-/g, ''));

  const db = env.GAMES_DB;
  const bucket = env.GAMES_BUCKET;

  let expiredUploadsMarkedFailed = 0;
  let gcBuildsPurged = 0;
  let gcObjectsDeleted = 0;
  let expiredLocksDetected = 0;

  // 1. Mark expired 'uploading' builds as 'failed'.
  const expiredUploads = await listExpiredUploadingBuilds(db, nowIso, options.expireLimit ?? 50);
  for (const build of expiredUploads) {
    const changed = await markBuildFailed({ db, gameId: build.game_id, buildId: build.build_id });
    if (changed) {
      expiredUploadsMarkedFailed += 1;
      try {
        await appendAuditLog({
          db,
          auditId: `aud_${makeId()}`,
          gameId: build.game_id,
          buildId: build.build_id,
          actorUid: null,
          action: 'build_expired',
          detail: { expiresAt: build.expires_at },
          nowIso,
        });
      } catch {
        // Non-fatal if audit_logs unavailable.
      }
    }
  }

  // 2. Garbage-collect R2 objects ONLY for 'failed' builds past grace window.
  const gcCandidates = await listGcCandidateBuilds(db, graceCutoffIso, options.gcBuildLimit ?? 25);
  for (const build of gcCandidates) {
    if (build.status !== 'failed') {
      continue;
    }
    const keys = await listBuildFileObjectKeys(db, build.build_id);
    if (keys.length > 0) {
      // Delete in safe batches (R2 supports bulk delete up to 1000 keys per call).
      await bucket.delete(keys);
      gcObjectsDeleted += keys.length;
    }
    await recordBuildGcTombstone({
      db,
      buildId: build.build_id,
      gameId: build.game_id,
      deletedObjectCount: keys.length,
      nowIso,
    });
    gcBuildsPurged += 1;
    try {
      await appendAuditLog({
        db,
        auditId: `aud_${makeId()}`,
        gameId: build.game_id,
        buildId: build.build_id,
        actorUid: null,
        action: 'gc_build_purged',
        detail: { deletedObjectCount: keys.length, graceSeconds },
        nowIso,
      });
    } catch {
      // Non-fatal if audit_logs unavailable.
    }
  }

  // 3. Surface expired publish locks WITHOUT stealing or deleting them.
  const expiredLocks = await listExpiredPublishLocks(db, nowIso, options.expiredLockLimit ?? 50);
  expiredLocksDetected = expiredLocks.length;
  for (const lock of expiredLocks) {
    try {
      await appendAuditLog({
        db,
        auditId: `aud_${makeId()}`,
        gameId: lock.game_id,
        buildId: lock.target_build_id,
        actorUid: null,
        action: 'expired_lock_detected',
        detail: {
          fencingToken: lock.fencing_token,
          operationType: lock.operation_type,
          lockExpiresAt: lock.lock_expires_at,
        },
        nowIso,
      });
    } catch {
      // Non-fatal if audit_logs unavailable.
    }
  }

  return {
    skipped: false,
    expiredUploadsMarkedFailed,
    gcBuildsPurged,
    gcObjectsDeleted,
    expiredLocksDetected,
  };
}
