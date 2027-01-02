import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ToolCallSummary } from "@koto/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { AcpHarnessAdapter } from "./acp-adapter.ts";
import {
  type HarnessPlanUpdate,
  type HarnessTelemetryUpdate,
  type HarnessToolCallUpdate,
  HarnessUnresumableContextError,
} from "./adapter.ts";
import { AntigravityHarnessAdapter } from "./antigravity-adapter.ts";

const RICH_ACP_SERVER_SCRIPT = `
import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
let mode = process.env.ACP_TEST_MODE || "rich";
let reqCounter = 0;
const pending = new Map();

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + "\\n");
}

function requestClient(method, params) {
  const id = ++reqCounter;
  return new Promise((resolve) => {
    pending.set(id, resolve);
    send({ jsonrpc: "2.0", id, method, params });
  });
}

rl.on("line", async (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.id !== undefined && msg.method === undefined) {
    const resolver = pending.get(msg.id);
    if (resolver) {
      pending.delete(msg.id);
      resolver(msg.result);
    }
    return;
  }
  const { id, method, params } = msg;
  if (method === "initialize") {
    const caps = mode === "no_resume"
      ? { agentCapabilities: { loadSession: false, sessionCapabilities: {} } }
      : {
          agentCapabilities: {
            loadSession: true,
            sessionCapabilities: { resume: {} },
          },
        };
    send({ jsonrpc: "2.0", id, result: { protocolVersion: 1, ...caps } });
    return;
  }
  if (method === "session/new") {
    send({
      jsonrpc: "2.0",
      id,
      result: {
        sessionId: "acp-rich-1",
        modes: { availableModes: [{ id: "default" }, { id: "auto" }, { id: "accept-edits" }] },
      },
    });
    return;
  }
  if (method === "session/set_mode" || method === "session/set_model") {
    send({ jsonrpc: "2.0", id, result: {} });
    return;
  }
  if (method === "session/prompt" && mode === "speed") {
    for (const text of ["hello", " world!"]) {
      if (text !== "hello") await new Promise(resolve => setTimeout(resolve, 160));
      send({jsonrpc:"2.0",method:"session/update",params:{
        sessionId:params.sessionId,update:{sessionUpdate:"agent_message_chunk",content:{type:"text",text}}
      }});
    }
    send({jsonrpc:"2.0",id,result:{stopReason:"end_turn"}});
    return;
  }
  if (method === "session/prompt") {
    send({
      jsonrpc: "2.0",
      id: undefined,
      method: "session/update",
      params: {
        sessionId: params.sessionId,
        update: {
          sessionUpdate: "plan",
          entries: [
            { content: "读取源码", status: "completed" },
            { content: "应用修改", status: "in_progress" },
          ],
        },
      },
    });
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: params.sessionId,
        update: {
          sessionUpdate: "tool_call",
          toolCallId: "acp-edit-1",
          title: "Edit src/index.ts",
          kind: "edit",
          status: "in_progress",
          locations: [{ path: "src/index.ts", line: 1 }],
          content: [{ type: "diff", path: "src/index.ts", oldText: "export const a = 1;\\n", newText: "export const a = 2;\\n" }],
        },
      },
    });
    const perm = await requestClient("session/request_permission", {
      sessionId: params.sessionId,
      toolCall: {
        toolCallId: "acp-edit-1",
        title: "Edit src/index.ts",
        kind: "edit",
        status: "pending",
      },
      options: mode === "agy_session_only"
        ? [{ optionId: "allow_sess", name: "Allow for Session", kind: "allow_session" }]
        : [
            { optionId: "allow_once", name: "Allow Once", kind: "allow_once" },
            { optionId: "reject_once", name: "Decline", kind: "reject_once" },
          ],
    });
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: params.sessionId,
        update: {
          sessionUpdate: "tool_call_update",
          toolCallId: "acp-edit-1",
          status: perm?.outcome?.optionId === "reject_once" ? "declined" : "completed",
          content: [{ type: "content", content: { type: "text", text: "updated src/index.ts" } }],
        },
      },
    });
    if (mode === "agy_turn_usage" && params.prompt.at(-1)?.text === "/compact") {
      send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn",
        usage: { inputTokens: 3003, cachedReadTokens: 19440, outputTokens: 440, totalTokens: 22883 }
      } });
      return;
    }
    if (mode === "agy_turn_usage") {
      for (const [used,totalTokens] of [[67269,67269],[37078,104347]]) {
        send({ jsonrpc: "2.0", method: "session/update", params: {
          sessionId: params.sessionId,
          update: { sessionUpdate:"usage_update", used, size:1048576,
            _meta:{ antigravity:{ turnUsage:{ inputTokens:totalTokens-20, outputTokens:20, totalTokens } } } }
        } });
      }
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: params.sessionId,
          update: {
            sessionUpdate: "usage_update",
            used: 46687,
            size: 1048576,
            _meta: {
              antigravity: {
                turnUsage: {
                  inputTokens: 149813,
                  outputTokens: 21,
                  cachedReadTokens: 1200,
                  totalTokens: 151034,
                },
              },
            },
          },
        },
      });
      send({
        jsonrpc: "2.0",
        id,
        result: {
          stopReason: "end_turn",
          usage: {
            inputTokens: 149813,
            outputTokens: 21,
            cachedReadTokens: 1200,
            totalTokens: 151034,
          },
        },
      });
      return;
    }
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: params.sessionId,
        update: {
          sessionUpdate: "usage_update",
          used: 4200,
          size: 128000,
          inputTokens: 4000,
          outputTokens: 200,
        },
      },
    });
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: params.sessionId,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "done:" + (perm?.outcome?.optionId || "cancelled") },
        },
      },
    });
    send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
  }
});
`;

describe("AcpHarnessAdapter & AntigravityHarnessAdapter rich tool chain, plan, usage & resume", () => {
  const disposers: Array<() => Promise<void>> = [];
  const tempDirs: string[] = [];

  function writeServerScript(): string {
    const dir = mkdtempSync(join(tmpdir(), "koto-acp-tools-"));
    tempDirs.push(dir);
    const scriptPath = join(dir, "rich-acp-server.mjs");
    writeFileSync(scriptPath, RICH_ACP_SERVER_SCRIPT, "utf8");
    return scriptPath;
  }

  afterEach(async () => {
    while (disposers.length > 0) {
      await disposers.pop()?.();
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  it("samples ACP output on Gemini", async () => {
    const adapter = new AcpHarnessAdapter({
      harnessId: "acp",
      command: process.execPath,
      args: [writeServerScript()],
      getEnv: () => ({ ...process.env, ACP_TEST_MODE: "speed" }),
    });
    disposers.push(() => adapter.dispose());
    const input = { sessionId: "speed", runtimeMode: "auto", interactionMode: "default" } as const;
    const handle = await adapter.createSession({
      ...input,
      cwd: process.cwd(),
      model: "gemini-4-neon",
    });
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
      generationSpeed: { estimated: true, outputTokens: 2 },
    });
  });

  it("extracts ACP diff content, locations, plan updates, usage_update telemetry, and declined markers", async () => {
    const scriptPath = writeServerScript();
    const adapter = new AcpHarnessAdapter({
      harnessId: "acp",
      command: process.execPath,
      args: [scriptPath],
    });
    disposers.push(() => adapter.dispose());

    const handle = await adapter.createSession({
      sessionId: "sess-acp-rich",
      cwd: process.cwd(),
      runtimeMode: "approval-required",
      interactionMode: "default",
    });

    const starts: ToolCallSummary[] = [];
    const updates: HarnessToolCallUpdate[] = [];
    const plans: HarnessPlanUpdate[] = [];
    const telemetries: HarnessTelemetryUpdate[] = [];

    await adapter.prompt(
      {
        sessionId: "sess-acp-rich",
        harnessSessionId: handle.harnessSessionId,
        prompt: "edit file",
        runtimeMode: "approval-required",
        interactionMode: "default",
      },
      {
        onTextDelta: () => {},
        onThinkingDelta: () => {},
        onToolCall: (call) => starts.push(call),
        onToolCallUpdate: (patch) => updates.push(patch),
        onPlanUpdate: (plan) => plans.push(plan),
        onTelemetryUpdate: (t) => telemetries.push(t),
        onPermissionRequest: async () => ({
          outcome: "selected",
          optionId: "reject_once",
          decision: "decline",
        }),
      },
    );

    expect(plans).toHaveLength(1);
    expect(plans[0]?.steps).toEqual([
      { step: "读取源码", status: "completed" },
      { step: "应用修改", status: "in_progress" },
    ]);

    expect(starts[0]?.rawInput).toMatchObject({
      path: "src/index.ts",
      changes: [
        {
          path: "src/index.ts",
          kind: "update",
          diff: expect.stringContaining("-export const a = 1;\n+export const a = 2;"),
        },
      ],
    });

    expect(
      updates.some(
        (u) =>
          u.status === "cancelled" && (u.rawOutput as { declined?: boolean })?.declined === true,
      ),
    ).toBe(true);
    expect(
      updates.some((u) => (u.rawOutput as { output?: string })?.output === "updated src/index.ts"),
    ).toBe(true);

    expect(telemetries).toHaveLength(1);
    expect(telemetries[0]?.tokenUsage).toMatchObject({
      contextTokens: 4200,
      modelContextWindow: 128_000,
      inputTokens: 4000,
      outputTokens: 200,
      totalTokens: 4200,
    });
  });

  it("throws HarnessUnresumableContextError when ACP agent supports neither session/resume nor session/load", async () => {
    const scriptPath = writeServerScript();
    const adapter = new AcpHarnessAdapter({
      harnessId: "acp",
      command: process.execPath,
      args: [scriptPath],
      getEnv: () => ({ ...process.env, ACP_TEST_MODE: "no_resume" }),
    });
    disposers.push(() => adapter.dispose());

    await expect(
      adapter.resumeSession({
        sessionId: "sess-no-resume",
        harnessSessionId: "old-id",
        cwd: process.cwd(),
        runtimeMode: "approval-required",
        interactionMode: "default",
      }),
    ).rejects.toBeInstanceOf(HarnessUnresumableContextError);
  });

  it("auto-approves Antigravity full-access turns even when agent only offers allow_session", async () => {
    const scriptPath = writeServerScript();
    const adapter = new AntigravityHarnessAdapter({
      command: process.execPath,
      args: [scriptPath],
      getEnv: () => ({ ...process.env, ACP_TEST_MODE: "agy_session_only" }),
    });
    disposers.push(() => adapter.dispose());

    const handle = await adapter.createSession({
      sessionId: "sess-agy-full",
      cwd: process.cwd(),
      runtimeMode: "full-access",
      interactionMode: "default",
    });

    let promptedUser = false;
    let text = "";
    await adapter.prompt(
      {
        sessionId: "sess-agy-full",
        harnessSessionId: handle.harnessSessionId,
        prompt: "edit file",
        runtimeMode: "full-access",
        interactionMode: "default",
      },
      {
        onTextDelta: (d) => {
          text += d;
        },
        onThinkingDelta: () => {},
        onToolCall: () => {},
        onToolCallUpdate: () => {},
        onPermissionRequest: async () => {
          promptedUser = true;
          return { outcome: "cancelled" };
        },
      },
    );

    expect(promptedUser).toBe(false);
    expect(text).toBe("done:allow_sess");
  });

  it("preserves Antigravity usage_update modelContextWindow across session/prompt final usage payload", async () => {
    const scriptPath = writeServerScript();
    const adapter = new AntigravityHarnessAdapter({
      command: process.execPath,
      args: [scriptPath],
      getEnv: () => ({ ...process.env, ACP_TEST_MODE: "agy_turn_usage" }),
    });
    disposers.push(() => adapter.dispose());

    const handle = await adapter.createSession({
      sessionId: "sess-agy-usage",
      cwd: process.cwd(),
      runtimeMode: "approval-required",
      interactionMode: "default",
    });

    const compactions: unknown[] = [];
    const telemetries: HarnessTelemetryUpdate[] = [];
    await adapter.prompt(
      {
        sessionId: "sess-agy-usage",
        harnessSessionId: handle.harnessSessionId,
        prompt: "hi",
        runtimeMode: "approval-required",
        interactionMode: "default",
      },
      {
        onTextDelta: () => {},
        onThinkingDelta: () => {},
        onToolCall: () => {},
        onToolCallUpdate: () => {},
        onContextCompaction: (event) => compactions.push(event),
        onTelemetryUpdate: (t) => telemetries.push(t),
        onPermissionRequest: async () => ({
          outcome: "selected",
          optionId: "allow_once",
          decision: "accept",
        }),
      },
    );

    expect(compactions).toEqual([
      {
        status: "completed",
        trigger: "auto",
        inferred: true,
        beforeTokens: 67269,
        afterTokens: 37078,
      },
    ]);
    expect(telemetries.length).toBeGreaterThanOrEqual(2);
    const latest = telemetries.at(-1)?.tokenUsage;
    expect(latest).toMatchObject({
      contextTokens: 46687,
      modelContextWindow: 1048576,
      scope: "turn",
      inputTokens: 151013,
      outputTokens: 21,
      cachedInputTokens: 1200,
      totalTokens: 151034,
    });
    await adapter.compactContext(
      {
        sessionId: "sess-agy-usage",
        harnessSessionId: handle.harnessSessionId,
        runtimeMode: "approval-required",
        interactionMode: "default",
      },
      {
        onTextDelta: () => {},
        onThinkingDelta: () => {},
        onToolCall: () => {},
        onToolCallUpdate: () => {},
        onPermissionRequest: async () => ({ outcome: "cancelled" }),
        onContextCompaction: (event) => compactions.push(event),
      },
    );
    expect(compactions).toHaveLength(2);
    expect(compactions[1]).toEqual({ status: "completed", trigger: "manual" });
  });
});
