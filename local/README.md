# Local test setup (Docker Desktop)

Manager and agent run on one machine with Docker Desktop, using the published images. This lets you try the whole
process: initial setup, pairing over mTLS, data, alerts. **For testing only**; for production use the
[installation guide](../docs/installation.md) and the Compose files in the main folder.

## What runs

| Container | Task | Reachable |
|---|---|---|
| `moni-manager-moni-manager-1` | Central part: web interface, API, history (SQLite), alerts, own CA | <https://localhost:8443> |
| `moni-manager-docker-socket-proxy-1` | reads the containers of its own host for the manager, read-only | internal only |
| `moni-agent-moni-agent-1` | Agent: measures the host, API with TLS | in the network `moni-local` as `https://moni-agent:9810` |
| `moni-agent-docker-socket-proxy-1` | the same for the agent | internal only |

On Docker Desktop both measure Docker's Linux VM, not the Mac itself. That is why temperatures, for example, are
missing there; moni shows a notice instead of made-up values.

The differences from a real installation are in the two override files in this folder: the host file system is
mounted without `rslave` (Docker Desktop does not support it), and both stacks are also attached to the network
`moni-local` so the manager reaches the agent by name. On real servers manager and agent run on different machines,
and the manager reaches the agent through its address.

## One-time preparation

Run all commands in the main folder of the repository.

```
docker network create moni-local
```

`local/.env` (not in Git) contains a master key just for this setup and `DOCKER_GID=0` (Docker Desktop). Create it if
it is missing:

```
umask 077
printf 'MONI_SECRET_KEY=%s\nDOCKER_GID=0\n' "$(docker run --rm ghcr.io/anonym-rgath/moni-manager:<VERSION> python -m moni.cli secret generate | tail -n1)" > local/.env
```

To keep the commands short, two helper functions for the current shell:

```
manager() { docker compose --env-file local/.env -f compose.manager.yaml -f local/compose.manager.local.yaml "$@"; }
agent()   { docker compose --env-file local/.env -f compose.agent.yaml -f local/compose.agent.local.yaml "$@"; }
```

If you used this setup before 3.0, the network was called `moni-lokal`: create `moni-local` once as above.

## Start and stop

```
manager up -d
agent up -d
```

Status: `manager ps`, `agent ps`. Logs: `manager logs -f moni-manager`. Stop without data loss: `manager stop`,
`agent stop`. Delete everything (data, pairing, users): `manager down -v` and `agent down -v`.

## 1. Initial setup

On the first start the manager writes a one-time setup token to the log:

```
manager logs moni-manager | grep -o 'setup token [A-Za-z0-9_-]*' | tail -n1
```

A plain `grep -i setup` would also match every browser request to `/api/v1/setup` in the access log. The token is a
one-time secret: do not pass it on; it is valid until the first admin has been created.

Open <https://localhost:8443>. The browser warns because the certificate comes from moni's own CA; confirm for the
test. Enter the setup token, email, name and password, then set up 2FA with an authenticator app and keep the recovery
codes safe, or choose **Skip for now**.

## 2. Pair the agent

The unpaired agent writes its pairing code to the log:

```
agent logs moni-agent | grep -o 'moni-pair-v1:[A-Za-z0-9_:-]*' | tail -n1
```

In the interface go to **Administration, Servers, Pair server**: choose any name, URL `https://moni-agent:9810`,
paste the code `moni-pair-v1:…`. What happens: the manager checks the fingerprint in the code against the agent's
temporary certificate, the agent creates a private key (which never leaves the agent) and a certificate signing
request, and the manager's CA signs it. From then on the manager talks to the agent only over mTLS. More in
[Pairing](../docs/pairing.md).

After about 15 seconds the first values appear in the overview.

## 3. Try an alert

The default rule "Server unreachable" applies to all servers. Stop the agent:

```
agent stop moni-agent
```

After a few polls the alert shows up under **Alerts → Open**. Start it again with `agent start moni-agent`: the alert
is resolved, and the agent keeps delivering data without a new pairing. Create a webhook or email channel under
**Alerts → Channels**; check it with "Send test message".

## 4. API and metrics

Create a token with scope `read` under **Administration → API tokens**, then for example:

```
curl -sk -H "Authorization: Bearer <TOKEN>" https://localhost:8443/api/v1/servers
curl -sk -H "Authorization: Bearer <TOKEN>" https://localhost:8443/api/v1/metrics
```

The interactive API documentation is at <https://localhost:8443/api/v1/docs>.

## Cleaning up

```
manager down -v
agent down -v
docker network rm moni-local
rm local/.env
```
