import { once } from "node:events";
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { expect, it, type TestContext, vi } from "vitest";
import WebSocket from "ws";
import { MachineProxyRouter } from "./machine-proxy.ts";
import { MindRelay } from "./mind-binding.ts";
import { HubStore } from "./store.ts";

async function chat({ onTestFinished }: TestContext, store?: HubStore) {
  const db = new DatabaseSync(":memory:");
  const publish = vi.fn();
  const relay = store?.createMindRelay(Date.now, publish) ?? new MindRelay(db, Date.now, publish);
  if (store)
    relay.configureTools({
      store,
      proxyRouter: new MachineProxyRouter({ defaultTimeoutMs: 2000 }),
      version: "test",
    });
  const server = createServer();
  server.on("upgrade", relay.handleUpgrade.bind(relay));
  onTestFinished(() => {
    relay.close();
    server.close();
    db.close();
    store?.close();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw Error("no port");
  const { port } = address;
  async function connect(token?: string) {
    const pa = new WebSocket(`ws://127.0.0.1:${port}/mind`, {
      headers: { "X-Koto-Scratch-Media": "1" },
    });
    await once(pa, "open");
    const send = (payload: object) => pa.send(JSON.stringify(payload));
    send({
      ...(token
        ? { type: "resume", token }
        : { type: "pair", code: relay.issue().code, adapter: "demo" }),
      capabilities: [
        ...(store ? ["context"] : []),
        "streaming",
        "segments",
        "approvals",
        "questions",
        "commands",
        "skills",
        "steer",
      ],
    });
    const received: Record<string, unknown>[] = [];
    pa.on("message", (data) => received.push(JSON.parse(String(data))));
    await once(pa, "message");
    const ready = received.shift();
    if (!ready) throw Error("missing ready frame");
    return {
      pa,
      send,
      received,
      sessionId: String(ready.sessionId),
      token: String(ready.token),
      bindingId: String(ready.bindingId),
    };
  }
  return { relay, publish, connect, ...(await connect()) };
}

it("holds busy inputs across a reconnect and starts each exactly once in FIFO order", async (ctx) => {
  const { pa, relay, sessionId, connect, token } = await chat(ctx);
  const inputs = ["one", "two", "three"].map((text) => relay.sendMindMessage({ sessionId, text }));
  expect(inputs.map((i) => i.status)).toEqual(["streaming", "queued", "queued"]);
  expect(relay.getMindSession({ sessionId, limit: 1 })).toMatchObject({
    activeTurnId: inputs[0]?.turnId,
  });
  expect(relay.getMindSession({ sessionId, limit: 1 }).messages.map((m) => m.text)).toEqual([
    "three",
  ]);
  expect(relay.getMindSession({ sessionId }).session.messageCount).toBe(3);
  expect(relay.getMindSession({ sessionId }).messages.map((m) => m.text)).toEqual([
    "one",
    "two",
    "three",
  ]);
  pa.close();
  await once(pa, "close");
  const { received, send } = await connect(token);
  for (const input of inputs) {
    await vi.waitFor(() => expect(received.at(-1)?.turnId).toBe(input.turnId));
    const result = {
      type: "result",
      eventId: "end",
      sessionId,
      turnId: input.turnId,
      status: "complete",
      text: "done",
    };
    send(result);
    send(result);
  }
  await vi.waitFor(() => expect(relay.getMindSession({ sessionId }).session.status).toBe("idle"));
  expect(received.map((f) => f.type)).toEqual(["recover", "prompt", "prompt"]);
  expect(relay.getMindSession({ sessionId }).messages.map((m) => m.text)).toEqual([
    "one",
    "done",
    "two",
    "done",
    "three",
    "done",
  ]);
});

it("keeps streamed replies distinct within the same running turn, even on replay", async (ctx) => {
  const { relay, sessionId, send, publish } = await chat(ctx);
  const { turnId } = relay.sendMindMessage({ sessionId, text: "check" });
  const delta = { type: "delta", sessionId, turnId, eventId: "d", text: "checking" };
  const segment = { ...delta, type: "segment", eventId: "s" };
  send(delta);
  send(delta);
  send(segment);
  send(segment);
  await vi.waitFor(() =>
    expect(relay.getMindSession({ sessionId }).messages.map((m) => m.text)).toEqual([
      "check",
      "checking",
    ]),
  );
  expect(relay.getMindSession({ sessionId }).session.status).toBe("running");
  expect(publish.mock.calls.map((c) => c[0])).not.toContain("mind.turn.completed");
  send({ ...segment, eventId: "s2", text: "found" });
  send({ ...delta, eventId: "d2", text: "done" });
  send({ ...segment, type: "result", eventId: "end", text: "done", status: "complete" });
  await vi.waitFor(() => expect(relay.getMindSession({ sessionId }).session.status).toBe("idle"));
  expect(relay.getMindSession({ sessionId }).messages.map((m) => m.text)).toEqual([
    "check",
    "checking",
    "found",
    "done",
  ]);
});

it("accepts one supported decision and waits for upstream confirmation", async (ctx) => {
  const { relay, bindingId, sessionId, send, received } = await chat(ctx);
  const { turnId } = relay.sendMindMessage({ sessionId, text: "list" });
  const id = { bindingId, sessionId, turnId, requestId: "check" };
  const request = {
    type: "approval",
    sessionId,
    turnId,
    eventId: "a",
    requestId: "check",
    title: "权限请求",
    target: "workspace",
    impact: "read",
    command: "ls",
    choices: ["deny", "once"],
  };
  send(request);
  send(request);
  await vi.waitFor(() =>
    expect(relay.listApprovals().approvals).toMatchObject([
      { status: "pending", actionable: true },
    ]),
  );
  expect(() => relay.respond({ ...id, decision: "always" })).toThrow();
  expect(() => relay.respond({ ...id, turnId: "other", decision: "once" })).toThrow();
  expect(relay.respond({ ...id, decision: "once" }).approval).toMatchObject({
    status: "pending",
    actionable: false,
  });
  expect(() => relay.respond({ ...id, decision: "deny" })).toThrow();
  await vi.waitFor(() =>
    expect(received.slice(1)).toEqual([
      { type: "approvalDecision", sessionId, turnId, requestId: "check", decision: "once" },
    ]),
  );
  send({
    type: "approvalClosed",
    sessionId,
    turnId,
    eventId: "c",
    requestId: "check",
    status: "approved",
    decision: "once",
  });
  await vi.waitFor(() =>
    expect(relay.listApprovals().approvals).toMatchObject([
      { status: "approved", decision: "once", actionable: false },
    ]),
  );
  expect(relay.getMindSession({ sessionId }).session.status).toBe("running");
});

it("requires live reconciliation and expires, withdraws and cancels stale approvals", async (ctx) => {
  const { relay, sessionId, pa, connect, send, bindingId, token } = await chat(ctx);
  const { turnId } = relay.sendMindMessage({ sessionId, text: "check" });
  const request = {
    type: "approval",
    sessionId,
    turnId,
    title: "权限请求",
    target: "workspace",
    impact: "read",
    command: "ls",
    choices: ["deny", "session", "always"],
  };
  for (const requestId of ["allow", "gone", "withdraw", "end", "expire"])
    send({
      ...request,
      eventId: requestId,
      requestId,
      ...(requestId === "expire" ? { expiresAt: new Date(Date.now() + 300).toISOString() } : {}),
    });
  const list = () =>
    Object.fromEntries(relay.listApprovals().approvals.map((a) => [a.requestId, a]));
  await vi.waitFor(() => expect(list().allow?.actionable).toBe(true));
  pa.close();
  await once(pa, "close");
  const next = await connect(token);
  const deny = () =>
    relay.respond({ bindingId, sessionId, turnId, requestId: "allow", decision: "deny" });
  expect(deny).toThrow();
  next.send({ ...request, requestId: "replayed", eventId: "replayed" });
  await vi.waitFor(() => expect(list().replayed?.actionable).toBe(false));
  next.send({
    type: "approvals",
    eventId: "check",
    sessionId,
    turnId,
    requestIds: ["allow", "withdraw", "end", "expire"],
  });
  await vi.waitFor(() => expect(list().allow?.actionable).toBe(true));
  deny();
  next.send({
    type: "approvalClosed",
    eventId: "closed",
    sessionId,
    turnId,
    requestId: "withdraw",
    status: "cancelled",
  });
  next.send({
    type: "approvalClosed",
    eventId: "rejected",
    sessionId,
    turnId,
    requestId: "allow",
    status: "denied",
    decision: "deny",
  });
  await vi.waitFor(() =>
    expect(list()).toMatchObject({
      allow: { status: "denied" },
      gone: { status: "cancelled" },
      withdraw: { status: "cancelled" },
      expire: { status: "expired" },
    }),
  );
  next.send({
    type: "result",
    eventId: "done",
    sessionId,
    turnId,
    status: "interrupted",
    text: "",
  });
  await vi.waitFor(() => expect(list().end?.status).toBe("cancelled"));
  expect(next.received.filter((f) => f.type === "approvalDecision")).toHaveLength(1);
  const second = relay.sendMindMessage({ sessionId, text: "more" });
  next.send({ ...request, eventId: "old", turnId: second.turnId, requestId: "old" });
  await vi.waitFor(() => expect(list().old?.actionable).toBe(true));
  await connect();
  expect(relay.listApprovals().approvals).toHaveLength(0);
  expect(
    relay.getMindSession({ sessionId }).messages.find((m) => m.approval?.requestId === "old")
      ?.approval?.status,
  ).toBe("cancelled");
});

it("pins an immediate supplement to its turn and replays only unacknowledged input IDs", async (ctx) => {
  const { relay, sessionId, pa, connect, token, received } = await chat(ctx);
  const { turnId } = relay.sendMindMessage({ sessionId, text: "list" });
  const input = { sessionId, text: "only src", mode: "steer" as const, targetTurnId: turnId };
  expect(() => relay.sendMindMessage({ ...input, targetTurnId: "stale" })).toThrow();
  const result = relay.sendMindMessage(input);
  expect(result.status).toBe("steered");
  await vi.waitFor(() =>
    expect(received[1]).toMatchObject({
      type: "steer",
      turnId,
      inputId: result.messageId,
      text: "only src",
    }),
  );
  pa.close();
  await once(pa, "close");
  const second = await connect(token);
  await vi.waitFor(() => expect(second.received[1]).toEqual(received[1]));
  second.send({
    type: "steered",
    sessionId,
    turnId,
    inputId: result.messageId,
    eventId: "ack",
    accepted: false,
  });
  await vi.waitFor(() =>
    expect(relay.getMindSession({ sessionId }).messages.at(-1)?.status).toBe("error"),
  );
  second.pa.close();
  await once(second.pa, "close");
  const third = await connect(token);
  third.send({
    type: "result",
    eventId: "done",
    sessionId,
    turnId,
    status: "complete",
    text: "finished",
  });
  await vi.waitFor(() => expect(relay.getMindSession({ sessionId }).session.status).toBe("idle"));
  expect(third.received.map((f) => f.type)).toEqual(["recover"]);
  expect(() => relay.sendMindMessage(input)).toThrow();
});

it("routes only built-ins and discovered skills and isolates old questions on /new", async (ctx) => {
  const { relay, sessionId, send, received } = await chat(ctx);
  const submit = (text: string) => relay.sendMindMessage({ sessionId, text });
  for (const text of [
    "/approve",
    " /usage reset",
    "/status update",
    "/context\nreset",
    "/new foo",
    "/unknown",
    "/skill install",
  ])
    expect(() => submit(text)).toThrow();
  const skills = relay.listSkills(sessionId);
  await vi.waitFor(() => expect(received[0]?.type).toBe("skills"));
  send({ ...received[0], skills: [{ name: "review" }] });
  expect(await skills).toEqual({ skills: [{ name: "review" }] });
  const context = submit("begin");
  send({
    type: "question",
    sessionId,
    turnId: context.turnId,
    mode: "async",
    eventId: "q",
    requestId: "q",
    group: { questions: [{ id: "id", question: "continue?" }], dismissible: true },
  });
  send({
    type: "result",
    sessionId,
    turnId: context.turnId,
    eventId: "done",
    text: "begin",
    status: "complete",
  });
  await vi.waitFor(() => expect(relay.getMindSession({ sessionId }).session.status).toBe("idle"));
  for (const name of ["status", "context", "usage", "compress", "review", "new"]) {
    const { turnId } = submit(name === "review" ? "/review src" : "/" + name);
    await vi.waitFor(() =>
      expect(received.at(-1)).toMatchObject({
        turnId,
        command: name === "review" ? { name: "skill", skill: "review", args: "src" } : { name },
      }),
    );
    expect(relay.listApprovals().questions[0]?.questionRequest?.status).toBe("pending");
    send({ type: "result", sessionId, turnId, eventId: "done", text: name, status: "complete" });
    await vi.waitFor(() => expect(relay.getMindSession({ sessionId }).session.status).toBe("idle"));
  }
  expect(relay.listApprovals().questions[0]?.questionRequest?.status).toBe("cancelled");
  expect(relay.getMindSession({ sessionId }).messages[0]?.text).toBe("begin");
});

it("completes a previewed reply without appending an empty message", async (ctx) => {
  const { relay, sessionId, send, publish } = await chat(ctx);
  const { turnId } = relay.sendMindMessage({ sessionId, text: "check" });
  send({ type: "segment", sessionId, turnId, eventId: "s", text: "done" });
  send({ type: "result", sessionId, turnId, eventId: "r", text: "", status: "complete" });
  await vi.waitFor(() => expect(relay.getMindSession({ sessionId }).session.status).toBe("idle"));
  const messages = relay.getMindSession({ sessionId }).messages;
  expect(messages.map((m) => m.text)).toEqual(["check", "done"]);
  expect(publish.mock.calls.find(([type]) => type === "mind.turn.completed")?.[1]).toMatchObject({
    message: messages[1],
    timeline: [messages[1]],
  });
});

it("drains the queue when an async question follows the final preview", async (ctx) => {
  const { relay, sessionId, send, received } = await chat(ctx);
  const { turnId } = relay.sendMindMessage({ sessionId, text: "check" });
  relay.sendMindMessage({ sessionId, text: "next" });
  send({ type: "segment", sessionId, turnId, eventId: "s", text: "done" });
  send({
    type: "question",
    sessionId,
    turnId,
    mode: "async",
    eventId: "q",
    requestId: "q",
    group: { questions: [{ id: "id", question: "continue?" }], dismissible: true },
  });
  send({ type: "result", sessionId, turnId, eventId: "r", text: "", status: "complete" });
  await vi.waitFor(() => expect(received[1]).toMatchObject({ type: "prompt", text: "next" }));
  expect(relay.getMindSession({ sessionId }).messages.map((m) => m.text)).toEqual([
    "check",
    "done",
    "",
    "next",
  ]);
});

it("corrects local expiry from the exact upstream receipt without reopening on replay", async (ctx) => {
  const { relay, sessionId, bindingId, send, pa, connect, token, received } = await chat(ctx);
  const { turnId } = relay.sendMindMessage({ sessionId, text: "check" });
  const key = { sessionId, turnId, requestId: "read" };
  send({
    ...key,
    type: "approval",
    eventId: "a",
    title: "权限请求",
    target: "workspace",
    impact: "read",
    command: "ls",
    choices: ["once", "deny"],
    expiresAt: new Date(Date.now() + 400).toISOString(),
  });
  const approval = () => relay.listApprovals().approvals[0];
  await vi.waitFor(() => expect(approval()?.actionable).toBe(true));
  relay.respond({ ...key, bindingId, decision: "once" });
  await vi.waitFor(() => expect(received[1]?.type).toBe("approvalDecision"));
  pa.close();
  await once(pa, "close");
  await vi.waitFor(() => expect(approval()?.status).toBe("expired"));
  const next = await connect(token);
  const receipt = { ...key, type: "approvalClosed", status: "approved", decision: "once" };
  next.send({ ...receipt, eventId: "other", requestId: "other" });
  next.send({ ...receipt, eventId: "unsupported", decision: "always" });
  next.send({ ...receipt, eventId: "correct" });
  next.send({ type: "approvals", sessionId, turnId, eventId: "snapshot", requestIds: ["read"] });
  await vi.waitFor(() =>
    expect(approval()).toMatchObject({ status: "approved", decision: "once", actionable: false }),
  );
  expect(next.received.map((f) => f.type)).toEqual(["recover"]);
});

it("limits HTML discovery, guidance and publication to the current private turn", async (ctx) => {
  vi.stubEnv("KOTO_HTML_TOOLS", "0");
  ctx.onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  const store = new HubStore({ dbPath: ":memory:" });
  const { sessionId, bindingId, relay, send, received } = await chat(ctx, store);
  relay.update({ bindingId, trustedChannels: true });
  const { turnId } = relay.sendMindMessage({ sessionId, text: "chart" });
  const source = { kind: "koto", sessionId, turnId };
  let count = 0;
  const call = async (name: string, origin: object = source, args: object = {}) => {
    const requestId = String(++count);
    send({ type: "tool", source: origin, requestId, name, arguments: args });
    return vi.waitFor(() => {
      const reply = received.find((f) => f.requestId === requestId);
      if (!reply) throw Error("no reply");
      return reply.result;
    });
  };
  expect(JSON.stringify(await call("tools/list"))).not.toContain("html_render");
  expect(JSON.stringify(await call("situation"))).not.toContain("html_preview");
  vi.stubEnv("KOTO_HTML_TOOLS", undefined);
  const external = { kind: "trusted", channel: "telegram", senderId: "user" };
  expect(JSON.stringify(await call("tools/list", external))).not.toContain("html_render");
  expect(await call("tools/list", { ...source, turnId: "old" })).toMatchObject({ isError: true });
  const page = { title: "Chart", html: "<p>Chart</p>" };
  expect(await call("html_render", external, page)).toMatchObject({ isError: true });
  expect(await call("tools/list")).toMatchObject({
    tools: expect.arrayContaining([expect.objectContaining({ name: "html_render" })]),
  });
  expect(await call("situation")).toMatchObject({
    previewInstructions: expect.stringContaining("html_preview"),
  });
  expect(await call("situation")).toMatchObject({
    previewInstructions: expect.stringContaining("https://example.org/voice.mp3"),
  });
  expect(await call("html_render", source, { title: "Chart", path: "index.html" })).toMatchObject({
    isError: true,
  });
  expect(await call("html_render", source, page)).toMatchObject({
    structuredContent: { title: "Chart" },
  });
  expect(relay.getMindSession({ sessionId }).messages.at(-1)?.htmlSnapshot?.title).toBe("Chart");
});

it("only relays media referenced by the paired assistant in its current session", async (ctx) => {
  const { relay, sessionId, send, received } = await chat(ctx);
  const path = "/root/.hermes/cache/scratch/preview211/still.png";
  const { turnId } = relay.sendMindMessage({ sessionId, text: "show" });
  const params = { sessionId, path, offset: 0 };
  await expect(relay.mediaChunk(params)).rejects.toThrow();
  send({
    type: "result",
    status: "complete",
    sessionId,
    turnId,
    eventId: "end",
    text: "![photo](" + path + ")",
  });
  await vi.waitFor(() => expect(relay.getActiveTurnId(sessionId)).toBeFalsy());
  await expect(relay.mediaChunk({ ...params, sessionId: "other" })).rejects.toThrow();
  await expect(relay.mediaChunk({ ...params, path: path + "x" })).rejects.toThrow();
  const read = relay.mediaChunk(params);
  await vi.waitFor(() => expect(received.at(-1)?.type).toBe("mediaChunk"));
  const chunk = { offset: 0, size: 1, revision: "v1", data: "YQ==" };
  send({ type: "mediaResult", requestId: received.at(-1)?.requestId, chunk });
  expect(await read).toEqual(chunk);
});
