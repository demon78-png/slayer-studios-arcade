import type { D1DatabaseLike, GamesWorkerEnv, R2BucketLike } from './types';

export const ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;
export const FIRESTORE_DATABASE_ID_PATTERN = /^(\(default\)|[a-z][a-z0-9-]{2,61}[a-z0-9])$/;
export const SHA256_HEX_PATTERN = /^[a-f0-9]{64}$/;
export const MIN_PREVIEW_SECRET_LENGTH = 32;
export const DEFAULT_FIRESTORE_DATABASE_ID = '(default)';

const STRICT_POSITIVE_INT_PATTERN = /^\d+$/;
const BASIC_EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const LOCAL_DEV_HOSTS = new Set(['localhost', '127.0.0.1']);

/**
 * PROVISIONAL pilot defaults (proposals until explicitly signed off).
 * Override via strict positive integer env vars; invalid values fail closed.
 */
export const PROVISIONAL_LIMITS = {
  maxZipBytes: 50 * 1024 * 1024, // 50 MiB
  maxExtractedBytes: 100 * 1024 * 1024, // 100 MiB
  maxFileBytes: 15 * 1024 * 1024, // 15 MiB
  maxFileCount: 500,
  maxCompressionRatio: 100,
  lockTtlSeconds: 300, // 5 minutes
  uploadExpirySeconds: 3600, // 1 hour
  previewTokenTtlSeconds: 900, // 15 minutes
  maxDailyBuilds: 5, // Staging default; production wrangler.toml sets 20
  maxDailyBytes: 200 * 1024 * 1024, // 200 MiB staging default; prod sets 1 GiB
  gcGraceSeconds: 24 * 3600, // 24 hours before failed/expired builds are eligible for R2 GC
} as const;

const HARD_MAX_LIMITS = {
  maxZipBytes: 100 * 1024 * 1024,
  maxExtractedBytes: 500 * 1024 * 1024,
  maxFileBytes: 50 * 1024 * 1024,
  maxFileCount: 2000,
  maxCompressionRatio: 500,
  lockTtlSeconds: 3600,
  uploadExpirySeconds: 24 * 3600,
  previewTokenTtlSeconds: 3600,
  maxDailyBuilds: 500,
  maxDailyBytes: 10 * 1024 * 1024 * 1024,
  gcGraceSeconds: 30 * 24 * 3600,
} as const;

/**
 * Strict MIME allowlist for private HTML5 game builds.
 * Explicitly EXCLUDES image/svg+xml and executable/server-side scripts.
 */
export const ALLOWED_GAME_MIME_TYPES: ReadonlyMap<string, readonly string[]> = new Map([
  ['.html', ['text/html']],
  ['.htm', ['text/html']],
  ['.js', ['text/javascript', 'application/javascript']],
  ['.mjs', ['text/javascript', 'application/javascript']],
  ['.css', ['text/css']],
  ['.json', ['application/json']],
  ['.wasm', ['application/wasm']],
  ['.png', ['image/png']],
  ['.jpg', ['image/jpeg']],
  ['.jpeg', ['image/jpeg']],
  ['.webp', ['image/webp']],
  ['.gif', ['image/gif']],
  ['.ico', ['image/x-icon', 'image/vnd.microsoft.icon']],
  ['.mp3', ['audio/mpeg']],
  ['.ogg', ['audio/ogg', 'video/ogg']],
  ['.wav', ['audio/wav', 'audio/x-wav']],
  ['.m4a', ['audio/mp4']],
  ['.mp4', ['video/mp4']],
  ['.webm', ['video/webm', 'audio/webm']],
  ['.woff', ['font/woff']],
  ['.woff2', ['font/woff2']],
  ['.ttf', ['font/ttf']],
  ['.otf', ['font/otf']],
  ['.txt', ['text/plain']],
  ['.xml', ['application/xml', 'text/xml']],
  ['.pck', ['application/octet-stream']],
  ['.data', ['application/octet-stream']],
  ['.bin', ['application/octet-stream']],
  ['.glb', ['model/gltf-binary', 'application/octet-stream']],
  ['.gltf', ['model/gltf+json', 'application/json']],
  ['.atlas', ['text/plain']],
  ['.fnt', ['text/plain', 'application/xml']],
]);

export const BLOCKED_EXTENSIONS: ReadonlySet<string> = new Set([
  '.svg',
  '.svgz',
  '.xhtml',
  '.php',
  '.sh',
  '.bat',
  '.exe',
  '.dll',
  '.msi',
  '.ps1',
  '.py',
  '.rb',
]);

export const BLOCKED_MIME_TYPES: ReadonlySet<string> = new Set([
  'image/svg+xml',
  'application/xhtml+xml',
]);

export interface ResolvedLimits {
  maxZipBytes: number;
  maxExtractedBytes: number;
  maxFileBytes: number;
  maxFileCount: number;
  maxCompressionRatio: number;
  lockTtlSeconds: number;
  uploadExpirySeconds: number;
  previewTokenTtlSeconds: number;
  maxDailyBuilds: number;
  maxDailyBytes: number;
  gcGraceSeconds: number;
}

export interface ValidatedGamesWorkerConfig {
  firebaseProjectId: string;
  firestoreDatabaseId: string;
  canonicalDeliveryOrigin: string | null;
  allowedOrigins: Set<string>;
  previewTokenSecret: string;
  bootstrapOwnerEmail: string | null;
  gamesDb: D1DatabaseLike;
  gamesBucket: R2BucketLike;
  limits: ResolvedLimits;
}

export function isUploadsEnabled(env: GamesWorkerEnv): boolean {
  return env.GAME_UPLOADS_ENABLED === 'true';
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
      if (parsed.username || parsed.password) {
        continue;
      }
      const isLocalHttp =
        parsed.protocol === 'http:' && LOCAL_DEV_HOSTS.has(parsed.hostname);
      if (parsed.protocol === 'https:' || isLocalHttp) {
        allowed.add(parsed.origin);
      }
    } catch {
      // Malformed entries are dropped; callers fail closed if the resulting set is empty.
    }
  }
  return allowed;
}

export function parseSingleOrigin(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes('*')) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.username || parsed.password) {
      return null;
    }
    const isLocalHttp = parsed.protocol === 'http:' && LOCAL_DEV_HOSTS.has(parsed.hostname);
    if (parsed.protocol === 'https:' || isLocalHttp) {
      return parsed.origin;
    }
  } catch {
    return null;
  }
  return null;
}

export function resolveFirestoreDatabaseId(raw: string | undefined): string | null {
  const trimmed = raw?.trim() ?? '';
  if (!trimmed) {
    return DEFAULT_FIRESTORE_DATABASE_ID;
  }
  if (!FIRESTORE_DATABASE_ID_PATTERN.test(trimmed)) {
    return null;
  }
  return trimmed;
}

export function parseStrictPositiveInt(
  raw: string | undefined,
  fallback: number,
  maxAllowed: number,
): { ok: true; value: number } | { ok: false; reason: 'invalid_limit' } {
  if (raw === undefined || raw.trim() === '') {
    return { ok: true, value: fallback };
  }
  const trimmed = raw.trim();
  if (!STRICT_POSITIVE_INT_PATTERN.test(trimmed)) {
    return { ok: false, reason: 'invalid_limit' };
  }
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > maxAllowed) {
    return { ok: false, reason: 'invalid_limit' };
  }
  return { ok: true, value: parsed };
}

export function isD1DatabaseLike(value: unknown): value is D1DatabaseLike {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { prepare?: unknown }).prepare === 'function' &&
    typeof (value as { batch?: unknown }).batch === 'function'
  );
}

export function isR2BucketLike(value: unknown): value is R2BucketLike {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { put?: unknown }).put === 'function' &&
    typeof (value as { get?: unknown }).get === 'function' &&
    typeof (value as { head?: unknown }).head === 'function' &&
    typeof (value as { delete?: unknown }).delete === 'function'
  );
}

/**
 * Validates all required configuration for operational routes.
 * Fails closed with sanitized reason codes — never leaks secret values.
 */
export function validateGamesWorkerConfig(
  env: GamesWorkerEnv,
): { ok: true; config: ValidatedGamesWorkerConfig } | { ok: false; reason: string } {
  const firebaseProjectId = env.FIREBASE_PROJECT_ID?.trim() ?? '';
  if (!firebaseProjectId || !ID_PATTERN.test(firebaseProjectId)) {
    return { ok: false, reason: 'invalid_firebase_project_id' };
  }

  const firestoreDatabaseId = resolveFirestoreDatabaseId(env.FIRESTORE_DATABASE_ID);
  if (!firestoreDatabaseId) {
    return { ok: false, reason: 'invalid_firestore_database_id' };
  }

  const rawCanonicalOrigin = env.CANONICAL_DELIVERY_ORIGIN?.trim() ?? '';
  let canonicalDeliveryOrigin: string | null = null;
  if (rawCanonicalOrigin) {
    const parsedCanonical = parseSingleOrigin(rawCanonicalOrigin);
    if (!parsedCanonical) {
      return { ok: false, reason: 'invalid_canonical_delivery_origin' };
    }
    canonicalDeliveryOrigin = parsedCanonical;
  }

  const allowedOrigins = parseAllowedOrigins(env.ALLOWED_ORIGINS ?? '');
  if (allowedOrigins.size === 0) {
    return { ok: false, reason: 'invalid_allowed_origins' };
  }

  const previewTokenSecret = env.PREVIEW_TOKEN_SECRET?.trim() ?? '';
  if (previewTokenSecret.length < MIN_PREVIEW_SECRET_LENGTH) {
    return { ok: false, reason: 'invalid_preview_token_secret' };
  }

  const rawBootstrapEmail = env.BOOTSTRAP_OWNER_EMAIL?.trim() ?? '';
  let bootstrapOwnerEmail: string | null = null;
  if (rawBootstrapEmail) {
    if (!BASIC_EMAIL_PATTERN.test(rawBootstrapEmail) || rawBootstrapEmail.length > 254) {
      return { ok: false, reason: 'invalid_bootstrap_owner_email' };
    }
    bootstrapOwnerEmail = rawBootstrapEmail.toLowerCase();
  }

  if (!isD1DatabaseLike(env.GAMES_DB)) {
    return { ok: false, reason: 'missing_games_db' };
  }

  if (!isR2BucketLike(env.GAMES_BUCKET)) {
    return { ok: false, reason: 'missing_games_bucket' };
  }

  const maxZipBytes = parseStrictPositiveInt(
    env.MAX_ZIP_BYTES,
    PROVISIONAL_LIMITS.maxZipBytes,
    HARD_MAX_LIMITS.maxZipBytes,
  );
  const maxExtractedBytes = parseStrictPositiveInt(
    env.MAX_EXTRACTED_BYTES,
    PROVISIONAL_LIMITS.maxExtractedBytes,
    HARD_MAX_LIMITS.maxExtractedBytes,
  );
  const maxFileBytes = parseStrictPositiveInt(
    env.MAX_FILE_BYTES,
    PROVISIONAL_LIMITS.maxFileBytes,
    HARD_MAX_LIMITS.maxFileBytes,
  );
  const maxFileCount = parseStrictPositiveInt(
    env.MAX_FILE_COUNT,
    PROVISIONAL_LIMITS.maxFileCount,
    HARD_MAX_LIMITS.maxFileCount,
  );
  const maxCompressionRatio = parseStrictPositiveInt(
    env.MAX_COMPRESSION_RATIO,
    PROVISIONAL_LIMITS.maxCompressionRatio,
    HARD_MAX_LIMITS.maxCompressionRatio,
  );
  const lockTtlSeconds = parseStrictPositiveInt(
    env.LOCK_TTL_SECONDS,
    PROVISIONAL_LIMITS.lockTtlSeconds,
    HARD_MAX_LIMITS.lockTtlSeconds,
  );
  const uploadExpirySeconds = parseStrictPositiveInt(
    env.UPLOAD_EXPIRY_SECONDS,
    PROVISIONAL_LIMITS.uploadExpirySeconds,
    HARD_MAX_LIMITS.uploadExpirySeconds,
  );
  const previewTokenTtlSeconds = parseStrictPositiveInt(
    env.PREVIEW_TOKEN_TTL_SECONDS,
    PROVISIONAL_LIMITS.previewTokenTtlSeconds,
    HARD_MAX_LIMITS.previewTokenTtlSeconds,
  );
  const maxDailyBuilds = parseStrictPositiveInt(
    env.MAX_DAILY_BUILDS,
    PROVISIONAL_LIMITS.maxDailyBuilds,
    HARD_MAX_LIMITS.maxDailyBuilds,
  );
  const maxDailyBytes = parseStrictPositiveInt(
    env.MAX_DAILY_BYTES,
    PROVISIONAL_LIMITS.maxDailyBytes,
    HARD_MAX_LIMITS.maxDailyBytes,
  );
  const gcGraceSeconds = parseStrictPositiveInt(
    env.GC_GRACE_SECONDS,
    PROVISIONAL_LIMITS.gcGraceSeconds,
    HARD_MAX_LIMITS.gcGraceSeconds,
  );

  if (
    !maxZipBytes.ok ||
    !maxExtractedBytes.ok ||
    !maxFileBytes.ok ||
    !maxFileCount.ok ||
    !maxCompressionRatio.ok ||
    !lockTtlSeconds.ok ||
    !uploadExpirySeconds.ok ||
    !previewTokenTtlSeconds.ok ||
    !maxDailyBuilds.ok ||
    !maxDailyBytes.ok ||
    !gcGraceSeconds.ok
  ) {
    return { ok: false, reason: 'invalid_limit_config' };
  }

  if (maxFileBytes.value > maxExtractedBytes.value) {
    return { ok: false, reason: 'invalid_limit_bounds' };
  }

  return {
    ok: true,
    config: {
      firebaseProjectId,
      firestoreDatabaseId,
      canonicalDeliveryOrigin,
      allowedOrigins,
      previewTokenSecret,
      bootstrapOwnerEmail,
      gamesDb: env.GAMES_DB,
      gamesBucket: env.GAMES_BUCKET,
      limits: {
        maxZipBytes: maxZipBytes.value,
        maxExtractedBytes: maxExtractedBytes.value,
        maxFileBytes: maxFileBytes.value,
        maxFileCount: maxFileCount.value,
        maxCompressionRatio: maxCompressionRatio.value,
        lockTtlSeconds: lockTtlSeconds.value,
        uploadExpirySeconds: uploadExpirySeconds.value,
        previewTokenTtlSeconds: previewTokenTtlSeconds.value,
        maxDailyBuilds: maxDailyBuilds.value,
        maxDailyBytes: maxDailyBytes.value,
        gcGraceSeconds: gcGraceSeconds.value,
      },
    },
  };
}

/**
 * Builds sandbox-compatible CSP headers for game asset delivery.
 * NOTE: Deliberately omits allow-same-origin guidance for the Arcade iframe.
 * Engine-specific flags ('wasm-unsafe-eval', COOP, COEP) remain documented as
 * unresolved compatibility items pending engine selection.
 */
export function buildGameDeliveryCsp(allowedOrigins: ReadonlySet<string>): string {
  const frameAncestors = Array.from(allowedOrigins).join(' ');
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    "connect-src 'self'",
    "font-src 'self' data:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'none'",
    `frame-ancestors ${frameAncestors}`,
  ].join('; ');
}
