import { Button, ContextMenu, Icon, MachineIcon } from "@koto/design";
import {
  Fragment,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { AssistantAvatar } from "../desktop/assistant-avatar.tsx";
import type { computeDeviceFooter } from "../desktop/assistant-controller.ts";
import { UpdateBadge, UpdateShortcut } from "../desktop/software-update.tsx";
import { HarnessMark } from "./harness-meta.tsx";
import type { Session } from "./scenes.ts";

export type SessionStatusAction = "settle" | "reopen";

const UNREAD_COMPLETED_STORAGE_KEY = "koto:unread-completed-sessions";

function isWorking(session: Session) {
  return session.running || session.sideRunningSinceMs !== undefined;
}

// Main-session read progress cannot acknowledge a separate side chat.
function sideUnreadKey(id: string) {
  return JSON.stringify(["side", id]);
}

function readStoredUnreadIds(): Set<string> {
  try {
    const raw = window.localStorage.getItem(UNREAD_COMPLETED_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((item): item is string => typeof item === "string"));
  } catch {
    return new Set();
  }
}

function writeStoredUnreadIds(ids: ReadonlySet<string>): void {
  try {
    if (ids.size === 0) window.localStorage.removeItem(UNREAD_COMPLETED_STORAGE_KEY);
    else window.localStorage.setItem(UNREAD_COMPLETED_STORAGE_KEY, JSON.stringify([...ids]));
  } catch {
    // Ignore storage quota / private mode failures.
  }
}

function formatWorkingElapsed(elapsedMs: number): string {
  const seconds = Math.max(1, Math.floor(Math.max(0, elapsedMs) / 1000));
  if (seconds < 60) return `工作中 ${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `工作中 ${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  return `工作中 ${hours} 小时`;
}

function bindHistoryFade(list: HTMLDivElement | null) {
  const rows = list?.firstElementChild;
  if (!list || !rows) return;
  const update = () => {
    const { scrollTop, scrollHeight, clientHeight } = list;
    const max = Math.max(0, scrollHeight - clientHeight);
    const top = Math.min(max, Math.max(0, scrollTop));
    const depth = Math.min(20, clientHeight / 4);
    list.style.setProperty("--history-fade-top", `${Math.min(depth, top)}px`);
    list.style.setProperty("--history-fade-bottom", `${Math.min(depth, max - top)}px`);
  };
  update();
  const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(update);
  observer?.observe(list);
  observer?.observe(rows);
  list.addEventListener("scroll", update, { passive: true });
  return () => {
    observer?.disconnect();
    list.removeEventListener("scroll", update);
  };
}

function HistoryList({ className, children }: { className: string; children: ReactNode }) {
  return (
    <div ref={bindHistoryFade} className={`${className} koto-scroll-area`}>
      <div className="historyRows">{children}</div>
    </div>
  );
}

export type DraftRow = {
  id: string;
  title: string;
  project: { name: string; device: string };
  time: string;
  selected: boolean;
  targetKey: string | undefined;
  resume: () => void;
  discard: () => void;
};

export function Navigation({
  sessions,
  active,
  name,
  select,
  create,
  add,
  offline,
  settings,
  openSearch,
  onToggleStatus,
  onRenameSession,
  onDeleteSession,
  onHandoffSession,
  pendingStatusIds,
  connected,
}: {
  connected?: {
    draftRows?: DraftRow[];
    deviceFooter: ReturnType<typeof computeDeviceFooter>;
    busy: boolean;
    requestPending: boolean;
    canAdd: boolean;
    onSelectAssistant?: (() => void) | undefined;
    assistantAvatar?: string | undefined;
    assistantSidebar?:
      | {
          readonly paired: boolean;
          readonly online: boolean;
          readonly pendingProposals: number;
          readonly globalLocked: boolean;
          readonly running: boolean;
          readonly attention: boolean;
        }
      | undefined;
  };
  sessions: Session[];
  active: string;
  name: string;
  select: (id: string) => void;
  create: () => void;
  add: () => void;
  offline: boolean;
  settings: (section?: string) => void;
  openSearch: () => void;
  onToggleStatus?: ((id: string, action: SessionStatusAction) => void) | undefined;
  onRenameSession?: ((id: string, title: string) => void | Promise<void>) | undefined;
  onDeleteSession?: ((session: Session) => void) | undefined;
  onHandoffSession?: ((session: Session) => void) | undefined;
  pendingStatusIds?: ReadonlySet<string> | undefined;
}) {
  const footer =
    connected?.deviceFooter ??
    (offline
      ? { status: "offline", label: "设备未连接" }
      : { status: "connected", label: "2 台设备已连接" });
  // In live Desktop mode, collapse "已完成" at the bottom above the footer (T3 Code layout).
  const [settledExpanded, setSettledExpanded] = useState(!connected);
  const [workingExpanded, setWorkingExpanded] = useState(true);
  const [suppressHover, setSuppressHover] = useState(false);
  const [unreadCompletedIds, setUnreadCompletedIds] = useState<ReadonlySet<string>>(() =>
    connected ? readStoredUnreadIds() : new Set(),
  );
  const [editingSessionId, setEditingSessionId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [optimisticTitles, setOptimisticTitles] = useState<
    Record<string, { baseline: string; title: string }>
  >({});
  const renameOriginalRef = useRef("");
  const renameCommittedRef = useRef(false);
  const startingInlineRenameRef = useRef(false);
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const lastPointerRef = useRef<{ x: number; y: number } | null>(null);
  const runningSinceRef = useRef(new Map<string, number>());
  const prevRunningIdsRef = useRef<Map<string, boolean> | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Sessions needing approval, answer, or intervention always belong to "需要关注"
  // even while their turn is actively waiting on user input.
  const attentionRows = sessions.filter((s) => s.group === "需要关注");
  const drafts = connected?.draftRows ?? [];
  const activeRows = sessions.filter((s) => s.group === "进行中" && !isWorking(s));
  const workingRows = sessions.filter((s) => s.group === "进行中" && isWorking(s));
  // Keep the last displayed order across activity updates. New arrivals share first
  // place so stable sort preserves their directory order within the incoming batch.
  const workingOrder = useRef(new Map<string, number>());
  const ranks = workingOrder.current;
  workingRows.sort(
    (a, b) =>
      (ranks.get(a.id) ?? (a.replacesId ? ranks.get(a.replacesId) : undefined) ?? -1) -
      (ranks.get(b.id) ?? (b.replacesId ? ranks.get(b.replacesId) : undefined) ?? -1),
  );
  useLayoutEffect(() => {
    workingOrder.current = new Map(workingRows.map((row, index) => [row.id, index]));
  }, [workingRows]);
  const settledRows = sessions.filter((s) => s.group === "已完成");

  // Track read/unread completion state when a generating session finishes and returns
  // to the upper list. A session finishing while inactive or while the window is unfocused
  // is marked unread ("已生成"); selecting it, restarting it, or settling it marks it read.
  const markSessionRead = useCallback(
    (id: string) => {
      setUnreadCompletedIds((prev) => {
        if (!prev.has(id) && !prev.has(sideUnreadKey(id))) return prev;
        const next = new Set(prev);
        next.delete(id);
        next.delete(sideUnreadKey(id));
        if (connected) writeStoredUnreadIds(next);
        return next;
      });
    },
    [connected],
  );

  useEffect(() => {
    const currentRunning = new Map(
      workingRows.map((s) => [s.id, s.sideRunningSinceMs !== undefined] as const),
    );
    const prevRunning = prevRunningIdsRef.current;
    prevRunningIdsRef.current = currentRunning;
    if (prevRunning === null) return;

    const windowUnfocused =
      typeof document !== "undefined" &&
      (document.visibilityState !== "visible" || !document.hasFocus());
    const validIds = new Set(sessions.flatMap((s) => [s.id, sideUnreadKey(s.id)]));

    setUnreadCompletedIds((prev) => {
      let changed = false;
      const next = new Set(prev);
      for (const id of prev) {
        if (!validIds.has(id)) {
          next.delete(id);
          changed = true;
        }
      }
      for (const s of sessions) {
        if (s.creation) continue;
        const sideKey = sideUnreadKey(s.id);
        if (isWorking(s) || s.group === "已完成") {
          if (next.delete(sideKey)) changed = true;
          if (next.delete(s.id)) changed = true;
          continue;
        }
        if (prevRunning.has(s.id)) {
          const shouldMarkUnread = s.id !== active || windowUnfocused;
          const key = prevRunning.get(s.id) ? sideKey : s.id;
          if (shouldMarkUnread && !next.has(key)) {
            next.add(key);
            changed = true;
          }
        }
      }
      if (!changed) return prev;
      if (connected) writeStoredUnreadIds(next);
      return next;
    });
  }, [sessions, workingRows, active, connected]);

  // Selecting an unread completed session marks it read immediately.
  const prevActiveRef = useRef(active);
  useEffect(() => {
    if (prevActiveRef.current !== active) {
      prevActiveRef.current = active;
      if (active) markSessionRead(active);
    }
  }, [active, markSessionRead]);

  // If the currently active session finished while the window was unfocused,
  // clear its unread badge once the user interacts inside the focused window.
  const activeIsUnread = Boolean(
    active && (unreadCompletedIds.has(active) || unreadCompletedIds.has(sideUnreadKey(active))),
  );
  useEffect(() => {
    if (!activeIsUnread) return;
    const clearActiveOnInteract = () => {
      if (document.visibilityState === "visible" && document.hasFocus()) {
        markSessionRead(active);
      }
    };
    window.addEventListener("pointerdown", clearActiveOnInteract, { passive: true });
    window.addEventListener("keydown", clearActiveOnInteract, { passive: true });
    return () => {
      window.removeEventListener("pointerdown", clearActiveOnInteract);
      window.removeEventListener("keydown", clearActiveOnInteract);
    };
  }, [active, activeIsUnread, markSessionRead]);

  // Keep a stable start timestamp for each working session so intermediate activity updates
  // never reset the elapsed timer, and tick once per second only while sessions are working.
  const timedRows = sessions.filter(isWorking);
  const workingIds = new Set(timedRows.map((s) => s.id));
  for (const s of timedRows) {
    if (!runningSinceRef.current.has(s.id) && s.replacesId) {
      const inherited = runningSinceRef.current.get(s.replacesId);
      if (inherited !== undefined) runningSinceRef.current.set(s.id, inherited);
    }
  }
  for (const id of runningSinceRef.current.keys()) {
    if (!workingIds.has(id)) runningSinceRef.current.delete(id);
  }
  for (const s of timedRows) {
    const existing = runningSinceRef.current.get(s.id);
    const mainStart =
      typeof s.runningSinceMs === "number" && Number.isFinite(s.runningSinceMs)
        ? s.runningSinceMs
        : undefined;
    const candidate =
      s.sideRunningSinceMs === undefined
        ? mainStart
        : Math.min(mainStart ?? Infinity, s.sideRunningSinceMs);
    if (existing === undefined) {
      runningSinceRef.current.set(s.id, candidate ?? Date.now());
    } else if (candidate !== undefined && candidate < existing) {
      runningSinceRef.current.set(s.id, candidate);
    }
  }

  const hasWorking = timedRows.length > 0;
  useEffect(() => {
    if (!hasWorking) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [hasWorking]);

  // Even when a bottom group is collapsed, always expose the currently selected session
  // directly beneath the collapsed group header (applies to both 工作中 and 已完成).
  const visibleWorkingRows = workingExpanded
    ? workingRows
    : workingRows.filter((s) => s.id === active);
  const visibleSettledRows = settledExpanded
    ? settledRows
    : settledRows.filter((s) => s.id === active);

  const handleStatusClick = (
    event: React.MouseEvent<HTMLButtonElement>,
    id: string,
    action: SessionStatusAction,
  ) => {
    event.stopPropagation();
    event.currentTarget.blur();
    lastPointerRef.current = { x: event.clientX, y: event.clientY };
    setSuppressHover(true);
    onToggleStatus?.(id, action);
  };

  const handleContainerPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!suppressHover) return;
    const prev = lastPointerRef.current;
    if (!prev || Math.hypot(event.clientX - prev.x, event.clientY - prev.y) >= 3) {
      setSuppressHover(false);
      lastPointerRef.current = null;
    }
  };

  useEffect(() => {
    if (!editingSessionId) return;
    let cancelled = false;
    const focusInput = () => {
      if (cancelled) return;
      const input = renameInputRef.current;
      if (!input) return;
      input.focus({ preventScroll: true });
      input.select();
    };
    const raf = requestAnimationFrame(focusInput);
    const timer = window.setTimeout(focusInput, 40);
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      window.clearTimeout(timer);
    };
  }, [editingSessionId]);

  const startInlineRename = (target: Session, displayTitle: string) => {
    startingInlineRenameRef.current = true;
    renameOriginalRef.current = displayTitle;
    renameCommittedRef.current = false;
    setRenameDraft(displayTitle);
    setEditingSessionId(target.id);
  };

  const cancelInlineRename = () => {
    renameCommittedRef.current = true;
    startingInlineRenameRef.current = false;
    setEditingSessionId(null);
  };

  const commitInlineRename = (targetId: string, serverBaseline: string) => {
    if (renameCommittedRef.current) return;
    renameCommittedRef.current = true;
    startingInlineRenameRef.current = false;
    const trimmed = renameDraft.trim();
    const original = renameOriginalRef.current.trim();
    setEditingSessionId(null);
    if (!trimmed || trimmed === original) return;
    setOptimisticTitles((prev) => ({
      ...prev,
      [targetId]: { baseline: serverBaseline, title: trimmed },
    }));
    void onRenameSession?.(targetId, trimmed);
  };

  const renderSessionRow = (s: Session | DraftRow, compact = false) => {
    const draft = "resume" in s;
    const isSettled = !draft && s.group === "已完成";
    const isEditing = !draft && editingSessionId === s.id;
    const optimistic = draft ? undefined : optimisticTitles[s.id];
    const displayTitle = optimistic && optimistic.baseline === s.title ? optimistic.title : s.title;
    const isPendingStatus = !draft && Boolean(pendingStatusIds?.has(s.id));
    const action: SessionStatusAction = isSettled ? "reopen" : "settle";
    // Keep the timestamp swap stable during transient busy states.
    const actionUnavailable =
      !draft && Boolean(s.online === false || (!isSettled && (s.running || s.attention)));
    const actionBlocked = Boolean(actionUnavailable || connected?.busy || isPendingStatus);
    const actionTitle = draft ? "废弃草稿" : isSettled ? "重新打开" : "标记为已完成";
    const isCreation = !draft && Boolean(s.creation);
    const canTransition = draft || (!isCreation && Boolean(onToggleStatus));
    const hasContextMenu =
      !draft && !isCreation && Boolean(onToggleStatus || onRenameSession || onDeleteSession);
    const runningSince =
      !draft && isWorking(s) ? (runningSinceRef.current.get(s.id) ?? nowMs) : undefined;
    const isUnreadCompleted =
      !draft &&
      !isWorking(s) &&
      !isSettled &&
      (unreadCompletedIds.has(sideUnreadKey(s.id)) ||
        (s.syncedUnread ?? unreadCompletedIds.has(s.id)));

    const rowBody = (
      <>
        <span>
          {isEditing ? (
            <input
              ref={renameInputRef}
              type="text"
              className="sessionInlineRenameInput"
              aria-label="会话标题"
              value={renameDraft}
              onChange={(e) => setRenameDraft(e.target.value)}
              onBlur={() => commitInlineRename(s.id, s.title)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  commitInlineRename(s.id, s.title);
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  cancelInlineRename();
                }
              }}
            />
          ) : (
            <span>{displayTitle}</span>
          )}
          {runningSince !== undefined ? (
            <small className="sessionTime sessionWorkingTime">
              <span className="sessionWorkingSpinner" aria-hidden="true">
                <Icon name="circle-dashed" size="xs" />
              </span>
              <span>{formatWorkingElapsed(nowMs - runningSince)}</span>
            </small>
          ) : (
            <small className={`sessionTime ${isUnreadCompleted ? "sessionCompletedUnread" : ""}`}>
              {isUnreadCompleted ? "已生成" : s.time}
            </small>
          )}
        </span>
        <small>
          <span>
            {s.project.name} · {s.project.device}
          </span>
          <span className="sessionIndicators">
            {!draft && s.attention ? (
              <span
                className="sessionAttentionDot"
                role="img"
                aria-label="需要关注"
                title="需要关注"
              />
            ) : null}
            {!draft && <HarnessMark tool={s.tool} size={15} />}
          </span>
        </small>
      </>
    );

    const rowInner = (
      <div
        className={`sessionRow ${compact ? "sessionRowCompact" : ""} ${
          isPendingStatus ? "sessionRowPending" : ""
        }`}
        data-session-id={draft ? undefined : s.id}
        data-draft-id={draft ? s.id : undefined}
        data-session-status={draft ? "进行中" : s.group}
        data-unread-completed={isUnreadCompleted ? "true" : undefined}
      >
        {isEditing ? (
          <div className="session sessionEditing" aria-current={active === s.id}>
            {rowBody}
          </div>
        ) : (
          <button
            type="button"
            aria-disabled={connected?.requestPending || undefined}
            className="session"
            aria-current={draft ? s.selected : active === s.id}
            onClick={(event) => {
              if (!draft) markSessionRead(s.id);
              if (event.detail > 0) event.currentTarget.blur();
              if (connected?.requestPending) return;
              if (draft) {
                if (!connected?.busy) s.resume();
              } else select(s.id);
            }}
          >
            {rowBody}
          </button>
        )}
        {canTransition && !isEditing && (
          <button
            type="button"
            className="sessionStatusAction"
            disabled={actionUnavailable}
            aria-disabled={actionBlocked || undefined}
            data-discard-draft={draft ? s.id : undefined}
            data-target-key={draft ? s.targetKey : undefined}
            aria-label={draft ? actionTitle : `${actionTitle} ${displayTitle}`}
            title={
              !draft && !isSettled && s.running
                ? "会话工作中，完成后可标记"
                : !draft && !isSettled && s.attention
                  ? "请先处理待办或异常后再标记完成"
                  : actionTitle
            }
            onClick={(event) => {
              if (actionBlocked) return;
              if (draft) s.discard();
              else handleStatusClick(event, s.id, action);
            }}
          >
            <Icon name={draft ? "x" : isSettled ? "undo-2" : "check"} size="xs" />
          </button>
        )}
      </div>
    );

    const rowNode = hasContextMenu ? (
      <ContextMenu.Root>
        <ContextMenu.Trigger asChild>{rowInner}</ContextMenu.Trigger>
        <ContextMenu.Content
          onCloseAutoFocus={(event) => {
            if (startingInlineRenameRef.current) {
              event.preventDefault();
              startingInlineRenameRef.current = false;
            }
          }}
        >
          {onRenameSession && (
            <ContextMenu.Item
              disabled={Boolean(s.online === false || connected?.busy || isPendingStatus)}
              onSelect={() => {
                if (s.online !== false && !connected?.busy && !isPendingStatus) {
                  startInlineRename(s, displayTitle);
                }
              }}
            >
              <Icon name="pencil" size="sm" />
              <span>重命名</span>
            </ContextMenu.Item>
          )}
          {canTransition && (
            <ContextMenu.Item
              disabled={actionBlocked}
              onSelect={() => {
                if (!actionBlocked) {
                  setSuppressHover(true);
                  lastPointerRef.current = null;
                  onToggleStatus?.(s.id, action);
                }
              }}
            >
              <Icon name={isSettled ? "undo-2" : "check"} size="sm" />
              <span>{actionTitle}</span>
            </ContextMenu.Item>
          )}
          {onHandoffSession && (
            <ContextMenu.Item
              disabled={Boolean(s.online === false || connected?.busy || isPendingStatus)}
              onSelect={() => {
                if (s.online !== false && !connected?.busy && !isPendingStatus) {
                  onHandoffSession(s);
                }
              }}
            >
              <Icon name="arrow-left-right" size="sm" />
              <span>交接会话…</span>
            </ContextMenu.Item>
          )}
          {onDeleteSession && (
            <>
              <ContextMenu.Separator />
              <ContextMenu.Item
                disabled={Boolean(s.online === false || connected?.busy || isPendingStatus)}
                onSelect={() => {
                  if (s.online !== false && !connected?.busy && !isPendingStatus) {
                    onDeleteSession(s);
                  }
                }}
              >
                <Icon name="trash" size="sm" />
                <span>删除会话…</span>
              </ContextMenu.Item>
            </>
          )}
        </ContextMenu.Content>
      </ContextMenu.Root>
    ) : (
      rowInner
    );

    return <Fragment key={s.id}>{rowNode}</Fragment>;
  };

  return (
    <nav aria-label="会话导航">
      <div className="navTools">
        <Button
          shape="circle"
          variant="secondary"
          className="navCircleBtn"
          disabled={connected?.busy && !connected.requestPending}
          aria-label="搜索会话"
          title="搜索会话（⌘K）"
          onClick={openSearch}
        >
          <Icon name="search" size="base" />
        </Button>
        <Button
          shape="circle"
          variant="secondary"
          className="navCircleBtn"
          disabled={connected?.busy && !connected.requestPending}
          aria-disabled={connected?.busy}
          aria-label="新建会话"
          onClick={connected?.busy ? undefined : create}
        >
          <Icon name="plus" size="base" />
        </Button>
      </div>
      {(!connected || connected.assistantSidebar?.paired) && (
        <button
          type="button"
          className="mind"
          data-sidebar-mind="true"
          aria-current={active === "mind" || active === "kanban" ? "page" : undefined}
          onClick={() => {
            if (connected?.onSelectAssistant) connected.onSelectAssistant();
            else select("mind");
          }}
        >
          <span className="avatar">
            <AssistantAvatar size={56} avatar={connected?.assistantAvatar} />
            {(() => {
              const mindOnline = connected ? Boolean(connected.assistantSidebar?.online) : !offline;
              return (
                <span
                  className={mindOnline ? "online" : "offline"}
                  role="img"
                  aria-label={mindOnline ? "在线" : "离线"}
                />
              );
            })()}
          </span>
          <strong className="mindName">{name}</strong>
          {connected?.assistantSidebar?.globalLocked && (
            <span className="mindStatusBadge danger" title="已全局紧急停止">
              <Icon name="lock" size="xs" />
            </span>
          )}
          {connected?.assistantSidebar && connected.assistantSidebar.pendingProposals > 0 && (
            <span
              className="mindStatusBadge attention"
              title={`${connected.assistantSidebar.pendingProposals} 条待审批派发`}
            >
              {connected.assistantSidebar.pendingProposals}
            </span>
          )}
        </button>
      )}

      <div
        className="historyContainer history koto-scroll-area"
        data-suppress-hover={suppressHover ? "true" : undefined}
        onPointerMove={handleContainerPointerMove}
        onPointerLeave={() => {
          setSuppressHover(false);
          lastPointerRef.current = null;
        }}
      >
        <div className="historyTop">
          {attentionRows.length > 0 && (
            <section data-session-group="需要关注">
              <h4 className="historyGroupHead">
                <span>需要关注</span>
                <span className="historyGroupCount">{attentionRows.length}</span>
              </h4>
              <HistoryList className="historyGroupList">
                {attentionRows.map((s) => renderSessionRow(s))}
              </HistoryList>
            </section>
          )}
          {activeRows.length + drafts.length > 0 && (
            <section data-session-group="进行中">
              <h4 className="historyGroupHead">
                <span>进行中</span>
                <span className="historyGroupCount">{activeRows.length + drafts.length}</span>
              </h4>
              <HistoryList className="historyGroupList">
                {drafts.map((row) => renderSessionRow(row))}
                {activeRows.map((s) => renderSessionRow(s))}
              </HistoryList>
            </section>
          )}
          {!sessions.length && !drafts.length && (
            <div className="empty">
              <Icon name="messages" size="xl" />
              还没有会话
              <Button size="sm" disabled={connected?.busy} onClick={create}>
                新建会话
              </Button>
            </div>
          )}
        </div>

        {(workingRows.length > 0 || settledRows.length > 0) && (
          <div className="historyDock">
            {workingRows.length > 0 && (
              <section className="historyDockGroup" data-session-group="工作中">
                <button
                  type="button"
                  className="historyDockToggle"
                  aria-expanded={workingExpanded}
                  onClick={() => setWorkingExpanded((v) => !v)}
                >
                  <span className="historyDockTitle">工作中</span>
                  <span className="historyDockMeta">
                    <span className="historyGroupCount">{workingRows.length}</span>
                    <Icon name={workingExpanded ? "chevron-down" : "chevron-right"} size="xs" />
                  </span>
                </button>
                {visibleWorkingRows.length > 0 && (
                  <HistoryList className="historyDockList">
                    {visibleWorkingRows.map((s) => renderSessionRow(s))}
                  </HistoryList>
                )}
              </section>
            )}

            {settledRows.length > 0 && (
              <section className="historyDockGroup" data-session-group="已完成">
                <button
                  type="button"
                  className="historyDockToggle"
                  aria-expanded={settledExpanded}
                  onClick={() => setSettledExpanded((v) => !v)}
                >
                  <span className="historyDockTitle">已完成</span>
                  <span className="historyDockMeta">
                    <span className="historyGroupCount">{settledRows.length}</span>
                    <Icon name={settledExpanded ? "chevron-down" : "chevron-right"} size="xs" />
                  </span>
                </button>
                {visibleSettledRows.length > 0 && (
                  <HistoryList className="historyDockList">
                    {visibleSettledRows.map((s) => renderSessionRow(s, true))}
                  </HistoryList>
                )}
              </section>
            )}
          </div>
        )}
      </div>

      <footer>
        <div className="row">
          <button
            type="button"
            data-sidebar-devices="true"
            onClick={() => settings(connected ? "服务连接" : "设备")}
          >
            {footer.status === "connecting" ? (
              <>
                <span className="sessionWorkingSpinner" aria-hidden="true">
                  <Icon name="circle-dashed" />
                </span>
                <span role="status">{footer.label}</span>
              </>
            ) : (
              <>
                {footer.status === "offline" ? (
                  <Icon name="wifi-off" />
                ) : (
                  <MachineIcon target="footer" />
                )}
                <span>{footer.label}</span>
              </>
            )}
          </button>
          <Button
            variant="ghost"
            shape="circle"
            disabled={connected && !connected.canAdd}
            aria-label="添加项目文件夹"
            title="添加项目文件夹"
            onClick={add}
          >
            <Icon name="folder-plus" />
          </Button>
          <UpdateShortcut />
          <Button
            className="updateGear"
            variant="ghost"
            shape="circle"
            aria-label="设置"
            title="设置"
            onClick={() => settings()}
          >
            <Icon name="settings" />
            <UpdateBadge />
          </Button>
        </div>
      </footer>
    </nav>
  );
}
