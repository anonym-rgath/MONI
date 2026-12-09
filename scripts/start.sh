#!/usr/bin/env bash
# Start Moni: start.sh agent|manager
set -Eeuo pipefail
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/_role.sh
source "$SCRIPT_DIR/_role.sh"
choose_role "$@"

check_env
echo -e "${YELLOW}Starting Moni ${ROLE}...${NC}"
compose up -d
echo ""
compose ps
echo ""
BASE_URL="$(running_url)" || BASE_URL="(URL cannot be determined)"
echo -e "${GREEN}Moni ${ROLE} is running${NC} (${BASE_URL}, check: ./scripts/smoke.sh ${ROLE})"
