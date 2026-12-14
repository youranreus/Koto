import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import {
  type CanUseTool,
  type EffortLevel as ClaudeSdkEffortLevel,
  type ModelInfo as ClaudeSdkModelInfo,
  type Options as ClaudeSdkOptions,
  type PermissionMode as ClaudeSdkPermissionMode,
  type PermissionResult as ClaudeSdkPermissionResult,
  type Query as ClaudeSdkQuery,
  type ThinkingConfig as ClaudeSdkThinkingConfig,
  query as defaultClaudeQuery,
  type SDKMessage,
  type SDKResultError,
  type SDKResultSuccess,
  type SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import {
  type HarnessCapabilities,
  type HarnessId,
  type HarnessModelInfo,
  type HarnessSkillEntry,
  harnessCapabilitiesSchema,
  harnessModelInfoSchema,
  harnessThinkingOptionSchema,
  type InteractionMode,
  type JsonValue,
  type RuntimeMode,
  type SessionTokenUsage,
  type ToolCallStatus,
  type ToolCallSummary,
  toolCallSummarySchema,
} from "@koto/protocol";
import {
  type HarnessAdapter,
  type HarnessCreateSessionInput,
  type HarnessPermissionDecision,
  type HarnessPermissionHandler,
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
  type HarnessUpdateSessionConfigInput,
} from "./adapter.ts";
import {
  asRecord,
  buildStandardApprovalOptions,
  formatAttachmentFallbackNote,
  formatThinkingLevelLabel,
  isAuthErrorMessage,
  isDisabledThinkingLevel,
  resolveExecutablePath,
} from "./shared.ts";

export type ClaudeQueryFn = (params: {
  prompt: string | AsyncIterable<SDKUserMessage>;
  options?: ClaudeSdkOptions;
}) => ClaudeSdkQuery;

export interface ClaudeHarnessAdapterOptions {
  readonly harnessId?: HarnessId;
  readonly queryFn?: ClaudeQueryFn;
  readonly getEnv?: () => NodeJS.ProcessEnv;
  readonly model?: string;
  readonly cliPath?: string;
  readonly promptTimeoutMs?: number;
  readonly listSkills?: (cwd: string) => Promise<readonly HarnessSkillEntry[]>;
}

/**
 * Translates `$skill-name` tokens in a prompt to Claude's native `/skill-name` syntax.
 * Only tokens matching discovered Claude skills are translated, so shell variables
 * (`$PATH`, `$HOME`), currency (`$5`), and unknown tokens are left untouched.
 *
 * For multi-skill prompts or embedded `userInvocationOnly` (`disable-model-invocation: true`)
 * skills, appends explicit `SKILL.md` path references so Claude can reliably load all
 * invoked skill instructions in a single turn (ADR-0010).
 */
export function translateClaudeSkillPrompt(
  prompt: string,
  skills: readonly HarnessSkillEntry[],
): string {
  if (skills.length === 0 || !prompt.includes("$")) {
    return prompt;
  }

  const skillsByName = new Map<string, HarnessSkillEntry>();
  for (const skill of skills) {
    if (!skillsByName.has(skill.name)) {
      skillsByName.set(skill.name, skill);
    }
  }

  const tokenRegex = /(^|[^A-Za-z0-9_])\$([A-Za-z0-9][A-Za-z0-9._:-]*)/g;
  const matchedInOrder: Array<{
    readonly skill: HarnessSkillEntry;
    readonly isLeading: boolean;
  }> = [];
  const matchedUnique = new Map<string, HarnessSkillEntry>();

  const translated = prompt.replace(
    tokenRegex,
    (fullMatch: string, prefix: string, candidateName: string, offset: number) => {
      // Trim trailing `.` / `:` sentence punctuation (e.g. `$review.` or `$review:`)
      // while preserving internal `.` / `:` (e.g. `ns:review`, `v1.0`).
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
      const tokenStart = offset + prefix.length;
      const isLeading = prompt.slice(0, tokenStart).trim().length === 0;
      matchedInOrder.push({ skill, isLeading });
      if (!matchedUnique.has(skill.name)) {
        matchedUnique.set(skill.name, skill);
      }
      return `${prefix}/${skill.name}${trailingPunct}`;
    },
  );

  if (matchedUnique.size === 0) {
    return prompt;
  }

  const hasMultipleSkills = matchedUnique.size > 1;
  const hasEmbeddedUserOnlySkill = matchedInOrder.some(
    (m) => m.skill.userInvocationOnly && !m.isLeading,
  );

  if (!hasMultipleSkills && !hasEmbeddedUserOnlySkill) {
    return translated;
  }

  const guidanceLines = [...matchedUnique.values()].map((skill) =>
    skill.userInvocationOnly
      ? `- /${skill.name}: ${skill.path} (user-invocation-only; read this SKILL.md directly)`
      : `- /${skill.name}: ${skill.path}`,
  );
  return `${translated}\n\n[Invoked skills — read and follow these SKILL.md files:\n${guidanceLines.join("\n")}\n]`;
}

export interface ClaudeDerivedPolicy {
  readonly permissionMode: ClaudeSdkPermissionMode;
  readonly allowDangerouslySkipPermissions: boolean;
}

class AsyncPushQueue<T> implements AsyncIterable<T> {
  private readonly buffer: T[] = [];
  private readonly waiters: Array<(result: IteratorResult<T>) => void> = [];
  private closed = false;

  push(item: T): void {
    if (this.closed) {
      return;
    }
    const waiter = this.waiters.shift();
    if (waiter !== undefined) {
      waiter({ value: item, done: false });
      return;
    }
    this.buffer.push(item);
  }

  close(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    while (this.waiters.length > 0) {
      const waiter = this.waiters.shift();
      waiter?.({ value: undefined as unknown as T, done: true });
    }
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: (): Promise<IteratorResult<T>> => {
        if (this.buffer.length > 0) {
          const value = this.buffer.shift() as T;
          return Promise.resolve({ value, done: false });
        }
        if (this.closed) {
          return Promise.resolve({ value: undefined as unknown as T, done: true });
        }
        return new Promise<IteratorResult<T>>((resolve) => {
          this.waiters.push(resolve);
        });
      },
    };
  }
}

interface StreamToolBlockState {
  readonly toolCallId: string;
  readonly name: string;
  inputJson: string;
}

interface ActiveClaudeTurn {
  readonly callbacks: HarnessPromptCallbacks;
  readonly emittedToolCalls: Set<string>;
  readonly activeToolBlocks: Map<number, StreamToolBlockState>;
  streamedTextInCurrentMessage: boolean;
  streamedThinkingInCurrentMessage: boolean;
  emittedAnyText: boolean;
  cancelRequested: boolean;
  settled: boolean;
  readonly resolve: (result: HarnessPromptResult) => void;
  readonly reject: (err: Error) => void;
}

interface ActiveClaudeSession {
  readonly sessionId: string;
  harnessSessionId: string;
  readonly cwd: string;
  runtimeMode: RuntimeMode;
  interactionMode: InteractionMode;
  model?: string;
  thinkingLevel?: string;
  appliedPermissionMode: ClaudeSdkPermissionMode;
  appliedAllowDangerouslySkipPermissions: boolean;
  readonly capabilities: HarnessCapabilities;
  readonly inputQueue: AsyncPushQueue<SDKUserMessage>;
  readonly sdkQuery: ClaudeSdkQuery;
  readonly abortController: AbortController;
  readonly getStderrTail: () => string;
  alive: boolean;
  unloaded: boolean;
  activeTurn: ActiveClaudeTurn | null;
  sessionPermissionHandler?: HarnessPermissionHandler;
  onProcessExit?: (error: Error) => void;
}

const MAX_STDERR_TAIL_BYTES = 4096;

/**
 * Default capabilities for ClaudeHarnessAdapter (@anthropic-ai/claude-agent-sdk).
 * - `steerTurn: false`: mid-turn input automatically degrades to "queue for next turn".
 * - `listSessions: false`: strictly respects ADR-0002 / ADR-0004 (never scans external CLI history).
 * - `planStream: false` & `diffStream: false`: client gracefully hides unsupported telemetry/plan panels.
 */
export function createDefaultClaudeCapabilities(): HarnessCapabilities {
  return harnessCapabilitiesSchema.parse({
    resumeSession: true,
    loadSession: false,
    listSessions: false,
    cancelTurn: true,
    steerTurn: false,
    requestPermission: true,
    thinkingStream: true,
    planStream: false,
    diffStream: false,
    imageInput: true,
    embeddedContext: true,
    rewindCheckpoint: false,
  });
}

/**
 * Maps Koto's orthogonal dual-axis strategy (RuntimeMode x InteractionMode) to
 * Claude Agent SDK permissionMode and allowDangerouslySkipPermissions.
 * InteractionMode "plan" always takes precedence over full-access.
 */
export function deriveClaudePermissionPolicy(
  runtimeMode: RuntimeMode,
  interactionMode: InteractionMode,
): ClaudeDerivedPolicy {
  if (interactionMode === "plan") {
    return {
      permissionMode: "plan",
      allowDangerouslySkipPermissions: false,
    };
  }

  switch (runtimeMode) {
    case "full-access":
      return {
        permissionMode: "bypassPermissions",
        allowDangerouslySkipPermissions: true,
      };
    case "auto":
      return {
        permissionMode: "auto",
        allowDangerouslySkipPermissions: false,
      };
    case "auto-accept-edits":
      return {
        permissionMode: "acceptEdits",
        allowDangerouslySkipPermissions: false,
      };
    case "approval-required":
      return {
        permissionMode: "default",
        allowDangerouslySkipPermissions: false,
      };
  }
}

function toJsonValue(value: unknown): JsonValue | undefined {
  if (value === undefined) {
    return undefined;
  }
  try {
    return JSON.parse(JSON.stringify(value)) as JsonValue;
  } catch {
    return String(value);
  }
}

function inferClaudeToolKind(toolName: string): string {
  const normalized = toolName.trim();
  if (normalized.startsWith("mcp__")) {
    return "mcp";
  }
  switch (normalized) {
    case "Bash":
    case "BashOutput":
    case "KillShell":
      return "execute";
    case "Edit":
    case "MultiEdit":
    case "Write":
    case "NotebookEdit":
      return "edit";
    case "Read":
    case "Glob":
    case "Grep":
    case "LS":
      return "read";
    case "WebFetch":
    case "WebSearch":
      return "search";
    default:
      return "tool";
  }
}

function formatClaudeToolTitle(toolName: string, input: Record<string, unknown> | null): string {
  if (input !== null) {
    if (toolName === "Bash" && typeof input.command === "string" && input.command.length > 0) {
      return input.command;
    }
    if (
      (toolName === "Read" || toolName === "Edit" || toolName === "Write") &&
      typeof input.file_path === "string" &&
      input.file_path.length > 0
    ) {
      return `${toolName} ${input.file_path}`;
    }
  }
  return toolName.length > 0 ? toolName : "Tool call";
}

function buildClaudePermissionResult(
  decision: HarnessPermissionDecision,
  input: Record<string, unknown>,
  suggestions?: Parameters<CanUseTool>[2]["suggestions"],
): ClaudeSdkPermissionResult {
  if (decision.outcome === "cancelled") {
    return {
      behavior: "deny",
      message: "Permission request cancelled",
      interrupt: true,
    };
  }

  if (decision.outcome === "elicitation_response") {
    if (decision.action === "accept") {
      return {
        behavior: "allow",
        updatedInput: input,
      };
    }
    return {
      behavior: "deny",
      message:
        decision.action === "cancel" ? "Permission request cancelled" : "User declined permission",
      ...(decision.action === "cancel" ? { interrupt: true } : {}),
    };
  }

  const effectiveDecision = decision.decision ?? decision.optionId;
  switch (effectiveDecision) {
    case "accept":
      return {
        behavior: "allow",
        updatedInput: input,
      };
    case "acceptForSession":
      return {
        behavior: "allow",
        updatedInput: input,
        ...(suggestions !== undefined && suggestions.length > 0
          ? {
              updatedPermissions: suggestions.map((suggestion) => ({
                ...suggestion,
                destination: "session" as const,
              })),
            }
          : {}),
      };
    case "acceptAlways":
      return {
        behavior: "allow",
        updatedInput: input,
        ...(suggestions !== undefined && suggestions.length > 0
          ? { updatedPermissions: suggestions }
          : {}),
      };
    case "decline":
      return {
        behavior: "deny",
        message: "User declined permission",
      };
    default:
      return {
        behavior: "deny",
        message: "Permission declined",
      };
  }
}

export function mapDecisionToClaudePermissionResult(
  decision: HarnessPermissionDecision,
  input: Record<string, unknown>,
  suggestions?: Parameters<CanUseTool>[2]["suggestions"],
  toolUseID?: string,
): ClaudeSdkPermissionResult {
  const result = buildClaudePermissionResult(decision, input, suggestions);
  return toolUseID !== undefined ? { ...result, toolUseID } : result;
}

function extractTokenUsageFromResult(
  result: SDKResultSuccess | SDKResultError,
): SessionTokenUsage | undefined {
  const usage = asRecord(result.usage);
  if (usage === null) {
    return undefined;
  }
  const inputTokens = typeof usage.input_tokens === "number" ? usage.input_tokens : 0;
  const outputTokens = typeof usage.output_tokens === "number" ? usage.output_tokens : 0;
  const cacheRead =
    typeof usage.cache_read_input_tokens === "number" ? usage.cache_read_input_tokens : 0;
  const cacheCreate =
    typeof usage.cache_creation_input_tokens === "number" ? usage.cache_creation_input_tokens : 0;
  const totalInput = inputTokens + cacheRead + cacheCreate;
  const totalTokens = totalInput + outputTokens;

  if (totalTokens <= 0) {
    return undefined;
  }

  let modelContextWindow: number | undefined;
  const modelUsage = asRecord(result.modelUsage);
  if (modelUsage !== null) {
    for (const entry of Object.values(modelUsage)) {
      const rec = asRecord(entry);
      if (rec !== null && typeof rec.contextWindow === "number" && rec.contextWindow > 0) {
        modelContextWindow = Math.round(rec.contextWindow);
        break;
      }
    }
  }

  return {
    totalTokens: Math.round(totalTokens),
    inputTokens: Math.round(totalInput),
    ...(cacheRead > 0 ? { cachedInputTokens: Math.round(cacheRead) } : {}),
    outputTokens: Math.round(outputTokens),
    ...(modelContextWindow !== undefined ? { modelContextWindow } : {}),
  };
}

const CLAUDE_EFFORT_LEVELS = new Set<string>(["low", "medium", "high", "xhigh", "max"]);

function isClaudeEffortLevel(value: string): value is ClaudeSdkEffortLevel {
  return CLAUDE_EFFORT_LEVELS.has(value);
}

export function deriveClaudeThinkingOptions(thinkingLevel?: string): {
  readonly thinking?: ClaudeSdkThinkingConfig;
  readonly effort?: ClaudeSdkEffortLevel;
} {
  if (thinkingLevel === undefined || thinkingLevel.trim().length === 0) {
    return {};
  }
  const normalized = thinkingLevel.trim().toLowerCase();
  if (isDisabledThinkingLevel(normalized)) {
    return { thinking: { type: "disabled" } };
  }
  if (normalized === "adaptive") {
    return { thinking: { type: "adaptive" } };
  }
  if (isClaudeEffortLevel(normalized)) {
    return {
      thinking: { type: "adaptive" },
      effort: normalized,
    };
  }
  return {};
}

function normalizeClaudeModelInfo(raw: ClaudeSdkModelInfo, index: number): HarnessModelInfo | null {
  const id = raw.value?.trim();
  if (!id) {
    return null;
  }

  const rawEfforts = Array.isArray(raw.supportedEffortLevels) ? raw.supportedEffortLevels : [];
  const supportedThinkingLevels = rawEfforts
    .filter((lvl): lvl is ClaudeSdkEffortLevel => typeof lvl === "string" && lvl.length > 0)
    .map((lvl) =>
      harnessThinkingOptionSchema.parse({
        value: lvl,
        label: formatThinkingLevelLabel(lvl),
      }),
    );

  if (supportedThinkingLevels.length === 0 && raw.supportsAdaptiveThinking === true) {
    supportedThinkingLevels.push(
      harnessThinkingOptionSchema.parse({ value: "adaptive", label: "Adaptive" }),
    );
  }

  const defaultThinkingLevel =
    supportedThinkingLevels.find((lvl) => lvl.value === "high")?.value ??
    supportedThinkingLevels.find((lvl) => lvl.value === "medium")?.value ??
    supportedThinkingLevels[0]?.value;

  return harnessModelInfoSchema.parse({
    id,
    name: raw.displayName?.trim() || id,
    ...(typeof raw.description === "string" && raw.description.length > 0
      ? { description: raw.description }
      : {}),
    isDefault: index === 0,
    supportedThinkingLevels,
    ...(defaultThinkingLevel !== undefined ? { defaultThinkingLevel } : {}),
    ...(raw.supportsAdaptiveThinking !== undefined
      ? { supportsAdaptiveThinking: raw.supportsAdaptiveThinking }
      : {}),
  });
}

/**
 * Native Claude Code HarnessAdapter powered by `@anthropic-ai/claude-agent-sdk`
 * using streaming input mode so a single session keeps one live CLI subprocess
 * across turns, supports `Query.interrupt()` & `Query.setPermissionMode()`,
 * unloads cleanly on idle timeout, and transparently resumes on the next prompt.
 */
export class ClaudeHarnessAdapter implements HarnessAdapter {
  readonly harnessId: HarnessId;

  private readonly queryFn: ClaudeQueryFn;
  private readonly getEnv: () => NodeJS.ProcessEnv;
  private readonly model?: string;
  private readonly defaultCliPath?: string;
  private cliPath?: string;
  private readonly promptTimeoutMs: number;
  private readonly listSkillsFn?: (cwd: string) => Promise<readonly HarnessSkillEntry[]>;

  private readonly sessions = new Map<string, ActiveClaudeSession>();

  constructor(options: ClaudeHarnessAdapterOptions = {}) {
    this.harnessId = options.harnessId ?? "claude";
    this.queryFn = options.queryFn ?? defaultClaudeQuery;
    this.getEnv = options.getEnv ?? (() => ({ ...process.env }));
    if (options.model !== undefined) {
      this.model = options.model;
    }
    if (options.cliPath !== undefined) {
      this.defaultCliPath = options.cliPath;
      this.cliPath = options.cliPath;
    }
    if (options.listSkills !== undefined) {
      this.listSkillsFn = options.listSkills;
    }
    this.promptTimeoutMs = options.promptTimeoutMs ?? 0;
  }

  configureRuntime(config: HarnessRuntimeConfigOverride): void {
    const nextPath = config.cliPath ?? this.defaultCliPath;
    if (nextPath !== undefined) {
      this.cliPath = nextPath;
    } else {
      delete this.cliPath;
    }
  }

  getDefaultCapabilities(): HarnessCapabilities {
    return createDefaultClaudeCapabilities();
  }

  async probe(options?: HarnessProbeOptions): Promise<HarnessProbeResult> {
    const env = this.getEnv();
    const timeoutMs = options?.timeoutMs ?? 12_000;
    const capabilities = this.getDefaultCapabilities();

    let resolvedCliPath: string | undefined;
    if (this.cliPath !== undefined) {
      resolvedCliPath = resolveExecutablePath(this.cliPath, env);
      if (resolvedCliPath === undefined) {
        return {
          status: "not_installed",
          statusMessage: `Configured Claude Code executable "${this.cliPath}" was not found`,
          installHint: "npm install -g @anthropic-ai/claude-code",
          models: [],
          capabilities,
        };
      }
    } else if (this.queryFn === defaultClaudeQuery) {
      resolvedCliPath = resolveExecutablePath("claude", env);
      if (resolvedCliPath === undefined) {
        return {
          status: "not_installed",
          statusMessage: 'Executable "claude" was not found in PATH',
          installHint: "npm install -g @anthropic-ai/claude-code",
          models: [],
          capabilities,
        };
      }
    }

    const inputQueue = new AsyncPushQueue<SDKUserMessage>();
    const abortController = new AbortController();
    let stderrTail = "";
    let sdkQuery: ClaudeSdkQuery | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;

    try {
      const sdkOptions: ClaudeSdkOptions = {
        cwd: options?.cwd ?? tmpdir(),
        env,
        persistSession: false,
        abortController,
        ...(this.cliPath !== undefined ? { pathToClaudeCodeExecutable: this.cliPath } : {}),
        stderr: (chunk: string) => {
          stderrTail += chunk;
          if (stderrTail.length > MAX_STDERR_TAIL_BYTES) {
            stderrTail = stderrTail.slice(-MAX_STDERR_TAIL_BYTES);
          }
        },
      };

      sdkQuery = this.queryFn({
        prompt: inputQueue,
        options: sdkOptions,
      });

      const rawModels = await Promise.race([
        sdkQuery.supportedModels(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(new Error(`Claude Code model probe timed out after ${timeoutMs}ms`));
          }, timeoutMs);
          timer.unref();
        }),
      ]);

      const models: HarnessModelInfo[] = [];
      for (let i = 0; i < rawModels.length; i += 1) {
        const entry = rawModels[i];
        if (entry === undefined) {
          continue;
        }
        const normalized = normalizeClaudeModelInfo(entry, i);
        if (normalized !== null) {
          models.push(normalized);
        }
      }

      const defaultEntry = models.find((m) => m.isDefault) ?? models[0];
      return {
        status: "ready",
        ...(resolvedCliPath !== undefined ? { resolvedCliPath } : {}),
        models,
        ...(defaultEntry !== undefined ? { detectedDefaultModel: defaultEntry.id } : {}),
        ...(defaultEntry?.defaultThinkingLevel !== undefined
          ? { detectedDefaultThinkingLevel: defaultEntry.defaultThinkingLevel }
          : {}),
        capabilities,
      };
    } catch (err) {
      const rawMessage = err instanceof Error ? err.message : String(err);
      const combined =
        stderrTail.trim().length > 0 ? `${rawMessage} (${stderrTail.trim()})` : rawMessage;
      if (/ENOENT|not found|cannot find/i.test(combined)) {
        return {
          status: "not_installed",
          statusMessage: combined,
          installHint: "npm install -g @anthropic-ai/claude-code",
          ...(resolvedCliPath !== undefined ? { resolvedCliPath } : {}),
          models: [],
          capabilities,
        };
      }
      if (isAuthErrorMessage(combined)) {
        return {
          status: "not_authenticated",
          statusMessage: combined,
          installHint: "claude login",
          ...(resolvedCliPath !== undefined ? { resolvedCliPath } : {}),
          models: [],
          capabilities,
        };
      }
      return {
        status: "error",
        statusMessage: combined,
        ...(resolvedCliPath !== undefined ? { resolvedCliPath } : {}),
        models: [],
        capabilities,
      };
    } finally {
      if (timer !== null) {
        clearTimeout(timer);
      }
      inputQueue.close();
      try {
        sdkQuery?.close();
      } catch {
        // ignore close errors during probe cleanup
      }
      abortController.abort(new Error("Claude probe finished"));
    }
  }

  isSessionLoaded(sessionId: string): boolean {
    return this.sessions.get(sessionId)?.alive ?? false;
  }

  async createSession(input: HarnessCreateSessionInput): Promise<HarnessSessionHandle> {
    return this.openSession(input, randomUUID(), false);
  }

  async resumeSession(input: HarnessResumeSessionInput): Promise<HarnessSessionHandle> {
    return this.openSession(input, input.harnessSessionId, true);
  }

  async updateSessionConfig(
    input: HarnessUpdateSessionConfigInput,
  ): Promise<HarnessSessionModelConfigState> {
    const session = this.sessions.get(input.sessionId);
    if (session === undefined || !session.alive) {
      throw new Error(`Claude session "${input.sessionId}" is not loaded`);
    }
    await this.applySessionModelAndThinking(session, input.model, input.thinkingLevel);
    return {
      ...(session.model !== undefined ? { model: session.model } : {}),
      ...(session.thinkingLevel !== undefined ? { thinkingLevel: session.thinkingLevel } : {}),
    };
  }

  private async applySessionModelAndThinking(
    session: ActiveClaudeSession,
    model?: string,
    thinkingLevel?: string | null,
  ): Promise<void> {
    if (model !== undefined && model.length > 0 && model !== session.model) {
      await session.sdkQuery.setModel(model);
      session.model = model;
    }

    if (thinkingLevel === null) {
      if (session.thinkingLevel !== undefined) {
        await session.sdkQuery.applyFlagSettings({ effortLevel: null });
        delete session.thinkingLevel;
      }
      return;
    }

    if (
      thinkingLevel !== undefined &&
      thinkingLevel.length > 0 &&
      thinkingLevel !== session.thinkingLevel
    ) {
      const normalized = thinkingLevel.trim().toLowerCase();
      if (isClaudeEffortLevel(normalized)) {
        await session.sdkQuery.applyFlagSettings({ effortLevel: normalized });
        session.thinkingLevel = normalized;
      } else if (isDisabledThinkingLevel(normalized)) {
        await session.sdkQuery.applyFlagSettings({ effortLevel: null });
        session.thinkingLevel = normalized;
      } else if (normalized === "adaptive") {
        await session.sdkQuery.applyFlagSettings({ effortLevel: null });
        session.thinkingLevel = normalized;
      }
    }
  }

  async prompt(
    input: HarnessPromptInput,
    callbacks: HarnessPromptCallbacks,
  ): Promise<HarnessPromptResult> {
    let session = this.sessions.get(input.sessionId);
    if (session === undefined || !session.alive) {
      throw new Error(`Claude session "${input.sessionId}" is not loaded`);
    }

    const nextPolicy = deriveClaudePermissionPolicy(input.runtimeMode, input.interactionMode);
    const needsBypassUpgrade =
      nextPolicy.allowDangerouslySkipPermissions && !session.appliedAllowDangerouslySkipPermissions;
    const needsModeChange = nextPolicy.permissionMode !== session.appliedPermissionMode;

    if (needsBypassUpgrade) {
      // Cannot dynamically enable allowDangerouslySkipPermissions on an already-spawned CLI
      session = await this.recycleSessionWithPolicy(
        session,
        input.runtimeMode,
        input.interactionMode,
      );
    } else if (needsModeChange) {
      let applied = false;
      try {
        const response = await session.sdkQuery.setPermissionMode(nextPolicy.permissionMode);
        const effectiveMode = response?.mode;
        if (effectiveMode === undefined || effectiveMode === nextPolicy.permissionMode) {
          session.appliedPermissionMode = nextPolicy.permissionMode;
          applied = true;
        }
      } catch {
        // Refused or unsupported by underlying CLI; recycle via resume to enforce policy strictly
      }
      if (!applied) {
        session = await this.recycleSessionWithPolicy(
          session,
          input.runtimeMode,
          input.interactionMode,
        );
      }
    }

    session.runtimeMode = input.runtimeMode;
    session.interactionMode = input.interactionMode;
    if (
      (input.model !== undefined && input.model !== session.model) ||
      (input.thinkingLevel !== undefined && input.thinkingLevel !== session.thinkingLevel)
    ) {
      await this.applySessionModelAndThinking(session, input.model, input.thinkingLevel);
    }

    let turn!: ActiveClaudeTurn;
    const turnPromise = new Promise<HarnessPromptResult>((resolve, reject) => {
      turn = {
        callbacks,
        emittedToolCalls: new Set(),
        activeToolBlocks: new Map(),
        streamedTextInCurrentMessage: false,
        streamedThinkingInCurrentMessage: false,
        emittedAnyText: false,
        cancelRequested: false,
        settled: false,
        resolve,
        reject,
      };
    });
    session.activeTurn = turn;

    let promptTimer: ReturnType<typeof setTimeout> | null = null;
    if (this.promptTimeoutMs > 0) {
      promptTimer = setTimeout(() => {
        if (!turn.settled) {
          turn.settled = true;
          turn.reject(new Error(`Claude turn timed out after ${this.promptTimeoutMs}ms`));
        }
      }, this.promptTimeoutMs);
      promptTimer.unref();
    }

    let effectivePrompt = input.prompt;
    if (this.listSkillsFn !== undefined && effectivePrompt.includes("$")) {
      try {
        const skills = await this.listSkillsFn(session.cwd);
        effectivePrompt = translateClaudeSkillPrompt(effectivePrompt, skills);
      } catch {
        // Best-effort skill translation; fall back to raw prompt on discovery failure
      }
    }

    const attachmentNotes = (input.attachments ?? []).map(formatAttachmentFallbackNote);
    const combinedPrompt = [effectivePrompt, ...attachmentNotes]
      .filter((s) => s.length > 0)
      .join("\n\n");

    const userMessage: SDKUserMessage = {
      type: "user",
      message: {
        role: "user",
        content: combinedPrompt,
      },
      parent_tool_use_id: null,
      session_id: session.harnessSessionId,
    };

    try {
      session.inputQueue.push(userMessage);
      return await turnPromise;
    } finally {
      if (promptTimer !== null) {
        clearTimeout(promptTimer);
      }
      if (session.activeTurn === turn) {
        session.activeTurn = null;
      }
    }
  }

  async cancel(sessionId: string, _harnessSessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (session === undefined || !session.alive) {
      return;
    }
    if (session.activeTurn !== null) {
      session.activeTurn.cancelRequested = true;
    }
    try {
      await session.sdkQuery.interrupt();
    } catch {
      // Best-effort interrupt if turn already finished or process exited
    }
  }

  async unloadSession(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (session === undefined) {
      return;
    }
    session.unloaded = true;
    session.alive = false;
    this.sessions.delete(sessionId);

    if (session.activeTurn !== null && !session.activeTurn.settled) {
      session.activeTurn.settled = true;
      session.activeTurn.reject(new Error("Claude session unloaded"));
    }
    session.activeTurn = null;
    session.inputQueue.close();
    try {
      session.sdkQuery.close();
    } catch {
      // ignore close errors during unload
    }
    session.abortController.abort(new Error("Claude session unloaded"));
  }

  async dispose(): Promise<void> {
    const sessionIds = [...this.sessions.keys()];
    await Promise.allSettled(sessionIds.map((id) => this.unloadSession(id)));
  }

  private async recycleSessionWithPolicy(
    session: ActiveClaudeSession,
    runtimeMode: RuntimeMode,
    interactionMode: InteractionMode,
  ): Promise<ActiveClaudeSession> {
    await this.openSession(
      {
        sessionId: session.sessionId,
        cwd: session.cwd,
        runtimeMode,
        interactionMode,
        ...(session.model !== undefined ? { model: session.model } : {}),
        ...(session.thinkingLevel !== undefined ? { thinkingLevel: session.thinkingLevel } : {}),
        ...(session.onProcessExit !== undefined ? { onProcessExit: session.onProcessExit } : {}),
        ...(session.sessionPermissionHandler !== undefined
          ? { onPermissionRequest: session.sessionPermissionHandler }
          : {}),
      },
      session.harnessSessionId,
      true,
    );
    const reopened = this.sessions.get(session.sessionId);
    if (reopened === undefined || !reopened.alive) {
      throw new Error(
        `Failed to reopen Claude session "${session.sessionId}" with updated permission policy`,
      );
    }
    return reopened;
  }

  private async openSession(
    input: {
      readonly sessionId: string;
      readonly cwd: string;
      readonly runtimeMode: RuntimeMode;
      readonly interactionMode: InteractionMode;
      readonly model?: string;
      readonly thinkingLevel?: string;
      readonly onProcessExit?: (error: Error) => void;
      readonly onPermissionRequest?: HarnessPermissionHandler;
    },
    harnessSessionId: string,
    isResume: boolean,
  ): Promise<HarnessSessionHandle> {
    await this.unloadSession(input.sessionId);

    const capabilities = createDefaultClaudeCapabilities();
    const policy = deriveClaudePermissionPolicy(input.runtimeMode, input.interactionMode);
    const inputQueue = new AsyncPushQueue<SDKUserMessage>();
    const abortController = new AbortController();

    let stderrTail = "";
    const appendStderr = (chunk: string) => {
      stderrTail += chunk;
      if (stderrTail.length > MAX_STDERR_TAIL_BYTES) {
        stderrTail = stderrTail.slice(-MAX_STDERR_TAIL_BYTES);
      }
    };

    let sessionRef: ActiveClaudeSession | null = null;

    const canUseTool: CanUseTool = async (toolName, toolInput, toolOptions) => {
      const current = sessionRef;
      const handler =
        current?.activeTurn?.callbacks.onPermissionRequest ?? current?.sessionPermissionHandler;
      if (current === null || handler === undefined) {
        return {
          behavior: "deny",
          message: "No permission handler registered",
          ...(toolOptions.toolUseID !== undefined ? { toolUseID: toolOptions.toolUseID } : {}),
        };
      }

      const toolCallId = toolOptions.toolUseID ?? `claude-perm-${randomUUID()}`;
      const toolCall: ToolCallSummary = toolCallSummarySchema.parse({
        toolCallId,
        title: formatClaudeToolTitle(toolName, toolInput),
        kind: inferClaudeToolKind(toolName),
        status: "pending",
        rawInput: toJsonValue(toolInput) ?? {},
      });

      const messageParts: string[] = [];
      if (typeof toolOptions.description === "string" && toolOptions.description.length > 0) {
        messageParts.push(toolOptions.description);
      } else if (
        typeof toolOptions.decisionReason === "string" &&
        toolOptions.decisionReason.length > 0
      ) {
        messageParts.push(toolOptions.decisionReason);
      }
      if (typeof toolOptions.blockedPath === "string" && toolOptions.blockedPath.length > 0) {
        messageParts.push(`Path: ${toolOptions.blockedPath}`);
      }

      const request: HarnessPermissionRequest = {
        harnessSessionId: current.harnessSessionId,
        kind: "permission",
        title: toolOptions.title ?? toolOptions.displayName ?? `Allow ${toolName}`,
        ...(messageParts.length > 0 ? { message: messageParts.join(" — ") } : {}),
        toolCall,
        options: buildStandardApprovalOptions(),
      };

      const signal = toolOptions.signal;
      if (signal.aborted || current.activeTurn?.cancelRequested === true) {
        return {
          behavior: "deny",
          message: "Permission request cancelled",
          interrupt: true,
          ...(toolOptions.toolUseID !== undefined ? { toolUseID: toolOptions.toolUseID } : {}),
        };
      }

      let onAbort: (() => void) | undefined;
      const decision = await new Promise<HarnessPermissionDecision>((resolve, reject) => {
        let settled = false;
        onAbort = () => {
          if (!settled) {
            settled = true;
            resolve({ outcome: "cancelled" });
          }
        };
        signal.addEventListener("abort", onAbort, { once: true });

        handler(request).then(
          (res) => {
            if (!settled) {
              settled = true;
              resolve(res);
            }
          },
          (err) => {
            if (!settled) {
              settled = true;
              reject(err);
            }
          },
        );
      }).finally(() => {
        if (onAbort !== undefined) {
          signal.removeEventListener("abort", onAbort);
        }
      });

      return mapDecisionToClaudePermissionResult(
        decision,
        toolInput,
        toolOptions.suggestions,
        toolOptions.toolUseID,
      );
    };

    const effectiveModel = input.model ?? this.model;
    const thinkingOpts = deriveClaudeThinkingOptions(input.thinkingLevel);

    const sdkOptions: ClaudeSdkOptions = {
      cwd: input.cwd,
      env: this.getEnv(),
      includePartialMessages: true,
      persistSession: true,
      permissionMode: policy.permissionMode,
      ...(policy.allowDangerouslySkipPermissions ? { allowDangerouslySkipPermissions: true } : {}),
      ...(effectiveModel !== undefined ? { model: effectiveModel } : {}),
      ...(thinkingOpts.thinking !== undefined ? { thinking: thinkingOpts.thinking } : {}),
      ...(thinkingOpts.effort !== undefined ? { effort: thinkingOpts.effort } : {}),
      ...(this.cliPath !== undefined ? { pathToClaudeCodeExecutable: this.cliPath } : {}),
      canUseTool,
      abortController,
      stderr: appendStderr,
      ...(isResume ? { resume: harnessSessionId } : { sessionId: harnessSessionId }),
    };

    const sdkQuery = this.queryFn({
      prompt: inputQueue,
      options: sdkOptions,
    });

    const session: ActiveClaudeSession = {
      sessionId: input.sessionId,
      harnessSessionId,
      cwd: input.cwd,
      runtimeMode: input.runtimeMode,
      interactionMode: input.interactionMode,
      ...(effectiveModel !== undefined ? { model: effectiveModel } : {}),
      ...(input.thinkingLevel !== undefined ? { thinkingLevel: input.thinkingLevel } : {}),
      appliedPermissionMode: policy.permissionMode,
      appliedAllowDangerouslySkipPermissions: policy.allowDangerouslySkipPermissions,
      capabilities,
      inputQueue,
      sdkQuery,
      abortController,
      getStderrTail: () => stderrTail,
      alive: true,
      unloaded: false,
      activeTurn: null,
      ...(input.onPermissionRequest !== undefined
        ? { sessionPermissionHandler: input.onPermissionRequest }
        : {}),
      ...(input.onProcessExit !== undefined ? { onProcessExit: input.onProcessExit } : {}),
    };
    sessionRef = session;
    this.sessions.set(input.sessionId, session);

    void this.consumeSessionStream(session);

    return {
      harnessId: this.harnessId,
      harnessSessionId,
      capabilities,
      ...(effectiveModel !== undefined ? { model: effectiveModel } : {}),
      ...(input.thinkingLevel !== undefined ? { thinkingLevel: input.thinkingLevel } : {}),
    };
  }

  private async consumeSessionStream(session: ActiveClaudeSession): Promise<void> {
    try {
      for await (const msg of session.sdkQuery) {
        if (session.unloaded) {
          return;
        }
        this.handleSdkMessage(session, msg);
      }

      if (session.unloaded) {
        return;
      }

      // Stream closed unexpectedly while session was still loaded
      const stderrTail = session.getStderrTail();
      const crashErr = new HarnessProcessCrashError(
        `Claude Code SDK stream ended unexpectedly${stderrTail ? `: ${stderrTail.trim()}` : ""}`,
        null,
        null,
        stderrTail,
      );
      this.handleUnexpectedExit(session, crashErr);
    } catch (err) {
      if (session.unloaded) {
        return;
      }
      const stderrTail = session.getStderrTail();
      const crashErr =
        err instanceof HarnessProcessCrashError
          ? err
          : new HarnessProcessCrashError(
              err instanceof Error
                ? `Claude Code process exited unexpectedly: ${err.message}`
                : `Claude Code process exited unexpectedly: ${String(err)}`,
              null,
              null,
              stderrTail,
            );
      this.handleUnexpectedExit(session, crashErr);
    }
  }

  private handleUnexpectedExit(
    session: ActiveClaudeSession,
    crashErr: HarnessProcessCrashError,
  ): void {
    const current = this.sessions.get(session.sessionId);
    if (current !== session) {
      return;
    }
    session.alive = false;
    this.sessions.delete(session.sessionId);
    session.inputQueue.close();

    if (session.activeTurn !== null && !session.activeTurn.settled) {
      session.activeTurn.settled = true;
      session.activeTurn.reject(crashErr);
    }
    session.activeTurn = null;
    session.onProcessExit?.(crashErr);
  }

  private handleSdkMessage(session: ActiveClaudeSession, msg: SDKMessage): void {
    if (msg.type === "system") {
      if (
        msg.subtype === "init" &&
        typeof msg.session_id === "string" &&
        msg.session_id.length > 0
      ) {
        session.harnessSessionId = msg.session_id;
      }
      return;
    }

    const turn = session.activeTurn;
    if (turn === null || turn.settled) {
      return;
    }

    if (msg.type === "stream_event") {
      if (msg.parent_tool_use_id !== null) {
        return;
      }
      const ev = asRecord(msg.event);
      if (ev === null) {
        return;
      }

      if (ev.type === "message_start") {
        turn.streamedTextInCurrentMessage = false;
        turn.streamedThinkingInCurrentMessage = false;
        turn.activeToolBlocks.clear();
        return;
      }

      if (ev.type === "content_block_start") {
        const index = typeof ev.index === "number" ? ev.index : -1;
        const block = asRecord(ev.content_block);
        if (block !== null && block.type === "tool_use") {
          const toolCallId =
            typeof block.id === "string" && block.id.length > 0 ? block.id : `claude-tool-${index}`;
          const name = typeof block.name === "string" ? block.name : "Tool";
          if (index >= 0) {
            turn.activeToolBlocks.set(index, { toolCallId, name, inputJson: "" });
          }
          if (!turn.emittedToolCalls.has(toolCallId)) {
            turn.emittedToolCalls.add(toolCallId);
            turn.callbacks.onToolCall(
              toolCallSummarySchema.parse({
                toolCallId,
                title: name,
                kind: inferClaudeToolKind(name),
                status: "in_progress",
              }),
            );
          }
        }
        return;
      }

      if (ev.type === "content_block_delta") {
        const delta = asRecord(ev.delta);
        if (delta === null) {
          return;
        }
        if (
          delta.type === "text_delta" &&
          typeof delta.text === "string" &&
          delta.text.length > 0
        ) {
          turn.streamedTextInCurrentMessage = true;
          turn.emittedAnyText = true;
          turn.callbacks.onTextDelta(delta.text);
          return;
        }
        if (
          delta.type === "thinking_delta" &&
          typeof delta.thinking === "string" &&
          delta.thinking.length > 0
        ) {
          turn.streamedThinkingInCurrentMessage = true;
          turn.callbacks.onThinkingDelta(delta.thinking);
          return;
        }
        if (delta.type === "input_json_delta" && typeof delta.partial_json === "string") {
          const index = typeof ev.index === "number" ? ev.index : -1;
          const blockState = turn.activeToolBlocks.get(index);
          if (blockState !== undefined) {
            blockState.inputJson += delta.partial_json;
          }
        }
        return;
      }

      if (ev.type === "content_block_stop") {
        const index = typeof ev.index === "number" ? ev.index : -1;
        const blockState = turn.activeToolBlocks.get(index);
        if (blockState !== undefined) {
          turn.activeToolBlocks.delete(index);
          if (blockState.inputJson.length > 0) {
            try {
              const parsed = JSON.parse(blockState.inputJson) as unknown;
              const inputRec = asRecord(parsed);
              const jsonInput = toJsonValue(parsed);
              turn.callbacks.onToolCallUpdate({
                toolCallId: blockState.toolCallId,
                title: formatClaudeToolTitle(blockState.name, inputRec),
                ...(jsonInput !== undefined ? { rawInput: jsonInput } : {}),
              });
            } catch {
              // Full tool_use block will follow in assistant message
            }
          }
        }
        return;
      }

      return;
    }

    if (msg.type === "assistant") {
      if (msg.parent_tool_use_id !== null) {
        return;
      }
      const messageObj = asRecord(msg.message);
      const content = messageObj?.content;
      if (!Array.isArray(content)) {
        return;
      }

      const hadStreamedText = turn.streamedTextInCurrentMessage;
      const hadStreamedThinking = turn.streamedThinkingInCurrentMessage;
      let emittedTextInMessage = false;
      let emittedThinkingInMessage = false;

      for (const rawBlock of content) {
        const block = asRecord(rawBlock);
        if (block === null) {
          continue;
        }
        if (block.type === "text" && typeof block.text === "string" && block.text.length > 0) {
          if (!hadStreamedText) {
            emittedTextInMessage = true;
            turn.emittedAnyText = true;
            turn.callbacks.onTextDelta(block.text);
          }
        } else if (
          block.type === "thinking" &&
          typeof block.thinking === "string" &&
          block.thinking.length > 0
        ) {
          if (!hadStreamedThinking) {
            emittedThinkingInMessage = true;
            turn.callbacks.onThinkingDelta(block.thinking);
          }
        } else if (block.type === "tool_use") {
          const toolCallId =
            typeof block.id === "string" && block.id.length > 0
              ? block.id
              : `claude-tool-${randomUUID()}`;
          const name = typeof block.name === "string" ? block.name : "Tool";
          const inputRec = asRecord(block.input);
          const rawInput = toJsonValue(block.input);
          const title = formatClaudeToolTitle(name, inputRec);
          const kind = inferClaudeToolKind(name);

          if (!turn.emittedToolCalls.has(toolCallId)) {
            turn.emittedToolCalls.add(toolCallId);
            turn.callbacks.onToolCall(
              toolCallSummarySchema.parse({
                toolCallId,
                title,
                kind,
                status: "in_progress",
                ...(rawInput !== undefined ? { rawInput } : {}),
              }),
            );
          } else {
            turn.callbacks.onToolCallUpdate({
              toolCallId,
              title,
              kind,
              ...(rawInput !== undefined ? { rawInput } : {}),
            });
          }
        }
      }

      if (emittedTextInMessage) {
        turn.streamedTextInCurrentMessage = true;
      }
      if (emittedThinkingInMessage) {
        turn.streamedThinkingInCurrentMessage = true;
      }
      return;
    }

    if (msg.type === "user") {
      const messageObj = asRecord(msg.message);
      const content = messageObj?.content;
      if (!Array.isArray(content)) {
        return;
      }
      for (const rawBlock of content) {
        const block = asRecord(rawBlock);
        if (block === null || block.type !== "tool_result") {
          continue;
        }
        const toolCallId =
          typeof block.tool_use_id === "string" && block.tool_use_id.length > 0
            ? block.tool_use_id
            : null;
        if (toolCallId === null) {
          continue;
        }
        const status: ToolCallStatus = block.is_error === true ? "failed" : "completed";
        const rawOutput =
          msg.tool_use_result !== undefined
            ? toJsonValue(msg.tool_use_result)
            : toJsonValue(block.content);
        turn.callbacks.onToolCallUpdate({
          toolCallId,
          status,
          ...(rawOutput !== undefined ? { rawOutput } : {}),
        });
      }
      return;
    }

    if (msg.type === "result") {
      const tokenUsage = extractTokenUsageFromResult(msg);
      if (tokenUsage !== undefined) {
        turn.callbacks.onTelemetryUpdate?.({ tokenUsage });
      }

      turn.settled = true;
      session.activeTurn = null;

      const rawResult = toJsonValue(msg);

      if (turn.cancelRequested || msg.stop_reason === "interrupted") {
        turn.resolve({
          stopReason: "cancelled",
          ...(rawResult !== undefined ? { rawResult } : {}),
        });
        return;
      }

      if (msg.is_error || msg.subtype !== "success") {
        const errorText =
          msg.subtype !== "success" && Array.isArray(msg.errors)
            ? msg.errors.join("; ")
            : msg.subtype === "success" && msg.result.length > 0
              ? msg.result
              : `Claude turn failed (${msg.subtype})`;
        turn.reject(new Error(errorText || "Claude turn failed"));
        return;
      }

      if (!turn.emittedAnyText && msg.result.length > 0) {
        turn.callbacks.onTextDelta(msg.result);
      }

      turn.resolve({
        stopReason: msg.stop_reason ?? "end_turn",
        ...(rawResult !== undefined ? { rawResult } : {}),
      });
    }
  }
}
