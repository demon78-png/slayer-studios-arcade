-- Slayer Arcade Games Worker — M12 Phase 2A.1 Private-Storage Pilot Schema
-- Dedicated D1 database (isolated from media-worker's MEDIA_DB).
--
-- Key invariants:
--   * Fencing tokens are monotonic PER GAME (never globally unique).
--   * game_publish_state persists the monotonic counter (last_fencing_token) and active delivery state.
--   * game_publish_locks enforces at most one active lock per game plus UNIQUE(game_id, fencing_token).
--   * game_publish_operations keeps immutable audit rows PRIMARY KEY (game_id, fencing_token)
--     so rollbacks (e.g. b1[1] -> b2[2] -> b1[3]) never lose operation history.
--   * game_builds.publish_fencing_token is intentionally NON-UNIQUE (latest stamp reference only).
--   * No public-bucket promotion columns (no promoted_at, no 'promoting' status).

CREATE TABLE IF NOT EXISTS game_publish_state (
  game_id TEXT PRIMARY KEY,
  last_fencing_token INTEGER NOT NULL DEFAULT 0 CHECK (last_fencing_token >= 0),
  active_build_id TEXT,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'published', 'unpublished', 'reconciling')),
  firestore_update_time TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS game_publish_locks (
  game_id TEXT PRIMARY KEY,
  fencing_token INTEGER NOT NULL CHECK (fencing_token >= 1),
  idempotency_key TEXT NOT NULL UNIQUE,
  operation_type TEXT NOT NULL CHECK (operation_type IN ('publish', 'unpublish', 'rollback')),
  target_build_id TEXT,
  previous_build_id TEXT,
  previous_status TEXT NOT NULL DEFAULT 'draft',
  locked_by TEXT NOT NULL,
  lock_acquired_at TEXT NOT NULL,
  lock_expires_at TEXT NOT NULL,
  UNIQUE (game_id, fencing_token),
  FOREIGN KEY (game_id) REFERENCES game_publish_state(game_id)
);

CREATE TABLE IF NOT EXISTS game_publish_operations (
  game_id TEXT NOT NULL,
  fencing_token INTEGER NOT NULL CHECK (fencing_token >= 1),
  idempotency_key TEXT NOT NULL UNIQUE,
  build_id TEXT,
  previous_build_id TEXT,
  operation_type TEXT NOT NULL CHECK (operation_type IN ('publish', 'unpublish', 'rollback')),
  outcome TEXT NOT NULL
    CHECK (outcome IN (
      'pending',
      'committed',
      'committed_reconciled',
      'aborted_not_committed',
      'aborted_precondition',
      'aborted_denied',
      'ambiguous'
    )),
  actor_uid TEXT NOT NULL,
  firestore_update_time TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL,
  completed_at TEXT,
  PRIMARY KEY (game_id, fencing_token),
  FOREIGN KEY (game_id) REFERENCES game_publish_state(game_id)
);

CREATE TABLE IF NOT EXISTS game_builds (
  build_id TEXT PRIMARY KEY,
  game_id TEXT NOT NULL,
  storage_prefix TEXT NOT NULL UNIQUE,
  entry_point TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'uploading'
    CHECK (status IN ('uploading', 'ready', 'published', 'archived', 'failed', 'unpublished')),
  -- Non-unique latest-stamp reference; immutable token history lives in game_publish_operations.
  publish_fencing_token INTEGER,
  expected_file_count INTEGER NOT NULL CHECK (expected_file_count >= 1),
  expected_total_bytes INTEGER NOT NULL CHECK (expected_total_bytes >= 1),
  uploaded_file_count INTEGER NOT NULL DEFAULT 0 CHECK (uploaded_file_count >= 0),
  uploaded_total_bytes INTEGER NOT NULL DEFAULT 0 CHECK (uploaded_total_bytes >= 0),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  finalized_at TEXT,
  expires_at TEXT NOT NULL,
  published_at TEXT,
  UNIQUE (game_id, build_id)
);

CREATE TABLE IF NOT EXISTS game_build_files (
  build_id TEXT NOT NULL,
  path TEXT NOT NULL,
  object_key TEXT NOT NULL UNIQUE,
  content_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL CHECK (size_bytes >= 0),
  sha256_hex TEXT NOT NULL,
  etag TEXT,
  uploaded_at TEXT,
  PRIMARY KEY (build_id, path),
  FOREIGN KEY (build_id) REFERENCES game_builds(build_id)
);

CREATE TABLE IF NOT EXISTS game_idempotency_keys (
  idempotency_key TEXT PRIMARY KEY,
  game_id TEXT NOT NULL,
  operation_type TEXT NOT NULL CHECK (operation_type IN ('publish', 'unpublish', 'rollback')),
  fencing_token INTEGER NOT NULL CHECK (fencing_token >= 1),
  status TEXT NOT NULL CHECK (status IN ('pending', 'completed', 'failed')),
  response_status INTEGER,
  response_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS game_quotas (
  quota_date TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('global', 'user')),
  subject_id TEXT NOT NULL,
  build_count INTEGER NOT NULL DEFAULT 0 CHECK (build_count >= 0),
  byte_count INTEGER NOT NULL DEFAULT 0 CHECK (byte_count >= 0),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (quota_date, scope, subject_id)
);

CREATE INDEX IF NOT EXISTS idx_game_builds_game_status ON game_builds(game_id, status);
CREATE INDEX IF NOT EXISTS idx_game_publish_ops_game_created ON game_publish_operations(game_id, created_at);
CREATE INDEX IF NOT EXISTS idx_game_publish_locks_expires ON game_publish_locks(lock_expires_at);
