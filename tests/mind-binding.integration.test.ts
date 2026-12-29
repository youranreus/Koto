import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { HubDaemon } from "../apps/hub/src/daemon.ts";
import { connectHub, enrollHub } from "../packages/client-core/src/index.ts";
import {
  mindBindingPairResultSchema,
  mindSessionSendResultSchema,
} from "../packages/protocol/src/index.ts";

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const stop of cleanup.splice(0).reverse()) await stop();
});
async function setup() {
  const dataDir = mkdtempSync(join(tmpdir(), "mind-"));
  cleanup.push(() => rmSync(dataDir, { recursive: true, force: true }));
  const hub = new HubDaemon({ dataDir, host: "127.0.0.1", port: 0 });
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
    const next = () =>
      new Promise<Record<string, string>>((resolve) => {
        ws.onmessage = (e) => resolve(JSON.parse(e.data));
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
  return { open, connect, hub };
}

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
