# Moni 2.2 – Netzwerk Stufe 1 (Kennzahlen) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Agent und Manager erfassen, speichern und zeigen Pakete, Fehler und verworfene Pakete je Schnittstelle,
Verkehr je Container als Verlauf und TCP-Verbindungen nach Zustand; dazu Standardalarme und ein neuer Netzwerk-Reiter.
Abschluss ist 2.2.0-rc.3, nach dem Probelauf folgt 2.2.0.

**Architecture:** Der Agent liest zusätzliche Spalten aus `/proc/1/net/dev` und zählt TCP-Zustände aus
`/proc/<pid>/net/tcp{,6}` (Host: PID 1, Container: `State.Pid` aus der vorhandenen Inspect-Antwort). Die neuen Werte
kommen ergänzend in den Snapshot (Schema-Version bleibt 1) und über `flatten()` in Prometheus-Ausgabe und Zeitreihen.
Der Manager bekommt per Migration 0008 vier Standardregeln und in der Server-Zusammenfassung den aktuellen
Netzwerkdurchsatz. Das Frontend baut den Netzwerk-Reiter aus und ergänzt die Übersicht.

**Tech Stack:** Python 3.14/FastAPI/SQLite (Backend), React 19, TanStack Query, Recharts, Vitest + msw, Playwright + axe.

**Spec:** `docs/superpowers/specs/2026-12-08-moni-2-2-redesign-netzwerk-design.md` (Abschnitte 2 „Stufe 1“, 5, 6 „Stufe 1“, 7)

## Global Constraints

- Keine neuen Rechte für Agent oder Manager: kein Host-Netzwerk, keine Capabilities, kein Kernel-Tracing; `cap_drop: ALL` und das schreibgeschützte Dateisystem bleiben.
- Keine Adressen speichern oder ausgeben: aus `/proc/<pid>/net/tcp{,6}` wird nur die Zustandsspalte (`st`) gezählt.
- Snapshot-Schema: neue Felder nur ergänzend, `SCHEMA_VERSION` in `backend/moni/collector.py` bleibt `1`.
- Agent 2.1 funktioniert mit Manager 2.2 weiter: fehlende Werte erscheinen als „keine Daten“, nie als Fehler, `NaN` oder 0.
- Jede Leseroutine in `moni/collect/` wirft nie (Fehler → `None` und `log.debug`).
- Keine neuen Abhängigkeiten.
- Alle Texte in `frontend/src/texte/de.ts`, alle Farben nur in `frontend/src/stil/tokens.css`; axe im E2E-Test ohne Verstöße; Tastaturbedienung.
- Keine Unterscheidung nur über Farbe: zweite und weitere Reihen eines Diagramms bleiben gestrichelt (vorhandenes `muster()`).
- Kein KI-Look: keine Verläufe, Leuchteffekte, Emoji.
- Commits enden mit `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Backend-Tests: `cd backend && uv run -q --python 3.14 --with-requirements requirements-dev.txt python -m pytest tests/ -q -W error::DeprecationWarning` (in zsh als Funktion `r() { uv run …; }`, nicht über eine Variable).
- Frontend: `cd frontend && npm run -s lint && npx tsc -b && npx vitest run`.

## Entscheidungen (dem Builder überlassen laut Spec, hier festgelegt)

**Metrik-Namen** (alle kumulativ außer den TCP-Zählern):

| Metrik | Labels | Quelle im Snapshot |
|---|---|---|
| `moni_network_receive_packets` / `moni_network_transmit_packets` | `interface` | `host.network[].rx_packets` / `tx_packets` |
| `moni_network_receive_errors` / `moni_network_transmit_errors` | `interface` | `rx_errors` / `tx_errors` |
| `moni_network_receive_drops` / `moni_network_transmit_drops` | `interface` | `rx_dropped` / `tx_dropped` |
| `moni_container_network_receive_bytes` / `moni_container_network_transmit_bytes` | `name` | `containers[].rx_bytes` / `tx_bytes` (gibt es schon im Snapshot) |
| `moni_tcp_connections` | `state` | `host.tcp` (Netzwerk-Namensraum des Hosts) |
| `moni_container_tcp_connections` | `name`, `state` | `containers[].tcp` |

**TCP-Zustände:** `established` (01), `listen` (0A), `time_wait` (06), `close_wait` (08), alle übrigen → `other`.
Alle fünf Schlüssel sind immer vorhanden (auch mit 0), sobald eine der beiden Dateien lesbar war.
„Lauschende Sockets“ = TCP im Zustand LISTEN. UDP wird nicht gezählt. `sockstat` liefert keine Zustände, deshalb
wird statt `sockstat` die Zustandsspalte aus `tcp`/`tcp6` gezählt.

**Doppelzählung:** Container mit `HostConfig.NetworkMode == "host"` oder `"container:…"` bekommen `tcp: None`,
weil ihr Namensraum schon beim Host oder bei einem anderen Container zählt.

**Standardalarme** (Migration 0008, Funktion `increase` über 300 s, also „im Fenster von 5 Minuten“, `for_seconds` 0,
je `interface`):

| Name | Metrik | Warnung | Kritisch |
|---|---|---|---|
| Netzwerkfehler (Empfang) | `moni_network_receive_errors` | ≥ 10 | ≥ 100 |
| Netzwerkfehler (Senden) | `moni_network_transmit_errors` | ≥ 10 | ≥ 100 |
| Verworfene Pakete (Empfang) | `moni_network_receive_drops` | ≥ 100 | ≥ 1000 |
| Verworfene Pakete (Senden) | `moni_network_transmit_drops` | ≥ 100 | ≥ 1000 |

Begründung für den PR: Echte Fehler (CRC, Frame) sollten auf einer gesunden Leitung fast nie auftreten, schon 10 in
5 Minuten deuten auf Kabel, Treiber oder Duplex-Probleme hin. Verwerfungen beim Empfang zählt der Kernel auch für
harmlose Fälle (unbekannte Protokolle, volle Puffer bei Lastspitzen), daher liegt die Schwelle zehnmal höher.

**Release:** Diese Stufe endet mit 2.2.0-rc.3 (Probelauf auf srv-rg). 2.2.0 ist danach ein eigener kleiner
Release-PR und nicht Teil dieses Plans.

## Review Focus

1. Agent 2.1 liefert keine der neuen Felder → Netzwerk-Reiter, Übersicht und Kennzahlleiste zeigen „keine Daten“ (kein Absturz, kein `NaN`, keine 0). Abgedeckt in Task 4 und 5.
2. Zähler fallen zurück (Neustart des Hosts oder eines Containers) → keine negativen Raten im Frontend, `increase` zählt den Neustand als Zuwachs. Abgedeckt in Task 4 (Rate) und Task 3 (Regeln nutzen vorhandenes `increase`, Test mit Rückfall).
3. `/proc/<pid>/net/tcp` nicht lesbar (Container zwischen Liste und Lesen beendet, `hidepid` auf dem Host) → `tcp: None`, keine Ausnahme, Rest des Snapshots vollständig. Abgedeckt in Task 2.
4. Container im Host-Netzwerk oder mit `network_mode: container:…` → nicht doppelt gezählt. Abgedeckt in Task 2.
5. Zeile in `/proc/net/dev` mit zu wenigen Spalten (alte Kernel, kaputte Zeile) → nur diese Schnittstelle fehlt. Abgedeckt in Task 1.

---

### Task 1: Pakete, Fehler, Verwerfungen je Schnittstelle und Container-Verkehr als Metrik

**Files:**
- Modify: `backend/moni/collect/host.py` (`read_net_counters`)
- Modify: `backend/moni/collector.py` (`derive`, Abschnitt `network`)
- Modify: `backend/moni/metrics_model.py` (`HELP`, `flatten`)
- Test: `backend/tests/test_host.py`, `backend/tests/test_collector.py`, `backend/tests/test_metrics_model.py`, `backend/tests/test_prometheus.py`

**Interfaces:**
- Produces: `read_net_counters(proc: str) -> dict[str, dict[str, int]] | None` mit Schlüsseln je Schnittstelle
  `rx_bytes, rx_packets, rx_errors, rx_dropped, tx_bytes, tx_packets, tx_errors, tx_dropped` (Spalten 0–3 und 8–11
  nach dem Doppelpunkt). Snapshot `host.network[]` bekommt zusätzlich `rx_packets, tx_packets, rx_errors, tx_errors,
  rx_dropped, tx_dropped` (kumulativ); `rx_bytes_per_second`/`tx_bytes_per_second` bleiben unverändert.
- Produces: die sechs Schnittstellen-Metriken und die zwei Container-Verkehrsmetriken aus der Tabelle oben, jeweils mit `HELP`-Text.

- [ ] **Step 1: Failing tests schreiben**
  - `test_host.py::test_net_counters_liest_pakete_fehler_verwerfungen`: eine `net/dev`-Zeile `eth0: 100 10 1 2 0 0 0 0 200 20 3 4 0 0 0 0` ergibt `{"rx_bytes": 100, "rx_packets": 10, "rx_errors": 1, "rx_dropped": 2, "tx_bytes": 200, "tx_packets": 20, "tx_errors": 3, "tx_dropped": 4}`.
  - `test_host.py::test_net_counters_ueberspringt_kurze_zeile`: Zeile `eth1: 1 2 3` fehlt im Ergebnis, `eth0` ist da (Review Focus 5).
  - `test_collector.py::test_derive_reicht_paketzaehler_durch`: `host.network[0]` enthält die sechs neuen Felder mit den Rohwerten, die Raten stimmen weiter.
  - `test_metrics_model.py::test_flatten_netzwerk_zaehler`: ein Snapshot mit den Feldern ergibt je Metrik ein Sample mit Label `interface=eth0`; ein Container mit `rx_bytes=5, tx_bytes=7, name="web"` ergibt `moni_container_network_receive_bytes{name="web"} 5` und `…transmit_bytes … 7`.
  - `test_metrics_model.py::test_flatten_ohne_neue_felder`: ein Snapshot im Format von 2.1 (nur `rx_bytes`/`tx_bytes`) ergibt keine der neuen Metriken und keinen Fehler.
  - `test_prometheus.py`: jede neue Metrik steht mit `# HELP` und `# TYPE … gauge` in der Ausgabe.

- [ ] **Step 2: Tests laufen lassen, sie schlagen fehl**

- [ ] **Step 3: Umsetzen.** `read_net_counters` behält die Filter (`lo`, `docker0`, `veth*`, `br-*`). Eine Zeile mit weniger als 12 Feldern oder nicht-numerischen Werten wird übersprungen. `derive` nimmt die Rohwerte aus dem Dict, die Raten nur für Bytes wie bisher.

- [ ] **Step 4: Tests grün, ganze Backend-Suite grün**

- [ ] **Step 5: Commit** `feat(agent): Pakete, Fehler und Verwerfungen je Schnittstelle, Container-Verkehr als Metrik`

### Task 2: TCP-Verbindungen nach Zustand (Host und Container)

**Files:**
- Modify: `backend/moni/collect/host.py` (neu `read_tcp_states`)
- Modify: `backend/moni/collect/docker.py` (`container_metrics`, `collect_containers`)
- Modify: `backend/moni/collector.py` (`read_raw`, `derive`)
- Modify: `backend/moni/metrics_model.py` (`HELP`, `flatten`)
- Test: `backend/tests/test_host.py`, `backend/tests/test_docker.py`, `backend/tests/test_collector.py`, `backend/tests/test_metrics_model.py`

**Interfaces:**
- Consumes: `Settings.host_proc`.
- Produces: `read_tcp_states(proc: str, pid: int | str) -> dict[str, int] | None` mit den fünf Schlüsseln
  `established, listen, time_wait, close_wait, other`. Liest `{proc}/{pid}/net/tcp` und `…/tcp6`, zählt die vierte
  Spalte (`st`, hex) ab der zweiten Zeile. `None` nur, wenn keine der beiden Dateien lesbar ist.
- Produces: `container_metrics(client, c, host_total_mem_bytes, stats_timeout, inspect_timeout, proc: str) -> dict`
  setzt `m["tcp"]` (Default `None`); `collect_containers` reicht `settings.host_proc` durch.
- Produces: Snapshot `host.tcp: dict[str, int] | None`, `containers[].tcp: dict[str, int] | None`; Metriken
  `moni_tcp_connections{state}` und `moni_container_tcp_connections{name,state}`.

- [ ] **Step 1: Failing tests schreiben**
  - `test_host.py::test_tcp_states_zaehlt_zustaende`: `tcp` mit Zeilen im Zustand `01, 01, 0A, 06`, `tcp6` mit `0A, 08, 02` ergibt `{"established": 2, "listen": 2, "time_wait": 1, "close_wait": 1, "other": 1}`.
  - `test_host.py::test_tcp_states_nur_tcp4_lesbar`: ohne `tcp6` zählt nur `tcp`, Ergebnis ist kein `None`.
  - `test_host.py::test_tcp_states_nicht_lesbar`: ohne beide Dateien `None`, keine Ausnahme (Review Focus 3).
  - `test_host.py::test_tcp_states_gibt_keine_adressen_zurueck`: das Ergebnis hat genau die fünf Schlüssel und nur `int`-Werte.
  - `test_docker.py::test_container_tcp_aus_pid`: Inspect mit `State.Pid=4242`, `HostConfig.NetworkMode="bridge"` und einer Fake-Datei `{proc}/4242/net/tcp` setzt `m["tcp"]`.
  - `test_docker.py::test_container_tcp_host_netzwerk_nicht_doppelt` (parametrisiert für `"host"` und `"container:abc"`): `m["tcp"] is None` (Review Focus 4).
  - `test_docker.py::test_container_tcp_gestoppt`: ein nicht laufender Container hat `tcp is None`.
  - `test_collector.py::test_derive_tcp`: `host.tcp` steht im Snapshot; ist es `None`, kommt die Warnung `"TCP-Verbindungen nicht lesbar"` dazu.
  - `test_metrics_model.py::test_flatten_tcp`: `host.tcp` mit fünf Zuständen ergibt fünf Samples `moni_tcp_connections{state=…}`; ein Container `web` ergibt `moni_container_tcp_connections{name="web",state=…}`.

- [ ] **Step 2: Tests laufen lassen, sie schlagen fehl**

- [ ] **Step 3: Umsetzen.** `read_raw` setzt `"tcp": hostmod.read_tcp_states(proc, 1)` im Host-Block, `derive` übernimmt es nach `host.tcp`. In `container_metrics` nach dem Inspect: Pid > 0 und NetworkMode nicht `host` und nicht mit `container:` beginnend → `read_tcp_states(proc, pid)`.

- [ ] **Step 4: Tests grün, ganze Backend-Suite grün**

- [ ] **Step 5: Commit** `feat(agent): TCP-Verbindungen nach Zustand für Host und Container`

### Task 3: Manager – Standardalarme, Netzwerk in der Zusammenfassung, Doku

**Files:**
- Create: `backend/moni/manager/migrations/0008_netzwerk_alarme.sql`
- Modify: `backend/moni/manager/api.py` (`_summary`)
- Modify: `docs/alarme.md` (Tabelle „Standardregeln“), `docs/api/openapi-manager.json`, `docs/api/openapi-agent.json` (neu erzeugen)
- Test: `backend/tests/test_db.py`, `backend/tests/test_users.py`, `backend/tests/test_servers.py`, `backend/tests/test_alert_rules.py` oder `test_alerting.py`, `backend/tests/test_manager_api.py`

**Interfaces:**
- Consumes: die Metriken aus Task 1.
- Produces: vier Regeln aus der Tabelle „Standardalarme“ (Spalten wie in `0004_alerts.sql`: `func='increase'`, `window_seconds=300`, `op='>='`, `for_seconds=0`, `key_labels='["interface"]'`, `require_prior_ok=0`).
- Produces: `summary.network_bytes_per_second: float | None` = Summe von `rx_bytes_per_second + tx_bytes_per_second` über alle Einträge in `host.network`, die beide Werte als Zahl haben; `None`, wenn kein Eintrag beide hat.

- [ ] **Step 1: Failing tests schreiben**
  - DB-Version 7 → 8 überall, wo Tests sie erwarten (`grep -rn "== 7\|v7\|0008_x" backend/tests`); die Test-Migration in `_bad_dir` heißt jetzt `0009_x.sql`, die Erwartungen werden „Migration 9“, `bak-v8-*`, `migrate == 9`.
  - `test_db.py::test_migration_8_legt_netzwerkregeln_an`: nach dem Migrieren gibt es die vier Regeln mit genau den Werten aus der Tabelle.
  - `test_alerting.py::test_netzwerkfehler_regel_feuert_nach_zuwachs`: Zeitreihe `moni_network_receive_errors{interface="eth0"}` mit Werten 0 → 15 innerhalb von 300 s ergibt Warnung; 0 → 150 ergibt kritisch; ein Rückfall 100 → 5 zählt nicht negativ (Review Focus 2).
  - `test_manager_api.py::test_summary_netzwerk`: Snapshot mit zwei Schnittstellen (100+50, 10+5) ergibt `165.0`; ein Snapshot im Format 2.1 ohne Raten ergibt `None`.

- [ ] **Step 2: Tests laufen lassen, sie schlagen fehl**

- [ ] **Step 3: Umsetzen.** Migration mit Kommentar `-- 2.2: Standardalarme für Netzwerkfehler und verworfene Pakete`, `INSERT … SELECT` im Stil von `0004_alerts.sql`. `_summary` liest die Raten direkt aus `snap["host"]["network"]` (nicht über `flatten`, die Raten sind keine Metriken). Neue Zeilen in `docs/alarme.md`:

  | Netzwerkfehler (Empfang/Senden) | mindestens 10 / 100 Fehler in 5 min, je Schnittstelle | sofort |
  | Verworfene Pakete (Empfang/Senden) | mindestens 100 / 1000 verworfene Pakete in 5 min, je Schnittstelle | sofort |

  OpenAPI neu erzeugen: `python -m moni.cli openapi --role agent > ../docs/api/openapi-agent.json` und `--role manager > ../docs/api/openapi-manager.json`.

- [ ] **Step 4: Tests grün, ganze Backend-Suite grün**

- [ ] **Step 5: Commit** `feat(manager): Standardalarme für Netzwerkfehler, Durchsatz in der Server-Zusammenfassung`

### Task 4: Netzwerk-Reiter im Serverdetail

**Files:**
- Modify: `frontend/src/api/typen.ts` (Snapshot: `host.network[]` sechs neue Felder optional, `host.tcp?`, `containers[].tcp?`; `Server.summary.network_bytes_per_second?`)
- Modify: `frontend/src/texte/metriken.ts` (Namen für die acht neuen Metriken, Einheit `anzahl` bzw. `bytes`)
- Modify: `frontend/src/seiten/server/Netzwerk.tsx`, `frontend/src/seiten/server/Verlauf.tsx` (nur der Zweig `nurNetzwerk`), `frontend/src/texte/de.ts`
- Test: `frontend/src/seiten/server/serverdetail.test.tsx`

**Interfaces:**
- Consumes: Snapshot-Felder aus Task 1 und 2, Zeitreihen über `verlaufOptionen(serverId, metric, label, bereichMs)`, `punkteDerSerie`, `rateDerSerie`, `Diagramm` mit `zaehler: true`.
- Produces: Der Reiter zeigt von oben nach unten:
  1. Diagramm Durchsatz des Hauptinterfaces (wie heute).
  2. Diagramm „Fehler und verworfene Pakete · {name}“ für das Hauptinterface mit vier Reihen (`zaehler: true`, Format „{n}/s“): Fehler empfangen, Fehler gesendet, verworfen empfangen, verworfen gesendet. Mit `optional`, damit es bei einem Agent 2.1 entfällt.
  3. Tabelle Schnittstellen: Spalten Schnittstelle, Empfangen/s, Gesendet/s, Pakete/s (empfangen + gesendet), Fehler (10 min), Verworfen (10 min), Gesamt. „Fehler (10 min)“ = Zuwachs von rx+tx-Fehlern zwischen erstem und letztem Punkt im vorhandenen 10-Minuten-Fenster, Rückfall zählt den neuen Stand (wie `rate()`).
  4. Tabelle „TCP-Verbindungen“ aus dem Snapshot: Zeilen „Host“ und jeder laufende Container mit `tcp`, Spalten Aufgebaut, Lauschend, TIME_WAIT, CLOSE_WAIT, Andere. Fehlt `host.tcp` und hat kein Container `tcp`: Leerzustand „Keine Daten zu Verbindungen. Der Agent liefert sie ab Version 2.2.“
  5. Tabelle „Verkehr je Container“: Spalten Container, Empfangen/s, Gesendet/s; Raten aus den Zeitreihen `moni_container_network_*_bytes` (eine Abfrage je Metrik für alle Namen, letzte Rate je Name wie bei den Schnittstellen). Container ohne Werte zeigen „nicht verfügbar“ (`server.nv`) wie heute. Ohne jeden Wert: Leerzustand „Noch kein Verlauf je Container.“
- Neue Texte (de.ts, Abschnitt `server`): `diagrammNetzFehler: 'Fehler und verworfene Pakete · {name}'`, `fehlerEmpfangen: 'Fehler empfangen'`, `fehlerGesendet: 'Fehler gesendet'`, `verworfenEmpfangen: 'Verworfen empfangen'`, `verworfenGesendet: 'Verworfen gesendet'`, `paketeJeS: 'Pakete/s'`, `fehler10: 'Fehler (10 min)'`, `verworfen10: 'Verworfen (10 min)'`, `tcpTitel: 'TCP-Verbindungen'`, `tcpHost: 'Host'`, `tcpAufgebaut: 'Aufgebaut'`, `tcpLauschend: 'Lauschend'`, `tcpTimeWait: 'TIME_WAIT'`, `tcpCloseWait: 'CLOSE_WAIT'`, `tcpAndere: 'Andere'`, `tcpLeer: 'Keine Daten zu Verbindungen. Der Agent liefert sie ab Version 2.2.'`, `containerVerkehr: 'Verkehr je Container'`, `containerVerkehrLeer: 'Noch kein Verlauf je Container.'`.

- [ ] **Step 1: Failing tests schreiben** (in `serverdetail.test.tsx`, Muster der vorhandenen Netzwerk-Tests)
  - „Netzwerk-Reiter zeigt Pakete, Fehler und Verwerfungen je Schnittstelle“: Verlauf `moni_network_receive_errors` 0 → 4 und `…transmit_errors` 0 → 1 im Fenster ergibt in der Zeile `eth0` die Zelle `5` unter „Fehler (10 min)“.
  - „Fehler-Zähler mit Rückfall zählt den neuen Stand“: 100 → 3 ergibt `3` (Review Focus 2).
  - „TCP-Tabelle mit Host und Containern“: Snapshot mit `host.tcp = {established: 12, listen: 5, time_wait: 3, close_wait: 0, other: 1}` und Container `web` mit `tcp` zeigt die Zeilen „Host“ und „web“ mit diesen Zahlen.
  - „Verkehr je Container aus dem Verlauf“: zwei Punkte `moni_container_network_receive_bytes{name="web"}` 0 und 1500 im Abstand von 15 s ergeben „100 B/s“ (Format wie `formatWert` für Bytes) in der Zeile `web`.
  - „Agent 2.1: Netzwerk-Reiter ohne neue Felder“: Snapshot nur mit `rx_bytes`/`tx_bytes`, leere Verläufe für die neuen Metriken → Schnittstellen-Tabelle wie bisher, „nicht verfügbar“ in den neuen Spalten, Leerzustände von TCP und Container-Verkehr sichtbar, im Dokument kein `NaN` (Review Focus 1).
  - axe ohne Verstöße auf dem Netzwerk-Reiter (vorhandenes Muster mit `axe(container)`).

- [ ] **Step 2: Tests laufen lassen, sie schlagen fehl**

- [ ] **Step 3: Umsetzen.** Tabellen mit den vorhandenen Bausteinen `Tabelle`, `Zeilenkopf`, `Zelle num`, `Leerzustand`; Zahlen mit `formatWert` aus `texte/metriken.ts`. Keine neuen Farben.

- [ ] **Step 4: Frontend-Prüfung grün** (lint, `tsc -b`, alle Vitest-Tests)

- [ ] **Step 5: Commit** `feat(ui): Netzwerk-Reiter mit Fehlern, Verwerfungen, TCP-Verbindungen und Verkehr je Container`

### Task 5: Übersicht – Speicher und Netzwerk im Diagramm, Netzwerk in der Kennzahlleiste

**Files:**
- Modify: `frontend/src/seiten/server/verlaufsdaten.ts` (neu `kombiniere`)
- Modify: `frontend/src/seiten/uebersicht/Lastdiagramm.tsx`, `frontend/src/seiten/uebersicht/Kennzahlleiste.tsx`, `frontend/src/texte/de.ts`
- Test: `frontend/src/seiten/server/verlaufsdaten.test.ts`, `frontend/src/seiten/uebersicht/uebersicht.test.tsx`

**Interfaces:**
- Consumes: `summary.network_bytes_per_second` aus Task 3, `rateDerSerie`, `punkteDerSerie`.
- Produces: `kombiniere(serien: Punkt[][], art: 'max' | 'summe'): Punkt[]` fasst Punkte mit gleichem `ts` zusammen
  (`avg` und `max` jeweils per Maximum bzw. Summe), sortiert nach `ts`.
- Produces: Umschalter im Lastdiagramm mit vier Werten in dieser Reihenfolge: CPU, RAM, Speicher, Netzwerk.
  - Speicher: Metrik `moni_filesystem_usage_percent`, alle Serien eines Servers mit `kombiniere(…, 'max')` (der vollste Einhängepunkt), Format Prozent.
  - Netzwerk: je Server zwei Abfragen (`moni_network_receive_bytes`, `moni_network_transmit_bytes`), jede Serie über `rateDerSerie`, dann alle mit `kombiniere(…, 'summe')`; Format `formatWert('moni_network_receive_bytes', w) + '/s'`.
- Produces: fünfte Kennzahl „Netzwerk“: Summe von `summary.network_bytes_per_second` über alle Server mit Zahl, formatiert als Bytes/s; ohne jeden Wert `karte.keineDaten`.
- Neue Texte: `karte.netzwerk: 'Netzwerk'` (`karte.speicher` gibt es schon), `uebersicht.diagrammTitelSpeicher: 'Speicher-Auslastung'`, `uebersicht.diagrammTitelNetz: 'Netzwerk-Durchsatz'`, `uebersicht.kennNetz: 'Netzwerk'`, `uebersicht.kennNetzUnter: 'Empfangen und gesendet, alle Server'`.

- [ ] **Step 1: Failing tests schreiben**
  - `verlaufsdaten.test.ts::kombiniere max und summe`: Serien `[{ts:1,avg:10,max:10},{ts:2,avg:20,max:20}]` und `[{ts:1,avg:30,max:30}]` ergeben bei `'max'` `ts 1 → 30, ts 2 → 20`, bei `'summe'` `ts 1 → 40, ts 2 → 20`; leere Eingabe ergibt `[]`.
  - `uebersicht.test.tsx` „Umschalter hat CPU, RAM, Speicher und Netzwerk“: vier Radios in dieser Reihenfolge, Wahl von „Netzwerk“ fragt beide Netzwerkmetriken ab und zeigt die Legende mit „/s“.
  - „Kennzahl Netzwerk summiert alle Server“: zwei Server mit `network_bytes_per_second` 1000 und 500 zeigen „1,5 kB/s“ (oder was `formatWert` für 1500 Bytes liefert, im Test aus `formatWert` berechnen statt hart kodieren); ohne Werte „keine Daten“ (Review Focus 1).

- [ ] **Step 2: Tests laufen lassen, sie schlagen fehl**

- [ ] **Step 3: Umsetzen.** `MESSWERTE` bekommt pro Eintrag die Metriken und die Art der Zusammenfassung; die Abfragen bleiben bei `MAX_LINIEN` Servern.

- [ ] **Step 4: Frontend-Prüfung grün**

- [ ] **Step 5: Commit** `feat(ui): Übersicht mit Speicher und Netzwerk im Diagramm und in der Kennzahlleiste`

### Task 6: Version 2.2.0-rc.3

**Files:**
- Modify: `backend/moni/__init__.py`, `frontend/package.json`, `frontend/package-lock.json` (nur die Versionszeilen von Moni selbst), `compose.agent.yaml`, `compose.manager.yaml`, `docs/api/openapi-*.json` (neu erzeugen), `CHANGELOG.md`
- Modify: `frontend/e2e/smoke.spec.ts` nur, wenn der Netzwerk-Reiter neue Überschriften hat, auf die der Schritt `reiter('Netzwerk', …)` wartet

- [ ] **Step 1:** Alle Vorkommen von `2.2.0-rc.2` bzw. `2.2.0rc2` in den genannten Dateien auf `2.2.0-rc.3` bzw. `2.2.0rc3` heben (`grep -rn "2\.2\.0-rc\.2\|2\.2\.0rc2" --exclude-dir=node_modules --exclude-dir=docs/superpowers`).
- [ ] **Step 2:** CHANGELOG-Abschnitt `## [2.2.0-rc.3] – <Datum>` oben: Einleitung mit der Migration (Datenbank-Version 8, Sicherung `moni.db.bak-v7-…`, Rückweg nur mit Sicherung), danach Punkte für: neue Netzwerkwerte im Agent (Pakete, Fehler, Verwerfungen, TCP-Verbindungen, Verkehr je Container), vier neue Standardalarme mit ihren Schwellen, Netzwerk-Reiter, Übersicht mit Speicher und Netzwerk. Hinweis: Agents auf 2.1 liefern die neuen Werte nicht, alles andere funktioniert weiter.
- [ ] **Step 3:** `python scripts/ci/check_version.py` und `python scripts/ci/check_docs.py` grün, ganze Backend- und Frontend-Suite grün.
- [ ] **Step 4: Commit** `chore(release): 2.2.0-rc.3 – Netzwerk Stufe 1`

Danach: PR gegen `main`, CI grün abwarten, Merge und Tag `v2.2.0-rc.3` nur mit Freigabe (den Tag setzt der Betreiber).
Probelauf auf srv-rg: Prüfen, dass `host.tcp` und `containers[].tcp` dort Werte haben (Rechte für `/proc/<pid>/net`).
Erst danach folgt der Release-PR 2.2.0.
