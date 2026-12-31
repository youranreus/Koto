import { z } from "zod";
import { dispatchProposalSchema, panicLockStateSchema } from "./dispatch.ts";
import {
  interactionModeSchema,
  mindDispatchMetadataSchema,
  resyncReasonSchema,
  runtimeModeSchema,
} from "./enums.ts";
import { eventFrameSchema } from "./frames.ts";
import { harnessIdSchema } from "./harness.ts";
import { jsonObjectSchema } from "./json.ts";
import { machineStateSchema, machineStatusSchema, projectSchema } from "./machine.ts";
import {
  codingSessionSchema,
  codingSessionStatusSchema,
  handoffBriefSchema,
  handoffWorkspaceSummarySchema,
  sessionDiffFileSummarySchema,
  sessionOriginSchema,
  sessionTurnSchema,
} from "./session.ts";
import { enrollRoleSchema } from "./uri.ts";
import { sessionCreateWorktreeSpecSchema } from "./worktree.ts";

const nonEmptyString = z.string().min(1);
const isoTimestamp = z.iso.datetime();
const nonNegativeInt = z.number().int().nonnegative();
const positiveInt = z.number().int().positive();

export const HUB_ENROLL_CODE_TTL_SECONDS = 600 as const;
export const HUB_ENROLL_CODE_MAX_TTL_SECONDS = 600 as const;
export const HUB_DRAIN_TIMEOUT_MS = 60_000 as const;
export const HUB_MACHINE_BACKFILL_MAX_EVENTS = 100 as const;
export const HUB_MACHINE_BACKFILL_MAX_BYTES = 1_048_576 as const;
export const HUB_PROXY_DEFAULT_TIMEOUT_MS = 15_000 as const;
export const HUB_PROXY_WORKTREE_TIMEOUT_MS = 60_000 as const;

export const HUB_STATUSES = ["ok", "draining", "degraded", "offline"] as const;
export const hubStatusSchema = z.enum(HUB_STATUSES);
export type HubStatus = z.infer<typeof hubStatusSchema>;

export const HUB_HEALTH_STATUSES = ["ok", "degraded"] as const;
export const hubHealthStatusSchema = z.enum(HUB_HEALTH_STATUSES);
export type HubHealthStatus = z.infer<typeof hubHealthStatusSchema>;

export const HUB_SUBSCRIBE_MODES = ["up_to_date", "incremental"] as const;
export const hubSubscribeModeSchema = z.enum(HUB_SUBSCRIBE_MODES);
export type HubSubscribeMode = z.infer<typeof hubSubscribeModeSchema>;

export const DEVICE_STATUSES = ["active", "revoked"] as const;
export const deviceStatusSchema = z.enum(DEVICE_STATUSES);
export type DeviceStatus = z.infer<typeof deviceStatusSchema>;

export const HUB_EVENT_TYPES = [
  "hub.status_changed",
  "device.enrolled",
  "device.revoked",
  "machine.connected",
  "machine.disconnected",
  "machine.status_changed",
  "machine.policy.updated",
  "project.registered",
  "project.updated",
  "project.removed",
  "session.created",
  "session.updated",
  "read.updated",
  "session.deleted",
  "sync.resync_required",
  "mind.session.created",
  "mind.session.updated",
  "mind.session.deleted",
  "mind.session.pins.updated",
  "mind.approval.updated",
  "mind.message.user",
  "mind.message.assistant",
  "mind.turn.started",
  "mind.turn.completed",
  "mind.turn.unknown",
  "mind.turn.resolved_unknown",
  "mind.settings.updated",
  "kanban.task.created",
  "kanban.task.updated",
  "kanban.task.deleted",
  "kanban.task.commented",
  "kanban.task.unblocked",
  "kanban.board.synced",
  "dispatch.proposal.created",
  "dispatch.proposal.resolved",
  "dispatch.proposal.expired",
  "dispatch.policy.updated",
  "panic.triggered",
  "panic.cleared",
] as const;
export const hubEventTypeSchema = z.enum(HUB_EVENT_TYPES);
export type HubEventType = z.infer<typeof hubEventTypeSchema>;

export const hubStateSchema = z.object({
  hubId: nonEmptyString,
  status: hubStatusSchema,
  epochId: nonEmptyString,
  hubSeq: nonNegativeInt,
  protocolVersion: positiveInt,
  connectedMachineCount: nonNegativeInt,
  connectedClientCount: nonNegativeInt,
  panicActive: z.boolean().optional(),
  panicReason: nonEmptyString.optional(),
  panicTriggeredAt: isoTimestamp.optional(),
  startedAt: isoTimestamp,
  version: nonEmptyString.optional(),
});
export type HubState = z.infer<typeof hubStateSchema>;

export const hubStatusResultSchema = z.object({
  hub: hubStateSchema,
});
export type HubStatusResult = z.infer<typeof hubStatusResultSchema>;

export const hubStatusChangedPayloadSchema = z.object({
  hub: hubStateSchema,
});
export type HubStatusChangedPayload = z.infer<typeof hubStatusChangedPayloadSchema>;

export const hubDeviceSummarySchema = z.object({
  deviceId: nonEmptyString,
  role: enrollRoleSchema,
  name: nonEmptyString,
  platform: nonEmptyString.optional(),
  arch: nonEmptyString.optional(),
  status: deviceStatusSchema,
  createdAt: isoTimestamp,
  lastSeenAt: isoTimestamp.optional(),
  revokedAt: isoTimestamp.optional(),
});
export type HubDeviceSummary = z.infer<typeof hubDeviceSummarySchema>;

export const hubDeviceEnrolledPayloadSchema = z.object({
  device: hubDeviceSummarySchema,
});
export type HubDeviceEnrolledPayload = z.infer<typeof hubDeviceEnrolledPayloadSchema>;

export const hubDirectorySnapshotSchema = z.object({
  epochId: nonEmptyString,
  hubSeq: nonNegativeInt,
  hub: hubStateSchema,
  machines: z.array(machineStateSchema),
  projects: z.array(projectSchema),
  sessions: z.array(codingSessionSchema).optional(),
  pendingDispatchProposals: z.array(dispatchProposalSchema).optional(),
  globalPanic: panicLockStateSchema.optional(),
  machinePanics: z.array(panicLockStateSchema).optional(),
  excludedMachineIds: z.array(nonEmptyString).optional(),
  generatedAt: isoTimestamp,
});
export type HubDirectorySnapshot = z.infer<typeof hubDirectorySnapshotSchema>;

export const hubEventsSubscribeParamsSchema = z.object({
  afterSeq: nonNegativeInt.optional(),
  epochId: nonEmptyString.optional(),
  excludeMachineIds: z.array(nonEmptyString).optional(),
});
export type HubEventsSubscribeParams = z.infer<typeof hubEventsSubscribeParamsSchema>;

export const hubSubscribeAckResultSchema = z.object({
  status: z.literal("subscribed"),
  mode: hubSubscribeModeSchema,
  epochId: nonEmptyString,
  hubSeq: nonNegativeInt,
  replayCount: nonNegativeInt.optional(),
  excludedMachineIds: z.array(nonEmptyString).optional(),
});
export type HubSubscribeAckResult = z.infer<typeof hubSubscribeAckResultSchema>;

export const hubResyncRequiredPayloadSchema = z.object({
  reason: resyncReasonSchema,
  expectedEpochId: nonEmptyString,
  requestedEpochId: nonEmptyString.optional(),
  latestHubSeq: nonNegativeInt,
  snapshot: hubDirectorySnapshotSchema,
});
export type HubResyncRequiredPayload = z.infer<typeof hubResyncRequiredPayloadSchema>;

export const hubEnrollRequestSchema = z.object({
  code: nonEmptyString,
  role: enrollRoleSchema,
  deviceName: nonEmptyString,
  deviceId: nonEmptyString.optional(),
  platform: nonEmptyString.optional(),
  arch: nonEmptyString.optional(),
});
export type HubEnrollRequest = z.infer<typeof hubEnrollRequestSchema>;

export const hubEnrollResponseSchema = z.object({
  deviceId: nonEmptyString,
  role: enrollRoleSchema,
  credential: nonEmptyString,
  hubId: nonEmptyString,
  epochId: nonEmptyString,
  hubUrl: nonEmptyString,
  wsUrl: nonEmptyString,
  enrolledAt: isoTimestamp,
});
export type HubEnrollResponse = z.infer<typeof hubEnrollResponseSchema>;

export const hubEnrollIssueMachineParamsSchema = z.object({
  role: enrollRoleSchema.optional(),
  label: nonEmptyString.optional(),
  ttlSeconds: positiveInt.optional(),
});
export type HubEnrollIssueMachineParams = z.infer<typeof hubEnrollIssueMachineParamsSchema>;

export const hubEnrollIssueMachineResultSchema = z.object({
  code: nonEmptyString,
  role: enrollRoleSchema,
  enrollUri: nonEmptyString,
  hubUrl: nonEmptyString,
  expiresAt: isoTimestamp,
  ttlSeconds: positiveInt,
  label: nonEmptyString.optional(),
});
export type HubEnrollIssueMachineResult = z.infer<typeof hubEnrollIssueMachineResultSchema>;

export const HUB_SYNC_BATCH_PRIORITIES = ["live", "backfill"] as const;
export const hubSyncBatchPrioritySchema = z.enum(HUB_SYNC_BATCH_PRIORITIES);
export type HubSyncBatchPriority = z.infer<typeof hubSyncBatchPrioritySchema>;

export const HUB_SEARCH_SCOPES = ["all", "transcript", "diff", "session"] as const;
export const hubSearchScopeSchema = z.enum(HUB_SEARCH_SCOPES);
export type HubSearchScope = z.infer<typeof hubSearchScopeSchema>;

export const HUB_SEARCH_HIT_KINDS = ["transcript", "diff", "session"] as const;
export const hubSearchHitKindSchema = z.enum(HUB_SEARCH_HIT_KINDS);
export type HubSearchHitKind = z.infer<typeof hubSearchHitKindSchema>;

export const hubSessionDiffSummaryRecordSchema = z.object({
  sessionId: nonEmptyString,
  machineId: nonEmptyString,
  projectId: nonEmptyString,
  diffHash: nonEmptyString,
  branch: nonEmptyString.optional(),
  files: z.array(sessionDiffFileSummarySchema),
  totalAdditions: nonNegativeInt,
  totalDeletions: nonNegativeInt,
  updatedAt: isoTimestamp,
});
export type HubSessionDiffSummaryRecord = z.infer<typeof hubSessionDiffSummaryRecordSchema>;

export const hubMachineSyncHelloParamsSchema = z.object({
  machine: machineStateSchema,
  epochId: nonEmptyString,
  machineSeq: nonNegativeInt,
  projects: z.array(projectSchema),
  sessions: z.array(codingSessionSchema),
  diffSummaries: z.array(hubSessionDiffSummaryRecordSchema).optional(),
});
export type HubMachineSyncHelloParams = z.infer<typeof hubMachineSyncHelloParamsSchema>;

export const hubMachineSyncHelloResultSchema = z.object({
  hubEpochId: nonEmptyString,
  hubSeq: nonNegativeInt,
  machineEpochId: nonEmptyString,
  ackedMachineSeq: nonNegativeInt,
  ackedSessionSeqs: z.record(z.string(), nonNegativeInt),
  needsFullBackfill: z.boolean(),
});
export type HubMachineSyncHelloResult = z.infer<typeof hubMachineSyncHelloResultSchema>;

export const hubMachineSyncBatchParamsSchema = z.object({
  machineId: nonEmptyString,
  epochId: nonEmptyString,
  priority: hubSyncBatchPrioritySchema,
  batchId: nonEmptyString,
  machine: machineStateSchema.optional(),
  events: z.array(eventFrameSchema).max(HUB_MACHINE_BACKFILL_MAX_EVENTS),
  projects: z.array(projectSchema).optional(),
  sessions: z.array(codingSessionSchema).optional(),
});
export type HubMachineSyncBatchParams = z.infer<typeof hubMachineSyncBatchParamsSchema>;

export const hubMachineSyncBatchResultSchema = z.object({
  acceptedCount: nonNegativeInt,
  duplicateCount: nonNegativeInt,
  ackedMachineSeq: nonNegativeInt,
  ackedSessionSeqs: z.record(z.string(), nonNegativeInt),
  hubEpochId: nonEmptyString,
  hubSeq: nonNegativeInt,
});
export type HubMachineSyncBatchResult = z.infer<typeof hubMachineSyncBatchResultSchema>;

export const hubMachinesListParamsSchema = z.object({
  excludeMachineIds: z.array(nonEmptyString).optional(),
  status: machineStatusSchema.optional(),
});
export type HubMachinesListParams = z.infer<typeof hubMachinesListParamsSchema>;

export const hubMachinesListResultSchema = z.object({
  machines: z.array(machineStateSchema),
  epochId: nonEmptyString,
  hubSeq: nonNegativeInt,
});
export type HubMachinesListResult = z.infer<typeof hubMachinesListResultSchema>;

export const hubRepoGroupSchema = z.object({
  repoIdentity: nonEmptyString,
  projects: z.array(projectSchema),
  machineIds: z.array(nonEmptyString),
});
export type HubRepoGroup = z.infer<typeof hubRepoGroupSchema>;

export const hubProjectsListParamsSchema = z.object({
  machineId: nonEmptyString.optional(),
  repoIdentity: nonEmptyString.optional(),
  excludeMachineIds: z.array(nonEmptyString).optional(),
});
export type HubProjectsListParams = z.infer<typeof hubProjectsListParamsSchema>;

export const hubProjectsListResultSchema = z.object({
  projects: z.array(projectSchema),
  repoGroups: z.array(hubRepoGroupSchema),
  epochId: nonEmptyString,
  hubSeq: nonNegativeInt,
});
export type HubProjectsListResult = z.infer<typeof hubProjectsListResultSchema>;

export const hubSessionsListParamsSchema = z.object({
  machineId: nonEmptyString.optional(),
  projectId: nonEmptyString.optional(),
  repoIdentity: nonEmptyString.optional(),
  status: codingSessionStatusSchema.optional(),
  excludeMachineIds: z.array(nonEmptyString).optional(),
  limit: z.number().int().min(1).max(200).optional(),
  offset: nonNegativeInt.optional(),
});
export type HubSessionsListParams = z.infer<typeof hubSessionsListParamsSchema>;

export const hubSessionsListResultSchema = z.object({
  sessions: z.array(codingSessionSchema),
  totalCount: nonNegativeInt,
  epochId: nonEmptyString,
  hubSeq: nonNegativeInt,
});
export type HubSessionsListResult = z.infer<typeof hubSessionsListResultSchema>;

export const hubSearchParamsSchema = z.object({
  query: nonEmptyString,
  machineId: nonEmptyString.optional(),
  projectId: nonEmptyString.optional(),
  repoIdentity: nonEmptyString.optional(),
  sessionId: nonEmptyString.optional(),
  status: codingSessionStatusSchema.optional(),
  scope: hubSearchScopeSchema.optional(),
  limit: z.number().int().min(1).max(100).optional(),
  offset: nonNegativeInt.optional(),
});
export type HubSearchParams = z.infer<typeof hubSearchParamsSchema>;

export const hubSearchHitSchema = z.object({
  kind: hubSearchHitKindSchema,
  machineId: nonEmptyString,
  projectId: nonEmptyString,
  sessionId: nonEmptyString,
  uri: nonEmptyString,
  sessionTitle: nonEmptyString,
  repoIdentity: nonEmptyString.optional(),
  sessionSeq: nonNegativeInt.optional(),
  eventType: nonEmptyString.optional(),
  diffHash: nonEmptyString.optional(),
  snippet: z.string(),
  timestamp: isoTimestamp,
  rank: z.number(),
});
export type HubSearchHit = z.infer<typeof hubSearchHitSchema>;

export const hubSearchResultSchema = z.object({
  query: nonEmptyString,
  hits: z.array(hubSearchHitSchema),
  totalCount: nonNegativeInt,
  hasMore: z.boolean(),
  epochId: nonEmptyString,
});
export type HubSearchResult = z.infer<typeof hubSearchResultSchema>;

export const hubTranscriptEntrySchema = z.object({
  sessionId: nonEmptyString,
  machineId: nonEmptyString,
  sessionSeq: nonNegativeInt,
  epochId: nonEmptyString,
  event: nonEmptyString,
  turnId: nonEmptyString.optional(),
  role: nonEmptyString.optional(),
  text: z.string().optional(),
  payload: jsonObjectSchema,
  timestamp: isoTimestamp,
});
export type HubTranscriptEntry = z.infer<typeof hubTranscriptEntrySchema>;

export const hubSessionTranscriptParamsSchema = z.object({
  sessionId: nonEmptyString,
  machineId: nonEmptyString.optional(),
  afterSeq: nonNegativeInt.optional(),
  beforeSeq: positiveInt.optional(),
  limit: z.number().int().min(1).max(200).optional(),
  offset: nonNegativeInt.optional(),
});
export type HubSessionTranscriptParams = z.infer<typeof hubSessionTranscriptParamsSchema>;

export const hubSessionTranscriptResultSchema = z.object({
  sessionId: nonEmptyString,
  machineId: nonEmptyString,
  entries: z.array(hubTranscriptEntrySchema),
  totalCount: nonNegativeInt,
  hasMore: z.boolean(),
  nextAfterSeq: nonNegativeInt.optional(),
});
export type HubSessionTranscriptResult = z.infer<typeof hubSessionTranscriptResultSchema>;

export const hubSessionDiffSummaryParamsSchema = z.object({
  sessionId: nonEmptyString,
  machineId: nonEmptyString.optional(),
});
export type HubSessionDiffSummaryParams = z.infer<typeof hubSessionDiffSummaryParamsSchema>;

export const hubSessionDiffSummaryResultSchema = z.object({
  summary: hubSessionDiffSummaryRecordSchema.optional(),
  machineStatus: machineStatusSchema,
  stale: z.boolean(),
});
export type HubSessionDiffSummaryResult = z.infer<typeof hubSessionDiffSummaryResultSchema>;

export const hubMachineProxyParamsSchema = z.object({
  machineId: nonEmptyString,
  method: nonEmptyString,
  params: jsonObjectSchema.optional(),
});
export type HubMachineProxyParams = z.infer<typeof hubMachineProxyParamsSchema>;

export const hubSessionHandoffPreviewParamsSchema = z.object({
  targetMachineId: nonEmptyString.optional(),
  targetProjectId: nonEmptyString.optional(),
  targetHarnessId: harnessIdSchema.optional(),
  createWorktree: sessionCreateWorktreeSpecSchema.optional(),
  useMainWorkspace: z.boolean().optional(),
  note: z.string().optional(),
  sourceSessionId: nonEmptyString,
  sourceMachineId: nonEmptyString.optional(),
});
export type HubSessionHandoffPreviewParams = z.infer<typeof hubSessionHandoffPreviewParamsSchema>;

export const hubSessionHandoffPreviewResultSchema = z.object({
  renderedPrompt: nonEmptyString.optional(),
  sourceSession: codingSessionSchema,
  sourceMachine: machineStateSchema,
  sourceProject: projectSchema.optional(),
  sourceMachineOnline: z.boolean(),
  workspaceVerified: z.boolean(),
  workspace: handoffWorkspaceSummarySchema,
  hasUncommittedChanges: z.boolean(),
  hasUnpushedCommits: z.boolean(),
  warnings: z.array(nonEmptyString),
  recommendedTargetProjects: z.array(projectSchema),
  generatedAt: isoTimestamp,
});
export type HubSessionHandoffPreviewResult = z.infer<typeof hubSessionHandoffPreviewResultSchema>;

export const hubSessionHandoffParamsSchema = z.object({
  expectedPrompt: nonEmptyString.optional(),
  sourceSessionId: nonEmptyString,
  sourceMachineId: nonEmptyString.optional(),
  targetMachineId: nonEmptyString,
  targetProjectId: nonEmptyString,
  targetHarnessId: harnessIdSchema,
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
export type HubSessionHandoffParams = z.infer<typeof hubSessionHandoffParamsSchema>;

export const hubSessionHandoffResultSchema = z.object({
  session: codingSessionSchema,
  brief: handoffBriefSchema,
  turn: sessionTurnSchema.optional(),
  sourceMachineOnline: z.boolean(),
  workspaceVerified: z.boolean(),
  warnings: z.array(nonEmptyString),
  hubEpochId: nonEmptyString,
  hubSeq: nonNegativeInt,
});
export type HubSessionHandoffResult = z.infer<typeof hubSessionHandoffResultSchema>;
