import { cloudinaryPublicIdSchema, idSchema } from '../../lib/firebase/validation';

/**
 * Client-side media validation constants synchronized with media-worker/src/cloudinary.ts.
 */
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MiB application cap.
export const ALLOWED_IMAGE_MIME_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
export type AllowedImageMimeType = (typeof ALLOWED_IMAGE_MIME_TYPES)[number];

export const RECOMMENDED_AVATAR_PX = 512;
export const MIN_AVATAR_PX = 256;
export const MAX_IMAGE_DIMENSION_PX = 8192;
export const MAX_ASPECT_RATIO_DEVIATION = 0.15;

export const AVATAR_PUBLIC_ID_PREFIX = 'slayer-arcade/avatars/';

const ALLOWED_MIME_SET: ReadonlySet<string> = new Set(ALLOWED_IMAGE_MIME_TYPES);

const EXTENSION_TO_MIME: Readonly<Record<string, AllowedImageMimeType>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
};

export type MediaValidationErrorCode =
  | 'empty_file'
  | 'file_too_large'
  | 'unsupported_format'
  | 'mime_mismatch'
  | 'corrupt_image'
  | 'dimensions_too_large';

export interface ImageDimensions {
  width: number;
  height: number;
}

export type MediaFileValidationResult =
  | {
      ok: true;
      contentType: AllowedImageMimeType;
      byteSize: number;
      dimensions: ImageDimensions | null;
      warnings: string[];
    }
  | {
      ok: false;
      code: MediaValidationErrorCode;
      message: string;
    };

/**
 * Inspects file header magic bytes to reject spoofed extensions or corrupt non-image files.
 */
export function detectImageMimeFromBytes(bytes: Uint8Array): AllowedImageMimeType | null {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 && // R
    bytes[1] === 0x49 && // I
    bytes[2] === 0x46 && // F
    bytes[3] === 0x46 && // F
    bytes[8] === 0x57 && // W
    bytes[9] === 0x45 && // E
    bytes[10] === 0x42 && // B
    bytes[11] === 0x50 // P
  ) {
    return 'image/webp';
  }
  return null;
}

function getFileExtension(name: string): string | null {
  const idx = name.lastIndexOf('.');
  if (idx <= 0 || idx === name.length - 1) {
    return null;
  }
  return name.slice(idx + 1).toLowerCase();
}

export function validateAvatarFileBasics(file: {
  name: string;
  type: string;
  size: number;
}): { ok: true; contentType: AllowedImageMimeType } | { ok: false; code: MediaValidationErrorCode; message: string } {
  if (!Number.isFinite(file.size) || file.size <= 0) {
    return {
      ok: false,
      code: 'empty_file',
      message: 'Please choose a non-empty image file.',
    };
  }
  if (file.size > MAX_IMAGE_BYTES) {
    return {
      ok: false,
      code: 'file_too_large',
      message: 'Image must be 5 MiB or smaller.',
    };
  }

  const normalizedType = file.type.trim().toLowerCase();
  if (!ALLOWED_MIME_SET.has(normalizedType)) {
    return {
      ok: false,
      code: 'unsupported_format',
      message: 'Only PNG, JPEG, and WebP images are allowed.',
    };
  }

  const ext = getFileExtension(file.name);
  if (ext !== null) {
    const extMime = EXTENSION_TO_MIME[ext];
    if (!extMime || extMime !== normalizedType) {
      return {
        ok: false,
        code: 'mime_mismatch',
        message: 'File extension does not match the image format.',
      };
    }
  }

  return { ok: true, contentType: normalizedType as AllowedImageMimeType };
}

export function evaluateAvatarDimensions(dimensions: ImageDimensions): {
  ok: true;
  warnings: string[];
} | {
  ok: false;
  code: MediaValidationErrorCode;
  message: string;
} {
  if (
    !Number.isFinite(dimensions.width) ||
    !Number.isFinite(dimensions.height) ||
    dimensions.width <= 0 ||
    dimensions.height <= 0
  ) {
    return {
      ok: false,
      code: 'corrupt_image',
      message: 'The selected image appears to be corrupted or unreadable.',
    };
  }
  if (dimensions.width > MAX_IMAGE_DIMENSION_PX || dimensions.height > MAX_IMAGE_DIMENSION_PX) {
    return {
      ok: false,
      code: 'dimensions_too_large',
      message: `Image dimensions must not exceed ${MAX_IMAGE_DIMENSION_PX}×${MAX_IMAGE_DIMENSION_PX} pixels.`,
    };
  }

  const warnings: string[] = [];
  if (dimensions.width < MIN_AVATAR_PX || dimensions.height < MIN_AVATAR_PX) {
    warnings.push(
      `For sharp display, at least ${MIN_AVATAR_PX}×${MIN_AVATAR_PX} px (recommended ${RECOMMENDED_AVATAR_PX}×${RECOMMENDED_AVATAR_PX} px) is suggested.`,
    );
  }
  const ratio = dimensions.width / dimensions.height;
  if (Math.abs(ratio - 1) > MAX_ASPECT_RATIO_DEVIATION) {
    warnings.push(
      'Non-square image detected. It will be cropped to a square preview automatically.',
    );
  }

  return { ok: true, warnings };
}

/**
 * Safely decodes image dimensions using createImageBitmap when available and always closes
 * the decoded bitmap to avoid leaking GPU/memory handles.
 */
export async function inspectImageDimensions(blob: Blob): Promise<ImageDimensions | null> {
  if (typeof globalThis.createImageBitmap !== 'function') {
    return null;
  }
  const bitmap = await globalThis.createImageBitmap(blob);
  try {
    return { width: bitmap.width, height: bitmap.height };
  } finally {
    if (typeof bitmap.close === 'function') {
      bitmap.close();
    }
  }
}

export async function validateAvatarFile(
  file: File,
  options?: {
    inspectDimensions?: (blob: Blob) => Promise<ImageDimensions | null>;
  },
): Promise<MediaFileValidationResult> {
  const basics = validateAvatarFileBasics(file);
  if (!basics.ok) {
    return basics;
  }

  let headerBytes: Uint8Array;
  try {
    const buffer = await file.slice(0, 16).arrayBuffer();
    headerBytes = new Uint8Array(buffer);
  } catch {
    return {
      ok: false,
      code: 'corrupt_image',
      message: 'Could not read the selected image file.',
    };
  }

  const detectedMime = detectImageMimeFromBytes(headerBytes);
  if (!detectedMime) {
    return {
      ok: false,
      code: 'corrupt_image',
      message: 'The file content is not a valid PNG, JPEG, or WebP image.',
    };
  }
  if (detectedMime !== basics.contentType) {
    return {
      ok: false,
      code: 'mime_mismatch',
      message: 'The image content does not match its declared file type.',
    };
  }

  const inspect = options?.inspectDimensions ?? inspectImageDimensions;
  let dimensions: ImageDimensions | null = null;
  try {
    dimensions = await inspect(file);
  } catch {
    return {
      ok: false,
      code: 'corrupt_image',
      message: 'The selected image appears to be corrupted and could not be decoded.',
    };
  }

  let warnings: string[] = [];
  if (dimensions !== null) {
    const dimCheck = evaluateAvatarDimensions(dimensions);
    if (!dimCheck.ok) {
      return dimCheck;
    }
    warnings = dimCheck.warnings;
  }

  return {
    ok: true,
    contentType: basics.contentType,
    byteSize: file.size,
    dimensions,
    warnings,
  };
}

/**
 * Verifies that a Cloudinary public ID belongs strictly to the specified user's avatar namespace.
 * Prevents clients from attempting to delete legacy external URLs, banners, game media, or other users' assets.
 */
export function isOwnedAvatarPublicId(
  publicId: string | null | undefined,
  uid: string,
): publicId is string {
  if (!publicId || typeof publicId !== 'string') {
    return false;
  }
  if (!idSchema.safeParse(uid).success) {
    return false;
  }
  if (!cloudinaryPublicIdSchema.safeParse(publicId).success) {
    return false;
  }
  const requiredPrefix = `${AVATAR_PUBLIC_ID_PREFIX}${uid}/`;
  return publicId.startsWith(requiredPrefix) && publicId.length > requiredPrefix.length;
}

export interface TrackedObjectUrl {
  url: string;
  revoke: () => void;
}

/**
 * Creates a tracked preview object URL with an idempotent revoke() method to prevent memory leaks.
 */
export function createTrackedObjectUrl(blob: Blob): TrackedObjectUrl {
  const url = URL.createObjectURL(blob);
  let revoked = false;
  return {
    url,
    revoke() {
      if (!revoked) {
        revoked = true;
        URL.revokeObjectURL(url);
      }
    },
  };
}
