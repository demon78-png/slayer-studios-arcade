import { fetchWithTimeout, isAbortOrTimeoutError } from './firebaseAuth';

export const FIRESTORE_REST_TIMEOUT_MS = 4_000;

export interface FirestoreGameSnapshot {
  updateTime: string;
  status: string | null;
  activeBuildId: string | null;
  launchUrl: string | null;
  buildSizeBytes: number | null;
  buildFileCount: number | null;
  publishedAt: string | null;
  publishOperationId: string | null;
  publishFencingToken: number | null;
}

export type ReadGameResult =
  | { ok: true; exists: true; doc: FirestoreGameSnapshot }
  | { ok: true; exists: false }
  | { ok: false; reason: 'timeout' | 'forbidden' | 'upstream_error' | 'malformed' };

export type CommitGamePublishResult =
  | { ok: true; updateTime: string | null }
  | { ok: false; outcome: 'precondition_failed'; reason: string }
  | { ok: false; outcome: 'permission_denied'; reason: string }
  | { ok: false; outcome: 'ambiguous_timeout'; reason: string }
  | { ok: false; outcome: 'rejected'; status: number; reason: string };

interface FirestoreValue {
  stringValue?: string;
  integerValue?: string;
  doubleValue?: number;
  nullValue?: null;
  timestampValue?: string;
}

interface FirestoreDocumentResponse {
  name?: string;
  updateTime?: string;
  fields?: Record<string, FirestoreValue>;
}

function readStringField(fields: Record<string, FirestoreValue>, key: string): string | null {
  const value = fields[key];
  if (!value || 'nullValue' in value) {
    return null;
  }
  if (typeof value.stringValue === 'string') {
    return value.stringValue;
  }
  if (typeof value.timestampValue === 'string') {
    return value.timestampValue;
  }
  return null;
}

function readIntField(fields: Record<string, FirestoreValue>, key: string): number | null {
  const value = fields[key];
  if (!value || 'nullValue' in value) {
    return null;
  }
  if (typeof value.integerValue === 'string' && /^\d+$/.test(value.integerValue)) {
    const parsed = Number.parseInt(value.integerValue, 10);
    return Number.isSafeInteger(parsed) ? parsed : null;
  }
  return null;
}

function encodeString(value: string | null): FirestoreValue {
  return value === null ? { nullValue: null } : { stringValue: value };
}

function encodeInt(value: number | null): FirestoreValue {
  return value === null ? { nullValue: null } : { integerValue: String(value) };
}

function gameDocPath(projectId: string, gameId: string, databaseId: string = '(default)'): string {
  return `projects/${projectId}/databases/${databaseId}/documents/games/${gameId}`;
}

/**
 * Reads authoritative games/{gameId} document via Firestore REST using the
 * verified caller's original Firebase ID token (Option A).
 *
 * OPTION A LIMITATION (local pilot architecture only):
 * Because requests authenticate with the caller's Firebase Bearer token rather
 * than a dedicated server credential, direct publication-field writes to
 * Firestore by authorized admins cannot be completely prevented. Monotonic
 * fencing rules do NOT solve this limitation; full enforcement requires Option B.
 *
 * NOTE: End-to-end Firestore Security Rules enforcement with Bearer ID tokens
 * on REST GET / :commit must be verified in CI via firestore.rules.test.ts.
 */
export async function readGameDocument(options: {
  projectId: string;
  databaseId?: string;
  gameId: string;
  callerIdToken: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<ReadGameResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? FIRESTORE_REST_TIMEOUT_MS;
  const databaseId = options.databaseId?.trim() || '(default)';
  const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(options.projectId)}/databases/${encodeURIComponent(databaseId)}/documents/games/${encodeURIComponent(options.gameId)}`;

  let response: Response;
  try {
    response = await fetchWithTimeout(
      fetchImpl,
      url,
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${options.callerIdToken}` },
      },
      timeoutMs,
    );
  } catch (error) {
    return { ok: false, reason: isAbortOrTimeoutError(error) ? 'timeout' : 'upstream_error' };
  }

  if (response.status === 404) {
    return { ok: true, exists: false };
  }
  if (response.status === 403 || response.status === 401) {
    return { ok: false, reason: 'forbidden' };
  }
  if (!response.ok) {
    return { ok: false, reason: 'upstream_error' };
  }

  let body: FirestoreDocumentResponse;
  try {
    body = (await response.json()) as FirestoreDocumentResponse;
  } catch {
    return { ok: false, reason: 'malformed' };
  }

  if (typeof body.updateTime !== 'string' || !body.updateTime) {
    return { ok: false, reason: 'malformed' };
  }

  const fields = body.fields ?? {};
  return {
    ok: true,
    exists: true,
    doc: {
      updateTime: body.updateTime,
      status: readStringField(fields, 'status'),
      activeBuildId: readStringField(fields, 'activeBuildId'),
      launchUrl: readStringField(fields, 'launchUrl'),
      buildSizeBytes: readIntField(fields, 'buildSizeBytes'),
      buildFileCount: readIntField(fields, 'buildFileCount'),
      publishedAt: readStringField(fields, 'publishedAt'),
      publishOperationId: readStringField(fields, 'publishOperationId'),
      publishFencingToken: readIntField(fields, 'publishFencingToken'),
    },
  };
}

export interface GamePublishCommitPayload {
  status: 'published' | 'unpublished';
  activeBuildId: string | null;
  launchUrl: string | null;
  buildSizeBytes: number | null;
  buildFileCount: number | null;
  publishedAt: 'REQUEST_TIME' | null;
  publishOperationId: string;
  publishFencingToken: number;
  updatedAt: string;
}

const OPAQUE_PUBLISH_OP_ID_PATTERN = /^[a-zA-Z0-9._-]{8,128}$/;

/**
 * Commits a conditional Firestore publication update via REST :commit using:
 *   - Caller's original Firebase ID token (Authorization: Bearer <token>)
 *   - Explicit updateMask.fieldPaths (never includes storagePrefix or entryPoint)
 *   - Server-side REQUEST_TIME transforms for updatedAt and (on publish) publishedAt
 *   - Optimistic concurrency precondition currentDocument.updateTime
 *
 * OPTION A LIMITATION (local pilot architecture only):
 * Using the caller's Firebase Bearer token means Firestore cannot distinguish
 * a Worker-orchestrated commit from a direct write by an authorized admin.
 * Direct publication-field writes by authorized admins cannot be completely
 * prevented under Option A, and Firestore fencing rules do NOT solve this
 * limitation. Dedicated server-side credentials (Option B) are required for
 * full server-exclusive write enforcement.
 *
 * Classifies network failures, timeouts, and 5xx errors as 'ambiguous_timeout'
 * so callers MUST reconcile authoritative Firestore state rather than assuming
 * the commit failed.
 */
export async function commitGamePublishUpdate(options: {
  projectId: string;
  databaseId?: string;
  gameId: string;
  callerIdToken: string;
  expectedUpdateTime: string;
  payload: GamePublishCommitPayload;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<CommitGamePublishResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? FIRESTORE_REST_TIMEOUT_MS;
  const databaseId = options.databaseId?.trim() || '(default)';
  const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(options.projectId)}/databases/${encodeURIComponent(databaseId)}/documents:commit`;

  if (!OPAQUE_PUBLISH_OP_ID_PATTERN.test(options.payload.publishOperationId)) {
    return {
      ok: false,
      outcome: 'rejected',
      status: 400,
      reason: 'invalid_publish_operation_id',
    };
  }

  if (
    (options.payload.status === 'published' && options.payload.publishedAt !== 'REQUEST_TIME') ||
    (options.payload.status === 'unpublished' && options.payload.publishedAt !== null)
  ) {
    return {
      ok: false,
      outcome: 'rejected',
      status: 400,
      reason: 'invalid_published_at_transition',
    };
  }

  const useServerPublishedAt = options.payload.publishedAt === 'REQUEST_TIME';
  const fields: Record<string, FirestoreValue> = {
    status: encodeString(options.payload.status),
    activeBuildId: encodeString(options.payload.activeBuildId),
    launchUrl: encodeString(options.payload.launchUrl),
    buildSizeBytes: encodeInt(options.payload.buildSizeBytes),
    buildFileCount: encodeInt(options.payload.buildFileCount),
    publishOperationId: encodeString(options.payload.publishOperationId),
    publishFencingToken: encodeInt(options.payload.publishFencingToken),
  };
  const fieldPaths = [
    'status',
    'activeBuildId',
    'launchUrl',
    'buildSizeBytes',
    'buildFileCount',
    'publishOperationId',
    'publishFencingToken',
  ];
  const updateTransforms: Array<{ fieldPath: string; setToServerValue: 'REQUEST_TIME' }> = [];

  // Set timestamps server-side via REQUEST_TIME so Firestore rules checking
  // `incoming().updatedAt == request.time` and `incoming().publishedAt == request.time`
  // pass without conflicting literal fields or updateMask entries. On unpublish,
  // clear publishedAt explicitly to null.
  if (useServerPublishedAt) {
    updateTransforms.push({ fieldPath: 'publishedAt', setToServerValue: 'REQUEST_TIME' });
  } else {
    fields.publishedAt = { nullValue: null };
    fieldPaths.push('publishedAt');
  }
  updateTransforms.push({ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' });

  const requestBody = {
    writes: [
      {
        update: {
          name: gameDocPath(options.projectId, options.gameId, databaseId),
          fields,
        },
        updateMask: {
          fieldPaths,
        },
        updateTransforms,
        currentDocument: {
          updateTime: options.expectedUpdateTime,
        },
      },
    ],
  };

  let response: Response;
  try {
    response = await fetchWithTimeout(
      fetchImpl,
      url,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${options.callerIdToken}`,
          'Content-Type': 'application/json; charset=utf-8',
        },
        body: JSON.stringify(requestBody),
      },
      timeoutMs,
    );
  } catch (error) {
    return {
      ok: false,
      outcome: 'ambiguous_timeout',
      reason: isAbortOrTimeoutError(error) ? 'firestore_timeout' : 'firestore_network_error',
    };
  }

  if (response.ok) {
    try {
      const body = (await response.json()) as {
        writeResults?: Array<{ updateTime?: string }>;
        commitTime?: string;
      };
      const updateTime = body.writeResults?.[0]?.updateTime ?? body.commitTime ?? null;
      return { ok: true, updateTime };
    } catch {
      // 2xx with unreadable body means commit likely landed; reconcile before assuming failure.
      return { ok: false, outcome: 'ambiguous_timeout', reason: 'firestore_malformed_ok_response' };
    }
  }

  if (response.status === 403 || response.status === 401) {
    return { ok: false, outcome: 'permission_denied', reason: `firestore_${response.status}` };
  }

  if (response.status === 409 || response.status === 412) {
    return { ok: false, outcome: 'precondition_failed', reason: `firestore_${response.status}` };
  }

  if (response.status === 400) {
    let errorStatus = '';
    try {
      const errBody = (await response.json()) as { error?: { status?: string } };
      errorStatus = errBody.error?.status ?? '';
    } catch {
      // Fall through to generic rejected classification.
    }
    if (errorStatus === 'FAILED_PRECONDITION' || errorStatus === 'ABORTED') {
      return { ok: false, outcome: 'precondition_failed', reason: errorStatus.toLowerCase() };
    }
    return { ok: false, outcome: 'rejected', status: 400, reason: errorStatus || 'firestore_400' };
  }

  if (response.status >= 500 || response.status === 408) {
    return { ok: false, outcome: 'ambiguous_timeout', reason: `firestore_${response.status}` };
  }

  return {
    ok: false,
    outcome: 'rejected',
    status: response.status,
    reason: `firestore_${response.status}`,
  };
}
