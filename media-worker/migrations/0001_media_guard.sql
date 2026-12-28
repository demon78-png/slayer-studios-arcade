-- Slayer Arcade M11.2 — Persistent Zero-Budget Media Guard Schema (Cloudflare D1 Free)
-- Tracks global/per-user daily quotas, single-use upload nonces (replay protection),
-- and deletion/upload audit history without relying on in-memory Worker counters.

CREATE TABLE IF NOT EXISTS upload_quotas (
  bucket_key TEXT PRIMARY KEY,
  day_utc TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_upload_quotas_day ON upload_quotas(day_utc);

CREATE TABLE IF NOT EXISTS upload_nonces (
  public_id TEXT PRIMARY KEY,
  owner_uid TEXT NOT NULL,
  purpose TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_upload_nonces_owner ON upload_nonces(owner_uid, created_at);
CREATE INDEX IF NOT EXISTS idx_upload_nonces_expires ON upload_nonces(expires_at);

CREATE TABLE IF NOT EXISTS media_audit (
  id TEXT PRIMARY KEY,
  actor_uid TEXT NOT NULL,
  action TEXT NOT NULL,
  purpose TEXT,
  public_id TEXT NOT NULL,
  outcome TEXT NOT NULL,
  detail TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_media_audit_actor ON media_audit(actor_uid, created_at);
