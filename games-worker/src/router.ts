import {
  buildGameDeliveryCsp,
  ID_PATTERN,
  isUploadsEnabled,
  parseAllowedOrigins,
  SHA256_HEX_PATTERN,
  validateGamesWorkerConfig,
  type ValidatedGamesWorkerConfig,
} from './config';
import {
  abortPublishOperation,
  acquirePublishLock,
  appendAuditLog,
  confirmPublishOperation,
  confirmUnpublishOperation,
  createBuildSession,
  finalizeBuild,
  getActivePublishedBuildFile,
  getBuild,
  getBuildFile,
  getIdempotencyRecord,
  getPreviewableBuildFile,
  getPublishLock,
  getPublishOperationByIdempotencyKey,
  getPublishState,
  getUploadIdempotencyRecord,
  markBuildFileUploaded,
  markOperationAmbiguous,
  releaseDailyBuildQuota,
  reserveDailyBuildQuota,
  saveUploadIdempotencyRecord,
  utcDayKey,
} from './d1Store';
import { checkIsAdminDetailed, verifyFirebaseIdToken } from './firebaseAuth';
import { commitGamePublishUpdate, readGameDocument } from './firestoreClient';
import { etagMatchesIfNoneMatch, parseHttpByteRange } from './lifecycle';
import { signPreviewToken, verifyPreviewToken } from './previewToken';
import {
  normalizeAndValidateGamePath,
  putImmutableVerifiedObject,
  validateMimeForExtension,
} from './r2Store';
import type {
  AuditEventAction,
  D1DatabaseLike,
  FixedLengthStreamFactory,
  GamesWorkerEnv,
  R2BucketLike,
  UploadManifestFileInput,
  VerifiedFirebaseUser,
} from './types';

export const MAX_JSON_BODY_BYTES = 128 * 1024;
const IDEMPOTENCY_KEY_PATTERN = /^[a-zA-Z0-9._-]{8,128}$/;

export interface GamesRouterDeps {
  fetchImpl?: typeof fetch;
  getJwk?: (kid: string) => Promise<JsonWebKey | null>;
  nowMs?: () => number;
  jwkTimeoutMs?: number;
  firestoreTimeoutMs?: number;
  fixedLengthStreamFactory?: FixedLengthStreamFactory;
  generateId?: () => string;
}

function corsHeaders(allowedOrigin: string | null): Record<string, string> {
  const headers: Record<string, string> = {
    Vary: 'Origin',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  };
  if (allowedOrigin) {
    headers['Access-Control-Allow-Origin'] = allowedOrigin;
    headers['Access-Control-Allow-Methods'] = 'GET, POST, PUT, OPTIONS';
    headers['Access-Control-Allow-Headers'] =
      'Authorization, Content-Type, Idempotency-Key, X-File-Sha256';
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
      ...corsHeaders(allowedOrigin),
    },
  });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function readJsonBody(
  request: Request,
): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; reason: string; status: 400 | 413 }> {
  const clHeader = request.headers.get('content-length');
  if (clHeader !== null) {
    const parsed = Number.parseInt(clHeader, 10);
    if (!Number.isFinite(parsed) || parsed < 0) {
      return { ok: false, reason: 'invalid_content_length', status: 400 };
    }
    if (parsed > MAX_JSON_BODY_BYTES) {
      return { ok: false, reason: 'payload_too_large', status: 413 };
    }
  }
  let text: string;
  try {
    text = await request.text();
  } catch {
    return { ok: false, reason: 'unreadable_body', status: 400 };
  }
  if (new TextEncoder().encode(text).byteLength > MAX_JSON_BODY_BYTES) {
    return { ok: false, reason: 'payload_too_large', status: 413 };
  }
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!isPlainObject(parsed)) {
      return { ok: false, reason: 'invalid_json_object', status: 400 };
    }
    return { ok: true, data: parsed };
  } catch {
    return { ok: false, reason: 'invalid_json', status: 400 };
  }
}

async function requireAdmin(
  request: Request,
  config: ValidatedGamesWorkerConfig,
  deps: GamesRouterDeps,
  allowedOrigin: string | null,
): Promise<{ ok: true; user: VerifiedFirebaseUser } | { ok: false; response: Response }> {
  const nowMs = (deps.nowMs ?? Date.now)();
  const authResult = await verifyFirebaseIdToken({
    authorizationHeader: request.headers.get('authorization'),
    projectId: config.firebaseProjectId,
    nowSeconds: Math.floor(nowMs / 1000),
    getJwk: deps.getJwk,
    fetchImpl: deps.fetchImpl,
    jwkTimeoutMs: deps.jwkTimeoutMs,
  });
  if (!authResult.ok) {
    return {
      ok: false,
      response: jsonResponse({ error: authResult.error }, authResult.status, allowedOrigin),
    };
  }

  const adminResult = await checkIsAdminDetailed(
    authResult.user,
    config.firebaseProjectId,
    deps.fetchImpl,
    deps.firestoreTimeoutMs,
    config.bootstrapOwnerEmail,
    config.firestoreDatabaseId,
  );
  if (!adminResult.ok) {
    return {
      ok: false,
      response: jsonResponse(
        { error: 'Admin authorization check is temporarily unavailable.' },
        503,
        allowedOrigin,
      ),
    };
  }
  if (!adminResult.isAdmin) {
    return {
      ok: false,
      response: jsonResponse({ error: 'Admin authorization required.' }, 403, allowedOrigin),
    };
  }

  return { ok: true, user: authResult.user };
}

function buildDeliveryHeaders(
  contentType: string,
  allowedOrigins: ReadonlySet<string>,
  mode: 'preview' | 'published',
  sizeBytes: number,
): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': contentType,
    'Content-Length': String(sizeBytes),
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': buildGameDeliveryCsp(allowedOrigins),
  };
  if (mode === 'preview') {
    headers['Cache-Control'] = 'no-store, max-age=0';
    headers['X-Robots-Tag'] = 'noindex, nofollow, noarchive';
  } else {
    headers['Cache-Control'] = 'private, max-age=300';
  }
  return headers;
}

function extractIdempotencyKey(request: Request, body: Record<string, unknown>): string | null {
  const headerKey = request.headers.get('idempotency-key')?.trim();
  const bodyKey = typeof body.idempotencyKey === 'string' ? body.idempotencyKey.trim() : '';
  const key = headerKey || bodyKey;
  if (!key || !IDEMPOTENCY_KEY_PATTERN.test(key)) {
    return null;
  }
  return key;
}

function buildLaunchUrl(
  requestUrl: URL,
  canonicalOrigin: string | null,
  gameId: string,
  buildId: string,
  entryPoint: string,
): string {
  const origin = canonicalOrigin ?? requestUrl.origin;
  return `${origin}/g/${encodeURIComponent(gameId)}/${encodeURIComponent(buildId)}/${entryPoint}`;
}

async function sha256HexString(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function tryAppendAuditLog(options: {
  db: D1DatabaseLike;
  makeId: () => string;
  gameId?: string | null;
  buildId?: string | null;
  actorUid?: string | null;
  action: AuditEventAction;
  detail?: Record<string, unknown> | null;
  nowIso: string;
}): Promise<void> {
  try {
    await appendAuditLog({
      db: options.db,
      auditId: `aud_${options.makeId()}`,
      gameId: options.gameId,
      buildId: options.buildId,
      actorUid: options.actorUid,
      action: options.action,
      detail: options.detail,
      nowIso: options.nowIso,
    });
  } catch {
    // Non-fatal so audit persistence never blocks or reverts an already-committed operation
    // (or breaks environments running only migration 0001).
  }
}

async function servePrivateR2Asset(options: {
  request: Request;
  bucket: R2BucketLike;
  objectKey: string;
  contentType: string;
  totalSizeBytes: number;
  knownEtag: string | null;
  allowedOrigins: ReadonlySet<string>;
  mode: 'preview' | 'published';
}): Promise<Response | null> {
  const {
    request,
    bucket,
    objectKey,
    contentType,
    totalSizeBytes,
    knownEtag,
    allowedOrigins,
    mode,
  } = options;

  // For published assets, support conditional ETag revalidation before opening R2 body.
  if (mode === 'published' && knownEtag && etagMatchesIfNoneMatch(request.headers.get('if-none-match'), knownEtag)) {
    const baseHeaders = buildDeliveryHeaders(contentType, allowedOrigins, mode, 0);
    delete baseHeaders['Content-Length'];
    baseHeaders.ETag = knownEtag;
    baseHeaders['Accept-Ranges'] = 'bytes';
    return new Response(null, { status: 304, headers: baseHeaders });
  }

  const rangeRes = parseHttpByteRange(request.headers.get('range'), totalSizeBytes);
  if (!rangeRes.ok) {
    const headers = buildDeliveryHeaders('application/json; charset=utf-8', allowedOrigins, mode, 0);
    delete headers['Content-Length'];
    headers['Content-Range'] = `bytes */${totalSizeBytes}`;
    return new Response(
      JSON.stringify({ error: 'Requested byte range is not satisfiable.', code: rangeRes.reason }),
      { status: 416, headers },
    );
  }

  const object =
    rangeRes.kind === 'range'
      ? await bucket.get(objectKey, {
          range: { offset: rangeRes.range.start, length: rangeRes.range.length },
        })
      : await bucket.get(objectKey);

  if (!object) {
    return null;
  }

  const resolvedEtag = object.etag || knownEtag;
  const responseLength = rangeRes.kind === 'range' ? rangeRes.range.length : object.size;
  const headers = buildDeliveryHeaders(contentType, allowedOrigins, mode, responseLength);
  headers['Accept-Ranges'] = 'bytes';
  if (resolvedEtag && mode === 'published') {
    headers.ETag = resolvedEtag;
  }

  if (rangeRes.kind === 'range') {
    headers['Content-Range'] = `bytes ${rangeRes.range.start}-${rangeRes.range.end}/${totalSizeBytes}`;
    return new Response(object.body, { status: 206, headers });
  }

  return new Response(object.body, { status: 200, headers });
}

export async function handleGamesWorkerRequest(
  request: Request,
  env: GamesWorkerEnv,
  deps: GamesRouterDeps = {},
): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();
  const originHeader = request.headers.get('origin');
  const parsedOrigins = parseAllowedOrigins(env.ALLOWED_ORIGINS ?? '');
  const allowedOrigin = originHeader && parsedOrigins.has(originHeader) ? originHeader : null;
  const makeRequestId = deps.generateId ?? (() => crypto.randomUUID().replace(/-/g, ''));

  try {
    return await routeGamesWorkerRequest(request, env, deps, url, path, method, originHeader, allowedOrigin);
  } catch {
    const requestId = `req_${makeRequestId()}`;
    const response = jsonResponse(
      { error: 'Internal Games Worker error.', requestId },
      500,
      allowedOrigin,
    );
    response.headers.set('X-Request-Id', requestId);
    return response;
  }
}

async function routeGamesWorkerRequest(
  request: Request,
  env: GamesWorkerEnv,
  deps: GamesRouterDeps,
  url: URL,
  path: string,
  method: string,
  originHeader: string | null,
  allowedOrigin: string | null,
): Promise<Response> {

  // Health check exposes zero secrets, identifiers, or internal configuration.
  if (method === 'GET' && path === '/health') {
    return jsonResponse(
      { ok: true, service: 'slayer-arcade-games-worker' },
      200,
      allowedOrigin,
    );
  }

  if (method === 'OPTIONS') {
    if (!allowedOrigin) {
      return jsonResponse({ error: 'Origin not allowed.' }, 403, null);
    }
    return new Response(null, { status: 204, headers: corsHeaders(allowedOrigin) });
  }

  // Enforce strict fail-closed kill switch on ALL upload, publish, preview, and delivery routes.
  if (!isUploadsEnabled(env)) {
    return jsonResponse(
      { error: 'Game uploads and private delivery are currently disabled.' },
      503,
      allowedOrigin,
    );
  }

  const configResult = validateGamesWorkerConfig(env);
  if (!configResult.ok) {
    return jsonResponse(
      { error: 'Games Worker configuration is incomplete or invalid.', code: configResult.reason },
      503,
      allowedOrigin,
    );
  }
  const config = configResult.config;

  // For browser requests carrying an Origin header on API routes, reject disallowed origins explicitly.
  if (path.startsWith('/api/') && originHeader && !config.allowedOrigins.has(originHeader)) {
    return jsonResponse({ error: 'Origin not allowed.' }, 403, null);
  }

  const nowMs = (deps.nowMs ?? Date.now)();
  const nowIso = new Date(nowMs).toISOString();
  const nowSeconds = Math.floor(nowMs / 1000);
  const makeId = deps.generateId ?? (() => crypto.randomUUID().replace(/-/g, ''));

  // ---------------------------------------------------------------------------
  // Private Preview Delivery: GET /preview/:token/*
  // ---------------------------------------------------------------------------
  const previewMatch = path.match(/^\/preview\/([^/]+)\/(.+)$/);
  if (method === 'GET' && previewMatch) {
    const token = previewMatch[1] ?? '';
    const rawRelPath = previewMatch[2] ?? '';

    const verified = await verifyPreviewToken({
      token,
      secret: config.previewTokenSecret,
      nowSeconds,
    });
    if (!verified.ok) {
      return jsonResponse(
        { error: 'Invalid or expired preview token.', code: verified.reason },
        verified.reason === 'expired' ? 403 : 401,
        allowedOrigin,
      );
    }

    const pathCheck = normalizeAndValidateGamePath(rawRelPath);
    if (!pathCheck.ok) {
      return jsonResponse({ error: 'Invalid asset path.', code: pathCheck.reason }, 400, allowedOrigin);
    }

    const fileRow = await getPreviewableBuildFile(
      config.gamesDb,
      verified.payload.gameId,
      verified.payload.buildId,
      pathCheck.path,
    );
    if (!fileRow) {
      return jsonResponse({ error: 'Preview asset not found.' }, 404, allowedOrigin);
    }

    const served = await servePrivateR2Asset({
      request,
      bucket: config.gamesBucket,
      objectKey: fileRow.object_key,
      contentType: fileRow.content_type,
      totalSizeBytes: fileRow.size_bytes,
      knownEtag: fileRow.etag,
      allowedOrigins: config.allowedOrigins,
      mode: 'preview',
    });
    if (!served) {
      return jsonResponse({ error: 'Preview asset object missing.' }, 404, allowedOrigin);
    }
    return served;
  }

  // ---------------------------------------------------------------------------
  // Worker-Controlled Published Delivery: GET /g/:gameId/:buildId/*
  // ---------------------------------------------------------------------------
  const deliveryMatch = path.match(/^\/g\/([^/]+)\/([^/]+)\/(.+)$/);
  if (method === 'GET' && deliveryMatch) {
    const gameId = deliveryMatch[1] ?? '';
    const buildId = deliveryMatch[2] ?? '';
    const rawRelPath = deliveryMatch[3] ?? '';

    if (!ID_PATTERN.test(gameId) || !ID_PATTERN.test(buildId)) {
      return jsonResponse({ error: 'Invalid game or build identifier.' }, 400, allowedOrigin);
    }

    const pathCheck = normalizeAndValidateGamePath(rawRelPath);
    if (!pathCheck.ok) {
      return jsonResponse({ error: 'Invalid asset path.', code: pathCheck.reason }, 400, allowedOrigin);
    }

    const fileRow = await getActivePublishedBuildFile(
      config.gamesDb,
      gameId,
      buildId,
      pathCheck.path,
    );
    if (!fileRow) {
      return jsonResponse(
        { error: 'Asset is not available for the active published build.' },
        404,
        allowedOrigin,
      );
    }

    const served = await servePrivateR2Asset({
      request,
      bucket: config.gamesBucket,
      objectKey: fileRow.object_key,
      contentType: fileRow.content_type,
      totalSizeBytes: fileRow.size_bytes,
      knownEtag: fileRow.etag,
      allowedOrigins: config.allowedOrigins,
      mode: 'published',
    });
    if (!served) {
      return jsonResponse({ error: 'Asset object not found.' }, 404, allowedOrigin);
    }
    return served;
  }

  // ---------------------------------------------------------------------------
  // Admin Route: POST /api/games/:gameId/uploads (Session Init)
  // ---------------------------------------------------------------------------
  const initUploadMatch = path.match(/^\/api\/games\/([^/]+)\/uploads$/);
  if (method === 'POST' && initUploadMatch) {
    const gameId = initUploadMatch[1] ?? '';
    if (!ID_PATTERN.test(gameId)) {
      return jsonResponse({ error: 'Invalid gameId.' }, 400, allowedOrigin);
    }
    const admin = await requireAdmin(request, config, deps, allowedOrigin);
    if (!admin.ok) {
      return admin.response;
    }

    const bodyRes = await readJsonBody(request);
    if (!bodyRes.ok) {
      return jsonResponse({ error: bodyRes.reason }, bodyRes.status, allowedOrigin);
    }
    const body = bodyRes.data;

    const rawEntryPoint = typeof body.entryPoint === 'string' ? body.entryPoint : '';
    const entryCheck = normalizeAndValidateGamePath(rawEntryPoint);
    if (!entryCheck.ok || (entryCheck.extension !== '.html' && entryCheck.extension !== '.htm')) {
      return jsonResponse(
        { error: 'Entry point must be a valid relative .html or .htm path.' },
        400,
        allowedOrigin,
      );
    }

    if (typeof body.compressedZipBytes === 'number') {
      if (
        !Number.isSafeInteger(body.compressedZipBytes) ||
        body.compressedZipBytes < 1 ||
        body.compressedZipBytes > config.limits.maxZipBytes
      ) {
        return jsonResponse(
          { error: 'Archive exceeds provisional ZIP size limit.' },
          413,
          allowedOrigin,
        );
      }
    }

    const rawFiles = body.files;
    if (!Array.isArray(rawFiles) || rawFiles.length === 0) {
      return jsonResponse({ error: 'Manifest must include at least one file.' }, 400, allowedOrigin);
    }
    if (rawFiles.length > config.limits.maxFileCount) {
      return jsonResponse(
        { error: 'Manifest exceeds provisional file-count limit.' },
        413,
        allowedOrigin,
      );
    }

    const seenPaths = new Set<string>();
    const validatedFiles: UploadManifestFileInput[] = [];
    let totalBytes = 0;

    for (const item of rawFiles) {
      if (!isPlainObject(item)) {
        return jsonResponse({ error: 'Invalid manifest file entry.' }, 400, allowedOrigin);
      }
      const rawPath = typeof item.path === 'string' ? item.path : '';
      const rawMime = typeof item.contentType === 'string' ? item.contentType : '';
      const sizeBytes = item.sizeBytes;
      const sha256Hex = typeof item.sha256Hex === 'string' ? item.sha256Hex.toLowerCase() : '';

      const pCheck = normalizeAndValidateGamePath(rawPath);
      if (!pCheck.ok) {
        return jsonResponse(
          { error: 'Manifest contains invalid file path.', code: pCheck.reason },
          400,
          allowedOrigin,
        );
      }

      const lowerPath = pCheck.path.toLowerCase();
      if (seenPaths.has(lowerPath)) {
        return jsonResponse({ error: 'Manifest contains duplicate file path.' }, 400, allowedOrigin);
      }
      seenPaths.add(lowerPath);

      const mCheck = validateMimeForExtension(pCheck.extension, rawMime);
      if (!mCheck.ok) {
        return jsonResponse(
          { error: 'Manifest contains disallowed MIME type.', code: mCheck.reason },
          400,
          allowedOrigin,
        );
      }

      if (
        typeof sizeBytes !== 'number' ||
        !Number.isSafeInteger(sizeBytes) ||
        sizeBytes < 1 ||
        sizeBytes > config.limits.maxFileBytes
      ) {
        return jsonResponse(
          { error: 'Manifest file exceeds provisional single-file byte limit.' },
          413,
          allowedOrigin,
        );
      }

      if (!SHA256_HEX_PATTERN.test(sha256Hex)) {
        return jsonResponse(
          { error: 'Manifest file requires a valid 64-character hex SHA-256 digest.' },
          400,
          allowedOrigin,
        );
      }

      totalBytes += sizeBytes;
      if (totalBytes > config.limits.maxExtractedBytes) {
        return jsonResponse(
          { error: 'Build exceeds provisional extracted size limit.' },
          413,
          allowedOrigin,
        );
      }

      validatedFiles.push({
        path: pCheck.path,
        contentType: mCheck.contentType,
        sizeBytes,
        sha256Hex,
      });
    }

    if (!seenPaths.has(entryCheck.path.toLowerCase())) {
      return jsonResponse(
        { error: 'Declared entryPoint is not present in manifest files.' },
        400,
        allowedOrigin,
      );
    }

    if (typeof body.compressedZipBytes === 'number' && body.compressedZipBytes > 0) {
      if (totalBytes / body.compressedZipBytes > config.limits.maxCompressionRatio) {
        return jsonResponse(
          { error: 'Archive exceeds provisional compression-ratio limit.' },
          422,
          allowedOrigin,
        );
      }
    }

    const rawIdempKey =
      request.headers.get('idempotency-key')?.trim() ||
      (typeof body.idempotencyKey === 'string' ? body.idempotencyKey.trim() : '');
    let uploadIdempotencyKey: string | null = null;
    let uploadRequestHash: string | null = null;
    if (rawIdempKey) {
      if (!IDEMPOTENCY_KEY_PATTERN.test(rawIdempKey)) {
        return jsonResponse({ error: 'Invalid Idempotency-Key format.' }, 400, allowedOrigin);
      }
      uploadIdempotencyKey = rawIdempKey;
      uploadRequestHash = await sha256HexString(
        JSON.stringify({
          gameId,
          entryPoint: entryCheck.path,
          compressedZipBytes: typeof body.compressedZipBytes === 'number' ? body.compressedZipBytes : null,
          files: validatedFiles,
        }),
      );
      const existingUpload = await getUploadIdempotencyRecord(config.gamesDb, uploadIdempotencyKey);
      if (existingUpload) {
        if (
          existingUpload.game_id !== gameId ||
          existingUpload.actor_uid !== admin.user.uid ||
          existingUpload.request_hash !== uploadRequestHash
        ) {
          return jsonResponse(
            { error: 'Idempotency key reused for a different upload session request.' },
            409,
            allowedOrigin,
          );
        }
        await tryAppendAuditLog({
          db: config.gamesDb,
          makeId,
          gameId,
          buildId: existingUpload.build_id,
          actorUid: admin.user.uid,
          action: 'upload_init_replay',
          detail: { idempotencyKey: uploadIdempotencyKey },
          nowIso,
        });
        return jsonResponse(
          JSON.parse(existingUpload.response_json) as Record<string, unknown>,
          existingUpload.response_status,
          allowedOrigin,
        );
      }
    }

    const quotaDate = utcDayKey(nowMs);
    const quotaRes = await reserveDailyBuildQuota({
      db: config.gamesDb,
      quotaDate,
      userId: admin.user.uid,
      byteSize: totalBytes,
      maxDailyBuilds: config.limits.maxDailyBuilds,
      maxDailyBytes: config.limits.maxDailyBytes,
      nowIso,
    });
    if (!quotaRes.ok) {
      return jsonResponse({ error: 'Daily build upload quota exceeded.' }, 429, allowedOrigin);
    }

    const buildId = `bld_${makeId()}`;
    const storagePrefix = `games/${gameId}/${buildId}/`;
    const expiresAtIso = new Date(nowMs + config.limits.uploadExpirySeconds * 1000).toISOString();

    try {
      await createBuildSession({
        db: config.gamesDb,
        gameId,
        buildId,
        storagePrefix,
        entryPoint: entryCheck.path,
        files: validatedFiles,
        createdBy: admin.user.uid,
        nowIso,
        expiresAtIso,
      });
    } catch (err) {
      try {
        await releaseDailyBuildQuota({
          db: config.gamesDb,
          quotaDate,
          userId: admin.user.uid,
          byteSize: totalBytes,
          nowIso,
        });
        await tryAppendAuditLog({
          db: config.gamesDb,
          makeId,
          gameId,
          buildId,
          actorUid: admin.user.uid,
          action: 'upload_quota_refund',
          detail: { byteSize: totalBytes, reason: 'create_build_session_failed' },
          nowIso,
        });
      } catch {
        // Preserve original failure so caller receives 500 via outer boundary.
      }
      throw err;
    }

    const responsePayload = {
      gameId,
      buildId,
      storagePrefix,
      entryPoint: entryCheck.path,
      fileCount: validatedFiles.length,
      totalBytes,
      expiresAt: expiresAtIso,
    };

    if (uploadIdempotencyKey && uploadRequestHash) {
      try {
        await saveUploadIdempotencyRecord({
          db: config.gamesDb,
          idempotencyKey: uploadIdempotencyKey,
          gameId,
          actorUid: admin.user.uid,
          buildId,
          requestHash: uploadRequestHash,
          responseStatus: 201,
          responseJson: JSON.stringify(responsePayload),
          nowIso,
        });
      } catch {
        // Non-fatal: session is already created; avoid forcing duplicate creation.
      }
    }

    await tryAppendAuditLog({
      db: config.gamesDb,
      makeId,
      gameId,
      buildId,
      actorUid: admin.user.uid,
      action: 'upload_init',
      detail: { fileCount: validatedFiles.length, totalBytes },
      nowIso,
    });

    return jsonResponse(responsePayload, 201, allowedOrigin);
  }

  // ---------------------------------------------------------------------------
  // Admin Route: PUT /api/games/:gameId/uploads/:buildId/files/* (Per-File Upload)
  // ---------------------------------------------------------------------------
  const fileUploadMatch = path.match(/^\/api\/games\/([^/]+)\/uploads\/([^/]+)\/files\/(.+)$/);
  if (method === 'PUT' && fileUploadMatch) {
    const gameId = fileUploadMatch[1] ?? '';
    const buildId = fileUploadMatch[2] ?? '';
    const rawRelPath = fileUploadMatch[3] ?? '';

    if (!ID_PATTERN.test(gameId) || !ID_PATTERN.test(buildId)) {
      return jsonResponse({ error: 'Invalid gameId or buildId.' }, 400, allowedOrigin);
    }
    const admin = await requireAdmin(request, config, deps, allowedOrigin);
    if (!admin.ok) {
      return admin.response;
    }

    const pathCheck = normalizeAndValidateGamePath(rawRelPath);
    if (!pathCheck.ok) {
      return jsonResponse({ error: 'Invalid file path.', code: pathCheck.reason }, 400, allowedOrigin);
    }

    const build = await getBuild(config.gamesDb, gameId, buildId);
    if (!build || build.status !== 'uploading') {
      return jsonResponse({ error: 'Upload session is not active.' }, 404, allowedOrigin);
    }
    if (build.expires_at < nowIso) {
      return jsonResponse({ error: 'Upload session has expired.' }, 410, allowedOrigin);
    }

    const fileRow = await getBuildFile(config.gamesDb, buildId, pathCheck.path);
    if (!fileRow) {
      return jsonResponse({ error: 'File is not registered in build manifest.' }, 404, allowedOrigin);
    }
    if (fileRow.uploaded_at !== null) {
      return jsonResponse({ error: 'File has already been uploaded.' }, 409, allowedOrigin);
    }

    const declaredLenHeader = request.headers.get('content-length');
    if (declaredLenHeader !== null) {
      if (!/^\d+$/.test(declaredLenHeader.trim())) {
        return jsonResponse({ error: 'Invalid Content-Length header.' }, 400, allowedOrigin);
      }
      const declaredLen = Number.parseInt(declaredLenHeader.trim(), 10);
      if (declaredLen !== fileRow.size_bytes) {
        return jsonResponse({ error: 'Content-Length does not match manifest sizeBytes.' }, 400, allowedOrigin);
      }
    }

    const shaHeader = request.headers.get('x-file-sha256')?.trim().toLowerCase();
    if (shaHeader !== undefined && shaHeader !== fileRow.sha256_hex) {
      return jsonResponse({ error: 'X-File-Sha256 does not match manifest checksum.' }, 400, allowedOrigin);
    }

    const contentTypeHeader = request.headers.get('content-type') ?? '';
    const mimeCheck = validateMimeForExtension(pathCheck.extension, contentTypeHeader);
    if (!mimeCheck.ok || mimeCheck.contentType !== fileRow.content_type) {
      return jsonResponse({ error: 'Content-Type does not match manifest MIME type.' }, 400, allowedOrigin);
    }

    if (!request.body) {
      return jsonResponse({ error: 'Missing upload body stream.' }, 400, allowedOrigin);
    }

    const putRes = await putImmutableVerifiedObject({
      bucket: config.gamesBucket,
      objectKey: fileRow.object_key,
      body: request.body,
      expectedSizeBytes: fileRow.size_bytes,
      expectedSha256Hex: fileRow.sha256_hex,
      contentType: fileRow.content_type,
      extension: pathCheck.extension,
      fixedLengthStreamFactory: deps.fixedLengthStreamFactory,
    });

    if (!putRes.ok) {
      return jsonResponse(
        { error: 'File upload integrity check failed.', code: putRes.reason },
        putRes.status,
        allowedOrigin,
      );
    }

    const markRes = await markBuildFileUploaded({
      db: config.gamesDb,
      buildId,
      normalizedPath: pathCheck.path,
      sizeBytes: fileRow.size_bytes,
      etag: putRes.object.etag,
      nowIso,
      enforceActiveSession: true,
    });
    if (!markRes.ok) {
      await tryAppendAuditLog({
        db: config.gamesDb,
        makeId,
        gameId,
        buildId,
        actorUid: admin.user.uid,
        action: 'upload_orphan_detected',
        detail: { path: pathCheck.path, reason: markRes.reason },
        nowIso,
      });
      return jsonResponse({ error: 'File upload state could not be finalized.' }, 409, allowedOrigin);
    }

    return jsonResponse(
      {
        gameId,
        buildId,
        path: pathCheck.path,
        sizeBytes: fileRow.size_bytes,
        etag: putRes.object.etag,
        uploadedAt: nowIso,
      },
      200,
      allowedOrigin,
    );
  }

  // ---------------------------------------------------------------------------
  // Admin Route: POST /api/games/:gameId/uploads/:buildId/finalize
  // ---------------------------------------------------------------------------
  const finalizeMatch = path.match(/^\/api\/games\/([^/]+)\/uploads\/([^/]+)\/finalize$/);
  if (method === 'POST' && finalizeMatch) {
    const gameId = finalizeMatch[1] ?? '';
    const buildId = finalizeMatch[2] ?? '';
    if (!ID_PATTERN.test(gameId) || !ID_PATTERN.test(buildId)) {
      return jsonResponse({ error: 'Invalid gameId or buildId.' }, 400, allowedOrigin);
    }
    const admin = await requireAdmin(request, config, deps, allowedOrigin);
    if (!admin.ok) {
      return admin.response;
    }

    const res = await finalizeBuild({ db: config.gamesDb, gameId, buildId, nowIso });
    if (!res.ok) {
      return jsonResponse(
        { error: 'Build cannot be finalized.', code: res.reason },
        res.reason === 'incomplete_upload' ? 409 : 400,
        allowedOrigin,
      );
    }

    await tryAppendAuditLog({
      db: config.gamesDb,
      makeId,
      gameId,
      buildId,
      actorUid: admin.user.uid,
      action: 'build_finalized',
      nowIso,
    });

    return jsonResponse({ gameId, buildId, status: 'ready', finalizedAt: nowIso }, 200, allowedOrigin);
  }

  // ---------------------------------------------------------------------------
  // Admin Route: POST /api/games/:gameId/builds/:buildId/preview-token
  // ---------------------------------------------------------------------------
  const previewTokenMatch = path.match(/^\/api\/games\/([^/]+)\/builds\/([^/]+)\/preview-token$/);
  if (method === 'POST' && previewTokenMatch) {
    const gameId = previewTokenMatch[1] ?? '';
    const buildId = previewTokenMatch[2] ?? '';
    if (!ID_PATTERN.test(gameId) || !ID_PATTERN.test(buildId)) {
      return jsonResponse({ error: 'Invalid gameId or buildId.' }, 400, allowedOrigin);
    }
    const admin = await requireAdmin(request, config, deps, allowedOrigin);
    if (!admin.ok) {
      return admin.response;
    }

    const build = await getBuild(config.gamesDb, gameId, buildId);
    if (!build || build.status === 'uploading' || build.status === 'failed') {
      return jsonResponse({ error: 'Build is not ready for preview.' }, 404, allowedOrigin);
    }

    const signed = await signPreviewToken({
      secret: config.previewTokenSecret,
      gameId,
      buildId,
      ttlSeconds: config.limits.previewTokenTtlSeconds,
      nowSeconds,
    });

    await tryAppendAuditLog({
      db: config.gamesDb,
      makeId,
      gameId,
      buildId,
      actorUid: admin.user.uid,
      action: 'preview_token_minted',
      // Store jti only — NEVER persist the raw signed preview token.
      detail: { jti: signed.jti, expiresAt: signed.expiresAt },
      nowIso,
    });

    return jsonResponse(
      {
        gameId,
        buildId,
        token: signed.token,
        previewUrl: `${url.origin}/preview/${signed.token}/${build.entry_point}`,
        expiresAt: new Date(signed.expiresAt * 1000).toISOString(),
      },
      200,
      allowedOrigin,
    );
  }

  // ---------------------------------------------------------------------------
  // Admin Route: POST /api/games/:gameId/publish | /rollback
  // ---------------------------------------------------------------------------
  const publishMatch = path.match(/^\/api\/games\/([^/]+)\/(publish|rollback)$/);
  if (method === 'POST' && publishMatch) {
    const gameId = publishMatch[1] ?? '';
    const opType = publishMatch[2] as 'publish' | 'rollback';
    if (!ID_PATTERN.test(gameId)) {
      return jsonResponse({ error: 'Invalid gameId.' }, 400, allowedOrigin);
    }
    const admin = await requireAdmin(request, config, deps, allowedOrigin);
    if (!admin.ok) {
      return admin.response;
    }

    const bodyRes = await readJsonBody(request);
    if (!bodyRes.ok) {
      return jsonResponse({ error: bodyRes.reason }, bodyRes.status, allowedOrigin);
    }
    const body = bodyRes.data;
    const idempotencyKey = extractIdempotencyKey(request, body);
    if (!idempotencyKey) {
      return jsonResponse(
        { error: 'Valid Idempotency-Key header or idempotencyKey field is required.' },
        400,
        allowedOrigin,
      );
    }

    const targetBuildId = typeof body.buildId === 'string' ? body.buildId.trim() : '';
    if (!ID_PATTERN.test(targetBuildId)) {
      return jsonResponse({ error: 'Invalid buildId.' }, 400, allowedOrigin);
    }

    const existingIdemp = await getIdempotencyRecord(config.gamesDb, idempotencyKey);
    if (existingIdemp) {
      if (existingIdemp.game_id !== gameId || existingIdemp.operation_type !== opType) {
        return jsonResponse({ error: 'Idempotency key reused for different operation.' }, 409, allowedOrigin);
      }
      const existingOp = await getPublishOperationByIdempotencyKey(config.gamesDb, idempotencyKey);
      if (existingOp && existingOp.build_id !== targetBuildId) {
        return jsonResponse(
          { error: 'Idempotency key reused for a different target buildId.' },
          409,
          allowedOrigin,
        );
      }
      if (existingIdemp.status === 'completed' && existingIdemp.response_json) {
        return jsonResponse(
          JSON.parse(existingIdemp.response_json) as Record<string, unknown>,
          existingIdemp.response_status ?? 200,
          allowedOrigin,
        );
      }
      return jsonResponse(
        { error: 'Operation with this idempotency key is still pending or failed; run reconcile if expired.' },
        409,
        allowedOrigin,
      );
    }

    const build = await getBuild(config.gamesDb, gameId, targetBuildId);
    if (!build) {
      return jsonResponse({ error: 'Build not found.' }, 404, allowedOrigin);
    }
    const allowedBuildStates =
      opType === 'publish'
        ? new Set(['ready', 'archived', 'unpublished'])
        : new Set(['archived', 'ready', 'unpublished', 'published']);
    if (!allowedBuildStates.has(build.status)) {
      return jsonResponse(
        { error: `Build in status '${build.status}' cannot be used for ${opType}.` },
        409,
        allowedOrigin,
      );
    }

    const lockExpiresAtIso = new Date(nowMs + config.limits.lockTtlSeconds * 1000).toISOString();
    const lockRes = await acquirePublishLock({
      db: config.gamesDb,
      gameId,
      idempotencyKey,
      operationType: opType,
      targetBuildId,
      actorUid: admin.user.uid,
      nowIso,
      lockExpiresAtIso,
    });
    if (!lockRes.ok) {
      const errorMessage =
        lockRes.reason === 'expired_lock_requires_reconciliation'
          ? 'An expired publication lock exists and must be reconciled before starting a new operation.'
          : lockRes.reason === 'idempotency_conflict'
            ? 'Idempotency key has already been used for another operation.'
            : 'Another publication operation is currently in progress.';
      return jsonResponse(
        {
          error: errorMessage,
          code: lockRes.reason,
        },
        409,
        allowedOrigin,
      );
    }

    const docRead = await readGameDocument({
      projectId: config.firebaseProjectId,
      databaseId: config.firestoreDatabaseId,
      gameId,
      callerIdToken: admin.user.token,
      fetchImpl: deps.fetchImpl,
      timeoutMs: deps.firestoreTimeoutMs,
    });
    if (!docRead.ok || !docRead.exists) {
      const abortOutcome = !docRead.ok && docRead.reason === 'forbidden' ? 'aborted_denied' : 'aborted_not_committed';
      const errStatus = !docRead.ok && docRead.reason === 'forbidden' ? 403 : docRead.ok ? 404 : 503;
      const errPayload = { error: !docRead.ok ? 'Unable to read authoritative game state.' : 'Game document not found.' };
      await abortPublishOperation({
        db: config.gamesDb,
        gameId,
        fencingToken: lockRes.fencingToken,
        idempotencyKey,
        outcome: abortOutcome,
        reason: docRead.ok ? 'game_not_found' : docRead.reason,
        responseStatus: errStatus,
        responseJson: JSON.stringify(errPayload),
        nowIso,
      });
      return jsonResponse(errPayload, errStatus, allowedOrigin);
    }

    // OPTION A LIMITATION (local pilot architecture only):
    // This commit authenticates with the verified caller's Firebase Bearer token.
    // Direct publication-field writes to Firestore by authorized admins cannot be
    // completely prevented under Option A, and Firestore fencing rules do NOT solve
    // this limitation. Full enforcement requires Option B (server-side credentials).
    const launchUrl = buildLaunchUrl(
      url,
      config.canonicalDeliveryOrigin,
      gameId,
      targetBuildId,
      build.entry_point,
    );
    const commitRes = await commitGamePublishUpdate({
      projectId: config.firebaseProjectId,
      databaseId: config.firestoreDatabaseId,
      gameId,
      callerIdToken: admin.user.token,
      expectedUpdateTime: docRead.doc.updateTime,
      payload: {
        status: 'published',
        activeBuildId: targetBuildId,
        launchUrl,
        buildSizeBytes: build.uploaded_total_bytes,
        buildFileCount: build.uploaded_file_count,
        publishedAt: 'REQUEST_TIME',
        publishOperationId: idempotencyKey,
        publishFencingToken: lockRes.fencingToken,
        updatedAt: nowIso,
      },
      fetchImpl: deps.fetchImpl,
      timeoutMs: deps.firestoreTimeoutMs,
    });

    if (!commitRes.ok) {
      if (commitRes.outcome === 'ambiguous_timeout') {
        await markOperationAmbiguous({
          db: config.gamesDb,
          gameId,
          fencingToken: lockRes.fencingToken,
          idempotencyKey,
          pauseDelivery: false,
          reason: commitRes.reason,
          nowIso,
        });
        return jsonResponse(
          {
            error: 'Firestore commit outcome is ambiguous; lock retained. Run reconcile to determine final state.',
            code: 'ambiguous_timeout',
            fencingToken: lockRes.fencingToken,
            idempotencyKey,
          },
          504,
          allowedOrigin,
        );
      }

      const abortOutcome =
        commitRes.outcome === 'permission_denied'
          ? 'aborted_denied'
          : commitRes.outcome === 'precondition_failed'
            ? 'aborted_precondition'
            : 'aborted_not_committed';
      const errStatus =
        commitRes.outcome === 'permission_denied'
          ? 403
          : commitRes.outcome === 'precondition_failed'
            ? 409
            : commitRes.status;
      const errPayload = { error: 'Firestore publication update rejected.', code: commitRes.reason };

      await abortPublishOperation({
        db: config.gamesDb,
        gameId,
        fencingToken: lockRes.fencingToken,
        idempotencyKey,
        outcome: abortOutcome,
        reason: commitRes.reason,
        responseStatus: errStatus,
        responseJson: JSON.stringify(errPayload),
        nowIso,
      });
      return jsonResponse(errPayload, errStatus, allowedOrigin);
    }

    const responsePayload = {
      gameId,
      buildId: targetBuildId,
      operation: opType,
      status: 'published',
      launchUrl,
      fencingToken: lockRes.fencingToken,
      idempotencyKey,
      publishedAt: commitRes.updateTime ?? nowIso,
    };

    const confirmRes = await confirmPublishOperation({
      db: config.gamesDb,
      gameId,
      fencingToken: lockRes.fencingToken,
      idempotencyKey,
      targetBuildId,
      previousBuildId: lockRes.lock.previous_build_id,
      firestoreUpdateTime: commitRes.updateTime,
      outcome: 'committed',
      responseStatus: 200,
      responseJson: JSON.stringify(responsePayload),
      nowIso,
    });

    if (!confirmRes.ok) {
      await tryAppendAuditLog({
        db: config.gamesDb,
        makeId,
        gameId,
        buildId: targetBuildId,
        actorUid: admin.user.uid,
        action: 'publish_confirm_failed',
        detail: { fencingToken: lockRes.fencingToken, idempotencyKey, reason: confirmRes.reason },
        nowIso,
      });
      return jsonResponse(
        { error: 'Stale fencing token detected during D1 confirmation.', code: confirmRes.reason },
        409,
        allowedOrigin,
      );
    }

    return jsonResponse(responsePayload, 200, allowedOrigin);
  }

  // ---------------------------------------------------------------------------
  // Admin Route: POST /api/games/:gameId/unpublish
  // ---------------------------------------------------------------------------
  const unpublishMatch = path.match(/^\/api\/games\/([^/]+)\/unpublish$/);
  if (method === 'POST' && unpublishMatch) {
    const gameId = unpublishMatch[1] ?? '';
    if (!ID_PATTERN.test(gameId)) {
      return jsonResponse({ error: 'Invalid gameId.' }, 400, allowedOrigin);
    }
    const admin = await requireAdmin(request, config, deps, allowedOrigin);
    if (!admin.ok) {
      return admin.response;
    }

    const bodyRes = await readJsonBody(request);
    if (!bodyRes.ok) {
      return jsonResponse({ error: bodyRes.reason }, bodyRes.status, allowedOrigin);
    }
    const idempotencyKey = extractIdempotencyKey(request, bodyRes.data);
    if (!idempotencyKey) {
      return jsonResponse(
        { error: 'Valid Idempotency-Key header or idempotencyKey field is required.' },
        400,
        allowedOrigin,
      );
    }

    const existingIdemp = await getIdempotencyRecord(config.gamesDb, idempotencyKey);
    if (existingIdemp) {
      if (existingIdemp.game_id !== gameId || existingIdemp.operation_type !== 'unpublish') {
        return jsonResponse({ error: 'Idempotency key reused for different operation.' }, 409, allowedOrigin);
      }
      if (existingIdemp.status === 'completed' && existingIdemp.response_json) {
        return jsonResponse(
          JSON.parse(existingIdemp.response_json) as Record<string, unknown>,
          existingIdemp.response_status ?? 200,
          allowedOrigin,
        );
      }
      return jsonResponse(
        { error: 'Unpublish operation with this idempotency key is pending or failed; reconcile first.' },
        409,
        allowedOrigin,
      );
    }

    const lockExpiresAtIso = new Date(nowMs + config.limits.lockTtlSeconds * 1000).toISOString();
    const lockRes = await acquirePublishLock({
      db: config.gamesDb,
      gameId,
      idempotencyKey,
      operationType: 'unpublish',
      targetBuildId: null,
      actorUid: admin.user.uid,
      nowIso,
      lockExpiresAtIso,
    });
    if (!lockRes.ok) {
      return jsonResponse(
        { error: 'Cannot acquire unpublish lock.', code: lockRes.reason },
        409,
        allowedOrigin,
      );
    }

    const docRead = await readGameDocument({
      projectId: config.firebaseProjectId,
      databaseId: config.firestoreDatabaseId,
      gameId,
      callerIdToken: admin.user.token,
      fetchImpl: deps.fetchImpl,
      timeoutMs: deps.firestoreTimeoutMs,
    });
    if (!docRead.ok || !docRead.exists) {
      const errStatus = !docRead.ok && docRead.reason === 'forbidden' ? 403 : docRead.ok ? 404 : 503;
      const errPayload = { error: !docRead.ok ? 'Unable to read authoritative game state.' : 'Game document not found.' };
      await abortPublishOperation({
        db: config.gamesDb,
        gameId,
        fencingToken: lockRes.fencingToken,
        idempotencyKey,
        outcome: !docRead.ok && docRead.reason === 'forbidden' ? 'aborted_denied' : 'aborted_not_committed',
        reason: docRead.ok ? 'game_not_found' : docRead.reason,
        responseStatus: errStatus,
        responseJson: JSON.stringify(errPayload),
        nowIso,
      });
      return jsonResponse(errPayload, errStatus, allowedOrigin);
    }

    const commitRes = await commitGamePublishUpdate({
      projectId: config.firebaseProjectId,
      databaseId: config.firestoreDatabaseId,
      gameId,
      callerIdToken: admin.user.token,
      expectedUpdateTime: docRead.doc.updateTime,
      payload: {
        status: 'unpublished',
        activeBuildId: null,
        launchUrl: null,
        buildSizeBytes: null,
        buildFileCount: null,
        publishedAt: null,
        publishOperationId: idempotencyKey,
        publishFencingToken: lockRes.fencingToken,
        updatedAt: nowIso,
      },
      fetchImpl: deps.fetchImpl,
      timeoutMs: deps.firestoreTimeoutMs,
    });

    if (!commitRes.ok) {
      if (commitRes.outcome === 'ambiguous_timeout') {
        // Fail-closed delivery during unresolved unpublication!
        await markOperationAmbiguous({
          db: config.gamesDb,
          gameId,
          fencingToken: lockRes.fencingToken,
          idempotencyKey,
          pauseDelivery: true,
          reason: commitRes.reason,
          nowIso,
        });
        return jsonResponse(
          {
            error: 'Unpublish outcome is ambiguous; private delivery paused (fail closed). Run reconcile.',
            code: 'ambiguous_timeout',
            fencingToken: lockRes.fencingToken,
            idempotencyKey,
          },
          504,
          allowedOrigin,
        );
      }

      const abortOutcome =
        commitRes.outcome === 'permission_denied'
          ? 'aborted_denied'
          : commitRes.outcome === 'precondition_failed'
            ? 'aborted_precondition'
            : 'aborted_not_committed';
      const errStatus =
        commitRes.outcome === 'permission_denied'
          ? 403
          : commitRes.outcome === 'precondition_failed'
            ? 409
            : commitRes.status;
      const errPayload = { error: 'Firestore unpublish update rejected.', code: commitRes.reason };

      await abortPublishOperation({
        db: config.gamesDb,
        gameId,
        fencingToken: lockRes.fencingToken,
        idempotencyKey,
        outcome: abortOutcome,
        reason: commitRes.reason,
        responseStatus: errStatus,
        responseJson: JSON.stringify(errPayload),
        nowIso,
      });
      return jsonResponse(errPayload, errStatus, allowedOrigin);
    }

    const responsePayload = {
      gameId,
      operation: 'unpublish',
      status: 'unpublished',
      fencingToken: lockRes.fencingToken,
      idempotencyKey,
    };
    let confirmRes: { ok: true } | { ok: false; reason: 'stale_fencing_token' };
    try {
      confirmRes = await confirmUnpublishOperation({
        db: config.gamesDb,
        gameId,
        fencingToken: lockRes.fencingToken,
        idempotencyKey,
        previousBuildId: lockRes.lock.previous_build_id,
        firestoreUpdateTime: commitRes.updateTime,
        outcome: 'committed',
        responseStatus: 200,
        responseJson: JSON.stringify(responsePayload),
        nowIso,
      });
    } catch {
      try {
        await markOperationAmbiguous({
          db: config.gamesDb,
          gameId,
          fencingToken: lockRes.fencingToken,
          idempotencyKey,
          pauseDelivery: true,
          reason: 'unpublish_confirm_exception',
          nowIso,
        });
      } catch {
        // Best-effort fail-closed pause before returning error.
      }
      await tryAppendAuditLog({
        db: config.gamesDb,
        makeId,
        gameId,
        buildId: lockRes.lock.previous_build_id,
        actorUid: admin.user.uid,
        action: 'unpublish_confirm_failed',
        detail: { fencingToken: lockRes.fencingToken, idempotencyKey, reason: 'exception' },
        nowIso,
      });
      return jsonResponse(
        {
          error: 'Unpublish committed to Firestore but D1 confirmation failed; run reconcile.',
          code: 'unpublish_confirm_failed',
          fencingToken: lockRes.fencingToken,
          idempotencyKey,
        },
        503,
        allowedOrigin,
      );
    }

    if (!confirmRes.ok) {
      try {
        await markOperationAmbiguous({
          db: config.gamesDb,
          gameId,
          fencingToken: lockRes.fencingToken,
          idempotencyKey,
          pauseDelivery: true,
          reason: confirmRes.reason,
          nowIso,
        });
      } catch {
        // Best-effort fail-closed pause before returning conflict.
      }
      await tryAppendAuditLog({
        db: config.gamesDb,
        makeId,
        gameId,
        buildId: lockRes.lock.previous_build_id,
        actorUid: admin.user.uid,
        action: 'unpublish_confirm_failed',
        detail: { fencingToken: lockRes.fencingToken, idempotencyKey, reason: confirmRes.reason },
        nowIso,
      });
      return jsonResponse(
        { error: 'Stale fencing token detected during unpublish confirmation.', code: confirmRes.reason },
        409,
        allowedOrigin,
      );
    }

    return jsonResponse(responsePayload, 200, allowedOrigin);
  }

  // ---------------------------------------------------------------------------
  // Admin Route: POST /api/games/:gameId/reconcile (Mandatory Expired-Lock Recovery)
  // ---------------------------------------------------------------------------
  const reconcileMatch = path.match(/^\/api\/games\/([^/]+)\/reconcile$/);
  if (method === 'POST' && reconcileMatch) {
    const gameId = reconcileMatch[1] ?? '';
    if (!ID_PATTERN.test(gameId)) {
      return jsonResponse({ error: 'Invalid gameId.' }, 400, allowedOrigin);
    }
    const admin = await requireAdmin(request, config, deps, allowedOrigin);
    if (!admin.ok) {
      return admin.response;
    }

    const lock = await getPublishLock(config.gamesDb, gameId);
    if (!lock) {
      const state = await getPublishState(config.gamesDb, gameId);
      return jsonResponse(
        { gameId, reconciled: false, reason: 'no_active_lock', status: state?.status ?? 'draft' },
        200,
        allowedOrigin,
      );
    }

    // Active (non-expired) lock must not be forcefully taken over by reconcile.
    if (lock.lock_expires_at >= nowIso) {
      return jsonResponse(
        { error: 'Lock has not expired yet and cannot be reconciled.', code: 'lock_not_expired' },
        409,
        allowedOrigin,
      );
    }

    // Step 1: Read authoritative Firestore state before taking any action.
    const docRead = await readGameDocument({
      projectId: config.firebaseProjectId,
      databaseId: config.firestoreDatabaseId,
      gameId,
      callerIdToken: admin.user.token,
      fetchImpl: deps.fetchImpl,
      timeoutMs: deps.firestoreTimeoutMs,
    });
    if (!docRead.ok) {
      // Fail closed: keep the lock intact when Firestore outcome cannot be determined.
      return jsonResponse(
        {
          error: 'Cannot determine authoritative Firestore state; lock retained fail-closed.',
          code: docRead.reason,
        },
        503,
        allowedOrigin,
      );
    }
    if (!docRead.exists) {
      return jsonResponse(
        {
          error: 'Authoritative Firestore game document is missing; lock retained for manual review.',
          code: 'firestore_document_missing',
        },
        503,
        allowedOrigin,
      );
    }

    const fsDoc = docRead.doc;
    const sameOperationCommitted =
      fsDoc.publishOperationId === lock.idempotency_key &&
      fsDoc.publishFencingToken === lock.fencing_token;

    if (sameOperationCommitted) {
      // Step 2a: Previous operation DID commit to Firestore — finish D1 confirmation!
      if (lock.operation_type === 'unpublish') {
        const payload = {
          gameId,
          operation: 'unpublish',
          status: 'unpublished',
          reconciled: true,
          outcome: 'committed_reconciled',
          fencingToken: lock.fencing_token,
          idempotencyKey: lock.idempotency_key,
        };
        const res = await confirmUnpublishOperation({
          db: config.gamesDb,
          gameId,
          fencingToken: lock.fencing_token,
          idempotencyKey: lock.idempotency_key,
          previousBuildId: lock.previous_build_id,
          firestoreUpdateTime: fsDoc.updateTime,
          outcome: 'committed_reconciled',
          responseStatus: 200,
          responseJson: JSON.stringify(payload),
          nowIso,
        });
        if (!res.ok) {
          return jsonResponse({ error: 'Stale fencing token during reconcile.', code: res.reason }, 409, allowedOrigin);
        }
        return jsonResponse(payload, 200, allowedOrigin);
      }

      if (!lock.target_build_id) {
        return jsonResponse(
          { error: 'Expired publish lock is missing target_build_id; retained fail-closed.' },
          503,
          allowedOrigin,
        );
      }

      const payload = {
        gameId,
        buildId: lock.target_build_id,
        operation: lock.operation_type,
        status: 'published',
        reconciled: true,
        outcome: 'committed_reconciled',
        fencingToken: lock.fencing_token,
        idempotencyKey: lock.idempotency_key,
      };
      const res = await confirmPublishOperation({
        db: config.gamesDb,
        gameId,
        fencingToken: lock.fencing_token,
        idempotencyKey: lock.idempotency_key,
        targetBuildId: lock.target_build_id,
        previousBuildId: lock.previous_build_id,
        firestoreUpdateTime: fsDoc.updateTime,
        outcome: 'committed_reconciled',
        responseStatus: 200,
        responseJson: JSON.stringify(payload),
        nowIso,
      });
      if (!res.ok) {
        return jsonResponse({ error: 'Stale fencing token during reconcile.', code: res.reason }, 409, allowedOrigin);
      }
      return jsonResponse(payload, 200, allowedOrigin);
    }

    // Step 2b: Previous operation conclusively did NOT commit ONLY if Firestore holds
    // a strictly lower fencing token (or null when this lock is token 1).
    const fsToken = fsDoc.publishFencingToken ?? 0;
    if (fsToken < lock.fencing_token) {
      const payload = {
        gameId,
        operation: lock.operation_type,
        reconciled: true,
        outcome: 'aborted_not_committed',
        fencingToken: lock.fencing_token,
        idempotencyKey: lock.idempotency_key,
      };
      const abortRes = await abortPublishOperation({
        db: config.gamesDb,
        gameId,
        fencingToken: lock.fencing_token,
        idempotencyKey: lock.idempotency_key,
        outcome: 'aborted_not_committed',
        reason: 'reconciled_lower_firestore_token',
        restoreStatus: lock.previous_status,
        responseStatus: 409,
        responseJson: JSON.stringify(payload),
        nowIso,
      });
      if (!abortRes.ok) {
        return jsonResponse({ error: 'Stale fencing token during reconcile.', code: abortRes.reason }, 409, allowedOrigin);
      }
      return jsonResponse(payload, 200, allowedOrigin);
    }

    // Firestore holds an equal/higher token from a different operation — cannot safely auto-resolve.
    return jsonResponse(
      {
        error: 'Firestore fencing state conflicts with expired lock; retained fail-closed for manual review.',
        code: 'firestore_token_conflict',
        firestoreFencingToken: fsDoc.publishFencingToken,
        lockFencingToken: lock.fencing_token,
      },
      503,
      allowedOrigin,
    );
  }

  return jsonResponse({ error: 'Not found.' }, 404, allowedOrigin);
}
