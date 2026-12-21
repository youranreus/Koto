import { Icon } from "@koto/design";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { DesktopBridge, Intent, View } from "./access.ts";
import type { CollaborationIntent } from "./assistant-actions.ts";
import { AssistantSurface, resolveSource, sourceOptions } from "./assistant-surface.tsx";
import { DispatchPanel, HandoffPanel } from "./dispatch-panel.tsx";
import { fileLocation } from "./file-access.ts";
import { Onboarding } from "./onboarding.tsx";
import { SessionNavigation } from "./session-navigation.tsx";
import { Settings } from "./settings.tsx";
import styles from "./shell.module.css";
import { Shell } from "./shell.tsx";
import { SuggestedCommandAction } from "./terminal-dock.tsx";
import { CopyNotice } from "./use-copy-feedback.ts";
import { useWorkspaceCommands } from "./workspace-commands.ts";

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
    if (
      intent.kind === "startMachineSession" ||
      intent.kind === "startSession" ||
      intent.kind === "switch" ||
      intent.kind === "select"
    )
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
    <CopyNotice.Provider value={commands.report}>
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
        busy={busy}
        onAddProject={() => void run({ kind: "pick" })}
        key={targetKey}
        status={
          <>
            {view.assistant && (
              <div className={styles.assistantNav}>
                <button
                  type="button"
                  className={styles.assistantEntry}
                  data-active={commands.page?.kind === "assistant" || undefined}
                  title={`切换到${view.assistantName ?? "助理"}（⌘1）`}
                  onClick={commands.assistant}
                >
                  <span className={styles.assistantAvatar} aria-hidden="true">
                    {Array.from((view.assistantName ?? "助理").trim())[0] ?? "助"}
                  </span>
                  <span className={styles.assistantEntryLabel}>{view.assistantName ?? "助理"}</span>
                  {view.assistant.dispatch.globalLocked && (
                    <small className={styles.lockedHint}>已紧急停止</small>
                  )}
                  {view.assistant.dispatch.proposals.filter((p) => p.status === "pending").length >
                    0 && (
                    <span className={styles.dispatchBadge} data-dispatch-badge="">
                      {
                        view.assistant.dispatch.proposals.filter((p) => p.status === "pending")
                          .length
                      }
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  className={styles.assistantEntry}
                  data-active={commands.page?.kind === "kanban" || undefined}
                  onClick={() => commands.board()}
                >
                  <Icon name="layout-grid" size="sm" />
                  <span className={styles.assistantEntryLabel}>任务看板</span>
                </button>
              </div>
            )}
            <SessionNavigation view={view} run={run} busy={busy} commands={commands} />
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
              renderCommandAction={(command) => <SuggestedCommandAction command={command} />}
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
              onOpenSettings={bridge.settings ? () => commands.showSettings() : undefined}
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
    </CopyNotice.Provider>
  );
}
