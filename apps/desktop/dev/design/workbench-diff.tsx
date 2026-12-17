import {
  AlertDialog,
  Button,
  Checkbox,
  ContextMenu,
  DropdownMenu,
  FileIcon,
  Icon,
} from "@koto/design";
import { useEffect, useMemo, useRef, useState } from "react";
import { ResizeSash } from "./resize-sash.tsx";
import { SyntaxHighlightedLine } from "./rich-content.tsx";
import type { DiffLineEntry, MockCommit, MockDiffFile } from "./workbench-mock-data.ts";
import {
  basename,
  computeDiffLayout,
  type DiffLayoutMode,
  type DiffScope,
  type DiffWorkbenchTab,
  dirname,
  FILE_BODY_MIN_WIDTH,
  FILE_TREE_MIN_WIDTH,
  filterDiffsByScope,
  formatDiffQuote,
} from "./workbench-state.ts";

export interface WorkbenchDiffProps {
  tab: DiffWorkbenchTab;
  diffs: readonly MockDiffFile[];
  workbenchWidth: number;
  treeOpen: boolean;
  treeWidth: number;
  branch: string;
  baseBranch: string;
  availableBaseBranches: readonly string[];
  commits: readonly MockCommit[];
  onToggleTree: () => void;
  onResizeTree: (width: number) => void;
  onUpdateTab: (patch: Partial<DiffWorkbenchTab>) => void;
  onDiffAction: (path: string, action: "stage" | "unstage" | "discard" | "toggleReviewed") => void;
  onStageAll: (stage: boolean) => void;
  onRefresh: () => void;
  onOpenFile: (path: string) => void;
  onQuoteToDraft: (reference: string, snippet?: string) => void;
  onCopyPath: (path: string) => void;
}

const SCOPE_LABELS: Record<DiffScope, string> = {
  lastTurn: "智能体的上一轮",
  uncommitted: "未提交",
  staged: "已暂存",
  unstaged: "未暂存",
  all: "所有更改",
  branch: "所有提交",
};

const LAYOUT_LABELS: Record<DiffLayoutMode, string> = {
  auto: "自动",
  split: "双栏",
  unified: "单栏",
};

interface DiffLineSelection {
  filePath: string;
  hunkId: string;
  side: "old" | "new";
  anchorLine: number;
  focusLine: number;
}

function renderHighlightedDiffText(line: DiffLineEntry, lang: string) {
  if (!line.highlight) {
    return <SyntaxHighlightedLine text={line.text} lang={lang} />;
  }
  const [start, end] = line.highlight;
  const safeStart = Math.max(0, Math.min(line.text.length, start));
  const safeEnd = Math.max(safeStart, Math.min(line.text.length, end));
  return (
    <>
      {safeStart > 0 && <SyntaxHighlightedLine text={line.text.slice(0, safeStart)} lang={lang} />}
      <mark className={`wbDiffInlineMark is-${line.kind}`}>
        <SyntaxHighlightedLine text={line.text.slice(safeStart, safeEnd)} lang={lang} />
      </mark>
      {safeEnd < line.text.length && (
        <SyntaxHighlightedLine text={line.text.slice(safeEnd)} lang={lang} />
      )}
    </>
  );
}

function pairSplitRows(lines: readonly DiffLineEntry[]): Array<{
  key: string;
  left?: DiffLineEntry | undefined;
  right?: DiffLineEntry | undefined;
}> {
  const rows: Array<{
    key: string;
    left?: DiffLineEntry | undefined;
    right?: DiffLineEntry | undefined;
  }> = [];
  let i = 0;
  while (i < lines.length) {
    const cur = lines[i];
    if (!cur) break;
    if (cur.kind === "context") {
      rows.push({ key: cur.id, left: cur, right: cur });
      i += 1;
      continue;
    }
    const removed: DiffLineEntry[] = [];
    const added: DiffLineEntry[] = [];
    while (i < lines.length && lines[i]?.kind === "removed") {
      const item = lines[i];
      if (item) removed.push(item);
      i += 1;
    }
    while (i < lines.length && lines[i]?.kind === "added") {
      const item = lines[i];
      if (item) added.push(item);
      i += 1;
    }
    const maxLen = Math.max(removed.length, added.length);
    for (let k = 0; k < maxLen; k++) {
      rows.push({
        key: `${removed[k]?.id ?? "e"}-${added[k]?.id ?? "e"}-${k}`,
        left: removed[k],
        right: added[k],
      });
    }
  }
  return rows;
}

function inferLang(path: string): string {
  const ext = path.split(".").pop()?.toLowerCase();
  if (ext === "css") return "css";
  if (ext === "md") return "md";
  if (ext === "html") return "html";
  if (ext === "json") return "json";
  return "ts";
}

function groupFilesByFolder(files: readonly MockDiffFile[]): Array<{
  folder: string;
  items: MockDiffFile[];
}> {
  const map = new Map<string, MockDiffFile[]>();
  for (const file of files) {
    const dir = dirname(file.path) || ".";
    const list = map.get(dir) ?? [];
    list.push(file);
    map.set(dir, list);
  }
  return Array.from(map.entries()).map(([folder, items]) => ({ folder, items }));
}

export function WorkbenchDiff({
  tab,
  diffs,
  workbenchWidth,
  treeOpen,
  treeWidth,
  branch,
  baseBranch,
  availableBaseBranches,
  commits,
  onToggleTree,
  onResizeTree,
  onUpdateTab,
  onDiffAction,
  onStageAll,
  onRefresh,
  onOpenFile,
  onQuoteToDraft,
  onCopyPath,
}: WorkbenchDiffProps) {
  const [selection, setSelection] = useState<DiffLineSelection | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [discardTarget, setDiscardTarget] = useState<string | null>(null);
  const [copiedPath, setCopiedPath] = useState<string | null>(null);
  const [activeFilePath, setActiveFilePath] = useState<string | null>(null);
  const [collapsedFolders, setCollapsedFolders] = useState<Record<string, boolean>>({});

  const scrollerRef = useRef<HTMLDivElement>(null);

  const layout = computeDiffLayout(workbenchWidth, treeWidth, treeOpen, tab.layoutMode);
  const isReadOnly = tab.scope === "branch";
  const selectedCommit = useMemo(
    () => (tab.selectedCommitId ? commits.find((c) => c.id === tab.selectedCommitId) : undefined),
    [commits, tab.selectedCommitId],
  );
  const activeBase = tab.branchBase || baseBranch;

  const scopedFiles = useMemo(
    () => filterDiffsByScope(diffs, tab.scope, selectedCommit?.files),
    [diffs, tab.scope, selectedCommit?.files],
  );
  const allDiffsTotals = useMemo(() => {
    const active = diffs.filter((f) => !f.discarded);
    return {
      added: active.reduce((s, f) => s + f.added, 0),
      removed: active.reduce((s, f) => s + f.removed, 0),
    };
  }, [diffs]);
  const triggerLabel =
    tab.scope === "branch" && selectedCommit ? selectedCommit.title : SCOPE_LABELS[tab.scope];
  const visibleFiles = useMemo(() => {
    const q = tab.searchQuery.trim().toLowerCase();
    return scopedFiles.filter((file) => {
      if (tab.filterUnreviewedOnly && file.reviewed) return false;
      if (q && !file.path.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [scopedFiles, tab.filterUnreviewedOnly, tab.searchQuery]);

  const groupedTree = useMemo(() => groupFilesByFolder(visibleFiles), [visibleFiles]);
  const totalAdded = scopedFiles.reduce((sum, f) => sum + f.added, 0);
  const totalRemoved = scopedFiles.reduce((sum, f) => sum + f.removed, 0);
  const allStaged = visibleFiles.length > 0 && visibleFiles.every((f) => f.staged);
  const someStaged = visibleFiles.some((f) => f.staged);

  useEffect(() => {
    if (!isDragging) return;
    const stop = () => setIsDragging(false);
    window.addEventListener("pointerup", stop);
    return () => window.removeEventListener("pointerup", stop);
  }, [isDragging]);

  useEffect(() => {
    if (!copiedPath) return;
    const t = setTimeout(() => setCopiedPath(null), 2000);
    return () => clearTimeout(t);
  }, [copiedPath]);

  const scrollTopRef = useRef(tab.scrollTop);
  scrollTopRef.current = tab.scrollTop;

  useEffect(() => {
    void tab.id;
    const el = scrollerRef.current;
    if (el) el.scrollTop = scrollTopRef.current;
  }, [tab.id]);

  function scrollToFile(filePath: string) {
    setActiveFilePath(filePath);
    if (tab.collapsedFiles[filePath]) {
      onUpdateTab({ collapsedFiles: { ...tab.collapsedFiles, [filePath]: false } });
    }
    requestAnimationFrame(() => {
      const target = scrollerRef.current?.querySelector<HTMLElement>(
        `[data-diff-file="${CSS.escape(filePath)}"]`,
      );
      target?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
    if (layout.treeMode === "overlay") {
      onToggleTree();
    }
  }

  function startLineSelect(
    filePath: string,
    hunkId: string,
    side: "old" | "new",
    lineNo: number,
    shiftKey: boolean,
  ) {
    if (
      shiftKey &&
      selection &&
      selection.filePath === filePath &&
      selection.hunkId === hunkId &&
      selection.side === side
    ) {
      setSelection({ ...selection, focusLine: lineNo });
      return;
    }
    setIsDragging(true);
    setSelection({ filePath, hunkId, side, anchorLine: lineNo, focusLine: lineNo });
  }

  function extendLineSelect(filePath: string, hunkId: string, side: "old" | "new", lineNo: number) {
    if (!isDragging || !selection) return;
    if (selection.filePath !== filePath || selection.hunkId !== hunkId || selection.side !== side) {
      return;
    }
    setSelection({ ...selection, focusLine: lineNo });
  }

  function isLineSelected(
    filePath: string,
    hunkId: string,
    side: "old" | "new",
    lineNo?: number,
  ): boolean {
    if (!selection || lineNo === undefined) return false;
    if (selection.filePath !== filePath || selection.hunkId !== hunkId || selection.side !== side) {
      return false;
    }
    const lo = Math.min(selection.anchorLine, selection.focusLine);
    const hi = Math.max(selection.anchorLine, selection.focusLine);
    return lineNo >= lo && lineNo <= hi;
  }

  function quoteSelectedDiffLines() {
    if (!selection) return;
    const file = scopedFiles.find((f) => f.path === selection.filePath);
    const hunk = file?.hunks.find((h) => h.id === selection.hunkId);
    if (!file || !hunk) return;
    const lo = Math.min(selection.anchorLine, selection.focusLine);
    const hi = Math.max(selection.anchorLine, selection.focusLine);
    const allLines = [
      ...(tab.expandedHidden[`${hunk.id}:above`] ? (hunk.hiddenAboveLines ?? []) : []),
      ...hunk.lines,
      ...(tab.expandedHidden[`${hunk.id}:below`] ? (hunk.hiddenBelowLines ?? []) : []),
    ];
    const picked = allLines
      .filter((line) => {
        const no = selection.side === "old" ? line.oldLine : line.newLine;
        return no !== undefined && no >= lo && no <= hi;
      })
      .map((line) => line.text);
    const { reference, snippet } = formatDiffQuote(
      selection.filePath,
      selection.side,
      lo,
      hi,
      picked,
    );
    onQuoteToDraft(reference, snippet);
  }

  return (
    <div
      className="wbDiffRoot"
      data-workbench-diff="true"
      data-diff-scope={tab.scope}
      data-diff-split={layout.effectiveSplit ? "true" : "false"}
      data-diff-body-width={layout.bodyWidth}
      data-diff-show-baseline={layout.showBaselineAndJump ? "true" : "false"}
      data-diff-show-filter={layout.showFilterAndRefresh ? "true" : "false"}
      data-diff-tree-mode={layout.treeMode}
    >
      {/* 44px Grok Build Clean Diff Toolbar: [± 未提交 +15 -4 ⌄] [main ⌄]  ...  [...] [>|] */}
      <div className="wbToolbar wbDiffToolbar" role="toolbar" aria-label="变更审阅工具栏">
        <div className="wbToolbarGroup">
          {/* Left Dropdown: Grok Build 对比来源 (智能体的上一轮 / 未提交 / 已暂存 / 未暂存 / 所有更改 / 提交 >) */}
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <Button
                size="sm"
                variant="ghost"
                className="wbDiffScopeBtn"
                aria-label="对比来源"
                data-diff-scope-trigger="true"
              >
                <Icon
                  name={
                    tab.scope === "lastTurn"
                      ? "history"
                      : tab.scope === "branch"
                        ? "git-branch"
                        : "diff"
                  }
                  size="sm"
                />
                <span className="wbDiffScopeLabel">{triggerLabel}</span>
                <span className="wbDiffToolbarStats">
                  <span className="isAdd">+{totalAdded}</span>
                  {totalRemoved > 0 && <span className="isDel">-{totalRemoved}</span>}
                </span>
                <Icon name="chevron-down" size="xs" />
              </Button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Content align="start" className="wbDiffScopeMenu">
              {(["lastTurn", "uncommitted", "staged", "unstaged", "all"] as const).map((scope) => (
                <DropdownMenu.Item
                  key={scope}
                  className="wbScopeMenuItem"
                  onSelect={() => {
                    setSelection(null);
                    onUpdateTab({ scope, selectedCommitId: null });
                  }}
                >
                  <Icon
                    name={
                      scope === "lastTurn"
                        ? "history"
                        : scope === "staged"
                          ? "circle-plus"
                          : scope === "unstaged"
                            ? "circle-minus"
                            : "diff"
                    }
                    size="sm"
                  />
                  <span>{SCOPE_LABELS[scope]}</span>
                  {scope === "all" && (
                    <span className="wbScopeMenuStats">
                      <span className="isAdd">+{allDiffsTotals.added}</span>
                      <span className="isDel">-{allDiffsTotals.removed}</span>
                    </span>
                  )}
                  {tab.scope === scope && (
                    <span className="wbScopeMenuCheck">
                      <Icon name="check" size="xs" />
                    </span>
                  )}
                </DropdownMenu.Item>
              ))}
              <DropdownMenu.Separator />
              <DropdownMenu.Sub>
                <DropdownMenu.SubTrigger
                  className="wbScopeMenuItem"
                  data-diff-commits-trigger="true"
                >
                  <Icon name="git-branch" size="sm" />
                  <span>提交</span>
                </DropdownMenu.SubTrigger>
                <DropdownMenu.SubContent className="wbCommitSubMenu">
                  <DropdownMenu.Item
                    className="wbCommitRow"
                    onSelect={() => {
                      setSelection(null);
                      onUpdateTab({ scope: "branch", selectedCommitId: null });
                    }}
                  >
                    <span className="wbCommitTitle">所有提交</span>
                    <span className="wbScopeMenuStats">
                      <span className="isAdd">+{allDiffsTotals.added}</span>
                      <span className="isDel">-{allDiffsTotals.removed}</span>
                    </span>
                    <span
                      className={`wbCommitCheck ${tab.scope === "branch" && !tab.selectedCommitId ? "isChecked" : ""}`}
                    >
                      {tab.scope === "branch" && !tab.selectedCommitId && (
                        <Icon name="check" size="xs" />
                      )}
                    </span>
                  </DropdownMenu.Item>
                  {commits.map((commit) => {
                    const isPicked = tab.scope === "branch" && tab.selectedCommitId === commit.id;
                    return (
                      <DropdownMenu.Item
                        key={commit.id}
                        className="wbCommitRow"
                        title={`${commit.title}\n${commit.sha}`}
                        onSelect={() => {
                          setSelection(null);
                          onUpdateTab({ scope: "branch", selectedCommitId: commit.id });
                        }}
                      >
                        <span className="wbCommitTitle">{commit.title}</span>
                        <span className="wbScopeMenuStats">
                          <span className="isAdd">+{commit.added}</span>
                          {commit.removed > 0 && <span className="isDel">-{commit.removed}</span>}
                        </span>
                        <span className={`wbCommitCheck ${isPicked ? "isChecked" : ""}`}>
                          {isPicked && <Icon name="check" size="xs" />}
                        </span>
                      </DropdownMenu.Item>
                    );
                  })}
                </DropdownMenu.SubContent>
              </DropdownMenu.Sub>
            </DropdownMenu.Content>
          </DropdownMenu.Root>

          {/* Right Dropdown: Grok Build 基准分支选择 (selectable!) */}
          {layout.showBaselineAndJump && (
            <DropdownMenu.Root>
              <DropdownMenu.Trigger asChild>
                <Button
                  size="sm"
                  variant="ghost"
                  className="wbDiffBranchBtn"
                  aria-label="选择基准分支"
                  data-diff-baseline="true"
                >
                  <span>{activeBase}</span>
                  <Icon name="chevron-down" size="xs" />
                </Button>
              </DropdownMenu.Trigger>
              <DropdownMenu.Content align="start" className="wbDiffBranchMenu">
                <DropdownMenu.Label>基准分支</DropdownMenu.Label>
                {availableBaseBranches.map((candidate) => (
                  <DropdownMenu.Item
                    key={candidate}
                    className="wbScopeMenuItem"
                    onSelect={() => onUpdateTab({ branchBase: candidate })}
                  >
                    <span>{candidate}</span>
                    {candidate === baseBranch && <span className="wbBranchDefaultTag">默认</span>}
                    {activeBase === candidate && (
                      <span className="wbScopeMenuCheck">
                        <Icon name="check" size="xs" />
                      </span>
                    )}
                  </DropdownMenu.Item>
                ))}
              </DropdownMenu.Content>
            </DropdownMenu.Root>
          )}
        </div>

        <div className="wbToolbarSpacer" />

        <div className="wbToolbarGroup">
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <Button
                size="sm"
                variant="ghost"
                shape="square"
                aria-label="更多审阅操作"
                data-diff-options-trigger="true"
              >
                <Icon name="more-horizontal" size="base" />
              </Button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Content align="end">
              {(["auto", "split", "unified"] as const).map((mode) => (
                <DropdownMenu.Item key={mode} onSelect={() => onUpdateTab({ layoutMode: mode })}>
                  <Icon
                    name={
                      tab.layoutMode === mode ? "check" : mode === "split" ? "columns-2" : "rows"
                    }
                    size="sm"
                  />
                  <span>
                    {mode === "auto"
                      ? `自动布局（当前${layout.effectiveSplit ? "双栏" : "单栏"}）`
                      : `${LAYOUT_LABELS[mode]}视图`}
                  </span>
                </DropdownMenu.Item>
              ))}
              <DropdownMenu.Separator />
              <DropdownMenu.Item onSelect={onRefresh}>
                <Icon name="rotate-cw" size="sm" />
                刷新变更
              </DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Root>

          <Button
            size="sm"
            variant="ghost"
            shape="square"
            className="wbSidebarToggleBtn"
            aria-label="切换变更列表"
            title="显示或隐藏变更文件列表"
            aria-pressed={treeOpen}
            onClick={onToggleTree}
          >
            <Icon name="sidebar" size="base" />
          </Button>
        </div>
      </div>

      {/* Continuous Diff Stream (Left) + Grok Build Changed Files Tree (Right) */}
      <div className="wbSplitContainer">
        <div
          ref={scrollerRef}
          className="wbDiffStream koto-scroll-area"
          data-diff-stream="true"
          onScroll={(e) => {
            const top = Math.round(e.currentTarget.scrollTop);
            if (Math.abs(top - tab.scrollTop) >= 8) {
              onUpdateTab({ scrollTop: top });
            }
          }}
        >
          {isReadOnly && (
            <div className="wbDiffReadOnlyBanner">
              <Icon name="git-branch" size="xs" />
              <span>
                {selectedCommit
                  ? `只读提交审阅（${selectedCommit.sha.slice(0, 7)} · ${selectedCommit.title}）：仅支持阅读与引用追问`
                  : `只读提交比较（${activeBase} → ${branch}）：仅支持阅读与引用追问`}
              </span>
            </div>
          )}

          {selection && (
            <div className="wbQuoteBar wbDiffQuoteBar" data-diff-quote-bar="true">
              <span className="wbQuoteBarMeta">
                已选 {selection.filePath}:{Math.min(selection.anchorLine, selection.focusLine)}
                {selection.anchorLine !== selection.focusLine
                  ? `-${Math.max(selection.anchorLine, selection.focusLine)}`
                  : ""}
                {selection.side === "old" ? " (old)" : ""}
              </span>
              <div className="wbQuoteBarActions">
                <Button size="sm" variant="primary" onClick={quoteSelectedDiffLines}>
                  <Icon name="text-quote" size="xs" />
                  引用追问
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label="清除差异选区"
                  onClick={() => setSelection(null)}
                >
                  <Icon name="x" size="xs" />
                </Button>
              </div>
            </div>
          )}

          {visibleFiles.length === 0 ? (
            <div className="wbDiffEmpty">
              <Icon name="circle-check" size="xl" />
              <strong>当前范围没有更改</strong>
              <p>可切换比较范围或清空搜索筛选。</p>
            </div>
          ) : (
            visibleFiles.map((file) => {
              const collapsed = Boolean(tab.collapsedFiles[file.path]);
              const lang = inferLang(file.path);
              return (
                <section
                  key={file.path}
                  className="wbDiffFileCard"
                  data-diff-file={file.path}
                  data-reviewed={file.reviewed ? "true" : "false"}
                  data-staged={file.staged ? "true" : "false"}
                >
                  {/* 36px Grok Build Sticky File Header (Image 7 exact layout!) */}
                  <ContextMenu.Root>
                    <ContextMenu.Trigger asChild>
                      <header className="wbDiffFileHeader" data-diff-file-header="true">
                        <button
                          type="button"
                          className="wbDiffCollapseBtn"
                          aria-label={`${collapsed ? "展开" : "折叠"} ${file.path}`}
                          aria-expanded={!collapsed}
                          onClick={() =>
                            onUpdateTab({
                              collapsedFiles: { ...tab.collapsedFiles, [file.path]: !collapsed },
                            })
                          }
                        >
                          <span className="wbDiffFileIconSlot">
                            <span className="wbDiffFileIcon">
                              <FileIcon path={file.path} />
                            </span>
                            <span className="wbDiffChevronIcon">
                              <Icon name={collapsed ? "chevron-right" : "chevron-down"} size="xs" />
                            </span>
                          </span>
                        </button>

                        <button
                          type="button"
                          className="wbDiffFilePathBtn"
                          title={`打开文件 ${file.path}`}
                          data-diff-open-file={file.path}
                          onClick={() => onOpenFile(file.path)}
                        >
                          <span className="wbDiffFilePath">{file.path}</span>
                        </button>

                        <span className="wbDiffFileStats">
                          {file.added > 0 && <span className="isAdd">+{file.added}</span>}
                          {file.removed > 0 && <span className="isDel">-{file.removed}</span>}
                        </span>

                        <button
                          type="button"
                          className="wbDiffCopyPathBtn"
                          aria-label={`复制路径 ${file.path}`}
                          title="复制路径"
                          onClick={() => {
                            onCopyPath(file.path);
                            setCopiedPath(file.path);
                          }}
                        >
                          <Icon name={copiedPath === file.path ? "check" : "copy"} size="xs" />
                        </button>

                        <div className="wbDiffHeaderSpacer" />

                        <div className="wbDiffFileActions">
                          {file.status === "added" && (
                            <span className="wbDiffCreatedTag">已创建</span>
                          )}
                          {!isReadOnly && (
                            <>
                              <Button
                                size="sm"
                                variant="ghost"
                                shape="square"
                                aria-label={`丢弃更改 ${file.path}`}
                                title="放弃更改"
                                onClick={() => setDiscardTarget(file.path)}
                              >
                                <Icon name="undo-2" size="sm" />
                              </Button>
                              <Checkbox
                                className="wbDiffCheck"
                                aria-label={`${file.staged ? "取消暂存" : "暂存"} ${file.path}`}
                                checked={file.staged}
                                onCheckedChange={() =>
                                  onDiffAction(file.path, file.staged ? "unstage" : "stage")
                                }
                              />
                            </>
                          )}
                        </div>
                      </header>
                    </ContextMenu.Trigger>
                    <ContextMenu.Content>
                      <ContextMenu.Item onSelect={() => onOpenFile(file.path)}>
                        打开文件
                      </ContextMenu.Item>
                      <ContextMenu.Item onSelect={() => onCopyPath(file.path)}>
                        复制路径
                      </ContextMenu.Item>
                      <ContextMenu.Item onSelect={() => onDiffAction(file.path, "toggleReviewed")}>
                        {file.reviewed ? "标记为未审阅" : "标记为已审阅"}
                      </ContextMenu.Item>
                    </ContextMenu.Content>
                  </ContextMenu.Root>

                  {!collapsed && (
                    <div className="wbDiffFileBody">
                      {file.hunks.map((hunk) => {
                        const aboveOpen = Boolean(tab.expandedHidden[`${hunk.id}:above`]);
                        const belowOpen = Boolean(tab.expandedHidden[`${hunk.id}:below`]);
                        const displayLines = [
                          ...(aboveOpen ? (hunk.hiddenAboveLines ?? []) : []),
                          ...hunk.lines,
                          ...(belowOpen ? (hunk.hiddenBelowLines ?? []) : []),
                        ];

                        return (
                          <div key={hunk.id} className="wbDiffHunk">
                            {hunk.hiddenAboveCount && !aboveOpen && (
                              <button
                                type="button"
                                className="wbDiffHiddenBar"
                                onClick={() =>
                                  onUpdateTab({
                                    expandedHidden: {
                                      ...tab.expandedHidden,
                                      [`${hunk.id}:above`]: true,
                                    },
                                  })
                                }
                              >
                                <Icon name="chevrons-up-down" size="xs" />
                                <span>展开上方 {hunk.hiddenAboveCount} 行未改动代码</span>
                              </button>
                            )}

                            {layout.effectiveSplit ? (
                              <div className="wbDiffSplitTable" data-diff-mode="split">
                                {pairSplitRows(displayLines).map((pair) => {
                                  const leftSel = isLineSelected(
                                    file.path,
                                    hunk.id,
                                    "old",
                                    pair.left?.oldLine,
                                  );
                                  const rightSel = isLineSelected(
                                    file.path,
                                    hunk.id,
                                    "new",
                                    pair.right?.newLine,
                                  );
                                  return (
                                    <div key={pair.key} className="wbDiffSplitRow">
                                      <div
                                        className={`wbDiffSplitCell is-left ${pair.left ? `is-${pair.left.kind}` : "is-empty"} ${leftSel ? "isSelected" : ""}`}
                                        data-diff-side="old"
                                        data-diff-line={pair.left?.oldLine}
                                        onPointerEnter={() => {
                                          if (pair.left?.oldLine !== undefined) {
                                            extendLineSelect(
                                              file.path,
                                              hunk.id,
                                              "old",
                                              pair.left.oldLine,
                                            );
                                          }
                                        }}
                                      >
                                        <button
                                          type="button"
                                          className="wbDiffGutter"
                                          disabled={pair.left?.oldLine === undefined}
                                          aria-label={
                                            pair.left?.oldLine !== undefined
                                              ? `选择旧侧第 ${pair.left.oldLine} 行`
                                              : undefined
                                          }
                                          onPointerDown={(e) => {
                                            if (pair.left?.oldLine === undefined) return;
                                            e.preventDefault();
                                            startLineSelect(
                                              file.path,
                                              hunk.id,
                                              "old",
                                              pair.left.oldLine,
                                              e.shiftKey,
                                            );
                                          }}
                                        >
                                          {pair.left?.oldLine ?? ""}
                                        </button>
                                        <span className="wbDiffSign">
                                          {pair.left?.kind === "removed" ? "-" : " "}
                                        </span>
                                        <span className="wbDiffCode">
                                          {pair.left
                                            ? renderHighlightedDiffText(pair.left, lang)
                                            : " "}
                                        </span>
                                      </div>

                                      <div
                                        className={`wbDiffSplitCell is-right ${pair.right ? `is-${pair.right.kind}` : "is-empty"} ${rightSel ? "isSelected" : ""}`}
                                        data-diff-side="new"
                                        data-diff-line={pair.right?.newLine}
                                        onPointerEnter={() => {
                                          if (pair.right?.newLine !== undefined) {
                                            extendLineSelect(
                                              file.path,
                                              hunk.id,
                                              "new",
                                              pair.right.newLine,
                                            );
                                          }
                                        }}
                                      >
                                        <button
                                          type="button"
                                          className="wbDiffGutter"
                                          disabled={pair.right?.newLine === undefined}
                                          aria-label={
                                            pair.right?.newLine !== undefined
                                              ? `选择新侧第 ${pair.right.newLine} 行`
                                              : undefined
                                          }
                                          onPointerDown={(e) => {
                                            if (pair.right?.newLine === undefined) return;
                                            e.preventDefault();
                                            startLineSelect(
                                              file.path,
                                              hunk.id,
                                              "new",
                                              pair.right.newLine,
                                              e.shiftKey,
                                            );
                                          }}
                                        >
                                          {pair.right?.newLine ?? ""}
                                        </button>
                                        <span className="wbDiffSign">
                                          {pair.right?.kind === "added" ? "+" : " "}
                                        </span>
                                        <span className="wbDiffCode">
                                          {pair.right
                                            ? renderHighlightedDiffText(pair.right, lang)
                                            : " "}
                                        </span>
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            ) : (
                              <div className="wbDiffUnifiedTable" data-diff-mode="unified">
                                {displayLines.map((line) => {
                                  const oldSelected = isLineSelected(
                                    file.path,
                                    hunk.id,
                                    "old",
                                    line.oldLine,
                                  );
                                  const newSelected = isLineSelected(
                                    file.path,
                                    hunk.id,
                                    "new",
                                    line.newLine,
                                  );
                                  const selected = oldSelected || newSelected;
                                  const rowSide = oldSelected
                                    ? "old"
                                    : newSelected
                                      ? "new"
                                      : line.kind === "removed"
                                        ? "old"
                                        : "new";
                                  return (
                                    <div
                                      key={line.id}
                                      className={`wbDiffUnifiedRow is-${line.kind} ${selected ? "isSelected" : ""}`}
                                      data-diff-side={rowSide}
                                      data-diff-line={
                                        rowSide === "old" ? line.oldLine : line.newLine
                                      }
                                      onPointerEnter={() => {
                                        if (!selection) return;
                                        const targetNo =
                                          selection.side === "old" ? line.oldLine : line.newLine;
                                        if (targetNo !== undefined) {
                                          extendLineSelect(
                                            file.path,
                                            hunk.id,
                                            selection.side,
                                            targetNo,
                                          );
                                        }
                                      }}
                                    >
                                      <button
                                        type="button"
                                        className="wbDiffGutter is-old"
                                        disabled={line.oldLine === undefined}
                                        aria-label={
                                          line.oldLine !== undefined
                                            ? `选择旧侧第 ${line.oldLine} 行`
                                            : undefined
                                        }
                                        onPointerDown={(e) => {
                                          if (line.oldLine === undefined) return;
                                          e.preventDefault();
                                          startLineSelect(
                                            file.path,
                                            hunk.id,
                                            "old",
                                            line.oldLine,
                                            e.shiftKey,
                                          );
                                        }}
                                      >
                                        {line.oldLine ?? ""}
                                      </button>
                                      <button
                                        type="button"
                                        className="wbDiffGutter is-new"
                                        disabled={line.newLine === undefined}
                                        aria-label={
                                          line.newLine !== undefined
                                            ? `选择新侧第 ${line.newLine} 行`
                                            : undefined
                                        }
                                        onPointerDown={(e) => {
                                          if (line.newLine === undefined) return;
                                          e.preventDefault();
                                          startLineSelect(
                                            file.path,
                                            hunk.id,
                                            "new",
                                            line.newLine,
                                            e.shiftKey,
                                          );
                                        }}
                                      >
                                        {line.newLine ?? ""}
                                      </button>
                                      <span className="wbDiffSign">
                                        {line.kind === "added"
                                          ? "+"
                                          : line.kind === "removed"
                                            ? "-"
                                            : " "}
                                      </span>
                                      <span className="wbDiffCode">
                                        {renderHighlightedDiffText(line, lang)}
                                      </span>
                                    </div>
                                  );
                                })}
                              </div>
                            )}

                            {hunk.hiddenBelowCount && !belowOpen && (
                              <button
                                type="button"
                                className="wbDiffHiddenBar"
                                onClick={() =>
                                  onUpdateTab({
                                    expandedHidden: {
                                      ...tab.expandedHidden,
                                      [`${hunk.id}:below`]: true,
                                    },
                                  })
                                }
                              >
                                <Icon name="chevrons-up-down" size="xs" />
                                <span>展开下方 {hunk.hiddenBelowCount} 行未改动代码</span>
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>
              );
            })
          )}
        </div>

        {/* Grok Build Right Changed Files Sidebar (Image 7 exact layout!) */}
        {treeOpen && layout.treeMode === "overlay" && (
          <button
            type="button"
            className="wbOverlayScrim"
            aria-label="关闭变更列表浮层"
            onClick={onToggleTree}
          />
        )}

        {treeOpen && (
          <div
            className={`wbRightTree wbDiffFileList ${layout.treeMode === "overlay" ? "isOverlay" : "isDocked"}`}
            data-diff-tree-panel="true"
            data-tree-mode={layout.treeMode}
            style={{
              width: layout.treeWidth,
              maxWidth: layout.treeMode === "overlay" ? `${layout.maxOverlayWidth}px` : undefined,
            }}
          >
            {layout.treeMode === "docked" && (
              <ResizeSash
                label="变更列表宽度"
                side="left"
                reverse
                min={FILE_TREE_MIN_WIDTH}
                max={Math.max(FILE_TREE_MIN_WIDTH, workbenchWidth - FILE_BODY_MIN_WIDTH)}
                value={layout.treeWidth}
                onResize={onResizeTree}
              />
            )}

            {/* Top Search + Filter row (Image 7) */}
            <div className="wbDiffTreeSearchRow">
              <div className="wbDiffSearchBox">
                <Icon name="search" size="xs" />
                <input
                  className="wbDiffSearchInput"
                  aria-label="搜索文件"
                  placeholder="搜索文件"
                  value={tab.searchQuery}
                  onChange={(e) => onUpdateTab({ searchQuery: e.target.value })}
                />
                {tab.searchQuery && (
                  <button
                    type="button"
                    className="wbDiffSearchClear"
                    aria-label="清空搜索"
                    onClick={() => onUpdateTab({ searchQuery: "" })}
                  >
                    <Icon name="x" size="xs" />
                  </button>
                )}
              </div>
              <Button
                variant="ghost"
                size="sm"
                shape="square"
                aria-label="筛选文件"
                title={tab.filterUnreviewedOnly ? "当前：仅未审阅" : "筛选仅未审阅"}
                aria-pressed={tab.filterUnreviewedOnly}
                data-diff-filter-btn="true"
                onClick={() => onUpdateTab({ filterUnreviewedOnly: !tab.filterUnreviewedOnly })}
              >
                <Icon name="sliders" size="xs" />
              </Button>
            </div>

            {/* Summary row + Hierarchical Folder Tree (Image 7) */}
            <section className="wbTreeScroll koto-scroll-area" aria-label="变更文件列表">
              <div className="wbDiffTreeSummary">
                {!isReadOnly && (
                  <Checkbox
                    className="wbDiffCheck"
                    aria-label={allStaged ? "取消暂存全部文件" : "暂存全部文件"}
                    checked={allStaged ? true : someStaged ? "indeterminate" : false}
                    onCheckedChange={() => onStageAll(!allStaged)}
                  />
                )}
                <span>{visibleFiles.length} 个文件已更改</span>
              </div>

              <ul className="wbResetList wbDiffFolderTree">
                {groupedTree.map(({ folder, items }) => {
                  const isCollapsed = Boolean(collapsedFolders[folder]);
                  return (
                    <li key={folder} className="wbDiffFolderGroup">
                      <button
                        type="button"
                        className="wbDiffFolderRow"
                        aria-expanded={!isCollapsed}
                        onClick={() =>
                          setCollapsedFolders((prev) => ({
                            ...prev,
                            [folder]: !prev[folder],
                          }))
                        }
                      >
                        <Icon name={isCollapsed ? "chevron-right" : "chevron-down"} size="xs" />
                        <span>{folder}</span>
                      </button>

                      {!isCollapsed && (
                        <ul className="wbResetList">
                          {items.map((file) => (
                            <li key={file.path} className="wbDiffTreeFileItem">
                              {!isReadOnly && (
                                <Checkbox
                                  className="wbDiffCheck"
                                  aria-label={`列表中${file.staged ? "取消暂存" : "暂存"} ${file.path}`}
                                  checked={file.staged}
                                  onCheckedChange={() =>
                                    onDiffAction(file.path, file.staged ? "unstage" : "stage")
                                  }
                                />
                              )}
                              <button
                                type="button"
                                className={`wbTreeRow wbDiffTreeRow ${activeFilePath === file.path ? "isActive" : ""}`}
                                data-diff-tree-item={file.path}
                                onClick={() => scrollToFile(file.path)}
                              >
                                <span className="wbTreeIcon">
                                  <FileIcon path={file.path} />
                                </span>
                                <span className="wbTreeLabel">{basename(file.path)}</span>
                                <span className="wbDiffTreeMeta">
                                  {file.added > 0 && <span className="isAdd">+{file.added}</span>}
                                  <span
                                    className={`wbGitBadge is-${file.status}`}
                                    title={
                                      file.status === "added"
                                        ? "新增"
                                        : file.status === "deleted"
                                          ? "删除"
                                          : "修改"
                                    }
                                  >
                                    {file.status === "added"
                                      ? "+"
                                      : file.status === "deleted"
                                        ? "-"
                                        : "M"}
                                  </span>
                                </span>
                              </button>
                            </li>
                          ))}
                        </ul>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          </div>
        )}
      </div>

      {/* Discard Confirmation Dialog */}
      <AlertDialog.Root
        open={discardTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDiscardTarget(null);
        }}
      >
        <AlertDialog.Content className="sheet wbDiscardDialog">
          <AlertDialog.Title>丢弃更改？</AlertDialog.Title>
          <AlertDialog.Description>
            将丢弃「{discardTarget}」的未提交更改（仅影响本演示状态，不会修改本机文件）。
          </AlertDialog.Description>
          <div className="wbDiscardActions">
            <AlertDialog.Cancel asChild>
              <Button variant="secondary">取消</Button>
            </AlertDialog.Cancel>
            <AlertDialog.Action asChild>
              <Button
                variant="danger"
                onClick={() => {
                  if (discardTarget) {
                    onDiffAction(discardTarget, "discard");
                    setDiscardTarget(null);
                  }
                }}
              >
                确认丢弃
              </Button>
            </AlertDialog.Action>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Root>
    </div>
  );
}
