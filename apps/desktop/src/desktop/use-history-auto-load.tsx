import {
  type HistoryAutoLoadBoundary,
  type HistoryAutoLoadEvent,
  type HistoryAutoLoadState,
  INITIAL_HISTORY_AUTO_LOAD_STATE,
  transitionHistoryAutoLoad,
} from "@koto/client-core/history-auto-load";
import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

export interface HistoryPagingControls {
  readonly hasMore: boolean;
  readonly loading: boolean;
  readonly error?: string | undefined;
  readonly incomplete?: boolean | undefined;
  readonly oldestSeq?: number | undefined;
  readonly onLoadOlder: () => void;
}

interface UseHistoryAutoLoadOptions {
  readonly sessionKey: string;
  readonly scrollRef: RefObject<HTMLDivElement | null>;
  readonly controls: HistoryPagingControls | undefined;
  readonly suppressed?: boolean | undefined;
  readonly isPinnedToBottom?: (() => boolean) | undefined;
  readonly onAnchorAdjusted?: ((nextScrollTop: number) => void) | undefined;
}

export function useHistoryAutoLoad({
  sessionKey,
  scrollRef,
  controls,
  suppressed = false,
  isPinnedToBottom,
  onAnchorAdjusted,
}: UseHistoryAutoLoadOptions) {
  const stateRef = useRef<HistoryAutoLoadState>(INITIAL_HISTORY_AUTO_LOAD_STATE);
  const settleFrameRef = useRef<number | null>(null);
  const controlsRef = useRef(controls);
  controlsRef.current = controls;
  const suppressedRef = useRef(suppressed);
  suppressedRef.current = suppressed;
  const isPinnedRef = useRef(isPinnedToBottom);
  isPinnedRef.current = isPinnedToBottom;
  const onAnchorAdjustedRef = useRef(onAnchorAdjusted);
  onAnchorAdjustedRef.current = onAnchorAdjusted;

  const [reachedBurstLimit, setReachedBurstLimit] = useState(false);
  const [delayedLoading, setDelayedLoading] = useState(false);

  const prevAnchorRef = useRef<{
    readonly sessionKey: string;
    readonly oldestSeq: number | undefined;
    readonly scrollHeight: number;
    readonly scrollTop: number;
  } | null>(null);

  const cancelSettleFrame = useCallback(() => {
    if (settleFrameRef.current !== null) {
      cancelAnimationFrame(settleFrameRef.current);
      settleFrameRef.current = null;
    }
  }, []);

  const readBoundary = useCallback((): HistoryAutoLoadBoundary => {
    const current = controlsRef.current;
    return {
      hasMore: Boolean(current?.hasMore),
      loading: Boolean(current?.loading),
      error: current?.error ?? null,
      oldestSeq: current?.oldestSeq ?? null,
    };
  }, []);

  const dispatch = useCallback(
    (type: Exclude<HistoryAutoLoadEvent["type"], "reset">) => {
      const el = scrollRef.current;
      const current = controlsRef.current;
      if (!el || !current) return;
      const next = transitionHistoryAutoLoad(stateRef.current, {
        type,
        viewport: {
          scrollOffset: el.scrollTop,
          viewportSize: el.clientHeight,
          contentSize: el.scrollHeight,
          timestampMs: performance.now(),
          suppressed: suppressedRef.current,
        },
        boundary: readBoundary(),
      });
      stateRef.current = next.state;
      const burst = next.state.phase === "idle" && next.state.reachedBurstLimit;
      setReachedBurstLimit((prev) => (prev === burst ? prev : burst));
      if (next.effect?.type === "load") {
        // Snapshot current metrics right before requesting so prepend delta is exact.
        prevAnchorRef.current = {
          sessionKey,
          oldestSeq: current.oldestSeq,
          scrollHeight: el.scrollHeight,
          scrollTop: el.scrollTop,
        };
        current.onLoadOlder();
      }
    },
    [readBoundary, scrollRef, sessionKey],
  );

  // Reset state machine on session change.
  // biome-ignore lint/correctness/useExhaustiveDependencies: sessionKey triggers reset on session switch.
  useEffect(() => {
    cancelSettleFrame();
    stateRef.current = INITIAL_HISTORY_AUTO_LOAD_STATE;
    prevAnchorRef.current = null;
    setReachedBurstLimit(false);
    setDelayedLoading(false);
  }, [sessionKey, cancelSettleFrame]);

  useEffect(() => cancelSettleFrame, [cancelSettleFrame]);

  // 300ms delayed loading indicator so fast local loads never flash.
  const isLoading = Boolean(controls?.loading);
  useEffect(() => {
    if (!isLoading) {
      setDelayedLoading(false);
      return;
    }
    const timer = setTimeout(() => setDelayedLoading(true), 300);
    return () => clearTimeout(timer);
  }, [isLoading]);

  // Preserve reading position synchronously when older events prepend (oldestSeq decreases).
  const oldestSeq = controls?.oldestSeq;
  const hasMore = Boolean(controls?.hasMore);
  const error = controls?.error;
  // biome-ignore lint/correctness/useExhaustiveDependencies: boundary changes must sync the state machine.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const prev = prevAnchorRef.current;
    const prepended =
      prev !== null &&
      prev.sessionKey === sessionKey &&
      prev.oldestSeq !== undefined &&
      oldestSeq !== undefined &&
      oldestSeq < prev.oldestSeq;

    if (prepended) {
      const delta = el.scrollHeight - prev.scrollHeight;
      if (delta > 0 && !isPinnedRef.current?.()) {
        const nextScrollTop = prev.scrollTop + delta;
        el.scrollTop = nextScrollTop;
        onAnchorAdjustedRef.current?.(nextScrollTop);
      }
    }

    prevAnchorRef.current = {
      sessionKey,
      oldestSeq,
      scrollHeight: el.scrollHeight,
      scrollTop: el.scrollTop,
    };

    dispatch("sync");
    if (prepended || stateRef.current.phase === "settling") {
      cancelSettleFrame();
      settleFrameRef.current = requestAnimationFrame(() => {
        settleFrameRef.current = null;
        dispatch("layout-settled");
      });
    }
  }, [sessionKey, oldestSeq, isLoading, hasMore, error, dispatch, scrollRef, cancelSettleFrame]);

  const onScroll = useCallback(() => {
    const el = scrollRef.current;
    if (el && controlsRef.current) {
      prevAnchorRef.current = {
        sessionKey,
        oldestSeq: controlsRef.current.oldestSeq,
        scrollHeight: el.scrollHeight,
        scrollTop: el.scrollTop,
      };
    }
    dispatch("scroll");
  }, [dispatch, scrollRef, sessionKey]);

  const onIntentUp = useCallback(() => {
    dispatch("intent-up");
  }, [dispatch]);

  const onManualRetry = useCallback(() => {
    dispatch("manual-retry");
  }, [dispatch]);

  return {
    onScroll,
    onIntentUp,
    onManualRetry,
    delayedLoading,
    reachedBurstLimit,
  };
}

export function HistoryTopDivider({
  hasMore,
  delayedLoading,
  error,
  incomplete,
  reachedBurstLimit,
  onRetry,
}: {
  readonly hasMore: boolean;
  readonly delayedLoading: boolean;
  readonly error?: string | undefined;
  readonly incomplete?: boolean | undefined;
  readonly reachedBurstLimit: boolean;
  readonly onRetry: () => void;
}) {
  if (error) {
    return (
      <div className="historyDivider" role="status">
        <span className="historyDividerText">{error}</span>
        <button type="button" className="historyDividerAction" onClick={onRetry}>
          重试
        </button>
      </div>
    );
  }
  if (delayedLoading) {
    return (
      <div className="historyDivider" role="status">
        <span className="historyDividerText">正在加载更早记录…</span>
      </div>
    );
  }
  if (incomplete && !hasMore) {
    return (
      <div className="historyDivider" role="status">
        <span className="historyDividerText">设备离线，部分更早记录尚未同步</span>
      </div>
    );
  }
  if (reachedBurstLimit && hasMore) {
    return (
      <div className="historyDivider">
        <button type="button" className="historyDividerAction" onClick={onRetry}>
          继续加载更早记录
        </button>
      </div>
    );
  }
  return null;
}
