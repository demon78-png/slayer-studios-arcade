import { describe, expect, it, vi } from 'vitest';
import { AvatarConcurrencyConflictError } from '../player/avatarTransaction';
import {
  createMediaUploadClient,
  getMediaWorkerConfig,
  mapWorkerHttpError,
  MediaUploadError,
  type SignedUploadPayload,
} from './mediaUploadService';

const WORKER_URL = 'https://slayer-media.example.workers.dev';
const CLOUD_NAME = 'slayer-test';
const UID = 'user_alpha';
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);

function makePngFile(name = 'avatar.png'): File {
  return new File([PNG_BYTES], name, { type: 'image/png' });
}

function makeSignedPayload(overrides: Partial<SignedUploadPayload> = {}): SignedUploadPayload {
  return {
    cloudName: CLOUD_NAME,
    apiKey: '123456789012345',
    uploadUrl: `https://api.cloudinary.com/v1_1/${CLOUD_NAME}/image/upload`,
    publicId: `slayer-arcade/avatars/${UID}/nonce123`,
    timestamp: 1_766_900_000,
    signature: 'a'.repeat(40),
    allowedFormats: 'png,jpg,jpeg,webp',
    overwrite: 'false',
    type: 'upload',
    maxClientBytes: 5 * 1024 * 1024,
    expiresAt: 1_766_900_300_000,
    ...overrides,
  };
}

describe('mediaUploadService', () => {
  it('validates optional VITE_MEDIA_WORKER_URL strictly', () => {
    expect(getMediaWorkerConfig('')).toMatchObject({ configured: false });
    expect(getMediaWorkerConfig(undefined)).toMatchObject({ configured: false });
    expect(getMediaWorkerConfig('http://insecure.example.com')).toMatchObject({ configured: false });
    expect(getMediaWorkerConfig('https://*.workers.dev')).toMatchObject({ configured: false });
    expect(getMediaWorkerConfig('https://worker.example.com?x=1')).toMatchObject({ configured: false });
    expect(getMediaWorkerConfig('http://localhost:8787/')).toEqual({
      configured: true,
      baseUrl: 'http://localhost:8787',
    });
    expect(getMediaWorkerConfig(`${WORKER_URL}/`)).toEqual({
      configured: true,
      baseUrl: WORKER_URL,
    });
  });

  it('fails cleanly when Worker URL is unconfigured without calling fetch', async () => {
    const fetchSpy = vi.fn<typeof fetch>();
    const client = createMediaUploadClient({
      workerBaseUrl: '',
      getIdToken: async () => 'fake-jwt',
      fetchImpl: fetchSpy,
      inspectDimensions: async () => ({ width: 512, height: 512 }),
    });

    expect(client.isConfigured()).toBe(false);
    await expect(
      client.replaceAvatarAsset({
        uid: UID,
        file: makePngFile(),
        previousPublicId: `slayer-arcade/avatars/${UID}/old1`,
        commitFirestore: async () => {},
      }),
    ).rejects.toMatchObject({ code: 'unconfigured', retryable: false });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('maps Worker HTTP error statuses to user-friendly non-leaking MediaUploadError codes', () => {
    expect(mapWorkerHttpError(400, 'Only PNG, JPEG, and WebP images are permitted.', 'sign')).toMatchObject({
      code: 'invalid_request',
      retryable: false,
    });
    expect(mapWorkerHttpError(401, 'Expired', 'sign')).toMatchObject({
      code: 'unauthenticated',
      retryable: false,
    });
    expect(mapWorkerHttpError(403, 'Verified email is required for media operations.', 'sign')).toMatchObject({
      code: 'forbidden',
      retryable: false,
    });
    expect(mapWorkerHttpError(409, 'Already used', 'verify')).toMatchObject({
      code: 'conflict',
      retryable: false,
    });
    expect(mapWorkerHttpError(429, 'Limit hit', 'sign')).toMatchObject({
      code: 'rate_limited',
      retryable: false,
    });
    expect(mapWorkerHttpError(503, 'Media operations are temporarily disabled.', 'sign')).toMatchObject({
      code: 'uploads_disabled',
      retryable: false,
    });
    expect(mapWorkerHttpError(503, 'Temporary media verification error. Please retry.', 'verify')).toMatchObject({
      code: 'service_unavailable',
      retryable: true,
    });
    expect(mapWorkerHttpError(503, 'Media operations are temporarily disabled.', 'verify')).toMatchObject({
      code: 'uploads_disabled',
      retryable: false,
    });
  });

  it('executes the exact 5-step replace lifecycle with zero secrets and deletes old owned asset post-commit', async () => {
    const calls: string[] = [];
    let uploadedFormData: FormData | null = null;
    const signed = makeSignedPayload();
    const oldId = `slayer-arcade/avatars/${UID}/previous1`;
    const verifiedUrl = `https://res.cloudinary.com/${CLOUD_NAME}/image/upload/v1/${signed.publicId}.png`;

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url === `${WORKER_URL}/media/sign-upload`) {
        calls.push('sign');
        expect(init?.headers).toMatchObject({ Authorization: 'Bearer id-token-123' });
        return new Response(JSON.stringify(signed), { status: 200 });
      }
      if (url === signed.uploadUrl) {
        calls.push('upload');
        uploadedFormData = init?.body as FormData;
        return new Response(JSON.stringify({ public_id: signed.publicId }), { status: 200 });
      }
      if (url === `${WORKER_URL}/media/verify-upload`) {
        calls.push('verify');
        return new Response(
          JSON.stringify({
            ok: true,
            publicId: signed.publicId,
            secureUrl: verifiedUrl,
            bytes: PNG_BYTES.byteLength,
            format: 'png',
          }),
          { status: 200 },
        );
      }
      if (url === `${WORKER_URL}/media/delete`) {
        calls.push('delete');
        const body = JSON.parse(String(init?.body)) as { publicId: string };
        expect(body.publicId).toBe(oldId);
        return new Response(JSON.stringify({ ok: true, result: 'ok' }), { status: 200 });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    };

    const client = createMediaUploadClient({
      workerBaseUrl: WORKER_URL,
      getIdToken: async () => 'id-token-123',
      fetchImpl: mockFetch,
      nowMs: () => 1_766_900_010_000,
      inspectDimensions: async () => ({ width: 512, height: 512 }),
      retryDelayMs: 0,
    });

    const result = await client.replaceAvatarAsset({
      uid: UID,
      file: makePngFile(),
      previousPublicId: oldId,
      commitFirestore: async (next) => {
        calls.push('commit');
        expect(next).toEqual({
          avatarUrl: verifiedUrl,
          profilePicturePublicId: signed.publicId,
        });
      },
    });

    expect(calls).toEqual(['sign', 'upload', 'verify', 'commit', 'delete']);
    expect(result).toEqual({
      avatarUrl: verifiedUrl,
      profilePicturePublicId: signed.publicId,
      warnings: [],
      cleanupWarning: null,
    });
    expect(uploadedFormData).not.toBeNull();
    expect(uploadedFormData!.get('api_secret')).toBeNull();
    expect(uploadedFormData!.get('overwrite')).toBe('false');
    expect(uploadedFormData!.get('public_id')).toBe(signed.publicId);
  });

  it('never deletes previous avatar when upload, verify, or Firestore commit fails and cleans up only orphaned uploads on commit failure', async () => {
    const signed = makeSignedPayload();
    const oldId = `slayer-arcade/avatars/${UID}/keepme`;

    for (const failStage of ['upload', 'verify', 'commit'] as const) {
      const deletedIds: string[] = [];
      const mockFetch: typeof fetch = async (input, init) => {
        const url = String(input);
        if (url.endsWith('/media/sign-upload')) {
          return new Response(JSON.stringify(signed), { status: 200 });
        }
        if (url === signed.uploadUrl) {
          return failStage === 'upload'
            ? new Response('bad', { status: 500 })
            : new Response('{}', { status: 200 });
        }
        if (url.endsWith('/media/verify-upload')) {
          return failStage === 'verify'
            ? new Response(JSON.stringify({ error: 'Verification failed' }), { status: 422 })
            : new Response(
                JSON.stringify({
                  ok: true,
                  publicId: signed.publicId,
                  secureUrl: `https://res.cloudinary.com/${CLOUD_NAME}/image/upload/v1/ok.png`,
                  bytes: PNG_BYTES.byteLength,
                  format: 'png',
                }),
                { status: 200 },
              );
        }
        if (url.endsWith('/media/delete')) {
          const body = JSON.parse(String(init?.body)) as { publicId: string };
          deletedIds.push(body.publicId);
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        throw new Error(`Unexpected URL: ${url}`);
      };

      const client = createMediaUploadClient({
        workerBaseUrl: WORKER_URL,
        getIdToken: async () => 'token',
        fetchImpl: mockFetch,
        inspectDimensions: async () => ({ width: 512, height: 512 }),
        retryDelayMs: 0,
      });

      await expect(
        client.replaceAvatarAsset({
          uid: UID,
          file: makePngFile(),
          previousPublicId: oldId,
          commitFirestore: async () => {
            if (failStage === 'commit') throw new Error('Firestore write failed');
          },
        }),
      ).rejects.toThrow();

      expect(deletedIds).not.toContain(oldId);
      if (failStage === 'commit') {
        expect(deletedIds).toEqual([signed.publicId]);
      } else {
        expect(deletedIds).toEqual([]);
      }
    }
  });

  it('retries verify-upload ONCE only on explicit transient 503 and never on ambiguous network errors or disabled 503', async () => {
    const publicId = `slayer-arcade/avatars/${UID}/retry1`;
    const verifiedUrl = `https://res.cloudinary.com/${CLOUD_NAME}/image/upload/v1/ok.png`;

    // Case 1: Worker explicit transient 503 -> 1 retry succeeds
    let transientCalls = 0;
    const transientClient = createMediaUploadClient({
      workerBaseUrl: WORKER_URL,
      getIdToken: async () => 'token',
      nowMs: () => 1_766_900_010_000,
      retryDelayMs: 0,
      fetchImpl: async () => {
        transientCalls += 1;
        if (transientCalls === 1) {
          return new Response(
            JSON.stringify({ error: 'Temporary media verification error. Please retry.' }),
            { status: 503 },
          );
        }
        return new Response(
          JSON.stringify({
            ok: true,
            publicId,
            secureUrl: verifiedUrl,
            bytes: 1200,
            format: 'png',
          }),
          { status: 200 },
        );
      },
    });
    const verified = await transientClient.verifyUpload(publicId, {
      expiresAt: 1_766_900_300_000,
      expectedCloudName: CLOUD_NAME,
    });
    expect(verified.secureUrl).toBe(verifiedUrl);
    expect(transientCalls).toBe(2);

    // Case 2: Ambiguous network failure -> NO blind retry
    let netCalls = 0;
    const netClient = createMediaUploadClient({
      workerBaseUrl: WORKER_URL,
      getIdToken: async () => 'token',
      nowMs: () => 1_766_900_010_000,
      retryDelayMs: 0,
      fetchImpl: async () => {
        netCalls += 1;
        throw new TypeError('Failed to fetch');
      },
    });
    await expect(
      netClient.verifyUpload(publicId, { expiresAt: 1_766_900_300_000 }),
    ).rejects.toMatchObject({ code: 'network_error', retryable: false });
    expect(netCalls).toBe(1);

    // Case 3: Disabled uploads 503 -> NO retry
    let disabledCalls = 0;
    const disabledClient = createMediaUploadClient({
      workerBaseUrl: WORKER_URL,
      getIdToken: async () => 'token',
      nowMs: () => 1_766_900_010_000,
      retryDelayMs: 0,
      fetchImpl: async () => {
        disabledCalls += 1;
        return new Response(
          JSON.stringify({ error: 'Media operations are temporarily disabled.' }),
          { status: 503 },
        );
      },
    });
    await expect(
      disabledClient.verifyUpload(publicId, { expiresAt: 1_766_900_300_000 }),
    ).rejects.toMatchObject({ code: 'uploads_disabled', retryable: false });
    expect(disabledCalls).toBe(1);
  });

  it('refuses to delete non-owned or legacy assets and clears Firestore first on removeAvatarAsset', async () => {
    const calls: string[] = [];
    const client = createMediaUploadClient({
      workerBaseUrl: WORKER_URL,
      getIdToken: async () => 'token',
      fetchImpl: async () => {
        calls.push('delete');
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      },
    });

    await expect(
      client.deleteOwnedAvatar('slayer-arcade/avatars/other_user/x', UID),
    ).rejects.toBeInstanceOf(MediaUploadError);
    expect(calls).toEqual([]);

    // Removing a legacy Google avatar clears Firestore without calling /media/delete
    const legacyRemove = await client.removeAvatarAsset({
      uid: UID,
      previousPublicId: null,
      commitFirestore: async (next) => {
        calls.push('commit');
        expect(next).toEqual({ avatarUrl: null, profilePicturePublicId: null });
      },
    });
    expect(legacyRemove.cleanupWarning).toBeNull();
    expect(calls).toEqual(['commit']);

    // Removing an owned Cloudinary avatar commits Firestore FIRST, then deletes
    calls.length = 0;
    const ownedRemove = await client.removeAvatarAsset({
      uid: UID,
      previousPublicId: `slayer-arcade/avatars/${UID}/old`,
      commitFirestore: async () => {
        calls.push('commit');
      },
    });
    expect(ownedRemove.cleanupWarning).toBeNull();
    expect(calls).toEqual(['commit', 'delete']);
  });

  it('handles concurrency conflicts on replace and remove without deleting active assets and reports orphan cleanup failures', async () => {
    const signed = makeSignedPayload({ publicId: `slayer-arcade/avatars/${UID}/orphan1` });
    const oldId = `slayer-arcade/avatars/${UID}/old1`;
    const activeWinnerId = `slayer-arcade/avatars/${UID}/winner1`;

    // Case 1: replace hits conflict AND orphan cleanup fails -> preserves conflict error + surfaces warning
    const deletedOnConflict: string[] = [];
    const warnings: string[] = [];
    const conflictClient = createMediaUploadClient({
      workerBaseUrl: WORKER_URL,
      getIdToken: async () => 'token',
      inspectDimensions: async () => ({ width: 512, height: 512 }),
      retryDelayMs: 0,
      fetchImpl: async (input, init) => {
        const url = String(input);
        if (url.endsWith('/media/sign-upload')) {
          return new Response(JSON.stringify(signed), { status: 200 });
        }
        if (url === signed.uploadUrl) {
          return new Response('{}', { status: 200 });
        }
        if (url.endsWith('/media/verify-upload')) {
          return new Response(
            JSON.stringify({
              ok: true,
              publicId: signed.publicId,
              secureUrl: `https://res.cloudinary.com/${CLOUD_NAME}/image/upload/v1/orphan.png`,
              bytes: PNG_BYTES.byteLength,
              format: 'png',
            }),
            { status: 200 },
          );
        }
        if (url.endsWith('/media/delete')) {
          const body = JSON.parse(String(init?.body)) as { publicId: string };
          deletedOnConflict.push(body.publicId);
          return new Response(JSON.stringify({ error: 'Cloudinary down' }), { status: 502 });
        }
        throw new Error(`Unexpected URL: ${url}`);
      },
    });

    await expect(
      conflictClient.replaceAvatarAsset({
        uid: UID,
        file: makePngFile(),
        previousPublicId: oldId,
        onOrphanCleanupWarning: (w) => warnings.push(w),
        commitFirestore: async () => {
          throw new AvatarConcurrencyConflictError('Updated in another tab.', {
            currentPrivatePublicId: activeWinnerId,
            currentPublicPublicId: activeWinnerId,
            currentPrivateAvatarUrl: 'https://res.cloudinary.com/slayer-test/image/upload/v1/w.png',
            currentPublicAvatarUrl: 'https://res.cloudinary.com/slayer-test/image/upload/v1/w.png',
            activePublicIds: [activeWinnerId],
          });
        },
      }),
    ).rejects.toMatchObject({
      code: 'conflict',
      status: 409,
      message: 'Updated in another tab.',
      orphanCleanupWarning: expect.stringContaining('unused upload could not be cleaned up'),
    });
    expect(deletedOnConflict).toEqual([signed.publicId]);
    expect(warnings).toHaveLength(1);

    // Case 2: activePublicIds contains the candidate orphan -> NEVER deletes it
    const activeProtectedDeletes: string[] = [];
    const protectedClient = createMediaUploadClient({
      workerBaseUrl: WORKER_URL,
      getIdToken: async () => 'token',
      inspectDimensions: async () => ({ width: 512, height: 512 }),
      retryDelayMs: 0,
      fetchImpl: async (input, init) => {
        const url = String(input);
        if (url.endsWith('/media/sign-upload')) {
          return new Response(JSON.stringify(signed), { status: 200 });
        }
        if (url === signed.uploadUrl) {
          return new Response('{}', { status: 200 });
        }
        if (url.endsWith('/media/verify-upload')) {
          return new Response(
            JSON.stringify({
              ok: true,
              publicId: signed.publicId,
              secureUrl: `https://res.cloudinary.com/${CLOUD_NAME}/image/upload/v1/orphan.png`,
              bytes: PNG_BYTES.byteLength,
              format: 'png',
            }),
            { status: 200 },
          );
        }
        if (url.endsWith('/media/delete')) {
          const body = JSON.parse(String(init?.body)) as { publicId: string };
          activeProtectedDeletes.push(body.publicId);
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        throw new Error(`Unexpected URL: ${url}`);
      },
    });
    await expect(
      protectedClient.replaceAvatarAsset({
        uid: UID,
        file: makePngFile(),
        previousPublicId: oldId,
        commitFirestore: async () => {
          throw new AvatarConcurrencyConflictError('Already active elsewhere.', {
            currentPrivatePublicId: signed.publicId,
            currentPublicPublicId: signed.publicId,
            currentPrivateAvatarUrl: 'https://res.cloudinary.com/slayer-test/image/upload/v1/orphan.png',
            currentPublicAvatarUrl: 'https://res.cloudinary.com/slayer-test/image/upload/v1/orphan.png',
            activePublicIds: [signed.publicId],
          });
        },
      }),
    ).rejects.toMatchObject({ code: 'conflict', status: 409 });
    expect(activeProtectedDeletes).toEqual([]);

    // Case 3: remove hits conflict -> NEVER deletes any asset
    const removeDeletes: string[] = [];
    const removeClient = createMediaUploadClient({
      workerBaseUrl: WORKER_URL,
      getIdToken: async () => 'token',
      fetchImpl: async () => {
        removeDeletes.push('delete');
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      },
    });
    await expect(
      removeClient.removeAvatarAsset({
        uid: UID,
        previousPublicId: oldId,
        commitFirestore: async () => {
          throw new AvatarConcurrencyConflictError('Conflict on remove.', {
            currentPrivatePublicId: activeWinnerId,
            currentPublicPublicId: activeWinnerId,
            currentPrivateAvatarUrl: null,
            currentPublicAvatarUrl: null,
            activePublicIds: [activeWinnerId],
          });
        },
      }),
    ).rejects.toMatchObject({ code: 'conflict', status: 409, message: 'Conflict on remove.' });
    expect(removeDeletes).toEqual([]);

    // Case 4: commit returns mismatched previousPublicId -> skips deleting stale ID
    const mismatchDeletes: string[] = [];
    const mismatchClient = createMediaUploadClient({
      workerBaseUrl: WORKER_URL,
      getIdToken: async () => 'token',
      fetchImpl: async () => {
        mismatchDeletes.push('delete');
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      },
    });
    const mismatchResult = await mismatchClient.removeAvatarAsset({
      uid: UID,
      previousPublicId: oldId,
      commitFirestore: async () => ({ previousPublicId: activeWinnerId }),
    });
    expect(mismatchResult.cleanupWarning).toBeNull();
    expect(mismatchDeletes).toEqual([]);
  });

  it('deduplicates concurrent deleteOwnedAvatar calls and allows explicit retry after failure', async () => {
    const targetId = `slayer-arcade/avatars/${UID}/dedupe1`;
    let attempts = 0;
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    const client = createMediaUploadClient({
      workerBaseUrl: WORKER_URL,
      getIdToken: async () => 'token',
      fetchImpl: async () => {
        attempts += 1;
        if (attempts === 1) {
          await firstGate;
          return new Response(JSON.stringify({ error: 'Temporary destroy failure' }), { status: 502 });
        }
        return new Response(JSON.stringify({ ok: true, result: 'ok' }), { status: 200 });
      },
    });

    const first = client.deleteOwnedAvatar(targetId, UID);
    const second = client.deleteOwnedAvatar(targetId, UID);
    releaseFirst();

    const [r1, r2] = await Promise.allSettled([first, second]);
    expect(r1.status).toBe('rejected');
    expect(r2.status).toBe('rejected');
    expect(attempts).toBe(1);

    // After failure settles, in-flight lock clears so an explicit retry succeeds
    await client.deleteOwnedAvatar(targetId, UID);
    expect(attempts).toBe(2);
  });
});
