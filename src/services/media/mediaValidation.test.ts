import { describe, expect, it, vi } from 'vitest';
import {
  createTrackedObjectUrl,
  detectImageMimeFromBytes,
  evaluateAvatarDimensions,
  isOwnedAvatarPublicId,
  MAX_IMAGE_BYTES,
  MAX_IMAGE_DIMENSION_PX,
  validateAvatarFile,
  validateAvatarFileBasics,
} from './mediaValidation';

const PNG_HEADER = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
const JPEG_HEADER = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
const WEBP_HEADER = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
]);

function makeFile(name: string, type: string, bytes: Uint8Array): File {
  return new File([Uint8Array.from(bytes)], name, { type });
}

describe('mediaValidation', () => {
  it('detects PNG, JPEG, and WebP magic bytes and rejects non-image bytes', () => {
    expect(detectImageMimeFromBytes(PNG_HEADER)).toBe('image/png');
    expect(detectImageMimeFromBytes(JPEG_HEADER)).toBe('image/jpeg');
    expect(detectImageMimeFromBytes(WEBP_HEADER)).toBe('image/webp');
    expect(detectImageMimeFromBytes(new TextEncoder().encode('<svg></svg>'))).toBeNull();
    expect(detectImageMimeFromBytes(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]))).toBeNull();
  });

  it('rejects empty, oversized, unsupported, and extension-mismatched files', () => {
    expect(validateAvatarFileBasics({ name: 'a.png', type: 'image/png', size: 0 })).toMatchObject({
      ok: false,
      code: 'empty_file',
    });
    expect(
      validateAvatarFileBasics({ name: 'big.webp', type: 'image/webp', size: MAX_IMAGE_BYTES + 1 }),
    ).toMatchObject({ ok: false, code: 'file_too_large' });
    expect(
      validateAvatarFileBasics({ name: 'icon.svg', type: 'image/svg+xml', size: 512 }),
    ).toMatchObject({ ok: false, code: 'unsupported_format' });
    expect(
      validateAvatarFileBasics({ name: 'anim.gif', type: 'image/gif', size: 512 }),
    ).toMatchObject({ ok: false, code: 'unsupported_format' });
    expect(
      validateAvatarFileBasics({ name: 'doc.pdf', type: 'application/pdf', size: 512 }),
    ).toMatchObject({ ok: false, code: 'unsupported_format' });
    expect(
      validateAvatarFileBasics({ name: 'spoof.jpg', type: 'image/png', size: 512 }),
    ).toMatchObject({ ok: false, code: 'mime_mismatch' });
    expect(
      validateAvatarFileBasics({ name: 'ok.jpeg', type: 'image/jpeg', size: MAX_IMAGE_BYTES }),
    ).toEqual({ ok: true, contentType: 'image/jpeg' });
  });

  it('accepts valid PNG, JPEG, and WebP files with matching magic bytes and dimensions', async () => {
    const pngRes = await validateAvatarFile(makeFile('avatar.png', 'image/png', PNG_HEADER), {
      inspectDimensions: async () => ({ width: 512, height: 512 }),
    });
    expect(pngRes).toEqual({
      ok: true,
      contentType: 'image/png',
      byteSize: PNG_HEADER.byteLength,
      dimensions: { width: 512, height: 512 },
      warnings: [],
    });

    const jpgRes = await validateAvatarFile(makeFile('photo.jpg', 'image/jpeg', JPEG_HEADER), {
      inspectDimensions: async () => ({ width: 1024, height: 512 }),
    });
    expect(jpgRes.ok).toBe(true);
    if (jpgRes.ok) {
      expect(jpgRes.warnings.some((w) => w.includes('Non-square'))).toBe(true);
    }

    const webpRes = await validateAvatarFile(makeFile('tiny.webp', 'image/webp', WEBP_HEADER), {
      inspectDimensions: async () => ({ width: 128, height: 128 }),
    });
    expect(webpRes.ok).toBe(true);
    if (webpRes.ok) {
      expect(webpRes.warnings.some((w) => w.includes('256×256'))).toBe(true);
    }
  });

  it('rejects spoofed, corrupt, and over-dimensioned files', async () => {
    const spoofedSvg = makeFile(
      'fake.png',
      'image/png',
      new TextEncoder().encode('<svg onload="alert(1)"/>'),
    );
    expect(await validateAvatarFile(spoofedSvg)).toMatchObject({
      ok: false,
      code: 'corrupt_image',
    });

    const wrongMagic = makeFile('fake.png', 'image/png', JPEG_HEADER);
    expect(await validateAvatarFile(wrongMagic)).toMatchObject({
      ok: false,
      code: 'mime_mismatch',
    });

    const corruptDecode = await validateAvatarFile(makeFile('bad.png', 'image/png', PNG_HEADER), {
      inspectDimensions: async () => {
        throw new Error('decode failed');
      },
    });
    expect(corruptDecode).toMatchObject({ ok: false, code: 'corrupt_image' });

    expect(evaluateAvatarDimensions({ width: 0, height: 100 })).toMatchObject({
      ok: false,
      code: 'corrupt_image',
    });
    expect(
      evaluateAvatarDimensions({ width: MAX_IMAGE_DIMENSION_PX + 1, height: 512 }),
    ).toMatchObject({ ok: false, code: 'dimensions_too_large' });
  });

  it('enforces strict avatar namespace ownership', () => {
    expect(isOwnedAvatarPublicId('slayer-arcade/avatars/user_1/abc123', 'user_1')).toBe(true);
    expect(isOwnedAvatarPublicId('slayer-arcade/avatars/user_1/', 'user_1')).toBe(false);
    expect(isOwnedAvatarPublicId('slayer-arcade/avatars/user_2/abc123', 'user_1')).toBe(false);
    expect(isOwnedAvatarPublicId('slayer-arcade/banner/abc123', 'user_1')).toBe(false);
    expect(isOwnedAvatarPublicId('slayer-arcade/games/snake/cover-1', 'user_1')).toBe(false);
    expect(isOwnedAvatarPublicId('slayer-arcade/avatars/user_1/../user_2/x', 'user_1')).toBe(false);
    expect(isOwnedAvatarPublicId(null, 'user_1')).toBe(false);
    expect(isOwnedAvatarPublicId('slayer-arcade/avatars/user_1/a', '../bad')).toBe(false);
  });

  it('creates tracked object URLs with idempotent revoke', () => {
    const createSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-url');
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    try {
      const tracked = createTrackedObjectUrl(new Blob(['data'], { type: 'image/png' }));
      expect(tracked.url).toBe('blob:mock-url');
      tracked.revoke();
      tracked.revoke();
      expect(createSpy).toHaveBeenCalledTimes(1);
      expect(revokeSpy).toHaveBeenCalledTimes(1);
      expect(revokeSpy).toHaveBeenCalledWith('blob:mock-url');
    } finally {
      createSpy.mockRestore();
      revokeSpy.mockRestore();
    }
  });
});
