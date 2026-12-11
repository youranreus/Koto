import { randomUUID } from "node:crypto";
import {
  type CodingSession,
  type EventFrame,
  type HubMachineSyncBatchParams,
  type HubMachineSyncHelloParams,
  hubMachineSyncBatchResultSchema,
  hubMachineSyncHelloResultSchema,
  type JsonObject,
  type MachineState,
  type Project,
} from "@koto/protocol";
import {
  type BackoffOptions,
  isLoopbackHostname,
  MACHINE_BACKFILL_MAX_BATCH_BYTES,
  MACHINE_BACKFILL_MAX_BATCH_EVENTS,
  type StreamMux,
  type TransportConnection,
  utf8ByteLength,
  type WssAdapterState,
  WssOutboundAdapter,
} from "@koto/transport";
import type { MachineHubCredentials } from "./hub-credentials.ts";
import type { MachineStore } from "./store.ts";

export const DEFAULT_BACKFILL_YIELD_MS = 10;
const ENVELOPE_OVERHEAD_RESERVE_BYTES = 512;

export interface ChunkEventsOptions {
  readonly maxEvents?: number;
  readonly maxBytes?: number;
  readonly envelopeOverheadBytes?: number;
}

export interface EventBatchChunk {
  readonly events: readonly EventFrame[];
  readonly estimatedBytes: number;
}

/**
 * Packs authoritative EventFrames into bounded batches strictly respecting
 * ADR-0008 / Issue #44 limits: `<= 100 events` AND `<= 1 MiB` per batch.
 */
export function chunkEventsForBackfill(
  events: readonly EventFrame[],
  options: ChunkEventsOptions = {},
): EventBatchChunk[] {
  const maxEvents = Math.max(
    1,
    Math.min(
      options.maxEvents ?? MACHINE_BACKFILL_MAX_BATCH_EVENTS,
      MACHINE_BACKFILL_MAX_BATCH_EVENTS,
    ),
  );
  const maxBytes = Math.max(
    1024,
    Math.min(
      options.maxBytes ?? MACHINE_BACKFILL_MAX_BATCH_BYTES,
      MACHINE_BACKFILL_MAX_BATCH_BYTES,
    ),
  );
  const overhead = options.envelopeOverheadBytes ?? ENVELOPE_OVERHEAD_RESERVE_BYTES;
  const payloadBudget = Math.max(512, maxBytes - overhead);

  const chunks: EventBatchChunk[] = [];
  let current: EventFrame[] = [];
  let currentBytes = 2; // "[]"

  for (const frame of events) {
    const serializedBytes = utf8ByteLength(JSON.stringify(frame));
    const separatorBytes = current.length > 0 ? 1 : 0; // ","

    if (
      current.length > 0 &&
      (current.length >= maxEvents ||
        currentBytes + separatorBytes + serializedBytes > payloadBudget)
    ) {
      chunks.push({ events: current, estimatedBytes: currentBytes + overhead });
      current = [];
      currentBytes = 2;
    }

    current.push(frame);
    currentBytes += (current.length > 1 ? 1 : 0) + serializedBytes;
  }

  if (current.length > 0) {
    chunks.push({ events: current, estimatedBytes: currentBytes + overhead });
  }

  return chunks;
}

export interface HubSyncBackfillStats {
  readonly backfillBatchesSent: number;
  readonly backfillEventsSent: number;
  readonly liveBatchesSent: number;
  readonly liveEventsSent: number;
  readonly maxBatchEvents: number;
  readonly maxBatchBytes: number;
  readonly lastHubEpochId: string | null;
  readonly lastAckedMachineSeq: number;
}

export interface MachineHubSyncClientOptions {
  readonly credentials: MachineHubCredentials;
  readonly store: MachineStore;
  readonly capabilities: readonly string[];
  readonly getMachineState: () => MachineState;
  readonly attachRemoteConnection: (connection: TransportConnection) => StreamMux;
  readonly backoff?: BackoffOptions;
  readonly backfillMaxBatchEvents?: number;
  readonly backfillMaxBatchBytes?: number;
  readonly backfillYieldMs?: number;
  readonly onSyncError?: (err: unknown) => void;
}

function isLoopbackWsUrl(wsUrl: string): boolean {
  try {
    const parsed = new URL(wsUrl);
    return parsed.protocol === "ws:" && isLoopbackHostname(parsed.hostname);
  } catch {
    return false;
  }
}

function delay(ms: number): Promise<void> {
  if (ms <= 0) {
    return new Promise((resolve) => setImmediate(resolve));
  }
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref();
  });
}

export class MachineHubSyncClient {
  readonly credentials: MachineHubCredentials;

  private readonly store: MachineStore;
  private readonly getMachineState: () => MachineState;
  private readonly attachRemoteConnection: (connection: TransportConnection) => StreamMux;
  private readonly adapter: WssOutboundAdapter;
  private readonly backfillMaxBatchEvents: number;
  private readonly backfillMaxBatchBytes: number;
  private readonly backfillYieldMs: number;
  private readonly onSyncError: ((err: unknown) => void) | undefined;

  private activeConnection: TransportConnection | null = null;
  private activeMux: StreamMux | null = null;
  private synced = false;
  private closed = false;
  private syncGeneration = 0;

  private readonly pendingLiveEvents: EventFrame[] = [];
  private flushingLive = false;

  private backfillBatchesSent = 0;
  private backfillEventsSent = 0;
  private liveBatchesSent = 0;
  private liveEventsSent = 0;
  private maxBatchEvents = 0;
  private maxBatchBytes = 0;
  private lastHubEpochId: string | null = null;
  private lastAckedMachineSeq = 0;

  private readonly syncWaiters: Array<() => void> = [];
  private readonly unsubConnect: () => void;
  private readonly unsubDisconnect: () => void;

  constructor(options: MachineHubSyncClientOptions) {
    this.credentials = options.credentials;
    this.store = options.store;
    this.getMachineState = options.getMachineState;
    this.attachRemoteConnection = options.attachRemoteConnection;
    this.backfillMaxBatchEvents =
      options.backfillMaxBatchEvents ?? MACHINE_BACKFILL_MAX_BATCH_EVENTS;
    this.backfillMaxBatchBytes = options.backfillMaxBatchBytes ?? MACHINE_BACKFILL_MAX_BATCH_BYTES;
    this.backfillYieldMs = options.backfillYieldMs ?? DEFAULT_BACKFILL_YIELD_MS;
    this.onSyncError = options.onSyncError;

    this.adapter = new WssOutboundAdapter({
      url: options.credentials.wsUrl,
      allowInsecureLoopbackWs: isLoopbackWsUrl(options.credentials.wsUrl),
      role: "machine",
      deviceId: options.credentials.deviceId,
      epochId: options.store.getEpochId(),
      token: options.credentials.credential,
      capabilities: options.capabilities,
      autoReconnect: true,
      ...(options.backoff !== undefined ? { backoff: options.backoff } : {}),
    });

    this.unsubConnect = this.adapter.onConnect((connection) => {
      this.handleConnected(connection);
    });

    this.unsubDisconnect = this.adapter.onDisconnect(() => {
      this.activeConnection = null;
      this.activeMux = null;
      this.synced = false;
      this.pendingLiveEvents.length = 0;
    });
  }

  get state(): WssAdapterState {
    return this.adapter.state;
  }

  get isSynced(): boolean {
    return this.synced && this.activeMux !== null && this.activeMux.state === "open";
  }

  getStats(): HubSyncBackfillStats {
    return {
      backfillBatchesSent: this.backfillBatchesSent,
      backfillEventsSent: this.backfillEventsSent,
      liveBatchesSent: this.liveBatchesSent,
      liveEventsSent: this.liveEventsSent,
      maxBatchEvents: this.maxBatchEvents,
      maxBatchBytes: this.maxBatchBytes,
      lastHubEpochId: this.lastHubEpochId,
      lastAckedMachineSeq: this.lastAckedMachineSeq,
    };
  }

  start(): void {
    if (this.closed) {
      return;
    }
    void this.adapter.connect().catch(() => {
      // WssOutboundAdapter manages auto-reconnect backoff; never crash local daemon startup
    });
  }

  reconnectNow(): void {
    if (!this.closed) {
      this.adapter.reconnectNow();
    }
  }

  waitForSynced(timeoutMs = 10_000): Promise<void> {
    if (this.isSynced) {
      return Promise.resolve();
    }
    if (this.closed) {
      return Promise.reject(new Error("MachineHubSyncClient is closed"));
    }
    return new Promise<void>((resolve, reject) => {
      let done = false;
      const onSynced = (): void => {
        if (done) {
          return;
        }
        done = true;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        if (done) {
          return;
        }
        done = true;
        const idx = this.syncWaiters.indexOf(onSynced);
        if (idx !== -1) {
          this.syncWaiters.splice(idx, 1);
        }
        reject(new Error(`Timed out waiting for Hub sync after ${timeoutMs}ms`));
      }, timeoutMs);
      timer.unref();
      this.syncWaiters.push(onSynced);
    });
  }

  enqueueLiveEvent(frame: EventFrame): void {
    if (this.closed || this.activeMux === null || this.activeMux.state !== "open") {
      // Durable events in machine.db will be backfilled automatically upon reconnect.
      return;
    }
    this.pendingLiveEvents.push(frame);
    if (this.synced) {
      void this.flushLiveQueue();
    }
  }

  async flushDrainingStatus(drainingEvent: EventFrame, timeoutMs = 500): Promise<void> {
    const mux = this.activeMux;
    if (this.closed || mux === null || mux.state !== "open") {
      return;
    }
    const machine = this.getMachineState();
    const payload: HubMachineSyncBatchParams = {
      machineId: machine.machineId,
      epochId: this.store.getEpochId(),
      priority: "live",
      batchId: `drain-${randomUUID()}`,
      machine,
      events: [drainingEvent],
    };

    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      await Promise.race([
        mux.request("hub.machine.sync.push", payload as unknown as JsonObject, { timeoutMs }),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, timeoutMs);
          timer.unref();
        }),
      ]);
    } catch {
      // Best-effort draining notification during shutdown
    } finally {
      if (timer !== null) {
        clearTimeout(timer);
      }
    }
  }

  async close(): Promise<void> {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.synced = false;
    this.syncGeneration += 1;
    this.pendingLiveEvents.length = 0;
    this.unsubConnect();
    this.unsubDisconnect();
    this.activeConnection = null;
    this.activeMux = null;
    await this.adapter.close({ code: 1000, reason: "machine_shutdown" });
  }

  private handleConnected(connection: TransportConnection): void {
    if (this.closed) {
      connection.close({ code: 1000, reason: "machine_shutdown" });
      return;
    }
    const generation = ++this.syncGeneration;
    const mux = this.attachRemoteConnection(connection);
    this.activeConnection = connection;
    this.activeMux = mux;
    this.synced = false;

    void this.performSyncHandshakeAndBackfill(generation, connection, mux);
  }

  private isGenerationActive(
    generation: number,
    connection: TransportConnection,
    mux: StreamMux,
  ): boolean {
    return (
      !this.closed &&
      generation === this.syncGeneration &&
      this.activeConnection === connection &&
      this.activeMux === mux &&
      mux.state === "open"
    );
  }

  private async performSyncHandshakeAndBackfill(
    generation: number,
    connection: TransportConnection,
    mux: StreamMux,
  ): Promise<void> {
    try {
      const machine = this.getMachineState();
      const epochId = this.store.getEpochId();
      const projects: Project[] = this.store.listProjects();
      const sessions: CodingSession[] = this.store.listSessions();

      const helloParams: HubMachineSyncHelloParams = {
        machine,
        epochId,
        machineSeq: this.store.getLatestSeq(),
        projects,
        sessions,
      };

      const rawHelloRes = await mux.request(
        "hub.machine.sync.hello",
        helloParams as unknown as JsonObject,
      );
      if (!this.isGenerationActive(generation, connection, mux)) {
        return;
      }

      const helloResult = hubMachineSyncHelloResultSchema.parse(rawHelloRes);
      this.lastHubEpochId = helloResult.hubEpochId;
      this.lastAckedMachineSeq = helloResult.ackedMachineSeq;

      // Gather all missed durable events from machine.db (global machine events + per-session events)
      const missedEvents: EventFrame[] = [];
      const afterMachineSeq = helloResult.needsFullBackfill ? 0 : helloResult.ackedMachineSeq;
      missedEvents.push(...this.store.getEventsAfter(afterMachineSeq));

      const currentSessions = this.store.listSessions();
      for (const session of currentSessions) {
        const afterSessionSeq = helloResult.needsFullBackfill
          ? 0
          : (helloResult.ackedSessionSeqs[session.sessionId] ?? 0);
        missedEvents.push(...this.store.getSessionEventsAfter(session.sessionId, afterSessionSeq));
      }

      // Send missed events in low-priority idempotent batches (<= 100 events / <= 1 MiB)
      if (missedEvents.length > 0) {
        const chunks = chunkEventsForBackfill(missedEvents, {
          maxEvents: this.backfillMaxBatchEvents,
          maxBytes: this.backfillMaxBatchBytes,
        });

        for (let i = 0; i < chunks.length; i += 1) {
          if (!this.isGenerationActive(generation, connection, mux)) {
            return;
          }
          const chunk = chunks[i];
          if (chunk === undefined || chunk.events.length === 0) {
            continue;
          }

          const batchParams: HubMachineSyncBatchParams = {
            machineId: machine.machineId,
            epochId,
            priority: "backfill",
            batchId: `backfill-${generation}-${i}-${randomUUID()}`,
            events: [...chunk.events],
          };

          const batchBytes = utf8ByteLength(JSON.stringify(batchParams));
          const rawBatchRes = await mux.request(
            "hub.machine.sync.push",
            batchParams as unknown as JsonObject,
          );
          if (!this.isGenerationActive(generation, connection, mux)) {
            return;
          }

          const batchRes = hubMachineSyncBatchResultSchema.parse(rawBatchRes);
          this.backfillBatchesSent += 1;
          this.backfillEventsSent += chunk.events.length;
          this.maxBatchEvents = Math.max(this.maxBatchEvents, chunk.events.length);
          this.maxBatchBytes = Math.max(this.maxBatchBytes, batchBytes);
          this.lastHubEpochId = batchRes.hubEpochId;
          this.lastAckedMachineSeq = Math.max(this.lastAckedMachineSeq, batchRes.ackedMachineSeq);

          // Low-priority yield between batches so control-plane RPCs & live traffic are never starved
          if (i + 1 < chunks.length) {
            await delay(this.backfillYieldMs);
          }
        }
      }

      if (!this.isGenerationActive(generation, connection, mux)) {
        return;
      }

      this.synced = true;
      await this.flushLiveQueue();

      const waiters = this.syncWaiters.splice(0);
      for (const resolveWaiter of waiters) {
        resolveWaiter();
      }
    } catch (err) {
      this.onSyncError?.(err);
    }
  }

  private async flushLiveQueue(): Promise<void> {
    if (this.flushingLive || this.closed || !this.synced) {
      return;
    }
    const mux = this.activeMux;
    if (mux === null || mux.state !== "open") {
      return;
    }

    this.flushingLive = true;
    try {
      while (
        !this.closed &&
        this.synced &&
        this.activeMux === mux &&
        mux.state === "open" &&
        this.pendingLiveEvents.length > 0
      ) {
        const drained = this.pendingLiveEvents.splice(0);
        const chunks = chunkEventsForBackfill(drained, {
          maxEvents: this.backfillMaxBatchEvents,
          maxBytes: this.backfillMaxBatchBytes,
        });
        const machine = this.getMachineState();
        const epochId = this.store.getEpochId();

        for (const chunk of chunks) {
          if (this.closed || this.activeMux !== mux || mux.state !== "open") {
            return;
          }
          const batchParams: HubMachineSyncBatchParams = {
            machineId: machine.machineId,
            epochId,
            priority: "live",
            batchId: `live-${randomUUID()}`,
            machine,
            events: [...chunk.events],
          };
          const batchBytes = utf8ByteLength(JSON.stringify(batchParams));
          const rawRes = await mux.request(
            "hub.machine.sync.push",
            batchParams as unknown as JsonObject,
          );
          const batchRes = hubMachineSyncBatchResultSchema.parse(rawRes);
          this.liveBatchesSent += 1;
          this.liveEventsSent += chunk.events.length;
          this.maxBatchEvents = Math.max(this.maxBatchEvents, chunk.events.length);
          this.maxBatchBytes = Math.max(this.maxBatchBytes, batchBytes);
          this.lastHubEpochId = batchRes.hubEpochId;
          this.lastAckedMachineSeq = Math.max(this.lastAckedMachineSeq, batchRes.ackedMachineSeq);
        }
      }
    } catch (err) {
      this.onSyncError?.(err);
    } finally {
      this.flushingLive = false;
    }
  }
}
