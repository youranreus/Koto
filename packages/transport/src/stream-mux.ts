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
import { createKotoError, isKotoTransportError, KotoTransportError } from "./errors.ts";
import {
  type FrameChannel,
  type FrameChannelCloseEvent,
  type FrameChannelCloseOptions,
  type RawFrame,
  utf8ByteLength,
} from "./frame-channel.ts";

export const DEFAULT_MAX_AUTHORITATIVE_BUFFER_BYTES = 8 * 1024 * 1024; // 8 MiB per ADR-0008
export const DEFAULT_HEARTBEAT_INTERVAL_MS = 15_000;
export const DEFAULT_HEARTBEAT_TIMEOUT_MS = 5_000;
export const DEFAULT_HEARTBEAT_MAX_MISSED = 1;
export const DEFAULT_RPC_TIMEOUT_MS = 15_000;
export const DEFAULT_EPHEMERAL_MAX_QUEUED_FRAMES = 64;
export const DEFAULT_EPHEMERAL_MAX_QUEUED_BYTES = 256 * 1024; // 256 KiB
export const DEFAULT_PTY_INITIAL_CREDIT_BYTES = 256 * 1024; // 256 KiB
export const DEFAULT_PTY_MAX_CHUNK_BYTES = 16 * 1024; // 16 KiB
export const DEFAULT_PTY_MAX_BUFFERED_BYTES = 256 * 1024; // 256 KiB
export const DEFAULT_PTY_CREDIT_REPLENISH_RATIO = 0.5;
export const DEFAULT_PTY_CREDIT_TIMEOUT_MS = 5_000;
export const INTERNAL_PING_METHOD = "$koto.ping" as const;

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

export interface RequestOptions {
  readonly id?: string;
  readonly channel?: LogicalChannelName;
  readonly clientActionId?: string;
  readonly timeoutMs?: number;
}

export interface EphemeralSendResult {
  readonly status: "queued" | "coalesced" | "dropped";
}

export interface PtyStreamCloseEvent {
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
  onData(handler: (chunk: Uint8Array) => Promise<void> | void): () => void;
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

interface OutboundControlItem {
  readonly frame: RawFrame;
  readonly resolve?: () => void;
  readonly reject?: (err: unknown) => void;
}

interface OutboundAuthoritativeItem {
  readonly frame: RawFrame;
  readonly bytes: number;
  readonly resolve: () => void;
  readonly reject: (err: unknown) => void;
}

interface OutboundEphemeralItem {
  frame: EphemeralFrame;
  serialized: string;
  bytes: number;
}

interface PendingRpc {
  readonly resolve: (result: JsonValue | undefined) => void;
  readonly reject: (err: unknown) => void;
  readonly timer: ReturnType<typeof setTimeout> | null;
}

interface PendingPtyWrite {
  data: Uint8Array;
  offset: number;
  readonly resolve: () => void;
  readonly reject: (err: unknown) => void;
}

function unrefTimer(timer: ReturnType<typeof setTimeout>): void {
  if (typeof timer === "object" && timer !== null && "unref" in timer) {
    const candidate = timer as { unref?: () => void };
    if (typeof candidate.unref === "function") {
      candidate.unref();
    }
  }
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
    if (utf8ByteLength(JSON.stringify(merged)) <= maxBytes) {
      return merged;
    }
  }
  return null;
}

class ManagedPtyStream implements PtyStream {
  readonly ptyId: string;
  readonly channel: PtyChannelName;
  private readonly mux: StreamMux;
  private _state: "open" | "closed" = "open";
  private _paused = false;

  // Outbound state (sender credit window)
  sendCreditBytes: number;
  readonly pendingWrites: PendingPtyWrite[] = [];
  pendingSendBytes = 0;
  creditStarvedTimer: ReturnType<typeof setTimeout> | null = null;

  // Inbound state (receiver buffer & credit replenishment)
  private readonly inboundChunks: Uint8Array[] = [];
  private inboundBufferedBytes = 0;
  private uncreditedConsumedBytes = 0;
  private drainingInbound = false;
  private dataHandler: ((chunk: Uint8Array) => Promise<void> | void) | null = null;
  private readonly closeListeners = new Set<(event: PtyStreamCloseEvent) => void>();

  constructor(mux: StreamMux, ptyId: string, initialCreditBytes: number) {
    this.mux = mux;
    this.ptyId = ptyId;
    this.channel = ptyChannel(ptyId);
    this.sendCreditBytes = initialCreditBytes;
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
    return this.mux.enqueuePtyWrite(this, data);
  }

  onData(handler: (chunk: Uint8Array) => Promise<void> | void): () => void {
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
    this.mux.closePtyStream(this.ptyId, "local", error, true);
  }

  onClose(listener: (event: PtyStreamCloseEvent) => void): () => void {
    this.closeListeners.add(listener);
    return () => {
      this.closeListeners.delete(listener);
    };
  }

  /** @internal */
  pushInboundData(chunk: Uint8Array, initialCreditBytes: number): boolean {
    if (this._state !== "open") {
      return false;
    }
    if (this.inboundBufferedBytes + chunk.byteLength > initialCreditBytes) {
      return false;
    }
    this.inboundChunks.push(chunk);
    this.inboundBufferedBytes += chunk.byteLength;
    this.drainInbound();
    return true;
  }

  /** @internal */
  finalizeClose(initiatedBy: "local" | "remote", error?: KotoError): void {
    if (this._state === "closed") {
      return;
    }
    this._state = "closed";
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

    this.inboundChunks.splice(0);
    this.inboundBufferedBytes = 0;
    this.uncreditedConsumedBytes = 0;

    const event: PtyStreamCloseEvent = {
      ptyId: this.ptyId,
      channel: this.channel,
      initiatedBy,
      ...(error !== undefined ? { error } : {}),
    };
    for (const listener of [...this.closeListeners]) {
      listener(event);
    }
  }

  private drainInbound(): void {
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
    this.drainingInbound = true;

    const run = async (): Promise<void> => {
      try {
        while (
          this._state === "open" &&
          !this._paused &&
          this.dataHandler !== null &&
          this.inboundChunks.length > 0
        ) {
          const chunk = this.inboundChunks.shift();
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
          const threshold = this.mux.getPtyCreditReplenishThreshold();
          if (this.uncreditedConsumedBytes >= threshold) {
            const grant = this.uncreditedConsumedBytes;
            this.uncreditedConsumedBytes = 0;
            this.mux.sendPtyCredit(this.channel, grant);
          }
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
        this.mux.closePtyStream(this.ptyId, "local", kotoErr, true);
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

export class StreamMux {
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
  private readonly ptyInitialCreditBytes: number;
  private readonly ptyMaxChunkBytes: number;
  private readonly ptyMaxBufferedBytes: number;
  private readonly ptyCreditReplenishThreshold: number;
  private readonly ptyCreditTimeoutMs: number;

  // Priority outbound queues
  private readonly controlQueue: OutboundControlItem[] = [];
  private readonly authoritativeQueue: OutboundAuthoritativeItem[] = [];
  private authoritativeQueuedBytes = 0;
  private inFlightAuthoritativeBytes = 0;
  private readonly ephemeralQueue: OutboundEphemeralItem[] = [];
  private ephemeralQueuedBytes = 0;
  private ephemeralDroppedCount = 0;
  private ephemeralCoalescedCount = 0;

  // PTY streams
  private readonly ptyStreams = new Map<string, ManagedPtyStream>();
  private ptyRoundRobinOrder: string[] = [];

  // Pump state
  private pumping = false;

  // RPC tracking
  private requestCounter = 0;
  private readonly pendingRequests = new Map<string, PendingRpc>();
  private requestHandler:
    | ((req: ReqFrame) => Promise<JsonValue | undefined> | JsonValue | undefined)
    | null = null;

  // Heartbeat tracking
  private pingCounter = 0;
  private heartbeatIntervalTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimeoutTimer: ReturnType<typeof setTimeout> | null = null;
  private activePing: {
    readonly id: string;
    readonly sentAt: number;
    readonly resolve?: (rttMs: number) => void;
    readonly reject?: (err: unknown) => void;
  } | null = null;
  private lastPongAt: number | null = null;
  private missedHeartbeats = 0;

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
    this.maxAuthoritativeBufferBytes =
      options?.maxAuthoritativeBufferBytes ?? DEFAULT_MAX_AUTHORITATIVE_BUFFER_BYTES;
    this.defaultRpcTimeoutMs = options?.defaultRpcTimeoutMs ?? DEFAULT_RPC_TIMEOUT_MS;

    this.heartbeatEnabled = options?.heartbeat?.enabled ?? true;
    this.heartbeatIntervalMs = options?.heartbeat?.intervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS;
    this.heartbeatTimeoutMs = options?.heartbeat?.timeoutMs ?? DEFAULT_HEARTBEAT_TIMEOUT_MS;
    this.heartbeatMaxMissed = options?.heartbeat?.maxMissed ?? DEFAULT_HEARTBEAT_MAX_MISSED;

    this.ephemeralMaxQueuedFrames =
      options?.ephemeral?.maxQueuedFrames ?? DEFAULT_EPHEMERAL_MAX_QUEUED_FRAMES;
    this.ephemeralMaxQueuedBytes =
      options?.ephemeral?.maxQueuedBytes ?? DEFAULT_EPHEMERAL_MAX_QUEUED_BYTES;
    this.ephemeralCoalescer = options?.ephemeral?.coalesce;

    this.ptyInitialCreditBytes =
      options?.pty?.initialCreditBytes ?? DEFAULT_PTY_INITIAL_CREDIT_BYTES;
    this.ptyMaxChunkBytes = options?.pty?.maxChunkBytes ?? DEFAULT_PTY_MAX_CHUNK_BYTES;
    this.ptyMaxBufferedBytes =
      options?.pty?.maxBufferedBytesPerStream ?? DEFAULT_PTY_MAX_BUFFERED_BYTES;
    const replenishRatio = options?.pty?.creditReplenishRatio ?? DEFAULT_PTY_CREDIT_REPLENISH_RATIO;
    this.ptyCreditReplenishThreshold = Math.max(
      1,
      Math.floor(this.ptyInitialCreditBytes * replenishRatio),
    );
    this.ptyCreditTimeoutMs = options?.pty?.creditTimeoutMs ?? DEFAULT_PTY_CREDIT_TIMEOUT_MS;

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
    if (!Number.isInteger(intervalMs) || intervalMs <= 0) {
      throw new KotoTransportError(
        createKotoError(
          "protocol_error",
          `heartbeatIntervalMs must be positive, got ${intervalMs}`,
          false,
        ),
      );
    }
    this.heartbeatIntervalMs = intervalMs;
    if (this._state === "open" && this.heartbeatEnabled && this.activePing === null) {
      this.scheduleNextHeartbeat();
    }
  }

  ping(): Promise<number> {
    if (this._state !== "open") {
      return Promise.reject(
        new KotoTransportError(
          createKotoError("machine_disconnected", "StreamMux is closed", true),
        ),
      );
    }
    return new Promise<number>((resolve, reject) => {
      this.sendHeartbeatPing({ resolve, reject });
    });
  }

  // ---- Control channel API ----

  sendControlFrame(frame: ControlWireFrame): Promise<void> {
    if (this._state !== "open") {
      return Promise.reject(
        new KotoTransportError(
          createKotoError("machine_disconnected", "StreamMux is closed", true),
        ),
      );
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
    return this.enqueueControlRaw({ kind: "text", data: JSON.stringify(validated) });
  }

  request(
    method: string,
    params?: JsonObject,
    options?: RequestOptions,
  ): Promise<JsonValue | undefined> {
    if (this._state !== "open") {
      return Promise.reject(
        new KotoTransportError(
          createKotoError("machine_disconnected", "StreamMux is closed", true),
        ),
      );
    }
    const id = options?.id ?? `req-${++this.requestCounter}`;
    const channel = options?.channel ?? CONTROL_CHANNEL;
    parseLogicalChannel(channel);

    const reqFrame: ReqFrame = reqFrameSchema.parse({
      type: "req",
      id,
      method,
      channel,
      ...(params !== undefined ? { params } : {}),
      ...(options?.clientActionId !== undefined ? { clientActionId: options.clientActionId } : {}),
    });

    const timeoutMs = options?.timeoutMs ?? this.defaultRpcTimeoutMs;

    return new Promise<JsonValue | undefined>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          if (this.pendingRequests.delete(id)) {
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

      this.pendingRequests.set(id, { resolve, reject, timer });

      void this.enqueueControlRaw({ kind: "text", data: JSON.stringify(reqFrame) }).catch((err) => {
        const pending = this.pendingRequests.get(id);
        if (pending !== undefined) {
          this.pendingRequests.delete(id);
          if (pending.timer !== null) {
            clearTimeout(pending.timer);
          }
          pending.reject(err);
        }
      });
    });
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
    handler: (req: ReqFrame) => Promise<JsonValue | undefined> | JsonValue | undefined,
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
      return Promise.reject(
        new KotoTransportError(
          createKotoError("machine_disconnected", "StreamMux is closed", true),
        ),
      );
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

    const serialized = JSON.stringify(validated);
    const bytes = utf8ByteLength(serialized);
    const projectedBytes = this.getAuthoritativeBufferedBytes() + bytes;

    if (projectedBytes > this.maxAuthoritativeBufferBytes) {
      const slowErr = this.triggerSlowConsumer(projectedBytes);
      return Promise.reject(new KotoTransportError(slowErr));
    }

    return new Promise<void>((resolve, reject) => {
      this.authoritativeQueue.push({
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
    const bytes = utf8ByteLength(serialized);

    if (bytes > this.ephemeralMaxQueuedBytes) {
      this.ephemeralDroppedCount += 1;
      return { status: "dropped" };
    }

    const atHighWater =
      this.ephemeralQueue.length >= this.ephemeralMaxQueuedFrames ||
      this.ephemeralQueuedBytes + bytes > this.ephemeralMaxQueuedBytes;

    if (atHighWater) {
      // Attempt to coalesce with the latest queued ephemeral frame for the same (channel, event)
      for (let i = this.ephemeralQueue.length - 1; i >= 0; i -= 1) {
        const existing = this.ephemeralQueue[i];
        if (
          existing !== undefined &&
          existing.frame.channel === validated.channel &&
          existing.frame.event === validated.event
        ) {
          const coalescedFrame = this.ephemeralCoalescer
            ? this.ephemeralCoalescer(existing.frame, validated)
            : defaultCoalesceEphemeral(existing.frame, validated, this.ephemeralMaxQueuedBytes);

          const replacement = coalescedFrame ?? validated;
          const replacementSerialized =
            replacement === validated ? serialized : JSON.stringify(replacement);
          const replacementBytes =
            replacement === validated ? bytes : utf8ByteLength(replacementSerialized);

          const deltaBytes = replacementBytes - existing.bytes;
          if (this.ephemeralQueuedBytes + deltaBytes <= this.ephemeralMaxQueuedBytes) {
            existing.frame = replacement;
            existing.serialized = replacementSerialized;
            existing.bytes = replacementBytes;
            this.ephemeralQueuedBytes += deltaBytes;
            if (coalescedFrame !== null) {
              this.ephemeralCoalescedCount += 1;
            } else {
              this.ephemeralDroppedCount += 1;
            }
            this.schedulePump();
            return { status: coalescedFrame !== null ? "coalesced" : "dropped" };
          }
          break;
        }
      }

      // Otherwise evict oldest ephemeral frames until within watermarks
      while (
        this.ephemeralQueue.length > 0 &&
        (this.ephemeralQueue.length >= this.ephemeralMaxQueuedFrames ||
          this.ephemeralQueuedBytes + bytes > this.ephemeralMaxQueuedBytes)
      ) {
        const evicted = this.ephemeralQueue.shift();
        if (evicted !== undefined) {
          this.ephemeralQueuedBytes = Math.max(0, this.ephemeralQueuedBytes - evicted.bytes);
          this.ephemeralDroppedCount += 1;
        }
      }

      if (
        this.ephemeralQueue.length >= this.ephemeralMaxQueuedFrames ||
        this.ephemeralQueuedBytes + bytes > this.ephemeralMaxQueuedBytes
      ) {
        this.ephemeralDroppedCount += 1;
        return { status: "dropped" };
      }

      this.ephemeralQueue.push({ frame: validated, serialized, bytes });
      this.ephemeralQueuedBytes += bytes;
      this.schedulePump();
      return { status: "dropped" };
    }

    this.ephemeralQueue.push({ frame: validated, serialized, bytes });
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

  openPty(ptyId: string): PtyStream {
    if (this._state !== "open") {
      throw new KotoTransportError(
        createKotoError("machine_disconnected", "StreamMux is closed", true),
      );
    }
    // Validate ptyId
    ptyChannel(ptyId);
    const existing = this.ptyStreams.get(ptyId);
    if (existing !== undefined) {
      return existing;
    }
    const stream = new ManagedPtyStream(this, ptyId, this.ptyInitialCreditBytes);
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
    this.channel.close(options);
  }

  // ---- Internal helpers used by ManagedPtyStream ----

  /** @internal */
  getPtyCreditReplenishThreshold(): number {
    return this.ptyCreditReplenishThreshold;
  }

  /** @internal */
  sendPtyCredit(streamId: PtyChannelName, creditBytes: number): void {
    if (this._state !== "open" || creditBytes <= 0) {
      return;
    }
    const encoded = encodePtyCreditFrame(streamId, creditBytes);
    this.controlQueue.push({ frame: { kind: "binary", data: encoded } });
    this.schedulePump();
  }

  /** @internal */
  enqueuePtyWrite(stream: ManagedPtyStream, data: Uint8Array): Promise<void> {
    if (this._state !== "open") {
      return Promise.reject(
        new KotoTransportError(
          createKotoError("machine_disconnected", "StreamMux is closed", true),
        ),
      );
    }
    if (stream.state !== "open") {
      return Promise.reject(
        new KotoTransportError(
          createKotoError("slow_consumer", `PTY stream ${stream.channel} is closed`, true, {
            channel: stream.channel,
            ptyId: stream.ptyId,
          }),
        ),
      );
    }
    if (data.byteLength === 0) {
      return Promise.resolve();
    }

    const projectedPending = stream.pendingSendBytes + data.byteLength;
    const budget = stream.sendCreditBytes + this.ptyMaxBufferedBytes;
    if (projectedPending > budget) {
      const err = createKotoError(
        "slow_consumer",
        `PTY stream ${stream.channel} exhausted credit window (${projectedPending} > ${budget})`,
        true,
        {
          channel: stream.channel,
          ptyId: stream.ptyId,
          availableCreditBytes: stream.sendCreditBytes,
          bufferedBytes: projectedPending,
        },
      );
      this.closePtyStream(stream.ptyId, "local", err, true);
      return Promise.reject(new KotoTransportError(err));
    }

    const copy = data.slice();
    return new Promise<void>((resolve, reject) => {
      stream.pendingWrites.push({ data: copy, offset: 0, resolve, reject });
      stream.pendingSendBytes += copy.byteLength;
      if (stream.sendCreditBytes === 0) {
        this.ensurePtyCreditTimer(stream);
      }
      this.schedulePump();
    });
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

    stream.finalizeClose(initiatedBy, error);

    if (notifyRemote && this._state === "open") {
      const encoded = encodePtyCloseFrame(stream.channel, error);
      this.controlQueue.push({ frame: { kind: "binary", data: encoded } });
      this.schedulePump();
    }
  }

  // ---- Internal scheduling & transport handling ----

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

  private enqueueControlRaw(frame: RawFrame): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.controlQueue.push({ frame, resolve, reject });
      this.schedulePump();
    });
  }

  private ensurePtyCreditTimer(stream: ManagedPtyStream): void {
    if (stream.creditStarvedTimer !== null || stream.state !== "open") {
      return;
    }
    stream.creditStarvedTimer = setTimeout(() => {
      stream.creditStarvedTimer = null;
      if (stream.state === "open" && stream.sendCreditBytes === 0 && stream.pendingSendBytes > 0) {
        const err = createKotoError(
          "slow_consumer",
          `PTY stream ${stream.channel} credit window starved for ${this.ptyCreditTimeoutMs}ms`,
          true,
          {
            channel: stream.channel,
            ptyId: stream.ptyId,
            timeoutMs: this.ptyCreditTimeoutMs,
          },
        );
        this.closePtyStream(stream.ptyId, "local", err, true);
      }
    }, this.ptyCreditTimeoutMs);
    unrefTimer(stream.creditStarvedTimer);
  }

  private pickNextPtyChunk(): {
    readonly frame: RawFrame;
    readonly resolve?: () => void;
    readonly reject?: (err: unknown) => void;
  } | null {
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

      if (stream.sendCreditBytes <= 0 || stream.pendingWrites.length === 0) {
        continue;
      }

      const head = stream.pendingWrites[0];
      if (head === undefined) {
        continue;
      }

      const remaining = head.data.byteLength - head.offset;
      const chunkLen = Math.min(remaining, this.ptyMaxChunkBytes, stream.sendCreditBytes);
      const chunk = head.data.subarray(head.offset, head.offset + chunkLen);
      head.offset += chunkLen;
      stream.sendCreditBytes -= chunkLen;
      stream.pendingSendBytes = Math.max(0, stream.pendingSendBytes - chunkLen);

      const finishedWrite = head.offset >= head.data.byteLength;
      if (finishedWrite) {
        stream.pendingWrites.shift();
      }

      if (stream.sendCreditBytes === 0 && stream.pendingSendBytes > 0) {
        this.ensurePtyCreditTimer(stream);
      }

      const encoded = encodePtyDataFrame(stream.channel, chunk);
      return {
        frame: { kind: "binary", data: encoded },
        ...(finishedWrite ? { resolve: head.resolve, reject: head.reject } : {}),
      };
    }
    return null;
  }

  private schedulePump(): void {
    if (this.pumping || this._state !== "open") {
      return;
    }
    this.pumping = true;
    void this.runPump();
  }

  private async runPump(): Promise<void> {
    try {
      while (this._state === "open") {
        // Priority 0: control frames (incl. Ping/Pong & PTY CREDIT/CLOSE)
        const control = this.controlQueue.shift();
        if (control !== undefined) {
          try {
            await this.channel.send(control.frame);
            control.resolve?.();
          } catch (err) {
            control.reject?.(err);
          }
          continue;
        }

        // Priority 1: authoritative events & session:<sessionId>
        const auth = this.authoritativeQueue.shift();
        if (auth !== undefined) {
          this.authoritativeQueuedBytes = Math.max(0, this.authoritativeQueuedBytes - auth.bytes);
          this.inFlightAuthoritativeBytes = auth.bytes;
          try {
            await this.channel.send(auth.frame);
            auth.resolve();
          } catch (err) {
            auth.reject(err);
          } finally {
            this.inFlightAuthoritativeBytes = 0;
          }
          continue;
        }

        // Priority 2: PTY binary DATA chunks (round-robin, credit-gated)
        const ptyChunk = this.pickNextPtyChunk();
        if (ptyChunk !== undefined && ptyChunk !== null) {
          try {
            await this.channel.send(ptyChunk.frame);
            ptyChunk.resolve?.();
          } catch (err) {
            ptyChunk.reject?.(err);
          }
          continue;
        }

        // Priority 3: ephemeral transient frames
        const eph = this.ephemeralQueue.shift();
        if (eph !== undefined) {
          this.ephemeralQueuedBytes = Math.max(0, this.ephemeralQueuedBytes - eph.bytes);
          try {
            await this.channel.send({ kind: "text", data: eph.serialized });
          } catch {
            // Best-effort transient frame; channel close handles disconnect notification
          }
          continue;
        }

        break;
      }
    } finally {
      this.pumping = false;
      if (this._state === "open" && this.hasReadyOutboundWork()) {
        this.schedulePump();
      }
    }
  }

  private hasReadyOutboundWork(): boolean {
    if (
      this.controlQueue.length > 0 ||
      this.authoritativeQueue.length > 0 ||
      this.ephemeralQueue.length > 0
    ) {
      return true;
    }
    for (const stream of this.ptyStreams.values()) {
      if (
        stream.state === "open" &&
        stream.sendCreditBytes > 0 &&
        stream.pendingWrites.length > 0
      ) {
        return true;
      }
    }
    return false;
  }

  // ---- Inbound dispatch ----

  private handleInboundFrame(raw: RawFrame): void {
    if (this._state !== "open") {
      return;
    }
    if (raw.kind === "binary") {
      this.handleInboundBinary(raw.data);
      return;
    }
    this.handleInboundText(raw.data);
  }

  private handleInboundBinary(data: Uint8Array): void {
    let decoded: ReturnType<typeof decodePtyBinaryFrame>;
    try {
      decoded = decodePtyBinaryFrame(data);
    } catch (err) {
      const kotoErr = isKotoTransportError(err)
        ? err.kotoError
        : createKotoError("protocol_error", "Malformed binary PTY frame", false);
      this.emitError(kotoErr);
      this.channel.close({
        code: CLOSE_CODE_PROTOCOL_ERROR,
        reason: "protocol_error",
        error: kotoErr,
      });
      return;
    }

    if (decoded.kind === "data") {
      let stream = this.ptyStreams.get(decoded.ptyId);
      if (stream === undefined) {
        stream = new ManagedPtyStream(this, decoded.ptyId, this.ptyInitialCreditBytes);
        this.ptyStreams.set(decoded.ptyId, stream);
        this.ptyRoundRobinOrder.push(decoded.ptyId);
        for (const listener of [...this.ptyStreamListeners]) {
          listener(stream);
        }
      }
      const accepted = stream.pushInboundData(decoded.payload, this.ptyInitialCreditBytes);
      if (!accepted) {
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
        stream.sendCreditBytes += decoded.creditBytes;
        if (stream.creditStarvedTimer !== null) {
          clearTimeout(stream.creditStarvedTimer);
          stream.creditStarvedTimer = null;
        }
        this.schedulePump();
      }
      return;
    }

    if (decoded.kind === "close") {
      this.closePtyStream(decoded.ptyId, "remote", decoded.error, false);
    }
  }

  private handleInboundText(text: string): void {
    let frame: WireFrame;
    try {
      const parsedJson: unknown = JSON.parse(text);
      frame = wireFrameSchema.parse(parsedJson);
    } catch {
      const kotoErr = createKotoError("protocol_error", "Invalid JSON or wire frame", false);
      this.emitError(kotoErr);
      this.channel.close({
        code: CLOSE_CODE_PROTOCOL_ERROR,
        reason: "protocol_error",
        error: kotoErr,
      });
      return;
    }

    switch (frame.type) {
      case "hello":
      case "hello_ack": {
        for (const listener of [...this.controlListeners]) {
          listener(frame);
        }
        return;
      }

      case "sub": {
        for (const listener of [...this.controlListeners]) {
          listener(frame);
        }
        for (const listener of [...this.subscribeListeners]) {
          listener(frame);
        }
        return;
      }

      case "unsub": {
        for (const listener of [...this.controlListeners]) {
          listener(frame);
        }
        for (const listener of [...this.unsubscribeListeners]) {
          listener(frame);
        }
        return;
      }

      case "req": {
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
          this.controlQueue.push({ frame: { kind: "text", data: JSON.stringify(pong) } });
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
        if (this.activePing !== null && this.activePing.id === frame.id) {
          this.handleHeartbeatPong();
          return;
        }
        const pending = this.pendingRequests.get(frame.id);
        if (pending !== undefined) {
          this.pendingRequests.delete(frame.id);
          if (pending.timer !== null) {
            clearTimeout(pending.timer);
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
        try {
          const parsedChannel = parseLogicalChannel(frame.channel);
          if (parsedChannel.kind !== "events" && parsedChannel.kind !== "session") {
            throw new KotoTransportError(
              createKotoError(
                "protocol_error",
                `Unexpected event channel "${frame.channel}"`,
                false,
              ),
            );
          }
        } catch (err) {
          const kotoErr = isKotoTransportError(err)
            ? err.kotoError
            : createKotoError("protocol_error", "Invalid event channel", false);
          this.emitError(kotoErr);
          this.channel.close({
            code: CLOSE_CODE_PROTOCOL_ERROR,
            reason: "protocol_error",
            error: kotoErr,
          });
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
        try {
          parseLogicalChannel(frame.channel);
        } catch (err) {
          const kotoErr = isKotoTransportError(err)
            ? err.kotoError
            : createKotoError("protocol_error", "Invalid ephemeral channel", false);
          this.emitError(kotoErr);
          this.channel.close({
            code: CLOSE_CODE_PROTOCOL_ERROR,
            reason: "protocol_error",
            error: kotoErr,
          });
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
        this.controlQueue.push({ frame: { kind: "text", data: JSON.stringify(notFound) } });
        this.schedulePump();
      }
      return;
    }

    try {
      const result = await this.requestHandler(req);
      if (this._state !== "open") {
        return;
      }
      const resFrame: ResFrame = resFrameSchema.parse({
        type: "res",
        id: req.id,
        ok: true,
        ...(result !== undefined ? { result } : {}),
      });
      this.controlQueue.push({ frame: { kind: "text", data: JSON.stringify(resFrame) } });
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
        ok: false,
        error: kotoErr,
      };
      this.controlQueue.push({ frame: { kind: "text", data: JSON.stringify(resFrame) } });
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
      // Piggyback or reject concurrent manual ping? Reject cleanly if another ping is already waiting.
      callbacks?.reject(
        new KotoTransportError(
          createKotoError("conflict", "A heartbeat ping is already in flight", true),
        ),
      );
      return;
    }

    const id = `$ping:${++this.pingCounter}`;
    const sentAt = Date.now();
    this.activePing = {
      id,
      sentAt,
      ...(callbacks !== undefined ? callbacks : {}),
    };

    const pingFrame: ReqFrame = {
      type: "req",
      id,
      method: INTERNAL_PING_METHOD,
      channel: CONTROL_CHANNEL,
      params: { sentAt },
    };

    this.controlQueue.push({ frame: { kind: "text", data: JSON.stringify(pingFrame) } });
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
      active.resolve?.(Math.max(0, now - active.sentAt));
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

    if (this.missedHeartbeats >= this.heartbeatMaxMissed) {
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

    for (const item of this.controlQueue.splice(0)) {
      item.reject?.(closeErr);
    }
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
