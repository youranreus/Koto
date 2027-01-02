import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import {
  type AttachmentMetadata,
  antigravityPlanSteps,
  type CodingSession,
  type ContextCompactionStatus,
  type ContextCompactionTrigger,
  type EphemeralFrame,
  type EventFrame,
  ephemeralFrameSchema,
  type HandoffBrief,
  type HandoffSourceSummary,
  type HarnessId,
  handoffBriefSchema,
  type InteractionMode,
  type JsonObject,
  RUNTIME_MODES,
  type RuntimeMode,
  type RuntimeRequest,
  type RuntimeRequestDecision,
  type RuntimeRequestOption,
  type SessionCancelParams,
  type SessionCancelResult,
  type SessionCreateParams,
  type SessionCreateResult,
  type SessionCreationGetResult,
  type SessionDeleteParams,
  type SessionDeleteResult,
  type SessionEventsPageParams,
  type SessionEventsPageResult,
  type SessionEventType,
  type SessionHandoffParams,
  type SessionHandoffPreviewParams,
  type SessionHandoffPreviewResult,
  type SessionHandoffReceiveParams,
  type SessionHandoffResult,
  type SessionOrigin,
  type SessionPromptParams,
  type SessionPromptResult,
  type SessionRenameParams,
  type SessionRenameResult,
  type SessionReopenParams,
  type SessionReopenResult,
  type SessionRuntimeRequestRespondParams,
  type SessionRuntimeRequestRespondResult,
  type SessionSettleParams,
  type SessionSettleResult,
  type SessionSnapshot,
  type SessionStrategyUpdateParams,
  type SessionStrategyUpdateResult,
  type SessionTurn,
  type SessionTurnUpdateParams,
  type SessionTurnUpdateResult,
  sessionCancelResultSchema,
  sessionCompactResultSchema,
  sessionContextCompactionPayloadSchema,
  sessionCreateResultSchema,
  sessionDeleteResultSchema,
  sessionDiffUpdatedPayloadSchema,
  sessionEventsPageResultSchema,
  sessionHandoffPreviewResultSchema,
  sessionHandoffResultSchema,
  sessionPlanUpdatedPayloadSchema,
  sessionPromptResultSchema,
  sessionRenameResultSchema,
  sessionReopenResultSchema,
  sessionRuntimeRequestRespondResultSchema,
  sessionSettleResultSchema,
  sessionSnapshotSchema,
  sessionStrategyUpdateResultSchema,
  sessionTelemetryUpdatedPayloadSchema,
  sessionTurnUpdateResultSchema,
  sideChatActionId,
  type ToolCallSummary,
  type TurnDraftSnapshotPayload,
  toolCallSummarySchema,
  turnDraftSnapshotPayloadSchema,
} from "@koto/protocol";
import { expandSelections } from "@koto/protocol/message-quote";
import { createKotoError, KotoTransportError, sessionChannel } from "@koto/transport";
import type { AttachmentManager, ResolvedTurnAttachment } from "./attachment-manager.ts";
import { buildHandoffBrief } from "./handoff-brief.ts";
import {
  type HarnessAdapter,
  type HarnessContextCompactionUpdate,
  type HarnessPermissionDecision,
  type HarnessPermissionHandler,
  type HarnessPermissionRequest,
  type HarnessPlanUpdate,
  HarnessProcessCrashError,
  type HarnessPromptAttachment,
  type HarnessPromptCallbacks,
  type HarnessPromptResult,
  type HarnessSessionModelConfigState,
  type HarnessToolCallUpdate,
  HarnessUnresumableContextError,
} from "./harness/adapter.ts";
import type { HarnessCatalogManager } from "./harness/catalog-manager.ts";
import { buildRuntimeContext, reportRuntimeContext } from "./harness/runtime-context.ts";
import {
  DEFAULT_STREAM_THROTTLE_INTERVAL_MS,
  DEFAULT_STREAM_THROTTLE_MAX_BYTES,
  StreamChunkThrottler,
} from "./harness/stream-throttler.ts";
import { LocalMcpService } from "./mcp/service.ts";
import { answerText } from "./questions.ts";
import { captureReplyImages } from "./reply-images.ts";
import {
  OLDER_HISTORY_PAGE_POLICY,
  SNAPSHOT_HISTORY_PAGE_POLICY,
  selectBoundedSessionEventsPage,
} from "./session-history-paging.ts";
import {
  firstQuestionTitle,
  formatDefaultSessionTitle,
  generateSessionTitle,
} from "./session-title.ts";
import type { MachineStore } from "./store.ts";
import { generateAutoWorktreeBranch, type WorktreeManager } from "./worktree-manager.ts";

export const DEFAULT_SESSION_IDLE_UNLOAD_MS = 20 * 60 * 1000; // 20 minutes per ADR-0004
// Bound strict-steer attachment fetches safely below Hub's 15s proxy timeout.
export const DEFAULT_STEER_ATTACHMENT_TIMEOUT_MS = 10_000;

export interface SessionManagerOptions {
  readonly getMachineName?: () => string | undefined;
  readonly store: MachineStore;
  readonly worktrees?: WorktreeManager;
  readonly attachments?: AttachmentManager;
  readonly adapters: ReadonlyMap<HarnessId, HarnessAdapter>;
  readonly harnessCatalog?: HarnessCatalogManager;
  readonly defaultHarnessId?: HarnessId;
  readonly getMaxRuntimeMode: () => RuntimeMode;
  readonly getMindMaxRuntimeMode: () => RuntimeMode;
  readonly idleUnloadMs?: number;
  readonly steerAttachmentTimeoutMs?: number;
  readonly streamThrottleIntervalMs?: number;
  readonly streamThrottleMaxBytes?: number;
  readonly trackActiveTurn: <T>(turnId: string, promise: Promise<T>) => Promise<T>;
  readonly onMachineEvent: (event: EventFrame) => void;
  readonly onSessionEvent: (sessionId: string, event: EventFrame) => void;
  readonly onSessionEphemeral: (sessionId: string, frame: EphemeralFrame) => void;
  readonly closeSessionPtys?: (sessionId: string) => Promise<void>;
  readonly onSessionDeleted?: (sessionId: string) => void;
  readonly onPermissionRequest?: (
    sessionId: string,
    turnId: string,
    request: Parameters<HarnessPermissionHandler>[0],
  ) => ReturnType<HarnessPermissionHandler>;
}

interface ActiveTurnDraft {
  readonly manualCompaction: boolean;
  readonly cwd: string;
  readonly started: number;
  lastPlan?: string;
  generationSpeed?: TurnDraftSnapshotPayload["generationSpeed"];
  activeCompaction?: {
    itemId: string;
    afterSeq: number;
    nativeId?: string;
    trigger?: ContextCompactionTrigger;
    beforeTokens?: number;
    afterTokens?: number;
  };
  lastCompletedCompaction?: {
    itemId: string;
    afterSeq: number;
    nativeId?: string;
    beforeTokens?: number;
    afterTokens?: number;
    atMs: number;
  };
  messages: import("@koto/protocol").TimelineMessage[];
  target: string;

  readonly sessionId: string;
  readonly turnId: string;
  text: string;
  thinking: string;
  readonly publishedPages: import("./subagents.ts").PublishedPages;
  readonly toolCalls: Map<string, ToolCallSummary>;
  chunkIndex: number;
  updatedAt: string;
  cancelled: boolean;
  readonly dispatchReady: Promise<void>;
  readonly resolveDispatchReady: () => void;
  readonly throttler: StreamChunkThrottler;
}

interface PendingRuntimeRequestWaiter {
  readonly sessionId: string;
  readonly request: RuntimeRequest;
  readonly ruleSignature?: string;
  readonly resolve: (decision: HarnessPermissionDecision) => void;
}

export function runtimeModeRank(mode: RuntimeMode): number {
  return RUNTIME_MODES.indexOf(mode);
}

export function minRuntimeMode(...modes: Array<RuntimeMode | undefined>): RuntimeMode {
  let lowest: RuntimeMode = "full-access";
  for (const mode of modes) {
    if (mode !== undefined && runtimeModeRank(mode) < runtimeModeRank(lowest)) {
      lowest = mode;
    }
  }
  return lowest;
}

class TurnAttachmentResolutionError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "TurnAttachmentResolutionError";
  }
}

function formatTurnAttachmentError(err: unknown): string {
  const reason = err instanceof KotoTransportError ? err.kotoError.details?.reason : undefined;
  switch (reason) {
    case "attachment_expired":
      return "附件已过期，已中止本轮执行，请重新添加附件后重试。";
    case "attachment_not_found":
      return "找不到附件，已中止本轮执行，请重新添加附件后重试。";
    case "attachment_integrity_mismatch":
      return "附件校验未通过，已中止本轮执行，请重试或退回编辑。";
    case "file_too_large":
      return "附件超过大小限制，已中止本轮执行，请调整后重试。";
    case "empty_attachment":
      return "附件内容为空，已中止本轮执行，请重新添加附件后重试。";
    case "attachments_disabled":
      return "当前设备未启用附件功能，已中止本轮执行。";
    default:
      return "附件拉取失败，已中止本轮执行，请重试或退回编辑。";
  }
}

function isWindowRejection(message: string) {
  return /上下文长度|model_context_window|(?:unsupported|invalid|denied|unavailable).*(?:context[ _-]?window|\[1m\])|context[ _-]?window.*(?:not supported|invalid|unavailable)/i.test(
    message,
  );
}

function harnessAttachment(r: ResolvedTurnAttachment): HarnessPromptAttachment {
  return {
    attachmentId: r.metadata.attachmentId,
    filename: r.metadata.filename,
    mimeType: r.metadata.mimeType,
    kind: r.metadata.kind,
    sizeBytes: r.metadata.sizeBytes,
    filePath: r.filePath,
    ...(r.metadata.textPreview !== undefined ? { textPreview: r.metadata.textPreview } : {}),
  };
}

// Only bind links to files resolved for this turn. Keep offsets in the clean
// text so adapters never have to interpret untrusted attachment URLs.
function harnessPrompt(raw: string, files: HarnessPromptAttachment[] = []) {
  const text = expandSelections(raw);
  if (!files.length && !text.includes("koto-attachment:")) return { prompt: text };
  const remaining = new Map(files.map((file) => [file.attachmentId, file]));
  const attachments: HarnessPromptAttachment[] = [];
  let prompt = "";
  let cursor = 0;
  const links = [
    ...text.matchAll(/\[((?:\\.|[^[\]\\\r\n])+)\]\(([^)\r\n]+?)(?: "path:([^"\r\n)]+)")?\)/gu),
  ];
  const prefix = "koto-attachment://file/";
  // Explicit receipt IDs take precedence over older workspace path chips.
  const reserved = new Set(
    links.flatMap(([, , href]) => (href?.startsWith(prefix) ? [href.slice(prefix.length)] : [])),
  );
  for (const match of links) {
    const [, label = "", href = ""] = match;
    prompt += text.slice(cursor, match.index);
    cursor = match.index + match[0].length;
    if (href.startsWith("koto-attachment:")) {
      const id = href.startsWith(prefix) ? href.slice(prefix.length) : "";
      const file = remaining.get(id);
      if (file) {
        if (match[3]) {
          try {
            const path = decodeURIComponent(match[3]);
            if (!/[\r\n]/.test(path)) prompt += `[${label}](${path})`;
          } catch {
            // A malformed optional path never invalidates the receipt.
          }
        }
        attachments.push({ ...file, offset: prompt.length });
        remaining.delete(id);
      } else if (!attachments.some((item) => item.attachmentId === id)) {
        prompt += label;
      }
      continue;
    }
    prompt += match[0];
    if (/^[\w+.-]+:|^#/.test(href) || href.split("/").at(-1) !== label) continue;
    const file = files.find(
      (item) =>
        item.kind === "image" &&
        item.filename === label &&
        remaining.has(item.attachmentId) &&
        !reserved.has(item.attachmentId),
    );
    if (file) {
      attachments.push({ ...file, offset: prompt.length });
      remaining.delete(file.attachmentId);
    }
  }
  prompt += text.slice(cursor);
  attachments.push(...remaining.values());
  return { prompt, ...(attachments.length ? { attachments } : {}) };
}

function buildPermissionRuleSignature(req: HarnessPermissionRequest): string {
  const toolKind = req.toolCall?.kind ?? "unknown";
  const toolTitle = req.toolCall?.title ?? req.title ?? "unknown";
  return `${toolKind}:${toolTitle}`;
}

function buildSessionRuleKey(sessionId: string, ruleSignature: string): string {
  return `${sessionId}:${ruleSignature}`;
}

function buildAlwaysRuleKey(
  projectId: string,
  harnessId: HarnessId,
  ruleSignature: string,
): string {
  return `${projectId}:${harnessId}:${ruleSignature}`;
}

function selectOptionForDecision(
  options: readonly RuntimeRequestOption[],
  decision: RuntimeRequestDecision,
  explicitOptionId?: string,
): string | undefined {
  if (explicitOptionId !== undefined) {
    if (options.length > 0 && !options.some((o) => o.optionId === explicitOptionId)) {
      throw new KotoTransportError(
        createKotoError(
          "invalid_request",
          `Selected optionId "${explicitOptionId}" is not valid for this Runtime Request`,
          false,
          { selectedOptionId: explicitOptionId },
        ),
      );
    }
    return explicitOptionId;
  }

  switch (decision) {
    case "accept":
      return (
        options.find((o) => o.kind === "allow_once" || o.decision === "accept")?.optionId ??
        options.find((o) => o.kind === "allow_always" || o.decision === "acceptAlways")?.optionId ??
        options.find((o) => !o.kind.startsWith("reject") && o.decision !== "decline")?.optionId
      );
    case "acceptForSession":
      return (
        options.find(
          (o) =>
            o.kind === "allow_session" ||
            o.kind === "allow_for_session" ||
            o.decision === "acceptForSession",
        )?.optionId ??
        options.find((o) => o.kind === "allow_once" || o.decision === "accept")?.optionId ??
        options.find((o) => o.kind === "allow_always" || o.decision === "acceptAlways")?.optionId
      );
    case "acceptAlways":
      return (
        options.find((o) => o.kind === "allow_always" || o.decision === "acceptAlways")?.optionId ??
        options.find((o) => o.kind === "allow_once" || o.decision === "accept")?.optionId
      );
    case "decline":
      return (
        options.find((o) => o.kind === "reject_once" || o.decision === "decline")?.optionId ??
        options.find((o) => o.kind === "reject_always")?.optionId
      );
  }
}

function buildHarnessDecision(
  request: RuntimeRequest,
  decision: RuntimeRequestDecision,
  selectedOptionId?: string,
  responsePayload?: JsonObject,
): HarnessPermissionDecision {
  if (request.kind === "elicitation") {
    if (decision === "decline") {
      return { outcome: "elicitation_response", action: "decline" };
    }
    const content =
      responsePayload ?? (selectedOptionId !== undefined ? { selectedOptionId } : undefined);
    return {
      outcome: "elicitation_response",
      action: "accept",
      ...(content !== undefined ? { content } : {}),
    };
  }

  if (selectedOptionId !== undefined) {
    return {
      outcome: "selected",
      optionId: selectedOptionId,
      decision,
      ...(responsePayload !== undefined ? { responsePayload } : {}),
    };
  }

  return { outcome: "cancelled" };
}

export class SessionManager {
  private readonly store: MachineStore;
  private readonly worktrees: WorktreeManager | undefined;
  private readonly attachments: AttachmentManager | undefined;
  private readonly adapters: ReadonlyMap<HarnessId, HarnessAdapter>;
  private readonly harnessCatalog: HarnessCatalogManager | undefined;
  private readonly getMachineName: SessionManagerOptions["getMachineName"];
  private readonly defaultHarnessId: HarnessId;
  private readonly getMaxRuntimeMode: () => RuntimeMode;
  private readonly getMindMaxRuntimeMode: () => RuntimeMode;
  private readonly idleUnloadMs: number;
  private readonly steerAttachmentTimeoutMs: number;
  private readonly streamThrottleIntervalMs: number;
  private readonly streamThrottleMaxBytes: number;
  private readonly trackActiveTurn: <T>(turnId: string, promise: Promise<T>) => Promise<T>;
  private readonly onMachineEvent: (event: EventFrame) => void;
  private readonly onSessionEvent: (sessionId: string, event: EventFrame) => void;
  private readonly onSessionEphemeral: (sessionId: string, frame: EphemeralFrame) => void;
  private readonly closeSessionPtys: SessionManagerOptions["closeSessionPtys"];
  private readonly onSessionDeleted: SessionManagerOptions["onSessionDeleted"];
  private readonly onPermissionRequest?: SessionManagerOptions["onPermissionRequest"];

  private readonly activeDrafts = new Map<string, ActiveTurnDraft>();
  private readonly releasing = new Set<Promise<unknown>>();
  private readonly idleTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly inFlightClientActions = new Map<string, Promise<unknown>>();
  private readonly pendingRuntimeRequests = new Map<string, PendingRuntimeRequestWaiter>();
  private readonly sessionApprovedRules = new Set<string>();
  // Queued turns are interrupted on daemon restart. Keep the same lifetime for their scope.
  // A retained MCP client stays restricted between a delegated turn and the next user turn.
  private readonly delegatedSessions = new Set<string>();
  private readonly dispatchedTurns = new Set<string>();
  private readonly mcp: LocalMcpService;
  private disposed = false;

  constructor(options: SessionManagerOptions) {
    this.getMachineName = options.getMachineName;
    this.store = options.store;
    this.mcp = new LocalMcpService(
      this.store,
      this.getMachineName,
      (id) => this.delegatedSessions.has(id),
      (id) => this.wireAdapterCallbacks(id).onPermissionRequest,
      ({ sessionId, activeTurnId }, page) => {
        const draft = this.activeDrafts.get(sessionId);
        if (!draft || draft.turnId !== activeTurnId) throw Error();
        draft.throttler.flush();
        const { event, toolCall, ref } = this.store.publishHtml(sessionId, draft.turnId, page);
        draft.publishedPages.set(ref.snapshotId, ref);
        if (event && toolCall) {
          draft.toolCalls.set(toolCall.toolCallId, toolCall);
          this.onSessionEvent(sessionId, event);
        }
        return ref;
      },
    );
    this.worktrees = options.worktrees;
    this.attachments = options.attachments;
    this.adapters = options.adapters;
    this.harnessCatalog = options.harnessCatalog;
    this.defaultHarnessId = options.defaultHarnessId ?? "antigravity";
    this.getMaxRuntimeMode = options.getMaxRuntimeMode;
    this.getMindMaxRuntimeMode = options.getMindMaxRuntimeMode;
    this.idleUnloadMs = options.idleUnloadMs ?? DEFAULT_SESSION_IDLE_UNLOAD_MS;
    this.steerAttachmentTimeoutMs = Math.max(
      100,
      options.steerAttachmentTimeoutMs ?? DEFAULT_STEER_ATTACHMENT_TIMEOUT_MS,
    );
    this.streamThrottleIntervalMs =
      options.streamThrottleIntervalMs ?? DEFAULT_STREAM_THROTTLE_INTERVAL_MS;
    this.streamThrottleMaxBytes =
      options.streamThrottleMaxBytes ?? DEFAULT_STREAM_THROTTLE_MAX_BYTES;
    this.trackActiveTurn = options.trackActiveTurn;
    this.onMachineEvent = options.onMachineEvent;
    this.onSessionEvent = options.onSessionEvent;
    this.onSessionEphemeral = options.onSessionEphemeral;
    this.closeSessionPtys = options.closeSessionPtys;
    this.onSessionDeleted = options.onSessionDeleted;
    this.onPermissionRequest = options.onPermissionRequest;
  }

  private getEffectiveRuntimeModeCeiling(origin: SessionOrigin, projectId: string): RuntimeMode {
    const machineCeiling = this.getMaxRuntimeMode();
    const project = this.store.getProject(projectId);
    const projectCeiling = project?.maxRuntimeMode;
    return origin === "mind"
      ? minRuntimeMode(
          machineCeiling,
          projectCeiling,
          this.getMindMaxRuntimeMode(),
          project?.mindMaxRuntimeMode,
        )
      : minRuntimeMode(machineCeiling, projectCeiling);
  }

  private assertRuntimeModeAllowed(
    mode: RuntimeMode,
    origin: SessionOrigin,
    projectId: string,
  ): void {
    const machineCeiling = this.getMaxRuntimeMode();
    const projectCeiling = this.store.getProject(projectId)?.maxRuntimeMode;
    const effectiveCeiling = this.getEffectiveRuntimeModeCeiling(origin, projectId);

    if (runtimeModeRank(mode) > runtimeModeRank(effectiveCeiling)) {
      if (origin === "mind") {
        throw new KotoTransportError(
          createKotoError(
            "forbidden",
            `Requested runtimeMode "${mode}" for mind session exceeds ceiling "${effectiveCeiling}"`,
            false,
            {
              requested: mode,
              origin,
              maxRuntimeMode: machineCeiling,
              ...(projectCeiling !== undefined ? { projectMaxRuntimeMode: projectCeiling } : {}),
              mindMaxRuntimeMode: this.getMindMaxRuntimeMode(),
              effectiveCeiling,
            },
          ),
        );
      }

      throw new KotoTransportError(
        createKotoError(
          "forbidden",
          `Requested runtimeMode "${mode}" exceeds effective ceiling "${effectiveCeiling}"`,
          false,
          {
            requested: mode,
            maxRuntimeMode: machineCeiling,
            ...(projectCeiling !== undefined ? { projectMaxRuntimeMode: projectCeiling } : {}),
            effectiveCeiling,
          },
        ),
      );
    }
  }

  private runWithClientActionIdempotency<T>(
    action:
      | "session.create"
      | "session.handoff"
      | "session.handoff.receive"
      | "session.turn.update"
      | "session.prompt"
      | "session.runtime_request.respond"
      | "session.compact"
      | "session.cancel"
      | "session.strategy.update"
      | "session.settle"
      | "session.reopen"
      | "session.delete"
      | "session.rename",
    clientActionId: string | undefined,
    parseCached: (cached: unknown) => T,
    execute: () => Promise<T>,
  ): Promise<T> {
    if (clientActionId === undefined) {
      return execute();
    }

    // Creation reserves the action before the harness is ready. Concurrent callers
    // must wait for its final result, never return the partial receipt.
    const key = `${action}:${clientActionId}`;
    const inFlight = this.inFlightClientActions.get(key);
    if (inFlight !== undefined) {
      return inFlight as Promise<T>;
    }

    const cached = this.store.getCachedClientAction(clientActionId, action);
    if (cached !== null) {
      return Promise.resolve(parseCached(cached));
    }

    const promise = execute().finally(() => {
      if (this.inFlightClientActions.get(key) === promise) {
        this.inFlightClientActions.delete(key);
      }
    });
    this.inFlightClientActions.set(key, promise);
    return promise;
  }

  private wireAdapterCallbacks(sessionId: string): {
    readonly onProcessExit: (error: Error) => void;
    readonly onPermissionRequest: HarnessPermissionHandler;
    readonly onModelConfigUpdate: (update: HarnessSessionModelConfigState) => void;
  } {
    const permissionHandler = this.onPermissionRequest;
    return {
      onProcessExit: (err) => {
        this.handleUnexpectedProcessExit(sessionId, err);
      },
      onPermissionRequest: (req: HarnessPermissionRequest) => {
        const active = this.activeDrafts.get(sessionId);
        const turnId = active?.turnId ?? this.store.getActiveTurn(sessionId)?.turnId ?? "";
        if (permissionHandler !== undefined) {
          return permissionHandler(sessionId, turnId, req);
        }
        return this.handleHarnessRuntimeRequest(sessionId, turnId, req);
      },
      onModelConfigUpdate: (update) => {
        this.handleAdapterModelConfigUpdate(sessionId, update);
      },
    };
  }

  private handleAdapterModelConfigUpdate(
    sessionId: string,
    update: HarnessSessionModelConfigState,
  ): void {
    const session = this.store.getSession(sessionId);
    if (session === undefined) {
      return;
    }

    const nextModel = update.model ?? session.model;
    const nextThinking =
      update.availableThinkingLevels !== undefined && update.availableThinkingLevels.length === 0
        ? null
        : update.thinkingLevel !== undefined
          ? update.thinkingLevel
          : (session.thinkingLevel ?? null);
    const nextLevels = update.availableThinkingLevels;

    if (nextModel !== undefined && nextLevels !== undefined) {
      this.harnessCatalog?.recordDynamicModelThinkingOptions(
        session.harnessId,
        nextModel,
        nextLevels,
        nextThinking ?? undefined,
      );
    }

    // Restoring a queued snapshot must not overwrite a newer selection.
    const active = this.store.getActiveTurn(sessionId);
    if (
      active &&
      (active.model !== session.model || active.thinkingLevel !== session.thinkingLevel)
    )
      return;

    const sameModel = (nextModel ?? undefined) === session.model;
    const sameThinking = (nextThinking ?? undefined) === session.thinkingLevel;
    const sameLevels =
      nextLevels === undefined ||
      JSON.stringify(nextLevels) === JSON.stringify(session.availableThinkingLevels ?? []);
    if (sameModel && sameThinking && sameLevels) {
      return;
    }

    const updated = this.store.updateSession(
      sessionId,
      {
        ...(nextModel !== undefined ? { model: nextModel } : {}),
        thinkingLevel: nextThinking,
        ...(nextLevels !== undefined ? { availableThinkingLevels: nextLevels } : {}),
      },
      { emitMachineEvent: true },
    );
    if (updated.machineEvent !== undefined) {
      this.onMachineEvent(updated.machineEvent);
    }
  }

  private resolveDefaultRuntimeMode(
    harnessId: HarnessId,
    adapter: HarnessAdapter,
    origin: SessionOrigin,
    projectId: string,
    requestedMode: RuntimeMode | undefined,
    inheritedMode?: RuntimeMode,
  ): RuntimeMode {
    if (requestedMode !== undefined) {
      return requestedMode;
    }
    const effectiveCeiling = this.getEffectiveRuntimeModeCeiling(origin, projectId);
    const caps =
      this.harnessCatalog?.getEntry(harnessId)?.capabilities ?? adapter.getDefaultCapabilities();
    const fallbackCandidate = inheritedMode ?? "approval-required";
    let candidate: RuntimeMode = fallbackCandidate;
    if (adapter.supportsStrategy?.(caps, fallbackCandidate, "default") === false) {
      const supported = caps.supportedRuntimeModes;
      if (supported !== undefined && supported.length > 0) {
        candidate =
          [...supported].sort((a, b) => runtimeModeRank(a) - runtimeModeRank(b))[0] ?? "auto";
      } else {
        candidate = "auto";
      }
    }
    return minRuntimeMode(candidate, effectiveCeiling);
  }

  private assertRuntimeModeSwitchAllowed(
    session: Pick<CodingSession, "harnessId" | "runtimeMode" | "capabilities">,
    requestedRuntimeMode: RuntimeMode | undefined,
  ): void {
    if (requestedRuntimeMode === undefined || requestedRuntimeMode === session.runtimeMode) {
      return;
    }
    const adapter = this.getAdapterOrThrow(session.harnessId);
    const canSwitch =
      session.capabilities.canSwitchRuntimeMode ??
      this.harnessCatalog?.getEntry(session.harnessId)?.capabilities.canSwitchRuntimeMode ??
      adapter.getDefaultCapabilities().canSwitchRuntimeMode;
    if (canSwitch === false) {
      throw new KotoTransportError(
        createKotoError(
          "invalid_request",
          session.harnessId === "cursor"
            ? "Grok Build 暂不支持中途切换执行权限，请交接或新建会话"
            : "当前智能体暂不支持中途切换执行权限，请交接或新建会话",
          false,
        ),
      );
    }
  }

  private assertSupportedStrategy(
    session: Pick<CodingSession, "harnessId" | "capabilities">,
    runtime: RuntimeMode,
    interaction: CodingSession["interactionMode"],
  ) {
    if (
      interaction === "plan" &&
      !(
        session.harnessId === "codex" ||
        session.harnessId === "claude" ||
        (session.harnessId === "antigravity" &&
          session.capabilities.availableModes?.includes("plan"))
      )
    )
      throw new KotoTransportError(
        createKotoError("invalid_request", "当前智能体不支持计划模式", false),
      );
    const adapter = this.getAdapterOrThrow(session.harnessId);
    const caps = session.capabilities.availableModes
      ? session.capabilities
      : (this.harnessCatalog?.getEntry(session.harnessId)?.capabilities ?? session.capabilities);
    if (adapter.supportsStrategy?.(caps, runtime, interaction) === false) {
      throw new KotoTransportError(
        createKotoError(
          "invalid_request",
          session.harnessId === "cursor"
            ? "当前设备或项目的权限上限低于自动执行，无法使用 Grok Build"
            : "当前版本不支持所选权限或交互模式，请更换选项或升级后重试",
          false,
        ),
      );
    }
  }

  private assertHarnessEnabled(harnessId: HarnessId): void {
    if (this.harnessCatalog !== undefined && !this.harnessCatalog.isHarnessEnabled(harnessId)) {
      throw new KotoTransportError(
        createKotoError(
          "invalid_request",
          `Harness "${harnessId}" is disabled in machine configuration`,
          false,
          { harnessId, reason: "harness_disabled" },
        ),
      );
    }
  }

  private persistOpenedSessionHandle(
    sessionId: string,
    harnessId: HarnessId,
    handle: {
      readonly harnessSessionId: string;
      readonly capabilities: CodingSession["capabilities"];
      readonly model?: string;
      readonly thinkingLevel?: string;
      readonly availableThinkingLevels?: readonly NonNullable<
        CodingSession["availableThinkingLevels"]
      >[number][];
    },
    requestedModel: string | undefined,
    requestedThinkingLevel: string | undefined,
    initialThinkingLevels:
      | readonly NonNullable<CodingSession["availableThinkingLevels"]>[number][]
      | undefined,
    nativeFork = false,
  ) {
    const resolvedModel = handle.model ?? requestedModel;
    const resolvedThinkingLevel =
      handle.availableThinkingLevels !== undefined && handle.availableThinkingLevels.length === 0
        ? null
        : (handle.thinkingLevel ?? requestedThinkingLevel ?? null);
    const resolvedThinkingLevels =
      handle.availableThinkingLevels ??
      (resolvedModel !== undefined
        ? this.harnessCatalog?.resolveSessionModelDefaults(harnessId, resolvedModel)
            .availableThinkingLevels
        : initialThinkingLevels);

    if (resolvedModel !== undefined && handle.availableThinkingLevels !== undefined) {
      this.harnessCatalog?.recordDynamicModelThinkingOptions(
        harnessId,
        resolvedModel,
        handle.availableThinkingLevels,
        resolvedThinkingLevel ?? undefined,
      );
    }

    return this.store.updateSession(
      sessionId,
      {
        nativeFork,
        harnessSessionId: handle.harnessSessionId,
        capabilities: handle.capabilities,
        harnessLoaded: true,
        ...(resolvedModel !== undefined ? { model: resolvedModel } : {}),
        thinkingLevel: resolvedThinkingLevel,
        ...(resolvedThinkingLevels !== undefined
          ? { availableThinkingLevels: resolvedThinkingLevels }
          : {}),
      },
      { emitMachineEvent: true },
    );
  }

  private async rollbackCreatedWorktree(
    worktreeId: string | undefined,
    deleteBranch: boolean,
    excludeSessionId: string,
  ): Promise<void> {
    if (worktreeId === undefined || this.worktrees === undefined) {
      return;
    }
    try {
      await this.worktrees.removeWorktree(
        {
          worktreeId,
          force: true,
          deleteBranch,
        },
        undefined,
        { excludeSessionId },
      );
    } catch {
      // Best-effort rollback of newly created worktree
    }
  }

  private getAdapterOrThrow(harnessId: HarnessId): HarnessAdapter {
    const adapter = this.adapters.get(harnessId);
    if (adapter === undefined) {
      throw new KotoTransportError(
        createKotoError("not_found", `Harness adapter "${harnessId}" is not available`, false, {
          harnessId,
        }),
      );
    }
    return adapter;
  }

  private async resolveSessionWorkspace(options: {
    readonly project: {
      readonly projectId: string;
      readonly rootPath: string;
      readonly defaultBranch?: string | undefined;
    };
    readonly worktreeId?: string;
    readonly createWorktree?: SessionCreateParams["createWorktree"];
    readonly inheritWorktreeId?: string;
    readonly prompt?: string;
    readonly title?: string;
  }): Promise<{
    readonly cwd: string;
    readonly worktreeId?: string;
    readonly worktreePath?: string;
    readonly branch?: string;
    readonly createdWorktreeId?: string;
    readonly createdWorktreeBranchWasNew?: boolean;
  }> {
    const { project } = options;

    if (options.worktreeId !== undefined) {
      const wt = this.store.getWorktree(options.worktreeId);
      if (wt === undefined || wt.status !== "active") {
        throw new KotoTransportError(
          createKotoError(
            "not_found",
            `Managed Worktree "${options.worktreeId}" not found`,
            false,
            {
              worktreeId: options.worktreeId,
            },
          ),
        );
      }
      if (wt.projectId !== project.projectId) {
        throw new KotoTransportError(
          createKotoError(
            "invalid_request",
            `Managed Worktree "${options.worktreeId}" does not belong to Project "${project.projectId}"`,
            false,
            { worktreeId: options.worktreeId, projectId: project.projectId },
          ),
        );
      }
      if (!existsSync(wt.path)) {
        throw new KotoTransportError(
          createKotoError(
            "not_found",
            `Managed Worktree directory does not exist on disk: ${wt.path}`,
            false,
            { worktreeId: wt.worktreeId, path: wt.path },
          ),
        );
      }
      return {
        cwd: wt.path,
        worktreeId: wt.worktreeId,
        worktreePath: wt.path,
        branch: wt.branch,
      };
    }

    if (options.createWorktree !== undefined) {
      if (this.worktrees === undefined) {
        throw new KotoTransportError(
          createKotoError("internal_error", "Worktree manager is not initialized", true),
        );
      }
      const explicitBranch = options.createWorktree.branch?.trim();
      let resolvedBranch = explicitBranch && explicitBranch.length > 0 ? explicitBranch : undefined;
      let resolvedCreateBranch = options.createWorktree.createBranch;
      if (resolvedBranch === undefined) {
        if (options.createWorktree.createBranch === false) {
          throw new KotoTransportError(
            createKotoError(
              "invalid_request",
              "Branch name is required when checking out an existing branch into a new Worktree",
              false,
            ),
          );
        }
        resolvedBranch = generateAutoWorktreeBranch({
          ...(options.prompt !== undefined ? { prompt: options.prompt } : {}),
          ...(options.title !== undefined ? { title: options.title } : {}),
        });
        resolvedCreateBranch = true;
      }

      const { result: createdWt, createdBranch } = await this.worktrees.createWorktreeWithMeta({
        projectId: project.projectId,
        branch: resolvedBranch,
        ...(resolvedCreateBranch !== undefined ? { createBranch: resolvedCreateBranch } : {}),
        ...(options.createWorktree.baseBranch !== undefined
          ? { baseBranch: options.createWorktree.baseBranch }
          : {}),
        ...(options.createWorktree.slug !== undefined ? { slug: options.createWorktree.slug } : {}),
        ...(options.createWorktree.runSetupCommand !== undefined
          ? { runSetupCommand: options.createWorktree.runSetupCommand }
          : {}),
      });
      return {
        cwd: createdWt.worktree.path,
        worktreeId: createdWt.worktree.worktreeId,
        worktreePath: createdWt.worktree.path,
        branch: createdWt.worktree.branch,
        createdWorktreeId: createdWt.worktree.worktreeId,
        createdWorktreeBranchWasNew: createdBranch !== undefined,
      };
    }

    if (options.inheritWorktreeId !== undefined) {
      const inheritedWt = this.store.getWorktree(options.inheritWorktreeId);
      if (
        inheritedWt !== undefined &&
        inheritedWt.status === "active" &&
        existsSync(inheritedWt.path)
      ) {
        return {
          cwd: inheritedWt.path,
          worktreeId: inheritedWt.worktreeId,
          worktreePath: inheritedWt.path,
          branch: inheritedWt.branch,
        };
      }
    }

    const branch =
      (await this.worktrees?.getCurrentBranch(project.rootPath)) ?? project.defaultBranch;
    return {
      cwd: project.rootPath,
      ...(branch !== undefined ? { branch } : {}),
    };
  }

  getSessionCreation(clientActionId: string): SessionCreationGetResult {
    // The session row can be visible while the adapter is still starting.
    if (this.inFlightClientActions.has(`session.create:${clientActionId}`)) {
      return { pending: true };
    }
    return this.store.getSessionCreation(clientActionId);
  }

  async createSession(
    params: SessionCreateParams,
    clientActionId?: string,
  ): Promise<SessionCreateResult> {
    if (params.sideChat) clientActionId = sideChatActionId(params.sideChat);
    const deleted = clientActionId && this.store.deletedCreation(clientActionId);
    if (deleted) {
      throw new KotoTransportError(
        createKotoError("conflict", "Session already deleted", false, {
          deleted: true,
          firstTurnAccepted: deleted.firstTurnAccepted === true,
        }),
      );
    }
    const result = await this.runWithClientActionIdempotency(
      "session.create",
      clientActionId,
      (cached) => sessionCreateResultSchema.parse(cached),
      () => this.executeCreateSession(params, clientActionId),
    );
    if (
      result.session.projectId !== params.projectId ||
      result.session.sideChat?.draftId !== params.sideChat?.draftId ||
      result.session.sideChat?.parentSessionId !== params.sideChat?.parentSessionId
    ) {
      throw new KotoTransportError(
        createKotoError("conflict", "Creation belongs to another project", false),
      );
    }
    if ((params.prompt !== undefined || (params.attachmentIds?.length ?? 0) > 0) && !result.turn) {
      throw new KotoTransportError(
        createKotoError("conflict", "Session exists without a confirmed first turn", false, {
          sessionId: result.session.sessionId,
          firstTurnAccepted: false,
        }),
      );
    }
    return result;
  }

  private async executeCreateSession(
    params: SessionCreateParams,
    clientActionId?: string,
  ): Promise<SessionCreateResult> {
    const project = this.store.getProject(params.projectId);
    if (project === undefined) {
      throw new KotoTransportError(
        createKotoError("not_found", `Project "${params.projectId}" not found`, false, {
          projectId: params.projectId,
        }),
      );
    }

    if (params.worktreeId !== undefined && params.createWorktree !== undefined) {
      throw new KotoTransportError(
        createKotoError(
          "invalid_request",
          "Cannot specify both worktreeId and createWorktree when creating a Coding Session",
          false,
        ),
      );
    }

    if (params.draftWorkspaceId && (params.sideChat || params.createWorktree))
      throw new KotoTransportError(
        createKotoError("invalid_request", "Incompatible draft workspace", false),
      );
    const source = params.sideChat && this.store.getSession(params.sideChat.parentSessionId);
    if (params.sideChat) {
      if (
        !source ||
        source.sideChat ||
        source.projectId !== params.projectId ||
        ["settled", "archived"].includes(source.status) ||
        this.drainingSessions.has(source.sessionId) ||
        (!params.prompt?.trim() && !params.attachmentIds?.length) ||
        params.mindDispatch ||
        (params.origin && params.origin !== "user") ||
        params.handoffFromSessionId ||
        params.createWorktree ||
        params.worktreeId
      )
        throw new KotoTransportError(
          createKotoError("invalid_request", "无法从此会话发起侧聊", false),
        );
      params = {
        projectId: source.projectId,
        sideChat: params.sideChat,
        prompt: params.prompt,
        attachmentIds: params.attachmentIds,
        harnessId: source.harnessId,
        model: params.model ?? source.model,
        thinkingLevel: params.thinkingLevel ?? source.thinkingLevel,
        contextWindow:
          params.contextWindow ??
          (params.model && params.model !== source.model ? undefined : source.contextWindow),
        fastMode: params.fastMode ?? source.fastMode ?? false,
        runtimeMode: this.sideRuntimeMode(source),
      };
    }
    const harnessId: HarnessId = params.harnessId ?? this.defaultHarnessId;
    this.assertHarnessEnabled(harnessId);
    const adapter = this.getAdapterOrThrow(harnessId);
    const interactionMode: InteractionMode = source?.interactionMode ?? "default";
    const origin: SessionOrigin = params.origin ?? "user";
    const runtimeMode: RuntimeMode = this.resolveDefaultRuntimeMode(
      harnessId,
      adapter,
      origin,
      project.projectId,
      params.runtimeMode,
    );
    this.assertRuntimeModeAllowed(runtimeMode, origin, project.projectId);
    this.assertSupportedStrategy(
      { harnessId, capabilities: adapter.getDefaultCapabilities() },
      runtimeMode,
      interactionMode,
    );

    const modelDefaults = this.harnessCatalog?.resolveSessionModelDefaults(
      harnessId,
      params.model,
      params.thinkingLevel,
    );
    const requestedModel = params.model ?? modelDefaults?.model;
    const fastMode = this.resolveFastMode(harnessId, requestedModel, params.fastMode);
    const requestedThinkingLevel = params.thinkingLevel ?? modelDefaults?.thinkingLevel;
    const initialThinkingLevels = modelDefaults?.availableThinkingLevels;
    const contextWindow = this.resolveContextWindow(
      harnessId,
      requestedModel,
      params.contextWindow,
      requestedThinkingLevel,
      fastMode,
    );

    const {
      cwd: sessionCwd,
      worktreeId,
      worktreePath,
      branch,
      createdWorktreeId,
      createdWorktreeBranchWasNew,
    } = source
      ? {
          cwd: source.cwd,
          worktreeId: source.worktreeId,
          worktreePath: source.worktreePath,
          branch: source.branch,
          createdWorktreeId: undefined,
          createdWorktreeBranchWasNew: undefined,
        }
      : await this.resolveSessionWorkspace({
          project,
          ...(params.worktreeId !== undefined ? { worktreeId: params.worktreeId } : {}),
          ...(params.createWorktree !== undefined ? { createWorktree: params.createWorktree } : {}),
          ...(params.prompt !== undefined ? { prompt: params.prompt } : {}),
          ...(params.title !== undefined ? { title: params.title } : {}),
        });

    const explicitTitle = params.title?.trim();
    const autoTitle =
      explicitTitle === undefined || explicitTitle.length === 0
        ? params.prompt !== undefined
          ? firstQuestionTitle(params.prompt)
          : undefined
        : undefined;
    const title =
      explicitTitle !== undefined && explicitTitle.length > 0
        ? explicitTitle
        : (autoTitle ?? formatDefaultSessionTitle(project.name, harnessId));
    const initialCapabilities = adapter.getDefaultCapabilities();

    const sourceMindSessionId =
      params.sourceMindSessionId ?? params.mindDispatch?.sourceMindSessionId;
    const sourceDispatchProposalId =
      params.sourceDispatchProposalId ?? params.mindDispatch?.sourceDispatchProposalId;

    const withFirstTurn = params.prompt !== undefined || (params.attachmentIds?.length ?? 0) > 0;
    const snapshot = source && this.getSessionSnapshot(source.sessionId, -1);
    const reservation = params.draftWorkspaceId;
    if (reservation) {
      const draft = this.store.draftWorkspace(reservation);
      if (
        !draft ||
        draft.projectId !== project.projectId ||
        draft.cwd !== sessionCwd ||
        draft.worktreeId !== worktreeId ||
        this.store.getSession(reservation) ||
        params.sideChat
      )
        throw new KotoTransportError(createKotoError("conflict", "Draft workspace changed", false));
    }
    const created = this.store.createSession({
      ...(reservation ? { sessionId: reservation } : {}),
      ...(snapshot && params.sideChat
        ? {
            sideChat: { ...params.sideChat, forkSeq: snapshot.sessionSeq, context: "limited" },
            inheritedContext: JSON.stringify({
              history: snapshot.recentEvents
                .filter((e) =>
                  [
                    "session.user_message",
                    "session.assistant_message",
                    "session.tool_call",
                    "session.tool_call.updated",
                  ].includes(e.event),
                )
                .map(({ event, payload }) => ({ event, payload })),
              current: snapshot.draftSnapshot?.text,
              tools: snapshot.draftSnapshot?.toolCalls,
            }),
          }
        : {}),
      projectId: project.projectId,
      harnessId,
      title,
      awaitingTitle: !explicitTitle && !params.handoffFromSessionId,
      cwd: sessionCwd,
      ...(worktreeId !== undefined ? { worktreeId } : {}),
      ...(worktreePath !== undefined ? { worktreePath } : {}),
      ...(branch !== undefined ? { branch } : {}),
      runtimeMode,
      interactionMode,
      ...(requestedModel !== undefined ? { model: requestedModel } : {}),
      fastMode,
      contextWindow,
      ...(requestedThinkingLevel !== undefined ? { thinkingLevel: requestedThinkingLevel } : {}),
      ...(initialThinkingLevels !== undefined
        ? { availableThinkingLevels: initialThinkingLevels }
        : {}),
      origin,
      ...(sourceMindSessionId !== undefined ? { sourceMindSessionId } : {}),
      ...(sourceDispatchProposalId !== undefined ? { sourceDispatchProposalId } : {}),
      ...(params.handoffFromSessionId !== undefined
        ? { handoffFromSessionId: params.handoffFromSessionId }
        : {}),
      capabilities: initialCapabilities,
      harnessLoaded: false,
      // Reserve the creation id with the session. A rejected first turn must not
      // allow another session to be created when the same action is retried.
      ...(withFirstTurn && clientActionId !== undefined ? { clientActionId } : {}),
    });

    if (created.event !== undefined) {
      this.onMachineEvent(created.event);
    }

    let session = created.session;
    let machineSeq = created.machineSeq;

    // Eagerly initialize the underlying harness session (session/new)
    try {
      const openInput = {
        contextWindow,
        ...(await this.runtimeContext(session)),
        sessionId: session.sessionId,
        cwd: session.cwd,
        runtimeMode: session.runtimeMode,
        interactionMode: session.interactionMode,
        ...(requestedModel !== undefined ? { model: requestedModel } : {}),
        ...(requestedThinkingLevel !== undefined ? { thinkingLevel: requestedThinkingLevel } : {}),
        ...this.wireAdapterCallbacks(session.sessionId),
      };
      const fork =
        source?.harnessSessionId && adapter.forkSession
          ? await adapter.forkSession(openInput, source.harnessSessionId).catch(() => undefined)
          : undefined;
      const handle = fork ?? (await adapter.createSession(openInput));
      if (
        source?.harnessSessionId === handle.harnessSessionId ||
        !this.store.getSession(session.sessionId)
      ) {
        await adapter.unloadSession(session.sessionId);
        throw Error("侧聊无法使用独立会话");
      }
      const updated = this.persistOpenedSessionHandle(
        session.sessionId,
        harnessId,
        handle,
        requestedModel,
        requestedThinkingLevel,
        initialThinkingLevels,
        !!fork,
      );
      session = updated.session;
      if (params.contextWindow)
        this.harnessCatalog?.rememberContextWindow(harnessId, requestedModel, contextWindow);
      if (updated.machineEvent !== undefined) {
        machineSeq = updated.machineEvent.seq;
        this.onMachineEvent(updated.machineEvent);
      }
    } catch (err) {
      this.mcp.revoke(session.sessionId);
      const windowFailure =
        contextWindow !== "default" &&
        isWindowRejection(err instanceof Error ? err.message : String(err));
      if (windowFailure && !params.contextWindow)
        this.harnessCatalog?.rememberContextWindow(harnessId, requestedModel, "default");
      const failedUpdate = this.store.updateSession(
        session.sessionId,
        {
          status: "failed",
          ...(windowFailure ? { contextWindow: "default" } : {}),
          harnessLoaded: false,
        },
        { emitMachineEvent: true },
      );
      if (failedUpdate.machineEvent !== undefined) {
        this.onMachineEvent(failedUpdate.machineEvent);
      }
      await this.rollbackCreatedWorktree(
        createdWorktreeId,
        createdWorktreeBranchWasNew === true,
        session.sessionId,
      );
      throw new KotoTransportError(
        createKotoError(
          "internal_error",
          `Failed to start harness "${harnessId}": ${err instanceof Error ? err.message : String(err)}`,
          true,
          { sessionId: session.sessionId, harnessId, firstTurnAccepted: false },
        ),
      );
    }

    let initialTurn: SessionTurn | undefined;
    let sessionSeq = session.sessionSeq;

    if (withFirstTurn) {
      const promptRes = await this.executePromptSession(
        {
          sessionId: session.sessionId,
          prompt: params.prompt ?? "",
          ...(params.attachmentIds !== undefined ? { attachmentIds: params.attachmentIds } : {}),
          runtimeMode,
          interactionMode,
        },
        clientActionId,
        "session.create",
      ).catch((error: unknown) => {
        this.scheduleIdleUnload(session.sessionId);
        if (!(error instanceof KotoTransportError)) throw error;
        throw new KotoTransportError(
          {
            ...error.kotoError,
            details: { ...error.details, sessionId: session.sessionId, firstTurnAccepted: false },
          },
          { cause: error },
        );
      });
      initialTurn = promptRes.turn;
      sessionSeq = promptRes.sessionSeq;
      session = this.store.getSession(session.sessionId) ?? session;
      machineSeq = this.store.getLatestSeq();
    } else {
      this.scheduleIdleUnload(session.sessionId);
    }

    const result = sessionCreateResultSchema.parse({
      session,
      ...(initialTurn !== undefined ? { turn: initialTurn } : {}),
      epochId: this.store.getEpochId(),
      machineSeq,
      sessionSeq,
    });

    if (clientActionId !== undefined) {
      this.store.saveClientAction(clientActionId, "session.create", result);
    }

    return result;
  }

  private async resolveHandoffPreparation(params: {
    sourceSessionId: string;
    targetProjectId?: string | undefined;
    targetHarnessId: HarnessId;
    worktreeId?: string | undefined;
    createWorktree?: SessionCreateParams["createWorktree"] | undefined;
    useMainWorkspace?: boolean | undefined;
  }) {
    const sourceSession = this.store.getSession(params.sourceSessionId);
    if (sourceSession === undefined) {
      throw new KotoTransportError(
        createKotoError(
          "not_found",
          `Source Coding Session "${params.sourceSessionId}" not found`,
          false,
          { sessionId: params.sourceSessionId },
        ),
      );
    }

    const targetProjectId = params.targetProjectId ?? sourceSession.projectId;
    const project = this.store.getProject(targetProjectId);
    if (project === undefined) {
      throw new KotoTransportError(
        createKotoError("not_found", `Project "${targetProjectId}" not found`, false, {
          projectId: targetProjectId,
        }),
      );
    }

    if (params.worktreeId !== undefined && params.createWorktree !== undefined) {
      throw new KotoTransportError(
        createKotoError(
          "invalid_request",
          "Cannot specify both worktreeId and createWorktree when handing off a Coding Session",
          false,
        ),
      );
    }

    if (
      params.useMainWorkspace === true &&
      (params.worktreeId !== undefined || params.createWorktree !== undefined)
    ) {
      throw new KotoTransportError(
        createKotoError(
          "invalid_request",
          "Cannot specify useMainWorkspace together with worktreeId or createWorktree",
          false,
        ),
      );
    }

    this.assertHarnessEnabled(params.targetHarnessId);

    const inheritWorktreeId =
      params.useMainWorkspace !== true &&
      project.projectId === sourceSession.projectId &&
      sourceSession.worktreeId !== undefined
        ? sourceSession.worktreeId
        : undefined;

    const sourceEvents = this.store.getRecentSessionEvents(sourceSession.sessionId, 200);
    const workspaceSummary =
      this.worktrees !== undefined
        ? await this.worktrees.inspectWorkspaceSummary(sourceSession.cwd)
        : {
            cwd: sourceSession.cwd,
            ...(sourceSession.branch !== undefined ? { branch: sourceSession.branch } : {}),
            isGitRepository: false,
            isDirty: false,
            changedFilesCount: 0,
          };

    return { sourceSession, project, inheritWorktreeId, sourceEvents, workspaceSummary };
  }

  async previewHandoffSession(
    params: SessionHandoffPreviewParams,
  ): Promise<SessionHandoffPreviewResult> {
    const { sourceSession, project, inheritWorktreeId, sourceEvents, workspaceSummary } =
      await this.resolveHandoffPreparation(params);
    const requestedWorktreeId = params.worktreeId ?? inheritWorktreeId;

    let targetCwd = project.rootPath;
    let targetBranch: string | undefined;
    if (params.createWorktree !== undefined) {
      targetBranch =
        params.createWorktree.branch?.trim() ||
        params.createWorktree.baseBranch?.trim() ||
        undefined;
      targetCwd = `${project.rootPath} (new worktree${targetBranch ? `: ${targetBranch}` : ""})`;
    } else if (requestedWorktreeId !== undefined) {
      const worktree = this.store.getWorktree(requestedWorktreeId);
      if (worktree === undefined || worktree.projectId !== project.projectId) {
        throw new KotoTransportError(
          createKotoError("not_found", `Worktree "${requestedWorktreeId}" not found`, false, {
            worktreeId: requestedWorktreeId,
          }),
        );
      }
      targetCwd = worktree.path;
      targetBranch = worktree.branch;
    } else if (project.projectId === sourceSession.projectId && !sourceSession.worktreeId) {
      targetBranch = sourceSession.branch;
    }

    const brief = buildHandoffBrief({
      sourceSession,
      sourceEvents,
      workspace: {
        ...workspaceSummary,
        sourceMachineOnline: true,
        workspaceVerified: true,
      },
      targetHarnessId: params.targetHarnessId,
      targetCwd,
      ...(targetBranch !== undefined ? { targetBranch } : {}),
      sourceMachineId: sourceSession.machineId,
      targetMachineId: sourceSession.machineId,
      ...(params.note !== undefined ? { note: params.note } : {}),
    });

    return sessionHandoffPreviewResultSchema.parse({
      brief,
      epochId: this.store.getEpochId(),
    });
  }

  async handoffSession(
    params: SessionHandoffParams,
    clientActionId?: string,
  ): Promise<SessionHandoffResult> {
    return this.runWithClientActionIdempotency(
      "session.handoff",
      clientActionId,
      (cached) => sessionHandoffResultSchema.parse(cached),
      () => this.executeHandoffSession(params, clientActionId),
    );
  }

  private async executeHandoffSession(
    params: SessionHandoffParams,
    clientActionId?: string,
  ): Promise<SessionHandoffResult> {
    const { sourceSession, project, inheritWorktreeId, sourceEvents, workspaceSummary } =
      await this.resolveHandoffPreparation(params);

    const targetHarnessId: HarnessId = params.targetHarnessId;
    const adapter = this.getAdapterOrThrow(targetHarnessId);
    const origin: SessionOrigin = params.origin ?? "handoff";
    const runtimeMode: RuntimeMode = this.resolveDefaultRuntimeMode(
      targetHarnessId,
      adapter,
      origin,
      project.projectId,
      params.runtimeMode,
      sourceSession.runtimeMode,
    );
    this.assertRuntimeModeAllowed(runtimeMode, origin, project.projectId);
    const interactionMode: InteractionMode = "default";
    this.assertSupportedStrategy(
      { harnessId: targetHarnessId, capabilities: adapter.getDefaultCapabilities() },
      runtimeMode,
      interactionMode,
    );
    const handoffModelDefaults = this.harnessCatalog?.resolveSessionModelDefaults(
      targetHarnessId,
      params.model,
      params.thinkingLevel,
    );
    const requestedModel = params.model ?? handoffModelDefaults?.model;
    const requestedThinkingLevel = params.thinkingLevel ?? handoffModelDefaults?.thinkingLevel;
    const initialThinkingLevels = handoffModelDefaults?.availableThinkingLevels;

    const {
      cwd: sessionCwd,
      worktreeId,
      worktreePath,
      branch,
      createdWorktreeId,
      createdWorktreeBranchWasNew,
    } = await this.resolveSessionWorkspace({
      project,
      ...(params.worktreeId !== undefined ? { worktreeId: params.worktreeId } : {}),
      ...(params.createWorktree !== undefined ? { createWorktree: params.createWorktree } : {}),
      ...(inheritWorktreeId !== undefined ? { inheritWorktreeId } : {}),
      ...(params.title !== undefined ? { title: params.title } : {}),
    });

    const brief = buildHandoffBrief({
      sourceSession,
      sourceEvents,
      workspace: {
        ...workspaceSummary,
        sourceMachineOnline: true,
        workspaceVerified: true,
      },
      targetHarnessId,
      targetCwd: sessionCwd,
      ...(branch !== undefined ? { targetBranch: branch } : {}),
      sourceMachineId: sourceSession.machineId,
      targetMachineId: sourceSession.machineId,
      ...(params.note !== undefined ? { note: params.note } : {}),
    });

    const handoffSource: HandoffSourceSummary = {
      sessionId: sourceSession.sessionId,
      machineId: sourceSession.machineId,
      harnessId: sourceSession.harnessId,
      title: sourceSession.title,
      projectId: sourceSession.projectId,
      ...(sourceSession.branch !== undefined ? { branch: sourceSession.branch } : {}),
      ...(sourceSession.worktreeId !== undefined ? { worktreeId: sourceSession.worktreeId } : {}),
    };

    const title = params.title?.trim() || `${sourceSession.title} → ${targetHarnessId}`;
    const initialCapabilities = adapter.getDefaultCapabilities();

    const handoffSourceMindSessionId =
      params.sourceMindSessionId ?? params.mindDispatch?.sourceMindSessionId;
    const handoffSourceDispatchProposalId =
      params.sourceDispatchProposalId ?? params.mindDispatch?.sourceDispatchProposalId;

    const created = this.store.createSession({
      projectId: project.projectId,
      harnessId: targetHarnessId,
      title,
      cwd: sessionCwd,
      ...(worktreeId !== undefined ? { worktreeId } : {}),
      ...(worktreePath !== undefined ? { worktreePath } : {}),
      ...(branch !== undefined ? { branch } : {}),
      runtimeMode,
      interactionMode,
      ...(requestedModel !== undefined ? { model: requestedModel } : {}),
      ...(requestedThinkingLevel !== undefined ? { thinkingLevel: requestedThinkingLevel } : {}),
      ...(initialThinkingLevels !== undefined
        ? { availableThinkingLevels: initialThinkingLevels }
        : {}),
      origin,
      ...(handoffSourceMindSessionId !== undefined
        ? { sourceMindSessionId: handoffSourceMindSessionId }
        : {}),
      ...(handoffSourceDispatchProposalId !== undefined
        ? { sourceDispatchProposalId: handoffSourceDispatchProposalId }
        : {}),
      handoffFromSessionId: sourceSession.sessionId,
      handoffSource,
      capabilities: initialCapabilities,
      harnessLoaded: false,
    });

    if (created.event !== undefined) {
      this.onMachineEvent(created.event);
    }

    let session = created.session;
    let machineSeq = created.machineSeq;

    try {
      const handle = await adapter.createSession({
        ...(await this.runtimeContext(session)),
        sessionId: session.sessionId,
        cwd: session.cwd,
        runtimeMode: session.runtimeMode,
        interactionMode: session.interactionMode,
        ...(requestedModel !== undefined ? { model: requestedModel } : {}),
        ...(requestedThinkingLevel !== undefined ? { thinkingLevel: requestedThinkingLevel } : {}),
        ...this.wireAdapterCallbacks(session.sessionId),
      });

      const updated = this.persistOpenedSessionHandle(
        session.sessionId,
        targetHarnessId,
        handle,
        requestedModel,
        requestedThinkingLevel,
        initialThinkingLevels,
      );
      session = updated.session;
      if (updated.machineEvent !== undefined) {
        machineSeq = updated.machineEvent.seq;
        this.onMachineEvent(updated.machineEvent);
      }
    } catch (err) {
      this.mcp.revoke(session.sessionId);
      const failedUpdate = this.store.updateSession(
        session.sessionId,
        {
          status: "failed",
          harnessLoaded: false,
        },
        { emitMachineEvent: true },
      );
      if (failedUpdate.machineEvent !== undefined) {
        this.onMachineEvent(failedUpdate.machineEvent);
      }
      await this.rollbackCreatedWorktree(
        createdWorktreeId,
        createdWorktreeBranchWasNew === true,
        session.sessionId,
      );
      throw new KotoTransportError(
        createKotoError(
          "internal_error",
          `Failed to start harness "${targetHarnessId}" for handoff: ${err instanceof Error ? err.message : String(err)}`,
          true,
          { sessionId: session.sessionId, harnessId: targetHarnessId },
        ),
      );
    }

    const handoffEvent = this.store.appendSessionEvent(
      session.sessionId,
      "session.handoff.received",
      {
        sessionId: session.sessionId,
        brief: brief as unknown as JsonObject,
      },
      clientActionId !== undefined ? { clientActionId } : undefined,
    );
    this.onSessionEvent(session.sessionId, handoffEvent);

    let initialTurn: SessionTurn | undefined;
    let sessionSeq = handoffEvent.seq;
    session = this.store.getSession(session.sessionId) ?? session;
    machineSeq = this.store.getLatestSeq();

    // Persist clientActionId idempotency record immediately after the session + handoff event commit,
    // before kicking off the optional initial turn. If promptSession throws, retrying with the same
    // clientActionId replays this committed session instead of creating a duplicate session/worktree.
    const baseResult = sessionHandoffResultSchema.parse({
      session,
      brief,
      epochId: this.store.getEpochId(),
      machineSeq,
      sessionSeq,
    });

    if (clientActionId !== undefined) {
      this.store.saveClientAction(clientActionId, "session.handoff", baseResult);
    }

    if (params.autoStartTurn !== false) {
      try {
        const promptRes = await this.promptSession({
          sessionId: session.sessionId,
          prompt: brief.renderedPrompt,
          runtimeMode,
          interactionMode,
        });
        initialTurn = promptRes.turn;
        sessionSeq = promptRes.sessionSeq;
        session = this.store.getSession(session.sessionId) ?? session;
        machineSeq = this.store.getLatestSeq();
      } catch (err) {
        this.scheduleIdleUnload(session.sessionId);
        throw err;
      }
    } else {
      this.scheduleIdleUnload(session.sessionId);
    }

    const result = sessionHandoffResultSchema.parse({
      session,
      brief,
      ...(initialTurn !== undefined ? { turn: initialTurn } : {}),
      epochId: this.store.getEpochId(),
      machineSeq,
      sessionSeq,
    });

    if (clientActionId !== undefined && initialTurn !== undefined) {
      this.store.saveClientAction(clientActionId, "session.handoff", result);
    }

    return result;
  }

  async receiveCrossMachineHandoff(
    params: SessionHandoffReceiveParams,
    clientActionId?: string,
  ): Promise<SessionHandoffResult> {
    return this.runWithClientActionIdempotency(
      "session.handoff.receive",
      clientActionId,
      (cached) => sessionHandoffResultSchema.parse(cached),
      () => this.executeReceiveCrossMachineHandoff(params, clientActionId),
    );
  }

  private async executeReceiveCrossMachineHandoff(
    params: SessionHandoffReceiveParams,
    clientActionId?: string,
  ): Promise<SessionHandoffResult> {
    const project = this.store.getProject(params.targetProjectId);
    if (project === undefined) {
      throw new KotoTransportError(
        createKotoError("not_found", `Project "${params.targetProjectId}" not found`, false, {
          projectId: params.targetProjectId,
        }),
      );
    }

    if (params.worktreeId !== undefined && params.createWorktree !== undefined) {
      throw new KotoTransportError(
        createKotoError(
          "invalid_request",
          "Cannot specify both worktreeId and createWorktree when receiving a cross-Machine Handoff",
          false,
        ),
      );
    }

    if (
      params.useMainWorkspace === true &&
      (params.worktreeId !== undefined || params.createWorktree !== undefined)
    ) {
      throw new KotoTransportError(
        createKotoError(
          "invalid_request",
          "Cannot specify useMainWorkspace together with worktreeId or createWorktree",
          false,
        ),
      );
    }

    const targetHarnessId: HarnessId = params.targetHarnessId;
    this.assertHarnessEnabled(targetHarnessId);
    const adapter = this.getAdapterOrThrow(targetHarnessId);
    const origin: SessionOrigin = params.origin ?? "handoff";
    const runtimeMode: RuntimeMode = this.resolveDefaultRuntimeMode(
      targetHarnessId,
      adapter,
      origin,
      project.projectId,
      params.runtimeMode,
    );
    this.assertRuntimeModeAllowed(runtimeMode, origin, project.projectId);
    const interactionMode: InteractionMode = "default";
    this.assertSupportedStrategy(
      { harnessId: targetHarnessId, capabilities: adapter.getDefaultCapabilities() },
      runtimeMode,
      interactionMode,
    );
    const handoffModelDefaults = this.harnessCatalog?.resolveSessionModelDefaults(
      targetHarnessId,
      params.model,
      params.thinkingLevel,
    );
    const requestedModel = params.model ?? handoffModelDefaults?.model;
    const requestedThinkingLevel = params.thinkingLevel ?? handoffModelDefaults?.thinkingLevel;
    const initialThinkingLevels = handoffModelDefaults?.availableThinkingLevels;

    const {
      cwd: sessionCwd,
      worktreeId,
      worktreePath,
      branch,
      createdWorktreeId,
      createdWorktreeBranchWasNew,
    } = await this.resolveSessionWorkspace({
      project,
      ...(params.worktreeId !== undefined ? { worktreeId: params.worktreeId } : {}),
      ...(params.createWorktree !== undefined ? { createWorktree: params.createWorktree } : {}),
      ...(params.title !== undefined ? { title: params.title } : {}),
    });

    const brief: HandoffBrief = handoffBriefSchema.parse({
      ...params.brief,
      targetMachineId: params.brief.targetMachineId ?? project.machineId,
    });

    const title = params.title?.trim() || `${params.handoffSource.title} → ${targetHarnessId}`;
    const initialCapabilities = adapter.getDefaultCapabilities();

    const receiveSourceMindSessionId =
      params.sourceMindSessionId ?? params.mindDispatch?.sourceMindSessionId;
    const receiveSourceDispatchProposalId =
      params.sourceDispatchProposalId ?? params.mindDispatch?.sourceDispatchProposalId;

    const created = this.store.createSession({
      projectId: project.projectId,
      harnessId: targetHarnessId,
      title,
      cwd: sessionCwd,
      ...(worktreeId !== undefined ? { worktreeId } : {}),
      ...(worktreePath !== undefined ? { worktreePath } : {}),
      ...(branch !== undefined ? { branch } : {}),
      runtimeMode,
      interactionMode,
      ...(requestedModel !== undefined ? { model: requestedModel } : {}),
      ...(requestedThinkingLevel !== undefined ? { thinkingLevel: requestedThinkingLevel } : {}),
      ...(initialThinkingLevels !== undefined
        ? { availableThinkingLevels: initialThinkingLevels }
        : {}),
      origin,
      ...(receiveSourceMindSessionId !== undefined
        ? { sourceMindSessionId: receiveSourceMindSessionId }
        : {}),
      ...(receiveSourceDispatchProposalId !== undefined
        ? { sourceDispatchProposalId: receiveSourceDispatchProposalId }
        : {}),
      handoffFromSessionId: params.handoffSource.sessionId,
      handoffSource: params.handoffSource,
      capabilities: initialCapabilities,
      harnessLoaded: false,
    });

    if (created.event !== undefined) {
      this.onMachineEvent(created.event);
    }

    let session = created.session;
    let machineSeq = created.machineSeq;

    try {
      const handle = await adapter.createSession({
        ...(await this.runtimeContext(session)),
        sessionId: session.sessionId,
        cwd: session.cwd,
        runtimeMode: session.runtimeMode,
        interactionMode: session.interactionMode,
        ...(requestedModel !== undefined ? { model: requestedModel } : {}),
        ...(requestedThinkingLevel !== undefined ? { thinkingLevel: requestedThinkingLevel } : {}),
        ...this.wireAdapterCallbacks(session.sessionId),
      });

      const updated = this.persistOpenedSessionHandle(
        session.sessionId,
        targetHarnessId,
        handle,
        requestedModel,
        requestedThinkingLevel,
        initialThinkingLevels,
      );
      session = updated.session;
      if (updated.machineEvent !== undefined) {
        machineSeq = updated.machineEvent.seq;
        this.onMachineEvent(updated.machineEvent);
      }
    } catch (err) {
      this.mcp.revoke(session.sessionId);
      const failedUpdate = this.store.updateSession(
        session.sessionId,
        {
          status: "failed",
          harnessLoaded: false,
        },
        { emitMachineEvent: true },
      );
      if (failedUpdate.machineEvent !== undefined) {
        this.onMachineEvent(failedUpdate.machineEvent);
      }
      await this.rollbackCreatedWorktree(
        createdWorktreeId,
        createdWorktreeBranchWasNew === true,
        session.sessionId,
      );
      throw new KotoTransportError(
        createKotoError(
          "internal_error",
          `Failed to start harness "${targetHarnessId}" for cross-Machine handoff: ${err instanceof Error ? err.message : String(err)}`,
          true,
          { sessionId: session.sessionId, harnessId: targetHarnessId },
        ),
      );
    }

    const handoffEvent = this.store.appendSessionEvent(
      session.sessionId,
      "session.handoff.received",
      {
        sessionId: session.sessionId,
        brief: brief as unknown as JsonObject,
      },
      clientActionId !== undefined ? { clientActionId } : undefined,
    );
    this.onSessionEvent(session.sessionId, handoffEvent);

    let initialTurn: SessionTurn | undefined;
    let sessionSeq = handoffEvent.seq;
    session = this.store.getSession(session.sessionId) ?? session;
    machineSeq = this.store.getLatestSeq();

    const baseResult = sessionHandoffResultSchema.parse({
      session,
      brief,
      epochId: this.store.getEpochId(),
      machineSeq,
      sessionSeq,
    });

    if (clientActionId !== undefined) {
      this.store.saveClientAction(clientActionId, "session.handoff.receive", baseResult);
    }

    if (params.autoStartTurn !== false) {
      try {
        const promptRes = await this.promptSession({
          sessionId: session.sessionId,
          prompt: brief.renderedPrompt,
          runtimeMode,
          interactionMode,
        });
        initialTurn = promptRes.turn;
        sessionSeq = promptRes.sessionSeq;
        session = this.store.getSession(session.sessionId) ?? session;
        machineSeq = this.store.getLatestSeq();
      } catch (err) {
        this.scheduleIdleUnload(session.sessionId);
        throw err;
      }
    } else {
      this.scheduleIdleUnload(session.sessionId);
    }

    const result = sessionHandoffResultSchema.parse({
      session,
      brief,
      ...(initialTurn !== undefined ? { turn: initialTurn } : {}),
      epochId: this.store.getEpochId(),
      machineSeq,
      sessionSeq,
    });

    if (clientActionId !== undefined && initialTurn !== undefined) {
      this.store.saveClientAction(clientActionId, "session.handoff.receive", result);
    }

    return result;
  }

  // Preserve receipt order across asynchronous attachment fetches. Only prompt
  // admission is serialized; stop, approval and unrelated sessions stay available.
  private readonly promptTails = new Map<string, Promise<SessionPromptResult>>();
  private readonly pendingPrompts = new Map<string, string>();

  getPromptReceipt(
    sessionId: string,
    clientActionId: string,
  ): { status: "pending" | "accepted" | "unknown" } {
    if (this.pendingPrompts.get(clientActionId) === sessionId) return { status: "pending" };
    const cached = this.store.getCachedClientAction(clientActionId, "session.prompt");
    const receipt = sessionPromptResultSchema.safeParse(cached);
    return {
      status: receipt.success && receipt.data.sessionId === sessionId ? "accepted" : "unknown",
    };
  }

  private admitPrompt(params: SessionPromptParams, clientActionId?: string) {
    const previous = this.promptTails.get(params.sessionId);
    const targetTurnId =
      params.deliveryMode === "steer"
        ? (params.expectedTurnId ??
          this.activeDrafts.get(params.sessionId)?.turnId ??
          this.store.getSession(params.sessionId)?.activeTurnId)
        : undefined;
    const start = () =>
      this.executePromptSession(params, clientActionId, "session.prompt", targetTurnId);
    if (clientActionId) this.pendingPrompts.set(clientActionId, params.sessionId);
    const pending = (previous ? previous.then(start, start) : start()).finally(() => {
      if (clientActionId) this.pendingPrompts.delete(clientActionId);
      if (this.promptTails.get(params.sessionId) === pending)
        this.promptTails.delete(params.sessionId);
    });
    this.promptTails.set(params.sessionId, pending);
    return pending;
  }

  async compactSession(sessionId: string, clientActionId: string) {
    return this.runWithClientActionIdempotency(
      "session.compact",
      clientActionId,
      (cached) => sessionCompactResultSchema.parse(cached),
      async () => {
        const session = this.store.getSession(sessionId);
        if (!session)
          throw new KotoTransportError(createKotoError("not_found", "找不到会话", false));
        this.assertSideAvailable(session);
        const adapter = this.getAdapterOrThrow(session.harnessId);
        if (!session.capabilities.compactContext || !adapter.compactContext) {
          throw new KotoTransportError(
            createKotoError("invalid_request", "当前智能体不支持压缩上下文", false),
          );
        }
        if (session.status === "settled" || session.status === "archived") {
          throw new KotoTransportError(createKotoError("conflict", "请先重新打开会话", false));
        }
        if (
          session.status === "running" ||
          session.status === "awaiting_approval" ||
          session.activeTurnId ||
          session.queuedTurnCount ||
          session.pendingRuntimeRequestCount ||
          this.activeDrafts.has(sessionId) ||
          this.promptTails.has(sessionId)
        ) {
          throw new KotoTransportError(
            createKotoError("conflict", "请等当前任务结束后再压缩上下文", false),
          );
        }
        // Keep admission synchronous: a compact operation may never wait behind a pending prompt.
        const outcome = this.store.enqueueSessionTurn({
          sessionId,
          clientActionId,
          action: "session.compact",
          queued: false,
          prompt: "",
          runtimeMode: session.runtimeMode,
          interactionMode: session.interactionMode,
        });
        for (const event of outcome.sessionEvents) this.onSessionEvent(sessionId, event);
        if (outcome.machineEvent) this.onMachineEvent(outcome.machineEvent);
        this.startTurnExecution(outcome.session, outcome.turn, true);
        return { accepted: true as const };
      },
    );
  }

  async promptSession(
    params: SessionPromptParams,
    clientActionId?: string,
  ): Promise<SessionPromptResult> {
    return this.runWithClientActionIdempotency(
      "session.prompt",
      clientActionId,
      (cached) => sessionPromptResultSchema.parse(cached),
      () => this.admitPrompt(params, clientActionId),
    );
  }

  private async executePromptSession(
    params: SessionPromptParams,
    clientActionId?: string,
    action: "session.create" | "session.prompt" = "session.prompt",
    targetTurnId?: string,
  ): Promise<SessionPromptResult> {
    const session = this.store.getSession(params.sessionId);
    if (session === undefined) {
      throw new KotoTransportError(
        createKotoError("not_found", `Coding Session "${params.sessionId}" not found`, false, {
          sessionId: params.sessionId,
        }),
      );
    }

    const strictSteer = params.deliveryMode === "steer";
    const { runtimeMode, interactionMode } = this.resolveSessionModes(session, params.runtimeMode);
    this.assertSupportedStrategy(session, runtimeMode, interactionMode);
    this.assertRuntimeModeAllowed(
      runtimeMode,
      params.mindDispatch !== undefined ? "mind" : session.origin,
      session.projectId,
    );

    if (
      !strictSteer &&
      ((params.model !== undefined && params.model !== session.model) ||
        (params.thinkingLevel !== undefined && params.thinkingLevel !== session.thinkingLevel))
    ) {
      await this.updateSessionStrategy({
        sessionId: session.sessionId,
        ...(params.model !== undefined ? { model: params.model } : {}),
        ...(params.thinkingLevel !== undefined ? { thinkingLevel: params.thinkingLevel } : {}),
      });
    }
    const latestAfterModelSync = this.store.getSession(session.sessionId) ?? session;
    const effectiveModel = params.model ?? latestAfterModelSync.model;
    const effectiveThinkingLevel = params.thinkingLevel ?? latestAfterModelSync.thinkingLevel;

    const attachmentIds = params.attachmentIds ?? [];
    if (params.prompt.trim().length === 0 && attachmentIds.length === 0) {
      throw new KotoTransportError(
        createKotoError(
          "invalid_request",
          "Prompt text or at least one attachment is required",
          false,
        ),
      );
    }

    let resolvedFiles: ResolvedTurnAttachment[] = [];
    let resolvedAttachmentsMeta: AttachmentMetadata[] | undefined;
    if (attachmentIds.length > 0 && !strictSteer) {
      if (this.attachments === undefined) {
        throw new KotoTransportError(
          createKotoError("invalid_request", "Attachments are not enabled on this machine", false),
        );
      }
      resolvedAttachmentsMeta = await this.attachments.resolveMetadataForTurn(attachmentIds);
    }

    const activeDraft = this.activeDrafts.get(session.sessionId);
    const hasActiveTurn = activeDraft !== undefined || session.activeTurnId !== undefined;

    const adapter = this.getAdapterOrThrow(session.harnessId);

    // Automatic delivery keeps the existing next-turn strategy and attachment rules.
    if (
      action === "session.prompt" &&
      params.deliveryMode !== "queue" &&
      hasActiveTurn &&
      (strictSteer || attachmentIds.length === 0) &&
      !activeDraft?.manualCompaction &&
      session.capabilities.steerTurn &&
      adapter.steerTurn !== undefined
    ) {
      if (activeDraft !== undefined) {
        await activeDraft.dispatchReady;
      }
      let latestSession = this.store.getSession(session.sessionId);
      let activeTurn = this.store.getActiveTurn(session.sessionId);
      let draftStillActive =
        activeDraft === undefined || this.activeDrafts.get(session.sessionId) === activeDraft;

      const canSteerActiveTurn = () =>
        draftStillActive &&
        activeTurn !== undefined &&
        (strictSteer
          ? activeTurn.turnId === targetTurnId
          : activeTurn.runtimeMode === runtimeMode &&
            activeTurn.interactionMode === interactionMode &&
            activeTurn.model === effectiveModel &&
            (activeTurn.contextWindow ?? "default") ===
              (latestAfterModelSync.contextWindow ?? "default") &&
            !!activeTurn.fastMode === !!latestAfterModelSync.fastMode &&
            activeTurn.thinkingLevel === effectiveThinkingLevel) &&
        latestSession?.harnessSessionId !== undefined;

      if (canSteerActiveTurn()) {
        if (strictSteer && attachmentIds.length > 0) {
          if (this.attachments === undefined) {
            throw new KotoTransportError(
              createKotoError(
                "invalid_request",
                "Attachments are not enabled on this machine",
                false,
              ),
            );
          }
          resolvedFiles = await this.resolveSteerAttachmentsBounded(attachmentIds);
          resolvedAttachmentsMeta = resolvedFiles.map((r) => r.metadata);
          // Re-verify the target turn is still active after awaiting attachment download.
          latestSession = this.store.getSession(session.sessionId);
          activeTurn = this.store.getActiveTurn(session.sessionId);
          draftStillActive =
            activeDraft === undefined || this.activeDrafts.get(session.sessionId) === activeDraft;
        }
      }

      if (canSteerActiveTurn() && activeTurn !== undefined && latestSession?.harnessSessionId) {
        if (params.mindDispatch) this.delegatedSessions.add(session.sessionId);
        this.assertRuntimeModeAllowed(
          activeTurn.runtimeMode,
          params.mindDispatch ? "mind" : session.origin,
          session.projectId,
        );
        const input = harnessPrompt(params.prompt, resolvedFiles.map(harnessAttachment));
        await adapter.steerTurn(
          session.sessionId,
          latestSession.harnessSessionId,
          input.prompt,
          input.attachments,
        );
        const steeredEv = this.store.appendSessionEvent(
          session.sessionId,
          "session.user_message",
          {
            sessionId: session.sessionId,
            turnId: activeTurn.turnId,
            text: params.prompt,
            ...(resolvedAttachmentsMeta
              ? { attachments: resolvedAttachmentsMeta as unknown as JsonObject["attachments"] }
              : {}),
            steered: true,
            ...(clientActionId !== undefined ? { clientActionId } : {}),
          },
          { ...(clientActionId !== undefined ? { clientActionId } : {}) },
        );
        this.onSessionEvent(session.sessionId, steeredEv);

        const result = sessionPromptResultSchema.parse({
          sessionId: session.sessionId,
          turn: activeTurn,
          queued: false,
          steered: true,
          epochId: this.store.getEpochId(),
          sessionSeq: steeredEv.seq,
        });
        if (clientActionId !== undefined) {
          this.store.saveClientAction(clientActionId, "session.prompt", result);
        }
        return result;
      }
    }

    if (strictSteer) {
      throw new KotoTransportError(
        createKotoError("conflict", "Cannot steer the requested turn", false),
      );
    }

    const latestSessionAfterWait = this.store.getSession(session.sessionId);
    const shouldQueue =
      this.activeDrafts.has(session.sessionId) ||
      latestSessionAfterWait?.activeTurnId !== undefined;

    const outcome = this.store.enqueueSessionTurn({
      sessionId: session.sessionId,
      prompt: params.prompt,
      ...(resolvedAttachmentsMeta !== undefined ? { attachments: resolvedAttachmentsMeta } : {}),
      runtimeMode,
      interactionMode,
      ...(effectiveModel !== undefined ? { model: effectiveModel } : {}),
      contextWindow: latestAfterModelSync.contextWindow ?? "default",
      fastMode: latestAfterModelSync.fastMode ?? false,
      ...(effectiveThinkingLevel !== undefined ? { thinkingLevel: effectiveThinkingLevel } : {}),
      queued: shouldQueue,
      ...(clientActionId !== undefined ? { clientActionId, action } : {}),
    });

    if (outcome.deduplicated) {
      return sessionPromptResultSchema.parse({
        sessionId: outcome.session.sessionId,
        turn: outcome.turn,
        queued: outcome.queued,
        epochId: outcome.epochId,
        sessionSeq: outcome.sessionSeq,
      });
    }

    if (outcome.claimedTitle && outcome.session.origin === "user")
      this.startTitleGeneration(outcome.session, expandSelections(params.prompt));
    if (params.mindDispatch) this.dispatchedTurns.add(outcome.turn.turnId);
    for (const ev of outcome.sessionEvents) {
      this.onSessionEvent(session.sessionId, ev);
    }
    if (outcome.machineEvent !== undefined) {
      this.onMachineEvent(outcome.machineEvent);
    }

    if (!outcome.queued) {
      this.startTurnExecution(outcome.session, outcome.turn);
    }

    return sessionPromptResultSchema.parse({
      sessionId: outcome.session.sessionId,
      turn: outcome.turn,
      queued: outcome.queued,
      epochId: outcome.epochId,
      sessionSeq: outcome.sessionSeq,
    });
  }

  async updateQueuedTurn(
    params: SessionTurnUpdateParams,
    clientActionId?: string,
  ): Promise<SessionTurnUpdateResult> {
    return this.runWithClientActionIdempotency(
      "session.turn.update",
      clientActionId,
      (cached) => sessionTurnUpdateResultSchema.parse(cached),
      async () => {
        const session = this.store.getSession(params.sessionId);
        if (session === undefined) {
          throw new KotoTransportError(
            createKotoError("not_found", `Coding Session "${params.sessionId}" not found`, false, {
              sessionId: params.sessionId,
            }),
          );
        }
        const { turn, sessionEvent } = this.store.updateQueuedTurnPrompt({
          sessionId: params.sessionId,
          turnId: params.turnId,
          prompt: params.prompt,
          ...(clientActionId !== undefined ? { clientActionId } : {}),
        });
        this.onSessionEvent(params.sessionId, sessionEvent);
        const result = sessionTurnUpdateResultSchema.parse({
          sessionId: params.sessionId,
          turn,
          epochId: this.store.getEpochId(),
          sessionSeq: sessionEvent.seq,
        });
        if (clientActionId !== undefined) {
          this.store.saveClientAction(clientActionId, "session.turn.update", result);
        }
        return result;
      },
    );
  }

  async cancelSession(
    params: SessionCancelParams,
    clientActionId?: string,
  ): Promise<SessionCancelResult> {
    return this.runWithClientActionIdempotency(
      "session.cancel",
      clientActionId,
      (cached) => sessionCancelResultSchema.parse(cached),
      () => this.executeCancelSession(params, clientActionId),
    );
  }

  private async executeCancelSession(
    params: SessionCancelParams,
    clientActionId?: string,
  ): Promise<SessionCancelResult> {
    const session = this.store.getSession(params.sessionId);
    if (session === undefined) {
      throw new KotoTransportError(
        createKotoError("not_found", `Coding Session "${params.sessionId}" not found`, false, {
          sessionId: params.sessionId,
        }),
      );
    }

    // Case 1: Explicitly cancelling a queued turn
    if (params.turnId !== undefined && params.turnId !== session.activeTurnId) {
      const targetTurn = this.store.getTurn(params.turnId);
      if (
        targetTurn !== undefined &&
        targetTurn.sessionId === session.sessionId &&
        targetTurn.status === "queued"
      ) {
        const nowIso = new Date().toISOString();
        this.dispatchedTurns.delete(targetTurn.turnId);
        this.store.updateTurn(targetTurn.turnId, {
          status: "cancelled",
          stopReason: "cancelled",
          completedAt: nowIso,
        });
        const cancelEv = this.store.appendSessionEvent(
          session.sessionId,
          "session.turn.cancelled",
          {
            sessionId: session.sessionId,
            turnId: targetTurn.turnId,
            status: "cancelled",
            stopReason: "cancelled",
            completedAt: nowIso,
          },
          { ...(clientActionId !== undefined ? { clientActionId } : {}) },
        );
        this.onSessionEvent(session.sessionId, cancelEv);

        const remainingQueued = this.store.listQueuedTurns(session.sessionId).length;
        const updated = this.store.updateSession(
          session.sessionId,
          { queuedTurnCount: remainingQueued },
          { emitMachineEvent: true },
        );
        if (updated.machineEvent !== undefined) {
          this.onMachineEvent(updated.machineEvent);
        }

        const res = sessionCancelResultSchema.parse({
          sessionId: session.sessionId,
          turnId: targetTurn.turnId,
          cancelled: true,
          epochId: this.store.getEpochId(),
          sessionSeq: cancelEv.seq,
        });
        if (clientActionId !== undefined) {
          this.store.saveClientAction(clientActionId, "session.cancel", res);
        }
        return res;
      }
    }

    // A queued message may have started while a mobile cancellation was in flight.
    if (params.reason === "queued_only") {
      throw new KotoTransportError(createKotoError("conflict", "消息已不在队列中", false));
    }

    // Case 2: Force-cancel all queued turns if params.force === true (Level 1 single-session force interrupt / Panic Stop)
    const cancelReason = params.reason ?? (params.force ? "force_interrupted" : "turn_cancelled");
    let cancelledAnyQueued = false;
    if (params.force === true && params.turnId === undefined) {
      const queuedTurns = this.store.listQueuedTurns(session.sessionId);
      if (queuedTurns.length > 0) {
        const nowIso = new Date().toISOString();
        for (const qt of queuedTurns) {
          this.dispatchedTurns.delete(qt.turnId);
          this.store.updateTurn(qt.turnId, {
            status: "cancelled",
            stopReason: cancelReason,
            completedAt: nowIso,
          });
          const cancelEv = this.store.appendSessionEvent(
            session.sessionId,
            "session.turn.cancelled",
            {
              sessionId: session.sessionId,
              turnId: qt.turnId,
              status: "cancelled",
              stopReason: cancelReason,
              completedAt: nowIso,
            },
            { ...(clientActionId !== undefined ? { clientActionId } : {}) },
          );
          this.onSessionEvent(session.sessionId, cancelEv);
        }
        cancelledAnyQueued = true;
        const updated = this.store.updateSession(
          session.sessionId,
          { queuedTurnCount: 0 },
          { emitMachineEvent: true },
        );
        if (updated.machineEvent !== undefined) {
          this.onMachineEvent(updated.machineEvent);
        }
      }
    }

    // Case 3: Cancel the active running turn
    const draft = this.activeDrafts.get(session.sessionId);
    const activeTurnId = draft?.turnId ?? session.activeTurnId;
    // An explicit turn may have finished while the cancellation was in flight.
    // Never let a late request fall through to whichever turn happens to be active.
    if (
      activeTurnId === undefined ||
      (params.turnId !== undefined && params.turnId !== activeTurnId)
    ) {
      if (params.force === true && params.turnId === undefined) {
        this.cancelPendingRuntimeRequests(session.sessionId, cancelReason);
      }
      const res = sessionCancelResultSchema.parse({
        sessionId: session.sessionId,
        cancelled: cancelledAnyQueued,
        epochId: this.store.getEpochId(),
        sessionSeq: this.store.getLatestSessionSeq(session.sessionId),
      });
      if (clientActionId !== undefined) {
        this.store.saveClientAction(clientActionId, "session.cancel", res);
      }
      return res;
    }

    if (draft !== undefined) {
      draft.cancelled = true;
    }

    // Cancel any pending Runtime Requests so the suspended Harness unblocks cleanly
    this.cancelPendingRuntimeRequests(session.sessionId, cancelReason);

    const adapter = this.adapters.get(session.harnessId);
    if (adapter !== undefined && session.harnessSessionId !== undefined) {
      await adapter.cancel(session.sessionId, session.harnessSessionId);
    }

    const res = sessionCancelResultSchema.parse({
      sessionId: session.sessionId,
      turnId: activeTurnId,
      cancelled: true,
      epochId: this.store.getEpochId(),
      sessionSeq: this.store.getLatestSessionSeq(session.sessionId),
    });
    if (clientActionId !== undefined) {
      this.store.saveClientAction(clientActionId, "session.cancel", res);
    }
    return res;
  }

  /**
   * Immediately interrupts ALL active `origin: "mind"` Coding Sessions on this Machine
   * (active turns, queued turns, and pending Runtime Requests) while STRICTLY preserving
   * human (`origin !== "mind"`) active sessions (ADR-0005 / #53 Panic Stop).
   */
  async interruptMindActiveSessions(reason: string): Promise<{
    readonly interruptedSessionIds: string[];
    readonly skippedHumanSessionIds: string[];
  }> {
    const sessions = this.store.listSessions();
    const interruptedSessionIds: string[] = [];
    const skippedHumanSessionIds: string[] = [];

    const cancelPromises: Array<Promise<void>> = [];

    for (const session of sessions) {
      const isActive =
        session.activeTurnId !== undefined ||
        session.status === "running" ||
        session.status === "awaiting_approval" ||
        session.queuedTurnCount > 0 ||
        session.pendingRuntimeRequestCount > 0 ||
        this.activeDrafts.has(session.sessionId);

      if (!isActive) {
        continue;
      }

      if (session.origin !== "mind") {
        skippedHumanSessionIds.push(session.sessionId);
        continue;
      }

      interruptedSessionIds.push(session.sessionId);
      cancelPromises.push(
        this.cancelSession({
          sessionId: session.sessionId,
          force: true,
          reason,
        }).then(
          () => undefined,
          () => undefined,
        ),
      );
    }

    await Promise.allSettled(cancelPromises);
    return { interruptedSessionIds, skippedHumanSessionIds };
  }

  private resolveContextWindow(
    harnessId: HarnessId,
    model: string | undefined,
    requested: string | undefined,
    effort: string | undefined,
    fast: boolean,
  ): string {
    const info = this.harnessCatalog?.getEntry(harnessId)?.models.find((m) => m.id === model);
    const value = requested ?? info?.preferredContextWindow ?? "default";
    if (!info?.contextWindows?.length && value === "default") return value;
    const option = info?.contextWindows?.find((w) => w.value === value);
    if (
      !option ||
      (option.combinations &&
        !option.combinations.some(
          (c) =>
            (c.fast === undefined || c.fast === fast) &&
            (!c.effort || c.effort === (effort ?? info?.defaultThinkingLevel)),
        ))
    ) {
      throw new KotoTransportError(
        createKotoError("invalid_request", "当前模型配置不支持所选上下文长度，请重新选择。", false),
      );
    }
    return value;
  }

  private resolveFastMode(
    harnessId: HarnessId,
    model: string | undefined,
    requested?: boolean,
    previous = false,
  ): boolean {
    if (!(requested ?? previous)) return false;
    const supported = this.harnessCatalog
      ?.getEntry(harnessId)
      ?.models.some((entry) => entry.id === model && entry.supportsFastMode);
    if (requested && !supported) {
      throw new KotoTransportError(
        createKotoError("invalid_request", "当前模型不支持快速模式，请关闭后重试。", false),
      );
    }
    return !!supported;
  }

  async updateSessionStrategy(
    params: SessionStrategyUpdateParams,
    clientActionId?: string,
  ): Promise<SessionStrategyUpdateResult> {
    return this.runWithClientActionIdempotency(
      "session.strategy.update",
      clientActionId,
      (cached) => sessionStrategyUpdateResultSchema.parse(cached),
      async () => {
        const session = this.store.getSession(params.sessionId);
        if (session === undefined) {
          throw new KotoTransportError(
            createKotoError("not_found", `Coding Session "${params.sessionId}" not found`, false, {
              sessionId: params.sessionId,
            }),
          );
        }

        const { runtimeMode: nextRuntimeMode, interactionMode: nextInteractionMode } =
          this.resolveSessionModes(session, params.runtimeMode);
        this.assertRuntimeModeAllowed(nextRuntimeMode, session.origin, session.projectId);
        this.assertSupportedStrategy(session, nextRuntimeMode, nextInteractionMode);

        let nextModel: string | undefined = params.model ?? session.model;
        const requestedFastMode = this.resolveFastMode(
          session.harnessId,
          nextModel,
          params.fastMode,
          session.fastMode,
        );
        let nextThinkingLevel: string | null =
          params.thinkingLevel !== undefined
            ? params.thinkingLevel
            : (session.thinkingLevel ?? null);
        let nextAvailableThinkingLevels = session.availableThinkingLevels;

        const modelOrThinkingChanged =
          (params.model !== undefined && params.model !== session.model) ||
          (params.thinkingLevel !== undefined && params.thinkingLevel !== session.thinkingLevel);

        if (modelOrThinkingChanged) {
          const canApplyLive =
            session.activeTurnId === undefined && !this.activeDrafts.has(session.sessionId);
          const adapter = this.getAdapterOrThrow(session.harnessId);
          let adapterUpdated: HarnessSessionModelConfigState | undefined;
          if (
            canApplyLive &&
            adapter.isSessionLoaded(session.sessionId) &&
            session.harnessSessionId !== undefined &&
            adapter.updateSessionConfig !== undefined
          ) {
            adapterUpdated = await adapter.updateSessionConfig({
              sessionId: session.sessionId,
              harnessSessionId: session.harnessSessionId,
              ...(params.model !== undefined ? { model: params.model } : {}),
              ...(params.thinkingLevel !== undefined
                ? { thinkingLevel: params.thinkingLevel }
                : {}),
            });
          }

          nextModel = adapterUpdated?.model ?? nextModel;
          if (adapterUpdated?.availableThinkingLevels !== undefined) {
            nextAvailableThinkingLevels = [...adapterUpdated.availableThinkingLevels];
            nextThinkingLevel =
              adapterUpdated.availableThinkingLevels.length === 0
                ? null
                : (adapterUpdated.thinkingLevel ?? nextThinkingLevel);
            if (nextModel !== undefined) {
              this.harnessCatalog?.recordDynamicModelThinkingOptions(
                session.harnessId,
                nextModel,
                adapterUpdated.availableThinkingLevels,
                nextThinkingLevel ?? undefined,
              );
            }
          } else {
            const adapterThinkingBeforeClamp = adapterUpdated?.thinkingLevel ?? null;
            if (adapterUpdated?.thinkingLevel !== undefined) {
              nextThinkingLevel = adapterUpdated.thinkingLevel;
            }
            if (nextModel !== undefined) {
              const resolved = this.harnessCatalog?.resolveSessionModelDefaults(
                session.harnessId,
                nextModel,
                params.thinkingLevel,
              );
              if (resolved?.availableThinkingLevels !== undefined) {
                nextAvailableThinkingLevels = [...resolved.availableThinkingLevels];
                if (
                  params.thinkingLevel === undefined &&
                  nextThinkingLevel !== null &&
                  nextAvailableThinkingLevels.length > 0 &&
                  !nextAvailableThinkingLevels.some((opt) => opt.value === nextThinkingLevel)
                ) {
                  nextThinkingLevel =
                    resolved.thinkingLevel ?? nextAvailableThinkingLevels[0]?.value ?? null;
                } else if (nextAvailableThinkingLevels.length === 0) {
                  nextThinkingLevel = null;
                }
              }
            }
            // Propagate clamped or cleared thinkingLevel back to the live adapter so subsequent turns stay consistent
            if (
              canApplyLive &&
              adapter.isSessionLoaded(session.sessionId) &&
              session.harnessSessionId !== undefined &&
              adapter.updateSessionConfig !== undefined &&
              nextThinkingLevel !== adapterThinkingBeforeClamp
            ) {
              await adapter.updateSessionConfig({
                sessionId: session.sessionId,
                harnessSessionId: session.harnessSessionId,
                thinkingLevel: nextThinkingLevel,
              });
            }
          }
        }

        const fastMode =
          nextModel === (params.model ?? session.model)
            ? requestedFastMode
            : this.resolveFastMode(session.harnessId, nextModel, undefined, requestedFastMode);
        const contextWindow = this.resolveContextWindow(
          session.harnessId,
          nextModel,
          params.contextWindow ??
            (nextModel === session.model ? (session.contextWindow ?? "default") : undefined),
          nextThinkingLevel ?? undefined,
          fastMode,
        );
        const updated = this.store.updateSession(
          session.sessionId,
          {
            runtimeMode: nextRuntimeMode,
            interactionMode: nextInteractionMode,
            ...(nextModel !== undefined ? { model: nextModel } : {}),
            fastMode,
            contextWindow,
            thinkingLevel: nextThinkingLevel,
            ...(nextAvailableThinkingLevels !== undefined
              ? { availableThinkingLevels: nextAvailableThinkingLevels }
              : {}),
          },
          { emitMachineEvent: true },
        );

        if (params.contextWindow)
          this.harnessCatalog?.rememberContextWindow(session.harnessId, nextModel, contextWindow);
        const strategyEv = this.store.appendSessionEvent(
          session.sessionId,
          "session.strategy.updated",
          {
            sessionId: session.sessionId,
            runtimeMode: nextRuntimeMode,
            interactionMode: nextInteractionMode,
            ...(nextModel !== undefined ? { model: nextModel } : {}),
            fastMode,
            contextWindow,
            ...(nextThinkingLevel !== null ? { thinkingLevel: nextThinkingLevel } : {}),
            ...(nextAvailableThinkingLevels !== undefined
              ? {
                  availableThinkingLevels:
                    nextAvailableThinkingLevels as unknown as JsonObject["availableThinkingLevels"],
                }
              : {}),
          },
          { ...(clientActionId !== undefined ? { clientActionId } : {}) },
        );
        this.onSessionEvent(session.sessionId, strategyEv);

        if (updated.machineEvent !== undefined) {
          this.onMachineEvent(updated.machineEvent);
        }

        const refreshedSession = this.store.getSession(session.sessionId) ?? updated.session;
        const result = sessionStrategyUpdateResultSchema.parse({
          session: refreshedSession,
          epochId: this.store.getEpochId(),
          machineSeq: this.store.getLatestSeq(),
          sessionSeq: strategyEv.seq,
        });
        if (clientActionId !== undefined) {
          this.store.saveClientAction(clientActionId, "session.strategy.update", result);
        }
        return result;
      },
    );
  }

  // Fence terminal creation until the final session state has been published.
  private readonly drainingSessions = new Set<string>();

  isDrainingSession(sessionId: string): boolean {
    return this.drainingSessions.has(sessionId);
  }

  private async withSessionDrain<T>(sessionId: string, operation: () => Promise<T>): Promise<T> {
    if (this.drainingSessions.has(sessionId)) {
      throw new KotoTransportError(createKotoError("conflict", "会话正在关闭", true));
    }
    this.drainingSessions.add(sessionId);
    try {
      return await operation();
    } finally {
      this.drainingSessions.delete(sessionId);
    }
  }

  private sideChats(session: CodingSession) {
    return session.sideChat
      ? []
      : this.store
          .listSessions(session.projectId)
          .filter((s) => s.sideChat?.parentSessionId === session.sessionId);
  }

  private sideRuntimeMode(parent: CodingSession) {
    return minRuntimeMode(
      parent.runtimeMode,
      this.getEffectiveRuntimeModeCeiling(parent.origin, parent.projectId),
    );
  }

  private resolveSessionModes(session: CodingSession, requested?: RuntimeMode) {
    const parent = this.assertSideAvailable(session);
    const runtimeMode = parent ? this.sideRuntimeMode(parent) : (requested ?? session.runtimeMode);
    this.assertRuntimeModeSwitchAllowed(session, runtimeMode);
    return { runtimeMode, interactionMode: parent?.interactionMode ?? "default" };
  }

  private assertSideAvailable(session: CodingSession) {
    const parent = session.sideChat && this.store.getSession(session.sideChat.parentSessionId);
    if (
      this.drainingSessions.has(session.sessionId) ||
      (session.sideChat &&
        (!parent ||
          this.drainingSessions.has(parent.sessionId) ||
          parent.status === "settled" ||
          parent.status === "archived"))
    )
      throw new KotoTransportError(createKotoError("conflict", "会话已完成或正在关闭", false));
    return parent;
  }

  async settleSession(
    params: SessionSettleParams,
    clientActionId?: string,
  ): Promise<SessionSettleResult> {
    return this.runWithClientActionIdempotency(
      "session.settle",
      clientActionId,
      (cached) => sessionSettleResultSchema.parse(cached),
      () =>
        this.withSessionDrain(params.sessionId, () =>
          this.executeSettleSession(params, clientActionId),
        ),
    );
  }

  private async executeSettleSession(
    params: SessionSettleParams,
    clientActionId?: string,
  ): Promise<SessionSettleResult> {
    const session = this.store.getSession(params.sessionId);
    if (session === undefined) {
      throw new KotoTransportError(
        createKotoError("not_found", `Coding Session "${params.sessionId}" not found`, false, {
          sessionId: params.sessionId,
        }),
      );
    }

    const branches = this.sideChats(session);
    for (const member of [session, ...branches]) this.assertSettleable(member);
    for (const branch of branches) this.settleIdle(branch);
    return this.settleIdle(session, clientActionId);
  }

  private assertSettleable(session: CodingSession) {
    const pendingRequests = this.store.listRuntimeRequests({
      sessionId: session.sessionId,
      status: "pending",
    });
    if (
      session.status === "awaiting_approval" ||
      session.pendingRuntimeRequestCount > 0 ||
      pendingRequests.length > 0
    ) {
      throw new KotoTransportError(
        createKotoError(
          "conflict",
          "Cannot settle a Coding Session with pending Runtime Requests; resolve approvals first",
          false,
          {
            reason: "pending_runtime_request",
            sessionId: session.sessionId,
            pendingRuntimeRequestCount: Math.max(
              session.pendingRuntimeRequestCount,
              pendingRequests.length,
            ),
          },
        ),
      );
    }

    const queuedTurns = this.store.listQueuedTurns(session.sessionId);
    if (
      session.status === "running" ||
      this.activeDrafts.has(session.sessionId) ||
      this.promptTails.has(session.sessionId) ||
      session.activeTurnId !== undefined ||
      session.queuedTurnCount > 0 ||
      queuedTurns.length > 0
    ) {
      throw new KotoTransportError(
        createKotoError(
          "conflict",
          "Cannot settle a running Coding Session; cancel or wait for active turns to finish first",
          false,
          {
            reason: "session_running",
            sessionId: session.sessionId,
            status: session.status,
          },
        ),
      );
    }
  }

  private settleIdle(session: CodingSession, clientActionId?: string) {
    this.clearIdleTimer(session.sessionId);
    const adapter = this.adapters.get(session.harnessId);
    const loaded = adapter?.isSessionLoaded(session.sessionId) === true;
    const changed = session.status !== "settled" || session.harnessLoaded || loaded;
    let current = session;
    if (changed) {
      const updated = this.store.updateSession(
        session.sessionId,
        { status: "settled", harnessLoaded: false },
        {
          emitMachineEvent: true,
          detachedHarness: loaded,
          mutation: { method: "session.settle", clientActionId },
        },
      );
      current = updated.session;
      if (updated.machineEvent) this.onMachineEvent(updated.machineEvent);
      if (updated.unloaded) this.onSessionEvent(session.sessionId, updated.unloaded);
    }
    this.mcp.revoke(session.sessionId);
    // Each adapter removes the captured instance before its first await. PTYs
    // similarly capture their handles now. Never look them up by id on completion.
    if (loaded) this.store.interruptRunningSubagents(session.sessionId);
    const releasing = Promise.allSettled([
      loaded ? adapter?.unloadSession(session.sessionId) : undefined,
      this.closeSessionPtys?.(session.sessionId),
    ]);
    this.releasing.add(releasing);
    void releasing.then(() => this.releasing.delete(releasing));

    const result = sessionSettleResultSchema.parse({
      session: current,
      epochId: this.store.getEpochId(),
      machineSeq: this.store.getLatestSeq(),
      sessionSeq: current.sessionSeq,
    });
    if (!changed && clientActionId !== undefined) {
      this.store.saveClientAction(clientActionId, "session.settle", result);
    }
    return result;
  }

  async reopenSession(
    params: SessionReopenParams,
    clientActionId?: string,
  ): Promise<SessionReopenResult> {
    return this.runWithClientActionIdempotency(
      "session.reopen",
      clientActionId,
      (cached) => sessionReopenResultSchema.parse(cached),
      async () => {
        const session = this.store.getSession(params.sessionId);
        if (session === undefined) {
          throw new KotoTransportError(
            createKotoError("not_found", `Coding Session "${params.sessionId}" not found`, false, {
              sessionId: params.sessionId,
            }),
          );
        }

        this.assertSideAvailable(session);
        for (const side of this.sideChats(session)) {
          if (side.status === "settled" || side.status === "archived") {
            const change = this.store.updateSession(
              side.sessionId,
              { status: "idle" },
              { emitMachineEvent: true },
            );
            if (change.machineEvent) this.onMachineEvent(change.machineEvent);
          }
        }
        let current = session;
        const changed = session.status === "settled" || session.status === "archived";
        if (changed) {
          const updated = this.store.updateSession(
            session.sessionId,
            { status: "idle" },
            { emitMachineEvent: true, mutation: { method: "session.reopen", clientActionId } },
          );
          current = updated.session;
          if (updated.machineEvent !== undefined) {
            this.onMachineEvent(updated.machineEvent);
          }
        }

        const result = sessionReopenResultSchema.parse({
          session: current,
          epochId: this.store.getEpochId(),
          machineSeq: this.store.getLatestSeq(),
          sessionSeq: current.sessionSeq,
        });
        if (!changed && clientActionId !== undefined) {
          this.store.saveClientAction(clientActionId, "session.reopen", result);
        }
        return result;
      },
    );
  }

  private static readonly SUBAGENT_TITLE_MAX_CONCURRENT = 2;
  private static readonly SUBAGENT_TITLE_MAX_QUEUED = 6;
  private readonly titleRequests = new Map<string, AbortController>();
  private readonly subagentTitleActive = new Map<string, AbortController>();
  private readonly subagentTitleQueue: Array<{
    key: string;
    sessionId: string;
    threadId: string;
    question: string;
  }> = [];

  private cancelTitleGeneration(sessionId: string): void {
    this.titleRequests.get(sessionId)?.abort();
    this.titleRequests.delete(sessionId);
    this.cancelSubagentTitleGeneration(sessionId);
  }

  private cancelSubagentTitleGeneration(sessionId: string): void {
    const prefix = `${sessionId}\0`;
    for (const [key, controller] of this.subagentTitleActive.entries()) {
      if (key.startsWith(prefix)) {
        controller.abort();
        this.subagentTitleActive.delete(key);
      }
    }
    for (let i = this.subagentTitleQueue.length - 1; i >= 0; i -= 1) {
      if (this.subagentTitleQueue[i]?.sessionId === sessionId) {
        this.subagentTitleQueue.splice(i, 1);
      }
    }
  }

  private enqueueSubagentTitleGeneration(candidate: {
    sessionId: string;
    threadId: string;
    question: string;
  }): void {
    if (this.disposed) return;
    const key = `${candidate.sessionId}\0${candidate.threadId}`;
    if (
      this.subagentTitleActive.has(key) ||
      this.subagentTitleQueue.some((item) => item.key === key)
    ) {
      return;
    }
    const session = this.store.getSession(candidate.sessionId);
    if (!session) return;
    const adapter = this.adapters.get(session.harnessId);
    if (!adapter?.generateTitle) return;
    const job = { key, ...candidate };
    if (this.subagentTitleActive.size < SessionManager.SUBAGENT_TITLE_MAX_CONCURRENT) {
      this.startSubagentTitleJob(job);
      return;
    }
    if (this.subagentTitleQueue.length < SessionManager.SUBAGENT_TITLE_MAX_QUEUED) {
      this.subagentTitleQueue.push(job);
    }
  }

  private drainSubagentTitleQueue(): void {
    while (
      !this.disposed &&
      this.subagentTitleActive.size < SessionManager.SUBAGENT_TITLE_MAX_CONCURRENT &&
      this.subagentTitleQueue.length > 0
    ) {
      const next = this.subagentTitleQueue.shift();
      if (next) this.startSubagentTitleJob(next);
    }
  }

  private startSubagentTitleJob(job: {
    key: string;
    sessionId: string;
    threadId: string;
    question: string;
  }): void {
    const session = this.store.getSession(job.sessionId);
    if (!session) {
      this.drainSubagentTitleQueue();
      return;
    }
    const adapter = this.adapters.get(session.harnessId);
    if (!adapter?.generateTitle) {
      this.drainSubagentTitleQueue();
      return;
    }
    const controller = new AbortController();
    this.subagentTitleActive.set(job.key, controller);
    const models = this.harnessCatalog?.getEntry(session.harnessId)?.models ?? [];
    const lightweight = models.find(({ id }) => /mini|haiku|flash|luna/i.test(id));
    const model = lightweight?.id ?? session.model;
    void generateSessionTitle(adapter.generateTitle.bind(adapter), job.question, model, controller)
      .then((title) => {
        if (this.disposed || !title || this.subagentTitleActive.get(job.key) !== controller) return;
        if (!this.store.getSession(job.sessionId)) return;
        this.store.setSubagentAutoTitle(job.sessionId, job.threadId, title);
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          const message = error instanceof Error ? error.message : String(error);
          console.warn(
            `[koto-machine] Subagent auto title generation failed (${session.harnessId}, session=${job.sessionId}, thread=${job.threadId}): ${message}`,
          );
        }
      })
      .finally(() => {
        if (this.subagentTitleActive.get(job.key) === controller) {
          this.subagentTitleActive.delete(job.key);
        }
        this.drainSubagentTitleQueue();
      });
  }

  private startTitleGeneration(session: CodingSession, question: string): void {
    const { sessionId, harnessId } = session;
    const adapter = this.adapters.get(harnessId);
    if (!adapter?.generateTitle) return;
    const controller = new AbortController();
    this.titleRequests.set(sessionId, controller);
    const models = this.harnessCatalog?.getEntry(harnessId)?.models ?? [];
    const lightweight = models.find(({ id }) => /mini|haiku|flash|luna/i.test(id));
    const model = lightweight?.id ?? session.model;
    void generateSessionTitle(adapter.generateTitle.bind(adapter), question, model, controller)
      .then((title) => {
        if (!title || this.titleRequests.get(sessionId) !== controller) return;
        // No await between checking ownership and committing the Machine event.
        const current = this.store.getSession(sessionId);
        if (!current || current.title !== session.title || current.title === title) return;
        const updated = this.store.updateSession(sessionId, { title }, { emitMachineEvent: true });
        if (updated.machineEvent) this.onMachineEvent(updated.machineEvent);
      })
      .catch((error: unknown) => {
        // Title generation is best effort. Never fail the accepted turn.
        if (!controller.signal.aborted) {
          const message = error instanceof Error ? error.message : String(error);
          console.warn(
            `[koto-machine] Auto title generation failed (${harnessId}, session=${sessionId}): ${message}`,
          );
        }
      })
      .finally(() => {
        if (this.titleRequests.get(sessionId) === controller) this.titleRequests.delete(sessionId);
      });
  }

  async renameSession(
    params: SessionRenameParams,
    clientActionId?: string,
  ): Promise<SessionRenameResult> {
    return this.runWithClientActionIdempotency(
      "session.rename",
      clientActionId,
      (cached) => sessionRenameResultSchema.parse(cached),
      async () => {
        const trimmedTitle = params.title.trim();
        if (trimmedTitle.length === 0) {
          throw new KotoTransportError(
            createKotoError("invalid_request", "Session title must not be empty", false, {
              sessionId: params.sessionId,
            }),
          );
        }

        const existing = this.store.getSession(params.sessionId);
        if (existing === undefined) {
          throw new KotoTransportError(
            createKotoError("not_found", `Coding Session "${params.sessionId}" not found`, false, {
              sessionId: params.sessionId,
            }),
          );
        }

        this.cancelTitleGeneration(existing.sessionId);
        const updated = this.store.updateSession(
          existing.sessionId,
          { title: trimmedTitle },
          { emitMachineEvent: true, mutation: { method: "session.rename", clientActionId } },
        );
        if (updated.machineEvent !== undefined) {
          this.onMachineEvent(updated.machineEvent);
        }

        const result = sessionRenameResultSchema.parse({
          session: updated.session,
          epochId: this.store.getEpochId(),
          machineSeq: this.store.getLatestSeq(),
          sessionSeq: updated.session.sessionSeq,
        });

        return result;
      },
    );
  }

  async deleteSession(
    params: SessionDeleteParams,
    clientActionId?: string,
  ): Promise<SessionDeleteResult> {
    return this.runWithClientActionIdempotency(
      "session.delete",
      clientActionId,
      (cached) => sessionDeleteResultSchema.parse(cached),
      () =>
        this.withSessionDrain(params.sessionId, () =>
          this.executeDeleteSession(params, clientActionId),
        ),
    );
  }

  private async stopForDeletion(session: CodingSession) {
    // Force-abort any running turn, pending runtime requests, harness subprocess, and bound PTYs
    this.clearIdleTimer(session.sessionId);

    for (const [reqId, waiter] of [...this.pendingRuntimeRequests.entries()]) {
      if (waiter.sessionId === session.sessionId) {
        this.pendingRuntimeRequests.delete(reqId);
        waiter.resolve({ outcome: "cancelled" });
      }
    }

    const rulePrefix = `${session.sessionId}:`;
    for (const key of [...this.sessionApprovedRules]) {
      if (key.startsWith(rulePrefix)) {
        this.sessionApprovedRules.delete(key);
      }
    }

    const activeDraft = this.activeDrafts.get(session.sessionId);
    if (activeDraft !== undefined) {
      this.dispatchedTurns.delete(activeDraft.turnId);
      activeDraft.cancelled = true;
      activeDraft.throttler.dispose();
      this.activeDrafts.delete(session.sessionId);
      activeDraft.resolveDispatchReady();
    }

    this.delegatedSessions.delete(session.sessionId);
    this.mcp.revoke(session.sessionId);
    for (const turn of this.store.listQueuedTurns(session.sessionId))
      this.dispatchedTurns.delete(turn.turnId);
    const adapter = this.adapters.get(session.harnessId);
    if (adapter !== undefined) {
      if (activeDraft !== undefined && session.harnessSessionId !== undefined) {
        await adapter.cancel(session.sessionId, session.harnessSessionId).catch(() => {});
      }
      if (adapter.isSessionLoaded(session.sessionId)) {
        await adapter.unloadSession(session.sessionId).catch(() => {});
      }
    }

    await this.closeSessionPtys?.(session.sessionId);
  }

  private async executeDeleteSession(
    params: SessionDeleteParams,
    clientActionId?: string,
  ): Promise<SessionDeleteResult> {
    const session = this.store.getSession(params.sessionId);
    if (session === undefined) {
      throw new KotoTransportError(
        createKotoError("not_found", `Coding Session "${params.sessionId}" not found`, false, {
          sessionId: params.sessionId,
        }),
      );
    }

    const branches = this.sideChats(session);
    // Check if the session exclusively owns an active managed Git Worktree
    let exclusiveWorktreeId: string | undefined;
    if (
      params.removeWorktree === true &&
      session.worktreeId !== undefined &&
      !session.worktreeId.startsWith("external-") &&
      this.worktrees !== undefined
    ) {
      const worktree = this.store.getWorktree(session.worktreeId);
      if (worktree !== undefined && worktree.status === "active") {
        const boundSessions = this.store.listSessionsByWorktree(worktree.worktreeId);
        const otherSessions = boundSessions.filter(
          (s) =>
            s.sessionId !== session.sessionId && s.sideChat?.parentSessionId !== session.sessionId,
        );
        if (otherSessions.length === 0) {
          exclusiveWorktreeId = worktree.worktreeId;
          // Fast dirty pre-check before aborting a running session or deleting anything
          if (params.forceRemoveWorktree !== true) {
            await this.worktrees.assertWorktreeClean(worktree);
          }
        }
      }
    }

    for (const member of [...branches, session]) await this.stopForDeletion(member);
    // Reclaim exclusive managed worktree (reusing WorktreeManager dirty check & prune logic) BEFORE deleting DB rows
    let removedWorktreeId: string | undefined;
    if (exclusiveWorktreeId !== undefined && this.worktrees !== undefined) {
      await this.worktrees.removeWorktree(
        {
          worktreeId: exclusiveWorktreeId,
          force: params.forceRemoveWorktree === true,
        },
        undefined,
        { excludeSessionId: session.sessionId, excludeBranches: branches.map((b) => b.sessionId) },
      );
      removedWorktreeId = exclusiveWorktreeId;
    }

    const outcome = this.store.deleteSession({
      branches,
      sessionId: session.sessionId,
      ...(removedWorktreeId !== undefined ? { removedWorktreeId } : {}),
      ...(clientActionId !== undefined ? { clientActionId } : {}),
    });

    for (const event of outcome.branchEvents ?? []) {
      const id = String(event.payload.sessionId);
      this.cancelTitleGeneration(id);
      this.onSessionDeleted?.(id);
      this.onMachineEvent(event);
    }
    this.cancelTitleGeneration(session.sessionId);
    this.onSessionDeleted?.(session.sessionId);
    if (!outcome.deduplicated && outcome.event !== undefined) {
      this.onMachineEvent(outcome.event);
    }

    return sessionDeleteResultSchema.parse({
      sessionId: outcome.sessionId,
      deleted: true,
      worktreeRemoved: outcome.worktreeRemoved,
      ...(outcome.removedWorktreeId !== undefined
        ? { removedWorktreeId: outcome.removedWorktreeId }
        : {}),
      epochId: outcome.epochId,
      machineSeq: outcome.machineSeq,
    });
  }

  private readonly answering = new Set<string>();

  respondRuntimeRequest(params: SessionRuntimeRequestRespondParams, clientActionId?: string) {
    return this.runWithClientActionIdempotency(
      "session.runtime_request.respond",
      clientActionId,
      (cached) => sessionRuntimeRequestRespondResultSchema.parse(cached),
      async () => {
        const request = this.store.getRuntimeRequest(params.requestId);
        if (request?.status === "pending" && request.sessionId === params.sessionId) {
          const prompt = answerText(request, params);
          if (this.answering.has(request.requestId)) {
            throw new KotoTransportError(createKotoError("conflict", "正在提交回答。", true));
          }
          if (request.requestedSchema?.async === true && prompt) {
            this.answering.add(request.requestId);
            try {
              await this.promptSession({ sessionId: params.sessionId, prompt }, request.requestId);
              return this.resolveAnswer(params, clientActionId);
            } finally {
              this.answering.delete(request.requestId);
            }
          }
        }
        return this.resolveAnswer(params, clientActionId);
      },
    );
  }

  private resolveAnswer(
    params: SessionRuntimeRequestRespondParams,
    clientActionId?: string,
  ): SessionRuntimeRequestRespondResult {
    const existing = this.store.getRuntimeRequest(params.requestId);
    const selectedOptionId =
      existing !== undefined &&
      existing.sessionId === params.sessionId &&
      existing.status === "pending" &&
      existing.kind === "permission"
        ? selectOptionForDecision(existing.options, params.decision, params.selectedOptionId)
        : params.selectedOptionId;

    const outcome = this.store.resolveRuntimeRequestCas({
      sessionId: params.sessionId,
      requestId: params.requestId,
      decision: params.decision,
      ...(selectedOptionId !== undefined ? { selectedOptionId } : {}),
      ...(params.responsePayload !== undefined ? { responsePayload: params.responsePayload } : {}),
      resolutionReason: "user_decision",
      ...(clientActionId !== undefined ? { clientActionId } : {}),
    });

    if (outcome.deduplicated) {
      return outcome.result;
    }

    const waiter = this.pendingRuntimeRequests.get(params.requestId);
    this.pendingRuntimeRequests.delete(params.requestId);

    // Persist session/always approval rules only for the CAS winner
    if (outcome.request.kind === "permission" && waiter?.ruleSignature !== undefined) {
      const sessionRuleKey = buildSessionRuleKey(params.sessionId, waiter.ruleSignature);
      if (params.decision === "acceptForSession") {
        this.sessionApprovedRules.add(sessionRuleKey);
      } else if (params.decision === "acceptAlways") {
        this.sessionApprovedRules.add(sessionRuleKey);
        const session = this.store.getSession(params.sessionId);
        if (session !== undefined) {
          const alwaysRuleKey = buildAlwaysRuleKey(
            session.projectId,
            session.harnessId,
            waiter.ruleSignature,
          );
          this.store.saveAlwaysAllowRule({
            ruleKey: alwaysRuleKey,
            projectId: session.projectId,
            harnessId: session.harnessId,
            decision: "acceptAlways",
          });
        }
      }
    }

    if (outcome.sessionEvent !== undefined) {
      this.onSessionEvent(params.sessionId, outcome.sessionEvent);
    }
    if (outcome.machineEvent !== undefined) {
      this.onMachineEvent(outcome.machineEvent);
    }

    if (waiter !== undefined) {
      const harnessDecision = buildHarnessDecision(
        outcome.request,
        params.decision,
        selectedOptionId,
        params.responsePayload,
      );
      waiter.resolve(harnessDecision);
    }

    return outcome.result;
  }

  private handleHarnessRuntimeRequest(
    sessionId: string,
    turnId: string,
    req: HarnessPermissionRequest,
  ): Promise<HarnessPermissionDecision> {
    if (this.disposed) {
      return Promise.resolve({ outcome: "cancelled" });
    }

    const session = this.store.getSession(sessionId);
    if (session === undefined || req.signal?.aborted) {
      return Promise.resolve({ outcome: "cancelled" });
    }

    const kind = req.kind ?? "permission";
    const options: RuntimeRequestOption[] = req.options.map((opt) => ({
      optionId: opt.optionId,
      name: opt.name,
      kind: opt.kind,
      ...(opt.decision !== undefined ? { decision: opt.decision } : {}),
    }));

    const ruleSignature = kind === "permission" ? buildPermissionRuleSignature(req) : undefined;

    // Auto-approve if covered by prior acceptForSession or persistent acceptAlways rule
    if (kind === "permission" && ruleSignature !== undefined) {
      const sessionRuleKey = buildSessionRuleKey(sessionId, ruleSignature);
      if (this.sessionApprovedRules.has(sessionRuleKey)) {
        const optId = selectOptionForDecision(options, "acceptForSession");
        if (optId !== undefined) {
          return Promise.resolve({
            outcome: "selected",
            optionId: optId,
            decision: "acceptForSession",
          });
        }
      }
      const alwaysRuleKey = buildAlwaysRuleKey(session.projectId, session.harnessId, ruleSignature);
      if (this.store.hasAlwaysAllowRule(alwaysRuleKey)) {
        const optId = selectOptionForDecision(options, "acceptAlways");
        if (optId !== undefined) {
          return Promise.resolve({
            outcome: "selected",
            optionId: optId,
            decision: "acceptAlways",
          });
        }
      }
    }

    const origin =
      req.childThreadId ??
      (req.harnessSessionId !== session.harnessSessionId ? req.harnessSessionId : undefined);
    const child = origin ? this.store.childTitle(sessionId, origin) : undefined;
    const label = child && child !== "子会话" ? child : origin?.slice(-8);
    const source = req.childThreadId || child ? `子会话（${label}）· ` : "";
    const actionTitle = req.title ?? req.toolCall?.title ?? "Approval Required";
    const title = source + actionTitle;
    const requestId = req.asyncSourceId
      ? `async:${createHash("sha256")
          .update(JSON.stringify([sessionId, req.asyncSourceId]))
          .digest("hex")}`
      : undefined;
    if (requestId && this.store.getRuntimeRequest(requestId))
      return Promise.resolve({ outcome: "cancelled" });
    // Only adapter-owned source identity can mark a request asynchronous.
    const requestedSchema = req.requestedSchema || source ? { ...req.requestedSchema } : undefined;
    if (requestedSchema) {
      delete requestedSchema.childOrigin;
      if (source && origin && label)
        requestedSchema.childOrigin = { threadId: origin, label, actionTitle };
      if (requestId) requestedSchema.async = true;
      else delete requestedSchema.async;
    }
    const created = this.store.createRuntimeRequest({
      ...(requestId ? { requestId } : {}),
      sessionId,
      turnId: turnId || session.activeTurnId || "unknown-turn",
      kind,
      title,
      ...(req.message !== undefined ? { message: req.message } : {}),
      ...(req.toolCall !== undefined ? { toolCall: req.toolCall } : {}),
      options,
      ...(requestedSchema ? { requestedSchema } : {}),
    });

    this.onSessionEvent(sessionId, created.sessionEvent);
    this.onMachineEvent(created.machineEvent);

    if (requestId) return Promise.resolve({ outcome: "cancelled" });
    return new Promise<HarnessPermissionDecision>((resolve) => {
      const abort = () =>
        this.cancelPendingRuntimeRequests(sessionId, "call_cancelled", created.request.requestId);
      req.signal?.addEventListener("abort", abort, { once: true });
      this.pendingRuntimeRequests.set(created.request.requestId, {
        sessionId,
        request: created.request,
        ...(ruleSignature !== undefined ? { ruleSignature } : {}),
        resolve: (value) => {
          req.signal?.removeEventListener("abort", abort);
          resolve(value);
        },
      });
    });
  }

  private cancelPendingRuntimeRequests(
    sessionId: string,
    reason: string,
    requestId?: string,
  ): void {
    const outcome = this.store.cancelPendingRuntimeRequestsForSession(
      sessionId,
      reason,
      Date.now(),
      requestId,
    );
    for (const cancelled of outcome.cancelledRequests) {
      const waiter = this.pendingRuntimeRequests.get(cancelled.requestId);
      if (waiter !== undefined) {
        this.pendingRuntimeRequests.delete(cancelled.requestId);
        waiter.resolve({ outcome: "cancelled" });
      }
    }
    for (const ev of outcome.sessionEvents) {
      this.onSessionEvent(sessionId, ev);
    }
    if (outcome.machineEvent !== undefined) {
      this.onMachineEvent(outcome.machineEvent);
    }
  }

  getTurnDraftSnapshot(sessionId: string): TurnDraftSnapshotPayload | undefined {
    const draft = this.activeDrafts.get(sessionId);
    if (draft === undefined) {
      return undefined;
    }
    // Flush any pending throttled deltas so snapshot & subsequent live ephemeral chunkIndex stay monotonic
    draft.throttler.flush();
    return turnDraftSnapshotPayloadSchema.parse({
      sessionId: draft.sessionId,
      turnId: draft.turnId,
      ...(draft.generationSpeed ? { generationSpeed: draft.generationSpeed } : {}),
      messages: structuredClone(draft.messages),
      text: draft.text,
      thinking: draft.thinking,
      toolCalls: [...draft.toolCalls.values()],
      chunkIndex: draft.chunkIndex,
      updatedAt: draft.updatedAt,
    });
  }

  hasActiveTurn(sessionId: string): boolean {
    return this.activeDrafts.has(sessionId);
  }

  getSessionSnapshot(sessionId: string, recentEventLimit?: number): SessionSnapshot {
    const session = this.store.getSession(sessionId);
    if (session === undefined) {
      throw new KotoTransportError(
        createKotoError("not_found", `Coding Session "${sessionId}" not found`, false, {
          sessionId,
        }),
      );
    }
    const activeTurn = this.store.getActiveTurn(sessionId);
    const queuedTurns = this.store.listQueuedTurns(sessionId);
    const pendingRuntimeRequests = this.store.listRuntimeRequests({
      sessionId,
      status: "pending",
    });
    const recentEvents =
      recentEventLimit !== undefined
        ? this.store.getRecentSessionEvents(sessionId, recentEventLimit)
        : selectBoundedSessionEventsPage(
            this.store.getSessionEventsDesc(sessionId, SNAPSHOT_HISTORY_PAGE_POLICY.maxEvents + 1),
            SNAPSHOT_HISTORY_PAGE_POLICY,
          ).events;
    const generationSpeed = this.store.getGenerationSpeed(sessionId);
    const plan = this.store.getSessionPlan(sessionId);
    const draftSnapshot = this.getTurnDraftSnapshot(sessionId);

    return sessionSnapshotSchema.parse({
      epochId: this.store.getEpochId(),
      sessionSeq: session.sessionSeq,
      session,
      ...(activeTurn !== undefined ? { activeTurn } : {}),
      queuedTurns,
      pendingRuntimeRequests,
      recentEvents,
      ...(generationSpeed ? { generationSpeed } : {}),
      ...(plan ? { plan } : {}),
      ...(draftSnapshot !== undefined ? { draftSnapshot } : {}),
      generatedAt: new Date().toISOString(),
    });
  }

  getSessionEventsPage(params: SessionEventsPageParams): SessionEventsPageResult {
    const session = this.store.getSession(params.sessionId);
    if (session === undefined) {
      throw new KotoTransportError(
        createKotoError("not_found", `Coding Session "${params.sessionId}" not found`, false, {
          sessionId: params.sessionId,
        }),
      );
    }
    const maxEvents = Math.min(
      params.limit ?? OLDER_HISTORY_PAGE_POLICY.maxEvents,
      OLDER_HISTORY_PAGE_POLICY.maxEvents,
    );
    const policy = { ...OLDER_HISTORY_PAGE_POLICY, maxEvents };
    const descRows = this.store.getSessionEventsDesc(
      params.sessionId,
      maxEvents + 1,
      params.beforeSeq,
    );
    const page = selectBoundedSessionEventsPage(descRows, policy);
    return sessionEventsPageResultSchema.parse({
      sessionId: session.sessionId,
      epochId: this.store.getEpochId(),
      events: page.events,
      hasMore: page.hasMore,
      ...(page.oldestSeq !== undefined ? { oldestSeq: page.oldestSeq } : {}),
    });
  }

  async unloadIdleSession(sessionId: string, reason = "idle_timeout"): Promise<boolean> {
    this.clearIdleTimer(sessionId);
    if (this.activeDrafts.has(sessionId)) {
      return false;
    }
    const session = this.store.getSession(sessionId);
    if (session === undefined) {
      return false;
    }
    this.mcp.revoke(sessionId);
    const adapter = this.adapters.get(session.harnessId);
    if (adapter === undefined || !adapter.isSessionLoaded(sessionId)) {
      if (session.harnessLoaded) {
        const updated = this.store.updateSession(
          sessionId,
          { harnessLoaded: false },
          { emitMachineEvent: true },
        );
        if (updated.machineEvent !== undefined) {
          this.onMachineEvent(updated.machineEvent);
        }
      }
      return false;
    }

    await adapter.unloadSession(sessionId);
    const unloadEv = this.store.appendSessionEvent(sessionId, "session.harness.unloaded", {
      sessionId,
      harnessId: session.harnessId,
      ...(session.harnessSessionId !== undefined
        ? { harnessSessionId: session.harnessSessionId }
        : {}),
      reason,
    });
    this.onSessionEvent(sessionId, unloadEv);

    const updated = this.store.updateSession(
      sessionId,
      { harnessLoaded: false },
      { emitMachineEvent: true },
    );
    if (updated.machineEvent !== undefined) {
      this.onMachineEvent(updated.machineEvent);
    }
    return true;
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.mcp.dispose();
    for (const timer of this.idleTimers.values()) {
      clearTimeout(timer);
    }
    this.idleTimers.clear();
    for (const draft of this.activeDrafts.values()) {
      draft.throttler.dispose();
    }
    this.activeDrafts.clear();
    for (const id of this.titleRequests.keys()) this.cancelTitleGeneration(id);
    for (const controller of this.subagentTitleActive.values()) controller.abort();
    this.subagentTitleActive.clear();
    this.subagentTitleQueue.length = 0;
    this.delegatedSessions.clear();
    for (const waiter of this.pendingRuntimeRequests.values()) {
      waiter.resolve({ outcome: "cancelled" });
    }
    this.pendingRuntimeRequests.clear();
    this.sessionApprovedRules.clear();
    await Promise.allSettled([
      ...this.releasing,
      ...[...this.adapters.values()].map((adapter) => adapter.dispose()),
    ]);
  }

  private scheduleIdleUnload(sessionId: string): void {
    this.clearIdleTimer(sessionId);
    if (this.disposed || this.idleUnloadMs <= 0) {
      return;
    }
    const timer = setTimeout(() => {
      this.idleTimers.delete(sessionId);
      void this.unloadIdleSession(sessionId, "idle_timeout");
    }, this.idleUnloadMs);
    timer.unref();
    this.idleTimers.set(sessionId, timer);
  }

  private clearIdleTimer(sessionId: string): void {
    const existing = this.idleTimers.get(sessionId);
    if (existing !== undefined) {
      clearTimeout(existing);
      this.idleTimers.delete(sessionId);
    }
  }

  private startTurnExecution(
    session: CodingSession,
    turn: SessionTurn,
    manualCompaction = false,
  ): void {
    this.clearIdleTimer(session.sessionId);

    let resolveDispatchReady!: () => void;
    const dispatchReady = new Promise<void>((resolve) => {
      resolveDispatchReady = resolve;
    });

    const draft: ActiveTurnDraft = {
      manualCompaction,
      cwd: session.cwd,
      started: Date.now(),
      messages: [],
      target: "",

      sessionId: session.sessionId,
      turnId: turn.turnId,
      text: "",
      thinking: "",
      publishedPages: new Map(),
      toolCalls: new Map(),
      chunkIndex: 0,
      updatedAt: new Date().toISOString(),
      cancelled: false,
      dispatchReady,
      resolveDispatchReady,
      throttler: new StreamChunkThrottler({
        maxIntervalMs: this.streamThrottleIntervalMs,
        maxBytes: this.streamThrottleMaxBytes,
        onFlush: (kind, mergedDelta) => {
          this.handleThrottledChunk(draft, kind, mergedDelta);
        },
      }),
    };

    if (this.dispatchedTurns.has(turn.turnId)) this.delegatedSessions.add(session.sessionId);
    else this.delegatedSessions.delete(session.sessionId);
    this.activeDrafts.set(session.sessionId, draft);
    if (manualCompaction) {
      const afterSeq = this.store.getLatestSessionSeq(session.sessionId) + 1;
      const itemId = `${turn.turnId}:compaction:${afterSeq}`;
      const beforeTokens = this.store.getLatestContextTokens(session.sessionId);
      draft.activeCompaction = {
        itemId,
        afterSeq,
        trigger: "manual",
        ...(beforeTokens !== undefined ? { beforeTokens } : {}),
      };
      this.emitValidatedSessionEvent(
        session.sessionId,
        "session.context_compaction",
        sessionContextCompactionPayloadSchema,
        {
          ...draft.activeCompaction,
          sessionId: session.sessionId,
          turnId: turn.turnId,
          status: "running",
          updatedAt: new Date().toISOString(),
        },
      );
    }

    const executionPromise = this.executeTurn(session, turn, draft);
    void this.trackActiveTurn(turn.turnId, executionPromise);
  }

  private emitValidatedSessionEvent<TPayload>(
    sessionId: string,
    eventType: SessionEventType,
    schema: { parse(input: unknown): TPayload },
    rawPayload: unknown,
  ): void {
    const payload = schema.parse(rawPayload);
    const ev = this.store.appendSessionEvent(
      sessionId,
      eventType,
      payload as unknown as JsonObject,
    );
    this.onSessionEvent(sessionId, ev);
  }

  // Adapters may retain this callback after the prompt. Avoid keeping the
  // associated draft, attachments and entire turn closure alive.
  private childSink({ sessionId, harnessId }: CodingSession, turnId: string) {
    return (threadId: string, parent: string, event: unknown) => {
      const active = this.activeDrafts.get(sessionId);
      const chunk = active?.turnId === turnId ? active.chunkIndex + 1 : 0;
      const candidates = this.store.appendChildEvent(
        sessionId,
        turnId,
        threadId,
        parent,
        event,
        chunk,
        harnessId === "codex" && active?.turnId === turnId ? active.publishedPages : undefined,
      );
      for (const candidate of candidates) this.enqueueSubagentTitleGeneration(candidate);
    };
  }

  private queueMessage(
    draft: ActiveTurnDraft,
    kind: "text" | "thinking",
    delta: string,
    target?: import("./harness/adapter.ts").MessageTarget,
  ) {
    if (this.activeDrafts.get(draft.sessionId) !== draft) return;
    const id = target?.itemId || "default";
    if (draft.target !== id || target?.replace) draft.throttler.flush();
    draft.target = id;
    if (target?.replace) {
      this.handleThrottledChunk(draft, kind, delta, true);
    } else draft.throttler.push(kind, delta);
  }

  private handleThrottledChunk(
    draft: ActiveTurnDraft,
    kind: "text" | "thinking",
    mergedDelta: string,
    replace = false,
  ): void {
    const itemId = draft.target;
    let item = draft.messages.find((m) => m.itemId === itemId && m.kind === kind);
    if (!item) {
      item = {
        itemId,
        kind,
        afterSeq: this.store.getLatestSessionSeq(draft.sessionId),
        firstChunk: draft.chunkIndex + 1,
        text: "",
      };
      draft.messages.push(item);
    }
    const offsetUTF16 = item.text.length;
    if (replace && item.text === mergedDelta && offsetUTF16) return;
    this.store.checkpointMessage(draft.sessionId, draft.turnId, item, mergedDelta, replace);
    item.text = replace ? mergedDelta : item.text + mergedDelta;
    draft[kind] = draft.messages
      .filter((m) => m.kind === kind)
      .map((m) => m.text)
      .join("");
    draft.chunkIndex += 1;
    draft.updatedAt = new Date().toISOString();

    const frame = ephemeralFrameSchema.parse({
      type: "ephemeral",
      channel: sessionChannel(draft.sessionId),
      event: kind === "text" ? "turn.text_delta" : "turn.thinking_delta",
      chunkIndex: draft.chunkIndex,
      timestamp: draft.updatedAt,
      payload: {
        sessionId: draft.sessionId,
        turnId: draft.turnId,
        itemId,
        afterSeq: item.afterSeq,
        firstChunk: item.firstChunk,
        offsetUTF16,
        replace,
        delta: mergedDelta,
        chunkIndex: draft.chunkIndex,
      },
    });
    this.onSessionEphemeral(draft.sessionId, frame);
  }

  private handleToolCallEvent(
    draft: ActiveTurnDraft,
    toolCall: ToolCallSummary | HarnessToolCallUpdate,
    isUpdate: boolean,
  ): void {
    // Flush buffered text/thinking before emitting tool call to preserve order
    draft.throttler.flush();

    const existing = draft.toolCalls.get(toolCall.toolCallId);
    const merged = toolCallSummarySchema.parse({
      position: existing?.position ?? this.store.getLatestSessionSeq(draft.sessionId) + 1,
      toolCallId: toolCall.toolCallId,
      title: toolCall.title ?? existing?.title ?? toolCall.toolCallId,
      ...(toolCall.kind !== undefined
        ? { kind: toolCall.kind }
        : existing?.kind !== undefined
          ? { kind: existing.kind }
          : {}),
      status: toolCall.status ?? existing?.status ?? "in_progress",
      ...(toolCall.rawInput !== undefined
        ? { rawInput: toolCall.rawInput }
        : existing?.rawInput !== undefined
          ? { rawInput: existing.rawInput }
          : {}),
      ...(toolCall.rawOutput !== undefined
        ? { rawOutput: toolCall.rawOutput }
        : existing?.rawOutput !== undefined
          ? { rawOutput: existing.rawOutput }
          : {}),
    });

    draft.toolCalls.set(merged.toolCallId, merged);
    draft.chunkIndex += 1;
    draft.updatedAt = new Date().toISOString();

    const ephemeral = ephemeralFrameSchema.parse({
      type: "ephemeral",
      channel: sessionChannel(draft.sessionId),
      event: "turn.tool_call_delta",
      chunkIndex: draft.chunkIndex,
      timestamp: draft.updatedAt,
      payload: {
        sessionId: draft.sessionId,
        turnId: draft.turnId,
        toolCall: merged as unknown as JsonObject,
        chunkIndex: draft.chunkIndex,
      },
    });
    this.onSessionEphemeral(draft.sessionId, ephemeral);

    const eventType =
      existing !== undefined || isUpdate ? "session.tool_call.updated" : "session.tool_call";
    const ev = this.store.appendSessionEvent(draft.sessionId, eventType, {
      sessionId: draft.sessionId,
      turnId: draft.turnId,
      toolCall: merged as unknown as JsonObject,
      afterSeq: merged.position ?? 0,
    });
    this.onSessionEvent(draft.sessionId, ev);
  }

  private async runtimeContext(session: CodingSession) {
    const kotoMcp = await this.mcp.open(session);
    const tools = kotoMcp ? { kotoMcp } : {};
    try {
      const project = this.store.getProject(session.projectId);
      return {
        ...tools,
        runtimeContext: {
          ...(await buildRuntimeContext(session, this.getMachineName?.(), project?.name)),
          ...(project?.projectInstructions !== undefined
            ? { projectInstructions: project.projectInstructions }
            : {}),
        },
      };
    } catch {
      reportRuntimeContext("machine", [], "collection-failed");
      return tools;
    }
  }

  private async ensureHarnessLoaded(
    session: CodingSession,
    strategy: Pick<
      CodingSession,
      "contextWindow" | "model" | "thinkingLevel" | "runtimeMode" | "interactionMode"
    >,
  ): Promise<CodingSession> {
    const adapter = this.getAdapterOrThrow(session.harnessId);
    // Codex starts persisting its rollout with the first prompt. The current
    // turn is already stored. Snapshot before awaiting MCP startup or a later
    // queued turn could make this look like a thread with existing history.
    const turnCount = this.store.countTurnsForSession(session.sessionId);
    const firstCodexTurn =
      session.harnessId === "codex" && session.sideChat?.context !== "native" && turnCount === 1;
    if (adapter.needsWindowReload?.(session.sessionId, strategy.contextWindow ?? "default")) {
      await adapter.unloadSession(session.sessionId);
    }
    if (adapter.isSessionLoaded(session.sessionId) && session.harnessSessionId !== undefined) {
      return session;
    }

    this.mcp.revoke(session.sessionId);
    const callbacks = this.wireAdapterCallbacks(session.sessionId);
    const opening = { ...session, ...strategy };
    const openInput = {
      ...(await this.runtimeContext(opening)),
      contextWindow: opening.contextWindow ?? "default",
      sessionId: session.sessionId,
      cwd: session.cwd,
      runtimeMode: opening.runtimeMode,
      interactionMode: opening.interactionMode,
      ...(opening.model !== undefined ? { model: opening.model } : {}),
      ...(opening.thinkingLevel !== undefined ? { thinkingLevel: opening.thinkingLevel } : {}),
      ...callbacks,
    };
    let handle: Awaited<ReturnType<HarnessAdapter["resumeSession"]>>;
    if (session.harnessSessionId !== undefined && !firstCodexTurn) {
      try {
        handle = await adapter.resumeSession({
          ...openInput,
          harnessSessionId: session.harnessSessionId,
        });
      } catch (err) {
        if (
          err instanceof HarnessUnresumableContextError ||
          err instanceof HarnessProcessCrashError
        ) {
          throw err;
        }
        const detail = err instanceof Error ? err.message : String(err);
        throw new HarnessUnresumableContextError(
          session.harnessId,
          session.harnessSessionId,
          `无法恢复原智能体上下文：${detail}`,
        );
      }
      if (handle.harnessSessionId !== session.harnessSessionId) {
        await adapter.unloadSession(session.sessionId).catch(() => {});
        throw new HarnessUnresumableContextError(
          session.harnessId,
          session.harnessSessionId,
          `原智能体上下文标识不一致（期望 ${session.harnessSessionId}，实际 ${handle.harnessSessionId}），已停止续聊`,
        );
      }
    } else {
      if (turnCount > 1) {
        throw new HarnessUnresumableContextError(
          session.harnessId,
          session.sessionId,
          "原会话缺少可恢复的智能体上下文标识，无法续聊，请新建会话继续。",
        );
      }
      handle = await adapter.createSession(openInput);
    }

    const resumedEv = this.store.appendSessionEvent(session.sessionId, "session.harness.resumed", {
      sessionId: session.sessionId,
      harnessId: session.harnessId,
      harnessSessionId: handle.harnessSessionId,
    });
    this.onSessionEvent(session.sessionId, resumedEv);

    // A queued turn can resume an older model. Never overwrite newer user choices.
    const latest = this.store.getSession(session.sessionId);
    const sameSelection =
      latest?.model === opening.model && latest?.thinkingLevel === opening.thinkingLevel;
    const updated = this.store.updateSession(
      session.sessionId,
      {
        harnessSessionId: handle.harnessSessionId,
        capabilities: handle.capabilities,
        harnessLoaded: true,
        ...(sameSelection && handle.model !== undefined ? { model: handle.model } : {}),
        ...(sameSelection && handle.thinkingLevel !== undefined
          ? { thinkingLevel: handle.thinkingLevel }
          : {}),
        ...(sameSelection && handle.availableThinkingLevels !== undefined
          ? { availableThinkingLevels: handle.availableThinkingLevels }
          : {}),
      },
      { emitMachineEvent: true },
    );
    if (updated.machineEvent !== undefined) {
      this.onMachineEvent(updated.machineEvent);
    }
    return updated.session;
  }

  private finalizeDraft(
    sessionId: string,
    turnId: string,
    draft: ActiveTurnDraft,
    status: "completed" | "cancelled" | "failed",
  ): boolean {
    draft.throttler.flush();
    draft.throttler.dispose();

    // If another path (e.g. crash handler) already finalized this draft, bail out
    if (this.activeDrafts.get(sessionId) !== draft) {
      return false;
    }
    for (const tool of draft.toolCalls.values()) {
      if (tool.status === "pending" || tool.status === "in_progress")
        this.handleToolCallEvent(draft, { toolCallId: tool.toolCallId, status }, true);
    }
    if (draft.activeCompaction !== undefined) {
      const pending = draft.activeCompaction;
      delete draft.activeCompaction;
      const settledStatus: ContextCompactionStatus =
        status === "cancelled" ? "interrupted" : status === "failed" ? "failed" : "completed";
      this.emitValidatedSessionEvent(
        sessionId,
        "session.context_compaction",
        sessionContextCompactionPayloadSchema,
        {
          itemId: pending.itemId,
          afterSeq: pending.afterSeq,
          sessionId,
          turnId,
          status: settledStatus,
          ...(pending.beforeTokens !== undefined ? { beforeTokens: pending.beforeTokens } : {}),
          ...(pending.afterTokens !== undefined ? { afterTokens: pending.afterTokens } : {}),
          ...(pending.trigger !== undefined ? { trigger: pending.trigger } : {}),
          updatedAt: new Date().toISOString(),
        },
      );
    }
    this.dispatchedTurns.delete(turnId);
    this.activeDrafts.delete(sessionId);

    const images = this.attachments
      ? captureReplyImages(this.attachments, draft.messages, draft.cwd, draft.started)
      : undefined;
    for (const ev of this.store.finishMessages(sessionId, turnId, images)) {
      this.onSessionEvent(sessionId, ev);
    }

    return true;
  }

  private async executeTurn(
    initialSession: CodingSession,
    turn: SessionTurn,
    draft: ActiveTurnDraft,
  ): Promise<void> {
    let session = initialSession;
    const adapter = this.getAdapterOrThrow(session.harnessId);

    const permissionHandler = this.onPermissionRequest;
    try {
      // Re-check effective ceiling right before dispatch in case machine/project policy was tightened while queued
      const effectiveCeiling = this.getEffectiveRuntimeModeCeiling(
        this.dispatchedTurns.has(turn.turnId) ? "mind" : session.origin,
        session.projectId,
      );
      // A queued side turn may have outlived its parent's previous permissions.
      const sideModes = session.sideChat ? this.resolveSessionModes(session) : undefined;
      const effectiveRuntimeMode = minRuntimeMode(
        sideModes?.runtimeMode ?? turn.runtimeMode,
        effectiveCeiling,
      );
      // Verify the clamped mode is still supported by the Harness (e.g. cursor rejects < auto).
      const interactionMode = sideModes?.interactionMode ?? "default";
      this.assertSupportedStrategy(session, effectiveRuntimeMode, interactionMode);
      if (effectiveRuntimeMode !== turn.runtimeMode || turn.interactionMode !== interactionMode) {
        this.store.updateTurn(turn.turnId, {
          runtimeMode: effectiveRuntimeMode,
          interactionMode,
        });
      }
      const clampedSessionMode = minRuntimeMode(
        sideModes?.runtimeMode ?? session.runtimeMode,
        effectiveCeiling,
      );
      if (
        clampedSessionMode !== session.runtimeMode ||
        session.interactionMode !== interactionMode
      ) {
        const clampedUpdate = this.store.updateSession(
          session.sessionId,
          {
            runtimeMode: clampedSessionMode,
            interactionMode,
          },
          { emitMachineEvent: true },
        );
        session = clampedUpdate.session;
        if (clampedUpdate.machineEvent !== undefined) {
          this.onMachineEvent(clampedUpdate.machineEvent);
        }
      }

      let harnessAttachments: HarnessPromptAttachment[] | undefined;
      if (turn.attachments !== undefined && turn.attachments.length > 0) {
        if (this.attachments === undefined) {
          throw new TurnAttachmentResolutionError(
            formatTurnAttachmentError(
              new KotoTransportError(
                createKotoError(
                  "invalid_request",
                  "Attachments are not enabled on this machine",
                  false,
                  { reason: "attachments_disabled" },
                ),
              ),
            ),
          );
        }
        let resolved: ResolvedTurnAttachment[];
        try {
          resolved = await this.attachments.resolveForTurn(
            turn.attachments.map((a) => a.attachmentId),
          );
        } catch (err) {
          throw new TurnAttachmentResolutionError(formatTurnAttachmentError(err), { cause: err });
        }
        if (this.activeDrafts.get(session.sessionId) !== draft) {
          draft.resolveDispatchReady();
          return;
        }
        harnessAttachments = resolved.map(harnessAttachment);
      }

      if (draft.cancelled) {
        draft.resolveDispatchReady();
        this.completeTurnAndDrainQueue(session.sessionId, turn, draft, {
          status: "cancelled",
          stopReason: "cancelled",
        });
        return;
      }

      const contextWindow = this.resolveContextWindow(
        session.harnessId,
        turn.model ?? session.model,
        turn.contextWindow ?? "default",
        turn.thinkingLevel ?? session.thinkingLevel,
        !!turn.fastMode,
      );
      const strategy = {
        contextWindow,
        runtimeMode: effectiveRuntimeMode,
        interactionMode,
        ...(turn.model !== undefined ? { model: turn.model } : {}),
        ...(turn.thinkingLevel !== undefined ? { thinkingLevel: turn.thinkingLevel } : {}),
      } as const;
      session = await this.ensureHarnessLoaded(session, strategy);
      if (this.activeDrafts.get(session.sessionId) !== draft) {
        draft.resolveDispatchReady();
        return;
      }
      if (session.harnessSessionId === undefined) {
        throw new Error("Harness session ID is missing after load/resume");
      }

      const turnModel = turn.model ?? session.model;
      const turnThinkingLevel = turn.thinkingLevel ?? session.thinkingLevel;
      const runtimeContext = draft.manualCompaction
        ? {}
        : await this.runtimeContext({ ...session, ...strategy });
      if (this.activeDrafts.get(session.sessionId) !== draft) {
        draft.resolveDispatchReady();
        return;
      }
      const onUsage = this.harnessCatalog?.usageListener(session.harnessId);
      let descriptionPosition: number | undefined;
      const onPlanUpdate = (update: HarnessPlanUpdate) => {
        if (this.activeDrafts.get(session.sessionId) !== draft) return;
        draft.throttler.flush();
        const revision = JSON.stringify([update.steps, update.explanation]);
        if (draft.lastPlan === revision) return;
        draft.lastPlan = revision;
        // Text-only plan edits keep their anchor. Each checklist snapshot has its own history.
        const next = this.store.getLatestSessionSeq(session.sessionId) + 1;
        descriptionPosition =
          !update.steps.length && update.explanation?.trim()
            ? (descriptionPosition ?? next)
            : undefined;
        const position = descriptionPosition ?? next;
        this.emitValidatedSessionEvent(
          session.sessionId,
          "session.plan.updated",
          sessionPlanUpdatedPayloadSchema,
          {
            itemId: `${turn.turnId}:plan:${position}`,
            afterSeq: position,
            sessionId: session.sessionId,
            turnId: turn.turnId,
            ...(update.explanation !== undefined ? { explanation: update.explanation } : {}),
            steps: update.steps,
            updatedAt: new Date().toISOString(),
          },
        );
      };
      const onContextCompaction = (update: HarnessContextCompactionUpdate) => {
        if (this.activeDrafts.get(session.sessionId) !== draft) return;
        draft.throttler.flush();
        const nowMs = Date.now();
        const active = draft.activeCompaction;
        // A manual turn has a single item. Wait for the native turn to finish so late usage
        // and a failure or interruption after an item notification are reflected together.
        if (draft.manualCompaction && active) {
          if (update.beforeTokens !== undefined) active.beforeTokens = update.beforeTokens;
          if (update.afterTokens !== undefined) active.afterTokens = update.afterTokens;
          return;
        }
        const sameNative = (a?: string, b?: string) =>
          a === undefined || b === undefined || a === b;

        if (update.status === "running") {
          if (active !== undefined && sameNative(active.nativeId, update.itemId)) return;
          const afterSeq = this.store.getLatestSessionSeq(session.sessionId) + 1;
          const itemId = update.itemId
            ? `${turn.turnId}:compaction:${update.itemId}`
            : `${turn.turnId}:compaction:${afterSeq}`;
          draft.activeCompaction = {
            itemId,
            afterSeq,
            ...(update.itemId !== undefined ? { nativeId: update.itemId } : {}),
            ...(update.trigger !== undefined ? { trigger: update.trigger } : {}),
          };
          this.emitValidatedSessionEvent(
            session.sessionId,
            "session.context_compaction",
            sessionContextCompactionPayloadSchema,
            {
              itemId,
              afterSeq,
              sessionId: session.sessionId,
              turnId: turn.turnId,
              status: "running",
              ...(update.trigger !== undefined ? { trigger: update.trigger } : {}),
              updatedAt: new Date(nowMs).toISOString(),
            },
          );
          return;
        }

        let itemId: string;
        let afterSeq: number;
        let trigger = update.trigger;

        if (active !== undefined && sameNative(active.nativeId, update.itemId)) {
          itemId = active.itemId;
          afterSeq = active.afterSeq;
          trigger = trigger ?? active.trigger;
          delete draft.activeCompaction;
        } else if (
          update.status === "completed" &&
          draft.lastCompletedCompaction !== undefined &&
          sameNative(draft.lastCompletedCompaction.nativeId, update.itemId) &&
          nowMs - draft.lastCompletedCompaction.atMs < 5_000
        ) {
          // Deduplicate duplicate completion signals (e.g. Codex item/completed + thread/compacted)
          // while still allowing richer token metadata to enrich the same entry.
          const prev = draft.lastCompletedCompaction;
          const hasNewTokens =
            (update.beforeTokens !== undefined && prev.beforeTokens === undefined) ||
            (update.afterTokens !== undefined && prev.afterTokens === undefined);
          if (!hasNewTokens) return;
          itemId = prev.itemId;
          afterSeq = prev.afterSeq;
        } else {
          afterSeq = this.store.getLatestSessionSeq(session.sessionId) + 1;
          itemId = update.itemId
            ? `${turn.turnId}:compaction:${update.itemId}`
            : `${turn.turnId}:compaction:${afterSeq}`;
        }

        if (update.status === "completed") {
          draft.lastCompletedCompaction = {
            itemId,
            afterSeq,
            ...(update.itemId !== undefined ? { nativeId: update.itemId } : {}),
            ...(update.beforeTokens !== undefined ? { beforeTokens: update.beforeTokens } : {}),
            ...(update.afterTokens !== undefined ? { afterTokens: update.afterTokens } : {}),
            atMs: nowMs,
          };
        }

        this.emitValidatedSessionEvent(
          session.sessionId,
          "session.context_compaction",
          sessionContextCompactionPayloadSchema,
          {
            itemId,
            afterSeq,
            sessionId: session.sessionId,
            turnId: turn.turnId,
            status: update.status,
            ...(update.inferred ? { inferred: true } : {}),
            ...(trigger !== undefined ? { trigger } : {}),
            ...(update.beforeTokens !== undefined ? { beforeTokens: update.beforeTokens } : {}),
            ...(update.afterTokens !== undefined ? { afterTokens: update.afterTokens } : {}),
            ...(update.errorMessage !== undefined ? { errorMessage: update.errorMessage } : {}),
            updatedAt: new Date(nowMs).toISOString(),
          },
        );
      };
      const onTool = (tool: ToolCallSummary | HarnessToolCallUpdate, isUpdate: boolean) => {
        if (this.activeDrafts.get(session.sessionId) !== draft) return;
        if (tool.kind === "html_render" || tool.toolCallId.startsWith("html:")) return;
        if (session.harnessId === "cursor" && tool.kind === "subagent") return;
        this.handleToolCallEvent(draft, tool, isUpdate);
        if (session.harnessId !== "antigravity") return;
        const merged = draft.toolCalls.get(tool.toolCallId);
        const steps = merged && antigravityPlanSteps(merged);
        if (steps) onPlanUpdate({ steps });
      };
      const inherited =
        !draft.manualCompaction &&
        session.sideChat?.context === "limited" &&
        this.store.countTurnsForSession(session.sessionId) === 1 &&
        this.store.inheritedContext(session.sessionId);
      const prompt = inherited
        ? `以下是主会话的历史记录，仅供参考。请只执行末尾的新请求。\n${inherited}\n\n新请求\n${turn.prompt}`
        : turn.prompt;
      let previousTotal: number | undefined;
      const callbacks: HarnessPromptCallbacks = {
        // Background tasks may keep reporting after their launching turn ends.
        onChildEvent: this.childSink(session, turn.turnId),
        onTextDelta: (delta, target) => this.queueMessage(draft, "text", delta, target),
        onThinkingDelta: (delta, target) => this.queueMessage(draft, "thinking", delta, target),
        onToolCall: (tool) => onTool(tool, false),
        onToolCallUpdate: (tool) => onTool(tool, true),
        onPlanUpdate,
        onContextCompaction,
        onDiffUpdate: (update) => {
          if (this.activeDrafts.get(session.sessionId) !== draft) return;
          this.emitValidatedSessionEvent(
            session.sessionId,
            "session.diff.updated",
            sessionDiffUpdatedPayloadSchema,
            {
              sessionId: session.sessionId,
              turnId: turn.turnId,
              diffHash: update.diffHash,
              files: update.files,
              totalAdditions: update.totalAdditions,
              totalDeletions: update.totalDeletions,
              updatedAt: new Date().toISOString(),
            },
          );
        },
        onTelemetryUpdate: (update) => {
          if (this.activeDrafts.get(session.sessionId) !== draft) return;
          if (
            draft.manualCompaction &&
            draft.activeCompaction &&
            update.tokenUsage?.contextTokens !== undefined
          )
            draft.activeCompaction.afterTokens = update.tokenUsage.contextTokens;
          const speed = update.generationSpeed;
          const generationSpeed = speed ? { ...speed, turnId: turn.turnId } : speed;
          if (generationSpeed !== undefined) {
            draft.generationSpeed = generationSpeed ?? undefined;
            draft.updatedAt = new Date().toISOString();
            if (!update.generationSpeedFinal) {
              this.onSessionEphemeral(
                session.sessionId,
                ephemeralFrameSchema.parse({
                  type: "ephemeral",
                  channel: sessionChannel(session.sessionId),
                  event: "turn.generation_speed",
                  timestamp: draft.updatedAt,
                  payload: {
                    sessionId: session.sessionId,
                    turnId: turn.turnId,
                    generationSpeed,
                    updatedAt: draft.updatedAt,
                  },
                }),
              );
              if (!update.tokenUsage && !update.quota) return;
            }
          }
          if (update.quota) onUsage?.(update.quota);
          const usage = update.tokenUsage && { ...update.tokenUsage };
          if (usage && (usage.scope === "session" || usage.scope === "turn")) {
            previousTotal ??= this.store.previousUsageTotal(
              session.sessionId,
              turn.turnId,
              usage.scope === "session",
            );
            if (usage.scope === "session") {
              usage.sessionTokens = usage.totalTokens;
              if (usage.totalTokens >= previousTotal)
                usage.turnTokens = usage.totalTokens - previousTotal;
            } else {
              usage.turnTokens = usage.totalTokens;
              usage.sessionTokens = previousTotal + usage.totalTokens;
            }
          }
          this.emitValidatedSessionEvent(
            session.sessionId,
            "session.telemetry.updated",
            sessionTelemetryUpdatedPayloadSchema,
            {
              sessionId: session.sessionId,
              turnId: turn.turnId,
              ...(update.generationSpeedFinal ? { generationSpeed } : {}),
              ...(usage !== undefined ? { tokenUsage: usage } : {}),
              ...(update.quota !== undefined ? { quota: update.quota } : {}),
              updatedAt: new Date().toISOString(),
            },
          );
        },
        onPermissionRequest: (req) => {
          draft.throttler.flush();
          if (this.activeDrafts.get(session.sessionId) !== draft) {
            return Promise.resolve({ outcome: "cancelled" });
          }
          return permissionHandler !== undefined
            ? permissionHandler(session.sessionId, turn.turnId, req)
            : this.handleHarnessRuntimeRequest(session.sessionId, turn.turnId, req);
        },
      };
      let promptPromise: Promise<HarnessPromptResult>;
      if (draft.manualCompaction) {
        if (!adapter.compactContext) throw new Error("当前智能体不支持压缩上下文");
        promptPromise = draft.cancelled
          ? Promise.resolve({ stopReason: "cancelled" })
          : adapter.compactContext(
              {
                sessionId: session.sessionId,
                harnessSessionId: session.harnessSessionId,
                runtimeMode: effectiveRuntimeMode,
                interactionMode,
              },
              callbacks,
            );
      } else {
        promptPromise = adapter.prompt(
          {
            ...runtimeContext,
            sessionId: session.sessionId,
            harnessSessionId: session.harnessSessionId,
            ...harnessPrompt(prompt, harnessAttachments),
            previousPlan:
              session.harnessId === "claude"
                ? this.store.getSessionPlan(session.sessionId)?.steps
                : undefined,
            runtimeMode: effectiveRuntimeMode,
            interactionMode,
            ...(turnModel !== undefined ? { model: turnModel } : {}),
            contextWindow,
            fastMode: this.resolveFastMode(session.harnessId, turnModel, turn.fastMode),
            ...(turnThinkingLevel !== undefined ? { thinkingLevel: turnThinkingLevel } : {}),
          },
          callbacks,
        );
      }
      draft.resolveDispatchReady();
      const result = await promptPromise;

      const wasCancelled = draft.cancelled || result.stopReason === "cancelled";
      this.completeTurnAndDrainQueue(session.sessionId, turn, draft, {
        status: wasCancelled ? "cancelled" : "completed",
        stopReason: result.stopReason,
        ...(result.fastModeUnavailable ? { fastModeUnavailable: true } : {}),
      });
    } catch (err) {
      draft.resolveDispatchReady();
      const isProcessCrash = err instanceof HarnessProcessCrashError;
      if (isProcessCrash || !adapter.isSessionLoaded(session.sessionId))
        this.mcp.revoke(session.sessionId);
      this.cancelPendingRuntimeRequests(
        session.sessionId,
        isProcessCrash ? "harness_crashed" : "turn_failed",
      );

      if (
        !this.finalizeDraft(
          session.sessionId,
          turn.turnId,
          draft,
          isProcessCrash ? "cancelled" : "failed",
        )
      ) {
        return;
      }

      const terminalStatus = isProcessCrash ? "interrupted" : "failed";
      const completedAt = new Date().toISOString();
      const windowFailure = isWindowRejection(err instanceof Error ? err.message : String(err));
      const errorMessage =
        err instanceof TurnAttachmentResolutionError
          ? err.message
          : windowFailure
            ? "无法使用所选上下文长度，请检查模型配置后重试。"
            : err instanceof HarnessUnresumableContextError
              ? `无法恢复原智能体上下文，已停止续聊，请新建会话继续。（${err.message}）`
              : err instanceof Error
                ? err.message
                : String(err);

      this.store.updateTurn(turn.turnId, {
        status: terminalStatus,
        errorMessage,
        completedAt,
      });

      const endEv = this.store.appendSessionEvent(
        session.sessionId,
        isProcessCrash ? "session.turn.interrupted" : "session.turn.failed",
        {
          sessionId: session.sessionId,
          turnId: turn.turnId,
          status: terminalStatus,
          errorMessage,
          completedAt,
        },
      );
      this.onSessionEvent(session.sessionId, endEv);

      const remainingQueued = this.store.listQueuedTurns(session.sessionId).length;
      const latest = this.store.getSession(session.sessionId);
      const rejectedWindow =
        turn.contextWindow &&
        latest?.model === turn.model &&
        latest?.contextWindow === turn.contextWindow &&
        windowFailure;
      const prior = rejectedWindow
        ? this.store.lastCompletedWindow(session.sessionId, turn.model)
        : undefined;
      const info = prior
        ? this.harnessCatalog?.getEntry(session.harnessId)?.models.find((m) => m.id === turn.model)
        : undefined;
      const rollback =
        prior &&
        (prior === turn.contextWindow || !info?.contextWindows?.some((w) => w.value === prior))
          ? "default"
          : prior;
      if (rollback && info?.preferredContextWindow === turn.contextWindow)
        this.harnessCatalog?.rememberContextWindow(session.harnessId, turn.model, rollback);
      const updated = this.store.updateSession(
        session.sessionId,
        {
          status: terminalStatus,
          ...(rollback ? { contextWindow: rollback } : {}),
          ...(turn.fastMode &&
          /快速模式|fast[ _-]?mode|service[ _-]?tier|priority tier/i.test(errorMessage) &&
          this.store.getSession(session.sessionId)?.model === turn.model
            ? { fastMode: false }
            : {}),
          activeTurnId: null,
          queuedTurnCount: remainingQueued,
          harnessLoaded: adapter.isSessionLoaded(session.sessionId),
          lastActivityAt: completedAt,
        },
        { emitMachineEvent: true },
      );
      if (updated.machineEvent !== undefined) {
        this.onMachineEvent(updated.machineEvent);
      }
      // Strictly NO silent replay on crash/failure per ADR-0004
    }
  }

  private async resolveSteerAttachmentsBounded(
    attachmentIds: readonly string[],
  ): Promise<ResolvedTurnAttachment[]> {
    if (this.attachments === undefined) {
      throw new KotoTransportError(
        createKotoError("invalid_request", "Attachments are not enabled on this machine", false),
      );
    }
    const resolvePromise = this.attachments.resolveForTurn(attachmentIds);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        resolvePromise,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            void resolvePromise.catch(() => {});
            reject(
              new KotoTransportError(
                createKotoError(
                  "conflict",
                  "Attachment download timed out before steering active turn",
                  true,
                  {
                    reason: "steer_attachment_timeout",
                    timeoutMs: this.steerAttachmentTimeoutMs,
                  },
                ),
              ),
            );
          }, this.steerAttachmentTimeoutMs);
          timer.unref();
        }),
      ]);
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
  }

  private completeTurnAndDrainQueue(
    sessionId: string,
    turn: SessionTurn,
    draft: ActiveTurnDraft,
    options: {
      readonly status: "completed" | "cancelled";
      readonly stopReason: string;
      readonly fastModeUnavailable?: boolean;
    },
  ): void {
    this.cancelPendingRuntimeRequests(sessionId, "turn_completed");
    if (!this.finalizeDraft(sessionId, turn.turnId, draft, options.status)) {
      return;
    }
    const completedAt = new Date().toISOString();

    this.store.updateTurn(turn.turnId, {
      status: options.status,
      stopReason: options.stopReason,
      completedAt,
    });

    const endEv = this.store.appendSessionEvent(
      sessionId,
      options.status === "cancelled" ? "session.turn.cancelled" : "session.turn.completed",
      {
        sessionId,
        turnId: turn.turnId,
        status: options.status,
        ...(options.fastModeUnavailable ? { fastModeUnavailable: true } : {}),
        stopReason: options.stopReason,
        completedAt,
      },
    );
    this.onSessionEvent(sessionId, endEv);

    const remainingQueued = this.store.listQueuedTurns(sessionId).length;
    const updated = this.store.updateSession(
      sessionId,
      {
        status: "idle",
        ...(options.fastModeUnavailable && this.store.getSession(sessionId)?.model === turn.model
          ? { fastMode: false }
          : {}),
        activeTurnId: null,
        queuedTurnCount: remainingQueued,
        lastActivityAt: completedAt,
      },
      { emitMachineEvent: true },
    );
    if (updated.machineEvent !== undefined) {
      this.onMachineEvent(updated.machineEvent);
    }

    // Drain next queued turn in FIFO order if any
    if (!this.disposed && remainingQueued > 0) {
      const next = this.store.startNextQueuedTurn(sessionId);
      if (next !== null) {
        this.onSessionEvent(sessionId, next.sessionEvent);
        this.onMachineEvent(next.machineEvent);
        this.startTurnExecution(next.session, next.turn);
        return;
      }
    }

    this.scheduleIdleUnload(sessionId);
  }

  private handleUnexpectedProcessExit(sessionId: string, err: Error): void {
    this.mcp.revoke(sessionId);
    this.clearIdleTimer(sessionId);
    if (this.disposed) {
      return;
    }
    this.store.interruptRunningSubagents(sessionId);

    // If a turn is actively running, its in-flight prompt() promise will reject with HarnessProcessCrashError
    // and finalize the turn as `interrupted`. Here we only handle idle sessions whose child died.
    if (this.activeDrafts.has(sessionId)) {
      return;
    }

    const session = this.store.getSession(sessionId);
    if (session === undefined || !session.harnessLoaded) {
      return;
    }

    const unloadEv = this.store.appendSessionEvent(sessionId, "session.harness.unloaded", {
      sessionId,
      harnessId: session.harnessId,
      ...(session.harnessSessionId !== undefined
        ? { harnessSessionId: session.harnessSessionId }
        : {}),
      reason: `process_exit: ${err.message}`,
    });
    this.onSessionEvent(sessionId, unloadEv);

    const updated = this.store.updateSession(
      sessionId,
      { harnessLoaded: false },
      { emitMachineEvent: true },
    );
    if (updated.machineEvent !== undefined) {
      this.onMachineEvent(updated.machineEvent);
    }
  }
}
