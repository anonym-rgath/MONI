# Notes for Claude

Read [CONTRIBUTING.md](CONTRIBUTING.md) first: style, glossary, commits, tests and security rules apply to you too.

## Architecture

One Python package, `backend/moni`, runs in two roles, chosen by `MONI_ROLE` (`agent` is the default, or `manager`).
`moni/app.py` (`create_app`) wires both: routers, threads and state. Read it first.

| Path | What it is |
|---|---|
| `backend/moni/collect/`, `collector.py` | Read-only measurement of the own host and Docker. Runs in both roles: the manager measures its own host. |
| `backend/moni/agent/` | Agent: API, `/metrics`, TLS and pairing, enrollment, push to the manager, Windows self-update. The manager reuses parts of it (log reading, Prometheus format). |
| `backend/moni/manager/` | Manager only: API, polling, SQLite, alerts, service checks, pairing, reports, status page |
| `backend/moni/auth/` | `deps.py` authenticates the routes of both roles; users, sessions, 2FA and OIDC are manager only |
| `backend/moni/winagent.py`, `windows/` | Native Windows agent: service entry point, build, install and update scripts |
| `frontend/` | React interface of the manager. Requests in `src/api/`, texts in `src/strings/`, shared components in `src/ui/`, one folder per area in `src/pages/` |
| `Dockerfile` | Targets `agent` (Python only) and `manager` (nginx in front of the backend, under supervisord) |
| `compose.agent.yaml`, `compose.manager.yaml` | Production setup, each with its Docker socket proxy. `local/` holds the overrides for a test setup with Docker Desktop. |

How a measurement travels through the manager:

1. `poller.py` fetches new points from the agents every cycle. Agents can also push: `ingest.py` only puts their
   points into an in-memory inbox, which the poller empties. So agent measurements have a single writer.
2. `tsdb.py` stores them in SQLite, thins them out and applies the retention.
3. `alerting.py` evaluates the rules in the same cycle and writes to `alert_outbox`, without any network access.
4. `notifier.py` delivers the outbox in its own thread, never with an open database transaction.

Service checks run in their own thread (`checks.py`, probes in `probes.py`).

Things to keep in mind:

- Schema changes are a new numbered file in `backend/moni/manager/migrations/`. Never change a released file: a
  database that has already applied it does not run it again.
- `frontend/src/api/types.ts` is written by hand. Change it together with the manager's responses.

## Documentation is part of every change

Every change updates the documentation **in the same pull request**. Before you open or finish a PR, check:

1. `CHANGELOG.md`: entry under `## [Unreleased]` (create the section on top if it is missing). Release PRs rename it
   to the version and add the Dependabot updates since the last release.
2. `docs/api.md` and the regenerated `docs/api/*.json` for routes, parameters, response fields, error codes, metrics.
3. `docs/installation.md` (variables), `docs/operations.md` (scripts, logs, audit events, CLI), `docs/alerts.md`,
   `docs/proxy.md`, `docs/upgrade.md`, `docs/backup.md`, `README.md`, whichever the change touches.
4. `python3 scripts/ci/check_docs.py` passes.
5. The PR description fills in the "Documentation" section of the template, or says why nothing is affected.

A PR without matching documentation is not finished. Also fix documentation you find out of date along the way, or
name it in the PR.

## Language

Code, interface, API texts and documentation are English. Plans and specs in `docs/superpowers/` are written in German.
