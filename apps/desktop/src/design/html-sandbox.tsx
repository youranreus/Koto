import { Button, Icon } from "@koto/design";
import type { HtmlPreview } from "@koto/protocol/html-preview";
import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import { buildSandboxedHtmlDocument } from "./workbench-state.ts";

export interface SandboxedHtmlPreviewProps extends HtmlPreview {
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

function HtmlFrames({
  html,
  entry,
  resources,
  title,
  theme,
  runId,
  surface,
  height,
  onEscapeFromFrame,
}: HtmlPreview &
  Pick<SandboxedHtmlPreviewProps, "theme" | "runId" | "onEscapeFromFrame"> & {
    surface: SandboxedHtmlPreviewProps["surface"] | "inline";
  }) {
  const [frames, setFrames] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [measured, setMeasured] = useState(height ?? 320);
  const stage = useRef<HTMLDivElement>(null);
  const currentTheme = useEffectEvent(() => theme);
  const owned = useRef(new Set<string>());
  const release = useCallback((url: string) => {
    if (!owned.current.delete(url)) return;
    if (url.startsWith("blob:")) URL.revokeObjectURL(url);
    else void window.koto?.html?.({ kind: "close", url }).catch(() => {});
  }, []);
  useEffect(
    () => () => {
      for (const url of owned.current) release(url);
    },
    [release],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: runId explicitly reloads unchanged HTML.
  useEffect(() => {
    let expired = false;
    const open = async () => {
      const payload = {
        html,
        title,
        ...(entry ? { entry } : {}),
        ...(resources ? { resources } : {}),
      };
      if (new Blob([html]).size > 2 * 1024 * 1024) throw Error("HTML 内容超过 2 MiB。");
      // Initial effect cleanup must finish before registering even a synchronous blob URL.
      await Promise.resolve();
      if (expired) return;
      const theme = currentTheme();
      const url = window.koto?.html
        ? await window.koto.html({ kind: "open", payload, theme })
        : URL.createObjectURL(
            new Blob([buildSandboxedHtmlDocument(html, theme)], { type: "text/html" }),
          );
      owned.current.add(url);
      if (expired) {
        release(url);
        return;
      }
      setFrames((previous) => (previous[0] ? [previous[0], url] : [url]));
    };
    setError("");
    void open().catch((reason) => {
      if (!expired)
        setError(
          String(reason).includes("2 MiB")
            ? "HTML 内容超过 2 MiB，请查看源码。"
            : "无法载入页面，请检查资源后刷新。",
        );
    });
    return () => {
      expired = true;
    };
  }, [html, entry, resources, title, runId, release]);
  useEffect(() => {
    for (const url of owned.current) if (!frames.includes(url)) release(url);
  }, [frames, release]);
  const sendTheme = useCallback(
    (frame: HTMLIFrameElement) => {
      frame.contentWindow?.postMessage(
        { type: "koto-theme", id: new URL(frame.src).hostname, theme },
        "*",
      );
    },
    [theme],
  );
  useEffect(() => {
    stage.current?.querySelectorAll("iframe").forEach(sendTheme);
  }, [sendTheme]);
  useEffect(() => {
    let changes = 0;
    let last = 0;
    const onMessage = (event: MessageEvent) => {
      const frame = stage.current?.querySelector("iframe");
      if (
        !frame?.contentWindow ||
        event.source !== frame.contentWindow ||
        event.origin !== "null" ||
        event.data?.id !== new URL(frame.src).hostname
      )
        return;
      const { type, height } = event.data;
      if (type === "koto-html-escape") onEscapeFromFrame?.();
      if (
        type === "koto-html-height" &&
        surface === "inline" &&
        Number.isFinite(height) &&
        height > 0
      ) {
        const now = performance.now();
        if (now - last > 600) changes = 0;
        last = now;
        if (++changes <= 8) setMeasured(Math.max(120, Math.min(1200, Math.ceil(height))));
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [surface, onEscapeFromFrame]);
  return (
    <>
      {error && <div role="alert">{error}</div>}
      <div
        ref={stage}
        className="wbHtmlStage"
        style={
          surface === "inline" ? { height: Math.min(1200, Math.max(120, measured)) } : undefined
        }
      >
        {frames.map((url, index) => (
          <iframe
            key={url}
            className="wbHtmlFrame"
            data-sandbox-iframe="true"
            title={`隔离 HTML 预览：${title}`}
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
            src={url}
            style={index ? { position: "absolute", visibility: "hidden", inset: 0 } : undefined}
            onLoad={(e) => {
              sendTheme(e.currentTarget);
              if (index) setFrames((previous) => (previous.at(-1) === url ? [url] : previous));
            }}
          />
        ))}
      </div>
    </>
  );
}

export function InlineHtmlPreview({
  onExpand,
  ...page
}: HtmlPreview & {
  theme: "light" | "dark";
  onExpand?: (() => void) | undefined;
}) {
  return (
    <div className="wbHtmlRoot" data-html-surface="inline">
      <HtmlFrames {...page} surface="inline" runId={1} />
      {onExpand && (
        <button className="wbHtmlExpand" type="button" aria-label="展开" onClick={onExpand}>
          <Icon name="maximize" />
        </button>
      )}
    </div>
  );
}

export function SandboxedHtmlPreview(props: SandboxedHtmlPreviewProps) {
  const {
    title,
    html,
    showSource,
    stopped,
    runId,
    surface,
    metaLabel,
    onRefresh,
    onStop,
    onToggleSource,
  } = props;
  const [saveFailed, setSaveFailed] = useState(false);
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
          {typeof window !== "undefined" && window.koto?.html && (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                setSaveFailed(false);
                void window.koto
                  .html?.({ kind: "save", title, html })
                  .catch(() => setSaveFailed(true));
              }}
            >
              保存 HTML
            </Button>
          )}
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

      {saveFailed && <div role="alert">无法保存 HTML，请检查文件夹权限。</div>}
      {showSource ? (
        <pre className="htmlSourceView wbHtmlSource koto-scroll-area">
          <code>{html}</code>
        </pre>
      ) : stopped ? (
        <div className="wbHtmlStoppedStage" data-html-stopped-stage="true">
          <Icon name="circle-stop" size="xl" />
          <strong>已停止预览更新</strong>
          <p>沙箱页面与脚本定时器已彻底卸载，点击上方「刷新」可重新运行。</p>
        </div>
      ) : (
        <HtmlFrames {...props} />
      )}
    </div>
  );
}
