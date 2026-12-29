#!/usr/bin/env bash
# Exercise Hub with isolated volumes and no external connectivity.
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
  echo "=== 1. Building Koto Hub image (${IMAGE_TAG}) ==="
  docker build \
    -f "${REPO_ROOT}/deploy/hub/Dockerfile" \
    -t "${IMAGE_TAG}" \
    "${REPO_ROOT}"
fi

# Use Docker named volumes initialized to non-root UID 10001:10001 (mode 0700) so Linux CI
# never hits EPERM trying to chmod host-UID-owned bind mounts as UID 10001.
docker volume create "${DATA_VOLUME}" >/dev/null
docker volume create "${BACKUP_VOLUME}" >/dev/null
docker run --rm --network none \
  --user "0:0" \
  --entrypoint /bin/sh \
  -v "${DATA_VOLUME}:/data" \
  -v "${BACKUP_VOLUME}:/backups" \
  "${IMAGE_TAG}" \
  -c "chown -R 10001:10001 /data /backups && chmod 0700 /data /backups"

start_hub_container() {
  docker run -d --network none \
    --name "${CONTAINER_NAME}" \
    --user "10001:10001" \
    --read-only \
    --cap-drop ALL \
    --security-opt no-new-privileges:true \
    --tmpfs /tmp:rw,noexec,nosuid,nodev,mode=0700,uid=10001,gid=10001,size=256m \
    -v "${DATA_VOLUME}:/data" \
    -v "${BACKUP_VOLUME}:/backups" \
    -e KOTO_PUBLIC_URL=https://hub.verify.local \
    -e KOTO_TRUSTED_PROXIES=127.0.0.1,::1 \
    -e KOTO_HUB_HOST=127.0.0.1 \
    -e KOTO_HUB_PORT=8787 \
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

start_hub_container
wait_for_healthz
docker exec "${CONTAINER_NAME}" sh -ec '
  test "$(id -u)" = 10001
  test ! -w /opt/koto
  test "$(stat -c %a /data/hub)" = 700
  test ! -e /data/hermes
  test ! -e /opt/koto/python
  test ! -e /opt/koto/hermes-venv
  ! command -v hermes
'
docker exec "${CONTAINER_NAME}" koto-hub doctor --json

# Exercise the same Client credentials before backup and after restore.
check_session() {
  docker exec -i "${CONTAINER_NAME}" node --input-type=module - "$1" <<'NODE'
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { WssOutboundAdapter } from "/opt/koto/app/packages/transport/src/index.ts";

const api = "http://127.0.0.1:8787/api/v1";
async function enroll(role) {
  const { code } = JSON.parse(execFileSync("koto-hub", ["enroll", "issue", "--role", role, "--json"]));
  const res = await fetch(api + "/enroll", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code, role, deviceName: "Verify-" + role }),
  });
  assert.equal(res.status, 200);
  return res.json();
}

const adapters = [];
async function connect({role, deviceId, credential}) {
  const adapter = new WssOutboundAdapter({
    url: "ws://127.0.0.1:8787/ws",
    allowInsecureLoopbackWs: true, role, deviceId, token: credential, autoReconnect: false,
  });
  adapters.push(adapter);
  return (await adapter.connect()).createStreamMux();
}

const fixture = "/backups/client.json";
if (process.argv[2] === "seed") {
    const machine = await enroll("machine");
    const machineMux = await connect(machine);
    const createdAt = new Date().toISOString();
    await machineMux.request("hub.machine.sync.hello", {
      machine: {
        machineId: machine.deviceId,
        name: "Work Mac",
        platform: "darwin",
        arch: "arm64",
        status: "online",
        epochId: "m-epoch-1",
        machineSeq: 1,
        localCeiling: "read-only",
        maxRuntimeMode: "auto-accept-edits",
        mindMaxRuntimeMode: "approval-required",
        allowRemoteTerminal: false,
        startedAt: createdAt,
      },
      epochId: "m-epoch-1",
      machineSeq: 1,
      projects: [
        {
          projectId: "proj-1",
          machineId: machine.deviceId,
          name: "Koto",
          rootPath: "/Users/dev/Koto",
          createdAt,
          updatedAt: createdAt,
        },
      ],
      sessions: [
        {
          sessionId: "sess-1",
          machineId: machine.deviceId,
          projectId: "proj-1",
          harnessId: "antigravity",
          title: "Debug Crash",
          cwd: "/Users/dev/Koto",
          status: "idle",
          runtimeMode: "approval-required",
          interactionMode: "default",
          origin: "user",
          sessionSeq: 1,
          queuedTurnCount: 0,
          pendingRuntimeRequestCount: 0,
          harnessLoaded: false,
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
          createdAt,
          updatedAt: createdAt,
          lastActivityAt: createdAt,
        },
      ],
    });

    const client = await enroll("client");
    const upload = await fetch(api + "/attachments", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + client.credential,
        "Content-Type": "text/plain", "X-Koto-Filename": "verify.txt", "X-Koto-Attachment-Source": "paste",
      },
      body: "verify-hub",
    });
    assert.equal(upload.status, 201);
    const { attachment } = await upload.json();
    writeFileSync(fixture, JSON.stringify({client, attachment}), {mode: 0o600});
}
const {client, attachment} = JSON.parse(readFileSync(fixture));
const mux = await connect(client);
const directory = await mux.request("hub.directory.snapshot", {});
assert.equal(directory.machines[0].name, "Work Mac");
assert.equal(directory.projects[0].name, "Koto");
assert.equal(directory.sessions[0].title, "Debug Crash");
const download = await fetch(api + "/attachments/" + attachment.attachmentId, {
  headers: {Authorization: "Bearer " + client.credential},
});
assert.equal(await download.text(), "verify-hub");
for (const adapter of adapters) await adapter.close();
console.log("Verified devices, session and attachment", process.argv[2]);
NODE
}

check_session seed
docker exec "${CONTAINER_NAME}" koto-hub backup --include-attachments --output /backups/verify.tar.zst --json
docker stop --time 75 "${CONTAINER_NAME}" >/dev/null
docker rm "${CONTAINER_NAME}" >/dev/null
docker run --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges:true \
  -v "${DATA_VOLUME}:/data" -v "${BACKUP_VOLUME}:/backups" \
  "${IMAGE_TAG}" restore /backups/verify.tar.zst --json |
  docker run --rm --network none -i "${IMAGE_TAG}" node -e '
    const result = JSON.parse(require("fs").readFileSync(0, "utf8"));
    if (!result.previousEpochId || !result.newEpochId || result.previousEpochId === result.newEpochId) process.exit(1);
    console.log("Verified epoch rotation");
  '
start_hub_container
wait_for_healthz
check_session restored
echo "=== ALL CONTAINER VERIFICATION CHECKS PASSED ==="
