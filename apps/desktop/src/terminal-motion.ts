import type { IMarker, Terminal } from "@xterm/xterm";

// Only the paint layer moves. The emulator, selection and PTY always agree on
// the number of rows. Keep a small strip of outgoing rows to fill the top edge.
export function terminalMotion(term: Terminal, host: HTMLElement, active: () => boolean) {
  const rows = host.querySelector<HTMLElement>(".xterm-rows");
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  let previous: Node[] = [];
  let anchor: IMarker | undefined;
  let lag = 0,
    frame = 0,
    settle = 0,
    height = 0;
  let manual = false;
  const strip = document.createElement("div");
  strip.setAttribute("aria-hidden", "true");
  strip.style.cssText =
    "position:absolute;bottom:100%;left:0;right:0;pointer-events:none;user-select:none";
  const enabled = () =>
    rows &&
    active() &&
    !reduced.matches &&
    term.buffer.active.type === "normal" &&
    term.modes.mouseTrackingMode === "none" &&
    !term.hasSelection();
  function paint() {
    if (rows) rows.style.transform = lag ? `translateY(${lag}px)` : "";
  }
  function stop() {
    cancelAnimationFrame(frame);
    clearTimeout(settle);
    manual = false;
    lag = 0;
    paint();
    strip.remove();
  }
  function reset() {
    stop();
    anchor?.dispose();
    anchor = undefined;
    previous = [];
    height = 0;
  }
  function glide() {
    cancelAnimationFrame(frame);
    const start = performance.now(),
      from = lag;
    function tick(now: number) {
      const progress = Math.min(1, Math.max(0, (now - start) / 130));
      lag = from * (1 - progress) ** 3;
      paint();
      if (progress < 1) frame = requestAnimationFrame(tick);
      else stop();
    }
    paint();
    frame = requestAnimationFrame(tick);
  }
  function render() {
    if (!rows || !enabled()) {
      reset();
      return;
    }
    const buffer = term.buffer.active;
    height ||= rows.firstElementChild?.getBoundingClientRect().height ?? 0;
    if (!height) return;
    const top = buffer.viewportY;
    const delta = anchor && !anchor.isDisposed ? top - anchor.line : 0;
    if (!manual && delta > 0 && delta <= 3 && top === buffer.baseY && previous.length >= delta) {
      strip.append(...previous.slice(0, delta));
      while (strip.childNodes.length > 3) strip.firstChild?.remove();
      rows.appendChild(strip);
      lag = Math.min(height * 3, lag + height * delta);
      glide();
    } else if (!manual && delta !== 0) stop();
    anchor?.dispose();
    anchor = term.registerMarker(top - buffer.baseY - buffer.cursorY);
    if (!manual && (delta !== 0 || !previous.length || top === 0))
      previous = Array.from(rows.children)
        .slice(0, 3)
        .map((row) => row.cloneNode(true));
  }
  function wheel(e: WheelEvent) {
    height ||= rows?.firstElementChild?.getBoundingClientRect().height ?? 0;
    if (!enabled() || !height || !rows || e.ctrlKey || e.metaKey || e.shiftKey || !e.deltaY) return;
    e.preventDefault();
    e.stopPropagation();
    cancelAnimationFrame(frame);
    clearTimeout(settle);
    manual = true;
    const b = term.buffer.active;
    const delta =
      e.deltaY * (e.deltaMode === 1 ? height : e.deltaMode === 2 ? height * term.rows : 1);
    // Keep the fractional part above the current viewport. This also works
    // when a single trackpad event spans several rows.
    const target = Math.max(0, Math.min(b.baseY, b.viewportY + (delta - lag) / height));
    const top = Math.ceil(target);
    if (top !== b.viewportY) term.scrollLines(top - b.viewportY);
    lag = (top - target) * height;
    const line = rows.firstElementChild?.cloneNode(false) as HTMLElement | undefined;
    if (line) {
      line.textContent = top ? (b.getLine(top - 1)?.translateToString(true) ?? "") : "";
      strip.replaceChildren(line);
      rows.appendChild(strip);
    }
    paint();
    settle = window.setTimeout(() => {
      if (lag > height / 2 && b.viewportY > 0) {
        term.scrollLines(-1);
        lag -= height;
        strip.remove();
      }
      glide();
    }, 90);
  }
  const listener = term.onRender(render);
  host.addEventListener("wheel", wheel, { capture: true, passive: false });
  host.addEventListener("pointerdown", stop, true);
  host.addEventListener("keydown", stop, true);
  reduced.addEventListener("change", reset);
  return {
    reset,
    dispose() {
      reset();
      listener.dispose();
      host.removeEventListener("wheel", wheel, true);
      host.removeEventListener("pointerdown", stop, true);
      host.removeEventListener("keydown", stop, true);
      reduced.removeEventListener("change", reset);
    },
  };
}
