import { execFileSync, spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type DaemonDiscoveryInfo,
  daemonDiscoveryInfoSchema,
  type EventFrame,
  type MachineDirectorySnapshot,
  machineConfigGetResultSchema,
  machineConfigUpdateResultSchema,
  machineSubscribeAckResultSchema,
  type ProjectListResult,
  type ProjectRegisterResult,
  type ProjectRemoveResult,
  type ResFrame,
  resyncRequiredPayloadSchema,
} from "@koto/protocol";
import {
  EVENTS_CHANNEL,
  GLOBAL_EVENT_RETENTION_MAX_AGE_MS,
  isKotoTransportError,
  LocalLoopbackAdapter,
  type StreamMux,
  type TransportConnection,
} from "@koto/transport";
import { afterEach, describe, expect, it } from "vitest";
import { MachineDaemon } from "./daemon.ts";
import { KOTO_EXIT_CODE_LOCK_OR_CONFIG, MIN_FREE_DISK_BYTES } from "./paths.ts";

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
  it("runs full Project register/list/remove flow over real LocalLoopbackAdapter and validates local config changes", async () => {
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
    expect(initPayload.snapshot.machine).toMatchObject({
      localCeiling: "auto-dispatch",
      maxRuntimeMode: "full-access",
      mindMaxRuntimeMode: "full-access",
      effectiveAuthorizationLevel: "context-only",
      effectiveMindMaxRuntimeMode: "approval-required",
      allowRemoteTerminal: false,
    });

    // Malformed local changes are rejected without advancing the event cursor
    await expect(
      conn.mux.request("machine.config.update", { localCeiling: "invalid" }),
    ).rejects.toSatisfy((err: unknown) => {
      return isKotoTransportError(err) && err.kotoError.code === "invalid_request";
    });
    await expect(
      conn.mux.request("machine.config.update", { maxRuntimeMode: "invalid" }),
    ).rejects.toSatisfy((err: unknown) => {
      return isKotoTransportError(err) && err.kotoError.code === "invalid_request";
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
  }, 15_000);

  it("drains active turns gracefully on shutdown and invokes timeout callback if turns exceed drain window", async () => {
    const home1 = makeTempDir("koto-drain-ok-");
    const daemon1 = new MachineDaemon({
      baseDir: home1,
      shellCapturer: async () => ({}),
      watchdogIntervalMs: 0,
    });
    activeDaemons.push(daemon1);
    await daemon1.start();

    let turnFinished = false;
    daemon1.trackActiveTurn(
      "turn-1",
      new Promise<void>((resolveTurn) => {
        setTimeout(() => {
          turnFinished = true;
          resolveTurn();
        }, 60);
      }),
    );

    const res1 = await daemon1.shutdown({ reason: "SIGTERM", drainTimeoutMs: 2_000 });
    expect(turnFinished).toBe(true);
    expect(res1.drained).toBe(true);
    expect(res1.timedOutTurnIds).toEqual([]);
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
    daemon2.trackActiveTurn(
      "turn-stuck",
      new Promise<void>((resolveStuck) => {
        releaseStuck = resolveStuck;
      }),
    );

    const res2 = await daemon2.shutdown({ reason: "SIGTERM", drainTimeoutMs: 80 });
    expect(res2.drained).toBe(false);
    expect(res2.timedOutTurnIds).toEqual(["turn-stuck"]);
    expect(timedOutObserved).toEqual([["turn-stuck"]]);
    expect(existsSync(daemon2.paths.daemonJsonPath)).toBe(false);
    releaseStuck();
  });

  it("prunes expired events (>7 days) before subscribe catch-up and returns resync_required when all retained events aged out", async () => {
    const home = makeTempDir("koto-e2e-expired-");
    const repoDir = makeTempDir("koto-expired-proj-");

    const daemon = new MachineDaemon({
      baseDir: home,
      shellCapturer: async () => ({}),
      watchdogIntervalMs: 0,
    });
    activeDaemons.push(daemon);
    const discovery = await daemon.start();

    const store = daemon.getStore();
    const epochId = store.getEpochId();
    const eightDaysAgo = Date.now() - GLOBAL_EVENT_RETENTION_MAX_AGE_MS - 24 * 60 * 60 * 1000;

    // Insert historical events older than 7 days (written at old timestamp so they survive initial write)
    store.registerProject({ rootPath: repoDir, name: "AgedProj" }, eightDaysAgo);
    store.appendEvent("machine.status_changed", { tick: 1 }, { nowMs: eightDaysAgo + 1_000 });
    expect(store.getLatestSeq()).toBe(2);

    // Client subscribes with afterSeq = 0 -> daemon prunes expired events before reading,
    // sees oldestRetainedSeq === undefined while latestSeq === 2, and MUST return resync_required
    const client = await connectClient(discovery);
    const subPromise = waitForSubResponse(client, "sub-expired");
    await client.mux.subscribe({
      id: "sub-expired",
      channel: EVENTS_CHANNEL,
      epochId,
      afterSeq: 0,
    });

    const subRes = await subPromise;
    expect(subRes.ok).toBe(false);
    expect(subRes.error?.code).toBe("resync_required");
    const payload = resyncRequiredPayloadSchema.parse(subRes.error?.details);
    expect(payload.reason).toBe("history_pruned");
    expect(payload.latestMachineSeq).toBe(2);
    expect(payload.snapshot.projects.map((p) => p.name)).toEqual(["AgedProj"]);
    expect(store.getOldestRetainedSeq()).toBeUndefined();
  });

  it("delivers ackRes before replay and preserves strict machineSeq ordering when live events emit during replay", async () => {
    const home = makeTempDir("koto-e2e-order-");
    const daemon = new MachineDaemon({
      baseDir: home,
      shellCapturer: async () => ({}),
      watchdogIntervalMs: 0,
    });
    activeDaemons.push(daemon);
    const discovery = await daemon.start();

    const store = daemon.getStore();
    const epochId = store.getEpochId();
    const replayCount = 40;
    for (let i = 1; i <= replayCount; i += 1) {
      store.appendEvent("machine.status_changed", { tick: i });
    }
    expect(store.getLatestSeq()).toBe(replayCount);

    const writer = await connectClient(discovery);
    const subscriber = await connectClient(discovery);

    const liveDirs = [
      makeTempDir("koto-live-1-"),
      makeTempDir("koto-live-2-"),
      makeTempDir("koto-live-3-"),
    ];
    const totalExpected = replayCount + liveDirs.length;

    const timeline: Array<{ kind: "ack" } | { kind: "event"; seq: number }> = [];
    let liveMutationsStarted = false;
    let mutationsPromise: Promise<unknown> | null = null;

    const allDelivered = new Promise<void>((resolveDone, rejectDone) => {
      const timer = setTimeout(() => {
        rejectDone(
          new Error(
            `Timed out waiting for ${totalExpected} ordered events (got ${timeline.length} entries)`,
          ),
        );
      }, 5_000);

      const offControl = subscriber.mux.onControlFrame((frame) => {
        if (frame.type === "res" && frame.id === "sub-order") {
          expect(frame.ok).toBe(true);
          const ack = machineSubscribeAckResultSchema.parse(frame.result);
          expect(ack.mode).toBe("incremental");
          expect(ack.replayCount).toBe(replayCount);
          timeline.push({ kind: "ack" });
          offControl();
        }
      });

      const offEvents = subscriber.mux.onChannelEvent(EVENTS_CHANNEL, (frame) => {
        timeline.push({ kind: "event", seq: frame.seq });
        // Trigger concurrent live mutations mid-replay
        if (!liveMutationsStarted && frame.seq === 1) {
          liveMutationsStarted = true;
          mutationsPromise = Promise.all(
            liveDirs.map((dir, idx) =>
              writer.mux.request("project.register", {
                rootPath: dir,
                name: `Live-${idx + 1}`,
              }),
            ),
          );
        }
        const eventCount = timeline.filter((item) => item.kind === "event").length;
        if (eventCount >= totalExpected) {
          clearTimeout(timer);
          offEvents();
          resolveDone();
        }
      });
    });

    await subscriber.mux.subscribe({
      id: "sub-order",
      channel: EVENTS_CHANNEL,
      epochId,
      afterSeq: 0,
    });

    await allDelivered;
    await mutationsPromise;

    // ackRes MUST be first, followed by strictly monotonic 1..totalExpected with zero gaps/duplicates
    expect(timeline[0]).toEqual({ kind: "ack" });
    const receivedSeqs = timeline
      .slice(1)
      .map((entry) => (entry.kind === "event" ? entry.seq : -1));
    expect(receivedSeqs).toEqual(Array.from({ length: totalExpected }, (_, i) => i + 1));
  });

  it("enforces runtime < 64 MiB disk write protection on mutations and passes merged shell env to git", async () => {
    const home = makeTempDir("koto-e2e-disk-env-");
    const fakeBinDir = makeTempDir("koto-fake-bin-");
    const projDir1 = makeTempDir("koto-env-proj-1-");
    const projDir2 = makeTempDir("koto-env-proj-2-");

    // Create an executable git shim in fakeBinDir that proves merged shell env reached git
    const fakeGitPath = join(fakeBinDir, "git");
    writeFileSync(
      fakeGitPath,
      `#!/bin/sh
if [ "$3" = "config" ]; then
  echo "git@github.com:shell-env-org/from-merged-path.git"
  exit 0
fi
if [ "$3" = "symbolic-ref" ]; then
  echo "env-default-branch"
  exit 0
fi
exit 1
`,
      "utf8",
    );
    chmodSync(fakeGitPath, 0o755);

    let freeBytes = MIN_FREE_DISK_BYTES * 4;
    const daemon = new MachineDaemon({
      baseDir: home,
      shellCapturer: async () => ({
        PATH: `${fakeBinDir}:${process.env.PATH ?? "/usr/bin:/bin"}`,
      }),
      getFreeDiskBytes: () => freeBytes,
      watchdogIntervalMs: 0,
    });
    activeDaemons.push(daemon);
    const discovery = await daemon.start();

    // Wait briefly for background shell refresh to populate merged PATH
    await new Promise((r) => setTimeout(r, 50));

    const client = await connectClient(discovery);

    // 1. Register project -> uses merged shell env PATH -> hits fake git shim
    const reg1 = (await client.mux.request("project.register", {
      rootPath: projDir1,
      name: "EnvProj",
    })) as ProjectRegisterResult;
    expect(reg1.project.repoIdentity).toBe("github.com/shell-env-org/from-merged-path");
    expect(reg1.project.defaultBranch).toBe("env-default-branch");

    // Verify machine.config.get & machine.config.update validate against @koto/protocol schemas
    const cfgGet = machineConfigGetResultSchema.parse(
      await client.mux.request("machine.config.get"),
    );
    expect(cfgGet.config.localCeiling).toBe("auto-dispatch");
    const cfgUpd = machineConfigUpdateResultSchema.parse(
      await client.mux.request("machine.config.update", { name: "Renamed Mac" }),
    );
    expect(cfgUpd.config.name).toBe("Renamed Mac");

    // 2. Drop free disk space below 64 MiB at runtime -> writes are blocked
    freeBytes = MIN_FREE_DISK_BYTES - 1;

    await expect(
      client.mux.request("project.register", {
        rootPath: projDir2,
        name: "BlockedProj",
      }),
    ).rejects.toSatisfy((err: unknown) => {
      return (
        isKotoTransportError(err) &&
        err.kotoError.code === "internal_error" &&
        err.kotoError.details?.reason === "insufficient_disk_space"
      );
    });

    await expect(
      client.mux.request("machine.config.update", { name: "Blocked Rename" }),
    ).rejects.toSatisfy((err: unknown) => {
      return (
        isKotoTransportError(err) &&
        err.kotoError.code === "internal_error" &&
        err.kotoError.details?.reason === "insufficient_disk_space"
      );
    });

    // Read-only RPCs still succeed
    const listRes = (await client.mux.request("project.list")) as ProjectListResult;
    expect(listRes.projects).toHaveLength(1);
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
