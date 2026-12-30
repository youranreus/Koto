import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { AcpHarnessAdapter } from "./acp-adapter.ts";
import type { HarnessSessionModelConfigState } from "./adapter.ts";
import { ClaudeHarnessAdapter } from "./claude-adapter.ts";
import { CodexHarnessAdapter } from "./codex-adapter.ts";
import { createFakeClaudeSdk } from "./fake-claude-sdk.ts";

const currentDir = dirname(fileURLToPath(import.meta.url));
const FAKE_ACP_SERVER = resolve(currentDir, "fake-acp-server.mjs");
const FAKE_CODEX_SERVER = resolve(currentDir, "fake-codex-server.mjs");

function createNoopCallbacks(textChunks: string[]) {
  return {
    onTextDelta: (delta: string) => textChunks.push(delta),
    onThinkingDelta: () => {},
    onToolCall: () => {},
    onToolCallUpdate: () => {},
  };
}

describe("Three-track HarnessAdapter probe, model & thinking matrix, and live switching", () => {
  const disposers: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (disposers.length > 0) {
      const dispose = disposers.pop();
      if (dispose) {
        await dispose();
      }
    }
  });

  describe("AcpHarnessAdapter (Antigravity agy acp)", () => {
    it("probes models and per-model thinking levels via configOptions + models, and reports not_installed / not_authenticated cleanly", async () => {
      const adapter = new AcpHarnessAdapter({
        harnessId: "antigravity",
        command: process.execPath,
        args: [FAKE_ACP_SERVER],
      });
      disposers.push(() => adapter.dispose());

      const probe = await adapter.probe();
      expect(probe.status).toBe("ready");
      expect(probe.version).toBe("1.0.0");
      expect(probe.detectedDefaultModel).toBe("gemini-4-neon");
      expect(probe.detectedDefaultThinkingLevel).toBe("high");
      expect(probe.models.map((m) => m.id)).toEqual([
        "gemini-4-neon",
        "claude-opus-5-5",
        "gemini-pro-orchestrator",
      ]);

      const neon = probe.models.find((m) => m.id === "gemini-4-neon");
      expect(neon?.supportedThinkingLevels.map((t) => t.value)).toEqual([
        "low",
        "medium",
        "high",
        "xhigh",
      ]);
      const opus = probe.models.find((m) => m.id === "claude-opus-5-5");
      expect(opus?.supportedThinkingLevels.map((t) => t.value)).toEqual(["low", "medium", "high"]);
      const orch = probe.models.find((m) => m.id === "gemini-pro-orchestrator");
      expect(orch?.supportedThinkingLevels).toEqual([]);

      // Missing binary -> not_installed
      const missingAdapter = new AcpHarnessAdapter({
        harnessId: "antigravity",
        command: "/nonexistent/path/to/agy-missing-bin",
        args: ["acp"],
      });
      const missingProbe = await missingAdapter.probe();
      expect(missingProbe.status).toBe("not_installed");
      expect(missingProbe.models).toEqual([]);

      // Auth required -> not_authenticated
      const unauthAdapter = new AcpHarnessAdapter({
        harnessId: "antigravity",
        command: process.execPath,
        args: [FAKE_ACP_SERVER],
        getEnv: () => ({ ...process.env, FAKE_ACP_AUTH_REQUIRED: "1" }),
      });
      const unauthProbe = await unauthAdapter.probe();
      expect(unauthProbe.status).toBe("not_authenticated");
    });

    it("applies model and thinkingLevel via session/set_config_option on create and live switch, refreshing thought_level via config_option_update", async () => {
      const adapter = new AcpHarnessAdapter({
        harnessId: "antigravity",
        command: process.execPath,
        args: [FAKE_ACP_SERVER],
      });
      disposers.push(() => adapter.dispose());

      const updates: HarnessSessionModelConfigState[] = [];
      const handle = await adapter.createSession({
        sessionId: "sess-acp-model",
        cwd: process.cwd(),
        runtimeMode: "approval-required",
        interactionMode: "default",
        model: "gemini-4-neon",
        thinkingLevel: "xhigh",
        onModelConfigUpdate: (u) => updates.push(u),
      });

      expect(handle.model).toBe("gemini-4-neon");
      expect(handle.thinkingLevel).toBe("xhigh");
      expect(handle.availableThinkingLevels?.map((t) => t.value)).toEqual([
        "low",
        "medium",
        "high",
        "xhigh",
      ]);

      // Switch model live to claude-opus-5-5 -> server emits config_option_update narrowing thought_level to [low, medium, high]
      const switched = await adapter.updateSessionConfig({
        sessionId: "sess-acp-model",
        harnessSessionId: handle.harnessSessionId,
        model: "claude-opus-5-5",
      });

      expect(switched.model).toBe("claude-opus-5-5");
      expect(switched.thinkingLevel).toBe("high");
      expect(switched.availableThinkingLevels?.map((t) => t.value)).toEqual([
        "low",
        "medium",
        "high",
      ]);
      expect(updates.some((u) => u.model === "claude-opus-5-5")).toBe(true);

      // Update thinking level live and verify prompt sees updated config
      const updatedThinking = await adapter.updateSessionConfig({
        sessionId: "sess-acp-model",
        harnessSessionId: handle.harnessSessionId,
        thinkingLevel: "low",
      });
      expect(updatedThinking.thinkingLevel).toBe("low");

      const chunks: string[] = [];
      await adapter.prompt(
        {
          sessionId: "sess-acp-model",
          harnessSessionId: handle.harnessSessionId,
          prompt: "ECHO_MODEL_STATE",
          runtimeMode: "approval-required",
          interactionMode: "default",
          model: "claude-opus-5-5",
          thinkingLevel: "low",
        },
        createNoopCallbacks(chunks),
      );
      const state = JSON.parse(chunks.join("")) as {
        model: string;
        thinkingLevel: string;
        usedSetModelFallback: boolean;
      };
      expect(state.model).toBe("claude-opus-5-5");
      expect(state.thinkingLevel).toBe("low");
      expect(state.usedSetModelFallback).toBe(false);
    });

    it("falls back to session/set_model when ACP server does not expose configOptions", async () => {
      const adapter = new AcpHarnessAdapter({
        harnessId: "acp",
        command: process.execPath,
        args: [FAKE_ACP_SERVER],
        getEnv: () => ({ ...process.env, FAKE_ACP_LEGACY_SET_MODEL: "1" }),
      });
      disposers.push(() => adapter.dispose());

      const handle = await adapter.createSession({
        sessionId: "sess-acp-legacy",
        cwd: process.cwd(),
        runtimeMode: "approval-required",
        interactionMode: "default",
        model: "claude-opus-5-5",
      });
      expect(handle.model).toBe("claude-opus-5-5");

      const chunks: string[] = [];
      await adapter.prompt(
        {
          sessionId: "sess-acp-legacy",
          harnessSessionId: handle.harnessSessionId,
          prompt: "ECHO_MODEL_STATE",
          runtimeMode: "approval-required",
          interactionMode: "default",
          model: "claude-opus-5-5",
        },
        createNoopCallbacks(chunks),
      );
      const state = JSON.parse(chunks.join("")) as {
        model: string;
        usedSetModelFallback: boolean;
      };
      expect(state.model).toBe("claude-opus-5-5");
      expect(state.usedSetModelFallback).toBe(true);
    });
  });

  describe("CodexHarnessAdapter (codex app-server)", () => {
    it("probes model/list with supportedReasoningEfforts and defaultReasoningEffort, and detects not_authenticated", async () => {
      const adapter = new CodexHarnessAdapter({
        harnessId: "codex",
        command: process.execPath,
        args: [FAKE_CODEX_SERVER],
      });
      disposers.push(() => adapter.dispose());

      const probe = await adapter.probe();
      expect(probe.status).toBe("ready");
      expect(probe.detectedDefaultModel).toBe("gpt-6-luna");
      expect(probe.detectedDefaultThinkingLevel).toBe("medium");
      expect(probe.models.map((m) => !!m.supportsFastMode)).toEqual([true, false]);
      expect(probe.models.map((m) => m.id)).toEqual(["gpt-6-luna", "gpt-5.3-codex"]);
      expect(probe.models[0]?.supportedThinkingLevels.map((t) => t.value)).toEqual([
        "low",
        "medium",
        "high",
        "xhigh",
      ]);

      const unauthAdapter = new CodexHarnessAdapter({
        harnessId: "codex",
        command: process.execPath,
        args: [FAKE_CODEX_SERVER],
        getEnv: () => ({ ...process.env, FAKE_CODEX_AUTH_REQUIRED: "1" }),
      });
      const unauthProbe = await unauthAdapter.probe();
      expect(unauthProbe.status).toBe("not_authenticated");
    });

    it("passes model on thread/start & thread/resume and model + effort on every turn/start", async () => {
      const adapter = new CodexHarnessAdapter({
        harnessId: "codex",
        command: process.execPath,
        args: [FAKE_CODEX_SERVER],
      });
      disposers.push(() => adapter.dispose());

      const handle = await adapter.createSession({
        sessionId: "sess-codex-model",
        cwd: process.cwd(),
        runtimeMode: "approval-required",
        interactionMode: "default",
        model: "gpt-6-luna",
        thinkingLevel: "high",
      });
      expect(handle.model).toBe("gpt-6-luna");
      expect(handle.thinkingLevel).toBe("high");

      const chunks1: string[] = [];
      await adapter.prompt(
        {
          sessionId: "sess-codex-model",
          harnessSessionId: handle.harnessSessionId,
          prompt: "ECHO_MODEL_STATE",
          runtimeMode: "approval-required",
          interactionMode: "default",
          model: "gpt-6-luna",
          thinkingLevel: "high",
        },
        createNoopCallbacks(chunks1),
      );
      expect(JSON.parse(chunks1.join(""))).toEqual({
        threadModel: "gpt-6-luna",
        turnModel: "gpt-6-luna",
        turnEffort: "high",
      });

      // Live switch model and effort -> applied on next turn/start
      await adapter.updateSessionConfig({
        sessionId: "sess-codex-model",
        harnessSessionId: handle.harnessSessionId,
        model: "gpt-5.3-codex",
        thinkingLevel: "low",
      });

      const chunks2: string[] = [];
      await adapter.prompt(
        {
          sessionId: "sess-codex-model",
          harnessSessionId: handle.harnessSessionId,
          prompt: "ECHO_MODEL_STATE",
          runtimeMode: "approval-required",
          interactionMode: "default",
        },
        createNoopCallbacks(chunks2),
      );
      expect(JSON.parse(chunks2.join(""))).toEqual({
        threadModel: "gpt-6-luna",
        turnModel: "gpt-5.3-codex",
        turnEffort: "low",
      });

      expect(adapter.needsWindowReload("sess-codex-model", "872000")).toBe(true);
      // Unload and resume -> passes updated model to thread/resume
      await adapter.unloadSession("sess-codex-model");
      const resumed = await adapter.resumeSession({
        sessionId: "sess-codex-model",
        harnessSessionId: handle.harnessSessionId,
        cwd: process.cwd(),
        runtimeMode: "approval-required",
        interactionMode: "default",
        model: "gpt-5.3-codex",
        thinkingLevel: "low",
        contextWindow: "872000",
      });
      expect(resumed.model).toBe("gpt-5.3-codex");
      expect(adapter.needsWindowReload("sess-codex-model", "872000")).toBe(false);
      expect(adapter.needsWindowReload("sess-codex-model", "default")).toBe(true);
      const resumedChunks: string[] = [];
      await adapter.prompt(
        {
          sessionId: "sess-codex-model",
          harnessSessionId: resumed.harnessSessionId,
          prompt: "ECHO_MODEL_STATE",
          runtimeMode: "approval-required",
          interactionMode: "default",
        },
        createNoopCallbacks(resumedChunks),
      );
      expect(JSON.parse(resumedChunks.join("")).contextWindow).toBe(872000);
    });
  });

  describe("ClaudeHarnessAdapter (@anthropic-ai/claude-agent-sdk)", () => {
    it("probes supportedModels() including supportedEffortLevels and supportsAdaptiveThinking", async () => {
      const fake = createFakeClaudeSdk();
      const adapter = new ClaudeHarnessAdapter({
        harnessId: "claude",
        queryFn: fake.queryFn,
      });
      disposers.push(() => adapter.dispose());

      const probe = await adapter.probe();
      expect(probe.status).toBe("ready");
      expect(probe.models.length).toBeGreaterThanOrEqual(2);
      const opus = probe.models.find((m) => m.id === "claude-opus-4-6");
      expect(opus?.supportsFastMode).toBe(true);
      expect(opus?.supportsAdaptiveThinking).toBe(true);
      expect(opus?.supportedThinkingLevels.map((t) => t.value)).toEqual([
        "low",
        "medium",
        "high",
        "max",
      ]);
    });

    it("passes model + thinking/effort on create and switches live via setModel() and applyFlagSettings({ effortLevel })", async () => {
      const fake = createFakeClaudeSdk();
      const adapter = new ClaudeHarnessAdapter({
        harnessId: "claude",
        queryFn: fake.queryFn,
      });
      disposers.push(() => adapter.dispose());

      const handle = await adapter.createSession({
        sessionId: "sess-claude-model",
        cwd: process.cwd(),
        runtimeMode: "approval-required",
        interactionMode: "default",
        model: "claude-sonnet-4-5",
        thinkingLevel: "high",
      });
      expect(handle.model).toBe("claude-sonnet-4-5");
      expect(handle.thinkingLevel).toBe("high");
      expect(fake.capturedOptions[0]?.model).toBe("claude-sonnet-4-5");
      expect(fake.capturedOptions[0]?.effort).toBe("high");
      expect(fake.capturedOptions[0]?.thinking).toEqual({ type: "adaptive" });

      await adapter.updateSessionConfig({
        sessionId: "sess-claude-model",
        harnessSessionId: handle.harnessSessionId,
        model: "claude-opus-4-6",
        thinkingLevel: "max",
      });

      expect(fake.modelHistory).toEqual(["claude-sonnet-4-5", "claude-opus-4-6"]);
      expect(fake.appliedFlagSettingsHistory).toEqual([{ effortLevel: "max" }]);

      const chunks: string[] = [];
      await adapter.prompt(
        {
          sessionId: "sess-claude-model",
          harnessSessionId: handle.harnessSessionId,
          prompt: "ECHO_MODEL_STATE",
          runtimeMode: "approval-required",
          interactionMode: "default",
        },
        createNoopCallbacks(chunks),
      );
      expect(JSON.parse(chunks.join(""))).toEqual({
        model: "claude-opus-4-6",
        effortLevel: "max",
      });

      for (const fastMode of [true, false]) {
        await adapter.prompt(
          {
            sessionId: "sess-claude-model",
            harnessSessionId: handle.harnessSessionId,
            prompt: "ECHO_MODEL_STATE",
            runtimeMode: "approval-required",
            interactionMode: "default",
            fastMode,
          },
          createNoopCallbacks([]),
        );
        expect(fake.appliedFlagSettingsHistory.at(-1)).toEqual({ fastMode });
      }

      for (const contextWindow of ["1m", "default"]) {
        const output: string[] = [];
        await adapter.prompt(
          {
            sessionId: "sess-claude-model",
            harnessSessionId: handle.harnessSessionId,
            prompt: "ECHO_MODEL_STATE",
            runtimeMode: "approval-required",
            interactionMode: "default",
            model: "claude-opus-4-6",
            contextWindow,
          },
          createNoopCallbacks(output),
        );
        expect(JSON.parse(output.join("")).model).toBe(
          contextWindow === "1m" ? "claude-opus-4-6[1m]" : "claude-opus-4-6",
        );
      }

      // Switching to "adaptive" clears the previously pinned effortLevel via applyFlagSettings({ effortLevel: null })
      await adapter.updateSessionConfig({
        sessionId: "sess-claude-model",
        harnessSessionId: handle.harnessSessionId,
        thinkingLevel: "adaptive",
      });
      expect(fake.appliedFlagSettingsHistory).toEqual([
        { effortLevel: "max" },
        { fastMode: true },
        { fastMode: false },
        { effortLevel: null },
      ]);
    });
  });
});
