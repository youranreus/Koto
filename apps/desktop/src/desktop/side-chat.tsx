import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import type { DesktopBridge, Intent, View } from "../access.ts";
import {
  CascadingModelPicker,
  ComposerPanel,
  type ComposerPanelProps,
} from "../design/composer-panel.tsx";
import { toolForHarnessId } from "../design/harness-meta.tsx";
import { CodingTurnView } from "../design/message-views.tsx";
import { DelayedStatus } from "../design/waiting.tsx";
import { Choice, RuntimeModeSelect, thinkingLevelName } from "../session-options.tsx";
import { HoistedRequests } from "./approval-card.tsx";
import { ChildCards, ChildProvider } from "./children.tsx";
import { useQuestionDrafts } from "./question-card.tsx";
import { expandSelections, quoteToken, SelectionTools } from "./selection.tsx";
import { useSkillCatalog } from "./use-skill-catalog.ts";

type HistoryItem = NonNullable<NonNullable<View["directory"]>["sides"]>[number];
function running(row: HistoryItem) {
  return row.status === "running" || !!row.pending || row.status === "awaiting_approval";
}
export function activeSides(view: View, id: string, machineId = view.machineId) {
  return (
    view.directory?.sides?.filter(
      (r) => r.machineId === machineId && r.parentSessionId === id && running(r),
    ).length ?? 0
  );
}

export function sideHistory(view: View) {
  return (view.directory?.sides ?? [])
    .filter((row) => row.machineId === view.machineId && row.parentSessionId === view.sessionId)
    .map((row) => ({ ...row, badge: row.pending ? "待处理" : running(row) ? "运行中" : "" }));
}

export function useSideChat(view: View, history: ReturnType<typeof sideHistory>, draftId?: string) {
  const scope = JSON.stringify([view.machineId, view.sessionId]);
  const [queued, setQueued] = useState<Map<string, string[]>>(() => new Map());
  const key = JSON.stringify([scope, draftId]);
  const tokens = queued.get(key);
  const pending = history.filter((row) => row.pending);
  const busy = history.filter(running);
  return {
    current: draftId ? { draftId, tokens: tokens ?? [] } : undefined,
    history,
    attention: pending.length
      ? `${pending.length} 条待处理`
      : busy.length
        ? `${busy.length} 条运行中`
        : "",
    add(id: string, token: string) {
      const target = JSON.stringify([scope, id]);
      setQueued((prev) => new Map(prev).set(target, [...(prev.get(target) ?? []), token]));
    },
    consume() {
      setQueued((prev) => {
        if (!tokens || prev.get(key) !== tokens) return prev;
        const next = new Map(prev);
        next.delete(key);
        return next;
      });
    },
  };
}

type Props = {
  side: ReturnType<typeof useSideChat>;
  parent: View;
  bridge: DesktopBridge;
  insertMain: (token: string) => void;
  run: (intent: Intent) => Promise<boolean>;
  shortcut: ComposerPanelProps["sendShortcut"];
  turns: typeof import("./desktop.tsx").turns;
  ReceiptBanner: React.ComponentType<{
    view: View;
    projectId: string;
    busy: boolean;
    run: (intent: Intent) => Promise<boolean>;
  }>;
  attachmentToken: (id: string, name: string) => string;
};
export function SidePicker({
  side,
  parent,
  run,
  open,
  onDeleted,
}: Pick<Props, "side" | "parent" | "run"> & {
  open: (draftId: string) => void;
  onDeleted: (draftId: string) => void;
}) {
  const [rename, setRename] = useState<string>();
  const [remove, setRemove] = useState<string>();
  const { targetKey, projectId } = parent;
  return (
    <section className="sideHistory" aria-label="侧聊历史">
      <button className="sideNew" type="button" onClick={() => open(crypto.randomUUID())}>
        新建侧聊
      </button>
      <h3>历史侧聊</h3>
      {projectId && (
        <>
          {!side.history.length && "还没有侧聊记录"}
          {side.history.map((r) => (
            <div key={r.sessionId}>
              {rename === r.sessionId ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const title = String(new FormData(e.currentTarget).get("title")).trim();
                    if (title)
                      void run({
                        kind: "renameSession",
                        sessionId: r.sessionId,
                        projectId,
                        title,
                      }).then((ok) => {
                        if (ok) setRename(undefined);
                      });
                  }}
                >
                  <input aria-label="侧聊名称" name="title" defaultValue={r.title} />
                  <button type="submit">保存</button>
                </form>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    open(r.draftId);
                  }}
                >
                  {r.title} ·{" "}
                  {r.pending
                    ? "待处理"
                    : running(r)
                      ? "运行中"
                      : r.status === "failed"
                        ? "失败"
                        : r.status === "interrupted"
                          ? "已中断"
                          : "已结束"}
                </button>
              )}
              {remove === r.sessionId ? (
                <>
                  <button type="button" onClick={() => setRemove(undefined)}>
                    取消
                  </button>
                  <button
                    type="button"
                    data-delete-session={r.sessionId}
                    data-target-key={targetKey}
                    data-project-id={projectId}
                    onClick={() =>
                      void run({
                        kind: "deleteSession",
                        projectId,
                        sessionId: r.sessionId,
                        confirmed: true,
                      }).then((ok) => {
                        if (ok) onDeleted(r.draftId);
                      })
                    }
                  >
                    确认删除
                  </button>
                </>
              ) : (
                <>
                  <button type="button" onClick={() => setRename(r.sessionId)}>
                    重命名
                  </button>
                  <button type="button" onClick={() => setRemove(r.sessionId)}>
                    删除
                  </button>
                </>
              )}
            </div>
          ))}
        </>
      )}
    </section>
  );
}

export function SidePanel(props: Props) {
  const { side, parent, bridge } = props;
  const [retry, refresh] = useState(0);
  const [view, update] = useState<View>();
  const [failed, fail] = useState(false);
  const draftId = side.current!.draftId;
  const row = side.history.find((r) => r.draftId === draftId);
  const { sessionId, targetKey } = parent;
  const recoveryKey = "koto.side.unsaved." + JSON.stringify([parent.machineId, sessionId, draftId]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: retry opens a fresh subscription.
  useEffect(() => {
    if (!bridge.side || !sessionId || !targetKey) {
      fail(true);
      return;
    }
    const query = { sessionId, targetKey, draftId, lease: crypto.randomUUID() };
    let live = true;
    function receive(v?: View) {
      if (live && v?.sideLease === query.lease)
        update((old) =>
          !old || old.sideLease !== query.lease || v.revision >= old.revision ? v : old,
        );
    }
    const off = bridge.listenSide?.(receive);
    void bridge.side({ ...query, close: false }).then(
      (initial) => {
        if (!live) return;
        if (initial?.sideLease !== query.lease) {
          fail(true);
          return;
        }
        receive(initial);
        fail(false);
      },
      () => {
        if (live) fail(true);
      },
    );
    return () => {
      live = false;
      off?.();
      void bridge.side?.({ ...query, close: true }).catch(() => {});
    };
  }, [targetKey, sessionId, draftId, bridge, retry]);
  return (
    <section className="sideChat" data-side-chat="" aria-label="侧聊">
      {row?.limited && (
        <div className="sideHint">只继承了主会话中可用的记录，部分上下文可能缺失。</div>
      )}
      {failed && (
        <div className="sideHint" role="status">
          {parent.connected ? "暂时无法连接侧聊，仍可编辑草稿。" : "设备已离线，仍可编辑草稿。"}
          <button type="button" onClick={() => refresh((n) => n + 1)}>
            重试连接
          </button>
        </div>
      )}
      {view || failed ? (
        <SideBody
          {...props}
          key={view?.sideLease ?? "offline"}
          recoveryKey={recoveryKey}
          view={
            view ?? {
              connected: false,
              projects: [],
              harnesses: parent.harnesses,
              rows: [],
              detail: "idle",
              pending: false,
              revision: 0,
            }
          }
        />
      ) : (
        <DelayedStatus>正在打开侧聊…</DelayedStatus>
      )}
    </section>
  );
}

function SideBody({
  recoveryKey,
  side,
  parent,
  bridge,
  view,
  insertMain,
  shortcut,
  turns,
  attachmentToken,
  ReceiptBanner,
}: Props & { view: View; recoveryKey: string }) {
  const { sessionId, targetKey = "", projectId = "", requests = [], turnActive } = view;
  const target = { projectId, ...(sessionId ? { sessionId } : {}) };
  type Settings = Pick<
    Extract<Intent, { kind: "strategy" }>,
    "runtimeMode" | "model" | "thinkingLevel" | "interactionMode" | "fastMode"
  >;
  const [settings, setSettings] = useState<Settings>(() => {
    const { model, thinkingLevel, runtimeMode, interactionMode, fastMode } = view.composer ?? {};
    return {
      ...(model ? { model } : {}),
      ...(thinkingLevel ? { thinkingLevel } : {}),
      ...(runtimeMode ? { runtimeMode } : {}),
      ...(interactionMode ? { interactionMode } : {}),
      ...(fastMode !== undefined ? { fastMode } : {}),
    };
  });
  const strategy = sessionId ? view.strategy : parent.strategy;
  function configure(patch: Settings) {
    if (sessionId) return void act({ kind: "strategy", projectId, sessionId, ...patch });
    const next = { ...settings, ...patch };
    setSettings(next);
    void act({ kind: "draft", projectId, harnessId, prompt: draft.current, ...next });
  }
  const overrides = sessionId ? {} : settings;
  const harnessId = strategy?.harnessId ?? "";
  const tool = parent.harnesses.find((t) => t.id === harnessId);
  const model = overrides.model ?? strategy?.model ?? tool?.defaultModel;
  const path = parent.session?.cwd ?? "";
  const query = { ...target, targetKey, harnessId };
  const catalog = useSkillCatalog(
    bridge.complete,
    { ...query, kind: "catalog", query: "" },
    path,
    view.connected,
  );
  const [prompt, setPrompt] = useState(() =>
    [view.composer?.prompt, sessionStorage.getItem(recoveryKey)].filter(Boolean).join(" "),
  );
  const draft = useRef(prompt);
  const [expanded, expand] = useState(false);
  const editor = useRef<HTMLTextAreaElement>(null);
  const [error, fail] = useState("");
  const [submission, submitRow] = useState<{
    row: View["rows"][number];
    last: string | undefined;
    steered: boolean;
  }>();
  const sending = !!submission;
  const latest = view.rows.findLast((row) => row.kind === "user")?.id;
  const edits = useRef(0);
  const [folds, fold] = useState<Record<string, boolean>>({});
  const questions = useQuestionDrafts(
    targetKey,
    requests,
    view.connected && view.detail === "ready",
  );
  const files = view.composer?.attachments ?? [];
  const blocked =
    !view.connected ||
    view.pending ||
    !!view.strategy?.settled ||
    !!parent.strategy?.settled ||
    sending ||
    !!(sessionId && view.detail !== "ready");
  async function act(intent: Intent) {
    if (!targetKey) return;
    try {
      const next = await bridge.local({ ...intent, targetKey });
      fail(next.error ?? "");
      return next;
    } catch {
      fail("操作未确认，请重试。");
      return;
    }
  }
  function save(value: string) {
    edits.current++;
    draft.current = value;
    setPrompt(value);
    if (!targetKey) {
      sessionStorage.setItem(recoveryKey, value);
      return;
    }
    sessionStorage.removeItem(recoveryKey);
    void act({
      kind: "draft",
      ...target,
      ...(!sessionId ? { harnessId, ...overrides } : {}),
      prompt: value,
    });
  }
  const insertion = useRef<((token: string) => void) | null>(null);
  function append(token: string) {
    if (insertion.current && token.includes("(#selection-")) {
      insertion.current(token + " ");
      return;
    }
    save([draft.current, token].filter(Boolean).join(" ") + " ");
  }
  const appendFromEvent = useEffectEvent(append);
  const tokens = side.current!.tokens;
  useLayoutEffect(() => {
    if (tokens.length) {
      appendFromEvent(tokens.join(" "));
      side.consume();
    }
  }, [tokens, side.consume]);
  const priorFiles = useRef(new Set<string>());
  useEffect(() => {
    for (const file of files) {
      const token = attachmentToken(file.id, file.filename);
      if (!priorFiles.current.has(file.id) && !draft.current.includes(token))
        appendFromEvent(token);
    }
    priorFiles.current = new Set(files.map((f) => f.id));
  }, [files, attachmentToken]);
  async function submit() {
    if (blocked || !tool || (!prompt.trim() && !files.length)) return;
    const version = edits.current;
    draft.current = "";
    setPrompt("");
    const message = {
      prompt: expandSelections(prompt),
      ...(files.length ? { attachmentIds: files.map((f) => f.id) } : {}),
    };
    submitRow({
      last: latest,
      steered: !!turnActive,
      row: {
        kind: "user",
        text: message.prompt,
        id: "pending",
        timestamp: Date.now(),
        attachments: files.map(({ id, filename }) => ({ id, filename })),
      },
    });
    const next = await act(
      sessionId
        ? {
            kind: "prompt",
            sessionId,
            ...message,
            ...(turnActive ? { deliveryMode: "steer" } : {}),
          }
        : { kind: "send", projectId, harnessId, ...message },
    );
    if ((!next || next.error) && !next?.failed && !next?.pending && edits.current === version) {
      draft.current = prompt;
      setPrompt(prompt);
    }
    if (next && !next.error && edits.current === version) sessionStorage.removeItem(recoveryKey);
    submitRow(undefined);
  }
  async function edit(intent: Intent) {
    const version = edits.current;
    const next = await act(intent);
    if (next && !next.error && edits.current === version) {
      sessionStorage.removeItem(recoveryKey);
      draft.current = next.composer?.prompt ?? "";
      setPrompt(draft.current);
    }
    return !!next && !next.error;
  }
  const scroll = useRef<HTMLDivElement>(null);
  const position =
    "koto.side.scroll." +
    JSON.stringify([parent.machineId, parent.sessionId, side.current!.draftId]);
  const top = useRef(sessionStorage.getItem(position));
  useLayoutEffect(() => {
    const el = scroll.current;
    if (el) el.scrollTop = top.current === null ? el.scrollHeight : Number(top.current);
  });
  const preview =
    submission && !view.pending && !view.failed && latest === submission.last
      ? submission.row
      : undefined;
  const unknown =
    view.pending && (!sending || !view.connected || !!view.returnableId || !!view.manualReturnId);
  const failedId = view.failed?.id;
  const entries = turns(
    preview ? { ...view, rows: [...view.rows, preview] } : view,
    catalog.labels,
    {
      optimisticSteerRowId: submission?.steered ? preview?.id : undefined,
      startingLabel:
        !sessionId || view.session?.harnessLoaded === false
          ? `正在启动 ${tool?.name ?? "智能体"}`
          : undefined,
      watchedTurnIds: new Set(),
      isStopping: false,
      isSendingPending: !unknown && (sending || view.pending),
      busy: sending,
    },
  );
  const source = JSON.stringify([view.machineId, sessionId]);
  const unavailable = blocked || !!turnActive;
  return (
    <ChildProvider view={view} bridge={bridge} visible side>
      <SelectionTools
        side
        source={source}
        actions={[
          { label: "引用", insert: append },
          { label: "添加到主会话", insert: insertMain },
        ]}
      />
      <div
        className="sideScroll"
        ref={scroll}
        onScroll={(e) => {
          const el = e.currentTarget;
          top.current =
            el.scrollHeight - el.scrollTop - el.clientHeight <= 20 ? null : String(el.scrollTop);
          if (top.current === null) sessionStorage.removeItem(position);
          else sessionStorage.setItem(position, top.current);
        }}
      >
        {!sessionId && !view.pending && !sending && (
          <div className="sideHint">
            首次发送时继承主会话上下文。两边共用项目文件，同时修改可能产生冲突。
          </div>
        )}
        <div className="codingTranscript">
          {!entries.length && <ChildCards />}
          {entries.map((turn, index) => (
            <CodingTurnView
              key={turn.id}
              sessionId={sessionId ?? targetKey}
              turn={turn}
              agentFontSize={15}
              foldOverrides={folds}
              onToggleFold={(key, next) => fold((old) => ({ ...old, [key]: next }))}
              callbacks={{
                sessionKind: "coding",
                onQuoteReference: (label, snippet) => append(quoteToken(source, snippet ?? label)),
              }}
              isLatestTurn={index === entries.length - 1}
            />
          ))}
        </div>
      </div>
      {!targetKey ? null : !view.connected ? (
        <div className="sideHint">设备已离线</div>
      ) : view.detail === "failed" || view.historyTruncated ? (
        <button type="button" onClick={() => void act({ kind: "refresh" })}>
          {view.historyTruncated ? "加载更早的记录" : "重新同步"}
        </button>
      ) : view.detail === "loading" ? (
        <DelayedStatus>正在同步…</DelayedStatus>
      ) : null}
      {unknown && (
        <ReceiptBanner
          view={view}
          projectId={projectId}
          busy={sending}
          run={async (intent) =>
            intent.kind === "returnToDraft" ? edit(intent) : !!(await act(intent))
          }
        />
      )}
      {failedId && (
        <>
          <button
            type="button"
            onClick={() => void edit({ kind: "editFailed", ...target, failedId })}
          >
            退回编辑
          </button>
          <button
            type="button"
            onClick={() => void act({ kind: "retryFailed", ...target, failedId })}
          >
            重试发送
          </button>
        </>
      )}
      <HoistedRequests
        requests={requests}
        questionDrafts={questions}
        disabled={blocked}
        offline={!view.connected}
        onAnswer={(answer) => act({ kind: "answer", ...answer })}
      />
      <ComposerPanel
        sessionId={targetKey}
        sessionKind="coding"
        assistantName=""
        device=""
        draft={prompt}
        selectionStart={prompt.length}
        selectionEnd={prompt.length}
        attachments={(sending || view.pending ? [] : files).map((f) => ({
          id: f.id,
          name: f.filename,
          kind: "file",
        }))}
        references={[]}
        expanded={expanded}
        model={model ?? ""}
        effort={overrides.thinkingLevel ?? strategy?.thinkingLevel ?? ""}
        usage={{}}
        isRunning={!!turnActive}
        disabled={sending || view.pending}
        sendShortcut={shortcut}
        pendingApproval={null}
        queuedApprovalsBehind={0}
        draftRef={editor}
        insertReferenceRef={insertion}
        onChangeDraft={(value) => {
          for (const f of files)
            if (
              prompt.includes(attachmentToken(f.id, f.filename)) &&
              !value.includes(attachmentToken(f.id, f.filename))
            )
              void act({ kind: "removeAttachment", ...target, attachmentId: f.id });
          save(value);
        }}
        onChangeSelection={() => {}}
        onChangeExpanded={expand}
        onAddAttachment={() => {}}
        onRemoveAttachment={() => {}}
        onAddReference={append}
        onRemoveReference={() => {}}
        onChangeModel={() => {}}
        onChangeEffort={() => {}}
        onSend={() => void submit()}
        onSteer={() => void submit()}
        onStop={() => {
          if (view.stopTarget) void act({ kind: "stop", ...view.stopTarget });
        }}
        onRespondApproval={() => {}}
        connected={{
          ...target,
          targetKey,
          editorLabel: "侧聊输入框",
          attach: () => void act({ kind: "attachFile", ...target }),
          onPaste: (e) => {
            if (e.clipboardData.files.length || e.clipboardData.types.includes("image/png")) {
              e.preventDefault();
              void act({ kind: "pasteAttachment", ...target });
            }
          },
          removeAttachment: (attachmentId) =>
            void act({ kind: "removeAttachment", ...target, attachmentId }),
          skillLabels: catalog.labels,
          skillCatalog: catalog,
          complete: async ({ query: text, kind }) =>
            targetKey ? (bridge.complete?.({ ...query, query: text, kind }) ?? []) : [],
          canStop: !!view.stopTarget && !blocked,
          canSendOverride: blocked || !tool || view.importingAttachments ? false : undefined,
          disableAttachments: blocked,
          disableRunningSend: !!turnActive && !strategy?.capabilities?.steerTurn,
          problem: error || view.error,
          path,
          branchControl: null,
          hideUsage: true,
          footerLeft: strategy ? (
            <>
              <RuntimeModeSelect
                view={view}
                projectId={projectId}
                sessionId={sessionId}
                draft={{
                  prompt,
                  harnessId,
                  runtimeMode: overrides.runtimeMode ?? strategy.runtimeMode,
                }}
                update={({ runtimeMode }) => configure({ runtimeMode })}
                disabled={unavailable}
                act={(i) => void act(i)}
              />
              {(strategy.interactionMode ||
                (!sessionId && ["codex", "claude"].includes(harnessId))) && (
                <Choice
                  variant="composer"
                  label="交互模式"
                  value={overrides.interactionMode ?? strategy.interactionMode ?? "default"}
                  items={[
                    { id: "default", name: "默认" },
                    { id: "plan", name: "计划" },
                  ]}
                  disabled={unavailable}
                  onChange={(v) =>
                    configure({
                      interactionMode: v === "plan" ? "plan" : "default",
                    })
                  }
                />
              )}
            </>
          ) : null,
          controls:
            tool && strategy ? (
              <CascadingModelPicker
                sessionKind="coding"
                tool={toolForHarnessId(harnessId)}
                model={model ?? ""}
                effort={overrides.thinkingLevel ?? strategy.thinkingLevel ?? ""}
                disabled={unavailable}
                {...(tool.models.some((m) => m.id === model && m.supportsFastMode)
                  ? { fastMode: overrides.fastMode ?? !!strategy.fastMode }
                  : {})}
                catalog={tool.models.map((m) => ({ ...m, harness: tool.name, harnessId }))}
                levels={(tool.models.find((m) => m.id === model)?.levels ?? strategy.levels).map(
                  (l) => ({
                    value: l.value,
                    label: thinkingLevelName(l.value, l.label),
                  }),
                )}
                onChangeFastMode={(fastMode) => configure({ fastMode })}
                onChangeModel={(model) => configure({ model })}
                onChangeEffort={(thinkingLevel) => configure({ thinkingLevel })}
              />
            ) : (
              tool?.name
            ),
        }}
      />
    </ChildProvider>
  );
}
