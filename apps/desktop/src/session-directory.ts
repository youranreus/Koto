import type { LocalSnapshot } from "@koto/client-core";
import type { Device } from "./access.ts";
import { type SessionItem, sessionKey } from "./session-search.ts";

const toolNames = {
  codex: "Codex",
  claude: "Claude",
  antigravity: "Antigravity",
  cursor: "Grok Build",
  acp: "ACP",
};
export type SessionLocation = {
  machineId: string;
  machine: string;
  online: boolean;
  needsConnection?: boolean;
  unavailable?: string;
  projects: { id: string; name: string; path: string }[];
};

export function sessionDirectory(
  devices: readonly Device[],
  read: (id: string) => Pick<LocalSnapshot, "projects" | "sessions">,
  creationOrigin?: (
    machineId: string,
    sessionId: string,
  ) => { actionId: string; createdAt: string } | undefined,
) {
  const locations: SessionLocation[] = [];
  const items: SessionItem[] = [];
  const sides: {
    machineId: string;
    sessionId: string;
    title: string;
    draftId: string;
    parentSessionId: string;
    status: string;
    pending: number;
    limited: boolean;
    updatedAt: string;
  }[] = [];
  for (const { machineId, local, name, connected, presence } of devices) {
    const online = local || !presence ? connected : presence === "online";
    const unavailable =
      presence === "disconnected"
        ? "Hub 未连接"
        : presence === "unknown"
          ? "状态未知"
          : presence === "degraded" || presence === "draining"
            ? "暂不可用"
            : "离线";
    const machine = local ? "本机" : name;
    const { projects, sessions } = read(machineId);
    const roots = new Map(
      projects.filter((p) => p.machineId === machineId).map((p) => [p.projectId, p]),
    );
    locations.push({
      machineId,
      machine,
      online,
      ...(online && !connected ? { needsConnection: true } : {}),
      ...(!online ? { unavailable } : {}),
      projects: [...roots.values()].map(({ projectId: id, name, rootPath: path }) => ({
        id,
        name,
        path,
      })),
    });
    for (const row of sessions) {
      const project = roots.get(row.projectId);
      if (!project || row.machineId !== machineId || row.status === "archived") continue;
      if (row.sideChat) {
        sides.push({
          machineId,
          sessionId: row.sessionId,
          title: row.title,
          draftId: row.sideChat.draftId,
          parentSessionId: row.sideChat.parentSessionId,
          status: row.status,
          pending: row.pendingRuntimeRequestCount,
          limited: row.sideChat.context === "limited",
          updatedAt: row.lastActivityAt,
        });
        continue;
      }
      const origin = creationOrigin?.(machineId, row.sessionId);
      items.push({
        machineId,
        machine,
        online: connected,
        projectId: project.projectId,
        project: project.name,
        projectPath: project.rootPath,
        path: row.cwd,
        sessionId: row.sessionId,
        ...(row.sourceMindSessionId ? { sourceMindSessionId: row.sourceMindSessionId } : {}),
        ...(row.handoffFromSessionId ? { handoffFromSessionId: row.handoffFromSessionId } : {}),
        title: row.title,
        ...(row.worktreeId ? { worktreeId: row.worktreeId } : {}),
        ...(row.branch ? { branch: row.branch } : {}),
        tool: toolNames[row.harnessId],
        running: row.status === "running",
        settled: row.status === "settled",
        attention:
          row.pendingRuntimeRequestCount > 0 ||
          ["awaiting_approval", "failed", "interrupted"].includes(row.status),
        updatedAt: row.lastActivityAt,
        ...(origin
          ? {
              replacesId: `creation:${machineId}:${origin.actionId}`,
              creationStartedAt: origin.createdAt,
            }
          : {}),
      });
    }
  }
  items.sort(
    (a, b) =>
      (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0) ||
      a.sessionId.localeCompare(b.sessionId) ||
      sessionKey(a).localeCompare(sessionKey(b)),
  );
  sides.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  return { locations, items, ...(sides.length ? { sides } : {}) };
}
