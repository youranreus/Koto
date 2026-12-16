import {
  Button,
  ChoiceGroup,
  ComposerEditor,
  FileIcon,
  Icon,
  Transcript as ReadingLane,
  TextArea,
} from "@koto/design";
import { useEffect, useImperativeHandle, useState } from "react";
import { InlineDiff } from "./diff-review.tsx";
import { codeQuote } from "./file-panel.tsx";
import styles from "./onboarding.module.css";
import {
  decisionLabels,
  type LocalView,
  type OnboardingProps,
  type RequestCard,
} from "./onboarding-types.ts";
import { maxPastes, pasteLimit, pasteSize, pasteThreshold } from "./paste.ts";
import {
  type Draft,
  ModelCascadeSelector,
  RuntimeModeSelect,
  WorkspaceOptionsEditor,
} from "./session-options.tsx";

function sameChoices(a: Draft, b?: Draft) {
  const left = a.createWorktree;
  const right = b?.createWorktree;
  return (
    a.runtimeMode === b?.runtimeMode &&
    a.thinkingLevel === b?.thinkingLevel &&
    a.worktreeId === b?.worktreeId &&
    !!left === !!right &&
    left?.branch === right?.branch &&
    left?.createBranch === right?.createBranch &&
    left?.baseBranch === right?.baseBranch &&
    left?.runSetupCommand === right?.runSetupCommand
  );
}
function editorSession(view: LocalView) {
  return view.composerTarget ? view.composerTarget.sessionId : view.session && view.sessionId;
}
function currentDraft(view: LocalView) {
  const draft = view.composer;
  return draft && draft.projectId === view.projectId && draft.sessionId === editorSession(view)
    ? draft
    : undefined;
}

export function Onboarding(props: OnboardingProps) {
  const { view, busy } = props;
  const [later, setLater] = useState(false);
  const [drafts, setDrafts] = useState(new Map<string, Draft>());
  const project = view.projects.find((item) => item.id === view.projectId);
  const hasDetails = !!view.session;
  const sessionId = editorSession(view);
  const projectTarget = project && JSON.stringify([project.id, project.path]);
  const target = sessionId ? JSON.stringify([projectTarget, sessionId]) : projectTarget;
  const saved = currentDraft(view);
  const draft = target
    ? (drafts.get(target) ?? saved ?? (view.failed?.id ? undefined : view.failed))
    : undefined;
  const complete = props.complete;
  const { targetKey, connected, projectId } = view;
  const harnessId = view.strategy?.harnessId ?? draft?.harnessId;
  const worktreeId = draft && "worktreeId" in draft ? draft.worktreeId : undefined;
  const scope = JSON.stringify([targetKey, target, harnessId, worktreeId]);
  const [catalog, setCatalog] = useState<{ scope: string; names: string[] }>();
  const skillNames = catalog?.scope === scope ? catalog.names : undefined;
  useEffect(() => {
    if (!complete || !targetKey || !projectId || !harnessId || !connected) return;
    let active = true;
    void complete({
      kind: "catalog",
      query: "",
      targetKey,
      projectId,
      harnessId,
      ...(worktreeId && { worktreeId }),
      ...(sessionId && { sessionId }),
    }).then(
      (items) => {
        if (active) setCatalog({ scope, names: items.map((item) => item.label) });
      },
      () => {
        if (active) setCatalog(undefined);
      },
    );
    return () => {
      active = false;
    };
  }, [complete, targetKey, projectId, sessionId, harnessId, worktreeId, connected, scope]);
  useEffect(() => {
    if (!projectTarget || !target || (!hasDetails && !view.pending)) return;
    setDrafts((current) => {
      if (!current.has(projectTarget) && !(view.pending && current.has(target))) return current;
      const next = new Map(current);
      next.delete(projectTarget);
      if (view.pending) next.delete(target);
      return next;
    });
  }, [target, projectTarget, hasDetails, view.pending]);
  // Optimistic input only bridges the round trip. React may batch pending and
  // receipt updates, so a pending render alone cannot invalidate the cache.
  useEffect(() => {
    if (!target || !saved) return;
    setDrafts((current) => {
      const edit = current.get(target);
      if (
        !edit ||
        edit.prompt !== saved.prompt ||
        edit.harnessId !== saved.harnessId ||
        edit.model !== saved.model ||
        !sameChoices(edit, saved) ||
        (edit.pastedTexts?.length ?? 0) !== (saved.pastedTexts?.length ?? 0) ||
        edit.pastedTexts?.some((text, i) => text !== saved.pastedTexts?.[i])
      )
        return current;
      const next = new Map(current);
      next.delete(target);
      return next;
    });
  }, [target, saved]);
  const update = (next: Draft) => {
    if (!project || !target) return;
    setDrafts((current) => new Map(current).set(target, next));
    const { prompt, harnessId, model, pastedTexts } = next;
    props.onDraft?.({
      projectId: project.id,
      ...(sessionId ? { sessionId } : {}),
      prompt,
      ...(harnessId ? { harnessId } : {}),
      ...(model ? { model } : {}),
      ...(!sessionId && next.runtimeMode ? { runtimeMode: next.runtimeMode } : {}),
      ...(!sessionId && next.thinkingLevel ? { thinkingLevel: next.thinkingLevel } : {}),
      ...(!sessionId && next.worktreeId ? { worktreeId: next.worktreeId } : {}),
      ...(!sessionId && next.createWorktree
        ? {
            createWorktree: Object.fromEntries(
              Object.entries(next.createWorktree).filter(([, v]) => v !== undefined),
            ),
          }
        : {}),
      ...(pastedTexts?.length ? { pastedTexts } : {}),
    });
  };
  useImperativeHandle(props.referenceSink, () => (text) => {
    if (
      !sessionId ||
      sessionId !== view.sessionId ||
      !project ||
      !view.connected ||
      !props.onDraft ||
      busy
    )
      return false;
    update({ ...draft, prompt: draft?.prompt ? `${draft.prompt}\n${text}` : text });
    return true;
  });
  const hasSession = Boolean(
    view.failed?.created || view.session || view.pending || view.detail !== "idle",
  );
  const projects = (
    <ChoiceGroup.Root
      aria-label="项目"
      value={project?.id ?? ""}
      onValueChange={props.onSelectProject}
      disabled={busy && !view.pending}
    >
      {view.projects.map((item) => (
        <ChoiceGroup.Item
          key={item.id}
          value={item.id}
          title={item.path}
          aria-label={`${item.name} ${item.path}`}
        >
          {item.name}
        </ChoiceGroup.Item>
      ))}
    </ChoiceGroup.Root>
  );
  const showEditor = Boolean(
    project && (view.pending || view.failed || (sessionId && props.onPrompt)),
  );
  const editor = project && (
    <div className={styles.composerWrap}>
      {view.failed && !view.pending && (
        <Failure key={view.failed.id} {...props} failed={view.failed} projectId={project.id} />
      )}
      <Composer
        key={target}
        {...props}
        skillNames={skillNames}
        draft={draft ?? { prompt: "" }}
        project={project}
        projectId={project.id}
        update={update}
      />
    </div>
  );
  const showWelcome = !view.connected && !project && !hasSession;
  const lane = (
    <div className={showWelcome ? styles.welcomeWrap : styles.lane}>
      {props.error && (
        <p role="alert" className={styles.error}>
          {props.error}
        </p>
      )}
      {showWelcome && (
        <section className={styles.welcomeCard} data-welcome-card="" aria-label="开始使用">
          <div className={styles.welcomeIcon} aria-hidden="true">
            <Icon name={view.remote ? "server-rack" : "laptop"} size="lg" />
          </div>
          {view.remote ? (
            <>
              <h2>连接远程设备</h2>
              {view.machineId ? (
                <>
                  <p>远程设备已断开，重新连接后即可查看项目。</p>
                  <div className={styles.welcomeActions}>
                    <Button variant="primary" disabled={busy} onClick={props.onConnect}>
                      重新连接
                    </Button>
                    {props.onOpenSettings && (
                      <Button variant="quiet" disabled={busy} onClick={props.onOpenSettings}>
                        连接设置
                      </Button>
                    )}
                  </div>
                </>
              ) : (
                <>
                  <p>请在「Hub 与多机」中配对或选择设备，连接后即可查看项目。</p>
                  {props.onOpenSettings && (
                    <div className={styles.welcomeActions}>
                      <Button variant="primary" disabled={busy} onClick={props.onOpenSettings}>
                        打开设置
                      </Button>
                    </div>
                  )}
                </>
              )}
            </>
          ) : later ? (
            <>
              <h2>稍后完成设置</h2>
              <p>准备好后可随时连接本机后台服务并添加项目文件夹。</p>
              <div className={styles.welcomeActions}>
                <Button variant="primary" onClick={() => setLater(false)}>
                  继续设置
                </Button>
              </div>
            </>
          ) : (
            <>
              <h2>在这台 Mac 上开始</h2>
              <p>连接本机后台服务，选择项目文件夹后即可新建会话。</p>
              <div className={styles.welcomeActions}>
                <Button variant="primary" disabled={busy} onClick={props.onConnect}>
                  连接本机
                </Button>
                {props.onEnable && (
                  <Button disabled={busy} onClick={props.onEnable}>
                    启用本机后台服务
                  </Button>
                )}
                <Button variant="quiet" disabled={busy} onClick={() => setLater(true)}>
                  稍后设置
                </Button>
              </div>
            </>
          )}
        </section>
      )}
      {props.status !== undefined &&
        (hasSession || !view.connected) &&
        view.projects.some((item) => item.id !== project?.id) &&
        projects}
      {hasSession ? (
        <>
          <Transcript {...props} skillNames={skillNames} hasComposer={showEditor} />
          {showEditor && editor}
          {view.session && !showEditor && (
            <div className={styles.contextBar} data-context-bar="">
              <SessionContextMeta session={view.session} />
            </div>
          )}
        </>
      ) : !view.connected && project ? (
        <div className={styles.newSessionWrap}>{editor}</div>
      ) : (
        view.connected && (
          <div className={styles.newSessionWrap}>
            {(!project || props.status !== undefined) && (
              <div className={styles.projectPicker}>
                <h2>选择项目</h2>
                {projects}
                {view.remote ? (
                  view.projects.length === 0 && <p>该设备上还没有项目</p>
                ) : (
                  <Button onClick={props.onAddProject} disabled={busy}>
                    添加项目文件夹
                  </Button>
                )}
              </div>
            )}
            {project && editor}
          </div>
        )
      )}
    </div>
  );
  return props.status === undefined ? (
    lane
  ) : (
    <section className={styles.layout}>
      <aside className={styles.sidebar}>{props.status}</aside>
      {lane}
    </section>
  );
}

function Failure({
  view,
  failed,
  projectId,
  busy,
  onComposerAction,
  onSessionAction,
}: OnboardingProps & {
  failed: NonNullable<LocalView["failed"]>;
  projectId: string;
}) {
  const [confirm, setConfirm] = useState<"retry" | "discard">();
  const sessionId = editorSession(view);
  const target = { projectId, ...(sessionId ? { sessionId } : {}) };
  const failedId = failed.id;
  const waiting = failed.created && view.detail !== "ready";
  const retryDisabled =
    busy ||
    waiting ||
    !view.connected ||
    !!view.turnActive ||
    !!view.stopTarget ||
    !!view.requests?.length;
  return (
    <section className={failed.unconfirmed ? styles.request : styles.failure} aria-label="上次发送">
      <p role="status">
        {failed.unconfirmed
          ? "上次发送结果未知，再次发送可能会重复执行。"
          : "消息未发送，草稿已保留。"}
      </p>
      {failedId && onComposerAction && (
        <>
          {failed.prompt && <p>{failed.prompt}</p>}
          {failed.references?.map((ref) => (
            <blockquote key={ref.seq}>{ref.text}</blockquote>
          ))}
          {failed.attachments?.map((file) => (
            <p key={file.id}>{file.filename}</p>
          ))}
          {failed.pastedTexts?.length ? <p>已粘贴 {failed.pastedTexts.length} 个文本附件</p> : null}
          <div className={styles.actions}>
            {confirm ? (
              <>
                <span>
                  {confirm === "retry"
                    ? "上次发送可能已成功。仍要重发这条消息和附件吗？新草稿会保留。"
                    : "丢弃这条消息及其附件？新草稿会保留。"}
                </span>
                <Button onClick={() => setConfirm(undefined)}>取消</Button>
                <Button
                  disabled={confirm === "retry" ? retryDisabled : busy || (!sessionId && waiting)}
                  onClick={() => {
                    setConfirm(undefined);
                    onComposerAction({
                      ...target,
                      kind: confirm === "retry" ? "retryFailed" : "discardFailed",
                      failedId,
                    });
                  }}
                >
                  {confirm === "retry" ? "确认重发" : "确认丢弃"}
                </Button>
              </>
            ) : (
              <>
                <Button
                  disabled={retryDisabled}
                  onClick={() => {
                    if (failed.unconfirmed) setConfirm("retry");
                    else onComposerAction({ ...target, kind: "retryFailed", failedId });
                  }}
                >
                  {failed.unconfirmed ? "重新发送" : "重试发送"}
                </Button>
                {onSessionAction && !failed.created && !failed.unconfirmed && !sessionId && (
                  <Button
                    disabled={busy}
                    onClick={() => onSessionAction({ kind: "editFailed", projectId, failedId })}
                  >
                    退回编辑
                  </Button>
                )}
                <Button
                  disabled={busy || (!sessionId && waiting)}
                  onClick={() => setConfirm("discard")}
                >
                  丢弃消息
                </Button>
              </>
            )}
          </div>
        </>
      )}
    </section>
  );
}

function Composer({
  skillNames,
  panel,
  complete,
  view,
  draft,
  project,
  projectId,
  update,
  busy,
  onConnect,
  onOpenSettings,
  onStop,
  onSend,
  onPrompt,
  onComposerAction,
  onSessionAction,
}: OnboardingProps & {
  skillNames?: readonly string[] | undefined;
  draft: Draft;
  project: LocalView["projects"][number];
  projectId: string;
  update: (next: Draft) => void;
}) {
  const harness = view.harnesses.find((item) => item.id === draft.harnessId && !item.unavailable);
  const model = draft.model;
  const [pasteError, setPasteError] = useState("");
  const pastedTexts = draft.pastedTexts ?? [];
  const sessionId = editorSession(view);
  const target = { projectId, ...(sessionId ? { sessionId } : {}) };
  const stored = currentDraft(view);
  const files = stored?.attachments ?? [];
  const references = stored?.references ?? [];
  const invalidReference = references.some((ref) => ref.sessionId !== sessionId);
  const count = files.length + pastedTexts.length;
  const blocked = !!view.failed?.id;
  const editingDisabled = busy && !view.pending;
  const settingsSaved = sessionId || sameChoices(draft, stored);
  const ready =
    settingsSaved &&
    view.connected &&
    !view.pending &&
    !busy &&
    !blocked &&
    !invalidReference &&
    (draft.createWorktree?.createBranch !== false || !!draft.createWorktree.branch?.trim()) &&
    (draft.prompt.trim() || count > 0 || references.length > 0) &&
    (sessionId
      ? onPrompt &&
        view.detail === "ready" &&
        !view.turnActive &&
        !view.stopTarget &&
        !view.requests?.length
      : (!view.failed?.created || view.detail === "ready") &&
        harness &&
        (!model || harness.models.some((item) => item.id === model)));
  function submit() {
    if (!ready) return;
    const selected = {
      ...(pastedTexts.length ? { pastedTexts } : {}),
      ...(files.length ? { attachmentIds: files.map((file) => file.id) } : {}),
    };
    if (sessionId) {
      onPrompt?.({
        ...selected,
        ...(references.length ? { referenceSeqs: references.map((ref) => ref.seq) } : {}),
        sessionId,
        prompt: draft.prompt,
      });
      return;
    }
    if (harness)
      onSend({
        projectId,
        harnessId: harness.id,
        ...(model ? { model } : {}),
        prompt: draft.prompt,
        ...selected,
      });
  }
  const optionsDisabled = editingDisabled || !!view.failed?.created;
  const changeOptions = (patch: Partial<Draft>) =>
    update({ ...draft, runtimeMode: draft.runtimeMode ?? "approval-required", ...patch });
  return (
    <>
      <div
        className={styles.composer}
        data-composer=""
        data-target-key={view.targetKey}
        data-project-id={projectId}
        data-session-id={sessionId}
      >
        {invalidReference ? (
          <p role="alert">引用与当前会话不匹配，请重新打开会话。</p>
        ) : (
          sessionId &&
          references.length > 0 && (
            <ul className={styles.pastes} aria-label="引用">
              {references.map((ref) => (
                <li key={ref.seq}>
                  <span className={styles.quote}>{ref.text}</span>
                  <Button
                    variant="quiet"
                    size="sm"
                    disabled={busy}
                    aria-label="移除引用"
                    onClick={() =>
                      onComposerAction?.({
                        kind: "removeReference",
                        projectId,
                        sessionId,
                        seq: ref.seq,
                      })
                    }
                  >
                    移除
                  </Button>
                </li>
              ))}
            </ul>
          )
        )}
        {count > 0 && (
          <ul className={styles.pastes} aria-label="附件">
            {files.map((file) => (
              <li key={file.id}>
                <span>
                  <bdi>{file.filename}</bdi> · {Math.ceil(file.sizeBytes / 1024)} KiB
                </span>
                <Button
                  variant="quiet"
                  size="sm"
                  disabled={busy}
                  aria-label={`移除${file.filename}`}
                  onClick={() => {
                    setPasteError("");
                    onComposerAction?.({
                      kind: "removeAttachment",
                      ...target,
                      attachmentId: file.id,
                    });
                  }}
                >
                  移除
                </Button>
              </li>
            ))}
            {pastedTexts.map((text, index) => {
              const filename = `粘贴的文本-${index + 1}.txt`;
              return (
                <li key={filename}>
                  <span>
                    {filename} · {text.slice(0, 18)}…
                  </span>
                  <Button
                    variant="quiet"
                    size="sm"
                    disabled={editingDisabled}
                    aria-label={`移除${filename}`}
                    onClick={() => {
                      update({ ...draft, pastedTexts: pastedTexts.filter((_, i) => i !== index) });
                      setPasteError("");
                    }}
                  >
                    移除
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
        {pasteError && (
          <p role="alert" className={styles.error}>
            {pasteError}
          </p>
        )}
        <ComposerEditor
          skillNames={skillNames}
          label={sessionId ? "继续会话" : "首条消息"}
          panel={panel}
          context={JSON.stringify([
            view.targetKey,
            projectId,
            sessionId,
            draft.worktreeId,
            draft.harnessId,
            view.connected,
          ])}
          complete={async (trigger) => {
            if (!complete || !view.connected || !view.targetKey) return [];
            const harnessId = view.strategy?.harnessId ?? draft.harnessId;
            return complete({
              ...target,
              ...trigger,
              targetKey: view.targetKey,
              ...(draft.worktreeId ? { worktreeId: draft.worktreeId } : {}),
              ...(harnessId ? { harnessId } : {}),
            });
          }}
          placeholder={sessionId ? "输入消息…" : "希望在这个项目里完成什么？"}
          disabled={editingDisabled}
          value={draft.prompt}
          onChange={(prompt) => update({ ...draft, prompt })}
          onPaste={(event) => {
            const data = event.clipboardData;
            if (data.files?.length || data.getData("text/uri-list")?.startsWith("file:")) {
              event.preventDefault();
              if (data.files?.length > 1) setPasteError("请每次粘贴一个文件。");
              else if (count >= maxPastes)
                setPasteError("每条消息最多添加 5 个附件，请先移除部分附件。");
              else if (!busy) {
                setPasteError("");
                onComposerAction?.({ kind: "pasteAttachment", ...target });
              }
              return;
            }
            const text = data.getData("text/plain");
            const size = pasteSize(text);
            setPasteError("");
            if (size <= pasteThreshold) return;
            event.preventDefault();
            if (size > pasteLimit) setPasteError("粘贴的文本超过 10 MiB，请缩短后再试。");
            else if (count >= maxPastes)
              setPasteError("每条消息最多添加 5 个附件，请先移除部分附件。");
            else update({ ...draft, pastedTexts: [...pastedTexts, text] });
          }}
          onSubmit={submit}
        />
        {blocked && <p role="status">请先处理上次发送的消息，再发送新草稿。</p>}
        <div className={styles.controls}>
          <div className={styles.controlsLeft}>
            {onComposerAction && (
              <>
                <Button
                  variant="quiet"
                  size="sm"
                  className={styles.iconAction}
                  title="选择文件"
                  disabled={busy || count >= maxPastes}
                  onClick={() => onComposerAction({ kind: "attachFile", ...target })}
                >
                  <Icon name="paperclip" size="sm" />
                  <span className={styles.srOnly}>选择文件</span>
                </Button>
                <Button
                  variant="quiet"
                  size="sm"
                  className={styles.iconAction}
                  title="粘贴附件"
                  data-paste-attachment=""
                  disabled={busy || count >= maxPastes}
                  onClick={() => onComposerAction({ kind: "pasteAttachment", ...target })}
                >
                  <Icon name="clipboard-paste" size="sm" />
                  <span className={styles.srOnly}>粘贴附件</span>
                </Button>
              </>
            )}
            {onSessionAction && view.connected && (
              <RuntimeModeSelect
                view={view}
                draft={draft}
                projectId={projectId}
                sessionId={sessionId}
                disabled={optionsDisabled}
                update={update}
                act={onSessionAction}
              />
            )}
          </div>
          <div className={styles.controlsRight}>
            {view.connected && (
              <ModelCascadeSelector
                view={view}
                draft={draft}
                projectId={projectId}
                sessionId={sessionId}
                disabled={optionsDisabled}
                update={update}
                act={onSessionAction}
              />
            )}
            {view.stopTarget && (
              <button
                type="button"
                className={styles.stopButton}
                data-stop-button=""
                title="中断当前回合"
                disabled={busy || !view.connected || view.detail !== "ready" || !onStop}
                onClick={() => {
                  if (view.stopTarget) onStop?.(view.stopTarget);
                }}
              >
                <Icon name="stop" size="xs" />
                <span className={styles.srOnly}>停止</span>
              </button>
            )}
            <button
              type="button"
              className={styles.sendButton}
              data-send-button=""
              title="发送（Enter）"
              disabled={!ready}
              onClick={submit}
            >
              <Icon name="arrow-up" size="sm" />
              <span className={styles.srOnly}>发送</span>
            </button>
          </div>
        </div>
      </div>
      <div className={styles.contextBar} data-context-bar="">
        {!sessionId ? (
          <>
            {onSessionAction && view.connected && (
              <WorkspaceOptionsEditor
                draft={draft}
                options={view.workspaceOptions}
                change={changeOptions}
                disabled={optionsDisabled}
                load={() => onSessionAction({ kind: "workspaceOptions", projectId })}
              />
            )}
            <span className={styles.contextItem}>
              <Icon name="folder" size="xs" />
              <bdi>{project.path}</bdi>
            </span>
            {view.connected && view.harnesses.length === 0 && (
              <span className={styles.contextHint}>没有可用的智能体，请先安装并登录。</span>
            )}
          </>
        ) : (
          <>
            {view.session && <SessionContextMeta session={view.session} />}
            {view.strategy?.settled && (
              <span className={styles.contextHint}>会话已完成，发送消息后将重新打开。</span>
            )}
            {(view.turnActive || view.stopTarget) && (
              <span className={styles.contextStatus}>执行中</span>
            )}
          </>
        )}
        {!view.connected && (
          <div className={styles.contextOffline}>
            <span>{view.remote ? "远程设备已断开" : "当前离线"}，可继续编辑草稿</span>
            <Button size="sm" variant="quiet" onClick={onConnect} disabled={busy}>
              重新连接
            </Button>
            {onOpenSettings && (
              <Button size="sm" variant="quiet" onClick={onOpenSettings} disabled={busy}>
                连接设置
              </Button>
            )}
          </div>
        )}
      </div>
    </>
  );
}

function SessionContextMeta({ session }: { session: NonNullable<LocalView["session"]> }) {
  return (
    <>
      <span className={styles.contextItem} data-workspace-kind="">
        {session.worktreeId ? "Worktree" : "主目录"}
      </span>
      {session.branch && (
        <span className={styles.contextItem} data-session-branch="">
          <Icon name="git-branch" size="xs" />
          <bdi>{session.branch}</bdi>
        </span>
      )}
      <span className={styles.contextItem}>
        <Icon name="folder" size="xs" />
        <bdi>{session.cwd}</bdi>
      </span>
    </>
  );
}

function ReturnToDraft({ busy, onConfirm }: { busy: boolean; onConfirm: () => void }) {
  const [warning, setWarning] = useState(false);
  if (!warning)
    return (
      <Button disabled={busy} onClick={() => setWarning(true)}>
        退回编辑
      </Button>
    );
  return (
    <>
      <p role="alert">消息可能已送达，再次发送可能会重复执行。退回后只恢复草稿，不会自动发送。</p>
      <div className={styles.actions}>
        <Button disabled={busy} onClick={() => setWarning(false)}>
          取消
        </Button>
        <Button
          disabled={busy}
          onClick={() => {
            setWarning(false);
            onConfirm();
          }}
        >
          确认退回
        </Button>
      </div>
    </>
  );
}

function EventPatch({
  path,
  load,
  onQuote,
}: {
  path: string;
  load: () => Promise<string>;
  onQuote: (path: string, first: number, last: number, text: string) => void;
}) {
  const [patch, setPatch] = useState<string>();
  const [pending, setPending] = useState(false);
  if (patch) return <InlineDiff path={path} patch={patch} defaultOpen onQuote={onQuote} />;
  return (
    <div>
      <Button
        size="sm"
        variant="quiet"
        disabled={pending}
        onClick={async () => {
          setPending(true);
          try {
            setPatch(await load());
          } catch {
            setPatch("");
          } finally {
            setPending(false);
          }
        }}
      >
        <FileIcon path={path} />
        {path}
      </Button>
      {patch === "" && <span role="status">无法读取此版本的文本变更。</span>}
    </div>
  );
}
function Transcript({
  skillNames,
  hasComposer = false,
  onLink,
  onReview,
  onPatch,
  renderCommandAction,
  referenceSink,
  view,
  busy,
  onRefresh,
  onConnect,
  onAnswer,
  onStop,
  onReturnToDraft,
  onComposerAction,
}: OnboardingProps & { skillNames?: readonly string[] | undefined; hasComposer?: boolean }) {
  const sessionId = editorSession(view);
  function quote(
    path: string,
    first: number,
    last: number,
    text: string,
    side?: "additions" | "deletions",
  ) {
    if (referenceSink && typeof referenceSink !== "function")
      referenceSink.current?.(codeQuote(path, first, last, text, side));
  }
  const { projectId, manualReturnId } = view;
  const returnableId = manualReturnId ?? view.returnableId;
  return (
    <>
      {!view.connected && (
        <div className={styles.offlineBanner}>
          <span>{view.remote ? "远程设备已断开" : "本机已断开"}，重新连接后可以继续操作</span>
          <Button size="sm" variant="quiet" onClick={onConnect} disabled={busy}>
            重新连接
          </Button>
        </div>
      )}
      {view.historyTruncated && (
        <div className={styles.actions}>
          <span>仅显示最近的会话记录。</span>
          <Button
            disabled={!view.connected || busy || view.pending || view.detail === "loading"}
            onClick={onRefresh}
          >
            加载更早的记录
          </Button>
        </div>
      )}
      <article aria-label="会话消息" className={styles.transcript}>
        <ReadingLane
          key={JSON.stringify([view.targetKey, projectId, sessionId])}
          mode="coding"
          renderDiff={(patch) => <InlineDiff patch={patch} onQuote={quote} />}
          {...(renderCommandAction && { renderCommandAction })}
          skillNames={skillNames}
          {...(onLink && { onLink })}
          rows={view.rows.map((row) => ({
            ...row,
            extra: row.changes && (
              <details>
                <summary>变更文件</summary>
                {row.changes.map((path) => {
                  const hash = row.diffHash;
                  return onPatch && hash ? (
                    <EventPatch
                      key={JSON.stringify([path, hash])}
                      path={path}
                      load={() => onPatch(path, hash)}
                      onQuote={quote}
                    />
                  ) : (
                    <div key={path}>
                      <FileIcon path={path} />
                      {path}
                    </div>
                  );
                })}
                {!row.diffHash && <p>本轮仅记录了变更摘要。当前工作区的更改可能来自其他轮次。</p>}
                {onReview && (
                  <Button size="sm" onClick={onReview}>
                    查看工作区变更
                  </Button>
                )}
              </details>
            ),
            actions: onComposerAction &&
              sessionId &&
              sessionId === view.sessionId &&
              projectId &&
              row.seq !== undefined &&
              row.kind !== "step" && (
                <Button
                  size="sm"
                  variant="quiet"
                  disabled={
                    busy || currentDraft(view)?.references?.some((ref) => ref.seq === row.seq)
                  }
                  onClick={() => {
                    if (row.seq !== undefined)
                      onComposerAction({
                        kind: "quoteMessage",
                        projectId,
                        sessionId,
                        seq: row.seq,
                      });
                  }}
                >
                  引用
                </Button>
              ),
          }))}
        />
      </article>
      {view.requests?.map((request) =>
        request.kind === "unsupported" ? (
          <p key={request.requestId} role="status">
            当前版本暂不支持此操作。
          </p>
        ) : (
          <Request
            key={JSON.stringify([request.sessionId, request.turnId, request.requestId])}
            request={request}
            disabled={busy || !view.connected || view.detail !== "ready" || !onAnswer}
            onAnswer={onAnswer}
          />
        ),
      )}
      {view.stopTarget && !hasComposer && (
        <Button
          disabled={busy || !view.connected || view.detail !== "ready" || !onStop}
          onClick={() => {
            if (view.stopTarget) onStop?.(view.stopTarget);
          }}
        >
          停止
        </Button>
      )}
      {view.pending && (
        <>
          <p role="status">消息正在等待确认，请勿重复发送。</p>
          {manualReturnId ? (
            <p>
              后台服务已重启，无法自动确认消息是否送达。请先手动核对会话记录和项目中的更改，再决定是否退回编辑。
            </p>
          ) : (
            <Button disabled={busy || !view.connected} onClick={onRefresh}>
              核对发送结果
            </Button>
          )}
          {view.connected && projectId && returnableId && onReturnToDraft && (
            <ReturnToDraft
              key={returnableId}
              busy={busy}
              onConfirm={() => onReturnToDraft(projectId, returnableId)}
            />
          )}
        </>
      )}
      {view.detail === "loading" && <p role="status">正在加载会话…</p>}
      {view.detail === "failed" && (
        <>
          <p role="status">会话已创建，暂时无法加载详情。</p>
          <Button disabled={!view.connected || busy} onClick={onRefresh}>
            重新加载
          </Button>
        </>
      )}
    </>
  );
}

function Request({
  request,
  disabled,
  onAnswer,
}: {
  request: Exclude<RequestCard, { kind: "unsupported" }>;
  disabled: boolean;
  onAnswer: OnboardingProps["onAnswer"];
}) {
  const { sessionId, turnId, requestId } = request;
  const target = { sessionId, turnId, requestId };
  const [inputs, setInputs] = useState(new Map<string, { text: string; choice: string }>());
  const questions =
    request.kind === "permission"
      ? []
      : (request.questions ?? [
          {
            id: "",
            question: "",
            options: request.choices.map((item) => ({ label: item.id, description: item.name })),
          },
        ]);
  const answers = questions.map(({ id }) => {
    const input = inputs.get(id);
    return {
      id,
      ...(input?.choice ? { selectedOptionId: input.choice } : {}),
      ...(input?.text.trim() ? { text: input.text.trim() } : {}),
    };
  });
  const [first] = answers;
  return (
    <section
      className={styles.request}
      aria-label={request.kind === "permission" ? "权限请求" : "补充提问"}
    >
      <span>{request.kind === "permission" ? "权限请求" : "补充提问"}</span>
      <h3>{request.title}</h3>
      {request.message &&
        (request.kind === "permission" || request.message !== request.questions?.[0]?.question) && (
          <p>{request.message}</p>
        )}
      {request.kind === "permission" ? (
        <div className={styles.actions}>
          {request.decisions.map((decision) => (
            <Button
              disabled={disabled}
              key={decision}
              onClick={() => onAnswer?.({ ...target, decision })}
            >
              {decision === "decline" && request.permanentRefusal
                ? "始终拒绝"
                : decisionLabels[decision]}
            </Button>
          ))}
          {!request.decisions.length && <span>暂不支持此权限请求，请停止当前任务。</span>}
        </div>
      ) : (
        <>
          {questions.length === 0 && <p>暂不支持此提问格式，请拒绝或停止当前任务。</p>}
          {questions.map(({ id, question, options }, index) => {
            const current = inputs.get(id) ?? { text: "", choice: "" };
            const update = (patch: Partial<typeof current>) =>
              setInputs((previous) => new Map(previous).set(id, { ...current, ...patch }));
            return (
              <div key={id}>
                {question && question !== request.title && <p>{question}</p>}
                {!!options?.length && (
                  <ChoiceGroup.Root
                    aria-label={questions.length === 1 ? "选择答案" : question}
                    disabled={disabled}
                    value={current.choice}
                    onValueChange={(choice) => update({ choice })}
                  >
                    {options.map((option) => (
                      <ChoiceGroup.Item key={option.label} value={option.label}>
                        {request.questions ? option.label : option.description || option.label}
                      </ChoiceGroup.Item>
                    ))}
                    <ChoiceGroup.Item value="">自行填写</ChoiceGroup.Item>
                  </ChoiceGroup.Root>
                )}
                <TextArea
                  rows={2}
                  disabled={disabled}
                  value={current.text}
                  aria-label={questions.length === 1 ? "回答" : question || `回答 ${index + 1}`}
                  placeholder={current.choice ? "补充说明（选填）" : "填写回答"}
                  onChange={(event) => update({ text: event.currentTarget.value })}
                />
              </div>
            );
          })}
          <div className={styles.actions}>
            <Button
              disabled={disabled}
              onClick={() => onAnswer?.({ ...target, decision: "decline" })}
            >
              拒绝
            </Button>
            <Button
              variant="primary"
              disabled={disabled || !first || answers.some((a) => !a.selectedOptionId && !a.text)}
              onClick={() =>
                onAnswer?.({
                  ...target,
                  decision: "accept",
                  ...(answers.length > 1
                    ? { answers }
                    : {
                        ...(first?.selectedOptionId
                          ? { selectedOptionId: first.selectedOptionId }
                          : {}),
                        ...(first?.text ? { text: first.text } : {}),
                      }),
                })
              }
            >
              提交回答
            </Button>
          </div>
        </>
      )}
    </section>
  );
}
