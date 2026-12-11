import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MIND_DELTA_COALESCE_INTERVAL_MS,
  MIND_DELTA_COALESCE_MAX_BYTES,
  type MindCoalescedDelta,
  MindDeltaCoalescer,
} from "./delta-coalescer.ts";

describe("MindDeltaCoalescer (ADR-0008 50ms / 2KiB)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("coalesces multiple deltas within 50ms into a single batch per (sessionId, turnId, type)", () => {
    vi.useFakeTimers();
    const flushed: MindCoalescedDelta[] = [];
    const coalescer = new MindDeltaCoalescer({
      onFlush: (batch) => flushed.push(batch),
    });

    coalescer.push({
      sessionId: "s1",
      turnId: "t1",
      type: "mind.message.delta",
      delta: "Hello ",
      segment: 0,
      offset: 0,
    });
    coalescer.push({
      sessionId: "s1",
      turnId: "t1",
      type: "mind.message.delta",
      delta: "world",
      segment: 0,
      offset: 6,
    });
    coalescer.push({
      sessionId: "s2",
      turnId: "t2",
      type: "mind.message.delta",
      delta: "Other session",
    });

    expect(flushed).toHaveLength(0);

    vi.advanceTimersByTime(MIND_DELTA_COALESCE_INTERVAL_MS - 1);
    expect(flushed).toHaveLength(0);

    vi.advanceTimersByTime(1);
    expect(flushed).toEqual([
      {
        sessionId: "s1",
        turnId: "t1",
        type: "mind.message.delta",
        delta: "Hello world",
        segment: 0,
        offset: 0,
      },
      {
        sessionId: "s2",
        turnId: "t2",
        type: "mind.message.delta",
        delta: "Other session",
      },
    ]);

    coalescer.dispose();
  });

  it("flushes immediately once buffered UTF-8 bytes reach 2 KiB without waiting 50ms", () => {
    vi.useFakeTimers();
    const flushed: MindCoalescedDelta[] = [];
    const coalescer = new MindDeltaCoalescer({
      onFlush: (batch) => flushed.push(batch),
    });

    const half = "a".repeat(MIND_DELTA_COALESCE_MAX_BYTES / 2);
    coalescer.push({ sessionId: "s1", turnId: "t1", type: "mind.message.delta", delta: half });
    expect(flushed).toHaveLength(0);

    coalescer.push({ sessionId: "s1", turnId: "t1", type: "mind.message.delta", delta: half });
    expect(flushed).toHaveLength(1);
    expect(flushed[0]?.delta.length).toBe(MIND_DELTA_COALESCE_MAX_BYTES);

    // Timer was cleared; advancing time must not double-flush
    vi.advanceTimersByTime(100);
    expect(flushed).toHaveLength(1);

    coalescer.dispose();
  });

  it("preserves reasoning -> message ordering and flushes synchronously on flushSession / flushAll", () => {
    vi.useFakeTimers();
    const events: string[] = [];
    const coalescer = new MindDeltaCoalescer({
      onFlush: (batch) => events.push(`${batch.type}:${batch.sessionId}:${batch.delta}`),
    });

    coalescer.push({
      sessionId: "s1",
      turnId: "t1",
      type: "mind.reasoning.delta",
      delta: "step 1. ",
    });
    coalescer.push({
      sessionId: "s1",
      turnId: "t1",
      type: "mind.reasoning.delta",
      delta: "step 2.",
    });
    // Switching to message delta flushes buffered reasoning first
    coalescer.push({
      sessionId: "s1",
      turnId: "t1",
      type: "mind.message.delta",
      delta: "Answer: ",
    });
    coalescer.push({
      sessionId: "s1",
      turnId: "t1",
      type: "mind.message.delta",
      delta: "42",
    });

    expect(events).toEqual(["mind.reasoning.delta:s1:step 1. step 2."]);

    // Explicit flush before turn completion
    coalescer.flushSession("s1");
    events.push("mind.turn.completed:s1");

    expect(events).toEqual([
      "mind.reasoning.delta:s1:step 1. step 2.",
      "mind.message.delta:s1:Answer: 42",
      "mind.turn.completed:s1",
    ]);

    // flushAll flushes remaining sessions before disconnect
    coalescer.push({ sessionId: "s2", turnId: "t9", type: "mind.message.delta", delta: "tail" });
    coalescer.flushAll();
    expect(events[events.length - 1]).toBe("mind.message.delta:s2:tail");

    coalescer.dispose();
  });
});
