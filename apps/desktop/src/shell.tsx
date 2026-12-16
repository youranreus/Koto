import { Button, DesignProvider, Icon, type PaneState, Popover, SplitPane } from "@koto/design";
import { type ReactNode, useEffect, useEffectEvent, useRef, useState } from "react";
import type { DesktopBridge, View } from "./access.ts";
import { defaultLayout, type WorkspaceLayout } from "./layout.ts";
import styles from "./shell.module.css";
import {
  TerminalBottomDrawer,
  TerminalProvider,
  TerminalTools,
  terminalTabId,
} from "./terminal-dock.tsx";
import type { useWorkspaceCommands } from "./workspace-commands.ts";
import { Tool, WorkspaceTabs } from "./workspace-tabs.tsx";

function Details({ view, project = false }: { view: View; project?: boolean }) {
  const source = view.projects.find((item) => item.id === view.projectId);
  const machine = view.machines?.find((item) => item.machineId === view.machineId);
  return (
    <dl>
      <dt>设备</dt>
      <dd>{machine?.name ?? (view.remote ? "远程设备" : "本机")}</dd>
      {project ? (
        <>
          <dt>项目</dt>
          <dd>{source?.name}</dd>
          <dt>项目目录</dt>
          <dd>
            <bdi>{source?.path}</bdi>
          </dd>
        </>
      ) : (
        <>
          <dt>会话</dt>
          <dd>{view.session?.title}</dd>
          <dt>工作目录</dt>
          <dd>
            <bdi>{view.session?.cwd}</bdi>
          </dd>
        </>
      )}
    </dl>
  );
}

function useLayout(view: View, bridge: DesktopBridge) {
  const { scope, layout: restored } = view.workbench ?? {};
  const [edit, setEdit] = useState({ scope, layout: restored ?? defaultLayout(), failed: false });
  const pending = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const flush = useRef<(() => void) | undefined>(undefined);
  useEffect(() => {
    if (!scope) return;
    function finish() {
      flush.current?.();
    }
    window.addEventListener("pointerup", finish, true);
    window.addEventListener("pointercancel", finish, true);
    window.addEventListener("keyup", finish, true);
    window.addEventListener("pagehide", finish);
    return () => {
      finish();
      window.removeEventListener("pointerup", finish, true);
      window.removeEventListener("pointercancel", finish, true);
      window.removeEventListener("keyup", finish, true);
      window.removeEventListener("pagehide", finish);
    };
  }, [scope]);
  const same = scope === edit.scope;
  const layout = same ? edit.layout : (restored ?? defaultLayout());
  function change(next: WorkspaceLayout, resize = false) {
    clearTimeout(pending.current);
    setEdit({ scope, layout: next, failed: false });
    const targetKey = view.targetKey;
    if (!scope || !targetKey) return;
    const save = () => {
      clearTimeout(pending.current);
      flush.current = undefined;
      void bridge.local({ kind: "layout", targetKey, scope, layout: next }).catch(() => {
        setEdit((current) => (current.layout === next ? { ...current, failed: true } : current));
      });
    };
    if (resize) {
      flush.current = save;
      pending.current = setTimeout(save, 120);
    } else save();
  }
  return { layout, change, failed: same && edit.failed };
}

function assistantInitial(name: string) {
  return Array.from(name.trim())[0] ?? "助";
}

function machineStatusText(view: View) {
  const machine = view.machines?.find((item) => item.machineId === view.machineId);
  const name = machine?.local ? "本机" : (machine?.name ?? (view.remote ? "远程设备" : "本机"));
  const offline = !view.connected || (machine ? !machine.connected : false);
  return { name, offline };
}

export function Shell({
  appendReference,
  view,
  bridge,
  busy,
  onAddProject,
  status,
  children,
  commands,
}: {
  appendReference: (text: string) => void;
  commands: ReturnType<typeof useWorkspaceCommands>;
  view: View;
  bridge: DesktopBridge;
  busy: boolean;
  onAddProject: () => void;
  status: ReactNode;
  children: ReactNode;
}) {
  const { layout, change, failed } = useLayout(view, bridge);
  const { sidebar, right } = layout;
  const reveal = useEffectEvent(() => {
    const route = commands.linkedSession;
    if (!route) return;
    const match =
      route.machineId === view.machineId &&
      route.projectId === view.projectId &&
      route.sessionId === view.sessionId;
    if (match && right.mode === "maximized")
      change({ ...layout, right: { ...right, mode: "split" } });
    commands.finishLink();
  });
  const waitingForLayout = !view.workbench && view.connected && view.detail === "loading";
  useEffect(() => {
    if (commands.linkedSession && !waitingForLayout) reveal();
  }, [commands.linkedSession, waitingForLayout]);
  const project = view.projects.find((item) => item.id === view.projectId);
  const show = !commands.page && Boolean(view.workbench);
  const collapsed = !show || right.mode === "collapsed";
  const pages = [
    { id: "session", title: "会话", content: <Details view={view} /> },
    { id: "project", title: "项目", content: <Details view={view} project /> },
  ];
  function resize(field: "right" | "sidebar", value: PaneState) {
    change({ ...layout, [field]: value }, true);
  }
  const hideSidebar = sidebar.mode === "collapsed";
  const expandSidebar = () =>
    change({
      ...layout,
      sidebar: { ...sidebar, mode: "split" },
    });
  const collapseSidebar = () =>
    change({
      ...layout,
      sidebar: { ...sidebar, mode: "collapsed" },
    });
  const assistantName = view.assistantName ?? "助理";
  const pendingProposals =
    view.assistant?.dispatch.proposals.filter((p) => p.status === "pending").length ?? 0;
  const globalLocked = Boolean(view.assistant?.dispatch.globalLocked);
  const isDraft = !commands.page && !view.session && Boolean(view.composerTarget);
  const machine = machineStatusText(view);
  const machineLabel = machine.offline ? `${machine.name} · 离线` : machine.name;
  const hasNotice =
    Boolean(commands.message) || failed || (!commands.page && Boolean(view.session) && !show);

  return (
    <DesignProvider systemPanelOpen={commands.panel}>
      <section className={styles.shell}>
        <SplitPane
          label="侧栏"
          side="left"
          value={sidebar}
          onChange={(next) => resize("sidebar", next)}
          minSize={220}
          minMain={360}
          maxSize={440}
          panel={
            <aside className={styles.sidebar}>
              <div className={styles.sidebarChrome}>
                <Tool
                  name="sidebar"
                  label="收起侧栏"
                  className={styles.collapseButton}
                  onClick={collapseSidebar}
                />
                <span className={styles.spacer} />
                <button
                  type="button"
                  className={styles.chromeAction}
                  aria-label="搜索会话"
                  title="搜索会话（⌘K）"
                  disabled={busy}
                  onClick={commands.search}
                >
                  <Icon name="search" size="base" />
                </button>
                <button
                  type="button"
                  className={`${styles.chromeAction} ${styles.chromeNewAction}`}
                  data-active={commands.dialog === "newSession" || isDraft || undefined}
                  aria-label="新建会话"
                  title="新建会话（⌘N）"
                  disabled={busy}
                  onClick={commands.create}
                >
                  <Icon name="plus" size="base" />
                </button>
              </div>
              <button
                type="button"
                className={styles.hero}
                data-mind-hero=""
                data-active={commands.page?.kind === "assistant" || undefined}
                title={`切换到${assistantName}（⌘1）`}
                onClick={() => {
                  if (view.assistant) commands.assistant();
                  else commands.showSettings();
                }}
              >
                <span className={styles.heroAvatar} aria-hidden="true">
                  {assistantInitial(assistantName)}
                </span>
                <span className={styles.heroLabel}>{assistantName}</span>
                {globalLocked && <small className={styles.lockedHint}>已紧急停止</small>}
                {pendingProposals > 0 && (
                  <span className={styles.dispatchBadge} data-dispatch-badge="">
                    {pendingProposals}
                  </span>
                )}
              </button>
              <div className={styles.sidebarBody}>{status}</div>
              <footer className={styles.sidebarFooter}>
                <Tool
                  name="folder-plus"
                  label="添加项目文件夹"
                  title="添加项目文件夹"
                  className={styles.footerButton}
                  disabled={busy || Boolean(view.remote) || !view.connected}
                  onClick={onAddProject}
                />
                <span
                  className={styles.machineStatus}
                  data-offline={machine.offline || undefined}
                  title={machineLabel}
                >
                  {machineLabel}
                </span>
                <Tool
                  name="rotate-cw"
                  label="刷新工作台"
                  title="刷新（⌘R）"
                  className={styles.footerButton}
                  disabled={!commands.refresh}
                  onClick={() => commands.refresh?.()}
                />
                {bridge.settings && (
                  <Tool
                    name="settings"
                    label="设置"
                    title="设置（⌘,）"
                    className={styles.footerButton}
                    onClick={commands.showSettings}
                  />
                )}
              </footer>
            </aside>
          }
        >
          <TerminalProvider
            view={view}
            bridge={bridge}
            commands={commands}
            appendReference={(text) => {
              if (right.mode === "maximized")
                change({ ...layout, right: { ...right, mode: "split" } });
              appendReference(text);
            }}
            unmaximizeWorkbench={() => {
              if (right.mode === "maximized")
                change({ ...layout, right: { ...right, mode: "split" } });
            }}
            openRightTerminal={(id) => commands.openPage(terminalTabId(id), undefined, false)}
          >
            <SplitPane
              label="工作台"
              side="right"
              value={show ? right : { ...right, mode: "collapsed" }}
              onChange={(next) => resize("right", next)}
              minSize={340}
              minMain={360}
              panel={
                show && (
                  <WorkspaceTabs
                    key={view.workbench?.scope}
                    layout={layout}
                    commands={commands}
                    bridge={bridge}
                    view={view}
                    appendReference={(text) => {
                      if (right.mode === "maximized")
                        change({ ...layout, right: { ...right, mode: "split" } });
                      appendReference(text);
                    }}
                    change={change}
                    pages={pages}
                  />
                )
              }
            >
              <div className={styles.mainColumn}>
                <div className={styles.canvas}>
                  <header
                    className={styles.floatingHeader}
                    data-sidebar-hidden={hideSidebar || undefined}
                  >
                    <div className={styles.floatingRow}>
                      {commands.page?.kind === "assistant" ? (
                        <>
                          {hideSidebar && (
                            <div className={`${styles.pill} ${styles.compactPill}`}>
                              <Tool
                                name="sidebar"
                                label="展开侧栏"
                                className={styles.toolButton}
                                onClick={expandSidebar}
                              />
                            </div>
                          )}
                          <button
                            type="button"
                            className={`${styles.pill} ${styles.mindPill}`}
                            data-mind-pill=""
                            aria-expanded={commands.assistantDrawer}
                            title="切换任务抽屉"
                            onClick={commands.toggleAssistantDrawer}
                          >
                            <span className={styles.mindAvatar} aria-hidden="true">
                              {assistantInitial(assistantName)}
                            </span>
                            <strong className={styles.pillTitle}>{assistantName}</strong>
                            <Icon name="chevron-right" size="sm" />
                          </button>
                        </>
                      ) : commands.page?.kind === "kanban" ? (
                        <div className={`${styles.pill} ${styles.identityPill}`}>
                          {hideSidebar && (
                            <Tool
                              name="sidebar"
                              label="展开侧栏"
                              className={styles.toolButton}
                              onClick={expandSidebar}
                            />
                          )}
                          <strong className={styles.pillTitle}>任务看板</strong>
                          <Button variant="quiet" size="sm" onClick={commands.coding}>
                            返回编码
                          </Button>
                        </div>
                      ) : (
                        <>
                          <div
                            className={`${styles.pill} ${styles.identityPill}`}
                            data-identity-pill=""
                            data-has-expand={hideSidebar || undefined}
                          >
                            {hideSidebar && (
                              <Tool
                                name="sidebar"
                                label="展开侧栏"
                                className={styles.toolButton}
                                onClick={expandSidebar}
                              />
                            )}
                            <span className={styles.identityProject}>
                              {project?.name ?? "Koto"}
                            </span>
                            {view.session && (
                              <>
                                <span className={styles.identitySlash} aria-hidden="true">
                                  /
                                </span>
                                <strong className={styles.pillTitle}>{view.session.title}</strong>
                              </>
                            )}
                          </div>
                          <div className={`${styles.pill} ${styles.toolsPill}`} data-tools-pill="">
                            <Popover.Root open={commands.info} onOpenChange={commands.setInfo}>
                              <Popover.Trigger asChild>
                                <Button
                                  size="sm"
                                  variant="quiet"
                                  className={styles.toolButton}
                                  disabled={!commands.active}
                                  aria-label="项目与会话信息"
                                  title="项目与会话信息（⌘I）"
                                >
                                  <Icon name="layout-grid" size="sm" />
                                </Button>
                              </Popover.Trigger>
                              <Popover.Content
                                className={styles.info}
                                aria-label="项目与会话信息"
                                align="end"
                              >
                                <Details view={view} project />
                                <Details view={view} />
                              </Popover.Content>
                            </Popover.Root>
                            {show && bridge.files && (
                              <Tool
                                name="folder"
                                label="浏览会话文件"
                                title="工作台（⇧⌘E）"
                                className={styles.toolButton}
                                onClick={() => commands.openPage("files")}
                              />
                            )}
                            {show && view.connected && view.terminals && bridge.terminal && (
                              <TerminalTools
                                key={view.workbench?.scope}
                                view={view}
                                bridge={bridge}
                                commands={commands}
                              />
                            )}
                            {show && bridge.diff && (
                              <Button
                                size="sm"
                                variant="quiet"
                                className={
                                  view.changedFilesCount ? styles.diffButton : styles.toolButton
                                }
                                aria-label="变更审阅"
                                title="变更审阅（⇧⌘D）"
                                onClick={() => commands.openPage("diff", undefined, true)}
                              >
                                <Icon name="diff" size="sm" />
                                {view.changedFilesCount && view.changedFilesCount > 0 ? (
                                  <span className={styles.diffCount} data-diff-count="">
                                    {view.changedFilesCount}
                                  </span>
                                ) : null}
                              </Button>
                            )}
                            <Tool
                              name="panel-right"
                              disabled={!show}
                              label={collapsed ? "展开工作台" : "收起工作台"}
                              className={styles.toolButton}
                              onClick={() =>
                                change({
                                  ...layout,
                                  right: { ...right, mode: collapsed ? "split" : "collapsed" },
                                })
                              }
                            />
                          </div>
                        </>
                      )}
                    </div>
                    {hasNotice && (
                      <div className={styles.floatingNotice}>
                        {commands.message && (
                          <>
                            <span role="alert">{commands.message}</span>
                            <Tool
                              label="关闭提示"
                              name="x"
                              className={styles.toolButton}
                              onClick={commands.dismiss}
                            />
                          </>
                        )}
                        {failed && <span role="alert">布局未保存，请检查可用空间。</span>}
                        {!commands.page && view.session && !show && (
                          <span role="status">
                            {view.connected ? "正在核对工作目录" : "设备离线，暂时无法恢复工作台"}
                          </span>
                        )}
                      </div>
                    )}
                  </header>
                  <div className={styles.lane}>{children}</div>
                </div>
                <TerminalBottomDrawer hidden={Boolean(commands.page)} />
              </div>
            </SplitPane>
          </TerminalProvider>
        </SplitPane>
      </section>
    </DesignProvider>
  );
}
