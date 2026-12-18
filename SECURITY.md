# Security policy

## Supported versions

Security fixes are provided for the **latest minor release of the current major version** (currently 3.0.x). Older
versions, in particular 2.x and 1.x (Linux Monitor), get no fixes. Update to the latest version
([Upgrade](docs/upgrade.md)).

## Reporting a vulnerability

Do **not** report vulnerabilities in a public issue; report them confidentially through GitHub:
**Security, Report a vulnerability** on the repository page
([Private Vulnerability Reporting](https://github.com/anonym-rgath/MONI/security/advisories/new)).

Please state the version, the role (agent or manager), steps to reproduce and the impact. Do not attach real
credentials or logs containing secrets (for logs use `scripts/diagnose.sh`, see [Operations](docs/operations.md)).

**Response time:** We usually confirm receipt within 7 days and get back to you with an assessment and a schedule.
moni is maintained in spare time, so this is a best-effort commitment, not a contractual deadline. We publish the fix
together with a security advisory and credit the reporter if they wish.

## Scope

In scope: agent and manager (backend, web interface, public status page), the Compose files, the operations scripts, the
install scripts the manager creates, the Windows agent with `install.ps1` and `update.ps1`, and the published images and
the Windows zip including the release pipeline. Examples: bypassing sign-in or permissions, reading secrets, weaknesses
in mTLS pairing, escaping the container hardening, injection.

Out of scope: attacks that already require admin rights or access to the Docker host; missing hardening of a setup
that deviates from the default (e.g. agent port 9810 open to the internet, `MONI_TLS=off` without a proxy);
vulnerabilities in dependencies without impact on moni; denial of service through load without amplification.

## Deliberate design decision: read access to the host

The agent and the manager (for its own machine) measure the host from the inside. For that the Compose files mount:

- `/:/host/root:ro,rslave`: the **entire host file system, read only**. moni derives the usage of all file systems
  from it (`statvfs` per mount point from `/proc/1/mounts`), including disks mounted later.
- `/proc:/host/proc:ro` and `/sys:/host/sys:ro`: CPU, memory, load, network, temperatures. This also makes the
  **host's process list including command lines** visible.
- Docker API through the socket proxy (only `GET` on list, `inspect`, `stats` and `logs`): `inspect` also returns the
  **environment variables of all containers**, `logs` their **output**, see
  [Installation](docs/installation.md#docker-socket-and-socket-proxy). moni reads logs only with `MONI_LOGS=1` and
  when an admin asks, but the proxy allows the path in any case.
- With `MONI_JOURNAL_GID` the container joins the journal's group and can read the **systemd journal** of the host
  ([Logs for troubleshooting](docs/installation.md#logs-for-troubleshooting)). The default `65534` grants nothing.

This is intended and part of the purpose. A compromised moni can therefore read everything the container user `app`
(not root) may read on the host. That includes world-readable files, command lines of other processes and environment
variables of other containers. Only files reserved for root (e.g. `/etc/shadow`, `/root`, volumes under
`/var/lib/docker`) and `/proc/<pid>/environ` of other processes are not readable, because all capabilities are
dropped. moni cannot write anything: the mounts are `ro`, the container is `read_only`, has `cap_drop: ALL` and
`no-new-privileges`, and the socket proxy allows no write methods.

**Consequence for operation:** Do not store secrets on the host world-readable, in command lines, in container
environment variables or, with logs switched on, in container output or the journal if moni should not see them. Docker
secrets or files with mode 600 are suitable for container secrets.

**Alternative to `/` that was considered:** Individual mount points instead of `/` work technically but have
consequences. `statvfs` needs a path on every file system, including the root file system. Without `/` every file
system would need its own mount (for the root file system, for example, an empty directory on it) and a mapping to the
mount points from `/proc/1/mounts`. Automatic detection of new disks would be lost, and the Compose file would have to
be adapted per host. Similarly `/proc` could be restricted to the files that are read (`stat`, `meminfo`, `loadavg`,
`uptime`, `1/net/dev`, `1/mounts`), which would hide the process list. Neither is implemented at the moment; whoever
needs it can restrict it with a `compose.override.yaml` and then loses the affected metrics.

## Further trust boundaries

- **Script checks:** the agent runs the scripts in its checks folder ([Script checks](docs/checks.md#script-checks)). On
  Linux they run inside the agent container with its rights (read-only mount, no capabilities); on Windows under the
  service account `NT SERVICE\MoniAgent`. Whoever can write the folder runs code as the agent: on Linux the agent
  refuses scripts and folders writable by group or others, on Windows the installer limits the folder to administrators
  and SYSTEM. The manager has no way to send, change or start scripts.
- **Windows automatic update** (opt-in, `MONI_AUTO_UPDATE=1`): the agent passes on only a version number it learned
  from authenticated traffic with the manager. The update task (SYSTEM) downloads that release from the project's
  GitHub releases, checks it against the published SHA-256 and never installs an older or equal version
  ([Automatic update](docs/windows.md#automatic-update)). The checksum protects the download, not a compromised
  release; the zip is not signed.
- **Agents that connect to the manager** authenticate with a push token per server; the manager stores only a hash
  and accepts at most 500 points per request ([API](docs/api.md#agents-that-connect-to-the-manager)).
- **Public status page** (off by default): reachable without sign-in, shows only the entries an admin ticked, by name
  and state, never addresses, errors or IDs ([Operations](docs/operations.md#public-status-page)).
- **Install scripts from the manager** carry a one-time enrollment token (24 hours, stored as a hash); treat a
  downloaded script like a password until it has run ([Pairing](docs/pairing.md#installing-an-agent-from-the-manager)).

## Known CodeQL findings left on purpose

CodeQL reports two places as possible server-side request forgery (SSRF). Both stay on purpose, because the address is
part of the function and only an admin sets it:

- `backend/moni/auth/oidc.py`: the manager fetches the OIDC discovery of an **issuer entered by the admin**. Without
  this fetch there would be no OIDC sign-in. The call is still protected: only `https://`, no redirects, no proxy
  variables from the environment, time and size limit, no error texts with response content.
- `backend/moni/manager/poller.py`: the manager polls the **agent URL configured by the admin**. That is the purpose of
  the manager. Here too: no redirects, no proxy from the environment, time limit; with mTLS it checks the certificate
  against its own CA.

[Service checks](docs/checks.md) and alert channels (webhooks, push services, SMTP) reach admin-set targets in the
same way. All outgoing connections of the manager go through the same guard: link-local addresses and cloud metadata
are always blocked, private networks with `MONI_ALLOW_PRIVATE_TARGETS=0`.

An admin can thereby make the manager query addresses in its network. In moni this counts as an admin right; grant it
sparingly. Reports about these two places are welcome if you show a way without admin rights.
