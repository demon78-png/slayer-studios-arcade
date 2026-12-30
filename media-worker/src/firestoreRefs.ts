import { ID_PATTERN, isValidCloudinaryPublicId } from './cloudinary';
import { fetchWithTimeout, isAbortOrTimeoutError } from './firebaseAuth';
import type { VerifiedFirebaseUser } from './types';

// Bounded timeout for Firestore REST active-reference checks before destructive deletion.
export const FIRESTORE_REF_CHECK_TIMEOUT_MS = 4_000;

const KNOWN_IMAGE_EXTENSION_PATTERN = /\.(png|jpe?g|webp|avif|gif|heic|heif|bmp|tiff?)$/i;
const VERSION_SEGMENT_PATTERN = /^v\d+$/;
const SINGLE_TRANSFORM_TOKEN_PATTERN = /^[a-z]{1,3}_[a-zA-Z0-9._:-]+$/;
const SLUG_TRANSFORM_TOKEN_PATTERN = /^t_[a-zA-Z0-9._-]+$/;

type FirestoreValue = {
  stringValue?: unknown;
  nullValue?: unknown;
  arrayValue?: { values?: unknown[] };
};

type FirestoreDocumentResponse = {
  fields?: Record<string, FirestoreValue>;
};

export type ActiveRefTarget =
  | { kind: 'avatar'; ownerUid: string }
  | { kind: 'banner' }
  | { kind: 'game'; gameId: string };

export type ActiveReferenceCheckResult =
  | { ok: true; active: boolean; matchedSources: string[] }
  | { ok: false; reason: 'invalid_target' | 'timeout' | 'upstream_error' };

function safeDecodeSegment(segment: string): string | null {
  try {
    const decoded = decodeURIComponent(segment);
    if (!decoded || decoded === '.' || decoded === '..' || decoded.includes('\\') || decoded.includes('\0')) {
      return null;
    }
    return decoded;
  } catch {
    return null;
  }
}

function isTransformationSegment(segment: string): boolean {
  if (!segment) {
    return false;
  }
  if (segment.includes(',')) {
    const parts = segment.split(',');
    return parts.every(
      (part) =>
        SINGLE_TRANSFORM_TOKEN_PATTERN.test(part) || SLUG_TRANSFORM_TOKEN_PATTERN.test(part),
    );
  }
  return SINGLE_TRANSFORM_TOKEN_PATTERN.test(segment) || SLUG_TRANSFORM_TOKEN_PATTERN.test(segment);
}

/**
 * Extracts the normalized Cloudinary publicId from a valid HTTPS res.cloudinary.com
 * image/upload delivery URL, stripping transformation segments, version segments (v123),
 * query/hash, and a single trailing known image extension.
 *
 * Returns null for malformed URLs, non-HTTPS URLs, wrong hosts, mismatched cloud names,
 * traversal segments, or unrecognized delivery paths.
 */
export function extractCloudinaryPublicIdFromUrl(
  rawUrl: unknown,
  expectedCloudName?: string,
): string | null {
  if (typeof rawUrl !== 'string') {
    return null;
  }
  const trimmed = rawUrl.trim();
  if (!trimmed || /[\s<>"']/.test(trimmed)) {
    return null;
  }

  // Reject raw dot-segment path traversal before WHATWG URL normalization collapses '..'.
  const withoutQueryHash = trimmed.split(/[?#]/, 1)[0] ?? '';
  if (/(^|\/)\.\.?(\/|$)/.test(withoutQueryHash) || /%2e%2e/i.test(withoutQueryHash)) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'https:' || parsed.hostname.toLowerCase() !== 'res.cloudinary.com') {
    return null;
  }

  const rawSegments = parsed.pathname.split('/');
  // Expected: ['', '<cloudName>', 'image', 'upload', ...rest]
  if (rawSegments.length < 5 || rawSegments[0] !== '') {
    return null;
  }

  const cloudName = safeDecodeSegment(rawSegments[1] ?? '');
  const resourceType = rawSegments[2]?.toLowerCase();
  const deliveryType = rawSegments[3]?.toLowerCase();
  if (!cloudName || resourceType !== 'image' || deliveryType !== 'upload') {
    return null;
  }
  if (expectedCloudName && cloudName !== expectedCloudName) {
    return null;
  }

  const decodedRest: string[] = [];
  for (let i = 4; i < rawSegments.length; i++) {
    const seg = safeDecodeSegment(rawSegments[i] ?? '');
    if (!seg) {
      return null;
    }
    // Reject decoded slashes inside a single path segment (e.g. %2F smuggling).
    if (seg.includes('/')) {
      return null;
    }
    decodedRest.push(seg);
  }

  let startIdx = 0;
  while (startIdx < decodedRest.length && isTransformationSegment(decodedRest[startIdx]!)) {
    startIdx += 1;
  }
  if (startIdx < decodedRest.length && VERSION_SEGMENT_PATTERN.test(decodedRest[startIdx]!)) {
    startIdx += 1;
  }

  const idSegments = decodedRest.slice(startIdx);
  if (idSegments.length === 0) {
    return null;
  }

  const lastIndex = idSegments.length - 1;
  const lastSegment = idSegments[lastIndex]!;
  const strippedLast = lastSegment.replace(KNOWN_IMAGE_EXTENSION_PATTERN, '');
  if (!strippedLast) {
    return null;
  }
  idSegments[lastIndex] = strippedLast;

  const candidate = idSegments.join('/');
  return isValidCloudinaryPublicId(candidate) ? candidate : null;
}

/**
 * Safely checks whether a Cloudinary delivery URL references the exact target publicId.
 * Prevents prefix collisions (e.g. abc vs abc123) and malformed URL bypasses.
 */
export function doesCloudinaryUrlReferencePublicId(
  rawUrl: unknown,
  targetPublicId: string,
  expectedCloudName?: string,
): boolean {
  if (!isValidCloudinaryPublicId(targetPublicId)) {
    return false;
  }
  const extracted = extractCloudinaryPublicIdFromUrl(rawUrl, expectedCloudName);
  return extracted === targetPublicId;
}

/**
 * Resolves the authoritative Firestore document target(s) for a Slayer Arcade publicId.
 * Returns null if the publicId does not match a known managed namespace.
 */
export function resolveActiveRefTarget(publicId: string): ActiveRefTarget | null {
  if (!isValidCloudinaryPublicId(publicId)) {
    return null;
  }
  const segments = publicId.split('/');
  if (segments[0] !== 'slayer-arcade') {
    return null;
  }
  if (segments[1] === 'avatars' && segments.length >= 4) {
    const ownerUid = segments[2]!;
    if (!ID_PATTERN.test(ownerUid)) {
      return null;
    }
    return { kind: 'avatar', ownerUid };
  }
  if (segments[1] === 'banner' && segments.length >= 3) {
    return { kind: 'banner' };
  }
  if (segments[1] === 'games' && segments.length >= 4) {
    const gameId = segments[2]!;
    if (!ID_PATTERN.test(gameId)) {
      return null;
    }
    return { kind: 'game', gameId };
  }
  return null;
}

function getStringField(fields: Record<string, FirestoreValue>, name: string): string | null {
  const entry = fields[name];
  if (!entry || typeof entry !== 'object') {
    return null;
  }
  return typeof entry.stringValue === 'string' ? entry.stringValue : null;
}

function getStringArrayField(fields: Record<string, FirestoreValue>, name: string): string[] {
  const entry = fields[name];
  const values = entry?.arrayValue?.values;
  if (!Array.isArray(values)) {
    return [];
  }
  const result: string[] = [];
  for (const item of values) {
    if (
      item &&
      typeof item === 'object' &&
      typeof (item as FirestoreValue).stringValue === 'string'
    ) {
      result.push((item as FirestoreValue).stringValue as string);
    }
  }
  return result;
}

function documentMatchesMedia(params: {
  docLabel: string;
  fields: Record<string, FirestoreValue>;
  targetPublicId: string;
  cloudName: string;
  publicIdFields: readonly string[];
  urlFields: readonly string[];
  publicIdArrayFields?: readonly string[];
  urlArrayFields?: readonly string[];
}): boolean {
  for (const fieldName of params.publicIdFields) {
    const value = getStringField(params.fields, fieldName);
    if (value !== null && value.trim() === params.targetPublicId) {
      return true;
    }
  }
  for (const fieldName of params.urlFields) {
    const value = getStringField(params.fields, fieldName);
    if (
      value !== null &&
      doesCloudinaryUrlReferencePublicId(value, params.targetPublicId, params.cloudName)
    ) {
      return true;
    }
  }
  for (const fieldName of params.publicIdArrayFields ?? []) {
    const values = getStringArrayField(params.fields, fieldName);
    if (values.some((item) => item.trim() === params.targetPublicId)) {
      return true;
    }
  }
  for (const fieldName of params.urlArrayFields ?? []) {
    const values = getStringArrayField(params.fields, fieldName);
    if (
      values.some((item) =>
        doesCloudinaryUrlReferencePublicId(item, params.targetPublicId, params.cloudName),
      )
    ) {
      return true;
    }
  }
  return false;
}

async function fetchFirestoreDocument(options: {
  projectId: string;
  docPath: string;
  bearerToken: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<
  | { ok: true; exists: false }
  | { ok: true; exists: true; fields: Record<string, FirestoreValue> }
  | { ok: false; reason: 'timeout' | 'upstream_error' }
> {
  const encodedPath = options.docPath
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(options.projectId)}/databases/(default)/documents/${encodedPath}`;
  const fetcher = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? FIRESTORE_REF_CHECK_TIMEOUT_MS;

  let response: Response;
  try {
    response = await fetchWithTimeout(
      fetcher,
      url,
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${options.bearerToken}` },
      },
      timeoutMs,
    );
  } catch (error) {
    return { ok: false, reason: isAbortOrTimeoutError(error) ? 'timeout' : 'upstream_error' };
  }

  if (response.status === 404) {
    return { ok: true, exists: false };
  }
  if (!response.ok) {
    // 401, 403, 429, 5xx MUST fail closed — never assume unreferenced.
    return { ok: false, reason: 'upstream_error' };
  }

  let json: unknown;
  try {
    json = await response.json();
  } catch {
    return { ok: false, reason: 'upstream_error' };
  }

  if (typeof json !== 'object' || json === null || Array.isArray(json)) {
    return { ok: false, reason: 'upstream_error' };
  }
  const fields = (json as FirestoreDocumentResponse).fields;
  if (fields === undefined) {
    return { ok: true, exists: true, fields: {} };
  }
  if (typeof fields !== 'object' || fields === null || Array.isArray(fields)) {
    return { ok: false, reason: 'upstream_error' };
  }
  return { ok: true, exists: true, fields };
}

/**
 * Checks whether a Slayer Arcade Cloudinary publicId is currently referenced by
 * its authoritative Firestore document(s) using the caller's own Firebase ID token.
 *
 * Fail-closed guarantees:
 * - Any HTTP error other than 404 (including 403 permission denied, 429, 5xx),
 *   malformed response, network failure, or timeout returns { ok: false }.
 * - For avatars, BOTH users/{uid} and publicProfiles/{uid} are inspected so
 *   profile document drift never exposes an active avatar to deletion.
 *
 * Residual limitation:
 * - A Firestore REST pre-check reduces but does NOT completely eliminate TOCTOU
 *   races between this read and Cloudinary image/destroy.
 */
export async function checkActiveMediaReferences(options: {
  publicId: string;
  projectId: string;
  cloudName: string;
  user: VerifiedFirebaseUser;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<ActiveReferenceCheckResult> {
  const target = resolveActiveRefTarget(options.publicId);
  if (!target) {
    return { ok: false, reason: 'invalid_target' };
  }

  const matchedSources: string[] = [];

  if (target.kind === 'avatar') {
    const privateDoc = await fetchFirestoreDocument({
      projectId: options.projectId,
      docPath: `users/${target.ownerUid}`,
      bearerToken: options.user.token,
      fetchImpl: options.fetchImpl,
      timeoutMs: options.timeoutMs,
    });
    if (!privateDoc.ok) {
      return { ok: false, reason: privateDoc.reason };
    }
    const publicDoc = await fetchFirestoreDocument({
      projectId: options.projectId,
      docPath: `publicProfiles/${target.ownerUid}`,
      bearerToken: options.user.token,
      fetchImpl: options.fetchImpl,
      timeoutMs: options.timeoutMs,
    });
    if (!publicDoc.ok) {
      return { ok: false, reason: publicDoc.reason };
    }

    if (
      privateDoc.exists &&
      documentMatchesMedia({
        docLabel: 'users',
        fields: privateDoc.fields,
        targetPublicId: options.publicId,
        cloudName: options.cloudName,
        publicIdFields: ['profilePicturePublicId'],
        urlFields: ['photoUrl'],
      })
    ) {
      matchedSources.push('users');
    }
    if (
      publicDoc.exists &&
      documentMatchesMedia({
        docLabel: 'publicProfiles',
        fields: publicDoc.fields,
        targetPublicId: options.publicId,
        cloudName: options.cloudName,
        publicIdFields: ['profilePicturePublicId'],
        urlFields: ['avatarUrl'],
      })
    ) {
      matchedSources.push('publicProfiles');
    }

    return { ok: true, active: matchedSources.length > 0, matchedSources };
  }

  if (target.kind === 'banner') {
    const appearanceDoc = await fetchFirestoreDocument({
      projectId: options.projectId,
      docPath: 'studioSettings/appearance',
      bearerToken: options.user.token,
      fetchImpl: options.fetchImpl,
      timeoutMs: options.timeoutMs,
    });
    if (!appearanceDoc.ok) {
      return { ok: false, reason: appearanceDoc.reason };
    }
    if (
      appearanceDoc.exists &&
      documentMatchesMedia({
        docLabel: 'studioSettings/appearance',
        fields: appearanceDoc.fields,
        targetPublicId: options.publicId,
        cloudName: options.cloudName,
        publicIdFields: ['bannerPublicId'],
        urlFields: ['bannerImageUrl'],
      })
    ) {
      matchedSources.push('studioSettings/appearance');
    }
    return { ok: true, active: matchedSources.length > 0, matchedSources };
  }

  // target.kind === 'game'
  const gameDoc = await fetchFirestoreDocument({
    projectId: options.projectId,
    docPath: `games/${target.gameId}`,
    bearerToken: options.user.token,
    fetchImpl: options.fetchImpl,
    timeoutMs: options.timeoutMs,
  });
  if (!gameDoc.ok) {
    return { ok: false, reason: gameDoc.reason };
  }
  if (
    gameDoc.exists &&
    documentMatchesMedia({
      docLabel: `games/${target.gameId}`,
      fields: gameDoc.fields,
      targetPublicId: options.publicId,
      cloudName: options.cloudName,
      publicIdFields: ['coverPublicId'],
      urlFields: ['coverUrl'],
      publicIdArrayFields: ['screenshotPublicIds'],
      urlArrayFields: ['screenshots'],
    })
  ) {
    matchedSources.push(`games/${target.gameId}`);
  }
  return { ok: true, active: matchedSources.length > 0, matchedSources };
}
