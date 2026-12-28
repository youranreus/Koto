export interface HistoryAutoLoadBoundary {
  readonly hasMore: boolean;
  readonly loading: boolean;
  readonly error: string | null;
  /** Oldest loaded sessionSeq (or null when empty). Changes on prepends, not live appends. */
  readonly oldestSeq: number | null;
}

export interface HistoryAutoLoadViewport {
  readonly scrollOffset: number;
  readonly viewportSize: number;
  readonly contentSize: number;
  readonly timestampMs: number;
  /** True during session switch, initial positioning, or programmatic scroll restore. */
  readonly suppressed: boolean;
}

export interface HistoryScrollSample {
  readonly offset: number;
  readonly contentSize: number;
  readonly timestampMs: number;
  /** Smoothed scroll velocity in px/s along the vertical axis (negative = scrolling up). */
  readonly velocityPxPerSec: number;
}

export type HistoryAutoLoadState =
  | {
      readonly phase: "idle";
      readonly lastScroll: HistoryScrollSample | null;
      readonly reachedBurstLimit: boolean;
    }
  | {
      readonly phase: "requesting";
      readonly consecutiveLoads: number;
      readonly boundarySignature: string;
      readonly startedAtMs: number;
      readonly lastScroll: HistoryScrollSample | null;
    }
  | {
      readonly phase: "loading";
      readonly consecutiveLoads: number;
      readonly boundarySignature: string;
      readonly lastScroll: HistoryScrollSample | null;
    }
  | {
      readonly phase: "settling";
      readonly consecutiveLoads: number;
      readonly boundarySignature: string;
      readonly startedAtMs: number;
      readonly lastScroll: HistoryScrollSample | null;
    }
  | {
      readonly phase: "paused-error";
      readonly lastScroll: HistoryScrollSample | null;
    };

export type HistoryAutoLoadEvent =
  | { readonly type: "reset" }
  | {
      readonly type: "scroll";
      readonly viewport: HistoryAutoLoadViewport;
      readonly boundary: HistoryAutoLoadBoundary;
    }
  | {
      readonly type: "intent-up";
      readonly viewport: HistoryAutoLoadViewport;
      readonly boundary: HistoryAutoLoadBoundary;
    }
  | {
      readonly type: "sync";
      readonly viewport: HistoryAutoLoadViewport;
      readonly boundary: HistoryAutoLoadBoundary;
    }
  | {
      readonly type: "layout-settled";
      readonly viewport: HistoryAutoLoadViewport;
      readonly boundary: HistoryAutoLoadBoundary;
    }
  | {
      readonly type: "manual-retry";
      readonly viewport: HistoryAutoLoadViewport;
      readonly boundary: HistoryAutoLoadBoundary;
    };

export type HistoryAutoLoadEffect = { readonly type: "load" };

export interface HistoryAutoLoadTransition {
  readonly state: HistoryAutoLoadState;
  readonly effect: HistoryAutoLoadEffect | null;
}

export const HISTORY_PREFETCH_VIEWPORTS = 1.25;
export const HISTORY_MIN_PREFETCH_PX = 700;
export const HISTORY_MAX_PREFETCH_VIEWPORTS = 3;
export const HISTORY_MAX_PREFETCH_PX = 2_400;
export const HISTORY_MAX_SCROLL_PREFETCH_RATIO = 0.65;
export const HISTORY_VELOCITY_LOOKAHEAD_SECONDS = 0.6;
export const HISTORY_MAX_CONSECUTIVE_AUTO_LOADS = 4;
export const HISTORY_LOAD_START_TIMEOUT_MS = 1_500;
export const HISTORY_SETTLE_TIMEOUT_MS = 500;

const MAX_TRACKED_VELOCITY_PX_PER_SEC = 8_000;
const VELOCITY_RESET_GAP_MS = 400;
const MIN_VELOCITY_SAMPLE_DT_MS = 8;
const SCROLL_DELTA_EPSILON_PX = 1;
const MIN_SHORT_LIST_PREFETCH_PX = 240;
const CONTINUATION_TOP_VIEWPORTS = 0.75;
const CONTINUATION_MIN_TOP_PX = 500;

export const INITIAL_HISTORY_AUTO_LOAD_STATE: HistoryAutoLoadState = {
  phase: "idle",
  lastScroll: null,
  reachedBurstLimit: false,
};

function boundarySignature(boundary: HistoryAutoLoadBoundary): string {
  return `${boundary.hasMore ? 1 : 0}:${boundary.oldestSeq ?? "none"}`;
}

function makeStillSample(viewport: HistoryAutoLoadViewport): HistoryScrollSample {
  return {
    offset: viewport.scrollOffset,
    contentSize: viewport.contentSize,
    timestampMs: viewport.timestampMs,
    velocityPxPerSec: 0,
  };
}

function advanceScrollSample(
  previous: HistoryScrollSample | null,
  viewport: HistoryAutoLoadViewport,
): { readonly sample: HistoryScrollSample; readonly direction: "up" | "down" | null } {
  if (!previous) {
    return { sample: makeStillSample(viewport), direction: null };
  }
  const dtMs = viewport.timestampMs - previous.timestampMs;
  if (dtMs > VELOCITY_RESET_GAP_MS || dtMs < 0) {
    return { sample: makeStillSample(viewport), direction: null };
  }
  const delta = viewport.scrollOffset - previous.offset;
  if (Math.abs(delta) <= SCROLL_DELTA_EPSILON_PX) {
    return {
      sample: {
        offset: viewport.scrollOffset,
        contentSize: viewport.contentSize,
        timestampMs: viewport.timestampMs,
        velocityPxPerSec: previous.velocityPxPerSec * 0.5,
      },
      direction: null,
    };
  }
  const direction: "up" | "down" = delta < 0 ? "up" : "down";
  const effectiveDtMs = Math.max(dtMs, MIN_VELOCITY_SAMPLE_DT_MS);
  const rawVelocity = Math.max(
    -MAX_TRACKED_VELOCITY_PX_PER_SEC,
    Math.min(MAX_TRACKED_VELOCITY_PX_PER_SEC, (delta / effectiveDtMs) * 1000),
  );
  const velocityPxPerSec =
    previous.velocityPxPerSec === 0
      ? rawVelocity
      : previous.velocityPxPerSec * 0.35 + rawVelocity * 0.65;
  return {
    sample: {
      offset: viewport.scrollOffset,
      contentSize: viewport.contentSize,
      timestampMs: viewport.timestampMs,
      velocityPxPerSec,
    },
    direction,
  };
}

export function resolveHistoryPrefetchDistance(
  viewportSize: number,
  upwardSpeedPxPerSec: number,
  maxScrollOffset?: number,
): number {
  const safeViewport = Math.max(0, viewportSize);
  const base = Math.max(HISTORY_MIN_PREFETCH_PX, safeViewport * HISTORY_PREFETCH_VIEWPORTS);
  const lookahead = Math.max(0, upwardSpeedPxPerSec) * HISTORY_VELOCITY_LOOKAHEAD_SECONDS;
  const maxByViewport =
    safeViewport > 0
      ? Math.min(HISTORY_MAX_PREFETCH_PX, safeViewport * HISTORY_MAX_PREFETCH_VIEWPORTS)
      : HISTORY_MAX_PREFETCH_PX;
  const uncapped = Math.min(Math.max(base, maxByViewport), base + lookahead);
  if (maxScrollOffset === undefined || maxScrollOffset <= 0) return uncapped;
  return Math.min(
    uncapped,
    Math.max(MIN_SHORT_LIST_PREFETCH_PX, maxScrollOffset * HISTORY_MAX_SCROLL_PREFETCH_RATIO),
  );
}

function startRequesting(
  consecutiveLoads: number,
  boundary: HistoryAutoLoadBoundary,
  viewport: HistoryAutoLoadViewport,
  lastScroll: HistoryScrollSample | null,
): HistoryAutoLoadTransition {
  return {
    state: {
      phase: "requesting",
      consecutiveLoads,
      boundarySignature: boundarySignature(boundary),
      startedAtMs: viewport.timestampMs,
      lastScroll,
    },
    effect: { type: "load" },
  };
}

export function transitionHistoryAutoLoad(
  state: HistoryAutoLoadState,
  event: HistoryAutoLoadEvent,
): HistoryAutoLoadTransition {
  if (event.type === "reset") {
    return { state: INITIAL_HISTORY_AUTO_LOAD_STATE, effect: null };
  }

  const { viewport, boundary } = event;
  const signature = boundarySignature(boundary);

  if (event.type === "manual-retry") {
    if (!boundary.hasMore || boundary.loading) {
      return {
        state: { phase: "idle", lastScroll: makeStillSample(viewport), reachedBurstLimit: false },
        effect: null,
      };
    }
    return startRequesting(1, boundary, viewport, makeStillSample(viewport));
  }

  if (state.phase === "paused-error") {
    if (!boundary.error) {
      return {
        state: {
          phase: "idle",
          lastScroll: viewport.suppressed ? null : makeStillSample(viewport),
          reachedBurstLimit: false,
        },
        effect: null,
      };
    }
    const lastScroll =
      event.type === "scroll" && !viewport.suppressed
        ? advanceScrollSample(state.lastScroll, viewport).sample
        : state.lastScroll;
    return { state: { phase: "paused-error", lastScroll }, effect: null };
  }

  if (state.phase === "requesting") {
    if (boundary.error) {
      return {
        state: { phase: "paused-error", lastScroll: state.lastScroll },
        effect: null,
      };
    }
    if (boundary.loading) {
      return {
        state: {
          phase: "loading",
          consecutiveLoads: state.consecutiveLoads,
          boundarySignature: state.boundarySignature,
          lastScroll: state.lastScroll,
        },
        effect: null,
      };
    }
    if (signature !== state.boundarySignature) {
      return {
        state: {
          phase: "settling",
          consecutiveLoads: state.consecutiveLoads,
          boundarySignature: signature,
          startedAtMs: viewport.timestampMs,
          lastScroll: viewport.suppressed ? null : makeStillSample(viewport),
        },
        effect: null,
      };
    }
    if (viewport.timestampMs - state.startedAtMs >= HISTORY_LOAD_START_TIMEOUT_MS) {
      return {
        state: {
          phase: "idle",
          lastScroll: viewport.suppressed ? null : makeStillSample(viewport),
          reachedBurstLimit: false,
        },
        effect: null,
      };
    }
    return { state, effect: null };
  }

  if (state.phase === "loading") {
    if (boundary.error) {
      return {
        state: { phase: "paused-error", lastScroll: state.lastScroll },
        effect: null,
      };
    }
    if (!boundary.loading) {
      if (signature !== state.boundarySignature) {
        return {
          state: {
            phase: "settling",
            consecutiveLoads: state.consecutiveLoads,
            boundarySignature: signature,
            startedAtMs: viewport.timestampMs,
            lastScroll: viewport.suppressed ? null : makeStillSample(viewport),
          },
          effect: null,
        };
      }
      return {
        state: {
          phase: "idle",
          lastScroll: viewport.suppressed ? null : makeStillSample(viewport),
          reachedBurstLimit: false,
        },
        effect: null,
      };
    }
    return { state, effect: null };
  }

  if (state.phase === "settling") {
    if (boundary.error) {
      return {
        state: { phase: "paused-error", lastScroll: state.lastScroll },
        effect: null,
      };
    }
    const timedOut = viewport.timestampMs - state.startedAtMs >= HISTORY_SETTLE_TIMEOUT_MS;
    if (event.type !== "layout-settled" && !timedOut) {
      if (event.type === "scroll" && !viewport.suppressed) {
        const { sample } = advanceScrollSample(state.lastScroll, viewport);
        return { state: { ...state, lastScroll: sample }, effect: null };
      }
      return { state, effect: null };
    }

    const settledScroll = viewport.suppressed ? null : makeStillSample(viewport);
    const continuationTopDistance = Math.max(
      CONTINUATION_MIN_TOP_PX,
      viewport.viewportSize * CONTINUATION_TOP_VIEWPORTS,
    );
    if (
      !viewport.suppressed &&
      boundary.hasMore &&
      !boundary.loading &&
      !boundary.error &&
      viewport.scrollOffset <= continuationTopDistance
    ) {
      if (state.consecutiveLoads < HISTORY_MAX_CONSECUTIVE_AUTO_LOADS) {
        return startRequesting(state.consecutiveLoads + 1, boundary, viewport, settledScroll);
      }
      return {
        state: { phase: "idle", lastScroll: settledScroll, reachedBurstLimit: true },
        effect: null,
      };
    }
    return {
      state: { phase: "idle", lastScroll: settledScroll, reachedBurstLimit: false },
      effect: null,
    };
  }

  // phase === "idle"
  if (viewport.suppressed) {
    return {
      state: { phase: "idle", lastScroll: null, reachedBurstLimit: false },
      effect: null,
    };
  }
  if (boundary.error) {
    return {
      state: { phase: "paused-error", lastScroll: state.lastScroll },
      effect: null,
    };
  }
  if (!boundary.hasMore || boundary.loading) {
    const sample =
      event.type === "scroll"
        ? advanceScrollSample(state.lastScroll, viewport).sample
        : makeStillSample(viewport);
    return {
      state: { phase: "idle", lastScroll: sample, reachedBurstLimit: false },
      effect: null,
    };
  }
  if (event.type === "layout-settled") {
    return {
      state: {
        phase: "idle",
        lastScroll: makeStillSample(viewport),
        reachedBurstLimit: state.reachedBurstLimit,
      },
      effect: null,
    };
  }
  if (event.type === "sync") {
    if (state.lastScroll === null) {
      return {
        state: {
          phase: "idle",
          lastScroll: makeStillSample(viewport),
          reachedBurstLimit: state.reachedBurstLimit,
        },
        effect: null,
      };
    }
    if (state.lastScroll.contentSize !== viewport.contentSize) {
      return {
        state: {
          phase: "idle",
          lastScroll: null,
          reachedBurstLimit: state.reachedBurstLimit,
        },
        effect: null,
      };
    }
    return { state, effect: null };
  }
  if (event.type === "intent-up") {
    const sample = makeStillSample(viewport);
    const maxScroll = Math.max(0, viewport.contentSize - viewport.viewportSize);
    const distance = resolveHistoryPrefetchDistance(viewport.viewportSize, 0, maxScroll);
    if (viewport.scrollOffset <= distance) {
      return startRequesting(1, boundary, viewport, sample);
    }
    return {
      state: { phase: "idle", lastScroll: sample, reachedBurstLimit: false },
      effect: null,
    };
  }

  // event.type === "scroll"
  const { sample, direction } = advanceScrollSample(state.lastScroll, viewport);
  if (direction !== "up") {
    return {
      state: {
        phase: "idle",
        lastScroll: sample,
        reachedBurstLimit: direction === "down" ? false : state.reachedBurstLimit,
      },
      effect: null,
    };
  }
  const upwardSpeed = Math.max(0, -sample.velocityPxPerSec);
  const maxScroll = Math.max(0, viewport.contentSize - viewport.viewportSize);
  const distance = resolveHistoryPrefetchDistance(viewport.viewportSize, upwardSpeed, maxScroll);
  if (viewport.scrollOffset <= distance) {
    return startRequesting(1, boundary, viewport, sample);
  }
  return {
    state: { phase: "idle", lastScroll: sample, reachedBurstLimit: false },
    effect: null,
  };
}
