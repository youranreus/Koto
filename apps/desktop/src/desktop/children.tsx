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
  discovery: "loading" | "ready" | "failed";
  retryDiscovery: () => void;
  list: Child[];
  open: (id: string) => void;
  onOpen: OpenChild;
  onTitles: RefreshChildTitles;
}>({
  discovery: "loading",
  retryDiscovery: () => {},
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
  const preview = child.preview?.trim();
  const showStatus = !running && child.status !== "completed";
  const hasDuration = Boolean(child.endedAt || running);

  return (
    <button
      type="button"
      className="childCard"
      data-status={child.status}
      data-ended={ended}
      aria-label={[child.title, labels[child.status], preview].filter(Boolean).join("，")}
      onClick={() => open(child.threadId)}
    >
      <span className="childCardLead">
        <ChildStatusMark status={child.status} />
      </span>
      <span className="childCardBody">
        <span className="childCardTop">
          <TruncatedText text={child.title} className="childCardTitle" />
          <span className="childCardRight">
            {showStatus && <span className="childCardStatus">{labels[child.status]}</span>}
            {hasDuration && (
              <span className="childCardDuration">
                <LiveDuration
                  startedAt={child.startedAt}
                  endedAt={child.endedAt}
                  running={running}
                  fallback=""
                />
              </span>
            )}
            <span className="childCardChevron" aria-hidden="true">
              <Icon name="chevron-right" size="xs" />
            </span>
          </span>
        </span>
        {preview && (
          <span className="childCardBottom">
            <TruncatedText text={preview} className="childCardPreview" />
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

function ChildRows({ list, open }: { list: Summary[]; open: (child: Summary) => void }) {
  const active = list.filter((c) => isChildActive(c.status));
  const ended = list.filter((c) => !isChildActive(c.status));
  if (!list.length) return null;

  function rows(group: Summary[]) {
    const key = (c: Summary, thread = c.threadId) => JSON.stringify([c.sessionId, thread]);
    const ids = new Set(group.map((c) => key(c)));
    const branches = new Map<string | undefined, Child[]>();
    const sorted = [...group].sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
    for (const c of sorted) {
      const parent =
        c.parentThreadId && ids.has(key(c, c.parentThreadId))
          ? key(c, c.parentThreadId)
          : undefined;
      const siblings = branches.get(parent) ?? [];
      siblings.push(c);
      branches.set(parent, siblings);
    }
    function branch(parent?: string, depth = 0): ReactNode {
      return branches.get(parent)?.map((c) => {
        const running = c.status === "running";
        return (
          <div key={key(c)} className="childNestedWrap">
            <button
              type="button"
              className="sessionInfoActionRow childRow"
              data-status={c.status}
              style={{ paddingLeft: 8 + Math.min(depth, 4) * 14 }}
              aria-label={c.title + "，" + labels[c.status]}
              onClick={() => open(c)}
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
            {branch(key(c), depth + 1)}
          </div>
        );
      });
    }
    return branch();
  }
  return (
    <div className="childGroupStack">
      {rows(active)}
      {active.length > 0 && ended.length > 0 && <hr className="childEndedDivider" />}
      {rows(ended)}
    </div>
  );
}

export function ChildTree({ tool: _tool }: { tool?: Tool }) {
  const { list, open } = useContext(Children);
  const active = list.filter((c) => isChildActive(c.status));
  if (!list.length) return null;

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
          <ChildRows list={list} open={(child) => open(child.threadId)} />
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
function titledChildren(result: Summary[], sessionId: string) {
  return result
    .filter((c) => c.sessionId === sessionId)
    .map((c, index) =>
      c.title.trim() && c.title.trim() !== "子会话" ? c : { ...c, title: "子会话 " + (index + 1) },
    );
}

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
  const [retry, refresh] = useState(0);
  const [state, set] = useState<{ scope: string; list: Summary[]; failed?: boolean }>();
  const list = state?.scope === scope ? state.list : [];
  function open(threadId: string) {
    const child = list.find((c) => c.threadId === threadId);
    if (child && sessionId && view.machineId)
      navigate({ machineId: view.machineId, sessionId, threadId }, child.title);
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: manual retry restarts discovery.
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
          list: titledChildren(result, sessionId),
        });
        if (view.turnActive || result.some((c) => c.status === "running"))
          timer = setTimeout(() => void poll(sessionId, targetKey), 1000);
      } catch {
        // Background discovery must never overlay unrelated workbench tabs.
        if (!live) return;
        set((previous) => ({
          scope,
          list: previous?.scope === scope ? previous.list : [],
          failed: true,
        }));
        if (retryDelay > 8000) return;
        timer = setTimeout(() => void poll(sessionId, targetKey), retryDelay);
        retryDelay *= 2;
      }
    }
    void poll(sessionId, targetKey);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [
    scope,
    retry,
    visible,
    sessionId,
    targetKey,
    bridge,
    connected,
    view.turnActive,
    view.detail,
  ]);
  return (
    <TranscriptActions.Provider value={callbacks ?? inherited}>
      <Children.Provider
        value={{
          discovery: state?.scope !== scope ? "loading" : state.failed ? "failed" : "ready",
          retryDiscovery: () => refresh((n) => n + 1),
          list: position(list, view.rows),
          open,
          onOpen: navigate,
          onTitles: updateTitles,
        }}
      >
        {children}
      </Children.Provider>
    </TranscriptActions.Provider>
  );
}

export function ChildPicker({
  view,
  bridge,
  sides,
}: {
  view: View;
  bridge: DesktopBridge;
  sides: NonNullable<NonNullable<View["directory"]>["sides"]>;
}) {
  const { onOpen, list: main, discovery, retryDiscovery } = useContext(Children);
  const { machineId, sessionId, targetKey, connected } = view;
  const read = bridge.subagents;
  const [retry, refresh] = useState(0);
  const scope = JSON.stringify([machineId, sessionId, targetKey, retry]);
  const owners = JSON.stringify(
    sides.map((s) => [
      s.sessionId,
      s.status === "running" || s.status === "awaiting_approval" || !!s.pending,
    ]),
  );
  const [state, set] = useState<{
    scope: string;
    owners: string;
    list: Summary[];
    failed: boolean;
  }>();
  useEffect(() => {
    if (!connected || !targetKey || !sessionId || !read || view.detail !== "ready") return;
    const history: [string, boolean][] = JSON.parse(owners);
    const load = (sessionId: string) => read({ targetKey, sessionId });
    const summaries = new Map<string, Summary[]>();
    const failed = new Set<string>();
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    async function update(queue: [string, boolean][]) {
      // Historical side chats need one read. Limit simultaneous requests to the device.
      async function worker() {
        while (live && queue.length) {
          const entry = queue.shift();
          if (!entry) return;
          const [id] = entry;
          try {
            const result = await load(id);
            if (!Array.isArray(result)) throw new Error("wrong_subagent_list");
            summaries.set(id, titledChildren(result, id));
            failed.delete(id);
          } catch {
            failed.add(id);
          }
        }
      }
      await Promise.all(Array.from({ length: Math.min(4, queue.length) }, worker));
      if (!live) return;
      set({
        scope,
        owners,
        list: history.flatMap(([id]) => summaries.get(id) ?? []),
        failed: failed.size > 0,
      });
      const active = history.filter(
        ([id, busy]) => busy || summaries.get(id)?.some((c) => c.status === "running"),
      );
      if (active.length) timer = setTimeout(() => void update(active), 1000);
    }
    void update([...history]);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [scope, owners, connected, sessionId, targetKey, read, view.detail]);

  if (!machineId || !sessionId || !targetKey || !read)
    return <div className="childNote">暂时无法读取子会话</div>;
  const current = state?.scope === scope && state.owners === owners ? state : undefined;
  const list = [...main, ...(current?.list ?? [])];
  const notice = !connected ? (
    "设备已离线"
  ) : discovery === "failed" || current?.failed ? (
    <>
      <span>{list.length ? "部分子会话未能加载" : "未能加载子会话"}</span>
      <Button
        size="sm"
        variant="ghost"
        onClick={() => {
          retryDiscovery();
          refresh((n) => n + 1);
        }}
      >
        重试
      </Button>
    </>
  ) : !current || discovery === "loading" ? (
    <DelayedStatus>正在同步…</DelayedStatus>
  ) : null;
  return (
    <section className="sideHistory childPicker" aria-label="子会话列表">
      {list.length ? (
        <>
          <div className="sideHistoryHeader">
            <h3>子会话</h3>
          </div>
          <ChildRows
            list={list}
            open={(c) =>
              onOpen({ machineId, sessionId: c.sessionId, threadId: c.threadId }, c.title)
            }
          />
          {notice && <div className="childNote">{notice}</div>}
        </>
      ) : (
        <div className="sideHistoryEmpty">
          {notice ?? (
            <>
              <Icon name="git-fork" size="lg" />
              <span>暂无子会话</span>
            </>
          )}
        </div>
      )}
    </section>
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
  const { list } = useContext(Children);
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
        // A native final message can arrive after the completion status.
        timer = setTimeout(() => void poll(), isChildActive(next.summary.status) ? 350 : 2000);
      } catch {
        if (!live) return;
        fail(true);
        timer = setTimeout(() => void poll(), 3000);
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
  const syncStatus = !connected ? (
    "设备已离线"
  ) : error ? (
    <Button onClick={() => refresh((n) => n + 1)}>重试</Button>
  ) : !detail ? (
    <DelayedStatus>正在同步…</DelayedStatus>
  ) : null;
  if (!child) return <div className="childNote">{syncStatus}</div>;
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
            {syncStatus}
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
            {detail?.gap ? (
              <div className="childNote" role="alert">
                部分执行记录缺失
              </div>
            ) : detail?.partial && child.status === "completed" && items.length > 0 ? (
              <div className="childNote historyHint">部分历史记录不可用</div>
            ) : detail?.partial && !generating ? (
              <div className="childNote">执行记录不完整</div>
            ) : detail && !items.length && connected && !error ? (
              generating ? (
                <DelayedStatus>正在处理…</DelayedStatus>
              ) : (
                <div className="childNote">暂无执行记录</div>
              )
            ) : null}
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
