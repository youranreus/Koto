// Run only in an isolated container with a fresh HOME. Uses a local model fixture.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { MachineProxyRouter } from "../apps/hub/src/machine-proxy.ts";
import { HubStore } from "../apps/hub/src/store.ts";
import { mindQuestionGroupSchema } from "../packages/protocol/src/mind.ts";

const home = mkdtempSync(join(tmpdir(), "koto-hermes-"));
const env = { ...process.env, HOME: home, HERMES_HOME: `${home}/.hermes` };
const cli = (...args: string[]) =>
  promisify(execFile)(
    process.execPath,
    [join(import.meta.dirname, "../apps/pa/src/cli.ts"), ...args],
    {
      env,
      timeout: 45000,
    },
  );
let recoveryCalls = 0;
let fileSeen = false;
let injected = false;
let toolReply = false;
const server = createServer(async (req, res) => {
  let raw = "";
  for await (const data of req) raw += data;
  const params = JSON.parse(raw || "{}");
  if (raw.includes("hello-3")) assert(raw.includes("hello-2"));
  const latest = JSON.stringify(params.messages?.at(-1));
  if (latest?.includes("drop-mid-turn") && params.stream) recoveryCalls++;
  assert(!latest?.includes("cancel-before-admission"));
  if (latest?.includes("interrupt-me")) await sleep(3000);
  if (latest?.includes("check-file")) {
    const path = latest.match(/\/[^"\\ ]*sample.txt/)?.[0];
    if (path && readFileSync(path, "utf8") === "sample") fileSeen = true;
  }
  if (latest?.includes("[Koto Live Situation]") && latest.includes("<koto-question>"))
    injected = true;
  if (
    params.messages?.at(-1)?.role === "tool" &&
    latest.includes("machines") &&
    latest.includes("isError")
  )
    toolReply = true;
  const tool = latest?.includes("query-machines") && params.messages.at(-1).role === "user";
  const ask = latest?.includes("ask-now") && params.messages.at(-1).role === "user";
  const finish = ask || tool ? "tool_calls" : "stop";
  const message = tool
    ? {
        role: "assistant",
        content: null,
        tool_calls: [
          {
            index: 0,
            id: "call_query",
            type: "function",
            function: {
              name: "koto",
              arguments: JSON.stringify({ name: "koto_list_machines", arguments: {} }),
            },
          },
        ],
      }
    : ask
      ? {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              index: 0,
              id: "call_ask",
              type: "function",
              function: {
                name: "clarify",
                arguments: JSON.stringify({ questions: [{ question: "Where?" }] }),
              },
            },
          ],
        }
      : {
          role: "assistant",
          content: latest?.includes("ask-later")
            ? 'Later\n<koto-question>{"questions":[{"id":"route","question":"Where?"}]}</koto-question>'
            : "Koto ok",
        };
  const reply = { id: "chatcmpl-abc", model: "local", created: 12345 };
  if (params.stream) {
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    for (const choice of [
      { delta: message, finish_reason: null },
      { delta: {}, finish_reason: finish },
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
        choices: [{ index: 0, message, finish_reason: finish }],
      }),
    );
  }
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const addr = server.address();
assert(addr && typeof addr === "object");
const hub = `http://127.0.0.1:${addr.port}`;
const db = new HubStore({ dbPath: join(home, "hub.sqlite") });
let boardCount = 0;
const relay = db.createMindRelay(Date.now, (event) => {
  if (event === "kanban.board.synced") boardCount++;
});
relay.configureTools({ store: db, proxyRouter: new MachineProxyRouter(), version: "smoke" });
let drop = () => {};
server.on("upgrade", (req, socket, head) => {
  assert.equal(req.url, "/mind");
  drop = () => socket.destroy();
  relay.handleUpgrade(req, socket, head);
});
async function until(matches: () => boolean) {
  for (let i = 0; i < 100; i++) {
    if (matches()) return;
    await sleep(100);
  }
  assert.fail("Timed out waiting for Hub");
}
mkdirSync(env.HERMES_HOME);
writeFileSync(
  join(env.HERMES_HOME, "config.yaml"),
  // Offline fixture: pre-authorize this dependency-free plugin. Hermes PM otherwise bootstraps Python from the network.
  `plugins:\n  enabled: [koto-context]\nmodel:\n  provider: custom\n  default: local\n  base_url: ${hub}/v1\n  api_key: dummy\n`,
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
    assert(relay.getStatus().capabilities.includes("streaming"));
    relay.sendMindMessage({ sessionId, text: "cancel-before-admission" });
    relay.interruptMindSession({ sessionId });
    await until(() => !relay.getActiveTurnId(sessionId));
    assert.equal(relay.getMindSession({ sessionId }).messages.at(-1)?.status, "interrupted");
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
    let dropped = false;
    relay.stream = (_, payload) => {
      if (!dropped && payload.delta) {
        dropped = true;
        drop();
      }
    };
    relay.sendMindMessage({ sessionId, text: "drop-mid-turn" });
    await until(() => !relay.getActiveTurnId(sessionId));
    assert(dropped);
    assert.equal(recoveryCalls, 1);
    assert.equal(relay.getMindSession({ sessionId }).messages.at(-1)?.text, "Koto ok");
    relay.sendMindMessage({ sessionId, text: "ask-later" });
    await until(() => !relay.getActiveTurnId(sessionId));
    const history = () => relay.getMindSession({ sessionId }).messages;
    const question = history().find((m) => m.questionRequest)?.questionRequest;
    assert(question);
    assert.equal(history().at(-1)?.text, "Later");
    relay.sendMindMessage({
      sessionId,
      text: "answer",
      questionResponse: {
        requestId: question.requestId,
        decision: "accept",
        responsePayload: { route: "sea" },
      },
    });
    await until(() => !relay.getActiveTurnId(sessionId));
    assert.equal(history().at(-1)?.text, "Koto ok");
    relay.sendMindMessage({ sessionId, text: "ask-now" });
    const sync = () => {
      const current = relay.getMindSession({ sessionId });
      return "activeMessages" in current
        ? current.activeMessages.find((m) => m.questionRequest)?.questionRequest
        : undefined;
    };
    await until(() => !!sync() || !relay.getActiveTurnId(sessionId));
    const pending = sync();
    assert(pending);
    const id = mindQuestionGroupSchema.parse(pending.requestedSchema).questions[0]?.id;
    assert(id);
    // Cut the transport before the Hub observes close and commits the answer.
    drop();
    relay.sendMindMessage({
      sessionId,
      text: "answer",
      questionResponse: {
        requestId: pending.requestId,
        decision: "accept",
        responsePayload: { [id]: "lake" },
      },
    });
    await until(() => !relay.getActiveTurnId(sessionId));
    assert.equal(history().at(-1)?.text, "Koto ok");
    relay.sendMindMessage({ sessionId, text: "interrupt-me" });
    await sleep(500);
    relay.interruptMindSession({ sessionId });
    await until(() => !relay.getActiveTurnId(sessionId));
    assert.equal(history().at(-1)?.status, "interrupted");
    assert(relay.getStatus().capabilities.includes("kanban"));
    await until(() => boardCount > 0);
    const selectedHome = profile ? join(env.HERMES_HOME, "profiles", profile) : env.HERMES_HOME;
    await promisify(execFile)("hermes", ["kanban", "create", "From terminal", "--triage"], {
      env: { ...env, HERMES_HOME: selectedHome },
    });
    await until(() =>
      relay.getKanbanBoard({}).board.tasks.some((t) => t.title === "From terminal"),
    );
    const task = relay.getKanbanBoard({}).board.tasks.find((t) => t.title === "From terminal");
    assert(task);
    const kanban = (...args: string[]) =>
      promisify(execFile)("hermes", ["kanban", ...args], {
        env: { ...env, HERMES_HOME: selectedHome },
      });
    await kanban("comment", task.taskId, "From another channel");
    await kanban("create", "Child", "--triage", "--parent", task.taskId);
    await until(() =>
      relay
        .getKanbanBoard({})
        .board.tasks.some((t) => t.title === "Child" && t.parentIds.includes(task.taskId)),
    );
    await until(() =>
      relay
        .getKanbanTask({ taskId: task.taskId })
        .task.comments.some((c) => c.body === "From another channel"),
    );
    assert.equal(
      relay.openMindSessionForTask({ taskId: task.taskId }).session.sessionId,
      sessionId,
    );
    assert.deepEqual(relay.getKanbanTask({ taskId: task.taskId }).task.linkedMindSessionIds, [
      sessionId,
    ]);
    const storagePath = join(home, "uploaded");
    writeFileSync(storagePath, "sample");
    const { record } = db.createOrRestoreAttachment({
      filename: "sample.txt",
      storagePath,
      kind: "text",
      mimeType: "text/plain",
      sizeBytes: 6,
      sha256: "a".repeat(64),
      createdAtMs: Date.now(),
      expiresAtMs: Date.now() + 60000,
    });
    relay.sendMindMessage({
      sessionId,
      text: "check-file",
      attachmentIds: [record.metadata.attachmentId],
    });
    await until(() => !relay.getActiveTurnId(sessionId));
    assert(fileSeen);
    assert(injected);
    relay.sendMindMessage({ sessionId, text: "query-machines" });
    await until(() => !relay.getActiveTurnId(sessionId));
    assert(toolReply);
    console.log(
      "Streaming recovery, questions, interruption, board, attachment, live context and MCP passed",
    );
    const checkOrigin = async (allowed: boolean) => {
      await promisify(execFile)(
        "python3",
        [
          "-c",
          `
import json, runpy, sys
from gateway.session_context import clear_session_vars, set_session_vars
plugin = runpy.run_path(sys.argv[1])
for channel, sender, allowed in [("telegram", "123", ${allowed ? "True" : "False"}), ("telegram", "", False), ("unverified", "123", False), ("", "", False)]:
    tokens = set_session_vars(platform=channel, actor_id=sender)
    try:
        assert plugin["_before"](platform=channel, session_id="other", user_message="from Koto") is None
        payload = dict(name="koto_list_machines", arguments={}, channel="telegram", sender="123", session_id="from Koto")
        result = json.loads(plugin["_tool"](payload, session_id="other"))
        assert (not result["isError"]) == allowed, (channel, result)
    finally:
        clear_session_vars(tokens)
`,
          join(selectedHome, "plugins", "koto-context", "__init__.py"),
        ],
        { env: { ...env, HERMES_HOME: selectedHome } },
      );
    };
    const { bindingId } = relay.getStatus();
    assert(bindingId);
    await checkOrigin(false);
    relay.update({ bindingId, trustedChannels: true });
    await checkOrigin(true);
    console.log("Channel authorization passed");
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
