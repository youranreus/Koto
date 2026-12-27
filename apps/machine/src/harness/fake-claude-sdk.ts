import { randomUUID } from "node:crypto";
import type {
  ModelInfo as ClaudeSdkModelInfo,
  Options as ClaudeSdkOptions,
  PermissionMode as ClaudeSdkPermissionMode,
  Query as ClaudeSdkQuery,
  SDKControlSetPermissionModeResponse,
  SDKMessage,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import type { ClaudeQueryFn } from "./claude-adapter.ts";

export interface FakeClaudeSdkOptions {
  readonly models?: readonly ClaudeSdkModelInfo[];
  readonly supportedModelsError?: Error;
  readonly onSetPermissionMode?: (
    requestedMode: ClaudeSdkPermissionMode,
    currentMode: ClaudeSdkPermissionMode,
  ) =>
    | Promise<SDKControlSetPermissionModeResponse | undefined>
    | SDKControlSetPermissionModeResponse
    | undefined;
}

export interface FakeClaudeSdkRecorder {
  readonly queryFn: ClaudeQueryFn;
  readonly capturedOptions: ClaudeSdkOptions[];
  readonly permissionModeHistory: ClaudeSdkPermissionMode[];
  readonly modelHistory: Array<string | undefined>;
  readonly appliedFlagSettingsHistory: Array<Record<string, unknown>>;
  readonly receivedPrompts: string[];
  readonly interruptCalls: number[];
}

const DEFAULT_FAKE_CLAUDE_MODELS: ClaudeSdkModelInfo[] = [
  {
    value: "claude-sonnet-4-5",
    displayName: "Claude Sonnet 4.5",
    description: "Balanced speed and coding intelligence.",
    supportsEffort: true,
    supportedEffortLevels: ["low", "medium", "high"],
    supportsAdaptiveThinking: true,
  },
  {
    value: "claude-opus-4-6",
    displayName: "Claude Opus 4.6",
    supportsFastMode: true,
    description: "Deepest reasoning for complex tasks.",
    supportsEffort: true,
    supportedEffortLevels: ["low", "medium", "high", "max"],
    supportsAdaptiveThinking: true,
  },
];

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

function extractPromptText(msg: SDKUserMessage): string {
  const content = msg.message.content;
  if (typeof content === "string") {
    return content;
  }
  if (Array.isArray(content)) {
    return content
      .map((block) =>
        typeof block === "object" &&
        block !== null &&
        "type" in block &&
        block.type === "text" &&
        "text" in block &&
        typeof block.text === "string"
          ? block.text
          : "",
      )
      .join("\n");
  }
  return "";
}

/**
 * In-process Fake Claude Agent SDK implementing the exact `ClaudeQueryFn` / `Query`
 * streaming-input contract for cross-adapter conformance tests and unit tests.
 */
export function createFakeClaudeSdk(fakeOptions: FakeClaudeSdkOptions = {}): FakeClaudeSdkRecorder {
  const capturedOptions: ClaudeSdkOptions[] = [];
  const permissionModeHistory: ClaudeSdkPermissionMode[] = [];
  const modelHistory: Array<string | undefined> = [];
  const appliedFlagSettingsHistory: Array<Record<string, unknown>> = [];
  const receivedPrompts: string[] = [];
  const interruptCalls: number[] = [];

  const queryFn: ClaudeQueryFn = ({ prompt, options }) => {
    if (options !== undefined) {
      capturedOptions.push(options);
    }

    const sessionId =
      typeof options?.resume === "string" && options.resume.length > 0
        ? options.resume
        : typeof options?.sessionId === "string" && options.sessionId.length > 0
          ? options.sessionId
          : randomUUID();
    const isResumed = typeof options?.resume === "string" && options.resume.length > 0;
    let currentPermissionMode: ClaudeSdkPermissionMode = options?.permissionMode ?? "default";
    let currentModel: string | undefined = options?.model ?? "claude-sonnet-4-5";
    let currentEffortLevel: string | null | undefined = options?.effort;
    permissionModeHistory.push(currentPermissionMode);
    if (options?.model !== undefined) {
      modelHistory.push(options.model);
    }

    let closed = false;
    let activeTurnController: AbortController | null = null;
    const outputQueue: Array<{ type: "msg"; msg: SDKMessage } | { type: "error"; err: Error }> = [];
    const outputWaiters: Array<() => void> = [];

    const notifyOutput = () => {
      while (outputWaiters.length > 0) {
        const w = outputWaiters.shift();
        w?.();
      }
    };

    const emit = (msg: SDKMessage) => {
      if (!closed) {
        outputQueue.push({ type: "msg", msg });
        notifyOutput();
      }
    };

    const failStream = (err: Error) => {
      if (!closed) {
        outputQueue.push({ type: "error", err });
        notifyOutput();
      }
    };

    const makeStreamEvent = (event: Record<string, unknown>): SDKMessage =>
      ({
        type: "stream_event",
        event,
        parent_tool_use_id: null,
        uuid: randomUUID(),
        session_id: sessionId,
      }) as unknown as SDKMessage;

    const makeResultSuccess = (
      resultText: string,
      stopReason: string | null = "end_turn",
      usage?: { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number },
    ): SDKMessage =>
      ({
        type: "result",
        subtype: "success",
        duration_ms: 10,
        duration_api_ms: 8,
        is_error: false,
        num_turns: 1,
        result: resultText,
        stop_reason: stopReason,
        total_cost_usd: 0.001,
        usage: usage ?? { input_tokens: 0, output_tokens: 0 },
        modelUsage: {},
        permission_denials: [],
        uuid: randomUUID(),
        session_id: sessionId,
      }) as unknown as SDKMessage;

    const makeResultError = (errors: string[]): SDKMessage =>
      ({
        type: "result",
        subtype: "error_during_execution",
        duration_ms: 10,
        duration_api_ms: 8,
        is_error: true,
        num_turns: 1,
        stop_reason: null,
        total_cost_usd: 0,
        usage: { input_tokens: 0, output_tokens: 0 },
        modelUsage: {},
        permission_denials: [],
        errors,
        uuid: randomUUID(),
        session_id: sessionId,
      }) as unknown as SDKMessage;

    const emitSingleTextTurn = (messageId: string, text: string) => {
      emit(makeStreamEvent({ type: "message_start", message: { id: messageId } }));
      emit(
        makeStreamEvent({
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text },
        }),
      );
      emit(makeResultSuccess(text));
    };

    const runTurn = async (promptText: string) => {
      const turnController = new AbortController();
      activeTurnController = turnController;

      const onOuterAbort = () => {
        turnController.abort();
      };
      options?.abortController?.signal.addEventListener("abort", onOuterAbort, { once: true });

      try {
        if (promptText === "COMPACT") {
          emit({
            type: "system",
            subtype: "compact_boundary",
            session_id: sessionId,
            uuid: randomUUID(),
            compact_metadata: { trigger: "auto", pre_tokens: 999 },
          });
        }
        if (promptText.includes("ECHO_MODEL_STATE")) {
          emitSingleTextTurn(
            "msg-model-state",
            JSON.stringify({
              model: currentModel ?? null,
              effortLevel: currentEffortLevel ?? null,
            }),
          );
          return;
        }

        if (promptText.includes("CRASH_NOW")) {
          emit(makeStreamEvent({ type: "message_start", message: { id: "msg-crash" } }));
          emit(
            makeStreamEvent({
              type: "content_block_delta",
              index: 0,
              delta: { type: "text_delta", text: "partial-before-crash" },
            }),
          );
          await sleep(20, turnController.signal);
          options?.stderr?.("Simulated Claude CLI crash (exit code 42)\n");
          failStream(new Error("Claude Code process exited with code 42"));
          return;
        }

        if (promptText.includes("LATE_CHILD")) {
          emit({
            type: "system",
            subtype: "task_notification",
            tool_use_id: "nested",
            summary: "secret late",
            session_id: sessionId,
            uuid: randomUUID(),
          } as unknown as SDKMessage);
          emitSingleTextTurn("D", "继续");
          return;
        }
        if (promptText.startsWith("TASK_")) {
          function report(name: string, input: unknown, result: unknown, error = false) {
            const id = randomUUID();
            emit({
              type: "assistant",
              parent_tool_use_id: null,
              message: { id: randomUUID(), content: [{ type: "tool_use", id, name, input }] },
            } as unknown as SDKMessage);
            emit({
              type: "user",
              parent_tool_use_id: null,
              message: { content: [{ type: "tool_result", tool_use_id: id, is_error: error }] },
              tool_use_result: result,
            } as unknown as SDKMessage);
          }
          if (promptText === "TASK_CREATE")
            report("TaskCreate", { subject: "开发" }, { task: { id: "1", subject: "开发" } });
          if (promptText === "TASK_LIST")
            report(
              "TaskList",
              {},
              { tasks: [{ id: "2", subject: "编写", status: "in_progress" }] },
            );
          if (promptText === "TASK_UPDATE") {
            report("TaskUpdate", { taskId: "2", status: "deleted" }, { success: false });
            report("TaskUpdate", { taskId: "2", status: "deleted" }, { success: true }, true);
            report(
              "TaskUpdate",
              { taskId: "2", status: "pending" },
              {
                success: true,
                taskId: "2",
                statusChange: { from: "in_progress", to: "completed" },
              },
            );
          }
        }
        if (promptText.includes("PLAN_NATIVE")) {
          for (const todos of [[{ content: "检查", status: "pending" }], [], []]) {
            const id = randomUUID();
            const parent_tool_use_id = todos.length && "child";
            for (const parent of parent_tool_use_id ? ["child", null] : [null]) {
              emit({
                type: "assistant",
                parent_tool_use_id: parent,
                message: {
                  id: randomUUID(),
                  content: [{ type: "tool_use", id, name: "TodoWrite", input: { todos } }],
                },
              } as unknown as SDKMessage);
              emit({
                type: "user",
                parent_tool_use_id: parent,
                message: { content: [{ type: "tool_result", tool_use_id: id }] },
                tool_use_result: { newTodos: todos },
              } as unknown as SDKMessage);
            }
          }
        }
        if (promptText.includes("TIMELINE_NATIVE")) {
          emit({
            type: "assistant",
            parent_tool_use_id: "child",
            message: {
              id: "parent",
              content: [{ type: "tool_use", id: "nested", name: "Agent", input: {} }],
            },
            session_id: sessionId,
            uuid: randomUUID(),
          } as unknown as SDKMessage);
          emit({
            type: "user",
            parent_tool_use_id: "child",
            message: {
              content: [
                { type: "tool_result", tool_use_id: "nested", content: "secret nested result" },
              ],
            },
            session_id: sessionId,
            uuid: randomUUID(),
          } as unknown as SDKMessage);
          emit(makeStreamEvent({ type: "message_start", message: { id: "A" } }));
          emit(
            makeStreamEvent({
              type: "content_block_delta",
              index: 0,
              delta: { type: "text_delta", text: "初稿" },
            }),
          );
          for (const [parent, text] of [
            ["child", "secret"],
            [null, "正文😀"],
            [null, "正文😀"],
          ]) {
            emit({
              type: "assistant",
              parent_tool_use_id: parent,
              message: { id: "A", content: [{ type: "text", text }] },
              uuid: randomUUID(),
              session_id: sessionId,
            } as unknown as SDKMessage);
          }
          emitSingleTextTurn("C", "总结");
          return;
        }
        if (promptText.includes("FAIL_TURN")) {
          emit(makeResultError(["Simulated Claude model failure"]));
          return;
        }

        if (promptText.includes("PERMISSION_TWICE")) {
          const canUseTool = options?.canUseTool;
          const first =
            canUseTool !== undefined
              ? await canUseTool(
                  "Bash",
                  { command: "echo hi" },
                  {
                    signal: turnController.signal,
                    requestId: randomUUID(),
                    toolUseID: "tool-perm-twice-1",
                    title: "Run echo hi",
                    decisionReason: "Confirm shell command",
                  },
                )
              : { behavior: "deny" as const, message: "No handler" };

          const second =
            canUseTool !== undefined
              ? await canUseTool(
                  "Bash",
                  { command: "echo hi" },
                  {
                    signal: turnController.signal,
                    requestId: randomUUID(),
                    toolUseID: "tool-perm-twice-2",
                    title: "Run echo hi",
                    decisionReason: "Confirm shell command",
                  },
                )
              : { behavior: "deny" as const, message: "No handler" };

          const summary = `PERMISSION_TWICE=${first?.behavior ?? "deny"},${second?.behavior ?? "deny"}`;
          emitSingleTextTurn("msg-perm-twice", summary);
          return;
        }

        if (promptText.includes("PERMISSION")) {
          const canUseTool = options?.canUseTool;
          const res =
            canUseTool !== undefined
              ? await canUseTool(
                  "Bash",
                  { command: "rm -rf /tmp/demo" },
                  {
                    signal: turnController.signal,
                    requestId: randomUUID(),
                    toolUseID: "tool-perm-1",
                    title: "Run rm -rf /tmp/demo",
                    decisionReason: "Confirm destructive command",
                  },
                )
              : { behavior: "deny" as const, message: "No handler" };

          emitSingleTextTurn("msg-perm", `PERMISSION_OUTCOME=${res?.behavior ?? "deny"}`);
          return;
        }

        if (promptText.includes("FILE_APPROVAL")) {
          let outcome: "allow" | "deny" = "allow";
          if (
            currentPermissionMode !== "acceptEdits" &&
            currentPermissionMode !== "bypassPermissions"
          ) {
            const res =
              options?.canUseTool !== undefined
                ? await options.canUseTool(
                    "Edit",
                    { file_path: "src/app.ts" },
                    {
                      signal: turnController.signal,
                      requestId: randomUUID(),
                      toolUseID: "tool-file-1",
                      title: "Edit src/app.ts",
                      decisionReason: "Approve file edit",
                    },
                  )
                : { behavior: "deny" as const, message: "No handler" };
            outcome = res?.behavior ?? "deny";
          }
          emitSingleTextTurn("msg-file", `FILE_APPROVAL=${outcome}`);
          return;
        }

        if (promptText.includes("MULTI_BLOCK_ASSISTANT")) {
          emit({
            type: "assistant",
            message: {
              id: "msg-multi-block",
              role: "assistant",
              model: "claude-sonnet-4-5",
              content: [
                { type: "thinking", thinking: "Step 1. " },
                { type: "text", text: "Part A. " },
                { type: "thinking", thinking: "Step 2." },
                { type: "text", text: "Part B." },
              ],
              stop_reason: "end_turn",
            },
            parent_tool_use_id: null,
            uuid: randomUUID(),
            session_id: sessionId,
          } as unknown as SDKMessage);
          emit(makeResultSuccess("Part A. Part B."));
          return;
        }

        if (promptText.includes("KOTO_CALL")) {
          emit({
            type: "assistant",
            parent_tool_use_id: null,
            message: {
              role: "assistant",
              content: [
                {
                  type: "tool_use",
                  id: "local",
                  name: `mcp__${Object.keys(options?.mcpServers ?? {})[0]}__koto_session_read`,
                  input: { sessionId: "target-b", cursor: "private-token" },
                },
              ],
            },
          } as unknown as SDKMessage);
          emit({
            type: "user",
            parent_tool_use_id: null,
            message: {
              role: "user",
              content: [
                {
                  type: "tool_result",
                  tool_use_id: "local",
                  content: "private-transcript",
                  is_error: promptText.includes("ERROR"),
                },
              ],
            },
          } as unknown as SDKMessage);
          emit(makeResultSuccess("done"));
          return;
        }
        if (promptText.includes("SLOW_STREAM")) {
          emit(makeStreamEvent({ type: "message_start", message: { id: "msg-slow" } }));
          emit(
            makeStreamEvent({
              type: "content_block_delta",
              index: 0,
              delta: { type: "thinking_delta", thinking: "Thinking deeply..." },
            }),
          );
          emit(
            makeStreamEvent({
              type: "content_block_start",
              index: 1,
              content_block: { type: "tool_use", id: "tool-slow-1", name: "Bash", input: {} },
            }),
          );
          emit(
            makeStreamEvent({
              type: "content_block_delta",
              index: 1,
              delta: { type: "input_json_delta", partial_json: '{"command":"sleep 1"}' },
            }),
          );
          emit(makeStreamEvent({ type: "content_block_stop", index: 1 }));

          for (let i = 0; i < 6; i += 1) {
            if (turnController.signal.aborted) {
              emit(makeResultSuccess("", "interrupted"));
              return;
            }
            emit(
              makeStreamEvent({
                type: "content_block_delta",
                index: 2,
                delta: { type: "text_delta", text: `chunk-${i} ` },
              }),
            );
            await sleep(45, turnController.signal);
          }

          if (turnController.signal.aborted) {
            emit(makeResultSuccess("", "interrupted"));
            return;
          }

          emit({
            type: "user",
            message: {
              role: "user",
              content: [{ type: "tool_result", tool_use_id: "tool-slow-1", content: "done" }],
            },
            parent_tool_use_id: null,
            session_id: sessionId,
          } as unknown as SDKMessage);

          emit(makeResultSuccess("slow-complete"));
          return;
        }

        // Standard streaming turn (thinking + tool_use + tool_result + text_delta + assistant echo)
        const prefix = isResumed ? "[resumed] " : "";
        const replyText = `${prefix}Reply: ${promptText}`;

        emit(makeStreamEvent({ type: "message_start", message: { id: "msg-std" } }));
        emit(
          makeStreamEvent({
            type: "content_block_delta",
            index: 0,
            delta: { type: "thinking_delta", thinking: "Analyzing request..." },
          }),
        );
        emit(
          makeStreamEvent({
            type: "content_block_start",
            index: 1,
            content_block: { type: "tool_use", id: "tool-std-1", name: "Read", input: {} },
          }),
        );
        emit(
          makeStreamEvent({
            type: "content_block_delta",
            index: 1,
            delta: { type: "input_json_delta", partial_json: '{"file_path":"README.md"}' },
          }),
        );
        emit(makeStreamEvent({ type: "content_block_stop", index: 1 }));
        emit({
          type: "user",
          message: {
            role: "user",
            content: [{ type: "tool_result", tool_use_id: "tool-std-1", content: "ok" }],
          },
          parent_tool_use_id: null,
          session_id: sessionId,
        } as unknown as SDKMessage);

        const mid = Math.max(1, Math.floor(replyText.length / 2));
        emit(
          makeStreamEvent({
            type: "content_block_delta",
            index: 2,
            delta: { type: "text_delta", text: replyText.slice(0, mid) },
          }),
        );
        emit(
          makeStreamEvent({
            type: "content_block_delta",
            index: 2,
            delta: { type: "text_delta", text: replyText.slice(mid) },
          }),
        );

        // Emit complete assistant message afterward (same as real Claude CLI) to verify no duplicate text
        emit({
          type: "assistant",
          message: {
            id: "msg-std",
            role: "assistant",
            model: "claude-sonnet-4-5",
            content: [
              { type: "thinking", thinking: "Analyzing request..." },
              {
                type: "tool_use",
                id: "tool-std-1",
                name: "Read",
                input: { file_path: "README.md" },
              },
              { type: "text", text: replyText },
            ],
            stop_reason: "end_turn",
          },
          parent_tool_use_id: null,
          uuid: randomUUID(),
          session_id: sessionId,
        } as unknown as SDKMessage);

        emit(
          makeResultSuccess(replyText, "end_turn", {
            input_tokens: 120,
            output_tokens: 45,
          }),
        );
      } finally {
        options?.abortController?.signal.removeEventListener("abort", onOuterAbort);
        if (activeTurnController === turnController) {
          activeTurnController = null;
        }
      }
    };

    // Emit system/init immediately and start reading incoming user messages
    emit({
      type: "system",
      subtype: "init",
      apiKeySource: "none",
      claude_code_version: "2.0.0-fake",
      cwd: options?.cwd ?? process.cwd(),
      tools: ["Bash", "Read", "Edit"],
      mcp_servers: [],
      model: "claude-sonnet-4-5",
      permissionMode: currentPermissionMode,
      slash_commands: [],
      output_style: "default",
      skills: [],
      plugins: [],
      uuid: randomUUID(),
      session_id: sessionId,
    } as unknown as SDKMessage);

    let inputDone = false;
    void (async () => {
      try {
        if (typeof prompt === "string") {
          receivedPrompts.push(prompt);
          await runTurn(prompt);
        } else {
          for await (const userMsg of prompt) {
            if (closed) {
              break;
            }
            const promptText = extractPromptText(userMsg);
            receivedPrompts.push(promptText);
            // Simulate a reply to the first user block, while recording all SDK input above.
            const content = userMsg.message.content;
            const first = Array.isArray(content) ? content[0] : undefined;
            await runTurn(first?.type === "text" ? first.text : promptText);
          }
        }
      } catch (err) {
        failStream(err instanceof Error ? err : new Error(String(err)));
      } finally {
        inputDone = true;
        notifyOutput();
      }
    })();

    const generator = (async function* (): AsyncGenerator<SDKMessage, void> {
      while (true) {
        if (outputQueue.length > 0) {
          const item = outputQueue.shift();
          if (item === undefined) {
            continue;
          }
          if (item.type === "error") {
            throw item.err;
          }
          yield item.msg;
          continue;
        }
        if (closed || inputDone) {
          return;
        }
        await new Promise<void>((resolve) => {
          outputWaiters.push(resolve);
        });
      }
    })();

    const fakeQuery = generator as unknown as ClaudeSdkQuery;
    fakeQuery.interrupt = async () => {
      interruptCalls.push(Date.now());
      activeTurnController?.abort();
      return undefined;
    };
    fakeQuery.setPermissionMode = async (mode: ClaudeSdkPermissionMode) => {
      if (fakeOptions.onSetPermissionMode !== undefined) {
        const res = await fakeOptions.onSetPermissionMode(mode, currentPermissionMode);
        if (res?.mode !== undefined) {
          currentPermissionMode = res.mode;
          permissionModeHistory.push(res.mode);
        }
        return res;
      }
      currentPermissionMode = mode;
      permissionModeHistory.push(mode);
      return { mode: currentPermissionMode };
    };
    fakeQuery.supportedModels = async () => {
      if (fakeOptions.supportedModelsError !== undefined) {
        throw fakeOptions.supportedModelsError;
      }
      return [...(fakeOptions.models ?? DEFAULT_FAKE_CLAUDE_MODELS)];
    };
    fakeQuery.setModel = async (model?: string) => {
      currentModel = model;
      modelHistory.push(model);
    };
    fakeQuery.applyFlagSettings = async (settings) => {
      appliedFlagSettingsHistory.push({ ...(settings as Record<string, unknown>) });
      if ("effortLevel" in settings) {
        currentEffortLevel = settings.effortLevel ?? null;
      }
    };
    fakeQuery.close = () => {
      closed = true;
      activeTurnController?.abort();
      notifyOutput();
    };

    return fakeQuery;
  };

  return {
    queryFn,
    capturedOptions,
    permissionModeHistory,
    modelHistory,
    appliedFlagSettingsHistory,
    receivedPrompts,
    interruptCalls,
  };
}
