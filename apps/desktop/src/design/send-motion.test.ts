// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { workspace } from "./scenes.ts";
import { useSendMotion } from "./send-motion.ts";

function Reader(props: {
  w: ReturnType<typeof workspace>;
  scroll: { current: HTMLDivElement };
  caughtUp: { current: boolean };
  capture: (motion: ReturnType<typeof useSendMotion>) => void;
}) {
  const { w, scroll, caughtUp, capture } = props;
  capture(useSendMotion("mind", false, false, w, scroll, caughtUp, false, undefined));
  return null;
}

it.each([0, 80, 81])("chooses the entrance before a full-screen send at %ipx", (gap) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let resize!: () => void;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        resize = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
  const root = createRoot(document.createElement("div"));
  const el = document.createElement("div");
  el.className = "chat";
  el.innerHTML = `<div class="lane"><div data-user-message><div class="userBubble"></div></div></div>
    <div class="composerAnchor"><div class="composer"></div></div>`;
  const row = el.querySelector<HTMLElement>("[data-user-message]");
  const bubble = row?.querySelector<HTMLElement>(".userBubble");
  if (!row || !bubble) throw new Error("Missing message fixture");
  const animate = vi.fn(() => ({}));
  let height = 1000;
  Object.defineProperties(el, {
    clientHeight: { value: 500 },
    scrollHeight: { get: () => height },
  });
  el.scrollTop = 500 - gap;
  el.scrollTo = vi.fn();
  const scroll = { current: el };
  const caughtUp = { current: gap === 0 };
  const w = workspace();
  let motion!: ReturnType<typeof useSendMotion>;
  const capture = (value: ReturnType<typeof useSendMotion>) => {
    motion = value;
  };
  const render = () => root.render(createElement(Reader, { w, scroll, caughtUp, capture }));
  const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "animate");
  try {
    Object.defineProperty(HTMLElement.prototype, "animate", { configurable: true, value: animate });
    act(render);
    motion.begin();
    vi.mocked(el.scrollTo).mockClear();
    height += 120;
    w.assistantMessages = [{ id: "new", role: "user", text: "hello", timestampMs: 1 }];
    w.assistantWaiting = "working";
    act(render);
    if (gap > 80) {
      expect(el.querySelector(".sendPreview")).toBeTruthy();
      expect(el.scrollTo).not.toHaveBeenCalled();
      return;
    }
    expect(el.querySelector(".sendPreview")).toBeNull();
    expect(row.style.opacity).toBe("");
    expect(animate.mock.contexts).toEqual([bubble]);
    expect(el.scrollTo).toHaveBeenCalledWith({ top: 1120, behavior: "smooth" });
    height += 70;
    act(() => resize());
    expect(el.scrollTo).toHaveBeenLastCalledWith({ top: 1190, behavior: "smooth" });
    el.scrollTop = 690;
    motion.follow(false);
    expect(el.scrollTo).toHaveBeenLastCalledWith({ top: 690, behavior: "instant" });
    el.scrollTop = 660;
    act(() => {
      motion.onScroll(el, true);
    });
    vi.mocked(el.scrollTo).mockClear();
    height += 50;
    act(() => resize());
    expect(el.scrollTo).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
    if (original) Object.defineProperty(HTMLElement.prototype, "animate", original);
    else Reflect.deleteProperty(HTMLElement.prototype, "animate");
    vi.unstubAllGlobals();
  }
});
