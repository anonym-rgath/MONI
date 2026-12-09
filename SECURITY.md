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
Moni is maintained in spare time, so this is a best-effort commitment, not a contractual deadline. We publish the fix
together with a security advisory and credit the reporter if they wish.

## Scope

In scope: agent and manager (backend, web interface), the Compose files, the operations scripts and the published
images including the release pipeline. Examples: bypassing sign-in or permissions, reading secrets, weaknesses in mTLS
pairing, escaping the container hardening, injection.

Out of scope: attacks that already require admin rights or access to the Docker host; missing hardening of a setup
that deviates from the default (e.g. agent port 9810 open to the internet, `MONI_TLS=off` without a proxy);
vulnerabilities in dependencies without impact on Moni; denial of service through load without amplification.

## Deliberate design decision: read access to the host

The agent and the manager (for its own machine) measure the host from the inside. For that the Compose files mount:

- `/:/host/root:ro,rslave`: the **entire host file system, read only**. Moni derives the usage of all file systems
  from it (`statvfs` per mount point from `/proc/1/mounts`), including disks mounted later.
- `/proc:/host/proc:ro` and `/sys:/host/sys:ro`: CPU, memory, load, network, temperatures. This also makes the
  **host's process list including command lines** visible.
- Docker API through the socket proxy (only `GET` on list, `inspect`, `stats`): `inspect` also returns the
  **environment variables of all containers**, see [Installation](docs/installation.md#docker-socket-and-socket-proxy).

This is intended and part of the purpose. A compromised Moni can therefore read everything the container user `app`
(not root) may read on the host. That includes world-readable files, command lines of other processes and environment
variables of other containers. Only files reserved for root (e.g. `/etc/shadow`, `/root`, volumes under
`/var/lib/docker`) and `/proc/<pid>/environ` of other processes are not readable, because all capabilities are
dropped. Moni cannot write anything: the mounts are `ro`, the container is `read_only`, has `cap_drop: ALL` and
`no-new-privileges`, and the socket proxy allows no write methods.

**Consequence for operation:** Do not store secrets on the host world-readable, in command lines or in container
environment variables if Moni should not see them. Docker secrets or files with mode 600 are suitable for container
secrets.

**Alternative to `/` that was considered:** Individual mount points instead of `/` work technically but have
consequences. `statvfs` needs a path on every file system, including the root file system. Without `/` every file
system would need its own mount (for the root file system, for example, an empty directory on it) and a mapping to the
mount points from `/proc/1/mounts`. Automatic detection of new disks would be lost, and the Compose file would have to
be adapted per host. Similarly `/proc` could be restricted to the files that are read (`stat`, `meminfo`, `loadavg`,
`uptime`, `1/net/dev`, `1/mounts`), which would hide the process list. Neither is implemented at the moment; whoever
needs it can restrict it with a `compose.override.yaml` and then loses the affected metrics.

## Known CodeQL findings left on purpose

CodeQL reports two places as possible server-side request forgery (SSRF). Both stay on purpose, because the address is
part of the function and only an admin sets it:

- `backend/moni/auth/oidc.py`: the manager fetches the OIDC discovery of an **issuer entered by the admin**. Without
  this fetch there would be no OIDC sign-in. The call is still protected: only `https://`, no redirects, no proxy
  variables from the environment, time and size limit, no error texts with response content.
- `backend/moni/manager/poller.py`: the manager polls the **agent URL configured by the admin**. That is the purpose of
  the manager. Here too: no redirects, no proxy from the environment, time limit; with mTLS it checks the certificate
  against its own CA.

An admin can thereby make the manager query addresses in its network. In Moni this counts as an admin right; grant it
sparingly. Reports about these two places are welcome if you show a way without admin rights.
