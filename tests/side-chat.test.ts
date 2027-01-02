import { join } from "node:path";
import { expect, it } from "vitest";
import { CodexHarnessAdapter } from "../apps/machine/src/harness/codex-adapter.ts";
import { FileLocalStorage, LocalClient, sideChats } from "../packages/client-core/src/index.ts";
import {
  sessionCreateResultSchema,
  sessionListResultSchema,
  sessionSnapshotSchema,
} from "../packages/protocol/src/index.ts";
import { fixture } from "./session-sync-fixture.ts";

async function setup() {
  const f = await fixture();
  const parentSessionId = f.streamId;
  const list = async () =>
    sessionListResultSchema.parse(await f.b.local.request("session.list", {})).sessions;
  const parent = (await list()).find((s) => s.sessionId === parentSessionId);
  if (!parent) throw Error("missing parent");
  const create = async (draftId: string) =>
    sessionCreateResultSchema.parse(
      await f.remote.request(
        "session.create",
        {
          projectId: parent.projectId,
          harnessId: "codex",
          sideChat: { parentSessionId, draftId },
          prompt: "side-question",
        },
        crypto.randomUUID(),
      ),
    );
  return { ...f, parent, list, create };
}
it("forks a live snapshot once across first-send retries, keeping inherited messages private", async () => {
  const f = await setup();
  await f.b.local.request(
    "session.prompt",
    { sessionId: f.streamId, prompt: "main" },
    crypto.randomUUID(),
  );
  await expect.poll(() => f.streams.has("main")).toBe(true);
  f.streams.get("main")?.("fresh-output");
  const [a, b] = await Promise.all([f.create("one"), f.create("one")]);
  expect(a.session.sideChat).toMatchObject({
    parentSessionId: f.streamId,
    draftId: "one",
    context: "limited",
  });
  expect(b.session.sessionId).toBe(a.session.sessionId);
  expect(a.session.harnessSessionId).not.toBe(f.parent.harnessSessionId);
  expect(a.session.cwd).toBe(f.b.project);
  await expect
    .poll(() => [...f.streams.keys()].find((k) => k.includes("side-question")))
    .toContain("fresh-output");
  const snapshot = sessionSnapshotSchema.parse(
    await f.b.local.request("session.snapshot", { sessionId: a.session.sessionId }),
  );
  expect(snapshot.recentEvents.filter((e) => e.event === "session.user_message")).toHaveLength(1);
  expect(JSON.stringify(snapshot.recentEvents)).not.toContain("fresh-output");
});

it("rechecks the parent permissions after a side turn has been queued", async () => {
  const f = await setup();
  const change = (runtimeMode: string) =>
    f.b.local.request(
      "session.strategy.update",
      { sessionId: f.streamId, runtimeMode },
      crypto.randomUUID(),
    );
  await change("full-access");
  const { session } = await f.create("queued");
  expect(session.runtimeMode).toBe("full-access");
  await expect.poll(() => f.streams.size).toBe(1);
  await f.remote.request(
    "session.prompt",
    { sessionId: session.sessionId, prompt: "queued", deliveryMode: "queue" },
    crypto.randomUUID(),
  );
  await change("approval-required");
  f.done.resolve();
  await expect.poll(() => f.streams.has("queued")).toBe(true);
  expect((await f.list()).find((s) => s.sessionId === session.sessionId)?.runtimeMode).toBe(
    "approval-required",
  );
});

it.each(["direct", "hub"])(
  "shares %s transport while each viewer independently follows or releases the branch",
  async (route) => {
    const f = await setup();
    const main = new LocalClient({ storage: new FileLocalStorage(join(f.dir, "reader")) });
    await main.connect(route === "hub" ? f.remote : f.b.local);
    await main.requestSessions();
    await main.selectSession(f.streamId);
    const open = () =>
      main.openSideChat(f.streamId, "abc", new FileLocalStorage(join(f.dir, "abc")));
    const [a, b] = await Promise.all([open(), open()]);
    expect(sideChats(main.snapshot().sessions, f.streamId)).toHaveLength(0);
    const created = await a.client.createSession({ prompt: "question" });
    a.release();
    await expect.poll(() => sideChats(main.snapshot().sessions, f.streamId).length).toBe(1);
    await expect.poll(() => f.streams.size).toBe(1);
    const send = [...f.streams.values()][0];
    if (!send) throw Error("missing stream");
    send("side");
    await expect.poll(() => b.client.snapshot().draft?.text).toBe("side");
    expect(main.snapshot().session?.sessionId).toBe(f.streamId);
    b.release();
    expect(b.client.snapshot().connected).toBe(false);
    expect(() => main.devService(f.streamId, "http://localhost:3000/", "unknown")).toThrow();
    expect(() =>
      main.devService(f.streamId, "http://localhost:3000/", created.sessionId),
    ).not.toThrow();
    send("-hidden");
    f.done.resolve();
    const c = await open();
    await expect
      .poll(() =>
        c.client
          .snapshot()
          .events.filter((e) => e.event === "session.assistant_message")
          .map((e) => e.payload.text),
      )
      .toEqual(["side-hidden"]);
    expect(c.client.snapshot().session?.sessionId).toEqual(created?.sessionId);
    c.release();
    expect(main.snapshot().connected).toBe(true);
  },
);
it("keeps side titles independent and applies lifecycle changes to the whole family", async () => {
  const f = await setup();
  const main = new LocalClient({ storage: new FileLocalStorage(join(f.dir, "reader")) });
  await main.connect(f.remote);
  await main.requestSessions();
  const a = await f.create("a");
  const b = await f.create("b");
  const command = (method: string, id = f.streamId, extra = {}) =>
    f.b.local.request(method, { sessionId: id, ...extra }, crypto.randomUUID());
  await expect(command("session.settle")).rejects.toThrow();
  expect((await f.list()).find((s) => s.sessionId === f.streamId)?.status).toBe("idle");
  f.done.resolve();
  const family = async () =>
    (await f.list()).filter((s) => s.sessionId === f.streamId || s.sideChat);
  await expect
    .poll(async () => (await family()).map((s) => s.status))
    .toEqual(["idle", "idle", "idle"]);
  await command("session.rename", a.session.sessionId, { title: "keep" });
  await command("session.rename", f.streamId, { title: "main" });
  await command("session.settle");
  expect((await family()).map((s) => s.status)).toEqual(["settled", "settled", "settled"]);
  await expect(f.create("other")).rejects.toThrow();
  await command("session.reopen");
  expect((await family()).find((s) => s.sessionId === a.session.sessionId)).toMatchObject({
    title: "keep",
    status: "idle",
  });
  await command("session.delete", b.session.sessionId);
  await expect(f.create("b")).rejects.toThrow();
  await expect.poll(() => sideChats(main.snapshot().sessions, f.streamId).length).toBe(1);
  await command("session.delete");
  expect(await family()).toHaveLength(0);
  await expect.poll(() => sideChats(main.snapshot().sessions, f.streamId).length).toBe(0);
});

it("uses a new native Codex thread bound to the source when available", async () => {
  const codex = new CodexHarnessAdapter({
    command: process.execPath,
    args: [join(import.meta.dirname, "../apps/machine/src/harness/fake-codex-server.mjs")],
  });
  const f = await fixture(undefined, undefined, codex);
  const parent = sessionSnapshotSchema.parse(
    await f.b.local.request("session.snapshot", { sessionId: f.streamId }),
  ).session;
  const result = sessionCreateResultSchema.parse(
    await f.remote.request(
      "session.create",
      {
        projectId: parent.projectId,
        sideChat: { parentSessionId: f.streamId, draftId: "native" },
        prompt: "native question",
      },
      crypto.randomUUID(),
    ),
  );
  expect(result.session.sideChat?.context).toBe("native");
  expect(result.session.harnessSessionId).toBe(`fork-of-${parent.harnessSessionId}`);
});
it("follows parent permissions on the next side turn and ignores independent mode overrides", async () => {
  const codex = new CodexHarnessAdapter({
    command: process.execPath,
    args: [join(import.meta.dirname, "../apps/machine/src/harness/fake-codex-server.mjs")],
  });
  const f = await fixture(undefined, undefined, codex);
  const main = new LocalClient({ storage: new FileLocalStorage(join(f.dir, "reader")) });
  await main.connect(f.remote);
  await main.requestSessions();
  await main.selectSession(f.streamId);
  const { client, release } = await main.openSideChat(f.streamId, "plan");
  const override = { interactionMode: "plan", runtimeMode: "full-access" } as const;
  const { sessionId } = await client.createSession({ prompt: "ECHO_RUNTIME", ...override });
  const replies = () =>
    client.snapshot().events.filter((e) => e.event === "session.assistant_message");
  await expect.poll(() => client.snapshot().session?.status, { timeout: 4000 }).toBe("idle");
  await expect
    .poll(() => replies().at(-1)?.payload.text, { timeout: 4000 })
    .toContain('"type":"readOnly"');
  await expect(client.updateStrategy({ sessionId, ...override })).rejects.toThrow("wrong_session");
  await expect(
    f.remote.request("session.strategy.update", { sessionId, ...override }, crypto.randomUUID()),
  ).resolves.toMatchObject({
    session: { interactionMode: "default", runtimeMode: "approval-required" },
  });

  await main.updateStrategy({ sessionId: f.streamId, runtimeMode: "full-access" });
  await f.remote.request(
    "session.prompt",
    { sessionId, prompt: "ECHO_RUNTIME again", interactionMode: "plan", runtimeMode: "auto" },
    crypto.randomUUID(),
  );
  await expect
    .poll(() => replies().at(-1)?.payload.text, { timeout: 4000 })
    .toContain('"type":"dangerFullAccess"');
  // The reply and the session snapshot arrive on separate updates.
  await expect
    .poll(() => client.snapshot().session, { timeout: 4000 })
    .toMatchObject({
      runtimeMode: "full-access",
      interactionMode: "default",
    });
  release();
}, 10000);

it("recovers a hidden first send without leaking an old receipt into another draft", async () => {
  const f = await setup();
  const main = new LocalClient({ storage: new FileLocalStorage(join(f.dir, "reader")) });
  const pending = Promise.withResolvers<void>();
  const releaseAck = Promise.withResolvers<void>();
  await main.connect({
    ...f.remote,
    async request(method, params, action) {
      const result = await f.remote.request(method, params, action);
      if (method === "session.create") {
        pending.resolve();
        await releaseAck.promise;
      }
      return result;
    },
  });
  await main.requestSessions();
  await main.selectSession(f.streamId);
  const storage = new FileLocalStorage(join(f.dir, "one"));
  const lease = await main.openSideChat(f.streamId, "first", storage);
  const sent = lease.client
    .createSession({ prompt: "confirmed while hidden" })
    .catch(() => undefined);
  await pending.promise;
  lease.release();
  releaseAck.resolve();
  await sent;
  await expect(main.openSideChat(f.streamId, "different", storage)).rejects.toThrow();
  const reopened = await main.openSideChat(f.streamId, "first", storage);
  expect(reopened.client.snapshot().session?.sideChat?.draftId).toBe("first");
  expect(
    reopened.client.snapshot().events.filter((e) => e.event === "session.user_message"),
  ).toHaveLength(1);
  expect(main.snapshot().session?.sessionId).toBe(f.streamId);
  reopened.release();
});

it("binds blank draft storage before any message is sent", async () => {
  const f = await setup();
  const main = new LocalClient({ storage: new FileLocalStorage(join(f.dir, "reader")) });
  await main.connect(f.remote);
  await main.requestSessions();
  const storage = new FileLocalStorage(join(f.dir, "one"));
  const lease = await main.openSideChat(f.streamId, "draft", storage);
  lease.client.saveDraft({ projectId: f.parent.projectId, prompt: "private draft" });
  lease.release();
  await expect(main.openSideChat(f.streamId, "other", storage)).rejects.toThrow();
  expect(sideChats(await f.list(), f.streamId)).toHaveLength(0);
});

it("keeps hidden approvals reachable and rejects a reply or stop on the parent", async () => {
  const f = await setup();
  const main = new LocalClient({ storage: new FileLocalStorage(join(f.dir, "reader")) });
  await main.connect(f.remote);
  await main.requestSessions();
  await main.selectSession(f.streamId);
  const open = () =>
    main.openSideChat(f.streamId, "request", new FileLocalStorage(join(f.dir, "approval")));
  const lease = await open();
  const { sessionId } = await lease.client.createSession({ prompt: "ask" });
  await expect.poll(() => f.callbacks.size).toBe(1);
  lease.release();
  const cb = [...f.callbacks.values()][0];
  const source = (await f.list()).find((s) => s.sessionId === sessionId);
  if (!cb?.onPermissionRequest || !source?.harnessSessionId) throw Error("missing harness");
  const decision = cb.onPermissionRequest({
    harnessSessionId: source.harnessSessionId,
    kind: "permission",
    title: "Tool",
    options: [{ optionId: "no", kind: "reject_once", name: "No" }],
  });
  await expect
    .poll(() => sideChats(main.snapshot().sessions, f.streamId)[0]?.pendingRuntimeRequestCount)
    .toBe(1);
  const { client, release } = await open();
  const request = client.snapshot().runtimeRequests[0];
  if (!request) throw Error("missing request");
  const { turnId, requestId } = request;
  const answer = { decision: "decline", sessionId, turnId, requestId } as const;
  await expect(main.respondRuntime(answer)).rejects.toThrow();
  await client.respondRuntime(answer);
  await decision;
  await expect(main.stopTurn({ sessionId, turnId })).rejects.toThrow();
  await client.stopTurn({ sessionId, turnId });
  await expect
    .poll(() => sideChats(main.snapshot().sessions, f.streamId)[0]?.activeTurnId)
    .toBeUndefined();
  release();
});
