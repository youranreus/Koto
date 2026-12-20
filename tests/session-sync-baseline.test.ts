import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, expect, it } from "vitest";
import { HubDaemon } from "../apps/hub/src/daemon.ts";
import { MachineDaemon } from "../apps/machine/src/daemon.ts";
import type { HarnessAdapter } from "../apps/machine/src/harness/adapter.ts";
import { createDefaultCodexCapabilities } from "../apps/machine/src/harness/codex-adapter.ts";
import { enrollMachineWithHub } from "../apps/machine/src/hub-credentials.ts";
import { connectHub, enrollHub } from "../packages/client-core/src/hub.ts";
import {
  connectLoopback,
  FileLocalStorage,
  LocalClient,
} from "../packages/client-core/src/index.ts";
import {
  codingSessionSchema,
  projectListResultSchema,
  sessionCreateResultSchema,
} from "../packages/protocol/src/index.ts";
import { LocalLoopbackAdapter } from "../packages/transport/src/index.ts";

const samples = Number(process.env.KOTO_SYNC_SAMPLES ?? 100);
const output = process.env.KOTO_SYNC_REPORT;
it.skipIf(!output).each(["idle", "loaded"])(
  "real Machine and Hub sync baseline %s",
  { timeout: 300000 },
  async (mode) => {
    const metrics = await measure(mode === "loaded");
    writeFileSync(`${output}-${mode}.json`, `${JSON.stringify(metrics, null, 2)}\n`);
    for (const entry of Object.values(metrics)) expect(entry.success).toBe(samples);
  },
);
const options = { allowInsecureLoopback: true };
const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const stop of cleanup.splice(0).reverse()) await stop();
});
async function setup() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "koto-hub-client-")));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const server = new HubDaemon({
    dataDir: join(dir, "hub"),
    host: "127.0.0.1",
    port: 0,
    drainTimeoutMs: 1000,
  });
  await server.start();
  cleanup.push(() => server.shutdown({ drainTimeoutMs: 1000 }));
  const enrollUri = server.issueLocalEnrollCode({ role: "client" }).enrollUri;
  return { dir, server, enrollUri };
}
async function attach(server: HubDaemon, dir: string, label: string, adapter?: HarnessAdapter) {
  const baseDir = join(dir, label);
  const { machineId } = await enrollMachineWithHub({
    baseDir,
    enrollUri: server.issueLocalEnrollCode({ role: "machine" }).enrollUri,
    deviceName: label,
  });
  const machine = new MachineDaemon({
    baseDir,
    port: 0,
    autoProbeHarnessesOnStart: false,
    shell: "/bin/sh",
    shellCapturer: async () => ({ HOME: baseDir }),
    ...(adapter ? { harnessAdapters: new Map([[adapter.harnessId, adapter]]) } : {}),
  });
  const discovery = await machine.start();
  cleanup.push(() => machine.shutdown({ drainTimeoutMs: 1000 }));
  await machine.waitForHubSynced(5000);
  const local = await connectLoopback(discovery);
  cleanup.push(() => local.close());
  const project = join(dir, `${label}-repo`);
  mkdirSync(project);
  await local.request("project.register", { rootPath: project }, crypto.randomUUID());
  return { machineId, machine, project, local, discovery };
}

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

async function fixture() {
  const { server, dir, enrollUri } = await setup();
  const credential = await enrollHub(enrollUri, "baseline", options);
  const done = Promise.withResolvers<void>();
  const streams = new Map<string, (chunk: string) => void>();
  const b = await attach(server, dir, "source", {
    harnessId: "codex",
    getDefaultCapabilities: createDefaultCodexCapabilities,
    async createSession() {
      return {
        harnessId: "codex",
        harnessSessionId: crypto.randomUUID(),
        capabilities: createDefaultCodexCapabilities(),
      };
    },
    async resumeSession() {
      throw Error("unexpected resume");
    },
    async prompt({ prompt }, cb) {
      streams.set(prompt, (text) => cb.onTextDelta(text));
      await done.promise;
      return { stopReason: "end_turn" };
    },
    async cancel() {
      done.resolve();
    },
    async unloadSession() {},
    isSessionLoaded() {
      return true;
    },
    async dispose() {
      done.resolve();
    },
  });
  cleanup.push(() => done.resolve());
  const projectId = projectListResultSchema.parse(await b.local.request("project.list", {}))
    .projects[0]?.projectId;
  async function create(title: string) {
    return sessionCreateResultSchema.parse(
      await b.local.request(
        "session.create",
        { projectId, title, harnessId: "codex" },
        crypto.randomUUID(),
      ),
    ).session.sessionId;
  }
  const statusId = await create("status");
  const streamId = await create("stream");
  const auth = await connectHub(credential, options);
  cleanup.push(() => auth.close());
  const remote = await auth.openMachine(b.machineId);
  return { b, credential, auth, remote, statusId, streamId, streams, create, dir };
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

async function measure(loaded: boolean) {
  expect(Number.isSafeInteger(samples) && samples > 0).toBe(true);
  const { b, credential, auth, remote, statusId, streamId, streams, create, dir } = await fixture();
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
  if (loaded) {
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
    const uploads = (async () => {
      while (running) {
        await b.local.uploadAttachment?.(payload);
        await delay(250);
      }
    })();
    cleanup.push(async () => {
      running = false;
      await uploads;
    });
  }
  const settleUp = series(),
    settleDown = series(),
    reopenUp = series(),
    reopenDown = series();
  const up = series(),
    down = series(),
    gap = series(),
    resume = series();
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
