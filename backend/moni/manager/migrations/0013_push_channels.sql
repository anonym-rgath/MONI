-- 3.1: push services as alert channels. The CHECK constraint on kind can only change with a table rebuild (foreign
-- keys are off during migrations, so alert_outbox keeps its rows and points at the new table after the rename).
CREATE TABLE alert_channels_new (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('webhook','email','ntfy','telegram','discord','slack','teams','pushover','gotify')),
  config TEXT NOT NULL,                 -- JSON without secrets
  secret_enc TEXT,                      -- SecretBox: JSON {"url"?, "hmac"?, "password"?, "token"?, "topic"?, "user_key"?}
  min_severity TEXT NOT NULL DEFAULT 'warning' CHECK (min_severity IN ('warning','critical')),
  enabled INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL);
INSERT INTO alert_channels_new SELECT id, name, kind, config, secret_enc, min_severity, enabled, created_at FROM alert_channels;
DROP TABLE alert_channels;
ALTER TABLE alert_channels_new RENAME TO alert_channels;
