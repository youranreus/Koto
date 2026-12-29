import type { TaskAction, TaskItem, TaskView } from "@koto/client-core";
import { AlertDialog, Button, Dialog, Icon, Input, Select, Switch, TextArea } from "@koto/design";
import { useEffect, useId, useRef, useState } from "react";
import styles from "./task-board.module.css";

const statuses = {
  triage: "待分诊",
  todo: "待办",
  ready: "就绪",
  in_progress: "进行中",
  review: "待复查",
  blocked: "阻塞",
  done: "已完成",
  cancelled: "已取消",
};
const statusNames = { ...statuses, scheduled: "已挂起" };
const priorityNames = { urgent: "紧急", high: "高", normal: "常规", low: "低" };
const columns = ["待办", "进行中", "待复查 / 完成"];
const columnByStatus = {
  triage: 0,
  todo: 0,
  ready: 0,
  scheduled: 0,
  blocked: 0,
  in_progress: 1,
  review: 2,
  done: 2,
  cancelled: 2,
};
function sortTasks(a: TaskItem, b: TaskItem) {
  const last = ["review", "done", "cancelled"];
  const priorities = Object.keys(priorityNames);
  return (
    last.indexOf(a.status) - last.indexOf(b.status) ||
    priorities.indexOf(a.priority) - priorities.indexOf(b.priority) ||
    b.updatedAt.localeCompare(a.updatedAt) ||
    a.taskId.localeCompare(b.taskId)
  );
}
interface BoardProps {
  view: TaskView;
  run: (action: TaskAction) => Promise<boolean | void>;
  assistantName: string;
  onAssistant: () => void;
  compact?: boolean | undefined;
  focusUri?: string | undefined;
}

type Editor = { scope: string; task?: TaskItem };
export function TaskBoard(props: BoardProps) {
  const { view, run, compact, focusUri } = props;
  const id = useId();
  const [query, setQuery] = useState("");
  const [done, setDone] = useState(false);
  const [cancelled, setCancelled] = useState(false);
  const [editor, setEditor] = useState<Editor>();
  const [error, setError] = useState("");
  const opened = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!focusUri) {
      opened.current = undefined;
      return;
    }
    if (view.stale || opened.current === focusUri) return;
    const task = view.tasks.find((t) => t.uri === focusUri);
    setError(task ? "" : "未找到此任务，可能已被删除。");
    setEditor(task ? { scope: view.scope, task } : undefined);
    opened.current = focusUri;
  }, [focusUri, view]);
  const disabled = !view.connected || view.busy || view.stale;
  const needle = query.trim().toLowerCase();
  const matches = view.tasks
    .filter((task) => {
      if ((task.status === "done" && !done) || (task.status === "cancelled" && !cancelled))
        return false;
      return [
        task.title,
        task.taskId,
        task.description,
        statusNames[task.status],
        ...task.labels,
      ].some((v) => v.toLowerCase().includes(needle));
    })
    .sort(sortTasks);
  return (
    <section className={styles.board} aria-label="任务看板" data-compact={!!compact}>
      <div className={styles.row}>
        <strong>任务看板</strong>
        <Button
          size="sm"
          variant="quiet"
          disabled={view.busy || !view.connected}
          onClick={() => {
            setError("");
            void run({ kind: "refresh" }).catch(() => setError("无法刷新任务看板。"));
          }}
        >
          刷新
        </Button>
        {!view.readOnly && (
          <Button
            size="sm"
            variant="primary"
            disabled={disabled}
            onClick={() => setEditor({ scope: view.scope })}
          >
            <Icon name="plus" size="sm" />
            新建任务
          </Button>
        )}
      </div>
      <div className={styles.row}>
        <Input
          type="search"
          aria-label="筛选任务"
          placeholder="筛选任务"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <label className={styles.row} htmlFor={`${id}-0`}>
          <Switch id={`${id}-0`} aria-label="显示已完成" checked={done} onCheckedChange={setDone} />
          已完成
        </label>
        <label className={styles.row} htmlFor={`${id}-1`}>
          <Switch
            id={`${id}-1`}
            aria-label="显示已取消"
            checked={cancelled}
            onCheckedChange={setCancelled}
          />
          已取消
        </label>
      </div>
      {error && <span role="alert">{error}</span>}
      {(!view.connected || view.stale) && (
        <span role="status">
          {!view.connected ? "Hub 已断开，重新连接后可修改任务。" : "请刷新任务看板。"}
        </span>
      )}
      <div className={styles.lanes}>
        {columns.map((label, i) => {
          const tasks = matches.filter((t) => columnByStatus[t.status] === i);
          return (
            <section key={label} className={styles.column}>
              <h3>
                {label} <small>{tasks.length}</small>
              </h3>
              {!tasks.length && <small>{needle ? "没有匹配的任务" : "暂无任务"}</small>}
              {tasks.map((t) => (
                <button
                  type="button"
                  key={t.taskId}
                  className={styles.card}
                  onClick={() => setEditor({ task: t, scope: view.scope })}
                >
                  <strong>{t.title}</strong>
                  {t.description && <span>{t.description}</span>}
                  <small className={styles.row} data-priority={t.priority}>
                    {statusNames[t.status]} · {priorityNames[t.priority]}
                    {t.scheduledUntil && (
                      <>
                        <Icon name="clock" size="sm" />
                        {new Date(t.scheduledUntil).toLocaleString("zh-CN")}
                      </>
                    )}
                    {!!t.comments.length && (
                      <>
                        <Icon name="message-square" size="sm" />
                        {t.comments.length}
                      </>
                    )}
                    {t.labels.map((l) => (
                      <b key={l}>{l}</b>
                    ))}
                  </small>
                </button>
              ))}
            </section>
          );
        })}
      </div>
      {editor && (
        <TaskEditor
          key={editor.task?.taskId ?? ""}
          {...props}
          editor={editor}
          close={() => setEditor(undefined)}
        />
      )}
    </section>
  );
}

function Choices<T extends string>({
  label,
  value,
  options,
  change,
  disabled,
}: {
  label: string;
  value: T;
  options: Partial<Record<T, string>>;
  change: (value: T) => void;
  disabled: boolean;
}) {
  return (
    <span>
      {label}{" "}
      <Select.Root
        disabled={disabled}
        value={value}
        onValueChange={(next) => {
          if (Object.hasOwn(options, next)) change(next as T);
        }}
      >
        <Select.Trigger aria-label={label}>
          <Select.Value />
          <Select.Icon />
        </Select.Trigger>
        <Select.Content>
          {(Object.keys(options) as T[]).map((key) => (
            <Select.Item key={key} value={key}>
              {options[key]}
            </Select.Item>
          ))}
        </Select.Content>
      </Select.Root>
    </span>
  );
}

function localTime(value: string | undefined) {
  const date = value ? new Date(value) : new Date(Date.now() + 3600000);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

function TaskEditor({
  editor,
  close,
  view,
  run,
  onAssistant,
  assistantName,
}: BoardProps & { editor: Editor; close: () => void }) {
  const id = useId();
  const { task, scope } = editor;
  const [title, setTitle] = useState(task?.title ?? "");
  const [description, setDescription] = useState(task?.description ?? "");
  const [labels, setLabels] = useState(task?.labels.join("，") ?? "");
  const [priority, setPriority] = useState<TaskItem["priority"]>(task?.priority ?? "normal");
  const [status, setStatus] = useState<keyof typeof statuses>("todo");
  const [comment, setComment] = useState("");
  const [until, setUntil] = useState(() => localTime(task?.scheduledUntil));
  const [reason, setReason] = useState(task?.scheduleReason ?? "");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const changed =
    scope !== view.scope ||
    (task && view.tasks.find((item) => item.taskId === task.taskId)?.updatedAt !== task.updatedAt);
  const disabled = !!(changed || saving || !view.connected || view.stale || view.busy);
  const target = { scope, taskId: task?.taskId ?? "", updatedAt: task?.updatedAt ?? "" };
  async function submit(action: TaskAction) {
    if (disabled) return;
    setSaving(true);
    try {
      setError("");
      if ((await run(action)) === false) {
        // The desktop already reported this failure. Leave the editor open for retry.
        setSaving(false);
        return;
      }
      close();
      if (action.kind === "attach") onAssistant();
    } catch {
      setError("未能确认操作结果，请核对最新任务再试。");
      setSaving(false);
    }
  }
  function save() {
    const tags = [
      ...new Set(
        labels
          .split(/[,，]/)
          .map((t) => t.trim())
          .filter(Boolean),
      ),
    ];
    if (tags.length > 64 || tags.some((t) => t.length > 128)) {
      setError("最多添加 64 个标签，每个标签不超过 128 个字符。");
      return;
    }
    const fields = { title, description, labels: tags, priority };
    void submit(
      task ? { kind: "edit", ...target, ...fields } : { kind: "create", scope, ...fields, status },
    );
  }
  function schedule() {
    const date = new Date(until);
    if (!(date.getTime() > Date.now())) {
      setError("请选择未来的时间。");
      return;
    }
    void submit({ kind: "schedule", ...target, until: date.toISOString(), reason });
  }
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open && !saving) close();
      }}
    >
      <Dialog.Content className={styles.editor} dismissOnOutside={false}>
        <div className={styles.row}>
          <Dialog.Title>{task ? "任务详情" : "新建任务"}</Dialog.Title>
          <Dialog.Close asChild>
            <Button size="sm" variant="quiet" aria-label="关闭" disabled={saving}>
              <Icon name="x" />
            </Button>
          </Dialog.Close>
        </div>
        {view.readOnly && task ? (
          <section className={styles.stack}>
            <Dialog.Description>
              {task.title} · {statusNames[task.status]}
            </Dialog.Description>
            <div>{task.description}</div>
            {task.comments.map((c) => (
              <div key={c.commentId}>{c.body}</div>
            ))}
            {changed && <small>任务已更新，请重新打开。</small>}
            {error && <small>{error}</small>}
            <Button disabled={disabled} onClick={() => void submit({ kind: "attach", ...target })}>
              转入{assistantName}会话
            </Button>
          </section>
        ) : (
          <>
            <Dialog.Description>
              {task ? "保存后会同步到其他设备。" : `添加任务后，可以转入${assistantName}。`}
            </Dialog.Description>
            <label htmlFor={`${id}-2`}>
              标题
              <Input
                id={`${id}-2`}
                value={title}
                disabled={saving}
                onChange={(e) => setTitle(e.target.value)}
                maxLength={512}
              />
            </label>
            <label htmlFor={`${id}-3`}>
              描述
              <TextArea
                id={`${id}-3`}
                value={description}
                disabled={saving}
                onChange={(e) => setDescription(e.target.value)}
                maxLength={65536}
              />
            </label>
            <label htmlFor={`${id}-4`}>
              标签
              <Input
                id={`${id}-4`}
                placeholder="用逗号分隔"
                value={labels}
                disabled={saving}
                onChange={(e) => setLabels(e.target.value)}
              />
            </label>
            <div className={styles.row}>
              <Choices
                label="优先级"
                value={priority}
                options={priorityNames}
                change={setPriority}
                disabled={saving}
              />
              {!task && (
                <Choices
                  label="状态"
                  value={status}
                  options={statuses}
                  change={setStatus}
                  disabled={saving}
                />
              )}
              <Button variant="primary" disabled={!title.trim() || disabled} onClick={save}>
                {task ? "保存修改" : "创建任务"}
              </Button>
            </div>
            {changed ? (
              <span role="alert">任务或连接已变化，请核对后重新打开。</span>
            ) : (
              error && <span role="alert">{error}</span>
            )}
            {task && (
              <>
                <div className={styles.row}>
                  <Choices
                    label="更改状态"
                    value={task.status}
                    options={task.status === "scheduled" ? statusNames : statuses}
                    change={(next) => {
                      if (next !== "scheduled")
                        void submit({ kind: "change", ...target, status: next });
                    }}
                    disabled={disabled}
                  />
                  <Button
                    disabled={disabled}
                    onClick={() => void submit({ kind: "attach", ...target })}
                  >
                    转入{assistantName}
                  </Button>
                  <AlertDialog.Root>
                    <AlertDialog.Trigger asChild>
                      <Button size="sm" variant="quiet" disabled={disabled}>
                        <Icon name="trash" size="sm" />
                        删除任务
                      </Button>
                    </AlertDialog.Trigger>
                    <AlertDialog.Content>
                      <AlertDialog.Title>删除任务？</AlertDialog.Title>
                      <AlertDialog.Description>
                        确定要删除任务「{task.title}」吗？此操作无法撤销。
                      </AlertDialog.Description>
                      <div className={styles.row}>
                        <AlertDialog.Cancel asChild>
                          <Button>取消</Button>
                        </AlertDialog.Cancel>
                        <AlertDialog.Action asChild>
                          <Button
                            disabled={disabled}
                            data-delete-task={task.taskId}
                            data-task-scope={target.scope}
                            onClick={() =>
                              void submit({ kind: "delete", ...target, confirmed: true })
                            }
                          >
                            确认删除
                          </Button>
                        </AlertDialog.Action>
                      </div>
                    </AlertDialog.Content>
                  </AlertDialog.Root>
                </div>
                <details open={!!task.scheduledUntil}>
                  <summary>
                    定时挂起
                    {task.scheduledUntil &&
                      ` · ${new Date(task.scheduledUntil).toLocaleString("zh-CN")}`}
                  </summary>
                  <div className={styles.stack}>
                    <label htmlFor={`${id}-5`}>
                      挂起至
                      <Input
                        id={`${id}-5`}
                        type="datetime-local"
                        value={until}
                        onChange={(e) => setUntil(e.target.value)}
                      />
                    </label>
                    <label htmlFor={`${id}-6`}>
                      原因
                      <Input
                        id={`${id}-6`}
                        value={reason}
                        maxLength={1024}
                        onChange={(e) => setReason(e.target.value)}
                      />
                    </label>
                    <div className={styles.row}>
                      <Button disabled={disabled} onClick={schedule}>
                        设置定时
                      </Button>
                      {task.scheduledUntil && (
                        <Button
                          disabled={disabled}
                          onClick={() => void submit({ kind: "clear", ...target })}
                        >
                          清除定时
                        </Button>
                      )}
                    </div>
                  </div>
                </details>
                <section className={styles.stack}>
                  <strong>评论</strong>
                  {task.comments.map((c) => (
                    <div key={c.commentId}>
                      <small>{new Date(c.createdAt).toLocaleString("zh-CN")}</small>
                      <div>{c.body}</div>
                    </div>
                  ))}
                  <TextArea
                    aria-label="写评论"
                    maxLength={65536}
                    value={comment}
                    onChange={(e) => setComment(e.target.value)}
                  />
                  <Button
                    disabled={disabled || !comment.trim()}
                    onClick={() => void submit({ kind: "comment", ...target, body: comment })}
                  >
                    添加评论
                  </Button>
                </section>
              </>
            )}
          </>
        )}
      </Dialog.Content>
    </Dialog.Root>
  );
}
