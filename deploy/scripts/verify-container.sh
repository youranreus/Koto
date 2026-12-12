#!/usr/bin/env bash
# Automated single-container All-in-One Hub + real Hermes Sidecar integration verification (#51).
#
# Verifies inside the hardened container (--read-only, non-root UID 10001, 0700 tmpfs /run/koto,
# single /data volume):
#   1. GET /healthz returns strictly zero-fingerprint HTTP 200 "ok".
#   2. All external IM channels and non-loopback Hermes ports are closed/blocked (only Hub's port
#      listens on non-loopback if configured; Hermes listens strictly on 127.0.0.1 + /run/koto/gateway.sock).
#   3. `hermes plugins validate` passes for `koto-context` and `HERMES_MANAGED_DIR/config.yaml`
#      enforces `mcp_servers.koto_hub`, `security.allow_lazy_installs: false`, and IM channel lockdown.
#   4. `koto-hub doctor --json` passes inside the container.
#   5. Real Hermes Sidecar is healthy, `koto-context` pre_llm_call and read-only Hub MCP server
#      accurately reflect an enrolled & synced Machine + Project + Coding Session.
#   6. Live hot `koto-hub backup` + offline `koto-hub restore` (with mandatory epochId rotation)
#      round-trip cleanly inside the container.

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
IMAGE_TAG="${KOTO_HUB_IMAGE:-koto-hub:verify-local}"
BUILD_IMAGE="${KOTO_HUB_BUILD:-1}"
CONTAINER_NAME="koto-hub-verify-$$"
DATA_VOLUME="koto-hub-verify-data-$$"
BACKUP_VOLUME="koto-hub-verify-backups-$$"

cleanup() {
  docker rm -f "${CONTAINER_NAME}" >/dev/null 2>&1 || true
  docker volume rm -f "${DATA_VOLUME}" "${BACKUP_VOLUME}" >/dev/null 2>&1 || true
}
trap cleanup EXIT

if [ "${BUILD_IMAGE}" = "1" ]; then
  echo "=== 1. Building All-in-One Koto Hub image (${IMAGE_TAG}) ==="
  docker build \
    -f "${REPO_ROOT}/deploy/hub/Dockerfile" \
    -t "${IMAGE_TAG}" \
    "${REPO_ROOT}"
fi

# Use Docker named volumes initialized to non-root UID 10001:10001 (mode 0700) so Linux CI
# never hits EPERM trying to chmod host-UID-owned bind mounts as UID 10001.
docker volume create "${DATA_VOLUME}" >/dev/null
docker volume create "${BACKUP_VOLUME}" >/dev/null
docker run --rm \
  --user "0:0" \
  --entrypoint /bin/sh \
  -v "${DATA_VOLUME}:/data" \
  -v "${BACKUP_VOLUME}:/backups" \
  "${IMAGE_TAG}" \
  -c "chown -R 10001:10001 /data /backups && chmod 0700 /data /backups"

start_hub_container() {
  docker run -d \
    --name "${CONTAINER_NAME}" \
    --user "10001:10001" \
    --read-only \
    --cap-drop ALL \
    --security-opt no-new-privileges:true \
    --tmpfs /run/koto:rw,noexec,nosuid,nodev,mode=0700,uid=10001,gid=10001,size=64m \
    --tmpfs /tmp:rw,noexec,nosuid,nodev,mode=0700,uid=10001,gid=10001,size=256m \
    -v "${DATA_VOLUME}:/data" \
    -v "${BACKUP_VOLUME}:/backups" \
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

wait_for_hermes_socket() {
  local attempts=0
  while [ "${attempts}" -lt 45 ]; do
    if docker exec "${CONTAINER_NAME}" /opt/koto/hermes-venv/bin/python -c '
import pathlib, stat, sys
candidates = [pathlib.Path("/run/koto/gateway.sock"), pathlib.Path("/data/hermes/gateway.sock")]
ptr = pathlib.Path("/data/hermes/gateway.sock.path")
if ptr.is_file():
    target = pathlib.Path(ptr.read_text(encoding="utf-8").strip())
    if target.is_absolute():
        candidates.insert(0, target)
for p in candidates:
    if p.exists() and stat.S_ISSOCK(p.stat().st_mode):
        sys.exit(0)
sys.exit(1)
' >/dev/null 2>&1; then
      return 0
    fi
    attempts=$((attempts + 1))
    sleep 1
  done
  echo "ERROR: Hermes sidecar failed to create gateway.sock within 45s" >&2
  docker logs "${CONTAINER_NAME}" >&2 || true
  return 1
}

echo "=== 2. Starting hardened single-container Hub with real Hermes Sidecar ==="
start_hub_container
wait_for_healthz
echo "PASS: GET /healthz returned strictly zero-fingerprint HTTP 200 'ok'"
wait_for_hermes_socket
echo "PASS: Hermes Sidecar control socket is ready"

echo "=== 3. Verifying 3-layer isolation, Hermes managed config, koto-context plugin & loopback lockdown ==="
docker exec "${CONTAINER_NAME}" hermes plugins validate /opt/koto/hermes-plugins/koto-context
docker exec "${CONTAINER_NAME}" hermes plugins validate /data/hermes/plugins/koto-context

docker exec -i "${CONTAINER_NAME}" /opt/koto/hermes-venv/bin/python - <<'PY'
import os, pathlib, stat

def load_yaml_mapping(path: pathlib.Path) -> dict:
    text = path.read_text(encoding="utf-8")
    try:
        import yaml  # type: ignore[import-not-found]
        return yaml.safe_load(text)
    except ModuleNotFoundError:
        try:
            from ruamel.yaml import YAML  # type: ignore[import-not-found]
            return YAML(typ="safe").load(text)
        except ModuleNotFoundError:
            pass
    # Pure stdlib indentation-based YAML subset parser for managed config.yaml
    def strip_comment(s: str) -> str:
        in_q = None
        for i, ch in enumerate(s):
            if in_q:
                if ch == in_q:
                    in_q = None
            elif ch in ("'", '"'):
                in_q = ch
            elif ch == "#" and (i == 0 or s[i - 1] in (" ", "\t")):
                return s[:i].rstrip()
        return s.rstrip()

    def parse_scalar(s: str):
        v = strip_comment(s.strip())
        if v == "true":
            return True
        if v == "false":
            return False
        if v in ("null", "~", ""):
            return None
        if v == "[]":
            return []
        if v == "{}":
            return {}
        if len(v) >= 2 and v[0] == v[-1] and v[0] in ("'", '"'):
            return v[1:-1]
        return v

    tokens = []
    for line in text.splitlines():
        st = line.strip()
        if not st or st.startswith("#"):
            continue
        tokens.append((len(line) - len(line.lstrip(" ")), st))

    def parse_block(idx: int, expected: int):
        if idx >= len(tokens):
            return {}, idx
        if tokens[idx][1].startswith("- "):
            arr = []
            while idx < len(tokens) and tokens[idx][0] == expected and tokens[idx][1].startswith("- "):
                arr.append(parse_scalar(tokens[idx][1][2:]))
                idx += 1
            return arr, idx
        obj = {}
        while idx < len(tokens) and tokens[idx][0] == expected:
            k, rest = tokens[idx][1].split(":", 1)
            k = k.strip()
            rest = strip_comment(rest.strip())
            idx += 1
            if rest:
                obj[k] = parse_scalar(rest)
            elif idx < len(tokens) and tokens[idx][0] > expected:
                obj[k], idx = parse_block(idx, tokens[idx][0])
            else:
                obj[k] = None
        return obj, idx

    parsed, _ = parse_block(0, 0)
    return parsed

# Verify non-root UID 10001
assert os.getuid() == 10001, f"Expected UID 10001, got {os.getuid()}"
assert os.getgid() == 10001, f"Expected GID 10001, got {os.getgid()}"

# Verify /opt/koto is strictly read-only
try:
    pathlib.Path("/opt/koto/write-probe").write_text("nope")
    raise AssertionError("/opt/koto must be read-only!")
except OSError:
    pass

# Verify /data ownership & 0700 permissions
for d in ("/data", "/data/hub", "/data/hermes"):
    st = pathlib.Path(d).stat()
    assert st.st_uid == 10001, f"{d} must be owned by UID 10001, got {st.st_uid}"
    assert (st.st_mode & 0o777) == 0o700, f"{d} must be 0700, got {oct(st.st_mode & 0o777)}"

# Verify HERMES_MANAGED_DIR enforces mcp_servers.koto_hub, allow_lazy_installs: false & disables IM channels
managed_cfg = load_yaml_mapping(pathlib.Path("/opt/koto/hermes-managed/config.yaml"))
assert isinstance(managed_cfg, dict), "Managed config must parse to a YAML mapping"
assert managed_cfg.get("security", {}).get("allow_lazy_installs") is False, (
    "security.allow_lazy_installs must be false"
)
assert managed_cfg.get("webapp", {}).get("enabled") is False, "webapp.enabled must be false"

mcp_koto_hub = managed_cfg.get("mcp_servers", {}).get("koto_hub")
assert isinstance(mcp_koto_hub, dict), "Missing mcp_servers.koto_hub in managed config"
assert mcp_koto_hub.get("url") == "${KOTO_HUB_MCP_URL}", f"Unexpected MCP URL: {mcp_koto_hub}"
assert mcp_koto_hub.get("transport") == "streamable_http", (
    f"Unexpected MCP transport: {mcp_koto_hub}"
)

platforms = managed_cfg.get("platforms", {})
assert isinstance(platforms, dict) and platforms, "Missing platforms lockdown mapping"
for required_platform in ("telegram", "slack", "discord", "whatsapp", "api_server"):
    assert required_platform in platforms, f"Missing managed disable block for {required_platform}"
for name, pcfg in platforms.items():
    assert isinstance(pcfg, dict) and pcfg.get("enabled") is False, (
        f"Platform {name} must have enabled: false in managed config"
    )

# Verify /run/koto tmpfs has 0700 permissions and Hermes control socket is live under /run/koto/ or /data/hermes/
run_dir = pathlib.Path("/run/koto")
assert (run_dir.stat().st_mode & 0o777) == 0o700, "/run/koto must be 0700"
sock_candidates = [run_dir / "gateway.sock", pathlib.Path("/data/hermes/gateway.sock")]
pointer = pathlib.Path("/data/hermes/gateway.sock.path")
if pointer.is_file():
    target = pathlib.Path(pointer.read_text(encoding="utf-8").strip())
    if target.is_absolute():
        sock_candidates.insert(0, target)
sock_path = next((p for p in sock_candidates if p.exists()), None)
assert sock_path is not None, "Missing gateway.sock under /run/koto or /data/hermes"
resolved_sock = str(sock_path.resolve())
assert resolved_sock.startswith("/run/koto/") or resolved_sock.startswith("/data/hermes/"), (
    f"Expected gateway socket under /run/koto/ or /data/hermes/, got {resolved_sock}"
)
assert stat.S_ISSOCK(sock_path.stat().st_mode), f"Not a socket: {sock_path}"
assert (sock_path.parent.stat().st_mode & 0o777) == 0o700, f"Socket parent must be 0700: {sock_path.parent}"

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
print("PASS: 3-layer isolation, managed config, /run/koto gateway.sock, IM lockdown & loopback sockets verified")
PY

echo "=== 4. Running koto-hub doctor inside container ==="
docker exec "${CONTAINER_NAME}" koto-hub doctor --json

echo "=== 5. Verifying real Hermes Sidecar, koto-context pre_llm_call, and Hub MCP read-only tools ==="
docker exec -i "${CONTAINER_NAME}" node --input-type=module - <<'NODE'
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { HubStore } from "/opt/koto/app/apps/hub/src/store.ts";

// 1. Issue client enroll code and enroll via real HTTP /api/v1/enroll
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
    mindMaxRuntimeMode: "approval-required",
    allowRemoteTerminal: false,
    startedAt: nowIso,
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
    cwd: "/Users/dev/Koto",
    branch: "master",
    status: "running",
    origin: "user",
    runtimeMode: "approval-required",
    interactionMode: "default",
    capabilities: {
      resumeSession: true,
      loadSession: true,
      listSessions: true,
      cancelTurn: true,
      steerTurn: false,
      requestPermission: true,
      thinkingStream: true,
      planStream: true,
      diffStream: true,
      imageInput: true,
      embeddedContext: true,
      rewindCheckpoint: false,
    },
    sessionSeq: 1,
    queuedTurnCount: 0,
    pendingRuntimeRequestCount: 0,
    harnessLoaded: false,
    createdAt: nowIso,
    updatedAt: nowIso,
    lastActivityAt: nowIso,
  });
} finally {
  store.close();
}

// 3. Verify Hermes sidecar process env contains loopback KOTO_HUB_CONTEXT_URL & KOTO_HUB_MCP_URL
//    and exercise BOTH koto-context pre_llm_call AND Hub MCP koto_list_machines!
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
opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
def mcp_call(body, session_id=None):
    headers = {
        "Authorization": f"Bearer {token}",
        "Content-Type": "application/json",
        "Accept": "application/json",
    }
    if session_id:
        headers["Mcp-Session-Id"] = session_id
    req = urllib.request.Request(mcp_url, data=json.dumps(body).encode("utf-8"), headers=headers, method="POST")
    with opener.open(req, timeout=5) as resp:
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
  -v "${DATA_VOLUME}:/data" \
  -v "${BACKUP_VOLUME}:/backups" \
  "${IMAGE_TAG}" restore /backups/verify.tar.zst --json)"
echo "${RESTORE_JSON}"

EPOCH_AFTER="$(printf '%s' "${RESTORE_JSON}" | node -e "const d = JSON.parse(require('fs').readFileSync(0,'utf8')); if (d.previousEpochId !== '${EPOCH_BEFORE}' || d.newEpochId === d.previousEpochId) process.exit(1); console.log(d.newEpochId);")"
echo "PASS: Offline restore forcibly rotated epochId (${EPOCH_BEFORE} -> ${EPOCH_AFTER})"

# Restart container with restored /data and verify /healthz=ok
start_hub_container
wait_for_healthz
echo "=== ALL CONTAINER VERIFICATION CHECKS PASSED ==="
