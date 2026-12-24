import type { HarnessId } from "@koto/protocol";
import type { Intent, View } from "../access.ts";
import type { DesktopCommand, SystemEvent, SystemIntent } from "../system-types.ts";

export const HARNESS_TERMINAL_ACTIONS: Record<
  HarnessId,
  readonly {
    readonly intent: Extract<SystemIntent, { kind: "terminal" }>;
    readonly label: string;
    readonly shortLabel: string;
  }[]
> = {
  codex: [
    {
      intent: { kind: "terminal", harness: "codex", action: "install" },
      label: "安装",
      shortLabel: "安装",
    },
    {
      intent: { kind: "terminal", harness: "codex", action: "login" },
      label: "登录",
      shortLabel: "登录",
    },
  ],
  claude: [
    {
      intent: { kind: "terminal", harness: "claude", action: "install" },
      label: "安装",
      shortLabel: "安装",
    },
    {
      intent: { kind: "terminal", harness: "claude", action: "login" },
      label: "登录",
      shortLabel: "登录",
    },
  ],
  antigravity: [
    {
      intent: { kind: "terminal", harness: "antigravity", action: "check" },
      label: "检查版本",
      shortLabel: "检查版本",
    },
    {
      intent: { kind: "terminal", harness: "antigravity", action: "login" },
      label: "登录",
      shortLabel: "登录",
    },
  ],
  cursor: [],
  acp: [
    {
      intent: { kind: "terminal", harness: "acp", action: "start" },
      label: "启动",
      shortLabel: "启动",
    },
  ],
};

export interface MenuStateInput {
  readonly connected: boolean;
  readonly hasTargetKey: boolean;
  readonly hasWorkbenchTarget: boolean;
  readonly hasTerminals: boolean;
  readonly hasSettings: boolean;
  readonly hasAssistant?: boolean | undefined;
  readonly busy: boolean;
  readonly modalOpen: boolean;
  readonly nativePanelOpen: boolean;
  readonly assistantName?: string | undefined;
}

export type DesktopRouteEvent = Extract<SystemEvent, { machineId: string }>;

export function computeMenuState(input: MenuStateInput): Extract<SystemIntent, { kind: "menu" }> {
  const modal = input.modalOpen || input.nativePanelOpen;
  const enabled: DesktopCommand[] = [];
  if (!input.busy && !modal) {
    if (input.hasSettings) {
      enabled.push("settings");
    }
    if (input.hasAssistant) {
      enabled.push("assistant", "kanban");
      if (!input.connected) {
        enabled.push("refresh");
        if (input.hasTargetKey) {
          enabled.push("search");
        }
      }
    }
    if (input.connected) {
      enabled.push("refresh");
      if (input.hasTargetKey) {
        enabled.push("newSession", "search");
      }
      if (input.hasWorkbenchTarget) {
        enabled.push("info", "files", "diff");
        if (input.hasTerminals) {
          enabled.push("terminal");
        }
      }
    }
  }
  return {
    kind: "menu",
    activeSession: input.hasWorkbenchTarget,
    modal,
    enabled,
    ...(input.assistantName?.trim() ? { assistantName: input.assistantName.trim() } : {}),
  };
}

export type RouteFollowResult = { ok: true } | { ok: false; message: string };

export async function followDesktopRoute(
  view: View,
  route: DesktopRouteEvent,
  options: {
    readonly blocked: boolean;
    readonly run: (intent: Intent) => Promise<View | undefined>;
  },
): Promise<RouteFollowResult> {
  if (options.blocked) {
    return { ok: false, message: "请完成当前操作后再打开链接。" };
  }
  const { machineId } = route;
  if (
    view.machineId !== machineId &&
    !view.machines?.some((item) => item.machineId === machineId)
  ) {
    return { ok: false, message: "设备尚未同步，请刷新后重试。" };
  }
  if (route.kind === "machine") {
    if (view.machineId === machineId) {
      return { ok: true };
    }
    const next = await options.run({ kind: "switch", machineId });
    if (next?.machineId !== machineId) {
      return { ok: false, message: "无法打开设备，请稍后重试。" };
    }
    return { ok: true };
  }
  const { projectId } = route;
  if (view.machineId === machineId && view.projectId === projectId) {
    if (route.kind !== "session" || view.sessionId === route.sessionId) {
      return { ok: true };
    }
  }
  const target = await options.run({
    kind: "openProject",
    machineId,
    projectId,
    ...(route.kind === "session" ? { sessionId: route.sessionId } : {}),
  });
  if (target?.error) {
    return { ok: false, message: target.error };
  }
  if (target?.machineId !== machineId || target.projectId !== projectId) {
    return { ok: false, message: "无法打开项目，请稍后重试。" };
  }
  if (route.kind === "session" && target.sessionId !== route.sessionId) {
    return { ok: false, message: "会话尚未同步，请刷新后重试。" };
  }
  return { ok: true };
}
