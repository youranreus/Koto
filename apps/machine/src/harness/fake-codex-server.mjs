#!/usr/bin/env node
/**
 * Fake Codex app-server (v2 NDJSON stdio JSON-RPC 2.0) for Koto Machine integration
 * and cross-adapter contract conformance tests.
 *
 * Implements:
 *   initialize, initialized, thread/start, thread/resume, thread/list,
 *   turn/start, turn/steer, turn/interrupt,
 *   notifications: turn/started, turn/completed, turn/plan/updated, turn/diff/updated,
 *     thread/tokenUsage/updated, account/rateLimits/updated,
 *     item/started, item/completed, item/agentMessage/delta, item/reasoning/summaryTextDelta,
 *   server requests: item/commandExecution/requestApproval, item/fileChange/requestApproval,
 *     item/tool/requestUserInput, mcpServer/elicitation/request.
 */
import readline from "node:readline";

const FAKE_CODEX_MODELS = [
  {
    id: "gpt-6-luna",
    model: "gpt-6-luna",
    displayName: "GPT-6-Luna",
    serviceTiers: [{ id: "priority" }],
    description: "Fast and capable default Codex model.",
    hidden: false,
    supportedReasoningEfforts: [
      { reasoningEffort: "low", description: "Fast responses with lighter reasoning" },
      { reasoningEffort: "medium", description: "Balanced speed and reasoning depth" },
      { reasoningEffort: "high", description: "Greater reasoning depth" },
      { reasoningEffort: "xhigh", description: "Extra high reasoning depth" },
    ],
    defaultReasoningEffort: "medium",
    isDefault: true,
  },
  {
    id: "gpt-5.3-codex",
    model: "gpt-5.3-codex",
    displayName: "GPT-5.3 Codex",
    description: "Frontier coding model.",
    hidden: false,
    supportedReasoningEfforts: [
      { reasoningEffort: "low", description: "Fast responses" },
      { reasoningEffort: "medium", description: "Balanced reasoning" },
      { reasoningEffort: "high", description: "Deep reasoning" },
    ],
    defaultReasoningEffort: "high",
    isDefault: false,
  },
  {
    id: "gpt-hidden-internal",
    model: "gpt-hidden-internal",
    displayName: "Hidden Internal",
    description: "Hidden from picker.",
    hidden: true,
    supportedReasoningEfforts: [],
    defaultReasoningEffort: "medium",
    isDefault: false,
  },
];

const threads = new Map();
const activeTurns = new Map(); // threadId -> { turnId, cancel: () => void, steeredInputs: string[] }
let nextThreadNum = 1;
let nextTurnNum = 1;
let nextServerReqId = 2000;
const pendingServerRequests = new Map();

function send(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

function notify(method, params) {
  send({ jsonrpc: "2.0", method, params });
}

function requestClient(method, params) {
  const id = nextServerReqId++;
  return new Promise((resolve, reject) => {
    pendingServerRequests.set(id, { resolve, reject });
    send({ jsonrpc: "2.0", id, method, params });
  });
}

function sleep(ms, signal) {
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

function extractPromptText(input) {
  if (!Array.isArray(input)) {
    return "";
  }
  return input
    .map((item) => (item?.type === "text" && typeof item.text === "string" ? item.text : ""))
    .join("\n");
}

async function runTurn(threadId, turnId, promptText, controller, turnState) {
  try {
    notify("turn/started", {
      threadId,
      turn: { id: turnId, status: "inProgress", error: null },
    });

    if (promptText.includes("ECHO_RUNTIME")) {
      if (promptText.includes("KOTO_CALL")) {
        const item = {
          id: "local",
          type: "mcpToolCall",
          server: "koto",
          tool: "koto_session_read",
          arguments: { sessionId: "target-b", cursor: "private-token" },
        };
        notify("item/started", { threadId, turnId, item });
        notify("item/completed", {
          threadId,
          turnId,
          item: {
            ...item,
            status: "completed",
            result: {
              isError: promptText.includes("ERROR"),
              content: [{ type: "text", text: "private-transcript" }],
            },
          },
        });
      }
      if (promptText.includes("COMPACT")) notify("thread/compacted", { threadId, turnId });
      notify("item/agentMessage/delta", {
        threadId,
        turnId,
        itemId: "msg",
        delta: JSON.stringify({ ...turnState.params, servers: threads.get(threadId)?.servers }),
      });
      notify("turn/completed", {
        threadId,
        turn: { id: turnId, status: "completed", error: null },
      });
      return;
    }

    if (promptText.includes("ECHO_MODEL_STATE")) {
      const threadMeta = threads.get(threadId);
      notify("item/agentMessage/delta", {
        threadId,
        turnId,
        itemId: "msg-model-state",
        delta: JSON.stringify({
          threadModel: threadMeta?.model ?? null,
          contextWindow: threadMeta?.contextWindow,
          turnModel: turnState.model ?? null,
          turnEffort: turnState.effort ?? null,
          ...(promptText.includes("WITH_TIER")
            ? { serviceTier: turnState.params.serviceTier }
            : {}),
        }),
      });
      notify("turn/completed", {
        threadId,
        turn: { id: turnId, status: "completed", error: null },
      });
      return;
    }

    if (promptText.includes("SPEED_SAMPLE")) {
      const chunk = (delta) =>
        notify("item/agentMessage/delta", { threadId, turnId, itemId: "msg", delta });
      chunk("hello");
      await sleep(160);
      chunk(" world!");
      notify("thread/tokenUsage/updated", {
        threadId,
        turnId,
        tokenUsage: {
          total: { totalTokens: 123456, outputTokens: 9000 },
          last: { outputTokens: 850, reasoningOutputTokens: 800 },
        },
      });
      notify("turn/completed", {
        threadId,
        turn: { id: turnId, status: "completed", error: null },
      });
      return;
    }

    if (promptText.includes("CRASH_NOW")) {
      notify("item/agentMessage/delta", {
        threadId,
        turnId,
        itemId: "msg-crash-1",
        delta: "partial-before-crash",
      });
      await sleep(20);
      process.exit(42);
      return;
    }

    if (promptText.includes("TIMELINE_NATIVE")) {
      const delta = (threadId, itemId, delta) =>
        notify("item/agentMessage/delta", { threadId, turnId, itemId, delta });
      delta(threadId, "A", "初稿");
      notify("item/started", {
        threadId,
        turnId,
        item: {
          id: "spawn",
          type: "collabAgentToolCall",
          receiverThreadIds: ["child"],
          prompt: "secret",
        },
      });
      delta("child", "A", "secret");
      notify("item/completed", {
        threadId: "child",
        turnId,
        item: { id: "nested", type: "collabAgentToolCall", receiverThreadIds: ["grandchild"] },
      });
      delta("grandchild", "A", "nested");
      notify("turn/completed", { threadId: "child", turn: { id: turnId, status: "completed" } });
      notify("item/completed", {
        threadId,
        turnId,
        item: { type: "agentMessage", id: "A", text: "正文😀" },
      });
      delta(threadId, "C", "总结");
      setTimeout(
        () =>
          notify("turn/completed", {
            threadId: "grandchild",
            turn: { id: turnId, status: "completed" },
          }),
        120,
      );
      notify("turn/completed", { threadId, turn: { id: turnId, status: "completed" } });
      return;
    }
    if (promptText.includes("FAIL_TURN")) {
      notify("turn/completed", {
        threadId,
        turn: {
          id: turnId,
          status: "failed",
          error: { message: "Simulated Codex model failure" },
        },
      });
      return;
    }

    if (promptText.includes("CRASH_DURING_PERMISSION")) {
      void requestClient("item/commandExecution/requestApproval", {
        kind: "command",
        threadId,
        turnId,
        itemId: "cmd-crash-1",
        startedAtMs: Date.now(),
        environmentId: null,
        command: "crash",
        reason: "Simulated crash during approval",
      });
      await sleep(150);
      process.exit(42);
      return;
    }

    if (promptText.includes("PERMISSION_TWICE")) {
      const first = await requestClient("item/commandExecution/requestApproval", {
        kind: "command",
        threadId,
        turnId,
        itemId: "cmd-twice-1",
        startedAtMs: Date.now(),
        environmentId: null,
        command: "echo step-1",
        reason: "First command approval",
      });
      const second = await requestClient("item/commandExecution/requestApproval", {
        kind: "command",
        threadId,
        turnId,
        itemId: "cmd-twice-2",
        startedAtMs: Date.now(),
        environmentId: null,
        command: "echo step-1",
        reason: "Second command approval",
      });
      notify("item/agentMessage/delta", {
        threadId,
        turnId,
        itemId: "msg-perm-twice",
        delta: `PERMISSION_1=${first?.decision ?? "cancel"};PERMISSION_2=${second?.decision ?? "cancel"}`,
      });
      notify("turn/completed", {
        threadId,
        turn: { id: turnId, status: "completed", error: null },
      });
      return;
    }

    if (promptText.includes("STREAMING_TOOLS")) {
      notify("item/started", {
        threadId,
        turnId,
        item: {
          type: "commandExecution",
          id: "cmd-stream-1",
          command: "pnpm test",
          cwd: "/repo",
          status: "inProgress",
          commandActions: [{ type: "unknown", command: "pnpm test" }],
          aggregatedOutput: null,
          exitCode: null,
          durationMs: null,
        },
      });
      notify("item/commandExecution/outputDelta", {
        threadId,
        turnId,
        itemId: "cmd-stream-1",
        delta: "PASS step 1\n",
      });
      await sleep(300, controller.signal);
      notify("item/completed", {
        threadId,
        turnId,
        item: {
          type: "commandExecution",
          id: "cmd-stream-1",
          command: "pnpm test",
          cwd: "/repo",
          status: "completed",
          commandActions: [{ type: "unknown", command: "pnpm test" }],
          aggregatedOutput: "PASS step 1\nPASS step 2\n",
          exitCode: 0,
          durationMs: 320,
        },
      });
      notify("item/started", {
        threadId,
        turnId,
        item: {
          type: "fileChange",
          id: "fc-stream-1",
          status: "inProgress",
          changes: [
            {
              path: "src/demo.ts",
              kind: { type: "update", move_path: null },
              diff: "@@ -1 +1,2 @@\n const a = 1;\n+const b = 2;\n",
            },
          ],
        },
      });
      const resp = await requestClient("item/fileChange/requestApproval", {
        threadId,
        turnId,
        itemId: "fc-stream-1",
        startedAtMs: Date.now(),
        reason: "Write src/demo.ts",
        grantRoot: "/repo",
      });
      notify("item/completed", {
        threadId,
        turnId,
        item: {
          type: "fileChange",
          id: "fc-stream-1",
          status: resp?.decision === "decline" ? "declined" : "completed",
          changes: [
            {
              path: "src/demo.ts",
              kind: { type: "update", move_path: null },
              diff: "@@ -1 +1,2 @@\n const a = 1;\n+const b = 2;\n",
            },
          ],
        },
      });
      notify("item/started", {
        threadId,
        turnId,
        item: {
          type: "mcpToolCall",
          id: "mcp-1",
          server: "github",
          tool: "list_issues",
          status: "inProgress",
          arguments: { state: "open" },
          result: null,
          error: null,
          durationMs: null,
        },
      });
      notify("item/mcpToolCall/progress", {
        threadId,
        turnId,
        itemId: "mcp-1",
        message: "Loading page 1",
      });
      await sleep(300, controller.signal);
      notify("item/completed", {
        threadId,
        turnId,
        item: {
          type: "mcpToolCall",
          id: "mcp-1",
          server: "github",
          tool: "list_issues",
          status: "failed",
          arguments: { state: "open" },
          result: null,
          error: { message: "Rate limit exceeded" },
          durationMs: 310,
        },
      });
      notify("item/agentMessage/delta", {
        threadId,
        turnId,
        itemId: "msg-stream-tools",
        delta: "Done.",
      });
      notify("turn/completed", {
        threadId,
        turn: { id: turnId, status: "completed", error: null },
      });
      return;
    }

    if (promptText.includes("FILE_APPROVAL")) {
      const resp = await requestClient("item/fileChange/requestApproval", {
        threadId,
        turnId,
        itemId: "file-change-1",
        startedAtMs: Date.now(),
        reason: "Apply edit to src/index.ts",
        grantRoot: "/tmp/repo",
      });
      notify("item/agentMessage/delta", {
        threadId,
        turnId,
        itemId: "msg-file-approval",
        delta: `FILE_APPROVAL=${resp?.decision ?? "cancel"}`,
      });
      notify("turn/completed", {
        threadId,
        turn: { id: turnId, status: "completed", error: null },
      });
      return;
    }

    if (promptText.includes("NATIVE_ASYNC")) {
      notify("item/completed", {
        threadId,
        turnId,
        item: {
          type: "agentMessage",
          id: "notice",
          delivery: "async",
          text: "建议：\n1. 开发\n2. 测试",
        },
      });
      notify("item/completed", {
        threadId,
        turnId,
        item: {
          type: "agentMessage",
          id: "native",
          delivery: "async",
          text: "哪种颜色？",
          questions: [{ title: "哪种颜色？", options: ["红", "蓝", "绿"] }],
        },
      });
      for (let i = 0; i < 100 && !turnState.steeredInputs.length; i++)
        await new Promise((resolve) => setTimeout(resolve, 20));
      notify("item/agentMessage/delta", {
        threadId,
        turnId,
        itemId: "echo",
        delta: JSON.stringify(turnState.steeredInputs),
      });
      notify("turn/completed", {
        threadId,
        turn: { id: turnId, status: "completed", error: null },
      });
      return;
    }
    if (promptText.includes("ASYNC_QUESTION")) {
      const item = {
        type: "agentMessage",
        id: "choice",
        delivery: "async",
        text: "请选环境",
        questions: [
          {
            id: "previous",
            required: false,
            question: "部署到哪里？",
          },
          {
            id: "env",
            header: "服务端",
            question: "部署到哪里？",
            allowCustom: false,
            options: [
              { label: "测试", value: "test" },
              { label: "预览", value: "preview" },
              { label: "生产", value: "prod" },
            ],
          },
        ],
      };
      for (let i = 0; i < 2; i++) notify("item/completed", { threadId, turnId, item });
      notify("turn/completed", {
        threadId,
        turn: { id: turnId, status: "completed", error: null },
      });
      return;
    }
    if (promptText.includes("WITHDRAW_INPUT")) {
      const requestId = nextServerReqId;
      void requestClient("item/tool/requestUserInput", {
        threadId,
        turnId,
        itemId: "withdraw",
        questions: [{ id: "target", question: "目标？" }],
      });
      notify("serverRequest/resolved", { threadId, requestId });
      await new Promise((resolve) => setTimeout(resolve, 500));
      notify("turn/completed", {
        threadId,
        turn: { id: turnId, status: "completed", error: null },
      });
      return;
    }
    if (promptText.includes("MULTI_INPUT")) {
      const result = await requestClient("item/tool/requestUserInput", {
        threadId,
        turnId,
        itemId: "input",
        questions: [
          {
            id: "env",
            question: "Target?",
            options: [{ label: "staging" }, { label: "production" }],
          },
          { id: "reason", question: "Why?", options: null },
        ],
      });
      notify("item/agentMessage/delta", {
        threadId,
        turnId,
        itemId: "input-result",
        delta: JSON.stringify(result.answers),
      });
      notify("turn/completed", {
        threadId,
        turn: { id: turnId, status: "completed", error: null },
      });
      return;
    }

    if (promptText.includes("ELICITATION")) {
      const resp = await requestClient("mcpServer/elicitation/request", {
        threadId,
        turnId,
        serverName: "deploy-mcp",
        environmentId: null,
        mode: "form",
        message: "Select target environment",
        requestedSchema: {
          type: "object",
          properties: { env: { type: "string", enum: ["staging", "production"] } },
        },
        _meta: null,
      });
      notify("item/agentMessage/delta", {
        threadId,
        turnId,
        itemId: "msg-elicit",
        delta: `ELICITATION_OUTCOME=${JSON.stringify(resp)}`,
      });
      notify("turn/completed", {
        threadId,
        turn: { id: turnId, status: "completed", error: null },
      });
      return;
    }

    if (promptText.includes("PERMISSION")) {
      const resp = await requestClient("item/commandExecution/requestApproval", {
        kind: "command",
        threadId,
        turnId,
        itemId: "cmd-perm-1",
        startedAtMs: Date.now(),
        environmentId: null,
        command: "rm -rf /tmp/demo",
        reason: "Confirm shell execution",
      });
      notify("item/agentMessage/delta", {
        threadId,
        turnId,
        itemId: "msg-perm",
        delta: `PERMISSION_OUTCOME=${resp?.decision ?? "cancel"}`,
      });
      notify("turn/completed", {
        threadId,
        turn: { id: turnId, status: "completed", error: null },
      });
      return;
    }

    if (promptText.includes("PLAN_NATIVE")) {
      notify("turn/plan/updated", { threadId: "child", turnId, plan: [] });
      const plan = [{ step: "检查", status: "pending" }];
      for (const steps of [plan, plan, undefined, []])
        notify("turn/plan/updated", { threadId, turnId, plan: steps });
    }
    if (promptText.includes("RICH_EVENTS")) {
      notify("turn/plan/updated", {
        threadId,
        turnId,
        explanation: "Executing Codex plan",
        plan: [
          { step: "Inspect codebase", status: "completed" },
          { step: "Implement adapter", status: "inProgress" },
          { step: "Run tests", status: "pending" },
        ],
      });
      notify("turn/diff/updated", {
        threadId,
        turnId,
        diff: [
          "diff --git a/src/codex.ts b/src/codex.ts",
          "new file mode 100644",
          "--- /dev/null",
          "+++ b/src/codex.ts",
          "@@ -0,0 +1,2 @@",
          "+export const codex = true;",
          "+export const version = 2;",
          "diff --git a/src/app.ts b/src/app.ts",
          "--- a/src/app.ts",
          "+++ b/src/app.ts",
          "@@ -1,2 +1,2 @@",
          "-const oldVal = 1;",
          "+const newVal = 2;",
        ].join("\n"),
      });
      notify("thread/tokenUsage/updated", {
        threadId,
        turnId,
        tokenUsage: {
          total: {
            totalTokens: 5400,
            inputTokens: 4000,
            cachedInputTokens: 1500,
            cacheWriteInputTokens: 0,
            outputTokens: 1400,
            reasoningOutputTokens: 300,
          },
          last: {
            totalTokens: 3400,
            inputTokens: 2000,
            cachedInputTokens: 1500,
            cacheWriteInputTokens: 0,
            outputTokens: 1400,
            reasoningOutputTokens: 300,
          },
          modelContextWindow: 200000,
        },
      });
      notify("account/rateLimits/updated", {
        rateLimits: {
          limitId: "codex-pro",
          limitName: "Codex Pro",
          planType: "pro",
          primary: {
            usedPercent: 18.5,
            windowDurationMins: 300,
            resetsAt: Math.floor(Date.now() / 1000) + 3600,
          },
          secondary: null,
        },
      });
      notify("item/agentMessage/delta", {
        threadId,
        turnId,
        itemId: "msg-rich-1",
        delta: "rich-events-complete",
      });
      notify("turn/completed", {
        threadId,
        turn: { id: turnId, status: "completed", error: null },
      });
      return;
    }

    if (promptText.includes("SLOW_STREAM")) {
      notify("item/reasoning/summaryTextDelta", {
        threadId,
        turnId,
        itemId: "reason-slow-1",
        delta: "Thinking deeply...",
        summaryIndex: 0,
      });
      notify("item/started", {
        threadId,
        turnId,
        startedAtMs: Date.now(),
        item: {
          type: "commandExecution",
          id: "cmd-slow-1",
          command: "ls -la",
          status: "inProgress",
        },
      });

      const chunks = ["chunk-1 ", "chunk-2 ", "chunk-3 ", "chunk-4 ", "chunk-5"];
      for (const part of chunks) {
        if (controller.signal.aborted) {
          notify("turn/completed", {
            threadId,
            turn: { id: turnId, status: "interrupted", error: null },
          });
          return;
        }
        notify("item/agentMessage/delta", {
          threadId,
          turnId,
          itemId: "msg-slow-1",
          delta: part,
        });
        await sleep(90, controller.signal);
      }

      if (controller.signal.aborted) {
        notify("turn/completed", {
          threadId,
          turn: { id: turnId, status: "interrupted", error: null },
        });
        return;
      }

      if (turnState.steeredInputs.length > 0) {
        notify("item/agentMessage/delta", {
          threadId,
          turnId,
          itemId: "msg-slow-1",
          delta: ` [steered: ${turnState.steeredInputs.join(" | ")}]`,
        });
      }

      notify("item/completed", {
        threadId,
        turnId,
        completedAtMs: Date.now(),
        item: {
          type: "commandExecution",
          id: "cmd-slow-1",
          command: "ls -la",
          status: "completed",
          exitCode: 0,
          aggregatedOutput: "ok",
        },
      });
      notify("turn/completed", {
        threadId,
        turn: { id: turnId, status: "completed", error: null },
      });
      return;
    }

    // Default fast turn with reasoning + tool item + message deltas
    notify("item/reasoning/summaryTextDelta", {
      threadId,
      turnId,
      itemId: "reason-1",
      delta: `Plan for: ${promptText}`,
      summaryIndex: 0,
    });
    notify("item/started", {
      threadId,
      turnId,
      startedAtMs: Date.now(),
      item: {
        type: "commandExecution",
        id: "tc-1",
        command: "cat index.ts",
        status: "inProgress",
      },
    });
    notify("item/completed", {
      threadId,
      turnId,
      completedAtMs: Date.now(),
      item: {
        type: "commandExecution",
        id: "tc-1",
        command: "cat index.ts",
        status: "completed",
        exitCode: 0,
        aggregatedOutput: "42 lines",
      },
    });

    const meta = threads.get(threadId);
    const resumedTag = meta?.resumed ? "[resumed] " : "";
    notify("item/agentMessage/delta", {
      threadId,
      turnId,
      itemId: "msg-1",
      delta: `${resumedTag}Reply: `,
    });
    notify("item/agentMessage/delta", {
      threadId,
      turnId,
      itemId: "msg-1",
      delta: promptText,
    });
    notify("turn/completed", {
      threadId,
      turn: { id: turnId, status: "completed", error: null },
    });
  } finally {
    const current = activeTurns.get(threadId);
    if (current?.turnId === turnId) {
      activeTurns.delete(threadId);
    }
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Number.POSITIVE_INFINITY });

rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) {
    return;
  }
  let msg;
  try {
    msg = JSON.parse(trimmed);
  } catch {
    return;
  }

  // Response from client to server request
  if (msg.id !== undefined && msg.method === undefined) {
    const entry = pendingServerRequests.get(msg.id);
    if (entry) {
      pendingServerRequests.delete(msg.id);
      if (msg.error) {
        entry.reject(new Error(msg.error.message ?? "Client error"));
      } else {
        entry.resolve(msg.result);
      }
    }
    return;
  }

  const { id, method, params } = msg;

  switch (method) {
    case "initialize": {
      send({
        jsonrpc: "2.0",
        id,
        result: {
          userAgent: process.argv.includes("--legacy")
            ? "legacy/0.100.0"
            : "fake-codex-app-server/0.179.0",
          codexHome: "/tmp/.codex",
          platformFamily: "unix",
          platformOs: process.platform,
        },
      });
      break;
    }

    case "initialized": {
      // Notification; no response
      break;
    }

    case "account/read": {
      if (process.env.FAKE_CODEX_AUTH_REQUIRED === "1") {
        send({
          jsonrpc: "2.0",
          id,
          result: {
            account: null,
            requiresOpenaiAuth: true,
          },
        });
      } else {
        send({
          jsonrpc: "2.0",
          id,
          result: {
            account: { type: "chatgpt", email: "dev@example.com", planType: "pro" },
            requiresOpenaiAuth: true,
          },
        });
      }
      break;
    }

    case "model/list": {
      const includeHidden = Boolean(params?.includeHidden);
      const data = includeHidden ? FAKE_CODEX_MODELS : FAKE_CODEX_MODELS.filter((m) => !m.hidden);
      send({
        jsonrpc: "2.0",
        id,
        result: {
          data,
          nextCursor: null,
        },
      });
      break;
    }

    case "skills/list": {
      const cwds = Array.isArray(params?.cwds)
        ? params.cwds
        : typeof params?.cwd === "string"
          ? [params.cwd]
          : [process.cwd()];
      let skills = [];
      if (typeof process.env.FAKE_CODEX_SKILLS_JSON === "string") {
        try {
          const parsed = JSON.parse(process.env.FAKE_CODEX_SKILLS_JSON);
          if (Array.isArray(parsed)) {
            skills = parsed;
          }
        } catch {
          skills = [];
        }
      }
      send({
        jsonrpc: "2.0",
        id,
        result: {
          data: cwds.map((cwd) => ({ cwd, skills })),
        },
      });
      break;
    }

    case "config/read": {
      const mcp_servers = process.argv.includes("--user-koto")
        ? { koto: { command: "personal" } }
        : {};
      send({ jsonrpc: "2.0", id, result: { config: { mcp_servers } } });
      break;
    }
    case "thread/fork":
    case "thread/start": {
      if (process.argv.includes("--reject-mcp") && params.config) {
        send({ jsonrpc: "2.0", id, error: { code: -32602, message: "unsupported mcp_servers" } });
        break;
      }
      const threadId =
        method === "thread/fork"
          ? `fork-of-${params.threadId}`
          : `fake-codex-thread-${nextThreadNum++}`;
      const requestedModel =
        typeof params?.model === "string" && params.model.length > 0 ? params.model : "gpt-6-luna";
      const thread = {
        id: threadId,
        contextWindow: params.config?.model_context_window,
        servers: params.config?.["mcp_servers.koto"]?.command ? ["koto"] : [],
        cwd: params?.cwd ?? process.cwd(),
        name: null,
        preview: "",
        updatedAt: Math.floor(Date.now() / 1000),
        resumed: false,
        model: requestedModel,
      };
      threads.set(threadId, thread);
      send({
        jsonrpc: "2.0",
        id,
        result: {
          thread,
          model: requestedModel,
          cwd: thread.cwd,
        },
      });
      break;
    }

    case "thread/resume": {
      if (process.argv.includes("--missing-rollout")) {
        send({
          jsonrpc: "2.0",
          id,
          error: { code: -32602, message: `no rollout found for thread id ${params.threadId}` },
        });
        break;
      }
      const threadId = params?.threadId;
      const requestedModel =
        typeof params?.model === "string" && params.model.length > 0 ? params.model : "gpt-6-luna";
      const thread = {
        id: threadId,
        contextWindow: params.config?.model_context_window,
        servers: params.config?.["mcp_servers.koto"]?.command ? ["koto"] : [],
        cwd: params?.cwd ?? process.cwd(),
        name: null,
        preview: "",
        updatedAt: Math.floor(Date.now() / 1000),
        resumed: true,
        model: requestedModel,
      };
      threads.set(threadId, thread);
      send({
        jsonrpc: "2.0",
        id,
        result: {
          thread,
          model: requestedModel,
          cwd: thread.cwd,
        },
      });
      break;
    }

    case "thread/list": {
      send({
        jsonrpc: "2.0",
        id,
        result: {
          data: [...threads.values()].map((t) => ({
            id: t.id,
            cwd: t.cwd,
            name: t.name,
            preview: t.preview,
            updatedAt: t.updatedAt,
          })),
        },
      });
      break;
    }

    case "thread/compact/start": {
      const threadId = params?.threadId;
      if (!threads.has(threadId)) throw new Error("unknown thread");
      const turnId = `codex-turn-${nextTurnNum++}`;
      const item = { id: "native-compact", type: "contextCompaction" };
      send({ jsonrpc: "2.0", id, result: {} });
      if (process.argv.includes("--stall-compact")) break;
      if (process.argv.includes("--interrupt-compact")) {
        notify("turn/completed", { threadId, turn: { id: "previous", status: "completed" } });
        notify("turn/started", { threadId, turn: { id: turnId, status: "inProgress" } });
        notify("turn/completed", { threadId, turn: { id: turnId, status: "interrupted" } });
        break;
      }
      notify("turn/started", { threadId, turn: { id: turnId, status: "inProgress" } });
      notify("item/started", { threadId, turnId, item });
      notify("item/completed", { threadId, turnId, item });
      notify("thread/compacted", { threadId, turnId });
      notify("thread/tokenUsage/updated", {
        threadId,
        turnId,
        tokenUsage: { total: { totalTokens: 6100 }, last: { totalTokens: 720 } },
      });
      notify("turn/completed", { threadId, turn: { id: turnId, status: "completed" } });
      break;
    }

    case "turn/start": {
      const threadId = params?.threadId;
      const turnId = `codex-turn-${nextTurnNum++}`;
      const promptText = extractPromptText(params?.input);

      if (promptText.includes("REJECT_CONTEXT") && params.additionalContext) {
        send({
          jsonrpc: "2.0",
          id,
          error: { code: -32602, message: "unknown field additionalContext" },
        });
        break;
      }

      if (promptText.includes("FAIL_TURN_START")) {
        setTimeout(() => {
          send({
            jsonrpc: "2.0",
            id,
            error: {
              code: -32000,
              message: "Simulated turn/start failure",
            },
          });
        }, 50);
        break;
      }

      const startTurn = () => {
        const controller = new AbortController();
        const turnState = {
          params,
          turnId,
          cancel: () => controller.abort(),
          steeredInputs: [],
          model: typeof params?.model === "string" ? params.model : null,
          effort: typeof params?.effort === "string" ? params.effort : null,
        };
        activeTurns.set(threadId, turnState);
        if (promptText.includes("RICH_EVENTS")) {
          for (const id of ["previous", turnId]) {
            notify("turn/plan/updated", {
              threadId,
              turnId: id,
              explanation: id === turnId ? "early" : "late",
              plan: [],
            });
          }
        }

        send({
          jsonrpc: "2.0",
          id,
          result: {
            turn: { id: turnId, status: "inProgress", error: null },
          },
        });

        setImmediate(() => {
          void runTurn(threadId, turnId, promptText, controller, turnState);
        });
      };

      if (promptText.includes("DELAY_TURN_START")) {
        setTimeout(startTurn, 150);
      } else {
        startTurn();
      }
      break;
    }

    case "turn/steer": {
      const threadId = params?.threadId;
      const expectedTurnId = params?.expectedTurnId;
      const active = activeTurns.get(threadId);
      if (!active || active.turnId !== expectedTurnId) {
        send({
          jsonrpc: "2.0",
          id,
          error: {
            code: -32000,
            message: `Active turn mismatch: expected ${expectedTurnId}, got ${active?.turnId ?? "none"}`,
          },
        });
        break;
      }
      const steeredText = extractPromptText(params?.input);
      active.steeredInputs.push(steeredText);
      send({
        jsonrpc: "2.0",
        id,
        result: { turnId: active.turnId },
      });
      break;
    }

    case "turn/interrupt": {
      const threadId = params?.threadId;
      const active = activeTurns.get(threadId);
      if (active) {
        active.cancel();
      }
      send({ jsonrpc: "2.0", id, result: {} });
      break;
    }

    default: {
      if (id !== undefined) {
        send({
          jsonrpc: "2.0",
          id,
          error: { code: -32601, message: `Method not found: ${method}` },
        });
      }
      break;
    }
  }
});
