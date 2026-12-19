import "./style.css";
import {
  Button,
  DesignProvider,
  Icon,
  Input,
  type ToastInput,
  ToastStack,
  useToastQueue,
} from "@koto/design";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AssistantAvatar } from "../desktop/assistant-avatar.tsx";
import type { ConnectedDesktop } from "../desktop/desktop.tsx";
import type { AssistantMessage, AssistantWaitingVariant } from "./assistant-bubble.ts";
import { type ComposerAttachment, ComposerPanel } from "./composer-panel.tsx";
import { extractPendingApprovals, type TurnItem } from "./conversation-engine.ts";
import { ConversationSearch } from "./conversation-search.tsx";
import { DraftControls } from "./draft-controls.tsx";
import {
  buildAssistantRailItems,
  buildCodingRailItems,
  MessageScrollerRail,
} from "./message-scroller-rail.tsx";
import { AssistantTranscriptView, type CodingTurn, CodingTurnView } from "./message-views.tsx";
import { Navigation } from "./navigation.tsx";
import { buildCrossPreviewHref } from "./preview-links.ts";
import { ResizeSash } from "./resize-sash.tsx";
import {
  AssistantHtmlOverlay,
  type CopyRecord,
  type FileOpenPayload,
  type HtmlPreviewPayload,
  type RichContentCallbacks,
  ZoomOverlay,
  type ZoomPayload,
} from "./rich-content.tsx";
import {
  type Fault,
  faults,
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
  shouldAutoFollow,
  shouldShowScrollToBottomButton,
  shouldUseSmoothFollow,
  USER_INPUT_WINDOW_MS,
} from "./scroll-follow.ts";
import { resolveSessionInfoMode, SessionInfoPanel } from "./session-info-popover.tsx";
import { initial, motions, Settings, scrollbars, type ThemeChoice, themes } from "./settings.tsx";
import { Choice, Modal } from "./shared.tsx";
import { getWorkbenchFixtures } from "./workbench-mock-data.ts";
import { WorkbenchPanel } from "./workbench-panel.tsx";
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

function clearPersisted(): void {
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Ignore
  }
}

const scenes = ["多机协作", "无项目", "新会话", "助理主对话"] as const;
type Scene = (typeof scenes)[number];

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
  onStartQueued,
}: {
  id: string;
  isMind: boolean;
  speed: string;
  store: React.Dispatch<React.SetStateAction<Record<string, Workspace>>>;
  onStartQueued: (sessionId: string) => void;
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
        onStartQueued(id);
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
        onStartQueued(id);
      });
    }

    return () => {
      cancelled = true;
      for (const t of timers) clearTimeout(t);
    };
  }, [id, isMind, speed, store, onStartQueued]);

  return null;
}

const DESKTOP_THEME_KEY = "koto.desktop.theme";
const DESKTOP_PREFS_KEY = "koto.desktop.prefs.v1";

function isThemeChoice(value: string | null): value is ThemeChoice {
  return value === "跟随系统" || value === "浅色" || value === "深色";
}

function readStoredDesktopPrefs(): Partial<typeof initial> {
  try {
    const raw = window.localStorage.getItem(DESKTOP_PREFS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Partial<typeof initial>;
    if (!parsed || typeof parsed !== "object") return {};
    const out: Partial<typeof initial> = {};
    if (parsed.theme && isThemeChoice(parsed.theme)) out.theme = parsed.theme;
    if (parsed.scrollbar && parsed.scrollbar in scrollbars) out.scrollbar = parsed.scrollbar;
    if (parsed.motion && parsed.motion in motions) out.motion = parsed.motion;
    if (typeof parsed.wide === "boolean") out.wide = parsed.wide;
    if (parsed.sendShortcut === "Enter 发送" || parsed.sendShortcut === "⌘/Ctrl+Enter 发送") {
      out.sendShortcut = parsed.sendShortcut;
    }
    if (typeof parsed.showPublicProseAlways === "boolean") {
      out.showPublicProseAlways = parsed.showPublicProseAlways;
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
    const themeParam = q.get("theme");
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
    let resolvedInitialTheme: ThemeChoice = stored.theme ?? initial.theme;
    if (themeParam === "dark") {
      resolvedInitialTheme = "深色";
    } else if (themeParam === "light") {
      resolvedInitialTheme = "浅色";
    } else if (themeParam === "system") {
      resolvedInitialTheme = "跟随系统";
    } else if (live && !stored.theme) {
      const saved = window.localStorage.getItem(DESKTOP_THEME_KEY);
      resolvedInitialTheme = isThemeChoice(saved) ? saved : "跟随系统";
    }
    return {
      ...initial,
      ...stored,
      theme: resolvedInitialTheme,
      shared: nextShared,
    };
  } catch {
    return live ? { ...initial, theme: "跟随系统" } : initial;
  }
}

function captureScrollSnapshot(el: HTMLElement) {
  const distanceFromBottom = Math.max(
    0,
    Math.round(el.scrollHeight - el.scrollTop - el.clientHeight),
  );
  return {
    scrollTop: Math.round(el.scrollTop),
    caughtUp: isNearBottom(distanceFromBottom),
    distanceFromBottom,
  };
}

export function Desktop({
  reset,
  connected,
}: {
  reset?: () => void;
  connected?: ConnectedDesktop;
}) {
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
  const [scene, setScene] = useState<Scene>("多机协作");
  const [fault, fail] = useState<Fault>("正常");
  const [speed, pace] = useState("1×");
  const [modal, show] = useState<
    | ""
    | "搜索会话"
    | "会话导航"
    | "添加项目文件夹"
    | "重命名会话"
    | "删除会话"
    | "设置"
    | "演示控制"
  >("");
  const [sessionInfoOpen, setSessionInfoOpen] = useState(false);
  const [chatWidth, setChatWidth] = useState(() => window.innerWidth);
  const chatRef = useRef<HTMLDivElement>(null);
  const [section, category] = useState("");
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

  const draftRef = useRef<HTMLTextAreaElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [scrollNode, setScrollNode] = useState<HTMLDivElement | null>(null);
  // The outgoing scroller unmounts after the new one is already attached.
  const bindScroll = useCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    scrollRef.current = node;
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
  const queueSerial = useRef(0);

  // Reading position / scroll-follow tracking (Appendix C interaction.md)
  const [scrollState, setScrollState] = useState({
    distanceFromBottom: 0,
    caughtUp: true,
  });
  const laneRef = useRef<HTMLDivElement>(null);
  const caughtUpRef = useRef(true);
  const scrollPositionsRef = useRef<
    Record<string, { scrollTop: number; caughtUp: boolean; distanceFromBottom: number }>
  >({});
  const lastUserScrollInputRef = useRef(0);
  const programmaticFollowUntilRef = useRef(0);
  const settleUntilRef = useRef(0);
  const seenTurnIdsBySessionRef = useRef<Map<string, Set<string>>>(new Map());
  const animatedTurnIdsRef = useRef<{ session: string; ids: Set<string> }>({
    session: "",
    ids: new Set(),
  });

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
  const current = connected
    ? connectedSurface === "coding"
      ? connected.current
      : undefined
    : fresh?.id === active
      ? fresh
      : sessions.find((s) => s.id === active);
  const w = connected?.workspace ?? spaces[active] ?? workspace(active, current);
  const name = connected ? connected.assistantName?.trim() || "助理" : prefs.name.trim() || "助理";
  const p = prefs.local ?? prefs.shared;
  const offline = connected?.offline ?? (fault === "离线" || fault === "连接中断");
  const wb = w.workbench;
  const liveWb = live ? connected?.workbench : undefined;
  const isKanban = Boolean(connected && connectedSurface === "kanban");
  const isAssistantDrawerOpen = Boolean(
    connected && connectedSurface === "assistant" && connected.assistantDrawerOpen,
  );
  const opened = live
    ? Boolean(
        (current && liveWb?.available && liveWb.open) ||
          (connectedSurface === "assistant" && connected?.assistantDrawerOpen),
      )
    : !!current && wb.open;
  const floating = width < (opened ? 920 : 628);
  const overlay = width < 700;
  const nav = floating ? 0 : Math.min(left, width - (opened ? 700 : 360));
  const maximized = live
    ? Boolean(opened && !overlay && !isAssistantDrawerOpen && liveWb?.maximized)
    : opened && !overlay && wb.maximized;
  const wbWidth = live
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
      <AssistantAvatar name={name} size={24} />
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
              showPublicProseAlways: merged.showPublicProseAlways,
              collapseLongCode: merged.collapseLongCode,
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

  function close() {
    show("");
  }

  function settings(page = "") {
    category(page);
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

  function select(id: string) {
    const scroller = scrollRef.current;
    if (scroller) {
      scrollPositionsRef.current[active] = captureScrollSnapshot(scroller);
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
    } else if (starting) {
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

  function start(next: Scene) {
    clearPersisted();
    scrollPositionsRef.current = {};
    setZoomPayload(null);
    setAssistantHtml(null);
    setLastCopy(null);
    setScene(next);
    fail("正常");
    setSendError("");
    setFoldOverrides({});
    setProjects(next === "无项目" ? [] : [...projects]);
    const nextSessions = next === "无项目" ? [] : samples;
    setSessions(nextSessions);
    store(createInitialSpaces(nextSessions, {}));
    activate(next === "多机协作" && samples[0] ? samples[0].id : "mind");
    setFresh(undefined);
    if (next === "新会话") begin(projects[0]);
  }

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

  const startNextQueued = useCallback(
    (sessionId: string) => {
      let nextItem: {
        text: string;
        attachments: ComposerAttachment[];
        references: string[];
      } | null = null;
      store((prev) => {
        const target = prev[sessionId];
        if (!target || target.pending || target.queue.length === 0) return prev;
        const [head, ...rest] = target.queue;
        if (!head) return prev;
        nextItem = { text: head.text, attachments: head.attachments, references: head.references };
        return { ...prev, [sessionId]: { ...target, queue: rest } };
      });
      if (nextItem) {
        const item = nextItem as {
          text: string;
          attachments: ComposerAttachment[];
          references: string[];
        };
        setTimeout(() => {
          launchMessage(sessionId, item.text, item.attachments, item.references, false);
        }, 40);
      }
    },
    [launchMessage],
  );

  function send() {
    if (connected) {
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
    if (fresh && fresh.id === active) {
      const row = { ...fresh, title: w.draft.trim().slice(0, 40) || fresh.title };
      setSessions((prev) => [row, ...prev]);
      setFresh(undefined);
    }
    launchMessage(active, w.draft, w.attachments, w.references, true);
  }

  function queueDraft() {
    if (!w.draft.trim() && w.attachments.length === 0) return;
    if (fault !== "正常") {
      setSendError(`加入队列失败（${fault}），已为你保留当前草稿。`);
      return;
    }
    const id = `q-${++queueSerial.current}`;
    change({
      queue: [
        ...w.queue,
        {
          id,
          text: w.draft.trim() || "(仅附件)",
          attachments: [...w.attachments],
          references: [...w.references],
        },
      ],
      draft: "",
      selectionStart: 0,
      selectionEnd: 0,
      attachments: [],
      references: [],
      expanded: false,
    });
  }

  function steerWith(explicitText?: string) {
    const text = (explicitText ?? w.draft).trim();
    if (!text || !w.pending) return;
    const now = Date.now();
    store((prev) => {
      const target = prev[active];
      if (!target) return prev;
      const clearDraft = explicitText === undefined;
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
      if (active === "mind") {
        const steerMsg: AssistantMessage = {
          id: `steer-${now}`,
          role: "user",
          text: `[立即补充] ${text}`,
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
              text: `> 已收到立即补充指令：${text}`,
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

  function quoteFromWorkbench(reference: string, snippet?: string) {
    store((prev) => {
      const target = prev[active] ?? workspace(active, current);
      const nextRefs = Array.from(new Set([...target.references, reference]));
      let nextDraft = target.draft;
      if (snippet) {
        nextDraft = target.draft ? `${target.draft}\n\n${snippet}` : snippet;
      }
      const nextWb: WorkbenchState = {
        ...target.workbench,
        maximized: false,
        open: overlay ? false : target.workbench.open,
      };
      return {
        ...prev,
        [active]: {
          ...target,
          draft: nextDraft,
          selectionStart: nextDraft.length,
          selectionEnd: nextDraft.length,
          expanded: nextDraft.includes("\n") || target.expanded,
          references: nextRefs,
          open: nextWb.open,
          workbench: nextWb,
        },
      };
    });
    requestAnimationFrame(() => draftRef.current?.focus());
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
  function injectReadingInsertions() {
    const now = Date.now();
    if (active === "mind") {
      const extra: AssistantMessage[] = [
        {
          id: `ins-img-${now}`,
          role: "assistant",
          text: "",
          mediaOnly: true,
          imageCaption: "新到达的东澳湾潮位插图",
          timestampMs: now,
        },
        {
          id: `ins-msg-${now + 1}`,
          role: "assistant",
          text: "刚刚同步了一条新的潮位播报：预计 17:10 起开始落潮。",
          timestampMs: now + 1000,
        },
      ];
      change({ assistantMessages: [...w.assistantMessages, ...extra] });
    } else {
      const extraTurn: CodingTurn = {
        id: `ins-turn-${now}`,
        userText: "追加核对最新实测插图与工具输出",
        userTimestampMs: now,
        isGenerating: false,
        completedAtMs: now + 2000,
        items: [
          {
            id: `ins-r1-${now}`,
            kind: "read",
            label: "读取新增潮位插图",
            path: "assets/tide-live.svg",
            status: "done",
            startMs: now,
            completedAtMs: now + 1000,
          },
          {
            id: `ins-md-${now}`,
            kind: "markdown",
            text: "![东澳湾实时潮位](tide-coast)\n\n已插入新图片与后续工具输出。",
            startMs: now + 1200,
            completedAtMs: now + 2000,
          },
        ],
      };
      change({ codingTurns: [...w.codingTurns, extraTurn] });
    }
  }

  function triggerFailureState(kind: "business" | "technical") {
    const now = Date.now();
    if (active === "mind") {
      const errMsg: AssistantMessage = {
        id: `err-${now}`,
        role: "assistant",
        text:
          kind === "business"
            ? "未能生成指定日期的潮汐表。"
            : "流式连接在输出中途断开，以上为已收到部分。",
        timestampMs: now,
        errorKind: kind,
        errorMessage:
          kind === "business" ? "缺少 2026-12-20 站点数据" : "上游响应超时（已保留已有正文）",
      };
      change({
        pending: false,
        assistantWaiting: "none",
        assistantMessages: [...w.assistantMessages, errMsg],
      });
    } else {
      const errTurn: CodingTurn = {
        id: `err-turn-${now}`,
        userText: kind === "business" ? "执行潮位单元测试" : "同步远程构建产物",
        userTimestampMs: now,
        isGenerating: false,
        errorKind: kind,
        errorMessage:
          kind === "business"
            ? "断言失败：满潮刻度偏差超过 5 分钟"
            : "模型流式通道中断（网络抖动）",
        completedAtMs: now + 1500,
        items: [
          {
            id: `err-step-${now}`,
            kind: "command",
            label: kind === "business" ? "pnpm test src/chart.test.ts" : "sync-artifacts",
            detail:
              kind === "business"
                ? "AssertionError: expected 16:30 to equal 16:25"
                : "ETIMEDOUT: stream closed unexpectedly",
            status: "error",
            startMs: now,
            completedAtMs: now + 1200,
          },
          {
            id: `err-prose-${now}`,
            kind: "markdown",
            text:
              kind === "business"
                ? "测试执行阶段发现刻度偏差，你可以展开步骤查看错误堆栈或点击重试。"
                : "连接中断前已保留部分说明，点击重试可继续执行。",
            startMs: now + 1300,
          },
        ],
      };
      change({ pending: false, codingTurns: [...w.codingTurns, errTurn] });
    }
  }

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

  // Restore saved conversation reading scroll position when switching back to a session,
  // or pin to bottom when opening an unvisited session in live mode.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const saved = scrollPositionsRef.current[active];
    const switchStartedAt = Date.now();
    if (!saved) {
      if (!live) return;
      const pinBottom = () => {
        if (lastUserScrollInputRef.current >= switchStartedAt) return;
        programmaticFollowUntilRef.current = Date.now() + 80;
        el.scrollTop = el.scrollHeight;
        caughtUpRef.current = true;
        setScrollState({ distanceFromBottom: 0, caughtUp: true });
      };
      pinBottom();
      const raf = requestAnimationFrame(pinBottom);
      return () => {
        cancelAnimationFrame(raf);
      };
    }
    const applySaved = () => {
      if (lastUserScrollInputRef.current >= switchStartedAt) return;
      programmaticFollowUntilRef.current = Date.now() + 80;
      el.scrollTop = saved.scrollTop;
      const snap = captureScrollSnapshot(el);
      caughtUpRef.current = snap.caughtUp;
      setScrollState({ distanceFromBottom: snap.distanceFromBottom, caughtUp: snap.caughtUp });
    };
    applySaved();
    const raf = requestAnimationFrame(applySaved);
    const afterTransition = setTimeout(applySaved, 240);
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(afterTransition);
    };
  }, [active, live]);

  // Track newly appearing turns per session so newly sent / live turns animate upward smoothly,
  // while historical turns loaded on session switch appear immediately without rippling.
  if (animatedTurnIdsRef.current.session !== active) {
    animatedTurnIdsRef.current = { session: active, ids: new Set() };
  }
  const seenTurnIdsForActive = seenTurnIdsBySessionRef.current.get(active);
  for (const turn of w.codingTurns) {
    if (seenTurnIdsForActive) {
      if (!seenTurnIdsForActive.has(turn.id)) {
        animatedTurnIdsRef.current.ids.add(turn.id);
      }
    } else if (turn.isGenerating) {
      animatedTurnIdsRef.current.ids.add(turn.id);
    }
  }
  const turnIdsKey = w.codingTurns.map((t) => t.id).join(",");
  useEffect(() => {
    const ids = turnIdsKey ? turnIdsKey.split(",") : [];
    const existing = seenTurnIdsBySessionRef.current.get(active);
    if (existing) {
      for (const id of ids) existing.add(id);
    } else {
      seenTurnIdsBySessionRef.current.set(active, new Set(ids));
    }
  }, [active, turnIdsKey]);

  const totalDiffFiles = w.codingTurns.reduce(
    (sum, t) => sum + (t.diffFileChanges?.length ?? 0),
    0,
  );
  const wPendingRef = useRef(w.pending);
  wPendingRef.current = w.pending;
  const allowSmoothFollowRef = useRef(true);
  allowSmoothFollowRef.current =
    motions[prefs.motion] !== "always" && !(motions[prefs.motion] === "user" && reduced);
  const prevActiveForScrollRef = useRef(active);
  const prevPendingForScrollRef = useRef(w.pending);
  const prevDiffCountForScrollRef = useRef(totalDiffFiles);

  // Smooth auto-follow ONLY when caughtUp === true (never pulls user back when reading scrolled up!)
  // Continues through turn completion & late diff summary cards so the bottom changeSummaryCard stays in view.
  const contentFingerprint = `${connected?.revision}:${active}:${w.codingTurns.length}:${w.codingTurns
    .map(
      (t) =>
        `${t.items.length}:${t.isGenerating}:${t.diffFileChanges?.length ?? 0}:${t.completedAtMs ?? 0}:${t.stoppedByUser ? 1 : 0}:${t.errorKind ?? ""}`,
    )
    .join(",")}:${w.assistantMessages.length}:${w.assistantWaiting}`;

  // biome-ignore lint/correctness/useExhaustiveDependencies: Fingerprint intentionally triggers scroll follow when transcript grows or settles.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const now = Date.now();
    if (prevActiveForScrollRef.current !== active) {
      prevActiveForScrollRef.current = active;
      prevPendingForScrollRef.current = w.pending;
      prevDiffCountForScrollRef.current = totalDiffFiles;
      settleUntilRef.current = w.pending ? now + 2000 : 0;
      return;
    }
    const wasPending = prevPendingForScrollRef.current;
    prevPendingForScrollRef.current = w.pending;
    const prevDiffCount = prevDiffCountForScrollRef.current;
    prevDiffCountForScrollRef.current = totalDiffFiles;

    const justFinished = wasPending && !w.pending;
    const diffGrew = totalDiffFiles > prevDiffCount;
    if (w.pending || justFinished || diffGrew) {
      settleUntilRef.current = Math.max(settleUntilRef.current, now + 2000);
    }
    const hasSettlingTail = now < settleUntilRef.current || justFinished || diffGrew;

    const distance = Math.max(0, Math.round(el.scrollHeight - el.scrollTop - el.clientHeight));
    const userRecentlyInteracted = now - lastUserScrollInputRef.current <= USER_INPUT_WINDOW_MS;
    if (
      !userRecentlyInteracted &&
      shouldAutoFollow({
        isGenerating: w.pending,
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
  }, [contentFingerprint, w.pending, active, totalDiffFiles]);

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
      const isFollowing = wPendingRef.current || now < settleUntilRef.current;
      if (userRecentlyInteracted || !caughtUpRef.current || !isFollowing) return;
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
  }, [active, starting]);

  // Sync exact scrollbar gutter width on .scroll into parent .chat so floating composer aligns 0.0px with .lane
  useLayoutEffect(() => {
    void [active, prefs.scrollbar, opened, width, starting];
    const el = scrollRef.current;
    if (!el) return;
    const syncGutter = () => {
      const chatEl = el.closest<HTMLElement>(".chat");
      if (!chatEl) return;
      const gutter = Math.max(0, el.offsetWidth - el.clientWidth);
      chatEl.style.setProperty("--scroll-gutter-side", `${gutter / 2}px`);
    };
    syncGutter();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(syncGutter);
    ro.observe(el);
    return () => ro.disconnect();
  }, [active, prefs.scrollbar, opened, width, starting]);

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
        if (modal || zoomPayload || assistantHtml) return;
        if (e.key === "Escape" && opened) {
          const activeEl = document.activeElement;
          const inTerminal =
            activeEl instanceof Element &&
            Boolean(activeEl.closest("[data-terminal-viewport], .xterm"));
          if (!inTerminal) {
            e.preventDefault();
            if (isAssistantDrawerOpen) {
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
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.code === "KeyD") {
        e.preventDefault();
        if (!modal || modal === "演示控制") show(modal ? "" : "演示控制");
        return;
      }
      if (modal || zoomPayload || assistantHtml) return;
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
      if (command === "info") setSessionInfoOpen((v) => !v);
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
    void current?.id;
    setSessionInfoOpen(false);
  }, [current?.id]);

  useEffect(() => {
    if (connected?.onboardingOpen && modal === "设置") {
      show("");
    }
  }, [connected?.onboardingOpen, modal]);

  useEffect(() => {
    connected?.onModalChange?.(Boolean(modal || zoomPayload || assistantHtml));
  }, [connected?.onModalChange, modal, zoomPayload, assistantHtml]);

  const richCallbacks: RichContentCallbacks = connected
    ? {
        sessionKind: current ? "coding" : "assistant",
        collapseLongCode: prefs.collapseLongCode,
        onZoom: setZoomPayload,
        onOpenLink: (href) => {
          if (href.startsWith("koto://") && connected.onOpenSource) {
            connected.onOpenSource(href);
            return;
          }
          if (current && connected.workbench?.available && !/^https?:\/\//i.test(href)) {
            connected.workbench.openFile({ path: href });
            return;
          }
          void connected.openLink(href, !current ? { assistant: true } : undefined).then(notify);
        },
        onOpenFile: ({ path, line }) => {
          if (current && connected.workbench?.available) {
            connected.workbench.openFile({ path, ...(line ? { line } : {}) });
          } else {
            void connected.openLink(line ? `${path}:${line}` : path).then(notify);
          }
        },
        onOpenHtml: current
          ? connected.workbench?.available
            ? (payload) => connected.workbench?.openHtml(payload)
            : undefined
          : (payload) => setAssistantHtml(payload),
        onQuoteReference:
          current && connected.quoteReference
            ? (refStr, snippet) => {
                connected.quoteReference?.(refStr, snippet);
                requestAnimationFrame(() => focusComposer());
              }
            : undefined,
      }
    : {
        sessionKind: current ? "coding" : "assistant",
        collapseLongCode: prefs.collapseLongCode,
        offline,
        onOpenFile: openFileRequest,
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
      {...{ sessions, active, name, select, offline, settings }}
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
    isObstructed: Boolean(modal || zoomPayload || assistantHtml),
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
        scrollPositionsRef.current[active] = {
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
    [active, reduceMotion],
  );

  return (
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
                    onClick={connected.onToggleAssistantDrawer}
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
            {current && !starting && (
              <div className="actions">
                {connected?.onOpenCrossHandoff && (
                  <Button
                    variant="ghost"
                    size="sm"
                    data-cross-handoff-trigger="true"
                    onClick={connected.onOpenCrossHandoff}
                  >
                    <Icon name="arrow-left-right" size="xs" />
                    <span>跨设备交接</span>
                  </Button>
                )}
                <Button
                  variant="ghost"
                  shape="circle"
                  aria-label="会话信息"
                  aria-pressed={sessionInfoOpen}
                  data-session-info-trigger="true"
                  onClick={() => setSessionInfoOpen((v) => !v)}
                >
                  <Icon name="info" />
                </Button>
                <Button
                  variant="ghost"
                  shape="circle"
                  disabled={live && !liveWb?.available}
                  aria-label="工作台"
                  aria-pressed={opened}
                  onClick={() => {
                    if (live) {
                      liveWb?.toggleOpen();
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
              open={sessionInfoOpen}
              mode={resolveSessionInfoMode(chatWidth, opened, prefs.wide ? 1200 : 780)}
              onClose={() => setSessionInfoOpen(false)}
              session={current}
              live={live}
              info={connected?.sessionInfo}
              onNotify={notify}
            />
          )}

          {connected?.notice}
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
            <AnimatePresence initial={false} key={fade ? "fade" : active}>
              {!starting && (
                <motion.div
                  initial={fade ? { opacity: 0 } : false}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0, pointerEvents: "none" }}
                  transition={{ duration: fade ? 0.16 : 0, ease: "easeOut" }}
                  ref={bindScroll}
                  className="scroll koto-scroll-area"
                  data-distance-from-bottom={scrollState.distanceFromBottom}
                  data-caught-up={scrollState.caughtUp ? "true" : "false"}
                  key={active}
                  onWheel={() => {
                    lastUserScrollInputRef.current = Date.now();
                    programmaticFollowUntilRef.current = 0;
                    settleUntilRef.current = 0;
                  }}
                  onTouchMove={() => {
                    lastUserScrollInputRef.current = Date.now();
                    programmaticFollowUntilRef.current = 0;
                    settleUntilRef.current = 0;
                  }}
                  onScroll={(e) => {
                    const el = e.currentTarget;
                    if (el !== scrollRef.current) return;
                    const snap = captureScrollSnapshot(el);
                    const now = Date.now();
                    const isUserWindow =
                      now - lastUserScrollInputRef.current <= USER_INPUT_WINDOW_MS;
                    const isProgrammatic =
                      !isUserWindow && now < programmaticFollowUntilRef.current;
                    if (isProgrammatic) {
                      if (snap.caughtUp) {
                        programmaticFollowUntilRef.current = 0;
                        caughtUpRef.current = true;
                        setScrollState({ distanceFromBottom: 0, caughtUp: true });
                        scrollPositionsRef.current[active] = snap;
                      }
                      return;
                    }
                    caughtUpRef.current = snap.caughtUp;
                    setScrollState({
                      distanceFromBottom: snap.distanceFromBottom,
                      caughtUp: snap.caughtUp,
                    });
                    scrollPositionsRef.current[active] = snap;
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
                              waitingVariant={w.assistantWaiting}
                              assistantName={name}
                              callbacks={richCallbacks}
                              onOpenSource={connected?.onOpenSource}
                              resolveSourceLabel={connected?.resolveSourceLabel}
                              onRetry={live ? undefined : retryLatestTurn}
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
                          <div className="empty">
                            <Icon name="message-square-plus" size="hero" />
                            输入消息，开始新会话
                          </div>
                        </div>
                      ) : (
                        <div className="codingTranscript" data-transcript-kind="coding">
                          {connected?.handoffBanner}
                          {connected?.historyNotice}
                          {w.codingTurns.map((turn, idx) => (
                            <CodingTurnView
                              key={turn.id}
                              sessionId={active}
                              turn={turn}
                              showPublicProseAlways={prefs.showPublicProseAlways}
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
                              onRetry={live ? undefined : retryLatestTurn}
                              onQuoteMessage={connected?.quoteMessage}
                              isLatestTurn={idx === w.codingTurns.length - 1}
                              animateEnter={animatedTurnIdsRef.current.ids.has(turn.id)}
                            />
                          ))}
                        </div>
                      )))
                    )}
                    {current && connected?.requests}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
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
              aboveComposer={!current ? connected?.assistantAboveComposer : undefined}
              connected={current ? connected?.composer : connected?.assistantComposer}
              sessionId={current ? active : (connected?.assistantSessionContext ?? active)}
              sessionKind={current ? "coding" : "assistant"}
              assistantName={name}
              tool={current?.tool}
              device={current?.project.device ?? connected?.label ?? "林间的 MacBook"}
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
              canSteer={current ? w.canSteer : false}
              disabled={
                current
                  ? (connected?.disabled ?? fault !== "正常")
                  : Boolean(connected?.assistantDisabled)
              }
              sendShortcut={prefs.sendShortcut === "Enter 发送" ? "enter" : "mod-enter"}
              queue={current ? w.queue : []}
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
                scrollPositionsRef.current[active] = {
                  scrollTop: Math.max(0, el.scrollHeight - el.clientHeight),
                  distanceFromBottom: 0,
                  caughtUp: true,
                };
              }}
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
              onSend={!current && connected?.onAssistantSend ? connected.onAssistantSend : send}
              onQueue={connected?.queueDraft ?? queueDraft}
              onSteer={connected ? () => (connected.steerDraft ?? connected.send)() : steerWith}
              onStop={
                !current && connected?.onAssistantStop
                  ? connected.onAssistantStop
                  : (connected?.stop ?? stopGeneration)
              }
              onEditQueued={(qId, text) => {
                if (connected?.editQueued) {
                  connected.editQueued(qId, text);
                  return;
                }
                change({
                  queue: w.queue.map((item) => (item.id === qId ? { ...item, text } : item)),
                });
              }}
              onDeleteQueued={(qId) => {
                if (connected?.deleteQueued) {
                  connected.deleteQueued(qId);
                  return;
                }
                change({ queue: w.queue.filter((item) => item.id !== qId) });
              }}
              onMoveQueued={(qId, dir) => {
                const idx = w.queue.findIndex((item) => item.id === qId);
                if (idx < 0) return;
                const targetIdx = dir === "up" ? idx - 1 : idx + 1;
                if (targetIdx < 0 || targetIdx >= w.queue.length) return;
                const next = [...w.queue];
                const [moved] = next.splice(idx, 1);
                if (moved) next.splice(targetIdx, 0, moved);
                change({ queue: next });
              }}
              onSteerQueued={(qId) => {
                if (connected?.steerQueued) {
                  connected.steerQueued(qId);
                  return;
                }
                const found = w.queue.find((item) => item.id === qId);
                if (!found) return;
                change({ queue: w.queue.filter((item) => item.id !== qId) });
                steerWith(found.text);
              }}
              onRespondApproval={respondApproval}
            />
          )}
        </div>

        <aside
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
                if (isAssistantDrawerOpen) connected?.onResizeAssistantDrawer?.(nextWidth);
                else if (live) liveWb?.resize(nextWidth);
                else updateWorkbench((prev) => ({ ...prev, width: nextWidth }));
              }}
            />
          )}
          {live
            ? isAssistantDrawerOpen
              ? connected?.renderAssistantDrawer?.((tab) => settings(tab))
              : liveWb?.available &&
                liveWb.render({
                  panelWidth: panel,
                  overlay,
                  theme: resolvedTheme,
                  onNotify: notify,
                  onQuoteToDraft: (refStr, snippet) => {
                    connected?.quoteReference?.(refStr, snippet);
                    requestAnimationFrame(focusComposer);
                  },
                })
            : current && (
                <WorkbenchPanel
                  key={active}
                  state={wb}
                  fixtures={getWorkbenchFixtures(
                    current.directory,
                    current.project.device,
                    current.branch,
                  )}
                  panelWidth={panel}
                  overlay={overlay}
                  offline={offline}
                  theme={resolvedTheme}
                  terminalFontSize={p.terminal}
                  terminalFontFamily={
                    p.terminalFont === "SF Mono"
                      ? '"SF Mono", ui-monospace, monospace'
                      : p.terminalFont === "Menlo"
                        ? "Menlo, ui-monospace, monospace"
                        : "var(--koto-font-mono)"
                  }
                  onChangeState={updateWorkbench}
                  onCloseWorkbench={() => {
                    updateWorkbench((prev) => ({ ...prev, open: false, maximized: false }));
                    requestAnimationFrame(() => draftRef.current?.focus());
                  }}
                  onQuoteToDraft={quoteFromWorkbench}
                  onNotify={notify}
                />
              )}
        </aside>
      </div>

      {!live &&
        fault === "正常" &&
        Object.entries(spaces).map(
          ([id, space]) =>
            space.pending && (
              <PlaybackDriver
                key={id}
                id={id}
                isMind={id === "mind"}
                speed={speed}
                store={store}
                onStartQueued={startNextQueued}
              />
            ),
        )}

      {zoomPayload && (
        <ZoomOverlay
          payload={zoomPayload}
          close={() => setZoomPayload(null)}
          onCopyRecord={(record) => setLastCopy(record)}
        />
      )}

      {assistantHtml && (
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
              busy={connected?.busy}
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
              {deleteTarget.worktreeId ? (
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
          {modal === "演示控制" && (
            <>
              <Choice label="场景" items={scenes} value={scene} change={start} />
              <Choice
                label="回放速度"
                items={["0.5×", "1×", "2×", "4×"]}
                value={speed}
                change={pace}
              />
              <Choice
                label="主题"
                items={["跟随系统", "浅色", "深色"] as const}
                value={prefs.theme}
                change={(theme) => patch({ theme })}
              />
              <Choice label="异常" items={faults} value={fault} change={fail} />
              <div className="demoReplayActions">
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    close();
                    launchMessage(
                      active,
                      active === "mind"
                        ? "帮我再核对一次东澳湾今晚的落潮窗口"
                        : "重新核对刻度步长并输出流式代码片段",
                      [],
                      [],
                      false,
                    );
                  }}
                >
                  {active === "mind" ? "开始助理等待与流式回放" : "开始编码流式回放"}
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    close();
                    injectReadingInsertions();
                  }}
                >
                  插入图片与后续消息
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    close();
                    triggerFailureState("business");
                  }}
                >
                  模拟业务失败
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    close();
                    triggerFailureState("technical");
                  }}
                >
                  模拟技术异常
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    close();
                    setSendError("发送失败（模拟网络超时），已为你保留当前草稿与选区。");
                  }}
                >
                  模拟发送失败（保留草稿）
                </Button>
              </div>
              <div className="demoReplayActions">
                <Button
                  variant="secondary"
                  onClick={() => {
                    clearPersisted();
                    reset?.();
                  }}
                >
                  重置演示数据
                </Button>
                <a
                  className="demoCrossLink"
                  data-testid="demo-open-design-system"
                  href={buildCrossPreviewHref("design-system", {
                    theme: resolvedTheme,
                    uiSize: p.uiSize,
                    msgSize: p.messageSize,
                    codeSize: p.codeSize,
                  })}
                >
                  <span>打开设计系统预览</span>
                  <Icon name="arrow-up-right" size="xs" />
                </a>
              </div>
            </>
          )}
          {modal === "设置" && (
            <Settings
              {...{ prefs, patch, available, offline }}
              connectedPermissions={connected?.permissions}
              connectedHarnesses={connected?.harnesses}
              connectedAssistant={connected?.renderAssistantSettings?.((tab) => settings(tab))}
              connectedGeneral={connected?.generalSettings}
              connectedProjects={connected?.projectsSettings}
              connectedService={connected?.serviceSettings}
              connectedShortcuts={connected?.renderShortcuts?.({
                sendShortcut: prefs.sendShortcut,
                onChangeSendShortcut: (sendShortcut) => patch({ sendShortcut }),
              })}
              connectedAbout={connected?.aboutSettings}
              start={connected ? section || "常规" : section}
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
}
