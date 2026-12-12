import { z } from "zod";
import {
  authorizationLevelSchema,
  DISPATCH_AUTHORIZATION_MODES,
  type DispatchAuthorizationMode,
  dispatchAuthorizationModeSchema,
  interactionModeSchema,
  type MindDispatchMetadata,
  mindDispatchMetadataSchema,
  RPC_ACTOR_KINDS,
  type RpcActorKind,
  rpcActorKindSchema,
  runtimeModeSchema,
} from "./enums.ts";
import { harnessIdSchema } from "./harness.ts";
import { jsonObjectSchema } from "./json.ts";
import { machineStateSchema, machineStatusSchema, projectSchema } from "./machine.ts";
import { codingSessionSchema, sessionTurnSchema } from "./session.ts";
import { sessionCreateWorktreeSpecSchema } from "./worktree.ts";

export {
  DISPATCH_AUTHORIZATION_MODES,
  type DispatchAuthorizationMode,
  dispatchAuthorizationModeSchema,
  type MindDispatchMetadata,
  mindDispatchMetadataSchema,
  RPC_ACTOR_KINDS,
  type RpcActorKind,
  rpcActorKindSchema,
};

const nonEmptyString = z.string().min(1);
const isoTimestamp = z.iso.datetime();
const nonNegativeInt = z.number().int().nonnegative();
const positiveInt = z.number().int().positive();

export const DISPATCH_PROPOSAL_DEFAULT_TTL_SECONDS = 900 as const; // 15 minutes per ADR-0005
export const DISPATCH_PROPOSAL_DEFAULT_TTL_MS = 900_000 as const;
export const AUTO_DISPATCH_MAX_PER_MIND_TURN = 3 as const;

export const DISPATCH_PROPOSAL_STATUSES = [
  "pending",
  "approved",
  "rejected",
  "expired",
  "cancelled",
] as const;
export const dispatchProposalStatusSchema = z.enum(DISPATCH_PROPOSAL_STATUSES);
export type DispatchProposalStatus = z.infer<typeof dispatchProposalStatusSchema>;

export const DISPATCH_PROPOSAL_ACTIONS = [
  "create_coding_session",
  "continue_coding_session",
  "handoff_coding_session",
  "interrupt_coding_session",
] as const;
export const dispatchProposalActionSchema = z.enum(DISPATCH_PROPOSAL_ACTIONS);
export type DispatchProposalAction = z.infer<typeof dispatchProposalActionSchema>;

export const DISPATCH_PROPOSAL_DECISIONS = ["approve", "reject"] as const;
export const dispatchProposalDecisionSchema = z.enum(DISPATCH_PROPOSAL_DECISIONS);
export type DispatchProposalDecision = z.infer<typeof dispatchProposalDecisionSchema>;

export const DISPATCH_WORKSPACE_TARGETS = ["main", "new_worktree", "existing_worktree"] as const;
export const dispatchWorkspaceTargetSchema = z.enum(DISPATCH_WORKSPACE_TARGETS);
export type DispatchWorkspaceTarget = z.infer<typeof dispatchWorkspaceTargetSchema>;

export const MIND_DISPATCH_OUTCOME_STATUSES = [
  "pending_approval",
  "dispatched",
  "rejected",
] as const;
export const mindDispatchOutcomeStatusSchema = z.enum(MIND_DISPATCH_OUTCOME_STATUSES);
export type MindDispatchOutcomeStatus = z.infer<typeof mindDispatchOutcomeStatusSchema>;

export const DISPATCH_EVENT_TYPES = [
  "dispatch.proposal.created",
  "dispatch.proposal.resolved",
  "dispatch.proposal.expired",
  "dispatch.policy.updated",
  "panic.triggered",
  "panic.cleared",
] as const;
export const dispatchEventTypeSchema = z.enum(DISPATCH_EVENT_TYPES);
export type DispatchEventType = z.infer<typeof dispatchEventTypeSchema>;

export const dispatchProposalWorkspaceSchema = z.object({
  target: dispatchWorkspaceTargetSchema,
  branch: nonEmptyString.optional(),
  dirty: z.boolean().optional(),
  changedFilesCount: nonNegativeInt.optional(),
  worktreeId: nonEmptyString.optional(),
  createWorktree: sessionCreateWorktreeSpecSchema.optional(),
  useMainWorkspace: z.boolean().optional(),
});
export type DispatchProposalWorkspace = z.infer<typeof dispatchProposalWorkspaceSchema>;

export const dispatchProposalSchema = z.object({
  proposalId: nonEmptyString,
  status: dispatchProposalStatusSchema,
  action: dispatchProposalActionSchema,
  sourceMindSessionId: nonEmptyString,
  sourceMindTurnId: nonEmptyString.optional(),
  targetMachineId: nonEmptyString,
  targetMachineName: nonEmptyString,
  targetProjectId: nonEmptyString,
  targetProjectName: nonEmptyString,
  targetSessionId: nonEmptyString.optional(),
  turnId: nonEmptyString.optional(),
  sourceSessionId: nonEmptyString.optional(),
  sourceMachineId: nonEmptyString.optional(),
  targetHarnessId: harnessIdSchema.optional(),
  autoStartTurn: z.boolean().optional(),
  title: nonEmptyString.optional(),
  prompt: z.string(),
  editedPrompt: z.string().optional(),
  workspace: dispatchProposalWorkspaceSchema,
  requestedRuntimeMode: runtimeModeSchema,
  requestedInteractionMode: interactionModeSchema,
  mindMaxRuntimeMode: runtimeModeSchema,
  approvedRuntimeMode: runtimeModeSchema.optional(),
  approvedInteractionMode: interactionModeSchema.optional(),
  model: nonEmptyString.optional(),
  thinkingLevel: nonEmptyString.optional(),
  reason: nonEmptyString.optional(),
  ttlSeconds: positiveInt,
  createdAt: isoTimestamp,
  expiresAt: isoTimestamp,
  resolvedAt: isoTimestamp.optional(),
  resolvedByDeviceId: nonEmptyString.optional(),
  resolvedByClientActionId: nonEmptyString.optional(),
  resolutionReason: nonEmptyString.optional(),
  dispatchedSessionId: nonEmptyString.optional(),
  dispatchedTurnId: nonEmptyString.optional(),
  updatedAt: isoTimestamp,
});
export type DispatchProposal = z.infer<typeof dispatchProposalSchema>;

// Dispatch Proposal Query / Snapshot / Atomic CAS Respond RPCs

export const dispatchProposalListParamsSchema = z.object({
  status: dispatchProposalStatusSchema.optional(),
  machineId: nonEmptyString.optional(),
  projectId: nonEmptyString.optional(),
  sourceMindSessionId: nonEmptyString.optional(),
  limit: z.number().int().min(1).max(200).optional(),
  offset: nonNegativeInt.optional(),
});
export type DispatchProposalListParams = z.infer<typeof dispatchProposalListParamsSchema>;

export const dispatchProposalListResultSchema = z.object({
  proposals: z.array(dispatchProposalSchema),
  pendingCount: nonNegativeInt,
  totalCount: nonNegativeInt,
  epochId: nonEmptyString,
  hubSeq: nonNegativeInt,
});
export type DispatchProposalListResult = z.infer<typeof dispatchProposalListResultSchema>;

export const dispatchProposalGetParamsSchema = z.object({
  proposalId: nonEmptyString,
});
export type DispatchProposalGetParams = z.infer<typeof dispatchProposalGetParamsSchema>;

export const dispatchProposalGetResultSchema = z.object({
  proposal: dispatchProposalSchema,
  targetMachineStatus: machineStatusSchema,
  epochId: nonEmptyString,
  hubSeq: nonNegativeInt,
});
export type DispatchProposalGetResult = z.infer<typeof dispatchProposalGetResultSchema>;

export const dispatchProposalRespondParamsSchema = z.object({
  proposalId: nonEmptyString,
  decision: dispatchProposalDecisionSchema,
  prompt: z.string().optional(),
  runtimeMode: runtimeModeSchema.optional(),
  interactionMode: interactionModeSchema.optional(),
  model: nonEmptyString.optional(),
  thinkingLevel: nonEmptyString.optional(),
  reason: nonEmptyString.optional(),
});
export type DispatchProposalRespondParams = z.infer<typeof dispatchProposalRespondParamsSchema>;

export const dispatchProposalRespondResultSchema = z.object({
  proposal: dispatchProposalSchema,
  dispatched: z.boolean(),
  session: codingSessionSchema.optional(),
  turn: sessionTurnSchema.optional(),
  cancelled: z.boolean().optional(),
  epochId: nonEmptyString,
  hubSeq: nonNegativeInt,
});
export type DispatchProposalRespondResult = z.infer<typeof dispatchProposalRespondResultSchema>;

// Machine & Project Policy Tightening RPCs (strictly <= localCeiling / mindMaxRuntimeMode)

export const machinePolicyUpdateParamsSchema = z.object({
  machineId: nonEmptyString.optional(),
  authorizationLevel: authorizationLevelSchema.optional(),
  mindMaxRuntimeMode: runtimeModeSchema.optional(),
});
export type MachinePolicyUpdateParams = z.infer<typeof machinePolicyUpdateParamsSchema>;

export const machinePolicyUpdateResultSchema = z.object({
  machineId: nonEmptyString,
  localCeiling: authorizationLevelSchema,
  effectiveAuthorizationLevel: authorizationLevelSchema,
  mindMaxRuntimeMode: runtimeModeSchema,
  effectiveMindMaxRuntimeMode: runtimeModeSchema,
  machine: machineStateSchema.optional(),
  epochId: nonEmptyString,
  seq: nonNegativeInt,
});
export type MachinePolicyUpdateResult = z.infer<typeof machinePolicyUpdateResultSchema>;

export const projectPolicyUpdateParamsSchema = z.object({
  machineId: nonEmptyString.optional(),
  projectId: nonEmptyString,
  authorizationLevel: authorizationLevelSchema.optional(),
  mindMaxRuntimeMode: runtimeModeSchema.optional(),
  maxRuntimeMode: runtimeModeSchema.optional(),
  allowMainWorkspaceDispatch: z.boolean().optional(),
});
export type ProjectPolicyUpdateParams = z.infer<typeof projectPolicyUpdateParamsSchema>;

export const projectPolicyUpdateResultSchema = z.object({
  machineId: nonEmptyString,
  projectId: nonEmptyString,
  localCeiling: authorizationLevelSchema,
  effectiveAuthorizationLevel: authorizationLevelSchema,
  effectiveMindMaxRuntimeMode: runtimeModeSchema,
  project: projectSchema,
  epochId: nonEmptyString,
  seq: nonNegativeInt,
});
export type ProjectPolicyUpdateResult = z.infer<typeof projectPolicyUpdateResultSchema>;

// Global Hub Event Payloads

export const dispatchProposalCreatedPayloadSchema = z.object({
  proposal: dispatchProposalSchema,
});
export type DispatchProposalCreatedPayload = z.infer<typeof dispatchProposalCreatedPayloadSchema>;

export const dispatchProposalResolvedPayloadSchema = z.object({
  proposal: dispatchProposalSchema,
});
export type DispatchProposalResolvedPayload = z.infer<typeof dispatchProposalResolvedPayloadSchema>;

export const dispatchProposalExpiredPayloadSchema = z.object({
  proposal: dispatchProposalSchema,
});
export type DispatchProposalExpiredPayload = z.infer<typeof dispatchProposalExpiredPayloadSchema>;

export const dispatchPolicyUpdatedPayloadSchema = z.object({
  machineId: nonEmptyString,
  projectId: nonEmptyString.optional(),
  localCeiling: authorizationLevelSchema,
  effectiveAuthorizationLevel: authorizationLevelSchema,
  effectiveMindMaxRuntimeMode: runtimeModeSchema,
  machine: machineStateSchema.optional(),
  project: projectSchema.optional(),
  updatedAt: isoTimestamp,
});
export type DispatchPolicyUpdatedPayload = z.infer<typeof dispatchPolicyUpdatedPayloadSchema>;

// Two-Level Emergency Kill Switch (Global / Machine Panic Stop + Offline CLI)

export const PANIC_SCOPES = ["global", "machine"] as const;
export const panicScopeSchema = z.enum(PANIC_SCOPES);
export type PanicScope = z.infer<typeof panicScopeSchema>;

export const PANIC_SOURCES = ["hub_rpc", "machine_cli", "machine_rpc", "hub_sync"] as const;
export const panicSourceSchema = z.enum(PANIC_SOURCES);
export type PanicSource = z.infer<typeof panicSourceSchema>;

export const panicLockStateSchema = z.object({
  active: z.boolean(),
  scope: panicScopeSchema,
  machineId: nonEmptyString.optional(),
  reason: nonEmptyString.optional(),
  triggeredBy: nonEmptyString.optional(),
  source: panicSourceSchema.optional(),
  triggeredAt: isoTimestamp.optional(),
  clearedAt: isoTimestamp.optional(),
  clearedBy: nonEmptyString.optional(),
});
export type PanicLockState = z.infer<typeof panicLockStateSchema>;

export const panicMachineInterruptionSummarySchema = z.object({
  machineId: nonEmptyString,
  reachable: z.boolean(),
  locked: z.boolean(),
  interruptedSessionIds: z.array(nonEmptyString),
  skippedHumanSessionIds: z.array(nonEmptyString).optional(),
  error: nonEmptyString.optional(),
});
export type PanicMachineInterruptionSummary = z.infer<typeof panicMachineInterruptionSummarySchema>;

export const panicTriggerParamsSchema = z.object({
  scope: panicScopeSchema.optional(),
  machineId: nonEmptyString.optional(),
  reason: nonEmptyString.optional(),
  source: panicSourceSchema.optional(),
});
export type PanicTriggerParams = z.infer<typeof panicTriggerParamsSchema>;

export const panicTriggerResultSchema = z.object({
  panic: panicLockStateSchema,
  cancelledProposalIds: z.array(nonEmptyString),
  interruptedSessionIds: z.array(nonEmptyString),
  machineResults: z.array(panicMachineInterruptionSummarySchema),
  machine: machineStateSchema.optional(),
  epochId: nonEmptyString,
  seq: nonNegativeInt,
});
export type PanicTriggerResult = z.infer<typeof panicTriggerResultSchema>;

export const panicStatusParamsSchema = z.object({
  machineId: nonEmptyString.optional(),
});
export type PanicStatusParams = z.infer<typeof panicStatusParamsSchema>;

export const panicStatusResultSchema = z.object({
  global: panicLockStateSchema,
  machines: z.array(panicLockStateSchema),
  epochId: nonEmptyString,
  seq: nonNegativeInt,
});
export type PanicStatusResult = z.infer<typeof panicStatusResultSchema>;

export const panicClearParamsSchema = z.object({
  scope: panicScopeSchema.optional(),
  machineId: nonEmptyString.optional(),
  reason: nonEmptyString.optional(),
  source: panicSourceSchema.optional(),
});
export type PanicClearParams = z.infer<typeof panicClearParamsSchema>;

export const panicClearResultSchema = z.object({
  panic: panicLockStateSchema,
  machineResults: z.array(panicMachineInterruptionSummarySchema),
  machine: machineStateSchema.optional(),
  epochId: nonEmptyString,
  seq: nonNegativeInt,
});
export type PanicClearResult = z.infer<typeof panicClearResultSchema>;

export const panicTriggeredPayloadSchema = z.object({
  panic: panicLockStateSchema,
  cancelledProposalIds: z.array(nonEmptyString),
  interruptedSessionIds: z.array(nonEmptyString),
  machineResults: z.array(panicMachineInterruptionSummarySchema).optional(),
  machine: machineStateSchema.optional(),
  timestamp: isoTimestamp,
});
export type PanicTriggeredPayload = z.infer<typeof panicTriggeredPayloadSchema>;

export const panicClearedPayloadSchema = z.object({
  panic: panicLockStateSchema,
  machineResults: z.array(panicMachineInterruptionSummarySchema).optional(),
  machine: machineStateSchema.optional(),
  timestamp: isoTimestamp,
});
export type PanicClearedPayload = z.infer<typeof panicClearedPayloadSchema>;

// Dual-Side Append-Only Audit Log Schema

export const AUDIT_SIDES = ["hub", "machine"] as const;
export const auditSideSchema = z.enum(AUDIT_SIDES);
export type AuditSide = z.infer<typeof auditSideSchema>;

export const AUDIT_OUTCOMES = [
  "allowed",
  "pending_approval",
  "approved",
  "rejected",
  "denied",
  "expired",
  "cancelled",
  "failed",
] as const;
export const auditOutcomeSchema = z.enum(AUDIT_OUTCOMES);
export type AuditOutcome = z.infer<typeof auditOutcomeSchema>;

export const AUDIT_EVENT_TYPES = [
  "dispatch.requested",
  "dispatch.proposal.created",
  "dispatch.proposal.approved",
  "dispatch.proposal.rejected",
  "dispatch.proposal.expired",
  "dispatch.proposal.cancelled",
  "dispatch.guardrail.downgraded",
  "dispatch.executed",
  "dispatch.denied",
  "policy.updated",
  "policy.denied",
  "source_read.allowed",
  "source_read.denied",
  "runtime_request.proxy_denied",
  "remote_pty.denied",
  "panic.triggered",
  "panic.cleared",
  "panic.session_interrupted",
] as const;
export const auditEventTypeSchema = z.enum(AUDIT_EVENT_TYPES);
export type AuditEventType = z.infer<typeof auditEventTypeSchema>;

export const auditLogEntrySchema = z.object({
  seq: positiveInt,
  side: auditSideSchema,
  eventType: auditEventTypeSchema,
  outcome: auditOutcomeSchema,
  timestamp: isoTimestamp,
  machineId: nonEmptyString.optional(),
  projectId: nonEmptyString.optional(),
  sessionId: nonEmptyString.optional(),
  proposalId: nonEmptyString.optional(),
  sourceMindSessionId: nonEmptyString.optional(),
  actor: rpcActorKindSchema.optional(),
  deviceId: nonEmptyString.optional(),
  clientActionId: nonEmptyString.optional(),
  method: nonEmptyString.optional(),
  action: nonEmptyString.optional(),
  requestedRuntimeMode: runtimeModeSchema.optional(),
  effectiveAuthorizationLevel: authorizationLevelSchema.optional(),
  localCeiling: authorizationLevelSchema.optional(),
  reason: nonEmptyString.optional(),
  details: jsonObjectSchema.optional(),
  prevHash: nonEmptyString,
  entryHash: nonEmptyString,
});
export type AuditLogEntry = z.infer<typeof auditLogEntrySchema>;
