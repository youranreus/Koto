import { AnimatePresence, motion, type PanInfo, useReducedMotion } from "motion/react";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import styles from "./feedback.module.css";
import { isTopLayer } from "./layer-stack.ts";
import { Icon, type IconName } from "./widgets.tsx";

function isReducedMotionActive(): boolean {
  if (typeof document === "undefined") return false;
  const attr = document.documentElement.dataset.reducedMotion;
  if (attr === "reduce") return true;
  if (attr === "no-preference") return false;
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  }
  return false;
}

function getEffectiveFadeDurationMs(): number {
  return isReducedMotionActive() ? 0.01 : 100;
}

export interface TooltipTimingEvent {
  kind: "open" | "close";
  waitDelayMs: number;
  fadeDurationMs: number;
  source: "pointer" | "focus" | "escape";
  label?: string | undefined;
}

interface TooltipGroupContextValue {
  activeId: string | null;
  isWarm(): boolean;
  activate(id: string): void;
  deactivate(id: string, closeDelayMs: number, onDeactivate?: () => void): void;
  deactivateNow(id: string): void;
  cancelClose(): void;
}

const TooltipGroupContext = createContext<TooltipGroupContextValue | null>(null);

export function TooltipGroup({ children }: { children?: ReactNode }) {
  const [activeId, setActiveId] = useState<string | null>(null);
  const activeIdRef = useRef<string | null>(null);
  const warmRef = useRef(false);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const cancelClose = useCallback(() => {
    if (closeTimerRef.current !== undefined) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = undefined;
    }
  }, []);

  const activate = useCallback(
    (id: string) => {
      cancelClose();
      warmRef.current = true;
      activeIdRef.current = id;
      setActiveId(id);
    },
    [cancelClose],
  );

  const deactivateNow = useCallback(
    (id: string) => {
      cancelClose();
      warmRef.current = false;
      if (activeIdRef.current === id) {
        activeIdRef.current = null;
        setActiveId(null);
      }
    },
    [cancelClose],
  );

  const deactivate = useCallback(
    (id: string, closeDelayMs: number, onDeactivate?: () => void) => {
      cancelClose();
      closeTimerRef.current = setTimeout(() => {
        closeTimerRef.current = undefined;
        warmRef.current = false;
        if (activeIdRef.current === id) {
          activeIdRef.current = null;
          setActiveId(null);
          onDeactivate?.();
        }
      }, closeDelayMs);
    },
    [cancelClose],
  );

  useEffect(() => () => cancelClose(), [cancelClose]);

  const value: TooltipGroupContextValue = {
    activeId,
    isWarm: () => warmRef.current,
    activate,
    deactivate,
    deactivateNow,
    cancelClose,
  };

  return <TooltipGroupContext.Provider value={value}>{children}</TooltipGroupContext.Provider>;
}

export interface HoverTipProps {
  content: ReactNode;
  children?: ReactNode | undefined;
  kind?: "icon" | "preview" | undefined;
  openDelayMs?: number | undefined;
  closeDelayMs?: number | undefined;
  side?: "top" | "bottom" | "left" | "right" | undefined;
  label?: string | undefined;
  onTimingEvent?: ((event: TooltipTimingEvent) => void) | undefined;
}

export function HoverTip({
  content,
  children,
  kind = "icon",
  openDelayMs,
  closeDelayMs = 100,
  side = "top",
  label,
  onTimingEvent,
}: HoverTipProps) {
  const id = useId();
  const group = useContext(TooltipGroupContext);
  const defaultOpenDelay = openDelayMs ?? (kind === "preview" ? 250 : 400);

  const [localOpen, setLocalOpen] = useState(false);
  const [closing, setClosing] = useState(false);
  const [waitDelayUsed, setWaitDelayUsed] = useState<number>(defaultOpenDelay);
  const [fadeDurationUsed, setFadeDurationUsed] = useState<number>(() =>
    getEffectiveFadeDurationMs(),
  );
  const [coords, setCoords] = useState<{ left: number; top: number } | null>(null);
  const anchorRef = useRef<HTMLSpanElement>(null);
  const portalRef = useRef<HTMLDivElement>(null);
  const openTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const localCloseTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const fadeTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const isOpen = group ? group.activeId === id : localOpen;
  const isClosing = closing && !isOpen && (!group || group.activeId === null);
  const isRendered = isOpen || isClosing;

  const clearFadeTimer = useCallback(() => {
    if (fadeTimerRef.current !== undefined) {
      clearTimeout(fadeTimerRef.current);
      fadeTimerRef.current = undefined;
    }
  }, []);

  const clearTimers = useCallback(() => {
    if (openTimerRef.current !== undefined) {
      clearTimeout(openTimerRef.current);
      openTimerRef.current = undefined;
    }
    if (localCloseTimerRef.current !== undefined) {
      clearTimeout(localCloseTimerRef.current);
      localCloseTimerRef.current = undefined;
    }
    clearFadeTimer();
  }, [clearFadeTimer]);

  const startFadeOut = useCallback(
    (waitDelayMs: number, source: "escape" | "focus" | "pointer") => {
      clearFadeTimer();
      const fadeDurationMs = getEffectiveFadeDurationMs();
      setFadeDurationUsed(fadeDurationMs);
      onTimingEvent?.({
        kind: "close",
        waitDelayMs,
        fadeDurationMs,
        source,
        label,
      });
      if (fadeDurationMs > 1) {
        setClosing(true);
        fadeTimerRef.current = setTimeout(() => {
          fadeTimerRef.current = undefined;
          setClosing(false);
        }, fadeDurationMs);
      } else {
        setClosing(false);
      }
    },
    [clearFadeTimer, label, onTimingEvent],
  );

  const showNow = useCallback(
    (delayUsed: number, source: "pointer" | "focus") => {
      clearTimers();
      setClosing(false);
      const fadeDurationMs = getEffectiveFadeDurationMs();
      setWaitDelayUsed(delayUsed);
      setFadeDurationUsed(fadeDurationMs);
      if (group) {
        group.activate(id);
      } else {
        setLocalOpen(true);
      }
      onTimingEvent?.({
        kind: "open",
        waitDelayMs: delayUsed,
        fadeDurationMs,
        source,
        label,
      });
    },
    [clearTimers, group, id, label, onTimingEvent],
  );

  const hideNow = useCallback(
    (source: "escape" | "focus" | "pointer") => {
      const wasOpen = group ? group.activeId === id : localOpen;
      clearTimers();
      if (group) {
        group.deactivateNow(id);
      } else {
        setLocalOpen(false);
      }
      if (wasOpen) {
        startFadeOut(0, source);
      } else {
        setClosing(false);
      }
    },
    [clearTimers, group, id, localOpen, startFadeOut],
  );

  const scheduleHide = useCallback(() => {
    if (openTimerRef.current !== undefined) {
      clearTimeout(openTimerRef.current);
      openTimerRef.current = undefined;
    }
    if (group) {
      if (group.activeId !== id) return;
      group.deactivate(id, closeDelayMs, () => {
        startFadeOut(closeDelayMs, "pointer");
      });
    } else {
      if (!localOpen) return;
      if (localCloseTimerRef.current !== undefined) clearTimeout(localCloseTimerRef.current);
      localCloseTimerRef.current = setTimeout(() => {
        localCloseTimerRef.current = undefined;
        setLocalOpen(false);
        startFadeOut(closeDelayMs, "pointer");
      }, closeDelayMs);
    }
  }, [closeDelayMs, group, id, localOpen, startFadeOut]);

  useEffect(() => {
    if (group && group.activeId !== null && group.activeId !== id && closing) {
      clearFadeTimer();
      setClosing(false);
    }
  }, [clearFadeTimer, closing, group, id]);

  const handlePointerEnter = () => {
    clearTimers();
    if (group) group.cancelClose();
    const effectiveDelay = group?.isWarm() ? 0 : defaultOpenDelay;
    if (effectiveDelay === 0) {
      showNow(0, "pointer");
    } else {
      openTimerRef.current = setTimeout(() => {
        openTimerRef.current = undefined;
        showNow(effectiveDelay, "pointer");
      }, effectiveDelay);
    }
  };

  const handlePointerLeave = () => {
    scheduleHide();
  };

  useEffect(() => () => clearTimers(), [clearTimers]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (!isTopLayer(id)) return;
      event.stopPropagation();
      hideNow("escape");
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [isOpen, id, hideNow]);

  useLayoutEffect(() => {
    if (!isRendered) {
      setCoords(null);
      return;
    }
    if (!isOpen || !anchorRef.current) return;
    const anchor = anchorRef.current.getBoundingClientRect();
    const tipEl = portalRef.current;
    const tipW = tipEl?.offsetWidth || 120;
    const tipH = tipEl?.offsetHeight || 28;
    const gap = 8;

    let left = anchor.left + (anchor.width - tipW) / 2;
    let top = anchor.top - tipH - gap;

    if (side === "bottom" || (side === "top" && top < 8)) {
      top = anchor.bottom + gap;
    }
    if (side === "left") {
      left = anchor.left - tipW - gap;
      top = anchor.top + (anchor.height - tipH) / 2;
    } else if (side === "right") {
      left = anchor.right + gap;
      top = anchor.top + (anchor.height - tipH) / 2;
    }

    const clampedLeft = Math.max(8, Math.min(window.innerWidth - tipW - 8, left));
    const clampedTop = Math.max(8, Math.min(window.innerHeight - tipH - 8, top));
    setCoords({ left: clampedLeft, top: clampedTop });
  }, [isOpen, isRendered, side]);

  return (
    <>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: Delegates pointer/focus triggers from interactive child control. */}
      <span
        ref={anchorRef}
        className={styles.hoverAnchor}
        onPointerEnter={handlePointerEnter}
        onPointerLeave={handlePointerLeave}
        onFocus={() => showNow(0, "focus")}
        onBlur={() => hideNow("focus")}
      >
        {children}
      </span>
      {isRendered &&
        createPortal(
          <div
            ref={portalRef}
            role="tooltip"
            data-koto-layer={id}
            data-state={isClosing ? "closed" : "open"}
            data-kind={kind}
            data-side={side}
            data-wait-delay-ms={String(waitDelayUsed)}
            data-fade-duration-ms={String(fadeDurationUsed)}
            className={styles.hoverPortal}
            style={
              coords
                ? { left: coords.left, top: coords.top }
                : { left: 8, top: 8, visibility: "hidden" }
            }
            onPointerEnter={
              kind === "preview"
                ? () => {
                    clearTimers();
                    group?.cancelClose();
                    if (isClosing) showNow(0, "pointer");
                  }
                : undefined
            }
            onPointerLeave={kind === "preview" ? handlePointerLeave : undefined}
          >
            {content}
          </div>,
          document.body,
        )}
    </>
  );
}

export interface CopyButtonProps {
  text: string;
  label?: string | undefined;
  copiedLabel?: string | undefined;
  iconOnly?: boolean | undefined;
  durationMs?: number | undefined;
  className?: string | undefined;
  onCopy?: ((text: string) => void) | undefined;
}

export function CopyButton({
  text,
  label = "复制",
  copiedLabel = "已复制",
  iconOnly = false,
  durationMs = 2000,
  className = "",
  onCopy,
}: CopyButtonProps) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(
    () => () => {
      if (timerRef.current !== undefined) clearTimeout(timerRef.current);
    },
    [],
  );

  const handleClick = () => {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(text).catch(() => {});
    }
    onCopy?.(text);
    setCopied(true);
    if (timerRef.current !== undefined) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      timerRef.current = undefined;
      setCopied(false);
    }, durationMs);
  };

  return (
    <button
      type="button"
      className={`${styles.copyButton} ${className}`}
      data-copied={copied ? "true" : "false"}
      data-icon-only={iconOnly ? "true" : undefined}
      aria-label={copied ? copiedLabel : label}
      onClick={handleClick}
    >
      <Icon name={copied ? "check" : "copy"} size="sm" />
      {!iconOnly && <span>{copied ? copiedLabel : label}</span>}
    </button>
  );
}

export interface ToastItem {
  id: string;
  message: string;
  detail?: string | undefined;
  tone?: "default" | "danger" | "info" | undefined;
  undoLabel?: string | undefined;
  onUndo?: (() => void) | undefined;
}

export interface ToastInput {
  message: string;
  detail?: string | undefined;
  tone?: "default" | "danger" | "info" | undefined;
  undoLabel?: string | undefined;
  onUndo?: (() => void) | undefined;
  durationMs?: number | undefined;
}

interface ToastTimerEntry {
  timer?: ReturnType<typeof setTimeout> | undefined;
  remainingMs: number;
  startedAt: number;
}

export function useToastQueue(options?: { maxItems?: number | undefined }) {
  const maxItems = options?.maxItems ?? 5;
  const [items, setItems] = useState<ToastItem[]>([]);
  const seqRef = useRef(1);
  const pausedRef = useRef(false);
  const timersRef = useRef<Map<string, ToastTimerEntry>>(new Map());

  const dismiss = useCallback((id: string) => {
    const entry = timersRef.current.get(id);
    if (entry?.timer !== undefined) clearTimeout(entry.timer);
    timersRef.current.delete(id);
    setItems((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const scheduleTimer = useCallback((id: string, durationMs: number) => {
    const entry: ToastTimerEntry = {
      remainingMs: durationMs,
      startedAt: Date.now(),
    };
    if (!pausedRef.current) {
      entry.timer = setTimeout(() => {
        timersRef.current.delete(id);
        setItems((prev) => prev.filter((item) => item.id !== id));
      }, durationMs);
    }
    timersRef.current.set(id, entry);
  }, []);

  const push = useCallback(
    (input: ToastInput) => {
      const message = input.message.trim();
      if (!message) return "";
      const id = `toast-${seqRef.current++}`;
      const durationMs =
        input.durationMs ?? (input.tone === "danger" ? 4200 : input.onUndo ? 4500 : 2800);
      setItems((prev) => {
        const next: ToastItem = {
          id,
          message,
          ...(input.detail ? { detail: input.detail } : {}),
          ...(input.tone ? { tone: input.tone } : {}),
          ...(input.undoLabel ? { undoLabel: input.undoLabel } : {}),
          ...(input.onUndo ? { onUndo: input.onUndo } : {}),
        };
        const kept = prev.slice(-(Math.max(1, maxItems) - 1));
        const dropped = prev.slice(0, Math.max(0, prev.length - kept.length));
        for (const item of dropped) {
          const old = timersRef.current.get(item.id);
          if (old?.timer !== undefined) clearTimeout(old.timer);
          timersRef.current.delete(item.id);
        }
        return [...kept, next];
      });
      scheduleTimer(id, durationMs);
      return id;
    },
    [maxItems, scheduleTimer],
  );

  const pause = useCallback(() => {
    if (pausedRef.current) return;
    pausedRef.current = true;
    const now = Date.now();
    for (const entry of timersRef.current.values()) {
      if (entry.timer !== undefined) {
        clearTimeout(entry.timer);
        entry.timer = undefined;
      }
      entry.remainingMs = Math.max(500, entry.remainingMs - (now - entry.startedAt));
    }
  }, []);

  const resume = useCallback(() => {
    if (!pausedRef.current) return;
    pausedRef.current = false;
    const now = Date.now();
    for (const [id, entry] of timersRef.current.entries()) {
      entry.startedAt = now;
      entry.timer = setTimeout(() => {
        timersRef.current.delete(id);
        setItems((prev) => prev.filter((item) => item.id !== id));
      }, entry.remainingMs);
    }
  }, []);

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const entry of timers.values()) {
        if (entry.timer !== undefined) clearTimeout(entry.timer);
      }
      timers.clear();
    };
  }, []);

  return { items, push, dismiss, pause, resume };
}

const TOAST_EASE_OUT: [number, number, number, number] = [0.22, 1, 0.36, 1];
const TOAST_ENTER = { duration: 0.24, ease: TOAST_EASE_OUT } as const;
const TOAST_EXIT = { duration: 0.16, ease: TOAST_EASE_OUT } as const;
const TOAST_FADE = { duration: 0.08 } as const;
const TOAST_BACK_LAYERS = 2;
const TOAST_TUCK_PX = 7;
const TOAST_SHRINK = 0.05;
const TOAST_RISE_PX = 14;
const TOAST_SWIPE_DISTANCE = 44;
const TOAST_SWIPE_SPEED = 360;
const TOAST_COLLAPSE_DELAY_MS = 160;

function ToastSurfaceBody({
  item,
  onDismiss,
}: {
  item: ToastItem;
  onDismiss: (id: string) => void;
}) {
  const isCard = Boolean(item.detail);
  const tone = item.tone ?? "default";
  const iconName: IconName =
    tone === "danger" ? "circle-alert" : tone === "info" ? "info" : "circle-check";

  return (
    <div
      role={tone === "danger" ? "alert" : "status"}
      className={styles.toast}
      data-tone={tone}
      data-shape={isCard ? "card" : "pill"}
    >
      <div className={styles.toastLead}>
        <span className={styles.toastIcon} aria-hidden="true">
          <Icon name={iconName} size="sm" />
        </span>
        <div className={styles.toastText}>
          <span className={styles.toastMessage}>{item.message}</span>
          {item.detail && <span className={styles.toastDetail}>{item.detail}</span>}
        </div>
      </div>
      <div className={styles.toastActions}>
        {item.onUndo && (
          <button
            type="button"
            className={styles.toastUndo}
            onClick={() => {
              item.onUndo?.();
              onDismiss(item.id);
            }}
          >
            {item.undoLabel ?? "撤销"}
          </button>
        )}
        <button
          type="button"
          className={styles.toastDismiss}
          aria-label="关闭提示"
          onClick={() => onDismiss(item.id)}
        >
          <Icon name="x" size="xs" />
        </button>
      </div>
    </div>
  );
}

function ToastRow({
  item,
  depth,
  fresh,
  backLayers,
  ids,
  reduce,
  onDismiss,
}: {
  item: ToastItem;
  depth: number;
  fresh: boolean;
  backLayers: number;
  ids: Set<string>;
  reduce: boolean;
  onDismiss: (id: string) => void;
}) {
  const [flung, setFlung] = useState<{ x: number; y: number } | null>(null);
  const isCard = Boolean(item.detail);
  const tucked = { opacity: 0, y: TOAST_TUCK_PX, scale: 1 - TOAST_SHRINK };

  const initial = reduce
    ? { opacity: 0 }
    : fresh && depth === 0
      ? { opacity: 0, y: -TOAST_RISE_PX, scale: 0.96 }
      : depth === 0
        ? tucked
        : { opacity: 0, y: -TOAST_RISE_PX * 1.2, scale: 1 - TOAST_SHRINK };

  const exit = (() => {
    if (reduce) return { opacity: 0, transition: TOAST_FADE };
    if (flung) return { opacity: 0, ...flung, transition: TOAST_EXIT };
    if (ids.has(item.id)) {
      return depth === 0
        ? { ...tucked, transition: TOAST_EXIT }
        : { opacity: 0, y: -TOAST_RISE_PX, scale: 1 - TOAST_SHRINK, transition: TOAST_EXIT };
    }
    return { opacity: 0, y: -TOAST_RISE_PX, scale: 0.96, transition: TOAST_EXIT };
  })();

  const onDragEnd = (_: unknown, info: PanInfo) => {
    const { x, y } = info.offset;
    const alongX = Math.abs(x) >= Math.abs(y);
    const distance = alongX ? Math.abs(x) : Math.abs(y);
    const speed = Math.abs(alongX ? info.velocity.x : info.velocity.y);
    const validDirection = alongX || y < 0;
    if (!validDirection || (distance < TOAST_SWIPE_DISTANCE && speed < TOAST_SWIPE_SPEED)) return;
    setFlung(alongX ? { x: (x < 0 ? -1 : 1) * 120, y: 0 } : { x: 0, y: -48 });
    onDismiss(item.id);
  };

  return (
    <motion.li
      layout={reduce ? false : "position"}
      initial={initial}
      animate={{ opacity: 1, x: 0, y: 0, scale: 1 }}
      exit={exit}
      transition={reduce ? TOAST_FADE : TOAST_ENTER}
      drag={!reduce}
      dragDirectionLock={!reduce}
      dragConstraints={{ left: 0, right: 0, top: 0, bottom: 0 }}
      dragElastic={{ left: 0.35, right: 0.35, top: 0.35, bottom: 0.04 }}
      onDragEnd={onDragEnd}
      style={{ transformOrigin: "top center" }}
      className={styles.toastRow}
    >
      <AnimatePresence initial={false}>
        {Array.from({ length: backLayers }, (_, index) => {
          const level = backLayers - index;
          return (
            <motion.div
              key={level}
              aria-hidden="true"
              initial={{ opacity: 0, y: 0, scale: 1 }}
              animate={{
                opacity: level === 1 ? 0.92 : 0.55,
                y: TOAST_TUCK_PX * level,
                scale: 1 - TOAST_SHRINK * level,
              }}
              exit={{ opacity: 0, y: 0, scale: 1, transition: TOAST_EXIT }}
              transition={reduce ? { duration: 0 } : TOAST_ENTER}
              style={{ transformOrigin: "bottom center" }}
              className={styles.toastBackLayer}
              data-shape={isCard ? "card" : "pill"}
            />
          );
        })}
      </AnimatePresence>
      <div className={styles.toastFrontWrap}>
        <ToastSurfaceBody item={item} onDismiss={onDismiss} />
      </div>
    </motion.li>
  );
}

export function ToastStack({
  items,
  floating = false,
  maxVisible = 3,
  className = "",
  onDismiss,
  onPause,
  onResume,
}: {
  items: readonly ToastItem[];
  floating?: boolean | undefined;
  maxVisible?: number | undefined;
  className?: string | undefined;
  onDismiss: (id: string) => void;
  onPause?: (() => void) | undefined;
  onResume?: (() => void) | undefined;
}) {
  const prefersReduced = useReducedMotion() ?? false;
  const reduce = prefersReduced || isReducedMotionActive();
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const collapseTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const knownRef = useRef<Set<string>>(new Set());

  const visible = items.slice(-Math.max(1, maxVisible));
  const reading = (hovered || focused) && visible.length > 0;
  const newest = visible[visible.length - 1];
  const shown = reading ? [...visible].reverse() : newest ? [newest] : [];
  const backLayers = reading ? 0 : Math.min(Math.max(0, visible.length - 1), TOAST_BACK_LAYERS);
  const ids = new Set(visible.map((t) => t.id));

  useEffect(() => {
    knownRef.current = new Set(visible.map((t) => t.id));
  }, [visible]);

  useEffect(() => {
    if (visible.length === 0) {
      setHovered(false);
      setFocused(false);
    }
  }, [visible.length]);

  useEffect(() => {
    if (reading) onPause?.();
    else onResume?.();
  }, [reading, onPause, onResume]);

  useEffect(
    () => () => {
      if (collapseTimerRef.current !== undefined) clearTimeout(collapseTimerRef.current);
    },
    [],
  );

  if (visible.length === 0) return null;

  const content = (
    <section
      className={`${styles.toastStack} ${className}`}
      data-floating={floating ? "true" : undefined}
      data-expanded={reading ? "true" : "false"}
      data-toast-count={visible.length}
      aria-label="通知提示"
      aria-live="polite"
      onPointerOver={(event) => {
        if (event.pointerType === "touch") return;
        if (collapseTimerRef.current !== undefined) {
          clearTimeout(collapseTimerRef.current);
          collapseTimerRef.current = undefined;
        }
        setHovered(true);
      }}
      onPointerOut={(event) => {
        if (event.pointerType === "touch") return;
        if (collapseTimerRef.current !== undefined) clearTimeout(collapseTimerRef.current);
        collapseTimerRef.current = setTimeout(() => {
          collapseTimerRef.current = undefined;
          setHovered(false);
        }, TOAST_COLLAPSE_DELAY_MS);
      }}
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setFocused(false);
        }
      }}
    >
      <ol className={styles.toastList}>
        <AnimatePresence initial={false} mode="popLayout">
          {shown.map((item, depth) => (
            <ToastRow
              key={item.id}
              item={item}
              depth={depth}
              fresh={!knownRef.current.has(item.id)}
              backLayers={depth === 0 ? backLayers : 0}
              ids={ids}
              reduce={reduce}
              onDismiss={onDismiss}
            />
          ))}
        </AnimatePresence>
      </ol>
    </section>
  );

  if (floating && typeof document !== "undefined") {
    return createPortal(content, document.body);
  }
  return content;
}

export interface StatusBannerProps {
  tone?: "offline" | "danger" | "online" | "info" | undefined;
  icon?: IconName | undefined;
  title: string;
  description?: string | undefined;
  actionLabel?: string | undefined;
  onAction?: (() => void) | undefined;
  className?: string | undefined;
}

export function StatusBanner({
  tone = "offline",
  icon,
  title,
  description,
  actionLabel,
  onAction,
  className = "",
}: StatusBannerProps) {
  const resolvedIcon: IconName =
    icon ??
    (tone === "danger"
      ? "circle-alert"
      : tone === "online"
        ? "circle-check"
        : tone === "offline"
          ? "wifi-off"
          : "info");
  return (
    <div
      role={tone === "danger" ? "alert" : "status"}
      data-tone={tone}
      className={`${styles.banner} ${className}`}
    >
      <div className={styles.bannerLead}>
        <span className={styles.bannerIcon} aria-hidden="true">
          <Icon name={resolvedIcon} size="base" />
        </span>
        <div className={styles.bannerBody}>
          <span className={styles.bannerTitle}>{title}</span>
          {description && <span className={styles.bannerDesc}>{description}</span>}
        </div>
      </div>
      {actionLabel && onAction && (
        <button type="button" className={styles.bannerAction} onClick={onAction}>
          {actionLabel}
        </button>
      )}
    </div>
  );
}
