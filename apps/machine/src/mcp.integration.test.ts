import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { subagentPageSchema } from "@koto/protocol";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { expect, it, onTestFinished } from "vitest";
import type { HarnessAdapter } from "./harness/adapter.ts";
import { CodexHarnessAdapter } from "./harness/codex-adapter.ts";
import { CursorHarnessAdapter } from "./harness/cursor-adapter.ts";
import { createFakeCursorSdk } from "./harness/fake-cursor-sdk.ts";
import { SessionManager } from "./session-manager.ts";
import { MachineStore } from "./store.ts";

it("limits the live MCP connection to the project during a Mind turn and retires it on settle", async () => {
  const store = new MachineStore({ machineId: "local", dbPath: ":memory:" });
  const a = store.registerProject({ name: "A", rootPath: process.cwd() }).project;
  const b = store.registerProject({ name: "B", rootPath: "/other" }).project;
  const capabilities = new CodexHarnessAdapter().getDefaultCapabilities();
  const other = store.createSession({
    projectId: b.projectId,
    cwd: b.rootPath,
    title: "Retry",
    harnessId: "codex",
    runtimeMode: "approval-required",
    interactionMode: "default",
    origin: "user",
    capabilities,
  }).session;
  store.appendSessionEvent(other.sessionId, "session.assistant_message", { text: "Use backoff" });
  store.updateSession(other.sessionId, { status: "settled" });

  const client = new Client({ name: "test", version: "1" });
  const search = { name: "koto_session_search", arguments: { query: "backoff" } };
  const read = (sessionId: string) =>
    client.callTool({ name: "koto_session_read", arguments: { sessionId } });
  async function query(sessionId: string) {
    return {
      tools: (await client.listTools()).tools.map((tool) => tool.name),
      matches: (await client.callTool(search)).structuredContent,
      other: await read(other.sessionId),
      own: (await read(sessionId)).structuredContent,
    };
  }

  const results: Awaited<ReturnType<typeof query>>[] = [];
  const modes: string[] = [];
  const instructions: (string | undefined)[] = [];
  let mindLimit: "full-access" | "approval-required" = "full-access";
  const adapter: HarnessAdapter = {
    harnessId: "codex",
    getDefaultCapabilities: () => capabilities,
    async createSession({ sessionId }) {
      return { harnessId: "codex", harnessSessionId: sessionId, capabilities };
    },
    async resumeSession(input) {
      return this.createSession(input);
    },
    async prompt({ sessionId, kotoMcp, runtimeMode, runtimeContext }, callbacks) {
      instructions.push(runtimeContext?.projectInstructions);
      modes.push(runtimeMode);
      if (kotoMcp && results.length === 0) await client.connect(new StdioClientTransport(kotoMcp));
      if (client.transport) results.push(await query(sessionId));
      callbacks.onTextDelta("ok");
      return { stopReason: "end_turn" };
    },
    isSessionLoaded: () => true,
    async cancel() {},
    async unloadSession() {},
    async dispose() {},
  };
  let turn: Promise<unknown> | undefined;
  const manager = new SessionManager({
    store,
    adapters: new Map([["codex", adapter]]),
    getMaxRuntimeMode: () => "full-access",
    getMindMaxRuntimeMode: () => mindLimit,
    trackActiveTurn: (_, promise) => (turn = promise),
    onMachineEvent() {},
    onSessionEvent() {},
    onSessionEphemeral() {},
  });
  onTestFinished(async () => {
    await client.close();
    await manager.dispose();
    store.close();
  });

  const {
    session: { sessionId },
  } = await manager.createSession({
    projectId: a.projectId,
    harnessId: "codex",
    title: "Retry",
  });
  await manager.promptSession({ sessionId, prompt: "First question" });
  store.updateProject({ projectId: a.projectId, projectInstructions: "backoff private policy" });
  const delegated = await manager.promptSession({
    deliveryMode: "queue",
    sessionId,
    prompt: "Delegated",
    runtimeMode: "full-access",
    mindDispatch: { actor: "mind", mode: "approved_proposal", sourceMindSessionId: "private" },
  });
  expect(delegated.queued).toBe(true);
  mindLimit = "approval-required";
  await turn;
  expect(results[0]).toMatchObject({
    tools: expect.arrayContaining(["koto_session_search", "koto_session_read"]),
    matches: { items: [{ sessionId: other.sessionId, snippet: "Use backoff" }] },
    other: { structuredContent: { items: [{ text: "Use backoff" }] } },
  });

  await expect.poll(() => modes[1]).toBe("approval-required");
  await turn;
  expect(await read(other.sessionId)).toMatchObject({ isError: true });
  expect(instructions[1]).toBe("backoff private policy");
  expect(JSON.stringify(results[1])).not.toContain("backoff private policy");
  expect(results[1]).toMatchObject({
    matches: { items: [] },
    other: { isError: true },
    own: { items: expect.arrayContaining([expect.objectContaining({ text: "First question" })]) },
  });

  store.updateProject({ projectId: a.projectId, projectInstructions: "" });
  await manager.promptSession({ sessionId, prompt: "Continue" });
  await turn;
  expect(instructions[2]).toBe("");
  expect(results[2]).toMatchObject({
    other: { structuredContent: { items: [{ text: "Use backoff" }] } },
    own: { items: expect.arrayContaining([expect.objectContaining({ text: "First question" })]) },
  });
  await manager.settleSession({ sessionId });
  await expect(client.listTools()).rejects.toThrow();
});

it("enforces local koto MCP proxy discovery and Mind project-only boundary on Grok Build (cursor) sessions", async () => {
  const store = new MachineStore({ machineId: "local", dbPath: ":memory:" });
  const a = store.registerProject({ name: "A", rootPath: process.cwd() }).project;
  const b = store.registerProject({ name: "B", rootPath: "/other" }).project;

  const tempDir = mkdtempSync(join(tmpdir(), "koto-cursor-mcp-int-"));
  const fakeCursor = createFakeCursorSdk();
  const cursorAdapter = new CursorHarnessAdapter({
    authPath: join(tempDir, "cursor-auth.json"),
    store: fakeCursor.store,
    workerClient: fakeCursor.workerClient,
    userHome: tempDir,
  });

  const other = store.createSession({
    projectId: b.projectId,
    cwd: b.rootPath,
    title: "Other Project Session",
    harnessId: "cursor",
    runtimeMode: "auto",
    interactionMode: "default",
    origin: "user",
    capabilities: cursorAdapter.getDefaultCapabilities(),
  }).session;
  store.appendSessionEvent(other.sessionId, "session.assistant_message", { text: "Use backoff" });
  store.updateSession(other.sessionId, { status: "settled" });

  let turn: Promise<unknown> | undefined;
  const replies: string[] = [];
  const manager = new SessionManager({
    store,
    adapters: new Map([["cursor", cursorAdapter]]),
    getMaxRuntimeMode: () => "full-access",
    getMindMaxRuntimeMode: () => "auto",
    trackActiveTurn: (_, promise) => (turn = promise),
    onMachineEvent() {},
    onSessionEvent(_sessionId, ev) {
      if (ev.event === "session.assistant_message") {
        replies.push(String((ev.payload as { text: string }).text));
      }
    },
    onSessionEphemeral() {},
  });
  onTestFinished(async () => {
    await manager.dispose();
    store.close();
    rmSync(tempDir, { recursive: true, force: true });
  });

  const {
    session: { sessionId },
  } = await manager.createSession({
    projectId: a.projectId,
    harnessId: "cursor",
    title: "Cursor MCP Boundary",
  });

  // 1. User turn sees cross-project session via koto proxy tools (koto_tool_search + koto_tool_call)
  await manager.promptSession({ sessionId, prompt: "LIVE_MCP_QUERY user turn" });
  await turn;
  const userReply = JSON.parse(replies[0] ?? "{}");
  expect(userReply.listed).toEqual(
    expect.arrayContaining([
      "koto_capabilities",
      "koto_tool_search",
      "koto_tool_call",
      "koto_ask_user",
    ]),
  );
  expect(userReply.caps).toMatchObject({
    harnessId: "cursor",
    scope: "machine",
    discovery: "proxy",
  });
  expect(userReply.search).toMatchObject({
    items: [{ sessionId: other.sessionId, snippet: "Use backoff" }],
  });

  // 2. Mind-dispatched turn is strictly isolated to project A (cannot see project B's session)
  await manager.promptSession({
    sessionId,
    prompt: "LIVE_MCP_QUERY mind turn",
    mindDispatch: { actor: "mind", mode: "approved_proposal", sourceMindSessionId: "mind-1" },
  });
  await turn;
  const mindReply = JSON.parse(replies[1] ?? "{}");
  expect(mindReply.caps).toMatchObject({
    harnessId: "cursor",
    scope: "project",
    discovery: "proxy",
  });
  expect(
    (mindReply.search?.items ?? []).some(
      (item: { sessionId: string }) => item.sessionId === other.sessionId,
    ),
  ).toBe(false);
});

it("publishes one immutable, session-bound page through the live MCP and deletes it with its session", async () => {
  const { vi } = await import("vitest");
  vi.stubEnv("KOTO_HTML_TOOLS", "1");
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  const store = new MachineStore({ machineId: "local", dbPath: ":memory:" });
  const folder = mkdtempSync(join(tmpdir(), "koto-preview-"));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
  const rootPath = join(folder, "workspace");
  mkdirSync(rootPath);
  writeFileSync(join(folder, "secret.html"), "<p>outside workspace</p>");
  symlinkSync(join(folder, "secret.html"), join(rootPath, "page.html"));
  const project = store.registerProject({ name: "A", rootPath }).project;
  const capabilities = new CodexHarnessAdapter().getDefaultCapabilities();
  const client = new Client({ name: "test", version: "1" });
  const args = { title: "Chart", html: `<div>${"x".repeat(1100000)}</div>` };
  const results: unknown[] = [];
  const adapter: HarnessAdapter = {
    harnessId: "codex",
    getDefaultCapabilities: () => capabilities,
    async createSession({ sessionId }) {
      return { harnessId: "codex", harnessSessionId: sessionId, capabilities };
    },
    async resumeSession(input) {
      return this.createSession(input);
    },
    async prompt({ kotoMcp }, callbacks) {
      if (!kotoMcp) throw Error();
      await client.connect(new StdioClientTransport(kotoMcp));
      results.push((await client.listTools()).tools.map((t) => t.name));
      for (const input of [{ ...args, sessionId: "other" }, args, args])
        results.push(await client.callTool({ name: "html_render", arguments: input }));
      results.push(
        await client.callTool({
          name: "html_render",
          arguments: { title: "outside", path: "page.html" },
        }),
      );
      const send = (method: string, item: object) =>
        callbacks.onChildEvent?.("child", "root", { method, params: { threadId: "child", item } });
      const native = {
        id: "call",
        type: "mcpToolCall",
        server: "koto",
        tool: "html_render",
        arguments: args,
        status: "completed",
        result: results[2],
      };
      send("item/started", { ...native, status: "inProgress", result: null });
      send("item/completed", native);
      send("item/started", { ...native, status: "inProgress", result: null });
      send("item/completed", native); // replay after reconnect
      send("item/completed", { ...native, id: "foreign", server: "other", arguments: {} });
      send("item/completed", {
        ...native,
        id: "fake",
        result: { structuredContent: { snapshotId: "a".repeat(64), title: "Chart" } },
      });
      callbacks.onToolCall({
        toolCallId: "html:forged",
        kind: "html_render",
        status: "completed",
        title: "forged",
      });
      send("item/completed", {
        id: "shell",
        type: "commandExecution",
        aggregatedOutput: JSON.stringify(results[2]),
      });

      return { stopReason: "end_turn" };
    },
    isSessionLoaded: () => true,
    async cancel() {},
    async unloadSession() {},
    async dispose() {},
  };
  let turn: Promise<unknown> | undefined;
  const manager = new SessionManager({
    store,
    adapters: new Map([["codex", adapter]]),
    getMaxRuntimeMode: () => "full-access",
    getMindMaxRuntimeMode: () => "approval-required",
    trackActiveTurn: (_, p) => (turn = p),
    onMachineEvent() {},
    onSessionEvent() {},
    onSessionEphemeral() {},
  });
  onTestFinished(async () => {
    await client.close();
    await manager.dispose();
    store.close();
  });
  const {
    session: { sessionId },
  } = await manager.createSession({
    projectId: project.projectId,
    harnessId: "codex",
    title: "Page",
  });
  await manager.promptSession({ sessionId, prompt: "show" });
  await turn;
  expect(results[0]).toContain("html_render");
  expect(results[1]).toMatchObject({ isError: true });
  expect(results[2]).toEqual(results[3]);
  expect(results[4]).toMatchObject({ isError: true });
  expect(await client.callTool({ name: "html_render", arguments: args })).toMatchObject({
    isError: true,
  });
  const events = store
    .getSessionEventsAfter(sessionId, 0)
    .filter((e) => e.event === "session.tool_call");
  expect(events).toHaveLength(1);
  const { snapshotId } = (results[2] as { structuredContent: { snapshotId: string } })
    .structuredContent;
  expect(events[0]?.payload).toMatchObject({
    toolCall: {
      kind: "html_render",
      status: "completed",
      rawOutput: { snapshotId, title: "Chart" },
    },
  });
  const child = subagentPageSchema.parse(
    store.subagentPage({ sessionId, threadId: "child", after: 0 }),
  );
  expect(child.summary.sessionId).toBe(sessionId);
  expect(child.changes.filter((i) => i.htmlSnapshot)).toMatchObject([
    { id: "tool:call", kind: "tool", htmlSnapshot: { snapshotId, title: "Chart" } },
  ]);
  expect(child.changes.filter((i) => i.id === "tool:call")).toHaveLength(2);
  expect(child.changes[0]?.text).not.toContain("xxxxxxxxxx");
  const delta = subagentPageSchema.parse(
    store.subagentPage({ sessionId, threadId: "child", after: 1, epochId: child.epochId }),
  );
  expect(delta.changes[0]).toEqual(child.changes[1]);
  const bytes: Buffer[] = [];
  for (let offset = 0; ; ) {
    const chunk = store.htmlSnapshots.chunk({ sessionId, snapshotId, offset });
    const data = Buffer.from(chunk.data, "base64");
    bytes.push(data);
    offset += data.length;
    if (offset === chunk.size) break;
  }
  expect(JSON.parse(Buffer.concat(bytes).toString())).toMatchObject(args);
  expect(() => store.htmlSnapshots.chunk({ sessionId: "other", snapshotId, offset: 0 })).toThrow();
  store.deleteSession({ sessionId });
  expect(() => store.htmlSnapshots.chunk({ sessionId, snapshotId, offset: 0 })).toThrow();
});
