import { execFile } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import type { MindConnectorFrame } from "@koto/protocol";
import { expect, it, onTestFinished, vi } from "vitest";
import { type WebSocket, WebSocketServer } from "ws";
import { openHermes } from "./adapter.ts";
import type { HermesControlSocketClient } from "./control-socket.ts";

const turn = { sessionId: "main", turnId: "one" };
async function connect(home = "/nonexistent") {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw Error();
  let ws: WebSocket;
  const replies: unknown[] = [];
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const frames: MindConnectorFrame[] = [];
  const results: Record<string, unknown> = {
    "session.create": { session_id: "live" },
    "prompt.submit": { turn_id: "native" },
    "approval.received": { acknowledged: true },
    "approval.pending": { approvals: [{ request_id: "auth" }] },
    "approval.respond": { resolved: 1 },
  };
  const send = (msg: unknown) => ws.send(JSON.stringify(msg));
  const event = (type: string, payload: unknown) =>
    send({ method: "event", params: { session_id: "live", type, payload } });
  server.on("connection", (socket) => {
    ws = socket;
    ws.on("message", (raw) => {
      const { id, method, params } = JSON.parse(raw.toString());
      if (!method) return replies.push(JSON.parse(raw.toString()));
      calls.push({ method, params });
      if (method === "approval.respond")
        event("request.cancel", { method: "approval", id: "request", reason: "resolved" });
      if (method) send({ id, result: results[method] ?? {} });
    });
    event("gateway.ready", {});
  });
  const adapter = await openHermes(
    {
      home,
      base: "",
      profile: "work",
      instance: "",
      control: {
        mintSessionTicket: async () => ({ ticket: "test" }),
      } as unknown as HermesControlSocketClient,
      endpoint: {
        wsUrl: `ws://127.0.0.1:${address.port}`,
        wsProtocol: "hermes-gateway-v1",
        ticketProtocolPrefix: "ticket.",
        apiOrigin: "http://127.0.0.1:1",
        profileId: "test",
        instanceId: "instance",
        authorityEpoch: 1,
        runtimeProtocol: 1,
        capabilities: [],
      },
    },
    () => {},
  );
  adapter.attach((frame) => {
    frames.push(frame);
    if (frame.type === "tool")
      adapter.toolResult({
        type: "toolResult",
        requestId: frame.requestId,
        result: { machines: [] },
      });
  });
  onTestFinished(() => {
    adapter.close();
    server.close();
  });
  const save = vi.fn();
  const handle = (frame: Parameters<typeof adapter.handle>[0]) =>
    adapter.handle(frame, undefined, save);
  async function start() {
    handle({ ...turn, type: "prompt", text: "检查构建" });
    await vi.waitFor(() => expect(calls.at(-1)?.method).toBe("prompt.submit"));
  }
  return { handle, start, calls, frames, send, event, results, save, replies };
}

const approval = {
  method: "approval",
  id: "request",
  params: {
    request_id: "auth",
    session_id: "live",
    command: "echo token=secret",
    description: "查看状态",
    timeout_s: 127,
    choices: ["once", "deny"],
  },
};
it("只将当前命令允许的决定交给 Hermes 一次，核对上游回执", async () => {
  const { start, handle, send, calls, frames } = await connect();
  await start();
  const now = Date.now();
  send(approval);
  await vi.waitFor(() => expect(frames.some((f) => f.type === "approval")).toBe(true));
  const card = frames.find((f) => f.type === "approval");
  if (!card) throw Error();
  expect(Date.parse(card.expiresAt ?? "") - now).toBeGreaterThanOrEqual(127000);
  expect(Date.parse(card.expiresAt ?? "") - now).toBeLessThan(130000);
  expect(card.choices).toEqual(["once", "deny"]);
  expect(card.command).not.toContain("secret");
  const response = { ...turn, type: "approvalDecision", requestId: card.requestId } as const;
  handle({ ...response, decision: "always" });
  handle({ ...response, decision: "once" });
  handle({ ...response, decision: "deny" });
  await vi.waitFor(() =>
    expect(frames.at(-1)).toMatchObject({ type: "approvalClosed", status: "approved" }),
  );
  expect(calls.filter((c) => c.method === "approval.respond").map((c) => c.params)).toEqual([
    { session_id: "live", request_id: "auth", choice: "once" },
  ]);
});

it("重连向 Hermes 核对，按请求撤回超时卡片，不重复答复", async () => {
  const { start, send, event, handle, calls, frames } = await connect();
  await start();
  send(approval);
  send({ ...approval, id: "other", params: { ...approval.params, request_id: "stale" } });
  await vi.waitFor(() => expect(frames.filter((f) => f.type === "approval")).toHaveLength(2));
  const card = frames.find((f) => f.type === "approval");
  if (!card) throw Error();
  handle({ ...turn, type: "recover" });
  await vi.waitFor(() =>
    expect(frames.at(-1)).toMatchObject({ type: "approvals", requestIds: [card.requestId] }),
  );
  event("request.cancel", { method: "approval", id: "request", reason: "timeout" });
  await vi.waitFor(() =>
    expect(frames.at(-1)).toMatchObject({
      type: "approvalClosed",
      requestId: card.requestId,
      status: "expired",
    }),
  );
  handle({ ...turn, type: "approvalDecision", requestId: card.requestId, decision: "once" });
  event("message.complete", { text: "已过期" });
  await vi.waitFor(() => expect(frames.at(-1)).toMatchObject({ type: "result" }));
  expect(calls.some((c) => c.method === "approval.respond")).toBe(false);
});

it("工具开始时兜底首条，已流式展示的进展独立成条，最终正文不含前文", async () => {
  const { start, event, frames } = await connect();
  await start();
  event("tool.start", { name: "terminal", args: "secret" });
  event("tool.start", {});
  event("message.delta", { text: "发现问题" });
  event("message.interim", { text: "发现问题", already_streamed: true });
  event("message.interim", { text: "改用另一种方案", already_streamed: false });
  event("message.complete", { text: "已完成" });
  await vi.waitFor(() => expect(frames.at(-1)?.type).toBe("result"));
  expect(frames.map((f) => f.type)).toEqual(["segment", "delta", "segment", "segment", "result"]);
  expect(frames[0]).toMatchObject({ text: expect.stringContaining("检查构建") });
  expect(frames.at(-1)).toMatchObject({ text: "已完成" });
});

it("即时补充只发给当前轮，重放不重复注入", async () => {
  const { start, results, handle, frames, calls } = await connect();
  results["session.steer"] = { status: "queued", text: "只查今天" };
  await start();
  const steer = { ...turn, type: "steer", inputId: "a", text: "只查今天" } as const;
  handle(steer);
  handle(steer);
  await vi.waitFor(() =>
    expect(frames.at(-1)).toMatchObject({ type: "steered", inputId: "a", accepted: true }),
  );
  expect(calls.filter((c) => c.method === "session.steer").map((c) => c.params)).toEqual([
    { session_id: "live", text: "只查今天" },
  ]);
});

it("只读指令只调用对应查询，拒绝带有写入参数的伪造帧", async () => {
  const { results, handle, frames, calls, start, event } = await connect();
  await start();
  event("message.complete", { text: "完成" });
  await vi.waitFor(() => expect(frames.at(-1)?.type).toBe("result"));
  calls.length = 0;
  results["session.status"] = { output: "模型 Nova" };
  results["session.context_breakdown"] = { context_used: 10, context_max: 80 };
  results["session.usage"] = { input: 36, output: 6, total: 42, calls: 1 };
  for (const [name, expected] of [
    ["status", "Nova"],
    ["context", "10"],
    ["usage", "42"],
  ] as const) {
    handle({ ...turn, turnId: name, type: "prompt", text: `/${name}`, command: { name } });
    await vi.waitFor(() =>
      expect(frames.at(-1)).toMatchObject({
        type: "result",
        text: expect.stringContaining(expected),
      }),
    );
  }
  handle({
    ...turn,
    turnId: "malformed",
    type: "prompt",
    text: "/usage reset",
    command: { name: "usage" },
  });
  await vi.waitFor(() =>
    expect(frames.at(-1)).toMatchObject({ type: "result", turnId: "malformed" }),
  );
  expect(calls.map((c) => c.method)).toEqual([
    "session.status",
    "session.context_breakdown",
    "session.usage",
  ]);
});

it("新上下文复用主对话，压缩保留新的持久会话并继续", async () => {
  const { start, event, calls, handle, results, frames } = await connect();
  await start();
  event("message.complete", { text: "旧话题" });
  await vi.waitFor(() => expect(frames.at(-1)?.type).toBe("result"));
  results["session.create"] = { session_id: "fresh", stored_session_id: "new" };
  results["session.compress"] = { status: "compressed", info: { stored_session_id: "compressed" } };
  for (const name of ["new", "compress"] as const) {
    handle({ ...turn, turnId: name, type: "prompt", text: `/${name}`, command: { name } });
    await vi.waitFor(() =>
      expect(frames.at(-1)).toMatchObject({ type: "result", status: "complete", turnId: name }),
    );
  }
  handle({ ...turn, turnId: "continue", type: "prompt", text: "继续" });
  await vi.waitFor(() =>
    expect(calls.at(-1)).toMatchObject({
      method: "prompt.submit",
      params: { session_id: "fresh", text: "继续" },
    }),
  );
  expect(calls.filter((c) => c.method === "session.compress")).toEqual([
    { method: "session.compress", params: { session_id: "fresh" } },
  ]);
});

it("只展示无冲突技能，调用前再次核对，不交给通用命令分派", async () => {
  const { handle, results, calls, frames } = await connect();
  results["commands.catalog"] = {
    skills: { "/status": {}, "/run": {}, "/notes": {}, "/pdf": {} },
    canon: { "/run": "/run" },
    plugin_commands: { notes: "占用" },
    pairs: [["/pdf", "看文档"]],
  };
  handle({ type: "skills", sessionId: turn.sessionId, requestId: "list" });
  await vi.waitFor(() =>
    expect(frames.at(-1)).toMatchObject({
      type: "skills",
      skills: [{ name: "pdf", description: "看文档" }],
    }),
  );
  expect(calls.at(-1)).toEqual({ method: "commands.catalog", params: { profile: "work" } });
  const command = { name: "skill", skill: "pdf", args: "求摘要" } as const;
  results["commands.catalog"] = { skills: {} };
  handle({ ...turn, type: "prompt", text: "/pdf 求摘要", command });
  await vi.waitFor(() => expect(frames.at(-1)).toMatchObject({ type: "result", status: "error" }));
  expect(calls.every((c) => c.method !== "command.dispatch" && c.method !== "prompt.submit")).toBe(
    true,
  );
});

it("插件在执行前加载本会话的技能，实际加载失败时拦截该轮", async () => {
  const home = mkdtempSync("/tmp/pa-");
  vi.stubEnv("HOME", home);
  onTestFinished(() => {
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  });
  mkdirSync(join(home, ".koto-pa"));
  const plugin = join(home, "plugins", "koto-context");
  mkdirSync(plugin, { recursive: true });
  copyFileSync(join(import.meta.dirname, "koto-context", "__init__.py"), join(plugin, "plugin.py"));
  mkdirSync(join(plugin, "gateway"));
  mkdirSync(join(plugin, "agent"));
  writeFileSync(join(plugin, "gateway/session_context.py"), "bound_session_env = str");
  writeFileSync(
    join(plugin, "agent/skill_commands.py"),
    "def build_skill_invocation_message(cmd_key, user_instruction='', **kw): return cmd_key + ':' + user_instruction",
  );
  const { start, handle, results, calls, frames, event, save, send } = await connect(home);
  results["session.create"] = { session_id: "live", stored_session_id: "previous" };
  await start();
  event("message.complete", { text: "继续" });
  await vi.waitFor(() => expect(frames.at(-1)?.type).toBe("result"));
  event("session.info", { stored_session_id: "compressed" });
  send({
    method: "event",
    params: { session_id: "old", type: "session.info", payload: { stored_session_id: "wrong" } },
  });
  event("session.info", { stored_session_id: "wrong", subagent_id: "other" });
  await vi.waitFor(() => expect(save).toHaveBeenLastCalledWith("compressed"));
  results["commands.catalog"] = { skills: { "/pdf": {} } };
  handle({
    ...turn,
    turnId: "next",
    type: "prompt",
    text: "/pdf 求摘要",
    command: { name: "skill", skill: "pdf", args: "求摘要" },
  });
  await vi.waitFor(() => expect(calls.filter((c) => c.method === "prompt.submit")).toHaveLength(2));
  expect(existsSync(join(plugin, "endpoint"))).toBe(true);
  const script = `
import plugin, sys, agent.skill_commands
class Registry:
    hooks = {}
    def register_hook(self, name, handler): self.hooks[name] = handler
    def register_tool(self, **kwargs): pass
ctx = Registry()
plugin.register(ctx)
before = ctx.hooks["pre_llm_call"]
args = dict(session_id="compressed", platform="gui", user_message=sys.argv[1])
assert "/pdf:求摘要" in before(**args)["context"]
ctx.hooks["pre_tool_call"](session_id="compressed")
agent.skill_commands.build_skill_invocation_message = lambda *a, **kw: None
assert before(**args)["action"] == "block"
`;
  await promisify(execFile)("python3", ["-c", script, String(calls.at(-1)?.params.text)], {
    cwd: plugin,
  });
  expect(frames.some((f) => f.type === "segment")).toBe(true);
});

it.each([
  [{ response_previewed: true }, ""],
  [{ response_reused: true }, ""],
  [{}, "🍎完成"],
  [{ response_previewed: true, response_transformed: true }, "🍎完成"],
])("按 Hermes 原生标识合并重放，按交付标记收尾 %j", async (flags, expected) => {
  const { start, event, frames, results } = await connect();
  results["prompt.submit"] = { status: "streaming" };
  await start();
  const stamp = { turn_id: "native", segment: 0 };
  event("message.start", { turn_id: "native" });
  event("message.delta", { ...stamp, turn_id: "other", offset: 0, text: "旧轮" });
  for (let i = 0; i < 2; i++) {
    event("message.delta", { ...stamp, text: "🍎", offset: 0 });
    event("message.delta", { ...stamp, text: "🍎完成", offset: 0 });
    event("message.interim", { ...stamp, text: "🍎完成", already_streamed: true });
  }
  event("message.complete", { text: "🍎完成", ...flags });
  await vi.waitFor(() => expect(frames.at(-1)?.type).toBe("result"));
  expect(frames).toMatchObject([
    { type: "delta", text: "🍎" },
    { type: "delta", text: "完成" },
    { type: "segment", text: "🍎完成" },
    { type: "result", text: expected, status: "complete" },
  ]);
});

it("Hermes 以错误结束时不标记为成功", async () => {
  const { start, event, frames } = await connect();
  await start();
  event("message.complete", { status: "error", text: "token=secret" });
  await vi.waitFor(() => expect(frames.at(-1)?.type).toBe("result"));
  expect(frames.at(-1)).toMatchObject({ status: "error", text: "Hermes 回复失败" });
});

it("隔离模式只撤回本轮无法确认的审批，不代替用户做决定", async () => {
  const { start, send, event, results, calls, frames, replies } = await connect();
  results["prompt.submit"] = { status: "streaming", turn_isolation: true };
  await start();
  event("message.start", { turn_id: "native" });
  send({ ...approval, id: "other", params: { ...approval.params, turn_id: "other" } });
  send(approval);
  await vi.waitFor(() =>
    expect(replies).toMatchObject([{ id: "request", error: { code: -32000 } }]),
  );
  expect(calls.some((c) => c.method.startsWith("approval."))).toBe(false);
  expect(frames.some((f) => f.type === "approval")).toBe(false);
  expect(frames.at(-1)).toMatchObject({
    type: "segment",
    text: expect.stringContaining("无法审批"),
  });
});

it("分条已显示正文时仍能收到结尾提问", async () => {
  const { start, frames, event } = await connect();
  await start();
  const text =
    '需要你确认\n<koto-question>{"questions":[{"id":"route","question":"去哪儿？","options":[{"label":"海边"},{"label":"山区"}]}]}</koto-question>';
  event("message.interim", { text });
  event("message.complete", { text, response_previewed: true });
  await vi.waitFor(() => expect(frames.at(-1)?.type).toBe("result"));
  expect(frames).toMatchObject([
    { type: "segment", text: "需要你确认" },
    { type: "question", mode: "async" },
    { type: "result", text: "" },
  ]);
});

it("中断创建中的 /new 时保留原会话", async () => {
  const { handle, frames, save } = await connect();
  handle({ ...turn, type: "prompt", text: "/new", command: { name: "new" } });
  handle({ ...turn, type: "interrupt" });
  await vi.waitFor(() =>
    expect(frames.at(-1)).toMatchObject({ type: "result", status: "interrupted" }),
  );
  expect(save).not.toHaveBeenCalled();
});
