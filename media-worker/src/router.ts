import {
  ALLOWED_FORMATS_LIST,
  ALLOWED_MIME_TYPES,
  buildServerPublicId,
  buildSignedUploadParams,
  destroyCloudinaryAsset,
  fetchCloudinaryAssetInfo,
  ID_PATTERN,
  isExpectedCloudinaryUrl,
  isOwnedPublicId,
  isValidCloudinaryPublicId,
  MAX_IMAGE_BYTES,
} from './cloudinary';
import { checkIsAdmin, verifyFirebaseIdToken } from './firebaseAuth';
import {
  consumeDailyQuota,
  consumeUploadNonce,
  getUploadNonce,
  parsePositiveInt,
  recordMediaAudit,
  releaseDailyQuota,
  releaseUploadNonceClaim,
  reserveUploadNonce,
  utcDayKey,
} from './rateLimit';
import type { MediaPurpose, MediaWorkerEnv } from './types';

const VALID_PURPOSES: ReadonlySet<string> = new Set<MediaPurpose>([
  'avatar',
  'banner',
  'game_cover',
  'game_screenshot',
]);

const ADMIN_PURPOSES: ReadonlySet<MediaPurpose> = new Set<MediaPurpose>([
  'banner',
  'game_cover',
  'game_screenshot',
]);

const LOCAL_DEV_HOSTS = new Set(['localhost', '127.0.0.1']);
export const MAX_REQUEST_BODY_BYTES = 4096;

export interface RouterDeps {
  fetchImpl?: typeof fetch;
  getJwk?: (kid: string) => Promise<JsonWebKey | null>;
  nowMs?: () => number;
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
      // Ignore malformed entries.
    }
  }
  return allowed;
}

function buildCorsHeaders(allowedOrigin: string | null): Record<string, string> {
  const headers: Record<string, string> = {
    'Vary': 'Origin',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  };
  if (allowedOrigin) {
    headers['Access-Control-Allow-Origin'] = allowedOrigin;
    headers['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS';
    headers['Access-Control-Allow-Headers'] = 'Authorization, Content-Type';
    headers['Access-Control-Max-Age'] = '600';
  }
  return headers;
}

function jsonResponse(
  body: Record<string, unknown>,
  status: number,
  allowedOrigin: string | null,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...buildCorsHeaders(allowedOrigin),
    },
  });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasOnlyKeys(obj: Record<string, unknown>, allowed: readonly string[]): boolean {
  const allowedSet = new Set(allowed);
  return Object.keys(obj).every((k) => allowedSet.has(k));
}

function hasCloudinaryConfig(env: MediaWorkerEnv): boolean {
  return Boolean(
    env.CLOUDINARY_CLOUD_NAME?.trim() &&
      env.CLOUDINARY_API_KEY?.trim() &&
      env.CLOUDINARY_API_SECRET?.trim() &&
      env.MEDIA_DB,
  );
}

function isTransientCloudinaryReason(reason: string): boolean {
  return (
    reason === 'network_error' ||
    reason === 'cloudinary_408' ||
    reason === 'cloudinary_429' ||
    /^cloudinary_5\d\d$/.test(reason)
  );
}

async function readBoundedJsonBody(
  request: Request,
  maxBytes: number,
): Promise<{ ok: true; value: unknown } | { ok: false; status: 400 | 413; error: string }> {
  const contentLengthHeader = request.headers.get('Content-Length');
  if (contentLengthHeader !== null) {
    const parsedLength = Number.parseInt(contentLengthHeader, 10);
    if (Number.isFinite(parsedLength) && parsedLength > maxBytes) {
      return { ok: false, status: 413, error: 'Request body is too large.' };
    }
  }

  let rawBytes: Uint8Array;
  if (request.body) {
    const reader = request.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel();
          return { ok: false, status: 413, error: 'Request body is too large.' };
        }
        chunks.push(value);
      }
    } catch {
      return { ok: false, status: 400, error: 'Could not read request body.' };
    }
    rawBytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      rawBytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
  } else {
    const buffer = await request.arrayBuffer();
    if (buffer.byteLength > maxBytes) {
      return { ok: false, status: 413, error: 'Request body is too large.' };
    }
    rawBytes = new Uint8Array(buffer);
  }

  try {
    const text = new TextDecoder().decode(rawBytes);
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, status: 400, error: 'Invalid JSON body.' };
  }
}

export async function handleMediaRequest(
  request: Request,
  env: MediaWorkerEnv,
  deps: RouterDeps = {},
): Promise<Response> {
  const url = new URL(request.url);
  const allowedOrigins = parseAllowedOrigins(env.ALLOWED_ORIGINS ?? '');
  const originHeader = request.headers.get('Origin');
  const matchedOrigin =
    originHeader && allowedOrigins.has(originHeader) ? originHeader : null;

  if (request.method === 'OPTIONS') {
    if (!matchedOrigin) {
      return jsonResponse({ error: 'Origin not allowed.' }, 403, null);
    }
    return new Response(null, { status: 204, headers: buildCorsHeaders(matchedOrigin) });
  }

  if (url.pathname === '/health' && request.method === 'GET') {
    return jsonResponse(
      { ok: true, uploadsEnabled: env.UPLOADS_ENABLED === 'true' },
      200,
      matchedOrigin,
    );
  }

  if (originHeader && !matchedOrigin) {
    return jsonResponse({ error: 'Origin not allowed.' }, 403, null);
  }

  if (request.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed.' }, 405, matchedOrigin);
  }

  const nowMs = deps.nowMs ? deps.nowMs() : Date.now();
  const nowSeconds = Math.floor(nowMs / 1000);
  const day = utcDayKey(nowMs);

  if (
    url.pathname === '/media/sign-upload' ||
    url.pathname === '/media/verify-upload' ||
    url.pathname === '/media/delete'
  ) {
    if (env.UPLOADS_ENABLED !== 'true') {
      return jsonResponse(
        { error: 'Media operations are temporarily disabled.' },
        503,
        matchedOrigin,
      );
    }
    if (!hasCloudinaryConfig(env)) {
      return jsonResponse({ error: 'Media backend is not configured.' }, 503, matchedOrigin);
    }
  } else {
    return jsonResponse({ error: 'Not found.' }, 404, matchedOrigin);
  }

  const authResult = await verifyFirebaseIdToken({
    authorizationHeader: request.headers.get('Authorization'),
    projectId: env.FIREBASE_PROJECT_ID,
    nowSeconds,
    getJwk: deps.getJwk,
    fetchImpl: deps.fetchImpl,
  });
  if (!authResult.ok) {
    return jsonResponse({ error: authResult.error }, authResult.status, matchedOrigin);
  }
  const user = authResult.user;

  const parsedBody = await readBoundedJsonBody(request, MAX_REQUEST_BODY_BYTES);
  if (!parsedBody.ok) {
    return jsonResponse({ error: parsedBody.error }, parsedBody.status, matchedOrigin);
  }
  const body = parsedBody.value;
  if (!isPlainObject(body)) {
    return jsonResponse({ error: 'Request body must be a JSON object.' }, 400, matchedOrigin);
  }

  if (url.pathname === '/media/sign-upload') {
    if (!hasOnlyKeys(body, ['purpose', 'gameId', 'contentType', 'byteSize'])) {
      return jsonResponse(
        { error: 'Unexpected parameters are not allowed when requesting an upload signature.' },
        400,
        matchedOrigin,
      );
    }
    const purpose = body.purpose;
    if (typeof purpose !== 'string' || !VALID_PURPOSES.has(purpose)) {
      return jsonResponse({ error: 'Invalid media purpose.' }, 400, matchedOrigin);
    }
    const typedPurpose = purpose as MediaPurpose;

    if (typeof body.contentType !== 'string' || !ALLOWED_MIME_TYPES.has(body.contentType)) {
      return jsonResponse(
        { error: 'Only PNG, JPEG, and WebP images are permitted.' },
        400,
        matchedOrigin,
      );
    }
    if (
      typeof body.byteSize !== 'number' ||
      !Number.isFinite(body.byteSize) ||
      body.byteSize < 1 ||
      body.byteSize > MAX_IMAGE_BYTES
    ) {
      return jsonResponse(
        { error: 'Image size must be between 1 byte and 5 MiB.' },
        400,
        matchedOrigin,
      );
    }

    let gameId: string | undefined;
    if (typedPurpose === 'game_cover' || typedPurpose === 'game_screenshot') {
      if (typeof body.gameId !== 'string' || !ID_PATTERN.test(body.gameId)) {
        return jsonResponse({ error: 'Valid gameId is required.' }, 400, matchedOrigin);
      }
      gameId = body.gameId;
    }

    if (ADMIN_PURPOSES.has(typedPurpose)) {
      const isAdmin = await checkIsAdmin(user, env.FIREBASE_PROJECT_ID, deps.fetchImpl);
      if (!isAdmin) {
        return jsonResponse({ error: 'Admin permission required.' }, 403, matchedOrigin);
      }
    }

    const userLimit = parsePositiveInt(env.MAX_USER_DAILY_UPLOADS, 10);
    const globalLimit = parsePositiveInt(env.MAX_GLOBAL_DAILY_UPLOADS, 100);

    const userBucketKey = `upload:user:${user.uid}:${day}`;
    const userOk = await consumeDailyQuota({
      db: env.MEDIA_DB,
      bucketKey: userBucketKey,
      dayUtc: day,
      limit: userLimit,
      nowMs,
    });
    if (!userOk) {
      return jsonResponse(
        { error: 'Daily upload limit reached for your account.' },
        429,
        matchedOrigin,
      );
    }

    const globalOk = await consumeDailyQuota({
      db: env.MEDIA_DB,
      bucketKey: `upload:global:${day}`,
      dayUtc: day,
      limit: globalLimit,
      nowMs,
    });
    if (!globalOk) {
      await releaseDailyQuota({
        db: env.MEDIA_DB,
        bucketKey: userBucketKey,
        nowMs,
      });
      return jsonResponse(
        { error: 'Global free-tier daily upload cap reached. Existing images are unaffected.' },
        429,
        matchedOrigin,
      );
    }

    const publicId = buildServerPublicId({
      purpose: typedPurpose,
      uid: user.uid,
      gameId,
    });
    const signed = await buildSignedUploadParams({
      cloudName: env.CLOUDINARY_CLOUD_NAME,
      apiKey: env.CLOUDINARY_API_KEY,
      apiSecret: env.CLOUDINARY_API_SECRET,
      publicId,
      nowSeconds,
    });
    await reserveUploadNonce({
      db: env.MEDIA_DB,
      publicId,
      ownerUid: user.uid,
      purpose: typedPurpose,
      expiresAt: signed.expiresAt,
      nowMs,
    });
    await recordMediaAudit({
      db: env.MEDIA_DB,
      actorUid: user.uid,
      action: 'sign_upload',
      purpose: typedPurpose,
      publicId,
      outcome: 'allowed',
      nowMs,
    });

    return jsonResponse({ ...signed }, 200, matchedOrigin);
  }

  if (url.pathname === '/media/verify-upload') {
    if (!hasOnlyKeys(body, ['publicId'])) {
      return jsonResponse({ error: 'Only publicId is accepted.' }, 400, matchedOrigin);
    }
    const publicId = body.publicId;
    if (typeof publicId !== 'string' || !isValidCloudinaryPublicId(publicId)) {
      return jsonResponse({ error: 'Invalid publicId.' }, 400, matchedOrigin);
    }

    const nonceRecord = await getUploadNonce({
      db: env.MEDIA_DB,
      publicId,
      ownerUid: user.uid,
    });
    if (!nonceRecord || nonceRecord.consumed_at !== null || nonceRecord.expires_at < nowMs) {
      return jsonResponse(
        { error: 'Upload token is invalid, expired, already used, or owned by another user.' },
        409,
        matchedOrigin,
      );
    }

    if (ADMIN_PURPOSES.has(nonceRecord.purpose)) {
      const stillAdmin = await checkIsAdmin(user, env.FIREBASE_PROJECT_ID, deps.fetchImpl);
      if (!stillAdmin) {
        await recordMediaAudit({
          db: env.MEDIA_DB,
          actorUid: user.uid,
          action: 'reject_upload',
          purpose: nonceRecord.purpose,
          publicId,
          outcome: 'denied',
          detail: 'admin_permission_revoked_before_verify',
          nowMs,
        });
        return jsonResponse(
          { error: 'Admin permission required to verify this media asset.' },
          403,
          matchedOrigin,
        );
      }
    }

    const consumed = await consumeUploadNonce({
      db: env.MEDIA_DB,
      publicId,
      ownerUid: user.uid,
      nowMs,
    });
    if (!consumed) {
      return jsonResponse(
        { error: 'Upload token is invalid, expired, already used, or owned by another user.' },
        409,
        matchedOrigin,
      );
    }

    let info: Awaited<ReturnType<typeof fetchCloudinaryAssetInfo>>;
    try {
      info = await fetchCloudinaryAssetInfo({
        cloudName: env.CLOUDINARY_CLOUD_NAME,
        apiKey: env.CLOUDINARY_API_KEY,
        apiSecret: env.CLOUDINARY_API_SECRET,
        publicId,
        fetchImpl: deps.fetchImpl,
      });
    } catch {
      info = { ok: false, reason: 'network_error' };
    }
    if (!info.ok) {
      if (isTransientCloudinaryReason(info.reason)) {
        await releaseUploadNonceClaim({
          db: env.MEDIA_DB,
          publicId,
          ownerUid: user.uid,
          claimedAt: nowMs,
        });
        await recordMediaAudit({
          db: env.MEDIA_DB,
          actorUid: user.uid,
          action: 'verify_upload',
          purpose: nonceRecord.purpose,
          publicId,
          outcome: 'error',
          detail: `transient:${info.reason}`,
          nowMs,
        });
        return jsonResponse(
          { error: 'Temporary media verification error. Please retry.' },
          503,
          matchedOrigin,
        );
      }
      await recordMediaAudit({
        db: env.MEDIA_DB,
        actorUid: user.uid,
        action: 'verify_upload',
        purpose: nonceRecord.purpose,
        publicId,
        outcome: 'error',
        detail: info.reason,
        nowMs,
      });
      return jsonResponse({ error: 'Could not verify uploaded asset.' }, 422, matchedOrigin);
    }

    const validFormat = (ALLOWED_FORMATS_LIST as readonly string[]).includes(info.format);
    const validSize = info.bytes >= 1 && info.bytes <= MAX_IMAGE_BYTES;
    const validUrl = isExpectedCloudinaryUrl(info.secureUrl, env.CLOUDINARY_CLOUD_NAME);

    if (!validFormat || !validSize || !validUrl) {
      await destroyCloudinaryAsset({
        cloudName: env.CLOUDINARY_CLOUD_NAME,
        apiKey: env.CLOUDINARY_API_KEY,
        apiSecret: env.CLOUDINARY_API_SECRET,
        publicId,
        nowSeconds,
        fetchImpl: deps.fetchImpl,
      });
      await recordMediaAudit({
        db: env.MEDIA_DB,
        actorUid: user.uid,
        action: 'reject_upload',
        publicId,
        outcome: 'destroyed',
        detail: `format=${info.format},bytes=${info.bytes},urlOk=${validUrl}`,
        nowMs,
      });
      return jsonResponse(
        { error: 'Uploaded image failed server policy validation and was removed.' },
        422,
        matchedOrigin,
      );
    }

    await recordMediaAudit({
      db: env.MEDIA_DB,
      actorUid: user.uid,
      action: 'verify_upload',
      publicId,
      outcome: 'allowed',
      detail: `format=${info.format},bytes=${info.bytes}`,
      nowMs,
    });
    return jsonResponse(
      {
        ok: true,
        publicId,
        secureUrl: info.secureUrl,
        bytes: info.bytes,
        format: info.format,
      },
      200,
      matchedOrigin,
    );
  }

  // POST /media/delete
  if (!hasOnlyKeys(body, ['publicId'])) {
    return jsonResponse({ error: 'Only publicId is accepted.' }, 400, matchedOrigin);
  }
  const publicId = body.publicId;
  if (typeof publicId !== 'string' || !isValidCloudinaryPublicId(publicId)) {
    return jsonResponse({ error: 'Invalid publicId.' }, 400, matchedOrigin);
  }

  const isAdmin = await checkIsAdmin(user, env.FIREBASE_PROJECT_ID, deps.fetchImpl);
  if (!isOwnedPublicId(publicId, user.uid, isAdmin)) {
    await recordMediaAudit({
      db: env.MEDIA_DB,
      actorUid: user.uid,
      action: 'delete_asset',
      publicId,
      outcome: 'denied',
      detail: 'ownership_check_failed',
      nowMs,
    });
    return jsonResponse(
      { error: 'You do not have permission to delete this media asset.' },
      403,
      matchedOrigin,
    );
  }

  const userDeleteBucketKey = `delete:user:${user.uid}:${day}`;
  const userDeleteOk = await consumeDailyQuota({
    db: env.MEDIA_DB,
    bucketKey: userDeleteBucketKey,
    dayUtc: day,
    limit: parsePositiveInt(env.MAX_USER_DAILY_DELETES, 20),
    nowMs,
  });
  if (!userDeleteOk) {
    return jsonResponse(
      { error: 'Daily delete limit reached.' },
      429,
      matchedOrigin,
    );
  }
  const globalDeleteOk = await consumeDailyQuota({
    db: env.MEDIA_DB,
    bucketKey: `delete:global:${day}`,
    dayUtc: day,
    limit: parsePositiveInt(env.MAX_GLOBAL_DAILY_DELETES, 150),
    nowMs,
  });
  if (!globalDeleteOk) {
    await releaseDailyQuota({
      db: env.MEDIA_DB,
      bucketKey: userDeleteBucketKey,
      nowMs,
    });
    return jsonResponse(
      { error: 'Daily delete limit reached.' },
      429,
      matchedOrigin,
    );
  }

  const destroyed = await destroyCloudinaryAsset({
    cloudName: env.CLOUDINARY_CLOUD_NAME,
    apiKey: env.CLOUDINARY_API_KEY,
    apiSecret: env.CLOUDINARY_API_SECRET,
    publicId,
    nowSeconds,
    fetchImpl: deps.fetchImpl,
  });
  await recordMediaAudit({
    db: env.MEDIA_DB,
    actorUid: user.uid,
    action: 'delete_asset',
    publicId,
    outcome: destroyed.ok ? 'allowed' : 'error',
    detail: destroyed.result,
    nowMs,
  });
  return jsonResponse(
    { ok: destroyed.ok, result: destroyed.result },
    destroyed.ok ? 200 : 502,
    matchedOrigin,
  );
}
