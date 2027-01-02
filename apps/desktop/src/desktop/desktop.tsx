import { isPasteUpload, pasteUploadId } from "@koto/client-core/paste-upload-id";
import type { HtmlPreview } from "@koto/protocol/html-preview";
import { AssistantHistory } from "../assistant-history.tsx";
import { assistantReferences } from "../assistant-references.ts";
import { copyFailure } from "../clipboard.ts";
import { machineIcons } from "../design/machine-icon.ts";
import { themes } from "../design/settings.tsx";
import { ConversationSkeleton, DelayedStatus } from "../design/waiting.tsx";
import { initialTheme } from "../theme-preference.ts";
import { CopyNotice } from "../use-copy-feedback.ts";
import { AvatarProvider } from "./avatar-state.tsx";
import { QuoteProvider } from "./quote-navigation.tsx";
import { formatInlineQuoteToken, SelectionTools } from "./selection.tsx";
import { activeSides, SidePanel, SidePicker, sideHistory, useSideChat } from "./side-chat.tsx";
import { SoftwareSettings, UpdateProvider } from "./software-update.tsx";
import { sessionUsageSource } from "./usage-source.ts";
import { useSkillCatalog } from "./use-skill-catalog.ts";
import "../design/style.css";
import "./desktop.css";
import {
  AlertDialog,
  Button,
  DesignProvider,
  formatKotoMentionToken,
  Icon,
  MachineIcons,
  type ToastInput,
  ToastStack,
  useToastQueue,
} from "@koto/design";
import {
  extractInlineKotoReferenceUris,
  type HarnessConfigPatch,
  type HarnessConfigRecord,
  type HarnessId,
  type RuntimeMode,
} from "@koto/protocol";
import { serviceURL } from "@koto/protocol/dev-service";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import appIcon from "../../assets/app-icon/icon-256.png";
import type { DesktopBridge, Intent, View } from "../access.ts";
import type { CollaborationIntent } from "../assistant-actions.ts";
import { composerUsage } from "../design/composer-logic.ts";
import {
  CascadingModelPicker,
  type ComposerPanelProps,
  type ModelCatalogEntry,
  type ModelPickerProps,
} from "../design/composer-panel.tsx";
import type { FileChangeEntry } from "../design/conversation-engine.ts";
import { DraftControls } from "../design/draft-controls.tsx";
import { Desktop as DesignDesktop } from "../design/entry.tsx";
import {
  displayNameForTool,
  HARNESS_ORDER,
  harnessIdForTool,
  toolForHarnessId,
} from "../design/harness-meta.tsx";
import { useOrderedHarnesses } from "../design/harness-order.ts";
import {
  type HarnessAuthAction,
  HarnessSettingsPanel,
  type HarnessToastMessage,
} from "../design/harness-settings.tsx";
import type { CodingTurn } from "../design/message-views.tsx";
import type { Project, Session, Workspace } from "../design/scenes.ts";
import type { SessionInfoBridge } from "../design/session-info-popover.tsx";
import { Choice } from "../design/shared.tsx";
import { blankWorkbench } from "../design/workbench-state.ts";
import {
  assistantMediaPath,
  type FileLocation,
  fileLocation,
  isOutsideWorkspacePath,
  isStreamPath,
} from "../file-access.ts";
import { resolveRuntimeModeForHarness } from "../harness-permissions.ts";
import { childTabTitle, defaultLayout, type FileTab, type WorkspaceLayout } from "../layout.ts";
import { Failure } from "../onboarding.tsx";
import { pasteSize, pasteThreshold } from "../paste.ts";
import { runtimeNames } from "../session-actions.ts";
import { type Draft, RuntimeModeSelect, thinkingLevelName } from "../session-options.tsx";
import type { SessionItem } from "../session-search.ts";
import { type SettingsResult, settingsGesture } from "../settings-access.ts";
import type { DesktopCommand, SystemEvent, SystemIntent } from "../system-types.ts";
import { type TerminalCommands, TerminalProvider } from "../terminal-dock.tsx";
import { HoistedRequests } from "./approval-card.tsx";
import {
  type AssistantSidebarSummary,
  buildCollaborationSources,
  computeDeviceFooter,
  isImageMimeOrName,
  mapAssistantTranscript,
  mergeHandoffLineage,
  type OptimisticAssistantSubmission,
  resolveCollaborationSource,
  summarizeAssistantSidebar,
} from "./assistant-controller.ts";
import {
  AssistantComposerChips,
  AssistantComposerPlusMenu,
  AssistantDispatchSection,
  type AssistantDrawerTab,
  AssistantInspectorDrawer,
  AssistantKanbanView,
  AssistantPinnedFocusBar,
  AssistantRecoveryBanners,
  AssistantSettingsPanel,
  AssistantUnpairedView,
  CrossMachineHandoffModal,
  DispatchProposalCard,
} from "./assistant-panels.tsx";
import {
  AdvancedSettings,
  GeneralSystemSettings,
  HubAndDevicesSettingsPanel,
  MachinePermissionsSection,
  ShortcutsSettingsPanel,
} from "./daily-settings-panels.tsx";
import {
  allowedRuntimeModes,
  BranchSwitcher,
  clampRuntimeMode,
  type DraftWorkspaceChoice,
  HandoffLineageBanner,
  HarnessSwitchHandoffModal,
  RemoveWorktreeModal,
  workspaceChoiceFromDraft,
  workspaceChoiceToPatch,
} from "./dev-env-controls.tsx";
import { LiveWorkbenchPanel } from "./live-workbench-panel.tsx";
import { TerminalPreview } from "./live-workbench-terminal.tsx";
import { OnboardingModal } from "./onboarding-modal.tsx";
import { AboutSettingsPanel, ProjectsSettingsPanel } from "./projects-settings-panel.tsx";
import { useQuestionDrafts } from "./question-card.tsx";
import { revealWorkspacePath } from "./reveal-file.ts";
import type { DevRuntimeControl, DevRuntimeMeta } from "./runtime.ts";
import { computeMenuState, followDesktopRoute } from "./system-controller.ts";
import { resolveActivityStatus, toolActivity } from "./tool-activity.ts";
import { openTranscriptLink } from "./transcript-link.ts";
import { WebMediaDialog } from "./web-media-dialog.tsx";
import {
  childTabId,
  closeLiveBatchTabs,
  closeLiveTab,
  createEmptyTransient,
  type LiveWorkbenchTransient,
  openBlankFiles,
  openChildPicker,
  openChildTab,
  openDiffReview,
  openFileLocation,
  openHtmlPreviewTab,
  openServiceTab,
  openSideChat,
  pinLiveTab,
  pruneDeletedTabs,
  reorderLiveTabs,
  resolveLiveWorkbenchTabs,
  selectLiveTab,
  setSessionInfoOpen,
  setWorkbenchMaximized,
  setWorkbenchOpen,
  setWorkbenchWidth,
  sideDraftId,
  syncTerminalsIntoLayout,
  terminalTabId,
  togglePinLiveTab,
  updateFileTabLocation,
  type WorkbenchTransition,
} from "./workbench-controller.ts";

type Run = (...actions: Intent[]) => Promise<boolean>;

const DEFAULT_HARNESS_STORAGE_KEY = "koto.desktop.defaultHarness";

function isUnresumableError(raw?: string): boolean {
  if (!raw) return false;
  return /无法恢复原智能体上下文|原会话缺少可恢复|未能恢复原会话|上下文标识不一致|thread\/resume|session\/resume|session\/load|does not support resuming|unresumable|returned new session|returned unexpected thread/i.test(
    raw,
  );
}

function localizeTurnError(raw?: string): { kind: "technical" | "unresumable"; message: string } {
  if (isUnresumableError(raw)) {
    return {
      kind: "unresumable",
      message: "无法恢复原智能体上下文，已停止续聊，请新建会话继续（不会将新上下文伪装为续聊）。",
    };
  }
  if (!raw?.trim()) {
    return { kind: "technical", message: "执行未完成，请查看具体步骤或重试" };
  }
  // Keep readable Chinese error messages; map raw English backend errors to Chinese per docs/agents/ui-copy.md
  if (/[\u4e00-\u9fff]/.test(raw)) return { kind: "technical", message: raw };
  if (/timeout|timed out/i.test(raw)) return { kind: "technical", message: "响应超时，请稍后重试" };
  if (/auth|login|unauthorized|unauthenticated/i.test(raw)) {
    return { kind: "technical", message: "登录状态已失效，请重新登录后重试" };
  }
  if (/rate.?limit|quota|429/i.test(raw)) {
    return { kind: "technical", message: "请求频率达到上限，请稍后重试" };
  }
  if (/network|econn|socket|stream|closed/i.test(raw)) {
    return { kind: "technical", message: "连接中断，请检查网络后重试" };
  }
  return { kind: "technical", message: "执行异常，请展开步骤查看详情或重试" };
}

function localizeInterruption(raw?: string): string {
  if (!raw?.trim()) return "后台服务重启，执行已中断，已保留已输出内容";
  if (/daemon restarted|restarted while turn/i.test(raw)) {
    return "后台服务重启，执行已中断，已保留已输出内容；发送新消息将尝试恢复原智能体上下文";
  }
  if (/[\u4e00-\u9fff]/.test(raw)) return raw;
  return "智能体进程异常退出，执行已中断，已保留已输出内容";
}

const HIDDEN_HARNESS_IDS = new Set<string>(["acp"]);

function pickPreferredHarness(
  harnesses: View["harnesses"],
  preferredId?: string,
): View["harnesses"][number] | undefined {
  const visible = harnesses.filter((h) => !HIDDEN_HARNESS_IDS.has(h.id));
  const pool = visible.length > 0 ? visible : harnesses;
  const ready = pool.filter((h) => h.enabled !== false && !h.unavailable && h.models.length > 0);
  if (preferredId && !HIDDEN_HARNESS_IDS.has(preferredId)) {
    const exact = ready.find((h) => h.id === preferredId);
    if (exact) return exact;
  }
  for (const id of HARNESS_ORDER) {
    if (HIDDEN_HARNESS_IDS.has(id)) continue;
    const found = ready.find((h) => h.id === id);
    if (found) return found;
  }
  if (ready[0]) return ready[0];
  if (preferredId && !HIDDEN_HARNESS_IDS.has(preferredId)) {
    const exactAny = pool.find((h) => h.id === preferredId);
    if (exactAny) return exactAny;
  }
  return pool[0];
}

function readStoredDefaultHarness(): string | undefined {
  try {
    const saved = localStorage.getItem(DEFAULT_HARNESS_STORAGE_KEY);
    return saved && HARNESS_ORDER.includes(saved as (typeof HARNESS_ORDER)[number])
      ? saved
      : undefined;
  } catch {
    return undefined;
  }
}

function writeStoredDefaultHarness(id: string): boolean {
  try {
    localStorage.setItem(DEFAULT_HARNESS_STORAGE_KEY, id);
    return true;
  } catch {
    return false;
  }
}

export default function Desktop({
  bridge,
  runtime,
}: {
  bridge: DesktopBridge;
  runtime: DevRuntimeControl | "mock" | "production";
}) {
  const control = typeof runtime === "object" ? runtime : undefined;
  const live = runtime !== "mock";
  const [view, setView] = useState<View>();
  const progress = view?.sessionId ? view.readProgress?.[view.sessionId] : undefined;
  const readingId = view?.sessionId;
  const readingKey = view?.targetKey;
  const completed = view?.completedSeq;
  const readable =
    !!progress &&
    progress.completedSeq === completed &&
    progress.readSeq < progress.completedSeq &&
    progress.machineId === view?.machineId &&
    view?.connected &&
    progress.epochId === view.sessionEpoch &&
    view?.detail === "ready";
  useEffect(() => {
    if (!readable || !readingKey || !readingId || !completed) return;
    let pending = false;
    const read = () => {
      if (pending || !document.hasFocus() || document.visibilityState !== "visible") return;
      const element = document.querySelector<HTMLElement>(
        `[data-reading-session="${CSS.escape(readingId)}"][data-caught-up="true"]`,
      );
      if (!element?.getClientRects().length) return;
      pending = true;
      void bridge
        .local({ kind: "markRead", targetKey: readingKey, sessionId: readingId, seq: completed })
        .catch(() => {
          pending = false;
        });
    };
    const timer = window.setInterval(read, 500);
    window.addEventListener("focus", read);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", read);
    };
  }, [readable, readingKey, readingId, completed, bridge]);
  const [error, setError] = useState("");
  const toastQueue = useToastQueue();
  const pushToast = useCallback(
    (input: HarnessToastMessage | ToastInput) => {
      toastQueue.push(input);
    },
    [toastQueue.push],
  );
  const [busy, setBusy] = useState(false);
  const [pendingStatusIds, setPendingStatusIds] = useState<ReadonlySet<string>>(() => new Set());
  const [mode, setMode] = useState(control ? "正在连接" : live ? "本机" : "模拟");
  const [devRuntime, setDevRuntime] = useState<DevRuntimeMeta | undefined>(undefined);
  const lock = useRef(false);
  const draftPersistSeqRef = useRef(0);
  // Project creation can emit intermediate selections. Existing sessions
  // publish their own cached or loading view and never take the action lock.
  const navigation = useRef<{ latest?: View } | null>(null);
  const opening = useRef<Extract<Intent, { kind: "openProject" | "openCreation" }> | null>(null);
  const [openingId, setOpeningId] = useState<string>();
  const receive = useCallback((next: View) => {
    const route = opening.current;
    // Pushes and invoke results can interleave, including when the user returns
    // to the currently painted session before the next one has produced a frame.
    if (route?.kind === "openProject") {
      if (
        route.sessionId !== next.sessionId ||
        route.projectId !== next.projectId ||
        (next.machineId && route.machineId !== next.machineId)
      )
        return false;
    } else if (route?.kind === "openCreation") {
      if (
        (next.machineId && route.machineId !== next.machineId) ||
        (!next.sessionId && next.pendingId !== route.actionId && next.failed?.id !== route.actionId)
      )
        return false;
    }
    const pending = navigation.current;
    if (pending) {
      if (pending.latest && pending.latest.revision > next.revision) return false;
      pending.latest = next;
      return true;
    }
    setView((last) => (last && last.revision > next.revision ? last : next));
    return true;
  }, []);
  const targetKey = view?.targetKey;
  const executeIntents = useCallback(
    async (
      actions: readonly Intent[],
      reportErrors = true,
    ): Promise<{ ok: boolean; last?: View | undefined; ignored?: boolean | undefined }> => {
      const route = actions[0];
      if (actions.length === 1 && route?.kind === "loadSessions") {
        const next = await bridge
          .local({ ...route, ...(targetKey ? { targetKey } : {}) })
          .catch(() => undefined);
        if (next) receive(next);
        return { ok: !!next && !next.error, last: next };
      }
      if (
        actions.length === 1 &&
        ((route?.kind === "openProject" && route.sessionId) || route?.kind === "openCreation")
      ) {
        opening.current = route;
        setOpeningId(
          route.kind === "openProject"
            ? route.sessionId
            : `creation:${route.machineId}:${route.actionId}`,
        );
        setError("");
        try {
          const next = await bridge.local({ ...route, ...(targetKey ? { targetKey } : {}) });
          if (opening.current !== route) return { ok: false };
          opening.current = null;
          setOpeningId(undefined);
          receive(next);
          if (reportErrors && next.error) pushToast({ message: next.error, tone: "danger" });
          return { ok: !next.error, last: next };
        } catch {
          if (reportErrors && opening.current === route)
            pushToast({ message: "无法打开会话，请稍后重试。", tone: "danger" });
          return { ok: false };
        } finally {
          if (opening.current === route) {
            opening.current = null;
            setOpeningId(undefined);
          }
        }
      }
      if (
        actions.length === 1 &&
        (route?.kind === "pasteAttachment" ||
          (route?.kind === "assistant" && route.action.kind === "pasteAttachment"))
      ) {
        const next = await bridge
          .local({ ...route, ...(targetKey ? { targetKey } : {}) })
          .catch(() => undefined);
        if (next) receive(next);
        const error = next?.error ?? next?.assistantError;
        if (!next || error) pushToast({ message: error ?? "无法粘贴，请重试。", tone: "danger" });
        return { ok: !!next && !error, last: next };
      }
      // SessionStrategies serializes saves. Keep the draft editable and let sends
      // reach the same queue while the device confirms a change.
      if (actions.length === 1 && route?.kind === "strategy") {
        const next = await bridge
          .local({ ...route, ...(targetKey ? { targetKey } : {}) })
          .catch(() => undefined);
        if (next) receive(next);
        if (reportErrors && (!next || next.error))
          pushToast({ message: next?.error ?? "会话设置未保存，请重新选择。", tone: "danger" });
        return { ok: !!next && !next.error, last: next };
      }
      if (lock.current) return { ok: false, ignored: true };
      lock.current = true;
      draftPersistSeqRef.current++;
      if (
        actions.some(
          ({ kind }) =>
            kind === "openProject" ||
            kind === "moveDraft" ||
            kind === "chooseTree" ||
            (kind === "draftAction" &&
              route?.kind === "draftAction" &&
              route.action === "resume") ||
            kind === "newSession" ||
            kind === "startMachineSession" ||
            kind === "startSession",
        )
      ) {
        opening.current = null;
        setOpeningId(undefined);
        navigation.current = {};
      }
      setBusy(true);
      setError("");
      let last: View | undefined;
      try {
        for (const intent of actions) {
          const next = await bridge.local(
            intent.kind === "read" ? intent : { ...intent, ...(targetKey ? { targetKey } : {}) },
          );
          last = next;
          receive(next);
          if (next.notice) pushToast({ message: next.notice });
          if (next.error) {
            if (reportErrors) pushToast({ message: next.error, tone: "danger" });
            return { ok: false, last };
          }
          if (next.failed && (intent.kind === "send" || intent.kind === "prompt")) {
            return { ok: false, last };
          }
        }
        return { ok: true, last };
      } catch {
        if (reportErrors) pushToast({ message: "操作未确认，请刷新会话后再试。", tone: "danger" });
        return { ok: false, last };
      } finally {
        const latest = navigation.current?.latest;
        navigation.current = null;
        if (latest) receive(latest);
        lock.current = false;
        setBusy(false);
      }
    },
    [bridge, pushToast, receive, targetKey],
  );

  const runWithView = useCallback(
    // followDesktopRoute reports its own navigation errors.
    async (intent: Intent): Promise<View | undefined> =>
      (await executeIntents([intent], intent.kind !== "openProject" && intent.kind !== "switch"))
        .last,
    [executeIntents],
  );

  const runResult = useCallback(
    async (...actions: Intent[]) => executeIntents(actions),
    [executeIntents],
  );

  const run: Run = useCallback(
    async (...actions: Intent[]) => (await executeIntents(actions)).ok,
    [executeIntents],
  );

  const isLocked = useCallback(() => lock.current, []);

  const saveDraftQuiet = useCallback(
    (intent: Extract<Intent, { kind: "draft" }>) => {
      if (!targetKey) return;
      const seq = ++draftPersistSeqRef.current;
      void bridge
        .local({ ...intent, targetKey })
        .then((next) => {
          if (draftPersistSeqRef.current === seq) receive(next);
        })
        .catch(() => {});
    },
    [bridge, receive, targetKey],
  );
  const invalidateDraftPersist = useCallback(() => {
    draftPersistSeqRef.current++;
  }, []);

  const refreshWorkspaceOptionsQuiet = useCallback(
    (targetProjectId: string) => {
      if (!targetProjectId) return;
      void bridge
        .local({
          kind: "workspaceOptions",
          projectId: targetProjectId,
          ...(targetKey ? { targetKey } : {}),
        })
        .then((next) => {
          if (!next.workspaceOptions && next.workspaceOptionsStatus !== "error") return;
          setView((last) => {
            // A workspace-options response is never a navigation intent.
            if (!last || last.targetKey !== targetKey || next.targetKey !== targetKey) return last;
            const responseProjectId = next.workspaceOptions?.projectId ?? targetProjectId;
            if (responseProjectId !== last.projectId) return last;
            return {
              ...last,
              ...(next.workspaceOptions ? { workspaceOptions: next.workspaceOptions } : {}),
              ...(next.workspaceOptionsStatus
                ? { workspaceOptionsStatus: next.workspaceOptionsStatus }
                : {}),
            };
          });
        })
        .catch(() => {});
    },
    [bridge, targetKey],
  );

  const hasBackgroundRunning = Boolean(
    view?.connected &&
      view.directory?.items.some(
        (row) => row.online !== false && row.running && row.sessionId !== view.sessionId,
      ),
  );
  useEffect(() => {
    if (!hasBackgroundRunning || !live) return;
    let cancelled = false;
    const poll = () => {
      if (cancelled || lock.current) return;
      void bridge
        .local({
          kind: "loadSessions",
          ...(targetKey ? { targetKey } : {}),
        })
        .then((next) => {
          if (!cancelled) receive(next);
        })
        .catch(() => {});
    };
    const timer = window.setInterval(poll, 2500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [bridge, live, hasBackgroundRunning, receive, targetKey]);

  const runQuiet = useCallback(
    async (sessionIdToMark: string, intent: Intent) => {
      setPendingStatusIds((prev) => new Set(prev).add(sessionIdToMark));
      setError("");
      try {
        const next = await bridge.local({
          ...intent,
          ...(targetKey ? { targetKey } : {}),
        });
        receive(next);
        if (next.notice) pushToast({ message: next.notice });
        if (next.error) {
          pushToast({ message: next.error, tone: "danger" });
          return false;
        }
        return true;
      } catch {
        pushToast({ message: "操作未确认，请刷新会话后再试。", tone: "danger" });
        return false;
      } finally {
        setPendingStatusIds((prev) => {
          const copy = new Set(prev);
          copy.delete(sessionIdToMark);
          return copy;
        });
      }
    },
    [bridge, pushToast, receive, targetKey],
  );

  useEffect(() => {
    const off = bridge.listen((next) => {
      if (receive(next) && next.notice) pushToast({ message: next.notice });
    });
    void bridge.local({ kind: "read" }).then(receive, () => setError("无法读取会话，请重试。"));
    void control?.getInfo().then(
      (info) => {
        setDevRuntime(info);
        setMode(info.harnessMode === "test" ? "测试智能体" : "本机");
      },
      () => setMode("连接异常"),
    );
    return off;
  }, [bridge, control, pushToast, receive]);

  const needsExample = Boolean(
    control && !view?.remote && view?.connected && !view.projects.length,
  );
  const [examplePending, setExamplePending] = useState(true);
  const openExample = useCallback(async () => {
    setExamplePending(true);
    try {
      await run({ kind: "pick" });
    } finally {
      setExamplePending(false);
    }
  }, [run]);
  useEffect(() => {
    if (needsExample && targetKey) void openExample();
  }, [openExample, needsExample, targetKey]);

  const [toolConfigs, setToolConfigs] = useState<HarnessConfigRecord[] | undefined>();

  const loadToolConfigs = useCallback(async () => {
    if (!bridge.settings || !targetKey) return;
    try {
      const result = await bridge.settings({ kind: "tools", targetKey });
      if (result && "tools" in result) {
        setToolConfigs(result.tools);
      }
    } catch {
      // Non-local / remote mode may not expose local tool configs
    }
  }, [bridge, targetKey]);

  const refreshViewQuiet = useCallback(() => {
    void bridge
      .local({ kind: "read" })
      .then(receive)
      .catch(() => {});
  }, [bridge, receive]);

  const saveToolConfig = useCallback(
    async (patch: HarnessConfigPatch): Promise<boolean> => {
      if (!bridge.settings || !targetKey) return false;
      try {
        const result = await bridge.settings({ kind: "tool", targetKey, patch });
        if (result && "tools" in result) {
          setToolConfigs(result.tools);
        }
        refreshViewQuiet();
        return true;
      } catch {
        return false;
      }
    },
    [bridge, targetKey, refreshViewQuiet],
  );

  const [checkingTools, setCheckingTools] = useState(false);
  const probe = useCallback(async (): Promise<boolean> => {
    if (!bridge.settings || !targetKey) return false;
    try {
      const result = await bridge.settings({ kind: "probe", targetKey });
      if (result && "tools" in result) {
        setToolConfigs(result.tools);
      }
      refreshViewQuiet();
      return true;
    } catch {
      return false;
    }
  }, [bridge, targetKey, refreshViewQuiet]);

  const runHarnessAuth = useCallback(
    async (request: HarnessAuthAction): Promise<SettingsResult | undefined> => {
      if (!bridge.settings || !targetKey) return undefined;
      const result = await bridge.settings({
        kind: "harnessAuth",
        targetKey,
        ...request,
      });
      if (
        result &&
        (("authPoll" in result && result.authPoll.status === "completed") ||
          ("authStart" in result && result.authStart.status === "completed") ||
          "authLogout" in result)
      ) {
        refreshViewQuiet();
      }
      return result;
    },
    [bridge, targetKey, refreshViewQuiet],
  );

  const openAuthUrl = useCallback(
    (url: string) => {
      if (!bridge.system || !targetKey) return;
      void bridge.system({ kind: "web", targetKey, url }).then(
        (res) => {
          if (res.message) pushToast({ message: res.message, tone: "danger" });
        },
        () => {
          pushToast({ message: "无法打开登录页，请检查默认浏览器设置后重试。", tone: "danger" });
        },
      );
    },
    [bridge, targetKey, pushToast],
  );

  const project = view?.projects.find((p) => p.id === view.projectId);
  const visibleHarnesses = (view?.harnesses ?? []).filter((h) => !HIDDEN_HARNESS_IDS.has(h.id));
  const readyHarnesses = visibleHarnesses.filter(
    (h) => h.enabled !== false && !h.unavailable && h.models.length > 0,
  );
  const activeSessionTool = view?.strategy?.harnessId
    ? view.harnesses.find((h) => h.id === view.strategy?.harnessId)
    : undefined;
  const noReadyHarness = Boolean(
    view?.connected && view.catalogStatus !== "loading" && readyHarnesses.length === 0,
  );
  const activeSessionUnavailable = Boolean(
    view?.sessionId &&
      activeSessionTool &&
      (activeSessionTool.unavailable || !activeSessionTool.models.length),
  );
  const path = view?.session?.cwd ?? project?.path;
  const blocked = busy || !!view?.pending || !!view?.turnActive;

  const catalogLoading = view?.catalogStatus === "loading" && !visibleHarnesses.length;
  const notice =
    view?.connectingLocal && !view.remote ? null : !view?.connected ? (
      <div className="composerNotice" role="status">
        <span>
          {view?.remote ? "暂时无法访问远程设备" : "未连接本机后台服务"}
          {view?.sessionId || (view?.projectId && readyHarnesses.length)
            ? "，消息可等待连接后发送"
            : "，暂时无法发送消息"}
        </span>
        <Button
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={() => run(view ? { kind: "connect" } : { kind: "read" })}
        >
          重新连接
        </Button>
      </div>
    ) : needsExample ? (
      !examplePending && targetKey ? (
        <div className="composerNotice" role="status">
          未能打开示例项目
          <Button size="sm" variant="ghost" disabled={busy} onClick={openExample}>
            重试
          </Button>
        </div>
      ) : (
        <DelayedStatus>正在打开示例项目…</DelayedStatus>
      )
    ) : catalogLoading ? (
      <DelayedStatus>正在加载编码工具…</DelayedStatus>
    ) : activeSessionUnavailable || noReadyHarness ? (
      <div className="composerNotice" role="status">
        <span>
          {activeSessionUnavailable && activeSessionTool
            ? activeSessionTool.name + " · " + (activeSessionTool.unavailable ?? "暂无可用模型")
            : view.catalogStatus === "failed"
              ? "无法加载编码工具"
              : "暂无可用的编码工具，请检查安装和登录状态"}
        </span>
        {bridge.settings && targetKey && (
          <Button
            size="sm"
            variant="ghost"
            data-settings-action={settingsGesture({ kind: "probe", targetKey })}
            disabled={checkingTools}
            onClick={async () => {
              setCheckingTools(true);
              const ok = await probe();
              setCheckingTools(false);
              pushToast(
                ok
                  ? { message: "已重新检查编码工具" }
                  : { message: "无法检查编码工具，请稍后重试", tone: "danger" },
              );
            }}
          >
            重新检查
          </Button>
        )}
      </div>
    ) : null;

  if (!view) {
    return (
      <DesignProvider theme={themes[initialTheme(live)]}>
        <div className="desktopBootScreen" data-boot-loading={error ? undefined : "true"}>
          <div className="desktopBootDragRegion" aria-hidden="true" />
          <div className="desktopBootBody" role={error ? "alert" : "status"} aria-live="polite">
            <img className="desktopBootIcon" src={appIcon} width="56" height="56" alt="Koto" />
            {error ? (
              <>
                <p className="desktopBootError">{error}</p>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={busy}
                  onClick={() => run({ kind: "read" })}
                >
                  重新连接
                </Button>
              </>
            ) : (
              <div className="desktopBootStatus">
                <span className="harnessProbeSpin" aria-hidden="true">
                  <Icon name="rotate-cw" size="sm" />
                </span>
                <span>正在连接工作台…</span>
              </div>
            )}
          </div>
        </div>
      </DesignProvider>
    );
  }
  return (
    <CopyNotice.Provider
      value={(message) =>
        pushToast({ message, ...(message === copyFailure && { tone: "danger" }) })
      }
    >
      <MachineIcons.Provider value={machineIcons(view)}>
        <ConnectedWindow
          {...{
            view,
            openingId,
            opening,
            receive,
            run,
            runResult,
            runWithView,
            runQuiet,
            isLocked,
            saveDraftQuiet,
            invalidateDraftPersist,
            refreshWorkspaceOptionsQuiet,
            probe,
            runHarnessAuth: bridge.settings && targetKey ? runHarnessAuth : undefined,
            openAuthUrl: bridge.system && targetKey ? openAuthUrl : undefined,
            refreshViewQuiet,
            toolConfigs,
            loadToolConfigs,
            saveToolConfig,
            pushToast,
            pendingStatusIds,
            notice,
            toolsBlocked: catalogLoading || activeSessionUnavailable || noReadyHarness,
            mode: runtime === "production" && view.remote ? "远程设备" : mode,
            blocked,
            busy,
            bridge,
            devRuntime,
          }}
          complete={bridge.complete}
          path={path ?? ""}
          projectId={project?.id ?? ""}
          openLink={(href, options) =>
            openTranscriptLink(live ? bridge : undefined, targetKey, href, options)
          }
          canAdd={live}
          disabled={
            !project || busy || !!view.pending || !!view.failed?.id || !!view.strategy?.settled
          }
        />
      </MachineIcons.Provider>
      <ToastStack
        items={toastQueue.items}
        floating
        onDismiss={toastQueue.dismiss}
        onPause={toastQueue.pause}
        onResume={toastQueue.resume}
      />
    </CopyNotice.Provider>
  );
}

export interface ConnectedDesktop {
  childSource?: {
    onOpen: import("./children.tsx").OpenChild;
    onTitles: import("./children.tsx").RefreshChildTitles;
    view: View;
    bridge: DesktopBridge;
    target: import("../file-access.ts").FileTarget | undefined;
    cwd: string;
  };
  creationId?: string | undefined;
  readingScope: string;
  draftThumbnail?: string | undefined;
  restoringLayout?: boolean;
  openingId?: string | undefined;
  targetKey?: string | undefined;
  activeSurface?: "coding" | "assistant" | "kanban" | undefined;
  assistantName?: string | undefined;
  assistantAvatar?: string | undefined;
  assistantSidebar?: AssistantSidebarSummary | undefined;
  onSelectAssistant?: (() => void) | undefined;
  onSelectKanban?: (() => void) | undefined;
  renderDispatch?: (id: string) => ReactNode;
  assistantTopSlot?: ReactNode;
  assistantBottomSlot?: ReactNode;
  assistantDrawerOpen?: boolean | undefined;
  assistantDrawerWidth?: number | undefined;
  onResizeAssistantDrawer?: ((width: number) => void) | undefined;
  onToggleAssistantDrawer?: (() => void) | undefined;
  renderAssistantDrawer?: ((openSettingsTab: (tab: string) => void) => ReactNode) | undefined;
  onCloseAssistantDrawer?: (() => void) | undefined;
  kanbanView?: ReactNode;
  assistantSessionContext?: string | undefined;
  assistantDraft?: string | undefined;
  assistantExpanded?: boolean | undefined;
  onAssistantExpandedChange?: ((expanded: boolean) => void) | undefined;
  assistantRunning?: boolean | undefined;
  assistantDisabled?: boolean | undefined;
  assistantAboveComposer?: ReactNode;
  assistantComposer?: NonNullable<ComposerPanelProps["connected"]> | undefined;
  onAssistantDraftChange?: ((text: string) => void) | undefined;
  onAssistantApprove?: import("../design/compact-approval.tsx").ApprovalHandler | undefined;
  onAssistantSend?: (() => void) | undefined;
  onAssistantStop?: (() => void) | undefined;
  onRetryTurn?: ((turn: CodingTurn) => void) | undefined;
  onEditFailedTurn?: ((turn: CodingTurn) => void) | undefined;
  onRetryFailed?: ((failedId: string) => void) | undefined;
  onEditFailed?: ((failedId: string) => void) | undefined;
  onDiscardFailed?: ((failedId: string) => void) | undefined;
  onRetryAssistantFailed?: ((failedId: string) => void) | undefined;
  onEditAssistantFailed?: ((failedId: string) => void) | undefined;
  renderAssistantUnpaired?: ((openSettingsTab: (tab: string) => void) => ReactNode) | undefined;
  renderAssistantSettings?: ((openSettingsTab: (tab: string) => void) => ReactNode) | undefined;
  onOpenSource?: ((uri: string) => void) | undefined;
  resolveSourceLabel?: ((uri: string) => string | undefined) | undefined;
  sessionProjectId?: ((sessionId: string) => string | undefined) | undefined;
  searchItems?: readonly SessionItem[] | undefined;
  activeScope?: string | undefined;
  onCommand?: ((listener: (command: DesktopCommand) => void) => () => void) | undefined;
  nativePanelOpen?: boolean | undefined;
  externalModalOpen?: boolean | undefined;
  onboardingOpen?: boolean | undefined;
  onOpenSearch?: (() => void) | undefined;
  onRefresh?: (() => void) | undefined;
  onModalChange?: ((open: boolean) => void) | undefined;
  onToast?: ((toast: ToastInput) => void) | undefined;
  workbench?: {
    available: boolean;
    open: boolean;
    maximized: boolean;
    width: number;
    toggleOpen: () => void;
    close: () => void;
    resize: (width: number) => void;
    openFiles: () => void;
    openFile: (location: { path: string; line?: number }) => void;
    revealFile?: ((location: { path: string }) => void) | undefined;
    openDiff: () => void;
    openTerminal: (source?: "menu" | "keyboard" | "button") => void;
    openHtml: (payload: HtmlPreview) => void;
    render: (ctx: {
      shortcut: ComposerPanelProps["sendShortcut"];
      opened: boolean;
      panelWidth: number;
      overlay: boolean;
      theme: "light" | "dark";
      onNotify: (msg: string) => void;
      onQuoteToDraft: (ref: string, snippet?: string) => void;
    }) => ReactNode;
  };
  projects: Project[];
  sessions: Session[];
  current: Session;
  workspace: Workspace;
  revision: number;
  requestPending: boolean;
  sessionId: string | undefined;
  busy: boolean;
  disabled: boolean;
  offline: boolean;
  deviceFooter: ReturnType<typeof computeDeviceFooter>;
  sessionDevice: string;
  openLink: (
    href: string,
    options?: { assistant?: boolean; sourceSessionId?: string },
  ) => Promise<string>;
  canAdd: boolean;
  permissions: ReactNode;
  harnesses?: ReactNode;
  generalSettings?: ReactNode;
  advancedSettings?: ReactNode;
  hiddenSettings?: ReadonlySet<string>;
  projectsSettings?: ReactNode;
  serviceSettings?: ReactNode;
  renderShortcuts?:
    | ((ctx: {
        sendShortcut: "Enter 发送" | "⌘/Ctrl+Enter 发送";
        onChangeSendShortcut: (next: "Enter 发送" | "⌘/Ctrl+Enter 发送") => void;
      }) => ReactNode)
    | undefined;
  aboutSettings?: ReactNode;
  handoffBanner?: ReactNode;
  sessionInfo?: SessionInfoBridge | undefined;
  side?:
    | {
        insertion: React.RefObject<((token: string) => void) | null>;
        running: (id: string) => boolean;
      }
    | undefined;
  sessionInfoExtra?: ReactNode;
  historyNotice?: ReactNode;
  historyPaging?: import("./use-history-auto-load.tsx").HistoryPagingControls | undefined;
  composer: NonNullable<ComposerPanelProps["connected"]>;
  notice: ReactNode;
  blockedPermission?: string | undefined;
  requests: ReactNode;
  question?: ReactNode;
  loading: ReactNode;
  change: (patch: Partial<Workspace>) => void;
  create: () => void;
  draftRows?: import("../design/navigation.tsx").DraftRow[];
  draftControls: ReactNode;
  select: (id: string) => void;
  toggleSessionStatus?: ((id: string, action: "settle" | "reopen") => void) | undefined;
  renameSession?: ((id: string, title: string) => Promise<void>) | undefined;
  deleteSession?: ((id: string, confirmedWorktreeId?: string) => Promise<void>) | undefined;
  openHandoff?: ((sessionId: string) => void) | undefined;
  pendingStatusIds?: ReadonlySet<string> | undefined;
  send: () => void;
  quoteMessage?: ((seq: number) => void) | undefined;
  quoteReference?: ((refStr: string, snippet?: string) => void) | undefined;
  stop: () => void;
  add: () => void;
}

function PendingReceiptBanner({
  view,
  projectId,
  busy,
  run,
}: {
  view: View;
  projectId: string;
  busy: boolean;
  run: Run;
}) {
  if (view.unsentId) {
    const pendingId = view.unsentId;
    return (
      <section className="pendingReceiptBanner" role="status">
        <div>
          {view.connected
            ? "消息尚未发出，请确认会话与当前任务后再发送。"
            : "正在等待连接，超过 10 分钟需重新确认。"}
        </div>
        <Button
          size="sm"
          disabled={busy}
          onClick={() => run({ kind: "returnToDraft", projectId, pendingId })}
        >
          取消待发并编辑
        </Button>
      </section>
    );
  }
  return null;
}

function formatStartingHarnessLabel(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return "正在启动智能体";
  return /^[A-Za-z0-9]/.test(trimmed) ? `正在启动 ${trimmed}` : `正在启动${trimmed}`;
}

export function turns(
  view: View,
  skillLabels: ReadonlyMap<string, string>,
  opts: {
    files?: DesktopBridge["files"];
    watchedTurnIds: ReadonlySet<string>;
    isStopping: boolean;
    startingLabel?: string | undefined;
    returnUnconfirmed?: (id: string) => void;
    checkReceipt?: (id: string) => void;
    isSendingPending: boolean;
    optimisticSteerRowId?: string | undefined;
    busy: boolean;
  },
) {
  const pendingToolIds = new Set(
    (view.requests ?? [])
      .map((req) => req.toolCall?.toolCallId)
      .filter((id): id is string => Boolean(id)),
  );
  const attachmentScope = view.sideLease ? "side" : view.workbench?.scope;
  const result: CodingTurn[] = [];
  for (const row of view.rows) {
    const time = row.startedAtMs ?? row.timestamp ?? Date.now();
    let turn = result.at(-1);
    const messageFiles = row.attachments?.length
      ? row.attachments.map((att) => ({
          id: att.id,
          offsets: att.offsets,
          name: att.filename,
          ...(att.expired ? { expired: true } : {}),
          ...(!att.imageVersion && opts.files && view.targetKey && view.sessionId && attachmentScope
            ? {
                download: {
                  files: opts.files,
                  target: {
                    targetKey: view.targetKey,
                    sessionId: view.sessionId,
                    scope: attachmentScope,
                  },
                },
              }
            : {}),
          ...(att.imageRatio && att.imageVersion && opts.files && view.targetKey && view.sessionId
            ? {
                image: {
                  online: view.connected && view.detail === "ready" && !!attachmentScope,
                  waiting: view.connected && (view.detail === "idle" || view.detail === "loading"),
                  width: att.imageWidth,
                  thumbnail: att.thumbnail ?? true,
                  expired: !!att.expired,
                  ratio: att.imageRatio,
                  version: att.imageVersion,
                  files: opts.files,
                  target: {
                    targetKey: view.targetKey,
                    sessionId: view.sessionId,
                    scope: attachmentScope ?? view.layoutPreview?.scope ?? "",
                  },
                },
              }
            : {}),
          kind: (att.imageVersion || isImageMimeOrName(undefined, att.filename)
            ? "image"
            : "file") as "image" | "file",
        }))
      : undefined;
    if (row.kind === "user" || !turn) {
      const userAttachments = row.kind === "user" ? messageFiles : undefined;
      const pendingId =
        row.id === "pending" && !view.unsentId ? (view.pendingId ?? view.returnableId) : undefined;
      const returnId = view.manualReturnId ?? view.returnableId;
      turn = {
        id: row.id,
        checkReceipt: pendingId ? () => opts.checkReceipt?.(pendingId) : undefined,
        returnUnconfirmed:
          pendingId && returnId ? () => opts.returnUnconfirmed?.(returnId) : undefined,
        userSeq: row.kind === "user" ? row.seq : undefined,
        userText: row.kind === "user" ? (row.body ?? row.text) : "",
        ...(userAttachments ? { userAttachments } : {}),
        skillLabels,
        steered: !!row.steered,
        userTimestampMs: time,
        isGenerating: false,
        items: [],
      };
      result.push(turn);
    }
    // The wire marks reasoning active until the turn ends. A later visible
    // step or response has already taken its place in the transcript.
    const prior = turn.items.at(-1);
    if (prior?.kind === "thinking") {
      if (prior.status === "running") prior.status = "done";
      if (row.timestamp) prior.completedAtMs = row.timestamp;
    }

    if (row.kind === "assistant") {
      if (!row.text.trim() && !messageFiles?.length) continue;
      if (row.seq !== undefined) turn.assistantSeq = row.seq;
      turn.items.push({
        id: row.id,
        kind: "markdown",
        text: row.text,
        images: messageFiles,
        streaming: row.status === "running",
        startMs: time,
        ...(row.completedAtMs ? { completedAtMs: row.completedAtMs } : {}),
      });
      turn.completedAtMs = row.timestamp ?? turn.completedAtMs;
      continue;
    }

    if (row.kind !== "step") continue;
    if (row.htmlSnapshot) {
      turn.items.push({
        id: row.id,
        kind: "markdown",
        text: row.htmlSnapshot.title,
        htmlSnapshot: row.htmlSnapshot,
        startMs: time,
      });
      continue;
    }

    // Handle structured lifecycle events without creating fake "other" tool steps
    if (row.eventKind === "turn_cancelled") {
      turn.stoppedByUser = true;
      turn.completedAtMs = row.timestamp ?? turn.completedAtMs;
      for (const item of turn.items) {
        if (item.kind !== "markdown" && (item.status === "running" || item.status === "pending")) {
          item.status = "aborted";
          if (row.timestamp) item.completedAtMs = row.timestamp;
        }
      }
      continue;
    }

    if (row.eventKind === "turn_interrupted") {
      turn.interruptedBySystem = true;
      turn.interruptionMessage = localizeInterruption(row.errorMessage);
      turn.completedAtMs = row.timestamp ?? turn.completedAtMs;
      for (const item of turn.items) {
        if (item.kind !== "markdown" && (item.status === "running" || item.status === "pending")) {
          item.status = "aborted";
          if (row.timestamp) item.completedAtMs = row.timestamp;
        }
      }
      continue;
    }

    if (row.eventKind === "turn_failed") {
      const localized = localizeTurnError(row.errorMessage);
      turn.errorKind = localized.kind;
      turn.errorMessage = localized.message;
      turn.completedAtMs = row.timestamp ?? turn.completedAtMs;
      continue;
    }

    if (row.eventKind === "diff") {
      if (row.diffFiles?.length) {
        turn.diffFileChanges = row.diffFiles.map(
          (f): FileChangeEntry => ({
            path: f.path,
            added: f.additions,
            removed: f.deletions,
            status:
              f.status === "added" || f.status === "add"
                ? "added"
                : f.status === "deleted" || f.status === "delete"
                  ? "deleted"
                  : "modified",
          }),
        );
      }
      continue;
    }

    if (row.eventKind === "request_resolved") {
      const res = row.requestResolution;
      if (res?.toolCallId && !res.detail) {
        const matched = turn.items.find(
          (item) => item.kind !== "markdown" && item.toolCallId === res.toolCallId,
        );
        if (matched && matched.kind !== "markdown") {
          matched.approvalDecision = res.status === "cancelled" ? "cancelled" : res.decision;
          if (res.status === "cancelled") {
            matched.status = "aborted";
          } else if (res.decision === "decline") {
            matched.status = "skipped";
          }
          continue;
        }
      }
      if (res) {
        turn.items.push({
          id: row.id,
          kind: res.kind === "elicitation" ? "askQuestion" : "approval",
          label: res.title ?? row.text,
          approvalTitle: res.title,
          detail: res.detail,
          approvalDecision: res.status === "cancelled" ? "cancelled" : res.decision,
          status:
            res.status === "cancelled"
              ? "aborted"
              : res.decision === "decline"
                ? "skipped"
                : "done",
          startMs: time,
          completedAtMs: row.timestamp ?? time,
        });
      }
      continue;
    }

    if (row.eventKind === "context_compaction" && row.compaction) {
      const comp = row.compaction;
      turn.items.push({
        id: row.id,
        kind: "compaction",
        standalone: true,
        label: row.text,
        status:
          comp.status === "running"
            ? "running"
            : comp.status === "failed"
              ? "error"
              : comp.status === "interrupted"
                ? "aborted"
                : "done",
        ...(comp.beforeTokens !== undefined ? { beforeTokens: comp.beforeTokens } : {}),
        ...(comp.afterTokens !== undefined ? { afterTokens: comp.afterTokens } : {}),
        ...(comp.errorMessage !== undefined ? { errorMessage: comp.errorMessage } : {}),
        startMs: time,
        ...(row.completedAtMs !== undefined ? { completedAtMs: row.completedAtMs } : {}),
      });
      continue;
    }

    const isPendingForTool = Boolean(row.toolCallId && pendingToolIds.has(row.toolCallId));
    const activity = toolActivity(row);
    const status = resolveActivityStatus(row, isPendingForTool);
    turn.items.push({
      id: row.id,
      ...activity,
      status,
      startMs: time,
      ...(row.completedAtMs !== undefined
        ? { completedAtMs: row.completedAtMs }
        : row.durationMs !== undefined
          ? { completedAtMs: time + row.durationMs }
          : {}),
    });
  }

  let latest = result.at(-1);
  if (view.turnActive && result.length > 1) {
    // Mid-turn Steer bubbles (optimistic or persisted) with no continuation items yet
    // must keep the active turn's live generating/tail status intact rather than
    // stealing isGenerating and spawning "正在规划下一步" under the Steer bubble.
    for (let i = result.length - 1; i >= 0; i--) {
      const candidate = result[i];
      if (!candidate) continue;
      const isEmptySteer =
        candidate.items.length === 0 &&
        (candidate.steered ||
          (opts.optimisticSteerRowId !== undefined && candidate.id === opts.optimisticSteerRowId));
      if (!isEmptySteer) {
        latest = candidate;
        break;
      }
    }
  }
  if (latest) {
    latest.isGenerating = !!(view.turnActive || opts.isSendingPending);
    latest.isStopping = opts.isStopping && latest.isGenerating;
    latest.isReconnecting =
      !view.connected &&
      latest.isGenerating &&
      latest.items.some((item) => item.kind === "markdown" && item.text.trim());
    latest.startingLabel = latest.isGenerating ? opts.startingLabel : undefined;
    const activeRequest = view.requests?.find(
      (request) => request.kind !== "elicitation" || !request.async,
    );
    latest.awaitingInput = !!activeRequest || !view.connected;
    if (activeRequest && activeRequest.kind === "permission") {
      latest.pendingApprovalTitle = activeRequest.title;
    } else if (activeRequest && activeRequest.kind === "elicitation") {
      latest.pendingQuestionTitle = activeRequest.title;
    }
    const tail = latest.items.at(-1);
    if (
      tail?.kind === "thinking" &&
      tail.status === "running" &&
      (latest.awaitingInput || !latest.isGenerating)
    ) {
      tail.status = "done";
      if (!tail.completedAtMs) tail.completedAtMs = Date.now();
    }
    if (!latest.isGenerating && opts.watchedTurnIds.has(latest.id)) {
      latest.unfoldOnComplete = true;
    }
  }

  if (view.failed && !view.pending && !view.failed.unconfirmed && view.failed.id) {
    const failedQuotes = view.failed.references?.map((ref) => ref.text.replace(/^/gm, "> ")) ?? [];
    const failedText = [...failedQuotes, view.failed.prompt].filter(Boolean).join("\n");
    const failedAttachments = [
      ...(view.failed.attachments?.map((file) => ({
        id: file.id,
        name: file.filename,
        kind: (isImageMimeOrName(undefined, file.filename) ? "image" : "file") as "image" | "file",
      })) ?? []),
      ...(view.failed.pastedTexts?.map((_, index) => ({
        id: `failed-paste-${index + 1}`,
        name: `粘贴的文本-${index + 1}.txt`,
        kind: "file" as const,
      })) ?? []),
    ];
    const waitingForSession = Boolean(view.failed.created && view.detail !== "ready");
    result.push({
      id: `failed:${view.failed.id}`,
      userText: failedText || (failedAttachments.length ? "" : "附件"),
      ...(failedAttachments.length ? { userAttachments: failedAttachments } : {}),
      skillLabels,
      userTimestampMs: Date.now(),
      isGenerating: false,
      items: [],
      failedDelivery: {
        id: view.failed.id,
        errorMessage: view.failed.errorMessage ?? "消息发送失败，请重试",
        canRetry: Boolean(
          view.connected &&
            !waitingForSession &&
            !view.turnActive &&
            !view.stopTarget &&
            !view.requests?.length,
        ),
        canEdit: Boolean(!waitingForSession || Boolean(view.sessionId)),
        canDiscard: Boolean(!waitingForSession && !view.failed.unconfirmed),
        busy: opts.busy,
      },
    });
  }
  return result;
}

type PasteHandler = NonNullable<NonNullable<ComposerPanelProps["connected"]>["onPaste"]>;
type PastedFile = { id: string; filename: string; inlineToken?: string | undefined };

// Each paste must enter the bridge during its trusted DOM event. Multiple
// responses can contain the same attachments, so claim each ID only once.
function useInlinePaste(scope: string) {
  const [pending, setPending] = useState(0);
  const batch = useRef({ scope, ids: new Set<string>(), pending: 0 });
  const paste = useCallback(
    async (
      reserve: Parameters<PasteHandler>[1],
      existing: readonly PastedFile[],
      load: () => Promise<readonly PastedFile[] | undefined>,
    ) => {
      if (batch.current.scope !== scope || !batch.current.pending)
        batch.current = { scope, ids: new Set(), pending: 0 };
      const active = batch.current;
      active.pending++;
      const claimed = active.ids;
      const insert = reserve();
      for (const file of existing) claimed.add(file.id);
      setPending((n) => n + 1);
      try {
        const files = await load();
        const added = (files ?? []).filter((file) => !claimed.has(file.id));
        for (const file of added) claimed.add(file.id);
        insert(
          added.map((file) => ({
            label: file.filename,
            token: file.inlineToken ?? formatInlineAttachmentToken(file.id, file.filename),
          })),
        );
      } finally {
        active.pending--;
        setPending((n) => n - 1);
      }
    },
    [scope],
  );
  return { pending, paste };
}

function formatInlineAttachmentToken(id: string, filename: string): string {
  const escaped = filename.replaceAll("\\", "\\\\").replaceAll("]", "\\]");
  return `[${escaped}](#att-${id})`;
}

function formatInlinePasteToken(id: number): string {
  return `[粘贴的文本-${id}.txt](#paste-${id})`;
}

function extractInlineAttachmentIds(prompt: string): Set<string> {
  const ids = new Set<string>();
  for (const match of prompt.matchAll(/\[(?:\\.|[^\]\\\r\n])+\]\(#att-([^)\r\n]+)\)/gu)) {
    if (match[1]) ids.add(match[1]);
  }
  return ids;
}

function extractInlinePasteIds(prompt: string): Set<number> {
  const ids = new Set<number>();
  for (const match of prompt.matchAll(/\[(?:\\.|[^\]\\\r\n])+\]\(#paste-(\d+)\)/gu)) {
    const id = Number(match[1]);
    if (Number.isInteger(id) && id > 0) ids.add(id);
  }
  return ids;
}

function stripInlineAttachmentToken(prompt: string, id: string): string {
  const escapedId = id.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return prompt.replace(
    new RegExp(`\\[(?:\\\\.|[^\\]\\\\\\r\\n])+\\]\\(#att-${escapedId}\\) ?`, "gu"),
    "",
  );
}

function extractPathLinkTokens(prompt: string): string[] {
  const tokens: string[] = [];
  for (const match of prompt.matchAll(/\[(?:\\.|[^\]\\\r\n])+\]\(([^)\r\n]+)\)/gu)) {
    const href = match[1] ?? "";
    if (!href.startsWith("#")) tokens.push(match[0]);
  }
  return tokens;
}

function hasRealPathTokenForFile(prompt: string, filename: string): boolean {
  const escaped = filename.replaceAll("\\", "\\\\").replaceAll("]", "\\]");
  for (const match of prompt.matchAll(/\[((?:\\.|[^\]\\\r\n])+)\]\(([^)\r\n]+)\)/gu)) {
    const label = match[1] ?? "";
    const href = match[2] ?? "";
    if (!href.startsWith("#") && (label === escaped || label === filename)) return true;
  }
  return false;
}

function stripInternalComposerTokens(prompt: string): string {
  return prompt.replaceAll(/\[(?:\\.|[^\]\\\r\n])+\]\(#paste-\d+\) ?/gu, "").trim();
}

function focusComposerEnd() {
  const editorEl = document.querySelector<HTMLElement>("[data-composer] [data-lexical-editor]");
  if (!editorEl || document.activeElement === editorEl) return;
  editorEl.focus();
  const sel = window.getSelection();
  if (sel) {
    const range = document.createRange();
    range.selectNodeContents(editorEl);
    range.collapse(false);
    sel.removeAllRanges();
    sel.addRange(range);
  }
}

function extractInlineQuoteSeqs(prompt: string): number[] {
  const seen = new Set<number>();
  for (const match of prompt.matchAll(/\[(?:\\.|[^\]\\\r\n])+\]\(#msg-(\d+)\)/gu)) {
    const seq = Number(match[1]);
    if (Number.isInteger(seq) && seq > 0) seen.add(seq);
  }
  return Array.from(seen);
}

function ConnectedWindow({
  complete,
  view,
  openingId,
  opening,
  receive,
  run,
  runResult,
  runWithView,
  runQuiet,
  isLocked,
  saveDraftQuiet,
  invalidateDraftPersist,
  refreshWorkspaceOptionsQuiet,
  probe,
  runHarnessAuth,
  openAuthUrl,
  refreshViewQuiet,
  toolConfigs,
  loadToolConfigs,
  saveToolConfig,
  pushToast,
  pendingStatusIds,
  path,
  projectId,
  disabled,
  notice,
  toolsBlocked,
  mode,
  busy,
  blocked,
  bridge,
  devRuntime,
  openLink,
  canAdd,
}: {
  view: View;
  openingId: string | undefined;
  opening: React.RefObject<Extract<Intent, { kind: "openProject" | "openCreation" }> | null>;
  receive: (next: View) => void;
  run: Run;
  runResult: (
    ...actions: Intent[]
  ) => Promise<{ ok: boolean; last?: View | undefined; ignored?: boolean | undefined }>;
  runWithView: (intent: Intent) => Promise<View | undefined>;
  runQuiet: (sessionId: string, intent: Intent) => Promise<boolean>;
  isLocked: () => boolean;
  saveDraftQuiet: (intent: Extract<Intent, { kind: "draft" }>) => void;
  invalidateDraftPersist: () => void;
  refreshWorkspaceOptionsQuiet: (projectId: string) => void;
  probe: () => Promise<boolean>;
  runHarnessAuth?:
    | ((request: HarnessAuthAction) => Promise<SettingsResult | undefined>)
    | undefined;
  openAuthUrl?: ((url: string) => void) | undefined;
  refreshViewQuiet: () => void;
  toolConfigs: HarnessConfigRecord[] | undefined;
  loadToolConfigs: () => Promise<void>;
  saveToolConfig: (patch: HarnessConfigPatch) => Promise<boolean>;
  pushToast: (toast: HarnessToastMessage | ToastInput) => void;
  pendingStatusIds: ReadonlySet<string>;
  complete: DesktopBridge["complete"];
  path: string;
  projectId: string;
  disabled: boolean;
  notice: ReactNode;
  toolsBlocked: boolean;
  mode: string;
  busy: boolean;
  blocked: boolean;
  bridge: DesktopBridge;
  devRuntime?: DevRuntimeMeta | undefined;
  openLink: (
    href: string,
    options?: { assistant?: boolean; sourceSessionId?: string },
  ) => Promise<string>;
  canAdd: boolean;
}) {
  const { sessionId } = view;
  const locations = view.directory?.locations ?? [];
  const location = locations.find((m) => m.machineId === view.machineId) ?? {
    machineId: view.machineId ?? "",
    machine: mode,
    online: view.connected,
    projects: [...view.projects],
  };
  const projects = view.projects.map((p) => ({
    device: location.machine,
    name: p.name,
    root: p.path,
  }));
  const project = projects[view.projects.findIndex((p) => p.id === projectId)] ?? {
    name: "Koto",
    device: mode,
    root: path,
  };
  const activeTurnStartedAtMs = (() => {
    if (!view.turnActive) return undefined;
    for (let i = view.rows.length - 1; i >= 0; i--) {
      const row = view.rows[i];
      if (row?.kind === "user") {
        if (typeof row.timestamp === "number" && Number.isFinite(row.timestamp))
          return row.timestamp;
        for (let j = i + 1; j < view.rows.length; j++) {
          const ts = view.rows[j]?.startedAtMs ?? view.rows[j]?.timestamp;
          if (typeof ts === "number" && Number.isFinite(ts)) return ts;
        }
        break;
      }
    }
    return undefined;
  })();

  const composerKey = !sessionId
    ? JSON.stringify([
        view.targetKey,
        projectId,
        view.activeDraftId ?? view.pendingId ?? view.failed?.id,
        "new",
      ])
    : JSON.stringify([view.targetKey, projectId, sessionId]);
  const transientDraft = !sessionId && !view.activeDraftId && !view.pendingId && !view.failed?.id;
  const [previousComposer, setPreviousComposer] = useState({ composerKey, transientDraft });
  const [defaultHarnessId, setDefaultHarnessId] = useState<string | undefined>(
    readStoredDefaultHarness,
  );

  const initialDraft = (): Draft => {
    const preferredHarness = pickPreferredHarness(
      view.harnesses,
      view.strategy?.harnessId ?? view.composer?.harnessId ?? defaultHarnessId,
    );
    const restoredPrompt = view.pending
      ? ""
      : view.composer?.projectId === projectId && view.composer?.sessionId === sessionId
        ? view.composer.prompt
        : !view.failed?.id && view.failed?.prompt
          ? view.failed.prompt
          : "";
    return {
      prompt: restoredPrompt,
      ...(view.composer?.worktreeId ? { worktreeId: view.composer.worktreeId } : {}),
      ...(view.composer?.createWorktree ? { createWorktree: view.composer.createWorktree } : {}),
      harnessId: preferredHarness?.id ?? "codex",
      ...(view.composer?.model ? { model: view.composer.model } : {}),
      ...(view.composer?.contextWindow ? { contextWindow: view.composer.contextWindow } : {}),
      ...(view.composer?.fastMode ? { fastMode: true } : {}),
      ...(view.composer?.thinkingLevel ? { thinkingLevel: view.composer.thinkingLevel } : {}),
      ...(view.composer?.pastedTexts?.length
        ? { pastedTexts: [...view.composer.pastedTexts] }
        : {}),
    };
  };

  const [draft, update] = useState<Draft>(initialDraft);
  const sendingRef = useRef(false);
  const [submission, setSubmission] = useState<{
    scope: string;
    lastUserId: string | undefined;
    steered?: boolean | undefined;
    row: View["rows"][number];
  }>();
  const submitting = submission?.scope === composerKey;
  const [selection, setSelection] = useState({
    selectionStart: draft.prompt.length,
    selectionEnd: draft.prompt.length,
    expanded: false,
  });

  // Debounced quiet draft persistence so unsent drafts survive session switches and Electron restarts.
  const draftTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const dirtyDraftRef = useRef<{
    projectId: string;
    sessionId?: string | undefined;
    draft: Draft;
  } | null>(null);

  const flushDirtyDraft = useCallback(() => {
    if (draftTimerRef.current !== undefined) {
      clearTimeout(draftTimerRef.current);
      draftTimerRef.current = undefined;
    }
    const dirty = dirtyDraftRef.current;
    if (!dirty?.projectId) return;
    dirtyDraftRef.current = null;
    saveDraftQuiet({
      kind: "draft",
      projectId: dirty.projectId,
      ...(dirty.sessionId ? { sessionId: dirty.sessionId } : {}),
      prompt: dirty.draft.prompt,
      ...(dirty.draft.pastedTexts?.length ? { pastedTexts: dirty.draft.pastedTexts } : {}),
      ...(!dirty.sessionId && dirty.draft.harnessId ? { harnessId: dirty.draft.harnessId } : {}),
      ...(!dirty.sessionId && dirty.draft.model ? { model: dirty.draft.model } : {}),
      ...(!dirty.sessionId && dirty.draft.contextWindow
        ? { contextWindow: dirty.draft.contextWindow }
        : {}),
      ...(!dirty.sessionId ? { fastMode: !!dirty.draft.fastMode } : {}),
      ...(!dirty.sessionId && dirty.draft.thinkingLevel
        ? { thinkingLevel: dirty.draft.thinkingLevel }
        : {}),
      ...(!dirty.sessionId && dirty.draft.worktreeId ? { worktreeId: dirty.draft.worktreeId } : {}),
      ...(!dirty.sessionId && dirty.draft.createWorktree
        ? { createWorktree: dirty.draft.createWorktree }
        : {}),
    });
  }, [saveDraftQuiet]);

  useEffect(() => {
    const onBeforeUnload = () => flushDirtyDraft();
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      flushDirtyDraft();
    };
  }, [flushDirtyDraft]);

  const scheduleDraftPersist = useCallback(
    (nextDraft: Draft) => {
      if (!projectId || view.pending || view.failed?.id) return;
      dirtyDraftRef.current = { projectId, sessionId, draft: nextDraft };
      if (draftTimerRef.current !== undefined) clearTimeout(draftTimerRef.current);
      draftTimerRef.current = setTimeout(flushDirtyDraft, 250);
    },
    [projectId, sessionId, view.pending, view.failed?.id, flushDirtyDraft],
  );

  const insertion = useRef<((token: string) => void) | null>(null);
  function insertSelection(token: string) {
    if (insertion.current) {
      insertion.current(token + " ");
      return;
    }
    const next = { ...draft, prompt: [draft.prompt, token].filter(Boolean).join(" ") + " " };
    update(next);
    scheduleDraftPersist(next);
    setSelection({
      selectionStart: next.prompt.length,
      selectionEnd: next.prompt.length,
      expanded: false,
    });
    requestAnimationFrame(focusComposerEnd);
  }
  const strategy = sessionId ? view.strategy : undefined;
  const activeHarnessId =
    strategy?.harnessId ??
    draft.harnessId ??
    pickPreferredHarness(view.harnesses, defaultHarnessId)?.id ??
    "codex";
  const tool =
    view.harnesses.find((h) => h.id === activeHarnessId) ??
    pickPreferredHarness(view.harnesses, defaultHarnessId);
  const activeToolName = toolForHarnessId(tool?.id ?? activeHarnessId);

  // Sync draft harness if initial harnesses arrived after mount
  useEffect(() => {
    if (sessionId) return;
    const currentEntry = view.harnesses.find((h) => h.id === draft.harnessId);
    if (currentEntry && !currentEntry.unavailable && currentEntry.models.length > 0) return;
    const preferred = pickPreferredHarness(view.harnesses, defaultHarnessId);
    if (preferred && preferred.id !== draft.harnessId) {
      update((prev) => ({
        ...prev,
        harnessId: preferred.id,
        model: undefined,
        contextWindow: undefined,
        fastMode: false,
        thinkingLevel: undefined,
      }));
    }
  }, [sessionId, view.harnesses, draft.harnessId, defaultHarnessId]);

  const activeDirectoryRow = sessionId
    ? view.directory?.items.find((row) => row.sessionId === sessionId)
    : undefined;

  // Directory updates continue even when no side chat panel is mounted.
  const sideStarts = new Map<string, number>();
  const parentKey = (machine: string, parent: string) => JSON.stringify([machine, parent]);
  for (const side of view.directory?.sides ?? []) {
    if (side.status !== "running") continue;
    const key = parentKey(side.machineId, side.parentSessionId);
    const updated = Date.parse(side.updatedAt);
    const start = Number.isFinite(updated) ? updated : Date.now();
    sideStarts.set(key, Math.min(sideStarts.get(key) ?? start, start));
  }

  const sessions: Session[] = (view.directory?.items ?? [])
    .slice()
    .sort((a, b) => {
      const delta = (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0);
      return delta !== 0 ? delta : a.sessionId.localeCompare(b.sessionId);
    })
    .map((row) => {
      const isActiveLive = row.sessionId === sessionId && view.detail === "ready";
      const running = isActiveLive ? Boolean(view.turnActive) : Boolean(row.running);
      const attention = isActiveLive
        ? Boolean(view.requests?.length || (row.attention && !view.turnActive))
        : Boolean(row.attention);
      const settled =
        isActiveLive && view.strategy !== undefined
          ? Boolean(view.strategy.settled)
          : Boolean(row.settled);
      const parsedUpdatedAt = Date.parse(row.updatedAt);
      const parsedCreationStartedAt = row.creationStartedAt
        ? Date.parse(row.creationStartedAt)
        : Number.NaN;
      const baseStartMs =
        isActiveLive && activeTurnStartedAtMs !== undefined
          ? activeTurnStartedAtMs
          : Number.isFinite(parsedUpdatedAt)
            ? parsedUpdatedAt
            : undefined;
      const runningSinceMs = running
        ? Number.isFinite(parsedCreationStartedAt) && baseStartMs !== undefined
          ? Math.min(parsedCreationStartedAt, baseStartMs)
          : Number.isFinite(parsedCreationStartedAt)
            ? parsedCreationStartedAt
            : baseStartMs
        : undefined;
      return {
        id: row.sessionId,
        syncedUnread: (() => {
          const p = view.readProgress?.[row.sessionId];
          return p && p.machineId === row.machineId ? p.readSeq < p.completedSeq : undefined;
        })(),
        project: { name: row.project, root: row.projectPath ?? row.path, device: row.machine },
        title: isActiveLive ? (view.session?.title ?? row.title) : row.title,
        tool: toolForHarnessId(harnessIdForTool(row.tool)),
        harnessId: harnessIdForTool(row.tool),
        group: attention ? "需要关注" : settled ? "已完成" : "进行中",
        time: new Date(row.updatedAt).toLocaleTimeString("zh-CN", {
          hour: "2-digit",
          minute: "2-digit",
        }),
        directory: row.path,
        branch: row.branch ?? "",
        worktreeId: row.worktreeId,
        running,
        runningSinceMs,
        sideRunningSinceMs: sideStarts.get(parentKey(row.machineId, row.sessionId)),
        attention,
        online: row.online !== false,
        replacesId: row.replacesId,
      };
    });

  for (const row of view.sessionCreations ?? []) {
    const startedAtMs = Date.parse(row.createdAt);
    const creationRowId = `creation:${row.machineId}:${row.id}`;
    sessions.unshift({
      id: creationRowId,
      project: { name: row.project, root: row.projectPath, device: row.machine },
      title: row.title,
      tool: toolForHarnessId(row.harnessId ?? activeHarnessId),
      harnessId: row.harnessId ?? activeHarnessId,
      group: row.status === "attention" ? "需要关注" : "进行中",
      time:
        row.status === "queued"
          ? "等待连接"
          : Number.isFinite(startedAtMs)
            ? new Date(startedAtMs).toLocaleTimeString("zh-CN", {
                hour: "2-digit",
                minute: "2-digit",
              })
            : "",
      directory: row.cwd,
      branch: "",
      worktreeId: row.worktreeId,
      running: row.status === "starting",
      runningSinceMs:
        row.status === "starting" && Number.isFinite(startedAtMs) ? startedAtMs : undefined,
      attention: row.status === "attention",
      online: true,
      creation: { machineId: row.machineId, actionId: row.id, state: row.status },
    });
  }

  const activeCreationId = !sessionId ? (view.pendingId ?? view.failed?.id) : undefined;
  const activeCreationRow = activeCreationId
    ? view.sessionCreations?.find(
        (item) => item.id === activeCreationId && item.machineId === location.machineId,
      )
    : undefined;
  const currentAttention = Boolean(
    view.requests?.length ||
      (activeDirectoryRow?.attention && !view.turnActive) ||
      activeCreationRow?.status === "attention",
  );
  const current: Session = {
    id:
      sessionId ??
      (activeCreationId
        ? `creation:${location.machineId}:${activeCreationId}`
        : JSON.stringify([location.machineId, projectId, view.activeDraftId])),
    project,
    title: view.session?.title ?? activeCreationRow?.title ?? "新会话",
    tool: activeToolName,
    harnessId: tool?.id ?? activeHarnessId,
    group: currentAttention ? "需要关注" : view.strategy?.settled ? "已完成" : "进行中",
    time: "",
    directory: path,
    branch: view.session?.branch ?? "",
    worktreeId: view.session?.worktreeId,
    running: Boolean(view.turnActive || activeCreationRow?.status === "starting"),
    runningSinceMs: view.turnActive
      ? activeTurnStartedAtMs
      : activeCreationRow?.status === "starting"
        ? Date.parse(activeCreationRow.createdAt) || undefined
        : undefined,
    attention: currentAttention,
    online: view.connected,
  };
  if (sessionId && !sessions.some((s) => s.id === sessionId)) {
    sessions.unshift({
      ...current,
      sideRunningSinceMs: sideStarts.get(parentKey(location.machineId, sessionId)),
    });
  }

  // The device snapshots settings at turn start. Save immediately so navigating
  // away cannot drop the change. Only the next-turn hint belongs to this view.
  const [deferred, setDeferred] = useState(false);
  useEffect(() => {
    if (!view.turnActive) setDeferred(false);
  }, [view.turnActive]);

  const model =
    tool?.models.find((m) => m.id === (strategy?.model ?? draft.model ?? tool.defaultModel)) ??
    tool?.models[0];
  const subscription = sessionUsageSource(view, bridge, tool, model?.id, activeHarnessId);
  const levels = strategy?.levels.length ? strategy.levels : (model?.levels ?? []);
  const supportsFastMode =
    !!model?.supportsFastMode &&
    !tool?.unavailable &&
    (!sessionId || model.id === (strategy?.model ?? tool?.defaultModel));
  const fastMode = supportsFastMode && ((sessionId ? strategy?.fastMode : draft.fastMode) ?? false);
  const effort = strategy?.thinkingLevel ?? draft.thinkingLevel ?? "Default";

  const permissionKey = "koto.desktop.defaultPermission";
  const [permission, setPermission] = useState<RuntimeMode>(() => {
    const saved = localStorage.getItem(permissionKey);
    return saved && Object.hasOwn(runtimeNames, saved) ? (saved as RuntimeMode) : "full-access";
  });
  const effectiveDraftPermission = clampRuntimeMode(permission, view.maxRuntimeMode);
  const allowedPermissions = allowedRuntimeModes(view.maxRuntimeMode);
  const activeDraftPermissionResolution = resolveRuntimeModeForHarness(
    draft.runtimeMode ?? permission,
    view.maxRuntimeMode,
    {
      harnessId: activeHarnessId,
      supportedRuntimeModes: tool?.capabilities?.supportedRuntimeModes,
      canSwitchRuntimeMode: tool?.capabilities?.canSwitchRuntimeMode,
    },
  );
  const draftPermissionBlockedReason = !sessionId
    ? activeDraftPermissionResolution.blockedReason
    : undefined;
  const resolvedDraftRuntimeMode = activeDraftPermissionResolution.mode ?? effectiveDraftPermission;

  const options = view.workspaceOptions;
  const fetchedOptionsProjectRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    const key = projectId ? `${location.machineId}:${projectId}` : undefined;
    if (!projectId || !view.connected) return;
    if (options && options.projectId === projectId) {
      fetchedOptionsProjectRef.current = key;
      return;
    }
    if (view.workspaceOptionsStatus === "loading" || view.workspaceOptionsStatus === "error") {
      return;
    }
    if (fetchedOptionsProjectRef.current === key) return;
    fetchedOptionsProjectRef.current = key;
    refreshWorkspaceOptionsQuiet(projectId);
  }, [
    location.machineId,
    projectId,
    view.connected,
    view.workspaceOptionsStatus,
    options,
    refreshWorkspaceOptionsQuiet,
  ]);

  // Dynamically refresh git branch/worktree state when a turn completes, when a shell/command
  // tool finishes mid-turn (e.g. `git checkout -b`), or when returning focus to the app window.
  const canRefreshGitOptions = Boolean(
    projectId && view.connected && options?.git && options.projectId === projectId,
  );
  const prevTurnActiveRef = useRef(view.turnActive);
  useEffect(() => {
    const wasActive = prevTurnActiveRef.current;
    prevTurnActiveRef.current = view.turnActive;
    if (wasActive && !view.turnActive && canRefreshGitOptions) {
      refreshWorkspaceOptionsQuiet(projectId);
    }
  }, [view.turnActive, projectId, canRefreshGitOptions, refreshWorkspaceOptionsQuiet]);

  const completedCommandSteps = view.rows.reduce((count, row) => {
    if (
      row.kind === "step" &&
      row.status === "success" &&
      (!row.toolKind ||
        row.toolKind === "execute" ||
        row.toolKind === "command" ||
        row.toolKind === "bash" ||
        row.toolKind === "shell")
    ) {
      return count + 1;
    }
    return count;
  }, 0);
  const commandRefreshTrackerRef = useRef<{ sessionKey: string; count: number }>({
    sessionKey: `${projectId}:${sessionId ?? ""}`,
    count: completedCommandSteps,
  });
  useEffect(() => {
    const sessionKey = `${projectId}:${sessionId ?? ""}`;
    const prev = commandRefreshTrackerRef.current;
    commandRefreshTrackerRef.current = { sessionKey, count: completedCommandSteps };
    if (
      prev.sessionKey === sessionKey &&
      completedCommandSteps > prev.count &&
      canRefreshGitOptions
    ) {
      refreshWorkspaceOptionsQuiet(projectId);
    }
  }, [
    completedCommandSteps,
    projectId,
    sessionId,
    canRefreshGitOptions,
    refreshWorkspaceOptionsQuiet,
  ]);

  useEffect(() => {
    if (!canRefreshGitOptions) return;
    const refresh = () => refreshWorkspaceOptionsQuiet(projectId);
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") refresh();
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [projectId, canRefreshGitOptions, refreshWorkspaceOptionsQuiet]);

  // Draft workspace selector: default main directory (non-Git compatible), existing worktree,
  // or new worktree with explicit base/target branch.
  const [workspaceSelection, setWorkspaceSelection] = useState<{
    target: string;
    choice: DraftWorkspaceChoice;
  }>();
  const [discardId, setDiscardId] = useState<string>();
  const [settleSideChats, setSettleSideChats] = useState<() => void>();
  const discard = async (id: string, confirmed = false) => {
    flushDirtyDraft();
    if (
      (await run({ kind: "draftAction", id, action: confirmed ? "confirmDiscard" : "discard" })) &&
      !confirmed
    )
      pushToast({
        message: "已废弃草稿",
        durationMs: 4500,
        onUndo: () => void run({ kind: "draftAction", action: "undo", id }),
      });
  };
  const [removingWorktree, setRemovingWorktree] = useState<{
    id: string;
    branch: string;
    path: string;
    conflictError?: string | undefined;
  } | null>(null);
  const [handoffModal, setHandoffModal] = useState<{
    sessionId: string;
    targetHarnessId?: HarnessId | undefined;
    modelId?: string | undefined;
  } | null>(null);
  const [crossHandoffModal, setCrossHandoffModal] = useState<{
    machineId: string;
    sessionId: string;
  } | null>(null);
  const [activeSurface, setActiveSurface] = useState<"coding" | "assistant" | "kanban">("coding");
  const [kanbanFocusUri, setKanbanFocusUri] = useState<string | undefined>(undefined);
  const [taskDrawerOpen, setTaskDrawerOpen] = useState(false);
  const [assistantDrawerTab, setAssistantDrawerTab] = useState<AssistantDrawerTab>("overview");
  const [assistantDrawerWidth, setAssistantDrawerWidth] = useState<number>(() => {
    try {
      const saved = Number(window.localStorage.getItem("koto.desktop.assistantDrawerWidth"));
      if (Number.isFinite(saved) && saved >= 300 && saved <= 640) return Math.round(saved);
    } catch {
      // Ignore storage failures
    }
    return 360;
  });
  const [assistantEdit, setAssistantEdit] = useState<{ text: string }>();
  const assistantDraftSyncRef = useRef<Promise<boolean> | null>(null);
  const assistantDraftSyncedTextRef = useRef<string | undefined>(undefined);
  const [assistantExpanded, setAssistantExpanded] = useState(false);
  const [assistantComposerProblem, setAssistantComposerProblem] = useState("");
  const [assistantSubmission, setAssistantSubmission] = useState<OptimisticAssistantSubmission>();
  const assistantSendingRef = useRef(false);
  const assistantSubmitting = Boolean(assistantSubmission);

  const assistantName = view.assistantName?.trim() || "助理";
  const assistantSidebar = useMemo(() => summarizeAssistantSidebar(view), [view]);
  const collaborationSources = useMemo(() => buildCollaborationSources(view), [view]);
  const assistantTranscript = useMemo(
    () =>
      view.assistant
        ? mapAssistantTranscript(view.assistant, view.targetKey, bridge.files, assistantSubmission)
        : { messages: [], waitingVariant: "none" as const },
    [view.assistant, view.targetKey, bridge.files, assistantSubmission],
  );

  const runCollaborationResult = useCallback(
    async (intent: CollaborationIntent): Promise<{ ok: boolean; next?: View }> => {
      try {
        const next = await bridge.local({
          ...intent,
          ...(view.targetKey ? { targetKey: view.targetKey } : {}),
        });
        receive(next);
        if (next.assistantError) {
          const handledInline =
            intent.kind === "assistant" &&
            (intent.action.kind === "send" || intent.action.kind === "retry") &&
            Boolean(next.assistant?.failed || next.assistant?.pending);
          if (!handledInline) {
            pushToast({ message: next.assistantError, tone: "danger" });
          }
          return { ok: false, next };
        }
        if (
          (intent.kind === "assistant" &&
            (intent.action.kind === "send" || intent.action.kind === "retry") &&
            next.assistant?.failed) ||
          (next.assistant?.pending && !next.assistant.busy)
        ) {
          return { ok: false, next };
        }
        const dispatch = intent.kind === "dispatch" ? next.assistant?.dispatch : undefined;
        const message = next.notice ?? (dispatch?.connected ? dispatch.notice : undefined);
        if (message) pushToast({ message });
        return { ok: true, next };
      } catch {
        pushToast({ message: "操作未确认，请刷新后重试。", tone: "danger" });
        return { ok: false };
      }
    },
    [bridge, pushToast, receive, view.targetKey],
  );

  const runCollaboration = useCallback(
    async (intent: CollaborationIntent): Promise<boolean> =>
      (await runCollaborationResult(intent)).ok,
    [runCollaborationResult],
  );

  const supportsBoard = view.assistant?.binding?.capabilities.includes("kanban") ?? true;
  const openKanbanView = useCallback(
    (uri?: string) => {
      if (!supportsBoard) return;
      flushDirtyDraft();
      if (view.activeDraftId)
        void run({ kind: "draftAction", action: "list", id: view.activeDraftId });
      setTaskDrawerOpen(false);
      setKanbanFocusUri(uri);
      setActiveSurface("kanban");
    },
    [supportsBoard, flushDirtyDraft, run, view.activeDraftId],
  );
  useEffect(() => {
    if (!supportsBoard) {
      if (activeSurface === "kanban") setActiveSurface("assistant");
      if (assistantDrawerTab === "kanban") setAssistantDrawerTab("overview");
    }
  }, [supportsBoard, activeSurface, assistantDrawerTab]);

  const openKanbanGuarded = useCallback(
    (uri?: string) => {
      if (!assistantSidebar.paired) {
        pushToast({ message: `请先连接 Hub 以使用任务看板与${assistantName}。`, tone: "danger" });
        return;
      }
      openKanbanView(uri);
    },
    [assistantName, assistantSidebar.paired, openKanbanView, pushToast],
  );

  const runTaskAction = useCallback(
    async (action: Extract<CollaborationIntent, { kind: "task" }>["action"]) => {
      return runCollaboration({ kind: "task", action });
    },
    [runCollaboration],
  );

  const openAssistantView = useCallback(() => {
    flushDirtyDraft();
    if (view.activeDraftId)
      void run({ kind: "draftAction", action: "list", id: view.activeDraftId });
    setActiveSurface("assistant");
  }, [flushDirtyDraft, run, view.activeDraftId]);

  const openSessionRoute = useCallback(
    (targetMachineId: string, targetProjectId: string, targetSessionId: string) => {
      flushDirtyDraft();
      void followDesktopRoute(
        view,
        {
          kind: "session",
          machineId: targetMachineId,
          projectId: targetProjectId,
          sessionId: targetSessionId,
        },
        { blocked: false, run: runWithView },
      ).then((res) => {
        if (!res.ok) {
          pushToast({ message: res.message, tone: "danger" });
          return;
        }
        setActiveSurface("coding");
      });
    },
    [flushDirtyDraft, pushToast, runWithView, view],
  );

  const openCollaborationSource = useCallback(
    (uri: string) => {
      const source = resolveCollaborationSource(collaborationSources, uri);
      if (!source) {
        pushToast({ message: "来源已失效或尚未同步，请刷新后重试。", tone: "danger" });
        return;
      }
      if (source.route.kind === "kanban") {
        openKanbanView(source.route.uri);
        return;
      }
      flushDirtyDraft();
      void followDesktopRoute(view, source.route, {
        blocked: false,
        run: runWithView,
      }).then((res) => {
        if (!res.ok) {
          pushToast({ message: res.message, tone: "danger" });
          return;
        }
        setActiveSurface("coding");
      });
    },
    [collaborationSources, flushDirtyDraft, openKanbanView, pushToast, runWithView, view],
  );

  const resolveSourceLabel = useCallback(
    (uri: string) => resolveCollaborationSource(collaborationSources, uri)?.title,
    [collaborationSources],
  );
  const draftTarget = JSON.stringify([
    view.targetKey,
    location.machineId,
    projectId,
    path,
    view.activeDraftId,
  ]);
  const workspaceChoice: DraftWorkspaceChoice =
    workspaceSelection?.target === draftTarget
      ? workspaceSelection.choice
      : workspaceChoiceFromDraft(
          !sessionId && view.composer?.projectId === projectId && !view.composer?.sessionId
            ? view.composer
            : undefined,
        );
  const selectedExistingWorktree =
    !sessionId && workspaceChoice.kind === "existing"
      ? options?.worktrees.find((w) => w.id === workspaceChoice.worktreeId)
      : undefined;
  const draftResolvedPath = view.draftWorkspace?.cwd ?? selectedExistingWorktree?.path ?? path;
  const effectivePath = sessionId ? path : draftResolvedPath;
  const checkouts = options?.projectId === projectId ? (options.checkouts ?? []) : [];
  const checkout = checkouts.find((c) => c.path === effectivePath);
  const effectiveIsWorktree = sessionId
    ? Boolean(
        options?.isLinkedWorktree ||
          view.session?.worktreeId ||
          (checkout && checkout.path !== options?.path),
      )
    : !!options?.isLinkedWorktree || workspaceChoice.kind !== "main";
  const branch = sessionId
    ? (checkout?.branch ??
      (effectiveIsWorktree
        ? options?.checkouts
          ? "未知分支"
          : view.session?.branch
        : (options?.currentBranch ?? view.session?.branch)))
    : workspaceChoice.kind === "existing"
      ? selectedExistingWorktree
        ? (checkout?.branch ?? (options?.checkouts ? "未知分支" : selectedExistingWorktree.branch))
        : "工作目录不可用"
      : workspaceChoice.kind === "new"
        ? workspaceChoice.branch?.trim() || workspaceChoice.baseBranch || options?.currentBranch
        : options?.currentBranch;

  const updateDraftWorkspace = async (nextChoice: DraftWorkspaceChoice) => {
    if (
      view.draftWorkspace &&
      view.activeDraftId &&
      !(await run({ kind: "draftAction", action: "reset", id: view.activeDraftId }))
    )
      return;
    dirtyDraftRef.current = null;
    setWorkspaceSelection({ target: draftTarget, choice: nextChoice });
    const patch = workspaceChoiceToPatch(nextChoice);
    const nextDraft: Draft = {
      ...draft,
      worktreeId: patch.worktreeId,
      createWorktree: patch.createWorktree,
    };
    update(nextDraft);
    if (projectId && !sessionId) {
      saveDraftQuiet({
        kind: "draft",
        projectId,
        prompt: nextDraft.prompt,
        runtimeMode: resolvedDraftRuntimeMode,
        ...(nextDraft.pastedTexts?.length ? { pastedTexts: nextDraft.pastedTexts } : {}),
        ...(nextDraft.harnessId ? { harnessId: nextDraft.harnessId } : {}),
        ...(nextDraft.model ? { model: nextDraft.model } : {}),
        ...(nextDraft.contextWindow ? { contextWindow: nextDraft.contextWindow } : {}),
        fastMode: !!nextDraft.fastMode,
        ...(nextDraft.thinkingLevel ? { thinkingLevel: nextDraft.thinkingLevel } : {}),
        ...(nextDraft.worktreeId ? { worktreeId: nextDraft.worktreeId } : {}),
        ...(nextDraft.createWorktree ? { createWorktree: nextDraft.createWorktree } : {}),
      });
    }
  };

  const activeBranches =
    options?.projectId === projectId
      ? [
          ...checkouts.map((c) => c.branch),
          ...(options.localBranches ?? []),
          ...(options.branches ?? []),
        ]
      : [];

  const isCatalogPending = Boolean(
    !sessionId && view.connected && view.catalogStatus === "loading" && !view.harnesses.length,
  );
  const isBranchLoading = Boolean(
    !sessionId &&
      options?.projectId !== projectId &&
      (view.workspaceOptionsStatus === "loading" ||
        (Boolean(projectId) && view.connected && view.workspaceOptionsStatus !== "error")),
  );
  const isBranchError = Boolean(
    !sessionId &&
      Boolean(projectId) &&
      options?.projectId !== projectId &&
      view.workspaceOptionsStatus === "error",
  );

  const branchControl =
    options?.git && options.projectId === projectId && branch ? (
      <BranchSwitcher
        branch={branch}
        branches={activeBranches}
        isWorktree={effectiveIsWorktree}
        checkouts={checkouts}
        rootPath={options.isLinkedWorktree ? "" : options.path}
        inSession={!!sessionId}
        side={sessionId ? "top" : "bottom"}
        busy={busy}
        disabled={blocked || !!strategy?.settled}
        onRefresh={() => refreshWorkspaceOptionsQuiet(projectId)}
        onSelectBranch={(name) => {
          const destination = checkouts.find((c) => c.branch === name);
          if (destination && (sessionId || destination.path !== options.path)) {
            flushDirtyDraft();
            void runWithView({ kind: "chooseTree", branch: name, path: destination.path }).then(
              (next) => {
                if (!next || next.error) return;
                setWorkspaceSelection(undefined);
                update((prev) => ({
                  ...prev,
                  worktreeId: next.composer?.worktreeId,
                  createWorktree: undefined,
                }));
              },
            );
            return;
          }
          if (sessionId) {
            void run({ kind: "checkoutBranch", projectId, sessionId, branch: name });
            return;
          }
          if (name === options.currentBranch) {
            updateDraftWorkspace({ kind: "main" });
            return;
          }
          const matchingWt = !options.checkouts && options.worktrees.find((w) => w.branch === name);
          if (matchingWt) {
            updateDraftWorkspace({ kind: "existing", worktreeId: matchingWt.id });
          } else {
            updateDraftWorkspace({
              kind: "new",
              createBranch: false,
              branch: name,
              runSetupCommand: true,
            });
          }
        }}
        onCreateBranch={
          !sessionId
            ? (name) => {
                updateDraftWorkspace({
                  kind: "new",
                  createBranch: true,
                  branch: name,
                  baseBranch: options.currentBranch,
                  runSetupCommand: true,
                });
              }
            : undefined
        }
      />
    ) : isBranchLoading ? (
      <span
        className="envTag branchPicker isLoading"
        role="status"
        aria-live="polite"
        data-branch-loading="true"
        aria-label="加载分支中"
      >
        <span className="harnessProbeSpin" aria-hidden="true">
          <Icon name="rotate-cw" size="xs" />
        </span>
        <span>加载分支中…</span>
      </span>
    ) : isBranchError ? (
      <button
        type="button"
        className="envTag branchPicker isError"
        data-branch-error="true"
        disabled={blocked}
        aria-label="分支加载失败，点击重试"
        onClick={() => refreshWorkspaceOptionsQuiet(projectId)}
      >
        <Icon name="circle-alert" size="sm" motion="parent" />
        <span>分支加载失败 · 重试</span>
      </button>
    ) : null;

  // Reset only session-local state before rendering a new target. The shell,
  // navigation history and preferences must survive the switch.
  if (previousComposer.composerKey !== composerKey) {
    const next = initialDraft();
    // Before a draft has an identity, choosing a target or connecting to it
    // must not discard text typed in the same composer.
    if (
      previousComposer.transientDraft &&
      transientDraft &&
      !next.prompt &&
      !view.pending &&
      !view.failed
    ) {
      next.prompt = draft.prompt;
      if (draft.pastedTexts?.length) next.pastedTexts = draft.pastedTexts;
    }
    dirtyDraftRef.current = null;
    setPreviousComposer({ composerKey, transientDraft });
    update(next);
    setSelection({
      selectionStart: next.prompt.length,
      selectionEnd: next.prompt.length,
      expanded: false,
    });
    setDeferred(false);
    setWorkspaceSelection(undefined);
  }

  const hydratedScopeRef = useRef<string>(
    projectId ? JSON.stringify([view.targetKey, projectId, sessionId]) : "",
  );
  // Hydrate persisted draft once when a scope first gains a projectId after boot;
  // explicit restore actions (editFailed / returnToDraft) hydrate via restoreComposerDraft.
  useEffect(() => {
    if (!projectId) return;
    const scopeKey = JSON.stringify([view.targetKey, projectId, sessionId]);
    if (hydratedScopeRef.current === scopeKey) return;
    hydratedScopeRef.current = scopeKey;
    if (dirtyDraftRef.current || view.pending || submitting) return;
    if (view.composer?.projectId === projectId && view.composer?.sessionId === sessionId) {
      const savedPrompt = view.composer.prompt;
      update((prev) =>
        prev.prompt === "" && savedPrompt ? { ...prev, prompt: savedPrompt } : prev,
      );
    }
  }, [view.targetKey, view.composer, view.pending, projectId, sessionId, submitting]);

  const restoreComposerDraft = useCallback(
    async (intent: Extract<Intent, { kind: "editFailed" | "returnToDraft" }>) => {
      const { ok, last } = await runResult(intent);
      if (
        ok &&
        last?.composer &&
        last.composer.projectId === projectId &&
        last.composer.sessionId === sessionId
      ) {
        const saved = last.composer;
        if (draftTimerRef.current !== undefined) {
          clearTimeout(draftTimerRef.current);
          draftTimerRef.current = undefined;
        }
        dirtyDraftRef.current = null;
        update((prev) => ({
          ...prev,
          prompt: saved.prompt,
          pastedTexts: saved.pastedTexts?.length ? [...saved.pastedTexts] : undefined,
        }));
        setSelection({
          selectionStart: saved.prompt.length,
          selectionEnd: saved.prompt.length,
          expanded: false,
        });
        requestAnimationFrame(focusComposerEnd);
      }
      return ok;
    },
    [projectId, runResult, sessionId],
  );

  const catalogReady = view.harnesses.some((h) => h.id === activeHarnessId && h.enabled !== false);
  const skillWorktree =
    !sessionId && workspaceChoice.kind === "existing" ? workspaceChoice.worktreeId : undefined;
  const targetKey = view.targetKey ?? "";
  const skillTarget = useMemo(
    () => ({
      targetKey,
      projectId,
      ...(sessionId ? { sessionId } : {}),
      ...(skillWorktree ? { worktreeId: skillWorktree } : {}),
      harnessId: activeHarnessId,
      kind: "catalog" as const,
      query: "",
    }),
    [targetKey, projectId, sessionId, skillWorktree, activeHarnessId],
  );
  const skillCatalog = useSkillCatalog(
    complete,
    skillTarget,
    effectivePath,
    Boolean(
      view.connected &&
        targetKey &&
        projectId &&
        catalogReady &&
        (sessionId ? view.detail === "ready" : view.composer?.worktreeId === skillWorktree),
    ),
  );
  const skillLabels = skillCatalog.labels;

  const prompt = submitting || view.pending ? "" : draft.prompt;
  const target = { projectId, ...(sessionId ? { sessionId } : {}) };
  const [stoppingTurnId, setStoppingTurnId] = useState<string | null>(null);
  const watchedTurnIdsRef = useRef(new Set<string>());
  const latestUserRowId = [...view.rows].reverse().find((r) => r.kind === "user")?.id;
  if ((view.turnActive || view.pending) && latestUserRowId) {
    watchedTurnIdsRef.current.add(latestUserRowId);
  }
  useEffect(() => {
    if (!view.turnActive && stoppingTurnId !== null) {
      setStoppingTurnId(null);
    }
  }, [view.turnActive, stoppingTurnId]);

  const files = useMemo(() => view.composer?.attachments ?? [], [view.composer?.attachments]);
  const pastedTexts = draft.pastedTexts ?? [];
  const { pending: pendingPastes, paste: pasteFiles } = useInlinePaste(composerKey);
  const syncedAttachmentsRef = useRef<{ scope: string; ids: Set<string> }>({
    scope: composerKey,
    ids: new Set(),
  });
  const lastServerPromptRef = useRef<{ scope: string; prompt: string }>({
    scope: composerKey,
    prompt:
      view.composer?.projectId === projectId && view.composer?.sessionId === sessionId
        ? view.composer.prompt
        : "",
  });

  const serverDraftPrompt =
    view.composer?.projectId === projectId && view.composer?.sessionId === sessionId
      ? view.composer.prompt
      : "";

  // A Finder paste can publish both path tokens and attachment refs in one view.
  // Consume the whole group before either fallback appends it to the draft.
  useEffect(() => {
    if (pendingPastes) return;
    const previous = lastServerPromptRef.current;
    lastServerPromptRef.current = { scope: composerKey, prompt: serverDraftPrompt };
    const prevTokens = new Set(extractPathLinkTokens(previous.prompt));
    const paths =
      previous.scope === composerKey && previous.prompt !== serverDraftPrompt
        ? extractPathLinkTokens(serverDraftPrompt).filter((token) => !prevTokens.has(token))
        : [];
    if (syncedAttachmentsRef.current.scope !== composerKey) {
      syncedAttachmentsRef.current = { scope: composerKey, ids: new Set() };
    }
    const prevIds = syncedAttachmentsRef.current.ids;
    const currentIds = new Set(files.map((f) => f.id));
    const added = files.filter((f) => !prevIds.has(f.id));
    const removed = Array.from(prevIds).filter((id) => !currentIds.has(id));
    syncedAttachmentsRef.current = { scope: composerKey, ids: currentIds };
    if (submitting || view.pending || (!added.length && !removed.length && !paths.length)) return;
    update((curr) => {
      let nextPrompt = curr.prompt;
      let appended = false;
      for (const token of paths) {
        if (nextPrompt.includes(token)) continue;
        const separator = nextPrompt && !/\s$/.test(nextPrompt) ? " " : "";
        nextPrompt += `${separator}${token} `;
        appended = true;
      }
      for (const id of removed) {
        nextPrompt = stripInlineAttachmentToken(nextPrompt, id);
      }
      for (const att of added) {
        const alreadyRepresented =
          nextPrompt.includes(`(#att-${att.id})`) ||
          (att.inlineToken
            ? nextPrompt.includes(att.inlineToken) || serverDraftPrompt.includes(att.inlineToken)
            : hasRealPathTokenForFile(nextPrompt, att.filename) ||
              hasRealPathTokenForFile(serverDraftPrompt, att.filename));
        if (!alreadyRepresented) {
          const sepStr = nextPrompt.length > 0 && !/\s$/.test(nextPrompt) ? " " : "";
          nextPrompt = `${nextPrompt}${sepStr}${formatInlineAttachmentToken(att.id, att.filename)} `;
          appended = true;
        }
      }
      if (nextPrompt === curr.prompt) return curr;
      if (appended) requestAnimationFrame(focusComposerEnd);
      return { ...curr, prompt: nextPrompt };
    });
  }, [composerKey, files, serverDraftPrompt, submitting, view.pending, pendingPastes]);

  const messageReferences = view.composer?.references ?? [];
  const inlineReferenceSeqs = useMemo(() => extractInlineQuoteSeqs(prompt), [prompt]);
  const allReferenceSeqs = useMemo(
    () => Array.from(new Set([...inlineReferenceSeqs, ...messageReferences.map((r) => r.seq)])),
    [inlineReferenceSeqs, messageReferences],
  );
  const uploadItems = [
    ...files,
    ...pastedTexts.map((_, index) => ({
      id: pasteUploadId(index),
      filename: "粘贴的文本-" + (index + 1) + ".txt",
    })),
  ];
  const waitingFiles = uploadItems.filter(
    (file) =>
      view.attachmentUploads?.[file.id] === "uploading" ||
      (isPasteUpload(file.id) &&
        view.attachmentUploads &&
        view.attachmentUploads[file.id] === undefined),
  );
  const failedFiles = uploadItems.filter((file) => view.attachmentUploads?.[file.id] === "failed");
  const pendingUploadCount = waitingFiles.length + (view.importingAttachments ?? 0);
  const staging = pendingPastes > 0 || (view.importingAttachments ?? 0) > 0;
  const uploadsBlocked =
    staging || (view.connected && (pendingUploadCount > 0 || failedFiles.length > 0));
  const selected = {
    ...(files.length ? { attachmentIds: files.map((file) => file.id) } : {}),
    ...(pastedTexts.length ? { pastedTexts } : {}),
  };
  const selectedFollowup = {
    ...selected,
    ...(sessionId && allReferenceSeqs.length ? { referenceSeqs: allReferenceSeqs } : {}),
  };
  const isStopping = Boolean(stoppingTurnId && view.stopTarget?.turnId === stoppingTurnId);
  const canSteer = Boolean(
    view.turnActive && (view.strategy?.capabilities?.steerTurn ?? activeHarnessId === "codex"),
  );

  const orderedHarnesses = useOrderedHarnesses(view.harnesses);
  const modelCatalog = useMemo<ModelCatalogEntry[]>(() => {
    const entries: ModelCatalogEntry[] = [];
    for (const h of orderedHarnesses) {
      if (HIDDEN_HARNESS_IDS.has(h.id) || h.unavailable || !h.models.length) continue;
      const hidden = new Set(h.hiddenModels ?? []);
      const visible = h.models.filter(
        (m) => !hidden.has(m.id) || (h.id === activeHarnessId && m.id === model?.id),
      );
      for (const m of visible) {
        entries.push({
          id: m.id,
          name: m.name,
          harness: h.name,
          harnessId: h.id,
        });
      }
    }
    return entries;
  }, [model?.id, activeHarnessId, orderedHarnesses]);

  const draftWindows = useRef(new Map<string, string>());
  const windowKey = (harness: string | undefined, id: string) =>
    JSON.stringify([location.machineId, projectId, view.activeDraftId, harness, id]);

  function changeDraftSettings(patch: Partial<Draft>) {
    update((previous) => {
      const next = { ...previous, ...patch };
      scheduleDraftPersist(next);
      return next;
    });
  }
  const picker: ModelPickerProps = {
    sessionKind: "coding",
    tool: activeToolName,
    model: model?.id ?? (isCatalogPending ? "加载智能体中…" : "暂无模型"),
    effort,
    disabled: disabled || isCatalogPending || !modelCatalog.length,
    ...(model?.contextWindows &&
    !tool?.unavailable &&
    (!sessionId || model.id === (strategy?.model ?? tool?.defaultModel))
      ? {
          contextWindows: model.contextWindows,
          contextWindow:
            (sessionId
              ? strategy?.contextWindow
              : (draft.contextWindow ?? model.preferredContextWindow)) ?? "default",
          defaultEffort: model.defaultThinkingLevel,
          onChangeContextWindow: (contextWindow: string) => {
            if (!sessionId) return changeDraftSettings({ contextWindow });
            if (view.turnActive) setDeferred(true);
            void run({ kind: "strategy", projectId, sessionId, contextWindow });
          },
        }
      : {}),
    ...(supportsFastMode ? { fastMode } : {}),
    deferred: deferred && !!view.turnActive,
    catalog: modelCatalog,
    levels: levels.map((l) => ({ value: l.value, label: thinkingLevelName(l.value, l.label) })),
    onChangeFastMode: (enabled) => {
      if (sessionId) {
        if (view.turnActive) setDeferred(true);
        void run({ kind: "strategy", projectId, sessionId, fastMode: enabled });
      } else {
        changeDraftSettings({ fastMode: enabled });
      }
    },
    onChangeModel: (nextModel, pickedHarnessId) => {
      if (sessionId && pickedHarnessId && pickedHarnessId !== activeHarnessId) {
        setHandoffModal({
          sessionId,
          targetHarnessId: pickedHarnessId as HarnessId,
          modelId: nextModel,
        });
        return;
      }
      const keepFastMode =
        fastMode && !!tool?.models.find((m) => m.id === nextModel)?.supportsFastMode;
      if (sessionId) {
        if (view.turnActive) setDeferred(true);
        void run({
          kind: "strategy",
          projectId,
          sessionId,
          model: nextModel,
          ...(!keepFastMode && fastMode ? { fastMode: false } : {}),
        });
      } else {
        if (model && draft.contextWindow)
          draftWindows.current.set(windowKey(activeHarnessId, model.id), draft.contextWindow);
        const nextHarness = pickedHarnessId ?? draft.harnessId ?? activeHarnessId;
        if (pickedHarnessId) {
          setDefaultHarnessId(pickedHarnessId);
          writeStoredDefaultHarness(pickedHarnessId);
        }
        const nextTool = view.harnesses.find((h) => h.id === nextHarness);
        const nextMode = resolveRuntimeModeForHarness(
          draft.runtimeMode ?? permission,
          view.maxRuntimeMode,
          {
            harnessId: nextHarness,
            supportedRuntimeModes: nextTool?.capabilities?.supportedRuntimeModes,
            canSwitchRuntimeMode: nextTool?.capabilities?.canSwitchRuntimeMode,
          },
        ).mode;
        changeDraftSettings({
          harnessId: nextHarness,
          ...(nextMode ? { runtimeMode: nextMode } : {}),
          model: nextModel,
          contextWindow:
            draftWindows.current.get(windowKey(nextHarness, nextModel)) ??
            nextTool?.models.find((m) => m.id === nextModel)?.preferredContextWindow,
          fastMode: nextHarness === activeHarnessId && keepFastMode,
          thinkingLevel: undefined,
        });
      }
    },
    onChangeEffort: (thinkingLevel) => {
      if (sessionId) {
        if (view.turnActive) setDeferred(true);
        void run({ kind: "strategy", projectId, sessionId, thinkingLevel });
      } else {
        changeDraftSettings({ thinkingLevel });
      }
    },
  };
  const showPendingReceiptBanner = Boolean(view.unsentId);
  const isSendingPending = Boolean(
    submitting || (view.pending && !view.unsentId) || view.rows.at(-1)?.id.startsWith("confirmed:"),
  );
  const isStartingNewSession = !sessionId && isSendingPending;
  const isResumingUnloadedSession = Boolean(
    sessionId &&
      view.session?.harnessLoaded === false &&
      !submission?.steered &&
      (isSendingPending || view.turnActive),
  );
  const isStartingHarness = isStartingNewSession || isResumingUnloadedSession;
  const startingLabel = isStartingHarness
    ? formatStartingHarnessLabel(tool?.name ?? displayNameForTool(activeHarnessId))
    : undefined;

  // Bridge the gap until the persisted pending row (or its receipt) arrives, including mid-turn Steer.
  const preview =
    submitting && !view.pending && !view.failed && latestUserRowId === submission.lastUserId
      ? submission.row
      : undefined;
  const optimisticSteerRowId = preview && submission?.steered ? preview.id : undefined;
  const codingTurns = useMemo(
    () =>
      turns(preview ? { ...view, rows: [...view.rows, preview] } : view, skillLabels, {
        files: bridge.files,
        watchedTurnIds: watchedTurnIdsRef.current,
        isStopping,
        startingLabel,
        returnUnconfirmed: (pendingId) =>
          void restoreComposerDraft({ kind: "returnToDraft", projectId, pendingId }),
        checkReceipt: (pendingId) => void run({ kind: "refresh", pendingId }),
        isSendingPending,
        optimisticSteerRowId,
        busy,
      }),
    [
      view,
      preview,
      skillLabels,
      bridge.files,
      isStopping,
      startingLabel,
      isSendingPending,
      run,
      projectId,
      restoreComposerDraft,
      optimisticSteerRowId,
      busy,
    ],
  );
  const workspace: Workspace = {
    ...selection,
    draft: prompt,
    attachments: (submitting || view.pending ? [] : files).map((file) => ({
      id: file.id,
      name: file.filename,
      kind: isImageMimeOrName(undefined, file.filename) ? "image" : "file",
    })),
    references: [],
    width: 480,
    open: false,
    view: "文件",
    located: false,
    locatedPath: "",
    locatedLine: 0,
    messages: [],
    pending: !!view.turnActive,
    model: model?.id ?? "",
    effort: draft.thinkingLevel ?? "",
    codingTurns,
    assistantMessages: assistantTranscript.messages.map((message) => {
      const op = view.assistant?.pending;
      return op &&
        !op.waiting &&
        (message.id === op.clientActionId || message.id === `msg:pending:${op.clientActionId}`)
        ? {
            ...message,
            returnUnconfirmed: view.assistant?.checked
              ? () =>
                  void handleAssistantAction({
                    kind: "editFailed",
                    id: op.clientActionId,
                    confirmUnknown: true,
                  })
              : undefined,
            checkReceipt: () =>
              void runCollaboration({
                kind: "assistant",
                action: { kind: "reconcile", id: op.clientActionId },
              }),
          }
        : message;
    }),
    assistantWaiting: assistantTranscript.waitingVariant,
    usage: {
      ...composerUsage(view.tokenUsage, view.strategy?.harnessId),
      generationSpeed: view.generationSpeed,
    },
    workbench: blankWorkbench(current.id, path),
  };

  const canWaitForConnection =
    !view.connected &&
    !staging &&
    Boolean(
      sessionId ||
        (projectId &&
          model &&
          tool &&
          !tool.unavailable &&
          !draftPermissionBlockedReason &&
          !toolsBlocked &&
          !uploadsBlocked &&
          !isCatalogPending &&
          !workspaceChoiceToPatch(workspaceChoice).createWorktree),
    );
  async function send() {
    if (sendingRef.current || isLocked()) return;
    if (view.turnActive && !canSteer) {
      pushToast({ message: "暂时无法补充消息，请等本次回复结束后再发送。" });
      return;
    }
    if (!sessionId && draftPermissionBlockedReason) {
      pushToast({ message: draftPermissionBlockedReason, tone: "danger" });
      return;
    }
    const hasDraftPayload =
      Boolean(prompt.trim()) ||
      files.length > 0 ||
      pastedTexts.length > 0 ||
      (Boolean(sessionId) && messageReferences.length > 0);
    if (
      (!canWaitForConnection &&
        (toolsBlocked ||
          uploadsBlocked ||
          (sessionId && view.detail !== "ready") ||
          !view.connected ||
          !model ||
          !tool ||
          tool.unavailable)) ||
      disabled ||
      !projectId ||
      !hasDraftPayload
    )
      return;
    sendingRef.current = true;
    try {
      if (draftTimerRef.current !== undefined) {
        clearTimeout(draftTimerRef.current);
        draftTimerRef.current = undefined;
      }
      dirtyDraftRef.current = null;
      invalidateDraftPersist();
      let outboundPrompt = stripInternalComposerTokens(prompt);
      // Bind only the exact chip produced by a Finder import. Keep the path
      // as a Markdown title so the agent still sees the original workspace link.
      for (const file of files) {
        const token = file.inlineToken;
        if (!token || !outboundPrompt.includes(token)) continue;
        const path = token.slice(token.indexOf("](") + 2, -1);
        const encoded = encodeURI(path).replaceAll(")", "%29");
        const link = formatInlineAttachmentToken(file.id, file.filename).slice(0, -1);
        outboundPrompt = outboundPrompt.replace(token, () => `${link} "path:${encoded}")`);
      }
      const first = {
        projectId,
        harnessId: tool?.id ?? "",
        model: model?.id ?? "",
        prompt: outboundPrompt,
      };
      const worktreePatch = workspaceChoiceToPatch(workspaceChoice);
      const cleared = { ...draft, prompt: "", pastedTexts: undefined };
      update(cleared);
      setSelection({ selectionStart: 0, selectionEnd: 0, expanded: false });
      const isSteerSend = Boolean(sessionId && view.turnActive);
      setSubmission({
        scope: composerKey,
        lastUserId: latestUserRowId,
        steered: isSteerSend,
        row: {
          id: "pending",
          kind: "user",
          text: outboundPrompt,
          timestamp: Date.now(),
          attachments: uploadItems.map(({ id, filename }) => ({ id, filename })),
        },
      });
      const { ok, last, ignored } = sessionId
        ? await runResult({
            kind: "prompt",
            sessionId,
            prompt: outboundPrompt,
            ...selectedFollowup,
            ...(view.turnActive ? { deliveryMode: "steer" as const } : {}),
          })
        : await runResult(
            {
              kind: "draft",
              ...first,
              runtimeMode: resolvedDraftRuntimeMode,
              ...worktreePatch,
              ...(pastedTexts.length ? { pastedTexts } : {}),
              ...(draft.contextWindow ? { contextWindow: draft.contextWindow } : {}),
              ...(fastMode ? { fastMode: true } : {}),
              ...(draft.thinkingLevel ? { thinkingLevel: draft.thinkingLevel } : {}),
            },
            { kind: "send", ...first, ...selected },
          );
      setSubmission(undefined);
      // Never auto-refill composer when a duplicate trigger was ignored or when
      // the failed/pending message is retained in the timeline.
      if (!ok && !ignored && !last?.failed && !last?.pending) {
        update((curr) => (curr === cleared ? draft : curr));
      }
    } finally {
      sendingRef.current = false;
    }
  }

  const handleComposerPaste: PasteHandler = (event, reserve) => {
    const data = event.clipboardData;
    if (
      data.files?.length ||
      data.types.includes("image/png") ||
      data.getData("text/uri-list")?.startsWith("file:")
    ) {
      event.preventDefault();
      if (!busy)
        void pasteFiles(reserve, files, async () => {
          const next = await runWithView({ kind: "pasteAttachment", ...target });
          return next?.composer?.attachments;
        });
      return;
    }
    const text = data.getData("text/plain");
    const size = pasteSize(text);
    if (size <= pasteThreshold) return;
    event.preventDefault();
    {
      const nextIndex = pastedTexts.length + 1;
      const pasteToken = formatInlinePasteToken(nextIndex);
      const sepStr = prompt.length > 0 && !/\s$/.test(prompt) ? " " : "";
      const nextPrompt = `${prompt}${sepStr}${pasteToken} `;
      const nextDraft: Draft = {
        ...draft,
        prompt: nextPrompt,
        pastedTexts: [...pastedTexts, text],
      };
      update(nextDraft);
      scheduleDraftPersist(nextDraft);
      requestAnimationFrame(focusComposerEnd);
    }
  };

  const handleQuoteReference = (refStr: string, snippet?: string) => {
    const formatted = snippet ? `引用 ${refStr}\n\`\`\`\n${snippet.trimEnd()}\n\`\`\`` : refStr;
    const nextPrompt = prompt.trim() ? `${prompt}\n\n${formatted}\n` : `${formatted}\n`;
    const nextDraft: Draft = { ...draft, prompt: nextPrompt };
    update(nextDraft);
    scheduleDraftPersist(nextDraft);
    setSelection({
      selectionStart: nextPrompt.length,
      selectionEnd: nextPrompt.length,
      expanded: true,
    });
  };

  // --- Live Coding Workbench (M5 / #141): per-scope layout persistence, files, diff, multi-terminal ---
  const [designModalOpen, setDesignModalOpen] = useState(false);
  const workbenchScope = view.workbench?.scope;
  const workspaceId = sessionId ?? view.draftWorkspace?.sessionId;
  const workbenchTarget = useMemo(
    () =>
      view.targetKey && workspaceId && workbenchScope
        ? { targetKey: view.targetKey, sessionId: workspaceId, scope: workbenchScope }
        : undefined,
    [view.targetKey, workspaceId, workbenchScope],
  );
  const [layoutOverride, setLayoutOverride] = useState<{
    scope: string;
    layout: WorkspaceLayout;
  } | null>(null);
  const [transientByScope, setTransientByScope] = useState<Record<string, LiveWorkbenchTransient>>(
    {},
  );
  const layoutTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pendingLayoutRef = useRef<{
    targetKey: string;
    scope: string;
    layout: WorkspaceLayout;
  } | null>(null);
  const prevTerminalIdsRef = useRef<{ scope: string; ids: string[] }>({ scope: "", ids: [] });

  const flushPendingLayout = useCallback(() => {
    if (layoutTimerRef.current !== undefined) {
      clearTimeout(layoutTimerRef.current);
      layoutTimerRef.current = undefined;
    }
    const pending = pendingLayoutRef.current;
    pendingLayoutRef.current = null;
    if (!pending) return;
    void bridge
      .local({
        kind: "layout",
        targetKey: pending.targetKey,
        scope: pending.scope,
        layout: pending.layout,
      })
      .catch(() => {});
  }, [bridge]);

  useEffect(() => {
    return () => flushPendingLayout();
  }, [flushPendingLayout]);

  // Clear local optimistic override only when switching to a different session scope
  // (flushing prior scope layout first). Keeping the current scope override prevents
  // unrelated bridge.listen updates from reverting in-flight/throttled layout changes.
  useEffect(() => {
    flushPendingLayout();
    setLayoutOverride((prev) => (prev && prev.scope === workbenchScope ? prev : null));
  }, [workbenchScope, flushPendingLayout]);

  const readMetrics = useCallback(async () => {
    const res = await bridge.system?.({ kind: "metrics" });
    return res?.metrics;
  }, [bridge.system]);
  // A draft keeps its pane geometry across directory changes. Only tabs belong to the scope.
  const [draftPane, setDraftPane] = useState<{ id: string; right: WorkspaceLayout["right"] }>();
  const draftId = sessionId ? undefined : view.activeDraftId;
  const carriedPane = draftId && draftPane?.id === draftId ? draftPane.right : undefined;
  const storedLayout = view.workbench?.layout ?? defaultLayout();
  const rawLayout: WorkspaceLayout =
    workbenchScope && layoutOverride?.scope === workbenchScope
      ? layoutOverride.layout
      : carriedPane
        ? { ...storedLayout, right: carriedPane }
        : storedLayout;
  const rememberDraftPane = useCallback(
    (layout: WorkspaceLayout) => {
      if (draftId) setDraftPane({ id: draftId, right: layout.right });
    },
    [draftId],
  );
  useLayoutEffect(() => {
    if (draftId && workbenchTarget && !carriedPane) rememberDraftPane(storedLayout);
  }, [draftId, workbenchTarget, carriedPane, rememberDraftPane, storedLayout]);
  const retainedLayout = useMemo(
    () => pruneDeletedTabs(rawLayout, view.machineId, sessionId, view.deletedSessions),
    [rawLayout, view.machineId, sessionId, view.deletedSessions],
  );
  const effectiveLayout = useMemo(
    () => syncTerminalsIntoLayout(retainedLayout, view.terminals),
    [retainedLayout, view.terminals],
  );
  const currentTransient: LiveWorkbenchTransient = workbenchScope
    ? (transientByScope[workbenchScope] ?? createEmptyTransient())
    : createEmptyTransient();

  const displayedLayout = view.layoutPreview ?? effectiveLayout;
  const sides = useMemo(() => sideHistory(view), [view]);
  const resolvedTabs = useMemo(
    () => resolveLiveWorkbenchTabs(effectiveLayout, view.terminals, currentTransient, sides),
    [effectiveLayout, view.terminals, currentTransient, sides],
  );
  const side = useSideChat(
    view,
    sides,
    workbenchTarget && activeSurface === "coding" && effectiveLayout.right.mode !== "collapsed"
      ? sideDraftId(resolvedTabs.activeTabId)
      : undefined,
  );

  const persistLayout = useCallback(
    (next: WorkspaceLayout, throttle = false) => {
      if (!workbenchTarget) return;
      rememberDraftPane(next);
      setLayoutOverride({ scope: workbenchTarget.scope, layout: next });
      if (throttle) {
        pendingLayoutRef.current = {
          targetKey: workbenchTarget.targetKey,
          scope: workbenchTarget.scope,
          layout: next,
        };
        if (layoutTimerRef.current === undefined) {
          layoutTimerRef.current = setTimeout(flushPendingLayout, 150);
        }
        return;
      }
      pendingLayoutRef.current = null;
      if (layoutTimerRef.current !== undefined) {
        clearTimeout(layoutTimerRef.current);
        layoutTimerRef.current = undefined;
      }
      void bridge
        .local({
          kind: "layout",
          targetKey: workbenchTarget.targetKey,
          scope: workbenchTarget.scope,
          layout: next,
        })
        .catch(() => {});
    },
    [workbenchTarget, bridge, flushPendingLayout, rememberDraftPane],
  );

  useLayoutEffect(() => {
    if (retainedLayout !== rawLayout) persistLayout(retainedLayout);
  }, [retainedLayout, rawLayout, persistLayout]);

  const updateCurrentTransient = useCallback(
    (updater: (prev: LiveWorkbenchTransient) => LiveWorkbenchTransient) => {
      if (!workbenchScope) return;
      setTransientByScope((prev) => ({
        ...prev,
        [workbenchScope]: updater(prev[workbenchScope] ?? createEmptyTransient()),
      }));
    },
    [workbenchScope],
  );

  const applyTransition = useCallback(
    (transition: WorkbenchTransition, throttle = false) => {
      if (!workbenchScope) return;
      if (transition.layoutChanged) persistLayout(transition.layout, throttle);
      setTransientByScope((prev) => ({ ...prev, [workbenchScope]: transition.transient }));
      if (transition.closeTerminalId && workbenchTarget && bridge.terminal) {
        void bridge
          .terminal({ ...workbenchTarget, kind: "close", id: transition.closeTerminalId })
          .catch(() => {});
      }
      if (transition.selectTerminalId && workbenchTarget && bridge.terminal) {
        void bridge
          .terminal({ ...workbenchTarget, kind: "select", id: transition.selectTerminalId })
          .catch(() => {});
      }
    },
    [workbenchScope, workbenchTarget, bridge, persistLayout],
  );

  // Deletion may finish after a tab move, a new selection or a session change.
  const latestWorkbench = useRef({
    workbenchScope,
    effectiveLayout,
    currentTransient,
    applyTransition,
  });
  useLayoutEffect(() => {
    latestWorkbench.current = {
      workbenchScope,
      effectiveLayout,
      currentTransient,
      applyTransition,
    };
  });
  function closeDeletedSide(id: string, owner: string) {
    const latest = latestWorkbench.current;
    if (!sessionId || workbenchScope !== latest.workbenchScope) return;
    const layout = pruneDeletedTabs(latest.effectiveLayout, view.machineId, sessionId, [
      { sessionId: owner, draftId: id, parentSessionId: sessionId },
    ]);
    if (layout !== latest.effectiveLayout)
      latest.applyTransition({ layout, transient: latest.currentTransient, layoutChanged: true });
  }

  // Auto-open workbench and focus a brand-new PTY tab when created in the current session
  useEffect(() => {
    if (!workbenchScope) return;
    const ids = (view.terminals?.items ?? []).map((item) => item.id);
    const prev = prevTerminalIdsRef.current;
    prevTerminalIdsRef.current = { scope: workbenchScope, ids };
    if (prev.scope !== workbenchScope) return;
    const added = ids.find((id) => !prev.ids.includes(id));
    if (!added) return;
    const nextId = terminalTabId(added);
    const opened = setWorkbenchOpen(syncTerminalsIntoLayout(effectiveLayout, view.terminals), true);
    const pinned = opened.pinned.includes(nextId) ? opened.pinned : [...opened.pinned, nextId];
    persistLayout({ ...opened, pinned, selected: nextId }, false);
    updateCurrentTransient((t) => ({ ...t, ephemeralSelectedId: null }));
  }, [workbenchScope, view.terminals, effectiveLayout, persistLayout, updateCurrentTransient]);

  const openLiveFile = useCallback(
    (loc: FileLocation, opts?: { pin?: boolean }) => {
      if (!workbenchTarget) return;
      applyTransition(openFileLocation(effectiveLayout, currentTransient, loc, opts));
    },
    [workbenchTarget, effectiveLayout, currentTransient, applyTransition],
  );

  const openLiveBlankFiles = useCallback(() => {
    if (!workbenchTarget) return;
    applyTransition(openBlankFiles(effectiveLayout, currentTransient));
  }, [workbenchTarget, effectiveLayout, currentTransient, applyTransition]);

  const openLiveDiff = useCallback(() => {
    if (!workbenchTarget) return;
    applyTransition(openDiffReview(effectiveLayout, currentTransient));
  }, [workbenchTarget, effectiveLayout, currentTransient, applyTransition]);

  const openLiveHtml = useCallback(
    (payload: HtmlPreview) => {
      if (!workbenchTarget) return;
      applyTransition(openHtmlPreviewTab(effectiveLayout, currentTransient, payload));
    },
    [workbenchTarget, effectiveLayout, currentTransient, applyTransition],
  );

  const mediaTarget =
    activeSurface === "assistant"
      ? view.targetKey && view.assistant?.sessionId
        ? { targetKey: view.targetKey, sessionId: view.assistant.sessionId, scope: "assistant" }
        : undefined
      : workbenchTarget;
  const mediaScope =
    mediaTarget &&
    JSON.stringify([mediaTarget.targetKey, mediaTarget.scope, mediaTarget.sessionId]);
  const [webMedia, setWebMedia] = useState<{ path: string; scope: string }>();
  useEffect(() => {
    if (webMedia && webMedia.scope !== mediaScope) setWebMedia(undefined);
  }, [webMedia, mediaScope]);

  function openLiveLink(href: string, options?: { assistant?: boolean; sourceSessionId?: string }) {
    const service = serviceURL(href);
    if (!service) {
      if (
        bridge.files &&
        mediaScope &&
        ((activeSurface === "assistant" && assistantMediaPath(href)) ||
          (/^https?:\/\//i.test(href) &&
            URL.canParse(href) &&
            isStreamPath(new URL(href).pathname)))
      ) {
        setWebMedia({ path: href, scope: mediaScope });
        return Promise.resolve("");
      }
      return openLink(href, options);
    }
    if (options?.assistant || !workbenchTarget || !sessionId || !bridge.devService)
      return Promise.resolve("无法确定开发服务所在的设备。");
    applyTransition(
      openServiceTab(effectiveLayout, currentTransient, service.href, options?.sourceSessionId),
    );
    return Promise.resolve("");
  }

  const openLiveTerminal = useCallback(
    (source: "menu" | "keyboard" | "button" = "button") => {
      if (!workbenchTarget || !bridge.terminal || !view.terminals || !view.connected) return;
      const items = view.terminals.items;
      if (source !== "button" && items.length > 0) {
        const targetTermId =
          items.find((item) => item.id === view.terminals?.activeId)?.id ?? items[0]!.id;
        const tabId = terminalTabId(targetTermId);
        const opened = setWorkbenchOpen(effectiveLayout, true);
        const pinned = opened.pinned.includes(tabId) ? opened.pinned : [...opened.pinned, tabId];
        persistLayout({ ...opened, pinned, selected: tabId }, false);
        updateCurrentTransient((t) => ({ ...t, ephemeralSelectedId: null }));
        if (source === "menu" && view.terminals.collapsed) {
          void bridge.terminal({ ...workbenchTarget, kind: "toggle" }).catch(() => {});
        }
        return;
      }
      if (source === "keyboard" && items.length === 0) {
        // In Electron, Command+J is routed through native menu (`source === "menu"`) with
        // receiveTerminalMenu authorization; if handled via DOM keydown without an existing PTY,
        // open the workbench empty state so the user can launch a terminal via a trusted click.
        persistLayout(setWorkbenchOpen(effectiveLayout, true), false);
        return;
      }
      const actionKind = source === "menu" ? "toggle" : "open";
      void bridge.terminal({ ...workbenchTarget, kind: actionKind }).catch(() => {
        pushToast({
          message: "终端操作失败，请检查设备连接、工作目录和终端权限。",
          tone: "danger",
        });
      });
    },
    [
      workbenchTarget,
      bridge,
      view.terminals,
      view.connected,
      effectiveLayout,
      persistLayout,
      updateCurrentTransient,
      pushToast,
    ],
  );

  const canPrepare = Boolean(
    !sessionId && view.activeDraftId && view.connected && projectId && !view.pending,
  );
  const launchTarget =
    canPrepare && view.targetKey && view.activeDraftId && view.draftLaunchScope
      ? { targetKey: view.targetKey, sessionId: view.activeDraftId, scope: view.draftLaunchScope }
      : undefined;
  const panelTarget = workbenchTarget ?? launchTarget;
  const changePane = workbenchTarget ? persistLayout : rememberDraftPane;
  const closePane = () => changePane(setWorkbenchOpen(effectiveLayout, false));
  const launchingTerminal = useRef<string | undefined>(undefined);

  const launchTerminal = (source: "button" | "menu" | "keyboard") => {
    if (!launchTarget || !bridge.terminal) return;
    if (source === "keyboard") {
      rememberDraftPane(setWorkbenchOpen(effectiveLayout, true));
      return;
    }
    flushDirtyDraft();
    if (launchingTerminal.current === launchTarget.sessionId) return;
    launchingTerminal.current = launchTarget.sessionId;
    void bridge
      .terminal({ ...launchTarget, kind: source === "menu" ? "toggle" : "open" })
      .catch(() => {
        launchingTerminal.current = undefined;
        pushToast({ message: "无法打开终端，请检查设备连接和工作目录。", tone: "danger" });
      });
  };
  const syncPreparedWorkspace = useEffectEvent(() => {
    if (!view.draftWorkspace) return;
    if (launchingTerminal.current === view.activeDraftId) {
      launchingTerminal.current = undefined;
      persistLayout(setWorkbenchOpen(effectiveLayout, true));
    }
    setWorkspaceSelection(undefined);
    update((prev) => ({
      ...prev,
      worktreeId: view.composer?.worktreeId,
      createWorktree: undefined,
    }));
  });
  const preparedId = view.draftWorkspace?.sessionId;
  useEffect(() => {
    if (preparedId) syncPreparedWorkspace();
  }, [preparedId]);
  const [openingTool, setOpeningTool] = useState<{ id: string; tool: "files" | "diff" }>();
  function prepareTool(tool: "files" | "diff") {
    const id = view.activeDraftId;
    if (!id || !canPrepare || busy) return;
    flushDirtyDraft();
    void run({ kind: "draftAction", action: "prepare", id }).then((ok) => {
      if (ok) {
        setWorkspaceSelection(undefined);
        setOpeningTool({ id, tool });
      }
    });
  }
  useEffect(() => {
    if (!openingTool || !workbenchTarget || openingTool.id !== view.activeDraftId) return;
    setOpeningTool(undefined);
    if (openingTool.tool === "files") openLiveBlankFiles();
    else openLiveDiff();
  }, [openingTool, workbenchTarget, view.activeDraftId, openLiveBlankFiles, openLiveDiff]);

  const terminalCommands = useMemo<TerminalCommands>(
    () => ({
      report: (message: string) => pushToast({ message }),
      openPage: (id: string, loc?: FileLocation, pin = false) => {
        if (id === "files" && loc) openLiveFile(loc, { pin });
        else if (id === "files") openLiveBlankFiles();
        else if (id === "diff") openLiveDiff();
      },
    }),
    [pushToast, openLiveFile, openLiveBlankFiles, openLiveDiff],
  );

  const [nativePanelOpen, setNativePanelOpen] = useState(false);
  const [reopenSetup, setReopenSetup] = useState(false);
  const composingRef = useRef(false);
  const commandListenersRef = useRef(new Set<(command: DesktopCommand) => void>());

  const subscribeCommands = useCallback((listener: (command: DesktopCommand) => void) => {
    commandListenersRef.current.add(listener);
    return () => {
      commandListenersRef.current.delete(listener);
    };
  }, []);

  const showOnboarding = Boolean(reopenSetup || view.needsSetup);
  // Sync native macOS application menu accelerators (⇧⌘E files, ⇧⌘D diff, ⌘J terminal, ⌘R refresh, etc.)
  const anyModalOpen =
    designModalOpen ||
    showOnboarding ||
    Boolean(discardId || settleSideChats || removingWorktree || handoffModal || crossHandoffModal);

  useEffect(() => {
    const start = () => {
      composingRef.current = true;
    };
    const end = () => {
      composingRef.current = false;
    };
    document.addEventListener("compositionstart", start, true);
    document.addEventListener("compositionend", end, true);
    document.addEventListener("blur", end, true);
    return () => {
      document.removeEventListener("compositionstart", start, true);
      document.removeEventListener("compositionend", end, true);
      document.removeEventListener("blur", end, true);
    };
  }, []);

  const handleSystemEvent = useEffectEvent((event: SystemEvent) => {
    switch (event.kind) {
      case "panel":
        flushSync(() => setNativePanelOpen(event.open));
        return;
      case "message":
        pushToast({ message: event.message });
        return;
      case "kanban":
        if (anyModalOpen || nativePanelOpen || busy) {
          pushToast({ message: "请完成当前操作后再打开链接。", tone: "danger" });
          return;
        }
        openKanbanGuarded(`koto://kanban/${encodeURIComponent(event.taskId)}`);
        return;
      case "command":
        if (anyModalOpen || nativePanelOpen || composingRef.current || busy) return;
        for (const listener of commandListenersRef.current) {
          listener(event.command);
        }
        return;
      case "machine":
      case "project":
      case "session":
        flushDirtyDraft();
        void followDesktopRoute(view, event, {
          blocked: anyModalOpen || nativePanelOpen || busy,
          run: runWithView,
        }).then((res) => {
          if (!res.ok) {
            pushToast({ message: res.message, tone: "danger" });
            return;
          }
          setActiveSurface("coding");
          if (effectiveLayout.right.mode === "maximized") {
            persistLayout(setWorkbenchMaximized(effectiveLayout, false));
          }
        });
        return;
    }
  });

  useEffect(() => {
    const stop = bridge.onSystem?.((event) => handleSystemEvent(event));
    return () => {
      stop?.();
    };
  }, [bridge]);

  useEffect(() => {
    if (!bridge.system) return;
    const menuState = computeMenuState({
      connected: view.connected,
      hasTargetKey: Boolean(view.targetKey),
      hasWorkbenchTarget: Boolean((workbenchTarget || canPrepare) && activeSurface === "coding"),
      hasTerminals: Boolean((view.terminals || canPrepare) && activeSurface === "coding"),
      hasSettings: Boolean(bridge.settings),
      hasAssistant: assistantSidebar.paired,
      busy,
      modalOpen: anyModalOpen,
      nativePanelOpen,
      assistantName,
    });
    void bridge.system(menuState).catch(() => {});
  }, [
    bridge,
    busy,
    anyModalOpen,
    nativePanelOpen,
    view.connected,
    view.targetKey,
    view.terminals,
    assistantName,
    assistantSidebar.paired,
    activeSurface,
    canPrepare,
    workbenchTarget,
  ]);

  const downstreamHandoffs = useMemo(() => {
    if (!sessionId) return [];
    return (view.directory?.items ?? [])
      .filter((item) => item.handoffFromSessionId === sessionId)
      .map((item) => ({
        sessionId: item.sessionId,
        title: item.title,
        tool: item.tool,
      }));
  }, [sessionId, view.directory?.items]);

  const currentWorktreeInfo = useMemo(() => {
    const wtId = view.session?.worktreeId;
    if (!wtId) return undefined;
    const matched = options?.worktrees.find((w) => w.id === wtId);
    return matched ?? { id: wtId, branch: view.session?.branch ?? "", path };
  }, [view.session?.worktreeId, view.session?.branch, options?.worktrees, path]);

  const mergedLineage = useMemo(
    () =>
      sessionId
        ? mergeHandoffLineage({
            machineId: location.machineId,
            sessionId,
            localSource: view.session?.handoffSource,
            localDownstream: downstreamHandoffs,
            dispatchLinks: view.assistant?.dispatch.links,
            machines: view.machines,
          })
        : { parent: undefined, downstream: [] },
    [
      location.machineId,
      sessionId,
      view.session?.handoffSource,
      downstreamHandoffs,
      view.assistant?.dispatch.links,
      view.machines,
    ],
  );
  const isDispatchedSession = Boolean(activeDirectoryRow?.sourceMindSessionId);

  const handoffBanner =
    sessionId &&
    (mergedLineage.parent ||
      view.session?.handoffBrief ||
      mergedLineage.downstream.length > 0 ||
      isDispatchedSession) ? (
      <HandoffLineageBanner
        source={view.session?.handoffSource}
        brief={view.session?.handoffBrief}
        parentEntry={mergedLineage.parent}
        downstreamEntries={mergedLineage.downstream}
        dispatchedAssistantName={isDispatchedSession ? assistantName : undefined}
        onJumpAssistant={isDispatchedSession ? openAssistantView : undefined}
        onJumpTarget={(target) => {
          const row = view.directory?.items.find((item) => item.sessionId === target.sessionId);
          openSessionRoute(
            target.machineId || row?.machineId || location.machineId,
            target.projectId ?? row?.projectId ?? projectId,
            target.sessionId,
          );
        }}
        onJumpSession={(targetSessionId) => {
          const row = view.directory?.items.find((item) => item.sessionId === targetSessionId);
          openSessionRoute(
            row?.machineId ?? location.machineId,
            row?.projectId ?? projectId,
            targetSessionId,
          );
        }}
      />
    ) : null;

  const sessionInfoExtra = sessionId ? (
    <>
      {handoffBanner}
      {currentWorktreeInfo && (
        <div className="sessionInfoWorktreeBar">
          <span>工作树：{currentWorktreeInfo.branch || currentWorktreeInfo.path}</span>
          {!currentWorktreeInfo.id.startsWith("external-") && (
            <Button
              size="sm"
              variant="danger"
              disabled={busy || view.turnActive}
              onClick={() => setRemovingWorktree(currentWorktreeInfo)}
            >
              移除工作树…
            </Button>
          )}
        </div>
      )}
    </>
  ) : null;

  const loading =
    sessionId && !view.connected && !view.rows.length ? (
      <div className="empty">设备已离线，本机还没有这段会话的记录。</div>
    ) : view.detail === "failed" && !view.rows.length ? (
      <div className="empty">
        暂时无法加载会话。
        <Button disabled={busy} onClick={() => run({ kind: "refresh" })}>
          重新加载
        </Button>
      </div>
    ) : view.detail === "loading" && !view.rows.length ? (
      <ConversationSkeleton key={sessionId} />
    ) : null;

  const loadOlderHistory = useCallback(() => {
    const scope = targetKey;
    void bridge
      .local({ kind: "loadOlderHistory", ...(scope ? { targetKey: scope } : {}) })
      .then((next) => {
        if (next) receive(next);
      })
      .catch(() => {});
  }, [bridge, receive, targetKey]);

  const historyPaging = sessionId
    ? {
        hasMore: Boolean(view.historyTruncated),
        loading: Boolean(view.historyLoading),
        error: view.historyError,
        incomplete: Boolean(view.historyIncomplete),
        oldestSeq: view.oldestSeq,
        onLoadOlder: loadOlderHistory,
      }
    : undefined;

  const historyNotice = isSendingPending ? null : view.connected && view.detail === "failed" ? (
    <div className="historyLoadMore">
      会话更新失败，正在显示本机记录。
      <Button disabled={busy} onClick={() => run({ kind: "refresh" })}>
        重新加载
      </Button>
    </div>
  ) : view.connected && view.detail === "loading" ? (
    <div className="historyLoadMore">正在更新会话…</div>
  ) : null;

  const mindQuestions = view.assistant?.questions ?? [];
  const mindDrafts = useQuestionDrafts(
    JSON.stringify(["mind", view.assistant?.tasks.scope, view.assistant?.sessionId]),
    mindQuestions,
    !!view.assistant?.connected,
  );
  const questionDrafts = useQuestionDrafts(
    composerKey,
    view.requests,
    view.connected && view.detail === "ready",
  );
  const pendingRequest = view.requests?.[0];
  const pendingCard = view.requests && view.requests.length > 0 && (
    <HoistedRequests
      questionDrafts={questionDrafts}
      requests={view.requests}
      disabled={busy || isStopping || !view.connected || view.detail !== "ready"}
      offline={!view.connected}
      expired={
        !(pendingRequest?.kind === "elicitation" && pendingRequest.async) &&
        (isStopping ||
          !view.turnActive ||
          Boolean(view.stopTarget && pendingRequest?.turnId !== view.stopTarget.turnId))
      }
      onAnswer={(answer) => run({ kind: "answer", ...answer })}
    />
  );
  const requests = (
    <>
      {showPendingReceiptBanner && (
        <PendingReceiptBanner
          view={view}
          projectId={projectId}
          busy={busy}
          run={(intent) =>
            intent.kind === "returnToDraft" ? restoreComposerDraft(intent) : run(intent)
          }
        />
      )}
      {view.failed && !view.pending && view.failed.unconfirmed && (
        <Failure
          view={view}
          busy={busy}
          failed={view.failed}
          projectId={projectId}
          onComposerAction={run}
          onSessionAction={(intent) =>
            intent.kind === "editFailed" ? restoreComposerDraft(intent) : run(intent)
          }
        />
      )}
      {pendingRequest?.kind !== "elicitation" && pendingCard}
      {view.strategy?.settled && sessionId && (
        <div className="settledSessionBanner" role="status" data-settled-banner="true">
          <span className="settledSessionBannerText">
            <Icon name="circle-check" size="xs" />
            <span>此会话已标记为完成</span>
          </span>
          <button
            type="button"
            className="tCardBtnSecondary"
            disabled={busy || pendingStatusIds.has(sessionId) || !view.connected}
            onClick={() =>
              void runQuiet(sessionId, { kind: "reopenSession", projectId, sessionId })
            }
          >
            <Icon name="undo-2" size="xs" />
            <span>重新打开</span>
          </button>
        </div>
      )}
    </>
  );

  const runTerminalAction = useCallback(
    (intent: Extract<SystemIntent, { kind: "terminal" }>) => {
      if (!bridge.system) return;
      void bridge.system(intent).then(
        (res) => {
          if (res.message) pushToast({ message: res.message, tone: "danger" });
        },
        () => {
          pushToast({
            message: "无法执行操作，请检查编码工具配置后重试。",
            tone: "danger",
          });
        },
      );
    },
    [bridge, pushToast],
  );

  const harnessesPanel = (
    <HarnessSettingsPanel
      catalogStatus={view.catalogStatus}
      harnesses={view.harnesses}
      configs={toolConfigs}
      targetKey={view.targetKey}
      connected={view.connected}
      remote={Boolean(view.remote)}
      defaultHarnessId={defaultHarnessId ?? activeHarnessId}
      onSelectDefaultHarness={(nextId) => {
        if (!writeStoredDefaultHarness(nextId)) {
          pushToast({ message: "保存默认工具失败，请检查本机存储空间后重试。", tone: "danger" });
          return;
        }
        setDefaultHarnessId(nextId);
        if (!sessionId) {
          const nextTool = view.harnesses.find((h) => h.id === nextId);
          const nextMode = resolveRuntimeModeForHarness(
            draft.runtimeMode ?? permission,
            view.maxRuntimeMode,
            {
              harnessId: nextId,
              supportedRuntimeModes: nextTool?.capabilities?.supportedRuntimeModes,
              canSwitchRuntimeMode: nextTool?.capabilities?.canSwitchRuntimeMode,
            },
          ).mode;
          const nextDraft: Draft = {
            ...draft,
            harnessId: nextId,
            ...(nextMode ? { runtimeMode: nextMode } : {}),
            model: undefined,
            contextWindow: undefined,
            fastMode: false,
            thinkingLevel: undefined,
          };
          update(nextDraft);
          scheduleDraftPersist(nextDraft);
        }
      }}
      localHome={view.remote ? undefined : view.localHome}
      onPickPath={async (field) => {
        if (!bridge.settings || !view.targetKey || view.remote) throw Error();
        const result = await bridge.settings({
          kind: "pickToolPath",
          targetKey: view.targetKey,
          field,
        });
        if (!("pickedPath" in result)) throw Error();
        return result.pickedPath;
      }}
      onLoadConfigs={loadToolConfigs}
      onSaveTool={saveToolConfig}
      onProbe={probe}
      onHarnessAuth={runHarnessAuth}
      onOpenAuthUrl={openAuthUrl}
      onRefreshAfterAuth={refreshViewQuiet}
      onRunTerminalAction={bridge.system ? runTerminalAction : undefined}
      onToast={pushToast}
    />
  );

  const generalSettings = (
    <GeneralSystemSettings
      bridge={bridge}
      view={view}
      busy={busy}
      devRuntime={devRuntime}
      onIntent={(intent) => run(intent)}
      onToast={pushToast}
    />
  );

  const advancedSettings = (
    <AdvancedSettings
      bridge={bridge}
      view={view}
      busy={busy}
      devRuntime={devRuntime}
      onIntent={(intent) => run(intent)}
      onReopenSetup={() => setReopenSetup(true)}
      onToast={pushToast}
    />
  );

  const projectsSettings = (
    <ProjectsSettingsPanel
      bridge={bridge}
      view={view}
      busy={busy}
      onAddProject={
        canAdd
          ? async () => {
              await run({ kind: "pick" });
            }
          : undefined
      }
      onRequestRemoveWorktree={(wt) => setRemovingWorktree(wt)}
      onToast={pushToast}
    />
  );

  const serviceSettings = (
    <HubAndDevicesSettingsPanel
      bridge={bridge}
      view={view}
      busy={busy}
      devRuntime={devRuntime}
      onIntent={(intent) => run(intent)}
      onToast={pushToast}
    />
  );

  const renderShortcuts = ({
    sendShortcut,
    onChangeSendShortcut,
  }: {
    sendShortcut: "Enter 发送" | "⌘/Ctrl+Enter 发送";
    onChangeSendShortcut: (next: "Enter 发送" | "⌘/Ctrl+Enter 发送") => void;
  }) => (
    <ShortcutsSettingsPanel
      sendShortcut={sendShortcut}
      assistantName={assistantName}
      onChangeSendShortcut={onChangeSendShortcut}
    />
  );

  const assistantDraftText =
    assistantSubmitting || view.assistant?.pending
      ? ""
      : (assistantEdit?.text ?? view.assistant?.draft.text ?? "");
  const assistantRefs = view.assistant?.draft.references ?? [];
  const assistantAttachments = view.assistant?.draft.attachments ?? [];
  const assistantRunning = Boolean(
    view.assistant && (view.assistant.status === "running" || view.assistant.stream),
  );
  const assistantComposerDisabled = Boolean(
    assistantSubmitting ||
      !view.assistant ||
      (!view.assistant.connected &&
        (!view.assistant.binding?.bindingId ||
          !view.assistant.sessionId ||
          view.assistant.sessionId !== view.assistant.binding.sessionId)) ||
      view.assistant.busy,
  );
  const { pending: pendingAssistantPastes, paste: pasteAssistantFiles } = useInlinePaste(
    view.targetKey ?? "",
  );
  const assistantSendable = Boolean(
    !pendingAssistantPastes &&
      view.assistant &&
      !assistantComposerDisabled &&
      (!assistantRunning || view.assistant.connected) &&
      !(assistantComposerProblem && assistantEdit) &&
      !view.assistant.unknown &&
      !view.assistant.failed &&
      !view.assistant.pending &&
      (assistantDraftText.trim() || assistantRefs.length > 0 || assistantAttachments.length > 0),
  );

  const handleAssistantAction = useCallback(
    (action: Extract<CollaborationIntent, { kind: "assistant" }>["action"]) => {
      setAssistantComposerProblem("");
      return runCollaboration({ kind: "assistant", action });
    },
    [runCollaboration],
  );

  const handleAssistantDraftChange = useCallback(
    (nextText: string) => {
      const removed = extractInlineAttachmentIds(assistantDraftText);
      for (const id of extractInlineAttachmentIds(nextText)) removed.delete(id);
      const pending = { text: nextText };
      setAssistantEdit(pending);
      setAssistantComposerProblem("");
      const prev = assistantDraftSyncRef.current ?? Promise.resolve(true);
      const nextPromise = prev
        .catch(() => true)
        .then(async () => {
          for (const file of assistantAttachments) {
            if (removed.has(file.id))
              await runCollaboration({
                kind: "assistant",
                action: { kind: "removeAttachment", id: file.id },
              });
          }
          return runCollaboration({
            kind: "assistant",
            action: { kind: "draft", text: nextText },
          });
        })
        .then((ok) => {
          if (ok) {
            assistantDraftSyncedTextRef.current = nextText;
            setAssistantEdit((cur) => (cur === pending ? undefined : cur));
          } else {
            setAssistantComposerProblem("草稿未保存，请检查输入后重试。");
          }
          return ok;
        });
      assistantDraftSyncRef.current = nextPromise;
    },
    [runCollaboration, assistantDraftText, assistantAttachments],
  );

  const handleInsertAssistantReference = useCallback(
    (uri: string, label: string) => {
      const token = formatKotoMentionToken(label, uri);
      if (assistantDraftText.includes(`(${uri})`)) return;
      const sep = assistantDraftText.length > 0 && !/\s$/.test(assistantDraftText) ? " " : "";
      handleAssistantDraftChange(`${assistantDraftText}${sep}${token} `);
    },
    [assistantDraftText, handleAssistantDraftChange],
  );

  const handleAssistantSend = useCallback(
    (targetTurnId?: string) => {
      if (assistantSendingRef.current || !assistantSendable || !view.assistant) return;
      assistantSendingRef.current = true;
      setAssistantComposerProblem("");
      const textToSend = assistantDraftText;
      const attachmentIds = assistantAttachments.map((file) => file.id);
      const mergedRefs = Array.from(
        new Set([
          ...extractInlineKotoReferenceUris(textToSend),
          ...assistantRefs.map((ref) => ref.uri),
        ]),
      );
      const priorUserCount = view.assistant.groups
        .filter((group) => group.role === "user")
        .reduce((count, group) => count + group.messages.length, 0);
      setAssistantSubmission({
        text: textToSend,
        references: mergedRefs,
        attachments: assistantAttachments,
        timestampMs: Date.now(),
        priorUserCount,
      });
      const serverDraftText = view.assistant.draft.text;
      void (async () => {
        if (assistantDraftSyncRef.current) {
          const synced = await assistantDraftSyncRef.current;
          if (!synced) return;
        }
        if (assistantDraftSyncedTextRef.current !== textToSend && serverDraftText !== textToSend) {
          const saved = await runCollaboration({
            kind: "assistant",
            action: { kind: "draft", text: textToSend },
          });
          if (!saved) return;
          assistantDraftSyncedTextRef.current = textToSend;
        }
        const { ok, next } = await runCollaborationResult({
          kind: "assistant",
          action: {
            kind: "send",
            ...(targetTurnId && { targetTurnId }),
            text: textToSend,
            attachmentIds,
            references: mergedRefs,
          },
        });
        if (ok || next?.assistant?.failed || next?.assistant?.pending) {
          assistantDraftSyncedTextRef.current = "";
          setAssistantEdit(undefined);
          setAssistantExpanded(false);
        }
      })().finally(() => {
        assistantSendingRef.current = false;
        setAssistantSubmission(undefined);
      });
    },
    [
      assistantSendable,
      view.assistant,
      runCollaboration,
      runCollaborationResult,
      assistantDraftText,
      assistantAttachments,
      assistantRefs,
    ],
  );

  const handleAssistantPaste = useCallback<PasteHandler>(
    (event, reserve) => {
      const data = event.clipboardData;
      const pastedText = data.getData("text/plain");
      if (
        data.files.length > 0 ||
        data.types.includes("image/png") ||
        data.getData("text/uri-list").startsWith("file:")
      ) {
        event.preventDefault();
        void pasteAssistantFiles(reserve, assistantAttachments, async () => {
          const next = await runWithView({
            kind: "assistant",
            action: { kind: "pasteAttachment" },
          });
          return next?.assistant?.draft.attachments;
        });
        return;
      }
      const size = pasteSize(pastedText);
      if (size <= pasteThreshold) return;
      event.preventDefault();
      void handleAssistantAction({ kind: "pasteText", text: pastedText });
    },
    [handleAssistantAction, pasteAssistantFiles, assistantAttachments, runWithView],
  );

  const assistantComposerConfig = useMemo<
    NonNullable<ComposerPanelProps["connected"]> | undefined
  >(() => {
    if (!view.assistant) return undefined;
    const { placeholder, accepts } = assistantReferences(
      assistantName,
      view.assistant.binding?.capabilities,
    );
    const onlineMachinesCount = view.assistant.dispatch.machines.filter((m) => m.online).length;
    const inlineIds = extractInlineAttachmentIds(assistantDraftText);
    const trailing = assistantAttachments.filter((file) => !inlineIds.has(file.id));
    return {
      assistant: true,
      targetKey: view.targetKey,
      placeholder,
      editorLabel: `发送给${assistantName}`,
      editorPanelOpen: nativePanelOpen,
      attach: () => {
        void handleAssistantAction({ kind: "attachFile" });
      },
      pasteAttachment: () => {
        void handleAssistantAction({ kind: "pasteAttachment" });
      },
      onPaste: handleAssistantPaste,
      removeAttachment: (id) => {
        void handleAssistantAction({ kind: "removeAttachment", id });
      },
      skillLabels: new Map<string, string>(),
      complete: async ({ kind, query }) => {
        const q = query.trim().toLowerCase();
        if (kind === "slash" && view.assistant?.connected) {
          const capabilities = view.assistant.binding?.capabilities ?? [];
          const items = capabilities.includes("commands")
            ? [
                ["new", "开始新上下文，保留历史消息"],
                ["compress", "压缩当前上下文"],
                ["status", "查看会话状态"],
                ["context", "查看上下文占用"],
                ["usage", "查看用量"],
              ]
            : [];
          if (capabilities.includes("skills")) {
            const { next } = await runCollaborationResult({
              kind: "assistant",
              action: { kind: "skills" },
            });
            for (const skill of next?.assistantError ? [] : (next?.assistant?.skills ?? []))
              items.push([skill.name, skill.description ?? "使用技能"]);
          }
          return items.flatMap(([name, detail]) =>
            name && name.toLowerCase().startsWith(q)
              ? [
                  {
                    kind: "command" as const,
                    label: `/${name}`,
                    token: `/${name}`,
                    detail: detail ?? "",
                  },
                ]
              : [],
          );
        }
        if (kind !== "file") return [];
        return collaborationSources
          .filter(accepts)
          .filter((source) => !q || source.title.toLowerCase().includes(q))
          .slice(0, 50)
          .map((source) => {
            const sep = source.title.indexOf(" / ");
            const token = formatKotoMentionToken(source.title, source.uri);
            if (source.route.kind === "machine") {
              return {
                kind: "machine" as const,
                label: source.title,
                displayName: source.title,
                detail: "设备",
                token,
              };
            }
            if (source.route.kind === "project") {
              return {
                kind: "project" as const,
                label: sep >= 0 ? source.title.slice(sep + 3) : source.title,
                displayName: source.title,
                detail: sep >= 0 ? `项目 · ${source.title.slice(0, sep)}` : "项目",
                token,
              };
            }
            if (source.route.kind === "session") {
              return {
                kind: "session" as const,
                label: sep >= 0 ? source.title.slice(sep + 3) : source.title,
                displayName: source.title,
                detail: sep >= 0 ? `会话 · ${source.title.slice(0, sep)}` : "会话",
                token,
              };
            }
            return {
              kind: "task" as const,
              label: source.title,
              displayName: source.title,
              detail: "任务",
              token,
            };
          });
      },
      completeEmptyMessages: {
        file: "未找到可引用的设备、项目、会话或任务",
        skill: "助理对话不支持技能补全",
      },
      plusMenu: (
        <AssistantComposerPlusMenu
          targetKey={view.targetKey}
          disabled={assistantComposerDisabled}
          onAssistant={(action) => void handleAssistantAction(action)}
        />
      ),
      chips: trailing.length ? (
        <AssistantComposerChips
          assistant={{
            ...view.assistant,
            draft: { ...view.assistant.draft, attachments: trailing },
          }}
          disabled={assistantComposerDisabled}
          onAssistant={(action) => void handleAssistantAction(action)}
        />
      ) : undefined,
      problem: assistantComposerProblem || undefined,
      controls: null,
      branchControl: null,
      footerLeft: (
        <>
          <AssistantHistory data={view.assistant} act={handleAssistantAction} />
          <span className="envTag">
            <Icon name="laptop" size="xs" />
            <span>
              {view.assistant.sessionId &&
              view.assistant.binding &&
              view.assistant.binding.sessionId !== view.assistant.sessionId
                ? "历史记录 · 仅供查看"
                : view.assistant.connected
                  ? onlineMachinesCount > 0
                    ? `Hub 在线 · ${onlineMachinesCount} 台设备`
                    : "Hub 在线"
                  : view.assistant.binding?.status === "unpaired"
                    ? "未接入 · 请在设置中生成配对命令"
                    : "离线 · 仍可编辑草稿"}
            </span>
          </span>
        </>
      ),
      hideUsage: true,
      path: "",
      canStop:
        view.assistant.connected &&
        !assistantComposerDisabled &&
        !!view.assistant.binding?.capabilities.includes("interrupt"),
      onSupplement:
        view.assistant.connected &&
        view.assistant.activeTurnId &&
        view.assistant.binding?.capabilities.includes("steer") &&
        assistantSendable &&
        !assistantDraftText.trim().startsWith("/") &&
        !assistantAttachments.length &&
        !assistantRefs.length &&
        !extractInlineKotoReferenceUris(assistantDraftText).length
          ? () => handleAssistantSend(view.assistant?.activeTurnId)
          : undefined,
      canSendOverride: assistantSendable,
      sendButtonLabel: assistantRunning ? "排队发送" : `发送给${assistantName}`,
      stopButtonLabel: `停止${assistantName}回复`,
    };
  }, [
    view.assistant,
    view.targetKey,
    assistantName,
    assistantDraftText,
    assistantAttachments,
    nativePanelOpen,
    handleAssistantAction,
    handleAssistantPaste,
    collaborationSources,
    assistantComposerDisabled,
    assistantComposerProblem,
    assistantSendable,
    assistantRunning,
    assistantRefs,
    handleAssistantSend,
    runCollaborationResult,
  ]);

  const aboutSettings = (
    <AboutSettingsPanel
      view={view}
      devRuntime={devRuntime}
      updates={!devRuntime && bridge.settings && view.targetKey ? <SoftwareSettings /> : null}
    />
  );

  const workbench = (
    <TerminalProvider
      view={view}
      bridge={bridge}
      commands={terminalCommands}
      alwaysRightDock
      appendReference={(text) => handleQuoteReference(text)}
      unmaximizeWorkbench={() => {
        if (effectiveLayout.right.mode === "maximized") {
          persistLayout(setWorkbenchMaximized(effectiveLayout, false));
        }
      }}
      openRightTerminal={(id) => {
        if (!workbenchTarget) return;
        const tabId = terminalTabId(id);
        const opened = setWorkbenchOpen(effectiveLayout, true);
        const pinned = opened.pinned.includes(tabId) ? opened.pinned : [...opened.pinned, tabId];
        persistLayout({ ...opened, pinned, selected: tabId }, false);
        updateCurrentTransient((t) => ({ ...t, ephemeralSelectedId: null }));
      }}
    >
      {sessionId && activeSurface === "coding" && (
        <SelectionTools
          key={composerKey}
          paging={historyPaging}
          source={JSON.stringify([view.machineId, sessionId])}
          actions={[
            { label: "引用", insert: insertSelection },
            ...(workbenchTarget
              ? [
                  {
                    label: side.current ? "添加到侧聊" : "发起侧聊",
                    insert: (token: string) => {
                      const draftId = side.current?.draftId ?? crypto.randomUUID();
                      side.add(draftId, token);
                      if (!side.current)
                        applyTransition(openSideChat(effectiveLayout, currentTransient, draftId));
                    },
                  },
                ]
              : []),
          ]}
        />
      )}
      {webMedia && webMedia.scope === mediaScope && mediaTarget && bridge.files && (
        <WebMediaDialog
          key={webMedia.path}
          files={bridge.files}
          target={mediaTarget}
          path={webMedia.path}
          close={() => setWebMedia(undefined)}
          external={() => {
            void openLink(webMedia.path, { assistant: activeSurface === "assistant" }).then(
              (message) => {
                if (message) pushToast({ message });
              },
            );
          }}
        />
      )}
      <DesignDesktop
        connected={{
          childSource: {
            onTitles: (machineId, summaries) => {
              if (!effectiveLayout.childTitles) return;
              const titles = { ...effectiveLayout.childTitles };
              let changed = false;
              for (const { sessionId, threadId, title } of summaries) {
                const id = childTabId({ machineId, sessionId, threadId });
                const nextTitle = childTabTitle(title);
                if (
                  !titles[id] ||
                  !title.trim() ||
                  title.trim() === "子会话" ||
                  titles[id] === nextTitle
                )
                  continue;
                titles[id] = nextTitle;
                changed = true;
              }
              if (changed) persistLayout({ ...effectiveLayout, childTitles: titles });
            },
            onOpen: (target, title) =>
              applyTransition(openChildTab(effectiveLayout, currentTransient, target, title)),
            view,
            bridge,
            cwd: path,
            target:
              activeSurface === "coding"
                ? workbenchTarget
                : view.targetKey && view.assistant?.sessionId
                  ? {
                      targetKey: view.targetKey,
                      sessionId: view.assistant.sessionId,
                      scope: "assistant",
                    }
                  : undefined,
          },
          targetKey: view.targetKey,
          activeSurface,
          side: sessionId
            ? {
                insertion,
                running: (id) =>
                  activeSides(
                    view,
                    id,
                    view.directory?.items.find((r) => r.sessionId === id)?.machineId,
                  ) > 0,
              }
            : undefined,
          assistantName,
          assistantAvatar: view.assistant?.binding?.avatar,
          assistantSidebar,
          onSelectAssistant: openAssistantView,
          onSelectKanban: supportsBoard ? () => openKanbanGuarded(undefined) : undefined,
          assistantDrawerOpen: Boolean(taskDrawerOpen && view.assistant),
          assistantDrawerWidth,
          onResizeAssistantDrawer: (nextWidth) => {
            const clamped = Math.max(300, Math.min(640, Math.round(nextWidth)));
            setAssistantDrawerWidth(clamped);
            try {
              window.localStorage.setItem("koto.desktop.assistantDrawerWidth", String(clamped));
            } catch {
              // Ignore storage failures
            }
          },
          onToggleAssistantDrawer: view.assistant ? () => setTaskDrawerOpen((v) => !v) : undefined,
          onCloseAssistantDrawer: () => setTaskDrawerOpen(false),
          onOpenSource: openCollaborationSource,
          resolveSourceLabel,
          renderDispatch: (id) => {
            const dispatch = view.assistant?.dispatch;
            const item = dispatch?.proposals.find((p) => p.proposalId === id);
            return dispatch && item ? (
              <DispatchProposalCard
                key={dispatch.token}
                item={item}
                view={dispatch}
                assistantName={assistantName}
                targetKey={view.targetKey}
                run={(action) => runCollaboration({ kind: "dispatch", action })}
              />
            ) : null;
          },
          assistantTopSlot: view.assistant ? (
            <AssistantDispatchSection
              view={view.assistant.dispatch}
              onManageLock={() => {
                setAssistantDrawerTab("overview");
                setTaskDrawerOpen(true);
              }}
              run={(action) => runCollaboration({ kind: "dispatch", action })}
            />
          ) : null,
          assistantBottomSlot: view.assistant ? (
            <AssistantRecoveryBanners
              assistant={view.assistant}
              targetKey={view.targetKey}
              sources={collaborationSources}
              onOpenSource={openCollaborationSource}
              onAssistant={(action) => void runCollaboration({ kind: "assistant", action })}
            />
          ) : null,
          renderAssistantDrawer:
            taskDrawerOpen && view.assistant
              ? (openSettingsTab) =>
                  view.assistant ? (
                    <AssistantInspectorDrawer
                      assistant={view.assistant}
                      assistantName={assistantName}
                      view={view}
                      bridge={bridge}
                      sources={collaborationSources}
                      activeTab={assistantDrawerTab}
                      onChangeTab={setAssistantDrawerTab}
                      onClose={() => setTaskDrawerOpen(false)}
                      onOpenSettings={(tab) => openSettingsTab(tab)}
                      onOpenKanban={() => openKanbanView(undefined)}
                      onOpenSession={openSessionRoute}
                      onOpenSource={openCollaborationSource}
                      onInsertReference={handleInsertAssistantReference}
                      onDispatch={(action) => runCollaboration({ kind: "dispatch", action })}
                      onAssistant={(action) => runCollaboration({ kind: "assistant", action })}
                      onTask={runTaskAction}
                      onToast={pushToast}
                    />
                  ) : null
              : undefined,
          kanbanView: view.assistant ? (
            <AssistantKanbanView
              assistant={view.assistant}
              assistantName={assistantName}
              focusUri={kanbanFocusUri}
              onBackToAssistant={openAssistantView}
              onTask={runTaskAction}
            />
          ) : null,
          assistantSessionContext: `mind:${view.assistant?.sessionId ?? "primary"}`,
          assistantDraft: assistantDraftText,
          assistantExpanded,
          onAssistantExpandedChange: setAssistantExpanded,
          assistantRunning,
          assistantDisabled: assistantComposerDisabled,
          assistantAboveComposer: view.assistant ? (
            <>
              {mindQuestions.length > 0 && (
                <HoistedRequests
                  requests={mindQuestions}
                  questionDrafts={mindDrafts}
                  disabled={view.assistant.busy}
                  offline={!view.assistant.connected}
                  onAnswer={(answer) =>
                    runCollaboration({
                      kind: "assistant",
                      action: { kind: "answerQuestion", answer },
                    })
                  }
                />
              )}
              <AssistantPinnedFocusBar
                assistant={view.assistant}
                sources={collaborationSources}
                disabled={!view.assistant.connected || view.assistant.busy}
                onOpenSource={openCollaborationSource}
                onUnpin={(uri) =>
                  void runCollaboration({ kind: "assistant", action: { kind: "unpin", uri } })
                }
              />
            </>
          ) : null,
          assistantComposer: assistantComposerConfig,
          onAssistantDraftChange: handleAssistantDraftChange,
          onAssistantApprove:
            view.assistant?.connected && !view.assistant.busy
              ? {
                  targetKey: view.targetKey,
                  submit: (input) => void handleAssistantAction({ kind: "approve", input }),
                }
              : undefined,
          onAssistantSend: () => handleAssistantSend(),
          onAssistantStop: () => void handleAssistantAction({ kind: "interrupt" }),
          onRetryTurn:
            sessionId && !view.turnActive && !busy && view.connected
              ? (turn) => {
                  const attachmentIds = (turn.userAttachments ?? [])
                    .filter((att) => !att.expired && !att.image?.expired)
                    .map((att) => att.id);
                  if (!turn.userText.trim() && attachmentIds.length === 0) return;
                  void run({
                    kind: "retryTurn",
                    sessionId,
                    prompt: turn.userText,
                    ...(attachmentIds.length ? { attachmentIds } : {}),
                  });
                }
              : undefined,
          onEditFailedTurn:
            sessionId && !view.turnActive
              ? (turn) => {
                  const text = turn.userText;
                  const hasAttachments = Boolean(turn.userAttachments?.length);
                  if (text.trim()) {
                    const nextDraft = { ...draft, prompt: text };
                    update(nextDraft);
                    scheduleDraftPersist(nextDraft);
                    flushDirtyDraft();
                    setSelection({
                      selectionStart: text.length,
                      selectionEnd: text.length,
                      expanded: false,
                    });
                  }
                  requestAnimationFrame(focusComposerEnd);
                  if (hasAttachments) {
                    pushToast({
                      message: text.trim()
                        ? "已将文本退回编辑，原有附件需重新添加。"
                        : "原有附件无法直接退回草稿，请重新添加附件。",
                    });
                  }
                }
              : undefined,
          onRetryFailed: (failedId) => {
            void run({ ...target, kind: "retryFailed", failedId });
          },
          onEditFailed: (failedId) => {
            void restoreComposerDraft({
              kind: "editFailed",
              projectId,
              ...(sessionId ? { sessionId } : {}),
              failedId,
            });
          },
          onDiscardFailed: (failedId) => {
            void run({ ...target, kind: "discardFailed", failedId });
          },
          onRetryAssistantFailed: (failedId) => {
            void handleAssistantAction({ kind: "retry", id: failedId, confirmUnknown: false });
          },
          onEditAssistantFailed: (failedId) => {
            void handleAssistantAction({
              kind: "editFailed",
              id: failedId,
              confirmUnknown: false,
            });
          },
          renderAssistantUnpaired: !view.assistant
            ? (openTab) => (
                <AssistantUnpairedView
                  assistantName={assistantName}
                  hubStatus={view.hubStatus}
                  busy={busy}
                  onOpenServiceSettings={() => openTab("服务连接")}
                  onReconnectHub={() => void run({ kind: "reconnectHub" })}
                />
              )
            : undefined,
          renderAssistantSettings: (openTab) => (
            <AssistantSettingsPanel
              bridge={bridge}
              view={view}
              onToast={pushToast}
              onOpenServiceSettings={() => openTab("服务连接")}
            />
          ),
          sessionProjectId: (id) =>
            view.directory?.items.find((item) => item.sessionId === id)?.projectId ??
            (id === sessionId ? projectId : undefined),
          searchItems: view.directory?.items ?? [],
          activeScope: JSON.stringify([
            location.machineId,
            projectId,
            sessionId ?? view.activeDraftId ?? "new",
            activeSurface,
          ]),
          onCommand: subscribeCommands,
          nativePanelOpen,
          externalModalOpen:
            showOnboarding ||
            Boolean(
              discardId || settleSideChats || removingWorktree || handoffModal || crossHandoffModal,
            ),
          onboardingOpen: showOnboarding,
          onModalChange: setDesignModalOpen,
          onRefresh: () => {
            if (activeSurface === "assistant") {
              void runCollaboration({ kind: "assistant", action: { kind: "refresh" } });
              return;
            }
            if (activeSurface === "kanban") {
              void runCollaboration({ kind: "task", action: { kind: "refresh" } });
              return;
            }
            if (view.connected && !busy) {
              void run({ kind: "refreshWorkspace" });
            }
          },
          workbench: {
            available: Boolean(workbenchTarget || canPrepare),
            open: displayedLayout.right.mode !== "collapsed",
            maximized: displayedLayout.right.mode === "maximized",
            width: displayedLayout.right.size,
            toggleOpen: () =>
              changePane(
                setWorkbenchOpen(effectiveLayout, effectiveLayout.right.mode === "collapsed"),
              ),
            close: closePane,
            resize: (nextWidth) => changePane(setWorkbenchWidth(effectiveLayout, nextWidth), true),
            openFiles: workbenchTarget ? openLiveBlankFiles : () => prepareTool("files"),
            openFile: ({ path: rawPath, line }) => {
              const targetHref = line ? `${rawPath}:${line}` : rawPath;
              const parsed = fileLocation(targetHref, path);
              if (parsed) {
                if (parsed.path.endsWith("/") && isOutsideWorkspacePath(parsed.path)) {
                  if (!view.remote && view.connected && workbenchTarget && bridge.system) {
                    void revealWorkspacePath({
                      system: bridge.system,
                      target: workbenchTarget,
                      cwd: path,
                      rawPath: parsed.path,
                      remote: view.remote,
                      connected: view.connected,
                      onNotify: (message, tone) =>
                        pushToast(tone ? { message, tone } : { message }),
                    });
                  } else {
                    pushToast({ message: "远程会话暂不支持浏览项目目录外的文件夹。" });
                  }
                  return;
                }
                openLiveFile(parsed, { pin: false });
              } else {
                void openLiveLink(targetHref).then((msg) => pushToast({ message: msg }));
              }
            },
            revealFile:
              !view.remote && view.connected && workbenchTarget && bridge.system
                ? ({ path: rawPath }) => {
                    void revealWorkspacePath({
                      system: bridge.system,
                      target: workbenchTarget,
                      cwd: path,
                      rawPath,
                      remote: view.remote,
                      connected: view.connected,
                      onNotify: (message, tone) =>
                        pushToast(tone ? { message, tone } : { message }),
                    });
                  }
                : undefined,
            openDiff: workbenchTarget ? openLiveDiff : () => prepareTool("diff"),
            openTerminal: (source = "keyboard") =>
              workbenchTarget ? openLiveTerminal(source) : launchTerminal(source),
            openHtml: openLiveHtml,
            render: ({ opened, shortcut, panelWidth, overlay, theme, onNotify, onQuoteToDraft }) =>
              panelTarget ? (
                <LiveWorkbenchPanel
                  key={draftId ?? panelTarget.scope}
                  bridge={bridge}
                  view={view}
                  target={panelTarget}
                  directory={effectivePath}
                  editor={view.editor ?? "system"}
                  layout={effectiveLayout}
                  transient={currentTransient}
                  resolvedTabs={resolvedTabs}
                  visible={opened}
                  panelWidth={panelWidth}
                  overlay={overlay}
                  theme={theme}
                  terminalCommands={terminalCommands}
                  onChangeLayout={changePane}
                  onChangeTransient={updateCurrentTransient}
                  onOpenBlankFiles={
                    workbenchTarget ? openLiveBlankFiles : () => prepareTool("files")
                  }
                  onOpenLink={(href) => {
                    if (/^https?:\/\//i.test(href)) void openLiveLink(href).then(onNotify);
                  }}
                  onOpenFile={(loc, opts) => openLiveFile(loc, opts)}
                  onUpdateFileTab={(tab: FileTab, throttle) =>
                    applyTransition(
                      updateFileTabLocation(effectiveLayout, currentTransient, tab),
                      throttle,
                    )
                  }
                  sides={sides}
                  onOpenChildren={() =>
                    applyTransition(openChildPicker(effectiveLayout, currentTransient))
                  }
                  onOpenSideChat={() =>
                    applyTransition(openSideChat(effectiveLayout, currentTransient))
                  }
                  sideAttention={side.attention}
                  sideChat={
                    side.current ? (
                      <SidePanel
                        key={JSON.stringify([view.targetKey, sessionId, side.current.draftId])}
                        side={side}
                        parent={view}
                        branch={branch}
                        device={project.device}
                        bridge={bridge}
                        insertMain={insertSelection}
                        run={run}
                        shortcut={shortcut}
                        turns={turns}
                        ReceiptBanner={PendingReceiptBanner}
                        attachmentToken={formatInlineAttachmentToken}
                      />
                    ) : (
                      <SidePicker
                        key={sessionId}
                        side={side}
                        parent={view}
                        run={run}
                        open={(id) =>
                          applyTransition(openSideChat(effectiveLayout, currentTransient, id))
                        }
                        onDeleted={closeDeletedSide}
                      />
                    )
                  }
                  onOpenDiff={workbenchTarget ? openLiveDiff : () => prepareTool("diff")}
                  onOpenHtmlPreview={openLiveHtml}
                  onOpenTerminal={() =>
                    workbenchTarget ? openLiveTerminal("button") : launchTerminal("button")
                  }
                  onSelectTab={(tabId) =>
                    applyTransition(selectLiveTab(effectiveLayout, currentTransient, tabId))
                  }
                  onPinTab={(tabId) =>
                    applyTransition(pinLiveTab(effectiveLayout, currentTransient, tabId))
                  }
                  onTogglePinTab={(tabId) =>
                    applyTransition(togglePinLiveTab(effectiveLayout, currentTransient, tabId))
                  }
                  onReorderTabs={(fromId, toId) =>
                    applyTransition(
                      reorderLiveTabs(effectiveLayout, currentTransient, fromId, toId),
                    )
                  }
                  onCloseTab={(tabId) =>
                    applyTransition(closeLiveTab(effectiveLayout, currentTransient, tabId))
                  }
                  onCloseBatchTabs={(mode, pivotId) =>
                    applyTransition(
                      closeLiveBatchTabs(effectiveLayout, currentTransient, mode, pivotId),
                    )
                  }
                  onCloseWorkbench={closePane}
                  onQuoteToDraft={onQuoteToDraft}
                  onNotify={onNotify}
                  onError={(message) => pushToast({ message, tone: "danger" })}
                />
              ) : view.layoutPreview?.terminalId &&
                !transientByScope[view.layoutPreview.scope]?.ephemeralSelectedId ? (
                <TerminalPreview view={view} />
              ) : null,
          },
          onOpenSearch: () => {
            if (view.connected && !busy) {
              void run({ kind: "loadSessions" });
            }
          },
          projects,
          sessions,
          current,
          workspace,
          openLink: openLiveLink,
          onToast: pushToast,
          revision: view.revision,
          creationId:
            activeCreationId ??
            activeDirectoryRow?.replacesId?.slice(`creation:${location.machineId}:`.length),
          draftThumbnail:
            activeSurface === "assistant" ? view.assistant?.draftThumbnail : view.draftThumbnail,
          readingScope: JSON.stringify([location.machineId, projectId, sessionId]),
          restoringLayout: Boolean(view.layoutPreview),
          openingId,
          requestPending: busy,
          sessionId,
          // Navigation must remain usable while a send receipt is pending so users can inspect other
          // sessions or projects without being deadlocked.
          busy: busy || !view.connected,
          offline: !view.connected && !assistantSidebar.online,
          deviceFooter: computeDeviceFooter(view),
          sessionDevice: location.machine,
          canAdd:
            canAdd &&
            !busy &&
            !view.pending &&
            mode !== "remote" &&
            (view.remote
              ? Boolean(view.machines?.some((machine) => machine.local && machine.connected))
              : view.connected),
          disabled,
          notice,
          blockedPermission: !notice && view.connected ? draftPermissionBlockedReason : undefined,
          handoffBanner,
          sessionInfo: {
            ...(workbenchTarget || view.layoutPreview
              ? {
                  open: Boolean(displayedLayout.sessionInfoOpen),
                  onOpenChange: (nextOpen: boolean) => {
                    persistLayout(setSessionInfoOpen(effectiveLayout, nextOpen), false);
                  },
                }
              : {}),
            plan: view.plan,
            remote: Boolean(view.remote),
            connected: view.connected,
            editor: view.editor ?? "system",
            openDirectory: async (targetEditor) => {
              if (!bridge.system || !workbenchTarget) {
                return "当前会话尚未就绪，暂无法打开目录。";
              }
              try {
                const res = await bridge.system({
                  kind: "directory",
                  ...workbenchTarget,
                  editor: targetEditor,
                });
                return res.message;
              } catch {
                return "无法打开项目目录，请确认窗口处于活动状态后重试。";
              }
            },
            selectEditor:
              bridge.settings && view.targetKey
                ? async (nextEditor) => {
                    if (!bridge.settings || !view.targetKey) return;
                    await bridge.settings({
                      kind: "editor",
                      targetKey: view.targetKey,
                      editor: nextEditor,
                    });
                  }
                : undefined,
            editorActionGesture: view.targetKey
              ? (nextEditor) =>
                  settingsGesture({
                    kind: "editor",
                    targetKey: view.targetKey ?? "",
                    editor: nextEditor,
                  })
              : undefined,
            usage: subscription,
            readMetrics: bridge.system && workbenchTarget ? readMetrics : undefined,
          },
          sessionInfoExtra,
          historyNotice,
          historyPaging,
          requests,
          question: pendingRequest?.kind === "elicitation" && pendingCard,
          loading,
          send,
          quoteMessage: (seq) => {
            if (!sessionId) return;
            const row = view.rows.find((item) => item.seq === seq);
            const rawText =
              row && "body" in row && typeof row.body === "string"
                ? row.body
                : row && "text" in row && typeof row.text === "string"
                  ? row.text
                  : "";
            if (!row || !rawText.trim()) return;
            const token = formatInlineQuoteToken(
              JSON.stringify([view.machineId, sessionId]),
              row.id,
              rawText,
              skillLabels,
            );
            if (!prompt.includes(token)) {
              const sep = prompt.length > 0 && !/\s$/.test(prompt) ? " " : "";
              const nextPrompt = `${prompt}${sep}${token} `;
              const nextDraft: Draft = { ...draft, prompt: nextPrompt };
              update(nextDraft);
              scheduleDraftPersist(nextDraft);
              setSelection({
                selectionStart: nextPrompt.length,
                selectionEnd: nextPrompt.length,
                expanded: false,
              });
            }
            requestAnimationFrame(focusComposerEnd);
          },
          quoteReference: handleQuoteReference,
          openHandoff: (targetId) => {
            const row = view.directory?.items.find((item) => item.sessionId === targetId);
            if (view.assistant?.dispatch.connected) {
              setCrossHandoffModal({
                machineId: row?.machineId ?? location.machineId,
                sessionId: targetId,
              });
              return;
            }
            if (targetId !== sessionId) {
              if (row) {
                flushDirtyDraft();
                void run({
                  kind: "openProject",
                  projectId: row.projectId,
                  machineId: row.machineId,
                  sessionId: targetId,
                }).then((ok) => {
                  if (ok) setHandoffModal({ sessionId: targetId });
                });
                return;
              }
            }
            setHandoffModal({ sessionId: targetId });
          },
          harnesses: harnessesPanel,
          generalSettings,
          advancedSettings,
          hiddenSettings: new Set([
            ...(view.assistant?.binding?.capabilities.some(
              (feature) => feature === "context" || feature === "dispatch",
            )
              ? []
              : ["assistant-devices", "assistant-channels"]),
            ...(!bridge.settings || !view.targetKey ? ["general-editor"] : []),
            ...(!bridge.system ? ["general-browser"] : []),
            ...(view.remote ? ["general-service", "general-privacy"] : []),
            ...(view.remote || devRuntime ? ["general-command-link"] : []),
            ...(view.remote || devRuntime || view.mode === "cli" ? ["general-service-reset"] : []),
            ...(devRuntime || !bridge.settings || !view.targetKey
              ? ["general-updates", "about-auto-update"]
              : []),
          ]),
          projectsSettings,
          serviceSettings,
          renderShortcuts,
          aboutSettings,
          permissions: (
            <div className="dailyPermissionsPanel" data-settings-permissions="true">
              <h3>执行权限</h3>
              <h4>授权范围</h4>
              <div className="formGroup">
                <Choice
                  settingId="permissions-default"
                  label="新会话默认权限"
                  description={[
                    {
                      "approval-required": "修改文件或执行命令前先征求你的同意。",
                      "auto-accept-edits": "允许智能体自动修改文件。",
                      auto: "允许智能体自动执行操作，需要确认时会询问你。",
                      "full-access": "完全访问允许智能体直接修改文件和执行命令。",
                    }[effectiveDraftPermission],
                    view.maxRuntimeMode && view.maxRuntimeMode !== "full-access"
                      ? `当前设备或项目权限上限为「${runtimeNames[view.maxRuntimeMode]}」。`
                      : "",
                  ].join("")}
                  items={allowedPermissions.map((id) => runtimeNames[id])}
                  value={runtimeNames[effectiveDraftPermission]}
                  change={(name) => {
                    const nextMode = allowedPermissions.find((key) => runtimeNames[key] === name);
                    if (nextMode) {
                      localStorage.setItem(permissionKey, nextMode);
                      setPermission(nextMode);
                    }
                  }}
                />
                {strategy && (
                  <div className="field" data-setting-id="permissions-current">
                    <span>当前会话</span>
                    <RuntimeModeSelect
                      variant="settings"
                      view={view}
                      projectId={projectId}
                      sessionId={sessionId}
                      draft={draft}
                      update={update}
                      disabled={blocked}
                      act={run}
                    />
                  </div>
                )}
              </div>
              <MachinePermissionsSection
                bridge={bridge}
                view={view}
                busy={busy}
                onToast={pushToast}
              />
            </div>
          ),
          composer: {
            targetKey: view.targetKey,
            projectId,
            sessionId,
            skillLabels,
            skillCatalog,
            picker: {
              ...picker,
              catalog: sessionId
                ? modelCatalog.filter((m) => m.harnessId === activeHarnessId)
                : modelCatalog,
            },
            activeHarnessId,
            subscription,
            compact:
              sessionId &&
              view.connected &&
              view.detail === "ready" &&
              strategy?.capabilities?.compactContext &&
              !strategy.settled
                ? () => void run({ kind: "compact", projectId, sessionId })
                : undefined,
            attach: () => {
              void run({ kind: "attachFile", ...target });
            },
            pasteAttachment: () => {
              void run({ kind: "pasteAttachment", ...target });
            },
            onPaste: handleComposerPaste,
            onDragEnterFiles: flushDirtyDraft,
            pastedTexts,
            removePastedText: (index) => {
              const nextPasted = pastedTexts.filter((_, i) => i !== index);
              const nextDraft: Draft = {
                ...draft,
                pastedTexts: nextPasted.length ? nextPasted : undefined,
              };
              update(nextDraft);
              scheduleDraftPersist(nextDraft);
            },
            messageReferences,
            removeMessageReference: (seq) => {
              if (!sessionId) return;
              void run({ kind: "removeReference", projectId, sessionId, seq });
            },
            canSendOverride: canWaitForConnection
              ? undefined
              : toolsBlocked ||
                  uploadsBlocked ||
                  isCatalogPending ||
                  draftPermissionBlockedReason ||
                  !view.connected ||
                  (sessionId && view.detail !== "ready")
                ? false
                : undefined,
            disableAttachments: !projectId,
            sendButtonLabel: canWaitForConnection
              ? "等待连接后发送"
              : !view.connected
                ? "设备离线，暂时无法发送"
                : isCatalogPending
                  ? "加载智能体中…"
                  : undefined,
            removeAttachment: (attachmentId) => {
              void run({ kind: "removeAttachment", ...target, attachmentId });
            },
            complete: async ({ kind, query }) => {
              if (!view.targetKey || !complete) return [];
              const draftWorktreeId =
                !sessionId && workspaceChoice.kind === "existing"
                  ? workspaceChoice.worktreeId
                  : view.composer?.worktreeId;
              const items = await complete({
                projectId,
                ...(sessionId ? { sessionId } : {}),
                targetKey: view.targetKey,
                ...(draftWorktreeId ? { worktreeId: draftWorktreeId } : {}),
                harnessId: activeHarnessId,
                kind,
                query,
              });
              // The composer builds its own actions from live session capabilities.
              return kind === "slash" ? items.filter((item) => item.kind !== "command") : items;
            },
            path: effectivePath,
            isWorktree: effectiveIsWorktree,
            branchControl: sessionId ? branchControl : null,
            controls: (
              <>
                {pendingUploadCount > 0 && (
                  <span role="status">正在上传 {pendingUploadCount} 个附件</span>
                )}
                {failedFiles.map((file) => (
                  <button
                    key={file.id}
                    type="button"
                    onClick={() =>
                      void run({ kind: "retryAttachment", ...target, attachmentId: file.id })
                    }
                  >
                    重试上传 {file.filename}
                  </button>
                ))}
                <CascadingModelPicker {...picker} />
              </>
            ),
            canStop: !!view.stopTarget && !busy,
          },
          change: ({ draft: nextPrompt, selectionStart, selectionEnd, expanded }) => {
            if (nextPrompt !== undefined) {
              const prevAttIds = extractInlineAttachmentIds(prompt);
              const nextAttIds = extractInlineAttachmentIds(nextPrompt);
              for (const f of files) {
                const removedByPlaceholder = prevAttIds.has(f.id) && !nextAttIds.has(f.id);
                const removedByRealPath = f.inlineToken
                  ? prompt.includes(f.inlineToken) && !nextPrompt.includes(f.inlineToken)
                  : hasRealPathTokenForFile(prompt, f.filename) &&
                    !hasRealPathTokenForFile(nextPrompt, f.filename);
                if (removedByPlaceholder || removedByRealPath) {
                  void run({ kind: "removeAttachment", ...target, attachmentId: f.id });
                }
              }
              const nextPasteIds = extractInlinePasteIds(nextPrompt);
              update((prev) => {
                const prevPasted = prev.pastedTexts ?? [];
                const keptPasted =
                  prevPasted.length > 0 && extractInlinePasteIds(prev.prompt).size > 0
                    ? prevPasted.filter((_, idx) => nextPasteIds.has(idx + 1))
                    : prevPasted;
                const updatedDraft: Draft = {
                  ...prev,
                  prompt: nextPrompt,
                  pastedTexts: keptPasted.length > 0 ? keptPasted : undefined,
                };
                scheduleDraftPersist(updatedDraft);
                return updatedDraft;
              });
            }
            setSelection((prev) => ({
              selectionStart: selectionStart ?? prev.selectionStart,
              selectionEnd: selectionEnd ?? prev.selectionEnd,
              expanded: expanded ?? prev.expanded,
            }));
          },
          stop: () => {
            if (view.stopTarget) {
              setStoppingTurnId(view.stopTarget.turnId);
              void run({ kind: "stop", ...view.stopTarget }).then((ok) => {
                if (!ok) setStoppingTurnId(null);
              });
            }
          },
          create: () => {
            flushDirtyDraft();
            setActiveSurface("coding");
            const id = projectId || view.projects[0]?.id;
            if (id) void run({ kind: "newSession", projectId: id });
          },
          draftRows: (view.sessionDrafts ?? []).map((row) => ({
            id: row.id,
            title: row.text,
            project: { name: row.project, device: row.machine },
            time: new Date(row.updatedAt).toLocaleTimeString("zh-CN", {
              hour: "2-digit",
              minute: "2-digit",
            }),
            selected: row.id === view.activeDraftId && activeSurface === "coding",
            targetKey: view.targetKey,
            resume: () => {
              flushDirtyDraft();
              setActiveSurface("coding");
              if (row.id !== view.activeDraftId)
                void run({ kind: "draftAction", action: "resume", id: row.id });
            },
            discard: () => (row.running ? setDiscardId(row.id) : void discard(row.id)),
          })),
          draftControls:
            !sessionId &&
            (projects.length > 0 || Boolean(view.remote)) &&
            !submitting &&
            !view.pending &&
            !view.failed &&
            !view.rows.length &&
            !view.requests?.length ? (
              <DraftControls
                locations={locations.length ? locations : [location]}
                location={location}
                projectId={projectId}
                disabled={blocked}
                branch={!sessionId ? branchControl : null}
                add={canAdd && !view.remote ? () => void run({ kind: "pick" }) : undefined}
                reconnect={
                  view.hubStatus === "offline"
                    ? () => void run({ kind: "reconnectHub" })
                    : undefined
                }
                choose={(machine, root) => {
                  if (machine.machineId === location.machineId && root?.id === projectId) return;
                  flushDirtyDraft();
                  if (!view.activeDraftId) {
                    void run(
                      root
                        ? {
                            kind: "startSession",
                            machineId: machine.machineId,
                            projectId: root.id,
                            projectPath: root.path,
                          }
                        : { kind: "startMachineSession", machineId: machine.machineId },
                    );
                    return;
                  }
                  void run({
                    kind: "moveDraft",
                    machineId: machine.machineId,
                    projectId: root?.id ?? "",
                  });
                }}
              />
            ) : null,
          select: (id) => {
            if (id === "mind") {
              openAssistantView();
              return;
            }
            if (id === "kanban") {
              openKanbanGuarded(undefined);
              return;
            }
            const creation = view.sessionCreations?.find(
              (item) => `creation:${item.machineId}:${item.id}` === id,
            );
            if (creation) {
              setActiveSurface("coding");
              if (
                !opening.current &&
                !sessionId &&
                location.machineId === creation.machineId &&
                (view.pendingId === creation.id || view.failed?.id === creation.id)
              ) {
                return;
              }
              flushDirtyDraft();
              void run({
                kind: "openCreation",
                machineId: creation.machineId,
                actionId: creation.id,
              });
              return;
            }
            const row = view.directory?.items.find((item) => item.sessionId === id);
            if (!row) return;
            setActiveSurface("coding");
            if (
              !opening.current &&
              id === sessionId &&
              row.projectId === projectId &&
              row.machineId === location.machineId &&
              view.detail === "ready"
            ) {
              return;
            }
            flushDirtyDraft();
            void run({
              kind: "openProject",
              projectId: row.projectId,
              machineId: row.machineId,
              sessionId: id,
            });
          },
          pendingStatusIds,
          toggleSessionStatus: (id, action) => {
            const changeStatus = () => {
              const kind = action === "settle" ? "settleSession" : "reopenSession";
              const row = view.directory?.items.find((item) => item.sessionId === id);
              const targetProjectId = row?.projectId ?? (id === sessionId ? projectId : undefined);
              if (!targetProjectId) return;

              const sameMachine = !row?.machineId || row.machineId === location.machineId;
              if (sameMachine) {
                void runQuiet(id, { kind, projectId: targetProjectId, sessionId: id });
                return;
              }

              void (async () => {
                const opened = await run({
                  kind: "openProject",
                  projectId: targetProjectId,
                  machineId: row.machineId,
                  sessionId: id,
                });
                if (!opened) return;
                await runQuiet(id, { kind, projectId: targetProjectId, sessionId: id });
              })();
            };
            if (
              action === "settle" &&
              activeSides(
                view,
                id,
                view.directory?.items.find((r) => r.sessionId === id)?.machineId,
              )
            ) {
              setSettleSideChats(() => changeStatus);
            } else changeStatus();
          },
          renameSession: async (id, title) => {
            const row = view.directory?.items.find((item) => item.sessionId === id);
            const targetProjectId = row?.projectId ?? (id === sessionId ? projectId : undefined);
            if (!targetProjectId) return;

            const sameMachine = !row?.machineId || row.machineId === location.machineId;
            if (sameMachine) {
              await runQuiet(id, {
                kind: "renameSession",
                projectId: targetProjectId,
                sessionId: id,
                title,
              });
              return;
            }

            const opened = await run({
              kind: "openProject",
              projectId: targetProjectId,
              machineId: row.machineId,
              sessionId: id,
            });
            if (!opened) return;
            await runQuiet(id, {
              kind: "renameSession",
              projectId: targetProjectId,
              sessionId: id,
              title,
            });
          },
          deleteSession: async (id, confirmedWorktreeId) => {
            const row = view.directory?.items.find((item) => item.sessionId === id);
            const targetProjectId = row?.projectId ?? (id === sessionId ? projectId : undefined);
            if (!targetProjectId) return;

            const deleteIntent: Intent = {
              kind: "deleteSession",
              projectId: targetProjectId,
              sessionId: id,
              confirmed: true,
              ...(confirmedWorktreeId ? { confirmedWorktreeId } : {}),
            };

            const sameMachine = !row?.machineId || row.machineId === location.machineId;
            if (sameMachine) {
              await runQuiet(id, deleteIntent);
              return;
            }

            const opened = await run({
              kind: "openProject",
              projectId: targetProjectId,
              machineId: row.machineId,
              sessionId: id,
            });
            if (!opened) return;
            await runQuiet(id, deleteIntent);
          },
          add: () => {
            if (canAdd) void run({ kind: "pick" });
          },
        }}
      />

      {removingWorktree && projectId && (
        <RemoveWorktreeModal
          worktree={removingWorktree}
          projectId={projectId}
          targetKey={view.targetKey}
          busy={busy}
          conflictError={removingWorktree.conflictError}
          onCancel={() => setRemovingWorktree(null)}
          onConfirm={(force) => {
            const targetWt = removingWorktree;
            void run({
              kind: "removeWorktree",
              projectId,
              worktreeId: targetWt.id,
              confirmed: true,
              ...(force ? { force: true } : {}),
            }).then((ok) => {
              if (ok) {
                if (
                  workspaceChoice.kind === "existing" &&
                  workspaceChoice.worktreeId === targetWt.id
                ) {
                  updateDraftWorkspace({ kind: "main" });
                }
                setRemovingWorktree(null);
              } else {
                setRemovingWorktree((prev) =>
                  prev
                    ? {
                        ...prev,
                        conflictError:
                          "该 Worktree 存在未提交更改或仍被占用，如需继续请勾选「强制移除」后再确认。",
                      }
                    : null,
                );
              }
            });
          }}
        />
      )}

      {(discardId || settleSideChats) && (
        <AlertDialog.Root
          open
          onOpenChange={(open) => {
            if (!open) {
              setDiscardId(undefined);
              setSettleSideChats(undefined);
            }
          }}
        >
          <AlertDialog.Content className="sheet wbDiscardDialog">
            <AlertDialog.Title>{discardId ? "废弃草稿？" : "一起标记完成？"}</AlertDialog.Title>
            <AlertDialog.Description className="wbDiscardBody">
              {discardId
                ? "废弃草稿会同时结束终端中正在运行的进程。"
                : "仍有侧聊正在运行。继续后，主对话和侧聊将一起标记完成。"}
            </AlertDialog.Description>
            <div className="wbDiscardActions">
              <AlertDialog.Cancel asChild>
                <Button variant="secondary">取消</Button>
              </AlertDialog.Cancel>
              <AlertDialog.Action asChild>
                <Button
                  data-discard-draft={discardId}
                  data-target-key={view.targetKey}
                  variant={discardId ? "danger" : "primary"}
                  onClick={() => (discardId ? void discard(discardId, true) : settleSideChats?.())}
                >
                  {discardId ? "结束终端并废弃" : "一起标记完成"}
                </Button>
              </AlertDialog.Action>
            </div>
          </AlertDialog.Content>
        </AlertDialog.Root>
      )}
      {handoffModal && sessionId && handoffModal.sessionId === sessionId && (
        <HarnessSwitchHandoffModal
          sourceTitle={view.session?.title ?? current.title}
          sourceHarnessId={activeHarnessId}
          sourceCwd={path}
          sourceBranch={branch}
          harnesses={view.harnesses}
          initialTargetHarnessId={handoffModal.targetHarnessId}
          initialModelId={handoffModal.modelId}
          workspaceOptions={options?.projectId === projectId ? options : undefined}
          maxRuntimeMode={view.maxRuntimeMode}
          defaultRuntimeMode={strategy?.runtimeMode ?? effectiveDraftPermission}
          preview={
            view.handoffPreview?.sourceSessionId === sessionId
              ? view.handoffPreview.brief
              : undefined
          }
          busy={busy}
          onClose={() => setHandoffModal(null)}
          onCreateBlank={(targetHarnessId, pickedModel) => {
            setHandoffModal(null);
            flushDirtyDraft();
            setDefaultHarnessId(targetHarnessId);
            writeStoredDefaultHarness(targetHarnessId);
            void run({ kind: "newSession", projectId }).then((ok) => {
              if (ok) {
                update({
                  prompt: "",
                  harnessId: targetHarnessId,
                  ...(pickedModel ? { model: pickedModel } : {}),
                });
              }
            });
          }}
          onRequestPreview={(input) => {
            void run({
              kind: "previewHandoff",
              projectId,
              sessionId,
              ...input,
            });
          }}
          onConfirmHandoff={(input) => {
            void run({
              kind: "handoffSession",
              projectId,
              sessionId,
              ...input,
            }).then((ok) => {
              if (ok) {
                setHandoffModal(null);
                pushToast({ message: "已完成交接并打开新会话，原会话历史已保留" });
              }
            });
          }}
        />
      )}
      {crossHandoffModal && view.assistant && (
        <CrossMachineHandoffModal
          key={`${view.assistant.dispatch.token}:${crossHandoffModal.machineId}:${crossHandoffModal.sessionId}`}
          open
          view={view.assistant.dispatch}
          machineId={crossHandoffModal.machineId}
          sessionId={crossHandoffModal.sessionId}
          targetKey={view.targetKey}
          onClose={() => setCrossHandoffModal(null)}
          onDispatch={(action) => runCollaboration({ kind: "dispatch", action })}
          onOpenSession={openSessionRoute}
        />
      )}
      {showOnboarding && (
        <OnboardingModal
          bridge={bridge}
          view={view}
          busy={busy}
          firstRun={Boolean(view.needsSetup)}
          nativePanelOpen={nativePanelOpen}
          devRuntime={devRuntime}
          onIntent={(intent) => run(intent)}
          onProbe={probe}
          onSaveTool={saveToolConfig}
          onRunTerminalAction={bridge.system ? runTerminalAction : undefined}
          onClose={async () => {
            if (view.needsSetup) {
              const next = await runWithView({ kind: "finishSetup" });
              if (!next || next.needsSetup) return;
            }
            setReopenSetup(false);
          }}
          onToast={pushToast}
        />
      )}
    </TerminalProvider>
  );
  return (
    <UpdateProvider bridge={bridge} targetKey={view.targetKey ?? ""} busy={busy} toast={pushToast}>
      <QuoteProvider
        source={JSON.stringify([view.machineId, sessionId])}
        unavailable={() => pushToast({ message: "原消息已不可用" })}
        showMain={() => {
          if (effectiveLayout.right.mode === "maximized")
            persistLayout(setWorkbenchMaximized(effectiveLayout, false));
        }}
        openSide={(source) => {
          const match = sides.find(
            (row) => JSON.stringify([row.machineId, row.sessionId]) === source,
          );
          if (!match || !workbenchTarget) return false;
          if (side.current?.draftId !== match.draftId)
            applyTransition(openSideChat(effectiveLayout, currentTransient, match.draftId));
          return true;
        }}
      >
        <AvatarProvider view={view} bridge={bridge} active={activeSurface === "assistant"}>
          {workbench}
        </AvatarProvider>
      </QuoteProvider>
    </UpdateProvider>
  );
}
