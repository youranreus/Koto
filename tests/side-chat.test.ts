import { expect, it } from "vitest";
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
  const parent = (await list()).find((s) => s.sessionId === parentSessionId)!;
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
  f.streams.get("main")!("fresh-output");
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

import { join } from "node:path";
import { FileLocalStorage, LocalClient, sideChats } from "../packages/client-core/src/index.ts";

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
    const send = [...f.streams.values()][0]!;
    send("side");
    await expect.poll(() => b.client.snapshot().draft?.text).toBe("side");
    expect(main.snapshot().session?.sessionId).toBe(f.streamId);
    b.release();
    expect(b.client.snapshot().connected).toBe(false);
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
