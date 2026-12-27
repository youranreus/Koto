/**
 * Locked TypeScript contract for `codex app-server` v2 JSON-RPC 2.0 protocol
 * (aligned with `codex app-server generate-ts` from codex-cli 0.175.0).
 */

export type CodexAskForApproval = "untrusted" | "on-request" | "never";

export type CodexSandboxMode = "read-only" | "workspace-write" | "danger-full-access";

export type CodexSandboxPolicy =
  | { readonly type: "dangerFullAccess" }
  | { readonly type: "readOnly"; readonly networkAccess: boolean }
  | {
      readonly type: "workspaceWrite";
      readonly writableRoots: readonly string[];
      readonly networkAccess: boolean;
      readonly excludeTmpdirEnvVar: boolean;
      readonly excludeSlashTmp: boolean;
    };

export type CodexUserInput = {
  readonly type: "text";
  readonly text: string;
  readonly text_elements: readonly unknown[];
};

export interface CodexInitializeParams {
  readonly clientInfo: {
    readonly name: string;
    readonly title?: string | null;
    readonly version: string;
  };
  readonly capabilities: {
    readonly experimentalApi?: boolean;
  } | null;
}

export interface CodexInitializeResponse {
  readonly userAgent: string;
  readonly codexHome?: string;
  readonly platformFamily?: string;
  readonly platformOs?: string;
}

export type CodexReasoningEffort = string;

export interface CodexReasoningEffortOption {
  readonly reasoningEffort: CodexReasoningEffort;
  readonly description: string;
}

export interface CodexModel {
  readonly serviceTiers?: readonly { readonly id: string }[];
  readonly additionalSpeedTiers?: readonly string[];
  readonly id: string;
  readonly model: string;
  readonly displayName: string;
  readonly description: string;
  readonly hidden: boolean;
  readonly supportedReasoningEfforts: readonly CodexReasoningEffortOption[];
  readonly defaultReasoningEffort: CodexReasoningEffort;
  readonly isDefault: boolean;
}

export interface CodexModelListParams {
  readonly modelProvider?: string | null;
  readonly cursor?: string | null;
  readonly limit?: number | null;
  readonly includeHidden?: boolean | null;
}

export interface CodexModelListResponse {
  readonly data: readonly CodexModel[];
  readonly nextCursor: string | null;
}

export interface CodexAccountReadResponse {
  readonly account?: {
    readonly type?: string;
    readonly email?: string | null;
    readonly planType?: string | null;
  } | null;
  readonly requiresOpenaiAuth?: boolean;
}

export interface CodexThread {
  readonly id: string;
  readonly cwd?: string;
  readonly name?: string | null;
  readonly preview?: string;
  readonly updatedAt?: number;
}

export interface CodexThreadStartParams {
  readonly model?: string | null;
  readonly cwd?: string | null;
  readonly approvalPolicy?: CodexAskForApproval | null;
  readonly sandbox?: CodexSandboxMode | null;
  readonly ephemeral?: boolean | null;
}

export interface CodexThreadStartResponse {
  readonly thread: CodexThread;
  readonly model?: string;
  readonly cwd?: string;
}

export interface CodexThreadResumeParams {
  readonly threadId: string;
  readonly model?: string | null;
  readonly cwd?: string | null;
  readonly approvalPolicy?: CodexAskForApproval | null;
  readonly sandbox?: CodexSandboxMode | null;
}

export interface CodexThreadResumeResponse {
  readonly thread: CodexThread;
  readonly model?: string;
  readonly cwd?: string;
}

export interface CodexThreadListParams {
  readonly cwd?: string | null;
  readonly limit?: number | null;
}

export interface CodexThreadListResponse {
  readonly data: readonly CodexThread[];
}

export type CodexTurnStatus = "completed" | "interrupted" | "failed" | "inProgress";

export interface CodexTurnError {
  readonly message: string;
}

export interface CodexTurn {
  readonly id: string;
  readonly status: CodexTurnStatus;
  readonly error?: CodexTurnError | null;
}

export interface CodexTurnStartParams {
  readonly threadId: string;
  readonly input: readonly CodexUserInput[];
  readonly cwd?: string | null;
  readonly approvalPolicy?: CodexAskForApproval | null;
  readonly sandboxPolicy?: CodexSandboxPolicy | null;
  readonly model?: string | null;
  readonly serviceTier?: string | null;
  readonly effort?: CodexReasoningEffort | null;
}

export interface CodexTurnStartResponse {
  readonly turn: CodexTurn;
}

export interface CodexTurnSteerParams {
  readonly threadId: string;
  readonly input: readonly CodexUserInput[];
  readonly expectedTurnId: string;
}

export interface CodexTurnSteerResponse {
  readonly turnId: string;
}

export interface CodexTurnInterruptParams {
  readonly threadId: string;
  readonly turnId: string;
}

export interface CodexTurnStartedNotification {
  readonly threadId: string;
  readonly turn: CodexTurn;
}

export interface CodexTurnCompletedNotification {
  readonly threadId: string;
  readonly turn: CodexTurn;
}

export interface CodexAgentMessageDeltaNotification {
  readonly threadId: string;
  readonly turnId: string;
  readonly itemId: string;
  readonly delta: string;
}

export interface CodexReasoningDeltaNotification {
  readonly threadId: string;
  readonly turnId: string;
  readonly itemId: string;
  readonly delta: string;
}

export type CodexTurnPlanStepStatus = "pending" | "inProgress" | "completed";

export interface CodexTurnPlanStep {
  readonly step: string;
  readonly status: CodexTurnPlanStepStatus;
}

export interface CodexTurnPlanUpdatedNotification {
  readonly threadId: string;
  readonly turnId: string;
  readonly explanation: string | null;
  readonly plan: readonly CodexTurnPlanStep[];
}

export interface CodexTurnDiffUpdatedNotification {
  readonly threadId: string;
  readonly turnId: string;
  readonly diff: string;
}

export interface CodexTokenUsageBreakdown {
  readonly totalTokens: number;
  readonly inputTokens: number;
  readonly cachedInputTokens?: number;
  readonly cacheWriteInputTokens?: number;
  readonly outputTokens: number;
  readonly reasoningOutputTokens?: number;
}

export interface CodexThreadTokenUsage {
  readonly total: CodexTokenUsageBreakdown;
  readonly last?: CodexTokenUsageBreakdown;
  readonly modelContextWindow?: number | null;
}

export interface CodexThreadTokenUsageUpdatedNotification {
  readonly threadId: string;
  readonly turnId: string;
  readonly tokenUsage: CodexThreadTokenUsage;
}

export interface CodexRateLimitWindow {
  readonly usedPercent: number;
  readonly windowDurationMins?: number | null;
  readonly resetsAt?: number | null;
}

export interface CodexRateLimitSnapshot {
  readonly limitId?: string | null;
  readonly limitName?: string | null;
  readonly planType?: string | null;
  readonly primary?: CodexRateLimitWindow | null;
  readonly secondary?: CodexRateLimitWindow | null;
}

export interface CodexAccountRateLimitsUpdatedNotification {
  readonly rateLimits: CodexRateLimitSnapshot;
}

export type CodexCommandExecutionApprovalDecision =
  | "accept"
  | "acceptForSession"
  | "decline"
  | "cancel";

export interface CodexCommandExecutionRequestApprovalParams {
  readonly kind?: string;
  readonly threadId: string;
  readonly turnId: string;
  readonly itemId: string;
  readonly reason?: string | null;
  readonly command?: string | null;
  readonly cwd?: string | null;
  readonly commandActions?: readonly CodexCommandAction[] | null;
}

export type CodexCommandAction =
  | {
      readonly type: "read";
      readonly command: string;
      readonly name: string;
      readonly path: string;
    }
  | { readonly type: "listFiles"; readonly command: string; readonly path: string | null }
  | {
      readonly type: "search";
      readonly command: string;
      readonly query: string | null;
      readonly path: string | null;
    }
  | { readonly type: "unknown"; readonly command: string };

export interface CodexFileUpdateChange {
  readonly path: string;
  readonly kind:
    | { readonly type: "add" }
    | { readonly type: "delete" }
    | { readonly type: "update"; readonly move_path?: string | null };
  readonly diff?: string;
}

export interface CodexCommandExecutionOutputDeltaNotification {
  readonly threadId: string;
  readonly turnId: string;
  readonly itemId: string;
  readonly delta: string;
}

export interface CodexFileChangePatchUpdatedNotification {
  readonly threadId: string;
  readonly turnId: string;
  readonly itemId: string;
  readonly changes: readonly CodexFileUpdateChange[];
}

export interface CodexMcpToolCallProgressNotification {
  readonly threadId: string;
  readonly turnId: string;
  readonly itemId: string;
  readonly message: string;
}

export interface CodexCommandExecutionRequestApprovalResponse {
  readonly decision: CodexCommandExecutionApprovalDecision;
}

export type CodexFileChangeApprovalDecision = "accept" | "acceptForSession" | "decline" | "cancel";

export interface CodexFileChangeRequestApprovalParams {
  readonly threadId: string;
  readonly turnId: string;
  readonly itemId: string;
  readonly reason?: string | null;
  readonly grantRoot?: string | null;
}

export interface CodexFileChangeRequestApprovalResponse {
  readonly decision: CodexFileChangeApprovalDecision;
}

export interface CodexToolRequestUserInputQuestion {
  readonly id: string;
  readonly header?: string;
  readonly question: string;
  readonly options?:
    | readonly {
        readonly label: string;
        readonly description?: string;
      }[]
    | null;
}

export interface CodexToolRequestUserInputParams {
  readonly threadId: string;
  readonly turnId: string;
  readonly itemId: string;
  readonly questions: readonly CodexToolRequestUserInputQuestion[];
}

export interface CodexToolRequestUserInputResponse {
  readonly answers: Record<string, { readonly answers: readonly string[] }>;
}

export interface CodexMcpServerElicitationRequestParams {
  readonly threadId: string;
  readonly turnId: string | null;
  readonly serverName: string;
  readonly mode: string;
  readonly message: string;
  readonly requestedSchema?: Record<string, unknown>;
}

export interface CodexMcpServerElicitationRequestResponse {
  readonly action: "accept" | "decline" | "cancel";
  readonly content: unknown | null;
  readonly _meta: unknown | null;
}
