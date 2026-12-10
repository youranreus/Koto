import type { KotoError } from "@koto/protocol";
import WebSocket, { type RawData } from "ws";
import { MAX_BINARY_FRAME_BYTES } from "./binary-frame.ts";
import { createKotoError, KotoTransportError } from "./errors.ts";
import {
  type FrameChannel,
  type FrameChannelCloseEvent,
  type FrameChannelCloseOptions,
  type RawFrame,
  rawFrameByteLength,
} from "./frame-channel.ts";
import { MAX_TEXT_FRAME_BYTES } from "./stream-mux.ts";
import { unrefTimer } from "./timers.ts";
import { noopErrorHandler, safeTerminateWebSocket } from "./ws-dial.ts";

const DEFAULT_MAX_PENDING_INBOUND_BYTES = 4 * 1024 * 1024; // 4 MiB
const MAX_WS_CLOSE_REASON_BYTES = 123;
const DEFAULT_CLOSE_GRACE_MS = 1_000;

export function sanitizeCloseCode(code: number | undefined): number {
  if (code === undefined || !Number.isInteger(code)) {
    return 1000;
  }
  if (
    (code >= 1000 && code <= 1014 && code !== 1004 && code !== 1005 && code !== 1006) ||
    (code >= 3000 && code <= 4999)
  ) {
    return code;
  }
  return 1000;
}

function truncateCloseReason(reason: string | undefined): string | undefined {
  if (reason === undefined || reason.length === 0) {
    return undefined;
  }
  const buf = Buffer.from(reason, "utf8");
  if (buf.byteLength <= MAX_WS_CLOSE_REASON_BYTES) {
    return reason;
  }
  // Safely slice by UTF-8 characters so we never emit broken surrogates
  let result = "";
  let bytes = 0;
  for (const ch of reason) {
    const chBytes = Buffer.byteLength(ch, "utf8");
    if (bytes + chBytes > MAX_WS_CLOSE_REASON_BYTES) {
      break;
    }
    result += ch;
    bytes += chBytes;
  }
  return result;
}

function rawDataToBuffer(data: RawData): Buffer {
  if (Buffer.isBuffer(data)) {
    return data;
  }
  if (Array.isArray(data)) {
    return Buffer.concat(data);
  }
  return Buffer.from(data);
}

function rawDataToUint8Array(data: RawData): Uint8Array {
  const buf = rawDataToBuffer(data);
  // Copy into a standalone Uint8Array so pooled Node Buffer slabs are not retained
  return new Uint8Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
}

export interface WebSocketFrameChannelOptions {
  readonly maxTextFrameBytes?: number;
  readonly maxBinaryFrameBytes?: number;
  readonly maxPendingInboundBytes?: number;
  readonly closeGraceMs?: number;
}

export class WebSocketFrameChannel implements FrameChannel {
  private readonly socket: WebSocket;
  private readonly maxTextFrameBytes: number;
  private readonly maxBinaryFrameBytes: number;
  private readonly maxPendingInboundBytes: number;
  private readonly closeGraceMs: number;

  private _state: "open" | "closing" | "closed";
  private readonly frameListeners = new Set<(frame: RawFrame) => void>();
  private readonly closeListeners = new Set<(event: FrameChannelCloseEvent) => void>();

  // Buffer frames arriving while no listener is attached (e.g., between handshake & StreamMux mount)
  private readonly pendingInbound: RawFrame[] = [];
  private pendingInboundBytes = 0;
  private flushingInbound = false;

  private localCloseInitiated = false;
  private localCloseOptions: FrameChannelCloseOptions | undefined;
  private closeEmitted = false;
  private closeGraceTimer: ReturnType<typeof setTimeout> | null = null;
  private lastSocketError: Error | undefined;

  constructor(socket: WebSocket, options?: WebSocketFrameChannelOptions) {
    this.socket = socket;
    this.maxTextFrameBytes = options?.maxTextFrameBytes ?? MAX_TEXT_FRAME_BYTES;
    this.maxBinaryFrameBytes = options?.maxBinaryFrameBytes ?? MAX_BINARY_FRAME_BYTES;
    this.maxPendingInboundBytes =
      options?.maxPendingInboundBytes ?? DEFAULT_MAX_PENDING_INBOUND_BYTES;
    this.closeGraceMs = options?.closeGraceMs ?? DEFAULT_CLOSE_GRACE_MS;

    if (socket.readyState === WebSocket.OPEN) {
      this._state = "open";
    } else if (socket.readyState === WebSocket.CLOSING) {
      this._state = "closing";
    } else {
      this._state = "closed";
    }

    this.socket.on("message", this.handleMessage);
    this.socket.on("close", this.handleClose);
    this.socket.on("error", this.handleError);
  }

  get state(): "open" | "closing" | "closed" {
    return this._state;
  }

  get bufferedBytes(): number {
    return this.socket.bufferedAmount;
  }

  send(frame: RawFrame): Promise<void> {
    if (this._state !== "open" || this.socket.readyState !== WebSocket.OPEN) {
      const error =
        this.localCloseOptions?.error ??
        createKotoError("machine_disconnected", "WebSocketFrameChannel is closed", true);
      return Promise.reject(new KotoTransportError(error));
    }

    const bytes = rawFrameByteLength(frame);
    const limit = frame.kind === "text" ? this.maxTextFrameBytes : this.maxBinaryFrameBytes;
    if (bytes > limit) {
      return Promise.reject(
        new KotoTransportError(
          createKotoError(
            "protocol_error",
            `WebSocket ${frame.kind} frame exceeds max size (${bytes} > ${limit})`,
            false,
            { kind: frame.kind, bytes, maxBytes: limit },
          ),
        ),
      );
    }

    return new Promise<void>((resolve, reject) => {
      const payload = frame.kind === "text" ? frame.data : frame.data;
      this.socket.send(
        payload,
        { binary: frame.kind === "binary", compress: false },
        (err?: Error | null) => {
          if (err !== undefined && err !== null) {
            reject(
              new KotoTransportError(
                createKotoError(
                  "machine_disconnected",
                  err.message || "WebSocket send failed",
                  true,
                ),
                { cause: err },
              ),
            );
            return;
          }
          resolve();
        },
      );
    });
  }

  onFrame(listener: (frame: RawFrame) => void): () => void {
    this.frameListeners.add(listener);
    if (this.pendingInbound.length > 0 && !this.flushingInbound) {
      this.scheduleInboundFlush();
    }
    return () => {
      this.frameListeners.delete(listener);
    };
  }

  onClose(listener: (event: FrameChannelCloseEvent) => void): () => void {
    this.closeListeners.add(listener);
    return () => {
      this.closeListeners.delete(listener);
    };
  }

  close(options?: FrameChannelCloseOptions): void {
    if (this._state === "closed" || this._state === "closing") {
      return;
    }
    this._state = "closing";
    this.localCloseInitiated = true;
    this.localCloseOptions = options;

    if (this.socket.readyState === WebSocket.CLOSED) {
      this.emitClose(options?.code ?? 1000, options?.reason ?? "");
      return;
    }

    const code = sanitizeCloseCode(options?.code);
    const reason = truncateCloseReason(options?.reason);

    try {
      if (this.socket.readyState === WebSocket.OPEN) {
        this.socket.close(code, reason);
      } else {
        safeTerminateWebSocket(this.socket);
      }
    } catch {
      safeTerminateWebSocket(this.socket);
    }

    this.closeGraceTimer = setTimeout(() => {
      this.closeGraceTimer = null;
      if (!this.closeEmitted) {
        safeTerminateWebSocket(this.socket);
        this.emitClose(code, reason ?? "");
      }
    }, this.closeGraceMs);
    unrefTimer(this.closeGraceTimer);
  }

  terminate(options?: FrameChannelCloseOptions): void {
    if (this._state === "closed") {
      return;
    }
    this.localCloseInitiated = true;
    this.localCloseOptions = options;
    safeTerminateWebSocket(this.socket);
    this.emitClose(options?.code ?? 1006, options?.reason ?? "terminated");
  }

  private readonly handleMessage = (data: RawData, isBinary: boolean): void => {
    if (this._state !== "open") {
      return;
    }
    const frame: RawFrame = isBinary
      ? { kind: "binary", data: rawDataToUint8Array(data) }
      : { kind: "text", data: rawDataToBuffer(data).toString("utf8") };

    if (this.frameListeners.size === 0 || this.flushingInbound || this.pendingInbound.length > 0) {
      const bytes = rawFrameByteLength(frame);
      if (this.pendingInboundBytes + bytes > this.maxPendingInboundBytes) {
        const overflowErr = createKotoError(
          "slow_consumer",
          `Inbound pre-attach frame buffer exceeded ${this.maxPendingInboundBytes} bytes`,
          true,
        );
        this.close({ code: 4008, reason: "slow_consumer", error: overflowErr });
        return;
      }
      this.pendingInbound.push(frame);
      this.pendingInboundBytes += bytes;
      if (this.frameListeners.size > 0 && !this.flushingInbound) {
        this.scheduleInboundFlush();
      }
      return;
    }

    this.dispatchFrame(frame);
  };

  private scheduleInboundFlush(): void {
    this.flushingInbound = true;
    queueMicrotask(() => {
      this.flushingInbound = false;
      while (
        this._state === "open" &&
        this.frameListeners.size > 0 &&
        this.pendingInbound.length > 0
      ) {
        const next = this.pendingInbound.shift();
        if (next === undefined) {
          break;
        }
        this.pendingInboundBytes = Math.max(0, this.pendingInboundBytes - rawFrameByteLength(next));
        this.dispatchFrame(next);
      }
    });
  }

  private dispatchFrame(frame: RawFrame): void {
    for (const listener of [...this.frameListeners]) {
      listener(frame);
    }
  }

  private readonly handleError = (err: Error): void => {
    this.lastSocketError = err;
  };

  private readonly handleClose = (code: number, reasonBuffer: Buffer): void => {
    const reason = reasonBuffer.toString("utf8");
    this.emitClose(code, reason);
  };

  private emitClose(code: number, reason: string): void {
    if (this.closeEmitted) {
      return;
    }
    this.closeEmitted = true;
    this._state = "closed";
    if (this.closeGraceTimer !== null) {
      clearTimeout(this.closeGraceTimer);
      this.closeGraceTimer = null;
    }
    this.pendingInbound.length = 0;
    this.pendingInboundBytes = 0;

    this.socket.off("message", this.handleMessage);
    this.socket.off("close", this.handleClose);
    // Attach a no-op error listener before detaching handleError so late async socket
    // errors after close()/terminate() never become uncaught EventEmitter errors.
    this.socket.off("error", noopErrorHandler);
    this.socket.on("error", noopErrorHandler);
    this.socket.off("error", this.handleError);

    let closeError: KotoError | undefined = this.localCloseOptions?.error;
    if (
      closeError === undefined &&
      this.lastSocketError !== undefined &&
      !this.localCloseInitiated
    ) {
      closeError = createKotoError(
        "machine_disconnected",
        this.lastSocketError.message || "WebSocket closed with error",
        true,
      );
    }

    const effectiveCode = this.localCloseOptions?.code ?? code;
    const effectiveReason =
      this.localCloseOptions?.reason ?? (reason.length > 0 ? reason : undefined);

    const event: FrameChannelCloseEvent = {
      initiatedBy: this.localCloseInitiated ? "local" : "remote",
      ...(effectiveCode !== undefined ? { code: effectiveCode } : {}),
      ...(effectiveReason !== undefined ? { reason: effectiveReason } : {}),
      ...(closeError !== undefined ? { error: closeError } : {}),
    };

    for (const listener of [...this.closeListeners]) {
      listener(event);
    }
  }
}
