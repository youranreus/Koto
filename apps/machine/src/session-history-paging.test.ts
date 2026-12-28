import type { EventFrame } from "@koto/protocol";
import { describe, expect, it } from "vitest";
import {
  OLDER_HISTORY_PAGE_POLICY,
  SNAPSHOT_HISTORY_PAGE_POLICY,
  selectBoundedSessionEventsPage,
} from "./session-history-paging.ts";

function makeEvent(
  seq: number,
  event: EventFrame["event"] = "session.tool_call",
  payload: Record<string, unknown> = {},
): EventFrame {
  return {
    type: "event",
    channel: "session:s1",
    event,
    seq,
    epochId: "epoch-1",
    timestamp: "2026-12-28T00:00:00.000Z",
    payload: { sessionId: "s1", ...payload },
  };
}

describe("selectBoundedSessionEventsPage", () => {
  it("stops cold snapshot at 10 complete user turns even when under 500 events", () => {
    // 15 turns, each with 1 user_message + 3 tool_calls = 60 events total.
    const asc: EventFrame[] = [];
    let seq = 1;
    for (let turn = 1; turn <= 15; turn += 1) {
      asc.push(makeEvent(seq++, "session.user_message", { turnId: `t${turn}`, text: `q${turn}` }));
      for (let j = 0; j < 3; j += 1) {
        asc.push(makeEvent(seq++, "session.tool_call", { turnId: `t${turn}` }));
      }
    }
    const desc = [...asc].reverse();
    const page = selectBoundedSessionEventsPage(desc, SNAPSHOT_HISTORY_PAGE_POLICY);
    expect(page.events).toHaveLength(40); // turns 6..15
    expect(page.events[0]?.event).toBe("session.user_message");
    expect(page.events[0]?.payload.text).toBe("q6");
    expect(page.oldestSeq).toBe(21);
    expect(page.hasMore).toBe(true);
  });

  it("caps cold snapshot at 200 events inside a single gigantic turn without a user message", () => {
    const asc: EventFrame[] = [
      makeEvent(1, "session.user_message", { turnId: "t1", text: "huge" }),
      ...Array.from({ length: 350 }, (_, i) =>
        makeEvent(i + 2, "session.tool_call", { turnId: "t1" }),
      ),
    ];
    const desc = [...asc].reverse();
    const snap = selectBoundedSessionEventsPage(desc, SNAPSHOT_HISTORY_PAGE_POLICY);
    expect(snap.events).toHaveLength(200);
    expect(snap.oldestSeq).toBe(152);
    expect(snap.hasMore).toBe(true);

    // Older page has no minUnmatchedTurnEvents cap and returns the remaining 151 events at once.
    const olderDesc = asc.slice(0, 151).reverse();
    const older = selectBoundedSessionEventsPage(olderDesc, OLDER_HISTORY_PAGE_POLICY);
    expect(older.events).toHaveLength(151);
    expect(older.oldestSeq).toBe(1);
    expect(older.hasMore).toBe(false);
  });

  it("enforces byte budget while always returning at least one event", () => {
    const bigText = "x".repeat(700_000);
    const asc = [
      makeEvent(1, "session.assistant_message", { text: bigText }),
      makeEvent(2, "session.assistant_message", { text: bigText }),
      makeEvent(3, "session.assistant_message", { text: bigText }),
    ];
    const desc = [...asc].reverse();
    const snap = selectBoundedSessionEventsPage(desc, SNAPSHOT_HISTORY_PAGE_POLICY);
    expect(snap.events.map((e) => e.seq)).toEqual([3]);
    expect(snap.hasMore).toBe(true);

    const huge = makeEvent(1, "session.assistant_message", { text: "y".repeat(2_500_000) });
    const single = selectBoundedSessionEventsPage([huge], OLDER_HISTORY_PAGE_POLICY);
    expect(single.events).toHaveLength(1);
    expect(single.hasMore).toBe(false);
  });
});
