import {
  type CSSProperties,
  type PointerEvent,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { HarnessMark, toolForHarnessId } from "./harness-meta.tsx";
import { moveHarness } from "./harness-order.ts";
import type { HarnessCatalogViewItem } from "./harness-settings.tsx";

type Drag = { id: string; from: number; to: number; dx: number; step: number };

export function HarnessTabs({
  items,
  activeId,
  select,
  onSaveError,
}: {
  items: readonly HarnessCatalogViewItem[];
  activeId: string;
  select: (id: string) => void;
  onSaveError: () => void;
}) {
  const press = useRef<{ x: number; pointer: number; step: number; catalog: string } | null>(null);
  const suppressClick = useRef(false);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const catalog = JSON.stringify(items.map((item) => item.id));

  const restoreFocus = useRef<HTMLButtonElement | null>(null);
  useLayoutEffect(() => {
    restoreFocus.current?.focus({ preventScroll: true });
    restoreFocus.current = null;
  });

  useEffect(() => {
    function cancel() {
      press.current = null;
      setDrag(null);
    }
    function handleEscape(e: KeyboardEvent) {
      if (e.key !== "Escape" || !press.current) return;
      e.preventDefault();
      e.stopPropagation();
      suppressClick.current = true;
      cancel();
    }
    window.addEventListener("keydown", handleEscape, true);
    window.addEventListener("blur", cancel);
    return () => {
      window.removeEventListener("keydown", handleEscape, true);
      window.removeEventListener("blur", cancel);
    };
  }, []);

  function move(from: number, to: number) {
    const item = items[from];
    if (!item || !items[to] || from === to) return;
    if (!moveHarness(items, from, to)) return onSaveError();
    setAnnouncement(`${item.name} 已移至第 ${to + 1} 位`);
  }

  function position(e: PointerEvent<HTMLButtonElement>, from: number) {
    const start = press.current;
    const bar = e.currentTarget.parentElement;
    if (!start || start.catalog !== catalog || start.pointer !== e.pointerId || !bar) return null;
    const dx = e.clientX - start.x;
    if (!suppressClick.current && Math.abs(dx) < 5) return null;
    suppressClick.current = true;
    const box = bar.getBoundingClientRect();
    const inside =
      e.clientX >= box.left &&
      e.clientX <= box.right &&
      e.clientY >= box.top &&
      e.clientY <= box.bottom;
    const to = inside
      ? Math.min(items.length - 1, Math.max(0, Math.floor((e.clientX - box.left) / start.step)))
      : from;
    return { id: e.currentTarget.dataset.harnessTab ?? "", from, to, dx, step: start.step };
  }

  return (
    <>
      <div
        className="harnessTabBar"
        role="tablist"
        aria-label="选择编码工具"
        data-dragging={drag ? true : undefined}
        style={
          {
            "--tool-count": items.length,
            "--tool-index": items.findIndex((h) => h.id === activeId),
          } as CSSProperties
        }
      >
        {items.map((h, index) => {
          const selected = h.id === activeId;
          const lifted = drag?.id === h.id;
          const target = drag && drag.from !== drag.to && drag.to === index;
          const offset = !drag
            ? 0
            : lifted
              ? drag.dx
              : index > drag.from && index <= drag.to
                ? -drag.step
                : index < drag.from && index >= drag.to
                  ? drag.step
                  : 0;
          return (
            <button
              key={h.id}
              type="button"
              role="tab"
              aria-selected={selected}
              tabIndex={selected ? 0 : -1}
              aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight"
              title={`${h.name} · 拖动或按住 Option 并按左右方向键调整顺序`}
              className={`harnessTabBtn${selected ? " isSelected" : ""}`}
              data-harness-tab={h.id}
              data-lifted={lifted || undefined}
              data-drop={target ? (drag.from < drag.to ? "after" : "before") : undefined}
              style={{
                transform: offset ? `translate(${offset}px, ${lifted ? -6 : 0}px)` : undefined,
              }}
              onPointerDown={(e) => {
                if (e.button !== 0 || !e.isPrimary) return;
                suppressClick.current = false;
                if (items.length < 2) return;
                const bar = e.currentTarget.parentElement;
                if (!bar) return;
                const step =
                  e.currentTarget.getBoundingClientRect().width +
                  parseFloat(getComputedStyle(bar).columnGap);
                press.current = { x: e.clientX, pointer: e.pointerId, step, catalog };
                e.currentTarget.setPointerCapture(e.pointerId);
              }}
              onPointerMove={(e) => {
                if (press.current?.pointer === e.pointerId) setDrag(position(e, index));
              }}
              onPointerUp={(e) => {
                const drop = position(e, index);
                press.current = null;
                setDrag(null);
                if (drop) move(index, drop.to);
              }}
              onLostPointerCapture={() => {
                press.current = null;
                setDrag(null);
              }}
              onClick={(e) => {
                if (!e.detail || !suppressClick.current) select(h.id);
              }}
              onKeyDown={(e) => {
                const delta = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
                if (!delta) return;
                e.preventDefault();
                e.stopPropagation();
                if (e.altKey) {
                  if (!items[index + delta]) return;
                  restoreFocus.current = e.currentTarget;
                  move(index, index + delta);
                  return;
                }
                const next = (index + delta + items.length) % items.length;
                const item = items[next];
                if (item) select(item.id);
                e.currentTarget.parentElement?.querySelectorAll("button")[next]?.focus();
              }}
            >
              <HarnessMark tool={toolForHarnessId(h.id)} size={16} decorative />
              <span className="harnessTabLabel">{h.name}</span>
              {h.enabled !== false &&
                (h.status === "not_authenticated" || h.status === "error") && (
                  <span className="harnessStatusDot" aria-label="需要处理" role="img" />
                )}
            </button>
          );
        })}
      </div>
      <span className="harnessOrderAnnouncement" role="status">
        {announcement}
      </span>
    </>
  );
}
