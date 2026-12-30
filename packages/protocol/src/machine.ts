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
  rpcActorKindSchema,
  runtimeModeSchema,
} from "./enums.ts";
import {
  harnessCatalogSnapshotSchema,
  harnessConfigPatchSchema,
  harnessConfigRecordSchema,
} from "./harness.ts";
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
  "machine.policy.updated",
  "panic.triggered",
  "panic.cleared",
  "harness.catalog.updated",
  "session.created",
  "session.updated",
  "session.deleted",
  "sync.resync_required",
] as const;
export const machineEventTypeSchema = z.enum(MACHINE_EVENT_TYPES);
export type MachineEventType = z.infer<typeof machineEventTypeSchema>;

export const MACHINE_EPHEMERAL_EVENT_TYPES = ["machine.metrics.updated"] as const;
export const machineEphemeralEventTypeSchema = z.enum(MACHINE_EPHEMERAL_EVENT_TYPES);
export type MachineEphemeralEventType = z.infer<typeof machineEphemeralEventTypeSchema>;

export const MACHINE_METRICS_MIN_INTERVAL_MS = 2_000 as const;
export const MACHINE_METRICS_MAX_INTERVAL_MS = 3_000 as const;
export const MACHINE_METRICS_DEFAULT_INTERVAL_MS = 2_500 as const;
export const PROJECT_FILE_READ_MAX_BYTES = 64 * 1024;
export const PROJECT_FILE_READ_MAX_LINES = 400 as const;

export const projectQuickScriptSchema = z.object({
  scriptId: nonEmptyString,
  name: nonEmptyString,
  command: nonEmptyString,
  workingDirectory: nonEmptyString.optional(),
  timeoutMs: positiveInt.optional(),
});
export type ProjectQuickScript = z.infer<typeof projectQuickScriptSchema>;

export const machineFormFactorSchema = z.enum([
  "laptop",
  "mini",
  "all-in-one",
  "desktop",
  "server",
]);
export type MachineFormFactor = z.infer<typeof machineFormFactorSchema>;

export const machineStateSchema = z.object({
  machineId: nonEmptyString,
  name: nonEmptyString,
  platform: nonEmptyString,
  arch: nonEmptyString,
  formFactor: machineFormFactorSchema.optional(),
  status: machineStatusSchema,
  epochId: nonEmptyString,
  machineSeq: nonNegativeInt,
  localCeiling: authorizationLevelSchema,
  effectiveAuthorizationLevel: authorizationLevelSchema.optional(),
  maxRuntimeMode: runtimeModeSchema,
  mindMaxRuntimeMode: runtimeModeSchema,
  effectiveMindMaxRuntimeMode: runtimeModeSchema.optional(),
  allowRemoteTerminal: z.boolean(),
  saveTerminalHistory: z.boolean().optional(),
  panicLocked: z.boolean().optional(),
  panicReason: nonEmptyString.optional(),
  panicTriggeredAt: isoTimestamp.optional(),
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
  authorizationLevel: authorizationLevelSchema.optional(),
  mindMaxRuntimeMode: runtimeModeSchema.optional(),
  allowMainWorkspaceDispatch: z.boolean().optional(),
  projectInstructions: z.string().optional(),
  worktreeSetupCommand: nonEmptyString.optional(),
  quickScripts: z.array(projectQuickScriptSchema).optional(),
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
  harnessCatalog: harnessCatalogSnapshotSchema.optional(),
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

export const DAEMON_MANAGED_BY_VALUES = ["app", "cli"] as const;
export const daemonManagedBySchema = z.enum(DAEMON_MANAGED_BY_VALUES);
export type DaemonManagedBy = z.infer<typeof daemonManagedBySchema>;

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
  managedBy: daemonManagedBySchema.optional(),
  executablePath: nonEmptyString.optional(),
  version: nonEmptyString.optional(),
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
  authorizationLevel: authorizationLevelSchema.optional(),
  mindMaxRuntimeMode: runtimeModeSchema.optional(),
  allowMainWorkspaceDispatch: z.boolean().optional(),
  projectInstructions: z.string().optional(),
  worktreeSetupCommand: nonEmptyString.optional(),
  quickScripts: z.array(projectQuickScriptSchema).optional(),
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
  authorizationLevel: authorizationLevelSchema.optional(),
  mindMaxRuntimeMode: runtimeModeSchema.optional(),
  allowMainWorkspaceDispatch: z.boolean().optional(),
  projectInstructions: z.string().optional(),
  worktreeSetupCommand: z.string().optional(),
  quickScripts: z.array(projectQuickScriptSchema).optional(),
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
  effectiveAuthorizationLevel: authorizationLevelSchema.optional(),
  maxRuntimeMode: runtimeModeSchema,
  mindMaxRuntimeMode: runtimeModeSchema,
  effectiveMindMaxRuntimeMode: runtimeModeSchema.optional(),
  allowRemoteTerminal: z.boolean(),
  saveTerminalHistory: z.boolean().optional(),
  panicLocked: z.boolean().optional(),
  harnesses: z.array(harnessConfigRecordSchema).optional(),
});
export type MachineConfigView = z.infer<typeof machineConfigViewSchema>;

export const machineConfigGetResultSchema = z.object({
  config: machineConfigViewSchema,
});
export type MachineConfigGetResult = z.infer<typeof machineConfigGetResultSchema>;

export const machineConfigUpdateParamsSchema = z.object({
  name: nonEmptyString.optional(),
  harnesses: z.array(harnessConfigPatchSchema).optional(),
  localCeiling: authorizationLevelSchema.optional(),
  maxRuntimeMode: runtimeModeSchema.optional(),
  mindMaxRuntimeMode: runtimeModeSchema.optional(),
  allowRemoteTerminal: z.boolean().optional(),
  saveTerminalHistory: z.boolean().optional(),
  clearTerminalHistory: z.literal(true).optional(),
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

export const projectScriptsUpdateParamsSchema = z.object({
  projectId: nonEmptyString,
  scripts: z.array(projectQuickScriptSchema),
});
export type ProjectScriptsUpdateParams = z.infer<typeof projectScriptsUpdateParamsSchema>;

export const projectScriptsUpdateResultSchema = z.object({
  project: projectSchema,
  epochId: nonEmptyString,
  machineSeq: nonNegativeInt,
});
export type ProjectScriptsUpdateResult = z.infer<typeof projectScriptsUpdateResultSchema>;

export const projectScriptRunParamsSchema = z.object({
  projectId: nonEmptyString,
  scriptId: nonEmptyString,
  sessionId: nonEmptyString.optional(),
  timeoutMs: positiveInt.optional(),
});
export type ProjectScriptRunParams = z.infer<typeof projectScriptRunParamsSchema>;

export const projectScriptRunResultSchema = z.object({
  projectId: nonEmptyString,
  scriptId: nonEmptyString,
  name: nonEmptyString,
  command: nonEmptyString,
  cwd: nonEmptyString,
  exitCode: z.number().int().optional(),
  signal: nonEmptyString.optional(),
  stdout: z.string(),
  stderr: z.string(),
  timedOut: z.boolean(),
  truncated: z.boolean(),
  durationMs: nonNegativeInt,
  startedAt: isoTimestamp,
  completedAt: isoTimestamp,
});
export type ProjectScriptRunResult = z.infer<typeof projectScriptRunResultSchema>;

export const machineMetricsSnapshotSchema = z.object({
  machineId: nonEmptyString,
  cpuUsagePercent: z.number().min(0).max(100),
  cpuCoreCount: positiveInt,
  loadAverage1m: z.number().nonnegative().optional(),
  memoryUsedBytes: nonNegativeInt,
  memoryTotalBytes: positiveInt,
  memoryUsagePercent: z.number().min(0).max(100),
  diskUsedBytes: nonNegativeInt,
  diskTotalBytes: positiveInt,
  diskUsagePercent: z.number().min(0).max(100),
  diskMountPath: nonEmptyString,
  sampledAt: isoTimestamp,
});
export type MachineMetricsSnapshot = z.infer<typeof machineMetricsSnapshotSchema>;

export const machineMetricsSubscribeParamsSchema = z.object({
  intervalMs: z
    .number()
    .int()
    .min(MACHINE_METRICS_MIN_INTERVAL_MS)
    .max(MACHINE_METRICS_MAX_INTERVAL_MS)
    .optional(),
});
export type MachineMetricsSubscribeParams = z.infer<typeof machineMetricsSubscribeParamsSchema>;

export const machineMetricsSubscribeResultSchema = z.object({
  subscribed: z.boolean(),
  intervalMs: positiveInt,
  activeSubscribers: nonNegativeInt,
  initialSnapshot: machineMetricsSnapshotSchema.optional(),
});
export type MachineMetricsSubscribeResult = z.infer<typeof machineMetricsSubscribeResultSchema>;

export const machineMetricsUnsubscribeResultSchema = z.object({
  subscribed: z.boolean(),
  activeSubscribers: nonNegativeInt,
});
export type MachineMetricsUnsubscribeResult = z.infer<typeof machineMetricsUnsubscribeResultSchema>;

export const projectSearchCancelParamsSchema = z.object({
  projectId: nonEmptyString,
  sessionId: nonEmptyString,
  searchId: nonEmptyString,
});
export type ProjectSearchCancelParams = z.infer<typeof projectSearchCancelParamsSchema>;
export const projectSearchParamsSchema = projectSearchCancelParamsSchema.extend({
  expectedCwd: nonEmptyString.optional(),
  query: z.string().min(1).max(512),
  mode: z.enum(["name", "text"]),
});
export type ProjectSearchParams = z.infer<typeof projectSearchParamsSchema>;
export const projectSearchMatchSchema = z.object({
  path: nonEmptyString,
  line: positiveInt.optional(),
  lineByteOffset: nonNegativeInt.optional(),
  text: z.string().optional(),
  partial: z.boolean().optional(),
});
export const projectSearchResultSchema = projectSearchCancelParamsSchema.extend({
  machineId: nonEmptyString,
  matches: z.array(projectSearchMatchSchema),
  truncated: z.boolean(),
  cancelled: z.boolean(),
});
export type ProjectSearchResult = z.infer<typeof projectSearchResultSchema>;

export const projectDirectoryListParamsSchema = z.object({
  expectedCwd: nonEmptyString.optional(),
  projectId: nonEmptyString,
  sessionId: nonEmptyString,
  path: nonEmptyString,
});
export type ProjectDirectoryListParams = z.infer<typeof projectDirectoryListParamsSchema>;

export const projectDirectoryEntrySchema = z.object({
  name: nonEmptyString,
  directory: z.boolean(),
});
export const projectDirectoryListResultSchema = z.object({
  projectId: nonEmptyString,
  machineId: nonEmptyString,
  sessionId: nonEmptyString,
  path: nonEmptyString,
  entries: z.array(projectDirectoryEntrySchema),
});
export type ProjectDirectoryListResult = z.infer<typeof projectDirectoryListResultSchema>;

// Binary-safe ranges stay well under the transport cap after base64 and proxy framing.
export const PROJECT_FILE_CHUNK_BYTES = 256 * 1024;
export const projectFileChunkParamsSchema = z.object({
  projectId: nonEmptyString,
  sessionId: nonEmptyString,
  expectedCwd: nonEmptyString,
  path: nonEmptyString,
  offset: nonNegativeInt,
  revision: nonEmptyString.optional(),
});
export type ProjectFileChunkParams = z.infer<typeof projectFileChunkParamsSchema>;
export const projectFileChunkResultSchema = z.object({
  machineId: nonEmptyString,
  projectId: nonEmptyString,
  sessionId: nonEmptyString,
  path: nonEmptyString,
  revision: nonEmptyString,
  offset: nonNegativeInt,
  size: nonNegativeInt,
  data: z.string(),
});
export type ProjectFileChunkResult = z.infer<typeof projectFileChunkResultSchema>;

export const projectFileReadParamsSchema = z.object({
  preview: z.boolean().optional(),
  projectId: nonEmptyString,
  path: nonEmptyString,
  sessionId: nonEmptyString.optional(),
  startLine: positiveInt.optional(),
  endLine: positiveInt.optional(),
  revision: nonEmptyString.optional(),
  lineByteOffset: nonNegativeInt.optional(),
  findText: z
    .string()
    .min(1)
    .max(1024)
    .regex(/^[^\r\n]+$/)
    .optional(),
  backwards: z.boolean().optional(),
  maxBytes: z.number().int().min(1).max(PROJECT_FILE_READ_MAX_BYTES).optional(),
  actor: rpcActorKindSchema.optional(),
  sourceMindSessionId: nonEmptyString.optional(),
});
export type ProjectFileReadParams = z.infer<typeof projectFileReadParamsSchema>;

export const projectFileReadResultSchema = z.object({
  previewBase64: z.string().optional(),
  projectId: nonEmptyString,
  machineId: nonEmptyString,
  path: nonEmptyString,
  startLine: positiveInt,
  endLine: nonNegativeInt,
  totalLines: nonNegativeInt,
  lastLinePartial: z.boolean().optional(),
  firstLinePartial: z.boolean().optional(),
  lineByteOffset: nonNegativeInt.optional(),
  revision: nonEmptyString.optional(),
  content: z.string(),
  truncated: z.boolean(),
  byteLength: nonNegativeInt,
  encoding: z.literal("utf-8"),
});
export type ProjectFileReadResult = z.infer<typeof projectFileReadResultSchema>;

export const projectFileSearchEntrySchema = z.object({
  relativePath: nonEmptyString,
  basename: nonEmptyString,
  directory: z.string(),
  isImage: z.boolean(),
  isDirectory: z.boolean().optional(),
  fileExtension: z.string().optional(),
});
export type ProjectFileSearchEntry = z.infer<typeof projectFileSearchEntrySchema>;

export const projectFilesSearchParamsSchema = z.object({
  cwd: nonEmptyString,
  query: z.string(),
  limit: z.number().int().min(1).max(200).optional(),
  includeDirectories: z.boolean().optional(),
});
export type ProjectFilesSearchParams = z.infer<typeof projectFilesSearchParamsSchema>;

export const projectFilesSearchResultSchema = z.object({
  cwd: nonEmptyString,
  query: z.string(),
  files: z.array(projectFileSearchEntrySchema),
  truncated: z.boolean(),
});
export type ProjectFilesSearchResult = z.infer<typeof projectFilesSearchResultSchema>;

export const projectImageThumbnailParamsSchema = z.object({
  cwd: nonEmptyString,
  relativePath: nonEmptyString,
  maxDimension: z.number().int().min(16).max(256).optional(),
});
export type ProjectImageThumbnailParams = z.infer<typeof projectImageThumbnailParamsSchema>;

export const projectImageThumbnailResultSchema = z.object({
  cwd: nonEmptyString,
  relativePath: nonEmptyString,
  mimeType: nonEmptyString,
  base64Data: nonEmptyString,
  byteSize: nonNegativeInt,
});
export type ProjectImageThumbnailResult = z.infer<typeof projectImageThumbnailResultSchema>;

export const projectGitStatusEntrySchema = z.object({
  path: nonEmptyString,
  previousPath: nonEmptyString.optional(),
  indexStatus: z.string(),
  worktreeStatus: z.string(),
  staged: z.boolean(),
  unstaged: z.boolean(),
  untracked: z.boolean(),
});
export type ProjectGitStatusEntry = z.infer<typeof projectGitStatusEntrySchema>;

export const projectGitStatusParamsSchema = z.object({
  projectId: nonEmptyString,
  sessionId: nonEmptyString.optional(),
  actor: rpcActorKindSchema.optional(),
  sourceMindSessionId: nonEmptyString.optional(),
});
export type ProjectGitStatusParams = z.infer<typeof projectGitStatusParamsSchema>;

export const projectGitStatusResultSchema = z.object({
  projectId: nonEmptyString,
  machineId: nonEmptyString,
  cwd: nonEmptyString,
  isGitRepository: z.boolean(),
  branch: nonEmptyString.optional(),
  upstream: nonEmptyString.optional(),
  ahead: nonNegativeInt,
  behind: nonNegativeInt,
  dirty: z.boolean(),
  stagedCount: nonNegativeInt,
  unstagedCount: nonNegativeInt,
  untrackedCount: nonNegativeInt,
  entries: z.array(projectGitStatusEntrySchema),
  generatedAt: isoTimestamp,
});
export type ProjectGitStatusResult = z.infer<typeof projectGitStatusResultSchema>;

export const machineEnrollParamsSchema = z.object({
  enrollUri: nonEmptyString,
  deviceName: nonEmptyString.optional(),
  force: z.boolean().optional(),
});
export type MachineEnrollParams = z.infer<typeof machineEnrollParamsSchema>;

export const machineEnrollResultSchema = z.object({
  machineId: nonEmptyString,
  deviceName: nonEmptyString,
  hubId: nonEmptyString,
  hubUrl: nonEmptyString,
  wsUrl: nonEmptyString,
  epochId: nonEmptyString,
  enrolledAt: isoTimestamp,
});
export type MachineEnrollResult = z.infer<typeof machineEnrollResultSchema>;

export const machineShutdownParamsSchema = z.object({
  reason: nonEmptyString.optional(),
  drainTimeoutMs: positiveInt.optional(),
});
export type MachineShutdownParams = z.infer<typeof machineShutdownParamsSchema>;

export const machineShutdownResultSchema = z.object({
  accepted: z.boolean(),
  activeTurnCount: nonNegativeInt,
});
export type MachineShutdownResult = z.infer<typeof machineShutdownResultSchema>;

// Additive, authenticated loopback only. A valid preflight is the capability probe.
export const machineDrainPreflightSchema = z.object({
  activeTurns: nonNegativeInt,
  pendingApprovals: nonNegativeInt,
  activeTerminals: nonNegativeInt,
  inFlight: nonNegativeInt,
  draining: z.boolean(),
});
export type MachineDrainPreflight = z.infer<typeof machineDrainPreflightSchema>;

export const MACHINE_DRAIN_TIMEOUT_MS = 60_000;
export const machineDrainPreflightParamsSchema = z.strictObject({ action: z.literal("preflight") });
export const machineDrainBeginParamsSchema = z.strictObject({
  action: z.literal("begin"),
  lease: z.uuid(),
  wait: z.boolean().optional(),
});
export const machineDrainCancelParamsSchema = z.strictObject({
  action: z.literal("cancel"),
  lease: z.uuid(),
});
export const machineDrainCommitParamsSchema = z.strictObject({
  action: z.literal("commit"),
  lease: z.uuid(),
  confirmInterrupt: z.literal(true).optional(),
});
export const machineDrainParamsSchema = z.discriminatedUnion("action", [
  machineDrainPreflightParamsSchema,
  machineDrainBeginParamsSchema,
  machineDrainCancelParamsSchema,
  machineDrainCommitParamsSchema,
]);
export type MachineDrainParams = z.infer<typeof machineDrainParamsSchema>;

export const machineDrainStatusSchema = z.enum([
  "started",
  "busy",
  "expired",
  "cancelled",
  "accepted",
]);
export type MachineDrainStatus = z.infer<typeof machineDrainStatusSchema>;
export const machineDrainResultSchema = z.union([
  machineDrainPreflightSchema,
  machineDrainStatusSchema,
]);
export type MachineDrainResult = z.infer<typeof machineDrainResultSchema>;

export function machineDrainBusy(state: MachineDrainPreflight) {
  return state.activeTurns + state.pendingApprovals + state.activeTerminals + state.inFlight > 0;
}
