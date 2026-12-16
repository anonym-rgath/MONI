-- Default rule for custom check scripts (MONI_CHECKS_DIR on the agent). moni_script_status is 0 OK, 1 warning,
-- 2 critical, 3 unknown (no result, timeout): unknown counts as critical. Without scripts the rule never fires.
INSERT OR IGNORE INTO alert_rules (name, metric, func, window_seconds, op, warning, critical, for_seconds, key_labels, require_prior_ok, created_at, updated_at)
VALUES ('Script check failed', 'moni_script_status', 'value', NULL, '>', 0, 1, 0, '["script"]', 0, strftime('%s','now'), strftime('%s','now'));
