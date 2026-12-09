#!/usr/bin/env bash
# Self-test of the operations scripts. The last checks expect a running agent stack.
set -Eeuo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"

fail() { echo "FAIL: $*"; exit 1; }

# Exit code of a call, without set -e aborting
rc() { local r=0; "$@" >/dev/null 2>&1 || r=$?; echo "$r"; }

[ "$(rc ./start.sh)" = 2 ] || fail "start.sh without a role must exit with 2"
[ "$(rc ./start.sh foo)" = 2 ] || fail "start.sh foo must exit with 2"
[ "$(rc ./smoke.sh)" = 2 ] || fail "smoke.sh without a role must exit with 2"
echo "OK: role check"

./smoke.sh agent || fail "smoke.sh agent against the running agent"
echo "OK: smoke.sh agent"

./diagnose.sh agent > "${TMPDIR:-/tmp}/moni-diagnose.out" 2>&1 || true
if grep -qE 'moni_[A-Za-z0-9]{20,}|moni-pair-v1' "${TMPDIR:-/tmp}/moni-diagnose.out"; then fail "diagnose.sh prints a token"; fi
grep -q 'ready' "${TMPDIR:-/tmp}/moni-diagnose.out" || fail "diagnose.sh names no readiness state"
echo "OK: diagnose.sh without secrets"

# URL mapping: a pure function with explicit arguments, independent of the caller's environment
# shellcheck source=scripts/_role.sh
source ./_role.sh
[ "$(build_url on 0.0.0.0:9810)" = https://127.0.0.1:9810 ] || fail "build_url on 0.0.0.0"
[ "$(build_url off 0.0.0.0:8080)" = http://127.0.0.1:8080 ] || fail "build_url off"
[ "$(build_url on '[::]:8443')" = https://127.0.0.1:8443 ] || fail "build_url ::"
[ "$(build_url on 10.0.0.5:9810)" = https://10.0.0.5:9810 ] || fail "build_url fixed address"
echo "OK: URL mapping"

# Derived from the running agent (CI: TLS on, default bind)
[ "$( (choose_role agent; running_url) )" = https://127.0.0.1:9810 ] || fail "running_url agent"
echo "OK: URL from the running container"
