export interface D1RunResult {
  success: boolean;
  meta?: { changes?: number };
}

export interface D1PreparedStatementLike {
  bind(...values: unknown[]): D1PreparedStatementLike;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ success: boolean; results?: T[] }>;
  run(): Promise<D1RunResult>;
}

export interface D1DatabaseLike {
  prepare(query: string): D1PreparedStatementLike;
  batch(statements: D1PreparedStatementLike[]): Promise<D1RunResult[]>;
}

export interface R2HttpMetadataLike {
  contentType?: string;
  cacheControl?: string;
}

export interface R2ConditionalLike {
  etagDoesNotMatch?: string;
  etagMatches?: string;
}

export interface R2PutOptionsLike {
  sha256?: string | ArrayBuffer;
  onlyIf?: R2ConditionalLike;
  httpMetadata?: R2HttpMetadataLike;
}

export interface R2ObjectLike {
  key: string;
  size: number;
  etag: string;
  httpMetadata?: R2HttpMetadataLike;
}

export interface R2ObjectBodyLike extends R2ObjectLike {
  body: ReadableStream<Uint8Array>;
}

export interface R2BucketLike {
  put(
    key: string,
    value: ReadableStream<Uint8Array> | ArrayBuffer | ArrayBufferView | Blob | string,
    options?: R2PutOptionsLike,
  ): Promise<R2ObjectLike | null>;
  get(key: string): Promise<R2ObjectBodyLike | null>;
  head(key: string): Promise<R2ObjectLike | null>;
  delete(key: string): Promise<void>;
}

export interface GamesWorkerEnv {
  FIREBASE_PROJECT_ID?: string;
  ALLOWED_ORIGINS?: string;
  GAME_UPLOADS_ENABLED?: string;
  PREVIEW_TOKEN_SECRET?: string;
  BOOTSTRAP_OWNER_EMAIL?: string;
  MAX_ZIP_BYTES?: string;
  MAX_EXTRACTED_BYTES?: string;
  MAX_FILE_BYTES?: string;
  MAX_FILE_COUNT?: string;
  MAX_COMPRESSION_RATIO?: string;
  LOCK_TTL_SECONDS?: string;
  UPLOAD_EXPIRY_SECONDS?: string;
  PREVIEW_TOKEN_TTL_SECONDS?: string;
  MAX_DAILY_BUILDS?: string;
  MAX_DAILY_BYTES?: string;
  GAMES_DB?: D1DatabaseLike;
  GAMES_BUCKET?: R2BucketLike;
}

export interface VerifiedFirebaseUser {
  uid: string;
  email: string | null;
  emailVerified: boolean;
  token: string;
}

export type GameDeliveryStatus = 'draft' | 'published' | 'unpublished' | 'reconciling';

export type BuildStatus =
  | 'uploading'
  | 'ready'
  | 'published'
  | 'archived'
  | 'failed'
  | 'unpublished';

export type PublishOperationType = 'publish' | 'unpublish' | 'rollback';

export type PublishOperationOutcome =
  | 'pending'
  | 'committed'
  | 'committed_reconciled'
  | 'aborted_not_committed'
  | 'aborted_precondition'
  | 'aborted_denied'
  | 'ambiguous';

export interface GamePublishStateRow {
  game_id: string;
  last_fencing_token: number;
  active_build_id: string | null;
  status: GameDeliveryStatus;
  firestore_update_time: string | null;
  updated_at: string;
}

export interface GamePublishLockRow {
  game_id: string;
  fencing_token: number;
  idempotency_key: string;
  operation_type: PublishOperationType;
  target_build_id: string | null;
  previous_build_id: string | null;
  previous_status: GameDeliveryStatus;
  locked_by: string;
  lock_acquired_at: string;
  lock_expires_at: string;
}

export interface GamePublishOperationRow {
  game_id: string;
  fencing_token: number;
  idempotency_key: string;
  build_id: string | null;
  previous_build_id: string | null;
  operation_type: PublishOperationType;
  outcome: PublishOperationOutcome;
  actor_uid: string;
  firestore_update_time: string | null;
  last_error: string | null;
  created_at: string;
  completed_at: string | null;
}

export interface GameBuildRow {
  build_id: string;
  game_id: string;
  storage_prefix: string;
  entry_point: string;
  status: BuildStatus;
  publish_fencing_token: number | null;
  expected_file_count: number;
  expected_total_bytes: number;
  uploaded_file_count: number;
  uploaded_total_bytes: number;
  created_by: string;
  created_at: string;
  finalized_at: string | null;
  expires_at: string;
  published_at: string | null;
}

export interface GameBuildFileRow {
  build_id: string;
  path: string;
  object_key: string;
  content_type: string;
  size_bytes: number;
  sha256_hex: string;
  etag: string | null;
  uploaded_at: string | null;
}

export interface GameIdempotencyRow {
  idempotency_key: string;
  game_id: string;
  operation_type: PublishOperationType;
  fencing_token: number;
  status: 'pending' | 'completed' | 'failed';
  response_status: number | null;
  response_json: string | null;
  created_at: string;
  updated_at: string;
}

export interface FixedLengthStreamLike {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
}

export type FixedLengthStreamFactory = (expectedLength: number) => FixedLengthStreamLike;

export interface UploadManifestFileInput {
  path: string;
  contentType: string;
  sizeBytes: number;
  sha256Hex: string;
}
