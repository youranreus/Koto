import { Button, Icon, Tooltip } from "@koto/design";
import type { SubagentDetail as Detail, SubagentSummary as Summary } from "@koto/protocol";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import type { DesktopBridge, View } from "../access.ts";
import { buildTurnRows, formatWorkDuration, type TurnItem } from "../design/conversation-engine.ts";
import { snapshotRenderer } from "../design/inline-snapshot.tsx";
import { renderGroupedRow, UserMessageBubble } from "../design/message-views.tsx";
import type { RichContentCallbacks } from "../design/rich-content.tsx";
import type { Tool } from "../design/scenes.ts";
import { DelayedStatus } from "../design/waiting.tsx";
import { snapshotRef } from "../snapshot-ref.ts";
import { type ChildTarget, childTabId } from "./workbench-controller.ts";

// Keep display snapshots separate from connection-bound replay cursors.
const snapshots = new Map<string, Detail>();
type Reading = { top: number; follow: boolean; folds: Record<string, boolean> };
const readings = new Map<string, Reading>();
type Child = Summary & { turn?: string; after?: string };
export type OpenChild = (target: ChildTarget, title: string) => void;
export type RefreshChildTitles = (machineId: string, list: Summary[]) => void;
const Children = createContext<{
  list: Child[];
  open: (id: string) => void;
  onOpen: OpenChild;
  onTitles: RefreshChildTitles;
}>({
  onTitles: () => {},
  onOpen: () => {},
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
  onOpen,
  onTitles,
}: {
  callbacks?: RichContentCallbacks;
  view: View;
  bridge: DesktopBridge;
  children?: ReactNode;
  visible: boolean;
  onOpen?: OpenChild;
  onTitles?: RefreshChildTitles;
}) {
  const inherited = useContext(TranscriptActions);
  const { sessionId, targetKey, connected } = view;
  const scope = JSON.stringify([view.machineId, targetKey, sessionId, visible]);
  const parent = useContext(Children);
  const navigate = onOpen ?? parent.onOpen;
  const updateTitles = onTitles ?? parent.onTitles;
  const publish = useEffectEvent((source: string, summaries: Summary[]) => {
    if (source === scope && view.machineId) updateTitles(view.machineId, summaries);
  });
  const [state, set] = useState<{ scope: string; list: Summary[] }>();
  const list = state?.scope === scope ? state.list : [];
  function open(threadId: string) {
    const child = list.find((c) => c.threadId === threadId);
    if (child && sessionId && view.machineId)
      navigate({ machineId: view.machineId, sessionId, threadId }, child.title);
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
        publish(
          scope,
          result.filter((c) => c.sessionId === sessionId),
        );
        set({
          scope,
          list: result
            .filter((c) => c.sessionId === sessionId)
            .map((c, index) =>
              c.title.trim() && c.title.trim() !== "子会话"
                ? c
                : { ...c, title: "子会话 " + (index + 1) },
            ),
        });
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
      <Children.Provider
        value={{ list: position(list, view.rows), open, onOpen: navigate, onTitles: updateTitles }}
      >
        {children}
      </Children.Provider>
    </TranscriptActions.Provider>
  );
}

export function ChildPane({
  view,
  bridge,
  target,
}: {
  view: View;
  bridge: DesktopBridge;
  target: ChildTarget;
}) {
  const actions = useContext(TranscriptActions);
  const { machineId, sessionId } = target;
  if (!view.targetKey || !view.sessionId || machineId !== view.machineId || !bridge.subagents)
    return <div className="childNote">暂时无法读取子会话</div>;
  const pane = (
    <ChildDetail
      key={childTabId(target)}
      target={target}
      targetKey={view.targetKey}
      read={bridge.subagents}
      connected={view.connected && view.detail === "ready"}
    />
  );
  if (sessionId === view.sessionId) return pane;
  return (
    <ChildProvider
      view={{ ...view, sessionId, rows: [], turnActive: false }}
      bridge={bridge}
      visible
      callbacks={{
        ...actions,
        renderHTML: snapshotRenderer(
          bridge.files,
          { targetKey: view.targetKey, sessionId, scope: "side" },
          actions.htmlTheme ?? "light",
          view.connected,
        ),
      }}
    >
      {pane}
    </ChildProvider>
  );
}

function ChildDetail({
  target,
  targetKey,
  read,
  connected,
}: {
  target: ChildTarget;
  targetKey: string;
  read: NonNullable<DesktopBridge["subagents"]>;
  connected: boolean;
}) {
  const { list, open } = useContext(Children);
  const { threadId, sessionId } = target;
  const cacheKey = childTabId(target);
  const [detail, set] = useState(() => snapshots.get(cacheKey));
  const [error, fail] = useState(false);
  const [retry, refresh] = useState(0);
  const summary = list.find((c) => c.threadId === threadId);
  const status = summary?.status;
  const [reading] = useState<Reading>(
    () => readings.get(cacheKey) ?? { top: 0, follow: true, folds: {} },
  );
  const body = useRef<HTMLDivElement | null>(null);
  const bottom = useRef(reading.follow);
  const [away, setAway] = useState(!reading.follow);
  const [folds, setFolds] = useState(reading.folds);
  const loaded = !!detail;
  const observeBody = useCallback(
    (el: HTMLDivElement | null) => {
      if (!el) return;
      body.current = el;
      if (loaded && !reading.follow) el.scrollTop = reading.top;
      const disconnect = observeChildScroll(el, bottom);
      return () => {
        disconnect?.();
        body.current = null;
      };
    },
    [loaded, reading],
  );
  useEffect(() => {
    readings.delete(cacheKey);
    readings.set(cacheKey, reading);
    if (readings.size > 128) readings.delete(readings.keys().next().value ?? "");
    reading.folds = folds;
  }, [folds, cacheKey, reading]);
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
        if (!live) return;
        if (
          Array.isArray(next) ||
          next.summary.threadId !== threadId ||
          next.summary.sessionId !== sessionId
        )
          throw Error("wrong_subagent");
        snapshots.delete(cacheKey);
        snapshots.set(cacheKey, next);
        if (snapshots.size > 8) snapshots.delete(snapshots.keys().next().value ?? "");
        set(next);
        fail(false);
        if (isChildActive(next.summary.status)) timer = setTimeout(() => void poll(), 350);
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
    onOpenLink: (url, title) => actions.onOpenLink?.(url, title, sessionId),
  };
  const child = detail?.summary ?? summary;
  if (!child)
    return (
      <div className="childNote">
        {!connected ? (
          "设备已离线"
        ) : error ? (
          <Button onClick={() => refresh((n) => n + 1)}>重新读取详情</Button>
        ) : (
          <DelayedStatus>正在同步…</DelayedStatus>
        )}
      </div>
    );
  const ancestors: Summary[] = [];
  const seen = new Set([threadId]);
  let parent = child.parentThreadId;
  while (parent && !seen.has(parent)) {
    seen.add(parent);
    const ancestor = list.find((c) => c.threadId === parent);
    if (!ancestor) break;
    ancestors.unshift(ancestor);
    parent = ancestor.parentThreadId;
  }
  const items = detail?.items ?? [];
  const nested = list.filter((c) => c.parentThreadId === threadId);
  const generating = connected && !error && child.status === "running";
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
      <section className="childPane" aria-label="子会话详情">
        <header className="childHeader">
          <nav aria-label="子会话层级" className="childHeaderTitle">
            {ancestors.map((c) => (
              <span key={c.threadId} className="childCrumb">
                <button type="button" onClick={() => open(c.threadId)} title={c.title}>
                  {c.title}
                </button>
                <Icon name="chevron-right" size="xs" />
              </span>
            ))}
            <TruncatedText text={summary?.title ?? child.title} className="childHeaderTitleText" />
          </nav>
          <span className="childHeaderStatus" data-status={child.status}>
            <ChildStatusMark status={child.status} />
            <span>{labels[child.status]}</span>
            {(child.endedAt || child.status === "running") && (
              <>
                <span aria-hidden="true">·</span>
                <span className="childHeaderDuration">
                  <LiveDuration
                    startedAt={child.startedAt}
                    endedAt={child.endedAt}
                    running={child.status === "running"}
                    fallback=""
                  />
                </span>
              </>
            )}
          </span>
        </header>
        <div
          className="childBody"
          ref={observeBody}
          onScroll={(e) => {
            const el = e.currentTarget;
            fadeEdges(el);
            reading.top = el.scrollTop;
            reading.follow = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
            bottom.current = reading.follow;
            setAway(!reading.follow);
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
              <div
                className="codingTurn"
                data-child-thread={threadId}
                data-child-source={JSON.stringify([target.machineId, sessionId])}
                aria-busy={generating}
              >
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
        {away && (
          <button
            type="button"
            className="scrollToBottomBtn"
            aria-label="回到底部"
            onClick={() => {
              const el = body.current;
              if (el) {
                reading.follow = true;
                bottom.current = true;
                el.scrollTop = el.scrollHeight;
                setAway(false);
              }
            }}
          >
            <Icon name="arrow-down" size="sm" />
          </button>
        )}
      </section>
    </Tooltip.Provider>
  );
}
