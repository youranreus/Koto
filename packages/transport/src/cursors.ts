import type { EventFrame, KotoError, SubFrame } from "@koto/protocol";
import { parseLogicalChannel } from "./channels.ts";
import { createKotoError, KotoTransportError } from "./errors.ts";

export const GLOBAL_EVENTS_MAX_CATCHUP_LAG = 2_000;
export const SESSION_EVENTS_MAX_CATCHUP_LAG = 500;
export const GLOBAL_EVENT_RETENTION_MAX_COUNT = 10_000;
export const GLOBAL_EVENT_RETENTION_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
export const MACHINE_BACKFILL_MAX_BATCH_EVENTS = 100;
export const MACHINE_BACKFILL_MAX_BATCH_BYTES = 1024 * 1024;

export type GlobalCursorScope = "machine" | "hub";

export interface LayeredCursorSnapshot {
  readonly epochId: string | null;
  readonly machineSeq?: number;
  readonly hubSeq?: number;
  readonly sessionSeqs: Readonly<Record<string, number>>;
}

export type CursorAdvanceResult =
  | { readonly status: "accepted"; readonly seq: number; readonly epochId: string }
  | { readonly status: "duplicate"; readonly seq: number; readonly currentSeq: number }
  | {
      readonly status: "gap";
      readonly expectedSeq: number;
      readonly receivedSeq: number;
      readonly gapSize: number;
    }
  | {
      readonly status: "epoch_mismatch";
      readonly expectedEpochId: string;
      readonly receivedEpochId: string;
      readonly error: KotoError;
    };

export type ResyncReason =
  | "initial_sync"
  | "epoch_mismatch"
  | "lag_exceeded"
  | "cursor_ahead"
  | "history_pruned";

export type CatchupEvaluation =
  | { readonly mode: "up_to_date" }
  | {
      readonly mode: "incremental";
      readonly fromSeq: number;
      readonly toSeq: number;
      readonly count: number;
    }
  | {
      readonly mode: "resync_required";
      readonly reason: ResyncReason;
      readonly error: KotoError;
    };

export interface CatchupWindowInput {
  readonly kind: "events" | "session";
  readonly currentEpochId: string;
  readonly latestSeq: number;
  readonly oldestRetainedSeq?: number;
  readonly requestedEpochId?: string;
  readonly afterSeq?: number;
  readonly maxLag?: number;
}

function assertNonNegativeInt(name: string, value: number): void {
  if (!Number.isInteger(value) || value < 0) {
    throw new KotoTransportError(
      createKotoError(
        "protocol_error",
        `${name} must be a non-negative integer, got ${value}`,
        false,
      ),
    );
  }
}

function assertEpochId(epochId: string): void {
  if (epochId.length === 0) {
    throw new KotoTransportError(
      createKotoError("protocol_error", "epochId must be a non-empty string", false),
    );
  }
}

export function evaluateCatchupWindow(input: CatchupWindowInput): CatchupEvaluation {
  assertEpochId(input.currentEpochId);
  assertNonNegativeInt("latestSeq", input.latestSeq);
  if (input.oldestRetainedSeq !== undefined) {
    assertNonNegativeInt("oldestRetainedSeq", input.oldestRetainedSeq);
  }
  if (input.afterSeq !== undefined) {
    assertNonNegativeInt("afterSeq", input.afterSeq);
  }

  const maxLag =
    input.maxLag ??
    (input.kind === "events" ? GLOBAL_EVENTS_MAX_CATCHUP_LAG : SESSION_EVENTS_MAX_CATCHUP_LAG);
  assertNonNegativeInt("maxLag", maxLag);

  if (input.requestedEpochId !== undefined && input.requestedEpochId !== input.currentEpochId) {
    return {
      mode: "resync_required",
      reason: "epoch_mismatch",
      error: createKotoError(
        "resync_required",
        `Epoch mismatch: requested ${input.requestedEpochId}, current ${input.currentEpochId}`,
        true,
        {
          reason: "epoch_mismatch",
          requestedEpochId: input.requestedEpochId,
          currentEpochId: input.currentEpochId,
        },
      ),
    };
  }

  if (input.afterSeq === undefined) {
    return {
      mode: "resync_required",
      reason: "initial_sync",
      error: createKotoError("resync_required", "Initial snapshot resync required", true, {
        reason: "initial_sync",
        currentEpochId: input.currentEpochId,
        latestSeq: input.latestSeq,
      }),
    };
  }

  if (input.requestedEpochId === undefined) {
    return {
      mode: "resync_required",
      reason: "epoch_mismatch",
      error: createKotoError(
        "resync_required",
        `epochId is required for incremental catch-up (current ${input.currentEpochId})`,
        true,
        {
          reason: "epoch_mismatch",
          currentEpochId: input.currentEpochId,
        },
      ),
    };
  }

  if (input.afterSeq > input.latestSeq) {
    return {
      mode: "resync_required",
      reason: "cursor_ahead",
      error: createKotoError(
        "resync_required",
        `Client cursor ${input.afterSeq} is ahead of latestSeq ${input.latestSeq}`,
        true,
        {
          reason: "cursor_ahead",
          afterSeq: input.afterSeq,
          latestSeq: input.latestSeq,
        },
      ),
    };
  }

  if (input.afterSeq === input.latestSeq) {
    return { mode: "up_to_date" };
  }

  const fromSeq = input.afterSeq + 1;
  if (input.oldestRetainedSeq !== undefined && fromSeq < input.oldestRetainedSeq) {
    return {
      mode: "resync_required",
      reason: "history_pruned",
      error: createKotoError(
        "resync_required",
        `Requested sequence ${fromSeq} was pruned (oldest retained is ${input.oldestRetainedSeq})`,
        true,
        {
          reason: "history_pruned",
          afterSeq: input.afterSeq,
          oldestRetainedSeq: input.oldestRetainedSeq,
        },
      ),
    };
  }

  const lag = input.latestSeq - input.afterSeq;
  if (lag > maxLag) {
    return {
      mode: "resync_required",
      reason: "lag_exceeded",
      error: createKotoError(
        "resync_required",
        `Catch-up lag ${lag} exceeds max window ${maxLag} for ${input.kind}`,
        true,
        {
          reason: "lag_exceeded",
          kind: input.kind,
          lag,
          maxLag,
        },
      ),
    };
  }

  return {
    mode: "incremental",
    fromSeq,
    toSeq: input.latestSeq,
    count: lag,
  };
}

export function validateSubCursor(
  sub: SubFrame,
  authority: {
    readonly currentEpochId: string;
    readonly latestSeq: number;
    readonly oldestRetainedSeq?: number;
    readonly maxLag?: number;
  },
): CatchupEvaluation {
  const parsed = parseLogicalChannel(sub.channel);
  if (parsed.kind !== "events" && parsed.kind !== "session") {
    throw new KotoTransportError(
      createKotoError(
        "protocol_error",
        `Cursor validation applies only to events or session:<id> channels, got "${sub.channel}"`,
        false,
        { channel: sub.channel },
      ),
    );
  }

  const input: CatchupWindowInput = {
    kind: parsed.kind,
    currentEpochId: authority.currentEpochId,
    latestSeq: authority.latestSeq,
    ...(authority.oldestRetainedSeq !== undefined
      ? { oldestRetainedSeq: authority.oldestRetainedSeq }
      : {}),
    ...(authority.maxLag !== undefined ? { maxLag: authority.maxLag } : {}),
    ...(sub.epochId !== undefined ? { requestedEpochId: sub.epochId } : {}),
    ...(sub.afterSeq !== undefined ? { afterSeq: sub.afterSeq } : {}),
  };

  return evaluateCatchupWindow(input);
}

export interface CursorTrackerOptions {
  readonly globalScope: GlobalCursorScope;
  readonly epochId?: string;
  readonly globalSeq?: number;
  readonly sessionSeqs?: Readonly<Record<string, number>>;
}

export class CursorTracker {
  readonly globalScope: GlobalCursorScope;
  private epochId: string | null;
  private globalSeq: number | undefined;
  private readonly sessionSeqs = new Map<string, number>();

  constructor(options: CursorTrackerOptions) {
    this.globalScope = options.globalScope;
    if (options.epochId !== undefined) {
      assertEpochId(options.epochId);
      this.epochId = options.epochId;
    } else {
      this.epochId = null;
    }

    if (options.globalSeq !== undefined) {
      assertNonNegativeInt("globalSeq", options.globalSeq);
      this.globalSeq = options.globalSeq;
    }

    if (options.sessionSeqs !== undefined) {
      for (const [sessionId, seq] of Object.entries(options.sessionSeqs)) {
        assertNonNegativeInt(`sessionSeq(${sessionId})`, seq);
        this.sessionSeqs.set(sessionId, seq);
      }
    }
  }

  getEpochId(): string | null {
    return this.epochId;
  }

  getGlobalSeq(): number | undefined {
    return this.globalSeq;
  }

  getSessionSeq(sessionId: string): number | undefined {
    return this.sessionSeqs.get(sessionId);
  }

  setGlobalSeq(seq: number): void {
    assertNonNegativeInt("globalSeq", seq);
    this.globalSeq = seq;
  }

  setSessionCursor(sessionId: string, seq: number): void {
    if (sessionId.length === 0) {
      throw new KotoTransportError(
        createKotoError("protocol_error", "sessionId must be non-empty", false),
      );
    }
    assertNonNegativeInt(`sessionSeq(${sessionId})`, seq);
    this.sessionSeqs.set(sessionId, seq);
  }

  resetEpoch(newEpochId: string, initialGlobalSeq?: number): void {
    assertEpochId(newEpochId);
    if (initialGlobalSeq !== undefined) {
      assertNonNegativeInt("initialGlobalSeq", initialGlobalSeq);
    }
    this.epochId = newEpochId;
    this.globalSeq = initialGlobalSeq;
    this.sessionSeqs.clear();
  }

  applyEventFrame(frame: EventFrame): CursorAdvanceResult {
    assertEpochId(frame.epochId);
    assertNonNegativeInt("seq", frame.seq);

    if (this.epochId !== null && frame.epochId !== this.epochId) {
      return {
        status: "epoch_mismatch",
        expectedEpochId: this.epochId,
        receivedEpochId: frame.epochId,
        error: createKotoError(
          "resync_required",
          `Event epochId "${frame.epochId}" does not match tracked epochId "${this.epochId}"`,
          true,
          {
            expectedEpochId: this.epochId,
            receivedEpochId: frame.epochId,
            channel: frame.channel,
          },
        ),
      };
    }

    const parsed = parseLogicalChannel(frame.channel);
    if (parsed.kind === "events") {
      return this.advance(frame.epochId, frame.seq, this.globalSeq, (next) => {
        this.globalSeq = next;
      });
    }

    if (parsed.kind === "session") {
      return this.advance(
        frame.epochId,
        frame.seq,
        this.sessionSeqs.get(parsed.sessionId),
        (next) => {
          this.sessionSeqs.set(parsed.sessionId, next);
        },
      );
    }

    throw new KotoTransportError(
      createKotoError(
        "protocol_error",
        `Authoritative event frame must target events or session:<id>, got "${frame.channel}"`,
        false,
        { channel: frame.channel },
      ),
    );
  }

  snapshot(): LayeredCursorSnapshot {
    const sessionSeqs: Record<string, number> = {};
    for (const [sessionId, seq] of this.sessionSeqs) {
      sessionSeqs[sessionId] = seq;
    }

    if (this.globalScope === "machine") {
      return {
        epochId: this.epochId,
        ...(this.globalSeq !== undefined ? { machineSeq: this.globalSeq } : {}),
        sessionSeqs,
      };
    }

    return {
      epochId: this.epochId,
      ...(this.globalSeq !== undefined ? { hubSeq: this.globalSeq } : {}),
      sessionSeqs,
    };
  }

  private advance(
    epochId: string,
    seq: number,
    currentSeq: number | undefined,
    commit: (nextSeq: number) => void,
  ): CursorAdvanceResult {
    if (currentSeq !== undefined) {
      if (seq <= currentSeq) {
        return { status: "duplicate", seq, currentSeq };
      }
      if (seq > currentSeq + 1) {
        return {
          status: "gap",
          expectedSeq: currentSeq + 1,
          receivedSeq: seq,
          gapSize: seq - (currentSeq + 1),
        };
      }
    }

    this.epochId = epochId;
    commit(seq);
    return { status: "accepted", seq, epochId };
  }
}
