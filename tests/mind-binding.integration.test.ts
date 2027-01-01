import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { runHubBackup, runHubRestore } from "../apps/hub/src/backup-restore.ts";
import { HubDaemon } from "../apps/hub/src/daemon.ts";
import {
  connectHub,
  enrollHub,
  MindClient,
  watchMindBinding,
} from "../packages/client-core/src/index.ts";
import {
  attachmentUploadResponseSchema,
  mindBindingPairResultSchema,
  mindSessionGetResultSchema,
  mindSessionSendResultSchema,
} from "../packages/protocol/src/index.ts";

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const stop of cleanup.splice(0).reverse()) await stop();
});
async function setup() {
  const dataDir = mkdtempSync(join(tmpdir(), "mind-"));
  cleanup.push(() => rmSync(dataDir, { recursive: true, force: true }));
  let hub = new HubDaemon({ dataDir, host: "127.0.0.1", port: 0 });
  const { httpUrl } = await hub.start();
  cleanup.push(() => hub.shutdown({ drainTimeoutMs: 1000 }));
  async function open() {
    const options = { allowInsecureLoopback: true };
    const auth = await enrollHub(
      hub.issueLocalEnrollCode({ role: "client" }).enrollUri,
      "test",
      options,
    );
    const c = await connectHub(auth, options);
    cleanup.push(() => c.close());
    if (!c.services) throw Error("services absent");
    return c.services;
  }
  async function connect(frame: object) {
    const ws = new WebSocket(`${httpUrl.replace(/^http/, "ws")}/mind`);
    cleanup.push(() => ws.close());
    const closed = new Promise<number>((resolve) => {
      ws.onclose = (e) => resolve(e.code);
    });
    const queue: Record<string, string>[] = [];
    const waiting: ((value: Record<string, string>) => void)[] = [];
    ws.onmessage = (e) => {
      const message = JSON.parse(e.data);
      const resolve = waiting.shift();
      if (resolve) resolve(message);
      else queue.push(message);
    };
    const next = () =>
      new Promise<Record<string, string>>((resolve) => {
        const msg = queue.shift();
        if (msg) resolve(msg);
        else waiting.push(resolve);
      });
    const response = next();
    ws.onopen = () => ws.send(JSON.stringify(frame));
    return {
      ws,
      next,
      closed,
      reply: await Promise.race([
        response,
        closed.then((code) => ({ code: String(code) }) as Record<string, string>),
      ]),
    };
  }
  async function restart(mode: string) {
    const restore = mode === "restore";
    const target = restore ? mkdtempSync(join(tmpdir(), "mind-restore-")) : dataDir;
    const archivePath = join(target, "backup.tar.zst");
    if (restore) {
      cleanup.push(() => rmSync(target, { recursive: true, force: true }));
      runHubBackup({ dataDir, outputPath: archivePath, includeAttachments: true });
    }
    await hub.shutdown({ drainTimeoutMs: 1000 });
    const restoredDir = restore ? join(target, "hub") : dataDir;
    if (restore) runHubRestore({ archivePath, dataDir: restoredDir });
    hub = new HubDaemon({ dataDir: restoredDir, host: "127.0.0.1", port: 0 });
    await hub.start();
    return open();
  }
  return { open, connect, hub, restart };
}

// 1×1 red JPEG
const avatar =
  "data:image/jpeg;base64,/9j/2wBDAAYGBgYHBgcICAcKCwoLCg8ODAwODxYQERAREBYiFRkVFRkVIh4kHhweJB42KiYmKjY+NDI0PkxERExfWl98fKf/2wBDAQYGBgYHBgcICAcKCwoLCg8ODAwODxYQERAREBYiFRkVFRkVIh4kHhweJB42KiYmKjY+NDI0PkxERExfWl98fKf/wgARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAVAQEBAAAAAAAAAAAAAAAAAAAGCP/aAAwDAQACEAMQAAAAnQDVT//EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAT8Af//EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQIBAT8Af//EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQMBAT8Af//Z";

it("shares an avatar across clients and resumes, isolating replacement bindings", async () => {
  const { open, connect } = await setup();
  const c = await open();
  async function pair() {
    const { code } = mindBindingPairResultSchema.parse(await c.request("mind.binding.pair", {}));
    return connect({ type: "pair", adapter: "echo", capabilities: [], code });
  }
  const pa = await pair();
  const { bindingId, token } = pa.reply;
  const update = () => c.request("mind.binding.update", { bindingId, avatar });
  expect(await update()).toMatchObject({ avatar });
  const changed = vi.fn();
  cleanup.push(watchMindBinding(await open(), changed));
  await vi.waitFor(() => expect(changed).toHaveBeenCalledWith(expect.objectContaining({ avatar })));
  pa.ws.close();
  await pa.closed;
  await connect({ type: "resume", token, capabilities: [] });
  expect(await c.request("mind.binding.update", { displayName: "小夏" })).toMatchObject({ avatar });
  for (const invalid of [
    avatar.replace("jpeg", "png"),
    `${avatar}=`,
    `${avatar}${"A".repeat(90000)}`,
    "data:image/jpeg;base64,/9j/2v/Z",
  ]) {
    await expect(
      c.request("mind.binding.update", { bindingId, avatar: invalid }),
    ).rejects.toMatchObject({ code: "invalid_request" });
  }
  expect(await c.request("mind.binding.get", {})).toMatchObject({ avatar });
  expect(await c.request("mind.binding.update", { bindingId, avatar: null })).not.toHaveProperty(
    "avatar",
  );
  const appearance = {
    mode: "create",
    shell: "cream",
    design: { shape: "cloud", material: "plush", expression: "natural", color: "#92b9ef" },
  };
  const updated = await c.request("mind.binding.update", { bindingId, avatar, appearance });
  expect(updated).toHaveProperty("avatarRevision");
  expect(updated).not.toHaveProperty("appearance");
  expect(await (await open()).request("mind.avatar.get", { bindingId })).toMatchObject({
    appearance,
  });
  await pair();
  await expect(c.request("mind.avatar.get", { bindingId })).rejects.toMatchObject({
    code: "invalid_request",
  });
  await expect(update()).rejects.toMatchObject({ code: "invalid_request" });
  expect(await c.request("mind.binding.get", {})).not.toHaveProperty("avatar");
});

it("pairs one basic assistant with a single-use code and rejects device credentials", async () => {
  const { open, connect, hub } = await setup();
  const c = await open();
  expect(await c.request("mind.binding.get", {})).toMatchObject({ status: "unpaired" });
  const { code } = mindBindingPairResultSchema.parse(await c.request("mind.binding.pair", {}));
  const pair = { type: "pair", adapter: "echo", capabilities: [], code };
  const pa = await connect(pair);
  expect(pa.reply).toMatchObject({ type: "ready", token: expect.any(String) });
  expect((await connect(pair)).reply).toEqual({ code: "4401" });
  for (const role of ["client", "machine"] as const) {
    const device = hub.issueLocalEnrollCode({ role });
    expect((await connect({ ...pair, code: device.code })).reply).toEqual({ code: "4401" });
  }
  expect(await c.request("mind.binding.get", {})).toMatchObject({
    status: "online",
    adapter: "echo",
    bindingId: pa.reply.bindingId,
  });
});

it("shares one conversation across clients, with read-only history while offline", async () => {
  const { open, connect } = await setup();
  const c = await open(),
    second = await open();
  const { code } = mindBindingPairResultSchema.parse(await c.request("mind.binding.pair", {}));
  const pa = await connect({ type: "pair", adapter: "echo", capabilities: [], code });
  const sessionId = String(pa.reply.sessionId);
  expect(await second.request("mind.session.list", {})).toMatchObject({
    sessions: [{ sessionId }],
  });
  const prompt = pa.next();
  const action = randomUUID();
  const input = { sessionId, text: "第一条消息" };
  const sent = mindSessionSendResultSchema.parse(
    await c.request("mind.session.send", input, action),
  );
  expect(await prompt).toEqual({ type: "prompt", ...input, turnId: sent.turnId });
  expect(await c.request("mind.session.send", input, action)).toEqual(sent);
  const frame = {
    type: "result",
    sessionId,
    turnId: sent.turnId,
    eventId: "1",
    status: "complete",
    text: "收到",
  };
  pa.ws.send(JSON.stringify(frame));
  pa.ws.send(JSON.stringify(frame));
  pa.ws.close();
  await pa.closed;
  await vi.waitFor(async () =>
    expect(await second.request("mind.binding.get", {})).toMatchObject({ status: "offline" }),
  );
  expect(await second.request("mind.session.get", { sessionId })).toMatchObject({
    messages: [
      { role: "user", text: input.text },
      { role: "assistant", text: "收到" },
    ],
  });
  const history = mindSessionGetResultSchema.parse(
    await second.request("mind.session.get", { sessionId }),
  );
  const lastViewedReply = history.messages.at(-1)!.messageId;
  expect(lastViewedReply).toBeTruthy();
  await second.request("mind.binding.update", { bindingId: pa.reply.bindingId, lastViewedReply });
  expect(await c.request("mind.binding.get", {})).toMatchObject({ lastViewedReply });
  await expect(second.request("mind.session.send", input, randomUUID())).rejects.toThrow();
  const resumed = await connect({ type: "resume", token: pa.reply.token, capabilities: [] });
  expect(resumed.reply).toMatchObject({ sessionId, bindingId: pa.reply.bindingId });
});
it("changes identity only after valid pairing and revokes old credentials on disconnect", async () => {
  const { open, connect } = await setup();
  const c = await open();
  async function pair() {
    const { code } = mindBindingPairResultSchema.parse(await c.request("mind.binding.pair", {}));
    return connect({ type: "pair", adapter: "demo", capabilities: ["streaming"], code });
  }
  const prior = await pair();
  const current = await pair();
  expect(await prior.closed).toBe(4401);
  expect(current.reply.sessionId).not.toBe(prior.reply.sessionId);
  const resume = (token?: string) => connect({ type: "resume", token, capabilities: [] });
  expect((await resume(prior.reply.token)).reply).toEqual({ code: "4401" });
  expect(await c.request("mind.binding.update", { displayName: "小夏" })).toMatchObject({
    displayName: "小夏",
    capabilities: ["streaming"],
  });
  await expect(
    c.request("mind.binding.disconnect", { bindingId: prior.reply.bindingId }),
  ).rejects.toThrow();
  expect(
    await c.request("mind.binding.disconnect", { bindingId: current.reply.bindingId }),
  ).toMatchObject({ status: "unpaired" });
  expect(await current.closed).toBe(4401);
  expect((await resume(current.reply.token)).reply).toEqual({ code: "4401" });
});

it("only exposes live context to the active Koto turn and gates other verified channels", async () => {
  const { open, connect } = await setup();
  const c = await open();
  const { code } = mindBindingPairResultSchema.parse(await c.request("mind.binding.pair", {}));
  const pa = await connect({ type: "pair", adapter: "demo", capabilities: ["context"], code });
  const sessionId = String(pa.reply.sessionId);
  const prompt = pa.next();
  await c.request("mind.session.send", { sessionId, text: "看看设备" }, randomUUID());
  const { turnId } = await prompt;
  async function call(source: object, name = "koto_list_machines") {
    const response = pa.next();
    pa.ws.send(
      JSON.stringify({
        type: "tool",
        requestId: randomUUID(),
        source,
        name,
        arguments: { sourceMindSessionId: "fake" },
      }),
    );
    return Promise.race([response, pa.closed]);
  }
  expect(await call({ kind: "koto", sessionId, turnId })).toMatchObject({
    type: "toolResult",
    result: { isError: false },
  });
  expect(await call({ kind: "koto", sessionId, turnId: "fake" })).toMatchObject({
    result: { isError: true },
  });
  const source = { kind: "trusted", channel: "chat", senderId: "owner", turnId: "other" };
  expect(await call(source)).toMatchObject({ result: { isError: true } });
  await c.request("mind.binding.update", { bindingId: pa.reply.bindingId, trustedChannels: true });
  expect(await call(source)).toMatchObject({ result: { isError: false } });
  expect(await call(source, "situation")).toMatchObject({ result: { isError: true } });
});

it("recovers the original turn once, preserving partial text until explicit resolution", async () => {
  const { open, connect } = await setup(),
    c = await open();
  const { code } = mindBindingPairResultSchema.parse(await c.request("mind.binding.pair", {}));
  const capabilities = ["streaming", "interrupt"];
  const pa = await connect({ type: "pair", adapter: "demo", capabilities, code });
  const sessionId = String(pa.reply.sessionId);
  const send = () => c.request("mind.session.send", { sessionId, text: "hello" }, randomUUID());
  const { turnId } = mindSessionSendResultSchema.parse(await send());
  await pa.next();
  const delta = { type: "delta", sessionId, turnId, eventId: "1", text: "partial" };
  for (let i = 0; i < 2; i++) pa.ws.send(JSON.stringify(delta));
  pa.ws.close();
  await pa.closed;
  const read = () => c.request("mind.session.get", { sessionId });
  expect(await read()).toMatchObject({ activeMessages: [{ text: "partial" }] });
  const resumed = await connect({ type: "resume", token: pa.reply.token, capabilities });
  expect(await resumed.next()).toEqual({ type: "recover", sessionId, turnId });
  resumed.ws.send(
    JSON.stringify({ ...delta, eventId: "2", type: "result", text: "", status: "unknown" }),
  );
  await vi.waitFor(async () =>
    expect(await read()).toMatchObject({
      session: { status: "unknown_turn" },
      messages: [{}, { text: "partial" }],
    }),
  );
  await expect(send()).rejects.toThrow();
  await c.request(
    "mind.prompt.resolve_unknown",
    { sessionId, admissionId: turnId, executionGeneration: 1 },
    randomUUID(),
  );
  await send();
});

it("answers the original synchronous request and accepts an asynchronous one after completion", async () => {
  const { open, connect } = await setup(),
    c = await open();
  const { code } = mindBindingPairResultSchema.parse(await c.request("mind.binding.pair", {}));
  let pa = await connect({
    type: "pair",
    adapter: "demo",
    capabilities: ["questions", "interrupt"],
    code,
  });
  const sessionId = String(pa.reply.sessionId);
  const send = (requestId?: string) =>
    c.request(
      "mind.session.send",
      {
        sessionId,
        text: "hello",
        ...(requestId
          ? { questionResponse: { requestId, decision: "decline", responsePayload: {} } }
          : {}),
      },
      randomUUID(),
    );
  const { turnId } = mindSessionSendResultSchema.parse(await send());
  await pa.next();
  const ask = (mode: string) =>
    pa.ws.send(
      JSON.stringify({
        type: "question",
        sessionId,
        turnId,
        eventId: mode,
        requestId: mode,
        mode,
        group: { dismissible: true, questions: [{ id: "a", question: "继续吗？" }] },
      }),
    );
  const read = () => c.request("mind.session.get", { sessionId });
  ask("sync");
  await vi.waitFor(async () =>
    expect(await read()).toMatchObject({
      activeMessages: [{ questionRequest: { requestId: "sync" } }],
    }),
  );
  const answer = pa.next();
  await send("sync");
  expect(await answer).toMatchObject({
    type: "answer",
    turnId,
    questionResponse: { requestId: "sync" },
  });
  await expect(send("sync")).rejects.toThrow();
  pa.ws.close();
  await pa.closed;
  pa = await connect({
    type: "resume",
    token: pa.reply.token,
    capabilities: ["questions", "interrupt"],
  });
  expect(await pa.next()).toEqual({ type: "recover", sessionId, turnId });
  await c.request("mind.session.interrupt", { sessionId }, randomUUID());
  expect(await pa.next()).toEqual(await answer);
  expect(await pa.next()).toMatchObject({ type: "interrupt" });
  const completed: unknown[] = [];
  c.onEvent((frame) => {
    if (frame.event === "mind.turn.completed") completed.push(frame.payload);
  });
  ask("async");
  pa.ws.send(
    JSON.stringify({
      type: "result",
      sessionId,
      turnId,
      eventId: "end",
      status: "complete",
      text: "ok",
    }),
  );
  await vi.waitFor(async () => expect(await read()).toMatchObject({ session: { status: "idle" } }));
  await vi.waitFor(() =>
    expect(completed[0]).toMatchObject({
      timeline: [
        { questionRequest: { status: "resolved" } },
        { questionRequest: { requestId: "async", status: "pending" } },
        { text: "ok" },
      ],
    }),
  );
  const next = pa.next();
  await send("async");
  expect(await next).toMatchObject({
    type: "prompt",
    turnId: expect.not.stringMatching(String(turnId)),
    questionResponse: { requestId: "async" },
  });
  const dir = mkdtempSync(join(tmpdir(), "interrupt-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const mind = new MindClient(dir, c.hubId, c.deviceId);
  await mind.connect(c);
  const stop = pa.next();
  await mind.interrupt();
  expect(await stop).toMatchObject({ type: "interrupt" });
});

it.each(["restart", "restore"])(
  "keeps uploaded files and questions readable across %s and revocation",
  async (mode) => {
    const { open, connect, restart } = await setup(),
      c = await open();
    const { code } = mindBindingPairResultSchema.parse(await c.request("mind.binding.pair", {}));
    const pa = await connect({ type: "pair", adapter: "demo", capabilities: ["questions"], code });
    await c.request("mind.binding.update", { bindingId: pa.reply.bindingId, avatar });
    const { attachment } = attachmentUploadResponseSchema.parse(
      await c.uploadAttachment({
        filename: "file.txt",
        source: "upload",
        mimeType: "text/plain",
        bytes: Buffer.from("hello"),
      }),
    );
    const sessionId = String(pa.reply.sessionId);
    const prompt = pa.next();
    const { turnId } = mindSessionSendResultSchema.parse(
      await c.request(
        "mind.session.send",
        { sessionId, text: "read", attachmentIds: [attachment.attachmentId] },
        randomUUID(),
      ),
    );
    expect(await prompt).toMatchObject({
      attachments: [{ fileName: "file.txt", base64: "aGVsbG8=" }],
    });
    pa.ws.send(
      JSON.stringify({
        type: "question",
        sessionId,
        turnId,
        eventId: "q",
        requestId: "q",
        mode: "async",
        group: { questions: [{ id: "q", question: "继续吗？" }] },
      }),
    );
    pa.ws.close();
    await pa.closed;
    await vi.waitFor(async () =>
      expect(await c.request("hub.connection.diagnostics", {})).toMatchObject({
        mind: { disconnects24h: 1 },
      }),
    );
    const after = await restart(mode);
    expect(await after.request("hub.connection.diagnostics", {})).toMatchObject({
      mind: {
        disconnects24h: 1,
        events: [{ kind: "connected" }, { kind: "disconnected", reason: "unknown" }],
      },
    });
    expect(await after.request("mind.binding.get", {})).toMatchObject({ avatar });
    expect(await after.request("mind.session.get", { sessionId })).toMatchObject({
      messages: [{ text: expect.stringContaining(attachment.attachmentId) }],
      activeMessages: [{ questionRequest: { requestId: "q" } }],
    });
    expect(await after.readMindAttachment?.(attachment.attachmentId, true)).toBeTruthy();
    await after.request("mind.binding.disconnect", { bindingId: pa.reply.bindingId });
    expect(await after.request("hub.connection.diagnostics", {})).not.toHaveProperty("mind");
    expect(await after.request("mind.binding.get", {})).not.toHaveProperty("avatar");
    expect(await after.request("mind.session.list", {})).toMatchObject({
      sessions: [{ sessionId, status: "idle" }],
    });
    await expect(
      after.request("mind.session.send", { sessionId, text: "again" }, randomUUID()),
    ).rejects.toThrow();
  },
);
it("projects the entire board, links only the current conversation and follows board updates", async () => {
  const { open, connect } = await setup(),
    c = await open();
  const { code } = mindBindingPairResultSchema.parse(await c.request("mind.binding.pair", {}));
  const pa = await connect({ type: "pair", adapter: "demo", capabilities: ["kanban"], code });
  const updatedAt = new Date().toISOString();
  const task = {
    taskId: "t",
    title: "外部任务",
    uri: "koto://kanban/t",
    description: "",
    priority: "normal",
    status: "todo",
    labels: [],
    parentIds: [],
    comments: [],
    linkedMindSessionIds: ["outside"],
    createdAt: updatedAt,
    updatedAt,
  };
  const board = {
    boardId: "primary",
    columns: [],
    tasks: [task],
    updatedAt,
    latestKanbanEventId: 1,
    unreadCount: 0,
    epochId: "pa",
    hubSeq: 1,
  };
  pa.ws.send(JSON.stringify({ type: "board", board }));
  const read = () => c.request("kanban.board.get", {});
  await vi.waitFor(async () =>
    expect(await read()).toMatchObject({
      board: { tasks: [{ title: "外部任务", linkedMindSessionIds: [] }] },
    }),
  );
  const sessionId = pa.reply.sessionId;
  expect(
    await c.request("kanban.task.open_mind_session", { taskId: "t" }, randomUUID()),
  ).toMatchObject({ session: { sessionId, linkedTaskIds: ["t"] } });
  task.status = "done";
  pa.ws.send(JSON.stringify({ type: "board", board: { ...board, latestKanbanEventId: 2 } }));
  await vi.waitFor(async () =>
    expect(await read()).toMatchObject({
      board: { tasks: [{ status: "done", linkedMindSessionIds: [sessionId] }] },
    }),
  );
  const prompt = pa.next();
  await c.request(
    "mind.session.send",
    { sessionId, text: "任务", references: [{ uri: task.uri }] },
    randomUUID(),
  );
  expect(await prompt).toMatchObject({ linkedTaskId: "t" });
});

it("opens a previous binding in the desktop client without sending its history to a replacement", async () => {
  const { open, connect } = await setup(),
    c = await open();
  async function pair() {
    const { code } = mindBindingPairResultSchema.parse(await c.request("mind.binding.pair", {}));
    return connect({ type: "pair", adapter: "demo", capabilities: [], code });
  }
  const old = await pair();
  const sessionId = String(old.reply.sessionId);
  await c.request("mind.session.send", { sessionId, text: "private" }, randomUUID());
  const current = await pair();
  const dir = mkdtempSync(join(tmpdir(), "history-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const mind = new MindClient(dir, c.hubId, c.deviceId);
  await mind.connect(c);
  expect(mind.snapshot().messages).toHaveLength(0);
  await mind.selectSession(sessionId);
  expect(mind.snapshot().messages[0]?.text).toBe("private");
  mind.saveDraft("new draft");
  await expect(mind.send()).rejects.toThrow();
  await mind.selectSession(String(current.reply.sessionId));
  expect(mind.snapshot().messages).toHaveLength(0);
  const prompt = current.next();
  await mind.send();
  expect(await prompt).toMatchObject({ text: "new draft", sessionId: current.reply.sessionId });
});

it("retains the private assistant page once across replay and reads it after disconnect", async ({
  onTestFinished,
}) => {
  vi.stubEnv("KOTO_HTML_TOOLS", "1");
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  const { open, connect } = await setup();
  const c = await open();
  const { code } = mindBindingPairResultSchema.parse(await c.request("mind.binding.pair", {}));
  const pa = await connect({ type: "pair", adapter: "demo", capabilities: ["context"], code });
  const sessionId = String(pa.reply.sessionId);
  const prompt = pa.next();
  await c.request("mind.session.send", { sessionId, text: "show" }, randomUUID());
  const { turnId } = await prompt;
  const source = { kind: "koto", sessionId, turnId };
  const page = {
    title: "Demo",
    html: '<script src="chart.js"></script>',
    resources: [
      { path: "chart.js", base64: "dHJ1ZQ==" },
      { path: "other.js", base64: Buffer.alloc(1024 * 1024).toString("base64") },
    ],
  };
  async function call(name: string, args: object) {
    const response = pa.next();
    const bytes = Buffer.from(
      JSON.stringify({ type: "tool", requestId: randomUUID(), source, name, arguments: args }),
    );
    if (bytes.length <= 512 * 1024) pa.ws.send(bytes.toString());
    else
      for (let offset = 0; offset < bytes.length; offset += 512 * 1024) {
        const next = offset + 512 * 1024;
        pa.ws.send(
          Buffer.concat([
            Buffer.from([Number(next >= bytes.length)]),
            bytes.subarray(offset, next),
          ]),
        );
      }
    return (await response).result;
  }
  expect(JSON.stringify(await call("tools/list", {}))).toContain("html_render");
  expect(await call("html_render", { ...page, path: "/etc/passwd" })).toMatchObject({
    isError: true,
  });
  const reply = await call("html_render", page);
  expect(await call("html_render", page)).toEqual(reply);
  pa.ws.close();
  await pa.closed;
  const { messages } = mindSessionGetResultSchema.parse(
    await c.request("mind.session.get", { sessionId }),
  );
  const pages = messages.filter((m) => m.htmlSnapshot);
  expect(pages).toHaveLength(1);
  const snapshotId = pages[0]?.htmlSnapshot?.snapshotId;
  expect(reply).toMatchObject({ structuredContent: { title: "Demo", snapshotId } });
  const chunk = (await c.request("html.snapshot.chunk", { sessionId, snapshotId, offset: 0 })) as {
    data: string;
  };
  expect(JSON.parse(Buffer.from(chunk.data, "base64").toString())).toMatchObject({
    ...page,
    resources: [page.resources[0]],
  });
});

it("reports skipped HTML inspection without Chrome and leaves publishing available", async ({
  onTestFinished,
}) => {
  vi.stubEnv("KOTO_HTML_TOOLS", "1");
  vi.stubEnv("KOTO_HTML_BROWSER", "/missing/browser");
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  const { open, connect } = await setup();
  const c = await open();
  const { code } = mindBindingPairResultSchema.parse(await c.request("mind.binding.pair", {}));
  const pa = await connect({ type: "pair", adapter: "demo", capabilities: ["context"], code });
  const sessionId = String(pa.reply.sessionId);
  const prompt = pa.next();
  await c.request("mind.session.send", { sessionId, text: "show" }, randomUUID());
  const { turnId } = await prompt;
  for (const name of ["html_preview", "html_render"]) {
    const response = pa.next();
    pa.ws.send(
      JSON.stringify({
        type: "tool",
        requestId: randomUUID(),
        source: { kind: "koto", sessionId, turnId },
        name,
        arguments: { title: "Demo", html: "<b>Hi</b>" },
      }),
    );
    expect((await response).result).toMatchObject({
      structuredContent: name === "html_preview" ? { checked: false } : { title: "Demo" },
    });
  }
});
