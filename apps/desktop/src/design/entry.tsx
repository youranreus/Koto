import { ChildCards, ChildProvider } from "../desktop/children.tsx";
import { DESKTOP_PREFS_KEY, DESKTOP_THEME_KEY, initialTheme } from "../theme-preference.ts";
import "./style.css";
import {
  Button,
  DesignProvider,
  Icon,
  Input,
  MachineIcons,
  type ToastInput,
  ToastStack,
  useToastQueue,
} from "@koto/design";
import { useReducedMotion } from "motion/react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AssistantAvatar } from "../desktop/assistant-avatar.tsx";
import type { ConnectedDesktop } from "../desktop/desktop.tsx";
import { HistoryTopDivider, useHistoryAutoLoad } from "../desktop/use-history-auto-load.tsx";
import type { AssistantMessage, AssistantWaitingVariant } from "./assistant-bubble.ts";
import { type ComposerAttachment, ComposerPanel, OpenSessionUsage } from "./composer-panel.tsx";
import { extractPendingApprovals, type TurnItem } from "./conversation-engine.ts";
import { ConversationSearch } from "./conversation-search.tsx";
import { documentMedia } from "./document-media.tsx";
import { DraftControls } from "./draft-controls.tsx";
import { snapshotRenderer } from "./inline-snapshot.tsx";
import { machineIcon } from "./machine-icon.ts";
import {
  buildAssistantRailItems,
  buildCodingRailItems,
  MessageScrollerRail,
} from "./message-scroller-rail.tsx";
import { AssistantTranscriptView, type CodingTurn, CodingTurnView } from "./message-views.tsx";
import { Navigation } from "./navigation.tsx";
import { captureReadingAnchor, type ReadingAnchor, readingTop } from "./reading-anchor.ts";
import { ResizeSash } from "./resize-sash.tsx";
import {
  AssistantHtmlOverlay,
  AssistantHtmlPanel,
  BrowserActions,
  type CopyRecord,
  type FileOpenPayload,
  type HtmlPreviewPayload,
  type RichContentCallbacks,
  ZoomOverlay,
  type ZoomPayload,
} from "./rich-content.tsx";
import {
  type Fault,
  type Project,
  projects,
  type ReceiverRequest,
  type Session,
  samples,
  session,
  type Tool,
  type Workspace,
  workspace,
} from "./scenes.ts";
import {
  DRIFT_TOLERANCE_PX,
  isNearBottom,
  isWithinAutoPinThreshold,
  nextCaughtUpAfterScroll,
  shouldAutoFollow,
  shouldPinOnSend,
  shouldShowScrollToBottomButton,
  shouldUseSmoothFollow,
  USER_INPUT_WINDOW_MS,
} from "./scroll-follow.ts";
import { resolveSessionInfoMode, SessionInfoPanel } from "./session-info-popover.tsx";
import { initial, motions, Settings, scrollbars, themes } from "./settings.tsx";
import { Modal } from "./shared.tsx";
import type { UsageSource } from "./subscription-usage.tsx";
import {
  openBlankFileTab,
  openDiffTab,
  openFileTab,
  openHtmlTab,
  openTerminalTab,
  type WorkbenchState,
} from "./workbench-state.ts";

const STORAGE_KEY = "koto.design.preview.v3";

interface PersistedDraft {
  draft: string;
  selectionStart: number;
  selectionEnd: number;
  attachments: ComposerAttachment[];
  references: string[];
  expanded: boolean;
}

interface PersistedState {
  drafts: Record<string, PersistedDraft>;
  foldOverrides: Record<string, boolean>;
  workbenches: Record<string, WorkbenchState>;
}

function loadPersisted(): PersistedState {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { drafts: {}, foldOverrides: {}, workbenches: {} };
    const parsed = JSON.parse(raw) as Partial<PersistedState>;
    return {
      drafts: parsed.drafts && typeof parsed.drafts === "object" ? parsed.drafts : {},
      foldOverrides:
        parsed.foldOverrides && typeof parsed.foldOverrides === "object"
          ? parsed.foldOverrides
          : {},
      workbenches:
        parsed.workbenches && typeof parsed.workbenches === "object" ? parsed.workbenches : {},
    };
  } catch {
    return { drafts: {}, foldOverrides: {}, workbenches: {} };
  }
}

function savePersisted(state: PersistedState): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota errors in private browsing
  }
}

function createInitialSpaces(
  sessionList: readonly Session[],
  persistedDrafts: Record<string, PersistedDraft>,
  persistedWorkbenches: Record<string, WorkbenchState> = {},
): Record<string, Workspace> {
  const map: Record<string, Workspace> = {};
  const applyPersisted = (id: string, base: Workspace): Workspace => {
    const saved = persistedDrafts[id];
    const savedWb = persistedWorkbenches[id];
    return {
      ...base,
      ...(saved
        ? {
            draft: saved.draft,
            selectionStart: saved.selectionStart,
            selectionEnd: saved.selectionEnd,
            attachments: saved.attachments,
            references: saved.references,
            expanded: saved.expanded,
          }
        : {}),
      ...(savedWb
        ? {
            open: savedWb.open,
            width: savedWb.width,
            workbench: {
              ...base.workbench,
              ...savedWb,
            },
          }
        : {}),
    };
  };
  map.mind = applyPersisted("mind", workspace("mind"));
  for (const s of sessionList) {
    map[s.id] = applyPersisted(s.id, workspace(s.id, s));
  }
  return map;
}

function PlaybackDriver({
  id,
  isMind,
  speed,
  store,
}: {
  id: string;
  isMind: boolean;
  speed: string;
  store: React.Dispatch<React.SetStateAction<Record<string, Workspace>>>;
}) {
  useEffect(() => {
    const factor = Number.parseFloat(speed) || 1;
    const stepMs = Math.max(90, Math.round(450 / factor));
    let cancelled = false;
    const timers: ReturnType<typeof setTimeout>[] = [];

    const schedule = (delay: number, fn: () => void) => {
      const t = setTimeout(() => {
        if (!cancelled) fn();
      }, delay);
      timers.push(t);
    };

    if (isMind) {
      // Stage 1: working (already set on launch) -> Stage 2: typing
      schedule(stepMs, () => {
        store((prev) => {
          const target = prev[id];
          if (!target?.pending) return prev;
          return { ...prev, [id]: { ...target, assistantWaiting: "typing" } };
        });
      });

      // Stage 3: streaming prose replaces waiting bubble (idempotent across reconnects)
      schedule(stepMs * 2, () => {
        store((prev) => {
          const target = prev[id];
          if (!target?.pending) return prev;
          const lastUser = [...target.assistantMessages].reverse().find((m) => m.role === "user");
          const msgId = `mind-stream-${lastUser?.id ?? "turn"}`;
          if (target.assistantMessages.some((m) => m.id === msgId)) return prev;
          const nextMsg: AssistantMessage = {
            id: msgId,
            role: "assistant",
            text: "正在结合今日潮汐表为你整理第一部分要点，东澳湾 16:30 满潮。",
            timestampMs: Date.now(),
            streaming: true,
          };
          return {
            ...prev,
            [id]: {
              ...target,
              assistantWaiting: "none",
              assistantMessages: [...target.assistantMessages, nextMsg],
            },
          };
        });
      });

      // Stage 4: first bubble finishes, new working bubble spawns for subsequent background work
      schedule(stepMs * 3, () => {
        store((prev) => {
          const target = prev[id];
          if (!target?.pending) return prev;
          const updated = target.assistantMessages.map((m, idx) =>
            idx === target.assistantMessages.length - 1 ? { ...m, streaming: false } : m,
          );
          return {
            ...prev,
            [id]: {
              ...target,
              assistantMessages: updated,
              assistantWaiting: "working",
            },
          };
        });
      });

      // Stage 5: second consecutive assistant bubble completes (idempotent across reconnects)
      schedule(stepMs * 4, () => {
        store((prev) => {
          const target = prev[id];
          if (!target?.pending) return prev;
          const lastUser = [...target.assistantMessages].reverse().find((m) => m.role === "user");
          const finalId = `mind-final-${lastUser?.id ?? "turn"}`;
          if (target.assistantMessages.some((m) => m.id === finalId)) {
            return { ...prev, [id]: { ...target, pending: false, assistantWaiting: "none" } };
          }
          const finalMsg: AssistantMessage = {
            id: finalId,
            role: "assistant",
            text: "已收到，我会继续整理。",
            timestampMs: Date.now(),
            streaming: false,
          };
          return {
            ...prev,
            [id]: {
              ...target,
              pending: false,
              assistantWaiting: "none",
              messages: [...target.messages, "已收到，我会继续整理。"],
              assistantMessages: [...target.assistantMessages, finalMsg],
            },
          };
        });
      });
    } else {
      // Coding playback: R1 running -> R2 running -> public prose + streaming code tail -> completed & folded
      schedule(stepMs, () => {
        store((prev) => {
          const target = prev[id];
          if (!target?.pending) return prev;
          const turns = [...target.codingTurns];
          const last = turns[turns.length - 1];
          if (!last?.isGenerating) return prev;
          const now = Date.now();
          if (last.items.some((i) => i.id === `${last.id}-r2`)) return prev;
          const nextItems: TurnItem[] = [
            ...last.items.map((item) =>
              item.kind !== "markdown" && item.status === "running"
                ? { ...item, status: "done" as const, completedAtMs: now }
                : item,
            ),
            {
              id: `${last.id}-r2`,
              kind: "read",
              label: "读取坐标轴格式化",
              path: "src/scale.ts",
              detail: "src/scale.ts:1-24 · 核对时间刻度与标签间距",
              status: "running",
              startMs: now,
            },
          ];
          turns[turns.length - 1] = { ...last, items: nextItems };
          return { ...prev, [id]: { ...target, codingTurns: turns } };
        });
      });

      schedule(stepMs * 2, () => {
        store((prev) => {
          const target = prev[id];
          if (!target?.pending) return prev;
          const turns = [...target.codingTurns];
          const last = turns[turns.length - 1];
          if (!last?.isGenerating) return prev;
          const now = Date.now();
          if (last.items.some((i) => i.id === `${last.id}-mid`)) return prev;
          const nextItems: TurnItem[] = [
            ...last.items.map((item) =>
              item.kind !== "markdown" && item.status === "running"
                ? { ...item, status: "done" as const, completedAtMs: now }
                : item,
            ),
            {
              id: `${last.id}-mid`,
              kind: "markdown",
              text: [
                "已读取两处刻度源码，正在输出更新片段（含流式未闭合尾行）：",
                "",
                "```ts",
                "const 甲 = 24;",
                "const 乙",
              ].join("\n"),
              streaming: true,
              startMs: now,
            },
          ];
          turns[turns.length - 1] = { ...last, items: nextItems };
          return { ...prev, [id]: { ...target, codingTurns: turns } };
        });
      });

      schedule(stepMs * 3, () => {
        store((prev) => {
          const target = prev[id];
          if (!target?.pending) return prev;
          const turns = [...target.codingTurns];
          const last = turns[turns.length - 1];
          if (!last?.isGenerating) return prev;
          const now = Date.now();
          const nextItems: TurnItem[] = last.items.map((item) =>
            item.id === `${last.id}-mid` && item.kind === "markdown"
              ? {
                  ...item,
                  streaming: false,
                  text: [
                    "已完成两处刻度校准与代码片段验证：",
                    "",
                    "```ts",
                    "const 甲 = 24;",
                    "const 乙 = 6;",
                    "",
                    "// 😺 跨午夜安全刻度",
                    "export const ticks = [甲, 乙];",
                    "```",
                  ].join("\n"),
                  completedAtMs: now,
                }
              : item,
          );
          nextItems.push({
            id: `${last.id}-final`,
            kind: "markdown",
            text: "已收到，我会继续整理。",
            startMs: now,
            completedAtMs: now,
          });
          turns[turns.length - 1] = {
            ...last,
            items: nextItems,
            isGenerating: false,
            completedAtMs: now,
          };
          return {
            ...prev,
            [id]: {
              ...target,
              pending: false,
              messages: [...target.messages, "已收到，我会继续整理。"],
              codingTurns: turns,
            },
          };
        });
      });
    }

    return () => {
      cancelled = true;
      for (const t of timers) clearTimeout(t);
    };
  }, [id, isMind, speed, store]);

  return null;
}

function readStoredDesktopPrefs(): Partial<typeof initial> {
  try {
    const raw = window.localStorage.getItem(DESKTOP_PREFS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Partial<typeof initial>;
    if (!parsed || typeof parsed !== "object") return {};
    const out: Partial<typeof initial> = {};
    if (parsed.scrollbar && parsed.scrollbar in scrollbars) out.scrollbar = parsed.scrollbar;
    if (parsed.motion && parsed.motion in motions) out.motion = parsed.motion;
    if (typeof parsed.wide === "boolean") out.wide = parsed.wide;
    if (parsed.sendShortcut === "Enter 发送" || parsed.sendShortcut === "⌘/Ctrl+Enter 发送") {
      out.sendShortcut = parsed.sendShortcut;
    }
    if (typeof parsed.collapseToolCalls === "boolean") {
      out.collapseToolCalls = parsed.collapseToolCalls;
    }
    if (typeof parsed.collapseLongCode === "boolean") {
      out.collapseLongCode = parsed.collapseLongCode;
    }
    if (parsed.shared && typeof parsed.shared === "object") {
      out.shared = { ...initial.shared, ...parsed.shared };
    }
    if (parsed.local === null) {
      out.local = null;
    } else if (parsed.local && typeof parsed.local === "object") {
      out.local = { ...initial.shared, ...parsed.local };
    }
    return out;
  } catch {
    return {};
  }
}

function useSystemDark(): boolean {
  const [dark, setDark] = useState(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-color-scheme: dark)").matches
      : false,
  );
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const sync = () => setDark(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);
  return dark;
}

function readInitialPrefs(live: boolean): typeof initial {
  try {
    const stored = live ? readStoredDesktopPrefs() : {};
    const q = new URLSearchParams(window.location.search);
    const uiParam = Number(q.get("uiSize"));
    const msgParam = Number(q.get("msgSize"));
    const codeParam = Number(q.get("codeSize"));
    const baseShared = stored.shared ?? initial.shared;
    const nextShared = {
      ...baseShared,
      ...(Number.isFinite(uiParam) && uiParam >= 12 && uiParam <= 16 ? { uiSize: uiParam } : {}),
      ...(Number.isFinite(msgParam) && msgParam >= 12 && msgParam <= 22
        ? { messageSize: msgParam }
        : {}),
      ...(Number.isFinite(codeParam) && codeParam >= 10 && codeParam <= 22
        ? { codeSize: codeParam }
        : {}),
    };
    return {
      ...initial,
      ...stored,
      theme: initialTheme(live),
      shared: nextShared,
    };
  } catch {
    return live ? { ...initial, theme: "跟随系统" } : initial;
  }
}

function captureScrollSnapshot(el: HTMLElement, prevCaughtUp = false) {
  const distanceFromBottom = Math.max(
    0,
    Math.round(el.scrollHeight - el.scrollTop - el.clientHeight),
  );
  const caughtUp = isNearBottom(distanceFromBottom)
    ? true
    : isWithinAutoPinThreshold(distanceFromBottom)
      ? prevCaughtUp
      : false;
  return {
    scrollTop: Math.round(el.scrollTop),
    caughtUp,
    distanceFromBottom,
  };
}

export function Desktop({ connected }: { connected: ConnectedDesktop }) {
  const live = !!connected;
  const initialPersisted = useMemo(
    () => (live ? { drafts: {}, foldOverrides: {}, workbenches: {} } : loadPersisted()),
    [live],
  );
  const [prefs, update] = useState(() => readInitialPrefs(live));
  const systemDark = useSystemDark();
  const themeMode = themes[prefs.theme];
  const resolvedTheme: "light" | "dark" =
    themeMode === "system" ? (systemDark ? "dark" : "light") : themeMode;
  const reduced = useReducedMotion();
  const fade =
    live && (motions[prefs.motion] === "never" || (motions[prefs.motion] === "user" && !reduced));
  const [fault, fail] = useState<Fault>("正常");
  const [modal, show] = useState<
    "" | "搜索会话" | "会话导航" | "添加项目文件夹" | "重命名会话" | "删除会话" | "设置"
  >("");
  const [sessionInfoById, setSessionInfoById] = useState<Record<string, boolean>>({});
  const [chatWidth, setChatWidth] = useState(() => window.innerWidth);
  const chatRef = useRef<HTMLDivElement>(null);
  const [section, category] = useState("");
  const [settingsNavSeq, setSettingsNavSeq] = useState(0);
  const [width, measure] = useState(window.innerWidth);
  const [left, setLeft] = useState(268);

  const [previewProjects, setProjects] = useState<Project[]>(live ? [] : [...projects]);
  const [previewSessions, setSessions] = useState(live ? [] : samples);
  const [fresh, setFresh] = useState<Session>();
  const [previewActive, activate] = useState(live ? "" : (samples[0]?.id ?? "mind"));
  const [spaces, store] = useState<Record<string, Workspace>>(() =>
    live ? {} : createInitialSpaces(samples, initialPersisted.drafts, initialPersisted.workbenches),
  );
  const [foldOverrides, setFoldOverrides] = useState<Record<string, boolean>>(
    initialPersisted.foldOverrides,
  );
  const [zoomPayload, setZoomPayload] = useState<ZoomPayload | null>(null);
  const [assistantHtml, setAssistantHtml] = useState<HtmlPreviewPayload | null>(null);
  const [lastCopy, setLastCopy] = useState<CopyRecord | null>(null);
  const [sendError, setSendError] = useState<string>("");
  const previewToasts = useToastQueue();
  const notify = useCallback(
    (input: string | ToastInput) => {
      const payload: ToastInput = typeof input === "string" ? { message: input } : input;
      if (connected?.onToast) {
        connected.onToast(payload);
        return;
      }
      previewToasts.push(payload);
    },
    [connected?.onToast, previewToasts.push],
  );

  const fallbackInsertion = useRef<((token: string) => void) | null>(null);
  const insertReferenceRef =
    (connected?.activeSurface === "coding" ? connected.side?.insertion : undefined) ??
    fallbackInsertion;
  const draftRef = useRef<HTMLTextAreaElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const prevScrollTopRef = useRef(0);
  const [scrollNode, setScrollNode] = useState<HTMLDivElement | null>(null);
  const bindScroll = useCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    scrollRef.current = node;
    prevScrollTopRef.current = Math.round(node.scrollTop);
    setScrollNode(node);
    return () => {
      if (scrollRef.current === node) {
        scrollRef.current = null;
        setScrollNode((cur) => (cur === node ? null : cur));
      }
    };
  }, []);
  const focusAfterSelection = useRef(false);
  const serial = useRef(0);

  // Reading position / scroll-follow tracking
  const [scrollState, setScrollState] = useState({
    distanceFromBottom: 0,
    caughtUp: true,
  });
  const laneRef = useRef<HTMLDivElement>(null);
  const caughtUpRef = useRef(true);
  const allowSmoothFollowRef = useRef(true);
  const scrollPositionsRef = useRef<
    Record<
      string,
      {
        scrollTop: number;
        caughtUp: boolean;
        distanceFromBottom: number;
        anchor?: ReadingAnchor | undefined;
      }
    >
  >({});
  const lastUserScrollInputRef = useRef(0);
  const programmaticFollowUntilRef = useRef(0);
  const settleUntilRef = useRef(0);
  const sentAfter = useRef<{ session: string; last: string | undefined } | null>(null);
  function markSending() {
    sentAfter.current = { session: active, last: w.codingTurns.at(-1)?.id };
  }

  const available = connected?.projects ?? previewProjects;
  const sessions = connected?.sessions ?? previewSessions;
  const connectedSurface = connected?.activeSurface ?? "coding";
  const active = connected
    ? connectedSurface === "kanban"
      ? "kanban"
      : connectedSurface === "assistant"
        ? "mind"
        : (connected.current?.id ?? "mind")
    : previewActive;
  const scrollKey = connectedSurface === "coding" && connected ? connected.readingScope : active;
  const expirations = useRef(new Map<string, number>());
  useLayoutEffect(() => {
    const timers = expirations.current;
    clearTimeout(timers.get(scrollKey));
    timers.delete(scrollKey);
    return () => {
      timers.set(
        scrollKey,
        window.setTimeout(() => {
          delete scrollPositionsRef.current[scrollKey];
          timers.delete(scrollKey);
        }, 5 * 60_000),
      );
    };
  }, [scrollKey]);
  useEffect(
    () => () => {
      for (const timer of expirations.current.values()) clearTimeout(timer);
    },
    [],
  );
  const current = connected
    ? connectedSurface === "coding"
      ? connected.current
      : undefined
    : fresh?.id === active
      ? fresh
      : sessions.find((s) => s.id === active);
  const [usageTarget, setUsageTarget] = useState<{
    owner: string;
    source: UsageSource;
    parentScope: string | undefined;
  }>();
  const parentScope = connected?.sessionInfo?.usage?.scope;
  const controlledSessionInfo = connected?.sessionInfo?.onOpenChange;
  const sessionInfoOpen =
    controlledSessionInfo !== undefined
      ? Boolean(connected?.sessionInfo?.open)
      : Boolean(current?.id && sessionInfoById[current.id]);
  const setSessionInfoOpen = (next: boolean) => {
    if (!next) setUsageTarget(undefined);
    if (controlledSessionInfo) {
      controlledSessionInfo(next);
      return;
    }
    const id = current?.id;
    if (!id) return;
    setSessionInfoById((prev) => (Boolean(prev[id]) === next ? prev : { ...prev, [id]: next }));
  };
  const w = connected?.workspace ?? spaces[active] ?? workspace(active, current);
  const name = connected ? connected.assistantName?.trim() || "助理" : prefs.name.trim() || "助理";
  const p = prefs.local ?? prefs.shared;
  const offline = connected?.offline ?? (fault === "离线" || fault === "连接中断");
  const wb = w.workbench;
  const liveWb = live ? connected?.workbench : undefined;
  const isKanban = Boolean(connected && connectedSurface === "kanban");
  const codingHistoryPaging = current ? connected?.historyPaging : undefined;
  const historyAutoLoad = useHistoryAutoLoad({
    sessionKey: scrollKey,
    scrollRef,
    controls: codingHistoryPaging,
    suppressed: !current || isKanban,
    isPinnedToBottom: () => caughtUpRef.current,
    onAnchorAdjusted: (nextScrollTop) => {
      prevScrollTopRef.current = Math.round(nextScrollTop);
      const el = scrollRef.current;
      if (el) {
        const distance = Math.max(0, Math.round(el.scrollHeight - nextScrollTop - el.clientHeight));
        scrollPositionsRef.current[scrollKey] = {
          scrollTop: Math.round(nextScrollTop),
          distanceFromBottom: distance,
          caughtUp: false,
        };
      }
    },
  });
  const [htmlWidth, setHtmlWidth] = useState(480);
  const assistantPage = live ? assistantHtml : null;
  const htmlModal = !live && assistantHtml;
  const previewScope = current ? scrollKey : connected?.childSource?.view.assistant?.sessionId;
  // biome-ignore lint/correctness/useExhaustiveDependencies: close the standalone panel when its source conversation changes.
  useEffect(() => {
    if (live) setAssistantHtml(null);
  }, [live, connectedSurface, previewScope]);
  const isAssistantDrawerOpen = Boolean(
    !assistantPage &&
      connected &&
      connectedSurface === "assistant" &&
      connected.assistantDrawerOpen,
  );
  const opened = live
    ? Boolean(
        (current && (liveWb?.available || connected?.restoringLayout) && liveWb?.open) ||
          (connectedSurface === "assistant" && connected?.assistantDrawerOpen) ||
          assistantPage,
      )
    : !!current && wb.open;
  const floating = width < (opened ? 920 : 628);
  const overlay = width < 700;
  const nav = floating ? 0 : Math.min(left, width - (opened ? 700 : 360));
  const maximized = live
    ? Boolean(opened && !overlay && !isAssistantDrawerOpen && !assistantPage && liveWb?.maximized)
    : opened && !overlay && wb.maximized;
  const wbWidth = assistantPage
    ? htmlWidth
    : live
      ? isAssistantDrawerOpen
        ? (connected?.assistantDrawerWidth ?? 360)
        : (liveWb?.width ?? 480)
      : wb.width;
  const panel = overlay
    ? width
    : maximized
      ? Math.max(340, width - nav)
      : Math.min(wbWidth, width - nav - 360);

  // Persist drafts, manual fold overrides, and per-session workbench state to localStorage across reloads
  useEffect(() => {
    if (live) return;
    const drafts: Record<string, PersistedDraft> = {};
    const workbenches: Record<string, WorkbenchState> = {};
    for (const [id, space] of Object.entries(spaces)) {
      if (
        space.draft ||
        space.attachments.length > 0 ||
        space.references.length > 0 ||
        space.expanded
      ) {
        drafts[id] = {
          draft: space.draft,
          selectionStart: space.selectionStart,
          selectionEnd: space.selectionEnd,
          attachments: space.attachments,
          references: space.references,
          expanded: space.expanded,
        };
      }
      if (id !== "mind") {
        workbenches[id] = space.workbench;
      }
    }
    savePersisted({ drafts, foldOverrides, workbenches });
  }, [spaces, foldOverrides, live]);

  const identity = isKanban ? (
    <>
      <Icon name="columns-2" size="sm" />
      <strong>任务看板</strong>
    </>
  ) : current ? (
    <>
      <span className="projectName" title={current.project.name}>
        {current.project.name}
      </span>
      <span className="slash">/</span>
      <strong title={current.title}>{current.title}</strong>
    </>
  ) : (
    <>
      <AssistantAvatar size={24} avatar={connected?.assistantAvatar} />
      <strong>{name}</strong>
    </>
  );

  function patch(next: Partial<typeof prefs>) {
    update((prev) => {
      const merged = { ...prev, ...next };
      if (live) {
        try {
          if (next.theme) {
            window.localStorage.setItem(DESKTOP_THEME_KEY, next.theme);
          }
          window.localStorage.setItem(
            DESKTOP_PREFS_KEY,
            JSON.stringify({
              theme: merged.theme,
              scrollbar: merged.scrollbar,
              motion: merged.motion,
              wide: merged.wide,
              sendShortcut: merged.sendShortcut,
              collapseLongCode: merged.collapseLongCode,
              collapseToolCalls: merged.collapseToolCalls,
              shared: merged.shared,
              local: merged.local,
            }),
          );
        } catch {
          // Ignore storage errors in restricted contexts.
        }
      }
      return merged;
    });
  }

  const change = useCallback(
    (next: Partial<Workspace>, id = active) => {
      if (connected) {
        connected.change(next);
        return;
      }
      store((prev) => {
        const matched = sessions.find((s) => s.id === id);
        return { ...prev, [id]: { ...(prev[id] ?? workspace(id, matched)), ...next } };
      });
    },
    [active, sessions, connected],
  );

  const updateWorkbench = useCallback(
    (updater: (prev: WorkbenchState) => WorkbenchState, id = active) => {
      store((prev) => {
        const matched = sessions.find((s) => s.id === id);
        const cur = prev[id] ?? workspace(id, matched);
        const nextWb = updater(cur.workbench);
        return {
          ...prev,
          [id]: {
            ...cur,
            open: nextWb.open,
            width: nextWb.width,
            workbench: nextWb,
          },
        };
      });
    },
    [active, sessions],
  );

  const [renameTarget, setRenameTarget] = useState<Session | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<Session | null>(null);
  const [deleteRemoveWorktree, setDeleteRemoveWorktree] = useState(false);

  const focusComposer = useCallback(() => {
    if (draftRef.current) {
      draftRef.current.focus();
      return;
    }
    document.querySelector<HTMLElement>(".composer [role=textbox], .composer textarea")?.focus();
  }, []);

  function quoteReference(refStr: string, snippet?: string) {
    if (!snippet && insertReferenceRef.current) {
      insertReferenceRef.current(refStr);
      return;
    }
    connected?.quoteReference?.(refStr, snippet);
    requestAnimationFrame(focusComposer);
  }

  function close() {
    show("");
  }

  function settings(page = "") {
    category(page);
    setSettingsNavSeq((seq) => seq + 1);
    show("设置");
  }

  function openRenameModal(target: Session) {
    setRenameTarget(target);
    setRenameDraft(target.title);
    show("重命名会话");
  }

  function openDeleteModal(target: Session) {
    setDeleteTarget(target);
    setDeleteRemoveWorktree(false);
    show("删除会话");
  }

  function submitRename() {
    if (!renameTarget) return;
    const trimmed = renameDraft.trim();
    if (!trimmed) return;
    if (connected?.renameSession) {
      void connected.renameSession(renameTarget.id, trimmed);
    } else {
      setSessions((prev) =>
        prev.map((s) => (s.id === renameTarget.id ? { ...s, title: trimmed } : s)),
      );
    }
    setRenameTarget(null);
    close();
  }

  function confirmDelete() {
    if (!deleteTarget) return;
    const confirmedWorktreeId =
      deleteRemoveWorktree && deleteTarget.worktreeId ? deleteTarget.worktreeId : undefined;
    if (connected?.deleteSession) {
      void connected.deleteSession(deleteTarget.id, confirmedWorktreeId);
    } else {
      setSessions((prev) => prev.filter((s) => s.id !== deleteTarget.id));
    }
    setDeleteTarget(null);
    setDeleteRemoveWorktree(false);
    close();
  }

  const lastSelection = useRef({ time: -Infinity, immediate: false });
  function select(id: string) {
    const time = performance.now();
    lastSelection.current = {
      time,
      immediate: Boolean(connected?.openingId) || time - lastSelection.current.time < 120,
    };
    const scroller = scrollRef.current;
    if (scroller) {
      const snap = captureScrollSnapshot(scroller, caughtUpRef.current);
      scrollPositionsRef.current[scrollKey] = {
        ...snap,
        anchor: snap.caughtUp ? undefined : captureReadingAnchor(scroller),
      };
    }
    if (connected) {
      const fromModal = Boolean(modal);
      close();
      connected.select(id);
      if (fromModal) {
        requestAnimationFrame(() => focusComposer());
      }
      return;
    }
    activate(id);
    setSendError("");
    const savedScroll = scrollPositionsRef.current[id];
    const nextCaughtUp = savedScroll ? savedScroll.caughtUp : true;
    caughtUpRef.current = nextCaughtUp;
    setScrollState(
      savedScroll
        ? { distanceFromBottom: savedScroll.distanceFromBottom, caughtUp: savedScroll.caughtUp }
        : { distanceFromBottom: 0, caughtUp: true },
    );
    if (modal === "搜索会话" && overlay) updateWorkbench((prev) => ({ ...prev, open: false }), id);
    if (modal) {
      focusAfterSelection.current = true;
      close();
    } else {
      requestAnimationFrame(() => focusComposer());
    }
  }

  function begin(project: Project) {
    const seed = session(project, "新会话", prefs.tool, "进行中", "刚刚");
    const row = { ...seed, id: seed.id + ++serial.current };
    setFresh(row);
    store((prev) => ({ ...prev, [row.id]: { ...workspace(row.id, row), codingTurns: [] } }));
    select(row.id);
  }

  function create() {
    close();
    const first = available[0];
    if (!first) {
      if (connected) connected.add();
      else show("添加项目文件夹");
    } else if (starting && !connected) {
      requestAnimationFrame(() =>
        document
          .querySelector<HTMLElement>(".composer [role=textbox], .composer textarea")
          ?.focus(),
      );
    } else if (connected) connected.create();
    else if (fresh) select(fresh.id);
    else begin(current?.project ?? first);
  }

  function reviseDraft(project: Project, tool: Tool) {
    if (!fresh) return;
    const row = { ...fresh, project, tool, directory: project.root };
    const next = workspace(row.id, row);
    setFresh(row);
    change({ workbench: next.workbench, model: next.model });
  }

  function previewControls() {
    if (!fresh || fresh.id !== active) return null;
    const locations = Array.from(new Set(available.map((p) => p.device)), (machine) => ({
      machine,
      machineId: machine,
      online: true,
      projects: available
        .filter((p) => p.device === machine)
        .map((p) => ({ id: p.root, path: p.root, name: p.name })),
    }));
    const location = locations.find((m) => m.machine === fresh.project.device);
    return (
      location && (
        <DraftControls
          locations={locations}
          location={location}
          projectId={fresh.project.root}
          choose={(machine, root) =>
            root &&
            reviseDraft({ device: machine.machine, name: root.name, root: root.path }, fresh.tool)
          }
        />
      )
    );
  }
  const draftControls = connected
    ? connectedSurface === "coding"
      ? connected.draftControls
      : null
    : previewControls();
  const starting = Boolean(draftControls);

  const launchMessage = useCallback(
    (
      sessionId: string,
      text: string,
      attachments: ComposerAttachment[],
      references: string[],
      clearDraft: boolean,
    ) => {
      const now = Date.now();
      const isMind = sessionId === "mind";
      store((prev) => {
        const matched = sessions.find((s) => s.id === sessionId);
        const target = prev[sessionId] ?? workspace(sessionId, matched);
        const combined = [...references, text].filter(Boolean).join(" ");
        const draftPatch = clearDraft
          ? {
              draft: "",
              selectionStart: 0,
              selectionEnd: 0,
              attachments: [],
              references: [],
              expanded: false,
            }
          : {};

        if (isMind) {
          const userMsg: AssistantMessage = {
            id: `u-${now}-${++serial.current}`,
            role: "user",
            text,
            timestampMs: now,
            attachments: attachments.length ? attachments : undefined,
            references: references.length ? references : undefined,
          };
          return {
            ...prev,
            [sessionId]: {
              ...target,
              ...draftPatch,
              messages: [...target.messages, combined],
              assistantMessages: [...target.assistantMessages, userMsg],
              assistantWaiting: "working" as AssistantWaitingVariant,
              pending: true,
            },
          };
        }

        const turnId = `turn-${now}-${++serial.current}`;
        const newTurn: CodingTurn = {
          id: turnId,
          userText: text,
          userTimestampMs: now,
          userAttachments: attachments.length ? attachments : undefined,
          userReferences: references.length ? references : undefined,
          isGenerating: true,
          items: [
            {
              id: `${turnId}-r1`,
              kind: "read",
              label: "读取目标文件",
              path: "src/chart.ts",
              detail: "src/chart.ts:1-42 · 检查潮位时间刻度配置",
              status: "running",
              startMs: now,
            },
          ],
        };
        return {
          ...prev,
          [sessionId]: {
            ...target,
            ...draftPatch,
            messages: [...target.messages, combined],
            codingTurns: [...target.codingTurns, newTurn],
            pending: true,
          },
        };
      });
    },
    [sessions],
  );

  const pinToBottomOnSendIfWithinThreshold = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const distance = Math.max(0, Math.round(el.scrollHeight - el.scrollTop - el.clientHeight));
    if (!shouldPinOnSend({ distanceFromBottom: distance, caughtUp: caughtUpRef.current })) return;
    const now = Date.now();
    lastUserScrollInputRef.current = 0;
    settleUntilRef.current = Math.max(settleUntilRef.current, now + 2000);
    caughtUpRef.current = true;
    if (distance > DRIFT_TOLERANCE_PX) {
      const behavior: ScrollBehavior =
        allowSmoothFollowRef.current && shouldUseSmoothFollow(distance, el.clientHeight)
          ? "smooth"
          : "auto";
      programmaticFollowUntilRef.current = now + (behavior === "smooth" ? 650 : 60);
      el.scrollTo({ top: el.scrollHeight, behavior });
    }
    const targetScrollTop = Math.max(0, Math.round(el.scrollHeight - el.clientHeight));
    setScrollState((prev) =>
      prev.distanceFromBottom === 0 && prev.caughtUp
        ? prev
        : { distanceFromBottom: 0, caughtUp: true },
    );
    scrollPositionsRef.current[scrollKey] = {
      scrollTop: targetScrollTop,
      distanceFromBottom: 0,
      caughtUp: true,
    };
  }, [scrollKey]);

  function send() {
    markSending();
    if (connected) {
      pinToBottomOnSendIfWithinThreshold();
      connected.send();
      return;
    }
    if ((!w.draft.trim() && w.attachments.length === 0 && w.references.length === 0) || w.pending)
      return;
    if (fault !== "正常") {
      setSendError(`发送失败（${fault}），已为你保留当前草稿与选区。`);
      return;
    }
    setSendError("");
    pinToBottomOnSendIfWithinThreshold();
    if (fresh && fresh.id === active) {
      const row = { ...fresh, title: w.draft.trim().slice(0, 40) || fresh.title };
      setSessions((prev) => [row, ...prev]);
      setFresh(undefined);
    }
    launchMessage(active, w.draft, w.attachments, w.references, true);
  }

  function steerWith() {
    const text = w.draft.trim();
    if (!text || !w.pending) return;
    pinToBottomOnSendIfWithinThreshold();
    const now = Date.now();
    store((prev) => {
      const target = prev[active];
      if (!target) return prev;
      const draftPatch = {
        draft: "",
        selectionStart: 0,
        selectionEnd: 0,
        attachments: [],
        references: [],
        expanded: false,
      };
      if (active === "mind") {
        const steerMsg: AssistantMessage = {
          id: `steer-${now}`,
          role: "user",
          text,
          timestampMs: now,
        };
        return {
          ...prev,
          [active]: {
            ...target,
            ...draftPatch,
            assistantMessages: [...target.assistantMessages, steerMsg],
          },
        };
      }
      const turns = [...target.codingTurns];
      const last = turns[turns.length - 1];
      if (last) {
        turns[turns.length - 1] = {
          ...last,
          items: [
            ...last.items,
            {
              id: `steer-${now}`,
              kind: "markdown",
              text: `> 已收到补充内容：${text}`,
              startMs: now,
            },
          ],
        };
      }
      return {
        ...prev,
        [active]: {
          ...target,
          ...draftPatch,
          codingTurns: turns,
        },
      };
    });
  }

  function stopGeneration() {
    // Works even when user has typed draft text! Preserves all already streamed text.
    store((prev) => {
      const target = prev[active];
      if (!target?.pending) return prev;
      const now = Date.now();
      if (active === "mind") {
        const msgs = [...target.assistantMessages];
        const last = msgs[msgs.length - 1];
        if (last && last.role === "assistant") {
          msgs[msgs.length - 1] = { ...last, streaming: false, stopped: true };
        } else {
          msgs.push({
            id: `stopped-${now}`,
            role: "assistant",
            text: "已按要求停止等待。",
            timestampMs: now,
            stopped: true,
          });
        }
        return {
          ...prev,
          [active]: {
            ...target,
            pending: false,
            assistantWaiting: "none",
            assistantMessages: msgs,
          },
        };
      }
      const turns = [...target.codingTurns];
      const last = turns[turns.length - 1];
      if (last) {
        turns[turns.length - 1] = {
          ...last,
          isGenerating: false,
          stoppedByUser: true,
          completedAtMs: now,
          items: last.items.map((item) => {
            if (item.kind === "markdown") return { ...item, streaming: false };
            if (item.status === "running")
              return { ...item, status: "aborted", completedAtMs: now };
            return item;
          }),
        };
      }
      return {
        ...prev,
        [active]: {
          ...target,
          pending: false,
          codingTurns: turns,
        },
      };
    });
  }

  // Pending approvals across active coding session (NEVER folded)
  const allTurnItems = useMemo(
    () => (current ? w.codingTurns.flatMap((t) => t.items) : []),
    [current, w.codingTurns],
  );
  const approvalState = useMemo(() => extractPendingApprovals(allTurnItems), [allTurnItems]);

  function respondApproval(decision: "once" | "session" | "reject") {
    const pending = approvalState.current;
    if (!pending) return;
    const now = Date.now();
    const isReject = decision === "reject";
    const statusText = isReject
      ? "已取消更新。"
      : decision === "session"
        ? "已在本会话允许此操作，正在更新图表样式。"
        : "正在更新图表样式。";

    // Single-use / session-scoped approval NEVER changes long-term permissions in prefs!
    if (current) {
      setSessions((prev) =>
        prev.map((s) =>
          s.id === current.id ? { ...s, group: isReject ? "已完成" : "进行中" } : s,
        ),
      );
    }

    store((prev) => {
      const target = prev[active];
      if (!target) return prev;
      const turns = target.codingTurns.map((turn) => {
        if (!turn.items.some((item) => item.id === pending.id)) return turn;
        const nextItems: TurnItem[] = turn.items.map((item) =>
          item.id === pending.id && item.kind !== "markdown"
            ? {
                ...item,
                status: isReject ? "aborted" : "done",
                completedAtMs: now,
                detail:
                  decision === "once"
                    ? "用户选择：仅允许这次（未提升长期权限）"
                    : decision === "session"
                      ? "用户选择：本会话允许（未提升长期权限）"
                      : "用户拒绝了该操作",
              }
            : item,
        );
        nextItems.push({
          id: `appr-res-${now}`,
          kind: "markdown",
          text: statusText,
          startMs: now,
          completedAtMs: now,
        });
        return { ...turn, items: nextItems, completedAtMs: now };
      });
      return {
        ...prev,
        [active]: {
          ...target,
          codingTurns: turns,
          messages: [...target.messages, statusText],
        },
      };
    });
  }

  function openFileRequest(payload: FileOpenPayload) {
    if (!current) return;
    const req: ReceiverRequest = {
      kind: "file",
      targetSurface: "workbench-file",
      sessionId: current.id,
      sessionTitle: current.title,
      device: current.project.device,
      projectName: current.project.name,
      directory: current.directory,
      path: payload.path,
      line: payload.line ?? 18,
      timestampMs: Date.now(),
    };
    store((prev) => {
      const target = prev[active] ?? workspace(active, current);
      const nextWb = openFileTab(target.workbench, payload.path, {
        preview: true,
        line: payload.line ?? 18,
        forceSource: true,
      });
      return {
        ...prev,
        [active]: {
          ...target,
          open: true,
          located: true,
          locatedPath: payload.path,
          locatedLine: payload.line ?? 18,
          lastReceiverRequest: req,
          workbench: nextWb,
        },
      };
    });
  }

  function openHtmlRequest(payload: HtmlPreviewPayload) {
    if (current) {
      const req: ReceiverRequest = {
        kind: "html",
        targetSurface: "workbench-html",
        sessionId: current.id,
        sessionTitle: current.title,
        device: current.project.device,
        projectName: current.project.name,
        directory: current.directory,
        title: payload.title,
        html: payload.html,
        timestampMs: Date.now(),
      };
      store((prev) => {
        const target = prev[active] ?? workspace(active, current);
        const nextWb = openHtmlTab(target.workbench, payload.title, payload.html);
        return {
          ...prev,
          [active]: {
            ...target,
            open: true,
            lastReceiverRequest: req,
            workbench: nextWb,
          },
        };
      });
    } else {
      const req: ReceiverRequest = {
        kind: "html",
        targetSurface: "assistant-html-overlay",
        sessionId: "mind",
        sessionTitle: name,
        device: "林间的 MacBook",
        projectName: "助理主对话",
        directory: "~",
        title: payload.title,
        html: payload.html,
        timestampMs: Date.now(),
      };
      change({ lastReceiverRequest: req });
      setAssistantHtml(payload);
    }
  }

  function retryLatestTurn() {
    if (active === "mind") {
      launchMessage("mind", "重新整理刚才的结果", [], [], false);
      return;
    }
    const lastTurn = w.codingTurns[w.codingTurns.length - 1];
    launchMessage(active, lastTurn?.userText ?? "重试上一轮任务", [], [], false);
  }

  // Triggered from Demo Controls (⌘⇧D) to verify edge cases interactively
  // Track scrollbar drag (pointerdown) and keyboard scroll keys so scroll restoration yields to user input
  useEffect(() => {
    void active;
    const el = scrollRef.current;
    if (!el) return;
    const markUserScroll = () => {
      lastUserScrollInputRef.current = Date.now();
      programmaticFollowUntilRef.current = 0;
      settleUntilRef.current = 0;
    };
    const onKey = (e: KeyboardEvent) => {
      if (["PageUp", "PageDown", "ArrowUp", "ArrowDown", "Home", "End", " "].includes(e.key)) {
        markUserScroll();
      }
    };
    el.addEventListener("pointerdown", markUserScroll, { passive: true });
    el.addEventListener("keydown", onKey);
    return () => {
      el.removeEventListener("pointerdown", markUserScroll);
      el.removeEventListener("keydown", onKey);
    };
  }, [active]);

  const asideRef = useRef<HTMLElement>(null);
  const lastSwitch = useRef({ key: scrollKey, time: -Infinity });
  const restoringLayout = Boolean(connected?.restoringLayout);
  const waitingForRows = Boolean(connected?.loading);
  const restoreStart = useRef({ key: scrollKey, time: Date.now() });
  useLayoutEffect(() => {
    if (lastSwitch.current.key === scrollKey) {
      asideRef.current?.toggleAttribute("data-terminal-fade", fade);
      return;
    }
    const now = performance.now();
    const rapid = lastSelection.current.immediate || now - lastSwitch.current.time < 120;
    asideRef.current?.toggleAttribute("data-terminal-fade", fade && !rapid);
    lastSelection.current.immediate = false;
    lastSwitch.current = { key: scrollKey, time: now };
    // Cancel just the transition triggered by changing sessions. Manual
    // resizing and toggling keep their normal motion.
    for (const animation of asideRef.current?.getAnimations?.() ?? []) {
      if ("transitionProperty" in animation && animation.transitionProperty === "width")
        animation.cancel();
    }
    const el = scrollRef.current;
    if (!el?.animate || !fade || rapid) return;
    const animation = el.animate([{ opacity: 0 }, { opacity: 1 }], {
      duration: 100,
      easing: "ease-out",
    });
    return () => animation.cancel();
  }, [scrollKey, fade]);

  // A cached transcript, its layout and missing image sizes can arrive in
  // different frames. Follow real size changes until the user takes over.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    const lane = laneRef.current;
    if (!el || !lane) return;
    if (restoreStart.current.key !== scrollKey)
      restoreStart.current = { key: scrollKey, time: Date.now() };
    const started = restoreStart.current.time;
    if (lastUserScrollInputRef.current >= started) return;
    const saved = scrollPositionsRef.current[scrollKey];
    if (!saved && !live) return;
    const caughtUp = saved?.caughtUp ?? true;
    caughtUpRef.current = caughtUp;
    const restore = () => {
      if (scrollRef.current !== el || lastUserScrollInputRef.current >= started) return;
      programmaticFollowUntilRef.current = Date.now() + 80;
      el.scrollTop =
        !saved || caughtUp
          ? el.scrollHeight
          : ((saved.anchor && readingTop(el, saved.anchor)) ?? saved.scrollTop);
      prevScrollTopRef.current = Math.round(el.scrollTop);
      const distanceFromBottom = Math.max(
        0,
        Math.round(el.scrollHeight - el.scrollTop - el.clientHeight),
      );
      setScrollState((state) =>
        state.caughtUp === caughtUp && state.distanceFromBottom === distanceFromBottom
          ? state
          : { caughtUp, distanceFromBottom },
      );
    };
    restore();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (lastUserScrollInputRef.current >= started) {
        observer.disconnect();
        return;
      }
      restore();
      if (
        !waitingForRows &&
        !restoringLayout &&
        !lane.querySelector(".imageTrigger:not(.sizedReplyImage) .imageFallback")
      )
        observer.disconnect();
    });
    observer.observe(lane);
    return () => observer.disconnect();
  }, [scrollKey, live, waitingForRows, restoringLayout]);

  // Only a locally initiated send may animate the incoming user bubble.
  const latestTurnId = w.codingTurns.at(-1)?.id;
  const enteringTurn =
    sentAfter.current?.session === active && sentAfter.current.last !== latestTurnId
      ? latestTurnId
      : undefined;
  useEffect(() => {
    if (enteringTurn || sentAfter.current?.session !== active) sentAfter.current = null;
  }, [active, enteringTurn]);

  const totalDiffFiles = w.codingTurns.reduce(
    (sum, t) => sum + (t.diffFileChanges?.length ?? 0),
    0,
  );
  const isSessionGenerating = current
    ? w.pending
    : Boolean(connected ? connected.assistantRunning : w.pending || w.assistantWaiting !== "none");
  const isSessionGeneratingRef = useRef(isSessionGenerating);
  isSessionGeneratingRef.current = isSessionGenerating;
  allowSmoothFollowRef.current =
    motions[prefs.motion] !== "always" && !(motions[prefs.motion] === "user" && reduced);
  const prevActiveForScrollRef = useRef(active);
  const prevPendingForScrollRef = useRef(isSessionGenerating);
  const prevDiffCountForScrollRef = useRef(totalDiffFiles);

  // Smooth auto-follow ONLY when caughtUp === true (never pulls user back when reading scrolled up!)
  // Continues through turn completion & late diff summary cards so the bottom changeSummaryCard stays in view.
  const lastAssistantTextLen =
    w.assistantMessages[w.assistantMessages.length - 1]?.text.length ?? 0;
  const contentFingerprint = `${connected?.revision}:${active}:${w.codingTurns.length}:${w.codingTurns
    .map(
      (t) =>
        `${t.items.length}:${t.isGenerating}:${t.diffFileChanges?.length ?? 0}:${t.completedAtMs ?? 0}:${t.stoppedByUser ? 1 : 0}:${t.errorKind ?? ""}`,
    )
    .join(
      ",",
    )}:${w.assistantMessages.length}:${lastAssistantTextLen}:${w.assistantWaiting}:${isSessionGenerating ? 1 : 0}`;

  // biome-ignore lint/correctness/useExhaustiveDependencies: Fingerprint intentionally triggers scroll follow when transcript grows or settles.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const now = Date.now();
    if (prevActiveForScrollRef.current !== active) {
      prevActiveForScrollRef.current = active;
      prevPendingForScrollRef.current = isSessionGenerating;
      prevDiffCountForScrollRef.current = totalDiffFiles;
      settleUntilRef.current = isSessionGenerating ? now + 2000 : 0;
      return;
    }
    const wasPending = prevPendingForScrollRef.current;
    prevPendingForScrollRef.current = isSessionGenerating;
    const prevDiffCount = prevDiffCountForScrollRef.current;
    prevDiffCountForScrollRef.current = totalDiffFiles;

    const justFinished = wasPending && !isSessionGenerating;
    const diffGrew = totalDiffFiles > prevDiffCount;
    if (isSessionGenerating || justFinished || diffGrew) {
      settleUntilRef.current = Math.max(settleUntilRef.current, now + 2000);
    }
    const hasSettlingTail = now < settleUntilRef.current || justFinished || diffGrew;

    const distance = Math.max(0, Math.round(el.scrollHeight - el.scrollTop - el.clientHeight));
    const userRecentlyInteracted = now - lastUserScrollInputRef.current <= USER_INPUT_WINDOW_MS;
    if (
      !userRecentlyInteracted &&
      shouldAutoFollow({
        isGenerating: isSessionGenerating,
        caughtUp: caughtUpRef.current,
        isAppendedPrompt: false,
        hasSettlingTail,
      })
    ) {
      if (distance > DRIFT_TOLERANCE_PX) {
        const behavior =
          allowSmoothFollowRef.current && shouldUseSmoothFollow(distance, el.clientHeight)
            ? "smooth"
            : "auto";
        programmaticFollowUntilRef.current = now + (behavior === "smooth" ? 650 : 60);
        el.scrollTo({ top: el.scrollHeight, behavior });
      }
      caughtUpRef.current = true;
      setScrollState((prev) =>
        prev.distanceFromBottom === 0 && prev.caughtUp
          ? prev
          : { distanceFromBottom: 0, caughtUp: true },
      );
    } else {
      setScrollState((prev) =>
        prev.distanceFromBottom === distance ? prev : { ...prev, distanceFromBottom: distance },
      );
    }
  }, [contentFingerprint, isSessionGenerating, active, totalDiffFiles]);

  // Keep viewport genuinely pinned to bottom when .lane grows asynchronously during generation
  // or right after turn completion (e.g. changeSummaryCard, turnFooter, code blocks, images).
  useEffect(() => {
    void [active, starting];
    const lane = laneRef.current;
    if (!lane || typeof ResizeObserver === "undefined") return;
    const followOnGrow = () => {
      const el = scrollRef.current;
      if (!el) return;
      const now = Date.now();
      const userRecentlyInteracted = now - lastUserScrollInputRef.current <= USER_INPUT_WINDOW_MS;
      const isFollowing = isSessionGeneratingRef.current || now < settleUntilRef.current;
      if (!caughtUpRef.current) {
        const saved = scrollPositionsRef.current[scrollKey];
        // A wheel event may precede its scroll event. Never undo pending input.
        if (saved?.anchor && !saved.caughtUp && Math.abs(el.scrollTop - saved.scrollTop) < 1) {
          const adjusted = readingTop(el, saved.anchor);
          if (adjusted !== undefined && Math.abs(el.scrollTop - adjusted) >= 1) {
            el.scrollTop = adjusted;
            saved.scrollTop = Math.round(el.scrollTop);
          }
        }
        return;
      }
      if (userRecentlyInteracted || !isFollowing) return;
      const distance = Math.max(0, Math.round(el.scrollHeight - el.scrollTop - el.clientHeight));
      if (distance <= DRIFT_TOLERANCE_PX) return;
      const behavior =
        allowSmoothFollowRef.current && shouldUseSmoothFollow(distance, el.clientHeight)
          ? "smooth"
          : "auto";
      programmaticFollowUntilRef.current = now + (behavior === "smooth" ? 650 : 60);
      el.scrollTo({ top: el.scrollHeight, behavior });
      caughtUpRef.current = true;
      setScrollState((prev) =>
        prev.distanceFromBottom === 0 && prev.caughtUp
          ? prev
          : { distanceFromBottom: 0, caughtUp: true },
      );
    };
    const ro = new ResizeObserver(followOnGrow);
    ro.observe(lane);
    return () => ro.disconnect();
  }, [active, starting, scrollKey]);

  useEffect(() => {
    function resize() {
      measure(window.innerWidth);
    }
    function key(e: KeyboardEvent) {
      if (e.isComposing || e.keyCode === 229 || e.defaultPrevented) return;
      if (connected) {
        if (connected.nativePanelOpen || connected.externalModalOpen) return;
        if (!modal && !connected.requestPending && (e.metaKey || e.ctrlKey) && e.key === ",") {
          e.preventDefault();
          settings();
          return;
        }
        if (
          !modal &&
          !connected.requestPending &&
          (e.metaKey || e.ctrlKey) &&
          !e.shiftKey &&
          e.code === "Digit1"
        ) {
          e.preventDefault();
          connected.onSelectAssistant?.();
          return;
        }
        if (
          !modal &&
          !connected.requestPending &&
          (e.metaKey || e.ctrlKey) &&
          e.shiftKey &&
          e.code === "KeyK"
        ) {
          e.preventDefault();
          connected.onSelectKanban?.();
          return;
        }
        if (
          !modal &&
          !connected.requestPending &&
          (!connected.busy || connected.assistantSidebar?.paired) &&
          (e.metaKey || e.ctrlKey) &&
          !e.shiftKey &&
          e.code === "KeyK"
        ) {
          e.preventDefault();
          connected.onOpenSearch?.();
          show("搜索会话");
          return;
        }
        if (modal || zoomPayload || htmlModal) return;
        if (e.key === "Escape" && opened) {
          const activeEl = document.activeElement;
          const inTerminal =
            activeEl instanceof Element &&
            Boolean(activeEl.closest("[data-terminal-viewport], .xterm"));
          if (!inTerminal) {
            e.preventDefault();
            if (assistantPage) setAssistantHtml(null);
            else if (isAssistantDrawerOpen) {
              connected.onCloseAssistantDrawer?.();
            } else {
              connected.workbench?.close();
            }
            requestAnimationFrame(focusComposer);
          }
          return;
        }
        if (!e.metaKey && !e.ctrlKey) return;
        if (current && connected.workbench?.available && e.shiftKey && e.code === "KeyE") {
          e.preventDefault();
          connected.workbench.openFiles();
          return;
        }
        if (
          current &&
          connected.workbench?.available &&
          e.shiftKey &&
          (e.code === "KeyD" || e.code === "KeyG")
        ) {
          e.preventDefault();
          connected.workbench.openDiff();
          return;
        }
        if (current && connected.workbench?.available && !e.shiftKey && e.code === "KeyJ") {
          e.preventDefault();
          connected.workbench.openTerminal("keyboard");
          return;
        }
        if (!connected.busy && e.code === `Key${prefs.shortcut.slice(-1)}`) {
          e.preventDefault();
          create();
        }
        return;
      }
      if (modal || zoomPayload || htmlModal) return;
      if (e.key === "Escape" && opened) {
        updateWorkbench((prev) => ({ ...prev, open: false, maximized: false }));
        requestAnimationFrame(() => draftRef.current?.focus());
      }
      if (!e.metaKey && !e.ctrlKey) return;
      if (current && e.shiftKey && e.code === "KeyE") {
        e.preventDefault();
        updateWorkbench((prev) => openBlankFileTab(prev));
        return;
      }
      if (current && e.shiftKey && e.code === "KeyG") {
        e.preventDefault();
        updateWorkbench((prev) => openDiffTab(prev, "main"));
        return;
      }
      if (e.code === `Key${prefs.shortcut.slice(-1)}`) {
        e.preventDefault();
        create();
        return;
      }
      if (current && !e.shiftKey && e.code === "KeyJ") {
        e.preventDefault();
        updateWorkbench((prev) => {
          const existingTerm = prev.tabs.find((t) => t.kind === "terminal");
          return existingTerm
            ? { ...prev, open: true, activeTabId: existingTerm.id }
            : openTerminalTab(prev);
        });
        return;
      }
      if (e.key === ",") {
        e.preventDefault();
        settings();
      }
      if (e.code === "KeyK") {
        e.preventDefault();
        show("搜索会话");
      }
    }
    const unsubscribe = connected?.onCommand?.((command) => {
      if (modal || connected.nativePanelOpen || connected.requestPending) return;
      if (command === "settings") {
        settings();
        return;
      }
      if (command === "assistant") {
        connected.onSelectAssistant?.();
        return;
      }
      if (command === "kanban") {
        connected.onSelectKanban?.();
        return;
      }
      if (command === "refresh" && (!connected.busy || connected.assistantSidebar?.paired)) {
        connected.onRefresh?.();
        return;
      }
      if (command === "search" && (!connected.busy || connected.assistantSidebar?.paired)) {
        connected.onOpenSearch?.();
        show("搜索会话");
        return;
      }
      if (connected.busy) return;
      if (command === "newSession") create();
      if (command === "info") setSessionInfoOpen(!sessionInfoOpen);
      if (command === "files") connected.workbench?.openFiles();
      if (command === "diff") connected.workbench?.openDiff();
      if (command === "terminal") connected.workbench?.openTerminal("menu");
    });
    window.addEventListener("resize", resize);
    window.addEventListener("keydown", key);
    return () => {
      unsubscribe?.();
      window.removeEventListener("resize", resize);
      window.removeEventListener("keydown", key);
    };
  });

  useEffect(() => {
    const el = chatRef.current;
    if (!el) return;
    const sync = () => setChatWidth(Math.round(el.getBoundingClientRect().width));
    sync();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(sync);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (connected?.onboardingOpen && modal === "设置") {
      show("");
    }
  }, [connected?.onboardingOpen, modal]);

  useEffect(() => {
    connected?.onModalChange?.(Boolean(modal || zoomPayload || htmlModal));
  }, [connected?.onModalChange, modal, zoomPayload, htmlModal]);

  const source = connected?.childSource;
  const snapshotSession = current ? source?.view.sessionId : source?.view.assistant?.sessionId;
  const snapshotTarget =
    source?.view.targetKey && snapshotSession
      ? {
          targetKey: source.view.targetKey,
          sessionId: snapshotSession,
          scope: current ? "session" : "assistant",
        }
      : undefined;
  const richCallbacks: RichContentCallbacks = connected
    ? {
        sessionKind: current ? "coding" : "assistant",
        collapseLongCode: prefs.collapseLongCode,
        collapseToolCalls: prefs.collapseToolCalls,
        onZoom: setZoomPayload,
        htmlTheme: resolvedTheme,
        renderHTML: snapshotRenderer(
          source?.bridge.files,
          snapshotTarget,
          resolvedTheme,
          source?.view.hubStatus === "connected" || !!source?.view.connected,
        ),
        renderMedia:
          connected.childSource &&
          documentMedia(
            connected.childSource.bridge.files,
            connected.childSource.target,
            connected.childSource.cwd,
            setZoomPayload,
          ),
        onOpenLink: (href, _title, sourceSessionId) => {
          if (href.startsWith("koto://") && connected.onOpenSource) {
            connected.onOpenSource(href);
            return;
          }
          if (current && connected.workbench?.available && !/^https?:\/\//i.test(href)) {
            connected.workbench.openFile({ path: href });
            return;
          }
          void connected
            .openLink(
              href,
              !current ? { assistant: true } : sourceSessionId ? { sourceSessionId } : undefined,
            )
            .then(notify);
        },
        onOpenFile: ({ path, line, href }) => {
          if (current && connected.workbench?.available) {
            connected.workbench.openFile(
              href ? { path: href } : { path, ...(line ? { line } : {}) },
            );
          } else {
            void connected.openLink(line ? `${path}:${line}` : path).then(notify);
          }
        },
        onRevealFile:
          current && connected.workbench?.revealFile
            ? ({ path, href }) => {
                connected.workbench?.revealFile?.({ path: href ?? path });
              }
            : undefined,
        onOpenHtml:
          current && connected.workbench?.available
            ? (payload) => connected.workbench?.openHtml(payload)
            : (payload) => setAssistantHtml(payload),
        onQuoteReference: current && connected.quoteReference ? quoteReference : undefined,
      }
    : {
        sessionKind: current ? "coding" : "assistant",
        collapseLongCode: prefs.collapseLongCode,
        collapseToolCalls: prefs.collapseToolCalls,
        offline,
        onOpenFile: openFileRequest,
        onRevealFile: ({ path }) => notify(`已模拟用 Finder 打开：${path}`),
        onOpenHtml: openHtmlRequest,
        onOpenLink: (url, title) => notify(`已模拟打开链接：${title}（${url}）`),
        onQuoteReference: (refStr) => {
          change({ references: Array.from(new Set([...w.references, refStr])) });
          requestAnimationFrame(() => draftRef.current?.focus());
        },
        onZoom: (payload) => setZoomPayload(payload),
        onCopyRecord: (record) => setLastCopy(record),
      };

  const togglePreviewStatus = (id: string, action: "settle" | "reopen") => {
    if (connected?.toggleSessionStatus) {
      connected.toggleSessionStatus(id, action);
      return;
    }
    setSessions((prev) =>
      prev.map((s) =>
        s.id === id ? { ...s, group: action === "settle" ? "已完成" : "进行中" } : s,
      ),
    );
  };

  const renameSessionInline = (id: string, title: string) => {
    if (connected?.renameSession) {
      void connected.renameSession(id, title);
      return;
    }
    setSessions((prev) => prev.map((s) => (s.id === id ? { ...s, title } : s)));
  };

  const navigation = (
    <Navigation
      {...{ sessions, name, select, offline, settings }}
      active={connectedSurface === "coding" ? (connected?.openingId ?? active) : active}
      {...(connected ? { connected } : {})}
      onToggleStatus={togglePreviewStatus}
      onRenameSession={renameSessionInline}
      onDeleteSession={openDeleteModal}
      onHandoffSession={
        connected?.openHandoff ? (target) => connected.openHandoff?.(target.id) : undefined
      }
      pendingStatusIds={connected?.pendingStatusIds}
      create={create}
      add={connected ? connected.add : () => show("添加项目文件夹")}
      openSearch={() => {
        connected?.onOpenSearch?.();
        show("搜索会话");
      }}
    />
  );

  const recover = () => {
    fail("正常");
    setSendError("");
  };

  const showScrollButton = shouldShowScrollToBottomButton({
    distanceFromBottom: scrollState.distanceFromBottom,
    isPinnedToBottom: scrollState.caughtUp,
    isObstructed: Boolean(modal || zoomPayload || htmlModal),
    hasNewMessageBanner: false,
  });

  const railItems = useMemo(
    () =>
      current ? buildCodingRailItems(w.codingTurns) : buildAssistantRailItems(w.assistantMessages),
    [current, w.codingTurns, w.assistantMessages],
  );
  const showMessageRail =
    Boolean(current) &&
    !starting &&
    !connected?.loading &&
    railItems.length >= 2 &&
    chatWidth >= 380;
  const railInset = showMessageRail && chatWidth < (prefs.wide ? 1200 : 780) + 76;
  const reduceMotion =
    motions[prefs.motion] === "always" || (motions[prefs.motion] === "user" && Boolean(reduced));

  const handleJumpToRailItem = useCallback(
    (_id: string, element: HTMLElement, isLast: boolean) => {
      const el = scrollRef.current;
      if (!el) return;
      const behavior: ScrollBehavior = reduceMotion ? "auto" : "smooth";
      if (isLast) {
        programmaticFollowUntilRef.current = Date.now() + (reduceMotion ? 80 : 700);
        el.scrollTo({ top: el.scrollHeight, behavior });
        caughtUpRef.current = true;
        setScrollState({ distanceFromBottom: 0, caughtUp: true });
        scrollPositionsRef.current[scrollKey] = {
          scrollTop: Math.max(0, el.scrollHeight - el.clientHeight),
          distanceFromBottom: 0,
          caughtUp: true,
        };
        return;
      }
      lastUserScrollInputRef.current = Date.now();
      programmaticFollowUntilRef.current = 0;
      settleUntilRef.current = 0;
      const viewportRect = el.getBoundingClientRect();
      const targetRect = element.getBoundingClientRect();
      const topClearance = 72;
      const centeredTop =
        el.scrollTop +
        targetRect.top -
        viewportRect.top -
        Math.max(topClearance, (el.clientHeight - targetRect.height) / 3);
      el.scrollTo({ top: Math.max(0, centeredTop), behavior });
    },
    [scrollKey, reduceMotion],
  );

  const content = (
    <DesignProvider
      reducedMotion={motions[prefs.motion]}
      scrollbarMode={scrollbars[prefs.scrollbar]}
      theme={themeMode}
      typography={{ ...p, lineHeightMode: p.auto ? "auto" : "unified" }}
    >
      <div
        className="desktop"
        data-session={connected?.sessionId}
        data-connected={live || undefined}
        data-request-pending={connected?.requestPending || undefined}
        data-last-copy-kind={lastCopy?.kind ?? ""}
        data-last-copy-text={lastCopy?.text ?? ""}
        data-last-copy-html={lastCopy?.html ?? ""}
        data-last-receiver={
          w.lastReceiverRequest
            ? JSON.stringify({
                kind: w.lastReceiverRequest.kind,
                targetSurface: w.lastReceiverRequest.targetSurface,
                sessionTitle: w.lastReceiverRequest.sessionTitle,
                device: w.lastReceiverRequest.device,
                directory: w.lastReceiverRequest.directory,
                path: w.lastReceiverRequest.path,
                line: w.lastReceiverRequest.line,
                title: w.lastReceiverRequest.title,
              })
            : ""
        }
        style={{ fontFamily: p.font === "宋体" ? "STSong, serif" : "var(--koto-font-sans)" }}
      >
        {!floating && (
          <div className="rail" style={{ width: nav }}>
            {navigation}
            <ResizeSash
              label="导航宽度"
              side="right"
              min={220}
              max={width - (opened ? 700 : 360)}
              value={nav}
              onResize={setLeft}
            />
          </div>
        )}
        <div
          ref={chatRef}
          className="chat"
          data-new-session={starting || undefined}
          inert={(overlay && opened) || maximized}
          style={maximized ? { display: "none" } : undefined}
        >
          <header className={current ? "chatBar" : "chatBar assistantBar"}>
            {!current && !isKanban ? (
              <>
                {floating && (
                  <Button
                    type="button"
                    variant="ghost"
                    shape="circle"
                    className="assistantNavToggle"
                    aria-label="会话导航"
                    title="会话导航"
                    onClick={() => show("会话导航")}
                  >
                    <Icon name="messages" size="sm" />
                  </Button>
                )}
                {connected?.onToggleAssistantDrawer ? (
                  <button
                    type="button"
                    className="identity assistantIdentityPill"
                    data-assistant-drawer-toggle="true"
                    data-task-drawer-toggle="true"
                    aria-expanded={isAssistantDrawerOpen}
                    aria-label={isAssistantDrawerOpen ? `收起${name}面板` : `打开${name}面板`}
                    title={isAssistantDrawerOpen ? "收起面板" : "查看概览、设备与任务看板"}
                    onClick={() => {
                      setAssistantHtml(null);
                      connected.onToggleAssistantDrawer?.();
                    }}
                  >
                    {identity}
                    {(connected.assistantSidebar?.globalLocked ||
                      (connected.assistantSidebar?.pendingProposals ?? 0) > 0) && (
                      <span
                        className={`assistantIdentityDot${
                          connected.assistantSidebar?.globalLocked ? " isDanger" : " isAttention"
                        }`}
                        aria-hidden="true"
                      />
                    )}
                    <span className="assistantIdentityChevron" aria-hidden="true">
                      <Icon name="chevron-right" size="sm" />
                    </span>
                  </button>
                ) : (
                  <div className="identity">{identity}</div>
                )}
              </>
            ) : floating ? (
              <button
                type="button"
                className="identity"
                onClick={() => show("会话导航")}
                title="会话导航"
              >
                {identity}
                <Icon name="chevron-down" size="sm" />
              </button>
            ) : (
              !starting && <div className="identity">{identity}</div>
            )}
            {current && (!starting || liveWb?.available) && (
              <div className="actions" style={starting ? { marginInlineStart: "auto" } : undefined}>
                {!starting && (
                  <Button
                    variant="ghost"
                    shape="circle"
                    aria-label="会话信息"
                    aria-pressed={sessionInfoOpen}
                    data-session-info-trigger="true"
                    onClick={() => setSessionInfoOpen(!sessionInfoOpen)}
                  >
                    <Icon name="info" />
                  </Button>
                )}
                <Button
                  variant="ghost"
                  shape="circle"
                  aria-disabled={live && !liveWb?.available}
                  title={live && !liveWb?.available ? "当前会话无法打开工作台" : "工作台"}
                  aria-label="工作台"
                  aria-pressed={opened}
                  onClick={() => {
                    if (live) {
                      if (liveWb?.available) liveWb.toggleOpen();
                    } else {
                      updateWorkbench((prev) => ({
                        ...prev,
                        open: !prev.open,
                        maximized: prev.open ? false : prev.maximized,
                      }));
                    }
                  }}
                >
                  <Icon name="panel-right" />
                </Button>
              </div>
            )}
          </header>

          {current && !starting && (
            <SessionInfoPanel
              key={scrollKey}
              open={sessionInfoOpen}
              mode={resolveSessionInfoMode(chatWidth, opened, prefs.wide ? 1200 : 780)}
              onClose={() => setSessionInfoOpen(false)}
              session={current}
              live={live}
              info={
                connected?.sessionInfo &&
                usageTarget?.owner === active &&
                usageTarget.parentScope === parentScope
                  ? { ...connected.sessionInfo, usage: usageTarget.source }
                  : connected?.sessionInfo
              }
              onNotify={notify}
            />
          )}

          {fault !== "正常" && (
            <div className="warning" role="alert">
              <Icon name="circle-alert" />
              {fault}
              <button
                type="button"
                onClick={() => (fault === "权限不足" ? settings("执行权限") : recover())}
              >
                {fault === "权限不足" ? "前往设置" : offline ? "重新连接" : "重试"}
              </button>
            </div>
          )}

          {sendError && (
            <div className="warning sendFailureBanner" role="alert">
              <Icon name="circle-alert" />
              <span>{sendError}</span>
              <button
                type="button"
                onClick={() => {
                  recover();
                  draftRef.current?.focus();
                }}
              >
                恢复并继续编辑
              </button>
            </div>
          )}

          <div
            className="transcriptViewport"
            data-has-rail={showMessageRail ? "true" : undefined}
            data-rail-inset={railInset ? "true" : undefined}
          >
            {!starting && (
              <div
                ref={bindScroll}
                className="scroll koto-scroll-area"
                data-reading-session={active}
                data-distance-from-bottom={scrollState.distanceFromBottom}
                data-caught-up={scrollState.caughtUp ? "true" : "false"}
                key={scrollKey}
                onWheel={(e) => {
                  lastUserScrollInputRef.current = Date.now();
                  programmaticFollowUntilRef.current = 0;
                  if (e.deltaY < 0) {
                    settleUntilRef.current = 0;
                    historyAutoLoad.onIntentUp();
                  }
                }}
                onTouchMove={() => {
                  lastUserScrollInputRef.current = Date.now();
                  programmaticFollowUntilRef.current = 0;
                  settleUntilRef.current = 0;
                }}
                onScroll={(e) => {
                  const el = e.currentTarget;
                  if (el !== scrollRef.current) return;
                  const scrollTop = Math.round(el.scrollTop);
                  const prevScrollTop = prevScrollTopRef.current;
                  prevScrollTopRef.current = scrollTop;
                  const distanceFromBottom = Math.max(
                    0,
                    Math.round(el.scrollHeight - el.scrollTop - el.clientHeight),
                  );
                  const now = Date.now();
                  const isUserWindow = now - lastUserScrollInputRef.current <= USER_INPUT_WINDOW_MS;
                  const isProgrammatic = !isUserWindow && now < programmaticFollowUntilRef.current;
                  if (isProgrammatic) {
                    if (isNearBottom(distanceFromBottom)) {
                      programmaticFollowUntilRef.current = 0;
                      caughtUpRef.current = true;
                      setScrollState({ distanceFromBottom: 0, caughtUp: true });
                      scrollPositionsRef.current[scrollKey] = {
                        scrollTop,
                        distanceFromBottom: 0,
                        caughtUp: true,
                      };
                    }
                    return;
                  }
                  const nextCaughtUp = nextCaughtUpAfterScroll({
                    prevCaughtUp: caughtUpRef.current,
                    prevScrollTop,
                    scrollTop,
                    distanceFromBottom,
                    isUserScroll: true,
                  });
                  caughtUpRef.current = nextCaughtUp;
                  setScrollState({
                    distanceFromBottom,
                    caughtUp: nextCaughtUp,
                  });
                  scrollPositionsRef.current[scrollKey] = {
                    scrollTop,
                    distanceFromBottom,
                    caughtUp: nextCaughtUp,
                    anchor: nextCaughtUp ? undefined : captureReadingAnchor(el),
                  };
                  historyAutoLoad.onScroll();
                }}
              >
                <div ref={laneRef} className="lane" style={{ maxWidth: prefs.wide ? 1200 : 780 }}>
                  {isKanban ? (
                    connected?.kanbanView
                  ) : (connected ? !current : Boolean(available.length && !current)) ? (
                    connected?.renderAssistantUnpaired ? (
                      connected.renderAssistantUnpaired((tab) => settings(tab))
                    ) : (
                      <>
                        {connected?.assistantTopSlot}
                        {w.assistantMessages.length === 0 && w.assistantWaiting === "none" ? (
                          <div className="empty">
                            <Icon name="sparkles" size="hero" />
                            <h2>{name}</h2>
                            <p>输入消息开始与{name}对话，或使用 @ 引用跨设备项目、会话与任务</p>
                          </div>
                        ) : (
                          <AssistantTranscriptView
                            messages={w.assistantMessages}
                            onApproval={connected?.onAssistantApprove}
                            renderDispatch={connected?.renderDispatch}
                            waitingVariant={w.assistantWaiting}
                            assistantName={name}
                            callbacks={richCallbacks}
                            onOpenSource={connected?.onOpenSource}
                            resolveSourceLabel={connected?.resolveSourceLabel}
                            onRetry={live ? undefined : retryLatestTurn}
                            onRetryFailed={connected?.onRetryAssistantFailed}
                            onEditFailed={connected?.onEditAssistantFailed}
                          />
                        )}
                        {connected?.assistantBottomSlot}
                      </>
                    )
                  ) : (
                    (connected?.loading ??
                    (!available.length ? (
                      <>
                        <div className="empty">
                          <Icon name="folder-plus" size="hero" />
                          <h2>还没有项目</h2>
                          <p>先添加一个项目文件夹，即可创建编码会话</p>
                        </div>
                        <Button
                          type="button"
                          variant="primary"
                          onClick={connected ? connected.add : () => show("添加项目文件夹")}
                        >
                          添加项目文件夹
                        </Button>
                      </>
                    ) : w.codingTurns.length === 0 ? (
                      <div className="codingTranscript" data-transcript-kind="coding">
                        {connected?.handoffBanner}
                        <ChildCards />
                      </div>
                    ) : (
                      <div className="codingTranscript" data-transcript-kind="coding">
                        {connected?.handoffBanner}
                        {connected?.historyNotice}
                        {codingHistoryPaging && (
                          <HistoryTopDivider
                            hasMore={codingHistoryPaging.hasMore}
                            delayedLoading={historyAutoLoad.delayedLoading}
                            error={codingHistoryPaging.error}
                            incomplete={codingHistoryPaging.incomplete}
                            reachedBurstLimit={historyAutoLoad.reachedBurstLimit}
                            onRetry={historyAutoLoad.onManualRetry}
                          />
                        )}
                        {w.codingTurns.map((turn, turnIndex) => {
                          const isLatestTurn = turnIndex === w.codingTurns.length - 1;
                          const canRecoverFailedTurn =
                            live &&
                            isLatestTurn &&
                            Boolean(turn.errorKind) &&
                            turn.errorKind !== "unresumable";
                          const hasExpiredAttachment = Boolean(
                            turn.userAttachments?.some((att) => att.expired || att.image?.expired),
                          );
                          return (
                            <CodingTurnView
                              key={turn.id}
                              sessionId={active}
                              turn={turn}
                              foldOverrides={foldOverrides}
                              onToggleFold={(key, next, sourceIds) =>
                                setFoldOverrides((prev) => {
                                  const updated = { ...prev, [key]: next };
                                  if (sourceIds) {
                                    for (const sid of sourceIds) {
                                      updated[`src:${sid}`] = next;
                                    }
                                  }
                                  return updated;
                                })
                              }
                              agentFontSize={p.agent}
                              callbacks={richCallbacks}
                              onOpenReview={
                                live
                                  ? liveWb?.available
                                    ? () => liveWb.openDiff()
                                    : undefined
                                  : () => updateWorkbench((prev) => openDiffTab(prev, "main"))
                              }
                              onRetry={
                                live
                                  ? canRecoverFailedTurn &&
                                    !hasExpiredAttachment &&
                                    connected?.onRetryTurn
                                    ? () => connected.onRetryTurn?.(turn)
                                    : undefined
                                  : retryLatestTurn
                              }
                              onEditTurn={
                                canRecoverFailedTurn && connected?.onEditFailedTurn
                                  ? () => connected.onEditFailedTurn?.(turn)
                                  : undefined
                              }
                              onRetryFailed={connected?.onRetryFailed}
                              onEditFailed={connected?.onEditFailed}
                              onDiscardFailed={connected?.onDiscardFailed}
                              onQuoteMessage={connected?.quoteMessage}
                              animateEnter={enteringTurn === turn.id}
                            />
                          );
                        })}
                      </div>
                    )))
                  )}
                  {current && connected?.requests}
                </div>
              </div>
            )}
            {showMessageRail && (
              <MessageScrollerRail
                items={railItems}
                scrollContainer={scrollNode}
                onJumpToItem={handleJumpToRailItem}
              />
            )}
          </div>

          {isKanban || (!current && connected && connected.renderAssistantUnpaired) ? null : (
            <ComposerPanel
              draftControls={current ? draftControls : undefined}
              aboveComposer={
                current ? (
                  <>
                    {connected?.notice}
                    {connected?.blockedPermission && (
                      <div
                        className="composerNotice"
                        role="status"
                        data-draft-ceiling-blocked="true"
                      >
                        <span>{connected.blockedPermission}</span>
                        <Button size="sm" variant="ghost" onClick={() => settings("执行权限")}>
                          查看执行权限
                        </Button>
                      </div>
                    )}
                    {connected?.question}
                  </>
                ) : (
                  connected?.assistantAboveComposer
                )
              }
              connected={current ? connected?.composer : connected?.assistantComposer}
              sessionId={current ? active : (connected?.assistantSessionContext ?? active)}
              sessionKind={current ? "coding" : "assistant"}
              assistantName={name}
              tool={current?.tool}
              device={current?.project.device ?? connected?.sessionDevice ?? "林间的 MacBook"}
              branch={current?.branch}
              draft={current ? w.draft : (connected?.assistantDraft ?? w.draft)}
              selectionStart={w.selectionStart}
              selectionEnd={w.selectionEnd}
              attachments={current ? w.attachments : []}
              references={current ? w.references : []}
              expanded={current ? w.expanded : Boolean(connected?.assistantExpanded)}
              model={w.model}
              effort={w.effort}
              usage={w.usage}
              isRunning={current ? w.pending : Boolean(connected?.assistantRunning)}
              disabled={
                current
                  ? (connected?.disabled ?? fault !== "正常")
                  : Boolean(connected?.assistantDisabled)
              }
              sendShortcut={prefs.sendShortcut === "Enter 发送" ? "enter" : "mod-enter"}
              pendingApproval={current ? approvalState.current : null}
              queuedApprovalsBehind={current ? approvalState.queuedBehind : 0}
              showScrollToBottom={showScrollButton}
              onScrollToBottom={() => {
                const el = scrollRef.current;
                if (!el) return;
                const distance = Math.max(0, el.scrollHeight - el.scrollTop - el.clientHeight);
                const useSmooth = distance <= el.clientHeight * 2;
                programmaticFollowUntilRef.current = Date.now() + (useSmooth ? 700 : 80);
                el.scrollTo({ top: el.scrollHeight, behavior: useSmooth ? "smooth" : "auto" });
                caughtUpRef.current = true;
                setScrollState({ distanceFromBottom: 0, caughtUp: true });
                scrollPositionsRef.current[scrollKey] = {
                  scrollTop: Math.max(0, el.scrollHeight - el.clientHeight),
                  distanceFromBottom: 0,
                  caughtUp: true,
                };
              }}
              insertReferenceRef={insertReferenceRef}
              draftRef={draftRef}
              onChangeDraft={(text, selectionStart, selectionEnd) => {
                if (!current && connected?.onAssistantDraftChange) {
                  connected.onAssistantDraftChange(text);
                  return;
                }
                setSendError("");
                change({ draft: text, selectionStart, selectionEnd });
              }}
              onChangeSelection={(selectionStart, selectionEnd) =>
                change({ selectionStart, selectionEnd })
              }
              onChangeExpanded={(expanded) => {
                if (!current && connected?.onAssistantExpandedChange) {
                  connected.onAssistantExpandedChange(expanded);
                  return;
                }
                change({ expanded });
              }}
              onAddAttachment={(att) => change({ attachments: [...w.attachments, att] })}
              onRemoveAttachment={(attId) =>
                change({ attachments: w.attachments.filter((a) => a.id !== attId) })
              }
              onAddReference={(refStr) =>
                change({ references: Array.from(new Set([...w.references, refStr])) })
              }
              onRemoveReference={(refStr) =>
                change({ references: w.references.filter((r) => r !== refStr) })
              }
              onChangeModel={(model) => change({ model })}
              onChangeEffort={(effort) => change({ effort })}
              onSend={
                !current && connected?.onAssistantSend
                  ? () => {
                      pinToBottomOnSendIfWithinThreshold();
                      connected.onAssistantSend?.();
                    }
                  : send
              }
              onSteer={
                connected
                  ? () => {
                      pinToBottomOnSendIfWithinThreshold();
                      markSending();
                      connected.send();
                    }
                  : steerWith
              }
              onStop={
                !current && connected?.onAssistantStop
                  ? connected.onAssistantStop
                  : (connected?.stop ?? stopGeneration)
              }
              onRespondApproval={respondApproval}
            />
          )}
        </div>

        <aside
          ref={asideRef}
          aria-label={isAssistantDrawerOpen ? "助理面板" : "工作台"}
          aria-hidden={!opened}
          inert={!opened}
          className={maximized ? "isMaximized" : undefined}
          style={{ width: opened ? panel : 0 }}
        >
          {opened && !overlay && !maximized && (
            <ResizeSash
              label={isAssistantDrawerOpen ? "助理面板宽度" : "工作台宽度"}
              side="left"
              reverse
              min={isAssistantDrawerOpen ? 300 : 340}
              max={Math.max(isAssistantDrawerOpen ? 300 : 340, width - nav - 360)}
              value={panel}
              onResize={(nextWidth) => {
                if (assistantPage) setHtmlWidth(nextWidth);
                else if (isAssistantDrawerOpen) connected?.onResizeAssistantDrawer?.(nextWidth);
                else if (live) liveWb?.resize(nextWidth);
                else updateWorkbench((prev) => ({ ...prev, width: nextWidth }));
              }}
            />
          )}
          {assistantPage ? (
            <AssistantHtmlPanel
              payload={assistantPage}
              theme={resolvedTheme}
              close={() => setAssistantHtml(null)}
            />
          ) : isAssistantDrawerOpen ? (
            connected?.renderAssistantDrawer?.((tab) => settings(tab))
          ) : (
            (liveWb?.available || (restoringLayout && opened)) &&
            liveWb?.render({
              shortcut: prefs.sendShortcut === "Enter 发送" ? "enter" : "mod-enter",
              panelWidth: panel,
              overlay,
              theme: resolvedTheme,
              onNotify: notify,
              onQuoteToDraft: quoteReference,
            })
          )}
        </aside>
      </div>

      {!live &&
        fault === "正常" &&
        Object.entries(spaces).map(
          ([id, space]) =>
            space.pending && (
              <PlaybackDriver key={id} id={id} isMind={id === "mind"} speed="1×" store={store} />
            ),
        )}

      {zoomPayload && (
        <ZoomOverlay
          payload={zoomPayload}
          close={() => setZoomPayload(null)}
          onCopyRecord={(record) => setLastCopy(record)}
        />
      )}

      {htmlModal && (
        <AssistantHtmlOverlay
          title={assistantHtml.title}
          html={assistantHtml.html}
          sessionName={name}
          device={current?.project.device ?? "本机"}
          theme={resolvedTheme}
          close={() => setAssistantHtml(null)}
        />
      )}

      {modal && (
        <Modal
          key={modal}
          title={modal}
          close={close}
          wide={modal === "设置"}
          search={modal === "搜索会话"}
          blocked={Boolean(connected?.nativePanelOpen)}
          restoreFocus={() => {
            if (!focusAfterSelection.current) return false;
            focusAfterSelection.current = false;
            focusComposer();
            return true;
          }}
        >
          {modal === "搜索会话" && (
            <ConversationSearch
              {...{ sessions, spaces, name, select }}
              live={live}
              searchItems={connected?.searchItems}
              activeScope={connected?.activeScope}
              busy={connected?.requestPending}
              hasAssistant={Boolean(connected?.assistantSidebar?.paired)}
              onClose={close}
            />
          )}
          {modal === "会话导航" && navigation}
          {modal === "重命名会话" && renameTarget && (
            <form
              className="sessionDialogForm"
              onSubmit={(e) => {
                e.preventDefault();
                submitRename();
              }}
            >
              <label htmlFor="rename-session-input">
                <span>会话标题</span>
                <Input
                  id="rename-session-input"
                  autoFocus
                  value={renameDraft}
                  onChange={(e) => setRenameDraft(e.target.value)}
                  placeholder="输入新的会话标题"
                />
              </label>
              <div className="dialogActions">
                <Button type="button" onClick={close}>
                  取消
                </Button>
                <Button type="submit" variant="primary" disabled={!renameDraft.trim()}>
                  保存名称
                </Button>
              </div>
            </form>
          )}
          {modal === "删除会话" && deleteTarget && (
            <div className="sessionDialogForm" data-delete-session-dialog="true">
              <p>
                确定要删除会话「<strong>{deleteTarget.title}</strong>
                」吗？删除后将无法恢复对话记录。
              </p>
              {connected?.side?.running(deleteTarget.id) && (
                <p>仍有侧聊正在运行，删除会话也会删除这些侧聊。</p>
              )}
              {deleteTarget.worktreeId && !deleteTarget.worktreeId.startsWith("external-") ? (
                <label className="deleteWorktreeOption">
                  <input
                    type="checkbox"
                    checked={deleteRemoveWorktree}
                    onChange={(e) => setDeleteRemoveWorktree(e.target.checked)}
                  />
                  <span>同时移除关联的 Git Worktree（默认保留）</span>
                </label>
              ) : (
                <p className="note">默认保留本地项目目录与工作树文件，仅删除此会话记录。</p>
              )}
              <div className="dialogActions">
                <Button type="button" onClick={close}>
                  取消
                </Button>
                <Button
                  type="button"
                  variant="danger"
                  data-delete-session={deleteTarget.id}
                  data-project-id={connected?.sessionProjectId?.(deleteTarget.id)}
                  data-target-key={connected?.targetKey}
                  data-confirmed-worktree-id={
                    deleteRemoveWorktree && deleteTarget.worktreeId
                      ? deleteTarget.worktreeId
                      : undefined
                  }
                  onClick={confirmDelete}
                >
                  确认删除
                </Button>
              </div>
            </div>
          )}
          {modal === "设置" && (
            <Settings
              {...{ prefs, patch, available, offline }}
              connectedPermissions={connected?.permissions}
              connectedHarnesses={connected?.harnesses}
              connectedAssistant={connected?.renderAssistantSettings?.((tab) => settings(tab))}
              connectedGeneral={connected?.generalSettings}
              connectedAdvanced={connected?.advancedSettings}
              hiddenSettings={connected?.hiddenSettings}
              connectedProjects={connected?.projectsSettings}
              connectedService={connected?.serviceSettings}
              connectedShortcuts={connected?.renderShortcuts?.({
                sendShortcut: prefs.sendShortcut,
                onChangeSendShortcut: (sendShortcut) => patch({ sendShortcut }),
              })}
              connectedAbout={connected?.aboutSettings}
              start={connected ? section || "常规" : section}
              startSeq={settingsNavSeq}
              onPageChange={category}
              narrow={width < 700}
              recover={(reason) => {
                if (reason === "权限不足" ? fault === reason : offline) recover();
              }}
            />
          )}
          {modal === "添加项目文件夹" &&
            projects.map((project) => (
              <button
                type="button"
                className="projectChoice"
                key={project.root}
                disabled={available.includes(project)}
                onClick={() => {
                  setProjects([...available, project]);
                  close();
                }}
              >
                <Icon name="folder" />
                {project.name} · {project.device}
                {available.includes(project) ? " · 已添加" : ""}
              </button>
            ))}
        </Modal>
      )}
      {!connected?.onToast && (
        <ToastStack
          items={previewToasts.items}
          floating
          onDismiss={previewToasts.dismiss}
          onPause={previewToasts.pause}
          onResume={previewToasts.resume}
        />
      )}
    </DesignProvider>
  );
  if (connected) {
    const system = connected.childSource?.bridge.system;
    const targetKey = connected.targetKey;
    return (
      <BrowserActions.Provider
        value={
          system && targetKey
            ? {
                list: async () => (await system({ kind: "browsers" })).browsers ?? [],
                open: (url, browserId) =>
                  void system({
                    kind: "web",
                    url,
                    browserId,
                    targetKey,
                    ...(!current ? { assistant: true } : {}),
                  }).then(
                    (result) => {
                      if (result.message) notify(result.message);
                    },
                    () => notify("无法打开链接，请重试"),
                  ),
              }
            : undefined
        }
      >
        <OpenSessionUsage.Provider
          value={(source) => {
            setUsageTarget(
              source.scope === parentScope ? undefined : { owner: active, source, parentScope },
            );
            setSessionInfoOpen(true);
          }}
        >
          {connected.childSource ? (
            <ChildProvider
              {...connected.childSource}
              visible={connected.activeSurface === "coding"}
              callbacks={richCallbacks}
            >
              {content}
            </ChildProvider>
          ) : (
            content
          )}
        </OpenSessionUsage.Provider>
      </BrowserActions.Provider>
    );
  }
  const byId = new Map(
    previewProjects.map((project) => [project.device, machineIcon(project.formFactor)] as const),
  );
  const previewId = current?.project.device ?? projects[0].device;
  return (
    <MachineIcons.Provider
      value={{ byId, current: byId.get(previewId) ?? "monitor", footer: "laptop" }}
    >
      {content}
    </MachineIcons.Provider>
  );
}
