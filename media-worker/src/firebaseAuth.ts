import { ID_PATTERN } from './cloudinary';
import type { VerifiedFirebaseUser } from './types';

const FIREBASE_JWK_URL =
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
const BOOTSTRAPPED_OWNER_EMAIL = 'danny2010qwert@gmail.com';
const CLOCK_SKEW_SECONDS = 60;
export const JWK_REFRESH_COOLDOWN_MS = 30_000;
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

async function defaultGetFirebaseJwk(
  kid: string,
  fetchImpl: typeof fetch = fetch,
  nowMs: number = Date.now(),
): Promise<JwkKey | null> {
  if (cachedJwks && cachedJwks.expiresAtMs > nowMs) {
    const hit = cachedJwks.keys.get(kid);
    if (hit) return hit;
  }

  const negExpiry = unknownKids.get(kid);
  if (negExpiry !== undefined) {
    if (negExpiry > nowMs) {
      return null;
    }
    unknownKids.delete(kid);
  }

  if (
    lastRefreshAttemptMs > 0 &&
    nowMs >= lastRefreshAttemptMs &&
    nowMs - lastRefreshAttemptMs < JWK_REFRESH_COOLDOWN_MS
  ) {
    rememberUnknownKid(kid, lastRefreshAttemptMs + JWK_REFRESH_COOLDOWN_MS);
    return null;
  }

  lastRefreshAttemptMs = nowMs;

  let response: Response;
  try {
    response = await fetchImpl(FIREBASE_JWK_URL);
  } catch {
    rememberUnknownKid(kid, nowMs + JWK_REFRESH_COOLDOWN_MS);
    return null;
  }
  if (!response.ok) {
    rememberUnknownKid(kid, nowMs + JWK_REFRESH_COOLDOWN_MS);
    return null;
  }

  const body = (await response.json()) as { keys?: JwkKey[] };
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
  return found;
}

export type VerifyTokenResult =
  | { ok: true; user: VerifiedFirebaseUser }
  | { ok: false; status: 401 | 403; error: string };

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
  const getJwk =
    options.getJwk ?? ((kid: string) => defaultGetFirebaseJwk(kid, options.fetchImpl, nowMsForJwk));
  const jwk = await getJwk(header.kid);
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

/**
 * Checks whether the verified Firebase user is an admin without requiring IAM or Admin SDK.
 * Matches firestore.rules: bootstrapped owner (verified email) or staffRoles/{uid} role in ['owner', 'admin']
 * queried with the user's own Bearer ID token.
 */
export async function checkIsAdmin(
  user: VerifiedFirebaseUser,
  projectId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  if (!user.emailVerified) {
    return false;
  }
  if (user.email === BOOTSTRAPPED_OWNER_EMAIL) {
    return true;
  }
  if (!ID_PATTERN.test(user.uid)) {
    return false;
  }
  try {
    const response = await fetchImpl(
      `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents/staffRoles/${encodeURIComponent(user.uid)}`,
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${user.token}` },
      },
    );
    if (!response.ok) {
      return false;
    }
    const doc = (await response.json()) as {
      fields?: { role?: { stringValue?: string } };
    };
    const role = doc.fields?.role?.stringValue;
    return role === 'owner' || role === 'admin';
  } catch {
    return false;
  }
}
