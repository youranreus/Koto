#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

echo "=== Validating Hermes version lock, managed config, and koto-context plugin ==="
python3 - "$REPO_ROOT" <<'PY'
import json
import pathlib
import sys

root = pathlib.Path(sys.argv[1])

lock_path = root / "hermes" / "hermes-version.lock"
lock = json.loads(lock_path.read_text(encoding="utf-8"))
assert lock.get("releaseTag"), "hermes-version.lock missing releaseTag"
assert lock.get("pythonVersion") == "3.14", "hermes-version.lock must lock pythonVersion 3.14"
assert set(lock.get("contracts", [])) >= {
    "gateway-contract.openrpc.json",
    "control-socket.vectors.json",
}, "hermes-version.lock missing required contract names"

managed_path = root / "hermes" / "managed" / "managed-config.json"
managed = json.loads(managed_path.read_text(encoding="utf-8"))
assert managed["network"]["loopbackOnly"] is True, "loopbackOnly must be true"
assert managed["network"]["externalChannelsEnabled"] is False, "externalChannelsEnabled must be false"
assert managed["kanban"]["autoDecompose"] is False, "autoDecompose must be false"
assert managed["kanban"]["reviewDispatch"] is False, "reviewDispatch must be false"

plugin_manifest_path = root / "hermes" / "plugins" / "koto-context" / "plugin.json"
plugin_manifest = json.loads(plugin_manifest_path.read_text(encoding="utf-8"))
assert plugin_manifest.get("name") == "koto-context"
assert "pre_llm_call" in plugin_manifest.get("hooks", [])

print("Hermes lock, managed baseline, and plugin manifest validated successfully.")
PY

python3 -m py_compile "$REPO_ROOT/hermes/plugins/koto-context/__init__.py"

if command -v hermes >/dev/null 2>&1; then
  echo "=== Running hermes plugins validate ==="
  hermes plugins validate "$REPO_ROOT/hermes/plugins/koto-context"
else
  echo "NOTE: 'hermes' CLI is not installed in this runner; structural & Python syntax checks passed (M0 contract preflight placeholder)."
fi
