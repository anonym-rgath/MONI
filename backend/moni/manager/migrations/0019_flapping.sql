-- Flapping: an alert that keeps firing and resolving is reported once as "flapping" instead of with every change
-- (alerting.py). New event 'flapping': the CHECK constraint can only change with a table rebuild (foreign keys are off
-- during migrations, so alert_outbox keeps its rows and points at the new table after the rename).
CREATE TABLE alert_events_new (
  id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, rule_id INTEGER, rule_name TEXT NOT NULL,
  server_id INTEGER, server_name TEXT NOT NULL, key TEXT NOT NULL, event TEXT NOT NULL
  CHECK (event IN ('firing','resolved','changed','reminder','missing','flapping')), severity TEXT, value REAL,
  threshold REAL, reason TEXT, muted INTEGER NOT NULL DEFAULT 0);
INSERT INTO alert_events_new SELECT id, ts, rule_id, rule_name, server_id, server_name, key, event, severity, value,
  threshold, reason, muted FROM alert_events;
DROP TABLE alert_events;
ALTER TABLE alert_events_new RENAME TO alert_events;
CREATE INDEX alert_events_ts ON alert_events(ts);

-- One row per alert (rule, server, label set) while it flaps; severity of the start, for the end message.
CREATE TABLE alert_flapping (
  rule_id INTEGER NOT NULL REFERENCES alert_rules(id) ON DELETE CASCADE,
  server_id INTEGER NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  key TEXT NOT NULL, since INTEGER NOT NULL, severity TEXT NOT NULL,
  PRIMARY KEY (rule_id, server_id, key)) WITHOUT ROWID;
