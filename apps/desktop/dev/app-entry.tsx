import "../src/renderer-csp.ts";
import "../src/app.css";
import { Button, ChoiceGroup, DesignProvider, Icon, Select, type ThemeMode } from "@koto/design";
import { lazy, Suspense, useEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { DesktopBridge } from "../src/access.ts";
import { Workspace } from "../src/workspace-ui.tsx";
import styles from "./app-bar.module.css";
import type { DevMockControl, DevRuntimeControl, DevRuntimeMeta } from "./dev-ipc.ts";
import {
  buildScenarioUrl,
  createMockScenarioController,
  isScenarioId,
  MOCK_SCENARIOS,
  type MockScenarioId,
  type MockScenarioState,
  readScenarioParam,
} from "./mock-bridge.ts";
import { isThemeMode, readThemeParam } from "./theme.ts";

type DevWindow = {
  koto?: DesktopBridge;
  kotoDevMock?: DevMockControl;
  kotoDevRuntime?: DevRuntimeControl;
};

type AppRuntime =
  | {
      kind: "dev";
      bridge: DesktopBridge;
      runtimeControl: DevRuntimeControl;
      dispose: () => void;
    }
  | {
      kind: "mock";
      bridge: DesktopBridge;
      control: DevMockControl;
      isElectron: boolean;
      initialScenario: MockScenarioId;
      dispose: () => void;
    };

function createRuntime(): AppRuntime | undefined {
  const initialScenario = readScenarioParam("default");
  const win = window as DevWindow;
  if (win.koto && win.kotoDevRuntime && !win.kotoDevMock) {
    return {
      kind: "dev",
      bridge: win.koto,
      runtimeControl: win.kotoDevRuntime,
      dispose: () => {},
    };
  }
  if (desktop === "koto" || win.kotoDevRuntime) return;
  if (win.koto && win.kotoDevMock) {
    return {
      kind: "mock",
      bridge: win.koto,
      control: win.kotoDevMock,
      isElectron: true,
      initialScenario,
      dispose: () => {},
    };
  }

  const controller = createMockScenarioController({ initialScenario });
  const control: DevMockControl = {
    getState: async () => controller.getState(),
    listScenarios: async () => controller.listScenarios(),
    selectScenario: async (id) => {
      controller.selectScenario(id);
      return controller.getState();
    },
    reset: async () => {
      controller.reset();
      return controller.getState();
    },
    replay: async () => {
      controller.replay();
      return controller.getState();
    },
    onState: (listener) => controller.subscribeState(listener),
  };
  return {
    kind: "mock",
    bridge: controller.bridge,
    control,
    isElectron: false,
    initialScenario,
    dispose: () => controller.dispose(),
  };
}

const desktop = new URLSearchParams(location.search).get("desktop");
const loadDesktop = () => lazy(() => import("../src/desktop/desktop.tsx"));
// Keep one bridge subscription source and React root across Vite entry updates.
const hot = (
  import.meta as ImportMeta & {
    hot?: { data: { root?: Root; runtime?: AppRuntime; desktop?: ReturnType<typeof loadDesktop> } };
  }
).hot;
const IntegratedDesktop = hot?.data.desktop ?? loadDesktop();
if (hot) hot.data.desktop = IntegratedDesktop;
const runtime = hot?.data.runtime ?? createRuntime();
if (runtime && !hot?.data.runtime) {
  window.addEventListener("beforeunload", () => runtime.dispose());
  if (hot) hot.data.runtime = runtime;
}

function syncLocationQuery(scenario: MockScenarioId, theme: ThemeMode) {
  const params = new URLSearchParams(window.location.search);
  const toolbar = params.get("toolbar");
  let nextUrl = buildScenarioUrl(window.location.pathname, { scenario, theme });
  if (toolbar !== null) {
    nextUrl = `${nextUrl}&toolbar=${encodeURIComponent(toolbar)}`;
  }
  window.history.replaceState(null, "", nextUrl);
}

function DevConnectedRoot({
  bridge,
  runtimeControl,
}: {
  bridge: DesktopBridge;
  runtimeControl: DevRuntimeControl;
}) {
  const [theme, setTheme] = useState<ThemeMode>(() => readThemeParam("system"));
  const [meta, setMeta] = useState<DevRuntimeMeta>();
  const [collapsed, setCollapsed] = useState(
    () => new URLSearchParams(window.location.search).get("toolbar") === "collapsed",
  );
  const hideToolbar = new URLSearchParams(window.location.search).get("toolbar") === "0";

  useEffect(() => {
    let active = true;
    void runtimeControl.getInfo().then(
      (info) => {
        if (active) setMeta(info);
      },
      () => {},
    );
    return () => {
      active = false;
    };
  }, [runtimeControl]);

  const harnessLabel = meta?.harnessMode === "real" ? "真实智能体（显式）" : "测试智能体（隔离）";

  return (
    <DesignProvider theme={theme}>
      <div className={styles.root}>
        <div className={styles.stage}>
          <Workspace bridge={bridge} />
        </div>
        {!hideToolbar &&
          (collapsed ? (
            <div className={styles.collapsedPill}>
              <Button
                size="sm"
                variant="secondary"
                aria-label="展开开发联调状态栏"
                onClick={() => setCollapsed(false)}
              >
                <Icon name="desktop" size="xs" />
                独立联调 · {meta?.instance ?? "default"}
              </Button>
            </div>
          ) : (
            <div
              role="toolbar"
              className={styles.bar}
              aria-label="独立开发联调状态栏"
              data-testid="dev-connected-bar"
            >
              <span className={styles.badge} data-testid="runtime-mode-badge">
                <Icon name="desktop" size="xs" />
                独立开发联调
              </span>
              <span className={styles.meta} data-testid="dev-instance-label">
                实例：{meta?.instance ?? "default"} · {harnessLabel}
              </span>
              <ChoiceGroup.Root
                aria-label="窗口外观"
                value={theme}
                onValueChange={(next) => {
                  if (isThemeMode(next)) setTheme(next);
                }}
              >
                <ChoiceGroup.Item value="system">跟随系统</ChoiceGroup.Item>
                <ChoiceGroup.Item value="light">浅色</ChoiceGroup.Item>
                <ChoiceGroup.Item value="dark">深色</ChoiceGroup.Item>
              </ChoiceGroup.Root>
              <span className={styles.spacer} />
              <span className={styles.meta}>无须启动真实 Hub · 严禁回退日常实例</span>
              <Button
                size="sm"
                variant="quiet"
                aria-label="收起开发联调状态栏"
                onClick={() => setCollapsed(true)}
              >
                <Icon name="chevron-down" size="xs" />
              </Button>
            </div>
          ))}
      </div>
    </DesignProvider>
  );
}

function DevAppRoot({ mockRuntime }: { mockRuntime: Extract<AppRuntime, { kind: "mock" }> }) {
  const [theme, setTheme] = useState<ThemeMode>(() => readThemeParam("system"));
  const [ready, setReady] = useState(() => !mockRuntime.isElectron);
  const [state, setState] = useState<MockScenarioState>({
    scenarioId: mockRuntime.initialScenario,
    generation: 1,
    streaming: mockRuntime.initialScenario === "streaming",
    replaying: false,
  });
  const [copied, setCopied] = useState(false);
  const [collapsed, setCollapsed] = useState(
    () => new URLSearchParams(window.location.search).get("toolbar") === "collapsed",
  );
  const hideToolbar = new URLSearchParams(window.location.search).get("toolbar") === "0";

  useEffect(() => {
    let active = true;
    const stop = mockRuntime.control.onState((next) => {
      if (active) setState(next);
    });
    if (mockRuntime.isElectron) {
      // Always initialize a fresh generation on Electron load/reload so starting state matches browser.
      void mockRuntime.control.selectScenario(mockRuntime.initialScenario).then((synced) => {
        if (!active) return;
        setState(synced);
        setReady(true);
      });
    } else {
      void mockRuntime.control.getState().then((current) => {
        if (active) setState(current);
      });
    }
    return () => {
      active = false;
      stop();
    };
  }, [mockRuntime]);

  useEffect(() => {
    syncLocationQuery(state.scenarioId, theme);
  }, [state.scenarioId, theme]);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1800);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const activeMeta =
    MOCK_SCENARIOS.find((item) => item.id === state.scenarioId) ?? MOCK_SCENARIOS[0];

  const handleSelectScenario = (next: string) => {
    if (!isScenarioId(next)) return;
    void mockRuntime.control.selectScenario(next).then(setState);
  };

  const handleReset = () => {
    void mockRuntime.control.reset().then(setState);
  };

  const handleReplay = () => {
    void mockRuntime.control.replay().then(setState);
  };

  const handleCopyLink = () => {
    const url = window.location.href;
    void navigator.clipboard?.writeText(url).then(
      () => setCopied(true),
      () => setCopied(false),
    );
  };

  return (
    <DesignProvider theme={theme}>
      <div className={styles.root}>
        <div className={styles.stage}>
          {ready ? <Workspace bridge={mockRuntime.bridge} /> : null}
        </div>
        {!hideToolbar &&
          (collapsed ? (
            <div className={styles.collapsedPill}>
              <Button
                size="sm"
                variant="secondary"
                aria-label="展开模拟场景控制栏"
                onClick={() => setCollapsed(false)}
              >
                <Icon name="sliders" size="xs" />
                模拟场景 · {activeMeta?.title}
              </Button>
            </div>
          ) : (
            <div
              role="toolbar"
              className={styles.bar}
              aria-label="模拟场景控制栏"
              data-testid="scenario-bar"
            >
              <span className={styles.badge} data-testid="runtime-mode-badge">
                <Icon name={mockRuntime.isElectron ? "desktop" : "panel-right"} size="xs" />
                {mockRuntime.isElectron ? "桌面模拟" : "浏览器模拟"}
              </span>

              <div className={styles.group}>
                <Select.Root value={state.scenarioId} onValueChange={handleSelectScenario}>
                  <Select.Trigger
                    aria-label="切换模拟场景"
                    className={styles.scenarioSelect}
                    data-testid="scenario-select"
                  >
                    <Select.Value />
                  </Select.Trigger>
                  <Select.Content>
                    {MOCK_SCENARIOS.map((item) => (
                      <Select.Item key={item.id} value={item.id}>
                        {item.title}
                      </Select.Item>
                    ))}
                  </Select.Content>
                </Select.Root>

                <Button
                  size="sm"
                  variant="secondary"
                  aria-label="重置场景"
                  data-testid="scenario-reset"
                  onClick={handleReset}
                >
                  <Icon name="rotate-ccw" size="xs" />
                  重置
                </Button>

                <Button
                  size="sm"
                  variant="secondary"
                  aria-label="重放场景"
                  data-testid="scenario-replay"
                  onClick={handleReplay}
                >
                  <Icon name="history" size="xs" />
                  重放
                </Button>
              </div>

              <ChoiceGroup.Root
                aria-label="场景外观"
                value={theme}
                onValueChange={(next) => {
                  if (isThemeMode(next)) setTheme(next);
                }}
              >
                <ChoiceGroup.Item value="system">跟随系统</ChoiceGroup.Item>
                <ChoiceGroup.Item value="light">浅色</ChoiceGroup.Item>
                <ChoiceGroup.Item value="dark">深色</ChoiceGroup.Item>
              </ChoiceGroup.Root>

              <span className={styles.spacer} />

              <span className={styles.meta} data-testid="scenario-generation">
                {state.streaming ? "流式输出中 · " : ""}第 {state.generation} 轮
              </span>

              <Button size="sm" variant="quiet" aria-label="复制场景链接" onClick={handleCopyLink}>
                <Icon name={copied ? "check" : "link"} size="xs" />
                {copied ? "已复制链接" : "复制链接"}
              </Button>

              {!mockRuntime.isElectron && (
                <a className={styles.homeLink} href="/">
                  开发首页
                </a>
              )}

              <Button
                size="sm"
                variant="quiet"
                aria-label="收起模拟场景控制栏"
                onClick={() => setCollapsed(true)}
              >
                <Icon name="chevron-down" size="xs" />
              </Button>
            </div>
          ))}
      </div>
    </DesignProvider>
  );
}

const main = document.querySelector("main");
if (main) {
  const root = hot?.data.root ?? createRoot(main);
  if (hot) hot.data.root = root;
  root.render(
    !runtime ? (
      <div role="alert">
        无法连接本机后台服务，请重新打开窗口。
        <Button onClick={() => location.reload()}>重试</Button>
      </div>
    ) : desktop === "koto" || desktop === "mock" ? (
      <Suspense fallback="正在打开项目…">
        <IntegratedDesktop
          bridge={runtime.bridge}
          runtime={runtime.kind === "dev" ? runtime.runtimeControl : "mock"}
        />
      </Suspense>
    ) : runtime.kind === "dev" ? (
      <DevConnectedRoot bridge={runtime.bridge} runtimeControl={runtime.runtimeControl} />
    ) : (
      <DevAppRoot mockRuntime={runtime} />
    ),
  );
}
