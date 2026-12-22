<p><img src="frontend/public/moni.svg" alt="moni" height="56"></p>

# moni

> Open-source monitoring for Linux and Windows hosts, their Docker containers, services and websites: a lean
> **agent** measures each host, a **manager** collects, checks services, stores history, raises alerts and offers a
> web interface. Manager and Linux agents run as hardened containers with Docker Compose, the Windows agent as a
> native service.

[![CI](https://github.com/anonym-rgath/MONI/actions/workflows/ci.yml/badge.svg)](https://github.com/anonym-rgath/MONI/actions/workflows/ci.yml)
[![License: Apache 2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)

## What moni is

- **Agent** (`moni-agent`): a measuring service without a user interface on every host. It reports CPU, memory, file
  systems with inodes, disk load, network, temperature, [watched services and
  processes](docs/installation.md#watching-services-and-processes), [pending package updates and "restart
  required"](docs/installation.md#package-updates-and-restart-required) and the state of the Docker containers through an encrypted, token-protected API and in
  Prometheus format (`/metrics`). On Linux it runs as a container, on Windows as a native service
  ([Windows agent](docs/windows.md)).
- **Manager** (`moni-manager`): polls several agents, stores history in SQLite (configurable retention), evaluates
  alert rules and shows everything in a web interface with sign-in, 2FA (optional or mandatory), optional OIDC and
  roles (admin, viewer). Alerts go to webhooks, email, ntfy, Telegram, Discord, Slack, Teams, Pushover or Gotify.
- **Service checks** from the manager: HTTP(S) with status and keyword, TCP ports with optional TLS, ping and DNS,
  with response time, availability and certificate expiry ([Service checks](docs/checks.md)).
- **Alert workflow:** acknowledge alerts, recurring maintenance windows, dependencies between servers, server tags and
  one message instead of many for [flapping](docs/alerts.md#flapping) alerts
  ([Alerts](docs/alerts.md#acknowledging)).
- **Monthly reports** of availability, alerts and check success per server, as a page, CSV or PDF
  ([Operations](docs/operations.md#monthly-reports)).
- **Status page** with state and 30 days of availability per server, check and group (for example "Website" from proxy,
  app and database), optionally public without sign-in
  for picked entries; can be switched off ([Operations](docs/operations.md#status-page)).
- **Configuration as a file:** rules, checks, maintenance windows, channels (without secrets) and server grouping as
  JSON to export and import, in the interface or with the CLI ([Operations](docs/operations.md#configuration-as-a-file)).
- **Script checks:** scripts the operator puts into a fixed folder on a host run as checks with the usual exit codes
  (OK, warning, critical); the manager only sees the results ([Script checks](docs/checks.md#script-checks)).
- **Logs for troubleshooting:** admins read the last lines of a container or systemd service on demand; switched off
  by default, nothing is stored ([Installation](docs/installation.md#logs-for-troubleshooting)).
- Manager and agent talk to each other over **mTLS** (own CA, pairing with a pairing code). Behind a reverse proxy or
  Cloudflare Tunnel a token mode works as well. Or the **agent connects to the manager** and sends its measurements
  itself, without an open port ([Installation](docs/installation.md#agent-connects-to-the-manager)).
- Docker is only reached through a **socket proxy with a tight read-only allowlist**, never through the socket itself. The
  containers run `read_only`, without capabilities and without new privileges.
- Images for amd64 and arm64 on GHCR, signed (cosign) and with an SBOM; the Windows agent as a zip with its SHA-256
  on the GitHub release.

```
 Browser ──HTTPS──▶ ┌───────────────┐   mTLS, poll every 15 s   ┌──────────────┐
                    │    Manager    │ ────────────────────────▶ │ Agent host A │
 Prometheus ──────▶ │ UI, SQLite,   │                           └──────────────┘
 (token)            │ alerts,       │   push token, HTTPS       ┌──────────────┐
                    │ checks        │ ◀──────────────────────── │ Agent host B │
                    └──┬─────────┬──┘   (agent behind NAT)      └──────────────┘
                       │         └─▶ HTTP / TCP / ping / DNS checks
                       └─▶ Webhook / email / push services
```

The manager measures its own host directly; no agent is needed there.

## Quick start

Requirements: Linux with Docker and the Compose plugin. Before the first start, check the
[image signature](docs/installation.md#verify-the-image-signature). `<VERSION>` below is the version you install: the
image default in `compose.manager.yaml` of your checkout (a release tag, see the [CHANGELOG](CHANGELOG.md)).

Also add `DOCKER_GID=<value>` to `.env` (`stat -c %g /var/run/docker.sock`, Docker Desktop on macOS: `0`), so that
your own `docker compose` calls work too; the scripts set it themselves.

**Manager:**

```
git clone https://github.com/anonym-rgath/MONI.git && cd MONI
cp .env.example .env && chmod 600 .env
docker run --rm ghcr.io/anonym-rgath/moni-manager:<VERSION> python -m moni.cli secret generate   # put the output into .env as MONI_SECRET_KEY
./scripts/start.sh manager
docker compose -f compose.manager.yaml logs moni-manager | grep "setup token"
```

Then open `https://localhost:8443` (browser warning because of the own CA), create the first admin with the setup token
and set up 2FA (recommended, can be skipped). Back up the master key separately from the data ([Backup](docs/backup.md)).

**Add a server:** in the manager under **Servers, Install agent**, download the install script for Linux or Windows
and run it on the new server. The agent installs itself and registers with the manager.

**Or pair an agent by hand** (on the host to be monitored, with `MONI_AGENT_BIND=0.0.0.0` in `.env`):

```
./scripts/start.sh agent
docker compose -f compose.agent.yaml exec moni-agent python -m moni.cli pair code
```

Paste the printed pairing code in the manager under **Servers, Pair server**. Behind NAT or without an open port, let
the agent [connect to the manager](docs/installation.md#agent-connects-to-the-manager) instead.
Details: [Installation](docs/installation.md) and [Pairing](docs/pairing.md).

## Documentation

| Topic | Page |
|---|---|
| Requirements, variables, signature check, socket proxy, push agents, watched services, logs | [Installation](docs/installation.md) |
| Connecting agent and manager, certificates, token mode | [Pairing](docs/pairing.md) |
| Agent on Windows Server and Windows 10/11 as a service | [Windows agent](docs/windows.md) |
| Reverse proxy, Traefik, Cloudflare Tunnel, OIDC | [Proxy](docs/proxy.md) |
| Tokens, error format, metrics, OpenAPI | [API](docs/api.md) |
| Prometheus and an example Grafana dashboard | [Grafana](docs/grafana.md) |
| Rules, channels, acknowledging, maintenance windows, tags | [Alerts](docs/alerts.md) |
| HTTP, TCP, ping and DNS checks from the manager, script checks on the host | [Service checks](docs/checks.md) |
| Backup and restore | [Backup](docs/backup.md) |
| From 1.x, within 2.x and to 3.0 | [Upgrade](docs/upgrade.md) |
| Scripts, logs, admin reset, reports, status page, configuration as a file, audit log | [Operations](docs/operations.md) |
| Release process for maintainers | [Release](docs/release.md) |
| Changes per version | [CHANGELOG](CHANGELOG.md) |

## Security and contributing

Report vulnerabilities confidentially as described in [SECURITY.md](SECURITY.md). Contributions:
[CONTRIBUTING.md](CONTRIBUTING.md).

## License

[Apache License 2.0](LICENSE)
