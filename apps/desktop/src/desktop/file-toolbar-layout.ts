import { useLayoutEffect, useRef, useState } from "react";

const initial = { hidden: 0, foldPreview: false, foldFind: false };

// Measure the natural size of each whole segment. Folded controls stay measurable
// outside the flex flow so that expanding the panel reverses the same decisions.
export function useFileToolbarLayout(path: string, hasPreview: boolean) {
  const toolbar = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState(initial);
  useLayoutEffect(() => {
    const root = toolbar.current;
    const trail = root?.querySelector<HTMLElement>(".wbBreadcrumb");
    if (!root || !trail || !path) {
      setLayout(initial);
      return;
    }
    const folders = Array.from(trail.querySelectorAll<HTMLElement>("[data-folder]"));
    const overflow = trail.querySelector<HTMLElement>("[data-ancestors]");
    const filename = trail.querySelector<HTMLElement>("[data-filename]");
    const preview = root.querySelector<HTMLElement>("[data-preview-action]");
    const find = root.querySelector<HTMLElement>("[data-find-action]");
    const actions = find?.parentElement;
    if (!filename || !find || !actions) return;
    const measure = () => {
      const gap = Number.parseFloat(getComputedStyle(actions).columnGap) || 0;
      const width = (element: HTMLElement) => element.getBoundingClientRect().width;
      const cost = (element: HTMLElement) => width(element) + gap;
      // Start from the space the trail would have with every action visible.
      let available = width(trail);
      if (find.hasAttribute("data-folded")) available -= cost(find);
      if (preview?.hasAttribute("data-folded")) available -= cost(preview);
      const widths = folders.map(width);
      const total = widths.reduce((sum, w) => sum + w, 0);
      const name = width(filename);
      const more = overflow ? width(overflow) : 0;
      const minimum = name + Math.min(total, more);
      const foldPreview = hasPreview && !!preview && available < minimum;
      if (foldPreview && preview) available += cost(preview);
      const foldFind = available < minimum;
      if (foldFind) available += cost(find);

      let hidden = 0;
      if (total > more && name + total > available) {
        hidden = widths.length;
        let remaining = available - name - more;
        for (const w of widths.reverse()) {
          if (w > remaining) break;
          remaining -= w;
          hidden--;
        }
      }
      setLayout((prev) =>
        prev.hidden === hidden && prev.foldPreview === foldPreview && prev.foldFind === foldFind
          ? prev
          : { hidden, foldPreview, foldFind },
      );
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    for (const node of [trail, filename, preview, find, overflow, ...folders]) {
      if (node) observer.observe(node);
    }
    return () => observer.disconnect();
  }, [path, hasPreview]);
  return { toolbar, ...layout };
}
