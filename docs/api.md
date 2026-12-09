# API

Agent und Manager haben je eine versionierte HTTP-API unter `/api/v1`. Sie ist ein eigenständiges Produkt: Sie ist
ohne Weboberfläche nutzbar und lässt sich in Skripte, Prometheus oder Grafana einbinden.

- Spezifikation (OpenAPI): [`api/openapi-agent.json`](api/openapi-agent.json) und
  [`api/openapi-manager.json`](api/openapi-manager.json). Beide stehen im Repository und werden in den Tests
  mit dem Code abgeglichen.
- Interaktive Dokumentation der laufenden Instanz: `/api/v1/docs`, nur mit `MONI_API_DOCS=1` (Standard aus; dann ohne
  Anmeldung abrufbar, siehe [Installation](installation.md#variablen)).
- Die Agent-Spezifikation beschreibt die Variante mit TLS (`MONI_TLS=on`). Mit `MONI_TLS=off` fehlen die Routen
  unter `/api/v1/tls/` und `/api/v1/tokens`.

## Anmeldung

Skripte und Fremdsysteme senden einen API-Token als `Authorization: Bearer <TOKEN>`:

```
curl -H "Authorization: Bearer <TOKEN>" https://manager.example.org:8443/api/v1/servers
```

(`-k` bzw. `--cacert` je nach Zertifikat, siehe [Kopplung](kopplung.md#ca-des-managers); `-k` prüft nichts und ist nur zum Ausprobieren gedacht, den CA-Download dort prüfen Sie per Fingerabdruck.) Die Weboberfläche des
Managers nutzt stattdessen ein Session-Cookie mit CSRF-Schutz. `GET /api/v1/health` ist ohne Anmeldung erreichbar
und liefert nur `ok`.

## Tokens und Scopes

- **Scope `read`:** lesende Routen. **Scope `admin`:** zusätzlich ändernde Routen (Server, Benutzer, Alarme, Tokens).
- Am **Agent** sind Tokens immer `read`. Anlegen per CLI
  (`docker compose -f compose.agent.yaml exec moni-agent python -m moni.cli token create --name prometheus --expires-days 90`),
  oder für gekoppelte Agents im Manager (Agent-Tokens). Die Token-Routen des Agents selbst nimmt er nur mit dem Manager-Zertifikat an.
- Am **Manager** erzeugt ein Admin Tokens in der Oberfläche (**Verwaltung, API-Tokens**), per
  `POST /api/v1/tokens` mit `{"name": "...", "scope": "read", "expires_days": 90}` oder per CLI
  (`python -m moni.cli token create --name ... --scope read`).
- Der Token wird **nur bei der Erzeugung einmal angezeigt**, gespeichert wird nur ein Hash. Er hat ein Ablaufdatum
  (1 bis 3650 Tage) und ist einzeln widerrufbar (`token revoke`, `DELETE /api/v1/tokens/{id}`).
- **Ablauf am Manager:** Ohne `expires_days` läuft ein über die API oder Oberfläche angelegter Token nach **90 Tagen** ab.
  Nur ein ausdrückliches `"expires_days": null` (in der Oberfläche: Feld leeren) ergibt einen Token ohne Ablauf. Per CLI
  angelegte Tokens laufen nur mit `--expires-days` ab; Agent-Tokens ebenso.
- **Ersteller:** Ein über die API oder Oberfläche angelegter Token gehört dem angemeldeten Benutzer (legt ein Token einen
  Token an, erbt dieser den Besitzer). Wird das Konto deaktiviert oder gelöscht, ist der Token sofort ungültig; nach dem
  Reaktivieren gilt er wieder. Per CLI und vor 2.1 angelegte Tokens haben keinen Ersteller und gelten unabhängig von Konten.
- `GET /api/v1/tokens` und die Oberfläche zeigen Ersteller (`created_by`) und letzte Nutzung (`last_used_at`, stundengenau).

## Fehlerformat

Alle Fehler folgen RFC 9457 (`Content-Type: application/problem+json`):

```json
{"type": "about:blank", "title": "Unauthorized", "status": 401, "detail": "…", "code": "sign_in_failed"}
```

`detail` ist ein englischer Text ohne Geheimnisse und kann sich ändern. Clients werten `code` aus: Der Code ist stabil.
Fehler, die FastAPI selbst erzeugt (z. B. 404 für unbekannte Pfade, 405), haben kein Feld `code`.

| Code | Status | Bedeutung |
|------|--------|-----------|
| `agent_already_paired` | 409 | Agent ist schon gekoppelt |
| `agent_token_not_found` | 404 | Agent-Token unbekannt |
| `agent_unreachable` | 502 | Agent nicht erreichbar |
| `body_too_large` | 413 | Anfrage zu groß |
| `browser_session_only` | 400 | Nur mit Browser-Sitzung möglich |
| `certificate_mismatch` | 422 | Zertifikat passt nicht zum Schlüssel |
| `channel_not_found` | 404 | Alarmkanal unbekannt |
| `conflict` | 409 | Konflikt, z. B. Name oder E-Mail schon vergeben (`detail` nennt ihn) |
| `csrf_invalid` | 403 | CSRF-Token fehlt oder ist ungültig |
| `database_busy` | 503 | Datenbank gerade belegt, erneut versuchen |
| `internal_error` | 500 | Interner Fehler |
| `invalid_input` | 422 | Wert ungültig (`detail` nennt den Grund) |
| `invalid_label` | 422 | Parameter `label` nicht in der Form `key:value` |
| `invalid_mute` | 422 | Stummschaltung nicht in der Zukunft oder länger als 30 Tage |
| `invalid_parameters` | 422 | Parameter fehlen oder passen nicht zum Schema |
| `invalid_time` | 422 | Zeitpunkt kein ISO-8601-Zeitstempel mit Zeitzone |
| `local_account_only` | 400/422 | Nur für lokale Konten |
| `manager_certificates_unreadable` | 500 | Zertifikate des Managers nicht lesbar |
| `manager_only` | 403 | Nur für den Manager |
| `no_fields` | 422 | Kein Feld zum Ändern angegeben |
| `no_measurement` | 503 | Noch keine Messung vorhanden |
| `no_snapshot` | 404 | Noch kein Snapshot vorhanden |
| `not_ready` | 503 | Noch nicht bereit |
| `not_signed_in` | 401 | Nicht angemeldet |
| `oidc_consumer_issuer` | 422 | Microsoft: mandantenspezifische Issuer-URL nötig |
| `paired_only` | 422 | Nur für gekoppelte Server |
| `pairing_failed` | 409/500/502/504 | Kopplung fehlgeschlagen (`detail` nennt den Grund) |
| `pairing_token_invalid` | 401 | Kopplungs-Token ungültig (Agent und `POST /api/v1/servers`) |
| `permission_denied` | 403 | Rolle reicht nicht |
| `provider_not_found` | 404 | Anmeldeanbieter unbekannt |
| `provider_unreachable` | 422 | Anmeldeanbieter nicht erreichbar |
| `rate_limited` | 429 | Zu viele Anfragen oder Fehlversuche (`Retry-After`) |
| `rule_not_found` | 404 | Alarmregel unbekannt |
| `scope_missing` | 403 | Token hat den nötigen Scope nicht |
| `server_not_found` | 404 | Server unbekannt |
| `setup_complete` | 409 | Ersteinrichtung schon abgeschlossen |
| `setup_token_invalid` | 403 | Setup-Token ungültig |
| `sign_in_failed` | 401 | Anmeldung fehlgeschlagen |
| `token_invalid` | 401 | Token fehlt oder ist ungültig |
| `token_not_found` | 404 | Token unbekannt |
| `token_or_pairing_code` | 422 | Entweder `token` oder `pairing_code` angeben |
| `user_not_found` | 404 | Benutzer unbekannt |

## Metriken und Readiness

| Pfad | Rolle | Anmeldung | Inhalt |
|---|---|---|---|
| `/metrics` | Agent | `read` | Messwerte des Hosts im Prometheus-Format |
| `/api/v1/metrics` | Manager | `read` | Eigenkennzahlen des Managers im Prometheus-Format |
| `/api/v1/ready` | beide | keine | 200, wenn betriebsbereit, sonst 503 |

`/api/v1/ready` ist öffentlich und ohne Details. Beim Agent bedeutet 200, dass es eine erste Messung gibt; beim
Manager, dass die Datenbank antwortet und der Abruf-Dienst läuft.

Eigenkennzahlen des Managers (`/api/v1/metrics`):

| Name | Typ | Labels | Bedeutung |
|---|---|---|---|
| `moni_build_info` | gauge | `role`, `version` | Immer 1 |
| `moni_manager_server_up` | gauge | `server` | 1, wenn der Server zuletzt erreichbar war |
| `moni_manager_poll_duration_seconds` | gauge | `server` | Dauer des letzten Abrufs |
| `moni_manager_poll_errors_total` | counter | `server` | Fehlgeschlagene Abrufe seit Prozessstart |
| `moni_manager_poll_cycle_duration_seconds` | gauge | – | Dauer des letzten Abrufzyklus (erst nach dem ersten Zyklus) |
| `moni_manager_db_size_bytes` | gauge | – | Größe der Datenbankdatei samt WAL |

Deaktivierte Server fehlen in den Serien `moni_manager_server_up`, `moni_manager_poll_duration_seconds` und
`moni_manager_poll_errors_total`, damit `moni_manager_server_up == 0` nicht dauerhaft für einen bewusst abgeschalteten Server feuert.

`moni_manager_poll_errors_total` zählt auch den Fall „Agent liefert keine neuen Daten“. Ein stiller Agent
(läuft, misst aber nicht) erhöht den Zähler also genauso wie ein nicht erreichbarer.

Prometheus-Beispiel (Token als Datei, der Agent mit eigenem Zertifikat; `ca_file` ist die CA aus
[Kopplung](kopplung.md#ca-des-managers)):

```yaml
scrape_configs:
  - job_name: moni-agent
    scheme: https
    metrics_path: /metrics
    authorization:
      credentials_file: /etc/prometheus/moni-agent.token
    tls_config:
      ca_file: /etc/prometheus/moni-ca.crt
    static_configs:
      - targets: ["agent.example.org:9810"]
  - job_name: moni-manager
    scheme: https
    metrics_path: /api/v1/metrics
    authorization:
      credentials_file: /etc/prometheus/moni-manager.token
    tls_config:
      ca_file: /etc/prometheus/moni-ca.crt
    static_configs:
      - targets: ["manager.example.org:8443"]
```

Das Agent-Zertifikat enthält den Host aus der URL, mit der er gekoppelt wurde; passt er nicht zu `targets`, setzen Sie
`tls_config.server_name`. Hinter einem Proxy gilt dessen Zertifikat, dann entfällt `ca_file`.

## OpenAPI neu erzeugen

Die Dateien in `docs/api/` sind erzeugt. Nach einer Änderung an Routen oder Modellen (und bei jedem Versions-Bump)
aus dem Repository-Wurzelverzeichnis:

```
cd backend
uv run --python 3.14 --with-requirements requirements-dev.txt python -m moni.cli openapi --role agent > ../docs/api/openapi-agent.json
uv run --python 3.14 --with-requirements requirements-dev.txt python -m moni.cli openapi --role manager > ../docs/api/openapi-manager.json
```

Der Test `test_openapi_snapshot.py` schlägt fehl, solange die Dateien vom Code abweichen.
