import { Button } from "@koto/design";
import type { HtmlPreview } from "@koto/protocol/html-preview";
import { useEffect, useRef, useState } from "react";
import type { FileBridge, FileTarget } from "../file-access.ts";
import type { HtmlSnapshotRef } from "../snapshot-ref.ts";
import { SandboxedHtmlPreview } from "./html-sandbox.tsx";
import type { RichContentCallbacks } from "./rich-content.tsx";

type Theme = "light" | "dark";
export function snapshotRenderer(
  files: FileBridge | undefined,
  target: FileTarget | undefined,
  theme: Theme,
  online: boolean,
): RichContentCallbacks["renderHTML"] {
  if (!files || !target) return;
  return (snapshot, expand) => (
    <InlineSnapshot
      key={JSON.stringify([target.targetKey, target.scope, target.sessionId, snapshot.snapshotId])}
      {...target}
      snapshot={snapshot}
      files={files}
      theme={theme}
      online={online}
      expand={expand}
    />
  );
}

function InlineSnapshot({
  targetKey,
  sessionId,
  scope,
  snapshot,
  files,
  theme,
  online,
  expand,
}: FileTarget & {
  snapshot: HtmlSnapshotRef;
  files: FileBridge;
  theme: Theme;
  online: boolean;
  expand: RichContentCallbacks["onOpenHtml"];
}) {
  const { snapshotId, title, height } = snapshot;
  const [payload, setPayload] = useState<HtmlPreview>();
  const [attempt, retry] = useState(0);
  const [error, fail] = useState(false);
  const [runId, reload] = useState(1);
  const [stopped, stop] = useState(false);
  const [showSource, source] = useState(false);
  const holder = useRef<HTMLDivElement>(null);
  const [visible, show] = useState(false);
  useEffect(() => {
    const node = holder.current;
    if (!node || typeof IntersectionObserver === "undefined") {
      show(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          observer.disconnect();
          show(true);
        }
      },
      { rootMargin: "400px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: reconnect and retry reload only missing snapshots.
  useEffect(() => {
    if (!visible || payload) return;
    let stale = false;
    fail(false);
    void files({ targetKey, sessionId, scope, kind: "snapshot", snapshotId }).then(
      (result) => {
        if (stale) return;
        if (result.kind === "html") setPayload(result.payload);
        else fail(true);
      },
      () => {
        if (!stale) fail(true);
      },
    );
    return () => {
      stale = true;
    };
  }, [visible, payload, online, attempt, targetKey, sessionId, scope, snapshotId, files]);
  if (!payload)
    return (
      <div ref={holder} style={{ minHeight: Math.min(1200, Math.max(120, height ?? 320)) }}>
        {error ? (
          <span role="alert">
            无法加载已保存的页面，请检查连接。
            <Button size="sm" onClick={() => retry((n) => n + 1)}>
              重试
            </Button>
          </span>
        ) : (
          "正在加载页面…"
        )}
      </div>
    );
  return (
    <SandboxedHtmlPreview
      {...payload}
      {...(height ? { height } : {})}
      metaLabel={title}
      surface="inline"
      theme={theme}
      showSource={showSource}
      stopped={stopped}
      runId={runId}
      onExpand={expand && (() => expand(payload))}
      onStop={() => stop(true)}
      onToggleSource={() => source((v) => !v)}
      onRefresh={() => {
        stop(false);
        source(false);
        reload((n) => n + 1);
      }}
    />
  );
}
