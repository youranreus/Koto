import { Button, ContextMenu, DropdownMenu, FileIcon, Icon } from "@koto/design";
import type { HtmlPreview } from "@koto/protocol/html-preview";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { DesktopBridge, View } from "../access.ts";
import { copyPathWithNotice } from "../clipboard.ts";
import { SandboxedHtmlPreview } from "../design/html-sandbox.tsx";
import { basename } from "../design/workbench-state.ts";
import { ServicePanel } from "../dev-panel.tsx";
import { type FileLocation, type FileTarget, isOutsideWorkspacePath } from "../file-access.ts";
import { expandDirectory, type FileTab, treePaneSizes, type WorkspaceLayout } from "../layout.ts";
import type { Editor } from "../settings-access.ts";
import { terminalGesture } from "../terminal-access.ts";
import {
  type TerminalCommands,
  TerminalUnavailable,
  useTerminalRuntime,
} from "../terminal-dock.tsx";
import { ChildPane, ChildPicker } from "./children.tsx";
import { LiveWorkbenchDiff } from "./live-workbench-diff.tsx";
import { LiveWorkbenchFiles } from "./live-workbench-files.tsx";
import { LiveWorkbenchTerminal } from "./live-workbench-terminal.tsx";
import { revealWorkspacePath } from "./reveal-file.ts";
import {
  type LiveWorkbenchTransient,
  type ResolvedLiveTab,
  type resolveLiveWorkbenchTabs,
  savedReviewsList,
  saveReviewState,
  setFileTreeState,
  setWorkbenchMaximized,
  updateHtmlTab,
} from "./workbench-controller.ts";

export interface LiveWorkbenchPanelProps {
  bridge: DesktopBridge;
  view: View;
  target: FileTarget;
  directory: string;
  editor: Editor;
  layout: WorkspaceLayout;
  transient: LiveWorkbenchTransient;
  resolvedTabs: ReturnType<typeof resolveLiveWorkbenchTabs>;
  visible: boolean;
  panelWidth: number;
  overlay: boolean;
  theme: "light" | "dark";
  terminalCommands: TerminalCommands;
  onChangeLayout: (next: WorkspaceLayout, throttle?: boolean) => void;
  onChangeTransient: (updater: (prev: LiveWorkbenchTransient) => LiveWorkbenchTransient) => void;
  onOpenBlankFiles: () => void;
  onOpenLink: (href: string) => void;
  onOpenFile: (location: FileLocation, opts: { pin: boolean }) => void;
  onUpdateFileTab: (tab: FileTab, throttle?: boolean) => void;
  sides: NonNullable<NonNullable<View["directory"]>["sides"]>;
  onOpenChildren: () => void;
  onOpenSideChat: () => void;
  sideChat: ReactNode;
  sideAttention: string;
  onOpenDiff: () => void;
  onOpenHtmlPreview: (payload: HtmlPreview) => void;
  onOpenTerminal: () => void;
  onSelectTab: (tabId: string) => void;
  onPinTab: (tabId: string) => void;
  onTogglePinTab: (tabId: string) => void;
  onReorderTabs: (fromId: string, toId: string) => void;
  onCloseTab: (tabId: string) => void;
  onCloseBatchTabs: (mode: "others" | "right" | "all", pivotId?: string) => void;
  onCloseWorkbench: () => void;
  onQuoteToDraft: (reference: string, snippet?: string) => void;
  onNotify: (message: string) => void;
  onError: (message: string) => void;
}

function LiveTabIcon({ tab }: { tab: ResolvedLiveTab }) {
  if (tab.kind === "file" && tab.path) return <FileIcon path={tab.path} />;
  if (tab.kind === "files" || tab.kind === "file") return <Icon name="file-text" size="sm" />;
  if (tab.kind === "child" || tab.kind === "children") return <Icon name="git-fork" size="sm" />;
  if (tab.kind === "side-chat") return <Icon name="messages-square" size="sm" />;
  if (tab.kind === "diff") return <Icon name="diff" size="sm" />;
  if (tab.kind === "terminal") return <Icon name="terminal" size="sm" />;
  return <Icon name="layout-template" size="sm" />;
}

export function LiveWorkbenchPanel({
  bridge,
  view,
  target,
  directory,
  editor,
  layout,
  transient,
  resolvedTabs,
  visible,
  panelWidth,
  overlay,
  theme,
  terminalCommands,
  onChangeLayout,
  onChangeTransient,
  onOpenBlankFiles,
  onOpenLink,
  onOpenFile,
  onUpdateFileTab,
  sides,
  onOpenChildren,
  onOpenSideChat,
  sideChat,
  sideAttention,
  onOpenDiff,
  onOpenHtmlPreview,
  onOpenTerminal,
  onSelectTab,
  onPinTab,
  onTogglePinTab,
  onReorderTabs,
  onCloseTab,
  onCloseBatchTabs,
  onCloseWorkbench,
  onQuoteToDraft,
  onNotify,
  onError,
}: LiveWorkbenchPanelProps) {
  const terminalRuntime = useTerminalRuntime();
  const revealPath = (rawPath: string) => {
    void revealWorkspacePath({
      system: bridge.system,
      target,
      cwd: directory,
      rawPath,
      remote: Boolean(view.remote),
      connected: view.connected,
      onNotify,
    });
  };
  const [dragTabId, setDragTabId] = useState<string | null>(null);
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);
  const [renamingTabId, setRenamingTabId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const renameInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (renamingTabId) {
      requestAnimationFrame(() => renameInputRef.current?.focus());
    }
  }, [renamingTabId]);

  const { tabs, activeTabId, labels } = resolvedTabs;
  const activeTab = tabs.find((tab) => tab.id === activeTabId) ?? tabs[0] ?? null;
  const stripRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!tabs.length || !activeTab?.id) return;
    const strip = stripRef.current;
    const tab = strip?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!strip || !tab) return;
    const reveal = () => {
      const bounds = strip.getBoundingClientRect();
      const selected = tab.getBoundingClientRect();
      if (selected.left < bounds.left) strip.scrollLeft += selected.left - bounds.left;
      else if (selected.right > bounds.right) strip.scrollLeft += selected.right - bounds.right;
    };
    reveal();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(reveal);
    observer.observe(strip);
    observer.observe(tab);
    return () => observer.disconnect();
  }, [activeTab?.id, tabs.length]);
  const [workspaceTick, setWorkspaceTick] = useState(0);
  const observing =
    layout.right.mode !== "collapsed" &&
    view.connected &&
    ["files", "file", "diff"].includes(activeTab?.kind ?? "");
  const { targetKey, scope, sessionId } = target;
  const files = bridge.files;
  useEffect(() => {
    if (!observing || !files) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const observe = async () => {
      if (document.hidden) {
        timer = setTimeout(observe, 1000);
        return;
      }
      const result = await files({ kind: "watch", targetKey, scope, sessionId }).catch(
        () => undefined,
      );
      if (cancelled) return;
      timer = setTimeout(
        () => {
          if (!document.hidden) setWorkspaceTick((n) => n + 1);
          void observe();
        },
        result?.kind === "invalidate" ? 200 : 4000,
      );
    };
    void observe();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [files, observing, targetKey, scope, sessionId]);
  const hasTabs = tabs.length > 0;
  const maximized = layout.right.mode === "maximized";
  const terminalEnabled = Boolean(
    (view.terminals || view.draftLaunchScope) && view.connected && bridge.terminal,
  );
  const terminalHint = terminalEnabled
    ? undefined
    : view.connected
      ? "当前项目暂时无法使用终端"
      : "设备离线，重新连接后可使用终端";
  const openTerminalGesture = terminalEnabled
    ? terminalGesture({ ...target, kind: "open" })
    : undefined;

  const fileTree = layout.fileTree ?? {
    pane: { mode: "split" as const, size: treePaneSizes.initial },
    expanded: [],
  };
  const fileTreeOpen = fileTree.pane.mode !== "collapsed";

  function copyText(value: string, notice: string) {
    copyPathWithNotice(value, onNotify, notice);
  }

  function quoteAndUnmaximize(reference: string, snippet?: string) {
    if (maximized) {
      onChangeLayout(setWorkbenchMaximized(layout, false));
    }
    onQuoteToDraft(reference, snippet);
  }

  function commitTerminalRename(tab: ResolvedLiveTab) {
    const trimmed = renameValue.trim();
    if (trimmed && tab.terminal) {
      const termId = tab.terminal.id;
      terminalRuntime?.renameTerminal(termId, trimmed);
      onChangeTransient((prev) => ({
        ...prev,
        terminalNames: { ...prev.terminalNames, [termId]: trimmed },
      }));
    }
    setRenamingTabId(null);
  }

  return (
    <div
      className="wbShell"
      data-workbench-shell="true"
      data-workbench-live="true"
      data-workbench-width={Math.round(panelWidth)}
      data-workbench-maximized={maximized ? "true" : "false"}
      data-session-directory={directory}
      data-workbench-scope={target.scope}
    >
      {/* 40px Koto Design Tab Strip */}
      <div className={`wbTabBar ${hasTabs ? "hasTabs" : "isEmpty"}`} data-workbench-tabbar="true">
        <div className="wbTabStripArea">
          {hasTabs && (
            <div
              ref={stripRef}
              className="wbTabStrip koto-scroll-area"
              role="tablist"
              aria-label="工作台页签"
            >
              {tabs.map((tab) => {
                const isActive = activeTab?.id === tab.id;
                const isPreview = tab.kind === "file" && tab.preview;
                const termId = tab.terminal?.id;
                const labelInfo =
                  tab.terminal && terminalRuntime
                    ? {
                        primary: terminalRuntime.getName(
                          tab.terminal,
                          Math.max(
                            0,
                            (view.terminals?.items ?? []).findIndex((i) => i.id === termId),
                          ),
                        ),
                      }
                    : (labels[tab.id] ?? { primary: tab.title });
                const isDragging = dragTabId === tab.id;
                const isDropTarget = dropTargetId === tab.id && dragTabId !== tab.id;
                const canCloseTerminal =
                  tab.terminal &&
                  (tab.terminal.status === "live" || tab.terminal.status === "expired");
                const selectTermGesture = termId
                  ? terminalGesture({ ...target, kind: "select", id: termId })
                  : undefined;
                const closeTermGesture =
                  termId && canCloseTerminal
                    ? terminalGesture({ ...target, kind: "close", id: termId })
                    : undefined;

                return (
                  <ContextMenu.Root key={tab.id}>
                    <ContextMenu.Trigger asChild>
                      <div
                        role="tab"
                        tabIndex={isActive ? 0 : -1}
                        aria-selected={isActive}
                        draggable={tab.kind !== "html"}
                        data-wb-tab-id={tab.id}
                        data-wb-tab-kind={tab.kind}
                        data-wb-tab-preview={isPreview ? "true" : "false"}
                        data-wb-tab-pinned={tab.pinned ? "true" : "false"}
                        data-terminal-tab={termId}
                        data-terminal-action={selectTermGesture}
                        data-terminal-aux-action={closeTermGesture}
                        className={`wbTab ${isActive ? "isActive" : ""} ${isPreview ? "isPreview" : ""} ${isDragging ? "isDragging" : ""} ${isDropTarget ? "isDropTarget" : ""}`}
                        title={
                          tab.kind === "file" && tab.path
                            ? isOutsideWorkspacePath(tab.path)
                              ? tab.path
                              : `${directory}/${tab.path}`
                            : labelInfo.primary
                        }
                        onClick={() => onSelectTab(tab.id)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            onSelectTab(tab.id);
                          } else if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
                            const idx = tabs.findIndex((t) => t.id === tab.id);
                            if (idx < 0) return;
                            const delta = e.key === "ArrowRight" ? 1 : -1;
                            const next = tabs[(idx + delta + tabs.length) % tabs.length];
                            if (next) {
                              e.preventDefault();
                              onSelectTab(next.id);
                            }
                          }
                        }}
                        onDoubleClick={() => {
                          if (tab.kind === "file" && tab.preview) {
                            onPinTab(tab.id);
                          } else if (tab.kind === "terminal") {
                            setRenamingTabId(tab.id);
                            setRenameValue(labelInfo.primary);
                          }
                        }}
                        onAuxClick={(e) => {
                          if (e.button === 1) {
                            e.preventDefault();
                            if (!termId || canCloseTerminal) onCloseTab(tab.id);
                          }
                        }}
                        onDragStart={(e) => {
                          if (tab.kind === "html") return;
                          setDragTabId(tab.id);
                          e.dataTransfer.effectAllowed = "move";
                          e.dataTransfer.setData("text/plain", tab.id);
                        }}
                        onDragOver={(e) => {
                          if (tab.kind === "html") return;
                          e.preventDefault();
                          e.dataTransfer.dropEffect = "move";
                          setDropTargetId(tab.id);
                        }}
                        onDragLeave={() => {
                          if (dropTargetId === tab.id) setDropTargetId(null);
                        }}
                        onDrop={(e) => {
                          e.preventDefault();
                          const sourceId = dragTabId || e.dataTransfer.getData("text/plain");
                          if (sourceId && sourceId !== tab.id) {
                            onReorderTabs(sourceId, tab.id);
                          }
                          setDragTabId(null);
                          setDropTargetId(null);
                        }}
                        onDragEnd={() => {
                          setDragTabId(null);
                          setDropTargetId(null);
                        }}
                      >
                        <span className="wbTabIcon">
                          <LiveTabIcon tab={tab} />
                        </span>
                        {renamingTabId === tab.id ? (
                          <input
                            ref={renameInputRef}
                            className="wbTabRenameInput"
                            aria-label="重命名页签"
                            value={renameValue}
                            onClick={(e) => e.stopPropagation()}
                            onChange={(e) => setRenameValue(e.target.value)}
                            onBlur={() => commitTerminalRename(tab)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.preventDefault();
                                commitTerminalRename(tab);
                              } else if (e.key === "Escape") {
                                e.preventDefault();
                                setRenamingTabId(null);
                              }
                            }}
                          />
                        ) : (
                          <span className="wbTabLabelWrap">
                            <span className="wbTabLabelPrimary">{labelInfo.primary}</span>
                            {labelInfo.secondary && (
                              <span className="wbTabLabelSecondary">{labelInfo.secondary}</span>
                            )}
                          </span>
                        )}
                        {(!termId || canCloseTerminal) && (
                          <button
                            type="button"
                            className="wbTabCloseBtn"
                            aria-label={`关闭页签 ${labelInfo.primary}`}
                            title="关闭"
                            data-terminal-action={closeTermGesture}
                            onClick={(e) => {
                              e.stopPropagation();
                              onCloseTab(tab.id);
                            }}
                          >
                            <Icon name="x" size="xs" />
                          </button>
                        )}
                      </div>
                    </ContextMenu.Trigger>
                    <ContextMenu.Content>
                      {tab.kind === "file" && (
                        <ContextMenu.Item onSelect={() => onTogglePinTab(tab.id)}>
                          <Icon name="pin" size="sm" />
                          {tab.pinned ? "取消固定" : "固定页签"}
                        </ContextMenu.Item>
                      )}
                      {(() => {
                        const tabPath = tab.kind === "file" ? tab.path : undefined;
                        if (!tabPath) return null;
                        return (
                          <>
                            {!view.remote && view.connected && bridge.system && (
                              <ContextMenu.Item onSelect={() => revealPath(tabPath)}>
                                <Icon name="folder-open" size="sm" />用 Finder 打开
                              </ContextMenu.Item>
                            )}
                            <ContextMenu.Item
                              onSelect={() => {
                                const abs = `${directory.replace(/\/+$/, "")}/${tabPath}`;
                                copyText(abs, `已复制路径：${abs}`);
                              }}
                            >
                              <Icon name="copy" size="sm" />
                              复制路径
                            </ContextMenu.Item>
                          </>
                        );
                      })()}
                      {tab.kind === "terminal" && termId && (
                        <>
                          <ContextMenu.Item
                            onSelect={() => {
                              setRenamingTabId(tab.id);
                              setRenameValue(labelInfo.primary);
                            }}
                          >
                            <Icon name="pencil" size="sm" />
                            重命名终端
                          </ContextMenu.Item>
                          <ContextMenu.Item onSelect={() => terminalRuntime?.clearTerminal(termId)}>
                            <Icon name="eraser" size="sm" />
                            清屏
                          </ContextMenu.Item>
                        </>
                      )}
                      <ContextMenu.Separator />
                      {(!termId || canCloseTerminal) && (
                        <ContextMenu.Item
                          data-terminal-action={closeTermGesture}
                          onSelect={() => onCloseTab(tab.id)}
                        >
                          <Icon name="x" size="sm" />
                          关闭页签
                        </ContextMenu.Item>
                      )}
                      <ContextMenu.Item onSelect={() => onCloseBatchTabs("others", tab.id)}>
                        关闭其他
                      </ContextMenu.Item>
                      <ContextMenu.Item onSelect={() => onCloseBatchTabs("right", tab.id)}>
                        关闭右侧
                      </ContextMenu.Item>
                      <ContextMenu.Item onSelect={() => onCloseBatchTabs("all")}>
                        关闭全部
                      </ContextMenu.Item>
                    </ContextMenu.Content>
                  </ContextMenu.Root>
                );
              })}
            </div>
          )}

          {/* `+` menu sits immediately after tabs */}
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <Button
                variant="ghost"
                size="sm"
                shape="square"
                aria-label="打开工具"
                title="新建页签"
                data-wb-add-trigger="true"
              >
                <Icon name="plus" size="base" />
              </Button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Content align="start">
              <DropdownMenu.Item onSelect={onOpenBlankFiles}>
                <Icon name="file-text" size="sm" />
                <span>文件</span>
                <span className="wbMenuShortcut">⇧⌘E</span>
              </DropdownMenu.Item>
              <DropdownMenu.Item onSelect={onOpenDiff}>
                <Icon name="diff" size="sm" />
                <span>更改</span>
                <span className="wbMenuShortcut">⇧⌘D</span>
              </DropdownMenu.Item>
              {bridge.terminal && (
                <DropdownMenu.Item
                  title={terminalHint}
                  disabled={!terminalEnabled}
                  data-terminal-action={openTerminalGesture}
                  onSelect={onOpenTerminal}
                >
                  <Icon name="terminal" size="sm" />
                  <span>终端</span>
                  <span className="wbMenuShortcut">{terminalHint ?? "⌘J"}</span>
                </DropdownMenu.Item>
              )}
              {view.sessionId && (
                <DropdownMenu.Item onSelect={onOpenSideChat}>
                  <Icon name="messages-square" size="sm" />
                  <span>侧聊</span>
                  {sideAttention && <span className="wbMenuShortcut">{sideAttention}</span>}
                </DropdownMenu.Item>
              )}
              {view.sessionId && (
                <DropdownMenu.Item onSelect={onOpenChildren}>
                  <Icon name="git-fork" size="sm" />
                  <span>子会话</span>
                </DropdownMenu.Item>
              )}
            </DropdownMenu.Content>
          </DropdownMenu.Root>
        </div>

        {/* Fixed Right Chrome: Maximize/Restore + Collapse */}
        <div className="wbTabChrome">
          {!overlay && (
            <Button
              variant="ghost"
              size="sm"
              shape="square"
              aria-label={maximized ? "还原工作台" : "最大化工作台"}
              title={maximized ? "还原工作台" : "最大化工作台"}
              aria-pressed={maximized}
              onClick={() => onChangeLayout(setWorkbenchMaximized(layout, !maximized))}
            >
              <Icon name={maximized ? "minimize" : "maximize"} size="sm" />
            </Button>
          )}

          {overlay ? (
            <Button size="sm" variant="ghost" onClick={onCloseWorkbench}>
              返回对话
            </Button>
          ) : (
            <Button
              variant="ghost"
              size="sm"
              shape="square"
              aria-label="收起工作台"
              title="收起工作台"
              onClick={onCloseWorkbench}
            >
              <Icon name="panel-right" size="base" />
            </Button>
          )}
        </div>
      </div>

      {/* Active Tab Body OR Empty State */}
      <div className="wbContent">
        {!activeTab ? (
          <div className="wbEmptyState" data-workbench-empty="true">
            <section className="wbEmptyGrid" aria-label="可用工作台工具">
              <button type="button" className="wbEmptyCard" onClick={onOpenBlankFiles}>
                <span className="wbEmptyCardIcon">
                  <Icon name="file-text" size="base" />
                </span>
                <span className="wbEmptyCardLabel">文件</span>
              </button>
              <button type="button" className="wbEmptyCard" onClick={onOpenDiff}>
                <span className="wbEmptyCardIcon">
                  <Icon name="diff" size="base" />
                </span>
                <span className="wbEmptyCardLabel">更改</span>
              </button>
              {bridge.terminal && (
                <button
                  type="button"
                  className="wbEmptyCard"
                  title={terminalHint}
                  aria-description={terminalHint}
                  aria-disabled={!terminalEnabled}
                  data-terminal-action={openTerminalGesture}
                  onClick={terminalEnabled ? onOpenTerminal : undefined}
                >
                  <span className="wbEmptyCardIcon">
                    <Icon name="terminal" size="base" />
                  </span>
                  <span className="wbEmptyCardLabel">终端</span>
                </button>
              )}
              {view.sessionId && (
                <button type="button" className="wbEmptyCard" onClick={onOpenSideChat}>
                  <span className="wbEmptyCardIcon">
                    <Icon name="messages-square" size="base" />
                  </span>
                  <span className="wbEmptyCardLabel">侧聊</span>
                  {sideAttention && <span className="sideBadge">{sideAttention}</span>}
                </button>
              )}
              {view.sessionId && (
                <button type="button" className="wbEmptyCard" onClick={onOpenChildren}>
                  <span className="wbEmptyCardIcon">
                    <Icon name="git-fork" size="base" />
                  </span>
                  <span className="wbEmptyCardLabel">子会话</span>
                </button>
              )}
            </section>
          </div>
        ) : activeTab.kind === "children" ? (
          visible && <ChildPicker sides={sides} view={view} bridge={bridge} />
        ) : activeTab.child ? (
          visible && <ChildPane target={activeTab.child} view={view} bridge={bridge} />
        ) : activeTab.kind === "side-chat" ? (
          sideChat
        ) : activeTab.kind === "files" || activeTab.kind === "file" ? (
          <LiveWorkbenchFiles
            theme={theme}
            workspaceTick={workspaceTick}
            key={`${target.scope}:${activeTab.id}`}
            bridge={bridge}
            target={target}
            directory={directory}
            remote={Boolean(view.remote) || !view.connected}
            editor={editor}
            tab={activeTab.fileTab}
            workbenchWidth={panelWidth}
            treeOpen={fileTreeOpen}
            treeWidth={fileTree.pane.size}
            expandedDirs={fileTree.expanded}
            recentFiles={transient.recentFiles}
            onToggleTree={() =>
              onChangeLayout(setFileTreeState(layout, { open: !fileTreeOpen }), false)
            }
            onResizeTree={(nextWidth) =>
              onChangeLayout(setFileTreeState(layout, { width: nextWidth }), true)
            }
            onToggleDir={(dirPath) => {
              const nextExpanded = fileTree.expanded.includes(dirPath)
                ? fileTree.expanded.filter((item) => item !== dirPath)
                : expandDirectory(fileTree.expanded, dirPath);
              onChangeLayout(setFileTreeState(layout, { expanded: nextExpanded }), false);
            }}
            onExpandDir={(dirPath) => {
              const nextExpanded = expandDirectory(fileTree.expanded, dirPath);
              onChangeLayout(setFileTreeState(layout, { expanded: nextExpanded }), false);
            }}
            onOpenLink={onOpenLink}
            onOpenFile={onOpenFile}
            onUpdateTab={onUpdateFileTab}
            onOpenHtmlPreview={onOpenHtmlPreview}
            onQuoteToDraft={quoteAndUnmaximize}
            onNotify={onNotify}
          />
        ) : activeTab.kind === "diff" ? (
          bridge.diff ? (
            <LiveWorkbenchDiff
              workspaceTick={workspaceTick}
              key={target.scope}
              target={target}
              online={view.connected}
              bridge={bridge.diff}
              workbenchWidth={panelWidth}
              theme={theme}
              saved={savedReviewsList(layout)}
              onSaveReview={(review, scrolling) =>
                onChangeLayout(saveReviewState(layout, review), scrolling)
              }
              onOpenFile={(path) => onOpenFile({ path, line: 1 }, { pin: false })}
              onRevealFile={
                !view.remote && view.connected && bridge.system ? revealPath : undefined
              }
              onQuoteToDraft={quoteAndUnmaximize}
              onNotify={onNotify}
              onError={onError}
            />
          ) : (
            <div className="wbLiveStatus" role="status">
              当前环境暂不支持变更审阅。
            </div>
          )
        ) : activeTab.kind === "terminal" ? (
          activeTab.terminal ? (
            <LiveWorkbenchTerminal
              key={activeTab.terminal.id}
              bridge={bridge}
              view={view}
              item={activeTab.terminal}
              index={Math.max(
                0,
                (view.terminals?.items ?? []).findIndex((i) => i.id === activeTab.terminal?.id),
              )}
              directory={directory}
              commands={terminalCommands}
            />
          ) : (
            <TerminalUnavailable />
          )
        ) : activeTab.htmlTab?.service ? (
          <ServicePanel
            key={activeTab.id + ":" + activeTab.htmlTab.runId}
            bridge={bridge.devService}
            target={{ ...target, sessionId: activeTab.htmlTab.sourceSessionId ?? target.sessionId }}
            url={activeTab.htmlTab.service}
          />
        ) : activeTab.htmlTab ? (
          <SandboxedHtmlPreview
            key={activeTab.htmlTab.id}
            {...activeTab.htmlTab}
            theme={theme}
            surface="workbench-tab"
            metaLabel={basename(directory) || directory}
            onRefresh={() =>
              onChangeTransient((prev) =>
                updateHtmlTab(prev, activeTab.id, (tab) => ({
                  ...tab,
                  stopped: false,
                  showSource: false,
                  runId: tab.runId + 1,
                })),
              )
            }
            onStop={() =>
              onChangeTransient((prev) =>
                updateHtmlTab(prev, activeTab.id, (tab) => ({ ...tab, stopped: true })),
              )
            }
            onToggleSource={() =>
              onChangeTransient((prev) =>
                updateHtmlTab(prev, activeTab.id, (tab) => ({
                  ...tab,
                  showSource: !tab.showSource,
                })),
              )
            }
          />
        ) : null}
      </div>
    </div>
  );
}
