import { ID_PATTERN } from './cloudinary';
import type { AvatarUploadPolicy, D1DatabaseLike, MediaWorkerEnv } from './types';

export const DEFAULT_GLOBAL_DAILY_UPLOADS = 100;
export const DEFAULT_USER_DAILY_UPLOADS = 10;
export const DEFAULT_GLOBAL_DAILY_DELETES = 150;
export const DEFAULT_USER_DAILY_DELETES = 20;
export const MAX_SAFE_DAILY_QUOTA = 10_000;

export const CLOUD_NAME_PATTERN = /^[a-zA-Z0-9_-]{1,100}$/;
const LOCAL_DEV_HOSTS = new Set(['localhost', '127.0.0.1']);
const STRICT_POSITIVE_INT_PATTERN = /^\d+$/;

export interface ResolvedQuotaConfig {
  maxGlobalDailyUploads: number;
  maxUserDailyUploads: number;
  maxGlobalDailyDeletes: number;
  maxUserDailyDeletes: number;
}

export interface ValidatedWorkerConfig {
  firebaseProjectId: string;
  allowedOrigins: Set<string>;
  avatarUploadPolicy: AvatarUploadPolicy;
  cloudinaryCloudName: string;
  cloudinaryApiKey: string;
  cloudinaryApiSecret: string;
  mediaDb: D1DatabaseLike;
  quotas: ResolvedQuotaConfig;
}

export function parseAllowedOrigins(raw: string): Set<string> {
  const allowed = new Set<string>();
  for (const part of raw.split(',')) {
    const trimmed = part.trim();
    if (!trimmed || trimmed.includes('*')) {
      continue;
    }
    try {
      const parsed = new URL(trimmed);
      const isLocalHttp =
        parsed.protocol === 'http:' && LOCAL_DEV_HOSTS.has(parsed.hostname);
      if (parsed.protocol === 'https:' || isLocalHttp) {
        allowed.add(parsed.origin);
      }
    } catch {
      // Ignore malformed entries; callers fail closed if the resulting allowlist is empty.
    }
  }
  return allowed;
}

/**
 * Resolves AVATAR_UPLOAD_POLICY fail closed:
 * - Missing or empty defaults strictly to 'admins_only'.
 * - Only exact 'admins_only' or 'verified_users' are accepted.
 * - Any other non-empty value is rejected so typos cannot silently relax policy.
 */
export function resolveAvatarUploadPolicy(
  raw: string | undefined,
): { ok: true; policy: AvatarUploadPolicy } | { ok: false; reason: 'invalid_avatar_upload_policy' } {
  if (raw === undefined || raw.trim() === '') {
    return { ok: true, policy: 'admins_only' };
  }
  const normalized = raw.trim();
  if (normalized === 'admins_only' || normalized === 'verified_users') {
    return { ok: true, policy: normalized };
  }
  return { ok: false, reason: 'invalid_avatar_upload_policy' };
}

/**
 * Strictly parses a daily quota env var.
 * Missing/empty falls back to the safe default; explicit malformed, zero, negative,
 * non-integer, or excessively large values fail closed.
 */
export function parseStrictDailyQuota(
  raw: string | undefined,
  fallback: number,
  maxAllowed: number = MAX_SAFE_DAILY_QUOTA,
): { ok: true; value: number } | { ok: false; reason: 'invalid_quota' } {
  if (raw === undefined || raw.trim() === '') {
    return { ok: true, value: fallback };
  }
  const trimmed = raw.trim();
  if (!STRICT_POSITIVE_INT_PATTERN.test(trimmed)) {
    return { ok: false, reason: 'invalid_quota' };
  }
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > maxAllowed) {
    return { ok: false, reason: 'invalid_quota' };
  }
  return { ok: true, value: parsed };
}

export function isD1DatabaseLike(value: unknown): value is D1DatabaseLike {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { prepare?: unknown }).prepare === 'function'
  );
}

/**
 * Validates all required Worker configuration for mutating media endpoints.
 * Returns sanitized reason codes only — never logs or returns secret values.
 */
export function validateWorkerConfig(
  env: MediaWorkerEnv,
): { ok: true; config: ValidatedWorkerConfig } | { ok: false; reason: string } {
  const firebaseProjectId = env.FIREBASE_PROJECT_ID?.trim() ?? '';
  if (!firebaseProjectId || !ID_PATTERN.test(firebaseProjectId)) {
    return { ok: false, reason: 'invalid_firebase_project_id' };
  }

  const allowedOrigins = parseAllowedOrigins(env.ALLOWED_ORIGINS ?? '');
  if (allowedOrigins.size === 0) {
    return { ok: false, reason: 'invalid_allowed_origins' };
  }

  const policyResult = resolveAvatarUploadPolicy(env.AVATAR_UPLOAD_POLICY);
  if (!policyResult.ok) {
    return { ok: false, reason: policyResult.reason };
  }

  const cloudinaryCloudName = env.CLOUDINARY_CLOUD_NAME?.trim() ?? '';
  const cloudinaryApiKey = env.CLOUDINARY_API_KEY?.trim() ?? '';
  const cloudinaryApiSecret = env.CLOUDINARY_API_SECRET?.trim() ?? '';
  if (
    !cloudinaryCloudName ||
    !CLOUD_NAME_PATTERN.test(cloudinaryCloudName) ||
    !cloudinaryApiKey ||
    !cloudinaryApiSecret
  ) {
    return { ok: false, reason: 'invalid_cloudinary_config' };
  }

  if (!isD1DatabaseLike(env.MEDIA_DB)) {
    return { ok: false, reason: 'missing_media_db' };
  }

  const maxGlobalDailyUploads = parseStrictDailyQuota(
    env.MAX_GLOBAL_DAILY_UPLOADS,
    DEFAULT_GLOBAL_DAILY_UPLOADS,
  );
  const maxUserDailyUploads = parseStrictDailyQuota(
    env.MAX_USER_DAILY_UPLOADS,
    DEFAULT_USER_DAILY_UPLOADS,
  );
  const maxGlobalDailyDeletes = parseStrictDailyQuota(
    env.MAX_GLOBAL_DAILY_DELETES,
    DEFAULT_GLOBAL_DAILY_DELETES,
  );
  const maxUserDailyDeletes = parseStrictDailyQuota(
    env.MAX_USER_DAILY_DELETES,
    DEFAULT_USER_DAILY_DELETES,
  );

  if (
    !maxGlobalDailyUploads.ok ||
    !maxUserDailyUploads.ok ||
    !maxGlobalDailyDeletes.ok ||
    !maxUserDailyDeletes.ok
  ) {
    return { ok: false, reason: 'invalid_quota_config' };
  }

  return {
    ok: true,
    config: {
      firebaseProjectId,
      allowedOrigins,
      avatarUploadPolicy: policyResult.policy,
      cloudinaryCloudName,
      cloudinaryApiKey,
      cloudinaryApiSecret,
      mediaDb: env.MEDIA_DB,
      quotas: {
        maxGlobalDailyUploads: maxGlobalDailyUploads.value,
        maxUserDailyUploads: maxUserDailyUploads.value,
        maxGlobalDailyDeletes: maxGlobalDailyDeletes.value,
        maxUserDailyDeletes: maxUserDailyDeletes.value,
      },
    },
  };
}
