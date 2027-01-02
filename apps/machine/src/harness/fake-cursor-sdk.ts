import { randomUUID } from "node:crypto";
import type {
  InteractionUpdate,
  McpServerConfig,
  RunResult,
  SDKModel,
  SdkCredentialStore,
  StoredSdkCredentials,
} from "@cursor/sdk";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { HarnessProcessCrashError } from "./adapter.ts";
import type {
  CursorWorkerClient,
  CursorWorkerContextUsage,
  CursorWorkerOpenInput,
  CursorWorkerRunHandle,
  CursorWorkerSendInput,
  CursorWorkerSteerOutcome,
  CursorWorkerTextGenerateInput,
} from "./cursor-worker-client.ts";

export interface FakeCursorSdkOptions {
  readonly failOpenWithSandboxError?: boolean;
  readonly failSendWithSandboxError?: boolean;
  readonly blockedMcpServers?: readonly string[];
  readonly summarizeError?: string;
  readonly steerOutcome?: CursorWorkerSteerOutcome;
  readonly contextUsage?: CursorWorkerContextUsage | null;
  readonly checkpointedRunIds?: ReadonlySet<string>;
  readonly defaultCheckpointed?: boolean;
  readonly sdkModels?: readonly SDKModel[];
  readonly delaySendStartMs?: number;
  readonly textGenerateHandler?: (
    input: CursorWorkerTextGenerateInput,
    signal?: AbortSignal,
  ) => Promise<RunResult>;
}

export interface FakeCursorRecordedOpen {
  readonly sessionId: number;
  readonly operation: "create" | "resume";
  readonly agentId?: string;
  readonly storeCwd?: string;
  readonly backendUrl?: string;
  readonly options: CursorWorkerOpenInput["options"];
}

export interface FakeCursorRecordedSend {
  readonly sendId: number;
  readonly sessionId: number;
  readonly message: CursorWorkerSendInput["message"];
  readonly options?: CursorWorkerSendInput["options"];
}

export interface FakeCursorSdkRecorder {
  readonly workerClient: CursorWorkerClient;
  readonly store: SdkCredentialStore;
  readonly openCalls: FakeCursorRecordedOpen[];
  readonly sendCalls: FakeCursorRecordedSend[];
  readonly summarizeCalls: number[];
  readonly steerCalls: Array<{ readonly sendId: number; readonly text: string }>;
  readonly cancelCalls: number[];
  readonly closeSessionCalls: number[];
  readonly textGenerateCalls: CursorWorkerTextGenerateInput[];
  readonly checkpointedRunIds: Set<string>;
  triggerCrash(message?: string, exitCode?: number): void;
}

export function createFakeCursorCredentialStore(
  apiKey = "fake-cursor-api-key",
  email = "dev@koto.local",
): SdkCredentialStore {
  let stored: StoredSdkCredentials | undefined = {
    version: 1,
    backendUrl: "https://api.cursor.com",
    apiKey,
    createdAtMs: Date.now(),
    email,
  };
  return {
    async load() {
      return stored;
    },
    async save(credentials) {
      stored = credentials;
    },
    async clear() {
      stored = undefined;
    },
  };
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function extractMessageText(message: CursorWorkerSendInput["message"]): string {
  return typeof message === "string" ? message : message.text;
}

/**
 * Strips prepended `<koto_context>`, `<koto_runtime>` (plus optional Koto MCP instructions),
 * and project instruction blocks so simulated `Reply: <userText>` matches the raw user input.
 */
function stripInjectedRuntimePrefix(text: string): string {
  let rest = text;
  const patterns: readonly RegExp[] = [
    /^<koto_context>[\s\S]*?<\/koto_context>\s*/,
    /^<koto_runtime>[\s\S]*?<\/koto_runtime>(?:\n\nFor permitted local projects[^\n]*)?\s*/,
    /^User project instructions(?: cleared\.[^\n]*|\s*\([^)]*\):[\s\S]*?)\n\n/,
  ];
  let changed = true;
  while (changed) {
    changed = false;
    for (const pattern of patterns) {
      const next = rest.replace(pattern, "");
      if (next !== rest) {
        rest = next;
        changed = true;
      }
    }
  }
  return rest;
}

interface FakeSessionState {
  readonly sessionId: number;
  readonly agentId: string;
  readonly resumed: boolean;
  readonly storeCwd: string | undefined;
}

interface FakeActiveRun {
  readonly sendId: number;
  readonly runId: string;
  readonly agentId: string;
  readonly controller: AbortController;
  readonly steeredTexts: string[];
  readonly rejectCrash: (err: HarnessProcessCrashError) => void;
  readonly steerOutcomeOverride?: CursorWorkerSteerOutcome;
}

/**
 * Outermost Fake Cursor SDK Worker double implementing `CursorWorkerClient`
 * for cross-adapter conformance tests, adapter unit tests, and MachineDaemon integration tests.
 */
export function createFakeCursorSdk(fakeOptions: FakeCursorSdkOptions = {}): FakeCursorSdkRecorder {
  const openCalls: FakeCursorRecordedOpen[] = [];
  const sendCalls: FakeCursorRecordedSend[] = [];
  const summarizeCalls: number[] = [];
  const steerCalls: Array<{ readonly sendId: number; readonly text: string }> = [];
  const cancelCalls: number[] = [];
  const closeSessionCalls: number[] = [];
  const textGenerateCalls: CursorWorkerTextGenerateInput[] = [];
  const checkpointedRunIds = new Set<string>(fakeOptions.checkpointedRunIds ?? []);

  let nextId = 1;
  let alive = true;
  const sessions = new Map<number, FakeSessionState>();
  const activeRuns = new Map<number, FakeActiveRun>();
  const crashListeners = new Set<(error: HarnessProcessCrashError) => void>();

  const triggerCrash = (message = "Simulated Cursor worker crash", exitCode = 42) => {
    alive = false;
    const crashErr = new HarnessProcessCrashError(message, exitCode, null, `${message}\n`);
    const runs = Array.from(activeRuns.values());
    activeRuns.clear();
    sessions.clear();
    for (const run of runs) {
      run.controller.abort();
      run.rejectCrash(crashErr);
    }
    for (const listener of [...crashListeners]) {
      listener(crashErr);
    }
  };

  const checkBlockedMcp = (mcpServers: Record<string, McpServerConfig> | undefined) => {
    if (!fakeOptions.blockedMcpServers?.length || !mcpServers) {
      return;
    }
    const blocked = fakeOptions.blockedMcpServers.filter((name) => name in mcpServers);
    if (blocked.length > 0) {
      const inner = Object.assign(new Error(`Inline MCP servers blocked: ${blocked.join(", ")}`), {
        name: "InlineMcpServersBlockedError",
        servers: blocked.map((name) => ({ name })),
      });
      const outer = new Error("Agent send failed", { cause: inner });
      outer.name = "UnknownAgentError";
      throw outer;
    }
  };

  const workerClient: CursorWorkerClient = {
    async open(input: CursorWorkerOpenInput) {
      alive = true;
      if (
        fakeOptions.failOpenWithSandboxError &&
        input.options.local?.sandboxOptions?.enabled === true
      ) {
        throw new Error("Local sandboxing is not supported on this host (AppArmor)");
      }
      const sessionId = nextId++;
      const agentId =
        input.operation === "resume" && input.agentId
          ? input.agentId
          : `cursor-agent-${randomUUID().slice(0, 8)}`;
      const record: FakeCursorRecordedOpen = {
        sessionId,
        operation: input.operation,
        ...(input.agentId !== undefined ? { agentId: input.agentId } : {}),
        ...(input.storeCwd !== undefined ? { storeCwd: input.storeCwd } : {}),
        ...(input.backendUrl !== undefined ? { backendUrl: input.backendUrl } : {}),
        options: input.options,
      };
      openCalls.push(record);
      sessions.set(sessionId, {
        sessionId,
        agentId,
        resumed: input.operation === "resume",
        storeCwd:
          input.storeCwd ??
          (typeof input.options.local?.cwd === "string" ? input.options.local.cwd : undefined),
      });
      return { sessionId, agentId };
    },

    async send(input: CursorWorkerSendInput, onDelta?: (update: InteractionUpdate) => void) {
      const session = sessions.get(input.sessionId);
      if (session === undefined) {
        throw new Error("Cursor SDK session is not open.");
      }
      if (fakeOptions.delaySendStartMs !== undefined && fakeOptions.delaySendStartMs > 0) {
        await sleep(fakeOptions.delaySendStartMs);
      }
      if (fakeOptions.failSendWithSandboxError) {
        throw new Error("Local sandboxing is not supported on this host (cursorsandbox missing)");
      }
      checkBlockedMcp(input.options?.mcpServers);

      const sendId = nextId++;
      const runId = `cursor-run-${sendId}`;
      sendCalls.push({
        sendId,
        sessionId: input.sessionId,
        message: input.message,
        ...(input.options !== undefined ? { options: input.options } : {}),
      });

      const promptText = extractMessageText(input.message);
      const controller = new AbortController();
      const steeredTexts: string[] = [];

      let resolveRun!: (result: RunResult) => void;
      let rejectRun!: (err: Error) => void;
      const wait = new Promise<RunResult>((resolve, reject) => {
        resolveRun = resolve;
        rejectRun = reject;
      });

      const activeRun: FakeActiveRun = {
        sendId,
        runId,
        agentId: session.agentId,
        controller,
        steeredTexts,
        rejectCrash: rejectRun,
        ...(promptText.includes("STEER_DECLINE")
          ? { steerOutcomeOverride: "revert_to_followup" as const }
          : {}),
      };
      activeRuns.set(sendId, activeRun);

      const emit = (update: InteractionUpdate) => {
        if (!activeRuns.has(sendId)) return;
        onDelta?.(update);
      };

      const execute = async () => {
        try {
          if (promptText.includes("SANDBOX_ERROR")) {
            activeRuns.delete(sendId);
            resolveRun({
              id: runId,
              status: "error",
              error: { message: "Local sandboxing is not supported on this host (AppArmor)" },
            });
            return;
          }

          if (promptText.includes("SPEED_SAMPLE")) {
            emit({ type: "step-started", stepId: 1 });
            emit({ type: "text-delta", text: "hello" });
            await sleep(160, controller.signal);
            emit({ type: "text-delta", text: " world!" });
            activeRuns.delete(sendId);
            resolveRun({ id: runId, status: "cancelled" });
            return;
          }

          if (promptText.includes("CRASH_NOW")) {
            emit({ type: "text-delta", text: "partial-before-crash" });
            await sleep(20, controller.signal);
            triggerCrash("Simulated Cursor worker crash", 42);
            return;
          }

          if (promptText.includes("FAIL_TURN")) {
            activeRuns.delete(sendId);
            resolveRun({
              id: runId,
              status: "error",
              error: { message: "Simulated Cursor turn failure" },
            });
            return;
          }

          if (promptText.includes("PLAN_NATIVE")) {
            // Child task emits its own updateTodos — must be isolated via onChildEvent!
            emit({
              type: "tool-call-started",
              callId: "task-plan-child",
              modelCallId: "mc-1",
              toolCall: {
                type: "task",
                args: { description: "Subagent planning", prompt: "plan subtask" },
              },
            });
            emit({
              type: "tool-call-delta",
              callId: "task-plan-child",
              modelCallId: "mc-1",
              taskUpdate: {
                type: "tool-call-completed",
                callId: "child-todo-1",
                modelCallId: "mc-child-1",
                toolCall: {
                  type: "updateTodos",
                  args: { todos: [{ content: "子代理步骤", status: "inProgress" }] },
                  result: {
                    status: "success",
                    value: {
                      todos: [{ content: "子代理步骤", status: "inProgress" }],
                      totalCount: 1,
                    },
                  },
                },
              },
            });
            emit({
              type: "tool-call-completed",
              callId: "task-plan-child",
              modelCallId: "mc-1",
              toolCall: {
                type: "task",
                args: { description: "Subagent planning", prompt: "plan subtask" },
                result: {
                  status: "success",
                  value: { isBackground: false, backgroundReason: "unspecified" },
                },
              },
            });
            // Main plan revision 1 (with a cancelled item that must be dropped)
            emit({
              type: "tool-call-completed",
              callId: "todo-main-1",
              modelCallId: "mc-2",
              toolCall: {
                type: "updateTodos",
                args: {
                  todos: [
                    { content: "检查", status: "pending" },
                    { content: "取消项", status: "cancelled" },
                  ],
                },
                result: {
                  status: "success",
                  value: {
                    todos: [
                      { content: "检查", status: "pending" },
                      { content: "取消项", status: "cancelled" },
                    ],
                    totalCount: 2,
                  },
                },
              },
            });
            // Explicit clear
            emit({
              type: "tool-call-completed",
              callId: "todo-main-2",
              modelCallId: "mc-3",
              toolCall: {
                type: "updateTodos",
                args: { todos: [] },
                result: { status: "success", value: { todos: [], totalCount: 0 } },
              },
            });
            emit({ type: "text-delta", text: "Plan done" });
            emit({ type: "turn-ended" });
            activeRuns.delete(sendId);
            resolveRun({ id: runId, status: "finished", result: "Plan done" });
            return;
          }

          if (promptText.includes("CREATE_PLAN")) {
            emit({
              type: "tool-call-completed",
              callId: "plan-md-1",
              modelCallId: "mc-1",
              toolCall: {
                type: "createPlan",
                args: { plan: "# Plan\n1. Inspect\n2. Implement" },
                result: { status: "success", value: {} },
              },
            });
            emit({ type: "text-delta", text: "Plan created" });
            emit({ type: "turn-ended" });
            activeRuns.delete(sendId);
            resolveRun({ id: runId, status: "finished", result: "Plan created" });
            return;
          }

          if (promptText.includes("SHELL_FAIL")) {
            emit({
              type: "tool-call-started",
              callId: "shell-fail-1",
              modelCallId: "mc-1",
              toolCall: {
                type: "shell",
                args: { command: "exit 2" },
              },
            });
            emit({
              type: "shell-tool-call-delta",
              callId: "shell-fail-1",
              modelCallId: "mc-1",
              stream: "stderr",
              content: "command failed\n",
            });
            emit({
              type: "tool-call-completed",
              callId: "shell-fail-1",
              modelCallId: "mc-1",
              toolCall: {
                type: "shell",
                args: { command: "exit 2" },
                result: {
                  status: "success",
                  value: {
                    exitCode: 2,
                    signal: "",
                    stdout: "",
                    stderr: "command failed\n",
                    executionTime: 15,
                  },
                },
              },
            });
            emit({ type: "text-delta", text: "Shell failed" });
            emit({ type: "turn-ended" });
            activeRuns.delete(sendId);
            resolveRun({ id: runId, status: "finished", result: "Shell failed" });
            return;
          }

          if (promptText.includes("EDIT_DIFF")) {
            emit({
              type: "tool-call-started",
              callId: "edit-1",
              modelCallId: "mc-1",
              toolCall: {
                type: "edit",
                args: { path: "src/app.ts" },
              },
            });
            emit({
              type: "tool-call-completed",
              callId: "edit-1",
              modelCallId: "mc-1",
              toolCall: {
                type: "edit",
                args: { path: "src/app.ts" },
                result: {
                  status: "success",
                  value: {
                    linesAdded: 1,
                    linesRemoved: 1,
                    diffString: "@@ -1,1 +1,1 @@\n-old\n+new\n",
                  },
                },
              },
            });
            emit({
              type: "tool-call-completed",
              callId: "write-1",
              modelCallId: "mc-2",
              toolCall: {
                type: "write",
                args: { path: "src/new.ts", fileText: "export const ok = true;\n" },
                result: {
                  status: "success",
                  value: { path: "src/new.ts", linesCreated: 1, fileSize: 24 },
                },
              },
            });
            emit({ type: "text-delta", text: "Edits applied" });
            emit({ type: "turn-ended" });
            activeRuns.delete(sendId);
            resolveRun({ id: runId, status: "finished", result: "Edits applied" });
            return;
          }

          if (promptText.includes("INTERLEAVED_TIMELINE")) {
            emit({ type: "step-started", stepId: 1 });
            emit({ type: "thinking-delta", text: "think-1a" });
            emit({ type: "thinking-delta", text: "think-1b" });
            emit({ type: "thinking-completed", thinkingDurationMs: 120 });
            emit({ type: "text-delta", text: "Checking repo" });
            emit({ type: "text-delta", text: " first." });
            emit({
              type: "tool-call-started",
              callId: "shell-1",
              modelCallId: "mc-1",
              toolCall: { type: "shell", args: { command: "git status" } },
            });
            emit({
              type: "shell-tool-call-delta",
              callId: "shell-1",
              modelCallId: "mc-1",
              stream: "stdout",
              content: "clean\n",
            });
            emit({
              type: "tool-call-completed",
              callId: "shell-1",
              modelCallId: "mc-1",
              toolCall: {
                type: "shell",
                args: { command: "git status" },
                result: {
                  status: "success",
                  value: {
                    exitCode: 0,
                    signal: "",
                    stdout: "clean\n",
                    stderr: "",
                    executionTime: 10,
                  },
                },
              },
            });
            emit({ type: "step-completed", stepId: 1, stepDurationMs: 50 });

            emit({ type: "step-started", stepId: 2 });
            emit({ type: "thinking-delta", text: "think-2" });
            emit({ type: "text-delta", text: "Found build flow." });
            emit({
              type: "tool-call-started",
              callId: "read-1",
              modelCallId: "mc-2",
              toolCall: { type: "read", args: { path: "README.md" } },
            });
            emit({
              type: "tool-call-completed",
              callId: "read-1",
              modelCallId: "mc-2",
              toolCall: {
                type: "read",
                args: { path: "README.md" },
                result: {
                  status: "success",
                  value: { content: "# Koto", totalLines: 1, fileSize: 6 },
                },
              },
            });
            emit({
              type: "tool-call-completed",
              callId: "todo-1",
              modelCallId: "mc-2",
              toolCall: {
                type: "updateTodos",
                args: { todos: [{ content: "Build iOS", status: "inProgress" }] },
                result: {
                  status: "success",
                  value: {
                    todos: [{ content: "Build iOS", status: "inProgress" }],
                    totalCount: 1,
                  },
                },
              },
            });
            emit({ type: "text-delta", text: "Building now." });
            emit({ type: "summary-started" });
            emit({ type: "summary-completed" });
            emit({ type: "text-delta", text: "Final summary" });
            // Subagent nested events must NOT split the main assistant text segment.
            emit({
              type: "tool-call-delta",
              callId: "task-bg",
              modelCallId: "mc-2",
              taskUpdate: { type: "text-delta", text: "isolated child text" },
            });
            emit({ type: "text-delta", text: " complete." });
            emit({ type: "turn-ended" });
            activeRuns.delete(sendId);
            resolveRun({ id: runId, status: "finished", result: "Final summary complete." });
            return;
          }

          if (promptText.includes("FALLBACK_ONLY_RESULT")) {
            emit({ type: "turn-ended" });
            activeRuns.delete(sendId);
            resolveRun({ id: runId, status: "finished", result: "Fallback text only" });
            return;
          }

          if (promptText.includes("SUBAGENT_TASK")) {
            emit({
              type: "tool-call-started",
              callId: "task-1",
              modelCallId: "mc-1",
              toolCall: {
                type: "task",
                args: { description: "Explore repo", prompt: "Find auth files" },
              },
            });
            emit({
              type: "tool-call-delta",
              callId: "task-1",
              modelCallId: "mc-1",
              taskUpdate: { type: "thinking-delta", text: "subagent thinking" },
            });
            emit({
              type: "tool-call-delta",
              callId: "task-1",
              modelCallId: "mc-1",
              taskUpdate: { type: "text-delta", text: "subagent private reply" },
            });
            emit({
              type: "tool-call-delta",
              callId: "task-1",
              modelCallId: "mc-1",
              taskUpdate: {
                type: "tool-call-completed",
                callId: "sub-read-1",
                modelCallId: "mc-sub-1",
                toolCall: {
                  type: "read",
                  args: { path: "auth.ts" },
                  result: {
                    status: "success",
                    value: { content: "auth", totalLines: 1, fileSize: 4 },
                  },
                },
              },
            });
            emit({
              type: "tool-call-completed",
              callId: "task-1",
              modelCallId: "mc-1",
              toolCall: {
                type: "task",
                args: { description: "Explore repo", prompt: "Find auth files" },
                result: {
                  status: "success",
                  value: {
                    isBackground: false,
                    backgroundReason: "unspecified",
                    resultSuffix: "Found auth.ts",
                  },
                },
              },
            });
            emit({ type: "text-delta", text: "Main summary after subagent" });
            emit({ type: "turn-ended" });
            activeRuns.delete(sendId);
            resolveRun({ id: runId, status: "finished", result: "Main summary after subagent" });
            return;
          }

          if (promptText.includes("REPEAT_LOOP")) {
            // Step 1: full answer
            emit({ type: "step-started", stepId: 1 });
            emit({ type: "text-delta", text: "Final answer." });
            emit({ type: "step-completed", stepId: 1, stepDurationMs: 10 });
            // Step 2: first resume pass (allowed)
            emit({ type: "step-started", stepId: 2 });
            emit({ type: "step-completed", stepId: 2, stepDurationMs: 10 });
            // Step 3: triggers repeated-answer guard -> adapter cancels run!
            emit({ type: "step-started", stepId: 3 });
            await sleep(50, controller.signal);
            if (!controller.signal.aborted) {
              emit({ type: "text-delta", text: " SHOULD NOT APPEAR" });
            }
            activeRuns.delete(sendId);
            resolveRun({ id: runId, status: "cancelled" });
            return;
          }

          if (promptText.includes("POST_TURN_RETRY_ERROR")) {
            emit({ type: "text-delta", text: "Delivered before disconnect" });
            emit({
              type: "turn-ended",
              usage: {
                inputTokens: 100,
                outputTokens: 20,
                cacheReadTokens: 10,
                cacheWriteTokens: 0,
              },
            });
            activeRuns.delete(sendId);
            resolveRun({
              id: runId,
              status: "error",
              error: { message: "Connection failed repeatedly" },
            });
            return;
          }

          if (promptText.includes("SLOW_STREAM") || promptText.includes("UNCHECKPOINTED_CANCEL")) {
            emit({
              type: "tool-call-started",
              callId: "slow-tool-1",
              modelCallId: "mc-slow",
              toolCall: {
                type: "read",
                args: { path: "README.md" },
              },
            });
            await sleep(250, controller.signal);
            if (controller.signal.aborted) {
              activeRuns.delete(sendId);
              resolveRun({ id: runId, status: "cancelled" });
              return;
            }
            emit({
              type: "tool-call-completed",
              callId: "slow-tool-1",
              modelCallId: "mc-slow",
              toolCall: {
                type: "read",
                args: { path: "README.md" },
                result: {
                  status: "success",
                  value: { content: "# README", totalLines: 1, fileSize: 8 },
                },
              },
            });
            const steeredSuffix =
              steeredTexts.length > 0 ? ` [steered: ${steeredTexts.join("; ")}]` : "";
            const reply = `Slow done${steeredSuffix}`;
            emit({ type: "text-delta", text: reply });
            emit({ type: "turn-ended" });
            if (fakeOptions.defaultCheckpointed !== false) {
              checkpointedRunIds.add(runId);
            }
            activeRuns.delete(sendId);
            resolveRun({ id: runId, status: "finished", result: reply });
            return;
          }

          if (promptText.includes("AUTO_COMPACT")) {
            emit({ type: "summary-started" });
            emit({ type: "summary-completed", failed: false });
            emit({ type: "text-delta", text: "Compacted inline" });
            emit({ type: "turn-ended" });
            activeRuns.delete(sendId);
            resolveRun({ id: runId, status: "finished", result: "Compacted inline" });
            return;
          }

          if (promptText.includes("KOTO_CALL")) {
            const failed = promptText.includes("ERROR");
            emit({
              type: "tool-call-started",
              callId: `koto-mcp-${sendId}`,
              modelCallId: "mc-koto",
              toolCall: {
                type: "mcp",
                args: {
                  providerIdentifier: "koto",
                  toolName: "koto_session_read",
                  args: { sessionId: "target-b" },
                },
              },
            });
            emit({
              type: "tool-call-completed",
              callId: `koto-mcp-${sendId}`,
              modelCallId: "mc-koto",
              toolCall: {
                type: "mcp",
                args: {
                  providerIdentifier: "koto",
                  toolName: "koto_session_read",
                  args: { sessionId: "target-b" },
                },
                result: {
                  status: "success",
                  value: {
                    isError: failed,
                    content: [{ text: { text: "private-transcript cursor-secret" } }],
                  },
                },
              },
            });
            emit({ type: "text-delta", text: "Koto MCP done" });
            emit({ type: "turn-ended" });
            activeRuns.delete(sendId);
            resolveRun({ id: runId, status: "finished", result: "Koto MCP done" });
            return;
          }

          if (promptText.includes("LIVE_MCP_QUERY") || promptText.includes("LIVE_MCP_ASK")) {
            const kotoCfg = input.options?.mcpServers?.koto;
            if (!kotoCfg || !("command" in kotoCfg)) {
              throw new Error("Missing stdio koto MCP config");
            }
            const client = new Client({ name: "fake-cursor", version: "1.0.0" });
            const transport = new StdioClientTransport({
              command: kotoCfg.command,
              ...(kotoCfg.args !== undefined ? { args: kotoCfg.args } : {}),
              ...(kotoCfg.env !== undefined ? { env: kotoCfg.env } : {}),
            });
            await client.connect(transport);
            try {
              const listed = (await client.listTools()).tools.map((t) => t.name);
              if (promptText.includes("LIVE_MCP_ASK")) {
                const answer = await client.callTool({
                  name: "koto_ask_user",
                  arguments: {
                    dismissible: true,
                    questions: [
                      {
                        id: "deploy_env",
                        header: "环境",
                        question: "部署到哪个环境？",
                        options: [
                          { label: "Staging", value: "staging" },
                          { label: "Production", value: "production" },
                        ],
                      },
                    ],
                  },
                });
                const payload = JSON.stringify({
                  listed,
                  answer: answer.structuredContent,
                });
                emit({ type: "text-delta", text: payload });
                emit({ type: "turn-ended" });
                activeRuns.delete(sendId);
                resolveRun({ id: runId, status: "finished", result: payload });
                return;
              }
              const caps = await client.callTool({ name: "koto_capabilities", arguments: {} });
              const found = await client.callTool({
                name: "koto_tool_search",
                arguments: { query: "session" },
              });
              const searchRes = await client.callTool({
                name: "koto_tool_call",
                arguments: { name: "koto_session_search", arguments: { query: "backoff" } },
              });
              const payload = JSON.stringify({
                listed,
                caps: caps.structuredContent,
                found: found.structuredContent,
                search: searchRes.structuredContent,
              });
              emit({ type: "text-delta", text: payload });
              emit({ type: "turn-ended" });
              activeRuns.delete(sendId);
              resolveRun({ id: runId, status: "finished", result: payload });
              return;
            } finally {
              await client.close().catch(() => undefined);
            }
          }

          // Standard reply (used by cross-adapter contract test)
          emit({ type: "thinking-delta", text: "Analyzing request..." });
          emit({ type: "thinking-completed", thinkingDurationMs: 5 });
          emit({
            type: "tool-call-started",
            callId: `read-${sendId}`,
            modelCallId: "mc-std",
            toolCall: {
              type: "read",
              args: { path: "README.md" },
            },
          });
          emit({
            type: "tool-call-completed",
            callId: `read-${sendId}`,
            modelCallId: "mc-std",
            toolCall: {
              type: "read",
              args: { path: "README.md" },
              result: {
                status: "success",
                value: { content: "hello", totalLines: 1, fileSize: 5 },
              },
            },
          });
          const prefix = session.resumed ? "[resumed] " : "";
          const reply = `${prefix}Reply: ${stripInjectedRuntimePrefix(promptText)}`;
          emit({ type: "text-delta", text: reply });
          emit({
            type: "turn-ended",
            usage: {
              inputTokens: 500,
              outputTokens: 120,
              cacheReadTokens: 80,
              cacheWriteTokens: 20,
            },
          });
          if (fakeOptions.defaultCheckpointed !== false) {
            checkpointedRunIds.add(runId);
          }
          activeRuns.delete(sendId);
          resolveRun({ id: runId, status: "finished", result: reply });
        } catch (err) {
          activeRuns.delete(sendId);
          rejectRun(err instanceof Error ? err : new Error(String(err)));
        }
      };

      queueMicrotask(() => {
        void execute();
      });

      const handle: CursorWorkerRunHandle = {
        sendId,
        runId,
        agentId: session.agentId,
        wait,
        cancel: () => workerClient.cancel(sendId),
        steer: (text: string) => workerClient.steer(sendId, text),
      };
      return handle;
    },

    async summarize(sessionId: number) {
      const session = sessions.get(sessionId);
      if (session === undefined) {
        throw new Error("Cursor SDK session is not open.");
      }
      summarizeCalls.push(sessionId);
      const sendId = nextId++;
      const runId = `cursor-sum-${sendId}`;
      const wait = (async (): Promise<RunResult> => {
        if (fakeOptions.summarizeError !== undefined) {
          return {
            id: runId,
            status: "error",
            error: { message: fakeOptions.summarizeError },
          };
        }
        return {
          id: runId,
          status: "finished",
          result: "Compacted conversation summary.",
        };
      })();
      return {
        sendId,
        runId,
        agentId: session.agentId,
        wait,
        cancel: async () => {},
        steer: async () => "revert_to_followup",
      };
    },

    async steer(sendId: number, text: string) {
      steerCalls.push({ sendId, text });
      const active = activeRuns.get(sendId);
      if (active === undefined) {
        return "revert_to_followup";
      }
      const outcome =
        active.steerOutcomeOverride ?? fakeOptions.steerOutcome ?? "complete_delivered";
      if (outcome === "complete_delivered") {
        active.steeredTexts.push(text);
      }
      return outcome;
    },

    async cancel(sendId: number) {
      cancelCalls.push(sendId);
      const active = activeRuns.get(sendId);
      active?.controller.abort();
    },

    async readContextUsage() {
      return fakeOptions.contextUsage ?? null;
    },

    async runCheckpointed(_sessionId: number, runId?: string) {
      if (runId !== undefined) {
        return checkpointedRunIds.has(runId);
      }
      return checkpointedRunIds.size > 0;
    },

    async closeSession(sessionId: number) {
      closeSessionCalls.push(sessionId);
      sessions.delete(sessionId);
    },

    async textGenerate(input: CursorWorkerTextGenerateInput, signal?: AbortSignal) {
      textGenerateCalls.push(input);
      if (signal?.aborted) {
        const abortErr = new Error("Text generation aborted");
        abortErr.name = "AbortError";
        throw abortErr;
      }
      if (fakeOptions.textGenerateHandler !== undefined) {
        return fakeOptions.textGenerateHandler(input, signal);
      }
      return {
        id: `text-gen-${nextId++}`,
        status: "finished",
        result: JSON.stringify({ title: "Grok Build 自动标题" }),
      };
    },

    onCrash(listener: (error: HarnessProcessCrashError) => void) {
      crashListeners.add(listener);
      return () => {
        crashListeners.delete(listener);
      };
    },

    isAlive() {
      return alive;
    },

    async close() {
      alive = false;
      sessions.clear();
      activeRuns.clear();
    },
  };

  return {
    workerClient,
    store: createFakeCursorCredentialStore(),
    openCalls,
    sendCalls,
    summarizeCalls,
    steerCalls,
    cancelCalls,
    closeSessionCalls,
    textGenerateCalls,
    checkpointedRunIds,
    triggerCrash,
  };
}
