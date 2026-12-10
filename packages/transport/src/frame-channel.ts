import type { KotoError } from "@koto/protocol";
import { createKotoError, KotoTransportError } from "./errors.ts";

export type RawFrame =
  | { readonly kind: "text"; readonly data: string }
  | { readonly kind: "binary"; readonly data: Uint8Array };

export interface FrameChannelCloseOptions {
  readonly code?: number;
  readonly reason?: string;
  readonly error?: KotoError;
}

export interface FrameChannelCloseEvent {
  readonly code?: number;
  readonly reason?: string;
  readonly error?: KotoError;
  readonly initiatedBy: "local" | "remote";
}

export interface FrameChannel {
  readonly state: "open" | "closing" | "closed";
  readonly bufferedBytes?: number;
  send(frame: RawFrame): Promise<void> | void;
  onFrame(listener: (frame: RawFrame) => void): () => void;
  onClose(listener: (event: FrameChannelCloseEvent) => void): () => void;
  close(options?: FrameChannelCloseOptions): Promise<void> | void;
}

const textEncoder = new TextEncoder();

export function utf8ByteLength(text: string): number {
  if (typeof Buffer !== "undefined") {
    return Buffer.byteLength(text, "utf8");
  }
  return textEncoder.encode(text).byteLength;
}

export function rawFrameByteLength(frame: RawFrame): number {
  return frame.kind === "text" ? utf8ByteLength(frame.data) : frame.data.byteLength;
}

function cloneRawFrame(frame: RawFrame): RawFrame {
  return frame.kind === "binary" ? { kind: "binary", data: frame.data.slice() } : frame;
}

interface PendingDelivery {
  readonly frame: RawFrame;
  readonly bytes: number;
  readonly resolve: () => void;
  readonly reject: (err: unknown) => void;
}

export interface InMemoryDuplexOptions {
  readonly frameDelayMs?: number;
}

export class InMemoryFrameChannel implements FrameChannel {
  private _state: "open" | "closing" | "closed" = "open";
  private peer: InMemoryFrameChannel | null = null;
  private readonly frameDelayMs: number;
  private readonly frameListeners = new Set<(frame: RawFrame) => void>();
  private readonly closeListeners = new Set<(event: FrameChannelCloseEvent) => void>();
  private readonly outboundPending: PendingDelivery[] = [];
  private _bufferedBytes = 0;
  private inboundPaused = false;
  private dropOutbound = false;
  private dropInbound = false;
  private draining = false;
  private activeTimer: ReturnType<typeof setTimeout> | null = null;
  private closeError: KotoError | undefined;

  constructor(options?: InMemoryDuplexOptions) {
    this.frameDelayMs = options?.frameDelayMs ?? 0;
  }

  /** @internal */
  attachPeer(peer: InMemoryFrameChannel): void {
    this.peer = peer;
  }

  get state(): "open" | "closing" | "closed" {
    return this._state;
  }

  get bufferedBytes(): number {
    return this._bufferedBytes;
  }

  pauseInbound(): void {
    this.inboundPaused = true;
  }

  resumeInbound(): void {
    if (!this.inboundPaused) {
      return;
    }
    this.inboundPaused = false;
    this.peer?.scheduleDrain();
  }

  setDropOutbound(drop: boolean): void {
    this.dropOutbound = drop;
  }

  setDropInbound(drop: boolean): void {
    this.dropInbound = drop;
  }

  send(frame: RawFrame): Promise<void> {
    if (this._state !== "open" || this.peer === null || this.peer._state !== "open") {
      const err =
        this.closeError ?? createKotoError("machine_disconnected", "FrameChannel is closed", true);
      return Promise.reject(new KotoTransportError(err));
    }

    const cloned = cloneRawFrame(frame);
    const bytes = rawFrameByteLength(cloned);
    this._bufferedBytes += bytes;

    return new Promise<void>((resolve, reject) => {
      this.outboundPending.push({ frame: cloned, bytes, resolve, reject });
      this.scheduleDrain();
    });
  }

  onFrame(listener: (frame: RawFrame) => void): () => void {
    this.frameListeners.add(listener);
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
    if (this._state === "closed") {
      return;
    }
    const peer = this.peer;
    this.finalizeClose("local", options);
    if (peer !== null && peer._state !== "closed") {
      peer.finalizeClose("remote", options);
    }
  }

  private finalizeClose(initiatedBy: "local" | "remote", options?: FrameChannelCloseOptions): void {
    if (this._state === "closed") {
      return;
    }
    this._state = "closed";
    this.closeError = options?.error;
    if (this.activeTimer !== null) {
      clearTimeout(this.activeTimer);
      this.activeTimer = null;
    }
    this.draining = false;

    const rejectError = new KotoTransportError(
      options?.error ??
        createKotoError("machine_disconnected", options?.reason ?? "FrameChannel closed", true),
    );

    const pending = this.outboundPending.splice(0);
    this._bufferedBytes = 0;
    for (const item of pending) {
      item.reject(rejectError);
    }

    const event: FrameChannelCloseEvent = {
      initiatedBy,
      ...(options?.code !== undefined ? { code: options.code } : {}),
      ...(options?.reason !== undefined ? { reason: options.reason } : {}),
      ...(options?.error !== undefined ? { error: options.error } : {}),
    };

    for (const listener of [...this.closeListeners]) {
      listener(event);
    }
  }

  private scheduleDrain(): void {
    if (this.draining || this._state !== "open" || this.peer === null) {
      return;
    }
    if (this.outboundPending.length === 0 || this.peer.inboundPaused) {
      return;
    }
    this.draining = true;

    const step = (): void => {
      this.activeTimer = null;
      if (this._state !== "open" || this.peer === null || this.peer._state !== "open") {
        this.draining = false;
        return;
      }
      if (this.peer.inboundPaused) {
        this.draining = false;
        return;
      }
      const next = this.outboundPending.shift();
      if (next === undefined) {
        this.draining = false;
        return;
      }

      this._bufferedBytes = Math.max(0, this._bufferedBytes - next.bytes);
      const target = this.peer;
      if (!this.dropOutbound && !target.dropInbound) {
        target.deliverInbound(next.frame);
      }
      next.resolve();

      if (this._state === "open" && this.outboundPending.length > 0 && !target.inboundPaused) {
        scheduleNext();
      } else {
        this.draining = false;
      }
    };

    const scheduleNext = (): void => {
      if (this.frameDelayMs > 0) {
        this.activeTimer = setTimeout(step, this.frameDelayMs);
      } else {
        queueMicrotask(step);
      }
    };

    scheduleNext();
  }

  private deliverInbound(frame: RawFrame): void {
    if (this._state !== "open") {
      return;
    }
    for (const listener of [...this.frameListeners]) {
      listener(frame);
    }
  }
}

export interface InMemoryDuplexPair {
  readonly left: InMemoryFrameChannel;
  readonly right: InMemoryFrameChannel;
}

export function createInMemoryDuplexPair(options?: InMemoryDuplexOptions): InMemoryDuplexPair {
  const left = new InMemoryFrameChannel(options);
  const right = new InMemoryFrameChannel(options);
  left.attachPeer(right);
  right.attachPeer(left);
  return { left, right };
}
