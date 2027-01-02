import { z } from "zod";
import { attachmentMetadataSchema } from "./attachment.ts";
import {
  interactionModeSchema,
  machineSubscribeModeSchema,
  mindDispatchMetadataSchema,
  resyncReasonSchema,
  rpcActorKindSchema,
  runtimeModeSchema,
} from "./enums.ts";
import { eventFrameSchema } from "./frames.ts";
import {
  HARNESS_IDS,
  type HarnessCapabilities,
  type HarnessId,
  harnessCapabilitiesSchema,
  harnessIdSchema,
  harnessThinkingOptionSchema,
} from "./harness.ts";
import { jsonObjectSchema, jsonValueSchema } from "./json.ts";
import { sessionCreateWorktreeSpecSchema } from "./worktree.ts";

export {
  HARNESS_IDS,
  type HarnessCapabilities,
  type HarnessId,
  harnessCapabilitiesSchema,
  harnessIdSchema,
};

const nonEmptyString = z.string().min(1);
const isoTimestamp = z.iso.datetime();
const nonNegativeInt = z.number().int().nonnegative();
const positiveInt = z.number().int().positive();

export const SESSION_ORIGINS = ["user", "mind", "handoff"] as const;
export const sessionOriginSchema = z.enum(SESSION_ORIGINS);
export type SessionOrigin = z.infer<typeof sessionOriginSchema>;

export const CODING_SESSION_STATUSES = [
  "idle",
  "running",
  "awaiting_approval",
  "interrupted",
  "failed",
  "settled",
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

export const RUNTIME_REQUEST_KINDS = ["permission", "elicitation"] as const;
export const runtimeRequestKindSchema = z.enum(RUNTIME_REQUEST_KINDS);
export type RuntimeRequestKind = z.infer<typeof runtimeRequestKindSchema>;

export const RUNTIME_REQUEST_STATUSES = ["pending", "resolved", "cancelled"] as const;
export const runtimeRequestStatusSchema = z.enum(RUNTIME_REQUEST_STATUSES);
export type RuntimeRequestStatus = z.infer<typeof runtimeRequestStatusSchema>;

export const RUNTIME_REQUEST_DECISIONS = [
  "accept",
  "acceptForSession",
  "acceptAlways",
  "decline",
] as const;
export const runtimeRequestDecisionSchema = z.enum(RUNTIME_REQUEST_DECISIONS);
export type RuntimeRequestDecision = z.infer<typeof runtimeRequestDecisionSchema>;

export const PROMPT_DELIVERY_MODES = ["auto", "steer", "queue"] as const;
export const promptDeliveryModeSchema = z.enum(PROMPT_DELIVERY_MODES);
export type PromptDeliveryMode = z.infer<typeof promptDeliveryModeSchema>;

export const SESSION_EVENT_TYPES = [
  "session.turn.queued",
  "session.turn.updated",
  "session.turn.started",
  "session.user_message",
  "session.assistant_message",
  "session.thinking",
  "session.tool_call",
  "session.tool_call.updated",
  "session.plan.updated",
  "session.context_compaction",
  "session.telemetry.updated",
  "session.diff.updated",
  "session.runtime_request.created",
  "session.runtime_request.resolved",
  "session.strategy.updated",
  "session.handoff.received",
  "session.turn.completed",
  "session.turn.cancelled",
  "session.turn.interrupted",
  "session.turn.failed",
  "session.harness.unloaded",
  "session.harness.resumed",
] as const;
export const sessionEventTypeSchema = z.enum(SESSION_EVENT_TYPES);
export type SessionEventType = z.infer<typeof sessionEventTypeSchema>;

export const PLAN_STEP_STATUSES = ["pending", "in_progress", "completed"] as const;
export const planStepStatusSchema = z.enum(PLAN_STEP_STATUSES);
export type PlanStepStatus = z.infer<typeof planStepStatusSchema>;

export const CONTEXT_COMPACTION_STATUSES = [
  "running",
  "completed",
  "failed",
  "interrupted",
] as const;
export const contextCompactionStatusSchema = z.enum(CONTEXT_COMPACTION_STATUSES);
export type ContextCompactionStatus = z.infer<typeof contextCompactionStatusSchema>;

export const CONTEXT_COMPACTION_TRIGGERS = ["auto", "manual"] as const;
export const contextCompactionTriggerSchema = z.enum(CONTEXT_COMPACTION_TRIGGERS);
export type ContextCompactionTrigger = z.infer<typeof contextCompactionTriggerSchema>;

export const DIFF_FILE_STATUSES = ["added", "modified", "deleted", "renamed"] as const;
export const diffFileStatusSchema = z.enum(DIFF_FILE_STATUSES);
export type DiffFileStatus = z.infer<typeof diffFileStatusSchema>;

export const HANDOFF_TRANSCRIPT_ROLES = ["user", "assistant", "tool"] as const;
export const handoffTranscriptRoleSchema = z.enum(HANDOFF_TRANSCRIPT_ROLES);
export type HandoffTranscriptRole = z.infer<typeof handoffTranscriptRoleSchema>;

export const SESSION_EPHEMERAL_EVENT_TYPES = [
  "turn_draft_snapshot",
  "turn.text_delta",
  "turn.thinking_delta",
  "turn.tool_call_delta",
  "turn.generation_speed",
] as const;
export const sessionEphemeralEventTypeSchema = z.enum(SESSION_EPHEMERAL_EVENT_TYPES);
export type SessionEphemeralEventType = z.infer<typeof sessionEphemeralEventTypeSchema>;

export const handoffSourceSummarySchema = z.object({
  sessionId: nonEmptyString,
  machineId: nonEmptyString.optional(),
  machineName: nonEmptyString.optional(),
  harnessId: harnessIdSchema,
  title: nonEmptyString,
  projectId: nonEmptyString,
  branch: nonEmptyString.optional(),
  worktreeId: nonEmptyString.optional(),
});
export type HandoffSourceSummary = z.infer<typeof handoffSourceSummarySchema>;

export const sideChatOrigin = z.object({
  parentSessionId: nonEmptyString,
  draftId: nonEmptyString,
});
export function sideChatActionId({ parentSessionId, draftId }: z.infer<typeof sideChatOrigin>) {
  return `side:${JSON.stringify([parentSessionId, draftId])}`;
}
export const sideChatContext = z.enum(["native", "limited"]);
export const sideChatSchema = sideChatOrigin.extend({
  forkSeq: nonNegativeInt,
  context: sideChatContext,
});
export const codingSessionSchema = z.object({
  sideChat: sideChatSchema.optional(),
  sessionId: nonEmptyString,
  projectId: nonEmptyString,
  machineId: nonEmptyString,
  harnessId: harnessIdSchema,
  harnessSessionId: nonEmptyString.optional(),
  title: nonEmptyString,
  cwd: nonEmptyString,
  worktreeId: nonEmptyString.optional(),
  worktreePath: nonEmptyString.optional(),
  branch: nonEmptyString.optional(),
  status: codingSessionStatusSchema,
  runtimeMode: runtimeModeSchema,
  interactionMode: interactionModeSchema,
  model: nonEmptyString.optional(),
  contextWindow: nonEmptyString.max(64).optional(),
  fastMode: z.boolean().optional(),
  thinkingLevel: nonEmptyString.optional(),
  availableThinkingLevels: z.array(harnessThinkingOptionSchema).optional(),
  origin: sessionOriginSchema,
  sourceMindSessionId: nonEmptyString.optional(),
  sourceDispatchProposalId: nonEmptyString.optional(),
  handoffFromSessionId: nonEmptyString.optional(),
  handoffSource: handoffSourceSummarySchema.optional(),
  capabilities: harnessCapabilitiesSchema,
  sessionSeq: nonNegativeInt,
  activeTurnId: nonEmptyString.optional(),
  queuedTurnCount: nonNegativeInt,
  pendingRuntimeRequestCount: nonNegativeInt,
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
  prompt: z.string(),
  attachments: z.array(attachmentMetadataSchema).optional(),
  runtimeMode: runtimeModeSchema,
  interactionMode: interactionModeSchema,
  model: nonEmptyString.optional(),
  contextWindow: nonEmptyString.max(64).optional(),
  fastMode: z.boolean().optional(),
  thinkingLevel: nonEmptyString.optional(),
  clientActionId: nonEmptyString.optional(),
  stopReason: nonEmptyString.optional(),
  errorMessage: nonEmptyString.optional(),
  createdAt: isoTimestamp,
  startedAt: isoTimestamp.optional(),
  completedAt: isoTimestamp.optional(),
});
export type SessionTurn = z.infer<typeof sessionTurnSchema>;

export const toolCallSummarySchema = z.object({
  position: nonNegativeInt.optional(),
  toolCallId: nonEmptyString,
  title: nonEmptyString,
  kind: nonEmptyString.optional(),
  status: toolCallStatusSchema,
  rawInput: jsonValueSchema.optional(),
  rawOutput: jsonValueSchema.optional(),
});
export type ToolCallSummary = z.infer<typeof toolCallSummarySchema>;

export const runtimeRequestOptionSchema = z.object({
  optionId: nonEmptyString,
  name: nonEmptyString,
  kind: nonEmptyString,
  decision: runtimeRequestDecisionSchema.optional(),
});
export type RuntimeRequestOption = z.infer<typeof runtimeRequestOptionSchema>;

export const runtimeRequestSchema = z.object({
  requestId: nonEmptyString,
  sessionId: nonEmptyString,
  turnId: nonEmptyString,
  kind: runtimeRequestKindSchema,
  status: runtimeRequestStatusSchema,
  title: nonEmptyString,
  message: z.string().optional(),
  toolCall: toolCallSummarySchema.optional(),
  options: z.array(runtimeRequestOptionSchema),
  requestedSchema: jsonObjectSchema.optional(),
  decision: runtimeRequestDecisionSchema.optional(),
  selectedOptionId: nonEmptyString.optional(),
  responsePayload: jsonObjectSchema.optional(),
  resolvedByClientActionId: nonEmptyString.optional(),
  resolutionReason: nonEmptyString.optional(),
  createdAt: isoTimestamp,
  resolvedAt: isoTimestamp.optional(),
});
export type RuntimeRequest = z.infer<typeof runtimeRequestSchema>;

// Messages share an anchor with the preceding durable event. firstChunk
// breaks ties without reordering the transport log or its pagination cursor.
export const timelineMessageSchema = z.object({
  itemId: nonEmptyString,
  kind: z.string(),
  afterSeq: nonNegativeInt,
  firstChunk: nonNegativeInt,
  text: z.string(),
});
export type TimelineMessage = z.infer<typeof timelineMessageSchema>;

export const generationSpeedSchema = z.object({
  turnId: nonEmptyString,
  tps: z.number().positive(),
  ttftMs: z.number().nonnegative().optional(),
  generationMs: z.number().positive(),
  outputTokens: positiveInt,
  estimated: z.boolean(),
});
export type GenerationSpeed = z.infer<typeof generationSpeedSchema>;

export const turnDraftSnapshotPayloadSchema = z.object({
  generationSpeed: generationSpeedSchema.optional(),
  messages: z.array(timelineMessageSchema).optional(),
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
  itemId: nonEmptyString.optional(),
  afterSeq: nonNegativeInt.optional(),
  firstChunk: nonNegativeInt.optional(),
  offsetUTF16: nonNegativeInt.optional(),
  replace: z.boolean().optional(),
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

export const sessionDeletedPayloadSchema = z.object({
  sessionId: nonEmptyString,
  projectId: nonEmptyString,
  machineId: nonEmptyString,
  worktreeId: nonEmptyString.optional(),
  removedWorktree: z.boolean().optional(),
});
export type SessionDeletedPayload = z.infer<typeof sessionDeletedPayloadSchema>;

export const sessionTurnQueuedPayloadSchema = z.object({
  sessionId: nonEmptyString,
  turn: sessionTurnSchema,
});
export type SessionTurnQueuedPayload = z.infer<typeof sessionTurnQueuedPayloadSchema>;

export const sessionTurnUpdatedPayloadSchema = z.object({
  sessionId: nonEmptyString,
  turn: sessionTurnSchema,
});
export type SessionTurnUpdatedPayload = z.infer<typeof sessionTurnUpdatedPayloadSchema>;

export const sessionTurnStartedPayloadSchema = z.object({
  sessionId: nonEmptyString,
  turnId: nonEmptyString,
  startedAt: isoTimestamp,
});
export type SessionTurnStartedPayload = z.infer<typeof sessionTurnStartedPayloadSchema>;

export const sessionUserMessagePayloadSchema = z.object({
  sessionId: nonEmptyString,
  turnId: nonEmptyString,
  text: z.string(),
  attachments: z.array(attachmentMetadataSchema).optional(),
  steered: z.boolean().optional(),
  clientActionId: nonEmptyString.optional(),
});
export type SessionUserMessagePayload = z.infer<typeof sessionUserMessagePayloadSchema>;

export const replyImageRefSchema = z.object({
  offset: nonNegativeInt,
  attachmentId: nonEmptyString,
});
export const sessionAssistantMessagePayloadSchema = z.object({
  attachments: z.array(attachmentMetadataSchema).optional(),
  imageRefs: z.array(replyImageRefSchema).optional(),
  itemId: nonEmptyString.optional(),
  afterSeq: nonNegativeInt.optional(),
  firstChunk: nonNegativeInt.optional(),
  sessionId: nonEmptyString,
  turnId: nonEmptyString,
  text: z.string(),
});
export type SessionAssistantMessagePayload = z.infer<typeof sessionAssistantMessagePayloadSchema>;

export const sessionThinkingPayloadSchema = z.object({
  itemId: nonEmptyString.optional(),
  afterSeq: nonNegativeInt.optional(),
  firstChunk: nonNegativeInt.optional(),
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

export const sessionPlanStepSchema = z.object({
  id: nonEmptyString.optional(),
  step: nonEmptyString,
  status: planStepStatusSchema,
});
export type SessionPlanStep = z.infer<typeof sessionPlanStepSchema>;

// Antigravity reports update_steps as a tool call, sometimes without an ACP plan.
// Parse the whole list atomically: only an explicit empty array clears the plan.
const antigravitySteps = z.object({
  steps: z.array(
    z.object({
      title: z.string().trim().min(1),
      status: z.enum(["pending", "in_progress", "done", "completed", "failed", "skipped"]),
    }),
  ),
});

export function antigravityPlanSteps(tool: ToolCallSummary): SessionPlanStep[] | undefined {
  if (tool.status !== "completed" || !/^(?:Run )?update_steps$/.test(tool.title)) return;
  const parsed = antigravitySteps.safeParse(tool.rawInput);
  if (!parsed.success) return;
  return parsed.data.steps.map(({ title, status }) => ({
    step: title,
    status:
      status === "done" || status === "completed"
        ? "completed"
        : status === "in_progress"
          ? "in_progress"
          : "pending",
  }));
}

export const sessionPlanUpdatedPayloadSchema = z.object({
  itemId: nonEmptyString.optional(),
  afterSeq: nonNegativeInt.optional(),
  sessionId: nonEmptyString,
  turnId: nonEmptyString,
  explanation: z.string().optional(),
  steps: z.array(sessionPlanStepSchema),
  updatedAt: isoTimestamp,
});
export type SessionPlanUpdatedPayload = z.infer<typeof sessionPlanUpdatedPayloadSchema>;

export const sessionContextCompactionPayloadSchema = z.object({
  itemId: nonEmptyString,
  afterSeq: nonNegativeInt.optional(),
  sessionId: nonEmptyString,
  turnId: nonEmptyString,
  status: contextCompactionStatusSchema,
  trigger: contextCompactionTriggerSchema.optional(),
  inferred: z.boolean().optional(),
  beforeTokens: nonNegativeInt.optional(),
  afterTokens: nonNegativeInt.optional(),
  errorMessage: z.string().optional(),
  updatedAt: isoTimestamp,
});
export type SessionContextCompactionPayload = z.infer<typeof sessionContextCompactionPayloadSchema>;

export const sessionTokenUsageSchema = z.object({
  scope: z.enum(["context", "turn", "session"]).optional(),
  turnTokens: nonNegativeInt.optional(),
  sessionTokens: nonNegativeInt.optional(),
  cacheWriteTokens: nonNegativeInt.optional(),
  estimatedContext: z.boolean().optional(),
  contextTokens: nonNegativeInt.optional(),
  totalTokens: nonNegativeInt,
  inputTokens: nonNegativeInt,
  cachedInputTokens: nonNegativeInt.optional(),
  outputTokens: nonNegativeInt,
  reasoningOutputTokens: nonNegativeInt.optional(),
  modelContextWindow: nonNegativeInt.optional(),
});
export type SessionTokenUsage = z.infer<typeof sessionTokenUsageSchema>;

export const sessionRateLimitWindowSchema = z.object({
  usedPercent: z.number().min(0).max(100),
  windowDurationMins: nonNegativeInt.optional(),
  resetsAt: isoTimestamp.optional(),
});
export type SessionRateLimitWindow = z.infer<typeof sessionRateLimitWindowSchema>;

export const sessionQuotaTelemetrySchema = z.object({
  limitId: nonEmptyString.optional(),
  limitName: nonEmptyString.optional(),
  planType: nonEmptyString.optional(),
  primary: sessionRateLimitWindowSchema.optional(),
  secondary: sessionRateLimitWindowSchema.optional(),
});
export type SessionQuotaTelemetry = z.infer<typeof sessionQuotaTelemetrySchema>;

export const sessionTelemetryUpdatedPayloadSchema = z.object({
  sessionId: nonEmptyString,
  turnId: nonEmptyString.optional(),
  tokenUsage: sessionTokenUsageSchema.optional(),
  quota: sessionQuotaTelemetrySchema.optional(),
  generationSpeed: generationSpeedSchema.nullish(),
  updatedAt: isoTimestamp,
});
export type SessionTelemetryUpdatedPayload = z.infer<typeof sessionTelemetryUpdatedPayloadSchema>;

// Speed updates are independent of the ordered message chunk stream.
export function applyGenerationSpeed(
  draft: TurnDraftSnapshotPayload | undefined,
  payload: unknown,
): TurnDraftSnapshotPayload | undefined {
  const update = sessionTelemetryUpdatedPayloadSchema.safeParse(payload).data;
  if (!update?.turnId || update.generationSpeed === undefined) return;
  const { sessionId, turnId, generationSpeed, updatedAt } = update;
  if (generationSpeed && generationSpeed.turnId !== turnId) return;
  if (
    draft &&
    (draft.sessionId !== sessionId || draft.turnId !== turnId || draft.updatedAt > updatedAt)
  )
    return;
  const next: TurnDraftSnapshotPayload = {
    ...(draft ?? { sessionId, turnId, chunkIndex: 0, text: "", thinking: "", toolCalls: [] }),
    updatedAt,
  };
  if (generationSpeed) next.generationSpeed = generationSpeed;
  else delete next.generationSpeed;
  return next;
}

export const sessionDiffFileSummarySchema = z.object({
  path: nonEmptyString,
  previousPath: nonEmptyString.optional(),
  status: diffFileStatusSchema,
  additions: nonNegativeInt,
  deletions: nonNegativeInt,
});
export type SessionDiffFileSummary = z.infer<typeof sessionDiffFileSummarySchema>;

export const sessionDiffUpdatedPayloadSchema = z.object({
  sessionId: nonEmptyString,
  turnId: nonEmptyString.optional(),
  diffHash: nonEmptyString,
  files: z.array(sessionDiffFileSummarySchema),
  totalAdditions: nonNegativeInt,
  totalDeletions: nonNegativeInt,
  updatedAt: isoTimestamp,
});
export type SessionDiffUpdatedPayload = z.infer<typeof sessionDiffUpdatedPayloadSchema>;

export const handoffWorkspaceSummarySchema = z.object({
  cwd: nonEmptyString,
  branch: nonEmptyString.optional(),
  isGitRepository: z.boolean(),
  isDirty: z.boolean(),
  changedFilesCount: nonNegativeInt,
  dirtySummary: z.string().optional(),
  unpushedCommitCount: nonNegativeInt.optional(),
  diffFiles: z.array(sessionDiffFileSummarySchema).optional(),
  sourceMachineOnline: z.boolean().optional(),
  workspaceVerified: z.boolean().optional(),
});
export type HandoffWorkspaceSummary = z.infer<typeof handoffWorkspaceSummarySchema>;

export const handoffTranscriptEntrySchema = z.object({
  role: handoffTranscriptRoleSchema,
  text: z.string(),
  turnId: nonEmptyString.optional(),
  timestamp: isoTimestamp.optional(),
});
export type HandoffTranscriptEntry = z.infer<typeof handoffTranscriptEntrySchema>;

export const handoffBriefSchema = z.object({
  sourceSessionId: nonEmptyString,
  sourceMachineId: nonEmptyString.optional(),
  sourceMachineName: nonEmptyString.optional(),
  targetMachineId: nonEmptyString.optional(),
  targetMachineName: nonEmptyString.optional(),
  sourceHarnessId: harnessIdSchema,
  sourceTitle: nonEmptyString,
  sourceProjectId: nonEmptyString,
  sourceCwd: nonEmptyString,
  sourceBranch: nonEmptyString.optional(),
  sourceWorktreeId: nonEmptyString.optional(),
  workspace: handoffWorkspaceSummarySchema,
  recentTranscript: z.array(handoffTranscriptEntrySchema),
  note: z.string().optional(),
  renderedPrompt: nonEmptyString,
  generatedAt: isoTimestamp,
});
export type HandoffBrief = z.infer<typeof handoffBriefSchema>;

export const sessionHandoffReceivedPayloadSchema = z.object({
  sessionId: nonEmptyString,
  brief: handoffBriefSchema,
});
export type SessionHandoffReceivedPayload = z.infer<typeof sessionHandoffReceivedPayloadSchema>;

export const sessionRuntimeRequestCreatedPayloadSchema = z.object({
  sessionId: nonEmptyString,
  turnId: nonEmptyString,
  request: runtimeRequestSchema,
});
export type SessionRuntimeRequestCreatedPayload = z.infer<
  typeof sessionRuntimeRequestCreatedPayloadSchema
>;

export const sessionRuntimeRequestResolvedPayloadSchema = z.object({
  sessionId: nonEmptyString,
  turnId: nonEmptyString,
  request: runtimeRequestSchema,
});
export type SessionRuntimeRequestResolvedPayload = z.infer<
  typeof sessionRuntimeRequestResolvedPayloadSchema
>;

export const sessionStrategyUpdatedPayloadSchema = z.object({
  sessionId: nonEmptyString,
  runtimeMode: runtimeModeSchema,
  interactionMode: interactionModeSchema,
  model: nonEmptyString.optional(),
  contextWindow: nonEmptyString.max(64).optional(),
  fastMode: z.boolean().optional(),
  thinkingLevel: nonEmptyString.optional(),
  availableThinkingLevels: z.array(harnessThinkingOptionSchema).optional(),
});
export type SessionStrategyUpdatedPayload = z.infer<typeof sessionStrategyUpdatedPayloadSchema>;

export const sessionTurnEndedPayloadSchema = z.object({
  fastModeUnavailable: z.boolean().optional(),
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
  pendingRuntimeRequests: z.array(runtimeRequestSchema),
  recentEvents: z.array(eventFrameSchema),
  plan: sessionPlanUpdatedPayloadSchema.optional(),
  generationSpeed: generationSpeedSchema.optional(),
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
  draftWorkspaceId: z.uuid().optional(),
  sideChat: sideChatOrigin.optional(),
  projectId: nonEmptyString,
  harnessId: harnessIdSchema.optional(),
  title: nonEmptyString.optional(),
  runtimeMode: runtimeModeSchema.optional(),
  interactionMode: interactionModeSchema.optional(),
  model: nonEmptyString.optional(),
  contextWindow: nonEmptyString.max(64).optional(),
  fastMode: z.boolean().optional(),
  thinkingLevel: nonEmptyString.optional(),
  origin: sessionOriginSchema.optional(),
  sourceMindSessionId: nonEmptyString.optional(),
  sourceDispatchProposalId: nonEmptyString.optional(),
  mindDispatch: mindDispatchMetadataSchema.optional(),
  handoffFromSessionId: nonEmptyString.optional(),
  worktreeId: nonEmptyString.optional(),
  createWorktree: sessionCreateWorktreeSpecSchema.optional(),
  prompt: z.string().optional(),
  attachmentIds: z.array(nonEmptyString).optional(),
});
export type SessionCreateParams = z.infer<typeof sessionCreateParamsSchema>;

export const sessionCreationGetParamsSchema = z.object({
  clientActionId: z.string().min(1),
});
export type SessionCreationGetParams = z.infer<typeof sessionCreationGetParamsSchema>;

export const sessionCreationGetResultSchema = z.object({
  pending: z.boolean().optional(),
  created: z.boolean().optional(),
  deleted: z.boolean().optional(),
  session: codingSessionSchema.optional(),
  firstTurnAccepted: z.boolean().optional(),
});
export type SessionCreationGetResult = z.infer<typeof sessionCreationGetResultSchema>;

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
  pendingRuntimeRequests: z.array(runtimeRequestSchema),
  epochId: nonEmptyString,
  sessionSeq: nonNegativeInt,
});
export type SessionGetResult = z.infer<typeof sessionGetResultSchema>;

export const sessionPromptParamsSchema = z.object({
  sessionId: nonEmptyString,
  prompt: z.string(),
  attachmentIds: z.array(nonEmptyString).optional(),
  runtimeMode: runtimeModeSchema.optional(),
  interactionMode: interactionModeSchema.optional(),
  model: nonEmptyString.optional(),
  thinkingLevel: nonEmptyString.optional(),
  deliveryMode: promptDeliveryModeSchema.optional(),
  expectedTurnId: nonEmptyString.optional(),
  mindDispatch: mindDispatchMetadataSchema.optional(),
});
export type SessionPromptParams = z.infer<typeof sessionPromptParamsSchema>;

export const sessionTurnUpdateParamsSchema = z.object({
  sessionId: nonEmptyString,
  turnId: nonEmptyString,
  prompt: nonEmptyString,
});
export type SessionTurnUpdateParams = z.infer<typeof sessionTurnUpdateParamsSchema>;

export const sessionTurnUpdateResultSchema = z.object({
  sessionId: nonEmptyString,
  turn: sessionTurnSchema,
  epochId: nonEmptyString,
  sessionSeq: nonNegativeInt,
});
export type SessionTurnUpdateResult = z.infer<typeof sessionTurnUpdateResultSchema>;

export const sessionPromptResultSchema = z.object({
  sessionId: nonEmptyString,
  turn: sessionTurnSchema,
  queued: z.boolean(),
  steered: z.boolean().optional(),
  epochId: nonEmptyString,
  sessionSeq: nonNegativeInt,
});
export type SessionPromptResult = z.infer<typeof sessionPromptResultSchema>;

export const sessionCancelParamsSchema = z.object({
  sessionId: nonEmptyString,
  turnId: nonEmptyString.optional(),
  force: z.boolean().optional(),
  reason: nonEmptyString.optional(),
  mindDispatch: mindDispatchMetadataSchema.optional(),
});
export type SessionCancelParams = z.infer<typeof sessionCancelParamsSchema>;

export const sessionCompactParamsSchema = z.strictObject({ sessionId: nonEmptyString });
export type SessionCompactParams = z.infer<typeof sessionCompactParamsSchema>;
export const sessionCompactResultSchema = z.object({ accepted: z.literal(true) });
export type SessionCompactResult = z.infer<typeof sessionCompactResultSchema>;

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

export const sessionEventsPageParamsSchema = z.object({
  sessionId: nonEmptyString,
  beforeSeq: positiveInt,
  limit: z.number().int().min(1).max(500).optional(),
});
export type SessionEventsPageParams = z.infer<typeof sessionEventsPageParamsSchema>;

export const sessionEventsPageResultSchema = z.object({
  sessionId: nonEmptyString,
  epochId: nonEmptyString,
  events: z.array(eventFrameSchema),
  hasMore: z.boolean(),
  oldestSeq: positiveInt.optional(),
});
export type SessionEventsPageResult = z.infer<typeof sessionEventsPageResultSchema>;

export const sessionRuntimeRequestRespondParamsSchema = z.object({
  sessionId: nonEmptyString,
  requestId: nonEmptyString,
  decision: runtimeRequestDecisionSchema,
  selectedOptionId: nonEmptyString.optional(),
  responsePayload: jsonObjectSchema.optional(),
  actor: rpcActorKindSchema.optional(),
  mindDispatch: mindDispatchMetadataSchema.optional(),
});
export type SessionRuntimeRequestRespondParams = z.infer<
  typeof sessionRuntimeRequestRespondParamsSchema
>;

export const sessionRuntimeRequestRespondResultSchema = z.object({
  sessionId: nonEmptyString,
  request: runtimeRequestSchema,
  epochId: nonEmptyString,
  sessionSeq: nonNegativeInt,
});
export type SessionRuntimeRequestRespondResult = z.infer<
  typeof sessionRuntimeRequestRespondResultSchema
>;

export const sessionRuntimeRequestListParamsSchema = z.object({
  sessionId: nonEmptyString.optional(),
  status: runtimeRequestStatusSchema.optional(),
});
export type SessionRuntimeRequestListParams = z.infer<typeof sessionRuntimeRequestListParamsSchema>;

export const sessionRuntimeRequestListResultSchema = z.object({
  requests: z.array(runtimeRequestSchema),
  epochId: nonEmptyString,
});
export type SessionRuntimeRequestListResult = z.infer<typeof sessionRuntimeRequestListResultSchema>;

export const sessionStrategyUpdateParamsSchema = z.object({
  sessionId: nonEmptyString,
  runtimeMode: runtimeModeSchema.optional(),
  interactionMode: interactionModeSchema.optional(),
  model: nonEmptyString.optional(),
  contextWindow: nonEmptyString.max(64).optional(),
  fastMode: z.boolean().optional(),
  thinkingLevel: nonEmptyString.optional(),
});
export type SessionStrategyUpdateParams = z.infer<typeof sessionStrategyUpdateParamsSchema>;

export const sessionStrategyUpdateResultSchema = z.object({
  session: codingSessionSchema,
  epochId: nonEmptyString,
  machineSeq: nonNegativeInt,
  sessionSeq: nonNegativeInt,
});
export type SessionStrategyUpdateResult = z.infer<typeof sessionStrategyUpdateResultSchema>;

export const sessionHandoffPreviewParamsSchema = z.object({
  sourceSessionId: nonEmptyString,
  targetHarnessId: harnessIdSchema,
  targetProjectId: nonEmptyString.optional(),
  worktreeId: nonEmptyString.optional(),
  createWorktree: sessionCreateWorktreeSpecSchema.optional(),
  useMainWorkspace: z.boolean().optional(),
  note: z.string().optional(),
});
export type SessionHandoffPreviewParams = z.infer<typeof sessionHandoffPreviewParamsSchema>;

export const sessionHandoffPreviewResultSchema = z.object({
  brief: handoffBriefSchema,
  epochId: nonEmptyString,
});
export type SessionHandoffPreviewResult = z.infer<typeof sessionHandoffPreviewResultSchema>;

export const sessionHandoffParamsSchema = z.object({
  sourceSessionId: nonEmptyString,
  targetHarnessId: harnessIdSchema,
  targetProjectId: nonEmptyString.optional(),
  title: nonEmptyString.optional(),
  runtimeMode: runtimeModeSchema.optional(),
  interactionMode: interactionModeSchema.optional(),
  model: nonEmptyString.optional(),
  thinkingLevel: nonEmptyString.optional(),
  origin: sessionOriginSchema.optional(),
  sourceMindSessionId: nonEmptyString.optional(),
  sourceDispatchProposalId: nonEmptyString.optional(),
  mindDispatch: mindDispatchMetadataSchema.optional(),
  worktreeId: nonEmptyString.optional(),
  createWorktree: sessionCreateWorktreeSpecSchema.optional(),
  useMainWorkspace: z.boolean().optional(),
  note: z.string().optional(),
  autoStartTurn: z.boolean().optional(),
});
export type SessionHandoffParams = z.infer<typeof sessionHandoffParamsSchema>;

export const sessionHandoffResultSchema = z.object({
  session: codingSessionSchema,
  brief: handoffBriefSchema,
  turn: sessionTurnSchema.optional(),
  epochId: nonEmptyString,
  machineSeq: nonNegativeInt,
  sessionSeq: nonNegativeInt,
});
export type SessionHandoffResult = z.infer<typeof sessionHandoffResultSchema>;

export const sessionHandoffReceiveParamsSchema = z.object({
  targetProjectId: nonEmptyString,
  targetHarnessId: harnessIdSchema,
  handoffSource: handoffSourceSummarySchema,
  brief: handoffBriefSchema,
  title: nonEmptyString.optional(),
  runtimeMode: runtimeModeSchema.optional(),
  interactionMode: interactionModeSchema.optional(),
  model: nonEmptyString.optional(),
  thinkingLevel: nonEmptyString.optional(),
  origin: sessionOriginSchema.optional(),
  sourceMindSessionId: nonEmptyString.optional(),
  sourceDispatchProposalId: nonEmptyString.optional(),
  mindDispatch: mindDispatchMetadataSchema.optional(),
  worktreeId: nonEmptyString.optional(),
  createWorktree: sessionCreateWorktreeSpecSchema.optional(),
  useMainWorkspace: z.boolean().optional(),
  autoStartTurn: z.boolean().optional(),
});
export type SessionHandoffReceiveParams = z.infer<typeof sessionHandoffReceiveParamsSchema>;

export const sessionSettleParamsSchema = z.object({
  sessionId: nonEmptyString,
});
export type SessionSettleParams = z.infer<typeof sessionSettleParamsSchema>;

export const sessionSettleResultSchema = z.object({
  session: codingSessionSchema,
  epochId: nonEmptyString,
  machineSeq: nonNegativeInt,
  sessionSeq: nonNegativeInt,
});
export type SessionSettleResult = z.infer<typeof sessionSettleResultSchema>;

export const sessionReopenParamsSchema = z.object({
  sessionId: nonEmptyString,
});
export type SessionReopenParams = z.infer<typeof sessionReopenParamsSchema>;

export const sessionReopenResultSchema = z.object({
  session: codingSessionSchema,
  epochId: nonEmptyString,
  machineSeq: nonNegativeInt,
  sessionSeq: nonNegativeInt,
});
export type SessionReopenResult = z.infer<typeof sessionReopenResultSchema>;

export const sessionDeleteParamsSchema = z.object({
  sessionId: nonEmptyString,
  removeWorktree: z.boolean().optional(),
  forceRemoveWorktree: z.boolean().optional(),
});
export type SessionDeleteParams = z.infer<typeof sessionDeleteParamsSchema>;

export const sessionDeleteResultSchema = z.object({
  sessionId: nonEmptyString,
  deleted: z.boolean(),
  worktreeRemoved: z.boolean(),
  removedWorktreeId: nonEmptyString.optional(),
  epochId: nonEmptyString,
  machineSeq: nonNegativeInt,
});
export type SessionDeleteResult = z.infer<typeof sessionDeleteResultSchema>;

export const sessionRenameParamsSchema = z.object({
  sessionId: nonEmptyString,
  title: nonEmptyString,
});
export type SessionRenameParams = z.infer<typeof sessionRenameParamsSchema>;

export const sessionRenameResultSchema = z.object({
  session: codingSessionSchema,
  epochId: nonEmptyString,
  machineSeq: nonNegativeInt,
  sessionSeq: nonNegativeInt,
});
export type SessionRenameResult = z.infer<typeof sessionRenameResultSchema>;

// JavaScript string length and Swift String.utf16.count count the same units.
export function applyMessageDelta(
  draft: TurnDraftSnapshotPayload,
  kind: "text" | "thinking",
  update: TurnStreamDeltaPayload,
) {
  const { itemId, afterSeq, firstChunk, offsetUTF16, replace, delta } = update;
  if (itemId === undefined || afterSeq === undefined || firstChunk === undefined) return false;
  draft.messages ??= [];
  const messages = draft.messages;
  let item = messages.find((m) => m.itemId === itemId && m.kind === kind);
  if (!item) {
    if (firstChunk !== update.chunkIndex || offsetUTF16 !== 0) return false;
    item = { kind, itemId, afterSeq, firstChunk, text: "" };
    messages.push(item);
  }
  if (
    item.text.length !== offsetUTF16 ||
    afterSeq !== item.afterSeq ||
    firstChunk !== item.firstChunk
  )
    return false;
  item.text = replace ? delta : item.text + delta;
  draft[kind] = messages
    .filter((m) => m.kind === kind)
    .map((m) => m.text)
    .join("");
  return true;
}
