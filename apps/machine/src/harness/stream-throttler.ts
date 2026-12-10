export const DEFAULT_STREAM_THROTTLE_INTERVAL_MS = 50;
export const DEFAULT_STREAM_THROTTLE_MAX_BYTES = 2 * 1024; // 2 KiB per ADR-0008

export type StreamChunkKind = "text" | "thinking";

export interface StreamChunkThrottlerOptions {
  readonly maxIntervalMs?: number;
  readonly maxBytes?: number;
  readonly onFlush: (kind: StreamChunkKind, mergedDelta: string) => void;
}

/**
 * Producer-side stream coalescer enforcing ADR-0008 throttling:
 * merges text/thinking deltas and flushes at most every 50ms or immediately when
 * buffered UTF-8 payload reaches 2 KiB (or when switching stream kind / flushing explicitly).
 */
export class StreamChunkThrottler {
  private readonly maxIntervalMs: number;
  private readonly maxBytes: number;
  private readonly onFlush: (kind: StreamChunkKind, mergedDelta: string) => void;

  private activeKind: StreamChunkKind | null = null;
  private buffer = "";
  private bufferBytes = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: StreamChunkThrottlerOptions) {
    this.maxIntervalMs = options.maxIntervalMs ?? DEFAULT_STREAM_THROTTLE_INTERVAL_MS;
    this.maxBytes = options.maxBytes ?? DEFAULT_STREAM_THROTTLE_MAX_BYTES;
    this.onFlush = options.onFlush;
  }

  push(kind: StreamChunkKind, delta: string): void {
    if (delta.length === 0) {
      return;
    }

    if (this.activeKind !== null && this.activeKind !== kind) {
      this.flush();
    }

    this.activeKind = kind;
    this.buffer += delta;
    this.bufferBytes += Buffer.byteLength(delta, "utf8");

    if (this.bufferBytes >= this.maxBytes) {
      this.flush();
      return;
    }

    if (this.timer === null) {
      this.timer = setTimeout(() => {
        this.timer = null;
        this.flush();
      }, this.maxIntervalMs);
      this.timer.unref();
    }
  }

  flush(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.activeKind === null || this.buffer.length === 0) {
      this.activeKind = null;
      this.buffer = "";
      this.bufferBytes = 0;
      return;
    }
    const kind = this.activeKind;
    const payload = this.buffer;
    this.activeKind = null;
    this.buffer = "";
    this.bufferBytes = 0;
    this.onFlush(kind, payload);
  }

  dispose(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.activeKind = null;
    this.buffer = "";
    this.bufferBytes = 0;
  }
}
