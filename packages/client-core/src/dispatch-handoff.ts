import { randomUUID } from "node:crypto";
import {
  type CodingSession,
  hubSessionHandoffPreviewResultSchema,
  hubSessionsListResultSchema,
  projectBranchesListResultSchema,
  worktreeListResultSchema,
} from "@koto/protocol";
import type { HubServices } from "./hub-services.ts";

function destination({ machineId, sessionId, projectId, title }: CodingSession) {
  return { machineId, sessionId, projectId, title };
}
export async function links(hub: HubServices) {
  const result = [];
  let offset = 0;
  while (true) {
    const page = hubSessionsListResultSchema.parse(
      await hub.request("hub.sessions.list", { offset, limit: 200 }),
    );
    if (page.epochId !== hub.epochId) throw Error("会话列表发生变化，请刷新。");
    for (const session of page.sessions) {
      const p = session.handoffSource;
      if (!p) continue;
      result.push({
        child: destination(session),
        parent: {
          machineId: p.machineId ?? session.machineId,
          sessionId: p.sessionId,
          projectId: p.projectId,
          title: p.title,
        },
      });
    }
    offset += page.sessions.length;
    if (!page.sessions.length || offset >= page.totalCount) return result;
  }
}
export async function summary(hub: HubServices, machineId: string, sessionId: string) {
  const data = hubSessionHandoffPreviewResultSchema.parse(
    await hub.request("hub.session.handoff.preview", {
      sourceMachineId: machineId,
      sourceSessionId: sessionId,
    }),
  );
  const source = data.sourceSession;
  if (
    source.machineId !== machineId ||
    source.sessionId !== sessionId ||
    data.sourceMachine.machineId !== machineId
  )
    throw Error("来源会话已变化，请重新打开。");
  const { branch, changedFilesCount, unpushedCommitCount } = data.workspace;
  return {
    ...destination(source),
    branch,
    changedFilesCount,
    unpushedCommitCount,
    sessionSeq: source.sessionSeq,
    hasUncommittedChanges: data.hasUncommittedChanges,
    hasUnpushedCommits: data.hasUnpushedCommits,
    verified: data.workspaceVerified && data.sourceMachineOnline,
    targets: data.recommendedTargetProjects.map((p) => ({
      machineId: p.machineId,
      projectId: p.projectId,
      name: p.name,
      path: p.rootPath,
    })),
  };
}
export async function preview(hub: HubServices, machineId: string, sessionId: string) {
  const source = await summary(hub, machineId, sessionId);
  return { ...source, previewId: randomUUID() as string };
}

export async function workspaceOptions(
  hub: HubServices,
  machineId: string,
  projectId: string,
  path: string,
) {
  const request = (method: string) =>
    hub.request("hub.machine.proxy", { machineId, method, params: { projectId } });
  const [branches, list] = await Promise.all([
    request("project.branches.list").then((v) => projectBranchesListResultSchema.parse(v)),
    request("worktree.list").then((v) => worktreeListResultSchema.parse(v)),
  ]);
  if (
    branches.projectId !== projectId ||
    list.worktrees.some((w) => w.machineId !== machineId || w.projectId !== projectId)
  )
    throw Error("目标项目已变化。");
  return {
    machineId,
    projectId,
    path,
    git: branches.isGitRepository,
    branches: branches.branches.filter((b) => !b.isRemote).map((b) => b.name),
    worktrees: list.worktrees
      .filter((w) => w.status === "active")
      .map(({ branch, path, worktreeId: id }) => ({ branch, path, id })),
  };
}
