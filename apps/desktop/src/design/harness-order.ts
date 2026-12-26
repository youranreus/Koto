import { useMemo, useSyncExternalStore } from "react";

export const HARNESS_ORDER = ["codex", "claude", "cursor", "antigravity", "acp"] as const;

const key = "koto.harness-display-order.v1";

function subscribe(notify: () => void) {
  window.addEventListener(key, notify);
  window.addEventListener("storage", notify);
  return () => {
    window.removeEventListener(key, notify);
    window.removeEventListener("storage", notify);
  };
}

function snapshot() {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function ids(raw: string | null, items: readonly { id: string }[]) {
  let saved: string[] = [];
  try {
    const values: unknown = raw && JSON.parse(raw);
    if (Array.isArray(values)) saved = values.filter((id) => typeof id === "string");
  } catch {
    // Fall back to catalog order for a damaged preference.
  }
  return [...new Set([...saved, ...HARNESS_ORDER, ...items.map((item) => item.id)])];
}

// Presentation only. Default and fallback tool selection still use their own policy.
export function useOrderedHarnesses<T extends { id: string }>(items: readonly T[]) {
  const raw = useSyncExternalStore(subscribe, snapshot, () => null);
  return useMemo(() => {
    const order = ids(raw, items);
    return [...items].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
  }, [raw, items]);
}

export function moveHarness(items: readonly { id: string }[], from: number, to: number) {
  const order = ids(snapshot(), items);
  const visible = items.map((item) => item.id);
  const moved = visible[from];
  if (!moved || !visible[to] || from === to) return true;
  visible.splice(from, 1);
  visible.splice(to, 0, moved);
  // Preserve slots for tools missing on the currently connected machine.
  const present = new Set(visible);
  let index = 0;
  const next = order.map((id) => (present.has(id) ? visible[index++] : id));
  try {
    localStorage.setItem(key, JSON.stringify(next));
  } catch {
    return false;
  }
  window.dispatchEvent(new Event(key));
  return true;
}
