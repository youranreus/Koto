import "../design/style.css";
import "./desktop.css";
import { Button, DropdownMenu, Icon, skillDisplayName } from "@koto/design";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import type { DesktopBridge, Intent, View } from "../../src/access.ts";
import { Failure, Request } from "../../src/onboarding.tsx";
import { runtimeNames } from "../../src/session-actions.ts";
import { type Draft, RuntimeModeSelect, thinkingLevelName } from "../../src/session-options.tsx";
import { CascadingModelPicker, type ComposerPanelProps } from "../design/composer-panel.tsx";
import { DraftControls } from "../design/draft-controls.tsx";
import { Desktop as DesignDesktop } from "../design/entry.tsx";
import type { CodingTurn } from "../design/message-views.tsx";
import type { Project, Session, Workspace } from "../design/scenes.ts";
import { Choice } from "../design/shared.tsx";
import { blankWorkbench } from "../design/workbench-state.ts";
import type { DevRuntimeControl } from "../dev-ipc.ts";
import { toolActivity } from "./tool-activity.ts";
import { openTranscriptLink } from "./transcript-link.ts";

type Run = (...actions: Intent[]) => Promise<boolean>;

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
  const [mode, setMode] = useState(control ? "正在连接" : "模拟");
  const lock = useRef(false);
  const receive = useCallback(
    (next: View) => setView((last) => (last && last.revision > next.revision ? last : next)),
    [],
  );
  const targetKey = view?.targetKey;
  const run: Run = useCallback(
    async (...actions: Intent[]) => {
      if (lock.current) return false;
      lock.current = true;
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
        lock.current = false;
        setBusy(false);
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
      key={
        !view.sessionId && !view.failed
          ? "draft"
          : JSON.stringify([view.targetKey, view.projectId, view.sessionId, view.failed?.id])
      }
      {...{ view, run, notice, mode, blocked, busy }}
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
  send: () => void;
  stop: () => void;
  add: () => void;
}

function turns(view: View, skillLabels: ReadonlyMap<string, string>) {
  const result: CodingTurn[] = [];
  for (const row of view.rows) {
    const time = row.timestamp ?? Date.now();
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
      turn.items.push({
        id: row.id,
        kind: "markdown",
        text: row.text,
        streaming: row.status === "running",
        startMs: time,
      });
      turn.completedAtMs = row.timestamp;
    } else if (row.kind === "step") {
      turn.items.push({
        id: row.id,
        ...toolActivity(row),
        status:
          row.status === "running" ||
          (row.toolTitle && row.status === "pending" && !view.requests?.length)
            ? "running"
            : row.status === "failed"
              ? "error"
              : row.status === "pending"
                ? "pending"
                : "done",
        startMs: time,
      });
    }
  }
  const latest = result.at(-1);
  if (latest) {
    latest.isGenerating = !!(view.turnActive || view.pending);
    latest.awaitingInput = !!view.requests?.length || !view.connected;
    const tail = latest.items.at(-1);
    if (
      tail?.kind === "thinking" &&
      tail.status === "running" &&
      (latest.awaitingInput || !latest.isGenerating)
    ) {
      tail.status = "done";
    }
  }
  return result;
}

function ConnectedWindow({
  complete,
  view,
  run,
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
  const sessions: Session[] = (view.directory?.items ?? [])
    .filter((row) => row.tool === "Codex")
    .map((row) => ({
      id: row.sessionId,
      project: { name: row.project, root: row.projectPath ?? row.path, device: row.machine },
      title: row.title,
      tool: "Codex",
      group: row.attention ? "需要关注" : row.settled ? "已完成" : "进行中",
      time: new Date(row.updatedAt).toLocaleTimeString("zh-CN", {
        hour: "2-digit",
        minute: "2-digit",
      }),
      directory: row.path,
      branch: row.branch ?? "",
    }));
  const current: Session = {
    id: sessionId ?? JSON.stringify([location.machineId, projectId]),
    project,
    title: view.session?.title ?? "新会话",
    tool: "Codex",
    group: view.requests?.length ? "需要关注" : "进行中",
    time: "",
    directory: path,
    branch: view.session?.branch ?? "",
  };
  if (sessionId && !sessions.some((s) => s.id === sessionId)) sessions.unshift(current);
  const tool = view.harnesses.find((h) => h.id === "codex");
  const [draft, update] = useState<Draft>(() => ({
    prompt: view.failed?.prompt ?? (view.pending ? "" : (view.composer?.prompt ?? "")),
    harnessId: "codex",
  }));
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
  const branch = sessionId
    ? view.session?.worktreeId
      ? view.session.branch
      : (options?.currentBranch ?? view.session?.branch)
    : undefined;
  const branchControl =
    options?.git && branch && sessionId ? (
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
            disabled={!!view.turnActive || !!view.pending || !!strategy?.settled}
          >
            <Icon name="git-branch" size="xs" />
            <span>{branch}</span>
          </button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Content align="start" side="top">
          {Array.from(new Set([branch, ...(options.localBranches ?? [])])).map((name) => (
            <DropdownMenu.Item
              key={name}
              disabled={busy || name === branch}
              onSelect={() =>
                void run({ kind: "checkoutBranch", projectId, sessionId, branch: name })
              }
            >
              {name}
              {name === branch && <Icon name="check" size="xs" />}
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Root>
    ) : null;
  const [skillLabels, setSkillLabels] = useState(new Map<string, string>());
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
  const files = view.composer?.attachments ?? [];
  const selected = files.length ? { attachmentIds: files.map((file) => file.id) } : {};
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
    codingTurns: turns(view, skillLabels),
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
      {view.requests?.map((r) =>
        r.kind === "unsupported" ? (
          <p key={r.requestId}>暂不支持此操作</p>
        ) : (
          <Request
            key={r.requestId}
            request={r}
            disabled={busy}
            onAnswer={(answer) => run({ kind: "answer", ...answer })}
          />
        ),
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
        sessionId,
        busy: blocked || !view.connected,
        offline: !view.connected,
        label: mode,
        canAdd,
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
          branchControl,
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
          if (view.stopTarget) void run({ kind: "stop", ...view.stopTarget });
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
              branch={
                options?.git && options.projectId === projectId ? options.currentBranch : undefined
              }
              add={canAdd ? () => void run({ kind: "pick" }) : undefined}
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
          if (row)
            void run({
              kind: "openProject",
              projectId: row.projectId,
              machineId: row.machineId,
              sessionId: id,
            });
        },
        add: () => {
          if (canAdd) void run({ kind: "pick" });
        },
      }}
    />
  );
}
