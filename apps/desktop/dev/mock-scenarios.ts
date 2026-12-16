import type { ThemeMode } from "@koto/design";
import type { GitDiffFileSummary, SessionDiffSummaryResult } from "@koto/protocol";
import { defaultLayout, type WorkspaceLayout } from "../src/layout.ts";
import type { LocalView, RequestCard } from "../src/onboarding-types.ts";
import type { SessionItem } from "../src/session-search.ts";
import type { Script } from "../src/terminal-access.ts";

export type MockScenarioId =
  | "default"
  | "streaming"
  | "approval"
  | "offline"
  | "failure"
  | "workbench";

export interface MockScenarioMeta {
  id: MockScenarioId;
  title: string;
  description: string;
  defaultTheme: ThemeMode;
  highlights: readonly string[];
}

export interface MockScenarioState {
  scenarioId: MockScenarioId;
  generation: number;
  streaming: boolean;
  replaying: boolean;
}

export const MOCK_SCENARIOS: readonly MockScenarioMeta[] = [
  {
    id: "default",
    title: "日常工作台",
    description: "多项目与多会话起点，支持切换项目、新建会话并体验完整流式回复。",
    defaultTheme: "light",
    highlights: ["切换项目", "新建会话", "流式回复"],
  },
  {
    id: "streaming",
    title: "流式回复中",
    description: "进入即自动播放多阶段流式输出，便于验证中断、重置隔离与重放。",
    defaultTheme: "light",
    highlights: ["实时流式", "中途重置", "重放复现"],
  },
  {
    id: "approval",
    title: "权限审批与拒绝",
    description: "会话停在待审批命令卡片，可分别体验允许继续与拒绝恢复。",
    defaultTheme: "light",
    highlights: ["允许本次", "拒绝操作", "重放审批"],
  },
  {
    id: "offline",
    title: "离线编辑与重连",
    description: "模拟本机断开状态，可在离线期间编辑草稿并重连后继续发送。",
    defaultTheme: "dark",
    highlights: ["离线草稿", "重连保留", "深色适配"],
  },
  {
    id: "failure",
    title: "发送失败与重试",
    description: "模拟上次发送失败，可体验重试发送、丢弃消息与后续恢复。",
    defaultTheme: "light",
    highlights: ["失败提示", "重试发送", "丢弃消息"],
  },
  {
    id: "workbench",
    title: "文件、Diff 与终端",
    description: "默认展开变更审阅、文件树与底部终端，无需真实项目即可体验完整工作台。",
    defaultTheme: "dark",
    highlights: ["模拟文件树", "Git Diff", "模拟终端"],
  },
] as const;

const SCENARIO_SET = new Set<string>(MOCK_SCENARIOS.map((item) => item.id));

export function isScenarioId(value: unknown): value is MockScenarioId {
  return typeof value === "string" && SCENARIO_SET.has(value);
}

export function parseScenarioId(
  value: string | null | undefined,
  fallback: MockScenarioId = "default",
): MockScenarioId {
  return isScenarioId(value) ? value : fallback;
}

export function readScenarioParam(fallback: MockScenarioId = "default"): MockScenarioId {
  if (typeof window === "undefined") return fallback;
  return parseScenarioId(new URLSearchParams(window.location.search).get("scenario"), fallback);
}

export function buildScenarioUrl(
  base: string,
  options: { scenario?: MockScenarioId | undefined; theme?: ThemeMode | undefined } = {},
): string {
  const params = new URLSearchParams();
  if (options.scenario) params.set("scenario", options.scenario);
  if (options.theme) params.set("theme", options.theme);
  const query = params.toString();
  if (!query) return base;
  const separator = base.includes("?") ? "&" : "?";
  return `${base}${separator}${query}`;
}

export const MOCK_MACHINE_ID = "mock-mac";
export const MOCK_WORKBENCH_SCOPE = "a".repeat(64);

export const MOCK_THINKING_LEVELS: { value: string; label: string }[] = [
  { value: "low", label: "低" },
  { value: "medium", label: "中" },
  { value: "high", label: "高" },
];

export const MOCK_HARNESSES: LocalView["harnesses"] = [
  {
    id: "claude",
    name: "Claude",
    defaultModel: "claude-sonnet-4-6",
    models: [
      {
        id: "claude-sonnet-4-6",
        name: "Claude Sonnet 4.6",
        levels: MOCK_THINKING_LEVELS,
      },
      {
        id: "claude-opus-4-6",
        name: "Claude Opus 4.6",
        levels: MOCK_THINKING_LEVELS.slice(1),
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
        levels: MOCK_THINKING_LEVELS,
      },
    ],
  },
];

export const MOCK_PROJECTS: LocalView["projects"] = [
  { id: "koto", name: "Koto", path: "/mock/workspace/koto" },
  { id: "docs", name: "设计文档", path: "/mock/workspace/docs" },
];

export function createMockWorkspaceOptions(
  project: LocalView["projects"][number] | undefined,
): LocalView["workspaceOptions"] {
  if (!project) return undefined;
  return {
    projectId: project.id,
    path: project.path,
    git: true,
    branches: ["main", "feat/electron-dev-environment"],
    worktrees: [
      {
        id: "wt-main",
        branch: "feat/electron-dev-environment",
        path: project.path,
      },
    ],
  };
}

export interface MockFileEntry {
  path: string;
  content: string;
  revision: string;
}

export const MOCK_WORKSPACE_FILES: readonly MockFileEntry[] = [
  {
    path: "README.md",
    revision: "mock-rev-readme-1",
    content: [
      "# Koto 本地模拟工作区",
      "",
      "当前工作区完全运行在本地模拟模式下，无需连接日常本机后台服务。",
      "",
      "## 常用体验路径",
      "",
      "- 切换项目并新建会话，发送消息观察流式回复",
      "- 在权限请求卡片中体验允许或拒绝",
      "- 在右侧工作台浏览模拟文件与变更审阅（Diff）",
      "- 在底部或右侧打开模拟终端并输入 `help`、`ls` 或 `git status`",
    ].join("\n"),
  },
  {
    path: "docs/guide.md",
    revision: "mock-rev-guide-1",
    content: [
      "# 双端模拟审查说明",
      "",
      "浏览器与 Electron 模拟窗口共用同一份 React 界面与模拟场景引擎。",
      "使用 URL 参数 `?scenario=<场景>&theme=<主题>` 即可在两端复现同一起始状态。",
    ].join("\n"),
  },
  {
    path: "packages/design/src/index.tsx",
    revision: "mock-rev-design-index-1",
    content: [
      'export { Button, ChoiceGroup, Icon, Select, Switch } from "./controls.tsx";',
      'export { DesignProvider, Dialog, DropdownMenu, Popover } from "./layers.tsx";',
      'export { SplitPane, Tabs, Transcript } from "./workbench.tsx";',
      "",
      "// DesignProvider 会自动向下传递主题，便于开发预览与正式窗口共享同一套样式。",
    ].join("\n"),
  },
  {
    path: "packages/design/src/controls.module.css",
    revision: "mock-rev-controls-css-1",
    content: [
      ".button {",
      "  border-radius: var(--koto-radius-full);",
      "  font: var(--koto-font-size-base) / 1 var(--koto-font-sans);",
      "  color: var(--koto-text-primary);",
      "  background: var(--koto-bg-elevated);",
      "}",
    ].join("\n"),
  },
  {
    path: "apps/desktop/src/workspace-ui.tsx",
    revision: "mock-rev-workspace-ui-1",
    content: [
      'import { useCallback, useEffect, useState } from "react";',
      'import type { DesktopBridge, Intent, View } from "./access.ts";',
      'import { Shell } from "./shell.tsx";',
      "",
      "export function Workspace({ bridge }: { bridge: DesktopBridge }) {",
      "  // 浏览器模拟与 Electron 模拟窗口共用此入口，并由 revision 保证状态单调递增。",
      "  return null;",
      "}",
    ].join("\n"),
  },
  {
    path: "apps/desktop/src/onboarding.tsx",
    revision: "mock-rev-onboarding-1",
    content: [
      'import { Button, ComposerEditor, Transcript } from "@koto/design";',
      "",
      "// 支持离线草稿保留、发送失败重试、审批卡片以及流式回复展示。",
      "export const ONBOARDING_MOCK_HINT = 'DesignProvider + Onboarding';",
    ].join("\n"),
  },
];

export const MOCK_COMPLETION_SKILLS = [
  { id: "review-ui", label: "界面审查", detail: "核对基础控件与组合样式" },
  { id: "check-copy", label: "文案核对", detail: "检查中文文案一致性" },
  { id: "verify-flow", label: "流程验证", detail: "复现正常与异常交互路径" },
] as const;

export interface MockDiffRecord {
  path: string;
  status: GitDiffFileSummary["status"];
  staged: boolean;
  unstaged: boolean;
  additions: number;
  deletions: number;
  diffHash: string;
  patch: string;
  contextPatch: string;
}

export function createInitialMockDiffs(): MockDiffRecord[] {
  return [
    {
      path: "packages/design/src/index.tsx",
      status: "modified",
      staged: false,
      unstaged: true,
      additions: 3,
      deletions: 1,
      diffHash: "mock-diff-design-index-v1",
      patch: [
        "diff --git a/packages/design/src/index.tsx b/packages/design/src/index.tsx",
        "--- a/packages/design/src/index.tsx",
        "+++ b/packages/design/src/index.tsx",
        "@@ -1,4 +1,6 @@",
        ' export { Button, ChoiceGroup, Icon, Select, Switch } from "./controls.tsx";',
        '-export { DesignProvider, Dialog } from "./layers.tsx";',
        '+export { DesignProvider, Dialog, DropdownMenu, Popover } from "./layers.tsx";',
        '+export { SplitPane, Tabs, Transcript } from "./workbench.tsx";',
        "+",
        "+// 统一暴露桌面工作台与开发审查页共用的基础控件",
      ].join("\n"),
      contextPatch: [
        "diff --git a/packages/design/src/index.tsx b/packages/design/src/index.tsx",
        "--- a/packages/design/src/index.tsx",
        "+++ b/packages/design/src/index.tsx",
        "@@ -1,5 +1,7 @@",
        ' export { Button, ChoiceGroup, Icon, Select, Switch } from "./controls.tsx";',
        '-export { DesignProvider, Dialog } from "./layers.tsx";',
        '+export { DesignProvider, Dialog, DropdownMenu, Popover } from "./layers.tsx";',
        '+export { SplitPane, Tabs, Transcript } from "./workbench.tsx";',
        "+",
        "+// 统一暴露桌面工作台与开发审查页共用的基础控件",
        " // DesignProvider 会自动向下传递主题，便于开发预览与正式窗口共享同一套样式。",
      ].join("\n"),
    },
    {
      path: "apps/desktop/src/workspace-ui.tsx",
      status: "modified",
      staged: true,
      unstaged: false,
      additions: 4,
      deletions: 1,
      diffHash: "mock-diff-workspace-ui-v1",
      patch: [
        "diff --git a/apps/desktop/src/workspace-ui.tsx b/apps/desktop/src/workspace-ui.tsx",
        "--- a/apps/desktop/src/workspace-ui.tsx",
        "+++ b/apps/desktop/src/workspace-ui.tsx",
        "@@ -1,4 +1,7 @@",
        ' import { useCallback, useEffect, useState } from "react";',
        '-import type { DesktopBridge, View } from "./access.ts";',
        '+import type { DesktopBridge, Intent, View } from "./access.ts";',
        '+import { Shell } from "./shell.tsx";',
        "+",
        "+// 浏览器模拟与 Electron 模拟窗口共用此入口，并由 revision 保证状态单调递增。",
        " export function Workspace({ bridge }: { bridge: DesktopBridge }) {",
      ].join("\n"),
      contextPatch: [
        "diff --git a/apps/desktop/src/workspace-ui.tsx b/apps/desktop/src/workspace-ui.tsx",
        "--- a/apps/desktop/src/workspace-ui.tsx",
        "+++ b/apps/desktop/src/workspace-ui.tsx",
        "@@ -1,5 +1,8 @@",
        ' import { useCallback, useEffect, useState } from "react";',
        '-import type { DesktopBridge, View } from "./access.ts";',
        '+import type { DesktopBridge, Intent, View } from "./access.ts";',
        '+import { Shell } from "./shell.tsx";',
        "+",
        "+// 浏览器模拟与 Electron 模拟窗口共用此入口，并由 revision 保证状态单调递增。",
        " export function Workspace({ bridge }: { bridge: DesktopBridge }) {",
        "   return null;",
      ].join("\n"),
    },
  ];
}

export function buildDiffSummary(
  sessionId: string,
  cwd: string,
  branch: string,
  versionSeq: number,
  records: readonly MockDiffRecord[],
  baseRef?: string,
): SessionDiffSummaryResult {
  const hexVersion = versionSeq.toString(16).padStart(64, "0");
  const files: GitDiffFileSummary[] = records.map((record) => ({
    path: record.path,
    status: record.status,
    staged: baseRef ? false : record.staged,
    unstaged: baseRef ? true : record.unstaged,
    untracked: false,
    additions: record.additions,
    deletions: record.deletions,
    diffHash: `${record.diffHash}-${versionSeq}`,
    actionVersion: `action-${record.diffHash}-${versionSeq}`,
    ...(record.staged ? { stagedHash: `${record.diffHash}-staged-${versionSeq}` } : {}),
    ...(record.unstaged ? { unstagedHash: `${record.diffHash}-unstaged-${versionSeq}` } : {}),
  }));
  return {
    sessionId,
    cwd,
    branch,
    ...(baseRef ? { baseRef } : { workspaceVersion: `git-review-v2:${hexVersion}` }),
    branchRefs: ["main", "feat/electron-dev-environment"],
    isGitRepository: true,
    diffHash: `git-review-v2:${hexVersion}`,
    files,
    totalAdditions: files.reduce((sum, item) => sum + item.additions, 0),
    totalDeletions: files.reduce((sum, item) => sum + item.deletions, 0),
    stagedCount: files.filter((item) => item.staged).length,
    unstagedCount: files.filter((item) => item.unstaged).length,
    generatedAt: new Date().toISOString(),
  };
}

export function createInitialMockScripts(): Script[] {
  return [
    {
      id: "script-test",
      name: "运行桌面测试",
      command: "pnpm test:desktop",
      directory: "",
      custom: false,
    },
    {
      id: "script-status",
      name: "查看变更状态",
      command: "git status",
      directory: "",
      custom: false,
    },
  ];
}

export function createInitialTerminalBanner(cwd: string, branch: string): string {
  return [
    "\x1b[1mKoto 模拟终端（本地离线 · 不执行真实命令）\x1b[0m",
    `\x1b[2m工作目录：${cwd}  分支：${branch}\x1b[0m`,
    "$ pnpm test:desktop",
    "✓ apps/desktop/dev/mock-bridge.test.ts (模拟通过)",
    "输入 help / ls / git status / pnpm test 可查看模拟输出。",
    "$ ",
  ].join("\r\n");
}

export function simulateTerminalCommand(command: string, cwd: string, branch: string): string[] {
  const trimmed = command.trim();
  if (!trimmed) return ["$ "];
  if (trimmed === "help") {
    return [
      "可用模拟命令：help, ls, pwd, git status, pnpm test, pnpm test:desktop, clear",
      "提示：所有输出均由本地模拟场景生成，不会执行真实系统命令。",
      "$ ",
    ];
  }
  if (trimmed === "ls") {
    return ["README.md  apps/  docs/  packages/", "$ "];
  }
  if (trimmed === "pwd") {
    return [cwd, "$ "];
  }
  if (trimmed === "git status") {
    return [
      `On branch ${branch}`,
      "Changes to be committed:",
      "  modified:   apps/desktop/src/workspace-ui.tsx",
      "Changes not staged for commit:",
      "  modified:   packages/design/src/index.tsx",
      "$ ",
    ];
  }
  if (trimmed === "pnpm test" || trimmed === "pnpm test:desktop") {
    return [
      "RUN  模拟测试套件（未调用真实进程）",
      " ✓ apps/desktop/dev/mock-bridge.test.ts (模拟通过)",
      " ✓ apps/desktop/src/shell.test.ts (模拟通过)",
      "Test Files  2 passed (2)",
      "$ ",
    ];
  }
  if (trimmed === "clear") {
    return ["\x1b[2J\x1b[H$ "];
  }
  return [`[模拟输出] 已收到命令「${trimmed}」（本地模拟模式不执行真实命令）`, "$ "];
}

export interface MockSessionRecord {
  item: SessionItem;
  title: string;
  cwd: string;
  branch?: string;
  strategy: NonNullable<LocalView["strategy"]>;
  rows: LocalView["rows"];
  requests?: readonly RequestCard[];
  failed?: LocalView["failed"];
  turnActive?: boolean;
  stopTarget?: LocalView["stopTarget"];
  detail: LocalView["detail"];
}

export interface ScenarioSeed {
  scenarioId: MockScenarioId;
  connected: boolean;
  activeProjectId: string;
  activeSessionId?: string;
  layout: WorkspaceLayout;
  sessions: MockSessionRecord[];
  drafts: Array<{ key: string; value: NonNullable<LocalView["composer"]> }>;
  terminalCollapsed: boolean;
  terminalDock: "bottom" | "right";
  autoStream?: {
    sessionId: string;
    turnId: string;
    stepTitle: string;
    stepText: string;
    chunks: readonly string[];
    changes?: string[];
    diffHash?: string;
  };
}

function makeBaseSessions(now: number): MockSessionRecord[] {
  const isoNow = new Date(now).toISOString();
  const isoEarlier = new Date(now - 1000 * 60 * 35).toISOString();
  return [
    {
      item: {
        machineId: MOCK_MACHINE_ID,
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
        updatedAt: isoNow,
      },
      title: "本地开发环境验证",
      cwd: "/mock/workspace/koto",
      branch: "feat/electron-dev-environment",
      strategy: {
        harnessId: "claude",
        model: "claude-sonnet-4-6",
        thinkingLevel: "medium",
        runtimeMode: "approval-required",
        levels: MOCK_THINKING_LEVELS,
        settled: false,
      },
      detail: "ready",
      rows: [
        {
          id: "mock-row-1",
          seq: 1,
          kind: "user",
          text: "请确认浏览器与桌面窗口共用同一套界面和初始模拟数据。",
          timestamp: now - 120_000,
        },
        {
          id: "mock-row-2",
          seq: 2,
          kind: "assistant",
          text: "已就绪。当前处于本地模拟模式，不连接日常后台服务，也不会调用真实模型或执行本地命令。\n\n你可以查看 [workspace-ui.tsx](apps/desktop/src/workspace-ui.tsx)，在左侧切换项目或新建会话，也可以在下方场景控制栏切换、重置或重放业务场景。",
          timestamp: now - 90_000,
          durationMs: 1800,
          changes: ["packages/design/src/index.tsx"],
          diffHash: "mock-diff-design-index-v1-1",
        },
      ],
    },
    {
      item: {
        machineId: MOCK_MACHINE_ID,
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
        updatedAt: isoEarlier,
      },
      title: "核对按钮与浮层间距",
      cwd: "/mock/workspace/docs",
      branch: "main",
      strategy: {
        harnessId: "codex",
        model: "gpt-5.4",
        thinkingLevel: "medium",
        runtimeMode: "auto-accept-edits",
        levels: MOCK_THINKING_LEVELS,
        settled: true,
      },
      detail: "ready",
      rows: [
        {
          id: "mock-row-3",
          seq: 1,
          kind: "user",
          text: "已完成上一轮基础控件对齐检查。",
          timestamp: now - 1000 * 60 * 35,
        },
        {
          id: "mock-row-4",
          seq: 2,
          kind: "assistant",
          text: "已记录为已完成会话，可随时重新打开继续核对。",
          timestamp: now - 1000 * 60 * 34,
          durationMs: 1200,
        },
      ],
    },
  ];
}

export function createScenarioSeed(scenarioId: MockScenarioId): ScenarioSeed {
  const now = Date.now();
  const baseSessions = makeBaseSessions(now);

  switch (scenarioId) {
    case "default":
      return {
        scenarioId,
        connected: true,
        activeProjectId: "koto",
        activeSessionId: "mock-session-1",
        layout: defaultLayout(),
        sessions: baseSessions,
        drafts: [],
        terminalCollapsed: true,
        terminalDock: "bottom",
      };

    case "streaming": {
      const sessionId = "mock-streaming-1";
      const turnId = "turn-streaming-1";
      const streamingSession: MockSessionRecord = {
        item: {
          machineId: MOCK_MACHINE_ID,
          machine: "本机",
          online: true,
          projectId: "koto",
          project: "Koto",
          projectPath: "/mock/workspace/koto",
          path: "/mock/workspace/koto",
          sessionId,
          title: "流式回复与中途重置验证",
          branch: "feat/electron-dev-environment",
          tool: "Claude",
          running: true,
          settled: false,
          attention: false,
          updatedAt: new Date(now).toISOString(),
        },
        title: "流式回复与中途重置验证",
        cwd: "/mock/workspace/koto",
        branch: "feat/electron-dev-environment",
        strategy: {
          harnessId: "claude",
          model: "claude-sonnet-4-6",
          thinkingLevel: "high",
          runtimeMode: "approval-required",
          levels: MOCK_THINKING_LEVELS,
          settled: false,
        },
        detail: "ready",
        turnActive: true,
        stopTarget: { sessionId, turnId },
        rows: [
          {
            id: "stream-u1",
            seq: 1,
            kind: "user",
            text: "请梳理双端模拟场景的状态隔离方案并逐步输出结论。",
            timestamp: now - 5_000,
          },
        ],
      };
      return {
        scenarioId,
        connected: true,
        activeProjectId: "koto",
        activeSessionId: sessionId,
        layout: defaultLayout(),
        sessions: [streamingSession, ...baseSessions],
        drafts: [],
        terminalCollapsed: true,
        terminalDock: "bottom",
        autoStream: {
          sessionId,
          turnId,
          stepTitle: "检查模拟桥接状态与订阅清理",
          stepText: "读取 apps/desktop/dev/mock-bridge.ts 与 apps/desktop/src/workspace-ui.tsx",
          chunks: [
            "已完成第一阶段分析：浏览器与 Electron 共享同一套模拟状态控制器。",
            "\n\n每次切换场景、重置或重放都会递增状态代次（generation）与修订号，并立即取消旧定时器。",
            "\n\n因此即便在流式回复中途重置或切换场景，旧订阅与延迟事件也不会写回新场景。",
          ],
          changes: ["apps/desktop/src/workspace-ui.tsx"],
          diffHash: "mock-diff-workspace-ui-v1-1",
        },
      };
    }

    case "approval": {
      const sessionId = "mock-approval-1";
      const turnId = "turn-approval-1";
      const approvalSession: MockSessionRecord = {
        item: {
          machineId: MOCK_MACHINE_ID,
          machine: "本机",
          online: true,
          projectId: "koto",
          project: "Koto",
          projectPath: "/mock/workspace/koto",
          path: "/mock/workspace/koto",
          sessionId,
          title: "权限审批与拒绝验证",
          branch: "feat/electron-dev-environment",
          tool: "Claude",
          running: false,
          settled: false,
          attention: true,
          updatedAt: new Date(now).toISOString(),
        },
        title: "权限审批与拒绝验证",
        cwd: "/mock/workspace/koto",
        branch: "feat/electron-dev-environment",
        strategy: {
          harnessId: "claude",
          model: "claude-sonnet-4-6",
          thinkingLevel: "medium",
          runtimeMode: "approval-required",
          levels: MOCK_THINKING_LEVELS,
          settled: false,
        },
        detail: "ready",
        requests: [
          {
            kind: "permission",
            sessionId,
            turnId,
            requestId: "req-approval-1",
            title: "运行模拟验证命令",
            message:
              "是否允许在模拟工作区运行 pnpm test:desktop？（本地模拟模式，不会执行真实系统命令）",
            decisions: ["accept", "acceptForSession", "acceptAlways", "decline"],
          },
        ],
        rows: [
          {
            id: "approval-u1",
            seq: 1,
            kind: "user",
            text: "请帮我运行桌面端测试并汇总结果。",
            timestamp: now - 45_000,
          },
          {
            id: "approval-s1",
            seq: 2,
            kind: "step",
            status: "pending",
            title: "等待权限审批",
            text: "准备执行模拟命令：pnpm test:desktop",
            timestamp: now - 40_000,
          },
        ],
      };
      return {
        scenarioId,
        connected: true,
        activeProjectId: "koto",
        activeSessionId: sessionId,
        layout: defaultLayout(),
        sessions: [approvalSession, ...baseSessions],
        drafts: [],
        terminalCollapsed: true,
        terminalDock: "bottom",
      };
    }

    case "offline": {
      const sessionId = "mock-offline-1";
      const offlineSession: MockSessionRecord = {
        item: {
          machineId: MOCK_MACHINE_ID,
          machine: "本机",
          online: false,
          projectId: "koto",
          project: "Koto",
          projectPath: "/mock/workspace/koto",
          path: "/mock/workspace/koto",
          sessionId,
          title: "离线编辑草稿与重连",
          branch: "feat/electron-dev-environment",
          tool: "Claude",
          running: false,
          settled: false,
          attention: false,
          updatedAt: new Date(now).toISOString(),
        },
        title: "离线编辑草稿与重连",
        cwd: "/mock/workspace/koto",
        branch: "feat/electron-dev-environment",
        strategy: {
          harnessId: "claude",
          model: "claude-sonnet-4-6",
          thinkingLevel: "medium",
          runtimeMode: "approval-required",
          levels: MOCK_THINKING_LEVELS,
          settled: false,
        },
        detail: "ready",
        rows: [
          {
            id: "offline-u1",
            seq: 1,
            kind: "user",
            text: "请检查断连后草稿能否继续编辑并在重连后保留。",
            timestamp: now - 180_000,
          },
          {
            id: "offline-a1",
            seq: 2,
            kind: "assistant",
            text: "当前模拟连接已断开。你可以直接在下方输入框继续编辑草稿，点击「重新连接」后会保留草稿并恢复发送能力。",
            timestamp: now - 160_000,
            durationMs: 900,
          },
        ],
      };
      return {
        scenarioId,
        connected: false,
        activeProjectId: "koto",
        activeSessionId: sessionId,
        layout: defaultLayout(),
        sessions: [
          offlineSession,
          ...baseSessions.map((record) => ({
            ...record,
            item: { ...record.item, online: false },
          })),
        ],
        drafts: [
          {
            key: `koto::${sessionId}`,
            value: {
              projectId: "koto",
              sessionId,
              prompt: "离线期间预留的待发送说明",
            },
          },
        ],
        terminalCollapsed: true,
        terminalDock: "bottom",
      };
    }

    case "failure": {
      const sessionId = "mock-failure-1";
      const failureSession: MockSessionRecord = {
        item: {
          machineId: MOCK_MACHINE_ID,
          machine: "本机",
          online: true,
          projectId: "koto",
          project: "Koto",
          projectPath: "/mock/workspace/koto",
          path: "/mock/workspace/koto",
          sessionId,
          title: "发送失败与重试恢复",
          branch: "feat/electron-dev-environment",
          tool: "Claude",
          running: false,
          settled: false,
          attention: true,
          updatedAt: new Date(now).toISOString(),
        },
        title: "发送失败与重试恢复",
        cwd: "/mock/workspace/koto",
        branch: "feat/electron-dev-environment",
        strategy: {
          harnessId: "claude",
          model: "claude-sonnet-4-6",
          thinkingLevel: "medium",
          runtimeMode: "approval-required",
          levels: MOCK_THINKING_LEVELS,
          settled: false,
        },
        detail: "ready",
        failed: {
          id: "mock-failed-1",
          prompt: "请整理当前分支的模拟变更摘要",
          created: false,
        },
        rows: [
          {
            id: "failure-u1",
            seq: 1,
            kind: "user",
            text: "请先确认当前会话可以正常收发消息。",
            timestamp: now - 140_000,
          },
          {
            id: "failure-a1",
            seq: 2,
            kind: "assistant",
            text: "上一条追问在模拟发送时失败并保留在下方提示区。你可以点击「重试发送」体验流式恢复，或点击「丢弃消息」解除阻塞。",
            timestamp: now - 120_000,
            durationMs: 1100,
          },
        ],
      };
      return {
        scenarioId,
        connected: true,
        activeProjectId: "koto",
        activeSessionId: sessionId,
        layout: defaultLayout(),
        sessions: [failureSession, ...baseSessions],
        drafts: [],
        terminalCollapsed: true,
        terminalDock: "bottom",
      };
    }

    case "workbench": {
      const baseLayout = defaultLayout();
      return {
        scenarioId,
        connected: true,
        activeProjectId: "koto",
        activeSessionId: "mock-session-1",
        layout: {
          ...baseLayout,
          right: { size: 460, mode: "split" },
          pinned: ["diff", "files"],
          selected: "diff",
        },
        sessions: baseSessions,
        drafts: [],
        terminalCollapsed: false,
        terminalDock: "bottom",
      };
    }
  }
}
