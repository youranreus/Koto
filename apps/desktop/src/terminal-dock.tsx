import type { TerminalItem } from "@koto/client-core";
import { Button, Icon, Input, Popover, SplitPane, TextArea } from "@koto/design";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import type { DesktopBridge, View } from "./access.ts";
import { fileLocation } from "./file-access.ts";
import styles from "./terminal.module.css";
import {
  type RunAction,
  type Script,
  type TerminalIntent,
  terminalGesture,
  validAction,
} from "./terminal-access.ts";
import { emulator } from "./terminal-emulator.ts";
import type { useWorkspaceCommands } from "./workspace-commands.ts";

type Props = {
  bridge: DesktopBridge;
  view: View;
  commands: ReturnType<typeof useWorkspaceCommands>;
};
function actions({ view, bridge, commands }: Props) {
  const targetKey = view.targetKey,
    sessionId = view.sessionId,
    scope = view.workbench?.scope;
  if (!targetKey || !sessionId || !scope || !bridge.terminal || !view.terminals) return;
  const target = { targetKey, sessionId, scope };
  const call = bridge.terminal;
  function send(action: TerminalIntent) {
    return call({ ...target, ...action }).catch(() => {
      commands.report(
        action.kind === "link"
          ? "无法打开链接。"
          : action.kind === "run"
            ? "运行操作已变更或不可用，请重新选择。"
            : "终端操作失败，请检查设备连接、工作目录和终端权限。",
      );
      return undefined;
    });
  }
  function control(action: TerminalIntent, after?: (scripts: Script[] | undefined) => void) {
    return {
      "data-terminal-action": terminalGesture({ ...target, ...action }),
      onClick: () => {
        void send(action).then(after);
      },
    };
  }
  function link(id: string, href: string) {
    if (/^https?:\/\//i.test(href)) {
      void send({ kind: "link", id, url: href });
      return;
    }
    const location = fileLocation(href, view.session?.cwd ?? "");
    if (location) commands.openPage("files", location, true);
    else commands.report("无法打开这个链接。");
  }
  return { send, control, link, target, panel: view.terminals };
}
type Actions = NonNullable<ReturnType<typeof actions>>;
export function TerminalTools(props: Props) {
  const [open, setOpen] = useState(false);
  const [scripts, setScripts] = useState<Script[]>();
  const [action, edit] = useState<RunAction>({ name: "", command: "", directory: "" });
  const api = actions(props);
  if (!api) return null;
  const { send, control, panel } = api;
  const toggle = panel.collapsed ? "打开终端" : "收起终端";
  const finish = () => setOpen(false);
  return (
    <>
      <Popover.Root
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (next) {
            setScripts(undefined);
            void send({ kind: "scripts" }).then((result) => setScripts(result ?? []));
          }
        }}
      >
        <Popover.Trigger asChild>
          <Button size="sm" variant="quiet" title="运行操作" aria-label="运行操作">
            <Icon name="zap" size="sm" />
          </Button>
        </Popover.Trigger>
        <Popover.Content align="end" className={styles.run} aria-label="运行操作">
          <strong>运行操作</strong>
          {!scripts ? (
            "正在查找项目脚本…"
          ) : !scripts.length ? (
            "未找到项目脚本，可填写自定义命令"
          ) : (
            <div className={styles.list}>
              {scripts.map((item) => (
                <div className={styles.row} key={item.id}>
                  <Button
                    variant="quiet"
                    title={item.command}
                    {...control({ kind: "run", id: item.id }, finish)}
                  >
                    运行 {item.name}
                  </Button>
                  {item.custom && (
                    <Button
                      variant="quiet"
                      aria-label="移除运行操作"
                      {...control({ kind: "remove", id: item.id }, setScripts)}
                    >
                      <Icon name="x" size="sm" />
                    </Button>
                  )}
                  <code>{item.command}</code>
                  {item.directory && <small>{item.directory}</small>}
                </div>
              ))}
            </div>
          )}
          <strong>自定义命令</strong>
          <Input
            aria-label="名称"
            placeholder="名称"
            value={action.name}
            onChange={(e) => edit({ ...action, name: e.target.value })}
          />
          <TextArea
            aria-label="命令"
            placeholder="命令"
            maxLength={32768}
            value={action.command}
            onChange={(e) => edit({ ...action, command: e.target.value })}
          />
          <Input
            aria-label="相对工作目录"
            placeholder="相对工作目录（默认使用会话目录）"
            value={action.directory}
            onChange={(e) => edit({ ...action, directory: e.target.value })}
          />
          <div className={styles.row}>
            <Button
              disabled={!validAction(action)}
              {...control({ kind: "save", action }, setScripts)}
            >
              保存操作
            </Button>
            <Button
              variant="primary"
              disabled={!validAction(action)}
              {...control({ kind: "custom", action }, finish)}
            >
              运行
            </Button>
          </div>
        </Popover.Content>
      </Popover.Root>
      <Button
        size="sm"
        variant="quiet"
        title={toggle}
        aria-label={toggle}
        {...control({ kind: "toggle" })}
      >
        <Icon name="terminal" size="sm" />
      </Button>
    </>
  );
}
function screenKey(target: { sessionId: string; scope: string }, id: string) {
  return JSON.stringify([target.scope, target.sessionId, id]);
}
type Screens = Map<string, ReturnType<typeof emulator>>;
function Screen({
  screenId,
  api,
  item,
  screens,
  visible,
}: {
  screenId: string;
  api: Actions | undefined;
  item: TerminalItem;
  screens: Screens;
  visible: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const latest = useRef(api);
  useLayoutEffect(() => {
    latest.current = api;
  });
  const initial = useRef(item);
  const id = item.id;
  useLayoutEffect(() => {
    if (!ref.current) return;
    const term = emulator(
      ref.current,
      initial.current,
      (action) => void latest.current?.send(action),
      (href) => latest.current?.link(id, href),
    );
    screens.set(screenId, term);
    return () => {
      screens.delete(screenId);
      term.dispose();
    };
  }, [screens, id, screenId]);
  useLayoutEffect(() => {
    screens
      .get(screenId)
      ?.update({ id, status: item.status, cols: item.cols, rows: item.rows }, visible);
  }, [id, screenId, screens, item.status, item.cols, item.rows, visible]);
  return (
    <div
      className={styles.screen}
      hidden={!visible}
      ref={ref}
      data-terminal-input={api && terminalGesture({ ...api.target, kind: "input", id, data: "" })}
    />
  );
}
function Toolbar({ api, screens }: { api: Actions; screens: Screens }) {
  const { panel, control } = api;
  const active = panel.items.find((item) => item.id === panel.activeId);
  const bottom = panel.dock === "bottom";
  return (
    <>
      <div className={styles.bar}>
        <div className={styles.tabs}>
          {panel.items.map(({ id }, index) => (
            <Button
              size="sm"
              variant={id === active?.id ? "secondary" : "quiet"}
              key={id}
              aria-pressed={id === active?.id}
              {...control({ kind: "select", id })}
            >
              终端 {index + 1}
            </Button>
          ))}
        </div>
        <Button
          size="sm"
          variant="quiet"
          aria-label="新建终端"
          title="新建终端"
          {...control({ kind: "open" })}
        >
          <Icon name="plus" size="sm" />
        </Button>
        {active && (
          <>
            <Button
              size="sm"
              variant="quiet"
              aria-label="上一条命令"
              title="上一条命令"
              onClick={() => screens.get(screenKey(api.target, active.id))?.jump(-1)}
            >
              <Icon name="arrow-up" size="sm" />
            </Button>
            <Button
              size="sm"
              variant="quiet"
              aria-label="下一条命令"
              title="下一条命令"
              onClick={() => screens.get(screenKey(api.target, active.id))?.jump(1)}
            >
              <Icon name="arrow-down" size="sm" />
            </Button>
          </>
        )}
        <Button
          size="sm"
          variant="quiet"
          aria-label={bottom ? "移至右侧" : "移至底部"}
          title={bottom ? "移至右侧" : "移至底部"}
          {...control({ kind: "dock", dock: bottom ? "right" : "bottom" })}
        >
          <Icon name={bottom ? "panel-right" : "chevron-down"} size="sm" />
        </Button>
        {active && (
          <Button
            size="sm"
            variant="quiet"
            aria-label="关闭终端"
            title="关闭终端并结束进程"
            disabled={active.status !== "live" && active.status !== "expired"}
            {...control({ kind: "close", id: active.id })}
          >
            <Icon name="x" size="sm" />
          </Button>
        )}
      </div>
      {active && active.status !== "live" && (
        <div role="status">
          {active.status === "expired" ? (
            <>
              终端已结束。
              <Button size="sm" {...control({ kind: "restart", id: active.id })}>
                重新启动
              </Button>
            </>
          ) : active.status === "unavailable" ? (
            "无法连接原终端，请检查设备和终端权限后重新连接。"
          ) : active.status === "offline" ? (
            "等待设备重新连接…"
          ) : (
            "正在连接终端…"
          )}
        </div>
      )}
    </>
  );
}
function Drawer({
  api,
  bridge,
  view,
  shown,
}: {
  api: Actions | undefined;
  bridge: DesktopBridge;
  view: View;
  shown: boolean;
}) {
  const [screens] = useState<Screens>(() => new Map());
  const groups = [...(view.backgroundTerminals ?? [])];
  if (api) groups.push({ ...api.target, items: api.panel.items });
  useLayoutEffect(
    () =>
      bridge.onTerminal?.((frame) => {
        if (frame.targetKey === view.targetKey)
          return screens.get(screenKey(frame, frame.id))?.write(frame.data);
      }),
    [bridge, view.targetKey, screens],
  );
  return (
    <section className={styles.drawer} aria-label="会话终端">
      {api && <Toolbar api={api} screens={screens} />}
      {groups.flatMap((group) =>
        group.items.map((item) => {
          const screenId = screenKey(group, item.id);
          const current =
            group.scope === api?.target.scope && group.sessionId === api.target.sessionId
              ? api
              : undefined;
          return (
            <Screen
              key={screenId}
              screenId={screenId}
              item={item}
              screens={screens}
              api={current}
              visible={shown && item.id === current?.panel.activeId}
            />
          );
        }),
      )}
    </section>
  );
}
export function TerminalDock(props: Props & { children: ReactNode }) {
  const api = actions(props);
  const [sizes, resize] = useState({ bottom: 248, right: 425 });
  const side = api?.panel.dock ?? "bottom";
  const shown = !!api && !api.panel.collapsed && !props.commands.page;
  return (
    <SplitPane
      label="终端"
      side={side}
      value={{ mode: shown ? "split" : "collapsed", size: sizes[side] }}
      onChange={(next) => resize({ ...sizes, [side]: next.size })}
      minSize={side === "bottom" ? 144 : 320}
      minMain={side === "bottom" ? 185 : 340}
      panel={<Drawer view={props.view} api={api} bridge={props.bridge} shown={shown} />}
    >
      {props.children}
    </SplitPane>
  );
}
