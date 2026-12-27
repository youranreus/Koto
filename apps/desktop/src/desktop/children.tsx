import type { SubagentDetail as Detail, SubagentSummary as Summary } from "@koto/protocol";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import type { DesktopBridge, View } from "../access.ts";

import { RichMarkdown } from "../design/rich-content.tsx";
import { DelayedStatus } from "../design/waiting.tsx";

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
function SummaryCard({ child, depth }: { child: Summary; depth?: number }) {
  const { open } = useContext(Children);
  const end = child.endedAt
    ? Date.parse(child.endedAt)
    : child.status === "running"
      ? Date.now()
      : undefined;
  return (
    <button
      type="button"
      className="childCard"
      style={{ paddingLeft: 10 + 12 * (depth ?? 0) }}
      data-ended={child.status !== "running"}
      onClick={() => open(child.threadId)}
    >
      <span>{child.title}</span>
      <small>
        {labels[child.status]}
        {end !== undefined &&
          " · " + Math.max(0, Math.ceil((end - Date.parse(child.startedAt)) / 1000)) + " 秒"}
      </small>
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
export function ChildTree() {
  const { list } = useContext(Children);
  function branch(parent?: string, depth = 0): ReactNode {
    return list
      .filter((c) => c.parentThreadId === parent)
      .map((c) => (
        <div key={c.threadId}>
          <SummaryCard child={c} depth={depth} />
          {branch(c.threadId, depth + 1)}
        </div>
      ));
  }
  return list.length ? <div className="sessionInfoGroup">子会话{branch()}</div> : null;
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

export function ChildProvider({
  view,
  bridge,
  children,
  visible,
  side = false,
}: {
  view: View;
  bridge: DesktopBridge;
  children: ReactNode;
  visible: boolean;
  side?: boolean;
}) {
  const { sessionId, targetKey, connected } = view;
  const scope = JSON.stringify([view.machineId, targetKey, sessionId, visible]);
  const [state, set] = useState<{
    scope: string;
    list: Summary[];
    thread?: string | undefined;
    error?: boolean;
  }>();
  const [retry, refresh] = useState(0);
  const current = state?.scope === scope ? state : undefined;
  const list = current?.list ?? [];
  const active = list.find((c) => c.threadId === current?.thread);
  function open(thread?: string) {
    set({ scope, list, thread });
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: retry explicitly refreshes the summary.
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
    async function poll(sessionId: string, targetKey: string) {
      try {
        const result = await read({ sessionId, targetKey });
        if (!live || !Array.isArray(result)) return;
        set((prev) => ({
          scope,
          list: result.filter((c) => c.sessionId === sessionId),
          thread: prev?.scope === scope ? prev.thread : undefined,
        }));
        if (view.turnActive || result.some((c) => c.status === "running"))
          timer = setTimeout(() => void poll(sessionId, targetKey), 1000);
      } catch {
        if (live)
          set((prev) => ({
            ...prev,
            scope,
            list: prev?.scope === scope ? prev.list : [],
            error: true,
          }));
      }
    }
    void poll(sessionId, targetKey);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [
    scope,
    visible,
    sessionId,
    targetKey,
    bridge,
    connected,
    view.turnActive,
    view.detail,
    retry,
  ]);
  return (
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
      {current?.error && (
        <button className="childRetry" type="button" onClick={() => refresh((v) => v + 1)}>
          重新读取子会话
        </button>
      )}
    </Children.Provider>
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
  const scroll = useRef<HTMLDivElement>(null);
  const bottom = useRef(true);
  useLayoutEffect(() => {
    if (scroll.current && bottom.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  });
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.stopPropagation();
        close();
      }
    }
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [close]);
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
  const items = detail?.items ?? [];
  const nested = list.filter((c) => c.parentThreadId === threadId);
  return createPortal(
    <div role="presentation" className="childShade" data-side-chat={side ? "" : undefined}>
      <button className="childBackdrop" type="button" aria-label="关闭子会话" onClick={close} />
      <section className="childDialog" role="dialog" aria-label="子会话" aria-modal="true">
        <header className="childHeader">
          {child.parentThreadId && (
            <button type="button" onClick={() => open(child.parentThreadId!)}>
              返回上一级
            </button>
          )}
          <strong>{child.title}</strong>
          {labels[status]}
          <button type="button" onClick={close}>
            关闭
          </button>
        </header>
        <div
          className="childBody"
          ref={scroll}
          data-child-thread={threadId}
          onScroll={(e) => {
            const el = e.currentTarget;
            bottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
          }}
        >
          {!connected ? (
            "设备已离线"
          ) : error ? (
            <button type="button" onClick={() => refresh((n) => n + 1)}>
              重新读取详情
            </button>
          ) : !detail ? (
            <DelayedStatus>正在同步…</DelayedStatus>
          ) : null}
          {detail?.description && <p>{detail.description}</p>}
          {detail && (detail.partial || !items.length) && <p>智能体只提供了部分执行记录。</p>}
          {items.map((item) => {
            if (item.kind === "child") {
              const nestedChild = nested.find((c) => c.threadId === item.threadId);
              return nestedChild ? <SummaryCard key={item.id} child={nestedChild} /> : null;
            }
            const markdown = (
              <RichMarkdown
                text={item.text}
                streaming={status === "running"}
                callbacks={{ sessionKind: "coding", offline: !connected }}
              />
            );
            if (item.kind === "text") return <section key={item.id}>{markdown}</section>;
            if (item.kind === "error")
              return (
                <section key={item.id}>
                  <strong>出现错误</strong>
                  <p>{item.text}</p>
                </section>
              );
            return (
              <details key={item.id}>
                <summary>
                  {item.title ??
                    { thinking: "思考", tool: "工具调用", diff: "文件变更" }[item.kind]}
                </summary>
                {item.kind === "thinking" ? markdown : <pre>{item.text}</pre>}
              </details>
            );
          })}
          {nested
            .filter((c) => !items.some((i) => i.kind === "child" && i.threadId === c.threadId))
            .map((c) => (
              <SummaryCard key={c.threadId} child={c} />
            ))}
        </div>
      </section>
    </div>,
    document.body,
  );
}
