# Shared choice of role and Compose file. Loaded with `source`, not executed.
# Usage in a script: source "$SCRIPT_DIR/_role.sh"; choose_role "$@"; shift
# shellcheck shell=bash
# shellcheck disable=SC2034  # SERVICE, PORT, ROLE, COMPOSE_FILE are used by the loading scripts

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m'

fail() { echo -e "${RED}FAIL:${NC} $*"; exit 1; }
ok() { echo -e "${GREEN}OK:${NC} $*"; }
warn() { echo -e "${YELLOW}WARN:${NC} $*"; }

role_help() {
    echo "Usage: $0 agent|manager [options]" >&2
    exit 2
}

choose_role() {
    case "${1:-}" in
        agent|manager) ROLE="$1" ;;
        *) role_help ;;
    esac
    ROOT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
    cd "$ROOT_DIR" || exit 1
    COMPOSE_FILE="compose.${ROLE}.yaml"
    SERVICE="moni-${ROLE}"
    # The project name is in the Compose file (name:), so agent and manager do not get in each other's way
    command -v docker >/dev/null 2>&1 || fail "docker is not installed"
    docker compose version >/dev/null 2>&1 || fail "Docker Compose plugin is not installed"
    # Group of the Docker socket for the socket proxy; Docker Desktop (macOS): 0
    if [ -z "${DOCKER_GID:-}" ] && ! grep -qE '^[[:space:]]*DOCKER_GID=.' .env 2>/dev/null; then
        if [ "$(uname -s)" = Darwin ]; then DOCKER_GID=0; else
            [ -S /var/run/docker.sock ] || fail "Docker socket not found, set DOCKER_GID manually"
            DOCKER_GID="$(stat -c %g /var/run/docker.sock)"
        fi
    fi
    [ -z "${DOCKER_GID:-}" ] || export DOCKER_GID
}

# Pure mapping: build_url <MONI_TLS value> <host:port>; scheme from MONI_TLS, wildcard addresses -> 127.0.0.1
build_url() {
    local scheme=https host="${2%:*}" port="${2##*:}"
    [ "$1" = off ] && scheme=http
    case "$host" in 0.0.0.0|::|'[::]') host=127.0.0.1 ;; esac
    echo "${scheme}://${host}:${port}"
}

# Base URL from the running container: MONI_TLS (only this variable) and the published port.
# Returns 1 with a message if the container is not running.
running_url() {
    local cid tls cport hp
    cid="$(compose ps -q "$SERVICE" 2>/dev/null)"
    if [ -z "$cid" ]; then echo "$SERVICE is not running. Start it first with ./scripts/start.sh $ROLE" >&2; return 1; fi
    tls="$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$cid" | grep -m1 '^MONI_TLS=' || true)"
    tls="${tls#MONI_TLS=}"
    if [ "$ROLE" = agent ]; then cport=9810; elif [ "${tls:-on}" = off ]; then cport=80; else cport=443; fi
    hp="$(compose port "$SERVICE" "$cport" 2>/dev/null | head -n 1 || true)"
    if [ -z "$hp" ]; then echo "No published port found for $SERVICE:$cport" >&2; return 1; fi
    build_url "${tls:-on}" "$hp"
}

compose() { docker compose -f "$COMPOSE_FILE" "$@"; }

# Create .env from .env.example (without printing values)
check_env() {
    if [ ! -f .env ]; then
        [ -f .env.example ] || fail ".env.example is missing in $ROOT_DIR"
        cp .env.example .env
        chmod 600 .env
        warn ".env created from .env.example, review it before production use"
    fi
    if [ "$ROLE" = manager ] && [ -z "${MONI_SECRET_KEY:-}" ] && ! grep -qE '^[[:space:]]*MONI_SECRET_KEY=.' .env; then
        fail "MONI_SECRET_KEY is missing: docker run --rm <manager-image> python -m moni.cli secret generate, then add it to .env"
    fi
}
