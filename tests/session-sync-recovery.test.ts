import { writeFileSync } from "node:fs";
import { connect, createServer, type Socket } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, it } from "vitest";
import { HubDaemon } from "../apps/hub/src/daemon.ts";
import { HubStore } from "../apps/hub/src/store.ts";
import { MachineDaemon } from "../apps/machine/src/daemon.ts";
import { connectHub, enrollHub, type HubCredentials } from "../packages/client-core/src/hub.ts";
import { FileLocalStorage, LocalClient } from "../packages/client-core/src/index.ts";
import { cleanup, fixture, options } from "./session-sync-fixture.ts";

type Sync = Awaited<ReturnType<typeof fixture>>;
function record(scenario: string, metrics: Record<string, number>) {
  const prefix = process.env.KOTO_SYNC_RECOVERY;
  if (prefix) writeFileSync(`${prefix}-${scenario}.json`, `${JSON.stringify(metrics)}\n`);
}
const eventually = { timeout: 8000, interval: 20 };

// Throttle bytes below WebSocket framing, without interpreting or editing the stream.
async function slowRoute(credential: HubCredentials) {
  const sockets = new Set<Socket>();
  const cut = () => {
    for (const s of sockets) s.destroy();
  };
  const proxy = createServer((client) => {
    const hub = connect(Number(new URL(credential.hubUrl).port), "127.0.0.1");
    for (const socket of [client, hub]) {
      sockets.add(socket);
      socket.on("error", () => socket.destroy());
      socket.on("close", () => {
        sockets.delete(socket);
        client.destroy();
        hub.destroy();
      });
    }
    client.pipe(hub);
    void (async () => {
      for await (const data of hub) {
        const bytes: Buffer = data;
        for (let i = 0; i < bytes.length; i += 4096) {
          await delay(50);
          if (client.destroyed) return;
          client.write(bytes.subarray(i, i + 4096));
        }
      }
    })().catch(() => client.destroy());
  });
  await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  cleanup.push(() => {
    cut();
    proxy.close();
  });
  const address = proxy.address();
  if (!address || typeof address === "string") throw Error("missing proxy");
  const host = `127.0.0.1:${address.port}`;
  return {
    cut,
    credential: { ...credential, hubUrl: `http://${host}`, wsUrl: `ws://${host}/ws` },
  };
}

async function viewer(f: Sync, name: string, credential: HubCredentials) {
  const hub = await connectHub(credential, options);
  cleanup.push(() => hub.close());
  const storage = new FileLocalStorage(join(f.dir, name));
  const client = new LocalClient({ storage });
  cleanup.push(() => client.disconnect());
  await client.connect(await hub.openMachine(f.b.machineId));
  await client.requestSessions();
  if (!client.snapshot().session) await client.selectSession(f.streamId);
  return { hub, client };
}
async function start(f: Sync) {
  await f.b.local.request(
    "session.prompt",
    { sessionId: f.streamId, prompt: "recover" },
    crypto.randomUUID(),
  );
  await expect.poll(() => f.streams.has("recover"), eventually).toBe(true);
  const push = f.streams.get("recover");
  if (!push) throw Error("missing stream");
  return push;
}
function messages(client: LocalClient) {
  return client
    .snapshot()
    .events.filter((e) => e.event === "session.assistant_message")
    .map((e) => e.payload.text);
}
async function complete(f: Sync, expected: string, ...clients: LocalClient[]) {
  f.done.resolve();
  for (const client of clients) {
    await expect.poll(() => messages(client), eventually).toEqual([expected]);
    await expect.poll(() => client.snapshot().session?.status, eventually).toBe("idle");
    expect(client.snapshot().draft).toBeUndefined();
    const events = client.snapshot().events;
    expect(events.every((e, i) => !i || e.seq === Number(events[i - 1]?.seq) + 1)).toBe(true);
  }
  expect(new Set(clients.map((c) => c.snapshot().session?.sessionSeq)).size).toBe(1);
}
async function enroll(f: Sync) {
  return enrollHub(
    f.server.issueLocalEnrollCode({ role: "client" }).enrollUri,
    "secondary",
    options,
  );
}

it("keeps a fast Hub viewer live while another joins late on an 80 KiB/s link", {
  timeout: 20000,
}, async () => {
  const f = await fixture();
  const fast = await viewer(f, "fast", await enroll(f));
  const slow = await slowRoute(await enroll(f));
  const push = await start(f);
  const prefix = "起点🧑🏽‍💻";
  push(prefix);
  await expect.poll(() => fast.client.snapshot().draft?.text, eventually).toBe(prefix);
  const joining = viewer(f, "slow", slow.credential);
  push("加入时");
  const { client } = await joining;
  await expect.poll(() => client.snapshot().draft?.text, eventually).toBe(`${prefix}加入时`);
  const tail = "字".repeat(32000);
  const started = performance.now();
  push(tail);
  const expected = `${prefix}加入时${tail}`;
  await expect.poll(() => fast.client.snapshot().draft?.text === expected, eventually).toBe(true);
  expect(client.snapshot().draft?.text === expected).toBe(false);
  const fastMs = performance.now() - started;
  await f.b.local.request(
    "session.rename",
    { sessionId: f.streamId, title: "fast-update" },
    crypto.randomUUID(),
  );
  await expect.poll(() => fast.client.snapshot().session?.title, eventually).toBe("fast-update");
  expect(client.snapshot().draft?.text === expected).toBe(false);
  await expect.poll(() => client.snapshot().draft?.text === expected, eventually).toBe(true);
  const slowMs = performance.now() - started;
  await complete(f, expected, fast.client, client);
  record("limited", { fastMs, slowMs, bytes: Buffer.byteLength(tail) });
});

it.each(process.env.KOTO_SYNC_LONG ? [2000, 30000] : [2000])(
  "recovers from a %i ms TCP cut on another route with one final answer",
  { timeout: 50000 },
  async (ms) => {
    const f = await fixture();
    const credential = await enroll(f);
    const link = await slowRoute(credential);
    const { client } = await viewer(f, "switch", link.credential);
    const push = await start(f);
    push("before-");
    await expect.poll(() => client.snapshot().draft?.text, eventually).toBe("before-");
    link.cut();
    await expect.poll(() => client.snapshot().connected, eventually).toBe(false);
    expect(client.snapshot().draft?.text).toBe("before-");
    await expect(client.renameSession(f.streamId, "lost")).rejects.toThrow();
    push("during-");
    await delay(ms);
    const resumed = performance.now();
    const direct = await connectHub(credential, options);
    const directoryMs = performance.now() - resumed;
    cleanup.push(() => direct.close());
    await client.connect(await direct.openMachine(f.b.machineId));
    await expect.poll(() => client.snapshot().draft?.text, eventually).toBe("before-during-");
    const caughtUpMs = performance.now() - resumed;
    push("after");
    await expect.poll(() => client.snapshot().draft?.text, eventually).toBe("before-during-after");
    await complete(f, "before-during-after", client);
    record(`cut-${ms}`, { directoryMs, caughtUpMs });
  },
);

it("reconciles an offline viewer beyond the 500-event relay window", {
  timeout: 20000,
}, async () => {
  const f = await fixture();
  const fast = await viewer(f, "fast", await enroll(f));
  const credential = await enroll(f);
  const { hub, client } = await viewer(f, "late", credential);
  const push = await start(f);
  push("前");
  await expect.poll(() => client.snapshot().draft?.text, eventually).toBe("前");
  const before = client.snapshot().session?.sessionSeq ?? 0;
  hub.close();
  await expect.poll(() => client.snapshot().connected, eventually).toBe(false);
  for (let i = 0; i < 505; i++) {
    f.plans.get("recover")?.(i);
    if (i % 25 === 0) await delay(10);
  }
  await expect
    .poll(() => fast.client.snapshot().session?.sessionSeq, eventually)
    .toBeGreaterThan(before + 500);
  push("中");
  const restored = await connectHub(credential, options);
  cleanup.push(() => restored.close());
  await client.connect(await restored.openMachine(f.b.machineId));
  push("后");
  await expect.poll(() => client.snapshot().draft?.text, eventually).toBe("前中后");
  await complete(f, "前中后", fast.client, client);
});

it("rebuilds a running draft after Hub restart and directory epoch rotation", {
  timeout: 20000,
}, async () => {
  const f = await fixture();
  const credential = await enroll(f);
  const push = await start(f);
  push("before");
  const cb = f.callbacks.get("recover");
  if (!cb) throw Error("missing turn");
  cb.onToolCall({ toolCallId: "B", title: "B", status: "in_progress" });
  const { client } = await viewer(f, "restart", credential);
  await expect
    .poll(
      () => client.snapshot().order.map((item) => item.text ?? item.id.split(":").at(-1)),
      eventually,
    )
    .toEqual(["before", "B"]);
  await expect.poll(() => client.snapshot().draft?.text, eventually).toBe("before");
  await f.server.shutdown({ drainTimeoutMs: 1000 });
  const dataDir = join(f.dir, "hub");
  const store = new HubStore({ dbPath: join(dataDir, "hub.db") });
  const epoch = store.rotateEpoch();
  store.close();
  push("-offline");
  const server = new HubDaemon({
    dataDir,
    host: "127.0.0.1",
    port: Number(new URL(credential.hubUrl).port),
  });
  await server.start();
  cleanup.push(() => server.shutdown({ drainTimeoutMs: 1000 }));
  await expect
    .poll(() => server.getStore().getMachine(f.b.machineId)?.status, eventually)
    .toBe("online");
  await f.b.machine.waitForHubSynced(10000);
  const restored = await viewer(f, "restart", credential);
  expect(restored.hub.directory().epochId).toBe(epoch);
  await expect
    .poll(
      () => restored.client.snapshot().order.map((item) => item.text ?? item.id.split(":").at(-1)),
      eventually,
    )
    .toEqual(["before-offline", "B"]);
  cb.onToolCallUpdate({ toolCallId: "B", status: "completed" });
  push("-live");
  await expect
    .poll(() => restored.client.snapshot().draft?.text, eventually)
    .toBe("before-offline-live");
  await complete(f, "before-offline-live", restored.client);
});

it("revokes live and reconnect access without disconnecting the other viewer", async () => {
  const f = await fixture();
  const credential = await enroll(f);
  const { client } = await viewer(f, "revoked", credential);
  const parallel = await viewer(f, "parallel", credential);
  const push = await start(f);
  push("visible");
  await expect.poll(() => client.snapshot().draft?.text, eventually).toBe("visible");
  expect(f.server.getStore().revokeDevice(credential.deviceId)).toBe(true);
  await expect.poll(() => client.snapshot().connected, { timeout: 1500 }).toBe(false);
  await expect.poll(() => parallel.client.snapshot().connected, { timeout: 1500 }).toBe(false);
  push("-private");
  await expect(connectHub(credential, options)).rejects.toThrow();
  expect(client.snapshot().draft?.text).toBe("visible");
  expect(f.remote.connected).toBe(true);
});

it("retains committed messages once across Machine and Client restarts", {
  timeout: 20000,
}, async () => {
  const f = await fixture();
  const credential = await enroll(f);
  const initial = await viewer(f, "restart-client", credential);
  const push = await start(f);
  push("one answer");
  await complete(f, "one answer", initial.client);
  const before = initial.client.snapshot().session?.sessionSeq;
  initial.hub.close();
  await f.b.machine.shutdown({ drainTimeoutMs: 1000 });
  const baseDir = join(f.dir, "source");
  const replacement = new MachineDaemon({
    baseDir,
    port: 0,
    autoProbeHarnessesOnStart: false,
    shell: "/bin/sh",
    shellCapturer: async () => ({ HOME: baseDir }),
  });
  const discovery = await replacement.start();
  cleanup.push(() => replacement.shutdown({ drainTimeoutMs: 1000 }));
  expect(discovery.machineId).toBe(f.b.machineId);
  await replacement.waitForHubSynced(10000);
  const next = await viewer(f, "restart-client", credential);
  expect(messages(next.client)).toEqual(["one answer"]);
  expect(next.client.snapshot().session?.sessionSeq).toBeGreaterThanOrEqual(before ?? 0);
  await next.client.renameSession(f.streamId, "after-restart");
  await expect.poll(() => next.client.snapshot().session?.title, eventually).toBe("after-restart");
});

it.each(process.env.KOTO_SYNC_LONG ? [2000, 30000, "overflow"] : [2000, "overflow"])(
  "receives a committed answer once when the stream finished offline (%s)",
  { timeout: 50000 },
  async (scenario) => {
    const f = await fixture();
    const fast = await viewer(f, "fast", await enroll(f));
    const credential = await enroll(f);
    const { hub, client } = await viewer(f, "completed-offline", credential);
    const push = await start(f);
    push("draft");
    await expect.poll(() => client.snapshot().draft?.text, eventually).toBe("draft");
    const before = client.snapshot().session?.sessionSeq ?? 0;
    hub.close();
    await expect.poll(() => client.snapshot().connected, eventually).toBe(false);
    if (scenario === "overflow") {
      for (let i = 0; i < 505; i++) {
        f.plans.get("recover")?.(i);
        if (i % 25 === 0) await delay(10);
      }
      await expect
        .poll(() => fast.client.snapshot().session?.sessionSeq, eventually)
        .toBeGreaterThan(before + 500);
    }
    push("✅");
    f.done.resolve();
    await expect.poll(() => messages(fast.client), eventually).toEqual(["draft✅"]);
    if (typeof scenario === "number") await delay(scenario);
    const resumed = performance.now();
    const direct = await connectHub(credential, options);
    const directoryMs = performance.now() - resumed;
    cleanup.push(() => direct.close());
    await client.connect(await direct.openMachine(f.b.machineId));
    await complete(f, "draft✅", client, fast.client);
    record(`completed-${scenario}`, {
      directoryMs,
      verifiedMs: performance.now() - resumed,
      advanced: (client.snapshot().session?.sessionSeq ?? 0) - before,
    });
  },
);
