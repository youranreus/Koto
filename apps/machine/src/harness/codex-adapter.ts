import { readFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import {
  type HarnessAccountInfo,
  type HarnessCapabilities,
  type HarnessId,
  type HarnessModelInfo,
  harnessCapabilitiesSchema,
  harnessModelInfoSchema,
  harnessThinkingOptionSchema,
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
import { formSchema, questionsFrom } from "../questions.ts";
import { AcpJsonRpcClient, AcpJsonRpcError, type AcpProcessCrashError } from "./acp-jsonrpc.ts";
import {
  type HarnessAdapter,
  type HarnessCompactInput,
  type HarnessCreateSessionInput,
  type HarnessExternalSessionInfo,
  type HarnessPermissionDecision,
  type HarnessPermissionHandler,
  type HarnessPermissionOption,
  type HarnessPermissionRequest,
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
  HarnessUnresumableContextError,
  type HarnessUpdateSessionConfigInput,
} from "./adapter.ts";
import type {
  CodexAccountRateLimitsUpdatedNotification,
  CodexAccountReadResponse,
  CodexAskForApproval,
  CodexCommandExecutionApprovalDecision,
  CodexCommandExecutionRequestApprovalParams,
  CodexCommandExecutionRequestApprovalResponse,
  CodexFileChangeApprovalDecision,
  CodexFileChangeRequestApprovalParams,
  CodexFileChangeRequestApprovalResponse,
  CodexInitializeParams,
  CodexInitializeResponse,
  CodexMcpServerElicitationRequestParams,
  CodexMcpServerElicitationRequestResponse,
  CodexModel,
  CodexModelListResponse,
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
import { GenerationSampler } from "./generation-speed.ts";
import { registerSession, stdio, summarizeQueries, withTools } from "./koto-mcp.ts";
import {
  type ConfirmedRuntimeContext,
  canAttachRuntime,
  prepareRuntimeParts,
  projectInstructionBlock,
  reportRuntimeContext,
} from "./runtime-context.ts";
import {
  asRecord,
  buildStandardApprovalOptions,
  formatAttachmentFallbackNote,
  formatThinkingLevelLabel,
  isAuthErrorMessage,
  mergeRuntimeEnv,
  promptParts,
  resolveExecutablePath,
} from "./shared.ts";
import { quotaWindows } from "./subscription-usage.ts";
import { runTitleCommand } from "./title-command.ts";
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
  generation?: GenerationSampler | undefined;
  manualCompaction?: boolean;
  earlyPlans?: Record<string, unknown>[];
  compacted?: boolean;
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

interface ActiveToolItemState {
  title: string;
  kind?: string;
  rawInput?: JsonValue;
  output: string;
  progress?: string;
  flushTimer: ReturnType<typeof setTimeout> | null;
}

const MAX_STREAMED_TOOL_OUTPUT_CHARS = 65_536;
const TOOL_OUTPUT_FLUSH_INTERVAL_MS = 250;

function codexWindowCatalog(home: string) {
  const result = new Map<string, NonNullable<HarnessModelInfo["contextWindows"]>>();
  try {
    const cache = JSON.parse(readFileSync(join(home, "models_cache.json"), "utf8"));
    for (const { slug, context_window: base, max_context_window: max } of cache.models) {
      if (!Number.isSafeInteger(base) || !Number.isSafeInteger(max) || base <= 0 || max <= base)
        continue;
      const sizes = [base, ...(base < 500000 && max > 500000 ? [500000] : []), max];
      result.set(
        slug,
        sizes.map((size) => ({
          value: size === base ? "default" : String(size),
          label: size % 1000 ? String(size) : size / 1000 + "K",
          isDefault: size === base,
        })),
      );
    }
  } catch {
    // Model metadata is optional on older or third-party servers.
  }
  return result;
}

function windowConfig(value?: string) {
  if (!value || value === "default") return {};
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) <= 0)
    throw new Error("无效的上下文长度");
  return { model_context_window: Number(value) };
}

interface ActiveCodexProcess {
  contextWindow?: string;
  kotoMcp?: NonNullable<HarnessCreateSessionInput["kotoMcp"]>;
  supportsAdditionalContext: boolean;
  sentContext?: ConfirmedRuntimeContext;
  readonly sessionId: string;
  harnessSessionId: string;
  readonly cwd: string;
  runtimeMode: RuntimeMode;
  interactionMode: InteractionMode;
  model?: string;
  thinkingLevel?: string;
  readonly client: AcpJsonRpcClient;
  readonly capabilities: HarnessCapabilities;
  activeTurnId: string | null;
  pendingTurnStart: PendingTurnStart | null;
  pendingTurn: PendingTurnCompletion | null;
  earlyCompletedTurn: CodexTurn | null;
  activeCallbacks: HarnessPromptCallbacks | null;
  childSink?: HarnessPromptCallbacks["onChildEvent"];
  readonly threadParents: Map<string, string>;
  readonly activeToolItems: Map<string, ActiveToolItemState>;
  sessionPermissionHandler?: HarnessPermissionHandler;
  onProcessExit?: (error: Error) => void;
}

export const DEFAULT_CODEX_COMMAND = "codex";
export const DEFAULT_CODEX_ARGS = ["app-server"] as const;

function codexTurnInput(
  input: Pick<HarnessPromptInput, "prompt" | "attachments">,
  imageInput: boolean,
) {
  const turnInput: Array<Record<string, unknown>> = [];
  for (const attachment of promptParts(input)) {
    if (typeof attachment === "string") {
      turnInput.push({ type: "text", text: attachment, text_elements: [] });
      continue;
    }
    if (attachment.kind === "image" && imageInput) {
      turnInput.push({ type: "localImage", path: attachment.filePath });
    } else {
      turnInput.push({
        type: "text",
        text: formatAttachmentFallbackNote(attachment),
        text_elements: [],
      });
    }
  }
  if (turnInput.length === 0) {
    turnInput.push({ type: "text", text: "", text_elements: [] });
  }
  return turnInput;
}

export function createDefaultCodexCapabilities(): HarnessCapabilities {
  return harnessCapabilitiesSchema.parse({
    resumeSession: true,
    loadSession: false,
    listSessions: true,
    cancelTurn: true,
    steerTurn: true,
    compactContext: true,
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
  // A writable workspace lets Codex edit files without ever requesting approval.
  if (interactionMode === "plan" || runtimeMode === "approval-required") {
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
    itemType === "contextCompaction" ||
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
      ...(Array.isArray(item.commandActions) && item.commandActions.length > 0
        ? { commandActions: item.commandActions as JsonValue }
        : {}),
    };
    if (
      typeof item.aggregatedOutput === "string" ||
      typeof item.exitCode === "number" ||
      typeof item.durationMs === "number"
    ) {
      rawOutput = {
        ...(typeof item.aggregatedOutput === "string" ? { output: item.aggregatedOutput } : {}),
        ...(typeof item.exitCode === "number" ? { exitCode: item.exitCode } : {}),
        ...(typeof item.durationMs === "number" ? { durationMs: item.durationMs } : {}),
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
    rawInput = {
      server,
      tool,
      ...(item.arguments !== undefined ? { arguments: item.arguments as JsonValue } : {}),
    };
    const errorObj = asRecord(item.error);
    const errorMessage =
      typeof item.error === "string"
        ? item.error
        : typeof errorObj?.message === "string"
          ? errorObj.message
          : undefined;
    if (
      item.result !== undefined ||
      errorMessage !== undefined ||
      typeof item.durationMs === "number"
    ) {
      rawOutput = {
        ...(item.result !== undefined ? { result: item.result as JsonValue } : {}),
        ...(errorMessage !== undefined ? { error: errorMessage } : {}),
        ...(typeof item.durationMs === "number" ? { durationMs: item.durationMs } : {}),
      };
    }
  } else if (itemType === "dynamicToolCall") {
    kind = "mcp";
    const namespace = typeof item.namespace === "string" ? item.namespace : undefined;
    const tool = typeof item.tool === "string" ? item.tool : "tool";
    title = namespace ? `${namespace}/${tool}` : tool;
    rawInput = {
      ...(namespace !== undefined ? { server: namespace } : {}),
      tool,
      ...(item.arguments !== undefined ? { arguments: item.arguments as JsonValue } : {}),
    };
    if (
      item.contentItems !== undefined ||
      typeof item.success === "boolean" ||
      typeof item.durationMs === "number"
    ) {
      rawOutput = {
        ...(item.contentItems !== undefined ? { result: item.contentItems as JsonValue } : {}),
        ...(typeof item.success === "boolean" ? { success: item.success } : {}),
        ...(typeof item.durationMs === "number" ? { durationMs: item.durationMs } : {}),
      };
    }
  } else if (itemType === "webSearch") {
    kind = "search";
    const query = typeof item.query === "string" ? item.query : "";
    title = query.length > 0 ? query : "Web search";
    rawInput = {
      ...(query.length > 0 ? { query } : {}),
      ...(item.action !== undefined ? { action: item.action as JsonValue } : {}),
    };
  } else if (itemType === "imageView") {
    kind = "read";
    const imgPath = typeof item.path === "string" ? item.path : "";
    title = imgPath.length > 0 ? imgPath : "View image";
    if (imgPath.length > 0) {
      rawInput = { path: imgPath };
    }
  } else if (itemType === "collabAgentToolCall") {
    kind = "task";
    const tool = typeof item.tool === "string" ? item.tool : "agent";
    const promptText = typeof item.prompt === "string" ? item.prompt : "";
    title = promptText.length > 0 ? promptText : tool;
    rawInput = {
      tool,
      ...(promptText.length > 0 ? { prompt: promptText } : {}),
      ...(typeof item.model === "string" ? { model: item.model } : {}),
    };
    if (item.agentsStates !== undefined) {
      rawOutput = { agentsStates: item.agentsStates as JsonValue };
    }
  }

  if (item.status === "declined") {
    const existingOutput = asRecord(rawOutput);
    rawOutput = { ...(existingOutput ?? {}), declined: true };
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

function normalizeCodexModel(raw: CodexModel): HarnessModelInfo | null {
  const id = raw.model?.trim() || raw.id?.trim();
  if (!id || raw.hidden) {
    return null;
  }
  const supportedThinkingLevels = (raw.supportedReasoningEfforts ?? [])
    .filter(
      (entry) => typeof entry?.reasoningEffort === "string" && entry.reasoningEffort.length > 0,
    )
    .map((entry) =>
      harnessThinkingOptionSchema.parse({
        value: entry.reasoningEffort,
        label: formatThinkingLevelLabel(entry.reasoningEffort),
        ...(typeof entry.description === "string" && entry.description.length > 0
          ? { description: entry.description }
          : {}),
      }),
    );

  const defaultThinkingLevel =
    typeof raw.defaultReasoningEffort === "string" && raw.defaultReasoningEffort.length > 0
      ? raw.defaultReasoningEffort
      : supportedThinkingLevels[0]?.value;

  return harnessModelInfoSchema.parse({
    id,
    name: raw.displayName?.trim() || id,
    ...(typeof raw.description === "string" && raw.description.length > 0
      ? { description: raw.description }
      : {}),
    isDefault: Boolean(raw.isDefault),
    supportedThinkingLevels,
    ...(defaultThinkingLevel !== undefined ? { defaultThinkingLevel } : {}),
  });
}

function extractCodexVersionFromUserAgent(userAgent: unknown): string | undefined {
  if (typeof userAgent !== "string") {
    return undefined;
  }
  const match = userAgent.match(/\/([0-9]+\.[0-9]+\.[0-9A-Za-z.-]+)/);
  return match?.[1];
}

function formatCodexPlanType(planType: string): string {
  switch (planType.trim().toLowerCase()) {
    case "prolite":
      return "ChatGPT Pro 100";
    case "pro":
      return "ChatGPT Pro";
    case "plus":
      return "ChatGPT Plus";
    case "team":
      return "ChatGPT Team";
    case "enterprise":
      return "ChatGPT Enterprise";
    case "edu":
      return "ChatGPT Edu";
    case "free":
      return "ChatGPT Free";
    default:
      return planType.trim();
  }
}

function parseCodexAccountInfo(
  account: CodexAccountReadResponse["account"],
): HarnessAccountInfo | undefined {
  if (account === undefined || account === null) {
    return undefined;
  }
  const email =
    typeof account.email === "string" && account.email.trim().length > 0
      ? account.email.trim()
      : undefined;
  const authType =
    typeof account.type === "string" && account.type.trim().length > 0
      ? account.type.trim()
      : undefined;
  let plan: string | undefined;
  if (typeof account.planType === "string" && account.planType.trim().length > 0) {
    plan = formatCodexPlanType(account.planType);
  } else if (authType === "apiKey") {
    plan = "API Key";
  }
  if (email === undefined && plan === undefined && authType === undefined) {
    return undefined;
  }
  return {
    ...(email !== undefined ? { email } : {}),
    ...(plan !== undefined ? { plan } : {}),
    ...(authType !== undefined ? { authType } : {}),
  };
}

/**
 * Native Codex HarnessAdapter speaking `codex app-server` JSON-RPC 2.0 over stdio (NDJSON).
 * Supports native mid-turn `turn/steer`, `turn/diff/updated`, `turn/plan/updated`,
 * token/quota telemetry, and `requestApproval` -> Runtime Request suspension.
 */
export class CodexHarnessAdapter implements HarnessAdapter {
  async generateTitle(
    prompt: string,
    model: string | undefined,
    controller: AbortController,
  ): Promise<string> {
    if (this.args.length !== 1 || this.args[0] !== "app-server") return "";
    const env = this.buildSpawnEnv();
    // Keep the configured provider and credentials. Empty MCP tables merge with
    // user settings, so explicitly disable each configured server.
    const isolated = [
      "-c",
      "features.plugins=false",
      "-c",
      "features.apps=false",
      "-c",
      "features.connectors=false",
      "-c",
      "features.hooks=false",
    ];
    const servers: unknown = JSON.parse(
      await runTitleCommand(
        this.command,
        ["mcp", "list", "--json", ...isolated],
        env,
        "",
        controller.signal,
      ),
    );
    if (!Array.isArray(servers)) return "";
    const disabled: string[] = [];
    for (const server of servers) {
      if (typeof server?.name !== "string") return "";
      disabled.push(`${JSON.stringify(server.name)}={enabled=false}`);
    }
    if (disabled.length) isolated.push("-c", `mcp_servers={${disabled.join(",")}}`);
    return runTitleCommand(
      this.command,
      [
        "exec",
        "--ephemeral",
        "--thread-source",
        "thread_title",
        "--skip-git-repo-check",
        ...isolated,
        "--sandbox",
        "read-only",
        "--no-subagents",
        "-c",
        "features.shell_tool=false",
        "-c",
        "features.codex_hooks=false",
        "-c",
        'web_search="disabled"',
        "-c",
        'model_reasoning_effort="low"',
        ...(model ? ["--model", model] : []),
        "-",
      ],
      env,
      prompt,
      controller.signal,
    );
  }

  async readSubscriptionUsage(expected?: HarnessAccountInfo) {
    const client = new AcpJsonRpcClient({
      command: this.command,
      args: this.args,
      cwd: tmpdir(),
      env: this.buildSpawnEnv(),
      requestTimeoutMs: 4000,
    });
    try {
      await client.request("initialize", this.buildInitializePayload());
      client.notify("initialized");
      const { account } = await client.request<CodexAccountReadResponse>("account/read", {});
      if (
        !account ||
        account.type === "apiKey" ||
        (expected?.email && account.email !== expected.email)
      )
        return null;
      type Snapshot = CodexAccountRateLimitsUpdatedNotification["rateLimits"];
      const result = await client.request<{
        rateLimits: Snapshot;
        rateLimitsByLimitId?: Record<string, Snapshot>;
      }>("account/rateLimits/read", {});
      const groups = Object.values(result.rateLimitsByLimitId ?? {});
      return (groups.length ? groups : [result.rateLimits]).flatMap((rl) =>
        quotaWindows("codex", {
          limitId: rl.limitId ?? "codex",
          limitName: rl.limitName ?? undefined,
          primary: normalizeRateLimitWindow(rl.primary),
          secondary: normalizeRateLimitWindow(rl.secondary),
        }),
      );
    } finally {
      await client.close().catch(() => {});
    }
  }
  readonly harnessId: HarnessId;

  private readonly defaultCommand: string;
  private readonly defaultArgs: readonly string[];
  private command: string;
  private args: readonly string[];
  private homeDir?: string;
  private customEnv?: Readonly<Record<string, string>>;
  private readonly getEnv: () => NodeJS.ProcessEnv;
  private readonly clientName: string;
  private readonly clientTitle: string;
  private readonly clientVersion: string;
  private readonly initTimeoutMs: number;
  private readonly promptTimeoutMs: number;

  private readonly fastTiers = new Map<string, string>();
  private readonly processes = new Map<string, ActiveCodexProcess>();

  constructor(options: CodexHarnessAdapterOptions = {}) {
    this.harnessId = options.harnessId ?? "codex";
    this.defaultCommand = options.command ?? DEFAULT_CODEX_COMMAND;
    this.defaultArgs = options.args ?? [...DEFAULT_CODEX_ARGS];
    this.command = this.defaultCommand;
    this.args = [...this.defaultArgs];
    this.getEnv = options.getEnv ?? (() => ({ ...process.env }));
    this.clientName = options.clientName ?? "koto-machine";
    this.clientTitle = options.clientTitle ?? "Koto Machine";
    this.clientVersion = options.clientVersion ?? "0.1.0";
    this.initTimeoutMs = options.initTimeoutMs ?? 30_000;
    this.promptTimeoutMs = options.promptTimeoutMs ?? 0;
  }

  configureRuntime(config: HarnessRuntimeConfigOverride): void {
    this.command = config.cliPath ?? this.defaultCommand;
    if (config.cliArgs !== undefined && config.cliArgs.length > 0) {
      this.args =
        config.cliArgs[0] === "app-server"
          ? [...config.cliArgs]
          : [...this.defaultArgs, ...config.cliArgs];
    } else {
      this.args = [...this.defaultArgs];
    }
    if (config.homeDir !== undefined && config.homeDir.trim().length > 0) {
      this.homeDir = config.homeDir.trim();
    } else {
      delete this.homeDir;
    }
    if (config.env !== undefined && Object.keys(config.env).length > 0) {
      this.customEnv = { ...config.env };
    } else {
      delete this.customEnv;
    }
  }

  private buildSpawnEnv(): NodeJS.ProcessEnv {
    return mergeRuntimeEnv(this.getEnv(), this.customEnv, "CODEX_HOME", this.homeDir);
  }

  getDefaultCapabilities(): HarnessCapabilities {
    return createDefaultCodexCapabilities();
  }

  async probe(options?: HarnessProbeOptions): Promise<HarnessProbeResult> {
    const env = this.buildSpawnEnv();
    const timeoutMs = options?.timeoutMs ?? Math.min(this.initTimeoutMs, 12_000);
    const capabilities = this.getDefaultCapabilities();

    const resolvedCliPath = resolveExecutablePath(this.command, env);
    if (resolvedCliPath === undefined) {
      return {
        status: "not_installed",
        statusMessage: `Executable "${this.command}" was not found in PATH`,
        installHint: "npm install -g @openai/codex",
        models: [],
        capabilities,
      };
    }

    let tempClient: AcpJsonRpcClient | null = null;
    let version: string | undefined;
    let detectedHomeDir: string | undefined;
    let account: HarnessAccountInfo | undefined;

    try {
      tempClient = new AcpJsonRpcClient({
        command: this.command,
        args: this.args,
        cwd: options?.cwd ?? tmpdir(),
        env,
        requestTimeoutMs: timeoutMs,
      });

      const initRes = await tempClient.request<CodexInitializeResponse>(
        "initialize",
        this.buildInitializePayload(),
        timeoutMs,
      );
      version = extractCodexVersionFromUserAgent(initRes?.userAgent);
      if (typeof initRes?.codexHome === "string" && initRes.codexHome.trim().length > 0) {
        detectedHomeDir = initRes.codexHome.trim();
      }
      tempClient.notify("initialized");

      // Best-effort account readiness check
      try {
        const accountRes = await tempClient.request<CodexAccountReadResponse>(
          "account/read",
          {},
          Math.min(timeoutMs, 5_000),
        );
        if (accountRes?.requiresOpenaiAuth === true && accountRes.account === null) {
          return {
            status: "not_authenticated",
            statusMessage: "Codex CLI is not logged in. Run `codex login` to authenticate.",
            installHint: "codex login",
            resolvedCliPath,
            ...(version !== undefined ? { version } : {}),
            ...(detectedHomeDir !== undefined ? { detectedHomeDir } : {}),
            models: [],
            capabilities,
          };
        }
        account = parseCodexAccountInfo(accountRes?.account);
      } catch (accountErr) {
        const msg = accountErr instanceof Error ? accountErr.message : String(accountErr);
        if (isAuthErrorMessage(msg)) {
          return {
            status: "not_authenticated",
            statusMessage: msg,
            installHint: "codex login",
            resolvedCliPath,
            ...(version !== undefined ? { version } : {}),
            ...(detectedHomeDir !== undefined ? { detectedHomeDir } : {}),
            models: [],
            capabilities,
          };
        }
        // Ignore method-not-found for older/minimal servers and proceed to model/list
      }

      const models: HarnessModelInfo[] = [];
      let windows: ReturnType<typeof codexWindowCatalog> | undefined;
      let cursor: string | null = null;
      for (let page = 0; page < 5; page += 1) {
        const listRes: CodexModelListResponse = await tempClient.request<CodexModelListResponse>(
          "model/list",
          {
            includeHidden: false,
            ...(cursor !== null ? { cursor } : {}),
          },
          timeoutMs,
        );
        windows ??= codexWindowCatalog(
          detectedHomeDir ?? env.CODEX_HOME ?? join(homedir(), ".codex"),
        );
        for (const rawModel of listRes?.data ?? []) {
          const normalized = normalizeCodexModel(rawModel);
          if (normalized !== null) {
            const tier =
              rawModel.serviceTiers?.find(({ id }) => id === "priority" || id === "fast")?.id ??
              rawModel.additionalSpeedTiers?.find((id) => id === "fast");
            if (tier) this.fastTiers.set(normalized.id, tier);
            else this.fastTiers.delete(normalized.id);
            const options = windows.get(normalized.id);
            if (options) normalized.contextWindows = options;
            models.push(tier ? { ...normalized, supportsFastMode: true } : normalized);
          }
        }
        if (typeof listRes?.nextCursor === "string" && listRes.nextCursor.length > 0) {
          cursor = listRes.nextCursor;
        } else {
          break;
        }
      }

      const defaultEntry = models.find((m) => m.isDefault) ?? models[0];
      return {
        status: "ready",
        resolvedCliPath,
        ...(version !== undefined ? { version } : {}),
        ...(account !== undefined ? { account } : {}),
        ...(detectedHomeDir !== undefined ? { detectedHomeDir } : {}),
        models,
        ...(defaultEntry !== undefined ? { detectedDefaultModel: defaultEntry.id } : {}),
        ...(defaultEntry?.defaultThinkingLevel !== undefined
          ? { detectedDefaultThinkingLevel: defaultEntry.defaultThinkingLevel }
          : {}),
        capabilities,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (isAuthErrorMessage(message)) {
        return {
          status: "not_authenticated",
          statusMessage: message,
          installHint: "codex login",
          resolvedCliPath,
          ...(version !== undefined ? { version } : {}),
          ...(detectedHomeDir !== undefined ? { detectedHomeDir } : {}),
          models: [],
          capabilities,
        };
      }
      return {
        status: "error",
        statusMessage: message,
        resolvedCliPath,
        ...(version !== undefined ? { version } : {}),
        ...(detectedHomeDir !== undefined ? { detectedHomeDir } : {}),
        models: [],
        capabilities,
      };
    } finally {
      if (tempClient !== null) {
        await tempClient.close().catch(() => {});
      }
    }
  }

  isSessionLoaded(sessionId: string): boolean {
    return this.processes.get(sessionId)?.client.isAlive() ?? false;
  }

  async listSkills(
    cwd: string,
    options?: { readonly timeoutMs?: number },
  ): Promise<readonly Record<string, unknown>[]> {
    const timeoutMs = options?.timeoutMs ?? 8_000;
    const extractSkillsFromResponse = (raw: unknown): Record<string, unknown>[] => {
      const rec = asRecord(raw);
      if (rec === null) {
        return [];
      }
      const results: Record<string, unknown>[] = [];
      if (Array.isArray(rec.data)) {
        for (const item of rec.data) {
          const entry = asRecord(item);
          if (entry === null) {
            continue;
          }
          if (Array.isArray(entry.skills)) {
            for (const skill of entry.skills) {
              const skillRec = asRecord(skill);
              if (skillRec !== null) {
                results.push(skillRec);
              }
            }
          } else if (typeof entry.name === "string") {
            results.push(entry);
          }
        }
      } else if (Array.isArray(rec.skills)) {
        for (const skill of rec.skills) {
          const skillRec = asRecord(skill);
          if (skillRec !== null) {
            results.push(skillRec);
          }
        }
      }
      return results;
    };

    // Reuse an already-running codex app-server process if one is alive for this cwd (or any alive process).
    for (const proc of this.processes.values()) {
      if (proc.client.isAlive() && proc.cwd === cwd) {
        const res = await proc.client.request<unknown>(
          "skills/list",
          { cwds: [cwd], forceReload: true },
          timeoutMs,
        );
        return extractSkillsFromResponse(res);
      }
    }

    const env = this.buildSpawnEnv();
    const resolvedCliPath = resolveExecutablePath(this.command, env);
    if (resolvedCliPath === undefined) {
      return [];
    }

    let tempClient: AcpJsonRpcClient | null = null;
    try {
      tempClient = new AcpJsonRpcClient({
        command: this.command,
        args: this.args,
        cwd,
        env,
        requestTimeoutMs: timeoutMs,
      });
      await tempClient.request<CodexInitializeResponse>(
        "initialize",
        this.buildInitializePayload(),
        timeoutMs,
      );
      tempClient.notify("initialized");
      const res = await tempClient.request<unknown>(
        "skills/list",
        { cwds: [cwd], forceReload: true },
        timeoutMs,
      );
      return extractSkillsFromResponse(res);
    } finally {
      if (tempClient !== null) {
        await tempClient.close().catch(() => {});
      }
    }
  }

  needsWindowReload(sessionId: string, window: string) {
    const proc = this.processes.get(sessionId);
    return !!proc && (proc.contextWindow ?? "default") !== window;
  }

  private async availableServer(proc: ActiveCodexProcess, input: HarnessCreateSessionInput) {
    if (!input.kotoMcp) return;
    // The dotted override merges with user configuration. Avoid mixing a
    // personal service's existing fields with our session credential.
    const settings = await proc.client
      .request<{ config?: { mcp_servers?: Record<string, unknown> } }>(
        "config/read",
        { cwd: input.cwd, includeLayers: false },
        1000,
      )
      .catch(() => undefined);
    if (!settings?.config || settings.config.mcp_servers?.koto) return;
    return input.kotoMcp;
  }

  async forkSession(input: HarnessCreateSessionInput, sourceId: string) {
    return this.startThread(input, sourceId);
  }
  async createSession(input: HarnessCreateSessionInput): Promise<HarnessSessionHandle> {
    return this.startThread(input);
  }
  private startThread(input: HarnessCreateSessionInput, sourceId?: string) {
    return this.openSession(input, async (proc) => {
      proc.contextWindow = input.contextWindow ?? "default";
      const policy = deriveCodexPolicy(input.runtimeMode, input.interactionMode, input.cwd);
      const response = await registerSession(
        proc,
        await this.availableServer(proc, input),
        (server) =>
          proc.client.request<CodexThreadStartResponse>(
            sourceId ? "thread/fork" : "thread/start",
            {
              ...(sourceId ? { threadId: sourceId } : {}),
              cwd: input.cwd,
              approvalPolicy: policy.approvalPolicy,
              sandbox: policy.sandboxMode,
              ...(server || proc.contextWindow !== "default"
                ? {
                    config: {
                      ...windowConfig(input.contextWindow),
                      ...(server ? { "mcp_servers.koto": stdio(server) } : {}),
                    },
                  }
                : {}),
              ...(input.model !== undefined ? { model: input.model } : {}),
            },
            this.initTimeoutMs,
          ),
      );

      const threadId = response?.thread?.id;
      if (typeof threadId !== "string" || threadId.length === 0) {
        throw new Error("Codex thread/start response did not include a valid thread.id");
      }
      const effectiveModel = input.model ?? response.model;
      if (effectiveModel !== undefined && effectiveModel.length > 0) {
        proc.model = effectiveModel;
      }
      if (input.thinkingLevel !== undefined && input.thinkingLevel.length > 0) {
        proc.thinkingLevel = input.thinkingLevel;
      }
      return threadId;
    });
  }

  async resumeSession(input: HarnessResumeSessionInput): Promise<HarnessSessionHandle> {
    return this.openSession(input, async (proc) => {
      proc.contextWindow = input.contextWindow ?? "default";
      const policy = deriveCodexPolicy(input.runtimeMode, input.interactionMode, input.cwd);
      const response = await registerSession(
        proc,
        await this.availableServer(proc, input),
        (server) =>
          proc.client.request<CodexThreadResumeResponse>(
            "thread/resume",
            {
              threadId: input.harnessSessionId,
              cwd: input.cwd,
              approvalPolicy: policy.approvalPolicy,
              sandbox: policy.sandboxMode,
              ...(server || proc.contextWindow !== "default"
                ? {
                    config: {
                      ...windowConfig(input.contextWindow),
                      ...(server ? { "mcp_servers.koto": stdio(server) } : {}),
                    },
                  }
                : {}),
              ...(input.model !== undefined ? { model: input.model } : {}),
            },
            this.initTimeoutMs,
          ),
      );
      const returnedThreadId = response?.thread?.id;
      if (
        returnedThreadId !== undefined &&
        (typeof returnedThreadId !== "string" || returnedThreadId !== input.harnessSessionId)
      ) {
        throw new HarnessUnresumableContextError(
          this.harnessId,
          input.harnessSessionId,
          `Codex thread/resume returned unexpected thread "${String(returnedThreadId)}" instead of "${input.harnessSessionId}"`,
        );
      }
      const threadId = returnedThreadId ?? input.harnessSessionId;
      if (typeof threadId !== "string" || threadId.length === 0) {
        throw new HarnessUnresumableContextError(
          this.harnessId,
          input.harnessSessionId,
          "Codex thread/resume response did not include a valid thread.id",
        );
      }
      const effectiveModel = input.model ?? response.model;
      if (effectiveModel !== undefined && effectiveModel.length > 0) {
        proc.model = effectiveModel;
      }
      if (input.thinkingLevel !== undefined && input.thinkingLevel.length > 0) {
        proc.thinkingLevel = input.thinkingLevel;
      }
      return threadId;
    });
  }

  async updateSessionConfig(
    input: HarnessUpdateSessionConfigInput,
  ): Promise<HarnessSessionModelConfigState> {
    const proc = this.processes.get(input.sessionId);
    if (proc === undefined || !proc.client.isAlive()) {
      throw new Error(`Codex app-server process for session "${input.sessionId}" is not loaded`);
    }
    if (input.model !== undefined && input.model.length > 0) {
      proc.model = input.model;
    }
    if (input.thinkingLevel === null) {
      delete proc.thinkingLevel;
    } else if (input.thinkingLevel !== undefined && input.thinkingLevel.length > 0) {
      proc.thinkingLevel = input.thinkingLevel;
    }
    return {
      ...(proc.model !== undefined ? { model: proc.model } : {}),
      ...(proc.thinkingLevel !== undefined ? { thinkingLevel: proc.thinkingLevel } : {}),
    };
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
          env: this.buildSpawnEnv(),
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

  compactContext(input: HarnessCompactInput, callbacks: HarnessPromptCallbacks) {
    return this.runTurn(input, callbacks);
  }

  prompt(input: HarnessPromptInput, callbacks: HarnessPromptCallbacks) {
    return this.runTurn(input, callbacks);
  }

  private async runTurn(
    input: HarnessPromptInput | HarnessCompactInput,
    callbacks: HarnessPromptCallbacks,
  ): Promise<HarnessPromptResult> {
    const proc = this.processes.get(input.sessionId);
    if (proc === undefined || !proc.client.isAlive()) {
      throw new Error(`Codex app-server process for session "${input.sessionId}" is not loaded`);
    }

    proc.runtimeMode = input.runtimeMode;
    proc.interactionMode = input.interactionMode;
    const timeline = summarizeQueries(callbacks, proc.kotoMcp ? "koto" : undefined);
    proc.activeCallbacks = timeline;
    proc.childSink = timeline.onChildEvent;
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
      if (!("prompt" in input)) {
        // The acknowledgement carries no turn ID. turn/started binds the subsequent native turn.
        pendingTurn.manualCompaction = true;
        const startTimeout = setTimeout(() => {
          if (!pendingTurn.settled && pendingTurn.turnId === null) {
            pendingTurn.settled = true;
            pendingTurn.reject(new Error("智能体未开始压缩上下文，请稍后重试"));
          }
        }, this.initTimeoutMs);
        startTimeout.unref();
        void turnStartPromise.then(() => clearTimeout(startTimeout));
        const [, turn] = await Promise.all([
          proc.client.request(
            "thread/compact/start",
            { threadId: input.harnessSessionId },
            this.initTimeoutMs,
          ),
          turnFinishedPromise,
        ]);
        if (turn.status === "failed") throw new Error("上下文压缩失败，请稍后重试");
        if (turn.status === "interrupted") return { stopReason: "cancelled" };
        delete proc.sentContext;
        return { stopReason: "end_turn" };
      }
      pendingTurn.generation = GenerationSampler.forStream(callbacks.onTelemetryUpdate);
      const policy = deriveCodexPolicy(input.runtimeMode, input.interactionMode, proc.cwd);
      const turnInput = codexTurnInput(input, proc.capabilities.imageInput);
      if (input.model !== undefined && input.model.length > 0) {
        proc.model = input.model;
      }
      if (input.thinkingLevel !== undefined && input.thinkingLevel.length > 0) {
        proc.thinkingLevel = input.thinkingLevel;
      }
      const context = withTools(input.runtimeContext, proc.kotoMcp);
      proc.sentContext ??= {};
      const parts =
        context && (proc.supportsAdditionalContext || canAttachRuntime(input.prompt))
          ? prepareRuntimeParts(proc.sentContext, context)
          : [];
      // Codex replaces the entire map when provided.
      const additionalContext =
        context && parts.length && proc.supportsAdditionalContext
          ? {
              ...(context.projectInstructions === undefined
                ? {}
                : {
                    "koto.project": {
                      kind: "application",
                      value: projectInstructionBlock(context.projectInstructions),
                    },
                  }),
              "koto.host": { kind: "application", value: context.stable },
              "koto.session": { kind: "application", value: context.dynamic },
            }
          : undefined;
      if (context && additionalContext)
        reportRuntimeContext("codex.additionalContext", [context.stable, context.dynamic]);
      const start = (native: boolean) =>
        proc.client.request<CodexTurnStartResponse>(
          "turn/start",
          {
            threadId: input.harnessSessionId,
            input: turnInput,
            ...(native ? { additionalContext } : {}),
            cwd: proc.cwd,
            approvalPolicy: policy.approvalPolicy,
            sandboxPolicy: policy.sandboxPolicy,
            ...(proc.model !== undefined ? { model: proc.model } : {}),
            serviceTier: input.fastMode
              ? (this.fastTiers.get(proc.model ?? "") ?? "priority")
              : null,
            ...(proc.thinkingLevel !== undefined ? { effort: proc.thinkingLevel } : {}),
          },
          this.initTimeoutMs,
        );

      const startWithText = () => {
        if (parts.length && canAttachRuntime(input.prompt)) {
          for (const text of parts) turnInput.push({ type: "text", text, text_elements: [] });
          reportRuntimeContext("codex.text", parts, "unsupported");
          attached = true;
        }
        return start(false);
      };
      let attached = !!additionalContext;
      let startResponse: CodexTurnStartResponse;
      try {
        startResponse = await (additionalContext ? start(true) : startWithText());
      } catch (error) {
        // Invalid params rejects the request before dispatch. Never retry a timeout or started turn.
        if (
          !additionalContext ||
          !(error instanceof AcpJsonRpcError) ||
          error.code !== -32602 ||
          !error.message.includes("additionalContext") ||
          pendingTurn.settled ||
          pendingTurn.turnId
        )
          throw error;
        proc.supportsAdditionalContext = false;
        attached = false;
        startResponse = await startWithText();
      }

      const startedTurnId = startResponse?.turn?.id ?? null;
      if (startedTurnId !== null) {
        proc.activeTurnId = startedTurnId;
        pendingTurn.turnId = startedTurnId;
        this.flushEarlyPlans(proc, pendingTurn);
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

      if (context && attached && !pendingTurn.compacted && completedTurn.status === "completed")
        proc.sentContext = { ...context };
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
      pendingTurn.generation?.finish();
      settlePendingTurnStart(pendingTurnStart, null);
      if (proc.pendingTurnStart === pendingTurnStart) {
        proc.pendingTurnStart = null;
      }
      if (proc.pendingTurn === pendingTurn) {
        proc.pendingTurn = null;
      }
      proc.activeTurnId = null;
      proc.earlyCompletedTurn = null;
      this.clearActiveToolItems(proc);
      if (proc.activeCallbacks === timeline) {
        proc.activeCallbacks = null;
      }
    }
  }

  async steerTurn(
    sessionId: string,
    harnessSessionId: string,
    prompt: string,
    attachments?: HarnessPromptInput["attachments"],
  ): Promise<void> {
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
        input: codexTurnInput(
          { prompt, ...(attachments ? { attachments } : {}) },
          proc.capabilities.imageInput,
        ),
      },
      this.initTimeoutMs,
    );
  }

  async cancel(sessionId: string, harnessSessionId: string): Promise<void> {
    const proc = this.processes.get(sessionId);
    if (proc === undefined || !proc.client.isAlive()) {
      return;
    }
    const turnId =
      proc.activeTurnId ??
      (proc.pendingTurn?.manualCompaction ? await proc.pendingTurnStart?.promise : null);
    if (!turnId || proc.activeTurnId !== turnId) {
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
    this.clearActiveToolItems(proc);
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
        ...(proc.model !== undefined ? { model: proc.model } : {}),
        ...(proc.thinkingLevel !== undefined ? { thinkingLevel: proc.thinkingLevel } : {}),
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
      env: this.buildSpawnEnv(),
      requestTimeoutMs: this.initTimeoutMs,
      onNotification: (method, params) => {
        if (procRef !== null) {
          this.handleNotification(procRef, method, params);
        }
      },
      onRequest: (method, params, signal) => {
        if (procRef === null) {
          return Promise.reject(new Error("Codex process not initialized"));
        }
        return this.handleServerRequest(procRef, method, params, signal);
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
          this.clearActiveToolItems(current);
          if (current.pendingTurn !== null && !current.pendingTurn.settled) {
            current.pendingTurn.settled = true;
            current.pendingTurn.reject(crashErr);
          }
          current.onProcessExit?.(crashErr);
        }
      },
    });

    try {
      const init = await client.request<CodexInitializeResponse>(
        "initialize",
        this.buildInitializePayload(),
        this.initTimeoutMs,
      );
      // Experimental turn/start field verified against codex-cli 0.179.0.
      // Earlier servers may silently ignore unknown parameters.
      const version = extractCodexVersionFromUserAgent(init?.userAgent);
      const minor = version?.match(/^0\.(\d+)\.\d+$/)?.[1];
      client.notify("initialized");
      const capabilities = createDefaultCodexCapabilities();
      const proc: ActiveCodexProcess = {
        supportsAdditionalContext: Number(minor) >= 179,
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
        threadParents: new Map(),
        activeToolItems: new Map(),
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

  private trackActiveToolItem(proc: ActiveCodexProcess, summary: ToolCallSummary): void {
    const existing = proc.activeToolItems.get(summary.toolCallId);
    if (existing !== undefined) {
      existing.title = summary.title;
      if (summary.kind !== undefined) existing.kind = summary.kind;
      if (summary.rawInput !== undefined) existing.rawInput = summary.rawInput;
      return;
    }
    proc.activeToolItems.set(summary.toolCallId, {
      title: summary.title,
      ...(summary.kind !== undefined ? { kind: summary.kind } : {}),
      ...(summary.rawInput !== undefined ? { rawInput: summary.rawInput } : {}),
      output: "",
      flushTimer: null,
    });
  }

  private appendActiveToolOutput(proc: ActiveCodexProcess, itemId: string, delta: string): void {
    let tracked = proc.activeToolItems.get(itemId);
    if (tracked === undefined) {
      tracked = {
        title: "Run command",
        kind: "execute",
        output: "",
        flushTimer: null,
      };
      proc.activeToolItems.set(itemId, tracked);
    }
    const combined = tracked.output + delta;
    tracked.output =
      combined.length > MAX_STREAMED_TOOL_OUTPUT_CHARS
        ? combined.slice(combined.length - MAX_STREAMED_TOOL_OUTPUT_CHARS)
        : combined;
    this.scheduleActiveToolFlush(proc, itemId, tracked);
  }

  private scheduleActiveToolFlush(
    proc: ActiveCodexProcess,
    itemId: string,
    tracked: ActiveToolItemState,
  ): void {
    if (tracked.flushTimer !== null) return;
    tracked.flushTimer = setTimeout(() => {
      tracked.flushTimer = null;
      if (proc.activeToolItems.get(itemId) !== tracked) return;
      const rawOutput: Record<string, JsonValue> = {};
      if (tracked.output.length > 0) rawOutput.output = tracked.output;
      if (tracked.progress !== undefined) rawOutput.progress = tracked.progress;
      proc.activeCallbacks?.onToolCallUpdate({
        toolCallId: itemId,
        title: tracked.title,
        ...(tracked.kind !== undefined ? { kind: tracked.kind } : {}),
        status: "in_progress",
        ...(tracked.rawInput !== undefined ? { rawInput: tracked.rawInput } : {}),
        ...(Object.keys(rawOutput).length > 0 ? { rawOutput } : {}),
      });
    }, TOOL_OUTPUT_FLUSH_INTERVAL_MS);
    tracked.flushTimer.unref();
  }

  private clearActiveToolItems(proc: ActiveCodexProcess): void {
    for (const tracked of proc.activeToolItems.values()) {
      if (tracked.flushTimer !== null) {
        clearTimeout(tracked.flushTimer);
        tracked.flushTimer = null;
      }
    }
    proc.activeToolItems.clear();
  }

  private flushEarlyPlans(proc: ActiveCodexProcess, pending: PendingTurnCompletion) {
    const plans = pending.earlyPlans;
    delete pending.earlyPlans;
    for (const plan of plans ?? []) {
      if (plan.turnId === pending.turnId) this.handleNotification(proc, "turn/plan/updated", plan);
    }
  }

  private handleNotification(proc: ActiveCodexProcess, method: string, params: unknown): void {
    const rec = asRecord(params);
    if (rec === null) {
      return;
    }

    const nativeItem = asRecord(rec.item);
    const thread = typeof rec.threadId === "string" ? rec.threadId : proc.harnessSessionId;
    if (nativeItem?.type === "subAgentActivity") {
      const agentThreadId =
        typeof nativeItem.agentThreadId === "string" && nativeItem.agentThreadId.length > 0
          ? nativeItem.agentThreadId
          : undefined;
      if (agentThreadId && agentThreadId !== thread && agentThreadId !== proc.harnessSessionId) {
        if (!proc.threadParents.has(agentThreadId)) {
          proc.threadParents.set(agentThreadId, thread);
        }
        const activityKind = typeof nativeItem.kind === "string" ? nativeItem.kind : undefined;
        const status =
          activityKind === "completed" || activityKind === "interrupted" ? activityKind : "running";
        const agentPath =
          typeof nativeItem.agentPath === "string" ? nativeItem.agentPath : undefined;
        proc.childSink?.(agentThreadId, proc.threadParents.get(agentThreadId) ?? thread, {
          type: "delegate",
          status,
          ...(agentPath ? { agentPath } : {}),
        });
      }
      return;
    }
    if (nativeItem?.type === "collabAgentToolCall" && Array.isArray(nativeItem.receiverThreadIds)) {
      for (const receiver of nativeItem.receiverThreadIds) {
        if (
          typeof receiver === "string" &&
          receiver !== thread &&
          !proc.threadParents.has(receiver)
        )
          proc.threadParents.set(receiver, thread);
      }
    }
    if (
      thread === proc.harnessSessionId &&
      (!rec.turnId || rec.turnId === proc.pendingTurn?.turnId) &&
      (method === "thread/tokenUsage/updated" ||
        method === "thread/compacted" ||
        (method === "item/started" &&
          !["agentMessage", "reasoning", "plan"].includes(String(nativeItem?.type))))
    )
      proc.pendingTurn?.generation?.endRequest();
    if (thread !== proc.harnessSessionId || nativeItem?.type === "collabAgentToolCall") {
      proc.childSink?.(
        thread !== proc.harnessSessionId ? thread : String(nativeItem?.id),
        typeof rec.parentThreadId === "string"
          ? rec.parentThreadId
          : (proc.threadParents.get(thread) ?? proc.harnessSessionId),
        { method, params: rec },
      );
      return;
    }
    if (typeof rec.turnId === "string" && proc.activeTurnId && rec.turnId !== proc.activeTurnId)
      return;
    if (
      nativeItem?.type === "agentMessage" &&
      typeof nativeItem.id === "string" &&
      (method === "item/started" || method === "item/completed")
    ) {
      const questions =
        nativeItem.delivery === "async" && Array.isArray(nativeItem.questions)
          ? questionsFrom(
              nativeItem.questions.map((raw, i) => {
                const q = asRecord(raw);
                return { ...q, id: q?.id ?? String(i), question: q?.question ?? q?.title };
              }),
            )
          : [];
      const first = questions[0];
      if (first && method === "item/completed" && nativeItem.id) {
        const body = typeof nativeItem.text === "string" ? nativeItem.text : "";
        const independent = questions.some((q) => q.question === body.trim()) ? "" : body;
        proc.activeCallbacks?.onTextDelta(independent, { itemId: nativeItem.id, replace: true });
        void proc.activeCallbacks?.onPermissionRequest?.({
          harnessSessionId: proc.harnessSessionId,
          kind: "elicitation",
          asyncSourceId: nativeItem.id,
          title: first.header || "补充提问",
          options: [],
          requestedSchema: {
            type: "object",
            questions,
            async: true,
            dismissible: nativeItem.dismissible === true,
          },
        });
        return;
      }
      if (typeof nativeItem.text === "string" || method === "item/started")
        proc.activeCallbacks?.onTextDelta(
          typeof nativeItem.text === "string" ? nativeItem.text : "",
          { itemId: nativeItem.id, replace: true },
        );
      return;
    }
    const target = typeof rec.itemId === "string" ? { itemId: rec.itemId } : undefined;
    const rawItem = asRecord(rec.item);
    if (
      (method === "item/started" || method === "item/completed") &&
      rawItem?.type === "contextCompaction"
    ) {
      const itemId =
        typeof rawItem.id === "string" && rawItem.id.length > 0 ? rawItem.id : undefined;
      if (method === "item/started") {
        proc.activeCallbacks?.onContextCompaction?.({
          ...(itemId !== undefined ? { itemId } : {}),
          status: "running",
        });
      } else {
        delete proc.sentContext;
        if (proc.pendingTurn) proc.pendingTurn.compacted = true;
        proc.activeCallbacks?.onContextCompaction?.({
          ...(itemId !== undefined ? { itemId } : {}),
          status: "completed",
        });
      }
      return;
    }
    if (method === "thread/compacted") {
      delete proc.sentContext;
      if (proc.pendingTurn) proc.pendingTurn.compacted = true;
      proc.activeCallbacks?.onContextCompaction?.({ status: "completed" });
      return;
    }
    switch (method) {
      case "turn/started": {
        const started = rec as unknown as CodexTurnStartedNotification;
        if (typeof started.turn?.id === "string" && started.turn.id.length > 0) {
          proc.activeTurnId = started.turn.id;
          if (proc.pendingTurn !== null && proc.pendingTurn.turnId === null) {
            proc.pendingTurn.turnId = started.turn.id;
            this.flushEarlyPlans(proc, proc.pendingTurn);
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
          if (proc.pendingTurn.manualCompaction && proc.pendingTurn.turnId === null) return;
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
          proc.pendingTurn?.generation?.output(delta);
          proc.activeCallbacks?.onTextDelta(delta, target);
        }
        return;
      }

      case "item/reasoning/summaryTextDelta":
      case "item/reasoning/textDelta": {
        const delta = typeof rec.delta === "string" ? rec.delta : "";
        if (delta.length > 0) {
          proc.pendingTurn?.generation?.output(delta);
          proc.activeCallbacks?.onThinkingDelta(delta, target);
        }
        return;
      }

      case "item/started": {
        const item = asRecord(rec.item);
        if (item !== null) {
          const summary = normalizeThreadItemToToolCall(item, "in_progress");
          if (summary !== null) {
            this.trackActiveToolItem(proc, summary);
            proc.activeCallbacks?.onToolCall(summary);
          }
        }
        return;
      }

      case "item/commandExecution/outputDelta":
      case "item/fileChange/outputDelta": {
        const itemId = typeof rec.itemId === "string" ? rec.itemId : "";
        const delta = typeof rec.delta === "string" ? rec.delta : "";
        if (itemId.length > 0 && delta.length > 0) {
          this.appendActiveToolOutput(proc, itemId, delta);
        }
        return;
      }

      case "item/fileChange/patchUpdated": {
        const itemId = typeof rec.itemId === "string" ? rec.itemId : "";
        if (itemId.length > 0 && Array.isArray(rec.changes)) {
          const tracked = proc.activeToolItems.get(itemId);
          const rawInput: JsonValue = { changes: rec.changes as JsonValue };
          if (tracked !== undefined) {
            tracked.rawInput = rawInput;
          } else {
            proc.activeToolItems.set(itemId, {
              title: "Apply file changes",
              kind: "edit",
              rawInput,
              output: "",
              flushTimer: null,
            });
          }
          proc.activeCallbacks?.onToolCallUpdate({
            toolCallId: itemId,
            title: tracked?.title ?? "Apply file changes",
            kind: tracked?.kind ?? "edit",
            status: "in_progress",
            rawInput,
          });
        }
        return;
      }

      case "item/mcpToolCall/progress": {
        const itemId = typeof rec.itemId === "string" ? rec.itemId : "";
        const message = typeof rec.message === "string" ? rec.message : "";
        if (itemId.length > 0 && message.length > 0) {
          const tracked = proc.activeToolItems.get(itemId);
          if (tracked !== undefined) {
            tracked.progress = message;
            this.scheduleActiveToolFlush(proc, itemId, tracked);
          } else {
            proc.activeCallbacks?.onToolCallUpdate({
              toolCallId: itemId,
              title: "MCP tool",
              kind: "mcp",
              status: "in_progress",
              rawOutput: { progress: message },
            });
          }
        }
        return;
      }

      case "item/completed": {
        const item = asRecord(rec.item);
        if (item !== null) {
          const summary = normalizeThreadItemToToolCall(item, "completed");
          if (summary !== null) {
            const tracked = proc.activeToolItems.get(summary.toolCallId);
            if (tracked !== undefined) {
              if (tracked.flushTimer !== null) {
                clearTimeout(tracked.flushTimer);
                tracked.flushTimer = null;
              }
              proc.activeToolItems.delete(summary.toolCallId);
            }
            let mergedRawOutput = summary.rawOutput;
            if (tracked && tracked.output.length > 0) {
              const outRec = asRecord(mergedRawOutput);
              if (outRec !== null) {
                if (typeof outRec.output !== "string" || outRec.output.length === 0) {
                  mergedRawOutput = { ...outRec, output: tracked.output };
                }
              } else if (mergedRawOutput === undefined) {
                mergedRawOutput = { output: tracked.output };
              }
            }
            const mergedRawInput = summary.rawInput ?? tracked?.rawInput;
            proc.activeCallbacks?.onToolCallUpdate({
              toolCallId: summary.toolCallId,
              title: summary.title,
              ...(summary.kind !== undefined ? { kind: summary.kind } : {}),
              status: summary.status,
              ...(mergedRawInput !== undefined ? { rawInput: mergedRawInput } : {}),
              ...(mergedRawOutput !== undefined ? { rawOutput: mergedRawOutput } : {}),
            });
          }
        }
        return;
      }

      case "turn/plan/updated": {
        if (!proc.activeTurnId) {
          if (proc.pendingTurn && typeof rec.turnId === "string") {
            proc.pendingTurn.earlyPlans ??= [];
            proc.pendingTurn.earlyPlans.push(rec);
          }
          return;
        }
        const planNotif = rec as unknown as CodexTurnPlanUpdatedNotification;
        const rawSteps = planNotif.plan;
        if (!Array.isArray(rawSteps)) return;
        const steps: SessionPlanStep[] = rawSteps
          .filter((s) => typeof s?.step === "string" && s.step.trim().length > 0)
          .map((s) => ({
            step: s.step,
            status: normalizePlanStepStatus(s.status),
          }));
        if (steps.length !== rawSteps.length) return;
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
          const contextTokens = usageNotif.tokenUsage.last?.totalTokens;
          const tokenUsage: SessionTokenUsage = {
            scope: "session",
            ...(typeof contextTokens === "number"
              ? { contextTokens: Math.max(0, Math.round(contextTokens)) }
              : {}),
            totalTokens: Math.max(0, Math.round(total.totalTokens)),
            inputTokens: Math.max(0, Math.round(total.inputTokens ?? 0)),
            ...(typeof total.cacheWriteInputTokens === "number" && total.cacheWriteInputTokens > 0
              ? { cacheWriteTokens: Math.round(total.cacheWriteInputTokens) }
              : {}),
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
    signal: AbortSignal,
  ): Promise<unknown> {
    const rec = asRecord(params) ?? {};
    const target = proc.activeCallbacks?.onPermissionRequest ?? proc.sessionPermissionHandler;
    const childThreadId =
      typeof rec.threadId === "string" && rec.threadId !== proc.harnessSessionId
        ? rec.threadId
        : undefined;
    if (!childThreadId) proc.pendingTurn?.generation?.endRequest();
    const handler: HarnessPermissionHandler | undefined =
      target && childThreadId ? (request) => target({ ...request, childThreadId }) : target;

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
          ...(Array.isArray(req.commandActions) && req.commandActions.length > 0
            ? { commandActions: req.commandActions as JsonValue }
            : {}),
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

      const itemId =
        typeof req.itemId === "string" && req.itemId.length > 0 ? req.itemId : "file-approval";
      const tracked = childThreadId ? undefined : proc.activeToolItems.get(itemId);
      const trackedChanges = asRecord(tracked?.rawInput)?.changes;
      const rawInputObj: Record<string, JsonValue> = {
        ...(typeof req.grantRoot === "string" ? { grantRoot: req.grantRoot } : {}),
        ...(Array.isArray(trackedChanges) ? { changes: trackedChanges as JsonValue } : {}),
      };
      const toolCall = toolCallSummarySchema.parse({
        toolCallId: itemId,
        title: req.grantRoot ? `Modify files in ${req.grantRoot}` : "Apply file changes",
        kind: "edit",
        status: "pending",
        ...(Object.keys(rawInputObj).length > 0 ? { rawInput: rawInputObj } : {}),
      });

      return this.requestCodexApproval(proc, handler, {
        title: toolCall.title,
        reason: req.reason,
        toolCall,
      });
    }

    if (method === "item/tool/requestUserInput") {
      const req = rec as unknown as CodexToolRequestUserInputParams;
      const questions = questionsFrom(req.questions);
      const firstQuestion = questions[0];
      const options: HarnessPermissionOption[] = (firstQuestion?.options ?? []).map((opt) => ({
        optionId: opt.value,
        name: opt.label,
        kind: "choice",
      }));

      const permissionRequest: HarnessPermissionRequest = {
        harnessSessionId: proc.harnessSessionId,
        kind: "elicitation",
        signal,
        title: firstQuestion?.header || "补充提问",
        ...(firstQuestion?.question !== undefined ? { message: firstQuestion.question } : {}),
        options,
        requestedSchema: {
          type: "object",
          questions,
          dismissible: rec.dismissible === true,
        } as JsonObject,
      };

      const decision: HarnessPermissionDecision = handler
        ? await handler(permissionRequest)
        : { outcome: "elicitation_response", action: "decline" };

      const answers: Record<string, { readonly answers: readonly string[] }> = {};
      if (decision.outcome === "elicitation_response" && decision.action === "accept") {
        const content = decision.content ?? {};
        for (const q of questions) {
          const val =
            content[q.id] ?? (questions.length === 1 ? content.selectedOptionId : undefined);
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
        signal,
        title: "补充提问",
        ...(typeof req.message === "string" ? { message: req.message } : {}),
        options: [],
        ...(req.requestedSchema !== undefined
          ? { requestedSchema: formSchema(req.requestedSchema, req.message) }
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
