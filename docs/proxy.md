# Running behind a reverse proxy

By default moni speaks TLS itself and needs no proxy. A proxy (Traefik, Caddy, nginx, Cloudflare Tunnel) is optional,
for example for a real domain with a certificate from Let's Encrypt or when no port should be opened on the agent
host.

## `MONI_TLS=off` and `MONI_TRUSTED_PROXIES`

With `MONI_TLS=off` the role serves HTTP, and the proxy in front terminates TLS:

```
MONI_TLS=off
MONI_TRUSTED_PROXIES=203.0.113.10,198.51.100.0/24
```

`MONI_TRUSTED_PROXIES` are the addresses (IPs or CIDRs, comma-separated) from which moni evaluates
`X-Forwarded-For`. They make the lockout after failed attempts and the rate limit apply per real client. Only enter
proxies you control. Which address the proxy has from moni's point of view is shown in the access log
(`./scripts/logs.sh manager`).

**Required in proxy mode:** without `MONI_TRUSTED_PROXIES` moni only sees the proxy's address, and all visitors then
share one IP. An attacker can lock the sign-in for everyone, you included, with a few wrong sign-ins. moni therefore
warns at startup if `MONI_TLS=off` is set without `MONI_TRUSTED_PROXIES`.

**Warning:** with `MONI_TLS=on`, `MONI_TRUSTED_PROXIES` is ignored; moni writes a warning to the log. If you put a proxy
in front, you must set `MONI_TLS=off`.

Consequences of `MONI_TLS=off`:

- **Manager:** nginx in the container listens on HTTP. Compose publishes it on host port **8080**
  (`${MONI_MANAGER_BIND:-127.0.0.1}:8080`). The proxy forwards there. The manager keeps running with
  `MONI_MANAGER_BIND=127.0.0.1` if the proxy runs on the same host; otherwise bind it to the address the proxy reaches
  and block the port in the firewall for everyone else. The session cookie is always `Secure`, so signing in in the
  browser needs HTTPS at the proxy.
- **Agent:** listens on port 9810 over HTTP (`${MONI_AGENT_BIND:-127.0.0.1}:9810`). There is no mTLS and no pairing;
  the manager uses [token mode](pairing.md#token-mode-agent-without-mtls). The agent's routes for pairing and tokens
  are missing (see [API](api.md)); create tokens with the CLI.
- Without mTLS the connection is less protected than by default; the interface shows the kind of pairing per server.

**Compression and caching:** the manager's nginx already compresses `/assets/` and the measurement routes `history`,
`availability` and `forecast`, and it caches the hashed files under `/assets/` for a year while `index.html` is always
revalidated. Do not switch on compression for the rest of `/api` in the proxy: those responses carry sessions, CSRF
tokens or secrets next to echoed input and stay uncompressed on purpose (BREACH, see [API](api.md#history)).

## Fixed certificate paths in the manager (TLS on)

With `MONI_TLS=on` nginx in the manager image terminates TLS itself. It uses `/data/tls/https.crt` and
`/data/tls/https.key` (from the manager CA, names from `MONI_MANAGER_HOSTNAMES`). The paths are fixed; an own
certificate (e.g. from Let's Encrypt) is not mounted. If you want one, terminate TLS in the proxy and set
`MONI_TLS=off`.

## Example: Traefik (manager)

Here Traefik runs outside the Compose stack and reaches the manager over HTTP on port 8080. Dynamic configuration
(file provider), `<MANAGER-ADDRESS>` is the address `MONI_MANAGER_BIND` points to:

```yaml
http:
  routers:
    moni:
      rule: Host(`moni.example.org`)
      entryPoints: [websecure]
      tls:
        certResolver: letsencrypt
      service: moni
  services:
    moni:
      loadBalancer:
        servers:
          - url: http://<MANAGER-ADDRESS>:8080
```

and in the manager's `.env` `MONI_TLS=off`, `MONI_TRUSTED_PROXIES=<address of Traefik>`. Traefik sets
`X-Forwarded-For` and `X-Forwarded-Proto` on its own.

## Agents that send to the manager

[Agents that connect to the manager](installation.md#agent-connects-to-the-manager) post to `/api/v1/ingest` on the
manager's address, with request bodies up to 1 MiB. A proxy in front of the manager must pass this path and allow
that size (Traefik does by default; nginx needs `client_max_body_size 1m` or more). With the manager behind a proxy,
the agent only needs an outgoing connection, so no tunnel is needed for the agent.

## Public status page

The [public status page](operations.md#public-status-page) needs `/public/status`, `/assets/` and
`/api/v1/status/public` without sign-in. To publish only the status page and keep the rest of the manager in the
local network, let the public proxy pass just these paths.

## Example: Cloudflare Tunnel (agent without an open port)

The agent does not need to open a port to the internet: the tunnel (`cloudflared`) builds the connection outward.
The agent stays on `127.0.0.1:9810` (default of `MONI_AGENT_BIND`) and runs with

```
MONI_TLS=off
MONI_TRUSTED_PROXIES=127.0.0.1
```

**Important:** the agent does not see `cloudflared` as `127.0.0.1`. With a published port (`127.0.0.1:9810:9810`) the
connection arrives in the container through the gateway of the Docker network (e.g. `172.18.0.1`). Enter this address
in `MONI_TRUSTED_PROXIES`, otherwise `X-Forwarded-For` and `X-Forwarded-Proto` are ignored. Find the address like
this:

```
docker network inspect moni-agent_default -f '{{(index .IPAM.Config 0).Gateway}}'
```

Replace `127.0.0.1` above with this value (with default Compose networks usually `172.x.0.1`).

`cloudflared` on the same host points to the agent with an ingress entry:

```yaml
ingress:
  - hostname: moni-agent.example.org
    service: http://127.0.0.1:9810
  - service: http_status:404
```

The proxy address the agent sees depends on how `cloudflared` runs (on the host, in a container). Check it in the log
and adjust `MONI_TRUSTED_PROXIES`. Also protect the host name with Cloudflare Access (service token). The manager
sends its credentials as additional headers, see [token mode](pairing.md#token-mode-agent-without-mtls). That way two
hurdles are active: Access plus the moni token.

The manager polls with the User-Agent `moni/<version>`, which Cloudflare's Browser Integrity Check lets through (a
generic `Python-urllib` was blocked with error 1010). If a rule of yours still blocks it, set your own `User-Agent` as
an additional header; it takes precedence.

## OIDC needs a real domain

OIDC sign-in (Google, Microsoft, Keycloak, Authentik and others) redirects the browser back to a fixed address of the
manager. For that the manager needs a real domain with a valid HTTPS certificate, so a proxy as above. The public
address must start with `https://` and have no path. Enter it under **Administration, Users & access,
Single sign-on, Public URL of the manager**; the redirect URI of every provider is derived from it. An admin creates users with their email
address beforehand; accounts are not created automatically.

When creating an OIDC account the admin chooses the **SSO provider**. Only through this provider can the account sign
in for the first time, and it is then bound to that identity. Another configured provider that confirms the same email
address does not get in (in the audit log `oidc.failure` with `wrong_provider`). Accounts created before moni 2.1 that
have never signed in have no fixed provider: with several providers, create them again.

**Two-factor authentication:** OIDC accounts sign in without moni TOTP. The provider requires the second factor, not
moni. Enforce MFA at the provider (e.g. with a policy in Microsoft Entra, Google Workspace or Keycloak), otherwise only
its password protects access.
