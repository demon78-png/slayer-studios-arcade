import { ID_PATTERN } from './cloudinary';
import type { VerifiedFirebaseUser } from './types';

const FIREBASE_JWK_URL =
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
const BOOTSTRAPPED_OWNER_EMAIL = 'danny2010qwert@gmail.com';
const CLOCK_SKEW_SECONDS = 60;
export const JWK_REFRESH_COOLDOWN_MS = 30_000;
export const GOOGLE_JWK_TIMEOUT_MS = 4_000;
export const FIRESTORE_AUTH_TIMEOUT_MS = 4_000;
const MAX_UNKNOWN_KID_ENTRIES = 128;

interface JwkKey extends JsonWebKey {
  kid?: string;
}

interface JwkCache {
  keys: Map<string, JwkKey>;
  expiresAtMs: number;
}

let cachedJwks: JwkCache | null = null;
let lastRefreshAttemptMs = 0;
const unknownKids = new Map<string, number>();

export function resetJwkCacheForTesting(): void {
  cachedJwks = null;
  lastRefreshAttemptMs = 0;
  unknownKids.clear();
}

export function isAbortOrTimeoutError(error: unknown): boolean {
  if (typeof DOMException !== 'undefined' && error instanceof DOMException) {
    return error.name === 'AbortError' || error.name === 'TimeoutError';
  }
  if (error instanceof Error) {
    return error.name === 'AbortError' || error.name === 'TimeoutError';
  }
  return false;
}

/**
 * Executes fetch with a bounded AbortController timeout and always clears the timer.
 * Preserves injected fetch implementations for unit testing.
 */
export async function fetchWithTimeout(
  fetcher: typeof fetch,
  input: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;

  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      const timeoutError = new Error(`Upstream request timed out after ${timeoutMs}ms.`);
      timeoutError.name = 'TimeoutError';
      controller.abort(timeoutError);
      reject(timeoutError);
    }, timeoutMs);
  });

  try {
    return await Promise.race([
      fetcher(input, { ...init, signal: controller.signal }),
      timeoutPromise,
    ]);
  } catch (error) {
    if (timedOut) {
      const timeoutError = new Error(`Upstream request timed out after ${timeoutMs}ms.`);
      timeoutError.name = 'TimeoutError';
      throw timeoutError;
    }
    throw error;
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

function rememberUnknownKid(kid: string, expiresAtMs: number): void {
  if (unknownKids.has(kid)) {
    unknownKids.delete(kid);
  }
  if (unknownKids.size >= MAX_UNKNOWN_KID_ENTRIES) {
    const oldest = unknownKids.keys().next().value;
    if (oldest !== undefined) {
      unknownKids.delete(oldest);
    }
  }
  unknownKids.set(kid, expiresAtMs);
}

function base64UrlToUint8Array(input: string): Uint8Array<ArrayBuffer> {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function decodeJsonSegment<T>(segment: string): T {
  const bytes = base64UrlToUint8Array(segment);
  const text = new TextDecoder().decode(bytes);
  return JSON.parse(text) as T;
}

function parseMaxAgeMs(cacheControl: string | null): number {
  const match = cacheControl?.match(/max-age=(\d+)/i);
  const seconds = match?.[1] ? Number.parseInt(match[1], 10) : 3600;
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return 3600 * 1000;
  }
  return Math.min(seconds, 6 * 3600) * 1000;
}

type JwkLookupResult =
  | { ok: true; jwk: JwkKey | null }
  | { ok: false; reason: 'timeout' | 'upstream_error' };

async function defaultGetFirebaseJwk(
  kid: string,
  fetchImpl: typeof fetch = fetch,
  nowMs: number = Date.now(),
  timeoutMs: number = GOOGLE_JWK_TIMEOUT_MS,
): Promise<JwkLookupResult> {
  if (cachedJwks && cachedJwks.expiresAtMs > nowMs) {
    const hit = cachedJwks.keys.get(kid);
    if (hit) return { ok: true, jwk: hit };
  }

  const negExpiry = unknownKids.get(kid);
  if (negExpiry !== undefined) {
    if (negExpiry > nowMs) {
      return { ok: true, jwk: null };
    }
    unknownKids.delete(kid);
  }

  if (
    lastRefreshAttemptMs > 0 &&
    nowMs >= lastRefreshAttemptMs &&
    nowMs - lastRefreshAttemptMs < JWK_REFRESH_COOLDOWN_MS
  ) {
    rememberUnknownKid(kid, lastRefreshAttemptMs + JWK_REFRESH_COOLDOWN_MS);
    return { ok: true, jwk: null };
  }

  lastRefreshAttemptMs = nowMs;

  let response: Response;
  try {
    response = await fetchWithTimeout(fetchImpl, FIREBASE_JWK_URL, { method: 'GET' }, timeoutMs);
  } catch (error) {
    rememberUnknownKid(kid, nowMs + JWK_REFRESH_COOLDOWN_MS);
    return { ok: false, reason: isAbortOrTimeoutError(error) ? 'timeout' : 'upstream_error' };
  }
  if (!response.ok) {
    rememberUnknownKid(kid, nowMs + JWK_REFRESH_COOLDOWN_MS);
    return { ok: false, reason: 'upstream_error' };
  }

  let body: { keys?: JwkKey[] };
  try {
    body = (await response.json()) as { keys?: JwkKey[] };
  } catch {
    rememberUnknownKid(kid, nowMs + JWK_REFRESH_COOLDOWN_MS);
    return { ok: false, reason: 'upstream_error' };
  }

  const map = new Map<string, JwkKey>();
  for (const key of body.keys ?? []) {
    if (key.kid) {
      map.set(key.kid, key);
      unknownKids.delete(key.kid);
    }
  }
  cachedJwks = {
    keys: map,
    expiresAtMs: nowMs + parseMaxAgeMs(response.headers.get('cache-control')),
  };
  const found = map.get(kid) ?? null;
  if (!found) {
    rememberUnknownKid(kid, nowMs + JWK_REFRESH_COOLDOWN_MS);
  }
  return { ok: true, jwk: found };
}

export type VerifyTokenResult =
  | { ok: true; user: VerifiedFirebaseUser }
  | { ok: false; status: 401 | 403 | 503; error: string };

/**
 * Verifies a Firebase Auth ID token using pure Web Crypto (RS256) against
 * Google's public JWK set — no service account key, IAM, or Admin SDK required.
 */
export async function verifyFirebaseIdToken(options: {
  authorizationHeader: string | null;
  projectId: string;
  nowSeconds?: number;
  getJwk?: (kid: string) => Promise<JwkKey | null>;
  fetchImpl?: typeof fetch;
  jwkTimeoutMs?: number;
}): Promise<VerifyTokenResult> {
  if (!options.authorizationHeader || !options.authorizationHeader.startsWith('Bearer ')) {
    return { ok: false, status: 401, error: 'Missing Bearer authentication token.' };
  }
  const token = options.authorizationHeader.slice('Bearer '.length).trim();
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
    return { ok: false, status: 401, error: 'Malformed authentication token.' };
  }

  let header: { alg?: unknown; kid?: unknown };
  let payload: {
    iss?: unknown;
    aud?: unknown;
    sub?: unknown;
    exp?: unknown;
    iat?: unknown;
    auth_time?: unknown;
    email?: unknown;
    email_verified?: unknown;
  };
  try {
    header = decodeJsonSegment(parts[0]);
    payload = decodeJsonSegment(parts[1]);
  } catch {
    return { ok: false, status: 401, error: 'Invalid token encoding.' };
  }

  if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid) {
    return { ok: false, status: 401, error: 'Unsupported token algorithm or key ID.' };
  }

  const nowMsForJwk = options.nowSeconds !== undefined ? options.nowSeconds * 1000 : Date.now();
  let jwk: JwkKey | null;
  if (options.getJwk) {
    jwk = await options.getJwk(header.kid);
  } else {
    const lookup = await defaultGetFirebaseJwk(
      header.kid,
      options.fetchImpl,
      nowMsForJwk,
      options.jwkTimeoutMs,
    );
    if (!lookup.ok) {
      return {
        ok: false,
        status: 503,
        error: 'Authentication verification is temporarily unavailable.',
      };
    }
    jwk = lookup.jwk;
  }
  if (!jwk) {
    return { ok: false, status: 401, error: 'Unknown signing key.' };
  }

  let validSig = false;
  try {
    const cryptoKey = await crypto.subtle.importKey(
      'jwk',
      jwk,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify'],
    );
    const signingInput = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
    const signature = base64UrlToUint8Array(parts[2]);
    validSig = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', cryptoKey, signature, signingInput);
  } catch {
    return { ok: false, status: 401, error: 'Token signature verification failed.' };
  }
  if (!validSig) {
    return { ok: false, status: 401, error: 'Invalid token signature.' };
  }

  const now = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  const expectedIssuer = `https://securetoken.google.com/${options.projectId}`;
  if (payload.iss !== expectedIssuer || payload.aud !== options.projectId) {
    return { ok: false, status: 401, error: 'Token issuer or audience mismatch.' };
  }
  if (typeof payload.sub !== 'string' || !ID_PATTERN.test(payload.sub)) {
    return { ok: false, status: 401, error: 'Invalid token subject.' };
  }
  if (typeof payload.exp !== 'number' || payload.exp <= now) {
    return { ok: false, status: 401, error: 'Token has expired.' };
  }
  if (typeof payload.iat !== 'number' || payload.iat > now + CLOCK_SKEW_SECONDS) {
    return { ok: false, status: 401, error: 'Invalid token issued-at time.' };
  }
  if (typeof payload.auth_time === 'number' && payload.auth_time > now + CLOCK_SKEW_SECONDS) {
    return { ok: false, status: 401, error: 'Invalid token auth_time.' };
  }
  if (payload.email_verified !== true) {
    return { ok: false, status: 403, error: 'Verified email is required for media operations.' };
  }

  return {
    ok: true,
    user: {
      uid: payload.sub,
      email: typeof payload.email === 'string' ? payload.email : null,
      emailVerified: true,
      token,
    },
  };
}

export type AdminCheckResult =
  | { ok: true; isAdmin: boolean }
  | { ok: false; reason: 'timeout' | 'upstream_error' };

/**
 * Checks whether the verified Firebase user is an admin without requiring IAM or Admin SDK.
 * Distinguishes genuine non-admin 404 responses from Firestore timeouts/outages so callers
 * can fail closed with 503 instead of misclassifying outages as permission denials.
 */
export async function checkIsAdminDetailed(
  user: VerifiedFirebaseUser,
  projectId: string,
  fetchImpl: typeof fetch = fetch,
  timeoutMs: number = FIRESTORE_AUTH_TIMEOUT_MS,
): Promise<AdminCheckResult> {
  if (!user.emailVerified) {
    return { ok: true, isAdmin: false };
  }
  if (user.email === BOOTSTRAPPED_OWNER_EMAIL) {
    return { ok: true, isAdmin: true };
  }
  if (!ID_PATTERN.test(user.uid)) {
    return { ok: true, isAdmin: false };
  }

  let response: Response;
  try {
    response = await fetchWithTimeout(
      fetchImpl,
      `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents/staffRoles/${encodeURIComponent(user.uid)}`,
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${user.token}` },
      },
      timeoutMs,
    );
  } catch (error) {
    return { ok: false, reason: isAbortOrTimeoutError(error) ? 'timeout' : 'upstream_error' };
  }

  if (response.status === 404) {
    return { ok: true, isAdmin: false };
  }
  if (!response.ok) {
    return { ok: false, reason: 'upstream_error' };
  }

  let doc: { fields?: { role?: { stringValue?: string } } };
  try {
    doc = (await response.json()) as { fields?: { role?: { stringValue?: string } } };
  } catch {
    return { ok: false, reason: 'upstream_error' };
  }
  const role = doc.fields?.role?.stringValue;
  return { ok: true, isAdmin: role === 'owner' || role === 'admin' };
}

/**
 * Boolean convenience wrapper (fails closed on upstream errors).
 */
export async function checkIsAdmin(
  user: VerifiedFirebaseUser,
  projectId: string,
  fetchImpl: typeof fetch = fetch,
  timeoutMs: number = FIRESTORE_AUTH_TIMEOUT_MS,
): Promise<boolean> {
  const result = await checkIsAdminDetailed(user, projectId, fetchImpl, timeoutMs);
  return result.ok && result.isAdmin;
}
