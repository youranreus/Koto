import { Button, ContextMenu, DropdownMenu, FileIcon, Icon, Input } from "@koto/design";
import { useEffect, useMemo, useRef, useState } from "react";
import { RichMarkdown, SyntaxHighlightedLine } from "./rich-content.tsx";
import type { MockFileNode, SessionWorkbenchFixtures } from "./workbench-mock-data.ts";
import {
  basename,
  computeFileTreeLayout,
  dirname,
  FILE_BODY_MIN_WIDTH,
  FILE_TREE_MIN_WIDTH,
  type FileWorkbenchTab,
  formatSourceQuote,
  isPreviewablePath,
} from "./workbench-state.ts";

export interface WorkbenchFilesProps {
  tab: FileWorkbenchTab;
  fixtures: SessionWorkbenchFixtures;
  workbenchWidth: number;
  treeOpen: boolean;
  treeWidth: number;
  expandedDirs: Record<string, boolean>;
  duplicateBasename: boolean;
  onToggleTree: () => void;
  onResizeTree: (width: number) => void;
  onToggleDir: (path: string) => void;
  onOpenFile: (path: string, opts: { preview: boolean; line?: number | undefined }) => void;
  onOpenHtmlPreview: (title: string, html: string) => void;
  onNavigateHistory: (dir: "back" | "forward") => void;
  onUpdateTab: (patch: Partial<FileWorkbenchTab>) => void;
  onQuoteToDraft: (reference: string, snippet?: string) => void;
  onCopyPath: (path: string) => void;
}

function FileTreeBranch({
  nodes,
  depth,
  activePath,
  expandedDirs,
  onToggleDir,
  onOpenFile,
  onQuoteToDraft,
  onCopyPath,
}: {
  nodes: readonly MockFileNode[];
  depth: number;
  activePath: string | null;
  expandedDirs: Record<string, boolean>;
  onToggleDir: (path: string) => void;
  onOpenFile: (path: string, preview: boolean) => void;
  onQuoteToDraft: (reference: string) => void;
  onCopyPath: (path: string) => void;
}) {
  return (
    <>
      {nodes.map((node) => {
        const isDir = node.kind === "directory";
        const isExpanded = expandedDirs[node.path] ?? true;
        const isActive = !isDir && node.path === activePath;
        return (
          <div key={node.path} className="wbTreeNode">
            <ContextMenu.Root>
              <ContextMenu.Trigger asChild>
                <button
                  type="button"
                  className={`wbTreeRow ${isActive ? "isActive" : ""}`}
                  style={{ paddingLeft: 8 + depth * 14 }}
                  data-tree-path={node.path}
                  data-tree-kind={node.kind}
                  aria-current={isActive ? "true" : undefined}
                  aria-expanded={isDir ? isExpanded : undefined}
                  onClick={() => {
                    if (isDir) {
                      onToggleDir(node.path);
                    } else {
                      onOpenFile(node.path, true);
                    }
                  }}
                  onDoubleClick={() => {
                    if (!isDir) {
                      onOpenFile(node.path, false);
                    }
                  }}
                >
                  {isDir ? (
                    <span className="wbTreeChevron">
                      <Icon name={isExpanded ? "chevron-down" : "chevron-right"} size="xs" />
                    </span>
                  ) : (
                    <span className="wbTreeChevronSpacer" aria-hidden="true" />
                  )}
                  <span className="wbTreeIcon">
                    {isDir ? (
                      <Icon name={isExpanded ? "folder-open" : "folder"} size="sm" />
                    ) : (
                      <FileIcon path={node.path} />
                    )}
                  </span>
                  <span className="wbTreeLabel">{node.name}</span>
                </button>
              </ContextMenu.Trigger>
              <ContextMenu.Content>
                {!isDir && (
                  <ContextMenu.Item onSelect={() => onOpenFile(node.path, false)}>
                    <Icon name="pin" size="sm" />
                    固定打开文件
                  </ContextMenu.Item>
                )}
                <ContextMenu.Item
                  onSelect={() => onQuoteToDraft(isDir ? `${node.path}/` : node.path)}
                >
                  <Icon name="text-quote" size="sm" />
                  {isDir ? "引用目录" : "引用文件"}
                </ContextMenu.Item>
                <ContextMenu.Separator />
                <ContextMenu.Item onSelect={() => onCopyPath(node.path)}>
                  <Icon name="copy" size="sm" />
                  复制相对路径
                </ContextMenu.Item>
              </ContextMenu.Content>
            </ContextMenu.Root>
            {isDir && isExpanded && node.children && (
              <FileTreeBranch
                nodes={node.children}
                depth={depth + 1}
                activePath={activePath}
                expandedDirs={expandedDirs}
                onToggleDir={onToggleDir}
                onOpenFile={onOpenFile}
                onQuoteToDraft={onQuoteToDraft}
                onCopyPath={onCopyPath}
              />
            )}
          </div>
        );
      })}
    </>
  );
}

export function WorkbenchFiles({
  tab,
  fixtures,
  workbenchWidth,
  treeOpen,
  treeWidth,
  expandedDirs,
  duplicateBasename,
  onToggleTree,
  onResizeTree,
  onToggleDir,
  onOpenFile,
  onOpenHtmlPreview,
  onNavigateHistory,
  onUpdateTab,
  onQuoteToDraft,
  onCopyPath,
}: WorkbenchFilesProps) {
  const [selectedRange, setSelectedRange] = useState<{ start: number; end: number } | null>(null);
  const [draggingLine, setDraggingLine] = useState<number | null>(null);
  const [activeMatchIdx, setActiveMatchIdx] = useState(0);
  const [goToLineOpen, setGoToLineOpen] = useState(false);
  const [goToLineDraft, setGoToLineDraft] = useState("");

  const bodyRef = useRef<HTMLDivElement>(null);
  const findInputRef = useRef<HTMLInputElement>(null);
  const goToLineInputRef = useRef<HTMLInputElement>(null);
  const sashOriginRef = useRef({ x: 0, width: treeWidth });
  const handledLocateNonceRef = useRef(tab.locateNonce);

  const fileNode = tab.path ? fixtures.filesByPath[tab.path] : undefined;
  const content = fileNode?.content ?? "";
  const lines = useMemo(() => (content ? content.split("\n") : []), [content]);
  const previewable = isPreviewablePath(tab.path);
  const canBack = tab.historyIndex > 0;
  const canForward = tab.historyIndex >= 0 && tab.historyIndex < tab.history.length - 1;
  const narrowToolbar = workbenchWidth < 440;

  const treeLayout = computeFileTreeLayout(workbenchWidth, treeWidth, treeOpen);

  const scrollTopRef = useRef(tab.scrollTop);
  scrollTopRef.current = tab.scrollTop;

  // Reset line selection when switching files
  useEffect(() => {
    void tab.path;
    setSelectedRange(null);
    setDraggingLine(null);
    setActiveMatchIdx(0);
  }, [tab.path]);

  // Restore saved reading scroll position on mount / path switch, OR jump when an explicit locate arrives
  useEffect(() => {
    void [tab.id, tab.path];
    const scroller = bodyRef.current;
    if (!scroller) return;
    const isFreshLocate =
      tab.locateNonce > 0 &&
      (handledLocateNonceRef.current !== tab.locateNonce || scrollTopRef.current === 0);
    handledLocateNonceRef.current = tab.locateNonce;
    if (isFreshLocate && tab.highlightLine && tab.viewMode === "source") {
      const row = scroller.querySelector<HTMLElement>(`[data-source-line="${tab.highlightLine}"]`);
      if (row) {
        row.scrollIntoView({ block: "center" });
        return;
      }
    }
    scroller.scrollTop = scrollTopRef.current;
  }, [tab.id, tab.path, tab.highlightLine, tab.locateNonce, tab.viewMode]);

  useEffect(() => {
    if (tab.findOpen) {
      requestAnimationFrame(() => findInputRef.current?.focus());
    }
  }, [tab.findOpen]);

  useEffect(() => {
    if (goToLineOpen) {
      requestAnimationFrame(() => goToLineInputRef.current?.focus());
    }
  }, [goToLineOpen]);

  // Finish drag selection on window pointerup
  useEffect(() => {
    if (draggingLine === null) return;
    const stop = () => setDraggingLine(null);
    window.addEventListener("pointerup", stop);
    return () => window.removeEventListener("pointerup", stop);
  }, [draggingLine]);

  // Find matches in current file
  const matchLines = useMemo(() => {
    const q = tab.findQuery.trim().toLowerCase();
    if (!q) return [];
    const found: number[] = [];
    lines.forEach((line, idx) => {
      if (line.toLowerCase().includes(q)) found.push(idx + 1);
    });
    return found;
  }, [lines, tab.findQuery]);

  const currentMatchLine =
    matchLines.length > 0 ? matchLines[activeMatchIdx % matchLines.length] : null;

  function jumpToMatch(nextIdx: number) {
    if (matchLines.length === 0) return;
    const wrapped = ((nextIdx % matchLines.length) + matchLines.length) % matchLines.length;
    setActiveMatchIdx(wrapped);
    const targetLine = matchLines[wrapped];
    if (targetLine !== undefined) {
      onUpdateTab({
        viewMode: "source",
        highlightLine: targetLine,
        locateNonce: tab.locateNonce + 1,
      });
    }
  }

  function submitGoToLine() {
    const parsed = Number.parseInt(goToLineDraft.trim(), 10);
    if (!Number.isFinite(parsed) || parsed < 1) return;
    const target = Math.min(Math.max(1, parsed), Math.max(1, lines.length));
    onUpdateTab({
      viewMode: "source",
      highlightLine: target,
      locateNonce: tab.locateNonce + 1,
    });
    setGoToLineOpen(false);
    setGoToLineDraft("");
  }

  function quoteCurrentSelection(includeSnippet = true) {
    if (!tab.path) return;
    const lo = selectedRange
      ? Math.min(selectedRange.start, selectedRange.end)
      : (tab.highlightLine ?? 1);
    const hi = selectedRange ? Math.max(selectedRange.start, selectedRange.end) : lo;
    const picked = lines.slice(Math.max(0, lo - 1), hi);
    const { reference, snippet } = formatSourceQuote(tab.path, lo, hi, picked);
    onQuoteToDraft(reference, includeSnippet ? snippet : undefined);
  }

  // Empty file tab -> show full directory tree!
  if (!tab.path || !fileNode) {
    return (
      <div className="wbFilesEmpty" data-workbench-files-empty="true">
        <div className="wbFilesEmptyHeader">
          <div className="wbTreeRootLabel">
            <Icon name="folder-open" size="sm" />
            <span>{fixtures.rootLabel}</span>
            <small>{fixtures.device}</small>
          </div>
          <small className="wbFilesHint">单击预览 · 双击固定页签</small>
        </div>
        <div className="wbTreeScroll koto-scroll-area" role="tree" aria-label="项目目录">
          <FileTreeBranch
            nodes={fixtures.tree}
            depth={0}
            activePath={null}
            expandedDirs={expandedDirs}
            onToggleDir={onToggleDir}
            onOpenFile={(p, preview) => onOpenFile(p, { preview })}
            onQuoteToDraft={(ref) => onQuoteToDraft(ref)}
            onCopyPath={onCopyPath}
          />
        </div>
      </div>
    );
  }

  const fileDir = dirname(tab.path);
  const digits = Math.max(2, String(lines.length).length);
  const selLo = selectedRange ? Math.min(selectedRange.start, selectedRange.end) : null;
  const selHi = selectedRange ? Math.max(selectedRange.start, selectedRange.end) : null;

  return (
    <div
      className="wbFilesRoot"
      data-workbench-file-path={tab.path}
      data-workbench-file-mode={tab.viewMode}
      data-tree-mode={treeLayout.mode}
      data-tree-open={treeOpen ? "true" : "false"}
    >
      {/* 44px File Toolbar: Back, Forward, Filename, Spacer, Preview/Source, More, Find, Tree */}
      <div className="wbToolbar wbFileToolbar" role="toolbar" aria-label="文件工具栏">
        <div className="wbToolbarGroup">
          <Button
            variant="ghost"
            size="sm"
            shape="square"
            aria-label="后退"
            title="后退"
            disabled={!canBack}
            onClick={() => onNavigateHistory("back")}
          >
            <Icon name="chevron-left" size="base" />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            shape="square"
            aria-label="前进"
            title="前进"
            disabled={!canForward}
            onClick={() => onNavigateHistory("forward")}
          >
            <Icon name="chevron-right" size="base" />
          </Button>
        </div>

        <div className="wbFileTitleWrap" title={`${fixtures.directory}/${tab.path}`}>
          <FileIcon path={tab.path} />
          <span className="wbFileTitleName">{basename(tab.path)}</span>
          {(duplicateBasename || fileDir) && (
            <span className="wbFileTitleDir">{fileDir || "."}</span>
          )}
        </div>

        <div className="wbToolbarSpacer" />

        <div className="wbToolbarGroup">
          {fileNode.language === "html" && (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => onOpenHtmlPreview(basename(tab.path ?? "HTML 预览"), content)}
            >
              <Icon name="layout-template" size="xs" />
              预览 HTML
            </Button>
          )}
          {previewable && !narrowToolbar && (
            <fieldset className="wbModePill" aria-label="显示模式">
              <button
                type="button"
                className={tab.viewMode === "preview" ? "isSelected" : ""}
                aria-pressed={tab.viewMode === "preview"}
                onClick={() => onUpdateTab({ viewMode: "preview" })}
              >
                预览
              </button>
              <button
                type="button"
                className={tab.viewMode === "source" ? "isSelected" : ""}
                aria-pressed={tab.viewMode === "source"}
                onClick={() => onUpdateTab({ viewMode: "source" })}
              >
                源码
              </button>
            </fieldset>
          )}

          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <Button
                variant="ghost"
                size="sm"
                shape="square"
                aria-label="文件操作"
                title="文件操作"
              >
                <Icon name="more-horizontal" size="base" />
              </Button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Content align="end">
              {previewable && narrowToolbar && (
                <>
                  <DropdownMenu.Item
                    onSelect={() =>
                      onUpdateTab({ viewMode: tab.viewMode === "preview" ? "source" : "preview" })
                    }
                  >
                    <Icon name={tab.viewMode === "preview" ? "code" : "file-text"} size="sm" />
                    {tab.viewMode === "preview" ? "切换至源码" : "切换至预览"}
                  </DropdownMenu.Item>
                  <DropdownMenu.Separator />
                </>
              )}
              <DropdownMenu.Item
                onSelect={() => {
                  setGoToLineOpen(true);
                  setGoToLineDraft(String(tab.highlightLine ?? 1));
                }}
              >
                <Icon name="corner-down-right" size="sm" />
                转到行…
              </DropdownMenu.Item>
              <DropdownMenu.Item onSelect={() => quoteCurrentSelection(true)}>
                <Icon name="text-quote" size="sm" />
                引用当前行到对话
              </DropdownMenu.Item>
              <DropdownMenu.Item
                onSelect={() => {
                  if (tab.path) onQuoteToDraft(tab.path);
                }}
              >
                <Icon name="file" size="sm" />
                引用整个文件
              </DropdownMenu.Item>
              <DropdownMenu.Separator />
              <DropdownMenu.Item
                onSelect={() => {
                  if (tab.path) onCopyPath(tab.path);
                }}
              >
                <Icon name="copy" size="sm" />
                复制路径
              </DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Root>

          <Button
            variant="ghost"
            size="sm"
            shape="square"
            aria-label="查找"
            title="在文件中查找"
            aria-pressed={tab.findOpen}
            onClick={() => {
              const nextOpen = !tab.findOpen;
              onUpdateTab({
                findOpen: nextOpen,
                viewMode: nextOpen ? "source" : tab.viewMode,
              });
            }}
          >
            <Icon name="search" size="base" />
          </Button>

          <Button
            variant="ghost"
            size="sm"
            shape="square"
            aria-label="切换目录"
            title="显示或隐藏目录"
            aria-pressed={treeOpen}
            onClick={onToggleTree}
          >
            <Icon name="sidebar" size="base" />
          </Button>
        </div>
      </div>

      {/* Inline Find Bar */}
      {tab.findOpen && (
        <div className="wbFindBar" data-file-find-bar="true">
          <Icon name="search" size="xs" />
          <Input
            ref={findInputRef}
            className="wbFindInput"
            aria-label="在文件中查找"
            placeholder="在文件中查找…"
            value={tab.findQuery}
            onChange={(e) => {
              const val = e.target.value;
              setActiveMatchIdx(0);
              onUpdateTab({ findQuery: val, viewMode: "source" });
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                jumpToMatch(e.shiftKey ? activeMatchIdx - 1 : activeMatchIdx + 1);
              } else if (e.key === "Escape") {
                e.preventDefault();
                onUpdateTab({ findOpen: false, findQuery: "" });
              }
            }}
          />
          <span className="wbFindCount">
            {tab.findQuery.trim()
              ? matchLines.length > 0
                ? `${(activeMatchIdx % matchLines.length) + 1} / ${matchLines.length}`
                : "0 项"
              : ""}
          </span>
          <Button
            variant="ghost"
            size="sm"
            shape="square"
            aria-label="上一处匹配"
            disabled={matchLines.length === 0}
            onClick={() => jumpToMatch(activeMatchIdx - 1)}
          >
            <Icon name="chevron-up" size="xs" />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            shape="square"
            aria-label="下一处匹配"
            disabled={matchLines.length === 0}
            onClick={() => jumpToMatch(activeMatchIdx + 1)}
          >
            <Icon name="chevron-down" size="xs" />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            shape="square"
            aria-label="关闭查找"
            onClick={() => onUpdateTab({ findOpen: false, findQuery: "" })}
          >
            <Icon name="x" size="xs" />
          </Button>
        </div>
      )}

      {/* Inline Go-to-Line Bar */}
      {goToLineOpen && (
        <form
          className="wbFindBar"
          data-file-goto-bar="true"
          onSubmit={(e) => {
            e.preventDefault();
            submitGoToLine();
          }}
        >
          <Icon name="corner-down-right" size="xs" />
          <Input
            ref={goToLineInputRef}
            className="wbFindInput"
            type="number"
            min={1}
            max={Math.max(1, lines.length)}
            aria-label="指定行号"
            placeholder={`输入行号（1–${Math.max(1, lines.length)}）`}
            value={goToLineDraft}
            onChange={(e) => setGoToLineDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                setGoToLineOpen(false);
              }
            }}
          />
          <Button size="sm" variant="primary" type="submit">
            定位
          </Button>
          <Button
            variant="ghost"
            size="sm"
            shape="square"
            aria-label="关闭行号定位"
            onClick={() => setGoToLineOpen(false)}
          >
            <Icon name="x" size="xs" />
          </Button>
        </form>
      )}

      {/* Body Left + Directory Tree Right */}
      <div className="wbSplitContainer">
        <div
          ref={bodyRef}
          className="wbFileBody koto-scroll-area"
          data-file-body="true"
          onScroll={(e) => {
            const top = Math.round(e.currentTarget.scrollTop);
            if (Math.abs(top - tab.scrollTop) >= 8) {
              onUpdateTab({ scrollTop: top });
            }
          }}
        >
          {/* Floating / inline line selection or located-line quote bar */}
          {tab.viewMode === "source" && (selectedRange || tab.highlightLine) && (
            <div className="wbQuoteBar" data-source-quote-bar="true">
              <span className="wbQuoteBarMeta">
                {selectedRange
                  ? selLo === selHi
                    ? `已选第 ${selLo} 行`
                    : `已选第 ${selLo}–${selHi} 行`
                  : `已定位 ${tab.path}:${tab.highlightLine}`}
              </span>
              <div className="wbQuoteBarActions">
                <Button size="sm" variant="primary" onClick={() => quoteCurrentSelection(true)}>
                  <Icon name="text-quote" size="xs" />
                  引用追问
                </Button>
                <Button size="sm" variant="secondary" onClick={() => quoteCurrentSelection(false)}>
                  引用到对话
                </Button>
                {selectedRange && (
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label="清除选区"
                    onClick={() => setSelectedRange(null)}
                  >
                    <Icon name="x" size="xs" />
                  </Button>
                )}
              </div>
            </div>
          )}

          {tab.viewMode === "preview" && fileNode.language === "md" ? (
            <div className="wbMarkdownPreview" data-file-preview="markdown">
              <RichMarkdown
                text={content}
                callbacks={{
                  sessionKind: "coding",
                  onOpenFile: (payload) =>
                    onOpenFile(payload.path, { preview: true, line: payload.line }),
                }}
              />
            </div>
          ) : (
            <div className="wbSourceViewer" data-file-source="true">
              <div className="wbSourceMetaStrip">
                <span>
                  {fixtures.device} · {fixtures.directory}/{tab.path}
                </span>
                <span>{lines.length} 行</span>
              </div>
              <div className="wbSourceLines" style={{ ["--wb-line-digits" as string]: digits }}>
                {lines.map((lineText, idx) => {
                  const lineNo = idx + 1;
                  const isHighlighted = tab.highlightLine === lineNo || currentMatchLine === lineNo;
                  const isSelected =
                    selLo !== null && selHi !== null && lineNo >= selLo && lineNo <= selHi;
                  const isMatch = matchLines.includes(lineNo);
                  return (
                    <div
                      key={lineNo}
                      className={`wbSourceRow ${isHighlighted ? "isLocated" : ""} ${isSelected ? "isSelected" : ""} ${isMatch ? "isMatch" : ""}`}
                      data-source-line={lineNo}
                      data-selected={isSelected ? "true" : undefined}
                      onPointerEnter={() => {
                        if (draggingLine !== null) {
                          setSelectedRange({ start: draggingLine, end: lineNo });
                        }
                      }}
                    >
                      <button
                        type="button"
                        className="wbSourceGutter"
                        aria-label={`选择第 ${lineNo} 行`}
                        onPointerDown={(e) => {
                          e.preventDefault();
                          if (e.shiftKey && selectedRange) {
                            setSelectedRange({ start: selectedRange.start, end: lineNo });
                          } else {
                            setDraggingLine(lineNo);
                            setSelectedRange({ start: lineNo, end: lineNo });
                          }
                        }}
                      >
                        {String(lineNo).padStart(digits, " ")}
                      </button>
                      <span className="wbSourceCode">
                        <SyntaxHighlightedLine text={lineText} lang={fileNode.language ?? "ts"} />
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Right Directory Tree: Docked (>= 480px) or Overlay (< 480px, max 80%, no drag) */}
        {treeOpen && treeLayout.mode === "overlay" && (
          <button
            type="button"
            className="wbOverlayScrim"
            aria-label="关闭目录浮层"
            onClick={onToggleTree}
          />
        )}

        {treeOpen && (
          <div
            className={`wbRightTree ${treeLayout.mode === "overlay" ? "isOverlay" : "isDocked"}`}
            data-file-tree-panel="true"
            data-tree-mode={treeLayout.mode}
            style={{
              width: treeLayout.width,
              maxWidth:
                treeLayout.mode === "overlay" ? `${treeLayout.maxOverlayWidth}px` : undefined,
            }}
          >
            {treeLayout.draggable && (
              <input
                type="range"
                className="wbTreeSash"
                aria-label="文件目录宽度"
                min={FILE_TREE_MIN_WIDTH}
                max={Math.max(FILE_TREE_MIN_WIDTH, workbenchWidth - FILE_BODY_MIN_WIDTH)}
                value={treeLayout.width}
                onChange={(e) => onResizeTree(e.target.valueAsNumber)}
                onPointerDown={(e) => {
                  e.preventDefault();
                  sashOriginRef.current = { x: e.clientX, width: treeLayout.width };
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
                <Icon name="folder-open" size="xs" />
                {fixtures.rootLabel}
              </span>
              {treeLayout.mode === "overlay" && (
                <Button
                  variant="ghost"
                  size="sm"
                  shape="square"
                  aria-label="收起目录"
                  onClick={onToggleTree}
                >
                  <Icon name="x" size="xs" />
                </Button>
              )}
            </div>
            <div className="wbTreeScroll koto-scroll-area" role="tree" aria-label="文件目录">
              <FileTreeBranch
                nodes={fixtures.tree}
                depth={0}
                activePath={tab.path}
                expandedDirs={expandedDirs}
                onToggleDir={onToggleDir}
                onOpenFile={(p, preview) => {
                  onOpenFile(p, { preview });
                  if (treeLayout.mode === "overlay") onToggleTree();
                }}
                onQuoteToDraft={(ref) => onQuoteToDraft(ref)}
                onCopyPath={onCopyPath}
              />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
