-- 3.0: appearance (auto/light/dark) replaces darstellung (auto/hell/dunkel); values are mapped.
ALTER TABLE users ADD COLUMN appearance TEXT NOT NULL DEFAULT 'auto' CHECK (appearance IN ('auto', 'light', 'dark'));
UPDATE users SET appearance = CASE darstellung WHEN 'hell' THEN 'light' WHEN 'dunkel' THEN 'dark' ELSE 'auto' END;
ALTER TABLE users DROP COLUMN darstellung;
-- 3.0: English names for the seed alert rules, only where name and metric are unchanged and the new name is free.
-- Alert history keeps the old names (stored data is not translated).
UPDATE alert_rules SET name = 'Server unreachable' WHERE name = 'Server nicht erreichbar' AND metric = 'moni_server_up' AND NOT EXISTS (SELECT 1 FROM alert_rules WHERE name = 'Server unreachable');
UPDATE alert_rules SET name = 'CPU usage' WHERE name = 'CPU-Auslastung' AND metric = 'moni_host_cpu_usage_percent' AND NOT EXISTS (SELECT 1 FROM alert_rules WHERE name = 'CPU usage');
UPDATE alert_rules SET name = 'Memory usage' WHERE name = 'Arbeitsspeicher' AND metric = 'moni_host_memory_usage_percent' AND NOT EXISTS (SELECT 1 FROM alert_rules WHERE name = 'Memory usage');
UPDATE alert_rules SET name = 'File system full' WHERE name = 'Dateisystem voll' AND metric = 'moni_filesystem_usage_percent' AND NOT EXISTS (SELECT 1 FROM alert_rules WHERE name = 'File system full');
UPDATE alert_rules SET name = 'Temperature' WHERE name = 'Temperatur' AND metric = 'moni_host_temperature_celsius' AND NOT EXISTS (SELECT 1 FROM alert_rules WHERE name = 'Temperature');
UPDATE alert_rules SET name = 'Container stopped' WHERE name = 'Container gestoppt' AND metric = 'moni_container_up' AND NOT EXISTS (SELECT 1 FROM alert_rules WHERE name = 'Container stopped');
UPDATE alert_rules SET name = 'Restart loop' WHERE name = 'Restart-Schleife' AND metric = 'moni_container_restarts' AND NOT EXISTS (SELECT 1 FROM alert_rules WHERE name = 'Restart loop');
UPDATE alert_rules SET name = 'Docker API unreachable' WHERE name = 'Docker-API nicht erreichbar' AND metric = 'moni_docker_up' AND NOT EXISTS (SELECT 1 FROM alert_rules WHERE name = 'Docker API unreachable');
UPDATE alert_rules SET name = 'Network errors (receive)' WHERE name = 'Netzwerkfehler (Empfang)' AND metric = 'moni_network_receive_errors' AND NOT EXISTS (SELECT 1 FROM alert_rules WHERE name = 'Network errors (receive)');
UPDATE alert_rules SET name = 'Network errors (transmit)' WHERE name = 'Netzwerkfehler (Senden)' AND metric = 'moni_network_transmit_errors' AND NOT EXISTS (SELECT 1 FROM alert_rules WHERE name = 'Network errors (transmit)');
UPDATE alert_rules SET name = 'Dropped packets (receive)' WHERE name = 'Verworfene Pakete (Empfang)' AND metric = 'moni_network_receive_drops' AND NOT EXISTS (SELECT 1 FROM alert_rules WHERE name = 'Dropped packets (receive)');
UPDATE alert_rules SET name = 'Dropped packets (transmit)' WHERE name = 'Verworfene Pakete (Senden)' AND metric = 'moni_network_transmit_drops' AND NOT EXISTS (SELECT 1 FROM alert_rules WHERE name = 'Dropped packets (transmit)');
