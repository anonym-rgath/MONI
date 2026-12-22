# Installation

moni consists of two roles, each running as a Docker Compose stack: the **agent** (measures one host) and the
**manager** (web interface, history, alerts). This page describes the installation of both roles. Connecting the
agent to the manager is described in [Pairing](pairing.md).

## Requirements

- Linux host with Docker Engine and the Compose plugin (`docker compose`). Architectures: amd64 and arm64.
- BuildKit if you build locally (the Dockerfile uses `FROM --platform=$BUILDPLATFORM`). Current Docker versions
  include it.
- Access to `ghcr.io` to pull the images.
- The user running the scripts may use the Docker socket.
- Docker Desktop on macOS: the mount `/:/host/root:ro,rslave` in the Compose files does not work there. For
  permanent operation use a Linux host.
- Windows Server 2016+ and Windows 10/11 (x64) run the agent natively as a service, without Docker; the manager
  needs Linux. See [Windows agent](windows.md).

## Getting the repository

```
git clone https://github.com/anonym-rgath/MONI.git
cd MONI
cp .env.example .env
chmod 600 .env
```

`.env` contains secrets and never belongs in a repository. Compose reads it automatically. Also add
`DOCKER_GID=<value>` there (Linux: `stat -c %g /var/run/docker.sock`, Docker Desktop on macOS: `0`, see
[`DOCKER_GID`](#docker_gid)). The scripts set the value themselves; with the entry your own `docker compose` calls
(`exec`, `logs`, `cp`), which otherwise require the value as well, work too.

## Verify the image signature

All images are signed with cosign (keyless via GitHub OIDC). Verify the signature before you start an image for the
first time. `<VERSION>` here and below is the version you install: the image default in `compose.agent.yaml` and
`compose.manager.yaml` of your checkout, which is the release tag without the `v`.

```
cosign verify ghcr.io/anonym-rgath/moni-agent:<VERSION> \
  --certificate-identity-regexp '^https://github.com/anonym-rgath/MONI/\.github/workflows/release\.yml@refs/tags/v' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
```

Tested with cosign 3.x; older versions may not find the signature (cosign 3 stores it by default in the new bundle
format as an OCI referrer).

For the manager image replace `moni-agent` with `moni-manager`. The images also contain an SBOM and a provenance
attestation. The process that creates them is described in [Release](release.md).

## Installing the manager

1. Generate the master key:

   ```
   docker run --rm ghcr.io/anonym-rgath/moni-manager:<VERSION> python -m moni.cli secret generate
   ```

2. Put the printed value into `.env` as `MONI_SECRET_KEY=`.
3. Start:

   ```
   ./scripts/start.sh manager
   ```

4. Read the setup token from the log (it appears there once, as long as no admin exists):

   ```
   docker compose -f compose.manager.yaml logs moni-manager | grep "setup token"
   ```

5. Open `https://localhost:8443` (browser warning: the certificate comes from the manager's own CA), create the
   first admin with the setup token and set up two-factor authentication (TOTP), or skip it for now
   ([Operations](operations.md#two-factor-authentication)). Keep the recovery codes in a safe place.

### Master key

`MONI_SECRET_KEY` encrypts all secrets stored reversibly: TOTP secrets, SMTP password, OIDC client secret, webhook
HMAC secrets, agent tokens in token mode and the CA key on disk.

- It lives in `.env` on the host, **not** in the data volume. Back it up separately from the database (see
  [Backup](backup.md)). Without it, 2FA, alert channels and pairings are lost.
- It never appears in the log or in the output of `scripts/diagnose.sh`. Do not pass it on, and do not pass on the
  output of `docker compose config`: that prints it.
- Key rotation: generate a new key, set `MONI_SECRET_KEY=<new>,<old>` (the first encrypts, all decrypt), restart the
  manager and run `docker compose -f compose.manager.yaml exec moni-manager python -m moni.cli secret reencrypt`.
  Then set `MONI_SECRET_KEY=<new>` and restart. Back up the database first.

### Handing over initial passwords and credentials

An admin creates new users and assigns an initial password. Pass it on only through a secure channel (password
manager, in person), never by email or chat, and have it changed at the first sign-in. Pass passwords and tokens to
the CLI through a file or standard input (`--password-file`, `--token-file`, `--pairing-code-file`, `-` for stdin),
never as an argument: arguments end up in the shell history.

## Installing the agent

The simplest way for a new Linux or Windows server is the install script from the manager (**Servers, Install
agent**): it installs the agent and registers it with the manager, see
[Pairing](pairing.md#installing-an-agent-from-the-manager). To install by hand from the repository:

```
./scripts/start.sh agent
```

By default the agent only listens on `127.0.0.1:9810`. For a manager on another machine to reach it, set in `.env`:

```
MONI_AGENT_BIND=0.0.0.0
MONI_PUBLIC_URL=https://agent.example.org:9810
```

and allow port 9810 in the firewall only from the manager. `MONI_PUBLIC_URL` is embedded in the pairing code;
without it you enter the URL yourself when pairing. Continue with [Pairing](pairing.md).

For Windows hosts there is a native agent without Docker, see [Windows agent](windows.md).

### Agent connects to the manager

Instead of opening a port for the manager, the agent can send its measurements to the manager itself: useful behind
NAT, on a home connection or when only outgoing connections are allowed. In the manager, **Servers, Pair
server**, choose **Agent connects to the manager** and give a name; the manager shows a push token once. Put it into
the agent's `.env`:

```
MONI_PUSH_URL=https://moni.example.org:8443
MONI_PUSH_TOKEN=moni_push_…
MONI_PUSH_CA=<only while the manager uses its own certificate, see Variables>
```

and start the agent (`./scripts/start.sh agent`; with your own Compose file, pass the three variables into its
`environment`). The agent's port then needs no firewall rule and can stay on `127.0.0.1`. The agent sends every collect
interval and, after an outage, everything the manager is missing from its ring buffer (`MONI_BUFFER_SECONDS`, two hours
by default). A server that sends nothing for two intervals is marked as failing like a polled one and becomes
**unreachable** after three cycles. **Renew token** in the server's menu **…** under **Administration, Servers** issues a new token;
the old one stops working at once. Agents behind one address count together against `MONI_RATE_LIMIT_PER_MINUTE` (120
requests a minute, an agent sends four at the default interval); raise it for many agents behind one NAT.

Manager and agent on the same host are possible. The Compose files carry fixed project names (`moni-manager` and
`moni-agent`), so both stacks do not get in each other's way and `docker compose -f compose.<role>.yaml …` always hits
the right stack.

## Docker socket and socket proxy

moni reads container information through the Docker API but never gets the socket itself. Every Compose file brings
its own `docker-socket-proxy` (`wollomatic/socket-proxy`, pinned by digest). Its allowlist permits only `GET` on the
container list and `inspect`, `stats` and `logs` of individual containers. No `exec`, no write methods. Only the
respective moni service may connect; the `socket-proxy` network is `internal`. moni reads `logs` only when an admin
asks for them and `MONI_LOGS=1` is set (see [Logs for troubleshooting](#logs-for-troubleshooting)).

To be honest: `inspect` also returns the environment variables of other containers, and `logs` whatever the
containers write, so a compromised moni could read them. That is why the proxy allows only `GET` on exactly these
paths, and the agent works read-only.

### `DOCKER_GID`

The proxy runs as user `65534` with the group of the Docker socket. `DOCKER_GID` is **required**:

- Linux: `stat -c %g /var/run/docker.sock`
- Docker Desktop on macOS: `0`

The scripts `scripts/*.sh` set the value themselves if it is neither in the environment nor in `.env`. If you call
`docker compose` directly, add it to `.env`. A wrong value shows like this: moni reports Docker as "unreachable"
(alert "Docker API unreachable") although containers are running.

### Using an existing central socket proxy

If you already run a proxy with a matching allowlist, replace the bundled one with an override. Example
`compose.override.yaml` for the agent (for the manager accordingly with `moni-manager`):

```yaml
services:
  moni-agent:
    environment:
      - DOCKER_API_BASE=http://my-socket-proxy:2375
    networks:
      - default
      - central-proxy
  docker-socket-proxy:
    profiles: ["do-not-start"]

networks:
  central-proxy:
    external: true
```

Compose reads `compose.override.yaml` only if you call `docker compose` without `-f` or name both files with `-f`.
The scripts call `docker compose -f compose.<role>.yaml` and therefore do not read the override; in that case start
with `docker compose -f compose.agent.yaml -f compose.override.yaml up -d`. The central proxy must enforce the same
allowlist (only `GET`, only container list, `inspect`, `stats`, and `logs` if you switch logs on).

## Building images locally

Instead of the published images from GHCR you can build them yourself (BuildKit required):

```
docker build --target agent -t moni-agent:local .
docker build --target manager -t moni-manager:local .
```

and set `MONI_AGENT_IMAGE=moni-agent:local` or `MONI_MANAGER_IMAGE=moni-manager:local` in `.env`. With
`./scripts/redeploy.sh agent --local` (or `manager`) the stack restarts without pulling.

## Variables

They are set in `.env` (Compose passes them to the container). Without an entry the default applies. `<VERSION>` is the
version of your checkout (see [above](#verify-the-image-signature)).

| Variable | Role | Default | Meaning |
|---|---|---|---|
| `MONI_SECRET_KEY` | manager | – (required) | Master key, see [above](#master-key) |
| `MONI_MANAGER_IMAGE` | manager | `ghcr.io/anonym-rgath/moni-manager:<VERSION>` | Manager image |
| `MONI_AGENT_IMAGE` | agent | `ghcr.io/anonym-rgath/moni-agent:<VERSION>` | Agent image |
| `DOCKER_GID` | both | – (required) | Group of the Docker socket, see [above](#docker_gid) |
| `MONI_TLS` | both | `on` | `on`: HTTPS (agent with mTLS, manager with its own certificate). `off`: only behind a trusted proxy, see [Proxy](proxy.md) |
| `MONI_TRUSTED_PROXIES` | both | empty | IPs/CIDRs of trusted proxies, comma-separated. Only effective with `MONI_TLS=off`; with `on` it is ignored (warning in the log) |
| `MONI_MANAGER_BIND` | manager | `127.0.0.1` | Host address the manager binds its ports to |
| `MONI_HTTPS_PORT` | manager | `8443` | Published HTTPS port on the host (target of the redirect from port 8080, health check). With `MONI_TLS=on` the manager sends HSTS (`max-age=31536000`, without subdomains) |
| `MONI_MANAGER_HOSTNAMES` | manager | host name, `localhost`, `127.0.0.1` | Names and IPs in the HTTPS certificate, comma-separated. Port 8080 redirects only requests to these names to HTTPS and answers all others with 400 |
| `MONI_AGENT_BIND` | agent | `127.0.0.1` | Host address for port 9810; `0.0.0.0` for a manager on another machine |
| `MONI_AGENT_PORT` | agent | `9810` | Published host port of the agent (the container always listens on 9810) |
| `MONI_PUBLIC_URL` | agent | empty | `https://host[:port]`, embedded in the pairing code; no path |
| `MONI_ENROLL_URL` | agent | empty | Manager address `https://host[:port]` for the one-time registration after an [installation from the manager](pairing.md#installing-an-agent-from-the-manager). Set by the install script, ignored once paired |
| `MONI_ENROLL_TOKEN` | agent | empty | One-time enrollment token for `MONI_ENROLL_URL` (both or neither). Set by the install script |
| `MONI_ENROLL_CA` | agent | empty | Base64 of the manager's CA certificate (PEM), trusted in addition to the system CAs for the registration. Set by the install script |
| `MONI_PUSH_URL` | agent | empty | Manager address `https://host[:port]`: the agent sends its measurements there instead of being polled. See [Agent connects to the manager](#agent-connects-to-the-manager) |
| `MONI_PUSH_TOKEN` | agent | empty | Push token the manager shows once when the server is added (`moni_push_…`; both or neither with `MONI_PUSH_URL`) |
| `MONI_LOGS` | agent, manager | `0` | `1`: admins may read the last lines of containers and services on this host, see [Logs for troubleshooting](#logs-for-troubleshooting) |
| `MONI_JOURNAL_GID` | agent, manager (Compose) | `65534` | Group of the host that may read the systemd journal (`getent group systemd-journal`), for service logs |
| `MONI_CHECKS_DIR` | agent, manager | empty (Compose: `/checks`; Windows: `C:\ProgramData\Moni\checks`) | Folder with [check scripts](checks.md#script-checks); empty switches them off |
| `MONI_CHECKS_HOST_DIR` | agent, manager (Compose) | `./checks` | Host folder mounted read-only at `/checks` |
| `MONI_CHECKS_INTERVAL` | agent, manager | `60` | Seconds between two runs of the check scripts (10 to 3600) |
| `MONI_CHECKS_TIMEOUT` | agent, manager | `10` | Seconds a check script may run (1 to 300, at most the interval); then it is ended and counts as unknown |
| `MONI_AUTO_UPDATE` | agent (Windows) | `0` | `1`: install newer releases the manager runs, see [Windows agent](windows.md#automatic-update). Ignored with a warning on Linux |
| `MONI_PUSH_CA` | agent | empty | Base64 of the manager's CA certificate (PEM), trusted in addition to the system CAs when sending. Needed while the manager uses its own certificate (`curl -s https://<manager>/api/v1/ca.crt \| base64 -w0`) |
| `MONI_ALLOW_PRIVATE_TARGETS` | manager | `1` | `0`: reach agents, service check targets, webhooks and push services, OIDC providers and SMTP servers only at public addresses (no private networks, no localhost). Link-local and cloud metadata (`169.254.0.0/16`, `fe80::/10`) are always blocked; every resolved address is checked when connecting |
| `MONI_COLLECT_INTERVAL` | both | `15` | Measuring and polling interval in seconds |
| `MONI_POLL_TIMEOUT` | manager | `10` | Timeout per agent poll in seconds |
| `MONI_RETENTION_RAW_HOURS` | manager | `48` | Retention of raw data in hours |
| `MONI_RETENTION_MINUTE_DAYS` | manager | `30` | Retention of minute values in days; at least `62` for complete [monthly reports](operations.md#monthly-reports) |
| `MONI_RETENTION_HOUR_DAYS` | manager | `365` | Retention of hour values in days |
| `MONI_SESSION_IDLE_MINUTES` | manager | `60` | Sign-out after inactivity in minutes |
| `MONI_SESSION_MAX_HOURS` | manager | `12` | Absolute session duration in hours |
| `MONI_API_DOCS` | both | `0` | `1`: interactive API documentation under `/api/v1/docs` and specification under `/api/v1/openapi.json`, both reachable without sign-in. Off by default; the specification is also in [`docs/api/`](api/) |
| `API_CORS_ORIGINS` | both | empty | Allowed origins for browser access to the API, comma-separated |
| `DOCKER_STATS_TIMEOUT` | both | `2.5` | Timeout per Docker stats query in seconds |
| `DOCKER_INSPECT_TIMEOUT` | both | `1.0` | Timeout per container inspect in seconds |
| `MAX_DOCKER_WORKERS` | both | `8` | Parallel workers for container metrics |
| `MONI_WATCH_SERVICES` | agent, manager | empty | Services to watch, comma-separated, up to 50: systemd units (`nginx` means `nginx.service`) or Windows service names. See [Watching services and processes](#watching-services-and-processes) |
| `MONI_WATCH_PROCESSES` | agent, manager | empty | Process names to count, comma-separated, up to 50 (Linux: the kernel name of up to 15 characters, as `ps -o comm` shows it) |
| `DOCKER_API_BASE` | both | proxy from the Compose file (`off` on Windows) | Docker API of the socket proxy. `off`: measure no containers; the snapshot then has no Docker part and the rule **Docker API unreachable** does not fire (hosts without Docker) |

The following variables are set by the image or the Compose file. Only change them if you know why.

| Variable | Default | Meaning |
|---|---|---|
| `MONI_ROLE` | `agent` (`manager` in the manager image) | Role of the process |
| `MONI_DATA_DIR` | `/data` (Windows agent: `C:\ProgramData\Moni\agent`) | Data directory in the container (the volume) |
| `MONI_PORT` | `9810` (manager internally `8001`) | Port of the Python process in the container |
| `MONI_BIND_HOST` | `0.0.0.0` (manager internally `127.0.0.1`) | Bind address of the Python process |
| `MONI_TRUST_LOCAL_PROXY` | empty (manager internally `1`) | Evaluate forwarding headers from the nginx in the manager image |
| `MONI_BUFFER_SECONDS` | `7200` | Size of the ring buffer in the agent (seconds) |
| `MONI_RATE_LIMIT_PER_MINUTE` | `120` | Requests per minute and client before the API answers with 429 |
| `MONI_LOG_FILE` | empty (Windows agent: `<MONI_DATA_DIR>\logs\agent.log`) | Log to this file instead of stdout, rotated at 10 MB with three old files |

Invalid values prevent the start with an error message (`docker compose logs`).

## Watching services and processes

Besides CPU, memory, file systems (with the share of used inodes) and disk load (bytes read and written and the busy
share per disk), the agent watches services and processes you name. Add the variables to the agent's `.env` (Linux)
or `agent.env` (Windows) and restart the agent:

```
MONI_WATCH_SERVICES=nginx,postgresql,getty@tty1
MONI_WATCH_PROCESSES=java,node
```

and in `compose.agent.yaml` under `environment` (the shipped file passes them on):
`MONI_WATCH_SERVICES=${MONI_WATCH_SERVICES:-}` and `MONI_WATCH_PROCESSES=${MONI_WATCH_PROCESSES:-}`.

The manager watches its own host the same way, with the variables in its `.env` (the shipped `compose.manager.yaml`
passes them on as well) and a restart of the manager.

- **Services on Linux** are read from the cgroup tree under `/sys/fs/cgroup` (already mounted read-only as
  `/host/sys`), without D-Bus or extra rights. A unit counts as running while at least one of its processes lives.
  A oneshot unit that has finished therefore counts as stopped: watch only long-running services. Units in their
  own slices (`Slice=` in the unit file) are found too. A unit name without a unit-type suffix gets `.service`, as
  in systemd (`worker@a.example` means `worker@a.example.service`, `backup.timer` stays as it is).
- **Services on Windows** are read by their service name (not the display name). An unknown name counts as stopped.
- **Processes** are counted by name across the whole host.

New metrics `moni_service_up{service}`, `moni_process_count{process}`, `moni_disk_busy_percent{device}`,
`moni_disk_read_bytes` and `moni_disk_write_bytes{device}` and `moni_filesystem_inodes_usage_percent`, default rules
**Service stopped**, **Process not running**, **Disk busy** and **Inodes running out** (see
[Alerts](alerts.md#default-rules)). Names may contain letters, digits and `@._:+-`; anything else stops the start
with an error message.

## Package updates and restart required

The agent (and the manager for its own host) reports how many package updates are waiting and whether the host asks
for a restart. Nothing needs to be set up; it reads files under the host root that the shipped Compose files already
mount read-only (`/:/host/root`). moni never runs `apt` or `dpkg` and never installs anything.

- **Pending updates** (Debian, Ubuntu, Raspberry Pi OS and other hosts with `apt`): the installed versions from
  `/var/lib/dpkg/status` are compared with the package lists in `/var/lib/apt/lists`, the way `apt list
  --upgradable` does without a `/etc/apt/preferences` file: backports count only for packages installed from them,
  held packages (`apt-mark hold`) not at all. An update counts as a security update when the newest version comes
  from a security source (`…-security`). The number is as fresh as the lists: `apt-daily.timer` refreshes them once a
  day on Debian and Ubuntu, otherwise after your own `apt update`. moni counts again only after the lists or the
  installed packages changed; on a Raspberry Pi that takes a few seconds once.
- **Restart required**: the file `/run/reboot-required`, which Debian-based systems create when an update (kernel,
  C library …) needs a restart. Ubuntu always creates it, Debian and Raspberry Pi OS only with the package
  `update-notifier-common` installed. On Windows the agent reads the restart flags of Windows Update and servicing
  from the registry; it does not count pending Windows updates.

Not reported: hosts without `apt` (Alpine, Fedora, Arch …), and lists that apt stores compressed with lz4, xz or zstd
(`Acquire::GzipIndexes`, usual only in container images; gzip is read). The server detail shows the numbers next to
the agent version; the metrics are `moni_host_updates_pending`, `moni_host_updates_security` and
`moni_host_reboot_required`, the default rules **Security updates pending** and **Restart required** (see
[Alerts](alerts.md#default-rules)).

## Logs for troubleshooting

When a container or service misbehaves, admins can read its last lines in the server detail (tab **Logs**) without
signing in to the host. It is meant for a quick look, not as a log store: moni reads the lines from the host when
you ask, shows up to 500 of them and keeps nothing. Every view is recorded in the audit log as `server.logs_viewed`
with source, name and number of lines.

Logs are switched off by default. To switch them on for a host, add to its `.env` and restart the agent (or the
manager for its own host):

```
MONI_LOGS=1
MONI_JOURNAL_GID=101   # getent group systemd-journal | cut -d: -f3
```

- **Containers** are read through the socket proxy (`GET /containers/{name}/logs`, standard output and errors with
  time stamps). The shipped Compose files allow this path; a [central socket proxy](#using-an-existing-central-socket-proxy)
  must allow it too, otherwise moni answers "The logs cannot be read on the host".
- **Services** (systemd units) are read from the host's journal under `/var/log/journal` and `/run/log/journal`
  through the read-only root mount, with `libsystemd` in the image. The container needs the journal's group:
  `group_add` in the Compose files takes `MONI_JOURNAL_GID` (on some systems the group is `adm`). Without it the
  answer is "No lines" or "The logs cannot be read on the host". A name without a unit-type suffix gets `.service`,
  as for [watched services](#watching-services-and-processes).
- On **Windows** only container logs exist; service logs answer "Not available on this host".
- An agent that [connects to the manager](#agent-connects-to-the-manager) offers no logs, since the manager cannot
  reach it.
- The manager reads its own host the same way, with `MONI_LOGS` and `MONI_JOURNAL_GID` in its `.env`.

Lines are cut at 2,000 characters, control characters are removed. Errors and journal entries of priority `err` and
above are shown in red.

## Checking

```
./scripts/smoke.sh agent      # or manager
```

More scripts: [Operations](operations.md).
