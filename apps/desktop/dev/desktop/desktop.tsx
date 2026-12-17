import "../design/style.css";
import "./desktop.css";
import { Button, DropdownMenu, Icon, skillDisplayName } from "@koto/design";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import type { DesktopBridge, Intent, View } from "../../src/access.ts";
import { Failure } from "../../src/onboarding.tsx";
import { runtimeNames } from "../../src/session-actions.ts";
import { type Draft, RuntimeModeSelect, thinkingLevelName } from "../../src/session-options.tsx";
import { CascadingModelPicker, type ComposerPanelProps } from "../design/composer-panel.tsx";
import type { FileChangeEntry } from "../design/conversation-engine.ts";
import { DraftControls } from "../design/draft-controls.tsx";
import { Desktop as DesignDesktop } from "../design/entry.tsx";
import type { CodingTurn } from "../design/message-views.tsx";
import type { Project, Session, Workspace } from "../design/scenes.ts";
import { Choice } from "../design/shared.tsx";
import { blankWorkbench } from "../design/workbench-state.ts";
import type { DevRuntimeControl } from "../dev-ipc.ts";
import { HoistedRequests } from "./approval-card.tsx";
import { resolveActivityStatus, toolActivity } from "./tool-activity.ts";
import { openTranscriptLink } from "./transcript-link.ts";

type Run = (...actions: Intent[]) => Promise<boolean>;

function localizeTurnError(raw?: string): string {
  if (!raw || !raw.trim()) return "执行未完成，请查看具体步骤或重试";
  // Keep readable Chinese error messages; map raw English backend errors to Chinese per docs/agents/ui-copy.md
  if (/[\u4e00-\u9fff]/.test(raw)) return raw;
  if (/timeout|timed out/i.test(raw)) return "响应超时，请稍后重试";
  if (/auth|login|unauthorized|unauthenticated/i.test(raw))
    return "登录状态已失效，请重新登录后重试";
  if (/rate.?limit|quota|429/i.test(raw)) return "请求频率达到上限，请稍后重试";
  if (/network|econn|socket|stream|closed/i.test(raw)) return "连接中断，请检查网络后重试";
  return "执行异常，请展开步骤查看详情或重试";
}

export default function Desktop({
  bridge,
  control,
}: {
  bridge: DesktopBridge;
  control: DevRuntimeControl | undefined;
}) {
  const [view, setView] = useState<View>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [pendingStatusIds, setPendingStatusIds] = useState<ReadonlySet<string>>(() => new Set());
  const [mode, setMode] = useState(control ? "正在连接" : "模拟");
  const lock = useRef(false);
  // Selecting a session publishes an empty feed before its detail arrives.
  // Keep the current window visible until the navigation RPC settles.
  const navigation = useRef<{ latest?: View } | null>(null);
  const receive = useCallback((next: View) => {
    const pending = navigation.current;
    if (pending) {
      if (!pending.latest || pending.latest.revision <= next.revision) pending.latest = next;
      return;
    }
    setView((last) => (last && last.revision > next.revision ? last : next));
  }, []);
  const targetKey = view?.targetKey;
  const run: Run = useCallback(
    async (...actions: Intent[]) => {
      if (lock.current) return false;
      lock.current = true;
      if (
        actions.some(
          ({ kind }) => kind === "openProject" || kind === "newSession" || kind === "startSession",
        )
      )
        navigation.current = {};
      setBusy(true);
      setError("");
      try {
        for (const intent of actions) {
          const next = await bridge.local(
            intent.kind === "read" ? intent : { ...intent, ...(targetKey ? { targetKey } : {}) },
          );
          receive(next);
          if (next.error) {
            setError(next.error);
            return false;
          }
          if (next.failed) return false;
        }
        return true;
      } catch {
        setError("操作未确认，请刷新会话后再试。");
        return false;
      } finally {
        const latest = navigation.current?.latest;
        navigation.current = null;
        if (latest) receive(latest);
        lock.current = false;
        setBusy(false);
      }
    },
    [bridge, receive, targetKey],
  );
  const hasBackgroundRunning = Boolean(
    view?.connected &&
      view.directory?.items.some(
        (row) => row.online !== false && row.running && row.sessionId !== view.sessionId,
      ),
  );
  useEffect(() => {
    if (!hasBackgroundRunning || !control) return;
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
  }, [bridge, control, hasBackgroundRunning, receive, targetKey]);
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
        if (next.error) {
          setError(next.error);
          return false;
        }
        return true;
      } catch {
        setError("操作未确认，请刷新会话后再试。");
        return false;
      } finally {
        setPendingStatusIds((prev) => {
          const copy = new Set(prev);
          copy.delete(sessionIdToMark);
          return copy;
        });
      }
    },
    [bridge, receive, targetKey],
  );
  useEffect(() => {
    const off = bridge.listen(receive);
    void bridge.local({ kind: "read" }).then(receive, () => setError("无法读取会话，请重试。"));
    void control?.getInfo().then(
      (info) => setMode(info.harnessMode === "test" ? "测试智能体" : "本机"),
      () => setMode("连接异常"),
    );
    return off;
  }, [bridge, control, receive]);

  const needsExample = Boolean(control && view?.connected && !view.projects.length);
  useEffect(() => {
    if (needsExample && targetKey) void run({ kind: "pick" });
  }, [run, needsExample, targetKey]);
  async function probe() {
    if (!bridge.settings || !targetKey) return;
    setBusy(true);
    try {
      await bridge.settings({ kind: "probe", targetKey });
      await run({ kind: "read" });
    } catch {
      setError("暂时无法检查 Codex，请确认已安装并登录后重试。");
    } finally {
      setBusy(false);
    }
  }
  const project = view?.projects.find((p) => p.id === view.projectId);
  const tool = view?.harnesses.find((h) => h.id === "codex");
  const unavailable = tool?.unavailable ?? (!tool?.models.length ? "暂无可用模型" : "");
  const path = view?.session?.cwd ?? project?.path;
  const blocked = busy || !!view?.pending || !!view?.turnActive;
  const notice = (
    <>
      {error && (
        <div role="alert" className="warning">
          {error}
          <Button
            disabled={busy}
            onClick={() => run(view?.sessionId ? { kind: "refresh" } : { kind: "read" })}
          >
            刷新
          </Button>
        </div>
      )}
      {!view?.connected ? (
        <div className="warning">
          尚未连接本机后台服务
          <Button
            disabled={busy}
            onClick={() => run(view ? { kind: "connect" } : { kind: "read" })}
          >
            重新连接
          </Button>
        </div>
      ) : needsExample ? (
        <div className="warning">
          正在打开示例项目
          <Button disabled={busy} onClick={() => run({ kind: "pick" })}>
            重试
          </Button>
        </div>
      ) : unavailable ? (
        <div className="warning">
          Codex · {unavailable}，请检查安装和登录状态。
          <Button disabled={busy} onClick={probe}>
            重新检查
          </Button>
        </div>
      ) : null}
    </>
  );
  if (!view) return notice;
  return (
    <ConnectedWindow
      {...{ view, run, runQuiet, pendingStatusIds, notice, mode, blocked, busy }}
      complete={bridge.complete}
      path={path ?? ""}
      projectId={project?.id ?? ""}
      openLink={(href) => openTranscriptLink(control ? bridge : undefined, targetKey, href)}
      canAdd={!!control}
      disabled={
        !project ||
        !view.connected ||
        busy ||
        !!view.pending ||
        !!unavailable ||
        !!view.failed?.id ||
        !!view.strategy?.settled ||
        view.detail === "failed" ||
        view.detail === "loading"
      }
    />
  );
}

export interface ConnectedDesktop {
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
  label: string;
  openLink: (href: string) => Promise<string>;
  canAdd: boolean;
  permissions: ReactNode;
  composer: NonNullable<ComposerPanelProps["connected"]>;
  notice: ReactNode;
  requests: ReactNode;
  loading: ReactNode;
  change: (patch: Partial<Workspace>) => void;
  create: () => void;
  draftControls: ReactNode;
  select: (id: string) => void;
  toggleSessionStatus?: ((id: string, action: "settle" | "reopen") => void) | undefined;
  pendingStatusIds?: ReadonlySet<string> | undefined;
  send: () => void;
  stop: () => void;
  add: () => void;
}

function turns(
  view: View,
  skillLabels: ReadonlyMap<string, string>,
  opts: {
    watchedTurnIds: ReadonlySet<string>;
    isStopping: boolean;
  },
) {
  const pendingToolIds = new Set(
    (view.requests ?? [])
      .map((req) => req.toolCall?.toolCallId)
      .filter((id): id is string => Boolean(id)),
  );
  const result: CodingTurn[] = [];
  for (const row of view.rows) {
    const time = row.startedAtMs ?? row.timestamp ?? Date.now();
    let turn = result.at(-1);
    if (row.kind === "user" || !turn) {
      turn = {
        id: row.id,
        userText: row.kind === "user" ? row.text : "",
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
      if (!row.text.trim()) continue;
      turn.items.push({
        id: row.id,
        kind: "markdown",
        text: row.text,
        streaming: row.status === "running",
        startMs: time,
        ...(row.completedAtMs ? { completedAtMs: row.completedAtMs } : {}),
      });
      turn.completedAtMs = row.timestamp ?? turn.completedAtMs;
      continue;
    }

    if (row.kind !== "step") continue;

    // Handle structured lifecycle events without creating fake "other" tool steps
    if (row.eventKind === "turn_cancelled" || row.eventKind === "turn_interrupted") {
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

    if (row.eventKind === "turn_failed") {
      turn.errorKind = "technical";
      turn.errorMessage = localizeTurnError(row.errorMessage);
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
      if (res?.toolCallId) {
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

  const latest = result.at(-1);
  if (latest) {
    latest.isGenerating = !!(view.turnActive || view.pending);
    latest.isStopping = opts.isStopping && latest.isGenerating;
    latest.isReconnecting = !view.connected && latest.isGenerating;
    latest.awaitingInput = !!view.requests?.length || !view.connected;
    const activeRequest = view.requests?.[0];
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
  return result;
}

function ConnectedWindow({
  complete,
  view,
  run,
  runQuiet,
  pendingStatusIds,
  path,
  projectId,
  disabled,
  notice,
  mode,
  busy,
  blocked,
  openLink,
  canAdd,
}: {
  view: View;
  run: Run;
  runQuiet: (sessionId: string, intent: Intent) => Promise<boolean>;
  pendingStatusIds: ReadonlySet<string>;
  complete: DesktopBridge["complete"];
  path: string;
  projectId: string;
  disabled: boolean;
  notice: ReactNode;
  mode: string;
  busy: boolean;
  blocked: boolean;
  openLink: (href: string) => Promise<string>;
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
  const sessions: Session[] = (view.directory?.items ?? [])
    .filter((row) => row.tool === "Codex")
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
      const runningSinceMs = running
        ? isActiveLive && activeTurnStartedAtMs !== undefined
          ? activeTurnStartedAtMs
          : Number.isFinite(parsedUpdatedAt)
            ? parsedUpdatedAt
            : undefined
        : undefined;
      return {
        id: row.sessionId,
        project: { name: row.project, root: row.projectPath ?? row.path, device: row.machine },
        title: isActiveLive ? (view.session?.title ?? row.title) : row.title,
        tool: "Codex",
        group: attention ? "需要关注" : settled ? "已完成" : "进行中",
        time: new Date(row.updatedAt).toLocaleTimeString("zh-CN", {
          hour: "2-digit",
          minute: "2-digit",
        }),
        directory: row.path,
        branch: row.branch ?? "",
        running,
        runningSinceMs,
        attention,
        online: row.online !== false,
      };
    });
  const current: Session = {
    id: sessionId ?? JSON.stringify([location.machineId, projectId]),
    project,
    title: view.session?.title ?? "新会话",
    tool: "Codex",
    group: view.requests?.length ? "需要关注" : view.strategy?.settled ? "已完成" : "进行中",
    time: "",
    directory: path,
    branch: view.session?.branch ?? "",
    running: Boolean(view.turnActive),
    runningSinceMs: view.turnActive ? activeTurnStartedAtMs : undefined,
    attention: Boolean(view.requests?.length),
    online: view.connected,
  };
  if (sessionId && !sessions.some((s) => s.id === sessionId)) sessions.unshift(current);
  const tool = view.harnesses.find((h) => h.id === "codex");
  const composerKey =
    !sessionId && !view.failed
      ? "draft"
      : JSON.stringify([view.targetKey, projectId, sessionId, view.failed?.id]);
  const [previousComposer, setPreviousComposer] = useState(composerKey);
  const initialDraft = (): Draft => ({
    prompt: view.failed?.prompt ?? (view.pending ? "" : (view.composer?.prompt ?? "")),
    harnessId: "codex",
  });
  const [draft, update] = useState<Draft>(initialDraft);
  const [selection, setSelection] = useState({
    selectionStart: draft.prompt.length,
    selectionEnd: draft.prompt.length,
    expanded: false,
  });
  const strategy = sessionId ? view.strategy : undefined;
  // The machine only steers a turn when the saved strategy still matches it.
  // Commit picker changes after the turn finishes, never before a guide.
  const [nextStrategy, setNextStrategy] = useState<{ model?: string; thinkingLevel?: string }>();
  useEffect(() => {
    if (!sessionId || !nextStrategy || blocked || !view.connected || view.detail !== "ready")
      return;
    setNextStrategy(undefined);
    void run({ kind: "strategy", projectId, sessionId, ...nextStrategy });
  }, [sessionId, nextStrategy, blocked, view.connected, view.detail, projectId, run]);
  const model =
    tool?.models.find(
      (m) => m.id === (nextStrategy?.model ?? strategy?.model ?? draft.model ?? tool.defaultModel),
    ) ?? tool?.models[0];
  const levels =
    !nextStrategy?.model && strategy?.levels.length ? strategy.levels : (model?.levels ?? []);
  const effort =
    nextStrategy?.thinkingLevel ??
    (nextStrategy?.model ? undefined : strategy?.thinkingLevel) ??
    draft.thinkingLevel ??
    "Default";
  const permissionKey = "koto.desktop.defaultPermission";
  const [permission, setPermission] = useState<keyof typeof runtimeNames>(() => {
    const saved = localStorage.getItem(permissionKey);
    return saved && Object.hasOwn(runtimeNames, saved)
      ? (saved as keyof typeof runtimeNames)
      : "full-access";
  });
  const options = view.workspaceOptions;
  useEffect(() => {
    if (projectId && view.connected && !options) void run({ kind: "workspaceOptions", projectId });
  }, [projectId, view.connected, options, run]);
  // A draft has no session to check out against. Resolve the selected branch
  // at send time, without moving the user's main working directory.
  const [choice, setChoice] = useState<{ target: string; name: string }>();
  const draftTarget = JSON.stringify([view.targetKey, location.machineId, projectId, path]);
  const selectedBranch = choice?.target === draftTarget ? choice.name : undefined;
  const alternate =
    !sessionId && selectedBranch && selectedBranch !== options?.currentBranch
      ? selectedBranch
      : undefined;
  const tree = alternate ? options?.worktrees.find((w) => w.branch === alternate) : undefined;
  const branch = sessionId
    ? view.session?.worktreeId
      ? view.session.branch
      : (options?.currentBranch ?? view.session?.branch)
    : (selectedBranch ?? options?.currentBranch);
  const branchControl =
    options?.git && options.projectId === projectId && branch ? (
      <DropdownMenu.Root
        onOpenChange={(open) => {
          if (open) void run({ kind: "workspaceOptions", projectId });
        }}
      >
        <DropdownMenu.Trigger asChild>
          <button
            type="button"
            className="envTag branchPicker"
            aria-label={`切换分支，当前为${branch}`}
            disabled={
              blocked || !!strategy?.settled || (!sessionId && !!view.composer?.attachments?.length)
            }
          >
            <Icon name="git-branch" size="xs" />
            <span>{branch}</span>
            {!sessionId && <Icon name="chevron-down" size="xs" />}
          </button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Content align="start" side={sessionId ? "top" : "bottom"}>
          {Array.from(new Set([branch, ...(options.localBranches ?? [])])).map((name) => (
            <DropdownMenu.Item
              key={name}
              disabled={busy || name === branch}
              onSelect={() => {
                if (sessionId)
                  void run({ kind: "checkoutBranch", projectId, sessionId, branch: name });
                else
                  setChoice(
                    name === options.currentBranch ? undefined : { target: draftTarget, name },
                  );
              }}
            >
              {name}
              {name === branch && <Icon name="check" size="xs" />}
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Root>
    ) : null;
  const [skillLabels, setSkillLabels] = useState(new Map<string, string>());
  // Reset only session-local state before rendering a new target. The shell,
  // navigation history and preferences must survive the switch.
  if (previousComposer !== composerKey) {
    const next = initialDraft();
    setPreviousComposer(composerKey);
    update(next);
    setSelection({
      selectionStart: next.prompt.length,
      selectionEnd: next.prompt.length,
      expanded: false,
    });
    setNextStrategy(undefined);
    setChoice(undefined);
    setSkillLabels(new Map());
  }
  const hasSkills =
    !!view.composer?.prompt?.includes("$") ||
    !!view.failed?.prompt?.includes("$") ||
    view.rows.some((row) => row.kind === "user" && row.text.includes("$"));
  useEffect(() => {
    if (!hasSkills || !complete || !view.connected || !view.targetKey) return;
    let current = true;
    void complete({
      targetKey: view.targetKey,
      projectId,
      ...(sessionId ? { sessionId } : {}),
      harnessId: "codex",
      kind: "catalog",
      query: "",
    }).then(
      (items) => {
        if (current)
          setSkillLabels(
            new Map(
              items.flatMap((item) =>
                item.kind === "skill"
                  ? [[item.label, item.displayName ?? skillDisplayName(item.label)] as const]
                  : [],
              ),
            ),
          );
      },
      () => {},
    );
    return () => {
      current = false;
    };
  }, [complete, hasSkills, view.connected, view.targetKey, projectId, sessionId]);
  const prompt = draft.prompt;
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

  const files = view.composer?.attachments ?? [];
  const selected = files.length ? { attachmentIds: files.map((file) => file.id) } : {};
  const isStopping = Boolean(stoppingTurnId && view.stopTarget?.turnId === stoppingTurnId);
  const workspace: Workspace = {
    ...selection,
    draft: prompt,
    attachments: files.map((file) => ({
      id: file.id,
      name: file.filename,
      kind: /\.(?:png|jpe?g|webp|gif)$/i.test(file.filename) ? "image" : "file",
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
    queue: [],
    codingTurns: turns(view, skillLabels, {
      watchedTurnIds: watchedTurnIdsRef.current,
      isStopping,
    }),
    assistantMessages: [],
    assistantWaiting: "none",
    usage: {
      categories: [],
      reportedTotal: view.tokenUsage?.contextTokens,
      capacity: view.tokenUsage?.modelContextWindow,
      cumulativeTokens: view.tokenUsage?.totalTokens,
    },
    canSteer: !!view.turnActive,
    workbench: blankWorkbench(current.id, path),
  };
  async function send() {
    if (
      disabled ||
      !model ||
      (!prompt.trim() && !files.length) ||
      (sessionId && view.strategy?.harnessId !== "codex")
    )
      return;
    const first = { projectId, harnessId: "codex", model: model.id, prompt };
    const ok = sessionId
      ? await run({ kind: "prompt", sessionId, prompt, ...selected })
      : await run(
          {
            kind: "draft",
            ...first,
            runtimeMode: permission,
            ...(tree
              ? { worktreeId: tree.id }
              : alternate
                ? { createWorktree: { branch: alternate, createBranch: false } }
                : {}),
            ...(draft.thinkingLevel ? { thinkingLevel: draft.thinkingLevel } : {}),
          },
          { kind: "send", ...first, ...selected },
        );
    if (ok) {
      update((current) => (current.prompt === prompt ? { ...current, prompt: "" } : current));
      setSelection({ selectionStart: 0, selectionEnd: 0, expanded: false });
    }
  }
  const loading =
    view.detail === "failed" ? (
      <div className="empty">
        会话已创建，暂时无法加载详情。
        <Button disabled={busy} onClick={() => run({ kind: "refresh" })}>
          重新加载
        </Button>
      </div>
    ) : view.detail === "loading" ? (
      <p>正在加载会话…</p>
    ) : null;
  const requests = (
    <>
      {view.failed && (
        <Failure
          view={view}
          busy={busy}
          failed={view.failed}
          projectId={projectId}
          onComposerAction={run}
          onSessionAction={run}
        />
      )}
      {view.requests && view.requests.length > 0 && (
        <HoistedRequests
          requests={view.requests}
          disabled={busy || isStopping || !view.connected || view.detail !== "ready"}
          offline={!view.connected}
          expired={
            isStopping ||
            !view.turnActive ||
            Boolean(view.stopTarget && view.requests[0]?.turnId !== view.stopTarget.turnId)
          }
          onAnswer={(answer) => run({ kind: "answer", ...answer })}
        />
      )}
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
  return (
    <DesignDesktop
      connected={{
        projects,
        sessions,
        current,
        workspace,
        openLink,
        revision: view.revision,
        requestPending: busy,
        sessionId,
        // An active turn belongs to its session. Navigation only waits for
        // in-flight requests and unconfirmed sends.
        busy: busy || !!view.pending || !view.connected,
        offline: !view.connected,
        label: mode,
        canAdd: canAdd && !view.turnActive,
        disabled,
        notice,
        requests,
        loading,
        send,
        permissions: (
          <>
            <Choice
              label="新会话默认权限"
              items={Object.values(runtimeNames)}
              value={runtimeNames[permission]}
              change={(name) => {
                const mode = (Object.keys(runtimeNames) as (keyof typeof runtimeNames)[]).find(
                  (key) => runtimeNames[key] === name,
                );
                if (mode) {
                  localStorage.setItem(permissionKey, mode);
                  setPermission(mode);
                }
              }}
            />
            {permission === "full-access" && <p>完全访问允许智能体直接修改文件和执行命令。</p>}
            {strategy && (
              <div className="field">
                <span>当前会话</span>
                <RuntimeModeSelect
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
          </>
        ),
        composer: {
          skillLabels,
          attach: () => void run({ kind: "attachFile", ...target }),
          removeAttachment: (attachmentId) =>
            void run({ kind: "removeAttachment", ...target, attachmentId }),
          complete: async ({ kind, query }) => {
            if (!view.targetKey || !complete) return [];
            const items = await complete({
              projectId,
              ...(sessionId ? { sessionId } : {}),
              targetKey: view.targetKey,
              ...(view.composer?.worktreeId ? { worktreeId: view.composer.worktreeId } : {}),
              harnessId: "codex",
              kind,
              query,
            });
            if (kind !== "slash" || items.some((item) => item.kind === "command")) return items;
            // Codex exposes skills but no slash command catalog. These shortcuts
            // insert visible prompt text, never an out-of-band shell action.
            const shortcuts = [
              { label: "review", detail: "请审查当前变更，指出风险和遗漏的测试。" },
              { label: "explain", detail: "请解释这段代码的作用和执行流程。" },
            ]
              .filter(
                (item) => item.label.includes(query.toLowerCase()) || item.detail.includes(query),
              )
              .map((item) => ({ ...item, kind: "command" as const, token: item.detail }));
            return [...shortcuts, ...items];
          },
          path,
          branchControl: sessionId ? branchControl : null,
          controls: (
            <CascadingModelPicker
              sessionKind="coding"
              tool="Codex"
              model={model?.id ?? "暂无模型"}
              effort={effort}
              disabled={disabled}
              deferred={!!nextStrategy}
              catalog={
                tool?.models.map((m) => ({ id: m.id, name: m.name, harness: "Codex" })) ?? []
              }
              levels={levels.map((l) => ({
                value: l.value,
                label: thinkingLevelName(l.value, l.label),
              }))}
              onChangeModel={(model) => {
                if (sessionId && view.turnActive) setNextStrategy({ model });
                else if (sessionId) void run({ kind: "strategy", projectId, sessionId, model });
                else update({ ...draft, model, thinkingLevel: undefined });
              }}
              onChangeEffort={(thinkingLevel) => {
                if (sessionId && view.turnActive)
                  setNextStrategy((prev) => ({ ...prev, thinkingLevel }));
                else if (sessionId)
                  void run({ kind: "strategy", projectId, sessionId, thinkingLevel });
                else update({ ...draft, thinkingLevel });
              }}
            />
          ),
          canStop: !!view.stopTarget && !busy,
        },
        change: ({ draft, selectionStart, selectionEnd, expanded }) => {
          if (draft !== undefined) update((prev) => ({ ...prev, prompt: draft }));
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
          const id = projectId || view.projects[0]?.id;
          if (id) void run({ kind: "newSession", projectId: id });
        },
        draftControls:
          !sessionId &&
          projects.length > 0 &&
          !view.failed &&
          !view.rows.length &&
          !view.requests?.length ? (
            <DraftControls
              locations={locations.length ? locations : [location]}
              location={location}
              projectId={projectId}
              disabled={blocked || files.length > 0}
              branch={branchControl}
              add={canAdd && !view.remote ? () => void run({ kind: "pick" }) : undefined}
              choose={(machine, root) => {
                if (machine.machineId === location.machineId && root.id === projectId) return;
                void run(
                  machine.machineId
                    ? {
                        kind: "startSession",
                        machineId: machine.machineId,
                        projectId: root.id,
                        projectPath: root.path,
                      }
                    : { kind: "newSession", projectId: root.id },
                ).then((ok) => {
                  if (ok && machine.machineId !== location.machineId)
                    update((prev) => ({ prompt: prev.prompt, harnessId: "codex" }));
                });
              }}
            />
          ) : null,
        select: (id) => {
          const row = view.directory?.items.find((item) => item.sessionId === id);
          if (!row) return;
          if (
            id === sessionId &&
            row.projectId === projectId &&
            row.machineId === location.machineId &&
            view.detail === "ready"
          ) {
            return;
          }
          void run({
            kind: "openProject",
            projectId: row.projectId,
            machineId: row.machineId,
            sessionId: id,
          });
        },
        pendingStatusIds,
        toggleSessionStatus: (id, action) => {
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
        },
        add: () => {
          if (canAdd) void run({ kind: "pick" });
        },
      }}
    />
  );
}
