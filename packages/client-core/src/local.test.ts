import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createKotoError, KotoTransportError } from "@koto/transport";
import { expect, test, vi } from "vitest";
import { FileLocalStorage, LocalClient, type LocalConnection, type LocalRecord } from "./index.ts";

const timestamp = "2026-12-15T00:00:00.000Z";
const project = {
  machineId: "local",
  projectId: "p",
  rootPath: "/repo",
  name: "repo",
  createdAt: timestamp,
  updatedAt: timestamp,
};
const directory = { epochId: "epoch", machineSeq: 1, projects: [project] };
function connection(options: Partial<LocalConnection> = {}): LocalConnection {
  return {
    machineId: "local",
    epochId: "epoch",
    connected: true,
    request: async (method) => {
      if (method === "project.list") return directory;
      throw new Error("unexpected request");
    },
    subscribe: async () => {
      throw new Error("unexpected subscription");
    },
    onClose: () => () => {},
    close: () => {},
    ...options,
  };
}
function memory() {
  let record: LocalRecord | undefined;
  return {
    load: () => record,
    save: (next: LocalRecord) => {
      record = structuredClone(next);
    },
  };
}

test("a loopback directory containing a different machine cannot unlock writes", async () => {
  const storage = memory();
  const client = new LocalClient({ storage });
  const requests: string[] = [];
  await expect(
    client.connect(
      connection({
        request: async (method) => {
          requests.push(method);
          return { ...directory, projects: [{ ...project, machineId: "different" }] };
        },
      }),
    ),
  ).rejects.toThrow();
  await expect(client.registerProject("/repo")).rejects.toThrow();
  expect(requests).toEqual(["project.list"]);
  expect(client.snapshot().connected).toBe(false);
  expect(storage.load()).toBeUndefined();
});

test("a selected local project restores offline but cannot authorize a different target", async () => {
  const storage = memory();
  const client = new LocalClient({ storage });
  await client.connect(
    connection({
      request: async (method) =>
        method === "project.list" ? { ...directory, projects: [] } : { ...directory, project },
    }),
  );
  await client.registerProject("/repo");
  const restarted = new LocalClient({ storage });
  expect(restarted.snapshot()).toMatchObject({ connected: false, project });
  await expect(restarted.connect(connection({ epochId: "changed" }))).rejects.toThrow();
  expect(restarted.snapshot().project).toEqual(project);
});

test("records action and full draft before sending, never retries an unknown creation", async () => {
  const storage = memory();
  const client = new LocalClient({
    storage,
    now: () => Date.parse(timestamp),
    newId: () => "action",
  });
  const writes: unknown[] = [];
  const input = { prompt: "write a file", harnessId: "codex" as const };
  await client.connect(
    connection({
      request: async (method, params, id) => {
        if (method === "project.list") return directory;
        writes.push({ method, params, id, pending: storage.load()?.pending });
        throw new Error("no ack");
      },
    }),
  );
  client.selectProject("p");
  await expect(client.createSession(input)).rejects.toThrow("no ack");
  const restored = new LocalClient({ storage });
  await restored.connect(connection());
  await expect(restored.createSession(input)).rejects.toThrow();
  expect(restored.snapshot().pending?.input).toEqual(input);
  expect(writes).toEqual([
    {
      method: "session.create",
      params: { ...input, projectId: "p" },
      id: "action",
      pending: { clientActionId: "action", createdAt: timestamp, input },
    },
  ]);
});

const session = {
  sessionId: "s",
  projectId: "p",
  machineId: "local",
  harnessId: "codex",
  title: "code",
  cwd: "/repo",
  status: "running",
  runtimeMode: "approval-required",
  interactionMode: "default",
  origin: "user",
  capabilities: {
    resumeSession: true,
    loadSession: true,
    listSessions: true,
    cancelTurn: true,
    steerTurn: false,
    requestPermission: true,
    thinkingStream: false,
    planStream: false,
    diffStream: false,
    imageInput: false,
    embeddedContext: false,
    rewindCheckpoint: false,
  },
  sessionSeq: 2,
  activeTurnId: "t",
  queuedTurnCount: 0,
  pendingRuntimeRequestCount: 0,
  harnessLoaded: true,
  createdAt: timestamp,
  updatedAt: timestamp,
  lastActivityAt: timestamp,
} as const;
const turn = {
  turnId: "t",
  sessionId: "s",
  status: "running",
  prompt: "go",
  runtimeMode: "approval-required",
  interactionMode: "default",
  createdAt: timestamp,
} as const;
const created = { session, turn, sessionSeq: 2, machineSeq: 5, epochId: "epoch" };
const snapshot = {
  ...created,
  activeTurn: turn,
  queuedTurns: [],
  pendingRuntimeRequests: [],
  recentEvents: [],
  generatedAt: timestamp,
};
function createConnection(subscribe: LocalConnection["subscribe"], writes: string[] = []) {
  return connection({
    subscribe,
    request: async (method) => {
      if (method === "project.list") return directory;
      writes.push(method);
      return created;
    },
  });
}

test("successful creation survives failed subscription, retry and restart without another write", async () => {
  const writes: string[] = [];
  const storage = memory();
  let attempts = 0;
  const client = new LocalClient({ storage });
  await client.connect(
    createConnection(async (_, __, receive) => {
      if (++attempts === 1) throw new Error("temporary");
      receive(snapshot);
      return () => {};
    }, writes),
  );
  client.selectProject("p");
  expect(await client.createSession({ prompt: "go" })).toEqual(session);
  expect(client.snapshot()).toMatchObject({ session, detail: "failed" });
  await expect(client.createSession({ prompt: "go" })).rejects.toThrow();
  await client.refreshSession();
  expect(client.snapshot().detail).toBe("ready");
  const reboot = new LocalClient({ storage });
  await reboot.connect(
    createConnection(async (_, __, receive) => {
      receive(snapshot);
      return () => {};
    }, writes),
  );
  expect(reboot.snapshot()).toMatchObject({ session, detail: "ready" });
  expect(writes).toEqual(["session.create"]);
});

test("one draft per active turn, ordered steps and authoritative text replace duplicate chunks", async () => {
  const client = new LocalClient({ storage: memory() });
  let emit!: Parameters<LocalConnection["subscribe"]>[1];
  await client.connect(
    createConnection(async (_, onFrame, receive) => {
      emit = onFrame;
      receive(snapshot);
      return () => {};
    }),
  );
  client.selectProject("p");
  await client.createSession({ prompt: "go" });
  const metadata = { sessionId: "s", turnId: "t" };
  const chunk = {
    type: "ephemeral",
    event: "turn.text_delta",
    timestamp,
    channel: "session:s",
    payload: { ...metadata, chunkIndex: 1, delta: "a" },
  } as const;
  emit(chunk);
  emit(chunk);
  emit({ ...chunk, payload: { ...metadata, turnId: "late", chunkIndex: 2, delta: "!" } });
  expect(client.snapshot().draft?.text).toBe("a");
  expect(client.snapshot().session?.sessionSeq).toBe(2);
  const step = {
    type: "event",
    event: "session.tool_call",
    seq: 3,
    epochId: "epoch",
    channel: "session:s",
    timestamp,
    payload: { ...metadata, toolCall: { toolCallId: "c", title: "Read", status: "completed" } },
  } as const;
  emit(step);
  emit(step);
  emit({ ...chunk, payload: { ...metadata, chunkIndex: 2, delta: "b" } });
  expect(client.snapshot().draft?.text).toBe("ab");
  emit({
    ...step,
    seq: 4,
    event: "session.assistant_message",
    payload: { ...metadata, text: "final" },
  });
  emit({ ...chunk, payload: { ...metadata, chunkIndex: 3, delta: "!" } });
  expect(client.snapshot().draft).toBeUndefined();
  expect(client.snapshot().events.map((e) => e.event)).toEqual([
    "session.tool_call",
    "session.assistant_message",
  ]);
  emit({
    ...step,
    seq: 5,
    event: "session.turn.completed",
    payload: { ...metadata, status: "completed", completedAt: timestamp },
  });
  expect(client.snapshot().session?.status).toBe("idle");
  emit({ ...step, seq: 7 });
  expect(client.snapshot().detail).toBe("failed");
  expect(client.snapshot().events).toHaveLength(3);
});

test("a transient tool call cannot duplicate a durable step or roll its status back", async () => {
  const client = new LocalClient({ storage: memory() });
  let emit!: Parameters<LocalConnection["subscribe"]>[1];
  await client.connect(
    createConnection(async (_, onFrame, receive) => {
      emit = onFrame;
      receive(snapshot);
      return () => {};
    }),
  );
  client.selectProject("p");
  await client.createSession({ prompt: "go" });
  const toolCall = { toolCallId: "c", title: "Read", status: "completed" };
  const payload = { sessionId: "s", turnId: "t", toolCall };
  emit({
    type: "event",
    channel: "session:s",
    event: "session.tool_call",
    seq: 3,
    epochId: "epoch",
    timestamp,
    payload,
  });
  emit({
    type: "ephemeral",
    channel: "session:s",
    event: "turn.tool_call_delta",
    payload: { ...payload, chunkIndex: 1, toolCall: { ...toolCall, status: "in_progress" } },
  });
  expect(client.snapshot().draft?.toolCalls ?? []).toEqual([]);
});

test("a definite refusal unlocks editing, but disk errors prevent sending", async () => {
  const storage = memory();
  let writes = 0;
  const client = new LocalClient({ storage });
  await client.connect(
    connection({
      request: async (method) => {
        if (method === "project.list") return directory;
        writes++;
        throw new KotoTransportError(createKotoError("forbidden", "blocked", false));
      },
    }),
  );
  client.selectProject("p");
  await expect(client.createSession({ prompt: "go" })).rejects.toThrow("blocked");
  expect(client.snapshot().pending).toBeUndefined();
  storage.save = () => {
    throw new Error("disk full");
  };
  await expect(client.createSession({ prompt: "changed" })).rejects.toThrow("disk full");
  expect(writes).toBe(1);
});

test("late creation receipts from a closed connection cannot bind a replacement", async () => {
  const storage = memory();
  const client = new LocalClient({ storage });
  const receipt = Promise.withResolvers<unknown>();
  await client.connect(
    connection({
      request: async (method) => (method === "project.list" ? directory : receipt.promise),
    }),
  );
  client.selectProject("p");
  const sending = client.createSession({ prompt: "go" });
  await client.connect(connection());
  receipt.resolve(created);
  await expect(sending).rejects.toThrow();
  expect(client.snapshot().pending?.input.prompt).toBe("go");
  expect(client.snapshot().session).toBeUndefined();
});

test("a snapshot from another working directory never replaces retained history", async () => {
  const client = new LocalClient({ storage: memory() });
  let calls = 0;
  let stale!: Parameters<LocalConnection["subscribe"]>[1];
  await client.connect(
    createConnection(async (_, onFrame, receive) => {
      if (++calls === 1) {
        stale = onFrame;
        receive(snapshot);
      } else receive({ ...snapshot, session: { ...session, cwd: "/wrong" } });
      return () => {};
    }),
  );
  client.selectProject("p");
  await client.createSession({ prompt: "go" });
  await client.refreshSession();
  stale({
    type: "ephemeral",
    channel: "session:s",
    event: "turn.text_delta",
    payload: { sessionId: "s", turnId: "t", chunkIndex: 1, delta: "late" },
  });
  expect(client.snapshot()).toMatchObject({
    session: { cwd: "/repo" },
    detail: "failed",
    draft: undefined,
  });
});

test("refresh cannot roll back the last delivered sequence or display another session's payload", async () => {
  const client = new LocalClient({ storage: memory() });
  let receive = snapshot as import("@koto/protocol").SessionSnapshot;
  let emit!: Parameters<LocalConnection["subscribe"]>[1];
  await client.connect(
    createConnection(async (_, onFrame, onSnapshot) => {
      emit = onFrame;
      onSnapshot(receive);
      return () => {};
    }),
  );
  client.selectProject("p");
  await client.createSession({ prompt: "go" });
  const message = {
    type: "event",
    channel: "session:s",
    epochId: "epoch",
    seq: 3,
    event: "session.assistant_message",
    timestamp,
    payload: { sessionId: "s", turnId: "t", text: "kept" },
  } as const;
  emit(message);
  await client.refreshSession();
  expect(client.snapshot()).toMatchObject({ detail: "failed", events: [message] });
  receive = {
    ...snapshot,
    session: { ...session, sessionSeq: 3 },
    sessionSeq: 3,
    recentEvents: [{ ...message, payload: { ...message.payload, sessionId: "another" } }],
  };
  await client.refreshSession();
  expect(client.snapshot()).toMatchObject({ detail: "failed", events: [message] });
});

test("stream retains the first positions of text and tools when later updates arrive", async () => {
  const client = new LocalClient({ storage: memory() });
  let emit!: Parameters<LocalConnection["subscribe"]>[1];
  await client.connect(
    createConnection(async (_, onFrame, onSnapshot) => {
      emit = onFrame;
      onSnapshot(snapshot);
      return () => {};
    }),
  );
  client.selectProject("p");
  await client.createSession({ prompt: "go" });
  const meta = { sessionId: "s", turnId: "t" };
  emit({
    type: "ephemeral",
    channel: "session:s",
    event: "turn.text_delta",
    payload: { ...meta, chunkIndex: 1, delta: "before" },
  });
  for (const [chunkIndex, toolCallId] of [
    [2, "a"],
    [3, "b"],
    [4, "a"],
  ] as const) {
    emit({
      type: "ephemeral",
      channel: "session:s",
      event: "turn.tool_call_delta",
      payload: {
        ...meta,
        chunkIndex,
        toolCall: { toolCallId, title: "Read", status: "in_progress" },
      },
    });
  }
  expect(client.snapshot().draft?.toolCalls.map((c) => c.toolCallId)).toEqual(["a", "b"]);
  expect(client.snapshot().order).toEqual([
    { id: "t:reply:0", text: "before" },
    { id: "t:tool:a" },
    { id: "t:tool:b" },
  ]);
  emit({
    type: "event",
    channel: "session:s",
    event: "session.tool_call",
    epochId: "epoch",
    seq: 3,
    timestamp,
    payload: { ...meta, toolCall: { toolCallId: "a", title: "Read", status: "completed" } },
  });
  emit({
    type: "event",
    channel: "session:s",
    event: "session.assistant_message",
    epochId: "epoch",
    seq: 4,
    timestamp,
    payload: { ...meta, text: "final" },
  });
  expect(client.snapshot().order).toEqual([]);
});

test("a rejected first prompt with a created session restores editing and only retries in that session", async () => {
  const storage = memory();
  const client = new LocalClient({ storage });
  const calls: string[] = [];
  const input = { prompt: "go", model: "small", harnessId: "codex" as const };
  const transport = () =>
    connection({
      async request(method, params) {
        if (method === "project.list") return directory;
        calls.push(method);
        if (method === "session.create")
          throw new KotoTransportError(
            createKotoError("internal_error", "launch failed", true, { sessionId: "s" }),
          );
        expect(params).toMatchObject({ sessionId: "s", prompt: "edited" });
        return {
          sessionId: "s",
          turn: { ...turn, prompt: "edited" },
          epochId: "epoch",
          sessionSeq: 2,
          queued: false,
        };
      },
      async subscribe(id, _onFrame, onSnapshot) {
        expect(id).toBe("s");
        onSnapshot(snapshot);
        return () => {};
      },
    });
  await client.connect(transport());
  client.selectProject("p");
  await expect(client.createSession(input)).rejects.toThrow("launch failed");
  expect(client.snapshot()).toMatchObject({
    pending: undefined,
    failed: { sessionId: "s", input },
  });
  const restarted = new LocalClient({ storage });
  await restarted.connect(transport());
  expect(restarted.snapshot()).toMatchObject({ failed: { sessionId: "s", input }, session });
  expect(calls).toEqual(["session.create"]);
  await restarted.createSession({ ...input, prompt: "edited" });
  expect(calls).toEqual(["session.create", "session.prompt"]);
  expect(restarted.snapshot().failed).toBeUndefined();
});

test("a sequence gap requests contiguous events and falls back to a fresh snapshot if replay fails", async () => {
  const client = new LocalClient({ storage: memory() });
  const cursors: (number | undefined)[] = [];
  let emit!: Parameters<LocalConnection["subscribe"]>[1];
  await client.connect(
    createConnection(async (_, onFrame, onSnapshot, cursor) => {
      cursors.push(cursor);
      emit = onFrame;
      if (cursors.length === 2) throw Error("replay unavailable");
      onSnapshot(snapshot);
      return () => {};
    }),
  );
  client.selectProject("p");
  await client.createSession({ prompt: "go" });
  emit({
    type: "event",
    channel: "session:s",
    epochId: "epoch",
    seq: 4,
    event: "session.thinking",
    timestamp,
    payload: { sessionId: "s", turnId: "t", text: "missed" },
  });
  await expect.poll(() => cursors, { timeout: 300 }).toEqual([undefined, 2, undefined]);
  expect(client.snapshot()).toMatchObject({ detail: "ready", events: [] });
});

test("a transport timeout naming a target is not proof of rejection", async () => {
  const client = new LocalClient({ storage: memory() });
  await client.connect(
    connection({
      async request(method) {
        if (method === "project.list") return directory;
        throw new KotoTransportError(
          createKotoError("timeout", "timeout", true, { sessionId: "s" }),
        );
      },
    }),
  );
  client.selectProject("p");
  await expect(client.createSession({ prompt: "go" })).rejects.toThrow("timeout");
  expect(client.snapshot().pending?.input.prompt).toBe("go");
  expect(client.snapshot().failed).toBeUndefined();
});

test("same-sequence resync cannot roll back stream chunks or erase their deduplication cursor", async () => {
  const client = new LocalClient({ storage: memory() });
  let emit!: Parameters<LocalConnection["subscribe"]>[1];
  let chunkIndex = 1;
  const meta = { sessionId: "s", turnId: "t" };
  await client.connect(
    createConnection(async (_, onFrame, onSnapshot) => {
      emit = onFrame;
      onSnapshot({
        ...snapshot,
        draftSnapshot: {
          ...meta,
          chunkIndex,
          text: "a",
          thinking: "",
          toolCalls: [],
          updatedAt: timestamp,
        },
      });
      return () => {};
    }),
  );
  client.selectProject("p");
  await client.createSession({ prompt: "go" });
  const chunk = {
    type: "ephemeral",
    channel: "session:s",
    event: "turn.text_delta",
    payload: { ...meta, chunkIndex: 2, delta: "b" },
  } as const;
  emit(chunk);
  await client.refreshSession();
  expect(client.snapshot()).toMatchObject({
    detail: "ready",
    draft: { chunkIndex: 2, text: "ab" },
  });
  emit(chunk);
  emit({ ...chunk, payload: { ...meta, chunkIndex: 3, delta: "c" } });
  expect(client.snapshot().draft?.text).toBe("abc");
  chunkIndex = 3;
  await client.refreshSession();
  expect(client.snapshot().draft?.text).toBe("abc");
});

test("an offline first draft including model and attachments survives restart and stays scoped to the selected project", async () => {
  const storage = memory();
  const client = new LocalClient({ storage });
  const directoryConnection = connection({
    request: async () => ({
      ...directory,
      projects: [project, { ...project, projectId: "p2", rootPath: "/other" }],
    }),
  });
  await client.connect(directoryConnection);
  client.selectProject("p");
  const draft = {
    projectId: "p",
    harnessId: "codex",
    model: "model-A",
    prompt: "edit here",
    pastedTexts: ["山".repeat(11000)],
  };
  client.saveDraft(draft);
  client.selectProject("p2");
  expect(client.snapshot().composer).toBeUndefined();
  expect(() => client.saveDraft(draft)).toThrow();
  client.saveDraft({ projectId: "p2", prompt: "other" });
  client.selectProject("p");
  expect(client.snapshot().composer).toEqual(draft);
  client.disconnect();
  client.saveDraft({ ...draft, prompt: "updated offline" });
  const restored = new LocalClient({ storage });
  expect(restored.snapshot().composer).toEqual({ ...draft, prompt: "updated offline" });
  await restored.connect(directoryConnection);
  restored.selectProject("p2");
  expect(restored.snapshot().composer).toEqual({ projectId: "p2", prompt: "other" });
});

const accepted = {
  type: "event",
  event: "session.user_message",
  seq: 2,
  epochId: "epoch",
  channel: "session:s",
  timestamp,
  clientActionId: "action",
  payload: { sessionId: "s", turnId: "t", clientActionId: "action", text: "go" },
} as const;
function unrelatedEvent(seq: number) {
  return {
    ...accepted,
    seq,
    event: "session.updated",
    clientActionId: undefined,
    payload: { sessionId: "s" },
  };
}
const beforeAcceptance = {
  ...snapshot,
  recentEvents: [unrelatedEvent(1), unrelatedEvent(2)],
};
const afterAcceptance = {
  ...snapshot,
  recentEvents: [unrelatedEvent(1), accepted],
};
function waiting() {
  const storage = memory();
  storage.save({
    version: 1,
    epochId: "epoch",
    project,
    pending: { input: { prompt: "go" }, clientActionId: "action", createdAt: timestamp },
  });
  return storage;
}
function history(read: () => Promise<unknown>, methods: string[] = []) {
  return connection({
    request: async (method) => {
      if (method === "session.creation.get")
        throw new KotoTransportError(
          createKotoError("invalid_request", "unsupported method", false),
        );
      methods.push(method);
      if (method === "project.list") return directory;
      if (method === "session.list")
        return { epochId: "epoch", machineSeq: 4, sessions: [session] };
      if (method === "session.snapshot") return read();
      throw Error("unexpected write");
    },
    subscribe: async () => () => {},
  });
}

test.each([
  ["cropped history", { recentEvents: [] }],
  ["wrong epoch", { epochId: "other" }],
  ["wrong project", { session: { ...session, projectId: "other" } }],
  ["wrong machine", { session: { ...session, machineId: "other" } }],
  [
    "wrong session",
    { recentEvents: [{ ...accepted, payload: { ...accepted.payload, sessionId: "other" } }] },
  ],
  ["wrong envelope action", { recentEvents: [{ ...accepted, clientActionId: "other" }] }],
  [
    "wrong message action",
    { recentEvents: [{ ...accepted, payload: { ...accepted.payload, clientActionId: "other" } }] },
  ],
  [
    "changed text",
    { recentEvents: [{ ...accepted, payload: { ...accepted.payload, text: "different" } }] },
  ],
  ["ambiguous match", { recentEvents: [{ ...accepted, seq: 1 }, accepted] }],
])("preserves unknown sends without issuing writes on %s", async (_, changes) => {
  const storage = waiting();
  const previous = storage.load();
  const client = new LocalClient({ storage });
  const methods: string[] = [];
  await client.connect(
    history(async () => ({ ...snapshot, recentEvents: [accepted], ...changes }), methods),
  );
  expect(storage.load()).toEqual(previous);
  expect(client.snapshot().pending?.clientActionId).toBe("action");
  expect(methods).toEqual(["project.list", "session.list", "session.snapshot"]);
  await expect(client.createSession({ prompt: "go" })).rejects.toThrow();
});

test("missing attachments and late reads cannot settle a pending action on a replaced connection", async () => {
  const storage = waiting();
  const client = new LocalClient({ storage });
  const late = Promise.withResolvers<unknown>();
  const started = Promise.withResolvers<void>();
  const stale = client.connect(
    history(async () => {
      started.resolve();
      return late.promise;
    }),
  );
  await started.promise;
  await client.connect(history(async () => snapshot));
  late.resolve({ ...snapshot, recentEvents: [accepted] });
  await expect(stale).rejects.toThrow();
  expect(storage.load()?.pending?.clientActionId).toBe("action");
  const missing = waiting();
  const previous = missing.load();
  if (!previous?.pending) throw Error("missing fixture");
  previous.pending.input.attachmentIds = ["attachment"];
  missing.save(previous);
  const restarted = new LocalClient({ storage: missing });
  await restarted.connect(history(async () => ({ ...snapshot, recentEvents: [accepted] })));
  expect(restarted.snapshot().pending).toEqual(previous.pending);
});

test("a late rejection cannot overturn a receipt already recovered by a manual refresh", async () => {
  const storage = memory();
  const client = new LocalClient({ storage, newId: () => "action" });
  const late = Promise.withResolvers<unknown>();
  const reader = history(async () => ({ ...snapshot, recentEvents: [accepted] }));
  await client.connect({
    ...reader,
    request: async (method, params, id) =>
      method === "session.create" ? late.promise : reader.request(method, params, id),
  });
  client.selectProject("p");
  client.saveDraft({ projectId: "p", prompt: "go" });
  const sending = client.createSession({ prompt: "go" });
  await client.refreshSession();
  expect(client.snapshot().session?.sessionId).toBe("s");
  late.reject(new KotoTransportError(createKotoError("invalid_request", "late", false)));
  await expect(sending).rejects.toThrow();
  expect(storage.load()?.session?.sessionId).toBe("s");
  expect(client.snapshot().composer).toBeUndefined();
  expect(client.snapshot().failed).toBeUndefined();
});

const uploadText = async (text: string, filename: string) => ({
  attachment: {
    attachmentId: "attachment",
    filename,
    source: "paste_text",
    kind: "text",
    status: "available",
    mimeType: "text/plain",
    sizeBytes: Buffer.byteLength(text),
    sha256: createHash("sha256").update(text).digest("hex"),
    createdAt: timestamp,
    expiresAt: "2099-12-15T11:00:00.000Z",
  },
});

test("switching away during an upload cancels the pending send", async () => {
  const client = new LocalClient({ storage: memory() });
  await client.connect(connection({ uploadText }));
  client.selectProject("p");
  const sending = client.createSession({ prompt: "send", model: "mini", harnessId: "codex" }, [
    "草稿".repeat(6000),
  ]);
  client.invalidateUploads();
  await expect(sending).rejects.toThrow("invalid_upload_response");
  expect(client.snapshot().pending).toBeUndefined();
});

test("a rejected steer records failed delivery without auto-refilling composer until editFailed", async () => {
  const client = new LocalClient({ storage: memory() });
  const paste = "草稿".repeat(6000);
  const requests: unknown[] = [];
  await client.connect(
    connection({
      uploadText,
      subscribe: async (_, __, receive) => {
        receive(snapshot);
        return () => {};
      },
      request: async (method, params) => {
        if (method === "project.list") return directory;
        if (method === "session.create") return created;
        if (method === "session.prompt") {
          requests.push(params);
          throw new KotoTransportError(createKotoError("conflict", "expired", false));
        }
        return snapshot;
      },
    }),
  );
  client.selectProject("p");
  await client.createSession({ prompt: "go", model: "mini", harnessId: "codex" });
  await expect(
    client.promptSession({ sessionId: "s", prompt: "continue", deliveryMode: "steer" }, [paste]),
  ).rejects.toThrow("expired");
  expect(requests).toMatchObject([
    { expectedTurnId: "t", deliveryMode: "steer", attachmentIds: ["attachment"] },
  ]);
  expect(client.snapshot().pending).toBeUndefined();
  expect(client.snapshot().composer).toBeUndefined();
  const failed = client.snapshot().failed;
  expect(failed).toMatchObject({
    sessionId: "s",
    errorCode: "conflict",
    input: { prompt: "continue" },
    pastedTexts: [paste],
  });
  client.editFailed(failed!.clientActionId);
  expect(client.snapshot().composer).toMatchObject({
    sessionId: "s",
    prompt: "continue",
    pastedTexts: [paste],
  });
  expect(client.snapshot().failed).toBeUndefined();
});

test("a rejected first message remains editable after a project switch and restart", async () => {
  const storage = memory();
  const client = new LocalClient({ storage });
  const projects = [project, { ...project, projectId: "p2", rootPath: "/other" }];
  const input = { prompt: "fix me", model: "mini", harnessId: "codex" as const };
  const paste = "草稿".repeat(6000);
  const channel = connection({
    uploadText,
    request: async (method) => {
      if (method === "project.list") return { ...directory, projects };
      throw new KotoTransportError(createKotoError("forbidden", "blocked", false));
    },
  });
  await client.connect(channel);
  client.selectProject("p");
  await expect(client.createSession(input, [paste])).rejects.toThrow("blocked");
  const rejected = client.snapshot().failed;
  expect(rejected?.input).toEqual({ ...input, attachmentIds: ["attachment"] });
  expect(rejected?.pastedTexts).toEqual([paste]);
  client.selectProject("p2");
  expect(client.snapshot().failed).toBeUndefined();
  const restored = new LocalClient({ storage });
  await restored.connect(channel);
  restored.selectProject("p");
  expect(restored.snapshot().failed).toEqual(rejected);
});

test("returning an unknown send to editing requires a current checked target and never sends", async () => {
  const storage = waiting();
  const previous = storage.load();
  if (!previous?.pending) throw Error("missing fixture");
  const rejected = previous.pending;
  rejected.input.harnessId = "codex";
  rejected.input.model = "small";
  rejected.input.attachmentIds = ["a"];
  rejected.pastedTexts = ["山".repeat(11000)];
  storage.save(previous);
  const client = new LocalClient({ storage });
  const reads: string[] = [];
  await expect(client.returnToDraft("p", "action")).rejects.toThrow();
  await client.connect(history(async () => beforeAcceptance, reads));
  await expect(client.returnToDraft("p2", "action")).rejects.toThrow();
  await expect(client.returnToDraft("p", "stale")).rejects.toThrow();
  expect(client.snapshot().pending).toEqual(rejected);
  await client.returnToDraft("p", "action");
  expect(
    reads.every((method) => ["project.list", "session.list", "session.snapshot"].includes(method)),
  ).toBe(true);
  expect(client.snapshot().pending).toBeUndefined();
  client.disconnect();
  const restored = new LocalClient({ storage });
  expect(restored.snapshot().composer).toEqual({
    projectId: "p",
    prompt: "go",
    harnessId: "codex",
    model: "small",
    pastedTexts: rejected.pastedTexts,
  });
  await restored.connect(history(async () => ({ ...snapshot, recentEvents: [accepted] }), reads));
  expect(restored.snapshot().session).toBeUndefined();
  expect(restored.snapshot().composer?.prompt).toBe("go");
});

test("a late authoritative receipt wins over a request to return an unknown send to editing", async () => {
  const storage = waiting();
  const client = new LocalClient({ storage });
  let confirmed = false;
  await client.connect(history(async () => (confirmed ? afterAcceptance : beforeAcceptance)));
  confirmed = true;
  await client.returnToDraft("p", "action");
  expect(client.snapshot().session?.sessionId).toBe("s");
  expect(client.snapshot().pending).toBeUndefined();
  expect(client.snapshot().composer).toBeUndefined();
});

test("a stale receipt cannot confirm a new explicit send after returning to editing", async () => {
  const storage = waiting();
  const client = new LocalClient({ storage, newId: () => "second-action" });
  let confirmed = false;
  const reader = history(async () => (confirmed ? afterAcceptance : beforeAcceptance));
  const keys: string[] = [];
  await client.connect({
    ...reader,
    request: async (method, params, id) => {
      if (method === "session.create") {
        keys.push(id ?? "");
        throw Error("lost");
      }
      return reader.request(method, params, id);
    },
  });
  await client.returnToDraft("p", "action");
  expect(keys).toEqual([]);
  confirmed = true;
  await expect(client.createSession({ prompt: "go" })).rejects.toThrow("lost");
  await client.refreshSession();
  expect(client.snapshot().returnableId).toBe("second-action");
  await expect(client.returnToDraft("p", "action")).rejects.toThrow();
  expect(client.snapshot().pending?.clientActionId).toBe("second-action");
  expect(keys).toEqual(["second-action"]);
});

test("an unacknowledged message with a different project directory stays locked", async () => {
  const storage = waiting();
  const client = new LocalClient({ storage });
  await client.connect(
    connection({
      request: async () => ({ ...directory, projects: [{ ...project, rootPath: "/different" }] }),
    }),
  );
  expect(client.snapshot().returnableId).toBeUndefined();
  await expect(client.returnToDraft("p", "action")).rejects.toThrow();
  expect(client.snapshot().pending?.clientActionId).toBe("action");
});

test("two failed history checks never authorize returning a pending action to editing", async () => {
  const storage = waiting();
  const client = new LocalClient({ storage });
  const methods: string[] = [];
  await client.connect(
    connection({
      request: async (method) => {
        if (method === "session.creation.get")
          throw new KotoTransportError(
            createKotoError("invalid_request", "unsupported method", false),
          );
        methods.push(method);
        if (method === "project.list") return directory;
        if (method === "session.list") throw Error("timeout");
        throw Error("unexpected write");
      },
    }),
  );
  expect(client.snapshot().returnableId).toBeUndefined();
  await expect(client.refreshSession()).rejects.toThrow("receipt_unavailable");
  await expect(client.returnToDraft("p", "action")).rejects.toThrow();
  expect(storage.load()?.pending?.clientActionId).toBe("action");
  expect(methods).toEqual(["project.list", "session.list", "session.list"]);
});

test.each(["timeout", "invalid", "ambiguous"])(
  "the final check cannot unlock an unknown send on %s history",
  async (failure) => {
    const storage = waiting();
    const client = new LocalClient({ storage });
    let initial = true;
    const reads: string[] = [];
    await client.connect(
      history(async () => {
        if (initial) return beforeAcceptance;
        if (failure === "timeout") throw Error("timeout");
        if (failure === "invalid") return { ...snapshot, session: null };
        return { ...snapshot, recentEvents: [{ ...accepted, seq: 1 }, accepted] };
      }, reads),
    );
    expect(client.snapshot().returnableId).toBe("action");
    initial = false;
    await expect(client.returnToDraft("p", "action")).rejects.toThrow("receipt_unavailable");
    expect(client.snapshot().returnableId).toBeUndefined();
    expect(storage.load()?.pending?.clientActionId).toBe("action");
    expect(client.snapshot().composer).toBeUndefined();
    await expect(client.createSession({ prompt: "again" })).rejects.toThrow();
    expect(reads).toEqual([
      "project.list",
      "session.list",
      "session.snapshot",
      "session.list",
      "session.snapshot",
    ]);
  },
);

test("a partial scan cannot confirm a receipt or authorize another send", async () => {
  const storage = waiting();
  const client = new LocalClient({ storage });
  const other = { ...session, sessionId: "other" };
  const reads: string[] = [];
  await client.connect(
    connection({
      request: async (method, params) => {
        if (method === "session.creation.get")
          throw new KotoTransportError(
            createKotoError("invalid_request", "unsupported method", false),
          );
        if (method === "project.list") return directory;
        if (method === "session.list")
          return { sessions: [session, other], machineSeq: 7, epochId: "epoch" };
        if (method === "session.snapshot") {
          reads.push(String(params.sessionId));
          if (params.sessionId === "s") return { ...snapshot, recentEvents: [accepted] };
          throw Error("timeout");
        }
        throw Error("unexpected write");
      },
    }),
  );
  expect(reads).toEqual(["s", "other"]);
  expect(client.snapshot().returnableId).toBeUndefined();
  expect(storage.load()?.pending?.clientActionId).toBe("action");
  expect(client.snapshot().session).toBeUndefined();
});

test("a late empty scan cannot override a newer failed check", async () => {
  const storage = waiting();
  const client = new LocalClient({ storage });
  const late = Promise.withResolvers<unknown>();
  const started = Promise.withResolvers<void>();
  let calls = 0;
  await client.connect(
    history(async () => {
      if (++calls === 1) return beforeAcceptance;
      if (calls === 2) {
        started.resolve();
        return late.promise;
      }
      throw Error("timeout");
    }),
  );
  const edit = client.returnToDraft("p", "action");
  await started.promise;
  await expect(client.refreshSession()).rejects.toThrow("receipt_unavailable");
  late.resolve(snapshot);
  await expect(edit).rejects.toThrow();
  expect(client.snapshot().returnableId).toBeUndefined();
  expect(storage.load()?.pending?.clientActionId).toBe("action");
});

test("a follow-up is pinned to the active session and persists before send; offline drafts cannot be redirected", async () => {
  const storage = memory();
  const client = new LocalClient({ storage });
  const commands: string[] = [];
  const open = () =>
    connection({
      async request(method, params, id) {
        if (method === "project.list") return directory;
        commands.push(method);
        if (method === "session.create") return created;
        expect(storage.load()?.pending).toMatchObject({
          clientActionId: id,
          sessionId: "s",
          input: { prompt: "continue" },
        });
        expect(params).toMatchObject({ sessionId: "s", prompt: "continue" });
        return {
          sessionId: "s",
          epochId: "epoch",
          sessionSeq: 2,
          queued: true,
          turn: { ...turn, prompt: "continue" },
        };
      },
      async subscribe(_, __, receive) {
        receive(snapshot);
        return () => {};
      },
    });
  await client.connect(open());
  client.selectProject("p");
  await client.createSession({ harnessId: "codex", prompt: "go" });
  client.disconnect();
  const draft = { projectId: "p", sessionId: "s", prompt: "continue" };
  expect(() => client.saveDraft({ ...draft, sessionId: "wrong" })).toThrow();
  client.saveDraft(draft);
  const restarted = new LocalClient({ storage });
  expect(restarted.snapshot().composer).toEqual(draft);
  await expect(restarted.promptSession(draft)).rejects.toThrow();
  await restarted.connect(open());
  await expect(restarted.promptSession({ ...draft, sessionId: "wrong" })).rejects.toThrow();
  await restarted.promptSession(draft);
  expect(restarted.snapshot().composer).toBeUndefined();
  expect(restarted.snapshot().pending).toBeUndefined();
  expect(commands).toEqual(["session.create", "session.prompt"]);
});

test("an authenticated Machine may reset its epoch without inheriting a live cursor or losing a draft", async () => {
  const storage = memory();
  storage.save({ version: 1, project, epochId: "epoch", session });
  const client = new LocalClient({ storage });
  let stale!: Parameters<LocalConnection["subscribe"]>[1];
  await client.connect(
    connection({
      subscribe: async (_, frame, base) => {
        stale = frame;
        base(snapshot);
        return () => {};
      },
    }),
  );
  client.saveDraft({ projectId: "p", sessionId: "s", prompt: "preserve" });
  const cursors: (number | undefined)[] = [];
  await client.connect(
    connection({
      epochId: "fresh",
      request: async () => ({ ...directory, epochId: "fresh" }),
      subscribe: async (_, __, base, after) => {
        cursors.push(after);
        base({
          ...snapshot,
          epochId: "fresh",
          sessionSeq: 1,
          session: { ...session, sessionSeq: 1 },
          recentEvents: [
            {
              ...accepted,
              seq: 1,
              epochId: "fresh",
              payload: { ...accepted.payload, text: "fresh" },
            },
          ],
        });
        return () => {};
      },
    }),
  );
  stale({ ...accepted, seq: 3 });
  expect(cursors).toEqual([undefined]);
  expect(client.snapshot()).toMatchObject({
    connected: true,
    detail: "ready",
    composer: { prompt: "preserve" },
    events: [{ payload: { text: "fresh" } }],
  });
  expect(storage.load()?.epochId).toBe("fresh");
});

test("cold offline selection restores each project's session, draft and pending independently", async () => {
  const storage = memory();
  const client = new LocalClient({ storage });
  const second = { ...project, projectId: "p2", rootPath: "/two" };
  await client.connect(
    connection({
      request: async (method) => {
        if (method === "project.list") return { ...directory, projects: [project, second] };
        if (method === "session.create") return created;
        throw Error("lost");
      },
      subscribe: async (_, __, base) => {
        base(snapshot);
        return () => {};
      },
    }),
  );
  client.selectProject("p");
  await client.createSession({ prompt: "go" });
  await expect(client.promptSession({ sessionId: "s", prompt: "uncertain" })).rejects.toThrow(
    "lost",
  );
  const offline = new LocalClient({ storage });
  expect(offline.snapshot().projects.map((p) => p.projectId)).toEqual(["p", "p2"]);
  offline.saveDraft({ projectId: "p", sessionId: "s", prompt: "next" });
  offline.selectProject("p2");
  expect(offline.snapshot().pending).toBeUndefined();
  offline.saveDraft({ projectId: "p2", prompt: "other" });
  const restored = new LocalClient({ storage });
  restored.selectProject("p");
  expect(restored.snapshot()).toMatchObject({
    session: { sessionId: "s" },
    pending: { input: { prompt: "uncertain" } },
    composer: { prompt: "next" },
  });
  restored.selectProject("p2");
  expect(restored.snapshot()).toMatchObject({ composer: { prompt: "other" }, connected: false });
});

test("a matching pending action in a new epoch is never inferred or resent", async () => {
  const storage = waiting();
  const client = new LocalClient({ storage });
  const calls: string[] = [];
  await client.connect(
    connection({
      epochId: "fresh",
      request: async (method) => {
        calls.push(method);
        return { ...directory, epochId: "fresh" };
      },
    }),
  );
  expect(calls).toEqual(["project.list"]);
  expect(client.snapshot().pending?.clientActionId).toBe("action");
  expect(client.snapshot().returnableId).toBeUndefined();
  expect(client.snapshot().connected).toBe(true);
  const manual = client.snapshot().manualReturnId;
  if (!manual) throw Error("manual review unavailable");
  await expect(client.returnToDraft("p", "action")).rejects.toThrow();
  await expect(client.createSession({ prompt: "retry" })).rejects.toThrow();
  await client.returnToDraft("p", manual);
  expect(calls).toEqual(["project.list"]);
  expect(storage.load()?.epochId).toBe("fresh");
  expect(client.snapshot().pending).toBeUndefined();
  expect(client.snapshot().composer?.prompt).toBe("go");
});

test("cold selection preserves older observed text across project switches and a short fresh snapshot", async ({
  onTestFinished,
}) => {
  const dir = mkdtempSync(join(tmpdir(), "koto-text-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const storage = new FileLocalStorage(dir);
  const projects = [project, { ...project, projectId: "p2", rootPath: "/two" }];
  let client = new LocalClient({ storage });
  let tail = false;
  const link = connection({
    request: async (method) => (method === "project.list" ? { ...directory, projects } : created),
    subscribe: async (_, __, base) => {
      const all = Array.from({ length: 201 }, (_, i) => ({
        ...accepted,
        seq: i + 1,
        payload: {
          ...accepted.payload,
          text: String(i),
          secret: { loopbackToken: "do-not-cache" },
        },
      }));
      base({
        ...snapshot,
        session: { ...session, sessionSeq: 201 },
        sessionSeq: 201,
        recentEvents: tail ? all.slice(-200) : all,
      });
      return () => {};
    },
  });
  await client.connect(link);
  client.selectProject("p");
  await client.createSession({ prompt: "go" });
  client.disconnect();
  tail = true;
  client = new LocalClient({ storage: new FileLocalStorage(dir) });
  expect(client.snapshot().events).toHaveLength(201);
  expect(JSON.stringify(client.snapshot().events)).not.toContain("do-not-cache");
  await client.connect(link);
  expect(client.snapshot().events[0]?.payload.text).toBe("0");
  client.selectProject("p2");
  client.disconnect();
  const offline = new LocalClient({ storage: new FileLocalStorage(dir) });
  offline.selectProject("p");
  expect(offline.snapshot().events).toHaveLength(201);
  expect(offline.snapshot().historyTruncated).toBe(false);
});

test("returning a pending action never discards a new draft", async () => {
  const client = new LocalClient({ storage: waiting() });
  await client.connect(history(async () => beforeAcceptance));
  client.saveDraft({ projectId: "p", prompt: "next" });
  await client.returnToDraft("p", "action");
  expect(client.snapshot()).toMatchObject({
    composer: { prompt: "next" },
    failed: { unconfirmed: true, input: { prompt: "go" } },
  });
});
test("a short server window is marked incomplete until a longer snapshot arrives", async () => {
  const client = new LocalClient({ storage: memory() });
  let full = false;
  await client.connect(
    connection({
      request: async (method) => (method === "project.list" ? directory : created),
      subscribe: async (_, __, base, cursor) => {
        expect(cursor).toBe(full ? 0 : undefined);
        base({
          ...snapshot,
          session: { ...session, sessionSeq: 2 },
          sessionSeq: 2,
          recentEvents: [...(full ? [{ ...accepted, seq: 1 }] : []), { ...accepted, seq: 2 }],
        });
        return () => {};
      },
    }),
  );
  client.selectProject("p");
  await client.createSession({ prompt: "go" });
  expect(client.snapshot().historyTruncated).toBe(true);
  full = true;
  await client.refreshSession(true);
  expect(client.snapshot().historyTruncated).toBe(false);
});

test("cursor zero replays a missing prefix without reapplying old events to live state", async () => {
  const client = new LocalClient({ storage: memory() });
  await client.connect(
    connection({
      request: async (method) => (method === "project.list" ? directory : created),
      subscribe: async (_, frame, base, cursor) => {
        if (cursor === 0) {
          frame({
            ...accepted,
            seq: 1,
            event: "session.turn.started",
            payload: { sessionId: "s", turnId: "obsolete" },
          });
          frame(accepted);
        } else
          base({
            ...snapshot,
            session: { ...session, sessionSeq: 2 },
            sessionSeq: 2,
            recentEvents: [accepted],
          });
        return () => {};
      },
    }),
  );
  client.selectProject("p");
  await client.createSession({ prompt: "go" });
  await client.refreshSession(true);
  expect(client.snapshot().historyTruncated).toBe(false);
  expect(client.snapshot().session?.activeTurnId).not.toBe("obsolete");
  expect(client.snapshot().events.map((e) => e.seq)).toEqual([1, 2]);
});

test.each([false, true])(
  "a late creation failure stays with its project (returned early %s)",
  async (early) => {
    const storage = memory();
    const client = new LocalClient({ storage, newId: () => "action" });
    const late = Promise.withResolvers<unknown>();
    const projects = [project, { ...project, projectId: "p2", rootPath: "/two" }];
    const reader = history(async () => beforeAcceptance);
    await client.connect({
      ...reader,
      request: async (method, params, id) => {
        if (method === "project.list") return { ...directory, projects };
        if (method === "session.create") return late.promise;
        return reader.request(method, params, id);
      },
      subscribe: async (_id, _event, receive) => {
        receive(snapshot);
        return () => {};
      },
    });
    client.selectProject("p");
    const sending = client.createSession({ prompt: "go" });
    client.selectProject("p2");
    client.saveDraft({ projectId: "p2", prompt: "other" });
    if (early) {
      client.selectProject("p");
      await client.refreshSession();
      expect(client.snapshot().returnableId).toBeUndefined();
      await expect(client.returnToDraft("p", "action")).rejects.toThrow();
    }
    late.reject(
      new KotoTransportError(createKotoError("internal_error", "failed", true, { sessionId: "s" })),
    );
    await expect(sending).rejects.toThrow("failed");
    if (!early) {
      expect(client.snapshot().failed).toBeUndefined();
      expect(client.snapshot().composer?.prompt).toBe("other");
      expect(storage.load()?.inactive?.[0]?.failed?.sessionId).toBe("s");
      client.selectProject("p");
    }
    expect(client.snapshot().pending).toBeUndefined();
    expect(client.snapshot().failed?.sessionId).toBe("s");
  },
);

test("manual review is unavailable offline, on a replaced project or after another reset with stale confirmation", async () => {
  const storage = waiting();
  const client = new LocalClient({ storage });
  const service = (epochId: string, rootPath = project.rootPath) =>
    connection({
      epochId,
      request: async () => ({ ...directory, epochId, projects: [{ ...project, rootPath }] }),
    });
  await client.connect(service("new"));
  const manual = client.snapshot().manualReturnId;
  if (!manual) throw Error("missing manual review");
  client.disconnect();
  expect(client.snapshot().manualReturnId).toBeUndefined();
  await expect(client.returnToDraft("p", manual)).rejects.toThrow();
  await client.connect(service("new", "/changed"));
  expect(client.snapshot().manualReturnId).toBeUndefined();
  await expect(client.returnToDraft("p", manual)).rejects.toThrow();
  await client.connect(service("third"));
  await expect(client.returnToDraft("p", manual)).rejects.toThrow();
  expect(client.snapshot().pending?.clientActionId).toBe("action");
});

test("manual recovery keeps a follow-up bound to its original session and preserves later edits", async () => {
  const storage = memory();
  storage.save({
    version: 1,
    project,
    session,
    epochId: "epoch",
    pending: {
      sessionId: "s",
      clientActionId: "action",
      createdAt: timestamp,
      input: { prompt: "go" },
    },
  });
  const client = new LocalClient({ storage });
  const calls: string[] = [];
  await client.connect(
    connection({
      epochId: "fresh",
      request: async (method) => {
        calls.push(method);
        return { ...directory, epochId: "fresh" };
      },
      subscribe: async (id, _event, base) => {
        calls.push(id);
        base({ ...snapshot, epochId: "fresh", recentEvents: [] });
        return () => {};
      },
    }),
  );
  const manual = client.snapshot().manualReturnId;
  if (!manual) throw Error("missing manual review");
  client.saveDraft({ projectId: "p", sessionId: "s", prompt: "next" });
  await client.returnToDraft("p", manual);
  expect(calls).toEqual(["project.list", "s"]);
  expect(client.snapshot()).toMatchObject({
    detail: "ready",
    composer: { prompt: "next" },
    failed: { sessionId: "s", unconfirmed: true, input: { prompt: "go" } },
  });
  expect(storage.load()?.epochId).toBe("fresh");
  await expect(client.createSession({ prompt: "wrong" })).rejects.toThrow();
});

async function reviewMissingReceipt(client: LocalClient) {
  await client.refreshSession();
  const id = client.snapshot().returnableId;
  if (!id) throw Error("missing receipt check");
  await client.returnToDraft("p", id);
  return id;
}

function textAttachment(name: string) {
  return {
    filename: `${name}.txt`,
    source: "paste_text" as const,
    mimeType: "text/plain",
    bytes: Buffer.from(name.repeat(11000)),
  };
}

test.each([true, false])(
  "a lost retry in a partially created session has only one owner (new draft %s)",
  async (newDraft) => {
    const dir = mkdtempSync(join(tmpdir(), "koto-partial-"));
    const storage = new FileLocalStorage(dir);
    const client = new LocalClient({ storage });
    const input = { prompt: "old", harnessId: "codex" as const };
    const target = { projectId: "p" };
    const writes: string[] = [];
    const reader = history(async () => beforeAcceptance);
    try {
      await client.connect({
        ...reader,
        uploadAttachment: ({ filename, bytes }) =>
          uploadText(Buffer.from(bytes).toString(), filename),
        async request(method, params, id) {
          if (method === "session.create") {
            writes.push(method);
            throw new KotoTransportError(
              createKotoError("internal_error", "launch failed", true, { sessionId: "s" }),
            );
          }
          if (method === "session.prompt") {
            writes.push(method);
            if (writes.length === 2) throw Error("lost reply");
            return {
              sessionId: "s",
              turn: { ...turn, prompt: "old" },
              epochId: "epoch",
              sessionSeq: 2,
              queued: false,
            };
          }
          return reader.request(method, params, id);
        },
        async subscribe(_, __, receive) {
          receive(snapshot);
          return () => {};
        },
      });
      client.selectProject("p");
      client.attachBytes(target, textAttachment("旧"));
      await expect(client.createSession(input)).rejects.toThrow("launch failed");
      const failed = client.snapshot().failed;
      if (!failed) throw Error("missing failure");
      await expect(client.retryFailed(failed.clientActionId)).rejects.toThrow("lost reply");
      if (newDraft) {
        client.saveDraft({ ...target, ...input, prompt: "new" });
        client.attachBytes(target, textAttachment("新"));
      }
      const draft = client.snapshot().composer;
      const id = await reviewMissingReceipt(client);
      expect(client.snapshot().composer).toEqual(draft);
      expect(client.snapshot().failed).toMatchObject({
        unconfirmed: true,
        attachments: failed.attachments,
      });
      await expect(client.createSession({ ...input, prompt: "new" })).rejects.toThrow(
        "unresolved_failure",
      );
      expect(writes).toEqual(["session.create", "session.prompt"]);
      if (draft) {
        await client.retryFailed(id);
        expect(client.snapshot().composer).toEqual({ ...draft, sessionId: "s" });
      } else {
        client.discardFailed(id);
        expect(client.snapshot().composer).toBeUndefined();
      }
      expect(readdirSync(join(dir, "attachments"))).toEqual(
        draft?.attachments?.map((a) => a.id) ?? [],
      );
    } finally {
      client.disconnect();
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test("manual resend preserves quoted text and file order while retaining the next draft", async () => {
  const dir = mkdtempSync(join(tmpdir(), "koto-resend-"));
  const client = new LocalClient({ storage: new FileLocalStorage(dir) });
  const target = { projectId: "p", sessionId: "s" };
  const base = afterAcceptance;
  const reader = history(async () => base);
  const writes: unknown[] = [];
  const uploads: string[] = [];
  try {
    await client.connect({
      ...reader,
      async uploadAttachment({ filename, bytes }) {
        const text = Buffer.from(bytes).toString();
        uploads.push(text.slice(0, 1));
        const result = await uploadText(text, filename);
        result.attachment.attachmentId = `file${uploads.length}`;
        return result;
      },
      async request(method, params, id) {
        if (method === "session.create") return created;
        if (method === "session.prompt") {
          writes.push(params);
          if (writes.length === 1) throw Error("lost");
          return { sessionId: "s", turn, epochId: "epoch", sessionSeq: 2, queued: false };
        }
        return reader.request(method, params, id);
      },
      async subscribe(_, __, receive) {
        receive(base);
        return () => {};
      },
    });
    client.selectProject("p");
    await client.createSession({ prompt: "go" });
    client.quoteMessage(target, accepted.seq);
    client.attachBytes(target, textAttachment("甲"));
    client.attachBytes(target, textAttachment("乙"));
    await expect(client.promptSession({ sessionId: "s", prompt: "old" })).rejects.toThrow("lost");
    client.saveDraft({ ...target, prompt: "new" });
    client.attachBytes(target, textAttachment("丙"));
    const next = client.snapshot().composer;
    const id = await reviewMissingReceipt(client);
    await expect(client.promptSession({ sessionId: "s", prompt: "new" })).rejects.toThrow(
      "unresolved_failure",
    );
    expect(writes).toHaveLength(1);
    await client.retryFailed(id);
    expect(uploads).toEqual(["甲", "乙", "甲", "乙"]);
    expect(writes).toMatchObject([
      { prompt: "> go\n\nold", attachmentIds: ["file1", "file2"] },
      { prompt: "> go\n\nold", attachmentIds: ["file3", "file4"] },
    ]);
    expect(client.snapshot().composer).toEqual(next);
    expect(readdirSync(join(dir, "attachments"))).toEqual(next?.attachments?.map((a) => a.id));
  } finally {
    client.disconnect();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a newer draft cannot replace a rejected text message without resolving it first", async () => {
  const client = new LocalClient({ storage: memory() });
  await client.connect(
    connection({
      request: async (method) => {
        if (method === "project.list") return directory;
        throw new KotoTransportError(createKotoError("forbidden", "blocked", false));
      },
    }),
  );
  client.selectProject("p");
  await expect(client.createSession({ prompt: "old" })).rejects.toThrow("blocked");
  client.saveDraft({ projectId: "p", prompt: "new" });
  await expect(client.createSession({ prompt: "new" })).rejects.toThrow("unresolved_failure");
  expect(client.snapshot().failed?.input.prompt).toBe("old");
  expect(client.snapshot().composer?.prompt).toBe("new");
});

test("manual workspace refresh reads projects without creating a session or accepting a late directory", async () => {
  const client = new LocalClient({ storage: memory() });
  let result: unknown = directory;
  const requests: string[] = [];
  await client.connect(
    connection({
      request: async (method) => {
        requests.push(method);
        return result;
      },
    }),
  );
  result = { ...directory, projects: [{ ...project, projectId: "new" }] };
  await client.refreshWorkspace();
  expect(client.snapshot().projects.map((p) => p.projectId)).toEqual(["new"]);
  const gate = Promise.withResolvers<unknown>();
  result = gate.promise;
  const late = client.refreshWorkspace();
  await client.connect(connection());
  gate.resolve({ ...directory, projects: [] });
  await expect(late).rejects.toThrow();
  expect(client.snapshot().projects.map((p) => p.projectId)).toEqual(["p"]);
  expect(requests).toEqual(["project.list", "project.list", "project.list"]);
});

test("a session list selects independent drafts within one project and restores offline", async () => {
  const storage = memory();
  const client = new LocalClient({ storage });
  const sessions = [
    session,
    { ...session, sessionId: "second", cwd: "/wt", worktreeId: "wt", branch: "feature" },
  ];
  await client.connect(
    connection({
      request: async (method) =>
        method === "project.list" ? directory : { ...directory, sessions },
      subscribe: async (id, _, receive) => {
        const selected = sessions.find((s) => s.sessionId === id);
        if (!selected) throw Error("wrong session");
        receive({ ...snapshot, session: selected });
        return () => {};
      },
    }),
  );
  await client.requestSessions();
  client.startSession("p");
  const draft = {
    projectId: "p",
    prompt: "create",
    harnessId: "codex",
    model: "model",
    thinkingLevel: "high",
    runtimeMode: "approval-required",
    createWorktree: {
      branch: "manual/branch",
      createBranch: true,
      baseBranch: "main",
      runSetupCommand: true,
    },
  } as const;
  client.saveDraft(draft);
  await client.selectSession("s");
  client.saveDraft({ projectId: "p", sessionId: "s", prompt: "first" });
  await client.selectSession("second");
  expect(client.snapshot()).toMatchObject({
    session: { cwd: "/wt" },
    composer: undefined,
    detail: "ready",
  });
  const restored = new LocalClient({ storage });
  expect(restored.snapshot().sessions.map((s) => s.sessionId)).toEqual(["s", "second"]);
  await restored.selectSession("s");
  expect(restored.snapshot().composer?.prompt).toBe("first");
  restored.startSession("p");
  expect(restored.snapshot().composer).toEqual(draft);
  await expect(restored.selectSession("absent")).rejects.toThrow();
});
test.each(["internal_error", "timeout"] as const)(
  "Worktree initialization %s returns a complete editable draft",
  async (code) => {
    const storage = memory();
    const client = new LocalClient({ storage, newId: () => "action" });
    const branch = {
      projectId: "p",
      isGitRepository: true,
      branches: [{ name: "main", isCurrent: true, isRemote: false }],
    };
    await client.connect(
      connection({
        request: async (method) => {
          if (method === "project.list") return directory;
          if (method === "project.branches.list") return branch;
          if (method === "worktree.list") return { ...directory, worktrees: [] };
          throw new KotoTransportError(
            createKotoError(code, "setup", true, {
              setupCommand: "exit 1",
              ...(code === "timeout" ? { timeoutMs: 1 } : { exitCode: 1 }),
            }),
          );
        },
      }),
    );
    client.startSession("p");
    expect(await client.requestWorkspaceOptions("p")).toEqual({ branches: branch, worktrees: [] });
    const input = {
      prompt: "first",
      harnessId: "codex",
      model: "model",
      runtimeMode: "approval-required",
      thinkingLevel: "high",
      createWorktree: { branch: "feat/manual", baseBranch: "main", runSetupCommand: true },
    } as const;
    client.saveDraft({ projectId: "p", ...input });
    await expect(client.createSession(input)).rejects.toThrow();
    const restarted = new LocalClient({ storage });
    restarted.editFailed("action");
    expect(restarted.snapshot().composer).toEqual({ ...input, projectId: "p" });
    expect(restarted.snapshot().failed).toBeUndefined();
  },
);
test("strategy optimistic patches serialize, coalesce and fence pending sends", async () => {
  const client = new LocalClient({ storage: memory() });
  const requests: unknown[] = [];
  const gate = Promise.withResolvers<void>();
  await client.connect(
    connection({
      request: async (method, params) => {
        if (method === "project.list") return directory;
        if (method === "session.create") return created;
        requests.push(params);
        if (method === "session.strategy.update") {
          if (requests.length === 1) await gate.promise;
          return { ...created, session: { ...session, model: "one", ...params } };
        }
        return { sessionId: "s", turn, queued: true, epochId: "epoch", sessionSeq: 2 };
      },
      subscribe: async (_, __, receive) => {
        receive(snapshot);
        return () => {};
      },
    }),
  );
  client.startSession("p");
  await client.createSession({ prompt: "go" });
  const first = client.updateStrategy({ sessionId: "s", model: "one" });
  const second = client.updateStrategy({ sessionId: "s", model: "two" });
  const last = client.updateStrategy({ sessionId: "s", thinkingLevel: "high", model: "three" });
  const send = client.promptSession({ sessionId: "s", prompt: "later" });
  const result = Promise.all([first, second, last, send]);
  expect(client.snapshot().session).toMatchObject({ model: "three", thinkingLevel: "high" });
  expect(requests).toHaveLength(1);
  gate.resolve();
  await result;
  expect(requests).toEqual([
    { sessionId: "s", model: "one" },
    { sessionId: "s", model: "three", thinkingLevel: "high" },
    { sessionId: "s", prompt: "later" },
  ]);
});
test("a failed strategy rolls back the unsaved field and blocks the waiting prompt", async () => {
  const client = new LocalClient({ storage: memory() });
  const requests: string[] = [];
  await client.connect(
    connection({
      request: async (method) => {
        if (method === "project.list") return directory;
        if (method === "session.create") return created;
        requests.push(method);
        throw Error("declined");
      },
      subscribe: async (_, __, receive) => {
        receive(snapshot);
        return () => {};
      },
    }),
  );
  client.startSession("p");
  await client.createSession({ prompt: "go" });
  client.saveDraft({ projectId: "p", sessionId: "s", prompt: "later" });
  const patch = client.updateStrategy({ sessionId: "s", runtimeMode: "auto" });
  const send = client.promptSession({ sessionId: "s", prompt: "later" });
  expect(await Promise.allSettled([patch, send])).toMatchObject([
    { status: "rejected" },
    { status: "rejected" },
  ]);
  expect(requests).toEqual(["session.strategy.update"]);
  expect(client.snapshot()).toMatchObject({
    session: { runtimeMode: "approval-required" },
    composer: { prompt: "later" },
  });
});
test("deleting the active session cannot hide an earlier failed new-session message", async () => {
  const client = new LocalClient({ storage: memory() });
  await client.connect(
    connection({
      request: async (method) => {
        if (method === "project.list") return directory;
        if (method === "session.list") return { ...directory, sessions: [session] };
        if (method === "session.delete")
          return { ...directory, deleted: true, worktreeRemoved: false, sessionId: "s" };
        throw new KotoTransportError(createKotoError("forbidden", "rejected", false));
      },
      subscribe: async (_, __, receive) => {
        receive(snapshot);
        return () => {};
      },
    }),
  );
  client.startSession("p");
  await client.requestSessions();
  await expect(client.createSession({ prompt: "original" })).rejects.toThrow();
  await client.selectSession("s");
  await client.deleteSession("s", { confirmed: true });
  client.startSession("p");
  expect(client.snapshot().failed?.input.prompt).toBe("original");
});
test("opening a directory without selecting a project still restores offline", async ({
  onTestFinished,
}) => {
  const base = mkdtempSync(join(tmpdir(), "koto-core-directory-"));
  onTestFinished(() => rmSync(base, { recursive: true, force: true }));
  const open = () => new LocalClient({ storage: new FileLocalStorage(base) });
  const client = open();
  let rows = [session];
  await client.connect(
    connection({
      request: async (method) =>
        method === "project.list" ? directory : { ...directory, sessions: rows },
    }),
  );
  await client.requestSessions();
  expect(client.snapshot().project).toBeUndefined();
  const restored = open();
  expect(restored.snapshot()).toMatchObject({
    machineId: "local",
    project: undefined,
    sessions: [session],
  });
  await restored.selectSession("s");
  expect(restored.snapshot().session?.title).toBe("code");
  const next = open();
  await next.connect(
    connection({
      request: async (method) =>
        method === "project.list" ? directory : { ...directory, sessions: rows },
    }),
  );
  rows = [];
  await next.requestSessions();
  expect(open().sessionDirectory()).toEqual({ projects: [project], sessions: [] });
});
test("a new project discovered by a refreshed session directory can be selected without changing an active draft", async () => {
  const client = new LocalClient({ storage: memory() });
  const projects = [project];
  const other = { ...project, projectId: "other", rootPath: "/other" };
  const sibling = { ...session, sessionId: "sibling" };
  const sessions = [session, sibling];
  await client.connect(
    connection({
      request: async (method) =>
        method === "project.list" ? { ...directory, projects } : { ...directory, sessions },
      subscribe: async (id, _, receive) => {
        const found = sessions.find((s) => s.sessionId === id);
        if (!found) throw Error("unknown");
        receive({ ...snapshot, session: found });
        return () => {};
      },
    }),
  );
  await client.requestSessions();
  await client.selectSession("s");
  client.saveDraft({ sessionId: "s", projectId: "p", prompt: "draft" });
  await client.selectSession("sibling");
  client.selectProject("p", "s");
  expect(client.snapshot().composer?.prompt).toBe("draft");
  projects.push(other);
  await client.requestSessions();
  expect(client.sessionDirectory().projects).toHaveLength(2);
  expect(client.snapshot().composer?.prompt).toBe("draft");
});
test("reconnect checks a switched-away prompt only against its own session, keeping both drafts", async () => {
  const storage = memory();
  const sibling = { ...session, sessionId: "b" };
  const sessions = [session, sibling];
  const writes: string[] = [];
  const reads: unknown[] = [];
  const open = () =>
    connection({
      request: async (method, params) => {
        if (method === "project.list") return directory;
        if (method === "session.list") return { ...directory, sessions };
        if (method === "session.prompt.get") throw Error("unsupported");
        if (method === "session.snapshot") {
          reads.push(params.sessionId);
          return { ...snapshot, recentEvents: [accepted] };
        }
        writes.push(method);
        throw Error("lost");
      },
      subscribe: async (id, _, receive) => {
        receive({ ...snapshot, session: id === "s" ? session : sibling });
        return () => {};
      },
    });
  const client = new LocalClient({ storage, newId: () => "action" });
  await client.connect(open());
  await client.requestSessions();
  await client.selectSession("s");
  await expect(client.promptSession({ sessionId: "s", prompt: "go" })).rejects.toThrow();
  client.saveDraft({ projectId: "p", sessionId: "s", prompt: "new" });
  await client.selectSession("b");
  client.saveDraft({ projectId: "p", sessionId: "b", prompt: "sibling" });
  client.disconnect();
  const restarted = new LocalClient({ storage });
  await restarted.connect(open());
  expect(restarted.snapshot().composer?.prompt).toBe("sibling");
  await restarted.selectSession("s");
  expect(restarted.snapshot()).toMatchObject({ composer: { prompt: "new" }, pending: undefined });
  await restarted.selectSession("b");
  expect(restarted.snapshot().composer?.prompt).toBe("sibling");
  expect(reads).toEqual(["s"]);
  expect(writes).toEqual(["session.prompt"]);
});
test("new edits made while waiting for strategy sync are never sent or discarded", async () => {
  const client = new LocalClient({ storage: memory() });
  const gate = Promise.withResolvers<void>();
  const writes: string[] = [];
  await client.connect(
    connection({
      request: async (method) => {
        if (method === "project.list") return directory;
        if (method === "session.create") return created;
        if (method === "session.strategy.update") {
          await gate.promise;
          return created;
        }
        writes.push(method);
        return { sessionId: "s", turn, queued: true, epochId: "epoch", sessionSeq: 2 };
      },
      subscribe: async (_, __, receive) => {
        receive(snapshot);
        return () => {};
      },
    }),
  );
  client.startSession("p");
  await client.createSession({ prompt: "go" });
  client.saveDraft({ projectId: "p", sessionId: "s", prompt: "old" });
  const patch = client.updateStrategy({ sessionId: "s", model: "saved" });
  const send = client.promptSession({ sessionId: "s", prompt: "old" });
  client.saveDraft({ projectId: "p", sessionId: "s", prompt: "changed" });
  gate.resolve();
  await patch;
  await expect(send).rejects.toThrow();
  expect(writes).toEqual([]);
  expect(client.snapshot().composer?.prompt).toBe("changed");
});
test("an authoritative directory refresh invalidates removed session links and late list responses", async () => {
  const client = new LocalClient({ storage: memory() });
  const gate = Promise.withResolvers<unknown>();
  let requests = 0;
  await client.connect(
    connection({
      request: async (method) => {
        if (method === "project.list") return directory;
        if (++requests === 2) return gate.promise;
        return { ...directory, sessions: requests === 1 ? [session] : [] };
      },
      subscribe: async (_, __, receive) => {
        receive(snapshot);
        return () => {};
      },
    }),
  );
  await client.requestSessions();
  await client.selectSession("s");
  client.saveDraft({ projectId: "p", sessionId: "s", prompt: "offline" });
  const late = client.requestSessions();
  await client.requestSessions();
  gate.resolve({ ...directory, sessions: [session] });
  await expect(late).rejects.toThrow();
  expect(client.sessionDirectory().sessions).toEqual([]);
  expect(() => client.selectProject("p", "s")).toThrow("session_not_synced");
  await expect(client.promptSession({ sessionId: "s", prompt: "offline" })).rejects.toThrow();
  expect(client.snapshot().composer?.prompt).toBe("offline");
});

test("truncated 200-event history cannot authorize a second creation after a lost receipt", async () => {
  const client = new LocalClient({ storage: waiting() });
  const methods: string[] = [];
  const sessionSeq = 202;
  await client.connect(
    history(
      async () => ({
        ...snapshot,
        sessionSeq,
        session: { ...session, sessionSeq },
        recentEvents: Array.from({ length: 200 }, (_, i) => unrelatedEvent(i + 3)),
      }),
      methods,
    ),
  );
  expect(client.snapshot().returnableId).toBeUndefined();
  await expect(client.returnToDraft("p", "action")).rejects.toThrow();
  await expect(client.createSession({ prompt: "go" })).rejects.toThrow();
  expect(client.snapshot().pending?.clientActionId).toBe("action");
  expect(methods).not.toContain("session.create");
});

test("a late creation receipt preserves both the new-project draft and the discovered session draft", async () => {
  const storage = waiting();
  const client = new LocalClient({ storage });
  let delivered = false;
  await client.connect({
    ...history(async () => (delivered ? afterAcceptance : beforeAcceptance)),
    subscribe: async (_id, _onFrame, receive) => {
      receive(afterAcceptance);
      return () => {};
    },
  });
  const upcoming = {
    projectId: "p",
    prompt: "B",
    createWorktree: { branch: "next", createBranch: true },
  };
  client.saveDraft(upcoming);
  await client.requestSessions();
  await client.selectSession("s");
  const sessionDraft = { projectId: "p", sessionId: "s", prompt: "C" };
  client.saveDraft(sessionDraft);
  delivered = true;
  client.startSession("p");
  client.reviewCreation("p", "action");
  await client.refreshSession();
  expect(client.snapshot().pending).toBeUndefined();
  expect(client.snapshot().composer).toEqual(sessionDraft);
  client.saveDraft({ ...sessionDraft, prompt: "C2" });
  client.disconnect();
  const restored = new LocalClient({ storage });
  restored.startSession("p");
  expect(restored.snapshot().composer).toEqual(upcoming);
  await restored.selectSession("s");
  expect(restored.snapshot().composer).toEqual({ ...sessionDraft, prompt: "C2" });
});

test.each([
  [
    "Git add failed",
    { projectId: "p", branch: "feature", path: "/worktree", stderr: "access denied" },
    true,
  ],
  [
    "different project",
    { projectId: "other", branch: "feature", path: "/worktree", stderr: "access denied" },
    false,
  ],
  ["generic Git failure", { projectId: "p", branch: "feature", stderr: "unknown" }, false],
] as const)(
  "only a definite worktree failure unlocks editing (%s)",
  async (_, details, rejected) => {
    const storage = memory();
    const client = new LocalClient({ storage, newId: () => "action" });
    await client.connect(
      connection({
        request: async (method) => {
          if (method === "project.list") return directory;
          throw new KotoTransportError(createKotoError("internal_error", "failed", false, details));
        },
      }),
    );
    client.startSession("p");
    const input = {
      prompt: "first",
      createWorktree: { branch: "feature", createBranch: true, baseBranch: "main" },
    };
    client.saveDraft({ projectId: "p", ...input });
    await expect(client.createSession(input)).rejects.toThrow("failed");
    const restored = new LocalClient({ storage });
    if (rejected) {
      restored.editFailed("action");
      expect(restored.snapshot().composer).toEqual({ projectId: "p", ...input });
    } else {
      expect(restored.snapshot().pending?.clientActionId).toBe("action");
      expect(() => restored.editFailed("action")).toThrow();
    }
  },
);

test.each(["switch", "reconnect", "removed"])(
  "a queued strategy stays on its original session and connection after %s",
  async (action) => {
    const client = new LocalClient({ storage: memory() });
    const gate = Promise.withResolvers<void>();
    const requests: unknown[] = [];
    const second = { ...session, sessionId: "b" };
    let sessions = [session, second];
    const link = () =>
      connection({
        request: async (method, params) => {
          if (method === "project.list") return directory;
          if (method === "session.list") return { ...directory, sessions };
          requests.push(params);
          if (params.sessionId === "s") await gate.promise;
          return { ...created, session: { ...session, ...params } };
        },
        subscribe: async (id, _, receive) => {
          receive({ ...snapshot, session: id === "b" ? second : session });
          return () => {};
        },
      });
    await client.connect(link());
    await client.requestSessions();
    await client.selectSession("s");
    const writes = Promise.allSettled([
      client.updateStrategy({ sessionId: "s", model: "one" }),
      client.updateStrategy({ sessionId: "s", runtimeMode: "auto" }),
    ]);
    await client.selectSession("b");
    await client.updateStrategy({ sessionId: "b", model: "other" });
    if (action === "reconnect") await client.connect(link());
    if (action === "removed") {
      sessions = [second];
      await client.requestSessions();
    }
    gate.resolve();
    const result = await writes;
    expect(requests).toEqual([
      { sessionId: "s", model: "one" },
      { sessionId: "b", model: "other" },
      ...(action === "switch" ? [{ sessionId: "s", runtimeMode: "auto" }] : []),
    ]);
    if (action === "switch") {
      expect(result.map((r) => r.status)).toEqual(["fulfilled", "fulfilled"]);
      expect(client.snapshot().sessions.find((s) => s.sessionId === "s")?.runtimeMode).toBe("auto");
      expect(client.snapshot().session).toMatchObject({
        sessionId: "b",
        model: "other",
        runtimeMode: "approval-required",
      });
    } else expect(result[1]?.status).toBe("rejected");
  },
);
test("composer completion derives the directory from the active project and withholds local skill paths", async () => {
  const client = new LocalClient({ storage: memory() });
  await client.connect(
    connection({
      request: async (method, params) => {
        if (method === "project.list") return directory;
        expect(params.cwd).toBe("/repo");
        if (method === "project.files.search")
          return {
            cwd: "/repo",
            query: "src",
            files: [
              { relativePath: "src/app.ts", basename: "app.ts", directory: "src", isImage: false },
            ],
            truncated: false,
          };
        if (method === "harness.skills.list")
          return {
            cwd: "/repo",
            harnessId: "codex",
            skills: [
              {
                name: "test",
                description: "运行",
                scope: "project",
                path: "/private/test",
                userInvocationOnly: false,
              },
            ],
            refreshedAt: timestamp,
          };
        throw Error(method);
      },
    }),
  );
  client.selectProject("p");
  const target = { projectId: "p", harnessId: "codex" };
  await expect(client.complete({ ...target, kind: "file", query: "src" })).resolves.toEqual([
    {
      label: "app.ts",
      detail: "src/app.ts",
      token: "[app.ts](src/app.ts)",
      kind: "file",
      path: "src/app.ts",
      directory: "src",
    },
  ]);
  const slash = await client.complete(
    { ...target, kind: "slash", query: "test" },
    Array.from({ length: 60 }, (_, i) => `test-${i}`),
  );
  expect(slash[0]?.token).toBe("$test");
  expect(slash[0]?.prefix).toBe("/skill:");
  expect(slash[0]?.scope).toBe("project");
  expect(slash).toHaveLength(50);
  expect(await client.complete({ ...target, kind: "catalog", query: "" })).toEqual([
    { label: "test", token: "$test", detail: "运行", kind: "skill", prefix: "$", scope: "project" },
  ]);
  await expect(client.complete({ ...target, kind: "skill", query: "te" })).resolves.toEqual([
    { label: "test", detail: "运行", token: "$test", kind: "skill", prefix: "$", scope: "project" },
  ]);
  await expect(
    client.complete({ ...target, projectId: "wrong", kind: "file", query: "src" }),
  ).rejects.toThrow();
});

test("local stop never falls back to a Hub route or an old destructive RPC", async () => {
  const { requestLocalStop, preflightLocalStop } = await import("./index.ts");
  const calls: string[] = [];
  const proxy = connection({ request: async (method) => calls.push(method) });
  expect(await requestLocalStop(proxy, { mode: "confirmed-force" })).toBe("unsupported");
  expect(calls).toEqual([]);
  const old = connection({
    requestDrain: async (params) => {
      calls.push(params.action);
      throw new Error("not_found");
    },
  });
  expect(await preflightLocalStop(old)).toBeUndefined();
  expect(await requestLocalStop(old)).toBe("unsupported");
  expect(calls).toEqual(["preflight", "preflight"]);
});

test("waiting is cancellable and only explicit confirmation can interrupt active work", async () => {
  const { requestLocalStop } = await import("./index.ts");
  const calls: unknown[] = [];
  let activeTurns = 1;
  const controller = new AbortController();
  const local = connection({
    requestDrain: async (params) => {
      calls.push(params);
      if (params.action === "preflight")
        return {
          activeTurns,
          pendingApprovals: 0,
          activeTerminals: 0,
          inFlight: 0,
          draining: false,
        };
      if (params.action === "begin") {
        if (params.wait) controller.abort();
        return "started";
      }
      if (params.action === "cancel") return "cancelled";
      return "accepted";
    },
  });
  expect(await requestLocalStop(local)).toBe("busy");
  expect(calls).toEqual([{ action: "preflight" }]);
  expect(await requestLocalStop(local, { mode: "wait", signal: controller.signal })).toBe(
    "cancelled",
  );
  expect(calls.at(-1)).toEqual({ action: "cancel", lease: expect.any(String) });
  expect(await requestLocalStop(local, { mode: "confirmed-force" })).toBe("accepted");
  expect(calls.at(-1)).toEqual({
    action: "commit",
    lease: expect.any(String),
    confirmInterrupt: true,
  });
  activeTurns = 0;
  expect(await requestLocalStop(local)).toBe("accepted");
  expect(calls.at(-1)).toEqual({ action: "commit", lease: expect.any(String) });
});

test("live turn events immediately sync active session status into the directory list", async () => {
  const client = new LocalClient({ storage: memory() });
  let deliver: Parameters<LocalConnection["subscribe"]>[1] | undefined;
  await client.connect(
    connection({
      request: async (method) => {
        if (method === "project.list") return directory;
        if (method === "session.list") return { ...directory, sessions: [session] };
        throw Error(method);
      },
      subscribe: async (_id, onFrame, receive) => {
        deliver = onFrame;
        receive(snapshot);
        return () => {};
      },
    }),
  );
  await client.requestSessions();
  await client.selectSession(session.sessionId);
  expect(client.snapshot().sessions[0]?.status).toBe("running");

  deliver?.({
    type: "event",
    channel: `session:${session.sessionId}`,
    seq: 3,
    event: "session.turn.completed",
    timestamp: "2026-12-17T00:01:00.000Z",
    epochId: "epoch",
    payload: {
      sessionId: session.sessionId,
      turnId: "t",
      status: "completed",
      completedAt: "2026-12-17T00:01:00.000Z",
    },
  });
  expect(client.snapshot().sessions[0]?.status).toBe("idle");
  expect(client.snapshot().sessions[0]?.activeTurnId).toBeUndefined();
  expect(client.snapshot().sessions[0]?.lastActivityAt).toBe("2026-12-17T00:01:00.000Z");
  expect(client.sessionDirectory().sessions[0]?.status).toBe("idle");

  deliver?.({
    type: "event",
    channel: `session:${session.sessionId}`,
    seq: 4,
    event: "session.turn.started",
    timestamp: "2026-12-17T00:02:00.000Z",
    epochId: "epoch",
    payload: {
      sessionId: session.sessionId,
      turnId: "t2",
      startedAt: "2026-12-17T00:02:00.000Z",
    },
  });
  expect(client.snapshot().sessions[0]?.status).toBe("running");
  expect(client.snapshot().sessions[0]?.activeTurnId).toBe("t2");
  expect(client.sessionDirectory().sessions[0]?.status).toBe("running");
});

test("tracks queuedTurns lifecycle, supports edit/cancel queued turns, directory completion, worktree removal, and local handoff", async () => {
  const client = new LocalClient({ storage: memory() });
  let deliver: Parameters<LocalConnection["subscribe"]>[1] | undefined;
  const calls: Array<{ method: string; params: unknown }> = [];
  const queuedTurn = {
    turnId: "t-q1",
    sessionId: session.sessionId,
    status: "queued" as const,
    prompt: "排队原始消息",
    runtimeMode: "approval-required" as const,
    interactionMode: "default" as const,
    createdAt: timestamp,
  };
  const handoffSessionRecord = {
    ...session,
    sessionId: "s-handoff",
    harnessId: "claude" as const,
    title: "测试 → claude",
    activeTurnId: undefined,
    status: "idle" as const,
    handoffFromSessionId: session.sessionId,
    handoffSource: {
      sessionId: session.sessionId,
      machineId: "m",
      harnessId: "codex" as const,
      title: session.title,
      projectId: "p",
    },
    sessionSeq: 1,
  };
  const sampleBrief = {
    sourceSessionId: session.sessionId,
    sourceHarnessId: "codex" as const,
    sourceTitle: session.title,
    sourceProjectId: "p",
    sourceCwd: "/repo",
    workspace: {
      cwd: "/repo",
      isGitRepository: true,
      isDirty: false,
      changedFilesCount: 0,
    },
    recentTranscript: [],
    renderedPrompt: "# Structured Handoff Brief",
    generatedAt: timestamp,
  };

  await client.connect(
    connection({
      request: async (method, params) => {
        calls.push({ method, params });
        if (method === "machine.config.get") {
          return {
            config: {
              name: "Mac",
              localCeiling: "auto-dispatch",
              maxRuntimeMode: "auto-accept-edits",
              mindMaxRuntimeMode: "approval-required",
              allowRemoteTerminal: false,
            },
          };
        }
        if (method === "project.list") return directory;
        if (method === "session.list") return { ...directory, sessions: [session] };
        if (method === "project.files.search") {
          return {
            cwd: "/repo",
            query: "src",
            files: [
              {
                relativePath: "src/components",
                basename: "components",
                directory: "src",
                isImage: false,
                isDirectory: true,
              },
            ],
            truncated: false,
          };
        }
        if (method === "session.turn.update") {
          return {
            sessionId: session.sessionId,
            turn: { ...queuedTurn, prompt: "已编辑排队消息" },
            epochId: "epoch",
            sessionSeq: 4,
          };
        }
        if (method === "session.cancel") {
          return {
            sessionId: session.sessionId,
            turnId: "t-q1",
            cancelled: true,
            epochId: "epoch",
            sessionSeq: 5,
          };
        }
        if (method === "worktree.remove") {
          return {
            worktreeId: "wt-1",
            projectId: "p",
            removed: true,
            forced: false,
            epochId: "epoch",
            machineSeq: 3,
          };
        }
        if (method === "session.handoff.preview") {
          return { brief: sampleBrief, epochId: "epoch" };
        }
        if (method === "session.handoff") {
          return {
            session: handoffSessionRecord,
            brief: sampleBrief,
            epochId: "epoch",
            machineSeq: 4,
            sessionSeq: 1,
          };
        }
        throw Error(method);
      },
      subscribe: async (id, onFrame, receive) => {
        deliver = onFrame;
        if (id === "s-handoff") {
          receive({
            epochId: "epoch",
            sessionSeq: 1,
            session: handoffSessionRecord,
            queuedTurns: [],
            pendingRuntimeRequests: [],
            recentEvents: [],
            generatedAt: timestamp,
          });
        } else {
          receive(snapshot);
        }
        return () => {};
      },
    }),
  );

  await client.requestMachineConfig();
  expect(client.snapshot().maxRuntimeMode).toBe("auto-accept-edits");

  await client.requestSessions();
  await client.selectSession(session.sessionId);

  // Directory completion
  const completions = await client.complete({
    projectId: "p",
    sessionId: session.sessionId,
    harnessId: "codex",
    kind: "file",
    query: "src",
  });
  expect(completions).toEqual([
    {
      label: "components/",
      detail: "src/components/",
      token: "[components/](src/components/)",
      kind: "directory",
      path: "src/components",
      directory: "src",
    },
  ]);

  // Queued turn events
  deliver?.({
    type: "event",
    channel: `session:${session.sessionId}`,
    seq: 3,
    event: "session.turn.queued",
    timestamp,
    epochId: "epoch",
    payload: { sessionId: session.sessionId, turn: queuedTurn },
  });
  expect(client.snapshot().queuedTurns).toHaveLength(1);
  expect(client.snapshot().queuedTurns[0]?.prompt).toBe("排队原始消息");

  await client.updateQueuedTurn(session.sessionId, "t-q1", "已编辑排队消息");
  deliver?.({
    type: "event",
    channel: `session:${session.sessionId}`,
    seq: 4,
    event: "session.turn.updated",
    timestamp,
    epochId: "epoch",
    payload: { sessionId: session.sessionId, turn: { ...queuedTurn, prompt: "已编辑排队消息" } },
  });
  expect(client.snapshot().queuedTurns[0]?.prompt).toBe("已编辑排队消息");

  await client.cancelQueuedTurn(session.sessionId, "t-q1");
  deliver?.({
    type: "event",
    channel: `session:${session.sessionId}`,
    seq: 5,
    event: "session.turn.cancelled",
    timestamp,
    epochId: "epoch",
    payload: {
      sessionId: session.sessionId,
      turnId: "t-q1",
      status: "cancelled",
      completedAt: timestamp,
    },
  });
  expect(client.snapshot().queuedTurns).toEqual([]);
  // Cancelling a queued turn must NOT terminate the active running turn
  expect(client.snapshot().session?.activeTurnId).toBe("t");

  // Standalone worktree removal
  const removed = await client.removeWorktree("p", "wt-1", false);
  expect(removed.removed).toBe(true);
  expect(calls.some((c) => c.method === "worktree.remove")).toBe(true);

  // Local handoff preview & execution
  const preview = await client.previewHandoff({
    sourceSessionId: session.sessionId,
    targetHarnessId: "claude",
  });
  expect(preview.brief.renderedPrompt).toContain("Structured Handoff Brief");

  const handedOff = await client.handoffSession({
    sourceSessionId: session.sessionId,
    targetHarnessId: "claude",
    autoStartTurn: false,
  });
  expect(handedOff.session.sessionId).toBe("s-handoff");
  expect(client.snapshot().session?.sessionId).toBe("s-handoff");
  expect(client.snapshot().session?.handoffFromSessionId).toBe(session.sessionId);
});

test("offline navigation keeps the last readable text when the directory has advanced", async ({
  onTestFinished,
}) => {
  const dir = mkdtempSync(join(tmpdir(), "koto-offline-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const storage = new FileLocalStorage(dir);
  storage.history.save({ epochId: "epoch", session, events: [accepted] });
  storage.directoryCache.save({
    machineId: "local",
    epochId: "epoch",
    projects: [project],
    sessions: [{ ...session, sessionSeq: 3 }],
  });
  const client = new LocalClient({ storage: new FileLocalStorage(dir) });
  await client.selectSession("s");
  expect(client.snapshot()).toMatchObject({
    connected: false,
    detail: "idle",
    events: [{ payload: { text: "go" } }],
    session: { sessionSeq: 3 },
  });
});

test("an oversized newest history leaves all 64 smaller sessions readable after restart", async ({
  onTestFinished,
}) => {
  const dir = mkdtempSync(join(tmpdir(), "koto-history-budget-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const storage = new FileLocalStorage(dir, { historyBytes: 128 * 1024 });
  const large = { ...session, sessionId: "large" };
  storage.directoryCache.save({
    machineId: "local",
    epochId: "epoch",
    projects: [project],
    sessions: [session, large],
  });
  storage.history.save({ epochId: "epoch", session, events: [accepted] });
  for (let i = 1; i < 64; i++)
    storage.history.save({
      epochId: "epoch",
      session: { ...session, sessionId: String(i) },
      events: [],
    });
  storage.history.save({
    epochId: "epoch",
    session: large,
    events: [
      {
        ...accepted,
        channel: "session:large",
        payload: { ...accepted.payload, sessionId: "large", text: "x".repeat(128 * 1024) },
      },
    ],
  });
  await expect
    .poll(() => storage.history.load("large") === undefined, { timeout: 2000 })
    .toBe(true);
  const restarted = new FileLocalStorage(dir);
  const client = new LocalClient({ storage: restarted });
  await client.selectSession("large");
  await client.selectSession("s");
  expect(client.snapshot().events[0]?.payload.text).toBe("go");
  for (let i = 1; i < 64; i++)
    expect(restarted.history.load(String(i))?.session.sessionId).toBe(String(i));
});

test("background history eviction keeps newer sessions readable across restarts", async ({
  onTestFinished,
}) => {
  const dir = mkdtempSync(join(tmpdir(), "koto-quota-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const storage = new FileLocalStorage(dir);
  for (let i = 0; i <= 64; i++)
    storage.history.save({
      epochId: "epoch",
      session: { ...session, sessionId: String(i) },
      events: [],
    });
  await expect.poll(() => storage.history.load("0"), { timeout: 1500 }).toBeUndefined();
  expect(new FileLocalStorage(dir).history.load("64")?.session.title).toBe("code");
});

test("a recent session shows observed text four minutes later while resubscribing", async ({
  onTestFinished,
}) => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const client = new LocalClient({ storage: memory() });
  const gate = Promise.withResolvers<void>();
  let returning = false;
  await client.connect(
    connection({
      request: async (method) =>
        method === "project.list" ? directory : { ...directory, sessions: [session] },
      subscribe: async (_, __, receive) => {
        if (returning) await gate.promise;
        receive({ ...snapshot, recentEvents: [accepted] });
        return () => {};
      },
    }),
  );
  await client.requestSessions();
  await client.selectSession("s");
  client.startSession("p");
  vi.advanceTimersByTime(240_000);
  returning = true;
  const visible: unknown[] = [];
  client.subscribe((state) => visible.push(state.events[0]?.payload.text));
  const opening = client.selectSession("s");
  expect(visible[0]).toBe("go");
  expect(client.snapshot()).toMatchObject({
    detail: "loading",
    events: [{ payload: { text: "go" } }],
  });
  gate.resolve();
  await opening;
  expect(client.snapshot().detail).toBe("ready");
});

test("a reconnect waiting for the directory does not lock cached navigation or send a draft", async () => {
  const storage = memory();
  const client = new LocalClient({ storage });
  const sessions = [session, { ...session, sessionId: "b" }];
  const gate = Promise.withResolvers<void>();
  const writes: string[] = [];
  const link = connection({
    request: async (method) => {
      if (method === "project.list") return directory;
      if (method === "session.list") return { ...directory, sessions };
      writes.push(method);
      throw Error(method);
    },
    subscribe: async (id, _, receive) => {
      const selected = sessions.find((s) => s.sessionId === id);
      if (!selected) throw Error("unknown session");
      receive({ ...snapshot, session: selected });
      return () => {};
    },
  });
  await client.connect(link);
  await client.requestSessions();
  await client.selectSession("s");
  client.disconnect();
  const reconnecting = client.connect({
    ...link,
    request: async (method, params, id) => {
      await gate.promise;
      return link.request(method, params, id);
    },
  });
  await client.selectSession("b");
  client.saveDraft({ projectId: "p", sessionId: "b", prompt: "wait" });
  expect(client.snapshot()).toMatchObject({ connected: false, session: { sessionId: "b" } });
  gate.resolve();
  await reconnecting;
  expect(client.snapshot()).toMatchObject({
    detail: "ready",
    session: { sessionId: "b" },
    composer: { prompt: "wait" },
  });
  expect(writes).toEqual([]);
});

test("a clipped session snapshot restores final speed through an offline restart", async ({
  onTestFinished,
}) => {
  const dir = mkdtempSync(join(tmpdir(), "koto-speed-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const client = new LocalClient({ storage: new FileLocalStorage(dir) });
  const generationSpeed = {
    turnId: "t",
    tps: 10,
    generationMs: 500,
    outputTokens: 5,
    estimated: false,
  };
  await client.connect(
    createConnection(async (_, __, receive) => {
      receive({
        ...snapshot,
        generationSpeed,
        activeTurn: undefined,
        session: { ...session, activeTurnId: undefined, status: "idle" },
      });
      return () => {};
    }),
  );
  client.selectProject("p");
  await client.createSession({ prompt: "go" });
  expect(client.snapshot().generationSpeed).toEqual(generationSpeed);
  const restored = new LocalClient({ storage: new FileLocalStorage(dir) });
  expect(restored.snapshot().generationSpeed).toEqual(generationSpeed);
});

test("reconnect refreshes speed without a text delta and a null final result hides it", async () => {
  const client = new LocalClient({ storage: memory() });
  let emit!: Parameters<LocalConnection["subscribe"]>[1];
  const speed = { turnId: "t", tps: 10, generationMs: 500, outputTokens: 5, estimated: true };
  const draftSnapshot = {
    sessionId: "s",
    turnId: "t",
    chunkIndex: 1,
    text: "片段",
    thinking: "",
    toolCalls: [],
    updatedAt: timestamp,
  };
  await client.connect(
    createConnection(async (_, frame, receive) => {
      emit = frame;
      receive({ ...snapshot, draftSnapshot });
      return () => {};
    }),
  );
  client.selectProject("p");
  await client.createSession({ prompt: "go" });
  const updatedAt = new Date(Date.parse(timestamp) + 1000).toISOString();
  emit({
    type: "ephemeral",
    channel: "session:s",
    event: "turn_draft_snapshot",
    payload: { ...draftSnapshot, generationSpeed: speed, updatedAt },
  });
  expect(client.snapshot().generationSpeed).toEqual(speed);
  // A buffered burst can invalidate the sample in the same millisecond.
  emit({
    type: "ephemeral",
    channel: "session:s",
    event: "turn_draft_snapshot",
    payload: { ...draftSnapshot, updatedAt },
  });
  expect(client.snapshot().generationSpeed).toBeUndefined();
  emit({
    type: "ephemeral",
    channel: "session:s",
    event: "turn.generation_speed",
    payload: { sessionId: "s", turnId: "t", generationSpeed: speed, updatedAt },
  });
  expect(client.snapshot().generationSpeed).toEqual(speed);
  emit({
    ...accepted,
    seq: 3,
    event: "session.telemetry.updated",
    payload: { sessionId: "s", turnId: "t", generationSpeed: null, updatedAt },
  });
  expect(client.snapshot().generationSpeed).toBeUndefined();
  expect(client.snapshot().draft?.text).toBe("片段");
});

test("live generation speed is replaced by the final result and cleared on the next turn", async () => {
  const client = new LocalClient({ storage: memory() });
  let emit!: Parameters<LocalConnection["subscribe"]>[1];
  await client.connect(
    createConnection(async (_, frame, receive) => {
      emit = frame;
      receive(snapshot);
      return () => {};
    }),
  );
  client.selectProject("p");
  await client.createSession({ prompt: "go" });
  const speed = { turnId: "t", tps: 10, generationMs: 500, outputTokens: 5, estimated: true };
  const payload = { sessionId: "s", turnId: "t", generationSpeed: speed, updatedAt: timestamp };
  const live = {
    type: "ephemeral",
    channel: "session:s",
    event: "turn.generation_speed",
    payload,
  } as const;
  emit(live);
  expect(client.snapshot().generationSpeed).toEqual(speed);
  emit({ ...live, payload: { ...payload, generationSpeed: null } });
  expect(client.snapshot().generationSpeed).toBeUndefined();
  emit(live);
  const final = { ...speed, outputTokens: 6, tps: 12, estimated: false };
  emit({
    ...accepted,
    seq: 3,
    event: "session.telemetry.updated",
    payload: { ...payload, generationSpeed: final },
  });
  emit({
    ...accepted,
    seq: 4,
    event: "session.turn.cancelled",
    payload: {
      sessionId: "s",
      turnId: "t",
      status: "cancelled",
      completedAt: timestamp,
    },
  });
  emit(live);
  expect(client.snapshot().generationSpeed).toEqual(final);
  emit({
    ...accepted,
    seq: 5,
    event: "session.turn.started",
    payload: {
      sessionId: "s",
      turnId: "next",
      startedAt: timestamp,
    },
  });
  emit(live);
  expect(client.snapshot().generationSpeed).toBeUndefined();
});

test("a clipped snapshot restores the plan and ordered replay preserves unfinished steps only", async () => {
  const client = new LocalClient({ storage: memory() });
  let emit!: Parameters<LocalConnection["subscribe"]>[1];
  const plan = {
    sessionId: "s",
    turnId: "t",
    updatedAt: timestamp,
    steps: [{ step: "分析", status: "pending" as const }],
  };
  await client.connect(
    createConnection(async (_, frame, receive) => {
      emit = frame;
      receive({ ...snapshot, plan });
      return () => {};
    }),
  );
  client.selectProject("p");
  await client.createSession({ prompt: "go" });
  expect(client.snapshot().plan).toEqual(plan);
  const start = (seq: number, turnId: string) =>
    emit({
      ...accepted,
      seq,
      event: "session.turn.started",
      payload: { sessionId: "s", turnId, startedAt: timestamp },
    });
  start(3, "t2");
  expect(client.snapshot().plan).toEqual(plan);
  const completed = { ...plan, turnId: "t2", steps: [{ step: "分析", status: "completed" }] };
  emit({ ...accepted, seq: 4, event: "session.plan.updated", payload: completed });
  emit({ ...accepted, seq: 3, event: "session.plan.updated", payload: plan });
  expect(client.snapshot().plan).toEqual(completed);
  emit({ ...accepted, seq: 5, event: "session.plan.updated", payload: plan });
  expect(client.snapshot().plan).toEqual(completed);
  start(6, "t3");
  expect(client.snapshot().plan).toBeUndefined();
  emit({ ...accepted, seq: 7, event: "session.plan.updated", payload: { ...plan, turnId: "t3" } });
  emit({
    ...accepted,
    seq: 8,
    event: "session.plan.updated",
    payload: { ...plan, steps: [], turnId: "t3" },
  });
  expect(client.snapshot().plan).toBeUndefined();
  expect(client.snapshot().detail).toBe("ready");
});

test("Antigravity restores update_steps from a tool-only snapshot and follows successful changes", async () => {
  const client = new LocalClient({ storage: memory() });
  let emit!: Parameters<LocalConnection["subscribe"]>[1];
  const update = (
    seq: number,
    steps: import("@koto/protocol").JsonValue[],
    status = "completed",
  ) => ({
    ...accepted,
    event: "session.tool_call.updated",
    seq,
    payload: {
      sessionId: "s",
      turnId: "t",
      toolCall: { toolCallId: String(seq), title: "Run update_steps", status, rawInput: { steps } },
    },
  });
  const steps = [
    { title: "整理", status: "in_progress" },
    { title: "开发", status: "pending" },
  ];
  await client.connect(
    createConnection(async (_, frame, receive) => {
      emit = frame;
      receive({
        ...snapshot,
        session: { ...session, harnessId: "antigravity" },
        recentEvents: [update(2, steps)],
      });
      return () => {};
    }),
  );
  client.selectProject("p");
  await client.createSession({ prompt: "go" });
  expect(client.snapshot().plan?.steps).toEqual([
    { step: "整理", status: "in_progress" },
    { step: "开发", status: "pending" },
  ]);
  emit(update(3, [], "failed"));
  emit(update(4, [{}]));
  expect(client.snapshot().plan?.steps).toHaveLength(2);
  emit(update(5, [{ title: "整理", status: "done" }]));
  expect(client.snapshot().plan?.steps).toEqual([{ step: "整理", status: "completed" }]);
  emit(update(6, []));
  expect(client.snapshot().plan).toBeUndefined();
});

test("reply image references survive cache reload and only authorize this session's attachments", async () => {
  const dir = mkdtempSync(join(tmpdir(), "koto-reply-images-"));
  try {
    const client = new LocalClient({ storage: new FileLocalStorage(dir) });
    const image = {
      attachmentId: "image",
      filename: "shot.png",
      kind: "image",
      mimeType: "image/png",
      status: "available",
      sha256: "a".repeat(64),
      sizeBytes: 50,
      createdAt: timestamp,
      expiresAt: timestamp,
    };
    const payload = {
      sessionId: "s",
      turnId: "t",
      text: "![图](/tmp/shot.png)",
      attachments: [image],
      imageRefs: [{ offset: 0, attachmentId: "image" }],
    };
    const read = vi.fn(async () => "data:image/png;base64,AAAA");
    await client.connect({
      ...createConnection(async (_, _frame, receive) => {
        receive({
          ...snapshot,
          recentEvents: [{ ...accepted, event: "session.assistant_message", payload }],
        });
        return () => {};
      }),
      attachmentImage: read,
    });
    client.selectProject("p");
    await client.createSession({ prompt: "go" });
    await expect(client.attachmentImage("s", "image", false, true)).resolves.toContain(
      "data:image/png",
    );
    await expect(client.attachmentImage("s", "other", false)).rejects.toThrow();
    expect(read).toHaveBeenCalledTimes(1);
    expect(new FileLocalStorage(dir).history.load("s")?.events[0]?.payload).toMatchObject(payload);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("reports only confirmed deletions and retains the side draft identity", async () => {
  const client = new LocalClient({ storage: memory() });
  let emit!: Parameters<NonNullable<LocalConnection["onSessionUpdate"]>>[0];
  await client.connect(
    connection({
      onSessionUpdate(listener) {
        emit = listener;
        return () => {};
      },
    }),
  );
  const frame = { type: "event" as const, epochId: "epoch", channel: "machine", seq: 1, timestamp };
  const sideChat = { parentSessionId: "main", draftId: "draft", context: "native", forkSeq: 0 };
  emit({ ...frame, event: "session.created", payload: { session: { ...session, sideChat } } }, 1);
  const deleted = (machineId: string) =>
    emit(
      {
        ...frame,
        seq: 2,
        event: "session.deleted",
        payload: { machineId, sessionId: session.sessionId },
      },
      2,
    );
  deleted("other");
  expect(client.deletedSessions()).toEqual([]);
  deleted("local");
  expect(client.deletedSessions()).toEqual([
    { sessionId: session.sessionId, parentSessionId: "main", draftId: "draft" },
  ]);
});

test("harnessLoaded propagates through session lifecycle events and machine session.updated even while a turn is active", async () => {
  const client = new LocalClient({ storage: memory() });
  let emitSessionFrame: Parameters<LocalConnection["subscribe"]>[1] = () => {};
  let emitSessionUpdate: Parameters<NonNullable<LocalConnection["onSessionUpdate"]>>[0] | undefined;
  await client.connect({
    ...connection({
      subscribe: async (_, frame, receive) => {
        emitSessionFrame = frame;
        receive({
          ...snapshot,
          session: { ...session, harnessLoaded: false, activeTurnId: "t", status: "running" },
        });
        return () => {};
      },
      request: async (method) => {
        if (method === "project.list") return directory;
        if (method === "session.create")
          return {
            ...created,
            session: { ...session, harnessLoaded: false, activeTurnId: "t", status: "running" },
          };
        return {
          ...snapshot,
          session: { ...session, harnessLoaded: false, activeTurnId: "t", status: "running" },
        };
      },
    }),
    onSessionUpdate: (listener) => {
      emitSessionUpdate = listener;
      return () => {};
    },
  });
  client.selectProject("p");
  await client.createSession({ prompt: "go" });
  expect(client.snapshot().session?.harnessLoaded).toBe(false);

  // 1. Machine-level session.updated updates harnessLoaded even while activeTurnId is set
  emitSessionUpdate?.(
    {
      type: "event",
      epochId: "epoch",
      channel: "machine",
      seq: 10,
      event: "session.updated",
      timestamp,
      payload: {
        session: {
          ...session,
          sessionSeq: 2,
          harnessLoaded: true,
          activeTurnId: "t",
          status: "running",
        },
      },
    },
    1,
  );
  expect(client.snapshot().session?.harnessLoaded).toBe(true);

  // 2. Session-channel harness lifecycle events update harnessLoaded in-band
  emitSessionFrame({
    type: "event",
    epochId: "epoch",
    channel: "session:s",
    seq: 3,
    event: "session.harness.unloaded",
    timestamp,
    payload: { sessionId: "s" },
  });
  expect(client.snapshot().session?.harnessLoaded).toBe(false);

  emitSessionFrame({
    type: "event",
    epochId: "epoch",
    channel: "session:s",
    seq: 4,
    event: "session.harness.resumed",
    timestamp,
    payload: { sessionId: "s" },
  });
  expect(client.snapshot().session?.harnessLoaded).toBe(true);
});

test("existing-session prompt rejection records failed delivery with errorCode and editFailed restores composer draft", async () => {
  const client = new LocalClient({ storage: memory(), newId: () => "fail-op" });
  const idleSession = { ...session, activeTurnId: undefined, status: "idle" as const };
  await client.connect(
    connection({
      subscribe: async (_, __, receive) => {
        receive({ ...snapshot, session: idleSession });
        return () => {};
      },
      request: async (method) => {
        if (method === "project.list") return directory;
        if (method === "session.create") return { ...created, session: idleSession };
        if (method === "session.prompt") {
          throw new KotoTransportError(createKotoError("invalid_request", "bad input", false));
        }
        return { ...snapshot, session: idleSession };
      },
    }),
  );
  client.selectProject("p");
  await client.createSession({ prompt: "go" });
  await expect(client.promptSession({ sessionId: "s", prompt: "follow up" })).rejects.toThrow();
  expect(client.snapshot().composer).toBeUndefined();
  expect(client.snapshot().failed).toMatchObject({
    clientActionId: "fail-op",
    sessionId: "s",
    errorCode: "invalid_request",
    input: { prompt: "follow up" },
  });

  client.editFailed("fail-op");
  expect(client.snapshot().failed).toBeUndefined();
  expect(client.snapshot().composer).toMatchObject({
    projectId: "p",
    sessionId: "s",
    prompt: "follow up",
  });
});

test.each([true, false])(
  "creation receipt resolves a lost first send without scanning history (accepted=%s)",
  async (firstTurnAccepted) => {
    const storage = waiting();
    const client = new LocalClient({ storage });
    const calls: string[] = [];
    await client.connect(
      connection({
        request: async (method, params) => {
          calls.push(method);
          if (method === "project.list") return directory;
          expect(params).toEqual({ clientActionId: "action" });
          return { session, firstTurnAccepted };
        },
        subscribe: async (id, _, receive) => {
          expect(id).toBe("s");
          receive(snapshot);
          return () => {};
        },
      }),
    );
    expect(calls).toEqual(["project.list", "session.creation.get"]);
    expect(client.snapshot().pending).toBeUndefined();
    expect(client.snapshot().session?.sessionId).toBe("s");
    if (firstTurnAccepted) expect(client.snapshot().failed).toBeUndefined();
    else {
      expect(client.snapshot().failed).toMatchObject({ sessionId: "s", input: { prompt: "go" } });
      client.editFailed("action");
      expect(client.snapshot().composer).toMatchObject({ sessionId: "s", prompt: "go" });
    }
  },
);

test("new session parks an unresolved creation across restart and review preserves the new draft", async () => {
  const storage = waiting();
  let receipt: unknown = { pending: true };
  const link = connection({
    request: async (method) => (method === "project.list" ? directory : receipt),
    subscribe: async (_, __, receive) => {
      receive(snapshot);
      return () => {};
    },
  });
  const client = new LocalClient({ storage });
  await client.connect(link);
  client.startSession("p");
  expect(client.snapshot().pending).toBeUndefined();
  client.saveDraft({ projectId: "p", prompt: "next" });
  client.disconnect();
  const restored = new LocalClient({ storage });
  await restored.connect(link);
  expect(restored.snapshot().pendingCreations).toEqual([{ id: "action", prompt: "go" }]);
  receipt = { session, firstTurnAccepted: true };
  restored.reviewCreation("p", "action");
  await vi.waitFor(() => expect(restored.snapshot().session?.sessionId).toBe("s"));
  restored.startSession("p");
  expect(restored.snapshot().composer?.prompt).toBe("next");
});

test.each([
  { pending: true, session, firstTurnAccepted: false },
  { session: { ...session, machineId: "other" }, firstTurnAccepted: true },
  { session: { ...session, projectId: "other" }, firstTurnAccepted: false },
  { session },
  { deleted: true, firstTurnAccepted: true },
  { created: false, session, firstTurnAccepted: false },
  null,
])("an inconclusive creation lookup preserves the pending action (%#)", async (result) => {
  const storage = waiting();
  const client = new LocalClient({ storage });
  const methods: string[] = [];
  await client.connect(
    connection({
      request: async (method) => {
        methods.push(method);
        if (method === "project.list") return directory;
        if (result === null) throw Error("timeout");
        return result;
      },
    }),
  );
  expect(methods).toEqual(["project.list", "session.creation.get"]);
  expect(client.snapshot().pending?.clientActionId).toBe("action");
  expect(client.snapshot().returnableId).toBeUndefined();
  client.startSession("p");
  expect(() => client.reviewCreation("p", "wrong")).toThrow("wrong_pending_target");
  expect(client.snapshot().pending).toBeUndefined();
});

test("a late creation lookup cannot replace a fresh composer or a selected session", async () => {
  const storage = waiting();
  const client = new LocalClient({ storage });
  const late = Promise.withResolvers<unknown>();
  let checking = false;
  await client.connect(
    connection({
      request: async (method) => {
        if (method === "project.list") return directory;
        if (method === "session.list") return { ...directory, sessions: [session] };
        return checking ? late.promise : { pending: true };
      },
      subscribe: async (_, __, receive) => {
        receive(snapshot);
        return () => {};
      },
    }),
  );
  await client.requestSessions();
  checking = true;
  const refresh = client.refreshSession();
  client.startSession("p");
  client.saveDraft({ projectId: "p", prompt: "keep" });
  await client.selectSession("s");
  late.resolve({ session, firstTurnAccepted: false });
  await expect(refresh).rejects.toThrow("receipt_unavailable");
  expect(client.snapshot().failed).toBeUndefined();
  client.startSession("p");
  expect(client.snapshot().composer?.prompt).toBe("keep");
  expect(client.snapshot().pendingCreations).toHaveLength(1);
});

test("a parked first message retains its local attachment and retries only in the recovered session", async ({
  onTestFinished,
}) => {
  const dir = mkdtempSync(join(tmpdir(), "koto-first-receipt-"));
  const storage = new FileLocalStorage(dir);
  const client = new LocalClient({ storage, newId: () => "first" });
  onTestFinished(() => {
    client.disconnect();
    rmSync(dir, { recursive: true, force: true });
  });
  const writes: string[] = [];
  const link = connection({
    uploadAttachment: ({ filename, bytes }) => uploadText(Buffer.from(bytes).toString(), filename),
    request: async (method, params, id) => {
      if (method === "project.list") return directory;
      if (method === "session.creation.get") return { session, firstTurnAccepted: false };
      writes.push(method);
      if (method === "session.create") throw Error("lost");
      expect(id).toBe("retry");
      expect(params).toMatchObject({
        sessionId: "s",
        prompt: "go",
        attachmentIds: [expect.any(String)],
      });
      return { sessionId: "s", turn, epochId: "epoch", sessionSeq: 2, queued: false };
    },
    subscribe: async (_, __, receive) => {
      receive(snapshot);
      return () => {};
    },
  });
  await client.connect(link);
  client.startSession("p");
  client.attachBytes({ projectId: "p" }, textAttachment("原"));
  await expect(client.createSession({ prompt: "go", harnessId: "codex" })).rejects.toThrow("lost");
  const files = client.snapshot().pending?.attachments;
  expect(files).toHaveLength(1);
  client.startSession("p");
  client.disconnect();
  const restored = new LocalClient({ storage, newId: () => "retry" });
  onTestFinished(() => restored.disconnect());
  await restored.connect(link);
  restored.reviewCreation("p", "first");
  await vi.waitFor(() => expect(restored.snapshot().detail).toBe("ready"));
  expect(restored.snapshot().failed?.attachments).toEqual(files);
  expect(writes).toEqual(["session.create"]);
  await restored.retryFailed("first");
  expect(writes).toEqual(["session.create", "session.prompt"]);
});

test("the original create response arriving during review leaves the newer project draft alone", async () => {
  const client = new LocalClient({ storage: memory(), newId: () => "first" });
  const response = Promise.withResolvers<unknown>();
  await client.connect(
    connection({
      request: async (method) => {
        if (method === "project.list") return directory;
        if (method === "session.create") return response.promise;
        if (method === "session.creation.get") return { pending: true };
        throw Error("unexpected request");
      },
      subscribe: async (_, __, receive) => {
        receive(snapshot);
        return () => {};
      },
    }),
  );
  client.startSession("p");
  const sending = client.createSession({ prompt: "old" });
  client.startSession("p");
  client.saveDraft({ projectId: "p", prompt: "new" });
  client.reviewCreation("p", "first");
  response.resolve(created);
  await sending;
  expect(client.snapshot().session?.sessionId).toBe("s");
  expect(client.snapshot().composer).toBeUndefined();
  client.startSession("p");
  expect(client.snapshot().composer?.prompt).toBe("new");
});

test("unsent messages survive restart, cancel offline, expire and submit only once", async () => {
  const storage = memory();
  storage.save({ version: 1, project, epochId: "epoch", session });
  const delivered: string[] = [];
  const open = () =>
    connection({
      async request(method, params, id) {
        if (method === "project.list") return directory;
        if (method === "session.prompt") {
          delivered.push(id ?? "");
          expect(params).toMatchObject({ prompt: "later", sessionId: "s" });
          return { sessionId: "s", epochId: "epoch", sessionSeq: 2, queued: true, turn };
        }
        throw Error(method);
      },
      async subscribe(_, __, receive) {
        receive(snapshot);
        return () => {};
      },
    });
  let now = Date.now();
  const restart = () => new LocalClient({ storage, now: () => now });
  const initial = restart();
  initial.queueMessage({ sessionId: "s", prompt: "later" });
  const waiting = restart();
  const id = waiting.snapshot().pending?.clientActionId ?? "";
  expect(waiting.snapshot().pending?.input.prompt).toBe("later");
  await waiting.returnToDraft("p", id);
  expect(waiting.snapshot().composer?.prompt).toBe("later");
  waiting.queueMessage({ sessionId: "s", prompt: "later" });
  now += 600001;
  const expired = restart();
  await expired.connect(open());
  expect(delivered).toEqual([]);
  await expired.returnToDraft("p", expired.snapshot().pending?.clientActionId ?? "");
  expired.disconnect();
  expired.queueMessage({ sessionId: "s", prompt: "later" });
  const accepted = expired.snapshot().pending?.clientActionId;
  const resumed = restart();
  await resumed.connect(open());
  expect(resumed.snapshot().pending).toBeUndefined();
  resumed.disconnect();
  await restart().connect(open());
  expect(delivered).toEqual([accepted]);
});

test("a queued steer stays with the original turn and a lost acknowledgement is checked", async () => {
  const storage = memory();
  const running = { ...session, capabilities: { ...session.capabilities, steerTurn: true } };
  storage.save({ version: 1, project, epochId: "epoch", session: running });
  const writes: string[] = [];
  let turnId = "other";
  const open = () =>
    connection({
      async request(method, params, id) {
        if (method === "project.list") return directory;
        if (method === "session.prompt.get") return { status: "accepted" };
        if (id) writes.push(method);
        throw Error("lost ack");
      },
      async subscribe(_, __, receive) {
        receive({
          ...snapshot,
          session: { ...running, activeTurnId: turnId },
          activeTurn: { ...turn, turnId },
        });
        return () => {};
      },
    });
  const client = new LocalClient({ storage });
  client.queueMessage({ sessionId: "s", prompt: "later", deliveryMode: "steer" });
  await client.connect(open());
  expect(writes).toEqual([]);
  expect(client.snapshot().pending?.input.prompt).toBe("later");
  client.disconnect();
  // Recreate the original turn fixture with a fresh offline message.
  turnId = "t";
  storage.save({ version: 1, project, epochId: "epoch", session: running });
  const next = new LocalClient({ storage });
  next.queueMessage({ sessionId: "s", prompt: "now", deliveryMode: "steer" });
  await next.connect(open());
  expect(writes).toEqual(["session.steer"]);
  next.disconnect();
  const restarted = new LocalClient({ storage });
  await restarted.connect(open());
  expect(restarted.snapshot().pending).toBeUndefined();
  expect(writes).toEqual(["session.steer"]);
});

test("an offline first message remains pinned to the original project after restart", async () => {
  const storage = memory();
  storage.save({ version: 1, project, epochId: "epoch" });
  const client = new LocalClient({ storage });
  client.queueCreation({ harnessId: "codex", prompt: "go" });
  const id = client.snapshot().pending?.clientActionId;
  const writes: unknown[] = [];
  const resumed = new LocalClient({ storage });
  await resumed.connect(
    connection({
      async request(method, params, action) {
        if (method === "project.list") return directory;
        if (method === "session.create") {
          writes.push([params.projectId, action]);
          return created;
        }
        throw Error(method);
      },
      async subscribe(_, __, receive) {
        receive(snapshot);
        return () => {};
      },
    }),
  );
  expect(writes).toEqual([["p", id]]);
  expect(resumed.snapshot().session?.sessionId).toBe("s");
});

test("a queued message can resume after switching to another cached session", async () => {
  const storage = memory();
  const sibling = { ...session, sessionId: "other" };
  storage.save({ version: 1, project, epochId: "epoch", session, sessions: [session, sibling] });
  const client = new LocalClient({ storage });
  client.queueMessage({ sessionId: "s", prompt: "later" });
  client.selectProject("p", "other");
  const writes: unknown[] = [];
  const resumed = new LocalClient({ storage });
  await resumed.connect(
    connection({
      async request(method, params) {
        if (method === "project.list") return directory;
        if (method === "session.snapshot") return snapshot;
        if (method === "session.prompt") {
          writes.push(params.sessionId);
          return { sessionId: "s", epochId: "epoch", sessionSeq: 2, queued: true, turn };
        }
        throw Error(method);
      },
      async subscribe(id, _, receive) {
        receive({ ...snapshot, session: id === "s" ? session : sibling });
        return () => {};
      },
    }),
  );
  expect(writes).toEqual(["s"]);
  expect(resumed.snapshot().session?.sessionId).toBe("other");
  resumed.disconnect();
  const reopened = new LocalClient({ storage });
  reopened.selectProject("p", "s");
  expect(reopened.snapshot().pending).toBeUndefined();
});

test.for([0, 600001])(
  "an attachment-only first message checks age after upload (%s ms)",
  async (delay, { onTestFinished }) => {
    const dir = mkdtempSync(join(tmpdir(), "koto-first-file-"));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    const storage = new FileLocalStorage(dir);
    storage.save({ version: 1, project, epochId: "epoch" });
    const client = new LocalClient({ storage });
    client.attachBytes({ projectId: "p" }, textAttachment("甲"));
    client.queueCreation({ harnessId: "codex", prompt: "" });
    const writes: unknown[] = [];
    let now = Date.now();
    const restarted = new LocalClient({ storage: new FileLocalStorage(dir), now: () => now });
    await restarted.connect({
      ...connection({
        async request(method, params) {
          if (method === "project.list") return directory;
          if (method === "session.create") {
            writes.push(params);
            return created;
          }
          throw Error(method);
        },
        async subscribe(_, __, receive) {
          receive(snapshot);
          return () => {};
        },
      }),
      async uploadAttachment({ filename, bytes }) {
        now += delay;
        return uploadText(Buffer.from(bytes).toString(), filename);
      },
    });
    if (delay) {
      expect(writes).toEqual([]);
      expect(restarted.snapshot().pending?.unsent).toBeDefined();
      await restarted.returnToDraft("p", restarted.snapshot().pending?.clientActionId ?? "");
      const sent = await restarted.createSession({ harnessId: "codex", prompt: "" });
      expect(sent.sessionId).toBe("s");
    }
    expect(writes).toMatchObject([{ prompt: "", attachmentIds: ["attachment"] }]);
  },
);

test("a parked follow-up with a lost receipt reconciles without resending its quote", async ({
  onTestFinished,
}) => {
  const dir = mkdtempSync(join(tmpdir(), "koto-park-quote-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const restart = () => new LocalClient({ storage: new FileLocalStorage(dir) });
  const sibling = { ...session, sessionId: "other" };
  new FileLocalStorage(dir).save({
    version: 1,
    project,
    epochId: "epoch",
    session,
    sessions: [session, sibling],
  });
  const client = restart();
  const writes: unknown[] = [];
  const open = () =>
    connection({
      async request(method, params) {
        if (method === "project.list") return directory;
        if (method === "session.snapshot") return afterAcceptance;
        if (method === "session.prompt") {
          writes.push(params.prompt);
          throw Error("lost ack");
        }
        if (method === "session.prompt.get") return { status: "accepted" };
        throw Error(method);
      },
      async subscribe(id, _, receive) {
        receive(id === "s" ? afterAcceptance : { ...snapshot, session: sibling });
        return () => {};
      },
    });
  await client.connect(open());
  client.disconnect();
  client.quoteMessage({ projectId: "p", sessionId: "s" }, accepted.seq);
  client.queueMessage({ sessionId: "s", prompt: "later" });
  client.selectProject("p", "other");
  await client.connect(open());
  expect(writes).toEqual(["> go\n\nlater"]);
  client.disconnect();
  const resumed = restart();
  await resumed.connect(open());
  resumed.disconnect();
  resumed.selectProject("p", "s");
  expect(resumed.snapshot().pending).toBeUndefined();
  expect(writes).toEqual(["> go\n\nlater"]);
});

test.runIf(process.env.KOTO_MEASURE_FEEDBACK === "1")(
  "measures offline feedback",
  { timeout: 30000 },
  async ({ onTestFinished }) => {
    const dir = mkdtempSync(join(tmpdir(), "koto-feedback-"));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    const storage = new FileLocalStorage(dir);
    const machineId = "remote";
    const sessions = ["first", "second"].map((sessionId) => ({
      ...session,
      sessionId,
      machineId,
      sessionSeq: 100,
    }));
    storage.directoryCache.save({
      machineId,
      epochId: "epoch",
      projects: [{ ...project, machineId }],
      sessions,
    });
    for (const item of sessions) {
      const sessionId = item.sessionId;
      const events = Array.from({ length: 100 }, (_, i) => ({
        ...accepted,
        seq: i + 1,
        channel: `session:${sessionId}` as const,
        clientActionId: String(i),
        payload: {
          sessionId,
          turnId: String(i),
          clientActionId: String(i),
          text: `${sessionId} message ${i + 1}`,
        },
      }));
      storage.history.save({ epochId: "epoch", session: item, events });
    }
    const client = new LocalClient({ storage: new FileLocalStorage(dir) });
    for (let i = 0; i < 100; i++) {
      const sessionId = i % 2 === 0 ? "first" : "second";
      const start = performance.now();
      await client.selectSession(sessionId);
      const content = client.snapshot().events.at(-1);
      const openMs = performance.now() - start;
      expect(content).toMatchObject({ payload: { text: `${sessionId} message 100` } });
      const prompt = `send ${i}`;
      const sendStart = performance.now();
      client.queueMessage({ sessionId, prompt });
      const pending = client.snapshot().pending;
      const sendMs = performance.now() - sendStart;
      expect(pending?.input.prompt).toBe(prompt);
      process.stdout.write(`feedback ${openMs} ${sendMs}\n`);
      await client.returnToDraft("p", pending?.clientActionId ?? "");
    }
  },
);

test("desktop drafts stay independent, list only after leaving and support undo", async () => {
  const storage = memory();
  const client = new LocalClient({ storage, independentDrafts: true });
  await client.connect(connection());
  client.startSession("p");
  const first = client.activeDraftId!;
  client.saveDraft({ projectId: "p", prompt: "one" });
  expect(client.draftRows()).toEqual([]);
  client.startSession("p");
  const second = client.activeDraftId!;
  expect(second).not.toBe(first);
  expect(client.snapshot().composer).toBeUndefined();
  client.saveDraft({ projectId: "p", prompt: "two" });
  expect(client.draftRows().map((r) => r.text)).toEqual(["one"]);
  client.startSession("p", first);
  expect(client.snapshot().composer?.prompt).toBe("one");
  await client.discardDraft(second, false);
  expect(client.draftRows().map((r) => r.id)).toEqual([first]);
  client.undoDiscard(second);
  const restored = new LocalClient({ storage, independentDrafts: true });
  restored.startSession("p", second);
  expect(restored.snapshot().composer?.prompt).toBe("two");
  restored.startSession("p");
  restored.saveDraft({ projectId: "p", prompt: "  " });
  restored.startSession("p");
  expect(restored.draftRows()).toHaveLength(2);
});

test("desktop draft workspace survives navigation and becomes the first message's session", async () => {
  const storage = memory();
  const client = new LocalClient({ storage, independentDrafts: true });
  const sessionId = crypto.randomUUID();
  await client.connect(
    connection({
      request: async (method, params) => {
        if (method === "project.list") return directory;
        if (method === "worktree.list")
          return { worktrees: [], epochId: "epoch", machineSeq: 1, draftWorkspaceId: sessionId };
        expect(method).toBe("session.create");
        expect(params).toMatchObject({ draftWorkspaceId: sessionId });
        return { ...created, session: { ...session, sessionId }, turn: { ...turn, sessionId } };
      },
    }),
  );
  client.startSession("p");
  const id = client.activeDraftId!;
  await client.prepareDraftWorkspace();
  client.trackDraftTabs(true);
  client.startSession("p");
  expect(client.draftRows()).toMatchObject([{ id, text: "工作台" }]);
  expect(() => client.workspaceFiles(sessionId)).toThrow();
  client.startSession("p", id);
  expect(client.draftWorkspace?.sessionId).toBe(sessionId);
  expect(client.workspaceFiles(sessionId)).toBeDefined();
  await client.createSession({ prompt: "go" });
  expect(client.snapshot().session?.sessionId).toBe(sessionId);
  expect(client.draftRows()).toEqual([]);
});

test("non-blocking creation exposes starting row, suppresses idle duplicate, allows concurrent creation, and settles silently in background", async () => {
  const storage = memory();
  let seq = 0;
  const client = new LocalClient({
    storage,
    independentDrafts: true,
    newId: () => `act-${++seq}`,
  });
  const firstGate = Promise.withResolvers<unknown>();
  const secondGate = Promise.withResolvers<unknown>();
  let emitUpdate: Parameters<NonNullable<LocalConnection["onSessionUpdate"]>>[0] | undefined;
  const wsId = crypto.randomUUID();
  const s1 = { ...session, sessionId: wsId, title: "首个问题", status: "running" as const };
  const s2 = { ...session, sessionId: "s-2", title: "第二个问题", status: "running" as const };
  await client.connect(
    connection({
      onSessionUpdate: (fn) => {
        emitUpdate = fn;
        return () => {
          emitUpdate = undefined;
        };
      },
      request: async (method, params, actionId) => {
        if (method === "project.list") return directory;
        if (method === "worktree.list")
          return { worktrees: [], epochId: "epoch", machineSeq: 1, draftWorkspaceId: wsId };
        if (method === "session.create") {
          if (actionId === "act-1") {
            expect(params).toMatchObject({ draftWorkspaceId: wsId });
            return firstGate.promise;
          }
          if (actionId === "act-2") return secondGate.promise;
        }
        throw Error(`unexpected ${method}`);
      },
      subscribe: async (id, _, receive) => {
        receive({ ...snapshot, session: id === "s-2" ? s2 : s1 });
        return () => {};
      },
    }),
  );
  client.startSession("p");
  await client.prepareDraftWorkspace();
  const first = await client.startCreateSession({
    prompt: "首个问题\n更多细节",
    harnessId: "codex",
  });
  expect(first.actionId).toBe("act-1");
  expect(client.snapshot().pendingSending).toBe(true);
  expect(client.creationRows()).toMatchObject([
    { id: "act-1", title: "首个问题", status: "starting", selected: true },
  ]);

  // Machine emits session.created(idle) before harness cold-start finishes: must not duplicate or flash.
  emitUpdate?.(
    {
      type: "event",
      epochId: "epoch",
      channel: "machine:m",
      seq: 10,
      timestamp: "2026-12-31T07:00:00Z",
      event: "session.created",
      clientActionId: "act-1",
      payload: { session: { ...s1, status: "idle" } },
    },
    10,
  );
  expect(client.sessionDirectory().sessions).toEqual([]);
  expect(client.creationRows()).toHaveLength(1);

  // Start a concurrent second creation in the same project while the first is still starting.
  client.startSession("p");
  expect(client.draftWorkspace).toBeUndefined();
  const second = await client.startCreateSession({ prompt: "第二个问题", harnessId: "codex" });
  expect(second.actionId).toBe("act-2");
  expect(client.creationRows().map((r) => [r.id, r.status, r.selected])).toEqual([
    ["act-2", "starting", true],
    ["act-1", "starting", false],
  ]);

  // First settles silently in background without hijacking focus from act-2.
  firstGate.resolve({ ...created, session: s1, turn: { ...turn, sessionId: s1.sessionId } });
  await first.done;
  expect(client.snapshot().pendingId).toBe("act-2");
  expect(client.creationRows().map((r) => r.id)).toEqual(["act-2"]);
  expect(client.sessionDirectory().sessions.map((s) => s.sessionId)).toEqual([s1.sessionId]);
  expect(client.creationOrigin(s1.sessionId)?.actionId).toBe("act-1");

  // Second settles while selected and transitions in place.
  secondGate.resolve({ ...created, session: s2, turn: { ...turn, sessionId: s2.sessionId } });
  await second.done;
  expect(client.snapshot().session?.sessionId).toBe("s-2");
  expect(client.creationRows()).toEqual([]);
  client.disconnect();
});

test("only failed background creations move to attention, preserve draft workspace until discard, and reconcile on reconnect", async () => {
  const storage = memory();
  let seq = 0;
  const wsId = crypto.randomUUID();
  const gate = Promise.withResolvers<unknown>();
  const client = new LocalClient({
    storage,
    independentDrafts: true,
    newId: () => `act-${++seq}`,
  });
  const receiptResponse: unknown = { session, firstTurnAccepted: true };
  await client.connect(
    connection({
      request: async (method) => {
        if (method === "project.list") return directory;
        if (method === "worktree.list")
          return { worktrees: [], epochId: "epoch", machineSeq: 1, draftWorkspaceId: wsId };
        if (method === "session.create") return gate.promise;
        throw Error(method);
      },
    }),
  );
  client.startSession("p");
  await client.prepareDraftWorkspace();
  const started = await client.startCreateSession({ prompt: "会失败的会话", harnessId: "codex" });
  client.startSession("p");
  expect(client.creationRows()).toMatchObject([
    { id: "act-1", status: "starting", selected: false },
  ]);

  // Explicit rejection while switched away moves entry to attention and preserves draft workspace.
  gate.reject(new KotoTransportError(createKotoError("forbidden", "denied", false)));
  await expect(started.done).rejects.toThrow();
  expect(client.creationRows()).toMatchObject([
    { id: "act-1", status: "attention", selected: false },
  ]);

  client.openCreation("act-1");
  expect(client.draftWorkspace?.sessionId).toBe(wsId);
  expect(client.snapshot().failed?.clientActionId).toBe("act-1");

  // Returning to edit keeps the draft workspace alive on the restored draft.
  client.editFailed("act-1");
  expect(client.draftWorkspace?.sessionId).toBe(wsId);
  expect(client.snapshot().composer?.prompt).toBe("会失败的会话");

  // Reject again and discard: draft workspace is released.
  const secondGate = Promise.withResolvers<unknown>();
  client.disconnect();
  await client.connect(
    connection({
      request: async (method) => {
        if (method === "project.list") return directory;
        if (method === "session.create") return secondGate.promise;
        throw Error(method);
      },
    }),
  );
  const started2 = await client.startCreateSession({ prompt: "再试一次", harnessId: "codex" });
  secondGate.reject(new KotoTransportError(createKotoError("forbidden", "denied", false)));
  await expect(started2.done).rejects.toThrow();
  client.discardFailed("act-2");
  expect(client.draftWorkspace).toBeUndefined();
  expect(client.creationRows()).toEqual([]);

  // Transport timeout keeps entry working, and reconnecting auto-reconciles parked creation.
  const timeoutGate = Promise.withResolvers<unknown>();
  client.disconnect();
  await client.connect(
    connection({
      request: async (method) => {
        if (method === "project.list") return directory;
        if (method === "session.create") return timeoutGate.promise;
        throw Error(method);
      },
    }),
  );
  const started3 = await client.startCreateSession({ prompt: "超时重连", harnessId: "codex" });
  client.startSession("p");
  timeoutGate.reject(new Error("timeout"));
  await expect(started3.done).rejects.toThrow("timeout");
  expect(client.creationRows()).toMatchObject([
    { id: "act-3", status: "starting", selected: false },
  ]);
  client.disconnect();

  const restored = new LocalClient({ storage, independentDrafts: true });
  await restored.connect(
    connection({
      request: async (method) => {
        if (method === "project.list") return directory;
        if (method === "session.creation.get") return receiptResponse;
        throw Error(method);
      },
    }),
  );
  expect(restored.creationRows()).toEqual([]);
  expect(restored.sessionDirectory().sessions.map((s) => s.sessionId)).toEqual(["s"]);
  restored.disconnect();
});

test("pre-wire local errors settle into explicit failure instead of stranding pending receipt banner", async () => {
  const storage = memory();
  const client = new LocalClient({ storage });
  let linkConnected = true;
  let mode: "protocol_error" | "prewire_offline" | "inflight_timeout" = "protocol_error";
  const closeListeners = new Set<() => void>();
  const link: LocalConnection = {
    machineId: "local",
    epochId: "epoch",
    get connected() {
      return linkConnected;
    },
    close() {
      linkConnected = false;
      for (const fn of closeListeners) fn();
    },
    onClose(fn) {
      closeListeners.add(fn);
      return () => closeListeners.delete(fn);
    },
    subscribe: async (_, __, receive) => {
      receive(snapshot);
      return () => {};
    },
    request: async (method) => {
      if (method === "project.list") return directory;
      if (method === "session.create") return created;
      if (method === "session.prompt") {
        if (mode === "protocol_error") {
          throw new KotoTransportError(
            createKotoError("protocol_error", "Frame exceeds max size", false, { preWire: true }),
          );
        }
        if (mode === "prewire_offline") {
          // Simulates transport disconnecting right before writing frame on the wire.
          link.close();
          throw new KotoTransportError(
            createKotoError("machine_disconnected", "StreamMux is closed", true, {
              preWire: true,
            }),
          );
        }
        throw new KotoTransportError(createKotoError("timeout", "RPC timed out", true));
      }
      throw Error(method);
    },
  };
  await client.connect(link);
  client.selectProject("p");
  await client.createSession({ prompt: "go", harnessId: "codex" });

  // 1. Pre-wire protocol_error (e.g. oversized frame) -> explicit failed, NOT pending
  await expect(client.promptSession({ sessionId: "s", prompt: "too large" })).rejects.toThrow(
    "Frame exceeds max size",
  );
  expect(client.snapshot().pending).toBeUndefined();
  expect(client.snapshot().failed).toMatchObject({
    sessionId: "s",
    errorCode: "protocol_error",
    input: { prompt: "too large" },
  });
  client.discardFailed(client.snapshot().failed!.clientActionId);

  // 2. Pre-wire offline disconnect -> explicit failed even though connection dropped, NOT pending
  mode = "prewire_offline";
  await expect(client.promptSession({ sessionId: "s", prompt: "offline gate" })).rejects.toThrow(
    "StreamMux is closed",
  );
  expect(client.snapshot().pending).toBeUndefined();
  expect(client.snapshot().failed).toMatchObject({
    sessionId: "s",
    errorCode: "machine_disconnected",
    input: { prompt: "offline gate" },
  });
  client.discardFailed(client.snapshot().failed!.clientActionId);

  // 3. Genuine in-flight timeout -> STILL stays in pending for reconciliation (ADR-0008/0027)
  linkConnected = true;
  mode = "inflight_timeout";
  await client.connect(link);
  await expect(client.promptSession({ sessionId: "s", prompt: "in flight" })).rejects.toThrow(
    "RPC timed out",
  );
  expect(client.snapshot().pending).toMatchObject({
    sessionId: "s",
    input: { prompt: "in flight" },
  });
  expect(client.snapshot().failed).toBeUndefined();
});

test("session.prompt confirms immediately after ack and refreshes session asynchronously in background", async () => {
  const storage = memory();
  const nowMs = Date.parse("2026-12-31T10:00:00.000Z");
  let ids = 0;
  const client = new LocalClient({
    storage,
    now: () => nowMs,
    newId: () => `act-${++ids}`,
  });
  const refreshGates: Array<ReturnType<typeof Promise.withResolvers<void>>> = [];
  let subscribeCalls = 0;
  let promptCalls = 0;
  const queuedTurn = {
    ...turn,
    turnId: "t-queued",
    prompt: "second queued",
    status: "queued" as const,
  };
  await client.connect(
    connection({
      request: async (method) => {
        if (method === "project.list") return directory;
        if (method === "session.create") return created;
        if (method === "session.prompt") {
          promptCalls++;
          if (promptCalls === 1) {
            return {
              sessionId: "s",
              epochId: "epoch",
              sessionSeq: 3,
              queued: false,
              turn: { ...turn, turnId: "t-2", prompt: "fast ack" },
            };
          }
          return {
            sessionId: "s",
            epochId: "epoch",
            sessionSeq: 4,
            queued: true,
            turn: queuedTurn,
          };
        }
        throw Error(method);
      },
      subscribe: async (_, __, receive) => {
        subscribeCalls++;
        if (subscribeCalls === 1) {
          receive(snapshot);
          return () => {};
        }
        const gate = Promise.withResolvers<void>();
        refreshGates.push(gate);
        await gate.promise;
        receive({
          ...snapshot,
          session: { ...session, sessionSeq: 3 },
          sessionSeq: 3,
          recentEvents: [
            {
              ...accepted,
              seq: 3,
              clientActionId: "act-2",
              payload: {
                sessionId: "s",
                turnId: "t-2",
                text: "fast ack",
                clientActionId: "act-2",
              },
            },
          ],
          queuedTurns: [queuedTurn],
        });
        return () => {};
      },
    }),
  );
  client.selectProject("p");
  await client.createSession({ prompt: "go", harnessId: "codex" });
  expect(subscribeCalls).toBe(1);

  // Prompt #1 acks immediately while background subscribe is blocked on refreshGates[0].
  await client.promptSession({ sessionId: "s", prompt: "fast ack" });
  expect(client.snapshot().pending).toBeUndefined();
  expect(client.snapshot().pendingSending).toBe(false);
  expect(client.snapshot().detail).toBe("ready");
  expect(client.snapshot().confirmedPrompts).toMatchObject([
    {
      clientActionId: "act-2",
      createdAt: "2026-12-31T10:00:00.000Z",
      input: { prompt: "fast ack" },
    },
  ]);

  // User is NOT blocked: can immediately send follow-up #2 (queued) while refresh #1 is still pending.
  await client.promptSession({ sessionId: "s", prompt: "second queued" });
  expect(client.snapshot().pending).toBeUndefined();
  expect(client.snapshot().detail).toBe("ready");
  expect(client.snapshot().queuedTurns.map((t) => t.turnId)).toContain("t-queued");

  // Resolve the latest background refresh -> durable user_message arrives and prunes confirmedPrompts.
  expect(refreshGates.length).toBeGreaterThanOrEqual(2);
  refreshGates.at(-1)!.resolve();
  await vi.waitFor(() => {
    expect(client.snapshot().events.some((e) => e.clientActionId === "act-2")).toBe(true);
  });
  expect(client.snapshot().confirmedPrompts).toEqual([]);
});

test.each([
  { mode: "connect" as const, receipt: "missing" as const },
  { mode: "connect" as const, receipt: "incomplete" as const },
  { mode: "connectDirect" as const, receipt: "missing" as const },
  { mode: "connectDirect" as const, receipt: "incomplete" as const },
])(
  "pending follow-up on existing session keeps live subscription active ($mode, reconcile=$receipt)",
  async ({ mode, receipt }) => {
    const storage = memory();
    const pendingCreatedAt = "2026-12-31T09:50:00.000Z";
    const nowMs = Date.parse("2026-12-31T10:00:00.000Z");
    storage.save({
      version: 1,
      project,
      epochId: "epoch",
      session,
      sessions: [session],
      pending: {
        clientActionId: "pending-follow-up",
        sessionId: "s",
        createdAt: pendingCreatedAt,
        input: { prompt: "未确认的追问", harnessId: "codex" },
      },
    });
    const client = new LocalClient({ storage, now: () => nowMs });
    let pushFrame: ((frame: any) => void) | undefined;
    let subscribeCalls = 0;
    const baseEvents = [
      { ...accepted, seq: 1 },
      {
        type: "event" as const,
        epochId: "epoch",
        channel: "session:s",
        seq: 2,
        event: "session.assistant_message",
        timestamp: "2026-12-31T09:49:00.000Z",
        payload: { sessionId: "s", turnId: "t", text: "旧回复" },
      },
    ];
    const liveEvents = [...baseEvents];
    const conn = connection({
      request: async (method) => {
        if (method === "project.list") return directory;
        if (method === "session.prompt.get") {
          if (receipt === "missing") return { status: "unknown" };
          return { status: "pending" };
        }
        if (method === "session.list") return { ...directory, sessions: [session] };
        if (method === "session.snapshot") {
          return {
            ...snapshot,
            session: { ...session, sessionSeq: liveEvents.length },
            sessionSeq: liveEvents.length,
            recentEvents: [...liveEvents],
          };
        }
        throw Error(method);
      },
      subscribe: async (sessionId, onFrame, onSnapshot) => {
        expect(sessionId).toBe("s");
        subscribeCalls++;
        pushFrame = onFrame;
        onSnapshot({
          ...snapshot,
          session: { ...session, sessionSeq: liveEvents.length },
          sessionSeq: liveEvents.length,
          recentEvents: [...liveEvents],
        });
        return () => {
          pushFrame = undefined;
        };
      },
    });

    if (mode === "connect") {
      await client.connect(conn);
    } else {
      client.connectDirect(conn, { projects: [project], sessions: [session] });
      await vi.waitFor(() => {
        expect(subscribeCalls).toBeGreaterThanOrEqual(1);
      });
    }

    expect(subscribeCalls).toBeGreaterThanOrEqual(1);
    expect(client.snapshot().detail).toBe("ready");
    expect(client.snapshot().pending?.clientActionId).toBe("pending-follow-up");
    if (receipt === "missing") {
      expect(client.snapshot().returnableId).toBe("pending-follow-up");
    } else {
      expect(client.snapshot().returnableId).toBeUndefined();
    }

    // Live events from another Client (e.g. iOS) stream in immediately without freezing!
    const iosEvent = {
      type: "event" as const,
      epochId: "epoch",
      channel: "session:s",
      seq: 3,
      event: "session.user_message",
      timestamp: "2026-12-31T10:00:05.000Z",
      clientActionId: "ios-act-1",
      payload: {
        sessionId: "s",
        turnId: "t-ios",
        text: "来自 iOS 的新消息",
        clientActionId: "ios-act-1",
      },
    };
    liveEvents.push(iosEvent);
    pushFrame!(iosEvent);
    expect(client.snapshot().events.at(-1)?.payload.text).toBe("来自 iOS 的新消息");

    // Manual refreshSession() also keeps live subscription active for both missing and incomplete
    const beforeRefresh = subscribeCalls;
    if (receipt === "incomplete") {
      await expect(client.refreshSession()).rejects.toThrow("receipt_unavailable");
    } else {
      await client.refreshSession();
    }
    expect(subscribeCalls).toBeGreaterThan(beforeRefresh);
    expect(client.snapshot().detail).toBe("ready");
  },
);

test("long-session session.prompt.get unknown within 24h unlocks returnableId without truncated snapshot scan; falls back outside 24h or on legacy Machine", async () => {
  const nowMs = Date.parse("2026-12-31T10:00:00.000Z");
  const longSession = { ...session, sessionSeq: 500 };
  const truncatedRecentEvents = [
    {
      ...accepted,
      seq: 500,
      clientActionId: "older-action",
      payload: {
        sessionId: "s",
        turnId: "t-500",
        text: "第 500 条消息",
        clientActionId: "older-action",
      },
    },
  ];
  const truncatedSnapshot = {
    ...snapshot,
    session: longSession,
    sessionSeq: 500,
    recentEvents: truncatedRecentEvents,
  };

  // 1. Within 24h window + same epoch + session.prompt.get returns unknown -> authoritative missing!
  const recentStorage = memory();
  recentStorage.save({
    version: 1,
    project,
    epochId: "epoch",
    session: longSession,
    sessions: [longSession],
    pending: {
      clientActionId: "pending-long",
      sessionId: "s",
      createdAt: "2026-12-31T09:00:00.000Z", // 1 hour ago (< 24h)
      input: { prompt: "长会话未送达", harnessId: "codex" },
    },
  });
  const recentMethods: string[] = [];
  const recentClient = new LocalClient({ storage: recentStorage, now: () => nowMs });
  await recentClient.connect(
    connection({
      request: async (method) => {
        recentMethods.push(method);
        if (method === "project.list") return directory;
        if (method === "session.prompt.get") return { status: "unknown" };
        if (method === "session.list") return { ...directory, sessions: [longSession] };
        if (method === "session.snapshot") return truncatedSnapshot;
        throw Error(method);
      },
      subscribe: async (_, __, onSnapshot) => {
        onSnapshot(truncatedSnapshot);
        return () => {};
      },
    }),
  );
  expect(recentClient.snapshot().returnableId).toBe("pending-long");
  expect(recentMethods).toEqual(["project.list", "session.prompt.get"]);
  await recentClient.returnToDraft("p", "pending-long");
  expect(recentClient.snapshot().pending).toBeUndefined();
  expect(recentClient.snapshot().composer).toMatchObject({
    projectId: "p",
    sessionId: "s",
    prompt: "长会话未送达",
  });

  // 2. Outside 24h window (25h ago) -> falls back to findReceipt(); truncated snapshot stays locked!
  const expiredStorage = memory();
  expiredStorage.save({
    version: 1,
    project,
    epochId: "epoch",
    session: longSession,
    sessions: [longSession],
    pending: {
      clientActionId: "pending-old",
      sessionId: "s",
      createdAt: "2026-12-30T09:00:00.000Z", // 25 hours ago (> 24h)
      input: { prompt: "超过24小时", harnessId: "codex" },
    },
  });
  const expiredMethods: string[] = [];
  const expiredClient = new LocalClient({ storage: expiredStorage, now: () => nowMs });
  await expiredClient.connect(
    connection({
      request: async (method) => {
        expiredMethods.push(method);
        if (method === "project.list") return directory;
        if (method === "session.prompt.get") return { status: "unknown" };
        if (method === "session.list") return { ...directory, sessions: [longSession] };
        if (method === "session.snapshot") return truncatedSnapshot;
        throw Error(method);
      },
      subscribe: async (_, __, onSnapshot) => {
        onSnapshot(truncatedSnapshot);
        return () => {};
      },
    }),
  );
  expect(expiredClient.snapshot().returnableId).toBeUndefined();
  expect(expiredMethods).toEqual([
    "project.list",
    "session.prompt.get",
    "session.list",
    "session.snapshot",
  ]);

  // 3. Older Machine without session.prompt.get (invalid_request / not_found) -> legacy findReceipt fallback
  for (const code of ["invalid_request", "not_found"] as const) {
    const legacyStorage = memory();
    legacyStorage.save({
      version: 1,
      project,
      epochId: "epoch",
      session,
      sessions: [session],
      pending: {
        clientActionId: "pending-legacy",
        sessionId: "s",
        createdAt: "2026-12-31T09:30:00.000Z",
        input: { prompt: "旧设备兜底", harnessId: "codex" },
      },
    });
    const fullEvents = [
      { ...accepted, seq: 1 },
      {
        type: "event" as const,
        epochId: "epoch",
        channel: "session:s",
        seq: 2,
        event: "session.assistant_message",
        timestamp: "2026-12-31T09:00:00.000Z",
        payload: { sessionId: "s", turnId: "t", text: "ok" },
      },
    ];
    const fullSnap = { ...snapshot, session, sessionSeq: 2, recentEvents: fullEvents };
    const legacyClient = new LocalClient({ storage: legacyStorage, now: () => nowMs });
    await legacyClient.connect(
      connection({
        request: async (method) => {
          if (method === "project.list") return directory;
          if (method === "session.prompt.get") {
            throw new KotoTransportError(createKotoError(code, "unsupported", false));
          }
          if (method === "session.list") return { ...directory, sessions: [session] };
          if (method === "session.snapshot") return fullSnap;
          throw Error(method);
        },
        subscribe: async (_, __, onSnapshot) => {
          onSnapshot(fullSnap);
          return () => {};
        },
      }),
    );
    expect(legacyClient.snapshot().returnableId).toBe("pending-legacy");
  }

  // 4. Transport timeout on session.prompt.get -> stays incomplete (never unlocks returnableId)
  const timeoutStorage = memory();
  timeoutStorage.save({
    version: 1,
    project,
    epochId: "epoch",
    session: longSession,
    sessions: [longSession],
    pending: {
      clientActionId: "pending-timeout",
      sessionId: "s",
      createdAt: "2026-12-31T09:30:00.000Z",
      input: { prompt: "核对超时", harnessId: "codex" },
    },
  });
  const timeoutMethods: string[] = [];
  const timeoutClient = new LocalClient({ storage: timeoutStorage, now: () => nowMs });
  await timeoutClient.connect(
    connection({
      request: async (method) => {
        timeoutMethods.push(method);
        if (method === "project.list") return directory;
        if (method === "session.prompt.get") {
          throw new KotoTransportError(createKotoError("timeout", "RPC timed out", true));
        }
        throw Error(method);
      },
      subscribe: async (_, __, onSnapshot) => {
        onSnapshot(truncatedSnapshot);
        return () => {};
      },
    }),
  );
  expect(timeoutClient.snapshot().returnableId).toBeUndefined();
  expect(timeoutMethods).toEqual(["project.list", "session.prompt.get"]);
});

test("text-only standalone retryTurn does not leak composer draft attachments/quotes/pastes and preserves record.drafts", async () => {
  const dir = mkdtempSync(join(tmpdir(), "koto-standalone-retry-"));
  try {
    const storage = new FileLocalStorage(join(dir, "state.json"));
    const client = new LocalClient({ storage });
    const promptPayloads: Record<string, unknown>[] = [];
    let uploadCalls = 0;
    const snapWithMsg = {
      ...snapshot,
      session: { ...session, sessionSeq: 2 },
      sessionSeq: 2,
      recentEvents: [
        {
          type: "event" as const,
          epochId: "epoch",
          channel: "session:s",
          seq: 2,
          event: "session.assistant_message",
          timestamp: "2026-12-23T08:01:00.000Z",
          payload: { sessionId: "s", turnId: "t", text: "之前的一段回复" },
        },
      ],
    };
    await client.connect(
      connection({
        uploadAttachment: async () => {
          uploadCalls++;
          return { attachment: { attachmentId: `up-${uploadCalls}` } };
        },
        uploadText: async () => {
          uploadCalls++;
          return { attachment: { attachmentId: `paste-${uploadCalls}` } };
        },
        request: async (method, params) => {
          if (method === "project.list") return directory;
          if (method === "session.create") return created;
          if (method === "session.prompt") {
            promptPayloads.push(params);
            return {
              sessionId: "s",
              epochId: "epoch",
              sessionSeq: 2,
              queued: false,
              turn: { ...turn, turnId: "t-retry", prompt: String(params.prompt ?? "") },
            };
          }
          throw Error(method);
        },
        subscribe: async (_, __, receive) => {
          receive(snapWithMsg);
          return () => {};
        },
      }),
    );
    client.selectProject("p");
    await client.createSession({ prompt: "hello", harnessId: "codex" });

    // Populate composer draft with text, staged attachment, quoted message, and pastedText.
    const longPaste = "x".repeat(33 * 1024);
    const target = { projectId: "p", sessionId: "s" };
    client.saveDraft({ ...target, prompt: "草稿正文", pastedTexts: [longPaste] });
    client.attachBytes(target, {
      bytes: Buffer.from("draft-file"),
      filename: "draft.txt",
      mimeType: "text/plain",
      source: "upload",
    });
    client.quoteMessage(target, 2);

    const beforeComposer = client.snapshot().composer;
    expect(beforeComposer?.prompt).toBe("草稿正文");
    expect(beforeComposer?.attachments).toHaveLength(1);
    expect(beforeComposer?.references).toHaveLength(1);
    expect(beforeComposer?.pastedTexts).toEqual([longPaste]);

    // Text-only standalone retryTurn must neither attach composer items nor clear record.drafts.
    await client.promptSession({
      sessionId: "s",
      prompt: "只重试这条纯文本",
      standalone: true,
    });

    expect(uploadCalls).toBe(0);
    expect(promptPayloads).toHaveLength(1);
    expect(promptPayloads[0]).toMatchObject({
      sessionId: "s",
      prompt: "只重试这条纯文本",
    });
    expect(promptPayloads[0]?.attachmentIds).toBeUndefined();

    const afterComposer = client.snapshot().composer;
    expect(afterComposer?.prompt).toBe("草稿正文");
    expect(afterComposer?.attachments).toHaveLength(1);
    expect(afterComposer?.references).toHaveLength(1);
    expect(afterComposer?.pastedTexts).toEqual([longPaste]);
    expect(storage.load()?.drafts?.length).toBeGreaterThan(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("pre-wire session.create schema validation errors never strand pending", async () => {
  const storage = memory();
  const client = new LocalClient({ storage });
  let createCalls = 0;
  await client.connect(
    connection({
      request: async (method) => {
        if (method === "project.list") return directory;
        if (method === "session.create") {
          createCalls++;
          throw new KotoTransportError(
            createKotoError("protocol_error", "Invalid RPC params", false, { preWire: true }),
          );
        }
        throw Error(method);
      },
    }),
  );
  client.selectProject("p");

  // 1. Invalid session.create wire payload (empty title fails sessionCreateParamsSchema) rejects before persisting pending
  await expect(
    client.createSession({ prompt: "hello", harnessId: "codex", title: "" }),
  ).rejects.toThrow();
  expect(createCalls).toBe(0);
  expect(client.snapshot().pending).toBeUndefined();
  expect(storage.load()?.pending).toBeUndefined();

  // 2. Pre-wire schema error wrapped by transport/hub settles cleanly into explicit failure rather than stranding pending
  await expect(client.createSession({ prompt: "hello", harnessId: "codex" })).rejects.toThrow(
    "Invalid RPC params",
  );
  expect(createCalls).toBe(1);
  expect(client.snapshot().pending).toBeUndefined();
  expect(client.snapshot().failed).toMatchObject({
    errorCode: "protocol_error",
    input: { prompt: "hello" },
  });
});

test("a timed-out creation keeps checking the original operation through unavailable receipts without resending", async () => {
  vi.useFakeTimers();
  const client = new LocalClient({ storage: memory(), newId: () => "action" });
  const writes: string[] = [];
  let checks = 0;
  try {
    await client.connect(
      connection({
        request: async (method) => {
          if (method === "project.list") return directory;
          if (method === "session.create") writes.push(method);
          if (method === "session.creation.get" && ++checks >= 2)
            return { session, firstTurnAccepted: true };
          throw Error("timeout");
        },
      }),
    );
    client.startSession("p");
    const sent = await client.startCreateSession({ prompt: "原消息", harnessId: "codex" });
    await expect(sent.done).rejects.toThrow("timeout");
    await vi.advanceTimersByTimeAsync(30_000);
    expect(client.snapshot().session?.sessionId).toBe("s");
    expect(client.snapshot().confirmedPrompts).toMatchObject([
      { clientActionId: "action", input: { prompt: "原消息" } },
    ]);
    expect(writes).toEqual(["session.create"]);
  } finally {
    client.disconnect();
    vi.useRealTimers();
  }
});

test("manual receipt checks after five minutes offline preserve the original prompt and never resend it", async () => {
  vi.useFakeTimers();
  const storage = memory();
  storage.save({ version: 1, project, epochId: "epoch", session, sessions: [session] });
  const client = new LocalClient({ storage, newId: () => "sent-once" });
  const writes: string[] = [];
  const lookups: string[] = [];
  let received = false;
  const open = () =>
    connection({
      request: async (method, params, id) => {
        if (method === "project.list") return directory;
        if (method === "session.snapshot") return snapshot;
        if (method === "session.prompt.get") {
          lookups.push(String(params.clientActionId));
          return { status: received ? "accepted" : "pending" };
        }
        if (method === "session.prompt") writes.push(id ?? "");
        throw Error("lost receipt");
      },
      subscribe: async (_, __, receive) => {
        receive(snapshot);
        return () => {};
      },
    });
  try {
    await client.connect(open());
    await expect(client.promptSession({ sessionId: "s", prompt: "继续" })).rejects.toThrow(
      "lost receipt",
    );
    client.disconnect();
    await vi.advanceTimersByTimeAsync(300_000);
    await client.checkReceipt("sent-once");
    expect(client.snapshot().pending?.input.prompt).toBe("继续");
    await client.connect(open());
    await client.checkReceipt("sent-once");
    expect(client.snapshot().pending?.clientActionId).toBe("sent-once");
    received = true;
    await client.checkReceipt("sent-once");
    expect(client.snapshot().pending).toBeUndefined();
    expect(client.snapshot().confirmedPrompts).toMatchObject([
      { clientActionId: "sent-once", input: { prompt: "继续" } },
    ]);
    expect(new Set(lookups)).toEqual(new Set(["sent-once"]));
    expect(writes).toEqual(["sent-once"]);
  } finally {
    client.disconnect();
    vi.useRealTimers();
  }
});
