import type { CompletionQuery, DesktopBridge, Intent, Snapshot, View } from "../src/access.ts";
import { defaultLayout, type WorkspaceLayout } from "../src/layout.ts";
import type { LocalView } from "../src/onboarding-types.ts";
import type { SessionItem } from "../src/session-search.ts";

const TARGET_KEY = "dev-mock-m1";
const MACHINE_ID = "mock-mac";
const WORKBENCH_SCOPE = "0".repeat(64);

export interface MockSessionRecord {
  item: SessionItem;
  title: string;
  cwd: string;
  branch?: string;
  strategy: NonNullable<LocalView["strategy"]>;
  rows: LocalView["rows"];
}

export const MOCK_HARNESSES: LocalView["harnesses"] = [
  {
    id: "claude",
    name: "Claude",
    defaultModel: "claude-sonnet-4-6",
    models: [
      {
        id: "claude-sonnet-4-6",
        name: "Claude Sonnet 4.6",
        levels: [
          { value: "low", label: "低" },
          { value: "medium", label: "中" },
          { value: "high", label: "高" },
        ],
      },
      {
        id: "claude-opus-4-6",
        name: "Claude Opus 4.6",
        levels: [
          { value: "medium", label: "中" },
          { value: "high", label: "高" },
        ],
      },
    ],
  },
  {
    id: "codex",
    name: "Codex",
    defaultModel: "gpt-5.4",
    models: [
      {
        id: "gpt-5.4",
        name: "GPT-5.4",
        levels: [
          { value: "low", label: "低" },
          { value: "medium", label: "中" },
          { value: "high", label: "高" },
        ],
      },
    ],
  },
];

export const MOCK_PROJECTS: LocalView["projects"] = [
  { id: "koto", name: "Koto", path: "/mock/workspace/koto" },
  { id: "docs", name: "设计文档", path: "/mock/workspace/docs" },
];

export function createInitialMockSessions(): MockSessionRecord[] {
  const now = new Date().toISOString();
  const earlier = new Date(Date.now() - 1000 * 60 * 35).toISOString();
  return [
    {
      item: {
        machineId: MACHINE_ID,
        machine: "本机",
        online: true,
        projectId: "koto",
        project: "Koto",
        projectPath: "/mock/workspace/koto",
        path: "/mock/workspace/koto",
        sessionId: "mock-session-1",
        title: "本地开发环境验证",
        branch: "feat/electron-dev-environment",
        tool: "Claude",
        running: false,
        settled: false,
        attention: false,
        updatedAt: now,
      },
      title: "本地开发环境验证",
      cwd: "/mock/workspace/koto",
      branch: "feat/electron-dev-environment",
      strategy: {
        harnessId: "claude",
        model: "claude-sonnet-4-6",
        thinkingLevel: "medium",
        runtimeMode: "approval-required",
        levels: [
          { value: "low", label: "低" },
          { value: "medium", label: "中" },
          { value: "high", label: "高" },
        ],
        settled: false,
      },
      rows: [
        {
          id: "mock-row-1",
          seq: 1,
          kind: "user",
          text: "请确认浏览器与桌面窗口共用同一套界面和初始模拟数据。",
          timestamp: Date.now() - 120_000,
        },
        {
          id: "mock-row-2",
          seq: 2,
          kind: "assistant",
          text: "已就绪。当前处于本地模拟模式，不连接日常后台服务，也不会调用真实模型或执行本地命令。\n\n你可以在左侧切换会话、新建会话，或打开 React 组件审查页检查基础控件与桌面组合。",
          timestamp: Date.now() - 90_000,
          durationMs: 1800,
        },
      ],
    },
    {
      item: {
        machineId: MACHINE_ID,
        machine: "本机",
        online: true,
        projectId: "docs",
        project: "设计文档",
        projectPath: "/mock/workspace/docs",
        path: "/mock/workspace/docs",
        sessionId: "mock-session-2",
        title: "核对按钮与浮层间距",
        branch: "main",
        tool: "Codex",
        running: false,
        settled: true,
        attention: false,
        updatedAt: earlier,
      },
      title: "核对按钮与浮层间距",
      cwd: "/mock/workspace/docs",
      branch: "main",
      strategy: {
        harnessId: "codex",
        model: "gpt-5.4",
        thinkingLevel: "medium",
        runtimeMode: "auto-accept-edits",
        levels: [
          { value: "low", label: "低" },
          { value: "medium", label: "中" },
          { value: "high", label: "高" },
        ],
        settled: true,
      },
      rows: [
        {
          id: "mock-row-3",
          seq: 1,
          kind: "user",
          text: "已完成上一轮基础控件对齐检查。",
          timestamp: Date.now() - 1000 * 60 * 35,
        },
        {
          id: "mock-row-4",
          seq: 2,
          kind: "assistant",
          text: "已记录为已完成会话，可随时重新打开继续核对。",
          timestamp: Date.now() - 1000 * 60 * 34,
          durationMs: 1200,
        },
      ],
    },
  ];
}

export function createInitialMockScenario() {
  const sessions = createInitialMockSessions();
  return {
    targetKey: TARGET_KEY,
    machineId: MACHINE_ID,
    projects: MOCK_PROJECTS,
    harnesses: MOCK_HARNESSES,
    sessions,
  };
}

const MOCK_FILES = [
  { path: "packages/design/src/index.tsx", label: "index.tsx" },
  { path: "packages/design/src/controls.module.css", label: "controls.module.css" },
  { path: "apps/desktop/src/workspace-ui.tsx", label: "workspace-ui.tsx" },
  { path: "apps/desktop/src/onboarding.tsx", label: "onboarding.tsx" },
];

const MOCK_SKILLS = [
  { id: "review-ui", label: "界面审查", detail: "核对基础控件与组合样式" },
  { id: "check-copy", label: "文案核对", detail: "检查中文文案一致性" },
];

export function createInitialMockBridge(): DesktopBridge {
  const listeners = new Set<(view: View) => void>();
  const sessions = createInitialMockSessions();
  let revision = 1;
  let activeProjectId = "koto";
  let activeSessionId: string | undefined = sessions[0]?.item.sessionId;
  let layout: WorkspaceLayout = defaultLayout();
  const drafts = new Map<string, NonNullable<LocalView["composer"]>>();
  let notice: string | undefined;

  function draftKey(projectId: string, sessionId?: string) {
    return `${projectId}::${sessionId ?? ""}`;
  }

  function snapshot(): View {
    const activeProject = MOCK_PROJECTS.find((p) => p.id === activeProjectId) ?? MOCK_PROJECTS[0];
    const current = activeSessionId
      ? sessions.find((record) => record.item.sessionId === activeSessionId)
      : undefined;
    const composer = drafts.get(draftKey(activeProjectId, current?.item.sessionId));
    return {
      mode: "cli",
      remote: false,
      needsSetup: false,
      targetKey: TARGET_KEY,
      revision,
      machineId: MACHINE_ID,
      machines: [{ machineId: MACHINE_ID, local: true, connected: true, name: "本机" }],
      projects: MOCK_PROJECTS,
      projectId: activeProject?.id,
      harnesses: MOCK_HARNESSES,
      workspaceOptions: activeProject
        ? {
            projectId: activeProject.id,
            path: activeProject.path,
            git: true,
            branches: ["main", "feat/electron-dev-environment"],
            worktrees: [
              {
                id: "wt-main",
                branch: "feat/electron-dev-environment",
                path: activeProject.path,
              },
            ],
          }
        : undefined,
      directory: {
        locations: [
          {
            machineId: MACHINE_ID,
            machine: "本机",
            online: true,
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
          }
        : {
            rows: [],
          }),
      ...(composer ? { composer } : {}),
      connected: true,
      pending: false,
      detail: current ? "ready" : "idle",
      changedFilesCount: 0,
      workbench: { scope: WORKBENCH_SCOPE, layout },
      ...(notice ? { notice } : {}),
    };
  }

  function emit(): View {
    revision += 1;
    const next = snapshot();
    for (const listener of listeners) listener(next);
    return next;
  }

  function updateSession(sessionId: string, updater: (record: MockSessionRecord) => void) {
    const found = sessions.find((entry) => entry.item.sessionId === sessionId);
    if (found) updater(found);
  }

  return {
    async local(intent: Intent): Promise<View> {
      notice = undefined;
      switch (intent.kind) {
        case "read":
          return snapshot();
        case "select":
          activeProjectId = intent.projectId;
          activeSessionId = undefined;
          return emit();
        case "startSession":
          activeProjectId = intent.projectId;
          activeSessionId = undefined;
          return emit();
        case "openProject":
          activeProjectId = intent.projectId;
          activeSessionId = intent.sessionId;
          return emit();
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
          return emit();
        }
        case "send": {
          const project = MOCK_PROJECTS.find((p) => p.id === intent.projectId) ?? MOCK_PROJECTS[0];
          const newId = `mock-session-${sessions.length + 1}`;
          const savedDraft = drafts.get(draftKey(intent.projectId));
          const title = intent.prompt.trim().slice(0, 24) || "新建模拟会话";
          const toolName = MOCK_HARNESSES.find((h) => h.id === intent.harnessId)?.name ?? "Claude";
          const now = new Date().toISOString();
          sessions.unshift({
            item: {
              machineId: MACHINE_ID,
              machine: "本机",
              online: true,
              projectId: project?.id ?? intent.projectId,
              project: project?.name ?? "Koto",
              projectPath: project?.path ?? "/mock/workspace/koto",
              path: project?.path ?? "/mock/workspace/koto",
              sessionId: newId,
              title,
              branch: "feat/electron-dev-environment",
              tool: toolName,
              running: false,
              settled: false,
              attention: false,
              updatedAt: now,
            },
            title,
            cwd: project?.path ?? "/mock/workspace/koto",
            branch: "feat/electron-dev-environment",
            strategy: {
              harnessId: intent.harnessId,
              model: intent.model ?? "claude-sonnet-4-6",
              thinkingLevel: savedDraft?.thinkingLevel ?? "medium",
              runtimeMode: savedDraft?.runtimeMode ?? "approval-required",
              levels: [
                { value: "low", label: "低" },
                { value: "medium", label: "中" },
                { value: "high", label: "高" },
              ],
              settled: false,
            },
            rows: [
              {
                id: `${newId}-u1`,
                seq: 1,
                kind: "user",
                text: intent.prompt,
                timestamp: Date.now(),
              },
              {
                id: `${newId}-a1`,
                seq: 2,
                kind: "assistant",
                text: `已收到模拟消息：「${intent.prompt}」。当前为本地模拟模式，未调用真实模型或本机服务。`,
                timestamp: Date.now(),
                durationMs: 1100,
              },
            ],
          });
          drafts.delete(draftKey(intent.projectId));
          activeProjectId = intent.projectId;
          activeSessionId = newId;
          return emit();
        }
        case "prompt": {
          updateSession(intent.sessionId, (record) => {
            const nextSeq = record.rows.length + 1;
            record.rows = [
              ...record.rows,
              {
                id: `${intent.sessionId}-u${nextSeq}`,
                seq: nextSeq,
                kind: "user",
                text: intent.prompt,
                timestamp: Date.now(),
              },
              {
                id: `${intent.sessionId}-a${nextSeq + 1}`,
                seq: nextSeq + 1,
                kind: "assistant",
                text: `模拟回复：已处理「${intent.prompt}」。`,
                timestamp: Date.now(),
                durationMs: 1000,
              },
            ];
            record.item = { ...record.item, updatedAt: new Date().toISOString() };
          });
          drafts.delete(draftKey(activeProjectId, intent.sessionId));
          return emit();
        }
        case "layout":
          layout = intent.layout;
          return emit();
        case "renameSession":
          updateSession(intent.sessionId, (record) => {
            record.title = intent.title;
            record.item = { ...record.item, title: intent.title };
          });
          return emit();
        case "settleSession":
        case "reopenSession": {
          const settled = intent.kind === "settleSession";
          updateSession(intent.sessionId, (record) => {
            record.item = { ...record.item, settled };
            record.strategy = { ...record.strategy, settled };
          });
          return emit();
        }
        case "deleteSession": {
          const idx = sessions.findIndex((record) => record.item.sessionId === intent.sessionId);
          if (idx >= 0) sessions.splice(idx, 1);
          if (activeSessionId === intent.sessionId) {
            activeSessionId = sessions[0]?.item.sessionId;
          }
          return emit();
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
          return emit();
        case "refresh":
        case "refreshWorkspace":
        case "loadSessions":
        case "finishSetup":
          return emit();
        default:
          notice = "当前为本地模拟模式，该操作未连接真实服务。";
          return emit();
      }
    },

    listen(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    async readStatus(): Promise<Snapshot> {
      return {
        service: "enabled",
        automation: "granted",
        disk: "granted",
        browserCount: 1,
      };
    },

    async complete(input: CompletionQuery) {
      const q = input.query.trim().toLowerCase();
      if (input.kind === "file") {
        return MOCK_FILES.filter(
          (item) =>
            !q || item.path.toLowerCase().includes(q) || item.label.toLowerCase().includes(q),
        ).map((item) => ({
          kind: "file" as const,
          label: item.path,
          token: `@${item.path}`,
          path: item.path,
          detail: item.label,
        }));
      }
      return MOCK_SKILLS.filter(
        (item) => !q || item.label.toLowerCase().includes(q) || item.id.includes(q),
      ).map((item) => ({
        kind: "skill" as const,
        label: item.label,
        token: `$${item.id}`,
        detail: item.detail,
      }));
    },

    async files(request) {
      if (request.kind === "list") {
        return {
          kind: "list",
          entries: [
            { name: "packages", directory: true },
            { name: "apps", directory: true },
            { name: "README.md", directory: false },
          ],
        };
      }
      if (request.kind === "search") {
        return { kind: "search", matches: [], truncated: false };
      }
      if (request.kind === "cancelRead") {
        return { kind: "cancelled" };
      }
      return {
        kind: "read",
        document: {
          kind: "text",
          path: request.path,
          revision: "mock-1",
          byteLength: 48,
          text: `# 模拟文件：${request.path}\n\n当前处于本地模拟模式。\n`,
        },
      };
    },

    async diff(request) {
      if (request.kind === "close") return { kind: "closed" };
      if (request.kind === "validate") return { kind: "validated" };
      if (request.kind === "summary") {
        return {
          kind: "summary",
          reviewId: "mock-review",
          summary: {
            sessionId: request.sessionId,
            cwd: "/mock/workspace/koto",
            branch: "feat/electron-dev-environment",
            baseRef: request.baseRef ?? "main",
            branchRefs: ["main", "feat/electron-dev-environment"],
            isGitRepository: true,
            diffHash: `git-review-v2:${"0".repeat(64)}`,
            files: [],
            totalAdditions: 0,
            totalDeletions: 0,
            stagedCount: 0,
            unstagedCount: 0,
            generatedAt: new Date().toISOString(),
          },
        };
      }
      return { kind: "error", message: "当前模拟场景暂无变更内容" };
    },

    async system() {
      return { browsers: [] };
    },

    onSystem() {
      return () => {};
    },

    onTerminal() {
      return () => {};
    },
  };
}
