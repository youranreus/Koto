import { useRef, useState } from "react";

export interface ResizeSashProps {
  label: string;
  value: number;
  min: number;
  max: number;
  reverse?: boolean | undefined;
  side?: "left" | "right" | undefined;
  className?: string | undefined;
  onResize: (nextWidth: number) => void;
}

export function ResizeSash({
  label,
  value,
  min,
  max,
  reverse = false,
  side = "left",
  className = "",
  onResize,
}: ResizeSashProps) {
  const origin = useRef({ x: 0, width: value });
  const [resizing, setResizing] = useState(false);

  return (
    <div
      className={`wbSashWrap is-${side} ${className}`}
      data-resizing={resizing ? "true" : undefined}
    >
      <span className="wbSashLine" aria-hidden="true" />
      <input
        className="wbSashInput divider"
        type="range"
        aria-label={label}
        value={value}
        min={min}
        max={max}
        onChange={(e) => onResize(e.target.valueAsNumber)}
        onPointerDown={(e) => {
          e.preventDefault();
          origin.current = { x: e.clientX, width: value };
          setResizing(true);
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
          const delta = e.clientX - origin.current.x;
          onResize(Math.max(min, Math.min(max, origin.current.width + (reverse ? -delta : delta))));
        }}
        onPointerUp={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
          }
          setResizing(false);
        }}
        onPointerCancel={() => setResizing(false)}
      />
    </div>
  );
}
