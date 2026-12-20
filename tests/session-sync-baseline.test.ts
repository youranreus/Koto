import { channel } from "node:diagnostics_channel";
import { renameSync, rmSync, writeFileSync } from "node:fs";
import { Socket } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, it } from "vitest";
import { connectHub, enrollHub } from "../packages/client-core/src/hub.ts";
import { FileLocalStorage, LocalClient } from "../packages/client-core/src/index.ts";
import { workspaceFiles } from "../packages/client-core/src/workspace-files.ts";
import {
  attachmentUploadResponseSchema,
  codingSessionSchema,
  sessionPromptResultSchema,
  sessionSnapshotSchema,
} from "../packages/protocol/src/index.ts";
import {
  createKotoError,
  KotoTransportError,
  LocalLoopbackAdapter,
} from "../packages/transport/src/index.ts";
import { cleanup, fixture, options } from "./session-sync-fixture.ts";
import { networkRoute } from "./session-sync-network.ts";
import { captureQueues } from "./session-sync-queues.ts";

const samples = Number(process.env.KOTO_SYNC_SAMPLES ?? 100);
const output = process.env.KOTO_SYNC_REPORT;
it.skipIf(!output).each(["idle", "loaded"])(
  "real Machine and Hub sync baseline %s",
  { timeout: 300000 },
  async (mode) => {
    const cpu = process.cpuUsage();
    const start = performance.now();
    let peakRSS = process.memoryUsage.rss();
    const timer = setInterval(() => {
      peakRSS = Math.max(peakRSS, process.memoryUsage.rss());
    }, 20);
    cleanup.push(() => clearInterval(timer));
    const metrics = await measure(mode === "loaded");
    const usage = process.cpuUsage(cpu);
    writeFileSync(
      `${output}-resources-${mode}.json`,
      JSON.stringify({ peakRSS, elapsedMs: performance.now() - start, ...usage }),
    );
    writeFileSync(`${output}-${mode}.json`, `${JSON.stringify(metrics, null, 2)}\n`);
    for (const entry of Object.values(metrics)) expect(entry.success).toBe(samples);
  },
);
function series() {
  const elapsed: number[] = [];
  let failures = 0,
    timeouts = 0;
  return {
    async observe(run: () => Promise<number>) {
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        const ms = await Promise.race([
          run(),
          new Promise<null>((resolve) => {
            timeout = setTimeout(() => resolve(null), 3000);
          }),
        ]);
        if (ms === null) timeouts++;
        else elapsed.push(ms);
      } catch {
        failures++;
      } finally {
        clearTimeout(timeout);
      }
    },
    report() {
      const sorted = [...elapsed].sort((a, b) => a - b);
      const percentile = (p: number) => sorted[Math.ceil(sorted.length * p) - 1] ?? null;
      return {
        success: sorted.length,
        failures,
        timeouts,
        p50: percentile(0.5),
        p95: percentile(0.95),
        max: percentile(1),
      };
    },
  };
}

it("stops the old Hub viewer including directory refreshes when the same session is reopened", async () => {
  const { b, remote, statusId } = await fixture();
  const old: string[] = [];
  const next: string[] = [];
  const off = await remote.subscribe(
    statusId,
    () => {},
    (s) => {
      old.push(s.session.title);
    },
  );
  cleanup.push(off);
  cleanup.push(
    await remote.subscribe(
      statusId,
      () => {},
      (s) => {
        next.push(s.session.title);
      },
    ),
  );
  await b.local.request(
    "session.rename",
    { sessionId: statusId, title: "new" },
    crypto.randomUUID(),
  );
  await expect.poll(() => next).toEqual(["status", "new"]);
  expect(old).toEqual(["status"]);
});

async function backgroundLoad(
  name: "sync" | "actions",
  { b, streams, create }: Pick<Awaited<ReturnType<typeof fixture>>, "b" | "streams" | "create">,
) {
  const prompt = async (sessionId: string, token: string) => {
    await b.local.request("session.prompt", { sessionId, prompt: token }, crypto.randomUUID());
    await expect.poll(() => streams.has(token)).toBe(true);
  };
  for (let n = 0; n < 9; n++) await prompt(await create(`load${n}`), `load${n}`);
  const interval = setInterval(() => {
    for (const [id, push] of streams) if (id !== "main") push("x".repeat(256));
  }, 55);
  cleanup.push(() => clearInterval(interval));
  const payload = {
    filename: "load.txt",
    source: "upload" as const,
    mimeType: "text/plain",
    bytes: new Uint8Array(1024 * 1024).fill(97),
  };
  let running = true;
  let uploaded = 0;
  const uploads = (async () => {
    while (running) {
      await b.local.uploadAttachment?.(payload);
      uploaded++;
      await delay(250);
    }
  })();
  cleanup.push(async () => {
    running = false;
    await uploads;
    const stats = b.machine.getHubAttachmentBridge()?.getStats();
    if (output)
      writeFileSync(`${output}-backup-${name}.json`, JSON.stringify({ uploaded, ...stats }));
    if (samples >= 100) expect(stats?.backedUpCount).toBeGreaterThan(0);
  });
}
async function measure(loaded: boolean) {
  expect(Number.isSafeInteger(samples) && samples > 0).toBe(true);
  const { b, credential, auth, remote, statusId, streamId, streams, create, dir } = await fixture(
    undefined,
    networkRoute("sync", loaded),
  );
  const direct = new LocalClient({ storage: new FileLocalStorage(join(dir, "direct")) });
  const viaHub = new LocalClient({ storage: new FileLocalStorage(join(dir, "hub-client")) });
  await direct.connect(b.local);
  await viaHub.connect(remote);
  await Promise.all([direct.requestSessions(), viaHub.requestSessions()]);
  await direct.selectSession(streamId);
  await viaHub.selectSession(streamId);
  const watch = await new LocalLoopbackAdapter({
    url: b.discovery.wsUrl,
    token: b.discovery.loopbackToken,
  }).connect();
  cleanup.push(() => watch.close());
  const mux = watch.createStreamMux();
  const { epochId } = b.discovery;
  await mux.subscribe({ id: crypto.randomUUID(), channel: "events", epochId, afterSeq: 0 });
  const prompt = async (sessionId: string, token: string) => {
    await b.local.request("session.prompt", { sessionId, prompt: token }, crypto.randomUUID());
    await expect.poll(() => streams.has(token)).toBe(true);
  };
  await prompt(streamId, "main");
  if (loaded) await backgroundLoad("sync", { b, streams, create });
  const settleUp = series(),
    settleDown = series(),
    reopenUp = series(),
    reopenDown = series();
  const up = series(),
    down = series(),
    gap = series(),
    resume = series();
  const queues = process.env.KOTO_SYNC_QUEUES === "1" ? captureQueues() : undefined;
  if (queues) cleanup.push(queues.stop);
  for (let i = 0; i < samples; i++) {
    for (const [sender, metric, method, status] of [
      [b.local, up, "rename", null],
      [remote, down, "rename", null],
      [b.local, settleUp, "settle", "settled"],
      [remote, reopenDown, "reopen", "idle"],
      [remote, settleDown, "settle", "settled"],
      [b.local, reopenUp, "reopen", "idle"],
    ] as const) {
      const title = (metric === up ? "up" : "down") + i;
      const matches = (s: { sessionId: string; title?: string; status: string }) =>
        s.sessionId === statusId && (status === null ? s.title === title : s.status === status);
      const event = Promise.withResolvers<number>();
      const off =
        sender === b.local
          ? auth.onDirectory((d) => {
              if (d.sessions?.some(matches)) event.resolve(performance.now());
            })
          : mux.onEvent((f) => {
              if (f.event !== "session.updated") return;
              const session = codingSessionSchema.parse(f.payload.session);
              if (matches(session)) event.resolve(performance.now());
            });
      await metric.observe(async () => {
        const start = performance.now();
        await sender.request(
          `session.${method}`,
          { sessionId: statusId, ...(status === null ? { title } : {}) },
          crypto.randomUUID(),
        );
        return (await event.promise) - start;
      });
      off();
    }
    const listeners: (() => void)[] = [];
    function cursor(client: LocalClient) {
      const hit = Promise.withResolvers<number>();
      listeners.push(
        client.subscribe((s) => {
          if ((s.draft?.text.length ?? 0) > i) hit.resolve(performance.now());
        }),
      );
      return hit.promise;
    }
    await gap.observe(async () => {
      const pair = Promise.all([cursor(direct), cursor(viaHub)]);
      streams.get("main")?.("a");
      const [a, b] = await pair;
      return Math.abs(a - b);
    });
    for (const stop of listeners) stop();
    await resume.observe(async () => {
      const start = performance.now();
      const fresh = await connectHub(credential, options);
      try {
        expect(fresh.directory().sessions?.find((s) => s.sessionId === statusId)?.title).toBe(
          `down${i}`,
        );
        return performance.now() - start;
      } finally {
        fresh.close();
      }
    });
  }
  queues?.write(`${output}-queues-${loaded ? "loaded" : "idle"}.json`);
  return {
    localToHub: up.report(),
    settleUp: settleUp.report(),
    settleDown: settleDown.report(),
    reopenUp: reopenUp.report(),
    reopenDown: reopenDown.report(),
    hubToLocal: down.report(),
    draftSkew: gap.report(),
    directoryReconnect: resume.report(),
  };
}

it("serves current text from the Hub even when no viewer was present at turn start", async () => {
  const { b, remote, streamId, streams } = await fixture();
  await b.local.request(
    "session.prompt",
    { sessionId: streamId, prompt: "unwatched" },
    crypto.randomUUID(),
  );
  await expect.poll(() => streams.has("unwatched")).toBe(true);
  streams.get("unwatched")?.("第一段");
  const read = () => remote.request("session.snapshot", { sessionId: streamId });
  await expect
    .poll(read)
    .toMatchObject({ source: "activeReplica", draftSnapshot: { text: "第一段" } });
  streams.get("unwatched")?.("🙂");
  await expect
    .poll(read)
    .toMatchObject({ source: "activeReplica", draftSnapshot: { text: "第一段🙂" } });
});

it("confirms an optimistic list edit and keeps the newer remote title over its delayed reply", async () => {
  const { b, remote, statusId, dir } = await fixture();
  const localClient = new LocalClient({ storage: new FileLocalStorage(join(dir, "direct")) });
  const hubClient = new LocalClient({ storage: new FileLocalStorage(join(dir, "hub-client")) });
  const release = Promise.withResolvers<void>();
  cleanup.push(() => release.resolve());
  await localClient.connect({
    ...b.local,
    request: async (...args) => {
      const result = await b.local.request(...args);
      if (args[0] === "session.rename") await release.promise;
      return result;
    },
  });
  await hubClient.connect(remote);
  await Promise.all([localClient.requestSessions(), hubClient.requestSessions()]);
  const row = (client: LocalClient) =>
    client.sessionDirectory().sessions.find((s) => s.sessionId === statusId);
  const pending = localClient.renameSession(statusId, "first");
  expect(row(localClient)?.title).toBe("first");
  await expect.poll(() => row(hubClient)?.title).toBe("first");
  await hubClient.renameSession(statusId, "second");
  await expect.poll(() => row(localClient)?.title).toBe("second");
  release.resolve();
  await pending;
  expect(row(localClient)?.title).toBe("second");
  await hubClient.settleSession(statusId);
  await expect.poll(() => row(localClient)?.status).toBe("settled");
  await localClient.reopenSession(statusId);
  await expect.poll(() => row(hubClient)?.status).toBe("idle");
  remote.close();
  await expect(hubClient.settleSession(statusId)).rejects.toThrow();
  expect(row(hubClient)?.status).toBe("idle");
});

it("shares monotone read progress with a second Client excluding local Machine events", async () => {
  const { b, auth, server, streamId, streams, done } = await fixture();
  const second = await connectHub(
    await enrollHub(server.issueLocalEnrollCode({ role: "client" }).enrollUri, "reader", options),
    { ...options, excludeMachineIds: [b.machineId] },
  );
  cleanup.push(() => second.close());
  const seen: unknown[] = [];
  const sequences = new Set<number>();
  const off = second.services?.onEvent((frame) => {
    if (frame.event === "read.updated" && !sequences.has(frame.seq)) {
      sequences.add(frame.seq);
      seen.push(frame.payload);
    }
  });
  if (off) cleanup.push(off);
  await b.local.request(
    "session.prompt",
    { sessionId: streamId, prompt: "read" },
    crypto.randomUUID(),
  );
  await expect.poll(() => streams.has("read")).toBe(true);
  streams.get("read")?.("reply");
  done.resolve();
  await expect.poll(() => seen.length).toBe(1);
  const latest = seen[0] as { completedSeq: number };
  const key = { machineId: b.machineId, epochId: b.discovery.epochId, sessionId: streamId };
  const advance = (seq: number) =>
    auth.services?.request("read.advance", { ...key, seq }, crypto.randomUUID());
  await advance(latest.completedSeq);
  await expect.poll(() => seen.at(-1)).toMatchObject({ ...key, readSeq: latest.completedSeq });
  await advance(latest.completedSeq - 1);
  await expect(advance(latest.completedSeq + 1)).rejects.toThrow();
  expect(await second.services?.request("read.list", {})).toMatchObject({
    items: [{ ...key, readSeq: latest.completedSeq }],
  });
  expect(seen).toHaveLength(2);
});

it("retries timed-out renames once under the original action and rolls back a rejected edit", async () => {
  const { b, statusId, dir } = await fixture();
  const client = new LocalClient({ storage: new FileLocalStorage(join(dir, "direct")) });
  const ids: string[] = [];
  await client.connect({
    ...b.local,
    request: async (...args) => {
      if (args[0] === "session.settle")
        throw new KotoTransportError(createKotoError("conflict", "busy", false));
      const r = await b.local.request(...args);
      if (args[0] === "session.rename" && args[2]) {
        ids.push(args[2]);
        if (ids.length === 1)
          throw new KotoTransportError(createKotoError("timeout", "timeout", true));
      }
      return r;
    },
  });
  await client.requestSessions();
  await client.renameSession(statusId, "retry");
  expect(ids).toHaveLength(2);
  expect(ids[0]).toBe(ids[1]);
  const settle = client.settleSession(statusId);
  const row = () => client.snapshot().sessions.find((s) => s.sessionId === statusId);
  expect(row()?.status).toBe("settled");
  await expect(settle).rejects.toMatchObject({ code: "conflict" });
  expect(row()).toMatchObject({ title: "retry", status: "idle" });
});

it("does not let another Client overtake an accepted attachment prompt or settle it during fetch", async () => {
  const held = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const { b, remote, statusId, streams } = await fixture(async (input, init) => {
    held.resolve();
    await release.promise;
    return fetch(input, init);
  });
  cleanup.push(() => release.resolve());
  const receipt = attachmentUploadResponseSchema.parse(
    await remote.uploadText?.("hello", "note.txt"),
  );
  const first = remote.request(
    "session.prompt",
    { sessionId: statusId, prompt: "first", attachmentIds: [receipt.attachment.attachmentId] },
    crypto.randomUUID(),
  );
  await held.promise;
  const second = b.local.request(
    "session.prompt",
    { sessionId: statusId, prompt: "second" },
    crypto.randomUUID(),
  );
  const settle = await b.local
    .request("session.settle", { sessionId: statusId }, crypto.randomUUID())
    .catch((e: unknown) => e);
  release.resolve();
  const results = await Promise.all([first, second]);
  expect(settle).toMatchObject({ code: "conflict" });
  expect(results.map((x) => sessionPromptResultSchema.parse(x).queued)).toEqual([false, true]);
  await expect.poll(() => streams.has("first")).toBe(true);
  expect(streams.has("second")).toBe(false);
});

it("permits only the first approval and a late stop never cancels the next turn", async () => {
  const { b, remote, statusId } = await fixture();
  const send = (prompt: string) =>
    b.local
      .request("session.prompt", { sessionId: statusId, prompt }, crypto.randomUUID())
      .then((v) => sessionPromptResultSchema.parse(v).turn.turnId);
  const snapshot = async () =>
    sessionSnapshotSchema.parse(await b.local.request("session.snapshot", { sessionId: statusId }));
  const previous = await send("permission");
  await expect.poll(async () => (await snapshot()).pendingRuntimeRequests.length).toBe(1);
  const requestId = (await snapshot()).pendingRuntimeRequests[0]?.requestId;
  const answers = await Promise.allSettled(
    [remote, b.local].map((peer, i) =>
      peer.request(
        "session.runtime_request.respond",
        { sessionId: statusId, requestId, decision: i ? "accept" : "decline" },
        crypto.randomUUID(),
      ),
    ),
  );
  expect(answers.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  await expect.poll(async () => (await snapshot()).session.status).toBe("idle");
  const current = await send("next");
  await expect(
    remote.request(
      "session.cancel",
      { sessionId: statusId, turnId: previous },
      crypto.randomUUID(),
    ),
  ).resolves.toMatchObject({ cancelled: false });
  expect((await snapshot()).session.activeTurnId).toBe(current);
});

it.skipIf(!output).each(["idle", "loaded"])(
  "measures two-way approval and turn-specific stop across Clients %s",
  { timeout: 300000 },
  async (mode) => {
    const { b, remote, create, streams } = await fixture(
      undefined,
      networkRoute("actions", mode === "loaded"),
    );
    if (mode === "loaded") await backgroundLoad("actions", { b, streams, create });
    const results = {
      approvalUp: series(),
      approvalDown: series(),
      stopUp: series(),
      stopDown: series(),
    };
    for (let block = 0; block < samples; block += 10) {
      const sessionId = await create("runtime");
      await expect
        .poll(
          async () =>
            sessionSnapshotSchema.parse(await remote.request("session.snapshot", { sessionId }))
              .session.sessionId,
        )
        .toBe(sessionId);
      for (const [sender, receiver, approval, stop] of [
        [b.local, remote, results.approvalUp, results.stopUp],
        [remote, b.local, results.approvalDown, results.stopDown],
      ] as const) {
        let onEvent: ((event: string, turn: unknown) => void) | undefined;
        let seen = 0;
        function receive(frame: { seq: number; event: string; payload: { turnId?: unknown } }) {
          if (frame.seq <= seen) return;
          seen = frame.seq;
          onEvent?.(frame.event, frame.payload.turnId);
        }
        const unsubscribe = await receiver.subscribe(
          sessionId,
          (frame) => {
            if (frame.type === "event") receive(frame);
          },
          (snapshot) => snapshot.recentEvents.forEach(receive),
        );
        try {
          for (let i = block; i < Math.min(block + 10, samples); i++) {
            for (const metric of [approval, stop]) {
              const opened = Promise.withResolvers<void>();
              const closed = Promise.withResolvers<void>();
              const observed = Promise.withResolvers<number>();
              let turnId: string | undefined;
              onEvent = (event, turn) => {
                if (event === "session.runtime_request.created") opened.resolve();
                if (!turnId || turn !== turnId) return;
                if (
                  event ===
                  (metric === approval
                    ? "session.runtime_request.resolved"
                    : "session.turn.cancelled")
                )
                  observed.resolve(performance.now());
                if (event === "session.turn.completed" || event === "session.turn.cancelled")
                  closed.resolve();
              };
              turnId = sessionPromptResultSchema.parse(
                await sender.request(
                  "session.prompt",
                  { sessionId, prompt: "permission" },
                  crypto.randomUUID(),
                ),
              ).turn.turnId;
              await eventWithin(opened.promise, "created", receiver.connected);
              const req = sessionSnapshotSchema.parse(
                await b.local.request("session.snapshot", { sessionId }),
              ).pendingRuntimeRequests[0];
              if (!req) throw Error("missing approval");
              await metric.observe(async () => {
                const start = performance.now();
                if (metric === approval)
                  await sender.request(
                    "session.runtime_request.respond",
                    { sessionId, requestId: req.requestId, decision: "decline" },
                    crypto.randomUUID(),
                  );
                else
                  await sender.request(
                    "session.cancel",
                    { sessionId, turnId },
                    crypto.randomUUID(),
                  );
                return (await observed.promise) - start;
              });
              await eventWithin(closed.promise, "closed", receiver.connected);
            }
          }
        } finally {
          unsubscribe();
        }
      }
    }
    const report = Object.fromEntries(
      Object.entries(results).map(([name, result]) => [name, result.report()]),
    );
    writeFileSync(
      `${output}-actions${mode === "loaded" ? "-loaded" : ""}.json`,
      `${JSON.stringify(report, null, 2)}\n`,
    );
    for (const entry of Object.values(report)) expect(entry.success).toBe(samples);
  },
);

it("shows the latest cached draft immediately when returning to a recent remote session", async () => {
  const { remote, streamId, statusId, streams, dir, b } = await fixture();
  const client = new LocalClient({ storage: new FileLocalStorage(join(dir, "recent")) });
  await client.connect(remote);
  await client.requestSessions();
  await client.selectSession(streamId);
  await b.local.request(
    "session.prompt",
    { sessionId: streamId, prompt: "recent" },
    crypto.randomUUID(),
  );
  await expect.poll(() => streams.has("recent")).toBe(true);
  streams.get("recent")?.("第一段");
  await expect.poll(() => client.snapshot().draft?.text).toBe("第一段");
  await client.selectSession(statusId);
  streams.get("recent")?.("第二段");
  await delay(150);
  const opening = client.selectSession(streamId);
  const cached = client.snapshot().draft?.text;
  await opening;
  expect(cached).toBe("第一段第二段");
});

it("workspace notifications through the Hub carry no bodies and never mix file versions", async () => {
  const { b, remote, statusId } = await fixture();
  const session = sessionSnapshotSchema.parse(
    await b.local.request("session.snapshot", { sessionId: statusId }),
  ).session;
  const desktop = workspaceFiles(b.local, session, () => {});
  const phone = workspaceFiles(remote, session, () => {});
  const path = join(b.project, "open.txt");
  writeFileSync(path, "x".repeat(600000));
  writeFileSync(join(b.project, "private.txt"), "unrequested file contents");
  const pending = phone.watch();
  const revision = await phone.revision("open.txt");
  expect(revision).toBe(await desktop.revision("open.txt"));
  let chunks = 0;
  await expect(
    phone.readInto("open.txt", { revision }, async () => {
      chunks++;
      writeFileSync(path, "edited");
    }),
  ).rejects.toMatchObject({ kotoError: { code: "conflict" } });
  expect(chunks).toBe(1);
  await pending;
  expect(await phone.read("open.txt")).toMatchObject({ text: "edited" });
  renameSync(path, join(b.project, "moved.txt"));
  await expect(phone.revision("open.txt")).rejects.toMatchObject({
    kotoError: { code: "not_found" },
  });
  expect((await phone.list()).entries).toEqual([
    { name: "moved.txt", directory: false },
    { name: "private.txt", directory: false },
  ]);
  rmSync(join(b.project, "moved.txt"));
  expect((await desktop.list()).entries).toEqual([{ name: "private.txt", directory: false }]);
});

it.skipIf(!output)(
  "measures unwatched Machine uplink without logging payloads",
  { timeout: 30000 },
  async () => {
    const sockets = new Set<Socket>();
    const created = channel("net.client.socket");
    const record = (value: unknown) => {
      if (value && typeof value === "object" && "socket" in value && value.socket instanceof Socket)
        sockets.add(value.socket);
    };
    created.subscribe(record);
    cleanup.push(() => created.unsubscribe(record));
    const { b, streams, streamId, auth, server } = await fixture();
    auth.close();
    await b.local.request(
      "session.prompt",
      { sessionId: streamId, prompt: "traffic" },
      crypto.randomUUID(),
    );
    await expect.poll(() => streams.has("traffic")).toBe(true);
    await delay(250);
    const connections = [...sockets].filter(
      (s) => !s.destroyed && s.remotePort === server.getListenInfo()?.port,
    );
    const bytes = () => connections.reduce((total, s) => total + s.bytesWritten, 0);
    const before = bytes();
    const start = performance.now();
    for (let i = 0; i < 100; i++) {
      streams.get("traffic")?.("a".repeat(256));
      await delay(55);
    }
    await delay(100);
    const uplink = bytes() - before;
    writeFileSync(
      `${output}-uplink.json`,
      JSON.stringify({
        uplink,
        connections: connections.length,
        elapsedMs: performance.now() - start,
      }),
    );
    expect(uplink).toBeGreaterThan(0);
  },
);

it("does not create an unread reply for an empty completed turn", async () => {
  const { b, auth, streamId, streams, done } = await fixture();
  await b.local.request(
    "session.prompt",
    { sessionId: streamId, prompt: "empty" },
    crypto.randomUUID(),
  );
  await expect.poll(() => streams.has("empty")).toBe(true);
  await expect
    .poll(() => auth.directory().sessions?.find((s) => s.sessionId === streamId)?.activeTurnId)
    .toBeTruthy();
  done.resolve();
  await expect
    .poll(() => auth.directory().sessions?.find((s) => s.sessionId === streamId)?.status)
    .toBe("idle");
  await b.machine.waitForHubSynced(5000);
  expect(await auth.services?.request("read.list", {})).toMatchObject({ items: [] });
});

async function eventWithin(promise: Promise<void>, name: string, connected: boolean) {
  const abort = new AbortController();
  try {
    await Promise.race([
      promise,
      delay(5000, undefined, { signal: abort.signal }).then(() => {
        throw Error(`missing ${name}, connected=${connected}`);
      }),
    ]);
  } finally {
    abort.abort();
  }
}

it("finishes queued backups after generation ends without delaying the live draft", {
  timeout: 15000,
}, async () => {
  const { b, remote, streamId, streams, done } = await fixture();
  await b.local.request(
    "session.prompt",
    { sessionId: streamId, prompt: "drain" },
    crypto.randomUUID(),
  );
  await expect.poll(() => streams.has("drain")).toBe(true);
  for (let i = 0; i < 4; i++) {
    await b.local.uploadAttachment?.({
      filename: `queue-${i}.txt`,
      source: "upload",
      mimeType: "text/plain",
      bytes: new Uint8Array(1024 * 1024).fill(97 + i),
    });
  }
  const stats = () => b.machine.getHubAttachmentBridge()?.getStats();
  streams.get("drain")?.("生成未受阻");
  await expect
    .poll(() => remote.request("session.snapshot", { sessionId: streamId }))
    .toMatchObject({ draftSnapshot: { text: "生成未受阻" } });
  expect(stats()?.backedUpCount).toBeLessThan(4);
  done.resolve();
  await expect
    .poll(stats, { timeout: 10000 })
    .toMatchObject({ backedUpCount: 4, backupFailures: 0 });
});

it.each(["direct", "hub"])(
  "stops a streaming turn from %s without stopping another session",
  async (side) => {
    const { b, remote, streamId, statusId, streams, dir } = await fixture();
    const clients = await Promise.all(
      [b.local, remote].map(async (connection, index) => {
        const client = new LocalClient({
          storage: new FileLocalStorage(join(dir, `stop-${index}`)),
        });
        cleanup.push(() => client.disconnect());
        await client.connect(connection);
        await client.requestSessions();
        await client.selectSession(streamId);
        return client;
      }),
    );
    const start = async (sessionId: string, prompt: string) => {
      const result = await b.local.request(
        "session.prompt",
        { sessionId, prompt },
        crypto.randomUUID(),
      );
      await expect.poll(() => streams.has(prompt)).toBe(true);
      return sessionPromptResultSchema.parse(result).turn.turnId;
    };
    const other = await start(statusId, "other");
    const turnId = await start(streamId, "stop");
    streams.get("stop")?.("保留这段👩🏽‍💻");
    for (const client of clients)
      await expect.poll(() => client.snapshot().draft?.text).toBe("保留这段👩🏽‍💻");
    const sender = clients[side === "hub" ? 1 : 0];
    if (!sender) throw Error("missing sender");
    await sender.stopTurn({ sessionId: streamId, turnId });
    for (const client of clients) {
      await expect.poll(() => client.snapshot().session?.status).toBe("idle");
      const { events, draft } = client.snapshot();
      expect(draft).toBeUndefined();
      expect(events.filter((e) => e.event === "session.turn.cancelled")).toHaveLength(1);
      expect(
        events.filter((e) => e.event === "session.assistant_message").map((e) => e.payload.text),
      ).toEqual(["保留这段👩🏽‍💻"]);
    }
    await Promise.all(clients.map((client) => client.selectSession(statusId)));
    streams.get("other")?.("还在生成");
    for (const client of clients) {
      await expect.poll(() => client.snapshot().draft?.text).toBe("还在生成");
      expect(client.snapshot().session?.activeTurnId).toBe(other);
    }
  },
);
