import { describe, expect, it } from "vitest";
import {
  HISTORY_MAX_CONSECUTIVE_AUTO_LOADS,
  INITIAL_HISTORY_AUTO_LOAD_STATE,
  resolveHistoryPrefetchDistance,
  transitionHistoryAutoLoad,
} from "./history-auto-load.ts";

describe("historyAutoLoad state machine", () => {
  it("expands prefetch distance with upward scroll velocity within bounds", () => {
    const slow = resolveHistoryPrefetchDistance(800, 0, 10_000);
    const fast = resolveHistoryPrefetchDistance(800, 3_000, 10_000);
    expect(slow).toBe(1000); // 1.25 * 800
    expect(fast).toBeGreaterThan(slow);
    expect(fast).toBeLessThanOrEqual(2400);
  });

  it("triggers on upward scroll near top, never on downward scroll or while suppressed", () => {
    const boundary = { hasMore: true, loading: false, error: null, oldestSeq: 201 };
    let state = INITIAL_HISTORY_AUTO_LOAD_STATE;

    // Suppressed viewport never triggers.
    let res = transitionHistoryAutoLoad(state, {
      type: "scroll",
      viewport: {
        scrollOffset: 100,
        viewportSize: 800,
        contentSize: 5000,
        timestampMs: 100,
        suppressed: true,
      },
      boundary,
    });
    expect(res.effect).toBeNull();
    state = res.state;

    // Seed initial sample.
    res = transitionHistoryAutoLoad(state, {
      type: "scroll",
      viewport: {
        scrollOffset: 1200,
        viewportSize: 800,
        contentSize: 5000,
        timestampMs: 200,
        suppressed: false,
      },
      boundary,
    });
    expect(res.effect).toBeNull();
    state = res.state;

    // Downward scroll does not trigger.
    res = transitionHistoryAutoLoad(state, {
      type: "scroll",
      viewport: {
        scrollOffset: 1300,
        viewportSize: 800,
        contentSize: 5000,
        timestampMs: 250,
        suppressed: false,
      },
      boundary,
    });
    expect(res.effect).toBeNull();
    state = res.state;

    // Upward scroll into prefetch zone triggers load.
    res = transitionHistoryAutoLoad(state, {
      type: "scroll",
      viewport: {
        scrollOffset: 900,
        viewportSize: 800,
        contentSize: 5000,
        timestampMs: 300,
        suppressed: false,
      },
      boundary,
    });
    expect(res.effect).toEqual({ type: "load" });
    expect(res.state.phase).toBe("requesting");
  });

  it("chains up to HISTORY_MAX_CONSECUTIVE_AUTO_LOADS and marks burst limit", () => {
    let state = INITIAL_HISTORY_AUTO_LOAD_STATE;
    let oldestSeq = 1000;
    const viewport = (t: number) => ({
      scrollOffset: 100,
      viewportSize: 800,
      contentSize: 5000,
      timestampMs: t,
      suppressed: false,
    });

    // Trigger first load via intent-up.
    let res = transitionHistoryAutoLoad(state, {
      type: "intent-up",
      viewport: viewport(100),
      boundary: { hasMore: true, loading: false, error: null, oldestSeq },
    });
    expect(res.effect).toEqual({ type: "load" });
    state = res.state;

    for (let page = 1; page <= HISTORY_MAX_CONSECUTIVE_AUTO_LOADS; page += 1) {
      // Loading starts.
      res = transitionHistoryAutoLoad(state, {
        type: "sync",
        viewport: viewport(100 + page * 100),
        boundary: { hasMore: true, loading: true, error: null, oldestSeq },
      });
      expect(res.state.phase).toBe("loading");
      state = res.state;

      // Page arrives with smaller oldestSeq.
      oldestSeq -= 200;
      res = transitionHistoryAutoLoad(state, {
        type: "sync",
        viewport: viewport(150 + page * 100),
        boundary: { hasMore: true, loading: false, error: null, oldestSeq },
      });
      expect(res.state.phase).toBe("settling");
      state = res.state;

      // Layout settles while still near top.
      res = transitionHistoryAutoLoad(state, {
        type: "layout-settled",
        viewport: viewport(180 + page * 100),
        boundary: { hasMore: true, loading: false, error: null, oldestSeq },
      });
      state = res.state;
      if (page < HISTORY_MAX_CONSECUTIVE_AUTO_LOADS) {
        expect(res.effect).toEqual({ type: "load" });
        expect(state.phase).toBe("requesting");
      } else {
        expect(res.effect).toBeNull();
        expect(state.phase).toBe("idle");
        if (state.phase === "idle") {
          expect(state.reachedBurstLimit).toBe(true);
        }
      }
    }
  });

  it("pauses on error until manual-retry", () => {
    const viewport = {
      scrollOffset: 50,
      viewportSize: 800,
      contentSize: 5000,
      timestampMs: 100,
      suppressed: false,
    };
    let res = transitionHistoryAutoLoad(INITIAL_HISTORY_AUTO_LOAD_STATE, {
      type: "intent-up",
      viewport,
      boundary: { hasMore: true, loading: false, error: null, oldestSeq: 200 },
    });
    expect(res.effect).toEqual({ type: "load" });

    res = transitionHistoryAutoLoad(res.state, {
      type: "sync",
      viewport: { ...viewport, timestampMs: 200 },
      boundary: { hasMore: true, loading: false, error: "加载更早记录失败", oldestSeq: 200 },
    });
    expect(res.state.phase).toBe("paused-error");

    // Further upward intent does not loop while paused-error.
    res = transitionHistoryAutoLoad(res.state, {
      type: "intent-up",
      viewport: { ...viewport, timestampMs: 300 },
      boundary: { hasMore: true, loading: false, error: "加载更早记录失败", oldestSeq: 200 },
    });
    expect(res.effect).toBeNull();
    expect(res.state.phase).toBe("paused-error");

    // Manual retry resumes loading.
    res = transitionHistoryAutoLoad(res.state, {
      type: "manual-retry",
      viewport: { ...viewport, timestampMs: 400 },
      boundary: { hasMore: true, loading: false, error: "加载更早记录失败", oldestSeq: 200 },
    });
    expect(res.effect).toEqual({ type: "load" });
    expect(res.state.phase).toBe("requesting");
  });
});
