import { AlertDialog, Button, DropdownMenu, FileIcon, Icon, Input } from "@koto/design";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { SyntaxHighlightedLine } from "./rich-content.tsx";
import type { DiffLineEntry, MockDiffFile } from "./workbench-mock-data.ts";
import {
  basename,
  computeDiffLayout,
  type DiffLayoutMode,
  type DiffScope,
  type DiffWorkbenchTab,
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
  onToggleTree: () => void;
  onResizeTree: (width: number) => void;
  onUpdateTab: (patch: Partial<DiffWorkbenchTab>) => void;
  onDiffAction: (path: string, action: "stage" | "unstage" | "discard" | "toggleReviewed") => void;
  onRefresh: () => void;
  onOpenFile: (path: string) => void;
  onQuoteToDraft: (reference: string, snippet?: string) => void;
  onCopyPath: (path: string) => void;
}

const SCOPE_LABELS: Record<DiffScope, string> = {
  uncommitted: "全部未提交",
  unstaged: "未暂存",
  staged: "已暂存",
  branch: "分支比较",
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
    const cur = lines[i]!;
    if (cur.kind === "context") {
      rows.push({ key: cur.id, left: cur, right: cur });
      i += 1;
      continue;
    }
    const removed: DiffLineEntry[] = [];
    const added: DiffLineEntry[] = [];
    while (i < lines.length && lines[i]!.kind === "removed") {
      removed.push(lines[i]!);
      i += 1;
    }
    while (i < lines.length && lines[i]!.kind === "added") {
      added.push(lines[i]!);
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

export function WorkbenchDiff({
  tab,
  diffs,
  workbenchWidth,
  treeOpen,
  treeWidth,
  branch,
  baseBranch,
  onToggleTree,
  onResizeTree,
  onUpdateTab,
  onDiffAction,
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

  const scrollerRef = useRef<HTMLDivElement>(null);
  const sashOriginRef = useRef({ x: 0, width: treeWidth });

  const layout = computeDiffLayout(workbenchWidth, treeWidth, treeOpen, tab.layoutMode);
  const isReadOnly = tab.scope === "branch";

  const scopedFiles = useMemo(() => filterDiffsByScope(diffs, tab.scope), [diffs, tab.scope]);
  const visibleFiles = useMemo(() => {
    const q = tab.searchQuery.trim().toLowerCase();
    return scopedFiles.filter((file) => {
      if (tab.filterUnreviewedOnly && file.reviewed) return false;
      if (q && !file.path.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [scopedFiles, tab.filterUnreviewedOnly, tab.searchQuery]);

  const reviewedCount = scopedFiles.filter((f) => f.reviewed).length;
  const totalAdded = scopedFiles.reduce((sum, f) => sum + f.added, 0);
  const totalRemoved = scopedFiles.reduce((sum, f) => sum + f.removed, 0);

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

  // Restore scroll position on mount / tab change
  useEffect(() => {
    void tab.id;
    const el = scrollerRef.current;
    if (el) el.scrollTop = scrollTopRef.current;
  }, [tab.id]);

  function scrollToFile(filePath: string) {
    setActiveFilePath(filePath);
    // Ensure file is expanded if user clicked it in the tree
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

  function jumpNextUnreviewed() {
    const unreviewed = scopedFiles.filter((f) => !f.reviewed);
    if (unreviewed.length === 0) return;
    const curIdx = unreviewed.findIndex((f) => f.path === activeFilePath);
    const next = unreviewed[(curIdx + 1) % unreviewed.length] ?? unreviewed[0];
    if (next) scrollToFile(next.path);
  }

  function startLineSelect(
    filePath: string,
    hunkId: string,
    side: "old" | "new",
    lineNo: number,
    shiftKey: boolean,
  ) {
    // Strictly forbid cross-file, cross-side, or cross-hidden-hunk selection!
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
    // Enforce same file, same hunk (no cross-hidden-line), same side!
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
      {/* 44px Progressive-Disclosure Diff Toolbar (480px & 620px tiers) */}
      <div className="wbToolbar wbDiffToolbar" role="toolbar" aria-label="变更审阅工具栏">
        <div className="wbToolbarGroup">
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <Button
                size="sm"
                variant="secondary"
                aria-label="比较范围"
                data-diff-scope-trigger="true"
              >
                <span>{SCOPE_LABELS[tab.scope]}</span>
                <span className="wbDiffToolbarStats">
                  <span className="isAdd">+{totalAdded}</span>
                  <span className="isDel">-{totalRemoved}</span>
                </span>
                <Icon name="chevron-down" size="xs" />
              </Button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Content align="start">
              {(["uncommitted", "unstaged", "staged", "branch"] as const).map((scope) => (
                <DropdownMenu.Item
                  key={scope}
                  onSelect={() => {
                    setSelection(null);
                    onUpdateTab({ scope });
                  }}
                >
                  <Icon
                    name={
                      tab.scope === scope ? "check" : scope === "branch" ? "git-branch" : "diff"
                    }
                    size="sm"
                  />
                  <span>
                    {SCOPE_LABELS[scope]}
                    {scope === "branch" ? "（只读）" : ""}
                  </span>
                </DropdownMenu.Item>
              ))}
            </DropdownMenu.Content>
          </DropdownMenu.Root>

          {layout.showBaselineAndJump && (
            <>
              <span className="wbDiffBaselinePill" data-diff-baseline="true">
                <Icon name="git-branch" size="xs" />
                <span>
                  {tab.scope === "branch" ? `${baseBranch} → ${branch}` : `基线 ${baseBranch}`}
                </span>
              </span>
              <Button
                size="sm"
                variant="ghost"
                aria-label="下一未审阅"
                title="跳转到下一个未审阅文件"
                data-diff-next-unreviewed="true"
                disabled={reviewedCount >= scopedFiles.length}
                onClick={jumpNextUnreviewed}
              >
                <Icon name="circle-chevron-down" size="xs" />
                <span>未审阅 ({Math.max(0, scopedFiles.length - reviewedCount)})</span>
              </Button>
            </>
          )}
        </div>

        <div className="wbToolbarSpacer" />

        <div className="wbToolbarGroup">
          {layout.showFilterAndRefresh && (
            <>
              <Button
                size="sm"
                variant="ghost"
                aria-pressed={tab.filterUnreviewedOnly}
                data-diff-filter-btn="true"
                onClick={() => onUpdateTab({ filterUnreviewedOnly: !tab.filterUnreviewedOnly })}
              >
                <span>仅未审阅</span>
              </Button>
              <Button
                size="sm"
                variant="ghost"
                shape="square"
                aria-label="刷新变更"
                title="刷新变更"
                data-diff-refresh-btn="true"
                onClick={onRefresh}
              >
                <Icon name="rotate-cw" size="sm" />
              </Button>
            </>
          )}

          {/* Layout mode: Auto / Split / Unified */}
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <Button
                size="sm"
                variant="ghost"
                aria-label="视图模式"
                data-diff-layout-trigger="true"
                title={`当前：${layout.effectiveSplit ? "双栏" : "单栏"}`}
              >
                <Icon name={layout.effectiveSplit ? "columns-2" : "rows"} size="sm" />
                <span>
                  {tab.layoutMode === "auto"
                    ? layout.effectiveSplit
                      ? "双栏"
                      : "单栏"
                    : LAYOUT_LABELS[tab.layoutMode]}
                </span>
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
                      ? `自动（当前${layout.effectiveSplit ? "双栏" : "单栏"}）`
                      : LAYOUT_LABELS[mode]}
                  </span>
                </DropdownMenu.Item>
              ))}
            </DropdownMenu.Content>
          </DropdownMenu.Root>

          {(!layout.showBaselineAndJump || !layout.showFilterAndRefresh) && (
            <DropdownMenu.Root>
              <DropdownMenu.Trigger asChild>
                <Button size="sm" variant="ghost" shape="square" aria-label="更多审阅操作">
                  <Icon name="more-horizontal" size="base" />
                </Button>
              </DropdownMenu.Trigger>
              <DropdownMenu.Content align="end">
                {!layout.showBaselineAndJump && (
                  <DropdownMenu.Item onSelect={jumpNextUnreviewed}>
                    <Icon name="circle-chevron-down" size="sm" />
                    下一未审阅
                  </DropdownMenu.Item>
                )}
                {!layout.showFilterAndRefresh && (
                  <>
                    <DropdownMenu.Item
                      onSelect={() =>
                        onUpdateTab({ filterUnreviewedOnly: !tab.filterUnreviewedOnly })
                      }
                    >
                      <Icon name={tab.filterUnreviewedOnly ? "check" : "circle"} size="sm" />
                      仅未审阅
                    </DropdownMenu.Item>
                    <DropdownMenu.Item onSelect={onRefresh}>
                      <Icon name="rotate-cw" size="sm" />
                      刷新变更
                    </DropdownMenu.Item>
                  </>
                )}
              </DropdownMenu.Content>
            </DropdownMenu.Root>
          )}

          <Button
            size="sm"
            variant="ghost"
            shape="square"
            aria-label="切换变更列表"
            title="显示或隐藏变更文件列表"
            aria-pressed={treeOpen}
            onClick={onToggleTree}
          >
            <Icon name="sidebar" size="base" />
          </Button>
        </div>
      </div>

      {/* Main Continuous Diff Stream (Left) + Independent Changed Files List (Right) */}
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
                只读分支比较（{baseBranch} → {branch}）：仅支持阅读、标记审阅与引用追问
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
              <strong>当前范围没有待审阅的变更</strong>
              <p>可切换比较范围或取消「仅未审阅」筛选。</p>
            </div>
          ) : (
            visibleFiles.map((file) => {
              const collapsed = Boolean(tab.collapsedFiles[file.path]);
              const lang = inferLang(file.path);
              return (
                <section
                  key={file.path}
                  className={`wbDiffFileCard ${file.reviewed ? "isReviewed" : ""}`}
                  data-diff-file={file.path}
                  data-reviewed={file.reviewed ? "true" : "false"}
                  data-staged={file.staged ? "true" : "false"}
                >
                  {/* 36px Sticky File Header (Grok Build 3.35.4 icon<->chevron swap + copy path + actions) */}
                  <header className="wbDiffFileHeader" data-diff-file-header="true">
                    <button
                      type="button"
                      className="wbDiffHeaderToggle"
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
                      <span className="wbDiffFilePath">{file.path}</span>
                    </button>

                    <span className="wbDiffFileStats">
                      <span className="isAdd">+{file.added}</span>
                      <span className="isDel">-{file.removed}</span>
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
                      {!isReadOnly && (
                        <>
                          {file.staged ? (
                            <Button
                              size="sm"
                              variant="ghost"
                              aria-label={`取消暂存 ${file.path}`}
                              onClick={() => onDiffAction(file.path, "unstage")}
                            >
                              取消暂存
                            </Button>
                          ) : (
                            <Button
                              size="sm"
                              variant="ghost"
                              aria-label={`暂存 ${file.path}`}
                              onClick={() => onDiffAction(file.path, "stage")}
                            >
                              暂存
                            </Button>
                          )}
                          <Button
                            size="sm"
                            variant="ghost"
                            shape="square"
                            aria-label={`丢弃更改 ${file.path}`}
                            title="丢弃更改"
                            onClick={() => setDiscardTarget(file.path)}
                          >
                            <Icon name="trash" size="xs" />
                          </Button>
                        </>
                      )}
                      <Button
                        size="sm"
                        variant="ghost"
                        shape="square"
                        aria-label={`打开文件 ${file.path}`}
                        title="在文件页签打开"
                        onClick={() => onOpenFile(file.path)}
                      >
                        <Icon name="square-arrow-up-right" size="xs" />
                      </Button>
                      <Button
                        size="sm"
                        variant={file.reviewed ? "secondary" : "ghost"}
                        aria-pressed={file.reviewed}
                        aria-label={`${file.reviewed ? "取消已审阅" : "标记已审阅"} ${file.path}`}
                        onClick={() => onDiffAction(file.path, "toggleReviewed")}
                      >
                        <Icon name={file.reviewed ? "circle-check" : "circle"} size="xs" />
                        <span>{file.reviewed ? "已审阅" : "审阅"}</span>
                      </Button>
                    </div>
                  </header>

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

                            <div className="wbDiffHunkHeader">{hunk.header}</div>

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

        {/* Right Changed Files List (Independent of file browser tree!) */}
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
              <input
                type="range"
                className="wbTreeSash"
                aria-label="变更列表宽度"
                min={FILE_TREE_MIN_WIDTH}
                max={Math.max(FILE_TREE_MIN_WIDTH, workbenchWidth - FILE_BODY_MIN_WIDTH)}
                value={layout.treeWidth}
                onChange={(e) => onResizeTree(e.target.valueAsNumber)}
                onPointerDown={(e) => {
                  e.preventDefault();
                  sashOriginRef.current = { x: e.clientX, width: layout.treeWidth };
                  e.currentTarget.setPointerCapture(e.pointerId);
                }}
                onPointerMove={(e) => {
                  if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
                  const delta = sashOriginRef.current.x - e.clientX;
                  const maxW = Math.max(FILE_TREE_MIN_WIDTH, workbenchWidth - FILE_BODY_MIN_WIDTH);
                  onResizeTree(
                    Math.max(
                      FILE_TREE_MIN_WIDTH,
                      Math.min(maxW, sashOriginRef.current.width + delta),
                    ),
                  );
                }}
              />
            )}
            <div className="wbTreeHeader">
              <span className="wbTreeRootTitle">
                已审阅 {reviewedCount} / {scopedFiles.length}
              </span>
              {layout.treeMode === "overlay" && (
                <Button
                  variant="ghost"
                  size="sm"
                  shape="square"
                  aria-label="收起变更列表"
                  onClick={onToggleTree}
                >
                  <Icon name="x" size="xs" />
                </Button>
              )}
            </div>
            {layout.showFilterAndRefresh && (
              <div className="wbTreeSearchWrap">
                <Input
                  aria-label="筛选变更文件"
                  placeholder="筛选文件…"
                  value={tab.searchQuery}
                  onChange={(e) => onUpdateTab({ searchQuery: e.target.value })}
                />
              </div>
            )}
            {(tab.searchQuery.trim() || tab.filterUnreviewedOnly) &&
              !layout.showFilterAndRefresh && (
                <div className="wbTreeSearchWrap">
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => onUpdateTab({ searchQuery: "", filterUnreviewedOnly: false })}
                  >
                    <Icon name="x" size="xs" />
                    清除筛选
                  </Button>
                </div>
              )}
            <ul className="wbTreeScroll koto-scroll-area wbResetList" aria-label="变更文件列表">
              {visibleFiles.map((file) => (
                <li key={file.path}>
                  <button
                    type="button"
                    className={`wbTreeRow wbDiffTreeRow ${activeFilePath === file.path ? "isActive" : ""} ${file.reviewed ? "isReviewed" : ""}`}
                    data-diff-tree-item={file.path}
                    onClick={() => scrollToFile(file.path)}
                  >
                    <span className="wbTreeIcon">
                      <FileIcon path={file.path} />
                    </span>
                    <span className={`wbTreeLabel isStatus-${file.status}`}>
                      {basename(file.path)}
                    </span>
                    <span className="wbDiffTreeMeta">
                      {file.reviewed && <Icon name="check" size="xs" />}
                      <span className="isAdd">+{file.added}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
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
