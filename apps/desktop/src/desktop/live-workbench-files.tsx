import { Button, ContextMenu, DropdownMenu, FileIcon, Icon, Input, Switch } from "@koto/design";
import type { HtmlPreview } from "@koto/protocol/html-preview";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useContext,
  useRef,
  useState,
} from "react";
import type { DesktopBridge } from "../access.ts";
import { copyPathWithNotice } from "../clipboard.ts";
import { documentLocation, documentMedia } from "../design/document-media.tsx";
import { ResizeSash } from "../design/resize-sash.tsx";
import {
  basename,
  computeFileTreeLayout,
  dirname,
  FILE_BODY_MIN_WIDTH,
  FILE_TREE_MIN_WIDTH,
} from "../design/workbench-state.ts";
import {
  decodeSource,
  type FileAction,
  type FileDocument,
  type FileLocation,
  type FileResult,
  type FileTarget,
  isOutsideWorkspacePath,
} from "../file-access.ts";
import {
  FileReaderPane,
  type FileViewMode,
  isPreviewablePath,
  resolveInitialMode,
} from "../file-reader.tsx";
import type { FileTab } from "../layout.ts";
import { type Editor, editors } from "../settings-access.ts";
import { TranscriptActions } from "./children.tsx";
import { useFileToolbarLayout } from "./file-toolbar-layout.ts";
import { ProjectHtml } from "./project-html.tsx";
import { revealWorkspacePath } from "./reveal-file.ts";

export interface LiveWorkbenchFilesProps {
  workspaceTick?: number;
  theme?: "light" | "dark";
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
  onOpenLink: (href: string) => void;
  onOpenFile: (location: FileLocation, opts: { pin: boolean }) => void;
  onUpdateTab: (tab: FileTab, throttle?: boolean) => void;
  onOpenHtmlPreview: (payload: HtmlPreview) => void;
  onQuoteToDraft: (reference: string, snippet?: string) => void;
  onNotify: (message: string) => void;
}

type SearchMatch = Extract<FileResult, { kind: "search" }>["matches"][number];
type DirEntry = Extract<FileResult, { kind: "list" }>["entries"][number];

const READ_FAILURE = "无法读取，请检查设备连接和工作目录。";

const HIDDEN_TREE_NAMES = new Set([
  ".git",
  ".svn",
  ".hg",
  ".jj",
  "CVS",
  ".DS_Store",
  "Thumbs.db",
  "desktop.ini",
]);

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

function fullPath(directory: string, relativePath: string): string {
  if (isOutsideWorkspacePath(relativePath)) return relativePath;
  const base = directory.replace(/\/+$/, "");
  return base ? `${base}/${relativePath}` : relativePath;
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
  onRevealPath,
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
  onRevealPath?: ((filePath: string) => void) | undefined;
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
      <div className="wbTreeRootCaption" style={{ paddingLeft: 10 + depth * 14 }}>
        正在读取目录…
      </div>
    );
  }
  if (result.kind !== "list") {
    return (
      <div className="wbTreeRootCaption" role="alert" style={{ paddingLeft: 10 + depth * 14 }}>
        {result.kind === "error" ? result.message : READ_FAILURE}
      </div>
    );
  }
  const visibleEntries = result.entries.filter(
    (entry: DirEntry) => !HIDDEN_TREE_NAMES.has(entry.name) && !entry.name.startsWith("._"),
  );
  if (!visibleEntries.length) {
    return (
      <div className="wbTreeRootCaption" style={{ paddingLeft: 10 + depth * 14 }}>
        空目录
      </div>
    );
  }

  return (
    <>
      {visibleEntries.map((entry: DirEntry) => {
        const childPath = path === "." ? entry.name : `${path}/${entry.name}`;
        const isExpanded = entry.directory && expandedDirs.includes(childPath);
        const isActive = !entry.directory && selectedPath === childPath;
        return (
          <div key={childPath} className="wbTreeNode">
            <ContextMenu.Root>
              <ContextMenu.Trigger asChild>
                <button
                  type="button"
                  className={`wbTreeRow ${isActive ? "isActive" : ""}`}
                  style={{ paddingLeft: 10 + depth * 14 }}
                  data-wb-tree-path={childPath}
                  data-wb-tree-kind={entry.directory ? "dir" : "file"}
                  aria-current={isActive ? "true" : undefined}
                  aria-expanded={entry.directory ? isExpanded : undefined}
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
                  <span className="wbTreeIcon">
                    {entry.directory ? (
                      <Icon name={isExpanded ? "folder-open" : "folder"} size="sm" />
                    ) : (
                      <FileIcon path={childPath} />
                    )}
                  </span>
                  <span className="wbTreeLabel">{entry.name}</span>
                </button>
              </ContextMenu.Trigger>
              <ContextMenu.Content>
                {onRevealPath && (
                  <ContextMenu.Item onSelect={() => onRevealPath(childPath)}>
                    <Icon name="folder-open" size="sm" />用 Finder 打开
                  </ContextMenu.Item>
                )}
                {!entry.directory && (
                  <ContextMenu.Item
                    onSelect={() => onOpenFile({ path: childPath, line: 1 }, { pin: true })}
                  >
                    <Icon name="pin" size="sm" />
                    固定打开文件
                  </ContextMenu.Item>
                )}
                <ContextMenu.Item
                  onSelect={() => onQuotePath(entry.directory ? `${childPath}/` : childPath)}
                >
                  <Icon name="text-quote" size="sm" />
                  添加到对话
                </ContextMenu.Item>
                <ContextMenu.Separator />
                <ContextMenu.Item
                  onSelect={() => {
                    const abs = fullPath(directory, childPath);
                    onCopy(abs, `已复制路径：${abs}`);
                  }}
                >
                  <Icon name="copy" size="sm" />
                  复制路径
                </ContextMenu.Item>
                <ContextMenu.Item
                  onSelect={() => onCopy(childPath, `已复制相对路径：${childPath}`)}
                >
                  <Icon name="copy" size="sm" />
                  复制相对路径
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
                onRevealPath={onRevealPath}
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

// Keep the extension and the end of compound filenames visible when the prefix shrinks.
function FileName({ label }: { label: string }) {
  const chars = Array.from(label);
  const tail = Math.min(
    chars.slice(-10).some((char) => char.charCodeAt(0) > 127) ? 6 : 10,
    Math.ceil(chars.length / 2),
  );
  return (
    <>
      <span className="wbFilenameStart">{chars.slice(0, -tail).join("")}</span>
      <span>{chars.slice(-tail).join("")}</span>
    </>
  );
}

export function LiveWorkbenchFiles({
  workspaceTick = 0,
  theme = "light",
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
  onOpenLink,
  onOpenFile,
  onUpdateTab,
  onOpenHtmlPreview,
  onQuoteToDraft,
  onNotify,
}: LiveWorkbenchFilesProps) {
  const { onZoom } = useContext(TranscriptActions);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchMode, setSearchMode] = useState<"name" | "text">("name");
  const [searchResults, setSearchResults] = useState<SearchMatch[]>([]);
  const [searchTruncated, setSearchTruncated] = useState(false);
  const [searchBusy, setSearchBusy] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);

  const [showLineNumbers, setShowLineNumbers] = useState(true);
  const [wordWrap, setWordWrap] = useState(false);
  const focusFindAfterMenu = useRef(false);
  const [findOpen, setFindOpen] = useState(false);
  const [gotoOpen, setGotoOpen] = useState(false);
  const [gotoValue, setGotoValue] = useState("");
  const [jumpRequest, setJumpRequest] = useState<{ line: number; token: number }>();

  const [loadedDoc, setLoadedDoc] = useState<FileDocument | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);

  const dirCacheRef = useRef<Map<string, { tick: number; result: FileResult }>>(new Map());
  const readGenRef = useRef(0);
  const gotoInputRef = useRef<HTMLInputElement>(null);
  const launcherInputRef = useRef<HTMLInputElement>(null);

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
      if (cached?.tick === workspaceTick) return cached.result;
      const res = await requestFiles({ kind: "list", path: dirPath });
      if (res.kind === "list")
        dirCacheRef.current.set(cacheKey, { tick: workspaceTick, result: res });
      return res.kind === "list" ? res : (cached?.result ?? res);
    },
    [requestFiles, target.scope, workspaceTick],
  );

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
  const projectPage =
    currentPath &&
    !isOutsideWorkspacePath(currentPath) &&
    /\.html?$/i.test(currentPath) &&
    (currentLoc?.mode === "preview" ||
      (!currentLoc?.mode && currentLoc?.line === 1 && currentLoc.lineByteOffset === undefined));
  const readKey =
    currentPath && !projectPage
      ? `${target.scope}:${currentPath}:${currentVisit}:${reloadToken}`
      : "";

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

  const refreshRevision = useEffectEvent((revision: string) => {
    updateCurrentLocation({ revision, lineByteOffset: null });
    setReloadToken((n) => n + 1);
  });
  const lastCheck = useRef(-1);
  useEffect(() => {
    if (
      !currentPath ||
      loading ||
      (!loadedDoc && !loadError) ||
      lastCheck.current === workspaceTick
    )
      return;
    lastCheck.current = workspaceTick;
    let active = true;
    void readFileAction({ kind: "stat", path: currentPath }).then((result) => {
      if (!active || result.kind !== "stat") return;
      if (result.revision === null) {
        setLoadedDoc(null);
        setLoadError(READ_FAILURE);
      } else if (result.revision !== (loadedDoc?.revision ?? currentLoc?.revision)) {
        refreshRevision(result.revision);
      }
    });
    return () => {
      active = false;
    };
  }, [workspaceTick, currentPath, loading, loadedDoc, loadError, currentLoc?.revision]);

  const copyText = useCallback(
    (text: string, message: string) => {
      copyPathWithNotice(text, onNotify, message);
    },
    [onNotify],
  );

  const revealPath = useCallback(
    (targetPath: string) => {
      void revealWorkspacePath({
        system: bridge.system,
        target,
        cwd: directory,
        rawPath: targetPath,
        remote,
        connected: !remote,
        onNotify,
      });
    },
    [bridge.system, target, directory, remote, onNotify],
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
  const maxDockedTreeWidth = Math.max(FILE_TREE_MIN_WIDTH, workbenchWidth - FILE_BODY_MIN_WIDTH);
  const isBlank = !tab || !currentPath;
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

  const { toolbar, hidden, foldPreview, foldFind } = useFileToolbarLayout(
    currentPath ?? "",
    previewable || isHtmlText,
  );
  const segments = currentPath?.split("/").filter(Boolean) ?? [];
  if (currentPath?.startsWith("/") && segments.length) segments[0] = "/" + segments[0];
  const filename = segments.pop() ?? "";
  const outside = currentPath ? isOutsideWorkspacePath(currentPath) : false;
  const folders = segments.map((label, i) => ({ label, path: segments.slice(0, i + 1).join("/") }));
  function openFolder(path: string) {
    onExpandDir(path);
    if (!treeOpen) onToggleTree();
  }
  function previewHtml() {
    if (currentPath && !outside) {
      updateCurrentLocation({ mode: "preview" });
      return;
    }
    if (currentPath && loadedDoc?.kind === "text")
      onOpenHtmlPreview({ title: basename(currentPath), html: loadedDoc.text });
  }

  return (
    <div
      className="wbFilesRoot"
      data-wb-files-launcher={isBlank ? "true" : undefined}
      data-wb-file-path={currentPath ?? undefined}
      data-tree-mode={treeLayout.mode}
      data-tree-open={treeOpen ? "true" : "false"}
    >
      {/* 44px Grok Build Clean File Toolbar: [←] [→] [src > app.ts]  ...  [...] [🔍] [sidebar] */}
      <div ref={toolbar} className="wbToolbar wbFileToolbar" role="toolbar" aria-label="文件工具栏">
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
            <Icon name="chevron-left" size="base" />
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
            <Icon name="chevron-right" size="base" />
          </Button>
        </div>

        {currentPath ? (
          <div className="wbBreadcrumb" title={fullPath(directory, currentPath)}>
            {folders.length > 0 && (
              <span className="wbPathSegment" data-ancestors="" data-folded={!hidden || undefined}>
                <DropdownMenu.Root>
                  <DropdownMenu.Trigger asChild>
                    <Button variant="ghost" size="sm" shape="square" aria-label="上级目录">
                      <Icon name="more-horizontal" size="sm" />
                    </Button>
                  </DropdownMenu.Trigger>
                  <DropdownMenu.Content align="start" className="wbAncestorMenu">
                    {folders.slice(0, hidden).map(({ label, path }) => (
                      <DropdownMenu.Item
                        key={path}
                        disabled={outside}
                        title={path}
                        onSelect={() => openFolder(path)}
                      >
                        <span>{label}</span>
                      </DropdownMenu.Item>
                    ))}
                  </DropdownMenu.Content>
                </DropdownMenu.Root>
                <Icon name="chevron-right" size="xs" />
              </span>
            )}
            {folders.map(({ label, path }, i) => (
              <span
                key={path}
                className="wbPathSegment"
                data-folder=""
                data-folded={i < hidden || undefined}
              >
                {outside ? (
                  <span className="wbBreadcrumbParent">{label}</span>
                ) : (
                  <button
                    type="button"
                    className="wbBreadcrumbParent wbBreadcrumbLink"
                    onClick={() => openFolder(path)}
                  >
                    {label}
                  </button>
                )}
                <Icon name="chevron-right" size="xs" />
              </span>
            ))}
            <span className="wbBreadcrumbCurrent">
              <span data-filename={filename} aria-hidden="true" />
              <FileName label={filename} />
            </span>
          </div>
        ) : (
          <div className="wbToolbarSpacer" />
        )}

        <div className="wbToolbarGroup">
          {isHtmlText && (
            <Button
              size="sm"
              variant="secondary"
              data-preview-action=""
              data-folded={foldPreview || undefined}
              onClick={previewHtml}
            >
              <Icon name="layout-template" size="xs" />
              预览 HTML
            </Button>
          )}

          {!isBlank && previewable && (
            <fieldset
              className="wbModePill"
              data-preview-action=""
              data-folded={foldPreview || undefined}
              aria-label="显示模式"
            >
              <button
                type="button"
                className={activeMode === "preview" ? "isSelected" : ""}
                aria-pressed={activeMode === "preview"}
                onClick={() => updateCurrentLocation({ mode: "preview" }, false)}
              >
                预览
              </button>
              <button
                type="button"
                className={activeMode === "source" ? "isSelected" : ""}
                aria-pressed={activeMode === "source"}
                onClick={() => updateCurrentLocation({ mode: "source", previewTop: null }, false)}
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
                aria-label="文件选项"
                title="文件选项"
                disabled={isBlank}
                data-wb-file-menu="true"
              >
                <Icon name="more-horizontal" size="base" />
              </Button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Content
              align="end"
              className="wbFileOptionsMenu"
              onCloseAutoFocus={(event) => {
                if (focusFindAfterMenu.current) {
                  event.preventDefault();
                  focusFindAfterMenu.current = false;
                  setFindOpen(true);
                }
              }}
            >
              {foldFind && (
                <DropdownMenu.Item
                  onSelect={() => {
                    if (findOpen) setFindOpen(false);
                    else focusFindAfterMenu.current = true;
                  }}
                >
                  <span>{findOpen ? "关闭查找" : "在文件中查找"}</span>
                  <span className="wbMenuShortcut">⌘F</span>
                </DropdownMenu.Item>
              )}
              {isHtmlText && foldPreview && (
                <DropdownMenu.Item onSelect={previewHtml}>预览 HTML</DropdownMenu.Item>
              )}
              {previewable && foldPreview && (
                <>
                  <DropdownMenu.Item
                    onSelect={() =>
                      updateCurrentLocation(
                        activeMode === "preview"
                          ? { mode: "source", previewTop: null }
                          : { mode: "preview" },
                        false,
                      )
                    }
                  >
                    <span>{activeMode === "preview" ? "切换至源码" : "切换至预览"}</span>
                  </DropdownMenu.Item>
                  <DropdownMenu.Separator />
                </>
              )}
              <DropdownMenu.Item
                onSelect={() => {
                  if (currentPath) onQuoteToDraft(currentPath);
                }}
              >
                <span>添加到对话</span>
              </DropdownMenu.Item>
              <DropdownMenu.Separator />
              <DropdownMenu.Item
                onSelect={() => {
                  if (currentPath) {
                    const abs = fullPath(directory, currentPath);
                    copyText(abs, `已复制路径：${abs}`);
                  }
                }}
              >
                <span>复制路径</span>
              </DropdownMenu.Item>
              {currentPath && !isOutsideWorkspacePath(currentPath) && (
                <DropdownMenu.Item
                  onSelect={() => {
                    copyText(currentPath, `已复制相对路径：${currentPath}`);
                  }}
                >
                  <span>复制相对路径</span>
                </DropdownMenu.Item>
              )}
              {!remote && loadedDoc && (
                <>
                  <DropdownMenu.Separator />
                  <DropdownMenu.Item onSelect={() => void openExternal("finder")}>
                    <span>在 Finder 中显示</span>
                  </DropdownMenu.Item>
                  {editor !== "system" && (
                    <DropdownMenu.Item onSelect={() => void openExternal(editor)}>
                      <span>用 {editors[editor]} 打开</span>
                    </DropdownMenu.Item>
                  )}
                </>
              )}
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
              {loadedDoc?.kind === "text" && (
                <>
                  <DropdownMenu.Separator />
                  <DropdownMenu.Item
                    onSelect={() => {
                      setGotoOpen(true);
                      setGotoValue(String(currentLoc?.line ?? 1));
                      requestAnimationFrame(() => gotoInputRef.current?.select());
                    }}
                  >
                    <span>转到行…</span>
                  </DropdownMenu.Item>
                </>
              )}
            </DropdownMenu.Content>
          </DropdownMenu.Root>

          <Button
            variant="ghost"
            size="sm"
            shape="square"
            data-find-action=""
            data-folded={foldFind || undefined}
            aria-label="查找"
            title={isBlank ? "搜索文件与内容" : "在文件中查找（⌘F）"}
            aria-pressed={!isBlank && findOpen}
            onClick={() => {
              if (isBlank) {
                launcherInputRef.current?.focus();
                return;
              }
              setFindOpen((prev) => !prev);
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

      {/* Inline Go-to-Line Bar */}
      {!isBlank && gotoOpen && (
        <form
          className="wbFindBar"
          data-file-goto-bar="true"
          onSubmit={(e) => {
            e.preventDefault();
            submitGotoLine();
          }}
        >
          <Icon name="corner-down-right" size="xs" />
          <Input
            ref={gotoInputRef}
            className="wbFindInput"
            type="number"
            min={1}
            aria-label="指定行号"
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
          <Button size="sm" variant="primary" type="submit">
            定位
          </Button>
          <Button
            variant="ghost"
            size="sm"
            shape="square"
            aria-label="关闭行号定位"
            onClick={() => setGotoOpen(false)}
          >
            <Icon name="x" size="xs" />
          </Button>
        </form>
      )}

      {/* Clean Split Container (Left: File Launcher or Full Reader; Right: Clean File Tree with NO extra header!) */}
      <div className="wbSplitContainer">
        <div className="wbFileMain">
          {isBlank ? (
            <div className="wbFileBody koto-scroll-area">
              <div className="wbFileLauncher" data-file-launcher="true">
                <div className="wbLauncherSearchBox">
                  <Icon name="search" size="sm" />
                  <input
                    ref={launcherInputRef}
                    className="wbLauncherSearchInput"
                    aria-label={
                      searchMode === "name" ? "搜索文件或文件夹" : "按内容搜索（区分大小写）"
                    }
                    placeholder={
                      searchMode === "name" ? "文件、文件夹..." : "搜索文件内容（区分大小写）..."
                    }
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      className="wbLauncherClearBtn"
                      aria-label="清空搜索"
                      onClick={() => {
                        setSearchQuery("");
                        launcherInputRef.current?.focus();
                      }}
                    >
                      <Icon name="x" size="xs" />
                    </button>
                  )}
                  <fieldset className="wbModePill" aria-label="检索方式">
                    <button
                      type="button"
                      className={searchMode === "name" ? "isSelected" : ""}
                      onClick={() => setSearchMode("name")}
                    >
                      文件名
                    </button>
                    <button
                      type="button"
                      className={searchMode === "text" ? "isSelected" : ""}
                      onClick={() => setSearchMode("text")}
                    >
                      内容
                    </button>
                  </fieldset>
                </div>

                {searchQuery.trim().length > 0 ? (
                  <div className="wbLauncherSection" data-file-launcher-results="true">
                    <div className="wbLauncherSectionTitle">结果</div>
                    {searchBusy ? (
                      <div className="wbLauncherEmptyHint">正在检索…</div>
                    ) : searchError ? (
                      <div className="wbLauncherEmptyHint" role="alert">
                        {searchError}
                      </div>
                    ) : searchResults.length === 0 ? (
                      <div className="wbLauncherEmptyHint">未找到匹配结果</div>
                    ) : (
                      <ul className="wbResetList wbLauncherList">
                        {searchResults.map((match) => {
                          const parent = dirname(match.path);
                          return (
                            <li
                              key={`${match.path}:${match.line ?? 0}:${match.lineByteOffset ?? 0}:${match.text ?? ""}`}
                            >
                              <button
                                type="button"
                                className="wbLauncherResultRow"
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
                                <span className="wbLauncherResultName">
                                  <HighlightedName
                                    name={
                                      match.line
                                        ? `${basename(match.path)}:${match.line}`
                                        : basename(match.path)
                                    }
                                    query={searchQuery}
                                  />
                                </span>
                                <span className="wbLauncherResultDir">
                                  {match.text ? match.text.trim() : parent}
                                </span>
                              </button>
                            </li>
                          );
                        })}
                        {searchTruncated && (
                          <li className="wbLauncherEmptyHint">仅展示前部分匹配结果</li>
                        )}
                      </ul>
                    )}
                  </div>
                ) : (
                  <div className="wbLauncherSection">
                    <div className="wbLauncherSectionTitle">最近</div>
                    {recentFiles.length === 0 ? (
                      <div className="wbLauncherEmptyHint">
                        输入文件名或从右侧目录选择文件开始阅读
                      </div>
                    ) : (
                      <ul className="wbResetList wbLauncherList">
                        {recentFiles.map((filePath) => {
                          const parent = dirname(filePath);
                          return (
                            <li key={filePath}>
                              <button
                                type="button"
                                className="wbLauncherResultRow"
                                data-launcher-recent={filePath}
                                onClick={() =>
                                  onOpenFile({ path: filePath, line: 1 }, { pin: false })
                                }
                                onDoubleClick={() =>
                                  onOpenFile({ path: filePath, line: 1 }, { pin: true })
                                }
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
                )}
              </div>
            </div>
          ) : projectPage && currentPath ? (
            <ProjectHtml
              key={currentPath}
              path={currentPath}
              tick={workspaceTick}
              theme={theme}
              read={requestFiles}
              onSource={() => updateCurrentLocation({ mode: "source", revision: null })}
            />
          ) : loading ? (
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
              markdownCallbacks={{
                sessionKind: "coding",
                collapseLongCode: false,
                onOpenLink,
                onZoom,
                renderMedia: documentMedia(
                  bridge.files,
                  target,
                  directory,
                  onZoom,
                  currentPath ?? undefined,
                  loadedDoc?.revision,
                ),
                onOpenFile: (payload) => {
                  const location = payload.href
                    ? documentLocation(payload.href, directory, currentPath ?? undefined)
                    : { path: payload.path, line: payload.line ?? 1 };
                  if (!location) return;
                  if (location.path.endsWith("/") && isOutsideWorkspacePath(location.path)) {
                    if (!remote && bridge.system) {
                      revealPath(location.path);
                    } else {
                      onNotify("远程会话暂不支持浏览项目目录外的文件夹。");
                    }
                    return;
                  }
                  onOpenFile(location, { pin: false });
                },
                onRevealFile:
                  !remote && bridge.system
                    ? (payload) => revealPath(payload.href ?? payload.path)
                    : undefined,
                onOpenHtml: (payload) => onOpenHtmlPreview(payload),
                onQuoteReference: (refStr, snippet) => onQuoteToDraft(refStr, snippet),
              }}
            />
          ) : null}
        </div>

        {/* Clean Grok Build Right File Tree (NO bordered header bar, NO extra chevrons!) */}
        {treeOpen && treeLayout.mode === "overlay" && (
          <button
            type="button"
            className="wbOverlayScrim"
            aria-label="关闭目录浮层"
            onClick={onToggleTree}
          />
        )}

        {treeOpen && (
          <aside
            className={`wbRightTree ${treeLayout.mode === "overlay" ? "isOverlay" : "isDocked"}`}
            aria-label="项目文件目录"
            data-file-tree-panel="true"
            data-file-tree-mode={treeLayout.mode}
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
                max={maxDockedTreeWidth}
                value={treeLayout.width}
                onResize={onResizeTree}
              />
            )}
            <div className="wbTreeScroll koto-scroll-area" role="tree" aria-label="文件目录">
              {treeLayout.mode === "overlay" && (
                <div className="wbTreeRootCaption">
                  <Button
                    variant="ghost"
                    size="sm"
                    shape="square"
                    aria-label="收起目录"
                    onClick={onToggleTree}
                  >
                    <Icon name="x" size="xs" />
                  </Button>
                </div>
              )}
              <LiveDirectoryBranch
                path="."
                depth={0}
                selectedPath={currentPath}
                directory={directory}
                expandedDirs={expandedDirs}
                loadDir={loadDir}
                onToggleDir={onToggleDir}
                onOpenFile={(loc, opts) => {
                  onOpenFile(loc, opts);
                  if (treeLayout.mode === "overlay") onToggleTree();
                }}
                onRevealPath={!remote && bridge.system ? revealPath : undefined}
                onQuotePath={(p) => onQuoteToDraft(p)}
                onCopy={copyText}
              />
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}
