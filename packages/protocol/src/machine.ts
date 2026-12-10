import { z } from "zod";
import {
  AUTHORIZATION_LEVELS,
  type AuthorizationLevel,
  authorizationLevelSchema,
  MACHINE_SUBSCRIBE_MODES,
  type MachineSubscribeMode,
  machineSubscribeModeSchema,
  RESYNC_REASONS,
  type ResyncReason,
  RUNTIME_MODES,
  type RuntimeMode,
  resyncReasonSchema,
  runtimeModeSchema,
} from "./enums.ts";
import { codingSessionSchema } from "./session.ts";
import { managedWorktreeSchema } from "./worktree.ts";

export {
  AUTHORIZATION_LEVELS,
  type AuthorizationLevel,
  authorizationLevelSchema,
  MACHINE_SUBSCRIBE_MODES,
  type MachineSubscribeMode,
  machineSubscribeModeSchema,
  RESYNC_REASONS,
  type ResyncReason,
  RUNTIME_MODES,
  type RuntimeMode,
  resyncReasonSchema,
  runtimeModeSchema,
};

const nonEmptyString = z.string().min(1);
const isoTimestamp = z.iso.datetime();
const nonNegativeInt = z.number().int().nonnegative();
const positiveInt = z.number().int().positive();

export const MACHINE_STATUSES = ["online", "draining", "degraded", "offline"] as const;
export const machineStatusSchema = z.enum(MACHINE_STATUSES);
export type MachineStatus = z.infer<typeof machineStatusSchema>;

export const MACHINE_EVENT_TYPES = [
  "project.registered",
  "project.updated",
  "project.removed",
  "worktree.created",
  "worktree.removed",
  "machine.status_changed",
  "session.created",
  "session.updated",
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
  maxRuntimeMode: runtimeModeSchema.optional(),
  worktreeSetupCommand: nonEmptyString.optional(),
  createdAt: isoTimestamp,
  updatedAt: isoTimestamp,
});
export type Project = z.infer<typeof projectSchema>;

export const machineDirectorySnapshotSchema = z.object({
  epochId: nonEmptyString,
  machineSeq: nonNegativeInt,
  machine: machineStateSchema,
  projects: z.array(projectSchema),
  sessions: z.array(codingSessionSchema).optional(),
  worktrees: z.array(managedWorktreeSchema).optional(),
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

export const projectUpdatedPayloadSchema = z.object({
  project: projectSchema,
});
export type ProjectUpdatedPayload = z.infer<typeof projectUpdatedPayloadSchema>;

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
  maxRuntimeMode: runtimeModeSchema.optional(),
  worktreeSetupCommand: nonEmptyString.optional(),
});
export type ProjectRegisterParams = z.infer<typeof projectRegisterParamsSchema>;

export const projectRegisterResultSchema = z.object({
  project: projectSchema,
  epochId: nonEmptyString,
  machineSeq: nonNegativeInt,
});
export type ProjectRegisterResult = z.infer<typeof projectRegisterResultSchema>;

export const projectUpdateParamsSchema = z.object({
  projectId: nonEmptyString,
  name: nonEmptyString.optional(),
  maxRuntimeMode: runtimeModeSchema.optional(),
  worktreeSetupCommand: z.string().optional(),
});
export type ProjectUpdateParams = z.infer<typeof projectUpdateParamsSchema>;

export const projectUpdateResultSchema = z.object({
  project: projectSchema,
  epochId: nonEmptyString,
  machineSeq: nonNegativeInt,
});
export type ProjectUpdateResult = z.infer<typeof projectUpdateResultSchema>;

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

export const machineSubscribeAckResultSchema = z.object({
  status: z.literal("subscribed"),
  mode: machineSubscribeModeSchema,
  epochId: nonEmptyString,
  machineSeq: nonNegativeInt,
  replayCount: nonNegativeInt.optional(),
});
export type MachineSubscribeAckResult = z.infer<typeof machineSubscribeAckResultSchema>;
