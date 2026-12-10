#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
REQUIRE_CLI="${HERMES_REQUIRE_CLI:-0}"
if [ "${CI:-}" = "true" ]; then
  REQUIRE_CLI="1"
fi

echo "=== 1. Validating Hermes version lock, HERMES_MANAGED_DIR baseline, plugin manifest, and preflight vectors ==="
python3 "$REPO_ROOT/hermes/scripts/check_baseline.py" "$REPO_ROOT"

echo "=== 2. Running Hermes gate unit tests ==="
python3 -m unittest discover -s "$REPO_ROOT/hermes/tests" -v

echo "=== 3. Checking Python syntax for koto-context plugin and Hermes scripts ==="
python3 -m py_compile \
  "$REPO_ROOT/hermes/plugins/koto-context/__init__.py" \
  "$REPO_ROOT/hermes/scripts/check_baseline.py" \
  "$REPO_ROOT/hermes/scripts/check_contracts.py" \
  "$REPO_ROOT/hermes/scripts/preflight_sidecar.py" \
  "$REPO_ROOT/hermes/tests/test_hermes_gate.py"

echo "=== 4. Running hermes plugins validate ==="
if command -v hermes >/dev/null 2>&1; then
  hermes plugins validate "$REPO_ROOT/hermes/plugins/koto-context"
elif [ "$REQUIRE_CLI" = "1" ]; then
  echo "ERROR: 'hermes' CLI is required (CI=true or HERMES_REQUIRE_CLI=1) but was not found on PATH." >&2
  exit 1
else
  echo "NOTE: 'hermes' CLI not found on PATH; skipping live 'hermes plugins validate' (set HERMES_REQUIRE_CLI=1 to fail closed)."
fi

echo "=== 5. Checking upstream Hermes contract snapshots ==="
if [ -n "${HERMES_UPSTREAM_DIR:-}" ]; then
  python3 "$REPO_ROOT/hermes/scripts/check_contracts.py" \
    --repo-root "$REPO_ROOT" \
    --upstream-dir "$HERMES_UPSTREAM_DIR"
elif [ "${HERMES_FETCH_UPSTREAM:-0}" = "1" ] || [ "${CI:-}" = "true" ]; then
  python3 "$REPO_ROOT/hermes/scripts/check_contracts.py" \
    --repo-root "$REPO_ROOT" \
    --fetch-upstream
else
  echo "NOTE: Skipping live upstream contract fetch (set HERMES_UPSTREAM_DIR or HERMES_FETCH_UPSTREAM=1; local SHA-256 lock verified in step 1)."
fi

if [ "${HERMES_RUN_PREFLIGHT:-0}" = "1" ]; then
  echo "=== 6. Running live Hermes v1.0.0 sidecar PoC preflight ==="
  if ! command -v hermes >/dev/null 2>&1; then
    echo "ERROR: HERMES_RUN_PREFLIGHT=1 requires 'hermes' CLI on PATH." >&2
    exit 1
  fi
  python3 "$REPO_ROOT/hermes/scripts/preflight_sidecar.py" \
    --repo-root "$REPO_ROOT" \
    --hermes-bin "$(command -v hermes)" \
    >/dev/null
  echo "Live Hermes sidecar PoC preflight passed."
fi
