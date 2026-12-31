export type SessionItem = {
  machineId: string;
  projectId: string;
  sessionId: string;
  sourceMindSessionId?: string;
  handoffFromSessionId?: string;
  title: string;
  machine: string;
  project: string;
  path: string;
  projectPath?: string;
  branch?: string;
  tool: string;
  settled: boolean;
  online: boolean;
  attention?: boolean;
  running?: boolean;
  updatedAt: string;
  worktreeId?: string;
  replacesId?: string;
  creationStartedAt?: string;
};
export type SessionAction = "rename" | "settle" | "reopen" | "delete";
export function sessionKey(item: SessionItem) {
  return JSON.stringify([item.machineId, item.projectId, item.sessionId]);
}
export function searchSessions(items: readonly SessionItem[], query: string) {
  const words = query.trim().normalize().toLowerCase().split(/\s+/u).filter(Boolean);
  const rows = items.filter((item) => {
    if (!words.length) return true;
    const fields = [
      item.title,
      item.project,
      item.path,
      item.projectPath,
      item.machine,
      item.machineId,
      item.branch,
      item.tool,
    ].map((field) => field?.normalize().toLowerCase());
    return words.every((word) => fields.some((field) => field?.includes(word)));
  });
  rows.sort(
    (a, b) =>
      Date.parse(b.updatedAt) - Date.parse(a.updatedAt) ||
      a.sessionId.localeCompare(b.sessionId) ||
      sessionKey(a).localeCompare(sessionKey(b)),
  );
  const titles = { attention: "需要关注", active: "进行中", settled: "已完成" };
  const buckets = Object.groupBy(rows, (row) =>
    row.attention ? "attention" : row.settled ? "settled" : "active",
  );
  return (["attention", "active", "settled"] as const).flatMap((id) => {
    const members = buckets[id];
    return members ? [{ id, title: titles[id], rows: members }] : [];
  });
}
