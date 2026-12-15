import {
  type CodingSession,
  type Project,
  sessionListResultSchema,
  sessionSnapshotSchema,
  sessionUserMessagePayloadSchema,
} from "@koto/protocol";
import type { LocalCreate, PendingCreate } from "./record.ts";
import { SessionFeed } from "./session.ts";
import type { LocalConnection } from "./types.ts";

export function matchesCreation(session: CodingSession, project: Project, input: LocalCreate) {
  return (
    session.machineId === project.machineId &&
    session.projectId === project.projectId &&
    (!input.harnessId || session.harnessId === input.harnessId) &&
    (!input.worktreeId || session.worktreeId === input.worktreeId) &&
    (input.createWorktree || input.worktreeId
      ? !!session.worktreeId
      : session.cwd === project.rootPath)
  );
}

// One matching user message is proof. A missing or ambiguous history is not a rejection.
export async function findReceipt(
  connection: LocalConnection,
  project: Project,
  pending: PendingCreate,
  current: () => boolean,
) {
  const listed = sessionListResultSchema.parse(
    await connection.request("session.list", { projectId: project.projectId }),
  );
  if (listed.epochId !== connection.epochId) return;
  let match: SessionFeed | undefined;
  for (const candidate of listed.sessions) {
    if (!current()) return;
    if (candidate.machineId !== connection.machineId || candidate.projectId !== project.projectId)
      return;
    if (
      (pending.sessionId && candidate.sessionId !== pending.sessionId) ||
      !matchesCreation(candidate, project, pending.input)
    )
      continue;
    const snapshot = sessionSnapshotSchema.parse(
      await connection.request("session.snapshot", { sessionId: candidate.sessionId }),
    );
    if (!current() || !matchesCreation(snapshot.session, project, pending.input)) return;
    const feed = new SessionFeed(candidate, connection.epochId, snapshot);
    for (const event of feed.events) {
      if (
        event.event !== "session.user_message" ||
        (event.clientActionId !== pending.clientActionId &&
          event.payload.clientActionId !== pending.clientActionId)
      )
        continue;
      const message = sessionUserMessagePayloadSchema.parse(event.payload);
      const expected = pending.input.attachmentIds ?? [];
      const attachments = message.attachments ?? [];
      if (
        match ||
        event.clientActionId !== pending.clientActionId ||
        message.clientActionId !== pending.clientActionId ||
        message.sessionId !== candidate.sessionId ||
        message.text !== pending.input.prompt ||
        message.steered ||
        attachments.length !== expected.length ||
        attachments.some((item, i) => item.attachmentId !== expected[i])
      )
        return;
      match = feed;
    }
  }
  return match;
}
