import {
  type CodingSession,
  type Project,
  sessionCreationGetResultSchema,
  sessionListResultSchema,
  sessionSnapshotSchema,
  sessionUserMessagePayloadSchema,
} from "@koto/protocol";
import { KotoTransportError } from "@koto/transport";
import { type LocalCreate, type PendingCreate, wirePrompt } from "./record.ts";
import { SessionFeed } from "./session.ts";
import type { LocalConnection } from "./types.ts";

export function matchesCreation(session: CodingSession, project: Project, input: LocalCreate) {
  return (
    session.machineId === project.machineId &&
    session.projectId === project.projectId &&
    session.sideChat?.parentSessionId === input.sideChat?.parentSessionId &&
    session.sideChat?.draftId === input.sideChat?.draftId &&
    (!input.harnessId || session.harnessId === input.harnessId) &&
    (!input.worktreeId || session.worktreeId === input.worktreeId) &&
    (!!input.sideChat ||
      (input.createWorktree || input.worktreeId
        ? !!session.worktreeId
        : session.cwd === project.rootPath))
  );
}

type ReceiptResult =
  | { status: "created"; session: CodingSession; accepted: boolean }
  | { status: "confirmed"; feed: SessionFeed }
  | { status: "pending" }
  | { status: "missing" }
  | { status: "incomplete" };

// Only a complete, trusted scan can report that no matching message was found.
export async function findReceipt(
  connection: LocalConnection,
  project: Project,
  pending: PendingCreate,
  current: () => boolean,
): Promise<ReceiptResult> {
  if (!pending.sessionId) {
    // Only older machines without the lookup need the legacy history scan.
    try {
      const result = sessionCreationGetResultSchema.parse(
        await connection.request("session.creation.get", {
          clientActionId: pending.clientActionId,
        }),
      );
      if (!current() || result.deleted) return { status: "incomplete" };
      if (result.pending) return { status: "pending" };
      const { session, firstTurnAccepted } = result;
      if (!session)
        return result.created === false && firstTurnAccepted === undefined
          ? { status: "missing" }
          : { status: "incomplete" };
      if (
        result.created === false ||
        firstTurnAccepted === undefined ||
        !matchesCreation(session, project, pending.input)
      )
        return { status: "incomplete" };
      return { status: "created", session, accepted: firstTurnAccepted };
    } catch (error) {
      if (!(error instanceof KotoTransportError && error.code === "invalid_request" && current()))
        return { status: "incomplete" };
    }
  }
  const listed = sessionListResultSchema.parse(
    await connection.request("session.list", { projectId: project.projectId }),
  );
  if (listed.epochId !== connection.epochId) return { status: "incomplete" };
  let match: SessionFeed | undefined;
  let truncated = false;
  for (const candidate of listed.sessions) {
    if (!current()) return { status: "incomplete" };
    if (candidate.machineId !== connection.machineId || candidate.projectId !== project.projectId)
      return { status: "incomplete" };
    if (
      (pending.sessionId && candidate.sessionId !== pending.sessionId) ||
      !matchesCreation(candidate, project, pending.input)
    )
      continue;
    const snapshot = sessionSnapshotSchema.parse(
      await connection.request("session.snapshot", { sessionId: candidate.sessionId }),
    );
    if (!current() || !matchesCreation(snapshot.session, project, pending.input))
      return { status: "incomplete" };
    const feed = new SessionFeed(candidate, connection.epochId, snapshot);
    truncated ||= feed.events.length < snapshot.sessionSeq;
    for (const event of feed.events) {
      if (event.event !== "session.user_message") continue;
      const message = sessionUserMessagePayloadSchema.parse(event.payload);
      if (
        event.clientActionId !== pending.clientActionId &&
        message.clientActionId !== pending.clientActionId
      )
        continue;
      const expected = pending.input.attachmentIds ?? [];
      const attachments = message.attachments ?? [];
      if (
        match ||
        event.clientActionId !== pending.clientActionId ||
        message.clientActionId !== pending.clientActionId ||
        message.sessionId !== candidate.sessionId ||
        message.text !== wirePrompt(pending) ||
        attachments.length !== expected.length ||
        attachments.some((item, i) => item.attachmentId !== expected[i])
      )
        return { status: "incomplete" };
      match = feed;
    }
  }
  if (match) return { status: "confirmed", feed: match };
  return truncated ? { status: "incomplete" } : { status: "missing" };
}
