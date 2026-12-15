-- 3.1: alerts for data Moni already has (disk forecast, certificates, failed deliveries, restarts) and a one-off
-- notice when a watched container or file system disappears.
ALTER TABLE alert_rules ADD COLUMN notify_missing INTEGER NOT NULL DEFAULT 0;

-- New event 'missing': the CHECK constraint can only change with a table rebuild (foreign keys are off during
-- migrations, so alert_outbox keeps its rows and points at the new table after the rename).
CREATE TABLE alert_events_new (
  id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, rule_id INTEGER, rule_name TEXT NOT NULL,
  server_id INTEGER, server_name TEXT NOT NULL, key TEXT NOT NULL, event TEXT NOT NULL
  CHECK (event IN ('firing','resolved','changed','reminder','missing')), severity TEXT, value REAL, threshold REAL,
  reason TEXT, muted INTEGER NOT NULL DEFAULT 0);
INSERT INTO alert_events_new SELECT id, ts, rule_id, rule_name, server_id, server_name, key, event, severity, value,
  threshold, reason, muted FROM alert_events;
DROP TABLE alert_events;
ALTER TABLE alert_events_new RENAME TO alert_events;
CREATE INDEX alert_events_ts ON alert_events(ts);

INSERT OR IGNORE INTO alert_rules (name, metric, func, window_seconds, op, warning, critical, for_seconds, key_labels, require_prior_ok, created_at, updated_at)
SELECT name, metric, 'value', NULL, op, warning, critical, 0, key_labels, 0, strftime('%s','now'), strftime('%s','now')
FROM (
  SELECT 'Disk full soon' AS name, 'moni_filesystem_days_until_full' AS metric, '<' AS op, 14 AS warning, 3 AS critical, '["mountpoint"]' AS key_labels
  UNION ALL SELECT 'Certificate expiring', 'moni_cert_days_left', '<', 21, 7, '["cert"]'
  UNION ALL SELECT 'Alert delivery failed', 'moni_alert_delivery_failures', '>=', 1, NULL, '["channel"]'
  UNION ALL SELECT 'Server restarted', 'moni_host_uptime_seconds', '<', 900, NULL, '[]'
);

-- Only the seed rules (old or new name); rules written by hand keep their behavior.
UPDATE alert_rules SET notify_missing = 1
WHERE (metric = 'moni_container_up' AND name IN ('Container stopped', 'Container gestoppt'))
   OR (metric = 'moni_filesystem_usage_percent' AND name IN ('File system full', 'Dateisystem voll'));
