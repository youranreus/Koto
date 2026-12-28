import type { EventFrame } from "@koto/protocol";

export interface SessionHistoryPagePolicy {
  readonly maxUserTurns: number;
  readonly maxEvents: number;
  readonly minUnmatchedTurnEvents?: number;
  readonly maxBytes: number;
}

export const SNAPSHOT_HISTORY_PAGE_POLICY: SessionHistoryPagePolicy = {
  maxUserTurns: 10,
  maxEvents: 500,
  minUnmatchedTurnEvents: 200,
  maxBytes: 1 * 1024 * 1024,
};

export const OLDER_HISTORY_PAGE_POLICY: SessionHistoryPagePolicy = {
  maxUserTurns: 40,
  maxEvents: 500,
  maxBytes: 2 * 1024 * 1024,
};

export interface BoundedSessionEventsPage {
  readonly events: EventFrame[];
  readonly hasMore: boolean;
  readonly oldestSeq: number | undefined;
}

/**
 * Selects a bounded contiguous slice of session events from rows ordered newest-first (`seq DESC`).
 * Callers should fetch `policy.maxEvents + 1` rows so `hasMore` is exact without a second query.
 */
export function selectBoundedSessionEventsPage(
  descEvents: readonly EventFrame[],
  policy: SessionHistoryPagePolicy,
): BoundedSessionEventsPage {
  const selectedDesc: EventFrame[] = [];
  let totalBytes = 0;
  let userTurns = 0;

  for (const frame of descEvents) {
    if (selectedDesc.length >= policy.maxEvents) break;
    if (
      policy.minUnmatchedTurnEvents !== undefined &&
      userTurns === 0 &&
      selectedDesc.length >= policy.minUnmatchedTurnEvents
    ) {
      break;
    }
    const eventBytes = Buffer.byteLength(JSON.stringify(frame), "utf8");
    if (selectedDesc.length > 0 && totalBytes + eventBytes > policy.maxBytes) {
      break;
    }
    selectedDesc.push(frame);
    totalBytes += eventBytes;
    if (frame.event === "session.user_message" && frame.payload.steered !== true) {
      userTurns += 1;
      if (userTurns >= policy.maxUserTurns) break;
    }
  }

  const events = selectedDesc.reverse();
  const hasMore = selectedDesc.length < descEvents.length;
  return {
    events,
    hasMore,
    oldestSeq: events[0]?.seq,
  };
}
