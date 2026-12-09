#!/usr/bin/env bash
# Smoke/security check of the running stack: smoke.sh agent|manager
set -Eeuo pipefail
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/_role.sh
source "$SCRIPT_DIR/_role.sh"
choose_role "$@"
# Only so Compose can resolve the file: these scripts must never run `up`
[ "$ROLE" = manager ] && export MONI_SECRET_KEY="${MONI_SECRET_KEY:-unused}"

echo "Moni ${ROLE} - smoke/security check"
echo "===================================="

cid="$(compose ps -q "$SERVICE")"
proxy="$(compose ps -q docker-socket-proxy)"
[ -n "$cid" ] || fail "$SERVICE is not running. Start it first with ./scripts/start.sh $ROLE"
[ -n "$proxy" ] || fail "docker-socket-proxy is not running"
ok "containers are running"

BASE_URL="$(running_url)" || fail "base URL cannot be determined"
url="${BASE_URL}/api/v1"
for endpoint in health ready; do
    good=0
    for _ in $(seq 1 30); do
        if curl -fsSk "$url/$endpoint" >/dev/null 2>&1; then good=1; break; fi
        sleep 1
    done
    [ "$good" = 1 ] || fail "$url/$endpoint does not answer (readiness: 503 while not ready)"
    ok "/api/v1/$endpoint answers"
done

inspect="$(docker inspect --format 'User={{.Config.User}} ReadonlyRootfs={{.HostConfig.ReadonlyRootfs}} CapDrop={{json .HostConfig.CapDrop}} SecurityOpt={{json .HostConfig.SecurityOpt}}' "$cid")"
[[ "$inspect" == User=app\ * ]] || fail "$SERVICE does not run as user app: $inspect"
[[ "$inspect" == *'ReadonlyRootfs=true'* ]] || fail "root file system is not read-only: $inspect"
[[ "$inspect" == *'CapDrop=["ALL"]'* ]] || fail "capabilities not fully dropped: $inspect"
[[ "$inspect" == *'no-new-privileges:true'* ]] || fail "no-new-privileges is missing: $inspect"
ok "$SERVICE runtime hardening active"

pinspect="$(docker inspect --format 'SecurityOpt={{json .HostConfig.SecurityOpt}} Ports={{json .HostConfig.PortBindings}}' "$proxy")"
[[ "$pinspect" == *'no-new-privileges:true'* ]] || fail "docker-socket-proxy without no-new-privileges: $pinspect"
[[ "$pinspect" == *'Ports={}'* ]] || fail "docker-socket-proxy publishes a port: $pinspect"
ok "docker-socket-proxy hardened, without a port"

health="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{end}}' "$cid")"
case "$health" in
    healthy) ok "Docker health check is healthy" ;;
    starting) warn "Docker health check is still starting" ;;
    *) fail "Docker health check is not healthy: ${health:-unknown}" ;;
esac

echo ""
ok "smoke/security check completed"
