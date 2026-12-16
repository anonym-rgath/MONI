# Pairing agent and manager

The manager polls the agents (pull). The agent never opens a connection itself and knows no credentials for the
manager. The connection is secured with mTLS: the manager runs its own small CA, and for manager access the agent
accepts only client certificates from this CA. You need a running [agent](installation.md#installing-the-agent) with
`MONI_TLS=on` (default) that the manager can reach on the network (`MONI_AGENT_BIND=0.0.0.0`, port 9810 open in the
firewall only for the manager).

## Process

1. On its first start the agent creates a key pair, a temporary self-signed certificate and a one-time pairing
   token.
2. Get the **pairing code** on the agent while it is unpaired:

   ```
   docker compose -f compose.agent.yaml exec moni-agent python -m moni.cli pair code
   ```

   On the [Windows agent](windows.md#pairing): `& "C:\Program Files\Moni Agent\moni-agent.exe" pair code` in an
   administrator PowerShell.

   The code has the form `moni-pair-v1:<fingerprint>:<token>` and, if `MONI_PUBLIC_URL` is set, `:<URL>` at the end.
   It contains a secret: pass it on only through a secure channel and do not share it in tickets or logs. If the
   agent is already paired, the command says so and prints no code.
3. In the manager, paste the code under **Servers, Pair server** ("With pairing code"). If the URL is
   not in the code, enter it (`https://agent.example.org:9810`). Alternatively use the CLI in the manager container
   (code through stdin, never as an argument):

   ```
   docker compose -f compose.manager.yaml exec -T moni-manager \
     python -m moni.cli server add --name web1 --url https://agent.example.org:9810 --pairing-code-file -
   ```

4. The manager connects and checks the **fingerprint** of the agent certificate against the code. It presents the
   pairing token, the agent creates a new key with a certificate signing request (CSR), the manager signs it with its
   CA and also hands over its CA certificate. The pairing token is then used up.
5. From now on the agent accepts connections for the manager only with a client certificate from this CA.

## Certificates and renewal

The manager renews agent certificates itself as soon as less than 30 days of validity remain (agent certificates are
valid for 90 days); after a failure it tries again after one hour at the earliest. It also renews its own client
certificate. You do not need to do anything as long as the manager reaches the agents regularly.

**If an agent certificate has expired** (e.g. because the manager was off for a long time), the manager can no
longer reach it and cannot renew it either. Then only pairing again helps, see the next section.

## Pairing again (`pair reset`)

Needed for an expired certificate, after rebuilding the manager or when the pairing no longer works. On the agent:

```
docker compose -f compose.agent.yaml exec moni-agent python -m moni.cli pair reset
docker compose -f compose.agent.yaml restart moni-agent
```

`pair reset` discards the agent's certificate and CA and prints a new pairing code. Then paste the code in the
manager. Remove the server's old entry in the manager first (**Remove**), otherwise the name is taken. This deletes
the history and alerts of that server.

## The manager's CA

The CA file is public (not a secret): `GET /api/v1/ca.crt` on the manager. Use it to verify the certificates it
issued, for example when a third-party system queries an agent with a token:

```
curl -k https://manager.example.org:8443/api/v1/ca.crt -o moni-ca.crt
curl --cacert moni-ca.crt -H "Authorization: Bearer <TOKEN>" https://agent.example.org:9810/api/v1/info
```

Fetching with `-k` is *trust on first use*: you trust the first download blindly. Compare the fingerprint with the CA
on the manager host (neither the interface nor the CLI shows it):

```
docker compose -f compose.manager.yaml exec -T moni-manager cat /data/tls/ca.crt | openssl x509 -noout -fingerprint -sha256
openssl x509 -in moni-ca.crt -noout -fingerprint -sha256
```

Both lines must match.

Trust this CA **only specifically with `--cacert`** (or the corresponding parameter of your client), never in the
system certificate store: it is meant only for Moni, and whoever trusts it system-wide trusts it for every domain.

**No CA rotation.** There is no command to replace the CA. If the CA key is compromised or lost (e.g. a volume
without a backup), set up again:

1. Stop the manager, discard the `moni-manager-data` volume or remove the CA files from it. Discarding the whole
   volume loses users, history and alert rules. Back up first ([Backup](backup.md)).
2. Restart the manager (it creates a new CA and new certificates) and set up the admin again.
3. Reset every agent with `pair reset` and pair it again.

## Token mode (agent without mTLS)

If an agent runs behind a reverse proxy or tunnel with `MONI_TLS=off` (see [Proxy](proxy.md)), there is no end-to-end
mTLS. The manager then authenticates with an API token. The interface shows the kind of pairing per server (mTLS or
token). Process:

1. Create a token on the agent (shown only once):

   ```
   docker compose -f compose.agent.yaml exec moni-agent python -m moni.cli token create --name manager
   ```

2. Add it in the manager as a server with a token, token through stdin:

   ```
   docker compose -f compose.manager.yaml exec -T moni-manager \
     python -m moni.cli server add --name web1 --url https://moni-agent.example.org --token-file -
   ```

   Enter headers for an access proxy in front (e.g. `CF-Access-Client-Id` and `CF-Access-Client-Secret` for
   Cloudflare Access) in the interface (**Servers, Pair server**). The values are stored encrypted. The CLI takes
   them only as an argument (`--header NAME=VALUE`, repeatable), and an argument ends up in the shell history and in
   `ps`. Use that only for non-critical values.

Tokens on the agent are always `read`. More about tokens: [API](api.md#tokens-and-scopes).
