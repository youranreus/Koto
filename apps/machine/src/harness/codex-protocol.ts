import { createHash } from "node:crypto";
import type { DiffFileStatus, SessionDiffFileSummary } from "@koto/protocol";
import type { HarnessDiffUpdate } from "./adapter.ts";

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

export interface CodexThread {
  readonly id: string;
  readonly cwd?: string;
  readonly name?: string | null;
  readonly preview?: string;
  readonly updatedAt?: number;
}

export interface CodexThreadStartParams {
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

function stripDiffPrefix(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (trimmed.startsWith("a/") || trimmed.startsWith("b/")) {
    return trimmed.slice(2);
  }
  return trimmed;
}

/**
 * Parses an aggregated unified diff string (from `turn/diff/updated`) into a compact
 * per-file summary with deterministic `diffHash` per ADR-0008 (never pushing raw diff bytes).
 */
export function parseUnifiedDiffSummary(diff: string): HarnessDiffUpdate {
  const diffHash = createHash("sha256").update(diff, "utf8").digest("hex");
  const lines = diff.split(/\r?\n/);

  interface MutableFile {
    path: string;
    previousPath?: string;
    status: DiffFileStatus;
    additions: number;
    deletions: number;
  }

  const files: MutableFile[] = [];
  let current: MutableFile | null = null;

  const commitCurrent = () => {
    if (current !== null && current.path.length > 0) {
      files.push(current);
    }
    current = null;
  };

  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      commitCurrent();
      const match = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
      const aPath = match?.[1] ?? "";
      const bPath = match?.[2] ?? "";
      current = {
        path: bPath || aPath,
        ...(aPath && bPath && aPath !== bPath ? { previousPath: aPath } : {}),
        status: aPath && bPath && aPath !== bPath ? "renamed" : "modified",
        additions: 0,
        deletions: 0,
      };
      continue;
    }

    if (current === null && line.startsWith("--- ")) {
      const fromPath = line.slice(4).trim();
      current = {
        path: fromPath === "/dev/null" ? "" : stripDiffPrefix(fromPath),
        status: fromPath === "/dev/null" ? "added" : "modified",
        additions: 0,
        deletions: 0,
      };
      continue;
    }

    if (current === null) {
      continue;
    }

    if (line.startsWith("new file mode ")) {
      current.status = "added";
    } else if (line.startsWith("deleted file mode ")) {
      current.status = "deleted";
    } else if (line.startsWith("rename from ")) {
      current.status = "renamed";
      current.previousPath = line.slice("rename from ".length).trim();
    } else if (line.startsWith("rename to ")) {
      current.status = "renamed";
      current.path = line.slice("rename to ".length).trim();
    } else if (line.startsWith("--- ")) {
      const fromPath = line.slice(4).trim();
      if (fromPath === "/dev/null") {
        current.status = "added";
      } else if (current.path.length === 0) {
        current.path = stripDiffPrefix(fromPath);
      }
    } else if (line.startsWith("+++ ")) {
      const toPath = line.slice(4).trim();
      if (toPath === "/dev/null") {
        current.status = "deleted";
      } else {
        current.path = stripDiffPrefix(toPath);
      }
    } else if (line.startsWith("+") && !line.startsWith("+++")) {
      current.additions += 1;
    } else if (line.startsWith("-") && !line.startsWith("---")) {
      current.deletions += 1;
    }
  }

  commitCurrent();

  let totalAdditions = 0;
  let totalDeletions = 0;
  const normalizedFiles: SessionDiffFileSummary[] = files.map((file) => {
    totalAdditions += file.additions;
    totalDeletions += file.deletions;
    return {
      path: file.path,
      ...(file.previousPath !== undefined ? { previousPath: file.previousPath } : {}),
      status: file.status,
      additions: file.additions,
      deletions: file.deletions,
    };
  });

  return {
    diffHash,
    files: normalizedFiles,
    totalAdditions,
    totalDeletions,
  };
}
