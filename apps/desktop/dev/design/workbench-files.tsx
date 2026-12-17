import { Button, ContextMenu, DropdownMenu, FileIcon, Icon, Input, Switch } from "@koto/design";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { ResizeSash } from "./resize-sash.tsx";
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
  recentFiles: readonly string[];
  onToggleTree: () => void;
  onResizeTree: (width: number) => void;
  onToggleDir: (path: string) => void;
  onOpenFile: (path: string, opts: { preview: boolean; line?: number | undefined }) => void;
  onCreateNewFile: () => void;
  onOpenHtmlPreview: (title: string, html: string) => void;
  onNavigateHistory: (dir: "back" | "forward") => void;
  onUpdateTab: (patch: Partial<FileWorkbenchTab>) => void;
  onQuoteToDraft: (reference: string, snippet?: string) => void;
  onCopyFullPath: (path: string) => void;
  onCopyRelativePath: (path: string) => void;
  onRevealInFinder: (path: string) => void;
}

function HighlightedName({ name, query }: { name: string; query: string }) {
  const q = query.trim();
  if (!q) return <>{name}</>;
  const idx = name.toLowerCase().indexOf(q.toLowerCase());
  if (idx < 0) return <>{name}</>;
  return (
    <>
      {name.slice(0, idx)}
      <span className="wbLauncherMatchMark">{name.slice(idx, idx + q.length)}</span>
      {name.slice(idx + q.length)}
    </>
  );
}

function FileTreeBranch({
  nodes,
  depth,
  activePath,
  expandedDirs,
  onToggleDir,
  onOpenFile,
  onQuoteToDraft,
  onCopyFullPath,
  onCopyRelativePath,
}: {
  nodes: readonly MockFileNode[];
  depth: number;
  activePath: string | null;
  expandedDirs: Record<string, boolean>;
  onToggleDir: (path: string) => void;
  onOpenFile: (path: string, preview: boolean) => void;
  onQuoteToDraft: (reference: string) => void;
  onCopyFullPath: (path: string) => void;
  onCopyRelativePath: (path: string) => void;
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
                  style={{ paddingLeft: 10 + depth * 14 }}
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
                  添加到对话
                </ContextMenu.Item>
                <ContextMenu.Separator />
                <ContextMenu.Item onSelect={() => onCopyFullPath(node.path)}>
                  <Icon name="copy" size="sm" />
                  复制路径
                </ContextMenu.Item>
                <ContextMenu.Item onSelect={() => onCopyRelativePath(node.path)}>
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
                onCopyFullPath={onCopyFullPath}
                onCopyRelativePath={onCopyRelativePath}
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
  recentFiles,
  onToggleTree,
  onResizeTree,
  onToggleDir,
  onOpenFile,
  onCreateNewFile,
  onOpenHtmlPreview,
  onNavigateHistory,
  onUpdateTab,
  onQuoteToDraft,
  onCopyFullPath,
  onCopyRelativePath,
  onRevealInFinder,
}: WorkbenchFilesProps) {
  const [selectedRange, setSelectedRange] = useState<{ start: number; end: number } | null>(null);
  const [draggingLine, setDraggingLine] = useState<number | null>(null);
  const [activeMatchIdx, setActiveMatchIdx] = useState(0);
  const [goToLineOpen, setGoToLineOpen] = useState(false);
  const [goToLineDraft, setGoToLineDraft] = useState("");
  const [showLineNumbers, setShowLineNumbers] = useState(true);
  const [wordWrap, setWordWrap] = useState(false);
  const [launcherQuery, setLauncherQuery] = useState("");

  const bodyRef = useRef<HTMLDivElement>(null);
  const findInputRef = useRef<HTMLInputElement>(null);
  const goToLineInputRef = useRef<HTMLInputElement>(null);
  const launcherInputRef = useRef<HTMLInputElement>(null);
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

  useEffect(() => {
    void tab.path;
    setSelectedRange(null);
    setDraggingLine(null);
    setActiveMatchIdx(0);
  }, [tab.path]);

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

  useEffect(() => {
    if (draggingLine === null) return;
    const stop = () => setDraggingLine(null);
    window.addEventListener("pointerup", stop);
    return () => window.removeEventListener("pointerup", stop);
  }, [draggingLine]);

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

  const allFiles = useMemo(() => Object.values(fixtures.filesByPath), [fixtures.filesByPath]);
  const launcherResults = useMemo(() => {
    const q = launcherQuery.trim().toLowerCase();
    if (!q) return [];
    return allFiles.filter(
      (f) => f.name.toLowerCase().includes(q) || f.path.toLowerCase().includes(q),
    );
  }, [allFiles, launcherQuery]);

  const validRecentFiles = useMemo(
    () => recentFiles.filter((p) => Boolean(fixtures.filesByPath[p])),
    [recentFiles, fixtures.filesByPath],
  );

  const isBlank = !tab.path || !fileNode;
  const segments = tab.path ? tab.path.split("/").filter(Boolean) : [];
  const digits = Math.max(2, String(lines.length).length);
  const selLo = selectedRange ? Math.min(selectedRange.start, selectedRange.end) : null;
  const selHi = selectedRange ? Math.max(selectedRange.start, selectedRange.end) : null;

  return (
    <div
      className="wbFilesRoot"
      data-workbench-files-empty={isBlank ? "true" : undefined}
      data-workbench-file-path={tab.path ?? undefined}
      data-workbench-file-mode={isBlank ? undefined : tab.viewMode}
      data-workbench-device={fixtures.device}
      data-tree-mode={treeLayout.mode}
      data-tree-open={treeOpen ? "true" : "false"}
      data-line-numbers={showLineNumbers ? "true" : "false"}
      data-word-wrap={wordWrap ? "true" : "false"}
    >
      {/* 44px Grok Build Clean File Toolbar: [←] [→] [src > chart > index.ts]  ...  [...] [🔍] [>|] */}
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

        {!isBlank && tab.path && (
          <div className="wbBreadcrumb" title={`${fixtures.directory}/${tab.path}`}>
            {segments.map((seg, idx) => {
              const isLast = idx === segments.length - 1;
              return (
                <Fragment key={`${segments.slice(0, idx + 1).join("/")}`}>
                  {idx > 0 && (
                    <span className="wbBreadcrumbSep" aria-hidden="true">
                      <Icon name="chevron-right" size="xs" />
                    </span>
                  )}
                  <span className={isLast ? "wbBreadcrumbCurrent" : "wbBreadcrumbParent"}>
                    {seg}
                  </span>
                </Fragment>
              );
            })}
          </div>
        )}

        <div className="wbToolbarSpacer" />

        <div className="wbToolbarGroup">
          {!isBlank && fileNode?.language === "html" && (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => onOpenHtmlPreview(basename(tab.path ?? "HTML 预览"), content)}
            >
              <Icon name="layout-template" size="xs" />
              预览 HTML
            </Button>
          )}
          {!isBlank && previewable && !narrowToolbar && (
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

          {/* Grok Build File Options Menu (Image 6 exact items + compact aligned switches!) */}
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <Button
                variant="ghost"
                size="sm"
                shape="square"
                aria-label="文件操作"
                title="文件选项"
                disabled={isBlank}
              >
                <Icon name="more-horizontal" size="base" />
              </Button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Content align="end" className="wbFileOptionsMenu">
              {previewable && narrowToolbar && (
                <>
                  <DropdownMenu.Item
                    onSelect={() =>
                      onUpdateTab({ viewMode: tab.viewMode === "preview" ? "source" : "preview" })
                    }
                  >
                    <span>{tab.viewMode === "preview" ? "切换至源码" : "切换至预览"}</span>
                  </DropdownMenu.Item>
                  <DropdownMenu.Separator />
                </>
              )}
              <DropdownMenu.Item
                onSelect={() => {
                  if (tab.path) onQuoteToDraft(tab.path);
                }}
              >
                <span>添加到对话</span>
              </DropdownMenu.Item>
              <DropdownMenu.Separator />
              <DropdownMenu.Item
                onSelect={() => {
                  if (tab.path) onCopyFullPath(tab.path);
                }}
              >
                <span>复制路径</span>
              </DropdownMenu.Item>
              <DropdownMenu.Item
                onSelect={() => {
                  if (tab.path) onCopyRelativePath(tab.path);
                }}
              >
                <span>复制相对路径</span>
              </DropdownMenu.Item>
              <DropdownMenu.Separator />
              <DropdownMenu.Item
                onSelect={() => {
                  if (tab.path) onRevealInFinder(tab.path);
                }}
              >
                <span>在 Finder 中显示</span>
              </DropdownMenu.Item>
              <DropdownMenu.Separator />
              <DropdownMenu.Item
                className="wbMenuSwitchRow"
                onSelect={(e) => {
                  e.preventDefault();
                  setShowLineNumbers((v) => !v);
                }}
              >
                <span>行号</span>
                <Switch
                  className="wbMenuSwitch"
                  aria-label="行号"
                  checked={showLineNumbers}
                  onCheckedChange={setShowLineNumbers}
                  onClick={(e) => e.stopPropagation()}
                />
              </DropdownMenu.Item>
              <DropdownMenu.Item
                className="wbMenuSwitchRow"
                onSelect={(e) => {
                  e.preventDefault();
                  setWordWrap((v) => !v);
                }}
              >
                <span>自动换行</span>
                <Switch
                  className="wbMenuSwitch"
                  aria-label="自动换行"
                  checked={wordWrap}
                  onCheckedChange={setWordWrap}
                  onClick={(e) => e.stopPropagation()}
                />
              </DropdownMenu.Item>
              <DropdownMenu.Separator />
              <DropdownMenu.Item
                onSelect={() => {
                  setGoToLineOpen(true);
                  setGoToLineDraft(String(tab.highlightLine ?? 1));
                }}
              >
                <span>转到行…</span>
              </DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Root>

          <Button
            variant="ghost"
            size="sm"
            shape="square"
            aria-label="查找"
            title={isBlank ? "搜索文件与文件夹" : "在文件中查找"}
            aria-pressed={!isBlank && tab.findOpen}
            onClick={() => {
              if (isBlank) {
                launcherInputRef.current?.focus();
                return;
              }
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
            className="wbSidebarToggleBtn"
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
      {!isBlank && tab.findOpen && (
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
      {!isBlank && goToLineOpen && (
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

      {/* Clean Split Body (Left: Code directly starting at line 1; Right: Clean File Tree) */}
      <div className="wbSplitContainer">
        <div
          ref={bodyRef}
          className="wbFileBody koto-scroll-area"
          data-file-body="true"
          onScroll={(e) => {
            if (isBlank) return;
            const top = Math.round(e.currentTarget.scrollTop);
            if (Math.abs(top - tab.scrollTop) >= 8) {
              onUpdateTab({ scrollTop: top });
            }
          }}
        >
          {isBlank ? (
            /* Grok Build File Initial State & Initial Search State (Images 1 & 2) */
            <div className="wbFileLauncher" data-file-launcher="true">
              <div className="wbLauncherSearchBox">
                <Icon name="search" size="sm" />
                <input
                  ref={launcherInputRef}
                  className="wbLauncherSearchInput"
                  aria-label="搜索文件或文件夹"
                  placeholder="文件、文件夹..."
                  value={launcherQuery}
                  onChange={(e) => setLauncherQuery(e.target.value)}
                />
                {launcherQuery && (
                  <button
                    type="button"
                    className="wbLauncherClearBtn"
                    aria-label="清空文件搜索"
                    onClick={() => {
                      setLauncherQuery("");
                      launcherInputRef.current?.focus();
                    }}
                  >
                    <Icon name="x" size="xs" />
                  </button>
                )}
              </div>

              {launcherQuery.trim().length > 0 ? (
                <div className="wbLauncherSection" data-file-launcher-results="true">
                  <div className="wbLauncherSectionTitle">结果</div>
                  {launcherResults.length === 0 ? (
                    <div className="wbLauncherEmptyHint">未找到匹配的文件</div>
                  ) : (
                    <ul className="wbResetList wbLauncherList">
                      {launcherResults.map((item) => {
                        const parent = dirname(item.path);
                        return (
                          <li key={item.path}>
                            <button
                              type="button"
                              className="wbLauncherResultRow"
                              data-launcher-result={item.path}
                              onClick={() => onOpenFile(item.path, { preview: true })}
                            >
                              <span className="wbTreeIcon">
                                <FileIcon path={item.path} />
                              </span>
                              <span className="wbLauncherResultName">
                                <HighlightedName name={item.name} query={launcherQuery} />
                              </span>
                              {parent && <span className="wbLauncherResultDir">{parent}</span>}
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              ) : (
                <>
                  <button type="button" className="wbLauncherActionBtn" onClick={onCreateNewFile}>
                    <Icon name="file" size="sm" />
                    <span>新建文件</span>
                  </button>

                  <div className="wbLauncherSection">
                    <div className="wbLauncherSectionTitle">最近</div>
                    {validRecentFiles.length > 0 && (
                      <ul className="wbResetList wbLauncherList">
                        {validRecentFiles.map((filePath) => {
                          const parent = dirname(filePath);
                          return (
                            <li key={filePath}>
                              <button
                                type="button"
                                className="wbLauncherResultRow"
                                data-launcher-recent={filePath}
                                onClick={() => onOpenFile(filePath, { preview: true })}
                              >
                                <span className="wbTreeIcon">
                                  <FileIcon path={filePath} />
                                </span>
                                <span className="wbLauncherResultName">{basename(filePath)}</span>
                                {parent && <span className="wbLauncherResultDir">{parent}</span>}
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                </>
              )}
            </div>
          ) : (
            <>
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
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => quoteCurrentSelection(false)}
                    >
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

              {tab.viewMode === "preview" && fileNode?.language === "md" ? (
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
                <div
                  className={`wbSourceViewer ${wordWrap ? "isWrapped" : ""}`}
                  data-file-source="true"
                >
                  <div className="wbSourceLines" style={{ ["--wb-line-digits" as string]: digits }}>
                    {lines.map((lineText, idx) => {
                      const lineNo = idx + 1;
                      const isHighlighted =
                        tab.highlightLine === lineNo || currentMatchLine === lineNo;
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
                          {showLineNumbers && (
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
                          )}
                          <span className="wbSourceCode">
                            <SyntaxHighlightedLine
                              text={lineText}
                              lang={fileNode?.language ?? "ts"}
                            />
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        {/* Right File Tree: Clean Grok Build layout (no separate bordered header bar!) */}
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
              <ResizeSash
                label="文件目录宽度"
                side="left"
                reverse
                min={FILE_TREE_MIN_WIDTH}
                max={Math.max(FILE_TREE_MIN_WIDTH, workbenchWidth - FILE_BODY_MIN_WIDTH)}
                value={treeLayout.width}
                onResize={onResizeTree}
              />
            )}
            <div className="wbTreeScroll koto-scroll-area" role="tree" aria-label="文件目录">
              <div className="wbTreeRootCaption">
                <span>{fixtures.rootLabel}</span>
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
                onCopyFullPath={onCopyFullPath}
                onCopyRelativePath={onCopyRelativePath}
              />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
