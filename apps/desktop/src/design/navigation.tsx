import { Button, ContextMenu, Icon, MachineIcon } from "@koto/design";
import { AnimatePresence, LayoutGroup, motion, useReducedMotion } from "motion/react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { AssistantAvatar } from "../desktop/assistant-avatar.tsx";
import { HarnessMark } from "./harness-meta.tsx";
import type { Session } from "./scenes.ts";

export type SessionStatusAction = "settle" | "reopen";

const UNREAD_COMPLETED_STORAGE_KEY = "koto:unread-completed-sessions";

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

function lockOverflowIfNotScrollable(container: HTMLElement | null): boolean {
  if (!container) return false;
  const style = getComputedStyle(container);
  const paddingY =
    (Number.parseFloat(style.paddingTop) || 0) + (Number.parseFloat(style.paddingBottom) || 0);
  const gap = Number.parseFloat(style.rowGap || style.gap) || 0;
  let naturalHeight = paddingY;
  const children = Array.from(container.children) as HTMLElement[];
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    if (!child) continue;
    naturalHeight += child.offsetHeight;
    if (i > 0) naturalHeight += gap;
  }
  if (naturalHeight <= container.clientHeight + 1) {
    container.dataset.lockOverflow = "true";
    return true;
  }
  return false;
}

function formatWorkingElapsed(elapsedMs: number): string {
  const seconds = Math.max(1, Math.floor(Math.max(0, elapsedMs) / 1000));
  if (seconds < 60) return `工作中 ${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `工作中 ${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  return `工作中 ${hours} 小时`;
}

const ROW_TRANSITION = {
  layout: { type: "spring" as const, stiffness: 460, damping: 38, mass: 0.9 },
  opacity: { duration: 0.16, ease: "easeOut" as const },
  y: { duration: 0.2, ease: [0.22, 1, 0.36, 1] as const },
};

const INSTANT_TRANSITION = { duration: 0.01 };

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
    label: string;
    connectingLocal?: boolean | undefined;
    busy: boolean;
    requestPending: boolean;
    canAdd: boolean;
    onSelectAssistant?: (() => void) | undefined;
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
  const transitionDirRef = useRef(new Map<string, "down" | "up">());
  const runningSinceRef = useRef(new Map<string, number>());
  const prevRunningIdsRef = useRef<Set<string> | null>(null);
  const prevGroupMapRef = useRef<Map<string, string> | null>(null);
  const historyScrollRef = useRef<HTMLDivElement | null>(null);
  const workingListRef = useRef<HTMLDivElement | null>(null);
  const settledListRef = useRef<HTMLDivElement | null>(null);
  const overflowUnlockTimerRef = useRef<number | undefined>(undefined);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const reducedMotion = useReducedMotion();

  // Sessions needing approval, answer, or intervention always belong to "需要关注"
  // even while their turn is actively waiting on user input.
  const attentionRows = sessions.filter((s) => s.group === "需要关注");
  const activeRows = sessions.filter((s) => s.group === "进行中" && !s.running);
  const workingRows = sessions.filter((s) => s.group === "进行中" && s.running);
  const settledRows = sessions.filter((s) => s.group === "已完成");

  const lockScrollbarsDuringGlide = useCallback(() => {
    if (reducedMotion) return;
    const lockedHistory = lockOverflowIfNotScrollable(historyScrollRef.current);
    const lockedWorking = lockOverflowIfNotScrollable(workingListRef.current);
    const lockedSettled = lockOverflowIfNotScrollable(settledListRef.current);
    if (!lockedHistory && !lockedWorking && !lockedSettled) return;
    if (overflowUnlockTimerRef.current !== undefined) {
      window.clearTimeout(overflowUnlockTimerRef.current);
    }
    overflowUnlockTimerRef.current = window.setTimeout(() => {
      overflowUnlockTimerRef.current = undefined;
      for (const el of [historyScrollRef.current, workingListRef.current, settledListRef.current]) {
        if (el) delete el.dataset.lockOverflow;
      }
    }, 380);
  }, [reducedMotion]);

  useEffect(() => {
    return () => {
      if (overflowUnlockTimerRef.current !== undefined) {
        window.clearTimeout(overflowUnlockTimerRef.current);
      }
    };
  }, []);

  // Track read/unread completion state when a generating session finishes and returns
  // to the upper list. A session finishing while inactive or while the window is unfocused
  // is marked unread ("已生成"); selecting it, restarting it, or settling it marks it read.
  const markSessionRead = useCallback(
    (id: string) => {
      setUnreadCompletedIds((prev) => {
        if (!prev.has(id)) return prev;
        const next = new Set(prev);
        next.delete(id);
        if (connected) writeStoredUnreadIds(next);
        return next;
      });
    },
    [connected],
  );

  useEffect(() => {
    const currentRunning = new Set(workingRows.map((s) => s.id));
    const prevRunning = prevRunningIdsRef.current;
    prevRunningIdsRef.current = currentRunning;
    if (prevRunning === null) return;

    const windowUnfocused =
      typeof document !== "undefined" &&
      (document.visibilityState !== "visible" || !document.hasFocus());
    const validIds = new Set(sessions.map((s) => s.id));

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
        if (s.running || s.group === "已完成") {
          if (next.delete(s.id)) changed = true;
          continue;
        }
        if (prevRunning.has(s.id)) {
          const shouldMarkUnread = s.id !== active || windowUnfocused;
          if (shouldMarkUnread && !next.has(s.id)) {
            next.add(s.id);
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
  const activeIsUnread = Boolean(active && unreadCompletedIds.has(active));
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

  // Prevent transient scrollbars (and the resulting width jump) whenever any row moves
  // between sidebar groups and Motion applies a large temporary translateY projection.
  useLayoutEffect(() => {
    const nextMap = new Map<string, string>();
    for (const s of sessions) {
      const bucket = s.group === "已完成" ? "settled" : s.running ? "working" : s.group;
      nextMap.set(s.id, bucket);
    }
    const prevMap = prevGroupMapRef.current;
    prevGroupMapRef.current = nextMap;
    if (!prevMap) return;
    let moved = false;
    for (const [id, bucket] of nextMap) {
      const prevBucket = prevMap.get(id);
      if (prevBucket !== undefined && prevBucket !== bucket) {
        moved = true;
        break;
      }
    }
    if (moved) lockScrollbarsDuringGlide();
  }, [sessions, lockScrollbarsDuringGlide]);

  // Keep a stable start timestamp for each working session so intermediate activity updates
  // never reset the elapsed timer, and tick once per second only while sessions are working.
  const workingIds = new Set(workingRows.map((s) => s.id));
  for (const id of runningSinceRef.current.keys()) {
    if (!workingIds.has(id)) runningSinceRef.current.delete(id);
  }
  for (const s of workingRows) {
    const existing = runningSinceRef.current.get(s.id);
    const candidate =
      typeof s.runningSinceMs === "number" && Number.isFinite(s.runningSinceMs)
        ? s.runningSinceMs
        : undefined;
    if (existing === undefined) {
      runningSinceRef.current.set(s.id, candidate ?? Date.now());
    } else if (candidate !== undefined && candidate < existing) {
      runningSinceRef.current.set(s.id, candidate);
    }
  }

  const hasWorking = workingRows.length > 0;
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
    transitionDirRef.current.set(id, action === "settle" ? "down" : "up");
    lockScrollbarsDuringGlide();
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

  const renderSessionRow = (s: Session, compact = false) => {
    const isSettled = s.group === "已完成";
    const isEditing = editingSessionId === s.id;
    const optimistic = optimisticTitles[s.id];
    const displayTitle = optimistic && optimistic.baseline === s.title ? optimistic.title : s.title;
    const isPendingStatus = Boolean(pendingStatusIds?.has(s.id));
    const action: SessionStatusAction = isSettled ? "reopen" : "settle";
    // Structural capability (controls hover swap visibility; must NOT toggle on transient
    // `connected.busy` during session switch, otherwise the timestamp flashes on click).
    const actionUnavailable = Boolean(
      s.online === false || (!isSettled && (s.running || s.attention)),
    );
    const actionBlocked = Boolean(actionUnavailable || connected?.busy || isPendingStatus);
    const actionTitle = isSettled ? "重新打开" : "标记为已完成";
    const canTransition = Boolean(onToggleStatus);
    const hasContextMenu = Boolean(onToggleStatus || onRenameSession || onDeleteSession);
    const runningSince = s.running ? (runningSinceRef.current.get(s.id) ?? nowMs) : undefined;
    const isUnreadCompleted =
      !s.running && !isSettled && (s.syncedUnread ?? unreadCompletedIds.has(s.id));
    const dir = transitionDirRef.current.get(s.id);
    const exitY = dir === "up" ? -24 : 28;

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
          {s.running && runningSince !== undefined ? (
            <small className="sessionWorkingTime">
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
            {s.attention ? (
              <span
                className="sessionAttentionDot"
                role="img"
                aria-label="需要关注"
                title="需要关注"
              />
            ) : null}
            <HarnessMark tool={s.tool} size={15} />
          </span>
        </small>
      </>
    );

    const rowInner = (
      <div
        className={`sessionRow ${compact ? "sessionRowCompact" : ""} ${
          isPendingStatus ? "sessionRowPending" : ""
        }`}
        data-session-id={s.id}
        data-session-status={s.group}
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
            aria-current={active === s.id}
            onClick={(event) => {
              markSessionRead(s.id);
              if (event.detail > 0) event.currentTarget.blur();
              if (!connected?.requestPending) select(s.id);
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
            aria-label={`${actionTitle} ${displayTitle}`}
            title={
              !isSettled && s.running
                ? "会话工作中，完成后可标记"
                : !isSettled && s.attention
                  ? "请先处理待办或异常后再标记完成"
                  : actionTitle
            }
            onClick={(event) => {
              if (!actionBlocked) handleStatusClick(event, s.id, action);
            }}
          >
            <Icon name={isSettled ? "undo-2" : "check"} size="xs" />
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
                  transitionDirRef.current.set(s.id, action === "settle" ? "down" : "up");
                  lockScrollbarsDuringGlide();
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

    return (
      <motion.div
        key={s.id}
        layout={reducedMotion ? false : "position"}
        {...(reducedMotion ? {} : { layoutId: `session-row-${s.id}` })}
        initial={false}
        animate={{ opacity: 1, y: 0 }}
        exit={
          reducedMotion
            ? { opacity: 0 }
            : {
                opacity: 0,
                y: exitY,
                pointerEvents: "none",
                transition: { duration: 0.18, ease: [0.4, 0, 1, 1] },
              }
        }
        transition={reducedMotion ? INSTANT_TRANSITION : ROW_TRANSITION}
        className="sessionRowMotion"
      >
        {rowNode}
      </motion.div>
    );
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
          <AssistantAvatar size={56} />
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

      <LayoutGroup id="session-sidebar">
        <div
          className="historyContainer"
          data-suppress-hover={suppressHover ? "true" : undefined}
          onPointerMove={handleContainerPointerMove}
          onPointerLeave={() => {
            setSuppressHover(false);
            lastPointerRef.current = null;
          }}
        >
          <div className="history koto-scroll-area" ref={historyScrollRef}>
            {attentionRows.length > 0 && (
              <section data-session-group="需要关注">
                <h4 className="historyGroupHead">
                  <span>需要关注</span>
                  <span className="historyGroupCount">{attentionRows.length}</span>
                </h4>
                <div className="historyGroupList">
                  <AnimatePresence initial={false} mode="popLayout">
                    {attentionRows.map((s) => renderSessionRow(s))}
                  </AnimatePresence>
                </div>
              </section>
            )}
            {activeRows.length > 0 && (
              <section data-session-group="进行中">
                <h4 className="historyGroupHead">
                  <span>进行中</span>
                  <span className="historyGroupCount">{activeRows.length}</span>
                </h4>
                <div className="historyGroupList">
                  <AnimatePresence initial={false} mode="popLayout">
                    {activeRows.map((s) => renderSessionRow(s))}
                  </AnimatePresence>
                </div>
              </section>
            )}
            {!sessions.length && (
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
                      <motion.span
                        key={workingRows.length}
                        initial={reducedMotion ? false : { y: -4, opacity: 0.45 }}
                        animate={{ y: 0, opacity: 1 }}
                        transition={{ duration: 0.16, ease: "easeOut" }}
                        className="historyGroupCount"
                      >
                        {workingRows.length}
                      </motion.span>
                      <Icon name={workingExpanded ? "chevron-down" : "chevron-right"} size="xs" />
                    </span>
                  </button>
                  {visibleWorkingRows.length > 0 && (
                    <div className="historyDockList koto-scroll-area" ref={workingListRef}>
                      <AnimatePresence initial={false} mode="popLayout">
                        {visibleWorkingRows.map((s) => renderSessionRow(s))}
                      </AnimatePresence>
                    </div>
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
                      <motion.span
                        key={settledRows.length}
                        initial={reducedMotion ? false : { y: -4, opacity: 0.45 }}
                        animate={{ y: 0, opacity: 1 }}
                        transition={{ duration: 0.16, ease: "easeOut" }}
                        className="historyGroupCount"
                      >
                        {settledRows.length}
                      </motion.span>
                      <Icon name={settledExpanded ? "chevron-down" : "chevron-right"} size="xs" />
                    </span>
                  </button>
                  {visibleSettledRows.length > 0 && (
                    <div
                      className="historyDockList historyDockListSettled koto-scroll-area"
                      ref={settledListRef}
                    >
                      <AnimatePresence initial={false} mode="popLayout">
                        {visibleSettledRows.map((s) => renderSessionRow(s, true))}
                      </AnimatePresence>
                    </div>
                  )}
                </section>
              )}
            </div>
          )}
        </div>
      </LayoutGroup>

      <footer>
        <div className="row">
          <button
            type="button"
            data-sidebar-devices="true"
            onClick={() => settings(connected ? "服务连接" : "设备")}
          >
            {connected?.connectingLocal ? (
              <>
                <span className="sessionWorkingSpinner" aria-hidden="true">
                  <Icon name="circle-dashed" />
                </span>
                <span role="status">正在连接本机</span>
              </>
            ) : (
              <>
                {offline ? <Icon name="wifi-off" /> : <MachineIcon target="footer" />}
                <span>{offline ? "设备未连接" : (connected?.label ?? "2 台设备已连接")}</span>
              </>
            )}
          </button>
          <Button
            variant="ghost"
            shape="circle"
            disabled={connected && (!connected.canAdd || connected.busy)}
            aria-label="添加项目文件夹"
            title="添加项目文件夹"
            onClick={add}
          >
            <Icon name="folder-plus" />
          </Button>
          <Button
            variant="ghost"
            shape="circle"
            aria-label="设置"
            title="设置"
            onClick={() => settings()}
          >
            <Icon name="settings" />
          </Button>
        </div>
      </footer>
    </nav>
  );
}
