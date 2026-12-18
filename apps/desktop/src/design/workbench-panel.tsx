import { Button, ContextMenu, DropdownMenu, FileIcon, Icon } from "@koto/design";
import { useEffect, useRef, useState } from "react";
import { SandboxedHtmlPreview } from "./html-sandbox.tsx";
import { WorkbenchDiff } from "./workbench-diff.tsx";
import { WorkbenchFiles } from "./workbench-files.tsx";
import type { SessionWorkbenchFixtures } from "./workbench-mock-data.ts";
import {
  applyDiffAction,
  closeBatchTabs,
  closeTab,
  disambiguateTabLabels,
  navigateFileHistory,
  openBlankFileTab,
  openDiffTab,
  openFileTab,
  openHtmlTab,
  openTerminalTab,
  pinTab,
  reorderTabs,
  togglePinTab,
  type WorkbenchState,
  type WorkbenchTab,
} from "./workbench-state.ts";
import { WorkbenchTerminal } from "./workbench-terminal.tsx";

export interface WorkbenchPanelProps {
  state: WorkbenchState;
  fixtures: SessionWorkbenchFixtures;
  panelWidth: number;
  overlay: boolean;
  offline: boolean;
  theme: "light" | "dark";
  terminalFontSize: number;
  terminalFontFamily: string;
  onChangeState: (updater: (prev: WorkbenchState) => WorkbenchState) => void;
  onCloseWorkbench: () => void;
  onQuoteToDraft: (reference: string, snippet?: string) => void;
  onNotify: (message: string) => void;
}

function TabLeadingIcon({ tab }: { tab: WorkbenchTab }) {
  if (tab.kind === "file") {
    return tab.path ? <FileIcon path={tab.path} /> : <Icon name="file-text" size="sm" />;
  }
  if (tab.kind === "diff") return <Icon name="diff" size="sm" />;
  if (tab.kind === "terminal") return <Icon name="terminal" size="sm" />;
  return <Icon name="layout-template" size="sm" />;
}

export function WorkbenchPanel({
  state,
  fixtures,
  panelWidth,
  overlay,
  offline,
  theme,
  terminalFontSize,
  terminalFontFamily,
  onChangeState,
  onCloseWorkbench,
  onQuoteToDraft,
  onNotify,
}: WorkbenchPanelProps) {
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

  const activeTab = state.tabs.find((t) => t.id === state.activeTabId) ?? state.tabs[0] ?? null;
  const labels = disambiguateTabLabels(state.tabs);
  const hasTabs = state.tabs.length > 0;

  function copyText(value: string, notice: string) {
    try {
      void navigator.clipboard?.writeText(value);
    } catch {
      // Ignore in headless environments
    }
    onNotify(notice);
  }

  function quoteAndUnmaximize(reference: string, snippet?: string) {
    if (state.maximized) {
      onChangeState((prev) => ({ ...prev, maximized: false }));
    }
    onQuoteToDraft(reference, snippet);
  }

  function commitTabRename(tabId: string) {
    const trimmed = renameValue.trim();
    if (trimmed) {
      onChangeState((prev) => ({
        ...prev,
        tabs: prev.tabs.map((t) => (t.id === tabId ? { ...t, title: trimmed } : t)),
      }));
    }
    setRenamingTabId(null);
  }

  return (
    <div
      className="wbShell"
      data-workbench-shell="true"
      data-workbench-width={Math.round(panelWidth)}
      data-workbench-maximized={state.maximized ? "true" : "false"}
      data-session-directory={fixtures.directory}
    >
      {/* 40px Grok Build Tab Strip: [Tabs...] [+]  ...spacer...  [Maximize] [Collapse] */}
      <div className={`wbTabBar ${hasTabs ? "hasTabs" : "isEmpty"}`} data-workbench-tabbar="true">
        <div className="wbTabStripArea">
          {hasTabs && (
            <div className="wbTabStrip koto-scroll-area" role="tablist" aria-label="工作台页签">
              {state.tabs.map((tab) => {
                const isActive = activeTab?.id === tab.id;
                const isPreview = tab.kind === "file" && tab.preview;
                const labelInfo = labels[tab.id] ?? { primary: tab.title };
                const isDragging = dragTabId === tab.id;
                const isDropTarget = dropTargetId === tab.id && dragTabId !== tab.id;

                return (
                  <ContextMenu.Root key={tab.id}>
                    <ContextMenu.Trigger asChild>
                      <div
                        role="tab"
                        tabIndex={isActive ? 0 : -1}
                        aria-selected={isActive}
                        draggable
                        data-wb-tab-id={tab.id}
                        data-wb-tab-kind={tab.kind}
                        data-wb-tab-preview={isPreview ? "true" : "false"}
                        data-wb-tab-pinned={tab.pinned ? "true" : "false"}
                        className={`wbTab ${isActive ? "isActive" : ""} ${isPreview ? "isPreview" : ""} ${isDragging ? "isDragging" : ""} ${isDropTarget ? "isDropTarget" : ""}`}
                        title={
                          tab.kind === "file" && tab.path
                            ? `${fixtures.directory}/${tab.path}`
                            : tab.title
                        }
                        onClick={() => onChangeState((prev) => ({ ...prev, activeTabId: tab.id }))}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            onChangeState((prev) => ({ ...prev, activeTabId: tab.id }));
                          } else if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
                            const idx = state.tabs.findIndex((t) => t.id === tab.id);
                            if (idx < 0) return;
                            const delta = e.key === "ArrowRight" ? 1 : -1;
                            const next =
                              state.tabs[(idx + delta + state.tabs.length) % state.tabs.length];
                            if (next) {
                              e.preventDefault();
                              onChangeState((prev) => ({ ...prev, activeTabId: next.id }));
                            }
                          }
                        }}
                        onDoubleClick={() => {
                          if (tab.kind === "file" && tab.preview) {
                            onChangeState((prev) => pinTab(prev, tab.id));
                          } else if (tab.kind === "terminal") {
                            setRenamingTabId(tab.id);
                            setRenameValue(tab.title);
                          }
                        }}
                        onAuxClick={(e) => {
                          if (e.button === 1) {
                            e.preventDefault();
                            onChangeState((prev) => closeTab(prev, tab.id));
                          }
                        }}
                        onDragStart={(e) => {
                          setDragTabId(tab.id);
                          e.dataTransfer.effectAllowed = "move";
                          e.dataTransfer.setData("text/plain", tab.id);
                        }}
                        onDragOver={(e) => {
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
                            onChangeState((prev) => reorderTabs(prev, sourceId, tab.id));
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
                          <TabLeadingIcon tab={tab} />
                        </span>
                        {renamingTabId === tab.id ? (
                          <input
                            ref={renameInputRef}
                            className="wbTabRenameInput"
                            aria-label="重命名页签"
                            value={renameValue}
                            onClick={(e) => e.stopPropagation()}
                            onChange={(e) => setRenameValue(e.target.value)}
                            onBlur={() => commitTabRename(tab.id)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.preventDefault();
                                commitTabRename(tab.id);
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
                        <button
                          type="button"
                          className="wbTabCloseBtn"
                          aria-label={`关闭页签 ${labelInfo.primary}`}
                          title="关闭"
                          onClick={(e) => {
                            e.stopPropagation();
                            onChangeState((prev) => closeTab(prev, tab.id));
                          }}
                        >
                          <Icon name="x" size="xs" />
                        </button>
                      </div>
                    </ContextMenu.Trigger>
                    <ContextMenu.Content>
                      {tab.kind === "file" && (
                        <ContextMenu.Item
                          onSelect={() => onChangeState((prev) => togglePinTab(prev, tab.id))}
                        >
                          <Icon name="pin" size="sm" />
                          {tab.pinned ? "取消固定" : "固定页签"}
                        </ContextMenu.Item>
                      )}
                      {tab.kind === "file" && tab.path && (
                        <ContextMenu.Item
                          onSelect={() => {
                            if (tab.path) {
                              copyText(
                                `${fixtures.directory}/${tab.path}`,
                                `已复制路径：${fixtures.directory}/${tab.path}`,
                              );
                            }
                          }}
                        >
                          <Icon name="copy" size="sm" />
                          复制路径
                        </ContextMenu.Item>
                      )}
                      {tab.kind === "terminal" && (
                        <>
                          <ContextMenu.Item
                            onSelect={() => {
                              setRenamingTabId(tab.id);
                              setRenameValue(tab.title);
                            }}
                          >
                            <Icon name="pencil" size="sm" />
                            重命名终端
                          </ContextMenu.Item>
                          <ContextMenu.Item
                            onSelect={() =>
                              onChangeState((prev) => ({
                                ...prev,
                                tabs: prev.tabs.map((t) =>
                                  t.id === tab.id && t.kind === "terminal"
                                    ? { ...t, lines: [], selectedOutput: "" }
                                    : t,
                                ),
                              }))
                            }
                          >
                            <Icon name="eraser" size="sm" />
                            清屏
                          </ContextMenu.Item>
                        </>
                      )}
                      <ContextMenu.Separator />
                      <ContextMenu.Item
                        onSelect={() => onChangeState((prev) => closeTab(prev, tab.id))}
                      >
                        <Icon name="x" size="sm" />
                        关闭页签
                      </ContextMenu.Item>
                      <ContextMenu.Item
                        onSelect={() =>
                          onChangeState((prev) => closeBatchTabs(prev, tab.id, "others"))
                        }
                      >
                        关闭其他
                      </ContextMenu.Item>
                      <ContextMenu.Item
                        onSelect={() =>
                          onChangeState((prev) => closeBatchTabs(prev, tab.id, "right"))
                        }
                      >
                        关闭右侧
                      </ContextMenu.Item>
                      <ContextMenu.Item
                        onSelect={() =>
                          onChangeState((prev) => closeBatchTabs(prev, tab.id, "all"))
                        }
                      >
                        关闭全部
                      </ContextMenu.Item>
                    </ContextMenu.Content>
                  </ContextMenu.Root>
                );
              })}
            </div>
          )}

          {/* Grok Build: `+` button sits immediately after the tabs (far left when empty) */}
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
              <DropdownMenu.Item onSelect={() => onChangeState((prev) => openBlankFileTab(prev))}>
                <Icon name="file-text" size="sm" />
                <span>文件</span>
                <span className="wbMenuShortcut">⇧⌘E</span>
              </DropdownMenu.Item>
              <DropdownMenu.Item
                onSelect={() => onChangeState((prev) => openDiffTab(prev, fixtures.baseBranch))}
              >
                <Icon name="diff" size="sm" />
                <span>更改</span>
                <span className="wbMenuShortcut">⇧⌘G</span>
              </DropdownMenu.Item>
              <DropdownMenu.Item onSelect={() => onChangeState((prev) => openTerminalTab(prev))}>
                <Icon name="terminal" size="sm" />
                <span>终端</span>
                <span className="wbMenuShortcut">⌘J</span>
              </DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Root>
        </div>

        {/* Fixed Right Chrome: ONLY Maximize/Restore + Collapse (Grok Build layout) */}
        <div className="wbTabChrome">
          {!overlay && (
            <Button
              variant="ghost"
              size="sm"
              shape="square"
              aria-label={state.maximized ? "还原工作台" : "最大化工作台"}
              title={state.maximized ? "还原工作台" : "最大化工作台"}
              aria-pressed={state.maximized}
              onClick={() => onChangeState((prev) => ({ ...prev, maximized: !prev.maximized }))}
            >
              <Icon name={state.maximized ? "minimize" : "maximize"} size="sm" />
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

      {/* Active Tab Body OR Grok Build Centered Card Grid Empty State */}
      <div className="wbContent">
        {!activeTab ? (
          <div className="wbEmptyState" data-workbench-empty="true">
            <section className="wbEmptyGrid" aria-label="可用工作台工具">
              <button
                type="button"
                className="wbEmptyCard"
                onClick={() => onChangeState((prev) => openBlankFileTab(prev))}
              >
                <span className="wbEmptyCardIcon">
                  <Icon name="file-text" size="base" />
                </span>
                <span className="wbEmptyCardLabel">文件</span>
              </button>
              <button
                type="button"
                className="wbEmptyCard"
                onClick={() => onChangeState((prev) => openDiffTab(prev, fixtures.baseBranch))}
              >
                <span className="wbEmptyCardIcon">
                  <Icon name="diff" size="base" />
                </span>
                <span className="wbEmptyCardLabel">更改</span>
              </button>
              <button
                type="button"
                className="wbEmptyCard"
                onClick={() => onChangeState((prev) => openTerminalTab(prev))}
              >
                <span className="wbEmptyCardIcon">
                  <Icon name="terminal" size="base" />
                </span>
                <span className="wbEmptyCardLabel">终端</span>
              </button>
            </section>
          </div>
        ) : activeTab.kind === "file" ? (
          <WorkbenchFiles
            key={activeTab.id}
            tab={activeTab}
            fixtures={fixtures}
            workbenchWidth={panelWidth}
            treeOpen={state.fileTreeOpen}
            treeWidth={state.fileTreeWidth}
            expandedDirs={state.expandedDirs ?? {}}
            recentFiles={state.recentFiles ?? []}
            onToggleTree={() =>
              onChangeState((prev) => ({ ...prev, fileTreeOpen: !prev.fileTreeOpen }))
            }
            onResizeTree={(nextWidth) =>
              onChangeState((prev) => ({ ...prev, fileTreeWidth: nextWidth }))
            }
            onToggleDir={(dirPath) =>
              onChangeState((prev) => ({
                ...prev,
                expandedDirs: {
                  ...(prev.expandedDirs ?? {}),
                  [dirPath]: !(prev.expandedDirs?.[dirPath] ?? true),
                },
              }))
            }
            onOpenFile={(path, opts) =>
              onChangeState((prev) =>
                openFileTab(prev, path, {
                  preview: opts.preview,
                  line: opts.line,
                  targetTabId: activeTab.path === null ? activeTab.id : undefined,
                }),
              )
            }
            onCreateNewFile={() => onNotify("已准备新建文件（演示模式不写入磁盘）")}
            onOpenHtmlPreview={(title, html) =>
              onChangeState((prev) => openHtmlTab(prev, title, html))
            }
            onNavigateHistory={(dir) =>
              onChangeState((prev) => navigateFileHistory(prev, activeTab.id, dir))
            }
            onUpdateTab={(patch) =>
              onChangeState((prev) => ({
                ...prev,
                tabs: prev.tabs.map((t) =>
                  t.id === activeTab.id && t.kind === "file" ? { ...t, ...patch } : t,
                ),
              }))
            }
            onQuoteToDraft={quoteAndUnmaximize}
            onCopyFullPath={(path) =>
              copyText(`${fixtures.directory}/${path}`, `已复制路径：${fixtures.directory}/${path}`)
            }
            onCopyRelativePath={(path) => copyText(path, `已复制相对路径：${path}`)}
            onRevealInFinder={(path) =>
              onNotify(`已在 Finder 中显示：${fixtures.directory}/${path}`)
            }
          />
        ) : activeTab.kind === "diff" ? (
          <WorkbenchDiff
            key={activeTab.id}
            tab={activeTab}
            diffs={state.diffs}
            workbenchWidth={panelWidth}
            treeOpen={state.diffTreeOpen}
            treeWidth={state.diffTreeWidth}
            branch={fixtures.branch}
            baseBranch={fixtures.baseBranch}
            availableBaseBranches={fixtures.availableBaseBranches}
            commits={fixtures.commits}
            onToggleTree={() =>
              onChangeState((prev) => ({ ...prev, diffTreeOpen: !prev.diffTreeOpen }))
            }
            onResizeTree={(nextWidth) =>
              onChangeState((prev) => ({ ...prev, diffTreeWidth: nextWidth }))
            }
            onUpdateTab={(patch) =>
              onChangeState((prev) => ({
                ...prev,
                tabs: prev.tabs.map((t) =>
                  t.id === activeTab.id && t.kind === "diff" ? { ...t, ...patch } : t,
                ),
              }))
            }
            onDiffAction={(path, action) =>
              onChangeState((prev) => ({
                ...prev,
                diffs: applyDiffAction(prev.diffs, path, action),
              }))
            }
            onStageAll={(stage) =>
              onChangeState((prev) => ({
                ...prev,
                diffs: prev.diffs.map((f) =>
                  f.discarded || f.branchOnly ? f : { ...f, staged: stage, unstaged: !stage },
                ),
              }))
            }
            onRefresh={() => onNotify("已刷新模拟工作区变更状态")}
            onOpenFile={(path) =>
              onChangeState((prev) => openFileTab(prev, path, { preview: true }))
            }
            onQuoteToDraft={quoteAndUnmaximize}
            onCopyPath={(path) => copyText(path, `已复制路径：${path}`)}
          />
        ) : activeTab.kind === "terminal" ? (
          <WorkbenchTerminal
            key={activeTab.id}
            tab={activeTab}
            directory={fixtures.directory}
            device={fixtures.device}
            offline={offline}
            fontSize={terminalFontSize}
            fontFamily={terminalFontFamily}
            onUpdateTab={(nextTab) =>
              onChangeState((prev) => ({
                ...prev,
                tabs: prev.tabs.map((t) => (t.id === activeTab.id ? nextTab : t)),
              }))
            }
            onOpenFileLine={(path, line) =>
              onChangeState((prev) =>
                openFileTab(prev, path, { preview: true, line, forceSource: true }),
              )
            }
            onQuoteOutputToDraft={(text) => quoteAndUnmaximize(activeTab.title, text)}
          />
        ) : (
          <SandboxedHtmlPreview
            key={activeTab.id}
            title={activeTab.title}
            html={activeTab.html}
            theme={theme}
            showSource={activeTab.showSource}
            stopped={activeTab.stopped}
            runId={activeTab.runId}
            surface="workbench-tab"
            metaLabel={`${fixtures.device} · ${fixtures.rootLabel}`}
            onRefresh={() =>
              onChangeState((prev) => ({
                ...prev,
                tabs: prev.tabs.map((t) =>
                  t.id === activeTab.id && t.kind === "html"
                    ? { ...t, stopped: false, showSource: false, runId: t.runId + 1 }
                    : t,
                ),
              }))
            }
            onStop={() =>
              onChangeState((prev) => ({
                ...prev,
                tabs: prev.tabs.map((t) =>
                  t.id === activeTab.id && t.kind === "html" ? { ...t, stopped: true } : t,
                ),
              }))
            }
            onToggleSource={() =>
              onChangeState((prev) => ({
                ...prev,
                tabs: prev.tabs.map((t) =>
                  t.id === activeTab.id && t.kind === "html"
                    ? { ...t, showSource: !t.showSource }
                    : t,
                ),
              }))
            }
          />
        )}
      </div>
    </div>
  );
}
