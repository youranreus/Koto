import { Button, DesignProvider, Icon, type PaneState, Popover, SplitPane } from "@koto/design";
import { type ReactNode, useEffect, useEffectEvent, useRef, useState } from "react";
import type { DesktopBridge, View } from "./access.ts";
import { defaultLayout, type WorkspaceLayout } from "./layout.ts";
import styles from "./shell.module.css";
import { TerminalDock, TerminalTools } from "./terminal-dock.tsx";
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

export function Shell({
  appendReference,
  view,
  bridge,
  status,
  children,
  commands,
}: {
  appendReference: (text: string) => void;
  commands: ReturnType<typeof useWorkspaceCommands>;
  view: View;
  bridge: DesktopBridge;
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
  return (
    <DesignProvider systemPanelOpen={commands.panel}>
      <section className={styles.shell}>
        <header className={styles.header}>
          <Tool
            name="sidebar"
            label={hideSidebar ? "展开侧栏" : "收起侧栏"}
            onClick={() =>
              change({
                ...layout,
                sidebar: { ...sidebar, mode: hideSidebar ? "split" : "collapsed" },
              })
            }
          />
          <span className={styles.title}>
            {commands.page
              ? commands.page.kind === "kanban"
                ? "任务看板"
                : (view.assistantName ?? "助理")
              : (project?.name ?? "Koto")}
            {!commands.page && view.session && ` / ${view.session.title}`}
          </span>
          {commands.message && (
            <>
              <span role="alert">{commands.message}</span>
              <Tool label="关闭提示" name="x" onClick={commands.dismiss} />
            </>
          )}
          {failed && <span role="alert">布局未保存，请检查可用空间。</span>}
          {!commands.page && view.session && !show && (
            <span role="status">
              {view.connected ? "正在核对工作目录" : "设备离线，暂时无法恢复工作台"}
            </span>
          )}
          {commands.page && (
            <Button variant="quiet" size="sm" onClick={commands.coding}>
              返回编码
            </Button>
          )}
          {bridge.settings && <Tool name="settings" label="设置" onClick={commands.showSettings} />}
          <Tool
            name="rotate-cw"
            label="刷新工作台"
            disabled={!commands.refresh}
            onClick={() => commands.refresh?.()}
          />
          <Popover.Root open={commands.info} onOpenChange={commands.setInfo}>
            <Popover.Trigger asChild>
              <Button
                size="sm"
                variant="quiet"
                disabled={!commands.active}
                aria-label="项目与会话信息"
                title="项目与会话信息"
              >
                <Icon name="info" size="sm" />
              </Button>
            </Popover.Trigger>
            <Popover.Content className={styles.info} aria-label="项目与会话信息" align="end">
              <Details view={view} project />
              <Details view={view} />
            </Popover.Content>
          </Popover.Root>
          {show && view.terminals && bridge.terminal && (
            <TerminalTools
              key={view.workbench?.scope}
              view={view}
              bridge={bridge}
              commands={commands}
            />
          )}
          {show && bridge.diff && (
            <Tool
              name="diff"
              label="变更审阅"
              onClick={() => commands.openPage("diff", undefined, true)}
            />
          )}
          {show && bridge.files && (
            <Tool name="folder" label="浏览会话文件" onClick={() => commands.openPage("files")} />
          )}
          <Tool
            name="panel-right"
            disabled={!show}
            label={collapsed ? "展开工作台" : "收起工作台"}
            onClick={() =>
              change({ ...layout, right: { ...right, mode: collapsed ? "split" : "collapsed" } })
            }
          />
        </header>
        <SplitPane
          label="侧栏"
          side="left"
          value={sidebar}
          onChange={(next) => resize("sidebar", next)}
          minSize={220}
          minMain={480}
          maxSize={440}
          panel={<aside className={styles.sidebar}>{status}</aside>}
        >
          <TerminalDock view={view} bridge={bridge} commands={commands}>
            <SplitPane
              label="工作台"
              side="right"
              value={show ? right : { ...right, mode: "collapsed" }}
              onChange={(next) => resize("right", next)}
              minSize={270}
              minMain={320}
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
              <div className={styles.lane}>{children}</div>
            </SplitPane>
          </TerminalDock>
        </SplitPane>
      </section>
    </DesignProvider>
  );
}
