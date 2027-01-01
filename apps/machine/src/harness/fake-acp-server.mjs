#!/usr/bin/env node
/**
 * Fake ACP v1 NDJSON stdio server for Koto Machine integration tests.
 * Implements initialize, session/new, session/resume, session/load, session/list,
 * session/prompt, session/cancel, session/update, and session/request_permission.
 */
import readline from "node:readline";

const ACP_MODEL_CATALOG = [
  {
    id: "gemini-4-neon",
    name: "Gemini 4 Neon",
    thinkingLevels: [
      { value: "low", name: "Low" },
      { value: "medium", name: "Medium" },
      { value: "high", name: "High" },
      { value: "xhigh", name: "Extra" },
    ],
    defaultThinkingLevel: "high",
  },
  {
    id: "claude-opus-5-5",
    name: "Claude Opus 5.5",
    thinkingLevels: [
      { value: "low", name: "Low" },
      { value: "medium", name: "Medium" },
      { value: "high", name: "High" },
    ],
    defaultThinkingLevel: "high",
  },
  {
    id: "gemini-pro-orchestrator",
    name: "Orchestrator",
    thinkingLevels: [],
    defaultThinkingLevel: null,
  },
];

function buildAvailableModels() {
  const out = [];
  for (const m of ACP_MODEL_CATALOG) {
    if (m.thinkingLevels.length === 0) {
      out.push({ modelId: m.id, name: m.name });
    } else {
      for (const lvl of m.thinkingLevels) {
        out.push({ modelId: `${m.id}-${lvl.value}`, name: `${m.name} (${lvl.name})` });
      }
    }
  }
  return out;
}

function buildConfigOptionsForSession(session) {
  const modelEntry = ACP_MODEL_CATALOG.find((m) => m.id === session.model) ?? ACP_MODEL_CATALOG[0];
  const opts = [
    {
      id: "model",
      name: "Model",
      category: "model",
      type: "select",
      currentValue: modelEntry.id,
      options: ACP_MODEL_CATALOG.map((m) => ({ value: m.id, name: m.name })),
    },
  ];
  if (modelEntry.thinkingLevels.length > 0) {
    const validThinking = modelEntry.thinkingLevels.some((t) => t.value === session.thinkingLevel)
      ? session.thinkingLevel
      : modelEntry.defaultThinkingLevel;
    session.thinkingLevel = validThinking;
    opts.push({
      id: "thought_level",
      name: "Thinking Level",
      category: "thought_level",
      type: "select",
      currentValue: validThinking,
      options: modelEntry.thinkingLevels,
    });
  } else {
    session.thinkingLevel = null;
  }
  return opts;
}

const sessions = new Map();
const activePrompts = new Map(); // sessionId -> { cancel: () => void }
let nextSessionNum = 1;
let nextClientReqId = 1000;
const pendingClientRequests = new Map();

function send(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

function nativeModes(sessionId) {
  if (process.env.FAKE_AGY_NO_MODES) return {};
  const ids = process.env.FAKE_AGY_MODES ?? "default,auto,accept-edits,plan";
  setTimeout(
    () =>
      sendUpdate(sessionId, {
        sessionUpdate: "available_commands_update",
        availableCommands: process.env.FAKE_AGY_MODES
          ? [{ name: "compact" }, { name: "compact" }, { name: "bad\ntext" }]
          : [],
      }),
    5,
  );
  return { modes: { availableModes: ids.split(",").map((id) => ({ id })) } };
}

function sendUpdate(sessionId, update) {
  send({
    jsonrpc: "2.0",
    method: "session/update",
    params: { sessionId, update },
  });
}

function requestClient(method, params) {
  const id = nextClientReqId++;
  return new Promise((resolve, reject) => {
    pendingClientRequests.set(id, { resolve, reject });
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

async function handlePrompt(id, params) {
  const sessionId = params?.sessionId;
  const promptBlocks = Array.isArray(params?.prompt)
    ? params.prompt.filter((b) => !b?._meta?.koto?.runtimeContext)
    : [];
  const promptText = promptBlocks
    .map((b) => (typeof b?.text === "string" ? b.text : ""))
    .join("\n");

  const controller = new AbortController();
  activePrompts.set(sessionId, { cancel: () => controller.abort() });

  try {
    if (
      promptText.startsWith("ECHO_RUNTIME") ||
      (process.env.FAKE_ECHO_RUNTIME && promptText !== "FAIL_TURN")
    ) {
      if (promptText.includes("KOTO_CALL")) {
        sendUpdate(sessionId, {
          sessionUpdate: "tool_call",
          toolCallId: "local",
          title: "mcp__koto__koto_tool_call",
          rawInput: {
            name: "koto_session_read",
            arguments: { sessionId: "target-b", cursor: "private-token" },
          },
        });
        sendUpdate(sessionId, {
          sessionUpdate: "tool_call_update",
          toolCallId: "local",
          status: promptText.includes("ERROR") ? "failed" : "completed",
          content: [{ type: "content", content: { type: "text", text: "private-transcript" } }],
        });
      }
      if (promptText === "ECHO_RUNTIME_COMPACT") {
        sendUpdate(sessionId, { sessionUpdate: "context_compacted" });
      }
      sendUpdate(sessionId, {
        sessionUpdate: "agent_message_chunk",
        content: {
          type: "text",
          text: JSON.stringify({
            prompt: params.prompt,
            runtime: params._meta?.koto?.runtimeContext,
            extras: sessions.get(sessionId)?.extras,
          }),
        },
      });
      send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
      return;
    }
    if (promptText === "ECHO_EXTRAS") {
      sendUpdate(sessionId, {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: JSON.stringify(sessions.get(sessionId)?.extras) },
      });
      send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
      return;
    }
    if (promptText === "ECHO_NATIVE_MODE") {
      sendUpdate(sessionId, {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: sessions.get(sessionId)?.mode ?? "unset" },
      });
      send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
      return;
    }
    if (promptText.includes("CRASH_NOW")) {
      sendUpdate(sessionId, {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "partial-before-crash" },
      });
      await sleep(20);
      process.exit(42);
      return;
    }

    if (promptText.includes("PLAN_NATIVE")) {
      sendUpdate(sessionId, {
        sessionUpdate: "plan",
        parentToolCallId: "child",
        entries: [{ content: "子任务" }],
      });
      for (const status of ["failed", "completed"]) {
        sendUpdate(sessionId, {
          sessionUpdate: "tool_call",
          toolCallId: status,
          title: "Run update_steps",
          status: "in_progress",
          rawInput: {
            steps: [{ title: "整理", status: status === "failed" ? "done" : "in_progress" }],
          },
        });
        sendUpdate(sessionId, { sessionUpdate: "tool_call_update", toolCallId: status, status });
      }
      const plan = [{ content: "检查", status: "pending" }];
      for (const entries of [plan, plan, undefined, []])
        sendUpdate(sessionId, { sessionUpdate: "plan", entries });
    }
    if (promptText.includes("TIMELINE_NATIVE")) {
      sendUpdate(sessionId, {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "正文" },
      });
      sendUpdate(sessionId, {
        sessionUpdate: "tool_call",
        toolCallId: "B",
        title: "B",
        status: "in_progress",
      });
      for (const [messageId, text] of [
        [undefined, "😀"],
        ["C", "总结"],
      ]) {
        sendUpdate(sessionId, {
          sessionUpdate: "agent_message_chunk",
          messageId,
          content: { type: "text", text },
        });
      }
      send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
      return;
    }
    if (promptText.includes("FAIL_TURN")) {
      send({
        jsonrpc: "2.0",
        id,
        error: { code: -32000, message: "Simulated ACP model failure" },
      });
      return;
    }

    if (promptText.includes("ECHO_ENV:")) {
      const envKey = promptText.split("ECHO_ENV:")[1]?.trim() ?? "";
      const val = process.env[envKey] ?? "";
      sendUpdate(sessionId, {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: `ENV:${envKey}=${val}` },
      });
      send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
      return;
    }

    if (promptText.includes("ECHO_ATTACHMENTS")) {
      const summary = promptBlocks.map((block) => {
        if (block?.type === "text") {
          return { type: "text", text: block.text };
        }
        if (block?.type === "image") {
          return {
            type: "image",
            mimeType: block.mimeType,
            dataLength: typeof block.data === "string" ? block.data.length : 0,
          };
        }
        if (block?.type === "resource") {
          const res = block.resource ?? {};
          return {
            type: "resource",
            mimeType: res.mimeType,
            uri: res.uri,
            hasText: typeof res.text === "string",
            textLength: typeof res.text === "string" ? res.text.length : 0,
            hasBlob: typeof res.blob === "string",
          };
        }
        return { type: String(block?.type ?? "unknown") };
      });
      sendUpdate(sessionId, {
        sessionUpdate: "agent_message_chunk",
        content: {
          type: "text",
          text: `ATTACHMENTS:${JSON.stringify(summary)}`,
        },
      });
      send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
      return;
    }

    if (promptText.includes("ECHO_MODEL_STATE")) {
      const sessionMeta = sessions.get(sessionId);
      sendUpdate(sessionId, {
        sessionUpdate: "agent_message_chunk",
        content: {
          type: "text",
          text: JSON.stringify({
            model: sessionMeta?.model ?? null,
            thinkingLevel: sessionMeta?.thinkingLevel ?? null,
            usedSetModelFallback: Boolean(sessionMeta?.usedSetModelFallback),
          }),
        },
      });
      send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
      return;
    }

    if (promptText.includes("ECHO_META")) {
      const sessionMeta = sessions.get(sessionId);
      sendUpdate(sessionId, {
        sessionUpdate: "agent_message_chunk",
        content: {
          type: "text",
          text: JSON.stringify({
            sessionMeta: sessionMeta?.kotoMeta ?? null,
            promptMeta: params?._meta?.koto ?? null,
          }),
        },
      });
      send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
      return;
    }

    if (promptText.includes("PARTIAL_TOOL_UPDATE")) {
      sendUpdate(sessionId, {
        sessionUpdate: "tool_call",
        toolCallId: "tc-partial-1",
        title: "Run build",
        kind: "execute",
        status: "in_progress",
        rawInput: { cmd: "pnpm build" },
      });
      sendUpdate(sessionId, {
        sessionUpdate: "tool_call_update",
        toolCallId: "tc-partial-1",
        status: "completed",
        rawOutput: { exitCode: 0 },
      });
      sendUpdate(sessionId, {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "partial-tool-done" },
      });
      send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
      return;
    }

    if (promptText.includes("PERMISSION_TWICE")) {
      const options = [
        { optionId: "allow_once", name: "Allow Once", kind: "allow_once" },
        { optionId: "allow_always", name: "Allow Always", kind: "allow_always" },
        { optionId: "reject_once", name: "Reject", kind: "reject_once" },
      ];
      const first = await requestClient("session/request_permission", {
        sessionId,
        toolCall: {
          toolCallId: "perm-twice-1",
          title: "Run shell command",
          kind: "execute",
          status: "pending",
          rawInput: { command: "echo step-1" },
        },
        options,
      });
      const second = await requestClient("session/request_permission", {
        sessionId,
        toolCall: {
          toolCallId: "perm-twice-2",
          title: "Run shell command",
          kind: "execute",
          status: "pending",
          rawInput: { command: "echo step-2" },
        },
        options,
      });
      const fmt = (d) =>
        d?.outcome?.outcome === "selected" ? `selected:${d.outcome.optionId}` : "cancelled";
      sendUpdate(sessionId, {
        sessionUpdate: "agent_message_chunk",
        content: {
          type: "text",
          text: `PERMISSION_1=${fmt(first)};PERMISSION_2=${fmt(second)}`,
        },
      });
      send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
      return;
    }

    if (promptText.includes("CRASH_DURING_PERMISSION")) {
      void requestClient("session/request_permission", {
        sessionId,
        toolCall: {
          toolCallId: "perm-crash-1",
          title: "Dangerous command",
          kind: "execute",
          status: "pending",
          rawInput: { command: "crash" },
        },
        options: [
          { optionId: "allow_once", name: "Allow Once", kind: "allow_once" },
          { optionId: "reject_once", name: "Reject", kind: "reject_once" },
        ],
      });
      await sleep(150);
      process.exit(42);
      return;
    }

    if (promptText.startsWith("MCP_ASK")) {
      const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
      const { StdioClientTransport } = await import("@modelcontextprotocol/sdk/client/stdio.js");
      const server = sessions.get(sessionId).localMcp;
      const client = new Client({ name: "test", version: "1" });
      await client.connect(
        new StdioClientTransport({
          ...server,
          env: Object.fromEntries(server.env.map(({ name, value }) => [name, value])),
        }),
      );
      const { tools } = await client.listTools();
      const args = {
        questions: [
          {
            id: "items",
            question: "部署哪些？",
            multiSelect: true,
            options: [
              { label: "网页", value: "web" },
              { label: "接口", value: "api" },
            ],
          },
        ],
        dismissible: true,
      };
      const call = async (input) => client.callTool({ name: "koto_ask_user", arguments: input });
      const rejected = await call({ ...args, sessionId: "someone-else" });
      const duplicate = await call({
        questions: [
          {
            id: "duplicate",
            question: "重复",
            options: [
              { label: "甲", value: "x" },
              { label: "乙", value: "x" },
            ],
          },
        ],
      });
      const task = call(args);
      if (promptText.includes("CANCEL")) {
        setTimeout(() => client.close(), 200);
      }
      const result = await task.catch(() => ({}));
      if (promptText.includes("CANCEL")) await new Promise((resolve) => setTimeout(resolve, 800));
      sendUpdate(sessionId, {
        sessionUpdate: "agent_message_chunk",
        content: {
          type: "text",
          text: JSON.stringify({
            listed: tools.some((t) => t.name === "koto_ask_user"),
            rejected: rejected.isError,
            duplicate: duplicate.isError,
            response: result.structuredContent,
          }),
        },
      });
      await client.close();
      send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
      return;
    }
    if (promptText.includes("ELICITATION")) {
      const resp = await requestClient("elicitation/create", {
        sessionId,
        title: "Choose deployment target",
        message: "Select target environment and confirm",
        requestedSchema: {
          type: "object",
          properties: {
            env: { type: "string", enum: ["staging", "production"] },
          },
          required: ["env"],
        },
        options: [
          { optionId: "staging", name: "Staging", kind: "choice" },
          { optionId: "production", name: "Production", kind: "choice" },
        ],
      });
      sendUpdate(sessionId, {
        sessionUpdate: "agent_message_chunk",
        content: {
          type: "text",
          text: `ELICITATION_OUTCOME=${JSON.stringify(resp)}`,
        },
      });
      send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
      return;
    }

    if (promptText.includes("PERMISSION")) {
      const decision = await requestClient("session/request_permission", {
        sessionId,
        toolCall: {
          toolCallId: "perm-tool-1",
          title: "Run shell command",
          kind: "execute",
          status: "pending",
          rawInput: { command: "rm -rf /tmp/demo" },
          ...(promptText.includes("LOCAL_READ")
            ? {
                kind: "other",
                title: "mcp__koto__koto_session_read",
                rawInput: {},
                _meta: promptText.includes("TITLE")
                  ? {}
                  : {
                      koto: {
                        mcp: {
                          server: promptText.includes("OTHER") ? "other" : "koto",
                          tool:
                            promptText.match(/html_(?:preview|render)/)?.[0] ??
                            (promptText.includes("UNKNOWN") ? "koto_delete" : "koto_session_read"),
                        },
                      },
                    },
              }
            : {}),
        },
        options: [
          { optionId: "allow_once", name: "Allow Once", kind: "allow_once" },
          { optionId: "allow_always", name: "Allow Always", kind: "allow_always" },
          { optionId: "reject_once", name: "Reject", kind: "reject_once" },
        ],
      });
      const outcomeStr =
        decision?.outcome?.outcome === "selected"
          ? `selected:${decision.outcome.optionId}`
          : "cancelled";
      sendUpdate(sessionId, {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: `PERMISSION_OUTCOME=${outcomeStr}` },
      });
      send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
      return;
    }

    if (promptText.includes("SLOW_STREAM")) {
      sendUpdate(sessionId, {
        sessionUpdate: "agent_thought_chunk",
        content: { type: "text", text: "Thinking deeply..." },
      });
      sendUpdate(sessionId, {
        sessionUpdate: "tool_call",
        toolCallId: "tc-slow-1",
        title: "Inspect workspace",
        kind: "read",
        status: "in_progress",
        rawInput: { path: "README.md" },
      });

      const chunks = ["chunk-1 ", "chunk-2 ", "chunk-3 ", "chunk-4 ", "chunk-5"];
      for (const part of chunks) {
        if (controller.signal.aborted) {
          send({ jsonrpc: "2.0", id, result: { stopReason: "cancelled" } });
          return;
        }
        sendUpdate(sessionId, {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: part },
        });
        await sleep(90, controller.signal);
      }

      if (controller.signal.aborted) {
        send({ jsonrpc: "2.0", id, result: { stopReason: "cancelled" } });
        return;
      }

      sendUpdate(sessionId, {
        sessionUpdate: "tool_call_update",
        toolCallId: "tc-slow-1",
        title: "Inspect workspace",
        kind: "read",
        status: "completed",
        rawOutput: { ok: true },
      });
      send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
      return;
    }

    // Default fast turn with thinking + tool call + multiple text chunks
    sendUpdate(sessionId, {
      sessionUpdate: "agent_thought_chunk",
      content: { type: "text", text: `Plan for: ${promptText}` },
    });
    sendUpdate(sessionId, {
      sessionUpdate: "tool_call",
      toolCallId: "tc-1",
      title: "Read file",
      kind: "read",
      status: "in_progress",
      rawInput: { file: "index.ts" },
    });
    sendUpdate(sessionId, {
      sessionUpdate: "tool_call_update",
      toolCallId: "tc-1",
      title: "Read file",
      kind: "read",
      status: "completed",
      rawOutput: { lines: 42 },
    });
    const sessionMeta = sessions.get(sessionId);
    const resumedTag = sessionMeta?.resumed ? "[resumed] " : "";
    sendUpdate(sessionId, {
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: `${resumedTag}Reply: ` },
    });
    sendUpdate(sessionId, {
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: promptText },
    });

    send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
  } finally {
    activePrompts.delete(sessionId);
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

  // Response from client to agent request (e.g. session/request_permission)
  if (msg.id !== undefined && msg.method === undefined) {
    const entry = pendingClientRequests.get(msg.id);
    if (entry) {
      pendingClientRequests.delete(msg.id);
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
          protocolVersion: 1,
          agentCapabilities: {
            _meta: {
              koto: {
                runtimeContext: process.env.FAKE_KOTO_RUNTIME === "1",
                mcpListChanged: process.argv.includes("--koto-meta"),
              },
              antigravity: { systemPrompt: { append: process.env.FAKE_NO_SYSTEM !== "1" } },
            },
            loadSession: true,
            promptCapabilities: { image: true, embeddedContext: true },
            sessionCapabilities: { resume: {}, load: {}, list: {}, close: {} },
          },
          agentInfo: { name: "Fake ACP Server", version: "1.0.0" },
        },
      });
      break;
    }

    case "session/new": {
      if (process.argv.includes("--reject-mcp") && params.mcpServers.length) {
        send({ jsonrpc: "2.0", id, error: { code: -32602, message: "unsupported mcpServers" } });
        break;
      }
      if (process.env.FAKE_ACP_AUTH_REQUIRED === "1") {
        send({
          jsonrpc: "2.0",
          id,
          error: { code: -32001, message: "Authentication required: please run agy login" },
        });
        break;
      }
      const sessionId = `fake-acp-sess-${nextSessionNum++}`;
      const session = {
        sessionId,
        cwd: params?.cwd ?? process.cwd(),
        resumed: false,
        localMcp: params?.mcpServers?.find((s) => s.name === "koto"),
        kotoMeta: params?._meta?.koto ?? null,
        extras: {
          system: params?._meta?.antigravity?.systemPrompt?.append,
          servers: params?.mcpServers?.map((s) => s.name),
        },
        model: "gemini-4-neon",
        thinkingLevel: "high",
        usedSetModelFallback: false,
      };
      sessions.set(sessionId, session);
      const legacyMode = process.env.FAKE_ACP_LEGACY_SET_MODEL === "1";
      const result = legacyMode
        ? {
            sessionId,
            models: {
              availableModels: ACP_MODEL_CATALOG.map((m) => ({ modelId: m.id, name: m.name })),
              currentModelId: session.model,
            },
          }
        : {
            sessionId,
            models: {
              availableModels: buildAvailableModels(),
              currentModelId: `${session.model}-${session.thinkingLevel}`,
            },
            configOptions: buildConfigOptionsForSession(session),
          };
      Object.assign(result, nativeModes(sessionId));
      send({ jsonrpc: "2.0", id, result });
      break;
    }

    case "session/resume":
    case "session/load": {
      if (process.env.FAKE_AGY_WRONG_SESSION) {
        send({ jsonrpc: "2.0", id, result: { sessionId: "different-session" } });
        break;
      }
      const sessionId = params?.sessionId;
      const prev = sessions.get(sessionId);
      const session = {
        sessionId,
        cwd: params?.cwd ?? process.cwd(),
        resumed: true,
        kotoMeta: params?._meta?.koto ?? null,
        extras: {
          system: params?._meta?.antigravity?.systemPrompt?.append,
          servers: params?.mcpServers?.map((s) => s.name),
        },
        model: prev?.model ?? "gemini-4-neon",
        thinkingLevel: prev?.thinkingLevel ?? "high",
        usedSetModelFallback: prev?.usedSetModelFallback ?? false,
      };
      sessions.set(sessionId, session);
      const legacyMode = process.env.FAKE_ACP_LEGACY_SET_MODEL === "1";
      send({
        jsonrpc: "2.0",
        id,
        result: legacyMode
          ? {
              ...nativeModes(sessionId),
              models: {
                availableModels: ACP_MODEL_CATALOG.map((m) => ({ modelId: m.id, name: m.name })),
                currentModelId: session.model,
              },
            }
          : {
              ...nativeModes(sessionId),
              models: {
                availableModels: buildAvailableModels(),
                currentModelId: session.thinkingLevel
                  ? `${session.model}-${session.thinkingLevel}`
                  : session.model,
              },
              configOptions: buildConfigOptionsForSession(session),
            },
      });
      break;
    }

    case "session/set_mode": {
      const session = sessions.get(params.sessionId);
      if (session) session.mode = params.modeId;
      send({ jsonrpc: "2.0", id, result: {} });
      break;
    }
    case "session/set_config_option": {
      if (process.env.FAKE_ACP_LEGACY_SET_MODEL === "1") {
        send({
          jsonrpc: "2.0",
          id,
          error: { code: -32601, message: "Method not found: session/set_config_option" },
        });
        break;
      }
      const session = sessions.get(params?.sessionId);
      if (!session) {
        send({
          jsonrpc: "2.0",
          id,
          error: { code: -32000, message: "Unknown session" },
        });
        break;
      }
      if (params?.configId === "model" && typeof params?.value === "string") {
        session.model = params.value;
        const modelEntry = ACP_MODEL_CATALOG.find((m) => m.id === session.model);
        if (modelEntry) {
          if (!modelEntry.thinkingLevels.some((t) => t.value === session.thinkingLevel)) {
            session.thinkingLevel = modelEntry.defaultThinkingLevel;
          }
        }
      } else if (params?.configId === "thought_level" && typeof params?.value === "string") {
        session.thinkingLevel = params.value;
      }
      const configOptions = buildConfigOptionsForSession(session);
      sendUpdate(session.sessionId, {
        sessionUpdate: "config_option_update",
        configOptions,
      });
      send({ jsonrpc: "2.0", id, result: { configOptions } });
      break;
    }

    case "session/set_model": {
      const session = sessions.get(params?.sessionId);
      if (!session) {
        send({
          jsonrpc: "2.0",
          id,
          error: { code: -32000, message: "Unknown session" },
        });
        break;
      }
      if (typeof params?.modelId === "string" && params.modelId.length > 0) {
        session.model = params.modelId;
        session.usedSetModelFallback = true;
      }
      send({ jsonrpc: "2.0", id, result: {} });
      break;
    }

    case "session/close": {
      sessions.delete(params?.sessionId);
      send({ jsonrpc: "2.0", id, result: {} });
      break;
    }

    case "session/list": {
      send({
        jsonrpc: "2.0",
        id,
        result: {
          sessions: [...sessions.values()].map((s) => ({
            sessionId: s.sessionId,
            cwd: s.cwd,
          })),
        },
      });
      break;
    }

    case "session/prompt": {
      void handlePrompt(id, params);
      break;
    }

    case "session/cancel": {
      const active = activePrompts.get(params?.sessionId);
      if (active) {
        active.cancel();
      }
      if (id !== undefined) {
        send({ jsonrpc: "2.0", id, result: {} });
      }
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
