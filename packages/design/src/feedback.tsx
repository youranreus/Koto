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
import { Icon, type IconName } from "./widgets.tsx";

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
  deactivate(id: string, closeDelayMs: number): void;
  deactivateNow(id: string): void;
  cancelClose(): void;
}

const TooltipGroupContext = createContext<TooltipGroupContextValue | null>(null);

export function TooltipGroup({ children }: { children?: ReactNode }) {
  const [activeId, setActiveId] = useState<string | null>(null);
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
      setActiveId(id);
    },
    [cancelClose],
  );

  const deactivateNow = useCallback(
    (id: string) => {
      cancelClose();
      warmRef.current = false;
      setActiveId((prev) => (prev === id ? null : prev));
    },
    [cancelClose],
  );

  const deactivate = useCallback(
    (id: string, closeDelayMs: number) => {
      cancelClose();
      closeTimerRef.current = setTimeout(() => {
        closeTimerRef.current = undefined;
        warmRef.current = false;
        setActiveId((prev) => (prev === id ? null : prev));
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
  const [waitDelayUsed, setWaitDelayUsed] = useState<number>(defaultOpenDelay);
  const [coords, setCoords] = useState<{ left: number; top: number } | null>(null);
  const anchorRef = useRef<HTMLSpanElement>(null);
  const portalRef = useRef<HTMLDivElement>(null);
  const openTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const localCloseTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const isOpen = group ? group.activeId === id : localOpen;

  const clearTimers = useCallback(() => {
    if (openTimerRef.current !== undefined) {
      clearTimeout(openTimerRef.current);
      openTimerRef.current = undefined;
    }
    if (localCloseTimerRef.current !== undefined) {
      clearTimeout(localCloseTimerRef.current);
      localCloseTimerRef.current = undefined;
    }
  }, []);

  const showNow = useCallback(
    (delayUsed: number, source: "pointer" | "focus") => {
      clearTimers();
      setWaitDelayUsed(delayUsed);
      if (group) {
        group.activate(id);
      } else {
        setLocalOpen(true);
      }
      onTimingEvent?.({
        kind: "open",
        waitDelayMs: delayUsed,
        fadeDurationMs: 100,
        source,
        label,
      });
    },
    [clearTimers, group, id, label, onTimingEvent],
  );

  const hideNow = useCallback(
    (source: "escape" | "focus" | "pointer") => {
      clearTimers();
      if (group) {
        group.deactivateNow(id);
      } else {
        setLocalOpen(false);
      }
      onTimingEvent?.({
        kind: "close",
        waitDelayMs: 0,
        fadeDurationMs: 100,
        source,
        label,
      });
    },
    [clearTimers, group, id, label, onTimingEvent],
  );

  const scheduleHide = useCallback(() => {
    if (openTimerRef.current !== undefined) {
      clearTimeout(openTimerRef.current);
      openTimerRef.current = undefined;
    }
    if (group) {
      group.deactivate(id, closeDelayMs);
    } else {
      if (localCloseTimerRef.current !== undefined) clearTimeout(localCloseTimerRef.current);
      localCloseTimerRef.current = setTimeout(() => {
        localCloseTimerRef.current = undefined;
        setLocalOpen(false);
        onTimingEvent?.({
          kind: "close",
          waitDelayMs: closeDelayMs,
          fadeDurationMs: 100,
          source: "pointer",
          label,
        });
      }, closeDelayMs);
    }
  }, [closeDelayMs, group, id, label, onTimingEvent]);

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
      const layers = document.querySelectorAll("[data-koto-layer]");
      const topLayer = layers[layers.length - 1]?.getAttribute("data-koto-layer");
      if (topLayer && topLayer !== id) return;
      event.stopPropagation();
      hideNow("escape");
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [isOpen, id, hideNow]);

  useLayoutEffect(() => {
    if (!isOpen || !anchorRef.current) {
      setCoords(null);
      return;
    }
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
  }, [isOpen, side]);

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
      {isOpen &&
        createPortal(
          <div
            ref={portalRef}
            role="tooltip"
            data-koto-layer={id}
            data-kind={kind}
            data-side={side}
            data-wait-delay-ms={String(waitDelayUsed)}
            data-fade-duration-ms="100"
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
  undoLabel?: string | undefined;
  onUndo?: (() => void) | undefined;
}

export function ToastStack({
  items,
  floating = false,
  className = "",
  onDismiss,
}: {
  items: readonly ToastItem[];
  floating?: boolean | undefined;
  className?: string | undefined;
  onDismiss: (id: string) => void;
}) {
  if (items.length === 0) return null;
  return (
    <div
      className={`${styles.toastStack} ${className}`}
      data-floating={floating ? "true" : undefined}
      aria-live="polite"
    >
      {items.map((item) => (
        <div key={item.id} role="status" className={styles.toast}>
          <div className={styles.toastLead}>
            <Icon name="circle-check" size="sm" />
            <div className={styles.toastText}>
              <span>{item.message}</span>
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
      ))}
    </div>
  );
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
