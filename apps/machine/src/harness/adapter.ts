import type {
  AttachmentKind,
  GenerationSpeed,
  ContextCompactionStatus,
  ContextCompactionTrigger,
  HarnessAccountInfo,
  HarnessAuthSource,
  HarnessCapabilities,
  HarnessId,
  HarnessModelInfo,
  HarnessProbeStatus,
  HarnessThinkingOption,
  InteractionMode,
  JsonObject,
  JsonValue,
  RuntimeMode,
  RuntimeRequestDecision,
  RuntimeRequestKind,
  SessionDiffFileSummary,
  SessionPlanStep,
  SessionQuotaTelemetry,
  SessionTokenUsage,
  ToolCallStatus,
  ToolCallSummary,
} from "@koto/protocol";

export class HarnessProcessCrashError extends Error {
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stderrTail: string;

  constructor(
    message: string,
    exitCode: number | null = null,
    signal: NodeJS.Signals | null = null,
    stderrTail = "",
  ) {
    super(message);
    this.name = "HarnessProcessCrashError";
    this.exitCode = exitCode;
    this.signal = signal;
    this.stderrTail = stderrTail;
  }
}

export class HarnessUnresumableContextError extends Error {
  readonly harnessId: HarnessId;
  readonly harnessSessionId: string;

  constructor(harnessId: HarnessId, harnessSessionId: string, message: string) {
    super(message);
    this.name = "HarnessUnresumableContextError";
    this.harnessId = harnessId;
    this.harnessSessionId = harnessSessionId;
  }
}

export interface HarnessToolCallUpdate {
  readonly toolCallId: string;
  readonly title?: string;
  readonly kind?: string;
  readonly status?: ToolCallStatus;
  readonly rawInput?: JsonValue;
  readonly rawOutput?: JsonValue;
}

export interface HarnessPermissionOption {
  readonly optionId: string;
  readonly name: string;
  readonly kind: string;
  readonly decision?: RuntimeRequestDecision;
}

/**
 * Normalized representation of an interactive permission/approval or structured elicitation
 * request from a Harness.
 */
export interface HarnessPermissionRequest {
  readonly childThreadId?: string;
  readonly harnessSessionId: string;
  readonly kind?: RuntimeRequestKind;
  readonly title?: string;
  readonly message?: string;
  readonly toolCall?: ToolCallSummary;
  readonly options: readonly HarnessPermissionOption[];
  readonly requestedSchema?: JsonObject;
  readonly asyncSourceId?: string;
  readonly signal?: AbortSignal;
}

export type HarnessPermissionDecision =
  | {
      readonly outcome: "selected";
      readonly optionId: string;
      readonly decision?: RuntimeRequestDecision;
      readonly responsePayload?: JsonObject;
    }
  | {
      readonly outcome: "elicitation_response";
      readonly action: "accept" | "decline" | "cancel";
      readonly content?: JsonObject;
    }
  | { readonly outcome: "cancelled" };

export type HarnessPermissionHandler = (
  request: HarnessPermissionRequest,
) => Promise<HarnessPermissionDecision>;

export interface HarnessProbeOptions {
  readonly timeoutMs?: number;
  readonly cwd?: string;
}

export interface HarnessProbeResult {
  readonly status: HarnessProbeStatus;
  readonly statusMessage?: string;
  readonly installHint?: string;
  readonly resolvedCliPath?: string;
  readonly version?: string;
  readonly authSource?: HarnessAuthSource;
  readonly account?: HarnessAccountInfo;
  readonly detectedHomeDir?: string;
  readonly models: readonly HarnessModelInfo[];
  readonly detectedDefaultModel?: string;
  readonly detectedDefaultThinkingLevel?: string;
  readonly capabilities: HarnessCapabilities;
}

export interface HarnessSessionModelConfigState {
  readonly model?: string;
  readonly thinkingLevel?: string;
  readonly availableThinkingLevels?: readonly HarnessThinkingOption[];
}

export interface HarnessUpdateSessionConfigInput {
  readonly sessionId: string;
  readonly harnessSessionId: string;
  readonly model?: string;
  readonly thinkingLevel?: string | null;
}

export interface HarnessRuntimeConfigOverride {
  readonly cliPath?: string;
  readonly cliArgs?: readonly string[];
  readonly homeDir?: string;
  readonly env?: Readonly<Record<string, string>>;
}

export interface HarnessRuntimeContext {
  /** Allows ACP to render the turn again after negotiating model settings. */
  readonly fields?: {
    readonly interaction: string;
    readonly permissions: string;
    readonly branch: string | undefined;
    readonly title: string;
  };
  readonly stable: string;
  readonly projectInstructions?: string;
  readonly dynamic: string;
}

export interface KotoMcp {
  readonly enableDynamicDiscovery?: () => void;
  readonly command: string;
  readonly args: string[];
  readonly env: Record<string, string>;
  readonly instructions: () => string | undefined;
}

export interface HarnessCreateSessionInput {
  readonly contextWindow?: string;
  readonly kotoMcp?: KotoMcp;
  readonly runtimeContext?: HarnessRuntimeContext;
  readonly sessionId: string;
  readonly cwd: string;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: InteractionMode;
  readonly model?: string;
  readonly thinkingLevel?: string;
  readonly onProcessExit?: (error: Error) => void;
  readonly onPermissionRequest?: HarnessPermissionHandler;
  readonly onModelConfigUpdate?: (update: HarnessSessionModelConfigState) => void;
}

export interface HarnessResumeSessionInput {
  readonly contextWindow?: string;
  readonly kotoMcp?: KotoMcp;
  readonly runtimeContext?: HarnessRuntimeContext;
  readonly sessionId: string;
  readonly harnessSessionId: string;
  readonly cwd: string;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: InteractionMode;
  readonly model?: string;
  readonly thinkingLevel?: string;
  readonly onProcessExit?: (error: Error) => void;
  readonly onPermissionRequest?: HarnessPermissionHandler;
  readonly onModelConfigUpdate?: (update: HarnessSessionModelConfigState) => void;
}

export interface HarnessSessionHandle {
  readonly harnessId: HarnessId;
  readonly harnessSessionId: string;
  readonly capabilities: HarnessCapabilities;
  readonly model?: string;
  readonly thinkingLevel?: string;
  readonly availableThinkingLevels?: readonly HarnessThinkingOption[];
}

export interface HarnessExternalSessionInfo {
  readonly harnessSessionId: string;
  readonly cwd?: string;
  readonly title?: string;
  readonly updatedAt?: string;
}

export interface HarnessPromptAttachment {
  /** UTF-16 position in the original prompt. Unpositioned files follow the text. */
  readonly offset?: number;
  readonly attachmentId: string;
  readonly filename: string;
  readonly mimeType: string;
  readonly kind: AttachmentKind;
  readonly sizeBytes: number;
  readonly filePath: string;
  readonly textPreview?: string;
}

export type HarnessCompactInput = Pick<
  HarnessPromptInput,
  "sessionId" | "harnessSessionId" | "runtimeMode" | "interactionMode"
>;

export interface HarnessPromptInput {
  readonly previousPlan?: readonly SessionPlanStep[] | undefined;
  readonly kotoMcp?: KotoMcp;
  readonly runtimeContext?: HarnessRuntimeContext;
  readonly sessionId: string;
  readonly harnessSessionId: string;
  readonly prompt: string;
  readonly attachments?: readonly HarnessPromptAttachment[];
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: InteractionMode;
  readonly model?: string;
  readonly contextWindow?: string;
  readonly fastMode?: boolean;
  readonly thinkingLevel?: string;
}

export interface HarnessPlanUpdate {
  readonly explanation?: string;
  readonly steps: readonly SessionPlanStep[];
}

export interface HarnessContextCompactionUpdate {
  readonly itemId?: string;
  readonly status: ContextCompactionStatus;
  readonly trigger?: ContextCompactionTrigger;
  readonly inferred?: boolean;
  readonly beforeTokens?: number;
  readonly afterTokens?: number;
  readonly errorMessage?: string;
}

export interface HarnessDiffUpdate {
  readonly diffHash: string;
  readonly files: readonly SessionDiffFileSummary[];
  readonly totalAdditions: number;
  readonly totalDeletions: number;
}

export type HarnessTelemetryUpdate = {
  readonly tokenUsage?: SessionTokenUsage;
  readonly quota?: SessionQuotaTelemetry;
} & (
  | { readonly generationSpeed?: never; readonly generationSpeedFinal?: never }
  | {
      // A null reading explicitly clears the live draft or the final result.
      readonly generationSpeed: Omit<GenerationSpeed, "turnId"> | null;
      readonly generationSpeedFinal?: true;
    }
);

export interface MessageTarget {
  itemId: string;
  replace?: boolean;
}
export interface HarnessPromptCallbacks {
  readonly onChildEvent?: (threadId: string, parentId: string, event: unknown) => void;
  readonly onTextDelta: (delta: string, target?: MessageTarget) => void;
  readonly onThinkingDelta: (delta: string, target?: MessageTarget) => void;
  readonly onToolCall: (toolCall: ToolCallSummary) => void;
  readonly onToolCallUpdate: (toolCallUpdate: HarnessToolCallUpdate) => void;
  readonly onPlanUpdate?: (update: HarnessPlanUpdate) => void;
  readonly onContextCompaction?: (update: HarnessContextCompactionUpdate) => void;
  readonly onDiffUpdate?: (update: HarnessDiffUpdate) => void;
  readonly onTelemetryUpdate?: (update: HarnessTelemetryUpdate) => void;
  readonly onPermissionRequest?: HarnessPermissionHandler;
}

export interface HarnessPromptResult {
  readonly fastModeUnavailable?: boolean;
  readonly stopReason: string;
  readonly rawResult?: JsonValue;
}

/**
 * Unified HarnessAdapter contract (ADR-0004).
 * Enforces the 1 Coding Session <-> 1 Harness lifecycle invariant.
 */
export interface HarnessAdapter {
  generateTitle?(
    prompt: string,
    model: string | undefined,
    controller: AbortController,
  ): Promise<string>;
  readonly harnessId: HarnessId;
  getDefaultCapabilities(): HarnessCapabilities;
  supportsStrategy?(
    caps: HarnessCapabilities,
    runtime: RuntimeMode,
    interaction: InteractionMode,
  ): boolean;
  configureRuntime?(config: HarnessRuntimeConfigOverride): void;
  readSubscriptionUsage?(
    expected?: import("@koto/protocol").HarnessAccountInfo,
  ): Promise<import("@koto/protocol").SubscriptionWindow[] | null>;
  probe?(options?: HarnessProbeOptions): Promise<HarnessProbeResult>;
  forkSession?(input: HarnessCreateSessionInput, sourceId: string): Promise<HarnessSessionHandle>;
  createSession(input: HarnessCreateSessionInput): Promise<HarnessSessionHandle>;
  resumeSession(input: HarnessResumeSessionInput): Promise<HarnessSessionHandle>;
  loadSession?(input: HarnessResumeSessionInput): Promise<HarnessSessionHandle>;
  listSessions?(cwd?: string): Promise<readonly HarnessExternalSessionInfo[]>;
  updateSessionConfig?(
    input: HarnessUpdateSessionConfigInput,
  ): Promise<HarnessSessionModelConfigState>;
  compactContext?(
    input: HarnessCompactInput,
    callbacks: HarnessPromptCallbacks,
  ): Promise<HarnessPromptResult>;
  prompt(
    input: HarnessPromptInput,
    callbacks: HarnessPromptCallbacks,
  ): Promise<HarnessPromptResult>;
  cancel(sessionId: string, harnessSessionId: string): Promise<void>;
  /**
   * Optional native mid-turn steer capability.
   * Explicit steer requests fail when unavailable. Automatic delivery may queue.
   */
  steerTurn?(
    sessionId: string,
    harnessSessionId: string,
    prompt: string,
    attachments?: readonly HarnessPromptAttachment[],
  ): Promise<void>;
  unloadSession(sessionId: string): Promise<void>;
  needsWindowReload?(sessionId: string, window: string): boolean;
  isSessionLoaded(sessionId: string): boolean;
  dispose(): Promise<void>;
}
