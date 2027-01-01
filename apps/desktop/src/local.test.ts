import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connectLoopback, LocalClient, type LocalConnection } from "@koto/client-core";
import { expect, test, vi } from "vitest";
import { localIntent } from "./access.ts";
import { localMachineEnrolled, readDiscovery } from "./discovery.ts";
import { LocalDesktop, latestUsage, transcript } from "./local.ts";

test("only the active main frame can request a closed set of local actions", () => {
  const mainFrame = { url: "koto-app://desktop/index.html" };
  const sender = { mainFrame };
  const event = { sender, senderFrame: mainFrame };
  const submit = { kind: "send", projectId: "p", prompt: "go", harnessId: "codex" };
  expect(localIntent(sender, event, [submit])).toEqual(submit);
  for (const request of [
    [],
    ["connect"],
    [{ kind: "pick", path: "/etc" }],
    [{ kind: "machine.shutdown" }],
    [{ ...submit, runtimeMode: "auto" }],
    [{ ...submit, prompt: " " }],
    [{ ...submit, projectId: 1 }],
    [{ kind: "connect" }, {}],
  ]) {
    expect(() => localIntent(sender, event, request)).toThrow();
  }
  expect(() =>
    localIntent(sender, { ...event, senderFrame: { ...mainFrame } }, [submit]),
  ).toThrow();
  expect(() => localIntent(undefined, event, [submit])).toThrow();
});

test("local pairing follows the service credentials in the selected home", ({ onTestFinished }) => {
  const home = mkdtempSync(join(tmpdir(), "koto-enrollment-"));
  onTestFinished(() => rmSync(home, { recursive: true, force: true }));
  const secrets = join(home, ".koto", "userdata", "secrets");
  mkdirSync(secrets, { recursive: true, mode: 0o700 });
  expect(localMachineEnrolled(home)).toBe(false);
  writeFileSync(join(secrets, "hub-credentials.json"), "", { mode: 0o600 });
  expect(localMachineEnrolled(home)).toBe(true);
  expect(localMachineEnrolled(join(home, "dev"))).toBe(false);
});

test("only reads the private user-owned local daemon file and refuses symbolic links", async ({
  onTestFinished,
}) => {
  const home = mkdtempSync(join(tmpdir(), "koto-101-"));
  onTestFinished(() => rmSync(home, { recursive: true, force: true }));
  const data = join(home, ".koto", "userdata");
  mkdirSync(data, { recursive: true, mode: 0o700 });
  const file = join(data, "daemon.json");
  const discovery = {
    ownerId: "owner",
    machineId: "local",
    pid: 1,
    host: "127.0.0.1",
    port: 5000,
    wsUrl: "ws://127.0.0.1:5000",
    loopbackToken: "secret",
    epochId: "epoch",
    protocolVersion: 1,
    startedAt: "2026-12-15T00:00:00.000Z",
  };
  writeFileSync(file, JSON.stringify(discovery), { mode: 0o600 });
  expect(await readDiscovery(home)).toEqual(discovery);
  chmodSync(file, 0o644);
  await expect(readDiscovery(home)).rejects.toThrow();
  rmSync(file);
  writeFileSync(join(data, "other"), JSON.stringify(discovery), { mode: 0o600 });
  symlinkSync("other", file);
  await expect(readDiscovery(home)).rejects.toThrow();
});

const caps = {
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
};

test("desktop exposes only user-facing catalog data, checks project and model, and never repeats an uncertain send", async () => {
  const createdAt = "2026-12-15T00:00:00.000Z";
  const project = {
    machineId: "m",
    projectId: "p",
    rootPath: "/repo",
    name: "repo",
    createdAt,
    updatedAt: createdAt,
    worktreeSetupCommand: "sensitive",
  };
  const writes: unknown[] = [];
  const receipt = Promise.withResolvers<void>();
  const client = new LocalClient({ storage: { load: () => undefined, save: () => {} } });
  const connection: LocalConnection = {
    machineId: "m",
    epochId: "e",
    connected: true,
    close() {},
    onClose: () => () => {},
    subscribe: async () => {
      throw Error();
    },
    request: async (method, params) => {
      if (method === "project.list")
        return {
          projects: [project, { ...project, projectId: "q", rootPath: "/other" }],
          epochId: "e",
          machineSeq: 1,
        };
      if (method === "harness.catalog.get")
        return {
          epochId: "e",
          machineSeq: 1,
          catalog: {
            updatedAt: createdAt,
            harnesses: [
              {
                harnessId: "codex",
                displayName: "Codex",
                enabled: true,
                status: "ready",
                capabilities: caps,
                cliArgs: ["sensitive"],
                models: [{ id: "one", name: "One", supportedThinkingLevels: [] }],
              },
            ],
          },
        };
      if (method === "session.list") return { sessions: [], epochId: "e", machineSeq: 1 };
      if (method === "session.creation.get") return { pending: true };
      if (["project.branches.list", "worktree.list", "machine.config.get"].includes(method))
        throw Error("not available");
      writes.push(params);
      await receipt.promise;
      throw Error("sensitive");
    },
  };
  const desktop = new LocalDesktop(
    client,
    { connect: async () => connection, enable: () => "blocked", pick: async () => undefined },
    () => {},
  );
  expect((await desktop.run({ kind: "read" })).connected).toBe(false);
  const view = await desktop.run({ kind: "connect" });
  expect(JSON.stringify(view)).not.toContain("sensitive");
  expect(view.harnesses[0]?.models).toEqual([{ id: "one", name: "One" }]);
  await desktop.run({ kind: "select", projectId: "p" });
  const message = {
    kind: "send",
    projectId: "p",
    harnessId: "codex",
    model: "one",
    prompt: "go",
  } as const;
  for (const change of [{ model: "other" }, { harnessId: "other" }, { projectId: "other" }]) {
    expect((await desktop.run({ ...message, ...change })).error).toBeTruthy();
  }
  expect(writes).toEqual([]);
  const sending = desktop.run(message);
  const next = {
    projectId: "p",
    prompt: "follow-up",
    pastedTexts: ["x".repeat(32769)],
    harnessId: "codex",
    model: "one",
  };
  const saved = await desktop.run({ kind: "draft", ...next });
  expect(saved.error).toBeUndefined();
  expect(saved.composer).toEqual(next);
  const other = await desktop.run({ kind: "select", projectId: "q" });
  expect(other.projectId).toBe("q");
  const edited = await desktop.run({ kind: "draft", projectId: "q", prompt: "other" });
  expect(edited.composer?.prompt).toBe("other");
  receipt.resolve();
  expect((await sending).error).toBeUndefined();
  const uncertain = await desktop.run({ kind: "select", projectId: "p" });
  expect(uncertain.composer).toEqual(next);
  expect(uncertain.pending).toBe(true);
  expect(JSON.stringify(uncertain)).not.toContain("sensitive");
  await desktop.run(message);
  const fresh = await desktop.run({ kind: "newSession", projectId: "p" });
  expect(fresh.pending).toBe(false);
  expect(fresh.composer).toEqual(next);
  const parked = fresh.pendingCreations?.[0];
  if (!parked) throw Error("missing pending creation");
  const review = await desktop.run({ kind: "reviewCreation", projectId: "p", actionId: parked.id });
  expect(review.pending).toBe(true);
  expect(writes).toEqual([
    {
      projectId: "p",
      prompt: "go",
      model: "one",
      harnessId: "codex",
      runtimeMode: "approval-required",
    },
  ]);
});

test("enable performs no registration on read, reports approval, and connects only on success", async () => {
  let enabled = "requiresApproval";
  let starts = 0;
  let connections = 0;
  const desktop = new LocalDesktop(
    new LocalClient({ storage: { load: () => undefined, save: () => {} } }),
    {
      enable: () => {
        starts++;
        return enabled;
      },
      connect: async () => {
        connections++;
        throw Error();
      },
      pick: async () => undefined,
    },
    () => {},
  );
  await desktop.run({ kind: "read" });
  expect(starts).toBe(0);
  expect((await desktop.run({ kind: "enable" })).error).toContain("系统设置");
  expect(connections).toBe(0);
  enabled = "enabled";
  expect((await desktop.run({ kind: "enable" })).error).toContain("连接本机");
  expect(connections).toBe(1);
});

test("a delivered prompt replaces only its own pending bubble before the receipt arrives", () => {
  const pending = {
    clientActionId: "second",
    sessionId: "s",
    createdAt: "2026-12-25T17:10:00Z",
    input: { prompt: "你好你好", harnessId: "claude" as const },
  };
  const message = (seq: number, clientActionId: string) => ({
    type: "event" as const,
    epochId: "epoch",
    channel: "session:s",
    timestamp: pending.createdAt,
    event: "session.user_message",
    seq,
    clientActionId,
    payload: { text: pending.input.prompt, clientActionId },
  });
  const events = [message(1, "first")];
  const ids = () => transcript({ pending, draft: undefined, events }).map((row) => row.id);
  expect(ids()).toEqual(["1", "pending"]);
  events.push(message(2, "second"));
  expect(ids()).toEqual(["1", "2"]);
});

test("a running tool changes in place and never discloses raw command payloads", () => {
  const base = {
    type: "event",
    epochId: "epoch",
    channel: "session:s",
    timestamp: "2026-12-15T00:00:00.000Z",
  } as const;
  const tool = {
    toolCallId: "id",
    title: "读取文件",
    kind: "read",
    rawInput: "sensitive",
    rawOutput: "sensitive",
  };
  const rows = transcript({
    pending: undefined,
    draft: undefined,
    events: [
      { ...base, seq: 1, event: "session.user_message", payload: { text: "go" } },
      {
        ...base,
        seq: 2,
        event: "session.tool_call",
        payload: { turnId: "t", toolCall: { ...tool, status: "in_progress" } },
      },
      {
        ...base,
        seq: 3,
        event: "session.tool_call.updated",
        payload: { turnId: "t", toolCall: { ...tool, status: "completed" } },
      },
      { ...base, seq: 4, event: "session.user_message", payload: { text: "补充", steered: true } },
      { ...base, seq: 5, event: "session.assistant_message", payload: { text: "done" } },
    ],
  });
  expect(rows.map((row) => row.text)).toEqual(["go", "已完成 · 读取文件", "补充", "done"]);
  expect(rows[1]).toMatchObject({ toolKind: "read", toolTitle: "读取文件", status: "success" });
  expect(JSON.stringify(rows)).not.toContain("sensitive");
  expect(rows[2]?.steered).toBe(true);
  expect(rows[0]?.steered).toBeUndefined();
});

test("local connection stops and directs the user to upgrade on incompatible protocol", async () => {
  const desktop = new LocalDesktop(
    new LocalClient({ storage: { load: () => undefined, save: () => {} } }),
    {
      enable: () => "enabled",
      connect: () =>
        connectLoopback({
          ownerId: "owner",
          machineId: "local",
          pid: 1,
          host: "127.0.0.1",
          port: 5000,
          wsUrl: "ws://127.0.0.1:5000",
          loopbackToken: "secret",
          epochId: "epoch",
          protocolVersion: 999,
          startedAt: "2026-12-15T00:00:00.000Z",
        }),
      pick: async () => undefined,
    },
    () => {},
  );
  for (const kind of ["connect", "enable"] as const) {
    const result = await desktop.run({ kind });
    expect(result.connected).toBe(false);
    expect(result.error).toContain("升级");
    expect(result.error).not.toContain("重试");
  }
});

test("streaming preserves text around tools until the durable reply takes sequence order", () => {
  const timestamp = "2026-12-15T00:00:00.000Z";
  const base = { type: "event", epochId: "epoch", channel: "session:s", timestamp } as const;
  const toolCall = { toolCallId: "id", title: "读取文件", status: "in_progress" };
  const state = {
    order: [
      { id: "t:reply:0", text: "开始" },
      { id: "t:tool:id" },
      { id: "t:reply:2", text: "结束" },
    ],
    pending: undefined,
    events: [
      { ...base, seq: 1, event: "session.user_message", payload: { turnId: "t", text: "go" } },
      { ...base, seq: 2, event: "session.tool_call", payload: { turnId: "t", toolCall } },
    ],
    draft: {
      sessionId: "s",
      turnId: "t",
      text: "开始结束",
      thinking: "",
      toolCalls: [],
      chunkIndex: 1,
      updatedAt: timestamp,
    },
  };
  const start = transcript({
    ...state,
    events: state.events.slice(0, 1),
    order: state.order.slice(0, 1),
  });
  const streaming = transcript(state);
  expect(streaming[1]?.id).toBe(start[1]?.id);
  expect(streaming.map((row) => row.text)).toEqual(["go", "开始", "执行中 · 读取文件", "结束"]);
  const settled = transcript({
    ...state,
    draft: undefined,
    events: [
      ...state.events,
      {
        ...base,
        seq: 3,
        event: "session.tool_call.updated",
        payload: { turnId: "t", toolCall: { ...toolCall, status: "completed" } },
      },
      {
        ...base,
        seq: 4,
        event: "session.assistant_message",
        payload: { turnId: "t", text: "完成" },
      },
    ],
  });
  expect(settled.map((row) => row.text)).toEqual(["go", "已完成 · 读取文件", "完成"]);
  expect(settled[2]?.id).not.toBe(streaming[3]?.id);
  expect(settled[1]?.id).toBe(streaming[2]?.id);
  expect(streaming.map((row) => row.status)).toEqual([undefined, "running", "running", "running"]);
  expect(settled[1]?.status).toBe("success");
});

test("accepts only targeted decisions, single-turn stops and local draft edits", () => {
  const mainFrame = { url: "koto-app://desktop/index.html" };
  const sender = { mainFrame };
  const parse = (input: unknown) =>
    localIntent(sender, { sender, senderFrame: mainFrame }, [input]);
  const stop = { kind: "stop", sessionId: "s", turnId: "t" };
  const answer = { ...stop, kind: "answer", requestId: "r", decision: "accept", text: "继续" };
  const draft = { kind: "draft", projectId: "p", prompt: "" };
  const multi = {
    ...stop,
    kind: "answer",
    requestId: "r",
    decision: "accept",
    answers: [{ id: "q", text: "yes" }],
  };
  for (const input of [stop, answer, draft, multi]) expect(parse(input)).toEqual(input);
  for (const input of [
    { ...multi, answers: [{ id: "q", text: "yes", command: "run" }] },
    { ...multi, answers: [] },
    { ...multi, decision: "decline" },
    { ...multi, text: "mixed" },
    { ...multi, answers: [{ id: "q", text: " " }] },
  ])
    expect(() => parse(input)).toThrow();
  for (const input of [
    { ...stop, text: "附带内容" },
    { ...stop, turnId: " " },
    { ...answer, decision: "all" },
    { ...answer, path: "file" },
    { ...answer, requestId: 1 },
    { ...draft, sessionId: "s" },
    { ...draft, pastedTexts: [""] },
  ])
    expect(() => parse(input)).toThrow();
});

test("stale answers and stops fail closed before any connection", async () => {
  const client = new LocalClient({ storage: { load: () => undefined, save: () => {} } });
  const desktop = new LocalDesktop(
    client,
    {
      enable: () => "blocked",
      connect: async () => {
        throw Error();
      },
      pick: async () => undefined,
    },
    () => {},
  );
  const target = { sessionId: "s", turnId: "t" };
  expect((await desktop.run({ ...target, kind: "stop" })).error).toBeTruthy();
  expect(
    (await desktop.run({ ...target, kind: "answer", requestId: "r", decision: "accept" })).error,
  ).toBeTruthy();
});

test("unknown tool status stays available without suggesting execution", () => {
  const rows = transcript({
    draft: undefined,
    pending: undefined,
    events: [
      {
        type: "event",
        epochId: "e",
        channel: "session:s",
        timestamp: "2026-12-15T00:00:00.000Z",
        seq: 1,
        event: "session.tool_call",
        payload: {
          turnId: "t",
          toolCall: { toolCallId: "id", title: "读取文件", status: "future_state" },
        },
      },
    ],
  });
  expect(rows).toMatchObject([{ text: "状态未知 · 读取文件", rawStatus: "future_state" }]);
});

test("unrecognized approvals offer no action and cannot be answered via IPC", async () => {
  const client = new LocalClient({ storage: { load: () => undefined, save: () => {} } });
  const desktop = new LocalDesktop(client, { pick: async () => undefined }, () => {});
  const answer = vi.spyOn(client, "respondRuntime").mockResolvedValue();
  const target = { requestId: "r", sessionId: "s", turnId: "t" };
  const state = client.snapshot();
  const snapshot = vi.spyOn(client, "snapshot");
  for (const change of [
    { kind: "future_approval" },
    { status: "deferred" },
    {
      options: [
        { optionId: "yes", kind: "allow_once", name: "允许" },
        { optionId: "maybe", kind: "future_choice", name: "未知" },
      ],
    },
  ]) {
    const request = JSON.parse(
      JSON.stringify({
        ...target,
        title: "申请权限",
        status: "pending",
        kind: "permission",
        options: [],
        ...change,
      }),
    );
    snapshot.mockReturnValue({ ...state, runtimeRequests: [request] });
    expect(desktop.view().requests).toMatchObject([{ kind: "unsupported" }]);
    expect(
      (await desktop.run({ kind: "answer", ...target, decision: "accept" })).error,
    ).toBeTruthy();
    expect(answer).not.toHaveBeenCalled();
  }
});

test("only durable message text can be quoted, and expired attachments are visibly retained", () => {
  const base = {
    type: "event",
    epochId: "e",
    channel: "session:s",
    timestamp: "2026-12-15T00:00:00.000Z",
  } as const;
  const rows = transcript({
    draft: undefined,
    pending: undefined,
    events: [
      {
        ...base,
        seq: 1,
        event: "session.user_message",
        payload: { text: "", attachments: [{ filename: "log.txt", status: "expired" }] },
      },
      { ...base, seq: 2, event: "session.user_message", payload: { text: "question" } },
      { ...base, seq: 3, event: "session.assistant_message", payload: { text: "reply" } },
      {
        ...base,
        seq: 4,
        event: "session.runtime_request.resolved",
        payload: { request: { kind: "permission", status: "cancelled" } },
      },
    ],
  });
  expect(rows.map((row) => row.seq)).toEqual([undefined, 2, 3, undefined]);
  expect(rows[0]?.text).toContain("log.txt");
  expect(rows[0]?.text).toContain("过期");
  expect(rows[0]?.body).toBe("");
  expect(rows[0]?.attachments).toEqual([
    { id: "1:att:0", filename: "log.txt（已过期）", expired: true },
  ]);
  expect(rows[3]?.text).toBe("权限请求已取消");
});

test("a competing decision, cancellation, or lost receipt gets a distinct notice without replay", async () => {
  const client = new LocalClient({ storage: { load: () => undefined, save: () => {} } });
  const desktop = new LocalDesktop(client, { pick: async () => undefined }, vi.fn());
  const target = { requestId: "r", sessionId: "s", turnId: "t" };
  const intent = { kind: "answer", decision: "accept", ...target } as const;
  const state = client.snapshot();
  const snapshot = vi.spyOn(client, "snapshot");
  const answer = vi.spyOn(client, "respondRuntime");
  for (const [status, message] of [
    ["resolved", "权限请求已在另一台设备处理。"],
    ["cancelled", "权限请求已取消。"],
    ["lost", "暂时无法确认处理结果，请核对会话记录。"],
  ] as const) {
    snapshot.mockReturnValue({
      ...state,
      connected: true,
      detail: "ready",
      runtimeRequests: [
        {
          ...target,
          title: "申请权限",
          status: "pending",
          kind: "permission",
          createdAt: "2026-12-15T00:00:00.000Z",
          options: [{ optionId: "allow", kind: "allow_once", name: "允许" }],
        },
      ],
    });
    answer.mockImplementationOnce(async () => {
      snapshot.mockReturnValue(state);
      throw Object.assign(Error("private"), {
        code: status === "lost" ? "timeout" : "already_resolved",
        details: { status },
      });
    });
    const result = await desktop.run(intent);
    expect(result.error).toBe(message);
    expect(result.requests).toEqual([]);
    await desktop.run({ kind: "read" });
    expect(answer).toHaveBeenCalledTimes(1);
    answer.mockClear();
  }
  desktop.close();
});

test("a delayed answer after the cancellation event still explains the correct resolution", async () => {
  const client = new LocalClient({ storage: { load: () => undefined, save: () => {} } });
  const desktop = new LocalDesktop(client, { pick: async () => undefined }, vi.fn());
  const target = { requestId: "r", sessionId: "s", turnId: "t" };
  vi.spyOn(client, "snapshot").mockReturnValue({
    ...client.snapshot(),
    events: [
      {
        type: "event",
        epochId: "e",
        channel: "session:s",
        timestamp: "2026-12-15T00:00:00.000Z",
        seq: 1,
        event: "session.runtime_request.resolved",
        payload: { request: { ...target, kind: "permission", status: "cancelled" } },
      },
    ],
  });
  const answer = vi.spyOn(client, "respondRuntime");
  expect((await desktop.run({ kind: "answer", decision: "accept", ...target })).error).toBe(
    "权限请求已取消。",
  );
  expect(answer).not.toHaveBeenCalled();
  desktop.close();
});

test("a rejected attachment explains expiry or loss without revealing private device details", async () => {
  const client = new LocalClient({ storage: { load: () => undefined, save: () => {} } });
  const desktop = new LocalDesktop(client, { pick: async () => undefined }, vi.fn());
  vi.spyOn(client, "snapshot").mockReturnValue({
    ...client.snapshot(),
    connected: true,
    composerTarget: { projectId: "p", sessionId: "s" },
  });
  const prompt = vi.spyOn(client, "promptSession");
  for (const [code, reason] of [
    ["invalid_request", "attachment_expired"],
    ["not_found", "attachment_not_found"],
  ]) {
    prompt.mockRejectedValueOnce(Object.assign(Error("private"), { code, details: { reason } }));
    const result = await desktop.run({ kind: "prompt", sessionId: "s", prompt: "go" });
    expect(result.error).toBe("附件已失效或过期，请重新添加后再发送。");
  }
  desktop.close();
});

test("an obsolete approval without history invites a refresh without guessing its type", async () => {
  const client = new LocalClient({ storage: { load: () => undefined, save: () => {} } });
  const desktop = new LocalDesktop(client, { pick: async () => undefined }, vi.fn());
  const result = await desktop.run({
    kind: "answer",
    decision: "accept",
    requestId: "missing",
    sessionId: "s",
    turnId: "t",
  });
  expect(result.error).toBe("此操作已失效，请刷新会话。");
  desktop.close();
});

test.each(["project.list", "harness.catalog.get"])(
  "failed %s waits for its sibling before admitting another refresh",
  async (failed) => {
    const hold = Promise.withResolvers<void>();
    let refreshing = false;
    let requests = 0;
    const connection: LocalConnection = {
      machineId: "m",
      epochId: "e",
      connected: true,
      close() {},
      onClose: () => () => {},
      subscribe: async () => {
        throw Error();
      },
      request: async (method) => {
        if (refreshing) {
          requests++;
          if (method === failed) throw Error("offline");
          await hold.promise;
        }
        const common = { epochId: "e", machineSeq: 1 };
        if (method === "project.list") return { ...common, projects: [] };
        if (method === "session.list") return { ...common, sessions: [] };
        if (method === "harness.catalog.get")
          return { ...common, catalog: { harnesses: [], updatedAt: "2026-12-15T00:00:00.000Z" } };
        throw Error("unexpected request");
      },
    };
    const client = new LocalClient({ storage: { load: () => undefined, save: () => {} } });
    await client.connect(connection);
    const desktop = new LocalDesktop(client, { pick: async () => undefined }, () => {});
    refreshing = true;
    const first = desktop.run({ kind: "refreshWorkspace" });
    await new Promise((resolve) => setImmediate(resolve));
    const second = desktop.run({ kind: "refreshWorkspace" });
    hold.resolve();
    const [initial, next] = await Promise.all([first, second]);
    expect(next.error).toContain("操作进行中");
    expect(requests).toBe(2);
    expect(initial.error).toBeTruthy();
    refreshing = false;
    expect((await desktop.run({ kind: "refreshWorkspace" })).error).toBeUndefined();
    desktop.close();
    client.disconnect();
  },
);

test("new session settings persist empty drafts and replace a previously selected worktree", async () => {
  const client = new LocalClient({ storage: { load: () => undefined, save: () => {} } });
  const now = new Date().toISOString();
  const common = { epochId: "e", machineSeq: 0 };
  const connection: LocalConnection = {
    connected: true,
    machineId: "m",
    epochId: "e",
    onClose: () => () => {},
    close() {},
    subscribe: async () => {
      throw Error();
    },
    request: async (method) => {
      if (method === "project.list")
        return {
          ...common,
          projects: [
            {
              projectId: "p",
              machineId: "m",
              rootPath: "/project",
              name: "name",
              createdAt: now,
              updatedAt: now,
            },
          ],
        };
      if (method === "project.branches.list")
        return {
          projectId: "p",
          isGitRepository: true,
          branches: [{ name: "main", isCurrent: true, isRemote: false }],
        };
      if (method === "worktree.list") return { ...common, worktrees: [] };
      throw Error("unexpected");
    },
  };
  await client.connect(connection);
  const desktop = new LocalDesktop(client, { pick: async () => undefined }, () => {});
  const initial = await desktop.run({ kind: "newSession", projectId: "p" });
  expect(initial.projectId).toBe("p");
  expect(initial.workspaceOptionsStatus).toBe("loading");
  await vi.waitFor(() => expect(desktop.view().workspaceOptions?.branches).toEqual(["main"]));
  expect(desktop.view().workspaceOptionsStatus).toBe("ready");
  const pending = {
    projectId: "p",
    prompt: "",
    harnessId: "codex",
    runtimeMode: "auto" as const,
    thinkingLevel: "high",
    createWorktree: { createBranch: true, branch: "fix", baseBranch: "main" },
  };
  expect((await desktop.run({ kind: "draft", ...pending })).composer).toMatchObject(pending);
  const back = await desktop.run({
    kind: "draft",
    projectId: "p",
    prompt: "new",
    runtimeMode: "approval-required",
  });
  expect(back.composer?.createWorktree).toBeUndefined();
  expect(back.composer?.thinkingLevel).toBeUndefined();
  expect(
    (
      await desktop.run({
        kind: "renameSession",
        projectId: "p",
        sessionId: "stale",
        title: "overwrite",
      })
    ).error,
  ).toBeTruthy();
  desktop.close();
});

test("workspaceOptions tracks error status and recovers on retry", async () => {
  const client = new LocalClient({ storage: { load: () => undefined, save: () => {} } });
  const now = "2026-12-15T00:00:00.000Z";
  const common = { epochId: "e", machineSeq: 1 };
  let failBranches = true;
  const connection: LocalConnection = {
    machineId: "m",
    epochId: "e",
    connected: true,
    close() {},
    onClose() {
      return () => {};
    },
    subscribe: async () => () => {},
    request: async (method) => {
      if (method === "machine.config.get") {
        return {
          ...common,
          config: {
            machineId: "m",
            maxRuntimeMode: "full-access",
            mindMaxRuntimeMode: "auto",
            allowRemoteTerminal: true,
          },
        };
      }
      if (method === "session.list") return { ...common, sessions: [] };
      if (method === "project.list") {
        return {
          ...common,
          projects: [
            {
              projectId: "p",
              machineId: "m",
              rootPath: "/project",
              name: "name",
              createdAt: now,
              updatedAt: now,
            },
          ],
        };
      }
      if (method === "project.branches.list") {
        if (failBranches) throw Error("git failed");
        return {
          projectId: "p",
          isGitRepository: true,
          branches: [{ name: "main", isCurrent: true, isRemote: false }],
        };
      }
      if (method === "worktree.list") return { ...common, worktrees: [] };
      throw Error("unexpected");
    },
  };
  await client.connect(connection);
  const desktop = new LocalDesktop(client, { pick: async () => undefined }, () => {});
  await desktop.run({ kind: "newSession", projectId: "p" });
  await vi.waitFor(() => expect(desktop.view().workspaceOptionsStatus).toBe("error"));
  expect(desktop.view().workspaceOptions).toBeUndefined();
  failBranches = false;
  const retried = await desktop.run({ kind: "workspaceOptions", projectId: "p" });
  expect(retried.workspaceOptionsStatus).toBe("ready");
  expect(retried.workspaceOptions?.branches).toEqual(["main"]);
  desktop.close();
});

async function sessionDesktop(succeeds: boolean) {
  const timestamp = "2026-12-15T00:00:00.000Z";
  const project = {
    machineId: "m",
    projectId: "p",
    rootPath: "/repo",
    name: "repo",
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  const target = { projectId: "p", sessionId: "s" };
  const base = { epochId: "e", machineSeq: 1 };
  const session = {
    ...target,
    machineId: "m",
    harnessId: "codex",
    worktreeId: "wt",
    title: "title",
    model: "base",
    availableThinkingLevels: Array.of({ value: "low", label: "Low" }),
    thinkingLevel: "low",
    cwd: "/repo",
    status: "running",
    runtimeMode: "approval-required",
    interactionMode: "default",
    origin: "user",
    capabilities: caps,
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
  const created = { ...base, sessionSeq: 2, session, turn };
  const gate = Promise.withResolvers<void>();
  const writes: unknown[] = [];
  const client = new LocalClient({ storage: { load: () => undefined, save: () => {} } });
  await client.connect({
    machineId: "m",
    epochId: "e",
    connected: true,
    close() {},
    onClose: () => () => {},
    subscribe: async (_, __, receive) => {
      receive({
        ...created,
        activeTurn: turn,
        queuedTurns: [],
        pendingRuntimeRequests: [],
        recentEvents: [],
        generatedAt: timestamp,
      });
      return () => {};
    },
    request: async (method, params) => {
      if (method === "project.list") return { ...base, projects: [project] };
      if (method === "session.create") return created;
      if (method === "harness.catalog.get")
        return {
          ...base,
          catalog: {
            updatedAt: timestamp,
            harnesses: [
              {
                harnessId: "codex",
                displayName: "Codex",
                enabled: true,
                status: "ready",
                capabilities: caps,
                models: [
                  {
                    id: "one",
                    name: "One",
                    supportedThinkingLevels: [{ value: "high", label: "High" }],
                  },
                  {
                    id: "base",
                    name: "Base",
                    supportedThinkingLevels: [{ value: "low", label: "Low" }],
                  },
                ],
              },
            ],
          },
        };
      if (method === "session.delete")
        return { ...base, sessionId: "s", deleted: true, worktreeRemoved: false };
      writes.push(params);
      if (method === "session.strategy.update") {
        await gate.promise;
        if (!succeeds) throw Error("denied");
        return { ...created, session: { ...session, ...params } };
      }
      return { sessionId: "s", turn, queued: true, epochId: "e", sessionSeq: 2 };
    },
  });
  client.startSession("p");
  await client.createSession({ prompt: "go" });
  const desktop = new LocalDesktop(client, { pick: async () => undefined }, () => {});
  await desktop.loadCatalog();
  return { desktop, client, gate, writes, target };
}

test("deleting a session reports a retained shared Worktree", async () => {
  const { desktop, client, target } = await sessionDesktop(true);
  const result = await desktop.run({
    kind: "deleteSession",
    ...target,
    confirmed: true,
    confirmedWorktreeId: "wt",
  });
  expect(result.error).toBeUndefined();
  expect(result.notice).toBe("会话已删除，Worktree 已保留。");
  desktop.close();
  client.disconnect();
});

test.each([true, false])(
  "desktop saves strategy changes before sending (save succeeds: %s)",
  async (succeeds) => {
    const { desktop, client, gate, writes, target } = await sessionDesktop(succeeds);
    const first = desktop.run({ kind: "strategy", ...target, model: "one" });
    const next = desktop.run({ kind: "strategy", ...target, runtimeMode: "auto" });
    const edit = await desktop.run({ kind: "draft", ...target, prompt: "message" });
    const send = desktop.run({ kind: "prompt", sessionId: "s", prompt: "message" });
    expect(writes).toHaveLength(1);
    gate.resolve();
    const [one, two, result] = await Promise.all([first, next, send]);
    expect(edit.error).toBeUndefined();
    expect(edit.strategy).toMatchObject({ model: "one", runtimeMode: "auto" });
    expect(writes).toEqual([
      { sessionId: "s", model: "one" },
      { sessionId: "s", runtimeMode: "auto" },
      ...(succeeds ? [{ sessionId: "s", prompt: "message" }] : []),
    ]);
    if (succeeds)
      expect([one.error, two.error, result.error]).toEqual([undefined, undefined, undefined]);
    else {
      expect(one.error).toContain("保存");
      expect(result.error).toBeTruthy();
      expect(desktop.view().composer?.prompt).toBe("message");
    }
    desktop.close();
    client.disconnect();
  },
);

test("model switches immediately replace the available levels and reject stale choices", async () => {
  const { desktop, client, gate, writes, target } = await sessionDesktop(true);
  const changing = desktop.run({ kind: "strategy", ...target, model: "one" });
  const options = desktop.view().strategy;
  const stale = desktop.run({ kind: "strategy", ...target, thinkingLevel: "low" });
  const valid = desktop.run({ kind: "strategy", ...target, thinkingLevel: "high" });
  gate.resolve();
  const [, invalid, accepted] = await Promise.all([changing, stale, valid]);
  expect(options?.levels.map((l) => l.value)).toEqual(["high"]);
  expect(options?.thinkingLevel).toBeUndefined();
  expect(invalid.error).toBeTruthy();
  expect(accepted.error).toBeUndefined();
  expect(writes).toEqual([
    { sessionId: "s", model: "one" },
    { sessionId: "s", thinkingLevel: "high" },
  ]);
  desktop.close();
  client.disconnect();
});

test("a failed strategy names the original session after switching away", async () => {
  const { desktop, client, gate, target } = await sessionDesktop(false);
  const save = desktop.run({ kind: "strategy", ...target, model: "one" });
  client.startSession("p");
  gate.resolve();
  expect((await save).error).toContain("title");
  desktop.close();
  client.disconnect();
});

test.each(["none", "queued", "inflight"])(
  "a model switch discards only levels selected before it (new level: %s)",
  async (scenario) => {
    const { desktop, client, gate, writes, target } = await sessionDesktop(true);
    const base = { kind: "strategy", ...target } as const;
    const old = { ...base, thinkingLevel: "low" };
    const permission = { ...base, runtimeMode: "auto" } as const;
    const requests = [
      desktop.run(scenario === "inflight" ? old : permission),
      desktop.run(scenario === "inflight" ? permission : old),
      desktop.run({ ...base, model: "one" }),
    ];
    const switched = desktop.view().strategy;
    if (scenario !== "none") requests.push(desktop.run({ ...base, thinkingLevel: "high" }));
    const selected = desktop.view().strategy;
    gate.resolve();
    const results = await Promise.all(requests);
    expect(results.every((r) => !r.error)).toBe(true);
    expect(switched?.thinkingLevel).toBeUndefined();
    expect(switched?.levels.map((l) => l.value)).toEqual(["high"]);
    expect(selected?.thinkingLevel).toBe(scenario === "none" ? undefined : "high");
    expect(writes).toEqual([
      {
        sessionId: "s",
        ...(scenario === "inflight" ? { thinkingLevel: "low" } : { runtimeMode: "auto" }),
      },
      {
        sessionId: "s",
        model: "one",
        ...(scenario === "inflight" ? { runtimeMode: "auto" } : {}),
        ...(scenario !== "none" ? { thinkingLevel: "high" } : {}),
      },
    ]);
    desktop.close();
    client.disconnect();
  },
);
test("only workspace events offer a historical patch lookup, never an unrelated turn hash", () => {
  const frame = {
    type: "event",
    epochId: "epoch",
    channel: "session:s",
    timestamp: "2026-12-15T00:00:00.000Z",
    event: "session.diff.updated",
  } as const;
  const payload = {
    files: [{ path: "a.ts" }],
    totalAdditions: 1,
    totalDeletions: 0,
    diffHash: "workspace",
  };
  const rows = transcript({
    events: [
      { ...frame, seq: 1, payload: { ...payload, turnId: "t", diffHash: "raw-turn" } },
      { ...frame, seq: 2, payload },
    ],
    draft: undefined,
    pending: undefined,
  });
  expect(rows[0]).toMatchObject({ changes: ["a.ts"], text: "本轮变更 · 1 个文件 · +1 −0" });
  expect(rows[0]).not.toHaveProperty("diffHash");
  expect(rows[1]).toMatchObject({ changes: ["a.ts"], diffHash: "workspace" });
});

test("computes assistant turn durationMs for the 0ms timestamp tooltip", () => {
  const base = {
    type: "event",
    epochId: "epoch",
    channel: "session:s",
  } as const;
  const rows = transcript({
    events: [
      {
        ...base,
        seq: 1,
        timestamp: "2026-12-15T10:00:00.000Z",
        event: "session.thinking",
        payload: { turnId: "t1", text: "分析中" },
      },
      {
        ...base,
        seq: 2,
        timestamp: "2026-12-15T10:00:38.000Z",
        event: "session.assistant_message",
        payload: { turnId: "t1", text: "已完成" },
      },
    ],
    draft: undefined,
    pending: undefined,
  });
  const reply = rows.find((row) => row.kind === "assistant");
  expect(reply).toMatchObject({
    text: "已完成",
    durationMs: 38_000,
  });
});

test("extracts structured toolData, preserves fileChange diffs, and marks cut-off tools aborted on cancel", () => {
  const base = {
    type: "event",
    epochId: "epoch",
    channel: "session:s",
  } as const;
  const rows = transcript({
    events: [
      {
        ...base,
        seq: 1,
        timestamp: "2026-12-15T10:00:00.000Z",
        event: "session.tool_call",
        payload: {
          turnId: "t1",
          toolCall: {
            toolCallId: "fc-1",
            title: "Apply file changes",
            kind: "edit",
            status: "completed",
            rawInput: {
              changes: [
                { path: "src/a.ts", kind: { type: "update" }, diff: "@@ -1 +1 @@\n-old\n+new\n" },
              ],
            },
          },
        },
      },
      {
        ...base,
        seq: 2,
        timestamp: "2026-12-15T10:00:01.000Z",
        event: "session.tool_call",
        payload: {
          turnId: "t1",
          toolCall: {
            toolCallId: "cmd-1",
            title: "pnpm test",
            kind: "execute",
            status: "in_progress",
            rawInput: { command: "pnpm test", cwd: "/repo" },
            rawOutput: { output: "running..." },
          },
        },
      },
      {
        ...base,
        seq: 3,
        timestamp: "2026-12-15T10:00:04.000Z",
        event: "session.turn.cancelled",
        payload: { turnId: "t1", status: "cancelled" },
      },
    ],
    draft: undefined,
    pending: undefined,
  });

  expect(rows[0]?.toolData?.changes?.[0]).toMatchObject({
    path: "src/a.ts",
    kind: "update",
    diff: "@@ -1 +1 @@\n-old\n+new\n",
  });
  expect(rows[1]).toMatchObject({
    toolCallId: "cmd-1",
    toolStatus: "aborted",
    toolData: { command: "pnpm test", cwd: "/repo", output: "running..." },
  });
  expect(rows[2]).toMatchObject({ eventKind: "turn_cancelled" });
});

test("latestUsage backfills Antigravity modelContextWindow from prior usage_update event when trailing prompt telemetry omits it", () => {
  const base = {
    type: "event" as const,
    epochId: "e",
    channel: "session:s-agy",
    timestamp: "2026-12-18T02:00:00.000Z",
  };
  const usage = latestUsage({
    session: {
      sessionId: "s-agy",
      harnessId: "antigravity",
    } as never,
    historyTruncated: false,
    events: [
      {
        ...base,
        seq: 1,
        event: "session.telemetry.updated",
        payload: {
          sessionId: "s-agy",
          turnId: "t1",
          updatedAt: "2026-12-18T02:00:00.000Z",
          tokenUsage: {
            totalTokens: 26066,
            contextTokens: 26066,
            inputTokens: 25800,
            outputTokens: 266,
            modelContextWindow: 1048576,
          },
        },
      },
      {
        ...base,
        seq: 2,
        event: "session.telemetry.updated",
        payload: {
          sessionId: "s-agy",
          turnId: "t1",
          updatedAt: "2026-12-18T02:00:01.000Z",
          tokenUsage: {
            totalTokens: 26066,
            inputTokens: 25800,
            outputTokens: 266,
          },
        },
      },
    ],
  });

  expect(usage).toMatchObject({
    totalTokens: 26066,
    contextTokens: 25800,
    modelContextWindow: 1048576,
  });
});

test("transcript hides pending or cancelled queued turns and applies edited prompt once started", () => {
  const base = {
    type: "event" as const,
    epochId: "e",
    channel: "session:s",
  };
  const rows = transcript({
    events: [
      {
        ...base,
        seq: 1,
        timestamp: "2026-12-18T10:00:00.000Z",
        event: "session.user_message",
        payload: { sessionId: "s", turnId: "t1", text: "第一轮" },
      },
      {
        ...base,
        seq: 2,
        timestamp: "2026-12-18T10:00:00.100Z",
        event: "session.turn.started",
        payload: { sessionId: "s", turnId: "t1", startedAt: "2026-12-18T10:00:00.100Z" },
      },
      // Queued turn t2: cancelled before starting -> must NOT appear in transcript
      {
        ...base,
        seq: 3,
        timestamp: "2026-12-18T10:00:01.000Z",
        event: "session.user_message",
        payload: { sessionId: "s", turnId: "t2", text: "被撤回的排队消息" },
      },
      {
        ...base,
        seq: 4,
        timestamp: "2026-12-18T10:00:01.050Z",
        event: "session.turn.queued",
        payload: { sessionId: "s", turn: { turnId: "t2", prompt: "被撤回的排队消息" } },
      },
      {
        ...base,
        seq: 5,
        timestamp: "2026-12-18T10:00:02.000Z",
        event: "session.turn.cancelled",
        payload: { sessionId: "s", turnId: "t2", status: "cancelled" },
      },
      // Queued turn t3: edited then started -> must appear with edited text
      {
        ...base,
        seq: 6,
        timestamp: "2026-12-18T10:00:03.000Z",
        event: "session.user_message",
        payload: { sessionId: "s", turnId: "t3", text: "编辑前" },
      },
      {
        ...base,
        seq: 7,
        timestamp: "2026-12-18T10:00:03.050Z",
        event: "session.turn.queued",
        payload: { sessionId: "s", turn: { turnId: "t3", prompt: "编辑前" } },
      },
      {
        ...base,
        seq: 8,
        timestamp: "2026-12-18T10:00:04.000Z",
        event: "session.turn.updated",
        payload: { sessionId: "s", turn: { turnId: "t3", prompt: "编辑后的内容" } },
      },
      {
        ...base,
        seq: 9,
        timestamp: "2026-12-18T10:00:05.000Z",
        event: "session.turn.started",
        payload: { sessionId: "s", turnId: "t3", startedAt: "2026-12-18T10:00:05.000Z" },
      },
      // Queued turn t4: still queued -> must NOT appear yet
      {
        ...base,
        seq: 10,
        timestamp: "2026-12-18T10:00:06.000Z",
        event: "session.user_message",
        payload: { sessionId: "s", turnId: "t4", text: "仍在队列中" },
      },
      {
        ...base,
        seq: 11,
        timestamp: "2026-12-18T10:00:06.050Z",
        event: "session.turn.queued",
        payload: { sessionId: "s", turn: { turnId: "t4", prompt: "仍在队列中" } },
      },
    ],
    draft: undefined,
    pending: undefined,
  });

  expect(rows.map((r) => ({ kind: r.kind, text: r.text }))).toEqual([
    { kind: "user", text: "第一轮" },
    { kind: "user", text: "编辑后的内容" },
  ]);
});

test("restored uploads without dimensions keep the original image identity", () => {
  const rows = transcript({
    draft: undefined,
    pending: undefined,
    events: [
      {
        type: "event",
        epochId: "e",
        channel: "session:s",
        timestamp: "2026-12-15T00:00:00.000Z",
        seq: 1,
        event: "session.user_message",
        payload: {
          text: "",
          attachments: [{ filename: "photo.heic", attachmentId: "f", kind: "image", sha256: "v" }],
        },
      },
    ],
  });
  expect(rows[0]?.attachments).toMatchObject([{ id: "f", imageVersion: "v", thumbnail: false }]);
});

test("session plan revisions remain separate expandable records after clearing", () => {
  const timestamp = "2026-12-22T12:00:00.000Z";
  const rows = transcript({
    events: [[{ step: "核对", status: "completed" }], []].map((steps, index) => ({
      type: "event",
      epochId: "epoch",
      channel: "session:s",
      seq: index + 1,
      timestamp,
      event: "session.plan.updated",
      payload: { sessionId: "s", turnId: "t", itemId: "legacy", steps, updatedAt: timestamp },
    })),
    draft: undefined,
    pending: undefined,
  });
  expect(rows).toMatchObject([
    { toolKind: "plan", title: "更新任务进度 · 1/1", text: "已完成 · 核对" },
    { toolKind: "plan", title: "清空任务进度", text: "任务清单已清空" },
  ]);
});

test("LocalDesktop exposes session.harnessLoaded, localized failed.errorMessage without duplicate error toast, and supports editFailed on existing sessions", async () => {
  const client = new LocalClient({ storage: { load: () => undefined, save: () => {} } });
  const desktop = new LocalDesktop(client, { pick: async () => undefined }, vi.fn());
  const baseSnap = client.snapshot();
  const baseSession = {
    sessionId: "s-1",
    machineId: "m-1",
    projectId: "p-1",
    harnessId: "claude" as const,
    title: "测试会话",
    cwd: "/repo",
    status: "idle" as const,
    runtimeMode: "approval-required" as const,
    interactionMode: "default" as const,
    origin: "user" as const,
    capabilities: {
      resumeSession: true,
      loadSession: true,
      listSessions: true,
      cancelTurn: true,
      steerTurn: true,
      requestPermission: true,
      thinkingStream: true,
      planStream: false,
      diffStream: false,
      imageInput: false,
      embeddedContext: false,
      rewindCheckpoint: false,
    },
    sessionSeq: 1,
    queuedTurnCount: 0,
    pendingRuntimeRequestCount: 0,
    harnessLoaded: false,
    createdAt: "2026-12-23T08:00:00.000Z",
    updatedAt: "2026-12-23T08:00:00.000Z",
    lastActivityAt: "2026-12-23T08:00:00.000Z",
  };
  const failedOp = {
    clientActionId: "fail-1",
    sessionId: "s-1",
    createdAt: "2026-12-23T08:01:00.000Z",
    errorCode: "forbidden",
    input: { prompt: "继续检查", harnessId: "claude" as const },
  };
  let currentFailed: typeof failedOp | undefined;
  vi.spyOn(client, "snapshot").mockImplementation(() => ({
    ...baseSnap,
    connected: true,
    detail: "ready",
    projects: [
      {
        projectId: "p-1",
        machineId: "m-1",
        name: "Repo",
        rootPath: "/repo",
        createdAt: "2026-12-23T08:00:00.000Z",
        updatedAt: "2026-12-23T08:00:00.000Z",
      },
    ],
    project: {
      projectId: "p-1",
      machineId: "m-1",
      name: "Repo",
      rootPath: "/repo",
      createdAt: "2026-12-23T08:00:00.000Z",
      updatedAt: "2026-12-23T08:00:00.000Z",
    },
    session: baseSession,
    composerTarget: { projectId: "p-1", sessionId: "s-1" },
    failed: currentFailed,
  }));
  expect(desktop.view().session?.harnessLoaded).toBe(false);

  vi.spyOn(client, "promptSession").mockImplementation(async () => {
    currentFailed = failedOp;
    throw Object.assign(Error("forbidden"), { code: "forbidden" });
  });
  const editSpy = vi.spyOn(client, "editFailed").mockImplementation(() => {
    currentFailed = undefined;
  });

  const failedView = await desktop.run({
    kind: "prompt",
    sessionId: "s-1",
    prompt: "继续检查",
  });
  expect(failedView.error).toBeUndefined();
  expect(failedView.failed?.errorMessage).toBe("权限不足，无法发送此消息");

  const editedView = await desktop.run({
    kind: "editFailed",
    projectId: "p-1",
    sessionId: "s-1",
    failedId: "fail-1",
  });
  expect(editSpy).toHaveBeenCalledWith("fail-1");
  expect(editedView.error).toBeUndefined();

  // retryTurn forwards attachmentIds directly with standalone: true even when composer draft has no staged attachments
  const promptSpy = vi.spyOn(client, "promptSession").mockResolvedValueOnce(baseSession);
  const retriedView = await desktop.run({
    kind: "retryTurn",
    sessionId: "s-1",
    prompt: "重试带附件消息",
    attachmentIds: ["hub-att-1"],
  });
  expect(promptSpy).toHaveBeenCalledWith(
    expect.objectContaining({
      sessionId: "s-1",
      prompt: "重试带附件消息",
      standalone: true,
      attachmentIds: ["hub-att-1"],
    }),
  );
  expect(retriedView.error).toBeUndefined();

  // Text-only retryTurn also sets standalone: true so composer draft attachments/quotes/text stay untouched
  promptSpy.mockResolvedValueOnce(baseSession);
  const textRetriedView = await desktop.run({
    kind: "retryTurn",
    sessionId: "s-1",
    prompt: "纯文本重试",
  });
  expect(promptSpy).toHaveBeenLastCalledWith(
    expect.objectContaining({
      sessionId: "s-1",
      prompt: "纯文本重试",
      standalone: true,
    }),
  );
  expect(textRetriedView.error).toBeUndefined();
  desktop.close();
});

test("resolved questions preserve the prompt and readable labels for history", () => {
  const timestamp = "2026-12-23T00:00:00.000Z";
  const rows = transcript({
    draft: undefined,
    pending: undefined,
    events: [
      {
        type: "event",
        epochId: "e",
        channel: "session:s",
        timestamp,
        seq: 1,
        event: "session.runtime_request.resolved",
        payload: {
          sessionId: "s",
          turnId: "t",
          request: {
            sessionId: "s",
            turnId: "t",
            requestId: "r",
            kind: "elicitation",
            status: "resolved",
            title: "补充提问",
            options: [],
            createdAt: timestamp,
            decision: "accept",
            requestedSchema: {
              questions: [
                {
                  id: "tools",
                  question: "工具",
                  multiSelect: true,
                  options: [{ label: "甲", value: "a" }],
                },
                { id: "why", question: "原因" },
              ],
            },
            responsePayload: { tools: ["a", "其他"], why: "便于使用" },
          },
        },
      },
    ],
  });
  expect(rows).toMatchObject([
    { requestResolution: { detail: "工具\n甲、其他\n\n原因\n便于使用" } },
  ]);
});

test("LocalDesktop projects Grok Build capabilities/authSource, converges draft runtimeMode, blocks low ceiling, and locks mid-session runtimeMode", async () => {
  const createdAt = "2026-12-24T00:00:00.000Z";
  const project = {
    machineId: "m",
    projectId: "p",
    rootPath: "/repo",
    name: "repo",
    createdAt,
    updatedAt: createdAt,
  };
  let machineMaxRuntimeMode: "approval-required" | "auto" | "full-access" = "full-access";
  const createPayloads: unknown[] = [];
  const strategyPayloads: unknown[] = [];
  const cursorCaps = {
    ...caps,
    requestPermission: false,
    steerTurn: true,
    supportedRuntimeModes: ["auto", "full-access"] as ("auto" | "full-access")[],
    canSwitchRuntimeMode: false,
    requiresCliPath: false,
  };
  const activeSession = {
    sessionId: "s-cursor",
    machineId: "m",
    projectId: "p",
    harnessId: "cursor" as const,
    title: "Grok Session",
    cwd: "/repo",
    status: "idle" as const,
    origin: "user" as const,
    runtimeMode: "auto" as const,
    interactionMode: "default" as const,
    model: "grok-fast",
    thinkingLevel: "medium",
    sessionSeq: 1,
    queuedTurnCount: 0,
    harnessLoaded: true,
    capabilities: cursorCaps,
    createdAt,
    updatedAt: createdAt,
    lastActivityAt: createdAt,
    pendingRuntimeRequestCount: 0,
  };

  const client = new LocalClient({ storage: { load: () => undefined, save: () => {} } });
  const connection: LocalConnection = {
    machineId: "m",
    epochId: "e",
    connected: true,
    close() {},
    onClose: () => () => {},
    subscribe: async (_id, _seq, receive) => {
      receive({
        epochId: "e",
        sessionSeq: 1,
        session: activeSession,
        queuedTurns: [],
        pendingRuntimeRequests: [],
        recentEvents: [],
        generatedAt: createdAt,
      });
      return () => {};
    },
    request: async (method, params) => {
      if (method === "project.list") {
        return { projects: [project], epochId: "e", machineSeq: 1 };
      }
      if (method === "machine.config.get") {
        return {
          epochId: "e",
          machineSeq: 1,
          config: {
            machineId: "m",
            name: "Mac",
            localCeiling: "auto-dispatch",
            maxRuntimeMode: machineMaxRuntimeMode,
            mindMaxRuntimeMode: machineMaxRuntimeMode,
            allowRemoteTerminal: false,
            harnesses: [],
          },
        };
      }
      if (method === "harness.catalog.get" || method === "harness.catalog.refresh") {
        return {
          epochId: "e",
          machineSeq: 1,
          catalog: {
            updatedAt: createdAt,
            harnesses: [
              {
                harnessId: "cursor",
                displayName: "Grok Build",
                enabled: true,
                status: "ready",
                authSource: "oauth",
                capabilities: cursorCaps,
                models: [
                  {
                    id: "grok-fast",
                    name: "Grok Fast",
                    supportedThinkingLevels: [
                      { value: "low", label: "低" },
                      { value: "medium", label: "中" },
                      { value: "high", label: "高" },
                    ],
                  },
                ],
              },
            ],
          },
        };
      }
      if (method === "session.list") {
        return { sessions: [activeSession], epochId: "e", machineSeq: 1 };
      }
      if (method === "session.create") {
        createPayloads.push(params);
        return {
          epochId: "e",
          machineSeq: 2,
          sessionSeq: 1,
          session: activeSession,
          turn: {
            turnId: "t-1",
            sessionId: activeSession.sessionId,
            prompt: "hi",
            status: "running",
            runtimeMode: "auto",
            interactionMode: "default",
            createdAt,
            updatedAt: createdAt,
          },
        };
      }
      if (method === "session.strategy.update") {
        strategyPayloads.push(params);
        return {
          epochId: "e",
          machineSeq: 3,
          sessionSeq: 2,
          session: { ...activeSession, sessionSeq: 2, thinkingLevel: "high" },
        };
      }
      throw Error(`unexpected:${method}`);
    },
  };

  const desktop = new LocalDesktop(
    client,
    { connect: async () => connection, enable: () => "blocked", pick: async () => undefined },
    () => {},
  );
  const view = await desktop.run({ kind: "connect" });
  expect(view.harnesses[0]).toMatchObject({
    id: "cursor",
    name: "Grok Build",
    authSource: "oauth",
    capabilities: {
      supportedRuntimeModes: ["auto", "full-access"],
      canSwitchRuntimeMode: false,
      requiresCliPath: false,
    },
  });

  // Draft with approval-required must converge to auto when ceiling permits auto
  await desktop.run({ kind: "select", projectId: "p" });
  await desktop.run({ kind: "newSession", projectId: "p" });
  await desktop.run({
    kind: "draft",
    projectId: "p",
    prompt: "hello",
    harnessId: "cursor",
    model: "grok-fast",
    runtimeMode: "approval-required",
  });
  await desktop.run({
    kind: "send",
    projectId: "p",
    harnessId: "cursor",
    model: "grok-fast",
    prompt: "hello",
  });
  expect(createPayloads[0]).toMatchObject({ harnessId: "cursor", runtimeMode: "auto" });
  await vi.waitFor(() => expect(desktop.view().detail).toBe("ready"));

  // Mid-session runtimeMode change on cursor must be rejected, while thinkingLevel change succeeds
  const lockedRes = await desktop.run({
    kind: "strategy",
    projectId: "p",
    sessionId: "s-cursor",
    runtimeMode: "full-access",
  });
  expect(lockedRes.error).toContain("Grok Build 暂不支持中途切换执行权限");
  expect(strategyPayloads).toHaveLength(0);

  const thinkingRes = await desktop.run({
    kind: "strategy",
    projectId: "p",
    sessionId: "s-cursor",
    thinkingLevel: "high",
  });
  expect(thinkingRes.error).toBeUndefined();
  expect(strategyPayloads).toHaveLength(1);

  // When effective ceiling is below auto, starting a cursor session must fail with clear Chinese notice
  machineMaxRuntimeMode = "approval-required";
  await client.requestMachineConfig();
  await desktop.run({ kind: "newSession", projectId: "p" });
  await desktop.run({
    kind: "draft",
    projectId: "p",
    prompt: "blocked",
    harnessId: "cursor",
    model: "grok-fast",
  });
  const blockedRes = await desktop.run({
    kind: "send",
    projectId: "p",
    harnessId: "cursor",
    model: "grok-fast",
    prompt: "blocked",
  });
  expect(blockedRes.error).toContain("当前设备或项目的权限上限低于自动执行，无法使用 Grok Build");
  desktop.close();
});

test("rejects stale draft writes targeting a session with an in-flight prompt", async () => {
  const createdAt = "2026-12-28T00:00:00.000Z";
  const promptGate = Promise.withResolvers<void>();
  const activeSession = {
    sessionId: "s-1",
    machineId: "m",
    projectId: "p",
    harnessId: "codex" as const,
    cwd: "/project",
    title: "测试会话",
    status: "idle" as const,
    origin: "user" as const,
    harnessLoaded: true,
    sessionSeq: 1,
    queuedTurnCount: 0,
    pendingRuntimeRequestCount: 0,
    model: "gpt-5",
    runtimeMode: "approval-required" as const,
    interactionMode: "default" as const,
    createdAt,
    updatedAt: createdAt,
    lastActivityAt: createdAt,
    capabilities: { ...caps, steerTurn: true },
  };
  const connection: LocalConnection = {
    connected: true,
    machineId: "m",
    epochId: "e",
    onClose: () => () => {},
    close() {},
    subscribe: async (_id, _seq, receive) => {
      receive({
        epochId: "e",
        sessionSeq: 1,
        session: activeSession,
        queuedTurns: [],
        pendingRuntimeRequests: [],
        recentEvents: [],
        generatedAt: createdAt,
      });
      return () => {};
    },
    request: async (method) => {
      if (method === "project.list")
        return {
          epochId: "e",
          machineSeq: 1,
          projects: [
            {
              projectId: "p",
              machineId: "m",
              rootPath: "/project",
              name: "Koto",
              createdAt,
              updatedAt: createdAt,
            },
          ],
        };
      if (method === "machine.config.get")
        return {
          epochId: "e",
          machineSeq: 1,
          config: {
            machineId: "m",
            name: "Mac",
            localCeiling: "auto-dispatch",
            maxRuntimeMode: "full-access",
            mindMaxRuntimeMode: "full-access",
            allowRemoteTerminal: false,
            harnesses: [],
          },
        };
      if (method === "session.list")
        return { epochId: "e", machineSeq: 1, sessions: [activeSession] };
      if (method === "session.snapshot")
        return {
          epochId: "e",
          sessionSeq: 1,
          session: activeSession,
          recentEvents: [],
          queuedTurns: [],
          pendingRuntimeRequests: [],
          generatedAt: createdAt,
        };
      if (method === "harness.catalog.get" || method === "harness.catalog.refresh")
        return {
          epochId: "e",
          machineSeq: 1,
          catalog: {
            updatedAt: createdAt,
            harnesses: [
              {
                harnessId: "codex",
                displayName: "Codex",
                enabled: true,
                status: "ready",
                capabilities: { ...caps, steerTurn: true },
                models: [{ id: "gpt-5", name: "GPT-5", supportedThinkingLevels: [] }],
              },
            ],
          },
        };
      if (method === "session.prompt") {
        await promptGate.promise;
        return {
          epochId: "e",
          sessionSeq: 2,
          queued: false,
          sessionId: "s-1",
          turn: {
            turnId: "t-1",
            sessionId: "s-1",
            prompt: "纯文本消息",
            status: "running",
            runtimeMode: "approval-required",
            interactionMode: "default",
            createdAt,
            updatedAt: createdAt,
          },
        };
      }
      if (method === "project.branches.list")
        return { projectId: "p", isGitRepository: false, branches: [] };
      if (method === "worktree.list") return { epochId: "e", machineSeq: 1, worktrees: [] };
      throw Error(`unexpected:${method}`);
    },
  };
  const client = new LocalClient({ storage: { load: () => undefined, save: () => {} } });
  const desktop = new LocalDesktop(
    client,
    { connect: async () => connection, enable: () => "blocked", pick: async () => undefined },
    () => {},
  );
  await desktop.run({ kind: "connect" });
  await client.requestSessions();
  await client.selectSession("s-1");
  await vi.waitFor(() => expect(desktop.view().detail).toBe("ready"));

  await desktop.run({ kind: "draft", projectId: "p", sessionId: "s-1", prompt: "纯文本消息" });
  expect(desktop.view().composer?.prompt).toBe("纯文本消息");

  const prompting = desktop.run({ kind: "prompt", sessionId: "s-1", prompt: "纯文本消息" });
  await vi.waitFor(() => expect(desktop.view().pending).toBe(true));

  const staleDraft = await desktop.run({
    kind: "draft",
    projectId: "p",
    sessionId: "s-1",
    prompt: "纯文本消息",
  });
  expect(staleDraft.error).toContain("操作进行中");
  expect(desktop.view().composer).toBeUndefined();

  promptGate.resolve();
  const done = await prompting;
  expect(done.error).toBeUndefined();
  expect(done.composer).toBeUndefined();
  client.disconnect();
  const queued = await desktop.run({ kind: "prompt", sessionId: "s-1", prompt: "等恢复后发送" });
  expect(queued.unsentId).toBeTruthy();
  expect(queued.rows.at(-1)?.text).toContain("等恢复后发送");
  const cancelled = await desktop.run({
    kind: "returnToDraft",
    projectId: "p",
    pendingId: queued.unsentId ?? "",
  });
  expect(cancelled.composer?.prompt).toBe("等恢复后发送");
  desktop.close();
});

test("pre-wire local send failure renders explicit Chinese failure copy instead of unknown pending banner", async () => {
  const createdAt = "2026-12-15T00:00:00.000Z";
  const project = {
    machineId: "m",
    projectId: "p",
    rootPath: "/repo",
    name: "repo",
    createdAt,
    updatedAt: createdAt,
  };
  const session = {
    sessionId: "s-1",
    projectId: "p",
    machineId: "m",
    harnessId: "codex" as const,
    title: "Session",
    cwd: "/repo",
    status: "idle" as const,
    runtimeMode: "approval-required" as const,
    interactionMode: "default" as const,
    origin: "user" as const,
    capabilities: caps,
    sessionSeq: 1,
    queuedTurnCount: 0,
    pendingRuntimeRequestCount: 0,
    harnessLoaded: false,
    createdAt,
    updatedAt: createdAt,
    lastActivityAt: createdAt,
  };
  let currentFailed:
    | {
        clientActionId: string;
        sessionId: string;
        createdAt: string;
        errorCode: string;
        input: { prompt: string; harnessId: "codex" };
      }
    | undefined;
  const client = new LocalClient({ storage: { load: () => undefined, save: () => {} } });
  const baseSnap = client.snapshot();
  vi.spyOn(client, "snapshot").mockImplementation(() => ({
    ...baseSnap,
    connected: true,
    detail: "ready",
    projects: [project],
    project,
    session,
    composerTarget: { projectId: "p", sessionId: "s-1" },
    failed: currentFailed,
  }));
  const desktop = new LocalDesktop(
    client,
    { enable: () => "blocked", pick: async () => undefined },
    () => {},
  );
  currentFailed = {
    clientActionId: "fail-proto",
    sessionId: "s-1",
    createdAt,
    errorCode: "protocol_error",
    input: { prompt: "超大消息", harnessId: "codex" },
  };
  expect(desktop.view().pending).toBe(false);
  expect(desktop.view().failed?.errorMessage).toContain("消息内容超出限制");
  expect(desktop.view().failed?.errorMessage).not.toMatch(/[A-Za-z]/);

  currentFailed = {
    clientActionId: "fail-offline",
    sessionId: "s-1",
    createdAt,
    errorCode: "machine_disconnected",
    input: { prompt: "断线消息", harnessId: "codex" },
  };
  expect(desktop.view().pending).toBe(false);
  expect(desktop.view().failed?.errorMessage).toContain("连接已断开");
  expect(desktop.view().failed?.errorMessage).not.toMatch(/[A-Za-z]/);
  desktop.close();
});

test("transcript renders immediately confirmed prompt with real createdAt before durable event arrives and deduplicates once delivered", () => {
  const createdAt = "2026-12-31T10:05:00.000Z";
  const confirmed = {
    clientActionId: "act-fast",
    sessionId: "s",
    createdAt,
    input: { prompt: "秒回上屏", harnessId: "codex" as const },
    steered: true,
  };
  const beforeDelivery = transcript({
    events: [],
    draft: undefined,
    pending: undefined,
    confirmedPrompts: [confirmed],
  });
  expect(beforeDelivery).toEqual([
    expect.objectContaining({
      id: "confirmed:act-fast",
      kind: "user",
      text: "秒回上屏",
      timestamp: Date.parse(createdAt),
      steered: true,
    }),
  ]);
  const afterDelivery = transcript({
    events: [
      {
        type: "event",
        epochId: "epoch",
        channel: "session:s",
        seq: 2,
        event: "session.user_message",
        timestamp: createdAt,
        clientActionId: "act-fast",
        payload: {
          sessionId: "s",
          turnId: "t-2",
          text: "秒回上屏",
          clientActionId: "act-fast",
          steered: true,
        },
      },
    ],
    draft: undefined,
    pending: undefined,
    confirmedPrompts: [confirmed],
  });
  expect(afterDelivery).toHaveLength(1);
  expect(afterDelivery[0]?.id).toBe("2");
});

test("transcript populates pending user bubble timestamp from pending.createdAt and keeps other clients' live events visible", () => {
  const pendingCreatedAt = "2026-12-31T09:50:00.000Z";
  const iosTimestamp = "2026-12-31T10:00:05.000Z";
  const rows = transcript({
    events: [
      {
        type: "event",
        epochId: "epoch",
        channel: "session:s",
        seq: 3,
        event: "session.user_message",
        timestamp: iosTimestamp,
        clientActionId: "ios-act-1",
        payload: {
          sessionId: "s",
          turnId: "t-ios",
          text: "来自 iOS 的进展",
          clientActionId: "ios-act-1",
        },
      },
    ],
    draft: undefined,
    pending: {
      clientActionId: "pending-1",
      sessionId: "s",
      createdAt: pendingCreatedAt,
      input: { prompt: "待确认消息", harnessId: "codex" },
    },
  });
  expect(rows).toMatchObject([
    { id: "3", kind: "user", text: "来自 iOS 的进展", timestamp: Date.parse(iosTimestamp) },
    { id: "pending", kind: "user", text: "待确认消息", timestamp: Date.parse(pendingCreatedAt) },
  ]);

  // Invalid createdAt falls back cleanly to omitted timestamp
  const fallbackRows = transcript({
    events: [],
    draft: undefined,
    pending: {
      clientActionId: "pending-2",
      sessionId: "s",
      createdAt: "not-a-date",
      input: { prompt: "无有效时间", harnessId: "codex" },
    },
  });
  expect(fallbackRows[0]?.id).toBe("pending");
  expect(fallbackRows[0]?.timestamp).toBeUndefined();
});

test("only completed html_render events with a matching snapshot ID project a page once", () => {
  const base = {
    type: "event",
    epochId: "epoch",
    channel: "session:s",
    timestamp: "2026-12-15T00:00:00.000Z",
    event: "session.tool_call",
  } as const;
  const rawOutput = { snapshotId: "a".repeat(64), title: "图表", height: 500 };
  const toolCall = {
    kind: "html_render",
    toolCallId: "html:" + rawOutput.snapshotId,
    status: "completed",
    title: rawOutput.title,
    rawOutput,
  };
  const events = [
    toolCall,
    toolCall,
    { ...toolCall, toolCallId: "other" },
    { ...toolCall, status: "failed", toolCallId: "html:" + "b".repeat(64) },
  ].map((toolCall, index) => ({ ...base, seq: index + 1, payload: { turnId: "t", toolCall } }));
  const rows = transcript({ events, draft: undefined, pending: undefined });
  expect(rows.flatMap((row) => row.htmlSnapshot ?? [])).toEqual([rawOutput]);
});
