#!/usr/bin/env bash
# Diagnosis without secrets: diagnose.sh agent|manager
# Never prints the containers' environment or `compose config` (contains MONI_SECRET_KEY).
set -Eeuo pipefail
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/_role.sh
source "$SCRIPT_DIR/_role.sh"
choose_role "$@"
# Only so Compose can resolve the file: these scripts must never run `up`
[ "$ROLE" = manager ] && export MONI_SECRET_KEY="${MONI_SECRET_KEY:-unused}"

# Mask keywords and contents (tokens, pairing/recovery codes); "wiederherstellung" covers log lines from before 3.0
mask() { sed -E '/token|secret|password|code=|pair-v1|bearer|recovery|wiederherstellung|moni_[A-Za-z0-9]{20,}/I s/.*/[masked]/'; }

echo "Moni ${ROLE} - diagnosis"
echo "========================"
echo ""
echo "Version:"
compose exec -T "$SERVICE" python -c 'import moni; print(moni.__version__)' 2>&1 | mask || true
echo ""
echo "ready:"
if BASE_URL="$(running_url)"; then
    curl -sSk -w ' (HTTP %{http_code})\n' "${BASE_URL}/api/v1/ready" 2>&1 | mask || true
else
    echo "unknown (container is not running)"
fi
echo ""
echo "Services:"
compose ps 2>&1 | mask || true
echo ""
echo "Last 50 log lines:"
compose logs --tail 50 2>&1 | mask || true
