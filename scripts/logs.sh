#!/usr/bin/env bash
# Follow logs: logs.sh agent|manager [Compose options/services]
set -Eeuo pipefail
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/_role.sh
source "$SCRIPT_DIR/_role.sh"
# Raw logs, do not pass them on - use diagnose.sh for sharing
choose_role "$@"
shift

# Only so Compose can resolve the file: these scripts must never run `up`
[ "$ROLE" = manager ] && export MONI_SECRET_KEY="${MONI_SECRET_KEY:-unused}"
compose logs -f "$@"
