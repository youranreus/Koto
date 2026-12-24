import type { HelloFrame } from "@koto/protocol";
import { createHelloFrame } from "@koto/transport";

export function createMachineHandshake(capabilities: readonly string[] = []): HelloFrame {
  return createHelloFrame("machine", capabilities);
}

export {
  ATTACHMENT_ID_PATTERN,
  type AttachmentHubBridgeContract,
  AttachmentManager,
  type AttachmentManagerOptions,
  DEFAULT_ATTACHMENT_CLEANUP_INTERVAL_MS,
  inferAttachmentKind,
  type ResolvedTurnAttachment,
} from "./attachment-manager.ts";
export {
  type MachineCliIo,
  runMachineCli,
} from "./cli.ts";
export {
  applyRpcConfigPatch,
  createDefaultHarnessConfigs,
  createDefaultMachineConfig,
  DEFAULT_DRAIN_TIMEOUT_MS,
  loadOrCreateMachineConfig,
  type MachineConfig,
  type MachineHarnessConfigs,
  PROTECTED_CONFIG_KEYS,
  saveMachineConfig,
  toMachineConfigView,
} from "./config.ts";
export {
  MACHINE_DAEMON_CAPABILITIES,
  MachineDaemon,
  type MachineDaemonOptions,
  type ShutdownResult,
} from "./daemon.ts";
export {
  formatMachineDoctorReport,
  type MachineDoctorCheckId,
  type MachineDoctorCheckResult,
  type MachineDoctorReport,
  type MachineDoctorStatus,
  type RunMachineDoctorOptions,
  runMachineDoctor,
} from "./doctor.ts";
export {
  assertSufficientDiskSpace,
  createDiskSpaceGuard,
  DEFAULT_DISK_CHECK_CACHE_TTL_MS,
  type DiskSpaceCheckOptions,
  ensureExclusiveSecretFile,
  getFreeDiskBytes,
  MachineExitError,
  type MachineExitReason,
  type WriteFileAtomicOptions,
  writeFileAtomic,
} from "./fs-atomic.ts";
export {
  DEFAULT_GIT_DIFF_TIMEOUT_MS,
  DEFAULT_PATCH_CACHE_MAX_ENTRIES,
  GitDiffManager,
  type GitDiffManagerOptions,
  MAX_PATCH_BYTES,
} from "./git-diff-manager.ts";
export {
  AcpHarnessAdapter,
  type AcpHarnessAdapterOptions,
  createDefaultAcpCapabilities,
  DEFAULT_AGY_ACP_ARGS,
  DEFAULT_AGY_ACP_COMMAND,
} from "./harness/acp-adapter.ts";
export {
  AcpJsonRpcClient,
  type AcpJsonRpcClientOptions,
  AcpJsonRpcError,
  AcpProcessCrashError,
} from "./harness/acp-jsonrpc.ts";
export {
  type HarnessAdapter,
  type HarnessCreateSessionInput,
  type HarnessDiffUpdate,
  type HarnessExternalSessionInfo,
  type HarnessPermissionDecision,
  type HarnessPermissionHandler,
  type HarnessPermissionOption,
  type HarnessPermissionRequest,
  type HarnessPlanUpdate,
  type HarnessProbeOptions,
  type HarnessProbeResult,
  HarnessProcessCrashError,
  type HarnessPromptCallbacks,
  type HarnessPromptInput,
  type HarnessPromptResult,
  type HarnessResumeSessionInput,
  type HarnessRuntimeConfigOverride,
  type HarnessSessionHandle,
  type HarnessSessionModelConfigState,
  type HarnessTelemetryUpdate,
  type HarnessToolCallUpdate,
  type HarnessUpdateSessionConfigInput,
} from "./harness/adapter.ts";
export {
  DEFAULT_HARNESS_PROBE_TIMEOUT_MS,
  HarnessCatalogManager,
  type HarnessCatalogManagerOptions,
  type ResolvedSessionModelDefaults,
} from "./harness/catalog-manager.ts";
export {
  type ClaudeDerivedPolicy,
  ClaudeHarnessAdapter,
  type ClaudeHarnessAdapterOptions,
  type ClaudeQueryFn,
  createDefaultClaudeCapabilities,
  deriveClaudePermissionPolicy,
  translateClaudeSkillPrompt,
} from "./harness/claude-adapter.ts";
export {
  type CodexDerivedPolicy,
  CodexHarnessAdapter,
  type CodexHarnessAdapterOptions,
  createDefaultCodexCapabilities,
  DEFAULT_CODEX_ARGS,
  DEFAULT_CODEX_COMMAND,
  deriveCodexPolicy,
} from "./harness/codex-adapter.ts";
export {
  CURSOR_SUPPORTED_RUNTIME_MODES,
  type CursorDerivedAgentPolicy,
  type CursorExtraMcpResolveContext,
  CursorHarnessAdapter,
  type CursorHarnessAdapterOptions,
  type CursorPromptTransformContext,
  CursorSandboxUnavailableError,
  createDefaultCursorCapabilities,
  deriveCursorAgentPolicy,
  translateCursorSkillPrompt,
} from "./harness/cursor-adapter.ts";
export {
  CursorAuthError,
  CursorAuthManager,
  type CursorAuthManagerOptions,
  type CursorLoginFn,
  DEFAULT_CURSOR_API_KEY_NAME,
  DEFAULT_CURSOR_AUTH_TIMEOUT_MS,
  DEFAULT_CURSOR_AUTH_URL_WAIT_MS,
} from "./harness/cursor-auth.ts";
export {
  CURSOR_CATALOG_TIMEOUT_MS,
  CURSOR_MODEL_CACHE_TTL_MS,
  CursorCatalogClient,
  type CursorCatalogClientOptions,
  CursorCatalogError,
  type CursorCatalogProbeOutcome,
  type CursorCatalogSnapshot,
  DEFAULT_CURSOR_AUTH_BACKEND_URL,
  DEFAULT_CURSOR_BACKEND_URL,
  getBundledCursorSdkVersion,
  normalizeCursorAuthBackendUrl,
  normalizeCursorBackendUrl,
  type ProbeCursorCatalogOptions,
  probeCursorCatalog,
} from "./harness/cursor-catalog.ts";
export {
  CursorFileCredentialStore,
  type CursorFileCredentialStoreOptions,
  hasCursorApiKeyOverride,
  isCursorCredentialExpired,
  parseCursorCredentials,
  type ResolveCursorCredentialOptions,
  type ResolvedCursorCredential,
  resolveCursorApiKeyOverride,
  resolveCursorCredential,
} from "./harness/cursor-credentials.ts";
export {
  cursorProjectSlug,
  parseCursorJsonc,
  type ResolveCursorWorkspaceMcpOptions,
  resolveCursorWorkspaceMcpServers,
} from "./harness/cursor-mcp.ts";
export {
  buildCursorHarnessModels,
  cursorParameterPriority,
  findCursorSdkModel,
  resolveCursorContextWindowTokens,
  resolveCursorModelSelection,
} from "./harness/cursor-model.ts";
export {
  CURSOR_USAGE_TIMEOUT_MS,
  type CursorUsagePlanPayload,
  type CursorUsageResponsePayload,
  DEFAULT_CURSOR_USAGE_API_ENDPOINT,
  mapCursorUsageResponseToWindows,
  type ReadCursorSubscriptionUsageOptions,
  readCursorSubscriptionUsage,
} from "./harness/cursor-usage.ts";
export {
  type CursorWorkerRuntime,
  type CursorWorkerRuntimeDeps,
  createCursorWorkerRuntime,
  installCursorUnhandledRejectionGuard,
  isKnownCursorUnhandledRejection,
  readCursorCliUseHttp1ForAgent,
  scrubCursorWorkerEnvironment,
} from "./harness/cursor-worker.ts";
export {
  type CursorWorkerAgentOptions,
  type CursorWorkerClient,
  type CursorWorkerContextUsage,
  type CursorWorkerMessage,
  type CursorWorkerOpenInput,
  type CursorWorkerRequest,
  type CursorWorkerRunHandle,
  type CursorWorkerSendInput,
  type CursorWorkerSendOptions,
  type CursorWorkerSteerOutcome,
  type CursorWorkerTextGenerateInput,
  deserializeCursorWorkerError,
  extractBlockedInlineMcpServers,
  isCursorCancellationError,
  isCursorModelUnavailableError,
  isCursorSandboxUnsupportedError,
  ProcessCursorWorkerClient,
  type ProcessCursorWorkerClientOptions,
  type SerializedWorkerError,
  serializeCursorWorkerError,
} from "./harness/cursor-worker-client.ts";
export {
  type CodexSkillsLister,
  type CursorEnabledPlugin,
  DEFAULT_CLAUDE_MANAGED_SKILL_DIRS,
  DEFAULT_SKILL_CACHE_TTL_MS,
  type HarnessSkillDiscoveryOptions,
  HarnessSkillDiscoveryService,
  type ParsedSkillFrontmatter,
  parseSkillFrontmatter,
} from "./harness/skill-discovery.ts";
export {
  DEFAULT_STREAM_THROTTLE_INTERVAL_MS,
  DEFAULT_STREAM_THROTTLE_MAX_BYTES,
  type StreamChunkKind,
  StreamChunkThrottler,
  type StreamChunkThrottlerOptions,
} from "./harness/stream-throttler.ts";
export { parseUnifiedDiffSummary } from "./harness/unified-diff.ts";
export {
  DEFAULT_HUB_ATTACHMENT_BACKUP_RETRY_DELAY_MS,
  DEFAULT_HUB_ATTACHMENT_BACKUP_YIELD_MS,
  DEFAULT_HUB_ATTACHMENT_FETCH_TIMEOUT_MS,
  DEFAULT_HUB_ATTACHMENT_MAX_BACKUP_RETRY_DELAY_MS,
  type HubAttachmentBridgeStats,
  MachineHubAttachmentBridge,
  type MachineHubAttachmentBridgeOptions,
} from "./hub-attachment-bridge.ts";
export {
  type EnrollMachineOptions,
  type EnrollMachineResult,
  enrollMachineWithHub,
  loadHubCredentials,
  type MachineHubCredentials,
  parseMachineHubCredentials,
  type SaveHubCredentialsOptions,
  saveHubCredentials,
} from "./hub-credentials.ts";
export {
  type ChunkEventsOptions,
  chunkEventsForBackfill,
  DEFAULT_BACKFILL_YIELD_MS,
  type EventBatchChunk,
  type HubSyncBackfillStats,
  MachineHubSyncClient,
  type MachineHubSyncClientOptions,
} from "./hub-sync-client.ts";
export {
  DEFAULT_LOCK_WATCHDOG_INTERVAL_MS,
  SingleInstanceLock,
  type SingleInstanceLockOptions,
} from "./instance-lock.ts";
export {
  type CpuTickSnapshot,
  MachineMetricsMonitor,
  type MachineMetricsMonitorOptions,
} from "./metrics-monitor.ts";
export {
  applyNodeOutboundStabilityPatches,
  ensureProcessOutboundStabilityPatches,
  type HttpAgentLike,
  MIN_HAPPY_EYEBALLS_TIMEOUT_MS,
  type NetTimeoutApi,
  type OutboundStabilityPatchOptions,
  type OutboundStabilityPatchReport,
  resolveProxyEnvSummary,
  type SocketLikePrototype,
  TARGET_HAPPY_EYEBALLS_TIMEOUT_MS,
  type UndiciDispatcherLike,
} from "./outbound-stability.ts";
export {
  type MachinePanicClearCliOptions,
  type MachinePanicClearCliResult,
  type MachinePanicStatusCliOptions,
  type MachinePanicStatusCliResult,
  type MachinePanicTriggerCliOptions,
  type MachinePanicTriggerCliResult,
  runMachinePanicClear,
  runMachinePanicStatus,
  runMachinePanicTrigger,
} from "./panic-cli.ts";
export {
  clearPanicLockAtomic,
  type MachinePanicLockFile,
  readPanicLock,
  toPanicLockState,
  type WritePanicLockInput,
  writePanicLockAtomic,
} from "./panic-lock.ts";
export {
  ensureMachineDirectories,
  KOTO_EXIT_CODE_LOCK_OR_CONFIG,
  type MachinePaths,
  MIN_FREE_DISK_BYTES,
  resolveMachinePaths,
} from "./paths.ts";
export {
  DEFAULT_MAX_INDEXED_FILES,
  DEFAULT_MAX_THUMBNAIL_RAW_BYTES,
  DEFAULT_PROJECT_FILE_CACHE_TTL_MS,
  DEFAULT_PROJECT_FILE_SEARCH_LIMIT,
  MAX_PROJECT_FILE_SEARCH_LIMIT,
  ProjectFileManager,
  type ProjectFileManagerOptions,
} from "./project-files.ts";
export {
  DEFAULT_PROJECT_READ_GIT_TIMEOUT_MS,
  ProjectReadManager,
  type ProjectReadManagerOptions,
} from "./project-reader.ts";
export {
  DEFAULT_SCRIPT_TIMEOUT_MS,
  MAX_SCRIPT_OUTPUT_BYTES,
  MAX_SCRIPT_TIMEOUT_MS,
  ProjectScriptRunner,
  type ProjectScriptRunnerOptions,
} from "./project-script-runner.ts";
export {
  type PtyBackend,
  PtyManager,
  type PtyManagerOptions,
  type PtyProcess,
  type PtyProcessExitInfo,
  type PtySpawnBackendOptions,
  PythonPtyBackend,
  resolveInteractiveShell,
} from "./pty-manager.ts";
export {
  type DeriveGitProjectMetadataOptions,
  deriveGitProjectMetadata,
  type GitProjectMetadata,
  normalizeGitRemoteUrl,
} from "./repo-identity.ts";
export {
  DEFAULT_SESSION_IDLE_UNLOAD_MS,
  SessionManager,
  type SessionManagerOptions,
} from "./session-manager.ts";
export {
  AUTO_SESSION_TITLE_MAX_CHARS,
  extractAutoSessionTitle,
  formatDefaultSessionTitle,
} from "./session-title.ts";
export {
  buildShellCaptureCommand,
  CAPTURED_ENV_KEYS,
  captureLoginShellEnv,
  filterCapturedEnv,
  type LoginShellCapturer,
  loadShellEnvCacheSync,
  parseMarkerDelimitedEnv,
  parseServiceEnvFile,
  type ShellEnvCachePayload,
  ShellEnvManager,
  type ShellEnvManagerOptions,
  STRIPPED_STALE_ENV_KEYS,
  saveShellEnvCache,
} from "./shell-env.ts";
export {
  type AttachmentHubBackupStatus,
  type AttachmentOrigin,
  CLIENT_ACTION_TTL_MS,
  type CreateCodingSessionInput,
  type CreateCodingSessionOutcome,
  type CreateWorktreeRecordInput,
  type CreateWorktreeRecordOutcome,
  type EnqueueSessionTurnInput,
  type EnqueueSessionTurnOutcome,
  type InterruptedTurnRecovery,
  MACHINE_DB_SCHEMA_VERSION,
  MachineStore,
  type MachineStoreOptions,
  type RegisterProjectInput,
  type RegisterProjectOutcome,
  type RemoveProjectOutcome,
  type RemoveWorktreeRecordOutcome,
  type UpdateCodingSessionPatch,
  type UpdateTurnPatch,
} from "./store.ts";
export {
  DEFAULT_GIT_COMMAND_TIMEOUT_MS,
  DEFAULT_WORKTREE_SETUP_TIMEOUT_MS,
  MAX_SETUP_OUTPUT_BYTES,
  sanitizeWorktreeSlug,
  type WorktreeDirtyCheck,
  WorktreeManager,
  type WorktreeManagerOptions,
} from "./worktree-manager.ts";
