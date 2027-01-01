import type { TerminalLayout } from "@koto/client-core";
import type { CompletionQuery, DesktopBridge, Intent, Snapshot, View } from "../src/access.ts";
import type { WorkspaceLayout } from "../src/layout.ts";
import { decisionLabels, type LocalView } from "../src/onboarding-types.ts";
import type { Script, TerminalFrame } from "../src/terminal-access.ts";
import {
  buildDiffSummary,
  buildScenarioUrl,
  createInitialMockDiffs,
  createInitialMockScripts,
  createInitialTerminalBanner,
  createMockWorkspaceOptions,
  createScenarioSeed,
  isScenarioId,
  MOCK_COMPLETION_SKILLS,
  MOCK_HARNESSES,
  MOCK_MACHINE_ID,
  MOCK_PROJECTS,
  MOCK_SCENARIOS,
  MOCK_THINKING_LEVELS,
  MOCK_WORKBENCH_SCOPE,
  MOCK_WORKSPACE_FILES,
  type MockDiffRecord,
  type MockScenarioId,
  type MockScenarioMeta,
  type MockScenarioState,
  type MockSessionRecord,
  parseScenarioId,
  readScenarioParam,
  simulateTerminalCommand,
} from "./mock-scenarios.ts";

export {
  buildScenarioUrl,
  createMockWorkspaceOptions,
  isScenarioId,
  MOCK_HARNESSES,
  MOCK_PROJECTS,
  MOCK_SCENARIOS,
  MOCK_THINKING_LEVELS,
  type MockScenarioId,
  type MockScenarioMeta,
  type MockScenarioState,
  type MockSessionRecord,
  parseScenarioId,
  readScenarioParam,
};

export interface MockScenarioControllerOptions {
  initialScenario?: MockScenarioId;
  stepDelayMs?: number;
  /** When false, initial scenario loads without starting auto-stream timers until selectScenario/reset/replay. */
  autoStart?: boolean;
  /** When false, onTerminal subscribers do not auto-replay history (caller invokes replayTerminalOutputs explicitly). */
  autoReplayTerminal?: boolean;
}

export interface MockScenarioController {
  readonly bridge: DesktopBridge;
  getState(): MockScenarioState;
  listScenarios(): readonly MockScenarioMeta[];
  selectScenario(id: MockScenarioId): View;
  reset(): View;
  replay(): View;
  pause(): void;
  replayTerminalOutputs(): void;
  subscribeState(listener: (state: MockScenarioState) => void): () => void;
  dispose(): void;
}

const encoder = new TextEncoder();

function listMockDirectory(path: string): { name: string; directory: boolean }[] {
  const normalized = path === "." ? "" : path.replace(/^\/+|\/+$/g, "");
  const prefix = normalized ? `${normalized}/` : "";
  const seen = new Map<string, boolean>();
  for (const file of MOCK_WORKSPACE_FILES) {
    if (prefix && !file.path.startsWith(prefix)) continue;
    const rest = prefix ? file.path.slice(prefix.length) : file.path;
    const slash = rest.indexOf("/");
    if (slash >= 0) {
      seen.set(rest.slice(0, slash), true);
    } else if (rest) {
      seen.set(rest, false);
    }
  }
  return [...seen.entries()]
    .map(([name, directory]) => ({ name, directory }))
    .sort((a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name));
}

function defaultNewSessionDraft(projectId: string): NonNullable<LocalView["composer"]> {
  return {
    projectId,
    prompt: "",
    harnessId: "claude",
    model: "claude-sonnet-4-6",
    runtimeMode: "approval-required",
    thinkingLevel: "medium",
  };
}

export function createMockScenarioController(
  options: MockScenarioControllerOptions = {},
): MockScenarioController {
  const stepDelayMs = Math.max(10, options.stepDelayMs ?? 180);
  const autoStart = options.autoStart ?? true;
  const autoReplayTerminal = options.autoReplayTerminal ?? true;
  const viewListeners = new Set<(view: View) => void>();
  const stateListeners = new Set<(state: MockScenarioState) => void>();
  const terminalListeners = new Set<(frame: TerminalFrame) => void | Promise<void>>();
  const activeTimers = new Set<ReturnType<typeof setTimeout>>();
  const turnTimers = new Map<string, Set<ReturnType<typeof setTimeout>>>();

  let disposed = false;
  let revision = 0;
  let generation = 0;
  let scenarioId: MockScenarioId = options.initialScenario ?? "default";
  let replaying = false;

  // Mutable per-generation scenario state
  let targetKey = "";
  let connected = true;
  let activeProjectId = "koto";
  let activeSessionId: string | undefined;
  let layout: WorkspaceLayout;
  let sessions: MockSessionRecord[] = [];
  let drafts = new Map<string, NonNullable<LocalView["composer"]>>();
  let diffs: MockDiffRecord[] = [];
  let diffVersion = 1;
  let reviewCounter = 1;
  let notice: string | undefined;
  let terminalLayout: TerminalLayout = {
    dock: "bottom",
    collapsed: true,
    activeId: "term-1",
    items: [{ id: "term-1", status: "live", cols: 80, rows: 24 }],
  };
  let terminalCounter = 1;
  let terminalScripts: Script[] = createInitialMockScripts();
  let terminalBuffers = new Map<string, string>();
  let terminalInputLines = new Map<string, string>();

  function draftKey(projectId: string, sessionId?: string): string {
    return `${projectId}::${sessionId ?? ""}`;
  }

  function isStaleTarget(candidate: string | undefined): boolean {
    return candidate !== undefined && candidate !== targetKey;
  }

  function cancelAllTimers() {
    for (const timer of activeTimers) {
      clearTimeout(timer);
    }
    activeTimers.clear();
    turnTimers.clear();
  }

  function cancelTurnTimers(turnId: string) {
    const handles = turnTimers.get(turnId);
    if (!handles) return;
    for (const handle of handles) {
      clearTimeout(handle);
      activeTimers.delete(handle);
    }
    turnTimers.delete(turnId);
  }

  function schedule(delayMs: number, expectedGeneration: number, fn: () => void, turnId?: string) {
    if (disposed || expectedGeneration !== generation) return;
    const handle = setTimeout(() => {
      activeTimers.delete(handle);
      if (turnId) {
        const set = turnTimers.get(turnId);
        set?.delete(handle);
        if (set?.size === 0) turnTimers.delete(turnId);
      }
      if (disposed || expectedGeneration !== generation) return;
      fn();
    }, delayMs);
    activeTimers.add(handle);
    if (turnId) {
      let set = turnTimers.get(turnId);
      if (!set) {
        set = new Set();
        turnTimers.set(turnId, set);
      }
      set.add(handle);
    }
  }

  function currentSession(): MockSessionRecord | undefined {
    return activeSessionId
      ? sessions.find((record) => record.item.sessionId === activeSessionId)
      : undefined;
  }

  function isStreamingActive(): boolean {
    return sessions.some((record) => Boolean(record.turnActive));
  }

  function getState(): MockScenarioState {
    return {
      scenarioId,
      generation,
      streaming: isStreamingActive(),
      replaying,
    };
  }

  function emitState() {
    const next = getState();
    for (const listener of [...stateListeners]) {
      listener(next);
    }
  }

  function snapshot(): View {
    const activeProject = MOCK_PROJECTS.find((p) => p.id === activeProjectId) ?? MOCK_PROJECTS[0];
    const current = currentSession();
    const projectId = activeProject?.id ?? activeProjectId;
    const composer = current
      ? drafts.get(draftKey(projectId, current.item.sessionId))
      : (drafts.get(draftKey(projectId)) ?? defaultNewSessionDraft(projectId));
    return {
      mode: "cli",
      remote: false,
      needsSetup: false,
      targetKey,
      revision,
      machineId: MOCK_MACHINE_ID,
      machines: [{ machineId: MOCK_MACHINE_ID, local: true, connected, name: "本机" }],
      projects: MOCK_PROJECTS,
      projectId,
      harnesses: MOCK_HARNESSES,
      workspaceOptions: createMockWorkspaceOptions(activeProject),
      directory: {
        locations: [
          {
            machineId: MOCK_MACHINE_ID,
            machine: "本机",
            online: connected,
            projects: [...MOCK_PROJECTS],
          },
        ],
        items: sessions.map((record) => record.item),
      },
      ...(current
        ? {
            sessionId: current.item.sessionId,
            session: {
              title: current.title,
              cwd: current.cwd,
              ...(current.branch ? { branch: current.branch } : {}),
            },
            strategy: current.strategy,
            rows: current.rows,
            turnActive: Boolean(current.turnActive),
            ...(current.stopTarget ? { stopTarget: current.stopTarget } : {}),
            ...(current.requests?.length ? { requests: current.requests } : {}),
            ...(current.failed ? { failed: current.failed } : {}),
            detail: current.detail,
            terminals: terminalLayout,
          }
        : {
            composerTarget: { projectId },
            rows: [],
            detail: "idle" as const,
          }),
      ...(composer ? { composer } : {}),
      connected,
      pending: false,
      changedFilesCount: diffs.length,
      workbench: { scope: MOCK_WORKBENCH_SCOPE, layout },
      ...(notice ? { notice } : {}),
    };
  }

  function emitView(): View {
    revision += 1;
    const next = snapshot();
    for (const listener of [...viewListeners]) {
      listener(next);
    }
    emitState();
    return next;
  }

  function emitTerminalText(
    termId: string,
    text: string,
    expectedGeneration: number,
    recordHistory = true,
  ) {
    if (disposed || expectedGeneration !== generation) return;
    if (recordHistory) {
      terminalBuffers.set(termId, `${terminalBuffers.get(termId) ?? ""}${text}`);
    }
    const current = currentSession();
    if (!current) return;
    const frame: TerminalFrame = {
      targetKey,
      sessionId: current.item.sessionId,
      scope: MOCK_WORKBENCH_SCOPE,
      id: termId,
      data: encoder.encode(text),
    };
    for (const listener of [...terminalListeners]) {
      void listener(frame);
    }
  }

  function flushTerminalHistoryTo(
    listener: (frame: TerminalFrame) => void | Promise<void>,
    expectedGeneration: number,
  ) {
    schedule(0, expectedGeneration, () => {
      if (!terminalListeners.has(listener)) return;
      const current = currentSession();
      if (!current) return;
      for (const item of terminalLayout.items) {
        const text = terminalBuffers.get(item.id);
        if (!text) continue;
        void listener({
          targetKey,
          sessionId: current.item.sessionId,
          scope: MOCK_WORKBENCH_SCOPE,
          id: item.id,
          data: encoder.encode(text),
        });
      }
    });
  }

  function runSimulatedCommand(
    termId: string,
    command: string,
    cwd: string,
    branch: string,
    expectedGeneration: number,
    lineIntervalMs: number,
  ) {
    const lines = simulateTerminalCommand(command, cwd, branch);
    lines.forEach((line, index) => {
      schedule(lineIntervalMs * (index + 1), expectedGeneration, () => {
        const suffix = index === lines.length - 1 ? "" : "\r\n";
        emitTerminalText(termId, `${line}${suffix}`, expectedGeneration);
      });
    });
  }

  function updateSession(sessionId: string, updater: (record: MockSessionRecord) => void) {
    const found = sessions.find((entry) => entry.item.sessionId === sessionId);
    if (found) updater(found);
  }

  function startStreamedTurn(params: {
    sessionId: string;
    turnId: string;
    stepTitle: string;
    stepText: string;
    chunks: readonly string[];
    changes?: string[];
    diffHash?: string;
    expectedGeneration: number;
  }) {
    const {
      sessionId,
      turnId,
      stepTitle,
      stepText,
      chunks,
      changes,
      diffHash,
      expectedGeneration,
    } = params;
    const stepRowId = `${turnId}-step`;
    const assistantRowId = `${turnId}-assistant`;
    const startedAt = Date.now();

    function applyAssistantChunk(text: string, isLast: boolean): boolean {
      let updated = false;
      updateSession(sessionId, (record) => {
        if (!record.turnActive || record.stopTarget?.turnId !== turnId) return;
        updated = true;
        record.rows = record.rows.map((row) =>
          row.id === assistantRowId
            ? {
                ...row,
                text,
                ...(isLast
                  ? {
                      status: "success" as const,
                      durationMs: Math.max(800, Date.now() - startedAt),
                      ...(changes ? { changes } : {}),
                      ...(diffHash ? { diffHash } : {}),
                    }
                  : {}),
              }
            : row,
        );
        if (isLast) {
          record.turnActive = false;
          record.stopTarget = undefined;
          record.item = {
            ...record.item,
            running: false,
            attention: false,
            updatedAt: new Date().toISOString(),
          };
        }
      });
      if (!updated) return false;
      if (isLast) replaying = false;
      emitView();
      return true;
    }

    updateSession(sessionId, (record) => {
      record.turnActive = true;
      record.stopTarget = { sessionId, turnId };
      record.item = { ...record.item, running: true, updatedAt: new Date().toISOString() };
      const nextSeq = record.rows.length + 1;
      record.rows = [
        ...record.rows,
        {
          id: stepRowId,
          seq: nextSeq,
          kind: "step",
          status: "running",
          title: stepTitle,
          text: stepText,
          timestamp: startedAt,
        },
      ];
    });

    schedule(
      stepDelayMs,
      expectedGeneration,
      () => {
        let progressed = false;
        const firstChunk = chunks[0] ?? "";
        updateSession(sessionId, (record) => {
          if (!record.turnActive || record.stopTarget?.turnId !== turnId) return;
          progressed = true;
          record.rows = record.rows.map((row) =>
            row.id === stepRowId ? { ...row, status: "success" as const } : row,
          );
          const nextSeq = record.rows.length + 1;
          record.rows = [
            ...record.rows,
            {
              id: assistantRowId,
              seq: nextSeq,
              kind: "assistant",
              status: "running",
              text: firstChunk,
              timestamp: Date.now(),
            },
          ];
        });
        if (!progressed) return;
        emitView();

        if (chunks.length <= 1) {
          schedule(
            stepDelayMs,
            expectedGeneration,
            () => {
              applyAssistantChunk(firstChunk, true);
            },
            turnId,
          );
          return;
        }

        let accumulated = firstChunk;
        for (let i = 1; i < chunks.length; i += 1) {
          const piece = chunks[i] ?? "";
          const isLast = i === chunks.length - 1;
          schedule(
            stepDelayMs * i,
            expectedGeneration,
            () => {
              accumulated += piece;
              applyAssistantChunk(accumulated, isLast);
            },
            turnId,
          );
        }
      },
      turnId,
    );
  }

  function loadScenario(
    nextScenarioId: MockScenarioId,
    mode: "init" | "switch" | "reset" | "replay",
  ): View {
    cancelAllTimers();
    generation += 1;
    const currentGen = generation;
    scenarioId = nextScenarioId;
    replaying = mode === "replay";
    targetKey = `mock:${scenarioId}:g${currentGen}`;
    notice = undefined;

    const seed = createScenarioSeed(scenarioId);
    connected = seed.connected;
    activeProjectId = seed.activeProjectId;
    activeSessionId = seed.activeSessionId;
    layout = structuredClone(seed.layout);
    sessions = structuredClone(seed.sessions);
    drafts = new Map(seed.drafts.map((entry) => [entry.key, structuredClone(entry.value)]));
    diffs = createInitialMockDiffs();
    diffVersion = 1;
    terminalCounter = 1;
    terminalScripts = createInitialMockScripts();
    terminalLayout = {
      dock: seed.terminalDock,
      collapsed: seed.terminalCollapsed,
      activeId: "term-1",
      items: [{ id: "term-1", status: "live", cols: 80, rows: 24 }],
    };
    const active = currentSession();
    const banner = createInitialTerminalBanner(
      active?.cwd ?? "/mock/workspace/koto",
      active?.branch ?? "feat/electron-dev-environment",
    );
    terminalBuffers = new Map([["term-1", banner]]);
    terminalInputLines = new Map([["term-1", ""]]);

    const shouldStartScheduled = mode !== "init" || autoStart;
    if (shouldStartScheduled && seed.autoStream) {
      startStreamedTurn({
        ...seed.autoStream,
        expectedGeneration: currentGen,
      });
    } else if (mode === "replay" && seed.replayStream) {
      const replaySpec = seed.replayStream;
      if (replaySpec.userPrompt) {
        updateSession(replaySpec.sessionId, (record) => {
          const nextSeq = record.rows.length + 1;
          record.rows = [
            ...record.rows,
            {
              id: `${replaySpec.turnId}-${currentGen}-u`,
              seq: nextSeq,
              kind: "user",
              text: replaySpec.userPrompt ?? "",
              timestamp: Date.now(),
            },
          ];
        });
      }
      startStreamedTurn({
        ...replaySpec,
        turnId: `${replaySpec.turnId}-${currentGen}`,
        expectedGeneration: currentGen,
      });
    } else if (mode === "replay" && seed.replayTerminalText) {
      const replayOutput = seed.replayTerminalText;
      schedule(stepDelayMs, currentGen, () => {
        emitTerminalText("term-1", replayOutput, currentGen);
        replaying = false;
        emitState();
      });
    } else {
      replaying = false;
    }

    return emitView();
  }

  // Initialize first scenario synchronously so revision starts at 1.
  loadScenario(scenarioId, "init");

  const bridge: DesktopBridge = {
    async local(intent: Intent): Promise<View> {
      if (intent.kind === "read") {
        return snapshot();
      }
      if (isStaleTarget(intent.targetKey)) {
        return snapshot();
      }
      const currentGen = generation;
      notice = undefined;
      switch (intent.kind) {
        case "select":
        case "newSession":
        case "startSession":
          activeProjectId = intent.projectId;
          activeSessionId = undefined;
          return emitView();

        case "openProject":
          activeProjectId = intent.projectId;
          activeSessionId = intent.sessionId;
          return emitView();

        case "connect":
        case "enable":
          connected = true;
          for (const record of sessions) {
            record.item = { ...record.item, online: true };
          }
          notice = "已恢复模拟连接，原有草稿已保留。";
          return emitView();

        case "draft": {
          const key = draftKey(intent.projectId, intent.sessionId);
          drafts.set(key, {
            projectId: intent.projectId,
            ...(intent.sessionId ? { sessionId: intent.sessionId } : {}),
            prompt: intent.prompt,
            ...(intent.harnessId ? { harnessId: intent.harnessId } : {}),
            ...(intent.model ? { model: intent.model } : {}),
            ...(intent.runtimeMode ? { runtimeMode: intent.runtimeMode } : {}),
            ...(intent.thinkingLevel ? { thinkingLevel: intent.thinkingLevel } : {}),
            ...(intent.worktreeId ? { worktreeId: intent.worktreeId } : {}),
            ...(intent.createWorktree ? { createWorktree: intent.createWorktree } : {}),
            ...(intent.pastedTexts ? { pastedTexts: intent.pastedTexts } : {}),
          });
          return emitView();
        }

        case "send": {
          const project = MOCK_PROJECTS.find((p) => p.id === intent.projectId) ?? MOCK_PROJECTS[0];
          const newId = `mock-session-${currentGen}-${sessions.length + 1}`;
          const savedDraft = drafts.get(draftKey(intent.projectId));
          const title = intent.prompt.trim().slice(0, 24) || "新建模拟会话";
          const toolName = MOCK_HARNESSES.find((h) => h.id === intent.harnessId)?.name ?? "Claude";
          const nowIso = new Date().toISOString();
          const turnId = `turn-${newId}-1`;
          sessions.unshift({
            item: {
              machineId: MOCK_MACHINE_ID,
              machine: "本机",
              online: connected,
              projectId: project?.id ?? intent.projectId,
              project: project?.name ?? "Koto",
              projectPath: project?.path ?? "/mock/workspace/koto",
              path: project?.path ?? "/mock/workspace/koto",
              sessionId: newId,
              title,
              branch: "feat/electron-dev-environment",
              tool: toolName,
              running: true,
              settled: false,
              attention: false,
              updatedAt: nowIso,
            },
            title,
            cwd: project?.path ?? "/mock/workspace/koto",
            branch: "feat/electron-dev-environment",
            strategy: {
              harnessId: intent.harnessId,
              model: intent.model ?? "claude-sonnet-4-6",
              thinkingLevel: savedDraft?.thinkingLevel ?? "medium",
              runtimeMode: savedDraft?.runtimeMode ?? "approval-required",
              levels: MOCK_THINKING_LEVELS,
              settled: false,
            },
            detail: "ready",
            rows: [
              {
                id: `${newId}-u1`,
                seq: 1,
                kind: "user",
                text: intent.prompt,
                timestamp: Date.now(),
              },
            ],
          });
          drafts.delete(draftKey(intent.projectId));
          activeProjectId = intent.projectId;
          activeSessionId = newId;
          startStreamedTurn({
            sessionId: newId,
            turnId,
            stepTitle: `分析 ${project?.name ?? "Koto"} 模拟工作区`,
            stepText: `检查项目目录 ${project?.path ?? "/mock/workspace/koto"}`,
            chunks: [
              `已收到模拟消息：「${intent.prompt}」。`,
              "\n\n正在基于本地模拟工作区整理结论（未调用真实模型或执行系统命令）。",
              "\n\n你可以继续追问、打开右侧文件与 Diff，或在底部体验模拟终端。",
            ],
            expectedGeneration: currentGen,
          });
          return emitView();
        }

        case "prompt": {
          const target = sessions.find((entry) => entry.item.sessionId === intent.sessionId);
          if (!target) return emitView();
          const turnId = `turn-${intent.sessionId}-${target.rows.length + 1}`;
          const nextSeq = target.rows.length + 1;
          target.rows = [
            ...target.rows,
            {
              id: `${turnId}-u`,
              seq: nextSeq,
              kind: "user",
              text: intent.prompt,
              timestamp: Date.now(),
            },
          ];
          target.item = { ...target.item, updatedAt: new Date().toISOString() };
          drafts.delete(draftKey(activeProjectId, intent.sessionId));
          startStreamedTurn({
            sessionId: intent.sessionId,
            turnId,
            stepTitle: "生成模拟流式回复",
            stepText: `处理追问：${intent.prompt.slice(0, 32)}`,
            chunks: [
              `模拟回复：已收到「${intent.prompt}」。`,
              "\n\n当前流式输出由共享的模拟场景引擎逐段推送，浏览器与 Electron 表现完全一致。",
            ],
            expectedGeneration: currentGen,
          });
          return emitView();
        }

        case "stop": {
          cancelTurnTimers(intent.turnId);
          updateSession(intent.sessionId, (record) => {
            if (!record.turnActive) return;
            record.turnActive = false;
            record.stopTarget = undefined;
            record.item = { ...record.item, running: false };
            record.rows = record.rows.map((row) =>
              row.status === "running"
                ? {
                    ...row,
                    status: "failed" as const,
                    text:
                      row.kind === "assistant" ? `${row.text}\n\n（已中断当前模拟回复）` : row.text,
                  }
                : row,
            );
          });
          replaying = false;
          notice = "已停止当前模拟回复。";
          return emitView();
        }

        case "answer": {
          const target = sessions.find((entry) => entry.item.sessionId === intent.sessionId);
          if (!target) return emitView();
          target.requests = (target.requests ?? []).filter(
            (req) => req.requestId !== intent.requestId,
          );
          if (intent.decision === "decline") {
            const nextSeq = target.rows.length + 1;
            target.turnActive = false;
            target.stopTarget = undefined;
            target.item = { ...target.item, running: false, attention: false };
            target.rows = [
              ...target.rows.map((row) =>
                row.status === "pending"
                  ? { ...row, status: "failed" as const, title: "权限请求已拒绝" }
                  : row,
              ),
              {
                id: `${intent.requestId}-declined`,
                seq: nextSeq,
                kind: "assistant",
                text: "已按你的选择拒绝本次权限请求，未执行模拟命令，也未修改任何文件。你可以继续补充指令或点击「重放」再次体验。",
                timestamp: Date.now(),
                durationMs: 400,
              },
            ];
            return emitView();
          }

          const decisionText = decisionLabels[intent.decision];
          target.rows = target.rows.map((row) =>
            row.status === "pending"
              ? { ...row, status: "success" as const, title: `已选择「${decisionText}」` }
              : row,
          );
          startStreamedTurn({
            sessionId: intent.sessionId,
            turnId: `approved-${intent.requestId}`,
            stepTitle: "执行模拟验证命令",
            stepText: "pnpm test:desktop（本地模拟输出，未启动真实进程）",
            chunks: [
              `已按「${decisionText}」继续执行模拟验证。`,
              "\n\n全部模拟用例已通过，工作区状态正常。你可以随时点击「重置」或「重放」再次体验拒绝路径。",
            ],
            expectedGeneration: currentGen,
          });
          return emitView();
        }

        case "retryFailed": {
          const target = currentSession();
          if (!target?.failed || target.failed.id !== intent.failedId) return emitView();
          const promptText = target.failed.prompt;
          target.failed = undefined;
          target.item = { ...target.item, attention: false };
          const turnId = `retry-${intent.failedId}-${currentGen}`;
          const nextSeq = target.rows.length + 1;
          target.rows = [
            ...target.rows,
            {
              id: `${turnId}-u`,
              seq: nextSeq,
              kind: "user",
              text: promptText,
              timestamp: Date.now(),
            },
          ];
          startStreamedTurn({
            sessionId: target.item.sessionId,
            turnId,
            stepTitle: "重试发送模拟消息",
            stepText: `重新提交：${promptText}`,
            chunks: [
              `已完成重试并收到消息：「${promptText}」。`,
              "\n\n当前分支包含 2 个模拟变更文件（packages/design/src/index.tsx 与 apps/desktop/src/workspace-ui.tsx），可在右侧变更审阅中查看详情。",
            ],
            changes: ["packages/design/src/index.tsx", "apps/desktop/src/workspace-ui.tsx"],
            diffHash: `mock-diff-design-index-v1-${diffVersion}`,
            expectedGeneration: currentGen,
          });
          return emitView();
        }

        case "discardFailed": {
          const target = currentSession();
          if (target?.failed && target.failed.id === intent.failedId) {
            target.failed = undefined;
            target.item = { ...target.item, attention: false };
            notice = "已丢弃未发送的模拟消息。";
          }
          return emitView();
        }

        case "layout":
          layout = intent.layout;
          return emitView();

        case "renameSession":
          updateSession(intent.sessionId, (record) => {
            record.title = intent.title;
            record.item = { ...record.item, title: intent.title };
          });
          return emitView();

        case "settleSession":
        case "reopenSession": {
          const settled = intent.kind === "settleSession";
          updateSession(intent.sessionId, (record) => {
            record.item = { ...record.item, settled };
            record.strategy = { ...record.strategy, settled };
          });
          return emitView();
        }

        case "deleteSession": {
          const idx = sessions.findIndex((record) => record.item.sessionId === intent.sessionId);
          if (idx >= 0) sessions.splice(idx, 1);
          if (activeSessionId === intent.sessionId) {
            activeSessionId = sessions[0]?.item.sessionId;
          }
          return emitView();
        }

        case "strategy":
          updateSession(intent.sessionId, (record) => {
            record.strategy = {
              ...record.strategy,
              ...(intent.model ? { model: intent.model } : {}),
              ...(intent.thinkingLevel ? { thinkingLevel: intent.thinkingLevel } : {}),
              ...(intent.runtimeMode ? { runtimeMode: intent.runtimeMode } : {}),
            };
          });
          return emitView();

        case "workspaceOptions":
        case "refresh":
        case "refreshWorkspace":
        case "loadSessions":
        case "finishSetup":
          return emitView();

        default:
          notice = "当前为本地模拟模式，该操作未连接真实服务。";
          return emitView();
      }
    },

    listen(listener) {
      viewListeners.add(listener);
      return () => {
        viewListeners.delete(listener);
      };
    },

    async readStatus(): Promise<Snapshot> {
      return {
        service: "enabled",
        disk: "granted",
        browserCount: 1,
      };
    },

    async complete(input: CompletionQuery) {
      if (isStaleTarget(input.targetKey)) return [];
      const q = input.query.trim().toLowerCase();
      if (input.kind === "file") {
        return MOCK_WORKSPACE_FILES.filter((item) => !q || item.path.toLowerCase().includes(q)).map(
          (item) => {
            const label = item.path.split("/").at(-1) ?? item.path;
            return {
              kind: "file" as const,
              label,
              token: `[${label}](${item.path})`,
              path: item.path,
              detail: item.path,
            };
          },
        );
      }
      if (input.kind === "catalog" || input.kind === "skill" || input.kind === "slash") {
        return MOCK_COMPLETION_SKILLS.filter(
          (item) => !q || item.label.toLowerCase().includes(q) || item.id.includes(q),
        ).map((item) => ({
          kind: "skill" as const,
          label: item.label,
          token: input.kind === "slash" ? `/skill:${item.id}` : `$${item.id}`,
          detail: item.detail,
        }));
      }
      return [];
    },

    async files(request) {
      if (isStaleTarget(request.targetKey)) {
        return { kind: "cancelled" };
      }
      if (request.kind === "list") {
        return {
          kind: "list",
          entries: listMockDirectory(request.path),
        };
      }
      if (request.kind === "search") {
        const q = request.query.trim().toLowerCase();
        if (!q) return { kind: "search", matches: [], truncated: false };
        if (request.mode === "name") {
          const matches = MOCK_WORKSPACE_FILES.filter((file) =>
            file.path.toLowerCase().includes(q),
          ).map((file) => ({ path: file.path }));
          return { kind: "search", matches, truncated: false };
        }
        const matches: { path: string; line?: number; text?: string }[] = [];
        for (const file of MOCK_WORKSPACE_FILES) {
          const lines = file.content.split("\n");
          for (let i = 0; i < lines.length; i += 1) {
            const lineText = lines[i] ?? "";
            if (lineText.toLowerCase().includes(q)) {
              matches.push({ path: file.path, line: i + 1, text: lineText.trim() });
            }
          }
        }
        return { kind: "search", matches, truncated: false };
      }
      if (request.kind === "cancelRead") {
        return { kind: "cancelled" };
      }
      if (
        request.kind === "watch" ||
        request.kind === "snapshot" ||
        request.kind === "saveAttachment" ||
        request.kind === "attachmentImage"
      )
        return { kind: "invalidate" };
      const found = MOCK_WORKSPACE_FILES.find((file) => file.path === request.path);
      if (!found) {
        return { kind: "error", message: `模拟工作区中不存在文件：${request.path}` };
      }
      return {
        kind: "read",
        document: {
          kind: "text",
          path: found.path,
          revision: found.revision,
          byteLength: encoder.encode(found.content).byteLength,
          text: found.content,
        },
      };
    },

    async diff(request) {
      if (isStaleTarget(request.targetKey)) {
        return { kind: "closed" };
      }
      const current = currentSession();
      const cwd = current?.cwd ?? "/mock/workspace/koto";
      const branch = current?.branch ?? "feat/electron-dev-environment";

      if (request.kind === "close") return { kind: "closed" };
      if (request.kind === "validate") {
        const exists = diffs.some((entry) => entry.path === request.path);
        return exists ? { kind: "validated" } : { kind: "error", message: "变更快照已过期。" };
      }
      if (request.kind === "summary") {
        reviewCounter += 1;
        return {
          kind: "summary",
          reviewId: `mock-review-${generation}-${reviewCounter}`,
          summary: buildDiffSummary(
            request.sessionId,
            cwd,
            branch,
            diffVersion,
            diffs,
            request.baseRef,
          ),
        };
      }
      if (request.kind === "inline") {
        const found = diffs.find((entry) => entry.path === request.path);
        if (!found) return { kind: "error", message: "未找到该文件的模拟变更。" };
        return {
          kind: "patch",
          patch: {
            sessionId: request.sessionId,
            path: found.path,
            scope: "all",
            diffHash: request.diffHash,
            patch: found.patch,
            isBinary: false,
            truncated: false,
            byteLength: encoder.encode(found.patch).byteLength,
            generatedAt: new Date().toISOString(),
          },
        };
      }
      if (request.kind === "patch") {
        const found = diffs.find((entry) => entry.path === request.path);
        if (!found) return { kind: "error", message: "当前模拟场景暂无此文件变更。" };
        return {
          kind: "patch",
          patch: {
            sessionId: request.sessionId,
            path: found.path,
            scope: request.range,
            diffHash: `${found.diffHash}-${diffVersion}`,
            patch: found.patch,
            ...(request.context ? { contextPatch: found.contextPatch } : {}),
            isBinary: false,
            truncated: false,
            byteLength: encoder.encode(found.patch).byteLength,
            generatedAt: new Date().toISOString(),
          },
        };
      }
      if (request.kind === "file") {
        const idx = diffs.findIndex((entry) => entry.path === request.path);
        if (idx < 0) return { kind: "error", message: "未找到对应变更文件。" };
        const entry = diffs[idx];
        if (!entry) return { kind: "error", message: "未找到对应变更文件。" };
        if (request.action === "stage") {
          entry.staged = true;
          entry.unstaged = false;
        } else if (request.action === "unstage") {
          entry.staged = false;
          entry.unstaged = true;
        } else if (request.action === "discard") {
          diffs.splice(idx, 1);
        }
        diffVersion += 1;
        emitView();
        return { kind: "closed" };
      }
      if (request.kind === "commit") {
        diffs = request.stageAll ? [] : diffs.filter((entry) => !entry.staged);
        diffVersion += 1;
        emitView();
        return { kind: "closed" };
      }
      return { kind: "error", message: "当前模拟场景暂不支持该变更操作。" };
    },

    async terminal(request) {
      if (isStaleTarget(request.targetKey)) {
        return undefined;
      }
      const currentGen = generation;
      const active = currentSession();
      const cwd = active?.cwd ?? "/mock/workspace/koto";
      const branch = active?.branch ?? "feat/electron-dev-environment";

      switch (request.kind) {
        case "scripts":
          return [...terminalScripts];

        case "toggle":
          terminalLayout = { ...terminalLayout, collapsed: !terminalLayout.collapsed };
          emitView();
          return undefined;

        case "dock":
          terminalLayout = { ...terminalLayout, dock: request.dock, collapsed: false };
          emitView();
          return undefined;

        case "select":
          terminalLayout = { ...terminalLayout, activeId: request.id, collapsed: false };
          emitView();
          return undefined;

        case "open": {
          terminalCounter += 1;
          const id = `term-${terminalCounter}`;
          const banner = createInitialTerminalBanner(cwd, branch);
          terminalBuffers.set(id, banner);
          terminalInputLines.set(id, "");
          terminalLayout = {
            ...terminalLayout,
            collapsed: false,
            activeId: id,
            items: [...terminalLayout.items, { id, status: "live", cols: 80, rows: 24 }],
          };
          emitView();
          schedule(15, currentGen, () => {
            emitTerminalText(id, banner, currentGen, false);
          });
          return undefined;
        }

        case "close": {
          const items = terminalLayout.items.filter((item) => item.id !== request.id);
          terminalBuffers.delete(request.id);
          terminalInputLines.delete(request.id);
          const nextActive = items[0]?.id;
          terminalLayout = {
            dock: terminalLayout.dock,
            items,
            ...(nextActive ? { activeId: nextActive } : {}),
            collapsed: items.length === 0 ? true : terminalLayout.collapsed,
          };
          emitView();
          return undefined;
        }

        case "restart": {
          const banner = `\r\n\x1b[2m[模拟终端已重启]\x1b[0m\r\n${createInitialTerminalBanner(cwd, branch)}`;
          terminalBuffers.set(request.id, banner);
          terminalInputLines.set(request.id, "");
          emitTerminalText(request.id, banner, currentGen, false);
          return undefined;
        }

        case "resize":
          terminalLayout = {
            ...terminalLayout,
            items: terminalLayout.items.map((item) =>
              item.id === request.id ? { ...item, cols: request.cols, rows: request.rows } : item,
            ),
          };
          return undefined;

        case "save": {
          const created: Script = {
            ...request.action,
            id: `script-custom-${terminalScripts.length + 1}`,
            custom: true,
          };
          terminalScripts = [...terminalScripts, created];
          return [...terminalScripts];
        }

        case "remove":
          terminalScripts = terminalScripts.filter((script) => script.id !== request.id);
          return [...terminalScripts];

        case "custom":
        case "run": {
          const scriptId = request.kind === "run" ? request.id : undefined;
          const command =
            request.kind === "custom"
              ? request.action.command
              : (terminalScripts.find((script) => script.id === scriptId)?.command ?? "help");
          const targetId = terminalLayout.activeId ?? terminalLayout.items[0]?.id;
          if (!targetId) return undefined;
          terminalLayout = { ...terminalLayout, collapsed: false };
          emitView();
          emitTerminalText(targetId, `${command}\r\n`, currentGen);
          runSimulatedCommand(
            targetId,
            command,
            cwd,
            branch,
            currentGen,
            Math.max(10, Math.round(stepDelayMs * 0.4)),
          );
          return undefined;
        }

        case "input": {
          const id = request.id;
          let buffer = terminalInputLines.get(id) ?? "";
          for (const ch of request.data) {
            if (ch === "\r" || ch === "\n") {
              const command = buffer;
              buffer = "";
              emitTerminalText(id, "\r\n", currentGen);
              runSimulatedCommand(
                id,
                command,
                cwd,
                branch,
                currentGen,
                Math.max(10, Math.round(stepDelayMs * 0.25)),
              );
            } else if (ch === "\x7f" || ch === "\b") {
              if (buffer.length > 0) {
                buffer = buffer.slice(0, -1);
                emitTerminalText(id, "\b \b", currentGen);
              }
            } else if (ch === "\x03") {
              buffer = "";
              emitTerminalText(id, "^C\r\n$ ", currentGen);
            } else if (ch >= " " || ch === "\t") {
              buffer += ch;
              emitTerminalText(id, ch, currentGen);
            }
          }
          terminalInputLines.set(id, buffer);
          return undefined;
        }

        case "link":
          notice = `模拟终端已拦截外链（未离开模拟环境）：${request.url}`;
          emitView();
          return undefined;
      }
    },

    onTerminal(listener) {
      terminalListeners.add(listener);
      if (autoReplayTerminal) {
        flushTerminalHistoryTo(listener, generation);
      }
      return () => {
        terminalListeners.delete(listener);
      };
    },

    async system() {
      return { browsers: [] };
    },

    onSystem() {
      return () => {};
    },
  };

  return {
    bridge,
    getState,
    listScenarios: () => MOCK_SCENARIOS,
    selectScenario: (id) => loadScenario(id, "switch"),
    reset: () => loadScenario(scenarioId, "reset"),
    replay: () => loadScenario(scenarioId, "replay"),
    pause() {
      cancelAllTimers();
      replaying = false;
    },
    replayTerminalOutputs() {
      for (const listener of [...terminalListeners]) {
        flushTerminalHistoryTo(listener, generation);
      }
    },
    subscribeState(listener) {
      stateListeners.add(listener);
      return () => {
        stateListeners.delete(listener);
      };
    },
    dispose() {
      disposed = true;
      generation += 1;
      cancelAllTimers();
      viewListeners.clear();
      stateListeners.clear();
      terminalListeners.clear();
    },
  };
}

export function createInitialMockBridge(
  initialScenario: MockScenarioId = "default",
): DesktopBridge {
  return createMockScenarioController({ initialScenario }).bridge;
}
