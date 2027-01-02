import type { FileLocation } from "./file-access.ts";
import type { FileTab, WorkspaceLayout } from "./layout.ts";

export const TAB_HISTORY_LIMIT = 100;

export function isTerminalTab(id: string): boolean {
  return id.startsWith("terminal:");
}

export function navigate(tab: FileTab | undefined, location: FileLocation): FileTab {
  if (!tab) return { id: `file:${crypto.randomUUID()}`, history: [location], index: 0 };
  // At the history cap, neither the index nor the path changes on a same-file jump.
  const visit = (tab.history[tab.index]?.visit ?? 0) + 1;
  const history = [...tab.history.slice(0, tab.index + 1), { ...location, visit }].slice(
    -TAB_HISTORY_LIMIT,
  );
  return { ...tab, history, index: history.length - 1 };
}

export function closedFiles(layout: WorkspaceLayout): WorkspaceLayout {
  const pinned = layout.pinned.filter((id) => !id.startsWith("file:") && id !== "files");
  const selected =
    layout.selected && pinned.includes(layout.selected) ? layout.selected : (pinned[0] ?? null);
  return {
    ...layout,
    pinned,
    selected,
    files: [],
  };
}

export function pinnedMetadata(layout: WorkspaceLayout, tab?: FileTab): WorkspaceLayout {
  const files = (layout.files ?? []).filter(
    (file) => file.id !== tab?.id && layout.pinned.includes(file.id),
  );
  if (tab && layout.pinned.includes(tab.id)) files.push(tab);
  const { childTitles, ...rest } = layout;
  const titles = Object.entries(childTitles ?? {}).filter(([id]) => layout.pinned.includes(id));
  return { ...rest, files, ...(titles.length ? { childTitles: Object.fromEntries(titles) } : {}) };
}

export function closeTab(layout: WorkspaceLayout, id: string): WorkspaceLayout {
  const index = layout.pinned.indexOf(id);
  if (index === -1) return layout;
  const pinned = layout.pinned.filter((item) => item !== id);
  // Closing the active tab selects right neighbor first; if none, selects left neighbor.
  const selected =
    id === layout.selected ? (pinned[Math.min(pinned.length - 1, index)] ?? null) : layout.selected;
  return pinnedMetadata({ ...layout, pinned, selected });
}

export function closeOtherTabs(layout: WorkspaceLayout, keepId: string): WorkspaceLayout {
  const pinned = layout.pinned.filter((id) => id === keepId || isTerminalTab(id));
  const selected =
    layout.selected && pinned.includes(layout.selected)
      ? layout.selected
      : pinned.includes(keepId)
        ? keepId
        : (pinned[0] ?? null);
  return pinnedMetadata({ ...layout, pinned, selected });
}

export function closeRightTabs(layout: WorkspaceLayout, pivotId: string): WorkspaceLayout {
  const index = layout.pinned.indexOf(pivotId);
  if (index === -1) return layout;
  const pinned = layout.pinned.filter((id, i) => i <= index || isTerminalTab(id));
  const selected =
    layout.selected && pinned.includes(layout.selected)
      ? layout.selected
      : pinned.includes(pivotId)
        ? pivotId
        : (pinned[pinned.length - 1] ?? null);
  return pinnedMetadata({ ...layout, pinned, selected });
}

export function closeAllTabs(layout: WorkspaceLayout): WorkspaceLayout {
  const pinned = layout.pinned.filter((id) => isTerminalTab(id));
  const selected =
    layout.selected && pinned.includes(layout.selected) ? layout.selected : (pinned[0] ?? null);
  return pinnedMetadata({ ...layout, pinned, selected });
}

export function reorderTabs(
  layout: WorkspaceLayout,
  fromId: string,
  toId: string,
  ephemeralTab?: FileTab,
): WorkspaceLayout {
  if (fromId === toId) return layout;
  const toIndex = layout.pinned.indexOf(toId);
  if (toIndex === -1) return layout;
  const fromIndex = layout.pinned.indexOf(fromId);
  const next = [...layout.pinned];
  if (fromIndex === -1) {
    // Dragging an ephemeral tab into the tab order automatically pins it.
    next.splice(toIndex, 0, fromId);
    return pinnedMetadata({ ...layout, pinned: next, selected: fromId }, ephemeralTab);
  }
  const [item] = next.splice(fromIndex, 1);
  if (!item) return layout;
  next.splice(toIndex, 0, item);
  return { ...layout, pinned: next };
}
