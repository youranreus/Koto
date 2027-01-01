import { memo, useLayoutEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import { formatAbsoluteTime } from "./assistant-bubble.ts";
import { MobileRow, post, type ReaderRow } from "./mobile-reading.tsx";
import { refreshImageWindow, setImageWindow } from "./reply-image.tsx";
import "./style.css";
import "./reader-ios.css";

type Placement = { top: number; hidden?: boolean; rise?: boolean; replyTo?: string } & (
  | { row: ReaderRow }
  | { id: string }
);
let visible = new Map<string, ReaderRow>();
const Row = memo(function Row({
  row,
  scale,
  firstReply,
}: {
  row: ReaderRow;
  scale: number;
  firstReply: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: CSS zoom changes the viewport size without changing the observed content box.
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    let last = -1;
    const measure = () => {
      const height = Math.ceil(node.getBoundingClientRect().height);
      if (height === last) return;
      last = height;
      post("height", { id: row.id, height });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    measure();
    return () => observer.disconnect();
  }, [row.id, scale]);

  return (
    <div ref={ref}>
      <MobileRow row={row} firstReply={firstReply} />
    </div>
  );
});

// Observe touches without consuming WebKit selection or UIKit scrolling.
let press: { x: number; y: number; timer: number } | undefined;
let hint: HTMLElement | undefined;
let dismissTimer: number | undefined;
function cancelPress() {
  window.clearTimeout(press?.timer);
  press = undefined;
}
function dismissHint() {
  window.clearTimeout(dismissTimer);
  hint?.remove();
  hint = undefined;
}
document.addEventListener(
  "touchstart",
  (event) => {
    cancelPress();
    dismissHint();
    const target = event.target;
    const touch = event.touches[0];
    if (event.touches.length !== 1 || !touch || !(target instanceof Element)) return;
    if (target.closest("button, a, input, [role=button], img")) return;
    const node = target.closest(".userBubble")?.closest<HTMLElement>("[data-user-row]");
    const row = visible.get(node?.dataset.userRow ?? "");
    if (!node || !row?.user) return;
    const date = row.timestamp;
    const label = date !== undefined && Number.isFinite(date) ? formatAbsoluteTime(date) : "";
    const text = [row.steered && "引导", label].filter(Boolean).join(" · ");
    if (!text) return;
    const { clientX: x, clientY: y } = touch;
    const timer = window.setTimeout(() => {
      press = undefined;
      if (!node.isConnected || node.style.visibility === "hidden") return;
      const zoom = Number(document.body.style.zoom) || 1;
      const top = (y - node.getBoundingClientRect().top) / zoom;
      // Keep the hint outside the measured row body so it never changes scroll position.
      hint = document.createElement("div");
      hint.className = "timestampTooltipCard timestampTooltipDate readerTimestamp";
      hint.setAttribute("role", "status");
      hint.textContent = text;
      hint.style.top = `${Math.max(-node.offsetTop + 4, top - 64)}px`;
      node.append(hint);
      dismissTimer = window.setTimeout(dismissHint, 2500);
    }, 400);
    press = { x, y, timer };
  },
  { passive: true },
);
document.addEventListener(
  "touchmove",
  (event) => {
    const touch = event.touches[0];
    if (press && (!touch || Math.hypot(touch.clientX - press.x, touch.clientY - press.y) > 10))
      cancelPress();
  },
  { passive: true },
);
document.addEventListener("touchend", cancelPress);
document.addEventListener("touchcancel", cancelPress);

function AfterPlacement({ replyTo }: { replyTo: string | undefined }) {
  // Release UIKit's reading anchor only once React commits the visible reply.
  useLayoutEffect(() => {
    if (replyTo) post("replyVisible", replyTo);
  }, [replyTo]);
  useLayoutEffect(() => {
    refreshImageWindow();
    window.dispatchEvent(new Event("readerPlacement"));
  });
  return null;
}

const root = createRoot(document.querySelector("main") as HTMLElement);
Object.assign(window, {
  setImageWindow,
  renderRows(placements: Placement[], theme: string, scale: number) {
    if (document.documentElement.dataset.theme !== theme) {
      document.documentElement.dataset.theme = theme;
    }
    const zoom = String(scale);
    if (document.body.style.zoom !== zoom) {
      document.body.style.zoom = zoom;
    }
    const next = new Map<string, ReaderRow>();
    root.render(
      <>
        {placements.map((placement) => {
          const row = "row" in placement ? placement.row : visible.get(placement.id);
          if (!row) return null;
          next.set(row.id, row);
          return (
            <div
              className={placement.rise ? "readerRow readerRise" : "readerRow"}
              key={row.id}
              data-user-row={row.user ? row.id : undefined}
              style={{
                top: placement.top / scale,
                visibility: placement.hidden ? "hidden" : undefined,
              }}
            >
              <Row row={row} scale={scale} firstReply={!!placement.replyTo} />
            </div>
          );
        })}
        <AfterPlacement replyTo={placements.find((placement) => placement.replyTo)?.replyTo} />
      </>,
    );
    visible = next;
  },
});
document.addEventListener("selectionchange", () =>
  post("selection", !document.getSelection()?.isCollapsed),
);
