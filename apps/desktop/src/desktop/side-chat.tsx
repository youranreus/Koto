import { Button, Icon } from "@koto/design";
import { quoteToken } from "@koto/protocol/message-quote";
import {
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { DesktopBridge, Intent, View } from "../access.ts";
import { composerUsage } from "../design/composer-logic.ts";
import {
  CascadingModelPicker,
  ComposerPanel,
  type ComposerPanelProps,
  type ModelPickerProps,
} from "../design/composer-panel.tsx";
import { documentMedia } from "../design/document-media.tsx";
import { toolForHarnessId } from "../design/harness-meta.tsx";
import { snapshotRenderer } from "../design/inline-snapshot.tsx";
import { CodingTurnView } from "../design/message-views.tsx";
import { captureReadingAnchor, type ReadingAnchor, readingTop } from "../design/reading-anchor.ts";
import { DelayedStatus } from "../design/waiting.tsx";
import { thinkingLevelName } from "../session-options.tsx";
import { HoistedRequests } from "./approval-card.tsx";
import { ChildCards, ChildProvider, TranscriptActions } from "./children.tsx";
import { useQuestionDrafts } from "./question-card.tsx";
import { formatInlineQuoteToken, SelectionTools } from "./selection.tsx";
import { sessionUsageSource } from "./usage-source.ts";
import { HistoryTopDivider, useHistoryAutoLoad } from "./use-history-auto-load.tsx";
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
  return (view.directory?.sides ?? []).filter(
    (row) => row.machineId === view.machineId && row.parentSessionId === view.sessionId,
  );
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
  branch: string | undefined;
  device: string;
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
  onDeleted: (draftId: string, sessionId: string) => void;
}) {
  const [action, setAction] = useState<{ id: string; kind: "rename" | "delete" }>();
  const selectTitle = useCallback((input: HTMLInputElement | null) => {
    input?.select();
  }, []);
  const { targetKey, projectId } = parent;
  const create = (
    <Button variant="primary" size="sm" onClick={() => open(crypto.randomUUID())}>
      <Icon name="plus" size="sm" />
      新建侧聊
    </Button>
  );
  return (
    <section className="sideHistory" aria-label="侧聊历史">
      {side.history.length ? (
        <div className="sideHistoryHeader">
          <h3>历史侧聊</h3>
          {create}
        </div>
      ) : (
        <div className="sideHistoryEmpty">
          <Icon name="messages-square" size="lg" />
          <h3>还没有侧聊记录</h3>
          {create}
        </div>
      )}
      {projectId &&
        side.history.map((r) => {
          const mode = action?.id === r.sessionId ? action.kind : undefined;
          return (
            <div className="sideHistoryRow" key={r.sessionId}>
              {mode === "rename" ? (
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
                        if (ok) setAction((current) => (current === action ? undefined : current));
                      });
                  }}
                >
                  <input
                    aria-label="侧聊名称"
                    name="title"
                    defaultValue={r.title}
                    ref={selectTitle}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") {
                        e.stopPropagation();
                        setAction(undefined);
                      }
                    }}
                  />
                  <Button
                    size="sm"
                    variant="ghost"
                    shape="square"
                    type="submit"
                    aria-label="保存"
                    title="保存"
                  >
                    <Icon name="check" size="sm" />
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    shape="square"
                    aria-label="取消"
                    title="取消"
                    onClick={() => setAction(undefined)}
                  >
                    <Icon name="x" size="sm" />
                  </Button>
                </form>
              ) : (
                <>
                  <button
                    className="sideHistoryTitle"
                    type="button"
                    title={r.title}
                    onClick={() => open(r.draftId)}
                  >
                    {r.title}
                  </button>
                  {mode === "delete" ? (
                    <>
                      <Button size="sm" variant="ghost" onClick={() => setAction(undefined)}>
                        取消
                      </Button>
                      <Button
                        size="sm"
                        variant="danger"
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
                            if (ok) onDeleted(r.draftId, r.sessionId);
                          })
                        }
                      >
                        确认删除
                      </Button>
                    </>
                  ) : (
                    <div className="sideHistoryActions">
                      <Button
                        size="sm"
                        variant="ghost"
                        shape="square"
                        aria-label="重命名"
                        title="重命名"
                        onClick={() => setAction({ kind: "rename", id: r.sessionId })}
                      >
                        <Icon name="pencil" size="sm" />
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        shape="square"
                        aria-label="删除"
                        title="删除"
                        onClick={() => setAction({ kind: "delete", id: r.sessionId })}
                      >
                        <Icon name="trash" size="sm" />
                      </Button>
                    </div>
                  )}
                </>
              )}
            </div>
          );
        })}
    </section>
  );
}

export function SidePanel(props: Props) {
  const { side, parent, bridge } = props;
  const [retry, refresh] = useState(0);
  const [view, update] = useState<View>();
  const [failed, fail] = useState(false);
  const draftId = side.current!.draftId;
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
  branch,
  device,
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
    "model" | "thinkingLevel" | "fastMode" | "contextWindow"
  >;
  const [settings, setSettings] = useState<Settings>(() => {
    const { model, thinkingLevel, fastMode, contextWindow } = view.composer ?? {};
    return {
      ...(model ? { model } : {}),
      ...(thinkingLevel ? { thinkingLevel } : {}),
      ...(contextWindow ? { contextWindow } : {}),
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
  const submittingRef = useRef(false);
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
    if (submittingRef.current || blocked || !tool || (!prompt.trim() && !files.length)) return;
    submittingRef.current = true;
    try {
      const version = edits.current;
      draft.current = "";
      setPrompt("");
      const message = {
        prompt,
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
    } finally {
      submitRow(undefined);
      submittingRef.current = false;
    }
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
  const reading = useRef<ReadingAnchor | undefined>(undefined);
  useLayoutEffect(() => {
    const el = scroll.current;
    if (el)
      el.scrollTop =
        top.current === null
          ? el.scrollHeight
          : ((reading.current && readingTop(el, reading.current)) ?? Number(top.current));
  });
  useLayoutEffect(() => {
    const el = scroll.current;
    if (!el || !el.firstElementChild) return;
    const observer = new ResizeObserver(() => {
      if (top.current === null) el.scrollTop = el.scrollHeight;
      else if (reading.current && Math.abs(el.scrollTop - Number(top.current)) < 1)
        el.scrollTop = readingTop(el, reading.current) ?? el.scrollTop;
    });
    // The floating composer changes the lane's bottom padding, not its content size.
    observer.observe(el.firstElementChild, { box: "border-box" });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const loadOlderSideHistory = useCallback(() => {
    if (!targetKey) return;
    void bridge.local({ kind: "loadOlderHistory", targetKey }).catch(() => {});
  }, [bridge, targetKey]);
  const sideHistoryControls =
    sessionId && targetKey
      ? {
          hasMore: Boolean(view.historyTruncated),
          loading: Boolean(view.historyLoading),
          error: view.historyError,
          incomplete: Boolean(view.historyIncomplete),
          oldestSeq: view.oldestSeq,
          onLoadOlder: loadOlderSideHistory,
        }
      : undefined;
  const sideHistoryAutoLoad = useHistoryAutoLoad({
    sessionKey: position,
    scrollRef: scroll,
    controls: sideHistoryControls,
    isPinnedToBottom: () => top.current === null,
    onAnchorAdjusted: (nextScrollTop) => {
      top.current = String(nextScrollTop);
      sessionStorage.setItem(position, top.current);
    },
  });
  const preview =
    submission && !view.pending && !view.failed && latest === submission.last
      ? submission.row
      : undefined;
  const isUnsent = Boolean(view.unsentId);
  const failedId = view.failed?.id;
  const inherited = useContext(TranscriptActions);
  const mediaTarget = sessionId ? { targetKey, sessionId, scope: "side" } : undefined;
  const actions = {
    ...inherited,
    renderMedia: documentMedia(
      bridge.files,
      mediaTarget,
      view.session?.cwd ?? path,
      inherited.onZoom,
    ),
    renderHTML: snapshotRenderer(
      bridge.files,
      mediaTarget,
      inherited.htmlTheme ?? "light",
      !!view.connected,
    ),
    onOpenLink: (url: string, title: string) => inherited.onOpenLink?.(url, title, sessionId),
  };
  const entries = turns(
    preview ? { ...view, rows: [...view.rows, preview] } : view,
    catalog.labels,
    {
      files: bridge.files,
      optimisticSteerRowId: submission?.steered ? preview?.id : undefined,
      startingLabel:
        !sessionId || view.session?.harnessLoaded === false
          ? `正在启动 ${tool?.name ?? "智能体"}`
          : undefined,
      watchedTurnIds: new Set(),
      isStopping: false,
      returnUnconfirmed: (pendingId) => void edit({ kind: "returnToDraft", projectId, pendingId }),
      checkReceipt: (pendingId) => void act({ kind: "refresh", pendingId }),
      isSendingPending: !isUnsent && (sending || view.pending),
      busy: sending,
    },
  );
  const source = JSON.stringify([view.machineId, sessionId]);
  const selectedModel = tool?.models.find((m) => m.id === model);
  const picker: ModelPickerProps | undefined =
    tool && strategy
      ? {
          sessionKind: "coding",
          tool: toolForHarnessId(harnessId),
          model: model ?? "",
          effort: overrides.thinkingLevel ?? strategy.thinkingLevel ?? "",
          disabled: blocked,
          ...(selectedModel?.contextWindows
            ? {
                contextWindows: selectedModel.contextWindows,
                defaultEffort: selectedModel.defaultThinkingLevel,
                contextWindow: overrides.contextWindow ?? strategy.contextWindow ?? "default",
                onChangeContextWindow: (contextWindow: string) => configure({ contextWindow }),
              }
            : {}),
          ...(selectedModel?.supportsFastMode
            ? { fastMode: overrides.fastMode ?? !!strategy.fastMode }
            : {}),
          catalog: tool.models
            .filter((m) => m.id === model || !tool.hiddenModels?.includes(m.id))
            .map((m) => ({ ...m, harness: tool.name, harnessId })),
          levels: (selectedModel?.levels ?? strategy.levels).map((l) => ({
            value: l.value,
            label: thinkingLevelName(l.value, l.label),
          })),
          onChangeFastMode: (fastMode) => configure({ fastMode }),
          onChangeModel: (model) =>
            configure({
              model,
              contextWindow:
                tool.models.find((m) => m.id === model)?.preferredContextWindow ?? "default",
              ...(!tool.models.find((m) => m.id === model)?.supportsFastMode
                ? { fastMode: false }
                : {}),
            }),
          onChangeEffort: (thinkingLevel) => configure({ thinkingLevel }),
        }
      : undefined;
  return (
    <ChildProvider view={view} bridge={bridge} visible callbacks={actions}>
      <SelectionTools
        side
        source={source}
        paging={sideHistoryControls}
        actions={[
          { label: "引用", insert: append },
          { label: "添加到主会话", insert: insertMain },
        ]}
      />
      <div
        className="sideScroll"
        ref={scroll}
        onWheel={(e) => {
          if (e.deltaY < 0) sideHistoryAutoLoad.onIntentUp();
        }}
        onScroll={(e) => {
          const el = e.currentTarget;
          top.current =
            el.scrollHeight - el.scrollTop - el.clientHeight <= 20 ? null : String(el.scrollTop);
          reading.current =
            top.current === null ? undefined : captureReadingAnchor(e.currentTarget);
          if (top.current === null) sessionStorage.removeItem(position);
          else sessionStorage.setItem(position, top.current);
          sideHistoryAutoLoad.onScroll();
        }}
      >
        <div className="lane">
          <div className="codingTranscript">
            {sideHistoryControls && (
              <HistoryTopDivider
                hasMore={sideHistoryControls.hasMore}
                delayedLoading={sideHistoryAutoLoad.delayedLoading}
                error={sideHistoryControls.error}
                incomplete={sideHistoryControls.incomplete}
                reachedBurstLimit={sideHistoryAutoLoad.reachedBurstLimit}
                onRetry={sideHistoryAutoLoad.onManualRetry}
              />
            )}
            {!entries.length && <ChildCards />}
            {entries.map((turn) => (
              <CodingTurnView
                key={turn.id}
                sessionId={sessionId ?? targetKey}
                turn={turn}
                agentFontSize={15}
                foldOverrides={folds}
                onToggleFold={(key, next) => fold((old) => ({ ...old, [key]: next }))}
                callbacks={{
                  ...actions,
                  sessionKind: "coding",
                  onQuoteReference: (label, snippet) =>
                    append(quoteToken(source, snippet ?? label)),
                }}
                onQuoteMessage={(seq) => {
                  const row = view.rows.find((item) => item.seq === seq);
                  if (row?.text)
                    append(
                      formatInlineQuoteToken(source, row.id, row.body ?? row.text, catalog.labels),
                    );
                }}
              />
            ))}
          </div>
        </div>
      </div>
      <ComposerPanel
        aboveComposer={
          <div className="sideNotices">
            {!targetKey ? null : !view.connected ? (
              <div className="sideHint">设备已离线</div>
            ) : view.detail === "failed" ? (
              <button type="button" onClick={() => void act({ kind: "refresh" })}>
                重新同步
              </button>
            ) : view.detail === "loading" ? (
              <DelayedStatus>正在同步…</DelayedStatus>
            ) : null}
            {isUnsent && (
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
          </div>
        }
        sessionId={targetKey}
        sessionKind="coding"
        assistantName=""
        device={device}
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
        usage={composerUsage(view.tokenUsage, view.strategy?.harnessId)}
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
          subscription: sessionUsageSource(view, bridge, tool, model),
          compact:
            sessionId && !blocked && strategy?.capabilities?.compactContext
              ? () => void act({ kind: "compact", projectId, sessionId })
              : undefined,
          complete: async ({ query: text, kind }) =>
            targetKey ? (bridge.complete?.({ ...query, query: text, kind }) ?? []) : [],
          canStop: !!view.stopTarget && !blocked,
          canSendOverride: blocked || !tool || view.importingAttachments ? false : undefined,
          disableAttachments: blocked,
          disableRunningSend: !!turnActive && !strategy?.capabilities?.steerTurn,
          problem: error || view.error,
          path,
          branchControl: branch ? (
            <span className="envTag" title={branch}>
              <Icon name="git-branch" size="sm" motion="parent" />
              <span>{branch}</span>
            </span>
          ) : null,
          picker,
          activeHarnessId: harnessId,
          controls: picker ? <CascadingModelPicker {...picker} /> : tool?.name,
        }}
      />
    </ChildProvider>
  );
}
