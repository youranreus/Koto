import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { AcpHarnessAdapter } from "./acp-adapter.ts";
import { AntigravityHarnessAdapter } from "./antigravity-adapter.ts";

it("applies full access only for the selected turn and never grants a persistent permission", async () => {
  const adapter = new AntigravityHarnessAdapter({
    command: process.execPath,
    args: [`${import.meta.dirname}/fake-acp-server.mjs`],
  });
  try {
    const input = {
      sessionId: "permissions",
      cwd: process.cwd(),
      runtimeMode: "approval-required",
      interactionMode: "default",
    } as const;
    const { harnessSessionId } = await adapter.createSession(input);
    const outcomes: string[] = [];
    for (const runtimeMode of ["approval-required", "full-access", "approval-required"] as const) {
      await adapter.prompt(
        { ...input, harnessSessionId, runtimeMode, prompt: "PERMISSION" },
        {
          onTextDelta: (text) => outcomes.push(text),
          onToolCall: () => {},
          onToolCallUpdate: () => {},
          onThinkingDelta: () => {},
          onPermissionRequest: async () => ({ outcome: "cancelled" }),
        },
      );
    }
    const questions: unknown[] = [];
    await adapter.prompt(
      { ...input, harnessSessionId, runtimeMode: "full-access", prompt: "ELICITATION" },
      {
        onTextDelta: (text) => outcomes.push(text),
        onThinkingDelta: () => {},
        onToolCall: () => {},
        onToolCallUpdate: () => {},
        onPermissionRequest: async (request) => {
          questions.push(request.requestedSchema?.questions);
          return {
            outcome: "elicitation_response",
            action: "accept",
            content: { env: "production" },
          };
        },
      },
    );
    expect(questions).toMatchObject([
      [
        {
          id: "env",
          required: true,
          allowCustom: false,
          options: [{ value: "staging", label: "Staging" }, { value: "production" }],
        },
      ],
    ]);
    expect(outcomes).toEqual([
      "PERMISSION_OUTCOME=cancelled",
      "PERMISSION_OUTCOME=selected:allow_once",
      "PERMISSION_OUTCOME=cancelled",
      'ELICITATION_OUTCOME={"action":"accept","content":{"env":"production"}}',
    ]);
  } finally {
    await adapter.dispose();
  }
});

it("resets native modes on the same ACP connection, including after planning", async () => {
  const adapter = new AntigravityHarnessAdapter({
    command: process.execPath,
    args: [`${import.meta.dirname}/fake-acp-server.mjs`],
  });
  try {
    const input = {
      sessionId: "modes",
      cwd: process.cwd(),
      runtimeMode: "approval-required",
      interactionMode: "default",
    } as const;
    const { harnessSessionId } = await adapter.createSession(input);
    const modes: string[] = [];
    for (const [runtimeMode, interactionMode] of [
      ["auto", "default"],
      ["auto-accept-edits", "default"],
      ["full-access", "plan"],
      ["full-access", "default"],
      ["approval-required", "default"],
    ] as const) {
      await adapter.prompt(
        { ...input, harnessSessionId, runtimeMode, interactionMode, prompt: "ECHO_NATIVE_MODE" },
        {
          onTextDelta: (t) => modes.push(t),
          onThinkingDelta: () => {},
          onToolCall: () => {},
          onToolCallUpdate: () => {},
        },
      );
    }
    expect(modes).toEqual(["auto", "accept-edits", "plan", "default", "default"]);
  } finally {
    await adapter.dispose();
  }
});

it("negotiates restricted modes, filters slash commands, and only sends trusted extensions to Antigravity", async () => {
  const settingsDirectory = mkdtempSync(join(tmpdir(), "koto-agy-"));
  const options = {
    command: process.execPath,
    args: [`${import.meta.dirname}/fake-acp-server.mjs`],
    getEnv: () => ({ ...process.env, FAKE_AGY_MODES: "default,plan" }),
  };
  const agy = new AntigravityHarnessAdapter({ ...options, settingsDirectory });
  const generic = new AcpHarnessAdapter({ ...options, harnessId: "acp" });
  const legacy = new AntigravityHarnessAdapter({
    ...options,
    settingsDirectory,
    getEnv: () => ({ ...options.getEnv(), FAKE_NO_SYSTEM: "1" }),
  });
  try {
    writeFileSync(
      join(settingsDirectory, "antigravity.json"),
      JSON.stringify({
        systemPrompt: "Verification",
        mcpServers: [{ name: "fixture", command: "test" }],
      }),
    );
    const base = {
      sessionId: "extensions",
      kotoMcp: {
        command: "node",
        args: Array.of("bridge"),
        env: {},
        instructions: () => "Local tools",
      },
      runtimeContext: { stable: "host", dynamic: "main" },
      cwd: settingsDirectory,
      runtimeMode: "approval-required",
      interactionMode: "default",
    } as const;
    const probe = await agy.probe({ cwd: settingsDirectory });
    expect(probe.capabilities.slashCommands).toEqual(["compact"]);
    expect(probe.capabilities.compactContext).toBe(true);
    expect(probe.capabilities.availableModes).toEqual(["default", "plan"]);
    await expect(legacy.createSession(base)).rejects.toThrow("不支持追加系统指令");
    const results: string[] = [];
    const callbacks = {
      onTextDelta: (t: string) => results.push(t),
      onThinkingDelta: () => {},
      onToolCall: () => {},
      onToolCallUpdate: () => {},
    };
    const { harnessSessionId } = await agy.createSession(base);
    const input = { ...base, harnessSessionId, prompt: "ECHO_EXTRAS" };
    await expect(agy.prompt({ ...input, runtimeMode: "auto" }, callbacks)).rejects.toThrow(
      "不支持所选模式",
    );
    await agy.prompt(input, callbacks);
    await agy.unloadSession(base.sessionId);
    await agy.resumeSession(input);
    await agy.prompt(input, callbacks);
    const other = await generic.createSession(base);
    await generic.prompt({ ...input, harnessSessionId: other.harnessSessionId }, callbacks);
    expect(results.map((t) => JSON.parse(t))).toEqual([
      { system: "Verification\n\nhost", servers: ["fixture", "koto"] },
      { system: "Verification\n\nhost", servers: ["fixture", "koto"] },
      { servers: ["koto"] },
    ]);
  } finally {
    await Promise.all([agy.dispose(), legacy.dispose(), generic.dispose()]);
    rmSync(settingsDirectory, { recursive: true, force: true });
  }
});

it("fails closed when an old CLI does not declare session modes", async () => {
  const adapter = new AntigravityHarnessAdapter({
    command: process.execPath,
    args: [`${import.meta.dirname}/fake-acp-server.mjs`],
    getEnv: () => ({ ...process.env, FAKE_AGY_NO_MODES: "1" }),
  });
  try {
    const probe = await adapter.probe();
    expect(probe.capabilities.availableModes).toEqual([]);
    expect(adapter.supportsStrategy(probe.capabilities, "full-access", "default")).toBe(false);
    expect(adapter.supportsStrategy(probe.capabilities, "approval-required", "plan")).toBe(false);
  } finally {
    await adapter.dispose();
  }
});

it("does not replace a session when the agent returns a different ID during recovery", async () => {
  const adapter = new AntigravityHarnessAdapter({
    command: process.execPath,
    args: [`${import.meta.dirname}/fake-acp-server.mjs`],
    getEnv: () => ({ ...process.env, FAKE_AGY_WRONG_SESSION: "1" }),
  });
  try {
    await expect(
      adapter.resumeSession({
        sessionId: "old",
        harnessSessionId: "old-agent",
        cwd: process.cwd(),
        runtimeMode: "approval-required",
        interactionMode: "default",
      }),
    ).rejects.toThrow("未能恢复原会话");
    expect(adapter.isSessionLoaded("old")).toBe(false);
  } finally {
    await adapter.dispose();
  }
});
