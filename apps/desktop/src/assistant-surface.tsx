import {
  Button,
  ComposerEditor,
  DropdownMenu,
  Icon,
  Select,
  Transcript,
  type TranscriptRow,
} from "@koto/design";
import { type ReactNode, useState } from "react";
import type { View } from "./access.ts";
import styles from "./assistant.module.css";
import type { AssistantAction, CollaborationIntent } from "./assistant-actions.ts";
import { AssistantHistory } from "./assistant-history.tsx";
import { copyText } from "./clipboard.ts";
import { pasteSize, pasteThreshold } from "./paste.ts";
import { TaskBoard } from "./task-board.tsx";
import type { useWorkspaceCommands } from "./workspace-commands.ts";

type Assistant = NonNullable<View["assistant"]>;
type Commands = ReturnType<typeof useWorkspaceCommands>;
type Props = {
  view: View;
  assistant: Assistant;
  commands: Commands;
  run: (intent: CollaborationIntent) => Promise<void>;
  children?: ReactNode;
  onLink: (href: string) => void;
};
type Source = { uri: string; title: string; open: () => void; aliases?: string[] };
export function sourceOptions(view: View, commands: Commands) {
  const options: Source[] = [];
  const encode = encodeURIComponent;
  for (const m of view.directory?.locations ?? []) {
    const machineId = m.machineId;
    const base = `koto://machine/${encode(machineId)}`;
    options.push({
      uri: base,
      title: m.machine,
      open: () => commands.follow({ kind: "machine", machineId }),
    });
    for (const p of m.projects) {
      const projectId = p.id;
      options.push({
        uri: `${base}/project/${encode(projectId)}`,
        title: `${m.machine} / ${p.name}`,
        aliases: [`koto://project/${encode(projectId)}`],
        open: () => commands.follow({ kind: "project", machineId, projectId }),
      });
    }
  }
  for (const { machineId, projectId, sessionId, title, machine } of view.directory?.items ?? []) {
    options.push({
      uri:
        "koto://machine/" +
        encode(machineId) +
        "/project/" +
        encode(projectId) +
        "/session/" +
        encode(sessionId),
      title: `${machine} / ${title}`,
      aliases: [`koto://session/${encode(sessionId)}`],
      open: () => commands.follow({ kind: "session", machineId, projectId, sessionId }),
    });
  }
  for (const task of view.assistant?.tasks.tasks ?? []) {
    options.push({ uri: task.uri, title: task.title, open: () => commands.board(task.uri) });
  }
  return options;
}
export function resolveSource(options: Source[], uri: string) {
  const matches = options.filter((source) => source.uri === uri || source.aliases?.includes(uri));
  return matches.length === 1 ? matches[0] : undefined;
}
function Messages({
  data,
  name,
  reference,
  onLink,
}: {
  data: Assistant;
  name: string;
  reference: (uri: string) => ReactNode;
  onLink: Props["onLink"];
}) {
  const rows: TranscriptRow[] = [];
  // A durable message acquires a server ID. Keep the turn identity of the
  // streamed reply and reasoning, even when the turn also contains tool rows.
  const replies = new Map<string, string>();
  const thoughts = new Map<string, string>();
  for (const group of data.groups) {
    for (const m of group.messages) {
      if (!m.turnId || m.role !== "assistant") continue;
      if (m.text.trim()) replies.set(m.turnId, m.messageId);
      if (m.reasoning) thoughts.set(m.turnId, m.messageId);
    }
  }
  for (const group of data.groups) {
    for (const message of group.messages) {
      const status =
        message.status === "error" ||
        message.status === "interrupted" ||
        message.status === "unknown_outcome"
          ? "failed"
          : message.status === "queued"
            ? "pending"
            : message.status === "streaming"
              ? "running"
              : "success";
      const id = message.messageId;
      if (message.reasoning)
        rows.push({
          id:
            message.turnId && thoughts.get(message.turnId) === id
              ? `reason-turn:${message.turnId}`
              : `reason:${id}`,
          kind: "step",
          title: "思考过程",
          text: message.reasoning,
          status,
        });
      const step = group.role === "assistant" && id !== group.finalReplyId;
      rows.push({
        id:
          message.turnId && replies.get(message.turnId) === id
            ? `reply-turn:${message.turnId}`
            : `message:${id}`,
        kind: step ? "step" : group.role === "user" ? "user" : "assistant",
        ...(step && { title: message.role === "tool" ? "工具操作" : "回复步骤" }),
        text: message.text,
        status,
        timestamp: Date.parse(message.createdAt),
        extra: (
          <>
            {message.attachments.length > 0 && (
              <div>
                {message.attachments
                  .map((file) => `${file.filename} · ${file.sizeBytes} 字节`)
                  .join("，")}
              </div>
            )}
            {message.references.map(reference)}
          </>
        ),
        actions:
          message === group.messages[0] ? (
            <span>{group.role === "user" ? "你" : group.role === "system" ? "系统" : name}</span>
          ) : null,
      });
    }
  }
  if (data.busy && data.pending) {
    rows.push({ id: data.pending.clientActionId, kind: "user", text: data.pending.input.text });
  }
  if (data.stream) {
    if (data.stream.reasoning)
      rows.push({
        id: data.stream.turnId ? `reason-turn:${data.stream.turnId}` : "stream:reason",
        kind: "step",
        title: "思考过程",
        text: data.stream.reasoning,
        status: "running",
      });
    rows.push({
      id: data.stream.turnId ? `reply-turn:${data.stream.turnId}` : "stream:reply",
      kind: "assistant",
      text: data.stream.text,
      status: "running",
      actions: <span>{name}正在回复</span>,
    });
  }
  return rows.length ? (
    <article aria-label={`${name}会话消息`} className={styles.transcript}>
      <Transcript
        onCopy={(text) => copyText(text)}
        key={data.sessionId}
        mode="assistant"
        rows={rows}
        onLink={onLink}
      />
    </article>
  ) : null;
}
function Retry({
  data,
  targetKey,
  act,
  reference,
}: {
  data: Assistant;
  targetKey: string | undefined;
  act: (action: AssistantAction) => void;
  reference: (uri: string) => ReactNode;
}) {
  const [confirmation, setConfirmation] = useState<string>();
  const op = data.failed ?? data.pending;
  if (!op || data.busy) return null;
  const id = op.clientActionId;
  const unknown = !!data.pending;
  const retry = { kind: "retry", id, confirmUnknown: unknown } as const;
  const discard = { kind: "discard", id, confirmUnknown: unknown } as const;
  return (
    <section role="status" className={styles.warning}>
      <strong>{unknown ? "发送结果未知，请先核对记录。" : "发送失败"}</strong>
      <p>{op.input.text}</p>
      {op.input.references.map((r) => reference(r.uri))}
      {op.input.attachments.map((a) => (
        <span key={a.id}>{a.filename}</span>
      ))}
      {!data.busy && (
        <div className={styles.row}>
          {unknown && (
            <Button size="sm" disabled={!data.connected} onClick={() => act({ kind: "reconcile" })}>
              核对记录
            </Button>
          )}
          {(!unknown || data.checked) && (
            <>
              {unknown && confirmation === id && (
                <span>这条消息可能已送达，重发可能导致重复执行。</span>
              )}
              <Button
                size="sm"
                data-collaboration-target={targetKey}
                data-assistant-action={
                  !unknown || confirmation === id ? JSON.stringify(retry) : undefined
                }
                disabled={!data.connected}
                onClick={() => {
                  if (unknown && confirmation !== id) {
                    setConfirmation(id);
                    return;
                  }
                  act(retry);
                }}
              >
                {unknown ? (confirmation === id ? "确认重发" : "重新发送") : "重试"}
              </Button>
              <Button
                variant="quiet"
                size="sm"
                data-collaboration-target={targetKey}
                data-assistant-action={JSON.stringify(discard)}
                onClick={() => act(discard)}
              >
                丢弃此消息
              </Button>
            </>
          )}
        </div>
      )}
    </section>
  );
}
export function AssistantSurface({
  view,
  assistant: data,
  commands,
  run,
  children,
  onLink,
}: Props) {
  const drawer = commands.assistantDrawer;
  const setDrawer = commands.setAssistantDrawer;
  const [problem, setProblem] = useState("");
  const [edit, setEdit] = useState<{ text: string }>();
  const [resolve, setResolve] = useState<string>();
  const name = view.assistantName ?? "助理";
  const page = commands.page;
  const context = data.binding?.capabilities.includes("context") ?? true;
  const kanban = data.binding?.capabilities.includes("kanban") ?? true;
  const options = sourceOptions(view, commands).filter((o) =>
    o.uri.startsWith("koto://kanban/") ? kanban : context,
  );
  function act(action: AssistantAction) {
    setProblem("");
    void run({ kind: "assistant", action }).catch((error: Error) => setProblem(error.message));
  }
  function reference(uri: string) {
    const item = resolveSource(options, uri);
    return (
      <Button
        key={uri}
        variant="quiet"
        size="sm"
        onClick={() =>
          item ? item.open() : commands.report("来源已失效或尚未同步，请刷新后重试。")
        }
      >
        {item?.title ?? "来源不可用"}
      </Button>
    );
  }
  const board = (
    <TaskBoard
      view={data.tasks}
      assistantName={name}
      compact={page?.kind !== "kanban"}
      focusUri={page?.uri}
      onAssistant={() => {
        setDrawer(false);
        commands.assistant();
      }}
      run={(action) => run({ kind: "task", action })}
    />
  );
  if (kanban && page?.kind === "kanban")
    return (
      <>
        <Button size="sm" onClick={commands.assistant}>
          返回{name}
        </Button>
        {page.uri && data.tasks.stale && <p role="alert">任务看板尚未同步，请连接 Hub 后刷新。</p>}
        {board}
      </>
    );
  const text = data.pending ? "" : (edit?.text ?? data.draft.text);
  const { references, attachments } = data.draft;
  const running = data.status === "running" || !!data.stream;
  const disabled = !data.connected || data.busy;
  const unknown = data.unknown;
  const resolveAction = unknown && { kind: "resolveUnknown" as const, ...unknown };
  const sendable =
    !disabled &&
    !running &&
    !(problem && edit) &&
    !unknown &&
    !data.failed &&
    !data.pending &&
    !!(text.trim() || references.length || attachments.length);
  function send() {
    if (!sendable) return;
    act({
      kind: "send",
      text,
      attachmentIds: attachments.map((file) => file.id),
      references: references.map((r) => r.uri),
    });
  }
  return (
    <section className={styles.area}>
      <div className={styles.row}>
        <strong>{name}</strong>
        <AssistantHistory data={data} act={act} />
        {kanban && (
          <>
            <Button variant="quiet" size="sm" onClick={() => setDrawer(!drawer)}>
              {drawer ? "关闭任务抽屉" : "任务抽屉"}
            </Button>
            <Button size="sm" onClick={() => commands.board()}>
              任务看板
            </Button>
          </>
        )}
        {!data.connected && <span role="status">离线 · 仍可编辑草稿</span>}
      </div>
      {kanban && drawer && <aside className={styles.drawer}>{board}</aside>}
      {data.pinnedFocus.length > 0 && (
        <div className={styles.row}>
          固定上下文
          {data.pinnedFocus.map(({ uri }) => (
            <span key={uri}>
              {reference(uri)}
              <Button
                variant="quiet"
                size="sm"
                disabled={disabled}
                onClick={() => act({ kind: "unpin", uri })}
              >
                取消固定
              </Button>
            </span>
          ))}
        </div>
      )}
      {children}
      {view.assistantError && !problem && <p role="alert">{view.assistantError}</p>}
      <Messages data={data} name={name} reference={reference} onLink={onLink} />
      {unknown && (
        <div className={styles.warning}>
          上次回复的状态未知，请先核对结果。结束等待不会重发消息。
          <Button
            size="sm"
            disabled={disabled}
            data-collaboration-target={view.targetKey}
            data-assistant-action={
              resolve === unknown.admissionId ? JSON.stringify(resolveAction) : undefined
            }
            onClick={() =>
              resolveAction && resolve === unknown.admissionId
                ? act(resolveAction)
                : setResolve(unknown.admissionId)
            }
          >
            {resolve === unknown.admissionId ? "确认结束等待" : "结束等待"}
          </Button>
        </div>
      )}
      <Retry data={data} targetKey={view.targetKey} act={act} reference={reference} />
      <div className={styles.compose}>
        <section
          data-composer=""
          data-assistant=""
          data-target-key={view.targetKey}
          className={styles.editor}
        >
          {(references.length > 0 || attachments.length > 0) && (
            <div className={styles.chips}>
              {references.map(({ uri }) => (
                <span key={uri} className={styles.chip}>
                  {reference(uri)}
                  <button
                    type="button"
                    className={styles.chipAction}
                    disabled={disabled}
                    aria-label="固定为上下文"
                    title="固定为上下文"
                    onClick={() => act({ kind: "pin", uri })}
                  >
                    <Icon name="pin" size="xs" />
                    <span className={styles.srOnly}>固定</span>
                  </button>
                  <button
                    type="button"
                    className={styles.chipAction}
                    aria-label="移除引用"
                    title="移除引用"
                    onClick={() => act({ kind: "removeReference", uri })}
                  >
                    <Icon name="x" size="xs" />
                    <span className={styles.srOnly}>移除引用</span>
                  </button>
                </span>
              ))}
              {attachments.map(({ id, filename }) => (
                <span key={id} className={styles.chip}>
                  <span className={styles.chipText}>{filename}</span>
                  <button
                    type="button"
                    className={styles.chipAction}
                    aria-label="移除附件"
                    title="移除附件"
                    onClick={() => act({ kind: "removeAttachment", id })}
                  >
                    <Icon name="x" size="xs" />
                    <span className={styles.srOnly}>移除附件</span>
                  </button>
                </span>
              ))}
            </div>
          )}
          <ComposerEditor
            label={`发送给${name}`}
            value={text}
            panel={commands.panel}
            placeholder={
              context ? `向${name}提问，输入 @ 引用跨设备项目、会话、任务或设备…` : `向${name}提问…`
            }
            complete={async ({ kind, query }) =>
              kind !== "file"
                ? []
                : options
                    .filter((o) => o.title.toLowerCase().includes(query.toLowerCase()))
                    .slice(0, 50)
                    .map((o) => ({ label: o.title, token: o.uri }))
            }
            onChange={(text) => {
              const pending = { text };
              setEdit(pending);
              setProblem("");
              void run({ kind: "assistant", action: { kind: "draft", text: pending.text } }).then(
                () => setEdit((prev) => (prev === pending ? undefined : prev)),
                (e: Error) => setProblem(e.message),
              );
            }}
            onPaste={(event) => {
              const data = event.clipboardData;
              const text = data.getData("text/plain");
              if (
                data.files.length ||
                data.types.includes("image/png") ||
                data.getData("text/uri-list").startsWith("file:")
              ) {
                event.preventDefault();
                act({ kind: "pasteAttachment" });
                return;
              }
              const size = pasteSize(text);
              if (size <= pasteThreshold) return;
              event.preventDefault();
              act({ kind: "pasteText", text });
            }}
            onSubmit={send}
          />
          {problem && (
            <p role="alert" className={styles.error}>
              {problem}
            </p>
          )}
          <div className={styles.controls}>
            <DropdownMenu.Root>
              <DropdownMenu.Trigger asChild>
                <button
                  type="button"
                  className={styles.iconAction}
                  data-attach-button=""
                  aria-label="添加附件"
                  title="添加附件"
                >
                  <Icon name="plus" size="base" />
                </button>
              </DropdownMenu.Trigger>
              <DropdownMenu.Content side="top" align="start">
                <DropdownMenu.Item onSelect={() => act({ kind: "attachFile" })}>
                  <Icon name="paperclip" size="sm" />
                  <span>添加文件…</span>
                </DropdownMenu.Item>
                <DropdownMenu.Item onSelect={() => act({ kind: "pasteAttachment" })}>
                  <Icon name="clipboard-paste" size="sm" />
                  <span>粘贴剪贴板图片</span>
                </DropdownMenu.Item>
              </DropdownMenu.Content>
            </DropdownMenu.Root>
            {(context || kanban) && (
              <Select.Root
                value=""
                disabled={!options.length}
                onValueChange={(uri) => act({ kind: "addReference", uri })}
              >
                <Select.Trigger aria-label="添加引用" className={styles.composerTrigger}>
                  <Icon name="at-sign" size="xs" />
                  <Select.Value placeholder="引用" />
                  <Select.Icon asChild>
                    <Icon name="chevron-down" size="xs" />
                  </Select.Icon>
                </Select.Trigger>
                <Select.Content>
                  {options.map((item) => (
                    <Select.Item key={item.uri} value={item.uri}>
                      {item.title}
                    </Select.Item>
                  ))}
                </Select.Content>
              </Select.Root>
            )}
            <span className={styles.spacer} />
            {running && (data.binding?.capabilities.includes("interrupt") ?? true) ? (
              <button
                type="button"
                className={styles.stopButton}
                data-stop-button=""
                title={`停止${name}回复`}
                disabled={disabled}
                onClick={() => act({ kind: "interrupt" })}
              >
                <Icon name="stop" size="xs" />
                <span className={styles.srOnly}>停止{name}回复</span>
              </button>
            ) : (
              <button
                type="button"
                className={styles.sendButton}
                data-send-button=""
                title={`发送给${name}（Enter）`}
                disabled={!sendable}
                onClick={send}
              >
                <Icon name="arrow-up" size="base" />
                <span className={styles.srOnly}>发送给{name}</span>
              </button>
            )}
          </div>
        </section>
      </div>
    </section>
  );
}
