# Contributing

Thank you for your interest in moni. Report bugs and wishes as an issue, vulnerabilities confidentially as described
in [SECURITY.md](SECURITY.md). Please discuss larger changes in an issue first.

## Local development

Requirements: [uv](https://docs.astral.sh/uv/), Python 3.14, Node 26, Docker (for image and stack tests).

**Backend** (from the repository root):

```
cd backend
uv run --python 3.14 --with-requirements requirements-dev.txt python -m pytest tests/ -W error::DeprecationWarning
```

**Frontend:**

```
cd frontend
npm ci --ignore-scripts
npm run lint
npm run typecheck
npm test
npm run build
```

`npm run typecheck` and the build use TypeScript 7 (`tsc`, package `@typescript/native`). ESLint and msw need the
TypeScript 6 API that 7.0 does not have, so the `typescript` entry in `package.json` is an alias for
`@typescript/typescript6` (its compiler is `npx tsc6`). Keep both until typescript-eslint supports TypeScript 7, then
drop the alias. Its experimental native backend (`TYPESCRIPT_ESLINT_EXPERIMENTAL_BACKEND`, since 8.73) is no way out
yet: it still needs TypeScript 6.0 next to it and accepts only 7.1 previews, not the 7.1 releases.

The end-to-end tests in the browser (`npm run test:e2e`) run in CI against the real stack. Image build, Trivy and the
test with manager and agent in a Compose setup run there as well.

**Documentation:** `python3 scripts/ci/check_docs.py` checks relative links including headings, that every
`MONI_*` variable is listed in `docs/installation.md` and that every `MONI_*` variable the documentation names exists
in the code.

## Tests

Every change in behavior gets a test, every bug fix one that fails without the fix. The backend runs with
`-W error::DeprecationWarning`: warnings are errors. CI runs the tests too; failures show up there at the latest in
the pull request.

## Documentation goes with the change

A pull request that changes behavior, the API, configuration, operation or the interface updates the documentation
**in the same pull request**, not later:

- `CHANGELOG.md`: an entry under `## [Unreleased]` at the top (Added, Changed, Fixed, Security, Dependencies). The
  release PR renames the section to the version. Dependabot PRs are the exception; the release PR lists them.
- `docs/api.md` for new or changed routes, parameters, response fields, error codes and metrics, and the regenerated
  files in `docs/api/`.
- `docs/installation.md` for new `MONI_*` variables, `docs/operations.md` for scripts, logs, audit events and CLI,
  `docs/alerts.md` for rules and channels, `docs/proxy.md` for proxy, TLS and caching behavior, `docs/upgrade.md`
  for anything an operator must do or know when updating, `README.md` when the overview or quick start changes.
- Image references in the documentation use `<VERSION>`, never a fixed version.

If nothing needs to change, say so in the pull request ("Docs: not affected, because …"). `scripts/ci/check_docs.py`
checks links, variables and image versions; the content is up to the author and the review.

## Style

- The language of the user interface, error messages, comments and documentation is **English**. Use the terms from
  the [glossary](#glossary).
- **All user interface strings live in one place**: `frontend/src/strings/en.ts`, not scattered across components.
  moni is English only; there is no language choice.
- New API errors need a stable `code` and an entry in the code table in [docs/api.md](docs/api.md#error-codes).
- Small, targeted changes; no abstraction in advance. Comments explain the why.
- Examples in documentation and tests use `example.org` and placeholders like `<TOKEN>`, never real host names or
  secrets.

## Page layout

Every page of the interface starts with the same header (`Page` or `PageHeader` in `frontend/src/ui/PageHeader.tsx`):

1. The title, and below it **one sentence** on what one sees or does here (`intro`, at most one line on a desktop).
2. On the right, controls that apply to the whole page and at most **one primary button**. Content behind tabs puts its
   button there with `PageActions`.
3. Tabs, if the page has sections. Breadcrumbs only where there is a level to go back to (server detail).

Below the header:

- A block has a heading only if the page has several blocks, and it does not repeat the title or tab (`single` on
  `Table` for the only one).
- Lists: `Toolbar` above the table (part of `Table`), with filters or the number of entries on the left, columns and
  export on the right. An entry with several actions uses `RowActions`: the most used one as a button, all others behind
  **…**, the deleting one last. Cards keep their buttons.
- Settings and reference: one `Setting` row per topic, title and text on the left, the card on the right. A setting that
  applies at once is a `Switch`, a form with a save button uses checkboxes.
- Longer explanations belong to the block they explain, or into `Explanation`, closed by default.
- Charts belong on Overview and in the server detail, not on lists and settings.

## Glossary

Binding for user interface, code and documentation. The German column names the terms used before 3.0.

| German (before 3.0) | English |
|---|---|
| Übersicht | Overview |
| Alarm / Alarme, offen, Verlauf | Alert / Alerts, open, history |
| Alarmregel, Alarmkanal | alert rule, alert channel |
| Stummschalten | mute |
| Verwaltung | Administration (`admin` in code) |
| Server koppeln, Kopplung, Kopplungs-Code | pair server, pairing, pairing code |
| Konto, Darstellung (Auto/Hell/Dunkel) | Account, Appearance (Auto/Light/Dark) |
| Benutzer, Benutzerrollen | Users, User roles |
| Anmeldung, Single Sign-on, Anmeldeanbieter | Sign-in, Single sign-on, SSO provider |
| Zweiter Faktor, Wiederherstellungscode | Two-factor authentication, recovery code |
| API-Tokens, Agent-Token | API tokens, agent token |
| Audit-Protokoll | Audit log |
| Kennzahlen, Dateisysteme, Container, Netzwerk | Metrics, File systems, Containers, Network |
| Reiter, Seitenleiste, Brotkrumen | tab, sidebar, breadcrumbs |
| Karte | card |

## Commits

A short English subject line with a prefix and an optional scope, as in the history (`git log`):

| Prefix | Meaning |
|---|---|
| `feat(scope):` | new feature |
| `fix(scope):` | bug fix |
| `docs:` | documentation |
| `ci:` | pipeline |
| `refactor:`, `test:` | restructuring without a change in behavior, tests only |
| `deps(backend\|frontend\|docker\|ci\|compose):` | dependencies (mostly from Dependabot) |

Scopes are, for example, `agent`, `manager`, `auth`, `alerts`, `ui`, `tls`, `api`, `ops`, `scripts`, `release`.
Commits before 3.0 have German subjects.

## Changing dependencies

Direct packages are listed in `backend/requirements-docker.in` (runtime) and `backend/requirements-dev.in` (tests).
`backend/requirements-windows.in` adds psutil, pywin32 and PyInstaller for the [Windows agent](docs/windows.md);
`requirements-windows.txt` is generated for Windows only and takes the versions of `requirements-docker.txt`.
From them `requirements-docker.txt` and `requirements-dev.txt` are generated with all packages and hashes. Image and CI
install only these two files, with verified hashes. Dependabot (ecosystem `uv`) keeps both up to date and only
proposes versions that are at least 14 days old.

If you change a package yourself, regenerate both files, again only with versions that are at least 14 days old:

```bash
cd backend && export UV_EXCLUDE_NEWER=<date 14 days ago> && uv pip compile --universal --python-version 3.14 --generate-hashes --output-file requirements-docker.txt requirements-docker.in && uv pip compile --universal --python-version 3.14 --generate-hashes --output-file requirements-dev.txt requirements-dev.in && uv pip compile --python-platform x86_64-pc-windows-msvc --python-version 3.14 --generate-hashes --output-file requirements-windows.txt requirements-windows.in
```

The limit is deliberately set in the environment, not in the command: the command ends up in the file header, and
Dependabot later runs it exactly as written.

For the frontend, `min-release-age=14` in `frontend/.npmrc` makes npm apply the same limit when it resolves versions,
indirect packages included. It needs npm 11.10 or later; older versions ignore the setting. Packages that are already
in `package-lock.json` are not checked again.

## Regenerating OpenAPI

If you change routes or models, regenerate the files in `docs/api/` (commands in the
[API documentation](docs/api.md#regenerating-openapi)). Otherwise the test `test_openapi_snapshot.py` fails.

## Security rules

- **No secrets in logs, error messages or API responses**: no passwords, tokens, pairing codes or keys. The only
  exception is the setup token on the manager's first start. Error texts are fixed English sentences.
- Never pass secrets to the CLI as an argument (shell history), but through a file or stdin.
- **Pin dependencies exactly** (no ranges) and only take versions that are at least **14 days** old. GitHub Actions
  by commit SHA, base images by digest.
- No new dependencies for a few lines of code.
- Input at trust boundaries (API, CLI, environment) is validated; containers stay `read_only` with `cap_drop: ALL`.

## License

By contributing you agree that your contribution is licensed under the [Apache License 2.0](LICENSE).
