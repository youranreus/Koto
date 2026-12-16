import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type {
  HarnessAdapter,
  HarnessPermissionHandler,
  HarnessPromptCallbacks,
  HarnessPromptInput,
  HarnessSessionHandle,
} from "../../machine/src/harness/adapter.ts";
import { createDefaultCodexCapabilities } from "../../machine/src/harness/codex-adapter.ts";
import { buildStandardApprovalOptions } from "../../machine/src/harness/shared.ts";

interface DevTestSession {
  readonly sessionId: string;
  readonly harnessSessionId: string;
  readonly cwd: string;
  readonly onPermissionRequest?: HarnessPermissionHandler | undefined;
  activeAbort?: AbortController | undefined;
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

export function createDevTestHarnessAdapter(): HarnessAdapter {
  const sessions = new Map<string, DevTestSession>();

  return {
    harnessId: "codex",
    getDefaultCapabilities: createDefaultCodexCapabilities,
    async probe() {
      return {
        status: "ready",
        version: "dev-test-1",
        models: [
          {
            id: "dev-test-model",
            name: "开发测试模型",
            supportedThinkingLevels: [
              { value: "medium", label: "中" },
              { value: "high", label: "高" },
            ],
          },
        ],
        detectedDefaultModel: "dev-test-model",
        capabilities: createDefaultCodexCapabilities(),
      };
    },
    async createSession(input): Promise<HarnessSessionHandle> {
      const harnessSessionId = `dev-test-${randomUUID().slice(0, 8)}`;
      sessions.set(input.sessionId, {
        sessionId: input.sessionId,
        harnessSessionId,
        cwd: input.cwd,
        onPermissionRequest: input.onPermissionRequest,
      });
      return {
        harnessId: "codex",
        harnessSessionId,
        capabilities: createDefaultCodexCapabilities(),
        model: input.model ?? "dev-test-model",
        ...(input.thinkingLevel !== undefined ? { thinkingLevel: input.thinkingLevel } : {}),
      };
    },
    async resumeSession(input): Promise<HarnessSessionHandle> {
      sessions.set(input.sessionId, {
        sessionId: input.sessionId,
        harnessSessionId: input.harnessSessionId,
        cwd: input.cwd,
        onPermissionRequest: input.onPermissionRequest,
      });
      return {
        harnessId: "codex",
        harnessSessionId: input.harnessSessionId,
        capabilities: createDefaultCodexCapabilities(),
        model: input.model ?? "dev-test-model",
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

        const edited = appendDemoNote(session.cwd, input.prompt);
        callbacks.onToolCallUpdate({
          toolCallId,
          title: `更新隔离项目文件 ${edited}`,
          kind: "edit",
          status: "completed",
          rawOutput: { path: edited, cwd: session.cwd },
        });

        await delay(20, undefined, { signal: abort.signal });
        if (needsApproval) {
          callbacks.onTextDelta(
            `已按审批完成写入：${edited}（工作目录：${session.cwd}）。\n指令：${input.prompt}`,
          );
        } else {
          callbacks.onTextDelta(
            `已完成测试智能体响应（工作目录：${session.cwd}）。\n已更新 ${edited}，记录指令：${input.prompt}`,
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
        }
      }
    },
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
