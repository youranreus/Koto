import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { transcript } from "../apps/desktop/src/local.ts";
import { HubDaemon } from "../apps/hub/src/daemon.ts";
import { MachineDaemon } from "../apps/machine/src/daemon.ts";
import { AcpHarnessAdapter } from "../apps/machine/src/harness/acp-adapter.ts";
import { AntigravityHarnessAdapter } from "../apps/machine/src/harness/antigravity-adapter.ts";
import { ClaudeHarnessAdapter } from "../apps/machine/src/harness/claude-adapter.ts";
import { CodexHarnessAdapter } from "../apps/machine/src/harness/codex-adapter.ts";
import { createFakeClaudeSdk } from "../apps/machine/src/harness/fake-claude-sdk.ts";
import { buildStandardApprovalOptions } from "../apps/machine/src/harness/shared.ts";
import { MachineStore } from "../apps/machine/src/store.ts";
import {
  connectLoopback,
  FileLocalStorage,
  LocalClient,
} from "../packages/client-core/src/index.ts";
import {
  type EventFrame,
  hubSessionTranscriptResultSchema,
  sessionCreateResultSchema,
  sessionSnapshotSchema,
  subagentPageSchema,
} from "../packages/protocol/src/index.ts";
import { cleanup, fixture } from "./session-sync-fixture.ts";

async function start() {
  const f = await fixture();
  const clients = await Promise.all(
    [f.b.local, f.remote].map(async (connection, i) => {
      const client = new LocalClient({ storage: new FileLocalStorage(join(f.dir, `viewer${i}`)) });
      cleanup.push(() => client.disconnect());
      await client.connect(connection);
      await client.requestSessions();
      await client.selectSession(f.streamId);
      return client;
    }),
  );
  await f.b.local.request(
    "session.prompt",
    { sessionId: f.streamId, prompt: "timeline" },
    crypto.randomUUID(),
  );
  await expect.poll(() => f.callbacks.has("timeline")).toBe(true);
  const cb = f.callbacks.get("timeline");
  if (!cb) throw Error("missing turn");
  const rows = () =>
    clients.map((c) =>
      transcript(c.snapshot())
        .filter((r) => r.kind === "assistant" || r.id.includes(":tool:"))
        .map((r) => (r.kind === "assistant" ? r.text : r.id.split(":").at(-1))),
    );
  return { f, clients, cb, rows };
}

it("keeps A, B, C in first appearance order on both routes during and after a turn", async () => {
  const { f, cb, rows, clients } = await start();
  cb.onTextDelta("适配", { itemId: "A" });
  cb.onToolCall({ toolCallId: "B", title: "B", status: "in_progress" });
  cb.onTextDelta("器", { itemId: "A" });
  cb.onToolCallUpdate({ toolCallId: "B", status: "completed" });
  cb.onTextDelta("总结", { itemId: "C" });
  const expected = ["适配器", "B", "总结"];
  await expect.poll(rows).toEqual([expected, expected]);
  for (const client of clients) {
    const snapshot = client.snapshot();
    if (!snapshot.draft) throw Error("missing draft");
    const position = snapshot.events.find((e) => e.payload.toolCall)?.seq;
    if (!position) throw Error("missing tool position");
    const draft = {
      ...snapshot.draft,
      toolCalls: [{ toolCallId: "B", title: "B", status: "in_progress" as const, position }],
    };
    expect(
      transcript({ ...snapshot, draft, events: snapshot.events.filter((e) => !e.payload.toolCall) })
        .filter((r) => r.kind === "assistant" || r.id.includes(":tool:"))
        .map((r) => (r.kind === "assistant" ? r.text : r.id.split(":").at(-1))),
    ).toEqual(expected);
  }
  f.done.resolve();
  await expect
    .poll(() =>
      f.b.local
        .request("session.snapshot", { sessionId: f.streamId })
        .then((r) => sessionSnapshotSchema.parse(r).session.status),
    )
    .toBe("idle");
  await expect.poll(rows).toEqual([expected, expected]);
});

const command = (name: string) => ({
  command: process.execPath,
  args: [join(import.meta.dirname, `../apps/machine/src/harness/fake-${name}-server.mjs`)],
});
for (const adapter of [
  new CodexHarnessAdapter(command("codex")),
  new ClaudeHarnessAdapter({ queryFn: createFakeClaudeSdk().queryFn }),
  new AcpHarnessAdapter({ ...command("acp"), harnessId: "acp" }),
  new AntigravityHarnessAdapter(command("acp")),
]) {
  it(`${adapter.harnessId} preserves native messages and only finishes the parent on both paths`, async () => {
    const f = await fixture(undefined, undefined, adapter);
    await f.b.local.request(
      "session.prompt",
      { sessionId: f.streamId, prompt: "TIMELINE_NATIVE" },
      crypto.randomUUID(),
    );
    for (const conn of [f.b.local, f.remote]) {
      await expect
        .poll(
          async () => {
            const snap = sessionSnapshotSchema.parse(
              await conn.request("session.snapshot", { sessionId: f.streamId }),
            );
            return [
              snap.session.status,
              ...snap.recentEvents
                .filter((e) => e.event === "session.assistant_message")
                .map((e) => e.payload.text),
            ];
          },
          { timeout: 3500 },
        )
        .toEqual(["idle", "正文😀", "总结"]);
      expect(
        JSON.stringify(await conn.request("session.snapshot", { sessionId: f.streamId })),
      ).not.toContain("secret");
    }
    if (adapter instanceof ClaudeHarnessAdapter) {
      const page = async (threadId: string) =>
        subagentPageSchema.parse(
          await f.remote.request("session.subagents", { sessionId: f.streamId, threadId }),
        );
      expect(JSON.stringify(await page("child"))).not.toContain("secret nested result");
      expect((await page("nested")).changes).toMatchObject([{ text: "secret nested result" }]);
      await f.b.local.request(
        "session.prompt",
        { sessionId: f.streamId, prompt: "LATE_CHILD" },
        crypto.randomUUID(),
      );
      for (const conn of [f.b.local, f.remote]) {
        const read = async () =>
          JSON.stringify(await conn.request("session.snapshot", { sessionId: f.streamId }));
        await expect.poll(read).toContain("继续");
        expect(await read()).not.toContain("secret");
      }
      expect(f.b.machine.getStore().readChildTimeline(f.streamId, "nested")).toContainEqual(
        expect.objectContaining({
          parentId: "child",
          turnId: f.b.machine.getStore().readChildTimeline(f.streamId, "child")[0]?.turnId,
          event: expect.objectContaining({ summary: "secret late" }),
        }),
      );
    }
    if (adapter.harnessId === "codex") {
      for (const conn of [f.b.local, f.remote]) {
        await expect
          .poll(async () =>
            subagentPageSchema.parse(
              await conn.request("session.subagents", {
                sessionId: f.streamId,
                threadId: "grandchild",
              }),
            ),
          )
          .toMatchObject({
            summary: { parentThreadId: "child", status: "completed" },
            changes: [{ text: "nested" }],
          });
      }
    }
  });
}

it("retires only the old session generation in an isolated copy", async () => {
  const f = await fixture();
  const dbPath = f.b.machine.getStore().dbPath;
  const marker = join(f.b.project, "keep");
  writeFileSync(marker, "unchanged");
  const epoch = f.b.machine.getStore().getEpochId();
  const hubEpoch = f.server.getStore().getEpochId();
  const project = f.b.machine.getStore().listProjects()[0];
  await expect.poll(() => f.server.getStore().listSessions().sessions.length).toBe(2);
  await f.b.machine.shutdown({ drainTimeoutMs: 1000 });
  await f.server.shutdown({ drainTimeoutMs: 1000 });
  const dataDir = join(f.dir, "hub");
  const hubSample = new DatabaseSync(join(dataDir, "hub.db"));
  hubSample.exec("PRAGMA user_version=12");
  hubSample.close();
  const sample = new DatabaseSync(dbPath);
  sample.exec("ALTER TABLE session_turns DROP COLUMN context_window");
  sample.exec("ALTER TABLE coding_sessions DROP COLUMN context_window");
  sample.exec("DROP TABLE subagent_seen; DROP TABLE subagent_changes; DROP TABLE subagents");
  sample.exec("ALTER TABLE coding_sessions DROP COLUMN side_chat_json");
  sample.exec("ALTER TABLE coding_sessions DROP COLUMN inherited_context");
  sample.exec("ALTER TABLE session_turns DROP COLUMN fast_mode");
  sample.exec("ALTER TABLE coding_sessions DROP COLUMN fast_mode");
  sample.exec("ALTER TABLE coding_sessions DROP COLUMN awaiting_title");
  sample.exec("ALTER TABLE projects DROP COLUMN project_instructions; PRAGMA user_version=14");
  sample.close();
  const hub = new HubDaemon({
    dataDir,
    host: "127.0.0.1",
    port: Number(new URL(f.credential.hubUrl).port),
  });
  await hub.start();
  cleanup.push(() => hub.shutdown({ drainTimeoutMs: 1000 }));
  expect(hub.getStore().getEpochId()).not.toBe(hubEpoch);
  expect(hub.getStore().listSessions().sessions).toEqual([]);
  const baseDir = join(f.dir, "source");
  const next = new MachineDaemon({
    baseDir,
    port: 0,
    autoProbeHarnessesOnStart: false,
    shell: "/bin/sh",
    shellCapturer: async () => ({ HOME: baseDir }),
    harnessAdapters: new Map([["codex", new CodexHarnessAdapter(command("codex"))]]),
  });
  const connection = await connectLoopback(await next.start());
  cleanup.push(
    () => next.shutdown({ drainTimeoutMs: 1000 }),
    () => connection.close(),
  );
  await next.waitForHubSynced(5000);
  expect(next.getStore().listSessions()).toEqual([]);
  expect(next.getStore().getEpochId()).not.toBe(epoch);
  expect(next.getStore().listProjects()[0]).toMatchObject(project ?? {});
  const { session } = sessionCreateResultSchema.parse(
    await connection.request(
      "session.create",
      { projectId: project?.projectId, harnessId: "codex", title: "new" },
      crypto.randomUUID(),
    ),
  );
  await expect
    .poll(() =>
      hub
        .getStore()
        .listSessions()
        .sessions.map((s) => s.sessionId),
    )
    .toEqual([session.sessionId]);
  expect(readFileSync(marker, "utf8")).toBe("unchanged");
});

it("retains nested child work separately across a Machine restart", async () => {
  const { f, cb, clients } = await start();
  cb.onChildEvent?.("one", "main", { text: "secret" });
  cb.onChildEvent?.("two", "one", { text: "nested" });
  cb.onTextDelta("总结");
  f.done.resolve();
  await expect
    .poll(() => clients.map((c) => c.snapshot().session?.status))
    .toEqual(["idle", "idle"]);
  for (const c of clients) expect(JSON.stringify(c.snapshot().events)).not.toContain("secret");
  const dbPath = f.b.machine.getStore().dbPath;
  await f.b.machine.shutdown({ drainTimeoutMs: 1000 });
  const next = new MachineStore({ dbPath, machineId: f.b.machineId });
  cleanup.push(() => next.close());
  expect(next.readChildTimeline(f.streamId, "two")).toMatchObject([
    { parentId: "one", event: { text: "nested" } },
  ]);
});

it("keeps concurrent calls, thinking and one actionable child permission in place through cancellation", async () => {
  const { f, cb, clients, rows } = await start();
  cb.onTextDelta("中😀", { itemId: "A" });
  for (const id of ["B", "D"]) cb.onToolCall({ toolCallId: id, title: id, status: "in_progress" });
  cb.onThinkingDelta("思考", { itemId: "A" });
  cb.onChildEvent?.("child", "main", { type: "completed" });
  for (const id of ["D", "B"]) cb.onToolCallUpdate({ toolCallId: id, status: "completed" });
  cb.onTextDelta("文", { itemId: "A" });
  const decision = cb.onPermissionRequest?.({
    harnessSessionId: "child",
    kind: "permission",
    title: "Approval",
    options: buildStandardApprovalOptions(),
  });
  await expect.poll(() => clients.map((c) => c.snapshot().runtimeRequests.length)).toEqual([1, 1]);
  const request = clients[0]?.snapshot().runtimeRequests[0];
  if (!request) throw Error("missing request");
  expect(request.title).toContain("子会话");
  expect(request.requestedSchema?.childOrigin).toEqual({
    threadId: "child",
    label: "child",
    actionTitle: "Approval",
  });
  const answers = await Promise.allSettled(
    [f.remote, f.b.local].map((c) =>
      c.request(
        "session.runtime_request.respond",
        { sessionId: f.streamId, requestId: request.requestId, decision: "decline" },
        crypto.randomUUID(),
      ),
    ),
  );
  expect(answers.filter((a) => a.status === "fulfilled")).toHaveLength(1);
  await decision;
  const expected = ["中😀文", "B", "D"];
  await expect.poll(rows).toEqual([expected, expected]);
  await expect
    .poll(() =>
      clients.map((c) =>
        transcript(c.snapshot())
          .filter(
            (r) => r.kind === "assistant" || r.id.includes(":tool:") || r.title === "思考过程",
          )
          .map((r) => (r.kind === "assistant" ? r.text : r.id.split(":").at(-1))),
      ),
    )
    .toEqual([
      ["中😀文", "B", "D", "A"],
      ["中😀文", "B", "D", "A"],
    ]);
  await f.remote.request(
    "session.cancel",
    { sessionId: f.streamId, turnId: request.turnId },
    crypto.randomUUID(),
  );
  await expect
    .poll(() =>
      clients.every((c) => c.snapshot().events.some((e) => e.event === "session.turn.cancelled")),
    )
    .toBe(true);
  await Promise.all(clients.map((c) => c.refreshSession()));
  expect(rows()).toEqual([expected, expected]);
});

it("restores first positions from single-event Hub pages and a restarted Machine", {
  timeout: 20000,
}, async () => {
  const { f, cb, clients } = await start();
  cb.onTextDelta("适配", { itemId: "A" });
  cb.onToolCall({ toolCallId: "B", title: "B", status: "in_progress" });
  cb.onTextDelta("器", { itemId: "A" });
  cb.onToolCallUpdate({ toolCallId: "B", status: "completed" });
  cb.onTextDelta("总结", { itemId: "C" });
  f.done.resolve();
  await expect
    .poll(() =>
      clients.every((c) => c.snapshot().events.some((e) => e.event === "session.turn.completed")),
    )
    .toBe(true);
  const page = async (afterSeq: number) =>
    hubSessionTranscriptResultSchema.parse(
      await f.auth.services?.request("hub.session.transcript", {
        sessionId: f.streamId,
        afterSeq,
        limit: 1,
      }),
    );
  const count = clients[0]?.snapshot().events.length ?? 0;
  await expect.poll(async () => (await page(0)).totalCount, { timeout: 5000 }).toBe(count);
  const history: EventFrame[] = [];
  for (let i = 0; i < count; i++) {
    const entry = (await page(i)).entries[0];
    if (!entry) throw Error("incomplete page");
    expect(entry.sessionSeq).toBe(i + 1);
    history.push({
      ...entry,
      type: "event",
      channel: `session:${f.streamId}`,
      seq: entry.sessionSeq,
    });
  }
  const display = (events: EventFrame[]) =>
    transcript({ events, draft: undefined, pending: undefined })
      .filter((r) => r.kind === "assistant" || r.id.includes(":tool:"))
      .map((r) => (r.kind === "assistant" ? r.text : "B"));
  expect(display(history)).toEqual(["适配器", "B", "总结"]);
  await f.b.machine.shutdown({ drainTimeoutMs: 1000 });
  const baseDir = join(f.dir, "source");
  const next = new MachineDaemon({
    baseDir,
    port: 0,
    autoProbeHarnessesOnStart: false,
    shell: "/bin/sh",
    shellCapturer: async () => ({ HOME: baseDir }),
  });
  const connection = await connectLoopback(await next.start());
  cleanup.push(
    () => next.shutdown({ drainTimeoutMs: 1000 }),
    () => connection.close(),
  );
  const snap = sessionSnapshotSchema.parse(
    await connection.request("session.snapshot", { sessionId: f.streamId }),
  );
  expect(display(snap.recentEvents)).toEqual(["适配器", "B", "总结"]);
});

it("does not restore selected sessions or cursors from an old desktop profile", async () => {
  const { f } = await start();
  const path = join(f.dir, "viewer0", "local.json");
  const old = JSON.parse(readFileSync(path, "utf8"));
  delete old.timelineVersion;
  writeFileSync(path, JSON.stringify(old));
  const restored = new LocalClient({ storage: new FileLocalStorage(join(f.dir, "viewer0")) });
  expect(restored.snapshot().project?.rootPath).toBe(f.b.project);
  expect(restored.snapshot().session).toBeUndefined();
});

it("preserves a corrected partial reply and closes unfinished tools on failure", async () => {
  const { f, cb, clients, rows } = await start();
  cb.onTextDelta("中😀", { itemId: "A" });
  cb.onToolCall({ toolCallId: "B", title: "B", status: "in_progress" });
  cb.onTextDelta("修订😀", { itemId: "A", replace: true });
  f.failure.reject(new Error("fixture failure"));
  await expect
    .poll(() => clients.map((c) => c.snapshot().session?.status))
    .toEqual(["failed", "failed"]);
  await Promise.all(clients.map((c) => c.refreshSession(true)));
  expect(rows()).toEqual([
    ["修订😀", "B"],
    ["修订😀", "B"],
  ]);
  for (const c of clients)
    expect(c.snapshot().events.findLast((e) => e.payload.toolCall)?.payload.toolCall).toMatchObject(
      { status: "failed" },
    );
});

it("keeps a plan at its first position when content changes after another message", async () => {
  const { cb, clients } = await start();
  cb.onPlanUpdate?.({ explanation: "first", steps: [] });
  cb.onTextDelta("reply");
  cb.onPlanUpdate?.({ explanation: "updated", steps: [] });
  for (const client of clients) {
    await expect
      .poll(() => client.snapshot().events.filter((e) => e.event === "session.plan.updated").length)
      .toBe(2);
    await expect
      .poll(() =>
        transcript(client.snapshot())
          .filter((r) => r.kind === "assistant" || r.title === "计划")
          .map((r) => r.text),
      )
      .toEqual(["updated", "reply"]);
    const [first, second] = client
      .snapshot()
      .events.filter((e) => e.event === "session.plan.updated");
    expect(first?.payload.itemId).toBeTruthy();
    expect(second?.payload).toMatchObject({
      itemId: first?.payload.itemId,
      afterSeq: first?.seq,
      explanation: "updated",
    });
  }
});

it("reopens nested tasks independently on direct and Hub routes without replaying parent text", async () => {
  const { f, clients, cb, rows } = await start();
  const emit = (thread: string, parent: string, delta: string) =>
    cb.onChildEvent?.(thread, parent, {
      method: "item/agentMessage/delta",
      params: { itemId: "A", delta },
    });
  cb.onTextDelta("main", { itemId: "A" });
  emit("a", "root", "first");
  emit("b", "a", "nested");
  const readers = clients.map((c) => c.subagents(f.streamId));
  for (const r of readers) {
    expect(await r.list()).toMatchObject([
      { threadId: "a" },
      { parentThreadId: "a", threadId: "b" },
    ]);
    expect((await r.detail("a")).items).toMatchObject([
      { text: "first" },
      { kind: "child", threadId: "b" },
    ]);
  }
  emit("a", "root", " second");
  cb.onChildEvent?.("b", "a", { method: "turn/completed", params: { turn: { status: "failed" } } });
  for (const r of readers) {
    expect((await r.detail("a")).items[0]?.text).toBe("first second");
    expect(await r.detail("b")).toMatchObject({
      summary: { status: "failed" },
      items: [{ text: "nested" }],
    });
  }
  await expect.poll(rows).toEqual([["main"], ["main"]]);
  f.done.resolve();
});

it.each([true, false])(
  "keeps distinct messages and shows the Codex result once, summary first %s",
  async (first) => {
    const { f, clients, cb } = await start();
    const send = (item: object) =>
      cb.onChildEvent?.("a", "root", {
        method: "item/completed",
        params: { threadId: "root", item },
      });
    const summary = () =>
      send({
        type: "collabAgentToolCall",
        receiverThreadIds: ["a"],
        agentsStates: { a: { status: "completed", message: "done" } },
      });
    if (first) summary();
    for (const id of ["one", "two"]) send({ id, type: "agentMessage", text: "done" });
    if (!first) summary();
    for (const c of clients)
      expect((await c.subagents(f.streamId).detail("a")).items.map((i) => i.id)).toEqual([
        "text:one",
        "text:two",
      ]);
    f.done.resolve();
  },
);

it("exposes the delegated prompt, reasoning, tool results and final replacement once", async () => {
  const { f, clients, cb } = await start();
  const send = (method: string, params: object) =>
    cb.onChildEvent?.("a", "root", { method, params });
  send("item/started", {
    threadId: "root",
    item: { type: "collabAgentToolCall", receiverThreadIds: ["a"], prompt: "Read file" },
  });
  send("item/reasoning/summaryTextDelta", { itemId: "x", delta: "plan" });
  send("item/completed", {
    item: { id: "y", type: "commandExecution", command: "ls", aggregatedOutput: "known" },
  });
  send("item/agentMessage/delta", { itemId: "z", delta: "draft" });
  for (let i = 0; i < 2; i++)
    send("item/completed", { item: { id: "z", type: "agentMessage", text: "final" } });
  send("turn/completed", { turn: { status: "completed" } });
  for (const c of clients) {
    expect(await c.subagents(f.streamId).detail("a")).toMatchObject({
      summary: { title: "Read file", status: "completed" },
      description: "Read file",
      items: [
        { kind: "thinking", text: "plan" },
        { kind: "tool", title: "执行命令", text: "ls\nknown" },
        { kind: "text", text: "final" },
      ],
    });
  }
  f.done.resolve();
});

it("keeps concurrent Claude, Cursor and ACP records with identical message ids independent", async () => {
  const { f, clients, cb } = await start();
  const emit = (id: string, event: object) => cb.onChildEvent?.(id, "root", event);
  emit("c", {
    type: "tool_use",
    name: "Agent",
    input: { description: "Inspect", prompt: "Find errors" },
  });
  emit("c", { type: "stream_event", event: { type: "message_start", message: { id: "A" } } });
  emit("c", {
    type: "stream_event",
    event: {
      type: "content_block_delta",
      index: 0,
      delta: { type: "text_delta", text: "partial" },
    },
  });
  emit("x", { type: "text-delta", text: "Cursor" });
  for (const text of ["Inspect ", "dependencies"]) {
    emit("p", { sessionUpdate: "user_message_chunk", content: { type: "text", text } });
  }
  emit("p", {
    sessionUpdate: "agent_message_chunk",
    messageId: "A",
    content: { type: "text", text: "ACP" },
  });
  emit("c", {
    type: "assistant",
    message: { id: "A", content: [{ type: "text", text: "Claude" }] },
  });
  emit("c", { type: "system", subtype: "task_notification", status: "completed", summary: "Done" });
  for (const c of clients) {
    const r = c.subagents(f.streamId);
    expect(await r.detail("c")).toMatchObject({
      description: "Find errors",
      summary: { title: "Inspect", status: "completed" },
      items: [{ text: "Claude" }, { text: "Done" }],
    });
    expect((await r.detail("x")).items).toMatchObject([{ text: "Cursor" }]);
    expect(await r.detail("p")).toMatchObject({
      description: "Inspect dependencies",
      items: [{ text: "ACP" }],
    });
  }
  f.done.resolve();
});

it("links a grandchild that arrives before its parent without another child event", async () => {
  const { f, clients, cb } = await start();
  cb.onChildEvent?.("grand", "parent", { type: "text-delta", text: "early" });
  cb.onChildEvent?.("parent", "root", { type: "text-delta", text: "late" });
  for (const c of clients) {
    const r = c.subagents(f.streamId);
    expect((await r.detail("grand")).summary.parentThreadId).toBe("parent");
    expect((await r.detail("parent")).items.filter((i) => i.kind === "child")).toMatchObject([
      { threadId: "grand" },
    ]);
  }
  f.done.resolve();
});

it("repairs a delayed delegation and ignores stale deltas after the authoritative message", async () => {
  const { f, clients, cb } = await start();
  const emit = (thread: string, parent: string, method: string, params: object) =>
    cb.onChildEvent?.(thread, parent, { method, params });
  emit("child", "root", "item/agentMessage/delta", { itemId: "A", delta: "draft" });
  emit("parent", "root", "turn/started", {});
  emit("parent", "root", "item/completed", {
    item: { type: "userMessage", content: [{ type: "text", text: "检查依赖\n详细要求" }] },
  });
  emit("parent", "root", "item/completed", {
    threadId: "parent",
    item: { type: "collabAgentToolCall", receiverThreadIds: ["child"], prompt: "test" },
  });
  emit("child", "parent", "item/completed", {
    item: { id: "A", type: "agentMessage", text: "done" },
  });
  emit("child", "parent", "item/agentMessage/delta", { itemId: "A", delta: "draft" });
  for (const c of clients) {
    const r = c.subagents(f.streamId);
    expect(await r.detail("child")).toMatchObject({
      summary: { parentThreadId: "parent", title: "test" },
      items: [{ text: "done" }],
    });
    expect(await r.detail("parent")).toMatchObject({
      summary: { title: "检查依赖" },
      description: "检查依赖\n详细要求",
      items: [{ threadId: "child" }],
    });
  }
  f.done.resolve();
});

it("pages a large Unicode result, resets a stale epoch and sends no body after catch-up", async () => {
  const { f, cb, clients } = await start();
  const text = "中😀".repeat(55000);
  cb.onChildEvent?.("a", "root", {
    method: "item/completed",
    params: { item: { id: "A", type: "agentMessage", text } },
  });
  const query = { sessionId: f.streamId, threadId: "a" };
  const read = async (epochId: string, after: number) =>
    subagentPageSchema.parse(
      await f.remote.request("session.subagents", { ...query, epochId, after }),
    );
  const first = await read("retired", 1);
  expect(first.after).toBe(0);
  expect(first.more).toBe(true);
  const client = clients[1];
  if (!client) throw Error("missing client");
  const reader = client.subagents(f.streamId);
  const [a, b] = await Promise.all([reader.detail("a"), reader.detail("a")]);
  expect(a.items[0]?.text === text && b.items[0]?.text === text).toBe(true);
  let page = first;
  while (page.more) page = await read(page.epochId, page.cursor);
  expect((await read(page.epochId, page.cursor)).changes).toEqual([]);
  f.done.resolve();
});

it("isolates the same nested thread and item ids in the parent and two hidden side chats", async () => {
  const { f, clients } = await start();
  const main = clients[1];
  if (!main) throw Error("missing Hub viewer");
  const open = (key: string) =>
    main.openSideChat(f.streamId, key, new FileLocalStorage(join(f.dir, key)));
  const branches = [];
  for (const key of ["alpha", "beta"]) {
    const view = await open(key);
    const { sessionId } = await view.client.createSession({ prompt: key });
    branches.push({ key, sessionId, view });
  }
  await expect.poll(() => f.callbacks.size).toBe(3);
  const emit = (key: string, marker: string) => {
    const cb = [...f.callbacks].find(([prompt]) => prompt.endsWith(key))?.[1];
    if (!cb) throw Error("missing callback");
    for (const [id, parent] of [
      ["a", "root"],
      ["b", "a"],
    ] as const) {
      cb.onChildEvent?.(id, parent, {
        method: "item/agentMessage/delta",
        params: { itemId: "A", delta: marker + id },
      });
    }
  };
  emit("timeline", "P");
  for (const { view, key } of branches) {
    emit(key, key);
    view.release();
    emit(key, "hidden");
  }
  for (const { key, sessionId } of branches.reverse()) {
    // The workbench releases the side transcript before opening its child tab.
    const tab = main.subagents(f.streamId, sessionId);
    expect((await tab.detail("b")).items).toMatchObject([{ text: `${key}bhiddenb` }]);
    const view = await open(key);
    const r = view.client.subagents(sessionId);
    expect((await r.detail("b")).items).toMatchObject([{ text: `${key}bhiddenb` }]);
    expect((await r.detail("a")).items).toMatchObject([
      { text: `${key}ahiddena` },
      { threadId: "b" },
    ]);
    view.release();
  }
  expect((await main.subagents(f.streamId).detail("b")).items).toMatchObject([{ text: "Pb" }]);
  f.done.resolve();
});
