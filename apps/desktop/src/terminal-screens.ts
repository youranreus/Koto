import type { TerminalItem, TerminalLayout } from "@koto/client-core";

export type ScreenGroup = { sessionId: string; scope: string; items: TerminalItem[] };
const maxBackgroundScreens = 4;

// Store only routing metadata. Eviction disposes the renderer, never the PTY.
export class TerminalScreens {
  private groups: ScreenGroup[] = [];
  clear() {
    this.groups = [];
  }
  has(sessionId: string) {
    return this.groups.some((group) => group.sessionId === sessionId);
  }
  scope(sessionId: string, id: string) {
    return this.groups.find(
      (group) => group.sessionId === sessionId && group.items.some((item) => item.id === id),
    )?.scope;
  }
  visit(
    sessionId: string | undefined,
    scope: string | undefined,
    list: (sessionId: string) => TerminalLayout,
  ) {
    const background: ScreenGroup[] = [];
    let remaining = maxBackgroundScreens;
    for (const group of this.groups) {
      if (!remaining) break;
      if (group.sessionId === sessionId) continue;
      const live = new Map(
        list(group.sessionId)
          .items.filter((item) => item.status === "live")
          .map((item) => [item.id, item]),
      );
      const items = group.items.flatMap((item) => live.get(item.id) ?? []).slice(0, remaining);
      if (items.length) background.push({ ...group, items });
      remaining -= items.length;
    }
    this.groups = [...background];
    if (sessionId && scope) {
      const { items, activeId } = list(sessionId);
      if (items.length)
        this.groups.unshift({
          sessionId,
          scope,
          items: [...items].sort((a, b) => Number(b.id === activeId) - Number(a.id === activeId)),
        });
    }
    return background;
  }
}
