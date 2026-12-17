import {
  Button,
  CopyButton,
  detectSystemScrollbarMode,
  HoverTip,
  Icon,
  type ScrollbarMode,
  StatusBanner,
  TooltipGroup,
  type TooltipTimingEvent,
} from "@koto/design";
import { useEffect, useRef, useState } from "react";
import styles from "./design-system.module.css";
import type { ToastCallback } from "./types.ts";

interface LiveAuditSnapshot {
  viewport: string;
  theme: string;
  reducedMotionAttr: string;
  scrollbarPreference: string;
  scrollbarAttr: string;
  detectedSystemScrollbar: "overlay" | "always";
  motionFast: string;
  motionNormal: string;
  pressScale: string;
  layerScale: string;
  uiFont: string;
  msgFont: string;
  bgCanvas: string;
  fillPrimary: string;
}

const MOTION_SPEC_ROWS = [
  {
    behavior: "普通图标提示（首次悬停）",
    waitDelay: "400 ms",
    duration: "100 ms（淡入淡出）",
    reduced: "等待保留 400 ms / 淡入 0.01 ms",
    source: "规格 130 §7 · 附录 C",
  },
  {
    behavior: "同组连续移动提示",
    waitDelay: "0 ms",
    duration: "100 ms（即时接替）",
    reduced: "等待 0 ms / 淡入 0.01 ms",
    source: "规格 130 §7",
  },
  {
    behavior: "信息预览卡片",
    waitDelay: "250 ms",
    duration: "100 ms（淡入淡出）",
    reduced: "等待保留 250 ms / 淡入 0.01 ms",
    source: "规格 130 §7 · Build popover-trigger 250ms",
  },
  {
    behavior: "提示与预览关闭延迟",
    waitDelay: "100 ms",
    duration: "100 ms（淡出）",
    reduced: "等待保留 100 ms / 淡出 0.01 ms",
    source: "规格 130 §7 · 附录 C",
  },
  {
    behavior: "悬停与按压颜色 / 微缩",
    waitDelay: "0 ms",
    duration: "100 ms（按压缩放 0.98）",
    reduced: "0.01 ms / 按压缩放 1",
    source: "规格 130 §7 · 附录 C",
  },
  {
    behavior: "菜单轻移 / 弹窗轻缩放 / 折叠",
    waitDelay: "0 ms",
    duration: "150 ms（位移 ±2px / 缩放 0.98→1）",
    reduced: "0.01 ms / 位移 0px / 缩放 1",
    source: "Koto 已确认偏离（Build 变量为 100ms）",
  },
  {
    behavior: "工作台开合 / 拖动调整",
    waitDelay: "0 ms",
    duration: "200 ms / 0 ms（即时）",
    reduced: "0.01 ms / 0 ms",
    source: "规格 130 §7",
  },
  {
    behavior: "复制原位对勾反馈",
    waitDelay: "0 ms",
    duration: "保持 2000 ms 后恢复",
    reduced: "保持 2000 ms，图标即时切换",
    source: "规格 130 §7 · 共享令牌",
  },
] as const;

const SCROLL_ITEMS = Array.from({ length: 18 }, (_, index) => ({
  id: index + 1,
  title: `会话记录 #${String(index + 1).padStart(2, "0")}`,
  detail: index % 3 === 0 ? "进行中" : index % 3 === 1 ? "需要关注" : "已完成",
}));

export function MotionFeedbackSection({
  theme,
  uiSize,
  messageSize,
  reducedMotion,
  scrollbarMode,
  onToast,
}: {
  theme: "light" | "dark";
  uiSize: number;
  messageSize: number;
  reducedMotion: "user" | "always" | "never";
  scrollbarMode: ScrollbarMode;
  onToast: ToastCallback;
}) {
  const eventSeq = useRef(1);
  const [timingEvents, setTimingEvents] = useState<Array<{ id: number; text: string }>>([
    {
      id: 0,
      text: "等待触发：悬停下方同组图标按钮或信息预览触发器，记录分离的等待延迟与过渡时长。",
    },
  ]);
  const [isOffline, setIsOffline] = useState(true);
  const [archivedCount, setArchivedCount] = useState(0);
  const [audit, setAudit] = useState<LiveAuditSnapshot | null>(null);

  const recordTiming = (event: TooltipTimingEvent) => {
    const action = event.kind === "open" ? "显示" : "关闭";
    const text = `${event.label ?? "提示"} · ${action}（来源:${event.source}）｜等待延迟=${event.waitDelayMs}ms ｜动画过渡=${event.fadeDurationMs}ms`;
    const id = eventSeq.current++;
    setTimingEvents((prev) => [{ id, text }, ...prev].slice(0, 6));
  };

  const auditKey = `${theme}:${uiSize}:${messageSize}:${reducedMotion}:${scrollbarMode}`;

  useEffect(() => {
    if (!auditKey) return;
    const update = () => {
      const root = document.documentElement;
      const cs = getComputedStyle(root);
      setAudit({
        viewport: `${window.innerWidth}×${window.innerHeight}`,
        theme: root.dataset.theme ?? theme,
        reducedMotionAttr: root.dataset.reducedMotion ?? "system",
        scrollbarPreference: root.dataset.scrollbarPreference ?? scrollbarMode,
        scrollbarAttr: root.dataset.scrollbar ?? "overlay",
        detectedSystemScrollbar: detectSystemScrollbarMode(),
        motionFast: cs.getPropertyValue("--koto-motion-fast").trim(),
        motionNormal: cs.getPropertyValue("--koto-motion-normal").trim(),
        pressScale: cs.getPropertyValue("--koto-press-scale").trim(),
        layerScale: cs.getPropertyValue("--koto-layer-scale").trim(),
        uiFont: `${cs.getPropertyValue("--koto-ui-font-size").trim()} / ${cs.getPropertyValue("--koto-ui-line-height").trim()}`,
        msgFont: `${cs.getPropertyValue("--koto-msg-font-size").trim()} / 助理 ${cs.getPropertyValue("--koto-assistant-line-height").trim()} · 编码 ${cs.getPropertyValue("--koto-coding-line-height").trim()}`,
        bgCanvas: cs.getPropertyValue("--koto-bg-canvas").trim(),
        fillPrimary: cs.getPropertyValue("--koto-fill-primary").trim(),
      });
    };
    const raf = requestAnimationFrame(update);
    window.addEventListener("resize", update);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", update);
    };
  }, [auditKey, theme, scrollbarMode]);

  return (
    <section id="motion-feedback" className={styles.section} aria-labelledby="motion-heading">
      <div className={styles.sectionHeader}>
        <div>
          <h2 id="motion-heading" className={styles.sectionTitle}>
            四、提示分组、反馈模式、滚动条与动效校准
          </h2>
          <p className={styles.sectionDesc}>
            分别验证等待延迟与动画过渡时长、原位复制对勾、轻提示撤销、持续离线状态、浮现与常显滚动条以及减少动态效果。
          </p>
        </div>
        <span className={styles.badge}>
          当前动效：
          {reducedMotion === "always"
            ? "已强制减少动画"
            : reducedMotion === "never"
              ? "完整动效"
              : "跟随系统"}
        </span>
      </div>

      <div className={styles.gridWide}>
        {/* TooltipGroup + Info Preview */}
        <div className={styles.card}>
          <h3 className={styles.cardTitle}>提示分组与等待/过渡时间分离</h3>
          <p className={styles.cardMeta}>
            首次悬停同组图标等待 400ms；同组内连续移至相邻图标等待 0ms；移出延迟 100ms
            关闭；信息预览等待 250ms。淡入淡出固定 100ms。
          </p>

          <div className={styles.row}>
            <TooltipGroup>
              <HoverTip
                content="新建会话（400ms 首次 / 0ms 连续）"
                label="新建会话"
                onTimingEvent={recordTiming}
              >
                <Button
                  shape="square"
                  variant="secondary"
                  aria-label="新建会话"
                  data-testid="tip-group-1"
                >
                  <Icon name="square-pen" size="base" />
                </Button>
              </HoverTip>
              <HoverTip
                content="搜索会话（同组连续 0ms）"
                label="搜索会话"
                onTimingEvent={recordTiming}
              >
                <Button
                  shape="square"
                  variant="secondary"
                  aria-label="搜索会话"
                  data-testid="tip-group-2"
                >
                  <Icon name="search" size="base" />
                </Button>
              </HoverTip>
              <HoverTip
                content="切换工作台（同组连续 0ms）"
                label="切换工作台"
                onTimingEvent={recordTiming}
              >
                <Button
                  shape="square"
                  variant="secondary"
                  aria-label="切换工作台"
                  data-testid="tip-group-3"
                >
                  <Icon name="panel-right" size="base" />
                </Button>
              </HoverTip>
            </TooltipGroup>

            <HoverTip
              kind="preview"
              label="信息预览"
              onTimingEvent={recordTiming}
              content={
                <div className={styles.stack}>
                  <strong>会话详情预览（250ms）</strong>
                  <span className={styles.cardMeta}>
                    项目：Koto · 2 个未提交文件 · 最近更新于刚刚
                  </span>
                </div>
              }
            >
              <Button variant="ghost" data-testid="tip-preview-trigger">
                <Icon name="info" size="sm" />
                <span>悬停查看信息预览</span>
              </Button>
            </HoverTip>
          </div>

          <ul className={styles.timingLog} aria-label="提示时间分离记录" data-testid="timing-log">
            {timingEvents.map((entry) => (
              <li key={entry.id}>{entry.text}</li>
            ))}
          </ul>
        </div>

        {/* Feedback patterns: Copy checkmark, Undo toast, Persistent offline banner */}
        <div className={styles.card}>
          <h3 className={styles.cardTitle}>反馈分级（原位对勾 / 轻提示撤销 / 持续状态）</h3>
          <p className={styles.cardMeta}>
            复制采用原位对勾保持 2000ms；可撤销动作附带撤销入口；持续异常保留状态横幅而不自动消失。
          </p>

          <div className={styles.row}>
            <CopyButton
              text="pnpm preview:design-system"
              label="复制预览命令"
              copiedLabel="已复制（2s）"
              onCopy={() =>
                onToast({
                  message: "已复制到剪贴板",
                  detail: "pnpm preview:design-system",
                })
              }
            />
            <CopyButton
              text="docs/design/koto-design-system-131-report.md"
              label="仅图标复制"
              copiedLabel="已复制"
              iconOnly
            />
            <Button
              variant="secondary"
              data-testid="btn-trigger-undo"
              onClick={() => {
                setArchivedCount((c) => c + 1);
                onToast({
                  message: "已将「排查快捷键冲突」标记完成",
                  detail: "点击右侧撤销可立即恢复活跃状态",
                  onUndo: () => setArchivedCount((c) => Math.max(0, c - 1)),
                });
              }}
            >
              标记完成（可撤销）
            </Button>
            <span className={styles.badge} data-testid="archived-count">
              已完成计数：{archivedCount}
            </span>
          </div>

          {isOffline ? (
            <StatusBanner
              tone="offline"
              title="连接已断开（持续状态提示）"
              description="当前与本机后台服务的连接暂时中断，离线状态将持续保留直至恢复。"
              actionLabel="模拟重连"
              onAction={() => {
                setIsOffline(false);
                onToast({ message: "已恢复连接" });
              }}
            />
          ) : (
            <StatusBanner
              tone="online"
              title="连接已恢复正常"
              description="所有本地模拟状态已同步，可随时再次切换为离线状态进行复测。"
              actionLabel="模拟断连"
              onAction={() => setIsOffline(true)}
            />
          )}
        </div>
      </div>

      {/* Scrollbars Showcase */}
      <div className={styles.card}>
        <div className={styles.rowBetween}>
          <div>
            <h3 className={styles.cardTitle}>
              滚动条行为（浮现加粗 vs 系统常显）{" "}
              <span className={`${styles.badge} ${styles.badgeAligned}`}>
                已对照 Build 3.35.4 校准
              </span>
            </h3>
            <p className={styles.cardMeta}>
              浮现模式静息隐藏、悬停显现并加粗（6px→8px，对齐 Build 3.35.4 8px
              滚动槽）；始终显示保留 12px 轨道槽位；默认跟随系统偏好自动探测。
            </p>
          </div>
          <span className={styles.mono} data-testid="scrollbar-mode-badge">
            偏好：
            {scrollbarMode === "system"
              ? "跟随系统"
              : scrollbarMode === "always"
                ? "始终显示"
                : "浮现"}{" "}
            · 系统探测：{audit?.detectedSystemScrollbar === "always" ? "常显" : "浮现"} · 实际生效：
            {audit?.scrollbarAttr === "always" ? "始终显示" : "浮现加粗"}
          </span>
        </div>

        <div className={styles.grid}>
          <div className={styles.stack}>
            <span className={styles.fieldLabel}>
              跟随顶部设置（preference={audit?.scrollbarPreference ?? scrollbarMode} →
              data-scrollbar={audit?.scrollbarAttr ?? "overlay"}）
            </span>
            <section
              className={`${styles.scrollDemoBox} koto-scroll-area`}
              data-testid="global-scroll-box"
              aria-label="跟随全局设置的滚动区域"
            >
              {SCROLL_ITEMS.map((item) => (
                <div key={item.id} className={styles.scrollRow}>
                  <span>{item.title}</span>
                  <span className={styles.cardMeta}>{item.detail}</span>
                </div>
              ))}
            </section>
          </div>

          <div className={styles.stack}>
            <span className={styles.fieldLabel}>固定常显对照（data-scrollbar=always）</span>
            <section
              className={`${styles.scrollDemoBox} koto-scroll-area`}
              data-scrollbar="always"
              data-testid="always-scroll-box"
              aria-label="常显滚动条对照区域"
            >
              {SCROLL_ITEMS.map((item) => (
                <div key={item.id} className={styles.scrollRow}>
                  <span>{item.title}</span>
                  <span className={styles.cardMeta}>{item.detail}</span>
                </div>
              ))}
            </section>
          </div>
        </div>
      </div>

      {/* Motion Timing Spec & Live Computed Calibration Table */}
      <div className={styles.gridWide}>
        <div className={styles.card}>
          <h3 className={styles.cardTitle}>动效与延迟分离规范表</h3>
          <div className={`${styles.tableWrap} koto-scroll-area`}>
            <table className={styles.table} aria-label="动效延迟与过渡时长规范">
              <thead>
                <tr>
                  <th>交互行为</th>
                  <th>等待延迟</th>
                  <th>动画过渡</th>
                  <th>减少动态效果</th>
                  <th>依据</th>
                </tr>
              </thead>
              <tbody>
                {MOTION_SPEC_ROWS.map((row) => (
                  <tr key={row.behavior}>
                    <td>{row.behavior}</td>
                    <td className={styles.mono}>{row.waitDelay}</td>
                    <td className={styles.mono}>{row.duration}</td>
                    <td>{row.reduced}</td>
                    <td>{row.source}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className={styles.card}>
          <h3 className={styles.cardTitle}>实时计算样式自检（当前主题 / 视口 / 动效）</h3>
          {audit && (
            <div className={`${styles.tableWrap} koto-scroll-area`}>
              <table className={styles.table} data-testid="live-audit-table">
                <thead>
                  <tr>
                    <th>检测项</th>
                    <th>实时计算值</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td>视口尺寸 / 外观主题</td>
                    <td className={styles.mono}>
                      {audit.viewport} · {audit.theme}
                    </td>
                  </tr>
                  <tr>
                    <td>减少动态效果 / 滚动条属性</td>
                    <td className={styles.mono}>
                      motion={audit.reducedMotionAttr} · pref={audit.scrollbarPreference} ·
                      resolved={audit.scrollbarAttr}（OS:{audit.detectedSystemScrollbar}）
                    </td>
                  </tr>
                  <tr>
                    <td>快过渡 / 菜单弹窗过渡</td>
                    <td className={styles.mono}>
                      fast={audit.motionFast} · normal={audit.motionNormal}
                    </td>
                  </tr>
                  <tr>
                    <td>按压缩放 / 浮层缩放</td>
                    <td className={styles.mono}>
                      press={audit.pressScale} · layer={audit.layerScale}
                    </td>
                  </tr>
                  <tr>
                    <td>界面字号与行高</td>
                    <td className={styles.mono}>{audit.uiFont}</td>
                  </tr>
                  <tr>
                    <td>消息字号与双态行高</td>
                    <td className={styles.mono}>{audit.msgFont}</td>
                  </tr>
                  <tr>
                    <td>画布底色 / 高对比主按钮</td>
                    <td className={styles.mono}>
                      {audit.bgCanvas} / {audit.fillPrimary}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
