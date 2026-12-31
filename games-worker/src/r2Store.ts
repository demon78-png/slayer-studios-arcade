import {
  ALLOWED_GAME_MIME_TYPES,
  BLOCKED_EXTENSIONS,
  BLOCKED_MIME_TYPES,
} from './config';
import type { FixedLengthStreamFactory, FixedLengthStreamLike, R2BucketLike, R2ObjectLike } from './types';

export const MAX_GAME_PATH_LENGTH = 240;
export const MAGIC_PREFIX_BYTES = 64;

const SAFE_SEGMENT_PATTERN = /^[a-zA-Z0-9._-]+$/;

export type PathValidationResult =
  | { ok: true; path: string; extension: string }
  | { ok: false; reason: string };

/**
 * Normalizes and validates an archive-relative game asset path.
 * Rejects absolute paths, backslashes, null bytes, control chars, traversal,
 * URL-encoded traversal, empty segments, SVG/blocked extensions, and oversized paths.
 */
export function normalizeAndValidateGamePath(rawPath: string): PathValidationResult {
  if (!rawPath || rawPath.length > MAX_GAME_PATH_LENGTH) {
    return { ok: false, reason: 'invalid_path_length' };
  }
  if (rawPath.startsWith('/') || rawPath.endsWith('/') || rawPath.includes('\\')) {
    return { ok: false, reason: 'invalid_path_separator' };
  }
  if (/[\u0000-\u001f\u007f]/.test(rawPath)) {
    return { ok: false, reason: 'invalid_path_chars' };
  }

  let decoded: string;
  try {
    decoded = decodeURIComponent(rawPath);
  } catch {
    return { ok: false, reason: 'malformed_path_encoding' };
  }
  if (decoded !== rawPath) {
    return { ok: false, reason: 'encoded_path_not_allowed' };
  }

  const segments = rawPath.split('/');
  if (segments.length === 0 || segments.length > 16) {
    return { ok: false, reason: 'invalid_path_depth' };
  }

  for (const segment of segments) {
    if (!segment || segment === '.' || segment === '..' || !SAFE_SEGMENT_PATTERN.test(segment)) {
      return { ok: false, reason: 'path_traversal_or_invalid_segment' };
    }
  }

  const fileName = segments[segments.length - 1] ?? '';
  const dotIdx = fileName.lastIndexOf('.');
  if (dotIdx <= 0 || dotIdx === fileName.length - 1) {
    return { ok: false, reason: 'missing_file_extension' };
  }

  const extension = fileName.slice(dotIdx).toLowerCase();
  if (BLOCKED_EXTENSIONS.has(extension)) {
    return { ok: false, reason: 'blocked_extension' };
  }
  if (!ALLOWED_GAME_MIME_TYPES.has(extension)) {
    return { ok: false, reason: 'disallowed_extension' };
  }

  return { ok: true, path: segments.join('/'), extension };
}

export function validateMimeForExtension(
  extension: string,
  rawContentType: string,
): { ok: true; contentType: string } | { ok: false; reason: string } {
  const baseMime = (rawContentType.split(';')[0] ?? '').trim().toLowerCase();
  if (!baseMime) {
    return { ok: false, reason: 'missing_content_type' };
  }
  if (BLOCKED_MIME_TYPES.has(baseMime)) {
    return { ok: false, reason: 'blocked_mime_type' };
  }
  const allowed = ALLOWED_GAME_MIME_TYPES.get(extension.toLowerCase());
  if (!allowed || !allowed.includes(baseMime)) {
    return { ok: false, reason: 'mime_extension_mismatch' };
  }
  return { ok: true, contentType: baseMime };
}

function startsWithBytes(data: Uint8Array, sig: readonly number[], offset = 0): boolean {
  if (data.length < offset + sig.length) {
    return false;
  }
  for (let i = 0; i < sig.length; i++) {
    if (data[offset + i] !== sig[i]) {
      return false;
    }
  }
  return true;
}

function asciiAt(data: Uint8Array, offset: number, expected: string): boolean {
  if (data.length < offset + expected.length) {
    return false;
  }
  for (let i = 0; i < expected.length; i++) {
    if (data[offset + i] !== expected.charCodeAt(i)) {
      return false;
    }
  }
  return true;
}

function looksLikeMarkupOrSvg(prefix: Uint8Array): boolean {
  const sample = new TextDecoder('utf-8', { fatal: false }).decode(prefix).trimStart().toLowerCase();
  return (
    sample.startsWith('<svg') ||
    sample.startsWith('<?xml') ||
    sample.startsWith('<!doctype html') ||
    sample.startsWith('<html') ||
    sample.startsWith('<script')
  );
}

/**
 * Validates the first 64 bytes of an upload against its declared MIME type
 * and extension BEFORE any write reaches private R2 storage.
 */
export function validateMagicBytes(
  prefix: Uint8Array,
  extension: string,
  contentType: string,
): { ok: true } | { ok: false; reason: string } {
  const ext = extension.toLowerCase();
  const mime = contentType.toLowerCase();

  if (mime === 'image/png' || ext === '.png') {
    return startsWithBytes(prefix, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
      ? { ok: true }
      : { ok: false, reason: 'invalid_png_magic' };
  }
  if (mime === 'image/jpeg' || ext === '.jpg' || ext === '.jpeg') {
    return startsWithBytes(prefix, [0xff, 0xd8, 0xff])
      ? { ok: true }
      : { ok: false, reason: 'invalid_jpeg_magic' };
  }
  if (mime === 'image/gif' || ext === '.gif') {
    return asciiAt(prefix, 0, 'GIF87a') || asciiAt(prefix, 0, 'GIF89a')
      ? { ok: true }
      : { ok: false, reason: 'invalid_gif_magic' };
  }
  if (mime === 'image/webp' || ext === '.webp') {
    return asciiAt(prefix, 0, 'RIFF') && asciiAt(prefix, 8, 'WEBP')
      ? { ok: true }
      : { ok: false, reason: 'invalid_webp_magic' };
  }
  if (mime === 'application/wasm' || ext === '.wasm') {
    return startsWithBytes(prefix, [0x00, 0x61, 0x73, 0x6d])
      ? { ok: true }
      : { ok: false, reason: 'invalid_wasm_magic' };
  }
  if (ext === '.ogg' || mime === 'audio/ogg' || mime === 'video/ogg') {
    return asciiAt(prefix, 0, 'OggS') ? { ok: true } : { ok: false, reason: 'invalid_ogg_magic' };
  }
  if (ext === '.wav' || mime === 'audio/wav' || mime === 'audio/x-wav') {
    return asciiAt(prefix, 0, 'RIFF') && asciiAt(prefix, 8, 'WAVE')
      ? { ok: true }
      : { ok: false, reason: 'invalid_wav_magic' };
  }
  if (ext === '.mp3' || mime === 'audio/mpeg') {
    const hasId3 = asciiAt(prefix, 0, 'ID3');
    const hasFrameSync = prefix.length >= 2 && prefix[0] === 0xff && ((prefix[1] ?? 0) & 0xe0) === 0xe0;
    return hasId3 || hasFrameSync ? { ok: true } : { ok: false, reason: 'invalid_mp3_magic' };
  }
  if (ext === '.mp4' || ext === '.m4a' || mime === 'video/mp4' || mime === 'audio/mp4') {
    return asciiAt(prefix, 4, 'ftyp') ? { ok: true } : { ok: false, reason: 'invalid_mp4_magic' };
  }
  if (ext === '.webm' || mime === 'video/webm' || mime === 'audio/webm') {
    return startsWithBytes(prefix, [0x1a, 0x45, 0xdf, 0xa3])
      ? { ok: true }
      : { ok: false, reason: 'invalid_webm_magic' };
  }
  if (ext === '.woff' || mime === 'font/woff') {
    return asciiAt(prefix, 0, 'wOFF') ? { ok: true } : { ok: false, reason: 'invalid_woff_magic' };
  }
  if (ext === '.woff2' || mime === 'font/woff2') {
    return asciiAt(prefix, 0, 'wOF2') ? { ok: true } : { ok: false, reason: 'invalid_woff2_magic' };
  }
  if (ext === '.glb' || mime === 'model/gltf-binary') {
    return asciiAt(prefix, 0, 'glTF') ? { ok: true } : { ok: false, reason: 'invalid_glb_magic' };
  }
  if (ext === '.ico') {
    return startsWithBytes(prefix, [0x00, 0x00, 0x01, 0x00])
      ? { ok: true }
      : { ok: false, reason: 'invalid_ico_magic' };
  }

  // Block disguised SVG/XML/HTML payloads inside non-HTML/non-XML assets.
  if (ext !== '.html' && ext !== '.htm' && ext !== '.xml' && ext !== '.fnt') {
    if (looksLikeMarkupOrSvg(prefix)) {
      return { ok: false, reason: 'disguised_markup_rejected' };
    }
  } else if (ext === '.html' || ext === '.htm') {
    const sample = new TextDecoder('utf-8', { fatal: false }).decode(prefix).trimStart().toLowerCase();
    if (sample.startsWith('<svg')) {
      return { ok: false, reason: 'svg_in_html_rejected' };
    }
  }

  return { ok: true };
}

/**
 * Resolves Cloudflare Workers' global FixedLengthStream when running inside
 * workerd/Miniflare, or uses an injected factory for Node/Vitest unit tests.
 */
export function resolveFixedLengthStreamFactory(
  injected?: FixedLengthStreamFactory,
): FixedLengthStreamFactory | null {
  if (injected) {
    return injected;
  }
  const maybeCtor = (
    globalThis as unknown as {
      FixedLengthStream?: new (expectedLength: number) => FixedLengthStreamLike;
    }
  ).FixedLengthStream;
  if (typeof maybeCtor === 'function') {
    return (expectedLength: number) => new maybeCtor(expectedLength);
  }
  return null;
}

/**
 * Fallback strict byte-counting TransformStream for Node/Vitest unit tests
 * ONLY when FixedLengthStream is unavailable. Mirrors exact underflow/overflow
 * rejection semantics; real runtime tests verify Cloudflare FixedLengthStream.
 */
export function createNodeExactLengthStream(expectedLength: number): FixedLengthStreamLike {
  if (!Number.isSafeInteger(expectedLength) || expectedLength < 0) {
    throw new TypeError('expectedLength must be a non-negative safe integer.');
  }
  let received = 0;
  const transform = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      received += chunk.byteLength;
      if (received > expectedLength) {
        controller.error(new TypeError('FixedLengthStream overflow: body exceeds declared length.'));
        return;
      }
      controller.enqueue(chunk);
    },
    flush(controller) {
      if (received !== expectedLength) {
        controller.error(new TypeError('FixedLengthStream underflow: body shorter than declared length.'));
      }
    },
  });
  return transform;
}

async function readMagicPrefix(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  maxPrefixBytes: number,
): Promise<{ prefix: Uint8Array; bufferedChunks: Uint8Array[]; done: boolean }> {
  const bufferedChunks: Uint8Array[] = [];
  let collected = 0;
  let done = false;

  while (collected < maxPrefixBytes) {
    const step = await reader.read();
    if (step.done) {
      done = true;
      break;
    }
    if (step.value && step.value.byteLength > 0) {
      bufferedChunks.push(step.value);
      collected += step.value.byteLength;
    }
  }

  const prefixLen = Math.min(collected, maxPrefixBytes);
  const prefix = new Uint8Array(prefixLen);
  let offset = 0;
  for (const chunk of bufferedChunks) {
    const copyLen = Math.min(chunk.byteLength, prefixLen - offset);
    if (copyLen > 0) {
      prefix.set(chunk.subarray(0, copyLen), offset);
      offset += copyLen;
    }
    if (offset >= prefixLen) {
      break;
    }
  }

  return { prefix, bufferedChunks, done };
}

export type PutImmutableResult =
  | { ok: true; object: R2ObjectLike; createdByThisOp: true }
  | {
      ok: false;
      status: 400 | 409 | 422 | 500;
      reason: string;
      createdByThisOp: false;
    };

/**
 * Streams an immutable build file into private R2 with:
 *   1. Pre-write 64-byte magic-byte validation (disguised SVG/invalid magic never written).
 *   2. Exact byte-length enforcement via FixedLengthStream (workerd) or injected factory.
 *   3. R2 sha256 checksum validation.
 *   4. Conditional create-if-not-exists write: onlyIf: { etagDoesNotMatch: '*' }.
 *   5. Explicit null handling (returns 409, NEVER deletes pre-existing object).
 *
 * MEMORY NOTE: Peak isolate memory under concurrent 15 MiB uploads is UNMEASURED
 * and must be benchmarked in workerd/staging before claiming any ceiling.
 */
export async function putImmutableVerifiedObject(options: {
  bucket: R2BucketLike;
  objectKey: string;
  body: ReadableStream<Uint8Array>;
  expectedSizeBytes: number;
  expectedSha256Hex: string;
  contentType: string;
  extension: string;
  fixedLengthStreamFactory?: FixedLengthStreamFactory;
}): Promise<PutImmutableResult> {
  const {
    bucket,
    objectKey,
    body,
    expectedSizeBytes,
    expectedSha256Hex,
    contentType,
    extension,
    fixedLengthStreamFactory,
  } = options;

  const reader = body.getReader();
  let prefixData: { prefix: Uint8Array; bufferedChunks: Uint8Array[]; done: boolean };
  try {
    prefixData = await readMagicPrefix(reader, Math.min(MAGIC_PREFIX_BYTES, expectedSizeBytes || 1));
  } catch {
    reader.releaseLock();
    return { ok: false, status: 400, reason: 'upload_stream_read_failed', createdByThisOp: false };
  }

  const magicCheck = validateMagicBytes(prefixData.prefix, extension, contentType);
  if (!magicCheck.ok) {
    try {
      await reader.cancel('magic_byte_validation_failed');
    } catch {
      // Ignore cancel error during rejection.
    }
    reader.releaseLock();
    return { ok: false, status: 422, reason: magicCheck.reason, createdByThisOp: false };
  }

  const factory =
    resolveFixedLengthStreamFactory(fixedLengthStreamFactory) ?? createNodeExactLengthStream;
  const fixed = factory(expectedSizeBytes);

  let readerReleased = false;
  const releaseReader = (): void => {
    if (!readerReleased) {
      readerReleased = true;
      try {
        reader.releaseLock();
      } catch {
        // Ignore if stream already released lock.
      }
    }
  };

  const replayAndTail = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of prefixData.bufferedChunks) {
        controller.enqueue(chunk);
      }
      if (prefixData.done) {
        controller.close();
        releaseReader();
      }
    },
    async pull(controller) {
      try {
        const next = await reader.read();
        if (next.done) {
          controller.close();
          releaseReader();
          return;
        }
        controller.enqueue(next.value);
      } catch (err) {
        controller.error(err);
        releaseReader();
      }
    },
    async cancel(reason) {
      try {
        await reader.cancel(reason);
      } catch {
        // Ignore cancel errors during abort.
      } finally {
        releaseReader();
      }
    },
  });

  const pipeAbort = new AbortController();
  const pipePromise = replayAndTail.pipeTo(fixed.writable, { signal: pipeAbort.signal });
  // Prevent unhandled rejection when R2 returns null or rejects without draining fixed.readable.
  pipePromise.catch(() => {});

  let putResult: R2ObjectLike | null;
  try {
    putResult = await bucket.put(objectKey, fixed.readable, {
      sha256: expectedSha256Hex,
      onlyIf: { etagDoesNotMatch: '*' },
      httpMetadata: {
        contentType,
        cacheControl: 'private, max-age=300',
      },
    });
  } catch (error) {
    pipeAbort.abort('r2_put_rejected');
    await fixed.readable.cancel('r2_put_rejected').catch(() => {});
    const msg = error instanceof Error ? error.message : '';
    const isChecksumError = /sha|checksum|digest|mismatch/i.test(msg);
    return {
      ok: false,
      status: isChecksumError ? 422 : 400,
      reason: isChecksumError ? 'sha256_mismatch' : 'r2_put_failed',
      createdByThisOp: false,
    };
  }

  if (putResult === null) {
    // R2 conditional write failure returns null (does NOT throw) without draining the stream.
    // Abort the upload pipe and cancel the unread TransformStream; NEVER delete existing object.
    pipeAbort.abort('r2_condition_failed');
    await fixed.readable.cancel('r2_condition_failed').catch(() => {});
    return {
      ok: false,
      status: 409,
      reason: 'object_already_exists',
      createdByThisOp: false,
    };
  }

  if (putResult.size !== expectedSizeBytes) {
    // Abort pipe and cancel stream if R2 returned early with a mismatched size.
    // Never delete existing objects on mismatch; refuse to mark D1 uploaded.
    pipeAbort.abort('r2_size_mismatch');
    await fixed.readable.cancel('r2_size_mismatch').catch(() => {});
    return {
      ok: false,
      status: 400,
      reason: 'uploaded_size_mismatch',
      createdByThisOp: false,
    };
  }

  try {
    await pipePromise;
  } catch {
    // Object safety rule: NEVER delete pre-existing objects on failure.
    // Leave any orphaned immutable object for safe offline GC rather than risking valid data.
    return {
      ok: false,
      status: 400,
      reason: 'upload_length_or_stream_error',
      createdByThisOp: false,
    };
  }

  return { ok: true, object: putResult, createdByThisOp: true };
}
