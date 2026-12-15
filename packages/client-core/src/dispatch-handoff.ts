import { randomUUID } from "node:crypto";
import {
  type CodingSession,
  hubSessionHandoffPreviewResultSchema,
  hubSessionsListResultSchema,
  hubSessionTranscriptResultSchema,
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
  const read = async (limit: number, offset: number) => {
    const reply = hubSessionTranscriptResultSchema.parse(
      await hub.request("hub.session.transcript", { machineId, sessionId, limit, offset }),
    );
    if (reply.machineId !== machineId || reply.sessionId !== sessionId)
      throw Error("来源会话已变化，请重新打开。");
    return reply;
  };
  const first = await read(1, 0);
  const page = first.totalCount > 1 ? await read(50, Math.max(0, first.totalCount - 50)) : first;
  const excerpts = page.entries
    .filter(
      (e) =>
        e.text && (e.event === "session.user_message" || e.event === "session.assistant_message"),
    )
    .slice(-6)
    .map((e) => e.text?.slice(0, 1000));
  return { ...source, excerpts, previewId: randomUUID() as string };
}
