import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  type PointerEvent,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { AssistantMessage } from "./assistant-bubble.ts";
import type { CodingTurn } from "./message-views.tsx";

export interface MessageRailItem {
  readonly id: string;
  readonly label: string;
  readonly description?: string | undefined;
  readonly role: "user" | "assistant";
}

const SPRING_LAYOUT = {
  type: "spring",
  stiffness: 520,
  damping: 36,
  mass: 0.6,
} as const;

const EASE_OUT: [number, number, number, number] = [0.22, 1, 0.36, 1];
const PREVIEW_TITLE_LIMIT = 56;
const PREVIEW_DESC_LIMIT = 88;
const FOLLOW_THRESHOLD_PX = 56;

function normalizeText(raw: string): string {
  return raw
    .replace(/```[\s\S]*?```/g, " [代码] ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/[*_~>]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function truncateText(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const excerpt = text.slice(0, limit);
  const boundary = excerpt.lastIndexOf(" ");
  const cut = boundary > limit * 0.65 ? boundary : limit;
  return `${excerpt.slice(0, cut).trim()}…`;
}

export function buildCodingRailItems(turns: readonly CodingTurn[]): MessageRailItem[] {
  return turns.map((turn, index) => {
    const prompt = normalizeText(turn.userText);
    const label = prompt ? truncateText(prompt, PREVIEW_TITLE_LIMIT) : `第 ${index + 1} 轮对话`;

    let replyRaw = "";
    for (let i = turn.items.length - 1; i >= 0; i--) {
      const item = turn.items[i];
      if (item?.kind === "markdown" && item.text.trim()) {
        replyRaw = item.text;
        break;
      }
    }
    if (!replyRaw) {
      for (let i = turn.items.length - 1; i >= 0; i--) {
        const item = turn.items[i];
        if (!item || item.kind === "markdown") continue;
        const text = item.detail?.trim() || item.label.trim() || item.subLabel?.trim() || "";
        if (text) {
          replyRaw = text;
          break;
        }
      }
    }
    const reply = normalizeText(replyRaw);
    const description = reply
      ? truncateText(reply, PREVIEW_DESC_LIMIT)
      : turn.isGenerating
        ? "正在生成回复…"
        : undefined;

    return {
      id: turn.id,
      label,
      description,
      role: "user",
    };
  });
}

export function buildAssistantRailItems(messages: readonly AssistantMessage[]): MessageRailItem[] {
  const result: MessageRailItem[] = [];
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    if (!msg) continue;

    if (msg.role === "user") {
      const prompt = normalizeText(msg.text);
      const nextMsg = messages[i + 1];
      let reply = "";
      if (nextMsg && nextMsg.role === "assistant") {
        reply = normalizeText(nextMsg.text);
      }
      result.push({
        id: msg.id,
        label: prompt ? truncateText(prompt, PREVIEW_TITLE_LIMIT) : `消息 ${result.length + 1}`,
        description: reply ? truncateText(reply, PREVIEW_DESC_LIMIT) : undefined,
        role: "user",
      });
      continue;
    }

    const prevMsg = messages[i - 1];
    if (prevMsg && prevMsg.role === "user") {
      // Paired into the preceding user turn preview description.
      continue;
    }

    const text = normalizeText(msg.text || msg.imageCaption || "");
    if (!text) {
      result.push({
        id: msg.id,
        label: "助理消息",
        role: "assistant",
      });
      continue;
    }
    if (text.length <= PREVIEW_TITLE_LIMIT) {
      result.push({
        id: msg.id,
        label: text,
        role: "assistant",
      });
    } else {
      const titleCut = text.slice(0, PREVIEW_TITLE_LIMIT);
      const boundary = titleCut.lastIndexOf(" ");
      const end = boundary > PREVIEW_TITLE_LIMIT * 0.65 ? boundary : PREVIEW_TITLE_LIMIT;
      result.push({
        id: msg.id,
        label: `${text.slice(0, end).trim()}…`,
        description: truncateText(text.slice(end).trim(), PREVIEW_DESC_LIMIT),
        role: "assistant",
      });
    }
  }
  return result;
}

function escapeAttrValue(value: string): string {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
    return CSS.escape(value);
  }
  return value.replace(/["\\]/g, "\\$&");
}

function findRailTarget(container: HTMLElement, id: string): HTMLElement | null {
  return container.querySelector<HTMLElement>(`[data-rail-item="${escapeAttrValue(id)}"]`);
}

export interface MessageScrollerRailProps {
  items: readonly MessageRailItem[];
  scrollContainer: HTMLElement | null;
  onJumpToItem: (id: string, element: HTMLElement, isLast: boolean) => void;
}

export function MessageScrollerRail({
  items,
  scrollContainer,
  onJumpToItem,
}: MessageScrollerRailProps) {
  const uid = useId();
  const reduce = useReducedMotion() ?? false;
  const [activeId, setActiveId] = useState<string>(() => items.at(-1)?.id ?? "");
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const frameRef = useRef<number | undefined>(undefined);

  const syncActiveFromScroll = useCallback(() => {
    if (!scrollContainer || items.length === 0) return;
    if (scrollContainer.scrollTop <= FOLLOW_THRESHOLD_PX) {
      const firstId = items[0]?.id ?? "";
      setActiveId((cur) => (cur === firstId ? cur : firstId));
      return;
    }
    const distanceFromEnd =
      scrollContainer.scrollHeight - scrollContainer.scrollTop - scrollContainer.clientHeight;
    if (distanceFromEnd <= FOLLOW_THRESHOLD_PX) {
      const lastId = items.at(-1)?.id ?? "";
      setActiveId((cur) => (cur === lastId ? cur : lastId));
      return;
    }

    const viewportRect = scrollContainer.getBoundingClientRect();
    const viewportCenter = viewportRect.top + viewportRect.height / 2;
    let nearestId = items[0]?.id ?? "";
    let nearestDistance = Number.POSITIVE_INFINITY;

    for (const item of items) {
      const el = findRailTarget(scrollContainer, item.id);
      if (!el) continue;
      const rect = el.getBoundingClientRect();
      const center = rect.top + rect.height / 2;
      const dist = Math.abs(center - viewportCenter);
      if (dist < nearestDistance) {
        nearestDistance = dist;
        nearestId = item.id;
      }
    }
    setActiveId((cur) => (cur === nearestId ? cur : nearestId));
  }, [items, scrollContainer]);

  useLayoutEffect(() => {
    syncActiveFromScroll();
  }, [syncActiveFromScroll]);

  useEffect(() => {
    if (!scrollContainer) return;
    const schedule = () => {
      if (frameRef.current !== undefined) cancelAnimationFrame(frameRef.current);
      frameRef.current = requestAnimationFrame(() => {
        frameRef.current = undefined;
        syncActiveFromScroll();
      });
    };
    scrollContainer.addEventListener("scroll", schedule, { passive: true });
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(schedule) : undefined;
    ro?.observe(scrollContainer);
    return () => {
      scrollContainer.removeEventListener("scroll", schedule);
      ro?.disconnect();
      if (frameRef.current !== undefined) {
        cancelAnimationFrame(frameRef.current);
        frameRef.current = undefined;
      }
    };
  }, [scrollContainer, syncActiveFromScroll]);

  if (items.length < 2) return null;

  const selectedId = items.some((item) => item.id === activeId)
    ? activeId
    : (items.at(-1)?.id ?? "");
  const displayedId = hoveredId ?? focusedId ?? "";
  const highlightedId = displayedId || selectedId;
  const highlightedIndex = items.findIndex((item) => item.id === highlightedId);
  const itemSize = items.length <= 20 ? 14 : items.length <= 32 ? 10 : 8;
  const rowTemplate = `repeat(${items.length}, ${itemSize}px)`;

  const handleSelect = (item: MessageRailItem, index: number) => {
    setActiveId(item.id);
    if (!scrollContainer) return;
    const el = findRailTarget(scrollContainer, item.id);
    if (!el) return;
    onJumpToItem(item.id, el, index === items.length - 1);
  };

  return (
    <motion.div
      layoutRoot
      className="messageScrollerRail"
      data-slot="message-scroller-rail"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setFocusedId(null);
        }
      }}
    >
      <nav
        aria-label="消息导航"
        className="messageScrollerNav"
        style={{ gridTemplateRows: rowTemplate }}
        onPointerLeave={(event: PointerEvent<HTMLElement>) => {
          if (event.pointerType !== "touch") setHoveredId(null);
        }}
      >
        {items.map((item, index) => {
          const selected = item.id === selectedId;
          const highlighted = item.id === highlightedId;
          const distance =
            highlightedIndex < 0 ? Number.POSITIVE_INFINITY : Math.abs(index - highlightedIndex);
          const scale = highlighted ? 1 : distance === 1 ? 0.68 : distance === 2 ? 0.44 : 0.25;

          return (
            <button
              key={item.id}
              type="button"
              className="messageScrollerItem"
              data-slot="message-rail-item"
              data-active={selected ? "true" : "false"}
              data-highlighted={highlighted ? "true" : "false"}
              aria-label={`跳转到第 ${index + 1} 条消息：${item.label}`}
              aria-current={selected ? "location" : undefined}
              style={{ height: itemSize }}
              onPointerEnter={(event) => {
                if (event.pointerType !== "touch") setHoveredId(item.id);
              }}
              onFocus={(event) => {
                if (event.currentTarget.matches(":focus-visible")) {
                  setFocusedId(item.id);
                }
              }}
              onClick={() => handleSelect(item, index)}
            >
              <motion.span
                aria-hidden="true"
                className="messageScrollerTick"
                data-slot="message-rail-tick"
                animate={{ scaleX: scale }}
                transition={reduce ? { duration: 0 } : SPRING_LAYOUT}
              />
            </button>
          );
        })}
      </nav>

      <div
        aria-hidden="true"
        className="messageScrollerPreviewLayer"
        style={{ gridTemplateRows: rowTemplate }}
      >
        {items.map((item) => (
          <div key={item.id} className="messageScrollerPreviewSlot" style={{ height: itemSize }}>
            {item.id === displayedId ? (
              <div className="messageScrollerPreviewWrap">
                <motion.div
                  layoutId={`koto-msg-rail-card-${uid}`}
                  transition={reduce ? { duration: 0 } : SPRING_LAYOUT}
                >
                  <AnimatePresence mode="wait" initial={false}>
                    <motion.div
                      key={item.id}
                      className="messageScrollerPreviewCard"
                      data-slot="message-rail-card"
                      initial={reduce ? { opacity: 0 } : { opacity: 0, y: 4, filter: "blur(5px)" }}
                      animate={reduce ? { opacity: 1 } : { opacity: 1, y: 0, filter: "blur(0px)" }}
                      exit={
                        reduce
                          ? { opacity: 0 }
                          : {
                              opacity: 0,
                              y: -2,
                              filter: "blur(3px)",
                              transition: { duration: 0.12, ease: EASE_OUT },
                            }
                      }
                      transition={reduce ? { duration: 0 } : { duration: 0.18, ease: EASE_OUT }}
                    >
                      <p className="messageScrollerPreviewTitle">{item.label}</p>
                      {item.description && (
                        <p className="messageScrollerPreviewDesc">{item.description}</p>
                      )}
                    </motion.div>
                  </AnimatePresence>
                </motion.div>
              </div>
            ) : null}
          </div>
        ))}
      </div>
    </motion.div>
  );
}
