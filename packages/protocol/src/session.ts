import { z } from "zod";
import {
  interactionModeSchema,
  machineSubscribeModeSchema,
  resyncReasonSchema,
  runtimeModeSchema,
} from "./enums.ts";
import { eventFrameSchema } from "./frames.ts";
import { jsonValueSchema } from "./json.ts";

const nonEmptyString = z.string().min(1);
const isoTimestamp = z.iso.datetime();
const nonNegativeInt = z.number().int().nonnegative();

export const HARNESS_IDS = ["antigravity", "codex", "claude", "acp"] as const;
export const harnessIdSchema = z.enum(HARNESS_IDS);
export type HarnessId = z.infer<typeof harnessIdSchema>;

export const SESSION_ORIGINS = ["user", "mind", "handoff"] as const;
export const sessionOriginSchema = z.enum(SESSION_ORIGINS);
export type SessionOrigin = z.infer<typeof sessionOriginSchema>;

export const CODING_SESSION_STATUSES = [
  "idle",
  "running",
  "awaiting_approval",
  "interrupted",
  "failed",
  "archived",
] as const;
export const codingSessionStatusSchema = z.enum(CODING_SESSION_STATUSES);
export type CodingSessionStatus = z.infer<typeof codingSessionStatusSchema>;

export const TURN_STATUSES = [
  "queued",
  "running",
  "completed",
  "cancelled",
  "interrupted",
  "failed",
] as const;
export const turnStatusSchema = z.enum(TURN_STATUSES);
export type TurnStatus = z.infer<typeof turnStatusSchema>;

export const TOOL_CALL_STATUSES = [
  "pending",
  "in_progress",
  "completed",
  "failed",
  "cancelled",
] as const;
export const toolCallStatusSchema = z.enum(TOOL_CALL_STATUSES);
export type ToolCallStatus = z.infer<typeof toolCallStatusSchema>;

export const SESSION_EVENT_TYPES = [
  "session.turn.queued",
  "session.turn.started",
  "session.user_message",
  "session.assistant_message",
  "session.thinking",
  "session.tool_call",
  "session.tool_call.updated",
  "session.turn.completed",
  "session.turn.cancelled",
  "session.turn.interrupted",
  "session.turn.failed",
  "session.harness.unloaded",
  "session.harness.resumed",
] as const;
export const sessionEventTypeSchema = z.enum(SESSION_EVENT_TYPES);
export type SessionEventType = z.infer<typeof sessionEventTypeSchema>;

export const SESSION_EPHEMERAL_EVENT_TYPES = [
  "turn_draft_snapshot",
  "turn.text_delta",
  "turn.thinking_delta",
  "turn.tool_call_delta",
] as const;
export const sessionEphemeralEventTypeSchema = z.enum(SESSION_EPHEMERAL_EVENT_TYPES);
export type SessionEphemeralEventType = z.infer<typeof sessionEphemeralEventTypeSchema>;

export const harnessCapabilitiesSchema = z.object({
  resumeSession: z.boolean(),
  loadSession: z.boolean(),
  listSessions: z.boolean(),
  cancelTurn: z.boolean(),
  steerTurn: z.boolean(),
  requestPermission: z.boolean(),
  thinkingStream: z.boolean(),
  planStream: z.boolean(),
  diffStream: z.boolean(),
  imageInput: z.boolean(),
  embeddedContext: z.boolean(),
  rewindCheckpoint: z.boolean(),
});
export type HarnessCapabilities = z.infer<typeof harnessCapabilitiesSchema>;

export const codingSessionSchema = z.object({
  sessionId: nonEmptyString,
  projectId: nonEmptyString,
  machineId: nonEmptyString,
  harnessId: harnessIdSchema,
  harnessSessionId: nonEmptyString.optional(),
  title: nonEmptyString,
  cwd: nonEmptyString,
  status: codingSessionStatusSchema,
  runtimeMode: runtimeModeSchema,
  interactionMode: interactionModeSchema,
  origin: sessionOriginSchema,
  handoffFromSessionId: nonEmptyString.optional(),
  capabilities: harnessCapabilitiesSchema,
  sessionSeq: nonNegativeInt,
  activeTurnId: nonEmptyString.optional(),
  queuedTurnCount: nonNegativeInt,
  harnessLoaded: z.boolean(),
  createdAt: isoTimestamp,
  updatedAt: isoTimestamp,
  lastActivityAt: isoTimestamp,
});
export type CodingSession = z.infer<typeof codingSessionSchema>;

export const sessionTurnSchema = z.object({
  turnId: nonEmptyString,
  sessionId: nonEmptyString,
  status: turnStatusSchema,
  prompt: nonEmptyString,
  runtimeMode: runtimeModeSchema,
  interactionMode: interactionModeSchema,
  clientActionId: nonEmptyString.optional(),
  stopReason: nonEmptyString.optional(),
  errorMessage: nonEmptyString.optional(),
  createdAt: isoTimestamp,
  startedAt: isoTimestamp.optional(),
  completedAt: isoTimestamp.optional(),
});
export type SessionTurn = z.infer<typeof sessionTurnSchema>;

export const toolCallSummarySchema = z.object({
  toolCallId: nonEmptyString,
  title: nonEmptyString,
  kind: nonEmptyString.optional(),
  status: toolCallStatusSchema,
  rawInput: jsonValueSchema.optional(),
  rawOutput: jsonValueSchema.optional(),
});
export type ToolCallSummary = z.infer<typeof toolCallSummarySchema>;

export const turnDraftSnapshotPayloadSchema = z.object({
  sessionId: nonEmptyString,
  turnId: nonEmptyString,
  text: z.string(),
  thinking: z.string(),
  toolCalls: z.array(toolCallSummarySchema),
  chunkIndex: nonNegativeInt,
  updatedAt: isoTimestamp,
});
export type TurnDraftSnapshotPayload = z.infer<typeof turnDraftSnapshotPayloadSchema>;

export const turnStreamDeltaPayloadSchema = z.object({
  sessionId: nonEmptyString,
  turnId: nonEmptyString,
  delta: z.string(),
  chunkIndex: nonNegativeInt,
});
export type TurnStreamDeltaPayload = z.infer<typeof turnStreamDeltaPayloadSchema>;

export const turnToolCallDeltaPayloadSchema = z.object({
  sessionId: nonEmptyString,
  turnId: nonEmptyString,
  toolCall: toolCallSummarySchema,
  chunkIndex: nonNegativeInt,
});
export type TurnToolCallDeltaPayload = z.infer<typeof turnToolCallDeltaPayloadSchema>;

export const sessionCreatedPayloadSchema = z.object({
  session: codingSessionSchema,
});
export type SessionCreatedPayload = z.infer<typeof sessionCreatedPayloadSchema>;

export const sessionUpdatedPayloadSchema = z.object({
  session: codingSessionSchema,
});
export type SessionUpdatedPayload = z.infer<typeof sessionUpdatedPayloadSchema>;

export const sessionTurnQueuedPayloadSchema = z.object({
  sessionId: nonEmptyString,
  turn: sessionTurnSchema,
});
export type SessionTurnQueuedPayload = z.infer<typeof sessionTurnQueuedPayloadSchema>;

export const sessionTurnStartedPayloadSchema = z.object({
  sessionId: nonEmptyString,
  turnId: nonEmptyString,
  startedAt: isoTimestamp,
});
export type SessionTurnStartedPayload = z.infer<typeof sessionTurnStartedPayloadSchema>;

export const sessionUserMessagePayloadSchema = z.object({
  sessionId: nonEmptyString,
  turnId: nonEmptyString,
  text: nonEmptyString,
  clientActionId: nonEmptyString.optional(),
});
export type SessionUserMessagePayload = z.infer<typeof sessionUserMessagePayloadSchema>;

export const sessionAssistantMessagePayloadSchema = z.object({
  sessionId: nonEmptyString,
  turnId: nonEmptyString,
  text: z.string(),
});
export type SessionAssistantMessagePayload = z.infer<typeof sessionAssistantMessagePayloadSchema>;

export const sessionThinkingPayloadSchema = z.object({
  sessionId: nonEmptyString,
  turnId: nonEmptyString,
  text: z.string(),
});
export type SessionThinkingPayload = z.infer<typeof sessionThinkingPayloadSchema>;

export const sessionToolCallPayloadSchema = z.object({
  sessionId: nonEmptyString,
  turnId: nonEmptyString,
  toolCall: toolCallSummarySchema,
});
export type SessionToolCallPayload = z.infer<typeof sessionToolCallPayloadSchema>;

export const sessionTurnEndedPayloadSchema = z.object({
  sessionId: nonEmptyString,
  turnId: nonEmptyString,
  status: turnStatusSchema,
  stopReason: nonEmptyString.optional(),
  errorMessage: nonEmptyString.optional(),
  completedAt: isoTimestamp,
});
export type SessionTurnEndedPayload = z.infer<typeof sessionTurnEndedPayloadSchema>;

export const sessionHarnessLifecyclePayloadSchema = z.object({
  sessionId: nonEmptyString,
  harnessId: harnessIdSchema,
  harnessSessionId: nonEmptyString.optional(),
  reason: nonEmptyString.optional(),
});
export type SessionHarnessLifecyclePayload = z.infer<typeof sessionHarnessLifecyclePayloadSchema>;

export const sessionSnapshotSchema = z.object({
  epochId: nonEmptyString,
  sessionSeq: nonNegativeInt,
  session: codingSessionSchema,
  activeTurn: sessionTurnSchema.optional(),
  queuedTurns: z.array(sessionTurnSchema),
  recentEvents: z.array(eventFrameSchema),
  draftSnapshot: turnDraftSnapshotPayloadSchema.optional(),
  generatedAt: isoTimestamp,
});
export type SessionSnapshot = z.infer<typeof sessionSnapshotSchema>;

export const sessionResyncRequiredPayloadSchema = z.object({
  reason: resyncReasonSchema,
  expectedEpochId: nonEmptyString,
  requestedEpochId: nonEmptyString.optional(),
  sessionId: nonEmptyString,
  latestSessionSeq: nonNegativeInt,
  snapshot: sessionSnapshotSchema,
});
export type SessionResyncRequiredPayload = z.infer<typeof sessionResyncRequiredPayloadSchema>;

export const sessionSubscribeAckResultSchema = z.object({
  status: z.literal("subscribed"),
  mode: machineSubscribeModeSchema,
  epochId: nonEmptyString,
  sessionId: nonEmptyString,
  sessionSeq: nonNegativeInt,
  replayCount: nonNegativeInt.optional(),
  hasActiveTurn: z.boolean(),
});
export type SessionSubscribeAckResult = z.infer<typeof sessionSubscribeAckResultSchema>;

// Coding Session RPC Params & Results (write RPCs carry clientActionId on ReqFrame)

export const sessionCreateParamsSchema = z.object({
  projectId: nonEmptyString,
  harnessId: harnessIdSchema.optional(),
  title: nonEmptyString.optional(),
  runtimeMode: runtimeModeSchema.optional(),
  interactionMode: interactionModeSchema.optional(),
  origin: sessionOriginSchema.optional(),
  handoffFromSessionId: nonEmptyString.optional(),
  prompt: nonEmptyString.optional(),
});
export type SessionCreateParams = z.infer<typeof sessionCreateParamsSchema>;

export const sessionCreateResultSchema = z.object({
  session: codingSessionSchema,
  turn: sessionTurnSchema.optional(),
  epochId: nonEmptyString,
  machineSeq: nonNegativeInt,
  sessionSeq: nonNegativeInt,
});
export type SessionCreateResult = z.infer<typeof sessionCreateResultSchema>;

export const sessionListParamsSchema = z.object({
  projectId: nonEmptyString.optional(),
});
export type SessionListParams = z.infer<typeof sessionListParamsSchema>;

export const sessionListResultSchema = z.object({
  sessions: z.array(codingSessionSchema),
  epochId: nonEmptyString,
  machineSeq: nonNegativeInt,
});
export type SessionListResult = z.infer<typeof sessionListResultSchema>;

export const sessionGetParamsSchema = z.object({
  sessionId: nonEmptyString,
});
export type SessionGetParams = z.infer<typeof sessionGetParamsSchema>;

export const sessionGetResultSchema = z.object({
  session: codingSessionSchema,
  activeTurn: sessionTurnSchema.optional(),
  queuedTurns: z.array(sessionTurnSchema),
  epochId: nonEmptyString,
  sessionSeq: nonNegativeInt,
});
export type SessionGetResult = z.infer<typeof sessionGetResultSchema>;

export const sessionPromptParamsSchema = z.object({
  sessionId: nonEmptyString,
  prompt: nonEmptyString,
  runtimeMode: runtimeModeSchema.optional(),
  interactionMode: interactionModeSchema.optional(),
});
export type SessionPromptParams = z.infer<typeof sessionPromptParamsSchema>;

export const sessionPromptResultSchema = z.object({
  sessionId: nonEmptyString,
  turn: sessionTurnSchema,
  queued: z.boolean(),
  epochId: nonEmptyString,
  sessionSeq: nonNegativeInt,
});
export type SessionPromptResult = z.infer<typeof sessionPromptResultSchema>;

export const sessionCancelParamsSchema = z.object({
  sessionId: nonEmptyString,
  turnId: nonEmptyString.optional(),
});
export type SessionCancelParams = z.infer<typeof sessionCancelParamsSchema>;

export const sessionCancelResultSchema = z.object({
  sessionId: nonEmptyString,
  turnId: nonEmptyString.optional(),
  cancelled: z.boolean(),
  epochId: nonEmptyString,
  sessionSeq: nonNegativeInt,
});
export type SessionCancelResult = z.infer<typeof sessionCancelResultSchema>;

export const sessionSnapshotParamsSchema = z.object({
  sessionId: nonEmptyString,
});
export type SessionSnapshotParams = z.infer<typeof sessionSnapshotParamsSchema>;
