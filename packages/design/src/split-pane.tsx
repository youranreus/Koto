import { type ReactNode, useId, useLayoutEffect, useRef, useState } from "react";
import styles from "./split-pane.module.css";

export interface PaneState {
  size: number;
  mode: "split" | "collapsed" | "maximized";
}

interface PaneProps {
  label: string;
  side: "left" | "right" | "top" | "bottom";
  value: PaneState;
  onChange: (value: PaneState) => void;
  minSize?: number;
  maxSize?: number;
  minMain?: number;
  children: ReactNode;
  panel: ReactNode;
}

export function SplitPane({
  label,
  side,
  value,
  onChange,
  minSize = 120,
  minMain = 160,
  maxSize = Infinity,
  children,
  panel,
}: PaneProps) {
  const wrapper = useRef<HTMLDivElement>(null);
  const id = useId();
  const [extent, setExtent] = useState(0);
  const horizontal = side === "left" || side === "right";
  const before = side === "left" || side === "top";
  const direction = before ? 1 : -1;
  useLayoutEffect(() => {
    const node = wrapper.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const measure = () => setExtent(horizontal ? node.clientWidth : node.clientHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [horizontal]);
  // Shrink both minima proportionally on narrow windows. Keep the preferred size for restoration.
  const minimum = Math.min(
    minSize,
    Math.floor((extent * minSize) / Math.max(1, minSize + minMain)),
  );
  const maximum = Math.max(minimum, Math.min(maxSize, extent - minMain));
  const clamp = (size: number) => Math.round(Math.min(maximum, Math.max(minimum, size)));
  const size = clamp(value.size);
  const resize = (next: number) => onChange({ mode: "split", size: clamp(next) });
  const drag = useRef<{ id: number; offset: number; origin: number } | null>(null);
  return (
    <div
      className={styles.root}
      ref={wrapper}
      data-direction={horizontal ? "row" : "column"}
      data-side={side}
    >
      <div className={styles.main} hidden={value.mode === "maximized"}>
        {children}
      </div>
      {value.mode === "split" && (
        // biome-ignore lint/a11y/useSemanticElements: A focusable, adjustable separator is a widget rather than a thematic break.
        <div
          role="separator"
          aria-controls={id}
          aria-label={label}
          aria-orientation={horizontal ? "vertical" : "horizontal"}
          aria-valuemin={minimum}
          aria-valuemax={maximum}
          aria-valuenow={size}
          tabIndex={0}
          className={styles.handle}
          onPointerDown={(e) => {
            if (e.button !== 0 || !e.isPrimary) return;
            e.preventDefault();
            e.currentTarget.setPointerCapture(e.pointerId);
            drag.current = {
              id: e.pointerId,
              offset: horizontal ? e.clientX : e.clientY,
              origin: size,
            };
          }}
          onLostPointerCapture={() => {
            drag.current = null;
          }}
          onPointerMove={(e) => {
            const start = drag.current;
            if (
              !start ||
              start.id !== e.pointerId ||
              !e.currentTarget.hasPointerCapture(e.pointerId)
            )
              return;
            resize(
              start.origin + direction * ((horizontal ? e.clientX : e.clientY) - start.offset),
            );
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.altKey || e.metaKey || e.ctrlKey) return;
            if (e.key === "Home") resize(minimum);
            else if (e.key === "End") resize(maximum);
            else if (e.key === (horizontal ? "ArrowLeft" : "ArrowUp"))
              resize(size - direction * 10);
            else if (e.key === (horizontal ? "ArrowRight" : "ArrowDown"))
              resize(size + direction * 10);
            else return;
            e.preventDefault();
          }}
        />
      )}
      <section
        id={id}
        className={styles.panel}
        aria-label={label}
        hidden={value.mode === "collapsed"}
        style={{ flexBasis: value.mode === "maximized" ? "100%" : size }}
      >
        {panel}
      </section>
    </div>
  );
}
