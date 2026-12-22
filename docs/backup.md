# Backup and restore

Only the **manager** needs to be backed up. It holds all data. The agent is replaceable: if its volume is lost, pair
it again ([Pairing](pairing.md#pairing-again-pair-reset)); only its API tokens (`tokens.json`) are gone then. What you
wrote yourself on an agent host is not in any volume; see [Agent hosts](#agent-hosts).

## What belongs to it

| What | Where | Note |
|---|---|---|
| Database (users, servers, history, alerts, rules, channels, service checks, maintenance windows, status page, audit) | `/data/moni.db` in the volume `moni-manager-data` | SQLite in WAL mode |
| CA and certificates | `/data/tls/` in the same volume | The CA key is stored encrypted (`ca.key.enc`) |
| **Master key** `MONI_SECRET_KEY` | `.env` on the host | back it up **separately** from the data |

**Back up the master key in a different place than the data** (password manager, encrypted vault). Whoever has both
can read all secrets. Whoever loses the key loses 2FA, alert channels, OIDC access, token pairings and the CA: the
backup cannot be restored in a useful way without it.

The [configuration file](operations.md#configuration-as-a-file) (rules, checks, maintenance windows, channels and
server grouping as JSON) is handy for version control and for moving settings to another manager, but it is **not** a
backup: it has no history, users, tokens, certificates or channel secrets.

## Agent hosts

The agent's volume holds only its certificates and API tokens, which pairing again replaces. Keep a copy of what you
set up on the host yourself:

- `.env` next to `compose.agent.yaml` (or `/opt/moni-agent/.env` after an install from the manager), with
  `MONI_PUSH_TOKEN` for an [agent that connects to the manager](installation.md#agent-connects-to-the-manager) and the
  watched services and processes.
- Your [check scripts](checks.md#script-checks) in the checks folder (`./checks`, `MONI_CHECKS_HOST_DIR`).
- On Windows `C:\ProgramData\Moni\agent\agent.env` and the scripts in `C:\ProgramData\Moni\checks`
  ([Windows agent](windows.md#settings)).

A lost push token is no problem: **Renew token** in the server's menu **…** in the manager issues a new one.

## Automatic backup before migrations

Before a new moni version changes the database schema, the manager creates a copy next to the database:
`/data/moni.db.bak-v<schema version>-<timestamp>`. It is only created when migrations are pending, not on every start.
These files are **not** a replacement for a backup: they live in the same volume and are not cleaned up. Delete old
copies once the upgrade has succeeded.

## Backup command

While the manager runs, one command writes a complete backup as a single archive:

```
docker compose -f compose.manager.yaml exec moni-manager python -m moni.cli backup
```

It prints only the path of the new archive, by default `/data/backups/moni-backup-<UTC timestamp>.tgz`. The archive
holds the whole data directory, like the [whole-volume archive](#whole-volume-with-the-manager-stopped), and is
restored the same way ([Restoring](#restoring)):

- the database as a consistent copy (SQLite copies safely while the manager writes), without `moni.db-wal`,
  `moni.db-shm` and the [copies from before migrations](#automatic-backup-before-migrations);
- everything else in `/data`, such as `tls/` and `tokens.json`, but not the backup folder itself.

`/data/backups` lives in the same volume as the data: copy the archives off the host. `--dir <folder>` writes
elsewhere, for example to a host folder mounted into the container, from where your backup tool picks them up. moni
deletes no old archives; that is up to the tool that collects them. The archive has mode 0600 and holds the HTTPS key
in plain text; the master key is not in it (see [What belongs to it](#what-belongs-to-it)).

## Manual backup

### Database while running

SQLite copies consistently, even while the manager writes:

```
docker compose -f compose.manager.yaml exec moni-manager python -c \
  "import sqlite3; s = sqlite3.connect('/data/moni.db'); d = sqlite3.connect('/data/manual.db'); s.backup(d); d.close()"
docker compose -f compose.manager.yaml cp moni-manager:/data/manual.db ./moni-$(date +%F).db
docker compose -f compose.manager.yaml exec moni-manager rm /data/manual.db
```

This backs up only the database. For a complete backup you also need `/data/tls/` (otherwise the CA is missing and
all agents must be paired again). Copying the whole volume is simpler:

### Whole volume with the manager stopped

`<VERSION>` in the commands on this page is the manager version you run (the image default in `compose.manager.yaml`
or `MONI_MANAGER_IMAGE` in `.env`).

```
./scripts/stop.sh manager
docker volume ls | grep moni-manager-data       # volume name: moni-manager_moni-manager-data
docker run --rm --user root -v moni-manager_moni-manager-data:/data:ro -v "$PWD":/backup \
  --entrypoint sh ghcr.io/anonym-rgath/moni-manager:<VERSION> \
  -c 'umask 077 && tar czf /backup/moni-data-$(date +%F).tgz -C /data .'
./scripts/start.sh manager
```

The `umask 077` is set in the container, because the container process creates the file; a `umask` in your shell has
no effect there. The archive then has mode 0600. On Linux it belongs to root; read or move it with `sudo`, or take it
over with `sudo chown "$USER" moni-data-*.tgz`. Check it with `ls -l moni-data-*.tgz`.

The archive contains encrypted secrets, but also the HTTPS key in plain text (`/data/tls/https.key`). Hence mode 0600:
keep it like a secret.

## Restoring

1. Stop the manager: `./scripts/stop.sh manager`.
2. **Back up the current state** before you overwrite anything (restoring deletes the volume content; a wrong archive
   or date could not be undone otherwise):

   ```
   docker run --rm --user root -v moni-manager_moni-manager-data:/data:ro -v "$PWD":/backup \
     --entrypoint sh ghcr.io/anonym-rgath/moni-manager:<VERSION> \
     -c 'umask 077 && tar czf /backup/moni-before-restore-$(date +%F-%H%M).tgz -C /data .'
   ```

3. Set `MONI_SECRET_KEY` in `.env` to the key that belongs to the backup.
4. Restore the volume content. From the archive (`moni-data-<DATE>.tgz`, or `moni-backup-<TIMESTAMP>.tgz` from the
   [backup command](#backup-command)):

   ```
   docker run --rm --user root -v moni-manager_moni-manager-data:/data -v "$PWD":/backup \
     --entrypoint sh ghcr.io/anonym-rgath/moni-manager:<VERSION> \
     -c "rm -rf /data/* /data/.[!.]* && tar xzf /backup/moni-data-<DATE>.tgz -C /data && chown -R app:app /data"
   ```

   With only a database file, copy it in as `/data/moni.db` and remove `moni.db-wal` and `moni.db-shm` first, if
   present. `/data/tls/` must come from the same state.
5. `./scripts/start.sh manager`, then `./scripts/smoke.sh manager`. Migrations run at startup if the backup comes from
   an older moni version.

The manager rejects a database that is newer than the moni version ("Database version … is newer than this moni
version"): then start the matching or a newer version.
