#!/usr/bin/env bash
# Update: redeploy.sh agent|manager [--local] [--force] [--no-smoke]
# Pulls the image and restarts; it never builds.
# --local: no pull, uses MONI_AGENT_IMAGE or MONI_MANAGER_IMAGE as set (locally built image).
set -Eeuo pipefail
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/_role.sh
source "$SCRIPT_DIR/_role.sh"
choose_role "$@"
shift

LOCAL=0; FORCE=(); SMOKE=1
for arg in "$@"; do
    case "$arg" in
        --local) LOCAL=1 ;;
        --force|--force-recreate) FORCE=(--force-recreate) ;;
        --no-smoke) SMOKE=0 ;;
        *) echo "Unknown flag: $arg" >&2; role_help ;;
    esac
done

check_env
if [ "$LOCAL" = 1 ]; then
    img="MONI_$(echo "$ROLE" | tr "[:lower:]" "[:upper:]")_IMAGE"
    # like DOCKER_GID in _role.sh: check only this one key in .env, print nothing
    [ -n "${!img:-}" ] || grep -qE "^[[:space:]]*${img}=." .env 2>/dev/null || warn "--local, but $img is not set: Compose uses the default image"
    echo -e "${YELLOW}[1/3] --local: no pull, using the configured image${NC}"
else
    echo -e "${YELLOW}[1/3] Pulling image...${NC}"
    compose pull
fi
echo -e "${YELLOW}[2/3] Restarting...${NC}"
compose up -d ${FORCE[@]+"${FORCE[@]}"}
compose ps
if [ "$SMOKE" = 1 ]; then
    echo -e "${YELLOW}[3/3] Smoke/security check${NC}"
    "$SCRIPT_DIR/smoke.sh" "$ROLE"
else
    echo -e "${YELLOW}[3/3] Smoke check skipped (--no-smoke)${NC}"
fi
echo -e "${GREEN}Redeploy done.${NC}"
