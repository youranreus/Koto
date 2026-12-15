import { expect, it } from "vitest";
import { type SessionItem, searchSessions } from "./session-search.ts";

const item: SessionItem = {
  machineId: "device-a",
  machine: "远程环境",
  projectId: "project-1",
  project: "代码仓库",
  title: "评审提案",
  sessionId: "sid",
  path: "/tmp/tree",
  projectPath: "/mnt/git",
  branch: "feat/focus",
  tool: "Codex",
  settled: false,
  online: false,
  updatedAt: "2026-02-01T12:00:00Z",
};

it("filters the offline index by session, project, both paths, device, branch and tool", () => {
  for (const query of [
    "提案",
    "仓库",
    "Tree",
    "/mnt",
    "环境",
    "Device-A",
    "FOCUS",
    " codex ",
    "仓库 codex",
  ]) {
    expect(searchSessions([item], query).flatMap((group) => group.rows)).toEqual([item]);
  }
  expect(searchSessions([item], "不存在")).toEqual([]);
});
it("keeps attention first and completed last, ordering by activity even when device-local ids coincide", () => {
  const newer = { ...item, machineId: "device-b", updatedAt: "2026-02-01T14:00:00Z" };
  const request = { ...item, sessionId: "request", attention: true };
  const completed = { ...newer, settled: true, sessionId: "done" };
  expect(searchSessions([item, completed, newer, request], "")).toEqual([
    { id: "attention", title: "需要关注", rows: [request] },
    { id: "active", title: "进行中", rows: [newer, item] },
    { id: "settled", title: "已完成", rows: [completed] },
  ]);
});
