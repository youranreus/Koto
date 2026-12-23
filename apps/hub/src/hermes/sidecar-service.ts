import { randomUUID } from "node:crypto";
import {
  formatKotoUri,
  type HubEventType,
  type JsonObject,
  type KanbanBoardColumn,
  type KanbanBoardGetParams,
  type KanbanBoardGetResult,
  type KanbanTask,
  type KanbanTaskCommentAddParams,
  type KanbanTaskCommentAddResult,
  type KanbanTaskCreateParams,
  type KanbanTaskCreateResult,
  type KanbanTaskDeleteParams,
  type KanbanTaskDeleteResult,
  type KanbanTaskGetParams,
  type KanbanTaskGetResult,
  type KanbanTaskOpenMindSessionParams,
  type KanbanTaskOpenMindSessionResult,
  type KanbanTaskScheduleParams,
  type KanbanTaskScheduleResult,
  type KanbanTaskStatus,
  type KanbanTaskTransitionParams,
  type KanbanTaskTransitionResult,
  type KanbanTaskUpdateParams,
  type KanbanTaskUpdateResult,
  kanbanBoardGetResultSchema,
  kanbanTaskCommentAddResultSchema,
  kanbanTaskCreateResultSchema,
  kanbanTaskDeletedPayloadSchema,
  kanbanTaskDeleteResultSchema,
  kanbanTaskEventPayloadSchema,
  kanbanTaskGetResultSchema,
  kanbanTaskOpenMindSessionResultSchema,
  kanbanTaskScheduleResultSchema,
  kanbanTaskTransitionResultSchema,
  kanbanTaskUpdateResultSchema,
  type MindAdmissionStatus,
  type MindEphemeralEventType,
  type MindMessage,
  type MindMessageRole,
  type MindPromptResolveUnknownParams,
  type MindPromptResolveUnknownResult,
  type MindSession,
  type MindSessionCreateParams,
  type MindSessionCreateResult,
  type MindSessionDeleteParams,
  type MindSessionDeleteResult,
  type MindSessionGetParams,
  type MindSessionGetResult,
  type MindSessionInterruptParams,
  type MindSessionInterruptResult,
  type MindSessionListParams,
  type MindSessionListResult,
  type MindSessionPinAddParams,
  type MindSessionPinAddResult,
  type MindSessionPinListParams,
  type MindSessionPinListResult,
  type MindSessionPinRemoveParams,
  type MindSessionPinRemoveResult,
  type MindSessionPinSetParams,
  type MindSessionPinSetResult,
  type MindSessionRenameParams,
  type MindSessionRenameResult,
  type MindSessionSendParams,
  type MindSessionSendResult,
  type MindSessionStatus,
  type MindSettingsGetParams,
  type MindSettingsGetResult,
  type MindSettingsUpdateParams,
  type MindSettingsUpdateResult,
  type MindSidecarHealth,
  type MindSidecarStatusResult,
  type MindTurnStatus,
  type MindUnknownTurn,
  mindAdmissionStatusSchema,
  mindMessageDeltaPayloadSchema,
  mindMessageRoleSchema,
  mindMessageSchema,
  mindPromptResolveUnknownResultSchema,
  mindReasoningDeltaPayloadSchema,
  mindSendAccepted,
  mindSessionCreateResultSchema,
  mindSessionDeletedPayloadSchema,
  mindSessionDeleteResultSchema,
  mindSessionGetResultSchema,
  mindSessionInterruptResultSchema,
  mindSessionListResultSchema,
  mindSessionPinAddResultSchema,
  mindSessionPinListResultSchema,
  mindSessionPinRemoveResultSchema,
  mindSessionPinSetResultSchema,
  mindSessionPinsUpdatedPayloadSchema,
  mindSessionRenameResultSchema,
  mindSessionSchema,
  mindSessionSendResultSchema,
  mindSessionUpdatedPayloadSchema,
  mindSettingsGetResultSchema,
  mindSettingsUpdateResultSchema,
  mindSidecarStatusResultSchema,
  mindToolProgressPayloadSchema,
  mindTurnCompletedPayloadSchema,
  mindTurnStatusSchema,
  mindTurnUnknownPayloadSchema,
  mindUnknownTurnSchema,
  type RuntimeRequest,
} from "@koto/protocol";
import { createKotoError, isKotoTransportError, KotoTransportError } from "@koto/transport";
import {
  canonicalizeMindPinInput,
  resolveMindContextReferences,
} from "../context/reference-resolver.ts";
import type { SituationTaskSummary } from "../context/situation.ts";
import type { HubStore } from "../store.ts";
import { HermesConfigStore } from "./config-store.ts";
import { type MindCoalescedDelta, MindDeltaCoalescer } from "./delta-coalescer.ts";
import type { HermesGatewayNotification, HermesServerRequest } from "./gateway-client.ts";
import type { HermesRawKanbanEvent } from "./kanban-bridge.ts";
import { MindTimeline } from "./mind-timeline.ts";
import { mindAnswerText, nativeQuestions, projectQuestion, visibleMindText } from "./questions.ts";
import { type HermesInternalLoopbackConfig, HermesSidecarSupervisor } from "./supervisor.ts";

export interface HermesSidecarServiceOptions {
  readonly store: HubStore;
  readonly hermesBin: string;
  readonly ensureArgs?: readonly string[];
  readonly hermesHome: string;
  readonly hermesManagedDir: string;
  readonly hermesManagedPluginsDir?: string;
  readonly gatewaySocketPath?: string;
  readonly internalLoopback?: HermesInternalLoopbackConfig;
  readonly ensureTimeoutMs?: number;
  readonly stopGraceMs?: number;
  readonly restartInitialBackoffMs?: number;
  readonly restartMaxBackoffMs?: number;
  readonly maxRestartsInWindow?: number;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly now?: () => number;
  readonly onHubEvent: (event: HubEventType, payload: JsonObject) => void;
  readonly onMindEphemeral: (
    sessionId: string,
    event: MindEphemeralEventType,
    payload: JsonObject,
  ) => void;
}

function normalizeIsoTimestamp(raw: unknown, fallbackIso: string): string {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    const ms = raw > 1e12 ? raw : raw * 1000;
    return new Date(ms).toISOString();
  }
  if (typeof raw === "string" && raw.trim().length > 0) {
    const parsed = Date.parse(raw);
    if (!Number.isNaN(parsed)) {
      return new Date(parsed).toISOString();
    }
  }
  return fallbackIso;
}

function normalizeMindAdmissionStatus(raw: unknown): MindAdmissionStatus {
  if (raw === "unknown") {
    return "unknown_outcome";
  }
  const parsed = mindAdmissionStatusSchema.safeParse(raw);
  return parsed.success ? parsed.data : "terminal";
}

function normalizeMindTurnStatus(raw: unknown): MindTurnStatus {
  if (raw === "unknown") {
    return "unknown_outcome";
  }
  if (raw === "started") {
    return "streaming";
  }
  if (raw === "terminal") {
    return "complete";
  }
  const parsed = mindTurnStatusSchema.safeParse(raw);
  return parsed.success ? parsed.data : "complete";
}

function normalizeMindSessionTitle(raw: unknown, fallback = "Mind Session"): string {
  if (typeof raw === "string" && raw.trim().length > 0) {
    return raw;
  }
  return fallback;
}

interface LiveSessionMeta {
  revision: number;
  executionGeneration: number;
  subscriptionId?: string;
}

function normalizeMindRole(raw: unknown): MindMessageRole {
  const parsed = mindMessageRoleSchema.safeParse(raw);
  return parsed.success ? parsed.data : "assistant";
}

const INJECTED_FOCUSED_CONTEXT_PREFIX_RE =
  /^\[Koto Focused Context References\]\r?\n[\s\S]*?(?:\r?\n\r?\n|$)/;

/**
 * Strips the Hub-injected `[Koto Focused Context References]` prompt prefix from
 * persisted historical user messages so clients never display internal prompt text
 * in user bubbles.
 */
export function stripInjectedMindContextBlock(text: string): string {
  if (!INJECTED_FOCUSED_CONTEXT_PREFIX_RE.test(text)) {
    return text;
  }
  return text.replace(INJECTED_FOCUSED_CONTEXT_PREFIX_RE, "");
}

function resolveFirstNonEmptyString(...values: readonly unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === "string" && value.trim().length > 0) {
      return value.trim();
    }
  }
  return undefined;
}

function isChildMessage(raw: Record<string, unknown>) {
  return (
    typeof raw.subagent_id === "string" ||
    typeof raw.parent_tool_use_id === "string" ||
    typeof raw.parent_thread_id === "string"
  );
}

export function normalizeMindHistoryMessage(
  sessionId: string,
  raw: Record<string, unknown>,
  index: number,
  fallbackIso: string,
): MindMessage {
  const messageId = String(
    raw.id ?? raw.message_id ?? raw.row_id ?? raw._row_id ?? `${sessionId}-msg-${index + 1}`,
  );
  const role = normalizeMindRole(raw.role);
  const rawText =
    typeof raw.content === "string" ? raw.content : typeof raw.text === "string" ? raw.text : "";
  const text = role === "user" ? stripInjectedMindContextBlock(rawText) : rawText;
  const toolName =
    role === "tool"
      ? resolveFirstNonEmptyString(raw.tool_name, raw.name, raw.tool)
      : resolveFirstNonEmptyString(raw.tool_name);

  return mindMessageSchema.parse({
    messageId,
    sessionId,
    role,
    text,
    ...(typeof raw.reasoning === "string" ? { reasoning: raw.reasoning } : {}),
    ...(toolName !== undefined ? { toolName } : {}),
    ...(typeof raw.tool_call_id === "string" && raw.tool_call_id.length > 0
      ? { toolCallId: raw.tool_call_id }
      : {}),
    ...(typeof raw.turn_id === "string" && raw.turn_id.length > 0 ? { turnId: raw.turn_id } : {}),
    createdAt: normalizeIsoTimestamp(raw.timestamp ?? raw.created_at, fallbackIso),
  });
}

export function formatKanbanTaskReference(task: KanbanTask): string {
  const lines: string[] = [
    "[Koto Kanban Task Reference]",
    `URI: ${task.uri}`,
    `Task ID: ${task.taskId}`,
    `Title: ${task.title}`,
    `Status: ${task.status} | Priority: ${task.priority}`,
  ];
  if (task.scheduledUntil !== undefined) {
    lines.push(`Scheduled Until: ${task.scheduledUntil}`);
  }
  if (task.labels.length > 0) {
    lines.push(`Labels: ${task.labels.join(", ")}`);
  }
  if (task.description.trim().length > 0) {
    lines.push("Summary:");
    lines.push(task.description.trim());
  }
  if (task.comments.length > 0) {
    lines.push("Comments:");
    for (const cmt of task.comments.slice(-10)) {
      lines.push(`- [${cmt.author}] ${cmt.body}`);
    }
  }
  return lines.join("\n");
}

export class HermesSidecarService {
  readonly configStore: HermesConfigStore;
  readonly supervisor: HermesSidecarSupervisor;

  private readonly store: HubStore;
  private readonly now: () => number;
  private readonly onHubEvent: (event: HubEventType, payload: JsonObject) => void;
  private readonly onMindEphemeral: (
    sessionId: string,
    event: MindEphemeralEventType,
    payload: JsonObject,
  ) => void;

  private readonly sessionCache = new Map<string, MindSession>();
  private readonly unknownTurns = new Map<string, MindUnknownTurn>();
  private readonly storedToLiveSessionId = new Map<string, string>();
  private readonly liveToStoredSessionId = new Map<string, string>();
  private readonly sessionMeta = new Map<string, LiveSessionMeta>();
  private readonly drafts = new Map<string, MindTimeline>();
  private timeline(sessionId: string, turnId?: string) {
    const draft = this.drafts.get(sessionId);
    if (draft && (!turnId || draft.turnId === turnId)) return draft;
    if (draft) this.cancelClarifications(sessionId);
    const next = new MindTimeline(
      sessionId,
      turnId ?? this.activeTurnIdBySessionId.get(sessionId) ?? randomUUID(),
    );
    this.drafts.set(sessionId, next);
    return next;
  }
  private readonly activeTurnIdBySessionId = new Map<string, string>();
  private readonly inFlightResumes = new Map<string, Promise<string>>();
  private readonly deltaCoalescer: MindDeltaCoalescer;
  private readonly kanbanTaskStatuses = new Map<string, KanbanTaskStatus>();
  private envReloadPending = false;
  private kanbanSummarySynced = false;
  private latestKanbanEventId = 0;
  private unreadKanbanCount = 0;

  constructor(options: HermesSidecarServiceOptions) {
    this.store = options.store;
    this.now = options.now ?? (() => Date.now());
    this.onHubEvent = options.onHubEvent;
    this.onMindEphemeral = options.onMindEphemeral;

    this.deltaCoalescer = new MindDeltaCoalescer({
      onFlush: (batch) => {
        this.emitCoalescedDelta(batch);
      },
    });

    this.configStore = new HermesConfigStore({
      hermesHome: options.hermesHome,
      now: this.now,
    });

    this.supervisor = new HermesSidecarSupervisor({
      hermesBin: options.hermesBin,
      ...(options.ensureArgs !== undefined ? { ensureArgs: options.ensureArgs } : {}),
      hermesHome: options.hermesHome,
      hermesManagedDir: options.hermesManagedDir,
      ...(options.hermesManagedPluginsDir !== undefined
        ? { hermesManagedPluginsDir: options.hermesManagedPluginsDir }
        : {}),
      ...(options.gatewaySocketPath !== undefined
        ? { gatewaySocketPath: options.gatewaySocketPath }
        : {}),
      ...(options.internalLoopback !== undefined
        ? { internalLoopback: options.internalLoopback }
        : {}),
      ...(options.ensureTimeoutMs !== undefined
        ? { ensureTimeoutMs: options.ensureTimeoutMs }
        : {}),
      ...(options.stopGraceMs !== undefined ? { stopGraceMs: options.stopGraceMs } : {}),
      ...(options.restartInitialBackoffMs !== undefined
        ? { restartInitialBackoffMs: options.restartInitialBackoffMs }
        : {}),
      ...(options.restartMaxBackoffMs !== undefined
        ? { restartMaxBackoffMs: options.restartMaxBackoffMs }
        : {}),
      ...(options.maxRestartsInWindow !== undefined
        ? { maxRestartsInWindow: options.maxRestartsInWindow }
        : {}),
      ...(options.env !== undefined ? { env: options.env } : {}),
      configStore: this.configStore,
      onStatusChange: (health) => {
        this.onHubEvent("mind.sidecar.status_changed", {
          sidecar: health as unknown as JsonObject,
        });
      },
      onServerRequest: (request) => this.handleServerRequest(request),
      onGatewayEvent: (notification) => {
        this.handleGatewayNotification(notification);
      },
      onGatewayDisconnect: (source) => {
        this.deltaCoalescer.flushAll();
        this.resetKanbanSummary();
        if (source === "interactive-ws") {
          this.clearAllLiveSessions();
        }
      },
      onKanbanEvent: (ev) => {
        void this.handleKanbanWsEvent(ev);
      },
      onKanbanConnected: () => {
        void this.emitKanbanBoardSynced();
      },
    });
  }

  async start(): Promise<MindSidecarHealth> {
    return await this.supervisor.start();
  }

  async stop(): Promise<void> {
    this.deltaCoalescer.flushAll();
    this.deltaCoalescer.dispose();
    this.clearAllLiveSessions();
    this.resetKanbanSummary();
    await this.supervisor.stop();
  }

  private resetKanbanSummary(): void {
    this.kanbanSummarySynced = false;
    this.kanbanTaskStatuses.clear();
  }

  getSidecarStatus(): MindSidecarStatusResult {
    return mindSidecarStatusResultSchema.parse({
      sidecar: this.supervisor.getHealth(),
    });
  }

  /**
   * Returns the Hub-authoritative active Mind turn ID for a given Mind session
   * (accepting either stored or live Hermes session IDs), or `undefined` if no turn is active.
   */
  getActiveTurnId(mindSessionId: string): string | undefined {
    const direct = this.activeTurnIdBySessionId.get(mindSessionId);
    if (direct !== undefined) {
      return direct;
    }
    const stored = this.liveToStoredSessionId.get(mindSessionId);
    if (stored !== undefined) {
      return this.activeTurnIdBySessionId.get(stored);
    }
    return undefined;
  }

  /**
   * Non-blocking cached Kanban task summary for `koto-context` `pre_llm_call` situation
   * snapshots. Updated live on board sync & Kanban events to avoid re-entrant Hermes RPC
   * deadlocks while an LLM turn is starting.
   */
  getSituationTaskSummary(): SituationTaskSummary {
    if (!this.kanbanSummarySynced || this.supervisor.getHealth().status !== "ready") {
      return {
        pendingReviewCount: 0,
        inProgressCount: 0,
        scheduledCount: 0,
        openCount: 0,
        available: false,
      };
    }
    let pendingReviewCount = 0;
    let inProgressCount = 0;
    let scheduledCount = 0;
    let openCount = 0;
    for (const status of this.kanbanTaskStatuses.values()) {
      if (status === "done" || status === "cancelled") {
        continue;
      }
      openCount += 1;
      if (status === "review") {
        pendingReviewCount += 1;
      } else if (status === "in_progress") {
        inProgressCount += 1;
      } else if (status === "scheduled") {
        scheduledCount += 1;
      }
    }
    return {
      pendingReviewCount,
      inProgressCount,
      scheduledCount,
      openCount,
      available: true,
    };
  }

  // ---- Mind Settings ----

  getMindSettings(_params: MindSettingsGetParams): MindSettingsGetResult {
    return mindSettingsGetResultSchema.parse({
      settings: this.configStore.getSettings(),
      sidecar: this.supervisor.getHealth(),
    });
  }

  async updateMindSettings(params: MindSettingsUpdateParams): Promise<MindSettingsUpdateResult> {
    const updated = this.configStore.updateSettings(params);

    // Settings (config.yaml, .env, SOUL.md) are already durably persisted in HERMES_HOME.
    // Sessions created with `follow_profile_config: true` re-read config.yaml automatically on each
    // turn. For API key changes in `.env`, avoid legacy `model.save_key` (which runs a slow remote
    // `build_models_payload` probe on Hermes's serial WS lane and can exceed client RPC timeouts).
    // Instead, trigger fast local `reload.env` (~0.3s, zero network) if a live session is already
    // attached, or defer it to the next session create/resume before `prompt.submit`.
    if (params.apiKey !== undefined) {
      this.envReloadPending = true;
      if (this.supervisor.getHealth().status === "ready") {
        const activeLiveSessionId = this.storedToLiveSessionId.values().next().value;
        if (typeof activeLiveSessionId === "string" && activeLiveSessionId.length > 0) {
          await this.reloadEnvForLiveSession(activeLiveSessionId, 3_000);
        }
      }
    }

    this.onHubEvent("mind.settings.updated", {
      settings: updated.settings as unknown as JsonObject,
    });

    return mindSettingsUpdateResultSchema.parse({
      settings: updated.settings,
    });
  }

  private async reloadEnvForLiveSession(liveSessionId: string, timeoutMs = 5_000): Promise<void> {
    if (!this.envReloadPending || this.supervisor.getHealth().status !== "ready") {
      return;
    }
    try {
      const gw = this.supervisor.getGatewayClient();
      await gw.call("reload.env", { session_id: liveSessionId }, timeoutMs);
      this.envReloadPending = false;
    } catch {
      // Non-fatal: .env is durably persisted on disk; retry on next live session turn.
    }
  }

  // ---- Mind Sessions ----

  async createMindSession(params: MindSessionCreateParams): Promise<MindSessionCreateResult> {
    const gw = this.supervisor.getGatewayClient();
    // Strictly match Hermes v1.0.0 CanonicalCreateParams (`hermes-gateway-v1`):
    // - `source` must be in {'cli', 'tui', 'gui', 'acp', 'tool', 'oneshot'} (never "koto")
    // - reasoning effort field is `reasoning` (not `reasoning_effort`)
    // - `follow_profile_config: true` makes sessions pick up live /data/hermes/config.yaml edits
    const createPayload: Record<string, unknown> = {
      source: "gui",
      ...(params.title !== undefined ? { title: params.title } : {}),
      ...(params.model !== undefined ? { model: params.model } : {}),
      ...(params.provider !== undefined ? { provider: params.provider } : {}),
      ...(params.reasoningEffort !== undefined ? { reasoning: params.reasoningEffort } : {}),
      ...(params.model === undefined && params.provider === undefined
        ? { follow_profile_config: true }
        : {}),
    };

    const raw = await gw.call("session.create", createPayload);
    const storedSessionId = String(raw.stored_session_id ?? raw.session_id ?? "");
    const liveSessionId = String(raw.session_id ?? storedSessionId);
    if (storedSessionId.length === 0) {
      throw new KotoTransportError(
        createKotoError("protocol_error", "Hermes session.create returned empty session_id", true),
      );
    }
    this.registerLiveSession(storedSessionId, liveSessionId);
    this.updateSessionMetaFromRaw(storedSessionId, raw);

    // Ensure any pending `.env` API key edit is loaded into Hermes before the first turn.
    await this.reloadEnvForLiveSession(liveSessionId);

    if (params.linkedTaskId !== undefined) {
      this.store.upsertMindTaskLink({
        taskId: params.linkedTaskId,
        mindSessionId: storedSessionId,
        nowMs: this.now(),
      });
    }

    if (params.pinnedFocus !== undefined && params.pinnedFocus.length > 0) {
      const canonicalPins = params.pinnedFocus.map((item) =>
        canonicalizeMindPinInput(this.store, item),
      );
      this.store.setMindSessionPins(storedSessionId, canonicalPins, this.now());
    }

    const nowIso = new Date(this.now()).toISOString();
    this.extractUnknownTurnFromRaw(storedSessionId, raw, nowIso, true);
    const rawMessages = Array.isArray(raw.messages) ? raw.messages : [];
    const messages = rawMessages
      .filter((m): m is Record<string, unknown> => typeof m === "object" && m !== null)
      .filter((m) => !isChildMessage(m))
      .map((m, idx) => this.normalizeMessage(storedSessionId, m, idx, nowIso));

    const info =
      typeof raw.info === "object" && raw.info !== null
        ? (raw.info as Record<string, unknown>)
        : {};
    const session = this.buildMindSession({
      sessionId: storedSessionId,
      title: normalizeMindSessionTitle(info.title, params.title ?? "Mind Session"),
      status: "idle",
      messageCount: typeof raw.message_count === "number" ? raw.message_count : messages.length,
      model: typeof info.model === "string" && info.model.length > 0 ? info.model : params.model,
      provider:
        typeof info.provider === "string" && info.provider.length > 0
          ? info.provider
          : params.provider,
      reasoningEffort:
        typeof info.reasoning_effort === "string" && info.reasoning_effort.length > 0
          ? info.reasoning_effort
          : params.reasoningEffort,
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    this.sessionCache.set(storedSessionId, session);
    this.onHubEvent(
      "mind.session.created",
      mindSessionUpdatedPayloadSchema.parse({ session }) as unknown as JsonObject,
    );

    if (params.initialPrompt !== undefined) {
      await this.sendMindMessage({
        sessionId: storedSessionId,
        text: params.initialPrompt,
        ...(params.references !== undefined ? { references: params.references } : {}),
      });
    }

    return mindSessionCreateResultSchema.parse({
      session: this.sessionCache.get(storedSessionId) ?? session,
      messages,
    });
  }

  async listMindSessions(params: MindSessionListParams): Promise<MindSessionListResult> {
    const gw = this.supervisor.getGatewayClient();
    const limit = params.limit ?? 200;
    const rawLive = await gw.call("session.list", {
      scope: "live",
      limit,
    });
    const rawStored = await gw
      .call("session.list", {
        scope: "stored",
        limit,
        ...(params.query !== undefined ? { query: params.query } : {}),
      })
      .catch(() => ({ sessions: [] }));

    const nowIso = new Date(this.now()).toISOString();
    const mergedById = new Map<string, MindSession>();
    const ingestRows = (rows: unknown, preferOverwrite: boolean): void => {
      if (!Array.isArray(rows)) {
        return;
      }
      for (const row of rows) {
        if (typeof row !== "object" || row === null) {
          continue;
        }
        const normalized = this.normalizeSessionRow(row as Record<string, unknown>, nowIso);
        if (normalized.sessionId.length === 0) {
          continue;
        }
        if (preferOverwrite || !mergedById.has(normalized.sessionId)) {
          mergedById.set(normalized.sessionId, normalized);
        }
      }
    };

    // Stored feed first, then live feed overwrites with freshest running/message state.
    ingestRows(rawStored.sessions, false);
    ingestRows(rawLive.sessions, true);

    let sessions = [...mergedById.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

    if (params.linkedTaskId !== undefined) {
      const linked = new Set(this.store.listLinkedMindSessionIds(params.linkedTaskId));
      sessions = sessions.filter((s) => linked.has(s.sessionId));
    }

    if (params.query !== undefined) {
      const needle = params.query.toLowerCase();
      sessions = sessions.filter((s) => s.title.toLowerCase().includes(needle));
    }

    if (sessions.length > limit) {
      sessions = sessions.slice(0, limit);
    }

    return mindSessionListResultSchema.parse({
      sessions,
      epochId: this.store.getEpochId(),
      hubSeq: this.store.getLatestSeq(),
    });
  }

  async getMindSession(params: MindSessionGetParams): Promise<MindSessionGetResult> {
    const gw = this.supervisor.getGatewayClient();
    const nowIso = new Date(this.now()).toISOString();

    // Ensure session is resumed if not currently attached so CanonicalSnapshot.pending
    // is inspected for crashed `status: "unknown"` admissions after a gateway restart.
    if (!this.storedToLiveSessionId.has(params.sessionId)) {
      await this.ensureLiveSession(params.sessionId);
    }

    const rawHistory = await gw.call("session.history", {
      session_id: params.sessionId,
    });

    const rawMessages = Array.isArray(rawHistory.messages) ? rawHistory.messages : [];
    this.deltaCoalescer.flushSession(params.sessionId);
    const timelines = this.store.mindTimelines(params.sessionId);
    const completed = new Map(
      timelines.filter((t) => !t.active).map((t) => [t.turnId, t.messages]),
    );
    const turnByRow = new Map(
      timelines.flatMap((t) => t.rowIds.map((id) => [id, t.turnId] as const)),
    );
    const inserted = new Set<string>();
    const history = rawMessages
      .filter((m): m is Record<string, unknown> => typeof m === "object" && m !== null)
      .filter((m) => !isChildMessage(m))
      .map((m, idx) => {
        const rowId = m.row_id ?? m._row_id;
        const turnId = typeof rowId === "number" ? turnByRow.get(rowId) : undefined;
        return this.normalizeMessage(
          params.sessionId,
          turnId ? { ...m, turn_id: turnId } : m,
          idx,
          nowIso,
        );
      });
    const replies = new Set(
      history.filter((m) => m.role === "assistant" || m.role === "tool").map((m) => m.turnId),
    );
    const messages = history
      .flatMap((m) => {
        if (!m.turnId || !completed.has(m.turnId) || m.role === "system") return [m];
        if (m.role === "user") {
          // An interrupted turn can have only a user row in Hermes history.
          if (replies.has(m.turnId) || inserted.has(m.turnId)) return [m];
          inserted.add(m.turnId);
          return [m, ...(completed.get(m.turnId) ?? [])];
        }
        if (inserted.has(m.turnId)) return [];
        inserted.add(m.turnId);
        return completed.get(m.turnId) ?? [];
      })
      .filter(
        (m, index, rows) =>
          m.questionRequest?.status === "pending" ||
          index >= rows.length - (params.limit ?? Infinity),
      );

    // Also inspect any pending/unknown metadata returned by session.history
    this.extractUnknownTurnFromRaw(params.sessionId, rawHistory, nowIso, true);

    let session = this.sessionCache.get(params.sessionId);
    if (session === undefined) {
      const list = await this.listMindSessions({});
      session = list.sessions.find((s) => s.sessionId === params.sessionId);
    }

    const active = timelines.findLast((t) => t.active);
    if (active && session?.status === "running" && !this.drafts.has(params.sessionId))
      this.drafts.set(
        params.sessionId,
        new MindTimeline(
          params.sessionId,
          active.turnId,
          active.messages.filter((m) => m.questionRequest?.status !== "pending"),
        ),
      );
    const unknownTurn = this.unknownTurns.get(params.sessionId);
    const resolvedSession = this.buildMindSession({
      sessionId: params.sessionId,
      title: session?.title ?? "Mind Session",
      status: unknownTurn !== undefined ? "unknown_turn" : (session?.status ?? "idle"),
      messageCount:
        typeof rawHistory.count === "number"
          ? rawHistory.count
          : Math.max(messages.length, session?.messageCount ?? 0),
      ...(session?.model !== undefined ? { model: session.model } : {}),
      ...(session?.provider !== undefined ? { provider: session.provider } : {}),
      ...(session?.reasoningEffort !== undefined
        ? { reasoningEffort: session.reasoningEffort }
        : {}),
      createdAt: session?.createdAt ?? nowIso,
      updatedAt: session?.updatedAt ?? nowIso,
    });
    this.sessionCache.set(params.sessionId, resolvedSession);

    return mindSessionGetResultSchema.parse({
      session: resolvedSession,
      messages,
      activeMessages: this.drafts.get(params.sessionId)?.visibleRows ?? [],
      ...(unknownTurn !== undefined ? { unknownTurn } : {}),
      pinnedFocus: resolvedSession.pinnedFocus ?? [],
    });
  }

  private readonly clarifications = new Map<
    string,
    {
      request: RuntimeRequest;
      reply: Promise<Record<string, unknown>>;
      settle: (result: Record<string, unknown>) => void;
    }
  >();

  private handleServerRequest({ method, id, params }: HermesServerRequest) {
    if (method === "approval")
      return { choice: "deny", reason: "No interactive approval handler attached" };
    if (method !== "clarify") throw Error("Unsupported server request");
    const group = nativeQuestions(params.questions);
    const sessionId =
      typeof params.session_id === "string" ? this.resolveStoredSessionId(params.session_id) : "";
    const draft =
      this.drafts.get(sessionId) ??
      (this.activeTurnIdBySessionId.has(sessionId) ? this.timeline(sessionId) : undefined);
    if (!group || !draft || !sessionId || isChildMessage(params))
      return { outcome: "cancelled", answers: null };
    const requestId = `clarify:${id}`;
    const duplicate = this.clarifications.get(requestId);
    if (duplicate) return duplicate.reply;
    const { promise: reply, resolve: settle } = Promise.withResolvers<Record<string, unknown>>();
    const createdAt = new Date(this.now()).toISOString();
    const request: RuntimeRequest = {
      sessionId,
      turnId: draft.turnId,
      requestId,
      createdAt,
      kind: "elicitation",
      status: "pending",
      title: "补充提问",
      options: [],
      requestedSchema: { ...group, async: false },
    };
    const existing = draft.rows.find((m) => m.questionRequest?.requestId === requestId);
    if (existing) existing.questionRequest = request;
    else
      draft.rows.push({
        messageId: draft.turnId + ":" + requestId,
        sessionId,
        turnId: draft.turnId,
        createdAt,
        role: "assistant",
        text: "",
        status: "complete",
        questionRequest: request,
      });
    this.clarifications.set(requestId, { request, settle, reply });
    this.publishClarification(request);
    return reply;
  }

  private publishClarification(request: RuntimeRequest) {
    const { sessionId, turnId, requestId, status } = request;
    const draft = this.drafts.get(sessionId);
    if (!draft || draft.turnId !== turnId) return;
    this.store.saveMindTimeline(sessionId, turnId, true, draft.rows);
    this.onMindEphemeral(
      sessionId,
      "mind.tool.progress",
      mindToolProgressPayloadSchema.parse({
        sessionId,
        turnId,
        toolName: "clarify",
        toolCallId: requestId,
        status,
        timeline: draft.visibleRows,
      }) as unknown as JsonObject,
    );
  }

  private cancelClarifications(sessionId?: string, requestId?: string, reason = "interrupted") {
    for (const [id, { request, settle }] of this.clarifications) {
      if ((sessionId && request.sessionId !== sessionId) || (requestId && id !== requestId))
        continue;
      this.clarifications.delete(id);
      request.status = "cancelled";
      request.resolvedAt = new Date(this.now()).toISOString();
      request.resolutionReason = reason;
      settle({ outcome: reason === "timeout" ? "timed_out" : "cancelled", answers: null });
      this.publishClarification(request);
    }
  }

  private readonly answering = new Set<string>();

  async sendMindMessage(
    params: MindSessionSendParams,
    clientActionId?: string,
  ): Promise<MindSessionSendResult> {
    const response = params.questionResponse;
    if (!response) return this.submitMindMessage(params);
    const pending = this.clarifications.get(response.requestId);
    if (pending && pending.request.sessionId === params.sessionId) {
      const { request, settle } = pending;
      mindAnswerText(request, response);
      const answers = Object.fromEntries(
        Object.entries(response.responsePayload).map(([key, value]) => [
          key,
          Array.isArray(value) ? JSON.stringify(value) : value,
        ]),
      );
      this.clarifications.delete(request.requestId);
      request.status = "resolved";
      request.decision = response.decision;
      request.responsePayload = response.responsePayload;
      if (clientActionId) request.resolvedByClientActionId = clientActionId;
      request.resolvedAt = new Date(this.now()).toISOString();
      settle(
        response.decision === "accept"
          ? { outcome: "submitted", answers }
          : { outcome: "cancelled", answers: null },
      );
      this.publishClarification(request);
      return { sessionId: params.sessionId, turnId: request.turnId, status: "streaming" };
    }
    const key = JSON.stringify([params.sessionId, response.requestId]);
    const timeline = this.store
      .mindTimelines(params.sessionId)
      .find(
        (t) =>
          !t.active && t.messages.some((m) => m.questionRequest?.requestId === response.requestId),
      );
    const request = timeline?.messages.find(
      (m) => m.questionRequest?.requestId === response.requestId,
    )?.questionRequest;
    if (!timeline || !request || request.status !== "pending" || this.answering.has(key))
      throw new KotoTransportError(
        createKotoError("conflict", "这组问题已有人回答，请刷新会话。", false),
      );
    const text = mindAnswerText(request, response);
    this.answering.add(key);
    try {
      return await this.submitMindMessage(
        { sessionId: params.sessionId, text },
        () => {
          request.status = "resolved";
          request.decision = response.decision;
          request.responsePayload = response.responsePayload;
          request.resolvedAt = new Date(this.now()).toISOString();
          if (clientActionId) request.resolvedByClientActionId = clientActionId;
          this.store.saveMindTimeline(
            params.sessionId,
            timeline.turnId,
            false,
            timeline.messages,
            timeline.rowIds,
          );
        },
        key,
      );
    } finally {
      this.answering.delete(key);
    }
  }

  private async submitMindMessage(
    params: MindSessionSendParams,
    onAccepted?: () => void,
    submissionId?: string,
  ): Promise<MindSessionSendResult> {
    const gw = this.supervisor.getGatewayClient();
    if (params.linkedTaskId !== undefined) {
      this.store.upsertMindTaskLink({
        taskId: params.linkedTaskId,
        mindSessionId: params.sessionId,
        nowMs: this.now(),
      });
    }

    const liveSessionId = await this.ensureLiveSession(params.sessionId);
    await this.reloadEnvForLiveSession(liveSessionId);

    // Automatically resolve message-level explicit/inline @koto:// references and session-level pinned focus.
    const pinnedFocus = this.store.listMindSessionPins(params.sessionId);
    const resolvedContext = await resolveMindContextReferences({
      store: this.store,
      // Question wording comes from the assistant. Never expand its inline references.
      text: submissionId ? "" : params.text,
      ...(params.references !== undefined ? { explicitReferences: params.references } : {}),
      pinnedFocus,
      getKanbanTask: async (taskId) => {
        try {
          const kb = this.supervisor.getKanbanBridge();
          return await kb.getTask(taskId, this.store.listLinkedMindSessionIds(taskId));
        } catch {
          return undefined;
        }
      },
    });

    const textWithAttachments = this.formatPromptTextWithAttachments(
      params.text,
      params.attachmentIds,
    );
    const promptText =
      resolvedContext.contextBlock !== undefined
        ? `${resolvedContext.contextBlock}\n\n${textWithAttachments}`
        : textWithAttachments;

    // Canonical Hermes v1.0.0 `prompt.submit` strictly requires a non-empty `submission_id`.
    const raw = await gw.call("prompt.submit", {
      session_id: liveSessionId,
      text: promptText,
      ...(gw.capabilities?.canonical_clarify_batch === true ? { clarify_batch: true } : {}),
      submission_id: submissionId ?? `sub-${randomUUID()}`,
    });
    this.updateSessionMetaFromRaw(params.sessionId, raw);

    const status = normalizeMindTurnStatus(raw.status ?? "streaming");
    if (mindSendAccepted(status)) onAccepted?.();
    const turnId =
      typeof raw.turn_id === "string" && raw.turn_id.length > 0
        ? raw.turn_id
        : typeof raw.admission_id === "string" && raw.admission_id.length > 0
          ? raw.admission_id
          : undefined;
    const admissionId = typeof raw.admission_id === "string" ? raw.admission_id : undefined;
    if (
      turnId !== undefined &&
      (status === "streaming" || status === "queued" || status === "steered")
    ) {
      this.activeTurnIdBySessionId.set(params.sessionId, turnId);
    }

    const existing = this.sessionCache.get(params.sessionId);
    if (existing !== undefined) {
      const updated = this.buildMindSession({
        ...existing,
        status:
          status === "streaming" || status === "queued" || status === "steered"
            ? "running"
            : existing.status,
        messageCount: existing.messageCount + 1,
        updatedAt: new Date(this.now()).toISOString(),
      });
      this.sessionCache.set(params.sessionId, updated);
      this.onHubEvent(
        "mind.session.updated",
        mindSessionUpdatedPayloadSchema.parse({ session: updated }) as unknown as JsonObject,
      );
    }

    return mindSessionSendResultSchema.parse({
      sessionId: params.sessionId,
      ...(turnId !== undefined ? { turnId } : {}),
      ...(admissionId !== undefined ? { admissionId } : {}),
      status,
      ...(resolvedContext.references.length > 0
        ? { resolvedReferences: resolvedContext.references }
        : {}),
    });
  }

  // ---- Mind Session Pin Focus (@koto:// session-level focus) ----

  listMindSessionPins(params: MindSessionPinListParams): MindSessionPinListResult {
    return mindSessionPinListResultSchema.parse({
      sessionId: params.sessionId,
      pinnedFocus: this.store.listMindSessionPins(params.sessionId),
      epochId: this.store.getEpochId(),
      hubSeq: this.store.getLatestSeq(),
    });
  }

  addMindSessionPin(params: MindSessionPinAddParams): MindSessionPinAddResult {
    const canonical = canonicalizeMindPinInput(this.store, {
      uri: params.uri,
      ...(params.label !== undefined ? { label: params.label } : {}),
    });
    const nowMs = this.now();
    const { pinned, pinnedFocus } = this.store.upsertMindSessionPin({
      mindSessionId: params.sessionId,
      ...canonical,
      nowMs,
    });
    this.emitPinsUpdated(params.sessionId, pinnedFocus, nowMs);
    return mindSessionPinAddResultSchema.parse({
      sessionId: params.sessionId,
      pinned,
      pinnedFocus,
      epochId: this.store.getEpochId(),
      hubSeq: this.store.getLatestSeq(),
    });
  }

  removeMindSessionPin(params: MindSessionPinRemoveParams): MindSessionPinRemoveResult {
    const canonical = canonicalizeMindPinInput(this.store, { uri: params.uri });
    let outcome = this.store.removeMindSessionPin(params.sessionId, canonical);
    if (!outcome.removed && canonical.uri !== params.uri.trim()) {
      const normalizedRaw = params.uri.trim().replace(/^@/, "");
      outcome = this.store.removeMindSessionPin(params.sessionId, normalizedRaw);
    }
    if (outcome.removed) {
      this.emitPinsUpdated(params.sessionId, outcome.pinnedFocus, this.now());
    }
    return mindSessionPinRemoveResultSchema.parse({
      sessionId: params.sessionId,
      uri: canonical.uri,
      removed: outcome.removed,
      pinnedFocus: outcome.pinnedFocus,
      epochId: this.store.getEpochId(),
      hubSeq: this.store.getLatestSeq(),
    });
  }

  setMindSessionPins(params: MindSessionPinSetParams): MindSessionPinSetResult {
    const canonicalItems = params.items.map((item) => canonicalizeMindPinInput(this.store, item));
    const nowMs = this.now();
    const pinnedFocus = this.store.setMindSessionPins(params.sessionId, canonicalItems, nowMs);
    this.emitPinsUpdated(params.sessionId, pinnedFocus, nowMs);
    return mindSessionPinSetResultSchema.parse({
      sessionId: params.sessionId,
      pinnedFocus,
      epochId: this.store.getEpochId(),
      hubSeq: this.store.getLatestSeq(),
    });
  }

  private emitPinsUpdated(
    sessionId: string,
    pinnedFocus: MindSessionPinListResult["pinnedFocus"],
    nowMs: number,
  ): void {
    const updatedAt = new Date(nowMs).toISOString();
    this.onHubEvent(
      "mind.session.pins.updated",
      mindSessionPinsUpdatedPayloadSchema.parse({
        sessionId,
        pinnedFocus,
        updatedAt,
      }) as unknown as JsonObject,
    );
    const existing = this.sessionCache.get(sessionId);
    if (existing !== undefined) {
      const updated = this.buildMindSession({
        ...existing,
        updatedAt,
      });
      this.sessionCache.set(sessionId, updated);
      this.onHubEvent(
        "mind.session.updated",
        mindSessionUpdatedPayloadSchema.parse({ session: updated }) as unknown as JsonObject,
      );
    }
  }

  async interruptMindSession(
    params: MindSessionInterruptParams,
  ): Promise<MindSessionInterruptResult> {
    const gw = this.supervisor.getGatewayClient();
    this.deltaCoalescer.flushSession(params.sessionId);
    const liveSessionId = await this.ensureLiveSession(params.sessionId);
    const meta = await this.requireSessionMeta(params.sessionId);
    let raw: Record<string, unknown>;
    try {
      raw = await gw.call("session.interrupt", {
        session_id: liveSessionId,
        execution_generation: meta.executionGeneration,
      });
    } catch (err) {
      if (this.tryRefreshMetaFromConflictError(params.sessionId, err)) {
        const refreshed = this.sessionMeta.get(params.sessionId);
        raw = await gw.call("session.interrupt", {
          session_id: liveSessionId,
          execution_generation: refreshed?.executionGeneration ?? meta.executionGeneration,
        });
      } else {
        throw err;
      }
    }
    this.updateSessionMetaFromRaw(params.sessionId, raw);

    const interrupted = raw.interrupted !== false;
    if (interrupted) this.cancelClarifications(params.sessionId);
    const status =
      typeof raw.status === "string" && raw.status.length > 0
        ? raw.status
        : typeof raw.execution_state === "string" && raw.execution_state.length > 0
          ? raw.execution_state
          : "interrupted";

    this.activeTurnIdBySessionId.delete(params.sessionId);
    const existing = this.sessionCache.get(params.sessionId);
    if (existing !== undefined) {
      const updated = this.buildMindSession({
        ...existing,
        status: "idle",
        updatedAt: new Date(this.now()).toISOString(),
      });
      this.sessionCache.set(params.sessionId, updated);
      this.onHubEvent(
        "mind.session.updated",
        mindSessionUpdatedPayloadSchema.parse({ session: updated }) as unknown as JsonObject,
      );
    }

    return mindSessionInterruptResultSchema.parse({
      sessionId: params.sessionId,
      interrupted,
      status,
    });
  }

  async deleteMindSession(params: MindSessionDeleteParams): Promise<MindSessionDeleteResult> {
    const gw = this.supervisor.getGatewayClient();
    this.deltaCoalescer.flushSession(params.sessionId);

    const liveSessionId = await this.ensureLiveSession(params.sessionId);
    const meta = await this.requireSessionMeta(params.sessionId);
    const subscriptionId = meta.subscriptionId;

    // Canonical Hermes v1.0.0 deletes sessions via `session.mutate(operation="delete")`
    // fenced by `expected_revision` and `expected_generation`.
    await this.callCanonicalSessionMutate({
      storedSessionId: params.sessionId,
      operation: "delete",
      payload: {},
      includeGeneration: true,
    });

    if (subscriptionId !== undefined && subscriptionId.length > 0) {
      await gw
        .call("session.detach", {
          session_id: liveSessionId,
          subscription_id: subscriptionId,
        })
        .catch(() => {});
    }

    this.clearLiveSession(params.sessionId);
    this.drafts.delete(params.sessionId);
    this.store.clearMindTimelines(params.sessionId);
    this.sessionCache.delete(params.sessionId);
    this.unknownTurns.delete(params.sessionId);
    this.store.deleteLinksForMindSession(params.sessionId);
    this.store.deletePinsForMindSession(params.sessionId);

    this.onHubEvent(
      "mind.session.deleted",
      mindSessionDeletedPayloadSchema.parse({
        sessionId: params.sessionId,
      }) as unknown as JsonObject,
    );

    return mindSessionDeleteResultSchema.parse({
      sessionId: params.sessionId,
      deleted: true,
    });
  }

  async renameMindSession(params: MindSessionRenameParams): Promise<MindSessionRenameResult> {
    await this.ensureLiveSession(params.sessionId);
    const raw = await this.callCanonicalSessionMutate({
      storedSessionId: params.sessionId,
      operation: "rename",
      payload: { title: params.title },
      includeGeneration: false,
    });

    const nowIso = new Date(this.now()).toISOString();
    const title = normalizeMindSessionTitle(raw.title, params.title);
    this.activeTurnIdBySessionId.delete(params.sessionId);
    const existing = this.sessionCache.get(params.sessionId);
    const updated = this.buildMindSession({
      sessionId: params.sessionId,
      title,
      status: existing?.status ?? "idle",
      messageCount: existing?.messageCount ?? 0,
      ...(existing?.model !== undefined ? { model: existing.model } : {}),
      ...(existing?.provider !== undefined ? { provider: existing.provider } : {}),
      ...(existing?.reasoningEffort !== undefined
        ? { reasoningEffort: existing.reasoningEffort }
        : {}),
      createdAt: existing?.createdAt ?? nowIso,
      updatedAt: nowIso,
    });
    this.sessionCache.set(params.sessionId, updated);

    const parsedPayload = mindSessionUpdatedPayloadSchema.safeParse({ session: updated });
    if (parsedPayload.success) {
      this.onHubEvent("mind.session.updated", parsedPayload.data as unknown as JsonObject);
    }

    return mindSessionRenameResultSchema.parse({
      session: updated,
    });
  }

  async resolveUnknownPrompt(
    params: MindPromptResolveUnknownParams,
  ): Promise<MindPromptResolveUnknownResult> {
    const gw = this.supervisor.getGatewayClient();
    this.deltaCoalescer.flushSession(params.sessionId);
    const liveSessionId = await this.ensureLiveSession(params.sessionId);
    // Exact Hermes v1.0.0 PromptResolveUnknownParams contract from gateway-contract.openrpc.json.
    const raw = await gw.call("prompt.resolve_unknown", {
      session_id: liveSessionId,
      admission_id: params.admissionId,
      execution_generation: params.executionGeneration,
    });

    const result = mindPromptResolveUnknownResultSchema.parse({
      sessionId: params.sessionId,
      admissionId: typeof raw.admission_id === "string" ? raw.admission_id : params.admissionId,
      executionGeneration:
        typeof raw.execution_generation === "number"
          ? raw.execution_generation
          : params.executionGeneration,
      status: normalizeMindAdmissionStatus(raw.status),
      ...(typeof raw.outcome === "string" ? { outcome: raw.outcome } : {}),
      ...(typeof raw.authority_epoch === "number" ? { authorityEpoch: raw.authority_epoch } : {}),
      ...(typeof raw.sequence === "number" ? { sequence: raw.sequence } : {}),
    });

    this.unknownTurns.delete(params.sessionId);

    this.activeTurnIdBySessionId.delete(params.sessionId);
    const existing = this.sessionCache.get(params.sessionId);
    if (existing !== undefined) {
      const updated = this.buildMindSession({
        ...existing,
        status: "idle",
        updatedAt: new Date(this.now()).toISOString(),
      });
      this.sessionCache.set(params.sessionId, updated);
      this.onHubEvent(
        "mind.session.updated",
        mindSessionUpdatedPayloadSchema.parse({ session: updated }) as unknown as JsonObject,
      );
    }

    this.onHubEvent("mind.turn.resolved_unknown", result as unknown as JsonObject);
    return result;
  }

  // ---- Primary Task Kanban Board ----

  async getKanbanBoard(params: KanbanBoardGetParams): Promise<KanbanBoardGetResult> {
    const kb = this.supervisor.getKanbanBridge();
    const raw = await kb.getBoard((taskId) => this.store.listLinkedMindSessionIds(taskId));
    this.latestKanbanEventId = Math.max(this.latestKanbanEventId, raw.latestEventId);
    this.kanbanTaskStatuses.clear();
    for (const t of raw.tasks) {
      this.kanbanTaskStatuses.set(t.taskId, t.status);
    }
    this.kanbanSummarySynced = true;

    let tasks = [...raw.tasks];
    if (params.includeDone === false) {
      tasks = tasks.filter((t) => t.status !== "done" && t.status !== "cancelled");
    }
    if (params.status !== undefined) {
      tasks = tasks.filter((t) => t.status === params.status);
    }

    const counts = new Map<KanbanTaskStatus, number>();
    for (const task of tasks) {
      counts.set(task.status, (counts.get(task.status) ?? 0) + 1);
    }

    const columns: KanbanBoardColumn[] = raw.columns.map((col) => ({
      status: col.status,
      title: col.title,
      taskCount: counts.get(col.status) ?? 0,
    }));

    return kanbanBoardGetResultSchema.parse({
      board: {
        boardId: "primary",
        columns,
        tasks,
        latestKanbanEventId: this.latestKanbanEventId,
        unreadCount: this.unreadKanbanCount,
        epochId: this.store.getEpochId(),
        hubSeq: this.store.getLatestSeq(),
        updatedAt: new Date(this.now()).toISOString(),
      },
    });
  }

  async getKanbanTask(params: KanbanTaskGetParams): Promise<KanbanTaskGetResult> {
    const kb = this.supervisor.getKanbanBridge();
    const task = await kb.getTask(
      params.taskId,
      this.store.listLinkedMindSessionIds(params.taskId),
    );
    return kanbanTaskGetResultSchema.parse({ task });
  }

  async createKanbanTask(params: KanbanTaskCreateParams): Promise<KanbanTaskCreateResult> {
    const kb = this.supervisor.getKanbanBridge();
    const task = await kb.createTask(params);
    if (this.kanbanSummarySynced) {
      this.kanbanTaskStatuses.set(task.taskId, task.status);
    }
    return kanbanTaskCreateResultSchema.parse({ task });
  }

  async updateKanbanTask(params: KanbanTaskUpdateParams): Promise<KanbanTaskUpdateResult> {
    const kb = this.supervisor.getKanbanBridge();
    const task = await kb.updateTask(params, this.store.listLinkedMindSessionIds(params.taskId));
    if (this.kanbanSummarySynced) {
      this.kanbanTaskStatuses.set(task.taskId, task.status);
    }
    return kanbanTaskUpdateResultSchema.parse({ task });
  }

  async transitionKanbanTask(
    params: KanbanTaskTransitionParams,
  ): Promise<KanbanTaskTransitionResult> {
    const kb = this.supervisor.getKanbanBridge();
    const task = await kb.transitionTask(
      params,
      this.store.listLinkedMindSessionIds(params.taskId),
    );
    if (this.kanbanSummarySynced) {
      this.kanbanTaskStatuses.set(task.taskId, task.status);
    }
    return kanbanTaskTransitionResultSchema.parse({ task });
  }

  async scheduleKanbanTask(params: KanbanTaskScheduleParams): Promise<KanbanTaskScheduleResult> {
    const kb = this.supervisor.getKanbanBridge();
    const task = await kb.scheduleTask(params, this.store.listLinkedMindSessionIds(params.taskId));
    if (this.kanbanSummarySynced) {
      this.kanbanTaskStatuses.set(task.taskId, task.status);
    }
    return kanbanTaskScheduleResultSchema.parse({ task });
  }

  async addKanbanTaskComment(
    params: KanbanTaskCommentAddParams,
  ): Promise<KanbanTaskCommentAddResult> {
    const kb = this.supervisor.getKanbanBridge();
    const result = await kb.addComment(params, this.store.listLinkedMindSessionIds(params.taskId));
    if (this.kanbanSummarySynced) {
      this.kanbanTaskStatuses.set(result.task.taskId, result.task.status);
    }
    return kanbanTaskCommentAddResultSchema.parse(result);
  }

  async deleteKanbanTask(params: KanbanTaskDeleteParams): Promise<KanbanTaskDeleteResult> {
    const kb = this.supervisor.getKanbanBridge();
    await kb.deleteTask(params.taskId);
    this.kanbanTaskStatuses.delete(params.taskId);
    this.store.deleteLinksForTask(params.taskId);
    return kanbanTaskDeleteResultSchema.parse({
      taskId: params.taskId,
      deleted: true,
    });
  }

  /**
   * One-click create or switch into an interactive Mind Session linked to a Kanban Task,
   * automatically injecting a structured `koto://kanban/<taskId>` reference (with summary
   * and comment context) and persisting bidirectional `taskId <-> mindSessionId` links.
   * NEVER attaches to Hermes's internal Kanban worker execution session.
   */
  async openMindSessionForTask(
    params: KanbanTaskOpenMindSessionParams,
  ): Promise<KanbanTaskOpenMindSessionResult> {
    const kb = this.supervisor.getKanbanBridge();
    const existingTask = await kb.getTask(
      params.taskId,
      this.store.listLinkedMindSessionIds(params.taskId),
    );
    const injectedReference = formatKanbanTaskReference(existingTask);

    let session: MindSession | undefined;
    let created = false;

    if (params.mindSessionId !== undefined) {
      const detail = await this.getMindSession({ sessionId: params.mindSessionId });
      session = detail.session;
    } else if (params.createNew !== true && existingTask.linkedMindSessionIds.length > 0) {
      const liveList = await this.listMindSessions({});
      const liveMap = new Map(liveList.sessions.map((s) => [s.sessionId, s]));
      for (const candidateId of existingTask.linkedMindSessionIds) {
        const candidate = liveMap.get(candidateId);
        if (candidate !== undefined) {
          session = candidate;
          break;
        }
      }
    }

    const taskUri = formatKotoUri({ kind: "kanban", taskId: existingTask.taskId });
    if (session === undefined) {
      // Pin `koto://kanban/<taskId>` on the new session instead of passing non-canonical
      // `messages` to `session.create` (which Hermes v1.0.0 CanonicalCreateParams forbids).
      const createdRes = await this.createMindSession({
        title: `Task: ${existingTask.title}`,
        linkedTaskId: existingTask.taskId,
        pinnedFocus: [{ uri: taskUri, label: existingTask.title }],
      });
      session = createdRes.session;
      created = true;
    }

    const link = this.store.upsertMindTaskLink({
      taskId: existingTask.taskId,
      mindSessionId: session.sessionId,
      taskTitle: existingTask.title,
      nowMs: this.now(),
    });

    // If caller supplied an initialPrompt, sendMindMessage resolves either the newly pinned
    // session focus (when `created`) or the explicit task reference (for existing sessions)
    // without duplicating the reference block.
    if (params.initialPrompt !== undefined) {
      await this.sendMindMessage({
        sessionId: session.sessionId,
        text: params.initialPrompt,
        linkedTaskId: existingTask.taskId,
        ...(!created
          ? {
              references: [
                {
                  uri: taskUri,
                  label: existingTask.title,
                },
              ],
            }
          : {}),
      });
    }

    // Refresh bidirectional associations on both Task and MindSession views
    const linkedSessionIds = this.store.listLinkedMindSessionIds(existingTask.taskId);
    const refreshedTask: KanbanTask = {
      ...existingTask,
      uri: formatKotoUri({ kind: "kanban", taskId: existingTask.taskId }),
      linkedMindSessionIds: linkedSessionIds,
    };

    const cachedSession = this.sessionCache.get(session.sessionId) ?? session;
    const refreshedSession = this.buildMindSession({
      ...cachedSession,
      updatedAt: new Date(this.now()).toISOString(),
    });
    this.sessionCache.set(refreshedSession.sessionId, refreshedSession);

    this.onHubEvent(
      "mind.session.updated",
      mindSessionUpdatedPayloadSchema.parse({ session: refreshedSession }) as unknown as JsonObject,
    );
    this.onHubEvent(
      "kanban.task.updated",
      kanbanTaskEventPayloadSchema.parse({
        task: refreshedTask,
        unreadCount: this.unreadKanbanCount,
      }) as unknown as JsonObject,
    );

    return kanbanTaskOpenMindSessionResultSchema.parse({
      task: refreshedTask,
      session: refreshedSession,
      injectedReference,
      created,
      link,
    });
  }

  // ---- Session Lifecycle Helpers ----

  private registerLiveSession(storedSessionId: string, liveSessionId: string): void {
    const prevLive = this.storedToLiveSessionId.get(storedSessionId);
    if (prevLive !== undefined && prevLive !== liveSessionId) {
      this.liveToStoredSessionId.delete(prevLive);
    }
    this.storedToLiveSessionId.set(storedSessionId, liveSessionId);
    this.liveToStoredSessionId.set(liveSessionId, storedSessionId);
  }

  private clearLiveSession(storedSessionId: string): void {
    this.cancelClarifications(storedSessionId);
    const liveId = this.storedToLiveSessionId.get(storedSessionId);
    this.storedToLiveSessionId.delete(storedSessionId);
    if (liveId !== undefined) {
      this.liveToStoredSessionId.delete(liveId);
    }
    this.sessionMeta.delete(storedSessionId);
    this.activeTurnIdBySessionId.delete(storedSessionId);
    this.inFlightResumes.delete(storedSessionId);
  }

  private clearAllLiveSessions(): void {
    this.cancelClarifications();
    this.storedToLiveSessionId.clear();
    this.liveToStoredSessionId.clear();
    this.sessionMeta.clear();
    this.activeTurnIdBySessionId.clear();
    this.inFlightResumes.clear();
  }

  private updateSessionMetaFromRaw(storedSessionId: string, raw: Record<string, unknown>): void {
    const existing = this.sessionMeta.get(storedSessionId) ?? {
      revision: 0,
      executionGeneration: 0,
    };
    const next: LiveSessionMeta = { ...existing };
    if (typeof raw.revision === "number" && Number.isInteger(raw.revision) && raw.revision >= 0) {
      next.revision = raw.revision;
    }
    if (
      typeof raw.execution_generation === "number" &&
      Number.isInteger(raw.execution_generation) &&
      raw.execution_generation >= 0
    ) {
      next.executionGeneration = raw.execution_generation;
    }
    if (typeof raw.subscription_id === "string" && raw.subscription_id.length > 0) {
      next.subscriptionId = raw.subscription_id;
    }
    this.sessionMeta.set(storedSessionId, next);
  }

  private async requireSessionMeta(storedSessionId: string): Promise<LiveSessionMeta> {
    const existing = this.sessionMeta.get(storedSessionId);
    if (existing !== undefined) {
      return existing;
    }
    await this.ensureLiveSession(storedSessionId);
    return (
      this.sessionMeta.get(storedSessionId) ?? {
        revision: 0,
        executionGeneration: 0,
      }
    );
  }

  private tryRefreshMetaFromConflictError(storedSessionId: string, err: unknown): boolean {
    if (!isKotoTransportError(err) || err.kotoError.code !== "conflict") {
      return false;
    }
    const details = err.kotoError.details;
    if (details === undefined) {
      return false;
    }
    const reason = details.hermesReason;
    if (reason !== "revision_conflict" && reason !== "stale_generation") {
      return false;
    }
    const existing = this.sessionMeta.get(storedSessionId) ?? {
      revision: 0,
      executionGeneration: 0,
    };
    const next: LiveSessionMeta = { ...existing };
    let updated = false;
    if (typeof details.hermesRevision === "number" && Number.isInteger(details.hermesRevision)) {
      next.revision = details.hermesRevision;
      updated = true;
    }
    if (
      typeof details.hermesExecutionGeneration === "number" &&
      Number.isInteger(details.hermesExecutionGeneration)
    ) {
      next.executionGeneration = details.hermesExecutionGeneration;
      updated = true;
    }
    if (updated) {
      this.sessionMeta.set(storedSessionId, next);
    }
    return updated;
  }

  private async callCanonicalSessionMutate(options: {
    readonly storedSessionId: string;
    readonly operation: string;
    readonly payload: Record<string, unknown>;
    readonly includeGeneration: boolean;
  }): Promise<Record<string, unknown>> {
    const gw = this.supervisor.getGatewayClient();
    const attempt = async (meta: LiveSessionMeta): Promise<Record<string, unknown>> => {
      const reqParams: Record<string, unknown> = {
        session_id: options.storedSessionId,
        request_id: `mut-${randomUUID()}`,
        expected_revision: meta.revision,
        operation: options.operation,
        payload: options.payload,
        ...(options.includeGeneration ? { expected_generation: meta.executionGeneration } : {}),
      };
      return await gw.call("session.mutate", reqParams);
    };

    const meta = await this.requireSessionMeta(options.storedSessionId);
    let raw: Record<string, unknown>;
    try {
      raw = await attempt(meta);
    } catch (err) {
      if (this.tryRefreshMetaFromConflictError(options.storedSessionId, err)) {
        const refreshed = await this.requireSessionMeta(options.storedSessionId);
        raw = await attempt(refreshed);
      } else {
        throw err;
      }
    }
    this.updateSessionMetaFromRaw(options.storedSessionId, raw);
    return raw;
  }

  private resolveStoredSessionId(rawSessionId: string, payload?: Record<string, unknown>): string {
    if (
      payload !== undefined &&
      typeof payload.stored_session_id === "string" &&
      payload.stored_session_id.length > 0
    ) {
      return payload.stored_session_id;
    }
    const mapped = this.liveToStoredSessionId.get(rawSessionId);
    if (mapped !== undefined) {
      return mapped;
    }
    if (payload !== undefined && typeof payload.ref === "object" && payload.ref !== null) {
      const refId = (payload.ref as Record<string, unknown>).session_id;
      if (typeof refId === "string" && refId.length > 0) {
        return this.liveToStoredSessionId.get(refId) ?? refId;
      }
    }
    return rawSessionId;
  }

  private async ensureLiveSession(storedSessionId: string): Promise<string> {
    const existing = this.storedToLiveSessionId.get(storedSessionId);
    if (existing !== undefined) {
      return existing;
    }

    const inFlight = this.inFlightResumes.get(storedSessionId);
    if (inFlight !== undefined) {
      return await inFlight;
    }

    const resumePromise = (async (): Promise<string> => {
      const gw = this.supervisor.getGatewayClient();
      const raw = await gw.call("session.resume", {
        session_id: storedSessionId,
      });
      const liveSessionId = String(raw.session_id ?? "");
      if (liveSessionId.length === 0) {
        throw new KotoTransportError(
          createKotoError(
            "protocol_error",
            "Hermes session.resume returned empty session_id",
            true,
          ),
        );
      }
      const resolvedStoredId =
        typeof raw.stored_session_id === "string" && raw.stored_session_id.length > 0
          ? raw.stored_session_id
          : storedSessionId;

      this.registerLiveSession(resolvedStoredId, liveSessionId);
      this.updateSessionMetaFromRaw(resolvedStoredId, raw);
      await this.reloadEnvForLiveSession(liveSessionId);

      const nowIso = new Date(this.now()).toISOString();
      this.extractUnknownTurnFromRaw(resolvedStoredId, raw, nowIso, true);

      const info =
        typeof raw.info === "object" && raw.info !== null
          ? (raw.info as Record<string, unknown>)
          : {};
      const cached = this.sessionCache.get(resolvedStoredId);
      const unknownTurn = this.unknownTurns.get(resolvedStoredId);
      const resumedSession = this.buildMindSession({
        sessionId: resolvedStoredId,
        title: normalizeMindSessionTitle(info.title, cached?.title ?? "Mind Session"),
        status:
          unknownTurn !== undefined
            ? "unknown_turn"
            : raw.running === true
              ? "running"
              : (cached?.status ?? "idle"),
        messageCount:
          typeof raw.message_count === "number" ? raw.message_count : (cached?.messageCount ?? 0),
        ...(typeof info.model === "string" && info.model.length > 0
          ? { model: info.model }
          : cached?.model !== undefined
            ? { model: cached.model }
            : {}),
        ...(typeof info.provider === "string" && info.provider.length > 0
          ? { provider: info.provider }
          : cached?.provider !== undefined
            ? { provider: cached.provider }
            : {}),
        ...(typeof info.reasoning_effort === "string" && info.reasoning_effort.length > 0
          ? { reasoningEffort: info.reasoning_effort }
          : cached?.reasoningEffort !== undefined
            ? { reasoningEffort: cached.reasoningEffort }
            : {}),
        createdAt: cached?.createdAt ?? nowIso,
        updatedAt: cached?.updatedAt ?? nowIso,
      });
      this.sessionCache.set(resolvedStoredId, resumedSession);
      return liveSessionId;
    })();

    this.inFlightResumes.set(storedSessionId, resumePromise);
    try {
      return await resumePromise;
    } finally {
      this.inFlightResumes.delete(storedSessionId);
    }
  }

  private formatPromptTextWithAttachments(
    text: string,
    attachmentIds: readonly string[] | undefined,
  ): string {
    if (attachmentIds === undefined || attachmentIds.length === 0) {
      return text;
    }
    const records = this.store.getAttachmentsByIds(attachmentIds);
    const lines = attachmentIds.map((attachmentId) => {
      const record = records.get(attachmentId);
      if (record !== undefined) {
        const meta = record.metadata;
        return `- [Koto Attachment] id=${attachmentId} name=${meta.filename} mime=${meta.mimeType} bytes=${meta.sizeBytes} path=${record.storagePath}`;
      }
      return `- [Koto Attachment] id=${attachmentId}`;
    });
    return `${text}\n\n[Koto Attachments]\n${lines.join("\n")}`;
  }

  private emitCoalescedDelta(batch: MindCoalescedDelta): void {
    try {
      if (batch.type === "mind.message.delta") {
        const draft = this.timeline(batch.sessionId, batch.turnId);
        draft.delta(new Date(this.now()).toISOString(), batch.delta, batch.segment, batch.offset);
        this.store.saveMindTimeline(batch.sessionId, draft.turnId, true, draft.rows);
        const current =
          draft.rows.findLast((m) => m.role === "assistant" && m.status === "streaming")?.text ??
          "";
        const hidden = current.length - visibleMindText(current).length;
        const parsed = mindMessageDeltaPayloadSchema.safeParse({
          timeline: draft.visibleRows,
          sessionId: batch.sessionId,
          ...(batch.turnId !== undefined ? { turnId: batch.turnId } : {}),
          delta: batch.delta.slice(0, Math.max(0, batch.delta.length - hidden)),
          ...(batch.segment !== undefined ? { segment: batch.segment } : {}),
          ...(batch.offset !== undefined ? { offset: batch.offset } : {}),
        });
        if (!parsed.success) {
          console.warn("[hermes-sidecar] Ignoring invalid coalesced mind.message.delta payload");
          return;
        }
        this.onMindEphemeral(
          batch.sessionId,
          "mind.message.delta",
          parsed.data as unknown as JsonObject,
        );
        return;
      }

      const parsed = mindReasoningDeltaPayloadSchema.safeParse({
        sessionId: batch.sessionId,
        ...(batch.turnId !== undefined ? { turnId: batch.turnId } : {}),
        delta: batch.delta,
      });
      if (!parsed.success) {
        console.warn("[hermes-sidecar] Ignoring invalid coalesced mind.reasoning.delta payload");
        return;
      }
      this.onMindEphemeral(
        batch.sessionId,
        "mind.reasoning.delta",
        parsed.data as unknown as JsonObject,
      );
    } catch (err) {
      console.warn(
        "[hermes-sidecar] Failed to emit coalesced delta:",
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  private async emitKanbanBoardSynced(): Promise<void> {
    try {
      const syncedAt = new Date(this.now()).toISOString();
      try {
        const snapshot = await this.getKanbanBoard({});
        this.onHubEvent("kanban.board.synced", {
          board: snapshot.board as unknown as JsonObject,
          latestKanbanEventId: snapshot.board.latestKanbanEventId,
          unreadCount: snapshot.board.unreadCount,
          syncedAt,
        });
      } catch {
        this.onHubEvent("kanban.board.synced", {
          boardId: "primary",
          latestKanbanEventId: this.latestKanbanEventId,
          unreadCount: this.unreadKanbanCount,
          syncedAt,
        });
      }
    } catch (err) {
      console.warn(
        "[hermes-sidecar] Failed to emit kanban.board.synced:",
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  // ---- Inbound Hermes Event Handlers ----

  private handleGatewayNotification(notification: HermesGatewayNotification): void {
    try {
      const { type, sessionId: rawSessionId, payload } = notification;
      if (rawSessionId === undefined || rawSessionId.length === 0) {
        return;
      }

      const sessionId = this.resolveStoredSessionId(rawSessionId, payload);
      if (isChildMessage(payload) || type.startsWith("subagent.")) {
        const id =
          payload.subagent_id ??
          payload.thread_id ??
          payload.child_session_id ??
          payload.parent_tool_use_id;
        if (typeof id === "string")
          this.store.appendMindChildEvent(
            sessionId,
            id,
            String(payload.parent_id ?? payload.parent_thread_id ?? sessionId),
            type,
            payload,
          );
        return;
      }
      const nowIso = new Date(this.now()).toISOString();

      if (notification.executionGeneration !== undefined || notification.revision !== undefined) {
        const existingMeta = this.sessionMeta.get(sessionId) ?? {
          revision: 0,
          executionGeneration: 0,
        };
        this.sessionMeta.set(sessionId, {
          ...existingMeta,
          ...(notification.revision !== undefined ? { revision: notification.revision } : {}),
          ...(notification.executionGeneration !== undefined
            ? { executionGeneration: notification.executionGeneration }
            : {}),
        });
      }

      if (type === "request.cancel" && payload.method === "clarify" && payload.id !== undefined) {
        this.cancelClarifications(
          sessionId,
          "clarify:" + String(payload.id),
          String(payload.reason ?? "cancelled"),
        );
        return;
      }
      if (type === "message.start") {
        const turnId =
          typeof payload.turn_id === "string" && payload.turn_id.length > 0
            ? payload.turn_id
            : undefined;
        if (turnId !== undefined) {
          this.activeTurnIdBySessionId.set(sessionId, turnId);
        }
        this.timeline(sessionId, turnId);
        this.updateCachedSessionStatus(sessionId, "running", nowIso);
        this.onHubEvent("mind.turn.started", {
          sessionId,
          ...(turnId !== undefined ? { turnId } : {}),
          startedAt: nowIso,
        });
        return;
      }

      if (type === "message.interim" && typeof payload.text === "string") {
        this.deltaCoalescer.flushSession(sessionId);
        const draft = this.timeline(
          sessionId,
          typeof payload.turn_id === "string" ? payload.turn_id : undefined,
        );
        draft.interim(
          nowIso,
          payload.text,
          typeof payload.segment === "number" ? payload.segment : undefined,
        );
        this.store.saveMindTimeline(sessionId, draft.turnId, true, draft.rows);
        this.onMindEphemeral(sessionId, "mind.message.delta", {
          sessionId,
          turnId: draft.turnId,
          delta: "",
          timeline: draft.visibleRows,
        } as unknown as JsonObject);
        return;
      }
      if (type === "message.delta") {
        if (typeof payload.text !== "string" || payload.text.length === 0) {
          return;
        }
        const turnId =
          typeof payload.turn_id === "string" && payload.turn_id.length > 0
            ? payload.turn_id
            : undefined;
        const segment =
          typeof payload.segment === "number" &&
          Number.isInteger(payload.segment) &&
          payload.segment >= 0
            ? payload.segment
            : undefined;
        const offset =
          typeof payload.offset === "number" &&
          Number.isInteger(payload.offset) &&
          payload.offset >= 0
            ? payload.offset
            : undefined;
        this.deltaCoalescer.push({
          sessionId,
          ...(turnId !== undefined ? { turnId } : {}),
          type: "mind.message.delta",
          delta: payload.text,
          ...(segment !== undefined ? { segment } : {}),
          ...(offset !== undefined ? { offset } : {}),
        });
        return;
      }

      if (type === "reasoning.delta" || type === "thinking.delta") {
        const delta =
          typeof payload.text === "string"
            ? payload.text
            : typeof payload.delta === "string"
              ? payload.delta
              : "";
        if (delta.length === 0) {
          return;
        }
        const turnId =
          typeof payload.turn_id === "string" && payload.turn_id.length > 0
            ? payload.turn_id
            : undefined;
        this.deltaCoalescer.push({
          sessionId,
          ...(turnId !== undefined ? { turnId } : {}),
          type: "mind.reasoning.delta",
          delta,
        });
        return;
      }

      if (
        type === "tool.start" ||
        type === "tool.generating" ||
        type === "tool.progress" ||
        type === "tool.complete"
      ) {
        this.deltaCoalescer.flushSession(sessionId);
        const toolName = String(payload.tool_name ?? payload.name ?? payload.tool ?? "tool");
        const toolCallId =
          typeof payload.tool_id === "string"
            ? payload.tool_id
            : typeof payload.tool_call_id === "string" && payload.tool_call_id.length > 0
              ? payload.tool_call_id
              : typeof payload.id === "string" && payload.id.length > 0
                ? payload.id
                : undefined;
        const summary =
          typeof payload.summary === "string"
            ? payload.summary
            : typeof payload.message === "string"
              ? payload.message
              : undefined;
        const status =
          type === "tool.complete"
            ? "complete"
            : type === "tool.start"
              ? "started"
              : type === "tool.generating"
                ? "generating"
                : "running";

        const draft = this.timeline(sessionId);
        if (toolCallId) {
          draft.tool(nowIso, toolCallId, toolName, summary || toolName, type === "tool.complete");
          this.store.saveMindTimeline(sessionId, draft.turnId, true, draft.rows);
        }
        const parsedProgress = mindToolProgressPayloadSchema.safeParse({
          timeline: draft.visibleRows,
          sessionId,
          ...(typeof payload.turn_id === "string" && payload.turn_id.length > 0
            ? { turnId: payload.turn_id }
            : {}),
          ...(toolCallId !== undefined ? { toolCallId } : {}),
          toolName: toolName.length > 0 ? toolName : "tool",
          status,
          ...(summary !== undefined ? { summary } : {}),
        });
        if (!parsedProgress.success) {
          console.warn("[hermes-sidecar] Ignoring malformed tool progress notification");
          return;
        }
        this.onMindEphemeral(
          sessionId,
          "mind.tool.progress",
          parsedProgress.data as unknown as JsonObject,
        );
        return;
      }

      if (type === "status.update") {
        this.onMindEphemeral(sessionId, "mind.status.update", {
          sessionId,
          ...(typeof payload.kind === "string" ? { kind: payload.kind } : {}),
          ...(typeof payload.message === "string" ? { message: payload.message } : {}),
        });
        return;
      }

      if (type === "message.complete" || (type === "error" && this.drafts.has(sessionId))) {
        const active = this.activeTurnIdBySessionId.get(sessionId);
        if (active && typeof payload.turn_id === "string" && payload.turn_id !== active) return;
        this.cancelClarifications(sessionId);
        // Flush any buffered deltas strictly BEFORE emitting mind.turn.completed.
        this.deltaCoalescer.flushSession(sessionId);

        const text =
          type === "message.complete" && typeof payload.text === "string" ? payload.text : "";
        const reasoning = typeof payload.reasoning === "string" ? payload.reasoning : undefined;
        const status =
          type === "error" ? "error" : normalizeMindTurnStatus(payload.status ?? "complete");
        const turnId =
          typeof payload.turn_id === "string" && payload.turn_id.length > 0
            ? payload.turn_id
            : (this.drafts.get(sessionId)?.turnId ?? active);
        const error = typeof payload.error === "string" ? payload.error : undefined;

        const parsedMessage = mindMessageSchema.safeParse({
          messageId:
            typeof payload.message_id === "string" && payload.message_id.length > 0
              ? payload.message_id
              : `msg-${randomUUID()}`,
          sessionId,
          role: "assistant",
          text,
          ...(reasoning !== undefined ? { reasoning } : {}),
          status,
          ...(turnId !== undefined ? { turnId } : {}),
          createdAt: nowIso,
        });
        if (!parsedMessage.success) {
          console.warn("[hermes-sidecar] Ignoring malformed message.complete message payload");
          return;
        }

        const draft = this.timeline(sessionId, turnId);
        projectQuestion(parsedMessage.data, draft.turnId);
        const timeline = draft.finish(parsedMessage.data);
        const persisted = payload.persisted_turn;
        const rowIds =
          persisted &&
          typeof persisted === "object" &&
          !Array.isArray(persisted) &&
          "row_ids" in persisted &&
          Array.isArray(persisted.row_ids)
            ? persisted.row_ids.filter((id): id is number => typeof id === "number")
            : [];
        this.store.saveMindTimeline(sessionId, draft.turnId, false, timeline, rowIds);
        this.drafts.delete(sessionId);
        const parsedCompleted = mindTurnCompletedPayloadSchema.safeParse({
          timeline,
          sessionId,
          ...(turnId !== undefined ? { turnId } : {}),
          status,
          text: parsedMessage.data.text,
          ...(reasoning !== undefined ? { reasoning } : {}),
          ...(error !== undefined ? { error } : {}),
          message: parsedMessage.data,
        });
        if (!parsedCompleted.success) {
          console.warn("[hermes-sidecar] Ignoring malformed message.complete payload");
          return;
        }

        const activeTurn = this.activeTurnIdBySessionId.get(sessionId);
        if (turnId === undefined || activeTurn === turnId) {
          this.activeTurnIdBySessionId.delete(sessionId);
        }
        this.updateCachedSessionStatus(sessionId, status === "error" ? "error" : "idle", nowIso, 1);
        this.onHubEvent("mind.turn.completed", parsedCompleted.data as unknown as JsonObject);
        return;
      }

      if (type === "error") {
        this.deltaCoalescer.flushSession(sessionId);
        this.activeTurnIdBySessionId.delete(sessionId);
        this.updateCachedSessionStatus(sessionId, "error", nowIso);
        return;
      }

      if (type === "session.title" && typeof payload.title === "string") {
        const existing = this.sessionCache.get(sessionId);
        const updated = this.buildMindSession({
          sessionId,
          title: payload.title,
          status: existing?.status ?? "idle",
          messageCount: existing?.messageCount ?? 0,
          ...(existing?.model !== undefined ? { model: existing.model } : {}),
          ...(existing?.provider !== undefined ? { provider: existing.provider } : {}),
          ...(existing?.reasoningEffort !== undefined
            ? { reasoningEffort: existing.reasoningEffort }
            : {}),
          createdAt: existing?.createdAt ?? nowIso,
          updatedAt: nowIso,
        });
        this.sessionCache.set(sessionId, updated);
        const parsedUpdated = mindSessionUpdatedPayloadSchema.safeParse({ session: updated });
        if (parsedUpdated.success) {
          this.onHubEvent("mind.session.updated", parsedUpdated.data as unknown as JsonObject);
        }
        return;
      }

      if (type === "session.reclaimed") {
        this.deltaCoalescer.flushSession(sessionId);
        this.clearLiveSession(sessionId);
        const unknownTurn = this.parseUnknownTurn(sessionId, payload, nowIso);
        if (unknownTurn !== null) {
          this.recordUnknownTurn(sessionId, unknownTurn, nowIso, true);
        }
        return;
      }

      if (type === "prompt.receipt") {
        if (payload.status === "unknown") {
          this.deltaCoalescer.flushSession(sessionId);
          const unknownTurn = this.parseUnknownTurn(sessionId, payload, nowIso);
          if (unknownTurn !== null) {
            this.recordUnknownTurn(sessionId, unknownTurn, nowIso, true);
          }
          return;
        }
        if (payload.status === "terminal") {
          const existingUnknown = this.unknownTurns.get(sessionId);
          if (
            existingUnknown !== undefined &&
            typeof payload.admission_id === "string" &&
            existingUnknown.admissionId === payload.admission_id
          ) {
            this.unknownTurns.delete(sessionId);
            this.updateCachedSessionStatus(sessionId, "idle", nowIso);
          }
        }
        return;
      }

      if (type === "turn.unknown" || type === "admission.unknown" || payload.status === "unknown") {
        this.deltaCoalescer.flushSession(sessionId);
        const unknownTurn = this.parseUnknownTurn(sessionId, payload, nowIso);
        if (unknownTurn !== null) {
          this.recordUnknownTurn(sessionId, unknownTurn, nowIso, true);
        }
      }
    } catch (err) {
      console.warn(
        "[hermes-sidecar] Ignoring malformed gateway notification:",
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  private async handleKanbanWsEvent(ev: HermesRawKanbanEvent): Promise<void> {
    try {
      if (ev.id !== undefined) {
        this.latestKanbanEventId = Math.max(this.latestKanbanEventId, ev.id);
      }
      this.unreadKanbanCount += 1;

      if (ev.kind === "deleted") {
        this.kanbanTaskStatuses.delete(ev.taskId);
        this.store.deleteLinksForTask(ev.taskId);
        const parsedDeleted = kanbanTaskDeletedPayloadSchema.safeParse({
          taskId: ev.taskId,
          ...(ev.id !== undefined ? { kanbanEventId: ev.id } : {}),
          unreadCount: this.unreadKanbanCount,
        });
        if (!parsedDeleted.success) {
          console.warn("[hermes-sidecar] Ignoring malformed kanban.task.deleted event");
          return;
        }
        this.onHubEvent("kanban.task.deleted", parsedDeleted.data as unknown as JsonObject);
        return;
      }

      let task: KanbanTask;
      try {
        const kb = this.supervisor.getKanbanBridge();
        task = await kb.getTask(ev.taskId, this.store.listLinkedMindSessionIds(ev.taskId));
        if (this.kanbanSummarySynced) {
          this.kanbanTaskStatuses.set(task.taskId, task.status);
        }
      } catch {
        return;
      }

      const hubEventType: HubEventType =
        ev.kind === "created"
          ? "kanban.task.created"
          : ev.kind === "commented"
            ? "kanban.task.commented"
            : ev.kind === "unblocked"
              ? "kanban.task.unblocked"
              : "kanban.task.updated";

      const reason =
        typeof ev.payload.reason === "string" && ev.payload.reason.length > 0
          ? ev.payload.reason
          : undefined;

      const parsedTaskEvent = kanbanTaskEventPayloadSchema.safeParse({
        task,
        ...(ev.id !== undefined ? { kanbanEventId: ev.id } : {}),
        ...(reason !== undefined ? { reason } : {}),
        unreadCount: this.unreadKanbanCount,
      });
      if (!parsedTaskEvent.success) {
        console.warn("[hermes-sidecar] Ignoring malformed kanban task event");
        return;
      }

      this.onHubEvent(hubEventType, parsedTaskEvent.data as unknown as JsonObject);
    } catch (err) {
      console.warn(
        "[hermes-sidecar] Ignoring malformed Kanban WS event:",
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  private normalizeSessionRow(row: Record<string, unknown>, nowIso: string): MindSession {
    const sessionId = String(row.session_id ?? row.id ?? "");
    this.extractUnknownTurnFromRaw(sessionId, row, nowIso);
    const unknownTurn = this.unknownTurns.get(sessionId);
    const status: MindSessionStatus =
      unknownTurn !== undefined ? "unknown_turn" : row.running === true ? "running" : "idle";
    const createdAt = normalizeIsoTimestamp(row.started_at ?? row.created_at, nowIso);
    const updatedAt = normalizeIsoTimestamp(
      row.last_active_at ?? row.updated_at ?? row.started_at,
      createdAt,
    );
    const session = this.buildMindSession({
      sessionId,
      title: normalizeMindSessionTitle(row.title, "Mind Session"),
      status,
      messageCount: typeof row.message_count === "number" ? row.message_count : 0,
      ...(typeof row.model === "string" && row.model.length > 0 ? { model: row.model } : {}),
      ...(typeof row.provider === "string" && row.provider.length > 0
        ? { provider: row.provider }
        : {}),
      ...(typeof row.reasoning_effort === "string" && row.reasoning_effort.length > 0
        ? { reasoningEffort: row.reasoning_effort }
        : {}),
      createdAt,
      updatedAt,
    });
    this.sessionCache.set(sessionId, session);
    return session;
  }

  private normalizeMessage(
    sessionId: string,
    raw: Record<string, unknown>,
    index: number,
    fallbackIso: string,
  ): MindMessage {
    return normalizeMindHistoryMessage(sessionId, raw, index, fallbackIso);
  }

  private parseUnknownTurn(
    sessionId: string,
    raw: Record<string, unknown>,
    nowIso: string,
  ): MindUnknownTurn | null {
    const admissionId = typeof raw.admission_id === "string" ? raw.admission_id : "";
    const executionGeneration =
      typeof raw.execution_generation === "number" &&
      Number.isInteger(raw.execution_generation) &&
      raw.execution_generation >= 0
        ? raw.execution_generation
        : null;
    if (admissionId.length === 0 || executionGeneration === null) {
      return null;
    }
    const parsed = mindUnknownTurnSchema.safeParse({
      sessionId,
      admissionId,
      executionGeneration,
      ...(typeof raw.sequence === "number" && Number.isInteger(raw.sequence) && raw.sequence >= 0
        ? { sequence: raw.sequence }
        : {}),
      ...(typeof raw.authority_epoch === "number" &&
      Number.isInteger(raw.authority_epoch) &&
      raw.authority_epoch >= 0
        ? { authorityEpoch: raw.authority_epoch }
        : {}),
      ...(typeof raw.reason === "string" ? { reason: raw.reason } : {}),
      detectedAt: nowIso,
    });
    return parsed.success ? parsed.data : null;
  }

  private recordUnknownTurn(
    sessionId: string,
    unknownTurn: MindUnknownTurn,
    nowIso: string,
    emitEvent: boolean,
  ): void {
    const previous = this.unknownTurns.get(sessionId);
    const isNew =
      previous === undefined ||
      previous.admissionId !== unknownTurn.admissionId ||
      previous.executionGeneration !== unknownTurn.executionGeneration;
    this.unknownTurns.set(sessionId, unknownTurn);
    this.updateCachedSessionStatus(sessionId, "unknown_turn", nowIso);
    if (emitEvent && isNew) {
      const parsedPayload = mindTurnUnknownPayloadSchema.safeParse({ unknownTurn });
      if (parsedPayload.success) {
        this.onHubEvent("mind.turn.unknown", parsedPayload.data as unknown as JsonObject);
      }
    }
  }

  private extractUnknownTurnFromRaw(
    sessionId: string,
    raw: Record<string, unknown>,
    nowIso: string,
    emitEvent = false,
  ): void {
    // Primary Hermes v1.0.0 contract: CanonicalSnapshot.pending (array of CanonicalPendingAdmission)
    if (Array.isArray(raw.pending)) {
      const unknownEntry = raw.pending.find(
        (item): item is Record<string, unknown> =>
          typeof item === "object" &&
          item !== null &&
          (item as Record<string, unknown>).status === "unknown",
      );
      if (unknownEntry !== undefined) {
        const parsed = this.parseUnknownTurn(sessionId, unknownEntry, nowIso);
        if (parsed !== null) {
          this.recordUnknownTurn(sessionId, parsed, nowIso, emitEvent);
        }
        return;
      }
      // Snapshot explicitly carried `pending` with no unknown entries: clear any stale unknown turn
      if (this.unknownTurns.has(sessionId)) {
        this.unknownTurns.delete(sessionId);
      }
    }

    // Legacy / fallback fields if provided
    const candidate =
      typeof raw.unknown_admission === "object" && raw.unknown_admission !== null
        ? (raw.unknown_admission as Record<string, unknown>)
        : typeof raw.pending_unknown === "object" && raw.pending_unknown !== null
          ? (raw.pending_unknown as Record<string, unknown>)
          : null;
    if (candidate !== null) {
      const parsed = this.parseUnknownTurn(sessionId, candidate, nowIso);
      if (parsed !== null) {
        this.recordUnknownTurn(sessionId, parsed, nowIso, emitEvent);
      }
    }
  }

  private buildMindSession(input: {
    readonly sessionId: string;
    readonly title: string;
    readonly status: MindSessionStatus;
    readonly messageCount: number;
    readonly model?: string | undefined;
    readonly provider?: string | undefined;
    readonly reasoningEffort?: string | undefined;
    readonly createdAt: string;
    readonly updatedAt: string;
  }): MindSession {
    const unknownTurn = this.unknownTurns.get(input.sessionId);
    const linkedTaskIds = this.store.listLinkedTaskIds(input.sessionId);
    const pinnedFocus = this.store.listMindSessionPins(input.sessionId);
    return mindSessionSchema.parse({
      sessionId: input.sessionId,
      title: input.title,
      status: unknownTurn !== undefined ? "unknown_turn" : input.status,
      messageCount: input.messageCount,
      ...(input.model !== undefined ? { model: input.model } : {}),
      ...(input.provider !== undefined ? { provider: input.provider } : {}),
      ...(input.reasoningEffort !== undefined ? { reasoningEffort: input.reasoningEffort } : {}),
      ...(unknownTurn !== undefined ? { unknownTurn } : {}),
      linkedTaskIds,
      pinnedFocus,
      createdAt: input.createdAt,
      updatedAt: input.updatedAt,
    });
  }

  private updateCachedSessionStatus(
    sessionId: string,
    status: MindSessionStatus,
    nowIso: string,
    incrementMessageCount = 0,
  ): void {
    const existing = this.sessionCache.get(sessionId);
    if (existing === undefined) {
      return;
    }
    const updated = this.buildMindSession({
      ...existing,
      status,
      messageCount: existing.messageCount + incrementMessageCount,
      updatedAt: nowIso,
    });
    this.sessionCache.set(sessionId, updated);
    const parsedPayload = mindSessionUpdatedPayloadSchema.safeParse({ session: updated });
    if (parsedPayload.success) {
      this.onHubEvent("mind.session.updated", parsedPayload.data as unknown as JsonObject);
    }
  }
}
