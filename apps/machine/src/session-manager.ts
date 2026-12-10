import {
  type CodingSession,
  type EphemeralFrame,
  type EventFrame,
  ephemeralFrameSchema,
  type HarnessId,
  type InteractionMode,
  type JsonObject,
  RUNTIME_MODES,
  type RuntimeMode,
  type SessionCancelParams,
  type SessionCancelResult,
  type SessionCreateParams,
  type SessionCreateResult,
  type SessionOrigin,
  type SessionPromptParams,
  type SessionPromptResult,
  type SessionSnapshot,
  type SessionTurn,
  sessionCancelResultSchema,
  sessionCreateResultSchema,
  sessionPromptResultSchema,
  sessionSnapshotSchema,
  type ToolCallSummary,
  type TurnDraftSnapshotPayload,
  toolCallSummarySchema,
  turnDraftSnapshotPayloadSchema,
} from "@koto/protocol";
import { createKotoError, KotoTransportError, sessionChannel } from "@koto/transport";
import {
  type HarnessAdapter,
  type HarnessPermissionHandler,
  HarnessProcessCrashError,
  type HarnessToolCallUpdate,
} from "./harness/adapter.ts";
import {
  DEFAULT_STREAM_THROTTLE_INTERVAL_MS,
  DEFAULT_STREAM_THROTTLE_MAX_BYTES,
  StreamChunkThrottler,
} from "./harness/stream-throttler.ts";
import type { MachineStore } from "./store.ts";

export const DEFAULT_SESSION_IDLE_UNLOAD_MS = 20 * 60 * 1000; // 20 minutes per ADR-0004

export interface SessionManagerOptions {
  readonly store: MachineStore;
  readonly adapters: ReadonlyMap<HarnessId, HarnessAdapter>;
  readonly defaultHarnessId?: HarnessId;
  readonly getMaxRuntimeMode: () => RuntimeMode;
  readonly getMindMaxRuntimeMode: () => RuntimeMode;
  readonly idleUnloadMs?: number;
  readonly streamThrottleIntervalMs?: number;
  readonly streamThrottleMaxBytes?: number;
  readonly trackActiveTurn: <T>(turnId: string, promise: Promise<T>) => Promise<T>;
  readonly onMachineEvent: (event: EventFrame) => void;
  readonly onSessionEvent: (sessionId: string, event: EventFrame) => void;
  readonly onSessionEphemeral: (sessionId: string, frame: EphemeralFrame) => void;
  readonly onPermissionRequest?: (
    sessionId: string,
    turnId: string,
    request: Parameters<HarnessPermissionHandler>[0],
  ) => ReturnType<HarnessPermissionHandler>;
}

interface ActiveTurnDraft {
  readonly sessionId: string;
  readonly turnId: string;
  text: string;
  thinking: string;
  readonly toolCalls: Map<string, ToolCallSummary>;
  chunkIndex: number;
  updatedAt: string;
  cancelled: boolean;
  readonly throttler: StreamChunkThrottler;
}

function runtimeModeRank(mode: RuntimeMode): number {
  return RUNTIME_MODES.indexOf(mode);
}

export class SessionManager {
  private readonly store: MachineStore;
  private readonly adapters: ReadonlyMap<HarnessId, HarnessAdapter>;
  private readonly defaultHarnessId: HarnessId;
  private readonly getMaxRuntimeMode: () => RuntimeMode;
  private readonly getMindMaxRuntimeMode: () => RuntimeMode;
  private readonly idleUnloadMs: number;
  private readonly streamThrottleIntervalMs: number;
  private readonly streamThrottleMaxBytes: number;
  private readonly trackActiveTurn: <T>(turnId: string, promise: Promise<T>) => Promise<T>;
  private readonly onMachineEvent: (event: EventFrame) => void;
  private readonly onSessionEvent: (sessionId: string, event: EventFrame) => void;
  private readonly onSessionEphemeral: (sessionId: string, frame: EphemeralFrame) => void;
  private readonly onPermissionRequest?: SessionManagerOptions["onPermissionRequest"];

  private readonly activeDrafts = new Map<string, ActiveTurnDraft>();
  private readonly idleTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly inFlightClientActions = new Map<string, Promise<unknown>>();
  private disposed = false;

  constructor(options: SessionManagerOptions) {
    this.store = options.store;
    this.adapters = options.adapters;
    this.defaultHarnessId = options.defaultHarnessId ?? "antigravity";
    this.getMaxRuntimeMode = options.getMaxRuntimeMode;
    this.getMindMaxRuntimeMode = options.getMindMaxRuntimeMode;
    this.idleUnloadMs = options.idleUnloadMs ?? DEFAULT_SESSION_IDLE_UNLOAD_MS;
    this.streamThrottleIntervalMs =
      options.streamThrottleIntervalMs ?? DEFAULT_STREAM_THROTTLE_INTERVAL_MS;
    this.streamThrottleMaxBytes =
      options.streamThrottleMaxBytes ?? DEFAULT_STREAM_THROTTLE_MAX_BYTES;
    this.trackActiveTurn = options.trackActiveTurn;
    this.onMachineEvent = options.onMachineEvent;
    this.onSessionEvent = options.onSessionEvent;
    this.onSessionEphemeral = options.onSessionEphemeral;
    this.onPermissionRequest = options.onPermissionRequest;
  }

  private assertRuntimeModeAllowed(mode: RuntimeMode, origin: SessionOrigin): void {
    const maxCeiling = this.getMaxRuntimeMode();
    if (origin === "mind") {
      const mindCeiling = this.getMindMaxRuntimeMode();
      const effectiveCeiling =
        runtimeModeRank(mindCeiling) < runtimeModeRank(maxCeiling) ? mindCeiling : maxCeiling;
      if (runtimeModeRank(mode) > runtimeModeRank(effectiveCeiling)) {
        throw new KotoTransportError(
          createKotoError(
            "forbidden",
            `Requested runtimeMode "${mode}" for mind session exceeds ceiling "${effectiveCeiling}"`,
            false,
            {
              requested: mode,
              origin,
              maxRuntimeMode: maxCeiling,
              mindMaxRuntimeMode: mindCeiling,
              effectiveCeiling,
            },
          ),
        );
      }
      return;
    }

    if (runtimeModeRank(mode) > runtimeModeRank(maxCeiling)) {
      throw new KotoTransportError(
        createKotoError(
          "forbidden",
          `Requested runtimeMode "${mode}" exceeds machine maxRuntimeMode "${maxCeiling}"`,
          false,
          { requested: mode, maxRuntimeMode: maxCeiling },
        ),
      );
    }
  }

  private runWithClientActionIdempotency<T>(
    action: "session.create" | "session.prompt" | "session.cancel",
    clientActionId: string | undefined,
    parseCached: (cached: unknown) => T,
    execute: () => Promise<T>,
  ): Promise<T> {
    if (clientActionId === undefined) {
      return execute();
    }

    const cached = this.store.getCachedClientAction(clientActionId, action);
    if (cached !== null) {
      return Promise.resolve(parseCached(cached));
    }

    const key = `${action}:${clientActionId}`;
    const inFlight = this.inFlightClientActions.get(key);
    if (inFlight !== undefined) {
      return inFlight as Promise<T>;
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
    readonly onPermissionRequest?: HarnessPermissionHandler;
  } {
    const permissionHandler = this.onPermissionRequest;
    return {
      onProcessExit: (err) => {
        this.handleUnexpectedProcessExit(sessionId, err);
      },
      ...(permissionHandler !== undefined
        ? {
            onPermissionRequest: (req: Parameters<HarnessPermissionHandler>[0]) => {
              const active = this.activeDrafts.get(sessionId);
              return permissionHandler(sessionId, active?.turnId ?? "", req);
            },
          }
        : {}),
    };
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

  async createSession(
    params: SessionCreateParams,
    clientActionId?: string,
  ): Promise<SessionCreateResult> {
    return this.runWithClientActionIdempotency(
      "session.create",
      clientActionId,
      (cached) => sessionCreateResultSchema.parse(cached),
      () => this.executeCreateSession(params, clientActionId),
    );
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

    const harnessId: HarnessId = params.harnessId ?? this.defaultHarnessId;
    const adapter = this.getAdapterOrThrow(harnessId);
    const runtimeMode: RuntimeMode = params.runtimeMode ?? "approval-required";
    const interactionMode: InteractionMode = params.interactionMode ?? "default";
    const origin: SessionOrigin = params.origin ?? "user";
    this.assertRuntimeModeAllowed(runtimeMode, origin);

    const title = params.title?.trim() || `${project.name} (${harnessId})`;
    const initialCapabilities = adapter.getDefaultCapabilities();

    const created = this.store.createSession({
      projectId: project.projectId,
      harnessId,
      title,
      cwd: project.rootPath,
      runtimeMode,
      interactionMode,
      origin,
      ...(params.handoffFromSessionId !== undefined
        ? { handoffFromSessionId: params.handoffFromSessionId }
        : {}),
      capabilities: initialCapabilities,
      harnessLoaded: false,
      // Save clientActionId after optional initial prompt so replay returns full result
    });

    if (created.event !== undefined) {
      this.onMachineEvent(created.event);
    }

    let session = created.session;
    let machineSeq = created.machineSeq;

    // Eagerly initialize the underlying harness session (session/new)
    try {
      const handle = await adapter.createSession({
        sessionId: session.sessionId,
        cwd: session.cwd,
        runtimeMode: session.runtimeMode,
        interactionMode: session.interactionMode,
        ...this.wireAdapterCallbacks(session.sessionId),
      });

      const updated = this.store.updateSession(
        session.sessionId,
        {
          harnessSessionId: handle.harnessSessionId,
          capabilities: handle.capabilities,
          harnessLoaded: true,
        },
        { emitMachineEvent: true },
      );
      session = updated.session;
      if (updated.machineEvent !== undefined) {
        machineSeq = updated.machineEvent.seq;
        this.onMachineEvent(updated.machineEvent);
      }
    } catch (err) {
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
      throw new KotoTransportError(
        createKotoError(
          "internal_error",
          `Failed to start harness "${harnessId}": ${err instanceof Error ? err.message : String(err)}`,
          true,
          { sessionId: session.sessionId, harnessId },
        ),
      );
    }

    let initialTurn: SessionTurn | undefined;
    let sessionSeq = session.sessionSeq;

    if (params.prompt !== undefined) {
      const promptRes = await this.promptSession({
        sessionId: session.sessionId,
        prompt: params.prompt,
        runtimeMode,
        interactionMode,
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

  async promptSession(
    params: SessionPromptParams,
    clientActionId?: string,
  ): Promise<SessionPromptResult> {
    return this.runWithClientActionIdempotency(
      "session.prompt",
      clientActionId,
      (cached) => sessionPromptResultSchema.parse(cached),
      () => this.executePromptSession(params, clientActionId),
    );
  }

  private async executePromptSession(
    params: SessionPromptParams,
    clientActionId?: string,
  ): Promise<SessionPromptResult> {
    const session = this.store.getSession(params.sessionId);
    if (session === undefined) {
      throw new KotoTransportError(
        createKotoError("not_found", `Coding Session "${params.sessionId}" not found`, false, {
          sessionId: params.sessionId,
        }),
      );
    }

    const runtimeMode = params.runtimeMode ?? session.runtimeMode;
    const interactionMode = params.interactionMode ?? session.interactionMode;
    this.assertRuntimeModeAllowed(runtimeMode, session.origin);

    const hasActiveTurn =
      this.activeDrafts.has(session.sessionId) || session.activeTurnId !== undefined;

    const adapter = this.getAdapterOrThrow(session.harnessId);

    // If a turn is active and the adapter supports native steerTurn, steer in place without starting a concurrent turn
    if (
      hasActiveTurn &&
      session.capabilities.steerTurn &&
      adapter.steerTurn !== undefined &&
      session.harnessSessionId !== undefined
    ) {
      const activeTurn = this.store.getActiveTurn(session.sessionId);
      if (activeTurn !== undefined) {
        await adapter.steerTurn(session.sessionId, session.harnessSessionId, params.prompt);
        const steeredEv = this.store.appendSessionEvent(
          session.sessionId,
          "session.user_message",
          {
            sessionId: session.sessionId,
            turnId: activeTurn.turnId,
            text: params.prompt,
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
          epochId: this.store.getEpochId(),
          sessionSeq: steeredEv.seq,
        });
        if (clientActionId !== undefined) {
          this.store.saveClientAction(clientActionId, "session.prompt", result);
        }
        return result;
      }
    }

    // Degrade to "queue for next turn" whenever a turn is already active and native steerTurn is absent
    const shouldQueue = hasActiveTurn;

    const outcome = this.store.enqueueSessionTurn({
      sessionId: session.sessionId,
      prompt: params.prompt,
      runtimeMode,
      interactionMode,
      queued: shouldQueue,
      ...(clientActionId !== undefined ? { clientActionId } : {}),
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

    // Case 2: Cancel the active running turn
    const draft = this.activeDrafts.get(session.sessionId);
    const activeTurnId = draft?.turnId ?? session.activeTurnId;
    if (activeTurnId === undefined) {
      const res = sessionCancelResultSchema.parse({
        sessionId: session.sessionId,
        cancelled: false,
        epochId: this.store.getEpochId(),
        sessionSeq: session.sessionSeq,
      });
      if (clientActionId !== undefined) {
        this.store.saveClientAction(clientActionId, "session.cancel", res);
      }
      return res;
    }

    if (draft !== undefined) {
      draft.cancelled = true;
    }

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

  getSessionSnapshot(sessionId: string, recentEventLimit = 200): SessionSnapshot {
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
    const recentEvents = this.store.getRecentSessionEvents(sessionId, recentEventLimit);
    const draftSnapshot = this.getTurnDraftSnapshot(sessionId);

    return sessionSnapshotSchema.parse({
      epochId: this.store.getEpochId(),
      sessionSeq: session.sessionSeq,
      session,
      ...(activeTurn !== undefined ? { activeTurn } : {}),
      queuedTurns,
      recentEvents,
      ...(draftSnapshot !== undefined ? { draftSnapshot } : {}),
      generatedAt: new Date().toISOString(),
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
    for (const timer of this.idleTimers.values()) {
      clearTimeout(timer);
    }
    this.idleTimers.clear();
    for (const draft of this.activeDrafts.values()) {
      draft.throttler.dispose();
    }
    this.activeDrafts.clear();
    await Promise.allSettled([...this.adapters.values()].map((adapter) => adapter.dispose()));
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

  private startTurnExecution(session: CodingSession, turn: SessionTurn): void {
    this.clearIdleTimer(session.sessionId);

    const draft: ActiveTurnDraft = {
      sessionId: session.sessionId,
      turnId: turn.turnId,
      text: "",
      thinking: "",
      toolCalls: new Map(),
      chunkIndex: 0,
      updatedAt: new Date().toISOString(),
      cancelled: false,
      throttler: new StreamChunkThrottler({
        maxIntervalMs: this.streamThrottleIntervalMs,
        maxBytes: this.streamThrottleMaxBytes,
        onFlush: (kind, mergedDelta) => {
          this.handleThrottledChunk(draft, kind, mergedDelta);
        },
      }),
    };

    this.activeDrafts.set(session.sessionId, draft);

    const executionPromise = this.executeTurn(session, turn, draft);
    void this.trackActiveTurn(turn.turnId, executionPromise);
  }

  private handleThrottledChunk(
    draft: ActiveTurnDraft,
    kind: "text" | "thinking",
    mergedDelta: string,
  ): void {
    if (kind === "text") {
      draft.text += mergedDelta;
    } else {
      draft.thinking += mergedDelta;
    }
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
    });
    this.onSessionEvent(draft.sessionId, ev);
  }

  private async ensureHarnessLoaded(session: CodingSession): Promise<CodingSession> {
    const adapter = this.getAdapterOrThrow(session.harnessId);
    if (adapter.isSessionLoaded(session.sessionId) && session.harnessSessionId !== undefined) {
      return session;
    }

    const callbacks = this.wireAdapterCallbacks(session.sessionId);
    const handle =
      session.harnessSessionId !== undefined
        ? await adapter.resumeSession({
            sessionId: session.sessionId,
            harnessSessionId: session.harnessSessionId,
            cwd: session.cwd,
            runtimeMode: session.runtimeMode,
            interactionMode: session.interactionMode,
            ...callbacks,
          })
        : await adapter.createSession({
            sessionId: session.sessionId,
            cwd: session.cwd,
            runtimeMode: session.runtimeMode,
            interactionMode: session.interactionMode,
            ...callbacks,
          });

    const resumedEv = this.store.appendSessionEvent(session.sessionId, "session.harness.resumed", {
      sessionId: session.sessionId,
      harnessId: session.harnessId,
      harnessSessionId: handle.harnessSessionId,
    });
    this.onSessionEvent(session.sessionId, resumedEv);

    const updated = this.store.updateSession(
      session.sessionId,
      {
        harnessSessionId: handle.harnessSessionId,
        capabilities: handle.capabilities,
        harnessLoaded: true,
      },
      { emitMachineEvent: true },
    );
    if (updated.machineEvent !== undefined) {
      this.onMachineEvent(updated.machineEvent);
    }
    return updated.session;
  }

  private finalizeDraft(sessionId: string, turnId: string, draft: ActiveTurnDraft): boolean {
    draft.throttler.flush();
    draft.throttler.dispose();

    // If another path (e.g. crash handler) already finalized this draft, bail out
    if (this.activeDrafts.get(sessionId) !== draft) {
      return false;
    }
    this.activeDrafts.delete(sessionId);

    // Persist authoritative normalized thinking and assistant message events
    if (draft.thinking.length > 0) {
      const thinkingEv = this.store.appendSessionEvent(sessionId, "session.thinking", {
        sessionId,
        turnId,
        text: draft.thinking,
      });
      this.onSessionEvent(sessionId, thinkingEv);
    }

    if (draft.text.length > 0) {
      const msgEv = this.store.appendSessionEvent(sessionId, "session.assistant_message", {
        sessionId,
        turnId,
        text: draft.text,
      });
      this.onSessionEvent(sessionId, msgEv);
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
      session = await this.ensureHarnessLoaded(session);
      if (session.harnessSessionId === undefined) {
        throw new Error("Harness session ID is missing after load/resume");
      }

      const result = await adapter.prompt(
        {
          sessionId: session.sessionId,
          harnessSessionId: session.harnessSessionId,
          prompt: turn.prompt,
          runtimeMode: turn.runtimeMode,
          interactionMode: turn.interactionMode,
        },
        {
          onTextDelta: (delta) => {
            draft.throttler.push("text", delta);
          },
          onThinkingDelta: (delta) => {
            draft.throttler.push("thinking", delta);
          },
          onToolCall: (toolCall) => {
            this.handleToolCallEvent(draft, toolCall, false);
          },
          onToolCallUpdate: (toolCall) => {
            this.handleToolCallEvent(draft, toolCall, true);
          },
          ...(permissionHandler !== undefined
            ? {
                onPermissionRequest: (req) =>
                  permissionHandler(session.sessionId, turn.turnId, req),
              }
            : {}),
        },
      );

      if (!this.finalizeDraft(session.sessionId, turn.turnId, draft)) {
        return;
      }

      const completedAt = new Date().toISOString();
      const wasCancelled = draft.cancelled || result.stopReason === "cancelled";
      const terminalTurnStatus = wasCancelled ? "cancelled" : "completed";

      this.store.updateTurn(turn.turnId, {
        status: terminalTurnStatus,
        stopReason: result.stopReason,
        completedAt,
      });

      const endEv = this.store.appendSessionEvent(
        session.sessionId,
        wasCancelled ? "session.turn.cancelled" : "session.turn.completed",
        {
          sessionId: session.sessionId,
          turnId: turn.turnId,
          status: terminalTurnStatus,
          stopReason: result.stopReason,
          completedAt,
        },
      );
      this.onSessionEvent(session.sessionId, endEv);

      const remainingQueued = this.store.listQueuedTurns(session.sessionId).length;
      const updated = this.store.updateSession(
        session.sessionId,
        {
          status: "idle",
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
        const next = this.store.startNextQueuedTurn(session.sessionId);
        if (next !== null) {
          this.onSessionEvent(session.sessionId, next.sessionEvent);
          this.onMachineEvent(next.machineEvent);
          this.startTurnExecution(next.session, next.turn);
          return;
        }
      }

      this.scheduleIdleUnload(session.sessionId);
    } catch (err) {
      if (!this.finalizeDraft(session.sessionId, turn.turnId, draft)) {
        return;
      }

      const isProcessCrash = err instanceof HarnessProcessCrashError;
      const terminalStatus = isProcessCrash ? "interrupted" : "failed";
      const completedAt = new Date().toISOString();
      const errorMessage = err instanceof Error ? err.message : String(err);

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
      const updated = this.store.updateSession(
        session.sessionId,
        {
          status: terminalStatus,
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

  private handleUnexpectedProcessExit(sessionId: string, err: Error): void {
    this.clearIdleTimer(sessionId);
    if (this.disposed) {
      return;
    }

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
