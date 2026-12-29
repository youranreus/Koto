// Run only in an isolated container with a fresh HOME. Uses a local model fixture.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { MindRelay } from "../apps/hub/src/mind-binding.ts";

const home = mkdtempSync(join(tmpdir(), "koto-hermes-"));
const env = { ...process.env, HOME: home, HERMES_HOME: `${home}/.hermes` };
const cli = (...args: string[]) =>
  promisify(execFile)(
    process.execPath,
    [join(import.meta.dirname, "../apps/pa/src/cli.ts"), ...args],
    {
      env,
      timeout: 15000,
    },
  );
const server = createServer(async (req, res) => {
  let raw = "";
  for await (const data of req) raw += data;
  const params = JSON.parse(raw || "{}");
  if (raw.includes("hello-3")) assert(raw.includes("hello-2"));
  const message = { role: "assistant", content: "Koto ok" };
  const reply = { id: "chatcmpl-abc", model: "local", created: 12345 };
  if (params.stream) {
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    for (const choice of [
      { delta: message, finish_reason: null },
      { delta: {}, finish_reason: "stop" },
    ])
      res.write(
        "data: " +
          JSON.stringify({
            ...reply,
            object: "chat.completion.chunk",
            choices: [{ index: 0, ...choice }],
          }) +
          "\n\n",
      );
    res.end("data: [DONE]\n\n");
  } else {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        ...reply,
        object: "chat.completion",
        choices: [{ index: 0, message, finish_reason: "stop" }],
      }),
    );
  }
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const addr = server.address();
assert(addr && typeof addr === "object");
const hub = `http://127.0.0.1:${addr.port}`;
const db = new DatabaseSync(":memory:");
const relay = new MindRelay(db, Date.now, () => {});
let drop = () => {};
server.on("upgrade", (req, socket, head) => {
  assert.equal(req.url, "/mind");
  drop = () => socket.destroy();
  relay.handleUpgrade(req, socket, head);
});
async function until(matches: () => boolean) {
  for (let i = 0; i < 300; i++) {
    if (matches()) return;
    await sleep(100);
  }
  assert.fail("Timed out waiting for Hub");
}
mkdirSync(env.HERMES_HOME);
writeFileSync(
  join(env.HERMES_HOME, "config.yaml"),
  `model:\n  provider: custom\n  default: local\n  base_url: ${hub}/v1\n  api_key: dummy\n`,
);
const profile = process.argv[2];
if (profile) {
  const named = join(env.HERMES_HOME, "profiles", profile);
  mkdirSync(named, { recursive: true });
  copyFileSync(join(env.HERMES_HOME, "config.yaml"), join(named, "config.yaml"));
}
const gateway = spawn("hermes", ["gateway", "run"], { env, stdio: "inherit" });
try {
  for (let i = 0; i < 30; i++) {
    try {
      await cli("doctor");
      break;
    } catch (e) {
      if (i === 29) throw e;
      await sleep(500);
    }
  }
  const { code } = relay.issue();
  await cli(
    "connect",
    "--hub",
    hub,
    "--code",
    code,
    ...(profile ? ["--adapter", "hermes", "--profile", profile] : []),
  );
  try {
    const { sessionId } = relay.getStatus();
    assert(sessionId);
    for (const text of ["hello-2", "hello-3"]) {
      drop();
      await until(() => relay.getStatus().status === "offline");
      if (text === "hello-2") await assert.rejects(cli("serve"), /已在运行/);
      await until(() => relay.getStatus().status === "online");
      relay.sendMindMessage({ sessionId, text });
      await until(() => relay.getMindSession({ sessionId }).messages.at(-1)?.role === "assistant");
      const reply = relay.getMindSession({ sessionId }).messages.at(-1);
      assert.equal(reply?.text, "Koto ok");
      console.log(profile ?? "default", text, reply.text);
    }
    assert.match((await cli("status")).stdout, /在线/);
  } finally {
    await cli("disconnect");
    assert.equal(relay.getStatus().status, "unpaired");
  }
} finally {
  gateway.kill();
  relay.close();
  server.close();
  db.close();
}
