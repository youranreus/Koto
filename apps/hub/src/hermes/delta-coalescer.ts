export const MIND_DELTA_COALESCE_INTERVAL_MS = 50;
export const MIND_DELTA_COALESCE_MAX_BYTES = 2 * 1024; // 2 KiB per ADR-0008

export type MindDeltaEventType = "mind.message.delta" | "mind.reasoning.delta";

export interface MindDeltaChunkInput {
  readonly sessionId: string;
  readonly turnId?: string;
  readonly type: MindDeltaEventType;
  readonly delta: string;
  readonly segment?: number;
  readonly offset?: number;
}

export interface MindCoalescedDelta {
  readonly sessionId: string;
  readonly turnId?: string;
  readonly type: MindDeltaEventType;
  readonly delta: string;
  readonly segment?: number;
  readonly offset?: number;
}

export interface MindDeltaCoalescerOptions {
  readonly maxIntervalMs?: number;
  readonly maxBytes?: number;
  readonly onFlush: (batch: MindCoalescedDelta) => void;
}

interface PendingBucket {
  readonly key: string;
  readonly sessionId: string;
  readonly turnId?: string;
  readonly type: MindDeltaEventType;
  buffer: string;
  bufferBytes: number;
  segment?: number;
  offset?: number;
  timer: ReturnType<typeof setTimeout> | null;
}

function makeBucketKey(
  sessionId: string,
  turnId: string | undefined,
  type: MindDeltaEventType,
): string {
  return `${sessionId}\0${turnId ?? ""}\0${type}`;
}

/**
 * Producer-side delta coalescer enforcing ADR-0008 (50 ms / 2 KiB) for
 * `mind.message.delta` and `mind.reasoning.delta` per `(sessionId, turnId, type)`.
 *
 * Preserves chronological ordering when a session/turn alternates between
 * reasoning and message deltas (or message segments) by flushing the prior
 * bucket before buffering the new one.
 */
export class MindDeltaCoalescer {
  private readonly maxIntervalMs: number;
  private readonly maxBytes: number;
  private readonly onFlush: (batch: MindCoalescedDelta) => void;
  private readonly buckets = new Map<string, PendingBucket>();

  constructor(options: MindDeltaCoalescerOptions) {
    this.maxIntervalMs = options.maxIntervalMs ?? MIND_DELTA_COALESCE_INTERVAL_MS;
    this.maxBytes = options.maxBytes ?? MIND_DELTA_COALESCE_MAX_BYTES;
    this.onFlush = options.onFlush;
  }

  push(chunk: MindDeltaChunkInput): void {
    if (chunk.delta.length === 0) {
      return;
    }

    // Flush the opposite delta kind for the same (sessionId, turnId) first so
    // reasoning -> message -> reasoning ordering is strictly preserved.
    const otherType: MindDeltaEventType =
      chunk.type === "mind.message.delta" ? "mind.reasoning.delta" : "mind.message.delta";
    const otherKey = makeBucketKey(chunk.sessionId, chunk.turnId, otherType);
    if (this.buckets.has(otherKey)) {
      this.flushBucket(otherKey);
    }

    const key = makeBucketKey(chunk.sessionId, chunk.turnId, chunk.type);
    let bucket = this.buckets.get(key);

    // If message segment changed mid-stream, flush prior segment first.
    if (
      bucket !== undefined &&
      chunk.type === "mind.message.delta" &&
      (bucket.segment !== chunk.segment ||
        (chunk.offset !== undefined &&
          bucket.offset !== undefined &&
          chunk.offset !== bucket.offset + bucket.buffer.length))
    ) {
      this.flushBucket(key);
      bucket = undefined;
    }

    if (bucket === undefined) {
      bucket = {
        key,
        sessionId: chunk.sessionId,
        ...(chunk.turnId !== undefined ? { turnId: chunk.turnId } : {}),
        type: chunk.type,
        buffer: "",
        bufferBytes: 0,
        ...(chunk.segment !== undefined ? { segment: chunk.segment } : {}),
        ...(chunk.offset !== undefined ? { offset: chunk.offset } : {}),
        timer: null,
      };
      this.buckets.set(key, bucket);
    }

    bucket.buffer += chunk.delta;
    bucket.bufferBytes += Buffer.byteLength(chunk.delta, "utf8");

    if (bucket.bufferBytes >= this.maxBytes) {
      this.flushBucket(key);
      return;
    }

    if (bucket.timer === null) {
      bucket.timer = setTimeout(() => {
        this.flushBucket(key);
      }, this.maxIntervalMs);
      bucket.timer.unref();
    }
  }

  flushSession(sessionId: string): void {
    const keysToFlush: string[] = [];
    for (const [key, bucket] of this.buckets) {
      if (bucket.sessionId === sessionId) {
        keysToFlush.push(key);
      }
    }
    for (const key of keysToFlush) {
      this.flushBucket(key);
    }
  }

  flushAll(): void {
    const keysToFlush = [...this.buckets.keys()];
    for (const key of keysToFlush) {
      this.flushBucket(key);
    }
  }

  dispose(): void {
    for (const bucket of this.buckets.values()) {
      if (bucket.timer !== null) {
        clearTimeout(bucket.timer);
        bucket.timer = null;
      }
    }
    this.buckets.clear();
  }

  private flushBucket(key: string): void {
    const bucket = this.buckets.get(key);
    if (bucket === undefined) {
      return;
    }
    this.buckets.delete(key);
    if (bucket.timer !== null) {
      clearTimeout(bucket.timer);
      bucket.timer = null;
    }
    if (bucket.buffer.length === 0) {
      return;
    }
    this.onFlush({
      sessionId: bucket.sessionId,
      ...(bucket.turnId !== undefined ? { turnId: bucket.turnId } : {}),
      type: bucket.type,
      delta: bucket.buffer,
      ...(bucket.segment !== undefined ? { segment: bucket.segment } : {}),
      ...(bucket.offset !== undefined ? { offset: bucket.offset } : {}),
    });
  }
}
