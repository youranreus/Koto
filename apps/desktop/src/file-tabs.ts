import type { FileLocation } from "./file-access.ts";
import type { FileTab, WorkspaceLayout } from "./layout.ts";

export function navigate(tab: FileTab | undefined, location: FileLocation): FileTab {
  if (!tab) return { id: `file:${crypto.randomUUID()}`, history: [location], index: 0 };
  // At the history cap, neither the index nor the path changes on a same-file jump.
  const visit = (tab.history[tab.index]?.visit ?? 0) + 1;
  const history = [...tab.history.slice(0, tab.index + 1), { ...location, visit }].slice(-64);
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
    right: selected ? layout.right : { ...layout.right, mode: "collapsed" },
  };
}
export function pinnedMetadata(layout: WorkspaceLayout, tab?: FileTab): WorkspaceLayout {
  const files = (layout.files ?? []).filter(
    (file) => file.id !== tab?.id && layout.pinned.includes(file.id),
  );
  if (tab && layout.pinned.includes(tab.id)) files.push(tab);
  return { ...layout, files };
}
