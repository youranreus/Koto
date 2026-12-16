import { Button, ContextMenu, FileIcon, Icon, type IconName, Tabs } from "@koto/design";
import { type ReactNode, useEffect, useEffectEvent, useState } from "react";
import type { DesktopBridge, View } from "./access.ts";
import { DiffPanel } from "./diff-panel.tsx";
import type { FileLocation } from "./file-access.ts";
import { FilePanel, newBrowser } from "./file-panel.tsx";
import { closedFiles, navigate, pinnedMetadata } from "./file-tabs.ts";
import { expandDirectory, type FileTab, treePaneSizes, type WorkspaceLayout } from "./layout.ts";
import styles from "./shell.module.css";
import { terminalGesture } from "./terminal-access.ts";
import {
  isTerminalTabId,
  TerminalPane,
  TerminalUnavailable,
  terminalIdFromTabId,
  terminalTabId,
  useTerminalRuntime,
} from "./terminal-dock.tsx";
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
  const terminalRuntime = useTerminalRuntime();
  const rightTerminals =
    view.terminals && !view.terminals.collapsed && view.terminals.dock === "right"
      ? view.terminals.items
      : [];
  const rightTerminalIds = rightTerminals.map((item) => terminalTabId(item.id));
  const { pinned, selected } = layout;
  const [preview, setPreview] = useState<string | null>(null);
  const openPreview = preview && !pinned.includes(preview) ? preview : null;
  const active = openPreview ?? selected ?? rightTerminalIds[0] ?? pinned[0] ?? staticPages[0]?.id;
  const [temporary, setTemporary] = useState<FileTab>();
  const fileTree = layout.fileTree ?? {
    pane: { mode: "collapsed", size: treePaneSizes.initial },
    expanded: [],
  };
  const [browser, setBrowser] = useState({ ...newBrowser, expanded: fileTree.expanded });
  const files = layout.files ?? [];
  const right =
    layout.right.mode === "collapsed" ? { ...layout.right, mode: "split" as const } : layout.right;
  const getTab = (id: string | undefined) =>
    files.find((file) => file.id === id) ?? (temporary?.id === id ? temporary : undefined);
  function save(tab: FileTab, throttle = false) {
    if (pinned.includes(tab.id)) change(pinnedMetadata(layout, tab), throttle);
    else setTemporary(tab);
  }
  function open(location: FileLocation, keep: boolean, from?: FileTab) {
    const existing = files.find((f) => f.history[f.index]?.path === location.path);
    const tab = navigate(existing ?? (keep ? undefined : from), location);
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
  const pages = [...staticPages];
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
  for (const [termIndex, item] of rightTerminals.entries()) {
    const tabId = terminalTabId(item.id);
    pages.push({
      id: tabId,
      title: terminalRuntime?.getName(item, termIndex) ?? `终端 ${termIndex + 1}`,
      content: view.connected ? (
        <TerminalPane item={item} mode="right" visible={active === tabId} />
      ) : (
        <TerminalUnavailable />
      ),
    });
  }
  if (!view.terminals || !view.connected) {
    pages.push({
      id: "terminal",
      title: "终端",
      content: <TerminalUnavailable />,
    });
  }
  if (!active) return null;
  const baseIds = [...pinned];
  for (const termId of rightTerminalIds) {
    if (!baseIds.includes(termId)) baseIds.push(termId);
  }
  const ids = baseIds.includes(active) ? baseIds : [...baseIds, active];
  const index = pinned.indexOf(active);
  const pinnedActive = index !== -1;
  const maximized = layout.right.mode === "maximized";
  function select(id: string) {
    const termId = terminalIdFromTabId(id);
    if (termId && terminalRuntime?.api) {
      void terminalRuntime.api.send({ kind: "select", id: termId });
    }
    if (!pinned.includes(id) && !rightTerminalIds.includes(id)) {
      setPreview(id);
      return;
    }
    setPreview(null);
    if (id !== selected) change({ ...layout, selected: id });
  }
  function pin(id: string) {
    if (pinned.includes(id) || isTerminalTabId(id)) return;
    setPreview(null);
    change(pinnedMetadata({ ...layout, pinned: [...pinned, id], selected: id }, getTab(id)));
  }
  function close(id: string, keepPreview = false) {
    const termId = terminalIdFromTabId(id);
    if (termId && terminalRuntime?.api && !keepPreview) {
      const targetItem = rightTerminals.find((item) => item.id === termId);
      if (targetItem && (targetItem.status === "live" || targetItem.status === "expired")) {
        void terminalRuntime.api.send({ kind: "close", id: termId });
      }
    }
    setPreview(keepPreview ? id : null);
    if (keepPreview) setTemporary(getTab(id));
    const next = pinned.filter((item) => item !== id);
    const remainingTerminals = rightTerminalIds.filter((item) => item !== id);
    const nextSelected =
      id === selected
        ? (next[Math.min(next.length - 1, pinned.indexOf(id))] ?? remainingTerminals[0] ?? null)
        : selected;
    change(
      pinnedMetadata({
        ...layout,
        pinned: next,
        selected: nextSelected,
        right:
          !next.length && !remainingTerminals.length && !keepPreview
            ? { ...layout.right, mode: "collapsed" }
            : layout.right,
      }),
    );
  }
  function move(from: number, to: number) {
    if (from < 0 || to < 0 || to >= pinned.length) return;
    const next = [...pinned];
    const [item] = next.splice(from, 1);
    if (!item) return;
    next.splice(to, 0, item);
    change({ ...layout, pinned: next });
  }
  return (
    <Tabs.Root className={styles.pages} value={active} onValueChange={select}>
      <div className={styles.tabs}>
        <Tabs.List aria-label="工作台页签" className={styles.scroller}>
          {ids.map((id) => {
            const termId = terminalIdFromTabId(id);
            const termItem = termId ? rightTerminals.find((item) => item.id === termId) : undefined;
            const canCloseTerm =
              !termItem || termItem.status === "live" || termItem.status === "expired";
            const trigger = (
              <Tabs.Trigger
                key={id}
                value={id}
                data-workbench-terminal-tab={termId}
                data-terminal-action={
                  termId && terminalRuntime?.api
                    ? terminalGesture({ ...terminalRuntime.api.target, kind: "select", id: termId })
                    : undefined
                }
                data-terminal-aux-action={
                  termId && canCloseTerm && terminalRuntime?.api
                    ? terminalGesture({ ...terminalRuntime.api.target, kind: "close", id: termId })
                    : undefined
                }
                onDoubleClick={() => pin(id)}
                onAuxClick={(e) => {
                  if (e.button === 1) close(id);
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
                {pinned.includes(id) && !isTerminalTabId(id) && <Icon name="pin" size="xs" />}
                {isTerminalTabId(id) && <Icon name="terminal" size="sm" />}
                {id.startsWith("file:") && (
                  <FileIcon path={pages.find((p) => p.id === id)?.title ?? ""} />
                )}
                {pages.find((page) => page.id === id)?.title ??
                  (isTerminalTabId(id) ? "终端" : "暂不可用")}
              </Tabs.Trigger>
            );
            if (!termId || !terminalRuntime) return trigger;
            return (
              <ContextMenu.Root key={id}>
                <ContextMenu.Trigger asChild>{trigger}</ContextMenu.Trigger>
                <ContextMenu.Content>
                  <ContextMenu.Item onSelect={() => terminalRuntime.clearTerminal(termId)}>
                    <Icon name="eraser" size="xs" /> 清屏
                  </ContextMenu.Item>
                  <ContextMenu.Item
                    data-terminal-action={
                      terminalRuntime.api
                        ? terminalGesture({
                            ...terminalRuntime.api.target,
                            kind: "dock",
                            dock: "bottom",
                          })
                        : undefined
                    }
                    onSelect={() => terminalRuntime.moveDock("bottom", termId)}
                  >
                    <Icon name="chevron-down" size="xs" /> 移到底部
                  </ContextMenu.Item>
                  <ContextMenu.Item onSelect={() => terminalRuntime.openRename(termId)}>
                    <Icon name="pencil" size="xs" /> 重命名终端
                  </ContextMenu.Item>
                  {canCloseTerm && (
                    <ContextMenu.Item
                      data-terminal-action={
                        terminalRuntime.api
                          ? terminalGesture({
                              ...terminalRuntime.api.target,
                              kind: "close",
                              id: termId,
                            })
                          : undefined
                      }
                      onSelect={() => close(id)}
                    >
                      <Icon name="x" size="xs" /> 关闭终端
                    </ContextMenu.Item>
                  )}
                </ContextMenu.Content>
              </ContextMenu.Root>
            );
          })}
        </Tabs.List>
        <Tool
          name="pin"
          label={pinnedActive ? "取消固定" : "固定页签"}
          onClick={() => (pinnedActive ? close(active, true) : pin(active))}
        />
        <Tool
          name={maximized ? "minimize" : "maximize"}
          label={maximized ? "还原工作台" : "最大化工作台"}
          onClick={() =>
            change({
              ...layout,
              right: { ...layout.right, mode: maximized ? "split" : "maximized" },
            })
          }
        />
        <Tool name="x" label="关闭页签" onClick={() => close(active)} />
      </div>
      <div className={styles.tools}>
        {pages
          .filter(
            (page) =>
              !pinned.includes(page.id) &&
              !page.id.startsWith("file:") &&
              !isTerminalTabId(page.id),
          )
          .map((page) => (
            <Button
              key={page.id}
              size="sm"
              variant="quiet"
              aria-label={
                page.id === "diff"
                  ? "打开变更审阅"
                  : page.id === "files"
                    ? "打开文件树"
                    : `打开${page.title}信息`
              }
              onClick={(event) =>
                event.metaKey && !pinned.includes(page.id) ? pin(page.id) : select(page.id)
              }
            >
              {page.title}
            </Button>
          ))}
        {pinnedActive && pinned.length > 1 && (
          <>
            <Button
              size="sm"
              variant="quiet"
              disabled={index === 0}
              aria-label="向左移动"
              onClick={() => move(index, index - 1)}
            >
              左移
            </Button>
            <Button
              size="sm"
              variant="quiet"
              disabled={index === pinned.length - 1}
              aria-label="向右移动"
              onClick={() => move(index, index + 1)}
            >
              右移
            </Button>
          </>
        )}
      </div>
      {ids.map((id) => (
        <Tabs.Content className={styles.content} value={id} key={id}>
          {pages.find((page) => page.id === id)?.content ??
            (isTerminalTabId(id) ? (
              <TerminalUnavailable />
            ) : (
              <p role="status">此页暂时无法打开，请检查会话和工作目录。</p>
            ))}
        </Tabs.Content>
      ))}
    </Tabs.Root>
  );
}
