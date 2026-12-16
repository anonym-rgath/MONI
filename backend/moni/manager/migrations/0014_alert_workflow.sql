-- Alert workflow: acknowledging, server dependencies, recurring maintenance windows and server tags.
ALTER TABLE servers ADD COLUMN tags TEXT NOT NULL DEFAULT '[]';           -- JSON list, lower case
ALTER TABLE servers ADD COLUMN parent_id INTEGER REFERENCES servers(id) ON DELETE SET NULL;  -- "depends on"

ALTER TABLE alert_instances ADD COLUMN acked_by TEXT;
ALTER TABLE alert_instances ADD COLUMN acked_at INTEGER;
ALTER TABLE alert_instances ADD COLUMN ack_comment TEXT;

ALTER TABLE alert_rules ADD COLUMN server_tag TEXT;  -- applies to servers with this tag (not together with server_id)

CREATE TABLE maintenance_windows (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE,
  server_id INTEGER REFERENCES servers(id) ON DELETE CASCADE,  -- NULL with tag NULL: all servers
  tag TEXT,
  weekdays INTEGER NOT NULL CHECK (weekdays BETWEEN 1 AND 127),  -- bit 0 Monday ... bit 6 Sunday
  start_minute INTEGER NOT NULL CHECK (start_minute BETWEEN 0 AND 1439),
  duration_minutes INTEGER NOT NULL CHECK (duration_minutes BETWEEN 1 AND 1440),
  timezone TEXT NOT NULL DEFAULT 'UTC',
  enabled INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  CHECK (server_id IS NULL OR tag IS NULL));
