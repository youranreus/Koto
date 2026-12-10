import { z } from "zod";

const nonEmptyString = z.string().min(1);
const isoTimestamp = z.iso.datetime();
const nonNegativeInt = z.number().int().nonnegative();
const positiveInt = z.number().int().positive();

export const AUTHORIZATION_LEVELS = [
  "context-only",
  "read-only",
  "approve-required",
  "auto-dispatch",
] as const;
export const authorizationLevelSchema = z.enum(AUTHORIZATION_LEVELS);
export type AuthorizationLevel = z.infer<typeof authorizationLevelSchema>;

export const RUNTIME_MODES = [
  "approval-required",
  "auto-accept-edits",
  "auto",
  "full-access",
] as const;
export const runtimeModeSchema = z.enum(RUNTIME_MODES);
export type RuntimeMode = z.infer<typeof runtimeModeSchema>;

export const MACHINE_STATUSES = ["online", "draining", "degraded", "offline"] as const;
export const machineStatusSchema = z.enum(MACHINE_STATUSES);
export type MachineStatus = z.infer<typeof machineStatusSchema>;

export const RESYNC_REASONS = [
  "initial_sync",
  "epoch_mismatch",
  "lag_exceeded",
  "cursor_ahead",
  "history_pruned",
] as const;
export const resyncReasonSchema = z.enum(RESYNC_REASONS);
export type ResyncReason = z.infer<typeof resyncReasonSchema>;

export const MACHINE_EVENT_TYPES = [
  "project.registered",
  "project.removed",
  "machine.status_changed",
  "sync.resync_required",
] as const;
export const machineEventTypeSchema = z.enum(MACHINE_EVENT_TYPES);
export type MachineEventType = z.infer<typeof machineEventTypeSchema>;

export const machineStateSchema = z.object({
  machineId: nonEmptyString,
  name: nonEmptyString,
  platform: nonEmptyString,
  arch: nonEmptyString,
  status: machineStatusSchema,
  epochId: nonEmptyString,
  machineSeq: nonNegativeInt,
  localCeiling: authorizationLevelSchema,
  maxRuntimeMode: runtimeModeSchema,
  mindMaxRuntimeMode: runtimeModeSchema,
  allowRemoteTerminal: z.boolean(),
  startedAt: isoTimestamp,
  version: nonEmptyString.optional(),
});
export type MachineState = z.infer<typeof machineStateSchema>;

export const projectSchema = z.object({
  projectId: nonEmptyString,
  machineId: nonEmptyString,
  rootPath: nonEmptyString,
  name: nonEmptyString,
  repoIdentity: nonEmptyString.optional(),
  defaultBranch: nonEmptyString.optional(),
  createdAt: isoTimestamp,
  updatedAt: isoTimestamp,
});
export type Project = z.infer<typeof projectSchema>;

export const machineDirectorySnapshotSchema = z.object({
  epochId: nonEmptyString,
  machineSeq: nonNegativeInt,
  machine: machineStateSchema,
  projects: z.array(projectSchema),
  generatedAt: isoTimestamp,
});
export type MachineDirectorySnapshot = z.infer<typeof machineDirectorySnapshotSchema>;

export const resyncRequiredPayloadSchema = z.object({
  reason: resyncReasonSchema,
  expectedEpochId: nonEmptyString,
  requestedEpochId: nonEmptyString.optional(),
  latestMachineSeq: nonNegativeInt,
  snapshot: machineDirectorySnapshotSchema,
});
export type ResyncRequiredPayload = z.infer<typeof resyncRequiredPayloadSchema>;

export const daemonDiscoveryInfoSchema = z.object({
  ownerId: nonEmptyString,
  machineId: nonEmptyString,
  pid: positiveInt,
  host: nonEmptyString,
  port: positiveInt,
  wsUrl: nonEmptyString,
  loopbackToken: nonEmptyString,
  epochId: nonEmptyString,
  protocolVersion: positiveInt,
  startedAt: isoTimestamp,
});
export type DaemonDiscoveryInfo = z.infer<typeof daemonDiscoveryInfoSchema>;

export const projectRegisteredPayloadSchema = z.object({
  project: projectSchema,
});
export type ProjectRegisteredPayload = z.infer<typeof projectRegisteredPayloadSchema>;

export const projectRemovedPayloadSchema = z.object({
  projectId: nonEmptyString,
  machineId: nonEmptyString,
  rootPath: nonEmptyString,
});
export type ProjectRemovedPayload = z.infer<typeof projectRemovedPayloadSchema>;

export const machineStatusChangedPayloadSchema = z.object({
  machine: machineStateSchema,
});
export type MachineStatusChangedPayload = z.infer<typeof machineStatusChangedPayloadSchema>;

export const projectRegisterParamsSchema = z.object({
  rootPath: nonEmptyString,
  name: nonEmptyString.optional(),
});
export type ProjectRegisterParams = z.infer<typeof projectRegisterParamsSchema>;

export const projectRegisterResultSchema = z.object({
  project: projectSchema,
  epochId: nonEmptyString,
  machineSeq: nonNegativeInt,
});
export type ProjectRegisterResult = z.infer<typeof projectRegisterResultSchema>;

export const projectListResultSchema = z.object({
  projects: z.array(projectSchema),
  epochId: nonEmptyString,
  machineSeq: nonNegativeInt,
});
export type ProjectListResult = z.infer<typeof projectListResultSchema>;

export const projectRemoveParamsSchema = z.object({
  projectId: nonEmptyString,
});
export type ProjectRemoveParams = z.infer<typeof projectRemoveParamsSchema>;

export const projectRemoveResultSchema = z.object({
  projectId: nonEmptyString,
  removed: z.boolean(),
  epochId: nonEmptyString,
  machineSeq: nonNegativeInt,
});
export type ProjectRemoveResult = z.infer<typeof projectRemoveResultSchema>;

export const machineStatusResultSchema = z.object({
  machine: machineStateSchema,
});
export type MachineStatusResult = z.infer<typeof machineStatusResultSchema>;

export const machineConfigViewSchema = z.object({
  name: nonEmptyString,
  localCeiling: authorizationLevelSchema,
  maxRuntimeMode: runtimeModeSchema,
  mindMaxRuntimeMode: runtimeModeSchema,
  allowRemoteTerminal: z.boolean(),
});
export type MachineConfigView = z.infer<typeof machineConfigViewSchema>;

export const machineConfigGetResultSchema = z.object({
  config: machineConfigViewSchema,
});
export type MachineConfigGetResult = z.infer<typeof machineConfigGetResultSchema>;

export const machineConfigUpdateParamsSchema = z.object({
  name: nonEmptyString.optional(),
});
export type MachineConfigUpdateParams = z.infer<typeof machineConfigUpdateParamsSchema>;

export const machineConfigUpdateResultSchema = z.object({
  config: machineConfigViewSchema,
});
export type MachineConfigUpdateResult = z.infer<typeof machineConfigUpdateResultSchema>;

export const MACHINE_SUBSCRIBE_MODES = ["up_to_date", "incremental"] as const;
export const machineSubscribeModeSchema = z.enum(MACHINE_SUBSCRIBE_MODES);
export type MachineSubscribeMode = z.infer<typeof machineSubscribeModeSchema>;

export const machineSubscribeAckResultSchema = z.object({
  status: z.literal("subscribed"),
  mode: machineSubscribeModeSchema,
  epochId: nonEmptyString,
  machineSeq: nonNegativeInt,
  replayCount: nonNegativeInt.optional(),
});
export type MachineSubscribeAckResult = z.infer<typeof machineSubscribeAckResultSchema>;
