import type { EventFrame, SubFrame } from "@koto/protocol";
import { describe, expect, it } from "vitest";
import {
  CursorTracker,
  evaluateCatchupWindow,
  GLOBAL_EVENT_RETENTION_MAX_AGE_MS,
  GLOBAL_EVENT_RETENTION_MAX_COUNT,
  GLOBAL_EVENTS_MAX_CATCHUP_LAG,
  MACHINE_BACKFILL_MAX_BATCH_BYTES,
  MACHINE_BACKFILL_MAX_BATCH_EVENTS,
  SESSION_EVENTS_MAX_CATCHUP_LAG,
  validateSubCursor,
} from "./cursors.ts";

function makeEvent(
  overrides: Partial<EventFrame> & Pick<EventFrame, "channel" | "seq">,
): EventFrame {
  return {
    type: "event",
    channel: overrides.channel,
    event: overrides.event ?? "state.updated",
    seq: overrides.seq,
    epochId: overrides.epochId ?? "epoch-1",
    timestamp: overrides.timestamp ?? "2026-12-10T12:00:00.000Z",
    payload: overrides.payload ?? {},
  };
}

describe("layered sequencing constants (ADR-0008)", () => {
  it("matches the spec catch-up, retention, and backfill limits", () => {
    expect(GLOBAL_EVENTS_MAX_CATCHUP_LAG).toBe(2_000);
    expect(SESSION_EVENTS_MAX_CATCHUP_LAG).toBe(500);
    expect(GLOBAL_EVENT_RETENTION_MAX_COUNT).toBe(10_000);
    expect(GLOBAL_EVENT_RETENTION_MAX_AGE_MS).toBe(7 * 24 * 60 * 60 * 1000);
    expect(MACHINE_BACKFILL_MAX_BATCH_EVENTS).toBe(100);
    expect(MACHINE_BACKFILL_MAX_BATCH_BYTES).toBe(1024 * 1024);
  });
});

describe("CursorTracker", () => {
  it("tracks epochId, machineSeq/hubSeq, and independent sessionSeq streams", () => {
    const machineTracker = new CursorTracker({
      globalScope: "machine",
      epochId: "epoch-m1",
      globalSeq: 0,
    });

    expect(
      machineTracker.applyEventFrame(makeEvent({ channel: "events", seq: 1, epochId: "epoch-m1" })),
    ).toEqual({ status: "accepted", seq: 1, epochId: "epoch-m1" });

    expect(
      machineTracker.applyEventFrame(
        makeEvent({ channel: "session:s1", seq: 1, epochId: "epoch-m1" }),
      ),
    ).toEqual({ status: "accepted", seq: 1, epochId: "epoch-m1" });

    expect(
      machineTracker.applyEventFrame(
        makeEvent({ channel: "session:s2", seq: 10, epochId: "epoch-m1" }),
      ),
    ).toEqual({ status: "accepted", seq: 10, epochId: "epoch-m1" });

    expect(
      machineTracker.applyEventFrame(
        makeEvent({ channel: "session:s2", seq: 11, epochId: "epoch-m1" }),
      ),
    ).toEqual({ status: "accepted", seq: 11, epochId: "epoch-m1" });

    expect(machineTracker.snapshot()).toEqual({
      epochId: "epoch-m1",
      machineSeq: 1,
      sessionSeqs: { s1: 1, s2: 11 },
    });

    const hubTracker = new CursorTracker({
      globalScope: "hub",
      epochId: "epoch-h1",
      globalSeq: 41,
    });
    expect(
      hubTracker.applyEventFrame(makeEvent({ channel: "events", seq: 42, epochId: "epoch-h1" })),
    ).toEqual({ status: "accepted", seq: 42, epochId: "epoch-h1" });
    expect(hubTracker.snapshot()).toEqual({
      epochId: "epoch-h1",
      hubSeq: 42,
      sessionSeqs: {},
    });
  });

  it("detects duplicates, sequence gaps, and epochId mismatches without corrupting state", () => {
    const tracker = new CursorTracker({
      globalScope: "hub",
      epochId: "epoch-1",
      globalSeq: 5,
    });

    // Duplicate
    expect(tracker.applyEventFrame(makeEvent({ channel: "events", seq: 5 }))).toEqual({
      status: "duplicate",
      seq: 5,
      currentSeq: 5,
    });

    // Gap
    expect(tracker.applyEventFrame(makeEvent({ channel: "events", seq: 8 }))).toEqual({
      status: "gap",
      expectedSeq: 6,
      receivedSeq: 8,
      gapSize: 2,
    });
    expect(tracker.getGlobalSeq()).toBe(5);

    // Epoch mismatch
    const mismatch = tracker.applyEventFrame(
      makeEvent({ channel: "events", seq: 6, epochId: "epoch-2" }),
    );
    expect(mismatch.status).toBe("epoch_mismatch");
    if (mismatch.status === "epoch_mismatch") {
      expect(mismatch.error.code).toBe("resync_required");
      expect(mismatch.error.retryable).toBe(true);
    }
    expect(tracker.getEpochId()).toBe("epoch-1");
    expect(tracker.getGlobalSeq()).toBe(5);
  });

  it("clears stale session cursors on resetEpoch", () => {
    const tracker = new CursorTracker({ globalScope: "hub", epochId: "epoch-1", globalSeq: 10 });
    tracker.setSessionCursor("sess-1", 3);
    expect(tracker.getSessionSeq("sess-1")).toBe(3);

    tracker.resetEpoch("epoch-2", 0);
    expect(tracker.snapshot()).toEqual({
      epochId: "epoch-2",
      hubSeq: 0,
      sessionSeqs: {},
    });
  });
});

describe("evaluateCatchupWindow & validateSubCursor", () => {
  it("allows incremental catch-up within 2,000 events for global events and 500 for sessions", () => {
    expect(
      evaluateCatchupWindow({
        kind: "events",
        currentEpochId: "epoch-1",
        latestSeq: 2_500,
        requestedEpochId: "epoch-1",
        afterSeq: 500,
      }),
    ).toEqual({
      mode: "incremental",
      fromSeq: 501,
      toSeq: 2_500,
      count: 2_000,
    });

    const eventsTooFar = evaluateCatchupWindow({
      kind: "events",
      currentEpochId: "epoch-1",
      latestSeq: 2_501,
      requestedEpochId: "epoch-1",
      afterSeq: 500,
    });
    expect(eventsTooFar.mode).toBe("resync_required");
    if (eventsTooFar.mode === "resync_required") {
      expect(eventsTooFar.reason).toBe("lag_exceeded");
      expect(eventsTooFar.error.code).toBe("resync_required");
    }

    expect(
      evaluateCatchupWindow({
        kind: "session",
        currentEpochId: "epoch-1",
        latestSeq: 600,
        requestedEpochId: "epoch-1",
        afterSeq: 100,
      }),
    ).toEqual({
      mode: "incremental",
      fromSeq: 101,
      toSeq: 600,
      count: 500,
    });

    const sessionTooFar = evaluateCatchupWindow({
      kind: "session",
      currentEpochId: "epoch-1",
      latestSeq: 601,
      requestedEpochId: "epoch-1",
      afterSeq: 100,
    });
    expect(sessionTooFar.mode).toBe("resync_required");
    if (sessionTooFar.mode === "resync_required") {
      expect(sessionTooFar.reason).toBe("lag_exceeded");
    }
  });

  it("handles up_to_date, epoch_mismatch, cursor_ahead, history_pruned, and initial_sync", () => {
    expect(
      evaluateCatchupWindow({
        kind: "events",
        currentEpochId: "epoch-1",
        latestSeq: 42,
        requestedEpochId: "epoch-1",
        afterSeq: 42,
      }),
    ).toEqual({ mode: "up_to_date" });

    const epochMismatch = evaluateCatchupWindow({
      kind: "events",
      currentEpochId: "epoch-2",
      latestSeq: 42,
      requestedEpochId: "epoch-1",
      afterSeq: 40,
    });
    expect(epochMismatch.mode === "resync_required" && epochMismatch.reason).toBe("epoch_mismatch");

    const missingEpoch = evaluateCatchupWindow({
      kind: "events",
      currentEpochId: "epoch-1",
      latestSeq: 42,
      afterSeq: 40,
    });
    expect(missingEpoch.mode === "resync_required" && missingEpoch.reason).toBe("epoch_mismatch");

    const initialSync = evaluateCatchupWindow({
      kind: "events",
      currentEpochId: "epoch-1",
      latestSeq: 42,
    });
    expect(initialSync.mode === "resync_required" && initialSync.reason).toBe("initial_sync");

    const ahead = evaluateCatchupWindow({
      kind: "events",
      currentEpochId: "epoch-1",
      latestSeq: 42,
      requestedEpochId: "epoch-1",
      afterSeq: 43,
    });
    expect(ahead.mode === "resync_required" && ahead.reason).toBe("cursor_ahead");

    const pruned = evaluateCatchupWindow({
      kind: "events",
      currentEpochId: "epoch-1",
      latestSeq: 15_000,
      oldestRetainedSeq: 14_500,
      requestedEpochId: "epoch-1",
      afterSeq: 14_000,
    });
    expect(pruned.mode === "resync_required" && pruned.reason).toBe("history_pruned");

    const sub: SubFrame = {
      type: "sub",
      id: "sub-1",
      channel: "session:sess-9",
      epochId: "epoch-1",
      afterSeq: 10,
    };
    expect(validateSubCursor(sub, { currentEpochId: "epoch-1", latestSeq: 25 })).toEqual({
      mode: "incremental",
      fromSeq: 11,
      toSeq: 25,
      count: 15,
    });
  });
});
