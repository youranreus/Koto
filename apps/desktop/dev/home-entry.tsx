import { Button, ChoiceGroup, DesignProvider, Icon, type ThemeMode } from "@koto/design";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { HubStatus } from "../src/access.ts";
import type { DevDiagnosticsSnapshot } from "./dev-diagnostics.ts";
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

function formatModeLabel(mode: DevStatusPayload["mode"]): string {
  if (mode === "desktop:dev") return "独立开发联调";
  if (mode === "desktop:mock") return "桌面模拟窗口";
  return "仅浏览器模拟";
}

function formatHubStatus(status: HubStatus): string {
  switch (status) {
    case "unpaired":
      return "未配对";
    case "connected":
      return "已连接";
    case "offline":
      return "离线";
    case "reconnect":
      return "需重新配对";
    case "waiting":
      return "等待本机识别";
    default:
      return status;
  }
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
  const [diagnostics, setDiagnostics] = useState<DevDiagnosticsSnapshot | null>(null);

  const loadDiagnostics = () => {
    void fetch("/__koto_dev/diagnostics")
      .then((res) => (res.ok ? res.json() : null))
      .then((data: DevDiagnosticsSnapshot | null) => {
        if (data) setDiagnostics(data);
      })
      .catch(() => {});
  };

  useEffect(() => {
    let active = true;
    void fetch("/__koto_dev/status")
      .then((res) => (res.ok ? res.json() : null))
      .then((data: DevStatusPayload | null) => {
        if (active && data) setStatus(data);
      })
      .catch(() => {});

    void fetch("/__koto_dev/diagnostics")
      .then((res) => (res.ok ? res.json() : null))
      .then((data: DevDiagnosticsSnapshot | null) => {
        if (active && data) setDiagnostics(data);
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
    const onDiagnostics = (event: MessageEvent<string>) => {
      try {
        const next = JSON.parse(event.data) as DevDiagnosticsSnapshot;
        if (active) setDiagnostics(next);
      } catch {
        // Ignore malformed event payloads.
      }
    };
    events.addEventListener("status", onStatus as EventListener);
    events.addEventListener("diagnostics", onDiagnostics as EventListener);
    return () => {
      active = false;
      events.removeEventListener("status", onStatus as EventListener);
      events.removeEventListener("diagnostics", onDiagnostics as EventListener);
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
              <dd>{formatModeLabel(status.mode)}</dd>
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
                    {status.connected && status.mode === "desktop:mock" && (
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

        <section
          className={styles.diagSection}
          aria-label="开发诊断信息"
          data-testid="dev-diagnostics"
        >
          <div className={styles.sectionHeader}>
            <div>
              <h2 className={styles.sectionTitle}>轻量开发诊断</h2>
              <p className={styles.diagSubtitle}>
                实时查看当前模式、版本、窗口、IPC、独立开发后台服务、Hub、会话同步、智能体可用性与脱敏日志；本阶段无须启动真实
                Hub。
              </p>
            </div>
            <Button size="sm" variant="secondary" onClick={loadDiagnostics}>
              <Icon name="rotate-ccw" size="xs" />
              刷新诊断
            </Button>
          </div>

          <div className={styles.diagGrid}>
            <article className={styles.diagCard}>
              <h3 className={styles.diagCardTitle}>模式与版本</h3>
              <dl className={styles.diagList}>
                <div>
                  <dt>当前模式</dt>
                  <dd className={styles.mono}>{diagnostics?.mode ?? status.mode}</dd>
                </div>
                <div>
                  <dt>应用 / 协议</dt>
                  <dd className={styles.mono}>
                    {diagnostics?.versions.app ?? "0.0.0"} / v
                    {diagnostics?.versions.protocol ?? "—"}
                  </dd>
                </div>
                <div>
                  <dt>Electron / Node</dt>
                  <dd className={styles.mono}>
                    {diagnostics?.versions.electron ?? "未启动"} /{" "}
                    {diagnostics?.versions.node ?? "—"}
                  </dd>
                </div>
                <div>
                  <dt>后台服务版本</dt>
                  <dd className={styles.mono}>{diagnostics?.versions.machine ?? "—"}</dd>
                </div>
              </dl>
            </article>

            <article className={styles.diagCard}>
              <h3 className={styles.diagCardTitle}>窗口与 IPC</h3>
              <dl className={styles.diagList}>
                <div>
                  <dt>窗口与沙盒</dt>
                  <dd className={styles.mono}>
                    {diagnostics?.window.connected
                      ? `在线 ${diagnostics.window.windows} · 沙盒 ${diagnostics.window.sandbox ? "开" : "关"} · 隔离 ${diagnostics.window.contextIsolation ? "开" : "关"}`
                      : "未连接 Electron 窗口"}
                  </dd>
                </div>
                <div>
                  <dt>IPC 通道与来源校验</dt>
                  <dd className={styles.mono}>
                    {diagnostics?.ipc.channels.length ?? 0} 个 · 校验
                    {diagnostics?.ipc.originChecked === false ? "关闭" : "开启"}
                  </dd>
                </div>
                <div>
                  <dt>IPC 调用 / 异常</dt>
                  <dd className={styles.mono}>
                    {diagnostics?.ipc.totalCalls ?? 0} / {diagnostics?.ipc.errorCount ?? 0}
                  </dd>
                </div>
                <div>
                  <dt>最近 IPC 异常</dt>
                  <dd className={styles.mono}>{diagnostics?.ipc.lastError ?? "无"}</dd>
                </div>
              </dl>
            </article>

            <article className={styles.diagCard}>
              <h3 className={styles.diagCardTitle}>独立开发后台服务</h3>
              <dl className={styles.diagList}>
                <div>
                  <dt>实例与智能体模式</dt>
                  <dd className={styles.mono}>
                    {diagnostics?.machine.instance ?? "未连接"}（
                    {diagnostics?.machine.harnessMode === "real"
                      ? "真实智能体"
                      : diagnostics?.machine.harnessMode === "test"
                        ? "测试智能体"
                        : "模拟"}
                    ）
                  </dd>
                </div>
                {diagnostics && diagnostics.instances.length > 1 && (
                  <div>
                    <dt>已附着开发实例</dt>
                    <dd className={styles.mono}>
                      {diagnostics.instances
                        .map(
                          (item) =>
                            `${item.instance ?? item.id}${item.connected ? "（已连接）" : "（未连接）"}`,
                        )
                        .join(" · ")}
                    </dd>
                  </div>
                )}
                <div>
                  <dt>连接与防回退</dt>
                  <dd className={styles.mono}>
                    {diagnostics?.machine.connected ? "已连接" : "未连接"} · 禁止回退日常实例
                  </dd>
                </div>
                <div>
                  <dt>标识 / PID / 归属</dt>
                  <dd className={styles.mono}>
                    {diagnostics?.machine.machineId ?? "—"} / {diagnostics?.machine.pid ?? "—"} /{" "}
                    {diagnostics?.machine.managedBy ?? "—"}
                  </dd>
                </div>
                <div>
                  <dt>发现目录</dt>
                  <dd className={styles.mono}>{diagnostics?.machine.discoveryHome ?? "—"}</dd>
                </div>
                {diagnostics?.machine.lastError && (
                  <div>
                    <dt>最近连接提示</dt>
                    <dd className={styles.mono}>{diagnostics.machine.lastError}</dd>
                  </div>
                )}
              </dl>
            </article>

            <article className={styles.diagCard}>
              <h3 className={styles.diagCardTitle}>Hub 与会话同步</h3>
              <dl className={styles.diagList}>
                <div>
                  <dt>Hub 状态</dt>
                  <dd>
                    {formatHubStatus(diagnostics?.hub.status ?? "unpaired")} ·{" "}
                    {diagnostics?.hub.note ?? "当前联调无须启动真实 Hub"}
                  </dd>
                </div>
                <div>
                  <dt>项目 / 会话数</dt>
                  <dd className={styles.mono}>
                    {diagnostics?.sessionSync.projectCount ?? 0} /{" "}
                    {diagnostics?.sessionSync.sessionCount ?? 0}
                  </dd>
                </div>
                <div>
                  <dt>当前会话 / 状态</dt>
                  <dd className={styles.mono}>
                    {diagnostics?.sessionSync.activeSessionId ?? "—"}（
                    {diagnostics?.sessionSync.detail ?? "idle"} · r
                    {diagnostics?.sessionSync.revision ?? 0}）
                  </dd>
                </div>
                <div>
                  <dt>待审批 / 运行中</dt>
                  <dd className={styles.mono}>
                    {diagnostics?.sessionSync.pendingRequests ?? 0} /{" "}
                    {diagnostics?.sessionSync.turnActive ? "是" : "否"}
                  </dd>
                </div>
              </dl>
            </article>
          </div>

          <div className={styles.diagSubgrid}>
            <article className={styles.diagCard}>
              <h3 className={styles.diagCardTitle}>智能体可用性</h3>
              {diagnostics && diagnostics.harnesses.length > 0 ? (
                <ul className={styles.harnessList}>
                  {diagnostics.harnesses.map((item) => (
                    <li key={item.id} className={styles.harnessRow}>
                      <span className={styles.harnessName}>{item.name}</span>
                      <span className={styles.harnessBadge} data-available={item.available}>
                        {item.available ? "可用" : "不可用"}
                      </span>
                      <span className={styles.mono}>
                        {item.available
                          ? item.models.join(", ") || `${item.modelCount} 个模型`
                          : (item.unavailableReason ?? "未检测到")}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className={styles.cardDesc}>
                  尚未收到智能体探测结果（启动 Electron 联调窗口并连接开发后台服务后实时显示）。
                </p>
              )}
            </article>

            <article className={styles.diagCard}>
              <h3 className={styles.diagCardTitle}>脱敏日志</h3>
              <div className={styles.logBox} data-testid="diagnostics-logs">
                {diagnostics && diagnostics.logs.length > 0 ? (
                  diagnostics.logs.map((entry) => (
                    <div
                      key={`${entry.timestamp}-${entry.level}-${entry.source}-${entry.message}`}
                      className={styles.logLine}
                    >
                      <span className={styles.logMeta}>
                        {formatTime(entry.timestamp)} [{entry.source}]
                      </span>{" "}
                      <span>{entry.message}</span>
                    </div>
                  ))
                ) : (
                  <div className={styles.logEmpty}>暂无日志事件。</div>
                )}
              </div>
            </article>
          </div>
        </section>

        <p className={styles.note}>
          提示：可通过 <code>pnpm dev:desktop -- --scenario=approval --theme=dark</code>{" "}
          体验双端模拟；通过 <code>pnpm dev:machine</code> + <code>pnpm dev:connect</code>{" "}
          连接独立外部 CLI 开发后台服务（默认测试智能体；传 <code>-- --harness=real</code>{" "}
          显式亲验真实智能体），或运行 <code>pnpm dev:reset</code> 单独重置当前开发实例。
        </p>
      </div>
    </DesignProvider>
  );
}

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(<DevHomePage />);
}
