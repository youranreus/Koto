import type { TerminalItem, TerminalLayout } from "@koto/client-core";
import type { HtmlPreview } from "@koto/protocol/html-preview";
import type { FileLocation } from "../file-access.ts";
import {
  closeAllTabs,
  closeTab as closeLayoutTab,
  closeOtherTabs,
  closeRightTabs,
  isTerminalTab,
  navigate,
  pinnedMetadata,
  reorderTabs as reorderLayoutTabs,
} from "../file-tabs.ts";
import { childTabTitle, type FileTab, treePaneSizes, type WorkspaceLayout } from "../layout.ts";

export interface LiveHtmlTab extends HtmlPreview {
  id: `html:${string}`;
  title: string;
  html: string;
  service?: string | undefined;
  sourceSessionId?: string | undefined;
  showSource: boolean;
  stopped: boolean;
  runId: number;
}

export interface LiveWorkbenchTransient {
  ephemeralFile: FileTab | null;
  ephemeralSelectedId: string | null;
  htmlTabs: readonly LiveHtmlTab[];
  terminalNames: Record<string, string>;
  recentFiles: readonly string[];
  nextHtmlSeq: number;
}

export interface ResolvedLiveTab {
  id: string;
  kind: "files" | "file" | "diff" | "child" | "children" | "side-chat" | "terminal" | "html";
  title: string;
  pinned: boolean;
  preview: boolean;
  path?: string;
  fileTab?: FileTab;
  terminal?: TerminalItem;
  htmlTab?: LiveHtmlTab;
  child?: ChildTarget;
}

export interface DisambiguatedLabel {
  primary: string;
  secondary?: string;
}

export interface WorkbenchTransition {
  layout: WorkspaceLayout;
  transient: LiveWorkbenchTransient;
  layoutChanged: boolean;
  closeTerminalId?: string;
  selectTerminalId?: string;
}

export function createEmptyTransient(): LiveWorkbenchTransient {
  return {
    ephemeralFile: null,
    ephemeralSelectedId: null,
    htmlTabs: [],
    terminalNames: {},
    recentFiles: [],
    nextHtmlSeq: 1,
  };
}

export function terminalTabId(id: string): `terminal:${string}` {
  return `terminal:${id}`;
}

export function terminalIdFromTab(id: string): string | undefined {
  return id.startsWith("terminal:") ? id.slice("terminal:".length) : undefined;
}

function fileBasename(path: string): string {
  const parts = path.split("/");
  return parts[parts.length - 1] || path;
}

function fileParentDir(path: string): string {
  const parts = path.split("/");
  return parts.length > 1 ? parts.slice(0, -1).join("/") : "";
}

function recordRecentFile(recent: readonly string[], path: string): readonly string[] {
  return [path, ...recent.filter((item) => item !== path)].slice(0, 12);
}

function ensureRightOpen(layout: WorkspaceLayout): WorkspaceLayout {
  if (layout.right.mode !== "collapsed") return layout;
  return {
    ...layout,
    right: { ...layout.right, mode: "split" },
  };
}

export function setWorkbenchOpen(layout: WorkspaceLayout, open: boolean): WorkspaceLayout {
  if (open) {
    return layout.right.mode === "collapsed"
      ? { ...layout, right: { ...layout.right, mode: "split" } }
      : layout;
  }
  return layout.right.mode === "collapsed"
    ? layout
    : { ...layout, right: { ...layout.right, mode: "collapsed" } };
}

export function setSessionInfoOpen(layout: WorkspaceLayout, open: boolean): WorkspaceLayout {
  if (Boolean(layout.sessionInfoOpen) === open) return layout;
  if (open) return { ...layout, sessionInfoOpen: true };
  const { sessionInfoOpen: _removed, ...rest } = layout;
  return rest;
}

export function setWorkbenchMaximized(
  layout: WorkspaceLayout,
  maximized: boolean,
): WorkspaceLayout {
  const nextMode = maximized ? "maximized" : "split";
  if (layout.right.mode === nextMode) return layout;
  return {
    ...layout,
    right: { ...layout.right, mode: nextMode },
  };
}

export function setWorkbenchWidth(layout: WorkspaceLayout, width: number): WorkspaceLayout {
  const clamped = Math.max(340, Math.min(65536, Math.round(width)));
  if (layout.right.size === clamped) return layout;
  return {
    ...layout,
    right: { ...layout.right, size: clamped },
  };
}

export function setFileTreeState(
  layout: WorkspaceLayout,
  patch: { open?: boolean; width?: number; expanded?: string[] },
): WorkspaceLayout {
  const current = layout.fileTree ?? {
    pane: { mode: "split" as const, size: treePaneSizes.initial },
    expanded: [],
  };
  const nextMode =
    patch.open === undefined ? current.pane.mode : patch.open ? "split" : "collapsed";
  const nextSize =
    patch.width === undefined
      ? current.pane.size
      : Math.max(treePaneSizes.minSize, Math.min(65536, Math.round(patch.width)));
  const nextExpanded = patch.expanded ?? current.expanded;
  return {
    ...layout,
    fileTree: {
      pane: { mode: nextMode, size: nextSize },
      expanded: nextExpanded,
    },
  };
}

export function saveReviewState(
  layout: WorkspaceLayout,
  review: NonNullable<WorkspaceLayout["review"]>,
): WorkspaceLayout {
  const existing = [
    ...(layout.review ? [layout.review] : []),
    ...(layout.previousReviews ?? []),
  ].filter((item) => item.baseRef !== review.baseRef || item.branch !== review.branch);
  const previousReviews = existing.slice(0, 12);
  return {
    ...layout,
    review,
    ...(previousReviews.length ? { previousReviews } : {}),
  };
}

export function savedReviewsList(
  layout: WorkspaceLayout,
): NonNullable<WorkspaceLayout["review"]>[] {
  return [...(layout.review ? [layout.review] : []), ...(layout.previousReviews ?? [])];
}

export function syncTerminalsIntoLayout(
  layout: WorkspaceLayout,
  terminals: TerminalLayout | undefined,
): WorkspaceLayout {
  const liveIds = new Set<string>((terminals?.items ?? []).map((item) => terminalTabId(item.id)));
  const filteredPinned = layout.pinned.filter((id) => !isTerminalTab(id) || liveIds.has(id));
  const nextPinned = [...filteredPinned];
  for (const item of terminals?.items ?? []) {
    const id = terminalTabId(item.id);
    if (!nextPinned.includes(id)) nextPinned.push(id);
  }
  const sameOrder =
    nextPinned.length === layout.pinned.length &&
    nextPinned.every((id, index) => id === layout.pinned[index]);
  const nextSelected =
    layout.selected && nextPinned.includes(layout.selected)
      ? layout.selected
      : layout.selected && isTerminalTab(layout.selected)
        ? (nextPinned[0] ?? null)
        : layout.selected;
  if (sameOrder && nextSelected === layout.selected) return layout;
  return pinnedMetadata({
    ...layout,
    pinned: nextPinned,
    selected: nextSelected,
  });
}

export function disambiguateResolvedTabs(
  tabs: readonly ResolvedLiveTab[],
): Record<string, DisambiguatedLabel> {
  const groups = new Map<string, ResolvedLiveTab[]>();
  for (const tab of tabs) {
    if (tab.kind !== "file" || !tab.path) continue;
    const base = fileBasename(tab.path);
    const list = groups.get(base) ?? [];
    list.push(tab);
    groups.set(base, list);
  }
  const result: Record<string, DisambiguatedLabel> = {};
  for (const tab of tabs) {
    if (tab.kind !== "file" || !tab.path) {
      result[tab.id] = { primary: tab.title };
      continue;
    }
    const base = fileBasename(tab.path);
    const siblings = groups.get(base) ?? [];
    if (siblings.length <= 1) {
      result[tab.id] = { primary: base };
      continue;
    }
    const parent = fileParentDir(tab.path);
    const segments = parent.split("/").filter(Boolean);
    const leafDir = segments[segments.length - 1] ?? "";
    const sameLeaf = siblings.filter((other) => {
      if (!other.path || other.id === tab.id) return false;
      const otherSegs = fileParentDir(other.path).split("/").filter(Boolean);
      return (otherSegs[otherSegs.length - 1] ?? "") === leafDir;
    });
    result[tab.id] = {
      primary: base,
      secondary: sameLeaf.length > 0 ? parent : leafDir || parent,
    };
  }
  return result;
}

export function resolveLiveWorkbenchTabs(
  layout: WorkspaceLayout,
  terminals: TerminalLayout | undefined,
  transient: LiveWorkbenchTransient,
  sides: readonly { draftId: string; title: string }[] = [],
): {
  tabs: ResolvedLiveTab[];
  activeTabId: string | null;
  labels: Record<string, DisambiguatedLabel>;
} {
  const fileById = new Map((layout.files ?? []).map((file) => [file.id, file]));
  const terminalById = new Map((terminals?.items ?? []).map((item) => [item.id, item]));
  const terminalIndex = new Map((terminals?.items ?? []).map((item, idx) => [item.id, idx + 1]));
  const seen = new Set<string>();
  const tabs: ResolvedLiveTab[] = [];

  for (const id of layout.pinned) {
    if (seen.has(id)) continue;
    if (id === "files") {
      seen.add(id);
      tabs.push({ id, kind: "files", title: "文件", pinned: true, preview: false });
    } else if (id === "diff") {
      seen.add(id);
      tabs.push({ id, kind: "diff", title: "更改", pinned: true, preview: false });
    } else if (id === "children") {
      seen.add(id);
      tabs.push({ id, kind: "children", title: "子会话", pinned: true, preview: false });
    } else if (id.startsWith("child:")) {
      const child = parseChildTab(id);
      if (!child) continue;
      seen.add(id);
      tabs.push({
        id,
        kind: "child",
        child,
        title: layout.childTitles?.[id] ?? "子会话",
        pinned: true,
        preview: false,
      });
    } else if (id === "side-chat") {
      seen.add(id);
      tabs.push({ id, kind: "side-chat", title: "侧聊", pinned: true, preview: false });
    } else if (id.startsWith("side-chat:")) {
      seen.add(id);
      const side = sides.find((row) => row.draftId === sideDraftId(id));
      tabs.push({
        id,
        kind: "side-chat",
        title: side?.title || "新侧聊",
        pinned: true,
        preview: false,
      });
    } else if (id.startsWith("file:")) {
      const fileTab = fileById.get(id);
      const loc = fileTab?.history[fileTab.index];
      if (!fileTab || !loc) continue;
      seen.add(id);
      tabs.push({
        id,
        kind: "file",
        title: fileBasename(loc.path),
        pinned: true,
        preview: false,
        path: loc.path,
        fileTab,
      });
    } else if (isTerminalTab(id)) {
      const termId = terminalIdFromTab(id);
      const item = termId ? terminalById.get(termId) : undefined;
      if (!termId || !item) continue;
      seen.add(id);
      tabs.push({
        id,
        kind: "terminal",
        title: transient.terminalNames[termId] || `终端 ${terminalIndex.get(termId) ?? 1}`,
        pinned: true,
        preview: false,
        terminal: item,
      });
    }
  }

  for (const item of terminals?.items ?? []) {
    const id = terminalTabId(item.id);
    if (seen.has(id)) continue;
    seen.add(id);
    tabs.push({
      id,
      kind: "terminal",
      title: transient.terminalNames[item.id] || `终端 ${terminalIndex.get(item.id) ?? 1}`,
      pinned: true,
      preview: false,
      terminal: item,
    });
  }

  if (transient.ephemeralFile && !seen.has(transient.ephemeralFile.id)) {
    const loc = transient.ephemeralFile.history[transient.ephemeralFile.index];
    if (loc) {
      seen.add(transient.ephemeralFile.id);
      tabs.push({
        id: transient.ephemeralFile.id,
        kind: "file",
        title: fileBasename(loc.path),
        pinned: false,
        preview: true,
        path: loc.path,
        fileTab: transient.ephemeralFile,
      });
    }
  }

  for (const htmlTab of transient.htmlTabs) {
    if (seen.has(htmlTab.id)) continue;
    seen.add(htmlTab.id);
    tabs.push({
      id: htmlTab.id,
      kind: "html",
      title: htmlTab.title,
      pinned: false,
      preview: false,
      htmlTab,
    });
  }

  const ids = new Set(tabs.map((tab) => tab.id));
  const activeTabId =
    transient.ephemeralSelectedId && ids.has(transient.ephemeralSelectedId)
      ? transient.ephemeralSelectedId
      : layout.selected && ids.has(layout.selected)
        ? layout.selected
        : terminals?.activeId && ids.has(terminalTabId(terminals.activeId))
          ? terminalTabId(terminals.activeId)
          : (tabs[0]?.id ?? null);

  return {
    tabs,
    activeTabId,
    labels: disambiguateResolvedTabs(tabs),
  };
}

export function openBlankFiles(layout: WorkspaceLayout, transient: LiveWorkbenchTransient) {
  return openTool(layout, transient, "files");
}

export function openDiffReview(layout: WorkspaceLayout, transient: LiveWorkbenchTransient) {
  return openTool(layout, transient, "diff");
}

export type ChildTarget = { machineId: string; sessionId: string; threadId: string };

export function childTabId({ machineId, sessionId, threadId }: ChildTarget) {
  return "child:" + JSON.stringify([machineId, sessionId, threadId]);
}

export function parseChildTab(id: string): ChildTarget | undefined {
  if (!id.startsWith("child:")) return;
  try {
    const parts: unknown = JSON.parse(id.slice("child:".length));
    if (
      !Array.isArray(parts) ||
      parts.length !== 3 ||
      !parts.every((value) => typeof value === "string" && value.length)
    )
      return;
    const [machineId, sessionId, threadId] = parts;
    return { machineId, sessionId, threadId };
  } catch {
    return;
  }
}

export function pruneDeletedTabs(
  layout: WorkspaceLayout,
  machineId: string | undefined,
  parentSessionId: string | undefined,
  deleted: readonly { sessionId: string; parentSessionId?: string; draftId?: string }[] = [],
) {
  if (!machineId || !parentSessionId || !deleted.length) return layout;
  const owners = new Set(deleted.map((row) => row.sessionId));
  const drafts = new Set(
    deleted.filter((row) => row.parentSessionId === parentSessionId).map((row) => row.draftId),
  );
  let next = layout;
  for (const tab of layout.pinned) {
    const child = parseChildTab(tab);
    const draft = sideDraftId(tab);
    if (
      (child?.machineId === machineId && owners.has(child.sessionId)) ||
      (draft && drafts.has(draft))
    )
      next = closeLayoutTab(next, tab);
  }
  return next;
}

export function openChildTab(
  layout: WorkspaceLayout,
  transient: LiveWorkbenchTransient,
  child: ChildTarget,
  title?: string,
) {
  const id = childTabId(child);
  const childTitles = title ? { ...layout.childTitles, [id]: childTabTitle(title) } : undefined;
  return replacePicker(
    childTitles ? { ...layout, childTitles } : layout,
    transient,
    "children",
    id,
  );
}

export function openChildPicker(layout: WorkspaceLayout, transient: LiveWorkbenchTransient) {
  return openTool(layout, transient, "children");
}

export function sideDraftId(id: string | null) {
  return id?.startsWith("side-chat:") ? id.slice("side-chat:".length) : undefined;
}

export function openSideChat(
  layout: WorkspaceLayout,
  transient: LiveWorkbenchTransient,
  draftId?: string,
) {
  if (!draftId) return openTool(layout, transient, "side-chat");
  const id = `side-chat:${draftId}` as const;
  return replacePicker(layout, transient, "side-chat", id);
}

function replacePicker(
  layout: WorkspaceLayout,
  transient: LiveWorkbenchTransient,
  picker: string,
  id: string,
) {
  if (layout.selected !== picker || transient.ephemeralSelectedId)
    return openTool(layout, transient, id);
  const pinned = layout.pinned.includes(id)
    ? layout.pinned.filter((key) => key !== picker)
    : layout.pinned.map((key) => (key === picker ? id : key));
  return openTool({ ...layout, pinned }, transient, id);
}

function openTool(
  layout: WorkspaceLayout,
  transient: LiveWorkbenchTransient,
  id: string,
): WorkbenchTransition {
  const opened = ensureRightOpen(layout);
  const pinned = opened.pinned.includes(id) ? opened.pinned : [...opened.pinned, id];
  return {
    layout: { ...opened, pinned, selected: id },
    transient: { ...transient, ephemeralSelectedId: null },
    layoutChanged: true,
  };
}

export function openFileLocation(
  layout: WorkspaceLayout,
  transient: LiveWorkbenchTransient,
  location: FileLocation,
  options?: { pin?: boolean },
): WorkbenchTransition {
  const opened = ensureRightOpen(layout);
  const pin = options?.pin ?? false;
  const files = opened.files ?? [];
  const existingPinned = files.find((f) => f.history[f.index]?.path === location.path);
  const recentFiles = recordRecentFile(transient.recentFiles, location.path);

  if (existingPinned) {
    const nextTab = navigate(existingPinned, location);
    const nextPinned = opened.pinned.includes(nextTab.id)
      ? opened.pinned
      : [...opened.pinned, nextTab.id];
    const nextLayout = pinnedMetadata(
      { ...opened, pinned: nextPinned, selected: nextTab.id },
      nextTab,
    );
    return {
      layout: nextLayout,
      transient: { ...transient, ephemeralSelectedId: null, recentFiles },
      layoutChanged: true,
    };
  }

  if (pin) {
    const matchesEphemeral =
      transient.ephemeralFile &&
      transient.ephemeralFile.history[transient.ephemeralFile.index]?.path === location.path;
    const baseTab = matchesEphemeral ? (transient.ephemeralFile ?? undefined) : undefined;
    const nextTab = baseTab
      ? {
          ...baseTab,
          history: baseTab.history.map((item, idx) =>
            idx === baseTab.index ? { ...item, ...location } : item,
          ),
        }
      : navigate(undefined, location);
    const nextPinned = opened.pinned.includes(nextTab.id)
      ? opened.pinned
      : [...opened.pinned, nextTab.id];
    const nextLayout = pinnedMetadata(
      { ...opened, pinned: nextPinned, selected: nextTab.id },
      nextTab,
    );
    return {
      layout: nextLayout,
      transient: {
        ...transient,
        ephemeralFile: transient.ephemeralFile?.id === nextTab.id ? null : transient.ephemeralFile,
        ephemeralSelectedId: null,
        recentFiles,
      },
      layoutChanged: true,
    };
  }

  // Ephemeral single-click preview: reuse existing ephemeral tab, never persist into pinned
  const nextEphemeral = navigate(transient.ephemeralFile ?? undefined, location);
  return {
    layout: opened,
    transient: {
      ...transient,
      ephemeralFile: nextEphemeral,
      ephemeralSelectedId: nextEphemeral.id,
      recentFiles,
    },
    layoutChanged: opened !== layout,
  };
}

export function updateFileTabLocation(
  layout: WorkspaceLayout,
  transient: LiveWorkbenchTransient,
  tab: FileTab,
): WorkbenchTransition {
  if (layout.pinned.includes(tab.id)) {
    return {
      layout: pinnedMetadata(layout, tab),
      transient,
      layoutChanged: true,
    };
  }
  if (transient.ephemeralFile?.id === tab.id) {
    return {
      layout,
      transient: { ...transient, ephemeralFile: tab },
      layoutChanged: false,
    };
  }
  return { layout, transient, layoutChanged: false };
}

export function pinLiveTab(
  layout: WorkspaceLayout,
  transient: LiveWorkbenchTransient,
  tabId: string,
): WorkbenchTransition {
  if (layout.pinned.includes(tabId)) {
    return {
      layout: { ...layout, selected: tabId },
      transient: { ...transient, ephemeralSelectedId: null },
      layoutChanged: layout.selected !== tabId,
    };
  }
  if (transient.ephemeralFile?.id === tabId) {
    const nextPinned = [...layout.pinned, tabId];
    const nextLayout = pinnedMetadata(
      { ...layout, pinned: nextPinned, selected: tabId },
      transient.ephemeralFile,
    );
    return {
      layout: nextLayout,
      transient: { ...transient, ephemeralFile: null, ephemeralSelectedId: null },
      layoutChanged: true,
    };
  }
  return { layout, transient, layoutChanged: false };
}

export function togglePinLiveTab(
  layout: WorkspaceLayout,
  transient: LiveWorkbenchTransient,
  tabId: string,
): WorkbenchTransition {
  if (transient.ephemeralFile?.id === tabId) {
    return pinLiveTab(layout, transient, tabId);
  }
  if (layout.pinned.includes(tabId) && tabId.startsWith("file:")) {
    const fileTab = layout.files?.find((f) => f.id === tabId);
    if (!fileTab) return { layout, transient, layoutChanged: false };
    const nextLayout = closeLayoutTab(layout, tabId);
    return {
      layout: nextLayout,
      transient: {
        ...transient,
        ephemeralFile: fileTab,
        ephemeralSelectedId: fileTab.id,
      },
      layoutChanged: true,
    };
  }
  return { layout, transient, layoutChanged: false };
}

export function openHtmlPreviewTab(
  layout: WorkspaceLayout,
  transient: LiveWorkbenchTransient,
  payload: HtmlPreview,
): WorkbenchTransition {
  return openWebTab(layout, transient, payload);
}
export function openServiceTab(
  layout: WorkspaceLayout,
  transient: LiveWorkbenchTransient,
  service: string,
  sourceSessionId?: string,
) {
  return openWebTab(
    layout,
    transient,
    { title: new URL(service).host, html: "" },
    service,
    sourceSessionId,
  );
}
function openWebTab(
  layout: WorkspaceLayout,
  transient: LiveWorkbenchTransient,
  payload: HtmlPreview,
  service?: string,
  sourceSessionId?: string,
): WorkbenchTransition {
  const opened = ensureRightOpen(layout);
  const existing = transient.htmlTabs.find(
    (tab) =>
      tab.service === service &&
      tab.sourceSessionId === sourceSessionId &&
      tab.title === payload.title &&
      tab.html === payload.html &&
      tab.entry === payload.entry &&
      tab.resources === payload.resources,
  );
  if (existing) {
    const htmlTabs = transient.htmlTabs.map((tab) =>
      tab.id === existing.id
        ? { ...tab, stopped: false, showSource: false, runId: tab.runId + 1 }
        : tab,
    );
    return {
      layout: opened,
      transient: { ...transient, htmlTabs, ephemeralSelectedId: existing.id },
      layoutChanged: opened !== layout,
    };
  }
  const id: `html:${string}` = `html:${transient.nextHtmlSeq}`;
  const nextTab: LiveHtmlTab = {
    ...payload,
    id,
    service,
    sourceSessionId,
    showSource: false,
    stopped: false,
    runId: 1,
  };
  return {
    layout: opened,
    transient: {
      ...transient,
      htmlTabs: [...transient.htmlTabs, nextTab],
      ephemeralSelectedId: id,
      nextHtmlSeq: transient.nextHtmlSeq + 1,
    },
    layoutChanged: opened !== layout,
  };
}

export function updateHtmlTab(
  transient: LiveWorkbenchTransient,
  tabId: string,
  updater: (tab: LiveHtmlTab) => LiveHtmlTab,
): LiveWorkbenchTransient {
  return {
    ...transient,
    htmlTabs: transient.htmlTabs.map((tab) => (tab.id === tabId ? updater(tab) : tab)),
  };
}

export function selectLiveTab(
  layout: WorkspaceLayout,
  transient: LiveWorkbenchTransient,
  tabId: string,
): WorkbenchTransition {
  const selectTerminalId = terminalIdFromTab(tabId);
  if (layout.pinned.includes(tabId)) {
    return {
      layout: { ...layout, selected: tabId },
      transient: { ...transient, ephemeralSelectedId: null },
      layoutChanged: layout.selected !== tabId,
      ...(selectTerminalId ? { selectTerminalId } : {}),
    };
  }
  if (
    transient.ephemeralFile?.id === tabId ||
    transient.htmlTabs.some((t) => t.id === tabId) ||
    selectTerminalId
  ) {
    return {
      layout,
      transient: { ...transient, ephemeralSelectedId: tabId },
      layoutChanged: false,
      ...(selectTerminalId ? { selectTerminalId } : {}),
    };
  }
  return { layout, transient, layoutChanged: false };
}

export function reorderLiveTabs(
  layout: WorkspaceLayout,
  transient: LiveWorkbenchTransient,
  fromId: string,
  toId: string,
): WorkbenchTransition {
  if (fromId === toId) return { layout, transient, layoutChanged: false };
  const isFromEphemeral = transient.ephemeralFile?.id === fromId;
  if (!layout.pinned.includes(toId)) return { layout, transient, layoutChanged: false };
  const nextLayout = reorderLayoutTabs(
    layout,
    fromId,
    toId,
    isFromEphemeral ? (transient.ephemeralFile ?? undefined) : undefined,
  );
  if (nextLayout === layout) return { layout, transient, layoutChanged: false };
  return {
    layout: nextLayout,
    transient: isFromEphemeral
      ? { ...transient, ephemeralFile: null, ephemeralSelectedId: null }
      : transient,
    layoutChanged: true,
  };
}

export function closeLiveTab(
  layout: WorkspaceLayout,
  transient: LiveWorkbenchTransient,
  tabId: string,
): WorkbenchTransition {
  const termId = terminalIdFromTab(tabId);
  if (termId) {
    const nextLayout = closeLayoutTab(layout, tabId);
    const nextSelected =
      transient.ephemeralSelectedId === tabId ? null : transient.ephemeralSelectedId;
    return {
      layout: nextLayout,
      transient: { ...transient, ephemeralSelectedId: nextSelected },
      layoutChanged: nextLayout !== layout,
      closeTerminalId: termId,
    };
  }
  if (transient.ephemeralFile?.id === tabId) {
    return {
      layout,
      transient: {
        ...transient,
        ephemeralFile: null,
        ephemeralSelectedId:
          transient.ephemeralSelectedId === tabId ? null : transient.ephemeralSelectedId,
      },
      layoutChanged: false,
    };
  }
  if (transient.htmlTabs.some((t) => t.id === tabId)) {
    return {
      layout,
      transient: {
        ...transient,
        htmlTabs: transient.htmlTabs.filter((t) => t.id !== tabId),
        ephemeralSelectedId:
          transient.ephemeralSelectedId === tabId ? null : transient.ephemeralSelectedId,
      },
      layoutChanged: false,
    };
  }
  const nextLayout = closeLayoutTab(layout, tabId);
  return {
    layout: nextLayout,
    transient,
    layoutChanged: nextLayout !== layout,
  };
}

export function closeLiveBatchTabs(
  layout: WorkspaceLayout,
  transient: LiveWorkbenchTransient,
  mode: "others" | "right" | "all",
  pivotId?: string,
): WorkbenchTransition {
  if (mode === "all") {
    const nextLayout = closeAllTabs(layout);
    return {
      layout: nextLayout,
      transient: {
        ...transient,
        ephemeralFile: null,
        htmlTabs: [],
        ephemeralSelectedId: null,
      },
      layoutChanged: nextLayout !== layout,
    };
  }
  if (mode === "others" && pivotId) {
    const keepEphemeral = transient.ephemeralFile?.id === pivotId ? transient.ephemeralFile : null;
    const keepHtml = transient.htmlTabs.filter((t) => t.id === pivotId);
    const nextLayout = layout.pinned.includes(pivotId)
      ? closeOtherTabs(layout, pivotId)
      : closeAllTabs(layout);
    return {
      layout: nextLayout,
      transient: {
        ...transient,
        ephemeralFile: keepEphemeral,
        htmlTabs: keepHtml,
        ephemeralSelectedId: keepEphemeral || keepHtml.length ? pivotId : null,
      },
      layoutChanged: nextLayout !== layout,
    };
  }
  if (mode === "right" && pivotId) {
    if (layout.pinned.includes(pivotId)) {
      const nextLayout = closeRightTabs(layout, pivotId);
      return {
        layout: nextLayout,
        transient: {
          ...transient,
          ephemeralFile: null,
          htmlTabs: [],
          ephemeralSelectedId: null,
        },
        layoutChanged: nextLayout !== layout,
      };
    }
    if (transient.ephemeralFile?.id === pivotId) {
      return {
        layout,
        transient: { ...transient, htmlTabs: [], ephemeralSelectedId: pivotId },
        layoutChanged: false,
      };
    }
    const htmlIdx = transient.htmlTabs.findIndex((t) => t.id === pivotId);
    if (htmlIdx >= 0) {
      return {
        layout,
        transient: {
          ...transient,
          htmlTabs: transient.htmlTabs.slice(0, htmlIdx + 1),
          ephemeralSelectedId: pivotId,
        },
        layoutChanged: false,
      };
    }
  }
  return { layout, transient, layoutChanged: false };
}
