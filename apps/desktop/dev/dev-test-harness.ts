import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { HarnessCapabilities, HarnessId } from "@koto/protocol";
import { createDefaultAcpCapabilities } from "../../machine/src/harness/acp-adapter.ts";
import {
  type HarnessAdapter,
  type HarnessPermissionHandler,
  type HarnessPromptCallbacks,
  type HarnessPromptInput,
  type HarnessSessionHandle,
  HarnessUnresumableContextError,
} from "../../machine/src/harness/adapter.ts";
import { createDefaultClaudeCapabilities } from "../../machine/src/harness/claude-adapter.ts";
import { createDefaultCodexCapabilities } from "../../machine/src/harness/codex-adapter.ts";
import { buildStandardApprovalOptions } from "../../machine/src/harness/shared.ts";

export interface DevTestHarnessOptions {
  readonly harnessId?: HarnessId;
  readonly modelId?: string;
  readonly modelName?: string;
  readonly capabilities?: HarnessCapabilities;
  readonly rejectResumeIds?: ReadonlySet<string>;
}

interface DevTestSession {
  readonly sessionId: string;
  readonly harnessSessionId: string;
  readonly cwd: string;
  readonly history: string[];
  readonly onPermissionRequest?: HarnessPermissionHandler | undefined;
  activeAbort?: AbortController | undefined;
  activeSteer?: ((prompt: string) => void) | undefined;
}

function defaultCapabilitiesFor(harnessId: HarnessId): HarnessCapabilities {
  switch (harnessId) {
    case "claude":
      return createDefaultClaudeCapabilities();
    case "antigravity":
    case "acp":
      return createDefaultAcpCapabilities();
    default:
      return createDefaultCodexCapabilities();
  }
}

function defaultModelFor(harnessId: HarnessId): { id: string; name: string } {
  switch (harnessId) {
    case "claude":
      return { id: "dev-claude-model", name: "Claude 测试模型" };
    case "antigravity":
      return { id: "dev-antigravity-model", name: "Antigravity 测试模型" };
    case "acp":
      return { id: "dev-acp-model", name: "ACP 测试模型" };
    default:
      return { id: "dev-test-model", name: "开发测试模型" };
  }
}

function appendDemoNote(cwd: string, prompt: string): string {
  const relPath = "src/demo.ts";
  const absPath = join(cwd, relPath);
  mkdirSync(dirname(absPath), { recursive: true });
  const existing = existsSync(absPath)
    ? readFileSync(absPath, "utf8")
    : 'export function greet(name: string): string {\n  return "Hello, " + name + "!";\n}\n';
  const sanitized = prompt.replaceAll("\r", " ").replaceAll("\n", " ").trim().slice(0, 120);
  const next = `${existing.trimEnd()}\n// dev-test-harness: ${sanitized}\n`;
  writeFileSync(absPath, next, "utf8");
  return relPath;
}

export function createDevTestHarnessAdapter(options: DevTestHarnessOptions = {}): HarnessAdapter {
  const harnessId: HarnessId = options.harnessId ?? "codex";
  const defaults = defaultModelFor(harnessId);
  const modelId = options.modelId ?? defaults.id;
  const modelName = options.modelName ?? defaults.name;
  const getCapabilities = () => options.capabilities ?? defaultCapabilitiesFor(harnessId);
  const sessions = new Map<string, DevTestSession>();
  const supportsSteer = getCapabilities().steerTurn;

  return {
    harnessId,
    getDefaultCapabilities: getCapabilities,
    async probe() {
      return {
        status: "ready",
        version: "dev-test-1",
        models: [
          {
            id: modelId,
            name: modelName,
            supportedThinkingLevels: [
              { value: "low", label: "低" },
              { value: "medium", label: "中" },
              { value: "high", label: "高" },
            ],
          },
          {
            id: `${modelId}-pro`,
            name: `${modelName} Pro`,
            supportedThinkingLevels: [
              { value: "medium", label: "中" },
              { value: "high", label: "高" },
            ],
          },
        ],
        detectedDefaultModel: modelId,
        capabilities: getCapabilities(),
      };
    },
    async createSession(input): Promise<HarnessSessionHandle> {
      const harnessSessionId = `dev-${harnessId}-${randomUUID().slice(0, 8)}`;
      sessions.set(input.sessionId, {
        sessionId: input.sessionId,
        harnessSessionId,
        cwd: input.cwd,
        history: [],
        onPermissionRequest: input.onPermissionRequest,
      });
      return {
        harnessId,
        harnessSessionId,
        capabilities: getCapabilities(),
        model: input.model ?? modelId,
        ...(input.thinkingLevel !== undefined ? { thinkingLevel: input.thinkingLevel } : {}),
      };
    },
    async resumeSession(input): Promise<HarnessSessionHandle> {
      if (options.rejectResumeIds?.has(input.harnessSessionId)) {
        throw new HarnessUnresumableContextError(
          harnessId,
          input.harnessSessionId,
          `Test harness "${harnessId}" cannot resume "${input.harnessSessionId}"`,
        );
      }
      const existing = sessions.get(input.sessionId);
      sessions.set(input.sessionId, {
        sessionId: input.sessionId,
        harnessSessionId: input.harnessSessionId,
        cwd: input.cwd,
        history: existing?.history ?? [],
        onPermissionRequest: input.onPermissionRequest,
      });
      return {
        harnessId,
        harnessSessionId: input.harnessSessionId,
        capabilities: getCapabilities(),
        model: input.model ?? modelId,
        ...(input.thinkingLevel !== undefined ? { thinkingLevel: input.thinkingLevel } : {}),
      };
    },
    async prompt(input: HarnessPromptInput, callbacks: HarnessPromptCallbacks) {
      const session = sessions.get(input.sessionId);
      if (!session) {
        throw Error(`测试智能体会话未加载：${input.sessionId}`);
      }
      const abort = new AbortController();
      session.activeAbort = abort;
      const steeredPrompts: string[] = [];
      session.activeSteer = (steerPrompt: string) => {
        steeredPrompts.push(steerPrompt);
        session.history.push(steerPrompt);
        callbacks.onTextDelta(`\n[实时追加] ${steerPrompt}\n`);
      };

      try {
        const toolCallId = `tool-${randomUUID().slice(0, 8)}`;
        const needsApproval =
          input.runtimeMode === "approval-required" || /审批|approve/i.test(input.prompt);

        callbacks.onTextDelta("正在检查隔离项目工作目录…\n");
        await delay(20, undefined, { signal: abort.signal });

        callbacks.onToolCall({
          toolCallId,
          title: "更新隔离项目文件 src/demo.ts",
          kind: "edit",
          status: "in_progress",
          rawInput: { path: "src/demo.ts", cwd: session.cwd },
        });

        if (needsApproval) {
          const handler = callbacks.onPermissionRequest ?? session.onPermissionRequest;
          if (handler) {
            const decision = await handler({
              harnessSessionId: session.harnessSessionId,
              kind: "permission",
              title: "允许写入 src/demo.ts？",
              message: `测试智能体将在隔离目录 ${session.cwd} 中追加记录到 src/demo.ts。`,
              toolCall: {
                toolCallId,
                title: "更新隔离项目文件 src/demo.ts",
                kind: "edit",
                status: "pending",
              },
              options: buildStandardApprovalOptions(),
            });

            const declined =
              decision.outcome === "cancelled" ||
              (decision.outcome === "selected" &&
                (decision.decision === "decline" || decision.optionId === "decline"));

            if (declined) {
              callbacks.onToolCallUpdate({
                toolCallId,
                title: "更新隔离项目文件 src/demo.ts",
                kind: "edit",
                status: "failed",
                rawOutput: { declined: true },
              });
              callbacks.onTextDelta("已收到拒绝决定，未修改隔离项目中的任何文件。");
              return { stopReason: "end_turn" };
            }
          }
        }

        session.history.push(input.prompt);
        const edited = appendDemoNote(session.cwd, input.prompt);
        callbacks.onToolCallUpdate({
          toolCallId,
          title: `更新隔离项目文件 ${edited}`,
          kind: "edit",
          status: "completed",
          rawOutput: { path: edited, cwd: session.cwd },
        });
        callbacks.onTelemetryUpdate?.({
          tokenUsage: {
            totalTokens: session.history.length * 120,
            contextTokens: session.history.length * 90,
            inputTokens: session.history.length * 70,
            outputTokens: session.history.length * 50,
            modelContextWindow: 200_000,
          },
        });

        await delay(20, undefined, { signal: abort.signal });
        const metaLine = `模型：${input.model ?? modelId}，思考深度：${input.thinkingLevel ?? "默认"}，权限：${input.runtimeMode}`;
        const steerLine =
          steeredPrompts.length > 0 ? `\n已融合实时追加：${steeredPrompts.join(" / ")}` : "";
        if (needsApproval) {
          callbacks.onTextDelta(
            `已按审批完成写入：${edited}（工作目录：${session.cwd}，${metaLine}）。\n指令：${input.prompt}${steerLine}`,
          );
        } else {
          callbacks.onTextDelta(
            `已完成测试智能体响应（工作目录：${session.cwd}，${metaLine}）。\n已更新 ${edited}，记录指令：${input.prompt}${steerLine}`,
          );
        }
        return { stopReason: "end_turn" };
      } catch (error) {
        if (abort.signal.aborted) {
          return { stopReason: "cancelled" };
        }
        throw error;
      } finally {
        if (session.activeAbort === abort) {
          session.activeAbort = undefined;
          session.activeSteer = undefined;
        }
      }
    },
    ...(supportsSteer
      ? {
          async steerTurn(sessionId: string, _harnessSessionId: string, prompt: string) {
            const session = sessions.get(sessionId);
            if (!session?.activeSteer) {
              throw Error(`测试智能体当前无进行中的回复：${sessionId}`);
            }
            session.activeSteer(prompt);
          },
        }
      : {}),
    async cancel(sessionId) {
      sessions.get(sessionId)?.activeAbort?.abort();
    },
    async unloadSession(sessionId) {
      sessions.get(sessionId)?.activeAbort?.abort();
      sessions.delete(sessionId);
    },
    isSessionLoaded(sessionId) {
      return sessions.has(sessionId);
    },
    async dispose() {
      for (const session of sessions.values()) {
        session.activeAbort?.abort();
      }
      sessions.clear();
    },
  };
}
