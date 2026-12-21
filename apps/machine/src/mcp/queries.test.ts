import { afterEach, expect, it } from "vitest";
import { MachineStore } from "../store.ts";
import { queryTools, runQuery } from "./queries.ts";

let store: MachineStore;
afterEach(() => store.close());
function setup() {
  store = new MachineStore({ machineId: "local", dbPath: ":memory:" });
  function create(name: string, origin: "user" | "mind") {
    const { project } = store.registerProject({
      name,
      rootPath: `/tmp/${name}`,
      clientActionId: name,
    });
    return store.createSession({
      projectId: project.projectId,
      title: "same",
      origin,
      cwd: project.rootPath,
      harnessId: "antigravity",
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
    }).session;
  }
  const a = create("Alpha", "user"),
    b = create("Beta", "user"),
    delegated = create("Alpha", "mind");
  store.updateSession(b.sessionId, { status: "settled" });
  return { a, b, delegated };
}

it("only user sessions can list settled sessions in another local project", () => {
  const { a, b, delegated } = setup();
  expect(runQuery(store, a, "koto_session_list", { projectId: b.projectId })).toMatchObject({
    items: [{ sessionId: b.sessionId, status: "settled" }],
  });
  expect(runQuery(store, delegated, "koto_project_list", {})).toMatchObject({
    items: [{ name: "Alpha" }],
  });
  expect(() =>
    runQuery(store, delegated, "koto_project_read", { projectId: b.projectId }),
  ).toThrow();
  expect(runQuery(store, a, "koto_project_read", { projectId: b.projectId })).toMatchObject({
    name: "Beta",
  });
});

it("searches visible message text and metadata including new replies but excludes hidden and injected content", () => {
  const { a, b, delegated } = setup();
  const search = (query: string, caller = a) =>
    runQuery(store, caller, "koto_session_search", { query });
  const id = b.sessionId;
  store.appendSessionEvent(id, "session.user_message", {
    text: "原始消息",
    attachments: [{ data: "hidden" }],
  });
  store.appendSessionEvent(id, "session.thinking", { text: "hidden" });
  store.appendSessionEvent(id, "session.tool_call", { toolCall: { rawOutput: "hidden" } });
  store.appendSessionEvent(id, "session.handoff.received", {
    brief: { renderedPrompt: "hidden prompt" },
  });
  store.appendSessionEvent(id, "session.user_message", { text: "hidden prompt" });
  expect(search("hidden")).toEqual({ items: [] });
  expect(search("原始")).toMatchObject({ items: [{ sessionId: id, snippet: "原始消息" }] });
  expect(search("Beta")).toMatchObject({ items: [{ sessionId: id }] });
  expect(search("same", delegated)).toMatchObject({
    items: [{ projectId: a.projectId }, { projectId: a.projectId }],
  });
  store.appendSessionEvent(id, "session.assistant_message", { text: "New answer" });
  expect(search("answer")).toMatchObject({ items: [{ sessionId: id, snippet: "New answer" }] });
  expect(search("answer", delegated)).toEqual({ items: [] });
});

it("reads history by level and time with bounded text, omitting thoughts and raw binary data", () => {
  const { a, b, delegated } = setup();
  const sessionId = b.sessionId;
  const read = (args = {}) => runQuery(store, a, "koto_session_read", { sessionId, ...args });
  store.appendSessionEvent(sessionId, "session.user_message", { text: "早期消息" }, { nowMs: 1 });
  store.appendSessionEvent(sessionId, "session.thinking", { text: "hidden" }, { nowMs: 2 });
  store.appendSessionEvent(sessionId, "session.assistant_message", { text: "回复" }, { nowMs: 3 });
  store.appendSessionEvent(
    sessionId,
    "session.tool_call.updated",
    {
      toolCall: {
        toolCallId: "1",
        title: "Shell",
        status: "completed",
        rawOutput: { output: "done", thinking: "hidden", data: "hidden" },
      },
    },
    { nowMs: 4 },
  );
  expect(read({ level: "summary" })).toMatchObject({ title: "same", summary: null });
  expect(read()).toMatchObject({
    items: [
      { role: "user", text: "早期消息" },
      { role: "assistant", text: "回复" },
    ],
  });
  expect(
    read({ from: new Date(3).toISOString(), to: new Date(3).toISOString(), maxChars: 1 }),
  ).toMatchObject({ items: [{ text: "回" }] });
  const events = read({ level: "events" });
  expect(events).toMatchObject({ items: [{}, {}, { role: "tool", title: "Shell", text: "done" }] });
  expect(JSON.stringify(events)).not.toContain("hidden");
  for (const id of [sessionId, "mind", "remote"])
    expect(() => runQuery(store, delegated, "koto_session_read", { sessionId: id })).toThrow();
});

it("requires documented query arguments and rejects attempts to override identity", () => {
  const { a } = setup();
  expect(queryTools.find((t) => t.name === "koto_session_search")?.inputSchema.required).toEqual([
    "query",
  ]);
  for (const args of [
    { query: " " },
    { query: "x", machineId: "remote" },
    { limit: 0 },
    { limit: 1.1 },
    { query: "a", limit: 10000 },
  ])
    expect(() => runQuery(store, a, "koto_session_search", args)).toThrow();
});

it("binds cursors to the caller, tool and arguments, continuing inside long messages", () => {
  const { a, b, delegated } = setup();
  const search = { query: "same", limit: 1 };
  const name = "koto_session_search";
  const first = runQuery(store, a, name, search) as { items: unknown[]; nextCursor: string };
  expect(first.items).toHaveLength(1);
  const more = { ...search, cursor: first.nextCursor };
  expect(runQuery(store, a, name, more)).toMatchObject({ items: [{}] });
  for (const caller of [delegated, b]) expect(() => runQuery(store, caller, name, more)).toThrow();
  expect(() => runQuery(store, a, name, { ...more, query: "Beta" })).toThrow();
  expect(() => runQuery(store, a, name, { ...more, cursor: `${more.cursor}0` })).toThrow();
  store.appendSessionEvent(delegated.sessionId, "session.user_message", { text: "早期消息" });
  store.appendSessionEvent(delegated.sessionId, "session.assistant_message", { text: "回复" });
  const args = { sessionId: delegated.sessionId, maxChars: 2 };
  const read = (cursor?: string) =>
    runQuery(store, delegated, "koto_session_read", { ...args, ...(cursor ? { cursor } : {}) }) as {
      items: { text: string }[];
      nextCursor?: string;
    };
  const one = read(),
    two = read(one.nextCursor),
    three = read(two.nextCursor);
  expect([one, two, three].flatMap((r) => r.items.map((i) => i.text))).toEqual([
    "早期",
    "消息",
    "回复",
  ]);
  expect(three.nextCursor).toBeUndefined();
});

it("continues a large search after an empty page without losing matches", () => {
  const { a } = setup();
  for (let i = 0; i < 24; i++)
    store.appendSessionEvent(a.sessionId, "session.user_message", { text: "a".repeat(100000) });
  store.appendSessionEvent(a.sessionId, "session.assistant_message", { text: "needle" });
  const search = (cursor?: string) =>
    runQuery(store, a, "koto_session_search", {
      query: "needle",
      ...(cursor ? { cursor } : {}),
    }) as { items: unknown[]; nextCursor?: string };
  const first = search();
  expect(first.items).toEqual([]);
  expect(first.nextCursor).toBeTruthy();
  expect(search(first.nextCursor)).toMatchObject({
    items: [{ sessionId: a.sessionId, snippet: "needle" }],
  });
});
