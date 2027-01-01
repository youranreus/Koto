import { channel as diagnosticsChannel } from "node:diagnostics_channel";
import {
  type EphemeralFrame,
  type EventFrame,
  ephemeralFrameSchema,
  eventFrameSchema,
  type HelloAckFrame,
  type HelloFrame,
  type JsonObject,
  type JsonValue,
  type KotoError,
  type ReqFrame,
  type ResFrame,
  reqFrameSchema,
  resFrameSchema,
  type SubFrame,
  subFrameSchema,
  type UnsubFrame,
  unsubFrameSchema,
  type WireFrame,
  wireFrameSchema,
} from "@koto/protocol";
import {
  decodePtyBinaryFrame,
  encodePtyCloseFrame,
  encodePtyCreditFrame,
  encodePtyDataFrame,
  MAX_BINARY_FRAME_BYTES,
  MAX_STREAM_ID_BYTES,
} from "./binary-frame.ts";
import {
  CONTROL_CHANNEL,
  type EVENTS_CHANNEL,
  type LogicalChannelName,
  type PtyChannelName,
  parseLogicalChannel,
  ptyChannel,
  type SessionChannelName,
} from "./channels.ts";
import { ConnectionHistory } from "./diagnostics.ts";
import { createKotoError, isKotoTransportError, KotoTransportError } from "./errors.ts";
import {
  type FrameChannel,
  type FrameChannelCloseEvent,
  type FrameChannelCloseOptions,
  type RawFrame,
  rawFrameByteLength,
  utf8ByteLength,
} from "./frame-channel.ts";
import { unrefTimer } from "./timers.ts";

export const MAX_TEXT_FRAME_BYTES = 4 * 1024 * 1024; // 4 MiB per ADR-0008
export const DEFAULT_MAX_AUTHORITATIVE_BUFFER_BYTES = 8 * 1024 * 1024; // 8 MiB per ADR-0008
export const DEFAULT_HEARTBEAT_INTERVAL_MS = 15_000;
export const DEFAULT_HEARTBEAT_TIMEOUT_MS = 5_000;
export const DEFAULT_HEARTBEAT_MAX_MISSED = 3;
export const DEFAULT_RPC_TIMEOUT_MS = 15_000;
/** Extended 60s RPC timeout window for Worktree initialization & session creation per spec §4.1 */
export const WORKTREE_RPC_TIMEOUT_MS = 60_000;
export const DEFAULT_EPHEMERAL_MAX_QUEUED_FRAMES = 64;
export const DEFAULT_EPHEMERAL_MAX_QUEUED_BYTES = 256 * 1024; // 256 KiB
export const DEFAULT_PTY_INITIAL_CREDIT_BYTES = 256 * 1024; // 256 KiB
export const DEFAULT_PTY_MAX_CHUNK_BYTES = 16 * 1024; // 16 KiB
export const DEFAULT_PTY_MAX_BUFFERED_BYTES = 256 * 1024; // 256 KiB
export const DEFAULT_PTY_CREDIT_REPLENISH_RATIO = 0.5;
export const DEFAULT_PTY_CREDIT_TIMEOUT_MS = 5_000;
export const INTERNAL_PING_METHOD = "$koto.ping" as const;

const INTERNAL_PING_ID_PREFIX = "$ping:";
const BINARY_HEADER_FIXED_BYTES = 4;
const MAX_PTY_CHUNK_BYTES =
  MAX_BINARY_FRAME_BYTES - BINARY_HEADER_FIXED_BYTES - MAX_STREAM_ID_BYTES;
const MAX_CLOSED_PTY_TOMBSTONES = 1_024;

const CLOSE_CODE_HEARTBEAT_TIMEOUT = 4000;
const CLOSE_CODE_PROTOCOL_ERROR = 4002;
const CLOSE_CODE_SLOW_CONSUMER = 4008;

export type ControlWireFrame =
  | HelloFrame
  | HelloAckFrame
  | ReqFrame
  | ResFrame
  | SubFrame
  | UnsubFrame;

export interface StreamMuxHeartbeatOptions {
  readonly enabled?: boolean;
  readonly intervalMs?: number;
  readonly timeoutMs?: number;
  readonly maxMissed?: number;
}

export interface StreamMuxEphemeralOptions {
  readonly maxQueuedFrames?: number;
  readonly maxQueuedBytes?: number;
  readonly coalesce?: (older: EphemeralFrame, newer: EphemeralFrame) => EphemeralFrame | null;
}

export interface StreamMuxPtyOptions {
  readonly initialCreditBytes?: number;
  readonly maxChunkBytes?: number;
  readonly maxBufferedBytesPerStream?: number;
  readonly creditReplenishRatio?: number;
  readonly creditTimeoutMs?: number;
}

export interface StreamMuxOptions {
  readonly maxAuthoritativeBufferBytes?: number;
  readonly defaultRpcTimeoutMs?: number;
  readonly heartbeat?: StreamMuxHeartbeatOptions;
  readonly ephemeral?: StreamMuxEphemeralOptions;
  readonly pty?: StreamMuxPtyOptions;
}

export interface ResponseTiming {
  hubMs?: number;
  machineMs?: number;
  targetMachineId?: string;
}

export interface RequestTiming {
  id: string;
  method: string;
  machineId?: string;
  totalMs: number;
  hubMs?: number;
  machineMs?: number;
  at: number;
}

export interface RequestOptions {
  readonly onTiming?: (timing: RequestTiming) => void;
  readonly id?: string;
  readonly channel?: LogicalChannelName;
  readonly clientActionId?: string;
  readonly timeoutMs?: number;
}

export interface EphemeralSendResult {
  readonly status: "queued" | "coalesced" | "evicted_older" | "dropped";
}

export interface PtyStreamCloseEvent {
  /** Final queued output when a batched receiver sees a clean remote close. */
  readonly remaining?: Uint8Array;
  readonly ptyId: string;
  readonly channel: PtyChannelName;
  readonly initiatedBy: "local" | "remote";
  readonly error?: KotoError;
}

export interface PtyStream {
  readonly ptyId: string;
  readonly channel: PtyChannelName;
  readonly state: "open" | "closed";
  readonly availableSendCreditBytes: number;
  readonly bufferedSendBytes: number;
  readonly paused: boolean;
  send(data: Uint8Array): Promise<void>;
  /** Notify a paused producer when new credit exceeds already queued bytes. */
  onSendCredit(listener: () => void): () => void;
  onData(
    handler: (chunk: Uint8Array) => Promise<void> | void,
    batch?: { bytes: number; delayMs: number },
  ): () => void;
  pause(): void;
  resume(): void;
  close(error?: KotoError): void;
  onClose(listener: (event: PtyStreamCloseEvent) => void): () => void;
}

export interface StreamMuxStats {
  readonly authoritativeBufferedBytes: number;
  readonly ephemeralQueuedFrames: number;
  readonly ephemeralQueuedBytes: number;
  readonly ephemeralDroppedCount: number;
  readonly ephemeralCoalescedCount: number;
  readonly activePtyStreams: number;
  readonly lastPongAt: number | null;
  readonly missedHeartbeats: number;
}

type RpcLane = "control" | "files" | "history" | "backup";
const laneOrder = [
  "control",
  "directory",
  "session",
  "delta",
  "pty",
  "files",
  "history",
  "backup",
] as const;
type Lane = (typeof laneOrder)[number];

// Optional process-local diagnostics. Never attach timing fields to wire frames.
// Weak keys let aborted, expired and evicted items disappear without a sample.
const queueWait = diagnosticsChannel("koto.stream-mux.queue");
const enqueued = new WeakMap<object, number>();
function enqueue<T extends object>(queue: T[], item: T) {
  if (queueWait.hasSubscribers) enqueued.set(item, performance.now());
  queue.push(item);
}
function dequeued(lane: Lane, item: object | undefined) {
  if (!item || !queueWait.hasSubscribers) return;
  const start = enqueued.get(item);
  if (start !== undefined) queueWait.publish({ lane, waitMs: performance.now() - start });
}

function rpcLane(method: string, params?: JsonObject): RpcLane {
  const target =
    method === "hub.machine.proxy" && typeof params?.method === "string" ? params.method : method;
  switch (target) {
    case "hub.session.content":
    case "project.file.asset":
    case "project.file.chunk":
    case "project.file.read":
    case "session.diff.chunk":
    case "session.diff.patch":
      return "files";
    case "hub.session.transcript":
    case "session.events.page":
      return "history";
    case "hub.machine.sync.push":
      return params?.priority === "backfill" ? "backup" : "control";
    case "hub.machine.sync.content":
    case "hub.machine.sync.part":
      return "backup";
    default:
      return "control";
  }
}

interface OutboundControlItem {
  readonly frame: RawFrame;
  readonly resolve?: () => void;
  readonly reject?: (err: unknown) => void;
}

interface OutboundAuthoritativeItem {
  readonly order: number;
  readonly channel: string;
  readonly frame: RawFrame;
  readonly bytes: number;
  readonly resolve: () => void;
  readonly reject: (err: unknown) => void;
}

interface OutboundEphemeralItem {
  readonly order: number;
  frame: EphemeralFrame;
  serialized: string;
  bytes: number;
}

interface PendingRpc {
  readonly observe?: (response: ResFrame) => void;
  readonly resolve: (result: JsonValue | undefined) => void;
  readonly reject: (err: unknown) => void;
  readonly timer: ReturnType<typeof setTimeout> | null;
}

interface PendingPtyWrite {
  readonly data: Uint8Array;
  offset: number;
  readonly resolve: () => void;
  readonly reject: (err: unknown) => void;
}

interface OutboundPtyChunk {
  readonly frame: RawFrame;
  readonly resolve?: () => void;
  readonly reject?: (err: unknown) => void;
}

interface PtyStreamConfig {
  readonly initialCreditBytes: number;
  readonly maxChunkBytes: number;
  readonly maxBufferedBytes: number;
  readonly creditReplenishThreshold: number;
  readonly creditTimeoutMs: number;
}

interface PtyStreamHost {
  readonly state: "open" | "closed";
  schedulePump(): void;
  sendPtyCredit(streamId: PtyChannelName, creditBytes: number): void;
  closePtyStream(
    ptyId: string,
    initiatedBy: "local" | "remote",
    error: KotoError | undefined,
    notifyRemote: boolean,
  ): void;
}

function assertPositiveInt(name: string, value: number, max?: number): number {
  if (!Number.isInteger(value) || value <= 0 || (max !== undefined && value > max)) {
    throw new KotoTransportError(
      createKotoError(
        "protocol_error",
        max !== undefined
          ? `${name} must be an integer in [1, ${max}], got ${value}`
          : `${name} must be a positive integer, got ${value}`,
        false,
      ),
    );
  }
  return value;
}

function assertNonNegativeInt(name: string, value: number): number {
  if (!Number.isInteger(value) || value < 0) {
    throw new KotoTransportError(
      createKotoError(
        "protocol_error",
        `${name} must be a non-negative integer, got ${value}`,
        false,
      ),
    );
  }
  return value;
}

function isWorktreeRpc(method: string, params?: JsonObject): boolean {
  if (method === "worktree.create") {
    return true;
  }
  if ((method === "session.create" || method === "session.handoff") && params !== undefined) {
    const createWorktree = params.createWorktree;
    return createWorktree !== undefined && createWorktree !== null;
  }
  return false;
}

function isSessionViewRpc(method: string, params?: JsonObject): boolean {
  const target =
    method === "hub.machine.proxy" && typeof params?.method === "string" ? params.method : method;
  return (
    target === "session.snapshot" ||
    target === "session.events.page" ||
    target === "hub.session.transcript"
  );
}

// A snapshot or transcript page can exceed one frame even if each stored
// event fits. Preserve every sequence and tool summary, omitting optional raw
// arguments/results only on oversized display frames. Sync requests stay intact.
function serializeSessionView(frame: EventFrame | ResFrame): string {
  const serialized = JSON.stringify(frame);
  if (utf8ByteLength(serialized) <= MAX_TEXT_FRAME_BYTES) return serialized;
  return JSON.stringify(frame, (_key, value) => {
    if (value?.event !== "session.tool_call" && value?.event !== "session.tool_call.updated")
      return value;
    const call = value.payload?.toolCall;
    if (!call || typeof call !== "object") return value;
    return {
      ...value,
      payload: {
        ...value.payload,
        toolCall: { ...call, rawInput: undefined, rawOutput: undefined },
      },
    };
  });
}

function assertTextFrameWithinLimit(serialized: string): number {
  const bytes = utf8ByteLength(serialized);
  if (bytes > MAX_TEXT_FRAME_BYTES) {
    throw new KotoTransportError(
      createKotoError(
        "protocol_error",
        `JSON text frame exceeds max size (${bytes} > ${MAX_TEXT_FRAME_BYTES})`,
        false,
        { bytes, maxBytes: MAX_TEXT_FRAME_BYTES, preWire: true },
      ),
    );
  }
  return bytes;
}

function defaultCoalesceEphemeral(
  older: EphemeralFrame,
  newer: EphemeralFrame,
  maxBytes: number,
): EphemeralFrame | null {
  const olderDelta = older.payload.delta;
  const newerDelta = newer.payload.delta;
  if (typeof olderDelta === "string" && typeof newerDelta === "string") {
    const merged: EphemeralFrame = {
      ...newer,
      payload: {
        ...older.payload,
        ...newer.payload,
        delta: olderDelta + newerDelta,
      },
    };
    const mergedBytes = utf8ByteLength(JSON.stringify(merged));
    if (mergedBytes <= maxBytes && mergedBytes <= MAX_TEXT_FRAME_BYTES) {
      return merged;
    }
  }
  return null;
}

class ManagedPtyStream implements PtyStream {
  readonly ptyId: string;
  readonly channel: PtyChannelName;
  private readonly host: PtyStreamHost;
  private readonly config: PtyStreamConfig;
  private _state: "open" | "closed" = "open";
  private _paused = false;

  // Outbound state (sender credit window)
  private sendCreditBytes: number;
  private readonly creditListeners = new Set<() => void>();
  private readonly pendingWrites: PendingPtyWrite[] = [];
  private pendingSendBytes = 0;
  private creditStarvedTimer: ReturnType<typeof setTimeout> | null = null;

  // Inbound state (receiver buffer & credit replenishment)
  private readonly inboundChunks: Uint8Array[] = [];
  private inboundBufferedBytes = 0;
  private uncreditedConsumedBytes = 0;
  private drainingInbound = false;
  private batch: { bytes: number; delayMs: number } | undefined;
  private batchTimer: ReturnType<typeof setTimeout> | undefined;
  private dataHandler: ((chunk: Uint8Array) => Promise<void> | void) | null = null;
  private readonly closeListeners = new Set<(event: PtyStreamCloseEvent) => void>();

  constructor(host: PtyStreamHost, ptyId: string, config: PtyStreamConfig) {
    this.host = host;
    this.ptyId = ptyId;
    this.channel = ptyChannel(ptyId);
    this.config = config;
    this.sendCreditBytes = config.initialCreditBytes;
  }

  get state(): "open" | "closed" {
    return this._state;
  }

  get availableSendCreditBytes(): number {
    return this.sendCreditBytes;
  }

  get bufferedSendBytes(): number {
    return this.pendingSendBytes;
  }

  get paused(): boolean {
    return this._paused;
  }

  send(data: Uint8Array): Promise<void> {
    if (this.host.state !== "open") {
      return Promise.reject(
        new KotoTransportError(
          createKotoError("machine_disconnected", "StreamMux is closed", true),
        ),
      );
    }
    if (this._state !== "open") {
      return Promise.reject(
        new KotoTransportError(
          createKotoError("slow_consumer", `PTY stream ${this.channel} is closed`, true, {
            channel: this.channel,
            ptyId: this.ptyId,
          }),
        ),
      );
    }
    if (data.byteLength === 0) {
      return Promise.resolve();
    }

    const projectedPending = this.pendingSendBytes + data.byteLength;
    const budget = this.sendCreditBytes + this.config.maxBufferedBytes;
    if (projectedPending > budget) {
      const err = createKotoError(
        "slow_consumer",
        `PTY stream ${this.channel} exhausted credit window (${projectedPending} > ${budget})`,
        true,
        {
          channel: this.channel,
          ptyId: this.ptyId,
          availableCreditBytes: this.sendCreditBytes,
          bufferedBytes: projectedPending,
        },
      );
      this.host.closePtyStream(this.ptyId, "local", err, true);
      return Promise.reject(new KotoTransportError(err));
    }

    const copy = data.slice();
    return new Promise<void>((resolve, reject) => {
      enqueue(this.pendingWrites, { data: copy, offset: 0, resolve, reject });
      this.pendingSendBytes += copy.byteLength;
      if (this.sendCreditBytes === 0) {
        this.ensureCreditStarvedTimer();
      }
      this.host.schedulePump();
    });
  }

  onData(
    handler: (chunk: Uint8Array) => Promise<void> | void,
    batch?: { bytes: number; delayMs: number },
  ): () => void {
    this.batch = batch;
    this.dataHandler = handler;
    this.drainInbound();
    return () => {
      if (this.dataHandler === handler) {
        this.dataHandler = null;
      }
    };
  }

  pause(): void {
    this._paused = true;
  }

  resume(): void {
    if (!this._paused) {
      return;
    }
    this._paused = false;
    this.drainInbound();
  }

  close(error?: KotoError): void {
    this.host.closePtyStream(this.ptyId, "local", error, true);
  }

  onClose(listener: (event: PtyStreamCloseEvent) => void): () => void {
    this.closeListeners.add(listener);
    return () => {
      this.closeListeners.delete(listener);
    };
  }

  hasReadyOutboundChunk(): boolean {
    return this._state === "open" && this.sendCreditBytes > 0 && this.pendingWrites.length > 0;
  }

  takeNextOutboundChunk(): OutboundPtyChunk | null {
    if (!this.hasReadyOutboundChunk()) {
      return null;
    }
    const head = this.pendingWrites[0];
    if (head === undefined) {
      return null;
    }

    dequeued("pty", head);
    const remaining = head.data.byteLength - head.offset;
    const chunkLen = Math.min(remaining, this.config.maxChunkBytes, this.sendCreditBytes);
    const chunk = head.data.subarray(head.offset, head.offset + chunkLen);
    head.offset += chunkLen;
    this.sendCreditBytes -= chunkLen;
    this.pendingSendBytes = Math.max(0, this.pendingSendBytes - chunkLen);

    const finishedWrite = head.offset >= head.data.byteLength;
    if (finishedWrite) {
      this.pendingWrites.shift();
    }

    if (this.sendCreditBytes === 0 && this.pendingSendBytes > 0) {
      this.ensureCreditStarvedTimer();
    }

    const encoded = encodePtyDataFrame(this.channel, chunk);
    return {
      frame: { kind: "binary", data: encoded },
      ...(finishedWrite ? { resolve: head.resolve, reject: head.reject } : {}),
    };
  }

  onSendCredit(listener: () => void): () => void {
    this.creditListeners.add(listener);
    return () => this.creditListeners.delete(listener);
  }

  addSendCredit(creditBytes: number): void {
    if (this._state !== "open" || creditBytes <= 0) {
      return;
    }
    const blocked = this.sendCreditBytes <= this.pendingSendBytes;
    this.sendCreditBytes += creditBytes;
    if (this.creditStarvedTimer !== null) {
      clearTimeout(this.creditStarvedTimer);
      this.creditStarvedTimer = null;
    }
    if (blocked && this.sendCreditBytes > this.pendingSendBytes) {
      for (const listener of this.creditListeners) listener();
    }
  }

  pushInboundData(chunk: Uint8Array): boolean {
    if (this._state !== "open") {
      return false;
    }
    if (this.inboundBufferedBytes + chunk.byteLength > this.config.initialCreditBytes) {
      return false;
    }
    this.inboundChunks.push(chunk);
    this.inboundBufferedBytes += chunk.byteLength;
    this.drainInbound();
    return true;
  }

  finalizeClose(initiatedBy: "local" | "remote", error?: KotoError): void {
    if (this._state === "closed") {
      return;
    }
    this._state = "closed";
    this.creditListeners.clear();
    if (this.creditStarvedTimer !== null) {
      clearTimeout(this.creditStarvedTimer);
      this.creditStarvedTimer = null;
    }

    const rejectErr = new KotoTransportError(
      error ??
        createKotoError("machine_disconnected", `PTY stream ${this.channel} closed`, true, {
          channel: this.channel,
          ptyId: this.ptyId,
        }),
    );
    const pending = this.pendingWrites.splice(0);
    this.pendingSendBytes = 0;
    for (const item of pending) {
      item.reject(rejectErr);
    }

    clearTimeout(this.batchTimer);
    const remaining =
      this.batch && initiatedBy === "remote" && !error && this.inboundChunks.length
        ? this.takeInbound()
        : undefined;
    this.inboundChunks.splice(0);
    this.inboundBufferedBytes = 0;
    this.uncreditedConsumedBytes = 0;

    const event: PtyStreamCloseEvent = {
      ...(remaining ? { remaining } : {}),
      ptyId: this.ptyId,
      channel: this.channel,
      initiatedBy,
      ...(error !== undefined ? { error } : {}),
    };
    for (const listener of [...this.closeListeners]) {
      listener(event);
    }
  }

  private ensureCreditStarvedTimer(): void {
    if (this.creditStarvedTimer !== null || this._state !== "open") {
      return;
    }
    this.creditStarvedTimer = setTimeout(() => {
      this.creditStarvedTimer = null;
      if (this._state === "open" && this.sendCreditBytes === 0 && this.pendingSendBytes > 0) {
        const err = createKotoError(
          "slow_consumer",
          `PTY stream ${this.channel} credit window starved for ${this.config.creditTimeoutMs}ms`,
          true,
          {
            channel: this.channel,
            ptyId: this.ptyId,
            timeoutMs: this.config.creditTimeoutMs,
          },
        );
        this.host.closePtyStream(this.ptyId, "local", err, true);
      }
    }, this.config.creditTimeoutMs);
    unrefTimer(this.creditStarvedTimer);
  }

  private takeInbound() {
    if (!this.batch || this.inboundChunks.length <= 1) return this.inboundChunks.shift();
    const data = new Uint8Array(this.inboundChunks.reduce((n, chunk) => n + chunk.byteLength, 0));
    let offset = 0;
    for (const chunk of this.inboundChunks) {
      data.set(chunk, offset);
      offset += chunk.byteLength;
    }
    this.inboundChunks.length = 0;
    return data;
  }

  private drainInbound(flush = false): void {
    if (
      this.drainingInbound ||
      this._state !== "open" ||
      this._paused ||
      this.dataHandler === null
    ) {
      return;
    }
    if (this.inboundChunks.length === 0) {
      return;
    }
    // Batch in the existing credit-limited receive window. Only the handler's
    // completion can grant credit, even when a short timer triggers dispatch.
    if (this.batch && !flush && this.inboundBufferedBytes < this.batch.bytes) {
      this.batchTimer ??= setTimeout(() => {
        this.batchTimer = undefined;
        this.drainInbound(true);
      }, this.batch.delayMs);
      return;
    }
    clearTimeout(this.batchTimer);
    this.batchTimer = undefined;
    this.drainingInbound = true;

    const run = async (): Promise<void> => {
      try {
        while (
          this._state === "open" &&
          !this._paused &&
          this.dataHandler !== null &&
          this.inboundChunks.length > 0
        ) {
          const chunk = this.takeInbound();
          if (chunk === undefined) {
            break;
          }
          const handler = this.dataHandler;
          await handler(chunk);
          if (this._state !== "open") {
            break;
          }
          this.inboundBufferedBytes = Math.max(0, this.inboundBufferedBytes - chunk.byteLength);
          this.uncreditedConsumedBytes += chunk.byteLength;
          if (this.uncreditedConsumedBytes >= this.config.creditReplenishThreshold) {
            const grant = this.uncreditedConsumedBytes;
            this.uncreditedConsumedBytes = 0;
            this.host.sendPtyCredit(this.channel, grant);
          }
          if (this.batch) break;
        }
      } catch (err) {
        const kotoErr = isKotoTransportError(err)
          ? err.kotoError
          : createKotoError(
              "internal_error",
              err instanceof Error ? err.message : "PTY data handler failed",
              false,
              { channel: this.channel, ptyId: this.ptyId },
            );
        this.host.closePtyStream(this.ptyId, "local", kotoErr, true);
      } finally {
        this.drainingInbound = false;
        if (
          this._state === "open" &&
          !this._paused &&
          this.dataHandler !== null &&
          this.inboundChunks.length > 0
        ) {
          this.drainInbound();
        }
      }
    };

    void run();
  }
}

export class StreamMux implements PtyStreamHost {
  private readonly channel: FrameChannel;
  private _state: "open" | "closed" = "open";

  // Configuration
  private readonly maxAuthoritativeBufferBytes: number;
  private readonly defaultRpcTimeoutMs: number;
  private readonly heartbeatEnabled: boolean;
  private heartbeatIntervalMs: number;
  private readonly heartbeatTimeoutMs: number;
  private readonly heartbeatMaxMissed: number;
  private readonly ephemeralMaxQueuedFrames: number;
  private readonly ephemeralMaxQueuedBytes: number;
  private readonly ephemeralCoalescer:
    | ((older: EphemeralFrame, newer: EphemeralFrame) => EphemeralFrame | null)
    | undefined;
  private readonly ptyConfig: PtyStreamConfig;

  // Priority outbound queues
  private readonly controlQueue: OutboundControlItem[] = [];
  private readonly rpcQueues: Record<RpcLane, OutboundControlItem[]> = {
    control: this.controlQueue,
    files: [],
    history: [],
    backup: [],
  };
  private readonly directoryQueue: OutboundAuthoritativeItem[] = [];
  private burstBytes = 0;
  private burstFrames = 0;
  private nextFairLane = 0;
  private outboundOrder = 0;
  private readonly authoritativeQueue: OutboundAuthoritativeItem[] = [];
  private authoritativeQueuedBytes = 0;
  private inFlightAuthoritativeBytes = 0;
  private readonly ephemeralQueue: OutboundEphemeralItem[] = [];
  private ephemeralQueuedBytes = 0;
  private ephemeralDroppedCount = 0;
  private ephemeralCoalescedCount = 0;

  // PTY streams & closed tombstones
  private readonly ptyStreams = new Map<string, ManagedPtyStream>();
  private ptyRoundRobinOrder: string[] = [];
  private readonly closedPtyTombstones = new Set<string>();

  // Pump state
  private pumping = false;

  // RPC tracking
  private requestCounter = 0;
  private readonly timingListeners = new Set<(timing: RequestTiming) => void>();
  onRequestTiming(listener: (timing: RequestTiming) => void) {
    this.timingListeners.add(listener);
    return () => {
      this.timingListeners.delete(listener);
    };
  }
  private readonly pendingRequests = new Map<string, PendingRpc>();
  private requestHandler:
    | ((
        req: ReqFrame,
        timing: ResponseTiming,
      ) => Promise<JsonValue | undefined> | JsonValue | undefined)
    | null = null;

  private history = new ConnectionHistory();
  private localClose = false;
  private heartbeatExpired = false;
  observeConnection(history: ConnectionHistory) {
    const original = this.history;
    this.history = history;
    return () => {
      if (this.history === history) this.history = original;
    };
  }
  diagnostics() {
    return this.history.snapshot();
  }
  // Heartbeat tracking
  private pingCounter = 0;
  private heartbeatIntervalTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimeoutTimer: ReturnType<typeof setTimeout> | null = null;
  private activePing: {
    readonly id: string;
    readonly sentAt: number;
    readonly explicit: boolean;
    readonly resolve?: (rttMs: number) => void;
    readonly reject?: (err: unknown) => void;
  } | null = null;
  private lastPongAt: number | null = null;
  private missedHeartbeats = 0;
  private inboundSinceProbe = false;
  private probeStartedAt = 0;

  // Listeners
  private readonly controlListeners = new Set<(frame: ControlWireFrame) => void>();
  private readonly subscribeListeners = new Set<(frame: SubFrame) => void>();
  private readonly unsubscribeListeners = new Set<(frame: UnsubFrame) => void>();
  private readonly eventListeners = new Set<(frame: EventFrame) => void>();
  private readonly channelEventListeners = new Map<string, Set<(frame: EventFrame) => void>>();
  private readonly ephemeralListeners = new Set<(frame: EphemeralFrame) => void>();
  private readonly channelEphemeralListeners = new Map<
    string,
    Set<(frame: EphemeralFrame) => void>
  >();
  private readonly ptyStreamListeners = new Set<(stream: PtyStream) => void>();
  private readonly heartbeatTimeoutListeners = new Set<(error: KotoError) => void>();
  private readonly errorListeners = new Set<(error: KotoError) => void>();
  private readonly closeListeners = new Set<(event: FrameChannelCloseEvent) => void>();

  private readonly unsubChannelFrame: () => void;
  private readonly unsubChannelClose: () => void;

  constructor(channel: FrameChannel, options?: StreamMuxOptions) {
    this.channel = channel;
    this.maxAuthoritativeBufferBytes = assertPositiveInt(
      "maxAuthoritativeBufferBytes",
      options?.maxAuthoritativeBufferBytes ?? DEFAULT_MAX_AUTHORITATIVE_BUFFER_BYTES,
    );
    this.defaultRpcTimeoutMs = assertNonNegativeInt(
      "defaultRpcTimeoutMs",
      options?.defaultRpcTimeoutMs ?? DEFAULT_RPC_TIMEOUT_MS,
    );

    this.heartbeatEnabled = options?.heartbeat?.enabled ?? true;
    this.heartbeatIntervalMs = assertPositiveInt(
      "heartbeat.intervalMs",
      options?.heartbeat?.intervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS,
    );
    this.heartbeatTimeoutMs = assertPositiveInt(
      "heartbeat.timeoutMs",
      options?.heartbeat?.timeoutMs ?? DEFAULT_HEARTBEAT_TIMEOUT_MS,
    );
    this.heartbeatMaxMissed = assertPositiveInt(
      "heartbeat.maxMissed",
      options?.heartbeat?.maxMissed ?? DEFAULT_HEARTBEAT_MAX_MISSED,
    );

    this.ephemeralMaxQueuedFrames = assertPositiveInt(
      "ephemeral.maxQueuedFrames",
      options?.ephemeral?.maxQueuedFrames ?? DEFAULT_EPHEMERAL_MAX_QUEUED_FRAMES,
    );
    this.ephemeralMaxQueuedBytes = assertPositiveInt(
      "ephemeral.maxQueuedBytes",
      options?.ephemeral?.maxQueuedBytes ?? DEFAULT_EPHEMERAL_MAX_QUEUED_BYTES,
    );
    this.ephemeralCoalescer = options?.ephemeral?.coalesce;

    const ptyInitialCreditBytes = assertPositiveInt(
      "pty.initialCreditBytes",
      options?.pty?.initialCreditBytes ?? DEFAULT_PTY_INITIAL_CREDIT_BYTES,
    );
    const ptyMaxChunkBytes = assertPositiveInt(
      "pty.maxChunkBytes",
      options?.pty?.maxChunkBytes ?? DEFAULT_PTY_MAX_CHUNK_BYTES,
      MAX_PTY_CHUNK_BYTES,
    );
    const ptyMaxBufferedBytes = assertNonNegativeInt(
      "pty.maxBufferedBytesPerStream",
      options?.pty?.maxBufferedBytesPerStream ?? DEFAULT_PTY_MAX_BUFFERED_BYTES,
    );
    const replenishRatio = options?.pty?.creditReplenishRatio ?? DEFAULT_PTY_CREDIT_REPLENISH_RATIO;
    if (!Number.isFinite(replenishRatio) || replenishRatio <= 0 || replenishRatio > 1) {
      throw new KotoTransportError(
        createKotoError(
          "protocol_error",
          `pty.creditReplenishRatio must be in (0, 1], got ${replenishRatio}`,
          false,
        ),
      );
    }
    const ptyCreditTimeoutMs = assertPositiveInt(
      "pty.creditTimeoutMs",
      options?.pty?.creditTimeoutMs ?? DEFAULT_PTY_CREDIT_TIMEOUT_MS,
    );

    this.ptyConfig = {
      initialCreditBytes: ptyInitialCreditBytes,
      maxChunkBytes: ptyMaxChunkBytes,
      maxBufferedBytes: ptyMaxBufferedBytes,
      creditReplenishThreshold: Math.max(1, Math.floor(ptyInitialCreditBytes * replenishRatio)),
      creditTimeoutMs: ptyCreditTimeoutMs,
    };

    this.history.record("connected");
    this.unsubChannelFrame = this.channel.onFrame((raw) => this.handleInboundFrame(raw));
    this.unsubChannelClose = this.channel.onClose((ev) => this.handleChannelClose(ev));

    if (this.channel.state !== "open") {
      this._state = "closed";
    } else if (this.heartbeatEnabled) {
      this.scheduleNextHeartbeat();
    }
  }

  get state(): "open" | "closed" {
    return this._state;
  }

  getStats(): StreamMuxStats {
    return {
      authoritativeBufferedBytes: this.getAuthoritativeBufferedBytes(),
      ephemeralQueuedFrames: this.ephemeralQueue.length,
      ephemeralQueuedBytes: this.ephemeralQueuedBytes,
      ephemeralDroppedCount: this.ephemeralDroppedCount,
      ephemeralCoalescedCount: this.ephemeralCoalescedCount,
      activePtyStreams: this.ptyStreams.size,
      lastPongAt: this.lastPongAt,
      missedHeartbeats: this.missedHeartbeats,
    };
  }

  updateHeartbeatInterval(intervalMs: number): void {
    this.heartbeatIntervalMs = assertPositiveInt("heartbeatIntervalMs", intervalMs);
    if (this._state === "open" && this.heartbeatEnabled && this.activePing === null) {
      this.scheduleNextHeartbeat();
    }
  }

  ping(): Promise<number> {
    if (this._state !== "open") {
      return this.rejectClosed();
    }
    return new Promise<number>((resolve, reject) => {
      this.sendHeartbeatPing({ resolve, reject });
    });
  }

  // ---- Control channel API ----

  sendControlFrame(frame: ControlWireFrame): Promise<void> {
    if (this._state !== "open") {
      return this.rejectClosed();
    }
    const validated = wireFrameSchema.parse(frame);
    if (validated.type === "event" || validated.type === "ephemeral") {
      return Promise.reject(
        new KotoTransportError(
          createKotoError(
            "protocol_error",
            "Use sendEvent/sendEphemeral for event/ephemeral frames",
            false,
          ),
        ),
      );
    }
    const serialized =
      validated.type === "res" && !validated.ok
        ? serializeSessionView(validated)
        : JSON.stringify(validated);
    try {
      assertTextFrameWithinLimit(serialized);
    } catch (err) {
      return Promise.reject(err);
    }
    return this.enqueueControlRaw({ kind: "text", data: serialized });
  }

  request(
    method: string,
    params?: JsonObject,
    options?: RequestOptions,
  ): Promise<JsonValue | undefined> {
    if (this._state !== "open") {
      return this.rejectClosed();
    }
    const start = performance.now();
    const id = options?.id ?? `req-${++this.requestCounter}`;
    const channel = options?.channel ?? CONTROL_CHANNEL;
    let reqFrame: ReqFrame;
    try {
      parseLogicalChannel(channel);
      reqFrame = reqFrameSchema.parse({
        type: "req",
        id,
        method,
        channel,
        ...(params !== undefined ? { params } : {}),
        ...(options?.clientActionId !== undefined
          ? { clientActionId: options.clientActionId }
          : {}),
      });
    } catch (err) {
      if (isKotoTransportError(err)) {
        return Promise.reject(
          new KotoTransportError(
            createKotoError(err.kotoError.code, err.kotoError.message, false, {
              ...(err.kotoError.details ?? {}),
              preWire: true,
            }),
            { cause: err },
          ),
        );
      }
      return Promise.reject(
        new KotoTransportError(
          createKotoError(
            "protocol_error",
            err instanceof Error ? err.message : "Invalid request frame",
            false,
            { preWire: true },
          ),
          { cause: err },
        ),
      );
    }

    const serialized = JSON.stringify(reqFrame);
    try {
      assertTextFrameWithinLimit(serialized);
    } catch (err) {
      return Promise.reject(err);
    }

    const defaultTimeoutMs =
      this.defaultRpcTimeoutMs === 0
        ? 0
        : isWorktreeRpc(method, params)
          ? Math.max(this.defaultRpcTimeoutMs, WORKTREE_RPC_TIMEOUT_MS)
          : this.defaultRpcTimeoutMs;
    const timeoutMs = options?.timeoutMs ?? defaultTimeoutMs;

    const target = params?.machineId;
    const observedMethod =
      method === "hub.machine.proxy" && typeof params?.method === "string" ? params.method : method;
    return this.awaitResponse(
      id,
      method,
      serialized,
      timeoutMs,
      rpcLane(method, params),
      undefined,
      (response) => {
        const machineId = response.targetMachineId ?? target;
        const timing: RequestTiming = {
          id,
          method: observedMethod,
          at: Date.now(),
          totalMs: performance.now() - start,
          ...(typeof machineId === "string" ? { machineId } : {}),
          ...(response.hubMs !== undefined ? { hubMs: response.hubMs } : {}),
          ...(response.machineMs !== undefined ? { machineMs: response.machineMs } : {}),
        };
        options?.onTiming?.(timing);
        for (const listener of this.timingListeners) listener(timing);
      },
    );
  }

  private awaitResponse(
    id: string,
    method: string,
    serialized: string,
    timeoutMs: number,
    lane: RpcLane,
    signal?: AbortSignal,
    observe?: (response: ResFrame) => void,
  ): Promise<JsonValue | undefined> {
    if (signal?.aborted) return Promise.reject(signal.reason);
    if (id.startsWith(INTERNAL_PING_ID_PREFIX) || this.pendingRequests.has(id)) {
      return Promise.reject(
        new KotoTransportError(
          createKotoError("protocol_error", "Duplicate or reserved request ID", false, {
            id,
            preWire: true,
          }),
        ),
      );
    }
    const frame: RawFrame = { kind: "text", data: serialized };
    const queue = this.rpcQueues[lane];
    const discardQueued = () => {
      const index = queue.findIndex((item) => item.frame === frame);
      if (index >= 0) queue.splice(index, 1);
    };
    let registration: PendingRpc;
    const abort = () => {
      const entry = this.pendingRequests.get(id);
      if (!entry || entry !== registration) return;
      this.pendingRequests.delete(id);
      if (entry.timer !== null) clearTimeout(entry.timer);
      discardQueued();
      entry.reject(signal?.reason);
    };
    return new Promise<JsonValue | undefined>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          if (this.pendingRequests.delete(id)) {
            discardQueued();
            reject(
              new KotoTransportError(
                createKotoError(
                  "timeout",
                  `RPC request "${method}" (${id}) timed out after ${timeoutMs}ms`,
                  true,
                  { id, method, timeoutMs },
                ),
              ),
            );
          }
        }, timeoutMs);
        unrefTimer(timer);
      }

      registration = { resolve, reject, timer, ...(observe ? { observe } : {}) };
      this.pendingRequests.set(id, registration);

      signal?.addEventListener("abort", abort, { once: true });
      void this.enqueueControlRaw(frame, lane).catch((err) => {
        const pending = this.pendingRequests.get(id);
        if (pending === registration) {
          this.pendingRequests.delete(id);
          if (pending.timer !== null) {
            clearTimeout(pending.timer);
          }
          pending.reject(err);
        }
      });
    }).finally(() => signal?.removeEventListener("abort", abort));
  }

  async subscribeConfirmed(
    sub: Omit<SubFrame, "type">,
    options?: { timeoutMs?: number; signal?: AbortSignal },
  ): Promise<JsonValue | undefined> {
    if (this._state !== "open") return this.rejectClosed();
    parseLogicalChannel(sub.channel);
    const serialized = JSON.stringify(subFrameSchema.parse({ type: "sub", ...sub }));
    assertTextFrameWithinLimit(serialized);
    return this.awaitResponse(
      sub.id,
      "subscribe",
      serialized,
      options?.timeoutMs ?? this.defaultRpcTimeoutMs,
      "control",
      options?.signal,
    );
  }

  subscribe(sub: Omit<SubFrame, "type">): Promise<void> {
    parseLogicalChannel(sub.channel);
    const frame = subFrameSchema.parse({ type: "sub", ...sub });
    return this.sendControlFrame(frame);
  }

  unsubscribe(unsub: Omit<UnsubFrame, "type">): Promise<void> {
    if (unsub.channel !== undefined) {
      parseLogicalChannel(unsub.channel);
    }
    const frame = unsubFrameSchema.parse({ type: "unsub", ...unsub });
    return this.sendControlFrame(frame);
  }

  onRequest(
    handler: (
      req: ReqFrame,
      timing: ResponseTiming,
    ) => Promise<JsonValue | undefined> | JsonValue | undefined,
  ): () => void {
    this.requestHandler = handler;
    return () => {
      if (this.requestHandler === handler) {
        this.requestHandler = null;
      }
    };
  }

  onControlFrame(listener: (frame: ControlWireFrame) => void): () => void {
    this.controlListeners.add(listener);
    return () => {
      this.controlListeners.delete(listener);
    };
  }

  onSubscribe(listener: (frame: SubFrame) => void): () => void {
    this.subscribeListeners.add(listener);
    return () => {
      this.subscribeListeners.delete(listener);
    };
  }

  onUnsubscribe(listener: (frame: UnsubFrame) => void): () => void {
    this.unsubscribeListeners.add(listener);
    return () => {
      this.unsubscribeListeners.delete(listener);
    };
  }

  // ---- Tier 3: Authoritative events & session:<sessionId> ----

  sendEvent(frame: EventFrame): Promise<void> {
    if (this._state !== "open") {
      return this.rejectClosed();
    }
    const validated = eventFrameSchema.parse(frame);
    const parsed = parseLogicalChannel(validated.channel);
    if (parsed.kind !== "events" && parsed.kind !== "session") {
      return Promise.reject(
        new KotoTransportError(
          createKotoError(
            "protocol_error",
            `Authoritative event must target events or session:<id>, got "${validated.channel}"`,
            false,
          ),
        ),
      );
    }

    return this.enqueueReliable(validated.channel, serializeSessionView(validated));
  }

  /** Replay drafts and catch-up markers share the durable lane without consuming a session sequence. */
  async sendReliableEphemeral(frame: EphemeralFrame): Promise<void> {
    if (this._state !== "open") return this.rejectClosed();
    const validated = ephemeralFrameSchema.parse(frame);
    parseLogicalChannel(validated.channel);
    return this.enqueueReliable(validated.channel, JSON.stringify(validated));
  }

  private enqueueReliable(channel: string, serialized: string): Promise<void> {
    let bytes: number;
    try {
      bytes = assertTextFrameWithinLimit(serialized);
    } catch (err) {
      return Promise.reject(err);
    }

    const projectedBytes = this.getAuthoritativeBufferedBytes() + bytes;
    if (projectedBytes > this.maxAuthoritativeBufferBytes) {
      const slowErr = this.triggerSlowConsumer(projectedBytes);
      return Promise.reject(new KotoTransportError(slowErr));
    }

    return new Promise<void>((resolve, reject) => {
      const queue = channel === "events" ? this.directoryQueue : this.authoritativeQueue;
      enqueue(queue, {
        channel,
        order: ++this.outboundOrder,
        frame: { kind: "text", data: serialized },
        bytes,
        resolve,
        reject,
      });
      this.authoritativeQueuedBytes += bytes;
      this.schedulePump();
    });
  }

  onEvent(listener: (frame: EventFrame) => void): () => void {
    this.eventListeners.add(listener);
    return () => {
      this.eventListeners.delete(listener);
    };
  }

  onChannelEvent(
    channel: typeof EVENTS_CHANNEL | SessionChannelName,
    listener: (frame: EventFrame) => void,
  ): () => void {
    const parsed = parseLogicalChannel(channel);
    if (parsed.kind !== "events" && parsed.kind !== "session") {
      throw new KotoTransportError(
        createKotoError(
          "protocol_error",
          `Invalid authoritative event channel "${channel}"`,
          false,
        ),
      );
    }
    let set = this.channelEventListeners.get(channel);
    if (set === undefined) {
      set = new Set();
      this.channelEventListeners.set(channel, set);
    }
    set.add(listener);
    return () => {
      set.delete(listener);
      if (set.size === 0) {
        this.channelEventListeners.delete(channel);
      }
    };
  }

  // ---- Tier 1: Ephemeral transient stream ----

  sendEphemeral(frame: EphemeralFrame): EphemeralSendResult {
    if (this._state !== "open") {
      throw new KotoTransportError(
        createKotoError("machine_disconnected", "StreamMux is closed", true),
      );
    }
    const validated = ephemeralFrameSchema.parse(frame);
    parseLogicalChannel(validated.channel);

    const serialized = JSON.stringify(validated);
    const bytes = assertTextFrameWithinLimit(serialized);

    if (bytes > this.ephemeralMaxQueuedBytes) {
      this.ephemeralDroppedCount += 1;
      return { status: "dropped" };
    }

    const atHighWater =
      this.ephemeralQueue.length >= this.ephemeralMaxQueuedFrames ||
      this.ephemeralQueuedBytes + bytes > this.ephemeralMaxQueuedBytes;

    if (atHighWater) {
      for (let i = this.ephemeralQueue.length - 1; i >= 0; i -= 1) {
        const existing = this.ephemeralQueue[i];
        if (existing !== undefined && existing.frame.channel === validated.channel) {
          // Never fold a delta backwards across another event or a reliable barrier.
          if (
            existing.frame.event !== validated.event ||
            existing.frame.payload.turnId !== validated.payload.turnId ||
            existing.frame.subscriptionId !== validated.subscriptionId ||
            existing.frame.payload.subscriptionId !== validated.payload.subscriptionId ||
            this.reliableLane(validated.channel).some(
              (item) => item.channel === validated.channel && item.order > existing.order,
            )
          )
            break;
          const coalescedFrame = this.ephemeralCoalescer
            ? this.ephemeralCoalescer(existing.frame, validated)
            : defaultCoalesceEphemeral(existing.frame, validated, this.ephemeralMaxQueuedBytes);

          const replacement = coalescedFrame ?? validated;
          const replacementSerialized =
            replacement === validated ? serialized : JSON.stringify(replacement);
          const replacementBytes =
            replacement === validated ? bytes : utf8ByteLength(replacementSerialized);

          const deltaBytes = replacementBytes - existing.bytes;
          if (
            replacementBytes <= MAX_TEXT_FRAME_BYTES &&
            this.ephemeralQueuedBytes + deltaBytes <= this.ephemeralMaxQueuedBytes
          ) {
            if (coalescedFrame === null && queueWait.hasSubscribers)
              enqueued.set(existing, performance.now());
            existing.frame = replacement;
            existing.serialized = replacementSerialized;
            existing.bytes = replacementBytes;
            this.ephemeralQueuedBytes += deltaBytes;
            if (coalescedFrame !== null) {
              this.ephemeralCoalescedCount += 1;
              this.schedulePump();
              return { status: "coalesced" };
            }
            this.ephemeralDroppedCount += 1;
            this.schedulePump();
            return { status: "evicted_older" };
          }
          break;
        }
      }

      let evictedAny = false;
      while (
        this.ephemeralQueue.length > 0 &&
        (this.ephemeralQueue.length >= this.ephemeralMaxQueuedFrames ||
          this.ephemeralQueuedBytes + bytes > this.ephemeralMaxQueuedBytes)
      ) {
        const evicted = this.ephemeralQueue.shift();
        if (evicted !== undefined) {
          this.ephemeralQueuedBytes = Math.max(0, this.ephemeralQueuedBytes - evicted.bytes);
          this.ephemeralDroppedCount += 1;
          evictedAny = true;
        }
      }

      if (
        this.ephemeralQueue.length >= this.ephemeralMaxQueuedFrames ||
        this.ephemeralQueuedBytes + bytes > this.ephemeralMaxQueuedBytes
      ) {
        this.ephemeralDroppedCount += 1;
        return { status: "dropped" };
      }

      enqueue(this.ephemeralQueue, {
        order: ++this.outboundOrder,
        frame: validated,
        serialized,
        bytes,
      });
      this.ephemeralQueuedBytes += bytes;
      this.schedulePump();
      return { status: evictedAny ? "evicted_older" : "queued" };
    }

    enqueue(this.ephemeralQueue, {
      order: ++this.outboundOrder,
      frame: validated,
      serialized,
      bytes,
    });
    this.ephemeralQueuedBytes += bytes;
    this.schedulePump();
    return { status: "queued" };
  }

  onEphemeral(listener: (frame: EphemeralFrame) => void): () => void {
    this.ephemeralListeners.add(listener);
    return () => {
      this.ephemeralListeners.delete(listener);
    };
  }

  onChannelEphemeral(
    channel: LogicalChannelName,
    listener: (frame: EphemeralFrame) => void,
  ): () => void {
    parseLogicalChannel(channel);
    let set = this.channelEphemeralListeners.get(channel);
    if (set === undefined) {
      set = new Set();
      this.channelEphemeralListeners.set(channel, set);
    }
    set.add(listener);
    return () => {
      set.delete(listener);
      if (set.size === 0) {
        this.channelEphemeralListeners.delete(channel);
      }
    };
  }

  // ---- Tier 2: PTY binary streams ----

  // DATA and CLOSE can precede an RPC response. Bind buffered DATA exactly once,
  // without stealing an existing stream or reviving a channel already closed.
  private readonly claims = new WeakSet<PtyStream>();
  claimPty(ptyId: string): PtyStream {
    if (this.closedPtyTombstones.has(ptyId))
      throw new KotoTransportError(createKotoError("not_found", "终端已退出", false));
    const stream = this.openPty(ptyId);
    if (this.claims.has(stream))
      throw new KotoTransportError(createKotoError("forbidden", "终端已连接", false));
    this.claims.add(stream);
    return stream;
  }

  openPty(ptyId: string): PtyStream {
    if (this._state !== "open") {
      throw new KotoTransportError(
        createKotoError("machine_disconnected", "StreamMux is closed", true),
      );
    }
    ptyChannel(ptyId);
    const existing = this.ptyStreams.get(ptyId);
    if (existing !== undefined) {
      return existing;
    }
    this.closedPtyTombstones.delete(ptyId);
    const stream = new ManagedPtyStream(this, ptyId, this.ptyConfig);
    this.ptyStreams.set(ptyId, stream);
    this.ptyRoundRobinOrder.push(ptyId);
    return stream;
  }

  getPty(ptyId: string): PtyStream | undefined {
    return this.ptyStreams.get(ptyId);
  }

  onPtyStream(listener: (stream: PtyStream) => void): () => void {
    this.ptyStreamListeners.add(listener);
    return () => {
      this.ptyStreamListeners.delete(listener);
    };
  }

  // ---- Lifecycle & Diagnostics listeners ----

  onHeartbeatTimeout(listener: (error: KotoError) => void): () => void {
    this.heartbeatTimeoutListeners.add(listener);
    return () => {
      this.heartbeatTimeoutListeners.delete(listener);
    };
  }

  onError(listener: (error: KotoError) => void): () => void {
    this.errorListeners.add(listener);
    return () => {
      this.errorListeners.delete(listener);
    };
  }

  onClose(listener: (event: FrameChannelCloseEvent) => void): () => void {
    this.closeListeners.add(listener);
    return () => {
      this.closeListeners.delete(listener);
    };
  }

  close(options?: FrameChannelCloseOptions): void {
    if (this._state === "closed") {
      return;
    }
    this.localClose = true;
    this.channel.close(options);
  }

  // ---- PtyStreamHost callbacks ----

  /** @internal */
  sendPtyCredit(streamId: PtyChannelName, creditBytes: number): void {
    if (this._state !== "open" || creditBytes <= 0) {
      return;
    }
    const encoded = encodePtyCreditFrame(streamId, creditBytes);
    enqueue(this.controlQueue, { frame: { kind: "binary", data: encoded } });
    this.schedulePump();
  }

  /** @internal */
  closePtyStream(
    ptyId: string,
    initiatedBy: "local" | "remote",
    error: KotoError | undefined,
    notifyRemote: boolean,
  ): void {
    const stream = this.ptyStreams.get(ptyId);
    if (stream === undefined) {
      return;
    }
    this.ptyStreams.delete(ptyId);
    this.ptyRoundRobinOrder = this.ptyRoundRobinOrder.filter((id) => id !== ptyId);
    this.recordClosedPtyTombstone(ptyId);

    stream.finalizeClose(initiatedBy, error);

    if (notifyRemote && this._state === "open") {
      const encoded = encodePtyCloseFrame(stream.channel, error);
      enqueue(this.controlQueue, { frame: { kind: "binary", data: encoded } });
      this.schedulePump();
    }
  }

  /** @internal */
  schedulePump(): void {
    if (this.pumping || this._state !== "open") {
      return;
    }
    this.pumping = true;
    void this.runPump();
  }

  // ---- Internal scheduling & helpers ----

  private rejectClosed<T>(): Promise<T> {
    return Promise.reject(
      new KotoTransportError(
        createKotoError("machine_disconnected", "StreamMux is closed", true, { preWire: true }),
      ),
    );
  }

  private failProtocol(error: KotoError): void {
    this.emitError(error);
    this.channel.close({
      code: CLOSE_CODE_PROTOCOL_ERROR,
      reason: "protocol_error",
      error,
    });
  }

  private recordClosedPtyTombstone(ptyId: string): void {
    if (this.closedPtyTombstones.has(ptyId)) {
      return;
    }
    if (this.closedPtyTombstones.size >= MAX_CLOSED_PTY_TOMBSTONES) {
      const oldest = this.closedPtyTombstones.values().next().value;
      if (oldest !== undefined) {
        this.closedPtyTombstones.delete(oldest);
      }
    }
    this.closedPtyTombstones.add(ptyId);
  }

  private getAuthoritativeBufferedBytes(): number {
    const physicalBuffered = this.channel.bufferedBytes ?? 0;
    return (
      this.authoritativeQueuedBytes + Math.max(this.inFlightAuthoritativeBytes, physicalBuffered)
    );
  }

  private triggerSlowConsumer(bufferedBytes: number): KotoError {
    const error = createKotoError(
      "slow_consumer",
      `Authoritative stream buffer exceeded limit (${bufferedBytes} > ${this.maxAuthoritativeBufferBytes} bytes)`,
      true,
      {
        bufferedBytes,
        limitBytes: this.maxAuthoritativeBufferBytes,
      },
    );
    this.emitError(error);
    this.channel.close({
      code: CLOSE_CODE_SLOW_CONSUMER,
      reason: "slow_consumer",
      error,
    });
    return error;
  }

  private enqueueControlRaw(frame: RawFrame, lane: RpcLane = "control"): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      enqueue(this.rpcQueues[lane], { frame, resolve, reject });
      this.schedulePump();
    });
  }

  private pickNextPtyChunk(): OutboundPtyChunk | null {
    const count = this.ptyRoundRobinOrder.length;
    for (let i = 0; i < count; i += 1) {
      const ptyId = this.ptyRoundRobinOrder.shift();
      if (ptyId === undefined) {
        break;
      }
      const stream = this.ptyStreams.get(ptyId);
      if (stream === undefined || stream.state !== "open") {
        continue;
      }
      this.ptyRoundRobinOrder.push(ptyId);

      const chunk = stream.takeNextOutboundChunk();
      if (chunk !== null) {
        return chunk;
      }
    }
    return null;
  }

  private reliableLane(channel: string) {
    return channel === "events" ? this.directoryQueue : this.authoritativeQueue;
  }

  private laneReady(lane: Lane): boolean {
    switch (lane) {
      case "directory":
        return this.directoryQueue.length > 0;
      case "session":
        return this.authoritativeQueue.length > 0;
      case "delta":
        return this.ephemeralQueue.length > 0;
      case "pty":
        for (const stream of this.ptyStreams.values()) {
          if (stream.hasReadyOutboundChunk()) return true;
        }
        return false;
      default:
        return this.rpcQueues[lane].length > 0;
    }
  }

  private nextLane(): Lane | undefined {
    // Bound priority bursts by bytes and frames. Rotate one grant through
    // ready lanes so continuous traffic cannot starve a large transfer.
    if (this.burstFrames >= 16 || this.burstBytes >= 256 * 1024) {
      this.burstFrames = 0;
      this.burstBytes = 0;
      for (let i = 0; i < laneOrder.length; i++) {
        const lane = laneOrder[this.nextFairLane];
        this.nextFairLane = (this.nextFairLane + 1) % laneOrder.length;
        if (lane && this.laneReady(lane)) return lane;
      }
    }
    return laneOrder.find((lane) => this.laneReady(lane));
  }

  private takeNext(lane: Lane): OutboundControlItem | undefined {
    if (lane === "pty") return this.pickNextPtyChunk() ?? undefined;
    if (lane !== "directory" && lane !== "session" && lane !== "delta") {
      const item = this.rpcQueues[lane].shift();
      dequeued(lane, item);
      return item;
    }
    // A fairness grant must never take a newer delta across its own
    // session's snapshot or catch-up marker, or vice versa.
    const channel =
      lane === "delta"
        ? this.ephemeralQueue[0]?.frame.channel
        : lane === "directory"
          ? "events"
          : this.authoritativeQueue[0]?.channel;
    if (!channel) return;
    const queue = this.reliableLane(channel);
    const authIndex = queue.findIndex((item) => item.channel === channel);
    const auth = queue[authIndex];
    const deltaIndex = this.ephemeralQueue.findIndex((item) => item.frame.channel === channel);
    const delta = this.ephemeralQueue[deltaIndex];
    if (delta && (!auth || delta.order < auth.order)) {
      this.ephemeralQueue.splice(deltaIndex, 1);
      dequeued("delta", delta);
      this.ephemeralQueuedBytes -= delta.bytes;
      return { frame: { kind: "text", data: delta.serialized } };
    }
    if (!auth) return;
    queue.splice(authIndex, 1);
    dequeued(auth.channel === "events" ? "directory" : "session", auth);
    this.authoritativeQueuedBytes -= auth.bytes;
    this.inFlightAuthoritativeBytes = auth.bytes;
    return auth;
  }

  private async runPump(): Promise<void> {
    try {
      while (this._state === "open") {
        const lane = this.nextLane();
        if (!lane) break;
        const item = this.takeNext(lane);
        if (!item) break;
        this.burstFrames++;
        this.burstBytes += rawFrameByteLength(item.frame);
        try {
          await this.channel.send(item.frame);
          item.resolve?.();
        } catch (err) {
          item.reject?.(err);
        } finally {
          this.inFlightAuthoritativeBytes = 0;
        }
      }
    } finally {
      this.pumping = false;
      if (this._state === "open" && laneOrder.some((lane) => this.laneReady(lane))) {
        this.schedulePump();
      } else {
        this.burstFrames = 0;
        this.burstBytes = 0;
      }
    }
  }

  // ---- Inbound dispatch ----

  private handleInboundFrame(raw: RawFrame): void {
    this.history.communication();
    if (this._state !== "open") {
      return;
    }
    if (raw.kind === "binary") {
      this.handleInboundBinary(raw.data);
      return;
    }
    this.handleInboundText(raw.data);
  }

  private recordInboundActivity(): void {
    this.inboundSinceProbe = true;
    this.missedHeartbeats = 0;
    if (this._state !== "open" || !this.heartbeatEnabled) {
      return;
    }
    if (this.activePing === null) {
      this.scheduleNextHeartbeat();
    } else if (!this.activePing.explicit) {
      this.clearHeartbeatTimeoutTimer();
      this.activePing = null;
      this.scheduleNextHeartbeat();
    }
  }

  private handleInboundBinary(data: Uint8Array): void {
    let decoded: ReturnType<typeof decodePtyBinaryFrame>;
    try {
      decoded = decodePtyBinaryFrame(data);
    } catch (err) {
      const kotoErr = isKotoTransportError(err)
        ? err.kotoError
        : createKotoError("protocol_error", "Malformed binary PTY frame", false);
      this.failProtocol(kotoErr);
      return;
    }

    this.recordInboundActivity();

    if (decoded.kind === "data") {
      if (this.closedPtyTombstones.has(decoded.ptyId)) {
        // Ignore late in-flight DATA frames for a PTY stream already closed on this connection
        return;
      }
      let stream = this.ptyStreams.get(decoded.ptyId);
      if (stream === undefined) {
        stream = new ManagedPtyStream(this, decoded.ptyId, this.ptyConfig);
        this.ptyStreams.set(decoded.ptyId, stream);
        this.ptyRoundRobinOrder.push(decoded.ptyId);
        for (const listener of [...this.ptyStreamListeners]) {
          listener(stream);
        }
      }
      if (!stream.pushInboundData(decoded.payload)) {
        const overflowErr = createKotoError(
          "slow_consumer",
          `PTY stream ${decoded.streamId} exceeded inbound credit window`,
          true,
          { channel: decoded.streamId, ptyId: decoded.ptyId },
        );
        this.closePtyStream(decoded.ptyId, "local", overflowErr, true);
      }
      return;
    }

    if (decoded.kind === "credit") {
      const stream = this.ptyStreams.get(decoded.ptyId);
      if (stream !== undefined && stream.state === "open") {
        stream.addSendCredit(decoded.creditBytes);
        this.schedulePump();
      }
      return;
    }

    if (decoded.kind === "close") {
      if (this.ptyStreams.has(decoded.ptyId)) {
        this.closePtyStream(decoded.ptyId, "remote", decoded.error, false);
      } else {
        this.recordClosedPtyTombstone(decoded.ptyId);
      }
    }
  }

  private validateInboundChannel(
    channel: string,
    allowedKinds?: readonly ("control" | "events" | "session" | "pty")[],
  ): boolean {
    try {
      const parsed = parseLogicalChannel(channel);
      if (allowedKinds !== undefined && !allowedKinds.includes(parsed.kind)) {
        throw new KotoTransportError(
          createKotoError("protocol_error", `Unexpected channel "${channel}"`, false, { channel }),
        );
      }
      return true;
    } catch (err) {
      const kotoErr = isKotoTransportError(err)
        ? err.kotoError
        : createKotoError("protocol_error", `Invalid logical channel "${channel}"`, false, {
            channel,
          });
      this.failProtocol(kotoErr);
      return false;
    }
  }

  private handleInboundText(text: string): void {
    const textBytes = utf8ByteLength(text);
    if (textBytes > MAX_TEXT_FRAME_BYTES) {
      this.failProtocol(
        createKotoError(
          "protocol_error",
          `Inbound JSON text frame exceeds max size (${textBytes} > ${MAX_TEXT_FRAME_BYTES})`,
          false,
          { bytes: textBytes, maxBytes: MAX_TEXT_FRAME_BYTES },
        ),
      );
      return;
    }

    let frame: WireFrame;
    try {
      const parsedJson: unknown = JSON.parse(text);
      frame = wireFrameSchema.parse(parsedJson);
    } catch {
      this.failProtocol(createKotoError("protocol_error", "Invalid JSON or wire frame", false));
      return;
    }

    if (
      frame.type === "res" &&
      frame.id.startsWith(INTERNAL_PING_ID_PREFIX) &&
      this.activePing !== null &&
      this.activePing.id === frame.id
    ) {
      this.handleHeartbeatPong();
      return;
    }

    this.recordInboundActivity();

    switch (frame.type) {
      case "hello":
      case "hello_ack": {
        for (const listener of [...this.controlListeners]) {
          listener(frame);
        }
        return;
      }

      case "sub": {
        if (!this.validateInboundChannel(frame.channel)) {
          return;
        }
        for (const listener of [...this.controlListeners]) {
          listener(frame);
        }
        for (const listener of [...this.subscribeListeners]) {
          listener(frame);
        }
        return;
      }

      case "unsub": {
        if (frame.channel !== undefined && !this.validateInboundChannel(frame.channel)) {
          return;
        }
        for (const listener of [...this.controlListeners]) {
          listener(frame);
        }
        for (const listener of [...this.unsubscribeListeners]) {
          listener(frame);
        }
        return;
      }

      case "req": {
        if (frame.channel !== undefined && !this.validateInboundChannel(frame.channel)) {
          return;
        }
        if (frame.method === INTERNAL_PING_METHOD) {
          const pong: ResFrame = resFrameSchema.parse({
            type: "res",
            id: frame.id,
            ok: true,
            result: {
              sentAt: frame.params?.sentAt ?? null,
              receivedAt: Date.now(),
            },
          });
          enqueue(this.controlQueue, { frame: { kind: "text", data: JSON.stringify(pong) } });
          this.schedulePump();
          return;
        }

        for (const listener of [...this.controlListeners]) {
          listener(frame);
        }
        void this.dispatchRpcRequest(frame);
        return;
      }

      case "res": {
        if (frame.id.startsWith(INTERNAL_PING_ID_PREFIX)) {
          // Never leak late internal heartbeat pongs to user controlListeners
          return;
        }
        const pending = this.pendingRequests.get(frame.id);
        if (pending !== undefined) {
          this.pendingRequests.delete(frame.id);
          if (pending.timer !== null) {
            clearTimeout(pending.timer);
          }
          try {
            pending.observe?.(frame);
          } catch {
            // Diagnostics cannot change the fate of a completed RPC.
          }
          if (frame.ok) {
            pending.resolve(frame.result);
          } else {
            pending.reject(
              new KotoTransportError(
                frame.error ?? createKotoError("internal_error", "RPC failed", false),
              ),
            );
          }
        }
        for (const listener of [...this.controlListeners]) {
          listener(frame);
        }
        return;
      }

      case "event": {
        if (!this.validateInboundChannel(frame.channel, ["events", "session"])) {
          return;
        }
        for (const listener of [...this.eventListeners]) {
          listener(frame);
        }
        const scoped = this.channelEventListeners.get(frame.channel);
        if (scoped !== undefined) {
          for (const listener of [...scoped]) {
            listener(frame);
          }
        }
        return;
      }

      case "ephemeral": {
        if (!this.validateInboundChannel(frame.channel)) {
          return;
        }
        for (const listener of [...this.ephemeralListeners]) {
          listener(frame);
        }
        const scoped = this.channelEphemeralListeners.get(frame.channel);
        if (scoped !== undefined) {
          for (const listener of [...scoped]) {
            listener(frame);
          }
        }
      }
    }
  }

  private async dispatchRpcRequest(req: ReqFrame): Promise<void> {
    if (this.requestHandler === null) {
      const notFound: ResFrame = {
        type: "res",
        id: req.id,
        ok: false,
        error: createKotoError(
          "not_found",
          `No RPC handler registered for "${req.method}"`,
          false,
          {
            method: req.method,
          },
        ),
      };
      if (this._state === "open") {
        enqueue(this.controlQueue, { frame: { kind: "text", data: JSON.stringify(notFound) } });
        this.schedulePump();
      }
      return;
    }

    const timing: ResponseTiming = {};
    try {
      const result = await this.requestHandler(req, timing);
      if (this._state !== "open") {
        return;
      }
      const resFrame: ResFrame = resFrameSchema.parse({
        type: "res",
        id: req.id,
        ...timing,
        ok: true,
        ...(result !== undefined ? { result } : {}),
      });
      const serialized = isSessionViewRpc(req.method, req.params)
        ? serializeSessionView(resFrame)
        : JSON.stringify(resFrame);
      assertTextFrameWithinLimit(serialized);
      enqueue(this.rpcQueues[rpcLane(req.method, req.params)], {
        frame: { kind: "text", data: serialized },
      });
      this.schedulePump();
    } catch (err) {
      if (this._state !== "open") {
        return;
      }
      const kotoErr = isKotoTransportError(err)
        ? err.kotoError
        : createKotoError(
            "internal_error",
            err instanceof Error ? err.message : "Unhandled RPC handler error",
            false,
            { method: req.method },
          );
      const resFrame: ResFrame = {
        type: "res",
        id: req.id,
        ...timing,
        ok: false,
        error: kotoErr,
      };
      enqueue(this.controlQueue, { frame: { kind: "text", data: JSON.stringify(resFrame) } });
      this.schedulePump();
    }
  }

  // ---- Heartbeat Ping/Pong ----

  private scheduleNextHeartbeat(): void {
    this.clearHeartbeatIntervalTimer();
    if (this._state !== "open" || !this.heartbeatEnabled) {
      return;
    }
    this.heartbeatIntervalTimer = setTimeout(() => {
      this.heartbeatIntervalTimer = null;
      if (this._state === "open" && this.activePing === null) {
        this.sendHeartbeatPing();
      }
    }, this.heartbeatIntervalMs);
    unrefTimer(this.heartbeatIntervalTimer);
  }

  private sendHeartbeatPing(callbacks?: {
    readonly resolve: (rttMs: number) => void;
    readonly reject: (err: unknown) => void;
  }): void {
    if (this._state !== "open") {
      callbacks?.reject(
        new KotoTransportError(
          createKotoError("machine_disconnected", "StreamMux is closed", true),
        ),
      );
      return;
    }
    if (this.activePing !== null) {
      callbacks?.reject(
        new KotoTransportError(
          createKotoError("conflict", "A heartbeat ping is already in flight", true),
        ),
      );
      return;
    }

    const id = `${INTERNAL_PING_ID_PREFIX}${++this.pingCounter}`;
    const sentAt = Date.now();
    this.inboundSinceProbe = false;
    this.probeStartedAt = sentAt;
    this.activePing = {
      id,
      sentAt: performance.now(),
      explicit: callbacks !== undefined,
      ...(callbacks !== undefined ? callbacks : {}),
    };

    const pingFrame: ReqFrame = {
      type: "req",
      id,
      method: INTERNAL_PING_METHOD,
      channel: CONTROL_CHANNEL,
      params: { sentAt },
    };

    enqueue(this.controlQueue, { frame: { kind: "text", data: JSON.stringify(pingFrame) } });
    this.schedulePump();

    this.clearHeartbeatTimeoutTimer();
    this.heartbeatTimeoutTimer = setTimeout(() => {
      this.heartbeatTimeoutTimer = null;
      this.handleHeartbeatTimeout();
    }, this.heartbeatTimeoutMs);
    unrefTimer(this.heartbeatTimeoutTimer);
  }

  private handleHeartbeatPong(): void {
    this.clearHeartbeatTimeoutTimer();
    const active = this.activePing;
    this.activePing = null;
    const now = Date.now();
    this.lastPongAt = now;
    this.missedHeartbeats = 0;
    if (active !== null) {
      const ms = Math.max(0, performance.now() - active.sentAt);
      this.history.sample(ms);
      active.resolve?.(ms);
    }
    if (this.heartbeatEnabled && this._state === "open") {
      this.scheduleNextHeartbeat();
    }
  }

  private handleHeartbeatTimeout(): void {
    if (this._state !== "open") {
      return;
    }
    const active = this.activePing;
    this.activePing = null;
    this.history.timeout();
    this.missedHeartbeats += 1;

    const timeoutError = createKotoError(
      "timeout",
      `Heartbeat ping timed out after ${this.heartbeatTimeoutMs}ms (missed ${this.missedHeartbeats}/${this.heartbeatMaxMissed})`,
      true,
      {
        timeoutMs: this.heartbeatTimeoutMs,
        missedHeartbeats: this.missedHeartbeats,
        maxMissed: this.heartbeatMaxMissed,
      },
    );

    if (active !== null) {
      active.reject?.(new KotoTransportError(timeoutError));
    }

    // A late frame or a timer that fired after sleep deserves one fresh
    // probe. Cap this grace so one-way traffic cannot mask a broken uplink.
    const delayedTimer = Date.now() - this.probeStartedAt >= 2 * this.heartbeatTimeoutMs;
    const confirm =
      this.heartbeatEnabled &&
      this.missedHeartbeats === this.heartbeatMaxMissed &&
      (this.inboundSinceProbe || delayedTimer);
    if (this.missedHeartbeats >= this.heartbeatMaxMissed && !confirm) {
      this.heartbeatExpired = true;
      for (const listener of [...this.heartbeatTimeoutListeners]) {
        listener(timeoutError);
      }
      this.emitError(timeoutError);
      this.channel.close({
        code: CLOSE_CODE_HEARTBEAT_TIMEOUT,
        reason: "heartbeat_timeout",
        error: timeoutError,
      });
      return;
    }

    if (this.heartbeatEnabled) {
      this.sendHeartbeatPing();
    }
  }

  private clearHeartbeatIntervalTimer(): void {
    if (this.heartbeatIntervalTimer !== null) {
      clearTimeout(this.heartbeatIntervalTimer);
      this.heartbeatIntervalTimer = null;
    }
  }

  private clearHeartbeatTimeoutTimer(): void {
    if (this.heartbeatTimeoutTimer !== null) {
      clearTimeout(this.heartbeatTimeoutTimer);
      this.heartbeatTimeoutTimer = null;
    }
  }

  private emitError(error: KotoError): void {
    for (const listener of [...this.errorListeners]) {
      listener(error);
    }
  }

  private handleChannelClose(event: FrameChannelCloseEvent): void {
    if (this._state === "closed") {
      return;
    }
    this._state = "closed";
    const normalShutdown =
      event.initiatedBy === "local" && !event.error && (event.code === 1000 || event.code === 1001);
    if ((this.localClose || normalShutdown) && !this.heartbeatExpired)
      this.history.record("closed", "manual");
    else
      this.history.record("disconnected", this.heartbeatExpired ? "heartbeat_timeout" : "unknown");
    this.unsubChannelFrame();
    this.unsubChannelClose();
    this.clearHeartbeatIntervalTimer();
    this.clearHeartbeatTimeoutTimer();

    const closeErr = new KotoTransportError(
      event.error ??
        createKotoError(
          "machine_disconnected",
          event.reason ?? "Underlying FrameChannel closed",
          true,
        ),
    );

    if (this.activePing !== null) {
      const active = this.activePing;
      this.activePing = null;
      active.reject?.(closeErr);
    }

    for (const [, pending] of this.pendingRequests) {
      if (pending.timer !== null) {
        clearTimeout(pending.timer);
      }
      pending.reject(closeErr);
    }
    this.pendingRequests.clear();

    for (const queue of Object.values(this.rpcQueues)) {
      for (const item of queue.splice(0)) item.reject?.(closeErr);
    }
    for (const item of this.directoryQueue.splice(0)) item.reject(closeErr);
    for (const item of this.authoritativeQueue.splice(0)) {
      item.reject(closeErr);
    }
    this.authoritativeQueuedBytes = 0;
    this.inFlightAuthoritativeBytes = 0;

    this.ephemeralQueue.splice(0);
    this.ephemeralQueuedBytes = 0;

    for (const [ptyId] of [...this.ptyStreams]) {
      this.closePtyStream(ptyId, event.initiatedBy, event.error, false);
    }

    for (const listener of [...this.closeListeners]) {
      listener(event);
    }
  }
}
