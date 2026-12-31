-- Slayer Arcade Games Worker — M12 Phase 2A.2 Lifecycle & Audit Schema
-- Strictly additive migration (no table rebuilds, no destructive changes).
--
-- Adds:
--   * audit_logs: non-publish operational audit trail (never stores raw preview tokens or secrets).
--   * game_upload_idempotency: retry safety for POST /api/games/:gameId/uploads.
--   * game_build_gc_tombstones: records purged failed/expired builds without altering game_builds status CHECK.
--   * idx_game_builds_status_expires: efficient index for scheduled expiry/GC scans.

CREATE TABLE IF NOT EXISTS audit_logs (
  audit_id TEXT PRIMARY KEY,
  game_id TEXT,
  build_id TEXT,
  actor_uid TEXT,
  action TEXT NOT NULL,
  detail_json TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS game_upload_idempotency (
  idempotency_key TEXT PRIMARY KEY,
  game_id TEXT NOT NULL,
  actor_uid TEXT NOT NULL,
  build_id TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  response_status INTEGER NOT NULL,
  response_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (build_id) REFERENCES game_builds(build_id)
);

CREATE TABLE IF NOT EXISTS game_build_gc_tombstones (
  build_id TEXT PRIMARY KEY,
  game_id TEXT NOT NULL,
  deleted_object_count INTEGER NOT NULL CHECK (deleted_object_count >= 0),
  purged_at TEXT NOT NULL,
  FOREIGN KEY (build_id) REFERENCES game_builds(build_id)
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_game_created ON audit_logs(game_id, created_at);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at);
CREATE INDEX IF NOT EXISTS idx_game_builds_status_expires ON game_builds(status, expires_at);
