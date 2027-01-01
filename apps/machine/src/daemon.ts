import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, readFileSync, realpathSync, statSync, unlinkSync } from "node:fs";
import {
  type DaemonDiscoveryInfo,
  type DaemonManagedBy,
  daemonDiscoveryInfoSchema,
  type EphemeralFrame,
  type EventFrame,
  ephemeralFrameSchema,
  type HarnessId,
  harnessAuthCancelParamsSchema,
  harnessAuthCancelResultSchema,
  harnessAuthLogoutParamsSchema,
  harnessAuthLogoutResultSchema,
  harnessAuthPollParamsSchema,
  harnessAuthPollResultSchema,
  harnessAuthStartParamsSchema,
  harnessAuthStartResultSchema,
  harnessCatalogGetParamsSchema,
  harnessCatalogGetResultSchema,
  harnessCatalogRefreshParamsSchema,
  harnessCatalogRefreshResultSchema,
  harnessSkillsListParamsSchema,
  hubPtyAttachParamsSchema,
  hubPtySpawnParamsSchema,
  type JsonObject,
  type JsonValue,
  MACHINE_DRAIN_TIMEOUT_MS,
  type MachineDirectorySnapshot,
  type MachineMetricsSnapshot,
  type MachineState,
  type MachineStatus,
  machineConfigGetResultSchema,
  machineConfigUpdateResultSchema,
  machineDirectorySnapshotSchema,
  machineDrainBusy,
  machineDrainParamsSchema,
  machineDrainPreflightSchema,
  machineDrainStatusSchema,
  machineEnrollParamsSchema,
  machineEnrollResultSchema,
  machineMetricsSubscribeParamsSchema,
  machinePolicyUpdateParamsSchema,
  machinePolicyUpdateResultSchema,
  machineShutdownParamsSchema,
  machineShutdownResultSchema,
  machineStateSchema,
  machineStatusResultSchema,
  machineSubscribeAckResultSchema,
  type PanicClearParams,
  type PanicClearResult,
  type PanicSource,
  type PanicStatusResult,
  type PanicTriggerParams,
  type PanicTriggerResult,
  PROTOCOL_VERSION,
  panicClearParamsSchema,
  panicClearResultSchema,
  panicStatusResultSchema,
  panicTriggerParamsSchema,
  panicTriggerResultSchema,
  projectBranchesListParamsSchema,
  projectDirectoryListParamsSchema,
  projectFileChunkParamsSchema,
  projectFileReadParamsSchema,
  projectFilesSearchParamsSchema,
  projectGitStatusParamsSchema,
  projectImageThumbnailParamsSchema,
  projectListResultSchema,
  projectPolicyUpdateParamsSchema,
  projectPolicyUpdateResultSchema,
  projectRegisterParamsSchema,
  projectRegisterResultSchema,
  projectRemoveParamsSchema,
  projectRemoveResultSchema,
  projectScriptRunParamsSchema,
  projectScriptRunResultSchema,
  projectScriptsUpdateParamsSchema,
  projectScriptsUpdateResultSchema,
  projectSearchCancelParamsSchema,
  projectSearchParamsSchema,
  projectUpdateParamsSchema,
  projectUpdateResultSchema,
  ptyAttachParamsSchema,
  ptyCloseParamsSchema,
  ptyHistoryParamsSchema,
  ptyResizeParamsSchema,
  ptySpawnParamsSchema,
  type ReqFrame,
  type ResFrame,
  type RuntimeMode,
  resFrameSchema,
  resyncRequiredPayloadSchema,
  type SubFrame,
  sessionCancelParamsSchema,
  sessionCompactParamsSchema,
  sessionCreateParamsSchema,
  sessionCreationGetParamsSchema,
  sessionDeleteParamsSchema,
  sessionDiffChunkParamsSchema,
  sessionDiffPatchParamsSchema,
  sessionDiffSummaryParamsSchema,
  sessionEventsPageParamsSchema,
  sessionGetParamsSchema,
  sessionGetResultSchema,
  sessionGitCheckoutParamsSchema,
  sessionGitCommitPushParamsSchema,
  sessionGitFileActionParamsSchema,
  sessionHandoffParamsSchema,
  sessionHandoffPreviewParamsSchema,
  sessionHandoffReceiveParamsSchema,
  sessionListParamsSchema,
  sessionListResultSchema,
  sessionPromptParamsSchema,
  sessionRenameParamsSchema,
  sessionReopenParamsSchema,
  sessionResyncRequiredPayloadSchema,
  sessionRuntimeRequestListParamsSchema,
  sessionRuntimeRequestListResultSchema,
  sessionRuntimeRequestRespondParamsSchema,
  sessionSettleParamsSchema,
  sessionSnapshotParamsSchema,
  sessionStrategyUpdateParamsSchema,
  sessionSubscribeAckResultSchema,
  sessionTurnUpdateParamsSchema,
  subagentParamsSchema,
  subscriptionUsageParamsSchema,
  type UnsubFrame,
  worktreeCreateParamsSchema,
  worktreeListParamsSchema,
  worktreeRemoveParamsSchema,
} from "@koto/protocol";
import {
  type BackoffOptions,
  createKotoError,
  GLOBAL_EVENTS_MAX_CATCHUP_LAG,
  isKotoTransportError,
  KotoTransportError,
  LocalLoopbackAdapter,
  type LocalLoopbackServer,
  parseLogicalChannel,
  SESSION_EVENTS_MAX_CATCHUP_LAG,
  type StreamMux,
  sessionChannel,
  type TransportConnection,
  validateSubCursor,
} from "@koto/transport";
import { AttachmentManager } from "./attachment-manager.ts";
import { AppendOnlyAuditLogger } from "./audit-logger.ts";
import {
  applyRpcConfigPatch,
  DEFAULT_DRAIN_TIMEOUT_MS,
  loadOrCreateMachineConfig,
  type MachineConfig,
  toMachineConfigView,
} from "./config.ts";
import { ServiceStreams } from "./dev-service.ts";
import {
  hasMindAttribution,
  MachineDispatchGuard,
  type MindWriteCheckInput,
} from "./dispatch-guard.ts";
import { detectFormFactor } from "./form-factor.ts";
import {
  assertSufficientDiskSpace,
  type DiskSpaceCheckOptions,
  ensureExclusiveSecretFile,
  MachineExitError,
  writeFileAtomic,
} from "./fs-atomic.ts";
import { GitDiffManager } from "./git-diff-manager.ts";
import { AcpHarnessAdapter, type AcpHarnessAdapterOptions } from "./harness/acp-adapter.ts";
import type { HarnessAdapter, HarnessPermissionHandler } from "./harness/adapter.ts";
import { AntigravityHarnessAdapter } from "./harness/antigravity-adapter.ts";
import { HarnessCatalogManager } from "./harness/catalog-manager.ts";
import {
  ClaudeHarnessAdapter,
  type ClaudeHarnessAdapterOptions,
} from "./harness/claude-adapter.ts";
import { CodexHarnessAdapter, type CodexHarnessAdapterOptions } from "./harness/codex-adapter.ts";
import {
  CursorHarnessAdapter,
  type CursorHarnessAdapterOptions,
} from "./harness/cursor-adapter.ts";
import { CursorAuthError } from "./harness/cursor-auth.ts";
import {
  type HarnessSkillDiscoveryOptions,
  HarnessSkillDiscoveryService,
} from "./harness/skill-discovery.ts";
import { MachineHubAttachmentBridge } from "./hub-attachment-bridge.ts";
import {
  enrollMachineWithHub,
  loadHubCredentials,
  type MachineHubCredentials,
} from "./hub-credentials.ts";
import { MachineHubSyncClient } from "./hub-sync-client.ts";
import { SingleInstanceLock } from "./instance-lock.ts";
import { MachineMetricsMonitor } from "./metrics-monitor.ts";
import { ensureProcessOutboundStabilityPatches } from "./outbound-stability.ts";
import {
  clearPanicLockAtomic,
  readPanicLock,
  toPanicLockState,
  writePanicLockAtomic,
} from "./panic-lock.ts";
import { ensureMachineDirectories, type MachinePaths, resolveMachinePaths } from "./paths.ts";
import { ProjectFileManager, type ProjectFileManagerOptions } from "./project-files.ts";
import { ProjectReadManager } from "./project-reader.ts";
import { ProjectScriptRunner } from "./project-script-runner.ts";
import { type PtyBackend, PtyManager } from "./pty-manager.ts";
import { deriveGitProjectMetadata } from "./repo-identity.ts";
import { SessionManager } from "./session-manager.ts";
import { type LoginShellCapturer, ShellEnvManager } from "./shell-env.ts";
import { MachineStore } from "./store.ts";
import { WorktreeManager } from "./worktree-manager.ts";

export const MACHINE_DAEMON_CAPABILITIES = [
  "sessionResumeV2",
  "stream-mux",
  "local-loopback",
  "projects",
  "worktrees",
  "sessions",
  "acp",
  "codex",
  "claude",
  "cursor",
  "harness-catalog",
  "handoff",
  "runtime-requests",
  "git-diff",
  "git-commit-push",
  "project-deep-read",
  "quick-scripts",
  "metrics",
  "pty",
  "attachments",
  "mind-dispatch-guard",
] as const;

export interface MachineDaemonOptions {
  readonly baseDir?: string;
  readonly port?: number;
  readonly drainTimeoutMs?: number;
  readonly shell?: string;
  readonly shellCapturer?: LoginShellCapturer;
  readonly getFreeDiskBytes?: (dir: string) => number;
  readonly minFreeDiskBytes?: number;
  readonly retentionMaxCount?: number;
  readonly retentionMaxAgeMs?: number;
  readonly maxCatchupLag?: number;
  readonly sessionMaxCatchupLag?: number;
  readonly sessionIdleUnloadMs?: number;
  readonly streamThrottleIntervalMs?: number;
  readonly streamThrottleMaxBytes?: number;
  readonly worktreeSetupCommandTimeoutMs?: number;
  readonly acpOptions?: Omit<AcpHarnessAdapterOptions, "getEnv">;
  readonly codexOptions?: Omit<CodexHarnessAdapterOptions, "getEnv">;
  readonly claudeOptions?: Omit<ClaudeHarnessAdapterOptions, "getEnv">;
  readonly cursorOptions?: Omit<CursorHarnessAdapterOptions, "getEnv" | "authPath">;
  readonly harnessAdapters?: ReadonlyMap<HarnessId, HarnessAdapter>;
  readonly autoProbeHarnessesOnStart?: boolean;
  readonly harnessProbeTimeoutMs?: number;
  readonly ptyBackend?: PtyBackend;
  readonly attachmentTtlMs?: number;
  readonly attachmentMaxFileBytes?: number;
  readonly attachmentCleanupIntervalMs?: number;
  readonly attachmentNow?: () => number;
  readonly hubAttachmentFetchFn?: typeof fetch;
  readonly hubAttachmentBackupYieldMs?: number;
  readonly hubAttachmentBackupRetryDelayMs?: number;
  readonly metricsIntervalMs?: number;
  readonly metricsAllowUnclampedInterval?: boolean;
  readonly metricsSampler?: () => MachineMetricsSnapshot;
  readonly scriptDefaultTimeoutMs?: number;
  readonly onPermissionRequest?: (
    sessionId: string,
    turnId: string,
    request: Parameters<HarnessPermissionHandler>[0],
  ) => ReturnType<HarnessPermissionHandler>;
  readonly version?: string;
  readonly managedBy?: DaemonManagedBy;
  readonly executablePath?: string;
  readonly enrollFetchFn?: typeof fetch;
  readonly onShutdownRequested?: (reason: string) => void;
  readonly watchdogIntervalMs?: number;
  readonly onDrainTimeout?: (pendingTurnIds: readonly string[]) => Promise<void> | void;
  readonly autoConnectHub?: boolean;
  readonly hubBackoff?: BackoffOptions;
  readonly hubBackfillYieldMs?: number;
  readonly hubBackfillMaxBatchEvents?: number;
  readonly hubBackfillMaxBatchBytes?: number;
  readonly skillDiscoveryOptions?: HarnessSkillDiscoveryOptions;
  readonly projectFileOptions?: ProjectFileManagerOptions;
  readonly now?: () => number;
}

export interface ShutdownResult {
  readonly drained: boolean;
  readonly timedOutTurnIds: readonly string[];
}

interface EventSubscriber {
  readonly connection: TransportConnection;
  readonly mux: StreamMux;
  lastDeliveredSeq: number;
  replaying: boolean;
  readonly pendingLiveEvents: EventFrame[];
}

interface SessionSubscriber {
  readonly subscriptionId: string | undefined;
  readonly sessionId: string;
  readonly connection: TransportConnection;
  readonly mux: StreamMux;
  lastDeliveredSeq: number;
  activeTurnId: string | null;
  lastDeliveredChunkIndex: number;
  replaying: boolean;
  readonly pendingLiveEvents: EventFrame[];
  readonly pendingLiveEphemerals: EphemeralFrame[];
}

export class MachineDaemon {
  private readonly serviceStreams = new ServiceStreams();
  private formFactor: MachineState["formFactor"];
  readonly paths: MachinePaths;
  readonly ownerId: string;

  private readonly options: MachineDaemonOptions;
  private readonly maxCatchupLag: number;
  private readonly sessionMaxCatchupLag: number;
  private readonly version: string;

  private lock: SingleInstanceLock | null = null;
  private shellEnv: ShellEnvManager | null = null;
  private initialShellEnvRefreshPromise: Promise<unknown> | null = null;
  private store: MachineStore | null = null;
  private auditLogger: AppendOnlyAuditLogger | null = null;
  private dispatchGuard: MachineDispatchGuard | null = null;
  private worktrees: WorktreeManager | null = null;
  private gitDiff: GitDiffManager | null = null;
  private harnessCatalog: HarnessCatalogManager | null = null;
  private harnessAdapters: Map<HarnessId, HarnessAdapter> | null = null;
  private skillDiscovery: HarnessSkillDiscoveryService | null = null;
  private sessions: SessionManager | null = null;
  private ptyManager: PtyManager | null = null;
  private attachmentManager: AttachmentManager | null = null;
  private hubAttachmentBridge: MachineHubAttachmentBridge | null = null;
  private projectReader: ProjectReadManager | null = null;
  private projectFiles: ProjectFileManager | null = null;
  private scriptRunner: ProjectScriptRunner | null = null;
  private metricsMonitor: MachineMetricsMonitor | null = null;
  private hubSyncClient: MachineHubSyncClient | null = null;
  private server: LocalLoopbackServer | null = null;
  private config: MachineConfig | null = null;
  private machineId: string | null = null;
  private discovery: DaemonDiscoveryInfo | null = null;
  private startedAt: string | null = null;
  private status: MachineStatus = "offline";

  private readonly eventSubscribers = new Map<TransportConnection, EventSubscriber>();
  private readonly sessionSubscribers = new Map<
    string,
    Map<TransportConnection, SessionSubscriber>
  >();
  private readonly activeTurns = new Map<string, Promise<unknown>>();
  private inFlight = 0;
  private stopCommitted = false;
  private drainLease?: {
    owner: TransportConnection;
    lease: string;
    deadline: number;
    timer: NodeJS.Timeout;
  };
  private shutdownPromise: Promise<ShutdownResult> | null = null;

  constructor(options: MachineDaemonOptions = {}) {
    this.options = options;
    this.paths = resolveMachinePaths(options.baseDir);
    this.ownerId = randomUUID();
    this.maxCatchupLag = options.maxCatchupLag ?? GLOBAL_EVENTS_MAX_CATCHUP_LAG;
    this.sessionMaxCatchupLag = options.sessionMaxCatchupLag ?? SESSION_EVENTS_MAX_CATCHUP_LAG;
    this.version = options.version ?? "0.1.0";
  }

  getDiscoveryInfo(): DaemonDiscoveryInfo | null {
    return this.discovery;
  }

  getStatus(): MachineStatus {
    return this.status;
  }

  getShellEnv(): Record<string, string> {
    return this.shellEnv?.getEnv() ?? {};
  }

  getChildProcessEnv(extraEnv?: Readonly<Record<string, string | undefined>>): NodeJS.ProcessEnv {
    if (this.shellEnv !== null) {
      return this.shellEnv.buildChildEnv(extraEnv);
    }
    return { ...process.env, ...extraEnv };
  }

  getStore(): MachineStore {
    if (this.store === null) {
      throw new Error("MachineDaemon has not been started");
    }
    return this.store;
  }

  getAuditLogger(): AppendOnlyAuditLogger {
    if (this.auditLogger === null) {
      throw new Error("MachineDaemon has not been started");
    }
    return this.auditLogger;
  }

  private async auditedSourceRead(
    audit: Parameters<MachineDispatchGuard["assertOnlineSourceReadAllowed"]>[0],
    read: () => unknown,
  ): Promise<JsonObject> {
    const guard = this.getDispatchGuard();
    guard.assertOnlineSourceReadAllowed(audit);
    const result = await read();
    guard.recordOnlineSourceReadAllowed(audit);
    return result as JsonObject;
  }

  getDispatchGuard(): MachineDispatchGuard {
    if (this.dispatchGuard === null) {
      throw new Error("MachineDaemon has not been started");
    }
    return this.dispatchGuard;
  }

  getSessionManager(): SessionManager {
    if (this.sessions === null) {
      throw new Error("MachineDaemon has not been started");
    }
    return this.sessions;
  }

  getWorktreeManager(): WorktreeManager {
    if (this.worktrees === null) {
      throw new Error("MachineDaemon has not been started");
    }
    return this.worktrees;
  }

  getGitDiffManager(): GitDiffManager {
    if (this.gitDiff === null) {
      throw new Error("MachineDaemon has not been started");
    }
    return this.gitDiff;
  }

  getPtyManager(): PtyManager {
    if (this.ptyManager === null) {
      throw new Error("MachineDaemon has not been started");
    }
    return this.ptyManager;
  }

  getAttachmentManager(): AttachmentManager {
    if (this.attachmentManager === null) {
      throw new Error("MachineDaemon has not been started");
    }
    return this.attachmentManager;
  }

  getMetricsMonitor(): MachineMetricsMonitor {
    if (this.metricsMonitor === null) {
      throw new Error("MachineDaemon has not been started");
    }
    return this.metricsMonitor;
  }

  getHarnessCatalogManager(): HarnessCatalogManager {
    if (this.harnessCatalog === null) {
      throw new Error("MachineDaemon has not been started");
    }
    return this.harnessCatalog;
  }

  getHubSyncClient(): MachineHubSyncClient | null {
    return this.hubSyncClient;
  }

  getHubAttachmentBridge(): MachineHubAttachmentBridge | null {
    return this.hubAttachmentBridge;
  }

  async waitForHubSynced(timeoutMs = 10_000): Promise<void> {
    if (this.hubSyncClient === null) {
      throw new Error("MachineDaemon is not paired with a Hub");
    }
    await this.hubSyncClient.waitForSynced(timeoutMs);
  }

  getMachineState(): MachineState {
    if (
      this.config === null ||
      this.store === null ||
      this.machineId === null ||
      this.startedAt === null
    ) {
      throw new Error("MachineDaemon has not been started");
    }
    const effectivePolicy = this.dispatchGuard?.getEffectiveMachinePolicy();
    const panicLock = readPanicLock(this.paths.panicLockPath);
    return machineStateSchema.parse({
      machineId: this.machineId,
      name: this.config.name,
      platform: process.platform,
      arch: process.arch,
      ...(this.formFactor && { formFactor: this.formFactor }),
      status: this.status,
      epochId: this.store.getEpochId(),
      machineSeq: this.store.getLatestSeq(),
      localCeiling: this.config.localCeiling,
      ...(effectivePolicy !== undefined
        ? {
            effectiveAuthorizationLevel: effectivePolicy.effectiveAuthorizationLevel,
            effectiveMindMaxRuntimeMode: effectivePolicy.effectiveMindMaxRuntimeMode,
          }
        : {}),
      maxRuntimeMode: this.config.maxRuntimeMode,
      mindMaxRuntimeMode: this.config.mindMaxRuntimeMode,
      allowRemoteTerminal: this.config.allowRemoteTerminal,
      saveTerminalHistory: this.config.saveTerminalHistory ?? true,
      ...(panicLock !== null
        ? {
            panicLocked: true,
            ...(panicLock.reason !== undefined ? { panicReason: panicLock.reason } : {}),
            panicTriggeredAt: panicLock.triggeredAt,
          }
        : { panicLocked: false }),
      startedAt: this.startedAt,
      version: this.version,
    });
  }

  /**
   * Machine-side Emergency Panic Stop (Level 2):
   * 1. Atomically persists `~/.koto/userdata/panic.lock` (`0600`) so restarts stay locked `read-only`.
   * 2. Immediately interrupts ALL active `origin: "mind"` Coding Sessions (NEVER touching human sessions).
   * 3. Emits `panic.triggered` event (synced to loopback Clients and Hub if connected) and writes append-only audit.
   */
  async triggerPanicStop(
    params: PanicTriggerParams = {},
    options?: {
      readonly triggeredBy?: string;
      readonly source?: PanicSource;
      readonly isLocal?: boolean;
      readonly clientActionId?: string;
    },
  ): Promise<PanicTriggerResult> {
    if (this.store === null || this.machineId === null) {
      throw new KotoTransportError(
        createKotoError("internal_error", "MachineDaemon is not initialized", true),
      );
    }

    const nowMs = this.options.now ? this.options.now() : Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const isLocal = options?.isLocal ?? true;
    const source: PanicSource = isLocal
      ? (options?.source ?? params.source ?? "machine_rpc")
      : "hub_rpc";
    const reason = params.reason?.trim() || "panic_stop_triggered";
    const triggeredBy = !isLocal
      ? "hub"
      : (options?.triggeredBy ??
        (source === "machine_cli" ? "cli" : source === "hub_rpc" ? "hub" : "local_client"));

    // 1. Persist panic.lock atomically BEFORE cancelling sessions so no new Mind write can slip in.
    // Never allow a remote Hub trigger to downgrade an existing local CLI lock (`machine_cli`)
    // into a remotely clearable `hub_rpc` lock.
    const existingLock = readPanicLock(this.paths.panicLockPath);
    const lockRecord =
      !isLocal && existingLock !== null && existingLock.source === "machine_cli"
        ? existingLock
        : writePanicLockAtomic(this.paths.panicLockPath, {
            scope: params.scope ?? "machine",
            machineId: this.machineId,
            reason,
            triggeredBy,
            source,
            triggeredAt: nowIso,
          });

    // 2. Interrupt all active origin === "mind" sessions (strictly preserving human sessions)
    const interruption =
      this.sessions !== null
        ? await this.sessions.interruptMindActiveSessions(reason)
        : { interruptedSessionIds: [], skippedHumanSessionIds: [] };

    for (const sessionId of interruption.interruptedSessionIds) {
      const sess = this.store.getSession(sessionId);
      this.auditLogger?.append({
        eventType: "panic.session_interrupted",
        outcome: "cancelled",
        machineId: this.machineId,
        ...(sess !== undefined ? { projectId: sess.projectId } : {}),
        sessionId,
        ...(sess?.sourceMindSessionId !== undefined
          ? { sourceMindSessionId: sess.sourceMindSessionId }
          : {}),
        actor: "user",
        ...(options?.clientActionId !== undefined
          ? { clientActionId: options.clientActionId }
          : {}),
        method: "panic.trigger",
        reason,
        details: {
          source,
          triggeredBy,
        },
        nowMs,
      });
    }

    const panic = toPanicLockState(lockRecord, this.machineId);
    const updatedMachine = this.getMachineState();
    const machineSummary = {
      machineId: this.machineId,
      reachable: true,
      locked: true,
      interruptedSessionIds: interruption.interruptedSessionIds,
      skippedHumanSessionIds: interruption.skippedHumanSessionIds,
    };

    const panicEvent = this.store.appendEvent(
      "panic.triggered",
      {
        panic: panic as unknown as JsonObject,
        cancelledProposalIds: [],
        interruptedSessionIds: interruption.interruptedSessionIds,
        machineResults: [machineSummary as unknown as JsonObject],
        machine: updatedMachine as unknown as JsonObject,
        timestamp: nowIso,
      },
      {
        ...(options?.clientActionId !== undefined
          ? { clientActionId: options.clientActionId }
          : {}),
      },
    );
    this.broadcastEvent(panicEvent);

    this.auditLogger?.append({
      eventType: "panic.triggered",
      outcome: "allowed",
      machineId: this.machineId,
      ...(options?.clientActionId !== undefined ? { clientActionId: options.clientActionId } : {}),
      method: "panic.trigger",
      localCeiling: updatedMachine.localCeiling,
      effectiveAuthorizationLevel: updatedMachine.effectiveAuthorizationLevel ?? "read-only",
      reason,
      details: {
        scope: lockRecord.scope,
        source,
        triggeredBy,
        interruptedSessionIds: interruption.interruptedSessionIds,
        skippedHumanSessionIds: interruption.skippedHumanSessionIds,
      },
      nowMs,
    });

    return panicTriggerResultSchema.parse({
      panic,
      cancelledProposalIds: [],
      interruptedSessionIds: interruption.interruptedSessionIds,
      machineResults: [machineSummary],
      machine: updatedMachine,
      epochId: this.store.getEpochId(),
      seq: panicEvent.seq,
    });
  }

  /**
   * Explicitly clears `~/.koto/userdata/panic.lock` on this Machine, broadcasts `panic.cleared`
   * (syncing to Hub if connected), and records an append-only audit entry.
   */
  clearPanicStop(
    params: PanicClearParams = {},
    options?: {
      readonly clearedBy?: string;
      readonly source?: PanicSource;
      readonly isLocal?: boolean;
      readonly clientActionId?: string;
    },
  ): PanicClearResult {
    if (this.store === null || this.machineId === null) {
      throw new KotoTransportError(
        createKotoError("internal_error", "MachineDaemon is not initialized", true),
      );
    }

    const nowMs = this.options.now ? this.options.now() : Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const isLocal = options?.isLocal ?? true;
    const source: PanicSource = isLocal
      ? (options?.source ?? params.source ?? "machine_rpc")
      : "hub_rpc";
    const reason = params.reason?.trim() || "panic_stop_cleared";
    const clearedBy = !isLocal
      ? "hub"
      : (options?.clearedBy ??
        (source === "machine_cli" ? "cli" : source === "hub_rpc" ? "hub" : "local_client"));

    // Local CLI locks (`source === "machine_cli"`, including fail-closed corrupt locks)
    // can ONLY be cleared locally (`koto-machine panic clear` or local loopback).
    const existingLock = readPanicLock(this.paths.panicLockPath);
    if (!isLocal && existingLock !== null && existingLock.source === "machine_cli") {
      this.auditLogger?.append({
        eventType: "policy.denied",
        outcome: "denied",
        machineId: this.machineId,
        ...(options?.clientActionId !== undefined
          ? { clientActionId: options.clientActionId }
          : {}),
        method: "panic.clear",
        ...(this.config !== null ? { localCeiling: this.config.localCeiling } : {}),
        effectiveAuthorizationLevel: "read-only",
        reason: "remote_cannot_clear_machine_cli_panic_lock",
        details: {
          lockSource: existingLock.source,
          enforcedSource: source,
          ...(params.source !== undefined ? { requestedSource: params.source } : {}),
        },
        nowMs,
      });
      throw new KotoTransportError(
        createKotoError(
          "forbidden",
          'Remote Hub cannot clear local CLI panic.lock (source="machine_cli"); clear locally via "koto-machine panic clear"',
          false,
          {
            reason: "remote_cannot_clear_machine_cli_panic_lock",
            lockSource: existingLock.source,
          },
        ),
      );
    }

    const wasLocked = clearPanicLockAtomic(this.paths.panicLockPath);
    const panic = toPanicLockState(null, this.machineId, {
      clearedAt: nowIso,
      clearedBy,
      reason,
      source,
    });
    const updatedMachine = this.getMachineState();
    const machineSummary = {
      machineId: this.machineId,
      reachable: true,
      locked: false,
      interruptedSessionIds: [],
    };

    const clearedEvent = this.store.appendEvent(
      "panic.cleared",
      {
        panic: panic as unknown as JsonObject,
        machineResults: [machineSummary as unknown as JsonObject],
        machine: updatedMachine as unknown as JsonObject,
        timestamp: nowIso,
      },
      {
        ...(options?.clientActionId !== undefined
          ? { clientActionId: options.clientActionId }
          : {}),
      },
    );
    this.broadcastEvent(clearedEvent);

    this.auditLogger?.append({
      eventType: "panic.cleared",
      outcome: "allowed",
      machineId: this.machineId,
      ...(options?.clientActionId !== undefined ? { clientActionId: options.clientActionId } : {}),
      method: "panic.clear",
      localCeiling: updatedMachine.localCeiling,
      ...(updatedMachine.effectiveAuthorizationLevel !== undefined
        ? { effectiveAuthorizationLevel: updatedMachine.effectiveAuthorizationLevel }
        : {}),
      reason,
      details: {
        source,
        clearedBy,
        wasLocked,
      },
      nowMs,
    });

    return panicClearResultSchema.parse({
      panic,
      machineResults: [machineSummary],
      machine: updatedMachine,
      epochId: this.store.getEpochId(),
      seq: clearedEvent.seq,
    });
  }

  getPanicStatus(): PanicStatusResult {
    if (this.store === null || this.machineId === null) {
      throw new KotoTransportError(
        createKotoError("internal_error", "MachineDaemon is not initialized", true),
      );
    }
    const lockRecord = readPanicLock(this.paths.panicLockPath);
    const machinePanic = toPanicLockState(lockRecord, this.machineId);
    return panicStatusResultSchema.parse({
      global: {
        active: lockRecord?.scope === "global" && lockRecord.active === true,
        scope: "global",
        ...(lockRecord?.scope === "global" && lockRecord.reason !== undefined
          ? { reason: lockRecord.reason }
          : {}),
        ...(lockRecord?.scope === "global" ? { triggeredAt: lockRecord.triggeredAt } : {}),
      },
      machines: [machinePanic],
      epochId: this.store.getEpochId(),
      seq: this.store.getLatestSeq(),
    });
  }

  getDirectorySnapshot(): MachineDirectorySnapshot {
    if (this.store === null) {
      throw new Error("MachineDaemon has not been started");
    }
    return machineDirectorySnapshotSchema.parse({
      epochId: this.store.getEpochId(),
      machineSeq: this.store.getLatestSeq(),
      machine: this.getMachineState(),
      projects: this.store.listProjects(),
      sessions: this.store.listSessions(),
      worktrees: this.store.listWorktrees(),
      ...(this.harnessCatalog !== null ? { harnessCatalog: this.harnessCatalog.getCatalog() } : {}),
      generatedAt: new Date().toISOString(),
    });
  }

  /**
   * Registers an in-flight turn so SIGTERM graceful drain waits for it to finish
   * (up to drainTimeoutMs, default 60s).
   */
  trackActiveTurn<T>(turnId: string, promise: Promise<T>): Promise<T> {
    const tracked = promise.finally(() => {
      if (this.activeTurns.get(turnId) === tracked) {
        this.activeTurns.delete(turnId);
      }
    });
    this.activeTurns.set(turnId, tracked);
    return tracked;
  }

  getActiveTurnCount(): number {
    return this.activeTurns.size;
  }

  private getDiskSpaceCheckOptions(): DiskSpaceCheckOptions {
    return {
      ...(this.options.minFreeDiskBytes !== undefined
        ? { minFreeBytes: this.options.minFreeDiskBytes }
        : {}),
      ...(this.options.getFreeDiskBytes !== undefined
        ? { getFreeBytes: this.options.getFreeDiskBytes }
        : {}),
    };
  }

  async start(): Promise<DaemonDiscoveryInfo> {
    if (this.discovery !== null) {
      return this.discovery;
    }

    ensureProcessOutboundStabilityPatches();
    const formFactor = detectFormFactor();

    const diskSpaceCheck = this.getDiskSpaceCheckOptions();
    ensureMachineDirectories(this.paths);
    assertSufficientDiskSpace(this.paths.userdataDir, diskSpaceCheck);

    // 1. Acquire kernel-backed SQLite BEGIN EXCLUSIVE single-instance lock FIRST
    this.lock = SingleInstanceLock.acquire({
      dbPath: this.paths.daemonOwnerDbPath,
      ownerId: this.ownerId,
      ...(this.options.watchdogIntervalMs !== undefined
        ? { watchdogIntervalMs: this.options.watchdogIntervalMs }
        : {}),
      onLockLost: () => {
        void this.shutdown({ reason: "lock_lost", drainTimeoutMs: 5_000 });
      },
    });

    try {
      // 2. Zero-blocking shell env cache load + background login shell refresh
      this.shellEnv = new ShellEnvManager({
        cachePath: this.paths.shellEnvCachePath,
        serviceEnvPath: this.paths.serviceEnvPath,
        ...(this.options.shell !== undefined ? { shell: this.options.shell } : {}),
        ...(this.options.shellCapturer !== undefined
          ? { capturer: this.options.shellCapturer }
          : {}),
        diskSpaceCheck,
      });
      this.shellEnv.loadCachedSync();
      const shellRefresh = this.shellEnv
        .refreshInBackground()
        .catch(() => undefined)
        .finally(() => {
          if (this.initialShellEnvRefreshPromise === shellRefresh) {
            this.initialShellEnvRefreshPromise = null;
          }
        });
      this.initialShellEnvRefreshPromise = shellRefresh;

      // 3. Load config.json and cold-start exclusive machine-id secret
      this.config = loadOrCreateMachineConfig(this.paths.configPath, undefined, diskSpaceCheck);
      this.machineId = ensureExclusiveSecretFile(
        this.paths.machineIdPath,
        () => randomUUID(),
        0o600,
        diskSpaceCheck,
      );

      // 4. Open machine.db, run schema migrations & crash-recover any interrupted turns
      this.store = new MachineStore({
        dbPath: this.paths.machineDbPath,
        machineId: this.machineId,
        ...(this.options.retentionMaxCount !== undefined
          ? { retentionMaxCount: this.options.retentionMaxCount }
          : {}),
        ...(this.options.retentionMaxAgeMs !== undefined
          ? { retentionMaxAgeMs: this.options.retentionMaxAgeMs }
          : {}),
        appVersion: this.version,
        diskSpaceCheck,
      });
      this.store.recoverInterruptedSessionsOnBoot();

      const nowFn = this.options.now ?? (() => Date.now());
      this.auditLogger = new AppendOnlyAuditLogger({
        auditDir: this.paths.auditDir,
        side: "machine",
        now: nowFn,
      });
      this.dispatchGuard = new MachineDispatchGuard({
        getMachineId: () => {
          if (this.machineId === null) {
            throw new Error("MachineDaemon machineId not initialized");
          }
          return this.machineId;
        },
        getConfig: () => {
          if (this.config === null) {
            throw new Error("MachineDaemon config not initialized");
          }
          return this.config;
        },
        getStore: () => this.getStore(),
        getPanicLock: () => readPanicLock(this.paths.panicLockPath),
        audit: this.auditLogger,
        now: nowFn,
      });

      // 4b. Initialize HarnessAdapter registry & SessionManager (AcpHarnessAdapter for agy acp)
      const adapters = new Map<HarnessId, HarnessAdapter>();
      if (this.options.harnessAdapters !== undefined) {
        for (const [id, adapter] of this.options.harnessAdapters) {
          adapters.set(id, adapter);
        }
      }
      if (!adapters.has("antigravity")) {
        adapters.set(
          "antigravity",
          new AntigravityHarnessAdapter({
            settingsDirectory: this.paths.userdataDir,
            ...this.options.acpOptions,
            getEnv: () => this.getChildProcessEnv(),
            ...(this.options.acpOptions?.listSkills === undefined
              ? {
                  listSkills: async (cwd: string) =>
                    this.skillDiscovery !== null
                      ? (await this.skillDiscovery.listSkills({ harnessId: "antigravity", cwd }))
                          .skills
                      : [],
                }
              : {}),
          }),
        );
      }
      if (!adapters.has("acp")) {
        adapters.set(
          "acp",
          new AcpHarnessAdapter({
            ...this.options.acpOptions,
            harnessId: "acp",
            getEnv: () => this.getChildProcessEnv(),
            ...(this.options.acpOptions?.listSkills === undefined
              ? {
                  listSkills: async (cwd: string) =>
                    this.skillDiscovery !== null
                      ? (await this.skillDiscovery.listSkills({ harnessId: "acp", cwd })).skills
                      : [],
                }
              : {}),
          }),
        );
      }
      if (!adapters.has("codex")) {
        adapters.set(
          "codex",
          new CodexHarnessAdapter({
            harnessId: "codex",
            ...this.options.codexOptions,
            getEnv: () => this.getChildProcessEnv(),
          }),
        );
      }
      if (!adapters.has("claude")) {
        adapters.set(
          "claude",
          new ClaudeHarnessAdapter({
            harnessId: "claude",
            ...this.options.claudeOptions,
            getEnv: () => this.getChildProcessEnv(),
            ...(this.options.claudeOptions?.listSkills === undefined
              ? {
                  listSkills: async (cwd: string) =>
                    this.skillDiscovery !== null
                      ? (await this.skillDiscovery.listSkills({ harnessId: "claude", cwd })).skills
                      : [],
                }
              : {}),
          }),
        );
      }
      if (!adapters.has("cursor")) {
        adapters.set(
          "cursor",
          new CursorHarnessAdapter({
            ...this.options.cursorOptions,
            authPath: this.paths.cursorAuthPath,
            getEnv: () => this.getChildProcessEnv(),
            ...(this.options.cursorOptions?.listSkills === undefined
              ? {
                  listSkills: async (cwd: string) =>
                    this.skillDiscovery !== null
                      ? (await this.skillDiscovery.listSkills({ harnessId: "cursor", cwd })).skills
                      : [],
                }
              : {}),
            ...(this.options.cursorOptions?.onAuthChanged === undefined
              ? {
                  onAuthChanged: async () => {
                    await this.harnessCatalog?.refreshCatalog(["cursor"]);
                  },
                }
              : {}),
            ...(this.options.cursorOptions?.diskSpaceCheck === undefined &&
            diskSpaceCheck !== undefined
              ? { diskSpaceCheck }
              : {}),
          }),
        );
      }
      this.harnessAdapters = adapters;
      for (const [id, adapter] of adapters) {
        if (adapter.compactContext && adapter.getDefaultCapabilities().compactContext)
          this.store.backfillCompactCapability(id);
      }

      const codexAdapter = adapters.get("codex");
      this.skillDiscovery = new HarnessSkillDiscoveryService({
        getEnv: () => this.getChildProcessEnv(),
        cursorAuthPath: this.paths.cursorAuthPath,
        ...(codexAdapter instanceof CodexHarnessAdapter ? { codexAdapter } : {}),
        now: nowFn,
        ...this.options.skillDiscoveryOptions,
      });

      this.worktrees = new WorktreeManager({
        store: this.store,
        worktreesDir: this.paths.worktreesDir,
        getEnv: () => this.getChildProcessEnv(),
        onMachineEvent: (ev) => this.broadcastEvent(ev),
        ...(this.options.worktreeSetupCommandTimeoutMs !== undefined
          ? { setupCommandTimeoutMs: this.options.worktreeSetupCommandTimeoutMs }
          : {}),
      });

      this.gitDiff = new GitDiffManager({
        store: this.store,
        getEnv: () => this.getChildProcessEnv(),
        onSessionEvent: (sessionId, ev) => this.broadcastSessionEvent(sessionId, ev),
        onMachineEvent: (ev) => this.broadcastEvent(ev),
      });

      this.projectReader = new ProjectReadManager({
        store: this.store,
        getEnv: () => this.getChildProcessEnv(),
      });

      this.projectFiles = new ProjectFileManager({
        getEnv: () => this.getChildProcessEnv(),
        now: nowFn,
        ...this.options.projectFileOptions,
      });

      this.scriptRunner = new ProjectScriptRunner({
        store: this.store,
        getEnv: () => this.getChildProcessEnv(),
        ...(this.options.scriptDefaultTimeoutMs !== undefined
          ? { defaultTimeoutMs: this.options.scriptDefaultTimeoutMs }
          : {}),
      });

      this.metricsMonitor = new MachineMetricsMonitor({
        machineId: this.machineId,
        ...(this.options.metricsIntervalMs !== undefined
          ? { defaultIntervalMs: this.options.metricsIntervalMs }
          : {}),
        ...(this.options.metricsAllowUnclampedInterval !== undefined
          ? { allowUnclampedInterval: this.options.metricsAllowUnclampedInterval }
          : {}),
        ...(this.options.metricsSampler !== undefined
          ? { sampler: this.options.metricsSampler }
          : {}),
      });

      this.ptyManager = new PtyManager({
        historyPath: `${this.paths.machineDbPath}.terminals`,
        saveHistory: () => this.config?.saveTerminalHistory !== false,
        store: this.store,
        getChildProcessEnv: (extra) => this.getChildProcessEnv(extra),
        getAllowRemoteTerminal: () => this.config?.allowRemoteTerminal ?? false,
        ...(this.options.shell !== undefined ? { defaultShell: this.options.shell } : {}),
        ...(this.options.ptyBackend !== undefined ? { backend: this.options.ptyBackend } : {}),
      });

      this.attachmentManager = new AttachmentManager({
        store: this.store,
        storageDir: this.paths.tmpAttachmentsDir,
        ...(this.options.attachmentMaxFileBytes !== undefined
          ? { maxFileBytes: this.options.attachmentMaxFileBytes }
          : {}),
        ...(this.options.attachmentTtlMs !== undefined
          ? { ttlMs: this.options.attachmentTtlMs }
          : {}),
        ...(this.options.attachmentCleanupIntervalMs !== undefined
          ? { cleanupIntervalMs: this.options.attachmentCleanupIntervalMs }
          : {}),
        ...(this.options.attachmentNow !== undefined ? { now: this.options.attachmentNow } : {}),
        diskSpaceCheck,
      });
      this.attachmentManager.startCleanupLoop();

      this.harnessCatalog = new HarnessCatalogManager({
        cachePath: this.paths.harnessCatalogCachePath,
        adapters,
        getHarnessConfigs: () => {
          if (this.config === null) {
            throw new Error("MachineConfig not loaded");
          }
          return this.config.harnesses;
        },
        ...(this.options.harnessProbeTimeoutMs !== undefined
          ? { probeTimeoutMs: this.options.harnessProbeTimeoutMs }
          : {}),
        diskSpaceCheck,
        onCatalogUpdated: (catalog) => {
          if (this.store === null || this.status === "offline") {
            return;
          }
          try {
            const ev = this.store.appendEvent("harness.catalog.updated", {
              catalog: catalog as unknown as JsonObject,
            });
            this.broadcastEvent(ev);
          } catch {
            // Do not fail catalog refresh if disk guard rejects event log write
          }
        },
      });
      this.harnessCatalog.loadCachedSync();

      this.sessions = new SessionManager({
        getMachineName: () => this.config?.name,
        store: this.store,
        worktrees: this.worktrees,
        attachments: this.attachmentManager,
        adapters,
        harnessCatalog: this.harnessCatalog,
        getMaxRuntimeMode: () => this.config?.maxRuntimeMode ?? "approval-required",
        getMindMaxRuntimeMode: () =>
          this.dispatchGuard?.getEffectiveMachinePolicy().effectiveMindMaxRuntimeMode ??
          this.config?.mindMaxRuntimeMode ??
          "approval-required",
        ...(this.options.sessionIdleUnloadMs !== undefined
          ? { idleUnloadMs: this.options.sessionIdleUnloadMs }
          : {}),
        ...(this.options.streamThrottleIntervalMs !== undefined
          ? { streamThrottleIntervalMs: this.options.streamThrottleIntervalMs }
          : {}),
        ...(this.options.streamThrottleMaxBytes !== undefined
          ? { streamThrottleMaxBytes: this.options.streamThrottleMaxBytes }
          : {}),
        trackActiveTurn: (turnId, promise) => this.trackActiveTurn(turnId, promise),
        onMachineEvent: (ev) => this.broadcastEvent(ev),
        onSessionEvent: (sessionId, ev) => this.broadcastSessionEvent(sessionId, ev),
        onSessionEphemeral: (sessionId, frame) => this.broadcastSessionEphemeral(sessionId, frame),
        closeSessionPtys: async (sessionId) => {
          await this.ptyManager?.closeAllForSession(sessionId, "closed");
        },
        onSessionDeleted: (sessionId) => {
          this.ptyManager?.forgetSession(sessionId);
          this.sessionSubscribers.delete(sessionId);
        },
        ...(this.options.onPermissionRequest !== undefined
          ? { onPermissionRequest: this.options.onPermissionRequest }
          : {}),
      });

      // 5. Start LocalLoopbackServer on 127.0.0.1 with one-time Bearer token
      const loopbackToken = randomBytes(32).toString("hex");
      const port = this.options.port ?? this.config.loopbackPort;

      this.server = LocalLoopbackAdapter.createServer({
        port,
        auth: { token: loopbackToken },
        handshake: {
          role: "machine",
          epochId: this.store.getEpochId(),
          allowedPeerRoles: ["client"],
          capabilities: [...MACHINE_DAEMON_CAPABILITIES],
        },
        httpRequestHandler: (req, res) => {
          if (this.attachmentManager === null) {
            res.statusCode = 503;
            res.end();
            return;
          }
          return this.attachmentManager.handleHttpRequest(req, res);
        },
      });

      this.server.onConnection((conn) => {
        this.attachConnection(conn);
      });

      this.formFactor = await formFactor;
      const listenResult = await this.server.listen();
      this.startedAt = new Date().toISOString();
      this.status = "online";

      // 6. Publish userdata/daemon.json ONLY AFTER listener & DB migrations are ready
      const discovery = daemonDiscoveryInfoSchema.parse({
        ownerId: this.ownerId,
        machineId: this.machineId,
        pid: process.pid,
        host: listenResult.host,
        port: listenResult.port,
        wsUrl: listenResult.url,
        loopbackToken,
        epochId: this.store.getEpochId(),
        protocolVersion: PROTOCOL_VERSION,
        startedAt: this.startedAt,
        managedBy: this.options.managedBy ?? "cli",
        ...(this.options.executablePath !== undefined
          ? { executablePath: this.options.executablePath }
          : {}),
        version: this.version,
      });

      writeFileAtomic(this.paths.daemonJsonPath, `${JSON.stringify(discovery, null, 2)}\n`, {
        mode: 0o600,
        diskSpaceCheck,
      });
      this.discovery = discovery;

      // 7. If paired with a Hub, automatically maintain a single outbound WSS StreamMux connection
      // without blocking local loopback startup (ADR-0001).
      if (this.options.autoConnectHub !== false) {
        try {
          const hubCreds = loadHubCredentials(this.paths.hubCredentialsPath);
          if (hubCreds !== null) {
            await this.connectHubFromCredentials(hubCreds);
          }
        } catch {
          // Do not block local loopback ADE startup if hub-credentials.json is unreadable
        }
      }

      const shouldDeferFirstLaunchAppManagedProbe =
        this.options.managedBy === "app" && !existsSync(this.paths.harnessCatalogCachePath);
      if (
        this.options.autoProbeHarnessesOnStart === true &&
        !shouldDeferFirstLaunchAppManagedProbe
      ) {
        const pendingShellRefresh = this.initialShellEnvRefreshPromise;
        if (pendingShellRefresh !== null) {
          void pendingShellRefresh.finally(() => {
            if (this.status === "online") {
              void this.harnessCatalog?.refreshInBackground();
            }
          });
        } else {
          void this.harnessCatalog?.refreshInBackground();
        }
      }
      return discovery;
    } catch (err) {
      await this.cleanupResources();
      throw err;
    }
  }

  private async connectHubFromCredentials(hubCreds: MachineHubCredentials): Promise<void> {
    if (this.store === null) {
      return;
    }

    if (this.hubSyncClient !== null) {
      const prevSync = this.hubSyncClient;
      this.hubSyncClient = null;
      try {
        await prevSync.close();
      } catch {
        // ignore previous hub connection close errors
      }
    }
    if (this.hubAttachmentBridge !== null) {
      this.hubAttachmentBridge.stop();
      this.hubAttachmentBridge = null;
      this.attachmentManager?.setHubBridge(null);
    }

    const diskSpaceCheck = this.getDiskSpaceCheckOptions();
    this.hubAttachmentBridge = new MachineHubAttachmentBridge({
      credentials: hubCreds,
      store: this.store,
      storageDir: this.paths.tmpAttachmentsDir,
      hasActiveTurns: () => this.activeTurns.size > 0,
      isHubConnected: () => this.hubSyncClient?.isSynced ?? false,
      ...(this.options.attachmentMaxFileBytes !== undefined
        ? { maxFileBytes: this.options.attachmentMaxFileBytes }
        : {}),
      ...(this.options.attachmentTtlMs !== undefined
        ? { ttlMs: this.options.attachmentTtlMs }
        : {}),
      ...(this.options.hubAttachmentBackupYieldMs !== undefined
        ? { backupYieldMs: this.options.hubAttachmentBackupYieldMs }
        : {}),
      ...(this.options.hubAttachmentBackupRetryDelayMs !== undefined
        ? { backupRetryDelayMs: this.options.hubAttachmentBackupRetryDelayMs }
        : {}),
      ...(this.options.attachmentNow !== undefined ? { now: this.options.attachmentNow } : {}),
      ...(this.options.hubAttachmentFetchFn !== undefined
        ? { fetchFn: this.options.hubAttachmentFetchFn }
        : {}),
      diskSpaceCheck,
    });
    this.attachmentManager?.setHubBridge(this.hubAttachmentBridge);

    this.hubSyncClient = new MachineHubSyncClient({
      credentials: hubCreds,
      store: this.store,
      capabilities: [...MACHINE_DAEMON_CAPABILITIES],
      getMachineState: () => this.getMachineState(),
      attachRemoteConnection: (conn) => this.attachConnection(conn),
      onSynced: () => {
        this.hubAttachmentBridge?.notifyHubConnected();
      },
      ...(this.options.hubBackoff !== undefined ? { backoff: this.options.hubBackoff } : {}),
      ...(this.options.hubBackfillYieldMs !== undefined
        ? { backfillYieldMs: this.options.hubBackfillYieldMs }
        : {}),
      ...(this.options.hubBackfillMaxBatchEvents !== undefined
        ? { backfillMaxBatchEvents: this.options.hubBackfillMaxBatchEvents }
        : {}),
      ...(this.options.hubBackfillMaxBatchBytes !== undefined
        ? { backfillMaxBatchBytes: this.options.hubBackfillMaxBatchBytes }
        : {}),
    });
    this.hubSyncClient.start();
  }

  /**
   * Executes graceful drain (up to 60s default) for active turns, then cleanly tears down
   * daemon.json (only if owned by this instance), WebSocket server, machine.db, and instance lock.
   */
  shutdown(options?: {
    readonly reason?: string;
    readonly drainTimeoutMs?: number;
  }): Promise<ShutdownResult> {
    if (this.shutdownPromise !== null) {
      return this.shutdownPromise;
    }

    const drainTimeoutMs =
      options?.drainTimeoutMs ??
      this.options.drainTimeoutMs ??
      this.config?.drainTimeoutMs ??
      DEFAULT_DRAIN_TIMEOUT_MS;

    this.releaseDrain();
    this.shutdownPromise = (async (): Promise<ShutdownResult> => {
      let drained = true;
      let timedOutTurnIds: string[] = [];

      if (this.status === "online") {
        this.status = "draining";
        if (this.store !== null) {
          try {
            const ev = this.store.appendEvent("machine.status_changed", {
              machine: this.getMachineState() as unknown as JsonObject,
            });
            this.broadcastEvent(ev);
            if (this.hubSyncClient !== null) {
              await this.hubSyncClient.flushDrainingStatus(ev, Math.min(500, drainTimeoutMs));
            }
          } catch {
            // Do not block graceful shutdown if disk is full while emitting draining status.
          }
        }
      }

      if (this.activeTurns.size > 0) {
        const drainResult = await this.waitForActiveTurns(drainTimeoutMs);
        drained = drainResult.drained;
        timedOutTurnIds = drainResult.timedOutTurnIds;
        if (!drained && this.options.onDrainTimeout !== undefined) {
          await this.options.onDrainTimeout(timedOutTurnIds);
        }
      }

      await this.cleanupResources();
      this.status = "offline";
      return { drained, timedOutTurnIds };
    })();

    return this.shutdownPromise;
  }

  private async waitForActiveTurns(
    timeoutMs: number,
  ): Promise<{ readonly drained: boolean; readonly timedOutTurnIds: string[] }> {
    const deadline = Date.now() + timeoutMs;

    while (this.activeTurns.size > 0) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        return {
          drained: false,
          timedOutTurnIds: [...this.activeTurns.keys()],
        };
      }

      const currentBatch = [...this.activeTurns.values()];
      let timer: ReturnType<typeof setTimeout> | null = null;
      const timedOut = await Promise.race([
        Promise.allSettled(currentBatch).then(() => false),
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(true), remaining);
          timer.unref();
        }),
      ]);
      if (timer !== null) {
        clearTimeout(timer);
      }
      if (timedOut && this.activeTurns.size > 0) {
        return {
          drained: false,
          timedOutTurnIds: [...this.activeTurns.keys()],
        };
      }
    }

    return { drained: true, timedOutTurnIds: [] };
  }

  private async cleanupResources(): Promise<void> {
    this.removeOwnDaemonJson();
    this.eventSubscribers.clear();
    this.sessionSubscribers.clear();

    if (this.hubSyncClient !== null) {
      const syncClient = this.hubSyncClient;
      this.hubSyncClient = null;
      try {
        await syncClient.close();
      } catch {
        // ignore
      }
    }

    if (this.metricsMonitor !== null) {
      this.metricsMonitor.stop();
      this.metricsMonitor = null;
    }

    if (this.scriptRunner !== null) {
      this.scriptRunner.stop();
      this.scriptRunner = null;
    }

    this.projectReader?.searches.stop();
    this.projectReader = null;

    if (this.hubAttachmentBridge !== null) {
      this.hubAttachmentBridge.stop();
      this.hubAttachmentBridge = null;
    }

    if (this.attachmentManager !== null) {
      this.attachmentManager.setHubBridge(null);
      this.attachmentManager.stopCleanupLoop();
      this.attachmentManager = null;
    }

    if (this.ptyManager !== null) {
      const ptyManager = this.ptyManager;
      this.ptyManager = null;
      try {
        await ptyManager.dispose();
      } catch {
        // ignore
      }
    }

    if (this.sessions !== null) {
      const sessions = this.sessions;
      this.sessions = null;
      try {
        await sessions.dispose();
      } catch {
        // ignore
      }
    }

    if (this.harnessCatalog !== null) {
      this.harnessCatalog.stop();
      this.harnessCatalog = null;
    }
    this.harnessAdapters = null;

    if (this.server !== null) {
      const server = this.server;
      this.server = null;
      try {
        await server.close();
      } catch {
        // ignore
      }
    }

    this.gitDiff?.dispose();
    this.gitDiff = null;
    this.initialShellEnvRefreshPromise = null;
    if (this.shellEnv !== null) {
      this.shellEnv.stop();
      this.shellEnv = null;
    }

    if (this.store !== null) {
      const store = this.store;
      this.store = null;
      try {
        store.close();
      } catch {
        // ignore
      }
    }

    if (this.lock !== null) {
      const lock = this.lock;
      this.lock = null;
      lock.release();
    }

    this.discovery = null;
  }

  private removeOwnDaemonJson(): void {
    if (!existsSync(this.paths.daemonJsonPath)) {
      return;
    }
    try {
      const raw = JSON.parse(readFileSync(this.paths.daemonJsonPath, "utf8")) as {
        ownerId?: unknown;
      };
      if (raw.ownerId === this.ownerId) {
        unlinkSync(this.paths.daemonJsonPath);
      }
    } catch {
      // Do not remove if unreadable or owned by another instance
    }
  }

  attachConnection(connection: TransportConnection): StreamMux {
    const mux = connection.createStreamMux();

    mux.onRequest(async (req, timing) => {
      const started = performance.now();
      try {
        if (req.method === "machine.drain" || req.method === "machine.status") {
          return await this.handleRpcRequest(req, connection, mux);
        }
        // Include work accepted before the lease, even before its first turn is registered.
        this.inFlight++;
        try {
          return await this.handleRpcRequest(req, connection, mux);
        } finally {
          this.inFlight--;
        }
      } finally {
        if (!connection.isLocal) timing.machineMs = performance.now() - started;
      }
    });
    mux.onSubscribe((sub) => {
      void this.handleSubscribe(connection, mux, sub);
    });
    mux.onUnsubscribe((unsub) => {
      this.handleUnsubscribe(connection, unsub);
    });
    mux.onPtyStream((stream) => {
      if (!connection.isLocal && !(this.config?.allowRemoteTerminal ?? false)) {
        this.dispatchGuard?.recordRemotePtyDenied({
          method: "pty.stream",
          adapterId: connection.adapterId,
          ptyId: stream.ptyId,
        });
        stream.close(
          createKotoError(
            "forbidden",
            "Remote interactive PTY is disabled on this machine (allowRemoteTerminal=false)",
            false,
            {
              allowRemoteTerminal: false,
              adapterId: connection.adapterId,
            },
          ),
        );
      }
    });
    connection.onClose(() => {
      if (this.drainLease?.owner === connection) this.releaseDrain();
      this.eventSubscribers.delete(connection);
      this.removeConnectionFromSessionSubscribers(connection);
      this.metricsMonitor?.removeConnection(connection);
      this.serviceStreams.disconnect(connection);
      this.ptyManager?.disconnect(connection);
    });

    return mux;
  }

  private async handleRpcRequest(
    req: ReqFrame,
    connection: TransportConnection,
    mux: StreamMux,
  ): Promise<JsonValue | undefined> {
    if (this.store === null || this.config === null) {
      throw new KotoTransportError(
        createKotoError("internal_error", "Machine daemon is not initialized", true),
      );
    }

    try {
      switch (req.method) {
        case "dev.service": {
          this.assertAcceptingMutations();
          const params = req.params ?? {};
          const { sessionId, machineId, expectedMachineId } = params;
          if (
            !this.machineId ||
            (machineId ?? expectedMachineId) !== this.machineId ||
            typeof sessionId !== "string" ||
            this.store.getSession(sessionId)?.machineId !== this.machineId ||
            readPanicLock(this.paths.panicLockPath) !== null ||
            hasMindAttribution(params)
          )
            throw new KotoTransportError(
              createKotoError("forbidden", "Service unavailable", false),
            );
          return await this.serviceStreams.request(connection, {
            ...params,
            machineId: this.machineId,
          });
        }
        case "machine.status": {
          return machineStatusResultSchema.parse({
            machine: this.getMachineState(),
          }) as unknown as JsonObject;
        }

        case "machine.enroll": {
          this.assertAcceptingMutations();
          if (!connection.isLocal) {
            throw new KotoTransportError(
              createKotoError(
                "forbidden",
                "Machine enrollment is only permitted over local loopback connections",
                false,
              ),
            );
          }
          const params = machineEnrollParamsSchema.parse(req.params ?? {});
          const enrolled = await enrollMachineWithHub({
            enrollUri: params.enrollUri,
            paths: this.paths,
            ...(params.deviceName !== undefined ? { deviceName: params.deviceName } : {}),
            ...(params.force !== undefined ? { force: params.force } : {}),
            ...(this.options.enrollFetchFn !== undefined
              ? { fetchFn: this.options.enrollFetchFn }
              : {}),
            diskSpaceCheck: this.getDiskSpaceCheckOptions(),
          });
          if (this.options.autoConnectHub !== false) {
            const hubCreds = loadHubCredentials(this.paths.hubCredentialsPath);
            if (hubCreds !== null) {
              await this.connectHubFromCredentials(hubCreds);
            }
          }
          return machineEnrollResultSchema.parse({
            machineId: enrolled.machineId,
            deviceName: enrolled.deviceName,
            hubId: enrolled.hubId,
            hubUrl: enrolled.hubUrl,
            wsUrl: enrolled.wsUrl,
            epochId: enrolled.epochId,
            enrolledAt: enrolled.enrolledAt,
          }) as unknown as JsonObject;
        }

        case "machine.drain": {
          if (!connection.isLocal || connection.adapterId !== "local-loopback") {
            throw new KotoTransportError(
              createKotoError("forbidden", "仅允许在本机管理后台服务", false),
            );
          }
          const parsed = machineDrainParamsSchema.safeParse(req.params);
          if (!parsed.success)
            throw new KotoTransportError(createKotoError("invalid_request", "停服请求无效", false));
          const params = parsed.data;
          const state = machineDrainPreflightSchema.parse({
            activeTurns: this.activeTurns.size,
            pendingApprovals: this.store.listRuntimeRequests({ status: "pending" }).length,
            activeTerminals: this.ptyManager?.getActivePtyCount() ?? 0,
            inFlight: this.inFlight,
            draining: this.status !== "online" || this.stopCommitted || this.drainActive(),
          });
          if (params.action === "preflight") return state;
          if (params.action === "begin") {
            if (state.draining || (!params.wait && machineDrainBusy(state)))
              return machineDrainStatusSchema.enum.busy;
            const timer = setTimeout(() => this.releaseDrain(), MACHINE_DRAIN_TIMEOUT_MS);
            timer.unref();
            this.drainLease = {
              owner: connection,
              lease: params.lease,
              deadline: Date.now() + MACHINE_DRAIN_TIMEOUT_MS,
              timer,
            };
            return machineDrainStatusSchema.enum.started;
          }
          if (this.drainLease?.owner !== connection || this.drainLease.lease !== params.lease)
            return machineDrainStatusSchema.enum.expired;
          if (params.action === "cancel") {
            this.releaseDrain();
            return machineDrainStatusSchema.enum.cancelled;
          }
          if (machineDrainBusy(state) && !params.confirmInterrupt)
            return machineDrainStatusSchema.enum.busy;
          // Seal admission before acknowledging the irreversible step. Only now may
          // the daemon stop, even if the owning connection closes before teardown.
          this.releaseDrain();
          this.scheduleStop("local_drain", params.confirmInterrupt ? 0 : undefined);
          return machineDrainStatusSchema.enum.accepted;
        }

        case "machine.shutdown": {
          if (!connection.isLocal) {
            throw new KotoTransportError(
              createKotoError(
                "forbidden",
                "Machine shutdown is only permitted over local loopback connections",
                false,
              ),
            );
          }
          this.assertAcceptingMutations();
          const params = machineShutdownParamsSchema.parse(req.params ?? {});
          const activeTurnCount = this.activeTurns.size;
          const reason = params.reason ?? "rpc_shutdown";
          this.scheduleStop(reason, params.drainTimeoutMs);
          return machineShutdownResultSchema.parse({
            accepted: true,
            activeTurnCount,
          }) as unknown as JsonObject;
        }

        case "machine.config.get": {
          const policy = this.dispatchGuard?.getEffectiveMachinePolicy();
          return machineConfigGetResultSchema.parse({
            config: {
              ...toMachineConfigView(this.config),
              ...(policy !== undefined
                ? {
                    effectiveAuthorizationLevel: policy.effectiveAuthorizationLevel,
                    effectiveMindMaxRuntimeMode: policy.effectiveMindMaxRuntimeMode,
                    panicLocked: policy.panicLocked,
                  }
                : {}),
            },
          }) as unknown as JsonObject;
        }

        case "machine.config.update": {
          this.assertAcceptingMutations();
          if (!connection.isLocal) {
            this.dispatchGuard?.recordConfigDenied({
              method: "machine.config.update",
              reason: "non_local_config_update",
              ...(req.clientActionId !== undefined ? { clientActionId: req.clientActionId } : {}),
            });
            throw new KotoTransportError(
              createKotoError(
                "forbidden",
                "Machine config updates are only permitted over local loopback connections",
                false,
              ),
            );
          }
          if (req.clientActionId !== undefined) {
            const cached = this.store.getCachedClientAction(
              req.clientActionId,
              "machine.config.update",
            );
            if (cached !== null) {
              return machineConfigUpdateResultSchema.parse(cached) as unknown as JsonObject;
            }
          }
          const patch = req.params ?? {};
          const previous = this.config;
          try {
            this.config = applyRpcConfigPatch(
              this.paths.configPath,
              this.config,
              patch,
              this.getDiskSpaceCheckOptions(),
              true,
            );
          } catch (err) {
            if (isKotoTransportError(err) && err.kotoError.code === "forbidden") {
              const field =
                typeof err.kotoError.details?.field === "string"
                  ? err.kotoError.details.field
                  : undefined;
              this.dispatchGuard?.recordConfigDenied({
                method: "machine.config.update",
                reason: "protected_config_field",
                ...(field !== undefined ? { field } : {}),
                ...(req.clientActionId !== undefined ? { clientActionId: req.clientActionId } : {}),
              });
            }
            throw err;
          }
          if (patch.harnesses !== undefined && this.harnessCatalog !== null) {
            this.harnessCatalog.applyConfig(this.config.harnesses);
          }
          const policyAfterConfig = this.dispatchGuard?.getEffectiveMachinePolicy();
          this.ptyManager?.setHistorySaving(this.config.saveTerminalHistory !== false);
          if (patch.clearTerminalHistory === true && this.config.saveTerminalHistory === false)
            this.ptyManager?.clearHistory();
          if (previous.allowRemoteTerminal && !this.config.allowRemoteTerminal) {
            this.ptyManager?.revokeRemoteTerminals();
          }
          if (previous.name !== this.config.name) {
            const updatedMachine = this.getMachineState();
            this.broadcastEvent(
              this.store.appendEvent("machine.status_changed", {
                machine: updatedMachine as unknown as JsonObject,
              }),
            );
          }
          if (
            policyAfterConfig !== undefined &&
            (previous.localCeiling !== this.config.localCeiling ||
              previous.maxRuntimeMode !== this.config.maxRuntimeMode ||
              previous.mindMaxRuntimeMode !== this.config.mindMaxRuntimeMode ||
              previous.allowRemoteTerminal !== this.config.allowRemoteTerminal)
          ) {
            const updatedMachine = this.getMachineState();
            this.broadcastEvent(
              this.store.appendEvent("machine.policy.updated", {
                machineId: updatedMachine.machineId,
                localCeiling: policyAfterConfig.localCeiling,
                effectiveAuthorizationLevel: policyAfterConfig.effectiveAuthorizationLevel,
                effectiveMindMaxRuntimeMode: policyAfterConfig.effectiveMindMaxRuntimeMode,
                machine: updatedMachine as unknown as JsonObject,
                updatedAt: new Date().toISOString(),
              }),
            );
            this.dispatchGuard?.recordPolicyUpdated({
              method: "machine.config.update",
              effectiveAuthorizationLevel: policyAfterConfig.effectiveAuthorizationLevel,
              effectiveMindMaxRuntimeMode: policyAfterConfig.effectiveMindMaxRuntimeMode,
            });
          }
          const result = machineConfigUpdateResultSchema.parse({
            config: {
              ...toMachineConfigView(this.config),
              ...(policyAfterConfig !== undefined
                ? {
                    effectiveAuthorizationLevel: policyAfterConfig.effectiveAuthorizationLevel,
                    effectiveMindMaxRuntimeMode: policyAfterConfig.effectiveMindMaxRuntimeMode,
                    panicLocked: policyAfterConfig.panicLocked,
                  }
                : {}),
            },
          });
          if (req.clientActionId !== undefined) {
            this.store.saveClientAction(req.clientActionId, "machine.config.update", result);
          }
          return result as unknown as JsonObject;
        }

        case "machine.policy.update": {
          this.assertAcceptingMutations();
          const clientActionId = this.requireClientActionId(req);
          const cached = this.store.getCachedClientAction(clientActionId, "machine.policy.update");
          if (cached !== null) {
            return machinePolicyUpdateResultSchema.parse(cached) as unknown as JsonObject;
          }
          const rawParams = (req.params ?? {}) as Record<string, unknown>;
          const guard = this.getDispatchGuard();
          // Check protected keys BEFORE schema parsing strips unknown fields
          guard.assertMachinePolicyTightenAllowed({
            rawParams,
            clientActionId,
          });
          const parsed = machinePolicyUpdateParamsSchema.safeParse(rawParams);
          if (!parsed.success) {
            throw new KotoTransportError(
              createKotoError("invalid_request", parsed.error.message, false),
            );
          }
          guard.assertMachinePolicyTightenAllowed({
            rawParams,
            ...(parsed.data.authorizationLevel !== undefined
              ? { authorizationLevel: parsed.data.authorizationLevel }
              : {}),
            ...(parsed.data.mindMaxRuntimeMode !== undefined
              ? { mindMaxRuntimeMode: parsed.data.mindMaxRuntimeMode }
              : {}),
            clientActionId,
          });
          this.store.setEffectiveMachinePolicy({
            ...(parsed.data.authorizationLevel !== undefined
              ? { authorizationLevel: parsed.data.authorizationLevel }
              : {}),
            ...(parsed.data.mindMaxRuntimeMode !== undefined
              ? { mindMaxRuntimeMode: parsed.data.mindMaxRuntimeMode }
              : {}),
          });
          const updatedPolicy = guard.getEffectiveMachinePolicy();
          const updatedMachine = this.getMachineState();
          const policyEv = this.store.appendEvent(
            "machine.policy.updated",
            {
              machineId: updatedMachine.machineId,
              localCeiling: updatedPolicy.localCeiling,
              effectiveAuthorizationLevel: updatedPolicy.effectiveAuthorizationLevel,
              effectiveMindMaxRuntimeMode: updatedPolicy.effectiveMindMaxRuntimeMode,
              machine: updatedMachine as unknown as JsonObject,
              updatedAt: new Date().toISOString(),
            },
            { clientActionId },
          );
          this.broadcastEvent(policyEv);
          guard.recordPolicyUpdated({
            method: "machine.policy.update",
            effectiveAuthorizationLevel: updatedPolicy.effectiveAuthorizationLevel,
            effectiveMindMaxRuntimeMode: updatedPolicy.effectiveMindMaxRuntimeMode,
            clientActionId,
          });
          const result = machinePolicyUpdateResultSchema.parse({
            machineId: updatedMachine.machineId,
            localCeiling: updatedPolicy.localCeiling,
            effectiveAuthorizationLevel: updatedPolicy.effectiveAuthorizationLevel,
            mindMaxRuntimeMode: updatedPolicy.mindMaxRuntimeMode,
            effectiveMindMaxRuntimeMode: updatedPolicy.effectiveMindMaxRuntimeMode,
            machine: updatedMachine,
            epochId: this.store.getEpochId(),
            seq: policyEv.seq,
          });
          this.store.saveClientAction(clientActionId, "machine.policy.update", result);
          return result as unknown as JsonObject;
        }

        case "project.policy.update": {
          this.assertAcceptingMutations();
          const clientActionId = this.requireClientActionId(req);
          const cached = this.store.getCachedClientAction(clientActionId, "project.policy.update");
          if (cached !== null) {
            return projectPolicyUpdateResultSchema.parse(cached) as unknown as JsonObject;
          }
          const rawParams = (req.params ?? {}) as Record<string, unknown>;
          const guard = this.getDispatchGuard();
          guard.assertProjectPolicyTightenAllowed({
            rawParams,
            method: "project.policy.update",
            clientActionId,
          });
          const parsed = projectPolicyUpdateParamsSchema.safeParse(rawParams);
          if (!parsed.success) {
            throw new KotoTransportError(
              createKotoError("invalid_request", parsed.error.message, false),
            );
          }
          const existingProject = this.store.getProject(parsed.data.projectId);
          if (existingProject === undefined) {
            throw new KotoTransportError(
              createKotoError("not_found", `Project "${parsed.data.projectId}" not found`, false, {
                projectId: parsed.data.projectId,
              }),
            );
          }
          guard.assertProjectPolicyTightenAllowed({
            rawParams,
            projectId: existingProject.projectId,
            existingProject,
            ...(parsed.data.authorizationLevel !== undefined
              ? { authorizationLevel: parsed.data.authorizationLevel }
              : {}),
            ...(parsed.data.maxRuntimeMode !== undefined
              ? { maxRuntimeMode: parsed.data.maxRuntimeMode }
              : {}),
            ...(parsed.data.mindMaxRuntimeMode !== undefined
              ? { mindMaxRuntimeMode: parsed.data.mindMaxRuntimeMode }
              : {}),
            method: "project.policy.update",
            clientActionId,
          });
          const outcome = this.store.updateProject({
            projectId: existingProject.projectId,
            ...(parsed.data.authorizationLevel !== undefined
              ? { authorizationLevel: parsed.data.authorizationLevel }
              : {}),
            ...(parsed.data.maxRuntimeMode !== undefined
              ? { maxRuntimeMode: parsed.data.maxRuntimeMode }
              : {}),
            ...(parsed.data.mindMaxRuntimeMode !== undefined
              ? { mindMaxRuntimeMode: parsed.data.mindMaxRuntimeMode }
              : {}),
            ...(parsed.data.allowMainWorkspaceDispatch !== undefined
              ? { allowMainWorkspaceDispatch: parsed.data.allowMainWorkspaceDispatch }
              : {}),
          });
          if (!outcome.deduplicated && outcome.event !== undefined) {
            this.broadcastEvent(outcome.event);
          }
          const effectiveProjPolicy = guard.getEffectiveProjectPolicy(outcome.project);
          guard.recordPolicyUpdated({
            method: "project.policy.update",
            projectId: outcome.project.projectId,
            effectiveAuthorizationLevel: effectiveProjPolicy.effectiveAuthorizationLevel,
            effectiveMindMaxRuntimeMode: effectiveProjPolicy.effectiveMindMaxRuntimeMode,
            clientActionId,
          });
          const result = projectPolicyUpdateResultSchema.parse({
            machineId: outcome.project.machineId,
            projectId: outcome.project.projectId,
            localCeiling: effectiveProjPolicy.localCeiling,
            effectiveAuthorizationLevel: effectiveProjPolicy.effectiveAuthorizationLevel,
            effectiveMindMaxRuntimeMode: effectiveProjPolicy.effectiveMindMaxRuntimeMode,
            project: outcome.project,
            epochId: outcome.epochId,
            seq: outcome.machineSeq,
          });
          this.store.saveClientAction(clientActionId, "project.policy.update", result);
          return result as unknown as JsonObject;
        }

        case "panic.trigger": {
          const parsed = panicTriggerParamsSchema.safeParse(req.params ?? {});
          if (!parsed.success) {
            throw new KotoTransportError(
              createKotoError("invalid_request", parsed.error.message, false),
            );
          }
          if (req.clientActionId !== undefined) {
            const cached = this.store.getCachedClientAction(req.clientActionId, "panic.trigger");
            if (cached !== null) {
              return panicTriggerResultSchema.parse(cached) as unknown as JsonObject;
            }
          }
          const source: PanicSource = connection.isLocal
            ? (parsed.data.source ?? "machine_rpc")
            : "hub_rpc";
          const result = await this.triggerPanicStop(parsed.data, {
            source,
            isLocal: connection.isLocal,
            ...(req.clientActionId !== undefined ? { clientActionId: req.clientActionId } : {}),
          });
          if (req.clientActionId !== undefined) {
            this.store.saveClientAction(req.clientActionId, "panic.trigger", result);
          }
          return result as unknown as JsonObject;
        }

        case "panic.status": {
          return this.getPanicStatus() as unknown as JsonObject;
        }

        case "panic.clear": {
          const parsed = panicClearParamsSchema.safeParse(req.params ?? {});
          if (!parsed.success) {
            throw new KotoTransportError(
              createKotoError("invalid_request", parsed.error.message, false),
            );
          }
          if (req.clientActionId !== undefined) {
            const cached = this.store.getCachedClientAction(req.clientActionId, "panic.clear");
            if (cached !== null) {
              return panicClearResultSchema.parse(cached) as unknown as JsonObject;
            }
          }
          const source: PanicSource = connection.isLocal
            ? (parsed.data.source ?? "machine_rpc")
            : "hub_rpc";
          const result = this.clearPanicStop(parsed.data, {
            source,
            isLocal: connection.isLocal,
            ...(req.clientActionId !== undefined ? { clientActionId: req.clientActionId } : {}),
          });
          if (req.clientActionId !== undefined) {
            this.store.saveClientAction(req.clientActionId, "panic.clear", result);
          }
          return result as unknown as JsonObject;
        }

        case "harness.usage.read": {
          const parsed = subscriptionUsageParamsSchema.safeParse(req.params);
          if (!parsed.success || !this.harnessCatalog)
            throw new KotoTransportError(
              createKotoError("invalid_request", "Invalid usage request", false),
            );
          return (await this.harnessCatalog.readSubscriptionUsage(
            parsed.data.harnessId,
            parsed.data.force,
            parsed.data.cacheOnly,
          )) as unknown as JsonObject;
        }
        case "harness.catalog.get": {
          if (this.harnessCatalog === null) {
            throw new KotoTransportError(
              createKotoError("internal_error", "Harness catalog manager is not initialized", true),
            );
          }
          const parsed = harnessCatalogGetParamsSchema.safeParse(req.params ?? {});
          if (!parsed.success) {
            throw new KotoTransportError(
              createKotoError("invalid_request", parsed.error.message, false),
            );
          }
          return harnessCatalogGetResultSchema.parse({
            catalog: this.harnessCatalog.getCatalog(parsed.data.harnessIds),
            epochId: this.store.getEpochId(),
            machineSeq: this.store.getLatestSeq(),
          }) as unknown as JsonObject;
        }

        case "harness.catalog.refresh": {
          if (this.harnessCatalog === null) {
            throw new KotoTransportError(
              createKotoError("internal_error", "Harness catalog manager is not initialized", true),
            );
          }
          const parsed = harnessCatalogRefreshParamsSchema.safeParse(req.params ?? {});
          if (!parsed.success) {
            throw new KotoTransportError(
              createKotoError("invalid_request", parsed.error.message, false),
            );
          }
          if (this.initialShellEnvRefreshPromise !== null) {
            await this.initialShellEnvRefreshPromise.catch(() => undefined);
          }
          const catalog = await this.harnessCatalog.refreshCatalog(parsed.data.harnessIds);
          return harnessCatalogRefreshResultSchema.parse({
            catalog,
            epochId: this.store.getEpochId(),
            machineSeq: this.store.getLatestSeq(),
          }) as unknown as JsonObject;
        }

        case "harness.skills.list": {
          if (this.skillDiscovery === null) {
            throw new KotoTransportError(
              createKotoError("internal_error", "Skill discovery service is not initialized", true),
            );
          }
          const parsed = harnessSkillsListParamsSchema.safeParse(req.params ?? {});
          if (!parsed.success) {
            throw new KotoTransportError(
              createKotoError("invalid_request", parsed.error.message, false),
            );
          }
          return (await this.skillDiscovery.listSkills(parsed.data)) as unknown as JsonObject;
        }

        case "harness.auth.start": {
          return await this.handleCursorAuthRpc(
            req.params,
            harnessAuthStartParamsSchema,
            harnessAuthStartResultSchema,
            "login",
            (adapter) => adapter.startAuth(),
          );
        }

        case "harness.auth.poll": {
          return await this.handleCursorAuthRpc(
            req.params,
            harnessAuthPollParamsSchema,
            harnessAuthPollResultSchema,
            "login",
            (adapter, params) => adapter.pollAuth(params.loginId),
          );
        }

        case "harness.auth.cancel": {
          return await this.handleCursorAuthRpc(
            req.params,
            harnessAuthCancelParamsSchema,
            harnessAuthCancelResultSchema,
            "login",
            (adapter, params) => adapter.cancelAuth(params.loginId),
          );
        }

        case "harness.auth.logout": {
          return await this.handleCursorAuthRpc(
            req.params,
            harnessAuthLogoutParamsSchema,
            harnessAuthLogoutResultSchema,
            "logout",
            (adapter) => adapter.logoutAuth(),
          );
        }

        case "machine.directory.snapshot": {
          return this.getDirectorySnapshot() as unknown as JsonObject;
        }

        case "project.list": {
          return projectListResultSchema.parse({
            projects: this.store.listProjects(),
            epochId: this.store.getEpochId(),
            machineSeq: this.store.getLatestSeq(),
          }) as unknown as JsonObject;
        }

        case "project.register": {
          this.assertAcceptingMutations();
          const rawParams = (req.params ?? {}) as Record<string, unknown>;
          const guard = this.getDispatchGuard();
          guard.assertProjectPolicyTightenAllowed({
            rawParams,
            method: "project.register",
            ...(req.clientActionId !== undefined ? { clientActionId: req.clientActionId } : {}),
          });
          const parsed = projectRegisterParamsSchema.safeParse(rawParams);
          if (!parsed.success) {
            throw new KotoTransportError(
              createKotoError("invalid_request", parsed.error.message, false),
            );
          }

          if (
            parsed.data.maxRuntimeMode !== undefined ||
            parsed.data.authorizationLevel !== undefined ||
            parsed.data.mindMaxRuntimeMode !== undefined
          ) {
            guard.assertProjectPolicyTightenAllowed({
              rawParams,
              ...(parsed.data.authorizationLevel !== undefined
                ? { authorizationLevel: parsed.data.authorizationLevel }
                : {}),
              ...(parsed.data.maxRuntimeMode !== undefined
                ? { maxRuntimeMode: parsed.data.maxRuntimeMode }
                : {}),
              ...(parsed.data.mindMaxRuntimeMode !== undefined
                ? { mindMaxRuntimeMode: parsed.data.mindMaxRuntimeMode }
                : {}),
              method: "project.register",
              ...(req.clientActionId !== undefined ? { clientActionId: req.clientActionId } : {}),
            });
          }

          const resolvedPath = this.validateProjectRootPath(parsed.data.rootPath);
          const gitMeta = deriveGitProjectMetadata(resolvedPath, {
            env: this.getChildProcessEnv(),
          });
          const outcome = this.store.registerProject({
            rootPath: resolvedPath,
            ...(parsed.data.name !== undefined ? { name: parsed.data.name } : {}),
            ...(gitMeta.repoIdentity !== undefined ? { repoIdentity: gitMeta.repoIdentity } : {}),
            ...(gitMeta.defaultBranch !== undefined
              ? { defaultBranch: gitMeta.defaultBranch }
              : {}),
            ...(parsed.data.maxRuntimeMode !== undefined
              ? { maxRuntimeMode: parsed.data.maxRuntimeMode }
              : {}),
            ...(parsed.data.authorizationLevel !== undefined
              ? { authorizationLevel: parsed.data.authorizationLevel }
              : {}),
            ...(parsed.data.mindMaxRuntimeMode !== undefined
              ? { mindMaxRuntimeMode: parsed.data.mindMaxRuntimeMode }
              : {}),
            ...(parsed.data.allowMainWorkspaceDispatch !== undefined
              ? { allowMainWorkspaceDispatch: parsed.data.allowMainWorkspaceDispatch }
              : {}),
            ...(parsed.data.projectInstructions !== undefined
              ? { projectInstructions: parsed.data.projectInstructions }
              : {}),
            ...(parsed.data.worktreeSetupCommand !== undefined
              ? { worktreeSetupCommand: parsed.data.worktreeSetupCommand }
              : {}),
            ...(parsed.data.quickScripts !== undefined
              ? { quickScripts: parsed.data.quickScripts }
              : {}),
            ...(req.clientActionId !== undefined ? { clientActionId: req.clientActionId } : {}),
          });

          if (!outcome.deduplicated && outcome.event !== undefined) {
            this.broadcastEvent(outcome.event);
          }

          return projectRegisterResultSchema.parse({
            project: outcome.project,
            epochId: outcome.epochId,
            machineSeq: outcome.machineSeq,
          }) as unknown as JsonObject;
        }

        case "project.update": {
          this.assertAcceptingMutations();
          const clientActionId = this.requireClientActionId(req);
          const rawParams = (req.params ?? {}) as Record<string, unknown>;
          const guard = this.getDispatchGuard();
          // Check protected keys BEFORE schema parsing strips unknown fields
          guard.assertProjectPolicyTightenAllowed({
            rawParams,
            method: "project.update",
            clientActionId,
          });
          const parsed = projectUpdateParamsSchema.safeParse(rawParams);
          if (!parsed.success) {
            throw new KotoTransportError(
              createKotoError("invalid_request", parsed.error.message, false),
            );
          }

          const hasPolicyMutation =
            parsed.data.maxRuntimeMode !== undefined ||
            parsed.data.authorizationLevel !== undefined ||
            parsed.data.mindMaxRuntimeMode !== undefined ||
            parsed.data.allowMainWorkspaceDispatch !== undefined;

          if (hasPolicyMutation) {
            const existingProject = this.store.getProject(parsed.data.projectId);
            guard.assertProjectPolicyTightenAllowed({
              rawParams,
              projectId: parsed.data.projectId,
              ...(existingProject !== undefined ? { existingProject } : {}),
              ...(parsed.data.authorizationLevel !== undefined
                ? { authorizationLevel: parsed.data.authorizationLevel }
                : {}),
              ...(parsed.data.maxRuntimeMode !== undefined
                ? { maxRuntimeMode: parsed.data.maxRuntimeMode }
                : {}),
              ...(parsed.data.mindMaxRuntimeMode !== undefined
                ? { mindMaxRuntimeMode: parsed.data.mindMaxRuntimeMode }
                : {}),
              method: "project.update",
              clientActionId,
            });
          }

          const outcome = this.store.updateProject({
            projectId: parsed.data.projectId,
            ...(parsed.data.name !== undefined ? { name: parsed.data.name } : {}),
            ...(parsed.data.maxRuntimeMode !== undefined
              ? { maxRuntimeMode: parsed.data.maxRuntimeMode }
              : {}),
            ...(parsed.data.authorizationLevel !== undefined
              ? { authorizationLevel: parsed.data.authorizationLevel }
              : {}),
            ...(parsed.data.mindMaxRuntimeMode !== undefined
              ? { mindMaxRuntimeMode: parsed.data.mindMaxRuntimeMode }
              : {}),
            ...(parsed.data.allowMainWorkspaceDispatch !== undefined
              ? { allowMainWorkspaceDispatch: parsed.data.allowMainWorkspaceDispatch }
              : {}),
            ...(parsed.data.projectInstructions !== undefined
              ? { projectInstructions: parsed.data.projectInstructions }
              : {}),
            ...(parsed.data.worktreeSetupCommand !== undefined
              ? { worktreeSetupCommand: parsed.data.worktreeSetupCommand }
              : {}),
            ...(parsed.data.quickScripts !== undefined
              ? { quickScripts: parsed.data.quickScripts }
              : {}),
            clientActionId,
          });

          if (!outcome.deduplicated && outcome.event !== undefined) {
            this.broadcastEvent(outcome.event);
          }

          if (hasPolicyMutation && !outcome.deduplicated) {
            const effectiveProjPolicy = guard.getEffectiveProjectPolicy(outcome.project);
            guard.recordPolicyUpdated({
              method: "project.update",
              projectId: outcome.project.projectId,
              effectiveAuthorizationLevel: effectiveProjPolicy.effectiveAuthorizationLevel,
              effectiveMindMaxRuntimeMode: effectiveProjPolicy.effectiveMindMaxRuntimeMode,
              clientActionId,
            });
          }

          return projectUpdateResultSchema.parse({
            project: outcome.project,
            epochId: outcome.epochId,
            machineSeq: outcome.machineSeq,
          }) as unknown as JsonObject;
        }

        case "project.remove": {
          this.assertAcceptingMutations();
          const parsed = projectRemoveParamsSchema.safeParse(req.params ?? {});
          if (!parsed.success) {
            throw new KotoTransportError(
              createKotoError("invalid_request", parsed.error.message, false),
            );
          }

          const outcome = this.store.removeProject({
            projectId: parsed.data.projectId,
            ...(req.clientActionId !== undefined ? { clientActionId: req.clientActionId } : {}),
          });

          if (!outcome.deduplicated && outcome.event !== undefined) {
            this.broadcastEvent(outcome.event);
          }

          return projectRemoveResultSchema.parse({
            projectId: outcome.projectId,
            removed: true,
            epochId: outcome.epochId,
            machineSeq: outcome.machineSeq,
          });
        }

        case "project.branches.list": {
          if (this.worktrees === null) {
            throw new KotoTransportError(
              createKotoError("internal_error", "Worktree manager is not initialized", true),
            );
          }
          const parsed = projectBranchesListParamsSchema.safeParse(req.params ?? {});
          if (!parsed.success) {
            throw new KotoTransportError(
              createKotoError("invalid_request", parsed.error.message, false),
            );
          }
          return (await this.worktrees.listProjectBranches(
            parsed.data.projectId,
          )) as unknown as JsonObject;
        }

        case "project.search.cancel":
        case "project.search": {
          if (!this.projectReader) {
            throw new KotoTransportError(
              createKotoError("internal_error", "Project reader unavailable", true),
            );
          }
          const rawParams = req.params ?? {};
          if (req.method === "project.search.cancel") {
            const parsed = projectSearchCancelParamsSchema.safeParse(rawParams);
            if (!parsed.success)
              throw new KotoTransportError(
                createKotoError("invalid_request", parsed.error.message, false),
              );
            return { cancelled: this.projectReader.searches.cancel(parsed.data) };
          }
          const parsed = projectSearchParamsSchema.safeParse(rawParams);
          if (!parsed.success || "path" in rawParams || "cwd" in rawParams) {
            throw new KotoTransportError(
              createKotoError("invalid_request", "Invalid workspace search", false),
            );
          }
          const reader = this.projectReader;
          return await this.auditedSourceRead(
            { method: "project.search", ...parsed.data, rawParams, isLocal: connection.isLocal },
            () => reader.searchProject(parsed.data),
          );
        }

        case "project.directory.watch":
        case "project.directory.list": {
          if (!this.projectReader) {
            throw new KotoTransportError(
              createKotoError("internal_error", "Project read manager is not initialized", true),
            );
          }
          const rawParams = (req.params ?? {}) as Record<string, unknown>;
          const parsed = projectDirectoryListParamsSchema.safeParse(rawParams);
          if (!parsed.success) {
            throw new KotoTransportError(
              createKotoError("invalid_request", parsed.error.message, false),
            );
          }
          const reader = this.projectReader;
          return await this.auditedSourceRead(
            {
              method: req.method,
              ...parsed.data,
              rawParams,
              isLocal: connection.isLocal,
            },
            () =>
              req.method === "project.directory.watch"
                ? reader.watchDirectory(parsed.data)
                : reader.listDirectory(parsed.data),
          );
        }

        case "html.snapshot.chunk":
          if (hasMindAttribution(req.params ?? {}))
            throw new KotoTransportError(createKotoError("forbidden", "无法读取页面", false));
          return this.store.htmlSnapshots.chunk(req.params);
        case "project.file.stat":
        case "project.file.asset":
        case "project.file.chunk": {
          const reader = this.projectReader;
          if (!reader)
            throw new KotoTransportError(
              createKotoError("internal_error", "Project reader unavailable", true),
            );
          const rawParams = req.params ?? {};
          const parsed = projectFileChunkParamsSchema.safeParse(rawParams);
          if (!parsed.success)
            throw new KotoTransportError(
              createKotoError("invalid_request", "Invalid file range", false),
            );
          const { projectId, sessionId, path } = parsed.data;
          const isMindRead = hasMindAttribution(rawParams);
          return await this.auditedSourceRead(
            {
              method: req.method,
              projectId,
              sessionId,
              path,
              rawParams,
              isLocal: connection.isLocal,
            },
            async () => {
              const asset = req.method === "project.file.asset";
              const result = await reader.readFileChunk(
                parsed.data,
                req.method === "project.file.stat",
                {
                  allowOutsideWorkspace: !isMindRead && !asset,
                },
              );
              // The browser resolves imports relative to the requested URL, including symlink aliases.
              return asset ? { ...result, path } : result;
            },
          );
        }

        case "project.file.read": {
          if (this.projectReader === null) {
            throw new KotoTransportError(
              createKotoError("internal_error", "Project read manager is not initialized", true),
            );
          }
          const rawParams = (req.params ?? {}) as Record<string, unknown>;
          const parsed = projectFileReadParamsSchema.safeParse(rawParams);
          if (!parsed.success) {
            throw new KotoTransportError(
              createKotoError("invalid_request", parsed.error.message, false),
            );
          }
          const guard = this.getDispatchGuard();
          const readAuditMeta = {
            method: "project.file.read" as const,
            projectId: parsed.data.projectId,
            ...(parsed.data.sessionId !== undefined ? { sessionId: parsed.data.sessionId } : {}),
            path: parsed.data.path,
            ...(parsed.data.actor !== undefined ? { actor: parsed.data.actor } : {}),
            ...(parsed.data.sourceMindSessionId !== undefined
              ? { sourceMindSessionId: parsed.data.sourceMindSessionId }
              : {}),
            rawParams,
            isLocal: connection.isLocal,
          };
          guard.assertOnlineSourceReadAllowed(readAuditMeta);
          const readResult = await this.projectReader.readProjectFile(parsed.data);
          guard.recordOnlineSourceReadAllowed(readAuditMeta);
          return readResult as unknown as JsonObject;
        }

        case "project.files.search": {
          if (this.projectFiles === null) {
            throw new KotoTransportError(
              createKotoError("internal_error", "Project file manager is not initialized", true),
            );
          }
          const parsed = projectFilesSearchParamsSchema.safeParse(req.params ?? {});
          if (!parsed.success) {
            throw new KotoTransportError(
              createKotoError("invalid_request", parsed.error.message, false),
            );
          }
          return (await this.projectFiles.searchFiles(parsed.data)) as unknown as JsonObject;
        }

        case "project.image.thumbnail": {
          if (this.projectFiles === null) {
            throw new KotoTransportError(
              createKotoError("internal_error", "Project file manager is not initialized", true),
            );
          }
          const parsed = projectImageThumbnailParamsSchema.safeParse(req.params ?? {});
          if (!parsed.success) {
            throw new KotoTransportError(
              createKotoError("invalid_request", parsed.error.message, false),
            );
          }
          return (await this.projectFiles.readImageThumbnail(parsed.data)) as unknown as JsonObject;
        }

        case "project.git.status": {
          if (this.projectReader === null) {
            throw new KotoTransportError(
              createKotoError("internal_error", "Project read manager is not initialized", true),
            );
          }
          const rawParams = (req.params ?? {}) as Record<string, unknown>;
          const parsed = projectGitStatusParamsSchema.safeParse(rawParams);
          if (!parsed.success) {
            throw new KotoTransportError(
              createKotoError("invalid_request", parsed.error.message, false),
            );
          }
          const guard = this.getDispatchGuard();
          const gitAuditMeta = {
            method: "project.git.status" as const,
            projectId: parsed.data.projectId,
            ...(parsed.data.sessionId !== undefined ? { sessionId: parsed.data.sessionId } : {}),
            ...(parsed.data.actor !== undefined ? { actor: parsed.data.actor } : {}),
            ...(parsed.data.sourceMindSessionId !== undefined
              ? { sourceMindSessionId: parsed.data.sourceMindSessionId }
              : {}),
            rawParams,
            isLocal: connection.isLocal,
          };
          guard.assertOnlineSourceReadAllowed(gitAuditMeta);
          const gitResult = await this.projectReader.getProjectGitStatus(parsed.data);
          guard.recordOnlineSourceReadAllowed(gitAuditMeta);
          return gitResult as unknown as JsonObject;
        }

        case "worktree.list": {
          if (this.worktrees === null) {
            throw new KotoTransportError(
              createKotoError("internal_error", "Worktree manager is not initialized", true),
            );
          }
          const parsed = worktreeListParamsSchema.safeParse(req.params ?? {});
          if (!parsed.success) {
            throw new KotoTransportError(
              createKotoError("invalid_request", parsed.error.message, false),
            );
          }
          return (await this.worktrees.listWorktrees(parsed.data)) as unknown as JsonObject;
        }

        case "worktree.create": {
          this.assertAcceptingMutations();
          const clientActionId = this.requireClientActionId(req);
          if (this.worktrees === null) {
            throw new KotoTransportError(
              createKotoError("internal_error", "Worktree manager is not initialized", true),
            );
          }
          const parsed = worktreeCreateParamsSchema.safeParse(req.params ?? {});
          if (!parsed.success) {
            throw new KotoTransportError(
              createKotoError("invalid_request", parsed.error.message, false),
            );
          }
          return (await this.worktrees.createWorktree(
            parsed.data,
            clientActionId,
          )) as unknown as JsonObject;
        }

        case "worktree.remove": {
          this.assertAcceptingMutations();
          const clientActionId = this.requireClientActionId(req);
          if (this.worktrees === null) {
            throw new KotoTransportError(
              createKotoError("internal_error", "Worktree manager is not initialized", true),
            );
          }
          const parsed = worktreeRemoveParamsSchema.safeParse(req.params ?? {});
          if (!parsed.success) {
            throw new KotoTransportError(
              createKotoError("invalid_request", parsed.error.message, false),
            );
          }
          return (await this.worktrees.removeWorktree(
            parsed.data,
            clientActionId,
          )) as unknown as JsonObject;
        }

        case "session.creation.get": {
          const parsed = sessionCreationGetParamsSchema.safeParse(req.params);
          if (!parsed.success || !this.sessions) {
            throw new KotoTransportError(
              createKotoError("invalid_request", "Expected a creation action id", false),
            );
          }
          return this.sessions.getSessionCreation(
            parsed.data.clientActionId,
          ) as unknown as JsonObject;
        }
        case "session.create": {
          this.assertAcceptingMutations();
          const clientActionId = this.requireClientActionId(req);
          if (this.sessions === null) {
            throw new KotoTransportError(
              createKotoError("internal_error", "Session manager is not initialized", true),
            );
          }
          const rawParams = (req.params ?? {}) as Record<string, unknown>;
          const parsed = sessionCreateParamsSchema.safeParse(rawParams);
          if (!parsed.success) {
            throw new KotoTransportError(
              createKotoError("invalid_request", parsed.error.message, false),
            );
          }
          const sessions = this.sessions;
          return (await this.executeMindGuardedWrite(
            {
              method: "session.create",
              action: "create_coding_session",
              projectId: parsed.data.projectId,
              ...(parsed.data.harnessId !== undefined ? { harnessId: parsed.data.harnessId } : {}),
              ...(parsed.data.origin !== undefined ? { origin: parsed.data.origin } : {}),
              ...(parsed.data.sourceMindSessionId !== undefined
                ? { sourceMindSessionId: parsed.data.sourceMindSessionId }
                : {}),
              ...(parsed.data.sourceDispatchProposalId !== undefined
                ? { sourceDispatchProposalId: parsed.data.sourceDispatchProposalId }
                : {}),
              ...(parsed.data.mindDispatch !== undefined
                ? { mindDispatch: parsed.data.mindDispatch }
                : {}),
              ...(parsed.data.runtimeMode !== undefined
                ? { requestedRuntimeMode: parsed.data.runtimeMode }
                : {}),
              ...(parsed.data.worktreeId !== undefined
                ? { worktreeId: parsed.data.worktreeId }
                : {}),
              ...(parsed.data.createWorktree !== undefined
                ? { createWorktree: parsed.data.createWorktree }
                : {}),
              rawParams,
              clientActionId,
              isLocal: connection.isLocal,
            },
            () => sessions.createSession(parsed.data, clientActionId),
            (result) => ({
              projectId: result.session.projectId,
              sessionId: result.session.sessionId,
              ...(result.session.sourceMindSessionId !== undefined
                ? { sourceMindSessionId: result.session.sourceMindSessionId }
                : {}),
              ...(result.session.sourceDispatchProposalId !== undefined
                ? { sourceDispatchProposalId: result.session.sourceDispatchProposalId }
                : {}),
              requestedRuntimeMode: result.session.runtimeMode,
              ...(parsed.data.mindDispatch?.approvedByDeviceId !== undefined
                ? { deviceId: parsed.data.mindDispatch.approvedByDeviceId }
                : {}),
            }),
          )) as unknown as JsonObject;
        }

        case "session.handoff.preview": {
          if (this.sessions === null) {
            throw new KotoTransportError(
              createKotoError("internal_error", "Session manager is not initialized", true),
            );
          }
          const parsed = sessionHandoffPreviewParamsSchema.safeParse(req.params ?? {});
          if (!parsed.success) {
            throw new KotoTransportError(
              createKotoError("invalid_request", parsed.error.message, false),
            );
          }
          return (await this.sessions.previewHandoffSession(parsed.data)) as unknown as JsonObject;
        }

        case "session.handoff": {
          this.assertAcceptingMutations();
          const clientActionId = this.requireClientActionId(req);
          if (this.sessions === null) {
            throw new KotoTransportError(
              createKotoError("internal_error", "Session manager is not initialized", true),
            );
          }
          const rawParams = (req.params ?? {}) as Record<string, unknown>;
          const parsed = sessionHandoffParamsSchema.safeParse(rawParams);
          if (!parsed.success) {
            throw new KotoTransportError(
              createKotoError("invalid_request", parsed.error.message, false),
            );
          }
          const sourceSession = this.store.getSession(parsed.data.sourceSessionId);
          const targetProjectId = parsed.data.targetProjectId ?? sourceSession?.projectId;
          const inheritedWorktreeId =
            parsed.data.useMainWorkspace !== true &&
            sourceSession !== undefined &&
            targetProjectId === sourceSession.projectId &&
            sourceSession.worktreeId !== undefined
              ? sourceSession.worktreeId
              : undefined;
          const sessions = this.sessions;
          return (await this.executeMindGuardedWrite(
            {
              method: "session.handoff",
              action: "handoff_coding_session",
              ...(targetProjectId !== undefined ? { projectId: targetProjectId } : {}),
              sessionId: parsed.data.sourceSessionId,
              harnessId: parsed.data.targetHarnessId,
              ...(parsed.data.origin !== undefined ? { origin: parsed.data.origin } : {}),
              ...(parsed.data.sourceMindSessionId !== undefined
                ? { sourceMindSessionId: parsed.data.sourceMindSessionId }
                : {}),
              ...(parsed.data.sourceDispatchProposalId !== undefined
                ? { sourceDispatchProposalId: parsed.data.sourceDispatchProposalId }
                : {}),
              ...(parsed.data.mindDispatch !== undefined
                ? { mindDispatch: parsed.data.mindDispatch }
                : {}),
              ...(parsed.data.runtimeMode !== undefined
                ? { requestedRuntimeMode: parsed.data.runtimeMode }
                : {}),
              ...(parsed.data.worktreeId !== undefined
                ? { worktreeId: parsed.data.worktreeId }
                : {}),
              ...(parsed.data.createWorktree !== undefined
                ? { createWorktree: parsed.data.createWorktree }
                : {}),
              ...(parsed.data.useMainWorkspace !== undefined
                ? { useMainWorkspace: parsed.data.useMainWorkspace }
                : {}),
              ...(inheritedWorktreeId !== undefined ? { inheritedWorktreeId } : {}),
              rawParams,
              clientActionId,
              isLocal: connection.isLocal,
            },
            () => sessions.handoffSession(parsed.data, clientActionId),
            (result) => ({
              projectId: result.session.projectId,
              sessionId: result.session.sessionId,
              ...(result.session.sourceMindSessionId !== undefined
                ? { sourceMindSessionId: result.session.sourceMindSessionId }
                : {}),
              ...(result.session.sourceDispatchProposalId !== undefined
                ? { sourceDispatchProposalId: result.session.sourceDispatchProposalId }
                : {}),
              requestedRuntimeMode: result.session.runtimeMode,
              ...(parsed.data.mindDispatch?.approvedByDeviceId !== undefined
                ? { deviceId: parsed.data.mindDispatch.approvedByDeviceId }
                : {}),
            }),
          )) as unknown as JsonObject;
        }

        case "session.handoff.receive": {
          this.assertAcceptingMutations();
          const clientActionId = this.requireClientActionId(req);
          if (this.sessions === null) {
            throw new KotoTransportError(
              createKotoError("internal_error", "Session manager is not initialized", true),
            );
          }
          const rawParams = (req.params ?? {}) as Record<string, unknown>;
          const parsed = sessionHandoffReceiveParamsSchema.safeParse(rawParams);
          if (!parsed.success) {
            throw new KotoTransportError(
              createKotoError("invalid_request", parsed.error.message, false),
            );
          }
          const sessions = this.sessions;
          return (await this.executeMindGuardedWrite(
            {
              method: "session.handoff.receive",
              action: "handoff_coding_session",
              projectId: parsed.data.targetProjectId,
              harnessId: parsed.data.targetHarnessId,
              ...(parsed.data.origin !== undefined ? { origin: parsed.data.origin } : {}),
              ...(parsed.data.sourceMindSessionId !== undefined
                ? { sourceMindSessionId: parsed.data.sourceMindSessionId }
                : {}),
              ...(parsed.data.sourceDispatchProposalId !== undefined
                ? { sourceDispatchProposalId: parsed.data.sourceDispatchProposalId }
                : {}),
              ...(parsed.data.mindDispatch !== undefined
                ? { mindDispatch: parsed.data.mindDispatch }
                : {}),
              ...(parsed.data.runtimeMode !== undefined
                ? { requestedRuntimeMode: parsed.data.runtimeMode }
                : {}),
              ...(parsed.data.worktreeId !== undefined
                ? { worktreeId: parsed.data.worktreeId }
                : {}),
              ...(parsed.data.createWorktree !== undefined
                ? { createWorktree: parsed.data.createWorktree }
                : {}),
              ...(parsed.data.useMainWorkspace !== undefined
                ? { useMainWorkspace: parsed.data.useMainWorkspace }
                : {}),
              rawParams,
              clientActionId,
              isLocal: connection.isLocal,
            },
            () => sessions.receiveCrossMachineHandoff(parsed.data, clientActionId),
            (result) => ({
              projectId: result.session.projectId,
              sessionId: result.session.sessionId,
              ...(result.session.sourceMindSessionId !== undefined
                ? { sourceMindSessionId: result.session.sourceMindSessionId }
                : {}),
              ...(result.session.sourceDispatchProposalId !== undefined
                ? { sourceDispatchProposalId: result.session.sourceDispatchProposalId }
                : {}),
              requestedRuntimeMode: result.session.runtimeMode,
              ...(parsed.data.mindDispatch?.approvedByDeviceId !== undefined
                ? { deviceId: parsed.data.mindDispatch.approvedByDeviceId }
                : {}),
            }),
          )) as unknown as JsonObject;
        }

        case "session.list": {
          const parsed = sessionListParamsSchema.safeParse(req.params ?? {});
          if (!parsed.success) {
            throw new KotoTransportError(
              createKotoError("invalid_request", parsed.error.message, false),
            );
          }
          return sessionListResultSchema.parse({
            sessions: this.store.listSessions(parsed.data.projectId),
            epochId: this.store.getEpochId(),
            machineSeq: this.store.getLatestSeq(),
          }) as unknown as JsonObject;
        }

        case "session.get": {
          const parsed = sessionGetParamsSchema.safeParse(req.params ?? {});
          if (!parsed.success) {
            throw new KotoTransportError(
              createKotoError("invalid_request", parsed.error.message, false),
            );
          }
          const session = this.store.getSession(parsed.data.sessionId);
          if (session === undefined) {
            throw new KotoTransportError(
              createKotoError(
                "not_found",
                `Coding Session "${parsed.data.sessionId}" not found`,
                false,
                {
                  sessionId: parsed.data.sessionId,
                },
              ),
            );
          }
          const activeTurn = this.store.getActiveTurn(session.sessionId);
          const queuedTurns = this.store.listQueuedTurns(session.sessionId);
          const pendingRuntimeRequests = this.store.listRuntimeRequests({
            sessionId: session.sessionId,
            status: "pending",
          });
          return sessionGetResultSchema.parse({
            session,
            ...(activeTurn !== undefined ? { activeTurn } : {}),
            queuedTurns,
            pendingRuntimeRequests,
            epochId: this.store.getEpochId(),
            sessionSeq: session.sessionSeq,
          }) as unknown as JsonObject;
        }

        case "session.prompt.get": {
          const parsed = sessionGetParamsSchema
            .extend(sessionCreationGetParamsSchema.shape)
            .safeParse(req.params);
          if (!parsed.success || !this.sessions)
            throw new KotoTransportError(
              createKotoError("invalid_request", "请指定需要核对的会话和消息", false),
            );
          return this.sessions.getPromptReceipt(parsed.data.sessionId, parsed.data.clientActionId);
        }
        case "session.steer":
        case "session.prompt": {
          this.assertAcceptingMutations();
          const clientActionId = this.requireClientActionId(req);
          if (this.sessions === null) {
            throw new KotoTransportError(
              createKotoError("internal_error", "Session manager is not initialized", true),
            );
          }
          const rawParams = (req.params ?? {}) as Record<string, unknown>;
          // Use a distinct method for delayed steering so older peers reject
          // it instead of silently stripping an unfamiliar turn constraint.
          const parsed = sessionPromptParamsSchema.safeParse(
            req.method === "session.steer" ? { ...rawParams, deliveryMode: "steer" } : rawParams,
          );
          if (req.method === "session.steer" && !parsed.data?.expectedTurnId) {
            throw new KotoTransportError(
              createKotoError("invalid_request", "请指定要引导的轮次", false),
            );
          }
          if (!parsed.success) {
            throw new KotoTransportError(
              createKotoError("invalid_request", parsed.error.message, false),
            );
          }
          const targetSession = this.store.getSession(parsed.data.sessionId);
          const sessions = this.sessions;
          return (await this.executeMindGuardedWrite(
            {
              method: "session.prompt",
              action: "continue_coding_session",
              ...(targetSession !== undefined ? { projectId: targetSession.projectId } : {}),
              sessionId: parsed.data.sessionId,
              ...(parsed.data.mindDispatch !== undefined
                ? { mindDispatch: parsed.data.mindDispatch }
                : {}),
              ...(parsed.data.runtimeMode !== undefined
                ? { requestedRuntimeMode: parsed.data.runtimeMode }
                : targetSession !== undefined
                  ? { requestedRuntimeMode: targetSession.runtimeMode }
                  : {}),
              rawParams,
              clientActionId,
              isLocal: connection.isLocal,
            },
            () => sessions.promptSession(parsed.data, clientActionId),
            (result) => ({
              ...(targetSession !== undefined ? { projectId: targetSession.projectId } : {}),
              sessionId: result.sessionId,
              ...(parsed.data.mindDispatch?.sourceMindSessionId !== undefined
                ? { sourceMindSessionId: parsed.data.mindDispatch.sourceMindSessionId }
                : {}),
              ...(parsed.data.mindDispatch?.sourceDispatchProposalId !== undefined
                ? { sourceDispatchProposalId: parsed.data.mindDispatch.sourceDispatchProposalId }
                : {}),
              requestedRuntimeMode: result.turn.runtimeMode,
              ...(parsed.data.mindDispatch?.approvedByDeviceId !== undefined
                ? { deviceId: parsed.data.mindDispatch.approvedByDeviceId }
                : {}),
            }),
          )) as unknown as JsonObject;
        }

        case "session.compact": {
          this.assertAcceptingMutations();
          const clientActionId = this.requireClientActionId(req);
          if (!this.sessions) {
            throw new KotoTransportError(
              createKotoError("internal_error", "会话服务尚未就绪", true),
            );
          }
          const parsed = sessionCompactParamsSchema.safeParse(req.params ?? {});
          if (!parsed.success) {
            throw new KotoTransportError(
              createKotoError("invalid_request", "请选择要压缩的会话", false),
            );
          }
          return await this.sessions.compactSession(parsed.data.sessionId, clientActionId);
        }

        case "session.turn.update": {
          this.assertAcceptingMutations();
          const clientActionId = this.requireClientActionId(req);
          if (this.sessions === null) {
            throw new KotoTransportError(
              createKotoError("internal_error", "Session manager is not initialized", true),
            );
          }
          const parsed = sessionTurnUpdateParamsSchema.safeParse(req.params ?? {});
          if (!parsed.success) {
            throw new KotoTransportError(
              createKotoError("invalid_request", parsed.error.message, false),
            );
          }
          return (await this.sessions.updateQueuedTurn(
            parsed.data,
            clientActionId,
          )) as unknown as JsonObject;
        }

        case "session.cancel": {
          const clientActionId = this.requireClientActionId(req);
          if (this.sessions === null) {
            throw new KotoTransportError(
              createKotoError("internal_error", "Session manager is not initialized", true),
            );
          }
          const rawParams = (req.params ?? {}) as Record<string, unknown>;
          const parsed = sessionCancelParamsSchema.safeParse(rawParams);
          if (!parsed.success) {
            throw new KotoTransportError(
              createKotoError("invalid_request", parsed.error.message, false),
            );
          }
          const targetSession = this.store.getSession(parsed.data.sessionId);
          const sessions = this.sessions;
          const cancelResult = await this.executeMindGuardedWrite(
            {
              method: "session.cancel",
              action: "interrupt_coding_session",
              ...(targetSession !== undefined ? { projectId: targetSession.projectId } : {}),
              ...(targetSession !== undefined ? { targetSessionOrigin: targetSession.origin } : {}),
              sessionId: parsed.data.sessionId,
              ...(parsed.data.mindDispatch !== undefined
                ? { mindDispatch: parsed.data.mindDispatch }
                : {}),
              rawParams,
              clientActionId,
              isLocal: connection.isLocal,
            },
            () => sessions.cancelSession(parsed.data, clientActionId),
            (result) => ({
              ...(targetSession !== undefined ? { projectId: targetSession.projectId } : {}),
              sessionId: result.sessionId,
              ...(parsed.data.mindDispatch?.sourceMindSessionId !== undefined
                ? { sourceMindSessionId: parsed.data.mindDispatch.sourceMindSessionId }
                : {}),
              ...(parsed.data.mindDispatch?.sourceDispatchProposalId !== undefined
                ? { sourceDispatchProposalId: parsed.data.mindDispatch.sourceDispatchProposalId }
                : {}),
              ...(parsed.data.mindDispatch?.approvedByDeviceId !== undefined
                ? { deviceId: parsed.data.mindDispatch.approvedByDeviceId }
                : {}),
            }),
          );
          if (parsed.data.force === true && parsed.data.mindDispatch === undefined) {
            this.auditLogger?.append({
              eventType: "panic.session_interrupted",
              outcome: "cancelled",
              ...(this.machineId !== null ? { machineId: this.machineId } : {}),
              ...(targetSession !== undefined ? { projectId: targetSession.projectId } : {}),
              sessionId: parsed.data.sessionId,
              ...(targetSession?.sourceMindSessionId !== undefined
                ? { sourceMindSessionId: targetSession.sourceMindSessionId }
                : {}),
              actor: "user",
              clientActionId,
              method: "session.cancel",
              reason: parsed.data.reason ?? "single_session_force_interrupt",
              details: {
                force: true,
                cancelled: cancelResult.cancelled,
                isLocal: connection.isLocal,
              },
              nowMs: this.options.now ? this.options.now() : Date.now(),
            });
          }
          return cancelResult as unknown as JsonObject;
        }

        case "session.snapshot": {
          if (this.sessions === null) {
            throw new KotoTransportError(
              createKotoError("internal_error", "Session manager is not initialized", true),
            );
          }
          const parsed = sessionSnapshotParamsSchema.safeParse(req.params ?? {});
          if (!parsed.success) {
            throw new KotoTransportError(
              createKotoError("invalid_request", parsed.error.message, false),
            );
          }
          return this.sessions.getSessionSnapshot(parsed.data.sessionId) as unknown as JsonObject;
        }

        case "session.events.page": {
          if (this.sessions === null) {
            throw new KotoTransportError(
              createKotoError("internal_error", "Session manager is not initialized", true),
            );
          }
          const parsed = sessionEventsPageParamsSchema.safeParse(req.params ?? {});
          if (!parsed.success) {
            throw new KotoTransportError(
              createKotoError("invalid_request", parsed.error.message, false),
            );
          }
          return this.sessions.getSessionEventsPage(parsed.data) as unknown as JsonObject;
        }

        case "session.strategy.update": {
          this.assertAcceptingMutations();
          const clientActionId = this.requireClientActionId(req);
          if (this.sessions === null) {
            throw new KotoTransportError(
              createKotoError("internal_error", "Session manager is not initialized", true),
            );
          }
          const rawParams = req.params ?? {};
          if (
            typeof rawParams === "object" &&
            rawParams !== null &&
            "harnessId" in rawParams &&
            (rawParams as Record<string, unknown>).harnessId !== undefined
          ) {
            throw new KotoTransportError(
              createKotoError(
                "invalid_request",
                "Cannot change Harness on an existing Coding Session; create a Handoff instead (ADR-0004)",
                false,
                { field: "harnessId" },
              ),
            );
          }
          const parsed = sessionStrategyUpdateParamsSchema.safeParse(rawParams);
          if (!parsed.success) {
            throw new KotoTransportError(
              createKotoError("invalid_request", parsed.error.message, false),
            );
          }
          return (await this.sessions.updateSessionStrategy(
            parsed.data,
            clientActionId,
          )) as unknown as JsonObject;
        }

        case "session.settle": {
          return this.dispatchSessionMutation(
            req,
            sessionSettleParamsSchema,
            (sessions, data, id) => sessions.settleSession(data, id),
          );
        }

        case "session.reopen": {
          return this.dispatchSessionMutation(
            req,
            sessionReopenParamsSchema,
            (sessions, data, id) => sessions.reopenSession(data, id),
          );
        }

        case "session.rename": {
          return this.dispatchSessionMutation(
            req,
            sessionRenameParamsSchema,
            (sessions, data, id) => sessions.renameSession(data, id),
          );
        }

        case "session.delete": {
          return this.dispatchSessionMutation(
            req,
            sessionDeleteParamsSchema,
            (sessions, data, id) => sessions.deleteSession(data, id),
          );
        }

        case "session.runtime_request.respond": {
          const clientActionId = this.requireClientActionId(req);
          if (this.sessions === null) {
            throw new KotoTransportError(
              createKotoError("internal_error", "Session manager is not initialized", true),
            );
          }
          // Enforce two-layer decoupling red line BEFORE schema parsing so extra fields like origin="mind" are caught
          this.getDispatchGuard().assertRuntimeRequestNotFromMind(
            (req.params ?? {}) as Record<string, unknown>,
            clientActionId,
          );
          const parsed = sessionRuntimeRequestRespondParamsSchema.safeParse(req.params ?? {});
          if (!parsed.success) {
            throw new KotoTransportError(
              createKotoError("invalid_request", parsed.error.message, false),
            );
          }
          return (await this.sessions.respondRuntimeRequest(
            parsed.data,
            clientActionId,
          )) as unknown as JsonObject;
        }

        case "session.runtime_request.list": {
          const parsed = sessionRuntimeRequestListParamsSchema.safeParse(req.params ?? {});
          if (!parsed.success) {
            throw new KotoTransportError(
              createKotoError("invalid_request", parsed.error.message, false),
            );
          }
          return sessionRuntimeRequestListResultSchema.parse({
            requests: this.store.listRuntimeRequests({
              ...(parsed.data.sessionId !== undefined ? { sessionId: parsed.data.sessionId } : {}),
              ...(parsed.data.status !== undefined ? { status: parsed.data.status } : {}),
            }),
            epochId: this.store.getEpochId(),
          }) as unknown as JsonObject;
        }

        case "session.subagents": {
          const params = subagentParamsSchema.safeParse(req.params);
          if (!params.success)
            throw new KotoTransportError(
              createKotoError("invalid_request", "Invalid child session", false),
            );
          const result = this.store.subagentPage(params.data);
          if (!result)
            throw new KotoTransportError(
              createKotoError("not_found", "Child session unavailable", false),
            );
          return result as unknown as JsonObject;
        }
        case "session.diff.summary": {
          if (this.gitDiff === null) {
            throw new KotoTransportError(
              createKotoError("internal_error", "Git diff manager is not initialized", true),
            );
          }
          const parsed = sessionDiffSummaryParamsSchema.safeParse(req.params ?? {});
          if (!parsed.success) {
            throw new KotoTransportError(
              createKotoError("invalid_request", parsed.error.message, false),
            );
          }
          return (await this.gitDiff.getSessionDiffSummary(parsed.data)) as unknown as JsonObject;
        }

        case "session.diff.chunk": {
          if (this.gitDiff === null) {
            throw new KotoTransportError(
              createKotoError("internal_error", "Git diff manager is not initialized", true),
            );
          }
          const parsed = sessionDiffChunkParamsSchema.safeParse(req.params ?? {});
          if (!parsed.success) {
            throw new KotoTransportError(
              createKotoError("invalid_request", parsed.error.message, false),
            );
          }
          return (await this.gitDiff.getSessionDiffChunk(parsed.data)) as unknown as JsonObject;
        }

        case "session.diff.patch": {
          if (this.gitDiff === null) {
            throw new KotoTransportError(
              createKotoError("internal_error", "Git diff manager is not initialized", true),
            );
          }
          const parsed = sessionDiffPatchParamsSchema.safeParse(req.params ?? {});
          if (!parsed.success) {
            throw new KotoTransportError(
              createKotoError("invalid_request", parsed.error.message, false),
            );
          }
          return (await this.gitDiff.getSessionDiffPatch(parsed.data)) as unknown as JsonObject;
        }

        case "session.git.file_action": {
          this.assertAcceptingMutations();
          const clientActionId = this.requireClientActionId(req);
          if (this.gitDiff === null) {
            throw new KotoTransportError(
              createKotoError("internal_error", "Git diff manager is not initialized", true),
            );
          }
          const parsed = sessionGitFileActionParamsSchema.safeParse(req.params ?? {});
          if (!parsed.success) {
            throw new KotoTransportError(
              createKotoError("invalid_request", parsed.error.message, false),
            );
          }
          return (await this.gitDiff.performGitFileAction(
            parsed.data,
            clientActionId,
          )) as unknown as JsonObject;
        }

        case "project.scripts.update": {
          this.assertAcceptingMutations();
          const clientActionId = this.requireClientActionId(req);
          const parsed = projectScriptsUpdateParamsSchema.safeParse(req.params ?? {});
          if (!parsed.success) {
            throw new KotoTransportError(
              createKotoError("invalid_request", parsed.error.message, false),
            );
          }

          const outcome = this.store.updateProject({
            projectId: parsed.data.projectId,
            quickScripts: parsed.data.scripts,
            clientActionId,
          });

          if (!outcome.deduplicated && outcome.event !== undefined) {
            this.broadcastEvent(outcome.event);
          }

          return projectScriptsUpdateResultSchema.parse({
            project: outcome.project,
            epochId: outcome.epochId,
            machineSeq: outcome.machineSeq,
          }) as unknown as JsonObject;
        }

        case "project.scripts.run": {
          this.assertAcceptingMutations();
          const clientActionId = this.requireClientActionId(req);
          if (this.scriptRunner === null) {
            throw new KotoTransportError(
              createKotoError("internal_error", "Project script runner is not initialized", true),
            );
          }
          const parsed = projectScriptRunParamsSchema.safeParse(req.params ?? {});
          if (!parsed.success) {
            throw new KotoTransportError(
              createKotoError("invalid_request", parsed.error.message, false),
            );
          }
          const cached = this.store.getCachedClientAction(clientActionId, "project.scripts.run");
          if (cached !== null) {
            return projectScriptRunResultSchema.parse(cached) as unknown as JsonObject;
          }
          const result = await this.scriptRunner.runScript(parsed.data);
          this.store.saveClientAction(clientActionId, "project.scripts.run", result);
          return result as unknown as JsonObject;
        }

        case "machine.metrics.subscribe": {
          if (this.metricsMonitor === null) {
            throw new KotoTransportError(
              createKotoError("internal_error", "Machine metrics monitor is not initialized", true),
            );
          }
          const parsed = machineMetricsSubscribeParamsSchema.safeParse(req.params ?? {});
          if (!parsed.success) {
            throw new KotoTransportError(
              createKotoError("invalid_request", parsed.error.message, false),
            );
          }
          return this.metricsMonitor.subscribe(
            connection,
            mux,
            parsed.data.intervalMs,
          ) as unknown as JsonObject;
        }

        case "machine.metrics.unsubscribe": {
          if (this.metricsMonitor === null) {
            throw new KotoTransportError(
              createKotoError("internal_error", "Machine metrics monitor is not initialized", true),
            );
          }
          return this.metricsMonitor.unsubscribe(connection) as unknown as JsonObject;
        }

        case "session.git.commit_push": {
          this.assertAcceptingMutations();
          const clientActionId = this.requireClientActionId(req);
          if (this.gitDiff === null) {
            throw new KotoTransportError(
              createKotoError("internal_error", "Git diff manager is not initialized", true),
            );
          }
          const parsed = sessionGitCommitPushParamsSchema.safeParse(req.params ?? {});
          if (!parsed.success) {
            throw new KotoTransportError(
              createKotoError("invalid_request", parsed.error.message, false),
            );
          }
          return (await this.gitDiff.commitAndPush(
            parsed.data,
            clientActionId,
          )) as unknown as JsonObject;
        }

        case "session.git.checkout": {
          this.assertAcceptingMutations();
          const clientActionId = this.requireClientActionId(req);
          if (this.gitDiff === null) {
            throw new KotoTransportError(
              createKotoError("internal_error", "Git diff manager is not initialized", true),
            );
          }
          const parsed = sessionGitCheckoutParamsSchema.safeParse(req.params ?? {});
          if (!parsed.success) {
            throw new KotoTransportError(
              createKotoError("invalid_request", parsed.error.message, false),
            );
          }
          return (await this.gitDiff.checkoutBranch(
            parsed.data,
            clientActionId,
          )) as unknown as JsonObject;
        }

        case "pty.history": {
          const parsed = ptyHistoryParamsSchema.safeParse(req.params);
          if (!parsed.success || !this.ptyManager)
            throw new KotoTransportError(createKotoError("invalid_request", "缺少终端信息", false));
          return await this.ptyManager.historyPage(parsed.data, connection);
        }
        case "pty.attach": {
          this.assertAcceptingMutations();
          const manager = this.ptyManager;
          if (!manager)
            throw new KotoTransportError(createKotoError("internal_error", "终端暂不可用", true));
          const schema = connection.isLocal ? ptyAttachParamsSchema : hubPtyAttachParamsSchema;
          const parsed = schema.safeParse(req.params);
          if (!parsed.success)
            throw new KotoTransportError(createKotoError("invalid_request", "缺少终端信息", false));
          if (this.sessions?.isDrainingSession(parsed.data.sessionId)) {
            throw new KotoTransportError(createKotoError("forbidden", "会话正在关闭", false));
          }
          return this.executePtyOperation(
            connection,
            { method: req.method, sessionId: parsed.data.sessionId },
            () => manager.attachPty(parsed.data, connection, mux),
          ) as unknown as JsonObject;
        }

        case "pty.spawn": {
          this.assertAcceptingMutations();
          if (this.ptyManager === null) {
            throw new KotoTransportError(
              createKotoError("internal_error", "PTY manager is not initialized", true),
            );
          }
          const schema = connection.isLocal ? ptySpawnParamsSchema : hubPtySpawnParamsSchema;
          const parsed = schema.safeParse(req.params ?? {});
          if (!parsed.success) {
            throw new KotoTransportError(
              createKotoError("invalid_request", parsed.error.message, false),
            );
          }
          if (parsed.data.restore && parsed.data.sessionId && parsed.data.instanceId) {
            const device = "hubDeviceId" in parsed.data ? parsed.data.hubDeviceId : undefined;
            await this.ptyManager.waitForHistory(
              parsed.data.sessionId,
              connection.isLocal ? null : typeof device === "string" ? device : null,
              parsed.data.instanceId,
            );
            this.assertAcceptingMutations();
          }
          if (parsed.data.sessionId && this.sessions?.isDrainingSession(parsed.data.sessionId)) {
            throw new KotoTransportError(createKotoError("forbidden", "会话正在关闭", false));
          }
          const ptyManager = this.ptyManager;
          return this.executePtyOperation(
            connection,
            {
              method: "pty.spawn",
              ...(parsed.data.projectId !== undefined ? { projectId: parsed.data.projectId } : {}),
              ...(parsed.data.sessionId !== undefined ? { sessionId: parsed.data.sessionId } : {}),
            },
            () => ptyManager.spawnPty(parsed.data, connection, mux),
          ) as unknown as JsonObject;
        }

        case "pty.resize": {
          if (this.ptyManager === null) {
            throw new KotoTransportError(
              createKotoError("internal_error", "PTY manager is not initialized", true),
            );
          }
          const parsed = ptyResizeParamsSchema.safeParse(req.params ?? {});
          if (!parsed.success) {
            throw new KotoTransportError(
              createKotoError("invalid_request", parsed.error.message, false),
            );
          }
          const ptyManager = this.ptyManager;
          return this.executePtyOperation(
            connection,
            { method: "pty.resize", ptyId: parsed.data.ptyId },
            () => ptyManager.resizePty(parsed.data, connection),
          ) as unknown as JsonObject;
        }

        case "pty.close": {
          if (this.ptyManager === null) {
            throw new KotoTransportError(
              createKotoError("internal_error", "PTY manager is not initialized", true),
            );
          }
          const parsed = ptyCloseParamsSchema.safeParse(req.params ?? {});
          if (!parsed.success) {
            throw new KotoTransportError(
              createKotoError("invalid_request", parsed.error.message, false),
            );
          }
          const ptyManager = this.ptyManager;
          return this.executePtyOperation(
            connection,
            { method: "pty.close", ptyId: parsed.data.ptyId },
            () => ptyManager.closePty(parsed.data, connection),
          ) as unknown as JsonObject;
        }

        default:
          throw new KotoTransportError(
            createKotoError("not_found", `Unknown RPC method "${req.method}"`, false, {
              method: req.method,
            }),
          );
      }
    } catch (err) {
      if (err instanceof MachineExitError && err.reason === "insufficient_disk_space") {
        throw new KotoTransportError(
          createKotoError("internal_error", err.message, true, {
            reason: err.reason,
          }),
        );
      }
      throw err;
    }
  }

  private async executeMindGuardedWrite<TResult>(
    check: MindWriteCheckInput,
    executor: () => Promise<TResult>,
    buildAudit: (result: TResult) => {
      readonly projectId?: string;
      readonly sessionId?: string;
      readonly sourceMindSessionId?: string;
      readonly sourceDispatchProposalId?: string;
      readonly requestedRuntimeMode?: RuntimeMode;
      readonly deviceId?: string;
    },
  ): Promise<TResult> {
    const guard = this.getDispatchGuard();
    guard.assertMindWriteAllowed(check);
    const result = await executor();
    if (guard.isMindWriteRequest(check)) {
      const meta = buildAudit(result);
      guard.recordMindWriteExecuted({
        method: check.method,
        action: check.action,
        ...(check.clientActionId !== undefined ? { clientActionId: check.clientActionId } : {}),
        ...meta,
      });
    }
    return result;
  }

  private executePtyOperation<TResult>(
    connection: TransportConnection,
    meta: {
      readonly method: string;
      readonly ptyId?: string;
      readonly projectId?: string;
      readonly sessionId?: string;
    },
    operation: () => TResult,
  ): TResult {
    try {
      return operation();
    } catch (err) {
      if (
        !connection.isLocal &&
        this.config !== null &&
        !this.config.allowRemoteTerminal &&
        isKotoTransportError(err) &&
        err.kotoError.code === "forbidden"
      ) {
        this.dispatchGuard?.recordRemotePtyDenied({
          method: meta.method,
          adapterId: connection.adapterId,
          ...(meta.ptyId !== undefined ? { ptyId: meta.ptyId } : {}),
          ...(meta.projectId !== undefined ? { projectId: meta.projectId } : {}),
          ...(meta.sessionId !== undefined ? { sessionId: meta.sessionId } : {}),
        });
      }
      throw err;
    }
  }

  private async dispatchSessionMutation<TParams, TResult>(
    req: ReqFrame,
    schema: {
      safeParse(
        input: unknown,
      ):
        | { readonly success: true; readonly data: TParams }
        | { readonly success: false; readonly error: { readonly message: string } };
    },
    handler: (
      sessions: SessionManager,
      params: TParams,
      clientActionId: string,
    ) => Promise<TResult>,
  ): Promise<JsonObject> {
    this.assertAcceptingMutations();
    const clientActionId = this.requireClientActionId(req);
    if (this.sessions === null) {
      throw new KotoTransportError(
        createKotoError("internal_error", "Session manager is not initialized", true),
      );
    }
    const parsed = schema.safeParse(req.params ?? {});
    if (!parsed.success) {
      throw new KotoTransportError(createKotoError("invalid_request", parsed.error.message, false));
    }
    return (await handler(this.sessions, parsed.data, clientActionId)) as unknown as JsonObject;
  }

  private scheduleStop(reason: string, drainTimeoutMs?: number) {
    this.stopCommitted = true;
    const timer = setTimeout(() => {
      // The CLI callback also calls shutdown. Install the correct timeout first.
      void this.shutdown({ reason, ...(drainTimeoutMs !== undefined ? { drainTimeoutMs } : {}) });
      this.options.onShutdownRequested?.(reason);
    }, 10);
    timer.unref();
  }

  private releaseDrain() {
    clearTimeout(this.drainLease?.timer);
    delete this.drainLease;
  }

  private drainActive() {
    // Also enforce the deadline before each operation when timers are delayed by sleep.
    if (this.drainLease && Date.now() >= this.drainLease.deadline) this.releaseDrain();
    return this.drainLease !== undefined;
  }

  private assertAcceptingMutations(): void {
    if (this.status === "draining" || this.stopCommitted || this.drainActive()) {
      throw new KotoTransportError(
        createKotoError("conflict", "Machine daemon is draining and not accepting mutations", true),
      );
    }
  }

  private requireClientActionId(req: ReqFrame): string {
    if (typeof req.clientActionId !== "string" || req.clientActionId.trim().length === 0) {
      throw new KotoTransportError(
        createKotoError(
          "invalid_request",
          `RPC method "${req.method}" requires a non-empty clientActionId`,
          false,
          { method: req.method },
        ),
      );
    }
    return req.clientActionId;
  }

  private validateProjectRootPath(rawPath: string): string {
    if (!existsSync(rawPath)) {
      throw new KotoTransportError(
        createKotoError("not_found", `Project rootPath does not exist: ${rawPath}`, false, {
          rootPath: rawPath,
        }),
      );
    }
    let resolved: string;
    try {
      resolved = realpathSync(rawPath);
      if (!statSync(resolved).isDirectory()) {
        throw new KotoTransportError(
          createKotoError(
            "invalid_request",
            `Project rootPath is not a directory: ${rawPath}`,
            false,
            {
              rootPath: rawPath,
            },
          ),
        );
      }
    } catch (err) {
      if (isKotoTransportError(err)) {
        throw err;
      }
      throw new KotoTransportError(
        createKotoError(
          "invalid_request",
          `Cannot access project rootPath "${rawPath}": ${err instanceof Error ? err.message : String(err)}`,
          false,
        ),
      );
    }
    return resolved;
  }

  private async handleSubscribe(
    connection: TransportConnection,
    mux: StreamMux,
    sub: SubFrame,
  ): Promise<void> {
    if (this.store === null || mux.state !== "open") {
      return;
    }

    let parsedChannel: ReturnType<typeof parseLogicalChannel>;
    try {
      parsedChannel = parseLogicalChannel(sub.channel);
    } catch {
      const errRes: ResFrame = resFrameSchema.parse({
        type: "res",
        id: sub.id,
        ok: false,
        error: createKotoError(
          "not_found",
          `Unsupported subscription channel "${sub.channel}"`,
          false,
          { channel: sub.channel },
        ),
      });
      await mux.sendControlFrame(errRes).catch(() => {});
      return;
    }

    if (parsedChannel.kind === "session") {
      await this.handleSessionSubscribe(connection, mux, sub, parsedChannel.sessionId);
      return;
    }

    if (parsedChannel.kind !== "events") {
      const errRes: ResFrame = resFrameSchema.parse({
        type: "res",
        id: sub.id,
        ok: false,
        error: createKotoError(
          "not_found",
          `Unsupported subscription channel "${sub.channel}"`,
          false,
          { channel: sub.channel },
        ),
      });
      await mux.sendControlFrame(errRes).catch(() => {});
      return;
    }

    // Prune expired events (>7 days / >10,000 rows) before evaluating catch-up windows
    this.store.pruneEvents();

    const currentEpochId = this.store.getEpochId();
    const latestSeq = this.store.getLatestSeq();
    const oldestRetainedSeq = this.store.getOldestRetainedSeq();

    let evaluation = validateSubCursor(sub, {
      currentEpochId,
      latestSeq,
      ...(oldestRetainedSeq !== undefined ? { oldestRetainedSeq } : {}),
      maxLag: this.maxCatchupLag,
    });

    // If all retained events aged out while latestSeq > 0, incremental catch-up is impossible.
    if (evaluation.mode === "incremental" && oldestRetainedSeq === undefined && latestSeq > 0) {
      evaluation = {
        mode: "resync_required",
        reason: "history_pruned",
        error: createKotoError(
          "resync_required",
          `All retained event history up to seq ${latestSeq} has been pruned`,
          true,
          {
            reason: "history_pruned",
            afterSeq: sub.afterSeq ?? 0,
            latestSeq,
          },
        ),
      };
    }

    if (evaluation.mode === "up_to_date") {
      const subscriber: EventSubscriber = {
        connection,
        mux,
        lastDeliveredSeq: latestSeq,
        replaying: true,
        pendingLiveEvents: [],
      };
      this.eventSubscribers.set(connection, subscriber);

      const ackResult = machineSubscribeAckResultSchema.parse({
        status: "subscribed",
        mode: "up_to_date",
        epochId: currentEpochId,
        machineSeq: latestSeq,
      });
      const ackRes: ResFrame = resFrameSchema.parse({
        type: "res",
        id: sub.id,
        ok: true,
        result: ackResult as unknown as JsonObject,
      });
      try {
        await mux.sendControlFrame(ackRes);
      } catch {
        if (this.eventSubscribers.get(connection) === subscriber) {
          this.eventSubscribers.delete(connection);
        }
        return;
      }
      await this.drainSubscriberQueue(connection, subscriber);
      return;
    }

    if (evaluation.mode === "incremental") {
      const events = this.store.getEventsAfter(sub.afterSeq ?? 0);
      const lastSeq = events.length > 0 ? (events[events.length - 1]?.seq ?? latestSeq) : latestSeq;
      const subscriber: EventSubscriber = {
        connection,
        mux,
        lastDeliveredSeq: lastSeq,
        replaying: true,
        pendingLiveEvents: [],
      };
      this.eventSubscribers.set(connection, subscriber);

      const ackResult = machineSubscribeAckResultSchema.parse({
        status: "subscribed",
        mode: "incremental",
        epochId: currentEpochId,
        machineSeq: lastSeq,
        replayCount: events.length,
      });
      const ackRes: ResFrame = resFrameSchema.parse({
        type: "res",
        id: sub.id,
        ok: true,
        result: ackResult as unknown as JsonObject,
      });
      try {
        await mux.sendControlFrame(ackRes);
      } catch {
        if (this.eventSubscribers.get(connection) === subscriber) {
          this.eventSubscribers.delete(connection);
        }
        return;
      }

      for (const frame of events) {
        if (mux.state !== "open" || this.eventSubscribers.get(connection) !== subscriber) {
          return;
        }
        try {
          await mux.sendEvent(frame);
        } catch {
          if (this.eventSubscribers.get(connection) === subscriber) {
            this.eventSubscribers.delete(connection);
          }
          return;
        }
      }

      await this.drainSubscriberQueue(connection, subscriber);
      return;
    }

    // resync_required: return compact directory snapshot and subscribe at snapshot.machineSeq
    const snapshot = this.getDirectorySnapshot();
    const payload = resyncRequiredPayloadSchema.parse({
      reason: evaluation.reason,
      expectedEpochId: snapshot.epochId,
      ...(sub.epochId !== undefined ? { requestedEpochId: sub.epochId } : {}),
      latestMachineSeq: snapshot.machineSeq,
      snapshot,
    });

    const subscriber: EventSubscriber = {
      connection,
      mux,
      lastDeliveredSeq: snapshot.machineSeq,
      replaying: true,
      pendingLiveEvents: [],
    };
    this.eventSubscribers.set(connection, subscriber);

    const resyncRes: ResFrame = resFrameSchema.parse({
      type: "res",
      id: sub.id,
      ok: false,
      error: createKotoError(
        "resync_required",
        evaluation.error.message,
        true,
        payload as unknown as JsonObject,
      ),
    });
    try {
      await mux.sendControlFrame(resyncRes);
    } catch {
      if (this.eventSubscribers.get(connection) === subscriber) {
        this.eventSubscribers.delete(connection);
      }
      return;
    }
    await this.drainSubscriberQueue(connection, subscriber);
  }

  private async drainSubscriberQueue(
    connection: TransportConnection,
    subscriber: EventSubscriber,
  ): Promise<void> {
    while (subscriber.pendingLiveEvents.length > 0) {
      if (subscriber.mux.state !== "open" || this.eventSubscribers.get(connection) !== subscriber) {
        return;
      }
      const next = subscriber.pendingLiveEvents.shift();
      if (next === undefined || next.seq <= subscriber.lastDeliveredSeq) {
        continue;
      }
      subscriber.lastDeliveredSeq = next.seq;
      try {
        await subscriber.mux.sendEvent(next);
      } catch {
        if (this.eventSubscribers.get(connection) === subscriber) {
          this.eventSubscribers.delete(connection);
        }
        return;
      }
    }
    subscriber.replaying = false;
  }

  private async handleSessionSubscribe(
    connection: TransportConnection,
    mux: StreamMux,
    sub: SubFrame,
    sessionId: string,
  ): Promise<void> {
    if (this.store === null || this.sessions === null || mux.state !== "open") {
      return;
    }

    const session = this.store.getSession(sessionId);
    if (session === undefined) {
      const errRes: ResFrame = resFrameSchema.parse({
        type: "res",
        id: sub.id,
        ok: false,
        error: createKotoError("not_found", `Coding Session "${sessionId}" not found`, false, {
          sessionId,
        }),
      });
      await mux.sendControlFrame(errRes).catch(() => {});
      return;
    }

    const currentEpochId = this.store.getEpochId();
    const latestSeq = session.sessionSeq;
    const oldestRetainedSeq = this.store.getOldestRetainedSessionSeq(sessionId);

    let evaluation = validateSubCursor(sub, {
      currentEpochId,
      latestSeq,
      ...(oldestRetainedSeq !== undefined ? { oldestRetainedSeq } : {}),
      maxLag: this.sessionMaxCatchupLag,
    });

    if (evaluation.mode === "incremental" && oldestRetainedSeq === undefined && latestSeq > 0) {
      evaluation = {
        mode: "resync_required",
        reason: "history_pruned",
        error: createKotoError(
          "resync_required",
          `All retained session event history up to seq ${latestSeq} has been pruned`,
          true,
          {
            reason: "history_pruned",
            sessionId,
            afterSeq: sub.afterSeq ?? 0,
            latestSeq,
          },
        ),
      };
    }

    const subscriptionId = connection.handshake?.negotiatedCapabilities.includes("sessionResumeV2")
      ? sub.id
      : undefined;
    const setSubscriber = (subscriber: SessionSubscriber) => {
      let map = this.sessionSubscribers.get(sessionId);
      if (map === undefined) {
        map = new Map();
        this.sessionSubscribers.set(sessionId, map);
      }
      map.set(connection, subscriber);
    };

    const removeIfSame = (subscriber: SessionSubscriber) => {
      const map = this.sessionSubscribers.get(sessionId);
      if (map?.get(connection) === subscriber) {
        map.delete(connection);
        if (map.size === 0) {
          this.sessionSubscribers.delete(sessionId);
        }
      }
    };

    if (evaluation.mode === "up_to_date" || evaluation.mode === "incremental") {
      const replayEvents =
        evaluation.mode === "incremental"
          ? this.store.getSessionEventsAfter(sessionId, sub.afterSeq ?? 0)
          : [];
      const lastSeq =
        replayEvents.length > 0
          ? (replayEvents[replayEvents.length - 1]?.seq ?? latestSeq)
          : latestSeq;
      const draftSnapshot = this.sessions.getTurnDraftSnapshot(sessionId);

      const subscriber: SessionSubscriber = {
        subscriptionId,
        sessionId,
        connection,
        mux,
        lastDeliveredSeq: lastSeq,
        activeTurnId: draftSnapshot?.turnId ?? null,
        lastDeliveredChunkIndex: draftSnapshot?.chunkIndex ?? -1,
        replaying: true,
        pendingLiveEvents: [],
        pendingLiveEphemerals: [],
      };
      setSubscriber(subscriber);

      const ackResult = sessionSubscribeAckResultSchema.parse({
        status: "subscribed",
        mode: evaluation.mode,
        epochId: currentEpochId,
        sessionId,
        sessionSeq: lastSeq,
        ...(evaluation.mode === "incremental" ? { replayCount: replayEvents.length } : {}),
        hasActiveTurn: draftSnapshot !== undefined,
      });
      const ackRes: ResFrame = resFrameSchema.parse({
        type: "res",
        id: sub.id,
        ok: true,
        result: ackResult as unknown as JsonObject,
      });

      try {
        await mux.sendControlFrame(ackRes);
      } catch {
        removeIfSame(subscriber);
        return;
      }

      for (const frame of replayEvents) {
        if (
          mux.state !== "open" ||
          this.sessionSubscribers.get(sessionId)?.get(connection) !== subscriber
        ) {
          return;
        }
        try {
          await mux.sendEvent({ ...frame, subscriptionId });
        } catch {
          removeIfSame(subscriber);
          return;
        }
      }

      // If an active turn is in flight, immediately follow with turn_draft_snapshot before live ephemeral stream
      if (draftSnapshot !== undefined) {
        if (
          mux.state !== "open" ||
          this.sessionSubscribers.get(sessionId)?.get(connection) !== subscriber
        ) {
          return;
        }
        const snapshotFrame = ephemeralFrameSchema.parse({
          type: "ephemeral",
          channel: sessionChannel(sessionId),
          event: "turn_draft_snapshot",
          chunkIndex: draftSnapshot.chunkIndex,
          timestamp: draftSnapshot.updatedAt,
          payload: draftSnapshot as unknown as JsonObject,
        });
        try {
          await mux.sendReliableEphemeral({ ...snapshotFrame, subscriptionId });
        } catch {
          removeIfSame(subscriber);
          return;
        }
      }

      if (
        subscriptionId &&
        this.sessionSubscribers.get(sessionId)?.get(connection) === subscriber
      ) {
        try {
          await mux.sendReliableEphemeral({
            type: "ephemeral",
            channel: sessionChannel(sessionId),
            event: "session.caught_up",
            subscriptionId,
            payload: {
              sessionId,
              subscriptionId: sub.id,
              epochId: currentEpochId,
              throughSeq: lastSeq,
            },
          });
        } catch {
          removeIfSame(subscriber);
          return;
        }
      }
      await this.drainSessionSubscriberQueue(connection, subscriber);
      return;
    }

    // resync_required: send SessionSnapshot (which includes draftSnapshot if active) and subscribe at snapshot.sessionSeq
    const snapshot = this.sessions.getSessionSnapshot(sessionId);
    const payload = sessionResyncRequiredPayloadSchema.parse({
      reason: evaluation.reason,
      expectedEpochId: snapshot.epochId,
      ...(sub.epochId !== undefined ? { requestedEpochId: sub.epochId } : {}),
      sessionId,
      latestSessionSeq: snapshot.sessionSeq,
      snapshot,
    });

    const subscriber: SessionSubscriber = {
      subscriptionId,
      sessionId,
      connection,
      mux,
      lastDeliveredSeq: snapshot.sessionSeq,
      activeTurnId: snapshot.draftSnapshot?.turnId ?? null,
      lastDeliveredChunkIndex: snapshot.draftSnapshot?.chunkIndex ?? -1,
      replaying: true,
      pendingLiveEvents: [],
      pendingLiveEphemerals: [],
    };
    setSubscriber(subscriber);

    const resyncRes: ResFrame = resFrameSchema.parse({
      type: "res",
      id: sub.id,
      ok: false,
      error: createKotoError(
        "resync_required",
        evaluation.error.message,
        true,
        payload as unknown as JsonObject,
      ),
    });

    try {
      await mux.sendControlFrame(resyncRes);
    } catch {
      removeIfSame(subscriber);
      return;
    }
    await this.drainSessionSubscriberQueue(connection, subscriber);
  }

  private async drainSessionSubscriberQueue(
    connection: TransportConnection,
    subscriber: SessionSubscriber,
  ): Promise<void> {
    const isStillActive = () =>
      subscriber.mux.state === "open" &&
      this.sessionSubscribers.get(subscriber.sessionId)?.get(connection) === subscriber;

    const removeSelf = () => {
      const map = this.sessionSubscribers.get(subscriber.sessionId);
      if (map?.get(connection) === subscriber) {
        map.delete(connection);
        if (map.size === 0) {
          this.sessionSubscribers.delete(subscriber.sessionId);
        }
      }
    };

    while (subscriber.pendingLiveEvents.length > 0 || subscriber.pendingLiveEphemerals.length > 0) {
      while (subscriber.pendingLiveEvents.length > 0) {
        if (!isStillActive()) {
          return;
        }
        const next = subscriber.pendingLiveEvents.shift();
        if (next === undefined || next.seq <= subscriber.lastDeliveredSeq) {
          continue;
        }
        subscriber.lastDeliveredSeq = next.seq;
        try {
          await subscriber.mux.sendEvent({ ...next, subscriptionId: subscriber.subscriptionId });
        } catch {
          removeSelf();
          return;
        }
      }

      while (subscriber.pendingLiveEphemerals.length > 0) {
        if (!isStillActive()) {
          return;
        }
        const next = subscriber.pendingLiveEphemerals.shift();
        if (next === undefined) {
          continue;
        }
        if (this.shouldSkipEphemeral(subscriber, next)) {
          continue;
        }
        this.recordDeliveredEphemeral(subscriber, next);
        try {
          await subscriber.mux.sendEphemeral({
            ...next,
            subscriptionId: subscriber.subscriptionId,
          });
        } catch {
          removeSelf();
          return;
        }
      }
    }

    subscriber.replaying = false;
  }

  private shouldSkipEphemeral(subscriber: SessionSubscriber, frame: EphemeralFrame): boolean {
    const turnId = typeof frame.payload.turnId === "string" ? frame.payload.turnId : null;
    if (
      turnId !== null &&
      subscriber.activeTurnId === turnId &&
      frame.chunkIndex !== undefined &&
      frame.chunkIndex <= subscriber.lastDeliveredChunkIndex
    ) {
      return true;
    }
    return false;
  }

  private recordDeliveredEphemeral(subscriber: SessionSubscriber, frame: EphemeralFrame): void {
    const turnId = typeof frame.payload.turnId === "string" ? frame.payload.turnId : null;
    if (turnId !== null && frame.chunkIndex !== undefined) {
      if (subscriber.activeTurnId !== turnId) {
        subscriber.activeTurnId = turnId;
        subscriber.lastDeliveredChunkIndex = frame.chunkIndex;
      } else if (frame.chunkIndex > subscriber.lastDeliveredChunkIndex) {
        subscriber.lastDeliveredChunkIndex = frame.chunkIndex;
      }
    }
  }

  private removeConnectionFromSessionSubscribers(connection: TransportConnection): void {
    for (const [sessionId, map] of [...this.sessionSubscribers]) {
      map.delete(connection);
      if (map.size === 0) {
        this.sessionSubscribers.delete(sessionId);
      }
    }
  }

  private handleUnsubscribe(connection: TransportConnection, unsub: UnsubFrame): void {
    if (unsub.channel === undefined) {
      this.eventSubscribers.delete(connection);
      this.removeConnectionFromSessionSubscribers(connection);
      return;
    }
    let parsedChannel: ReturnType<typeof parseLogicalChannel>;
    try {
      parsedChannel = parseLogicalChannel(unsub.channel);
    } catch {
      return;
    }
    if (parsedChannel.kind === "events") {
      this.eventSubscribers.delete(connection);
      return;
    }
    if (parsedChannel.kind === "session") {
      const map = this.sessionSubscribers.get(parsedChannel.sessionId);
      if (map !== undefined) {
        map.delete(connection);
        if (map.size === 0) {
          this.sessionSubscribers.delete(parsedChannel.sessionId);
        }
      }
    }
  }

  private broadcastSessionEvent(sessionId: string, frame: EventFrame): void {
    this.hubSyncClient?.enqueueLiveEvent(frame);
    const map = this.sessionSubscribers.get(sessionId);
    if (map === undefined) {
      return;
    }
    for (const [conn, subscriber] of [...map]) {
      if (subscriber.mux.state !== "open") {
        map.delete(conn);
        continue;
      }
      if (subscriber.replaying) {
        if (frame.seq > subscriber.lastDeliveredSeq) {
          subscriber.pendingLiveEvents.push(frame);
        }
        continue;
      }
      if (frame.seq <= subscriber.lastDeliveredSeq) {
        continue;
      }
      subscriber.lastDeliveredSeq = frame.seq;
      void subscriber.mux
        .sendEvent({ ...frame, subscriptionId: subscriber.subscriptionId })
        .catch(() => {
          if (map.get(conn) === subscriber) {
            map.delete(conn);
          }
        });
    }
    if (map.size === 0) {
      this.sessionSubscribers.delete(sessionId);
    }
  }

  private broadcastSessionEphemeral(sessionId: string, frame: EphemeralFrame): void {
    const map = this.sessionSubscribers.get(sessionId);
    if (map === undefined) {
      return;
    }
    for (const [conn, subscriber] of [...map]) {
      if (subscriber.mux.state !== "open") {
        map.delete(conn);
        continue;
      }
      if (subscriber.replaying) {
        subscriber.pendingLiveEphemerals.push(frame);
        continue;
      }
      if (this.shouldSkipEphemeral(subscriber, frame)) {
        continue;
      }
      this.recordDeliveredEphemeral(subscriber, frame);
      try {
        subscriber.mux.sendEphemeral({ ...frame, subscriptionId: subscriber.subscriptionId });
      } catch {
        if (map.get(conn) === subscriber) {
          map.delete(conn);
        }
      }
    }
    if (map.size === 0) {
      this.sessionSubscribers.delete(sessionId);
    }
  }

  private broadcastEvent(frame: EventFrame): void {
    this.hubSyncClient?.enqueueLiveEvent(frame);
    for (const [conn, subscriber] of [...this.eventSubscribers]) {
      if (subscriber.mux.state !== "open") {
        this.eventSubscribers.delete(conn);
        continue;
      }
      if (subscriber.replaying) {
        if (frame.seq > subscriber.lastDeliveredSeq) {
          subscriber.pendingLiveEvents.push(frame);
        }
        continue;
      }
      if (frame.seq <= subscriber.lastDeliveredSeq) {
        continue;
      }
      subscriber.lastDeliveredSeq = frame.seq;
      void subscriber.mux.sendEvent(frame).catch(() => {
        if (this.eventSubscribers.get(conn) === subscriber) {
          this.eventSubscribers.delete(conn);
        }
      });
    }
  }

  private async handleCursorAuthRpc<TParams extends { readonly harnessId: HarnessId }, TResult>(
    rawParams: unknown,
    paramsSchema: {
      safeParse(
        input: unknown,
      ): { success: true; data: TParams } | { success: false; error: { message: string } };
    },
    resultSchema: { parse(input: unknown): TResult },
    actionLabel: "login" | "logout",
    execute: (adapter: CursorHarnessAdapter, params: TParams) => Promise<TResult> | TResult,
  ): Promise<JsonObject> {
    const parsed = paramsSchema.safeParse(rawParams ?? {});
    if (!parsed.success) {
      throw new KotoTransportError(createKotoError("invalid_request", parsed.error.message, false));
    }
    const adapter = this.harnessAdapters?.get(parsed.data.harnessId);
    if (!(adapter instanceof CursorHarnessAdapter)) {
      throw new KotoTransportError(
        createKotoError(
          "invalid_request",
          `Harness "${parsed.data.harnessId}" does not support browser OAuth ${actionLabel}`,
          false,
        ),
      );
    }
    try {
      const result = await execute(adapter, parsed.data);
      return resultSchema.parse(result) as unknown as JsonObject;
    } catch (err) {
      if (err instanceof CursorAuthError) {
        throw new KotoTransportError(createKotoError(err.code, err.message, false));
      }
      throw err;
    }
  }
}
