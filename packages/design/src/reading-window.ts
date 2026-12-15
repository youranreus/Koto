import { defaultRangeExtractor, type Range, useVirtualizer } from "@tanstack/react-virtual";
import {
  type ClipboardEvent,
  type PointerEvent,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { selectedSource } from "./selection.ts";
import type { TranscriptRow } from "./transcript.tsx";

type RetainedRow = { row: TranscriptRow; index: number };
export function useReadingWindow(incoming: readonly TranscriptRow[]) {
  const ref = useRef<HTMLElement>(null);
  const [near, setNear] = useState(true);
  const [drag, setDrag] = useState<string>();
  const [selection, setSelection] = useState(new Map<string, RetainedRow>());
  const rows = useMemo(() => {
    if (!selection.size) return incoming;
    // Streaming fragments may be replaced by a single final reply. Keep the
    // selected DOM nodes, but never revive obsolete approvals or action buttons.
    const retained = new Map(selection);
    const result = incoming.map((row) => {
      const snapshot = retained.get(row.id);
      retained.delete(row.id);
      return snapshot ? { ...row, text: snapshot.row.text } : row;
    });
    for (const { row, index } of retained.values()) result.splice(index, 0, row);
    return result;
  }, [incoming, selection]);
  const follow = near && !drag && !selection.size;
  const long = rows.length > 48;
  // Keep the entire path from the start of a drag to the active viewport mounted.
  // Once released only the selection and normal overscan need to stay mounted.
  const extract = useCallback(
    (range: Range) => {
      if (!drag && !selection.size) return defaultRangeExtractor(range);
      const origin = drag ? rows.findIndex((row) => row.id === drag) : -1;
      const visible = new Set(defaultRangeExtractor(range));
      if (origin >= 0) {
        for (let i = Math.min(origin, range.startIndex); i <= Math.max(range.endIndex, origin); i++)
          visible.add(i);
      }
      for (const [index, row] of rows.entries()) if (selection.has(row.id)) visible.add(index);
      return Array.from(visible).sort((a, b) => a - b);
    },
    [drag, selection, rows],
  );
  const list = useVirtualizer<HTMLElement, HTMLDivElement, string>({
    count: rows.length,
    getScrollElement: () => ref.current,
    getItemKey: useCallback((index: number) => rows[index]?.id ?? String(index), [rows]),
    estimateSize: () => 84,
    overscan: 6,
    anchorTo: "end",
    scrollEndThreshold: follow ? 28 : -1,
    followOnAppend: follow,
    rangeExtractor: extract,
  });
  // Keep the first fully visible message fixed. A single message spanning
  // the entire viewport instead anchors itself as its tail streams in.
  list.shouldAdjustScrollPositionOnItemSizeChange = (item, _, instance) => {
    const top = instance.scrollOffset ?? 0;
    return item.start < top && item.end <= top + (instance.scrollRect?.height ?? 0);
  };
  const size = list.getTotalSize();
  useLayoutEffect(() => {
    const viewport = ref.current;
    if (!viewport || !follow) return;
    viewport.scrollTop = Math.max(size, viewport.scrollHeight);
  }, [follow, size]);
  useLayoutEffect(() => {
    const viewport = ref.current;
    if (!viewport) return;
    function capture() {
      const active = document.getSelection();
      const indices: number[] = [];
      if (active && !active.isCollapsed) {
        viewport?.querySelectorAll<HTMLElement>("[data-message-id]").forEach((node) => {
          if (active.containsNode(node, true)) indices.push(Number(node.dataset.index));
        });
      }
      setSelection((previous) => {
        const next = new Map<string, RetainedRow>();
        for (const index of indices) {
          const row = rows[index];
          if (row) next.set(row.id, { index, row: { id: row.id, kind: row.kind, text: row.text } });
        }
        return previous.size === next.size &&
          Array.from(next).every(([key, value]) => previous.get(key)?.index === value.index)
          ? previous
          : next;
      });
    }
    function finish() {
      capture();
      setDrag(undefined);
    }
    document.addEventListener("selectionchange", capture);
    document.addEventListener("pointerup", finish);
    document.addEventListener("pointercancel", finish);
    return () => {
      document.removeEventListener("selectionchange", capture);
      document.removeEventListener("pointerup", finish);
      document.removeEventListener("pointercancel", finish);
    };
  }, [rows]);
  function onPointerDown(event: PointerEvent) {
    if (
      event.button !== 0 ||
      !(event.target instanceof Element) ||
      event.target.closest("button,input,textarea")
    )
      return;
    setDrag(event.target.closest<HTMLElement>("[data-message-id]")?.dataset.messageId);
  }
  function onCopy(event: ClipboardEvent) {
    const active = document.getSelection();
    if (
      !active ||
      active.isCollapsed ||
      !ref.current?.contains(active.anchorNode) ||
      !ref.current.contains(active.focusNode)
    )
      return;
    const range = active.getRangeAt(0);
    const parts: string[] = [];
    for (const node of ref.current.querySelectorAll<HTMLElement>("[data-message-id]")) {
      const body = node.querySelector("[data-body]");
      const row = rows[Number(node.dataset.index)];
      if (!body || !row) continue;
      const part = selectedSource(row.text, body, range);
      if (part) parts.push(part);
    }
    event.clipboardData.setData("text/plain", parts.length ? parts.join("\n") : active.toString());
    event.preventDefault();
  }
  const positions = long ? list.getVirtualItems() : rows.map((_, index) => ({ index, start: 0 }));
  const onScroll = () => {
    const viewport = ref.current;
    if (!viewport) return;
    const gap = viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop;
    setNear(gap < 28);
  };
  function back() {
    if (selection.size) document.getSelection()?.removeAllRanges();
    setNear(true);
  }
  return {
    ref,
    follow,
    selection,
    rows,
    positions,
    onScroll,
    onPointerDown,
    onCopy,
    back,
    size: long ? size : undefined,
    measure: list.measureElement,
  };
}
