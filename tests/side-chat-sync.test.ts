import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, it } from "vitest";
import {
  FileLocalStorage,
  LocalClient,
  type LocalConnection,
} from "../packages/client-core/src/index.ts";
import { fixture } from "./session-sync-fixture.ts";

function measure() {
  const active = new Set<string>();
  const bytes = new Map<string, number>();
  const observe = (id: string, value: unknown) =>
    bytes.set(id, (bytes.get(id) ?? 0) + Buffer.byteLength(JSON.stringify(value)));
  const wrap = (transport: LocalConnection): LocalConnection => ({
    ...transport,
    get connected() {
      return transport.connected;
    },
    subscribe: async (id, frame, snapshot, after) => {
      const token = crypto.randomUUID();
      const off = await transport.subscribe(
        id,
        (f) => {
          observe(id, f);
          frame(f);
        },
        (s) => {
          observe(id, s);
          snapshot(s);
        },
        after,
      );
      active.add(token);
      return () => {
        active.delete(token);
        off();
      };
    },
  });
  return { active, bytes, wrap };
}
const until = { timeout: 5000, interval: 10 };
it("restores three concurrent streams across reconnect and repeated Hub panel changes", async () => {
  const f = await fixture();
  const { active, bytes, wrap } = measure();
  const main = new LocalClient({ storage: new FileLocalStorage(join(f.dir, "reader")) });
  await main.connect(wrap(f.remote));
  await main.requestSessions();
  await main.selectSession(f.streamId);
  const open = (key: string) =>
    main.openSideChat(f.streamId, key, new FileLocalStorage(join(f.dir, key)));
  const metrics: Record<string, unknown> = {};
  const sample = async (label: string, run: () => Promise<void>) => {
    const cpu = process.cpuUsage();
    const heap = process.memoryUsage().heapUsed;
    const before = new Map(bytes);
    const time = performance.now();
    await run();
    const elapsed = performance.now() - time;
    const { system, user } = process.cpuUsage(cpu);
    metrics[label] = {
      ms: Math.round(elapsed),
      cpuMs: Math.round((system + user) / 1000),
      heapDeltaKiB: Math.round((process.memoryUsage().heapUsed - heap) / 1024),
      subscriptions: active.size,
      bytes: [...bytes].map(([id, n]) => n - (before.get(id) ?? 0)),
    };
  };
  await main.promptSession({ sessionId: f.streamId, prompt: "main" });
  await expect.poll(() => f.streams.has("main"), until).toBe(true);
  const push = (key: string, text: string) => {
    const stream = [...f.streams].find(([k]) => k.endsWith(key))?.[1];
    if (!stream) throw Error("missing stream");
    stream(text);
  };
  const marker = (key: string) => key.repeat(32768);
  await sample("baseline", async () => {
    push("main", marker("M"));
    await expect.poll(() => main.snapshot().draft?.text, until).toBe(marker("M"));
  });
  const a = await open("A");
  const aid = (await a.client.createSession({ prompt: "branch A" })).sessionId;
  const b = await open("B");
  const bid = (await b.client.createSession({ prompt: "branch B" })).sessionId;
  await expect.poll(() => f.streams.size, until).toBe(3);
  await sample("visible", async () => {
    for (const key of ["A", "B", "main"]) push(key, marker(key[0] ?? ""));
    await expect.poll(() => a.client.snapshot().draft?.text, until).toBe(marker("A"));
    await expect.poll(() => b.client.snapshot().draft?.text, until).toBe(marker("B"));
    await expect.poll(() => main.snapshot().draft?.text, until).toBe(marker("M") + marker("m"));
  });
  expect(active.size).toBe(3);
  main.disconnect();
  expect(active.size).toBe(0);
  push("A", "-offline");
  await main.connect(wrap(await f.auth.openMachine(f.b.machineId)));
  await expect.poll(() => a.client.snapshot().draft?.text, until).toBe(`${marker("A")}-offline`);
  await expect.poll(() => active.size, until).toBe(3);
  a.release();
  b.release();
  expect(active.size).toBe(1);
  const initial = [bytes.get(aid), bytes.get(bid)];
  await sample("hidden", async () => {
    push("A", marker("X"));
    push("B", marker("Y"));
    push("main", "-live");
    await expect.poll(() => main.snapshot().draft?.text.endsWith("-live"), until).toBe(true);
    await delay(200);
  });
  expect([bytes.get(aid), bytes.get(bid)]).toEqual(initial);
  for (let i = 0; i < 6; i++)
    await sample(`reopen${i}`, async () => {
      const key = i % 2 ? "A" : "B";
      const view = await open(key);
      expect(view.client.snapshot().draft?.text).toBe(
        key === "A" ? `${marker("A")}-offline${marker("X")}` : marker("B") + marker("Y"),
      );
      expect(active.size).toBe(2);
      view.release();
      expect(active.size).toBe(1);
    });
  main.disconnect();
  expect(active.size).toBe(0);
  if (process.env.KOTO_SIDE_METRICS)
    writeFileSync(process.env.KOTO_SIDE_METRICS, JSON.stringify(metrics));
}, 30000);
