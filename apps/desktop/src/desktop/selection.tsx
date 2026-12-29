import { skillDisplayName } from "@koto/design";
import { expandSelections, quoteToken } from "@koto/protocol/message-quote";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { selectionAnchor, useQuoteTarget } from "./quote-navigation.tsx";
import type { HistoryPagingControls } from "./use-history-auto-load.tsx";

export function formatInlineQuoteToken(
  source: string,
  id: string,
  rawText: string,
  skillLabels: ReadonlyMap<string, string>,
): string {
  const cleaned = rawText
    .replaceAll(/\[((?:\\.|[^\]\\\r\n])+)\]\([^)\r\n]+\)/gu, (_, label: string) =>
      label.replaceAll("\\]", "]"),
    )
    .replaceAll(
      /(^|[^A-Za-z0-9_])\$([A-Za-z0-9][A-Za-z0-9._:-]*)/g,
      (_, prefix: string, name: string) =>
        `${prefix}${skillLabels.get(name) ?? skillDisplayName(name)}`,
    )
    .replaceAll(/\s+/g, " ")
    .trim();
  return quoteToken(source, expandSelections(rawText), { message: id }, cleaned || rawText);
}

type SelectionAction = { label: string; insert: (token: string) => void };
export function SelectionTools({
  source,
  actions,
  side = false,
  paging,
}: {
  source: string;
  actions: SelectionAction[];
  side?: boolean;
  paging?: HistoryPagingControls | undefined;
}) {
  useQuoteTarget(source, side, paging);
  const [selection, set] = useState<{ token: string; x: number; y: number; host: Element } | null>(
    null,
  );
  const toolbar = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = toolbar.current;
    if (!el || !selection) return;
    el.style.left = Math.max(8, Math.min(selection.x, innerWidth - el.offsetWidth - 8)) + "px";
  }, [selection]);
  useEffect(() => {
    let dragging = false;
    function start(event: PointerEvent) {
      if (event.button !== 0 || toolbar.current?.contains(event.target as Node)) return;
      dragging = true;
      set(null);
    }
    function finish(event: PointerEvent) {
      if (!dragging) return;
      dragging = false;
      read(event);
    }
    function cancel() {
      dragging = false;
      set(null);
    }
    function read(event: Event) {
      if (dragging) return;
      const s = window.getSelection();
      const range = s?.rangeCount ? s.getRangeAt(0) : null;
      const node = range?.commonAncestorContainer;
      const el = node instanceof Element ? node : node?.parentElement;
      const region = el?.closest<HTMLElement>(".codingTranscript,[data-child-thread]");
      const text = s?.toString();
      if (!range || !region || !!region.closest("[data-side-chat]") !== side || !text?.trim()) {
        set(null);
        return;
      }
      const rect =
        Array.from(range.getClientRects()).find((r) => r.width > 0) ??
        range.getBoundingClientRect();
      if (
        event instanceof MouseEvent &&
        event.type === "contextmenu" &&
        region.contains(event.target as Node)
      ) {
        event.preventDefault();
        event.stopPropagation();
      }
      const thread = region.dataset.childThread;
      const token = quoteToken(
        thread ? JSON.stringify([source, thread]) : source,
        text,
        selectionAnchor(region, range),
      );
      set({
        token,
        host: region.closest(".childDialog") ?? document.body,
        x: rect.left,
        y: rect.top > 46 ? rect.top - 42 : Math.min(innerHeight - 40, rect.bottom + 6),
      });
    }
    window.addEventListener("pointerdown", start, true);
    window.addEventListener("pointerup", finish, true);
    window.addEventListener("pointercancel", cancel, true);
    window.addEventListener("resize", read, true);
    window.addEventListener("blur", cancel);
    document.addEventListener("selectionchange", read);
    document.addEventListener("contextmenu", read, true);
    window.addEventListener("scroll", read, true);
    return () => {
      window.removeEventListener("pointerdown", start, true);
      window.removeEventListener("pointerup", finish, true);
      window.removeEventListener("pointercancel", cancel, true);
      window.removeEventListener("resize", read, true);
      window.removeEventListener("blur", cancel);
      document.removeEventListener("selectionchange", read);
      document.removeEventListener("contextmenu", read, true);
      window.removeEventListener("scroll", read, true);
    };
  }, [source, side]);
  if (!selection) return null;
  return createPortal(
    <div
      ref={toolbar}
      role="toolbar"
      aria-label="选区操作"
      className="selectionTools"
      style={{ top: selection.y, width: "max-content" }}
      onMouseDown={(e) => e.preventDefault()}
    >
      {actions.map(({ label, insert }) => (
        <button
          key={label}
          type="button"
          onClick={() => {
            window.getSelection()?.removeAllRanges();
            set(null);
            insert(selection.token);
          }}
        >
          {label}
        </button>
      ))}
    </div>,
    selection.host,
  );
}
