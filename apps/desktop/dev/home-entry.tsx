import { Button, ChoiceGroup, DesignProvider, Icon, type ThemeMode } from "@koto/design";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { ElectronStatusSnapshot } from "./electron-status.ts";
import styles from "./home.module.css";
import { buildScenarioUrl, MOCK_SCENARIOS, type MockScenarioId } from "./mock-scenarios.ts";
import { isThemeMode, readThemeParam } from "./theme.ts";

interface DevStatusPayload extends ElectronStatusSnapshot {
  url: string;
}

function formatTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleTimeString("zh-CN", { hour12: false });
}

function DevHomePage() {
  const [theme, setTheme] = useState<ThemeMode>(() => readThemeParam("system"));
  const [syncNotice, setSyncNotice] = useState<{
    text: string;
    tone: "success" | "warning" | "error";
  }>();
  const [status, setStatus] = useState<DevStatusPayload>({
    connected: false,
    count: 0,
    windows: 0,
    mode: "web:mock",
    updatedAt: new Date().toISOString(),
    url: window.location.origin,
  });

  useEffect(() => {
    let active = true;
    void fetch("/__koto_dev/status")
      .then((res) => (res.ok ? res.json() : null))
      .then((data: DevStatusPayload | null) => {
        if (active && data) setStatus(data);
      })
      .catch(() => {});

    const events = new EventSource("/__koto_dev/events");
    const onStatus = (event: MessageEvent<string>) => {
      try {
        const next = JSON.parse(event.data) as DevStatusPayload;
        if (active) setStatus(next);
      } catch {
        // Ignore malformed event payloads.
      }
    };
    events.addEventListener("status", onStatus as EventListener);
    return () => {
      active = false;
      events.removeEventListener("status", onStatus as EventListener);
      events.close();
    };
  }, []);

  async function openInElectron(scenario: MockScenarioId, targetTheme: ThemeMode) {
    setSyncNotice(undefined);
    try {
      const res = await fetch("/__koto_dev/electron/navigate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scenario, theme: targetTheme }),
      });
      const data = (await res.json()) as { delivered?: number; url?: string };
      if (res.ok && (data.delivered ?? 0) > 0) {
        const title = MOCK_SCENARIOS.find((item) => item.id === scenario)?.title ?? scenario;
        setSyncNotice({
          text: `已将「${title}」同步到 Electron 模拟窗口。`,
          tone: "success",
        });
      } else {
        setSyncNotice({
          text: "当前没有在线的 Electron 模拟窗口，可先运行 pnpm dev:electron。",
          tone: "warning",
        });
      }
    } catch {
      setSyncNotice({
        text: "同步到 Electron 模拟窗口失败，请确认开发服务仍在运行。",
        tone: "error",
      });
    }
  }

  return (
    <DesignProvider theme={theme}>
      <div className={styles.page}>
        <header className={styles.header}>
          <div className={styles.titleGroup}>
            <h1 className={styles.title}>Koto 本地开发首页</h1>
            <p className={styles.subtitle}>
              浏览器与 Electron 共用同一 React
              渲染实现与可交互模拟场景，默认不连接日常本机后台服务。
            </p>
          </div>
          <ChoiceGroup.Root
            aria-label="页面外观"
            value={theme}
            onValueChange={(next) => {
              if (isThemeMode(next)) setTheme(next);
            }}
          >
            <ChoiceGroup.Item value="system">跟随系统</ChoiceGroup.Item>
            <ChoiceGroup.Item value="light">浅色</ChoiceGroup.Item>
            <ChoiceGroup.Item value="dark">深色</ChoiceGroup.Item>
          </ChoiceGroup.Root>
        </header>

        <section className={styles.statusCard} aria-label="Electron 连接状态">
          <div className={styles.statusHeader}>
            <strong>Electron 开发窗口</strong>
            <span
              className={styles.statusBadge}
              data-connected={status.connected}
              data-testid="electron-status"
            >
              <span className={styles.dot} aria-hidden="true" />
              {status.connected ? "已连接" : "未连接"}
            </span>
          </div>
          <dl className={styles.metaGrid}>
            <div className={styles.metaItem}>
              <dt>当前运行模式</dt>
              <dd>{status.connected ? "桌面模拟窗口（双端联动）" : "仅浏览器模拟"}</dd>
            </div>
            <div className={styles.metaItem}>
              <dt>在线窗口数</dt>
              <dd data-testid="electron-windows">{status.windows}</dd>
            </div>
            <div className={styles.metaItem}>
              <dt>本地地址</dt>
              <dd>{status.url}</dd>
            </div>
            <div className={styles.metaItem}>
              <dt>最近状态更新</dt>
              <dd>{formatTime(status.updatedAt)}</dd>
            </div>
          </dl>
        </section>

        <section aria-label="实时 React 实现">
          <h2 className={styles.sectionTitle}>实时 React 实现</h2>
          <div className={styles.grid}>
            <div className={styles.card}>
              <div className={styles.cardHeader}>
                <span className={styles.cardTitle}>
                  <Icon name="panel-right" size="base" />
                  整窗应用场景
                </span>
                <span className={styles.cardPath}>/app</span>
              </div>
              <p className={styles.cardDesc}>
                与 Electron 模拟窗口共用同一份 React
                渲染器与可交互模拟场景，支持在页面底部直接切换、重置与重放。
              </p>
              <div className={styles.cardLinks}>
                <a className={styles.inlineLink} href="/app">
                  打开整窗场景
                </a>
                <a className={styles.inlineLink} href="/app?scenario=default&theme=light">
                  浅色
                </a>
                <a className={styles.inlineLink} href="/app?scenario=default&theme=dark">
                  深色
                </a>
              </div>
            </div>

            <div className={styles.card}>
              <div className={styles.cardHeader}>
                <span className={styles.cardTitle}>
                  <Icon name="sparkles" size="base" />
                  React 组件审查页
                </span>
                <span className={styles.cardPath}>/review</span>
              </div>
              <p className={styles.cardDesc}>
                独立操作真实基础控件（与 Storybook 共享示例）和真实桌面组合，支持即时切换浅深色。
              </p>
              <div className={styles.cardLinks}>
                <a className={styles.inlineLink} href="/review">
                  打开组件审查页
                </a>
                <a className={styles.inlineLink} href="/review?theme=light">
                  浅色审查
                </a>
                <a className={styles.inlineLink} href="/review?theme=dark">
                  深色审查
                </a>
              </div>
            </div>
          </div>
        </section>

        <section aria-label="可交互模拟场景">
          <div className={styles.sectionHeader}>
            <h2 className={styles.sectionTitle}>可交互模拟场景（双端复现）</h2>
            {syncNotice && (
              <span
                role="status"
                className={styles.syncNotice}
                data-tone={syncNotice.tone}
                data-testid="electron-sync-notice"
              >
                {syncNotice.text}
              </span>
            )}
          </div>
          <div className={styles.grid}>
            {MOCK_SCENARIOS.map((item) => {
              const lightHref = buildScenarioUrl("/app", { scenario: item.id, theme: "light" });
              const darkHref = buildScenarioUrl("/app", { scenario: item.id, theme: "dark" });
              return (
                <article
                  key={item.id}
                  className={styles.card}
                  data-testid={`scenario-card-${item.id}`}
                >
                  <div className={styles.cardHeader}>
                    <span className={styles.cardTitle}>{item.title}</span>
                    <span className={styles.cardPath}>?scenario={item.id}</span>
                  </div>
                  <p className={styles.cardDesc}>{item.description}</p>
                  <div className={styles.tagList}>
                    {item.highlights.map((tag) => (
                      <span key={tag} className={styles.tag}>
                        {tag}
                      </span>
                    ))}
                  </div>
                  <div className={styles.cardLinks}>
                    <a className={styles.inlineLink} href={lightHref}>
                      浅色打开
                    </a>
                    <a className={styles.inlineLink} href={darkHref}>
                      深色打开
                    </a>
                    {status.connected && (
                      <Button
                        size="sm"
                        variant="quiet"
                        onClick={() =>
                          void openInElectron(
                            item.id,
                            theme === "system" ? item.defaultTheme : theme,
                          )
                        }
                      >
                        同步到 Electron
                      </Button>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        </section>

        <section aria-label="冻结 HTML 原型对照">
          <h2 className={styles.sectionTitle}>冻结 HTML 原型（人工对照）</h2>
          <div className={styles.grid}>
            <a className={styles.card} href="/prototypes/koto-design.html">
              <div className={styles.cardHeader}>
                <span className={styles.cardTitle}>
                  <Icon name="file" size="base" />
                  组件原型
                </span>
                <span className={styles.cardPath}>/prototypes/koto-design.html</span>
              </div>
              <p className={styles.cardDesc}>
                冻结的静态组件视觉原型（docs/design/koto-design.html），用于核对基础控件外观。
              </p>
            </a>

            <a className={styles.card} href="/prototypes/swiftui-97-prototype.html">
              <div className={styles.cardHeader}>
                <span className={styles.cardTitle}>
                  <Icon name="sidebar" size="base" />
                  整窗原型
                </span>
                <span className={styles.cardPath}>/prototypes/swiftui-97-prototype.html</span>
              </div>
              <p className={styles.cardDesc}>
                冻结的静态整窗视觉原型（docs/design/swiftui-97-prototype.html），用于核对整体布局与层次。
              </p>
            </a>
          </div>
        </section>

        <p className={styles.note}>
          提示：可通过 <code>pnpm dev:desktop -- --scenario=approval --theme=dark</code>{" "}
          直接以指定场景和主题启动双端模拟环境，或运行 <code>pnpm dev:web</code> /{" "}
          <code>pnpm dev:electron</code> 分别启动。
        </p>
      </div>
    </DesignProvider>
  );
}

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(<DevHomePage />);
}
