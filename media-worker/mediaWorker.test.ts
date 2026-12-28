import { createHash } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  buildServerPublicId,
  buildSignedUploadParams,
  CLOUDINARY_PUBLIC_ID_PATTERN,
  isOwnedPublicId,
  MAX_IMAGE_BYTES,
} from './src/cloudinary';
import { handleMediaRequest, parseAllowedOrigins } from './src/router';
import type { D1DatabaseLike, D1PreparedStatementLike, MediaWorkerEnv } from './src/types';
import { CLOUDINARY_PUBLIC_ID_PATTERN as APP_PUBLIC_ID_PATTERN } from '../src/lib/firebase/validation';

const PROJECT_ID = 'slayer-studio-arcade';
const ALLOWED_ORIGIN = 'https://demon78-png.github.io';
const TEST_NOW_SEC = 1_766_900_000;
const TEST_NOW_MS = TEST_NOW_SEC * 1000;

function base64Url(input: ArrayBuffer | Uint8Array | string): string {
  const buf =
    typeof input === 'string'
      ? Buffer.from(input, 'utf8')
      : Buffer.from(input instanceof Uint8Array ? input : new Uint8Array(input));
  return buf.toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

class InMemoryD1Mock implements D1DatabaseLike {
  quotas = new Map<string, { day_utc: string; count: number; updated_at: number }>();
  nonces = new Map<
    string,
    { owner_uid: string; purpose: string; expires_at: number; consumed_at: number | null }
  >();
  audits: Array<{ action: string; outcome: string; public_id: string; actor_uid: string }> = [];

  prepare(query: string): D1PreparedStatementLike {
    const db = this;
    const makeStmt = (bound: unknown[]): D1PreparedStatementLike => ({
      bind(...values: unknown[]) {
        return makeStmt(values);
      },
      async first<T>() {
        return null as T | null;
      },
      async run() {
        if (query.includes('INTO upload_quotas')) {
          const [bucketKey, dayUtc, now, limit] = bound as [string, string, number, number];
          const existing = db.quotas.get(bucketKey);
          if (!existing) {
            db.quotas.set(bucketKey, { day_utc: dayUtc, count: 1, updated_at: now });
            return { success: true, meta: { changes: 1 } };
          }
          if (existing.count < limit) {
            existing.count += 1;
            existing.updated_at = now;
            return { success: true, meta: { changes: 1 } };
          }
          return { success: true, meta: { changes: 0 } };
        }
        if (query.includes('INTO upload_nonces')) {
          const [publicId, ownerUid, purpose, expiresAt] = bound as [
            string,
            string,
            string,
            number,
          ];
          db.nonces.set(publicId, {
            owner_uid: ownerUid,
            purpose,
            expires_at: expiresAt,
            consumed_at: null,
          });
          return { success: true, meta: { changes: 1 } };
        }
        if (query.includes('UPDATE upload_nonces')) {
          const [now, publicId, ownerUid] = bound as [number, string, string];
          const row = db.nonces.get(publicId);
          if (row && row.owner_uid === ownerUid && row.consumed_at === null && row.expires_at >= now) {
            row.consumed_at = now;
            return { success: true, meta: { changes: 1 } };
          }
          return { success: true, meta: { changes: 0 } };
        }
        if (query.includes('INTO media_audit')) {
          const [, actorUid, action, , publicId, outcome] = bound as [
            string,
            string,
            string,
            string | null,
            string,
            string,
          ];
          db.audits.push({ action, outcome, public_id: publicId, actor_uid: actorUid });
          return { success: true, meta: { changes: 1 } };
        }
        throw new Error(`Unhandled mock D1 query: ${query}`);
      },
    });
    return makeStmt([]);
  }
}

let signingKey: CryptoKey;
let publicJwk: JsonWebKey;

beforeAll(async () => {
  const pair = (await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair;
  signingKey = pair.privateKey;
  publicJwk = (await crypto.subtle.exportKey('jwk', pair.publicKey)) as JsonWebKey;
});

async function makeJwt(overrides: Record<string, unknown> = {}, tamper = false): Promise<string> {
  const header = base64Url(JSON.stringify({ alg: 'RS256', kid: 'test-kid-1', typ: 'JWT' }));
  const payloadObj = {
    iss: `https://securetoken.google.com/${PROJECT_ID}`,
    aud: PROJECT_ID,
    sub: 'player_1',
    email: 'player1@example.com',
    email_verified: true,
    iat: TEST_NOW_SEC - 10,
    auth_time: TEST_NOW_SEC - 10,
    exp: TEST_NOW_SEC + 3600,
    ...overrides,
  };
  const payload = base64Url(JSON.stringify(payloadObj));
  const sig = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    signingKey,
    new TextEncoder().encode(`${header}.${payload}`),
  );
  const sigBytes = new Uint8Array(sig);
  if (tamper) {
    sigBytes[0] = (sigBytes[0] ?? 0) ^ 0xff;
  }
  return `${header}.${payload}.${base64Url(sigBytes)}`;
}

function makeEnv(overrides: Partial<MediaWorkerEnv> = {}): MediaWorkerEnv {
  return {
    FIREBASE_PROJECT_ID: PROJECT_ID,
    ALLOWED_ORIGINS: ALLOWED_ORIGIN,
    UPLOADS_ENABLED: 'true',
    CLOUDINARY_CLOUD_NAME: 'test-cloud',
    CLOUDINARY_API_KEY: '1234567890',
    CLOUDINARY_API_SECRET: 'super-secret-test-value',
    MAX_GLOBAL_DAILY_UPLOADS: '10',
    MAX_USER_DAILY_UPLOADS: '5',
    MAX_GLOBAL_DAILY_DELETES: '10',
    MAX_USER_DAILY_DELETES: '5',
    MEDIA_DB: new InMemoryD1Mock(),
    ...overrides,
  };
}

function makeRequest(
  path: string,
  body: Record<string, unknown>,
  options: { token?: string; origin?: string; method?: string } = {},
): Request {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (options.origin !== undefined) {
    if (options.origin) headers.Origin = options.origin;
  } else {
    headers.Origin = ALLOWED_ORIGIN;
  }
  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }
  return new Request(`https://media-worker.example${path}`, {
    method: options.method ?? 'POST',
    headers,
    ...(options.method === 'GET' || options.method === 'OPTIONS'
      ? {}
      : { body: JSON.stringify(body) }),
  });
}

describe('M11.2 Media Worker — Security & Zero-Budget Guardrails', () => {
  it('keeps Cloudinary public_id pattern synchronized with src/lib/firebase/validation.ts', () => {
    expect(CLOUDINARY_PUBLIC_ID_PATTERN.source).toBe(APP_PUBLIC_ID_PATTERN.source);
  });

  it('strictly rejects wildcard origins and enforces CORS allowlist', async () => {
    const parsed = parseAllowedOrigins('https://*.pages.dev, https://demon78-png.github.io, http://evil.example');
    expect(Array.from(parsed)).toEqual([ALLOWED_ORIGIN]);

    const env = makeEnv();
    const badPreflight = await handleMediaRequest(
      makeRequest('/media/sign-upload', {}, { origin: 'https://evil.example', method: 'OPTIONS' }),
      env,
    );
    expect(badPreflight.status).toBe(403);
    expect(badPreflight.headers.get('Access-Control-Allow-Origin')).toBeNull();

    const okPreflight = await handleMediaRequest(
      makeRequest('/media/sign-upload', {}, { origin: ALLOWED_ORIGIN, method: 'OPTIONS' }),
      env,
    );
    expect(okPreflight.status).toBe(204);
    expect(okPreflight.headers.get('Access-Control-Allow-Origin')).toBe(ALLOWED_ORIGIN);
  });

  it('fails closed with 503 when UPLOADS_ENABLED is false', async () => {
    const env = makeEnv({ UPLOADS_ENABLED: 'false' });
    const res = await handleMediaRequest(
      makeRequest('/media/sign-upload', { purpose: 'avatar', contentType: 'image/webp', byteSize: 1024 }),
      env,
    );
    expect(res.status).toBe(503);
  });

  it('rejects invalid, wrong-project, expired, tampered, and unverified Firebase JWTs', async () => {
    const env = makeEnv();
    const deps = { getJwk: async () => publicJwk, nowMs: () => TEST_NOW_MS };

    const missing = await handleMediaRequest(
      makeRequest('/media/sign-upload', { purpose: 'avatar', contentType: 'image/webp', byteSize: 100 }),
      env,
      deps,
    );
    expect(missing.status).toBe(401);

    for (const bad of [
      await makeJwt({ aud: 'business-empire-c7e4b' }),
      await makeJwt({ iss: 'https://securetoken.google.com/business-empire-c7e4b' }),
      await makeJwt({ exp: TEST_NOW_SEC - 1 }),
      await makeJwt({}, true),
    ]) {
      const r = await handleMediaRequest(
        makeRequest(
          '/media/sign-upload',
          { purpose: 'avatar', contentType: 'image/webp', byteSize: 100 },
          { token: bad },
        ),
        env,
        deps,
      );
      expect(r.status).toBe(401);
    }

    const spoofedOwner = await makeJwt({
      email: 'danny2010qwert@gmail.com',
      email_verified: false,
    });
    const unvRes = await handleMediaRequest(
      makeRequest(
        '/media/sign-upload',
        { purpose: 'banner', contentType: 'image/webp', byteSize: 100 },
        { token: spoofedOwner },
      ),
      env,
      deps,
    );
    expect(unvRes.status).toBe(403);
  });

  it('signs only server-generated parameters and matches Cloudinary SHA-1 spec', async () => {
    const env = makeEnv();
    const deps = { getJwk: async () => publicJwk, nowMs: () => TEST_NOW_MS };
    const token = await makeJwt({ sub: 'player_42' });

    // Client tries to inject arbitrary public_id / overwrite / folder -> 400
    const injection = await handleMediaRequest(
      makeRequest(
        '/media/sign-upload',
        {
          purpose: 'avatar',
          contentType: 'image/webp',
          byteSize: 2048,
          public_id: 'slayer-arcade/banner/hijack',
          overwrite: 'true',
        },
        { token },
      ),
      env,
      deps,
    );
    expect(injection.status).toBe(400);

    // SVG and >5 MiB rejected
    const svg = await handleMediaRequest(
      makeRequest('/media/sign-upload', { purpose: 'avatar', contentType: 'image/svg+xml', byteSize: 100 }, { token }),
      env,
      deps,
    );
    expect(svg.status).toBe(400);

    const tooBig = await handleMediaRequest(
      makeRequest(
        '/media/sign-upload',
        { purpose: 'avatar', contentType: 'image/png', byteSize: MAX_IMAGE_BYTES + 1 },
        { token },
      ),
      env,
      deps,
    );
    expect(tooBig.status).toBe(400);

    // Valid avatar sign
    const ok = await handleMediaRequest(
      makeRequest('/media/sign-upload', { purpose: 'avatar', contentType: 'image/webp', byteSize: 4096 }, { token }),
      env,
      deps,
    );
    expect(ok.status).toBe(200);
    const data = (await ok.json()) as { publicId: string; signature: string; timestamp: number; overwrite: string; allowedFormats: string };
    expect(data.publicId.startsWith('slayer-arcade/avatars/player_42/')).toBe(true);
    expect(data.overwrite).toBe('false');
    expect(data.allowedFormats).toBe('png,jpg,jpeg,webp');
    expect(JSON.stringify(data)).not.toContain(env.CLOUDINARY_API_SECRET);

    const expectedString =
      `allowed_formats=png,jpg,jpeg,webp&overwrite=false&public_id=${data.publicId}&timestamp=${data.timestamp}&type=upload${env.CLOUDINARY_API_SECRET}`;
    const expectedSig = createHash('sha1').update(expectedString).digest('hex');
    expect(data.signature).toBe(expectedSig);

    const directCheck = await buildSignedUploadParams({
      cloudName: env.CLOUDINARY_CLOUD_NAME,
      apiKey: env.CLOUDINARY_API_KEY,
      apiSecret: env.CLOUDINARY_API_SECRET,
      publicId: buildServerPublicId({ purpose: 'avatar', uid: 'player_42', uuid: 'abc123' }),
      nowSeconds: TEST_NOW_SEC,
    });
    expect(directCheck.publicId).toBe('slayer-arcade/avatars/player_42/abc123');
  });

  it('enforces admin RBAC for banner and game assets via owner email or Firestore staffRoles', async () => {
    const env = makeEnv();
    const playerToken = await makeJwt({ sub: 'regular_user', email: 'reg@example.com' });
    const ownerToken = await makeJwt({ sub: 'owner_uid', email: 'danny2010qwert@gmail.com' });
    const staffToken = await makeJwt({ sub: 'staff_uid', email: 'staff@example.com' });

    const mockFetch: typeof fetch = async (input) => {
      const u = String(input);
      if (u.includes('/staffRoles/staff_uid')) {
        return new Response(JSON.stringify({ fields: { role: { stringValue: 'admin' } } }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    };
    const deps = { getJwk: async () => publicJwk, nowMs: () => TEST_NOW_MS, fetchImpl: mockFetch };

    expect(
      (
        await handleMediaRequest(
          makeRequest('/media/sign-upload', { purpose: 'banner', contentType: 'image/png', byteSize: 500 }, { token: playerToken }),
          env,
          deps,
        )
      ).status,
    ).toBe(403);

    expect(
      (
        await handleMediaRequest(
          makeRequest('/media/sign-upload', { purpose: 'banner', contentType: 'image/png', byteSize: 500 }, { token: ownerToken }),
          env,
          deps,
        )
      ).status,
    ).toBe(200);

    expect(
      (
        await handleMediaRequest(
          makeRequest(
            '/media/sign-upload',
            { purpose: 'game_screenshot', gameId: 'snake-game', contentType: 'image/jpeg', byteSize: 500 },
            { token: staffToken },
          ),
          env,
          deps,
        )
      ).status,
    ).toBe(200);
  });

  it('enforces persistent D1 per-user and global daily rate limits', async () => {
    const env = makeEnv({ MAX_USER_DAILY_UPLOADS: '2', MAX_GLOBAL_DAILY_UPLOADS: '3' });
    const deps = { getJwk: async () => publicJwk, nowMs: () => TEST_NOW_MS };
    const u1 = await makeJwt({ sub: 'u1' });
    const u2 = await makeJwt({ sub: 'u2' });

    expect(
      (await handleMediaRequest(makeRequest('/media/sign-upload', { purpose: 'avatar', contentType: 'image/png', byteSize: 100 }, { token: u1 }), env, deps)).status,
    ).toBe(200);
    expect(
      (await handleMediaRequest(makeRequest('/media/sign-upload', { purpose: 'avatar', contentType: 'image/png', byteSize: 100 }, { token: u1 }), env, deps)).status,
    ).toBe(200);
    // Per-user limit (2) hit
    expect(
      (await handleMediaRequest(makeRequest('/media/sign-upload', { purpose: 'avatar', contentType: 'image/png', byteSize: 100 }, { token: u1 }), env, deps)).status,
    ).toBe(429);
    // User 2 gets 1 allowed (global count -> 3)
    expect(
      (await handleMediaRequest(makeRequest('/media/sign-upload', { purpose: 'avatar', contentType: 'image/png', byteSize: 100 }, { token: u2 }), env, deps)).status,
    ).toBe(200);
    // Global limit (3) hit
    expect(
      (await handleMediaRequest(makeRequest('/media/sign-upload', { purpose: 'avatar', contentType: 'image/png', byteSize: 100 }, { token: u2 }), env, deps)).status,
    ).toBe(429);
  });

  it('prevents nonce replay on /media/verify-upload and destroys oversized or non-image uploads', async () => {
    const env = makeEnv();
    const u1 = await makeJwt({ sub: 'u1' });
    const u2 = await makeJwt({ sub: 'u2' });
    let destroyedIds: string[] = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.includes('/image/destroy')) {
        const body = init?.body as URLSearchParams;
        destroyedIds.push(body.get('public_id') ?? '');
        return new Response(JSON.stringify({ result: 'ok' }), { status: 200 });
      }
      if (url.includes('oversized')) {
        return new Response(
          JSON.stringify({
            bytes: MAX_IMAGE_BYTES + 1024,
            format: 'webp',
            secure_url: 'https://res.cloudinary.com/test-cloud/image/upload/v1/x.webp',
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          bytes: 12000,
          format: 'webp',
          secure_url: 'https://res.cloudinary.com/test-cloud/image/upload/v1/ok.webp',
        }),
        { status: 200 },
      );
    };
    const deps = { getJwk: async () => publicJwk, nowMs: () => TEST_NOW_MS, fetchImpl: mockFetch };

    // Sign valid upload
    const signRes = await handleMediaRequest(
      makeRequest('/media/sign-upload', { purpose: 'avatar', contentType: 'image/webp', byteSize: 12000 }, { token: u1 }),
      env,
      deps,
    );
    const { publicId } = (await signRes.json()) as { publicId: string };

    // Wrong user cannot verify/consume u1's nonce
    expect(
      (await handleMediaRequest(makeRequest('/media/verify-upload', { publicId }, { token: u2 }), env, deps)).status,
    ).toBe(409);

    // First verify succeeds
    expect(
      (await handleMediaRequest(makeRequest('/media/verify-upload', { publicId }, { token: u1 }), env, deps)).status,
    ).toBe(200);

    // Replay rejected
    expect(
      (await handleMediaRequest(makeRequest('/media/verify-upload', { publicId }, { token: u1 }), env, deps)).status,
    ).toBe(409);

    // Oversized asset gets automatically destroyed and returns 422
    const badId = 'slayer-arcade/avatars/u1/oversized';
    (env.MEDIA_DB as InMemoryD1Mock).nonces.set(badId, {
      owner_uid: 'u1',
      purpose: 'avatar',
      expires_at: TEST_NOW_MS + 60_000,
      consumed_at: null,
    });
    const badVerify = await handleMediaRequest(
      makeRequest('/media/verify-upload', { publicId: badId }, { token: u1 }),
      env,
      deps,
    );
    expect(badVerify.status).toBe(422);
    expect(destroyedIds).toContain(badId);
  });

  it('enforces strict namespace ownership on /media/delete', async () => {
    expect(isOwnedPublicId('slayer-arcade/avatars/u1/abc', 'u1', false)).toBe(true);
    expect(isOwnedPublicId('slayer-arcade/avatars/u2/abc', 'u1', false)).toBe(false);
    expect(isOwnedPublicId('slayer-arcade/avatars/u2/abc', 'u1', true)).toBe(false);
    expect(isOwnedPublicId('slayer-arcade/banner/abc', 'u1', false)).toBe(false);
    expect(isOwnedPublicId('slayer-arcade/banner/abc', 'u1', true)).toBe(true);
    expect(isOwnedPublicId('slayer-arcade/games/snake/cover-1', 'u1', true)).toBe(true);
    expect(isOwnedPublicId('other-app/photo', 'u1', true)).toBe(false);

    const env = makeEnv();
    const u1 = await makeJwt({ sub: 'u1' });
    const mockFetch: typeof fetch = async (input) => {
      if (String(input).includes('/staffRoles/')) {
        return new Response('{}', { status: 404 });
      }
      return new Response(JSON.stringify({ result: 'ok' }), { status: 200 });
    };
    const deps = { getJwk: async () => publicJwk, nowMs: () => TEST_NOW_MS, fetchImpl: mockFetch };

    expect(
      (await handleMediaRequest(makeRequest('/media/delete', { publicId: 'slayer-arcade/avatars/u2/abc' }, { token: u1 }), env, deps)).status,
    ).toBe(403);
    expect(
      (await handleMediaRequest(makeRequest('/media/delete', { publicId: 'slayer-arcade/banner/abc' }, { token: u1 }), env, deps)).status,
    ).toBe(403);
    expect(
      (await handleMediaRequest(makeRequest('/media/delete', { publicId: 'slayer-arcade/avatars/u1/abc' }, { token: u1 }), env, deps)).status,
    ).toBe(200);
  });
});
