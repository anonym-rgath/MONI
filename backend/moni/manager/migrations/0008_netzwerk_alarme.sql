-- 2.2: Standardalarme für Netzwerkfehler und verworfene Pakete
INSERT OR IGNORE INTO alert_rules (name, metric, func, window_seconds, op, warning, critical, for_seconds, key_labels, require_prior_ok, created_at, updated_at)
SELECT name, metric, 'increase', 300, '>=', warning, critical, 0, '["interface"]', 0, strftime('%s','now'), strftime('%s','now')
FROM (
  SELECT 'Netzwerkfehler (Empfang)' AS name, 'moni_network_receive_errors' AS metric, 10 AS warning, 100 AS critical
  UNION ALL SELECT 'Netzwerkfehler (Senden)', 'moni_network_transmit_errors', 10, 100
  UNION ALL SELECT 'Verworfene Pakete (Empfang)', 'moni_network_receive_drops', 100, 1000
  UNION ALL SELECT 'Verworfene Pakete (Senden)', 'moni_network_transmit_drops', 100, 1000
);
