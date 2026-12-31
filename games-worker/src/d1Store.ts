import type {
  AuditEventAction,
  AuditLogRow,
  D1DatabaseLike,
  GameBuildFileRow,
  GameBuildRow,
  GameDeliveryStatus,
  GameIdempotencyRow,
  GamePublishLockRow,
  GamePublishOperationRow,
  GamePublishStateRow,
  PublishOperationOutcome,
  PublishOperationType,
  UploadIdempotencyRow,
  UploadManifestFileInput,
} from './types';

export function utcDayKey(nowMs: number = Date.now()): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

function changesOf(result: { meta?: { changes?: number } } | undefined): number {
  return result?.meta?.changes ?? 0;
}

export async function getPublishState(
  db: D1DatabaseLike,
  gameId: string,
): Promise<GamePublishStateRow | null> {
  return db
    .prepare(
      'SELECT game_id, last_fencing_token, active_build_id, status, firestore_update_time, updated_at FROM game_publish_state WHERE game_id = ?',
    )
    .bind(gameId)
    .first<GamePublishStateRow>();
}

export async function getPublishLock(
  db: D1DatabaseLike,
  gameId: string,
): Promise<GamePublishLockRow | null> {
  return db
    .prepare(
      'SELECT game_id, fencing_token, idempotency_key, operation_type, target_build_id, previous_build_id, previous_status, locked_by, lock_acquired_at, lock_expires_at FROM game_publish_locks WHERE game_id = ?',
    )
    .bind(gameId)
    .first<GamePublishLockRow>();
}

export async function getIdempotencyRecord(
  db: D1DatabaseLike,
  idempotencyKey: string,
): Promise<GameIdempotencyRow | null> {
  return db
    .prepare(
      'SELECT idempotency_key, game_id, operation_type, fencing_token, status, response_status, response_json, created_at, updated_at FROM game_idempotency_keys WHERE idempotency_key = ?',
    )
    .bind(idempotencyKey)
    .first<GameIdempotencyRow>();
}

export async function getPublishOperationByIdempotencyKey(
  db: D1DatabaseLike,
  idempotencyKey: string,
): Promise<GamePublishOperationRow | null> {
  return db
    .prepare(
      'SELECT game_id, fencing_token, idempotency_key, build_id, previous_build_id, operation_type, outcome, actor_uid, firestore_update_time, last_error, created_at, completed_at FROM game_publish_operations WHERE idempotency_key = ?',
    )
    .bind(idempotencyKey)
    .first<GamePublishOperationRow>();
}

export async function listPublishOperations(
  db: D1DatabaseLike,
  gameId: string,
): Promise<GamePublishOperationRow[]> {
  const res = await db
    .prepare(
      'SELECT game_id, fencing_token, idempotency_key, build_id, previous_build_id, operation_type, outcome, actor_uid, firestore_update_time, last_error, created_at, completed_at FROM game_publish_operations WHERE game_id = ? ORDER BY fencing_token ASC',
    )
    .bind(gameId)
    .all<GamePublishOperationRow>();
  return res.results ?? [];
}

export type AcquireLockResult =
  | { ok: true; fencingToken: number; lock: GamePublishLockRow }
  | { ok: false; reason: 'lock_held'; existingLock: GamePublishLockRow }
  | { ok: false; reason: 'expired_lock_requires_reconciliation'; existingLock: GamePublishLockRow }
  | { ok: false; reason: 'idempotency_conflict' }
  | { ok: false; reason: 'db_error' };

/**
 * Atomically acquires a per-game publication lock and allocates the next
 * monotonically increasing per-game fencing token.
 *
 * CRITICAL SAFETY INVARIANT:
 * This function NEVER silently replaces an expired lock. If ANY lock row
 * exists for gameId (active OR expired), it refuses acquisition so callers
 * MUST run authoritative Firestore reconciliation before starting a newer write.
 */
export async function acquirePublishLock(options: {
  db: D1DatabaseLike;
  gameId: string;
  idempotencyKey: string;
  operationType: PublishOperationType;
  targetBuildId: string | null;
  actorUid: string;
  nowIso: string;
  lockExpiresAtIso: string;
}): Promise<AcquireLockResult> {
  const { db, gameId, idempotencyKey, operationType, targetBuildId, actorUid, nowIso, lockExpiresAtIso } =
    options;

  const existingIdemp = await getIdempotencyRecord(db, idempotencyKey);
  if (existingIdemp) {
    return { ok: false, reason: 'idempotency_conflict' };
  }

  const existingLock = await getPublishLock(db, gameId);
  if (existingLock) {
    if (existingLock.lock_expires_at < nowIso) {
      return {
        ok: false,
        reason: 'expired_lock_requires_reconciliation',
        existingLock,
      };
    }
    return { ok: false, reason: 'lock_held', existingLock };
  }

  const results = await db.batch([
    db
      .prepare(
        "INSERT OR IGNORE INTO game_publish_state (game_id, last_fencing_token, active_build_id, status, updated_at) VALUES (?, 0, NULL, 'draft', ?)",
      )
      .bind(gameId, nowIso),
    db
      .prepare(
        'UPDATE game_publish_state SET last_fencing_token = last_fencing_token + 1, updated_at = ? WHERE game_id = ? AND NOT EXISTS (SELECT 1 FROM game_publish_locks WHERE game_id = ?)',
      )
      .bind(nowIso, gameId, gameId),
    db
      .prepare(
        'INSERT INTO game_publish_locks (game_id, fencing_token, idempotency_key, operation_type, target_build_id, previous_build_id, previous_status, locked_by, lock_acquired_at, lock_expires_at) SELECT game_id, last_fencing_token, ?, ?, ?, active_build_id, status, ?, ?, ? FROM game_publish_state WHERE game_id = ? AND NOT EXISTS (SELECT 1 FROM game_publish_locks WHERE game_id = ?)',
      )
      .bind(
        idempotencyKey,
        operationType,
        targetBuildId,
        actorUid,
        nowIso,
        lockExpiresAtIso,
        gameId,
        gameId,
      ),
    db
      .prepare(
        "INSERT INTO game_publish_operations (game_id, fencing_token, idempotency_key, build_id, previous_build_id, operation_type, outcome, actor_uid, created_at) SELECT game_id, fencing_token, idempotency_key, target_build_id, previous_build_id, operation_type, 'pending', locked_by, lock_acquired_at FROM game_publish_locks WHERE game_id = ? AND idempotency_key = ?",
      )
      .bind(gameId, idempotencyKey),
    db
      .prepare(
        "INSERT INTO game_idempotency_keys (idempotency_key, game_id, operation_type, fencing_token, status, created_at, updated_at) SELECT idempotency_key, game_id, operation_type, fencing_token, 'pending', lock_acquired_at, lock_acquired_at FROM game_publish_locks WHERE game_id = ? AND idempotency_key = ?",
      )
      .bind(gameId, idempotencyKey),
  ]);

  const tokenUpdateChanges = changesOf(results[1]);
  const lockInsertChanges = changesOf(results[2]);
  const opInsertChanges = changesOf(results[3]);
  const idempInsertChanges = changesOf(results[4]);

  if (
    tokenUpdateChanges !== 1 ||
    lockInsertChanges !== 1 ||
    opInsertChanges !== 1 ||
    idempInsertChanges !== 1
  ) {
    const contested = await getPublishLock(db, gameId);
    if (contested) {
      return {
        ok: false,
        reason:
          contested.lock_expires_at < nowIso ? 'expired_lock_requires_reconciliation' : 'lock_held',
        existingLock: contested,
      };
    }
    return { ok: false, reason: 'db_error' };
  }

  const lock = await getPublishLock(db, gameId);
  if (!lock || lock.idempotency_key !== idempotencyKey) {
    return { ok: false, reason: 'db_error' };
  }

  return { ok: true, fencingToken: lock.fencing_token, lock };
}

/**
 * Transitions delivery state to 'reconciling' (fail-closed) when an unpublish
 * or publish outcome is ambiguous so private delivery immediately stops
 * serving potentially unpublished builds.
 */
export async function markOperationAmbiguous(options: {
  db: D1DatabaseLike;
  gameId: string;
  fencingToken: number;
  idempotencyKey: string;
  pauseDelivery: boolean;
  reason: string;
  nowIso: string;
}): Promise<{ ok: true } | { ok: false; reason: 'stale_fencing_token' }> {
  const { db, gameId, fencingToken, idempotencyKey, pauseDelivery, reason, nowIso } = options;
  const statements = [
    db
      .prepare(
        "UPDATE game_publish_operations SET outcome = 'ambiguous', last_error = ? WHERE game_id = ? AND fencing_token = ? AND idempotency_key = ?",
      )
      .bind(reason, gameId, fencingToken, idempotencyKey),
  ];

  if (pauseDelivery) {
    statements.push(
      db
        .prepare(
          "UPDATE game_publish_state SET status = 'reconciling', updated_at = ? WHERE game_id = ? AND last_fencing_token = ? AND EXISTS (SELECT 1 FROM game_publish_locks WHERE game_id = ? AND fencing_token = ? AND idempotency_key = ?)",
        )
        .bind(nowIso, gameId, fencingToken, gameId, fencingToken, idempotencyKey),
    );
  }

  const results = await db.batch(statements);
  if (changesOf(results[0]) !== 1) {
    return { ok: false, reason: 'stale_fencing_token' };
  }
  if (pauseDelivery && changesOf(results[1]) !== 1) {
    return { ok: false, reason: 'stale_fencing_token' };
  }
  return { ok: true };
}

/**
 * Confirms a fenced publish or rollback operation in D1:
 *   - Archives any previously active build (if different from targetBuildId).
 *   - Stamps targetBuildId as 'published' with latest publish_fencing_token (non-unique).
 *   - Updates game_publish_state.
 *   - Finalizes game_publish_operations and game_idempotency_keys.
 *   - Releases game_publish_locks strictly matching (game_id, fencing_token, idempotency_key).
 */
export async function confirmPublishOperation(options: {
  db: D1DatabaseLike;
  gameId: string;
  fencingToken: number;
  idempotencyKey: string;
  targetBuildId: string;
  previousBuildId: string | null;
  firestoreUpdateTime: string | null;
  outcome: 'committed' | 'committed_reconciled';
  responseStatus: number;
  responseJson: string;
  nowIso: string;
}): Promise<{ ok: true } | { ok: false; reason: 'stale_fencing_token' }> {
  const {
    db,
    gameId,
    fencingToken,
    idempotencyKey,
    targetBuildId,
    previousBuildId,
    firestoreUpdateTime,
    outcome,
    responseStatus,
    responseJson,
    nowIso,
  } = options;

  const statements = [
    db
      .prepare(
        'DELETE FROM game_publish_locks WHERE game_id = ? AND fencing_token = ? AND idempotency_key = ?',
      )
      .bind(gameId, fencingToken, idempotencyKey),
  ];

  // Guarded updates execute inside one atomic D1 batch and verify the lock row still matches
  // before deleting it as the final statement.
  const results = await db.batch([
    db
      .prepare(
        "UPDATE game_publish_operations SET outcome = ?, firestore_update_time = ?, completed_at = ? WHERE game_id = ? AND fencing_token = ? AND idempotency_key = ? AND EXISTS (SELECT 1 FROM game_publish_locks WHERE game_id = ? AND fencing_token = ? AND idempotency_key = ?)",
      )
      .bind(
        outcome,
        firestoreUpdateTime,
        nowIso,
        gameId,
        fencingToken,
        idempotencyKey,
        gameId,
        fencingToken,
        idempotencyKey,
      ),
    db
      .prepare(
        "UPDATE game_builds SET status = 'archived' WHERE game_id = ? AND build_id = ? AND build_id != ? AND status = 'published' AND EXISTS (SELECT 1 FROM game_publish_locks WHERE game_id = ? AND fencing_token = ? AND idempotency_key = ?)",
      )
      .bind(
        gameId,
        previousBuildId ?? '',
        targetBuildId,
        gameId,
        fencingToken,
        idempotencyKey,
      ),
    db
      .prepare(
        "UPDATE game_builds SET status = 'published', publish_fencing_token = ?, published_at = ? WHERE game_id = ? AND build_id = ? AND status IN ('ready', 'archived', 'unpublished', 'published') AND EXISTS (SELECT 1 FROM game_publish_locks WHERE game_id = ? AND fencing_token = ? AND idempotency_key = ?)",
      )
      .bind(fencingToken, nowIso, gameId, targetBuildId, gameId, fencingToken, idempotencyKey),
    db
      .prepare(
        "UPDATE game_publish_state SET active_build_id = ?, status = 'published', firestore_update_time = ?, updated_at = ? WHERE game_id = ? AND EXISTS (SELECT 1 FROM game_publish_locks WHERE game_id = ? AND fencing_token = ? AND idempotency_key = ?)",
      )
      .bind(
        targetBuildId,
        firestoreUpdateTime,
        nowIso,
        gameId,
        gameId,
        fencingToken,
        idempotencyKey,
      ),
    db
      .prepare(
        "UPDATE game_idempotency_keys SET status = 'completed', response_status = ?, response_json = ?, updated_at = ? WHERE idempotency_key = ? AND game_id = ? AND fencing_token = ?",
      )
      .bind(responseStatus, responseJson, nowIso, idempotencyKey, gameId, fencingToken),
    ...statements,
  ]);

  if (
    changesOf(results[0]) !== 1 ||
    changesOf(results[2]) !== 1 ||
    changesOf(results[3]) !== 1 ||
    changesOf(results[4]) !== 1 ||
    changesOf(results[5]) !== 1
  ) {
    return { ok: false, reason: 'stale_fencing_token' };
  }
  return { ok: true };
}

export async function confirmUnpublishOperation(options: {
  db: D1DatabaseLike;
  gameId: string;
  fencingToken: number;
  idempotencyKey: string;
  previousBuildId: string | null;
  firestoreUpdateTime: string | null;
  outcome: 'committed' | 'committed_reconciled';
  responseStatus: number;
  responseJson: string;
  nowIso: string;
}): Promise<{ ok: true } | { ok: false; reason: 'stale_fencing_token' }> {
  const {
    db,
    gameId,
    fencingToken,
    idempotencyKey,
    previousBuildId,
    firestoreUpdateTime,
    outcome,
    responseStatus,
    responseJson,
    nowIso,
  } = options;

  const results = await db.batch([
    db
      .prepare(
        "UPDATE game_publish_operations SET outcome = ?, firestore_update_time = ?, completed_at = ? WHERE game_id = ? AND fencing_token = ? AND idempotency_key = ? AND EXISTS (SELECT 1 FROM game_publish_locks WHERE game_id = ? AND fencing_token = ? AND idempotency_key = ?)",
      )
      .bind(
        outcome,
        firestoreUpdateTime,
        nowIso,
        gameId,
        fencingToken,
        idempotencyKey,
        gameId,
        fencingToken,
        idempotencyKey,
      ),
    db
      .prepare(
        "UPDATE game_builds SET status = 'unpublished' WHERE game_id = ? AND build_id = ? AND EXISTS (SELECT 1 FROM game_publish_locks WHERE game_id = ? AND fencing_token = ? AND idempotency_key = ?)",
      )
      .bind(gameId, previousBuildId ?? '', gameId, fencingToken, idempotencyKey),
    db
      .prepare(
        "UPDATE game_publish_state SET active_build_id = NULL, status = 'unpublished', firestore_update_time = ?, updated_at = ? WHERE game_id = ? AND EXISTS (SELECT 1 FROM game_publish_locks WHERE game_id = ? AND fencing_token = ? AND idempotency_key = ?)",
      )
      .bind(firestoreUpdateTime, nowIso, gameId, gameId, fencingToken, idempotencyKey),
    db
      .prepare(
        "UPDATE game_idempotency_keys SET status = 'completed', response_status = ?, response_json = ?, updated_at = ? WHERE idempotency_key = ? AND game_id = ? AND fencing_token = ?",
      )
      .bind(responseStatus, responseJson, nowIso, idempotencyKey, gameId, fencingToken),
    db
      .prepare(
        'DELETE FROM game_publish_locks WHERE game_id = ? AND fencing_token = ? AND idempotency_key = ?',
      )
      .bind(gameId, fencingToken, idempotencyKey),
  ]);

  if (
    changesOf(results[0]) !== 1 ||
    changesOf(results[2]) !== 1 ||
    changesOf(results[3]) !== 1 ||
    changesOf(results[4]) !== 1
  ) {
    return { ok: false, reason: 'stale_fencing_token' };
  }
  return { ok: true };
}

export async function abortPublishOperation(options: {
  db: D1DatabaseLike;
  gameId: string;
  fencingToken: number;
  idempotencyKey: string;
  outcome: Extract<
    PublishOperationOutcome,
    'aborted_not_committed' | 'aborted_precondition' | 'aborted_denied'
  >;
  reason: string;
  restoreStatus?: GameDeliveryStatus;
  responseStatus: number;
  responseJson: string;
  nowIso: string;
}): Promise<{ ok: true } | { ok: false; reason: 'stale_fencing_token' }> {
  const {
    db,
    gameId,
    fencingToken,
    idempotencyKey,
    outcome,
    reason,
    restoreStatus,
    responseStatus,
    responseJson,
    nowIso,
  } = options;

  const statements = [
    db
      .prepare(
        'UPDATE game_publish_operations SET outcome = ?, last_error = ?, completed_at = ? WHERE game_id = ? AND fencing_token = ? AND idempotency_key = ? AND EXISTS (SELECT 1 FROM game_publish_locks WHERE game_id = ? AND fencing_token = ? AND idempotency_key = ?)',
      )
      .bind(
        outcome,
        reason,
        nowIso,
        gameId,
        fencingToken,
        idempotencyKey,
        gameId,
        fencingToken,
        idempotencyKey,
      ),
    db
      .prepare(
        "UPDATE game_idempotency_keys SET status = 'failed', response_status = ?, response_json = ?, updated_at = ? WHERE idempotency_key = ? AND game_id = ? AND fencing_token = ?",
      )
      .bind(responseStatus, responseJson, nowIso, idempotencyKey, gameId, fencingToken),
  ];

  if (restoreStatus) {
    statements.push(
      db
        .prepare(
          'UPDATE game_publish_state SET status = ?, updated_at = ? WHERE game_id = ? AND EXISTS (SELECT 1 FROM game_publish_locks WHERE game_id = ? AND fencing_token = ? AND idempotency_key = ?)',
        )
        .bind(restoreStatus, nowIso, gameId, gameId, fencingToken, idempotencyKey),
    );
  }

  statements.push(
    db
      .prepare(
        'DELETE FROM game_publish_locks WHERE game_id = ? AND fencing_token = ? AND idempotency_key = ?',
      )
      .bind(gameId, fencingToken, idempotencyKey),
  );

  const results = await db.batch(statements);
  const lockDeleteIdx = results.length - 1;
  if (
    changesOf(results[0]) !== 1 ||
    changesOf(results[1]) !== 1 ||
    (restoreStatus !== undefined && changesOf(results[2]) !== 1) ||
    changesOf(results[lockDeleteIdx]) !== 1
  ) {
    return { ok: false, reason: 'stale_fencing_token' };
  }
  return { ok: true };
}

export async function reserveDailyBuildQuota(options: {
  db: D1DatabaseLike;
  quotaDate: string;
  userId: string;
  byteSize: number;
  maxDailyBuilds: number;
  maxDailyBytes: number;
  nowIso: string;
}): Promise<{ ok: true } | { ok: false; reason: 'quota_exceeded' }> {
  const { db, quotaDate, userId, byteSize, maxDailyBuilds, maxDailyBytes, nowIso } = options;

  const results = await db.batch([
    db
      .prepare(
        "INSERT OR IGNORE INTO game_quotas (quota_date, scope, subject_id, build_count, byte_count, updated_at) VALUES (?, 'global', '__global__', 0, 0, ?)",
      )
      .bind(quotaDate, nowIso),
    db
      .prepare(
        "INSERT OR IGNORE INTO game_quotas (quota_date, scope, subject_id, build_count, byte_count, updated_at) VALUES (?, 'user', ?, 0, 0, ?)",
      )
      .bind(quotaDate, userId, nowIso),
    db
      .prepare(
        "UPDATE game_quotas SET build_count = build_count + 1, byte_count = byte_count + ?, updated_at = ? WHERE quota_date = ? AND scope = 'global' AND subject_id = '__global__' AND build_count + 1 <= ? AND byte_count + ? <= ?",
      )
      .bind(byteSize, nowIso, quotaDate, maxDailyBuilds, byteSize, maxDailyBytes),
    db
      .prepare(
        "UPDATE game_quotas SET build_count = build_count + 1, byte_count = byte_count + ?, updated_at = ? WHERE quota_date = ? AND scope = 'user' AND subject_id = ? AND build_count + 1 <= ? AND byte_count + ? <= ?",
      )
      .bind(byteSize, nowIso, quotaDate, userId, maxDailyBuilds, byteSize, maxDailyBytes),
  ]);

  if (changesOf(results[2]) !== 1 || changesOf(results[3]) !== 1) {
    return { ok: false, reason: 'quota_exceeded' };
  }
  return { ok: true };
}

/**
 * Refunds a previously reserved daily build quota entry when build session
 * creation fails before the upload session becomes active. Floored at zero.
 */
export async function releaseDailyBuildQuota(options: {
  db: D1DatabaseLike;
  quotaDate: string;
  userId: string;
  byteSize: number;
  nowIso: string;
}): Promise<void> {
  const { db, quotaDate, userId, byteSize, nowIso } = options;
  await db.batch([
    db
      .prepare(
        "UPDATE game_quotas SET build_count = MAX(0, build_count - 1), byte_count = MAX(0, byte_count - ?), updated_at = ? WHERE quota_date = ? AND scope = 'global' AND subject_id = '__global__'",
      )
      .bind(byteSize, nowIso, quotaDate),
    db
      .prepare(
        "UPDATE game_quotas SET build_count = MAX(0, build_count - 1), byte_count = MAX(0, byte_count - ?), updated_at = ? WHERE quota_date = ? AND scope = 'user' AND subject_id = ?",
      )
      .bind(byteSize, nowIso, quotaDate, userId),
  ]);
}

export async function getBuild(
  db: D1DatabaseLike,
  gameId: string,
  buildId: string,
): Promise<GameBuildRow | null> {
  return db
    .prepare(
      'SELECT build_id, game_id, storage_prefix, entry_point, status, publish_fencing_token, expected_file_count, expected_total_bytes, uploaded_file_count, uploaded_total_bytes, created_by, created_at, finalized_at, expires_at, published_at FROM game_builds WHERE game_id = ? AND build_id = ?',
    )
    .bind(gameId, buildId)
    .first<GameBuildRow>();
}

export async function getBuildFile(
  db: D1DatabaseLike,
  buildId: string,
  normalizedPath: string,
): Promise<GameBuildFileRow | null> {
  return db
    .prepare(
      'SELECT build_id, path, object_key, content_type, size_bytes, sha256_hex, etag, uploaded_at FROM game_build_files WHERE build_id = ? AND path = ?',
    )
    .bind(buildId, normalizedPath)
    .first<GameBuildFileRow>();
}

export async function createBuildSession(options: {
  db: D1DatabaseLike;
  gameId: string;
  buildId: string;
  storagePrefix: string;
  entryPoint: string;
  files: UploadManifestFileInput[];
  createdBy: string;
  nowIso: string;
  expiresAtIso: string;
}): Promise<void> {
  const { db, gameId, buildId, storagePrefix, entryPoint, files, createdBy, nowIso, expiresAtIso } =
    options;
  const totalBytes = files.reduce((sum, f) => sum + f.sizeBytes, 0);

  const statements = [
    db
      .prepare(
        "INSERT INTO game_builds (build_id, game_id, storage_prefix, entry_point, status, expected_file_count, expected_total_bytes, uploaded_file_count, uploaded_total_bytes, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, 'uploading', ?, ?, 0, 0, ?, ?, ?)",
      )
      .bind(
        buildId,
        gameId,
        storagePrefix,
        entryPoint,
        files.length,
        totalBytes,
        createdBy,
        nowIso,
        expiresAtIso,
      ),
    ...files.map((file) =>
      db
        .prepare(
          'INSERT INTO game_build_files (build_id, path, object_key, content_type, size_bytes, sha256_hex, etag, uploaded_at) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL)',
        )
        .bind(
          buildId,
          file.path,
          `${storagePrefix}${file.path}`,
          file.contentType,
          file.sizeBytes,
          file.sha256Hex,
        ),
    ),
  ];

  await db.batch(statements);
}

export async function markBuildFileUploaded(options: {
  db: D1DatabaseLike;
  buildId: string;
  normalizedPath: string;
  sizeBytes: number;
  etag: string;
  nowIso: string;
  enforceActiveSession?: boolean;
}): Promise<{ ok: true } | { ok: false; reason: 'already_uploaded_or_missing' }> {
  const { db, buildId, normalizedPath, sizeBytes, etag, nowIso, enforceActiveSession } = options;

  const fileUpdateSql = enforceActiveSession
    ? "UPDATE game_build_files SET etag = ?, uploaded_at = ? WHERE build_id = ? AND path = ? AND uploaded_at IS NULL AND EXISTS (SELECT 1 FROM game_builds WHERE build_id = ? AND status = 'uploading' AND expires_at >= ?)"
    : 'UPDATE game_build_files SET etag = ?, uploaded_at = ? WHERE build_id = ? AND path = ? AND uploaded_at IS NULL';
  const fileUpdateStmt = enforceActiveSession
    ? db.prepare(fileUpdateSql).bind(etag, nowIso, buildId, normalizedPath, buildId, nowIso)
    : db.prepare(fileUpdateSql).bind(etag, nowIso, buildId, normalizedPath);

  const results = await db.batch([
    fileUpdateStmt,
    db
      .prepare(
        'UPDATE game_builds SET uploaded_file_count = uploaded_file_count + 1, uploaded_total_bytes = uploaded_total_bytes + ? WHERE build_id = ? AND EXISTS (SELECT 1 FROM game_build_files WHERE build_id = ? AND path = ? AND etag = ? AND uploaded_at = ?)',
      )
      .bind(sizeBytes, buildId, buildId, normalizedPath, etag, nowIso),
  ]);

  if (changesOf(results[0]) !== 1 || changesOf(results[1]) !== 1) {
    return { ok: false, reason: 'already_uploaded_or_missing' };
  }
  return { ok: true };
}

export async function finalizeBuild(options: {
  db: D1DatabaseLike;
  gameId: string;
  buildId: string;
  nowIso: string;
}): Promise<{ ok: true } | { ok: false; reason: 'incomplete_upload' | 'invalid_state' }> {
  const build = await getBuild(options.db, options.gameId, options.buildId);
  if (!build || build.status !== 'uploading') {
    return { ok: false, reason: 'invalid_state' };
  }

  const pendingRow = await options.db
    .prepare(
      'SELECT COUNT(*) AS remaining FROM game_build_files WHERE build_id = ? AND uploaded_at IS NULL',
    )
    .bind(options.buildId)
    .first<{ remaining: number }>();

  if (
    !pendingRow ||
    pendingRow.remaining !== 0 ||
    build.uploaded_file_count !== build.expected_file_count ||
    build.uploaded_total_bytes !== build.expected_total_bytes
  ) {
    return { ok: false, reason: 'incomplete_upload' };
  }

  const result = await options.db
    .prepare(
      "UPDATE game_builds SET status = 'ready', finalized_at = ? WHERE game_id = ? AND build_id = ? AND status = 'uploading' AND uploaded_file_count = expected_file_count AND uploaded_total_bytes = expected_total_bytes AND NOT EXISTS (SELECT 1 FROM game_build_files WHERE build_id = ? AND uploaded_at IS NULL)",
    )
    .bind(options.nowIso, options.gameId, options.buildId, options.buildId)
    .run();

  if (changesOf(result) !== 1) {
    return { ok: false, reason: 'invalid_state' };
  }
  return { ok: true };
}

/**
 * Gate for GET /g/:gameId/:buildId/*.
 * Returns file metadata strictly when:
 *   1. game_publish_state.status === 'published' (fails closed on 'reconciling'/'unpublished'/'draft')
 *   2. game_publish_state.active_build_id === buildId
 *   3. game_builds.status === 'published'
 *   4. game_build_files.uploaded_at IS NOT NULL for normalizedPath
 */
export async function getActivePublishedBuildFile(
  db: D1DatabaseLike,
  gameId: string,
  buildId: string,
  normalizedPath: string,
): Promise<GameBuildFileRow | null> {
  return db
    .prepare(
      "SELECT f.build_id, f.path, f.object_key, f.content_type, f.size_bytes, f.sha256_hex, f.etag, f.uploaded_at FROM game_publish_state s JOIN game_builds b ON b.game_id = s.game_id AND b.build_id = s.active_build_id JOIN game_build_files f ON f.build_id = b.build_id WHERE s.game_id = ? AND s.status = 'published' AND s.active_build_id = ? AND b.status = 'published' AND f.path = ? AND f.uploaded_at IS NOT NULL",
    )
    .bind(gameId, buildId, normalizedPath)
    .first<GameBuildFileRow>();
}

/**
 * Gate for GET /preview/:token/*.
 * Allows previewing 'ready', 'published', 'archived', or 'unpublished' builds
 * (blocks 'uploading' and 'failed') with valid uploaded file rows.
 */
export async function getPreviewableBuildFile(
  db: D1DatabaseLike,
  gameId: string,
  buildId: string,
  normalizedPath: string,
): Promise<GameBuildFileRow | null> {
  return db
    .prepare(
      "SELECT f.build_id, f.path, f.object_key, f.content_type, f.size_bytes, f.sha256_hex, f.etag, f.uploaded_at FROM game_builds b JOIN game_build_files f ON f.build_id = b.build_id WHERE b.game_id = ? AND b.build_id = ? AND b.status IN ('ready', 'published', 'archived', 'unpublished') AND f.path = ? AND f.uploaded_at IS NOT NULL",
    )
    .bind(gameId, buildId, normalizedPath)
    .first<GameBuildFileRow>();
}

export async function appendAuditLog(options: {
  db: D1DatabaseLike;
  auditId: string;
  gameId?: string | null;
  buildId?: string | null;
  actorUid?: string | null;
  action: AuditEventAction;
  detail?: Record<string, unknown> | null;
  nowIso: string;
}): Promise<void> {
  const detailJson = options.detail ? JSON.stringify(options.detail) : null;
  await options.db
    .prepare(
      'INSERT INTO audit_logs (audit_id, game_id, build_id, actor_uid, action, detail_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
    .bind(
      options.auditId,
      options.gameId ?? null,
      options.buildId ?? null,
      options.actorUid ?? null,
      options.action,
      detailJson,
      options.nowIso,
    )
    .run();
}

export async function listAuditLogs(
  db: D1DatabaseLike,
  gameId: string,
  limit = 100,
): Promise<AuditLogRow[]> {
  const safeLimit = Math.max(1, Math.min(500, Math.floor(limit)));
  const res = await db
    .prepare(
      'SELECT audit_id, game_id, build_id, actor_uid, action, detail_json, created_at FROM audit_logs WHERE game_id = ? ORDER BY created_at DESC LIMIT ?',
    )
    .bind(gameId, safeLimit)
    .all<AuditLogRow>();
  return res.results ?? [];
}

export async function getUploadIdempotencyRecord(
  db: D1DatabaseLike,
  idempotencyKey: string,
): Promise<UploadIdempotencyRow | null> {
  return db
    .prepare(
      'SELECT idempotency_key, game_id, actor_uid, build_id, request_hash, response_status, response_json, created_at FROM game_upload_idempotency WHERE idempotency_key = ?',
    )
    .bind(idempotencyKey)
    .first<UploadIdempotencyRow>();
}

export async function saveUploadIdempotencyRecord(options: {
  db: D1DatabaseLike;
  idempotencyKey: string;
  gameId: string;
  actorUid: string;
  buildId: string;
  requestHash: string;
  responseStatus: number;
  responseJson: string;
  nowIso: string;
}): Promise<void> {
  await options.db
    .prepare(
      'INSERT OR IGNORE INTO game_upload_idempotency (idempotency_key, game_id, actor_uid, build_id, request_hash, response_status, response_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    )
    .bind(
      options.idempotencyKey,
      options.gameId,
      options.actorUid,
      options.buildId,
      options.requestHash,
      options.responseStatus,
      options.responseJson,
      options.nowIso,
    )
    .run();
}

export async function listExpiredUploadingBuilds(
  db: D1DatabaseLike,
  nowIso: string,
  limit = 50,
): Promise<GameBuildRow[]> {
  const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
  const res = await db
    .prepare(
      "SELECT build_id, game_id, storage_prefix, entry_point, status, publish_fencing_token, expected_file_count, expected_total_bytes, uploaded_file_count, uploaded_total_bytes, created_by, created_at, finalized_at, expires_at, published_at FROM game_builds WHERE status = 'uploading' AND expires_at < ? ORDER BY expires_at ASC LIMIT ?",
    )
    .bind(nowIso, safeLimit)
    .all<GameBuildRow>();
  return res.results ?? [];
}

export async function markBuildFailed(options: {
  db: D1DatabaseLike;
  gameId: string;
  buildId: string;
}): Promise<boolean> {
  const res = await options.db
    .prepare(
      "UPDATE game_builds SET status = 'failed' WHERE game_id = ? AND build_id = ? AND status = 'uploading'",
    )
    .bind(options.gameId, options.buildId)
    .run();
  return changesOf(res) === 1;
}

/**
 * Returns ONLY 'failed' builds whose expires_at is strictly older than graceCutoffIso
 * and that have not already been tombstoned. Never selects ready, published,
 * archived, or unpublished builds.
 */
export async function listGcCandidateBuilds(
  db: D1DatabaseLike,
  graceCutoffIso: string,
  limit = 25,
): Promise<GameBuildRow[]> {
  const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
  const res = await db
    .prepare(
      "SELECT b.build_id, b.game_id, b.storage_prefix, b.entry_point, b.status, b.publish_fencing_token, b.expected_file_count, b.expected_total_bytes, b.uploaded_file_count, b.uploaded_total_bytes, b.created_by, b.created_at, b.finalized_at, b.expires_at, b.published_at FROM game_builds b LEFT JOIN game_build_gc_tombstones t ON t.build_id = b.build_id WHERE b.status = 'failed' AND b.expires_at < ? AND t.build_id IS NULL ORDER BY b.expires_at ASC LIMIT ?",
    )
    .bind(graceCutoffIso, safeLimit)
    .all<GameBuildRow>();
  return res.results ?? [];
}

export async function listBuildFileObjectKeys(
  db: D1DatabaseLike,
  buildId: string,
): Promise<string[]> {
  const res = await db
    .prepare('SELECT object_key FROM game_build_files WHERE build_id = ?')
    .bind(buildId)
    .all<{ object_key: string }>();
  return (res.results ?? []).map((row) => row.object_key);
}

export async function recordBuildGcTombstone(options: {
  db: D1DatabaseLike;
  buildId: string;
  gameId: string;
  deletedObjectCount: number;
  nowIso: string;
}): Promise<void> {
  await options.db
    .prepare(
      'INSERT OR IGNORE INTO game_build_gc_tombstones (build_id, game_id, deleted_object_count, purged_at) VALUES (?, ?, ?, ?)',
    )
    .bind(options.buildId, options.gameId, options.deletedObjectCount, options.nowIso)
    .run();
}

export async function listExpiredPublishLocks(
  db: D1DatabaseLike,
  nowIso: string,
  limit = 50,
): Promise<GamePublishLockRow[]> {
  const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
  const res = await db
    .prepare(
      'SELECT game_id, fencing_token, idempotency_key, operation_type, target_build_id, previous_build_id, previous_status, locked_by, lock_acquired_at, lock_expires_at FROM game_publish_locks WHERE lock_expires_at < ? ORDER BY lock_expires_at ASC LIMIT ?',
    )
    .bind(nowIso, safeLimit)
    .all<GamePublishLockRow>();
  return res.results ?? [];
}
