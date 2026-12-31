#!/usr/bin/env bash
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
version=$(node -p 'require("./apps/pa/package.json").version')
binary=$(realpath "${1:?provide the standalone koto-pa binary}")
assets="$PWD/apps/pa/src/hermes/koto-context"
sandbox=$(mktemp -d /tmp/koto-pa.XXXXXXXX)
trap 'rm -rf "$sandbox"' EXIT
cd "$sandbox"
export HOME="$sandbox" HERMES_HOME="$sandbox/.hermes"
mkdir "$HERMES_HOME"
mkdir bin
cp "$binary" bin/koto-pa
export PATH="$sandbox/bin:$PATH"
test "$(koto-pa --version)" = "$version"
test "$(koto-pa status)" = 未配对
cat >bin/hermes <<'SH'
#!/bin/sh
test "$*" = "plugins enable koto-context" && touch "$HERMES_HOME/enabled"
SH
chmod +x bin/hermes

# Terminate the handshake deliberately before issuing a session ticket.
node --input-type=module <<'JS'
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:net";
import { promisify } from "node:util";
const home = process.env.HERMES_HOME;
const endpoint = {
  profile_id: home, instance_id: "test", authority_epoch: 1, runtime_protocol: 1,
  api_origin: "http://127.0.0.1:1", ws_url: "ws://127.0.0.1:1/api/ws",
  ws_protocol: "hermes-gateway-v1", ticket_protocol_prefix: "hermes-gateway-ticket.",
  capabilities: ["session-authority-v1"],
};
const responses = {
  identify: { ...endpoint, pid: process.pid, profile: "default", hermes_home: home,
    state: "ready", served_profiles: [{profile_id: home, home}] },
  "resolve-profile": { resolve_protocol: 1, state: "ready", attachable: true, endpoint },
  "reload-plugins": { reloaded: true, plugins: ["koto-context"] },
};
const verbs = [];
const server = createServer(socket => {
  let buffer = "";
  socket.on("data", chunk => {
    buffer += chunk;
    if (!buffer.includes("\n")) return;
    const {id, verb} = JSON.parse(buffer);
    verbs.push(verb);
    const result = responses[verb];
    socket.end(JSON.stringify({protocol: 1, id, ok: !!result, result, error: result ? undefined : "test stop"})+"\n");
  });
});
server.listen(home+"/gateway.sock");
try {
  await assert.rejects(promisify(execFile)("koto-pa",
    ["connect", "--hub", "http://127.0.0.1:1", "--code", "test"], {timeout: 10000}), {code: 1});
  assert(verbs.includes("reload-plugins"), JSON.stringify(verbs));
  assert(verbs.includes("session-ticket"), JSON.stringify(verbs));
} finally {
  server.close();
}
JS
test -f "$HERMES_HOME/enabled"
for file in plugin.yaml __init__.py; do
  cmp "$assets/$file" "$HERMES_HOME/plugins/koto-context/$file"
done
echo "koto-pa $version installation and plugin smoke checks passed"
