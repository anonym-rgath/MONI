# Notes for Claude

Read [CONTRIBUTING.md](CONTRIBUTING.md) first: style, glossary, commits, tests and security rules apply to you too.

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
