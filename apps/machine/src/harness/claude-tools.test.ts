import { randomUUID } from "node:crypto";
import type {
  Query as ClaudeSdkQuery,
  SDKMessage,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import type { ToolCallSummary } from "@koto/protocol";
import { afterEach, describe, expect, it } from "vitest";
import {
  type HarnessPermissionRequest,
  type HarnessTelemetryUpdate,
  type HarnessToolCallUpdate,
  HarnessUnresumableContextError,
} from "./adapter.ts";
import { ClaudeHarnessAdapter, type ClaudeQueryFn } from "./claude-adapter.ts";

function createScriptedClaudeQuery(
  runTurn: (
    emit: (msg: SDKMessage) => void,
    input: SDKUserMessage,
    canUseTool: NonNullable<Parameters<ClaudeQueryFn>[0]["options"]>["canUseTool"],
    sessionId: string,
  ) => Promise<void>,
  overrideInitSessionId?: string,
): ClaudeQueryFn {
  return ({ prompt, options }) => {
    const sessionId =
      overrideInitSessionId ??
      (typeof options?.resume === "string" && options.resume.length > 0
        ? options.resume
        : typeof options?.sessionId === "string" && options.sessionId.length > 0
          ? options.sessionId
          : randomUUID());
    const outputQueue: SDKMessage[] = [];
    const waiters: Array<() => void> = [];
    let closed = false;

    const emit = (msg: SDKMessage) => {
      if (closed) return;
      outputQueue.push(msg);
      while (waiters.length > 0) waiters.shift()?.();
    };

    void (async () => {
      if (typeof prompt === "string") return;
      for await (const msg of prompt) {
        if (closed) break;
        emit({
          type: "system",
          subtype: "init",
          session_id: sessionId,
          slash_commands: ["/review", "/compact"],
          uuid: randomUUID(),
        } as unknown as SDKMessage);
        await runTurn(emit, msg, options?.canUseTool, sessionId);
      }
    })();

    const query: Partial<ClaudeSdkQuery> = {
      async *[Symbol.asyncIterator]() {
        while (!closed) {
          if (outputQueue.length > 0) {
            const next = outputQueue.shift();
            if (next) yield next;
            continue;
          }
          await new Promise<void>((resolve) => waiters.push(resolve));
        }
      },
      async interrupt() {},
      async setPermissionMode() {
        return { mode: "default" };
      },
      async setModel() {},
      async applyFlagSettings() {},
      async supportedModels() {
        return [];
      },
      close() {
        closed = true;
        while (waiters.length > 0) waiters.shift()?.();
      },
    };
    return query as ClaudeSdkQuery;
  };
}

describe("ClaudeHarnessAdapter rich tool chain, elicitation, telemetry & strict resume", () => {
  const disposers: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (disposers.length > 0) {
      await disposers.pop()?.();
    }
  });

  it.each(["thinking", "text"])(
    "samples Claude %s blocks and the first SDK latency",
    async (kind) => {
      const queryFn = createScriptedClaudeQuery(async (emit, _msg, _tools, sessionId) => {
        const frame = { session_id: sessionId, uuid: randomUUID() };
        emit({
          ...frame,
          type: "stream_event",
          ttft_ms: 1234,
          event: { type: "message_start" },
        } as unknown as SDKMessage);
        const send = (count: number, text: string) => {
          if (kind === "thinking") {
            emit({
              ...frame,
              type: "system",
              subtype: "thinking_tokens",
              estimated_tokens: count,
              estimated_tokens_delta: 20,
            });
          } else {
            emit({
              ...frame,
              type: "stream_event",
              event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
            } as unknown as SDKMessage);
          }
        };
        send(20, "hello");
        await new Promise((resolve) => setTimeout(resolve, 160));
        send(40, " world!");
        emit({
          ...frame,
          type: "result",
          subtype: "success",
          result: "OK",
          usage: { input_tokens: 50, output_tokens: 500 },
        } as unknown as SDKMessage);
      });
      const adapter = new ClaudeHarnessAdapter({ queryFn });
      disposers.push(() => adapter.dispose());
      const input = {
        sessionId: "speed",
        runtimeMode: "auto",
        interactionMode: "default",
      } as const;
      const handle = await adapter.createSession({ ...input, cwd: process.cwd() });
      const updates: HarnessTelemetryUpdate[] = [];
      await adapter.prompt(
        { ...input, harnessSessionId: handle.harnessSessionId, prompt: "hello" },
        {
          onTextDelta() {},
          onThinkingDelta() {},
          onToolCall() {},
          onToolCallUpdate() {},
          onTelemetryUpdate: (update) => updates.push(update),
        },
      );
      expect(updates.at(-1)).toMatchObject({
        generationSpeedFinal: true,
        generationSpeed: {
          estimated: true,
          outputTokens: kind === "thinking" ? 20 : 2,
          ttftMs: 1234,
        },
      });
    },
  );

  it("normalizes Claude tool kinds, Edit diffs, Bash stdout/stderr, MCP tools, AskUserQuestion elicitation, progress & contextTokens", async () => {
    let askUpdatedInput: Record<string, unknown> | undefined;

    const queryFn = createScriptedClaudeQuery(async (emit, _msg, canUseTool, sessionId) => {
      // 1. Emit assistant message with diverse tool_use blocks: Grep, Edit, Bash, MCP, Agent
      emit({
        type: "assistant",
        parent_tool_use_id: null,
        session_id: sessionId,
        uuid: randomUUID(),
        message: {
          role: "assistant",
          content: [
            {
              type: "tool_use",
              id: "t-grep",
              name: "Grep",
              input: { pattern: "TODO", path: "src" },
            },
            {
              type: "tool_use",
              id: "t-edit",
              name: "Edit",
              input: {
                file_path: "src/app.ts",
                old_string: "const v = 1;",
                new_string: "const v = 2;",
              },
            },
            {
              type: "tool_use",
              id: "t-bash",
              name: "Bash",
              input: { command: "pnpm test" },
            },
            {
              type: "tool_use",
              id: "t-mcp",
              name: "mcp__github__list_issues",
              input: { state: "open" },
            },
            {
              type: "tool_use",
              id: "t-agent",
              name: "Agent",
              input: { description: "检查测试覆盖", prompt: "audit tests" },
            },
          ],
        },
      } as unknown as SDKMessage);

      // 2. Live tool_progress update
      emit({
        type: "tool_progress",
        tool_use_id: "t-bash",
        tool_name: "Bash",
        elapsed_time_seconds: 3,
        session_id: sessionId,
        uuid: randomUUID(),
      } as unknown as SDKMessage);

      // 3. AskUserQuestion through canUseTool -> elicitation
      if (canUseTool) {
        const res = await canUseTool(
          "AskUserQuestion",
          {
            questions: [
              {
                id: "q1",
                header: "部署目标",
                question: "要部署到哪个环境？",
                options: [
                  { id: "staging", label: "预发环境" },
                  { id: "prod", label: "生产环境" },
                ],
              },
              {
                header: "组件",
                question: "部署哪些组件？",
                multiSelect: true,
                options: [
                  { label: "前端", value: "web", description: "网页" },
                  { label: "接口", value: "api" },
                ],
              },
              { question: "原因？" },
              { question: "原因？", header: "复核" },
            ],
          },
          {
            signal: new AbortController().signal,
            toolUseID: "t-ask",
            requestId: "req-ask",
          } as Parameters<NonNullable<typeof canUseTool>>[2],
        );
        if (res && res.behavior === "allow" && "updatedInput" in res) {
          askUpdatedInput = res.updatedInput;
        }
      }

      // 4. Emit tool_results for Bash (stdout/stderr) and Edit (structuredPatch)
      emit({
        type: "user",
        session_id: sessionId,
        uuid: randomUUID(),
        tool_use_result: {
          stdout: "all 42 tests passed\n",
          stderr: "",
          exitCode: 0,
          durationMs: 410,
        },
        message: {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "t-bash", content: "ok", is_error: false }],
        },
      } as unknown as SDKMessage);

      emit({
        type: "user",
        session_id: sessionId,
        uuid: randomUUID(),
        tool_use_result: {
          filePath: "src/app.ts",
          type: "update",
          structuredPatch: [
            {
              oldStart: 1,
              oldLines: 1,
              newStart: 1,
              newLines: 1,
              lines: ["-const v = 1;", "+const v = 2;"],
            },
          ],
        },
        message: {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "t-edit", content: "ok", is_error: false }],
        },
      } as unknown as SDKMessage);

      emit({
        type: "rate_limit_event",
        session_id: sessionId,
        uuid: randomUUID(),
        rate_limit_info: {
          status: "allowed",
          rateLimitType: "five_hour",
          utilization: 0.32,
          resetsAt: 1735689600,
        },
      });
      // 5. Result with usage -> contextTokens
      emit({
        type: "result",
        subtype: "success",
        duration_ms: 500,
        duration_api_ms: 400,
        is_error: false,
        num_turns: 1,
        result: "全部完成",
        stop_reason: "end_turn",
        total_cost_usd: 0.01,
        usage: {
          input_tokens: 1200,
          cache_read_input_tokens: 800,
          output_tokens: 300,
        },
        modelUsage: {
          "claude-sonnet-4-5": { contextWindow: 200_000 },
        },
        permission_denials: [],
        session_id: sessionId,
        uuid: randomUUID(),
      } as unknown as SDKMessage);
    });

    const adapter = new ClaudeHarnessAdapter({ queryFn });
    disposers.push(() => adapter.dispose());

    const handle = await adapter.createSession({
      sessionId: "sess-claude-tools",
      cwd: process.cwd(),
      runtimeMode: "approval-required",
      interactionMode: "default",
    });

    const starts: ToolCallSummary[] = [];
    const updates: HarnessToolCallUpdate[] = [];
    const approvals: HarnessPermissionRequest[] = [];
    const telemetries: HarnessTelemetryUpdate[] = [];

    await adapter.prompt(
      {
        sessionId: "sess-claude-tools",
        harnessSessionId: handle.harnessSessionId,
        prompt: "run checks",
        runtimeMode: "approval-required",
        interactionMode: "default",
      },
      {
        onTextDelta: () => {},
        onThinkingDelta: () => {},
        onToolCall: (call) => starts.push(call),
        onToolCallUpdate: (update) => updates.push(update),
        onTelemetryUpdate: (t) => telemetries.push(t),
        onPermissionRequest: async (req) => {
          approvals.push(req);
          return {
            outcome: "elicitation_response",
            action: "accept",
            content: { q1: "staging", 组件: ["web", "api"], q_3: "验证", 复核: "发布" },
          };
        },
      },
    );

    expect(starts.find((s) => s.toolCallId === "t-grep")).toMatchObject({
      kind: "search",
      title: "TODO",
    });
    expect(starts.find((s) => s.toolCallId === "t-mcp")).toMatchObject({
      kind: "mcp",
      title: "github/list_issues",
      rawInput: { server: "github", tool: "list_issues", arguments: { state: "open" } },
    });
    expect(starts.find((s) => s.toolCallId === "t-agent")).toBeUndefined();
    const editStart = starts.find((s) => s.toolCallId === "t-edit");
    expect(editStart?.kind).toBe("edit");
    expect(editStart?.rawInput).toMatchObject({
      path: "src/app.ts",
      changes: [
        {
          path: "src/app.ts",
          kind: "update",
          diff: expect.stringContaining("-const v = 1;\n+const v = 2;"),
        },
      ],
    });

    expect(
      updates.find((u) => u.toolCallId === "t-bash" && u.status === "in_progress")?.rawOutput,
    ).toMatchObject({ progress: "Bash · 3s" });
    expect(
      updates.find((u) => u.toolCallId === "t-bash" && u.status === "completed")?.rawOutput,
    ).toMatchObject({
      output: "all 42 tests passed\n",
      exitCode: 0,
      durationMs: 410,
    });

    expect(approvals).toHaveLength(1);
    expect(approvals[0]).toMatchObject({
      kind: "elicitation",
      title: "部署目标",
      message: "要部署到哪个环境？",
      requestedSchema: {
        questions: [
          { id: "q1" },
          {
            id: "组件",
            multiSelect: true,
            options: [{ value: "web", description: "网页" }, { value: "api" }],
          },
          { id: "q_3" },
          { id: "复核" },
        ],
      },
    });
    expect(askUpdatedInput).toMatchObject({
      answers: {
        "要部署到哪个环境？": "staging",
        "部署哪些组件？": "web, api",
        "第 3 题：原因？": "验证",
        "第 4 题 · 复核：原因？": "发布",
      },
    });

    expect(askUpdatedInput?.questions).toMatchObject([
      {},
      {},
      { question: "第 3 题：原因？" },
      { question: "第 4 题 · 复核：原因？" },
    ]);
    expect(telemetries).toHaveLength(2);
    expect(telemetries[0]?.quota?.primary).toMatchObject({
      usedPercent: 32,
      windowDurationMins: 300,
      resetsAt: "2025-01-01T00:00:00.000Z",
    });
    expect(telemetries[1]?.tokenUsage).toMatchObject({
      contextTokens: 2000,
      inputTokens: 2000,
      cachedInputTokens: 800,
      outputTokens: 300,
      totalTokens: 2300,
      modelContextWindow: 200_000,
    });
  });

  it("rejects with HarnessUnresumableContextError if Claude CLI returns a new session_id on resume", async () => {
    const queryFn = createScriptedClaudeQuery(async () => {}, "brand-new-unexpected-session-id");
    const adapter = new ClaudeHarnessAdapter({ queryFn });
    disposers.push(() => adapter.dispose());

    await adapter.resumeSession({
      sessionId: "sess-claude-resume",
      harnessSessionId: "original-claude-session-id",
      cwd: process.cwd(),
      runtimeMode: "approval-required",
      interactionMode: "default",
    });

    await expect(
      adapter.prompt(
        {
          sessionId: "sess-claude-resume",
          harnessSessionId: "original-claude-session-id",
          prompt: "continue previous work",
          runtimeMode: "approval-required",
          interactionMode: "default",
        },
        {
          onTextDelta: () => {},
          onThinkingDelta: () => {},
          onToolCall: () => {},
          onToolCallUpdate: () => {},
        },
      ),
    ).rejects.toBeInstanceOf(HarnessUnresumableContextError);
  });

  it("reports not_installed when claude is absent from PATH without falling back to an SDK-bundled binary", async () => {
    const emptyPathAdapter = new ClaudeHarnessAdapter({
      getEnv: () => ({ PATH: "/nonexistent/koto-empty-bin" }),
    });
    disposers.push(() => emptyPathAdapter.dispose());
    const emptyProbe = await emptyPathAdapter.probe();
    expect(emptyProbe.status).toBe("not_installed");
    expect(emptyProbe.resolvedCliPath).toBeUndefined();
    expect(emptyProbe.models).toEqual([]);

    const missing = new ClaudeHarnessAdapter({ cliPath: "/nonexistent/koto-missing-claude" });
    disposers.push(() => missing.dispose());
    const probe = await missing.probe();
    expect(probe.status).toBe("not_installed");
    expect(probe.models).toEqual([]);
  });
});
