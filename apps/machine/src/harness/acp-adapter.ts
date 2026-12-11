import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import {
  type HarnessCapabilities,
  type HarnessId,
  harnessCapabilitiesSchema,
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
  HarnessPromptCallbacks,
  HarnessPromptInput,
  HarnessPromptResult,
  HarnessResumeSessionInput,
  HarnessSessionHandle,
  HarnessToolCallUpdate,
} from "./adapter.ts";
import { asRecord, formatAttachmentFallbackNote } from "./shared.ts";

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
  runtimeMode: RuntimeMode;
  readonly client: AcpJsonRpcClient;
  readonly capabilities: HarnessCapabilities;
  activeCallbacks: HarnessPromptCallbacks | null;
  sessionPermissionHandler?: HarnessPermissionHandler;
  onProcessExit?: (error: Error) => void;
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

/**
 * First-class ACP v1 HarnessAdapter targeting Antigravity (`agy acp`) by default.
 * Spawns one isolated ACP child process per active Coding Session so idle unload (20m)
 * and crash isolation remain clean and deterministic.
 */
export class AcpHarnessAdapter implements HarnessAdapter {
  readonly harnessId: HarnessId;

  private readonly command: string;
  private readonly args: readonly string[];
  private readonly getEnv: () => NodeJS.ProcessEnv;
  private readonly clientName: string;
  private readonly clientVersion: string;
  private readonly initTimeoutMs: number;
  private readonly promptTimeoutMs: number;

  private readonly processes = new Map<string, ActiveAcpProcess>();

  constructor(options: AcpHarnessAdapterOptions = {}) {
    this.harnessId = options.harnessId ?? "antigravity";
    this.command = options.command ?? DEFAULT_AGY_ACP_COMMAND;
    this.args = options.args ?? [...DEFAULT_AGY_ACP_ARGS];
    this.getEnv = options.getEnv ?? (() => ({ ...process.env }));
    this.clientName = options.clientName ?? "koto-machine";
    this.clientVersion = options.clientVersion ?? "0.1.0";
    this.initTimeoutMs = options.initTimeoutMs ?? 30_000;
    this.promptTimeoutMs = options.promptTimeoutMs ?? 0; // active turns are not artificially timed out
  }

  getDefaultCapabilities(): HarnessCapabilities {
    return createDefaultAcpCapabilities();
  }

  isSessionLoaded(sessionId: string): boolean {
    return this.processes.get(sessionId)?.client.isAlive() ?? false;
  }

  async createSession(input: HarnessCreateSessionInput): Promise<HarnessSessionHandle> {
    return this.openSession(input, async (proc) => {
      const result = (await proc.client.request(
        "session/new",
        {
          cwd: input.cwd,
          mcpServers: [],
          _meta: {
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
      return harnessSessionId;
    });
  }

  async resumeSession(input: HarnessResumeSessionInput): Promise<HarnessSessionHandle> {
    return this.openSession(input, async (proc) => {
      const method = proc.capabilities.resumeSession ? "session/resume" : "session/load";
      await proc.client.request(
        method,
        {
          sessionId: input.harnessSessionId,
          cwd: input.cwd,
          mcpServers: [],
          _meta: {
            koto: {
              interactionMode: input.interactionMode,
              runtimeMode: input.runtimeMode,
            },
          },
        },
        this.initTimeoutMs,
      );
      return input.harnessSessionId;
    });
  }

  async loadSession(input: HarnessResumeSessionInput): Promise<HarnessSessionHandle> {
    return this.openSession(input, async (proc) => {
      await proc.client.request(
        "session/load",
        {
          sessionId: input.harnessSessionId,
          cwd: input.cwd,
          mcpServers: [],
          _meta: {
            koto: {
              interactionMode: input.interactionMode,
              runtimeMode: input.runtimeMode,
            },
          },
        },
        this.initTimeoutMs,
      );
      return input.harnessSessionId;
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

  async prompt(
    input: HarnessPromptInput,
    callbacks: HarnessPromptCallbacks,
  ): Promise<HarnessPromptResult> {
    const proc = this.processes.get(input.sessionId);
    if (proc === undefined || !proc.client.isAlive()) {
      throw new Error(`ACP process for session "${input.sessionId}" is not loaded`);
    }

    proc.runtimeMode = input.runtimeMode;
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

  private async openSession(
    input: {
      readonly sessionId: string;
      readonly cwd: string;
      readonly runtimeMode: RuntimeMode;
      readonly onProcessExit?: (error: Error) => void;
      readonly onPermissionRequest?: HarnessPermissionHandler;
    },
    attach: (proc: ActiveAcpProcess) => Promise<string>,
  ): Promise<HarnessSessionHandle> {
    await this.unloadSession(input.sessionId);

    const proc = await this.spawnAndInitialize({
      sessionId: input.sessionId,
      cwd: input.cwd,
      runtimeMode: input.runtimeMode,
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

  private async spawnAndInitialize(params: {
    readonly sessionId: string;
    readonly cwd: string;
    readonly runtimeMode: RuntimeMode;
    readonly onProcessExit?: (error: Error) => void;
    readonly onPermissionRequest?: HarnessPermissionHandler;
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
      const activeProc: ActiveAcpProcess = {
        sessionId: params.sessionId,
        harnessSessionId: "",
        cwd: params.cwd,
        runtimeMode: params.runtimeMode,
        client,
        capabilities,
        activeCallbacks: null,
        ...(params.onPermissionRequest !== undefined
          ? { sessionPermissionHandler: params.onPermissionRequest }
          : {}),
        ...(params.onProcessExit !== undefined ? { onProcessExit: params.onProcessExit } : {}),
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
    const callbacks = proc.activeCallbacks;
    if (callbacks === null) {
      return;
    }
    const root = asRecord(params);
    const update = asRecord(root?.update);
    if (update === null) {
      return;
    }

    const updateKind = update.sessionUpdate;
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

    const options = normalizePermissionOptions(root.options, "allow_once");

    const request: HarnessPermissionRequest = {
      harnessSessionId: typeof root.sessionId === "string" ? root.sessionId : proc.harnessSessionId,
      kind: "permission",
      title: toolCall.title,
      toolCall,
      options,
    };

    const handler = proc.activeCallbacks?.onPermissionRequest ?? proc.sessionPermissionHandler;
    const decision: HarnessPermissionDecision =
      handler !== undefined ? await handler(request) : selectFallbackPermissionDecision(options);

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
