import { Button, Icon } from "@koto/design";
import { useEffect, useMemo } from "react";
import { buildSandboxedHtmlDocument } from "./workbench-state.ts";

export interface SandboxedHtmlPreviewProps {
  title: string;
  html: string;
  theme: "light" | "dark";
  showSource: boolean;
  stopped: boolean;
  runId: number;
  surface: "workbench-tab" | "assistant-overlay";
  metaLabel?: string | undefined;
  onRefresh: () => void;
  onStop: () => void;
  onToggleSource: () => void;
  onEscapeFromFrame?: (() => void) | undefined;
}

export function SandboxedHtmlPreview({
  title,
  html,
  theme,
  showSource,
  stopped,
  runId,
  surface,
  metaLabel,
  onRefresh,
  onStop,
  onToggleSource,
  onEscapeFromFrame,
}: SandboxedHtmlPreviewProps) {
  const srcDoc = useMemo(() => buildSandboxedHtmlDocument(html, theme), [html, theme]);

  useEffect(() => {
    if (!onEscapeFromFrame) return;
    function onMessage(event: MessageEvent) {
      if (event.data && typeof event.data === "object" && event.data.type === "koto-html-escape") {
        onEscapeFromFrame?.();
      }
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [onEscapeFromFrame]);

  return (
    <div
      className="wbHtmlRoot"
      data-html-surface={surface}
      data-html-workbench-tab={surface === "workbench-tab" ? "true" : undefined}
      data-html-stopped={stopped ? "true" : "false"}
      data-html-mode={showSource ? "source" : "preview"}
    >
      <div className="wbToolbar wbHtmlToolbar">
        <div className="wbToolbarMeta">
          <span className="wbHtmlStatusPill" data-running={!stopped ? "true" : "false"}>
            <Icon name={stopped ? "circle-stop" : "shield-lock"} size="xs" />
            <span>
              {metaLabel ? `${metaLabel} · ` : ""}
              {stopped ? "已停止" : "沙箱运行中"} · 第 {runId} 次加载
            </span>
          </span>
        </div>
        <div className="wbToolbarActions">
          <Button size="sm" variant="secondary" onClick={onRefresh}>
            <Icon name="rotate-cw" size="xs" />
            刷新
          </Button>
          <Button size="sm" variant="secondary" disabled={stopped} onClick={onStop}>
            <Icon name="stop" size="xs" />
            停止
          </Button>
          <Button size="sm" variant="secondary" onClick={onToggleSource}>
            <Icon name="code" size="xs" />
            {showSource ? "返回预览" : "查看源码"}
          </Button>
        </div>
      </div>

      {showSource ? (
        <pre className="htmlSourceView wbHtmlSource koto-scroll-area">
          <code>{html}</code>
        </pre>
      ) : stopped ? (
        <div className="wbHtmlStoppedStage" data-html-stopped-stage="true">
          <Icon name="circle-stop" size="xl" />
          <strong>已停止预览更新</strong>
          <p>沙箱页面与脚本定时器已彻底卸载，点击「刷新」可重新运行。</p>
          <Button size="sm" variant="secondary" onClick={onRefresh}>
            <Icon name="rotate-cw" size="xs" />
            重新加载预览
          </Button>
        </div>
      ) : (
        <div className="wbHtmlStage">
          <iframe
            key={`${surface}-${runId}-${theme}`}
            className="wbHtmlFrame"
            data-sandbox-iframe="true"
            title={`隔离 HTML 预览：${title}`}
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
            srcDoc={srcDoc}
          />
        </div>
      )}
    </div>
  );
}
