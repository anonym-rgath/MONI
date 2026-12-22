# API

Agent and manager each have a versioned HTTP API under `/api/v1`. It is a product of its own: it can be used without
the web interface and integrated into scripts, Prometheus or Grafana.

- Specification (OpenAPI): [`api/openapi-agent.json`](api/openapi-agent.json) and
  [`api/openapi-manager.json`](api/openapi-manager.json). Both live in the repository and are checked against the code
  in the tests.
- Interactive documentation of the running instance: `/api/v1/docs`, only with `MONI_API_DOCS=1` (off by default; then
  reachable without sign-in, see [Installation](installation.md#variables)).
- The agent specification describes the variant with TLS (`MONI_TLS=on`). With `MONI_TLS=off` the routes under
  `/api/v1/tls/` and `/api/v1/tokens` are missing.

## Authentication

Scripts and third-party systems send an API token as `Authorization: Bearer <TOKEN>`:

```
curl -H "Authorization: Bearer <TOKEN>" https://manager.example.org:8443/api/v1/servers
```

(`-k` or `--cacert` depending on the certificate, see [Pairing](pairing.md#the-managers-ca); `-k` checks nothing and is
only meant for trying things out; verify the CA download there by its fingerprint.) The manager's web interface uses a
session cookie with CSRF protection instead. `GET /api/v1/health` is reachable without sign-in and only returns `ok`.

## Tokens and scopes

- **Scope `read`:** read routes. **Scope `admin`:** additionally the routes that change things (servers, users,
  alerts, tokens).
- On the **agent** tokens are always `read`. Create them with the CLI
  (`docker compose -f compose.agent.yaml exec moni-agent python -m moni.cli token create --name prometheus --expires-days 90`),
  or for paired agents in the manager (agent tokens). The agent accepts its own token routes only with the manager
  certificate.
- On the **manager** an admin creates tokens in the interface (**Administration, API tokens**), with
  `POST /api/v1/tokens` and `{"name": "...", "scope": "read", "expires_days": 90}` or with the CLI
  (`python -m moni.cli token create --name ... --scope read`).
- The token is **shown only once, when it is created**; only a hash is stored. It has an expiry date (1 to 3650 days)
  and can be revoked individually (`token revoke`, `DELETE /api/v1/tokens/{id}`).
- **Expiry on the manager:** without `expires_days` a token created through the API or the interface expires after
  **90 days**. Only an explicit `"expires_days": null` (in the interface: clear the field) yields a token without
  expiry. Tokens created with the CLI expire only with `--expires-days`; the same applies to agent tokens.
- **Creator:** a token created through the API or the interface belongs to the signed-in user (if a token creates a
  token, the new one inherits the owner). If the account is disabled or deleted, the token is invalid at once; after
  re-enabling it is valid again. Tokens created with the CLI or before 2.1 have no creator and apply independently of
  accounts.
- `GET /api/v1/tokens` and the interface show the creator (`created_by`) and the last use (`last_used_at`, to the hour).

## Error format

All errors follow RFC 9457 (`Content-Type: application/problem+json`):

```json
{"type": "about:blank", "title": "Unauthorized", "status": 401, "detail": "…", "code": "sign_in_failed"}
```

`detail` is an English text without secrets and may change. Clients evaluate `code`: the code is stable. Errors that
FastAPI itself produces (e.g. 404 for unknown paths, 405) have no `code` field.

### Error codes

| Code | Status | Meaning |
|------|--------|---------|
| `alert_not_found` | 404 | Alert not open or no longer firing |
| `agent_already_paired` | 409 | Agent is already paired |
| `agent_token_not_found` | 404 | Agent token unknown |
| `agent_unreachable` | 502 | Agent unreachable |
| `body_too_large` | 413 | Request too large |
| `browser_session_only` | 400 | Only possible with a browser session |
| `certificate_mismatch` | 422 | Certificate does not match the key |
| `channel_not_found` | 404 | Alert channel unknown |
| `check_not_found` | 404 | Service check unknown |
| `credentials_unreadable` | 500 | Stored agent credentials cannot be decrypted (master key changed?) |
| `config_invalid` | 422 | Not a moni configuration file, or a version or section that cannot be read |
| `conflict` | 409 | Conflict, e.g. name or email already taken (`detail` names it) |
| `csrf_invalid` | 403 | CSRF token missing or invalid |
| `database_busy` | 503 | Database busy, try again |
| `enroll_in_progress` | 409 | The agent is registering with this enrollment token right now |
| `enroll_token_invalid` | 401 | Enrollment token unknown, expired or used up |
| `enrollment_not_found` | 404 | Agent installation unknown |
| `internal_error` | 500 | Internal error |
| `invalid_input` | 422 | Invalid value (`detail` names the reason) |
| `invalid_label` | 422 | Parameter `label` not in the form `key:value` |
| `invalid_mute` | 422 | Mute not in the future or longer than 30 days |
| `invalid_parameters` | 422 | Parameters missing or not matching the schema |
| `invalid_time` | 422 | Time is not an ISO 8601 timestamp with time zone |
| `log_source_not_found` | 404 | Container or service unknown, or nothing logged yet |
| `logs_disabled` | 409 | Logs are switched off on the host (`MONI_LOGS=1`) |
| `logs_not_supported` | 501 | No such logs on this host (no Docker, service logs on Windows) |
| `logs_unavailable` | 503 | The logs cannot be read on the host (socket proxy, journal rights) |
| `local_account_only` | 400/422 | Local accounts only |
| `manager_certificates_unreadable` | 500 | Manager certificates not readable |
| `maintenance_window_not_found` | 404 | Maintenance window unknown |
| `manager_only` | 403 | Manager only |
| `no_fields` | 422 | No field to change given |
| `no_measurement` | 503 | No measurement yet |
| `no_snapshot` | 404 | No snapshot yet |
| `not_for_push` | 422 | Not possible for an agent that connects to the manager |
| `not_push` | 422 | The server does not connect to the manager |
| `not_ready` | 503 | Not ready yet |
| `not_signed_in` | 401 | Not signed in |
| `oidc_consumer_issuer` | 422 | Microsoft: tenant-specific issuer URL required |
| `paired_only` | 422 | Paired servers only |
| `pairing_failed` | 409/500/502/504 | Pairing failed (`detail` names the reason) |
| `pairing_token_invalid` | 401 | Pairing token invalid (agent and `POST /api/v1/servers`) |
| `permission_denied` | 403 | Role not sufficient |
| `push_only_name` | 422 | An agent that connects to the manager is added with a name only |
| `push_token_invalid` | 401 | Push token missing or invalid (`POST /api/v1/ingest`) |
| `provider_not_found` | 404 | SSO provider unknown |
| `provider_unreachable` | 422 | SSO provider unreachable |
| `rate_limited` | 429 | Too many requests or failed attempts (`Retry-After`) |
| `rule_not_found` | 404 | Alert rule unknown |
| `schema_unsupported` | 422 | Snapshot schema version not supported |
| `scope_missing` | 403 | Token lacks the required scope |
| `server_disabled` | 403 | The server is disabled in the manager (`POST /api/v1/ingest`) |
| `server_not_found` | 404 | Server unknown |
| `setup_complete` | 409 | Initial setup already completed |
| `setup_token_invalid` | 403 | Setup token invalid |
| `sign_in_failed` | 401 | Sign-in failed |
| `status_page_not_public` | 404 | The status page is not public or switched off (`GET /api/v1/status/public`) |
| `status_page_off` | 404 | The status page is switched off (`GET /api/v1/status`) |
| `token_invalid` | 401 | Token missing or invalid |
| `token_not_found` | 404 | Token unknown |
| `token_or_pairing_code` | 422 | Give either `token` or `pairing_code` |
| `too_many_points` | 422 | More than 500 points in one request (`POST /api/v1/ingest`) |
| `two_factor_mandatory` | 403 | Skipping the 2FA setup is not allowed (`POST /api/v1/auth/totp/skip`) |
| `user_not_found` | 404 | User unknown |

## Metrics and readiness

| Path | Role | Authentication | Content |
|---|---|---|---|
| `/metrics` | agent | `read` | Host metrics in Prometheus format |
| `/api/v1/metrics` | manager | `read` | The manager's own metrics in Prometheus format |
| `/api/v1/ready` | both | none | 200 when ready, otherwise 503 |

`/api/v1/ready` is public and without details. On the agent 200 means that a first measurement exists; on the manager
that the database answers and the polling service runs.

The agent's host metrics (`/metrics`). The manager stores the same series and alert rules use these names. Counters
marked "cumulative" count since the interface or container started; use `increase` in rules and `rate()` in
Prometheus.

| Name | Labels | Meaning |
|---|---|---|
| `moni_host_cpu_usage_percent` | – | Host CPU usage in percent |
| `moni_host_load1`, `moni_host_load5`, `moni_host_load15` | – | Load average over 1, 5, 15 minutes |
| `moni_host_memory_total_bytes`, `moni_host_memory_used_bytes` | – | Total and used memory |
| `moni_host_memory_usage_percent` | – | Memory usage in percent |
| `moni_host_swap_used_bytes` | – | Used swap |
| `moni_host_uptime_seconds`, `moni_host_processes` | – | Uptime, number of processes |
| `moni_host_temperature_celsius` | `zone`, `id` | Temperature per zone |
| `moni_host_updates_pending`, `moni_host_updates_security` | – | Package updates not installed yet, and those from a security source ([details](installation.md#package-updates-and-restart-required)); only hosts with `apt` |
| `moni_host_reboot_required` | – | 1 if the host asks for a restart after an update |
| `moni_filesystem_size_bytes`, `moni_filesystem_used_bytes`, `moni_filesystem_usage_percent` | `mountpoint`, `device`, `fstype` | Size, use and usage per file system |
| `moni_filesystem_inodes_usage_percent` | `mountpoint`, `device`, `fstype` | Share of used inodes; missing where the file system has no inode limit (btrfs, NTFS) |
| `moni_disk_read_bytes`, `moni_disk_write_bytes` | `device` | Bytes read and written per whole disk (cumulative) |
| `moni_disk_busy_percent` | `device` | Share of time the disk was busy; missing in the first cycle |
| `moni_service_up` | `service` | 1 if a service from `MONI_WATCH_SERVICES` runs |
| `moni_process_count` | `process` | Number of processes with a name from `MONI_WATCH_PROCESSES` |
| `moni_script_status` | `script` | Result of a [check script](checks.md#script-checks): 0 OK, 1 warning, 2 critical, 3 unknown |
| `moni_network_receive_bytes`, `moni_network_transmit_bytes` | `interface` | Bytes per interface (cumulative) |
| `moni_network_receive_packets`, `moni_network_transmit_packets` | `interface` | Packets per interface (cumulative) |
| `moni_network_receive_errors`, `moni_network_transmit_errors` | `interface` | Errors per interface (cumulative) |
| `moni_network_receive_drops`, `moni_network_transmit_drops` | `interface` | Dropped packets per interface (cumulative) |
| `moni_tcp_connections` | `state` | Host TCP connections per state |
| `moni_container_up` | `name`, `image`, `status` | 1 if the container is running |
| `moni_container_cpu_usage_percent` | `name` | Container CPU usage; missing in the first cycle after the agent or container starts |
| `moni_container_memory_usage_bytes` | `name` | Container memory usage |
| `moni_container_network_receive_bytes`, `moni_container_network_transmit_bytes` | `name` | Container traffic (cumulative) |
| `moni_container_tcp_connections` | `name`, `state` | Container TCP connections per state |
| `moni_container_restarts` | `name` | Restarts of the container |
| `moni_container_healthy` | `name` | 1 if the health check reports healthy (only containers with a health check) |
| `moni_docker_up` | – | 1 if the Docker API is reachable |
| `moni_snapshot_timestamp_seconds` | – | Time of the snapshot (Unix seconds) |
| `moni_build_info` | `role`, `version` | Always 1 |

A series is missing when the host does not provide it. The [Windows agent](windows.md#what-is-measured) has no load
average and no temperature, and an agent with `DOCKER_API_BASE=off` sends no container series and no `moni_docker_up`.
In the snapshot (`GET /api/v1/snapshot` on the agent, `GET /api/v1/servers/{id}/snapshot` on the manager) `docker` is
then `null`. `host.os` names the operating system: `family` (`linux` or `windows`) and `name` (for example
`Windows Server 2022 Standard (21H2)`; on Linux `PRETTY_NAME` from `/etc/os-release`, `null` if the file is not
mounted). Older agents send no `host.os`. `host.disks` lists per disk `device`, the counters `read_bytes`,
`write_bytes`, `busy_ms` and the rates `read_bytes_per_second`, `write_bytes_per_second` and `busy_percent`;
`host.services` (`name`, `running`) and `host.watched_processes` (`name`, `count`) are empty lists without watched
names. `host.script_checks` lists the results of [check scripts](checks.md#script-checks) (`name`, `status` `ok`,
`warning`, `critical` or `unknown`, `text`, `duration_seconds`, `ran_at`), `null` without a checks folder.
`host.updates` has `pending`, `security` (numbers) and `reboot_required` (boolean), each `null` where the host does
not provide it; older agents send no `host.updates`. File systems
carry `inodes_total`, `inodes_used` and `inodes_usage_percent` (`null` without a limit). The warnings "Disk counters not
readable", "Services not readable (cgroup tree missing)" and "Watched processes not readable" name a part the agent
could not read.

Alert rules can also use metrics the manager computes itself and does not export: `moni_server_up`,
`moni_filesystem_days_until_full`, `moni_cert_days_left`, `moni_alert_delivery_failures` and the
[service check](checks.md#alerts) metrics `moni_check_up`, `moni_check_response_seconds` and `moni_check_cert_days_left`
(see [Alerts](alerts.md#metrics-computed-by-the-manager)). Rules carry the field `notify_missing`, and alert events have
the value `missing` besides `firing`, `resolved`, `changed` and `reminder`.

The manager's own metrics (`/api/v1/metrics`):

| Name | Type | Labels | Meaning |
|---|---|---|---|
| `moni_build_info` | gauge | `role`, `version` | Always 1 |
| `moni_manager_server_up` | gauge | `server` | 1 if the server was reachable at the last poll |
| `moni_manager_poll_duration_seconds` | gauge | `server` | Duration of the last poll |
| `moni_manager_poll_errors_total` | counter | `server` | Failed polls since process start |
| `moni_manager_poll_cycle_duration_seconds` | gauge | – | Duration of the last poll cycle (only after the first cycle) |
| `moni_manager_db_size_bytes` | gauge | – | Size of the database file including WAL |

Disabled servers are missing from the series `moni_manager_server_up`, `moni_manager_poll_duration_seconds` and
`moni_manager_poll_errors_total`, so that `moni_manager_server_up == 0` does not fire permanently for a server that was
switched off on purpose.

`moni_manager_poll_errors_total` also counts the case "agent returns no new data". A silent agent (running but not
measuring) therefore increases the counter just like an unreachable one.

Prometheus example (token as a file, the agent with its own certificate; `ca_file` is the CA from
[Pairing](pairing.md#the-managers-ca)):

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

The agent certificate contains the host from the URL it was paired with; if it does not match `targets`, set
`tls_config.server_name`. Behind a proxy its certificate applies, and `ca_file` is not needed. An example Grafana
dashboard is described in [Grafana](grafana.md).

## History

`GET /api/v1/servers/{id}/history?metric=…&from=…&to=…` (scope `read`) returns the stored points of a metric, optionally
filtered with `label=key:value` and fixed to `resolution=raw|1m|1h` (default `auto`). Raw points are `[ts, value]`,
rolled-up points `[ts, min, avg, max]`. With `max_points=N` (10 to 10000) every series is thinned to at most N points:
each point then covers `step_seconds` (a multiple of the resolution) and always has the form `[ts, min, avg, max]`,
so peaks stay visible. Without the parameter `step_seconds` is `null` and nothing is thinned. The interface asks for
800 points. Like availability and forecast, this response is compressed by nginx; responses that carry a session,
CSRF token or secret are not (BREACH).

## Availability and disk forecast

Two read routes derive views from the stored history; they need scope `read`:

- `GET /api/v1/servers/{id}/availability?days=30` returns, per 15-minute bucket, the number of minutes with stored
  data (`minutes_per_bucket`, `bucket_seconds`), plus `from`, `to` and `since` (the later of window start and the time the server was added).
  The window is capped at `MONI_RETENTION_MINUTE_DAYS`. A minute counts if a snapshot exists for it. The agent
  buffers snapshots, so a short gap between manager and agent is filled in later; a host that was off has none.
  The interface groups the buckets into local days (15 minutes fit every time zone offset). With `MONI_COLLECT_INTERVAL` above 60 seconds not every minute can
  have data, and the share stays below 100 %.
- `GET /api/v1/servers/{id}/forecast` returns per file system the current size and use, the linear growth per day
  over the last 14 days (hourly averages) and `days_until_full`, only for file systems in the last snapshot. With less than two days of data `enough_data` is
  false; a file system that does not grow has no date.

## Agent installation

Admin routes for the [agent download](pairing.md#installing-an-agent-from-the-manager):

- `POST /api/v1/agent-enrollments` with `{"name": "web-1", "url": "https://web-1.example.org:9810", "os": "linux",
  "manager_url": "https://moni.example.org:8443"}` (`os`: `linux` or `windows`) checks name and URL like pairing and
  answers `201` with the entry plus `filename` and `script`. The script contains the one-time token; it is returned
  only here and cannot be fetched again.
- `GET /api/v1/agent-enrollments` lists waiting installations (`id`, `name`, `url`, `os`, `created_by`,
  `created_at`, `expires_at`) without token or script; expired ones are removed.
- `DELETE /api/v1/agent-enrollments/{id}` cancels one (`204`, `404 enrollment_not_found`).

Without sign-in, for the new agent: `POST /api/v1/agent-enrollments/claim` with the header
`X-Moni-Enroll-Token: <TOKEN>` and `{"pairing_code": "moni-pair-v1:<fingerprint>:<token>"}` (no URL in the code). The
manager pairs the agent at the stored URL and answers `201 {"name": …}`. Errors: `401 enroll_token_invalid` (unknown,
expired or used up; 10 failures per IP in 15 minutes lead to `429`), `409 enroll_in_progress`, `422 invalid_input`,
`pairing_failed` as with `POST /api/v1/servers`.

## Agents that connect to the manager

An agent can send its measurements to the manager instead of being polled
([Installation](installation.md#agent-connects-to-the-manager)):

- `POST /api/v1/servers` with `{"name": "edge-1", "connection": "push"}` (admin, nothing else allowed:
  `422 push_only_name`) adds such a server and answers `201` with the server plus `push_token`. The token is returned
  only here; the manager keeps its SHA-256 hash.
- `POST /api/v1/servers/{id}/push-token` (admin) issues a new token and answers `{"push_token": …}`; the old one stops
  working at once. `422 not_push` for a polled server.
- Every server in `GET /api/v1/servers` has `connection`: `pull` (the manager polls the agent) or `push`.

Without sign-in, for the agent: `POST /api/v1/ingest` with `Authorization: Bearer moni_push_…` and
`{"points": [<snapshot>, …], "info": {…} | null}`, at most 500 points and 1 MiB. Points use the agent's
[snapshot format](#metrics-and-readiness) (`schema_version` 1). The manager answers `200 {"last_ts": …, "received_ts": …}`:
the newest point stored for the server and the newest one received but not yet stored (each `null` if none). The
points are stored with the manager's next poll cycle; a restart before that loses only the received ones, and
`received_ts` then falls back. The agent sends everything after the newer of the two in the next request, so an empty
`points` list is how it asks. Errors:
`401 push_token_invalid` (10 failures per IP in 15 minutes lead to `429`), `403 server_disabled`,
`422 schema_unsupported`, `422 too_many_points`, `422 invalid_input`.

## Reports

`GET /api/v1/reports/monthly?month=2026-11&tz=Europe/Berlin` (scope `read`, `tz` default `UTC`) answers `{"month",
"timezone", "from", "to", "availability_from", "servers": [{"id", "name", "enabled", "availability_percent",
"minutes_counted", "minutes_with_data", "alerts": {"critical", "warning"}}], "checks": [{"id", "name", "kind",
"server", "enabled", "success_percent"}]}`. `to` is now for the current month; `availability_from` is the later of
the month start and the oldest kept minute. Percentages are `null` without data. `422 invalid_input` for a month not
in the form `YYYY-MM`, one that has not started, or an unknown time zone. See [Operations](operations.md#monthly-reports).

## Status page

See [Operations](operations.md#status-page).

- `GET /api/v1/status` (scope `read`) answers `{"title", "updated_at", "overall", "public", "days": [UTC day start,
  …30], "servers": [{"id", "name", "state", "uptime_percent", "days": [percent or null, …30], "public"}], "checks":
  [same], "groups": [{"name", "mode", "state", "uptime_percent", "days", "members": [{"kind": "server" or "check",
  "id", "name", "state"}], "public"}]}`. `overall` is `operational`, `degraded`, `outage`, `maintenance` or `unknown`;
  `state` is `up`, `down`, `maintenance` or `unknown`; `public` on an entry says whether the public page shows it.
  `mode` of a [group](operations.md#groups) is `all` or `any`.
  `404 status_page_off` while the status page is switched off.
- `GET /api/v1/status/public` (no sign-in) answers the same without `public`, without IDs and without group members,
  only for the picked entries, with `Cache-Control: public, max-age=30`. `404 status_page_not_public` while the page is
  not public or switched off.
- `GET /api/v1/status-page` and `PUT /api/v1/status-page` (admins) read and set `{"enabled": bool, "public": bool,
  "title": 1–80 characters, "servers": [IDs], "checks": [IDs], "groups": [{"name": 1–80 characters, unique, "mode": "all" or "any",
  "servers": [IDs], "checks": [IDs], "public": bool}]}`; at most 50 groups, each with at least one member. Unknown IDs
  give `422 invalid_input`. A `PUT` without `groups` or `enabled` keeps the stored value. Recorded as
  `status_page.changed`. `enabled` switches the whole status page; every signed-in user reads it as `status_page` in
  `GET /api/v1/auth/session`.

## Configuration as a file

Admins only (see [Operations](operations.md#configuration-as-a-file)):

- `GET /api/v1/config/export` downloads `{"format": "moni-config", "version": 1, "manager_version", "exported_at",
  "settings", "servers", "rules", "checks", "maintenance_windows", "channels"}` as a file. Entries carry the same
  fields as the matching routes, without IDs, timestamps or state; servers are named (`server`, `parent`), channel
  secrets are left out. Recorded as `config.exported`.
- `POST /api/v1/config/import?dry_run=true` with such a document checks it and answers `{"applied": false,
  "summary": {"create", "update", "unchanged", "skip", "error"}, "entries": [{"section", "name", "action",
  "reason"?}, …]}`. With `dry_run=false` it applies the changes in one transaction (`applied: true`, recorded as
  `config.imported`), unless an entry has an `error`: then nothing changes. Up to 500 entries per section, 1 MiB.
  `422 config_invalid` if the document as a whole cannot be read.

## Logs

[Logs for troubleshooting](installation.md#logs-for-troubleshooting) are read on demand and never stored:

- Manager: `GET /api/v1/servers/{id}/logs?kind=container|service&name=…&lines=100` (admin, `lines` 1 to 500, default
  100). Each call is recorded as `server.logs_viewed`. For the manager's own host it reads directly, otherwise it asks
  the agent.
- Agent: `GET /api/v1/logs` with the same parameters (scope `read`), only with `MONI_LOGS=1`.

Both answer `{"kind", "name", "lines": [{"time", "stream", "priority", "text"}, …]}`, oldest line first. `time` is an
ISO time stamp or `null`, `stream` is `stdout` or `stderr` for containers, `priority` the syslog priority (0 to 7) for
services. Names may contain letters, digits and `@._:+-` (up to 128 characters). Errors: `404 log_source_not_found`,
`409 logs_disabled`, `422 not_for_push`, `501 logs_not_supported`, `503 logs_unavailable`, `502 agent_unreachable`.

## Service checks

[Service checks](checks.md) are read with scope `read` and managed with `admin`:

- `GET /api/v1/checks` lists all checks with their settings and state: `status` (`up`, `down`, `pending` before the
  first run, `disabled`), `last_run`, `last_ok`, `last_seconds`, `last_error` (a fixed text), `cert_not_after`,
  `cert_days_left`, and the share of successful runs `uptime_24h` and `uptime_30d` in percent (`null` without data).
  `GET /api/v1/checks/{id}` returns one.
- `POST /api/v1/checks` with `{"name": "Website", "kind": "http", "target": "https://www.example.org/health",
  "config": {"keyword": "ok"}, "interval_seconds": 60, "timeout_seconds": 10, "server_id": null, "enabled": true}`
  creates one (`201`); only `name`, `kind` and `target` are required. `config` takes the options of the kind (unknown
  ones are rejected). `server_id` names the server the check is shown and alerted on, `null` is the manager's own.
- `PATCH /api/v1/checks/{id}` changes the given fields; changing `kind` without `config` resets the options to the
  defaults of the new kind. `DELETE /api/v1/checks/{id}` deletes one (`204`).
- `GET /api/v1/checks/{id}/history?metric=response_seconds&from=…&to=…&max_points=…` returns the stored points of
  `up`, `response_seconds` or `cert_days_left` (default the last 24 hours) as `{"resolution", "step_seconds",
  "points"}`, in the same point format as the [server history](#history).

Errors: `404 check_not_found`, `409 conflict` (name taken), `422 invalid_input` (`detail` names the field, for example
"Interval must be between 30 and 3600 seconds").

## Agent versions

`GET /api/v1/servers` and `GET /api/v1/servers/{id}` return per server `agent_version`, `os_family` (`linux`,
`windows` or `null` for older agents) and `update_available`: `true` if the agent is older than the manager, `null`
for the manager itself or when a version cannot be read (development builds). `GET /api/v1/servers/{id}` adds
`update_command` for Linux agents that are out of date: the shell command that updates an agent installed from the
manager (`/opt/moni-agent`) to the manager's version. See [Upgrade](upgrade.md#updating-agents).

`agent_info` in the single fetch carries `push` and `auto_update`: `{"enabled", "requested", "last_result":
{"version", "ok", "message", "at"}}` for Windows agents that [update themselves](windows.md#automatic-update)
(`null` for older agents). The manager sends its version to the agents in the header `X-Moni-Manager-Version` on
every poll and as `manager_version` in the answer to `POST /api/v1/ingest`.

## Alert workflow

See [Alerts](alerts.md#acknowledging) for the behavior.

- `GET /api/v1/alerts` (scope `read`) returns per open alert also `key` (the label set as canonical JSON),
  `suppressed_by` (`muted`, `maintenance`, `dependency` or `null`), `acknowledged` (`{"by", "at", "comment"}` or
  `null`) and `flapping_since` (time, `null` unless the alert [flaps](alerts.md#flapping)).
- `GET /api/v1/alert-settings` and `PUT /api/v1/alert-settings` (scope `admin`) carry `remind_minutes` and
  `flap_firings` (0 off, 2 to 20, default 3). A `PUT` without `flap_firings` keeps the stored value. Alert events
  have the value `flapping` besides the others, with `reason` `started` or `stopped`.
- `POST /api/v1/alerts/ack` with `{"rule_id", "server_id", "key", "comment"?}` and `POST /api/v1/alerts/unack` with
  `{"rule_id", "server_id", "key"}` (scope `admin`, `204`). Only firing alerts; otherwise `404 alert_not_found`.
- `GET /api/v1/maintenance-windows` (scope `read`) lists the windows with `active` (true right now).
  `POST /api/v1/maintenance-windows` with `{"name": "Backups", "weekdays": [0, 6], "start": "02:00",
  "duration_minutes": 60, "timezone": "Europe/Berlin", "server_id": null, "tag": "backup", "enabled": true}`
  creates one (`201`; weekdays 0 Monday to 6 Sunday; `server_id` and `tag` both `null` means all servers, not both
  set). `PATCH` and `DELETE /api/v1/maintenance-windows/{id}` change or delete one (scope `admin`). Errors: `404
  maintenance_window_not_found`, `409 conflict` (name taken), `422 invalid_input`.
- `PATCH /api/v1/servers/{id}` takes `enabled`, `tags` and `parent_id` (each optional, at least one); servers carry
  `tags` and `parent_id`. Alert rules take `server_tag` (not together with `server_id`).

## Two-factor authentication

After the password, `POST /api/v1/auth/login` answers with the next stage: `mfa` (2FA is set up, the code is needed) or
`enroll` (not set up).

- `POST /api/v1/auth/totp/skip` completes the sign-in in stage `enroll` without a second factor and answers
  `{"stage": "full"}`. The next sign-in returns `enroll` again. Errors: `403 two_factor_mandatory` if an admin has made 2FA
  mandatory, `401 sign_in_failed` if the account has 2FA or is locked by now, `401 not_signed_in` in any other stage.
- `POST /api/v1/auth/totp/setup` starts the setup. In stage `enroll` the body is empty; signed in, it needs
  `current_password` (no 2FA yet) or `current_code` (change of the authenticator).
- `GET /api/v1/auth/session` carries `two_factor_required`.
- `GET /api/v1/two-factor-policy` returns `{"required": false}`, `PUT` with the same body changes it (both scope
  `admin`).

## Audit log

`GET /api/v1/audit` (admin) returns the audit log page by page (`limit`, `before`), optionally filtered with
`category=signin|users|servers|alerting|tokens|system` and a substring `q`. `GET /api/v1/audit/export` with the same
filters returns the entries as CSV (`text/csv`, at most 100,000 rows); the export itself is recorded as
`audit.exported`. Events, before/after values and hidden fields: [Operations](operations.md#audit-log).

## Regenerating OpenAPI

The files in `docs/api/` are generated. After a change to routes or models (and with every version bump), from the
repository root:

```
cd backend
uv run --python 3.14 --with-requirements requirements-dev.txt python -m moni.cli openapi --role agent > ../docs/api/openapi-agent.json
uv run --python 3.14 --with-requirements requirements-dev.txt python -m moni.cli openapi --role manager > ../docs/api/openapi-manager.json
```

The test `test_openapi_snapshot.py` fails as long as the files differ from the code.
