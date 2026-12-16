-- Default rules for inodes, disk load and the services and processes an agent watches (MONI_WATCH_SERVICES,
-- MONI_WATCH_PROCESSES). Without watched names or new agents these metrics are missing and the rules never fire.
INSERT OR IGNORE INTO alert_rules (name, metric, func, window_seconds, op, warning, critical, for_seconds, key_labels, require_prior_ok, created_at, updated_at)
SELECT name, metric, 'value', NULL, op, warning, critical, for_seconds, key_labels, 0, strftime('%s','now'), strftime('%s','now')
FROM (
  SELECT 'Inodes running out' AS name, 'moni_filesystem_inodes_usage_percent' AS metric, '>' AS op, 80 AS warning, 90 AS critical, 300 AS for_seconds, '["mountpoint"]' AS key_labels
  UNION ALL SELECT 'Disk busy', 'moni_disk_busy_percent', '>', 90, NULL, 600, '["device"]'
  UNION ALL SELECT 'Service stopped', 'moni_service_up', '<', NULL, 1, 60, '["service"]'
  UNION ALL SELECT 'Process not running', 'moni_process_count', '<', NULL, 1, 60, '["process"]'
);
