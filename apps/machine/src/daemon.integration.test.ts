import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type DaemonDiscoveryInfo,
  daemonDiscoveryInfoSchema,
  type EventFrame,
  type MachineDirectorySnapshot,
  type ProjectListResult,
  type ProjectRegisterResult,
  type ProjectRemoveResult,
  type ResFrame,
  resyncRequiredPayloadSchema,
} from "@koto/protocol";
import {
  EVENTS_CHANNEL,
  isKotoTransportError,
  LocalLoopbackAdapter,
  type StreamMux,
  type TransportConnection,
} from "@koto/transport";
import { afterEach, describe, expect, it } from "vitest";
import { MachineDaemon } from "./daemon.ts";
import { KOTO_EXIT_CODE_LOCK_OR_CONFIG } from "./paths.ts";

const tempDirs: string[] = [];
const activeDaemons: MachineDaemon[] = [];
const activeConnections: TransportConnection[] = [];

const currentDir = dirname(fileURLToPath(import.meta.url));
const cliPath = resolve(currentDir, "cli.ts");

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createGitRepo(prefix: string, remoteUrl: string): string {
  const repoDir = makeTempDir(prefix);
  execFileSync("git", ["init", "-b", "main"], { cwd: repoDir, stdio: "ignore" });
  execFileSync("git", ["remote", "add", "origin", remoteUrl], { cwd: repoDir, stdio: "ignore" });
  return repoDir;
}

interface ConnectedClient {
  readonly conn: TransportConnection;
  readonly mux: StreamMux;
  close(): void;
}

async function connectClient(discovery: DaemonDiscoveryInfo): Promise<ConnectedClient> {
  const adapter = new LocalLoopbackAdapter({
    url: discovery.wsUrl,
    token: discovery.loopbackToken,
  });
  const conn = await adapter.connect();
  const mux = conn.createStreamMux();
  activeConnections.push(conn);
  return {
    conn,
    mux,
    close: () => conn.close(),
  };
}

function waitForSubResponse(client: ConnectedClient, subId: string): Promise<ResFrame> {
  return new Promise<ResFrame>((resolveRes, rejectRes) => {
    const timer = setTimeout(() => {
      off();
      rejectRes(new Error(`Timed out waiting for sub response ${subId}`));
    }, 5_000);
    const off = client.mux.onControlFrame((frame) => {
      if (frame.type === "res" && frame.id === subId) {
        clearTimeout(timer);
        off();
        resolveRes(frame);
      }
    });
  });
}

function collectEvents(
  client: ConnectedClient,
  count: number,
  timeoutMs = 5_000,
): Promise<EventFrame[]> {
  return new Promise<EventFrame[]>((resolveEvents, rejectEvents) => {
    const received: EventFrame[] = [];
    const timer = setTimeout(() => {
      off();
      rejectEvents(
        new Error(`Timed out waiting for ${count} events (received ${received.length})`),
      );
    }, timeoutMs);
    const off = client.mux.onChannelEvent(EVENTS_CHANNEL, (frame) => {
      received.push(frame);
      if (received.length >= count) {
        clearTimeout(timer);
        off();
        resolveEvents(received);
      }
    });
  });
}

afterEach(async () => {
  for (const conn of activeConnections.splice(0)) {
    conn.close();
  }
  for (const daemon of activeDaemons.splice(0)) {
    await daemon.shutdown({ drainTimeoutMs: 1_000 });
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("MachineDaemon end-to-end loopback & lifecycle", () => {
  it("runs full Project register/list/remove flow over real LocalLoopbackAdapter and enforces read-only config ceiling", async () => {
    const home = makeTempDir("koto-e2e-home-");
    const repoDir = createGitRepo("koto-e2e-repo-", "git@github.com:youranreus/Koto.git");

    const daemon = new MachineDaemon({
      baseDir: home,
      shellCapturer: async () => ({ PATH: "/usr/bin:/bin" }),
      watchdogIntervalMs: 0,
    });
    activeDaemons.push(daemon);

    const discovery = await daemon.start();
    expect(statSync(daemon.paths.userdataDir).mode & 0o777).toBe(0o700);
    expect(statSync(daemon.paths.daemonJsonPath).mode & 0o777).toBe(0o600);

    // Read discovery info directly from userdata/daemon.json as a real Client does
    const diskDiscovery = daemonDiscoveryInfoSchema.parse(
      JSON.parse(readFileSync(daemon.paths.daemonJsonPath, "utf8")),
    );
    expect(diskDiscovery.ownerId).toBe(discovery.ownerId);

    const conn = await connectClient(diskDiscovery);

    // Initial subscribe without afterSeq returns resync_required with compact snapshot
    const initSubResPromise = waitForSubResponse(conn, "sub-init");
    await conn.mux.subscribe({ id: "sub-init", channel: EVENTS_CHANNEL });
    const initSubRes = await initSubResPromise;
    expect(initSubRes.ok).toBe(false);
    expect(initSubRes.error?.code).toBe("resync_required");
    const initPayload = resyncRequiredPayloadSchema.parse(initSubRes.error?.details);
    expect(initPayload.reason).toBe("initial_sync");
    expect(initPayload.snapshot.projects).toEqual([]);
    expect(initPayload.snapshot.machine.localCeiling).toBe("read-only");

    // Attempt to mutate localCeiling or maxRuntimeMode over RPC -> strictly forbidden
    await expect(
      conn.mux.request("machine.config.update", { localCeiling: "auto-dispatch" }),
    ).rejects.toSatisfy((err: unknown) => {
      return isKotoTransportError(err) && err.kotoError.code === "forbidden";
    });
    await expect(
      conn.mux.request("machine.config.update", { maxRuntimeMode: "full-access" }),
    ).rejects.toSatisfy((err: unknown) => {
      return isKotoTransportError(err) && err.kotoError.code === "forbidden";
    });

    // Listen for live project.registered event
    const regEventPromise = collectEvents(conn, 1);
    const regResult = (await conn.mux.request(
      "project.register",
      { rootPath: repoDir, name: "Koto" },
      { clientActionId: "act-reg-koto" },
    )) as ProjectRegisterResult;

    expect(regResult.project.name).toBe("Koto");
    expect(regResult.project.repoIdentity).toBe("github.com/youranreus/Koto");
    expect(regResult.project.machineId).toBe(discovery.machineId);
    expect(regResult.machineSeq).toBe(1);

    const [regEvent] = await regEventPromise;
    expect(regEvent?.event).toBe("project.registered");
    expect(regEvent?.seq).toBe(1);
    expect(regEvent?.clientActionId).toBe("act-reg-koto");

    // Query project.list
    const listResult = (await conn.mux.request("project.list")) as ProjectListResult;
    expect(listResult.projects).toHaveLength(1);
    expect(listResult.projects[0]?.projectId).toBe(regResult.project.projectId);
    expect(listResult.machineSeq).toBe(1);

    // Remove project and receive live project.removed event
    const remEventPromise = collectEvents(conn, 1);
    const remResult = (await conn.mux.request(
      "project.remove",
      { projectId: regResult.project.projectId },
      { clientActionId: "act-rem-koto" },
    )) as ProjectRemoveResult;

    expect(remResult.removed).toBe(true);
    expect(remResult.machineSeq).toBe(2);

    const [remEvent] = await remEventPromise;
    expect(remEvent?.event).toBe("project.removed");
    expect(remEvent?.seq).toBe(2);

    const listAfterRemove = (await conn.mux.request("project.list")) as ProjectListResult;
    expect(listAfterRemove.projects).toEqual([]);
  });

  it("performs exact incremental catch-up when lag <= 2000, and triggers resync_required with snapshot on lag > 2000 or epochId change", async () => {
    const home = makeTempDir("koto-e2e-sync-");
    const dirA = makeTempDir("koto-proj-a-");
    const dirB = makeTempDir("koto-proj-b-");
    mkdirSync(join(dirA, "src"), { recursive: true });
    mkdirSync(join(dirB, "src"), { recursive: true });

    const daemon = new MachineDaemon({
      baseDir: home,
      shellCapturer: async () => ({}),
      watchdogIntervalMs: 0,
    });
    activeDaemons.push(daemon);
    const discovery = await daemon.start();

    // Register initial project (seq = 1)
    const conn1 = await connectClient(discovery);
    const regA = (await conn1.mux.request("project.register", {
      rootPath: dirA,
      name: "ProjA",
    })) as ProjectRegisterResult;
    expect(regA.machineSeq).toBe(1);
    const epochId = regA.epochId;

    // Simulate client disconnect at seq = 1
    conn1.close();

    // While client is disconnected, 2 more events happen (seq = 2, 3)
    const writer = await connectClient(discovery);
    const regB = (await writer.mux.request("project.register", {
      rootPath: dirB,
      name: "ProjB",
    })) as ProjectRegisterResult;
    expect(regB.machineSeq).toBe(2);
    await writer.mux.request("project.remove", { projectId: regA.project.projectId });
    // Now latestSeq = 3

    // Client reconnects with afterSeq = 1, same epochId -> incremental catch-up of seq 2 and 3
    const conn2 = await connectClient(discovery);
    const subIncPromise = waitForSubResponse(conn2, "sub-inc");
    const catchupEventsPromise = collectEvents(conn2, 2);
    await conn2.mux.subscribe({
      id: "sub-inc",
      channel: EVENTS_CHANNEL,
      epochId,
      afterSeq: 1,
    });

    const subIncRes = await subIncPromise;
    expect(subIncRes.ok).toBe(true);
    expect(subIncRes.result).toMatchObject({
      status: "subscribed",
      mode: "incremental",
      replayCount: 2,
    });

    const replayed = await catchupEventsPromise;
    expect(replayed.map((e) => [e.seq, e.event])).toEqual([
      [2, "project.registered"],
      [3, "project.removed"],
    ]);
    conn2.close();

    // Now advance store by 2,001 events so lag from afterSeq = 3 exceeds 2,000
    const store = daemon.getStore();
    for (let i = 0; i < 2_001; i += 1) {
      store.appendEvent("machine.status_changed", { tick: i });
    }
    expect(store.getLatestSeq()).toBe(2_004);

    // Reconnect with afterSeq = 3 (lag = 2,001 > 2,000) -> resync_required + compact directory snapshot
    const conn3 = await connectClient(discovery);
    const subLagPromise = waitForSubResponse(conn3, "sub-lag");
    await conn3.mux.subscribe({
      id: "sub-lag",
      channel: EVENTS_CHANNEL,
      epochId,
      afterSeq: 3,
    });
    const subLagRes = await subLagPromise;
    expect(subLagRes.ok).toBe(false);
    expect(subLagRes.error?.code).toBe("resync_required");
    const lagPayload = resyncRequiredPayloadSchema.parse(subLagRes.error?.details);
    expect(lagPayload.reason).toBe("lag_exceeded");
    expect(lagPayload.latestMachineSeq).toBe(2_004);
    expect(lagPayload.snapshot.projects.map((p) => p.name)).toEqual(["ProjB"]);
    conn3.close();

    // Rotate epochId -> client with old epochId receives resync_required (epoch_mismatch) + snapshot
    const newEpochId = store.rotateEpoch();
    const conn4 = await connectClient(discovery);
    const subEpochPromise = waitForSubResponse(conn4, "sub-epoch");
    await conn4.mux.subscribe({
      id: "sub-epoch",
      channel: EVENTS_CHANNEL,
      epochId, // stale epochId
      afterSeq: 0,
    });
    const subEpochRes = await subEpochPromise;
    expect(subEpochRes.ok).toBe(false);
    expect(subEpochRes.error?.code).toBe("resync_required");
    const epochPayload = resyncRequiredPayloadSchema.parse(subEpochRes.error?.details);
    expect(epochPayload.reason).toBe("epoch_mismatch");
    expect(epochPayload.expectedEpochId).toBe(newEpochId);
    expect(epochPayload.requestedEpochId).toBe(epochId);
    const snapshot: MachineDirectorySnapshot = epochPayload.snapshot;
    expect(snapshot.epochId).toBe(newEpochId);
    expect(snapshot.projects.map((p) => p.name)).toEqual(["ProjB"]);
  });

  it("drains active tasks gracefully on shutdown and invokes timeout callback if tasks exceed drain window", async () => {
    const home1 = makeTempDir("koto-drain-ok-");
    const daemon1 = new MachineDaemon({
      baseDir: home1,
      shellCapturer: async () => ({}),
      watchdogIntervalMs: 0,
    });
    activeDaemons.push(daemon1);
    await daemon1.start();

    let taskFinished = false;
    daemon1.trackActiveTask(
      "turn-1",
      new Promise<void>((resolveTask) => {
        setTimeout(() => {
          taskFinished = true;
          resolveTask();
        }, 60);
      }),
    );

    const res1 = await daemon1.shutdown({ reason: "SIGTERM", drainTimeoutMs: 2_000 });
    expect(taskFinished).toBe(true);
    expect(res1.drained).toBe(true);
    expect(res1.timedOutTaskIds).toEqual([]);
    expect(existsSync(daemon1.paths.daemonJsonPath)).toBe(false);
    expect(existsSync(daemon1.paths.daemonOwnerDbPath)).toBe(true);

    // Timeout case
    const home2 = makeTempDir("koto-drain-timeout-");
    const timedOutObserved: string[][] = [];
    const daemon2 = new MachineDaemon({
      baseDir: home2,
      shellCapturer: async () => ({}),
      watchdogIntervalMs: 0,
      onDrainTimeout: (ids) => {
        timedOutObserved.push([...ids]);
      },
    });
    activeDaemons.push(daemon2);
    await daemon2.start();

    let releaseStuck: () => void = () => {};
    daemon2.trackActiveTask(
      "turn-stuck",
      new Promise<void>((resolveStuck) => {
        releaseStuck = resolveStuck;
      }),
    );

    const res2 = await daemon2.shutdown({ reason: "SIGTERM", drainTimeoutMs: 80 });
    expect(res2.drained).toBe(false);
    expect(res2.timedOutTaskIds).toEqual(["turn-stuck"]);
    expect(timedOutObserved).toEqual([["turn-stuck"]]);
    expect(existsSync(daemon2.paths.daemonJsonPath)).toBe(false);
    releaseStuck();
  });

  it("prevents concurrent second OS process via exit code 78 and handles real SIGTERM cleanly", async () => {
    const home = makeTempDir("koto-multiproc-");
    const env = {
      ...process.env,
      KOTO_HOME: home,
      KOTO_MACHINE_SKIP_SHELL_REFRESH: "1",
    };

    const child1 = spawn(process.execPath, [cliPath], {
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });

    try {
      const readyLine = await new Promise<string>((resolveReady, rejectReady) => {
        let buf = "";
        const timer = setTimeout(() => {
          rejectReady(new Error(`Child 1 did not become ready in time. Output so far: ${buf}`));
        }, 8_000);
        child1.stdout.on("data", (chunk: Buffer) => {
          buf += chunk.toString("utf8");
          const nl = buf.indexOf("\n");
          if (nl !== -1) {
            clearTimeout(timer);
            resolveReady(buf.slice(0, nl));
          }
        });
        child1.once("exit", (code) => {
          clearTimeout(timer);
          rejectReady(new Error(`Child 1 exited prematurely with code ${String(code)}`));
        });
      });

      const readyMsg = JSON.parse(readyLine) as { event: string; discovery: DaemonDiscoveryInfo };
      expect(readyMsg.event).toBe("ready");
      const daemonJsonPath = join(home, "userdata", "daemon.json");
      const lockDbPath = join(home, "userdata", "daemon-owner.sqlite");
      expect(existsSync(daemonJsonPath)).toBe(true);
      const originalDaemonJson = readFileSync(daemonJsonPath, "utf8");

      // Spawn competing second OS process against the same KOTO_HOME
      const child2Exit = await new Promise<number | null>((resolveExit) => {
        const child2 = spawn(process.execPath, [cliPath], {
          env,
          stdio: ["ignore", "pipe", "pipe"],
        });
        child2.once("exit", (code) => resolveExit(code));
      });

      expect(child2Exit).toBe(KOTO_EXIT_CODE_LOCK_OR_CONFIG);
      // Existing daemon.json and live server MUST be untouched
      expect(readFileSync(daemonJsonPath, "utf8")).toBe(originalDaemonJson);

      const conn = await connectClient(readyMsg.discovery);
      const statusRes = (await conn.mux.request("machine.status")) as {
        machine: { status: string; machineId: string };
      };
      expect(statusRes.machine.status).toBe("online");
      expect(statusRes.machine.machineId).toBe(readyMsg.discovery.machineId);
      conn.close();

      // Send real SIGTERM to child 1 and verify graceful exit
      const child1Exit = new Promise<number | null>((resolveExit) => {
        child1.once("exit", (code) => resolveExit(code));
      });
      child1.kill("SIGTERM");
      expect(await child1Exit).toBe(0);
      expect(existsSync(daemonJsonPath)).toBe(false);
      expect(existsSync(lockDbPath)).toBe(true);
    } finally {
      if (child1.exitCode === null) {
        child1.kill("SIGKILL");
      }
    }
  });
});
