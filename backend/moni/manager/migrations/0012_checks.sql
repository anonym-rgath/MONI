-- 3.1: service checks the manager runs itself (HTTP, TCP, ping, DNS). Results stay on the row for the alert
-- evaluation; the time series (up, response time, certificate) are stored under the manager's own server.
-- server_id only says where a check is shown and alerted; NULL means the manager's own server.
CREATE TABLE checks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,  -- no reuse: the time series are labeled with the ID
  name TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('http', 'tcp', 'ping', 'dns')),
  target TEXT NOT NULL,
  config TEXT NOT NULL DEFAULT '{}',
  interval_seconds INTEGER NOT NULL DEFAULT 60,
  timeout_seconds INTEGER NOT NULL DEFAULT 10,
  server_id INTEGER REFERENCES servers(id) ON DELETE SET NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  revision INTEGER NOT NULL DEFAULT 0,  -- +1 on every change: a probe result of older settings is dropped
  last_run INTEGER,
  last_ok INTEGER,
  last_seconds REAL,
  last_error TEXT,
  cert_not_after INTEGER
);

INSERT OR IGNORE INTO alert_rules (name, metric, func, window_seconds, op, warning, critical, for_seconds, key_labels, require_prior_ok, created_at, updated_at)
SELECT name, metric, 'value', NULL, op, warning, critical, for_seconds, '["check"]', 0, strftime('%s','now'), strftime('%s','now')
FROM (
  SELECT 'Check failed' AS name, 'moni_check_up' AS metric, '<' AS op, NULL AS warning, 1 AS critical, 60 AS for_seconds
  UNION ALL SELECT 'Check slow', 'moni_check_response_seconds', '>', 2, 5, 300
  UNION ALL SELECT 'Check certificate expiring', 'moni_check_cert_days_left', '<', 21, 7, 0
);
