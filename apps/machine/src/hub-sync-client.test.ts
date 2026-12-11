import type { EventFrame } from "@koto/protocol";
import {
  MACHINE_BACKFILL_MAX_BATCH_BYTES,
  MACHINE_BACKFILL_MAX_BATCH_EVENTS,
  utf8ByteLength,
} from "@koto/transport";
import { describe, expect, it } from "vitest";
import { chunkEventsForBackfill } from "./hub-sync-client.ts";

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

  it("returns empty array for empty input", () => {
    expect(chunkEventsForBackfill([])).toEqual([]);
  });
});
