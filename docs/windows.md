# Windows agent

The agent also runs natively on Windows, as the Windows service **MoniAgent**. It speaks the same API as the agent in
the container, pairs over mTLS in the same way and shows up in the manager like any other server. The manager itself
stays a Linux container.

Supported: Windows Server 2016 and newer, Windows 10 and 11, each 64-bit (x64). The release contains no Docker image
for Windows; Docker Desktop or WSL would only measure their Linux VM, not Windows.

## What is measured

| Area | On Windows |
|---|---|
| CPU, memory, page file, uptime, processes | yes |
| Drives | local drives with a file system (`C:\`, `D:\`, …); CD/DVD drives and drives without a medium are left out. No inode share (NTFS has no fixed limit) |
| Disk load | bytes read and written and busy share per physical disk (`PhysicalDrive0`, …) |
| Services and processes | the [watched](installation.md#watching-services-and-processes) Windows services (service name, e.g. `W3SVC`) and process names (with or without `.exe`, case ignored) |
| Network | adapters that are up or have traffic; the loopback is left out |
| TCP connections by state | yes (states only, never addresses) |
| Load average | no, Windows has none |
| Temperature | no, Windows offers no generally readable sensors |
| Docker containers | no, Docker is switched off (`DOCKER_API_BASE=off`) |
| Restart required | yes, from the restart flags of Windows Update in the registry; pending updates are not counted ([details](installation.md#package-updates-and-restart-required)) |
| Operating system | name and version, e.g. `Windows Server 2022 Standard (21H2)`, under the uptime in the server detail |

What Windows does not have is not reported as a warning. Rules on load or temperature simply have no values for this
server; the default rule **Docker API unreachable** does not fire, because the agent sends no Docker part.

## Installation

You need administrator rights. Download `moni-agent-windows-amd64-<VERSION>.zip` and
`moni-agent-windows-amd64-<VERSION>.zip.sha256` from the [releases](https://github.com/anonym-rgath/MONI/releases)
and check the checksum in PowerShell:

```powershell
(Get-FileHash .\moni-agent-windows-amd64-<VERSION>.zip -Algorithm SHA256).Hash.ToLower()
Get-Content .\moni-agent-windows-amd64-<VERSION>.zip.sha256
```

Both values must match. Then unpack and install, in an administrator PowerShell:

```powershell
Expand-Archive .\moni-agent-windows-amd64-<VERSION>.zip -DestinationPath .\moni-agent
cd .\moni-agent
powershell -ExecutionPolicy Bypass -File .\install.ps1 -AllowFrom 192.0.2.10 -PublicUrl https://winsrv1.example.org:9810
```

| Parameter | Default | Meaning |
|---|---|---|
| `-AllowFrom` | `LocalSubnet` | Who may reach the port through the Windows firewall: the manager's IP address or network, comma-separated. Enter the manager's address if you can |
| `-PublicUrl` | empty | Address under which the manager reaches this agent; it ends up in the pairing code (`MONI_PUBLIC_URL`) |
| `-Port` | `9810` | Port of the agent API (`MONI_PORT`). An update without `-Port` keeps the port from `agent.env` |
| `-EnvFile` | empty | File with further `KEY=VALUE` lines for `agent.env`, for values that must not be on the command line |
| `-Uninstall` | – | Removes service, firewall rule and program, see [below](#removing) |

The script:

- copies the program to `C:\Program Files\Moni Agent`,
- creates the service **MoniAgent** (automatic start, restart after a crash) with its own virtual account
  `NT SERVICE\MoniAgent`: no password, no administrator rights,
- creates the data directory `C:\ProgramData\Moni\agent` that only SYSTEM, administrators and the service account may
  read (certificates, key, tokens, `agent.env`, logs),
- allows the port in the Windows firewall only for `moni-agent.exe` and only from `-AllowFrom`,
- starts the service and waits until the port answers.

Without `-AllowFrom` everyone in the local subnet may reach the port. The API still only answers with a client
certificate from the manager or a token, but keep the circle small anyway.

## Pairing

Easiest: create the install script in the manager under **Servers, Install agent** (Windows). It downloads this
package, runs `install.ps1` and the agent registers itself, see
[Pairing](pairing.md#installing-an-agent-from-the-manager). For an agent installed by hand:

Get the pairing code in an administrator PowerShell and paste it in the manager under **Servers, Pair server**, as
described in [Pairing](pairing.md):

```powershell
& "C:\Program Files\Moni Agent\moni-agent.exe" pair code
```

`moni-agent.exe` takes the same commands as `python -m moni.cli` in the agent container, for example
`pair reset`, `token create --name prometheus`, `token list`. After `pair reset` restart the service with
`Restart-Service MoniAgent`.

## Settings

The service reads `C:\ProgramData\Moni\agent\agent.env` on every start: one `KEY=VALUE` per line, `#` starts a
comment. The variables are those of the agent in [Installation](installation.md#variables), for example:

```
MONI_PORT=9810
MONI_PUBLIC_URL=https://winsrv1.example.org:9810
MONI_COLLECT_INTERVAL=15
```

To let the agent send to the manager instead of opening a port, add `MONI_PUSH_URL`, `MONI_PUSH_TOKEN` and, if
needed, `MONI_PUSH_CA` ([Agent connects to the manager](installation.md#agent-connects-to-the-manager)).

After a change: `Restart-Service MoniAgent`. If you change the port by hand, adjust the firewall rule **Moni Agent**
as well, or simply run `install.ps1` again with `-Port`.

| Variable | Default on Windows | Meaning |
|---|---|---|
| `MONI_DATA_DIR` | `C:\ProgramData\Moni\agent` | Data directory; `agent.env` is read from the default directory |
| `MONI_LOG_FILE` | `<MONI_DATA_DIR>\logs\agent.log` | Log file, rotated at 10 MB, three old files are kept |
| `DOCKER_API_BASE` | `off` | Docker is not measured on Windows |

## Logs

JSON lines as in the container, in `C:\ProgramData\Moni\agent\logs\agent.log`:

```powershell
Get-Content C:\ProgramData\Moni\agent\logs\agent.log -Tail 50 -Wait
```

If the service does not start at all, the Windows event log (Application) usually says why. For a
test in the foreground, stop the service and run `moni-agent.exe run` in an administrator PowerShell.

## Update

Unpack the new zip and run `install.ps1` again. It stops the service, replaces the program and starts it again.
`agent.env`, the pairing, the tokens, the port and the firewall addresses are kept (give `-AllowFrom` to change them).

### Check scripts

The installer creates `C:\ProgramData\Moni\checks` (only administrators and SYSTEM may change it). `.ps1`, `.bat`,
`.cmd` and `.exe` files there run as [script checks](checks.md#script-checks) under the agent's service account.
Uninstalling keeps the folder.

### Logs

With `MONI_LOGS=1` in `agent.env` admins can read the last lines of Docker containers on the host, if Docker runs.
Windows services have no journal; their logs answer "Not available on this host"
([Logs for troubleshooting](installation.md#logs-for-troubleshooting)).

### Automatic update

With `MONI_AUTO_UPDATE=1` in `agent.env` (then `Restart-Service MoniAgent`), the agent follows the manager: when the
manager runs a newer version, the agent installs that release by itself, usually within 15 minutes. How it works:

1. The agent learns the manager's version only from authenticated traffic: a poll that passed its token or
   certificate check, or the manager's answer when the [agent sends to the manager](installation.md#agent-connects-to-the-manager).
   If it is newer, the agent writes the wish to `update\request.json` in its data directory. The agent itself cannot
   change the program: its account has no such rights.
2. The scheduled task **Moni Agent Update** (set up by `install.ps1`, runs as SYSTEM every 15 minutes, does nothing
   without `MONI_AUTO_UPDATE=1` and a wish) takes only the version number from the wish. It downloads
   `moni-agent-windows-amd64-<VERSION>.zip` and its `.sha256` file from the project's GitHub release, checks the hash
   and the version inside the zip, and runs that release's `install.ps1`.
3. It never installs a version older than or equal to the installed one (file `VERSION` in the program directory),
   so a wish cannot roll the agent back. Installations made before this feature have no `VERSION` file: update them
   once by hand.

The result (`ok` or the reason it failed) is in `%ProgramData%\Moni\update-status\result.json` and `update.log`
next to it, readable by the agent; the manager shows a failed update in the server detail. After a failure the agent
asks again after six hours or when the manager's version changes. The host needs HTTPS access to `github.com` and
`objects.githubusercontent.com`. Linux agents run in a container and are updated with the command the manager shows
([Updating agents](upgrade.md#updating-agents)).

## Removing

```powershell
powershell -ExecutionPolicy Bypass -File .\install.ps1 -Uninstall
```

Service, firewall rule and program are gone afterwards. The data directory `C:\ProgramData\Moni\agent` stays, so a
later installation is still paired. Delete it by hand if you no longer need it, and remove the server in the manager.

## Notes

- The program is not code-signed. On download, Windows SmartScreen may warn; the checksum from the release shows that
  the file is the one CI built.
- Laptops and other clients that sleep or change networks are possible, but the manager reports them as unreachable
  while it cannot reach them: the manager polls the agents, the agent never calls the manager.
- Building yourself: `windows\build.ps1` on Windows with Python 3.14 (x64) creates the same zip in `dist\`.
