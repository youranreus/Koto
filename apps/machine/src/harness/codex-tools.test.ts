import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ToolCallSummary } from "@koto/protocol";
import { afterEach, describe, expect, it } from "vitest";
import type {
  HarnessPermissionRequest,
  HarnessTelemetryUpdate,
  HarnessToolCallUpdate,
} from "./adapter.ts";
import { CodexHarnessAdapter } from "./codex-adapter.ts";

const currentDir = dirname(fileURLToPath(import.meta.url));
const FAKE_CODEX_SERVER = resolve(currentDir, "fake-codex-server.mjs");

describe("CodexHarnessAdapter M2 tool chain & streaming deltas", () => {
  const disposers: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (disposers.length > 0) {
      await disposers.pop()?.();
    }
  });

  it("uses the loaded model for deltas and excludes hidden reasoning and session totals", async () => {
    const adapter = new CodexHarnessAdapter({
      command: process.execPath,
      args: [FAKE_CODEX_SERVER],
    });
    disposers.push(() => adapter.dispose());
    const input = { sessionId: "speed", runtimeMode: "auto", interactionMode: "default" } as const;
    const handle = await adapter.createSession({
      ...input,
      cwd: process.cwd(),
      model: "gpt-5.3-codex",
    });
    const updates: HarnessTelemetryUpdate[] = [];
    await adapter.prompt(
      { ...input, harnessSessionId: handle.harnessSessionId, prompt: "SPEED_SAMPLE" },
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
    expect(updates.at(-1)?.generationSpeed?.ttftMs).toBeUndefined();
  });

  it("streams command outputDelta, enriches fileChange approval with changes, and forwards MCP progress & error", async () => {
    const adapter = new CodexHarnessAdapter({
      command: process.execPath,
      args: [FAKE_CODEX_SERVER],
    });
    disposers.push(() => adapter.dispose());

    const handle = await adapter.createSession({
      sessionId: "sess-m2-tools",
      cwd: process.cwd(),
      runtimeMode: "approval-required",
      interactionMode: "default",
    });

    const starts: ToolCallSummary[] = [];
    const updates: HarnessToolCallUpdate[] = [];
    const approvals: HarnessPermissionRequest[] = [];

    await adapter.prompt(
      {
        sessionId: "sess-m2-tools",
        harnessSessionId: handle.harnessSessionId,
        prompt: "STREAMING_TOOLS",
        runtimeMode: "approval-required",
        interactionMode: "default",
      },
      {
        onTextDelta: () => {},
        onThinkingDelta: () => {},
        onToolCall: (call) => starts.push(call),
        onToolCallUpdate: (update) => updates.push(update),
        onPermissionRequest: async (req) => {
          approvals.push(req);
          return { outcome: "selected", optionId: "accept", decision: "accept" };
        },
      },
    );

    // 1. commandExecution preserves commandActions, flushes streaming outputDelta, and finalizes exitCode & durationMs
    const cmdStart = starts.find((c) => c.toolCallId === "cmd-stream-1");
    expect(cmdStart?.rawInput).toMatchObject({
      command: "pnpm test",
      cwd: "/repo",
      commandActions: [{ type: "unknown", command: "pnpm test" }],
    });
    const cmdDelta = updates.find(
      (u) => u.toolCallId === "cmd-stream-1" && u.status === "in_progress",
    );
    expect(cmdDelta?.rawOutput).toMatchObject({ output: "PASS step 1\n" });
    const cmdDone = updates.find(
      (u) => u.toolCallId === "cmd-stream-1" && u.status === "completed",
    );
    expect(cmdDone?.rawOutput).toMatchObject({
      output: "PASS step 1\nPASS step 2\n",
      exitCode: 0,
      durationMs: 320,
    });

    // 2. fileChange approval request is enriched with tracked changes/diff from item/started
    expect(approvals).toHaveLength(1);
    expect(approvals[0]?.toolCall?.rawInput).toMatchObject({
      grantRoot: "/repo",
      changes: [
        {
          path: "src/demo.ts",
          kind: { type: "update", move_path: null },
          diff: "@@ -1 +1,2 @@\n const a = 1;\n+const b = 2;\n",
        },
      ],
    });

    // 3. mcpToolCall streams progress and preserves server/tool/arguments/error
    const mcpProgress = updates.find((u) => u.toolCallId === "mcp-1" && u.status === "in_progress");
    expect(mcpProgress?.rawOutput).toMatchObject({ progress: "Loading page 1" });
    const mcpFailed = updates.find((u) => u.toolCallId === "mcp-1" && u.status === "failed");
    expect(mcpFailed?.rawInput).toMatchObject({
      server: "github",
      tool: "list_issues",
      arguments: { state: "open" },
    });
    expect(mcpFailed?.rawOutput).toMatchObject({
      error: "Rate limit exceeded",
      durationMs: 310,
    });
  });
});
