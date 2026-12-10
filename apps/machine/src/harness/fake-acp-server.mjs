#!/usr/bin/env node
/**
 * Fake ACP v1 NDJSON stdio server for Koto Machine integration tests.
 * Implements initialize, session/new, session/resume, session/load, session/list,
 * session/prompt, session/cancel, session/update, and session/request_permission.
 */
import readline from "node:readline";

const sessions = new Map();
const activePrompts = new Map(); // sessionId -> { cancel: () => void }
let nextSessionNum = 1;
let nextClientReqId = 1000;
const pendingClientRequests = new Map();

function send(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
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
  const promptBlocks = Array.isArray(params?.prompt) ? params.prompt : [];
  const promptText = promptBlocks
    .map((b) => (typeof b?.text === "string" ? b.text : ""))
    .join("\n");

  const controller = new AbortController();
  activePrompts.set(sessionId, { cancel: () => controller.abort() });

  try {
    if (promptText.includes("CRASH_NOW")) {
      sendUpdate(sessionId, {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "partial-before-crash" },
      });
      await sleep(20);
      process.exit(42);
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
      const sessionId = `fake-acp-sess-${nextSessionNum++}`;
      sessions.set(sessionId, {
        sessionId,
        cwd: params?.cwd ?? process.cwd(),
        resumed: false,
        kotoMeta: params?._meta?.koto ?? null,
      });
      send({ jsonrpc: "2.0", id, result: { sessionId } });
      break;
    }

    case "session/resume":
    case "session/load": {
      const sessionId = params?.sessionId;
      sessions.set(sessionId, {
        sessionId,
        cwd: params?.cwd ?? process.cwd(),
        resumed: true,
        kotoMeta: params?._meta?.koto ?? null,
      });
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
