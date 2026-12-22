# Operations

## Scripts

All scripts live in `scripts/` and take the role as the first argument: `scripts/<name>.sh agent|manager`. Without a
role they exit with code 2.

| Script | Purpose |
|---|---|
| `start.sh` | Start the stack (creates `.env` from `.env.example` if it is missing; for the manager `MONI_SECRET_KEY` must be set) |
| `stop.sh` | Stop the stack (`docker compose down`); the data volumes stay |
| `redeploy.sh` | Pull the image and restart; options `--local` (do not pull, local image), `--force` (recreate containers), `--no-smoke` |
| `smoke.sh` | Checks the running stack: containers, health and readiness, hardening |
| `diagnose.sh` | State without secrets, **suitable for sharing** (version, readiness, status, masked log lines) |
| `logs.sh` | Follows the **raw** logs |
| `selftest.sh` | Self-test of the scripts (for developers) |

The scripts set `DOCKER_GID` themselves (see [Installation](installation.md#docker_gid)).

**Never share the output of `logs.sh`, `docker compose logs` or `docker compose config`.** It can contain the setup
token, pairing codes or the master key. For error reports in issues use `diagnose.sh`.

## Logs

moni writes structured **JSON logs** (`ts`, `level`, `logger`, `msg`) to stdout; Docker rotates them (10 MB, 3 files).
The [Windows agent](windows.md#logs) writes the same lines to `C:\ProgramData\Moni\agent\logs\agent.log`
(`MONI_LOG_FILE`).
moni writes no passwords, tokens, pairing codes or keys to the log. The only exception is the **setup token** on the
manager's first start (see [Installation](installation.md#installing-the-manager)); it is valid only until the first
admin exists. The manager's access logs contain no query strings.

## Two-factor authentication

Two-factor authentication (2FA) is optional for local accounts, admins included. Whoever has not set it up sees a
reminder at every sign-in and can set it up or skip it; later it is under **Account, Security**. Without 2FA a stolen
password is enough to sign in, so it is recommended for admins, above all if the manager is reachable from the internet
without another sign-in in front of it.

- **Making it mandatory:** **Administration, Users, Require two-factor authentication**. It applies from the next
  sign-in to all local accounts; running sessions stay. SSO accounts are not affected
  ([Proxy](proxy.md)). The user list shows who has no 2FA.
- Accounts that have set it up always need the code. Only an admin can remove it (**Reset 2FA** or the CLI below).
- **Lockout:** five wrong passwords lock an account without 2FA for 15 minutes, for everyone. With 2FA only the address
  the attempts came from is blocked for this account.

## Resetting an admin

If the last admin is locked out, reset it with the CLI in the manager container. The password comes from a file or
stdin, never as an argument:

```
printf '%s' '<NEW-PASSWORD>' | docker compose -f compose.manager.yaml exec -T moni-manager \
  python -m moni.cli user reset-password admin@example.org --password-file -
docker compose -f compose.manager.yaml exec moni-manager python -m moni.cli user reset-2fa admin@example.org
docker compose -f compose.manager.yaml exec moni-manager python -m moni.cli user unlock admin@example.org
docker compose -f compose.manager.yaml exec moni-manager python -m moni.cli user list
```

`reset-password` and `reset-2fa` work only for local accounts and end all of the user's sessions; `unlock` lifts the
lockout after failed attempts. Each of these steps is recorded in the audit log. The password briefly ends up in the
shell history if you type `printf` as above: use a file with mode 600 instead and delete it afterwards.

**Deadline for the first sign-in:** if an admin creates a local account or resets the password or 2FA (interface or
CLI), the password without a second factor is valid for only **72 hours**. In that time the user signs in once, with or
without setting up 2FA; afterwards moni rejects the sign-in like a wrong password (in the audit log as
`login.enroll_expired`) until an admin sets a password again. Accounts with 2FA set up are not affected.

More CLI commands: `server add|list|remove`, `token create|list|revoke`, `secret generate|reencrypt`,
`config export|import` (see below), `pair code|reset` (agent), `openapi`.

## Monthly reports

**Reports** shows for one calendar month, in the browser's time zone, per server the availability and how often
alerts started (critical and warning), and per [service check](checks.md) the share of successful runs. Everyone who
can sign in sees it; **Download CSV** saves the numbers, **Print or save as PDF** uses the browser's print dialog.

- **Availability** is the share of minutes with stored measurements, counted from when the server was added. A server
  that was switched off, unreachable or disabled has no measurements in that time. Maintenance windows count like
  any other time.
- Minutes are kept for `MONI_RETENTION_MINUTE_DAYS` (default 30). For a month that started earlier, availability is
  counted only from the oldest kept minute, and the report says so. For complete monthly reports set at least `62`.
- Alerts count `firing` events from the alert history, also those muted or in a maintenance window.

## Status page

**Status page** shows every active server and [service check](checks.md) with its state, an overall state and a bar
per day for the last 30 days, plus the share over those 30 days. Everyone who can sign in sees it.

- **State:** a server is *up* when the last poll worked, *down* when it is unreachable or answers with an error,
  *maintenance* during one of its [maintenance windows](alerts.md#muting-and-maintenance-windows), otherwise *unknown*. A check
  is *up* or *down* by its last run. Disabled servers and checks are left out.
- **Overall:** *all systems operational*, *some systems have problems* (at least one down), *all systems are down*,
  *maintenance in progress* or *unknown* (nothing measured yet).
- **Days** are UTC days. For a server a day is the share of minutes with measurements since it was added (like
  [monthly reports](#monthly-reports)); for a check it is the share of successful runs. Days before
  `MONI_RETENTION_MINUTE_DAYS` (default 30) have no minute data and stay grey.

### Groups

A group sums up servers and checks to one entry under **Services**, for example "Website" from the proxy server, the
app's HTTP check and the database check. Admins add groups at the bottom of the status page (**Groups**, **Add
group**): a name, the members and how they combine:

- **All must be up** (`all`): the group is *down* as soon as one member is down, otherwise the worst remaining state
  counts (*unknown* before *maintenance* before *up*).
- **One is enough** (`any`): the group is *up* while one member is up, for redundant servers.

The days and the 30-day share of a group are those of its weakest member (all) or its strongest member (any). Outages
of different members at different times are not added up, so an "all" group can look slightly better than it was.
Disabled members do not count; a deleted server or check leaves its groups, and a group whose last member is deleted
is removed. Groups count towards the overall state.

### Public status page

Admins can publish the page without sign-in at `https://<manager>/public/status`, for example for family or the
users of a service. It is off by default. Under **Public page** on the status page, tick the servers and checks to
show, set a title and switch on **Publish the status page without sign-in**.

- The public page shows only the ticked entries, by name, with state, days and 30-day share. A group ticked with
  **Show this group on the public page** shows its state and how it combines, but not its members. Addresses, errors,
  alert details, tags and IDs are never shown; choose names that may be public.
- Deleting a server or check removes it from the picks, so a later entry never inherits the opt-in.
- The answer is cached for 30 seconds, so frequent visits do not load the database. Switching the page off takes
  effect at once.
- Behind a [proxy](proxy.md) the paths `/public/status`, `/assets/` and `/api/v1/status/public` must be reachable;
  to keep the rest of the manager private, pass only these.
- Changes appear in the audit log as `status_page.changed` (area `system`).

### Switching the status page off

Admins who do not need the status page clear **Status page switched on** at the bottom of the page. It takes effect at
once: the menu entry disappears for everyone and `/public/status` says that the page is not public. An interface that is
already open drops the menu entry when it loads the session again, at the latest on a reload.

To switch it on again, use the same switch under **Administration › Configuration**. Groups, picks and title are kept,
and a page that was published before is public again at once. Monitoring, service checks and alerts are not affected.

## Configuration as a file

Alert rules, service checks, maintenance windows, alert channels, the reminder interval, the flapping limit and the tags and dependencies
of servers can be kept as one JSON file, for version control or to move them to another manager. Admins use
**Administration, Configuration** or the CLI in the manager container:

```
docker compose -f compose.manager.yaml exec -T moni-manager python -m moni.cli config export > moni-config.json
docker compose -f compose.manager.yaml exec -T moni-manager python -m moni.cli config import - < moni-config.json
docker compose -f compose.manager.yaml exec -T moni-manager python -m moni.cli config import - --apply < moni-config.json
```

- The file names servers by name, never by ID. Servers themselves are not part of it: add the agents first, then
  import. Entries for servers that do not exist are skipped; a rule, check or window on such a server is an error.
- **Secrets are never exported**: webhook URLs, HMAC keys, tokens, ntfy topics and SMTP passwords stay on the manager.
  An existing channel keeps its secrets when the file changes its other settings. A channel that needs a secret and
  does not exist yet is skipped; add it in the interface. Email channels without a password are created. The file
  does contain check targets and email recipients, so treat it like other internal configuration.
- An import matches entries **by name**: it adds what is missing and changes what differs. It **never deletes**.
- An import is checked first. The interface shows the planned changes and applies them only after **Apply import**;
  the CLI applies only with `--apply`. If any entry has an error, nothing changes and the exit code is 1.
- Export and applied imports are recorded in the audit log as `config.exported` and `config.imported` (with counts).

## Own metrics and readiness

- `GET /api/v1/ready` (public): 200 or 503, suitable for health checks and external monitoring.
- `GET /api/v1/metrics` (manager, token `read`): poll duration and errors per server, cycle duration, database size.
  Names and a Prometheus example in the [API documentation](api.md#metrics-and-readiness).

Useful alerts on these metrics: `moni_manager_server_up == 0`, a rising `moni_manager_poll_errors_total`, a strongly
growing `moni_manager_db_size_bytes` (then check the retention, `MONI_RETENTION_*`).

## Audit log

Admins see security-relevant events (sign-ins, 2FA changes, users, roles, tokens, servers, rules, channels) under
**Administration, Audit log** and with `GET /api/v1/audit` (filters `category` and `q`). CLI actions appear with the
actor `cli`, automatic ones (manager start with version, agent certificate renewal) with the actor `system`.

- Rejected API tokens and missing rights (401/403) are recorded as `access.token_rejected` and `access.denied`, at most
  once per minute for the same caller, action and IP. Requests without any credentials are not recorded.
- Sign-ins carry the `method` (`password` means: without a second factor) and a coarse device (`Firefox · macOS`); the raw User-Agent is not stored.
- Changes carry before/after values (`{"changes": {field: {"from": …, "to": …}}}`). URLs, secrets, user names and
  recipients of alert channels appear only as `{"hidden": true}`.
- Turning mandatory 2FA on or off appears as `totp.policy_changed` (area `users`).
- Agent installations from the manager appear as `agent_enrollment.created` (with agent URL, operating system and
  manager address, never the token) and `agent_enrollment.revoked`. When the agent registers itself, the manager
  records `server.added` with the actor `enrollment` and the admin who created the script (`enrolled_by`).
- Servers added with **Agent connects to the manager** appear as `server.added` with `{"connection": "push"}`; a new
  push token as `server.push_token_renewed`. The token itself is never recorded.
- Changes to the [public status page](#public-status-page) appear as `status_page.changed` (area `system`), with
  before and after values.
- [Configuration files](#configuration-as-a-file) appear as `config.exported` and `config.imported` (area
  `system`), with the number of entries per area.
- Each look at [logs](installation.md#logs-for-troubleshooting) appears as `server.logs_viewed` with `kind`, `name`
  and `lines` (area `servers`). The lines themselves are not recorded.
- [Service checks](checks.md) appear as `check.created`, `check.updated` and `check.deleted` (area `servers`); the
  target only as hidden, since a URL can carry a token.
- Acknowledged alerts appear as `alert.acknowledged` (with the comment) and `alert.unacknowledged`, maintenance
  windows as `maintenance.created`, `maintenance.updated` and `maintenance.deleted` (area `alerting`). Tag and
  dependency changes are `server.updated`.
- **Export CSV** (`GET /api/v1/audit/export`, same filters) downloads the entries; the export is itself recorded as
  `audit.exported`. Cells that start with `=`, `+`, `-` or `@` get a leading `'` so spreadsheets do not run them.
