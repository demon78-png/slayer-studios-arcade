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
import { parseAllowedOrigins, validateWorkerConfig } from './config';
import { checkIsAdminDetailed, verifyFirebaseIdToken } from './firebaseAuth';
import { checkActiveMediaReferences } from './firestoreRefs';
import {
  consumeDailyQuota,
  consumeUploadNonce,
  getUploadNonce,
  recordMediaAudit,
  releaseDailyQuota,
  releaseUploadNonceClaim,
  reserveUploadNonce,
  utcDayKey,
} from './rateLimit';
import type { MediaPurpose, MediaWorkerEnv } from './types';

export { parseAllowedOrigins };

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

export const MAX_REQUEST_BODY_BYTES = 4096;

export interface RouterDeps {
  fetchImpl?: typeof fetch;
  getJwk?: (kid: string) => Promise<JsonWebKey | null>;
  nowMs?: () => number;
  jwkTimeoutMs?: number;
  firestoreTimeoutMs?: number;
  cloudinaryMetadataTimeoutMs?: number;
  cloudinaryDestroyTimeoutMs?: number;
  onDiagnostic?: (event: { event: string; operation: string; code: string }) => void;
}

function emitDiagnostic(
  deps: RouterDeps,
  event: string,
  operation: string,
  code: string,
): void {
  const payload = { event, operation, code };
  if (deps.onDiagnostic) {
    deps.onDiagnostic(payload);
    return;
  }
  console.error(JSON.stringify(payload));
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

function isTransientCloudinaryReason(reason: string): boolean {
  return (
    reason === 'timeout' ||
    reason === 'network_error' ||
    reason === 'cloudinary_408' ||
    reason === 'cloudinary_429' ||
    /^cloudinary_5\d\d$/.test(reason)
  );
}

async function runD1Required<T>(
  deps: RouterDeps,
  operation: string,
  fn: () => Promise<T>,
): Promise<{ ok: true; value: T } | { ok: false }> {
  try {
    return { ok: true, value: await fn() };
  } catch {
    emitDiagnostic(deps, 'd1_error', operation, 'database_unavailable');
    return { ok: false };
  }
}

async function runD1BestEffort(
  deps: RouterDeps,
  operation: string,
  fn: () => Promise<unknown>,
): Promise<boolean> {
  try {
    await fn();
    return true;
  } catch {
    emitDiagnostic(deps, 'd1_error', operation, 'best_effort_failed');
    return false;
  }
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

  const isMediaRoute =
    url.pathname === '/media/sign-upload' ||
    url.pathname === '/media/verify-upload' ||
    url.pathname === '/media/delete';

  if (request.method !== 'POST') {
    if (originHeader && !matchedOrigin) {
      return jsonResponse({ error: 'Origin not allowed.' }, 403, null);
    }
    return jsonResponse({ error: 'Method not allowed.' }, 405, matchedOrigin);
  }

  if (!isMediaRoute) {
    if (originHeader && !matchedOrigin) {
      return jsonResponse({ error: 'Origin not allowed.' }, 403, null);
    }
    return jsonResponse({ error: 'Not found.' }, 404, matchedOrigin);
  }

  if (env.UPLOADS_ENABLED !== 'true') {
    if (originHeader && !matchedOrigin && allowedOrigins.size > 0) {
      return jsonResponse({ error: 'Origin not allowed.' }, 403, null);
    }
    return jsonResponse(
      { error: 'Media operations are temporarily disabled.' },
      503,
      matchedOrigin,
    );
  }

  const configResult = validateWorkerConfig(env);
  if (!configResult.ok) {
    emitDiagnostic(deps, 'config_invalid', url.pathname, configResult.reason);
    return jsonResponse({ error: 'Media backend is not configured.' }, 503, matchedOrigin);
  }
  const config = configResult.config;

  if (originHeader && !matchedOrigin) {
    return jsonResponse({ error: 'Origin not allowed.' }, 403, null);
  }

  const nowMs = deps.nowMs ? deps.nowMs() : Date.now();
  const nowSeconds = Math.floor(nowMs / 1000);
  const day = utcDayKey(nowMs);

  const authResult = await verifyFirebaseIdToken({
    authorizationHeader: request.headers.get('Authorization'),
    projectId: config.firebaseProjectId,
    nowSeconds,
    getJwk: deps.getJwk,
    fetchImpl: deps.fetchImpl,
    jwkTimeoutMs: deps.jwkTimeoutMs,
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

  const requireAdminOrError = async (
    purposeLabel: string,
    deniedMessage: string,
  ): Promise<Response | null> => {
    const adminCheck = await checkIsAdminDetailed(
      user,
      config.firebaseProjectId,
      deps.fetchImpl,
      deps.firestoreTimeoutMs,
    );
    if (!adminCheck.ok) {
      emitDiagnostic(deps, 'admin_check_failed', purposeLabel, adminCheck.reason);
      return jsonResponse(
        { error: 'Authorization service is temporarily unavailable.' },
        503,
        matchedOrigin,
      );
    }
    if (!adminCheck.isAdmin) {
      return jsonResponse({ error: deniedMessage }, 403, matchedOrigin);
    }
    return null;
  };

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
      const denied = await requireAdminOrError('sign_admin_media', 'Admin permission required.');
      if (denied) return denied;
    } else if (typedPurpose === 'avatar' && config.avatarUploadPolicy === 'admins_only') {
      const denied = await requireAdminOrError(
        'sign_avatar_pilot',
        'Avatar uploads are currently restricted to administrators during the pilot.',
      );
      if (denied) return denied;
    }

    const userBucketKey = `upload:user:${user.uid}:${day}`;
    const globalBucketKey = `upload:global:${day}`;

    const userQuotaRes = await runD1Required(deps, 'consume_upload_user_quota', () =>
      consumeDailyQuota({
        db: config.mediaDb,
        bucketKey: userBucketKey,
        dayUtc: day,
        limit: config.quotas.maxUserDailyUploads,
        nowMs,
      }),
    );
    if (!userQuotaRes.ok) {
      return jsonResponse(
        { error: 'Media service is temporarily unavailable.' },
        503,
        matchedOrigin,
      );
    }
    if (!userQuotaRes.value) {
      return jsonResponse(
        { error: 'Daily upload limit reached for your account.' },
        429,
        matchedOrigin,
      );
    }

    const globalQuotaRes = await runD1Required(deps, 'consume_upload_global_quota', () =>
      consumeDailyQuota({
        db: config.mediaDb,
        bucketKey: globalBucketKey,
        dayUtc: day,
        limit: config.quotas.maxGlobalDailyUploads,
        nowMs,
      }),
    );
    if (!globalQuotaRes.ok) {
      await runD1BestEffort(deps, 'rollback_upload_user_quota', () =>
        releaseDailyQuota({ db: config.mediaDb, bucketKey: userBucketKey, nowMs }),
      );
      return jsonResponse(
        { error: 'Media service is temporarily unavailable.' },
        503,
        matchedOrigin,
      );
    }
    if (!globalQuotaRes.value) {
      await runD1BestEffort(deps, 'rollback_upload_user_quota', () =>
        releaseDailyQuota({ db: config.mediaDb, bucketKey: userBucketKey, nowMs }),
      );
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
      cloudName: config.cloudinaryCloudName,
      apiKey: config.cloudinaryApiKey,
      apiSecret: config.cloudinaryApiSecret,
      publicId,
      nowSeconds,
    });

    const reserveRes = await runD1Required(deps, 'reserve_upload_nonce', () =>
      reserveUploadNonce({
        db: config.mediaDb,
        publicId,
        ownerUid: user.uid,
        purpose: typedPurpose,
        expiresAt: signed.expiresAt,
        nowMs,
      }),
    );
    if (!reserveRes.ok) {
      await runD1BestEffort(deps, 'rollback_upload_user_quota', () =>
        releaseDailyQuota({ db: config.mediaDb, bucketKey: userBucketKey, nowMs }),
      );
      await runD1BestEffort(deps, 'rollback_upload_global_quota', () =>
        releaseDailyQuota({ db: config.mediaDb, bucketKey: globalBucketKey, nowMs }),
      );
      return jsonResponse(
        { error: 'Media service is temporarily unavailable.' },
        503,
        matchedOrigin,
      );
    }

    const auditRes = await runD1Required(deps, 'audit_sign_upload', () =>
      recordMediaAudit({
        db: config.mediaDb,
        actorUid: user.uid,
        action: 'sign_upload',
        purpose: typedPurpose,
        publicId,
        outcome: 'allowed',
        nowMs,
      }),
    );
    if (!auditRes.ok) {
      await runD1BestEffort(deps, 'rollback_upload_user_quota', () =>
        releaseDailyQuota({ db: config.mediaDb, bucketKey: userBucketKey, nowMs }),
      );
      await runD1BestEffort(deps, 'rollback_upload_global_quota', () =>
        releaseDailyQuota({ db: config.mediaDb, bucketKey: globalBucketKey, nowMs }),
      );
      return jsonResponse(
        { error: 'Media service is temporarily unavailable.' },
        503,
        matchedOrigin,
      );
    }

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

    const nonceRes = await runD1Required(deps, 'get_upload_nonce', () =>
      getUploadNonce({
        db: config.mediaDb,
        publicId,
        ownerUid: user.uid,
      }),
    );
    if (!nonceRes.ok) {
      return jsonResponse(
        { error: 'Media service is temporarily unavailable.' },
        503,
        matchedOrigin,
      );
    }
    const nonceRecord = nonceRes.value;
    if (!nonceRecord || nonceRecord.consumed_at !== null || nonceRecord.expires_at < nowMs) {
      return jsonResponse(
        { error: 'Upload token is invalid, expired, already used, or owned by another user.' },
        409,
        matchedOrigin,
      );
    }

    if (ADMIN_PURPOSES.has(nonceRecord.purpose)) {
      const adminCheck = await checkIsAdminDetailed(
        user,
        config.firebaseProjectId,
        deps.fetchImpl,
        deps.firestoreTimeoutMs,
      );
      if (!adminCheck.ok) {
        emitDiagnostic(deps, 'admin_check_failed', 'verify_admin_media', adminCheck.reason);
        return jsonResponse(
          { error: 'Authorization service is temporarily unavailable.' },
          503,
          matchedOrigin,
        );
      }
      if (!adminCheck.isAdmin) {
        await runD1BestEffort(deps, 'audit_reject_verify_admin', () =>
          recordMediaAudit({
            db: config.mediaDb,
            actorUid: user.uid,
            action: 'reject_upload',
            purpose: nonceRecord.purpose,
            publicId,
            outcome: 'denied',
            detail: 'admin_permission_revoked_before_verify',
            nowMs,
          }),
        );
        return jsonResponse(
          { error: 'Admin permission required to verify this media asset.' },
          403,
          matchedOrigin,
        );
      }
    } else if (
      nonceRecord.purpose === 'avatar' &&
      config.avatarUploadPolicy === 'admins_only'
    ) {
      const adminCheck = await checkIsAdminDetailed(
        user,
        config.firebaseProjectId,
        deps.fetchImpl,
        deps.firestoreTimeoutMs,
      );
      if (!adminCheck.ok) {
        emitDiagnostic(deps, 'admin_check_failed', 'verify_avatar_pilot', adminCheck.reason);
        return jsonResponse(
          { error: 'Authorization service is temporarily unavailable.' },
          503,
          matchedOrigin,
        );
      }
      if (!adminCheck.isAdmin) {
        await runD1BestEffort(deps, 'audit_reject_verify_pilot', () =>
          recordMediaAudit({
            db: config.mediaDb,
            actorUid: user.uid,
            action: 'reject_upload',
            purpose: nonceRecord.purpose,
            publicId,
            outcome: 'denied',
            detail: 'avatar_pilot_admin_only',
            nowMs,
          }),
        );
        return jsonResponse(
          { error: 'Avatar uploads are currently restricted to administrators during the pilot.' },
          403,
          matchedOrigin,
        );
      }
    }

    const consumeRes = await runD1Required(deps, 'consume_upload_nonce', () =>
      consumeUploadNonce({
        db: config.mediaDb,
        publicId,
        ownerUid: user.uid,
        nowMs,
      }),
    );
    if (!consumeRes.ok) {
      return jsonResponse(
        { error: 'Media service is temporarily unavailable.' },
        503,
        matchedOrigin,
      );
    }
    if (!consumeRes.value) {
      return jsonResponse(
        { error: 'Upload token is invalid, expired, already used, or owned by another user.' },
        409,
        matchedOrigin,
      );
    }

    let info: Awaited<ReturnType<typeof fetchCloudinaryAssetInfo>>;
    try {
      info = await fetchCloudinaryAssetInfo({
        cloudName: config.cloudinaryCloudName,
        apiKey: config.cloudinaryApiKey,
        apiSecret: config.cloudinaryApiSecret,
        publicId,
        fetchImpl: deps.fetchImpl,
        timeoutMs: deps.cloudinaryMetadataTimeoutMs,
      });
    } catch {
      info = { ok: false, reason: 'network_error' };
    }
    if (!info.ok) {
      if (isTransientCloudinaryReason(info.reason)) {
        await runD1BestEffort(deps, 'release_upload_nonce', () =>
          releaseUploadNonceClaim({
            db: config.mediaDb,
            publicId,
            ownerUid: user.uid,
            claimedAt: nowMs,
          }),
        );
        await runD1BestEffort(deps, 'audit_verify_transient', () =>
          recordMediaAudit({
            db: config.mediaDb,
            actorUid: user.uid,
            action: 'verify_upload',
            purpose: nonceRecord.purpose,
            publicId,
            outcome: 'error',
            detail: `transient:${info.reason}`,
            nowMs,
          }),
        );
        return jsonResponse(
          { error: 'Temporary media verification error. Please retry.' },
          503,
          matchedOrigin,
        );
      }
      await runD1BestEffort(deps, 'audit_verify_error', () =>
        recordMediaAudit({
          db: config.mediaDb,
          actorUid: user.uid,
          action: 'verify_upload',
          purpose: nonceRecord.purpose,
          publicId,
          outcome: 'error',
          detail: info.reason,
          nowMs,
        }),
      );
      return jsonResponse({ error: 'Could not verify uploaded asset.' }, 422, matchedOrigin);
    }

    const validFormat = (ALLOWED_FORMATS_LIST as readonly string[]).includes(info.format);
    const validSize = info.bytes >= 1 && info.bytes <= MAX_IMAGE_BYTES;
    const validUrl = isExpectedCloudinaryUrl(info.secureUrl, config.cloudinaryCloudName);

    if (!validFormat || !validSize || !validUrl) {
      await destroyCloudinaryAsset({
        cloudName: config.cloudinaryCloudName,
        apiKey: config.cloudinaryApiKey,
        apiSecret: config.cloudinaryApiSecret,
        publicId,
        nowSeconds,
        fetchImpl: deps.fetchImpl,
        timeoutMs: deps.cloudinaryDestroyTimeoutMs,
      });
      await runD1BestEffort(deps, 'audit_reject_upload', () =>
        recordMediaAudit({
          db: config.mediaDb,
          actorUid: user.uid,
          action: 'reject_upload',
          publicId,
          outcome: 'destroyed',
          detail: `format=${info.format},bytes=${info.bytes},urlOk=${validUrl}`,
          nowMs,
        }),
      );
      return jsonResponse(
        { error: 'Uploaded image failed server policy validation and was removed.' },
        422,
        matchedOrigin,
      );
    }

    await runD1BestEffort(deps, 'audit_verify_allowed', () =>
      recordMediaAudit({
        db: config.mediaDb,
        actorUid: user.uid,
        action: 'verify_upload',
        publicId,
        outcome: 'allowed',
        detail: `format=${info.format},bytes=${info.bytes}`,
        nowMs,
      }),
    );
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

  // Preserve legitimate owner cleanup of their own inactive avatar without requiring
  // an extra staffRoles read or restricting cleanup during the admins_only upload pilot.
  // Admins may clean up banner/game assets only (never another user's avatar).
  const isSelfAvatar = isOwnedPublicId(publicId, user.uid, false);
  if (!isSelfAvatar) {
    const adminCheck = await checkIsAdminDetailed(
      user,
      config.firebaseProjectId,
      deps.fetchImpl,
      deps.firestoreTimeoutMs,
    );
    if (!adminCheck.ok) {
      emitDiagnostic(deps, 'admin_check_failed', 'delete_media', adminCheck.reason);
      return jsonResponse(
        { error: 'Authorization service is temporarily unavailable.' },
        503,
        matchedOrigin,
      );
    }
    if (!adminCheck.isAdmin || !isOwnedPublicId(publicId, user.uid, true)) {
      await runD1BestEffort(deps, 'audit_delete_denied', () =>
        recordMediaAudit({
          db: config.mediaDb,
          actorUid: user.uid,
          action: 'delete_asset',
          publicId,
          outcome: 'denied',
          detail: 'ownership_check_failed',
          nowMs,
        }),
      );
      return jsonResponse(
        { error: 'You do not have permission to delete this media asset.' },
        403,
        matchedOrigin,
      );
    }
  }

  // Fail-closed server-side active-reference check before consuming quotas or destroying.
  const refCheck = await checkActiveMediaReferences({
    publicId,
    projectId: config.firebaseProjectId,
    cloudName: config.cloudinaryCloudName,
    user,
    fetchImpl: deps.fetchImpl,
    timeoutMs: deps.firestoreTimeoutMs,
  });
  if (!refCheck.ok) {
    emitDiagnostic(deps, 'active_ref_check_failed', 'delete_media', refCheck.reason);
    return jsonResponse(
      { error: 'Could not verify whether this media asset is currently active.' },
      503,
      matchedOrigin,
    );
  }
  if (refCheck.active) {
    await runD1BestEffort(deps, 'audit_delete_active_denied', () =>
      recordMediaAudit({
        db: config.mediaDb,
        actorUid: user.uid,
        action: 'delete_asset',
        publicId,
        outcome: 'denied',
        detail: `active_reference:${refCheck.matchedSources.join(',')}`,
        nowMs,
      }),
    );
    return jsonResponse(
      { error: 'This media asset is currently active and cannot be deleted.' },
      409,
      matchedOrigin,
    );
  }

  const userDeleteBucketKey = `delete:user:${user.uid}:${day}`;
  const globalDeleteBucketKey = `delete:global:${day}`;

  const userDeleteRes = await runD1Required(deps, 'consume_delete_user_quota', () =>
    consumeDailyQuota({
      db: config.mediaDb,
      bucketKey: userDeleteBucketKey,
      dayUtc: day,
      limit: config.quotas.maxUserDailyDeletes,
      nowMs,
    }),
  );
  if (!userDeleteRes.ok) {
    return jsonResponse(
      { error: 'Media service is temporarily unavailable.' },
      503,
      matchedOrigin,
    );
  }
  if (!userDeleteRes.value) {
    return jsonResponse({ error: 'Daily delete limit reached.' }, 429, matchedOrigin);
  }

  const globalDeleteRes = await runD1Required(deps, 'consume_delete_global_quota', () =>
    consumeDailyQuota({
      db: config.mediaDb,
      bucketKey: globalDeleteBucketKey,
      dayUtc: day,
      limit: config.quotas.maxGlobalDailyDeletes,
      nowMs,
    }),
  );
  if (!globalDeleteRes.ok) {
    await runD1BestEffort(deps, 'rollback_delete_user_quota', () =>
      releaseDailyQuota({ db: config.mediaDb, bucketKey: userDeleteBucketKey, nowMs }),
    );
    return jsonResponse(
      { error: 'Media service is temporarily unavailable.' },
      503,
      matchedOrigin,
    );
  }
  if (!globalDeleteRes.value) {
    await runD1BestEffort(deps, 'rollback_delete_user_quota', () =>
      releaseDailyQuota({ db: config.mediaDb, bucketKey: userDeleteBucketKey, nowMs }),
    );
    return jsonResponse({ error: 'Daily delete limit reached.' }, 429, matchedOrigin);
  }

  const destroyed = await destroyCloudinaryAsset({
    cloudName: config.cloudinaryCloudName,
    apiKey: config.cloudinaryApiKey,
    apiSecret: config.cloudinaryApiSecret,
    publicId,
    nowSeconds,
    fetchImpl: deps.fetchImpl,
    timeoutMs: deps.cloudinaryDestroyTimeoutMs,
  });
  await runD1BestEffort(deps, 'audit_delete_asset', () =>
    recordMediaAudit({
      db: config.mediaDb,
      actorUid: user.uid,
      action: 'delete_asset',
      publicId,
      outcome: destroyed.ok ? 'allowed' : 'error',
      detail: destroyed.result,
      nowMs,
    }),
  );

  if (!destroyed.ok) {
    return jsonResponse(
      {
        ok: false,
        error: 'Could not delete media asset.',
        result: destroyed.result,
      },
      502,
      matchedOrigin,
    );
  }
  return jsonResponse({ ok: true, result: destroyed.result }, 200, matchedOrigin);
}
