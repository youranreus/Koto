import {
  createServer as createHttpServer,
  type Server as HttpServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import {
  type ApnsDeviceRegisterParams,
  type ApnsDeviceUnregisterParams,
  type ApnsLiveActivityRegisterParams,
  type ApnsLiveActivityUnregisterParams,
  type ApprovalQuickDeclineResponse,
  type ApprovalSnapshotStatus,
  apnsActivitySnapshotResultSchema,
  apnsDeviceRegisterParamsSchema,
  apnsDeviceRegisterResultSchema,
  apnsDeviceUnregisterParamsSchema,
  apnsDeviceUnregisterResultSchema,
  apnsLiveActivityRegisterParamsSchema,
  apnsLiveActivityRegisterResultSchema,
  apnsLiveActivityUnregisterParamsSchema,
  apnsLiveActivityUnregisterResultSchema,
  approvalKindSchema,
  approvalQuickDeclineRequestSchema,
  approvalQuickDeclineResponseSchema,
  approvalSnapshotResponseSchema,
  attachmentErrorResponseSchema,
  codingSessionSchema,
  dispatchProposalGetParamsSchema,
  dispatchProposalListParamsSchema,
  dispatchProposalRespondParamsSchema,
  dispatchProposalSchema,
  type EnrollRole,
  type EphemeralFrame,
  type EventFrame,
  ephemeralFrameSchema,
  formatKotoUri,
  HUB_ENROLL_CODE_MAX_TTL_SECONDS,
  HUB_ENROLL_CODE_TTL_SECONDS,
  HUB_MACHINE_BACKFILL_MAX_BYTES,
  type HubDeviceSummary,
  type HubDirectorySnapshot,
  type HubEnrollIssueMachineResult,
  type HubEventType,
  type HubState,
  type HubStatus,
  hubEnrollIssueMachineParamsSchema,
  hubEnrollIssueMachineResultSchema,
  hubEnrollRequestSchema,
  hubEnrollResponseSchema,
  hubEventsSubscribeParamsSchema,
  hubMachineProxyParamsSchema,
  hubMachineSyncBatchParamsSchema,
  hubMachineSyncHelloParamsSchema,
  hubMachinesListParamsSchema,
  hubProjectsListParamsSchema,
  hubResyncRequiredPayloadSchema,
  hubSearchParamsSchema,
  hubSessionDiffSummaryParamsSchema,
  hubSessionHandoffParamsSchema,
  hubSessionHandoffPreviewParamsSchema,
  hubSessionsListParamsSchema,
  hubSessionTranscriptParamsSchema,
  hubStateSchema,
  hubStatusResultSchema,
  hubSubscribeAckResultSchema,
  type JsonObject,
  type JsonValue,
  jsonObjectSchema,
  kanbanBoardGetParamsSchema,
  kanbanTaskCommentAddParamsSchema,
  kanbanTaskCreateParamsSchema,
  kanbanTaskDeleteParamsSchema,
  kanbanTaskGetParamsSchema,
  kanbanTaskOpenMindSessionParamsSchema,
  kanbanTaskScheduleParamsSchema,
  kanbanTaskTransitionParamsSchema,
  kanbanTaskUpdateParamsSchema,
  type MachineState,
  type MachineStatus,
  type MindEphemeralEventType,
  machinePolicyUpdateParamsSchema,
  mindBindingDisconnectParamsSchema,
  mindBindingUpdateParamsSchema,
  mindPromptResolveUnknownParamsSchema,
  mindSendAccepted,
  mindSessionCreateParamsSchema,
  mindSessionDeleteParamsSchema,
  mindSessionGetParamsSchema,
  mindSessionInterruptParamsSchema,
  mindSessionListParamsSchema,
  mindSessionPinAddParamsSchema,
  mindSessionPinListParamsSchema,
  mindSessionPinRemoveParamsSchema,
  mindSessionPinSetParamsSchema,
  mindSessionReceiptParamsSchema,
  mindSessionRenameParamsSchema,
  mindSessionSendParamsSchema,
  mindSessionSendResultSchema,
  mindSettingsGetParamsSchema,
  mindSettingsUpdateParamsSchema,
  mindTurnCompletedPayloadSchema,
  PROTOCOL_VERSION,
  panicClearParamsSchema,
  panicStatusParamsSchema,
  panicTriggerParamsSchema,
  projectPolicyUpdateParamsSchema,
  type ReqFrame,
  type ResFrame,
  resFrameSchema,
  type SubFrame,
  sessionRuntimeRequestRespondResultSchema,
  type UnsubFrame,
} from "@koto/protocol";
import {
  createKotoError,
  formatHostForUrl,
  GLOBAL_EVENTS_MAX_CATCHUP_LAG,
  isKotoTransportError,
  KotoTransportError,
  parseLogicalChannel,
  type StreamMux,
  sessionChannel,
  type TransportConnection,
  utf8ByteLength,
  validateSubCursor,
  WssServerAdapter,
} from "@koto/transport";
import { buildApnsCollapseId } from "./apns/collapse-id.ts";
import { ApnsPushService, normalizeKnownProjectId } from "./apns/service.ts";
import { HubAttachmentManager } from "./attachment-manager.ts";
import { HubAppendOnlyAuditLogger } from "./audit-logger.ts";
import { type HubConfigInput, type ResolvedHubConfig, resolveHubConfig } from "./config.ts";
import {
  type HubInternalLoopbackInfo,
  HubInternalLoopbackServer,
} from "./context/internal-loopback-server.ts";
import { DispatchEngine } from "./dispatch/dispatch-engine.ts";
import { CrossMachineHandoffOrchestrator } from "./handoff.ts";
import { HermesSidecarService } from "./hermes/sidecar-service.ts";
import {
  isForbiddenRemoteRpcMethod,
  isProxiableMachineRpcMethod,
  isPtyRpcMethod,
  MachineProxyRouter,
} from "./machine-proxy.ts";
import { MindRelay } from "./mind-binding.ts";
import { EnrollRateLimiter, resolveRequestOrigin } from "./network-security.ts";
import { PtyRelay } from "./pty-relay.ts";
import { SessionRelay } from "./session-relay.ts";
import { HubStore, type IssuedEnrollCode } from "./store.ts";
import { acceptSyncPart, clearSyncParts, stageSyncContent } from "./sync-parts.ts";
import { syncEnabled } from "./sync-rollout.ts";
import { HubWriterLock, resolveHubWriterLockPath } from "./writer-lock.ts";

export const HUB_DAEMON_CAPABILITIES = [
  "sessionResumeV2",
  "readProgressV1",
  "stream-mux",
  "hub-events",
  "hub-enroll",
  "exclude-machine-ids",
  "machine-sync",
  "fts5-search",
  "cross-machine-proxy",
  "cross-machine-handoff",
  "attachments",
  "mind-sessions",
  "mind-settings",
  "mind-context-focus",
  "hub-mcp-readonly",
  "hub-mcp-dispatch",
  "dispatch-proposals",
  "kanban-board",
  "apns-push",
  "approvals-quick-api",
] as const;

const ENROLL_MAX_BODY_BYTES = 16 * 1024; // 16 KiB cap for enroll JSON payloads
const APPROVAL_API_MAX_BODY_BYTES = 16 * 1024; // 16 KiB cap for APNs & quick-decline payloads
const MAX_EPHEMERAL_ENROLL_CACHE_ENTRIES = 1_024;
const MAX_DRAIN_EVENT_FLUSH_TIMEOUT_MS = 1_000;

function parseRpcParams<T>(
  schema: {
    readonly safeParse: (input: unknown) =>
      | { readonly success: true; readonly data: T }
      | {
          readonly success: false;
          readonly error: { readonly issues: ReadonlyArray<{ readonly message: string }> };
        };
  },
  rawParams: unknown,
  method: string,
): T {
  const parsed = schema.safeParse(rawParams ?? {});
  if (!parsed.success) {
    throw new KotoTransportError(
      createKotoError(
        "invalid_request",
        parsed.error.issues[0]?.message ?? `Invalid ${method} parameters`,
        false,
      ),
    );
  }
  return parsed.data;
}

function assertDeviceRole(
  device: HubDeviceSummary,
  expectedRole: "client" | "machine",
  method: string,
): void {
  if (device.role !== expectedRole) {
    throw new KotoTransportError(
      createKotoError(
        "forbidden",
        expectedRole === "client"
          ? `Only paired clients may invoke ${method}`
          : `Only authenticated machines may invoke ${method}`,
        false,
        { role: device.role, method },
      ),
    );
  }
}

export interface HubDaemonOptions extends HubConfigInput {
  readonly retentionMaxCount?: number;
  readonly retentionMaxAgeMs?: number;
  readonly clientActionTtlMs?: number;
  readonly activityTerminalTtlMs?: number;
  readonly apnsIdleSweepIntervalMs?: number;
  readonly maxCatchupLag?: number;
  readonly proxyDefaultTimeoutMs?: number;
  readonly proxyWorktreeTimeoutMs?: number;
  readonly attachmentTtlMs?: number;
  readonly attachmentMaxTotalBytes?: number;
  readonly attachmentMaxFileBytes?: number;
  readonly attachmentMaxRequestBodyBytes?: number;
  readonly attachmentCleanupIntervalMs?: number;
  readonly internalLoopbackPort?: number;
  readonly dispatchProposalTtlMs?: number;
  readonly dispatchProposalSweepIntervalMs?: number;
  readonly resolveActiveMindTurnId?: (mindSessionId: string) => string | undefined;
  readonly allowedOrigins?: readonly string[];
  readonly now?: () => number;
  readonly customRpcHandler?: (
    req: ReqFrame,
    device: HubDeviceSummary,
    connection: TransportConnection,
  ) => Promise<JsonValue | undefined>;
}

export interface HubListenResult {
  readonly hubId: string;
  readonly epochId: string;
  readonly host: string;
  readonly port: number;
  readonly httpUrl: string;
  readonly wsUrl: string;
  readonly publicUrl: string;
  readonly startedAt: string;
}

export interface HubShutdownResult {
  readonly drained: boolean;
  readonly timedOutRequestCount: number;
  readonly closedConnectionCount: number;
}

interface HubEventSubscriber {
  readonly connection: TransportConnection;
  readonly mux: StreamMux;
  readonly excludedMachineIds: ReadonlySet<string>;
  lastDeliveredSeq: number;
  replaying: boolean;
  readonly pendingLiveEvents: Array<{ readonly frame: EventFrame; readonly machineId?: string }>;
}

interface CachedIssuedMachineEnroll {
  readonly result: HubEnrollIssueMachineResult;
  readonly expiresAtMs: number;
}

function toWsBaseUrl(httpBaseUrl: string): string {
  const parsed = new URL(httpBaseUrl);
  parsed.protocol = parsed.protocol === "https:" ? "wss:" : "ws:";
  parsed.pathname = "/ws";
  parsed.search = "";
  parsed.hash = "";
  return parsed.toString();
}

function httpStatusForKotoError(code: string): number {
  switch (code) {
    case "invalid_request":
      return 400;
    case "unauthorized":
      return 401;
    case "forbidden":
      return 403;
    case "not_found":
      return 404;
    case "conflict":
    case "already_resolved":
      return 409;
    case "rate_limited":
      return 429;
    case "machine_disconnected":
      return 503;
    case "timeout":
      return 504;
    default:
      return 500;
  }
}

async function readJsonBody(req: IncomingMessage, maxBytes: number): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;

  for await (const chunk of req) {
    const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : (chunk as Buffer);
    total += buf.byteLength;
    if (total > maxBytes) {
      throw new KotoTransportError(
        createKotoError("invalid_request", `Request body exceeds ${maxBytes} bytes`, false),
      );
    }
    chunks.push(buf);
  }

  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (raw.length === 0) {
    throw new KotoTransportError(
      createKotoError("invalid_request", "Request body must not be empty", false),
    );
  }
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new KotoTransportError(
      createKotoError("invalid_request", "Malformed JSON request body", false),
    );
  }
}

export class HubDaemon {
  readonly config: ResolvedHubConfig;

  private readonly options: HubDaemonOptions;
  private readonly now: () => number;
  private readonly maxCatchupLag: number;
  private readonly rateLimiter: EnrollRateLimiter;
  private readonly sessionRelay = new SessionRelay();
  private readonly ptyRelay = new PtyRelay();
  private readonly proxyRouter: MachineProxyRouter;
  private readonly authenticatedRequests = new WeakMap<IncomingMessage, HubDeviceSummary>();
  // Ephemeral in-memory cache for in-process hub.enroll.issue_machine retries (bounded by 10m code TTL, never written to disk)
  private readonly issuedMachineEnrollCache = new Map<string, CachedIssuedMachineEnroll>();
  private readonly inFlightClientActions = new Map<
    string,
    { readonly method: string; readonly promise: Promise<JsonObject> }
  >();

  private writerLock: HubWriterLock | null = null;
  private store: HubStore | null = null;
  private auditLogger: HubAppendOnlyAuditLogger | null = null;
  private apnsService: ApnsPushService | null = null;
  private handoffOrchestrator: CrossMachineHandoffOrchestrator | null = null;
  private dispatchEngine: DispatchEngine | null = null;
  private attachmentManager: HubAttachmentManager | null = null;
  private internalLoopbackServer: HubInternalLoopbackServer | null = null;
  private mindRelay: MindRelay | null = null;
  private hermesService: HermesSidecarService | null = null;
  private httpServer: HttpServer | null = null;
  private wssAdapter: WssServerAdapter | null = null;
  private listenResult: HubListenResult | null = null;
  private startedAt: string | null = null;
  private status: HubStatus = "offline";
  private manuallyDegraded = false;
  private shutdownPromise: Promise<HubShutdownResult> | null = null;

  private readonly activeConnections = new Map<
    TransportConnection,
    { readonly device: HubDeviceSummary; readonly mux: StreamMux }
  >();
  private readonly eventSubscribers = new Map<TransportConnection, HubEventSubscriber>();
  private readonly mindSessionSubscribers = new Map<string, Map<TransportConnection, StreamMux>>();
  private readonly inFlightRequests = new Set<Promise<unknown>>();
  private cachedMindDisplayName: string | undefined;
  private readonly cachedMindSessionTitles = new Map<string, string>();

  constructor(options?: HubDaemonOptions) {
    this.options = options ?? {};
    this.now = options?.now ?? (() => Date.now());
    this.config = resolveHubConfig(options);
    this.maxCatchupLag = options?.maxCatchupLag ?? GLOBAL_EVENTS_MAX_CATCHUP_LAG;
    this.rateLimiter = new EnrollRateLimiter(this.config.rateLimit);
    this.proxyRouter = new MachineProxyRouter({
      ...(options?.proxyDefaultTimeoutMs !== undefined
        ? { defaultTimeoutMs: options.proxyDefaultTimeoutMs }
        : {}),
      ...(options?.proxyWorktreeTimeoutMs !== undefined
        ? { worktreeTimeoutMs: options.proxyWorktreeTimeoutMs }
        : {}),
      onSecurityDenial: (ev) => {
        this.auditLogger?.append({
          eventType: ev.eventType,
          outcome: "denied",
          machineId: ev.machineId,
          method: ev.method,
          reason: ev.reason,
          ...(ev.details !== undefined ? { details: ev.details } : {}),
          nowMs: this.now(),
        });
      },
    });
  }

  getStore(): HubStore {
    if (this.store === null) {
      throw new KotoTransportError(
        createKotoError("internal_error", "HubDaemon is not started", false),
      );
    }
    return this.store;
  }

  getAttachmentManager(): HubAttachmentManager {
    if (this.attachmentManager === null) {
      throw new KotoTransportError(
        createKotoError("internal_error", "HubDaemon is not started", false),
      );
    }
    return this.attachmentManager;
  }

  getHermesService(): HermesSidecarService | null {
    return this.hermesService;
  }

  /**
   * Resolves the Hub-authoritative active Mind turn ID for `mindSessionId` from the managed
   * Hermes sidecar (or optional injected resolver in tests).
   */
  resolveActiveMindTurnId(mindSessionId: string): string | undefined {
    if (this.mindRelay?.getStatus().bindingId) return this.mindRelay.getActiveTurnId(mindSessionId);
    const hermesTurnId = this.hermesService?.getActiveTurnId(mindSessionId);
    if (hermesTurnId !== undefined && hermesTurnId.length > 0) {
      return hermesTurnId;
    }
    const fallbackTurnId = this.options.resolveActiveMindTurnId?.(mindSessionId);
    return fallbackTurnId !== undefined && fallbackTurnId.length > 0 ? fallbackTurnId : undefined;
  }

  getProxyRouter(): MachineProxyRouter {
    return this.proxyRouter;
  }

  getAuditLogger(): HubAppendOnlyAuditLogger {
    if (this.auditLogger === null) {
      throw new KotoTransportError(
        createKotoError("internal_error", "HubDaemon audit logger is not initialized", false),
      );
    }
    return this.auditLogger;
  }

  getDispatchEngine(): DispatchEngine {
    if (this.dispatchEngine === null) {
      throw new KotoTransportError(
        createKotoError("internal_error", "HubDaemon dispatch engine is not initialized", false),
      );
    }
    return this.dispatchEngine;
  }

  getApnsService(): ApnsPushService | null {
    return this.apnsService;
  }

  async sweepIdleLiveActivities(): Promise<void> {
    await this.apnsService?.sweepIdleLiveActivities();
  }

  /**
   * Returns in-process loopback-only internal endpoint coordinates (situation snapshot +
   * read-only MCP server). Strictly bound to `127.0.0.1` with a per-process random token;
   * NEVER exposed over public HTTP, `/healthz`, or external WS RPCs.
   */
  getInternalLoopbackInfo(): HubInternalLoopbackInfo | null {
    return this.internalLoopbackServer?.getInfo() ?? null;
  }

  private requireMindService() {
    if (this.mindRelay && (!this.hermesService || this.mindRelay.getStatus().bindingId))
      return this.mindRelay;
    return this.requireHermesService();
  }

  private requireHermesService(): HermesSidecarService {
    if (this.hermesService === null) {
      throw new KotoTransportError(
        createKotoError(
          "internal_error",
          "Managed Hermes Mind sidecar is not enabled on this Hub",
          false,
          { reason: "hermes_not_configured" },
        ),
      );
    }
    return this.hermesService;
  }

  getHubId(): string {
    return this.getStore().getHubId();
  }

  getEpochId(): string {
    return this.getStore().getEpochId();
  }

  getListenInfo(): HubListenResult | null {
    return this.listenResult;
  }

  setDegraded(degraded: boolean): void {
    this.manuallyDegraded = degraded;
    if (this.status === "ok" && degraded) {
      this.status = "degraded";
    } else if (this.status === "degraded" && !degraded) {
      this.status = "ok";
    }
  }

  getHubState(): HubState {
    const store = this.getStore();
    let connectedMachineCount = 0;
    let connectedClientCount = 0;
    for (const entry of this.activeConnections.values()) {
      if (entry.device.role === "machine") {
        connectedMachineCount += 1;
      } else {
        connectedClientCount += 1;
      }
    }

    const globalPanic = store.getGlobalPanicLock();
    return hubStateSchema.parse({
      hubId: store.getHubId(),
      status: this.computeEffectiveStatus(),
      epochId: store.getEpochId(),
      hubSeq: store.getLatestSeq(),
      protocolVersion: PROTOCOL_VERSION,
      connectedMachineCount,
      connectedClientCount,
      ...(globalPanic.active
        ? {
            panicActive: true,
            ...(globalPanic.reason !== undefined ? { panicReason: globalPanic.reason } : {}),
            ...(globalPanic.triggeredAt !== undefined
              ? { panicTriggeredAt: globalPanic.triggeredAt }
              : {}),
          }
        : {}),
      startedAt: this.startedAt ?? new Date(this.now()).toISOString(),
      version: this.config.version,
    });
  }

  issueLocalEnrollCode(input: {
    readonly role: EnrollRole;
    readonly label?: string;
    readonly ttlSeconds?: number;
    readonly nowMs?: number;
  }): IssuedEnrollCode & { readonly enrollUri: string; readonly hubUrl: string } {
    const store = this.getStore();
    const issued = store.issueEnrollCode({
      role: input.role,
      issuedBy: "cli",
      ...(input.label !== undefined ? { label: input.label } : {}),
      ...(input.ttlSeconds !== undefined ? { ttlSeconds: input.ttlSeconds } : {}),
      nowMs: input.nowMs ?? this.now(),
    });
    const hubUrl = this.resolvePublicUrl();
    const enrollUri = formatKotoUri({
      kind: "enroll",
      hub: hubUrl,
      code: issued.code,
      role: issued.role,
    });
    return {
      ...issued,
      hubUrl,
      enrollUri,
    };
  }

  publishEvent(
    event: HubEventType,
    payload: JsonObject,
    options?: {
      readonly machineId?: string;
      readonly clientActionId?: string;
      readonly nowMs?: number;
    },
  ): EventFrame {
    const store = this.getStore();
    const frame = store.appendEvent(event, payload, {
      ...options,
      nowMs: options?.nowMs ?? this.now(),
    });
    void this.broadcastEvent(frame, options?.machineId);
    this.handleMindEventApnsHook(event, payload, frame.timestamp);
    return frame;
  }

  async start(): Promise<HubListenResult> {
    if (this.listenResult !== null) {
      return this.listenResult;
    }

    try {
      this.writerLock = HubWriterLock.acquire(
        resolveHubWriterLockPath(this.config.dbPath),
        "koto-hub-daemon",
      );
      this.store = new HubStore({
        onDeviceRevoked: (id) => {
          // A device can have several live sockets (including a network handover).
          // Stop every relay now, before queued events reach a revoked viewer.
          for (const [connection, { device, mux }] of this.activeConnections) {
            if (device.deviceId !== id) continue;
            this.sessionRelay.unsubscribe(mux);
            this.eventSubscribers.delete(connection);
            mux.close({ code: 4001, reason: "device_revoked" });
          }
        },
        dbPath: this.config.dbPath,
        appVersion: this.config.version,
        ...(this.options.retentionMaxCount !== undefined
          ? { retentionMaxCount: this.options.retentionMaxCount }
          : {}),
        ...(this.options.retentionMaxAgeMs !== undefined
          ? { retentionMaxAgeMs: this.options.retentionMaxAgeMs }
          : {}),
        ...(this.options.clientActionTtlMs !== undefined
          ? { clientActionTtlMs: this.options.clientActionTtlMs }
          : {}),
        ...(this.options.activityTerminalTtlMs !== undefined
          ? { activityTerminalTtlMs: this.options.activityTerminalTtlMs }
          : {}),
      });
      this.store.markAllMachinesOfflineOnBoot(this.now());

      this.auditLogger = new HubAppendOnlyAuditLogger({
        auditDir: this.config.auditDir,
        side: "hub",
        now: this.now,
      });

      this.apnsService = new ApnsPushService({
        config: this.config.apns,
        store: this.store,
        now: this.now,
        ...(this.options.apnsIdleSweepIntervalMs !== undefined
          ? { idleSweepIntervalMs: this.options.apnsIdleSweepIntervalMs }
          : {}),
      });

      this.handoffOrchestrator = new CrossMachineHandoffOrchestrator({
        store: this.store,
        proxyRouter: this.proxyRouter,
        audit: this.auditLogger,
        now: this.now,
        onSessionCreated: (session) => {
          if (this.store === null || this.status === "offline") {
            return;
          }
          try {
            this.publishEvent(
              "session.created",
              { session: session as unknown as JsonObject },
              { machineId: session.machineId },
            );
          } catch {
            // Non-fatal during shutdown
          }
        },
      });

      this.dispatchEngine = new DispatchEngine({
        store: this.store,
        proxyRouter: this.proxyRouter,
        handoffOrchestrator: this.handoffOrchestrator,
        audit: this.auditLogger,
        now: this.now,
        ...(this.options.dispatchProposalTtlMs !== undefined
          ? { ttlMs: this.options.dispatchProposalTtlMs }
          : {}),
        ...(this.options.dispatchProposalSweepIntervalMs !== undefined
          ? { ttlSweepIntervalMs: this.options.dispatchProposalSweepIntervalMs }
          : {}),
        allowsMindAccess: (sessionId, machineId) =>
          this.mindRelay?.allows(sessionId, machineId) ?? false,
        resolveActiveMindTurnId: (mindSessionId) => this.resolveActiveMindTurnId(mindSessionId),
        onBroadcastEvent: (frame, machineId) => {
          void this.broadcastEvent(frame, machineId);
          this.handleDispatchEngineApnsHook(frame);
        },
        onHubPanicStateChanged: () => {
          if (this.store === null || this.status === "offline") {
            return;
          }
          try {
            this.publishEvent("hub.status_changed", {
              hub: this.getHubState() as unknown as JsonObject,
            });
          } catch {
            // Non-fatal during shutdown
          }
        },
      });
      this.dispatchEngine.start();

      this.attachmentManager = new HubAttachmentManager({
        store: this.store,
        storageDir: this.config.attachmentsDir,
        ...(this.options.attachmentTtlMs !== undefined
          ? { ttlMs: this.options.attachmentTtlMs }
          : {}),
        ...(this.options.attachmentMaxTotalBytes !== undefined
          ? { maxTotalBytes: this.options.attachmentMaxTotalBytes }
          : {}),
        ...(this.options.attachmentMaxFileBytes !== undefined
          ? { maxFileBytes: this.options.attachmentMaxFileBytes }
          : {}),
        ...(this.options.attachmentMaxRequestBodyBytes !== undefined
          ? { maxRequestBodyBytes: this.options.attachmentMaxRequestBodyBytes }
          : {}),
        ...(this.options.attachmentCleanupIntervalMs !== undefined
          ? { cleanupIntervalMs: this.options.attachmentCleanupIntervalMs }
          : {}),
        now: this.now,
      });
      this.attachmentManager.startCleanupLoop();

      this.internalLoopbackServer = new HubInternalLoopbackServer({
        store: this.store,
        proxyRouter: this.proxyRouter,
        dispatchEngine: this.dispatchEngine,
        audit: this.auditLogger,
        version: this.config.version,
        ...(this.options.internalLoopbackPort !== undefined
          ? { port: this.options.internalLoopbackPort }
          : {}),
        now: this.now,
        getTaskSummary: () =>
          this.hermesService?.getSituationTaskSummary() ?? {
            pendingReviewCount: 0,
            inProgressCount: 0,
            scheduledCount: 0,
            openCount: 0,
            available: false,
          },
      });
      const internalLoopback = await this.internalLoopbackServer.start();

      if (this.config.hermesEnabled) {
        this.hermesService = new HermesSidecarService({
          store: this.store,
          hermesBin: this.config.hermesBin,
          ...(this.config.hermesEnsureArgs !== undefined
            ? { ensureArgs: this.config.hermesEnsureArgs }
            : {}),
          hermesHome: this.config.hermesHome,
          hermesManagedDir: this.config.hermesManagedDir,
          ...(this.config.hermesManagedPluginsDir !== undefined
            ? { hermesManagedPluginsDir: this.config.hermesManagedPluginsDir }
            : {}),
          gatewaySocketPath: this.config.hermesGatewaySocketPath,
          internalLoopback: {
            contextUrl: internalLoopback.contextUrl,
            mcpUrl: internalLoopback.mcpUrl,
            authToken: internalLoopback.authToken,
          },
          ...(this.config.hermesEnsureTimeoutMs !== undefined
            ? { ensureTimeoutMs: this.config.hermesEnsureTimeoutMs }
            : {}),
          ...(this.config.hermesStopGraceMs !== undefined
            ? { stopGraceMs: this.config.hermesStopGraceMs }
            : {}),
          ...(this.config.hermesRestartInitialBackoffMs !== undefined
            ? { restartInitialBackoffMs: this.config.hermesRestartInitialBackoffMs }
            : {}),
          ...(this.config.hermesRestartMaxBackoffMs !== undefined
            ? { restartMaxBackoffMs: this.config.hermesRestartMaxBackoffMs }
            : {}),
          ...(this.config.hermesMaxRestartsInWindow !== undefined
            ? { maxRestartsInWindow: this.config.hermesMaxRestartsInWindow }
            : {}),
          ...(this.config.hermesEnv !== undefined ? { env: this.config.hermesEnv } : {}),
          now: this.now,
          onHubEvent: (event, payload) => {
            if (this.store === null || this.status === "offline") {
              return;
            }
            try {
              this.publishEvent(event, payload);
            } catch {
              // Non-fatal during shutdown
            }
          },
          onMindEphemeral: (sessionId, event, payload) => {
            this.broadcastMindEphemeral(sessionId, event, payload);
          },
        });
        await this.hermesService.start();
      }

      this.mindRelay = this.getStore().createMindRelay(this.now, (event, payload) =>
        this.publishEvent(event, payload),
      );
      this.mindRelay.configureTools({
        store: this.store,
        proxyRouter: this.proxyRouter,
        dispatchEngine: this.dispatchEngine,
        audit: this.auditLogger,
        version: this.config.version,
        now: this.now,
      });
      this.mindRelay.stream = (id, payload) =>
        this.broadcastMindEphemeral(id, "mind.message.delta", payload);
      this.wssAdapter = new WssServerAdapter({
        host: this.config.host,
        port: this.config.port,
        path: ["/ws", "/ws/client", "/ws/machine"],
        auth: {
          verifyToken: (token, req) => {
            if (this.store === null || this.status === "draining" || this.status === "offline") {
              return false;
            }
            const device = this.store.verifyDeviceCredential(token);
            if (device === null) {
              return false;
            }
            try {
              const pathname = new URL(req.url ?? "/", "http://koto.local").pathname;
              if (pathname === "/ws/client" && device.role !== "client") {
                return false;
              }
              if (pathname === "/ws/machine" && device.role !== "machine") {
                return false;
              }
            } catch {
              return false;
            }
            this.authenticatedRequests.set(req, device);
            return true;
          },
        },
        originPolicy: {
          allowMissingOrigin: true,
          ...(this.options.allowedOrigins !== undefined
            ? { allowedOrigins: this.options.allowedOrigins }
            : {}),
        },
        capabilitiesForRequest: (req) => {
          const device = this.authenticatedRequests.get(req);
          if (!device) return [];
          if (device.role === "client" && !syncEnabled("RESUME", device.deviceId)) {
            return HUB_DAEMON_CAPABILITIES.filter((cap) => cap !== "sessionResumeV2");
          }
          return HUB_DAEMON_CAPABILITIES;
        },
        handshake: {
          role: "hub",
          epochId: this.store.getEpochId(),
          allowedPeerRoles: ["client", "machine"],
          capabilities: HUB_DAEMON_CAPABILITIES,
        },
      });

      this.wssAdapter.onConnection((connection) => {
        this.handleWsConnection(connection);
      });

      this.httpServer = createHttpServer((req, res) => {
        const task = this.handleHttpRequest(req, res)
          .catch(() => {
            try {
              if (!res.headersSent && !res.writableEnded && !res.destroyed) {
                this.sendJson(res, 500, {
                  error: createKotoError("internal_error", "Internal server error", true),
                });
              } else if (!res.writableEnded && !res.destroyed) {
                res.end();
              }
            } catch {
              // Socket already closed/aborted; ignore secondary write error
            }
          })
          .finally(() => {
            this.inFlightRequests.delete(task);
          });
        this.inFlightRequests.add(task);
      });

      this.httpServer.on("upgrade", (req, socket, head) => {
        if (this.status === "draining" || this.status === "offline" || this.wssAdapter === null) {
          socket.write(
            "HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nCache-Control: no-store\r\nContent-Length: 0\r\n\r\n",
          );
          socket.destroy();
          return;
        }
        if (req.url === "/mind" && this.mindRelay) {
          this.mindRelay.handleUpgrade(req, socket, head);
          return;
        }
        void this.wssAdapter.handleUpgrade(req, socket, head);
      });

      const address = await new Promise<AddressInfo>((resolve, reject) => {
        const srv = this.httpServer;
        if (srv === null) {
          reject(new Error("HTTP server not initialized"));
          return;
        }
        const onError = (err: Error): void => {
          srv.off("listening", onListening);
          reject(err);
        };
        const onListening = (): void => {
          srv.off("error", onError);
          const addr = srv.address();
          if (addr === null || typeof addr === "string") {
            reject(new Error("Hub HTTP server bound without TCP address"));
            return;
          }
          resolve(addr);
        };
        srv.once("error", onError);
        srv.once("listening", onListening);
        srv.listen(this.config.port, this.config.host);
      });

      this.startedAt = new Date(this.now()).toISOString();
      this.status = this.manuallyDegraded ? "degraded" : "ok";
      const httpUrl = `http://${formatHostForUrl(this.config.host)}:${address.port}`;
      const wsUrl = `ws://${formatHostForUrl(this.config.host)}:${address.port}/ws`;
      const publicUrl = this.config.publicUrl ?? httpUrl;

      this.listenResult = {
        hubId: this.store.getHubId(),
        epochId: this.store.getEpochId(),
        host: this.config.host,
        port: address.port,
        httpUrl,
        wsUrl,
        publicUrl,
        startedAt: this.startedAt,
      };

      return this.listenResult;
    } catch (err) {
      await this.cleanupResources();
      throw err;
    }
  }

  shutdown(options?: {
    readonly reason?: string;
    readonly drainTimeoutMs?: number;
  }): Promise<HubShutdownResult> {
    if (this.shutdownPromise !== null) {
      return this.shutdownPromise;
    }

    const drainTimeoutMs = options?.drainTimeoutMs ?? this.config.drainTimeoutMs;

    this.shutdownPromise = (async (): Promise<HubShutdownResult> => {
      if (this.status === "ok" || this.status === "degraded") {
        this.status = "draining";
        if (this.store !== null) {
          try {
            const ev = this.store.appendEvent(
              "hub.status_changed",
              {
                hub: this.getHubState() as unknown as JsonObject,
              },
              { nowMs: this.now() },
            );
            const flushTimeoutMs = Math.min(
              MAX_DRAIN_EVENT_FLUSH_TIMEOUT_MS,
              Math.max(50, drainTimeoutMs),
            );
            await this.flushWithTimeout(this.broadcastEvent(ev), flushTimeoutMs);
          } catch {
            // Do not block graceful shutdown if status broadcast fails.
          }
        }
      }

      const deadline = Date.now() + drainTimeoutMs;
      const drainOutcome = await this.waitForInFlightRequests(deadline);
      const closedConnectionCount = this.activeConnections.size;

      await this.cleanupResources();
      this.status = "offline";

      return {
        drained: drainOutcome.drained,
        timedOutRequestCount: drainOutcome.remainingCount,
        closedConnectionCount,
      };
    })();

    return this.shutdownPromise;
  }

  private async waitForInFlightRequests(
    deadlineMs: number,
  ): Promise<{ readonly drained: boolean; readonly remainingCount: number }> {
    while (this.inFlightRequests.size > 0) {
      const remaining = deadlineMs - Date.now();
      if (remaining <= 0) {
        return { drained: false, remainingCount: this.inFlightRequests.size };
      }

      const batch = [...this.inFlightRequests];
      let timer: ReturnType<typeof setTimeout> | null = null;
      const timedOut = await Promise.race([
        Promise.allSettled(batch).then(() => false),
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(true), remaining);
          timer.unref();
        }),
      ]);
      if (timer !== null) {
        clearTimeout(timer);
      }
      if (timedOut && this.inFlightRequests.size > 0) {
        return { drained: false, remainingCount: this.inFlightRequests.size };
      }
    }
    return { drained: true, remainingCount: 0 };
  }

  private async flushWithTimeout(task: Promise<void>, timeoutMs: number): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      await Promise.race([
        task,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, timeoutMs);
          timer.unref();
        }),
      ]);
    } finally {
      if (timer !== null) {
        clearTimeout(timer);
      }
    }
  }

  private async cleanupResources(): Promise<void> {
    this.issuedMachineEnrollCache.clear();
    this.eventSubscribers.clear();
    this.sessionRelay.clear();
    this.mindRelay?.close();
    this.mindRelay = null;
    this.mindSessionSubscribers.clear();
    this.proxyRouter.clearAll();

    if (this.dispatchEngine !== null) {
      this.dispatchEngine.stop();
      this.dispatchEngine = null;
    }

    if (this.hermesService !== null) {
      const hermes = this.hermesService;
      this.hermesService = null;
      try {
        await hermes.stop();
      } catch {
        // ignore
      }
    }

    if (this.internalLoopbackServer !== null) {
      const internalSrv = this.internalLoopbackServer;
      this.internalLoopbackServer = null;
      try {
        await internalSrv.stop();
      } catch {
        // ignore
      }
    }

    for (const [conn, entry] of [...this.activeConnections]) {
      try {
        entry.mux.close();
      } catch {
        // ignore
      }
      try {
        conn.close({ code: 1001, reason: "server_shutdown" });
      } catch {
        // ignore
      }
    }
    this.activeConnections.clear();

    if (this.wssAdapter !== null) {
      const wss = this.wssAdapter;
      this.wssAdapter = null;
      try {
        await wss.close();
      } catch {
        // ignore
      }
    }

    if (this.httpServer !== null) {
      const srv = this.httpServer;
      this.httpServer = null;
      await new Promise<void>((resolve) => {
        if (!srv.listening) {
          resolve();
          return;
        }
        srv.close(() => resolve());
        srv.closeAllConnections?.();
      });
    }

    if (this.attachmentManager !== null) {
      this.attachmentManager.stopCleanupLoop();
      this.attachmentManager = null;
    }

    if (this.apnsService !== null) {
      const apns = this.apnsService;
      this.apnsService = null;
      try {
        await apns.close();
      } catch {
        // ignore
      }
    }

    this.handoffOrchestrator = null;
    if (this.store !== null) {
      const store = this.store;
      this.store = null;
      try {
        store.close();
      } catch {
        // ignore
      }
    }

    if (this.writerLock !== null) {
      const lock = this.writerLock;
      this.writerLock = null;
      try {
        lock.release();
      } catch {
        // ignore
      }
    }

    this.listenResult = null;
  }

  private computeEffectiveStatus(): HubStatus {
    if (this.status === "draining" || this.status === "offline") {
      return this.status;
    }
    if (this.manuallyDegraded || this.store === null || !this.store.isReadable()) {
      return "degraded";
    }
    if (this.hermesService !== null) {
      const sidecarStatus = this.hermesService.supervisor.getHealth().status;
      if (sidecarStatus === "degraded" || sidecarStatus === "stopped") {
        return "degraded";
      }
    }
    return "ok";
  }

  private resolvePublicUrl(req?: IncomingMessage, resolvedProto?: "http" | "https"): string {
    if (this.config.publicUrl !== undefined) {
      return this.config.publicUrl;
    }
    if (req !== undefined) {
      const hostHeader = req.headers.host;
      if (typeof hostHeader === "string" && hostHeader.trim().length > 0) {
        const proto = resolvedProto ?? "http";
        return `${proto}://${hostHeader.trim()}`;
      }
    }
    if (this.listenResult !== null) {
      return this.listenResult.httpUrl;
    }
    return `http://${formatHostForUrl(this.config.host)}:${this.config.port}`;
  }

  private resolveAndValidateEnrollUrls(
    req: IncomingMessage,
    resolvedProto: "http" | "https",
  ): { readonly hubUrl: string; readonly wsUrl: string } {
    const derivedFromHostHeader =
      this.config.publicUrl === undefined &&
      typeof req.headers.host === "string" &&
      req.headers.host.trim().length > 0;
    const hubUrl = this.resolvePublicUrl(req, resolvedProto);
    const parsed = new URL(hubUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error("Unsupported Hub URL protocol");
    }
    if (
      derivedFromHostHeader &&
      (parsed.pathname !== "/" ||
        parsed.search !== "" ||
        parsed.hash !== "" ||
        parsed.username !== "" ||
        parsed.password !== "")
    ) {
      throw new Error("Malformed Host header");
    }
    const wsUrl = toWsBaseUrl(hubUrl);
    return { hubUrl, wsUrl };
  }

  private async handleHttpRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let pathname: string;
    try {
      pathname = new URL(req.url ?? "/", "http://koto.local").pathname;
    } catch {
      res.writeHead(400, { "Cache-Control": "no-store" });
      res.end();
      return;
    }

    if (pathname === "/healthz") {
      this.handleHealthz(req, res);
      return;
    }

    if (pathname === "/api/v1/enroll") {
      await this.handleEnrollHttp(req, res);
      return;
    }

    if (pathname === "/api/v1/attachments" || pathname.startsWith("/api/v1/attachments/")) {
      await this.handleAttachmentsHttp(req, res);
      return;
    }

    if (pathname === "/api/v1/apns/devices" || pathname.startsWith("/api/v1/apns/devices/")) {
      await this.handleApnsDevicesHttp(req, res, pathname);
      return;
    }

    if (
      pathname === "/api/v1/apns/live-activity" ||
      pathname.startsWith("/api/v1/apns/live-activity/")
    ) {
      await this.handleApnsLiveActivityHttp(req, res, pathname);
      return;
    }

    if (pathname === "/api/v1/apns/activity") {
      await this.handleApnsActivitySnapshotHttp(req, res);
      return;
    }

    if (pathname === "/api/v1/approvals/quick-decline") {
      await this.handleApprovalsQuickDeclineHttp(req, res);
      return;
    }

    if (pathname.startsWith("/api/v1/approvals/")) {
      await this.handleApprovalSnapshotHttp(req, res, pathname);
      return;
    }

    res.writeHead(404, { "Cache-Control": "no-store" });
    res.end();
  }

  private async handleAttachmentsHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      if (
        this.store === null ||
        this.attachmentManager === null ||
        this.status === "draining" ||
        this.status === "offline"
      ) {
        this.sendJson(
          res,
          503,
          attachmentErrorResponseSchema.parse({
            error: createKotoError(
              "internal_error",
              "Hub is not accepting attachment requests",
              true,
              {
                reason: "hub_unavailable",
              },
            ),
          }),
        );
        return;
      }

      const authHeader = req.headers.authorization;
      const rawAuth = Array.isArray(authHeader) ? authHeader[0] : authHeader;
      const bearerMatch =
        typeof rawAuth === "string" ? /^Bearer\s+(.+)$/i.exec(rawAuth.trim()) : null;
      const token = bearerMatch?.[1]?.trim();

      if (token === undefined || token.length === 0) {
        this.sendJson(
          res,
          401,
          attachmentErrorResponseSchema.parse({
            error: createKotoError("unauthorized", "Missing Bearer device credential", false),
          }),
        );
        return;
      }

      const device = this.store.verifyDeviceCredential(token);
      if (device === null) {
        this.sendJson(
          res,
          401,
          attachmentErrorResponseSchema.parse({
            error: createKotoError("unauthorized", "Invalid or revoked device credential", false),
          }),
        );
        return;
      }

      await this.attachmentManager.handleHttpRequest(req, res, device);
    } catch {
      try {
        if (!res.headersSent && !res.writableEnded && !res.destroyed) {
          this.sendJson(
            res,
            500,
            attachmentErrorResponseSchema.parse({
              error: createKotoError("internal_error", "Internal server error", true),
            }),
          );
        } else if (!res.writableEnded && !res.destroyed) {
          res.end();
        }
      } catch {
        // Socket already closed/aborted; ignore secondary write error
      }
    }
  }

  private authenticateClientHttpRequest(
    req: IncomingMessage,
    res: ServerResponse,
  ): HubDeviceSummary | null {
    if (this.store === null || this.status === "draining" || this.status === "offline") {
      this.sendJson(res, 503, {
        error: createKotoError("internal_error", "Hub is not accepting requests", true, {
          reason: "hub_unavailable",
        }),
      });
      return null;
    }

    const authHeader = req.headers.authorization;
    const rawAuth = Array.isArray(authHeader) ? authHeader[0] : authHeader;
    const bearerMatch =
      typeof rawAuth === "string" ? /^Bearer\s+(.+)$/i.exec(rawAuth.trim()) : null;
    const token = bearerMatch?.[1]?.trim();

    if (token === undefined || token.length === 0) {
      this.sendJson(res, 401, {
        error: createKotoError("unauthorized", "Missing Bearer device credential", false),
      });
      return null;
    }

    const device = this.store.verifyDeviceCredential(token);
    if (device === null) {
      this.sendJson(res, 401, {
        error: createKotoError("unauthorized", "Invalid or revoked device credential", false),
      });
      return null;
    }

    if (device.role !== "client") {
      this.sendJson(res, 403, {
        error: createKotoError(
          "forbidden",
          "Only paired client credentials may access this endpoint",
          false,
          { role: device.role },
        ),
      });
      return null;
    }

    try {
      this.store.touchDeviceLastSeen(device.deviceId, this.now());
    } catch {
      // Non-fatal telemetry update
    }

    return device;
  }

  private registerApnsDevice(device: HubDeviceSummary, params: ApnsDeviceRegisterParams) {
    if (
      params.deviceToken === undefined &&
      params.pushToStartToken === undefined &&
      params.preferences === undefined
    ) {
      throw new KotoTransportError(
        createKotoError(
          "invalid_request",
          "At least one of deviceToken, pushToStartToken, or preferences must be provided",
          false,
        ),
      );
    }
    const store = this.getStore();
    const environment = params.environment ?? this.config.apns.environment;
    const bundleId = params.bundleId ?? this.config.apns.bundleId;
    const registration = store.registerApnsDeviceToken({
      deviceId: device.deviceId,
      ...(params.deviceToken !== undefined ? { deviceToken: params.deviceToken } : {}),
      environment,
      ...(bundleId !== undefined ? { bundleId } : {}),
      ...(params.appVersion !== undefined ? { appVersion: params.appVersion } : {}),
      ...(params.pushToStartToken !== undefined
        ? { pushToStartToken: params.pushToStartToken }
        : {}),
      ...(params.preferences !== undefined ? { preferences: params.preferences } : {}),
      nowMs: this.now(),
    });
    this.apnsService?.handleDeviceRegistrationUpdated(registration);
    return apnsDeviceRegisterResultSchema.parse({
      registered: true,
      apnsEnabled: this.apnsService?.isEnabled() ?? false,
      registration,
    });
  }

  private unregisterApnsDevice(device: HubDeviceSummary, params: ApnsDeviceUnregisterParams) {
    const store = this.getStore();
    const removedCount = store.unregisterApnsDeviceToken({
      deviceId: device.deviceId,
      ...(params.deviceToken !== undefined ? { deviceToken: params.deviceToken } : {}),
    });
    if (params.deviceToken === undefined) {
      this.apnsService?.handleLiveActivityUnregistered(device.deviceId);
    }
    return apnsDeviceUnregisterResultSchema.parse({
      unregistered: removedCount > 0,
      removedCount,
    });
  }

  private registerApnsLiveActivity(
    device: HubDeviceSummary,
    params: ApnsLiveActivityRegisterParams,
  ) {
    const store = this.getStore();
    const environment = params.environment ?? this.config.apns.environment;
    const bundleId = params.bundleId ?? this.config.apns.bundleId;
    const record = store.registerApnsLiveActivity({
      deviceId: device.deviceId,
      activityPushToken: params.activityPushToken,
      ...(params.activityId !== undefined ? { activityId: params.activityId } : {}),
      environment,
      ...(bundleId !== undefined ? { bundleId } : {}),
      nowMs: this.now(),
    });
    this.apnsService?.handleLiveActivityRegistered(device.deviceId);
    return apnsLiveActivityRegisterResultSchema.parse({
      registered: true,
      apnsEnabled: this.apnsService?.isEnabled() ?? false,
      deviceId: record.deviceId,
      activityPushToken: record.activityPushToken ?? params.activityPushToken.trim().toLowerCase(),
      ...(record.activityId !== undefined ? { activityId: record.activityId } : {}),
      environment: record.environment,
      ...(record.bundleId !== undefined ? { bundleId: record.bundleId } : {}),
      updatedAt: record.updatedAt,
    });
  }

  private unregisterApnsLiveActivity(
    device: HubDeviceSummary,
    params: ApnsLiveActivityUnregisterParams,
  ) {
    const store = this.getStore();
    const removedCount = store.unregisterApnsLiveActivity({
      deviceId: device.deviceId,
      ...(params.activityPushToken !== undefined
        ? { activityPushToken: params.activityPushToken }
        : {}),
      ...(params.activityId !== undefined ? { activityId: params.activityId } : {}),
    });
    if (removedCount > 0) {
      this.apnsService?.handleLiveActivityUnregistered(device.deviceId);
    }
    return apnsLiveActivityUnregisterResultSchema.parse({
      unregistered: removedCount > 0,
      removedCount,
    });
  }

  private getApnsActivitySnapshot() {
    const store = this.getStore();
    const nowMs = this.now();
    const aggregate = store.buildApnsActivityAggregateState(nowMs);
    return apnsActivitySnapshotResultSchema.parse({
      apnsEnabled: this.apnsService?.isEnabled() ?? false,
      aggregate,
      epochId: store.getEpochId(),
      hubSeq: store.getLatestSeq(),
      fetchedAt: new Date(nowMs).toISOString(),
    });
  }

  private async handleApnsLiveActivityHttp(
    req: IncomingMessage,
    res: ServerResponse,
    pathname: string,
  ): Promise<void> {
    const device = this.authenticateClientHttpRequest(req, res);
    if (device === null) {
      return;
    }

    const method = (req.method ?? "GET").toUpperCase();

    if (pathname === "/api/v1/apns/live-activity" && method === "POST") {
      try {
        const rawBody = await readJsonBody(req, APPROVAL_API_MAX_BODY_BYTES);
        const parsed = apnsLiveActivityRegisterParamsSchema.safeParse(rawBody);
        if (!parsed.success) {
          this.sendJson(res, 400, {
            error: createKotoError(
              "invalid_request",
              parsed.error.issues[0]?.message ?? "Invalid APNs Live Activity registration payload",
              false,
            ),
          });
          return;
        }
        const result = this.registerApnsLiveActivity(device, parsed.data);
        this.sendJson(res, 200, result);
      } catch (err) {
        if (isKotoTransportError(err)) {
          this.sendJson(res, httpStatusForKotoError(err.kotoError.code), { error: err.kotoError });
          return;
        }
        this.sendJson(res, 500, {
          error: createKotoError("internal_error", "Failed to register APNs Live Activity", true),
        });
      }
      return;
    }

    if (method === "DELETE") {
      try {
        let tokenFromPath: string | undefined;
        if (pathname.startsWith("/api/v1/apns/live-activity/")) {
          const encoded = pathname.slice("/api/v1/apns/live-activity/".length);
          if (encoded.includes("/") || encoded.length === 0) {
            this.sendJson(res, 400, {
              error: createKotoError(
                "invalid_request",
                "Invalid APNs Live Activity token path",
                false,
              ),
            });
            return;
          }
          try {
            tokenFromPath = decodeURIComponent(encoded).trim();
          } catch {
            this.sendJson(res, 400, {
              error: createKotoError(
                "invalid_request",
                "Malformed APNs Live Activity token encoding",
                false,
              ),
            });
            return;
          }
        }

        let tokenFromBody: string | undefined;
        let activityIdFromBody: string | undefined;
        if (tokenFromPath === undefined) {
          const contentLength = Number.parseInt(String(req.headers["content-length"] ?? "0"), 10);
          const hasTransferEncoding = req.headers["transfer-encoding"] !== undefined;
          if ((Number.isFinite(contentLength) && contentLength > 0) || hasTransferEncoding) {
            const rawBody = await readJsonBody(req, APPROVAL_API_MAX_BODY_BYTES);
            const parsed = apnsLiveActivityUnregisterParamsSchema.safeParse(rawBody);
            if (!parsed.success) {
              this.sendJson(res, 400, {
                error: createKotoError(
                  "invalid_request",
                  parsed.error.issues[0]?.message ??
                    "Invalid APNs Live Activity unregister payload",
                  false,
                ),
              });
              return;
            }
            tokenFromBody = parsed.data.activityPushToken;
            activityIdFromBody = parsed.data.activityId;
          }
        }

        const activityPushToken = tokenFromPath ?? tokenFromBody;
        const result = this.unregisterApnsLiveActivity(device, {
          ...(activityPushToken !== undefined && activityPushToken.length > 0
            ? { activityPushToken }
            : {}),
          ...(activityIdFromBody !== undefined && activityIdFromBody.length > 0
            ? { activityId: activityIdFromBody }
            : {}),
        });
        this.sendJson(res, 200, result);
      } catch (err) {
        if (isKotoTransportError(err)) {
          this.sendJson(res, httpStatusForKotoError(err.kotoError.code), { error: err.kotoError });
          return;
        }
        this.sendJson(res, 500, {
          error: createKotoError("internal_error", "Failed to unregister APNs Live Activity", true),
        });
      }
      return;
    }

    this.sendJson(res, 405, {
      error: createKotoError("invalid_request", "Method Not Allowed", false),
    });
  }

  private async handleApnsActivitySnapshotHttp(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const device = this.authenticateClientHttpRequest(req, res);
    if (device === null) {
      return;
    }

    if ((req.method ?? "GET").toUpperCase() !== "GET") {
      this.sendJson(res, 405, {
        error: createKotoError("invalid_request", "Method Not Allowed", false),
      });
      return;
    }

    try {
      this.sendJson(res, 200, this.getApnsActivitySnapshot());
    } catch (err) {
      if (isKotoTransportError(err)) {
        this.sendJson(res, httpStatusForKotoError(err.kotoError.code), { error: err.kotoError });
        return;
      }
      this.sendJson(res, 500, {
        error: createKotoError("internal_error", "Failed to build APNs activity snapshot", true),
      });
    }
  }

  private async handleApnsDevicesHttp(
    req: IncomingMessage,
    res: ServerResponse,
    pathname: string,
  ): Promise<void> {
    const device = this.authenticateClientHttpRequest(req, res);
    if (device === null) {
      return;
    }

    const method = (req.method ?? "GET").toUpperCase();

    if (pathname === "/api/v1/apns/devices" && method === "POST") {
      try {
        const rawBody = await readJsonBody(req, APPROVAL_API_MAX_BODY_BYTES);
        const parsed = apnsDeviceRegisterParamsSchema.safeParse(rawBody);
        if (!parsed.success) {
          this.sendJson(res, 400, {
            error: createKotoError(
              "invalid_request",
              parsed.error.issues[0]?.message ?? "Invalid APNs device registration payload",
              false,
            ),
          });
          return;
        }
        const result = this.registerApnsDevice(device, parsed.data);
        this.sendJson(res, 200, result);
      } catch (err) {
        if (isKotoTransportError(err)) {
          this.sendJson(res, httpStatusForKotoError(err.kotoError.code), { error: err.kotoError });
          return;
        }
        this.sendJson(res, 500, {
          error: createKotoError("internal_error", "Failed to register APNs device token", true),
        });
      }
      return;
    }

    if (method === "DELETE") {
      try {
        let tokenFromPath: string | undefined;
        if (pathname.startsWith("/api/v1/apns/devices/")) {
          const encoded = pathname.slice("/api/v1/apns/devices/".length);
          if (encoded.includes("/") || encoded.length === 0) {
            this.sendJson(res, 400, {
              error: createKotoError("invalid_request", "Invalid APNs device token path", false),
            });
            return;
          }
          try {
            tokenFromPath = decodeURIComponent(encoded).trim();
          } catch {
            this.sendJson(res, 400, {
              error: createKotoError(
                "invalid_request",
                "Malformed APNs device token encoding",
                false,
              ),
            });
            return;
          }
        }

        let tokenFromBody: string | undefined;
        if (tokenFromPath === undefined) {
          const contentLength = Number.parseInt(String(req.headers["content-length"] ?? "0"), 10);
          const hasTransferEncoding = req.headers["transfer-encoding"] !== undefined;
          if ((Number.isFinite(contentLength) && contentLength > 0) || hasTransferEncoding) {
            const rawBody = await readJsonBody(req, APPROVAL_API_MAX_BODY_BYTES);
            const parsed = apnsDeviceUnregisterParamsSchema.safeParse(rawBody);
            if (!parsed.success) {
              this.sendJson(res, 400, {
                error: createKotoError(
                  "invalid_request",
                  parsed.error.issues[0]?.message ?? "Invalid APNs unregister payload",
                  false,
                ),
              });
              return;
            }
            tokenFromBody = parsed.data.deviceToken;
          }
        }

        const deviceToken = tokenFromPath ?? tokenFromBody;
        const result = this.unregisterApnsDevice(device, {
          ...(deviceToken !== undefined && deviceToken.length > 0 ? { deviceToken } : {}),
        });
        this.sendJson(res, 200, result);
      } catch (err) {
        if (isKotoTransportError(err)) {
          this.sendJson(res, httpStatusForKotoError(err.kotoError.code), { error: err.kotoError });
          return;
        }
        this.sendJson(res, 500, {
          error: createKotoError("internal_error", "Failed to unregister APNs device token", true),
        });
      }
      return;
    }

    this.sendJson(res, 405, {
      error: createKotoError("invalid_request", "Method Not Allowed", false),
    });
  }

  private async handleApprovalsQuickDeclineHttp(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const device = this.authenticateClientHttpRequest(req, res);
    if (device === null) {
      return;
    }

    if ((req.method ?? "").toUpperCase() !== "POST") {
      this.sendJson(res, 405, {
        error: createKotoError("invalid_request", "Method Not Allowed", false),
      });
      return;
    }

    try {
      const rawBody = await readJsonBody(req, APPROVAL_API_MAX_BODY_BYTES);

      // Invariant 9 / ADR-0005 hard red line: lock-screen quick-decline MUST NEVER approve!
      if (
        typeof rawBody === "object" &&
        rawBody !== null &&
        "decision" in rawBody &&
        (rawBody as Record<string, unknown>).decision !== undefined &&
        (rawBody as Record<string, unknown>).decision !== "decline" &&
        (rawBody as Record<string, unknown>).decision !== "reject"
      ) {
        this.sendJson(res, 403, {
          error: createKotoError(
            "forbidden",
            "Lock-screen quick-decline endpoint strictly forbids approving approvals (ADR-0005 / Invariant 9)",
            false,
          ),
        });
        return;
      }

      const parsed = approvalQuickDeclineRequestSchema.safeParse(rawBody);
      if (!parsed.success) {
        this.sendJson(res, 400, {
          error: createKotoError(
            "invalid_request",
            parsed.error.issues[0]?.message ?? "Invalid quick-decline request payload",
            false,
          ),
        });
        return;
      }

      const input = parsed.data;
      const store = this.getStore();
      const collapseId = buildApnsCollapseId(input.kind, input.approvalId);

      // Client-action idempotency check (same device + same clientActionId returns consistent result)
      const cached = store.lookupClientAction(
        device.deviceId,
        input.clientActionId,
        "approvals.quick_decline",
        this.now(),
      );
      if (cached !== null) {
        this.sendJson(res, 200, approvalQuickDeclineResponseSchema.parse(cached));
        return;
      }

      const inFlightKey = `${device.deviceId}\0${input.clientActionId}`;
      const existing = this.inFlightClientActions.get(inFlightKey);
      if (existing !== undefined) {
        if (existing.method !== "approvals.quick_decline") {
          this.sendJson(res, 409, {
            error: createKotoError(
              "conflict",
              `clientActionId "${input.clientActionId}" was already used for method "${existing.method}"`,
              false,
            ),
          });
          return;
        }
        const awaited = await existing.promise;
        this.sendJson(res, 200, approvalQuickDeclineResponseSchema.parse(awaited));
        return;
      }

      const runPromise = (async (): Promise<JsonObject> => {
        const nowMs = this.now();
        const recordQuickDecline = (
          payload: Omit<ApprovalQuickDeclineResponse, "collapseId" | "epochId" | "hubSeq">,
          cursor?: { readonly epochId: string; readonly hubSeq: number },
        ): JsonObject => {
          const response = approvalQuickDeclineResponseSchema.parse({
            ...payload,
            collapseId,
            epochId: cursor?.epochId ?? store.getEpochId(),
            hubSeq: cursor?.hubSeq ?? store.getLatestSeq(),
          });
          store.recordClientAction(
            device.deviceId,
            input.clientActionId,
            "approvals.quick_decline",
            response as unknown as JsonObject,
            this.now(),
          );
          return response as unknown as JsonObject;
        };

        if (input.kind === "dispatch_proposal") {
          const engine = this.getDispatchEngine();
          try {
            const respondRes = await engine.respondProposal(
              {
                proposalId: input.approvalId,
                decision: "reject",
                reason: input.reason ?? "Quick-declined from lock screen",
              },
              device.deviceId,
              input.clientActionId,
            );
            return recordQuickDecline(
              {
                outcome: "declined",
                kind: "dispatch_proposal",
                approvalId: respondRes.proposal.proposalId,
                status: respondRes.proposal.status,
                ...(respondRes.proposal.resolvedAt !== undefined
                  ? { resolvedAt: respondRes.proposal.resolvedAt }
                  : {}),
                ...(respondRes.proposal.resolvedByClientActionId !== undefined
                  ? { resolvedByClientActionId: respondRes.proposal.resolvedByClientActionId }
                  : {}),
                dispatchProposal: respondRes.proposal,
              },
              { epochId: respondRes.epochId, hubSeq: respondRes.hubSeq },
            );
          } catch (err) {
            if (isKotoTransportError(err) && err.kotoError.code === "already_resolved") {
              const latest = store.getDispatchProposal(input.approvalId);
              const status: ApprovalSnapshotStatus = latest?.status ?? "rejected";
              this.apnsService?.withdrawApproval({
                kind: "dispatch_proposal",
                approvalId: input.approvalId,
                status,
                machineId: latest?.targetMachineId ?? input.machineId ?? "unknown",
                ...(latest !== undefined
                  ? {
                      machineName: latest.targetMachineName,
                      projectId: latest.targetProjectId,
                      projectName: latest.targetProjectName,
                      ...(latest.targetSessionId !== undefined
                        ? { sessionId: latest.targetSessionId }
                        : {}),
                    }
                  : {}),
                force: true,
              });
              return recordQuickDecline({
                outcome: "already_resolved",
                code: "already_resolved",
                kind: "dispatch_proposal",
                approvalId: input.approvalId,
                status,
                ...(latest?.resolvedAt !== undefined ? { resolvedAt: latest.resolvedAt } : {}),
                ...(latest?.resolvedByClientActionId !== undefined
                  ? { resolvedByClientActionId: latest.resolvedByClientActionId }
                  : {}),
                ...(latest !== undefined ? { dispatchProposal: latest } : {}),
              });
            }
            throw err;
          }
        }

        // kind === "runtime_request"
        const indexed = store.getIndexedRuntimeRequest(input.approvalId);
        const sessionId = indexed?.sessionId ?? input.sessionId;
        const machineId =
          indexed?.machineId ??
          input.machineId ??
          (sessionId !== undefined ? store.getSessionMachineId(sessionId) : undefined);

        if (machineId === undefined || sessionId === undefined) {
          throw new KotoTransportError(
            createKotoError("not_found", `Runtime Request "${input.approvalId}" not found`, false, {
              approvalId: input.approvalId,
              kind: "runtime_request",
            }),
          );
        }

        // Fast path if Hub already knows this Runtime Request is terminally resolved/cancelled
        if (
          indexed !== undefined &&
          (indexed.request.status === "resolved" || indexed.request.status === "cancelled")
        ) {
          this.withdrawRuntimeRequestApproval({
            requestId: indexed.requestId,
            status: indexed.request.status,
            machineId: indexed.machineId,
            projectId: indexed.projectId,
            sessionId: indexed.sessionId,
            turnId: indexed.turnId,
            force: true,
          });
          return recordQuickDecline({
            outcome: "already_resolved",
            code: "already_resolved",
            kind: "runtime_request",
            approvalId: indexed.requestId,
            status: indexed.request.status,
            ...(indexed.request.resolvedAt !== undefined
              ? { resolvedAt: indexed.request.resolvedAt }
              : {}),
            ...(indexed.request.resolvedByClientActionId !== undefined
              ? { resolvedByClientActionId: indexed.request.resolvedByClientActionId }
              : {}),
            runtimeRequest: indexed.request,
          });
        }

        try {
          const rawRes = await this.proxyRouter.forwardRpc({
            store,
            machineId,
            method: "session.runtime_request.respond",
            params: {
              sessionId,
              requestId: input.approvalId,
              decision: "decline",
              actor: "user",
            },
            clientActionId: input.clientActionId,
          });

          const parsedRes = sessionRuntimeRequestRespondResultSchema.parse(rawRes);
          const session = store.getSession(sessionId);
          const projectId = indexed?.projectId ?? session?.projectId ?? "unknown";
          store.upsertIndexedRuntimeRequest({
            machineId,
            projectId,
            request: parsedRes.request,
            nowMs,
          });
          this.withdrawRuntimeRequestApproval({
            requestId: parsedRes.request.requestId,
            status: parsedRes.request.status,
            machineId,
            projectId,
            sessionId,
            turnId: parsedRes.request.turnId,
          });

          return recordQuickDecline({
            outcome: "declined",
            kind: "runtime_request",
            approvalId: parsedRes.request.requestId,
            status: parsedRes.request.status,
            ...(parsedRes.request.resolvedAt !== undefined
              ? { resolvedAt: parsedRes.request.resolvedAt }
              : {}),
            ...(parsedRes.request.resolvedByClientActionId !== undefined
              ? { resolvedByClientActionId: parsedRes.request.resolvedByClientActionId }
              : {}),
            runtimeRequest: parsedRes.request,
          });
        } catch (err) {
          if (isKotoTransportError(err) && err.kotoError.code === "already_resolved") {
            const details = err.kotoError.details ?? {};
            const detailStatus: "resolved" | "cancelled" =
              details.status === "cancelled" ? "cancelled" : "resolved";
            const detailResolvedAt =
              typeof details.resolvedAt === "string" ? details.resolvedAt : undefined;
            const detailResolvedBy =
              typeof details.resolvedByClientActionId === "string"
                ? details.resolvedByClientActionId
                : undefined;

            let updatedRequest = indexed?.request;
            if (indexed !== undefined && indexed.request.status === "pending") {
              const reconciled = {
                ...indexed.request,
                status: detailStatus,
                ...(detailResolvedAt !== undefined ? { resolvedAt: detailResolvedAt } : {}),
                ...(detailResolvedBy !== undefined
                  ? { resolvedByClientActionId: detailResolvedBy }
                  : {}),
              };
              const saved = store.upsertIndexedRuntimeRequest({
                machineId: indexed.machineId,
                projectId: indexed.projectId,
                request: reconciled,
                nowMs,
              });
              updatedRequest = saved?.request ?? reconciled;
            }

            this.withdrawRuntimeRequestApproval({
              requestId: input.approvalId,
              status: updatedRequest?.status ?? detailStatus,
              machineId,
              projectId: indexed?.projectId,
              sessionId,
              turnId: updatedRequest?.turnId,
              force: true,
            });

            const resolvedAt = updatedRequest?.resolvedAt ?? detailResolvedAt;
            const resolvedByClientActionId =
              updatedRequest?.resolvedByClientActionId ?? detailResolvedBy;
            return recordQuickDecline({
              outcome: "already_resolved",
              code: "already_resolved",
              kind: "runtime_request",
              approvalId: input.approvalId,
              status: updatedRequest?.status ?? detailStatus,
              ...(resolvedAt !== undefined ? { resolvedAt } : {}),
              ...(resolvedByClientActionId !== undefined ? { resolvedByClientActionId } : {}),
              ...(updatedRequest !== undefined ? { runtimeRequest: updatedRequest } : {}),
            });
          }
          throw err;
        }
      })();

      this.inFlightClientActions.set(inFlightKey, {
        method: "approvals.quick_decline",
        promise: runPromise,
      });
      try {
        const result = await runPromise;
        this.sendJson(res, 200, result);
      } finally {
        this.inFlightClientActions.delete(inFlightKey);
      }
    } catch (err) {
      if (isKotoTransportError(err)) {
        this.sendJson(res, httpStatusForKotoError(err.kotoError.code), {
          error: err.kotoError,
        });
        return;
      }
      this.sendJson(res, 500, {
        error: createKotoError("internal_error", "Quick-decline request failed", true),
      });
    }
  }

  private async handleApprovalSnapshotHttp(
    req: IncomingMessage,
    res: ServerResponse,
    pathname: string,
  ): Promise<void> {
    const device = this.authenticateClientHttpRequest(req, res);
    if (device === null) {
      return;
    }

    if ((req.method ?? "").toUpperCase() !== "GET") {
      this.sendJson(res, 405, {
        error: createKotoError("invalid_request", "Method Not Allowed", false),
      });
      return;
    }

    const tail = pathname.slice("/api/v1/approvals/".length);
    const segments = tail.split("/");
    const [rawKind, rawApprovalId] = segments;
    if (
      segments.length !== 2 ||
      rawKind === undefined ||
      rawKind === "" ||
      rawApprovalId === undefined ||
      rawApprovalId === ""
    ) {
      this.sendJson(res, 404, {
        error: createKotoError("not_found", "Approval route not found", false),
      });
      return;
    }

    let approvalId: string;
    try {
      approvalId = decodeURIComponent(rawApprovalId).trim();
    } catch {
      this.sendJson(res, 400, {
        error: createKotoError("invalid_request", "Malformed approval ID encoding", false),
      });
      return;
    }

    const kindParsed = approvalKindSchema.safeParse(rawKind);
    if (!kindParsed.success || approvalId.length === 0) {
      this.sendJson(res, 400, {
        error: createKotoError(
          "invalid_request",
          `Invalid approval kind "${rawKind}"; expected "dispatch_proposal" or "runtime_request"`,
          false,
        ),
      });
      return;
    }

    const store = this.getStore();
    const nowMs = this.now();
    const fetchedAt = new Date(nowMs).toISOString();
    const kind = kindParsed.data;
    const collapseId = buildApnsCollapseId(kind, approvalId);

    if (kind === "dispatch_proposal") {
      this.dispatchEngine?.expireDueProposals();
      const proposal = store.getDispatchProposal(approvalId);
      if (proposal === undefined) {
        this.sendJson(res, 404, {
          error: createKotoError("not_found", `Dispatch Proposal "${approvalId}" not found`, false),
        });
        return;
      }

      const { machine, machineOnline, machineStatus } = this.resolveMachineAvailability(
        store,
        proposal.targetMachineId,
      );
      const expiresAtMs = Date.parse(proposal.expiresAt);
      const remainingTtlMs =
        proposal.status === "pending" && Number.isFinite(expiresAtMs)
          ? Math.max(0, expiresAtMs - nowMs)
          : 0;
      const targetSession =
        proposal.targetSessionId !== undefined
          ? store.getSession(proposal.targetSessionId)
          : undefined;

      const snapshot = approvalSnapshotResponseSchema.parse({
        kind: "dispatch_proposal",
        approvalId: proposal.proposalId,
        status: proposal.status,
        collapseId,
        remainingTtlMs,
        expiresAt: proposal.expiresAt,
        machineId: proposal.targetMachineId,
        machineName: machine?.name ?? proposal.targetMachineName,
        machineStatus,
        machineOnline,
        projectId: proposal.targetProjectId,
        projectName: proposal.targetProjectName,
        ...(proposal.targetSessionId !== undefined ? { sessionId: proposal.targetSessionId } : {}),
        ...(targetSession !== undefined ? { sessionTitle: targetSession.title } : {}),
        dispatchProposal: proposal,
        epochId: store.getEpochId(),
        hubSeq: store.getLatestSeq(),
        fetchedAt,
      });

      this.sendJson(res, 200, snapshot);
      return;
    }

    // kind === "runtime_request"
    const indexed = store.getIndexedRuntimeRequest(approvalId);
    if (indexed === undefined) {
      this.sendJson(res, 404, {
        error: createKotoError("not_found", `Runtime Request "${approvalId}" not found`, false),
      });
      return;
    }

    const { machine, machineOnline, machineStatus } = this.resolveMachineAvailability(
      store,
      indexed.machineId,
    );
    const knownProjectId = normalizeKnownProjectId(indexed.projectId);
    const project = knownProjectId !== undefined ? store.getProject(knownProjectId) : undefined;
    const session = store.getSession(indexed.sessionId);

    const snapshot = approvalSnapshotResponseSchema.parse({
      kind: "runtime_request",
      approvalId: indexed.requestId,
      status: indexed.request.status,
      collapseId,
      machineId: indexed.machineId,
      ...(machine?.name !== undefined ? { machineName: machine.name } : {}),
      machineStatus,
      machineOnline,
      ...(knownProjectId !== undefined ? { projectId: knownProjectId } : {}),
      ...(project?.name !== undefined ? { projectName: project.name } : {}),
      sessionId: indexed.sessionId,
      ...(session?.title !== undefined ? { sessionTitle: session.title } : {}),
      runtimeRequest: indexed.request,
      epochId: store.getEpochId(),
      hubSeq: store.getLatestSeq(),
      fetchedAt,
    });

    this.sendJson(res, 200, snapshot);
  }

  private resolveMachineAvailability(
    store: HubStore,
    machineId: string,
  ): {
    readonly machine: MachineState | undefined;
    readonly machineOnline: boolean;
    readonly machineStatus: MachineStatus;
  } {
    const machine = store.getMachine(machineId);
    const connected = this.proxyRouter.getConnectedMachine(machineId);
    const machineOnline =
      connected !== undefined && connected.mux.state === "open" && connected.status !== "offline";
    const machineStatus: MachineStatus = machineOnline
      ? connected.status
      : (machine?.status ?? "offline");
    return { machine, machineOnline, machineStatus };
  }

  private withdrawRuntimeRequestApproval(input: {
    readonly requestId: string;
    readonly status: ApprovalSnapshotStatus;
    readonly machineId: string;
    readonly projectId?: string | undefined;
    readonly sessionId: string;
    readonly turnId?: string | undefined;
    readonly force?: boolean;
  }): void {
    const knownProjectId = normalizeKnownProjectId(input.projectId);
    this.apnsService?.withdrawApproval({
      kind: "runtime_request",
      approvalId: input.requestId,
      status: input.status,
      machineId: input.machineId,
      ...(knownProjectId !== undefined ? { projectId: knownProjectId } : {}),
      sessionId: input.sessionId,
      ...(input.turnId !== undefined ? { turnId: input.turnId } : {}),
      ...(input.force === true ? { force: true } : {}),
    });
  }

  private handleMindEventApnsHook(
    event: HubEventType,
    payload: JsonObject,
    frameTimestamp: string,
  ): void {
    if (event === "mind.settings.updated") {
      const settingsObj = payload.settings;
      if (typeof settingsObj === "object" && settingsObj !== null && !Array.isArray(settingsObj)) {
        const rawDisplayName = (settingsObj as Record<string, unknown>).displayName;
        this.cachedMindDisplayName =
          typeof rawDisplayName === "string" && rawDisplayName.trim().length > 0
            ? rawDisplayName.trim()
            : undefined;
      }
      return;
    }

    if (event === "mind.session.created" || event === "mind.session.updated") {
      const sessionObj = payload.session;
      if (typeof sessionObj === "object" && sessionObj !== null && !Array.isArray(sessionObj)) {
        const rec = sessionObj as Record<string, unknown>;
        if (typeof rec.sessionId === "string" && typeof rec.title === "string") {
          this.cachedMindSessionTitles.set(rec.sessionId, rec.title);
        }
      }
      return;
    }

    if (event === "mind.session.deleted") {
      if (typeof payload.sessionId === "string") {
        this.cachedMindSessionTitles.delete(payload.sessionId);
      }
      return;
    }

    if (event !== "mind.turn.completed" || this.apnsService === null) {
      return;
    }

    const parsed = mindTurnCompletedPayloadSchema.safeParse(payload);
    if (!parsed.success) {
      return;
    }
    const data = parsed.data;
    if (data.status !== "complete" && data.status !== "error") {
      return;
    }

    if (data.status === "complete") {
      const hasVisibleText =
        data.text.trim().length > 0 || (data.message?.text?.trim().length ?? 0) > 0;
      if (!hasVisibleText) {
        return;
      }
    }

    let assistantDisplayName = this.cachedMindDisplayName;
    if (assistantDisplayName === undefined && this.hermesService !== null) {
      try {
        const fromHermes = this.hermesService.getMindSettings({}).settings.displayName;
        if (fromHermes !== undefined && fromHermes.trim().length > 0) {
          assistantDisplayName = fromHermes.trim();
        }
      } catch {
        // Non-fatal fallback to default "助理"
      }
    }

    const sessionTitle = this.cachedMindSessionTitles.get(data.sessionId);
    const updatedAt = data.message?.createdAt ?? frameTimestamp;

    this.apnsService.notifyMindSessionTurnEnded({
      eventKind: data.status === "error" ? "turn_failed" : "turn_completed",
      sessionId: data.sessionId,
      ...(data.turnId !== undefined ? { turnId: data.turnId } : {}),
      ...(sessionTitle !== undefined ? { sessionTitle } : {}),
      ...(assistantDisplayName !== undefined ? { assistantDisplayName } : {}),
      updatedAt,
    });
  }

  private handleDispatchEngineApnsHook(frame: EventFrame): void {
    if (this.apnsService === null) {
      return;
    }

    if (frame.event === "dispatch.proposal.created") {
      const parsed = dispatchProposalSchema.safeParse(frame.payload.proposal);
      if (parsed.success) {
        this.apnsService.notifyDispatchProposalCreated(parsed.data);
      }
      return;
    }

    if (
      frame.event === "dispatch.proposal.resolved" ||
      frame.event === "dispatch.proposal.expired"
    ) {
      const parsed = dispatchProposalSchema.safeParse(frame.payload.proposal);
      if (parsed.success) {
        this.apnsService.withdrawApproval({
          kind: "dispatch_proposal",
          approvalId: parsed.data.proposalId,
          status: parsed.data.status,
          machineId: parsed.data.targetMachineId,
          machineName: parsed.data.targetMachineName,
          projectId: parsed.data.targetProjectId,
          projectName: parsed.data.targetProjectName,
          ...(parsed.data.targetSessionId !== undefined
            ? { sessionId: parsed.data.targetSessionId }
            : {}),
        });
      }
      return;
    }

    if (frame.event === "panic.triggered" && this.store !== null) {
      const interruptedIds = Array.isArray(frame.payload.interruptedSessionIds)
        ? frame.payload.interruptedSessionIds.filter(
            (id): id is string => typeof id === "string" && id.length > 0,
          )
        : [];
      for (const sessionId of interruptedIds) {
        const pendingRequests = this.store.listPendingIndexedRuntimeRequestsBySession(sessionId);
        for (const rec of pendingRequests) {
          this.withdrawRuntimeRequestApproval({
            requestId: rec.requestId,
            status: "cancelled",
            machineId: rec.machineId,
            projectId: rec.projectId,
            sessionId: rec.sessionId,
            turnId: rec.turnId,
          });
        }
      }
      this.apnsService.reconcileLiveActivities();
    }
  }

  private recordRuntimeRequestResolutionFromProxy(
    machineId: string,
    proxiedResult: JsonValue | undefined,
  ): void {
    if (this.store === null) {
      return;
    }
    const parsed = sessionRuntimeRequestRespondResultSchema.safeParse(proxiedResult);
    if (!parsed.success) {
      return;
    }
    const reqObj = parsed.data.request;
    const existing = this.store.getIndexedRuntimeRequest(reqObj.requestId);
    const session = this.store.getSession(reqObj.sessionId);
    const projectId = existing?.projectId ?? session?.projectId ?? "unknown";
    try {
      this.store.upsertIndexedRuntimeRequest({
        machineId,
        projectId,
        request: reqObj,
        nowMs: this.now(),
      });
    } catch {
      // Non-fatal index sync
    }
    this.withdrawRuntimeRequestApproval({
      requestId: reqObj.requestId,
      status: reqObj.status,
      machineId,
      projectId,
      sessionId: reqObj.sessionId,
      turnId: reqObj.turnId,
    });
  }

  private handleHealthz(req: IncomingMessage, res: ServerResponse): void {
    const method = (req.method ?? "GET").toUpperCase();
    if (method !== "GET" && method !== "HEAD") {
      res.writeHead(405, { "Cache-Control": "no-store" });
      res.end();
      return;
    }

    const healthy = this.computeEffectiveStatus() === "ok";
    const statusCode = healthy ? 200 : 503;
    const body = healthy ? "ok" : "degraded";

    // Strictly zero-fingerprint: exact plain-text body ("ok" | "degraded"), no Server / version / topology headers.
    res.writeHead(statusCode, {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Length": Buffer.byteLength(body, "utf8"),
    });
    res.end(method === "HEAD" ? undefined : body);
  }

  private sendJson(
    res: ServerResponse,
    statusCode: number,
    payload: unknown,
    extraHeaders?: Record<string, string>,
  ): void {
    if (res.headersSent || res.writableEnded || res.destroyed) {
      return;
    }
    const body = JSON.stringify(payload);
    res.writeHead(statusCode, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Length": Buffer.byteLength(body, "utf8"),
      ...(extraHeaders ?? {}),
    });
    res.end(body);
  }

  private async handleEnrollHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if ((req.method ?? "").toUpperCase() !== "POST") {
      this.sendJson(res, 405, {
        error: createKotoError("invalid_request", "Method Not Allowed", false),
      });
      return;
    }

    if (this.store === null || this.status === "draining" || this.status === "offline") {
      this.sendJson(res, 503, {
        error: createKotoError("internal_error", "Hub is not accepting enrollments", true, {
          reason: "hub_draining",
        }),
      });
      return;
    }

    const nowMs = this.now();
    const origin = resolveRequestOrigin(req, this.config.trustedProxies);
    const rateDecision = this.rateLimiter.consumeRequest(origin.clientIp, nowMs);
    if (!rateDecision.allowed) {
      const retryAfter = String(rateDecision.retryAfterSeconds ?? 60);
      this.sendJson(
        res,
        429,
        {
          error: createKotoError(
            "rate_limited",
            rateDecision.reason === "circuit_open"
              ? "Too many failed enrollment attempts; temporarily blocked"
              : "Enrollment rate limit exceeded",
            true,
            {
              reason: rateDecision.reason ?? "rate_limited",
              retryAfterSeconds: rateDecision.retryAfterSeconds ?? 60,
            },
          ),
        },
        { "Retry-After": retryAfter },
      );
      return;
    }

    try {
      const rawBody = await readJsonBody(req, ENROLL_MAX_BODY_BYTES);
      const parsed = hubEnrollRequestSchema.safeParse(rawBody);
      if (!parsed.success) {
        this.rateLimiter.recordFailure(origin.clientIp, nowMs);
        this.sendJson(res, 400, {
          error: createKotoError(
            "invalid_request",
            parsed.error.issues[0]?.message ?? "Invalid enrollment request",
            false,
          ),
        });
        return;
      }

      // Resolve and validate Hub/WS URLs BEFORE consuming the one-time enroll code
      // so a malformed Host header never burns the code or leaves an orphaned device row.
      let hubUrl: string;
      let wsUrl: string;
      try {
        const resolvedUrls = this.resolveAndValidateEnrollUrls(req, origin.proto);
        hubUrl = resolvedUrls.hubUrl;
        wsUrl = resolvedUrls.wsUrl;
      } catch {
        this.rateLimiter.recordFailure(origin.clientIp, nowMs);
        this.sendJson(res, 400, {
          error: createKotoError("invalid_request", "Invalid Host header or Hub URL", false),
        });
        return;
      }

      const outcome = this.store.consumeEnrollCode({
        code: parsed.data.code,
        role: parsed.data.role,
        deviceName: parsed.data.deviceName,
        ...(parsed.data.deviceId !== undefined ? { deviceId: parsed.data.deviceId } : {}),
        ...(parsed.data.platform !== undefined ? { platform: parsed.data.platform } : {}),
        ...(parsed.data.arch !== undefined ? { arch: parsed.data.arch } : {}),
        nowMs,
      });

      this.rateLimiter.recordSuccess(origin.clientIp);
      void this.broadcastEvent(
        outcome.event,
        outcome.device.role === "machine" ? outcome.device.deviceId : undefined,
      );

      const response = hubEnrollResponseSchema.parse({
        deviceId: outcome.device.deviceId,
        role: outcome.device.role,
        credential: outcome.credential,
        hubId: this.store.getHubId(),
        epochId: this.store.getEpochId(),
        hubUrl,
        wsUrl,
        enrolledAt: outcome.device.createdAt,
      });

      this.sendJson(res, 200, response);
    } catch (err) {
      this.rateLimiter.recordFailure(origin.clientIp, nowMs);
      if (isKotoTransportError(err) && err.kotoError.code !== "internal_error") {
        this.sendJson(res, httpStatusForKotoError(err.kotoError.code), {
          error: err.kotoError,
        });
        return;
      }
      // Strictly zero-fingerprint on unauthenticated /api/v1/enroll: never leak raw err.message in 500s.
      this.sendJson(res, 500, {
        error: createKotoError("internal_error", "Enrollment failed", false),
      });
    }
  }

  private handleWsConnection(connection: TransportConnection): void {
    const req = connection.request;
    const device = req !== undefined ? this.authenticatedRequests.get(req) : undefined;
    // Enrollment can be revoked between HTTP upgrade and handshake completion.
    if (device === undefined || !this.store?.isActiveDevice(device.deviceId)) {
      connection.close({
        code: 4001,
        reason: "unauthorized",
        error: createKotoError("unauthorized", "Missing authenticated device context", false),
      });
      return;
    }

    const handshake = connection.handshake;
    if (handshake === undefined || handshake.peerRole !== device.role) {
      connection.close({
        code: 4003,
        reason: "forbidden",
        error: createKotoError(
          "forbidden",
          `Credential role "${device.role}" cannot authenticate as "${handshake?.peerRole ?? "unknown"}"`,
          false,
        ),
      });
      return;
    }

    if (handshake.peerDeviceId !== undefined && handshake.peerDeviceId !== device.deviceId) {
      connection.close({
        code: 4003,
        reason: "forbidden",
        error: createKotoError(
          "forbidden",
          `Handshake deviceId "${handshake.peerDeviceId}" does not match credential deviceId`,
          false,
        ),
      });
      return;
    }

    if (this.store !== null) {
      try {
        this.store.touchDeviceLastSeen(device.deviceId, this.now());
      } catch {
        // Non-fatal telemetry update
      }
    }

    const mux = connection.createStreamMux();
    this.activeConnections.set(connection, { device, mux });

    if (device.role === "machine") {
      const storedMachine = this.store?.getMachine(device.deviceId);
      const previous = this.proxyRouter.registerMachine({
        machineId: device.deviceId,
        connection,
        mux,
        connectedAt: new Date(this.now()).toISOString(),
        status: "online",
        allowRemoteTerminal: storedMachine?.allowRemoteTerminal ?? false,
      });
      this.sessionRelay.reconnect(
        device.deviceId,
        mux,
        handshake.negotiatedCapabilities.includes("sessionResumeV2"),
      );
      if (previous !== undefined && previous.connection !== connection) {
        try {
          previous.mux.close();
        } catch {
          // ignore
        }
        try {
          previous.connection.close({ code: 4009, reason: "machine_replaced" });
        } catch {
          // ignore
        }
      }
    }

    // Authorized streams were opened by PtyRelay. Reject unsolicited streams.
    mux.onPtyStream((stream) => {
      this.auditLogger?.append({
        eventType: "remote_pty.denied",
        outcome: "denied",
        deviceId: device.deviceId,
        method: "pty.stream",
        reason: "remote_terminal_disabled",
        details: { allowRemoteTerminal: false, role: device.role, ptyId: stream.ptyId },
        nowMs: this.now(),
      });
      stream.close(
        createKotoError(
          "forbidden",
          "Remote interactive PTY streams over Hub are blocked when allowRemoteTerminal=false",
          false,
          { allowRemoteTerminal: false, role: device.role },
        ),
      );
    });

    mux.onRequest((rpcReq) => {
      const promise = this.handleRpcRequest(rpcReq, device, connection);
      const tracked = promise.then(
        () => undefined,
        () => undefined,
      );
      this.inFlightRequests.add(tracked);
      void tracked.finally(() => {
        this.inFlightRequests.delete(tracked);
      });
      return promise;
    });

    mux.onSubscribe((sub) => {
      const task = this.handleSubscribe(connection, mux, sub).finally(() => {
        this.inFlightRequests.delete(task);
      });
      this.inFlightRequests.add(task);
    });

    mux.onUnsubscribe((unsub) => {
      this.handleUnsubscribe(connection, unsub);
    });

    connection.onClose(() => {
      this.eventSubscribers.delete(connection);
      this.removeMindSessionSubscriberAll(connection);
      clearSyncParts(connection);
      this.sessionRelay.unsubscribe(mux);
      this.activeConnections.delete(connection);

      if (device.role === "machine") {
        const wasCurrent = this.proxyRouter.unregisterMachineIfCurrent(device.deviceId, connection);
        if (wasCurrent && this.store !== null && this.status !== "offline") {
          try {
            const transition = this.store.setMachineStatus(device.deviceId, "offline", this.now());
            if (transition !== null) {
              for (const ev of transition.events) {
                void this.broadcastEvent(
                  ev,
                  ev.event === "read.updated" ? undefined : device.deviceId,
                );
              }
            }
          } catch {
            // Non-fatal on shutdown
          }
        }
      }
    });
  }

  private lookupEphemeralEnrollCache(
    deviceId: string,
    clientActionId: string,
    nowMs: number,
  ): HubEnrollIssueMachineResult | null {
    for (const [key, entry] of this.issuedMachineEnrollCache) {
      if (nowMs > entry.expiresAtMs) {
        this.issuedMachineEnrollCache.delete(key);
      }
    }
    const key = `${deviceId}\0${clientActionId}`;
    const cached = this.issuedMachineEnrollCache.get(key);
    if (cached === undefined) {
      return null;
    }
    return cached.result;
  }

  private storeEphemeralEnrollCache(
    deviceId: string,
    clientActionId: string,
    result: HubEnrollIssueMachineResult,
    expiresAtMs: number,
    nowMs: number,
  ): void {
    for (const [key, entry] of this.issuedMachineEnrollCache) {
      if (nowMs > entry.expiresAtMs) {
        this.issuedMachineEnrollCache.delete(key);
      }
    }
    if (this.issuedMachineEnrollCache.size >= MAX_EPHEMERAL_ENROLL_CACHE_ENTRIES) {
      const oldestKey = this.issuedMachineEnrollCache.keys().next().value;
      if (oldestKey !== undefined) {
        this.issuedMachineEnrollCache.delete(oldestKey);
      }
    }
    this.issuedMachineEnrollCache.set(`${deviceId}\0${clientActionId}`, {
      result,
      expiresAtMs,
    });
  }

  private forwardPty(
    connection: TransportConnection,
    store: HubStore,
    machineId: string,
    method: string,
    params: JsonObject = {},
  ) {
    return this.ptyRelay.forward(
      this.activeConnections.get(connection),
      this.proxyRouter.getConnectedMachine(machineId),
      method,
      params,
      (payload) => this.proxyRouter.forwardRpc({ store, machineId, method, params: payload }),
    );
  }

  private async handleRpcRequest(
    req: ReqFrame,
    device: HubDeviceSummary,
    connection: TransportConnection,
  ): Promise<JsonValue | undefined> {
    if (this.store === null) {
      throw new KotoTransportError(
        createKotoError("internal_error", "Hub daemon is not initialized", true),
      );
    }

    if (this.status === "draining" || this.status === "offline") {
      throw new KotoTransportError(
        createKotoError("internal_error", "Hub is draining and not accepting new requests", true, {
          reason: "hub_draining",
          status: this.status,
        }),
      );
    }

    switch (req.method) {
      case "hub.status": {
        return hubStatusResultSchema.parse({
          hub: this.getHubState(),
        }) as unknown as JsonObject;
      }

      case "hub.snapshot":
      case "hub.directory.snapshot": {
        const params = parseRpcParams(hubEventsSubscribeParamsSchema, req.params, req.method);
        const snapshot = this.getDirectorySnapshot(params.excludeMachineIds);
        return snapshot as unknown as JsonObject;
      }

      case "hub.enroll.issue":
      case "hub.enroll.issue_machine": {
        // Only paired Clients may issue machine enroll codes over authenticated RPC.
        if (device.role !== "client") {
          throw new KotoTransportError(
            createKotoError(
              "forbidden",
              "Only paired clients may issue machine enroll codes over RPC",
              false,
              { role: device.role },
            ),
          );
        }

        const parsed = hubEnrollIssueMachineParamsSchema.safeParse(req.params ?? {});
        if (!parsed.success) {
          throw new KotoTransportError(
            createKotoError(
              "invalid_request",
              parsed.error.issues[0]?.message ?? "Invalid enroll issue parameters",
              false,
            ),
          );
        }

        // HARD REJECT issuing client enroll codes over network or from Client (Invariant 10 / ADR-0009).
        if (parsed.data.role !== undefined && parsed.data.role !== "machine") {
          throw new KotoTransportError(
            createKotoError(
              "forbidden",
              "Issuing client enroll codes over the network or from Client is forbidden; use VPS CLI `koto-hub enroll issue --role client`",
              false,
              { requestedRole: parsed.data.role },
            ),
          );
        }

        const nowMs = this.now();
        if (req.clientActionId !== undefined) {
          const cachedMeta = this.store.lookupClientAction(
            device.deviceId,
            req.clientActionId,
            req.method,
            nowMs,
          );
          if (cachedMeta !== null) {
            const ephemeral = this.lookupEphemeralEnrollCache(
              device.deviceId,
              req.clientActionId,
              nowMs,
            );
            if (ephemeral !== null) {
              return ephemeral as unknown as JsonObject;
            }
            const metaRecord =
              typeof cachedMeta === "object" && cachedMeta !== null
                ? (cachedMeta as Record<string, unknown>)
                : {};
            throw new KotoTransportError(
              createKotoError(
                "conflict",
                "Enrollment code for this clientActionId is no longer retrievable (expired or hub restarted); retry with a new clientActionId",
                false,
                {
                  reason: "enroll_code_expired",
                  clientActionId: req.clientActionId,
                  ...(typeof metaRecord.codeId === "string" ? { codeId: metaRecord.codeId } : {}),
                  ...(typeof metaRecord.expiresAt === "string"
                    ? { expiresAt: metaRecord.expiresAt }
                    : {}),
                },
              ),
            );
          }
        }

        const ttlSeconds = parsed.data.ttlSeconds ?? HUB_ENROLL_CODE_TTL_SECONDS;
        if (ttlSeconds > HUB_ENROLL_CODE_MAX_TTL_SECONDS) {
          throw new KotoTransportError(
            createKotoError(
              "invalid_request",
              `ttlSeconds cannot exceed ${HUB_ENROLL_CODE_MAX_TTL_SECONDS}`,
              false,
              { ttlSeconds, maxTtlSeconds: HUB_ENROLL_CODE_MAX_TTL_SECONDS },
            ),
          );
        }

        const issued = this.store.issueEnrollCode({
          role: "machine",
          issuedBy: `client:${device.deviceId}`,
          ...(parsed.data.label !== undefined ? { label: parsed.data.label } : {}),
          ttlSeconds,
          nowMs,
        });

        const hubUrl = this.resolvePublicUrl();
        const enrollUri = formatKotoUri({
          kind: "enroll",
          hub: hubUrl,
          code: issued.code,
          role: "machine",
        });

        const result = hubEnrollIssueMachineResultSchema.parse({
          code: issued.code,
          role: "machine",
          enrollUri,
          hubUrl,
          expiresAt: issued.expiresAt,
          ttlSeconds: issued.ttlSeconds,
          ...(issued.label !== undefined ? { label: issued.label } : {}),
        });

        if (req.clientActionId !== undefined) {
          // NEVER persist plaintext code or enrollUri to SQLite client_actions.
          // Persist only redacted non-secret metadata in SQLite, and cache the plaintext
          // result strictly in volatile memory bounded by the code's 10m expiresAt.
          this.store.recordClientAction(
            device.deviceId,
            req.clientActionId,
            req.method,
            {
              codeId: issued.codeId,
              role: issued.role,
              expiresAt: issued.expiresAt,
              ttlSeconds: issued.ttlSeconds,
              ...(issued.label !== undefined ? { label: issued.label } : {}),
              redacted: true,
            },
            nowMs,
          );
          this.storeEphemeralEnrollCache(
            device.deviceId,
            req.clientActionId,
            result,
            nowMs + issued.ttlSeconds * 1000,
            nowMs,
          );
        }

        return result as unknown as JsonObject;
      }

      case "hub.machine.sync.hello": {
        assertDeviceRole(device, "machine", req.method);
        const params = parseRpcParams(hubMachineSyncHelloParamsSchema, req.params, req.method);
        if (params.machine.machineId !== device.deviceId) {
          throw new KotoTransportError(
            createKotoError(
              "forbidden",
              `Machine sync machineId "${params.machine.machineId}" does not match authenticated deviceId "${device.deviceId}"`,
              false,
            ),
          );
        }

        const outcome = this.store.applyMachineSyncHello(params, this.now());
        if (connection.handshake?.negotiatedCapabilities.includes("sessionResumeV2")) {
          const source = this.proxyRouter.getConnectedMachine(device.deviceId);
          if (source?.connection === connection)
            for (const session of params.sessions) {
              if (session.machineId === device.deviceId)
                this.sessionRelay.track(session, params.epochId, source.mux);
            }
        }
        this.proxyRouter.updateMachineRuntimeFlags(device.deviceId, {
          status: params.machine.status,
          allowRemoteTerminal: params.machine.allowRemoteTerminal,
        });
        for (const ev of outcome.broadcastEvents) {
          void this.broadcastEvent(ev, ev.event === "read.updated" ? undefined : device.deviceId);
        }
        for (const deletedReq of outcome.deletedPendingRuntimeRequests) {
          this.withdrawRuntimeRequestApproval({
            requestId: deletedReq.requestId,
            status: "cancelled",
            machineId: deletedReq.machineId,
            projectId: deletedReq.projectId,
            sessionId: deletedReq.sessionId,
            turnId: deletedReq.turnId,
          });
        }
        this.apnsService?.reconcileLiveActivities();
        if (this.dispatchEngine !== null) {
          if (params.machine.panicLocked === true) {
            await this.dispatchEngine.reconcileMachinePanicState(params.machine);
          } else {
            const engine = this.dispatchEngine;
            const machineSnapshot = params.machine;
            setImmediate(() => {
              void engine.reconcileMachinePanicState(machineSnapshot);
            });
          }
        }
        return {
          ...outcome.result,
          syncPartVersion: 1,
          syncContentVersion: 1,
        } as unknown as JsonObject;
      }

      case "hub.machine.sync.content":
      case "hub.machine.sync.part":
      case "hub.machine.sync.push": {
        assertDeviceRole(device, "machine", req.method);
        const fragmented = req.method === "hub.machine.sync.part";
        const content =
          req.method === "hub.machine.sync.content"
            ? stageSyncContent(connection, this.store, req.params)
            : undefined;
        if (req.method === "hub.machine.sync.content" && !content) return { pending: true };
        const raw = fragmented
          ? acceptSyncPart(connection, req.params)
          : (content?.batch ?? req.params);
        if (fragmented && !raw) return { pending: true };
        const params = parseRpcParams(hubMachineSyncBatchParamsSchema, raw, req.method);
        const byteLen = utf8ByteLength(JSON.stringify(raw));
        if (!fragmented && byteLen > HUB_MACHINE_BACKFILL_MAX_BYTES) {
          // Older Machines already isolate indivisible events. Keep the transport's
          // 4 MiB hard limit and never extend the budget for a batch or metadata.
          const [only] = params.events;
          const eventBytes = only ? utf8ByteLength(JSON.stringify(only)) : 0;
          if (
            params.events.length !== 1 ||
            !only ||
            !only.channel.startsWith("session:") ||
            (only.event !== "session.tool_call" && only.event !== "session.tool_call.updated") ||
            params.machine ||
            params.projects ||
            params.sessions ||
            eventBytes <= HUB_MACHINE_BACKFILL_MAX_BYTES ||
            byteLen - eventBytes > 4096
          ) {
            throw new KotoTransportError(
              createKotoError("invalid_request", "Sync batch exceeds 1 MiB limit", false, {
                byteLen,
                maxBytes: HUB_MACHINE_BACKFILL_MAX_BYTES,
              }),
            );
          }
        }
        if (params.machineId !== device.deviceId) {
          throw new KotoTransportError(
            createKotoError(
              "forbidden",
              `Sync batch machineId "${params.machineId}" does not match authenticated deviceId "${device.deviceId}"`,
              false,
            ),
          );
        }

        if (content) {
          const [frame] = params.events;
          if (
            params.events.length !== 1 ||
            !frame?.channel.startsWith("session:") ||
            frame.epochId !== params.epochId ||
            params.batchId !== req.params?.id ||
            params.machine ||
            params.projects ||
            params.sessions
          ) {
            clearSyncParts(connection);
            throw new KotoTransportError(
              createKotoError("invalid_request", "会话内容摘要无效", false),
            );
          }
          frame.payload.contentRef = content.ref;
        }
        const outcome = this.store.applyMachineSyncBatch(params, this.now(), content?.key);
        if (content) clearSyncParts(connection);
        const latestMachine = this.store.getMachine(device.deviceId);
        if (latestMachine !== undefined) {
          this.proxyRouter.updateMachineRuntimeFlags(device.deviceId, {
            status: latestMachine.status,
            allowRemoteTerminal: latestMachine.allowRemoteTerminal,
          });
        }
        for (const ev of outcome.broadcastEvents) {
          void this.broadcastEvent(ev, ev.event === "read.updated" ? undefined : device.deviceId);
        }
        if (this.apnsService !== null) {
          if (params.priority === "live") {
            for (const createdReq of outcome.liveRuntimeRequestsCreated) {
              this.apnsService.notifyRuntimeRequestCreated(createdReq);
            }
          }
          for (const resolvedReq of outcome.runtimeRequestsResolved) {
            this.withdrawRuntimeRequestApproval({
              requestId: resolvedReq.requestId,
              status: resolvedReq.request.status,
              machineId: resolvedReq.machineId,
              projectId: resolvedReq.projectId,
              sessionId: resolvedReq.sessionId,
              turnId: resolvedReq.turnId,
            });
          }
          for (const deletedReq of outcome.deletedPendingRuntimeRequests) {
            this.withdrawRuntimeRequestApproval({
              requestId: deletedReq.requestId,
              status: "cancelled",
              machineId: deletedReq.machineId,
              projectId: deletedReq.projectId,
              sessionId: deletedReq.sessionId,
              turnId: deletedReq.turnId,
            });
          }
          if (params.priority === "live" && outcome.liveTurnTerminalEvents.length > 0) {
            this.apnsService.handleCodingSessionTurnBatch(outcome.liveTurnTerminalEvents);
          } else {
            this.apnsService.reconcileLiveActivities();
          }
        }
        if (
          this.dispatchEngine !== null &&
          latestMachine !== undefined &&
          params.priority !== "backfill" &&
          (params.machine !== undefined ||
            params.events.some(
              (ev) => ev.event === "panic.triggered" || ev.event === "panic.cleared",
            ))
        ) {
          await this.dispatchEngine.reconcileMachinePanicState(latestMachine);
        }
        return outcome.result as unknown as JsonObject;
      }

      case "hub.machines.list": {
        assertDeviceRole(device, "client", req.method);
        const params = parseRpcParams(hubMachinesListParamsSchema, req.params, req.method);
        return this.store.listMachines(params) as unknown as JsonObject;
      }

      case "hub.projects.list": {
        assertDeviceRole(device, "client", req.method);
        const params = parseRpcParams(hubProjectsListParamsSchema, req.params, req.method);
        return this.store.listProjects(params) as unknown as JsonObject;
      }

      case "hub.sessions.list": {
        assertDeviceRole(device, "client", req.method);
        const params = parseRpcParams(hubSessionsListParamsSchema, req.params, req.method);
        return this.store.listSessions(params) as unknown as JsonObject;
      }

      case "hub.search": {
        assertDeviceRole(device, "client", req.method);
        const params = parseRpcParams(hubSearchParamsSchema, req.params, req.method);
        return this.store.searchContext(params) as unknown as JsonObject;
      }

      case "read.list": {
        assertDeviceRole(device, "client", req.method);
        return { items: this.store.readProgress() };
      }
      case "read.advance": {
        assertDeviceRole(device, "client", req.method);
        const { machineId, sessionId, epochId, seq } = req.params ?? {};
        if (
          typeof machineId !== "string" ||
          typeof sessionId !== "string" ||
          typeof epochId !== "string" ||
          typeof seq !== "number" ||
          !Number.isSafeInteger(seq) ||
          seq < 0
        ) {
          throw new KotoTransportError(
            createKotoError("invalid_request", "会话阅读进度无效", false),
          );
        }
        const { row, event } = this.store.advanceRead(
          machineId,
          sessionId,
          epochId,
          seq,
          this.now(),
        );
        if (event) void this.broadcastEvent(event);
        return row;
      }
      case "hub.session.content": {
        assertDeviceRole(device, "client", req.method);
        const { machineId, sessionId, epochId, sessionSeq, index } = req.params ?? {};
        if (
          typeof machineId !== "string" ||
          typeof sessionId !== "string" ||
          typeof epochId !== "string" ||
          typeof sessionSeq !== "number" ||
          !Number.isSafeInteger(sessionSeq) ||
          typeof index !== "number" ||
          !Number.isSafeInteger(index) ||
          index < 0
        ) {
          throw new KotoTransportError(
            createKotoError("invalid_request", "会话内容范围无效", false),
          );
        }
        return this.store.readContentPart(machineId, sessionId, epochId, sessionSeq, index);
      }

      case "hub.session.transcript": {
        assertDeviceRole(device, "client", req.method);
        const params = parseRpcParams(hubSessionTranscriptParamsSchema, req.params, req.method);
        return this.store.getSessionTranscript(params, {
          nowMs: this.now(),
        }) as unknown as JsonObject;
      }

      case "hub.session.diff_summary": {
        assertDeviceRole(device, "client", req.method);
        const params = parseRpcParams(hubSessionDiffSummaryParamsSchema, req.params, req.method);
        return this.store.getSessionDiffSummary(params) as unknown as JsonObject;
      }

      case "hub.session.handoff.preview": {
        assertDeviceRole(device, "client", req.method);
        const params = parseRpcParams(hubSessionHandoffPreviewParamsSchema, req.params, req.method);
        if (this.handoffOrchestrator === null) {
          throw new KotoTransportError(
            createKotoError(
              "internal_error",
              "Cross-Machine Handoff orchestrator is not initialized",
              true,
            ),
          );
        }
        return (await this.handoffOrchestrator.preview(params)) as unknown as JsonObject;
      }

      case "hub.session.handoff": {
        assertDeviceRole(device, "client", req.method);
        const params = parseRpcParams(hubSessionHandoffParamsSchema, req.params, req.method);
        if (this.handoffOrchestrator === null) {
          throw new KotoTransportError(
            createKotoError(
              "internal_error",
              "Cross-Machine Handoff orchestrator is not initialized",
              true,
            ),
          );
        }
        const orchestrator = this.handoffOrchestrator;
        return await this.executeWithClientActionIdempotency(
          device.deviceId,
          req,
          async () =>
            (await orchestrator.execute(params, req.clientActionId)) as unknown as JsonObject,
        );
      }

      case "hub.machine.proxy": {
        assertDeviceRole(device, "client", req.method);
        const params = parseRpcParams(hubMachineProxyParamsSchema, req.params, req.method);
        if (
          isForbiddenRemoteRpcMethod(params.method) ||
          !isProxiableMachineRpcMethod(params.method)
        ) {
          throw new KotoTransportError(
            createKotoError(
              "forbidden",
              `RPC method "${params.method}" is not permitted over cross-machine proxy`,
              false,
              { method: params.method },
            ),
          );
        }
        if (isPtyRpcMethod(params.method)) {
          return this.forwardPty(
            connection,
            this.store,
            params.machineId,
            params.method,
            params.params,
          );
        }
        if (
          params.method === "session.snapshot" &&
          typeof params.params?.sessionId === "string" &&
          syncEnabled("REPLICA", device.deviceId)
        ) {
          const source = this.proxyRouter.getConnectedMachine(params.machineId);
          const session = this.store.getSession(params.params.sessionId);
          if (source && session?.machineId === params.machineId && source.status === "online") {
            const cached = this.sessionRelay.snapshot(session, source.mux);
            if (cached) return cached;
          }
        }
        const proxied = await this.proxyRouter.forwardRpc({
          store: this.store,
          machineId: params.machineId,
          method: params.method,
          ...(params.params !== undefined ? { params: params.params } : {}),
          ...(req.clientActionId !== undefined ? { clientActionId: req.clientActionId } : {}),
        });
        if (params.method === "session.runtime_request.respond") {
          this.recordRuntimeRequestResolutionFromProxy(params.machineId, proxied);
        }
        return proxied;
      }

      // ---- APNs Device Token Registration & Unregistration (client-only, #55) ----
      case "apns.device.register": {
        assertDeviceRole(device, "client", req.method);
        const params = parseRpcParams(apnsDeviceRegisterParamsSchema, req.params, req.method);
        return await this.executeWithClientActionIdempotency(
          device.deviceId,
          req,
          async () => this.registerApnsDevice(device, params) as unknown as JsonObject,
        );
      }

      case "apns.device.unregister": {
        assertDeviceRole(device, "client", req.method);
        const params = parseRpcParams(apnsDeviceUnregisterParamsSchema, req.params, req.method);
        return await this.executeWithClientActionIdempotency(
          device.deviceId,
          req,
          async () => this.unregisterApnsDevice(device, params) as unknown as JsonObject,
        );
      }

      case "apns.live_activity.register": {
        assertDeviceRole(device, "client", req.method);
        const params = parseRpcParams(apnsLiveActivityRegisterParamsSchema, req.params, req.method);
        return await this.executeWithClientActionIdempotency(
          device.deviceId,
          req,
          async () => this.registerApnsLiveActivity(device, params) as unknown as JsonObject,
        );
      }

      case "apns.live_activity.unregister": {
        assertDeviceRole(device, "client", req.method);
        const params = parseRpcParams(
          apnsLiveActivityUnregisterParamsSchema,
          req.params,
          req.method,
        );
        return await this.executeWithClientActionIdempotency(
          device.deviceId,
          req,
          async () => this.unregisterApnsLiveActivity(device, params) as unknown as JsonObject,
        );
      }

      case "apns.activity.snapshot": {
        assertDeviceRole(device, "client", req.method);
        return this.getApnsActivitySnapshot() as unknown as JsonObject;
      }

      // ---- Mind Sidecar, Sessions, prompt.resolve_unknown & Settings (client-only) ----
      case "mind.binding.update":
      case "mind.binding.disconnect":
      case "mind.binding.get":
      case "mind.binding.pair": {
        assertDeviceRole(device, "client", req.method);
        if (!this.mindRelay) throw Error("Hub unavailable");
        if (req.method === "mind.binding.update")
          return this.mindRelay.update(
            parseRpcParams(mindBindingUpdateParamsSchema, req.params, req.method),
          ) as unknown as JsonObject;
        if (req.method === "mind.binding.disconnect")
          return this.mindRelay.disconnect(
            parseRpcParams(mindBindingDisconnectParamsSchema, req.params, req.method).bindingId,
          ) as unknown as JsonObject;
        return req.method === "mind.binding.get"
          ? (this.mindRelay.clientStatus() as unknown as JsonObject)
          : this.mindRelay.issue();
      }
      case "mind.sidecar.status": {
        assertDeviceRole(device, "client", req.method);
        const hermes = this.requireHermesService();
        return hermes.getSidecarStatus() as unknown as JsonObject;
      }

      case "mind.settings.get": {
        assertDeviceRole(device, "client", req.method);
        const params = parseRpcParams(mindSettingsGetParamsSchema, req.params, req.method);
        const hermes = this.requireHermesService();
        return hermes.getMindSettings(params) as unknown as JsonObject;
      }

      case "mind.settings.update": {
        assertDeviceRole(device, "client", req.method);
        const params = parseRpcParams(mindSettingsUpdateParamsSchema, req.params, req.method);
        const hermes = this.requireHermesService();
        return await this.executeWithClientActionIdempotency(device.deviceId, req, async () => {
          // Persisted idempotency result is strictly redacted/masked MindSettings (never plaintext apiKey).
          return (await hermes.updateMindSettings(params)) as unknown as JsonObject;
        });
      }

      case "mind.session.create": {
        assertDeviceRole(device, "client", req.method);
        const params = parseRpcParams(mindSessionCreateParamsSchema, req.params, req.method);
        const mind = this.requireMindService();
        return await this.executeWithClientActionIdempotency(
          device.deviceId,
          req,
          async () => (await mind.createMindSession(params)) as unknown as JsonObject,
        );
      }

      case "mind.session.list": {
        assertDeviceRole(device, "client", req.method);
        const params = parseRpcParams(mindSessionListParamsSchema, req.params, req.method);
        const mind = this.requireMindService();
        if (mind instanceof MindRelay)
          return jsonObjectSchema.parse({
            sessions: mind.list(),
            epochId: this.getStore().getEpochId(),
            hubSeq: this.getStore().getLatestSeq(),
          });
        return (await mind.listMindSessions(params)) as unknown as JsonObject;
      }

      case "mind.session.get": {
        assertDeviceRole(device, "client", req.method);
        const params = parseRpcParams(mindSessionGetParamsSchema, req.params, req.method);
        const mind = this.requireMindService();
        return (await mind.getMindSession(params)) as unknown as JsonObject;
      }

      case "mind.session.receipt": {
        assertDeviceRole(device, "client", req.method);
        const params = parseRpcParams(mindSessionReceiptParamsSchema, req.params, req.method);
        const cached = this.getStore().lookupClientAction(
          device.deviceId,
          params.clientActionId,
          "mind.session.send",
          this.now(),
        );
        const result = mindSessionSendResultSchema.safeParse(cached);
        if (!result.success || result.data.sessionId !== params.sessionId)
          return { ...params, confirmed: false };
        const { status, turnId } = result.data;
        return {
          ...params,
          confirmed: mindSendAccepted(status),
          status,
          ...(turnId ? { turnId } : {}),
        };
      }

      case "mind.session.send": {
        assertDeviceRole(device, "client", req.method);
        const params = parseRpcParams(mindSessionSendParamsSchema, req.params, req.method);
        const mind = this.requireMindService();
        return await this.executeWithClientActionIdempotency(
          device.deviceId,
          req,
          async () =>
            (await mind.sendMindMessage(params, req.clientActionId)) as unknown as JsonObject,
        );
      }

      case "mind.session.interrupt": {
        assertDeviceRole(device, "client", req.method);
        const params = parseRpcParams(mindSessionInterruptParamsSchema, req.params, req.method);
        const hermes = this.requireMindService();
        return await this.executeWithClientActionIdempotency(
          device.deviceId,
          req,
          async () => (await hermes.interruptMindSession(params)) as unknown as JsonObject,
        );
      }

      case "mind.session.delete": {
        assertDeviceRole(device, "client", req.method);
        const params = parseRpcParams(mindSessionDeleteParamsSchema, req.params, req.method);
        const hermes = this.requireHermesService();
        return await this.executeWithClientActionIdempotency(
          device.deviceId,
          req,
          async () => (await hermes.deleteMindSession(params)) as unknown as JsonObject,
        );
      }

      case "mind.session.rename": {
        assertDeviceRole(device, "client", req.method);
        const params = parseRpcParams(mindSessionRenameParamsSchema, req.params, req.method);
        const hermes = this.requireHermesService();
        return await this.executeWithClientActionIdempotency(
          device.deviceId,
          req,
          async () => (await hermes.renameMindSession(params)) as unknown as JsonObject,
        );
      }

      case "mind.session.pin.list": {
        assertDeviceRole(device, "client", req.method);
        const params = parseRpcParams(mindSessionPinListParamsSchema, req.params, req.method);
        const hermes = this.requireHermesService();
        return hermes.listMindSessionPins(params) as unknown as JsonObject;
      }

      case "mind.session.pin.add": {
        assertDeviceRole(device, "client", req.method);
        const params = parseRpcParams(mindSessionPinAddParamsSchema, req.params, req.method);
        const hermes = this.requireHermesService();
        return await this.executeWithClientActionIdempotency(
          device.deviceId,
          req,
          async () => hermes.addMindSessionPin(params) as unknown as JsonObject,
        );
      }

      case "mind.session.pin.remove": {
        assertDeviceRole(device, "client", req.method);
        const params = parseRpcParams(mindSessionPinRemoveParamsSchema, req.params, req.method);
        const hermes = this.requireHermesService();
        return await this.executeWithClientActionIdempotency(
          device.deviceId,
          req,
          async () => hermes.removeMindSessionPin(params) as unknown as JsonObject,
        );
      }

      case "mind.session.pin.set": {
        assertDeviceRole(device, "client", req.method);
        const params = parseRpcParams(mindSessionPinSetParamsSchema, req.params, req.method);
        const hermes = this.requireHermesService();
        return await this.executeWithClientActionIdempotency(
          device.deviceId,
          req,
          async () => hermes.setMindSessionPins(params) as unknown as JsonObject,
        );
      }

      case "mind.prompt.resolve_unknown":
      case "prompt.resolve_unknown": {
        assertDeviceRole(device, "client", req.method);
        const params = parseRpcParams(mindPromptResolveUnknownParamsSchema, req.params, req.method);
        const hermes = this.requireMindService();
        return await this.executeWithClientActionIdempotency(
          device.deviceId,
          req,
          async () => (await hermes.resolveUnknownPrompt(params)) as unknown as JsonObject,
          "mind.prompt.resolve_unknown",
        );
      }

      // ---- Primary Task Kanban Board & Task -> Mind Session 关联转入 (client-only) ----
      case "kanban.board.get": {
        assertDeviceRole(device, "client", req.method);
        const params = parseRpcParams(kanbanBoardGetParamsSchema, req.params, req.method);
        const hermes = this.requireMindService();
        return (await hermes.getKanbanBoard(params)) as unknown as JsonObject;
      }

      case "kanban.task.get": {
        assertDeviceRole(device, "client", req.method);
        const params = parseRpcParams(kanbanTaskGetParamsSchema, req.params, req.method);
        const hermes = this.requireMindService();
        return (await hermes.getKanbanTask(params)) as unknown as JsonObject;
      }

      case "kanban.task.create": {
        assertDeviceRole(device, "client", req.method);
        const params = parseRpcParams(kanbanTaskCreateParamsSchema, req.params, req.method);
        const hermes = this.requireHermesService();
        return await this.executeWithClientActionIdempotency(
          device.deviceId,
          req,
          async () => (await hermes.createKanbanTask(params)) as unknown as JsonObject,
        );
      }

      case "kanban.task.update": {
        assertDeviceRole(device, "client", req.method);
        const params = parseRpcParams(kanbanTaskUpdateParamsSchema, req.params, req.method);
        const hermes = this.requireHermesService();
        return await this.executeWithClientActionIdempotency(
          device.deviceId,
          req,
          async () => (await hermes.updateKanbanTask(params)) as unknown as JsonObject,
        );
      }

      case "kanban.task.transition": {
        assertDeviceRole(device, "client", req.method);
        const params = parseRpcParams(kanbanTaskTransitionParamsSchema, req.params, req.method);
        const hermes = this.requireHermesService();
        return await this.executeWithClientActionIdempotency(
          device.deviceId,
          req,
          async () => (await hermes.transitionKanbanTask(params)) as unknown as JsonObject,
        );
      }

      case "kanban.task.schedule": {
        assertDeviceRole(device, "client", req.method);
        const params = parseRpcParams(kanbanTaskScheduleParamsSchema, req.params, req.method);
        const hermes = this.requireHermesService();
        return await this.executeWithClientActionIdempotency(
          device.deviceId,
          req,
          async () => (await hermes.scheduleKanbanTask(params)) as unknown as JsonObject,
        );
      }

      case "kanban.task.comment.add": {
        assertDeviceRole(device, "client", req.method);
        const params = parseRpcParams(kanbanTaskCommentAddParamsSchema, req.params, req.method);
        const hermes = this.requireHermesService();
        return await this.executeWithClientActionIdempotency(
          device.deviceId,
          req,
          async () => (await hermes.addKanbanTaskComment(params)) as unknown as JsonObject,
        );
      }

      case "kanban.task.delete": {
        assertDeviceRole(device, "client", req.method);
        const params = parseRpcParams(kanbanTaskDeleteParamsSchema, req.params, req.method);
        const hermes = this.requireHermesService();
        return await this.executeWithClientActionIdempotency(
          device.deviceId,
          req,
          async () => (await hermes.deleteKanbanTask(params)) as unknown as JsonObject,
        );
      }

      case "kanban.task.open_mind_session": {
        assertDeviceRole(device, "client", req.method);
        const params = parseRpcParams(
          kanbanTaskOpenMindSessionParamsSchema,
          req.params,
          req.method,
        );
        const hermes = this.requireMindService();
        return await this.executeWithClientActionIdempotency(
          device.deviceId,
          req,
          async () => (await hermes.openMindSessionForTask(params)) as unknown as JsonObject,
        );
      }

      // ---- Mind Cross-Machine Dispatch Proposals & Policy Tightening (client-only, M4) ----
      case "dispatch.proposal.list": {
        assertDeviceRole(device, "client", req.method);
        const params = parseRpcParams(dispatchProposalListParamsSchema, req.params, req.method);
        return this.getDispatchEngine().listProposals(params) as unknown as JsonObject;
      }

      case "dispatch.proposal.get": {
        assertDeviceRole(device, "client", req.method);
        const params = parseRpcParams(dispatchProposalGetParamsSchema, req.params, req.method);
        return this.getDispatchEngine().getProposal(params) as unknown as JsonObject;
      }

      case "dispatch.proposal.respond": {
        assertDeviceRole(device, "client", req.method);
        if (typeof req.clientActionId !== "string" || req.clientActionId.trim().length === 0) {
          throw new KotoTransportError(
            createKotoError(
              "invalid_request",
              'RPC method "dispatch.proposal.respond" requires a non-empty clientActionId',
              false,
              { method: req.method },
            ),
          );
        }
        const params = parseRpcParams(dispatchProposalRespondParamsSchema, req.params, req.method);
        const engine = this.getDispatchEngine();
        const actionId = req.clientActionId;
        return await this.executeWithClientActionIdempotency(
          device.deviceId,
          req,
          async () =>
            (await engine.respondProposal(
              params,
              device.deviceId,
              actionId,
            )) as unknown as JsonObject,
        );
      }

      case "machine.policy.update": {
        assertDeviceRole(device, "client", req.method);
        if (typeof req.clientActionId !== "string" || req.clientActionId.trim().length === 0) {
          throw new KotoTransportError(
            createKotoError(
              "invalid_request",
              'RPC method "machine.policy.update" requires a non-empty clientActionId',
              false,
              { method: req.method },
            ),
          );
        }
        const rawParams = (req.params ?? {}) as Record<string, unknown>;
        const params = parseRpcParams(machinePolicyUpdateParamsSchema, rawParams, req.method);
        const engine = this.getDispatchEngine();
        const actionId = req.clientActionId;
        return await this.executeWithClientActionIdempotency(
          device.deviceId,
          req,
          async () =>
            (await engine.updateMachinePolicy(
              params,
              rawParams,
              device.deviceId,
              actionId,
            )) as unknown as JsonObject,
        );
      }

      case "project.policy.update": {
        assertDeviceRole(device, "client", req.method);
        if (typeof req.clientActionId !== "string" || req.clientActionId.trim().length === 0) {
          throw new KotoTransportError(
            createKotoError(
              "invalid_request",
              'RPC method "project.policy.update" requires a non-empty clientActionId',
              false,
              { method: req.method },
            ),
          );
        }
        const rawParams = (req.params ?? {}) as Record<string, unknown>;
        const params = parseRpcParams(projectPolicyUpdateParamsSchema, rawParams, req.method);
        const engine = this.getDispatchEngine();
        const actionId = req.clientActionId;
        return await this.executeWithClientActionIdempotency(
          device.deviceId,
          req,
          async () =>
            (await engine.updateProjectPolicy(
              params,
              rawParams,
              device.deviceId,
              actionId,
            )) as unknown as JsonObject,
        );
      }

      case "project.update": {
        assertDeviceRole(device, "client", req.method);
        const engine = this.getDispatchEngine();
        return await this.executeWithClientActionIdempotency(
          device.deviceId,
          req,
          async () =>
            (await engine.updateProjectViaHub(
              req.params,
              device.deviceId,
              req.clientActionId,
            )) as unknown as JsonObject,
        );
      }

      // ---- Level 2 Emergency Kill Switch: Global & Machine Panic Stop (client-only, #53) ----
      case "panic.trigger": {
        assertDeviceRole(device, "client", req.method);
        if (typeof req.clientActionId !== "string" || req.clientActionId.trim().length === 0) {
          throw new KotoTransportError(
            createKotoError(
              "invalid_request",
              'RPC method "panic.trigger" requires a non-empty clientActionId',
              false,
              { method: req.method },
            ),
          );
        }
        const params = parseRpcParams(panicTriggerParamsSchema, req.params, req.method);
        const engine = this.getDispatchEngine();
        const actionId = req.clientActionId;
        return await this.executeWithClientActionIdempotency(
          device.deviceId,
          req,
          async () =>
            (await engine.triggerPanicStop(
              params,
              device.deviceId,
              actionId,
            )) as unknown as JsonObject,
        );
      }

      case "panic.status": {
        assertDeviceRole(device, "client", req.method);
        const params = parseRpcParams(panicStatusParamsSchema, req.params, req.method);
        return this.getDispatchEngine().getPanicStatus(params) as unknown as JsonObject;
      }

      case "panic.clear": {
        assertDeviceRole(device, "client", req.method);
        if (typeof req.clientActionId !== "string" || req.clientActionId.trim().length === 0) {
          throw new KotoTransportError(
            createKotoError(
              "invalid_request",
              'RPC method "panic.clear" requires a non-empty clientActionId',
              false,
              { method: req.method },
            ),
          );
        }
        const params = parseRpcParams(panicClearParamsSchema, req.params, req.method);
        const engine = this.getDispatchEngine();
        const actionId = req.clientActionId;
        return await this.executeWithClientActionIdempotency(
          device.deviceId,
          req,
          async () =>
            (await engine.clearPanicStop(
              params,
              device.deviceId,
              actionId,
            )) as unknown as JsonObject,
        );
      }

      default: {
        // Explicit remote-forbidden check before transparent proxy (e.g., machine.config.update)
        if (device.role === "client" && isForbiddenRemoteRpcMethod(req.method)) {
          const rawParams = (req.params ?? {}) as Record<string, unknown>;
          const targetMachineId =
            typeof rawParams.machineId === "string" && rawParams.machineId.trim().length > 0
              ? rawParams.machineId.trim()
              : undefined;
          this.auditLogger?.append({
            eventType: "policy.denied",
            outcome: "denied",
            ...(targetMachineId !== undefined ? { machineId: targetMachineId } : {}),
            deviceId: device.deviceId,
            ...(req.clientActionId !== undefined ? { clientActionId: req.clientActionId } : {}),
            method: req.method,
            reason: "forbidden_remote_rpc_method",
            nowMs: this.now(),
          });
          throw new KotoTransportError(
            createKotoError(
              "forbidden",
              `RPC method "${req.method}" is strictly forbidden over Hub remote proxy`,
              false,
              { method: req.method },
            ),
          );
        }
        // Transparent cross-machine RPC proxy for standard Machine RPC methods invoked by Clients
        if (device.role === "client" && isProxiableMachineRpcMethod(req.method)) {
          const { machineId, forwardedParams } = this.proxyRouter.resolveTargetMachineId(
            this.store,
            req.params,
          );
          if (isPtyRpcMethod(req.method)) {
            return this.forwardPty(connection, this.store, machineId, req.method, forwardedParams);
          }
          const proxiedResult = await this.proxyRouter.forwardRpc({
            store: this.store,
            machineId,
            method: req.method,
            params: forwardedParams,
            ...(req.clientActionId !== undefined ? { clientActionId: req.clientActionId } : {}),
          });
          if (req.method === "session.runtime_request.respond") {
            this.recordRuntimeRequestResolutionFromProxy(machineId, proxiedResult);
          }
          if (
            req.method === "session.cancel" &&
            forwardedParams !== undefined &&
            forwardedParams.force === true
          ) {
            const sessionId =
              typeof forwardedParams.sessionId === "string" ? forwardedParams.sessionId : undefined;
            const reason =
              typeof forwardedParams.reason === "string"
                ? forwardedParams.reason
                : "single_session_force_interrupt";
            this.auditLogger?.append({
              eventType: "panic.session_interrupted",
              outcome: "cancelled",
              machineId,
              ...(sessionId !== undefined ? { sessionId } : {}),
              actor: "user",
              deviceId: device.deviceId,
              ...(req.clientActionId !== undefined ? { clientActionId: req.clientActionId } : {}),
              method: "session.cancel",
              reason,
              details: { force: true },
              nowMs: this.now(),
            });
          }
          return proxiedResult;
        }

        if (this.options.customRpcHandler !== undefined) {
          const custom = await this.options.customRpcHandler(req, device, connection);
          if (custom !== undefined) {
            return custom;
          }
        }
        throw new KotoTransportError(
          createKotoError("not_found", `Unknown Hub RPC method "${req.method}"`, false, {
            method: req.method,
          }),
        );
      }
    }
  }

  private async executeWithClientActionIdempotency(
    deviceId: string,
    req: ReqFrame,
    executor: () => Promise<JsonObject>,
    canonicalMethod: string = req.method,
  ): Promise<JsonObject> {
    const clientActionId = req.clientActionId;
    if (clientActionId === undefined) {
      return await executor();
    }

    const store = this.getStore();
    const cached = store.lookupClientAction(deviceId, clientActionId, canonicalMethod, this.now());
    if (cached !== null) {
      return cached as JsonObject;
    }

    const inFlightKey = `${deviceId}\0${clientActionId}`;
    const existing = this.inFlightClientActions.get(inFlightKey);
    if (existing !== undefined) {
      if (existing.method !== canonicalMethod) {
        throw new KotoTransportError(
          createKotoError(
            "conflict",
            `clientActionId "${clientActionId}" was already used for method "${existing.method}"`,
            false,
            {
              deviceId,
              clientActionId,
              expectedMethod: existing.method,
              requestedMethod: canonicalMethod,
            },
          ),
        );
      }
      return await existing.promise;
    }

    const promise = (async (): Promise<JsonObject> => {
      const result = await executor();
      store.recordClientAction(deviceId, clientActionId, canonicalMethod, result, this.now());
      return result;
    })();

    this.inFlightClientActions.set(inFlightKey, { method: canonicalMethod, promise });
    try {
      return await promise;
    } finally {
      this.inFlightClientActions.delete(inFlightKey);
    }
  }

  private getDirectorySnapshot(excludeMachineIds?: readonly string[]): HubDirectorySnapshot {
    return this.getStore().buildDirectorySnapshot(this.getHubState(), {
      ...(excludeMachineIds !== undefined && excludeMachineIds.length > 0
        ? { excludeMachineIds }
        : {}),
      nowMs: this.now(),
    });
  }

  private async handleSubscribe(
    connection: TransportConnection,
    mux: StreamMux,
    sub: SubFrame,
  ): Promise<void> {
    if (this.store === null || mux.state !== "open") {
      return;
    }

    if (this.status === "draining" || this.status === "offline") {
      const errRes: ResFrame = resFrameSchema.parse({
        type: "res",
        id: sub.id,
        ok: false,
        error: createKotoError(
          "internal_error",
          "Hub is draining and not accepting new subscriptions",
          true,
          { reason: "hub_draining", status: this.status },
        ),
      });
      await mux.sendControlFrame(errRes).catch(() => {});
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
        error: createKotoError("invalid_request", `Invalid channel "${sub.channel}"`, false),
      });
      await mux.sendControlFrame(errRes).catch(() => {});
      return;
    }

    if (parsedChannel.kind === "session") {
      const connEntry = this.activeConnections.get(connection);
      if (connEntry?.device.role !== "client") {
        const errRes: ResFrame = resFrameSchema.parse({
          type: "res",
          id: sub.id,
          ok: false,
          error: createKotoError(
            "forbidden",
            "Only paired clients may subscribe to session streams",
            false,
          ),
        });
        await mux.sendControlFrame(errRes).catch(() => {});
        return;
      }

      // Coding clients resume from a Machine snapshot. Mind has no Machine cursor.
      if (sub.afterSeq !== undefined && sub.epochId !== undefined) {
        const session = this.store.getSession(parsedChannel.sessionId);
        if (!session) {
          await mux
            .sendControlFrame({
              type: "res",
              id: sub.id,
              ok: false,
              error: createKotoError("not_found", "Session not found", false),
            })
            .catch(() => {});
          return;
        }
        this.sessionRelay.subscribe(
          session.sessionId,
          session.machineId,
          mux,
          this.proxyRouter.getConnectedMachine(session.machineId)?.mux,
          sub.afterSeq,
          sub.epochId,
          sub.id,
          connection.handshake?.negotiatedCapabilities.includes("sessionResumeV2") === true,
        );
        return;
      }

      let subscribers = this.mindSessionSubscribers.get(parsedChannel.sessionId);
      if (subscribers === undefined) {
        subscribers = new Map();
        this.mindSessionSubscribers.set(parsedChannel.sessionId, subscribers);
      }
      subscribers.set(connection, mux);

      const ackRes: ResFrame = resFrameSchema.parse({
        type: "res",
        id: sub.id,
        ok: true,
        result: {
          status: "subscribed",
          channel: sub.channel,
          sessionId: parsedChannel.sessionId,
        },
      });
      await mux.sendControlFrame(ackRes).catch(() => {
        this.removeMindSessionSubscriber(parsedChannel.sessionId, connection);
      });
      return;
    }

    if (parsedChannel.kind !== "events") {
      const errRes: ResFrame = resFrameSchema.parse({
        type: "res",
        id: sub.id,
        ok: false,
        error: createKotoError(
          "invalid_request",
          `Hub channel "${sub.channel}" is not supported yet`,
          false,
        ),
      });
      await mux.sendControlFrame(errRes).catch(() => {});
      return;
    }

    const nowMs = this.now();
    // Enforce 7-day retention pruning on the read/subscribe path so a quiet Hub with
    // no recent writes returns resync_required instead of replaying expired events.
    this.store.pruneEvents(nowMs);

    const excludedList = sub.excludeMachineIds ?? [];
    const excludedSet = new Set(excludedList);
    const currentEpochId = this.store.getEpochId();
    const latestSeq = this.store.getLatestSeq();
    const oldestRetainedSeq = this.store.getOldestRetainedSeq(nowMs);

    // A rolled-back client must get the same filtered snapshot as a cold start,
    // even if it still has a valid cursor from a previous connection.
    const device = this.activeConnections.get(connection)?.device;
    const cursor: SubFrame =
      device?.role === "client" && !syncEnabled("RESUME", device.deviceId)
        ? { type: "sub", id: sub.id, channel: sub.channel }
        : sub;
    let evaluation = validateSubCursor(cursor, {
      currentEpochId,
      latestSeq,
      ...(oldestRetainedSeq !== undefined ? { oldestRetainedSeq } : {}),
      maxLag: this.maxCatchupLag,
    });

    if (evaluation.mode === "incremental" && oldestRetainedSeq === undefined && latestSeq > 0) {
      evaluation = {
        mode: "resync_required",
        reason: "history_pruned",
        error: createKotoError(
          "resync_required",
          `All retained Hub event history up to seq ${latestSeq} has been pruned`,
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
      const ackResult = hubSubscribeAckResultSchema.parse({
        status: "subscribed",
        mode: "up_to_date",
        epochId: currentEpochId,
        hubSeq: latestSeq,
        ...(excludedList.length > 0 ? { excludedMachineIds: [...excludedSet] } : {}),
      });
      const responseFrame: ResFrame = resFrameSchema.parse({
        type: "res",
        id: sub.id,
        ok: true,
        result: ackResult as unknown as JsonObject,
      });

      await this.attachSubscriberAndSendResponse({
        connection,
        mux,
        excludedMachineIds: excludedSet,
        lastDeliveredSeq: latestSeq,
        responseFrame,
      });
      return;
    }

    if (evaluation.mode === "incremental") {
      const replayEvents = this.store.getEventsAfter(sub.afterSeq ?? 0, {
        ...(excludedList.length > 0 ? { excludeMachineIds: excludedList } : {}),
        nowMs,
      });
      const syncedSeq = latestSeq;

      const ackResult = hubSubscribeAckResultSchema.parse({
        status: "subscribed",
        mode: "incremental",
        epochId: currentEpochId,
        hubSeq: syncedSeq,
        replayCount: replayEvents.length,
        ...(excludedList.length > 0 ? { excludedMachineIds: [...excludedSet] } : {}),
      });
      const responseFrame: ResFrame = resFrameSchema.parse({
        type: "res",
        id: sub.id,
        ok: true,
        result: ackResult as unknown as JsonObject,
      });

      await this.attachSubscriberAndSendResponse({
        connection,
        mux,
        excludedMachineIds: excludedSet,
        lastDeliveredSeq: syncedSeq,
        responseFrame,
        replayEvents,
      });
      return;
    }

    // resync_required: return compact directory snapshot (already filtered by excludeMachineIds)
    // and attach live subscription at snapshot.hubSeq
    const snapshot = this.getDirectorySnapshot(excludedList);
    const payload = hubResyncRequiredPayloadSchema.parse({
      reason: evaluation.reason,
      expectedEpochId: snapshot.epochId,
      ...(sub.epochId !== undefined ? { requestedEpochId: sub.epochId } : {}),
      latestHubSeq: snapshot.hubSeq,
      snapshot,
    });

    const responseFrame: ResFrame = resFrameSchema.parse({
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

    await this.attachSubscriberAndSendResponse({
      connection,
      mux,
      excludedMachineIds: excludedSet,
      lastDeliveredSeq: snapshot.hubSeq,
      responseFrame,
    });
  }

  private async attachSubscriberAndSendResponse(options: {
    readonly connection: TransportConnection;
    readonly mux: StreamMux;
    readonly excludedMachineIds: ReadonlySet<string>;
    readonly lastDeliveredSeq: number;
    readonly responseFrame: ResFrame;
    readonly replayEvents?: readonly EventFrame[];
  }): Promise<void> {
    const subscriber: HubEventSubscriber = {
      connection: options.connection,
      mux: options.mux,
      excludedMachineIds: options.excludedMachineIds,
      lastDeliveredSeq: options.lastDeliveredSeq,
      replaying: true,
      pendingLiveEvents: [],
    };
    this.eventSubscribers.set(options.connection, subscriber);

    try {
      await options.mux.sendControlFrame(options.responseFrame);
    } catch {
      this.removeSubscriberIfCurrent(options.connection, subscriber);
      return;
    }

    if (options.replayEvents !== undefined) {
      for (const frame of options.replayEvents) {
        if (
          options.mux.state !== "open" ||
          this.eventSubscribers.get(options.connection) !== subscriber
        ) {
          return;
        }
        try {
          await options.mux.sendEvent(frame);
        } catch {
          this.removeSubscriberIfCurrent(options.connection, subscriber);
          return;
        }
      }
    }

    await this.drainSubscriberQueue(options.connection, subscriber);
  }

  private removeSubscriberIfCurrent(
    connection: TransportConnection,
    subscriber: HubEventSubscriber,
  ): void {
    if (this.eventSubscribers.get(connection) === subscriber) {
      this.eventSubscribers.delete(connection);
    }
  }

  private async drainSubscriberQueue(
    connection: TransportConnection,
    subscriber: HubEventSubscriber,
  ): Promise<void> {
    while (subscriber.pendingLiveEvents.length > 0) {
      if (subscriber.mux.state !== "open" || this.eventSubscribers.get(connection) !== subscriber) {
        return;
      }
      const next = subscriber.pendingLiveEvents.shift();
      if (next === undefined || next.frame.seq <= subscriber.lastDeliveredSeq) {
        continue;
      }
      subscriber.lastDeliveredSeq = next.frame.seq;
      if (next.machineId !== undefined && subscriber.excludedMachineIds.has(next.machineId)) {
        continue;
      }
      try {
        await subscriber.mux.sendEvent(next.frame);
      } catch {
        this.removeSubscriberIfCurrent(connection, subscriber);
        return;
      }
    }
    subscriber.replaying = false;
  }

  private handleUnsubscribe(connection: TransportConnection, unsub: UnsubFrame): void {
    const client = this.activeConnections.get(connection)?.mux;
    if (unsub.channel === undefined) {
      if (client) this.sessionRelay.unsubscribe(client);
      this.eventSubscribers.delete(connection);
      this.removeMindSessionSubscriberAll(connection);
      return;
    }
    try {
      const parsed = parseLogicalChannel(unsub.channel);
      if (parsed.kind === "events") {
        this.eventSubscribers.delete(connection);
      } else if (parsed.kind === "session") {
        if (client) this.sessionRelay.unsubscribe(client, parsed.sessionId);
        this.removeMindSessionSubscriber(parsed.sessionId, connection);
      }
    } catch {
      // ignore invalid channel on unsub
    }
  }

  private removeMindSessionSubscriber(sessionId: string, connection: TransportConnection): void {
    const subscribers = this.mindSessionSubscribers.get(sessionId);
    if (subscribers === undefined) {
      return;
    }
    subscribers.delete(connection);
    if (subscribers.size === 0) {
      this.mindSessionSubscribers.delete(sessionId);
    }
  }

  private removeMindSessionSubscriberAll(connection: TransportConnection): void {
    for (const [sessionId, subscribers] of [...this.mindSessionSubscribers]) {
      subscribers.delete(connection);
      if (subscribers.size === 0) {
        this.mindSessionSubscribers.delete(sessionId);
      }
    }
  }

  private broadcastMindEphemeral(
    sessionId: string,
    event: MindEphemeralEventType,
    payload: JsonObject,
  ): void {
    const subscribers = this.mindSessionSubscribers.get(sessionId);
    if (subscribers === undefined || subscribers.size === 0) {
      return;
    }
    const frame: EphemeralFrame = ephemeralFrameSchema.parse({
      type: "ephemeral",
      channel: sessionChannel(sessionId),
      event,
      payload,
      timestamp: new Date(this.now()).toISOString(),
    });
    for (const [conn, mux] of [...subscribers]) {
      if (mux.state !== "open") {
        this.removeMindSessionSubscriber(sessionId, conn);
        continue;
      }
      mux.sendEphemeral(frame);
    }
  }

  private async broadcastEvent(frame: EventFrame, machineId?: string): Promise<void> {
    if (machineId && (frame.event === "session.updated" || frame.event === "session.created")) {
      const source = this.proxyRouter.getConnectedMachine(machineId);
      const session = codingSessionSchema.safeParse(frame.payload.session).data;
      const machine = this.store?.getMachine(machineId);
      if (
        source?.connection.handshake?.negotiatedCapabilities.includes("sessionResumeV2") &&
        machine &&
        session?.machineId === machineId
      ) {
        this.sessionRelay.track(session, machine.epochId, source.mux);
      }
    } else if (frame.event === "session.deleted" && typeof frame.payload.sessionId === "string") {
      this.sessionRelay.drop(frame.payload.sessionId);
    }
    const sends: Array<Promise<void>> = [];
    for (const [conn, subscriber] of [...this.eventSubscribers]) {
      if (subscriber.mux.state !== "open") {
        this.eventSubscribers.delete(conn);
        continue;
      }
      if (subscriber.replaying) {
        if (frame.seq > subscriber.lastDeliveredSeq) {
          subscriber.pendingLiveEvents.push({
            frame,
            ...(machineId !== undefined ? { machineId } : {}),
          });
        }
        continue;
      }
      if (frame.seq <= subscriber.lastDeliveredSeq) {
        continue;
      }
      subscriber.lastDeliveredSeq = frame.seq;
      if (machineId !== undefined && subscriber.excludedMachineIds.has(machineId)) {
        continue;
      }
      sends.push(
        subscriber.mux.sendEvent(frame).catch(() => {
          this.removeSubscriberIfCurrent(conn, subscriber);
        }),
      );
    }
    if (sends.length > 0) {
      await Promise.allSettled(sends);
    }
  }
}
