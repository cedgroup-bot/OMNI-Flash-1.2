PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS media_archive (
  owner_uid TEXT NOT NULL REFERENCES user_profiles(uid) ON DELETE CASCADE,
  output_id TEXT NOT NULL,
  object_key TEXT NOT NULL UNIQUE,
  sha256 TEXT NOT NULL DEFAULT '',
  size_bytes INTEGER NOT NULL DEFAULT 0 CHECK(size_bytes >= 0),
  content_type TEXT NOT NULL DEFAULT 'video/mp4',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY(owner_uid, output_id)
);

CREATE INDEX IF NOT EXISTS idx_media_archive_owner_created
  ON media_archive(owner_uid, created_at DESC);
