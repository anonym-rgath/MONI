# Service checks

Besides what the agents measure on their hosts, the manager checks services from the outside: a website, a port, a
host or a DNS name. A check fails when the service does not answer as expected, even while the server behind it runs
fine. Admins manage checks in the interface (**Service checks**) or through the API (`/api/v1/checks`, see
[API](api.md#service-checks)); viewers see them.

## Kinds

| Kind | Target | Succeeds when | Options |
|---|---|---|---|
| `http` | URL with `http://` or `https://` | the response arrives in time with an expected status and, if set, contains the keyword | `expected_status` (default `200-399`, ranges and lists such as `200,204`), `keyword` (searched in the first MiB of the body), `verify_tls` (default on), `follow_redirects` (default on, at most 5) |
| `tcp` | `host:port`, IPv6 as `[address]:port` | the connection opens (with `tls`: the TLS handshake succeeds) | `tls` (default off), `verify_tls` (default on) |
| `ping` | host name or IP address | at least one of three ICMP echo requests is answered | none |
| `dns` | name to resolve | the DNS server answers with at least one record of the type and, if set, the expected value | `record_type` (`A`, `AAAA`, `CNAME`, `MX`, `TXT`, `NS`; default `A`), `server` (IP address; default the first `nameserver` of the manager host), `expected` (compared without case and trailing dot; MX by host name) |

For `https://` URLs and `tcp` with `tls` the manager also reads the expiry of the certificate, even with
`verify_tls` off. With redirects it is the certificate of the configured address, not of the redirect target. TLS
checks require TLS 1.2 or newer; an older server fails with "TLS handshake failed".

Every check has an **interval** (30 to 3600 seconds, default 60) and a **timeout** (1 to 60 seconds, default 10,
shorter than the interval). The response time covers the whole exchange: for HTTP from the connection to the end of
the response including redirects, for TCP the connection and handshake, for ping the mean of the answered requests,
for DNS the query. At most 200 checks per manager.

A check is **shown and alerted on a server**: by default the manager's own server, optionally any other one (for
example the host that serves the website). Its alerts then belong to that server and follow that server's muting.
The check itself always runs on the manager, whatever the state of that server.

## Alerts

The manager offers three metrics per check, with the labels `check` (name) and `kind`:

| Metric | Meaning |
|---|---|
| `moni_check_up` | 1 if the last run succeeded, otherwise 0 |
| `moni_check_response_seconds` | response time of the last successful run in seconds |
| `moni_check_cert_days_left` | days until the certificate of the target expires (`https://` and `tcp` with TLS) |

Three default rules use them ([Alerts](alerts.md#default-rules)): **Check failed** (critical after 60 seconds, so
one failed run alone does not alert with the default interval), **Check slow** (above 2 / 5 seconds for 5 minutes)
and **Check certificate expiring** (under 21 / 7 days). A disabled or deleted check drops out silently; an open alert
is resolved without a message. Changing the target, kind, options or timeout clears the last result and runs the
check again within a few seconds.

## History and availability

Every run stores up, response time and certificate expiry in the time series of the manager's own server (label
`check_id`), with the usual retention ([Installation](installation.md#variables)). The list shows the share of
successful runs over 24 hours and 30 days; `GET /api/v1/checks/{id}/history` returns the points.

## Network and permissions

- Every connection goes through the same guard as webhooks and agents: link-local addresses and cloud metadata are
  always blocked, private networks only with `MONI_ALLOW_PRIVATE_TARGETS=0`. A blocked target fails with
  "Target blocked". The system resolver of the manager host (Docker: its embedded DNS) is always allowed; a DNS
  server entered in a check is a target like any other.
- **Ping** uses unprivileged ICMP sockets, so the container needs no capability. Linux allows them for the groups in
  `net.ipv4.ping_group_range`; Docker 20.10 and newer opens that range in every container. If ping is not permitted,
  the check fails with "Ping not permitted on the manager host (net.ipv4.ping_group_range)"; set the sysctl for the
  manager container (`sysctls: net.ipv4.ping_group_range: "0 2147483647"`) or use a `tcp` check instead.
- No proxy from the environment, no custom headers and no credentials in URLs (the API rejects them). Error texts
  are fixed sentences ("Timeout", "Connection refused", "Unexpected status 503", "Keyword not found"); response
  contents never reach the API, the log or a notification.
- The audit log records `check.created`, `check.updated` and `check.deleted`; the target appears only as hidden,
  since a URL can carry a token in its query ([Operations](operations.md#audit-log)).

## Script checks

For anything moni does not measure itself (a backup that must have run, a RAID state, a queue length), put a small
script into the **checks folder** of a host. The agent runs every script there every `MONI_CHECKS_INTERVAL` seconds
(10 to 3600, default 60) and reports the result with its measurements. The manager cannot send, change or start
scripts; it only sees the results. They appear in the server's **Services** tab and as the metric
`moni_script_status{script}` with the default rule **Script check failed**.

A script follows the usual plugin convention:

| Exit code | Result | Value of `moni_script_status` |
|---|---|---|
| 0 | OK | 0 |
| 1 | Warning | 1 |
| 2 | Critical | 2 |
| anything else, or no result within `MONI_CHECKS_TIMEOUT` seconds (1 to 300, default 10) | Unknown | 3 |

The first line of the output is the message (up to 300 characters; anything after `|`, as plugins write performance
data, is dropped). The name is the file name without its extension: letters, digits and `._-`, up to 64 characters.
**Script check failed** warns at 1 and is critical from 2, so an unknown result counts as critical.

```sh
#!/bin/sh
# /opt/moni-agent/checks/backup.sh: warns when the last backup is older than a day
last=$(stat -c %Y /host/root/srv/backup/last.tar 2>/dev/null) || { echo "No backup found"; exit 2; }
age=$(( ($(date +%s) - last) / 3600 ))
[ "$age" -lt 24 ] && { echo "Last backup $age h ago"; exit 0; }
echo "Last backup $age h ago"; exit 1
```

### Linux

The Compose files mount the folder `checks` next to them (`/opt/moni-agent/checks` for an agent installed from the
manager; another one with `MONI_CHECKS_HOST_DIR`) read-only at `/checks`. Docker creates it if it is missing.

- Scripts run **inside the agent container**, as its user, without capabilities and with a read-only file system
  (`/tmp` is writable). `sh`, the core utilities and Python 3 are there; the host's files are under `/host/root`,
  `/host/proc` and `/host/sys` (read-only), which the scripts also get as `HOST_ROOT`, `HOST_PROC`, `HOST_SYS` and
  `HOST_ETC`. They get no other variables of the agent, so no keys or tokens.
- A script runs only if it is a regular file, executable for the agent (`chmod 755`) and not writable by group or
  others; the folder must not be writable by group or others either. Symbolic links, hidden files and files ending
  in `~` are skipped, and of two files with the same name (`backup.sh`, `backup.py`) only the first in
  alphabetical order runs. The agent logs each skipped file once (`docker compose logs`). Only the first 4 KiB of
  the output are kept.
- At most 50 scripts per host. They run one after another, so keep each one short.

### Windows

The [Windows agent](windows.md) runs `.ps1`, `.bat`, `.cmd` and `.exe` files from `C:\ProgramData\Moni\checks`,
which the installer creates so that only administrators and SYSTEM can change it. Scripts run under the agent's
service account (`NT SERVICE\MoniAgent`); PowerShell scripts with `-ExecutionPolicy Bypass`. Another folder can be
set with `MONI_CHECKS_DIR`; it must be just as protected, because whoever can write there runs code as the agent.
