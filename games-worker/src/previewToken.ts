import { ID_PATTERN, MIN_PREVIEW_SECRET_LENGTH } from './config';

export interface PreviewTokenPayload {
  v: 1;
  gameId: string;
  buildId: string;
  iat: number;
  exp: number;
  jti: string;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i] ?? 0);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToBytes(input: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]+$/.test(input)) {
    throw new Error('Invalid base64url token segment.');
  }
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  if (secret.length < MIN_PREVIEW_SECRET_LENGTH) {
    throw new Error('Preview token secret is shorter than minimum required length.');
  }
  const encoded = new TextEncoder().encode(secret);
  return crypto.subtle.importKey('raw', encoded, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
}

function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  }
  return diff === 0;
}

export async function signPreviewToken(options: {
  secret: string;
  gameId: string;
  buildId: string;
  ttlSeconds: number;
  nowSeconds?: number;
  jti?: string;
}): Promise<{ token: string; expiresAt: number; jti: string }> {
  if (!ID_PATTERN.test(options.gameId) || !ID_PATTERN.test(options.buildId)) {
    throw new Error('Invalid gameId or buildId for preview token.');
  }
  if (!Number.isSafeInteger(options.ttlSeconds) || options.ttlSeconds < 1 || options.ttlSeconds > 3600) {
    throw new Error('Invalid preview token TTL.');
  }

  const now = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  const expiresAt = now + options.ttlSeconds;
  const payload: PreviewTokenPayload = {
    v: 1,
    gameId: options.gameId,
    buildId: options.buildId,
    iat: now,
    exp: expiresAt,
    jti: options.jti ?? crypto.randomUUID(),
  };

  const payloadB64 = bytesToBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const key = await importHmacKey(options.secret);
  const sigBuffer = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payloadB64));
  const sigB64 = bytesToBase64Url(new Uint8Array(sigBuffer));
  return { token: `${payloadB64}.${sigB64}`, expiresAt, jti: payload.jti };
}

export type VerifyPreviewTokenResult =
  | { ok: true; payload: PreviewTokenPayload }
  | { ok: false; reason: 'malformed' | 'invalid_signature' | 'expired' | 'invalid_payload' };

export async function verifyPreviewToken(options: {
  token: string;
  secret: string;
  nowSeconds?: number;
}): Promise<VerifyPreviewTokenResult> {
  if (options.secret.length < MIN_PREVIEW_SECRET_LENGTH) {
    return { ok: false, reason: 'invalid_signature' };
  }

  const dotIdx = options.token.indexOf('.');
  if (dotIdx <= 0 || dotIdx !== options.token.lastIndexOf('.') || dotIdx === options.token.length - 1) {
    return { ok: false, reason: 'malformed' };
  }

  const payloadB64 = options.token.slice(0, dotIdx);
  const sigB64 = options.token.slice(dotIdx + 1);

  let providedSig: Uint8Array<ArrayBuffer>;
  try {
    providedSig = base64UrlToBytes(sigB64);
  } catch {
    return { ok: false, reason: 'malformed' };
  }

  const key = await importHmacKey(options.secret);
  const expectedSigBuffer = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payloadB64));
  const expectedSig = new Uint8Array(expectedSigBuffer);

  if (!timingSafeEqual(expectedSig, providedSig)) {
    return { ok: false, reason: 'invalid_signature' };
  }

  let parsed: Partial<PreviewTokenPayload>;
  try {
    const rawBytes = base64UrlToBytes(payloadB64);
    parsed = JSON.parse(new TextDecoder().decode(rawBytes)) as Partial<PreviewTokenPayload>;
  } catch {
    return { ok: false, reason: 'malformed' };
  }

  if (
    parsed.v !== 1 ||
    typeof parsed.gameId !== 'string' ||
    !ID_PATTERN.test(parsed.gameId) ||
    typeof parsed.buildId !== 'string' ||
    !ID_PATTERN.test(parsed.buildId) ||
    typeof parsed.jti !== 'string' ||
    parsed.jti.length === 0 ||
    typeof parsed.iat !== 'number' ||
    !Number.isSafeInteger(parsed.iat) ||
    typeof parsed.exp !== 'number' ||
    !Number.isSafeInteger(parsed.exp)
  ) {
    return { ok: false, reason: 'invalid_payload' };
  }

  const now = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (parsed.exp <= now || parsed.iat > now + 60) {
    return { ok: false, reason: 'expired' };
  }

  return { ok: true, payload: parsed as PreviewTokenPayload };
}
