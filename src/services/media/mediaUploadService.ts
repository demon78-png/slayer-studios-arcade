import { auth } from '../../lib/firebase/app';
import { cloudinaryPublicIdSchema, httpsUrlSchema } from '../../lib/firebase/validation';
import { isAvatarConcurrencyConflictError } from '../player/avatarTransaction';
import {
  isOwnedAvatarPublicId,
  validateAvatarFile,
  type AllowedImageMimeType,
  type ImageDimensions,
} from './mediaValidation';

export type MediaUploadErrorCode =
  | 'unconfigured'
  | 'unauthenticated'
  | 'email_unverified'
  | 'forbidden'
  | 'invalid_request'
  | 'file_too_large'
  | 'rate_limited'
  | 'uploads_disabled'
  | 'service_unavailable'
  | 'conflict'
  | 'validation_failed'
  | 'upload_failed'
  | 'network_error'
  | 'timeout';

export type AvatarLifecycleStage =
  | 'validating'
  | 'signing'
  | 'uploading'
  | 'verifying'
  | 'saving'
  | 'cleaning_up';

export class MediaUploadError extends Error {
  readonly code: MediaUploadErrorCode;
  readonly status?: number;
  readonly retryable: boolean;
  readonly orphanCleanupWarning: string | null;

  constructor(
    code: MediaUploadErrorCode,
    message: string,
    options?: {
      status?: number;
      retryable?: boolean;
      orphanCleanupWarning?: string | null;
      cause?: unknown;
    },
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'MediaUploadError';
    this.code = code;
    this.status = options?.status;
    this.retryable = options?.retryable ?? false;
    this.orphanCleanupWarning = options?.orphanCleanupWarning ?? null;
  }
}

export interface SignedUploadPayload {
  cloudName: string;
  apiKey: string;
  uploadUrl: string;
  publicId: string;
  timestamp: number;
  signature: string;
  allowedFormats: string;
  overwrite: 'false';
  type: 'upload';
  maxClientBytes: number;
  expiresAt: number;
}

export interface VerifiedUploadResult {
  publicId: string;
  secureUrl: string;
  bytes: number;
  format: string;
}

export interface MediaWorkerHealth {
  ok: boolean;
  uploadsEnabled: boolean;
}

export interface AvatarCommitInput {
  avatarUrl: string | null;
  profilePicturePublicId: string | null;
}

export interface AvatarCommitOutcome {
  previousPublicId?: string | null;
}

export interface ReplaceAvatarResult {
  avatarUrl: string;
  profilePicturePublicId: string;
  warnings: string[];
  cleanupWarning: string | null;
}

export interface RemoveAvatarResult {
  cleanupWarning: string | null;
}

const LOCAL_DEV_HOSTS = new Set(['localhost', '127.0.0.1']);
const DEFAULT_TIMEOUT_MS = 20_000;
const TRANSIENT_VERIFY_MESSAGE = 'Temporary media verification error. Please retry.';
const DISABLED_MESSAGE = 'Media operations are temporarily disabled.';
const BACKEND_UNCONFIGURED_MESSAGE = 'Media backend is not configured.';

export type MediaWorkerConfigResult =
  | { configured: true; baseUrl: string }
  | { configured: false; reason: string };

/**
 * Validates the optional public VITE_MEDIA_WORKER_URL setting.
 * Permits HTTPS URLs globally and HTTP strictly on localhost / 127.0.0.1 for local dev.
 */
export function getMediaWorkerConfig(
  rawUrl: string | null | undefined = import.meta.env.VITE_MEDIA_WORKER_URL,
): MediaWorkerConfigResult {
  if (!rawUrl || typeof rawUrl !== 'string') {
    return {
      configured: false,
      reason: 'Image uploads are not enabled yet in this environment.',
    };
  }
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return {
      configured: false,
      reason: 'Image uploads are not enabled yet in this environment.',
    };
  }
  if (/\s|\*/.test(trimmed)) {
    return {
      configured: false,
      reason: 'Media service URL configuration is invalid.',
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      configured: false,
      reason: 'Media service URL configuration is invalid.',
    };
  }

  const isLocalHttp = parsed.protocol === 'http:' && LOCAL_DEV_HOSTS.has(parsed.hostname);
  if (parsed.protocol !== 'https:' && !isLocalHttp) {
    return {
      configured: false,
      reason: 'Media service URL must use HTTPS.',
    };
  }
  if (parsed.search || parsed.hash || parsed.username || parsed.password) {
    return {
      configured: false,
      reason: 'Media service URL must not contain credentials, query strings, or fragments.',
    };
  }

  const normalizedPath = parsed.pathname.replace(/\/+$/, '');
  return {
    configured: true,
    baseUrl: `${parsed.origin}${normalizedPath}`,
  };
}

function isAllowedCloudinaryUploadUrl(uploadUrl: string, cloudName: string): boolean {
  try {
    const parsed = new URL(uploadUrl);
    return (
      parsed.protocol === 'https:' &&
      parsed.hostname === 'api.cloudinary.com' &&
      parsed.pathname === `/v1_1/${encodeURIComponent(cloudName)}/image/upload`
    );
  } catch {
    return false;
  }
}

function isAllowedCloudinaryDeliveryUrl(secureUrl: string, cloudName: string): boolean {
  if (!httpsUrlSchema.safeParse(secureUrl).success) {
    return false;
  }
  try {
    const parsed = new URL(secureUrl);
    return (
      parsed.protocol === 'https:' &&
      parsed.hostname === 'res.cloudinary.com' &&
      parsed.pathname.startsWith(`/${encodeURIComponent(cloudName)}/image/upload/`)
    );
  } catch {
    return false;
  }
}

export function isTransientVerifyWorkerError(status: number, serverMessage?: string): boolean {
  return status === 503 && serverMessage?.trim() === TRANSIENT_VERIFY_MESSAGE;
}

export function mapWorkerHttpError(
  status: number,
  serverMessage?: string,
  context: 'sign' | 'verify' | 'delete' | 'health' = 'sign',
): MediaUploadError {
  const normalizedMessage = serverMessage?.trim() ?? '';

  if (status === 400) {
    return new MediaUploadError(
      'invalid_request',
      normalizedMessage || 'The upload request was invalid. Please choose a valid PNG, JPEG, or WebP image.',
      { status },
    );
  }
  if (status === 401) {
    return new MediaUploadError(
      'unauthenticated',
      'Your session has expired. Please sign in again to continue.',
      { status },
    );
  }
  if (status === 403) {
    return new MediaUploadError(
      'forbidden',
      normalizedMessage.toLowerCase().includes('verified email')
        ? 'Please verify your email address before uploading images.'
        : 'You do not have permission to perform this image action.',
      { status },
    );
  }
  if (status === 409) {
    return new MediaUploadError(
      'conflict',
      'This upload session is no longer valid or has already been used. Please try uploading again.',
      { status },
    );
  }
  if (status === 413) {
    return new MediaUploadError(
      'file_too_large',
      'The upload request was too large. Please choose a smaller image.',
      { status },
    );
  }
  if (status === 422) {
    return new MediaUploadError(
      'validation_failed',
      'The uploaded image did not pass server verification and was not saved.',
      { status },
    );
  }
  if (status === 429) {
    return new MediaUploadError(
      'rate_limited',
      'Daily image limit reached. Please try again tomorrow. Your existing image is unchanged.',
      { status },
    );
  }
  if (status === 503) {
    if (
      normalizedMessage === DISABLED_MESSAGE ||
      normalizedMessage === BACKEND_UNCONFIGURED_MESSAGE
    ) {
      return new MediaUploadError(
        'uploads_disabled',
        'Image uploads are currently disabled. Your existing image is unchanged.',
        { status, retryable: false },
      );
    }
    if (context === 'verify' && isTransientVerifyWorkerError(status, normalizedMessage)) {
      return new MediaUploadError(
        'service_unavailable',
        'Image verification is temporarily unavailable. Please retry.',
        { status, retryable: true },
      );
    }
    return new MediaUploadError(
      'service_unavailable',
      'Image service is temporarily unavailable. Please try again later.',
      { status, retryable: false },
    );
  }
  return new MediaUploadError(
    'service_unavailable',
    'Image service returned an unexpected error. Please try again later.',
    { status, retryable: false },
  );
}

async function safeReadJsonError(response: Response): Promise<string | undefined> {
  try {
    const data = (await response.json()) as { error?: unknown };
    return typeof data.error === 'string' ? data.error : undefined;
  } catch {
    return undefined;
  }
}

export interface MediaUploadClientOptions {
  workerBaseUrl?: string | null;
  getIdToken: () => Promise<string>;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  nowMs?: () => number;
  inspectDimensions?: (blob: Blob) => Promise<ImageDimensions | null>;
  retryDelayMs?: number;
}

function isValidSignedPayload(value: unknown): value is SignedUploadPayload {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const v = value as Record<string, unknown>;
  return (
    typeof v.cloudName === 'string' &&
    v.cloudName.trim().length > 0 &&
    typeof v.apiKey === 'string' &&
    v.apiKey.trim().length > 0 &&
    typeof v.uploadUrl === 'string' &&
    isAllowedCloudinaryUploadUrl(v.uploadUrl, v.cloudName) &&
    typeof v.publicId === 'string' &&
    cloudinaryPublicIdSchema.safeParse(v.publicId).success &&
    typeof v.timestamp === 'number' &&
    Number.isFinite(v.timestamp) &&
    typeof v.signature === 'string' &&
    v.signature.length >= 20 &&
    typeof v.allowedFormats === 'string' &&
    v.overwrite === 'false' &&
    v.type === 'upload' &&
    typeof v.maxClientBytes === 'number' &&
    typeof v.expiresAt === 'number'
  );
}

export function createMediaUploadClient(options: MediaUploadClientOptions) {
  const fetcher = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const nowMs = options.nowMs ?? (() => Date.now());
  const retryDelayMs = options.retryDelayMs ?? 300;
  const inFlightDeletes = new Map<string, Promise<void>>();

  function resolveBaseUrl(): string {
    const config = getMediaWorkerConfig(options.workerBaseUrl);
    if (!config.configured) {
      throw new MediaUploadError('unconfigured', config.reason, { retryable: false });
    }
    return config.baseUrl;
  }

  async function fetchWithTimeout(input: string, init: RequestInit): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetcher(input, { ...init, signal: controller.signal });
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        throw new MediaUploadError(
          'timeout',
          'The image request timed out. Please check your connection and try again.',
          { retryable: false },
        );
      }
      if (error instanceof Error && error.name === 'AbortError') {
        throw new MediaUploadError(
          'timeout',
          'The image request timed out. Please check your connection and try again.',
          { retryable: false },
        );
      }
      throw new MediaUploadError(
        'network_error',
        'Could not reach the image service. Please check your connection and try again.',
        { retryable: false },
      );
    } finally {
      clearTimeout(timer);
    }
  }

  async function getBearerHeader(): Promise<string> {
    const token = await options.getIdToken();
    if (!token || !token.trim()) {
      throw new MediaUploadError(
        'unauthenticated',
        'Please sign in before uploading an image.',
        { status: 401 },
      );
    }
    return `Bearer ${token.trim()}`;
  }

  async function getHealth(): Promise<MediaWorkerHealth> {
    const baseUrl = resolveBaseUrl();
    const response = await fetchWithTimeout(`${baseUrl}/health`, { method: 'GET' });
    if (!response.ok) {
      throw mapWorkerHttpError(response.status, await safeReadJsonError(response), 'health');
    }
    const json = (await response.json()) as { ok?: unknown; uploadsEnabled?: unknown };
    return {
      ok: json.ok === true,
      uploadsEnabled: json.uploadsEnabled === true,
    };
  }

  async function signAvatarUpload(params: {
    contentType: AllowedImageMimeType;
    byteSize: number;
  }): Promise<SignedUploadPayload> {
    const baseUrl = resolveBaseUrl();
    const authorization = await getBearerHeader();
    const response = await fetchWithTimeout(`${baseUrl}/media/sign-upload`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': authorization,
      },
      body: JSON.stringify({
        purpose: 'avatar',
        contentType: params.contentType,
        byteSize: params.byteSize,
      }),
    });
    if (!response.ok) {
      throw mapWorkerHttpError(response.status, await safeReadJsonError(response), 'sign');
    }
    const payload: unknown = await response.json();
    if (!isValidSignedPayload(payload)) {
      throw new MediaUploadError(
        'service_unavailable',
        'Received an invalid upload signature response from the server.',
      );
    }
    return payload;
  }

  async function uploadToCloudinary(signed: SignedUploadPayload, file: File): Promise<void> {
    if (!isAllowedCloudinaryUploadUrl(signed.uploadUrl, signed.cloudName)) {
      throw new MediaUploadError(
        'invalid_request',
        'Refusing to upload to an untrusted destination.',
      );
    }

    const formData = new FormData();
    formData.append('file', file);
    formData.append('api_key', signed.apiKey);
    formData.append('timestamp', String(signed.timestamp));
    formData.append('signature', signed.signature);
    formData.append('public_id', signed.publicId);
    formData.append('allowed_formats', signed.allowedFormats);
    formData.append('overwrite', signed.overwrite);
    formData.append('type', signed.type);

    const response = await fetchWithTimeout(signed.uploadUrl, {
      method: 'POST',
      body: formData,
    });
    if (!response.ok) {
      if (response.status === 400 || response.status === 413) {
        throw new MediaUploadError(
          'upload_failed',
          'Image upload was rejected by storage. Ensure it is a valid PNG, JPEG, or WebP under 5 MiB.',
          { status: response.status },
        );
      }
      throw new MediaUploadError(
        'upload_failed',
        'Image upload failed. Your existing image is unchanged.',
        { status: response.status },
      );
    }
  }

  async function verifyUploadOnce(
    baseUrl: string,
    authorization: string,
    publicId: string,
    expectedCloudName?: string,
  ): Promise<VerifiedUploadResult> {
    const response = await fetchWithTimeout(`${baseUrl}/media/verify-upload`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': authorization,
      },
      body: JSON.stringify({ publicId }),
    });
    if (!response.ok) {
      throw mapWorkerHttpError(response.status, await safeReadJsonError(response), 'verify');
    }
    const json = (await response.json()) as {
      ok?: unknown;
      publicId?: unknown;
      secureUrl?: unknown;
      bytes?: unknown;
      format?: unknown;
    };
    if (
      json.ok !== true ||
      typeof json.publicId !== 'string' ||
      !cloudinaryPublicIdSchema.safeParse(json.publicId).success ||
      json.publicId !== publicId ||
      typeof json.secureUrl !== 'string' ||
      !httpsUrlSchema.safeParse(json.secureUrl).success ||
      typeof json.bytes !== 'number' ||
      typeof json.format !== 'string'
    ) {
      throw new MediaUploadError(
        'validation_failed',
        'The server returned an invalid verification result.',
      );
    }
    if (
      expectedCloudName &&
      !isAllowedCloudinaryDeliveryUrl(json.secureUrl, expectedCloudName)
    ) {
      throw new MediaUploadError(
        'validation_failed',
        'The verified image URL did not match the expected media host.',
      );
    }
    return {
      publicId: json.publicId,
      secureUrl: json.secureUrl,
      bytes: json.bytes,
      format: json.format,
    };
  }

  /**
   * Calls POST /media/verify-upload.
   *
   * Retry safety contract (aligned with media-worker/src/router.ts):
   * - POST /media/verify-upload is NOT generally idempotent: successful verifies (200) and
   *   permanent failures (422) leave the nonce consumed (repeat calls return 409).
   * - Retrying is ONLY proven safe when the Worker explicitly returns 503 with the transient
   *   verification error (meaning the Worker released the nonce claim before responding) and
   *   the nonce has not expired.
   * - Ambiguous network errors, timeouts, 409, and disabled 503s are NEVER retried blindly.
   */
  async function verifyUpload(
    publicId: string,
    verifyOptions?: { expiresAt?: number; expectedCloudName?: string },
  ): Promise<VerifiedUploadResult> {
    if (!cloudinaryPublicIdSchema.safeParse(publicId).success) {
      throw new MediaUploadError('invalid_request', 'Invalid upload identifier.');
    }
    const baseUrl = resolveBaseUrl();
    const authorization = await getBearerHeader();

    try {
      return await verifyUploadOnce(
        baseUrl,
        authorization,
        publicId,
        verifyOptions?.expectedCloudName,
      );
    } catch (error) {
      const canRetry =
        error instanceof MediaUploadError &&
        error.code === 'service_unavailable' &&
        error.retryable &&
        (verifyOptions?.expiresAt === undefined || nowMs() < verifyOptions.expiresAt);

      if (!canRetry) {
        throw error;
      }

      if (retryDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
      }
      return verifyUploadOnce(
        baseUrl,
        authorization,
        publicId,
        verifyOptions?.expectedCloudName,
      );
    }
  }

  async function deleteOwnedAvatar(publicId: string, ownerUid: string): Promise<void> {
    if (!isOwnedAvatarPublicId(publicId, ownerUid)) {
      throw new MediaUploadError(
        'forbidden',
        'Refusing to delete an image that does not belong to your account.',
        { status: 403 },
      );
    }
    const dedupeKey = `${ownerUid}:${publicId}`;
    const existing = inFlightDeletes.get(dedupeKey);
    if (existing) {
      return existing;
    }

    const requestPromise = (async () => {
      const baseUrl = resolveBaseUrl();
      const authorization = await getBearerHeader();
      const response = await fetchWithTimeout(`${baseUrl}/media/delete`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': authorization,
        },
        body: JSON.stringify({ publicId }),
      });
      if (!response.ok) {
        throw mapWorkerHttpError(response.status, await safeReadJsonError(response), 'delete');
      }
    })();

    inFlightDeletes.set(dedupeKey, requestPromise);
    try {
      await requestPromise;
    } finally {
      if (inFlightDeletes.get(dedupeKey) === requestPromise) {
        inFlightDeletes.delete(dedupeKey);
      }
    }
  }

  async function tryDeleteInactiveOwnedAvatar(params: {
    publicId: string | null | undefined;
    ownerUid: string;
    protectedPublicIds: ReadonlySet<string>;
    failureMessage: string;
  }): Promise<{ attempted: boolean; deleted: boolean; warning: string | null }> {
    const candidate = params.publicId;
    if (!candidate || !isOwnedAvatarPublicId(candidate, params.ownerUid)) {
      return { attempted: false, deleted: false, warning: null };
    }
    // Never delete any asset that may still be active in private/public profile state.
    if (params.protectedPublicIds.has(candidate)) {
      return { attempted: false, deleted: false, warning: null };
    }
    const config = getMediaWorkerConfig(options.workerBaseUrl);
    if (!config.configured) {
      return { attempted: false, deleted: false, warning: null };
    }
    try {
      await deleteOwnedAvatar(candidate, params.ownerUid);
      return { attempted: true, deleted: true, warning: null };
    } catch {
      return { attempted: true, deleted: false, warning: params.failureMessage };
    }
  }

  /**
   * Executes the safe avatar replacement lifecycle:
   * 1. Validate file locally
   * 2. Request server-signed upload parameters
   * 3. Upload replacement directly to Cloudinary
   * 4. Verify uploaded asset (bounded retry ONLY on explicit Worker transient 503)
   * 5. Commit Firestore update atomically (compare-and-swap via runTransaction)
   *    - On commit failure/conflict: NEVER delete previousPublicId; best-effort clean up
   *      the newly uploaded orphan unless it matches any active public ID.
   * 6. Only after Firestore commit succeeds and confirms previousPublicId, best-effort
   *    delete the previous owned avatar.
   */
  async function replaceAvatarAsset(params: {
    uid: string;
    file: File;
    previousPublicId?: string | null;
    commitFirestore: (next: AvatarCommitInput) => Promise<void | AvatarCommitOutcome>;
    onStage?: (stage: AvatarLifecycleStage) => void;
    onOrphanCleanupWarning?: (warning: string) => void;
  }): Promise<ReplaceAvatarResult> {
    // Fail fast before reading/uploading if Worker URL is not configured.
    resolveBaseUrl();

    params.onStage?.('validating');
    const validation = await validateAvatarFile(params.file, {
      inspectDimensions: options.inspectDimensions,
    });
    if (!validation.ok) {
      throw new MediaUploadError('invalid_request', validation.message, { status: 400 });
    }

    params.onStage?.('signing');
    const signed = await signAvatarUpload({
      contentType: validation.contentType,
      byteSize: validation.byteSize,
    });
    if (!isOwnedAvatarPublicId(signed.publicId, params.uid)) {
      throw new MediaUploadError(
        'forbidden',
        'Server returned an unexpected upload destination for this account.',
      );
    }

    params.onStage?.('uploading');
    await uploadToCloudinary(signed, params.file);

    params.onStage?.('verifying');
    const verified = await verifyUpload(signed.publicId, {
      expiresAt: signed.expiresAt,
      expectedCloudName: signed.cloudName,
    });

    params.onStage?.('saving');
    let commitOutcome: void | AvatarCommitOutcome;
    try {
      commitOutcome = await params.commitFirestore({
        avatarUrl: verified.secureUrl,
        profilePicturePublicId: verified.publicId,
      });
    } catch (commitError) {
      const protectedIds = new Set<string>();
      if (params.previousPublicId) {
        protectedIds.add(params.previousPublicId);
      }
      if (isAvatarConcurrencyConflictError(commitError)) {
        for (const activeId of commitError.activePublicIds) {
          protectedIds.add(activeId);
        }
      }

      let orphanCleanupWarning: string | null = null;
      if (
        isOwnedAvatarPublicId(verified.publicId, params.uid) &&
        !protectedIds.has(verified.publicId)
      ) {
        params.onStage?.('cleaning_up');
        const cleanup = await tryDeleteInactiveOwnedAvatar({
          publicId: verified.publicId,
          ownerUid: params.uid,
          protectedPublicIds: protectedIds,
          failureMessage:
            'Your previous avatar is unchanged, though the unused upload could not be cleaned up automatically.',
        });
        orphanCleanupWarning = cleanup.warning;
        if (orphanCleanupWarning) {
          params.onOrphanCleanupWarning?.(orphanCleanupWarning);
        }
      }

      if (isAvatarConcurrencyConflictError(commitError)) {
        throw new MediaUploadError('conflict', commitError.message, {
          status: 409,
          retryable: false,
          orphanCleanupWarning,
          cause: commitError,
        });
      }
      if (commitError instanceof MediaUploadError) {
        throw new MediaUploadError(commitError.code, commitError.message, {
          status: commitError.status,
          retryable: commitError.retryable,
          orphanCleanupWarning: orphanCleanupWarning ?? commitError.orphanCleanupWarning,
          cause: commitError,
        });
      }
      throw commitError;
    }

    const confirmedPreviousId =
      commitOutcome && typeof commitOutcome === 'object' && 'previousPublicId' in commitOutcome
        ? (commitOutcome.previousPublicId ?? null)
        : (params.previousPublicId ?? null);

    let cleanupWarning: string | null = null;
    if (
      confirmedPreviousId &&
      params.previousPublicId &&
      confirmedPreviousId === params.previousPublicId &&
      confirmedPreviousId !== verified.publicId
    ) {
      params.onStage?.('cleaning_up');
      const cleanup = await tryDeleteInactiveOwnedAvatar({
        publicId: confirmedPreviousId,
        ownerUid: params.uid,
        protectedPublicIds: new Set([verified.publicId]),
        failureMessage:
          'Your new avatar was saved, though the previous image could not be removed automatically.',
      });
      cleanupWarning = cleanup.warning;
    }

    return {
      avatarUrl: verified.secureUrl,
      profilePicturePublicId: verified.publicId,
      warnings: validation.warnings,
      cleanupWarning,
    };
  }

  /**
   * Clears avatar fields in Firestore FIRST (compare-and-swap transaction), then
   * attempts best-effort deletion of the confirmed previous owned Cloudinary avatar asset.
   * Legacy/external URLs and active/conflicted assets are never deleted remotely.
   */
  async function removeAvatarAsset(params: {
    uid: string;
    previousPublicId?: string | null;
    commitFirestore: (next: AvatarCommitInput) => Promise<void | AvatarCommitOutcome>;
    onStage?: (stage: AvatarLifecycleStage) => void;
  }): Promise<RemoveAvatarResult> {
    params.onStage?.('saving');
    let commitOutcome: void | AvatarCommitOutcome;
    try {
      commitOutcome = await params.commitFirestore({
        avatarUrl: null,
        profilePicturePublicId: null,
      });
    } catch (commitError) {
      if (isAvatarConcurrencyConflictError(commitError)) {
        throw new MediaUploadError('conflict', commitError.message, {
          status: 409,
          retryable: false,
          cause: commitError,
        });
      }
      throw commitError;
    }

    const confirmedPreviousId =
      commitOutcome && typeof commitOutcome === 'object' && 'previousPublicId' in commitOutcome
        ? (commitOutcome.previousPublicId ?? null)
        : (params.previousPublicId ?? null);

    let cleanupWarning: string | null = null;
    if (
      confirmedPreviousId &&
      params.previousPublicId &&
      confirmedPreviousId === params.previousPublicId &&
      getMediaWorkerConfig(options.workerBaseUrl).configured
    ) {
      params.onStage?.('cleaning_up');
      const cleanup = await tryDeleteInactiveOwnedAvatar({
        publicId: confirmedPreviousId,
        ownerUid: params.uid,
        protectedPublicIds: new Set(),
        failureMessage:
          'Your profile picture was cleared, though the stored image could not be deleted automatically.',
      });
      cleanupWarning = cleanup.warning;
    }

    return { cleanupWarning };
  }

  return {
    isConfigured: () => getMediaWorkerConfig(options.workerBaseUrl).configured,
    getConfig: () => getMediaWorkerConfig(options.workerBaseUrl),
    getHealth,
    signAvatarUpload,
    uploadToCloudinary,
    verifyUpload,
    deleteOwnedAvatar,
    replaceAvatarAsset,
    removeAvatarAsset,
  };
}

export async function getCurrentFirebaseIdToken(): Promise<string> {
  const user = auth.currentUser;
  if (!user) {
    throw new MediaUploadError(
      'unauthenticated',
      'Please sign in before uploading an image.',
      { status: 401 },
    );
  }
  if (!user.emailVerified) {
    throw new MediaUploadError(
      'email_unverified',
      'Please verify your email address before uploading an image.',
      { status: 403 },
    );
  }
  return user.getIdToken();
}

export const mediaUploadClient = createMediaUploadClient({
  getIdToken: getCurrentFirebaseIdToken,
});
