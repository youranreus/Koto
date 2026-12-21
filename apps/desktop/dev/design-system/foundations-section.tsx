import { ICON_NAMES, Icon, type IconName, SearchInput, SegmentedControl } from "@koto/design";
import { useEffect, useMemo, useRef, useState } from "react";
import rawTokens from "../../../../packages/design-tokens/tokens.json" with { type: "json" };
import { copyFailure, copyText } from "../../src/clipboard.ts";
import { useCopyFeedback } from "../../src/use-copy-feedback.ts";
import styles from "./design-system.module.css";

interface ColorAuditRow {
  label: string;
  cssVar: string;
  light: string;
  dark: string;
  reference: string;
  status: "aligned" | "diff" | "pending";
  note: string;
}

const COLOR_AUDIT_ROWS: readonly ColorAuditRow[] = [
  {
    label: "侧栏背景",
    cssVar: "--koto-bg-sidebar",
    light: rawTokens.colors.surfaces.sidebar.light,
    dark: rawTokens.colors.surfaces.sidebar.dark,
    reference: "Bot 1.12.1 #F5F5F5 / #0E0E0E；Build 3.35.4 暗色 #101010",
    status: "diff",
    note: "暗色 Koto #0E0E0E 对齐 Bot，较 Build 3.35.4 #101010 深 2 阶（沿用共享令牌）",
  },
  {
    label: "主画布背景",
    cssVar: "--koto-bg-canvas",
    light: rawTokens.colors.surfaces.canvas.light,
    dark: rawTokens.colors.surfaces.canvas.dark,
    reference: "Build 3.35.4 / Bot 1.12.1: #FCFCFC / #141414",
    status: "diff",
    note: "暗色画布 Koto #121212 vs Build 3.35.4 #141414（沿用共享令牌）",
  },
  {
    label: "内嵌面板 / 编辑器",
    cssVar: "--koto-bg-pane",
    light: rawTokens.colors.surfaces.pane.light,
    dark: rawTokens.colors.surfaces.pane.dark,
    reference: "Build 3.35.4: #FFFFFF / #191919",
    status: "diff",
    note: "暗色面板 Koto #161616 vs Build 3.35.4 #191919（沿用共享令牌）",
  },
  {
    label: "浮起卡片 / 菜单表面",
    cssVar: "--koto-bg-elevated",
    light: rawTokens.colors.surfaces.elevated.light,
    dark: rawTokens.colors.surfaces.elevated.dark,
    reference: "Bot 1.12.1 #FFFFFF / #1F1F1F；Build 3.35.4 暗色 #191919",
    status: "diff",
    note: "暗色 Koto #1F1F1F 对齐 Bot 保持 Z 轴单调提亮（Build 3.35.4 复用 #191919）",
  },
  {
    label: "工作台底面 / 选中",
    cssVar: "--koto-bg-workbench",
    light: `${rawTokens.colors.surfaces.workbench.light} / ${rawTokens.colors.surfaces.workbenchSelected.light}`,
    dark: `${rawTokens.colors.surfaces.workbench.dark} / ${rawTokens.colors.surfaces.workbenchSelected.dark}`,
    reference: "Koto 纯中性单调阶梯",
    status: "aligned",
    note: "满足零色相偏置 R=G=B",
  },
  {
    label: "高对比主按钮底色",
    cssVar: "--koto-fill-primary",
    light: rawTokens.colors.fills.primary.light,
    dark: rawTokens.colors.fills.primary.dark,
    reference: "Koto 规格确认黑白高对比主按钮",
    status: "aligned",
    note: "浅色黑底白字 / 深色白底黑字",
  },
  {
    label: "柔和次级填充",
    cssVar: "--koto-fill-secondary",
    light: rawTokens.colors.fills.secondary.light,
    dark: rawTokens.colors.fills.secondary.dark,
    reference: "中性 6% / 4% 柔和底色",
    status: "aligned",
    note: "次级按钮与控件柔和底色",
  },
  {
    label: "主文字 / 次文字",
    cssVar: "--koto-text-primary",
    light: `${rawTokens.colors.text.primary.light} / ${rawTokens.colors.text.secondary.light}`,
    dark: `${rawTokens.colors.text.primary.dark} / ${rawTokens.colors.text.secondary.dark}`,
    reference: "Build 次字 74% / 弱字 62% / 四级 36%",
    status: "diff",
    note: "Koto 共享令牌 68%/56%/40%（浅）与 66%/54%/38%（深）",
  },
  {
    label: "1px 半透明细边（强/中/弱）",
    cssVar: "--koto-border-secondary",
    light: `${rawTokens.colors.borders.primary.light} / ${rawTokens.colors.borders.secondary.light} / ${rawTokens.colors.borders.tertiary.light}`,
    dark: `${rawTokens.colors.borders.primary.dark} / ${rawTokens.colors.borders.secondary.dark} / ${rawTokens.colors.borders.tertiary.dark}`,
    reference: "Koto 统一 1px 细边",
    status: "aligned",
    note: "输入与下拉聚焦采用中性加亮细边（--koto-text-quaternary），键盘焦环采用 --koto-border-focus",
  },
  {
    label: "暗色发光外环",
    cssVar: "--koto-elevation-ring",
    light: rawTokens.colors.elevation.ring.light,
    dark: rawTokens.colors.elevation.ring.dark,
    reference: "浮层三层阴影 + 暗色 12% 细环",
    status: "aligned",
    note: "避免深色主题下浮层轮廓丢失",
  },
  {
    label: "主强调蓝 / 危险红",
    cssVar: "--koto-accent-fill",
    light: `${rawTokens.colors.accent.fill.light} / ${rawTokens.colors.status.danger.light}`,
    dark: `${rawTokens.colors.accent.fill.dark} / ${rawTokens.colors.status.danger.dark}`,
    reference: "Build 链接蓝 #085AB2/#8FBFFF",
    status: "diff",
    note: "沿用 Koto 共享强调蓝 #1680F3/#116DD2 与危险红",
  },
];

const SPACING_TOKENS = [
  { name: "xxs", cssVar: "--koto-spacing-xxs", px: rawTokens.spacing.xxs },
  { name: "xs", cssVar: "--koto-spacing-xs", px: rawTokens.spacing.xs },
  { name: "sm", cssVar: "--koto-spacing-sm", px: rawTokens.spacing.sm },
  { name: "md", cssVar: "--koto-spacing-md", px: rawTokens.spacing.md },
  { name: "lg", cssVar: "--koto-spacing-lg", px: rawTokens.spacing.lg },
  { name: "xl", cssVar: "--koto-spacing-xl", px: rawTokens.spacing.xl },
  { name: "xxl", cssVar: "--koto-spacing-xxl", px: rawTokens.spacing.xxl },
] as const;

const RADIUS_TOKENS = [
  { name: "xs", cssVar: "--koto-radius-xs", px: rawTokens.radius.xs },
  { name: "sm", cssVar: "--koto-radius-sm", px: rawTokens.radius.sm },
  { name: "md", cssVar: "--koto-radius-md", px: rawTokens.radius.md },
  { name: "base", cssVar: "--koto-radius-base", px: rawTokens.radius.base },
  { name: "menuRow", cssVar: "--koto-radius-menu-row", px: rawTokens.radius.menuRow },
  { name: "lg", cssVar: "--koto-radius-lg", px: rawTokens.radius.lg },
  { name: "xxl", cssVar: "--koto-radius-xxl", px: rawTokens.radius.xxl },
  { name: "bubble", cssVar: "--koto-radius-bubble", px: rawTokens.radius.bubble },
  { name: "modal", cssVar: "--koto-radius-modal", px: rawTokens.radius.modal },
  { name: "composer", cssVar: "--koto-radius-composer", px: rawTokens.radius.composer },
  { name: "full", cssVar: "--koto-radius-full", px: rawTokens.radius.full },
] as const;

type IconSizeKey = "xs" | "sm" | "base" | "lg" | "xl" | "hero";

export function FoundationsSection({
  theme,
  uiSize,
  messageSize,
  codeSize,
  lineHeightMode,
  unifiedLineHeight,
  onNotify,
}: {
  theme: "light" | "dark";
  uiSize: number;
  messageSize: number;
  codeSize: number;
  lineHeightMode: "auto" | "unified";
  unifiedLineHeight: number;
  onNotify: (message: string) => void;
}) {
  const [iconQuery, setIconQuery] = useState("");
  const [iconSize, setIconSize] = useState<IconSizeKey>("base");
  const [computedColors, setComputedColors] = useState<Record<string, string>>({});
  const [measuredType, setMeasuredType] = useState<Record<string, string>>({});

  const uiRef = useRef<HTMLDivElement>(null);
  const assistantRef = useRef<HTMLDivElement>(null);
  const codingRef = useRef<HTMLDivElement>(null);
  const h1Ref = useRef<HTMLHeadingElement>(null);
  const h2Ref = useRef<HTMLHeadingElement>(null);
  const h3Ref = useRef<HTMLHeadingElement>(null);
  const codeRef = useRef<HTMLPreElement>(null);

  const measureKey = `${theme}:${uiSize}:${messageSize}:${codeSize}:${lineHeightMode}:${unifiedLineHeight}`;

  useEffect(() => {
    if (!measureKey) return;
    const raf = requestAnimationFrame(() => {
      const rootStyle = getComputedStyle(document.documentElement);
      const nextColors: Record<string, string> = {};
      for (const row of COLOR_AUDIT_ROWS) {
        nextColors[row.cssVar] = rootStyle.getPropertyValue(row.cssVar).trim();
      }
      nextColors["--koto-bg-workbench-selected"] = rootStyle
        .getPropertyValue("--koto-bg-workbench-selected")
        .trim();
      setComputedColors(nextColors);

      const measure = (el: HTMLElement | null) => {
        if (!el) return "—";
        const cs = getComputedStyle(el);
        return `${cs.fontSize} / ${cs.lineHeight}`;
      };
      setMeasuredType({
        ui: measure(uiRef.current),
        assistant: measure(assistantRef.current),
        coding: measure(codingRef.current),
        h1: measure(h1Ref.current),
        h2: measure(h2Ref.current),
        h3: measure(h3Ref.current),
        code: measure(codeRef.current),
      });
    });
    return () => cancelAnimationFrame(raf);
  }, [measureKey]);

  const filteredIcons = useMemo(() => {
    const q = iconQuery.trim().toLowerCase();
    if (!q) return ICON_NAMES;
    return ICON_NAMES.filter((name) => name.toLowerCase().includes(q));
  }, [iconQuery]);

  const [copied, confirmCopy] = useCopyFeedback();
  const copyIconName = (name: IconName) => {
    void confirmCopy(name, () => copyText(name)).then((ok) =>
      onNotify(ok ? `已复制图标名称：${name}` : copyFailure),
    );
  };

  return (
    <section id="foundations" className={styles.section} aria-labelledby="foundations-heading">
      <div className={styles.sectionHeader}>
        <div>
          <h2 id="foundations-heading" className={styles.sectionTitle}>
            一、基础视觉规范（色阶、字阶、几何与图标）
          </h2>
          <p className={styles.sectionDesc}>
            沿用共享语义令牌（packages/design-tokens/tokens.json），实时呈现当前主题与字号下的计算结果，并与
            Grok Build 3.35.4 及 Grok Bot 1.12.1 实测值逐项对照。
          </p>
        </div>
        <span className={styles.badge}>
          当前外观：{theme === "dark" ? "深色" : "浅色"} · 细边 {rawTokens.stroke.hairline}px
        </span>
      </div>

      {/* Neutral Surface Swatches */}
      <div className={styles.card}>
        <div className={styles.rowBetween}>
          <h3 className={styles.cardTitle}>中性表面阶梯与令牌映射</h3>
          <span className={styles.cardMeta}>
            暗色 Z 轴严格单调提亮：侧栏 → 画布 → 面板 → 浮起层
          </span>
        </div>
        <div className={styles.swatchGrid}>
          {[
            { name: "侧栏", cssVar: "--koto-bg-sidebar" },
            { name: "主画布", cssVar: "--koto-bg-canvas" },
            { name: "内嵌面板", cssVar: "--koto-bg-pane" },
            { name: "浮起卡片", cssVar: "--koto-bg-elevated" },
            { name: "工作台选中", cssVar: "--koto-bg-workbench-selected" },
            { name: "主按钮底色", cssVar: "--koto-fill-primary" },
          ].map((item) => (
            <div key={item.cssVar} className={styles.swatchCard}>
              <div className={styles.swatchPreview} style={{ background: `var(${item.cssVar})` }} />
              <div className={styles.swatchInfo}>
                <span className={styles.swatchName}>{item.name}</span>
                <span className={styles.mono}>{item.cssVar}</span>
                <span className={styles.mono}>{computedColors[item.cssVar] || "读取中"}</span>
              </div>
            </div>
          ))}
        </div>

        <div className={`${styles.tableWrap} koto-scroll-area`}>
          <table className={styles.table} aria-label="浅深主题令牌映射与校准表">
            <thead>
              <tr>
                <th>语义层级</th>
                <th>CSS 令牌</th>
                <th>浅色实值</th>
                <th>深色实值</th>
                <th>参考对比与校准状态</th>
              </tr>
            </thead>
            <tbody>
              {COLOR_AUDIT_ROWS.map((row) => (
                <tr key={row.cssVar}>
                  <td>
                    <span
                      className={styles.colorChip}
                      style={{ background: `var(${row.cssVar})` }}
                    />
                    {row.label}
                  </td>
                  <td className={styles.mono}>{row.cssVar}</td>
                  <td className={styles.mono}>{row.light}</td>
                  <td className={styles.mono}>{row.dark}</td>
                  <td>
                    <div className={styles.row}>
                      <span
                        className={`${styles.badge} ${
                          row.status === "pending"
                            ? styles.badgePending
                            : row.status === "diff"
                              ? styles.badgeDiff
                              : styles.badgeOk
                        }`}
                      >
                        {row.status === "pending"
                          ? "待校准"
                          : row.status === "diff"
                            ? "已知差异"
                            : "已对齐"}
                      </span>
                      <span>
                        {row.note}（{row.reference}）
                      </span>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Typography Scale */}
      <div className={styles.gridWide}>
        <div className={styles.card}>
          <div className={styles.rowBetween}>
            <h3 className={styles.cardTitle}>字阶与行高联动预览</h3>
            <span className={styles.badge}>
              {lineHeightMode === "unified"
                ? `手动统一行高 ${unifiedLineHeight}px`
                : "默认联动行高"}
            </span>
          </div>

          <div className={styles.cardSubtle}>
            <div className={styles.rowBetween}>
              <span className={styles.fieldLabel}>界面正文（默认 13 / 18 px）</span>
              <span className={styles.mono} data-testid="measured-ui-type">
                {measuredType.ui ?? "—"}
              </span>
            </div>
            <div ref={uiRef} className={styles.specimenUi}>
              在多台设备间切换会话时，调大界面字号后按钮、输入与菜单行高应联动增长，确保中文无裁切。
            </div>
          </div>

          <div className={styles.cardSubtle}>
            <div className={styles.rowBetween}>
              <span className={styles.fieldLabel}>助理正文气泡（默认 15 / 22 px）</span>
              <span className={styles.mono} data-testid="measured-assistant-type">
                {measuredType.assistant ?? "—"}
              </span>
            </div>
            <div ref={assistantRef} className={styles.specimenAssistant}>
              已为你整理今天的发布检查清单。需要我现在在公司电脑的项目里核对改动吗？
            </div>
          </div>

          <div className={styles.cardSubtle}>
            <div className={styles.rowBetween}>
              <span className={styles.fieldLabel}>编码正文轨道（默认 15 / 24 px）</span>
              <span className={styles.mono} data-testid="measured-coding-type">
                {measuredType.coding ?? "—"}
              </span>
            </div>
            <div ref={codingRef} className={styles.specimenCoding}>
              已完成三处状态边界检查：窗口缩至最小尺寸后仍可返回会话、关闭浮层并继续输入，无横向溢出。
            </div>
          </div>
        </div>

        <div className={styles.card}>
          <div className={styles.rowBetween}>
            <h3 className={styles.cardTitle}>标题层级与等宽代码比例</h3>
            <span className={styles.mono}>消息字号 {messageSize}px</span>
          </div>
          <div className={styles.stack}>
            <div className={styles.rowBetween}>
              <h4 ref={h1Ref} className={styles.specimenH1}>
                一级标题 · 文档结构总览
              </h4>
              <span className={styles.mono} data-testid="measured-h1-type">
                {measuredType.h1 ?? "—"}
              </span>
            </div>
            <div className={styles.rowBetween}>
              <h5 ref={h2Ref} className={styles.specimenH2}>
                二级标题 · 组件与状态矩阵
              </h5>
              <span className={styles.mono} data-testid="measured-h2-type">
                {measuredType.h2 ?? "—"}
              </span>
            </div>
            <div className={styles.rowBetween}>
              <h6 ref={h3Ref} className={styles.specimenH3}>
                三级标题 · 键盘与焦点恢复
              </h6>
              <span className={styles.mono} data-testid="measured-h3-type">
                {measuredType.h3 ?? "—"}
              </span>
            </div>
          </div>
          <div className={styles.cardSubtle}>
            <div className={styles.rowBetween}>
              <span className={styles.fieldLabel}>代码块（默认 12 / 20 px，范围 10–22 px）</span>
              <span className={styles.mono} data-testid="measured-code-type">
                {measuredType.code ?? "—"}
              </span>
            </div>
            <pre ref={codeRef} className={styles.specimenCode}>
              {`// 等宽代码当前 ${codeSize}px（范围 10–22px）\nconst layout = { minWindow: "440×400", hairline: "1px", stroke: 2 };`}
            </pre>
          </div>
          <p className={styles.cardMeta}>
            调节范围注记：代码字号 10–22px（对照 Build 3.35.4 设置项范围）；界面字号
            12–16px、消息字号 12–22px{" "}
            <span className={`${styles.badge} ${styles.badgeOk}`}>已校准</span>。
          </p>
        </div>
      </div>

      {/* Spacing, Radii, Hairline Borders, Elevation */}
      <div className={styles.grid}>
        <div className={styles.card}>
          <h3 className={styles.cardTitle}>间距标尺（CSS px）</h3>
          <div className={styles.stack}>
            {SPACING_TOKENS.map((s) => (
              <div key={s.name} className={styles.row}>
                <span className={styles.mono} style={{ width: 44 }}>
                  {s.name}
                </span>
                <div className={styles.spaceBar} style={{ width: `var(${s.cssVar})` }} />
                <span className={styles.mono}>{s.px}px</span>
              </div>
            ))}
          </div>
        </div>

        <div className={styles.card}>
          <h3 className={styles.cardTitle}>圆角阶梯与同心几何</h3>
          <div className={styles.row}>
            {RADIUS_TOKENS.map((r) => (
              <div
                key={r.name}
                className={styles.radiusBox}
                style={{ borderRadius: `var(${r.cssVar})` }}
                title={`${r.cssVar}: ${r.px}px`}
              >
                {r.px === 9999 ? "full" : `${r.px}`}
              </div>
            ))}
          </div>
          <div className={styles.concentricOuter}>
            <div className={styles.concentricInner}>
              同心圆角校验：外层 16px − 内距 6px = 菜单行 10px
            </div>
          </div>
        </div>

        <div className={styles.card}>
          <h3 className={styles.cardTitle}>1px 细边与三层浮起阴影</h3>
          <div className={styles.stack}>
            <div className={`${styles.elevationSample} ${styles.elevationInline}`}>
              <span>行内浮起（Tooltip / 胶囊）</span>
              <span className={styles.mono}>inline-ambient + key + ring</span>
            </div>
            <div className={`${styles.elevationSample} ${styles.elevationPopover}`}>
              <span>菜单与信息浮层（Popover / Menu）</span>
              <span className={styles.mono}>popover-ambient + key + ring</span>
            </div>
            <div className={`${styles.elevationSample} ${styles.elevationModal}`}>
              <span>居中模态窗口（Dialog / AlertDialog）</span>
              <span className={styles.mono}>modal-ambient + key + ring</span>
            </div>
          </div>
        </div>
      </div>

      {/* Kubai Line Icon Gallery */}
      <div className={styles.card}>
        <div className={styles.rowBetween}>
          <div>
            <h3 className={styles.cardTitle}>Kubai Line 图标库（共 {ICON_NAMES.length} 个）</h3>
            <p className={styles.cardMeta}>
              统一线宽 {rawTokens.stroke.icon}，支持 6 档尺寸；点击任意图标可复制名称。
            </p>
          </div>
          <SegmentedControl
            aria-label="图标展示尺寸"
            value={iconSize}
            onValueChange={(next) => setIconSize(next as IconSizeKey)}
            options={[
              { value: "xs", label: "12" },
              { value: "sm", label: "14" },
              { value: "base", label: "16" },
              { value: "lg", label: "20" },
              { value: "xl", label: "24" },
              { value: "hero", label: "32" },
            ]}
          />
        </div>

        <div className={styles.row}>
          <div style={{ flex: "1 1 220px", maxWidth: 320 }}>
            <SearchInput
              aria-label="筛选图标"
              placeholder="按名称筛选图标，如 search、copy、folder…"
              value={iconQuery}
              onValueChange={setIconQuery}
            />
          </div>
          <span className={styles.mono} data-testid="icon-count-readout">
            显示 {filteredIcons.length} / {ICON_NAMES.length}
          </span>
        </div>

        <div className={`${styles.iconGrid} koto-scroll-area`} data-testid="kubai-icon-gallery">
          {filteredIcons.map((name) => (
            <button
              key={name}
              type="button"
              className={styles.iconTile}
              onClick={() => copyIconName(name)}
              title={`点击复制 ${name}`}
            >
              <Icon name={copied === name ? "check" : name} size={iconSize} />
              <span className={styles.iconName}>{name}</span>
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}
