import { KOTO_TOKENS_CSS } from "@koto/design-tokens/generated";
import { getWorkbenchFixtures, type MockDiffFile } from "./workbench-mock-data.ts";

export type DiffScope = "lastTurn" | "uncommitted" | "staged" | "unstaged" | "all" | "branch";
export type DiffLayoutMode = "auto" | "split" | "unified";

export interface FileVisit {
  path: string;
  line?: number | undefined;
}

export interface FileWorkbenchTab {
  id: string;
  kind: "file";
  title: string;
  path: string | null;
  preview: boolean;
  pinned: boolean;
  viewMode: "preview" | "source";
  history: FileVisit[];
  historyIndex: number;
  scrollTop: number;
  highlightLine: number | null;
  locateNonce: number;
  findOpen: boolean;
  findQuery: string;
}

export interface DiffWorkbenchTab {
  id: string;
  kind: "diff";
  title: string;
  preview: false;
  pinned: boolean;
  scope: DiffScope;
  selectedCommitId?: string | null | undefined;
  branchBase: string;
  layoutMode: DiffLayoutMode;
  filterUnreviewedOnly: boolean;
  searchQuery: string;
  collapsedFiles: Record<string, boolean>;
  expandedHidden: Record<string, boolean>;
  scrollTop: number;
}

export interface TerminalLine {
  id: string;
  kind: "prompt" | "output" | "error" | "system";
  text: string;
  fileLink?: { path: string; line: number } | undefined;
}

export interface TerminalWorkbenchTab {
  id: string;
  kind: "terminal";
  title: string;
  preview: false;
  pinned: true;
  terminalId: string;
  status: "connected" | "disconnected" | "exited";
  lines: TerminalLine[];
  commandHistory: string[];
  selectedOutput: string;
}

export interface HtmlWorkbenchTab {
  id: string;
  kind: "html";
  title: string;
  preview: false;
  pinned: boolean;
  html: string;
  showSource: boolean;
  stopped: boolean;
  runId: number;
}

export type WorkbenchTab =
  | FileWorkbenchTab
  | DiffWorkbenchTab
  | TerminalWorkbenchTab
  | HtmlWorkbenchTab;

export interface WorkbenchState {
  sessionId: string;
  directory: string;
  open: boolean;
  maximized: boolean;
  width: number;
  tabs: WorkbenchTab[];
  activeTabId: string | null;
  fileTreeOpen: boolean;
  fileTreeWidth: number;
  expandedDirs: Record<string, boolean>;
  recentFiles?: string[] | undefined;
  diffTreeOpen: boolean;
  diffTreeWidth: number;
  diffs: MockDiffFile[];
  nextTabSeq: number;
  nextTerminalSeq: number;
}

export const WORKBENCH_DEFAULT_WIDTH = 480;
export const WORKBENCH_MIN_WIDTH = 340;
export const FILE_TREE_DEFAULT_WIDTH = 160;
export const FILE_TREE_MIN_WIDTH = 128;
export const FILE_BODY_MIN_WIDTH = 300;
export const TREE_OVERLAY_BREAKPOINT = 480;
export const DIFF_BASELINE_BREAKPOINT = 480;
export const DIFF_FILTER_BREAKPOINT = 620;
export const DIFF_SPLIT_PANEL_MIN = 720;
export const DIFF_SPLIT_BODY_MIN = 560;
export const FILE_HISTORY_LIMIT = 100;

export function basename(filePath: string): string {
  const parts = filePath.split("/").filter(Boolean);
  return parts[parts.length - 1] ?? filePath;
}

export function dirname(filePath: string): string {
  const idx = filePath.lastIndexOf("/");
  return idx <= 0 ? "" : filePath.slice(0, idx);
}

export function isPreviewablePath(filePath: string | null): boolean {
  if (!filePath) return false;
  return /\.(md|markdown)$/i.test(filePath);
}

export function createEmptyWorkbenchState(
  sessionId: string,
  directory: string,
  device?: string,
  branch?: string,
): WorkbenchState {
  return blankWorkbench(
    sessionId,
    directory,
    getWorkbenchFixtures(directory, device, branch).diffs,
  );
}
export function blankWorkbench(
  sessionId: string,
  directory: string,
  diffs: readonly MockDiffFile[] = [],
): WorkbenchState {
  return {
    sessionId,
    directory,
    open: false,
    maximized: false,
    width: WORKBENCH_DEFAULT_WIDTH,
    tabs: [],
    activeTabId: null,
    fileTreeOpen: true,
    fileTreeWidth: FILE_TREE_DEFAULT_WIDTH,
    expandedDirs: {},
    diffTreeOpen: true,
    diffTreeWidth: FILE_TREE_DEFAULT_WIDTH,
    diffs: diffs.map((d) => ({ ...d })),
    nextTabSeq: 1,
    nextTerminalSeq: 1,
  };
}

export function openBlankFileTab(state: WorkbenchState): WorkbenchState {
  const existingEmpty = state.tabs.find((t) => t.kind === "file" && t.path === null);
  if (existingEmpty) {
    return { ...state, open: true, activeTabId: existingEmpty.id };
  }
  const id = `wb-file-${state.nextTabSeq}`;
  const tab: FileWorkbenchTab = {
    id,
    kind: "file",
    title: "文件",
    path: null,
    preview: false,
    pinned: true,
    viewMode: "source",
    history: [],
    historyIndex: -1,
    scrollTop: 0,
    highlightLine: null,
    locateNonce: 0,
    findOpen: false,
    findQuery: "",
  };
  return {
    ...state,
    open: true,
    tabs: [...state.tabs, tab],
    activeTabId: id,
    nextTabSeq: state.nextTabSeq + 1,
  };
}

function pushVisit(
  history: FileVisit[],
  historyIndex: number,
  visit: FileVisit,
): { history: FileVisit[]; historyIndex: number } {
  const truncated = history.slice(0, historyIndex + 1);
  const last = truncated[truncated.length - 1];
  if (last && last.path === visit.path && last.line === visit.line) {
    return { history: truncated, historyIndex: truncated.length - 1 };
  }
  const appended = [...truncated, visit];
  const capped =
    appended.length > FILE_HISTORY_LIMIT
      ? appended.slice(appended.length - FILE_HISTORY_LIMIT)
      : appended;
  return { history: capped, historyIndex: capped.length - 1 };
}

export function openFileTab(
  state: WorkbenchState,
  filePath: string,
  options: {
    preview?: boolean | undefined;
    line?: number | undefined;
    forceSource?: boolean | undefined;
    targetTabId?: string | undefined;
  } = {},
): WorkbenchState {
  const preview = options.preview ?? true;
  const wantSource = Boolean(options.forceSource || options.line !== undefined);
  const defaultMode: "preview" | "source" =
    !wantSource && isPreviewablePath(filePath) ? "preview" : "source";

  const prevRecent = state.recentFiles ?? [];
  const nextRecent = [filePath, ...prevRecent.filter((p) => p !== filePath)].slice(0, 8);

  // 1. If an exact file tab already exists (and we aren't navigating inside a specific tab), activate it!
  const existingExact = options.targetTabId
    ? undefined
    : state.tabs.find((t) => t.kind === "file" && t.path === filePath);
  if (existingExact && existingExact.kind === "file") {
    const nextPinned = existingExact.pinned || !preview;
    const nextPreview = nextPinned ? false : existingExact.preview;
    return {
      ...state,
      open: true,
      activeTabId: existingExact.id,
      recentFiles: nextRecent,
      tabs: state.tabs.map((t) =>
        t.id === existingExact.id && t.kind === "file"
          ? {
              ...t,
              preview: nextPreview,
              pinned: nextPinned,
              viewMode: wantSource ? "source" : t.viewMode,
              highlightLine: options.line ?? t.highlightLine,
              locateNonce: options.line !== undefined ? t.locateNonce + 1 : t.locateNonce,
            }
          : t,
      ),
    };
  }

  // 2. If navigating inside a specific targetTabId (e.g. clicking inside a file browser tab)
  // OR if preview===true and there is an existing preview/blank file tab -> reuse it!
  const reuseTarget = options.targetTabId
    ? state.tabs.find((t) => t.id === options.targetTabId && t.kind === "file")
    : preview
      ? state.tabs.find((t) => t.kind === "file" && (t.preview || t.path === null))
      : state.tabs.find((t) => t.kind === "file" && t.path === null);

  if (reuseTarget && reuseTarget.kind === "file") {
    const nextHist = pushVisit(reuseTarget.history, reuseTarget.historyIndex, {
      path: filePath,
      line: options.line,
    });
    const nextPinned = !preview;
    return {
      ...state,
      open: true,
      activeTabId: reuseTarget.id,
      recentFiles: nextRecent,
      tabs: state.tabs.map((t) =>
        t.id === reuseTarget.id && t.kind === "file"
          ? {
              ...t,
              title: basename(filePath),
              path: filePath,
              preview: !nextPinned,
              pinned: nextPinned,
              viewMode: defaultMode,
              history: nextHist.history,
              historyIndex: nextHist.historyIndex,
              scrollTop: 0,
              highlightLine: options.line ?? null,
              locateNonce: options.line !== undefined ? t.locateNonce + 1 : t.locateNonce,
            }
          : t,
      ),
    };
  }

  // 3. Otherwise create a brand-new file tab
  const id = `wb-file-${state.nextTabSeq}`;
  const tab: FileWorkbenchTab = {
    id,
    kind: "file",
    title: basename(filePath),
    path: filePath,
    preview,
    pinned: !preview,
    viewMode: defaultMode,
    history: [{ path: filePath, line: options.line }],
    historyIndex: 0,
    scrollTop: 0,
    highlightLine: options.line ?? null,
    locateNonce: options.line !== undefined ? 1 : 0,
    findOpen: false,
    findQuery: "",
  };
  return {
    ...state,
    open: true,
    tabs: [...state.tabs, tab],
    activeTabId: id,
    recentFiles: nextRecent,
    nextTabSeq: state.nextTabSeq + 1,
  };
}

export function navigateFileHistory(
  state: WorkbenchState,
  tabId: string,
  direction: "back" | "forward",
): WorkbenchState {
  return {
    ...state,
    tabs: state.tabs.map((t) => {
      if (t.id !== tabId || t.kind !== "file") return t;
      const nextIdx = direction === "back" ? t.historyIndex - 1 : t.historyIndex + 1;
      const visit = t.history[nextIdx];
      if (!visit) return t;
      return {
        ...t,
        title: basename(visit.path),
        path: visit.path,
        historyIndex: nextIdx,
        highlightLine: visit.line ?? null,
        viewMode:
          visit.line !== undefined
            ? "source"
            : isPreviewablePath(visit.path)
              ? t.viewMode
              : "source",
      };
    }),
  };
}

export function openDiffTab(state: WorkbenchState, baseBranch = "main"): WorkbenchState {
  const existing = state.tabs.find((t) => t.kind === "diff");
  if (existing) {
    return { ...state, open: true, activeTabId: existing.id };
  }
  const id = `wb-diff-${state.nextTabSeq}`;
  const tab: DiffWorkbenchTab = {
    id,
    kind: "diff",
    title: "更改",
    preview: false,
    pinned: true,
    scope: "uncommitted",
    branchBase: baseBranch,
    layoutMode: "auto",
    filterUnreviewedOnly: false,
    searchQuery: "",
    collapsedFiles: {},
    expandedHidden: {},
    scrollTop: 0,
  };
  return {
    ...state,
    open: true,
    tabs: [...state.tabs, tab],
    activeTabId: id,
    nextTabSeq: state.nextTabSeq + 1,
  };
}

export function openTerminalTab(state: WorkbenchState): WorkbenchState {
  const id = `wb-term-${state.nextTabSeq}`;
  const seq = state.nextTerminalSeq;
  const tab: TerminalWorkbenchTab = {
    id,
    kind: "terminal",
    title: `终端 ${seq}`,
    preview: false,
    pinned: true,
    terminalId: `term-${state.sessionId}-${seq}`,
    status: "connected",
    lines: [
      {
        id: `t-init-${seq}-1`,
        kind: "system",
        text: `已连接至工作目录 ${state.directory}（模拟终端 #${seq}，输入 help 查看命令）`,
      },
    ],
    commandHistory: [],
    selectedOutput: "",
  };
  return {
    ...state,
    open: true,
    tabs: [...state.tabs, tab],
    activeTabId: id,
    nextTabSeq: state.nextTabSeq + 1,
    nextTerminalSeq: seq + 1,
  };
}

export function openHtmlTab(state: WorkbenchState, title: string, html: string): WorkbenchState {
  const existing = state.tabs.find((t) => t.kind === "html" && t.title === title);
  if (existing && existing.kind === "html") {
    return {
      ...state,
      open: true,
      activeTabId: existing.id,
      tabs: state.tabs.map((t) =>
        t.id === existing.id && t.kind === "html"
          ? { ...t, html, stopped: false, showSource: false, runId: t.runId + 1 }
          : t,
      ),
    };
  }
  const id = `wb-html-${state.nextTabSeq}`;
  const tab: HtmlWorkbenchTab = {
    id,
    kind: "html",
    title: title || "HTML 预览",
    preview: false,
    pinned: true,
    html,
    showSource: false,
    stopped: false,
    runId: 1,
  };
  return {
    ...state,
    open: true,
    tabs: [...state.tabs, tab],
    activeTabId: id,
    nextTabSeq: state.nextTabSeq + 1,
  };
}

export function pinTab(state: WorkbenchState, tabId: string): WorkbenchState {
  return {
    ...state,
    tabs: state.tabs.map((t) =>
      t.id === tabId
        ? t.kind === "file"
          ? { ...t, preview: false, pinned: true }
          : { ...t, pinned: true }
        : t,
    ),
  };
}

export function togglePinTab(state: WorkbenchState, tabId: string): WorkbenchState {
  return {
    ...state,
    tabs: state.tabs.map((t) => {
      if (t.id !== tabId) return t;
      if (t.kind === "file") {
        const nextPinned = !t.pinned;
        return { ...t, pinned: nextPinned, preview: !nextPinned };
      }
      if (t.kind === "terminal") return t;
      return { ...t, pinned: !t.pinned };
    }),
  };
}

export function reorderTabs(state: WorkbenchState, fromId: string, toId: string): WorkbenchState {
  if (fromId === toId) return state;
  const fromIdx = state.tabs.findIndex((t) => t.id === fromId);
  const toIdx = state.tabs.findIndex((t) => t.id === toId);
  if (fromIdx < 0 || toIdx < 0) return state;
  const next = [...state.tabs];
  const [moved] = next.splice(fromIdx, 1);
  if (!moved) return state;
  // Dragging pins a preview file tab!
  const pinnedMoved: WorkbenchTab =
    moved.kind === "file" ? { ...moved, preview: false, pinned: true } : moved;
  next.splice(toIdx, 0, pinnedMoved);
  return { ...state, tabs: next };
}

export function closeTab(state: WorkbenchState, tabId: string): WorkbenchState {
  const idx = state.tabs.findIndex((t) => t.id === tabId);
  if (idx < 0) return state;
  const nextTabs = state.tabs.filter((t) => t.id !== tabId);
  let nextActive = state.activeTabId;
  if (state.activeTabId === tabId) {
    // Prefer right neighbor, else left neighbor, else null
    nextActive = nextTabs[idx]?.id ?? nextTabs[idx - 1]?.id ?? null;
  }
  return {
    ...state,
    tabs: nextTabs,
    activeTabId: nextActive,
  };
}

export function closeBatchTabs(
  state: WorkbenchState,
  anchorTabId: string,
  mode: "others" | "right" | "all",
): WorkbenchState {
  const anchorIdx = state.tabs.findIndex((t) => t.id === anchorTabId);
  const nextTabs = state.tabs.filter((tab, idx) => {
    // Batch close ALWAYS preserves terminals!
    if (tab.kind === "terminal") return true;
    if (mode === "all") return false;
    if (mode === "others") return tab.id === anchorTabId;
    if (mode === "right") return anchorIdx < 0 || idx <= anchorIdx;
    return true;
  });
  const activeStillExists = nextTabs.some((t) => t.id === state.activeTabId);
  const nextActive = activeStillExists
    ? state.activeTabId
    : mode === "others" || mode === "right"
      ? (nextTabs.find((t) => t.id === anchorTabId)?.id ?? nextTabs[0]?.id ?? null)
      : (nextTabs[0]?.id ?? null);
  return {
    ...state,
    tabs: nextTabs,
    activeTabId: nextActive,
  };
}

export function disambiguateTabLabels(
  tabs: readonly WorkbenchTab[],
): Record<string, { primary: string; secondary?: string | undefined }> {
  const fileCounts = new Map<string, number>();
  for (const tab of tabs) {
    if (tab.kind === "file" && tab.path) {
      const base = basename(tab.path);
      fileCounts.set(base, (fileCounts.get(base) ?? 0) + 1);
    }
  }
  const map: Record<string, { primary: string; secondary?: string | undefined }> = {};
  for (const tab of tabs) {
    if (tab.kind === "file" && tab.path) {
      const base = basename(tab.path);
      const count = fileCounts.get(base) ?? 0;
      const dir = dirname(tab.path);
      map[tab.id] = {
        primary: base,
        secondary: count > 1 && dir ? dir : undefined,
      };
    } else {
      map[tab.id] = { primary: tab.title };
    }
  }
  return map;
}

export interface FileTreeLayout {
  mode: "docked" | "overlay";
  width: number;
  maxOverlayWidth: number;
  bodyWidth: number;
  draggable: boolean;
}

export function computeFileTreeLayout(
  workbenchWidth: number,
  desiredTreeWidth: number,
  treeOpen: boolean,
): FileTreeLayout {
  const maxOverlayWidth = Math.floor(workbenchWidth * 0.8);
  if (workbenchWidth < TREE_OVERLAY_BREAKPOINT) {
    return {
      mode: "overlay",
      width: Math.min(Math.max(FILE_TREE_MIN_WIDTH, desiredTreeWidth), maxOverlayWidth),
      maxOverlayWidth,
      bodyWidth: workbenchWidth,
      draggable: false,
    };
  }
  const maxDocked = Math.max(FILE_TREE_MIN_WIDTH, workbenchWidth - FILE_BODY_MIN_WIDTH);
  const clamped = Math.min(maxDocked, Math.max(FILE_TREE_MIN_WIDTH, desiredTreeWidth));
  return {
    mode: "docked",
    width: clamped,
    maxOverlayWidth,
    bodyWidth: treeOpen ? Math.max(0, workbenchWidth - clamped) : workbenchWidth,
    draggable: true,
  };
}

export interface DiffLayoutMetrics {
  showBaselineAndJump: boolean;
  showFilterAndRefresh: boolean;
  treeMode: "docked" | "overlay";
  treeWidth: number;
  maxOverlayWidth: number;
  bodyWidth: number;
  effectiveSplit: boolean;
}

export function computeDiffLayout(
  workbenchWidth: number,
  desiredTreeWidth: number,
  treeOpen: boolean,
  layoutMode: DiffLayoutMode,
): DiffLayoutMetrics {
  const tree = computeFileTreeLayout(workbenchWidth, desiredTreeWidth, treeOpen);
  const bodyWidth =
    tree.mode === "docked" && treeOpen ? workbenchWidth - tree.width : workbenchWidth;
  const effectiveSplit =
    layoutMode === "split"
      ? true
      : layoutMode === "unified"
        ? false
        : workbenchWidth >= DIFF_SPLIT_PANEL_MIN && bodyWidth >= DIFF_SPLIT_BODY_MIN;
  return {
    showBaselineAndJump: workbenchWidth >= DIFF_BASELINE_BREAKPOINT,
    showFilterAndRefresh: workbenchWidth >= DIFF_FILTER_BREAKPOINT,
    treeMode: tree.mode,
    treeWidth: tree.width,
    maxOverlayWidth: tree.maxOverlayWidth,
    bodyWidth,
    effectiveSplit,
  };
}

export function filterDiffsByScope(
  diffs: readonly MockDiffFile[],
  scope: DiffScope,
  selectedCommitFiles?: readonly string[] | undefined,
): MockDiffFile[] {
  return diffs.filter((file) => {
    if (file.discarded) return false;
    if (scope === "branch") {
      if (selectedCommitFiles && selectedCommitFiles.length > 0) {
        return selectedCommitFiles.includes(file.path);
      }
      return true;
    }
    if (scope === "all") return true;
    if (file.branchOnly) return false;
    if (scope === "lastTurn") {
      return file.lastTurn ?? (file.path === "src/chart.ts" || file.path === "src/scale.ts");
    }
    if (scope === "uncommitted") return file.staged || file.unstaged;
    if (scope === "staged") return file.staged;
    if (scope === "unstaged") return file.unstaged;
    return true;
  });
}

export function applyDiffAction(
  diffs: readonly MockDiffFile[],
  path: string,
  action: "stage" | "unstage" | "discard" | "toggleReviewed",
): MockDiffFile[] {
  return diffs.map((file) => {
    if (file.path !== path) return file;
    if (action === "stage") {
      return { ...file, staged: true, unstaged: false };
    }
    if (action === "unstage") {
      return { ...file, staged: false, unstaged: true };
    }
    if (action === "discard") {
      return { ...file, discarded: true, staged: false, unstaged: false };
    }
    return { ...file, reviewed: !file.reviewed };
  });
}

export function formatSourceQuote(
  path: string,
  startLine: number,
  endLine: number,
  selectedLines: readonly string[],
): { reference: string; snippet: string } {
  const lo = Math.min(startLine, endLine);
  const hi = Math.max(startLine, endLine);
  const reference = lo === hi ? `${path}:${lo}` : `${path}:${lo}-${hi}`;
  const body = selectedLines.join("\n");
  const snippet = body ? `引用 ${reference}\n\`\`\`\n${body}\n\`\`\`` : reference;
  return { reference, snippet };
}

export function formatDiffQuote(
  path: string,
  side: "old" | "new",
  startLine: number,
  endLine: number,
  selectedLines: readonly string[],
): { reference: string; snippet: string } {
  const lo = Math.min(startLine, endLine);
  const hi = Math.max(startLine, endLine);
  const range = lo === hi ? `${path}:${lo}` : `${path}:${lo}-${hi}`;
  const reference = side === "old" ? `${range} (old)` : range;
  const body = selectedLines.join("\n");
  const snippet = body ? `引用 ${reference}\n\`\`\`\n${body}\n\`\`\`` : reference;
  return { reference, snippet };
}

export function runMockTerminalCommand(
  tab: TerminalWorkbenchTab,
  rawCommand: string,
  directory: string,
): TerminalWorkbenchTab {
  const cmd = rawCommand.trim();
  if (!cmd) return tab;
  const ts = Date.now();
  const promptLine: TerminalLine = {
    id: `cmd-${ts}-${tab.lines.length}`,
    kind: "prompt",
    text: `${directory} ❯ ${cmd}`,
  };
  const nextHistory = [...tab.commandHistory, cmd];

  if (cmd === "clear") {
    return { ...tab, lines: [], commandHistory: nextHistory };
  }
  if (cmd === "disconnect") {
    return {
      ...tab,
      status: "disconnected",
      commandHistory: nextHistory,
      lines: [
        ...tab.lines,
        promptLine,
        {
          id: `out-${ts}`,
          kind: "error",
          text: "连接已中断：模拟会话通道关闭，可点击「重新连接」恢复。",
        },
      ],
    };
  }
  if (cmd === "exit") {
    return {
      ...tab,
      status: "exited",
      commandHistory: nextHistory,
      lines: [
        ...tab.lines,
        promptLine,
        {
          id: `out-${ts}`,
          kind: "system",
          text: "进程已退出（退出码 0），可点击「重启终端」重新启动。",
        },
      ],
    };
  }

  let outputs: TerminalLine[];
  if (cmd === "help") {
    outputs = [
      {
        id: `out-${ts}-1`,
        kind: "output",
        text: "可用模拟命令：pwd · ls · git status · pnpm test · clear · disconnect · exit",
      },
    ];
  } else if (cmd === "pwd") {
    outputs = [{ id: `out-${ts}-1`, kind: "output", text: directory }];
  } else if (cmd === "ls") {
    outputs = [{ id: `out-${ts}-1`, kind: "output", text: "docs/  package.json  preview/  src/" }];
  } else if (cmd.startsWith("git status")) {
    outputs = [
      { id: `out-${ts}-1`, kind: "output", text: "位于分支 feat/tide-scale" },
      {
        id: `out-${ts}-2`,
        kind: "output",
        text: "  修改：src/chart.ts  src/scale.ts  docs/tide-chart.md",
      },
      { id: `out-${ts}-3`, kind: "output", text: "  新增：src/stations.ts" },
    ];
  } else if (cmd.includes("test")) {
    outputs = [
      { id: `out-${ts}-1`, kind: "output", text: "RUN  tide-scale test suite (模拟输出)" },
      {
        id: `out-${ts}-2`,
        kind: "error",
        text: "FAIL src/chart.ts:18 — 模拟刻度断言提示（点击路径可定位源码）",
        fileLink: { path: "src/chart.ts", line: 18 },
      },
    ];
  } else {
    outputs = [{ id: `out-${ts}-1`, kind: "output", text: `[${tab.title}] 已模拟执行：${cmd}` }];
  }

  return {
    ...tab,
    commandHistory: nextHistory,
    lines: [...tab.lines, promptLine, ...outputs],
  };
}

// Strict CSP mirroring Grok Bot 1.11.0 chunk-html-preview-url-wYert2TE.js (REA ev_a7108247...)
export const HTML_SANDBOX_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "media-src data: blob:",
  "font-src data:",
  "connect-src 'none'",
  "worker-src 'none'",
  "child-src 'none'",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

export function buildSandboxedHtmlDocument(rawHtml: string, theme: "light" | "dark"): string {
  const cspMeta = `<meta http-equiv="Content-Security-Policy" content="${HTML_SANDBOX_CSP}">`;
  const tokenStyle = `<style>${KOTO_TOKENS_CSS}\n:root{color-scheme:${theme};--koto-preview-bg:var(--koto-bg-pane);--koto-preview-fg:var(--koto-text-primary);--koto-preview-card:var(--koto-bg-elevated);--koto-preview-border:var(--koto-border-secondary);--koto-preview-btn:var(--koto-bg-workbench-hover);}</style>`;
  // Escape forwarding mirrors Grok Bot 1.11.0 chunk-visualization-document-DIOgWgL5.js
  const escBridge = `<script>(function(){window.addEventListener("keydown",function(e){if(e.key==="Escape"){try{window.parent.postMessage({type:"koto-html-escape"},"*")}catch(_){}}},true);})();</script>`;
  const inject = `${cspMeta}\n${tokenStyle}\n${escBridge}`;

  if (/<html[^>]*>/i.test(rawHtml) && /<head[^>]*>/i.test(rawHtml)) {
    return rawHtml
      .replace(/<html([^>]*)>/i, `<html$1 data-theme="${theme}">`)
      .replace(/<head[^>]*>/i, (match) => `${match}\n${inject}`);
  }
  return `<!doctype html><html lang="zh-CN" data-theme="${theme}"><head><meta charset="utf-8" />${inject}</head><body>${rawHtml}</body></html>`;
}
