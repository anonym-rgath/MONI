#!/usr/bin/env bash
# Stop Moni: stop.sh agent|manager (data volumes are kept)
set -Eeuo pipefail
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/_role.sh
source "$SCRIPT_DIR/_role.sh"
choose_role "$@"

# Only so Compose can resolve the file: these scripts must never run `up`
[ "$ROLE" = manager ] && export MONI_SECRET_KEY="${MONI_SECRET_KEY:-unused}"
compose down
echo -e "${GREEN}Moni ${ROLE} stopped.${NC} Start again: ./scripts/start.sh ${ROLE}"
