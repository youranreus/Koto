import { useEffect, useEffectEvent, useState } from "react";
import type { DesktopBridge, Intent, View } from "./access.ts";
import type { DesktopCommand, SystemEvent } from "./system-types.ts";

type Run = (intent: Intent) => Promise<View | undefined>;
type Route = Extract<SystemEvent, { machineId: string }>;

async function follow(view: View, route: Route, run: Run) {
  const machineId = route.machineId;
  if (view.machineId !== machineId && !view.machines?.some((item) => item.machineId === machineId))
    return "设备尚未同步，请刷新后重试。";
  if (route.kind === "machine") {
    if (
      view.machineId !== machineId &&
      (await run({ kind: "switch", machineId }))?.machineId !== machineId
    )
      return "无法打开设备，请稍后重试。";
    return;
  }
  const { projectId } = route;
  if (view.machineId === machineId && view.projectId === projectId) {
    if (route.kind !== "session" || view.sessionId === route.sessionId) return;
  }
  const target = await run({
    kind: "openProject",
    machineId,
    projectId,
    ...(route.kind === "session" ? { sessionId: route.sessionId } : {}),
  });
  if (target?.error) return target.error;
  if (target?.machineId !== machineId || target.projectId !== projectId)
    return "无法打开项目，请稍后重试。";
  if (route.kind === "session" && target.sessionId !== route.sessionId)
    return "会话尚未同步，请刷新后重试。";
}

export function useWorkspaceCommands(bridge: DesktopBridge, view: View, busy: boolean, run: Run) {
  const [linkedSession, setLinkedSession] = useState<Extract<Route, { kind: "session" }>>();
  const [panel, setPanel] = useState(false);
  const [composing, setComposing] = useState(false);
  const [message, setMessage] = useState<string>();
  const [infoTarget, setInfoTarget] = useState<string>();
  const active = !!(view.machineId && view.projectId && view.session && view.sessionId);
  const identity = JSON.stringify([
    view.targetKey,
    view.projectId,
    view.sessionId,
    view.session?.cwd,
  ]);
  const info = active && identity === infoTarget;
  const [dialog, setDialog] = useState<"newSession" | "search">();
  const [managing, setManaging] =
    useState<import("./session-navigation.tsx").SessionDialogTarget>();
  const modal = panel || composing || !!dialog || !!managing;
  function show(kind: "newSession" | "search") {
    if (modal || busy) return;
    setInfo(false);
    setDialog(kind);
    void run({ kind: "loadSessions" });
  }
  async function openSession({
    machineId,
    projectId,
    sessionId,
  }: {
    machineId: string;
    projectId: string;
    sessionId: string;
  }) {
    const target = await run({ kind: "openProject", machineId, projectId, sessionId });
    if (
      target &&
      !target.error &&
      target.sessionId === sessionId &&
      target.machineId === machineId &&
      target.projectId === projectId
    )
      setLinkedSession({ kind: "session", machineId, projectId, sessionId });
    return target;
  }

  const ready = !!view.targetKey;
  const refresh = view.connected && !busy;
  function setInfo(open: boolean) {
    setInfoTarget(open ? identity : undefined);
  }
  const receive = useEffectEvent((event: SystemEvent) => {
    switch (event.kind) {
      case "panel":
        setPanel(event.open);
        return;
      case "message":
        setMessage(event.message);
        return;
      case "command":
        if (modal) return;
        if (event.command === "newSession" || event.command === "search") show(event.command);
        if (event.command === "info" && active) setInfo(!info);
        if (event.command === "refresh" && refresh) void run({ kind: "refreshWorkspace" });
        return;
      case "kanban":
        setMessage("任务看板暂不可用，请稍后重试。");
        return;
      default:
        if (modal || busy) {
          setMessage("请完成当前操作后再打开链接。");
          return;
        }
        setInfo(false);
        void follow(view, event, run).then(
          (error) => {
            setMessage(error);
            if (!error && event.kind === "session") setLinkedSession({ ...event });
          },
          () => setMessage("无法打开链接，请稍后重试。"),
        );
    }
  });
  useEffect(() => {
    const start = () => setComposing(true);
    const end = () => setComposing(false);
    document.addEventListener("compositionstart", start, true);
    document.addEventListener("compositionend", end, true);
    document.addEventListener("blur", end, true);
    const stop = bridge.onSystem?.((event) => receive(event));
    return () => {
      stop?.();
      document.removeEventListener("compositionstart", start, true);
      document.removeEventListener("compositionend", end, true);
      document.removeEventListener("blur", end, true);
    };
  }, [bridge]);
  useEffect(() => {
    if (!ready) return;
    const enabled: DesktopCommand[] = [];
    if (active) enabled.push("info");
    if (refresh) enabled.push("refresh");
    if (!busy) enabled.push("newSession", "search");
    void bridge
      .system?.({
        kind: "menu",
        enabled,
        activeSession: active,
        modal,
        ...(view.assistantName ? { assistantName: view.assistantName } : {}),
      })
      .catch(() => setMessage("无法更新菜单，请重新打开窗口。"));
  }, [bridge, active, refresh, ready, modal, view.assistantName, busy]);
  return {
    panel,
    linkedSession,
    dialog,
    managing,
    setManaging,
    openSession,
    dismissDialog: () => setDialog(undefined),
    search: () => show("search"),
    create: () => show("newSession"),
    finishLink: () => setLinkedSession(undefined),
    info,
    setInfo,
    active,
    message,
    dismiss: () => setMessage(undefined),
    refresh: refresh && !modal ? () => void run({ kind: "refreshWorkspace" }) : undefined,
  };
}
