import { Button } from "@koto/design";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { DesktopBridge, Intent, Snapshot, View } from "./access.ts";
import type { CollaborationIntent } from "./assistant-actions.ts";
import { AssistantSurface, resolveSource, sourceOptions } from "./assistant-surface.tsx";
import { Devices } from "./devices.tsx";
import { DispatchPanel, HandoffPanel } from "./dispatch-panel.tsx";
import { fileLocation } from "./file-access.ts";
import { Onboarding } from "./onboarding.tsx";
import { SessionNavigation } from "./session-navigation.tsx";
import { Settings } from "./settings.tsx";
import { Shell } from "./shell.tsx";
import { useWorkspaceCommands } from "./workspace-commands.ts";

const label = {
  enabled: "已启用",
  requiresApproval: "等待批准",
  notRegistered: "未启用",
  notFound: "未安装",
  granted: "已允许",
  denied: "未允许",
  unknown: "未确定",
};

function Status({ bridge }: { bridge: DesktopBridge }) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>();
  const refresh = useCallback(() => {
    setSnapshot(undefined);
    void bridge.readStatus().then(setSnapshot, () => setSnapshot(null));
  }, [bridge]);
  useEffect(refresh, [refresh]);
  return (
    <>
      <h1>本机状态</h1>
      {snapshot ? (
        <dl>
          <dt>本机后台服务</dt>
          <dd>{label[snapshot.service]}</dd>
          <dt>完全磁盘访问权限</dt>
          <dd>{label[snapshot.disk]}</dd>
          <dt>终端自动化</dt>
          <dd>{label[snapshot.automation]}</dd>
          <dt>浏览器</dt>
          <dd>{snapshot.browserCount ? `已找到 ${snapshot.browserCount} 个` : "系统默认"}</dd>
        </dl>
      ) : (
        <p>{snapshot === null ? "无法读取本机状态，请重试" : "正在检查…"}</p>
      )}
      <Button data-check-service="" disabled={snapshot === undefined} onClick={refresh}>
        重新检查
      </Button>
    </>
  );
}
const initial: View = {
  revision: 0,
  connected: false,
  projects: [],
  harnesses: [],
  rows: [],
  detail: "idle",
  pending: false,
};

export function Workspace({ bridge }: { bridge: DesktopBridge }) {
  const [view, setView] = useState(initial);
  const [operation, setOperation] = useState<{ targetKey: string; intent: Intent }>();
  const [statusKey, setStatusKey] = useState(0);
  const update = useCallback(
    (next: View) => setView((current) => (next.revision > current.revision ? next : current)),
    [],
  );
  useEffect(() => {
    const stop = bridge.listen(update);
    void bridge.local({ kind: "read" }).then(update, () => {
      setView((current) =>
        current === initial ? { ...initial, error: "无法读取工作台，请重新打开 Koto。" } : current,
      );
    });
    return stop;
  }, [bridge, update]);

  const { targetKey } = view;
  const busy = !targetKey || operation?.targetKey === targetKey;
  async function run(intent: Intent) {
    if (!targetKey) return;
    if (intent.kind === "startSession" || intent.kind === "switch" || intent.kind === "select")
      commands.coding();
    if (intent.kind !== "loadSessions" && intent.kind !== "draft" && intent.kind !== "strategy")
      setOperation({ targetKey, intent });
    try {
      const result = await bridge.local({ ...intent, targetKey: intent.targetKey ?? targetKey });
      update(result);
      return result;
    } catch {
      setView((current) =>
        current.targetKey === targetKey
          ? {
              ...current,
              error:
                intent.kind === "draft"
                  ? "草稿未保存，请重试。"
                  : "操作未完成，请检查设备连接后重试。",
            }
          : current,
      );
    } finally {
      if (intent.kind === "enable" || intent.kind === "takeover")
        setStatusKey((value) => value + 1);
      if (intent.kind !== "draft")
        setOperation((current) => (current?.intent === intent ? undefined : current));
    }
  }
  async function collaborate(intent: CollaborationIntent) {
    if (!targetKey) throw Error("请先连接 Hub。");
    const result = await bridge.local({ ...intent, targetKey }).catch(() => {
      throw Error("当前连接已经变化，请检查后重试。");
    });
    update(result);
    if (result.assistantError) throw Error(result.assistantError);
  }
  const commands = useWorkspaceCommands(bridge, view, busy, run);
  const appendFile = useRef<((text: string) => boolean) | null>(null);
  const linkContext = useRef({ commands, view });
  useLayoutEffect(() => {
    linkContext.current = { commands, view };
  });
  const fileScope = view.workbench?.scope;
  const openLink = useCallback(
    (url: string) => {
      const { commands, view } = linkContext.current;
      if (view.targetKey !== targetKey || view.workbench?.scope !== fileScope) return;
      if (/^koto:\/\//i.test(url)) {
        const source = resolveSource(sourceOptions(view, commands), url);
        if (source) source.open();
        else commands.report("来源已失效或尚未同步，请刷新后重试。");
        return;
      }
      if (
        !commands.page &&
        bridge.files &&
        view.session &&
        view.workbench &&
        !/^https?:/i.test(url)
      ) {
        const location = fileLocation(url, view.session.cwd);
        if (location) {
          commands.openPage("files", location);
          return;
        }
      }
      if (!targetKey || !bridge.system || !/^https?:\/\//i.test(url)) {
        commands.report("无法打开此链接，请检查地址。");
        return;
      }
      void bridge
        .system({
          kind: "web",
          targetKey,
          url,
          ...(commands.page ? { assistant: true as const } : {}),
        })
        .then((result) => {
          if (result.message) commands.report(result.message);
        })
        .catch(() => commands.report("无法打开此链接，请检查地址。"));
    },
    [bridge, targetKey, fileScope],
  );
  const dispatch = view.assistant && {
    targetKey,
    view: view.assistant.dispatch,
    run: (action: import("@koto/client-core").DispatchAction) =>
      collaborate({ kind: "dispatch", action }),
    onSession: (machineId: string, projectId: string, sessionId: string) =>
      commands.follow({ kind: "session", machineId, projectId, sessionId }),
  };
  if (!targetKey) return view.error ? <p role="alert">{view.error}</p> : <p>正在打开工作台…</p>;
  return (
    <>
      {commands.settings && bridge.settings && (
        <Settings bridge={bridge} run={run} view={view} busy={busy} commands={commands} />
      )}
      <Shell
        appendReference={(text) => {
          if (!appendFile.current?.(text)) commands.report("无法加入草稿，请先回到原会话。");
        }}
        commands={commands}
        view={view}
        bridge={bridge}
        key={targetKey}
        status={
          <>
            {view.assistant && (
              <div>
                <Button size="sm" variant="quiet" onClick={commands.assistant}>
                  {view.assistantName ?? "助理"}
                </Button>
                <Button size="sm" variant="quiet" onClick={() => commands.board()}>
                  任务看板
                </Button>
              </div>
            )}
            <SessionNavigation view={view} run={run} busy={busy} commands={commands} />
            <Devices view={view} busy={busy} onIntent={run} />
            {view.mode !== "remote" && <Status key={statusKey} bridge={bridge} />}
          </>
        }
      >
        {view.notice && <p role="status">{view.notice}</p>}
        {commands.page && view.assistant ? (
          <AssistantSurface
            onLink={openLink}
            view={view}
            assistant={view.assistant}
            commands={commands}
            run={collaborate}
          >
            {dispatch && (
              <DispatchPanel {...dispatch} assistantName={view.assistantName ?? "助理"} />
            )}
          </AssistantSurface>
        ) : (
          <>
            {dispatch && view.machineId && view.sessionId && view.session && (
              <HandoffPanel
                key={view.sessionId}
                {...dispatch}
                onSession={(machineId, projectId, sessionId) =>
                  void commands.openSession({ machineId, projectId, sessionId })
                }
                machineId={view.machineId}
                sessionId={view.sessionId}
              />
            )}
            <Onboarding
              referenceSink={appendFile}
              onPatch={
                bridge.diff && view.workbench
                  ? async (path, diffHash) => {
                      if (!bridge.diff || !view.workbench || !view.targetKey || !view.sessionId)
                        throw Error();
                      const response = await bridge.diff({
                        kind: "inline",
                        path,
                        diffHash,
                        targetKey: view.targetKey,
                        scope: view.workbench.scope,
                        sessionId: view.sessionId,
                      });
                      if (
                        response.kind !== "patch" ||
                        response.patch.truncated ||
                        response.patch.isBinary ||
                        !response.patch.patch
                      )
                        throw Error();
                      return response.patch.patch;
                    }
                  : undefined
              }
              onReview={
                bridge.diff && view.workbench
                  ? () => commands.openPage("diff", undefined, true)
                  : undefined
              }
              onLink={openLink}
              panel={commands.panel}
              complete={bridge.complete}
              status={undefined}
              view={view}
              busy={busy}
              error={view.error}
              onEnable={
                view.mode === "cli" || view.mode === "remote" || view.remote
                  ? undefined
                  : () => void run({ kind: "enable" })
              }
              onConnect={() => void run({ kind: "connect" })}
              onAddProject={() => void run({ kind: "pick" })}
              onSelectProject={(projectId) =>
                void run({
                  kind: view.session || view.pending ? "select" : "newSession",
                  projectId,
                })
              }
              onStop={(target) => void run({ kind: "stop", ...target })}
              onAnswer={(answer) => void run({ kind: "answer", ...answer })}
              onReturnToDraft={(projectId, pendingId) =>
                void run({ kind: "returnToDraft", projectId, pendingId })
              }
              onComposerAction={run}
              onSessionAction={run}
              onDraft={(draft) => void run({ kind: "draft", ...draft })}
              onSend={(input) => void run({ kind: "send", ...input })}
              onPrompt={(input) => void run({ kind: "prompt", ...input })}
              onRefresh={() => void run({ kind: "refresh" })}
            />
          </>
        )}
      </Shell>
    </>
  );
}
