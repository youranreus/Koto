import "./design-system/design-system.css";
import {
  Button,
  DesignProvider,
  Icon,
  type ReducedMotionPreference,
  type ScrollbarMode,
  SegmentedControl,
  Select,
  Switch,
  type ToastItem,
  ToastStack,
} from "@koto/design";
import { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { ControlsSection } from "./design-system/controls-section.tsx";
import styles from "./design-system/design-system.module.css";
import { FoundationsSection } from "./design-system/foundations-section.tsx";
import { MotionFeedbackSection } from "./design-system/motion-feedback-section.tsx";
import { OverlaysSection } from "./design-system/overlays-section.tsx";
import { ToolApprovalPrototypeSection } from "./design-system/tool-approval-prototype.tsx";
import type { ShowcaseToastAction } from "./design-system/types.ts";
import { buildCrossPreviewHref } from "../src/design/preview-links.ts";

function readQueryTheme(): "light" | "dark" {
  try {
    const param = new URLSearchParams(window.location.search).get("theme");
    return param === "dark" ? "dark" : "light";
  } catch {
    return "light";
  }
}

function readQueryNumber(key: string, fallback: number, allowed: readonly number[]): number {
  try {
    const raw = Number(new URLSearchParams(window.location.search).get(key));
    return allowed.includes(raw) ? raw : fallback;
  } catch {
    return fallback;
  }
}

function readQueryIntInRange(key: string, fallback: number, min: number, max: number): number {
  try {
    const raw = Number(new URLSearchParams(window.location.search).get(key));
    return Number.isInteger(raw) && raw >= min && raw <= max ? raw : fallback;
  } catch {
    return fallback;
  }
}

const MESSAGE_SIZE_PRESETS = [12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22] as const;
const CODE_SIZE_PRESETS = [10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22] as const;

function DesignSystemApp() {
  const [theme, setTheme] = useState<"light" | "dark">(readQueryTheme);
  const [uiSize, setUiSize] = useState<number>(() => readQueryIntInRange("uiSize", 13, 12, 16));
  const [messageSize, setMessageSize] = useState<number>(() =>
    readQueryIntInRange("msgSize", 15, 12, 22),
  );
  const [lineHeightMode, setLineHeightMode] = useState<"auto" | "unified">("auto");
  const [unifiedLineHeight, setUnifiedLineHeight] = useState<number>(() =>
    readQueryNumber("unifiedLineHeight", 28, [20, 22, 24, 26, 28, 30, 32, 34, 36]),
  );
  const [codeSize, setCodeSize] = useState<number>(() =>
    readQueryIntInRange("codeSize", 12, 10, 22),
  );
  const [reducedMotion, setReducedMotion] = useState<ReducedMotionPreference>("user");
  const [scrollbarMode, setScrollbarMode] = useState<ScrollbarMode>("system");
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [viewport, setViewport] = useState(() =>
    typeof window !== "undefined" ? `${window.innerWidth}×${window.innerHeight}` : "1280×800",
  );
  const toastSeq = useRef(1);

  useEffect(() => {
    const onResize = () => setViewport(`${window.innerWidth}×${window.innerHeight}`);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const pushToast = useCallback((input: ShowcaseToastAction) => {
    const id = `toast-${toastSeq.current++}`;
    setToasts((prev) => [
      {
        id,
        message: input.message,
        detail: input.detail,
        undoLabel: input.onUndo ? "撤销" : undefined,
        onUndo: input.onUndo,
      },
      ...prev.slice(0, 3),
    ]);
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const resetDefaults = () => {
    setTheme("light");
    setUiSize(13);
    setMessageSize(15);
    setLineHeightMode("auto");
    setUnifiedLineHeight(28);
    setCodeSize(12);
    setReducedMotion("user");
    setScrollbarMode("system");
    pushToast({ message: "已恢复默认外观、字号与交互偏好" });
  };

  return (
    <DesignProvider
      theme={theme}
      reducedMotion={reducedMotion}
      scrollbarMode={scrollbarMode}
      typography={{
        uiSize,
        messageSize,
        lineHeightMode,
        unifiedLineHeight,
        codeSize,
      }}
    >
      <div className={styles.shell}>
        <header className={styles.topBar}>
          <div className={styles.topBarInner}>
            <div className={styles.brandGroup}>
              <span className={styles.brandMark} aria-hidden="true">
                <Icon name="sparkles" size="base" />
              </span>
              <div>
                <h1 className={styles.brandTitle}>Koto Design System</h1>
                <p className={styles.brandSubtitle}>独立设计系统与控件状态展示页</p>
              </div>
            </div>

            <div className={styles.controlStrip} role="toolbar" aria-label="全局预览控制">
              <SegmentedControl
                aria-label="外观主题"
                value={theme}
                onValueChange={(next) => setTheme(next === "dark" ? "dark" : "light")}
                options={[
                  { value: "light", label: "浅色" },
                  { value: "dark", label: "深色" },
                ]}
              />

              <div className={styles.controlGroup}>
                <span className={styles.controlLabel}>界面字号</span>
                <Select.Root value={String(uiSize)} onValueChange={(v) => setUiSize(Number(v))}>
                  <Select.Trigger aria-label="界面字号" className={styles.selectCompact}>
                    <Select.Value />
                    <Select.Icon />
                  </Select.Trigger>
                  <Select.Content>
                    <Select.Item value="12">12 px</Select.Item>
                    <Select.Item value="13">13 px（默认）</Select.Item>
                    <Select.Item value="14">14 px</Select.Item>
                    <Select.Item value="15">15 px</Select.Item>
                    <Select.Item value="16">16 px</Select.Item>
                  </Select.Content>
                </Select.Root>
              </div>

              <div className={styles.controlGroup}>
                <span className={styles.controlLabel}>消息字号</span>
                <Select.Root
                  value={String(messageSize)}
                  onValueChange={(v) => setMessageSize(Number(v))}
                >
                  <Select.Trigger aria-label="消息字号" className={styles.selectCompact}>
                    <Select.Value />
                    <Select.Icon />
                  </Select.Trigger>
                  <Select.Content>
                    {MESSAGE_SIZE_PRESETS.map((size) => (
                      <Select.Item key={size} value={String(size)}>
                        {size === 15 ? "15 px（默认）" : `${size} px`}
                      </Select.Item>
                    ))}
                  </Select.Content>
                </Select.Root>
              </div>

              <div className={styles.controlGroup}>
                <span className={styles.controlLabel}>代码字号</span>
                <Select.Root value={String(codeSize)} onValueChange={(v) => setCodeSize(Number(v))}>
                  <Select.Trigger aria-label="代码字号" className={styles.selectCompact}>
                    <Select.Value />
                    <Select.Icon />
                  </Select.Trigger>
                  <Select.Content>
                    {CODE_SIZE_PRESETS.map((size) => (
                      <Select.Item key={size} value={String(size)}>
                        {size === 12 ? "12 px（默认）" : `${size} px`}
                      </Select.Item>
                    ))}
                  </Select.Content>
                </Select.Root>
              </div>

              <div className={styles.controlGroup}>
                <Switch
                  aria-label="统一消息行高"
                  checked={lineHeightMode === "unified"}
                  onCheckedChange={(checked) => setLineHeightMode(checked ? "unified" : "auto")}
                />
                <span className={styles.controlLabel}>统一行高</span>
                {lineHeightMode === "unified" && (
                  <Select.Root
                    value={String(unifiedLineHeight)}
                    onValueChange={(v) => setUnifiedLineHeight(Number(v))}
                  >
                    <Select.Trigger aria-label="统一行高值" className={styles.selectCompact}>
                      <Select.Value />
                      <Select.Icon />
                    </Select.Trigger>
                    <Select.Content>
                      <Select.Item value="20">20 px</Select.Item>
                      <Select.Item value="22">22 px</Select.Item>
                      <Select.Item value="24">24 px</Select.Item>
                      <Select.Item value="26">26 px</Select.Item>
                      <Select.Item value="28">28 px（默认）</Select.Item>
                      <Select.Item value="30">30 px</Select.Item>
                      <Select.Item value="32">32 px</Select.Item>
                      <Select.Item value="34">34 px</Select.Item>
                      <Select.Item value="36">36 px</Select.Item>
                    </Select.Content>
                  </Select.Root>
                )}
              </div>

              <div className={styles.controlGroup}>
                <Switch
                  aria-label="减少动态效果"
                  checked={reducedMotion === "always"}
                  onCheckedChange={(checked) => setReducedMotion(checked ? "always" : "user")}
                />
                <span className={styles.controlLabel}>减少动画</span>
              </div>

              <div className={styles.controlGroup}>
                <span className={styles.controlLabel}>滚动条</span>
                <Select.Root
                  value={scrollbarMode}
                  onValueChange={(v) => setScrollbarMode(v as ScrollbarMode)}
                >
                  <Select.Trigger aria-label="滚动条模式" className={styles.selectCompact}>
                    <Select.Value />
                    <Select.Icon />
                  </Select.Trigger>
                  <Select.Content>
                    <Select.Item value="system">跟随系统</Select.Item>
                    <Select.Item value="overlay">浮现</Select.Item>
                    <Select.Item value="always">始终显示</Select.Item>
                  </Select.Content>
                </Select.Root>
              </div>

              <Button size="sm" variant="ghost" onClick={resetDefaults}>
                恢复默认
              </Button>

              <a
                className={styles.navLink}
                data-testid="open-app-preview-link"
                href={buildCrossPreviewHref("design", {
                  theme,
                  uiSize,
                  msgSize: messageSize,
                  codeSize,
                })}
              >
                <span>打开应用预览</span>
                <Icon name="arrow-up-right" size="xs" />
              </a>
            </div>
          </div>
        </header>

        <nav className={styles.sectionNav} aria-label="章节导航">
          <div className={styles.navLinks}>
            <a className={styles.navLink} href="#foundations">
              一、视觉规范与图标
            </a>
            <a className={styles.navLink} href="#controls">
              二、基础控件矩阵
            </a>
            <a className={styles.navLink} href="#overlays">
              三、菜单与浮层栈
            </a>
            <a className={styles.navLink} href="#motion-feedback">
              四、提示、反馈与动效
            </a>
            <a className={styles.navLink} href="#tool-approval-prototype">
              五、工具调用与审批原型
            </a>
          </div>
          <span className={styles.viewportBadge} data-testid="viewport-badge">
            视口 {viewport}
          </span>
        </nav>

        <div className={styles.main}>
          <FoundationsSection
            theme={theme}
            uiSize={uiSize}
            messageSize={messageSize}
            codeSize={codeSize}
            lineHeightMode={lineHeightMode}
            unifiedLineHeight={unifiedLineHeight}
            onNotify={(message) => pushToast({ message })}
          />

          <ControlsSection onToast={pushToast} />

          <OverlaysSection onToast={pushToast} />

          <MotionFeedbackSection
            theme={theme}
            uiSize={uiSize}
            messageSize={messageSize}
            reducedMotion={reducedMotion}
            scrollbarMode={scrollbarMode}
            onToast={pushToast}
          />

          <ToolApprovalPrototypeSection onToast={pushToast} />
        </div>

        <ToastStack items={toasts} floating onDismiss={dismissToast} />
      </div>
    </DesignProvider>
  );
}

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(<DesignSystemApp />);
}
