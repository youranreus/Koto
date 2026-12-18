import { useEffect, useEffectEvent, useState } from "react";
import { flushSync } from "react-dom";
import type { DesktopBridge, Intent, View } from "./access.ts";
import type { FileLocation } from "./file-access.ts";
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

export function useWorkspaceCommands(
  bridge: DesktopBridge,
  view: View,
  busy: boolean,
  run: Run,
  integrated = false,
) {
  const [pageRequest, requestPage] = useState<{
    id: string;
    scope: string;
    location?: FileLocation;
    pin?: boolean;
  }>();
  function openPage(id: string, location?: FileLocation, pin = false) {
    if (!view.workbench || page || modal) return;
    requestPage({ id, scope: view.workbench.scope, ...(location ? { location } : {}), pin });
  }
  const [linkedSession, setLinkedSession] = useState<Extract<Route, { kind: "session" }>>();
  const [panel, setPanel] = useState(false);
  const [composing, setComposing] = useState(false);
  const [message, setMessage] = useState<string>();
  const [infoTarget, setInfoTarget] = useState<string>();
  const [surface, setSurface] = useState<{ kind: "assistant" | "kanban"; uri?: string }>();
  const [assistantDrawer, setAssistantDrawer] = useState(false);
  const page = view.assistant ? surface : undefined;
  const paired = !!view.assistant;
  function coding() {
    setSurface(undefined);
  }
  function assistant() {
    setSurface({ kind: "assistant" });
    setInfo(false);
  }
  function board(uri?: string) {
    setSurface({ kind: "kanban", ...(uri ? { uri } : {}) });
    setInfo(false);
  }
  function toggleAssistantDrawer() {
    setAssistantDrawer((open) => !open);
  }
  const active = !page && !!(view.machineId && view.projectId && view.session && view.sessionId);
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
  const [preferences, setPreferences] = useState<"settings" | "setup">();
  const settings = preferences ?? (view.needsSetup ? "setup" : undefined);
  function showSettings() {
    if (!bridge.settings || busy || modal) return;
    setInfo(false);
    setPreferences("settings");
  }
  const [nativeModal, setNativeModal] = useState(false);
  useEffect(() => {
    const read = () => setNativeModal(document.body.style.pointerEvents === "none");
    const observer = new MutationObserver(read);
    observer.observe(document.body, { attributes: true, attributeFilter: ["style"] });
    return () => observer.disconnect();
  }, []);
  const modal = !!settings || nativeModal || panel || composing || !!dialog || !!managing;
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
    ) {
      coding();
      setLinkedSession({ kind: "session", machineId, projectId, sessionId });
    }
    return target;
  }

  const terminalReady = !!view.terminals && view.connected;
  const filesReady = !!view.workbench;
  const ready = !!view.targetKey;
  const refresh = (page ? view.hubStatus === "connected" : view.connected) && !busy;
  function reload() {
    if (page?.kind === "assistant") void run({ kind: "assistant", action: { kind: "refresh" } });
    else if (page?.kind === "kanban") void run({ kind: "task", action: { kind: "refresh" } });
    else void run({ kind: "refreshWorkspace" });
  }
  function setInfo(open: boolean) {
    setInfoTarget(open ? identity : undefined);
  }
  function openSource(event: Route) {
    if (modal || busy) {
      setMessage("请完成当前操作后再打开链接。");
      return;
    }
    setInfo(false);
    void follow(view, event, run).then(
      (error) => {
        setMessage(error);
        if (!error) coding();
        if (!error && event.kind === "session") setLinkedSession({ ...event });
      },
      () => setMessage("无法打开链接，请稍后重试。"),
    );
  }
  const receive = useEffectEvent((event: SystemEvent) => {
    switch (event.kind) {
      case "panel":
        // Native panel notifications can be followed immediately by a key.
        // Install or remove the window capture guard before returning to IPC.
        flushSync(() => setPanel(event.open));
        return;
      case "message":
        setMessage(event.message);
        return;
      case "command":
        if (modal) return;
        if (integrated && event.command !== "settings" && event.command !== "refresh") return;
        if (event.command === "settings") showSettings();
        if (event.command === "newSession" || event.command === "search") show(event.command);
        if (event.command === "info" && active) setInfo(!info);
        if (
          event.command === "terminal" &&
          !page &&
          view.connected &&
          view.terminals &&
          view.workbench &&
          view.targetKey &&
          view.sessionId
        )
          void bridge
            .terminal?.({
              targetKey: view.targetKey,
              sessionId: view.sessionId,
              scope: view.workbench.scope,
              kind: "toggle",
            })
            .catch(() => setMessage("无法打开终端，请检查设备连接和终端权限。"));
        if (event.command === "diff" && bridge.diff) openPage("diff", undefined, true);
        if (event.command === "files" && bridge.files) openPage("files");
        if (event.command === "refresh" && refresh) reload();
        if (event.command === "assistant" && paired) assistant();
        if (event.command === "kanban" && paired) page?.kind === "kanban" ? assistant() : board();
        return;
      case "kanban":
        if (!paired || modal || busy) {
          setMessage("任务看板暂不可用，请稍后重试。");
          return;
        }
        board(`koto://kanban/${encodeURIComponent(event.taskId)}`);
        return;
      default:
        openSource(event);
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
    if (active && terminalReady && bridge.terminal) enabled.push("terminal");
    if (active && filesReady && bridge.diff) enabled.push("diff");
    if (active && filesReady && bridge.files) enabled.push("files");
    if (refresh) enabled.push("refresh");
    if (!busy && bridge.settings) enabled.push("settings");
    if (!busy) enabled.push("newSession", "search");
    if (paired && !busy) enabled.push("assistant", "kanban");
    void bridge
      .system?.({
        kind: "menu",
        enabled: integrated
          ? enabled.filter((id) =>
              ["settings", "refresh", "newSession", "search", "info"].includes(id),
            )
          : enabled,
        activeSession: active,
        modal,
        ...(view.assistantName ? { assistantName: view.assistantName } : {}),
      })
      .catch(() => setMessage("无法更新菜单，请重新打开窗口。"));
  }, [
    bridge,
    active,
    terminalReady,
    filesReady,
    refresh,
    ready,
    modal,
    view.assistantName,
    busy,
    paired,
    integrated,
  ]);
  return {
    settings,
    showSettings,
    setPreferences,
    composing,
    openPage,
    pageRequest,
    finishPage: () => requestPage(undefined),
    panel,
    page,
    follow: openSource,
    coding,
    assistant,
    assistantDrawer,
    setAssistantDrawer,
    toggleAssistantDrawer,
    board,
    report: setMessage,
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
    refresh: refresh && !modal ? reload : undefined,
  };
}
