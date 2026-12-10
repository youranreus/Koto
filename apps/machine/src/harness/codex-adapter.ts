import {
  type HarnessCapabilities,
  type HarnessId,
  harnessCapabilitiesSchema,
  type InteractionMode,
  type JsonObject,
  type JsonValue,
  type PlanStepStatus,
  type RuntimeMode,
  type SessionPlanStep,
  type SessionQuotaTelemetry,
  type SessionRateLimitWindow,
  type SessionTokenUsage,
  type ToolCallStatus,
  type ToolCallSummary,
  toolCallSummarySchema,
} from "@koto/protocol";
import { AcpJsonRpcClient, type AcpProcessCrashError } from "./acp-jsonrpc.ts";
import {
  type HarnessAdapter,
  type HarnessCreateSessionInput,
  type HarnessExternalSessionInfo,
  type HarnessPermissionDecision,
  type HarnessPermissionHandler,
  type HarnessPermissionOption,
  type HarnessPermissionRequest,
  HarnessProcessCrashError,
  type HarnessPromptCallbacks,
  type HarnessPromptInput,
  type HarnessPromptResult,
  type HarnessResumeSessionInput,
  type HarnessSessionHandle,
} from "./adapter.ts";
import type {
  CodexAccountRateLimitsUpdatedNotification,
  CodexAskForApproval,
  CodexCommandExecutionApprovalDecision,
  CodexCommandExecutionRequestApprovalParams,
  CodexCommandExecutionRequestApprovalResponse,
  CodexFileChangeApprovalDecision,
  CodexFileChangeRequestApprovalParams,
  CodexFileChangeRequestApprovalResponse,
  CodexInitializeParams,
  CodexMcpServerElicitationRequestParams,
  CodexMcpServerElicitationRequestResponse,
  CodexRateLimitWindow,
  CodexSandboxMode,
  CodexSandboxPolicy,
  CodexThreadListResponse,
  CodexThreadResumeResponse,
  CodexThreadStartResponse,
  CodexThreadTokenUsageUpdatedNotification,
  CodexToolRequestUserInputParams,
  CodexToolRequestUserInputResponse,
  CodexTurn,
  CodexTurnCompletedNotification,
  CodexTurnDiffUpdatedNotification,
  CodexTurnPlanStepStatus,
  CodexTurnPlanUpdatedNotification,
  CodexTurnStartedNotification,
  CodexTurnStartResponse,
} from "./codex-protocol.ts";
import { asRecord, buildStandardApprovalOptions } from "./shared.ts";
import { parseUnifiedDiffSummary } from "./unified-diff.ts";

export interface CodexHarnessAdapterOptions {
  readonly harnessId?: HarnessId;
  readonly command?: string;
  readonly args?: readonly string[];
  readonly getEnv?: () => NodeJS.ProcessEnv;
  readonly clientName?: string;
  readonly clientTitle?: string;
  readonly clientVersion?: string;
  readonly initTimeoutMs?: number;
  readonly promptTimeoutMs?: number;
}

interface PendingTurnCompletion {
  turnId: string | null;
  settled: boolean;
  readonly resolve: (turn: CodexTurn) => void;
  readonly reject: (err: Error) => void;
}

interface PendingTurnStart {
  settled: boolean;
  readonly promise: Promise<string | null>;
  readonly resolve: (turnId: string | null) => void;
}

interface ActiveCodexProcess {
  readonly sessionId: string;
  harnessSessionId: string;
  readonly cwd: string;
  runtimeMode: RuntimeMode;
  interactionMode: InteractionMode;
  readonly client: AcpJsonRpcClient;
  readonly capabilities: HarnessCapabilities;
  activeTurnId: string | null;
  pendingTurnStart: PendingTurnStart | null;
  pendingTurn: PendingTurnCompletion | null;
  earlyCompletedTurn: CodexTurn | null;
  activeCallbacks: HarnessPromptCallbacks | null;
  sessionPermissionHandler?: HarnessPermissionHandler;
  onProcessExit?: (error: Error) => void;
}

export const DEFAULT_CODEX_COMMAND = "codex";
export const DEFAULT_CODEX_ARGS = ["app-server"] as const;

export function createDefaultCodexCapabilities(): HarnessCapabilities {
  return harnessCapabilitiesSchema.parse({
    resumeSession: true,
    loadSession: false,
    listSessions: true,
    cancelTurn: true,
    steerTurn: true,
    requestPermission: true,
    thinkingStream: true,
    planStream: true,
    diffStream: true,
    imageInput: true,
    embeddedContext: true,
    rewindCheckpoint: false,
  });
}

function settlePendingTurnStart(pending: PendingTurnStart | null, turnId: string | null): void {
  if (pending !== null && !pending.settled) {
    pending.settled = true;
    pending.resolve(turnId);
  }
}

function normalizeEpochMs(ts: number): number {
  return ts > 1e12 ? ts : ts * 1000;
}

export interface CodexDerivedPolicy {
  readonly approvalPolicy: CodexAskForApproval;
  readonly sandboxMode: CodexSandboxMode;
  readonly sandboxPolicy: CodexSandboxPolicy;
}

export function deriveCodexPolicy(
  runtimeMode: RuntimeMode,
  interactionMode: InteractionMode,
  cwd: string,
): CodexDerivedPolicy {
  if (interactionMode === "plan") {
    return {
      approvalPolicy: "on-request",
      sandboxMode: "read-only",
      sandboxPolicy: { type: "readOnly", networkAccess: false },
    };
  }

  switch (runtimeMode) {
    case "full-access":
      return {
        approvalPolicy: "never",
        sandboxMode: "danger-full-access",
        sandboxPolicy: { type: "dangerFullAccess" },
      };
    case "approval-required":
    case "auto-accept-edits":
    case "auto":
      return {
        approvalPolicy: "on-request",
        sandboxMode: "workspace-write",
        sandboxPolicy: {
          type: "workspaceWrite",
          writableRoots: [cwd],
          networkAccess: false,
          excludeTmpdirEnvVar: false,
          excludeSlashTmp: false,
        },
      };
  }
}

function normalizePlanStepStatus(raw: CodexTurnPlanStepStatus | string): PlanStepStatus {
  switch (raw) {
    case "completed":
      return "completed";
    case "inProgress":
    case "in_progress":
      return "in_progress";
    default:
      return "pending";
  }
}

function normalizeRateLimitWindow(
  win: CodexRateLimitWindow | null | undefined,
): SessionRateLimitWindow | undefined {
  if (win === null || win === undefined || typeof win.usedPercent !== "number") {
    return undefined;
  }
  const usedPercent = Math.max(0, Math.min(100, win.usedPercent));
  const resetsAt =
    typeof win.resetsAt === "number" && Number.isFinite(win.resetsAt)
      ? new Date(normalizeEpochMs(win.resetsAt)).toISOString()
      : undefined;
  return {
    usedPercent,
    ...(typeof win.windowDurationMins === "number" && win.windowDurationMins >= 0
      ? { windowDurationMins: Math.round(win.windowDurationMins) }
      : {}),
    ...(resetsAt !== undefined ? { resetsAt } : {}),
  };
}

function normalizeItemStatus(raw: unknown, fallback: ToolCallStatus): ToolCallStatus {
  switch (raw) {
    case "completed":
    case "succeeded":
      return "completed";
    case "failed":
    case "error":
      return "failed";
    case "declined":
    case "cancelled":
    case "canceled":
      return "cancelled";
    case "inProgress":
    case "in_progress":
    case "running":
      return "in_progress";
    case "pending":
      return "pending";
    default:
      return fallback;
  }
}

function normalizeThreadItemToToolCall(
  item: Record<string, unknown>,
  defaultStatus: ToolCallStatus,
): ToolCallSummary | null {
  const itemType = typeof item.type === "string" ? item.type : "";
  // Skip conversational text & reasoning items (handled via text/thinking deltas)
  if (
    itemType === "agentMessage" ||
    itemType === "userMessage" ||
    itemType === "reasoning" ||
    itemType === "plan" ||
    itemType.length === 0
  ) {
    return null;
  }

  const toolCallId = typeof item.id === "string" && item.id.length > 0 ? item.id : null;
  if (toolCallId === null) {
    return null;
  }

  let title = itemType;
  let kind: string = itemType;
  let rawInput: JsonValue | undefined;
  let rawOutput: JsonValue | undefined;

  if (itemType === "commandExecution") {
    kind = "execute";
    const cmd = typeof item.command === "string" ? item.command : "";
    title = cmd.length > 0 ? cmd : "Run command";
    rawInput = {
      ...(cmd.length > 0 ? { command: cmd } : {}),
      ...(typeof item.cwd === "string" ? { cwd: item.cwd } : {}),
    };
    if (typeof item.aggregatedOutput === "string" || typeof item.exitCode === "number") {
      rawOutput = {
        ...(typeof item.aggregatedOutput === "string" ? { output: item.aggregatedOutput } : {}),
        ...(typeof item.exitCode === "number" ? { exitCode: item.exitCode } : {}),
      };
    }
  } else if (itemType === "fileChange") {
    kind = "edit";
    title = "Apply file changes";
    if (Array.isArray(item.changes)) {
      rawInput = { changes: item.changes as JsonValue };
    }
  } else if (itemType === "mcpToolCall") {
    kind = "mcp";
    const server = typeof item.server === "string" ? item.server : "mcp";
    const tool = typeof item.tool === "string" ? item.tool : "tool";
    title = `${server}/${tool}`;
    if (item.arguments !== undefined) {
      rawInput = item.arguments as JsonValue;
    }
    if (item.result !== undefined) {
      rawOutput = item.result as JsonValue;
    }
  } else if (itemType === "webSearch") {
    kind = "search";
    title = typeof item.query === "string" && item.query.length > 0 ? item.query : "Web search";
  }

  return toolCallSummarySchema.parse({
    toolCallId,
    title,
    kind,
    status: normalizeItemStatus(item.status, defaultStatus),
    ...(rawInput !== undefined ? { rawInput } : {}),
    ...(rawOutput !== undefined ? { rawOutput } : {}),
  });
}

function mapDecisionToCodexApproval(
  decision: HarnessPermissionDecision,
): CodexCommandExecutionApprovalDecision & CodexFileChangeApprovalDecision {
  if (decision.outcome === "cancelled") {
    return "cancel";
  }
  if (decision.outcome === "elicitation_response") {
    return decision.action === "accept"
      ? "accept"
      : decision.action === "decline"
        ? "decline"
        : "cancel";
  }
  switch (decision.decision) {
    case "accept":
      return "accept";
    case "acceptForSession":
    case "acceptAlways":
      return "acceptForSession";
    case "decline":
      return "decline";
    default:
      if (decision.optionId === "acceptForSession" || decision.optionId === "acceptAlways") {
        return "acceptForSession";
      }
      if (decision.optionId === "decline") {
        return "decline";
      }
      return "accept";
  }
}

/**
 * Native Codex HarnessAdapter speaking `codex app-server` JSON-RPC 2.0 over stdio (NDJSON).
 * Supports native mid-turn `turn/steer`, `turn/diff/updated`, `turn/plan/updated`,
 * token/quota telemetry, and `requestApproval` -> Runtime Request suspension.
 */
export class CodexHarnessAdapter implements HarnessAdapter {
  readonly harnessId: HarnessId;

  private readonly command: string;
  private readonly args: readonly string[];
  private readonly getEnv: () => NodeJS.ProcessEnv;
  private readonly clientName: string;
  private readonly clientTitle: string;
  private readonly clientVersion: string;
  private readonly initTimeoutMs: number;
  private readonly promptTimeoutMs: number;

  private readonly processes = new Map<string, ActiveCodexProcess>();

  constructor(options: CodexHarnessAdapterOptions = {}) {
    this.harnessId = options.harnessId ?? "codex";
    this.command = options.command ?? DEFAULT_CODEX_COMMAND;
    this.args = options.args ?? [...DEFAULT_CODEX_ARGS];
    this.getEnv = options.getEnv ?? (() => ({ ...process.env }));
    this.clientName = options.clientName ?? "koto-machine";
    this.clientTitle = options.clientTitle ?? "Koto Machine";
    this.clientVersion = options.clientVersion ?? "0.1.0";
    this.initTimeoutMs = options.initTimeoutMs ?? 30_000;
    this.promptTimeoutMs = options.promptTimeoutMs ?? 0;
  }

  getDefaultCapabilities(): HarnessCapabilities {
    return createDefaultCodexCapabilities();
  }

  isSessionLoaded(sessionId: string): boolean {
    return this.processes.get(sessionId)?.client.isAlive() ?? false;
  }

  async createSession(input: HarnessCreateSessionInput): Promise<HarnessSessionHandle> {
    return this.openSession(input, async (proc) => {
      const policy = deriveCodexPolicy(input.runtimeMode, input.interactionMode, input.cwd);
      const response = await proc.client.request<CodexThreadStartResponse>(
        "thread/start",
        {
          cwd: input.cwd,
          approvalPolicy: policy.approvalPolicy,
          sandbox: policy.sandboxMode,
        },
        this.initTimeoutMs,
      );

      const threadId = response?.thread?.id;
      if (typeof threadId !== "string" || threadId.length === 0) {
        throw new Error("Codex thread/start response did not include a valid thread.id");
      }
      return threadId;
    });
  }

  async resumeSession(input: HarnessResumeSessionInput): Promise<HarnessSessionHandle> {
    return this.openSession(input, async (proc) => {
      const policy = deriveCodexPolicy(input.runtimeMode, input.interactionMode, input.cwd);
      const response = await proc.client.request<CodexThreadResumeResponse>(
        "thread/resume",
        {
          threadId: input.harnessSessionId,
          cwd: input.cwd,
          approvalPolicy: policy.approvalPolicy,
          sandbox: policy.sandboxMode,
        },
        this.initTimeoutMs,
      );
      const threadId = response?.thread?.id ?? input.harnessSessionId;
      if (typeof threadId !== "string" || threadId.length === 0) {
        throw new Error("Codex thread/resume response did not include a valid thread.id");
      }
      return threadId;
    });
  }

  async listSessions(cwd?: string): Promise<readonly HarnessExternalSessionInfo[]> {
    const firstLoaded = [...this.processes.values()].find((p) => p.client.isAlive());
    let tempClient: AcpJsonRpcClient | null = null;
    try {
      let client = firstLoaded?.client;
      if (client === undefined) {
        tempClient = new AcpJsonRpcClient({
          command: this.command,
          args: this.args,
          cwd: cwd ?? process.cwd(),
          env: this.getEnv(),
          requestTimeoutMs: this.initTimeoutMs,
        });
        await tempClient.request("initialize", this.buildInitializePayload(), this.initTimeoutMs);
        tempClient.notify("initialized");
        client = tempClient;
      }

      const result = await client.request<CodexThreadListResponse>(
        "thread/list",
        cwd !== undefined ? { cwd } : {},
        this.initTimeoutMs,
      );
      const rawList = Array.isArray(result?.data) ? result.data : [];
      const sessions: HarnessExternalSessionInfo[] = [];
      for (const thread of rawList) {
        if (typeof thread?.id === "string" && thread.id.length > 0) {
          sessions.push({
            harnessSessionId: thread.id,
            ...(typeof thread.cwd === "string" ? { cwd: thread.cwd } : {}),
            ...(typeof thread.name === "string" && thread.name.length > 0
              ? { title: thread.name }
              : typeof thread.preview === "string" && thread.preview.length > 0
                ? { title: thread.preview }
                : {}),
            ...(typeof thread.updatedAt === "number"
              ? {
                  updatedAt: new Date(normalizeEpochMs(thread.updatedAt)).toISOString(),
                }
              : {}),
          });
        }
      }
      return sessions;
    } finally {
      if (tempClient !== null) {
        await tempClient.close();
      }
    }
  }

  async prompt(
    input: HarnessPromptInput,
    callbacks: HarnessPromptCallbacks,
  ): Promise<HarnessPromptResult> {
    const proc = this.processes.get(input.sessionId);
    if (proc === undefined || !proc.client.isAlive()) {
      throw new Error(`Codex app-server process for session "${input.sessionId}" is not loaded`);
    }

    proc.runtimeMode = input.runtimeMode;
    proc.interactionMode = input.interactionMode;
    proc.activeCallbacks = callbacks;
    proc.earlyCompletedTurn = null;

    let resolveTurnStart!: (turnId: string | null) => void;
    const turnStartPromise = new Promise<string | null>((resolve) => {
      resolveTurnStart = resolve;
    });
    const pendingTurnStart: PendingTurnStart = {
      settled: false,
      promise: turnStartPromise,
      resolve: resolveTurnStart,
    };
    proc.pendingTurnStart = pendingTurnStart;

    let pendingTurn!: PendingTurnCompletion;
    const turnFinishedPromise = new Promise<CodexTurn>((resolve, reject) => {
      pendingTurn = {
        turnId: null,
        settled: false,
        resolve,
        reject,
      };
    });
    proc.pendingTurn = pendingTurn;

    let promptTimer: ReturnType<typeof setTimeout> | null = null;
    if (this.promptTimeoutMs > 0) {
      promptTimer = setTimeout(() => {
        if (!pendingTurn.settled) {
          pendingTurn.settled = true;
          pendingTurn.reject(new Error(`Codex turn timed out after ${this.promptTimeoutMs}ms`));
        }
      }, this.promptTimeoutMs);
      promptTimer.unref();
    }

    try {
      const policy = deriveCodexPolicy(input.runtimeMode, input.interactionMode, proc.cwd);
      const turnInput: Array<Record<string, unknown>> = [];
      if (input.prompt.length > 0) {
        turnInput.push({ type: "text", text: input.prompt, text_elements: [] });
      }
      for (const attachment of input.attachments ?? []) {
        if (attachment.kind === "image" && proc.capabilities.imageInput) {
          turnInput.push({ type: "localImage", path: attachment.filePath });
        } else {
          turnInput.push({
            type: "text",
            text: `[Attachment: ${attachment.filename} (${attachment.mimeType}, ${attachment.sizeBytes} bytes) at ${attachment.filePath}]`,
            text_elements: [],
          });
        }
      }
      if (turnInput.length === 0) {
        turnInput.push({ type: "text", text: "", text_elements: [] });
      }
      const startResponse = await proc.client.request<CodexTurnStartResponse>(
        "turn/start",
        {
          threadId: input.harnessSessionId,
          input: turnInput,
          cwd: proc.cwd,
          approvalPolicy: policy.approvalPolicy,
          sandboxPolicy: policy.sandboxPolicy,
        },
        this.initTimeoutMs,
      );

      const startedTurnId = startResponse?.turn?.id ?? null;
      if (startedTurnId !== null) {
        proc.activeTurnId = startedTurnId;
        pendingTurn.turnId = startedTurnId;
      }

      // If turn/completed arrived synchronously before turn/start resolved
      const earlyCompleted = proc.earlyCompletedTurn as CodexTurn | null;
      if (
        !pendingTurn.settled &&
        earlyCompleted !== null &&
        (startedTurnId === null || earlyCompleted.id === startedTurnId)
      ) {
        settlePendingTurnStart(pendingTurnStart, null);
        pendingTurn.settled = true;
        pendingTurn.resolve(earlyCompleted);
      } else {
        settlePendingTurnStart(pendingTurnStart, startedTurnId);
      }

      const completedTurn = await turnFinishedPromise;

      if (completedTurn.status === "failed") {
        const message = completedTurn.error?.message || "Codex turn failed";
        throw new Error(message);
      }

      const stopReason = completedTurn.status === "interrupted" ? "cancelled" : "end_turn";

      return {
        stopReason,
        rawResult: completedTurn as unknown as JsonValue,
      };
    } catch (err) {
      settlePendingTurnStart(pendingTurnStart, null);
      // Prevent unhandled rejection if turnFinishedPromise rejects after turn/start failed
      if (!pendingTurn.settled) {
        pendingTurn.settled = true;
      }
      throw err;
    } finally {
      if (promptTimer !== null) {
        clearTimeout(promptTimer);
      }
      settlePendingTurnStart(pendingTurnStart, null);
      if (proc.pendingTurnStart === pendingTurnStart) {
        proc.pendingTurnStart = null;
      }
      if (proc.pendingTurn === pendingTurn) {
        proc.pendingTurn = null;
      }
      proc.activeTurnId = null;
      proc.earlyCompletedTurn = null;
      if (proc.activeCallbacks === callbacks) {
        proc.activeCallbacks = null;
      }
    }
  }

  async steerTurn(sessionId: string, harnessSessionId: string, prompt: string): Promise<void> {
    const proc = this.processes.get(sessionId);
    if (proc === undefined || !proc.client.isAlive()) {
      throw new Error(`Codex app-server process for session "${sessionId}" is not loaded`);
    }
    let expectedTurnId = proc.activeTurnId;
    if (expectedTurnId === null && proc.pendingTurnStart !== null) {
      expectedTurnId = await proc.pendingTurnStart.promise;
    }
    if (
      expectedTurnId === null ||
      !proc.client.isAlive() ||
      proc.activeTurnId !== expectedTurnId ||
      proc.pendingTurn === null ||
      proc.pendingTurn.settled
    ) {
      throw new Error(`No active Codex turn to steer for session "${sessionId}"`);
    }

    await proc.client.request(
      "turn/steer",
      {
        threadId: harnessSessionId,
        expectedTurnId,
        input: [{ type: "text", text: prompt, text_elements: [] }],
      },
      this.initTimeoutMs,
    );
  }

  async cancel(sessionId: string, harnessSessionId: string): Promise<void> {
    const proc = this.processes.get(sessionId);
    if (proc === undefined || !proc.client.isAlive()) {
      return;
    }
    const turnId = proc.activeTurnId;
    if (turnId === null) {
      return;
    }
    try {
      await proc.client.request(
        "turn/interrupt",
        {
          threadId: harnessSessionId,
          turnId,
        },
        this.initTimeoutMs,
      );
    } catch {
      // Best-effort interrupt if turn already finished or process exited
    }
  }

  async unloadSession(sessionId: string): Promise<void> {
    const proc = this.processes.get(sessionId);
    if (proc === undefined) {
      return;
    }
    this.processes.delete(sessionId);
    settlePendingTurnStart(proc.pendingTurnStart, null);
    proc.pendingTurnStart = null;
    if (proc.pendingTurn !== null && !proc.pendingTurn.settled) {
      proc.pendingTurn.settled = true;
      proc.pendingTurn.reject(new Error("Codex session unloaded"));
    }
    proc.pendingTurn = null;
    proc.activeCallbacks = null;
    proc.activeTurnId = null;
    await proc.client.close();
  }

  async dispose(): Promise<void> {
    const sessionIds = [...this.processes.keys()];
    await Promise.allSettled(sessionIds.map((id) => this.unloadSession(id)));
  }

  private buildInitializePayload(): CodexInitializeParams {
    return {
      clientInfo: {
        name: this.clientName,
        title: this.clientTitle,
        version: this.clientVersion,
      },
      capabilities: {
        experimentalApi: true,
      },
    };
  }

  private async openSession(
    input: {
      readonly sessionId: string;
      readonly cwd: string;
      readonly runtimeMode: RuntimeMode;
      readonly interactionMode: InteractionMode;
      readonly onProcessExit?: (error: Error) => void;
      readonly onPermissionRequest?: HarnessPermissionHandler;
    },
    attach: (proc: ActiveCodexProcess) => Promise<string>,
  ): Promise<HarnessSessionHandle> {
    await this.unloadSession(input.sessionId);

    const proc = await this.spawnAndInitialize({
      sessionId: input.sessionId,
      cwd: input.cwd,
      runtimeMode: input.runtimeMode,
      interactionMode: input.interactionMode,
      ...(input.onProcessExit !== undefined ? { onProcessExit: input.onProcessExit } : {}),
      ...(input.onPermissionRequest !== undefined
        ? { onPermissionRequest: input.onPermissionRequest }
        : {}),
    });

    try {
      const harnessSessionId = await attach(proc);
      proc.harnessSessionId = harnessSessionId;
      return {
        harnessId: this.harnessId,
        harnessSessionId,
        capabilities: proc.capabilities,
      };
    } catch (err) {
      await this.unloadSession(input.sessionId);
      throw err;
    }
  }

  private async spawnAndInitialize(input: {
    readonly sessionId: string;
    readonly cwd: string;
    readonly runtimeMode: RuntimeMode;
    readonly interactionMode: InteractionMode;
    readonly onProcessExit?: (error: Error) => void;
    readonly onPermissionRequest?: HarnessPermissionHandler;
  }): Promise<ActiveCodexProcess> {
    let procRef: ActiveCodexProcess | null = null;

    const client = new AcpJsonRpcClient({
      command: this.command,
      args: this.args,
      cwd: input.cwd,
      env: this.getEnv(),
      requestTimeoutMs: this.initTimeoutMs,
      onNotification: (method, params) => {
        if (procRef !== null) {
          this.handleNotification(procRef, method, params);
        }
      },
      onRequest: (method, params) => {
        if (procRef === null) {
          return Promise.reject(new Error("Codex process not initialized"));
        }
        return this.handleServerRequest(procRef, method, params);
      },
      onUnexpectedExit: (err: AcpProcessCrashError) => {
        const current = this.processes.get(input.sessionId);
        if (current !== undefined && current.client === client) {
          this.processes.delete(input.sessionId);
          const crashErr = new HarnessProcessCrashError(
            `Codex app-server exited unexpectedly (code=${err.exitCode ?? "null"}, signal=${err.signal ?? "null"})`,
            err.exitCode,
            err.signal,
            err.stderrTail,
          );
          settlePendingTurnStart(current.pendingTurnStart, null);
          current.pendingTurnStart = null;
          if (current.pendingTurn !== null && !current.pendingTurn.settled) {
            current.pendingTurn.settled = true;
            current.pendingTurn.reject(crashErr);
          }
          current.onProcessExit?.(crashErr);
        }
      },
    });

    try {
      await client.request("initialize", this.buildInitializePayload(), this.initTimeoutMs);
      client.notify("initialized");
      const capabilities = createDefaultCodexCapabilities();
      const proc: ActiveCodexProcess = {
        sessionId: input.sessionId,
        harnessSessionId: "",
        cwd: input.cwd,
        runtimeMode: input.runtimeMode,
        interactionMode: input.interactionMode,
        client,
        capabilities,
        activeTurnId: null,
        pendingTurnStart: null,
        pendingTurn: null,
        earlyCompletedTurn: null,
        activeCallbacks: null,
        ...(input.onPermissionRequest !== undefined
          ? { sessionPermissionHandler: input.onPermissionRequest }
          : {}),
        ...(input.onProcessExit !== undefined ? { onProcessExit: input.onProcessExit } : {}),
      };
      procRef = proc;
      this.processes.set(input.sessionId, proc);
      return proc;
    } catch (err) {
      await client.close();
      throw err;
    }
  }

  private handleNotification(proc: ActiveCodexProcess, method: string, params: unknown): void {
    const rec = asRecord(params);
    if (rec === null) {
      return;
    }

    switch (method) {
      case "turn/started": {
        const started = rec as unknown as CodexTurnStartedNotification;
        if (typeof started.turn?.id === "string" && started.turn.id.length > 0) {
          proc.activeTurnId = started.turn.id;
          if (proc.pendingTurn !== null && proc.pendingTurn.turnId === null) {
            proc.pendingTurn.turnId = started.turn.id;
          }
          settlePendingTurnStart(proc.pendingTurnStart, started.turn.id);
        }
        return;
      }

      case "turn/completed": {
        const completed = rec as unknown as CodexTurnCompletedNotification;
        const turn = completed.turn;
        if (turn === undefined || typeof turn.id !== "string") {
          return;
        }
        if (proc.pendingTurn !== null && !proc.pendingTurn.settled) {
          if (proc.pendingTurn.turnId === null || proc.pendingTurn.turnId === turn.id) {
            settlePendingTurnStart(proc.pendingTurnStart, null);
            proc.pendingTurn.settled = true;
            proc.pendingTurn.resolve(turn);
          }
        } else {
          proc.earlyCompletedTurn = turn;
        }
        return;
      }

      case "item/agentMessage/delta": {
        const delta = typeof rec.delta === "string" ? rec.delta : "";
        if (delta.length > 0) {
          proc.activeCallbacks?.onTextDelta(delta);
        }
        return;
      }

      case "item/reasoning/summaryTextDelta":
      case "item/reasoning/textDelta": {
        const delta = typeof rec.delta === "string" ? rec.delta : "";
        if (delta.length > 0) {
          proc.activeCallbacks?.onThinkingDelta(delta);
        }
        return;
      }

      case "item/started": {
        const item = asRecord(rec.item);
        if (item !== null) {
          const summary = normalizeThreadItemToToolCall(item, "in_progress");
          if (summary !== null) {
            proc.activeCallbacks?.onToolCall(summary);
          }
        }
        return;
      }

      case "item/completed": {
        const item = asRecord(rec.item);
        if (item !== null) {
          const summary = normalizeThreadItemToToolCall(item, "completed");
          if (summary !== null) {
            proc.activeCallbacks?.onToolCallUpdate({
              toolCallId: summary.toolCallId,
              title: summary.title,
              ...(summary.kind !== undefined ? { kind: summary.kind } : {}),
              status: summary.status,
              ...(summary.rawInput !== undefined ? { rawInput: summary.rawInput } : {}),
              ...(summary.rawOutput !== undefined ? { rawOutput: summary.rawOutput } : {}),
            });
          }
        }
        return;
      }

      case "turn/plan/updated": {
        const planNotif = rec as unknown as CodexTurnPlanUpdatedNotification;
        const rawSteps = Array.isArray(planNotif.plan) ? planNotif.plan : [];
        const steps: SessionPlanStep[] = rawSteps
          .filter((s) => typeof s?.step === "string" && s.step.length > 0)
          .map((s) => ({
            step: s.step,
            status: normalizePlanStepStatus(s.status),
          }));
        proc.activeCallbacks?.onPlanUpdate?.({
          ...(typeof planNotif.explanation === "string" && planNotif.explanation.length > 0
            ? { explanation: planNotif.explanation }
            : {}),
          steps,
        });
        return;
      }

      case "turn/diff/updated": {
        const diffNotif = rec as unknown as CodexTurnDiffUpdatedNotification;
        if (typeof diffNotif.diff === "string") {
          proc.activeCallbacks?.onDiffUpdate?.(parseUnifiedDiffSummary(diffNotif.diff));
        }
        return;
      }

      case "thread/tokenUsage/updated": {
        const usageNotif = rec as unknown as CodexThreadTokenUsageUpdatedNotification;
        const total = usageNotif.tokenUsage?.total;
        if (total !== undefined && typeof total.totalTokens === "number") {
          const tokenUsage: SessionTokenUsage = {
            totalTokens: Math.max(0, Math.round(total.totalTokens)),
            inputTokens: Math.max(0, Math.round(total.inputTokens ?? 0)),
            ...(typeof total.cachedInputTokens === "number"
              ? { cachedInputTokens: Math.max(0, Math.round(total.cachedInputTokens)) }
              : {}),
            outputTokens: Math.max(0, Math.round(total.outputTokens ?? 0)),
            ...(typeof total.reasoningOutputTokens === "number"
              ? { reasoningOutputTokens: Math.max(0, Math.round(total.reasoningOutputTokens)) }
              : {}),
            ...(typeof usageNotif.tokenUsage.modelContextWindow === "number" &&
            usageNotif.tokenUsage.modelContextWindow > 0
              ? { modelContextWindow: Math.round(usageNotif.tokenUsage.modelContextWindow) }
              : {}),
          };
          proc.activeCallbacks?.onTelemetryUpdate?.({ tokenUsage });
        }
        return;
      }

      case "account/rateLimits/updated": {
        const rlNotif = rec as unknown as CodexAccountRateLimitsUpdatedNotification;
        const rl = rlNotif.rateLimits;
        if (rl !== undefined && rl !== null) {
          const primary = normalizeRateLimitWindow(rl.primary);
          const secondary = normalizeRateLimitWindow(rl.secondary);
          const quota: SessionQuotaTelemetry = {
            ...(typeof rl.limitId === "string" && rl.limitId.length > 0
              ? { limitId: rl.limitId }
              : {}),
            ...(typeof rl.limitName === "string" && rl.limitName.length > 0
              ? { limitName: rl.limitName }
              : {}),
            ...(typeof rl.planType === "string" && rl.planType.length > 0
              ? { planType: rl.planType }
              : {}),
            ...(primary !== undefined ? { primary } : {}),
            ...(secondary !== undefined ? { secondary } : {}),
          };
          proc.activeCallbacks?.onTelemetryUpdate?.({ quota });
        }
        return;
      }
    }
  }

  private async requestCodexApproval(
    proc: ActiveCodexProcess,
    handler: HarnessPermissionHandler | undefined,
    params: {
      readonly title: string;
      readonly reason?: string | null | undefined;
      readonly toolCall: ToolCallSummary;
    },
  ): Promise<
    CodexCommandExecutionRequestApprovalResponse & CodexFileChangeRequestApprovalResponse
  > {
    const permissionRequest: HarnessPermissionRequest = {
      harnessSessionId: proc.harnessSessionId,
      kind: "permission",
      title: params.title,
      ...(typeof params.reason === "string" && params.reason.length > 0
        ? { message: params.reason }
        : {}),
      toolCall: params.toolCall,
      options: buildStandardApprovalOptions(),
    };

    const decision: HarnessPermissionDecision = handler
      ? await handler(permissionRequest)
      : { outcome: "selected", optionId: "decline", decision: "decline" };

    return {
      decision: mapDecisionToCodexApproval(decision),
    };
  }

  private async handleServerRequest(
    proc: ActiveCodexProcess,
    method: string,
    params: unknown,
  ): Promise<unknown> {
    const rec = asRecord(params) ?? {};
    const handler = proc.activeCallbacks?.onPermissionRequest ?? proc.sessionPermissionHandler;

    if (method === "item/commandExecution/requestApproval") {
      const req = rec as unknown as CodexCommandExecutionRequestApprovalParams;
      if (proc.runtimeMode === "full-access" && proc.interactionMode !== "plan") {
        const res: CodexCommandExecutionRequestApprovalResponse = { decision: "accept" };
        return res;
      }

      const commandText =
        typeof req.command === "string" && req.command.length > 0
          ? req.command
          : "Run shell command";
      const toolCall = toolCallSummarySchema.parse({
        toolCallId:
          typeof req.itemId === "string" && req.itemId.length > 0 ? req.itemId : "cmd-approval",
        title: commandText,
        kind: "execute",
        status: "pending",
        rawInput: {
          command: commandText,
          ...(typeof req.cwd === "string" ? { cwd: req.cwd } : {}),
        },
      });

      return this.requestCodexApproval(proc, handler, {
        title: `Run command: ${commandText}`,
        reason: req.reason,
        toolCall,
      });
    }

    if (method === "item/fileChange/requestApproval") {
      const req = rec as unknown as CodexFileChangeRequestApprovalParams;
      if (
        proc.interactionMode !== "plan" &&
        (proc.runtimeMode === "auto-accept-edits" ||
          proc.runtimeMode === "auto" ||
          proc.runtimeMode === "full-access")
      ) {
        const res: CodexFileChangeRequestApprovalResponse = { decision: "accept" };
        return res;
      }

      const toolCall = toolCallSummarySchema.parse({
        toolCallId:
          typeof req.itemId === "string" && req.itemId.length > 0 ? req.itemId : "file-approval",
        title: req.grantRoot ? `Modify files in ${req.grantRoot}` : "Apply file changes",
        kind: "edit",
        status: "pending",
        ...(typeof req.grantRoot === "string" ? { rawInput: { grantRoot: req.grantRoot } } : {}),
      });

      return this.requestCodexApproval(proc, handler, {
        title: toolCall.title,
        reason: req.reason,
        toolCall,
      });
    }

    if (method === "item/tool/requestUserInput") {
      const req = rec as unknown as CodexToolRequestUserInputParams;
      const questions = Array.isArray(req.questions) ? req.questions : [];
      const firstQuestion = questions[0];
      const options: HarnessPermissionOption[] = (firstQuestion?.options ?? []).map(
        (opt: { readonly label: string; readonly description?: string }) => ({
          optionId: opt.label,
          name: opt.label,
          kind: "choice",
        }),
      );

      const permissionRequest: HarnessPermissionRequest = {
        harnessSessionId: proc.harnessSessionId,
        kind: "elicitation",
        title: firstQuestion?.header || firstQuestion?.question || "Input required",
        ...(firstQuestion?.question !== undefined ? { message: firstQuestion.question } : {}),
        options,
        requestedSchema: {
          type: "object",
          questions: questions as unknown as JsonValue,
        } as JsonObject,
      };

      const decision: HarnessPermissionDecision = handler
        ? await handler(permissionRequest)
        : { outcome: "elicitation_response", action: "decline" };

      const answers: Record<string, { readonly answers: readonly string[] }> = {};
      if (decision.outcome === "elicitation_response" && decision.action === "accept") {
        const content = decision.content ?? {};
        for (const q of questions) {
          const val = content[q.id] ?? content.selectedOptionId;
          if (typeof val === "string") {
            answers[q.id] = { answers: [val] };
          } else if (Array.isArray(val)) {
            answers[q.id] = { answers: val.filter((v): v is string => typeof v === "string") };
          }
        }
      }
      const res: CodexToolRequestUserInputResponse = { answers };
      return res;
    }

    if (method === "mcpServer/elicitation/request") {
      const req = rec as unknown as CodexMcpServerElicitationRequestParams;
      const permissionRequest: HarnessPermissionRequest = {
        harnessSessionId: proc.harnessSessionId,
        kind: "elicitation",
        title: req.serverName ? `${req.serverName}: Input required` : "Input required",
        ...(typeof req.message === "string" ? { message: req.message } : {}),
        options: [],
        ...(req.requestedSchema !== undefined
          ? { requestedSchema: req.requestedSchema as JsonObject }
          : {}),
      };

      const decision: HarnessPermissionDecision = handler
        ? await handler(permissionRequest)
        : { outcome: "elicitation_response", action: "decline" };

      if (decision.outcome === "elicitation_response") {
        const res: CodexMcpServerElicitationRequestResponse = {
          action: decision.action,
          content: decision.action === "accept" ? (decision.content ?? null) : null,
          _meta: null,
        };
        return res;
      }

      const res: CodexMcpServerElicitationRequestResponse = {
        action: "cancel",
        content: null,
        _meta: null,
      };
      return res;
    }

    throw new Error(`Unsupported Codex app-server request method "${method}"`);
  }
}
