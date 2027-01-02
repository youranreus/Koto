import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import {
  type HarnessAccountInfo,
  type HarnessCapabilities,
  type HarnessId,
  type HarnessModelInfo,
  type HarnessSkillEntry,
  type HarnessThinkingOption,
  harnessCapabilitiesSchema,
  harnessModelInfoSchema,
  harnessThinkingOptionSchema,
  type JsonObject,
  type JsonValue,
  type PlanStepStatus,
  type RuntimeMode,
  type RuntimeRequestDecision,
  type SessionPlanStep,
  type SessionTokenUsage,
  type ToolCallStatus,
  type ToolCallSummary,
  toolCallSummarySchema,
} from "@koto/protocol";
import { isLocalTool } from "../mcp/catalog.ts";
import { formSchema } from "../questions.ts";
import { AcpJsonRpcClient, type AcpProcessCrashError } from "./acp-jsonrpc.ts";
import {
  type HarnessAdapter,
  type HarnessCreateSessionInput,
  type HarnessExternalSessionInfo,
  type HarnessPermissionDecision,
  type HarnessPermissionHandler,
  type HarnessPermissionOption,
  type HarnessPermissionRequest,
  type HarnessProbeOptions,
  type HarnessProbeResult,
  type HarnessPromptCallbacks,
  type HarnessPromptInput,
  type HarnessPromptResult,
  type HarnessResumeSessionInput,
  type HarnessRuntimeConfigOverride,
  type HarnessSessionHandle,
  type HarnessSessionModelConfigState,
  type HarnessToolCallUpdate,
  HarnessUnresumableContextError,
  type HarnessUpdateSessionConfigInput,
} from "./adapter.ts";
import { GenerationSampler } from "./generation-speed.ts";
import { registerSession, stdio, summarizeQueries, withTools } from "./koto-mcp.ts";
import {
  type ConfirmedRuntimeContext,
  canAttachRuntime,
  prepareRuntimeParts,
  renderDynamic,
  reportRuntimeContext,
} from "./runtime-context.ts";
import {
  asRecord,
  EMBEDDED_ATTACHMENT_BUDGET,
  formatAttachmentFallbackNote,
  formatThinkingLevelLabel,
  isAuthErrorMessage,
  mergeRuntimeEnv,
  promptParts,
  resolveExecutablePath,
  skillTranslator,
} from "./shared.ts";
import { buildUnifiedDiffFromTexts } from "./unified-diff.ts";

export interface AcpHarnessAdapterOptions {
  readonly harnessId?: HarnessId;
  readonly command?: string;
  readonly args?: readonly string[];
  readonly getEnv?: () => NodeJS.ProcessEnv;
  readonly clientName?: string;
  readonly clientVersion?: string;
  readonly initTimeoutMs?: number;
  readonly promptTimeoutMs?: number;
  readonly listSkills?: (cwd: string) => Promise<readonly HarnessSkillEntry[]>;
}

/**
 * Translates `$skill-name` tokens in a prompt for ACP / Antigravity harnesses.
 *
 * Unlike Codex (which natively expands `$skill-name`) and Claude CLI (which natively
 * handles leading `/skill-name`), ACP `session/prompt` delivers plain text blocks and
 * Antigravity does not expose `disable-model-invocation: true` skills in its default
 * model-visible `<skills>` list. Translating matched tokens to `/skill-name` and
 * appending explicit `SKILL.md` file paths lets the agent load and follow every
 * user-invoked skill reliably in one turn.
 */
export function translateAcpSkillPrompt(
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
  const matchedUnique = new Map<string, HarnessSkillEntry>();

  const translated = prompt.replace(
    tokenRegex,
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
      if (!matchedUnique.has(skill.name)) {
        matchedUnique.set(skill.name, skill);
      }
      return `${prefix}/${skill.name}${trailingPunct}`;
    },
  );

  if (matchedUnique.size === 0) {
    return prompt;
  }

  const guidanceLines = [...matchedUnique.values()].map((skill) =>
    skill.userInvocationOnly
      ? `- /${skill.name}: ${skill.path} (user-invocation-only; read this SKILL.md directly and follow its instructions)`
      : `- /${skill.name}: ${skill.path} (read this SKILL.md directly and follow its instructions)`,
  );
  return `${translated}\n\n[Invoked skills — read and follow these SKILL.md files:\n${guidanceLines.join("\n")}\n]`;
}

function resetPromptTelemetry(proc: ActiveAcpProcess): void {
  delete proc.turnUsage;
  delete proc.nativeCompaction;
  delete proc.compactError;
}

interface ActiveAcpProcess {
  kotoMcp?: NonNullable<HarnessCreateSessionInput["kotoMcp"]>;
  readonly runtimeMetadata: boolean;
  readonly mcpListChanged: boolean;
  runtime: ConfirmedRuntimeContext;
  readonly sessionId: string;
  harnessSessionId: string;
  readonly cwd: string;
  activeInput?: HarnessPromptInput;
  readonly client: AcpJsonRpcClient;
  readonly capabilities: HarnessCapabilities;
  hasConfigOptions: boolean;
  modelConfigId?: string;
  thoughtLevelConfigId?: string;
  currentModel?: string;
  currentThinkingLevel?: string;
  availableThinkingLevels: HarnessThinkingOption[];
  lastContextWindow?: number;
  lastContextTokens?: number;
  turnUsage?: SessionTokenUsage;
  nativeCompaction?: boolean;
  compactError?: boolean;
  generation?: GenerationSampler | undefined;
  activeCallbacks: HarnessPromptCallbacks | null;
  sessionPermissionHandler?: HarnessPermissionHandler;
  onProcessExit?: (error: Error) => void;
  onModelConfigUpdate?: (update: HarnessSessionModelConfigState) => void;
}

export const DEFAULT_AGY_ACP_COMMAND = "agy";
export const DEFAULT_AGY_ACP_ARGS = ["acp", "--disable-telemetry"] as const;

const STRIPPED_ACP_ENV_KEYS = new Set([
  "AGY_CLI_FORCE_FILE_TOKEN_STORAGE",
  "AGY_ACP_FORCE_FILE_STORAGE",
  "GEMINI_HOME",
]);

const SYNTHETIC_LOOPBACK_SSH_CONNECTION = "127.0.0.1 0 127.0.0.1 0";

/**
 * Strips nested host-harness environment variables that leak when koto-machine
 * is launched from inside T3 Code / Antigravity / another IDE harness and would
 * otherwise cause `agy acp` to ignore macOS Keychain OAuth tokens.
 */
export function sanitizeAcpSpawnEnv(rawEnv: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const sanitized: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(rawEnv)) {
    if (STRIPPED_ACP_ENV_KEYS.has(key) || key.startsWith("ANTIGRAVITY_")) {
      continue;
    }
    if (key === "SSH_CONNECTION" && value === SYNTHETIC_LOOPBACK_SSH_CONNECTION) {
      continue;
    }
    sanitized[key] = value;
  }
  return sanitized;
}

export function createDefaultAcpCapabilities(): HarnessCapabilities {
  return harnessCapabilitiesSchema.parse({
    resumeSession: true,
    loadSession: true,
    listSessions: true,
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

function deriveCapabilitiesFromInitialize(initResult: unknown): HarnessCapabilities {
  const root = asRecord(initResult);
  const agentCaps = asRecord(root?.agentCapabilities ?? root?.agent_capabilities);
  const sessionCaps = asRecord(agentCaps?.sessionCapabilities ?? agentCaps?.session_capabilities);
  const promptCaps = asRecord(agentCaps?.promptCapabilities ?? agentCaps?.prompt_capabilities);

  return harnessCapabilitiesSchema.parse({
    resumeSession: sessionCaps?.resume !== undefined,
    loadSession: Boolean(
      agentCaps?.loadSession ?? agentCaps?.load_session ?? sessionCaps?.load !== undefined,
    ),
    listSessions: sessionCaps?.list !== undefined,
    cancelTurn: true,
    steerTurn: false,
    requestPermission: true,
    thinkingStream: true,
    planStream: true,
    diffStream: false,
    imageInput: Boolean(promptCaps?.image),
    embeddedContext: Boolean(promptCaps?.embeddedContext ?? promptCaps?.embedded_context),
    rewindCheckpoint: false,
  });
}

function normalizeToolCallStatus(raw: unknown): ToolCallStatus {
  switch (raw) {
    case "pending":
      return "pending";
    case "in_progress":
    case "running":
      return "in_progress";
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
    default:
      return "in_progress";
  }
}

function normalizeAcpToolKind(raw: unknown): string | undefined {
  if (typeof raw !== "string" || raw.length === 0) return undefined;
  switch (raw) {
    case "move":
      return "edit";
    case "think":
      return "thinking";
    case "switch_mode":
      return "other";
    default:
      return raw;
  }
}

function extractAcpLocationsPath(locations: unknown): string | undefined {
  if (!Array.isArray(locations)) return undefined;
  for (const loc of locations) {
    const rec = asRecord(loc);
    if (rec && typeof rec.path === "string" && rec.path.length > 0) {
      return rec.path;
    }
  }
  return undefined;
}

function extractAcpContentDetails(content: unknown): {
  readonly changes?: Array<Record<string, unknown>>;
  readonly outputText?: string;
} {
  if (!Array.isArray(content) || content.length === 0) {
    return {};
  }
  const changes: Array<Record<string, unknown>> = [];
  const textParts: string[] = [];

  for (const item of content) {
    const rec = asRecord(item);
    if (rec === null) continue;
    if (rec.type === "diff" && typeof rec.path === "string" && rec.path.length > 0) {
      const oldText = typeof rec.oldText === "string" ? rec.oldText : undefined;
      const newText = typeof rec.newText === "string" ? rec.newText : undefined;
      const diff = buildUnifiedDiffFromTexts(oldText, newText);
      const kind =
        oldText === undefined && newText !== undefined
          ? "add"
          : oldText !== undefined && newText === undefined
            ? "delete"
            : "update";
      changes.push({
        path: rec.path,
        kind,
        ...(diff !== undefined ? { diff } : {}),
      });
    } else if (rec.type === "content") {
      const text = extractTextFromContent(rec.content);
      if (text.length > 0) textParts.push(text);
    } else if (rec.type === "text" && typeof rec.text === "string" && rec.text.length > 0) {
      textParts.push(rec.text);
    }
  }

  return {
    ...(changes.length > 0 ? { changes } : {}),
    ...(textParts.length > 0 ? { outputText: textParts.join("\n") } : {}),
  };
}

function normalizeAcpRawInput(
  rawInput: unknown,
  locations: unknown,
  contentChanges?: Array<Record<string, unknown>>,
): JsonValue | undefined {
  const inputRec = asRecord(rawInput);
  const locPath = extractAcpLocationsPath(locations);
  if (locPath === undefined && !contentChanges?.length) {
    return rawInput !== undefined ? (rawInput as JsonValue) : undefined;
  }

  const out: Record<string, unknown> = inputRec ? { ...inputRec } : {};
  if (
    locPath !== undefined &&
    typeof out.path !== "string" &&
    typeof out.file_path !== "string" &&
    typeof out.filePath !== "string" &&
    typeof out.file !== "string"
  ) {
    out.path = locPath;
  }
  if (contentChanges && contentChanges.length > 0 && !Array.isArray(out.changes)) {
    out.changes = contentChanges;
  }
  return Object.keys(out).length > 0 ? (out as JsonValue) : undefined;
}

function normalizeAcpRawOutput(
  rawOutput: unknown,
  contentOutputText?: string,
  wasDeclined?: boolean,
): JsonValue | undefined {
  const out: Record<string, unknown> = {};
  if (wasDeclined) {
    out.declined = true;
  }
  if (typeof rawOutput === "string") {
    if (rawOutput.length > 0) out.output = rawOutput;
  } else if (Array.isArray(rawOutput)) {
    const text = extractTextFromContent(rawOutput);
    if (text.length > 0) out.output = text;
    else out.result = rawOutput as JsonValue;
  } else {
    const rec = asRecord(rawOutput);
    if (rec !== null) {
      Object.assign(out, rec);
      if (
        typeof rec.output !== "string" &&
        (typeof rec.stdout === "string" || typeof rec.stderr === "string")
      ) {
        const stdout = typeof rec.stdout === "string" ? rec.stdout : "";
        const stderr = typeof rec.stderr === "string" ? rec.stderr : "";
        const combined = [stdout, stderr]
          .filter((s) => s.length > 0)
          .join(stdout.endsWith("\n") ? "" : "\n");
        if (combined.length > 0) out.output = combined;
      }
      if (typeof rec.error === "object" && rec.error !== null && !Array.isArray(rec.error)) {
        const errRec = asRecord(rec.error);
        if (typeof errRec?.message === "string") {
          out.error = errRec.message;
        }
      }
    }
  }
  if (
    typeof out.output !== "string" &&
    contentOutputText !== undefined &&
    contentOutputText.length > 0
  ) {
    out.output = contentOutputText;
  }
  return Object.keys(out).length > 0 ? (out as JsonValue) : undefined;
}

function normalizeAcpPlanStatus(raw: unknown): PlanStepStatus {
  switch (raw) {
    case "completed":
    case "done":
      return "completed";
    case "in_progress":
    case "inProgress":
    case "running":
      return "in_progress";
    default:
      return "pending";
  }
}

function extractAcpTokenUsage(raw: unknown, antigravity: boolean): SessionTokenUsage | undefined {
  const rec = asRecord(raw);
  if (rec === null) return undefined;
  const turnUsage = asRecord(asRecord(asRecord(rec._meta)?.antigravity)?.turnUsage);
  const used =
    typeof rec.used === "number"
      ? rec.used
      : typeof rec.contextTokens === "number"
        ? rec.contextTokens
        : typeof rec.context_tokens === "number"
          ? rec.context_tokens
          : undefined;
  const size =
    typeof rec.size === "number"
      ? rec.size
      : typeof rec.modelContextWindow === "number"
        ? rec.modelContextWindow
        : typeof rec.contextWindow === "number"
          ? rec.contextWindow
          : undefined;
  const inputTokens =
    typeof rec.inputTokens === "number"
      ? rec.inputTokens
      : typeof rec.input_tokens === "number"
        ? rec.input_tokens
        : typeof turnUsage?.inputTokens === "number"
          ? turnUsage.inputTokens
          : undefined;
  const outputTokens =
    typeof rec.outputTokens === "number"
      ? rec.outputTokens
      : typeof rec.output_tokens === "number"
        ? rec.output_tokens
        : typeof turnUsage?.outputTokens === "number"
          ? turnUsage.outputTokens
          : undefined;
  const cachedInputTokens =
    typeof rec.cachedReadTokens === "number"
      ? rec.cachedReadTokens
      : typeof rec.cachedInputTokens === "number"
        ? rec.cachedInputTokens
        : typeof rec.cached_input_tokens === "number"
          ? rec.cached_input_tokens
          : typeof turnUsage?.cachedReadTokens === "number"
            ? turnUsage.cachedReadTokens
            : undefined;
  const totalTokens =
    typeof rec.totalTokens === "number"
      ? rec.totalTokens
      : typeof rec.total_tokens === "number"
        ? rec.total_tokens
        : typeof turnUsage?.totalTokens === "number"
          ? turnUsage.totalTokens
          : inputTokens !== undefined || outputTokens !== undefined
            ? (inputTokens ?? 0) +
              (outputTokens ?? 0) +
              (antigravity ? (cachedInputTokens ?? 0) : 0)
            : used;

  if (totalTokens === undefined && used === undefined) {
    return undefined;
  }

  const hasDetails = inputTokens !== undefined || outputTokens !== undefined;
  const cacheWrite = rec.cachedWriteTokens ?? turnUsage?.cachedWriteTokens;
  const reasoning = rec.thoughtTokens ?? turnUsage?.thoughtTokens;
  return {
    ...(!hasDetails
      ? { scope: "context" as const }
      : antigravity
        ? { scope: "turn" as const }
        : {}),
    ...(typeof cacheWrite === "number" && cacheWrite > 0
      ? { cacheWriteTokens: Math.round(cacheWrite) }
      : {}),
    ...(typeof reasoning === "number" && reasoning > 0
      ? { reasoningOutputTokens: Math.round(reasoning) }
      : {}),
    totalTokens: Math.max(0, Math.round(totalTokens ?? used ?? 0)),
    ...(used !== undefined && used >= 0 ? { contextTokens: Math.round(used) } : {}),
    inputTokens:
      antigravity && hasDetails && totalTokens !== undefined
        ? Math.max(0, Math.round(totalTokens - (outputTokens ?? 0)))
        : Math.max(0, Math.round(inputTokens ?? used ?? 0)),
    ...(cachedInputTokens !== undefined && cachedInputTokens >= 0
      ? { cachedInputTokens: Math.round(cachedInputTokens) }
      : {}),
    outputTokens: Math.max(0, Math.round(outputTokens ?? 0)),
    ...(size !== undefined && size > 0 ? { modelContextWindow: Math.round(size) } : {}),
  };
}

function extractTextFromContent(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  const obj = asRecord(content);
  if (obj !== null && typeof obj.text === "string") {
    return obj.text;
  }
  if (Array.isArray(content)) {
    return content.map(extractTextFromContent).join("");
  }
  return "";
}

function extractToolCallId(raw: Record<string, unknown>): string | null {
  if (typeof raw.toolCallId === "string" && raw.toolCallId.length > 0) {
    return raw.toolCallId;
  }
  if (typeof raw.id === "string" && raw.id.length > 0) {
    return raw.id;
  }
  return null;
}

function extractToolCallTitle(raw: Record<string, unknown>): string | undefined {
  if (typeof raw.title === "string" && raw.title.length > 0) {
    return raw.title;
  }
  if (typeof raw.name === "string" && raw.name.length > 0) {
    return raw.name;
  }
  return undefined;
}

function normalizeToolCallSummary(raw: Record<string, unknown>): ToolCallSummary | null {
  const toolCallId = extractToolCallId(raw);
  if (toolCallId === null) {
    return null;
  }
  const title = extractToolCallTitle(raw) ?? toolCallId;
  const kind = normalizeAcpToolKind(raw.kind);
  const status = normalizeToolCallStatus(raw.status);
  const contentDetails = extractAcpContentDetails(raw.content);
  const rawInput = normalizeAcpRawInput(raw.rawInput, raw.locations, contentDetails.changes);
  const rawOutput = normalizeAcpRawOutput(
    raw.rawOutput,
    contentDetails.outputText,
    raw.status === "declined",
  );

  return toolCallSummarySchema.parse({
    toolCallId,
    title,
    ...(kind !== undefined ? { kind } : {}),
    status,
    ...(rawInput !== undefined ? { rawInput } : {}),
    ...(rawOutput !== undefined ? { rawOutput } : {}),
  });
}

function normalizeToolCallUpdate(raw: Record<string, unknown>): HarnessToolCallUpdate | null {
  const toolCallId = extractToolCallId(raw);
  if (toolCallId === null) {
    return null;
  }
  const title = extractToolCallTitle(raw);
  const kind = normalizeAcpToolKind(raw.kind);
  const status = raw.status !== undefined ? normalizeToolCallStatus(raw.status) : undefined;
  const contentDetails = extractAcpContentDetails(raw.content);
  const rawInput = normalizeAcpRawInput(raw.rawInput, raw.locations, contentDetails.changes);
  const rawOutput = normalizeAcpRawOutput(
    raw.rawOutput,
    contentDetails.outputText,
    raw.status === "declined",
  );

  return {
    toolCallId,
    ...(title !== undefined ? { title } : {}),
    ...(kind !== undefined ? { kind } : {}),
    ...(status !== undefined ? { status } : {}),
    ...(rawInput !== undefined ? { rawInput } : {}),
    ...(rawOutput !== undefined ? { rawOutput } : {}),
  };
}

function mapAcpOptionKindToDecision(kind: string): RuntimeRequestDecision | undefined {
  switch (kind) {
    case "allow_once":
      return "accept";
    case "allow_session":
    case "allow_for_session":
      return "acceptForSession";
    case "allow_always":
      return "acceptAlways";
    case "reject_once":
    case "reject_always":
    case "decline":
      return "decline";
    default:
      return undefined;
  }
}

function normalizePermissionOptions(raw: unknown, defaultKind: string): HarnessPermissionOption[] {
  const rawOptions = Array.isArray(raw) ? raw : [];
  const options: HarnessPermissionOption[] = [];
  for (const opt of rawOptions) {
    const rec = asRecord(opt);
    if (rec && typeof rec.optionId === "string") {
      const kind = typeof rec.kind === "string" ? rec.kind : defaultKind;
      const mappedDecision = mapAcpOptionKindToDecision(kind);
      options.push({
        optionId: rec.optionId,
        name: typeof rec.name === "string" ? rec.name : rec.optionId,
        kind,
        ...(mappedDecision !== undefined ? { decision: mappedDecision } : {}),
      });
    }
  }
  return options;
}

function selectFallbackPermissionDecision(
  options: readonly HarnessPermissionOption[],
): HarnessPermissionDecision {
  // Fail closed when no onPermissionRequest policy handler is registered.
  const rejectOption =
    options.find((o) => o.kind === "reject_once") ??
    options.find((o) => o.kind === "reject_always");
  if (rejectOption !== undefined) {
    return { outcome: "selected", optionId: rejectOption.optionId, decision: "decline" };
  }
  return { outcome: "cancelled" };
}

const KNOWN_THINKING_LEVEL_SUFFIXES = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "adaptive",
] as const;

interface RawAcpSelectOption {
  readonly value: string;
  readonly name: string;
  readonly description?: string;
}

interface ParsedAcpConfigState {
  readonly hasConfigOptions: boolean;
  readonly modelConfigId?: string;
  readonly thoughtLevelConfigId?: string;
  readonly currentModel?: string;
  readonly currentThinkingLevel?: string;
  readonly availableThinkingLevels: HarnessThinkingOption[];
  readonly models: HarnessModelInfo[];
}

function flattenAcpSelectOptions(rawOptions: unknown): RawAcpSelectOption[] {
  if (!Array.isArray(rawOptions)) {
    return [];
  }
  const out: RawAcpSelectOption[] = [];
  for (const item of rawOptions) {
    const rec = asRecord(item);
    if (rec === null) {
      continue;
    }
    if (Array.isArray(rec.options)) {
      out.push(...flattenAcpSelectOptions(rec.options));
      continue;
    }
    if (typeof rec.value === "string" && rec.value.length > 0) {
      out.push({
        value: rec.value,
        name: typeof rec.name === "string" && rec.name.length > 0 ? rec.name : rec.value,
        ...(typeof rec.description === "string" && rec.description.length > 0
          ? { description: rec.description }
          : {}),
      });
    }
  }
  return out;
}

function parseAcpConfigState(rawConfigOptions: unknown, rawModels?: unknown): ParsedAcpConfigState {
  const configList = Array.isArray(rawConfigOptions) ? rawConfigOptions : [];
  const hasConfigOptions = configList.length > 0;

  let modelConfig: Record<string, unknown> | null = null;
  let thoughtConfig: Record<string, unknown> | null = null;

  for (const item of configList) {
    const rec = asRecord(item);
    if (rec === null) {
      continue;
    }
    const category = typeof rec.category === "string" ? rec.category : "";
    const id = typeof rec.id === "string" ? rec.id : "";
    if (modelConfig === null && (category === "model" || id === "model")) {
      modelConfig = rec;
    } else if (
      thoughtConfig === null &&
      (category === "thought_level" ||
        category === "thinking_level" ||
        id === "thought_level" ||
        id === "thinking_level")
    ) {
      thoughtConfig = rec;
    }
  }

  const modelConfigId =
    modelConfig !== null && typeof modelConfig.id === "string" && modelConfig.id.length > 0
      ? modelConfig.id
      : undefined;
  const thoughtLevelConfigId =
    thoughtConfig !== null && typeof thoughtConfig.id === "string" && thoughtConfig.id.length > 0
      ? thoughtConfig.id
      : undefined;

  const thoughtSelectOptions = flattenAcpSelectOptions(thoughtConfig?.options);
  const availableThinkingLevels: HarnessThinkingOption[] = thoughtSelectOptions.map((opt) =>
    harnessThinkingOptionSchema.parse({
      value: opt.value,
      label: opt.name,
      ...(opt.description !== undefined ? { description: opt.description } : {}),
    }),
  );

  const thinkingLabelMap = new Map<string, string>();
  for (const opt of availableThinkingLevels) {
    thinkingLabelMap.set(opt.value, opt.label);
  }
  const knownSuffixOrder: string[] = [...KNOWN_THINKING_LEVEL_SUFFIXES];
  for (const opt of availableThinkingLevels) {
    if (!knownSuffixOrder.includes(opt.value)) {
      knownSuffixOrder.push(opt.value);
    }
  }

  const currentThinkingLevel =
    thoughtConfig !== null &&
    typeof thoughtConfig.currentValue === "string" &&
    thoughtConfig.currentValue.length > 0
      ? thoughtConfig.currentValue
      : undefined;

  const modelsRec = asRecord(rawModels);
  const rawAvailableModels = Array.isArray(modelsRec?.availableModels)
    ? modelsRec.availableModels
    : [];
  const legacyCurrentModelId =
    typeof modelsRec?.currentModelId === "string" && modelsRec.currentModelId.length > 0
      ? modelsRec.currentModelId
      : undefined;

  const currentModel =
    modelConfig !== null &&
    typeof modelConfig.currentValue === "string" &&
    modelConfig.currentValue.length > 0
      ? modelConfig.currentValue
      : legacyCurrentModelId;

  const models: HarnessModelInfo[] = [];

  if (modelConfig !== null) {
    const baseModelOptions = flattenAcpSelectOptions(modelConfig.options);
    const availableModelIds = new Set<string>();
    for (const rawModel of rawAvailableModels) {
      const rec = asRecord(rawModel);
      if (rec !== null && typeof rec.modelId === "string" && rec.modelId.length > 0) {
        availableModelIds.add(rec.modelId);
      }
    }

    for (const opt of baseModelOptions) {
      const isCurrent = opt.value === currentModel;
      let supportedThinkingLevels: HarnessThinkingOption[];
      let defaultThinkingLevel: string | undefined;

      if (isCurrent) {
        supportedThinkingLevels = availableThinkingLevels;
        defaultThinkingLevel = currentThinkingLevel ?? availableThinkingLevels[0]?.value;
      } else if (availableModelIds.size > 0) {
        const inferred: HarnessThinkingOption[] = [];
        for (const suffix of knownSuffixOrder) {
          if (availableModelIds.has(`${opt.value}-${suffix}`)) {
            inferred.push(
              harnessThinkingOptionSchema.parse({
                value: suffix,
                label: thinkingLabelMap.get(suffix) ?? formatThinkingLevelLabel(suffix),
              }),
            );
          }
        }
        supportedThinkingLevels = inferred;
        defaultThinkingLevel =
          inferred.find((t) => t.value === "high")?.value ??
          inferred.find((t) => t.value === "medium")?.value ??
          inferred[0]?.value;
      } else {
        supportedThinkingLevels = [];
      }

      models.push(
        harnessModelInfoSchema.parse({
          id: opt.value,
          name: opt.name,
          ...(opt.description !== undefined ? { description: opt.description } : {}),
          isDefault: isCurrent,
          supportedThinkingLevels,
          ...(defaultThinkingLevel !== undefined ? { defaultThinkingLevel } : {}),
        }),
      );
    }
  } else if (rawAvailableModels.length > 0) {
    for (const rawModel of rawAvailableModels) {
      const rec = asRecord(rawModel);
      if (rec === null || typeof rec.modelId !== "string" || rec.modelId.length === 0) {
        continue;
      }
      models.push(
        harnessModelInfoSchema.parse({
          id: rec.modelId,
          name: typeof rec.name === "string" && rec.name.length > 0 ? rec.name : rec.modelId,
          ...(typeof rec.description === "string" && rec.description.length > 0
            ? { description: rec.description }
            : {}),
          isDefault: rec.modelId === currentModel,
          supportedThinkingLevels: [],
        }),
      );
    }
  }

  return {
    hasConfigOptions,
    ...(modelConfigId !== undefined ? { modelConfigId } : {}),
    ...(thoughtLevelConfigId !== undefined ? { thoughtLevelConfigId } : {}),
    ...(currentModel !== undefined ? { currentModel } : {}),
    ...(currentThinkingLevel !== undefined ? { currentThinkingLevel } : {}),
    availableThinkingLevels,
    models,
  };
}

function isMethodNotFoundError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return /-32601|method not found|unsupported/i.test(message);
}

/**
 * First-class ACP v1 HarnessAdapter targeting Antigravity (`agy acp`) by default.
 * Spawns one isolated ACP child process per active Coding Session so idle unload (20m)
 * and crash isolation remain clean and deterministic.
 */
export class AcpHarnessAdapter implements HarnessAdapter {
  readonly harnessId: HarnessId;

  private readonly defaultCommand: string;
  private readonly defaultArgs: readonly string[];
  private readonly explicitCommandProvided: boolean;
  protected command: string;
  protected args: readonly string[];
  private customEnv?: Readonly<Record<string, string>>;
  private readonly getEnv: () => NodeJS.ProcessEnv;
  private readonly clientName: string;
  private readonly clientVersion: string;
  private readonly initTimeoutMs: number;
  private readonly promptTimeoutMs: number;
  private readonly listSkillsFn?: (cwd: string) => Promise<readonly HarnessSkillEntry[]>;

  private readonly processes = new Map<string, ActiveAcpProcess>();

  constructor(options: AcpHarnessAdapterOptions = {}) {
    this.harnessId = options.harnessId ?? "antigravity";
    this.explicitCommandProvided = options.command !== undefined;
    this.defaultCommand = options.command ?? DEFAULT_AGY_ACP_COMMAND;
    this.defaultArgs = options.args ?? [...DEFAULT_AGY_ACP_ARGS];
    this.command = this.defaultCommand;
    this.args = [...this.defaultArgs];
    this.getEnv = options.getEnv ?? (() => ({ ...process.env }));
    this.clientName = options.clientName ?? "koto-machine";
    this.clientVersion = options.clientVersion ?? "0.1.0";
    this.initTimeoutMs = options.initTimeoutMs ?? 30_000;
    this.promptTimeoutMs = options.promptTimeoutMs ?? 0; // active turns are not artificially timed out
    if (options.listSkills !== undefined) {
      this.listSkillsFn = options.listSkills;
    }
  }

  configureRuntime(config: HarnessRuntimeConfigOverride): void {
    this.command = config.cliPath ?? this.defaultCommand;
    if (config.cliArgs !== undefined && config.cliArgs.length > 0) {
      if (this.harnessId === "antigravity" && config.cliArgs[0] !== "acp") {
        this.args = [...this.defaultArgs, ...config.cliArgs];
      } else {
        this.args = [...config.cliArgs];
      }
    } else {
      this.args = [...this.defaultArgs];
    }
    if (config.env !== undefined && Object.keys(config.env).length > 0) {
      this.customEnv = { ...config.env };
    } else {
      delete this.customEnv;
    }
  }

  protected buildSpawnEnv(): NodeJS.ProcessEnv {
    return mergeRuntimeEnv(sanitizeAcpSpawnEnv(this.getEnv()), this.customEnv);
  }

  protected readProbeAccount(_init: unknown, _session: unknown): HarnessAccountInfo | undefined {
    return undefined;
  }

  getDefaultCapabilities(): HarnessCapabilities {
    return createDefaultAcpCapabilities();
  }

  async probe(options?: HarnessProbeOptions): Promise<HarnessProbeResult> {
    const env = this.buildSpawnEnv();
    const timeoutMs = options?.timeoutMs ?? Math.min(this.initTimeoutMs, 12_000);
    const defaultInstallHint = this.harnessId === "antigravity" ? "agy login" : undefined;

    if (
      this.harnessId === "acp" &&
      !this.explicitCommandProvided &&
      this.command === this.defaultCommand
    ) {
      return {
        status: "not_installed",
        statusMessage: "No custom ACP CLI path configured",
        models: [],
        capabilities: this.getDefaultCapabilities(),
      };
    }

    const resolvedCliPath = resolveExecutablePath(this.command, env);
    if (resolvedCliPath === undefined) {
      return {
        status: "not_installed",
        statusMessage: `Executable "${this.command}" was not found in PATH`,
        ...(this.harnessId === "antigravity" ? { installHint: "agy --version" } : {}),
        models: [],
        capabilities: this.getDefaultCapabilities(),
      };
    }

    let tempClient: AcpJsonRpcClient | null = null;
    let capabilities = this.getDefaultCapabilities();
    let version: string | undefined;

    try {
      tempClient = new AcpJsonRpcClient({
        command: this.command,
        args: this.args,
        cwd: options?.cwd ?? tmpdir(),
        onNotification: (method, params) => {
          if (method === "session/update") this.readCommands(capabilities, params);
        },
        env,
        requestTimeoutMs: timeoutMs,
      });

      const initResult = (await tempClient.request(
        "initialize",
        this.buildInitializePayload(),
        timeoutMs,
      )) as Record<string, unknown>;
      capabilities = deriveCapabilitiesFromInitialize(initResult);
      const agentInfo = asRecord(initResult?.agentInfo ?? initResult?.agent_info);
      if (typeof agentInfo?.version === "string" && agentInfo.version.length > 0) {
        version = agentInfo.version;
      }

      const newSessionResult = (await tempClient.request(
        "session/new",
        {
          cwd: options?.cwd ?? tmpdir(),
          mcpServers: [],
        },
        timeoutMs,
      )) as Record<string, unknown>;

      this.readCapabilities(capabilities, initResult, newSessionResult);
      await this.awaitCommands(capabilities);
      const parsed = parseAcpConfigState(
        newSessionResult?.configOptions ?? newSessionResult?.config_options,
        newSessionResult?.models,
      );

      if (
        typeof newSessionResult?.sessionId === "string" &&
        newSessionResult.sessionId.length > 0
      ) {
        await tempClient
          .request("session/close", { sessionId: newSessionResult.sessionId }, 2_000)
          .catch(() => {});
      }

      const account = this.readProbeAccount(initResult, newSessionResult);

      return {
        status: "ready",
        resolvedCliPath,
        ...(version !== undefined ? { version } : {}),
        ...(account !== undefined ? { account } : {}),
        models: parsed.models,
        ...(parsed.currentModel !== undefined ? { detectedDefaultModel: parsed.currentModel } : {}),
        ...(parsed.currentThinkingLevel !== undefined
          ? { detectedDefaultThinkingLevel: parsed.currentThinkingLevel }
          : {}),
        capabilities,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (isAuthErrorMessage(message) || message.includes("-32001")) {
        return {
          status: "not_authenticated",
          statusMessage: message,
          ...(defaultInstallHint !== undefined ? { installHint: defaultInstallHint } : {}),
          resolvedCliPath,
          ...(version !== undefined ? { version } : {}),
          models: [],
          capabilities,
        };
      }
      return {
        status: "error",
        statusMessage: message,
        resolvedCliPath,
        ...(version !== undefined ? { version } : {}),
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

  async createSession(input: HarnessCreateSessionInput): Promise<HarnessSessionHandle> {
    return this.openSession(input, async (proc) => {
      const extras = this.prepareSessionExtras(proc, input.runtimeContext?.stable);
      const result = await this.startSession(proc, input, "session/new", extras);

      const harnessSessionId =
        typeof result?.sessionId === "string" && result.sessionId.length > 0
          ? result.sessionId
          : null;
      if (harnessSessionId === null) {
        throw new Error("ACP session/new response did not include a valid sessionId");
      }
      proc.harnessSessionId = harnessSessionId;
      this.readCapabilities(proc.capabilities, undefined, result);
      this.ingestParsedConfigState(
        proc,
        parseAcpConfigState(result?.configOptions ?? result?.config_options, result?.models),
        false,
      );
      await this.applyModelAndThinking(proc, input.model, input.thinkingLevel);
      return harnessSessionId;
    });
  }

  async resumeSession(input: HarnessResumeSessionInput): Promise<HarnessSessionHandle> {
    return this.attachExistingSession(input, (proc) => {
      if (proc.capabilities.resumeSession) return "session/resume";
      if (proc.capabilities.loadSession) return "session/load";
      throw new HarnessUnresumableContextError(
        this.harnessId,
        input.harnessSessionId,
        `ACP harness "${this.harnessId}" does not support resuming or loading existing sessions`,
      );
    });
  }

  async loadSession(input: HarnessResumeSessionInput): Promise<HarnessSessionHandle> {
    return this.attachExistingSession(input, (proc) => {
      if (!proc.capabilities.loadSession) {
        throw new HarnessUnresumableContextError(
          this.harnessId,
          input.harnessSessionId,
          `ACP harness "${this.harnessId}" does not support session/load`,
        );
      }
      return "session/load";
    });
  }

  private async attachExistingSession(
    input: HarnessResumeSessionInput,
    resolveMethod: (proc: ActiveAcpProcess) => "session/resume" | "session/load",
  ): Promise<HarnessSessionHandle> {
    return this.openSession(input, async (proc) => {
      const extras = this.prepareSessionExtras(proc, input.runtimeContext?.stable);
      const result = await this.startSession(proc, input, resolveMethod(proc), extras);
      if (typeof result?.sessionId === "string" && result.sessionId !== input.harnessSessionId) {
        throw new HarnessUnresumableContextError(
          this.harnessId,
          input.harnessSessionId,
          "未能恢复原会话，请检查会话记录后重试",
        );
      }
      proc.harnessSessionId = input.harnessSessionId;
      this.readCapabilities(proc.capabilities, undefined, result);
      if (result !== undefined) {
        this.ingestParsedConfigState(
          proc,
          parseAcpConfigState(result?.configOptions ?? result?.config_options, result?.models),
          false,
        );
      }
      await this.applyModelAndThinking(proc, input.model, input.thinkingLevel);
      return input.harnessSessionId;
    });
  }

  async updateSessionConfig(
    input: HarnessUpdateSessionConfigInput,
  ): Promise<HarnessSessionModelConfigState> {
    const proc = this.processes.get(input.sessionId);
    if (proc === undefined || !proc.client.isAlive()) {
      throw new Error(`ACP process for session "${input.sessionId}" is not loaded`);
    }
    if (input.thinkingLevel === null) {
      delete proc.currentThinkingLevel;
    }
    await this.applyModelAndThinking(proc, input.model, input.thinkingLevel ?? undefined);
    return this.snapshotProcModelConfig(proc);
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
        client = tempClient;
      }

      const result = (await client.request(
        "session/list",
        cwd !== undefined ? { cwd } : {},
        this.initTimeoutMs,
      )) as Record<string, unknown>;
      const rawList = Array.isArray(result?.sessions) ? result.sessions : [];
      const sessions: HarnessExternalSessionInfo[] = [];
      for (const item of rawList) {
        const rec = asRecord(item);
        if (rec && typeof rec.sessionId === "string" && rec.sessionId.length > 0) {
          sessions.push({
            harnessSessionId: rec.sessionId,
            ...(typeof rec.cwd === "string" ? { cwd: rec.cwd } : {}),
            ...(typeof rec.title === "string" ? { title: rec.title } : {}),
            ...(typeof rec.updatedAt === "string" ? { updatedAt: rec.updatedAt } : {}),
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

  private startSession(
    proc: ActiveAcpProcess,
    input: HarnessCreateSessionInput | HarnessResumeSessionInput,
    method: string,
    extras: ReturnType<AcpHarnessAdapter["sessionExtras"]>,
  ) {
    const conflict = extras.mcpServers.some((server) => asRecord(server)?.name === "koto");
    if (!conflict && proc.mcpListChanged) input.kotoMcp?.enableDynamicDiscovery?.();
    return registerSession(proc, conflict ? undefined : input.kotoMcp, (server) =>
      proc.client.request<Record<string, unknown>>(
        method,
        {
          ...("harnessSessionId" in input ? { sessionId: input.harnessSessionId } : {}),
          cwd: input.cwd,
          mcpServers: server
            ? [
                ...extras.mcpServers,
                {
                  name: "koto",
                  ...stdio(server),
                  env: Object.entries(server.env).map(([name, value]) => ({ name, value })),
                },
              ]
            : extras.mcpServers,
          _meta: {
            ...extras.meta,
            koto: { interactionMode: input.interactionMode, runtimeMode: input.runtimeMode },
          },
        },
        this.initTimeoutMs,
      ),
    );
  }

  private prepareSessionExtras(proc: ActiveAcpProcess, stable?: string) {
    if (!stable || !proc.capabilities.systemPromptAppend)
      return this.sessionExtras(proc.capabilities);
    const extras = this.sessionExtras(proc.capabilities, stable);
    proc.runtime.stable = stable;
    reportRuntimeContext("antigravity.system", [stable]);
    return extras;
  }

  protected sessionExtras(
    _caps: HarnessCapabilities,
    _stable?: string,
  ): {
    mcpServers: unknown[];
    meta: Record<string, unknown>;
  } {
    return { mcpServers: [], meta: {} };
  }

  protected readCapabilities(
    _caps: HarnessCapabilities,
    _init: unknown,
    _session?: unknown,
  ): void {}

  protected async awaitCommands(_caps: HarnessCapabilities): Promise<void> {}

  protected readCommands(_caps: HarnessCapabilities, _params: unknown): void {}

  protected async prepareTurn(
    _client: AcpJsonRpcClient,
    _input: HarnessPromptInput,
    _caps: HarnessCapabilities,
  ): Promise<void> {}

  protected permissionForTurn(
    _input: HarnessPromptInput,
    _request: HarnessPermissionRequest,
  ): HarnessPermissionDecision | undefined {
    return undefined;
  }

  async prompt(
    input: HarnessPromptInput,
    callbacks: HarnessPromptCallbacks,
  ): Promise<HarnessPromptResult> {
    const proc = this.processes.get(input.sessionId);
    if (proc === undefined || !proc.client.isAlive()) {
      throw new Error(`ACP process for session "${input.sessionId}" is not loaded`);
    }

    if (
      (input.model !== undefined && input.model !== proc.currentModel) ||
      (input.thinkingLevel !== undefined && input.thinkingLevel !== proc.currentThinkingLevel)
    ) {
      await this.applyModelAndThinking(proc, input.model, input.thinkingLevel);
    }
    await this.prepareTurn(proc.client, input, proc.capabilities);
    resetPromptTelemetry(proc);
    const generation = GenerationSampler.forStream(callbacks.onTelemetryUpdate, proc.currentModel);
    proc.generation = generation;
    proc.activeInput = input;
    const timeline = summarizeQueries(callbacks, proc.kotoMcp ? "koto" : undefined);
    proc.activeCallbacks = timeline;
    this.onPromptStarted(input.sessionId, proc.harnessSessionId, timeline);
    try {
      const translate = await skillTranslator(
        input.prompt,
        proc.cwd,
        this.listSkillsFn,
        translateAcpSkillPrompt,
      );
      const promptBlocks: Array<Record<string, unknown>> = [];
      let embedBytes = EMBEDDED_ATTACHMENT_BUDGET;
      for (const attachment of promptParts(input, translate)) {
        if (typeof attachment === "string") {
          promptBlocks.push({ type: "text", text: attachment });
          continue;
        }
        if (attachment.sizeBytes > embedBytes) {
          promptBlocks.push({ type: "text", text: formatAttachmentFallbackNote(attachment) });
          continue;
        }
        embedBytes -= attachment.sizeBytes;
        if (attachment.kind === "image" && proc.capabilities.imageInput) {
          const data = readFileSync(attachment.filePath).toString("base64");
          promptBlocks.push({
            type: "image",
            mimeType: attachment.mimeType,
            data,
            uri: pathToFileURL(attachment.filePath).href,
          });
        } else if (attachment.kind === "text" && proc.capabilities.embeddedContext) {
          const text = readFileSync(attachment.filePath, "utf8");
          promptBlocks.push({
            type: "resource",
            resource: {
              uri: pathToFileURL(attachment.filePath).href,
              mimeType: attachment.mimeType,
              text,
            },
          });
        } else if (proc.capabilities.embeddedContext) {
          const blob = readFileSync(attachment.filePath).toString("base64");
          promptBlocks.push({
            type: "resource",
            resource: {
              uri: pathToFileURL(attachment.filePath).href,
              mimeType: attachment.mimeType,
              blob,
            },
          });
        } else {
          promptBlocks.push({
            type: "text",
            text: formatAttachmentFallbackNote(attachment),
          });
        }
      }
      if (promptBlocks.length === 0) {
        promptBlocks.push({ type: "text", text: "" });
      }

      const supplied = input.runtimeContext;
      const context = withTools(
        supplied?.fields
          ? {
              ...supplied,
              dynamic: renderDynamic(
                supplied.stable,
                supplied.fields,
                proc.currentModel,
                proc.currentThinkingLevel,
              ),
            }
          : supplied,
        proc.kotoMcp,
      );
      const runtime = proc.runtime;
      const parts =
        context && canAttachRuntime(input.prompt) ? prepareRuntimeParts(runtime, context) : [];
      const metadata =
        parts.length && proc.runtimeMetadata ? { runtimeContext: parts.join("\n\n") } : {};
      if (parts.length && proc.runtimeMetadata) {
        reportRuntimeContext("acp.meta", parts);
      } else if (parts.length) {
        promptBlocks.unshift({
          type: "text",
          text: parts.join("\n\n"),
          _meta: { koto: { runtimeContext: true } },
        });
        reportRuntimeContext("acp.text", parts, "extension-unavailable");
      }
      const rawResult = await proc.client.request(
        "session/prompt",
        {
          sessionId: input.harnessSessionId,
          prompt: promptBlocks,
          _meta: {
            koto: {
              ...metadata,
              interactionMode: input.interactionMode,
              runtimeMode: input.runtimeMode,
            },
          },
        },
        this.promptTimeoutMs,
      );
      const rec = asRecord(rawResult);
      const rawResultUsage = extractAcpTokenUsage(
        rec?.usage ?? rec?.tokenUsage,
        this.harnessId === "antigravity",
      );
      if (rawResultUsage !== undefined) {
        if (
          rawResultUsage.modelContextWindow !== undefined &&
          rawResultUsage.modelContextWindow > 0
        ) {
          proc.lastContextWindow = rawResultUsage.modelContextWindow;
        }
        if (rawResultUsage.contextTokens !== undefined) {
          proc.lastContextTokens = rawResultUsage.contextTokens;
        }
        const mergedUsage: SessionTokenUsage = {
          ...(proc.turnUsage?.totalTokens === rawResultUsage.totalTokens ? proc.turnUsage : {}),
          ...rawResultUsage,
          ...(rawResultUsage.contextTokens === undefined && proc.lastContextTokens !== undefined
            ? { contextTokens: proc.lastContextTokens }
            : {}),
          ...(rawResultUsage.modelContextWindow === undefined &&
          proc.lastContextWindow !== undefined
            ? { modelContextWindow: proc.lastContextWindow }
            : {}),
        };
        callbacks.onTelemetryUpdate?.({ tokenUsage: mergedUsage });
      }
      const stopReason =
        typeof rec?.stopReason === "string" && rec.stopReason.length > 0
          ? rec.stopReason
          : "end_turn";
      if (
        this.harnessId === "antigravity" &&
        /^\s*\/compact(?:\s|$)/.test(input.prompt) &&
        !proc.nativeCompaction &&
        stopReason !== "cancelled"
      ) {
        const success =
          stopReason === "end_turn" &&
          !proc.compactError &&
          (proc.turnUsage !== undefined || rawResultUsage?.scope === "turn");
        callbacks.onContextCompaction?.({
          status: success ? "completed" : "failed",
          trigger: "manual",
        });
        if (!success) throw new Error("未能确认上下文压缩完成");
      }
      if (stopReason !== "cancelled") {
        if (/^\s*\/compact(?:\s|$)/.test(input.prompt)) proc.runtime = {};
        else if (parts.length) Object.assign(runtime, context);
      }
      return {
        stopReason,
        ...(rawResult !== undefined ? { rawResult: rawResult as JsonValue } : {}),
      };
    } finally {
      generation?.finish();
      if (proc.generation === generation) delete proc.generation;
      this.onPromptEnded(input.sessionId, proc.harnessSessionId);
      if (proc.activeCallbacks === timeline) {
        delete proc.activeInput;
        proc.activeCallbacks = null;
      }
    }
  }

  protected onPromptStarted(
    _sessionId: string,
    _harnessSessionId: string,
    _callbacks: HarnessPromptCallbacks,
  ): void {}

  protected onPromptEnded(_sessionId: string, _harnessSessionId: string): void {}

  protected onSessionUnloaded(_sessionId: string): void {}

  protected interceptSessionUpdate(
    _sessionId: string,
    _harnessSessionId: string,
    _root: Record<string, unknown>,
    _update: Record<string, unknown>,
    _callbacks: HarnessPromptCallbacks | null,
  ): boolean {
    return false;
  }

  async cancel(sessionId: string, harnessSessionId: string): Promise<void> {
    const proc = this.processes.get(sessionId);
    if (proc === undefined || !proc.client.isAlive()) {
      return;
    }
    proc.client.notify("session/cancel", { sessionId: harnessSessionId });
  }

  async unloadSession(sessionId: string): Promise<void> {
    const proc = this.processes.get(sessionId);
    if (proc === undefined) {
      return;
    }
    this.processes.delete(sessionId);
    this.onSessionUnloaded(sessionId);
    delete proc.activeInput;
    proc.activeCallbacks = null;
    await proc.client.close();
  }

  async dispose(): Promise<void> {
    const sessionIds = [...this.processes.keys()];
    await Promise.allSettled(sessionIds.map((id) => this.unloadSession(id)));
  }

  private buildInitializePayload() {
    return {
      protocolVersion: 1,
      clientCapabilities: {},
      clientInfo: { name: this.clientName, version: this.clientVersion },
    };
  }

  private snapshotProcModelConfig(proc: ActiveAcpProcess): HarnessSessionModelConfigState {
    return {
      ...(proc.currentModel !== undefined ? { model: proc.currentModel } : {}),
      ...(proc.currentThinkingLevel !== undefined
        ? { thinkingLevel: proc.currentThinkingLevel }
        : {}),
      ...(proc.hasConfigOptions
        ? { availableThinkingLevels: [...proc.availableThinkingLevels] }
        : {}),
    };
  }

  private ingestParsedConfigState(
    proc: ActiveAcpProcess,
    parsed: ParsedAcpConfigState,
    notify: boolean,
  ): void {
    if (parsed.hasConfigOptions) {
      proc.hasConfigOptions = true;
      if (parsed.modelConfigId !== undefined) {
        proc.modelConfigId = parsed.modelConfigId;
      }
      if (parsed.thoughtLevelConfigId !== undefined) {
        proc.thoughtLevelConfigId = parsed.thoughtLevelConfigId;
      } else {
        delete proc.thoughtLevelConfigId;
      }
      proc.availableThinkingLevels = [...parsed.availableThinkingLevels];
    }
    if (parsed.currentModel !== undefined) {
      if (proc.currentModel !== parsed.currentModel) {
        delete proc.turnUsage;
        delete proc.lastContextWindow;
        delete proc.lastContextTokens;
      }
      proc.currentModel = parsed.currentModel;
    }
    if (parsed.currentThinkingLevel !== undefined) {
      proc.currentThinkingLevel = parsed.currentThinkingLevel;
    } else if (parsed.hasConfigOptions && parsed.thoughtLevelConfigId === undefined) {
      delete proc.currentThinkingLevel;
    }
    if (notify) {
      proc.onModelConfigUpdate?.(this.snapshotProcModelConfig(proc));
    }
  }

  private async applyLegacySetModel(proc: ActiveAcpProcess, model: string): Promise<void> {
    await proc.client.request(
      "session/set_model",
      {
        sessionId: proc.harnessSessionId,
        modelId: model,
      },
      this.initTimeoutMs,
    );
    proc.currentModel = model;
  }

  private async applyModelAndThinking(
    proc: ActiveAcpProcess,
    model?: string,
    thinkingLevel?: string,
  ): Promise<void> {
    if (model !== undefined && model.length > 0 && model !== proc.currentModel) {
      delete proc.lastContextWindow;
      delete proc.lastContextTokens;
      if (proc.hasConfigOptions || proc.modelConfigId !== undefined) {
        try {
          const res = (await proc.client.request(
            "session/set_config_option",
            {
              sessionId: proc.harnessSessionId,
              configId: proc.modelConfigId ?? "model",
              value: model,
            },
            this.initTimeoutMs,
          )) as Record<string, unknown> | undefined;
          const returnedConfigOptions = res?.configOptions ?? res?.config_options;
          if (Array.isArray(returnedConfigOptions)) {
            this.ingestParsedConfigState(proc, parseAcpConfigState(returnedConfigOptions), false);
          } else {
            proc.currentModel = model;
          }
        } catch (err) {
          if (!isMethodNotFoundError(err)) {
            throw err;
          }
          await this.applyLegacySetModel(proc, model);
        }
      } else {
        await this.applyLegacySetModel(proc, model);
      }
    }

    if (
      thinkingLevel !== undefined &&
      thinkingLevel.length > 0 &&
      thinkingLevel !== proc.currentThinkingLevel &&
      (proc.thoughtLevelConfigId !== undefined || proc.hasConfigOptions)
    ) {
      if (
        proc.availableThinkingLevels.length > 0 &&
        !proc.availableThinkingLevels.some((opt) => opt.value === thinkingLevel)
      ) {
        return;
      }
      try {
        const res = (await proc.client.request(
          "session/set_config_option",
          {
            sessionId: proc.harnessSessionId,
            configId: proc.thoughtLevelConfigId ?? "thought_level",
            value: thinkingLevel,
          },
          this.initTimeoutMs,
        )) as Record<string, unknown> | undefined;
        const returnedConfigOptions = res?.configOptions ?? res?.config_options;
        if (Array.isArray(returnedConfigOptions)) {
          this.ingestParsedConfigState(proc, parseAcpConfigState(returnedConfigOptions), false);
        } else {
          proc.currentThinkingLevel = thinkingLevel;
        }
      } catch (err) {
        if (!isMethodNotFoundError(err)) {
          throw err;
        }
      }
    }
  }

  private async openSession(
    input: {
      readonly sessionId: string;
      readonly cwd: string;
      readonly runtimeMode: RuntimeMode;
      readonly onProcessExit?: (error: Error) => void;
      readonly onPermissionRequest?: HarnessPermissionHandler;
      readonly onModelConfigUpdate?: (update: HarnessSessionModelConfigState) => void;
    },
    attach: (proc: ActiveAcpProcess) => Promise<string>,
  ): Promise<HarnessSessionHandle> {
    await this.unloadSession(input.sessionId);

    const proc = await this.spawnAndInitialize({
      sessionId: input.sessionId,
      cwd: input.cwd,
      ...(input.onProcessExit !== undefined ? { onProcessExit: input.onProcessExit } : {}),
      ...(input.onPermissionRequest !== undefined
        ? { onPermissionRequest: input.onPermissionRequest }
        : {}),
      ...(input.onModelConfigUpdate !== undefined
        ? { onModelConfigUpdate: input.onModelConfigUpdate }
        : {}),
    });

    try {
      const harnessSessionId = await attach(proc);
      await this.awaitCommands(proc.capabilities);
      proc.harnessSessionId = harnessSessionId;
      return {
        harnessId: this.harnessId,
        harnessSessionId,
        capabilities: proc.capabilities,
        ...this.snapshotProcModelConfig(proc),
      };
    } catch (err) {
      await this.unloadSession(input.sessionId);
      throw err;
    }
  }

  private async spawnAndInitialize(params: {
    readonly sessionId: string;
    readonly cwd: string;
    readonly onProcessExit?: (error: Error) => void;
    readonly onPermissionRequest?: HarnessPermissionHandler;
    readonly onModelConfigUpdate?: (update: HarnessSessionModelConfigState) => void;
  }): Promise<ActiveAcpProcess> {
    let procRef: ActiveAcpProcess | null = null;

    const client = new AcpJsonRpcClient({
      command: this.command,
      args: this.args,
      cwd: params.cwd,
      env: this.buildSpawnEnv(),
      requestTimeoutMs: this.initTimeoutMs,
      onNotification: (method, notifParams) => {
        if (procRef !== null) {
          this.handleNotification(procRef, method, notifParams);
        }
      },
      onRequest: async (method, reqParams, signal) => {
        if (procRef === null) {
          return { outcome: { outcome: "cancelled" } };
        }
        return this.handleIncomingRequest(procRef, method, reqParams, signal);
      },
      onUnexpectedExit: (err: AcpProcessCrashError) => {
        if (procRef !== null && this.processes.get(params.sessionId) === procRef) {
          this.processes.delete(params.sessionId);
          procRef.onProcessExit?.(err);
        }
      },
    });

    try {
      const initResult = await client.request(
        "initialize",
        this.buildInitializePayload(),
        this.initTimeoutMs,
      );

      const capabilities = deriveCapabilitiesFromInitialize(initResult);
      this.readCapabilities(capabilities, initResult);
      const koto = asRecord(
        asRecord(asRecord(asRecord(initResult)?.agentCapabilities)?._meta)?.koto,
      );
      const activeProc: ActiveAcpProcess = {
        sessionId: params.sessionId,
        harnessSessionId: "",
        cwd: params.cwd,
        client,
        capabilities,
        runtimeMetadata: koto?.runtimeContext === true,
        mcpListChanged: koto?.mcpListChanged === true,
        runtime: {},
        hasConfigOptions: false,
        availableThinkingLevels: [],
        activeCallbacks: null,
        ...(params.onPermissionRequest !== undefined
          ? { sessionPermissionHandler: params.onPermissionRequest }
          : {}),
        ...(params.onProcessExit !== undefined ? { onProcessExit: params.onProcessExit } : {}),
        ...(params.onModelConfigUpdate !== undefined
          ? { onModelConfigUpdate: params.onModelConfigUpdate }
          : {}),
      };
      procRef = activeProc;
      this.processes.set(params.sessionId, activeProc);
      return activeProc;
    } catch (err) {
      await client.close();
      throw err;
    }
  }

  private handleNotification(proc: ActiveAcpProcess, method: string, params: unknown): void {
    if (method !== "session/update") {
      return;
    }
    const root = asRecord(params);
    const update = asRecord(root?.update);
    if (update === null) {
      return;
    }

    this.readCommands(proc.capabilities, params);
    const updateKind = update.sessionUpdate;
    if (updateKind === "context_compacted") {
      proc.generation?.endRequest();
      // Replace the object so completion of an in-flight prompt cannot restore stale state.
      proc.runtime = {};
      proc.nativeCompaction = true;
      delete proc.turnUsage;
      const meta = asRecord(update._meta);
      const rawTrigger = update.trigger ?? meta?.trigger;
      const trigger = rawTrigger === "auto" || rawTrigger === "manual" ? rawTrigger : undefined;
      const rawBefore = update.beforeTokens ?? update.pre_tokens ?? meta?.beforeTokens;
      const rawAfter = update.afterTokens ?? update.post_tokens ?? meta?.afterTokens;
      const beforeTokens =
        typeof rawBefore === "number" && Number.isFinite(rawBefore) && rawBefore >= 0
          ? Math.round(rawBefore)
          : undefined;
      const afterTokens =
        typeof rawAfter === "number" && Number.isFinite(rawAfter) && rawAfter >= 0
          ? Math.round(rawAfter)
          : undefined;
      proc.activeCallbacks?.onContextCompaction?.({
        status: "completed",
        ...(trigger !== undefined ? { trigger } : {}),
        ...(beforeTokens !== undefined ? { beforeTokens } : {}),
        ...(afterTokens !== undefined ? { afterTokens } : {}),
      });
      return;
    }
    if (updateKind === "config_option_update" || updateKind === "config_options_update") {
      const rawOptions = update.configOptions ?? update.config_options;
      if (Array.isArray(rawOptions)) {
        this.ingestParsedConfigState(proc, parseAcpConfigState(rawOptions), true);
      }
      return;
    }

    const callbacks = proc.activeCallbacks;
    if (
      root !== null &&
      this.interceptSessionUpdate(proc.sessionId, proc.harnessSessionId, root, update, callbacks)
    ) {
      return;
    }
    if (callbacks === null) {
      return;
    }

    const parent = update.parentToolCallId ?? asRecord(update._meta)?.parentToolCallId;
    if (
      typeof parent === "string" ||
      (typeof root?.sessionId === "string" && root.sessionId !== proc.harnessSessionId)
    ) {
      callbacks.onChildEvent?.(
        typeof parent === "string" ? parent : String(root?.sessionId),
        proc.harnessSessionId,
        update,
      );
      return;
    }
    const id = update.messageId ?? asRecord(update._meta)?.messageId;
    const target = typeof id === "string" ? { itemId: id } : undefined;
    switch (updateKind) {
      case "agent_message_chunk": {
        const text = extractTextFromContent(update.content);
        if (text.length > 0) {
          if (/^\s*⚠.*error/i.test(text)) proc.compactError = true;
          proc.generation?.output(text);
          callbacks.onTextDelta(text, target);
        }
        break;
      }
      case "agent_thought_chunk": {
        const text = extractTextFromContent(update.content);
        if (text.length > 0) {
          proc.generation?.output(text);
          callbacks.onThinkingDelta(text, target);
        }
        break;
      }
      case "tool_call": {
        proc.generation?.endRequest();
        const summary = normalizeToolCallSummary(update);
        if (summary !== null) {
          callbacks.onToolCall(summary);
        }
        break;
      }
      case "tool_call_update": {
        const patch = normalizeToolCallUpdate(update);
        if (patch !== null) {
          callbacks.onToolCallUpdate(patch);
        }
        break;
      }
      case "plan": {
        const rawEntries = Array.isArray(update.entries)
          ? update.entries
          : Array.isArray(update.steps)
            ? update.steps
            : undefined;
        if (!rawEntries) return;
        const steps: SessionPlanStep[] = [];
        for (const entry of rawEntries) {
          const rec = asRecord(entry);
          if (!rec) continue;
          const stepText =
            typeof rec.content === "string" && rec.content.trim().length > 0
              ? rec.content.trim()
              : typeof rec.step === "string" && rec.step.trim().length > 0
                ? rec.step.trim()
                : undefined;
          if (stepText !== undefined) {
            steps.push({ step: stepText, status: normalizeAcpPlanStatus(rec.status) });
          }
        }
        if (steps.length === rawEntries.length) {
          const explanation =
            typeof update.explanation === "string" && update.explanation.trim().length > 0
              ? update.explanation.trim()
              : undefined;
          callbacks.onPlanUpdate?.({
            ...(explanation !== undefined ? { explanation } : {}),
            steps,
          });
        }
        break;
      }
      case "usage_update": {
        const tokenUsage = extractAcpTokenUsage(
          update.usage ?? update,
          this.harnessId === "antigravity",
        );
        if (tokenUsage !== undefined) {
          if (tokenUsage.modelContextWindow !== undefined && tokenUsage.modelContextWindow > 0) {
            proc.lastContextWindow = tokenUsage.modelContextWindow;
          }
          if (tokenUsage.contextTokens !== undefined) {
            proc.lastContextTokens = tokenUsage.contextTokens;
          }
          const enriched: SessionTokenUsage = {
            ...tokenUsage,
            ...(tokenUsage.modelContextWindow === undefined && proc.lastContextWindow !== undefined
              ? { modelContextWindow: proc.lastContextWindow }
              : {}),
          };
          if (this.harnessId === "antigravity" && tokenUsage.scope === "turn") {
            const previous = proc.turnUsage;
            const before = previous?.contextTokens;
            const after = tokenUsage.contextTokens;
            // agy sends no checkpoint notification. Compare only consecutive, same-window
            // samples within this prompt, never a restore snapshot or a new turn.
            if (
              previous &&
              before !== undefined &&
              after !== undefined &&
              after > 0 &&
              before - after >= 16000 &&
              after <= before * 0.6 &&
              previous.modelContextWindow !== undefined &&
              previous.modelContextWindow === tokenUsage.modelContextWindow &&
              tokenUsage.totalTokens > previous.totalTokens &&
              !proc.nativeCompaction &&
              !/^\s*\//.test(proc.activeInput?.prompt ?? "")
            ) {
              callbacks.onContextCompaction?.({
                status: "completed",
                trigger: "auto",
                inferred: true,
                beforeTokens: before,
                afterTokens: after,
              });
            }
            proc.turnUsage = tokenUsage;
          } else if (tokenUsage.scope === "context") {
            delete proc.turnUsage;
          }
          callbacks.onTelemetryUpdate?.({ tokenUsage: enriched });
        }
        break;
      }
      default:
        break;
    }
  }

  private async handleIncomingRequest(
    proc: ActiveAcpProcess,
    method: string,
    params: unknown,
    signal: AbortSignal,
  ): Promise<unknown> {
    if (method === "session/request_permission") {
      return this.handlePermissionRequest(proc, params);
    }

    if (
      method === "elicitation/create" ||
      method === "session/request_elicitation" ||
      method === "session/elicitation"
    ) {
      return this.handleElicitationRequest(proc, params, signal);
    }

    throw new Error(`Unsupported ACP client request method "${method}"`);
  }

  private async handlePermissionRequest(proc: ActiveAcpProcess, params: unknown): Promise<unknown> {
    const root = asRecord(params) ?? {};
    const toolCallRaw = asRecord(root.toolCall) ?? { toolCallId: "unknown", title: "Tool Call" };
    const toolCall =
      normalizeToolCallSummary(toolCallRaw) ??
      toolCallSummarySchema.parse({
        toolCallId: "unknown",
        title: "Tool Call",
        status: "pending",
      });

    const options = normalizePermissionOptions(root.options, "unknown");

    // Only trust the harness-supplied service identity. Titles and rawInput
    // are controlled by tool callers and cannot grant permission.
    const mcp = asRecord(asRecord(asRecord(toolCallRaw._meta)?.koto)?.mcp);
    const once = options.find((option) => option.kind === "allow_once");
    if (
      once &&
      proc.activeInput &&
      proc.kotoMcp?.instructions() &&
      root.sessionId === proc.harnessSessionId &&
      ["other", "mcp", "search", "read"].includes(String(toolCallRaw.kind)) &&
      mcp?.server === "koto" &&
      isLocalTool(mcp.tool)
    ) {
      return { outcome: { outcome: "selected", optionId: once.optionId } };
    }

    const request: HarnessPermissionRequest = {
      harnessSessionId: typeof root.sessionId === "string" ? root.sessionId : proc.harnessSessionId,
      kind: "permission",
      title: toolCall.title,
      toolCall,
      options,
    };

    proc.generation?.endRequest();
    const handler = proc.activeCallbacks?.onPermissionRequest ?? proc.sessionPermissionHandler;
    const decision: HarnessPermissionDecision =
      (proc.activeInput && this.permissionForTurn(proc.activeInput, request)) ??
      (handler !== undefined ? await handler(request) : selectFallbackPermissionDecision(options));

    if (decision.outcome === "selected") {
      const declined = decision.decision === "decline" || decision.optionId === "decline";
      if (declined && toolCall.toolCallId !== "unknown") {
        proc.activeCallbacks?.onToolCallUpdate({
          toolCallId: toolCall.toolCallId,
          status: "cancelled",
          rawOutput: { declined: true },
        });
      }
      return {
        outcome: {
          outcome: "selected",
          optionId: decision.optionId,
        },
      };
    }
    if (toolCall.toolCallId !== "unknown") {
      proc.activeCallbacks?.onToolCallUpdate({
        toolCallId: toolCall.toolCallId,
        status: "cancelled",
        rawOutput: { declined: true },
      });
    }
    return {
      outcome: {
        outcome: "cancelled",
      },
    };
  }

  private async handleElicitationRequest(
    proc: ActiveAcpProcess,
    params: unknown,
    signal: AbortSignal,
  ): Promise<unknown> {
    const root = asRecord(params) ?? {};
    const message = typeof root.message === "string" ? root.message : undefined;
    const title =
      typeof root.title === "string" && root.title.trim().length > 0
        ? root.title.trim()
        : message !== undefined && message.trim().length > 0
          ? message.trim().slice(0, 120)
          : "Input Required";
    const requestedSchema = asRecord(root.requestedSchema) as JsonObject | null;

    const rawOptions = Array.isArray(root.options) ? root.options : [];
    const options: HarnessPermissionOption[] = [];
    for (const opt of rawOptions) {
      const rec = asRecord(opt);
      if (rec && typeof rec.optionId === "string") {
        options.push({
          optionId: rec.optionId,
          name: typeof rec.name === "string" ? rec.name : rec.optionId,
          kind: "choice",
        });
      }
    }

    const request: HarnessPermissionRequest = {
      harnessSessionId: typeof root.sessionId === "string" ? root.sessionId : proc.harnessSessionId,
      kind: "elicitation",
      signal,
      title,
      ...(message !== undefined ? { message } : {}),
      options,
      requestedSchema: formSchema(
        {
          ...requestedSchema,
          ...(Array.isArray(root.questions) ? { questions: root.questions } : {}),
          ...(root.dismissible === true ? { dismissible: true } : {}),
        },
        message ?? title,
        options,
      ),
    };

    proc.generation?.endRequest();
    const handler = proc.activeCallbacks?.onPermissionRequest ?? proc.sessionPermissionHandler;
    if (handler === undefined) {
      return { action: "decline" };
    }

    const decision = await handler(request);
    if (decision.outcome === "elicitation_response") {
      return {
        action: decision.action,
        ...(decision.content !== undefined ? { content: decision.content } : {}),
      };
    }
    if (decision.outcome === "selected") {
      if (decision.decision === "decline") {
        return { action: "decline" };
      }
      return {
        action: "accept",
        ...(decision.responsePayload !== undefined
          ? { content: decision.responsePayload }
          : { content: { selectedOptionId: decision.optionId } }),
      };
    }
    return { action: "cancel" };
  }
}
