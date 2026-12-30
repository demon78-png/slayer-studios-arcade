import { fetchWithTimeout, isAbortOrTimeoutError } from './firebaseAuth';
import type { MediaPurpose, SignedUploadResponse } from './types';

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MiB application cap (Cloudinary Free hard cap is 10 MB).
export const ALLOWED_FORMATS_LIST = ['png', 'jpg', 'jpeg', 'webp'] as const;
export const ALLOWED_FORMATS_PARAM = ALLOWED_FORMATS_LIST.join(',');
export const ALLOWED_MIME_TYPES: ReadonlySet<string> = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
]);

// Must match firebase-blueprint.json, firestore.rules, and src/lib/firebase/validation.ts.
export const ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;
export const CLOUDINARY_PUBLIC_ID_PATTERN = /^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/;
export const MAX_CLOUDINARY_PUBLIC_ID_LENGTH = 200;

export const SIGNATURE_TTL_SECONDS = 300; // 5-minute upload window before nonce expires.
export const CLOUDINARY_METADATA_TIMEOUT_MS = 5_000;
export const CLOUDINARY_DESTROY_TIMEOUT_MS = 6_000;

export function isValidCloudinaryPublicId(publicId: string): boolean {
  return (
    typeof publicId === 'string' &&
    publicId.length >= 1 &&
    publicId.length <= MAX_CLOUDINARY_PUBLIC_ID_LENGTH &&
    CLOUDINARY_PUBLIC_ID_PATTERN.test(publicId)
  );
}

export function buildServerPublicId(params: {
  purpose: MediaPurpose;
  uid: string;
  gameId?: string;
  uuid?: string;
}): string {
  if (!ID_PATTERN.test(params.uid)) {
    throw new Error('Invalid authenticated user ID.');
  }
  const nonce = params.uuid ?? crypto.randomUUID().replace(/-/g, '');
  switch (params.purpose) {
    case 'avatar':
      return `slayer-arcade/avatars/${params.uid}/${nonce}`;
    case 'banner':
      return `slayer-arcade/banner/${nonce}`;
    case 'game_cover':
      if (!params.gameId || !ID_PATTERN.test(params.gameId)) {
        throw new Error('Valid gameId is required for game_cover uploads.');
      }
      return `slayer-arcade/games/${params.gameId}/cover-${nonce}`;
    case 'game_screenshot':
      if (!params.gameId || !ID_PATTERN.test(params.gameId)) {
        throw new Error('Valid gameId is required for game_screenshot uploads.');
      }
      return `slayer-arcade/games/${params.gameId}/shot-${nonce}`;
  }
}

export function isOwnedPublicId(publicId: string, uid: string, isAdmin: boolean): boolean {
  if (!isValidCloudinaryPublicId(publicId) || !ID_PATTERN.test(uid)) {
    return false;
  }
  if (publicId.startsWith(`slayer-arcade/avatars/${uid}/`)) {
    return true;
  }
  if (isAdmin) {
    return (
      publicId.startsWith('slayer-arcade/banner/') ||
      publicId.startsWith('slayer-arcade/games/')
    );
  }
  return false;
}

export function isExpectedCloudinaryUrl(secureUrl: string, cloudName: string): boolean {
  try {
    const parsed = new URL(secureUrl);
    if (parsed.protocol !== 'https:' || parsed.hostname !== 'res.cloudinary.com') {
      return false;
    }
    return parsed.pathname.startsWith(`/${encodeURIComponent(cloudName)}/image/upload/`);
  } catch {
    return false;
  }
}

function bytesToHex(buffer: ArrayBuffer): string {
  const view = new Uint8Array(buffer);
  let hex = '';
  for (let i = 0; i < view.length; i++) {
    hex += view[i]!.toString(16).padStart(2, '0');
  }
  return hex;
}

/**
 * Computes Cloudinary's official SHA-1 upload/destroy signature.
 * Only server-constructed allowlisted parameters should ever be passed here.
 */
export async function signCloudinaryParams(
  params: Record<string, string | number>,
  apiSecret: string,
): Promise<string> {
  const sortedEntries = Object.keys(params)
    .sort()
    .filter((key) => params[key] !== undefined && params[key] !== '')
    .map((key) => `${key}=${params[key]}`);

  const payload = `${sortedEntries.join('&')}${apiSecret}`;
  const digest = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(payload));
  return bytesToHex(digest);
}

/**
 * Builds a signed Cloudinary upload payload.
 *
 * Enforced by Cloudinary itself:
 * - `public_id` (server-namespaced, no client override)
 * - `allowed_formats` (`png,jpg,jpeg,webp` — blocks SVG XSS)
 * - `overwrite: 'false'` (prevents replaying a signature to overwrite an existing asset)
 * - `type: 'upload'` and `timestamp`
 *
 * Enforced by the Worker + client (not enforceable via signed Cloudinary upload param on Free):
 * - 5 MiB size limit (Cloudinary Free caps images at 10 MB; verified post-upload in `/media/verify-upload`)
 */
export async function buildSignedUploadParams(options: {
  cloudName: string;
  apiKey: string;
  apiSecret: string;
  publicId: string;
  nowSeconds?: number;
}): Promise<SignedUploadResponse> {
  if (!isValidCloudinaryPublicId(options.publicId)) {
    throw new Error('Refusing to sign invalid public_id.');
  }
  const timestamp = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  const signedParams: Record<string, string | number> = {
    allowed_formats: ALLOWED_FORMATS_PARAM,
    overwrite: 'false',
    public_id: options.publicId,
    timestamp,
    type: 'upload',
  };
  const signature = await signCloudinaryParams(signedParams, options.apiSecret);
  return {
    cloudName: options.cloudName,
    apiKey: options.apiKey,
    uploadUrl: `https://api.cloudinary.com/v1_1/${encodeURIComponent(options.cloudName)}/image/upload`,
    publicId: options.publicId,
    timestamp,
    signature,
    allowedFormats: ALLOWED_FORMATS_PARAM,
    overwrite: 'false',
    type: 'upload',
    maxClientBytes: MAX_IMAGE_BYTES,
    expiresAt: (timestamp + SIGNATURE_TTL_SECONDS) * 1000,
  };
}

export async function destroyCloudinaryAsset(options: {
  cloudName: string;
  apiKey: string;
  apiSecret: string;
  publicId: string;
  nowSeconds?: number;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<{ ok: boolean; result: string }> {
  if (!isValidCloudinaryPublicId(options.publicId)) {
    return { ok: false, result: 'invalid_public_id' };
  }
  const timestamp = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  const signature = await signCloudinaryParams(
    {
      invalidate: 'true',
      public_id: options.publicId,
      timestamp,
    },
    options.apiSecret,
  );
  const body = new URLSearchParams({
    public_id: options.publicId,
    timestamp: String(timestamp),
    invalidate: 'true',
    api_key: options.apiKey,
    signature,
  });
  const fetcher = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? CLOUDINARY_DESTROY_TIMEOUT_MS;
  let response: Response;
  try {
    response = await fetchWithTimeout(
      fetcher,
      `https://api.cloudinary.com/v1_1/${encodeURIComponent(options.cloudName)}/image/destroy`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
      },
      timeoutMs,
    );
  } catch (error) {
    // Destructive requests are never auto-retried on timeout or network error.
    return { ok: false, result: isAbortOrTimeoutError(error) ? 'timeout' : 'network_error' };
  }
  if (!response.ok) {
    return { ok: false, result: `http_${response.status}` };
  }
  let json: { result?: string };
  try {
    json = (await response.json()) as { result?: string };
  } catch {
    return { ok: false, result: 'malformed_response' };
  }
  const result = json.result ?? 'unknown';
  return { ok: result === 'ok' || result === 'not found', result };
}

export async function fetchCloudinaryAssetInfo(options: {
  cloudName: string;
  apiKey: string;
  apiSecret: string;
  publicId: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<{
  ok: true;
  bytes: number;
  format: string;
  secureUrl: string;
} | { ok: false; reason: string }> {
  if (!isValidCloudinaryPublicId(options.publicId)) {
    return { ok: false, reason: 'invalid_public_id' };
  }
  const encodedId = options.publicId
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  const authHeader = `Basic ${btoa(`${options.apiKey}:${options.apiSecret}`)}`;
  const fetcher = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? CLOUDINARY_METADATA_TIMEOUT_MS;
  let response: Response;
  try {
    response = await fetchWithTimeout(
      fetcher,
      `https://api.cloudinary.com/v1_1/${encodeURIComponent(options.cloudName)}/resources/image/upload/${encodedId}`,
      {
        method: 'GET',
        headers: { Authorization: authHeader },
      },
      timeoutMs,
    );
  } catch (error) {
    return { ok: false, reason: isAbortOrTimeoutError(error) ? 'timeout' : 'network_error' };
  }
  if (!response.ok) {
    return { ok: false, reason: `cloudinary_${response.status}` };
  }
  let json: {
    bytes?: unknown;
    format?: unknown;
    secure_url?: unknown;
  };
  try {
    json = (await response.json()) as {
      bytes?: unknown;
      format?: unknown;
      secure_url?: unknown;
    };
  } catch {
    return { ok: false, reason: 'malformed_cloudinary_response' };
  }
  if (
    typeof json.bytes !== 'number' ||
    typeof json.format !== 'string' ||
    typeof json.secure_url !== 'string'
  ) {
    return { ok: false, reason: 'malformed_cloudinary_response' };
  }
  return {
    ok: true,
    bytes: json.bytes,
    format: json.format.toLowerCase(),
    secureUrl: json.secure_url,
  };
}
