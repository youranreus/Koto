import { useId } from "react";

const ACTIVE_LAYER_SELECTOR = '[data-koto-layer]:not([data-state="closed"])';

export function isTopLayer(id: string): boolean {
  const layers = document.querySelectorAll(ACTIVE_LAYER_SELECTOR);
  return layers[layers.length - 1]?.getAttribute("data-koto-layer") === id;
}

// Radix registers its document listener in a passive effect. During portal handoff the previous
// listener can still fire. Never let it dismiss a parent while a newer layer owns Escape.
export function useLayer(onEscape?: (event: KeyboardEvent) => void) {
  const id = useId();
  return {
    "data-koto-layer": id,
    onEscapeKeyDown(event: KeyboardEvent) {
      if (!isTopLayer(id)) {
        event.preventDefault();
        return;
      }
      onEscape?.(event);
    },
  };
}
