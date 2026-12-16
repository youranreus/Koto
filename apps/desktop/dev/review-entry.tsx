import "../src/renderer-csp.ts";
import { Button, ChoiceGroup, DesignProvider, type ThemeMode } from "@koto/design";
import { ControlsShowcase } from "@koto/design/examples";
import { useCallback, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { Onboarding } from "../src/onboarding.tsx";
import type { LocalView } from "../src/onboarding-types.ts";
import { runtimeNames } from "../src/session-actions.ts";
import { createInitialMockBridge, MOCK_HARNESSES, MOCK_PROJECTS } from "./mock-bridge.ts";
import styles from "./review.module.css";

function readInitialTheme(): ThemeMode {
  const value = new URLSearchParams(window.location.search).get("theme");
  if (value === "light" || value === "dark" || value === "system") return value;
  return "light";
}

function createInitialCompositeView(): LocalView {
  const project = MOCK_PROJECTS[0];
  return {
    targetKey: "review-composite",
    machineId: "mock-mac",
    connected: true,
    projects: MOCK_PROJECTS,
    projectId: project?.id,
    harnesses: MOCK_HARNESSES,
    workspaceOptions: project
      ? {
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
        }
      : undefined,
    composer: {
      projectId: project?.id ?? "koto",
      prompt: "",
      harnessId: "claude",
      model: "claude-sonnet-4-6",
      thinkingLevel: "medium",
      runtimeMode: "approval-required",
    },
    rows: [],
    detail: "idle",
    pending: false,
  };
}

function DesktopNewSessionComposite() {
  const mockBridge = useMemo(() => createInitialMockBridge(), []);
  const [view, setView] = useState<LocalView>(createInitialCompositeView);
  const [summary, setSummary] = useState("可切换项目、执行权限、智能体与模型，或输入消息发送。");

  const resetComposite = useCallback(() => {
    setView(createInitialCompositeView());
    setSummary("已重置桌面组合状态。");
  }, []);

  return (
    <>
      <div className={styles.compositeFrame} data-testid="desktop-composite">
        <Onboarding
          view={view}
          busy={false}
          status={undefined}
          complete={mockBridge.complete}
          onConnect={() => setSummary("模拟环境已就绪")}
          onAddProject={() => setSummary("审查页仅演示模拟项目列表")}
          onSelectProject={(projectId) => {
            const project = MOCK_PROJECTS.find((item) => item.id === projectId);
            setView((current) => ({
              ...current,
              projectId,
              sessionId: undefined,
              session: undefined,
              rows: [],
              detail: "idle",
              workspaceOptions: project
                ? {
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
                  }
                : undefined,
              composer: {
                projectId,
                prompt: current.composer?.prompt ?? "",
                harnessId: current.composer?.harnessId ?? "claude",
                model: current.composer?.model ?? "claude-sonnet-4-6",
                thinkingLevel: current.composer?.thinkingLevel ?? "medium",
                runtimeMode: current.composer?.runtimeMode ?? "approval-required",
              },
            }));
            setSummary(`已切换项目：${project?.name ?? projectId}`);
          }}
          onDraft={(draft) => {
            setView((current) => ({
              ...current,
              composer: draft,
            }));
            const modeLabel = runtimeNames[draft.runtimeMode ?? "approval-required"] ?? "需审批";
            const harnessLabel =
              MOCK_HARNESSES.find((item) => item.id === draft.harnessId)?.name ?? "默认";
            setSummary(`草稿已更新（权限：${modeLabel}，智能体：${harnessLabel}）`);
          }}
          onSend={(message) => {
            setView((current) => ({
              ...current,
              sessionId: "review-session-1",
              detail: "ready",
              session: {
                title: message.prompt.trim().slice(0, 24) || "审查会话",
                cwd: MOCK_PROJECTS.find((item) => item.id === message.projectId)?.path ?? "/mock",
                branch: "feat/electron-dev-environment",
              },
              strategy: {
                harnessId: message.harnessId,
                model: message.model ?? "claude-sonnet-4-6",
                thinkingLevel: current.composer?.thinkingLevel ?? "medium",
                runtimeMode: current.composer?.runtimeMode ?? "approval-required",
                levels: [
                  { value: "low", label: "低" },
                  { value: "medium", label: "中" },
                  { value: "high", label: "高" },
                ],
                settled: false,
              },
              rows: [
                {
                  id: "review-u1",
                  seq: 1,
                  kind: "user",
                  text: message.prompt,
                  timestamp: Date.now(),
                },
                {
                  id: "review-a1",
                  seq: 2,
                  kind: "assistant",
                  text: `审查页模拟回复：已收到「${message.prompt}」。`,
                  timestamp: Date.now(),
                  durationMs: 900,
                },
              ],
            }));
            setSummary(`已发送模拟消息：「${message.prompt}」`);
          }}
          onPrompt={(followup) => {
            setView((current) => {
              const nextSeq = current.rows.length + 1;
              return {
                ...current,
                rows: [
                  ...current.rows,
                  {
                    id: `review-u${nextSeq}`,
                    seq: nextSeq,
                    kind: "user",
                    text: followup.prompt,
                    timestamp: Date.now(),
                  },
                  {
                    id: `review-a${nextSeq + 1}`,
                    seq: nextSeq + 1,
                    kind: "assistant",
                    text: `审查页追问回复：已收到「${followup.prompt}」。`,
                    timestamp: Date.now(),
                    durationMs: 800,
                  },
                ],
              };
            });
            setSummary(`已发送追问：「${followup.prompt}」`);
          }}
          onSessionAction={(intent) => {
            if (intent.kind === "strategy") {
              setView((current) =>
                current.strategy
                  ? {
                      ...current,
                      strategy: {
                        ...current.strategy,
                        ...(intent.model ? { model: intent.model } : {}),
                        ...(intent.thinkingLevel ? { thinkingLevel: intent.thinkingLevel } : {}),
                        ...(intent.runtimeMode ? { runtimeMode: intent.runtimeMode } : {}),
                      },
                    }
                  : current,
              );
              setSummary("已更新会话配置");
            }
          }}
          onRefresh={() => setSummary("已刷新模拟状态")}
        />
      </div>
      <div className={styles.compositeFooter}>
        <p className={styles.compositeStatus} role="status" data-testid="composite-status">
          {summary}
        </p>
        <Button size="sm" onClick={resetComposite}>
          重置组合状态
        </Button>
      </div>
    </>
  );
}

function ReviewPage() {
  const [theme, setTheme] = useState<ThemeMode>(readInitialTheme);

  return (
    <DesignProvider theme={theme}>
      <div className={styles.page}>
        <header className={styles.topBar}>
          <div className={styles.heading}>
            <h1>React 组件审查页</h1>
            <p>直接渲染生产组件与样式，示例仅提供容器、数据和交互状态。</p>
          </div>
          <div className={styles.toolbar}>
            <a className={styles.navLink} href="/">
              返回开发首页
            </a>
            <a className={styles.navLink} href="/app">
              整窗场景
            </a>
            <ChoiceGroup.Root
              aria-label="审查外观"
              value={theme}
              onValueChange={(next) => {
                if (next === "light" || next === "dark" || next === "system") setTheme(next);
              }}
            >
              <ChoiceGroup.Item value="light">浅色</ChoiceGroup.Item>
              <ChoiceGroup.Item value="dark">深色</ChoiceGroup.Item>
              <ChoiceGroup.Item value="system">跟随系统</ChoiceGroup.Item>
            </ChoiceGroup.Root>
          </div>
        </header>

        <section className={styles.panel} aria-label="基础控件示例">
          <div className={styles.panelHeader}>
            <h2>基础控件</h2>
            <p className={styles.panelMeta}>来源：@koto/design/examples（与 Storybook 共享）</p>
          </div>
          <ControlsShowcase showTitle={false} />
        </section>

        <section className={styles.panel} aria-label="桌面组合示例">
          <div className={styles.panelHeader}>
            <h2>桌面组合：新建会话工作区</h2>
            <p className={styles.panelMeta}>
              来源：apps/desktop/src/onboarding.tsx（生产组合组件）
            </p>
          </div>
          <DesktopNewSessionComposite />
        </section>
      </div>
    </DesignProvider>
  );
}

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(<ReviewPage />);
}
