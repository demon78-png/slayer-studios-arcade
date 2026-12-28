import type { D1DatabaseLike, MediaPurpose } from './types';

export function utcDayKey(nowMs: number = Date.now()): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

export function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return fallback;
  }
  return parsed;
}

/**
 * Atomically increments a persistent D1 daily quota bucket only while count < limit.
 * Never relies on per-isolate in-memory Worker counters.
 */
export async function consumeDailyQuota(params: {
  db: D1DatabaseLike;
  bucketKey: string;
  dayUtc: string;
  limit: number;
  nowMs?: number;
}): Promise<boolean> {
  const now = params.nowMs ?? Date.now();
  const result = await params.db
    .prepare(
      `INSERT INTO upload_quotas (bucket_key, day_utc, count, updated_at)
       VALUES (?1, ?2, 1, ?3)
       ON CONFLICT(bucket_key) DO UPDATE SET
         count = count + 1,
         updated_at = ?3
       WHERE upload_quotas.count < ?4`,
    )
    .bind(params.bucketKey, params.dayUtc, now, params.limit)
    .run();

  return (result.meta?.changes ?? 0) === 1;
}

/**
 * Releases a previously reserved daily quota increment when a secondary guard
 * (such as the global cap) rejects the request.
 */
export async function releaseDailyQuota(params: {
  db: D1DatabaseLike;
  bucketKey: string;
  nowMs?: number;
}): Promise<void> {
  const now = params.nowMs ?? Date.now();
  await params.db
    .prepare(
      `UPDATE upload_quotas
       SET count = count - 1,
           updated_at = ?2
       WHERE bucket_key = ?1
         AND count > 0`,
    )
    .bind(params.bucketKey, now)
    .run();
}

export interface UploadNonceRecord {
  purpose: MediaPurpose;
  expires_at: number;
  consumed_at: number | null;
}

export async function getUploadNonce(params: {
  db: D1DatabaseLike;
  publicId: string;
  ownerUid: string;
}): Promise<UploadNonceRecord | null> {
  return params.db
    .prepare(
      `SELECT purpose, expires_at, consumed_at
       FROM upload_nonces
       WHERE public_id = ?1
         AND owner_uid = ?2`,
    )
    .bind(params.publicId, params.ownerUid)
    .first<UploadNonceRecord>();
}

export async function reserveUploadNonce(params: {
  db: D1DatabaseLike;
  publicId: string;
  ownerUid: string;
  purpose: MediaPurpose;
  expiresAt: number;
  nowMs?: number;
}): Promise<void> {
  const now = params.nowMs ?? Date.now();
  await params.db
    .prepare(
      `INSERT INTO upload_nonces (public_id, owner_uid, purpose, expires_at, consumed_at, created_at)
       VALUES (?1, ?2, ?3, ?4, NULL, ?5)`,
    )
    .bind(params.publicId, params.ownerUid, params.purpose, params.expiresAt, now)
    .run();
}

/**
 * Atomically consumes an issued upload nonce exactly once before expiration.
 * Prevents replaying a prior upload verification request or concurrent double-verification.
 */
export async function consumeUploadNonce(params: {
  db: D1DatabaseLike;
  publicId: string;
  ownerUid: string;
  nowMs?: number;
}): Promise<boolean> {
  const now = params.nowMs ?? Date.now();
  const result = await params.db
    .prepare(
      `UPDATE upload_nonces
       SET consumed_at = ?1
       WHERE public_id = ?2
         AND owner_uid = ?3
         AND consumed_at IS NULL
         AND expires_at >= ?1`,
    )
    .bind(now, params.publicId, params.ownerUid)
    .run();

  return (result.meta?.changes ?? 0) === 1;
}

/**
 * Releases a claimed nonce only if it is still stamped with this request's claim timestamp,
 * allowing safe retries after transient upstream Cloudinary failures.
 */
export async function releaseUploadNonceClaim(params: {
  db: D1DatabaseLike;
  publicId: string;
  ownerUid: string;
  claimedAt: number;
}): Promise<void> {
  await params.db
    .prepare(
      `UPDATE upload_nonces
       SET consumed_at = NULL
       WHERE public_id = ?1
         AND owner_uid = ?2
         AND consumed_at = ?3`,
    )
    .bind(params.publicId, params.ownerUid, params.claimedAt)
    .run();
}

export async function recordMediaAudit(params: {
  db: D1DatabaseLike;
  actorUid: string;
  action: 'sign_upload' | 'verify_upload' | 'reject_upload' | 'delete_asset';
  purpose?: MediaPurpose;
  publicId: string;
  outcome: 'allowed' | 'denied' | 'destroyed' | 'error';
  detail?: string;
  nowMs?: number;
}): Promise<void> {
  const id = crypto.randomUUID().replace(/-/g, '');
  const now = params.nowMs ?? Date.now();
  await params.db
    .prepare(
      `INSERT INTO media_audit (id, actor_uid, action, purpose, public_id, outcome, detail, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`,
    )
    .bind(
      id,
      params.actorUid,
      params.action,
      params.purpose ?? null,
      params.publicId,
      params.outcome,
      params.detail ?? null,
      now,
    )
    .run();
}
