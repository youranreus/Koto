import { memo, useLayoutEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import { MobileRow, post, type ReaderRow } from "./mobile-reading.tsx";
import "./style.css";
import "./reader-ios.css";

type Placement = { top: number; hidden?: boolean } & ({ row: ReaderRow } | { id: string });
let visible = new Map<string, ReaderRow>();
const Row = memo(function Row({ row }: { row: ReaderRow }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const observer = new ResizeObserver(() =>
      post("height", { id: row.id, height: Math.ceil(node.getBoundingClientRect().height) }),
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [row.id]);
  return (
    <div ref={ref}>
      <MobileRow row={row} />
    </div>
  );
});

const root = createRoot(document.querySelector("main") as HTMLElement);
Object.assign(window, {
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
      placements.map((placement) => {
        const row = "row" in placement ? placement.row : visible.get(placement.id);
        if (!row) return null;
        next.set(row.id, row);
        return (
          <div
            className="readerRow"
            key={row.id}
            style={{
              top: placement.top / scale,
              visibility: placement.hidden ? "hidden" : undefined,
            }}
          >
            <Row row={row} />
          </div>
        );
      }),
    );
    visible = next;
  },
});
document.addEventListener("selectionchange", () =>
  post("selection", !document.getSelection()?.isCollapsed),
);
