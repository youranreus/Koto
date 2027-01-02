import {
  applyGenerationSpeed,
  applyMessageDelta,
  type EphemeralFrame,
  type EventFrame,
  type TurnDraftSnapshotPayload,
  turnDraftSnapshotPayloadSchema,
  turnStreamDeltaPayloadSchema,
  turnToolCallDeltaPayloadSchema,
} from "@koto/protocol";

// A small, contiguous suffix for viewers joining an already open subscription.
// A miss must go back to the Machine, never advance across a missing frame.
export class SessionWindow {
  private events: { frame: EventFrame; bytes: number }[] = [];
  private bytes = 0;
  private draft: TurnDraftSnapshotPayload | undefined;
  private draftBytes = 0;
  private incomplete = false;
  private highChunk = 0;
  private turn: string | null | undefined;

  get retainedBytes() {
    return this.bytes + (this.draft ? this.draftBytes : 0);
  }

  get needsRepair() {
    return this.incomplete && this.draftBytes <= 3 * 1024 * 1024;
  }

  repair(draft: TurnDraftSnapshotPayload) {
    if (
      !this.needsRepair ||
      draft.chunkIndex < this.highChunk ||
      (this.turn !== undefined && draft.turnId !== this.turn) ||
      (this.draft &&
        (draft.turnId !== this.draft.turnId || draft.chunkIndex < this.draft.chunkIndex))
    )
      return;
    const size = Buffer.byteLength(JSON.stringify(draft));
    if (size > 3 * 1024 * 1024) return;
    this.highChunk = draft.chunkIndex;
    this.turn = draft.turnId;
    this.draft = structuredClone(draft);
    this.draftBytes = size;
    this.incomplete = false;
  }

  append(frame: EventFrame | EphemeralFrame) {
    if (frame.type === "event") {
      const bytes = Buffer.byteLength(JSON.stringify(frame));
      this.events.push({ frame, bytes });
      this.bytes += bytes;
      while (this.events.length > 500 || this.bytes > 2 * 1024 * 1024)
        this.bytes -= this.events.shift()?.bytes ?? 0;
      if (/^session\.turn\.(started|completed|failed|cancelled|interrupted)$/.test(frame.event)) {
        this.highChunk = 0;
        this.turn =
          frame.event === "session.turn.started"
            ? typeof frame.payload.turnId === "string"
              ? frame.payload.turnId
              : undefined
            : null;
        this.draft = undefined;
        this.draftBytes = 0;
        this.incomplete = false;
      }
      return;
    }
    const { turnId, chunkIndex } = frame.payload;
    if (this.turn !== undefined && turnId !== this.turn) return;
    if (frame.event === "turn.generation_speed") {
      if (!this.incomplete)
        this.draft = applyGenerationSpeed(this.draft, frame.payload) ?? this.draft;
      return;
    }
    if (typeof chunkIndex === "number" && typeof turnId === "string") {
      if (
        chunkIndex < this.highChunk ||
        (chunkIndex === this.highChunk && frame.event !== "turn_draft_snapshot")
      )
        return;
      this.turn = turnId;
      this.highChunk = chunkIndex;
    }
    const snapshot = frame.event === "turn_draft_snapshot";
    if (snapshot) {
      this.draft = turnDraftSnapshotPayloadSchema.safeParse(frame.payload).data;
      this.incomplete = !this.draft;
      this.draftBytes = 0;
    } else {
      if (this.incomplete) return;
      const delta =
        frame.event === "turn.tool_call_delta"
          ? turnToolCallDeltaPayloadSchema.safeParse(frame.payload).data
          : turnStreamDeltaPayloadSchema.safeParse(frame.payload).data;
      if (
        !delta ||
        (this.draft && delta.turnId !== this.draft.turnId) ||
        delta.chunkIndex !== (this.draft?.chunkIndex ?? 0) + 1
      ) {
        this.incomplete = true;
        return;
      }
      const draft: TurnDraftSnapshotPayload = this.draft ?? {
        sessionId: delta.sessionId,
        turnId: delta.turnId,
        text: "",
        thinking: "",
        toolCalls: [],
        chunkIndex: 0,
        updatedAt: "",
      };
      draft.updatedAt = frame.timestamp ?? new Date().toISOString();
      draft.chunkIndex = delta.chunkIndex;
      if ("toolCall" in delta) {
        const index = draft.toolCalls.findIndex(
          (item) => item.toolCallId === delta.toolCall.toolCallId,
        );
        draft.toolCalls[index < 0 ? draft.toolCalls.length : index] = delta.toolCall;
      } else if (delta.itemId) {
        if (
          !applyMessageDelta(draft, frame.event === "turn.text_delta" ? "text" : "thinking", delta)
        ) {
          this.incomplete = true;
          return;
        }
      } else if (frame.event === "turn.text_delta") draft.text += delta.delta;
      else draft.thinking += delta.delta;
      this.draft = draft;
    }
    this.draftBytes += Buffer.byteLength(JSON.stringify(frame));
    if (this.draftBytes > 3 * 1024 * 1024) {
      this.incomplete = true;
      this.draft = undefined;
    }
  }

  replay(after: number, head: number) {
    if (this.incomplete || after > head) return;
    const events = this.events.filter(({ frame }) => frame.seq > after);
    if (
      events.length !== head - after ||
      events.some(({ frame }, index) => frame.seq !== after + index + 1)
    )
      return;
    return { events, draft: this.draft };
  }
}
