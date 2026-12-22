# Upgrade

The changes of each version are listed in the [CHANGELOG](../CHANGELOG.md).

## From 2.2.x to 3.0.0

3.0 switches moni to English: user interface, API error texts, notifications, logs and documentation. It is a major
version because clients and receivers that compare texts break. Coming from 2.1.x, also read the notes for 2.2 in the
[CHANGELOG](../CHANGELOG.md) first.

1. **Back up first** ([Backup](backup.md)), including the master key.
2. Raise the image version or check out the tag `v3.0.0` (see [within a major version](#within-a-major-version) for
   the procedure) and run `./scripts/redeploy.sh manager`, then `./scripts/redeploy.sh agent` on every agent host.
3. At startup the manager runs **migrations 0009 to 0017** (database version 17) and creates a backup copy before
   them (`moni.db.bak-v8-…`). Migration 0009:
   - replaces the account field `darstellung` (`auto`/`hell`/`dunkel`) with `appearance` (`auto`/`light`/`dark`); the
     stored choice is kept,
   - renames the default alert rules to English, but only where name and metric are unchanged and the English name is
     still free. Rules you renamed or created yourself stay as they are. The alert history keeps the old names.

   Migration 0010 adds the default rules **Disk full soon**, **Certificate expiring**, **Alert delivery failed** and
   **Server restarted** (unless a rule with that name exists) and turns on "report once when it disappears" for the
   seed rules **Container stopped** and **File system full** (see [Alerts](alerts.md#default-rules)).

   Migrations 0011 to 0017 add the tables, columns and default rules of the new features; existing rules, channels,
   mutes and servers stay as they are. See [Compose files and new features](#compose-files-and-new-features).

Coming from a 3.0.0 release candidate, update the same way; the manager applies the migrations it has not run yet.

**There is no way back to 2.x without the backup.** A 2.x manager refuses the migrated database.

### Compose files and new features

Migrations 0011 to 0017 come with the new features. The Compose files in the repository carry all new lines; if you
use your own Compose file, take over what you need:

- The Compose files mount `/etc/os-release` read-only (`/host/etc/os-release`), so the server detail shows the
  operating system. If you use your own Compose file, add the line, or leave it out: then the name stays empty.
- New: [installing an agent from the manager](pairing.md#installing-an-agent-from-the-manager). Migration 0011
  (database version 11) adds the table for waiting installations.
- New: the [Windows agent](windows.md) as a native service. Nothing changes for existing Linux agents.
- New: [service checks](checks.md). Migration 0012 (database version 12) adds the table and the default rules **Check
  failed**, **Check slow** and **Check certificate expiring**; without checks they never fire. Ping checks need
  unprivileged ICMP sockets in the manager container, which Docker 20.10 and newer allows by default.
- New: [push channels](alerts.md#push-services) for ntfy, Telegram, Discord, Slack, Teams, Pushover and Gotify.
  Migration 0013 (database version 13) rebuilds the channel table; channels and pending deliveries stay. Webhook
  channels you pointed at ntfy, Slack or Teams keep working; switch to the matching kind for formatted messages.
- New: [acknowledging alerts, maintenance windows, dependencies and tags](alerts.md#acknowledging). Migration 0014
  (database version 14) adds the columns and the table; existing rules, mutes and servers stay as they are. `muted` in
  `GET /api/v1/alerts` is now also true during maintenance windows and while a server it depends on is down.
  `PATCH /api/v1/servers/{id}` no longer records an audit entry when nothing changes.
- New: inodes, disk load, [watched services and processes](installation.md#watching-services-and-processes).
  Migration 0015 (database version 15) adds the default rules **Inodes running out**, **Disk busy**, **Service
  stopped** and **Process not running**. Update the agents for the new metrics; for services and processes add
  `MONI_WATCH_SERVICES` and `MONI_WATCH_PROCESSES` to the agent's `.env` and, with your own Compose file, to its
  `environment`.
- New: [agents that connect to the manager](installation.md#agent-connects-to-the-manager). Migration 0016 (database
  version 16) adds the columns; existing servers stay polled. `GET /api/v1/servers` carries `connection`. A manager
  behind your own proxy must let `POST /api/v1/ingest` through (up to 1 MiB).
- New: [script checks](checks.md#script-checks). Migration 0017 (database version 17) adds the default rule **Script
  check failed**; without scripts it never fires. The Compose files now mount `./checks` read-only at `/checks`
  (Docker creates the empty folder) and pass `MONI_CHECKS_DIR`, `MONI_CHECKS_INTERVAL` and `MONI_CHECKS_TIMEOUT`.
  On Windows, run the new `install.ps1` to get the protected folder.
- New: [logs for troubleshooting](installation.md#logs-for-troubleshooting), switched off by default. The Compose
  files now pass `MONI_LOGS`, add the container to the group `MONI_JOURNAL_GID` (default `65534`, which grants
  nothing) and let the socket proxy read container `logs`. If you use your own Compose file or a central socket
  proxy, take over these lines only if you want logs.

### What changes for integrations

- **API:** `PUT /api/v1/account/darstellung` with the field `darstellung` becomes `PUT /api/v1/account/appearance`
  with the field `appearance` (`auto`, `light`, `dark`); the user in `GET /api/v1/auth/session` carries `appearance`
  as well. Error texts (`detail`) are
  English; evaluate the stable field `code` instead ([API](api.md#error-codes)).
- **Webhooks:** the field `rule` carries the new rule names, `text` is English. The fields `event` and `severity`
  were English before and stay unchanged. `event` has the new value `missing` ("no longer reported").
- **Alert rules API:** rules carry the field `notify_missing` (boolean, default `false`).
- **Logs:** log messages are English. Searches for German phrases (e.g. for the setup token) must be adapted.

### Addresses in the interface

The pages have English addresses, for example `/admin/roles` instead of `/verwaltung/rollen`. There are no
redirects: old addresses from bookmarks lead to the overview, so update bookmarks once. The query parameters are
`expired`, `next`, `pair` and `signout`.

| Up to 2.2.x | From 3.0.0 |
|---|---|
| `/verwaltung/server`, `benutzer`, `rollen`, `tokens`, `audit`, `anmeldung` | `/admin/servers`, `users`, `roles`, `tokens`, `audit`, `sso` |
| `/alarme`, `/alarme/verlauf`, `regeln`, `kanaele` | `/alerts`, `/alerts/history`, `rules`, `channels` |
| `/konto`, `/konto/sicherheit`, `einstellungen` | `/account`, `/account/security`, `settings` |
| `/server/<id>/container`, `dateisysteme`, `netzwerk`, `alarme` | `/server/<id>/containers`, `file-systems`, `network`, `alerts` |
| `/einrichtung`, `/einrichtung/zwei-faktor`, `/login/zweiter-faktor` | `/setup`, `/setup/two-factor`, `/login/second-factor` |

### Email subjects and event words

Adjust mail filters that match on the subject or the text:

| Before (2.x) | From 3.0 |
|---|---|
| `[WARNUNG]` | `[WARNING]` |
| `[KRITISCH]` | `[CRITICAL]` |
| ausgelöst | fired |
| behoben | resolved |
| Schwere geändert | severity changed |
| weiterhin aktiv | still active |
| Testnachricht | test message |
| … auf `<server>` … (Schwelle …) | … on `<server>` … (threshold …) |

### Renamed default rules

| Before (2.x) | From 3.0 |
|---|---|
| Server nicht erreichbar | Server unreachable |
| CPU-Auslastung | CPU usage |
| Arbeitsspeicher | Memory usage |
| Dateisystem voll | File system full |
| Temperatur | Temperature |
| Container gestoppt | Container stopped |
| Restart-Schleife | Restart loop |
| Docker-API nicht erreichbar | Docker API unreachable |
| Netzwerkfehler (Empfang) / (Senden) | Network errors (receive) / (transmit) |
| Verworfene Pakete (Empfang) / (Senden) | Dropped packets (receive) / (transmit) |

"Container unhealthy" was already English and stays.

## From 1.x (Linux Monitor) to 2.0

2.0 is a new architecture (agent and manager). Note:

- **No data migration.** 1.x had no database and no sign-in; there is nothing to migrate. Install 2.0 from scratch
  ([Installation](installation.md)) and take the 1.x installation out of service afterwards.
- **New Compose files:** `compose.agent.yaml` and `compose.manager.yaml`, with published, fixed image versions from
  GHCR. The socket proxy is included in each file and no longer belongs to an external project.
- **The agent speaks TLS by default** (`MONI_TLS=on`) and is connected to the manager by pairing
  ([Pairing](pairing.md)). Behind a proxy set `MONI_TLS=off` ([Proxy](proxy.md)).
- **`/api/metrics/*` is gone.** Metrics come through `/api/v1/…` and in Prometheus format through `/metrics`
  ([API](api.md)). Scripts that use the old paths must be adapted.
- Cloudflare Access is optional. The manager has its own user accounts with 2FA.

Procedure: install the new stack, pair the agent, check that it works (`./scripts/smoke.sh`), stop the old stack.

## Updating agents

The manager compares every agent's version with its own. **Administration, Servers** shows the version and
**Update available** for older agents; the server detail of such an agent shows admins what to do:

- **Linux agents installed from the manager** (`/opt/moni-agent`): a command to run on the host. It sets
  `MONI_AGENT_IMAGE` in `.env` to the manager's version, pulls the image and restarts the agent, each step with `sudo`
  (the directory is readable by root only). Verify the signature first if you want to
  ([Installation](installation.md#verify-the-image-signature)).
- **Other Linux agents**: raise `MONI_AGENT_IMAGE` and run `./scripts/redeploy.sh agent` as below.
- **Windows agents**: download the matching zip and run `install.ps1` again ([Windows agent](windows.md#update)), or
  set `MONI_AUTO_UPDATE=1` and they update themselves ([Automatic update](windows.md#automatic-update)). The server
  detail then says so instead, and shows a failed automatic update with its reason.

An agent older than the manager keeps working within the same major version; new metrics only arrive after the
update.

## Within a major version

1. Read the [CHANGELOG](../CHANGELOG.md), especially "Breaking Changes".
2. Back up ([Backup](backup.md)).
3. Raise the image version: in `.env` set `MONI_MANAGER_IMAGE` or `MONI_AGENT_IMAGE` to the new tag (example:
   `ghcr.io/anonym-rgath/moni-manager:<VERSION>`) or check out the repository at the new tag, whose Compose files carry the
   new version as the default. Verify the signature ([Installation](installation.md#verify-the-image-signature)).
4. Update: `./scripts/redeploy.sh manager` (or `agent`). The script pulls the image, restarts and runs the smoke test.
5. The **database migrations run automatically at startup**; before that the manager creates a backup copy
   (`moni.db.bak-v…`, see [Backup](backup.md)). If a migration fails, the database stays unchanged and the manager
   does not start; the message is in the log.

Going back to an older version after a migration is not supported: restore the backup for that. The agent has no
database; agent and manager of one major version work together, even if the agent is older.

### Notes after 3.0.3

- Migration 0018 (database version 18) adds the default rules **Security updates pending** and **Restart required**.
  They only fire for hosts whose agent reports [package updates](installation.md#package-updates-and-restart-required),
  so update the agents as well; an older agent simply sends no numbers. Nothing needs to change in the Compose files.
- Migration 0019 (database version 19) adds the alert event `flapping` and turns on [flapping
  detection](alerts.md#flapping) with the default 3 firings per hour. An alert that fires and resolves that often now
  sends one "flapping" message instead of every change; set the limit to 0 under **Alerts, Channels** for the old
  behavior. Receivers that compare `event` see the new value `flapping`.
- Two-factor authentication is optional now. Existing accounts keep theirs, but accounts without it can skip the setup.
  To keep it mandatory, turn on **Administration, Users & access, Require two-factor authentication** after the update
  ([Operations](operations.md#two-factor-authentication)). No migration.
- The [status page](operations.md#status-page) moved to **Administration, Status page**: users who are not admins no
  longer see it. To show them the state, switch on the public page there. **Administration, Configuration** is now
  called **Import & export**.
- The menu is tidier: **Administration, Servers** is the former page **Manage servers**; **Users & access** holds users,
  roles and single sign-on. Addresses stay, only `/admin/roles` now leads to the users.
  The running version is under **Administration, Help**.

### Notes for 2.1

- The API documentation is off afterwards. If you fetch `/api/v1/openapi.json` live, set `MONI_API_DOCS=1`.
- If the manager is called through a name that is not in `MONI_MANAGER_HOSTNAMES`, port 80 answers with 400. Add the
  name there.
- Agents, webhooks or the OIDC provider on link-local addresses (`169.254.0.0/16`, `fe80::/10`) are no longer
  reachable.
- Old API tokens keep working but have no creator and no expiry. Replace them when convenient.
