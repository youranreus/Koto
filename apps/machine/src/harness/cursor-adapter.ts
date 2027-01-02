import { readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import type {
  InteractionUpdate,
  McpServerConfig,
  ModelSelection,
  RunResult,
  SDKImage,
  SDKModel,
  SDKUserMessage,
  SdkCredentialStore,
  SettingSource,
  ToolCall,
} from "@cursor/sdk";
import type {
  HarnessAccountInfo,
  HarnessAuthCancelResult,
  HarnessAuthLogoutResult,
  HarnessAuthPollResult,
  HarnessAuthStartResult,
  HarnessCapabilities,
  HarnessSkillEntry,
  InteractionMode,
  JsonValue,
  RuntimeMode,
  SessionPlanStep,
  SessionTokenUsage,
  SubscriptionWindow,
  ToolCallStatus,
  ToolCallSummary,
} from "@koto/protocol";
import type { DiskSpaceCheckOptions } from "../fs-atomic.ts";
import {
  type HarnessAdapter,
  type HarnessCompactInput,
  type HarnessCreateSessionInput,
  type HarnessProbeOptions,
  type HarnessProbeResult,
  HarnessProcessCrashError,
  type HarnessPromptAttachment,
  type HarnessPromptCallbacks,
  type HarnessPromptInput,
  type HarnessPromptResult,
  type HarnessResumeSessionInput,
  type HarnessRuntimeConfigOverride,
  type HarnessRuntimeContext,
  type HarnessSessionHandle,
  type HarnessSessionModelConfigState,
  type HarnessUpdateSessionConfigInput,
  type KotoMcp,
} from "./adapter.ts";
import { CursorAuthManager, type CursorLoginFn } from "./cursor-auth.ts";
import {
  CursorCatalogClient,
  type CursorCatalogClientOptions,
  probeCursorCatalog,
} from "./cursor-catalog.ts";
import {
  CursorFileCredentialStore,
  hasCursorApiKeyOverride,
  resolveCursorCredential,
} from "./cursor-credentials.ts";
import { resolveCursorWorkspaceMcpServers } from "./cursor-mcp.ts";
import { resolveCursorContextWindowTokens, resolveCursorModelSelection } from "./cursor-model.ts";
import { readCursorSubscriptionUsage } from "./cursor-usage.ts";
import {
  type CursorWorkerClient,
  type CursorWorkerRunHandle,
  type CursorWorkerTextGenerateInput,
  extractBlockedInlineMcpServers,
  isCursorModelUnavailableError,
  isCursorSandboxUnsupportedError,
  ProcessCursorWorkerClient,
} from "./cursor-worker-client.ts";
import { GenerationSampler } from "./generation-speed.ts";
import { stdio, summarizeQueries, withTools } from "./koto-mcp.ts";
import {
  type ConfirmedRuntimeContext,
  canAttachRuntime,
  prepareRuntimeParts,
  reportRuntimeContext,
} from "./runtime-context.ts";
import {
  asRecord,
  EMBEDDED_ATTACHMENT_BUDGET,
  formatAttachmentFallbackNote,
  formatRuntimeModeZh,
  mergeRuntimeEnv,
  promptParts,
} from "./shared.ts";
import { buildUnifiedDiffFromTexts } from "./unified-diff.ts";

export const CURSOR_SUPPORTED_RUNTIME_MODES: readonly RuntimeMode[] = ["auto", "full-access"];

const AUTO_SETTING_SOURCES: readonly SettingSource[] = ["user", "team", "mdm", "plugins"];
const FULL_ACCESS_SETTING_SOURCES: readonly SettingSource[] = [
  "user",
  "project",
  "team",
  "mdm",
  "plugins",
];

const MAX_CURSOR_ANSWER_PASSES = 2;
const MAX_STREAMED_SHELL_OUTPUT_CHARS = 256 * 1024;
const MAX_INLINE_SKILL_BYTES = 1_000_000;
const SKILL_FRONTMATTER_PATTERN = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/;

/**
 * Rewrites discovered `$skill-name` mentions into Cursor's `/skill-name` syntax and
 * appends stripped `SKILL.md` contents inside `<skill name="...">...</skill>` blocks
 * for any invoked `userInvocationOnly` skills (including non-`cursor-public` plugins).
 */
export function translateCursorSkillPrompt(
  prompt: string,
  skills: readonly HarnessSkillEntry[],
): string {
  if (skills.length === 0 || (!prompt.includes("$") && !prompt.includes("/"))) {
    return prompt;
  }

  const skillsByName = new Map<string, HarnessSkillEntry>();
  for (const skill of skills) {
    if (!skillsByName.has(skill.name)) {
      skillsByName.set(skill.name, skill);
    }
  }

  const dollarTokenRegex = /(^|[^A-Za-z0-9_])\$([A-Za-z0-9][A-Za-z0-9._:-]*)/g;
  const rewritten = prompt.replace(
    dollarTokenRegex,
    (fullMatch: string, prefix: string, candidateName: string) => {
      let trimmedName = candidateName;
      let trailingPunct = "";
      while (trimmedName.endsWith(".") || trimmedName.endsWith(":")) {
        trailingPunct = `${trimmedName.slice(-1)}${trailingPunct}`;
        trimmedName = trimmedName.slice(0, -1);
      }
      const skill = skillsByName.get(trimmedName);
      if (skill === undefined) {
        return fullMatch;
      }
      return `${prefix}/${skill.name}${trailingPunct}`;
    },
  );

  // Collect invoked `/skill-name` references (from rewritten `$skill` or direct `/skill`).
  const slashTokenRegex = /(^|[^A-Za-z0-9_/])\/([A-Za-z0-9][A-Za-z0-9._:-]*)/g;
  const invokedUserOnly = new Map<string, HarnessSkillEntry>();
  for (const match of rewritten.matchAll(slashTokenRegex)) {
    let candidateName = match[2] ?? "";
    while (candidateName.endsWith(".") || candidateName.endsWith(":")) {
      candidateName = candidateName.slice(0, -1);
    }
    const skill = skillsByName.get(candidateName);
    if (skill?.userInvocationOnly && !invokedUserOnly.has(skill.name)) {
      invokedUserOnly.set(skill.name, skill);
    }
  }

  if (invokedUserOnly.size === 0) {
    return rewritten;
  }

  const blocks: string[] = [];
  for (const skill of invokedUserOnly.values()) {
    try {
      const info = statSync(skill.path);
      if (!info.isFile() || info.size > MAX_INLINE_SKILL_BYTES) {
        continue;
      }
      const rawContents = readFileSync(skill.path, "utf8");
      const body = rawContents.replace(SKILL_FRONTMATTER_PATTERN, "").trim();
      blocks.push(`<skill name="${skill.name}">\n${body}\n</skill>`);
    } catch {
      // Unreadable skill file is skipped without failing the turn.
    }
  }

  if (blocks.length === 0) {
    return rewritten;
  }

  return `${rewritten}\n\nThe user invoked these skills. Follow their instructions:\n\n${blocks.join("\n\n")}`;
}

const CURSOR_POST_TURN_RETRY_ERRORS = new Set([
  "Agent turn stopped after repeated resume attempts made no progress",
  "Connection failed repeatedly",
]);

export interface CursorDerivedAgentPolicy {
  readonly autoReview: boolean;
  readonly sandboxEnabled: boolean;
  readonly settingSources: readonly SettingSource[];
}

export function deriveCursorAgentPolicy(runtimeMode: RuntimeMode): CursorDerivedAgentPolicy {
  switch (runtimeMode) {
    case "auto":
      return {
        autoReview: true,
        sandboxEnabled: true,
        settingSources: [...AUTO_SETTING_SOURCES],
      };
    case "full-access":
      return {
        autoReview: false,
        sandboxEnabled: false,
        settingSources: [...FULL_ACCESS_SETTING_SOURCES],
      };
    default:
      throw new Error(
        `Grok Build 仅支持「自动执行」和「完全访问」权限，不支持「${formatRuntimeModeZh(runtimeMode)}」。`,
      );
  }
}

export class CursorSandboxUnavailableError extends Error {
  readonly platform: NodeJS.Platform;

  constructor(platform: NodeJS.Platform, cause?: unknown) {
    super(
      platform === "win32"
        ? "Grok Build 在当前系统无法启用命令沙箱。请改用「完全访问」权限新建会话。"
        : "Grok Build 无法在当前系统启动命令沙箱（例如 Linux/Ubuntu AppArmor 限制或缺少沙箱组件）。请先配置系统沙箱环境，或改用「完全访问」权限新建会话。",
      cause !== undefined ? { cause } : undefined,
    );
    this.name = "CursorSandboxUnavailableError";
    this.platform = platform;
  }
}

export function createDefaultCursorCapabilities(): HarnessCapabilities {
  return {
    resumeSession: true,
    loadSession: true,
    listSessions: false,
    cancelTurn: true,
    steerTurn: true,
    compactContext: true,
    requestPermission: false,
    thinkingStream: true,
    planStream: true,
    diffStream: false,
    imageInput: true,
    embeddedContext: true,
    rewindCheckpoint: false,
    availableModes: [...CURSOR_SUPPORTED_RUNTIME_MODES],
    supportedRuntimeModes: [...CURSOR_SUPPORTED_RUNTIME_MODES],
    canSwitchRuntimeMode: false,
    requiresCliPath: false,
  };
}

export interface CursorExtraMcpResolveContext {
  readonly sessionId: string;
  readonly cwd: string;
  readonly runtimeMode: RuntimeMode;
  readonly env: NodeJS.ProcessEnv;
  readonly kotoMcp?: KotoMcp;
  readonly blockedServers: ReadonlySet<string>;
}

export interface CursorPromptTransformContext {
  readonly sessionId: string;
  readonly cwd: string;
  readonly prompt: string;
  readonly isResumed: boolean;
  readonly isCompacted: boolean;
  readonly runtimeContext?: HarnessRuntimeContext;
  readonly kotoMcp?: KotoMcp;
  readonly blockedServers: ReadonlySet<string>;
}

export interface CursorHarnessAdapterOptions {
  readonly authPath: string;
  readonly getEnv?: () => NodeJS.ProcessEnv;
  readonly store?: SdkCredentialStore;
  readonly catalogClient?: CursorCatalogClient;
  readonly catalogClientOptions?: CursorCatalogClientOptions;
  readonly backendUrl?: string;
  readonly loginFn?: CursorLoginFn;
  readonly onAuthChanged?: () => Promise<void> | void;
  readonly authTimeoutMs?: number;
  readonly urlWaitTimeoutMs?: number;
  readonly diskSpaceCheck?: DiskSpaceCheckOptions | false;
  readonly workerClient?: CursorWorkerClient;
  readonly workerScriptPath?: string;
  readonly workerArgs?: readonly string[];
  readonly platform?: NodeJS.Platform;
  readonly listSkills?: (cwd: string) => Promise<readonly HarnessSkillEntry[]>;
  readonly userHome?: string;
  readonly usageApiEndpoint?: string;
  readonly usageExchangeEndpoint?: string;
  readonly usageFetchFn?: typeof fetch;
  /** Extension point for T3 (#178): resolves local Koto MCP and .cursor/mcp.json servers per turn. */
  readonly resolveExtraMcpServers?: (
    ctx: CursorExtraMcpResolveContext,
  ) => Promise<Record<string, McpServerConfig>> | Record<string, McpServerConfig>;
  /** Extension point for T3 (#178): injects Koto Runtime Context, Project Instructions, and Skill rewrites. */
  readonly transformPromptText?: (ctx: CursorPromptTransformContext) => Promise<string> | string;
  /** Extension point for T3 (#178): notifies when InlineMcpServersBlockedError strips servers. */
  readonly onBlockedMcpServers?: (sessionId: string, servers: readonly string[]) => void;
}

interface CursorLoadedSession {
  readonly sessionId: string;
  readonly workerSessionId: number;
  readonly agentId: string;
  readonly cwd: string;
  readonly storeCwd: string;
  readonly runtimeMode: RuntimeMode;
  model?: string;
  thinkingLevel?: string;
  resumed: boolean;
  compactedSinceLastTurn: boolean;
  sentContext: ConfirmedRuntimeContext;
  onProcessExit?: (error: Error) => void;
  activeTurn: ActiveCursorTurnState | null;
}

interface CursorStreamSegmentState {
  currentItemId: string | null;
  nextSegment: number;
}

function openCursorStreamSegment(
  stream: CursorStreamSegmentState,
  kind: "text" | "thinking",
): string {
  if (stream.currentItemId === null) {
    stream.nextSegment += 1;
    stream.currentItemId = `cursor:${kind}:${stream.nextSegment}`;
  }
  return stream.currentItemId;
}

function closeCursorStreamSegment(stream: CursorStreamSegmentState): void {
  stream.currentItemId = null;
}

function closeCursorStreams(state: ActiveCursorTurnState): void {
  state.generation?.endRequest();
  closeCursorStreamSegment(state.textStream);
  closeCursorStreamSegment(state.thinkingStream);
}

interface ActiveCursorTurnState {
  generation?: GenerationSampler | undefined;
  sendId: number | null;
  runId: string | null;
  runStartPromise: Promise<CursorWorkerRunHandle> | null;
  cancelled: boolean;
  repeatStopped: boolean;
  turnEnded: boolean;
  compactedDuringTurn: boolean;
  stepAnswered: boolean;
  answerPasses: number;
  emittedText: boolean;
  usage: CursorAccumulatedUsage | undefined;
  readonly textStream: CursorStreamSegmentState;
  readonly thinkingStream: CursorStreamSegmentState;
  readonly startedTools: Map<string, { toolCall: ToolCall; streamedOutput: string }>;
  readonly subagentCallIds: Set<string>;
}

interface CursorAccumulatedUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reasoningTokens?: number;
}

interface InterruptedPromptRecord {
  readonly agentId: string;
  readonly runId: string;
  readonly promptText: string;
  readonly images?: readonly SDKImage[];
}

function detectImageMimeType(bytes: Buffer, fallback: string): string {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return "image/png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (bytes.length >= 6 && bytes.subarray(0, 4).toString("ascii") === "GIF8") {
    return "image/gif";
  }
  if (
    bytes.length >= 12 &&
    bytes.subarray(0, 4).toString("ascii") === "RIFF" &&
    bytes.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "image/webp";
  }
  return fallback || "image/png";
}

function classifyCursorExecutionError(
  err: unknown,
  modelId: string | undefined,
  platform: NodeJS.Platform,
): Error {
  if (err instanceof HarnessProcessCrashError || err instanceof CursorSandboxUnavailableError) {
    return err;
  }
  if (isCursorSandboxUnsupportedError(err)) {
    return new CursorSandboxUnavailableError(platform, err);
  }
  if (isCursorModelUnavailableError(err)) {
    return new Error(
      `Grok Build 无法使用模型「${modelId ?? "default"}」，请更换当前账号可用的模型后重试。`,
      { cause: err },
    );
  }
  return err instanceof Error ? err : new Error(String(err));
}

function toJsonValue(value: unknown): JsonValue {
  if (value === undefined) return null;
  try {
    return JSON.parse(JSON.stringify(value)) as JsonValue;
  } catch {
    return String(value);
  }
}

function isCursorToolFailed(toolCall: ToolCall): boolean {
  if (toolCall.result?.status === "error") {
    return true;
  }
  // @cursor/sdk reports a shell command with non-zero exit code as status: "success".
  if (toolCall.type === "shell" && toolCall.result?.status === "success") {
    return toolCall.result.value.exitCode !== 0;
  }
  if (toolCall.type === "mcp" && toolCall.result?.status === "success") {
    return toolCall.result.value.isError === true;
  }
  return false;
}

function mapCursorToolKind(toolCall: ToolCall): string {
  switch (toolCall.type) {
    case "shell":
      return "execute";
    case "edit":
    case "write":
    case "generateImage":
      return "edit";
    case "delete":
      return "delete";
    case "read":
      return "read";
    case "glob":
    case "grep":
    case "ls":
    case "readLints":
    case "semSearch":
      return "search";
    case "mcp":
      return "mcp";
    case "task":
      return "subagent";
    default:
      return "other";
  }
}

function mapCursorToolTitle(toolCall: ToolCall): string {
  switch (toolCall.type) {
    case "shell":
      return toolCall.args.command || "Shell";
    case "read":
    case "edit":
    case "write":
    case "delete":
    case "ls":
      return toolCall.args.path || toolCall.type;
    case "glob":
      return toolCall.args.globPattern || "glob";
    case "grep":
      return toolCall.args.pattern || "grep";
    case "semSearch":
      return toolCall.args.query || "semSearch";
    case "readLints":
      return toolCall.args.paths.join(", ") || "readLints";
    case "mcp": {
      const provider = toolCall.args.providerIdentifier ?? "mcp";
      const tool = toolCall.args.toolName ?? "tool";
      return `${provider}/${tool}`;
    }
    case "task":
      return toolCall.args.description || "Subagent";
    case "generateImage":
      return toolCall.args.filePath || "generateImage";
    default:
      return toolCall.type;
  }
}

function buildCursorToolRawInput(toolCall: ToolCall): JsonValue {
  if (toolCall.type === "mcp") {
    return toJsonValue({
      server: toolCall.args.providerIdentifier,
      tool: toolCall.args.toolName,
      arguments: toolCall.args.args ?? {},
    });
  }
  return toJsonValue(toolCall.args);
}

function buildCursorToolRawOutput(
  toolCall: ToolCall,
  streamedOutput: string,
): JsonValue | undefined {
  if (toolCall.result === undefined) {
    if (toolCall.type === "write" && toolCall.args.fileText.length > 0) {
      const diff = buildUnifiedDiffFromTexts(undefined, toolCall.args.fileText);
      return diff !== undefined ? { path: toolCall.args.path, diff } : undefined;
    }
    return undefined;
  }
  if (toolCall.result.status === "error") {
    return toJsonValue({ error: toolCall.result.error });
  }

  switch (toolCall.type) {
    case "shell": {
      const val = toolCall.result.value;
      const combined = [val.stdout, val.stderr].filter((s) => s.length > 0).join("\n");
      return toJsonValue({
        exitCode: val.exitCode,
        signal: val.signal,
        stdout: val.stdout,
        stderr: val.stderr,
        output: combined || streamedOutput,
        executionTime: val.executionTime,
      });
    }
    case "edit": {
      const val = toolCall.result.value;
      const rawArgs = asRecord(toolCall.args);
      const oldText = typeof rawArgs?.oldText === "string" ? rawArgs.oldText : undefined;
      const newText = typeof rawArgs?.newText === "string" ? rawArgs.newText : undefined;
      const diff = val.diffString ?? buildUnifiedDiffFromTexts(oldText, newText);
      return toJsonValue({
        path: toolCall.args.path,
        ...(val.linesAdded !== undefined ? { linesAdded: val.linesAdded } : {}),
        ...(val.linesRemoved !== undefined ? { linesRemoved: val.linesRemoved } : {}),
        ...(diff !== undefined ? { diff } : {}),
      });
    }
    case "write": {
      const val = toolCall.result.value;
      const diff = buildUnifiedDiffFromTexts(undefined, toolCall.args.fileText);
      return toJsonValue({
        path: val.path,
        linesCreated: val.linesCreated,
        fileSize: val.fileSize,
        ...(diff !== undefined ? { diff } : {}),
      });
    }
    case "mcp": {
      const val = toolCall.result.value;
      const text = val.content
        .map((part) => part.text?.text ?? "")
        .filter((s) => s.length > 0)
        .join("\n");
      return toJsonValue({
        isError: val.isError,
        text,
        content: val.content,
      });
    }
    default:
      return toJsonValue(toolCall.result.value);
  }
}

function mapTodoSteps(
  toolCall: Extract<ToolCall, { readonly type: "updateTodos" }>,
): SessionPlanStep[] {
  const todos =
    toolCall.result?.status === "success" ? toolCall.result.value.todos : toolCall.args.todos;
  const steps: SessionPlanStep[] = [];
  for (const todo of todos) {
    if (todo.status === "cancelled") {
      continue;
    }
    const text = todo.content.trim();
    if (text.length === 0) {
      continue;
    }
    const status: SessionPlanStep["status"] =
      todo.status === "inProgress"
        ? "in_progress"
        : todo.status === "completed"
          ? "completed"
          : "pending";
    steps.push({ step: text, status });
  }
  return steps;
}

function extractShellOutputChunk(event: Record<string, unknown>): string {
  if (event.case !== "stdout" && event.case !== "stderr") {
    return "";
  }
  const value = asRecord(event.value);
  return typeof value?.data === "string" ? value.data : "";
}

function startsRepeatedCursorAnswer(
  state: ActiveCursorTurnState,
  update: InteractionUpdate,
): boolean {
  switch (update.type) {
    case "step-started":
      state.stepAnswered = false;
      return state.answerPasses >= MAX_CURSOR_ANSWER_PASSES;
    case "text-delta":
      state.stepAnswered = true;
      return false;
    case "step-completed":
      if (state.stepAnswered || state.answerPasses > 0) {
        state.answerPasses += 1;
      }
      return false;
    case "turn-ended":
    case "user-message-appended":
    case "partial-tool-call":
    case "tool-call-started":
    case "tool-call-delta":
    case "tool-call-completed":
    case "summary-started":
    case "summary-completed":
      state.stepAnswered = false;
      state.answerPasses = 0;
      return false;
    default:
      return false;
  }
}

function buildCursorMessageFromInput(
  prompt: string,
  attachments: readonly HarnessPromptAttachment[] | undefined,
): { readonly text: string; readonly images: SDKImage[] } {
  const parts = promptParts({ prompt, ...(attachments !== undefined ? { attachments } : {}) });
  const textChunks: string[] = [];
  const images: SDKImage[] = [];
  let embeddedBytes = 0;

  for (const part of parts) {
    if (typeof part === "string") {
      textChunks.push(part);
      continue;
    }
    if (part.kind === "image") {
      try {
        const bytes = readFileSync(part.filePath);
        if (bytes.length > 0 && embeddedBytes + bytes.length <= EMBEDDED_ATTACHMENT_BUDGET) {
          embeddedBytes += bytes.length;
          images.push({
            data: bytes.toString("base64"),
            mimeType: detectImageMimeType(bytes, part.mimeType),
          });
          continue;
        }
      } catch {
        // Fall through to fallback note if file cannot be read.
      }
    }
    const note = formatAttachmentFallbackNote(part);
    const preview = part.textPreview?.trim();
    textChunks.push(preview ? `${note}\n${preview}` : note);
  }

  return {
    text: textChunks.join("\n").trim(),
    images,
  };
}

export class CursorHarnessAdapter implements HarnessAdapter {
  readonly harnessId = "cursor" as const;

  private readonly getEnv: () => NodeJS.ProcessEnv;
  private readonly store: SdkCredentialStore;
  private readonly catalogClient: CursorCatalogClient;
  private readonly fixedBackendUrl?: string;
  private readonly authManager: CursorAuthManager;
  private readonly platform: NodeJS.Platform;
  private readonly listSkillsFn?: (cwd: string) => Promise<readonly HarnessSkillEntry[]>;
  private readonly userHome?: string;
  private readonly usageApiEndpoint?: string;
  private readonly usageExchangeEndpoint?: string;
  private readonly usageFetchFn?: typeof fetch;
  private readonly resolveExtraMcpServers?: CursorHarnessAdapterOptions["resolveExtraMcpServers"];
  private readonly transformPromptText?: CursorHarnessAdapterOptions["transformPromptText"];
  private readonly onBlockedMcpServers?: CursorHarnessAdapterOptions["onBlockedMcpServers"];

  private readonly workerClient: CursorWorkerClient;
  private readonly unsubscribeCrash: () => void;

  private runtimeEnv: Readonly<Record<string, string>> | undefined;
  private lastSdkModels: readonly SDKModel[] = [];
  private readonly loadedSessions = new Map<string, CursorLoadedSession>();
  private readonly knownStoreCwds = new Map<string, string>();
  private readonly interruptedPrompts = new Map<string, InterruptedPromptRecord>();
  private readonly blockedMcpServers = new Map<string, Set<string>>();

  constructor(options: CursorHarnessAdapterOptions) {
    this.getEnv = options.getEnv ?? (() => process.env);
    this.store =
      options.store ??
      new CursorFileCredentialStore(options.authPath, {
        ...(options.diskSpaceCheck !== undefined ? { diskSpaceCheck: options.diskSpaceCheck } : {}),
      });
    this.catalogClient =
      options.catalogClient ?? new CursorCatalogClient(options.catalogClientOptions);
    if (options.backendUrl !== undefined) {
      this.fixedBackendUrl = options.backendUrl;
    }
    this.platform = options.platform ?? process.platform;
    if (options.listSkills !== undefined) {
      this.listSkillsFn = options.listSkills;
    }
    if (options.userHome !== undefined) {
      this.userHome = options.userHome;
    }
    if (options.usageApiEndpoint !== undefined) {
      this.usageApiEndpoint = options.usageApiEndpoint;
    }
    if (options.usageExchangeEndpoint !== undefined) {
      this.usageExchangeEndpoint = options.usageExchangeEndpoint;
    }
    if (options.usageFetchFn !== undefined) {
      this.usageFetchFn = options.usageFetchFn;
    }
    if (options.resolveExtraMcpServers !== undefined) {
      this.resolveExtraMcpServers = options.resolveExtraMcpServers;
    }
    if (options.transformPromptText !== undefined) {
      this.transformPromptText = options.transformPromptText;
    }
    if (options.onBlockedMcpServers !== undefined) {
      this.onBlockedMcpServers = options.onBlockedMcpServers;
    }

    this.workerClient =
      options.workerClient ??
      new ProcessCursorWorkerClient({
        ...(options.workerScriptPath !== undefined
          ? { workerScriptPath: options.workerScriptPath }
          : {}),
        ...(options.workerArgs !== undefined ? { workerArgs: options.workerArgs } : {}),
        getEnv: () => this.getMergedEnv(),
      });

    this.unsubscribeCrash = this.workerClient.onCrash((crashErr) => {
      const sessions = Array.from(this.loadedSessions.values());
      this.loadedSessions.clear();
      for (const session of sessions) {
        session.onProcessExit?.(crashErr);
      }
    });

    this.authManager = new CursorAuthManager({
      store: this.store,
      catalogClient: this.catalogClient,
      hasApiKeyOverride: () => hasCursorApiKeyOverride(this.getEnv(), this.runtimeEnv),
      getBackendUrl: () => this.resolveBackendUrl(),
      ...(options.loginFn !== undefined ? { loginFn: options.loginFn } : {}),
      ...(options.onAuthChanged !== undefined ? { onAuthChanged: options.onAuthChanged } : {}),
      ...(options.authTimeoutMs !== undefined ? { authTimeoutMs: options.authTimeoutMs } : {}),
      ...(options.urlWaitTimeoutMs !== undefined
        ? { urlWaitTimeoutMs: options.urlWaitTimeoutMs }
        : {}),
    });
  }

  private getMergedEnv(): NodeJS.ProcessEnv {
    return mergeRuntimeEnv(this.getEnv(), this.runtimeEnv);
  }

  private resolveBackendUrl(storedBackendUrl?: string): string | undefined {
    const candidate =
      this.fixedBackendUrl ??
      this.runtimeEnv?.CURSOR_BACKEND_URL ??
      this.getEnv().CURSOR_BACKEND_URL ??
      storedBackendUrl;
    const trimmed = candidate?.trim();
    return trimmed && trimmed.length > 0 ? trimmed : undefined;
  }

  private async requireApiKey(): Promise<{
    readonly apiKey: string;
    readonly backendUrl?: string;
  }> {
    const credential = await resolveCursorCredential({
      store: this.store,
      processEnv: this.getEnv(),
      ...(this.runtimeEnv !== undefined ? { runtimeEnv: this.runtimeEnv } : {}),
    });
    if (credential === null) {
      throw new Error("请先在设置中登录 Grok Build，或配置 CURSOR_API_KEY。");
    }
    const backendUrl = this.resolveBackendUrl(credential.backendUrl);
    return {
      apiKey: credential.apiKey,
      ...(backendUrl !== undefined ? { backendUrl } : {}),
    };
  }

  private resolveModel(
    model: string | undefined,
    thinkingLevel: string | undefined,
    fastMode = false,
    contextWindow = "default",
  ): ModelSelection {
    const modelId = model?.trim() || "default";
    return resolveCursorModelSelection(
      modelId,
      thinkingLevel,
      this.lastSdkModels,
      fastMode,
      contextWindow,
    );
  }

  getDefaultCapabilities(): HarnessCapabilities {
    return createDefaultCursorCapabilities();
  }

  supportsStrategy(
    _caps: HarnessCapabilities,
    runtime: RuntimeMode,
    _interaction: InteractionMode,
  ): boolean {
    return CURSOR_SUPPORTED_RUNTIME_MODES.includes(runtime);
  }

  configureRuntime(config: HarnessRuntimeConfigOverride): void {
    this.runtimeEnv = config.env;
  }

  getCachedSdkModels(): readonly SDKModel[] {
    return this.lastSdkModels;
  }

  /**
   * Executes lightweight text generation inside the long-lived Cursor worker process
   * (`tools: []`, `settingSources: []`).
   */
  async runWorkerTextGenerate(
    input: Omit<CursorWorkerTextGenerateInput, "apiKey" | "backendUrl">,
    signal?: AbortSignal,
  ): Promise<RunResult> {
    const { apiKey, backendUrl } = await this.requireApiKey();
    return this.workerClient.textGenerate(
      {
        ...input,
        apiKey,
        ...(backendUrl !== undefined ? { backendUrl } : {}),
      },
      signal,
    );
  }

  async generateTitle(
    prompt: string,
    model: string | undefined,
    controller: AbortController,
  ): Promise<string> {
    if (controller.signal.aborted) {
      return "";
    }
    const modelSelection = this.resolveModel(model, undefined);
    const result = await this.runWorkerTextGenerate(
      {
        prompt,
        model: modelSelection,
        cwd: tmpdir(),
      },
      controller.signal,
    );
    if (controller.signal.aborted || result.status !== "finished") {
      return "";
    }
    return typeof result.result === "string" ? result.result : "";
  }

  async readSubscriptionUsage(expected?: HarnessAccountInfo): Promise<SubscriptionWindow[] | null> {
    const env = this.getMergedEnv();
    const authToken = env.CURSOR_AUTH_TOKEN?.trim() || undefined;
    const credential = await resolveCursorCredential({
      store: this.store,
      processEnv: this.getEnv(),
      ...(this.runtimeEnv !== undefined ? { runtimeEnv: this.runtimeEnv } : {}),
    });

    if (authToken === undefined && credential === null) {
      return null;
    }
    if (
      authToken === undefined &&
      expected?.email !== undefined &&
      credential?.source === "oauth" &&
      credential.email !== undefined &&
      credential.email !== expected.email
    ) {
      return null;
    }

    return readCursorSubscriptionUsage({
      ...(authToken !== undefined ? { authToken } : {}),
      ...(credential !== null ? { apiKey: credential.apiKey } : {}),
      env,
      ...(this.usageApiEndpoint !== undefined ? { apiEndpoint: this.usageApiEndpoint } : {}),
      ...(this.usageExchangeEndpoint !== undefined
        ? { exchangeEndpoint: this.usageExchangeEndpoint }
        : {}),
      ...(this.usageFetchFn !== undefined ? { fetchFn: this.usageFetchFn } : {}),
    });
  }

  async probe(options?: HarnessProbeOptions): Promise<HarnessProbeResult> {
    const credential = await resolveCursorCredential({
      store: this.store,
      processEnv: this.getEnv(),
      ...(this.runtimeEnv !== undefined ? { runtimeEnv: this.runtimeEnv } : {}),
    });

    const backendUrl = this.resolveBackendUrl(credential?.backendUrl);
    const outcome = await probeCursorCatalog({
      client: this.catalogClient,
      credential,
      ...(backendUrl !== undefined ? { backendUrl } : {}),
      ...(options?.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    });

    if (outcome.sdkModels.length > 0) {
      this.lastSdkModels = outcome.sdkModels;
    }

    return {
      status: outcome.status,
      ...(outcome.statusMessage !== undefined ? { statusMessage: outcome.statusMessage } : {}),
      version: outcome.version,
      ...(outcome.authSource !== undefined ? { authSource: outcome.authSource } : {}),
      ...(outcome.account !== undefined ? { account: outcome.account } : {}),
      models: outcome.models,
      ...(outcome.detectedDefaultModel !== undefined
        ? { detectedDefaultModel: outcome.detectedDefaultModel }
        : {}),
      ...(outcome.detectedDefaultThinkingLevel !== undefined
        ? { detectedDefaultThinkingLevel: outcome.detectedDefaultThinkingLevel }
        : {}),
      capabilities: this.getDefaultCapabilities(),
    };
  }

  async startAuth(): Promise<HarnessAuthStartResult> {
    return this.authManager.start();
  }

  pollAuth(loginId: string): HarnessAuthPollResult {
    return this.authManager.poll(loginId);
  }

  cancelAuth(loginId?: string): HarnessAuthCancelResult {
    return this.authManager.cancel(loginId);
  }

  async logoutAuth(): Promise<HarnessAuthLogoutResult> {
    return this.authManager.logout();
  }

  private async openSessionInternal(
    operation: "create" | "resume",
    input: HarnessCreateSessionInput | HarnessResumeSessionInput,
    existingAgentId?: string,
  ): Promise<HarnessSessionHandle> {
    const policy = deriveCursorAgentPolicy(input.runtimeMode);
    const { apiKey, backendUrl } = await this.requireApiKey();

    // Close any stale loaded handle for this sessionId before opening a new one.
    const existing = this.loadedSessions.get(input.sessionId);
    if (existing !== undefined) {
      this.loadedSessions.delete(input.sessionId);
      await this.workerClient.closeSession(existing.workerSessionId).catch(() => undefined);
    }

    const storeCwd =
      operation === "resume" && existingAgentId !== undefined
        ? (this.knownStoreCwds.get(existingAgentId) ?? input.cwd)
        : input.cwd;
    const modelSelection = this.resolveModel(
      input.model,
      input.thinkingLevel,
      false,
      input.contextWindow,
    );

    let opened: { readonly sessionId: number; readonly agentId: string };
    try {
      opened = await this.workerClient.open({
        operation,
        ...(existingAgentId !== undefined ? { agentId: existingAgentId } : {}),
        storeCwd,
        ...(backendUrl !== undefined ? { backendUrl } : {}),
        options: {
          apiKey,
          model: modelSelection,
          name: `Koto ${input.sessionId}`,
          mode: "agent",
          local: {
            cwd: input.cwd,
            autoReview: policy.autoReview,
            settingSources: [...policy.settingSources],
            sandboxOptions: {
              enabled: policy.sandboxEnabled,
            },
            enableAgentRetries: true,
          },
        },
      });
    } catch (err) {
      throw classifyCursorExecutionError(err, input.model, this.platform);
    }

    this.knownStoreCwds.set(opened.agentId, storeCwd);
    const record: CursorLoadedSession = {
      sessionId: input.sessionId,
      workerSessionId: opened.sessionId,
      agentId: opened.agentId,
      cwd: input.cwd,
      storeCwd,
      runtimeMode: input.runtimeMode,
      ...(input.model !== undefined ? { model: input.model } : {}),
      ...(input.thinkingLevel !== undefined ? { thinkingLevel: input.thinkingLevel } : {}),
      resumed: operation === "resume",
      compactedSinceLastTurn: false,
      sentContext: {},
      ...(input.onProcessExit !== undefined ? { onProcessExit: input.onProcessExit } : {}),
      activeTurn: null,
    };
    this.loadedSessions.set(input.sessionId, record);

    return {
      harnessId: "cursor",
      harnessSessionId: opened.agentId,
      capabilities: this.getDefaultCapabilities(),
      ...(input.model !== undefined ? { model: input.model } : {}),
      ...(input.thinkingLevel !== undefined ? { thinkingLevel: input.thinkingLevel } : {}),
    };
  }

  async createSession(input: HarnessCreateSessionInput): Promise<HarnessSessionHandle> {
    return this.openSessionInternal("create", input);
  }

  async resumeSession(input: HarnessResumeSessionInput): Promise<HarnessSessionHandle> {
    return this.openSessionInternal("resume", input, input.harnessSessionId);
  }

  async loadSession(input: HarnessResumeSessionInput): Promise<HarnessSessionHandle> {
    return this.openSessionInternal("resume", input, input.harnessSessionId);
  }

  async updateSessionConfig(
    input: HarnessUpdateSessionConfigInput,
  ): Promise<HarnessSessionModelConfigState> {
    const loaded = this.loadedSessions.get(input.sessionId);
    if (loaded !== undefined) {
      if (input.model !== undefined) {
        loaded.model = input.model;
      }
      if (input.thinkingLevel !== undefined) {
        if (input.thinkingLevel === null) {
          delete loaded.thinkingLevel;
        } else {
          loaded.thinkingLevel = input.thinkingLevel;
        }
      }
    }
    return {
      ...(input.model !== undefined
        ? { model: input.model }
        : loaded?.model !== undefined
          ? { model: loaded.model }
          : {}),
      ...(input.thinkingLevel !== undefined && input.thinkingLevel !== null
        ? { thinkingLevel: input.thinkingLevel }
        : input.thinkingLevel === undefined && loaded?.thinkingLevel !== undefined
          ? { thinkingLevel: loaded.thinkingLevel }
          : {}),
    };
  }

  private handleDelta(
    session: CursorLoadedSession,
    state: ActiveCursorTurnState,
    update: InteractionUpdate,
    callbacks: HarnessPromptCallbacks,
  ): void {
    if (update.type === "turn-ended") {
      state.turnEnded = true;
      if (update.usage !== undefined) {
        if (state.usage === undefined) {
          state.usage = {
            inputTokens: update.usage.inputTokens,
            outputTokens: update.usage.outputTokens,
            cacheReadTokens: update.usage.cacheReadTokens,
            cacheWriteTokens: update.usage.cacheWriteTokens,
            ...(update.usage.reasoningTokens !== undefined
              ? { reasoningTokens: update.usage.reasoningTokens }
              : {}),
          };
        } else {
          state.usage.inputTokens += update.usage.inputTokens;
          state.usage.outputTokens += update.usage.outputTokens;
          state.usage.cacheReadTokens += update.usage.cacheReadTokens;
          state.usage.cacheWriteTokens += update.usage.cacheWriteTokens;
          if (update.usage.reasoningTokens !== undefined) {
            state.usage.reasoningTokens =
              (state.usage.reasoningTokens ?? 0) + update.usage.reasoningTokens;
          }
        }
      }
    } else if (
      update.type === "step-started" ||
      update.type === "user-message-appended" ||
      update.type === "text-delta" ||
      update.type === "thinking-delta" ||
      update.type === "partial-tool-call" ||
      update.type === "tool-call-started" ||
      update.type === "tool-call-delta"
    ) {
      state.turnEnded = false;
    }

    if (state.repeatStopped) {
      return;
    }

    if (startsRepeatedCursorAnswer(state, update)) {
      state.repeatStopped = true;
      if (state.sendId !== null) {
        void this.workerClient.cancel(state.sendId).catch(() => undefined);
      } else if (state.runStartPromise !== null) {
        void state.runStartPromise
          .then((handle) => this.workerClient.cancel(handle.sendId))
          .catch(() => undefined);
      }
      return;
    }

    switch (update.type) {
      case "text-delta":
        if (update.text.length > 0) {
          closeCursorStreamSegment(state.thinkingStream);
          const itemId = openCursorStreamSegment(state.textStream, "text");
          state.emittedText = true;
          state.generation?.output(update.text);
          callbacks.onTextDelta(update.text, { itemId });
        }
        return;

      case "thinking-delta":
        if (update.text.length > 0) {
          closeCursorStreamSegment(state.textStream);
          const itemId = openCursorStreamSegment(state.thinkingStream, "thinking");
          state.generation?.output(update.text);
          callbacks.onThinkingDelta(update.text, { itemId });
        }
        return;

      case "thinking-completed":
        closeCursorStreamSegment(state.thinkingStream);
        return;

      case "step-started":
      case "step-completed":
      case "turn-ended":
      case "user-message-appended":
        closeCursorStreams(state);
        return;

      case "summary-started":
        closeCursorStreams(state);
        callbacks.onContextCompaction?.({ status: "running", trigger: "auto" });
        return;

      case "summary-completed":
        closeCursorStreams(state);
        if (update.failed === true) {
          callbacks.onContextCompaction?.({ status: "failed", trigger: "auto" });
        } else {
          state.compactedDuringTurn = true;
          session.compactedSinceLastTurn = true;
          session.sentContext = {};
          callbacks.onContextCompaction?.({ status: "completed", trigger: "auto" });
        }
        return;

      case "tool-call-delta":
        // Isolate all subagent task nested events into onChildEvent (never pollute main reply or plan).
        callbacks.onChildEvent?.(update.callId, session.agentId, update.taskUpdate);
        return;

      case "shell-tool-call-delta":
      case "shell-output-delta": {
        const callId =
          update.type === "shell-tool-call-delta"
            ? update.callId
            : typeof update.event.toolCallId === "string"
              ? update.event.toolCallId
              : undefined;
        const entry =
          callId !== undefined
            ? state.startedTools.get(callId)
            : Array.from(state.startedTools.values())
                .reverse()
                .find((item) => item.toolCall.type === "shell");
        if (entry === undefined || entry.toolCall.type !== "shell") {
          return;
        }
        const chunk =
          update.type === "shell-tool-call-delta"
            ? update.content
            : extractShellOutputChunk(update.event);
        if (chunk.length > 0) {
          entry.streamedOutput += chunk;
          if (entry.streamedOutput.length > MAX_STREAMED_SHELL_OUTPUT_CHARS) {
            entry.streamedOutput = entry.streamedOutput.slice(-MAX_STREAMED_SHELL_OUTPUT_CHARS);
          }
        }
        return;
      }

      case "tool-call-started":
      case "partial-tool-call":
      case "tool-call-completed": {
        closeCursorStreams(state);
        const { callId, toolCall } = update;
        const completed = update.type === "tool-call-completed";

        if (toolCall.type === "updateTodos") {
          callbacks.onPlanUpdate?.({ steps: mapTodoSteps(toolCall) });
          return;
        }

        if (toolCall.type === "createPlan") {
          if (toolCall.args.plan.trim().length > 0) {
            callbacks.onPlanUpdate?.({ explanation: toolCall.args.plan, steps: [] });
          }
          return;
        }

        if (toolCall.type === "task") {
          if (update.type === "partial-tool-call") {
            return;
          }
          state.subagentCallIds.add(callId);
          callbacks.onChildEvent?.(callId, session.agentId, {
            type: update.type,
            callId,
            toolCall,
          });
          const status: ToolCallStatus = completed
            ? isCursorToolFailed(toolCall)
              ? "failed"
              : "completed"
            : "in_progress";
          if (!state.startedTools.has(callId)) {
            state.startedTools.set(callId, { toolCall, streamedOutput: "" });
            const summary: ToolCallSummary = {
              toolCallId: callId,
              title: mapCursorToolTitle(toolCall),
              kind: "subagent",
              status,
              rawInput: buildCursorToolRawInput(toolCall),
              ...(completed ? { rawOutput: buildCursorToolRawOutput(toolCall, "") } : {}),
            };
            callbacks.onToolCall(summary);
          } else {
            const rawOutput = buildCursorToolRawOutput(toolCall, "");
            callbacks.onToolCallUpdate({
              toolCallId: callId,
              title: mapCursorToolTitle(toolCall),
              kind: "subagent",
              status,
              ...(rawOutput !== undefined ? { rawOutput } : {}),
            });
          }
          if (completed) {
            state.startedTools.delete(callId);
          }
          return;
        }

        const status: ToolCallStatus = completed
          ? isCursorToolFailed(toolCall)
            ? "failed"
            : "completed"
          : "in_progress";
        const existing = state.startedTools.get(callId);
        if (existing === undefined) {
          state.startedTools.set(callId, { toolCall, streamedOutput: "" });
          const rawOutput = buildCursorToolRawOutput(toolCall, "");
          callbacks.onToolCall({
            toolCallId: callId,
            title: mapCursorToolTitle(toolCall),
            kind: mapCursorToolKind(toolCall),
            status,
            rawInput: buildCursorToolRawInput(toolCall),
            ...(rawOutput !== undefined ? { rawOutput } : {}),
          });
        } else {
          existing.toolCall = toolCall;
          const rawOutput = buildCursorToolRawOutput(toolCall, existing.streamedOutput);
          callbacks.onToolCallUpdate({
            toolCallId: callId,
            title: mapCursorToolTitle(toolCall),
            kind: mapCursorToolKind(toolCall),
            status,
            rawInput: buildCursorToolRawInput(toolCall),
            ...(rawOutput !== undefined ? { rawOutput } : {}),
          });
        }
        if (completed) {
          state.startedTools.delete(callId);
        }
        return;
      }

      default:
        return;
    }
  }

  private async runCompressTurn(
    session: CursorLoadedSession,
    state: ActiveCursorTurnState,
    callbacks: HarnessPromptCallbacks,
  ): Promise<HarnessPromptResult> {
    callbacks.onContextCompaction?.({ status: "running", trigger: "manual" });
    try {
      const startPromise = this.workerClient.summarize(session.workerSessionId, (update) => {
        this.handleDelta(session, state, update, callbacks);
      });
      state.runStartPromise = startPromise;
      const run = await startPromise;
      state.sendId = run.sendId;
      state.runId = run.runId;

      const result = await run.wait;
      if (state.cancelled || result.status === "cancelled") {
        callbacks.onContextCompaction?.({ status: "interrupted", trigger: "manual" });
        return { stopReason: "cancelled" };
      }
      if (result.status === "error") {
        const errMsg = result.error?.message || "上下文压缩失败";
        throw new Error(errMsg);
      }

      this.interruptedPrompts.delete(session.sessionId);
      session.compactedSinceLastTurn = true;
      session.sentContext = {};
      callbacks.onContextCompaction?.({ status: "completed", trigger: "manual" });
      return { stopReason: "end_turn" };
    } catch (err) {
      if (err instanceof HarnessProcessCrashError) {
        this.loadedSessions.delete(session.sessionId);
        callbacks.onContextCompaction?.({ status: "interrupted", trigger: "manual" });
        throw err;
      }
      const classified = classifyCursorExecutionError(err, session.model, this.platform);
      callbacks.onContextCompaction?.({
        status: "failed",
        trigger: "manual",
        errorMessage: classified.message,
      });
      throw classified;
    }
  }

  private createTurnState(): ActiveCursorTurnState {
    return {
      sendId: null,
      runId: null,
      runStartPromise: null,
      cancelled: false,
      repeatStopped: false,
      turnEnded: false,
      compactedDuringTurn: false,
      stepAnswered: false,
      answerPasses: 0,
      emittedText: false,
      usage: undefined,
      textStream: { currentItemId: null, nextSegment: 0 },
      thinkingStream: { currentItemId: null, nextSegment: 0 },
      startedTools: new Map(),
      subagentCallIds: new Set(),
    };
  }

  async compactContext(input: HarnessCompactInput, callbacks: HarnessPromptCallbacks) {
    const session = this.loadedSessions.get(input.sessionId);
    if (!session) throw new Error("Grok Build 会话未加载");
    const state = this.createTurnState();
    session.activeTurn = state;
    try {
      return await this.runCompressTurn(session, state, callbacks);
    } finally {
      if (session.activeTurn === state) session.activeTurn = null;
    }
  }

  async prompt(
    input: HarnessPromptInput,
    callbacks: HarnessPromptCallbacks,
  ): Promise<HarnessPromptResult> {
    const session = this.loadedSessions.get(input.sessionId);
    if (session === undefined) {
      throw new Error(`Grok Build session "${input.sessionId}" is not loaded.`);
    }

    if (input.runtimeMode !== session.runtimeMode) {
      throw new Error("Grok Build 暂不支持中途切换执行权限，请交接或新建会话");
    }

    const turnModel = input.model ?? session.model;
    const turnThinking = input.thinkingLevel ?? session.thinkingLevel;
    const modelSelection = this.resolveModel(
      turnModel,
      turnThinking,
      input.fastMode,
      input.contextWindow,
    );
    if (
      input.fastMode &&
      !modelSelection.params?.some((p) => p.id === "fast" && p.value === "true")
    ) {
      throw new Error("当前模型不支持快速模式，请刷新模型列表。");
    }

    const state = this.createTurnState();
    state.generation = GenerationSampler.forStream(callbacks.onTelemetryUpdate, turnModel);
    session.activeTurn = state;

    try {
      const hasAttachments = (input.attachments?.length ?? 0) > 0;
      if (input.prompt.trim() === "/compress" && !hasAttachments) {
        return await this.runCompressTurn(session, state, callbacks);
      }

      // Check uncheckpointed interrupted prompt recovery
      let recoveredPromptPrefix: string | undefined;
      const savedInterrupted = this.interruptedPrompts.get(input.sessionId);
      if (savedInterrupted !== undefined && savedInterrupted.agentId === session.agentId) {
        const checkpointed = await this.workerClient
          .runCheckpointed(session.workerSessionId, savedInterrupted.runId)
          .catch(() => false);
        if (!checkpointed) {
          recoveredPromptPrefix = savedInterrupted.promptText;
        }
      }

      const built = buildCursorMessageFromInput(input.prompt, input.attachments);
      if (built.text.length === 0 && built.images.length === 0) {
        throw new Error("发送内容或附件不能为空。");
      }

      // Rewrite `$skill-name` -> `/skill-name` and inline `userInvocationOnly` SKILL.md bodies.
      let skillTranslatedText = built.text;
      if (
        this.listSkillsFn !== undefined &&
        (built.text.includes("$") || built.text.includes("/"))
      ) {
        try {
          const discoveredSkills = await this.listSkillsFn(session.cwd);
          skillTranslatedText = translateCursorSkillPrompt(built.text, discoveredSkills);
        } catch {
          // Skill discovery is best-effort; preserve original prompt text on failure.
        }
      }

      // Resolve workspace/user `.cursor/mcp.json` variable-expanded stdio servers once per turn.
      const mergedEnv = this.getMergedEnv();
      const workspaceMcpServers = await resolveCursorWorkspaceMcpServers({
        cwd: session.cwd,
        env: mergedEnv,
        includeProject: session.runtimeMode === "full-access",
        ...(this.userHome !== undefined ? { userHome: this.userHome } : {}),
      }).catch((): Record<string, McpServerConfig> => ({}));

      let blockedSet = this.blockedMcpServers.get(input.sessionId);
      if (blockedSet === undefined) {
        blockedSet = new Set<string>();
        this.blockedMcpServers.set(input.sessionId, blockedSet);
      }

      interface SendAttemptResult {
        readonly run: CursorWorkerRunHandle;
        readonly sentText: string;
        readonly attachedContext: HarnessRuntimeContext | undefined;
        readonly draftConfirmed: ConfirmedRuntimeContext;
      }

      const startSendWithBlocked = async (
        blocked: ReadonlySet<string>,
      ): Promise<SendAttemptResult> => {
        const mcpServers: Record<string, McpServerConfig> = { ...workspaceMcpServers };
        if (input.kotoMcp !== undefined && !blocked.has("koto")) {
          mcpServers.koto = { type: "stdio", ...stdio(input.kotoMcp) };
        }
        if (this.resolveExtraMcpServers !== undefined) {
          const extraMcp = await this.resolveExtraMcpServers({
            sessionId: input.sessionId,
            cwd: session.cwd,
            runtimeMode: session.runtimeMode,
            env: mergedEnv,
            ...(input.kotoMcp !== undefined ? { kotoMcp: input.kotoMcp } : {}),
            blockedServers: blocked,
          });
          Object.assign(mcpServers, extraMcp);
        }
        for (const blockedName of blocked) {
          delete mcpServers[blockedName];
        }

        const effectiveKotoMcp =
          input.kotoMcp !== undefined && !blocked.has("koto") ? input.kotoMcp : undefined;
        const context = withTools(input.runtimeContext, effectiveKotoMcp);
        const draftConfirmed: ConfirmedRuntimeContext = { ...session.sentContext };
        const runtimeParts =
          context !== undefined &&
          canAttachRuntime(input.prompt) &&
          canAttachRuntime(skillTranslatedText)
            ? prepareRuntimeParts(draftConfirmed, context)
            : [];

        let promptText = skillTranslatedText;
        if (runtimeParts.length > 0) {
          reportRuntimeContext("cursor.text", runtimeParts);
          promptText = `${runtimeParts.join("\n\n")}\n\n${promptText}`;
        }

        if (this.transformPromptText !== undefined) {
          promptText = await this.transformPromptText({
            sessionId: input.sessionId,
            cwd: session.cwd,
            prompt: promptText,
            isResumed: session.resumed,
            isCompacted: session.compactedSinceLastTurn,
            ...(input.runtimeContext !== undefined ? { runtimeContext: input.runtimeContext } : {}),
            ...(effectiveKotoMcp !== undefined ? { kotoMcp: effectiveKotoMcp } : {}),
            blockedServers: blocked,
          });
        }

        if (recoveredPromptPrefix !== undefined) {
          promptText = `Your previous turn was interrupted and is missing from your history. Some of its work may already be done. Its request was:\n\n${recoveredPromptPrefix}\n\nThe new message, which may continue or change that request:\n\n${promptText}`;
        }

        const wireMessage: string | SDKUserMessage =
          built.images.length > 0 ? { text: promptText, images: built.images } : promptText;

        const turnCallbacks = summarizeQueries(
          callbacks,
          "koto" in mcpServers ? "koto" : undefined,
        );
        const startPromise = this.workerClient.send(
          {
            sessionId: session.workerSessionId,
            message: wireMessage,
            options: {
              model: modelSelection,
              mode: "agent",
              ...(Object.keys(mcpServers).length > 0 ? { mcpServers } : {}),
            },
          },
          (update) => {
            this.handleDelta(session, state, update, turnCallbacks);
          },
        );
        state.runStartPromise = startPromise;
        const run = await startPromise;
        return {
          run,
          sentText: built.text,
          attachedContext: runtimeParts.length > 0 ? context : undefined,
          draftConfirmed,
        };
      };

      let sendResult: SendAttemptResult;
      try {
        sendResult = await startSendWithBlocked(blockedSet);
      } catch (err) {
        const newlyBlocked = extractBlockedInlineMcpServers(err);
        if (newlyBlocked.length === 0) {
          throw err;
        }
        const freshBlocked = newlyBlocked.filter((server) => !blockedSet.has(server));
        const retryBlocked = new Set([...blockedSet, ...newlyBlocked]);
        sendResult = await startSendWithBlocked(retryBlocked);
        for (const server of newlyBlocked) {
          blockedSet.add(server);
        }
        if (freshBlocked.length > 0) {
          this.onBlockedMcpServers?.(input.sessionId, freshBlocked);
          const sortedServers = [...freshBlocked].sort();
          const onlyKoto = sortedServers.length === 1 && sortedServers[0] === "koto";
          const serverLabels = freshBlocked
            .map((name) => (name === "koto" ? "Koto" : name))
            .join("、");
          callbacks.onToolCall({
            toolCallId: `cursor:mcp-blocked:${sortedServers.join(",")}`,
            title: onlyKoto
              ? "已跳过受团队策略限制的 Koto MCP 服务"
              : `已跳过受团队策略限制的 MCP 服务（${serverLabels}）`,
            kind: "mcp",
            status: "completed",
            rawOutput: {
              notice: onlyKoto
                ? "当前团队策略限制了内联 MCP 服务，已自动跳过 Koto MCP 服务并继续执行；本会话暂无法使用 Koto 本地查询工具。"
                : `当前团队策略限制了内联 MCP 服务（${serverLabels}），已自动跳过并继续执行。`,
            },
          });
        }
      }

      const { run, sentText, attachedContext, draftConfirmed } = sendResult;
      state.sendId = run.sendId;
      state.runId = run.runId;
      this.interruptedPrompts.delete(input.sessionId);
      session.resumed = false;
      session.compactedSinceLastTurn = false;
      if (state.repeatStopped || state.cancelled) {
        void this.workerClient.cancel(run.sendId).catch(() => undefined);
      }

      let result: RunResult;
      try {
        result = await run.wait;
      } catch (err) {
        if (!state.compactedDuringTurn) {
          session.sentContext = draftConfirmed;
        }
        throw err;
      }

      // Suppress post-turn retry errors after a finished turn
      const isPostTurnRetryError =
        state.turnEnded &&
        result.status === "error" &&
        CURSOR_POST_TURN_RETRY_ERRORS.has(result.error?.message ?? "");

      // Fallback reply text if no text-delta streamed
      if (
        !state.emittedText &&
        !isPostTurnRetryError &&
        typeof result.result === "string" &&
        result.result.length > 0
      ) {
        state.emittedText = true;
        const itemId = openCursorStreamSegment(state.textStream, "text");
        callbacks.onTextDelta(result.result, { itemId });
      }

      // Emit token telemetry
      const contextUsage = await this.workerClient
        .readContextUsage(session.workerSessionId)
        .catch(() => null);
      const modelContextWindow =
        contextUsage?.maxTokens ??
        resolveCursorContextWindowTokens(modelSelection, this.lastSdkModels);
      const billingUsage = state.usage;
      if (billingUsage !== undefined || contextUsage !== null) {
        const inputTokens = billingUsage?.inputTokens ?? 0;
        const outputTokens = billingUsage?.outputTokens ?? 0;
        const cachedInputTokens = billingUsage?.cacheReadTokens;
        const reasoningOutputTokens = billingUsage?.reasoningTokens;
        const tokenUsage: SessionTokenUsage = {
          scope: billingUsage ? "turn" : "context",
          ...(billingUsage ? { cacheWriteTokens: billingUsage.cacheWriteTokens } : {}),
          inputTokens,
          outputTokens,
          totalTokens: inputTokens + outputTokens,
          ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
          ...(reasoningOutputTokens !== undefined ? { reasoningOutputTokens } : {}),
          ...(contextUsage !== null ? { contextTokens: contextUsage.usedTokens } : {}),
          ...(modelContextWindow !== undefined ? { modelContextWindow } : {}),
        };
        callbacks.onTelemetryUpdate?.({ tokenUsage });
      }

      if (state.cancelled || (result.status === "cancelled" && !state.repeatStopped)) {
        if (!state.compactedDuringTurn) {
          session.sentContext = draftConfirmed;
        }
        this.interruptedPrompts.set(input.sessionId, {
          agentId: session.agentId,
          runId: run.runId,
          promptText: sentText,
          ...(built.images.length > 0 ? { images: built.images } : {}),
        });
        return { stopReason: "cancelled" };
      }

      if (state.repeatStopped || isPostTurnRetryError || result.status === "finished") {
        if (attachedContext !== undefined && !state.compactedDuringTurn) {
          session.sentContext = { ...attachedContext };
        }
        return { stopReason: "end_turn" };
      }

      if (!state.compactedDuringTurn) {
        session.sentContext = draftConfirmed;
      }
      throw classifyCursorExecutionError(
        new Error(result.error?.message || "Grok Build 执行失败"),
        turnModel,
        this.platform,
      );
    } catch (err) {
      if (err instanceof HarnessProcessCrashError) {
        this.loadedSessions.delete(input.sessionId);
        throw err;
      }
      throw classifyCursorExecutionError(err, turnModel, this.platform);
    } finally {
      state.generation?.finish();
      if (session.activeTurn === state) {
        session.activeTurn = null;
      }
    }
  }

  async steerTurn(
    sessionId: string,
    _harnessSessionId: string,
    prompt: string,
    attachments?: readonly HarnessPromptAttachment[],
  ): Promise<void> {
    if (attachments?.some((att) => att.kind === "image")) {
      throw new Error("Grok Build 进行中追加引导不支持图片附件，请等待当前回复完成后再发送。");
    }

    const built = buildCursorMessageFromInput(prompt, attachments);
    if (built.text.trim().length === 0) {
      throw new Error("引导内容不能为空。");
    }

    const session = this.loadedSessions.get(sessionId);
    const activeTurn = session?.activeTurn;
    if (session === undefined || activeTurn === null || activeTurn === undefined) {
      throw new Error("当前没有正在执行的 Grok Build 轮次可引导。");
    }

    let sendId = activeTurn.sendId;
    if (sendId === null && activeTurn.runStartPromise !== null) {
      try {
        const handle = await activeTurn.runStartPromise;
        sendId = handle.sendId;
      } catch {
        throw new Error("当前 Grok Build 轮次启动失败，无法引导。");
      }
    }
    if (sendId === null) {
      throw new Error("当前没有正在执行的 Grok Build 轮次可引导。");
    }

    activeTurn.answerPasses = 0;
    const outcome = await this.workerClient.steer(sendId, built.text);
    if (outcome !== "complete_delivered") {
      throw new Error("当前 Grok Build 轮次暂无法接收引导，请稍后重试。");
    }
  }

  async cancel(sessionId: string, _harnessSessionId: string): Promise<void> {
    const session = this.loadedSessions.get(sessionId);
    const activeTurn = session?.activeTurn;
    if (activeTurn === null || activeTurn === undefined) {
      return;
    }
    activeTurn.cancelled = true;
    let sendId = activeTurn.sendId;
    if (sendId === null && activeTurn.runStartPromise !== null) {
      try {
        const handle = await activeTurn.runStartPromise;
        sendId = handle.sendId;
      } catch {
        return;
      }
    }
    if (sendId !== null) {
      await this.workerClient.cancel(sendId).catch(() => undefined);
    }
  }

  async unloadSession(sessionId: string): Promise<void> {
    const session = this.loadedSessions.get(sessionId);
    if (session === undefined) {
      return;
    }
    this.loadedSessions.delete(sessionId);
    await this.workerClient.closeSession(session.workerSessionId).catch(() => undefined);
  }

  isSessionLoaded(sessionId: string): boolean {
    return this.loadedSessions.has(sessionId);
  }

  async dispose(): Promise<void> {
    this.authManager.dispose();
    this.unsubscribeCrash();
    const sessions = Array.from(this.loadedSessions.values());
    this.loadedSessions.clear();
    await Promise.allSettled(
      sessions.map((s) => this.workerClient.closeSession(s.workerSessionId)),
    );
    await this.workerClient.close().catch(() => undefined);
  }
}
