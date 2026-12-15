import {
  type CodingSession,
  type EphemeralFrame,
  type EventFrame,
  type SessionSnapshot,
  sessionToolCallPayloadSchema,
  sessionTurnEndedPayloadSchema,
  sessionTurnStartedPayloadSchema,
  type TurnDraftSnapshotPayload,
  turnDraftSnapshotPayloadSchema,
  turnStreamDeltaPayloadSchema,
  turnToolCallDeltaPayloadSchema,
} from "@koto/protocol";
import { CursorTracker, sessionChannel } from "@koto/transport";

export class SessionFeed {
  readonly events: EventFrame[];
  readonly session: CodingSession;
  private readonly channel: string;
  private readonly cursor: CursorTracker;
  private readonly durableSteps = new Set<string>();
  private finalized = false;
  private thinkingFinal = false;
  draft: TurnDraftSnapshotPayload | undefined;

  constructor(target: CodingSession, epochId: string, snapshot: SessionSnapshot) {
    this.channel = sessionChannel(target.sessionId);
    const { session, recentEvents, draftSnapshot } = snapshot;
    if (
      snapshot.epochId !== epochId ||
      session.sessionId !== target.sessionId ||
      session.machineId !== target.machineId ||
      session.projectId !== target.projectId ||
      session.cwd !== target.cwd ||
      snapshot.sessionSeq < target.sessionSeq ||
      recentEvents.some(
        (event, index) =>
          event.epochId !== epochId ||
          event.channel !== this.channel ||
          event.seq > snapshot.sessionSeq ||
          (index > 0 && event.seq - 1 !== recentEvents[index - 1]?.seq),
      ) ||
      (draftSnapshot &&
        (draftSnapshot.sessionId !== session.sessionId ||
          draftSnapshot.turnId !== session.activeTurnId))
    )
      throw new Error("invalid_snapshot");
    this.cursor = new CursorTracker({
      globalScope: "machine",
      epochId,
      sessionSeqs: { [session.sessionId]: snapshot.sessionSeq },
    });
    this.events = [...recentEvents];
    this.session = { ...session };
    this.draft = draftSnapshot;
    for (const event of recentEvents) {
      if (event.payload.turnId === session.activeTurnId) this.applyFinal(event);
    }
  }

  receive(frame: EventFrame | EphemeralFrame) {
    if (frame.channel !== this.channel) return false;
    if (frame.type === "ephemeral") return this.receiveChunk(frame);
    const result = this.cursor.applyEventFrame(frame);
    if (result.status === "duplicate") return false;
    if (
      result.status !== "accepted" ||
      (frame.payload.sessionId !== undefined && frame.payload.sessionId !== this.session.sessionId)
    )
      throw new Error("session_resync_required");
    if (frame.event === "session.turn.started") {
      this.session.activeTurnId = sessionTurnStartedPayloadSchema.parse(frame.payload).turnId;
      this.session.status = "running";
      this.draft = undefined;
      this.durableSteps.clear();
      this.finalized = false;
      this.thinkingFinal = false;
    } else if (frame.payload.turnId === this.session.activeTurnId) {
      this.applyFinal(frame);
    }
    this.session.sessionSeq = frame.seq;
    this.events.push(frame);
    return true;
  }

  private applyFinal(frame: EventFrame) {
    switch (frame.event) {
      case "session.thinking":
        this.thinkingFinal = true;
        if (this.draft) this.draft.thinking = "";
        break;
      case "session.tool_call":
      case "session.tool_call.updated": {
        const { toolCall } = sessionToolCallPayloadSchema.parse(frame.payload);
        this.durableSteps.add(toolCall.toolCallId);
        if (this.draft)
          this.draft.toolCalls = this.draft.toolCalls.filter(
            (step) => step.toolCallId !== toolCall.toolCallId,
          );
        break;
      }
      case "session.assistant_message":
        this.draft = undefined;
        this.finalized = true;
        break;
      case "session.turn.completed":
      case "session.turn.cancelled":
      case "session.turn.failed":
      case "session.turn.interrupted": {
        const { status } = sessionTurnEndedPayloadSchema.parse(frame.payload);
        this.session.status = status === "failed" || status === "interrupted" ? status : "idle";
        delete this.session.activeTurnId;
        this.draft = undefined;
        this.finalized = true;
      }
    }
  }

  private receiveChunk(frame: EphemeralFrame) {
    const { activeTurnId, sessionId } = this.session;
    if (
      !activeTurnId ||
      this.finalized ||
      frame.payload.sessionId !== sessionId ||
      frame.payload.turnId !== activeTurnId
    )
      return false;
    const index = frame.payload.chunkIndex;
    if (
      typeof index !== "number" ||
      index <= (this.draft?.chunkIndex ?? -1) ||
      (frame.chunkIndex !== undefined && frame.chunkIndex !== index)
    )
      return false;
    if (frame.event === "turn_draft_snapshot") {
      this.draft = turnDraftSnapshotPayloadSchema.parse(frame.payload);
      if (this.thinkingFinal) this.draft.thinking = "";
      this.draft.toolCalls = this.draft.toolCalls.filter(
        (tool) => !this.durableSteps.has(tool.toolCallId),
      );
      return true;
    }
    const updatedAt = frame.timestamp ?? this.session.updatedAt;
    const draft = this.draft ?? {
      sessionId,
      turnId: activeTurnId,
      chunkIndex: 0,
      text: "",
      thinking: "",
      toolCalls: [],
      updatedAt,
    };
    if (frame.event === "turn.tool_call_delta") {
      const { toolCall } = turnToolCallDeltaPayloadSchema.parse(frame.payload);
      if (!this.durableSteps.has(toolCall.toolCallId))
        draft.toolCalls = [
          ...draft.toolCalls.filter((step) => step.toolCallId !== toolCall.toolCallId),
          toolCall,
        ];
    } else if (frame.event === "turn.text_delta" || frame.event === "turn.thinking_delta") {
      const { delta } = turnStreamDeltaPayloadSchema.parse(frame.payload);
      if (frame.event === "turn.text_delta") draft.text += delta;
      else if (!this.thinkingFinal) draft.thinking += delta;
    } else return false;
    draft.chunkIndex = index;
    draft.updatedAt = updatedAt;
    this.draft = draft;
    return true;
  }
}
