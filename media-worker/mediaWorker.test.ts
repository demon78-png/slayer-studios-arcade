import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  buildServerPublicId,
  buildSignedUploadParams,
  CLOUDINARY_DESTROY_TIMEOUT_MS,
  CLOUDINARY_METADATA_TIMEOUT_MS,
  CLOUDINARY_PUBLIC_ID_PATTERN,
  isOwnedPublicId,
  MAX_IMAGE_BYTES,
} from './src/cloudinary';
import {
  parseStrictDailyQuota,
  resolveAvatarUploadPolicy,
  validateWorkerConfig,
} from './src/config';
import {
  FIRESTORE_AUTH_TIMEOUT_MS,
  GOOGLE_JWK_TIMEOUT_MS,
  JWK_REFRESH_COOLDOWN_MS,
  resetJwkCacheForTesting,
} from './src/firebaseAuth';
import {
  doesCloudinaryUrlReferencePublicId,
  extractCloudinaryPublicIdFromUrl,
  FIRESTORE_REF_CHECK_TIMEOUT_MS,
} from './src/firestoreRefs';
import { handleMediaRequest, MAX_REQUEST_BODY_BYTES, parseAllowedOrigins } from './src/router';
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
        if (query.includes('FROM upload_nonces')) {
          const [publicId, ownerUid] = bound as [string, string];
          const row = db.nonces.get(publicId);
          if (!row || row.owner_uid !== ownerUid) {
            return null;
          }
          return {
            purpose: row.purpose,
            expires_at: row.expires_at,
            consumed_at: row.consumed_at,
          } as T;
        }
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
        if (query.includes('UPDATE upload_quotas')) {
          const [bucketKey, now] = bound as [string, number];
          const existing = db.quotas.get(bucketKey);
          if (existing && existing.count > 0) {
            existing.count -= 1;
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
        if (query.includes('SET consumed_at = NULL')) {
          const [publicId, ownerUid, claimedAt] = bound as [string, string, number];
          const row = db.nonces.get(publicId);
          if (row && row.owner_uid === ownerUid && row.consumed_at === claimedAt) {
            row.consumed_at = null;
            return { success: true, meta: { changes: 1 } };
          }
          return { success: true, meta: { changes: 0 } };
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

async function makeJwt(
  overrides: Record<string, unknown> = {},
  tamper = false,
  kid = 'test-kid-1',
): Promise<string> {
  const header = base64Url(JSON.stringify({ alg: 'RS256', kid, typ: 'JWT' }));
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
    AVATAR_UPLOAD_POLICY: 'verified_users',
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

  it('rejects oversized request bodies by Content-Length and streaming size with 413', async () => {
    const env = makeEnv();
    const deps = { getJwk: async () => publicJwk, nowMs: () => TEST_NOW_MS };
    const token = await makeJwt({ sub: 'u_big_body' });
    const hugePayload = JSON.stringify({
      purpose: 'avatar',
      contentType: 'image/webp',
      byteSize: 100,
      pad: 'x'.repeat(MAX_REQUEST_BODY_BYTES + 256),
    });

    const withHeader = new Request('https://media-worker.example/media/sign-upload', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Origin': ALLOWED_ORIGIN,
        'Authorization': `Bearer ${token}`,
        'Content-Length': String(hugePayload.length),
      },
      body: hugePayload,
    });
    expect((await handleMediaRequest(withHeader, env, deps)).status).toBe(413);

    // Streaming body without Content-Length header
    const chunkedStream = new ReadableStream<Uint8Array>({
      start(controller) {
        const bytes = new TextEncoder().encode(hugePayload);
        controller.enqueue(bytes.slice(0, 2048));
        controller.enqueue(bytes.slice(2048));
        controller.close();
      },
    });
    const withoutHeader = new Request('https://media-worker.example/media/sign-upload', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Origin': ALLOWED_ORIGIN,
        'Authorization': `Bearer ${token}`,
      },
      body: chunkedStream,
      // @ts-expect-error Node fetch requires duplex for streaming Request bodies.
      duplex: 'half',
    });
    expect((await handleMediaRequest(withoutHeader, env, deps)).status).toBe(413);
  });

  it('throttles unknown-kid JWK floods while allowing legitimate key rotation after cooldown', async () => {
    resetJwkCacheForTesting();
    let jwkFetchCount = 0;
    let activeKid = 'test-kid-1';

    const mockFetch: typeof fetch = async (input) => {
      if (String(input).includes('googleapis.com/service_accounts/v1/jwk')) {
        jwkFetchCount += 1;
        return new Response(
          JSON.stringify({ keys: [{ ...publicJwk, kid: activeKid }] }),
          { status: 200, headers: { 'Cache-Control': 'max-age=3600' } },
        );
      }
      return new Response('{}', { status: 404 });
    };

    const env = makeEnv();
    let nowMs = TEST_NOW_MS;
    const deps = { fetchImpl: mockFetch, nowMs: () => nowMs };

    // Initial valid request fetches JWK once
    const valid1 = await makeJwt({ sub: 'u_jwk' }, false, 'test-kid-1');
    expect(
      (await handleMediaRequest(makeRequest('/media/sign-upload', { purpose: 'avatar', contentType: 'image/webp', byteSize: 512 }, { token: valid1 }), env, deps)).status,
    ).toBe(200);
    expect(jwkFetchCount).toBe(1);

    // Flood 150 distinct unknown kids inside cooldown window -> 0 additional JWK fetches
    nowMs = TEST_NOW_MS + 5_000;
    for (let i = 0; i < 150; i++) {
      const badKidToken = await makeJwt({ sub: 'u_jwk' }, false, `attacker-kid-${i}`);
      const res = await handleMediaRequest(
        makeRequest('/media/sign-upload', { purpose: 'avatar', contentType: 'image/webp', byteSize: 512 }, { token: badKidToken }),
        env,
        deps,
      );
      expect(res.status).toBe(401);
    }
    expect(jwkFetchCount).toBe(1);

    // Legitimate rotation to test-kid-2 succeeds once cooldown elapses
    activeKid = 'test-kid-2';
    nowMs = TEST_NOW_MS + JWK_REFRESH_COOLDOWN_MS + 1_000;
    const rotated = await makeJwt({ sub: 'u_jwk' }, false, 'test-kid-2');
    expect(
      (await handleMediaRequest(makeRequest('/media/sign-upload', { purpose: 'avatar', contentType: 'image/webp', byteSize: 512 }, { token: rotated }), env, deps)).status,
    ).toBe(200);
    expect(jwkFetchCount).toBe(2);
    resetJwkCacheForTesting();
  });

  it('releases user quota when global quota rejects /media/sign-upload or /media/delete', async () => {
    const db = new InMemoryD1Mock();
    const env = makeEnv({
      MEDIA_DB: db,
      MAX_USER_DAILY_UPLOADS: '5',
      MAX_GLOBAL_DAILY_UPLOADS: '1',
      MAX_USER_DAILY_DELETES: '5',
      MAX_GLOBAL_DAILY_DELETES: '1',
    });
    const mockFetch: typeof fetch = async (input) => {
      if (String(input).includes('/image/destroy')) {
        return new Response(JSON.stringify({ result: 'ok' }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    };
    const deps = { getJwk: async () => publicJwk, nowMs: () => TEST_NOW_MS, fetchImpl: mockFetch };
    const u1 = await makeJwt({ sub: 'u1' });
    const u2 = await makeJwt({ sub: 'u2' });

    // u1 takes the single global upload slot
    expect(
      (await handleMediaRequest(makeRequest('/media/sign-upload', { purpose: 'avatar', contentType: 'image/webp', byteSize: 200 }, { token: u1 }), env, deps)).status,
    ).toBe(200);

    // u2 hits global upload cap -> 429, and u2's personal quota count must be rolled back to 0
    expect(
      (await handleMediaRequest(makeRequest('/media/sign-upload', { purpose: 'avatar', contentType: 'image/webp', byteSize: 200 }, { token: u2 }), env, deps)).status,
    ).toBe(429);
    const dayKey = new Date(TEST_NOW_MS).toISOString().slice(0, 10);
    expect(db.quotas.get(`upload:user:u2:${dayKey}`)?.count).toBe(0);

    // Same rollback guarantee for /media/delete
    expect(
      (await handleMediaRequest(makeRequest('/media/delete', { publicId: 'slayer-arcade/avatars/u1/a' }, { token: u1 }), env, deps)).status,
    ).toBe(200);
    expect(
      (await handleMediaRequest(makeRequest('/media/delete', { publicId: 'slayer-arcade/avatars/u2/b' }, { token: u2 }), env, deps)).status,
    ).toBe(429);
    expect(db.quotas.get(`delete:user:u2:${dayKey}`)?.count).toBe(0);
  });

  it('allows retries after transient Cloudinary failures while keeping permanent errors non-retryable', async () => {
    const env = makeEnv();
    const u1 = await makeJwt({ sub: 'u_retry' });
    let attempt = 0;

    const mockFetch: typeof fetch = async () => {
      attempt += 1;
      if (attempt === 1) throw new Error('Simulated network timeout');
      if (attempt === 2) return new Response('unavailable', { status: 503 });
      if (attempt === 3) return new Response('rate limited', { status: 429 });
      return new Response(
        JSON.stringify({
          bytes: 8000,
          format: 'webp',
          secure_url: 'https://res.cloudinary.com/test-cloud/image/upload/v1/ok.webp',
        }),
        { status: 200 },
      );
    };
    const deps = { getJwk: async () => publicJwk, nowMs: () => TEST_NOW_MS, fetchImpl: mockFetch };

    const signRes = await handleMediaRequest(
      makeRequest('/media/sign-upload', { purpose: 'avatar', contentType: 'image/webp', byteSize: 8000 }, { token: u1 }),
      env,
      deps,
    );
    const { publicId } = (await signRes.json()) as { publicId: string };

    // Three transient failures return 503 and release the nonce for retry
    expect((await handleMediaRequest(makeRequest('/media/verify-upload', { publicId }, { token: u1 }), env, deps)).status).toBe(503);
    expect((await handleMediaRequest(makeRequest('/media/verify-upload', { publicId }, { token: u1 }), env, deps)).status).toBe(503);
    expect((await handleMediaRequest(makeRequest('/media/verify-upload', { publicId }, { token: u1 }), env, deps)).status).toBe(503);

    // Fourth attempt succeeds and consumes the nonce permanently
    expect((await handleMediaRequest(makeRequest('/media/verify-upload', { publicId }, { token: u1 }), env, deps)).status).toBe(200);
    expect((await handleMediaRequest(makeRequest('/media/verify-upload', { publicId }, { token: u1 }), env, deps)).status).toBe(409);

    // Permanent 404 returns 422 and leaves the nonce consumed
    const permanentFetch: typeof fetch = async () => new Response('not found', { status: 404 });
    const signRes2 = await handleMediaRequest(
      makeRequest('/media/sign-upload', { purpose: 'avatar', contentType: 'image/webp', byteSize: 8000 }, { token: u1 }),
      env,
      { getJwk: async () => publicJwk, nowMs: () => TEST_NOW_MS, fetchImpl: permanentFetch },
    );
    const { publicId: missingId } = (await signRes2.json()) as { publicId: string };
    expect(
      (await handleMediaRequest(makeRequest('/media/verify-upload', { publicId: missingId }, { token: u1 }), env, { getJwk: async () => publicJwk, nowMs: () => TEST_NOW_MS, fetchImpl: permanentFetch })).status,
    ).toBe(422);
    expect(
      (await handleMediaRequest(makeRequest('/media/verify-upload', { publicId: missingId }, { token: u1 }), env, { getJwk: async () => publicJwk, nowMs: () => TEST_NOW_MS, fetchImpl: permanentFetch })).status,
    ).toBe(409);
  });

  it('allows only one request to win concurrent /media/verify-upload submissions', async () => {
    const env = makeEnv();
    const u1 = await makeJwt({ sub: 'u_race' });
    let cloudinaryCalls = 0;

    const mockFetch: typeof fetch = async () => {
      cloudinaryCalls += 1;
      await new Promise((resolve) => setTimeout(resolve, 10));
      return new Response(
        JSON.stringify({
          bytes: 5000,
          format: 'png',
          secure_url: 'https://res.cloudinary.com/test-cloud/image/upload/v1/race.png',
        }),
        { status: 200 },
      );
    };
    const deps = { getJwk: async () => publicJwk, nowMs: () => TEST_NOW_MS, fetchImpl: mockFetch };

    const signRes = await handleMediaRequest(
      makeRequest('/media/sign-upload', { purpose: 'avatar', contentType: 'image/png', byteSize: 5000 }, { token: u1 }),
      env,
      deps,
    );
    const { publicId } = (await signRes.json()) as { publicId: string };

    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        handleMediaRequest(makeRequest('/media/verify-upload', { publicId }, { token: u1 }), env, deps),
      ),
    );
    const statuses = results.map((r) => r.status).sort();
    expect(statuses).toEqual([200, 409, 409, 409, 409]);
    expect(cloudinaryCalls).toBe(1);
  });

  it('rejects /media/verify-upload if admin role is revoked after signing', async () => {
    const db = new InMemoryD1Mock();
    const env = makeEnv({ MEDIA_DB: db });
    const staffToken = await makeJwt({ sub: 'staff_demoted', email: 'staff@example.com' });
    let isCurrentlyAdmin = true;
    let cloudinaryVerifyCalled = false;

    const mockFetch: typeof fetch = async (input) => {
      const u = String(input);
      if (u.includes('/staffRoles/staff_demoted')) {
        return isCurrentlyAdmin
          ? new Response(JSON.stringify({ fields: { role: { stringValue: 'admin' } } }), { status: 200 })
          : new Response('{}', { status: 404 });
      }
      cloudinaryVerifyCalled = true;
      return new Response(
        JSON.stringify({
          bytes: 5000,
          format: 'webp',
          secure_url: 'https://res.cloudinary.com/test-cloud/image/upload/v1/banner.webp',
        }),
        { status: 200 },
      );
    };
    const deps = { getJwk: async () => publicJwk, nowMs: () => TEST_NOW_MS, fetchImpl: mockFetch };

    const signRes = await handleMediaRequest(
      makeRequest('/media/sign-upload', { purpose: 'banner', contentType: 'image/webp', byteSize: 5000 }, { token: staffToken }),
      env,
      deps,
    );
    expect(signRes.status).toBe(200);
    const { publicId } = (await signRes.json()) as { publicId: string };

    // Demote admin before verify-upload
    isCurrentlyAdmin = false;
    const verifyRes = await handleMediaRequest(
      makeRequest('/media/verify-upload', { publicId }, { token: staffToken }),
      env,
      deps,
    );
    expect(verifyRes.status).toBe(403);
    expect(cloudinaryVerifyCalled).toBe(false);
    expect(db.audits.some((a) => a.outcome === 'denied' && a.public_id === publicId)).toBe(true);
  });
});

describe('M11.4 Phase 3.1 — Active-Ref Protection, Pilot Policy, Timeouts & D1 Fail-Closed', () => {
  const quietDiagnostic = () => {};

  it('documents approved default outbound timeouts', () => {
    expect(GOOGLE_JWK_TIMEOUT_MS).toBe(4_000);
    expect(FIRESTORE_AUTH_TIMEOUT_MS).toBe(4_000);
    expect(FIRESTORE_REF_CHECK_TIMEOUT_MS).toBe(4_000);
    expect(CLOUDINARY_METADATA_TIMEOUT_MS).toBe(5_000);
    expect(CLOUDINARY_DESTROY_TIMEOUT_MS).toBe(6_000);
  });

  it('safely matches Cloudinary delivery URLs (transformed, versioned, extensions) and rejects collisions or malformed refs', () => {
    const target = 'slayer-arcade/avatars/u1/abc123';
    const cloud = 'test-cloud';

    const shouldMatch = [
      `https://res.cloudinary.com/${cloud}/image/upload/${target}`,
      `https://res.cloudinary.com/${cloud}/image/upload/${target}.png`,
      `https://res.cloudinary.com/${cloud}/image/upload/${target}.webp`,
      `https://res.cloudinary.com/${cloud}/image/upload/v1700000000/${target}.jpg`,
      `https://res.cloudinary.com/${cloud}/image/upload/c_fill,w_256,h_256,f_auto/v1700000000/${target}.avif`,
      `https://res.cloudinary.com/${cloud}/image/upload/c_fill,w_256/dpr_2.0/q_auto/${target}.jpeg`,
      `https://res.cloudinary.com/${cloud}/image/upload/t_avatar_thumb/v1/${target}.png?cb=1#frag`,
    ];
    for (const url of shouldMatch) {
      expect(doesCloudinaryUrlReferencePublicId(url, target, cloud)).toBe(true);
    }

    const shouldNotMatch = [
      `https://res.cloudinary.com/${cloud}/image/upload/v1/${target}4.png`,
      `https://res.cloudinary.com/${cloud}/image/upload/v1/${target}-other.webp`,
      `https://res.cloudinary.com/${cloud}/image/upload/v1/${target}/extra.png`,
      `https://res.cloudinary.com/${cloud}/image/upload/v1/other/${target}.png`,
      `https://res.cloudinary.com/${cloud}/image/upload/v1/${target}.png.exe`,
      `https://res.cloudinary.com/other-cloud/image/upload/v1/${target}.png`,
      `https://evil.example/${cloud}/image/upload/v1/${target}.png`,
      `http://res.cloudinary.com/${cloud}/image/upload/v1/${target}.png`,
      `https://res.cloudinary.com/${cloud}/raw/upload/v1/${target}.png`,
      `https://res.cloudinary.com/${cloud}/image/upload/v1/slayer-arcade%2Favatars%2Fu1%2Fabc123.png`,
      `https://res.cloudinary.com/${cloud}/image/upload/v1/%E0%A4%A.png`,
      `https://res.cloudinary.com/${cloud}/image/upload/v1/slayer-arcade/avatars/../avatars/u1/abc123.png`,
      '',
      'not-a-url',
      null,
      123,
    ];
    for (const url of shouldNotMatch) {
      expect(doesCloudinaryUrlReferencePublicId(url, target, cloud)).toBe(false);
    }

    expect(extractCloudinaryPublicIdFromUrl(`https://res.cloudinary.com/${cloud}/image/upload/v1/${target}.png`, cloud)).toBe(target);
  });

  it('enforces AVATAR_UPLOAD_POLICY = admins_only by default on sign/verify while allowing owner cleanup of inactive avatars', async () => {
    const db = new InMemoryD1Mock();
    const env = makeEnv({ MEDIA_DB: db, AVATAR_UPLOAD_POLICY: undefined });
    const playerToken = await makeJwt({ sub: 'regular_pilot', email: 'player@example.com' });
    const ownerToken = await makeJwt({ sub: 'owner_pilot', email: 'danny2010qwert@gmail.com' });
    const staffToken = await makeJwt({ sub: 'staff_pilot', email: 'staff@example.com' });
    let isStaffAdmin = true;
    const destroyedIds: string[] = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const u = String(input);
      if (u.includes('/staffRoles/staff_pilot')) {
        return isStaffAdmin
          ? new Response(JSON.stringify({ fields: { role: { stringValue: 'admin' } } }), { status: 200 })
          : new Response('{}', { status: 404 });
      }
      if (u.includes('/staffRoles/')) {
        return new Response('{}', { status: 404 });
      }
      if (u.includes('/documents/users/') || u.includes('/documents/publicProfiles/')) {
        return new Response('{}', { status: 404 });
      }
      if (u.includes('/image/destroy')) {
        const body = init?.body as URLSearchParams;
        destroyedIds.push(body.get('public_id') ?? '');
        return new Response(JSON.stringify({ result: 'ok' }), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          bytes: 2048,
          format: 'webp',
          secure_url: 'https://res.cloudinary.com/test-cloud/image/upload/v1/ok.webp',
        }),
        { status: 200 },
      );
    };
    const deps = {
      getJwk: async () => publicJwk,
      nowMs: () => TEST_NOW_MS,
      fetchImpl: mockFetch,
      onDiagnostic: quietDiagnostic,
    };

    // Missing policy defaults to admins_only: verified non-admin denied on avatar sign-upload
    const nonAdminSign = await handleMediaRequest(
      makeRequest('/media/sign-upload', { purpose: 'avatar', contentType: 'image/webp', byteSize: 2048 }, { token: playerToken }),
      env,
      deps,
    );
    expect(nonAdminSign.status).toBe(403);

    // Pre-seeded nonce for non-admin cannot be verified under admins_only
    const playerNonceId = 'slayer-arcade/avatars/regular_pilot/preseeded';
    db.nonces.set(playerNonceId, {
      owner_uid: 'regular_pilot',
      purpose: 'avatar',
      expires_at: TEST_NOW_MS + 60_000,
      consumed_at: null,
    });
    const nonAdminVerify = await handleMediaRequest(
      makeRequest('/media/verify-upload', { publicId: playerNonceId }, { token: playerToken }),
      env,
      deps,
    );
    expect(nonAdminVerify.status).toBe(403);

    // Admin avatar sign + verify succeed
    const adminSign = await handleMediaRequest(
      makeRequest('/media/sign-upload', { purpose: 'avatar', contentType: 'image/webp', byteSize: 2048 }, { token: ownerToken }),
      env,
      deps,
    );
    expect(adminSign.status).toBe(200);
    const { publicId: adminAvatarId } = (await adminSign.json()) as { publicId: string };
    const adminVerify = await handleMediaRequest(
      makeRequest('/media/verify-upload', { publicId: adminAvatarId }, { token: ownerToken }),
      env,
      deps,
    );
    expect(adminVerify.status).toBe(200);

    // Demoted staff admin cannot verify avatar under admins_only
    const staffSign = await handleMediaRequest(
      makeRequest('/media/sign-upload', { purpose: 'avatar', contentType: 'image/webp', byteSize: 2048 }, { token: staffToken }),
      env,
      deps,
    );
    expect(staffSign.status).toBe(200);
    const { publicId: staffAvatarId } = (await staffSign.json()) as { publicId: string };
    isStaffAdmin = false;
    const demotedVerify = await handleMediaRequest(
      makeRequest('/media/verify-upload', { publicId: staffAvatarId }, { token: staffToken }),
      env,
      deps,
    );
    expect(demotedVerify.status).toBe(403);

    // Owner CAN still clean up their own INACTIVE avatar during admins_only pilot
    const ownerCleanup = await handleMediaRequest(
      makeRequest('/media/delete', { publicId: playerNonceId }, { token: playerToken }),
      env,
      deps,
    );
    expect(ownerCleanup.status).toBe(200);
    expect(destroyedIds).toEqual([playerNonceId]);

    // Admin still CANNOT delete another user's avatar
    const crossAdminDelete = await handleMediaRequest(
      makeRequest('/media/delete', { publicId: 'slayer-arcade/avatars/someone_else/pic1' }, { token: ownerToken }),
      env,
      deps,
    );
    expect(crossAdminDelete.status).toBe(403);

    // Invalid policy fails closed with 503
    const badPolicyRes = await handleMediaRequest(
      makeRequest('/media/sign-upload', { purpose: 'avatar', contentType: 'image/webp', byteSize: 100 }, { token: ownerToken }),
      makeEnv({ AVATAR_UPLOAD_POLICY: 'everyone_yolo' }),
      deps,
    );
    expect(badPolicyRes.status).toBe(503);
  });

  it('blocks deletion of active private/public avatars, drifted profiles, active banners, and game media, and fails closed on Firestore errors', async () => {
    const ownerToken = await makeJwt({ sub: 'owner_u', email: 'danny2010qwert@gmail.com' });
    const playerToken = await makeJwt({ sub: 'u_ref', email: 'player@example.com' });
    const avatarId = 'slayer-arcade/avatars/u_ref/active1';
    const bannerId = 'slayer-arcade/banner/live_banner';
    const coverId = 'slayer-arcade/games/snake/cover-1';
    const shotId = 'slayer-arcade/games/snake/shot-2';

    const scenarios: Array<{
      name: string;
      token: string;
      publicId: string;
      mockFirestore: (url: string) => Response | Promise<Response>;
      expectedStatus: number;
      expectDestroy: boolean;
    }> = [
      {
        name: 'active in users/{uid} by profilePicturePublicId',
        token: playerToken,
        publicId: avatarId,
        mockFirestore: (url) =>
          url.includes('/documents/users/u_ref')
            ? new Response(JSON.stringify({ fields: { profilePicturePublicId: { stringValue: avatarId } } }), { status: 200 })
            : new Response('{}', { status: 404 }),
        expectedStatus: 409,
        expectDestroy: false,
      },
      {
        name: 'active in publicProfiles/{uid} by transformed URL only (profile drift)',
        token: playerToken,
        publicId: avatarId,
        mockFirestore: (url) =>
          url.includes('/documents/publicProfiles/u_ref')
            ? new Response(
                JSON.stringify({
                  fields: {
                    avatarUrl: {
                      stringValue: `https://res.cloudinary.com/test-cloud/image/upload/c_fill,w_256/v99/${avatarId}.webp`,
                    },
                  },
                }),
                { status: 200 },
              )
            : new Response('{}', { status: 404 }),
        expectedStatus: 409,
        expectDestroy: false,
      },
      {
        name: 'inactive avatar when both docs missing or point elsewhere',
        token: playerToken,
        publicId: avatarId,
        mockFirestore: (url) =>
          url.includes('/documents/users/u_ref')
            ? new Response(
                JSON.stringify({
                  fields: {
                    profilePicturePublicId: { stringValue: `${avatarId}_newer` },
                    photoUrl: { stringValue: `https://res.cloudinary.com/test-cloud/image/upload/v1/${avatarId}_newer.webp` },
                  },
                }),
                { status: 200 },
              )
            : new Response('{}', { status: 404 }),
        expectedStatus: 200,
        expectDestroy: true,
      },
      {
        name: 'Firestore 403 fails closed with 503 and zero destroy calls',
        token: playerToken,
        publicId: avatarId,
        mockFirestore: () => new Response('forbidden', { status: 403 }),
        expectedStatus: 503,
        expectDestroy: false,
      },
      {
        name: 'Firestore 500 fails closed with 503 and zero destroy calls',
        token: playerToken,
        publicId: avatarId,
        mockFirestore: () => new Response('boom', { status: 500 }),
        expectedStatus: 503,
        expectDestroy: false,
      },
      {
        name: 'Firestore timeout fails closed with 503 and zero destroy calls',
        token: playerToken,
        publicId: avatarId,
        mockFirestore: () => new Promise<Response>(() => {}),
        expectedStatus: 503,
        expectDestroy: false,
      },
      {
        name: 'active banner blocked with 409',
        token: ownerToken,
        publicId: bannerId,
        mockFirestore: (url) =>
          url.includes('/documents/studioSettings/appearance')
            ? new Response(JSON.stringify({ fields: { bannerPublicId: { stringValue: bannerId } } }), { status: 200 })
            : new Response('{}', { status: 404 }),
        expectedStatus: 409,
        expectDestroy: false,
      },
      {
        name: 'active game cover blocked with 409',
        token: ownerToken,
        publicId: coverId,
        mockFirestore: (url) =>
          url.includes('/documents/games/snake')
            ? new Response(JSON.stringify({ fields: { coverPublicId: { stringValue: coverId } } }), { status: 200 })
            : new Response('{}', { status: 404 }),
        expectedStatus: 409,
        expectDestroy: false,
      },
      {
        name: 'active game screenshot URL blocked with 409',
        token: ownerToken,
        publicId: shotId,
        mockFirestore: (url) =>
          url.includes('/documents/games/snake')
            ? new Response(
                JSON.stringify({
                  fields: {
                    screenshots: {
                      arrayValue: {
                        values: [
                          { stringValue: `https://res.cloudinary.com/test-cloud/image/upload/v2/${shotId}.png` },
                        ],
                      },
                    },
                  },
                }),
                { status: 200 },
              )
            : new Response('{}', { status: 404 }),
        expectedStatus: 409,
        expectDestroy: false,
      },
    ];

    for (const scenario of scenarios) {
      let destroyCalls = 0;
      const mockFetch: typeof fetch = async (input) => {
        const u = String(input);
        if (u.includes('/image/destroy')) {
          destroyCalls += 1;
          return new Response(JSON.stringify({ result: 'ok' }), { status: 200 });
        }
        return scenario.mockFirestore(u);
      };

      const res = await handleMediaRequest(
        makeRequest('/media/delete', { publicId: scenario.publicId }, { token: scenario.token }),
        makeEnv(),
        {
          getJwk: async () => publicJwk,
          nowMs: () => TEST_NOW_MS,
          fetchImpl: mockFetch,
          firestoreTimeoutMs: 20,
          onDiagnostic: quietDiagnostic,
        },
      );

      expect(res.status, scenario.name).toBe(scenario.expectedStatus);
      expect(destroyCalls, scenario.name).toBe(scenario.expectDestroy ? 1 : 0);
    }
  });

  it('fails closed with 503 on D1 read/write/quota/nonce errors and never bypasses guards or destroys assets', async () => {
    const token = await makeJwt({ sub: 'u_d1' });
    const failingDb: D1DatabaseLike = {
      prepare: () => ({
        bind() {
          return this;
        },
        async first() {
          throw new Error('D1 read unavailable');
        },
        async run() {
          throw new Error('D1 write unavailable');
        },
      }),
    };
    let destroyCalls = 0;
    const mockFetch: typeof fetch = async (input) => {
      if (String(input).includes('/image/destroy')) {
        destroyCalls += 1;
      }
      return new Response('{}', { status: 404 });
    };
    const deps = {
      getJwk: async () => publicJwk,
      nowMs: () => TEST_NOW_MS,
      fetchImpl: mockFetch,
      onDiagnostic: quietDiagnostic,
    };

    const signRes = await handleMediaRequest(
      makeRequest('/media/sign-upload', { purpose: 'avatar', contentType: 'image/webp', byteSize: 512 }, { token }),
      makeEnv({ MEDIA_DB: failingDb }),
      deps,
    );
    expect(signRes.status).toBe(503);

    const verifyRes = await handleMediaRequest(
      makeRequest('/media/verify-upload', { publicId: 'slayer-arcade/avatars/u_d1/abc' }, { token }),
      makeEnv({ MEDIA_DB: failingDb }),
      deps,
    );
    expect(verifyRes.status).toBe(503);

    const deleteRes = await handleMediaRequest(
      makeRequest('/media/delete', { publicId: 'slayer-arcade/avatars/u_d1/abc' }, { token }),
      makeEnv({ MEDIA_DB: failingDb }),
      deps,
    );
    expect(deleteRes.status).toBe(503);
    expect(destroyCalls).toBe(0);

    // Partial failure: quota works, nonce reservation throws -> rolls back quota and returns 503
    const partialDb = new InMemoryD1Mock();
    const origPrepare = partialDb.prepare.bind(partialDb);
    partialDb.prepare = (query: string) => {
      const stmt = origPrepare(query);
      if (query.includes('INTO upload_nonces')) {
        return {
          bind() {
            return this;
          },
          first: async () => null,
          run: async () => {
            throw new Error('nonce write failed');
          },
        };
      }
      return stmt;
    };
    const partialSign = await handleMediaRequest(
      makeRequest('/media/sign-upload', { purpose: 'avatar', contentType: 'image/webp', byteSize: 512 }, { token }),
      makeEnv({ MEDIA_DB: partialDb }),
      deps,
    );
    expect(partialSign.status).toBe(503);
    const dayKey = new Date(TEST_NOW_MS).toISOString().slice(0, 10);
    expect(partialDb.quotas.get(`upload:user:u_d1:${dayKey}`)?.count).toBe(0);
    expect(partialDb.quotas.get(`upload:global:${dayKey}`)?.count).toBe(0);
  });

  it('handles Google JWK, Cloudinary metadata, and Cloudinary destroy timeouts safely without unsafe retries', async () => {
    resetJwkCacheForTesting();
    const u1 = await makeJwt({ sub: 'u_timeout' }, false, 'timeout-kid-1');
    const depsBase = { nowMs: () => TEST_NOW_MS, onDiagnostic: quietDiagnostic };

    // 1. Google JWK timeout -> 503
    const jwkTimeoutRes = await handleMediaRequest(
      makeRequest('/media/sign-upload', { purpose: 'avatar', contentType: 'image/webp', byteSize: 512 }, { token: u1 }),
      makeEnv(),
      {
        ...depsBase,
        jwkTimeoutMs: 15,
        fetchImpl: () => new Promise<Response>(() => {}),
      },
    );
    expect(jwkTimeoutRes.status).toBe(503);
    resetJwkCacheForTesting();

    // 2. Cloudinary metadata timeout -> 503 and nonce claim released
    const db = new InMemoryD1Mock();
    const env = makeEnv({ MEDIA_DB: db });
    const signRes = await handleMediaRequest(
      makeRequest('/media/sign-upload', { purpose: 'avatar', contentType: 'image/webp', byteSize: 512 }, { token: u1 }),
      env,
      { ...depsBase, getJwk: async () => publicJwk },
    );
    const { publicId } = (await signRes.json()) as { publicId: string };
    const metaTimeoutRes = await handleMediaRequest(
      makeRequest('/media/verify-upload', { publicId }, { token: u1 }),
      env,
      {
        ...depsBase,
        getJwk: async () => publicJwk,
        cloudinaryMetadataTimeoutMs: 15,
        fetchImpl: () => new Promise<Response>(() => {}),
      },
    );
    expect(metaTimeoutRes.status).toBe(503);
    expect(db.nonces.get(publicId)?.consumed_at).toBeNull();

    // 3. Cloudinary destroy timeout -> 502 with standardized error and ONLY 1 attempt (no retry)
    let destroyAttempts = 0;
    const destroyTimeoutRes = await handleMediaRequest(
      makeRequest('/media/delete', { publicId }, { token: u1 }),
      env,
      {
        ...depsBase,
        getJwk: async () => publicJwk,
        cloudinaryDestroyTimeoutMs: 15,
        fetchImpl: (input) => {
          if (String(input).includes('/image/destroy')) {
            destroyAttempts += 1;
            return new Promise<Response>(() => {});
          }
          return Promise.resolve(new Response('{}', { status: 404 }));
        },
      },
    );
    expect(destroyTimeoutRes.status).toBe(502);
    expect(destroyAttempts).toBe(1);
    const destroyBody = (await destroyTimeoutRes.json()) as { ok: boolean; error: string; result: string };
    expect(destroyBody).toMatchObject({ ok: false, result: 'timeout' });
    expect(typeof destroyBody.error).toBe('string');
  });

  it('validates Worker config fail closed and keeps extra fields rejected on /media/verify-upload', async () => {
    expect(resolveAvatarUploadPolicy(undefined)).toEqual({ ok: true, policy: 'admins_only' });
    expect(resolveAvatarUploadPolicy('admins_only')).toEqual({ ok: true, policy: 'admins_only' });
    expect(resolveAvatarUploadPolicy('verified_users')).toEqual({ ok: true, policy: 'verified_users' });
    expect(resolveAvatarUploadPolicy('invalid')).toEqual({ ok: false, reason: 'invalid_avatar_upload_policy' });

    expect(parseStrictDailyQuota('0', 10).ok).toBe(false);
    expect(parseStrictDailyQuota('-5', 10).ok).toBe(false);
    expect(parseStrictDailyQuota('1.5', 10).ok).toBe(false);
    expect(parseStrictDailyQuota('999999', 10).ok).toBe(false);
    expect(parseStrictDailyQuota('20', 10)).toEqual({ ok: true, value: 20 });

    expect(validateWorkerConfig(makeEnv({ ALLOWED_ORIGINS: 'https://*.pages.dev' })).ok).toBe(false);
    expect(validateWorkerConfig(makeEnv({ CLOUDINARY_CLOUD_NAME: 'bad/cloud' })).ok).toBe(false);
    expect(validateWorkerConfig(makeEnv({ CLOUDINARY_API_SECRET: '' })).ok).toBe(false);
    expect(validateWorkerConfig(makeEnv({ MAX_GLOBAL_DAILY_UPLOADS: '0' })).ok).toBe(false);
    expect(validateWorkerConfig(makeEnv({ MAX_USER_DAILY_UPLOADS: '50', MAX_GLOBAL_DAILY_UPLOADS: '10' })).ok).toBe(true);
    expect(validateWorkerConfig(makeEnv({ MEDIA_DB: undefined as unknown as D1DatabaseLike })).ok).toBe(false);

    // Health check stays safe and never leaks secrets
    const healthRes = await handleMediaRequest(
      makeRequest('/health', {}, { method: 'GET' }),
      makeEnv({ UPLOADS_ENABLED: 'false' }),
    );
    expect(healthRes.status).toBe(200);
    const healthText = await healthRes.text();
    expect(JSON.parse(healthText)).toEqual({ ok: true, uploadsEnabled: false });
    expect(healthText).not.toContain('super-secret');

    // Wildcard ALLOWED_ORIGINS fails closed with 503 on POST
    const wildcardRes = await handleMediaRequest(
      makeRequest('/media/sign-upload', { purpose: 'avatar', contentType: 'image/webp', byteSize: 100 }),
      makeEnv({ ALLOWED_ORIGINS: 'https://*.pages.dev' }),
      { onDiagnostic: quietDiagnostic },
    );
    expect(wildcardRes.status).toBe(503);

    // Firestore staffRoles 500 returns 503 (not silent 403)
    const staffToken = await makeJwt({ sub: 'staff_err', email: 'staff@example.com' });
    const staffErrRes = await handleMediaRequest(
      makeRequest('/media/sign-upload', { purpose: 'banner', contentType: 'image/webp', byteSize: 100 }, { token: staffToken }),
      makeEnv(),
      {
        getJwk: async () => publicJwk,
        nowMs: () => TEST_NOW_MS,
        fetchImpl: async () => new Response('down', { status: 500 }),
        onDiagnostic: quietDiagnostic,
      },
    );
    expect(staffErrRes.status).toBe(503);

    // Extra stale fields rejected on /media/verify-upload
    const extraFieldsRes = await handleMediaRequest(
      makeRequest(
        '/media/verify-upload',
        { publicId: 'slayer-arcade/avatars/u1/a', secureUrl: 'https://res.cloudinary.com/x', bytes: 1, format: 'png' },
        { token: staffToken },
      ),
      makeEnv(),
      { getJwk: async () => publicJwk, nowMs: () => TEST_NOW_MS },
    );
    expect(extraFieldsRes.status).toBe(400);
  });

  it('keeps staging and production isolated, disabled, and free of secrets in wrangler.toml', () => {
    const toml = readFileSync(resolve(process.cwd(), 'media-worker/wrangler.toml'), 'utf8');
    expect(toml).toContain('[env.staging]');
    expect(toml).toContain('[env.production]');
    expect(toml).toContain('name = "slayer-arcade-media-worker-staging"');
    expect(toml).toContain('name = "slayer-arcade-media-worker-prod"');
    expect(toml).toContain('slayer-arcade-media-guard-staging');
    expect(toml).toContain('slayer-arcade-media-guard-prod');
    expect(toml).not.toContain('CLOUDINARY_API_SECRET');
    expect(toml).not.toMatch(/ALLOWED_ORIGINS\s*=\s*"[^"]*\*/);

    const stagingBlock = toml.slice(toml.indexOf('[env.staging]'), toml.indexOf('[env.production]'));
    const prodBlock = toml.slice(toml.indexOf('[env.production]'));

    expect(stagingBlock).toContain('UPLOADS_ENABLED = "false"');
    expect(stagingBlock).toContain('AVATAR_UPLOAD_POLICY = "admins_only"');
    expect(stagingBlock).toContain('MAX_GLOBAL_DAILY_UPLOADS = "20"');
    expect(stagingBlock).toContain('MAX_USER_DAILY_UPLOADS = "5"');
    expect(stagingBlock).toContain('MAX_GLOBAL_DAILY_DELETES = "30"');
    expect(stagingBlock).toContain('MAX_USER_DAILY_DELETES = "10"');

    expect(prodBlock).toContain('UPLOADS_ENABLED = "false"');
    expect(prodBlock).toContain('AVATAR_UPLOAD_POLICY = "admins_only"');
    expect(prodBlock).toContain('MAX_GLOBAL_DAILY_UPLOADS = "100"');
    expect(prodBlock).toContain('MAX_USER_DAILY_UPLOADS = "10"');
    expect(prodBlock).toContain('MAX_GLOBAL_DAILY_DELETES = "150"');
    expect(prodBlock).toContain('MAX_USER_DAILY_DELETES = "20"');
  });
});
