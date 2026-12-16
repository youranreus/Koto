import {
  Button,
  ContextMenu,
  DropdownMenu,
  FileIcon,
  Icon,
  type IconName,
  Tabs,
} from "@koto/design";
import { type ReactNode, useEffect, useEffectEvent, useRef, useState } from "react";
import type { DesktopBridge, View } from "./access.ts";
import { DiffPanel } from "./diff-panel.tsx";
import type { FileLocation } from "./file-access.ts";
import { FilePanel, newBrowser } from "./file-panel.tsx";
import {
  closeAllTabs,
  closedFiles,
  closeOtherTabs,
  closeRightTabs,
  closeTab,
  isTerminalTab,
  navigate,
  pinnedMetadata,
  reorderTabs,
} from "./file-tabs.ts";
import { expandDirectory, type FileTab, treePaneSizes, type WorkspaceLayout } from "./layout.ts";
import styles from "./shell.module.css";
import type { useWorkspaceCommands } from "./workspace-commands.ts";

export function Tool({
  name,
  label,
  title,
  className,
  disabled,
  onClick,
}: {
  name: IconName;
  label: string;
  title?: string | undefined;
  className?: string | undefined;
  disabled?: boolean | undefined;
  onClick: () => void;
}) {
  return (
    <Button
      size="sm"
      variant="quiet"
      {...(className ? { className } : {})}
      disabled={disabled}
      aria-label={label}
      title={title ?? label}
      onClick={onClick}
    >
      <Icon name={name} size="sm" />
    </Button>
  );
}

export interface WorkspacePage {
  id: string;
  title: string;
  content: ReactNode;
  padded?: boolean;
}

function tabIcon(id: string, title: string): ReactNode {
  if (id.startsWith("file:")) return <FileIcon path={title} />;
  if (id === "files") return <Icon name="folder" size="sm" />;
  if (id === "diff") return <Icon name="diff" size="sm" />;
  if (isTerminalTab(id)) return <Icon name="terminal" size="sm" />;
  return <Icon name="info" size="sm" />;
}

export function WorkspaceTabs({
  layout,
  change,
  pages: staticPages,
  view,
  bridge,
  commands,
  appendReference,
}: {
  view: View;
  bridge: DesktopBridge;
  commands: ReturnType<typeof useWorkspaceCommands>;
  appendReference: (text: string) => void;
  layout: WorkspaceLayout;
  change: (next: WorkspaceLayout, resize?: boolean) => void;
  pages: readonly WorkspacePage[];
}) {
  const { pinned, selected } = layout;
  const [preview, setPreview] = useState<string | null>(null);
  const openPreview = preview && !pinned.includes(preview) ? preview : null;
  const active = openPreview ?? selected ?? pinned[0] ?? null;
  const [temporary, setTemporary] = useState<FileTab>();
  const draggedId = useRef<string | null>(null);
  const fileTree = layout.fileTree ?? {
    pane: { mode: "split" as const, size: treePaneSizes.initial },
    expanded: [],
  };
  const [browser, setBrowser] = useState({ ...newBrowser, expanded: fileTree.expanded });
  const files = layout.files ?? [];
  const right =
    layout.right.mode === "collapsed" ? { ...layout.right, mode: "split" as const } : layout.right;
  const getTab = (id: string | undefined) =>
    files.find((file) => file.id === id) ?? (temporary?.id === id ? temporary : undefined);
  const getTabPath = (id: string) => {
    const tab = getTab(id);
    return tab?.history[tab.index]?.path;
  };
  function save(tab: FileTab, throttle = false) {
    if (pinned.includes(tab.id)) change(pinnedMetadata(layout, tab), throttle);
    else setTemporary(tab);
  }
  function open(location: FileLocation, keep: boolean, from?: FileTab) {
    const existing = files.find((f) => f.history[f.index]?.path === location.path);
    const activeTemp = temporary && !pinned.includes(temporary.id) ? temporary : undefined;
    const reuse =
      existing ?? (keep ? undefined : from && !pinned.includes(from.id) ? from : activeTemp);
    const tab = navigate(reuse, location);
    if (existing || keep || pinned.includes(tab.id)) {
      const next = pinned.includes(tab.id) ? pinned : [...pinned, tab.id];
      setPreview(null);
      change(pinnedMetadata({ ...layout, right, pinned: next, selected: tab.id }, tab));
    } else {
      setTemporary(tab);
      setPreview(tab.id);
      if (right !== layout.right) change({ ...layout, right });
    }
  }
  const apply = useEffectEvent(() => {
    const command = commands.pageRequest;
    if (!command) return;
    if (command.scope === view.workbench?.scope) {
      let nextLayout = layout;
      if (command.location?.path.endsWith("/")) {
        const path = command.location.path.slice(0, -1);
        const expanded = expandDirectory(browser.expanded, path);
        nextLayout = { ...layout, fileTree: { ...fileTree, expanded } };
        setBrowser({
          ...browser,
          query: "",
          focus: path,
          visit: (browser.visit ?? 0) + 1,
          expanded,
        });
      }
      if (command.location && !command.location.path.endsWith("/"))
        open(command.location, !!command.pin);
      else if (command.pin || pinned.includes(command.id)) {
        setPreview(null);
        change({
          ...nextLayout,
          right,
          pinned: pinned.includes(command.id) ? pinned : [...pinned, command.id],
          selected: command.id,
        });
      } else {
        setPreview(command.id);
        if (nextLayout !== layout || right !== layout.right) change({ ...nextLayout, right });
      }
    }
    commands.finishPage();
  });
  useEffect(() => {
    if (commands.pageRequest) apply();
  }, [commands.pageRequest]);
  const pages: WorkspacePage[] = staticPages.map((p) => ({ ...p, padded: true }));
  if (view.sessionId && view.targetKey && view.workbench && bridge.files) {
    const target = {
      sessionId: view.sessionId,
      targetKey: view.targetKey,
      scope: view.workbench.scope,
    };
    if (bridge.diff) {
      const saved = [...(layout.review ? [layout.review] : []), ...(layout.previousReviews ?? [])];
      pages.push({
        id: "diff",
        title: "变更审阅",
        content: (
          <DiffPanel
            key={target.scope}
            target={target}
            bridge={bridge.diff}
            saved={saved}
            save={(review, scrolling) => {
              const previousReviews = saved
                .filter((item) => item.branch !== review.branch || item.baseRef !== review.baseRef)
                .slice(0, 12);
              change({ ...layout, review, previousReviews }, scrolling);
            }}
            open={(path) => open({ path, line: 1 }, false)}
            append={appendReference}
          />
        ),
      });
    }
    const panel = (tab?: FileTab) => (
      <FilePanel
        editor={view.editor ?? "vscode"}
        {...(tab && { tab })}
        target={target}
        bridge={bridge}
        remote={view.remote !== false}
        browser={browser}
        pane={fileTree.pane}
        setPane={(pane) =>
          change({ ...layout, fileTree: { ...fileTree, pane } }, pane.mode === fileTree.pane.mode)
        }
        setBrowser={(next) => {
          setBrowser(next);
          if (next.expanded !== browser.expanded)
            change({ ...layout, fileTree: { ...fileTree, expanded: next.expanded } });
        }}
        save={save}
        open={(location, pin) => open(location, pin, tab)}
        append={appendReference}
        report={commands.report}
        closeAll={() => {
          setPreview(null);
          setTemporary(undefined);
          change(closedFiles(layout));
        }}
      />
    );
    pages.push({ id: "files", title: "文件", content: panel() });
    for (const tab of [
      ...files,
      ...(temporary && openPreview === temporary.id ? [temporary] : []),
    ]) {
      const path = tab.history[tab.index]?.path;
      if (path)
        pages.push({ id: tab.id, title: path.split("/").at(-1) ?? path, content: panel(tab) });
    }
  }
  const ids = openPreview ? [...pinned, openPreview] : [...pinned];
  const maximized = layout.right.mode === "maximized";
  function select(id: string) {
    if (!pinned.includes(id)) {
      setPreview(id);
      return;
    }
    setPreview(null);
    if (id !== selected) change({ ...layout, selected: id });
  }
  function pin(id: string) {
    if (pinned.includes(id)) return;
    const tabData = getTab(id);
    setPreview(null);
    if (temporary?.id === id) setTemporary(undefined);
    change(pinnedMetadata({ ...layout, pinned: [...pinned, id], selected: id }, tabData));
  }
  function unpin(id: string) {
    if (!pinned.includes(id)) return;
    const tabData = getTab(id);
    if (tabData) setTemporary(tabData);
    setPreview(id);
    change(closeTab(layout, id));
  }
  function close(id: string) {
    if (!pinned.includes(id)) {
      if (openPreview === id) setPreview(null);
      if (temporary?.id === id) setTemporary(undefined);
      return;
    }
    change(closeTab(layout, id));
  }
  function handleCloseOther(keepId: string) {
    if (pinned.includes(keepId)) {
      setPreview(null);
      setTemporary(undefined);
      change(closeOtherTabs(layout, keepId));
    } else {
      // Keep ephemeral tab as active preview and remove all non-terminal pinned tabs
      change(closeAllTabs(layout));
      setPreview(keepId);
    }
  }
  function handleCloseRight(pivotId: string) {
    if (!pinned.includes(pivotId)) return;
    setPreview(null);
    setTemporary(undefined);
    change(closeRightTabs(layout, pivotId));
  }
  function handleCloseAll() {
    setPreview(null);
    setTemporary(undefined);
    change(closeAllTabs(layout));
  }
  function copyPath(id: string) {
    const path = getTabPath(id);
    if (!path) return;
    void navigator.clipboard?.writeText(path).catch(() => {
      commands.report("无法复制路径。");
    });
  }
  function move(from: number, to: number) {
    if (from < 0 || to < 0 || to >= pinned.length) return;
    const next = [...pinned];
    const [item] = next.splice(from, 1);
    if (!item) return;
    next.splice(to, 0, item);
    change({ ...layout, pinned: next });
  }
  function handleDrop(targetId: string) {
    const fromId = draggedId.current;
    draggedId.current = null;
    if (!fromId || fromId === targetId) return;
    if (!pinned.includes(targetId)) return;
    const wasEphemeral = !pinned.includes(fromId);
    const nextLayout = reorderTabs(
      layout,
      fromId,
      targetId,
      wasEphemeral ? getTab(fromId) : undefined,
    );
    if (wasEphemeral) {
      setPreview(null);
      setTemporary(undefined);
    }
    change(nextLayout);
  }
  function openTool(id: string, pinByDefault = false) {
    if (pinned.includes(id)) {
      select(id);
      return;
    }
    if (pinByDefault) {
      pin(id);
    } else {
      setPreview(id);
      if (right !== layout.right) change({ ...layout, right });
    }
  }
  function openTerminalTool() {
    if (
      !view.terminals ||
      !bridge.terminal ||
      !view.targetKey ||
      !view.sessionId ||
      !view.workbench
    )
      return;
    void bridge.terminal({
      targetKey: view.targetKey,
      sessionId: view.sessionId,
      scope: view.workbench.scope,
      kind: "open",
    });
  }

  const toolMenuContent = (
    <DropdownMenu.Content aria-label="打开工具菜单">
      {bridge.files && (
        <DropdownMenu.Item onSelect={() => openTool("files", true)}>
          <Icon name="folder" size="sm" />
          <span>文件</span>
        </DropdownMenu.Item>
      )}
      {bridge.diff && (
        <DropdownMenu.Item onSelect={() => openTool("diff", true)}>
          <Icon name="diff" size="sm" />
          <span>变更审阅</span>
        </DropdownMenu.Item>
      )}
      {view.terminals && bridge.terminal && (
        <DropdownMenu.Item onSelect={openTerminalTool}>
          <Icon name="terminal" size="sm" />
          <span>终端</span>
        </DropdownMenu.Item>
      )}
      {(bridge.files || bridge.diff || (view.terminals && bridge.terminal)) &&
        staticPages.length > 0 && <DropdownMenu.Separator />}
      {staticPages.map((page) => (
        <DropdownMenu.Item key={page.id} onSelect={() => openTool(page.id, true)}>
          <Icon name="info" size="sm" />
          <span>{page.title}信息</span>
        </DropdownMenu.Item>
      ))}
    </DropdownMenu.Content>
  );

  return (
    <Tabs.Root
      className={styles.pages}
      value={active ?? ""}
      onValueChange={(value) => {
        if (value) select(value);
      }}
    >
      <div className={styles.tabs} data-workbench-tabbar="">
        <Tabs.List aria-label="工作台页签" className={styles.scroller}>
          {ids.map((id) => {
            const page = pages.find((item) => item.id === id);
            const title = page?.title ?? (isTerminalTab(id) ? "终端" : "暂不可用");
            const isPinned = pinned.includes(id);
            const isEphemeral = !isPinned;
            const path = getTabPath(id);
            return (
              <ContextMenu.Root key={id}>
                <ContextMenu.Trigger asChild>
                  <div className={styles.tabWrap} data-tab-id={id}>
                    <Tabs.Trigger
                      value={id}
                      className={styles.tabItem}
                      data-ephemeral={isEphemeral || undefined}
                      title={path ?? title}
                      draggable
                      onDragStart={(e) => {
                        draggedId.current = id;
                        e.dataTransfer.effectAllowed = "move";
                        e.dataTransfer.setData("text/plain", id);
                      }}
                      onDragOver={(e) => {
                        if (draggedId.current && draggedId.current !== id) {
                          e.preventDefault();
                          e.dataTransfer.dropEffect = "move";
                        }
                      }}
                      onDrop={(e) => {
                        e.preventDefault();
                        handleDrop(id);
                      }}
                      onDragEnd={() => {
                        draggedId.current = null;
                      }}
                      onDoubleClick={() => {
                        if (isEphemeral) pin(id);
                      }}
                      onMouseDown={(e) => {
                        if (e.button === 1) e.preventDefault();
                      }}
                      onAuxClick={(e) => {
                        if (e.button === 1) {
                          e.preventDefault();
                          close(id);
                        }
                      }}
                      onKeyDown={(e) => {
                        if (
                          e.nativeEvent.isComposing ||
                          !e.altKey ||
                          !["ArrowLeft", "ArrowRight"].includes(e.key)
                        )
                          return;
                        e.preventDefault();
                        e.stopPropagation();
                        const from = pinned.indexOf(id);
                        move(from, from + (e.key === "ArrowLeft" ? -1 : 1));
                      }}
                    >
                      {tabIcon(id, title)}
                      <span className={styles.tabLabel}>{title}</span>
                    </Tabs.Trigger>
                    <button
                      type="button"
                      className={styles.tabClose}
                      aria-label={`关闭 ${title}`}
                      title={`关闭 ${title}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        close(id);
                      }}
                    >
                      <Icon name="x" size="xs" />
                    </button>
                  </div>
                </ContextMenu.Trigger>
                <ContextMenu.Content aria-label="页签菜单">
                  {path && (
                    <ContextMenu.Item onSelect={() => copyPath(id)}>
                      <Icon name="copy" size="sm" />
                      <span>复制路径</span>
                    </ContextMenu.Item>
                  )}
                  <ContextMenu.Item onSelect={() => (isPinned ? unpin(id) : pin(id))}>
                    <Icon name="pin" size="sm" />
                    <span>{isPinned ? "取消固定" : "固定"}</span>
                  </ContextMenu.Item>
                  <ContextMenu.Separator />
                  <ContextMenu.Item onSelect={() => handleCloseOther(id)}>
                    <span>关闭其他</span>
                  </ContextMenu.Item>
                  <ContextMenu.Item onSelect={() => handleCloseRight(id)}>
                    <span>关闭右侧</span>
                  </ContextMenu.Item>
                  <ContextMenu.Item onSelect={handleCloseAll}>
                    <span>关闭全部</span>
                  </ContextMenu.Item>
                </ContextMenu.Content>
              </ContextMenu.Root>
            );
          })}
        </Tabs.List>
        <div className={styles.tabActions}>
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <Button
                size="sm"
                variant="quiet"
                className={styles.tabActionButton}
                aria-label="打开工具"
                title="打开工具"
              >
                <Icon name="plus" size="sm" />
              </Button>
            </DropdownMenu.Trigger>
            {toolMenuContent}
          </DropdownMenu.Root>
          <Tool
            name={maximized ? "minimize" : "maximize"}
            label={maximized ? "还原工作台" : "最大化工作台"}
            className={styles.tabActionButton}
            onClick={() =>
              change({
                ...layout,
                right: { ...layout.right, mode: maximized ? "split" : "maximized" },
              })
            }
          />
          <Tool
            name="panel-right"
            label="收起工作台"
            className={styles.tabActionButton}
            onClick={() =>
              change({
                ...layout,
                right: { ...layout.right, mode: "collapsed" },
              })
            }
          />
        </div>
      </div>
      {ids.length === 0 ? (
        <div className={styles.emptyWorkbench} data-workbench-empty="">
          <p className={styles.emptyHint}>暂无打开的工具页签</p>
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <Button size="sm" variant="secondary">
                <Icon name="plus" size="sm" />
                <span>打开工具</span>
              </Button>
            </DropdownMenu.Trigger>
            {toolMenuContent}
          </DropdownMenu.Root>
        </div>
      ) : (
        ids.map((id) => {
          const page = pages.find((item) => item.id === id);
          return (
            <Tabs.Content
              className={styles.content}
              data-padded={page?.padded || undefined}
              value={id}
              key={id}
            >
              {page?.content ?? (
                <p role="status" style={{ padding: "var(--koto-spacing-md)" }}>
                  {isTerminalTab(id)
                    ? "当前会话无法使用终端"
                    : "此页暂时无法打开，请检查会话和工作目录。"}
                </p>
              )}
            </Tabs.Content>
          );
        })
      )}
    </Tabs.Root>
  );
}
