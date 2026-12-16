# Release (for maintainers)

A release is created when someone pushes a tag `vX.Y.Z` (also `vX.Y.Z-rc.1`). The process is defined in
[`.github/workflows/release.yml`](../.github/workflows/release.yml). The changes of each version are listed in the
[CHANGELOG](../CHANGELOG.md).

## Pipeline steps

1. **verify** (per image `agent` and `manager`, per platform `amd64` and `arm64`): check versions
   (`scripts/ci/check_version.py`), single build, smoke test (imports in the container of the platform) and Trivy
   (`scripts/ci/trivy.sh`; fixable CRITICAL/HIGH findings abort). arm64 runs under QEMU. All of this happens before the
   push.
2. **publish** (only for a tag, after `verify`): multi-arch build and push **by digest only, without tags**, with SBOM
   (SPDX) and provenance. Exactly this image is pulled by digest per platform and checked again (platform, smoke test,
   Trivy).
3. Then sign keyless with **cosign** (GitHub OIDC) over the digest and verify with `cosign verify`.
4. Set **tags** (`X.Y.Z`, `X.Y`, `X`, `latest`; pre-releases only their own tag, without `latest`) with `imagetools`
   on the same index digest and cross-check the digest.
5. **release**: GitHub release from the matching section of `CHANGELOG.md` (pre-releases as pre-release).
6. **windows-agent**: builds the [Windows agent](windows.md) on a Windows runner (`windows/build.ps1`), installs and
   checks it as a service (`windows/ci-smoke.ps1`) and attaches `moni-agent-windows-amd64-<VERSION>.zip` and its
   `.sha256` to the release. If this step fails, the images and the release stay; run the job again.

A failure before step 4 leaves no tag behind: a user who pulls `:3.0.0` never gets an unchecked image.

**Dry run in a pull request:** if a PR changes `.github/workflows/release.yml`, the `Dockerfile` or
`backend/requirements-docker.txt` or `.in`, only the `verify` job runs (build, smoke test, Trivy). No login, no push, no
signature, no release. The Windows agent is built and tested in every PR by the CI job `windows-agent`.

## Cutting a release

1. Raise the version, the same everywhere: `backend/moni/__init__.py`, `frontend/package.json` (and
   `package-lock.json`), the top section in `CHANGELOG.md`, the image defaults in `compose.agent.yaml` and
   `compose.manager.yaml`. In `CHANGELOG.md` rename `## [Unreleased]`, where every PR since the last release added
   its entry, to the version, write a short summary line under it, and add the Dependabot updates merged since the
   last release under "Dependencies" (Dependabot PRs do not touch the CHANGELOG themselves).
2. **Put a date in the CHANGELOG section** (`## [3.0.0] – 2026-12-15`). With a tag, `check_version.py` rejects the
   heading "unreleased".
3. **Regenerate OpenAPI**; the documents contain the version ([API](api.md#regenerating-openapi)).
4. Run `python3 scripts/ci/check_version.py` and the tests locally, merge to `main` through a PR.
5. Set and push the tag: `git tag v3.0.0 && git push origin v3.0.0`. Run `check_version.py v3.0.0` first.
6. Watch the run under **Actions, Release**. Then verify the signature
   ([Installation](installation.md#verify-the-image-signature)).

The publish path (pipeline steps 2 to 4) only runs for a real tag and cannot be rehearsed in a PR. It needs Docker 28
or later on the runner (`docker image inspect --platform`, `docker save --platform` in `scripts/ci/trivy.sh`). Tags
are protected and cannot be moved or deleted, so a workflow change that touches the publish path is best tried with a
pre-release first.

## Pre-releases

A version with a suffix (`X.Y.Z-rc.N`) is a pre-release. The steps are the same as for a release; `check_version.py`
and `docker/metadata-action` know the suffix: only the tag `X.Y.Z-rc.N` is set (no `X.Y`, `X`, `latest`), and the
GitHub release is marked as pre-release. The CHANGELOG section is `## [X.Y.Z-rc.N] – <DATE>`.

After the run, check in addition: under **Packages** only the tag `X.Y.Z-rc.N` was added, and the release is marked
as **pre-release**. Each run leaves untagged digests in GHCR (signatures, SBOM and provenance manifests); delete them
under **Packages, Versions** if they bother you.

"Re-run failed jobs" is safe before the tags are set (pipeline step 4), for example after a temporary network error:
no tag exists yet that anyone could pull.

## Notes

- **Failed scan:** the image then sits in GHCR as a digest without a tag. Delete the untagged version under
  **Packages, moni-agent or moni-manager, Versions** if it bothers you. Users do not see it.
- **`latest`** points to the most recently tagged release (not a pre-release). A hotfix on an older major version sets
  `latest` back to that version. Afterwards a release of the newest line is needed, or `latest` must be reset manually.
- Never change a tag once it has been published. For a mistake a new patch version follows.

## One-time GitHub setup

The repository admin does this once, not the workflow:

1. **GHCR packages public:** after the first publish `moni-agent` and `moni-manager` are private. Set them to
   "public" under **Packages, Package settings, Change visibility**, otherwise nobody can pull without signing in.
2. **Branch protection for `main`:** pull request required, the CI jobs ("Backend unit tests", "Frontend", "Build
   images & smoke tests") as required checks, no force pushes.
3. **Tag protection:** under **Settings, Rules, Rulesets** create two tag rulesets for `refs/tags/v*`. Otherwise any
   tag triggers a release. (The ruleset names below are the ones configured in the repository.)
   - `release-tags-anlegen` (create): rule "Restrict creations", exception only for the repository admin role.
   - `release-tags-unveraenderlich` (immutable): rules "Restrict updates", "Restrict deletions" and "Block force
     pushes", without exception. Then even admins can neither move nor delete a release tag.
4. Enable **Private Vulnerability Reporting** (**Settings, Code security**), see [SECURITY.md](../SECURITY.md).
5. **Labels for Dependabot** must exist, otherwise creating the PRs fails: `dependencies`, `backend`, `frontend`,
   `docker`, `ci` (see `.github/dependabot.yml`).

State in the repository `anonym-rgath/MONI` (2026-11-12): branch protection for `main` (ruleset `main-protection`),
both tag rulesets, Private Vulnerability Reporting and the Dependabot labels are set up. The CodeQL findings for
`py/full-ssrf` in `auth/oidc.py` and `manager/poller.py` are dismissed as "Won't fix" with a justification (see
[SECURITY.md](../SECURITY.md)). Open until the first release: set the GHCR packages to "public".
