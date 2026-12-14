import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import {
  type HarnessCapabilities,
  type HarnessId,
  type HarnessModelInfo,
  type HarnessThinkingOption,
  harnessCapabilitiesSchema,
  harnessModelInfoSchema,
  harnessThinkingOptionSchema,
  type JsonObject,
  type JsonValue,
  type RuntimeMode,
  type RuntimeRequestDecision,
  type ToolCallStatus,
  type ToolCallSummary,
  toolCallSummarySchema,
} from "@koto/protocol";
import { AcpJsonRpcClient, type AcpProcessCrashError } from "./acp-jsonrpc.ts";
import type {
  HarnessAdapter,
  HarnessCreateSessionInput,
  HarnessExternalSessionInfo,
  HarnessPermissionDecision,
  HarnessPermissionHandler,
  HarnessPermissionOption,
  HarnessPermissionRequest,
  HarnessProbeOptions,
  HarnessProbeResult,
  HarnessPromptCallbacks,
  HarnessPromptInput,
  HarnessPromptResult,
  HarnessResumeSessionInput,
  HarnessRuntimeConfigOverride,
  HarnessSessionHandle,
  HarnessSessionModelConfigState,
  HarnessToolCallUpdate,
  HarnessUpdateSessionConfigInput,
} from "./adapter.ts";
import {
  asRecord,
  formatAttachmentFallbackNote,
  formatThinkingLevelLabel,
  isAuthErrorMessage,
  resolveExecutablePath,
} from "./shared.ts";

export interface AcpHarnessAdapterOptions {
  readonly harnessId?: HarnessId;
  readonly command?: string;
  readonly args?: readonly string[];
  readonly getEnv?: () => NodeJS.ProcessEnv;
  readonly clientName?: string;
  readonly clientVersion?: string;
  readonly initTimeoutMs?: number;
  readonly promptTimeoutMs?: number;
}

interface ActiveAcpProcess {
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
    case "cancelled":
    case "canceled":
      return "cancelled";
    default:
      return "in_progress";
  }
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
  const kind = typeof raw.kind === "string" && raw.kind.length > 0 ? raw.kind : undefined;
  const status = normalizeToolCallStatus(raw.status);
  const rawInput = raw.rawInput !== undefined ? (raw.rawInput as JsonValue) : undefined;
  const rawOutput = raw.rawOutput !== undefined ? (raw.rawOutput as JsonValue) : undefined;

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
  const kind = typeof raw.kind === "string" && raw.kind.length > 0 ? raw.kind : undefined;
  const status = raw.status !== undefined ? normalizeToolCallStatus(raw.status) : undefined;
  const rawInput = raw.rawInput !== undefined ? (raw.rawInput as JsonValue) : undefined;
  const rawOutput = raw.rawOutput !== undefined ? (raw.rawOutput as JsonValue) : undefined;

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
  private command: string;
  private args: readonly string[];
  private readonly getEnv: () => NodeJS.ProcessEnv;
  private readonly clientName: string;
  private readonly clientVersion: string;
  private readonly initTimeoutMs: number;
  private readonly promptTimeoutMs: number;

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
  }

  configureRuntime(config: HarnessRuntimeConfigOverride): void {
    this.command = config.cliPath ?? this.defaultCommand;
    this.args = config.cliArgs !== undefined ? [...config.cliArgs] : [...this.defaultArgs];
  }

  getDefaultCapabilities(): HarnessCapabilities {
    return createDefaultAcpCapabilities();
  }

  async probe(options?: HarnessProbeOptions): Promise<HarnessProbeResult> {
    const env = sanitizeAcpSpawnEnv(this.getEnv());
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

      return {
        status: "ready",
        resolvedCliPath,
        ...(version !== undefined ? { version } : {}),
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
      const extras = this.sessionExtras(proc.capabilities);
      const result = (await proc.client.request(
        "session/new",
        {
          cwd: input.cwd,
          mcpServers: extras.mcpServers,
          _meta: {
            ...extras.meta,
            koto: {
              interactionMode: input.interactionMode,
              runtimeMode: input.runtimeMode,
            },
          },
        },
        this.initTimeoutMs,
      )) as Record<string, unknown>;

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
    return this.attachExistingSession(input, (proc) =>
      proc.capabilities.resumeSession ? "session/resume" : "session/load",
    );
  }

  async loadSession(input: HarnessResumeSessionInput): Promise<HarnessSessionHandle> {
    return this.attachExistingSession(input, () => "session/load");
  }

  private async attachExistingSession(
    input: HarnessResumeSessionInput,
    resolveMethod: (proc: ActiveAcpProcess) => "session/resume" | "session/load",
  ): Promise<HarnessSessionHandle> {
    return this.openSession(input, async (proc) => {
      const extras = this.sessionExtras(proc.capabilities);
      const result = (await proc.client.request(
        resolveMethod(proc),
        {
          sessionId: input.harnessSessionId,
          cwd: input.cwd,
          mcpServers: extras.mcpServers,
          _meta: {
            ...extras.meta,
            koto: {
              interactionMode: input.interactionMode,
              runtimeMode: input.runtimeMode,
            },
          },
        },
        this.initTimeoutMs,
      )) as Record<string, unknown> | undefined;
      if (typeof result?.sessionId === "string" && result.sessionId !== input.harnessSessionId) {
        throw new Error("未能恢复原会话，请检查会话记录后重试");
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
          env: sanitizeAcpSpawnEnv(this.getEnv()),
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

  protected sessionExtras(_caps: HarnessCapabilities): {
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
    proc.activeInput = input;
    proc.activeCallbacks = callbacks;
    try {
      const promptBlocks: Array<Record<string, unknown>> = [];
      if (input.prompt.length > 0) {
        promptBlocks.push({ type: "text", text: input.prompt });
      }
      for (const attachment of input.attachments ?? []) {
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

      const rawResult = await proc.client.request(
        "session/prompt",
        {
          sessionId: input.harnessSessionId,
          prompt: promptBlocks,
          _meta: {
            koto: {
              interactionMode: input.interactionMode,
              runtimeMode: input.runtimeMode,
            },
          },
        },
        this.promptTimeoutMs,
      );
      const rec = asRecord(rawResult);
      const stopReason =
        typeof rec?.stopReason === "string" && rec.stopReason.length > 0
          ? rec.stopReason
          : "end_turn";
      return {
        stopReason,
        ...(rawResult !== undefined ? { rawResult: rawResult as JsonValue } : {}),
      };
    } finally {
      if (proc.activeCallbacks === callbacks) {
        delete proc.activeInput;
        proc.activeCallbacks = null;
      }
    }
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
      env: sanitizeAcpSpawnEnv(this.getEnv()),
      requestTimeoutMs: this.initTimeoutMs,
      onNotification: (method, notifParams) => {
        if (procRef !== null) {
          this.handleNotification(procRef, method, notifParams);
        }
      },
      onRequest: async (method, reqParams) => {
        if (procRef === null) {
          return { outcome: { outcome: "cancelled" } };
        }
        return this.handleIncomingRequest(procRef, method, reqParams);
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
      const activeProc: ActiveAcpProcess = {
        sessionId: params.sessionId,
        harnessSessionId: "",
        cwd: params.cwd,
        client,
        capabilities,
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
    if (updateKind === "config_option_update" || updateKind === "config_options_update") {
      const rawOptions = update.configOptions ?? update.config_options;
      if (Array.isArray(rawOptions)) {
        this.ingestParsedConfigState(proc, parseAcpConfigState(rawOptions), true);
      }
      return;
    }

    const callbacks = proc.activeCallbacks;
    if (callbacks === null) {
      return;
    }

    switch (updateKind) {
      case "agent_message_chunk": {
        const text = extractTextFromContent(update.content);
        if (text.length > 0) {
          callbacks.onTextDelta(text);
        }
        break;
      }
      case "agent_thought_chunk": {
        const text = extractTextFromContent(update.content);
        if (text.length > 0) {
          callbacks.onThinkingDelta(text);
        }
        break;
      }
      case "tool_call": {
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
      default:
        break;
    }
  }

  private async handleIncomingRequest(
    proc: ActiveAcpProcess,
    method: string,
    params: unknown,
  ): Promise<unknown> {
    if (method === "session/request_permission") {
      return this.handlePermissionRequest(proc, params);
    }

    if (
      method === "elicitation/create" ||
      method === "session/request_elicitation" ||
      method === "session/elicitation"
    ) {
      return this.handleElicitationRequest(proc, params);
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

    const request: HarnessPermissionRequest = {
      harnessSessionId: typeof root.sessionId === "string" ? root.sessionId : proc.harnessSessionId,
      kind: "permission",
      title: toolCall.title,
      toolCall,
      options,
    };

    const handler = proc.activeCallbacks?.onPermissionRequest ?? proc.sessionPermissionHandler;
    const decision: HarnessPermissionDecision =
      (proc.activeInput && this.permissionForTurn(proc.activeInput, request)) ??
      (handler !== undefined ? await handler(request) : selectFallbackPermissionDecision(options));

    if (decision.outcome === "selected") {
      return {
        outcome: {
          outcome: "selected",
          optionId: decision.optionId,
        },
      };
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

    const options = normalizePermissionOptions(root.options, "choice");

    const request: HarnessPermissionRequest = {
      harnessSessionId: typeof root.sessionId === "string" ? root.sessionId : proc.harnessSessionId,
      kind: "elicitation",
      title,
      ...(message !== undefined ? { message } : {}),
      options,
      ...(requestedSchema !== null ? { requestedSchema } : {}),
    };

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
