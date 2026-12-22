# Pairing agent and manager

The manager polls the agents (pull). The agent knows no credentials for the manager and opens no connection to it,
with one exception: right after an [installation from the manager](#installing-an-agent-from-the-manager) it registers
itself once. The other way round, an agent can also [connect to the manager](installation.md#agent-connects-to-the-manager)
and send its measurements itself (push token instead of pairing); this page is about the polled agents. The connection is secured with mTLS: the manager runs its own small CA, and for manager access the agent
accepts only client certificates from this CA. You need a running [agent](installation.md#installing-the-agent) with
`MONI_TLS=on` (default) that the manager can reach on the network (`MONI_AGENT_BIND=0.0.0.0`, port 9810 open in the
firewall only for the manager).

There are two ways to connect a new server: let the manager create an install script that sets up the agent and
registers it ([below](#installing-an-agent-from-the-manager)), or install the agent yourself and paste its pairing code
in the manager ([Process](#process)). Both end in the same mTLS pairing.

## Installing an agent from the manager

Under **Servers, Install agent** enter the server's name, its operating system, the **agent URL** under which the
manager reaches the new server (`https://web-1.example.org:9810`) and the **manager address** under which the server
reaches the manager (prefilled with the address in your browser). The manager creates an install script and your
browser downloads it:

| System | File | Run on the new server |
|---|---|---|
| Linux with Docker Engine and the Compose plugin | `install-moni-agent.sh` | `sudo sh install-moni-agent.sh` |
| Windows (service, x64) | `install-moni-agent.ps1` | PowerShell as Administrator: `powershell -ExecutionPolicy Bypass -File .\install-moni-agent.ps1` |

- **Linux:** the script writes `compose.yaml` and `.env` (mode 0600) to `/opt/moni-agent` and starts the agent with the
  manager's version (`ghcr.io/anonym-rgath/moni-agent:<VERSION>`) on `0.0.0.0` and the port of the agent URL. It
  refuses to overwrite an existing `/opt/moni-agent/compose.yaml`.
- **Windows:** the script downloads `moni-agent-windows-amd64-<VERSION>.zip` of the manager's version from the GitHub
  release, checks it against the published SHA-256, and runs the `install.ps1` it contains (service `MoniAgent`,
  firewall rule "Moni Agent", default for the local subnet; `-AllowFrom <IP or CIDR of the manager>` narrows it). The
  token reaches the agent as a file, never as an argument.

The script contains a **one-time enrollment token** (valid for 24 hours, used up by the first successful
registration), the manager address and the manager's CA certificate. Treat it like a password and delete it after
use. Only the token's SHA-256 is stored in the manager, so the script cannot be downloaded again later; create a new
one instead.

After its start the agent calls `POST /api/v1/agent-enrollments/claim` on the manager with the token and its pairing
code (without URL) and checks the manager's certificate against the system CAs and the CA from the script. The manager
then pairs the agent exactly as with a pasted code, at the agent URL entered by the admin, never at an address the
agent names. The server then appears in the list; until then it is shown under **Waiting for agents**, where
**Cancel** invalidates the script. If the manager cannot reach the agent yet, the agent tries again with growing
pauses (up to 10 minutes) as long as the token is valid. A used-up, expired or canceled token stops the attempts with
an error in the agent log; then pair by hand with the pairing code.

Requirements: the manager address must use a name or IP from the manager's HTTPS certificate
(`MONI_MANAGER_HOSTNAMES`) or a certificate the server trusts anyway (proxy with a public certificate), and the
manager must reach the agent URL. Once the agent is paired, the `MONI_ENROLL_*` variables are ignored.

**Updates:** Linux: set `MONI_AGENT_IMAGE` in `/opt/moni-agent/.env` to the new version and run
`docker compose --project-directory /opt/moni-agent pull && docker compose --project-directory /opt/moni-agent up -d`.
Windows: run `install.ps1` from the newer release zip again; the configuration stays.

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
manager. Remove the server's old entry in the manager first (menu **…**, **Remove**), otherwise the name is taken. This deletes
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
system certificate store: it is meant only for moni, and whoever trusts it system-wide trusts it for every domain.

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
