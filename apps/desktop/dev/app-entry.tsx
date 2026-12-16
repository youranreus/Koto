import "../src/renderer-csp.ts";
import "../src/app.css";
import { Button, ChoiceGroup, DesignProvider, Icon, Select, type ThemeMode } from "@koto/design";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { DesktopBridge } from "../src/access.ts";
import { Workspace } from "../src/workspace-ui.tsx";
import styles from "./app-bar.module.css";
import type { DevMockControl } from "./dev-ipc.ts";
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
};

function createRuntime(): {
  bridge: DesktopBridge;
  control: DevMockControl;
  isElectron: boolean;
  initialScenario: MockScenarioId;
  dispose: () => void;
} {
  const initialScenario = readScenarioParam("default");
  const win = window as DevWindow;
  if (win.koto && win.kotoDevMock) {
    return {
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
    bridge: controller.bridge,
    control,
    isElectron: false,
    initialScenario,
    dispose: () => controller.dispose(),
  };
}

const runtime = createRuntime();
window.addEventListener("beforeunload", () => runtime.dispose());

function syncLocationQuery(scenario: MockScenarioId, theme: ThemeMode) {
  const params = new URLSearchParams(window.location.search);
  const toolbar = params.get("toolbar");
  let nextUrl = buildScenarioUrl(window.location.pathname, { scenario, theme });
  if (toolbar !== null) {
    nextUrl = `${nextUrl}&toolbar=${encodeURIComponent(toolbar)}`;
  }
  window.history.replaceState(null, "", nextUrl);
}

function DevAppRoot() {
  const [theme, setTheme] = useState<ThemeMode>(() => readThemeParam("system"));
  const [ready, setReady] = useState(() => !runtime.isElectron);
  const [state, setState] = useState<MockScenarioState>({
    scenarioId: runtime.initialScenario,
    generation: 1,
    streaming: runtime.initialScenario === "streaming",
    replaying: false,
  });
  const [copied, setCopied] = useState(false);
  const [collapsed, setCollapsed] = useState(
    () => new URLSearchParams(window.location.search).get("toolbar") === "collapsed",
  );
  const hideToolbar = new URLSearchParams(window.location.search).get("toolbar") === "0";

  useEffect(() => {
    let active = true;
    const stop = runtime.control.onState((next) => {
      if (active) setState(next);
    });
    if (runtime.isElectron) {
      // Always initialize a fresh generation on Electron load/reload so starting state matches browser.
      void runtime.control.selectScenario(runtime.initialScenario).then((synced) => {
        if (!active) return;
        setState(synced);
        setReady(true);
      });
    } else {
      void runtime.control.getState().then((current) => {
        if (active) setState(current);
      });
    }
    return () => {
      active = false;
      stop();
    };
  }, []);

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
    void runtime.control.selectScenario(next).then(setState);
  };

  const handleReset = () => {
    void runtime.control.reset().then(setState);
  };

  const handleReplay = () => {
    void runtime.control.replay().then(setState);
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
        <div className={styles.stage}>{ready ? <Workspace bridge={runtime.bridge} /> : null}</div>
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
                <Icon name={runtime.isElectron ? "desktop" : "panel-right"} size="xs" />
                {runtime.isElectron ? "桌面模拟" : "浏览器模拟"}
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

              {!runtime.isElectron && (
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
  createRoot(main).render(<DevAppRoot />);
}
