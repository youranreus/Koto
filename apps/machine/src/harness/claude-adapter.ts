import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import {
  type CanUseTool,
  type AccountInfo as ClaudeSdkAccountInfo,
  type EffortLevel as ClaudeSdkEffortLevel,
  type ModelInfo as ClaudeSdkModelInfo,
  type Options as ClaudeSdkOptions,
  type PermissionMode as ClaudeSdkPermissionMode,
  type PermissionResult as ClaudeSdkPermissionResult,
  type Query as ClaudeSdkQuery,
  type ThinkingConfig as ClaudeSdkThinkingConfig,
  query as defaultClaudeQuery,
  forkSession,
  type SDKMessage,
  type SDKResultError,
  type SDKResultSuccess,
  type SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import type { SubscriptionWindow } from "@koto/protocol";
import {
  type HarnessAccountInfo,
  type HarnessCapabilities,
  type HarnessId,
  type HarnessModelInfo,
  type HarnessSkillEntry,
  harnessCapabilitiesSchema,
  harnessModelInfoSchema,
  harnessThinkingOptionSchema,
  type InteractionMode,
  type JsonValue,
  questionTitles,
  type RuntimeMode,
  type SessionPlanStep,
  type SessionTokenUsage,
  sessionPlanStepSchema,
  type ToolCallStatus,
  type ToolCallSummary,
  toolCallSummarySchema,
} from "@koto/protocol";
import { isLocalTool } from "../mcp/catalog.ts";
import { questionsFrom } from "../questions.ts";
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
  HarnessUnresumableContextError,
  type HarnessUpdateSessionConfigInput,
} from "./adapter.ts";
import { GenerationSampler } from "./generation-speed.ts";
import { stdio, summarizeQueries, waitForDiscovery, withTools } from "./koto-mcp.ts";
import {
  type ConfirmedRuntimeContext,
  canAttachRuntime,
  prepareRuntimeParts,
  reportRuntimeContext,
} from "./runtime-context.ts";
import {
  asRecord,
  buildStandardApprovalOptions,
  EMBEDDED_ATTACHMENT_BUDGET,
  formatAttachmentFallbackNote,
  formatThinkingLevelLabel,
  isAuthErrorMessage,
  isDisabledThinkingLevel,
  mergeRuntimeEnv,
  promptParts,
  resolveExecutablePath,
  skillTranslator,
} from "./shared.ts";
import { resetTime } from "./subscription-usage.ts";
import { buildUnifiedDiffFromTexts, formatStructuredPatchHunks } from "./unified-diff.ts";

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

function taskResult(
  tasks: Map<string, SessionPlanStep>,
  name: string,
  input: unknown,
  result: unknown,
): SessionPlanStep[] | undefined {
  const output = asRecord(result);
  const args = asRecord(input);
  if (output?.success === false) return;
  if (name === "TaskList") {
    if (!Array.isArray(output?.tasks)) return;
    const next = new Map<string, SessionPlanStep>();
    for (const item of output.tasks) {
      const task = asRecord(item);
      const parsed = sessionPlanStepSchema.safeParse({
        id: task?.id,
        step: task?.subject,
        status: task?.status,
      });
      if (!parsed.success || !parsed.data.id) return;
      next.set(parsed.data.id, parsed.data);
    }
    tasks.clear();
    for (const [id, step] of next) tasks.set(id, step);
  } else if (name === "TaskCreate") {
    const task = asRecord(output?.task);
    const parsed = sessionPlanStepSchema.safeParse({
      id: task?.id,
      step: task?.subject ?? args?.subject,
      status: task?.status ?? "pending",
    });
    if (!parsed.success || !parsed.data.id) return;
    tasks.set(parsed.data.id, parsed.data);
  } else if (name === "TaskUpdate") {
    const id = output?.taskId ?? args?.taskId;
    if (typeof id !== "string" || !tasks.has(id) || output?.success !== true) return;
    const status = asRecord(output.statusChange)?.to ?? args?.status;
    if (status === "deleted") tasks.delete(id);
    else {
      const old = tasks.get(id);
      const parsed = sessionPlanStepSchema.safeParse({
        id,
        step: args?.subject ?? old?.step,
        status: status ?? old?.status,
      });
      if (!parsed.success) return;
      tasks.set(id, parsed.data);
    }
  } else return;
  return [...tasks.values()];
}

interface ActiveClaudeTurn {
  readonly generation: GenerationSampler | undefined;
  lastInputTokens?: number;
  readonly tasks: Map<string, SessionPlanStep>;
  readonly planInputs: Map<string, unknown>;
  compacted?: boolean;
  readonly callbacks: HarnessPromptCallbacks;
  readonly emittedToolCalls: Set<string>;
  readonly activeToolBlocks: Map<number, StreamToolBlockState>;
  readonly toolNames: Map<string, string>;
  readonly declinedToolIds: Set<string>;
  messageId: string;
  streamText: string;
  streamThinking: string;
  finalizedMessages: Set<string>;
  emittedAnyText: boolean;
  cancelRequested: boolean;
  settled: boolean;
  readonly resolve: (result: HarnessPromptResult) => void;
  readonly reject: (err: Error) => void;
}

interface ActiveClaudeSession {
  readonly children: Map<string, { parent: string; sink: HarnessPromptCallbacks["onChildEvent"] }>;
  childSink?: HarnessPromptCallbacks["onChildEvent"];
  mcpAlias: string;
  retriedMcp?: boolean;
  kotoMcp?: NonNullable<HarnessCreateSessionInput["kotoMcp"]>;
  readonly stableContext?: string;
  sentContext?: ConfirmedRuntimeContext;
  readonly sessionId: string;
  harnessSessionId: string;
  readonly expectedResumedSessionId?: string;
  readonly cwd: string;
  runtimeMode: RuntimeMode;
  interactionMode: InteractionMode;
  model?: string;
  appliedModel?: string;
  fastMode?: boolean;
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
 * - Plan snapshots come from successful native task results.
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
    planStream: true,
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

function parseClaudeMcpToolName(
  toolName: string,
): { readonly server: string; readonly tool: string } | null {
  const normalized = toolName.trim();
  if (!normalized.startsWith("mcp__")) {
    return null;
  }
  const rest = normalized.slice("mcp__".length);
  const sepIdx = rest.indexOf("__");
  if (sepIdx > 0 && sepIdx < rest.length - 2) {
    return { server: rest.slice(0, sepIdx), tool: rest.slice(sepIdx + 2) };
  }
  return { server: "mcp", tool: rest || normalized };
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
    case "PowerShell":
      return "execute";
    case "Edit":
    case "MultiEdit":
    case "Write":
    case "NotebookEdit":
      return "edit";
    case "Read":
      return "read";
    case "LS":
      return "ls";
    case "Glob":
    case "Grep":
    case "WebSearch":
      return "search";
    case "WebFetch":
      return "fetch";
    case "Agent":
    case "Task":
      return "task";
    default:
      return "tool";
  }
}

function formatClaudeToolTitle(toolName: string, input: Record<string, unknown> | null): string {
  const mcp = parseClaudeMcpToolName(toolName);
  if (mcp !== null) {
    return `${mcp.server}/${mcp.tool}`;
  }
  if (input !== null) {
    if (
      (toolName === "Bash" || toolName === "PowerShell") &&
      typeof input.command === "string" &&
      input.command.length > 0
    ) {
      return input.command;
    }
    if (
      (toolName === "Read" ||
        toolName === "Edit" ||
        toolName === "MultiEdit" ||
        toolName === "Write" ||
        toolName === "NotebookEdit") &&
      typeof (input.file_path ?? input.notebook_path ?? input.path) === "string"
    ) {
      const targetPath = String(input.file_path ?? input.notebook_path ?? input.path);
      if (targetPath.length > 0) {
        return `${toolName} ${targetPath}`;
      }
    }
    if (
      (toolName === "Grep" || toolName === "Glob") &&
      typeof input.pattern === "string" &&
      input.pattern.length > 0
    ) {
      return input.pattern;
    }
    if (toolName === "LS" && typeof input.path === "string" && input.path.length > 0) {
      return input.path;
    }
    if (toolName === "WebSearch" && typeof input.query === "string" && input.query.length > 0) {
      return input.query;
    }
    if (toolName === "WebFetch" && typeof input.url === "string" && input.url.length > 0) {
      return input.url;
    }
    if (toolName === "Agent" || toolName === "Task") {
      if (typeof input.description === "string" && input.description.trim().length > 0) {
        return input.description.trim();
      }
      if (typeof input.prompt === "string" && input.prompt.trim().length > 0) {
        return input.prompt.trim().slice(0, 96);
      }
    }
  }
  return toolName.length > 0 ? toolName : "Tool call";
}

function buildClaudeEditChanges(
  toolName: string,
  input: Record<string, unknown>,
): Array<Record<string, unknown>> | undefined {
  const targetPath =
    typeof input.file_path === "string" && input.file_path.length > 0
      ? input.file_path
      : typeof input.notebook_path === "string" && input.notebook_path.length > 0
        ? input.notebook_path
        : typeof input.path === "string" && input.path.length > 0
          ? input.path
          : undefined;
  if (!targetPath) return undefined;

  if (toolName === "Write") {
    const content = typeof input.content === "string" ? input.content : undefined;
    const diff = content !== undefined ? buildUnifiedDiffFromTexts(undefined, content) : undefined;
    return [
      {
        path: targetPath,
        kind: "add",
        ...(diff !== undefined ? { diff } : {}),
      },
    ];
  }

  if (toolName === "Edit") {
    const oldStr = typeof input.old_string === "string" ? input.old_string : undefined;
    const newStr = typeof input.new_string === "string" ? input.new_string : undefined;
    const diff = buildUnifiedDiffFromTexts(oldStr, newStr);
    return [
      {
        path: targetPath,
        kind: "update",
        ...(diff !== undefined ? { diff } : {}),
      },
    ];
  }

  if (toolName === "MultiEdit" && Array.isArray(input.edits)) {
    const diffs: string[] = [];
    for (const entry of input.edits) {
      const rec = asRecord(entry);
      if (!rec) continue;
      const d = buildUnifiedDiffFromTexts(
        typeof rec.old_string === "string" ? rec.old_string : undefined,
        typeof rec.new_string === "string" ? rec.new_string : undefined,
      );
      if (d) diffs.push(d.trimEnd());
    }
    return [
      {
        path: targetPath,
        kind: "update",
        ...(diffs.length > 0 ? { diff: `${diffs.join("\n")}\n` } : {}),
      },
    ];
  }

  return [{ path: targetPath, kind: "update" }];
}

function normalizeClaudeToolInput(toolName: string, rawInput: unknown): JsonValue | undefined {
  const input = asRecord(rawInput);
  if (input === null) {
    return toJsonValue(rawInput);
  }
  const mcp = parseClaudeMcpToolName(toolName);
  if (mcp !== null) {
    return {
      server: mcp.server,
      tool: mcp.tool,
      arguments: (toJsonValue(input) ?? {}) as JsonValue,
    };
  }
  const normalized: Record<string, unknown> = {
    ...(toJsonValue(input) as Record<string, unknown>),
  };
  if (
    toolName === "Edit" ||
    toolName === "MultiEdit" ||
    toolName === "Write" ||
    toolName === "NotebookEdit"
  ) {
    const changes = buildClaudeEditChanges(toolName, input);
    if (changes !== undefined) {
      normalized.changes = changes;
    }
    if (typeof input.file_path === "string" && !normalized.path) {
      normalized.path = input.file_path;
    }
  } else if (toolName === "WebFetch" && typeof input.url === "string") {
    normalized.query = input.url;
  } else if ((toolName === "Grep" || toolName === "Glob") && typeof input.pattern === "string") {
    normalized.query = input.pattern;
  } else if (toolName === "Agent" || toolName === "Task") {
    const prompt =
      typeof input.description === "string" && input.description.trim().length > 0
        ? input.description.trim()
        : typeof input.prompt === "string"
          ? input.prompt
          : undefined;
    if (prompt !== undefined) {
      normalized.prompt = prompt;
    }
  }
  return toJsonValue(normalized);
}

function extractTextFromClaudeContent(content: unknown): string | undefined {
  if (typeof content === "string") {
    return content;
  }
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const entry of content) {
      if (typeof entry === "string") {
        parts.push(entry);
        continue;
      }
      const rec = asRecord(entry);
      if (rec !== null && typeof rec.text === "string") {
        parts.push(rec.text);
      }
    }
    return parts.length > 0 ? parts.join("\n") : undefined;
  }
  const rec = asRecord(content);
  if (rec !== null && typeof rec.text === "string") {
    return rec.text;
  }
  return undefined;
}

function normalizeClaudeToolOutput(
  toolName: string | undefined,
  toolUseResult: unknown,
  blockContent: unknown,
  isError: boolean,
  wasDeclined: boolean,
): { readonly rawOutput?: JsonValue; readonly rawInputPatch?: JsonValue } {
  const out: Record<string, unknown> = {};
  let rawInputPatch: JsonValue | undefined;
  if (wasDeclined) {
    out.declined = true;
  }

  const resRec = asRecord(toolUseResult);
  const fallbackText = extractTextFromClaudeContent(blockContent);

  if (resRec !== null) {
    if (typeof resRec.durationMs === "number") {
      out.durationMs = resRec.durationMs;
    } else if (typeof resRec.totalDurationMs === "number") {
      out.durationMs = resRec.totalDurationMs;
    } else if (typeof resRec.durationSeconds === "number") {
      out.durationMs = Math.round(resRec.durationSeconds * 1000);
    }

    // Bash / shell output
    if (typeof resRec.stdout === "string" || typeof resRec.stderr === "string") {
      const stdout = typeof resRec.stdout === "string" ? resRec.stdout : "";
      const stderr = typeof resRec.stderr === "string" ? resRec.stderr : "";
      const combined = [stdout, stderr]
        .filter((s) => s.length > 0)
        .join(stdout.endsWith("\n") ? "" : "\n");
      if (combined.length > 0) out.output = combined;
      if (typeof resRec.exitCode === "number") out.exitCode = resRec.exitCode;
    }

    // File edit / write output with structuredPatch
    if (
      typeof resRec.filePath === "string" &&
      (Array.isArray(resRec.structuredPatch) || typeof resRec.gitDiff === "string")
    ) {
      const diff =
        formatStructuredPatchHunks(resRec.structuredPatch) ??
        (typeof resRec.gitDiff === "string" && resRec.gitDiff.length > 0
          ? resRec.gitDiff
          : undefined);
      const kind = resRec.type === "create" ? "add" : "update";
      const changes = [{ path: resRec.filePath, kind, ...(diff !== undefined ? { diff } : {}) }];
      out.path = resRec.filePath;
      out.changes = changes;
      rawInputPatch = { path: resRec.filePath, changes };
    }

    // File read output
    const fileObj = asRecord(resRec.file);
    if (fileObj !== null) {
      if (typeof fileObj.filePath === "string") out.path = fileObj.filePath;
      if (typeof fileObj.content === "string") out.output = fileObj.content;
    }

    // Glob / Grep output
    if (typeof resRec.content === "string" && out.output === undefined) {
      out.output = resRec.content;
    } else if (Array.isArray(resRec.filenames) && out.output === undefined) {
      const names = resRec.filenames.filter((f): f is string => typeof f === "string");
      if (names.length > 0) out.output = names.join("\n");
    }

    // Agent / Task output
    if (Array.isArray(resRec.content) && out.output === undefined) {
      const text = extractTextFromClaudeContent(resRec.content);
      if (text !== undefined) out.output = text;
    }

    // WebFetch / WebSearch / MCP structured result
    if (resRec.result !== undefined) {
      out.result = toJsonValue(resRec.result);
      if (typeof resRec.result === "string" && out.output === undefined) {
        out.output = resRec.result;
      }
    } else if (Array.isArray(resRec.results)) {
      out.result = toJsonValue(resRec.results);
      if (out.output === undefined) {
        const summary = resRec.results
          .map((item) => {
            const rec = asRecord(item);
            if (!rec) return typeof item === "string" ? item : "";
            const title = typeof rec.title === "string" ? rec.title : "";
            const url = typeof rec.url === "string" ? rec.url : "";
            return [title, url].filter(Boolean).join(" — ");
          })
          .filter(Boolean)
          .join("\n");
        if (summary.length > 0) out.output = summary;
      }
    }

    if (toolName?.startsWith("mcp__") && out.result === undefined) {
      out.result = toJsonValue(resRec);
    }
  } else if (toolUseResult !== undefined) {
    const text = extractTextFromClaudeContent(toolUseResult);
    if (text !== undefined) {
      out.output = text;
    } else {
      out.result = toJsonValue(toolUseResult);
    }
  }

  if (out.output === undefined && fallbackText !== undefined && fallbackText.length > 0) {
    out.output = fallbackText;
  }

  if (isError && !wasDeclined && out.error === undefined) {
    const errText =
      typeof out.output === "string" && out.output.length > 0
        ? out.output
        : (fallbackText ?? "Tool execution failed");
    out.error = errText;
  }

  const rawOutput = Object.keys(out).length > 0 ? toJsonValue(out) : undefined;
  return {
    ...(rawOutput !== undefined ? { rawOutput } : {}),
    ...(rawInputPatch !== undefined ? { rawInputPatch } : {}),
  };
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
    scope: "turn",
    ...(cacheCreate > 0 ? { cacheWriteTokens: Math.round(cacheCreate) } : {}),
    contextTokens: Math.round(totalInput),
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
    ...(raw.supportsFastMode ? { supportsFastMode: true } : {}),
    supportedThinkingLevels,
    ...(defaultThinkingLevel !== undefined ? { defaultThinkingLevel } : {}),
    ...(raw.supportsAdaptiveThinking !== undefined
      ? { supportsAdaptiveThinking: raw.supportsAdaptiveThinking }
      : {}),
  });
}

function formatClaudePlan(info: ClaudeSdkAccountInfo): string | undefined {
  if (typeof info.subscriptionType === "string" && info.subscriptionType.trim().length > 0) {
    const raw = info.subscriptionType.trim();
    switch (raw.toLowerCase()) {
      case "max":
        return "Claude Max";
      case "pro":
        return "Claude Pro";
      case "team":
        return "Claude Team";
      case "enterprise":
        return "Claude Enterprise";
      case "free":
        return "Claude Free";
      default:
        return raw;
    }
  }
  if (typeof info.apiKeySource === "string" && info.apiKeySource.trim().length > 0) {
    return `API Key (${info.apiKeySource.trim()})`;
  }
  return undefined;
}

function parseClaudeAccountInfo(
  info: ClaudeSdkAccountInfo | undefined,
): HarnessAccountInfo | undefined {
  if (info === undefined || info === null || typeof info !== "object") {
    return undefined;
  }
  const email =
    typeof info.email === "string" && info.email.trim().length > 0 ? info.email.trim() : undefined;
  const plan = formatClaudePlan(info);
  const organization =
    typeof info.organization === "string" && info.organization.trim().length > 0
      ? info.organization.trim()
      : undefined;
  const authType =
    typeof info.apiProvider === "string" && info.apiProvider.trim().length > 0
      ? info.apiProvider.trim()
      : typeof info.tokenSource === "string" && info.tokenSource.trim().length > 0
        ? info.tokenSource.trim()
        : undefined;
  if (
    email === undefined &&
    plan === undefined &&
    organization === undefined &&
    authType === undefined
  ) {
    return undefined;
  }
  return {
    ...(email !== undefined ? { email } : {}),
    ...(plan !== undefined ? { plan } : {}),
    ...(organization !== undefined ? { organization } : {}),
    ...(authType !== undefined ? { authType } : {}),
  };
}

function parseClaudeExtraArgs(
  cliArgs?: readonly string[],
): Record<string, string | null> | undefined {
  if (!cliArgs || cliArgs.length === 0) return undefined;
  const extra: Record<string, string | null> = {};
  for (let i = 0; i < cliArgs.length; i += 1) {
    const token = cliArgs[i]?.trim();
    if (!token?.startsWith("-")) continue;
    const stripped = token.replace(/^--?/, "");
    const eqIdx = stripped.indexOf("=");
    if (eqIdx > 0) {
      extra[stripped.slice(0, eqIdx)] = stripped.slice(eqIdx + 1);
    } else {
      const next = cliArgs[i + 1];
      if (next !== undefined && !next.startsWith("-")) {
        extra[stripped] = next;
        i += 1;
      } else {
        extra[stripped] = null;
      }
    }
  }
  return Object.keys(extra).length > 0 ? extra : undefined;
}

function probeClaudeCliVersion(cliPath: string, env: NodeJS.ProcessEnv): string | undefined {
  try {
    const out = execFileSync(cliPath, ["--version"], {
      env,
      encoding: "utf8",
      timeout: 2_500,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const match = out.match(/([0-9]+\.[0-9]+\.[0-9A-Za-z.-]+)/);
    return match?.[1];
  } catch {
    return undefined;
  }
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
  private cliArgs?: readonly string[];
  private homeDir?: string;
  private customEnv?: Readonly<Record<string, string>>;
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
    if (config.cliArgs !== undefined && config.cliArgs.length > 0) {
      this.cliArgs = [...config.cliArgs];
    } else {
      delete this.cliArgs;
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
    return mergeRuntimeEnv(this.getEnv(), this.customEnv, "CLAUDE_CONFIG_DIR", this.homeDir);
  }

  getDefaultCapabilities(): HarnessCapabilities {
    return createDefaultClaudeCapabilities();
  }

  async generateTitle(
    prompt: string,
    model: string | undefined,
    controller: AbortController,
  ): Promise<string> {
    const env = this.buildSpawnEnv();
    const path = resolveExecutablePath(this.cliPath ?? "claude", env);
    if (this.cliPath && !path) return "";
    const query = this.queryFn({
      prompt,
      options: {
        env,
        cwd: tmpdir(),
        ...(path ? { pathToClaudeCodeExecutable: path } : {}),
        model: model ?? "haiku",
        abortController: controller,
        persistSession: false,
        maxTurns: 1,
        tools: [],
        strictMcpConfig: true,
        settingSources: [],
        permissionMode: "dontAsk",
      },
    });
    try {
      for await (const message of query) {
        if (message.type === "result" && message.subtype === "success") return message.result;
      }
      return "";
    } finally {
      query.close();
    }
  }

  async readSubscriptionUsage(expected?: HarnessAccountInfo): Promise<SubscriptionWindow[] | null> {
    const env = this.buildSpawnEnv();
    const path = resolveExecutablePath(this.cliPath ?? "claude", env);
    const args = parseClaudeExtraArgs(this.cliArgs);
    const abortController = new AbortController();
    const prompt = new AsyncPushQueue<SDKUserMessage>();
    const query = this.queryFn({
      prompt,
      options: {
        cwd: tmpdir(),
        env,
        persistSession: false,
        abortController,
        ...(path ? { pathToClaudeCodeExecutable: path } : {}),
        ...(args ? { extraArgs: args } : {}),
      },
    });
    const timer = setTimeout(() => abortController.abort(), 12000);
    try {
      const account = await query.accountInfo();
      if (
        !account.email ||
        (account.apiKeySource && !account.subscriptionType) ||
        (account.apiProvider && account.apiProvider !== "firstParty") ||
        (expected?.email && account.email !== expected.email) ||
        (expected?.organization && account.organization !== expected.organization)
      )
        return null;
      const limits = (
        await query.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({
          skipBehaviors: true,
        })
      ).rate_limits;
      if (!limits) throw Error();
      const windows: SubscriptionWindow[] = [];
      for (const key of [
        "five_hour",
        "seven_day",
        "seven_day_opus",
        "seven_day_sonnet",
        "seven_day_oauth_apps",
      ] as const) {
        const row = limits[key];
        if (row && typeof row.utilization === "number") {
          const window = claudeWindow(key, row.utilization, row.resets_at);
          if (window) windows.push(window);
        }
      }
      for (const row of limits.model_scoped ?? []) {
        if (typeof row.utilization === "number")
          windows.push({
            id: "model:" + row.display_name,
            group: row.display_name,
            usedPercent: row.utilization,
            windowDurationMins: 10080,
            ...resetTime(row.resets_at),
          });
      }
      return windows;
    } finally {
      clearTimeout(timer);
      prompt.close();
      abortController.abort();
      query.close();
    }
  }
  async probe(options?: HarnessProbeOptions): Promise<HarnessProbeResult> {
    const env = this.buildSpawnEnv();
    const timeoutMs = options?.timeoutMs ?? 12_000;
    const capabilities = this.getDefaultCapabilities();
    const detectedHomeDir = env.CLAUDE_CONFIG_DIR?.trim() || join(homedir(), ".claude");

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
      const extraArgs = parseClaudeExtraArgs(this.cliArgs);
      const sdkOptions: ClaudeSdkOptions = {
        cwd: options?.cwd ?? tmpdir(),
        env,
        persistSession: false,
        abortController,
        ...(resolvedCliPath !== undefined ? { pathToClaudeCodeExecutable: resolvedCliPath } : {}),
        ...(extraArgs !== undefined ? { extraArgs } : {}),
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

      let account: HarnessAccountInfo | undefined;
      if (typeof sdkQuery.accountInfo === "function") {
        try {
          const rawAccount = await Promise.race([
            sdkQuery.accountInfo(),
            new Promise<undefined>((resolve) => {
              const t = setTimeout(() => resolve(undefined), Math.min(timeoutMs, 3_000));
              t.unref();
            }),
          ]);
          account = parseClaudeAccountInfo(rawAccount);
        } catch {
          // Best-effort account inspection
        }
      }

      const version =
        resolvedCliPath !== undefined && this.queryFn === defaultClaudeQuery
          ? probeClaudeCliVersion(resolvedCliPath, env)
          : undefined;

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

      for (const model of models) {
        if (models.some((other) => other.id === model.id + "[1m]")) {
          model.contextWindows = [
            { value: "default", label: "标准", isDefault: true },
            { value: "1m", label: "1M", isDefault: false },
          ];
        }
      }
      const defaultEntry = models.find((m) => m.isDefault) ?? models[0];
      return {
        status: "ready",
        ...(resolvedCliPath !== undefined ? { resolvedCliPath } : {}),
        ...(version !== undefined ? { version } : {}),
        ...(account !== undefined ? { account } : {}),
        detectedHomeDir,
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

  async forkSession(input: HarnessCreateSessionInput, sourceId: string) {
    const { sessionId } = await forkSession(sourceId, { dir: input.cwd });
    if (sessionId === sourceId) throw Error("无法分叉会话");
    return this.openSession(input, sessionId, true);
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
    if (
      model !== undefined &&
      model.length > 0 &&
      model !== (session.appliedModel ?? session.model)
    ) {
      await session.sdkQuery.setModel(model);
      session.appliedModel = model;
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
    const selectedModel =
      input.model && input.contextWindow === "1m" ? input.model + "[1m]" : input.model;
    if (
      (selectedModel !== undefined && selectedModel !== (session.appliedModel ?? session.model)) ||
      (input.thinkingLevel !== undefined && input.thinkingLevel !== session.thinkingLevel)
    ) {
      try {
        await this.applySessionModelAndThinking(session, selectedModel, input.thinkingLevel);
        if (input.model) session.model = input.model;
      } catch (cause) {
        if (input.contextWindow === "1m") throw new Error("无法切换上下文长度。", { cause });
        throw cause;
      }
    }

    const fastMode = input.fastMode ?? false;
    if (fastMode !== (session.fastMode ?? false)) {
      try {
        await session.sdkQuery.applyFlagSettings({ fastMode });
        session.fastMode = fastMode;
      } catch (cause) {
        throw new Error("无法切换快速模式。", { cause });
      }
    }

    // This adapter owns only one SDK dynamic entry. Retry a missing startup
    // registration once without restarting the CLI or touching file settings.
    const mcp = input.kotoMcp;
    if (mcp && !session.kotoMcp && !session.retriedMcp) {
      session.retriedMcp = true;
      const current = session;
      const register = async () => {
        const result = await current.sdkQuery.setMcpServers({ [current.mcpAlias]: stdio(mcp) });
        if (result.added.includes(current.mcpAlias) && !result.errors[current.mcpAlias]) {
          current.kotoMcp = mcp;
          await waitForDiscovery(mcp);
        }
      };
      await Promise.race([
        register().catch(() => undefined),
        new Promise((resolve) => setTimeout(resolve, 300).unref()),
      ]);
    }
    let turn!: ActiveClaudeTurn;
    const turnPromise = new Promise<HarnessPromptResult>((resolve, reject) => {
      turn = {
        generation: GenerationSampler.forStream(callbacks.onTelemetryUpdate),
        callbacks: summarizeQueries(callbacks, session.kotoMcp ? session.mcpAlias : undefined),
        emittedToolCalls: new Set(),
        activeToolBlocks: new Map(),
        toolNames: new Map(),
        planInputs: new Map(),
        tasks: new Map(
          input.previousPlan?.flatMap((step) => (step.id ? [[step.id, step] as const] : [])),
        ),
        declinedToolIds: new Set(),
        messageId: randomUUID(),
        streamText: "",
        streamThinking: "",
        finalizedMessages: new Set(),
        emittedAnyText: false,
        cancelRequested: false,
        settled: false,
        resolve,
        reject,
      };
    });
    session.childSink = callbacks.onChildEvent;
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

    const translate = await skillTranslator(
      input.prompt,
      session.cwd,
      this.listSkillsFn,
      translateClaudeSkillPrompt,
    );
    const blocks: Array<Record<string, unknown>> = [];
    let embedBytes = EMBEDDED_ATTACHMENT_BUDGET;
    for (const attachment of promptParts(input, translate)) {
      if (typeof attachment === "string") {
        blocks.push({ type: "text", text: attachment });
        continue;
      }
      if (
        attachment.kind === "image" &&
        session.capabilities.imageInput &&
        attachment.sizeBytes <= embedBytes
      ) {
        embedBytes -= attachment.sizeBytes;
        try {
          const data = readFileSync(attachment.filePath).toString("base64");
          blocks.push({
            type: "image",
            source: {
              type: "base64",
              media_type: attachment.mimeType || "image/png",
              data,
            },
          });
          continue;
        } catch {
          // Fall back to text note if image file cannot be read
        }
      }
      blocks.push({ type: "text", text: formatAttachmentFallbackNote(attachment) });
    }

    const context = withTools(input.runtimeContext, session.kotoMcp);
    const confirmed = session.sentContext ?? { stable: context?.stable ?? "" };
    const parts =
      context &&
      canAttachRuntime(input.prompt) &&
      canAttachRuntime(String(blocks[0]?.text ?? input.prompt))
        ? prepareRuntimeParts(confirmed, context)
        : [];
    const attach = parts.length > 0;
    if (attach) reportRuntimeContext("claude.text", parts);
    for (const text of parts) blocks.push({ type: "text", text });
    const messageContent =
      blocks.length === 1 && blocks[0]?.type === "text" ? blocks[0].text : blocks;

    const userMessage: SDKUserMessage = {
      type: "user",
      message: {
        role: "user",
        content: messageContent as SDKUserMessage["message"]["content"],
      },
      parent_tool_use_id: null,
      session_id: session.harnessSessionId,
    };

    try {
      session.inputQueue.push(userMessage);
      const result = await turnPromise;
      if (attach && !turn.compacted && result.stopReason !== "cancelled")
        session.sentContext = { ...context };
      return result;
    } finally {
      turn.generation?.finish();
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
        ...(session.kotoMcp ? { kotoMcp: session.kotoMcp } : {}),
        ...(session.stableContext ? { stableContext: session.stableContext } : {}),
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
      readonly kotoMcp?: HarnessCreateSessionInput["kotoMcp"];
      readonly runtimeContext?: HarnessCreateSessionInput["runtimeContext"];
      readonly stableContext?: string;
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

    // SDK dynamic entries shadow same-name user and managed servers.
    const mcpAlias = `koto_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
    let sessionRef: ActiveClaudeSession | null = null;

    const canUseTool: CanUseTool = async (toolName, toolInput, toolOptions) => {
      const current = sessionRef;
      if (
        current?.kotoMcp?.instructions() &&
        toolOptions.mcpServer?.source === "dynamic" &&
        toolOptions.mcpServer.name === mcpAlias &&
        toolName.startsWith(`mcp__${mcpAlias}__`) &&
        isLocalTool(toolName.slice(mcpAlias.length + 7))
      ) {
        return { behavior: "allow", updatedInput: toolInput };
      }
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
      const isAskUserQuestion = toolName === "AskUserQuestion";
      const normalizedInput = normalizeClaudeToolInput(toolName, toolInput) ?? {};
      const toolCall: ToolCallSummary = toolCallSummarySchema.parse({
        toolCallId,
        title: formatClaudeToolTitle(toolName, toolInput),
        kind: inferClaudeToolKind(toolName),
        status: "pending",
        rawInput: normalizedInput,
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

      let request: HarnessPermissionRequest;
      if (isAskUserQuestion && Array.isArray(toolInput.questions)) {
        const questions = questionsFrom(toolInput.questions);
        const firstQuestion = questions[0];
        request = {
          harnessSessionId: current.harnessSessionId,
          kind: "elicitation",
          title: firstQuestion?.header || "补充提问",
          ...(firstQuestion?.question ? { message: firstQuestion.question } : {}),
          toolCall,
          options: [],
          requestedSchema: {
            type: "object",
            questions,
            dismissible: toolInput.dismissible === true,
          },
        };
      } else {
        request = {
          harnessSessionId: current.harnessSessionId,
          kind: "permission",
          title: toolOptions.title ?? toolOptions.displayName ?? `Allow ${toolName}`,
          ...(messageParts.length > 0 ? { message: messageParts.join(" — ") } : {}),
          toolCall,
          options: buildStandardApprovalOptions(),
        };
      }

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

        const agentId = asRecord(toolOptions)?.agentID;
        handler({
          ...request,
          signal,
          ...(typeof agentId === "string" ? { childThreadId: agentId } : {}),
        }).then(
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

      const isDeclined =
        (decision.outcome === "selected" &&
          (decision.decision === "decline" || decision.optionId === "decline")) ||
        (decision.outcome === "elicitation_response" && decision.action === "decline");
      if (isDeclined && toolOptions.toolUseID !== undefined) {
        current.activeTurn?.declinedToolIds.add(toolOptions.toolUseID);
      }

      if (
        isAskUserQuestion &&
        decision.outcome === "elicitation_response" &&
        decision.action === "accept"
      ) {
        const answersPayload = asRecord(decision.content);
        const mappedAnswers: Record<string, string> = Object.create(null);
        // Claude keys answers by question text. Give repeated prompts distinct keys
        // in both halves of updatedInput, preserving each original option list.
        const questions = questionsFrom(toolInput.questions);
        const titles = questionTitles(questions);
        const updatedQuestions = Array.isArray(toolInput.questions)
          ? toolInput.questions.map((raw, i) => ({ ...asRecord(raw), question: titles[i] }))
          : toolInput.questions;
        if (answersPayload !== null) {
          const rawAnswers = asRecord(answersPayload.answers) ?? answersPayload;
          for (const [i, q] of questions.entries()) {
            const title = titles[i] ?? q.question;
            const rawVal = rawAnswers[q.id] ?? rawAnswers[title];
            const valRec = asRecord(rawVal);
            if (typeof rawVal === "string" && rawVal.length > 0) {
              mappedAnswers[title] = rawVal;
            } else if (Array.isArray(rawVal)) {
              mappedAnswers[title] = rawVal.join(", ");
            } else if (valRec !== null && Array.isArray(valRec.answers)) {
              const joined = valRec.answers
                .filter((a): a is string => typeof a === "string" && a.length > 0)
                .join(", ");
              if (joined.length > 0) mappedAnswers[title] = joined;
            }
          }
          if (Object.keys(mappedAnswers).length === 0) {
            for (const [k, v] of Object.entries(rawAnswers)) {
              if (typeof v === "string" && v.length > 0) mappedAnswers[k] = v;
            }
          }
        }
        return {
          behavior: "allow",
          updatedInput: { ...toolInput, questions: updatedQuestions, answers: mappedAnswers },
          ...(toolOptions.toolUseID !== undefined ? { toolUseID: toolOptions.toolUseID } : {}),
        };
      }

      return mapDecisionToClaudePermissionResult(
        decision,
        toolInput,
        toolOptions.suggestions,
        toolOptions.toolUseID,
      );
    };

    const effectiveModel = input.model ?? this.model;
    const thinkingOpts = deriveClaudeThinkingOptions(input.thinkingLevel);

    const spawnEnv = this.buildSpawnEnv();
    const resolvedExecutablePath =
      this.cliPath !== undefined
        ? (resolveExecutablePath(this.cliPath, spawnEnv) ?? this.cliPath)
        : this.queryFn === defaultClaudeQuery
          ? resolveExecutablePath("claude", spawnEnv)
          : undefined;
    const extraArgs = parseClaudeExtraArgs(this.cliArgs);
    const stableContext = input.runtimeContext?.stable ?? input.stableContext;
    const append = [extraArgs?.["append-system-prompt"], stableContext]
      .filter(Boolean)
      .join("\n\n");
    if (stableContext) {
      delete extraArgs?.["append-system-prompt"];
      reportRuntimeContext("claude.systemPrompt", [stableContext]);
    }
    const sdkOptions: ClaudeSdkOptions = {
      ...(input.kotoMcp
        ? ({
            mcpServers: { [mcpAlias]: stdio(input.kotoMcp) },
            mcpServersDelivery: "initialize",
          } as const)
        : {}),
      ...(stableContext ? { systemPrompt: { type: "preset", preset: "claude_code", append } } : {}),
      cwd: input.cwd,
      settings: { fastMode: false },
      env: spawnEnv,
      includePartialMessages: true,
      persistSession: true,
      permissionMode: policy.permissionMode,
      ...(policy.allowDangerouslySkipPermissions ? { allowDangerouslySkipPermissions: true } : {}),
      ...(effectiveModel !== undefined ? { model: effectiveModel } : {}),
      ...(thinkingOpts.thinking !== undefined ? { thinking: thinkingOpts.thinking } : {}),
      ...(thinkingOpts.effort !== undefined ? { effort: thinkingOpts.effort } : {}),
      ...(resolvedExecutablePath !== undefined
        ? { pathToClaudeCodeExecutable: resolvedExecutablePath }
        : {}),
      ...(extraArgs !== undefined ? { extraArgs } : {}),
      canUseTool,
      abortController,
      stderr: appendStderr,
      ...(isResume ? { resume: harnessSessionId } : { sessionId: harnessSessionId }),
    };

    let sdkQuery: ClaudeSdkQuery;
    try {
      sdkQuery = this.queryFn({ prompt: inputQueue, options: sdkOptions });
    } catch (error) {
      // Only retry synchronous SDK option validation, before any user message.
      if (
        !input.kotoMcp ||
        !(error instanceof TypeError) ||
        !/invalid|unsupported/i.test(error.message) ||
        !/mcpServers/i.test(error.message)
      )
        throw error;
      delete sdkOptions.mcpServers;
      delete sdkOptions.mcpServersDelivery;
      sdkQuery = this.queryFn({ prompt: inputQueue, options: sdkOptions });
    }

    const session: ActiveClaudeSession = {
      mcpAlias,
      ...(sdkOptions.mcpServers && input.kotoMcp ? { kotoMcp: input.kotoMcp } : {}),
      ...(stableContext ? { stableContext } : {}),
      sessionId: input.sessionId,
      harnessSessionId,
      ...(isResume ? { expectedResumedSessionId: harnessSessionId } : {}),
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
      getStderrTail: () =>
        input.kotoMcp?.env.KOTO_MCP_TOKEN
          ? stderrTail.replaceAll(input.kotoMcp.env.KOTO_MCP_TOKEN, "[redacted]")
          : stderrTail,
      alive: true,
      unloaded: false,
      activeTurn: null,
      children: new Map(),
      ...(input.onPermissionRequest !== undefined
        ? { sessionPermissionHandler: input.onPermissionRequest }
        : {}),
      ...(input.onProcessExit !== undefined ? { onProcessExit: input.onProcessExit } : {}),
    };
    sessionRef = session;
    this.sessions.set(input.sessionId, session);

    void this.consumeSessionStream(session);
    await waitForDiscovery(session.kotoMcp);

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

  private recordChild(
    session: ActiveClaudeSession,
    id: string,
    event: unknown,
    parent = session.harnessSessionId,
  ) {
    let child = session.children.get(id);
    if (!child) {
      child = { parent, sink: session.children.get(parent)?.sink ?? session.childSink };
      session.children.set(id, child);
    }
    child.sink?.(id, child.parent, event);
  }

  private handleSdkMessage(session: ActiveClaudeSession, msg: SDKMessage): void {
    const rawMsg = asRecord(msg);
    const parent = rawMsg?.parent_tool_use_id;
    if (typeof parent === "string") {
      this.recordChild(session, parent, msg);
      const content = asRecord(rawMsg?.message)?.content;
      const blocks = Array.isArray(content) ? content : [asRecord(rawMsg?.event)?.content_block];
      for (const value of blocks) {
        const block = asRecord(value);
        if (
          block?.type === "tool_use" &&
          typeof block.id === "string" &&
          (block.name === "Agent" || block.name === "Task")
        )
          this.recordChild(session, block.id, block, parent);
      }
      return;
    }
    if (typeof rawMsg?.tool_use_id === "string" && session.children.has(rawMsg.tool_use_id)) {
      this.recordChild(session, rawMsg.tool_use_id, msg);
      return;
    }
    if (msg.type === "system") {
      if (msg.subtype === "thinking_tokens") {
        // SDK estimates are cumulative only within the current redacted thinking block.
        if (msg.estimated_tokens_delta > 0)
          session.activeTurn?.generation?.observe(msg.estimated_tokens, true);
        return;
      }
      if (msg.subtype === "status") {
        if (rawMsg?.status === "compacting") {
          session.activeTurn?.callbacks.onContextCompaction?.({ status: "running" });
        } else if (rawMsg?.compact_result === "failed") {
          const errorMessage =
            typeof rawMsg.compact_error === "string" && rawMsg.compact_error.trim().length > 0
              ? rawMsg.compact_error.trim()
              : undefined;
          session.activeTurn?.callbacks.onContextCompaction?.({
            status: "failed",
            ...(errorMessage !== undefined ? { errorMessage } : {}),
          });
        }
        return;
      }
      if (msg.subtype === "compact_boundary") {
        delete session.sentContext;
        if (session.activeTurn) session.activeTurn.compacted = true;
        const meta = asRecord(rawMsg?.compact_metadata);
        const trigger =
          meta?.trigger === "auto" || meta?.trigger === "manual" ? meta.trigger : undefined;
        const beforeTokens =
          typeof meta?.pre_tokens === "number" &&
          Number.isFinite(meta.pre_tokens) &&
          meta.pre_tokens >= 0
            ? Math.round(meta.pre_tokens)
            : undefined;
        const afterTokens =
          typeof meta?.post_tokens === "number" &&
          Number.isFinite(meta.post_tokens) &&
          meta.post_tokens >= 0
            ? Math.round(meta.post_tokens)
            : undefined;
        session.activeTurn?.callbacks.onContextCompaction?.({
          status: "completed",
          ...(trigger !== undefined ? { trigger } : {}),
          ...(beforeTokens !== undefined ? { beforeTokens } : {}),
          ...(afterTokens !== undefined ? { afterTokens } : {}),
        });
        return;
      }
      if (msg.subtype === "init") {
        if (typeof msg.session_id === "string" && msg.session_id.length > 0) {
          if (
            session.expectedResumedSessionId !== undefined &&
            msg.session_id !== session.expectedResumedSessionId
          ) {
            const unresumableErr = new HarnessUnresumableContextError(
              this.harnessId,
              session.expectedResumedSessionId,
              `Claude Code returned new session "${msg.session_id}" instead of resuming "${session.expectedResumedSessionId}"`,
            );
            const activeTurn = session.activeTurn;
            if (activeTurn !== null && !activeTurn.settled) {
              activeTurn.settled = true;
              activeTurn.reject(unresumableErr);
            }
            session.activeTurn = null;
            void this.unloadSession(session.sessionId);
            return;
          }
          session.harnessSessionId = msg.session_id;
        }
        const rawSlash = rawMsg?.slash_commands;
        if (Array.isArray(rawSlash)) {
          session.capabilities.slashCommands = [
            ...new Set(
              rawSlash
                .filter(
                  (item): item is string => typeof item === "string" && item.trim().length > 0,
                )
                .map((item) => item.trim().replace(/^\//, "")),
            ),
          ].slice(0, 512);
        }
        return;
      }
      // A resumed SDK session can report background tasks whose launch predates
      // this process. Never turn their summaries into main tool output.
      if (
        msg.subtype === "task_started" ||
        msg.subtype === "task_progress" ||
        msg.subtype === "task_updated" ||
        msg.subtype === "task_notification"
      ) {
        const id = rawMsg?.tool_use_id ?? rawMsg?.task_id;
        if (typeof id === "string") this.recordChild(session, id, msg);
      }
      return;
    }

    const turn = session.activeTurn;
    if (turn === null || turn.settled) {
      return;
    }

    if (msg.type === "rate_limit_event") {
      const { rateLimitType, utilization, resetsAt } = msg.rate_limit_info;
      if (rateLimitType && typeof utilization === "number") {
        const window = claudeWindow(rateLimitType, utilization * 100, resetsAt);
        if (window)
          turn.callbacks.onTelemetryUpdate?.({
            quota: {
              limitId: window.id,
              ...(window.group ? { limitName: window.group } : {}),
              primary: window,
            },
          });
      }
      return;
    }
    if (rawMsg?.type === "tool_progress") {
      const toolCallId =
        typeof rawMsg.tool_use_id === "string" && rawMsg.tool_use_id.length > 0
          ? rawMsg.tool_use_id
          : undefined;
      if (toolCallId !== undefined) {
        const elapsed =
          typeof rawMsg.elapsed_time_seconds === "number"
            ? `${Math.max(1, Math.round(rawMsg.elapsed_time_seconds))}s`
            : undefined;
        const label =
          typeof rawMsg.tool_name === "string" && rawMsg.tool_name.length > 0
            ? rawMsg.tool_name
            : "Tool";
        turn.callbacks.onToolCallUpdate({
          toolCallId,
          status: "in_progress",
          rawOutput: { progress: elapsed ? `${label} · ${elapsed}` : label },
        });
      }
      return;
    }

    if (msg.type === "stream_event") {
      const ev = asRecord(msg.event);
      if (ev === null) {
        return;
      }

      if (ev.type === "message_start") {
        turn.generation?.startRequest(undefined, msg.ttft_ms);
        const id = asRecord(ev.message)?.id;
        turn.messageId = typeof id === "string" ? id : randomUUID();
        turn.streamText = turn.streamThinking = "";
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
          if (name === "Agent" || name === "Task") {
            this.recordChild(session, toolCallId, block);
            return;
          }
          if (index >= 0) {
            turn.activeToolBlocks.set(index, { toolCallId, name, inputJson: "" });
          }
          turn.toolNames.set(toolCallId, name);
          if (!turn.emittedToolCalls.has(toolCallId)) {
            turn.emittedToolCalls.add(toolCallId);
            turn.callbacks.onToolCall(
              toolCallSummarySchema.parse({
                toolCallId,
                title: formatClaudeToolTitle(name, null),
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
          turn.generation?.output(delta.text);
          turn.streamText += delta.text;
          turn.emittedAnyText = true;
          turn.callbacks.onTextDelta(delta.text, { itemId: turn.messageId });
          return;
        }
        if (
          delta.type === "thinking_delta" &&
          typeof delta.thinking === "string" &&
          delta.thinking.length > 0
        ) {
          turn.generation?.output(delta.thinking);
          turn.streamThinking += delta.thinking;
          turn.callbacks.onThinkingDelta(delta.thinking, { itemId: turn.messageId });
          return;
        }
        if (delta.type === "input_json_delta" && typeof delta.partial_json === "string") {
          const index = typeof ev.index === "number" ? ev.index : -1;
          const blockState = turn.activeToolBlocks.get(index);
          if (blockState !== undefined) {
            turn.generation?.output(delta.partial_json);
            blockState.inputJson += delta.partial_json;
          }
        }
        return;
      }

      if (ev.type === "message_stop") turn.generation?.endRequest();
      if (ev.type === "content_block_stop") {
        turn.generation?.endRequest();
        const index = typeof ev.index === "number" ? ev.index : -1;
        const blockState = turn.activeToolBlocks.get(index);
        if (blockState !== undefined) {
          turn.activeToolBlocks.delete(index);
          if (blockState.inputJson.length > 0) {
            try {
              const parsed = JSON.parse(blockState.inputJson) as unknown;
              const inputRec = asRecord(parsed);
              const jsonInput = normalizeClaudeToolInput(blockState.name, parsed);
              turn.callbacks.onToolCallUpdate({
                toolCallId: blockState.toolCallId,
                title: formatClaudeToolTitle(blockState.name, inputRec),
                kind: inferClaudeToolKind(blockState.name),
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
      const messageObj = asRecord(msg.message);
      const usage = asRecord(messageObj?.usage);
      if (typeof usage?.input_tokens === "number" && !msg.parent_tool_use_id) {
        const tokens =
          usage.input_tokens +
          (typeof usage.cache_read_input_tokens === "number" ? usage.cache_read_input_tokens : 0) +
          (typeof usage.cache_creation_input_tokens === "number"
            ? usage.cache_creation_input_tokens
            : 0);
        if (tokens > 0) turn.lastInputTokens = Math.round(tokens);
      }
      const content = messageObj?.content;
      if (!Array.isArray(content)) {
        return;
      }

      const itemId = typeof messageObj?.id === "string" ? messageObj.id : turn.messageId;
      const target = { itemId, replace: true };
      const repeated = turn.finalizedMessages.has(itemId);
      let text = "",
        thinking = "";
      for (const rawBlock of content) {
        const block = asRecord(rawBlock);
        if (!block) continue;
        if (block.type === "text" && typeof block.text === "string") {
          text += block.text;
          turn.emittedAnyText = true;
          if (!repeated && (itemId !== turn.messageId || !turn.streamText))
            turn.callbacks.onTextDelta(block.text, { itemId });
        } else if (block.type === "thinking" && typeof block.thinking === "string") {
          thinking += block.thinking;
          if (!repeated && (itemId !== turn.messageId || !turn.streamThinking))
            turn.callbacks.onThinkingDelta(block.thinking, { itemId });
        } else if (block.type === "tool_use") {
          const toolCallId =
            typeof block.id === "string" && block.id.length > 0
              ? block.id
              : `claude-tool-${randomUUID()}`;
          const name = typeof block.name === "string" ? block.name : "Tool";
          if (name === "Agent" || name === "Task") {
            this.recordChild(session, toolCallId, block);
            continue;
          }
          if (["TaskCreate", "TaskUpdate", "TaskList", "TodoWrite"].includes(name))
            turn.planInputs.set(toolCallId, block.input);
          const inputRec = asRecord(block.input);
          const rawInput = normalizeClaudeToolInput(name, block.input);
          const title = formatClaudeToolTitle(name, inputRec);
          const kind = inferClaudeToolKind(name);
          turn.toolNames.set(toolCallId, name);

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

      turn.finalizedMessages.add(itemId);
      if (repeated || itemId === turn.messageId) {
        if (text && (repeated || (turn.streamText && text !== turn.streamText)))
          turn.callbacks.onTextDelta(text, target);
        if (thinking && (repeated || (turn.streamThinking && thinking !== turn.streamThinking)))
          turn.callbacks.onThinkingDelta(thinking, target);
      }
      turn.messageId = randomUUID();
      turn.streamText = turn.streamThinking = "";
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
        if (session.children.has(toolCallId)) {
          this.recordChild(session, toolCallId, block);
          continue;
        }
        const wasDeclined = turn.declinedToolIds.has(toolCallId);
        const status: ToolCallStatus = wasDeclined
          ? "cancelled"
          : block.is_error === true
            ? "failed"
            : "completed";
        const name = turn.toolNames.get(toolCallId);
        if (status === "completed" && name === "TodoWrite" && turn.planInputs.has(toolCallId)) {
          const todos =
            asRecord(msg.tool_use_result)?.newTodos ??
            asRecord(turn.planInputs.get(toolCallId))?.todos;
          if (Array.isArray(todos)) {
            const steps = todos.flatMap((item) => {
              const todo = asRecord(item);
              const parsed = sessionPlanStepSchema.safeParse({
                step: todo?.content,
                status: todo?.status,
              });
              return parsed.success ? [parsed.data] : [];
            });
            if (steps.length === todos.length) {
              turn.tasks.clear();
              turn.callbacks.onPlanUpdate?.({ steps });
            }
          }
        } else if (status === "completed" && name && turn.planInputs.has(toolCallId)) {
          const steps = taskResult(
            turn.tasks,
            name,
            turn.planInputs.get(toolCallId),
            msg.tool_use_result,
          );
          if (steps) turn.callbacks.onPlanUpdate?.({ steps });
        }
        turn.planInputs.delete(toolCallId);
        const { rawOutput, rawInputPatch } = normalizeClaudeToolOutput(
          turn.toolNames.get(toolCallId),
          msg.tool_use_result,
          block.content,
          block.is_error === true,
          wasDeclined,
        );
        turn.callbacks.onToolCallUpdate({
          toolCallId,
          status,
          ...(rawInputPatch !== undefined ? { rawInput: rawInputPatch } : {}),
          ...(rawOutput !== undefined ? { rawOutput } : {}),
        });
      }
      return;
    }

    if (msg.type === "result") {
      const tokenUsage = extractTokenUsageFromResult(msg);
      if (tokenUsage !== undefined) {
        if (turn.lastInputTokens !== undefined) tokenUsage.contextTokens = turn.lastInputTokens;
        else tokenUsage.estimatedContext = true;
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
        ...(session.fastMode &&
        msg.fast_mode_state === "off" &&
        msg.fast_mode_disabled_reason !== "pending"
          ? { fastModeUnavailable: true }
          : {}),
        ...(rawResult !== undefined ? { rawResult } : {}),
      });
    }
  }
}

function claudeWindow(id: string, percent: number, reset: unknown): SubscriptionWindow | undefined {
  if (id !== "five_hour" && !id.startsWith("seven_day")) return;
  const group = (
    {
      seven_day_opus: "Opus",
      seven_day_sonnet: "Sonnet",
      seven_day_oauth_apps: "OAuth 应用",
      seven_day_overage_included: "额外额度",
    } as Record<string, string>
  )[id];
  return {
    id,
    ...(group ? { group } : {}),
    windowDurationMins: id === "five_hour" ? 300 : 10080,
    usedPercent: Math.min(100, Math.max(0, percent)),
    ...resetTime(reset),
  };
}
