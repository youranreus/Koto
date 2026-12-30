import { type RefObject, useCallback, useEffect, useRef } from "react";

type Point = { x: number; y: number };
type Branch = "model" | "effort" | "context" | "fast";

function approaching(origin: Point, current: Point, parent: DOMRect, child: DOMRect) {
  const left = child.left < parent.left;
  const edge = left ? child.right : child.left;
  const distance = left ? current.x - parent.left : parent.right - current.x;
  if (distance > Math.min(90, Math.max(56, parent.width * 0.43))) return false;
  const progress = (current.x - origin.x) / (edge - origin.x);
  if (!(progress > 0 && progress <= 1)) return false;
  const projected = origin.y + (current.y - origin.y) / progress;
  return projected >= child.top && projected <= child.bottom;
}

export function useCascadeHover(
  root: RefObject<HTMLElement | null>,
  open: boolean,
  change: (branch: Branch | "none") => void,
) {
  const timer = useRef<number | undefined>(undefined);
  const previous = useRef<Point | undefined>(undefined);
  const current = useRef<Point | undefined>(undefined);
  const cancel = useCallback(() => {
    window.clearTimeout(timer.current);
    timer.current = undefined;
  }, []);
  useEffect(() => {
    if (!open) return;
    const track = (event: PointerEvent) => {
      if (event.pointerType !== "mouse") return;
      previous.current = current.current;
      current.current = { x: event.clientX, y: event.clientY };
    };
    document.addEventListener("pointermove", track, true);
    return () => {
      document.removeEventListener("pointermove", track, true);
      cancel();
      previous.current = current.current = undefined;
    };
  }, [open, cancel]);
  function enter(branch: Branch) {
    cancel();
    const started = performance.now();
    const origin = previous.current ?? current.current;
    const check = () => {
      const parent = root.current?.querySelector(".rootPanel");
      const child = parent?.querySelector<HTMLElement>("[data-cascade-submenu]");
      if (!parent || child?.dataset.cascadeSubmenu === branch) return;
      const elapsed = performance.now() - started;
      if (
        child &&
        origin &&
        current.current &&
        elapsed < 1200 &&
        approaching(
          origin,
          current.current,
          parent.getBoundingClientRect(),
          child.getBoundingClientRect(),
        )
      ) {
        timer.current = window.setTimeout(check, Math.min(80, 1200 - elapsed));
        return;
      }
      change(branch);
    };
    timer.current = window.setTimeout(check, 220);
  }
  function leave() {
    cancel();
    timer.current = window.setTimeout(() => {
      if (!root.current?.querySelector(".subPanel:focus-within")) change("none");
    }, 360);
  }
  return { enter, leave, cancel };
}
