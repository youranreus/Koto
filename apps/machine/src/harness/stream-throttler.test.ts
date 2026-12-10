import { describe, expect, it, vi } from "vitest";
import { StreamChunkThrottler } from "./stream-throttler.ts";

describe("StreamChunkThrottler (50ms or 2 KiB coalescing)", () => {
  it("coalesces rapid deltas within the 50ms window into one flush", async () => {
    vi.useFakeTimers();
    try {
      const emitted: Array<{ kind: string; delta: string }> = [];
      const throttler = new StreamChunkThrottler({
        maxIntervalMs: 50,
        maxBytes: 2048,
        onFlush: (kind, delta) => emitted.push({ kind, delta }),
      });

      throttler.push("text", "Hello");
      throttler.push("text", ", ");
      throttler.push("text", "world!");

      expect(emitted).toHaveLength(0);
      vi.advanceTimersByTime(49);
      expect(emitted).toHaveLength(0);
      vi.advanceTimersByTime(1);
      expect(emitted).toEqual([{ kind: "text", delta: "Hello, world!" }]);

      throttler.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("flushes immediately when accumulated UTF-8 bytes reach 2 KiB", () => {
    vi.useFakeTimers();
    try {
      const emitted: Array<{ kind: string; delta: string }> = [];
      const throttler = new StreamChunkThrottler({
        maxIntervalMs: 50,
        maxBytes: 2048,
        onFlush: (kind, delta) => emitted.push({ kind, delta }),
      });

      const chunk1 = "a".repeat(1500);
      const chunk2 = "b".repeat(600); // total 2100 >= 2048
      throttler.push("text", chunk1);
      expect(emitted).toHaveLength(0);

      throttler.push("text", chunk2);
      expect(emitted).toEqual([{ kind: "text", delta: chunk1 + chunk2 }]);

      throttler.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("flushes immediately when switching between thinking and text to preserve order", () => {
    vi.useFakeTimers();
    try {
      const emitted: Array<{ kind: string; delta: string }> = [];
      const throttler = new StreamChunkThrottler({
        maxIntervalMs: 50,
        maxBytes: 2048,
        onFlush: (kind, delta) => emitted.push({ kind, delta }),
      });

      throttler.push("thinking", "Step 1. ");
      throttler.push("thinking", "Step 2.");
      throttler.push("text", "Final answer");
      throttler.flush();

      expect(emitted).toEqual([
        { kind: "thinking", delta: "Step 1. Step 2." },
        { kind: "text", delta: "Final answer" },
      ]);

      throttler.dispose();
    } finally {
      vi.useRealTimers();
    }
  });
});
