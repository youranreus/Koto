import {
  antigravityPlanSteps,
  applyGenerationSpeed,
  applyMessageDelta,
  type CodingSession,
  type EphemeralFrame,
  type EventFrame,
  type RuntimeRequest,
  runtimeRequestSchema,
  type SessionSnapshot,
  type SessionTurn,
  sessionPlanUpdatedPayloadSchema,
  sessionRuntimeRequestCreatedPayloadSchema,
  sessionRuntimeRequestResolvedPayloadSchema,
  sessionTelemetryUpdatedPayloadSchema,
  sessionToolCallPayloadSchema,
  sessionTurnEndedPayloadSchema,
  sessionTurnQueuedPayloadSchema,
  sessionTurnStartedPayloadSchema,
  sessionTurnUpdatedPayloadSchema,
  type TurnDraftSnapshotPayload,
  turnDraftSnapshotPayloadSchema,
  turnStreamDeltaPayloadSchema,
  turnToolCallDeltaPayloadSchema,
} from "@koto/protocol";
import { CursorTracker, sessionChannel } from "@koto/transport";
import { isAsyncQuestion } from "./runtime.ts";

function toolId(payload: EventFrame["payload"]) {
  const tool = payload.toolCall;
  if (
    tool &&
    typeof tool === "object" &&
    !Array.isArray(tool) &&
    typeof tool.toolCallId === "string"
  )
    return tool.toolCallId;
  return undefined;
}

export function orderedSessionFrames(events: EventFrame[], draft?: TurnDraftSnapshotPayload) {
  const committed = new Set<string>();
  const tools = new Set<string>();
  if (draft?.messages)
    for (const { event, payload } of events) {
      if (payload.turnId !== draft.turnId) continue;
      if (payload.itemId) committed.add(`${event}:${payload.itemId}`);
      const id = toolId(payload);
      if (id) tools.add(id);
    }
  // Project the active messages into the same presentation order as history.
  // Keep the transport log and its cursor untouched.
  const ordered: (Pick<(typeof events)[number], "seq" | "event" | "timestamp" | "payload"> & {
    draftTool?: TurnDraftSnapshotPayload["toolCalls"][number];
  })[] = [...events];
  for (const message of draft?.messages ?? []) {
    const event = message.kind === "text" ? "session.assistant_message" : "session.thinking";
    if (!draft || committed.has(`${event}:${message.itemId}`)) continue;
    ordered.push({
      timestamp: draft.updatedAt,
      event,
      seq: 0,
      payload: { turnId: draft.turnId, ...message },
    });
  }
  if (draft?.messages) {
    for (const toolCall of draft.toolCalls) {
      if (tools.has(toolCall.toolCallId)) continue;
      ordered.push({
        timestamp: draft.updatedAt,
        event: "session.tool_call",
        seq: toolCall.position ?? Number.MAX_SAFE_INTEGER,
        payload: { turnId: draft.turnId },
        draftTool: toolCall,
      });
    }
  }
  const anchor = (e: (typeof ordered)[number]) => Number(e.payload.afterSeq ?? e.seq);
  ordered.sort(
    (a, b) =>
      anchor(a) - anchor(b) ||
      Number(a.payload.firstChunk ?? 0) - Number(b.payload.firstChunk ?? 0),
  );
  return ordered;
}

export function draftOrder(events: EventFrame[], draft: TurnDraftSnapshotPayload) {
  const items = new Map<string, { id: string; text?: string }>();
  for (const frame of orderedSessionFrames(events, draft)) {
    const { turnId, itemId, text } = frame.payload;
    if (turnId !== draft.turnId) continue;
    const call = frame.draftTool?.toolCallId ?? toolId(frame.payload);
    if (call) {
      const id = `${turnId}:tool:${call}`;
      items.set(id, { id });
    } else if (
      itemId &&
      (frame.event === "session.assistant_message" || frame.event === "session.thinking")
    ) {
      const reply = frame.event === "session.assistant_message";
      const id = `${turnId}:${reply ? "reply" : "thinking"}:${itemId}`;
      items.set(id, reply && typeof text === "string" ? { id, text } : { id });
    }
  }
  return [...items.values()];
}

export class SessionFeed {
  readonly runtime = new Map<string, RuntimeRequest>();
  readonly events: EventFrame[];
  finalSpeed: TurnDraftSnapshotPayload["generationSpeed"];
  plan: SessionSnapshot["plan"];
  private updatePlan(frame: EventFrame, replay = false) {
    // Older machines supplied only the merged tool record. Recover it on replay
    // and while connected to an older daemon, without reading assistant text.
    if (
      this.session.harnessId === "antigravity" &&
      (frame.event === "session.tool_call" || frame.event === "session.tool_call.updated") &&
      (replay || frame.payload.turnId === this.session.activeTurnId)
    ) {
      const parsed = sessionToolCallPayloadSchema.safeParse(frame.payload);
      if (!parsed.success) return;
      const { sessionId, turnId, toolCall } = parsed.data;
      const steps = antigravityPlanSteps(toolCall);
      if (steps)
        this.plan = steps.length
          ? { sessionId, turnId, steps, updatedAt: frame.timestamp }
          : undefined;
    } else if (frame.event === "session.plan.updated") {
      const plan = sessionPlanUpdatedPayloadSchema.parse(frame.payload);
      this.plan = plan.steps.length ? plan : undefined;
    } else if (
      frame.event === "session.turn.started" &&
      this.plan?.steps.every((step) => step.status === "completed")
    ) {
      this.plan = undefined;
    }
  }
  readonly session: CodingSession;
  readonly queued: SessionTurn[];
  private readonly channel: string;
  private readonly cursor: CursorTracker;
  private readonly durableSteps = new Set<string>();
  // Only the active stream needs arrival order. Durable history has its own sequence.
  private readonly positions = new Map<string, { id: string; text?: string }>();
  private lastReply: { id: string; text: string } | undefined;
  get order() {
    // Only unkeyed streams need legacy arrival slots.
    if (this.draft?.messages) return [];
    return [...this.positions.values()];
  }
  private noteStep(id: string) {
    if (this.positions.has(id)) return;
    this.positions.set(id, { id });
    this.lastReply = undefined;
  }
  private appendText(turnId: string, delta: string) {
    if (!delta) return;
    if (!this.lastReply) {
      const id = `${turnId}:reply:${this.positions.size}`;
      this.lastReply = { id, text: "" };
      this.positions.set(id, this.lastReply);
    }
    this.lastReply.text += delta;
  }
  private clearDraft() {
    this.positions.clear();
    this.lastReply = undefined;
    this.draft = undefined;
    this.hasChunkGap = false;
  }
  private hasChunkGap = false;
  private finalized = false;
  private thinkingFinal = false;
  draft: TurnDraftSnapshotPayload | undefined;

  constructor(target: CodingSession, epochId: string, snapshot: SessionSnapshot) {
    this.channel = sessionChannel(target.sessionId);
    const { session, recentEvents, draftSnapshot } = snapshot;
    if (
      (snapshot.plan && snapshot.plan.sessionId !== session.sessionId) ||
      snapshot.epochId !== epochId ||
      session.sessionId !== target.sessionId ||
      session.machineId !== target.machineId ||
      session.projectId !== target.projectId ||
      session.cwd !== target.cwd ||
      snapshot.sessionSeq < target.sessionSeq ||
      session.sessionSeq !== snapshot.sessionSeq ||
      recentEvents.some(
        (event, index) =>
          event.epochId !== epochId ||
          event.channel !== this.channel ||
          (event.payload.sessionId !== undefined &&
            event.payload.sessionId !== session.sessionId) ||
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
    this.plan = snapshot.plan;
    if (!session.activeTurnId || snapshot.generationSpeed?.turnId === session.activeTurnId)
      this.finalSpeed = snapshot.generationSpeed;
    this.session = { ...session };
    this.queued = [...snapshot.queuedTurns];
    for (const raw of snapshot.pendingRuntimeRequests) {
      const request = runtimeRequestSchema.parse(raw);
      if (
        request.sessionId !== session.sessionId ||
        (request.turnId !== session.activeTurnId && !isAsyncQuestion(request)) ||
        request.status !== "pending" ||
        this.runtime.has(request.requestId)
      )
        throw Error("invalid_runtime");
      this.runtime.set(request.requestId, request);
    }
    this.draft = structuredClone(draftSnapshot);
    for (const event of recentEvents) {
      if (!snapshot.plan) this.updatePlan(event, true);
      if (session.activeTurnId && event.payload.turnId === session.activeTurnId) {
        this.applyFinal(event);
        this.notePosition(event);
      }
    }
    if (this.draft) this.noteDraft(this.draft);
  }

  private noteDraft(draft: TurnDraftSnapshotPayload) {
    if (draft.messages) return;
    if (draft.thinking) this.noteStep(`${draft.turnId}:thinking`);
    for (const call of draft.toolCalls) this.noteStep(`${draft.turnId}:tool:${call.toolCallId}`);
    this.appendText(draft.turnId, draft.text);
  }

  private notePosition(frame: EventFrame) {
    const turn = frame.payload.turnId;
    if (!turn || turn !== this.session.activeTurnId || this.finalized) return;
    switch (frame.event) {
      case "session.thinking":
        this.noteStep(`${turn}:thinking`);
        break;
      case "session.tool_call":
      case "session.tool_call.updated":
        this.noteStep(
          `${turn}:tool:${sessionToolCallPayloadSchema.parse(frame.payload).toolCall.toolCallId}`,
        );
        break;
    }
  }

  receive(frame: EventFrame | EphemeralFrame) {
    if (frame.channel !== this.channel) return false;
    if (frame.type === "ephemeral") return this.receiveChunk(frame);
    if (frame.payload.sessionId !== undefined && frame.payload.sessionId !== this.session.sessionId)
      throw new Error("session_resync_required");
    const result = this.cursor.applyEventFrame(frame);
    if (result.status === "duplicate") return false;
    if (result.status !== "accepted") throw new Error("session_resync_required");
    try {
      if (frame.event === "session.turn.queued") {
        const { turn } = sessionTurnQueuedPayloadSchema.parse(frame.payload);
        const existingIdx = this.queued.findIndex((t) => t.turnId === turn.turnId);
        if (existingIdx >= 0) this.queued[existingIdx] = turn;
        else this.queued.push(turn);
        this.session.queuedTurnCount = this.queued.length;
      } else if (frame.event === "session.turn.updated") {
        const { turn } = sessionTurnUpdatedPayloadSchema.parse(frame.payload);
        const existingIdx = this.queued.findIndex((t) => t.turnId === turn.turnId);
        if (existingIdx >= 0) this.queued[existingIdx] = turn;
      } else if (frame.event === "session.turn.started") {
        const { turnId } = sessionTurnStartedPayloadSchema.parse(frame.payload);
        const queuedIdx = this.queued.findIndex((t) => t.turnId === turnId);
        if (queuedIdx >= 0) this.queued.splice(queuedIdx, 1);
        this.session.queuedTurnCount = this.queued.length;
        this.session.activeTurnId = turnId;
        this.finalSpeed = undefined;
        this.session.status = "running";
        this.clearDraft();
        this.clearSynchronousRequests();
        this.durableSteps.clear();
        this.finalized = false;
        this.thinkingFinal = false;
      } else if (
        frame.event === "session.turn.cancelled" &&
        frame.payload.turnId !== this.session.activeTurnId
      ) {
        const { turnId } = sessionTurnEndedPayloadSchema.parse(frame.payload);
        const queuedIdx = this.queued.findIndex((t) => t.turnId === turnId);
        if (queuedIdx >= 0) {
          this.queued.splice(queuedIdx, 1);
          this.session.queuedTurnCount = this.queued.length;
        }
      } else if (
        frame.event === "session.runtime_request.created" ||
        frame.event === "session.runtime_request.resolved"
      ) {
        const created = frame.event === "session.runtime_request.created";
        const { sessionId, turnId, request } = (
          created
            ? sessionRuntimeRequestCreatedPayloadSchema
            : sessionRuntimeRequestResolvedPayloadSchema
        ).parse(frame.payload);
        if (
          sessionId !== this.session.sessionId ||
          request.sessionId !== sessionId ||
          request.turnId !== turnId ||
          created !== (request.status === "pending")
        )
          throw Error("invalid_runtime");
        if (turnId === this.session.activeTurnId || isAsyncQuestion(request)) {
          if (created) this.runtime.set(request.requestId, request);
          else this.runtime.delete(request.requestId);
          this.session.pendingRuntimeRequestCount = this.runtime.size;
          if (!isAsyncQuestion(request))
            this.session.status = [...this.runtime.values()].some((r) => !isAsyncQuestion(r))
              ? "awaiting_approval"
              : "running";
        }
      } else if (frame.event === "session.harness.resumed") {
        this.session.harnessLoaded = true;
      } else if (frame.event === "session.harness.unloaded") {
        this.session.harnessLoaded = false;
      } else if (frame.payload.turnId === this.session.activeTurnId) {
        this.applyFinal(frame);
      }
      // A late result from a previous turn remains historical only.
      if (
        frame.event !== "session.plan.updated" ||
        frame.payload.turnId === this.session.activeTurnId
      )
        this.updatePlan(frame);
      this.notePosition(frame);
    } catch (error) {
      this.cursor.setSessionCursor(this.session.sessionId, this.session.sessionSeq);
      throw error;
    }
    this.session.sessionSeq = frame.seq;
    if (frame.timestamp) this.session.lastActivityAt = frame.timestamp;
    this.events.push(frame);
    return true;
  }

  private clearSynchronousRequests() {
    for (const [key, request] of this.runtime)
      if (!isAsyncQuestion(request)) this.runtime.delete(key);
    this.session.pendingRuntimeRequestCount = this.runtime.size;
  }

  private applyFinal(frame: EventFrame) {
    switch (frame.event) {
      case "session.telemetry.updated": {
        const speed = sessionTelemetryUpdatedPayloadSchema.safeParse(frame.payload).data
          ?.generationSpeed;
        if (speed === null || (speed && speed.turnId === this.session.activeTurnId)) {
          this.finalSpeed = speed ?? undefined;
          if (this.draft) delete this.draft.generationSpeed;
        }
        break;
      }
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
        if (frame.payload.itemId) break;
        this.clearDraft();
        this.finalized = true;
        break;
      case "session.turn.completed":
      case "session.turn.cancelled":
      case "session.turn.failed":
      case "session.turn.interrupted": {
        const { status } = sessionTurnEndedPayloadSchema.parse(frame.payload);
        this.session.status = status === "failed" || status === "interrupted" ? status : "idle";
        delete this.session.activeTurnId;
        this.clearSynchronousRequests();

        this.clearDraft();
        this.finalized = true;
      }
    }
  }

  mergeDraft(next: TurnDraftSnapshotPayload) {
    const last = this.draft?.chunkIndex ?? -1;
    if (next.chunkIndex < last) return false;
    if (next.chunkIndex === last && !this.hasChunkGap && this.draft) {
      if (next.updatedAt < this.draft.updatedAt) return false;
      // At equal timestamps prefer a withdrawal over a stale buffered reading.
      if (next.updatedAt === this.draft.updatedAt && !this.draft.generationSpeed) return false;
      this.draft.generationSpeed = next.generationSpeed;
      this.draft.updatedAt = next.updatedAt;
      return true;
    }
    this.hasChunkGap = false;
    const previousText = this.draft?.text ?? "";
    this.draft = next;
    if (this.thinkingFinal) this.draft.thinking = "";
    this.draft.toolCalls = this.draft.toolCalls.filter(
      (tool) => !this.durableSteps.has(tool.toolCallId),
    );
    if (next.text.startsWith(previousText)) {
      this.noteDraft({ ...next, text: next.text.slice(previousText.length) });
    } else {
      this.positions.clear();
      this.lastReply = undefined;
      this.noteDraft(next);
    }
    return true;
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
    if (frame.event === "turn.generation_speed") {
      const next = applyGenerationSpeed(this.draft, frame.payload);
      if (!next) return false;
      this.draft = next;
      return true;
    }
    const index = frame.payload.chunkIndex;
    if (typeof index !== "number" || (frame.chunkIndex !== undefined && frame.chunkIndex !== index))
      return false;
    if (frame.event === "turn_draft_snapshot") {
      return this.mergeDraft(turnDraftSnapshotPayloadSchema.parse(frame.payload));
    }
    if (index <= (this.draft?.chunkIndex ?? -1)) return false;
    const updatedAt = frame.timestamp ?? this.session.updatedAt;
    const draft: TurnDraftSnapshotPayload = this.draft ?? {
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
      if (!this.durableSteps.has(toolCall.toolCallId)) {
        const index = draft.toolCalls.findIndex((step) => step.toolCallId === toolCall.toolCallId);
        if (index < 0) draft.toolCalls.push(toolCall);
        else draft.toolCalls[index] = toolCall;
        this.noteStep(`${activeTurnId}:tool:${toolCall.toolCallId}`);
      }
    } else if (frame.event === "turn.text_delta" || frame.event === "turn.thinking_delta") {
      const update = turnStreamDeltaPayloadSchema.parse(frame.payload);
      const { delta } = update;
      if (update.itemId) {
        if (
          index !== draft.chunkIndex + 1 ||
          !applyMessageDelta(draft, frame.event === "turn.text_delta" ? "text" : "thinking", update)
        )
          throw new Error("session_resync_required");
      } else if (frame.event === "turn.text_delta") {
        this.appendText(activeTurnId, delta);
        draft.text += delta;
      } else if (!this.thinkingFinal && delta) {
        this.noteStep(`${activeTurnId}:thinking`);
        draft.thinking += delta;
      }
    } else return false;
    // Only a complete snapshot can repair a missing delta at the same watermark.
    if (index > draft.chunkIndex + 1) this.hasChunkGap = true;
    draft.chunkIndex = index;
    draft.updatedAt = updatedAt;
    this.draft = draft;
    return true;
  }
}
