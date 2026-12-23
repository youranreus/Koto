import { z } from "zod";
import { jsonObjectSchema } from "./json.ts";
import { runtimeRequestSchema } from "./session.ts";

const nonEmptyString = z.string().min(1);
const isoTimestamp = z.iso.datetime();
const nonNegativeInt = z.number().int().nonnegative();

export const MIND_SESSION_STATUSES = ["idle", "running", "unknown_turn", "error"] as const;
export const mindSessionStatusSchema = z.enum(MIND_SESSION_STATUSES);
export type MindSessionStatus = z.infer<typeof mindSessionStatusSchema>;

export const MIND_MESSAGE_ROLES = ["user", "assistant", "system", "tool"] as const;
export const mindMessageRoleSchema = z.enum(MIND_MESSAGE_ROLES);
export type MindMessageRole = z.infer<typeof mindMessageRoleSchema>;

export const MIND_TURN_STATUSES = [
  "streaming",
  "queued",
  "steered",
  "complete",
  "interrupted",
  "error",
  "unknown_outcome",
] as const;
export const mindTurnStatusSchema = z.enum(MIND_TURN_STATUSES);
export type MindTurnStatus = z.infer<typeof mindTurnStatusSchema>;

export const MIND_ADMISSION_STATUSES = [
  "queued",
  "started",
  "unknown_outcome",
  "terminal",
] as const;
export const mindAdmissionStatusSchema = z.enum(MIND_ADMISSION_STATUSES);
export type MindAdmissionStatus = z.infer<typeof mindAdmissionStatusSchema>;

export const MIND_SETTING_SOURCES = ["user", "env_seed", "unset"] as const;
export const mindSettingSourceSchema = z.enum(MIND_SETTING_SOURCES);
export type MindSettingSource = z.infer<typeof mindSettingSourceSchema>;

export const MIND_SIDECAR_STATUSES = [
  "stopped",
  "starting",
  "ready",
  "restarting",
  "degraded",
] as const;
export const mindSidecarStatusSchema = z.enum(MIND_SIDECAR_STATUSES);
export type MindSidecarStatus = z.infer<typeof mindSidecarStatusSchema>;

export const MIND_SESSION_EVENT_TYPES = [
  "mind.session.created",
  "mind.session.updated",
  "mind.session.deleted",
  "mind.session.pins.updated",
  "mind.message.user",
  "mind.message.assistant",
  "mind.turn.started",
  "mind.turn.completed",
  "mind.turn.unknown",
  "mind.turn.resolved_unknown",
  "mind.tool.started",
  "mind.tool.completed",
  "mind.settings.updated",
  "mind.sidecar.status_changed",
] as const;
export const mindSessionEventTypeSchema = z.enum(MIND_SESSION_EVENT_TYPES);
export type MindSessionEventType = z.infer<typeof mindSessionEventTypeSchema>;

export const MIND_CONTEXT_REFERENCE_KINDS = ["machine", "project", "session", "kanban"] as const;
export const mindContextReferenceKindSchema = z.enum(MIND_CONTEXT_REFERENCE_KINDS);
export type MindContextReferenceKind = z.infer<typeof mindContextReferenceKindSchema>;

export const MIND_REFERENCE_SOURCES = [
  "message_explicit",
  "message_inline",
  "session_pin",
] as const;
export const mindReferenceSourceSchema = z.enum(MIND_REFERENCE_SOURCES);
export type MindReferenceSource = z.infer<typeof mindReferenceSourceSchema>;

export const MIND_MAX_REFERENCES_PER_MESSAGE = 20 as const;
export const MIND_MAX_PINS_PER_SESSION = 20 as const;

export const mindContextReferenceInputSchema = z.object({
  uri: nonEmptyString,
  label: nonEmptyString.optional(),
});
export type MindContextReferenceInput = z.infer<typeof mindContextReferenceInputSchema>;

export const mindPinnedFocusItemSchema = z.object({
  uri: nonEmptyString,
  kind: mindContextReferenceKindSchema,
  label: nonEmptyString.optional(),
  machineId: nonEmptyString.optional(),
  projectId: nonEmptyString.optional(),
  sessionId: nonEmptyString.optional(),
  taskId: nonEmptyString.optional(),
  pinnedAt: isoTimestamp,
});
export type MindPinnedFocusItem = z.infer<typeof mindPinnedFocusItemSchema>;

export const mindResolvedReferenceSchema = z.object({
  uri: nonEmptyString,
  canonicalUri: nonEmptyString,
  kind: mindContextReferenceKindSchema,
  resolved: z.boolean(),
  source: mindReferenceSourceSchema,
  title: nonEmptyString.optional(),
  status: nonEmptyString.optional(),
  summary: z.string().optional(),
});
export type MindResolvedReference = z.infer<typeof mindResolvedReferenceSchema>;

export const MIND_EPHEMERAL_EVENT_TYPES = [
  "mind.message.delta",
  "mind.reasoning.delta",
  "mind.tool.progress",
  "mind.status.update",
] as const;
export const mindEphemeralEventTypeSchema = z.enum(MIND_EPHEMERAL_EVENT_TYPES);
export type MindEphemeralEventType = z.infer<typeof mindEphemeralEventTypeSchema>;

export const mindUnknownTurnSchema = z.object({
  sessionId: nonEmptyString,
  admissionId: nonEmptyString,
  executionGeneration: nonNegativeInt,
  sequence: nonNegativeInt.optional(),
  authorityEpoch: nonNegativeInt.optional(),
  reason: z.string().optional(),
  detectedAt: isoTimestamp.optional(),
});
export type MindUnknownTurn = z.infer<typeof mindUnknownTurnSchema>;

export const mindMessageSchema = z.object({
  messageId: nonEmptyString,
  sessionId: nonEmptyString,
  role: mindMessageRoleSchema,
  questionRequest: runtimeRequestSchema.optional(),
  text: z.string(),
  reasoning: z.string().optional(),
  toolName: nonEmptyString.optional(),
  toolCallId: nonEmptyString.optional(),
  status: mindTurnStatusSchema.optional(),
  turnId: nonEmptyString.optional(),
  createdAt: isoTimestamp,
});
export type MindMessage = z.infer<typeof mindMessageSchema>;

export const mindTaskLinkSchema = z.object({
  taskId: nonEmptyString,
  taskUri: nonEmptyString,
  mindSessionId: nonEmptyString,
  linkedAt: isoTimestamp,
  taskTitle: nonEmptyString.optional(),
});
export type MindTaskLink = z.infer<typeof mindTaskLinkSchema>;

export const mindSessionSchema = z.object({
  sessionId: nonEmptyString,
  title: z.string(),
  status: mindSessionStatusSchema,
  messageCount: nonNegativeInt,
  model: nonEmptyString.optional(),
  provider: nonEmptyString.optional(),
  reasoningEffort: nonEmptyString.optional(),
  unknownTurn: mindUnknownTurnSchema.optional(),
  linkedTaskIds: z.array(nonEmptyString),
  pinnedFocus: z.array(mindPinnedFocusItemSchema).optional(),
  createdAt: isoTimestamp,
  updatedAt: isoTimestamp,
});
export type MindSession = z.infer<typeof mindSessionSchema>;

export const mindSessionCreateParamsSchema = z.object({
  title: nonEmptyString.optional(),
  model: nonEmptyString.optional(),
  provider: nonEmptyString.optional(),
  reasoningEffort: nonEmptyString.optional(),
  initialPrompt: nonEmptyString.optional(),
  linkedTaskId: nonEmptyString.optional(),
  references: z
    .array(mindContextReferenceInputSchema)
    .max(MIND_MAX_REFERENCES_PER_MESSAGE)
    .optional(),
  pinnedFocus: z.array(mindContextReferenceInputSchema).max(MIND_MAX_PINS_PER_SESSION).optional(),
});
export type MindSessionCreateParams = z.infer<typeof mindSessionCreateParamsSchema>;

export const mindSessionCreateResultSchema = z.object({
  session: mindSessionSchema,
  messages: z.array(mindMessageSchema),
});
export type MindSessionCreateResult = z.infer<typeof mindSessionCreateResultSchema>;

export const mindSessionListParamsSchema = z.object({
  limit: z.number().int().min(1).max(200).optional(),
  query: nonEmptyString.optional(),
  linkedTaskId: nonEmptyString.optional(),
});
export type MindSessionListParams = z.infer<typeof mindSessionListParamsSchema>;

export const mindSessionListResultSchema = z.object({
  sessions: z.array(mindSessionSchema),
  epochId: nonEmptyString,
  hubSeq: nonNegativeInt,
});
export type MindSessionListResult = z.infer<typeof mindSessionListResultSchema>;

export const mindSessionGetParamsSchema = z.object({
  sessionId: nonEmptyString,
  limit: z.number().int().min(1).max(500).optional(),
});
export type MindSessionGetParams = z.infer<typeof mindSessionGetParamsSchema>;

export const mindSessionGetResultSchema = z.object({
  activeMessages: z.array(mindMessageSchema).optional(),
  session: mindSessionSchema,
  messages: z.array(mindMessageSchema),
  unknownTurn: mindUnknownTurnSchema.optional(),
  pinnedFocus: z.array(mindPinnedFocusItemSchema).optional(),
});
export type MindSessionGetResult = z.infer<typeof mindSessionGetResultSchema>;

// Client-only readback. Absence can mean expired or still in flight, never a negative acknowledgement.
export const mindSessionReceiptParamsSchema = z.strictObject({
  sessionId: nonEmptyString,
  clientActionId: nonEmptyString,
});
export type MindSessionReceiptParams = z.infer<typeof mindSessionReceiptParamsSchema>;
// Original receipts only reported the presence of a cached reply, even for a failed turn.
export function mindSendAccepted(status: MindTurnStatus) {
  return status !== "error" && status !== "unknown_outcome";
}
export const mindSessionReceiptResultSchema = mindSessionReceiptParamsSchema.extend({
  confirmed: z.boolean(),
  status: mindTurnStatusSchema.optional(),
  turnId: nonEmptyString.optional(),
});
export type MindSessionReceiptResult = z.infer<typeof mindSessionReceiptResultSchema>;

export const mindQuestionDecisionSchema = z.enum(["accept", "decline"]);
export const mindQuestionResponseSchema = z.object({
  requestId: nonEmptyString,
  responsePayload: jsonObjectSchema,
  decision: mindQuestionDecisionSchema,
});
export const mindSessionSendParamsSchema = z.object({
  questionResponse: mindQuestionResponseSchema.optional(),
  sessionId: nonEmptyString,
  text: nonEmptyString,
  attachmentIds: z.array(nonEmptyString).optional(),
  linkedTaskId: nonEmptyString.optional(),
  references: z
    .array(mindContextReferenceInputSchema)
    .max(MIND_MAX_REFERENCES_PER_MESSAGE)
    .optional(),
});
export type MindSessionSendParams = z.infer<typeof mindSessionSendParamsSchema>;

export const mindSessionSendResultSchema = z.object({
  sessionId: nonEmptyString,
  turnId: nonEmptyString.optional(),
  admissionId: nonEmptyString.optional(),
  status: mindTurnStatusSchema,
  resolvedReferences: z.array(mindResolvedReferenceSchema).optional(),
});
export type MindSessionSendResult = z.infer<typeof mindSessionSendResultSchema>;

export const mindSessionPinListParamsSchema = z.object({
  sessionId: nonEmptyString,
});
export type MindSessionPinListParams = z.infer<typeof mindSessionPinListParamsSchema>;

export const mindSessionPinListResultSchema = z.object({
  sessionId: nonEmptyString,
  pinnedFocus: z.array(mindPinnedFocusItemSchema),
  epochId: nonEmptyString,
  hubSeq: nonNegativeInt,
});
export type MindSessionPinListResult = z.infer<typeof mindSessionPinListResultSchema>;

export const mindSessionPinAddParamsSchema = z.object({
  sessionId: nonEmptyString,
  uri: nonEmptyString,
  label: nonEmptyString.optional(),
});
export type MindSessionPinAddParams = z.infer<typeof mindSessionPinAddParamsSchema>;

export const mindSessionPinAddResultSchema = z.object({
  sessionId: nonEmptyString,
  pinned: mindPinnedFocusItemSchema,
  pinnedFocus: z.array(mindPinnedFocusItemSchema),
  epochId: nonEmptyString,
  hubSeq: nonNegativeInt,
});
export type MindSessionPinAddResult = z.infer<typeof mindSessionPinAddResultSchema>;

export const mindSessionPinRemoveParamsSchema = z.object({
  sessionId: nonEmptyString,
  uri: nonEmptyString,
});
export type MindSessionPinRemoveParams = z.infer<typeof mindSessionPinRemoveParamsSchema>;

export const mindSessionPinRemoveResultSchema = z.object({
  sessionId: nonEmptyString,
  uri: nonEmptyString,
  removed: z.boolean(),
  pinnedFocus: z.array(mindPinnedFocusItemSchema),
  epochId: nonEmptyString,
  hubSeq: nonNegativeInt,
});
export type MindSessionPinRemoveResult = z.infer<typeof mindSessionPinRemoveResultSchema>;

export const mindSessionPinSetParamsSchema = z.object({
  sessionId: nonEmptyString,
  items: z.array(mindContextReferenceInputSchema).max(MIND_MAX_PINS_PER_SESSION),
});
export type MindSessionPinSetParams = z.infer<typeof mindSessionPinSetParamsSchema>;

export const mindSessionPinSetResultSchema = z.object({
  sessionId: nonEmptyString,
  pinnedFocus: z.array(mindPinnedFocusItemSchema),
  epochId: nonEmptyString,
  hubSeq: nonNegativeInt,
});
export type MindSessionPinSetResult = z.infer<typeof mindSessionPinSetResultSchema>;

export const mindSessionPinsUpdatedPayloadSchema = z.object({
  sessionId: nonEmptyString,
  pinnedFocus: z.array(mindPinnedFocusItemSchema),
  updatedAt: isoTimestamp,
});
export type MindSessionPinsUpdatedPayload = z.infer<typeof mindSessionPinsUpdatedPayloadSchema>;

export const mindSessionInterruptParamsSchema = z.object({
  sessionId: nonEmptyString,
});
export type MindSessionInterruptParams = z.infer<typeof mindSessionInterruptParamsSchema>;

export const mindSessionInterruptResultSchema = z.object({
  sessionId: nonEmptyString,
  interrupted: z.boolean(),
  status: nonEmptyString,
});
export type MindSessionInterruptResult = z.infer<typeof mindSessionInterruptResultSchema>;

export const mindSessionDeleteParamsSchema = z.object({
  sessionId: nonEmptyString,
});
export type MindSessionDeleteParams = z.infer<typeof mindSessionDeleteParamsSchema>;

export const mindSessionDeleteResultSchema = z.object({
  sessionId: nonEmptyString,
  deleted: z.boolean(),
});
export type MindSessionDeleteResult = z.infer<typeof mindSessionDeleteResultSchema>;

export const mindSessionRenameParamsSchema = z.object({
  sessionId: nonEmptyString,
  title: nonEmptyString,
});
export type MindSessionRenameParams = z.infer<typeof mindSessionRenameParamsSchema>;

export const mindSessionRenameResultSchema = z.object({
  session: mindSessionSchema,
});
export type MindSessionRenameResult = z.infer<typeof mindSessionRenameResultSchema>;

export const mindPromptResolveUnknownParamsSchema = z.object({
  sessionId: nonEmptyString,
  admissionId: nonEmptyString,
  executionGeneration: nonNegativeInt,
});
export type MindPromptResolveUnknownParams = z.infer<typeof mindPromptResolveUnknownParamsSchema>;

export const mindPromptResolveUnknownResultSchema = z.object({
  sessionId: nonEmptyString,
  admissionId: nonEmptyString,
  executionGeneration: nonNegativeInt,
  status: mindAdmissionStatusSchema,
  outcome: z.string().optional(),
  authorityEpoch: nonNegativeInt.optional(),
  sequence: nonNegativeInt.optional(),
});
export type MindPromptResolveUnknownResult = z.infer<typeof mindPromptResolveUnknownResultSchema>;

export const mindMessageDeltaPayloadSchema = z.object({
  timeline: z.array(mindMessageSchema).optional(),
  sessionId: nonEmptyString,
  turnId: nonEmptyString.optional(),
  delta: z.string(),
  segment: nonNegativeInt.optional(),
  offset: nonNegativeInt.optional(),
});
export type MindMessageDeltaPayload = z.infer<typeof mindMessageDeltaPayloadSchema>;

export const mindReasoningDeltaPayloadSchema = z.object({
  sessionId: nonEmptyString,
  turnId: nonEmptyString.optional(),
  delta: z.string(),
});
export type MindReasoningDeltaPayload = z.infer<typeof mindReasoningDeltaPayloadSchema>;

export const mindToolProgressPayloadSchema = z.object({
  timeline: z.array(mindMessageSchema).optional(),
  sessionId: nonEmptyString,
  turnId: nonEmptyString.optional(),
  toolCallId: nonEmptyString.optional(),
  toolName: nonEmptyString,
  status: nonEmptyString,
  summary: z.string().optional(),
});
export type MindToolProgressPayload = z.infer<typeof mindToolProgressPayloadSchema>;

export const mindSessionUpdatedPayloadSchema = z.object({
  session: mindSessionSchema,
});
export type MindSessionUpdatedPayload = z.infer<typeof mindSessionUpdatedPayloadSchema>;

export const mindSessionDeletedPayloadSchema = z.object({
  sessionId: nonEmptyString,
});
export type MindSessionDeletedPayload = z.infer<typeof mindSessionDeletedPayloadSchema>;

export const mindTurnCompletedPayloadSchema = z.object({
  timeline: z.array(mindMessageSchema).optional(),
  sessionId: nonEmptyString,
  turnId: nonEmptyString.optional(),
  status: mindTurnStatusSchema,
  text: z.string(),
  reasoning: z.string().optional(),
  error: z.string().optional(),
  message: mindMessageSchema.optional(),
});
export type MindTurnCompletedPayload = z.infer<typeof mindTurnCompletedPayloadSchema>;

export const mindTurnUnknownPayloadSchema = z.object({
  unknownTurn: mindUnknownTurnSchema,
});
export type MindTurnUnknownPayload = z.infer<typeof mindTurnUnknownPayloadSchema>;

export const mindProviderApiKeyStatusSchema = z.object({
  provider: nonEmptyString,
  configured: z.boolean(),
  maskedKey: nonEmptyString.optional(),
  source: mindSettingSourceSchema,
});
export type MindProviderApiKeyStatus = z.infer<typeof mindProviderApiKeyStatusSchema>;

export const mindSettingsSchema = z.object({
  displayName: nonEmptyString.optional(),
  model: z.string(),
  provider: z.string(),
  reasoningEffort: nonEmptyString.optional(),
  apiKeyConfigured: z.boolean(),
  apiKeyMasked: nonEmptyString.optional(),
  apiKeySource: mindSettingSourceSchema,
  providerKeys: z.array(mindProviderApiKeyStatusSchema),
  soulMarkdown: z.string(),
  managedProfile: nonEmptyString,
  managedLockedKeys: z.array(nonEmptyString),
  updatedAt: isoTimestamp,
});
export type MindSettings = z.infer<typeof mindSettingsSchema>;

export const mindSidecarHealthSchema = z.object({
  status: mindSidecarStatusSchema,
  pid: z.number().int().positive().optional(),
  instanceId: nonEmptyString.optional(),
  profileId: nonEmptyString.optional(),
  restartCount: nonNegativeInt,
  lastError: z.string().optional(),
});
export type MindSidecarHealth = z.infer<typeof mindSidecarHealthSchema>;

export const mindSettingsGetParamsSchema = z.object({
  includeProviderKeys: z.boolean().optional(),
});
export type MindSettingsGetParams = z.infer<typeof mindSettingsGetParamsSchema>;

export const mindSettingsGetResultSchema = z.object({
  settings: mindSettingsSchema,
  sidecar: mindSidecarHealthSchema,
});
export type MindSettingsGetResult = z.infer<typeof mindSettingsGetResultSchema>;

// Only these services have an unambiguous key slot on both current and legacy Hubs.
export const mindKeyProviders = [
  "anthropic",
  "openai",
  "openrouter",
  "google",
  "gemini",
  "nous",
  "xai",
  "mistral",
  "groq",
  "deepseek",
] as const;

export function mindKeyProvider(provider: string) {
  const name = provider.trim();
  if (!/^[a-zA-Z]+$/.test(name)) return undefined;
  const id = mindKeyProviders.find((item) => item === name.toLowerCase());
  return id === "gemini" ? "google" : id;
}

export const mindSettingsUpdateParamsSchema = z.object({
  displayName: z.string().optional(),
  model: nonEmptyString.optional(),
  provider: nonEmptyString.optional(),
  reasoningEffort: z.string().optional(),
  apiKey: z.string().optional(),
  apiKeyProvider: nonEmptyString.optional(),
  soulMarkdown: z.string().optional(),
});
export type MindSettingsUpdateParams = z.infer<typeof mindSettingsUpdateParamsSchema>;

export const mindSettingsUpdateResultSchema = z.object({
  settings: mindSettingsSchema,
});
export type MindSettingsUpdateResult = z.infer<typeof mindSettingsUpdateResultSchema>;

export const mindSidecarStatusResultSchema = z.object({
  sidecar: mindSidecarHealthSchema,
});
export type MindSidecarStatusResult = z.infer<typeof mindSidecarStatusResultSchema>;

// Explicit Hermes final-reply envelope. Never derive questions from prose.
const questionField = z.string().trim().min(1);
const mindQuestionSchema = z
  .object({
    id: questionField.refine((id) => id !== "__proto__"),
    question: questionField,
    header: z.string().default(""),
    options: z
      .array(
        z
          .object({
            label: questionField,
            description: z.string().default(""),
            value: questionField.optional(),
          })
          .transform((o) => ({ ...o, value: o.value ?? o.label })),
      )
      .default([]),
    multiSelect: z.boolean().default(false),
    required: z.boolean().default(true),
    allowCustom: z.boolean().default(true),
  })
  .refine(
    (q) =>
      (q.allowCustom || q.options.length > 0) &&
      new Set(q.options.map((o) => o.value ?? o.label)).size === q.options.length,
  );

export const mindQuestionGroupSchema = z.object({
  questions: z
    .array(mindQuestionSchema)
    .nonempty()
    .refine((qs) => new Set(qs.map((q) => q.id)).size === qs.length),
  dismissible: z.boolean().default(false),
});
