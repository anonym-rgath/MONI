#!/usr/bin/env bash
# Trivy scan of a local image: scripts/ci/trivy.sh IMAGE [PLATFORM] (D10).
# The only place for the Trivy digest and flags; CI and the release workflow call this script.
# Trivy runs as a container without a third-party action; the Docker socket is mounted (:ro does not restrict the API, Trivy only reads the image).
# With PLATFORM (e.g. linux/arm64) exactly this platform is exported with `docker save --platform` and the archive
# is scanned: Trivy's --platform is ignored for daemon images with the containerd store (it scans the host platform).
# Exceptions only through .trivyignore (justification and expiry date per entry).
set -Eeuo pipefail
[ "$#" = 1 ] || [ "$#" = 2 ] || { echo "Usage: $0 IMAGE [PLATFORM]" >&2; exit 2; }
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.."

# aquasec/trivy 0.76.1 (2026-10-21), multi-arch index
TRIVY_IMAGE="aquasec/trivy@sha256:790fd66d1697395d8693d1acaa1ea702406a20f109b6fc7bac8db623eca6c06c"
FLAGS=(--skip-version-check --severity CRITICAL,HIGH --ignore-unfixed --exit-code 1 --ignorefile /.trivyignore)

if [ "$#" = 2 ]; then
  tmp=$(mktemp -d "$PWD/.trivy-scan.XXXXXX")
  trap 'rm -rf "$tmp"' EXIT
  docker save --platform "$2" -o "$tmp/image.tar" "$1"
  docker run --rm -v "$tmp:/scan:ro" -v "$PWD/.trivyignore:/.trivyignore:ro" \
    "$TRIVY_IMAGE" image "${FLAGS[@]}" --input /scan/image.tar
else
  docker run --rm \
    -v /var/run/docker.sock:/var/run/docker.sock:ro \
    -v "$PWD/.trivyignore:/.trivyignore:ro" \
    "$TRIVY_IMAGE" image "${FLAGS[@]}" "$1"
fi
