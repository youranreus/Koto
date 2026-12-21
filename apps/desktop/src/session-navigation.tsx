import { Button, Dialog, Input } from "@koto/design";
import { useEffect, useState } from "react";
import type { Intent, View } from "./access.ts";
import styles from "./onboarding.module.css";
import { SessionSearch, SessionSidebar } from "./session-picker.tsx";
import type { SessionAction, SessionItem } from "./session-search.ts";
import { sessionKey } from "./session-search.ts";
import type { useWorkspaceCommands } from "./workspace-commands.ts";

type Run = (intent: Intent) => Promise<View | undefined>;
export type SessionDialogTarget = { item: SessionItem; key: string; action: SessionAction };
function matches(view: View, item: SessionItem) {
  return (
    item.sessionId === view.sessionId &&
    item.projectId === view.projectId &&
    item.machineId === view.machineId &&
    view.session?.cwd === item.path
  );
}
function SessionDialog({
  target,
  close,
  apply,
  busy,
}: {
  target: SessionDialogTarget;
  close: () => void;
  apply: (intent: Intent) => void;
  busy: boolean;
}) {
  const { action, item } = target;
  const [title, setTitle] = useState(item.title);
  const [remove, setRemove] = useState(false);
  const ids = { projectId: item.projectId, sessionId: item.sessionId };
  const rename = action === "rename";
  const deletion = action === "delete";
  const label = rename
    ? "重命名"
    : deletion
      ? "永久删除会话"
      : action === "settle"
        ? "标记完成"
        : "重新打开";
  function submit() {
    if (busy) return;
    if (rename) {
      if (title.trim()) apply({ kind: "renameSession", ...ids, title: title.trim() });
    } else if (deletion)
      apply({
        kind: "deleteSession",
        ...ids,
        confirmed: true,
        ...(remove && item.worktreeId ? { confirmedWorktreeId: item.worktreeId } : {}),
      });
    else apply({ kind: action === "settle" ? "settleSession" : "reopenSession", ...ids });
  }
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <Dialog.Content dismissOnOutside={!deletion}>
        <Dialog.Title>{label}</Dialog.Title>
        <Dialog.Description>
          「{item.title}」 · {item.machine} · {item.project}
          {deletion ? "。删除后无法恢复。" : ""}
        </Dialog.Description>
        {rename && (
          <Input
            value={title}
            aria-label="会话名称"
            onChange={(e) => setTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing && !e.repeat) submit();
            }}
          />
        )}
        {deletion && item.worktreeId && (
          <label>
            <input
              type="checkbox"
              checked={remove}
              onChange={(e) => setRemove(e.currentTarget.checked)}
            />
            同时移除 Worktree <bdi>{item.path}</bdi>
          </label>
        )}
        <div className={styles.actions}>
          <Button disabled={busy} onClick={close}>
            取消
          </Button>
          <Button
            disabled={busy || (rename && !title.trim())}
            onClick={submit}
            data-delete-session={deletion ? item.sessionId : undefined}
            data-project-id={item.projectId}
            data-target-key={target.key}
            data-confirmed-worktree-id={remove ? item.worktreeId : undefined}
          >
            {deletion && remove ? "确认删除并移除 Worktree" : label}
          </Button>
        </div>
      </Dialog.Content>
    </Dialog.Root>
  );
}
export function SessionNavigation({
  view,
  busy,
  commands,
  run,
}: {
  view: View;
  busy: boolean;
  commands: ReturnType<typeof useWorkspaceCommands>;
  run: Run;
}) {
  const { managing: dialog, setManaging: setDialog } = commands;
  const [undo, setUndo] = useState<SessionDialogTarget>();
  const items = view.directory?.items ?? [];
  const selected = items.find((item) => matches(view, item));
  const valid = (target?: SessionDialogTarget) =>
    target &&
    target.key === view.targetKey &&
    selected &&
    sessionKey(target.item) === sessionKey(selected) &&
    target.item.path === selected.path &&
    target.item.worktreeId === selected.worktreeId;
  const expired = dialog && !valid(dialog);
  useEffect(() => {
    if (expired) setDialog(undefined);
  }, [expired, setDialog]);
  function close() {
    setDialog(undefined);
  }
  function apply(target: SessionDialogTarget, intent: Intent) {
    if (!valid(target)) return;
    close();
    void run({ ...intent, targetKey: target.key }).then((next) => {
      if (intent.kind === "settleSession" && next && !next.error && matches(next, target.item))
        setUndo(target);
      else setUndo(undefined);
    });
  }
  const onSelect = (item: SessionItem) => commands.openSession(item);
  async function manage(action: SessionAction, item: SessionItem) {
    const target = matches(view, item) ? view : await onSelect(item);
    if (
      !target?.targetKey ||
      !target.connected ||
      !matches(target, item) ||
      target.detail !== "ready"
    )
      return;
    const next = target.directory?.items.find((v) => matches(target, v));
    if (!next || next.worktreeId !== item.worktreeId || next.settled !== item.settled) return;
    setDialog({ key: target.targetKey, item: next, action });
  }
  const common = { items, busy, selected, onSelect };
  return (
    <>
      {undo && valid(undo) && selected?.settled && (
        <div role="status">
          已将「{undo.item.title}」标记完成{" "}
          <Button
            size="sm"
            disabled={busy || !view.connected}
            onClick={() =>
              apply(undo, {
                kind: "reopenSession",
                sessionId: undo.item.sessionId,
                projectId: undo.item.projectId,
              })
            }
          >
            撤销
          </Button>
        </div>
      )}
      <SessionSidebar
        {...common}
        onManage={manage}
        assistantName={view.assistantName ?? "助理"}
        onSource={(id) => {
          if (view.assistant?.sessionId !== id) commands.report("派发来源尚未同步或已失效。");
          else commands.assistant();
        }}
      />
      <SessionSearch
        key={view.targetKey}
        {...common}
        systemPanelOpen={commands.panel}
        open={commands.dialog === "search"}
        onOpenChange={(open) => {
          if (!open) commands.dismissDialog();
        }}
      />
      {dialog && valid(dialog) && (
        <SessionDialog
          target={dialog}
          close={close}
          busy={busy}
          apply={(intent) => apply(dialog, intent)}
        />
      )}
      {commands.dialog === "newSession" && (
        <Dialog.Root
          open
          onOpenChange={(open) => {
            if (!open) commands.dismissDialog();
          }}
        >
          <Dialog.Content>
            <Dialog.Title>新建会话</Dialog.Title>
            <Dialog.Description>选择设备和项目</Dialog.Description>
            {view.hubStatus === "offline" && (
              <Button disabled={busy} onClick={() => void run({ kind: "reconnectHub" })}>
                重连 Hub
              </Button>
            )}
            {(view.directory?.locations ?? []).map((location) => (
              <section key={location.machineId}>
                <h3>
                  {location.machine}
                  {!location.online && ` · ${location.unavailable ?? "离线"}`}
                </h3>
                {location.needsConnection ? (
                  <Button disabled={busy} onClick={() => void run({ kind: "loadSessions" })}>
                    加载项目
                  </Button>
                ) : (
                  location.online && !location.projects.length && <p>该设备上还没有项目</p>
                )}
                {location.projects.map((project) => (
                  <Button
                    key={project.id}
                    disabled={busy || !location.online}
                    onClick={() => {
                      commands.dismissDialog();
                      void run({
                        kind: "startSession",
                        machineId: location.machineId,
                        projectId: project.id,
                        projectPath: project.path,
                      });
                    }}
                  >
                    {project.name} · <bdi>{project.path}</bdi>
                  </Button>
                ))}
              </section>
            ))}
            <div className={styles.actions}>
              {!view.remote && view.connected && (
                <Button
                  disabled={busy}
                  onClick={() => {
                    commands.dismissDialog();
                    void run({ kind: "pick" });
                  }}
                >
                  添加项目文件夹
                </Button>
              )}
              <Button aria-label="关闭新建会话" onClick={commands.dismissDialog}>
                取消
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Root>
      )}
    </>
  );
}
