import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  EventFrame,
  HubMachineSyncBatchParams,
  JsonObject,
  MachineState,
} from "@koto/protocol";
import {
  createKotoError,
  KotoTransportError,
  MACHINE_BACKFILL_MAX_BATCH_BYTES,
  MACHINE_BACKFILL_MAX_BATCH_EVENTS,
  utf8ByteLength,
  WssServerAdapter,
} from "@koto/transport";
import { afterEach, describe, expect, it } from "vitest";
import { chunkEventsForBackfill, MachineHubSyncClient } from "./hub-sync-client.ts";
import { MachineStore } from "./store.ts";

function makeEvent(seq: number, textPayload = "hello"): EventFrame {
  return {
    type: "event",
    channel: "session:sess-1",
    event: "session.assistant_message",
    seq,
    epochId: "epoch-1",
    timestamp: "2026-12-11T12:00:00.000Z",
    payload: {
      sessionId: "sess-1",
      turnId: `turn-${seq}`,
      text: textPayload,
    },
  };
}

function makeMachineState(overrides: Partial<MachineState> = {}): MachineState {
  return {
    machineId: "machine-1",
    name: "Test Mac",
    platform: "darwin",
    arch: "arm64",
    status: "online",
    epochId: "epoch-1",
    machineSeq: 0,
    localCeiling: "read-only",
    maxRuntimeMode: "auto-accept-edits",
    mindMaxRuntimeMode: "approval-required",
    allowRemoteTerminal: false,
    startedAt: "2026-12-11T12:00:00.000Z",
    ...overrides,
  };
}

function createTestSession(store: MachineStore, projectId: string, cwd: string, title: string) {
  return store.createSession({
    projectId,
    harnessId: "antigravity",
    title,
    cwd,
    runtimeMode: "approval-required",
    interactionMode: "default",
    origin: "user",
    capabilities: {
      resumeSession: true,
      loadSession: true,
      listSessions: true,
      cancelTurn: true,
      steerTurn: false,
      requestPermission: true,
      thinkingStream: true,
      planStream: true,
      diffStream: true,
      imageInput: true,
      embeddedContext: true,
      rewindCheckpoint: false,
    },
  });
}

async function waitForCondition(predicate: () => boolean, timeoutMs = 4_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition`);
}

describe("chunkEventsForBackfill (<= 100 events / <= 1 MiB per batch)", () => {
  it("splits > 100 small events into batches of at most 100 events", () => {
    const events = Array.from({ length: 235 }, (_, idx) => makeEvent(idx + 1));
    const chunks = chunkEventsForBackfill(events);

    expect(chunks.map((c) => c.events.length)).toEqual([100, 100, 35]);
    for (const chunk of chunks) {
      expect(chunk.events.length).toBeLessThanOrEqual(MACHINE_BACKFILL_MAX_BATCH_EVENTS);
      expect(chunk.estimatedBytes).toBeLessThanOrEqual(MACHINE_BACKFILL_MAX_BATCH_BYTES);
    }
    const reassembledSeqs = chunks.flatMap((c) => c.events.map((e) => e.seq));
    expect(reassembledSeqs).toEqual(events.map((e) => e.seq));
  });

  it("splits large events strictly under the 1 MiB byte budget even when count < 100", () => {
    // 10 events * ~220 KiB each = ~2.2 MiB total -> must split into multiple batches <= 1 MiB
    const bigText = "A".repeat(220 * 1024);
    const events = Array.from({ length: 10 }, (_, idx) => makeEvent(idx + 1, bigText));
    const chunks = chunkEventsForBackfill(events);

    expect(chunks.length).toBeGreaterThanOrEqual(3);
    for (const chunk of chunks) {
      expect(chunk.events.length).toBeLessThanOrEqual(MACHINE_BACKFILL_MAX_BATCH_EVENTS);
      const actualBytes = utf8ByteLength(
        JSON.stringify({
          machineId: "machine-1",
          epochId: "epoch-1",
          priority: "backfill",
          batchId: "batch-uuid-placeholder-000000000000",
          events: chunk.events,
        }),
      );
      expect(actualBytes).toBeLessThanOrEqual(MACHINE_BACKFILL_MAX_BATCH_BYTES);
    }
    expect(chunks.flatMap((c) => c.events).length).toBe(10);
  });

  it("accounts for exact serialized MachineState envelope size when chunking batches", () => {
    // A large MachineState (~480 KiB) leaves ~544 KiB for events per batch.
    // Four 240 KiB events must split into 2 events per batch (480 + 480 = 960 KiB <= 1 MiB)
    // instead of packing 4 events (~960 + 480 = 1.44 MiB > 1 MiB)!
    const largeMachine = makeMachineState({ name: "M".repeat(480 * 1024) });
    const bigText = "E".repeat(240 * 1024);
    const events = Array.from({ length: 4 }, (_, idx) => makeEvent(idx + 1, bigText));

    const batchEnvelope = {
      machineId: largeMachine.machineId,
      epochId: largeMachine.epochId,
      priority: "live" as const,
      batchId: "live-00000000-0000-0000-0000-000000000000",
      machine: largeMachine,
    };

    const chunks = chunkEventsForBackfill(events, { batchEnvelope });
    expect(chunks.length).toBeGreaterThanOrEqual(2);
    for (const chunk of chunks) {
      const exactBytes = utf8ByteLength(
        JSON.stringify({
          ...batchEnvelope,
          events: chunk.events,
        }),
      );
      expect(chunk.estimatedBytes).toBe(exactBytes);
      expect(exactBytes).toBeLessThanOrEqual(MACHINE_BACKFILL_MAX_BATCH_BYTES);
    }
    expect(chunks.flatMap((c) => c.events).map((e) => e.seq)).toEqual([1, 2, 3, 4]);
  });

  it("returns empty array for empty input", () => {
    expect(chunkEventsForBackfill([])).toEqual([]);
  });
});

describe("MachineHubSyncClient error recovery, live push reliability, and exact 1 MiB batching", () => {
  const tempDirs: string[] = [];
  const cleanupFns: Array<() => Promise<void> | void> = [];

  function makeTempDir(prefix: string): string {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(async () => {
    for (const fn of cleanupFns.splice(0).reverse()) {
      try {
        await fn();
      } catch {
        // ignore cleanup errors
      }
    }
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("retries transient sync.hello errors and recovers durable events when pendingLiveEvents exceeds cap while unsynced", async () => {
    const dir = makeTempDir("koto-sync-retry-");
    const store = new MachineStore({ dbPath: join(dir, "machine.db"), machineId: "m-retry" });
    cleanupFns.push(() => store.close());

    const { project } = store.registerProject({ rootPath: dir, name: "RetryProj" });
    const { session } = createTestSession(store, project.projectId, dir, "Retry Session");

    let helloAttempts = 0;
    const receivedSessionSeqs = new Set<number>();
    const backfillCounts: number[] = [];

    const server = new WssServerAdapter({ host: "127.0.0.1", port: 0, path: "/ws" });
    server.onConnection((conn) => {
      const mux = conn.createStreamMux();
      mux.onRequest(async (req) => {
        if (req.method === "hub.machine.sync.hello") {
          helloAttempts += 1;
          if (helloAttempts <= 2) {
            throw new KotoTransportError(
              createKotoError("timeout", "Transient Hub handshake error", true),
            );
          }
          return {
            hubEpochId: "hub-epoch-1",
            hubSeq: 1,
            machineEpochId: store.getEpochId(),
            ackedMachineSeq: 0,
            ackedSessionSeqs: {},
            needsFullBackfill: true,
          };
        }
        if (req.method === "hub.machine.sync.push") {
          const params = req.params as unknown as HubMachineSyncBatchParams;
          if (params.priority === "backfill") {
            const count = params.events.filter(
              (e) => e.channel === `session:${session.sessionId}`,
            ).length;
            if (count) backfillCounts.push(count);
            if (backfillCounts.length === 1)
              await new Promise((resolve) => setTimeout(resolve, 200));
          }
          for (const ev of params.events) {
            if (ev.channel === `session:${session.sessionId}`) {
              receivedSessionSeqs.add(ev.seq);
            }
          }
          return {
            acceptedCount: params.events.length,
            duplicateCount: 0,
            ackedMachineSeq: store.getLatestSeq(),
            ackedSessionSeqs: { [session.sessionId]: receivedSessionSeqs.size },
            hubEpochId: "hub-epoch-1",
            hubSeq: 2,
          };
        }
        return {};
      });
    });

    const listen = await server.listen();
    cleanupFns.push(() => server.close());

    const syncErrors: unknown[] = [];
    const client = new MachineHubSyncClient({
      credentials: {
        hubId: "hub-1",
        hubUrl: `http://127.0.0.1:${listen.port}`,
        wsUrl: listen.url,
        deviceId: "m-retry",
        credential: "koto_m_0123456789abcdef_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        epochId: "hub-epoch-1",
        enrolledAt: "2026-12-11T12:00:00.000Z",
      },
      store,
      capabilities: ["stream-mux"],
      getMachineState: () =>
        makeMachineState({
          machineId: "m-retry",
          epochId: store.getEpochId(),
          machineSeq: store.getLatestSeq(),
        }),
      attachRemoteConnection: (conn) => conn.createStreamMux(),
      backoff: { initialDelayMs: 20, maxDelayMs: 50, jitterRatio: 0 },
      syncRetryDelayMs: 30,
      maxSyncRetriesBeforeReconnect: 2,
      maxSyncRetryDelayMs: 70,
      maxPendingLiveEvents: 4,
      backfillYieldMs: 0,
      onSyncError: (err) => syncErrors.push(err),
    });
    cleanupFns.push(() => client.close());

    client.start();

    // Wait until first handshake attempt has failed, then enqueue > cap (10 > 4) durable events while unsynced
    await waitForCondition(() => helloAttempts >= 1);
    for (let i = 1; i <= 10; i += 1) {
      const ev = store.appendSessionEvent(session.sessionId, "session.assistant_message", {
        sessionId: session.sessionId,
        turnId: `t-${i}`,
        text: `durable-while-unsynced-${i}${"z".repeat(240 * 1024)}`,
      });
      client.enqueueLiveEvent(ev);
    }

    await client.waitForSynced(5_000);
    expect(helloAttempts).toBe(3);
    expect(backfillCounts[1]).toBeLessThan(backfillCounts[0] ?? 0);
    expect(syncErrors.length).toBeGreaterThanOrEqual(2);
    expect(client.isSynced).toBe(true);

    // Every single durable event MUST have arrived at Hub despite pendingLiveEvents cap overflow
    await waitForCondition(() => receivedSessionSeqs.size === 10);
    expect([...receivedSessionSeqs].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });

  it("uploads snapshots after a legacy Hub acknowledged the event and the client restarted", async () => {
    const dir = makeTempDir("koto-sync-upgrade-");
    const options = { dbPath: join(dir, "machine.db"), machineId: "m-live" };
    let store = new MachineStore(options);
    cleanupFns.push(() => store.close());

    const { project } = store.registerProject({ rootPath: dir, name: "LiveProj" });
    const { session } = createTestSession(store, project.projectId, dir, "Live Session");

    const { sessionId } = session;
    const { ref } = store.publishHtml(sessionId, "turn", { title: "demo", html: "<p>hello</p>" });
    let ack = 0;
    let upgraded = false;
    const uploads: unknown[] = [];
    const server = new WssServerAdapter({ host: "127.0.0.1", port: 0, path: "/ws" });
    server.onConnection((conn) => {
      conn.createStreamMux().onRequest(async (req) => {
        if (req.method === "hub.machine.sync.html") {
          uploads.push(req.params);
          return {};
        }
        const batch = req.params as unknown as HubMachineSyncBatchParams;
        if (req.method === "hub.machine.sync.push")
          ack = Math.max(ack, ...batch.events.map((e) => e.seq));
        return {
          ...(upgraded && { htmlSnapshotVersion: 1 }),
          hubEpochId: "hub-epoch-1",
          hubSeq: 1,
          machineEpochId: store.getEpochId(),
          ackedMachineSeq: store.getLatestSeq(),
          ackedSessionSeqs: { [sessionId]: ack },
          needsFullBackfill: false,
          acceptedCount: batch.events?.length ?? 0,
          duplicateCount: 0,
        };
      });
    });
    const listen = await server.listen();
    cleanupFns.push(() => server.close());

    async function sync() {
      const client = new MachineHubSyncClient({
        credentials: {
          hubId: "hub-1",
          hubUrl: `http://127.0.0.1:${listen.port}`,
          wsUrl: listen.url,
          deviceId: "m-live",
          credential: "koto_m_0123456789abcdef_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
          epochId: "hub-epoch-1",
          enrolledAt: "2026-12-11T12:00:00.000Z",
        },
        store,
        capabilities: ["stream-mux"],
        getMachineState: () =>
          makeMachineState({
            machineId: "m-live",
            epochId: store.getEpochId(),
            machineSeq: store.getLatestSeq(),
          }),
        attachRemoteConnection: (conn) => conn.createStreamMux(),
        backoff: { initialDelayMs: 20, maxDelayMs: 50, jitterRatio: 0 },
        syncRetryDelayMs: 30,
        backfillYieldMs: 0,
      });

      client.start();
      try {
        await client.waitForSynced(5_000);
      } finally {
        await client.close();
      }
    }
    await sync();
    expect(ack).toBe(1);
    expect(uploads).toEqual([]);
    store.close();
    store = new MachineStore(options);
    upgraded = true;
    await sync();
    expect(uploads).toMatchObject([
      { sessionId, snapshotId: ref.snapshotId, turnId: "turn", offset: 0 },
    ]);
    await sync();
    expect(uploads).toHaveLength(1);
  });

  it("recovers live events when hub.machine.sync.push fails transiently without dropping them", async () => {
    const dir = makeTempDir("koto-sync-live-retry-");
    const store = new MachineStore({ dbPath: join(dir, "machine.db"), machineId: "m-live" });
    cleanupFns.push(() => store.close());

    const { project } = store.registerProject({ rootPath: dir, name: "LiveProj" });
    const { session } = createTestSession(store, project.projectId, dir, "Live Session");

    let livePushAttempts = 0;
    const deliveredSeqs: number[] = [];

    const server = new WssServerAdapter({ host: "127.0.0.1", port: 0, path: "/ws" });
    server.onConnection((conn) => {
      const mux = conn.createStreamMux();
      mux.onRequest(async (req) => {
        if (req.method === "hub.machine.sync.hello") {
          return {
            hubEpochId: "hub-epoch-1",
            hubSeq: 1,
            machineEpochId: store.getEpochId(),
            ackedMachineSeq: store.getLatestSeq(),
            ackedSessionSeqs: {},
            needsFullBackfill: false,
          };
        }
        if (req.method === "hub.machine.sync.push") {
          const params = req.params as unknown as HubMachineSyncBatchParams;
          if (params.priority === "live") {
            livePushAttempts += 1;
            if (livePushAttempts === 1) {
              throw new KotoTransportError(
                createKotoError("timeout", "Transient live push timeout", true),
              );
            }
          }
          for (const ev of params.events) {
            if (ev.channel === `session:${session.sessionId}` && !deliveredSeqs.includes(ev.seq)) {
              deliveredSeqs.push(ev.seq);
            }
          }
          return {
            acceptedCount: params.events.length,
            duplicateCount: 0,
            ackedMachineSeq: store.getLatestSeq(),
            ackedSessionSeqs: { [session.sessionId]: deliveredSeqs.length },
            hubEpochId: "hub-epoch-1",
            hubSeq: 2,
          };
        }
        return {};
      });
    });

    const listen = await server.listen();
    cleanupFns.push(() => server.close());

    const client = new MachineHubSyncClient({
      credentials: {
        hubId: "hub-1",
        hubUrl: `http://127.0.0.1:${listen.port}`,
        wsUrl: listen.url,
        deviceId: "m-live",
        credential: "koto_m_0123456789abcdef_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        epochId: "hub-epoch-1",
        enrolledAt: "2026-12-11T12:00:00.000Z",
      },
      store,
      capabilities: ["stream-mux"],
      getMachineState: () =>
        makeMachineState({
          machineId: "m-live",
          epochId: store.getEpochId(),
          machineSeq: store.getLatestSeq(),
        }),
      attachRemoteConnection: (conn) => conn.createStreamMux(),
      backoff: { initialDelayMs: 20, maxDelayMs: 50, jitterRatio: 0 },
      syncRetryDelayMs: 30,
      backfillYieldMs: 0,
    });
    cleanupFns.push(() => client.close());

    client.start();
    await client.waitForSynced(5_000);

    // Enqueue 3 live events; first push fails transiently, retry must deliver all 3 without loss
    for (let i = 1; i <= 3; i += 1) {
      const ev = store.appendSessionEvent(session.sessionId, "session.assistant_message", {
        sessionId: session.sessionId,
        turnId: `live-${i}`,
        text: `live-msg-${i}`,
      });
      client.enqueueLiveEvent(ev);
    }

    await waitForCondition(() => deliveredSeqs.length === 3);
    expect(livePushAttempts).toBeGreaterThanOrEqual(2);
    expect(deliveredSeqs).toEqual([1, 2, 3]);
  });

  it("enforces exact <= 1 MiB total params bytes on the wire during live push even with a very large MachineState", async () => {
    const dir = makeTempDir("koto-sync-1mib-");
    const store = new MachineStore({ dbPath: join(dir, "machine.db"), machineId: "m-large" });
    cleanupFns.push(() => store.close());

    const { project } = store.registerProject({ rootPath: dir, name: "LargeStateProj" });
    const { session } = createTestSession(store, project.projectId, dir, "Large State Session");

    const wireBatchSizes: number[] = [];
    const deliveredSeqs: number[] = [];
    let receivedMachineUpdates = 0;

    const server = new WssServerAdapter({ host: "127.0.0.1", port: 0, path: "/ws" });
    server.onConnection((conn) => {
      const mux = conn.createStreamMux();
      mux.onRequest(async (req) => {
        if (req.method === "hub.machine.sync.hello") {
          return {
            hubEpochId: "hub-epoch-1",
            hubSeq: 1,
            machineEpochId: store.getEpochId(),
            ackedMachineSeq: store.getLatestSeq(),
            ackedSessionSeqs: {},
            needsFullBackfill: false,
          };
        }
        if (req.method === "hub.machine.sync.push") {
          const byteLen = utf8ByteLength(JSON.stringify(req.params ?? {}));
          wireBatchSizes.push(byteLen);
          if (byteLen > MACHINE_BACKFILL_MAX_BATCH_BYTES) {
            throw new KotoTransportError(
              createKotoError("invalid_request", `Batch exceeded 1 MiB: ${byteLen}`, false),
            );
          }
          const params = req.params as unknown as HubMachineSyncBatchParams;
          if (params.machine !== undefined) {
            receivedMachineUpdates += 1;
          }
          for (const ev of params.events) {
            if (ev.channel === `session:${session.sessionId}`) {
              deliveredSeqs.push(ev.seq);
            }
          }
          return {
            acceptedCount: params.events.length,
            duplicateCount: 0,
            ackedMachineSeq: store.getLatestSeq(),
            ackedSessionSeqs: { [session.sessionId]: deliveredSeqs.length },
            hubEpochId: "hub-epoch-1",
            hubSeq: 2,
          };
        }
        return {};
      });
    });

    const listen = await server.listen();
    cleanupFns.push(() => server.close());

    // MachineState alone is ~800 KiB; each event is ~300 KiB.
    // Combining MachineState + 1 event would exceed 1 MiB (~1.1 MiB)!
    const hugeMachineName = "X".repeat(800 * 1024);
    const client = new MachineHubSyncClient({
      credentials: {
        hubId: "hub-1",
        hubUrl: `http://127.0.0.1:${listen.port}`,
        wsUrl: listen.url,
        deviceId: "m-large",
        credential: "koto_m_0123456789abcdef_cccccccccccccccccccccccccccccccc",
        epochId: "hub-epoch-1",
        enrolledAt: "2026-12-11T12:00:00.000Z",
      },
      store,
      capabilities: ["stream-mux"],
      getMachineState: () =>
        makeMachineState({
          machineId: "m-large",
          name: hugeMachineName,
          epochId: store.getEpochId(),
          machineSeq: store.getLatestSeq(),
        }),
      attachRemoteConnection: (conn) => conn.createStreamMux(),
      backoff: { initialDelayMs: 20, maxDelayMs: 50, jitterRatio: 0 },
      syncRetryDelayMs: 30,
      backfillYieldMs: 0,
    });
    cleanupFns.push(() => client.close());

    client.start();
    await client.waitForSynced(5_000);

    const largeText = "Y".repeat(300 * 1024);
    for (let i = 1; i <= 3; i += 1) {
      const ev = store.appendSessionEvent(session.sessionId, "session.assistant_message", {
        sessionId: session.sessionId,
        turnId: `big-${i}`,
        text: largeText,
      });
      client.enqueueLiveEvent(ev);
    }

    await waitForCondition(() => deliveredSeqs.length === 3);
    expect(wireBatchSizes.length).toBeGreaterThanOrEqual(2);
    expect(receivedMachineUpdates).toBeGreaterThanOrEqual(1);
    for (const size of wireBatchSizes) {
      expect(size).toBeLessThanOrEqual(MACHINE_BACKFILL_MAX_BATCH_BYTES);
    }
    expect(client.getStats().maxBatchBytes).toBeLessThanOrEqual(MACHINE_BACKFILL_MAX_BATCH_BYTES);
  });

  it("flushDrainingStatus omits redundant machine wrapper to prevent duplicate machine.status_changed hub events", async () => {
    const dir = makeTempDir("koto-sync-drain-");
    const store = new MachineStore({ dbPath: join(dir, "machine.db"), machineId: "m-drain" });
    cleanupFns.push(() => store.close());

    const pushedBatches: HubMachineSyncBatchParams[] = [];

    const server = new WssServerAdapter({ host: "127.0.0.1", port: 0, path: "/ws" });
    server.onConnection((conn) => {
      const mux = conn.createStreamMux();
      mux.onRequest(async (req) => {
        if (req.method === "hub.machine.sync.hello") {
          return {
            hubEpochId: "hub-epoch-1",
            hubSeq: 1,
            machineEpochId: store.getEpochId(),
            ackedMachineSeq: store.getLatestSeq(),
            ackedSessionSeqs: {},
            needsFullBackfill: false,
          };
        }
        if (req.method === "hub.machine.sync.push") {
          const params = req.params as unknown as HubMachineSyncBatchParams;
          pushedBatches.push(params);
          return {
            acceptedCount: params.events.length,
            duplicateCount: 0,
            ackedMachineSeq: store.getLatestSeq(),
            ackedSessionSeqs: {},
            hubEpochId: "hub-epoch-1",
            hubSeq: 2,
          };
        }
        return {};
      });
    });

    const listen = await server.listen();
    cleanupFns.push(() => server.close());

    const client = new MachineHubSyncClient({
      credentials: {
        hubId: "hub-1",
        hubUrl: `http://127.0.0.1:${listen.port}`,
        wsUrl: listen.url,
        deviceId: "m-drain",
        credential: "koto_m_0123456789abcdef_dddddddddddddddddddddddddddddddd",
        epochId: "hub-epoch-1",
        enrolledAt: "2026-12-11T12:00:00.000Z",
      },
      store,
      capabilities: ["stream-mux"],
      getMachineState: () =>
        makeMachineState({
          machineId: "m-drain",
          status: "draining",
          epochId: store.getEpochId(),
          machineSeq: store.getLatestSeq(),
        }),
      attachRemoteConnection: (conn) => conn.createStreamMux(),
      backoff: { initialDelayMs: 20, maxDelayMs: 50, jitterRatio: 0 },
      backfillYieldMs: 0,
    });
    cleanupFns.push(() => client.close());

    client.start();
    await client.waitForSynced(5_000);

    const drainingEvent = store.appendEvent("machine.status_changed", {
      machine: makeMachineState({
        machineId: "m-drain",
        status: "draining",
        epochId: store.getEpochId(),
        machineSeq: store.getLatestSeq() + 1,
      }) as unknown as JsonObject,
    });
    await client.flushDrainingStatus(drainingEvent, 500);

    const drainBatch = pushedBatches.find((b) => b.batchId.startsWith("drain-"));
    expect(drainBatch).toBeDefined();
    expect(drainBatch?.machine).toBeUndefined();
    expect(drainBatch?.events).toHaveLength(1);
    expect(drainBatch?.events[0]?.event).toBe("machine.status_changed");
  });
});
