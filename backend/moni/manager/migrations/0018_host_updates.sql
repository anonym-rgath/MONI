-- Default rules for package updates and the restart flag the agent reads (collect/updates.py). Both wait a day, so
-- that unattended upgrades and a planned restart can do their work first. Hosts without the data never fire.
INSERT OR IGNORE INTO alert_rules (name, metric, func, window_seconds, op, warning, critical, for_seconds, key_labels, require_prior_ok, created_at, updated_at)
SELECT name, metric, 'value', NULL, '>', 0, NULL, 86400, '[]', 0, strftime('%s','now'), strftime('%s','now')
FROM (
  SELECT 'Security updates pending' AS name, 'moni_host_updates_security' AS metric
  UNION ALL SELECT 'Restart required', 'moni_host_reboot_required'
);
