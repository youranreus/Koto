import { createHash, randomUUID } from "node:crypto";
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
  MAX_TEXT_FRAME_BYTES,
  type StreamMux,
  type TransportConnection,
  utf8ByteLength,
  type WssAdapterState,
  WssOutboundAdapter,
} from "@koto/transport";
import type { MachineHubCredentials } from "./hub-credentials.ts";
import type { MachineStore } from "./store.ts";

export const DEFAULT_BACKFILL_YIELD_MS = 10;
export const DEFAULT_SYNC_RETRY_DELAY_MS = 250;
export const DEFAULT_MAX_SYNC_RETRY_DELAY_MS = 5_000;
export const DEFAULT_MAX_SYNC_RETRIES_BEFORE_RECONNECT = 3;
export const DEFAULT_MAX_LIVE_PUSH_RETRIES = 2;
export const DEFAULT_MAX_PENDING_LIVE_EVENTS = 1_000;
const ENVELOPE_OVERHEAD_RESERVE_BYTES = 512;
const MAX_OVERFLOW_BACKFILL_PASSES = 5;

function summarizeForTransfer(frame: EventFrame): EventFrame {
  const { sessionId, turnId, projectId, text, toolCall } = frame.payload;
  const summary: JsonObject = {};
  for (const [k, v] of Object.entries({ sessionId, turnId, projectId })) {
    if (typeof v === "string") summary[k] = v;
  }
  if (typeof text === "string") summary.text = text.slice(0, 1024).replace(/[\uD800-\uDBFF]$/, "");
  if (toolCall && typeof toolCall === "object" && !Array.isArray(toolCall)) {
    const { rawInput: _input, rawOutput: _output, ...rest } = toolCall;
    summary.toolCall =
      utf8ByteLength(JSON.stringify(rest)) < 8192
        ? rest
        : {
            toolCallId: toolCall.toolCallId ?? "",
            title: String(toolCall.title ?? "").slice(0, 256),
            status: toolCall.status ?? "completed",
          };
  }
  return { ...frame, payload: summary };
}

export interface ChunkEventsOptions {
  readonly maxEvents?: number;
  readonly maxBytes?: number;
  readonly envelopeOverheadBytes?: number;
  /**
   * Optional template of the exact `hub.machine.sync.push` params (without `events`)
   * so chunking accounts for the exact UTF-8 byte length of the full serialized payload,
   * including `machine: MachineState` and all envelope fields.
   */
  readonly batchEnvelope?: Omit<HubMachineSyncBatchParams, "events">;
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
  return [...backfillChunks(events, options)];
}

// Keep sizing lazy: the previous acknowledgement changes the next byte budget.
function* backfillChunks(
  events: readonly EventFrame[],
  options: ChunkEventsOptions,
): Generator<EventBatchChunk> {
  const maxEvents = Math.max(
    1,
    Math.min(
      options.maxEvents ?? MACHINE_BACKFILL_MAX_BATCH_EVENTS,
      MACHINE_BACKFILL_MAX_BATCH_EVENTS,
    ),
  );
  const maxBytes = () =>
    Math.max(
      1024,
      Math.min(
        options.maxBytes ?? MACHINE_BACKFILL_MAX_BATCH_BYTES,
        MACHINE_BACKFILL_MAX_BATCH_BYTES,
      ),
    );
  const emptyEnvelopeBytes =
    options.batchEnvelope !== undefined
      ? utf8ByteLength(JSON.stringify({ ...options.batchEnvelope, events: [] }))
      : (options.envelopeOverheadBytes ?? ENVELOPE_OVERHEAD_RESERVE_BYTES) + 2;
  let payloadBudget = Math.max(0, maxBytes() - emptyEnvelopeBytes);
  let current: EventFrame[] = [];
  let currentEventsBytes = 0;

  for (const frame of events) {
    const serializedBytes = utf8ByteLength(JSON.stringify(frame));
    const separatorBytes = current.length > 0 ? 1 : 0; // ","

    if (
      current.length > 0 &&
      (current.length >= maxEvents ||
        currentEventsBytes + separatorBytes + serializedBytes > payloadBudget)
    ) {
      yield {
        events: current,
        estimatedBytes: emptyEnvelopeBytes + currentEventsBytes,
      };
      payloadBudget = Math.max(0, maxBytes() - emptyEnvelopeBytes);
      current = [];
      currentEventsBytes = 0;
    }

    current.push(frame);
    currentEventsBytes += (current.length > 1 ? 1 : 0) + serializedBytes;
  }

  if (current.length > 0) {
    yield {
      events: current,
      estimatedBytes: emptyEnvelopeBytes + currentEventsBytes,
    };
  }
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
  readonly syncRetryDelayMs?: number;
  readonly maxSyncRetryDelayMs?: number;
  readonly maxSyncRetriesBeforeReconnect?: number;
  readonly maxLivePushRetries?: number;
  readonly maxPendingLiveEvents?: number;
  readonly onSynced?: () => void;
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
  private readonly syncRetryDelayMs: number;
  private readonly maxSyncRetryDelayMs: number;
  private readonly maxSyncRetriesBeforeReconnect: number;
  private readonly maxLivePushRetries: number;
  private readonly maxPendingLiveEvents: number;
  private readonly onSynced: (() => void) | undefined;
  private readonly onSyncError: ((err: unknown) => void) | undefined;

  private activeConnection: TransportConnection | null = null;
  private activeMux: StreamMux | null = null;
  private synced = false;
  private supportsParts = false;
  private supportsHtml = false;
  private supportsContent = false;
  private readonly deferredChannels = new Set<string>();
  private closed = false;
  private syncGeneration = 0;

  private readonly pendingLiveEvents: EventFrame[] = [];
  private flushingLive = false;
  private livePushFailures = 0;
  private liveQueueOverflowed = false;
  private handshakeRetryTimer: ReturnType<typeof setTimeout> | null = null;
  private liveRetryTimer: ReturnType<typeof setTimeout> | null = null;

  private backfillBatchesSent = 0;
  private backfillEventsSent = 0;
  private liveBatchesSent = 0;
  private liveEventsSent = 0;
  private maxBatchEvents = 0;
  private maxBatchBytes = 0;
  private lastHubEpochId: string | null = null;
  private lastAckedMachineSeq = 0;

  private readonly syncWaiters: Array<{
    readonly resolve: () => void;
    readonly reject: (err: Error) => void;
  }> = [];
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
    this.syncRetryDelayMs = Math.max(10, options.syncRetryDelayMs ?? DEFAULT_SYNC_RETRY_DELAY_MS);
    this.maxSyncRetryDelayMs = Math.max(
      this.syncRetryDelayMs,
      options.maxSyncRetryDelayMs ?? DEFAULT_MAX_SYNC_RETRY_DELAY_MS,
    );
    this.maxSyncRetriesBeforeReconnect = Math.max(
      1,
      options.maxSyncRetriesBeforeReconnect ?? DEFAULT_MAX_SYNC_RETRIES_BEFORE_RECONNECT,
    );
    this.maxLivePushRetries = Math.max(
      0,
      options.maxLivePushRetries ?? DEFAULT_MAX_LIVE_PUSH_RETRIES,
    );
    this.maxPendingLiveEvents = Math.max(
      1,
      options.maxPendingLiveEvents ?? DEFAULT_MAX_PENDING_LIVE_EVENTS,
    );
    this.onSynced = options.onSynced;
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
      this.clearRetryTimers();
      this.activeConnection = null;
      this.activeMux = null;
      this.synced = false;
      this.livePushFailures = 0;
      this.liveQueueOverflowed = false;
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
      const waiter = {
        resolve: () => {
          if (done) {
            return;
          }
          done = true;
          clearTimeout(timer);
          resolve();
        },
        reject: (err: Error) => {
          if (done) {
            return;
          }
          done = true;
          clearTimeout(timer);
          reject(err);
        },
      };
      const timer = setTimeout(() => {
        if (done) {
          return;
        }
        done = true;
        const idx = this.syncWaiters.indexOf(waiter);
        if (idx !== -1) {
          this.syncWaiters.splice(idx, 1);
        }
        reject(new Error(`Timed out waiting for Hub sync after ${timeoutMs}ms`));
      }, timeoutMs);
      timer.unref();
      this.syncWaiters.push(waiter);
    });
  }

  enqueueLiveEvent(frame: EventFrame): void {
    if (this.closed || this.activeMux === null || this.activeMux.state !== "open") {
      // Durable events in machine.db will be backfilled automatically upon reconnect.
      return;
    }
    if (!this.synced) {
      if (this.pendingLiveEvents.length >= this.maxPendingLiveEvents) {
        // Cap live queue while unsynced; durable SQLite backfill catches up once handshake succeeds.
        this.pendingLiveEvents.length = 0;
        this.liveQueueOverflowed = true;
        return;
      }
      this.pendingLiveEvents.push(frame);
      return;
    }

    if (this.pendingLiveEvents.length >= this.maxPendingLiveEvents) {
      this.pendingLiveEvents.length = 0;
      this.triggerResyncAfterLiveFailure();
      return;
    }
    this.pendingLiveEvents.push(frame);
    void this.flushLiveQueue();
  }

  async flushDrainingStatus(drainingEvent: EventFrame, timeoutMs = 500): Promise<void> {
    const mux = this.activeMux;
    if (this.closed || mux === null || mux.state !== "open") {
      return;
    }
    // Remove duplicate drainingEvent from pendingLiveEvents if broadcastEvent enqueued it
    for (let i = this.pendingLiveEvents.length - 1; i >= 0; i -= 1) {
      const queued = this.pendingLiveEvents[i];
      if (
        queued !== undefined &&
        queued.channel === drainingEvent.channel &&
        queued.epochId === drainingEvent.epochId &&
        queued.seq === drainingEvent.seq
      ) {
        this.pendingLiveEvents.splice(i, 1);
      }
    }

    const machine = this.getMachineState();
    // Omit top-level `machine` wrapper because `drainingEvent` already carries `payload.machine`,
    // preventing Hub from emitting duplicate `machine.status_changed` hubSeq events.
    const payload: HubMachineSyncBatchParams = {
      machineId: machine.machineId,
      epochId: this.store.getEpochId(),
      priority: "live",
      batchId: `drain-${randomUUID()}`,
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
    this.clearRetryTimers();
    this.pendingLiveEvents.length = 0;
    this.livePushFailures = 0;
    this.liveQueueOverflowed = false;
    this.unsubConnect();
    this.unsubDisconnect();
    this.activeConnection = null;
    this.activeMux = null;

    const waiters = this.syncWaiters.splice(0);
    for (const waiter of waiters) {
      waiter.reject(new Error("MachineHubSyncClient is closed"));
    }

    await this.adapter.close({ code: 1000, reason: "machine_shutdown" });
  }

  private clearRetryTimers(): void {
    if (this.handshakeRetryTimer !== null) {
      clearTimeout(this.handshakeRetryTimer);
      this.handshakeRetryTimer = null;
    }
    if (this.liveRetryTimer !== null) {
      clearTimeout(this.liveRetryTimer);
      this.liveRetryTimer = null;
    }
  }

  private handleConnected(connection: TransportConnection): void {
    if (this.closed) {
      connection.close({ code: 1000, reason: "machine_shutdown" });
      return;
    }
    this.clearRetryTimers();
    const generation = ++this.syncGeneration;
    const mux = this.attachRemoteConnection(connection);
    this.activeConnection = connection;
    this.activeMux = mux;
    this.synced = false;
    this.livePushFailures = 0;
    this.liveQueueOverflowed = false;

    void this.performSyncHandshakeAndBackfill(generation, connection, mux, 0);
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

  private scheduleHandshakeRetry(
    generation: number,
    connection: TransportConnection,
    mux: StreamMux,
    nextAttempt: number,
  ): void {
    if (!this.isGenerationActive(generation, connection, mux)) {
      return;
    }
    if (this.handshakeRetryTimer !== null) {
      clearTimeout(this.handshakeRetryTimer);
    }
    // reconnectNow() only acts on a disconnected adapter. A rejected RPC
    // leaves the socket open, so keep retrying the durable cursor at a bounded rate.
    const retryDelay =
      nextAttempt >= this.maxSyncRetriesBeforeReconnect
        ? this.maxSyncRetryDelayMs
        : Math.min(
            this.syncRetryDelayMs * 2 ** Math.max(0, nextAttempt - 1),
            this.maxSyncRetryDelayMs,
          );
    this.handshakeRetryTimer = setTimeout(() => {
      this.handshakeRetryTimer = null;
      if (this.isGenerationActive(generation, connection, mux)) {
        void this.performSyncHandshakeAndBackfill(generation, connection, mux, nextAttempt);
      }
    }, retryDelay);
    this.handshakeRetryTimer.unref();
  }

  private triggerResyncAfterLiveFailure(): void {
    const connection = this.activeConnection;
    const mux = this.activeMux;
    if (this.closed || connection === null || mux === null || mux.state !== "open") {
      return;
    }
    this.synced = false;
    this.liveQueueOverflowed = true;
    const generation = ++this.syncGeneration;
    this.clearRetryTimers();
    this.scheduleHandshakeRetry(generation, connection, mux, 1);
  }

  private gatherMissedEvents(
    afterMachineSeq: number,
    ackedSessionSeqs: Readonly<Record<string, number>>,
    fullBackfill: boolean,
  ): EventFrame[] {
    const missedEvents: EventFrame[] = [];
    missedEvents.push(...this.store.getEventsAfter(fullBackfill ? 0 : afterMachineSeq));

    const currentSessions = this.store.listSessions();
    for (const session of currentSessions) {
      const afterSessionSeq = fullBackfill ? 0 : (ackedSessionSeqs[session.sessionId] ?? 0);
      missedEvents.push(...this.store.getSessionEventsAfter(session.sessionId, afterSessionSeq));
    }
    return missedEvents;
  }

  private async performSyncHandshakeAndBackfill(
    generation: number,
    connection: TransportConnection,
    mux: StreamMux,
    attempt: number,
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
      this.supportsHtml = (rawHelloRes as JsonObject).htmlSnapshotVersion === 1;
      this.supportsParts = (rawHelloRes as JsonObject).syncPartVersion === 1;
      this.supportsContent = (rawHelloRes as JsonObject).syncContentVersion === 1;
      this.deferredChannels.clear();
      this.lastHubEpochId = helloResult.hubEpochId;
      this.lastAckedMachineSeq = helloResult.ackedMachineSeq;

      if (this.supportsHtml) {
        for (const pending of this.store.pendingHtmlUploads(this.credentials.hubId)) {
          if (!this.isGenerationActive(generation, connection, mux)) return;
          await this.uploadHtml(mux, pending.sessionId, pending.snapshotId, pending.turnId);
          this.store.finishHtmlUpload(
            this.credentials.hubId,
            pending.sessionId,
            pending.snapshotId,
          );
        }
      }

      let cursorMachineSeq = helloResult.needsFullBackfill ? 0 : helloResult.ackedMachineSeq;
      const cursorSessionSeqs: Record<string, number> = helloResult.needsFullBackfill
        ? {}
        : { ...helloResult.ackedSessionSeqs };
      let fullBackfillPass = helloResult.needsFullBackfill;

      for (let pass = 0; pass <= MAX_OVERFLOW_BACKFILL_PASSES; pass += 1) {
        // Clear overflow flag BEFORE reading SQLite so any overflow during this pass triggers a follow-up pass.
        this.liveQueueOverflowed = false;

        const missedEvents = this.gatherMissedEvents(
          cursorMachineSeq,
          cursorSessionSeqs,
          fullBackfillPass,
        );
        fullBackfillPass = false;

        if (missedEvents.length > 0) {
          const maxIndexPlaceholder = String(Math.max(missedEvents.length, 1)).replace(/./g, "9");
          const backfillEnvelope: Omit<HubMachineSyncBatchParams, "events"> = {
            machineId: machine.machineId,
            epochId,
            priority: "backfill",
            batchId: `backfill-${generation}-${pass}-${maxIndexPlaceholder}-${"0".repeat(36)}`,
          };
          const ceiling = Math.min(this.backfillMaxBatchBytes, MACHINE_BACKFILL_MAX_BATCH_BYTES);
          let budget = ceiling;
          const chunks = backfillChunks(this.readyEvents(missedEvents), {
            maxEvents: this.backfillMaxBatchEvents,
            get maxBytes() {
              return budget;
            },
            batchEnvelope: backfillEnvelope,
          });

          let i = 0;
          for (const chunk of chunks) {
            if (i > 0) await delay(this.backfillYieldMs);
            if (!this.isGenerationActive(generation, connection, mux)) {
              return;
            }
            i++;

            const batchParams: HubMachineSyncBatchParams = {
              machineId: machine.machineId,
              epochId,
              priority: "backfill",
              batchId: `backfill-${generation}-${pass}-${i}-${randomUUID()}`,
              events: [...chunk.events],
            };

            const batchBytes = utf8ByteLength(JSON.stringify(batchParams));
            const sent = performance.now();
            const rawBatchRes = await this.pushBatch(mux, batchParams, batchBytes);
            const elapsed = performance.now() - sent;
            // One batch in flight. Back off when its RTT consumes most of the
            // interactive deadline; recover gradually on a healthy connection.
            if (elapsed >= 150)
              budget = Math.min(ceiling, Math.max(64 * 1024, Math.floor(budget / 2)));
            else if (elapsed < 75) budget = Math.min(ceiling, budget + 64 * 1024);
            if (!this.isGenerationActive(generation, connection, mux)) {
              return;
            }

            const batchRes = hubMachineSyncBatchResultSchema.parse(rawBatchRes);
            if (chunk.events[0]?.channel.startsWith("session:")) {
              await this.serviceDirectory(mux, batchParams);
            }
            this.backfillBatchesSent += 1;
            this.backfillEventsSent += chunk.events.length;
            this.maxBatchEvents = Math.max(this.maxBatchEvents, chunk.events.length);
            this.lastHubEpochId = batchRes.hubEpochId;
            this.lastAckedMachineSeq = Math.max(this.lastAckedMachineSeq, batchRes.ackedMachineSeq);
            cursorMachineSeq = Math.max(cursorMachineSeq, batchRes.ackedMachineSeq);
            for (const [sid, sseq] of Object.entries(batchRes.ackedSessionSeqs)) {
              cursorSessionSeqs[sid] = Math.max(cursorSessionSeqs[sid] ?? 0, sseq);
            }
          }
        }

        if (!this.liveQueueOverflowed) {
          break;
        }
      }

      if (!this.isGenerationActive(generation, connection, mux)) {
        return;
      }

      this.synced = true;
      this.livePushFailures = 0;
      await this.flushLiveQueue();

      if (this.isGenerationActive(generation, connection, mux) && this.synced) {
        const waiters = this.syncWaiters.splice(0);
        for (const waiter of waiters) {
          waiter.resolve();
        }
        try {
          this.onSynced?.();
        } catch {
          // Non-fatal post-sync hook failure
        }
      }
    } catch (err) {
      this.onSyncError?.(err);
      this.scheduleHandshakeRetry(generation, connection, mux, attempt + 1);
    }
  }

  // Directory and session cursors are independent. Never advance a session
  // past an untransferable record. Its full history stays in SQLite for replay.
  private readyEvents(events: EventFrame[]) {
    const directory: EventFrame[] = [];
    const sessions: EventFrame[] = [];
    const legacyBudget = this.supportsParts
      ? 16 * MACHINE_BACKFILL_MAX_BATCH_BYTES
      : MAX_TEXT_FRAME_BYTES;
    for (const frame of events) {
      if (frame.channel === "events") {
        directory.push(frame);
        continue;
      }
      if (this.deferredChannels.has(frame.channel)) continue;
      const legacyLimit =
        !this.supportsParts &&
        frame.event !== "session.tool_call" &&
        frame.event !== "session.tool_call.updated"
          ? MACHINE_BACKFILL_MAX_BATCH_BYTES
          : legacyBudget;
      if (!this.supportsContent && utf8ByteLength(JSON.stringify(frame)) > legacyLimit - 4096) {
        this.deferredChannels.add(frame.channel);
        const error = new Error(`Deferred oversized sync event ${frame.channel} at ${frame.seq}`);
        if (this.onSyncError) this.onSyncError(error);
        else console.warn(error.message);
        continue;
      }
      sessions.push(frame);
    }
    return directory.concat(sessions);
  }

  private async uploadHtml(mux: StreamMux, sessionId: string, snapshotId: string, turnId: string) {
    for (let offset = 0; this.store.getSession(sessionId); offset += 256 * 1024) {
      const chunk = this.store.htmlSnapshots.chunk({ sessionId, snapshotId, offset });
      await mux.request("hub.machine.sync.html", { ...chunk, turnId });
      if (offset + 256 * 1024 >= chunk.size) break;
    }
  }

  private async pushBatch(mux: StreamMux, batch: HubMachineSyncBatchParams, bytes: number) {
    // Send page bytes before acknowledging or forwarding the reference. The
    // durable event cursor also provides replay after interrupted uploads.
    // Legacy Hubs advance event cursors without receiving the bytes. Persist
    // the outstanding references before pushing, including during live sync.
    for (const frame of batch.events) {
      const { sessionId, turnId, toolCall } = frame.payload;
      if (
        frame.event !== "session.tool_call" ||
        typeof sessionId !== "string" ||
        typeof turnId !== "string" ||
        !toolCall ||
        typeof toolCall !== "object" ||
        Array.isArray(toolCall) ||
        toolCall.kind !== "html_render" ||
        typeof toolCall.toolCallId !== "string" ||
        !/^html:[0-9a-f]{64}$/.test(toolCall.toolCallId)
      )
        continue;
      const snapshotId = toolCall.toolCallId.slice(5);
      if (this.supportsHtml) await this.uploadHtml(mux, sessionId, snapshotId, turnId);
      else this.store.deferHtmlUpload(this.credentials.hubId, sessionId, snapshotId, turnId);
    }
    if (
      (!this.supportsParts && !this.supportsContent) ||
      bytes <= MACHINE_BACKFILL_MAX_BATCH_BYTES ||
      batch.events.length !== 1 ||
      !batch.events[0]?.channel.startsWith("session:")
    ) {
      this.maxBatchBytes = Math.max(this.maxBatchBytes, bytes);
      return mux.request("hub.machine.sync.push", batch as unknown as JsonObject);
    }
    const [frame] = batch.events;
    if (!frame) throw new Error("Empty sync batch");
    const content =
      this.supportsContent &&
      (!this.supportsParts ||
        bytes > 16 * MACHINE_BACKFILL_MAX_BATCH_BYTES ||
        frame.event === "session.assistant_message" ||
        frame.event === "session.user_message");
    const encoded = Buffer.from(JSON.stringify(content ? frame.payload : batch));
    const digest = content ? createHash("sha256") : undefined;
    // 512 KiB raw stays below the batch budget after base64 and RPC framing.
    const size = MACHINE_BACKFILL_MAX_BATCH_BYTES / 2;
    for (let offset = 0; offset < encoded.length; offset += size) {
      const last = offset + size >= encoded.length;
      const slice = encoded.subarray(offset, offset + size);
      digest?.update(slice);
      const part = {
        id: batch.batchId,
        index: offset / size,
        last,
        data: slice.toString("base64"),
        ...(last && digest
          ? {
              sha256: digest.digest("hex"),
              batch: { ...batch, events: [summarizeForTransfer(frame)] },
            }
          : {}),
      };
      this.maxBatchBytes = Math.max(this.maxBatchBytes, utf8ByteLength(JSON.stringify(part)));
      const result = await mux.request(
        content ? "hub.machine.sync.content" : "hub.machine.sync.part",
        part as unknown as JsonObject,
      );
      if (last) return result;
      await this.serviceDirectory(mux, batch);
    }
    throw new Error("Empty sync batch");
  }

  private async serviceDirectory(mux: StreamMux, batch: HubMachineSyncBatchParams) {
    // Service new directory events between parts so a long replay cannot
    // hold up a newly created conversation. Retain them until acknowledged.
    const directory = this.pendingLiveEvents.filter((event) => event.channel === "events");
    if (directory.length && this.activeMux === mux) {
      const envelope = {
        machineId: batch.machineId,
        epochId: batch.epochId,
        priority: "live" as const,
        batchId: randomUUID(),
      };
      const [next] = chunkEventsForBackfill(directory, { batchEnvelope: envelope });
      if (next) {
        await this.sendLiveBatch(mux, { ...envelope, events: [...next.events] });
        for (const event of next.events) {
          const index = this.pendingLiveEvents.indexOf(event);
          if (index >= 0) this.pendingLiveEvents.splice(index, 1);
        }
      }
    }
  }

  private async sendLiveBatch(
    mux: StreamMux,
    batchParams: HubMachineSyncBatchParams,
  ): Promise<void> {
    const batchBytes = utf8ByteLength(JSON.stringify(batchParams));
    const rawRes = await this.pushBatch(mux, batchParams, batchBytes);
    const batchRes = hubMachineSyncBatchResultSchema.parse(rawRes);
    this.liveBatchesSent += 1;
    this.liveEventsSent += batchParams.events.length;
    this.maxBatchEvents = Math.max(this.maxBatchEvents, batchParams.events.length);
    this.lastHubEpochId = batchRes.hubEpochId;
    this.lastAckedMachineSeq = Math.max(this.lastAckedMachineSeq, batchRes.ackedMachineSeq);
  }

  private async flushLiveQueue(): Promise<void> {
    if (this.flushingLive || this.closed || !this.synced) {
      return;
    }
    const mux = this.activeMux;
    if (mux === null || mux.state !== "open") {
      return;
    }
    if (this.liveRetryTimer !== null) {
      clearTimeout(this.liveRetryTimer);
      this.liveRetryTimer = null;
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
        const drained = this.readyEvents(this.pendingLiveEvents.splice(0));
        if (!drained.length) continue;
        const machine = this.getMachineState();
        const epochId = this.store.getEpochId();
        const batchIdTemplate = `live-${"0".repeat(36)}`;

        const envelopeWithMachine: Omit<HubMachineSyncBatchParams, "events"> = {
          machineId: machine.machineId,
          epochId,
          priority: "live",
          batchId: batchIdTemplate,
          machine,
        };
        const envelopeWithoutMachine: Omit<HubMachineSyncBatchParams, "events"> = {
          machineId: machine.machineId,
          epochId,
          priority: "live",
          batchId: batchIdTemplate,
        };

        const effectiveMaxBytes = Math.max(
          1024,
          Math.min(this.backfillMaxBatchBytes, MACHINE_BACKFILL_MAX_BATCH_BYTES),
        );
        const emptyWithMachineBytes = utf8ByteLength(
          JSON.stringify({ ...envelopeWithMachine, events: [] }),
        );
        let maxSingleEventBytes = 0;
        for (const frame of drained) {
          const len = utf8ByteLength(JSON.stringify(frame));
          if (len > maxSingleEventBytes) {
            maxSingleEventBytes = len;
          }
        }

        const mustSplitMachineState =
          emptyWithMachineBytes + maxSingleEventBytes > effectiveMaxBytes;
        const chunks = chunkEventsForBackfill(drained, {
          maxEvents: this.backfillMaxBatchEvents,
          maxBytes: effectiveMaxBytes,
          batchEnvelope: mustSplitMachineState ? envelopeWithoutMachine : envelopeWithMachine,
        });

        let sentEventCount = 0;
        try {
          if (mustSplitMachineState && emptyWithMachineBytes <= effectiveMaxBytes) {
            if (this.closed || this.activeMux !== mux || mux.state !== "open") {
              return;
            }
            await this.sendLiveBatch(mux, {
              machineId: machine.machineId,
              epochId,
              priority: "live",
              batchId: `live-${randomUUID()}`,
              machine,
              events: [],
            });
          }

          for (const chunk of chunks) {
            if (this.closed || this.activeMux !== mux || mux.state !== "open") {
              return;
            }
            const batchParams: HubMachineSyncBatchParams = {
              machineId: machine.machineId,
              epochId,
              priority: "live",
              batchId: `live-${randomUUID()}`,
              ...(!mustSplitMachineState ? { machine } : {}),
              events: [...chunk.events],
            };
            await this.sendLiveBatch(mux, batchParams);
            sentEventCount += chunk.events.length;
            this.livePushFailures = 0;
          }
        } catch (err) {
          this.onSyncError?.(err);
          if (this.closed || this.activeMux !== mux || mux.state !== "open") {
            return;
          }
          const unsentEvents = drained.slice(sentEventCount);
          this.livePushFailures += 1;
          if (
            this.livePushFailures > this.maxLivePushRetries ||
            unsentEvents.length + this.pendingLiveEvents.length > this.maxPendingLiveEvents
          ) {
            this.pendingLiveEvents.length = 0;
            this.livePushFailures = 0;
            this.triggerResyncAfterLiveFailure();
            return;
          }
          if (unsentEvents.length > 0) {
            this.pendingLiveEvents.unshift(...unsentEvents);
          }
          const retryDelay = Math.min(
            this.syncRetryDelayMs * 2 ** (this.livePushFailures - 1),
            this.maxSyncRetryDelayMs,
          );
          this.liveRetryTimer = setTimeout(() => {
            this.liveRetryTimer = null;
            void this.flushLiveQueue();
          }, retryDelay);
          this.liveRetryTimer.unref();
          return;
        }
      }
    } finally {
      this.flushingLive = false;
    }
  }
}
