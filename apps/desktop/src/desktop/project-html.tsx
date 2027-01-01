import { Button } from "@koto/design";
import type { HtmlPreview } from "@koto/protocol/html-preview";
import { useEffect, useEffectEvent, useState } from "react";
import { SandboxedHtmlPreview } from "../design/html-sandbox.tsx";
import type { FileAction, FileResult } from "../file-access.ts";

function samePage(previous: HtmlPreview, next: HtmlPreview) {
  return (
    previous.html === next.html &&
    previous.entry === next.entry &&
    previous.resources?.length === next.resources?.length &&
    (previous.resources ?? []).every(
      (item, i) =>
        item.path === next.resources?.[i]?.path && item.base64 === next.resources[i]?.base64,
    )
  );
}

export function ProjectHtml({
  path,
  theme,
  tick,
  read,
  onSource,
}: {
  path: string;
  theme: "light" | "dark";
  tick: number;
  read: (action: FileAction) => Promise<FileResult>;
  onSource: () => void;
}) {
  const [page, setPage] = useState<{ payload: HtmlPreview; run: number; revision: number }>();
  const [error, setError] = useState("");
  const [stopped, stop] = useState(false);
  const [revision, retry] = useState(0);
  const load = useEffectEvent(() => read({ kind: "html", path }));
  // biome-ignore lint/correctness/useExhaustiveDependencies: watch notifications invalidate referenced files as well as the page.
  useEffect(() => {
    if (stopped) return;
    let active = true;
    void load().then((result) => {
      if (!active) return;
      if (result.kind !== "html") {
        setError(result.kind === "error" ? result.message : "暂时无法读取页面。");
        return;
      }
      setError("");
      const payload = result.payload;
      setPage((old) =>
        old && old.revision === revision && samePage(old.payload, payload)
          ? old
          : { payload, revision, run: (old?.run ?? 0) + 1 },
      );
    });
    return () => {
      active = false;
    };
  }, [path, tick, revision, stopped]);
  const refresh = () => {
    stop(false);
    retry((n) => n + 1);
  };
  return (
    <>
      {error && (
        <div role="alert">
          {error}
          {page ? (
            " 仍显示上次加载的页面。"
          ) : (
            <>
              <Button onClick={refresh}>重试</Button>
              <Button onClick={onSource}>查看源码</Button>
            </>
          )}
        </div>
      )}
      {page ? (
        <SandboxedHtmlPreview
          {...page.payload}
          surface="workbench-tab"
          theme={theme}
          stopped={stopped}
          showSource={false}
          runId={page.run}
          onRefresh={refresh}
          onStop={() => stop(true)}
          onToggleSource={onSource}
        />
      ) : (
        !error && <div role="status">正在读取页面…</div>
      )}
    </>
  );
}
