import { Button, Dialog, Icon, Tooltip } from "@koto/design";
import type { SubagentDetail as Detail, SubagentSummary as Summary } from "@koto/protocol";
import { serviceURL } from "@koto/protocol/dev-service";
import { motion, useReducedMotion } from "motion/react";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import type { DesktopBridge, View } from "../access.ts";
import { buildTurnRows, formatWorkDuration, type TurnItem } from "../design/conversation-engine.ts";
import { renderGroupedRow, UserMessageBubble } from "../design/message-views.tsx";
import type { RichContentCallbacks } from "../design/rich-content.tsx";
import type { Tool } from "../design/scenes.ts";
import { DelayedStatus } from "../design/waiting.tsx";
import { snapshotRef } from "../snapshot-ref.ts";

// Keep display snapshots separate from connection-bound replay cursors.
const snapshots = new Map<string, Detail>();
type Child = Summary & { turn?: string; after?: string };
const Children = createContext<{ list: Child[]; open: (id: string) => void }>({
  list: [],
  open: () => {},
});
const labels = {
  running: "运行中",
  completed: "已完成",
  interrupted: "已中断",
  failed: "失败",
  unknown: "状态未知",
};

function isChildActive(status: Summary["status"]) {
  return status === "running" || status === "unknown";
}

function ChildStatusMark({ status }: { status: Summary["status"] }) {
  if (isChildActive(status)) return <span className="childStatusRing" aria-hidden="true" />;
  if (status === "completed") return <Icon name="check" size="xs" />;
  if (status === "interrupted") return <Icon name="circle-pause" size="xs" />;
  return <Icon name="x" size="xs" />;
}

// Isolated leaf timer so ticking once per second never re-mounts or flickers parent rows/animations.
function LiveDuration({
  startedAt,
  endedAt,
  running,
  fallback = "—",
}: {
  startedAt: string;
  endedAt?: string | undefined;
  running: boolean;
  fallback?: string;
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running || endedAt) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [running, endedAt]);
  const start = Date.parse(startedAt);
  const end = endedAt ? Date.parse(endedAt) : running ? now : NaN;
  const duration = end - start;
  if (!Number.isFinite(duration)) return <>{fallback}</>;
  return <>{formatWorkDuration(Math.max(0, duration)) || "0 秒"}</>;
}

function TruncatedText({ text, className }: { text: string; className: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  const handleOpenChange = useCallback((next: boolean) => {
    if (!next) {
      setOpen(false);
      return;
    }
    const el = ref.current;
    if (el && el.scrollWidth > el.clientWidth + 1) setOpen(true);
  }, []);
  return (
    <Tooltip.Root open={open} onOpenChange={handleOpenChange} delayDuration={320}>
      <Tooltip.Trigger asChild>
        <span ref={ref} className={className}>
          {text}
        </span>
      </Tooltip.Trigger>
      <Tooltip.Content className="childOverflowTip" align="start">
        {text}
      </Tooltip.Content>
    </Tooltip.Root>
  );
}

function SummaryCard({ child }: { child: Summary }) {
  const { open } = useContext(Children);
  const running = child.status === "running";
  const ended = !isChildActive(child.status);
  const metaParts: string[] = [];
  if (child.stepCount && child.stepCount > 0) metaParts.push(`${child.stepCount} 步`);
  if (child.childCount && child.childCount > 0) metaParts.push(`含 ${child.childCount} 个子会话`);
  const preview = child.preview?.trim();
  const hasBottom = Boolean(preview || metaParts.length > 0);
  const hasDuration = Boolean(child.endedAt || running);

  return (
    <button
      type="button"
      className="childCard"
      data-status={child.status}
      data-ended={ended}
      data-compact={!hasBottom}
      onClick={() => open(child.threadId)}
    >
      <span className="childCardLead">
        <ChildStatusMark status={child.status} />
      </span>
      <span className="childCardBody">
        <span className="childCardTop">
          <TruncatedText text={child.title} className="childCardTitle" />
          <span className="childCardRight">
            <span className={`childCardStatus${running ? " childShimmer" : ""}`}>
              {labels[child.status]}
            </span>
            {hasDuration && (
              <>
                <span aria-hidden="true">·</span>
                <span className="childCardDuration">
                  <LiveDuration
                    startedAt={child.startedAt}
                    endedAt={child.endedAt}
                    running={running}
                    fallback=""
                  />
                </span>
              </>
            )}
            <span className="childCardChevron" aria-hidden="true">
              <Icon name="chevron-right" size="xs" />
            </span>
          </span>
        </span>
        {hasBottom && (
          <span className="childCardBottom">
            {preview ? (
              <TruncatedText text={preview} className="childCardPreview" />
            ) : (
              <span className="childCardPreview" />
            )}
            {metaParts.length > 0 && <span className="childCardMeta">{metaParts.join(" · ")}</span>}
          </span>
        )}
      </span>
    </button>
  );
}

export function ChildCards({ turn, items }: { turn?: string; items?: readonly { id: string }[] }) {
  return useContext(Children)
    .list.filter(
      (c) =>
        !c.parentThreadId &&
        c.turn === turn &&
        (items ? items.some((i) => i.id === c.after) : !c.after),
    )
    .map((c) => <SummaryCard key={c.threadId} child={c} />);
}
function fadeEdges(el: HTMLElement) {
  const fade = (distance: number) => Math.max(0, Math.min(18, distance)) + "px";
  el.style.setProperty("--fade-top", fade(el.scrollTop));
  el.style.setProperty("--fade-bottom", fade(el.scrollHeight - el.clientHeight - el.scrollTop));
}

function observeChildScroll(el: HTMLDivElement | null, follow?: { current: boolean }) {
  if (!el) return;
  const update = () => {
    if (follow?.current) el.scrollTop = el.scrollHeight;
    fadeEdges(el);
  };
  const observer = new ResizeObserver(update);
  observer.observe(el);
  if (el.firstElementChild) observer.observe(el.firstElementChild);
  update();
  return () => observer.disconnect();
}

export function ChildTree({ tool: _tool }: { tool?: Tool }) {
  const { list, open } = useContext(Children);
  const active = list.filter((c) => isChildActive(c.status));
  const ended = list.filter((c) => !isChildActive(c.status));
  if (!list.length) return null;

  function rows(group: Child[]) {
    const ids = new Set(group.map((c) => c.threadId));
    const branches = new Map<string | undefined, Child[]>();
    const sorted = [...group].sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
    for (const c of sorted) {
      const parent = c.parentThreadId && ids.has(c.parentThreadId) ? c.parentThreadId : undefined;
      const siblings = branches.get(parent) ?? [];
      siblings.push(c);
      branches.set(parent, siblings);
    }
    function branch(parent?: string, depth = 0): ReactNode {
      return branches.get(parent)?.map((c) => {
        const running = c.status === "running";
        return (
          <div key={c.threadId} className="childNestedWrap">
            <button
              type="button"
              className="sessionInfoActionRow childRow"
              data-status={c.status}
              style={{ paddingLeft: 8 + Math.min(depth, 4) * 14 }}
              onClick={() => open(c.threadId)}
            >
              <span className="childRowMark">
                <ChildStatusMark status={c.status} />
              </span>
              <TruncatedText
                text={c.title}
                className={`sessionInfoRowTitle${running ? " childShimmer" : ""}`}
              />
              <span className="childDuration">
                <LiveDuration startedAt={c.startedAt} endedAt={c.endedAt} running={running} />
              </span>
            </button>
            {branch(c.threadId, depth + 1)}
          </div>
        );
      });
    }
    return branch();
  }
  return (
    <>
      <section
        className="sessionInfoGroup sessionInfoMetricsGroup sessionChildren"
        aria-label="子会话"
      >
        <div className="sessionChildrenHeader">
          <strong>子会话</strong>
          <span className="sessionChildrenCount" data-active={active.length > 0}>
            {active.length > 0 ? `${active.length}/${list.length}` : list.length}
          </span>
        </div>
        <div
          className="childScroll"
          ref={observeChildScroll}
          onScroll={(e) => fadeEdges(e.currentTarget)}
        >
          <div className="childGroupStack">
            {rows(active)}
            {active.length > 0 && ended.length > 0 && <hr className="childEndedDivider" />}
            {rows(ended)}
          </div>
        </div>
      </section>
      <hr className="sessionInfoDivider" />
    </>
  );
}

function position(list: Summary[], rows: View["rows"]): Child[] {
  return list.map((c) => {
    if (c.parentThreadId) return c;
    let turn = rows[0]?.id;
    let after: string | undefined;
    for (const row of rows) {
      const seq = row.anchor?.seq ?? row.seq;
      if (
        seq !== undefined &&
        (seq > c.afterSeq || (seq === c.afterSeq && (row.anchor?.chunk ?? 0) > c.firstChunk))
      )
        break;
      if (seq === undefined && (row.timestamp ?? 0) > Date.parse(c.startedAt)) continue;
      if (row.kind === "user") {
        turn = row.id;
        after = undefined;
      } else if (row.kind === "assistant" || row.toolCallId || row.id.includes(":thinking"))
        after = row.id;
    }
    return { ...c, ...(turn ? { turn } : {}), ...(after ? { after } : {}) };
  });
}

export const TranscriptActions = createContext<RichContentCallbacks>({ sessionKind: "coding" });
export function ChildProvider({
  callbacks,
  view,
  bridge,
  children,
  visible,
  side = false,
}: {
  callbacks?: RichContentCallbacks;
  view: View;
  bridge: DesktopBridge;
  children?: ReactNode;
  visible: boolean;
  side?: boolean;
}) {
  const inherited = useContext(TranscriptActions);
  const { sessionId, targetKey, connected } = view;
  const scope = JSON.stringify([view.machineId, targetKey, sessionId, visible]);
  const [state, set] = useState<{
    scope: string;
    list: Summary[];
    thread?: string | undefined;
  }>();
  const current = state?.scope === scope ? state : undefined;
  const list = current?.list ?? [];
  const active = list.find((c) => c.threadId === current?.thread);
  function open(thread?: string) {
    set({ scope, list, thread });
  }
  useEffect(() => {
    if (
      view.detail !== "ready" ||
      !visible ||
      !sessionId ||
      !targetKey ||
      !bridge.subagents ||
      !connected
    )
      return;
    const read = bridge.subagents;
    let live = true,
      timer: ReturnType<typeof setTimeout>;
    let retryDelay = 1000;
    async function poll(sessionId: string, targetKey: string) {
      try {
        const result = await read({ sessionId, targetKey });
        if (!live || !Array.isArray(result)) return;
        retryDelay = 1000;
        set((prev) => ({
          scope,
          list: result
            .filter((c) => c.sessionId === sessionId)
            .map((c, index) =>
              c.title.trim() && c.title.trim() !== "子会话"
                ? c
                : { ...c, title: "子会话 " + (index + 1) },
            ),
          thread: prev?.scope === scope ? prev.thread : undefined,
        }));
        if (view.turnActive || result.some((c) => c.status === "running"))
          timer = setTimeout(() => void poll(sessionId, targetKey), 1000);
      } catch {
        // Background discovery must never overlay unrelated workbench tabs.
        if (!live || retryDelay > 8000) return;
        timer = setTimeout(() => void poll(sessionId, targetKey), retryDelay);
        retryDelay *= 2;
      }
    }
    void poll(sessionId, targetKey);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [scope, visible, sessionId, targetKey, bridge, connected, view.turnActive, view.detail]);
  return (
    <TranscriptActions.Provider value={callbacks ?? inherited}>
      <Children.Provider value={{ list: position(list, view.rows), open }}>
        {children}
        {active && targetKey && bridge.subagents && (
          <ChildDialog
            key={scope + active.threadId}
            cacheKey={JSON.stringify([view.machineId ?? targetKey, sessionId, active.threadId])}
            child={active}
            targetKey={targetKey}
            read={bridge.subagents}
            connected={connected}
            side={side}
            close={() => open()}
          />
        )}
      </Children.Provider>
    </TranscriptActions.Provider>
  );
}
function ChildDialog({
  cacheKey,
  child,
  targetKey,
  read,
  connected,
  side,
  close,
}: {
  cacheKey: string;
  child: Summary;
  targetKey: string;
  read: NonNullable<DesktopBridge["subagents"]>;
  connected: boolean;
  side: boolean;
  close: () => void;
}) {
  const { list, open } = useContext(Children);
  const { threadId, sessionId, status } = child;
  const [detail, set] = useState(() => snapshots.get(cacheKey));
  const [error, fail] = useState(false);
  const [retry, refresh] = useState(0);
  const reduceMotion = useReducedMotion();
  const bottom = useRef(true);
  const observeBody = useCallback(
    (el: HTMLDivElement | null) => observeChildScroll(el, bottom),
    [],
  );
  const [folds, setFolds] = useState<Record<string, boolean>>({});
  function toggle(key: string, next: boolean, ids?: readonly string[]) {
    setFolds((previous) => {
      const updated = { ...previous, [key]: next };
      for (const id of ids ?? []) updated["src:" + id] = next;
      return updated;
    });
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: retry resumes the detail stream.
  useEffect(() => {
    if (!connected) return;
    let live = true,
      timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const next = await read({ sessionId, targetKey, threadId });
        if (
          !live ||
          Array.isArray(next) ||
          next.summary.threadId !== threadId ||
          next.summary.sessionId !== sessionId
        )
          return;
        snapshots.delete(cacheKey);
        snapshots.set(cacheKey, next);
        if (snapshots.size > 8) snapshots.delete(snapshots.keys().next().value ?? "");
        set(next);
        fail(false);
        if (status === "running" || next.summary.status === "running")
          timer = setTimeout(() => void poll(), 350);
      } catch {
        if (live) fail(true);
      }
    }
    void poll();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [cacheKey, targetKey, sessionId, threadId, read, connected, status, retry]);
  const actions = useContext(TranscriptActions);
  const callbacks: RichContentCallbacks = {
    ...actions,
    sessionKind: "coding",
    offline: !connected,
    onQuoteReference: undefined,
    onOpenLink: (url, title) => {
      if (serviceURL(url)) close();
      actions.onOpenLink?.(url, title);
    },
    onOpenFile: (file) => {
      close();
      actions.onOpenFile?.(file);
    },
    onOpenHtml:
      actions.onOpenHtml &&
      ((page) => {
        close();
        actions.onOpenHtml?.(page);
      }),
  };
  const items = detail?.items ?? [];
  const nested = list.filter((c) => c.parentThreadId === threadId);
  const generating = connected && !error && status === "running";
  const content: ReactNode[] = [];
  const batch: TurnItem[] = [];
  const startMs = Date.parse(child.startedAt);
  function flush(live: boolean) {
    if (!batch.length) return;
    for (const row of buildTurnRows(batch, { isGenerating: live })) {
      content.push(renderGroupedRow(row, sessionId, threadId, folds, toggle, 15, callbacks));
    }
    batch.length = 0;
  }
  const nestedById = new Map(nested.map((c) => [c.threadId, c]));
  for (const [index, item] of items.entries()) {
    if (item.kind === "child" || item.kind === "error") {
      flush(false);
      if (item.kind === "error") {
        content.push(
          <div key={item.id} role="alert" className="turnStatusTag technical">
            {item.text}
          </div>,
        );
      } else if (item.threadId) {
        const sub = nestedById.get(item.threadId);
        if (sub) content.push(<SummaryCard key={item.id} child={sub} />);
        nestedById.delete(item.threadId);
      }
      continue;
    }
    const live = generating && index === items.length - 1;
    const page =
      item.kind === "tool" && "htmlSnapshot" in item ? snapshotRef(item.htmlSnapshot) : undefined;
    if (page) {
      batch.push({ id: item.id, kind: "markdown", text: page.title, startMs, htmlSnapshot: page });
    } else if (item.kind === "text") {
      batch.push({ id: item.id, kind: "markdown", text: item.text, streaming: live, startMs });
    } else {
      const diff = item.kind === "diff" && /^@@ /m.test(item.text);
      batch.push({
        id: item.id,
        startMs,
        status: live ? "running" : "done",
        kind: item.kind === "thinking" ? "thinking" : diff ? "edit" : "other",
        label: item.title ?? { thinking: "思考", tool: "工具调用", diff: "文件变更" }[item.kind],
        detail: item.text,
        diffText: diff ? item.text : undefined,
      });
    }
  }
  flush(generating);
  return (
    <Tooltip.Provider delayDuration={400} skipDelayDuration={350}>
      <Dialog.Root
        open
        onOpenChange={(value) => {
          if (!value) close();
        }}
      >
        <Dialog.Content
          asChild
          className="childDialog"
          data-side-chat={side ? "" : undefined}
          aria-describedby={undefined}
        >
          <motion.div
            initial={reduceMotion ? false : { opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.16, ease: "easeOut" }}
          >
            <header className="childHeader">
              {child.parentThreadId && (
                <Button
                  size="sm"
                  shape="circle"
                  className="childDialogIconBtn"
                  aria-label="返回上一级"
                  title="返回上一级"
                  onClick={() => open(child.parentThreadId!)}
                >
                  <Icon name="chevron-left" size="sm" />
                </Button>
              )}
              <Dialog.Title asChild>
                <h2 className="childHeaderTitle">
                  <TruncatedText text={child.title} className="childHeaderTitleText" />
                </h2>
              </Dialog.Title>
              <span className="childHeaderStatus" data-status={status}>
                <ChildStatusMark status={status} />
                <span>{labels[status]}</span>
                {(child.endedAt || status === "running") && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="childHeaderDuration">
                      <LiveDuration
                        startedAt={child.startedAt}
                        endedAt={child.endedAt}
                        running={status === "running"}
                        fallback=""
                      />
                    </span>
                  </>
                )}
              </span>
              <Dialog.Close asChild>
                <Button
                  size="sm"
                  shape="circle"
                  className="childDialogIconBtn"
                  aria-label="关闭"
                  title="关闭"
                >
                  <Icon name="x" />
                </Button>
              </Dialog.Close>
            </header>
            <div
              className="childBody"
              ref={observeBody}
              onScroll={(e) => {
                const el = e.currentTarget;
                fadeEdges(el);
                bottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
              }}
            >
              <div>
                {!connected ? (
                  "设备已离线"
                ) : error ? (
                  <button type="button" onClick={() => refresh((n) => n + 1)}>
                    重新读取详情
                  </button>
                ) : !detail ? (
                  <DelayedStatus>正在同步…</DelayedStatus>
                ) : null}
                {detail && (
                  <div className="codingTurn" data-child-thread={threadId} aria-busy={generating}>
                    {detail.description && (
                      <UserMessageBubble
                        text={detail.description}
                        onOpenFile={callbacks.onOpenFile}
                        onOpenLink={callbacks.onOpenLink}
                      />
                    )}
                    <div className="codingReplyLane">
                      {content}
                      {Array.from(nestedById.values(), (c) => (
                        <SummaryCard key={c.threadId} child={c} />
                      ))}
                    </div>
                  </div>
                )}
                {detail && generating && !items.length && <DelayedStatus>正在处理…</DelayedStatus>}
                {detail && !items.length && !generating ? (
                  <div className="childNote">暂无执行记录</div>
                ) : (
                  detail?.partial && <div className="childNote">部分执行步骤可能未显示。</div>
                )}
              </div>
            </div>
          </motion.div>
        </Dialog.Content>
      </Dialog.Root>
    </Tooltip.Provider>
  );
}
