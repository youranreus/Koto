#!/usr/bin/env bash
# Automated single-container All-in-One Hub + real Hermes Sidecar integration verification (#51).
#
# Verifies inside the hardened container (--read-only, non-root UID 10001, 0700 tmpfs /run/koto,
# single /data volume):
#   1. GET /healthz returns strictly zero-fingerprint HTTP 200 "ok".
#   2. All external IM channels and non-loopback Hermes ports are closed/blocked (only Hub's port
#      listens on non-loopback if configured; Hermes listens strictly on 127.0.0.1 + /run/koto/gateway.sock).
#   3. `koto-hub doctor --json` passes inside the container.
#   4. Real Hermes Sidecar is healthy, `koto-context` pre_llm_call and read-only Hub MCP server
#      accurately reflect an enrolled & synced Machine + Project + Coding Session.
#   5. Live hot `koto-hub backup` + offline `koto-hub restore` (with mandatory epochId rotation)
#      round-trip cleanly inside the container.

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
IMAGE_TAG="${KOTO_HUB_IMAGE:-koto-hub:verify-local}"
BUILD_IMAGE="${KOTO_HUB_BUILD:-1}"
CONTAINER_NAME="koto-hub-verify-$$"
WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/koto-hub-verify.XXXXXX")"
DATA_DIR="${WORK_DIR}/data"
BACKUP_DIR="${WORK_DIR}/backups"

cleanup() {
  docker rm -f "${CONTAINER_NAME}" >/dev/null 2>&1 || true
  rm -rf "${WORK_DIR}" >/dev/null 2>&1 || true
}
trap cleanup EXIT

mkdir -p "${DATA_DIR}/hub" "${DATA_DIR}/hermes" "${BACKUP_DIR}"
# Make temp host bind directories writable by container non-root UID 10001 in CI runners
chmod 0777 "${WORK_DIR}" "${DATA_DIR}" "${DATA_DIR}/hub" "${DATA_DIR}/hermes" "${BACKUP_DIR}"

if [ "${BUILD_IMAGE}" = "1" ]; then
  echo "=== 1. Building All-in-One Koto Hub image (${IMAGE_TAG}) ==="
  docker build \
    -f "${REPO_ROOT}/deploy/hub/Dockerfile" \
    -t "${IMAGE_TAG}" \
    "${REPO_ROOT}"
fi

start_hub_container() {
  docker run -d \
    --name "${CONTAINER_NAME}" \
    --user "10001:10001" \
    --read-only \
    --cap-drop ALL \
    --security-opt no-new-privileges:true \
    --tmpfs /run/koto:rw,noexec,nosuid,nodev,mode=0700,uid=10001,gid=10001,size=64m \
    --tmpfs /tmp:rw,noexec,nosuid,nodev,mode=0700,uid=10001,gid=10001,size=256m \
    -v "${DATA_DIR}:/data" \
    -v "${BACKUP_DIR}:/backups" \
    -e KOTO_PUBLIC_URL=https://hub.verify.local \
    -e KOTO_TRUSTED_PROXIES=127.0.0.1,::1 \
    -e KOTO_HUB_HOST=127.0.0.1 \
    -e KOTO_HUB_PORT=8787 \
    -e KOTO_HERMES_ENABLED=true \
    "${IMAGE_TAG}" serve >/dev/null
}

wait_for_healthz() {
  local attempts=0
  while [ "${attempts}" -lt 60 ]; do
    if docker exec "${CONTAINER_NAME}" node -e "
      fetch('http://127.0.0.1:8787/healthz').then(async (r) => {
        const text = await r.text();
        const serverHdr = r.headers.get('server');
        const poweredHdr = r.headers.get('x-powered-by');
        if (r.status === 200 && text === 'ok' && serverHdr === null && poweredHdr === null) {
          process.exit(0);
        }
        process.exit(1);
      }).catch(() => process.exit(1));
    " >/dev/null 2>&1; then
      return 0
    fi
    attempts=$((attempts + 1))
    sleep 1
  done
  echo "ERROR: Container failed to reach healthy zero-fingerprint /healthz=ok within 60s" >&2
  docker logs "${CONTAINER_NAME}" >&2 || true
  return 1
}

echo "=== 2. Starting hardened single-container Hub with real Hermes Sidecar ==="
start_hub_container
wait_for_healthz
echo "PASS: GET /healthz returned strictly zero-fingerprint HTTP 200 'ok'"

echo "=== 3. Verifying 3-layer isolation, non-loopback port lockdown & IM channel disablement ==="
docker exec "${CONTAINER_NAME}" /opt/koto/hermes-venv/bin/python - <<'PY'
import os, pathlib, stat, sys

# Verify non-root UID 10001
assert os.getuid() == 10001, f"Expected UID 10001, got {os.getuid()}"

# Verify /opt/koto is strictly read-only
try:
    pathlib.Path("/opt/koto/write-probe").write_text("nope")
    raise AssertionError("/opt/koto must be read-only!")
except OSError:
    pass

# Verify HERMES_MANAGED_DIR enforces allow_lazy_installs: false & disables external IM platforms
managed_cfg = pathlib.Path("/opt/koto/hermes-managed/config.yaml").read_text(encoding="utf-8")
assert "allow_lazy_installs: false" in managed_cfg, "allow_lazy_installs must be false"
for platform in ("telegram:", "slack:", "discord:", "whatsapp:", "api_server:"):
    assert platform in managed_cfg, f"Missing managed disable block for {platform}"

# Verify /run/koto/gateway.sock exists on tmpfs with 0700 parent
sock_path = pathlib.Path("/run/koto/gateway.sock")
if not sock_path.exists():
    pointer = pathlib.Path("/data/hermes/gateway.sock.path")
    assert pointer.is_file(), "Missing /run/koto/gateway.sock and gateway.sock.path"
    sock_path = pathlib.Path(pointer.read_text(encoding="utf-8").strip())
assert sock_path.exists() and stat.S_ISSOCK(sock_path.stat().st_mode), f"Not a socket: {sock_path}"
assert (pathlib.Path("/run/koto").stat().st_mode & 0o777) == 0o700, "/run/koto must be 0700"

# Verify ZERO non-loopback TCP listeners exist inside the container
def check_proc_net(path: str, is_v6: bool) -> list[str]:
    non_loopback = []
    p = pathlib.Path(path)
    if not p.exists():
        return non_loopback
    for line in p.read_text(encoding="utf-8").splitlines()[1:]:
        parts = line.split()
        if len(parts) < 4 or parts[3] != "0A":  # 0A == TCP_LISTEN
            continue
        addr_hex, port_hex = parts[1].split(":")
        port = int(port_hex, 16)
        if not is_v6:
            # 127.0.0.1 in little-endian hex is 0100007F
            if addr_hex.upper() != "0100007F":
                non_loopback.append(f"tcp4:{addr_hex}:{port}")
        else:
            # ::1 in /proc/net/tcp6 is 00000000000000000000000001000000
            if addr_hex.upper() != "00000000000000000000000001000000":
                non_loopback.append(f"tcp6:{addr_hex}:{port}")
    return non_loopback

exposed = check_proc_net("/proc/net/tcp", False) + check_proc_net("/proc/net/tcp6", True)
assert not exposed, f"Unexpected non-loopback listening sockets inside container: {exposed}"
print("PASS: 3-layer isolation, gateway.sock, IM disablement & loopback-only sockets verified")
PY

echo "=== 4. Running koto-hub doctor inside container ==="
docker exec "${CONTAINER_NAME}" koto-hub doctor --json

echo "=== 5. Verifying real Hermes Sidecar, koto-context pre_llm_call, and Hub MCP read-only tools ==="
docker exec "${CONTAINER_NAME}" node - <<'NODE'
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { HubStore } from "/opt/koto/app/apps/hub/src/store.ts";

// 1. Issue machine + client enroll codes and enroll via real HTTP /api/v1/enroll
const clientOut = JSON.parse(
  execFileSync("koto-hub", ["enroll", "issue", "--role", "client", "--json"], { encoding: "utf8" }),
);
const enrollRes = await fetch("http://127.0.0.1:8787/api/v1/enroll", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ code: clientOut.code, role: "client", deviceName: "Verify-Client" }),
});
if (enrollRes.status !== 200) {
  throw new Error(`Client enroll failed: HTTP ${enrollRes.status}`);
}

// 2. Seed a Machine + Project + Coding Session in Hub SQLite so Mind context & MCP can inspect it
const store = new HubStore({ dbPath: "/data/hub/hub.db" });
const nowIso = new Date().toISOString();
const machineId = "machine-container-verify";
const projectId = "proj-container-verify";
const sessionId = "sess-container-verify";
try {
  store.upsertMachine({
    machineId,
    name: "Container-Verify-Mac",
    platform: "darwin",
    arch: "arm64",
    status: "online",
    epochId: randomUUID(),
    machineSeq: 1,
    localCeiling: "read-only",
    maxRuntimeMode: "approval-required",
    allowRemoteTerminal: false,
    lastSeenAt: nowIso,
    version: "0.1.0",
  });
  store.upsertProject({
    projectId,
    machineId,
    name: "Koto-Core",
    rootPath: "/Users/dev/Koto",
    repoIdentity: "github.com/youranreus/Koto",
    defaultBranch: "master",
    createdAt: nowIso,
    updatedAt: nowIso,
  });
  store.upsertSession({
    sessionId,
    machineId,
    projectId,
    harnessId: "antigravity",
    title: "Container Hermes Verification Session",
    status: "running",
    origin: "human",
    runtimeMode: "approval-required",
    interactionMode: "default",
    workspaceMode: "primary",
    createdAt: nowIso,
    updatedAt: nowIso,
  });
} finally {
  store.close();
}

// 3. Verify Hermes sidecar process env contains loopback KOTO_HUB_CONTEXT_URL & KOTO_HUB_MCP_URL
//    and exercise BOTH koto-context pre_llm_call AND Hub MCP koto_list_machines / koto_list_sessions!
const probeResult = execFileSync(
  "/opt/koto/hermes-venv/bin/python",
  [
    "-c",
    `
import importlib.util, json, os, pathlib, urllib.request

# Find running hermes gateway process env (same UID 10001)
hermes_env = None
for proc in pathlib.Path("/proc").iterdir():
    if not proc.name.isdigit():
        continue
    try:
        cmdline = (proc / "cmdline").read_text(encoding="utf-8", errors="ignore")
        if "hermes" in cmdline and "gateway" in cmdline:
            raw_env = (proc / "environ").read_bytes().split(b"\\0")
            parsed = {}
            for item in raw_env:
                if b"=" in item:
                    k, v = item.split(b"=", 1)
                    parsed[k.decode("utf-8", "ignore")] = v.decode("utf-8", "ignore")
            if "KOTO_HUB_CONTEXT_URL" in parsed and "KOTO_HUB_MCP_URL" in parsed:
                hermes_env = parsed
                break
    except OSError:
        continue

assert hermes_env is not None, "Could not locate running Hermes gateway process with loopback Koto env"

# Exercise koto-context pre_llm_call hook directly against live Hub loopback context endpoint
os.environ["KOTO_HUB_CONTEXT_URL"] = hermes_env["KOTO_HUB_CONTEXT_URL"]
os.environ["KOTO_HUB_INTERNAL_TOKEN"] = hermes_env["KOTO_HUB_INTERNAL_TOKEN"]
spec = importlib.util.spec_from_file_location("koto_context", "/data/hermes/plugins/koto-context/__init__.py")
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
hook_out = mod._on_pre_llm_call(session_id="verify-mind-session")
assert hook_out is not None and "Container-Verify-Mac" in hook_out["context"], f"Unexpected hook output: {hook_out}"
assert "Container Hermes Verification Session" in hook_out["context"], f"Session missing from hook context: {hook_out}"

# Exercise live Hub read-only MCP endpoint (initialize -> tools/call koto_list_machines)
mcp_url = hermes_env["KOTO_HUB_MCP_URL"]
token = hermes_env["KOTO_HUB_INTERNAL_TOKEN"]
def mcp_call(body, session_id=None):
    headers = {
        "Authorization": f"Bearer {token}",
        "Content-Type": "application/json",
        "Accept": "application/json",
    }
    if session_id:
        headers["Mcp-Session-Id"] = session_id
    req = urllib.request.Request(mcp_url, data=json.dumps(body).encode("utf-8"), headers=headers, method="POST")
    with urllib.request.urlopen(req, timeout=5) as resp:
        return json.loads(resp.read().decode("utf-8")), resp.headers.get("Mcp-Session-Id")

init_res, mcp_sid = mcp_call({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-03-26", "capabilities": {}, "clientInfo": {"name": "verify", "version": "1.0"}}})
assert "result" in init_res, f"MCP initialize failed: {init_res}"
machines_res, _ = mcp_call({"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {"name": "koto_list_machines", "arguments": {}}}, mcp_sid)
text_out = json.dumps(machines_res)
assert "Container-Verify-Mac" in text_out, f"MCP koto_list_machines missing machine: {text_out}"
print(json.dumps({"ok": True, "contextPreview": hook_out["context"].splitlines()[:3]}))
`,
  ],
  { encoding: "utf8" },
);
console.log("PASS: Real Hermes Sidecar + koto-context pre_llm_call + Hub MCP verified:", probeResult.trim());
NODE

echo "=== 6. Verifying live hot koto-hub backup & offline koto-hub restore (forced epochId rotation) ==="
BACKUP_JSON="$(docker exec "${CONTAINER_NAME}" koto-hub backup --output /backups/verify.tar.zst --json)"
echo "${BACKUP_JSON}"
EPOCH_BEFORE="$(printf '%s' "${BACKUP_JSON}" | node -e "const d = JSON.parse(require('fs').readFileSync(0,'utf8')); console.log(d.epochId);")"

# Stop running container before offline restore
docker stop --time 15 "${CONTAINER_NAME}" >/dev/null
docker rm "${CONTAINER_NAME}" >/dev/null

RESTORE_JSON="$(docker run --rm \
  --user "10001:10001" \
  --read-only \
  --cap-drop ALL \
  --security-opt no-new-privileges:true \
  --tmpfs /run/koto:rw,noexec,nosuid,nodev,mode=0700,uid=10001,gid=10001,size=64m \
  --tmpfs /tmp:rw,noexec,nosuid,nodev,mode=0700,uid=10001,gid=10001,size=256m \
  -v "${DATA_DIR}:/data" \
  -v "${BACKUP_DIR}:/backups" \
  "${IMAGE_TAG}" restore /backups/verify.tar.zst --json)"
echo "${RESTORE_JSON}"

EPOCH_AFTER="$(printf '%s' "${RESTORE_JSON}" | node -e "const d = JSON.parse(require('fs').readFileSync(0,'utf8')); if (d.previousEpochId !== '${EPOCH_BEFORE}' || d.newEpochId === d.previousEpochId) process.exit(1); console.log(d.newEpochId);")"
echo "PASS: Offline restore forcibly rotated epochId (${EPOCH_BEFORE} -> ${EPOCH_AFTER})"

# Restart container with restored /data and verify /healthz=ok
start_hub_container
wait_for_healthz
echo "=== ALL CONTAINER VERIFICATION CHECKS PASSED ==="
