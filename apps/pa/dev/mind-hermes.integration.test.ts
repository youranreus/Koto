import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { connect, createServer, type Socket } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import {
  mindApprovalListResultSchema,
  mindBindingPairResultSchema,
  mindSessionGetResultSchema,
  mindSessionListResultSchema,
  mindSessionSendResultSchema,
} from "@koto/protocol";
import { expect, it, onTestFinished, vi } from "vitest";
import { type WebSocket, WebSocketServer } from "ws";
import { connectHub, enrollHub } from "../../../packages/client-core/src/index.ts";
import { HubDaemon } from "../../hub/src/daemon.ts";

vi.setConfig({ testTimeout: 15000 });

async function setup() {
  const home = mkdtempSync("/tmp/koto-pa-");
  onTestFinished(() => rmSync(home, { recursive: true, force: true }));
  const hub = new HubDaemon({ dataDir: join(home, "hub"), host: "127.0.0.1", port: 0 });
  const { httpUrl } = await hub.start();
  onTestFinished(async () => {
    await hub.shutdown({ drainTimeoutMs: 1000 });
  });
  async function client() {
    const options = { allowInsecureLoopback: true };
    const auth = await enrollHub(
      hub.issueLocalEnrollCode({ role: "client" }).enrollUri,
      "test",
      options,
    );
    const c = await connectHub(auth, options);
    onTestFinished(() => c.close());
    if (!c.services) throw Error("services absent");
    return c.services;
  }
  const a = await client(),
    b = await client();
  const { code } = mindBindingPairResultSchema.parse(await a.request("mind.binding.pair", {}));
  // Drop just the Hub link while the gateway retains the original turn.
  let link: Socket;
  let paused = false;
  const proxy = createServer((socket) => {
    link = socket;
    const upstream = connect(Number(new URL(httpUrl).port), "127.0.0.1");
    socket.pipe(upstream).pipe(socket);
    if (paused) socket.pause();
    socket.on("close", () => upstream.destroy());
    upstream.on("close", () => socket.destroy());
  });
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");
  onTestFinished(() => {
    proxy.close();
  });
  const address = proxy.address();
  if (!address || typeof address === "string") throw Error();
  const url = `ws://127.0.0.1:${address.port}/mind`;
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await once(server, "listening");
  onTestFinished(() => {
    server.close();
  });
  const addr = server.address();
  if (!addr || typeof addr === "string") throw Error();
  const api_origin = `http://127.0.0.1:${addr.port}`;
  const identity = {
    api_origin,
    instance_id: "test",
    profile_id: home,
    runtime_protocol: 1,
    authority_epoch: 1,
  };
  const controlResults: Record<string, unknown> = {
    identify: {
      ...identity,
      pid: process.pid,
      profile: "default",
      hermes_home: home,
      served_profiles: [{ profile_id: home, home }],
    },
    "resolve-profile": {
      attachable: true,
      endpoint: {
        ...identity,
        ws_url: `${api_origin.replace("http", "ws")}/api/ws`,
        ws_protocol: "hermes-gateway-v1",
        ticket_protocol_prefix: "hermes-gateway-ticket.",
      },
    },
    "reload-plugins": { reloaded: true, plugins: ["koto-context"] },
    "session-ticket": { ...identity, ticket: "test" },
  };
  const control = createServer((socket) => {
    createInterface({ input: socket }).once("line", (line) => {
      const { id, verb } = JSON.parse(line);
      socket.end(
        `${JSON.stringify({ id, protocol: 1, ok: true, result: controlResults[verb] })}\n`,
      );
    });
  });
  control.listen(join(home, "gateway.sock"));
  await once(control, "listening");
  onTestFinished(() => {
    control.close();
  });
  let ws: WebSocket;
  const send = (msg: object) => ws.send(JSON.stringify(msg));
  const event = (type: string, payload: object) =>
    send({ method: "event", params: { session_id: "live", type, payload } });
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const results: Record<string, unknown> = {
    "session.create": { session_id: "live" },
    "prompt.submit": { turn_id: "native" },
    "approval.received": { acknowledged: true },
    "approval.pending": { approvals: [{ request_id: "first" }] },
    "approval.respond": { resolved: 1 },
  };
  server.on("connection", (socket) => {
    ws = socket;
    socket.on("message", (raw) => {
      const { id, method, params } = JSON.parse(raw.toString());
      calls.push({ method, params });
      if (method === "approval.respond")
        event("request.cancel", { method: "approval", id: "rpc-first", reason: "resolved" });
      if (method) send({ id, result: results[method] ?? {} });
    });
    event("gateway.ready", {});
  });
  writeFileSync(join(home, "hermes"), '#!/bin/sh\n[ "$*" = "plugins enable koto-context" ]\n', {
    mode: 0o700,
  });
  const worker = spawn(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
 import {serve} from "./apps/pa/src/connection.ts";
 await serve(JSON.parse(process.argv[1]),()=>console.log("ready"));
 `,
      JSON.stringify({ url, code, base: home, profile: "default" }),
    ],
    { env: { HOME: home, PATH: home }, stdio: ["ignore", "pipe", "inherit"] },
  );
  const exited = once(worker, "exit");
  onTestFinished(async () => {
    worker.kill();
    await exited;
  });
  await Promise.race([
    once(worker.stdout, "data"),
    exited.then(() => {
      throw Error("worker exited");
    }),
  ]);
  const sessionId = mindSessionListResultSchema.parse(await a.request("mind.session.list", {}))
    .sessions[0]?.sessionId;
  if (!sessionId) throw Error("session missing");
  const history = async () =>
    mindSessionGetResultSchema.parse(await b.request("mind.session.get", { sessionId }));
  const submit = (text: string) =>
    a.request("mind.session.send", { sessionId, text }, randomUUID());
  const approvals = async (c: typeof a) =>
    mindApprovalListResultSchema.parse(await c.request("mind.approval.list", {})).approvals;
  return {
    a,
    b,
    sessionId,
    submit,
    history,
    approvals,
    send,
    event,
    calls,
    results,
    drop: () => {
      paused = true;
      link.destroy();
      return () => {
        paused = false;
        if (!link.destroyed) link.resume();
      };
    },
  };
}

it("reconciles a pending approval across PA reconnect and accepts exactly one client decision", async () => {
  const { a, b, submit, history, approvals, send, event, calls, drop } = await setup();
  await submit("检查");
  await vi.waitFor(() => expect(calls.at(-1)?.method).toBe("prompt.submit"));
  event("message.delta", { text: "检查中" });
  event("message.interim", { text: "检查中", already_streamed: true });
  const request = (id: string) =>
    send({
      method: "approval",
      id: `rpc-${id}`,
      params: {
        request_id: id,
        session_id: "live",
        command: "echo token=secret",
        choices: ["once", "deny"],
      },
    });
  request("first");
  await vi.waitFor(async () => expect(await approvals(b)).toMatchObject([{ actionable: true }]));
  const reconnect = drop();
  await vi.waitFor(async () => expect(await approvals(a)).toMatchObject([{ actionable: false }]));
  event("message.interim", { text: "进展", already_streamed: false });
  reconnect();
  await vi.waitFor(async () => expect(await approvals(b)).toMatchObject([{ actionable: true }]), {
    timeout: 3000,
  });
  expect(calls.filter((c) => c.method === "approval.pending")).toHaveLength(1);
  const [card] = await approvals(b);
  if (!card) throw Error();
  expect(card.command).not.toContain("secret");
  const { bindingId, sessionId, turnId, requestId } = card;
  expect((await history()).messages.find((m) => m.messageId === card.messageId)).toMatchObject({
    sessionId,
    turnId,
    approval: { requestId, sessionId, turnId },
  });
  const decide = (c: typeof a, decision: string, id = requestId) =>
    c.request(
      "mind.approval.respond",
      { bindingId, sessionId, turnId, requestId: id, decision },
      randomUUID(),
    );
  await expect(decide(a, "always")).rejects.toThrow();
  const race = await Promise.allSettled([decide(a, "once"), decide(b, "deny")]);
  expect(race.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  const choice = race[0]?.status === "fulfilled" ? "once" : "deny";
  for (const c of [a, b])
    await vi.waitFor(async () =>
      expect(await approvals(c)).toMatchObject([
        { status: choice === "once" ? "approved" : "denied", decision: choice },
      ]),
    );
  request("second");
  await vi.waitFor(async () => expect(await approvals(a)).toHaveLength(2));
  event("request.cancel", { id: "rpc-second", method: "approval", reason: "withdrawn" });
  await vi.waitFor(async () =>
    expect(await approvals(b)).toContainEqual(expect.objectContaining({ status: "cancelled" })),
  );
  const withdrawn = (await approvals(a)).find((c) => c.status === "cancelled");
  if (!withdrawn) throw Error("withdrawn request missing");
  await expect(decide(b, "once", withdrawn.requestId)).rejects.toThrow();
  event("message.complete", { text: "完成" });
  await vi.waitFor(async () => expect((await history()).session.status).toBe("idle"));
  expect((await history()).messages.filter((m) => !m.approval).map((m) => m.text)).toEqual([
    "检查",
    "检查中",
    "进展",
    "完成",
  ]);
  expect(calls.filter((c) => c.method === "approval.respond").map((c) => c.params)).toEqual([
    { session_id: "live", request_id: "first", choice },
  ]);
});

it("uses only read RPCs and rechecks skill availability at execution", async () => {
  const { a, sessionId, submit, history, calls, results } = await setup();
  const run = async (text: string) => {
    await submit(text);
    await vi.waitFor(async () => expect((await history()).session.status).toBe("idle"));
    return (await history()).messages.at(-1);
  };
  calls.length = 0;
  await run("/status");
  expect(calls).toEqual([]);
  await run("/new");
  expect(calls.map((c) => c.method)).toEqual(["session.create"]);
  calls.length = 0;
  results["session.status"] = { output: "Nova" };
  results["session.context_breakdown"] = { context_used: 23, context_max: 99 };
  results["session.usage"] = { total: 37 };
  results["commands.catalog"] = {
    skills: { "/usage": {}, "/pdf": {}, "/hidden": {} },
    plugin_commands: { hidden: "conflict" },
  };
  expect(await a.request("mind.skill.list", { sessionId })).toEqual({ skills: [{ name: "pdf" }] });
  for (const text of ["/usage reset", "/status write", "/approve", "/hidden"])
    await expect(submit(text)).rejects.toThrow();
  expect((await run("/status"))?.text).toContain("Nova");
  expect((await run("/context"))?.text).toContain("23");
  expect((await run("/usage"))?.text).toContain("37");
  results["commands.catalog"] = { skills: {} };
  expect((await run("/pdf summarize"))?.status).toBe("error");
  expect(calls).toEqual(
    [
      "commands.catalog",
      "session.status",
      "session.context_breakdown",
      "session.usage",
      "commands.catalog",
    ].map((method) => ({ method, params: { session_id: "live" } })),
  );
});

it("keeps a retried supplement in its original turn and dispatches the queue after completion", async () => {
  const { b, sessionId, submit, history, calls, event, results } = await setup();
  results["session.steer"] = { status: "queued" };
  const { turnId } = mindSessionSendResultSchema.parse(await submit("检查"));
  const prompts = () => calls.filter((c) => c.method === "prompt.submit").map((c) => c.params.text);
  await vi.waitFor(() => expect(prompts()).toEqual(["检查"]));
  expect(await submit("下一项")).toMatchObject({ status: "queued" });
  const input = { sessionId, targetTurnId: turnId, text: "只看文档", mode: "steer" };
  const action = randomUUID();
  const steer = () => b.request("mind.session.send", input, action);
  const accepted = await steer();
  expect(accepted).toMatchObject({ status: "steered" });
  expect(await steer()).toEqual(accepted);
  await vi.waitFor(() => expect(calls.at(-1)?.method).toBe("session.steer"));
  expect(prompts()).toEqual(["检查"]);
  event("message.complete", { text: "第一项完成" });
  await vi.waitFor(() => expect(prompts()).toEqual(["检查", "下一项"]));
  await expect(b.request("mind.session.send", input, randomUUID())).rejects.toThrow();
  event("message.complete", { text: "第二项完成" });
  await vi.waitFor(async () => expect((await history()).session.status).toBe("idle"));
  expect(calls.filter((c) => c.method === "session.steer")).toEqual([
    { method: "session.steer", params: { session_id: "live", text: "只看文档" } },
  ]);
  expect((await history()).messages.map((m) => m.text)).toEqual([
    "检查",
    "只看文档",
    "第一项完成",
    "下一项",
    "第二项完成",
  ]);
});
