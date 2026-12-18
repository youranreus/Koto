import { Button, ContextMenu, DropdownMenu, FileIcon, Icon, Switch } from "@koto/design";
import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import type { DesktopBridge } from "../access.ts";
import { ResizeSash } from "../design/resize-sash.tsx";
import { computeFileTreeLayout } from "../design/workbench-state.ts";
import {
  decodeSource,
  type FileAction,
  type FileDocument,
  type FileLocation,
  type FileResult,
  type FileTarget,
} from "../file-access.ts";
import {
  FileReaderPane,
  type FileViewMode,
  isPreviewablePath,
  resolveInitialMode,
} from "../file-reader.tsx";
import type { FileTab } from "../layout.ts";
import { type Editor, editors } from "../settings-access.ts";

export interface LiveWorkbenchFilesProps {
  bridge: DesktopBridge;
  target: FileTarget;
  directory: string;
  remote: boolean;
  editor: Editor;
  tab?: FileTab | undefined;
  workbenchWidth: number;
  treeOpen: boolean;
  treeWidth: number;
  expandedDirs: readonly string[];
  recentFiles: readonly string[];
  onToggleTree: () => void;
  onResizeTree: (width: number) => void;
  onToggleDir: (dirPath: string) => void;
  onExpandDir: (dirPath: string) => void;
  onOpenFile: (location: FileLocation, opts: { pin: boolean }) => void;
  onUpdateTab: (tab: FileTab, throttle?: boolean) => void;
  onOpenHtmlPreview: (payload: { title: string; html: string }) => void;
  onQuoteToDraft: (reference: string, snippet?: string) => void;
  onNotify: (message: string) => void;
}

type SearchMatch = Extract<FileResult, { kind: "search" }>["matches"][number];
type DirEntry = Extract<FileResult, { kind: "list" }>["entries"][number];

const READ_FAILURE = "无法读取，请检查设备连接和工作目录。";

function highlightMatch(text: string, query: string) {
  const q = query.trim();
  if (!q) return text;
  const idx = text.toLowerCase().indexOf(q.toLowerCase());
  if (idx < 0) return text;
  return (
    <>
      {text.slice(0, idx)}
      <span className="wbLauncherHighlight">{text.slice(idx, idx + q.length)}</span>
      {text.slice(idx + q.length)}
    </>
  );
}

function fullPath(directory: string, relativePath: string): string {
  const base = directory.replace(/\/+$/, "");
  return base ? `${base}/${relativePath}` : relativePath;
}

function SearchModeToggle({
  mode,
  onChange,
  className,
}: {
  mode: "name" | "text";
  onChange: (mode: "name" | "text") => void;
  className: string;
}) {
  return (
    <div className={className}>
      <button
        type="button"
        className={`wbTreeModeBtn ${mode === "name" ? "isActive" : ""}`}
        onClick={() => onChange("name")}
      >
        文件名
      </button>
      <button
        type="button"
        className={`wbTreeModeBtn ${mode === "text" ? "isActive" : ""}`}
        onClick={() => onChange("text")}
      >
        内容
      </button>
    </div>
  );
}

function LiveDirectoryBranch({
  path,
  depth,
  selectedPath,
  directory,
  expandedDirs,
  loadDir,
  onToggleDir,
  onOpenFile,
  onQuotePath,
  onCopy,
}: {
  path: string;
  depth: number;
  selectedPath: string | undefined;
  directory: string;
  expandedDirs: readonly string[];
  loadDir: (dirPath: string) => Promise<FileResult>;
  onToggleDir: (dirPath: string) => void;
  onOpenFile: (location: FileLocation, opts: { pin: boolean }) => void;
  onQuotePath: (filePath: string) => void;
  onCopy: (text: string, message: string) => void;
}) {
  const [result, setResult] = useState<FileResult>();

  useEffect(() => {
    let active = true;
    void loadDir(path).then((res) => {
      if (active) setResult(res);
    });
    return () => {
      active = false;
    };
  }, [path, loadDir]);

  if (!result) {
    return (
      <div className="wbTreeEmpty" style={{ paddingLeft: 10 + depth * 14 }}>
        正在读取目录…
      </div>
    );
  }
  if (result.kind !== "list") {
    return (
      <div className="wbTreeEmpty" role="alert" style={{ paddingLeft: 10 + depth * 14 }}>
        {result.kind === "error" ? result.message : READ_FAILURE}
      </div>
    );
  }
  if (!result.entries.length) {
    return (
      <div className="wbTreeEmpty" style={{ paddingLeft: 10 + depth * 14 }}>
        空目录
      </div>
    );
  }

  return (
    <>
      {result.entries.map((entry: DirEntry) => {
        const childPath = path === "." ? entry.name : `${path}/${entry.name}`;
        const isExpanded = entry.directory && expandedDirs.includes(childPath);
        const isActive = !entry.directory && selectedPath === childPath;
        return (
          <div key={childPath}>
            <ContextMenu.Root>
              <ContextMenu.Trigger asChild>
                <button
                  type="button"
                  className={`wbTreeRow ${isActive ? "isActive" : ""}`}
                  style={{ paddingLeft: 10 + depth * 14 }}
                  data-wb-tree-path={childPath}
                  data-wb-tree-kind={entry.directory ? "dir" : "file"}
                  onClick={() => {
                    if (entry.directory) onToggleDir(childPath);
                    else onOpenFile({ path: childPath, line: 1 }, { pin: false });
                  }}
                  onDoubleClick={() => {
                    if (!entry.directory) {
                      onOpenFile({ path: childPath, line: 1 }, { pin: true });
                    }
                  }}
                >
                  {entry.directory ? (
                    <>
                      <span className={`wbTreeChevron ${isExpanded ? "isOpen" : ""}`}>
                        <Icon name="chevron-right" size="xs" />
                      </span>
                      <span className="wbTreeIcon">
                        <Icon name={isExpanded ? "folder-open" : "folder"} size="sm" />
                      </span>
                    </>
                  ) : (
                    <>
                      <span className="wbTreeChevronSpacer" />
                      <span className="wbTreeIcon">
                        <FileIcon path={childPath} />
                      </span>
                    </>
                  )}
                  <span className="wbTreeLabel">{entry.name}</span>
                </button>
              </ContextMenu.Trigger>
              <ContextMenu.Content>
                {!entry.directory && (
                  <ContextMenu.Item
                    onSelect={() => onOpenFile({ path: childPath, line: 1 }, { pin: true })}
                  >
                    <Icon name="pin" size="sm" />
                    固定打开
                  </ContextMenu.Item>
                )}
                <ContextMenu.Item onSelect={() => onQuotePath(childPath)}>
                  <Icon name="at-sign" size="sm" />
                  添加到对话
                </ContextMenu.Item>
                <ContextMenu.Item
                  onSelect={() => onCopy(childPath, `已复制相对路径：${childPath}`)}
                >
                  <Icon name="copy" size="sm" />
                  复制相对路径
                </ContextMenu.Item>
                <ContextMenu.Item
                  onSelect={() => {
                    const abs = fullPath(directory, childPath);
                    onCopy(abs, `已复制路径：${abs}`);
                  }}
                >
                  <Icon name="copy" size="sm" />
                  复制路径
                </ContextMenu.Item>
              </ContextMenu.Content>
            </ContextMenu.Root>
            {isExpanded && (
              <LiveDirectoryBranch
                path={childPath}
                depth={depth + 1}
                selectedPath={selectedPath}
                directory={directory}
                expandedDirs={expandedDirs}
                loadDir={loadDir}
                onToggleDir={onToggleDir}
                onOpenFile={onOpenFile}
                onQuotePath={onQuotePath}
                onCopy={onCopy}
              />
            )}
          </div>
        );
      })}
    </>
  );
}

export function LiveWorkbenchFiles({
  bridge,
  target,
  directory,
  remote,
  editor,
  tab,
  workbenchWidth,
  treeOpen,
  treeWidth,
  expandedDirs,
  recentFiles,
  onToggleTree,
  onResizeTree,
  onToggleDir,
  onExpandDir,
  onOpenFile,
  onUpdateTab,
  onOpenHtmlPreview,
  onQuoteToDraft,
  onNotify,
}: LiveWorkbenchFilesProps) {
  const [searchQuery, setSearchQuery] = useState("");
  const [searchMode, setSearchMode] = useState<"name" | "text">("name");
  const [searchResults, setSearchResults] = useState<SearchMatch[]>([]);
  const [searchTruncated, setSearchTruncated] = useState(false);
  const [searchBusy, setSearchBusy] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);

  const [showLineNumbers, setShowLineNumbers] = useState(true);
  const [wordWrap, setWordWrap] = useState(false);
  const [findOpen, setFindOpen] = useState(false);
  const [gotoOpen, setGotoOpen] = useState(false);
  const [gotoValue, setGotoValue] = useState("");
  const [jumpRequest, setJumpRequest] = useState<{ line: number; token: number }>();

  const [loadedDoc, setLoadedDoc] = useState<FileDocument | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);

  const dirCacheRef = useRef<Map<string, FileResult>>(new Map());
  const readGenRef = useRef(0);
  const gotoInputRef = useRef<HTMLInputElement>(null);

  // Directory cache is keyed by `${target.scope}:${dirPath}`, so cross-session entries never collide.
  const requestFiles = useCallback(
    (action: FileAction): Promise<FileResult> => {
      if (!bridge.files) {
        return Promise.resolve({ kind: "error", message: READ_FAILURE });
      }
      return bridge.files({ ...target, ...action }).catch(() => ({
        kind: "error",
        message: READ_FAILURE,
      }));
    },
    [bridge, target],
  );

  const loadDir = useCallback(
    async (dirPath: string): Promise<FileResult> => {
      const cacheKey = `${target.scope}:${dirPath}`;
      const cached = dirCacheRef.current.get(cacheKey);
      if (cached && cached.kind === "list") return cached;
      const res = await requestFiles({ kind: "list", path: dirPath });
      if (res.kind === "list") dirCacheRef.current.set(cacheKey, res);
      return res;
    },
    [requestFiles, target.scope],
  );

  // Debounced search (name or case-sensitive text)
  useEffect(() => {
    const q = searchQuery.trim();
    if (!q) {
      setSearchResults([]);
      setSearchTruncated(false);
      setSearchError(null);
      setSearchBusy(false);
      return;
    }
    let active = true;
    setSearchBusy(true);
    setSearchError(null);
    const timer = setTimeout(() => {
      void requestFiles({ kind: "search", query: q, mode: searchMode }).then((res) => {
        if (!active) return;
        setSearchBusy(false);
        if (res.kind === "search") {
          setSearchResults(res.matches);
          setSearchTruncated(res.truncated);
          setSearchError(null);
        } else if (res.kind === "error") {
          setSearchResults([]);
          setSearchError(res.message);
        }
      });
    }, 140);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [searchQuery, searchMode, requestFiles]);

  const currentLoc = tab?.history[tab.index];
  const currentPath = currentLoc?.path;
  const currentVisit = currentLoc?.visit ?? 0;

  const recordLoadedRevision = useEffectEvent((docRevision: string) => {
    if (tab && currentLoc && currentLoc.revision !== docRevision) {
      const nextHistory = tab.history.map((item, idx) =>
        idx === tab.index ? { ...item, revision: docRevision } : item,
      );
      onUpdateTab({ ...tab, history: nextHistory }, true);
    }
  });

  const readFileAction = useEffectEvent((action: FileAction) => requestFiles(action));
  const readInitialRevision = useEffectEvent(() => currentLoc?.revision);

  const readKey = currentPath
    ? `${target.scope}:${currentPath}:${currentVisit}:${reloadToken}`
    : "";

  // Read full file content (including >256 KiB chunked koto-preview:// SourceHandle decoding)
  useEffect(() => {
    if (!readKey || !currentPath) {
      setLoadedDoc(null);
      setLoadError(null);
      setLoading(false);
      return;
    }
    const gen = ++readGenRef.current;
    const readId = crypto.randomUUID();
    const controller = new AbortController();
    const initialRevision = readInitialRevision();
    setLoading(true);
    setLoadError(null);
    setLoadedDoc(null);

    void readFileAction({
      kind: "read",
      readId,
      path: currentPath,
      ...(initialRevision ? { revision: initialRevision } : {}),
    })
      .then(async (res) => {
        if (gen !== readGenRef.current || controller.signal.aborted) return;
        if (res.kind !== "read") {
          setLoading(false);
          setLoadError(res.kind === "error" ? res.message : READ_FAILURE);
          return;
        }
        const doc =
          res.document.kind === "utf8"
            ? await decodeSource(
                res.document,
                await fetch(res.document.url, {
                  signal: controller.signal,
                  redirect: "error",
                  credentials: "omit",
                }),
                controller.signal,
              )
            : res.document;
        if (gen !== readGenRef.current || controller.signal.aborted) return;
        setLoadedDoc(doc);
        setLoading(false);
        recordLoadedRevision(doc.revision);
      })
      .catch(() => {
        if (gen !== readGenRef.current || controller.signal.aborted) return;
        setLoading(false);
        setLoadError(READ_FAILURE);
      });

    return () => {
      controller.abort();
      void readFileAction({ kind: "cancelRead", readId });
    };
  }, [readKey, currentPath]);

  const copyText = useCallback(
    (text: string, message: string) => {
      try {
        void navigator.clipboard?.writeText(text);
      } catch {
        // Ignore in headless environments
      }
      onNotify(message);
    },
    [onNotify],
  );

  const openExternal = useCallback(
    async (targetEditor: Editor | "finder") => {
      if (!currentPath || !bridge.system) return;
      try {
        const result = await bridge.system({
          kind: "file",
          ...target,
          path: currentPath,
          editor: targetEditor,
        });
        if (result.message) {
          onNotify(result.message);
        } else {
          onNotify(
            targetEditor === "finder"
              ? `已在 Finder 中显示：${currentPath}`
              : `已用 ${editors[targetEditor]} 打开：${currentPath}`,
          );
        }
      } catch {
        onNotify("无法在外部打开此文件，请确认文件已加载且窗口处于活动状态。");
      }
    },
    [bridge, currentPath, target, onNotify],
  );

  const treeLayout = computeFileTreeLayout(workbenchWidth, treeWidth, treeOpen);
  const maxDockedTreeWidth = Math.max(128, workbenchWidth - 300);
  const effectiveTreeOpen = treeOpen;
  const canBack = Boolean(tab && tab.index > 0);
  const canForward = Boolean(tab && tab.index < tab.history.length - 1);
  const isHtmlText = Boolean(
    currentPath && /\.html?$/i.test(currentPath) && loadedDoc?.kind === "text",
  );
  const previewable = Boolean(
    currentPath && isPreviewablePath(currentPath) && loadedDoc?.kind === "text",
  );
  const activeMode: FileViewMode =
    currentPath && currentLoc
      ? resolveInitialMode(
          currentPath,
          currentLoc.line,
          currentLoc.lineByteOffset,
          currentLoc.previewTop,
          currentLoc.mode,
        )
      : "source";

  function updateCurrentLocation(
    patch: {
      line?: number;
      lineByteOffset?: number | null;
      revision?: string | null;
      previewTop?: number | null;
      previewOffset?: number | null;
      mode?: FileViewMode;
    },
    throttle = false,
  ) {
    if (!tab || !currentLoc) return;
    const nextLoc: FileLocation = { ...currentLoc };
    if (patch.line !== undefined) nextLoc.line = patch.line;
    if (patch.mode !== undefined) nextLoc.mode = patch.mode;
    if (patch.revision === null) delete nextLoc.revision;
    else if (patch.revision !== undefined) nextLoc.revision = patch.revision;
    if (patch.lineByteOffset === null) delete nextLoc.lineByteOffset;
    else if (patch.lineByteOffset !== undefined) nextLoc.lineByteOffset = patch.lineByteOffset;
    if (patch.previewTop === null) {
      delete nextLoc.previewTop;
      delete nextLoc.previewOffset;
    } else if (patch.previewTop !== undefined) {
      nextLoc.previewTop = patch.previewTop;
      if (patch.previewOffset === null) delete nextLoc.previewOffset;
      else if (patch.previewOffset !== undefined) nextLoc.previewOffset = patch.previewOffset;
    }
    const nextHistory = tab.history.map((item, idx) => (idx === tab.index ? nextLoc : item));
    onUpdateTab({ ...tab, history: nextHistory }, throttle);
  }

  function navigateHistory(delta: -1 | 1) {
    if (!tab) return;
    const nextIndex = tab.index + delta;
    if (nextIndex < 0 || nextIndex >= tab.history.length) return;
    onUpdateTab({ ...tab, index: nextIndex }, false);
  }

  function submitGotoLine() {
    const parsed = Number.parseInt(gotoValue, 10);
    if (!Number.isFinite(parsed) || parsed < 1) return;
    setGotoOpen(false);
    setGotoValue("");
    setJumpRequest({ line: parsed, token: Date.now() });
    updateCurrentLocation({ line: parsed, mode: "source" }, false);
  }

  const breadcrumbs = currentPath ? currentPath.split("/") : [];

  const treeAside = effectiveTreeOpen && (
    <>
      {treeLayout.mode === "overlay" && (
        <button
          type="button"
          className="wbOverlayScrim"
          aria-label="关闭目录浮层"
          onClick={onToggleTree}
        />
      )}
      <aside
        className={`wbRightTree ${treeLayout.mode === "overlay" ? "isOverlay" : "isDocked"}`}
        aria-label="项目文件目录"
        data-file-tree-mode={treeLayout.mode}
        style={{ width: treeLayout.width }}
      >
        {treeLayout.mode === "docked" && (
          <ResizeSash
            label="调整目录宽度"
            side="left"
            reverse
            min={128}
            max={maxDockedTreeWidth}
            value={treeLayout.width}
            onResize={onResizeTree}
          />
        )}
        <div className="wbTreeSearchHeader">
          <div className="wbTreeSearchBox">
            <Icon name="search" size="xs" />
            <input
              type="search"
              className="wbTreeSearchInput"
              aria-label={searchMode === "name" ? "按文件名搜索" : "按内容搜索（区分大小写）"}
              placeholder={searchMode === "name" ? "搜索文件…" : "搜索内容（区分大小写）…"}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
            {searchQuery && (
              <button
                type="button"
                className="wbTreeSearchClear"
                aria-label="清空搜索"
                onClick={() => setSearchQuery("")}
              >
                <Icon name="x" size="xs" />
              </button>
            )}
          </div>
          <SearchModeToggle
            mode={searchMode}
            onChange={setSearchMode}
            className="wbTreeSearchModes"
          />
        </div>
        <div className="wbTreeScroll koto-scroll-area">
          {searchQuery.trim() ? (
            searchBusy ? (
              <div className="wbTreeEmpty">正在搜索…</div>
            ) : searchError ? (
              <div className="wbTreeEmpty" role="alert">
                {searchError}
              </div>
            ) : searchResults.length === 0 ? (
              <div className="wbTreeEmpty">未找到匹配结果</div>
            ) : (
              <>
                {searchResults.map((match) => (
                  <button
                    type="button"
                    key={`${match.path}:${match.line ?? 0}:${match.lineByteOffset ?? 0}:${match.text ?? ""}`}
                    className="wbTreeRow wbTreeSearchResultRow"
                    data-wb-search-match={match.path}
                    onClick={() =>
                      onOpenFile(
                        {
                          path: match.path,
                          line: match.line ?? 1,
                          ...(match.lineByteOffset !== undefined
                            ? { lineByteOffset: match.lineByteOffset }
                            : {}),
                        },
                        { pin: false },
                      )
                    }
                    onDoubleClick={() =>
                      onOpenFile(
                        {
                          path: match.path,
                          line: match.line ?? 1,
                          ...(match.lineByteOffset !== undefined
                            ? { lineByteOffset: match.lineByteOffset }
                            : {}),
                        },
                        { pin: true },
                      )
                    }
                  >
                    <span className="wbTreeIcon">
                      <FileIcon path={match.path} />
                    </span>
                    <span className="wbTreeMatchBody">
                      <span className="wbTreeLabel">
                        {highlightMatch(match.path, searchQuery)}
                        {match.line ? `:${match.line}` : ""}
                      </span>
                      {match.text && <span className="wbTreeMatchSnippet">{match.text}</span>}
                    </span>
                  </button>
                ))}
                {searchTruncated && <div className="wbTreeEmpty">仅展示前部分匹配项</div>}
              </>
            )
          ) : (
            <LiveDirectoryBranch
              path="."
              depth={0}
              selectedPath={currentPath}
              directory={directory}
              expandedDirs={expandedDirs}
              loadDir={loadDir}
              onToggleDir={onToggleDir}
              onOpenFile={onOpenFile}
              onQuotePath={(p) => onQuoteToDraft(p)}
              onCopy={copyText}
            />
          )}
        </div>
      </aside>
    </>
  );

  // Blank file launcher (when on "files" tab without an open file)
  if (!tab || !currentPath) {
    return (
      <div className="wbFilesRoot" data-wb-files-launcher="true">
        <div className="wbToolbar">
          <div className="wbToolbarGroup">
            <span className="wbBreadcrumbCurrent">文件</span>
          </div>
          <div className="wbToolbarSpacer" />
          <div className="wbToolbarActions">
            <Button
              variant="ghost"
              size="sm"
              shape="square"
              className="wbSidebarToggleBtn"
              aria-label={effectiveTreeOpen ? "隐藏目录" : "显示目录"}
              title={effectiveTreeOpen ? "隐藏目录" : "显示目录"}
              aria-pressed={effectiveTreeOpen}
              onClick={onToggleTree}
            >
              <Icon name="panel-right" size="sm" />
            </Button>
          </div>
        </div>
        <div className="wbSplitContainer">
          <div className="wbFileMain koto-scroll-area">
            <div className="wbFileLauncher">
              <div className="wbLauncherSearchBox">
                <Icon name="search" size="sm" />
                <input
                  type="search"
                  className="wbLauncherSearchInput"
                  aria-label="查找文件或内容"
                  placeholder={
                    searchMode === "name" ? "文件、文件夹…" : "按内容检索（区分大小写）…"
                  }
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                />
                <SearchModeToggle
                  mode={searchMode}
                  onChange={setSearchMode}
                  className="wbLauncherModeToggle"
                />
              </div>

              {searchQuery.trim() ? (
                <div className="wbLauncherSection">
                  <div className="wbLauncherSectionTitle">结果</div>
                  {searchBusy ? (
                    <div className="wbLauncherEmpty">正在检索…</div>
                  ) : searchError ? (
                    <div className="wbLauncherEmpty" role="alert">
                      {searchError}
                    </div>
                  ) : searchResults.length === 0 ? (
                    <div className="wbLauncherEmpty">没有找到匹配的文件</div>
                  ) : (
                    <div className="wbLauncherList">
                      {searchResults.map((match) => (
                        <button
                          type="button"
                          key={`${match.path}:${match.line ?? 0}:${match.lineByteOffset ?? 0}:${match.text ?? ""}`}
                          className="wbLauncherItem"
                          onClick={() =>
                            onOpenFile(
                              {
                                path: match.path,
                                line: match.line ?? 1,
                                ...(match.lineByteOffset !== undefined
                                  ? { lineByteOffset: match.lineByteOffset }
                                  : {}),
                              },
                              { pin: false },
                            )
                          }
                          onDoubleClick={() =>
                            onOpenFile(
                              {
                                path: match.path,
                                line: match.line ?? 1,
                                ...(match.lineByteOffset !== undefined
                                  ? { lineByteOffset: match.lineByteOffset }
                                  : {}),
                              },
                              { pin: true },
                            )
                          }
                        >
                          <FileIcon path={match.path} />
                          <span className="wbLauncherItemPath">
                            {highlightMatch(match.path, searchQuery)}
                            {match.line ? `:${match.line}` : ""}
                          </span>
                          {match.text && (
                            <span className="wbLauncherItemSnippet">{match.text}</span>
                          )}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              ) : (
                <div className="wbLauncherSection">
                  <div className="wbLauncherSectionTitle">最近</div>
                  {recentFiles.length === 0 ? (
                    <div className="wbLauncherEmpty">输入文件名或从右侧目录选择文件开始阅读</div>
                  ) : (
                    <div className="wbLauncherList">
                      {recentFiles.map((filePath) => (
                        <button
                          type="button"
                          key={filePath}
                          className="wbLauncherItem"
                          onClick={() => onOpenFile({ path: filePath, line: 1 }, { pin: false })}
                          onDoubleClick={() =>
                            onOpenFile({ path: filePath, line: 1 }, { pin: true })
                          }
                        >
                          <FileIcon path={filePath} />
                          <span className="wbLauncherItemPath">{filePath}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
          {treeAside}
        </div>
      </div>
    );
  }

  return (
    <div className="wbFilesRoot" data-wb-file-path={currentPath}>
      {/* 44px Minimal Breadcrumb Toolbar */}
      <div className="wbToolbar">
        <div className="wbToolbarGroup">
          <Button
            variant="ghost"
            size="sm"
            shape="square"
            disabled={!canBack}
            aria-label="后退"
            title="后退"
            onClick={() => navigateHistory(-1)}
          >
            <Icon name="chevron-left" size="xs" />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            shape="square"
            disabled={!canForward}
            aria-label="前进"
            title="前进"
            onClick={() => navigateHistory(1)}
          >
            <Icon name="chevron-right" size="xs" />
          </Button>
          <nav className="wbBreadcrumb" aria-label="文件路径">
            {breadcrumbs.map((segment, index) => {
              const isLast = index === breadcrumbs.length - 1;
              const segPath = breadcrumbs.slice(0, index + 1).join("/");
              return (
                <span key={segPath} className="wbBreadcrumbSegment">
                  {index > 0 && (
                    <span className="wbBreadcrumbSep" aria-hidden="true">
                      <Icon name="chevron-right" size="xs" />
                    </span>
                  )}
                  {isLast ? (
                    <span className="wbBreadcrumbCurrent" title={currentPath}>
                      {segment}
                    </span>
                  ) : (
                    <button
                      type="button"
                      className="wbBreadcrumbParent wbBreadcrumbLink"
                      onClick={() => {
                        onExpandDir(segPath);
                        if (!effectiveTreeOpen) onToggleTree();
                      }}
                    >
                      {segment}
                    </button>
                  )}
                </span>
              );
            })}
          </nav>
        </div>

        <div className="wbToolbarSpacer" />

        <div className="wbToolbarActions">
          {isHtmlText && loadedDoc?.kind === "text" && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() =>
                onOpenHtmlPreview({
                  title: breadcrumbs[breadcrumbs.length - 1] ?? "HTML 预览",
                  html: loadedDoc.text,
                })
              }
            >
              <Icon name="layout-template" size="xs" />
              <span>预览 HTML</span>
            </Button>
          )}
          {previewable && (
            <div className="wbSegToggle">
              <button
                type="button"
                className={`wbSegBtn ${activeMode === "preview" ? "isActive" : ""}`}
                onClick={() => updateCurrentLocation({ mode: "preview" }, false)}
              >
                预览
              </button>
              <button
                type="button"
                className={`wbSegBtn ${activeMode === "source" ? "isActive" : ""}`}
                onClick={() => updateCurrentLocation({ mode: "source", previewTop: null }, false)}
              >
                源码
              </button>
            </div>
          )}

          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <Button
                variant="ghost"
                size="sm"
                shape="square"
                aria-label="文件选项"
                title="文件选项"
                data-wb-file-menu="true"
              >
                <Icon name="more-horizontal" size="sm" />
              </Button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Content align="end">
              <DropdownMenu.Item onSelect={() => onQuoteToDraft(currentPath)}>
                <Icon name="at-sign" size="sm" />
                添加到对话
              </DropdownMenu.Item>
              <DropdownMenu.Item
                onSelect={() => {
                  const abs = fullPath(directory, currentPath);
                  copyText(abs, `已复制路径：${abs}`);
                }}
              >
                <Icon name="copy" size="sm" />
                复制路径
              </DropdownMenu.Item>
              <DropdownMenu.Item
                onSelect={() => copyText(currentPath, `已复制相对路径：${currentPath}`)}
              >
                <Icon name="copy" size="sm" />
                复制相对路径
              </DropdownMenu.Item>
              {!remote && loadedDoc && (
                <>
                  <DropdownMenu.Item onSelect={() => void openExternal("finder")}>
                    <Icon name="folder-open" size="sm" />在 Finder 中显示
                  </DropdownMenu.Item>
                  <DropdownMenu.Item onSelect={() => void openExternal(editor)}>
                    <Icon name="arrow-up-right" size="sm" />用 {editors[editor]} 打开
                  </DropdownMenu.Item>
                </>
              )}
              <DropdownMenu.Separator />
              <DropdownMenu.Item onSelect={() => setShowLineNumbers((prev) => !prev)}>
                <span className="wbMenuSwitchRow">
                  <span>行号</span>
                  <Switch
                    className="wbMenuSwitch"
                    aria-label="显示行号"
                    checked={showLineNumbers}
                    onCheckedChange={setShowLineNumbers}
                    onClick={(e) => e.stopPropagation()}
                  />
                </span>
              </DropdownMenu.Item>
              <DropdownMenu.Item onSelect={() => setWordWrap((prev) => !prev)}>
                <span className="wbMenuSwitchRow">
                  <span>自动换行</span>
                  <Switch
                    className="wbMenuSwitch"
                    aria-label="自动换行"
                    checked={wordWrap}
                    onCheckedChange={setWordWrap}
                    onClick={(e) => e.stopPropagation()}
                  />
                </span>
              </DropdownMenu.Item>
              {loadedDoc?.kind === "text" && (
                <DropdownMenu.Item
                  onSelect={() => {
                    setGotoOpen(true);
                    setGotoValue(String(currentLoc?.line ?? 1));
                    requestAnimationFrame(() => gotoInputRef.current?.select());
                  }}
                >
                  <span>转到行…</span>
                </DropdownMenu.Item>
              )}
            </DropdownMenu.Content>
          </DropdownMenu.Root>

          {loadedDoc?.kind === "text" && (
            <Button
              variant="ghost"
              size="sm"
              shape="square"
              aria-label="在文件中查找"
              title="查找（⌘F）"
              aria-pressed={findOpen}
              onClick={() => setFindOpen((prev) => !prev)}
            >
              <Icon name="search" size="sm" />
            </Button>
          )}

          <Button
            variant="ghost"
            size="sm"
            shape="square"
            aria-label={effectiveTreeOpen ? "隐藏目录" : "显示目录"}
            title={effectiveTreeOpen ? "隐藏目录" : "显示目录"}
            aria-pressed={effectiveTreeOpen}
            onClick={onToggleTree}
          >
            <Icon name="panel-right" size="sm" />
          </Button>
        </div>
      </div>

      {gotoOpen && (
        <form
          className="wbInlineGotoBar"
          onSubmit={(e) => {
            e.preventDefault();
            submitGotoLine();
          }}
        >
          <input
            ref={gotoInputRef}
            type="number"
            min={1}
            className="wbInlineGotoInput"
            aria-label="输入目标行号"
            placeholder="输入行号并回车…"
            value={gotoValue}
            onChange={(e) => setGotoValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.stopPropagation();
                setGotoOpen(false);
              }
            }}
          />
          <Button size="sm" type="submit">
            跳转
          </Button>
          <Button size="sm" variant="ghost" type="button" onClick={() => setGotoOpen(false)}>
            取消
          </Button>
        </form>
      )}

      <div className="wbSplitContainer">
        <div className="wbFileMain">
          {loading ? (
            <div className="wbLiveStatus" role="status">
              正在读取文件…
            </div>
          ) : loadError ? (
            <div className="wbLiveStatus isError" role="alert">
              <span>{loadError}</span>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  updateCurrentLocation({ revision: null, line: 1, lineByteOffset: null }, false);
                  setReloadToken((n) => n + 1);
                }}
              >
                重新打开
              </Button>
            </div>
          ) : loadedDoc ? (
            <FileReaderPane
              key={`${target.scope}:${loadedDoc.path}:${loadedDoc.revision}`}
              document={loadedDoc}
              line={currentLoc?.line ?? 1}
              lineByteOffset={currentLoc?.lineByteOffset}
              mode={activeMode}
              onModeChange={(nextMode) =>
                updateCurrentLocation(
                  nextMode === "preview"
                    ? { mode: "preview" }
                    : { mode: "source", previewTop: null },
                  false,
                )
              }
              findOpen={findOpen}
              onFindOpenChange={setFindOpen}
              embedded
              showLineNumbers={showLineNumbers}
              wordWrap={wordWrap}
              jumpRequest={jumpRequest}
              previewTop={currentLoc?.previewTop}
              previewOffset={currentLoc?.previewOffset}
              onPreview={(top, offset) =>
                updateCurrentLocation(
                  top === undefined
                    ? { previewTop: null, previewOffset: null }
                    : {
                        previewTop: top,
                        ...(offset !== undefined ? { previewOffset: offset } : {}),
                      },
                  true,
                )
              }
              onLine={(nextLine) => {
                if (currentLoc && nextLine !== currentLoc.line) {
                  updateCurrentLocation({ line: nextLine, lineByteOffset: null }, true);
                }
              }}
              onQuote={(first, last, text) => {
                const range = first === last ? `${first}` : `${first}-${last}`;
                onQuoteToDraft(`${currentPath}:${range}`, text);
              }}
            />
          ) : null}
        </div>
        {treeAside}
      </div>
    </div>
  );
}
