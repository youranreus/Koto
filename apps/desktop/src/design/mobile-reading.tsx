import { Icon } from "@koto/design";
import type { ToolCallStatus } from "@koto/protocol";
import { serviceURL } from "@koto/protocol/dev-service";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { resolveActivityStatus, toolActivity } from "../desktop/tool-activity.ts";
import { extractToolData } from "../desktop/tool-data.ts";
import { type HtmlSnapshotRef, snapshotRef } from "../snapshot-ref.ts";
import type { TurnItem } from "./conversation-engine.ts";
import { AssistantTranscriptView, CodingTurnView, UserMessageBubble } from "./message-views.tsx";
import { ReplyImage } from "./reply-image.tsx";
import { playerKind, type RichContentCallbacks, RichMarkdown } from "./rich-content.tsx";

type MobileImage = {
  id: string;
  name: string;
  offsets: number[];
  width?: number;
  ratio?: number;
  version?: string;
  expired?: boolean;
};

type Item =
  | {
      id: string;
      kind: "markdown" | "thinking" | "approval" | "askQuestion";
      images?: MobileImage[];
      status?: "skipped" | "aborted";
      text: string;
    }
  | {
      id: string;
      kind: "plan";
      title: string;
      text: string;
      prose?: boolean;
    }
  | {
      id: string;
      kind: "compaction";
      status?: "running" | "done" | "error" | "aborted";
      beforeTokens?: number;
      afterTokens?: number;
      errorMessage?: string;
    }
  | {
      id: string;
      kind: "tool";
      tool: {
        title: string;
        kind?: string;
        status: ToolCallStatus;
        toolCallId?: string;
        rawInput?: unknown;
        rawOutput?: unknown;
      };
    };
export type ReaderRow = {
  initialFolds?: Record<string, boolean>;
  id: string;
  mode: "coding" | "assistant" | "preview";
  items?: Item[];
  htmlSnapshot?: HtmlSnapshotRef;
  text?: string;
  user?: boolean;
  steered?: boolean;
  running?: boolean;
  stopping?: boolean;
  reconnecting?: boolean;
  startingLabel?: string;
  pendingApprovalTitle?: string;
  pendingQuestionTitle?: string;
  waiting?: "working";
  contPrev?: boolean;
  contNext?: boolean;
  stopped?: boolean;
  errorMessage?: string;
  timestamp?: number;
  footerMarkdown?: string;
  skills?: string[];
  attachments?: { id: string; name: string; kind: "image" | "file" }[];
};

export function post(action: string, value: unknown) {
  (
    window as Window & {
      webkit?: { messageHandlers: { reader?: { postMessage: (message: unknown) => void } } };
    }
  ).webkit?.messageHandlers.reader?.postMessage({ action, value });
}
function MobileReplyImage({ row, file, alt }: { row: string; file: MobileImage; alt: string }) {
  const id = file.id;
  const load = useCallback((signal: AbortSignal) => loadImage(row, { id }, signal), [row, id]);
  const key = JSON.stringify([row, id, file.version]);
  return (
    <ReplyImage
      key={key}
      cacheKey={key}
      width={file.width}
      ratio={file.ratio}
      alt={alt}
      expired={file.expired}
      load={load}
      onOpen={() => post("attachment", { row, id })}
    />
  );
}

function MobilePlayer({
  row,
  src,
  alt,
  video,
}: {
  row: string;
  src: string;
  alt: string;
  video: boolean;
}) {
  const [playing, setPlaying] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  const title = video ? "播放视频" : "播放音频";
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node || !playing) return;
    const id = crypto.randomUUID();
    let last = "";
    const place = () => {
      const box = node.getBoundingClientRect();
      const frame = {
        x: box.left + window.scrollX,
        y: box.top + window.scrollY,
        width: box.width,
        height: box.height,
      };
      const key = JSON.stringify(frame);
      if (key === last) return;
      last = key;
      post("player", { row, id, src, alt, ...frame });
    };
    const observer = new ResizeObserver(place);
    observer.observe(node);
    const container = node.closest(".readerRow");
    if (container) observer.observe(container);
    window.addEventListener("readerPlacement", place);
    place();
    return () => {
      window.removeEventListener("readerPlacement", place);
      observer.disconnect();
      post("releasePlayer", id);
    };
  }, [row, src, alt, playing]);
  return (
    <button
      ref={ref}
      type="button"
      aria-label={alt ? `${title}，${alt}` : title}
      aria-hidden={playing}
      disabled={playing}
      className="readerPlayer"
      data-media={video ? "video" : "audio"}
      onClick={() => setPlaying(true)}
    >
      <span className="readerPlayerTitle">
        <Icon name={video ? "video" : "audio-lines"} size="lg" />
        <span>{alt || (video ? "视频" : "音频")}</span>
      </span>
      <span className="readerPlayerStart">
        <Icon name="play" size={video ? "hero" : "xl"} />
      </span>
      <span className="readerPlayerTimeline">
        <span className="readerPlayerTrack" />
        0:00
      </span>
    </button>
  );
}

function MobileMedia({ row, src, alt }: { row: string; src: string; alt: string }) {
  const load = useCallback((signal: AbortSignal) => loadImage(row, { src }, signal), [row, src]);
  const key = JSON.stringify(["source", row, src]);
  if (serviceURL(src)) {
    return (
      <button
        type="button"
        style={{ minHeight: 44 }}
        aria-label={alt ? `打开开发服务，${alt}` : "打开开发服务"}
        onClick={() => post("link", src)}
      >
        {alt || "打开开发服务"}
      </button>
    );
  }
  const kind = playerKind(src);
  if (kind) {
    return <MobilePlayer key={key} row={row} src={src} alt={alt} video={kind === "video"} />;
  }
  return (
    <ReplyImage
      key={key}
      cacheKey={key}
      alt={alt}
      load={load}
      onOpen={(uri) => {
        if (uri) post("zoom", { title: alt, src: uri });
      }}
    />
  );
}

let imageRequest = 0;
async function loadImage(
  row: string,
  source: { id: string } | { src: string },
  signal: AbortSignal,
) {
  const bridge = (
    window as Window & {
      webkit?: {
        messageHandlers: {
          replyImage?: {
            postMessage(request: Record<string, string>): Promise<string | null>;
          };
        };
      };
    }
  ).webkit?.messageHandlers.replyImage;
  if (!bridge) return null;
  for (const delay of [0, 500, 1500]) {
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    signal.throwIfAborted();
    const request = String(++imageRequest);
    const cancel = () => void bridge.postMessage({ cancel: request }).catch(() => {});
    signal.addEventListener("abort", cancel, { once: true });
    try {
      const data = await bridge.postMessage({ row, ...source, request }).catch(() => null);
      if (data) return data;
    } finally {
      signal.removeEventListener("abort", cancel);
    }
  }
  return null;
}

// The trusted reader reserves space. Only the independent native browser executes the page.
const slots = new Map<string, (height: number) => void>();
Object.assign(window, { resizeHTML: (id: string, height: number) => slots.get(id)?.(height) });
function HTMLSlot({ row, snapshot }: { row: string; snapshot: HtmlSnapshotRef }) {
  const ref = useRef<HTMLDivElement>(null);
  const id = snapshot.snapshotId;
  useLayoutEffect(() => {
    const node = ref.current;
    const owner = node?.closest<HTMLElement>(".readerRow");
    if (!node || !owner) return;
    let previous = "";
    let height = Math.min(820, Math.max(120, snapshot.height ?? 320));
    const measure = () => {
      const desired = height / (Number(document.body.style.zoom) || 1) + "px";
      if (node.style.height !== desired) node.style.height = desired;
      const { left: x, top: y, width, height: h } = node.getBoundingClientRect();
      const hidden = getComputedStyle(node).visibility === "hidden";
      const key = [x, y, width, h, hidden].join(",");
      if (key === previous) return;
      previous = key;
      post("htmlSlot", { row, id, x, y, width, height: h, hidden });
    };
    const layout = new ResizeObserver(measure);
    layout.observe(owner);
    layout.observe(node);
    const changes = new MutationObserver(measure);
    changes.observe(owner, { attributes: true, childList: true, subtree: true });
    changes.observe(document.body, { attributes: true });
    slots.set(id, (n) => {
      height = n;
      measure();
    });
    measure();
    return () => {
      changes.disconnect();
      layout.disconnect();
      slots.delete(id);
      post("releaseHTML", { row, id });
    };
  }, [row, id, snapshot.height]);
  return (
    <div data-html-slot={id} ref={ref} style={{ width: "100%", minWidth: "min(75vw,360px)" }} />
  );
}

function published(item: Item) {
  if (item.kind !== "tool" || item.tool.kind !== "html_render" || item.tool.status !== "completed")
    return;
  const snapshot = snapshotRef(item.tool.rawOutput);
  return snapshot && item.tool.toolCallId === "html:" + snapshot.snapshotId ? snapshot : undefined;
}

function activity(item: Item, running: boolean, rowId: string): TurnItem {
  const base = { id: item.id, startMs: 0 };
  if (item.kind === "markdown")
    return {
      ...base,
      kind: item.kind,
      text: item.text,
      streaming: running,
      images: item.images?.map((file) => ({
        ...file,
        kind: "image" as const,
        renderPreview: (alt: string) => (
          <MobileReplyImage key={file.id} row={rowId} file={file} alt={alt} />
        ),
      })),
    };
  if (item.kind === "plan")
    return {
      ...base,
      kind: "plan",
      standalone: true,
      label: item.title,
      detail: item.text,
      status: "done",
      planKind: item.prose ? "prose" : "checklist",
    };
  if (item.kind === "compaction")
    return {
      ...base,
      kind: "compaction",
      standalone: true,
      label: "已压缩上下文",
      status: item.status ?? "done",
      ...(item.beforeTokens !== undefined ? { beforeTokens: item.beforeTokens } : {}),
      ...(item.afterTokens !== undefined ? { afterTokens: item.afterTokens } : {}),
      ...(item.errorMessage !== undefined ? { errorMessage: item.errorMessage } : {}),
    };
  if (item.kind !== "tool")
    return {
      ...base,
      kind: item.kind,
      detail: item.text,
      label: item.text,
      status: item.status ?? (item.kind === "thinking" && running ? "running" : "done"),
    };
  const t = item.tool;
  const data = extractToolData(t.rawInput, t.rawOutput);
  const row = {
    id: item.id,
    kind: "step" as const,
    text: t.title,
    toolTitle: t.title,
    toolKind: t.kind ?? "",
    toolStatus: t.status,
    toolCallId: t.toolCallId ?? item.id,
    ...(data ? { toolData: data } : {}),
  };
  return { ...base, ...toolActivity(row), status: resolveActivityStatus(row, false) };
}
// There is one JS realm per session. Keep disclosure choices when UIKit
// unmounts offscreen rows, without storing any message content.
const disclosures = new Map<string, Record<string, boolean>>();
export function MobileRow({ row, firstReply = false }: { row: ReaderRow; firstReply?: boolean }) {
  const [folds, setFolds] = useState<Record<string, boolean>>(
    () => disclosures.get(row.id) ?? row.initialFolds ?? {},
  );
  const callbacks: RichContentCallbacks = {
    sessionKind: row.mode === "assistant" ? "assistant" : "coding",
    onOpenHtml: ({ title, html }) => post("htmlCode", { row: row.id, title, html }),
    renderHTML: (snapshot) => <HTMLSlot row={row.id} snapshot={snapshot} />,
    renderMedia: (src, alt) => <MobileMedia row={row.id} src={src} alt={alt} />,
    onZoom: (payload) => {
      if (payload.kind === "image") post("zoom", { title: payload.title, src: payload.src });
    },
    onCopyRecord: (record) => post("copy", record.text),
    onOpenFile: (file) =>
      post("file", file.href ?? (file.line ? `${file.path}:${file.line}` : file.path)),
    onOpenLink: (url) => post("link", url),
  };
  const attachments = row.attachments?.map((file) => ({
    ...file,
    ...(!row.user && file.kind === "image"
      ? {
          renderPreview: (alt: string) => (
            <MobileReplyImage
              key={file.id}
              row={row.id}
              file={{ ...file, offsets: [] }}
              alt={alt}
            />
          ),
        }
      : {}),
    open: () => post("attachment", { row: row.id, id: file.id }),
  }));
  const text = row.text ?? "";
  const timestampMs = row.timestamp ?? Date.now();
  if (row.mode === "preview")
    return (
      <RichMarkdown
        preview={!/(?:```|~~~)\s*html\b/i.test(text)}
        text={text}
        streaming={row.running}
        callbacks={callbacks}
      />
    );
  if (row.mode === "assistant") {
    const waitingOnly =
      !row.user &&
      Boolean(row.waiting) &&
      !text.trim() &&
      !attachments?.length &&
      !row.stopped &&
      !row.errorMessage;
    return (
      <AssistantTranscriptView
        messages={
          waitingOnly
            ? []
            : [
                {
                  id: row.id,
                  role: row.user ? "user" : "assistant",
                  text,
                  timestampMs,
                  attachments,
                  streaming: row.running,
                  ...(!row.user && row.htmlSnapshot ? { htmlSnapshot: row.htmlSnapshot } : {}),
                  ...(row.contPrev ? { contPrev: true } : {}),
                  ...(row.contNext ? { contNext: true } : {}),
                  ...(row.stopped ? { stopped: true } : {}),
                  ...(row.errorMessage
                    ? { errorKind: "technical" as const, errorMessage: row.errorMessage }
                    : {}),
                },
              ]
        }
        waitingVariant={row.waiting ?? "none"}
        callbacks={callbacks}
        onOpenSource={(url) => post("link", url)}
      />
    );
  }
  if (row.user)
    return (
      <UserMessageBubble
        text={text}
        attachments={attachments}
        skillLabels={new Map(row.skills?.map((name) => [name, name]))}
        onCopyRecord={callbacks.onCopyRecord}
        renderMedia={callbacks.renderMedia}
        onOpenFile={callbacks.onOpenFile}
        onOpenSource={(url) => post("link", url)}
      />
    );
  const items = row.items ?? [];
  const seen = new Set<string>();
  const content: TurnItem[] = [];
  items.forEach((item, index) => {
    const snapshot = published(item);
    if (!snapshot)
      content.push(activity(item, !!row.running && index === items.length - 1, row.id));
    else if (!seen.has(snapshot.snapshotId)) {
      seen.add(snapshot.snapshotId);
      content.push({
        kind: "markdown",
        id: "html:" + snapshot.snapshotId,
        startMs: 0,
        text: snapshot.title,
        htmlSnapshot: snapshot,
      });
    }
  });
  return (
    <CodingTurnView
      firstReply={firstReply}
      sessionId="local"
      turn={{
        id: row.id,
        userText: "",
        userTimestampMs: timestampMs,
        footerMarkdown: row.footerMarkdown,
        items: content,
        isGenerating: !!row.running,
        isStopping: !!row.stopping,
        isReconnecting: !!row.reconnecting,
        startingLabel: row.startingLabel,
        pendingApprovalTitle: row.pendingApprovalTitle,
        pendingQuestionTitle: row.pendingQuestionTitle,
      }}
      foldOverrides={folds}
      onToggleFold={(key, next) => {
        post("toggle", row.id);
        const updated = { ...(disclosures.get(row.id) ?? row.initialFolds), [key]: next };
        if (row.initialFolds) post("folds", { id: row.id, values: updated });
        disclosures.set(row.id, updated);
        setFolds(updated);
      }}
      agentFontSize={15}
      callbacks={callbacks}
      onOpenReview={() => post("review", row.id)}
    />
  );
}
