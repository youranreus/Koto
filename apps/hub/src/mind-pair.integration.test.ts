import { once } from "node:events";
import { existsSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it, vi } from "vitest";
import WebSocket from "ws";
import { MindRelay } from "./mind-binding.ts";

vi.mock(import("node:fs"), async (original) => {
  const fs = await original();
  return { ...fs, renameSync: vi.fn(fs.renameSync) };
});
vi.mock("../../pa/src/hermes/adapter.ts", () => ({
  adapterInfo: { id: "demo", capabilities: [] },
  discover: async () => ({ control: { reloadPlugins() {} } }),
  openHermes: async () => ({ attach() {}, detach() {}, close() {} }),
}));
vi.mock("../../pa/src/hermes/context.ts", () => ({ syncPlugin() {} }));

it("keeps the active PA until credentials are saved and recovers a lost confirmation reply", async ({
  onTestFinished,
}) => {
  const home = mkdtempSync(join(tmpdir(), "pa-pair-"));
  vi.stubEnv("HOME", home);
  const db = new DatabaseSync(":memory:");
  const relay = new MindRelay(db, Date.now, () => {});
  const server = createServer();
  server.on("upgrade", relay.handleUpgrade.bind(relay));
  onTestFinished(() => {
    vi.restoreAllMocks();
    relay.close();
    server.close();
    db.close();
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  const url = `ws://127.0.0.1:${address.port}/mind`;
  const old = new WebSocket(url);
  await once(old, "open");
  old.send(
    JSON.stringify({ type: "pair", code: relay.issue().code, adapter: "old", capabilities: [] }),
  );
  const original = JSON.parse(String((await once(old, "message"))[0]));
  const { serve, readBinding } = await import("../../pa/src/connection.ts");
  const target = { url, base: home, profile: "new", code: relay.issue().code };
  const pending = join(home, ".koto-pa", "pending.json");
  vi.mocked(renameSync).mockImplementationOnce(() => {
    throw new Error("disk full");
  });
  await expect(serve(target)).rejects.toThrow("disk full");
  expect(relay.getStatus()).toMatchObject({ status: "online", bindingId: original.bindingId });
  const stale = new WebSocket(url);
  await once(stale, "open");
  stale.send(
    JSON.stringify({ type: "prepare", code: target.code, adapter: "demo", capabilities: [] }),
  );
  const prepared = JSON.parse(String((await once(stale, "message"))[0]));
  target.code = relay.issue().code;
  stale.send(JSON.stringify({ type: "confirm", token: prepared.token }));
  expect((await once(stale, "close"))[0]).toBe(4401);
  expect(relay.getStatus()).toMatchObject({ status: "online", bindingId: original.bindingId });
  db.exec(
    "CREATE TRIGGER fail_history BEFORE INSERT ON mind_history BEGIN SELECT RAISE(ABORT,'disk full'); END",
  );
  await expect(serve(target)).rejects.toThrow();
  expect(existsSync(pending)).toBe(false);
  expect(relay.getStatus()).toMatchObject({ status: "online", bindingId: original.bindingId });
  db.exec("DROP TRIGGER fail_history");
  const send = WebSocket.prototype.send;
  const spy = vi.spyOn(WebSocket.prototype, "send").mockImplementation(function (
    this: WebSocket,
    data,
  ) {
    if (JSON.parse(String(data)).type === "ready") {
      spy.mockRestore();
      this.terminate();
      return;
    }
    send.call(this, data, {});
  });
  const worker = serve(target);
  await once(old, "close");
  expect(existsSync(pending)).toBe(true);
  expect(readBinding()?.bindingId).toBe(relay.getStatus().bindingId);
  await vi.waitFor(() => expect(existsSync(pending)).toBe(false));
  const replacement = readBinding();
  if (!replacement) throw new Error("missing binding");
  relay.disconnect(replacement.bindingId);
  await worker;
});

it.for(["complete", "interrupted", "error", "unknown"])(
  "closes only pending sync questions on PA result %s",
  async (status, { onTestFinished }) => {
    const db = new DatabaseSync(":memory:");
    const relay = new MindRelay(db, Date.now, () => {});
    const server = createServer();
    server.on("upgrade", relay.handleUpgrade.bind(relay));
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no port");
    const pa = new WebSocket(`ws://127.0.0.1:${address.port}/mind`);
    onTestFinished(() => {
      pa.terminate();
      relay.close();
      server.close();
      db.close();
    });
    await once(pa, "open");
    pa.send(
      JSON.stringify({
        type: "pair",
        code: relay.issue().code,
        adapter: "demo",
        capabilities: ["questions"],
      }),
    );
    await once(pa, "message");
    const { sessionId } = relay.createMindSession().session;
    const { turnId } = relay.sendMindMessage({ sessionId, text: "start" });
    for (const requestId of ["answered", "sync", "async"]) {
      const mode = requestId === "async" ? "async" : "sync";
      pa.send(
        JSON.stringify({
          type: "question",
          sessionId,
          turnId,
          mode,
          requestId,
          eventId: requestId,
          group: { questions: [{ id: "choice", question: "Continue?" }], dismissible: true },
        }),
      );
    }
    await vi.waitFor(() => {
      const detail = relay.getMindSession({ sessionId });
      expect("activeMessages" in detail && detail.activeMessages).toHaveLength(3);
    });
    relay.sendMindMessage({
      sessionId,
      text: "skip",
      questionResponse: { requestId: "answered", decision: "decline", responsePayload: {} },
    });
    pa.send(
      JSON.stringify({
        type: "result",
        sessionId,
        turnId,
        eventId: "end",
        status,
        text: "done",
      }),
    );
    await vi.waitFor(() => expect(relay.getActiveTurnId(sessionId)).toBeUndefined());
    const statuses = (hub: MindRelay) =>
      hub
        .getMindSession({ sessionId })
        .messages.flatMap((m) => (m.questionRequest ? [m.questionRequest.status] : []));
    expect(statuses(relay)).toEqual(["resolved", "cancelled", "pending"]);

    // Recreate the stale history persisted by older Hubs.
    db.exec(`UPDATE mind_visible_messages SET message=json_set(message,'$.questionRequest.status','pending')
    WHERE role='question:sync'`);
    const reopened = new MindRelay(db, Date.now, () => {});
    expect(statuses(reopened)).toEqual(["resolved", "cancelled", "pending"]);
    reopened.close();
  },
);

it("keeps a paired assistant through a missed pong and drops a silent connector", async ({
  onTestFinished,
}) => {
  const db = new DatabaseSync(":memory:");
  const relay = new MindRelay(db, Date.now, () => {});
  const server = createServer();
  server.on("upgrade", relay.handleUpgrade.bind(relay));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw Error("no port");
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const peer = new WebSocket(`ws://127.0.0.1:${address.port}/mind`, { autoPong: false });
  onTestFinished(() => {
    peer.terminate();
    relay.close();
    server.close();
    db.close();
    vi.useRealTimers();
  });
  await once(peer, "open");
  peer.send(
    JSON.stringify({ type: "pair", code: relay.issue().code, adapter: "demo", capabilities: [] }),
  );
  await once(peer, "message");
  for (let i = 0; i < 2; i++) {
    const probe = once(peer, "ping");
    vi.advanceTimersByTime(15_000);
    await probe;
    expect(relay.getStatus().status).toBe("online");
  }
  const closed = once(peer, "close");
  vi.advanceTimersByTime(15_000);
  await closed;
  expect(relay.getStatus().status).toBe("offline");
});
