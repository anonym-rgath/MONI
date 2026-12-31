# Changelog

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), versions follow
[Semantic Versioning](https://semver.org/). The top versioned section must match the version in
`backend/moni/__init__.py` (`scripts/ci/check_version.py`).

Entries before 3.0.0 are in German.

## [Unreleased]

### Fixed

- On narrow screens, the tabs scroll to the current one. Before, a page opened by its address, such as the **Logs** of a
  server, could show tabs with none marked, because the current one was out of sight.
- The overview says **none critical** below the number of open alerts when all of them are warnings, not **all quiet**.
- In confirmation dialogs, the button keeps the keyboard focus when the action fails, such as deleting a user. Before, the
  focus was lost, and the keyboard had to start over in the dialog.

## [3.2.1] – 2026-12-27

On phones, tabs and tables show that they scroll sideways. No migration, and nothing changes for agents.

### Changed

- The corners of table headers follow the corners of their card.

### Fixed

- On narrow screens, tabs and tables that scroll sideways fade out on the side where more follows. Before, the tabs of
  the server detail seemed to end after **File systems**, with **Network**, **Logs** and **Alerts** out of sight.
  Browsers without CSS scroll timelines (before Chrome and Edge 116, Safari 26 and Firefox 159) show no fade, as before.

## [3.2.0] – 2026-12-22

One structure for all pages, lists and settings of the interface. No migration, and nothing changes for agents.

### Changed

- All pages start the same way: title at one height, one sentence on what the page is for, page-wide controls and the
  one primary button (**Create token**, **Add check** …) on the right, tabs below. Headings that only repeated the
  title or the tab are gone, as are the breadcrumbs in the administration. Longer explanations in **Reports** and on
  the **Status page** open on request and stay part of a printed report.
- Lists and settings are built the same way everywhere: above a list, filters or the number of entries on the left,
  columns and export on the right; every setting is one row with title and text on the left and the card on the right,
  as in the account. The two-factor requirement, which applies at once, is a switch.
- In lists, each entry keeps its most used action as a button (**Edit**, **Change role**); all others, such as
  **Disable**, **Reset 2FA**, **Renew token** or **Delete**, are in the menu **…** next to it.
- The **Status page** has two tabs: **Current state** only shows, **Public page** holds the publication, the servers
  and checks it shows, and the groups, next to their save button.

## [3.1.0] – 2026-12-22

Package updates per host, flapping detection, status page groups, optional two-factor authentication and a tidier menu.
Migrations 0018 and 0019 (database version 19). Agents on 3.0.x keep working; they report package updates once
updated.

### Added

- Pending package updates and "restart required" per host: the agent compares `/var/lib/dpkg/status` with apt's
  package lists (read only, it never runs apt) and reads `/run/reboot-required`; on Windows it reads the restart
  flags of Windows Update. New tile **Updates** in the server detail, metrics `moni_host_updates_pending`,
  `moni_host_updates_security` and `moni_host_reboot_required`, snapshot field `host.updates`, default rules
  **Security updates pending** and **Restart required** (warning after one day, migration 0018)
  ([Package updates and restart required](docs/installation.md#package-updates-and-restart-required)).
- Flapping detection: from the third firing of one alert within an hour, moni sends one message "flapping (started)"
  instead of every change, records the changes in the history and shows "Flapping for …" under open alerts; after an
  hour without a change it ends with the open alert or "flapping (stopped)". Limit `flap_firings` next to the reminder
  (0 off, default 3), new event `flapping`, field `flapping_since` in `GET /api/v1/alerts`, also in the configuration
  file (migration 0019, [Flapping](docs/alerts.md#flapping)).
- Groups on the status page: sum up servers and checks to one entry ("Website" = proxy + app + database), either
  "all must be up" or "one is enough" (redundant servers), with days and 30-day share; optionally on the public page
  without showing the members. Field `groups` in `GET /api/v1/status` and `PUT /api/v1/status-page`
  ([Groups](docs/operations.md#groups)).
- **Users & access › Require two-factor authentication**: makes the setup mandatory again for all local accounts, from
  the next sign-in. Off by default, also after the update. The change is recorded as `totp.policy_changed`.
- Account, Security: accounts without two-factor authentication can set it up there, after confirming the password.
- **Administration › Help** shows the running version of the manager and links to the documentation and the changes of
  exactly this version.

### Changed

- Tidier menu: **Administration** is in a clearer order. **Servers** (formerly "Manage servers", only
  reachable through "Pair server") is one of them, **Users & access** combines users and single sign-on as tabs, and
  the users page explains the roles. The old address `/admin/roles` leads there.
- The server list in the sidebar shows at most eight servers, problems first, and all of them with **Show all**. Account
  and sign-out stay in view at the bottom.
- The page **Checks** is called **Service checks**, as in the reports and on the status page.
- The status page moved from the main menu to **Administration › Status page** and is now visible to admins only; other
  users can use the [public status page](docs/operations.md#public-status-page), which stays off by default. The old
  address `/status` leads there. The API is unchanged: `GET /api/v1/status` still needs only the scope `read`.
- **Administration › Configuration** is now called **Import & export**, which is what the page does. The old address
  leads there.
- Two-factor authentication is optional: local accounts, admins included, can skip the setup. Until it is set up, moni
  asks again at every sign-in. Accounts that have it still need the code; it cannot be skipped.
- The 72-hour deadline after an admin sets a password or resets 2FA now ends with the first complete sign-in, with or
  without a second factor.
- Setting up two-factor authentication ends all other sessions of the account.
- API: `GET /api/v1/auth/session` carries `two_factor_required`; new `POST /api/v1/auth/totp/skip` and
  `GET`/`PUT /api/v1/two-factor-policy`. `POST /api/v1/auth/totp/setup` needs `current_password` when a signed-in
  account has no 2FA yet.
- Lists with deletable entries (alert rules, channels, maintenance windows, checks, users, API tokens, servers, waiting
  installations, SSO providers): after deleting, the message names the entry and stays in view while scrolling. The entry
  fades out once the dialog closes; with "reduce motion" set in the system, it disappears at once.

### Fixed

- Deleting an entry from these lists no longer loses the keyboard focus. It moves to the neighboring entry, or to the
  table or the page title when the list is empty. After revoking an agent token, or canceling that, the focus stays in the
  dialog.

## [3.0.3] – 2026-12-22

Clearer server detail page, visible feedback on buttons and tabs, dependency updates. No migration; agents on 3.0.x
keep working.

### Added

- `CLAUDE.md`: overview of the architecture (roles, folders, path of a measurement through the manager), test
  commands and pitfalls (OpenAPI files, route inventory, tests that fail on macOS).

### Changed

- Server detail: the container table shows state and health check as a colored status badge and lists problems first
  (stopped, then unhealthy, restarting or paused). The summary, which shows five containers, no longer hides stopped ones.
- Buttons, tabs, sidebar entries, the time range and the column picker react visibly to hover and press; some did not
  react at all. On phones the menu slides in. With "reduce motion" set in the system, nothing fades, slides or turns,
  including the arrow in the container table.

### Fixed

- Server detail: while the current values load, a placeholder appears instead of "not available" or "Docker is not
  available on this server."; if loading them fails, the page shows the error.
- Long mount points wrap on narrow screens instead of making the overview, the open alerts and the server detail
  wider than the screen.

### Dependencies

- Only versions at least 14 days old. Frontend: @tanstack/react-query 5.108.7, @fontsource/geist-sans and geist-mono
  5.3.1, vite 8.4.2, msw 3.0.10, typescript-eslint 8.75.0. Backend: uvicorn 0.56.0, httpx2 2.18.1 (tests only). CI:
  actions/setup-node 7.2.0. Replaces Dependabot PRs #148, #156 and #157.
- `frontend/.npmrc` sets `min-release-age=14`: npm now applies the 14-day rule to indirect packages too, not only to
  the ones listed in `package.json`.
- Five indirect frontend packages in 3.0.2 were younger than 14 days, contrary to what its section says. They go back
  to versions that meet the rule: victory-vendor 38.1.1 (part of the interface, through recharts), and for build and
  tests only @mswjs/interceptors 0.45.15, @rolldown/pluginutils 1.1.1, ignore 7.0.17 and postcss 8.5.34.

## [3.0.2] – 2026-12-20

Dependency updates only. No migration; agents on 3.0.x keep working.

### Dependencies

- Frontend, only versions at least 14 days old: @tanstack/react-query 5.108.5, react-router 8.5.3, recharts 3.11.3,
  vite 8.4.1, @vitejs/plugin-react 6.3.1, vitest 5.1.2, typescript-eslint 8.74.0, msw 3.0.9, jsdom 31.0.1,
  @playwright/test 1.65.2, @axe-core/playwright 4.14.1, @testing-library/user-event 14.6.14, @types/node 26.6.11,
  @types/react 19.3.3, globals 17.15.0. Replaces Dependabot PRs #149 and #150. TypeScript stays side by side
  (7.0.2 for `tsc`, 6.0.2 for ESLint and msw): typescript-eslint still needs the TypeScript 6 API.
- Backend: fastapi 0.165.2, cryptography 51.0.1, httpx2 2.18.0 (tests only), and with them pydantic 2.14.4,
  pydantic-core 2.50.5, click 8.5.1, idna 3.21, opentelemetry-api 1.46.1, annotated-doc 0.0.7, typing-inspection
  0.4.5, packaging 26.4 (tests only). Replaces Dependabot PR #151.

## [3.0.1] – 2026-12-18

New owl logo and the product name "moni" in lower case. No migration; agents on 3.0.0 keep working.

### Changed

- New logo: the owl word mark in the sidebar, the mobile header and on the sign-in pages, the owl as favicon. The
  brand colour follows it (teal `#008b78` light, mint `#2dd4bf` dark); the letters take the text colour of the theme.
- The product name is written "moni" (lower case) everywhere, matching the logo: page titles (`Overview – moni`),
  interface texts, notifications (Discord sender name), the API title in the OpenAPI files, the TOTP issuer for new
  authenticator entries (`otpauth://totp/moni:…`), the Grafana dashboard title, scripts, installers and documentation.
  Technical names keep their spelling so existing installations keep working: `MONI_*` variables, the `X-Moni-*`
  headers, the CA name `Moni Manager CA`, and on Windows the service `MoniAgent`, the folders
  `C:\Program Files\Moni Agent` and `C:\ProgramData\Moni`, the firewall rule `Moni Agent` and the task
  `Moni Agent Update`. Authenticator entries created before keep their old name.
- `.gitignore` keeps local Claude Code files (`.claude/settings.local.json`, worktrees) out of the repository; only
  `.claude/rules/` and `.claude/skills/` may be committed.

## [3.0.0] – 2026-12-18

moni in English, a new design and the roadmap from the gap analysis: service and script checks, push channels, an
alert workflow, Windows agents, agents that connect to the manager, logs, reports and a status page. Sums up
`3.0.0-rc.3` to `3.0.0-rc.9`; the details are in their sections below. The update from 2.2 has been tried release
candidate by release candidate: manager on the Pi, agent on srv-rg, rc.9 running on both.

Migrations 0009 to 0017 (database version 9 to 17), applied on start. Back up before the update; moni also creates a
copy before the first migration (`moni.db.bak-v8-…`). There is no way back to 2.x without that backup. Read
[Upgrade](docs/upgrade.md#from-22x-to-300) first: API, notification texts, rule names and interface addresses changed.

### Overview

- English throughout: interface, API error texts with a stable `code`, notifications, logs, scripts, documentation
  and interface addresses (rc.3, rc.4). **Breaking**, see the upgrade page.
- New design system "moni" (Geist, new colors, icons, column picker), availability and storage forecast, redesigned
  sign-in pages (rc.6, rc.9).
- Alerts: rules **Disk full soon**, **Certificate expiring**, **Alert delivery failed**, **Server restarted**,
  "report once when it disappears", a clearer audit log with CSV export (rc.7).
- Service checks (HTTP(S), TCP/TLS, ping, DNS) and script checks from a fixed host folder (rc.8).
- Push channels for ntfy, Telegram, Discord, Slack, Teams, Pushover and Gotify (rc.8).
- Alert workflow: acknowledging, recurring maintenance windows, dependencies between servers, server tags (rc.8).
- Inodes, disk load, watched services and processes (rc.8).
- Agents: install script from the manager, native Windows agent with optional automatic update, agent versions with
  **Update available**, agents that connect to the manager instead of being polled (rc.8).
- Logs for troubleshooting (off by default), monthly reports, a status page (optionally public), configuration
  export and import, a Grafana page (rc.8).

### Added

- Backup command for the manager: `python -m moni.cli backup` writes the whole data directory as one archive
  (`moni-backup-<UTC timestamp>.tgz`, mode 0600) while the manager runs, with the database as a consistent copy, and
  prints its path. Default folder `/data/backups`, another with `--dir`; old archives are not deleted
  ([Backup command](docs/backup.md#backup-command)).

### Fixed

- The manager watches services and processes on its own host: `compose.manager.yaml` now passes
  `MONI_WATCH_SERVICES` and `MONI_WATCH_PROCESSES` on, as `compose.agent.yaml` does. Before, the values in the
  manager's `.env` never reached the container and were ignored without a warning.

### Notes

- Agents on 2.2 keep working with a 3.0 manager; the new values stay empty until the agent is updated. Update the
  agents after the manager ([Updating agents](docs/upgrade.md#updating-agents)).
- If you use your own Compose files, take over the new mounts and variables
  ([Upgrade](docs/upgrade.md#compose-files-and-new-features)).
- Documentation: the upgrade page now covers the whole way from 2.2 to 3.0 (migrations 0009 to 0017, new mounts) and
  no longer names migration 0011 as part of 3.1.

## [3.0.0-rc.9] – 2026-12-17

Seventh release candidate of 3.0. New sign-in pages. No migration.

### Changed

- Sign-in pages redesigned: the form sits on the left with a larger heading and a full-width button, a dark panel on
  the right (from 1024 px width) shows a small product preview. The appearance switch is gone from the sign-in pages;
  they follow the last choice on the device or the system setting. Appearance stays under **Account**.
- Documentation checkup after 3.0.0-rc.8: `SECURITY.md` describes the newer trust boundaries (container logs and
  journal, script checks, Windows automatic update, push agents, public status page, install scripts) and the
  outgoing connections of service checks and channels; the backup page covers agent hosts and the configuration file;
  the README overview, requirements and page names in the interface (**Manage servers**, **Administration**) match the
  current state. `scripts/ci/check_docs.py` now also fails on `MONI_*` variables in the documentation that do not
  exist in the code.

### Fixed

- Documentation: an agent that connects to the manager resends what the manager missed from its ring buffer
  `MONI_BUFFER_SECONDS`; the installation page named a variable `MONI_HISTORY_MINUTES` that does not exist.
- Local test setup (`local/`): the overrides mount the checks folder again, so script checks work there too; the
  pairing step names the current place in the interface.

## [3.0.0-rc.8] – 2026-12-16

Sixth release candidate of 3.0. Service and script checks, push channels, alert workflow, agent install from the
manager, Windows agent, push agents, logs, reports, configuration export and a status page. Migrations 0011 to 0017
(database version 17), applied on start.

### Added

- Agent download: under **Servers, Install agent** the manager creates an install script for Linux (Docker Compose
  in `/opt/moni-agent`) or Windows (service, downloads the release zip and checks its SHA-256). The script carries a
  one-time enrollment token (24 hours, only its hash is stored), the manager address and the manager CA; the new agent
  registers itself with `POST /api/v1/agent-enrollments/claim` and the manager pairs it over the usual mTLS flow at
  the URL the admin entered. Waiting installations are listed and can be canceled (`GET`, `POST`,
  `DELETE /api/v1/agent-enrollments`). New agent variables `MONI_ENROLL_URL`, `MONI_ENROLL_TOKEN`, `MONI_ENROLL_CA`,
  new Compose variable `MONI_AGENT_PORT`, audit events `agent_enrollment.created` and `agent_enrollment.revoked`,
  error codes `enroll_token_invalid`, `enroll_in_progress`, `enrollment_not_found`. Migration 0011 (database version
  11) ([Pairing](docs/pairing.md#installing-an-agent-from-the-manager)).
- Windows agent: the agent runs natively on Windows Server 2016+ and Windows 10/11 (x64) as the service
  `MoniAgent` under its own virtual account, measured through psutil (CPU, memory, page file, drives, network, TCP
  states, uptime, processes; no load average, temperature or Docker). `install.ps1` installs, updates and removes it
  with a firewall rule limited to the manager; settings in `C:\ProgramData\Moni\agent\agent.env`, logs in a rotated
  file (`MONI_LOG_FILE`). The release carries `moni-agent-windows-amd64-<VERSION>.zip` with a `.sha256`; CI builds and
  tests it as a real service on a Windows runner ([Windows agent](docs/windows.md)). Running `install.ps1` again without `-Port`
  keeps the port from `agent.env`.
- Agent: `DOCKER_API_BASE=off` switches off the container measurement for hosts without Docker; the snapshot then has
  `docker: null`, no warning and no `moni_docker_up`, so **Docker API unreachable** does not fire.
- Agent: `host.os` in the snapshot (`family`, `name`), shown under the uptime in the server detail. The Compose files
  mount `/etc/os-release` read-only for it ([Upgrade](docs/upgrade.md#compose-files-and-new-features)).
- Service checks: the manager checks websites (HTTP(S) with expected status, keyword, redirects, TLS verification),
  TCP ports (optionally with TLS), hosts (ping over unprivileged ICMP sockets) and DNS names (A, AAAA, CNAME, MX, TXT,
  NS, optional server and expected value) every 30 to 3600 seconds. New page **Checks** with status, error, response
  time, availability over 24 hours and 30 days and certificate expiry; failing checks are counted in the sidebar. A
  check is shown and alerted on a server of choice (default the manager's own). New metrics `moni_check_up`,
  `moni_check_response_seconds`, `moni_check_cert_days_left` and default rules **Check failed**, **Check slow** and
  **Check certificate expiring**. Routes `GET`, `POST /api/v1/checks`, `GET`, `PATCH`, `DELETE /api/v1/checks/{id}`,
  `GET /api/v1/checks/{id}/history`, error code `check_not_found`, audit events `check.created`, `check.updated`,
  `check.deleted`. Migration 0012 (database version 12) ([Service checks](docs/checks.md)).
- Alert channels for push services: ntfy (own server or ntfy.sh, optional access token), Telegram (bot token and chat
  ID), Discord, Slack and Microsoft Teams (Workflows webhook with an Adaptive Card), Pushover and Gotify. Messages are
  formatted per service with title, color or priority by severity. New channel fields `token`, `topic`, `user_key`,
  `server_url` and `chat_id` on `POST` and `PATCH /api/v1/alert-channels`, new delivery errors "Service unreachable"
  and "Service responds with HTTP …". Migration 0013 (database version 13)
  ([Alerts](docs/alerts.md#push-services)).
- Alert workflow: **acknowledge** a firing alert with an optional comment (no more reminders until it resolves or gets
  worse), recurring **maintenance windows** per weekday and time in a chosen time zone for one server, a tag or all
  servers, and **dependencies** between servers (no alerts for a server while one it depends on is down). Servers get
  up to 10 **tags** that filter the overview and scope rules and maintenance windows. `GET /api/v1/alerts` returns
  `key`, `suppressed_by` and `acknowledged`; new routes `POST /api/v1/alerts/ack`, `POST /api/v1/alerts/unack`,
  `GET`, `POST /api/v1/maintenance-windows`, `PATCH`, `DELETE /api/v1/maintenance-windows/{id}`; `PATCH
  /api/v1/servers/{id}` takes `tags` and `parent_id`, rules take `server_tag`. Error codes `alert_not_found`,
  `maintenance_window_not_found`, audit events `alert.acknowledged`, `alert.unacknowledged`, `maintenance.*`.
  Migration 0014 (database version 14) ([Alerts](docs/alerts.md#acknowledging)).
- Host checks: share of used inodes per file system, disk load per disk (bytes read and written, busy share), and
  watched services and processes from `MONI_WATCH_SERVICES` and `MONI_WATCH_PROCESSES` (Linux: systemd units from
  the cgroup tree, without D-Bus; Windows: services by name). New metrics `moni_filesystem_inodes_usage_percent`,
  `moni_disk_read_bytes`, `moni_disk_write_bytes`, `moni_disk_busy_percent`, `moni_service_up`,
  `moni_process_count`, default rules **Inodes running out**, **Disk busy**, **Service stopped** and **Process not
  running**, a **Services** tab in the server detail. Migration 0015 (database version 15)
  ([Watching services and processes](docs/installation.md#watching-services-and-processes)).
- Agent versions: **Admin, Servers** shows each agent's version and **Update available** when it is older than the
  manager; the server detail shows admins the update command for Linux agents installed from the manager and the
  way for Windows agents. Servers carry `os_family` and `update_available`, the single fetch `update_command`
  ([Updating agents](docs/upgrade.md#updating-agents)).
- Agents can connect to the manager: with `MONI_PUSH_URL` and `MONI_PUSH_TOKEN` the agent sends its measurements to
  `POST /api/v1/ingest` instead of being polled, catching up from its buffer after an outage, so it needs no open
  port. Add such a server with **Agent connects to the manager** (`POST /api/v1/servers` with `connection: "push"`,
  the push token is shown once), renew the token with `POST /api/v1/servers/{id}/push-token`. Servers carry
  `connection`; new error codes `push_only_name`, `push_token_invalid`, `not_push`, `server_disabled`,
  `schema_unsupported`, `too_many_points`; audit event `server.push_token_renewed`. Migration 0016 (database version
  16) ([Agent connects to the manager](docs/installation.md#agent-connects-to-the-manager)).
- Windows agents update themselves when asked to: with `MONI_AUTO_UPDATE=1` the agent installs the release the
  manager runs, through the new scheduled task **Moni Agent Update** (SYSTEM, every 15 minutes). The task takes only
  the version from the agent's wish, downloads the zip from the GitHub release, checks its SHA-256 and never goes back
  to an older version. The manager sends its version as `X-Moni-Manager-Version` and `manager_version`; `agent_info`
  carries `auto_update`, and the server detail shows a failed update. Linux agents keep the update command
  ([Automatic update](docs/windows.md#automatic-update)).
- Monthly reports: the new page **Reports** shows per calendar month (in the browser's time zone) the availability
  of each server, the number of critical and warning alerts and the share of successful runs of each service check,
  with CSV download and a print layout for PDF. Route `GET /api/v1/reports/monthly`
  ([Monthly reports](docs/operations.md#monthly-reports)).
- Status page: the new page **Status page** shows every active server and service check with its state (up, down,
  maintenance, unknown), an overall state and the share of each day over the last 30 days. Admins can also publish
  it without sign-in at `/public/status` (off by default), with a title and only the servers and checks they tick;
  the public page shows names, state and availability, never addresses, errors or alert details. Routes
  `GET /api/v1/status`, `GET /api/v1/status/public`, `GET`, `PUT /api/v1/status-page`, error code
  `status_page_not_public`, audit event `status_page.changed` ([Status page](docs/operations.md#status-page)).
- Documentation page [Grafana](docs/grafana.md) with an example dashboard (`docs/grafana/moni-hosts.json`) for
  Prometheus scraping the agents, and what Prometheus does not see (agents that connect to the manager, service
  checks).
- Configuration as a file: **Admin, Configuration** and `moni.cli config export|import` save alert rules, service
  checks, maintenance windows, alert channels, the reminder interval and server tags and dependencies as JSON and
  import them into the same or another manager. Servers are named, channel secrets are never exported; an import
  matches by name, never deletes, is checked first and applied in one transaction only without errors. Routes
  `GET /api/v1/config/export`, `POST /api/v1/config/import`, error code `config_invalid`, audit events
  `config.exported`, `config.imported` ([Configuration as a file](docs/operations.md#configuration-as-a-file)).
- Script checks: the agent runs the scripts an operator puts into a fixed folder of the host (`./checks` next to
  the Compose file, mounted read-only at `/checks`; `C:\ProgramData\Moni\checks` on Windows) every
  `MONI_CHECKS_INTERVAL` seconds with the plugin exit codes (0 OK, 1 warning, 2 critical, else unknown) and the first
  output line as message. The manager cannot send or start scripts. Only regular, executable files that group and
  others cannot change run, with a small environment and a timeout (`MONI_CHECKS_TIMEOUT`). Results in
  `host.script_checks`, the **Services** tab, metric `moni_script_status{script}` and the default rule **Script check
  failed**. Migration 0017 (database version 17) ([Script checks](docs/checks.md#script-checks)).
- Logs for troubleshooting: admins read the last 50 to 500 lines of a container or systemd service in the new
  server tab **Logs**, fetched from the host on demand and never stored. Switched off by default (`MONI_LOGS=1`);
  containers through the socket proxy, which now allows `GET` on container `logs`, services from the host's journal
  (group `MONI_JOURNAL_GID`, `libsystemd` in the image). Routes `GET /api/v1/servers/{id}/logs` (manager, admin) and
  `GET /api/v1/logs` (agent), error codes `log_source_not_found`, `logs_disabled`, `logs_not_supported`,
  `logs_unavailable`, `not_for_push`, audit event `server.logs_viewed`
  ([Logs for troubleshooting](docs/installation.md#logs-for-troubleshooting)).

### Security

- Images take `login.defs` and `passwd` from the Debian update (CVE-2026-150246).

## [3.0.0-rc.7] – 2026-12-16

Fifth release candidate of 3.0. New alerts, clearer audit log, performance work and cleanup. Migration 0010
(database version 10), applied on start.

### Added

- Audit log: readable event names, grouping by day, filters by area (`category`) and text (`q`) on
  `GET /api/v1/audit`, and CSV export (`GET /api/v1/audit/export`, itself audited). New events
  `access.token_rejected` and `access.denied` (at most once per minute per caller, action and IP),
  `agent_cert.renewed` and `agent_cert.renewal_failed`, `system.started` with the version. Sign-ins record a coarse
  device instead of the User-Agent; changes to users, servers, rules, channels and alert settings carry before and
  after values, secrets only as hidden ([Operations](docs/operations.md#audit-log)).
- History: optional `max_points` on `GET /api/v1/servers/{id}/history`; thinned points carry min, mean and max and the
  response says `step_seconds` ([API](docs/api.md#history)). The interface asks for 800 points.
- Alerts: new default rules **Disk full soon** (storage forecast under 14 / 3 days), **Certificate expiring** (agent
  and manager certificates under 21 / 7 days, also while a server is unreachable), **Alert delivery failed** (a channel
  gave up on a message in the last 24 hours) and **Server restarted** (uptime under 15 minutes). New metrics for rules:
  `moni_filesystem_days_until_full`, `moni_cert_days_left`, `moni_alert_delivery_failures`
  ([Alerts](docs/alerts.md#metrics-computed-by-the-manager)).
- Alerts: rule option "report once when it disappears" (`notify_missing`): a removed container or unmounted file
  system is reported once after the rule's duration, as the new webhook event `missing`. On for the seed rules
  Container stopped and File system full. Migration 0010 (database version 10).

### Changed

- Manager: nginx compresses `/assets/` and the history, availability and forecast responses and caches hashed assets
  for a year; every other response stays uncompressed (BREACH). Snapshots are written in one batch per server.
- Agent: asks Docker for one-shot container stats, so a cycle no longer waits about a second per container. A
  container has no CPU value in its first cycle.
- Interface: the overview chart and sparklines no longer redraw every second.
- Alert channels: validation errors for the SMTP user name, the SMTP password and the HMAC secret name the field in
  English (they were the last German API texts). The CLI help shows `--header NAME=VALUE`.

### Removed

- Unused code and leftovers: the German interface strings (`de.ts`, never loaded; moni stays English only), the
  unused `Bar` component, nine unused interface strings, unused types and exports, `sign_agent` and `set_password`
  (only tests used them) and an unused parameter in the channel validation. German test data, CI step names, element
  ids and comments are English now.
- Docs: the one-time trial run for 3.0.0-rc.1 in [Release](docs/release.md#pre-releases) is now a general section on
  pre-releases; `local/README.md` uses `<VERSION>` and is checked by `check_docs.py`; the stale `PI-SETUP` entries are
  gone from `.gitignore` and `.dockerignore`.

### Dependencies

- Frontend: TypeScript 7.0.2 checks the types (`tsc`, about five times faster). typescript-eslint and msw still need
  the TypeScript 6 API, which 7.0 does not ship, so `typescript` points to the compatibility package
  `@typescript/typescript6` and TypeScript 7 is installed as `@typescript/native`
  ([Contributing](CONTRIBUTING.md#local-development)). @testing-library/jest-dom 8.0.0. Replaces Dependabot PR #88.
- uvicorn 0.55.0; in the release workflow `sigstore/cosign-installer` 4.1.4; for the frontend build cross-spawn 7.1.2 and the
  minimatch pin 11.0.10.

## [3.0.0-rc.6] – 2026-12-15

Fourth release candidate of 3.0. New design and two new views. No migration.

### Added

- Manager: `GET /api/v1/servers/{id}/availability` (minutes with data per hour, up to 30 days) and
  `GET /api/v1/servers/{id}/forecast` (storage trend per file system over 14 days). Both read the stored time series.
- Interface: availability card and storage forecast card on the server summary, Forecast column on the file systems tab.
- Interface: column picker for server, container, alert rule, alert history and user tables; the choice is kept in
  `localStorage`.

### Changed

- Interface: design system "moni" for overview, server detail, alerts and administration. Font Geist Sans and Geist
  Mono instead of IBM Plex Sans and JetBrains Mono, new color tokens, icons, pills and badges.

## [3.0.0-rc.5] – 2026-12-15

Third release candidate of 3.0. Fixes only.

### Fixed

- Agent: the image healthcheck uses the scheme from `MONI_TLS` and asks once. With `MONI_TLS=off` the agent no longer
  logs "Invalid HTTP request received" every 30 seconds.
- Interface: the saved appearance applies before the first paint, the content behind the open mobile menu is inert,
  modal dialogs stop scroll chaining, full-height layouts use dynamic viewport units, the skeleton pulse respects
  reduced motion, one type scale, and segmented controls on the 4 px grid.

## [3.0.0-rc.4] – 2026-12-09

Second release candidate of 3.0. The addresses of the interface are English now.

### Changed

- Interface paths: `/verwaltung/…` is `/admin/…` (`servers`, `users`, `roles`, `tokens`, `audit`, `sso`), `/alarme/…`
  is `/alerts/…` (`history`, `rules`, `channels`), `/konto/…` is `/account/…` (`security`, `settings`), `/einrichtung`
  is `/setup`, `/login/zweiter-faktor` is `/login/second-factor`, and the server tabs are `containers`,
  `file-systems`, `network` and `alerts`. Query parameters: `expired`, `next`, `pair`, `signout`. Old addresses
  (bookmarks) lead to the overview ([Upgrade](docs/upgrade.md#addresses-in-the-interface)).

## [3.0.0-rc.3] – 2026-12-09

The tags `v3.0.0-rc.1` and `v3.0.0-rc.2` were set too early on the 2.2.0 code; their release runs stopped at the
version check and published nothing. `3.0.0-rc.3` is the first release candidate of 3.0.

moni is now English throughout: user interface, API error texts, notifications, logs, scripts and documentation.
One migration (database version 9). Back up before the update; moni also creates a copy before the migration
(`moni.db.bak-v8-…`). There is no way back to 2.x without that backup. Details and tables for mail filters:
[Upgrade](docs/upgrade.md#from-22x-to-300).

### Breaking changes

- API: `PUT /api/v1/account/darstellung` with the field `darstellung` (`auto`/`hell`/`dunkel`) is replaced by
  `PUT /api/v1/account/appearance` with the field `appearance` (`auto`/`light`/`dark`); the session user carries
  `appearance`. The stored choice is migrated.
- API: all error texts (`detail`) are English. Clients that compare texts should evaluate the new stable field `code`
  ([error codes](docs/api.md#error-codes)).
- Notifications: email subjects and webhook `text` are English (`[WARNING]`, `[CRITICAL]`, "fired", "resolved",
  "severity changed", "still active", "test message").
- Default alert rules get English names (webhook field `rule`), only where name and metric are unchanged and the new
  name is free. The alert history keeps the old names.
- Log messages are English, e.g. "setup token" and "Agent paired".
- Repository: `docs/alarme.md`, `betrieb.md`, `kopplung.md` are now `alerts.md`, `operations.md`, `pairing.md`;
  `lokal/` is now `local/` with `compose.*.local.yaml` and the network `moni-local`.

### Added

- Problem details carry a stable error `code`.

### Changed

- Numbers and dates follow the browser's locale.

## [2.2.0] – 2026-12-09

Neue Oberfläche und Netzwerk-Kennzahlen. Fasst `2.2.0-rc.1` bis `2.2.0-rc.3` zusammen; die Einzelheiten stehen in
deren Abschnitten unten. Das Update von 2.1.2 ist vorab erprobt: Agent auf srv-rg, Manager auf dem Pi (Migration
von Version 6 auf 8, TCP-Zustände ohne neue Rechte lesbar, keine Fehlalarme bei den neuen Netzwerk-Alarmen).

Zwei Migrationen (Datenbank-Version 7 und 8). Vor dem Update ein Backup anlegen; moni legt zusätzlich vor der
Migration eine Sicherung an (`moni.db.bak-v6-…`). Ein Rückweg auf 2.1 geht nur mit dieser Sicherung.

### Überblick

- Neuer Aufbau der Oberfläche: Seitenleiste mit Suche, Übersicht mit Kennzahlen und Servertabelle, Serverdetail mit Reitern (rc.1).
- Konto in drei Reitern, Darstellung am Konto gespeichert, Seite „Benutzerrollen“, neuer Diagramm-Stil (rc.2).
- Netzwerk Stufe 1: Pakete, Fehler und verworfene Pakete je Schnittstelle, TCP-Verbindungen nach Zustand, Verkehr je Container, vier neue Standardalarme (rc.3).
- Images mit glibc aus dem Debian-Update (CVE-2026-136270).

### Hinweis

- Agents auf 2.1 arbeiten mit einem Manager 2.2 weiter; die neuen Netzwerkwerte erscheinen dann als „keine Daten“.

## [2.2.0-rc.3] – 2026-12-08

Netzwerk Stufe 1. Eine Migration (Datenbank-Version 8): vier neue Standardalarme für das Netzwerk.
moni legt vor der Migration eine Sicherung an (`moni.db.bak-v7-…`); ein Rückweg auf eine ältere Version geht
nur mit dieser Sicherung, weil ältere Versionen eine neuere Datenbank nicht öffnen.

### Hinzugefügt

- Agent: Pakete, Fehler und verworfene Pakete je Netzwerkschnittstelle.
- Agent: TCP-Verbindungen nach Zustand (aufgebaut, lauschend, TIME_WAIT, CLOSE_WAIT, andere) für den Host und jeden Container; es werden nur Anzahlen erfasst, keine Adressen.
- Agent: Netzwerkverkehr je Container wird als Verlauf gespeichert.
- Vier neue Standardalarme (je Schnittstelle, Zeitfenster 5 Minuten): Netzwerkfehler Empfang/Senden ab 10 Warnung, ab 100 kritisch; Verworfene Pakete Empfang/Senden ab 100 Warnung, ab 1000 kritisch.
- Reiter „Netzwerk“ im Serverdetail: Diagramm für Fehler und verworfene Pakete, erweiterte Schnittstellentabelle, Tabelle der TCP-Verbindungen und Verkehr je Container.

### Geändert

- Übersicht: Der Diagramm-Umschalter bietet CPU/RAM/Speicher/Netzwerk, dazu die neue Kennzahl „Netzwerk“.

### Sicherheit

- Images ziehen glibc (`libc6`, `libc-bin`) aus dem Debian-Update (CVE-2026-136270).

### Hinweis

- Agents auf 2.1 liefern die neuen Werte nicht; sie erscheinen als „keine Daten“ bzw. „nicht verfügbar“, alles andere funktioniert weiter.

## [2.2.0-rc.2] – 2026-12-08

Feinschliff der neuen Oberfläche. Eine Migration (Datenbank-Version 7): die Darstellung wird am Konto gespeichert.
moni legt vor der Migration eine Sicherung an (`moni.db.bak-v6-…`); ein Rückweg auf 2.1.2 oder 2.2.0-rc.1 geht
nur mit dieser Sicherung, weil ältere Versionen eine neuere Datenbank nicht öffnen.

### Geändert

- Konto mit drei Reitern: Persönliche Daten, Sicherheit, Einstellungen; die Darstellung (Auto/Hell/Dunkel) steht nur noch im Konto, der Benutzerblock der Seitenleiste führt dorthin.
- Die Darstellung wird am Konto gespeichert und gilt auf jedem Gerät (`PUT /api/v1/account/darstellung`, `darstellung` in `/auth/session`); Voreinstellung bleibt Auto.
- „Server koppeln“ steht nur noch unter „Server“ in der Seitenleiste; die Verwaltung beginnt mit „Benutzer“.
- Neue Seite „Benutzerrollen“ in der Verwaltung: was Admin und Betrachter dürfen und wer welche Rolle hat. Reihenfolge der Verwaltung: Benutzer, Benutzerrollen, API-Tokens, Audit-Protokoll, Single Sign-on.
- „Anmeldung“ in der Verwaltung heißt jetzt „Single Sign-on“.
- Karten mit weichem Rand, Zeitraum als Segment-Schalter in der Kopfzeile, im Serverdetail für alle Reiter.
- Diagramme mit Fläche, aktuellem Wert im Kartenkopf und Infobox beim Überfahren; weitere Reihen bleiben gestrichelt.
- Übersicht: Diagramm mit Umschalter CPU/RAM, Servertabelle mit Mini-Kurve für CPU und Balken für RAM und Speicher.

### Behoben

- Fehler in einem Reiter des Serverdetails lassen Kopf und Reiter stehen.
- Container-Reiter nennt den Zeitraum, Speicherort der Speicher-Spalte für Screenreader, Fokus bleibt in der mobilen Seitenleiste, Klick auf die offene Seite setzt den Fokus auf die Überschrift.

## [2.2.0-rc.1] – 2026-12-08

Neuer Aufbau der Oberfläche, keine Migration; ein Rückweg auf 2.1.2 ist möglich.

### Geändert

- Seitenleiste: Suche mit ⌘K/Strg+K, Server mit Statuspunkt, aufklappbare Verwaltung nur für Admins, Profil/Darstellung/Abmelden unten; auf schmalen Bildschirmen per Menüknopf.
- Einheitlicher Seitenkopf mit Brotkrumen, Titel, Reitern und Aktionen.
- Übersicht mit Kennzahlen, CPU-Diagramm über alle Server (höchstens 8 Linien) und einer Servertabelle mit Filtern statt Karten.
- Serverdetail mit Reitern als eigene Adressen: Überblick, Container, Dateisysteme, Netzwerk, Alarme; der Zeitraum bleibt beim Wechsel erhalten.
- Alarme-Reiter je Server mit „Ältere laden“.

## [2.1.2] – 2026-12-08

Sicherheits- und Wartungsrelease, keine Migration. Ein Rückweg auf 2.1.1 ist möglich.

### Sicherheit

- Image zieht OpenSSL (`libssl3t64`, `openssl`, `openssl-provider-legacy`) in 3.5.10 aus dem Debian-Update
  (CVE-2026-107494, Denial of Service über QUIC-Frames).

### Abhängigkeiten

- fastapi 0.165.0; Socket-Proxy `wollomatic/socket-proxy` 1.14.0 in beiden Compose-Dateien.

## [2.1.1] – 2026-12-02

Fehlerbehebungen, keine Migration. Ein Rückweg auf 2.1.0 ist möglich.

### Behoben

- **Agents hinter Cloudflare erreichbar:** Der Manager ruft Agents mit eigenem User-Agent `moni/<version>` ab. Bisher
  meldete er sich als `Python-urllib`, Cloudflares Browser Integrity Check sperrte das (Fehler 1010), und die Oberfläche
  zeigte „Agent lehnt Token ab“. Ein als Zusatz-Header gesetzter `User-Agent` geht weiterhin vor.
- **Kein falscher Speicher-Alarm mehr:** Schreibgeschützte `erofs`-Abbilder zählen wie `squashfs` nicht als Dateisystem.
- **Serverdetail:** Lange Einhängepunkte brechen um statt die Tabelle zu verbreitern; Schnittstellen ohne jeden Verkehr
  sind ausgeblendet; Diagramm-Achsen zeigen Werte vollständig und bei kurzen Spannen Sekunden; ohne Temperaturdaten
  entfällt das leere Temperatur-Diagramm.
- **Oberfläche:** Kopfzeile auf schmalen Bildschirmen zweizeilig, Alarmzähler nur bei offenen Alarmen, ruhigere
  Schriftgewichte, klarere Texte in Übersicht und Serverkarte.

### Sicherheit

- Image zieht `libzstd1` aus dem Debian-Update (CVE-2026-124851).

### Abhängigkeiten

- fastapi 0.163.1; für Tests httpx2 2.16.2 und msw 3.0.6.

## [2.1.0] – 2026-11-16

Schließt die niedrigen Befunde N1–N9 aus dem Security-Audit vom 16.11.2026. Das Update von 2.0.1 ist vorab mit
`2.1.0-rc.1` erprobt (Migration, bestehende Kopplung, neue Schutzmaßnahmen). Vor dem Update ein Backup anlegen: Es gibt
eine Datenbank-Migration und ein erweitertes Format für `tokens.json`.

### Verhaltensänderungen

- **API-Doku standardmäßig aus:** `/api/v1/docs` und `/api/v1/openapi.json` antworten bei Agent und Manager nicht mehr.
  `MONI_API_DOCS=1` schaltet sie wieder ein (N3). Die Spezifikation liegt weiterhin unter `docs/api/`.
- **Port 80 leitet nur bekannte Namen um:** Host-Header außerhalb von `MONI_MANAGER_HOSTNAMES` erhalten 400 statt einer
  Umleitung auf HTTPS (N4).
- **API-Tokens laufen ab:** Neue Tokens gelten standardmäßig 90 Tage („nie“ bleibt ausdrücklich wählbar). Bestehende
  Tokens bleiben unverändert (N7).
- **Frist für die 2FA-Einrichtung:** Von Admins gesetzte Passwörter (neues Konto, Passwort- oder 2FA-Reset) gelten ohne
  eingerichtete Zwei-Faktor-Anmeldung nur 72 Stunden. Bestehende Konten bekommen keine Frist (N8).
- **Kein Rückweg auf 2.0.x ohne Backup:** Migration 0006 und die neuen Felder in `tokens.json` versteht 2.0.x nicht.

### Sicherheit

- **HSTS** bei `MONI_TLS=on`, ein Jahr, ohne Unterdomänen (N1).
- **Ausgehende Ziele geprüft:** Der Manager verbindet sich nie mit Link-Local- oder Cloud-Metadaten-Adressen (Agents,
  Webhooks, OIDC, SMTP). Mit `MONI_ALLOW_PRIVATE_TARGETS=0` erreicht er nur öffentliche Adressen (N5).
- **Warnung bei `http://`:** Token-Kopplung und Webhooks ohne TLS warnen deutlich und verlangen eine ausdrückliche
  Bestätigung (N6).
- **API-Tokens mit Ersteller:** Neue Tokens gehören ihrem Ersteller und sind gesperrt, solange dessen Konto deaktiviert
  ist; nach dem Löschen des Kontos dauerhaft. Die Liste zeigt Ersteller und letzte Nutzung (N7).
- **OIDC-Konten an einen Anbieter gebunden:** Beim Anlegen wird der Anmeldeanbieter festgelegt; ein anderer Anbieter mit
  derselben E-Mail-Adresse kann das Konto nicht übernehmen. Die Zwei-Faktor-Anmeldung liegt bei OIDC beim Anbieter (N2).
- **Lesender Host-Zugriff** (Host-Dateisystem, Prozesse, Container-Metadaten) ist in `SECURITY.md` als bewusste Entscheidung beschrieben (N9).

### Abhängigkeiten

- fastapi 0.162.0 (neu dabei: `opentelemetry-api`, ohne SDK wirkungslos), uvicorn 0.54.0, react-router 8.5.1.

## [2.0.3] – 2026-11-16

Wartungsrelease, funktional gleich mit 2.0.2. Der Release-Weg mit den neuen Actions ist vorab mit `2.0.3-rc.1` erprobt.

### Geändert

- **Lock-Dateien im uv-Format:** Die Python-Pakete stehen in `backend/requirements-docker.in`; daraus entsteht
  `requirements-docker.txt` mit Hashes, die das Image mit `pip --require-hashes` installiert. Dependabot pflegt die
  Datei jetzt selbst, Updates kommen damit auch im Image an. Die Paketversionen sind dieselben wie in 2.0.2.
- **CI und Release:** `actions/checkout` 7.0.1, `actions/setup-python` 7.1.0, `docker/build-push-action` 7.4.0 und
  `docker/setup-buildx-action` 4.4.1.

## [2.0.2] – 2026-11-16

### Sicherheit

- **Anmeldung im Proxy-Modus nicht mehr für alle sperrbar:** Mit `MONI_TLS=off` ohne `MONI_TRUSTED_PROXIES` sieht moni
  nur die Adresse des Proxys, alle Besucher teilen sich eine IP. moni warnt jetzt beim Start; die Doku führt
  `MONI_TRUSTED_PROXIES` im Proxy-Modus als Pflicht.
- **Kontosperre nicht mehr von außen auslösbar:** Bei Konten mit Zwei-Faktor-Anmeldung zählen falsche Passwörter je
  Konto und IP. Wer nur die E-Mail-Adresse kennt, sperrt damit nur sich selbst aus, nicht den echten Benutzer. Fehlversuche
  beim zweiten Faktor sperren das Konto weiterhin, ebenso falsche Passwörter bei Konten ohne Zwei-Faktor-Anmeldung.
- **Abhängigkeiten mit Hashes:** Das Image installiert alle Python-Pakete aus `backend/requirements-docker.lock` mit
  geprüften Hashes (`pip --require-hashes`) und nur in Versionen, die mindestens 14 Tage alt sind. Dependabot hält sich
  ebenfalls an diese Frist.

## [2.0.1] – 2026-11-12

### Behoben

- **Datenbank konnte beschädigt werden** (wichtig, bitte aktualisieren): Jede neue Datenbankverbindung im Manager hob
  die Dateisperren der übrigen Verbindungen auf. Ein zweiter Prozess, etwa ein CLI-Aufruf per
  `docker compose exec moni-manager python -m moni.cli …`, konnte dann `moni.db-wal` und `moni.db-shm` löschen, während
  der Manager weiterschrieb. Folge waren `disk I/O error` und eine beschädigte Datenbank
  (`database disk image is malformed`). Wer 2.0.0 betreibt und solche Meldungen im Log sieht, stellt nach dem Update
  eine Sicherung zurück ([Backup](docs/backup.md)).
- **CLI im Manager-Container lief in der Agent-Rolle:** `MONI_ROLE` war nur für den Backend-Prozess gesetzt. Befehle wie
  `user reset-password`, `user reset-2fa`, `user unlock` und `user list` brachen deshalb mit „Benutzer gibt es nur in
  der Manager-Rolle“ ab, und `token create` schrieb keinen Audit-Eintrag. Das Manager-Image setzt die Rolle jetzt
  selbst.
- Die CI prüft beides: CLI-Aufrufe neben dem laufenden Manager, danach keine Datenbankfehler und intakte WAL-Dateien.

## [2.0.0] – 2026-11-12

moni wird in zwei Rollen geteilt: den **Agent** (Messdienst pro Host) und den **Manager**
(Weboberfläche, Verläufe, Alarme für mehrere Agents). Beide Images entstehen aus einem Dockerfile.

### Breaking Changes

- Die Endpunkte `/api/metrics/*` entfallen. Der Agent liefert Messwerte über die versionierte API
  `/api/v1/…` und Prometheus-Format über `/metrics`.
- Der Agent spricht standardmäßig TLS (`MONI_TLS=on`). Wer ihn ohne TLS betreibt, setzt `MONI_TLS=off`.
- Die Compose-Dateien heißen `compose.agent.yaml` und `compose.manager.yaml`. Sie nutzen veröffentlichte
  Images von GHCR mit fester Version.
- Cloudflare Access ist optional. Der Manager hat eigene Benutzerkonten und braucht es nicht mehr.

### Hinzugefügt

- Paket 1, Agent: zentraler Sammler mit Ringpuffer, korrigierte und erweiterte Messung, API v1 und
  `/metrics`, tokengeschützt, per `compose.agent.yaml` startbar.
- Paket 2, Manager-Kern: Abruf mehrerer Agents, Verläufe in SQLite mit Verdichtung und Aufbewahrung,
  verschlüsselte Geheimnisse, Manager-API v1 und CLI.
- Paket 3, Benutzer und Anmeldung: Ersteinrichtung per Setup-Token, Passwort (Argon2id) mit
  verpflichtender TOTP-2FA und Wiederherstellungscodes, Sessions mit CSRF-Schutz, Sperre nach
  Fehlversuchen, Rollen Admin und Betrachter, OIDC-Anmeldung, Audit-Log.
- Paket 4, mTLS-Kopplung: eigene CA im Manager, Kopplung per Kopplungscode, Abruf nur per mTLS mit
  automatischer Zertifikatserneuerung, HTTPS für die Oberfläche, Betrieb hinter Reverse-Proxy
  (`MONI_TLS=off`).
- Paket 5, Alarmierung: Regeln mit Schwelle und Dauer, Zustände „ausgelöst“ und „behoben“,
  Erinnerungen, Stummschaltung, Webhook (optional HMAC-signiert) und E-Mail, Test-Versand, Alarmverlauf.
- Paket 6, Oberfläche: neue Weboberfläche mit Anmeldung, Übersicht, Serverdetail, Alarmen, Verwaltung
  und Konto; helles und dunkles Design, geprüft mit axe gegen WCAG 2.2 AA.
- Paket 7, Release: signierte Multi-Arch-Images (amd64, arm64) auf GHCR mit SBOM, Release-Workflow,
  Trivy und End-to-End-Test in der CI, OpenAPI-Abgleich, Eigenkennzahlen und Readiness,
  Betriebsskripte für beide Rollen, Dokumentation.

### Sicherheit

- mTLS zwischen Manager und Agent, eigene CA, Zertifikate erneuern sich selbst.
- Pflicht-2FA (TOTP) für Benutzerkonten, Argon2id für Passwörter, Sperre nach Fehlversuchen.
- Signierte Images (cosign, keyless über GitHub-OIDC) mit SBOM und Provenance; Trivy bricht bei
  behebbaren CRITICAL- und HIGH-Funden ab.
- Alle GitHub Actions sind per Commit-SHA gepinnt, Basis-Images per Digest.
- Der Docker-Socket wird nur über einen Socket-Proxy mit enger Allowlist eingebunden.

Prüfen der Signatur:

```
cosign verify ghcr.io/anonym-rgath/moni-agent:2.0.0 \
  --certificate-identity-regexp '^https://github.com/anonym-rgath/MONI/\.github/workflows/release\.yml@refs/tags/v' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
```

Getestet mit cosign 3.x (ältere Versionen finden die Signatur ggf. nicht).
