import { ChoiceGroup, DesignProvider, Icon, type ThemeMode } from "@koto/design";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { ElectronStatusSnapshot } from "./electron-status.ts";
import styles from "./home.module.css";

interface DevStatusPayload extends ElectronStatusSnapshot {
  url: string;
}

function readInitialTheme(): ThemeMode {
  const value = new URLSearchParams(window.location.search).get("theme");
  if (value === "light" || value === "dark" || value === "system") return value;
  return "system";
}

function formatTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleTimeString("zh-CN", { hour12: false });
}

function DevHomePage() {
  const [theme, setTheme] = useState<ThemeMode>(readInitialTheme);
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

  return (
    <DesignProvider theme={theme}>
      <div className={styles.page}>
        <header className={styles.header}>
          <div className={styles.titleGroup}>
            <h1 className={styles.title}>Koto 本地开发首页</h1>
            <p className={styles.subtitle}>
              浏览器与 Electron 共用同一 React 渲染实现与初始模拟场景，默认不连接日常本机后台服务。
            </p>
          </div>
          <ChoiceGroup.Root
            aria-label="页面外观"
            value={theme}
            onValueChange={(next) => {
              if (next === "system" || next === "light" || next === "dark") setTheme(next);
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
                渲染器和初始模拟场景，修改组件与样式时实时热更新。
              </p>
              <div className={styles.cardLinks}>
                <a className={styles.inlineLink} href="/app">
                  打开整窗场景
                </a>
                <a className={styles.inlineLink} href="/app?theme=light">
                  浅色模式
                </a>
                <a className={styles.inlineLink} href="/app?theme=dark">
                  深色模式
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
          提示：如需分别启动，可运行 <code>pnpm dev:web</code> 仅打开浏览器服务，或运行{" "}
          <code>pnpm dev:electron</code> 单独启动模拟窗口。
        </p>
      </div>
    </DesignProvider>
  );
}

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(<DevHomePage />);
}
