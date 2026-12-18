import type { DispatchAction, TaskAction } from "@koto/client-core";
import {
  Button,
  ComposerEditor,
  Dialog,
  DropdownMenu,
  Icon,
  type IconName,
  Input,
  Select,
  TextArea,
} from "@koto/design";
import { type MindSettingsUpdateParams, mindKeyProvider, mindKeyProviders } from "@koto/protocol";
import { useCallback, useEffect, useId, useMemo, useState } from "react";
import type { DesktopBridge, HubStatus, Intent, View } from "../access.ts";
import type { AssistantAction, CollaborationIntent } from "../assistant-actions.ts";
import { maxPastes, pasteLimit, pasteSize, pasteThreshold } from "../paste.ts";
import { runtimeNames } from "../session-actions.ts";
import { type Draft, WorkspaceOptionsEditor } from "../session-options.tsx";
import { type AssistantPreferences, settingsGesture } from "../settings-access.ts";
import { TaskBoard } from "../task-board.tsx";
import { type CollaborationSource, resolveCollaborationSource } from "./assistant-controller.ts";

type AssistantData = NonNullable<View["assistant"]>;
type DispatchViewData = AssistantData["dispatch"];
type Proposal = DispatchViewData["proposals"][number];
type PanicAction = Extract<DispatchAction, { kind: "panic" }>;
type HandoffHarness = Extract<DispatchAction, { kind: "prepare" }>["targetHarnessId"];

const DISPATCH_TOOLS: Record<HandoffHarness, string> = {
  codex: "Codex",
  claude: "Claude",
  antigravity: "Antigravity",
  acp: "ACP",
};

const DISPATCH_ACTION_LABELS = {
  create_coding_session: "新建会话",
  continue_coding_session: "继续会话",
  interrupt_coding_session: "中断会话",
  handoff_coding_session: "交接会话",
} as const;

const DISPATCH_STATUS_LABELS = {
  approved: "已批准",
  rejected: "已拒绝",
  cancelled: "已取消",
  expired: "已过期",
  pending: "待审批",
} as const;

const RUNTIME_MODES = ["approval-required", "auto-accept-edits", "auto", "full-access"] as const;
const RUNTIME_ICONS: readonly IconName[] = ["shield", "pencil", "terminal", "laugh"];

const MIND_STATUS_LABELS = {
  ready: "就绪",
  starting: "正在启动",
  restarting: "正在重启",
  degraded: "部分功能不可用",
  stopped: "已停止",
} as const;

const REASONING_OPTIONS = [
  { value: "__default__", label: "默认" },
  { value: "low", label: "低" },
  { value: "medium", label: "中" },
  { value: "high", label: "高" },
] as const;

export function EmergencyStopButton({
  view,
  targetKey,
  run,
}: {
  view: DispatchViewData;
  targetKey?: string | undefined;
  run: (action: DispatchAction) => Promise<boolean>;
}) {
  const [choice, setChoice] = useState<Pick<PanicAction, "target" | "lock">>();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const panic =
    choice && ({ kind: "panic", ...choice, confirmed: true, token: view.token } as const);
  const selected = choice?.target;
  const machine =
    selected?.scope === "machine"
      ? view.machines.find((m) => m.machineId === selected.machineId)
      : undefined;
  const all = selected?.scope === "global";
  const locked = all ? view.globalLocked : machine?.locked;
  const busy = view.pending.includes("panic");
  const staleState = Boolean(choice && (locked !== !choice.lock || (!all && view.globalLocked)));

  function close() {
    setOpen(false);
    setChoice(undefined);
    setError("");
  }

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (busy) return;
        if (next) setOpen(true);
        else close();
      }}
    >
      <Dialog.Trigger asChild>
        <Button
          size="sm"
          variant={view.globalLocked ? "danger" : "secondary"}
          disabled={!view.connected}
          data-emergency-trigger="true"
        >
          <Icon name={view.globalLocked ? "lock" : "shield-alert"} size="xs" />
          <span>{view.globalLocked ? "解除锁定" : "紧急停止"}</span>
        </Button>
      </Dialog.Trigger>
      <Dialog.Content dismissOnOutside={false}>
        <Dialog.Title>紧急停止与解除锁定</Dialog.Title>
        <Dialog.Description>
          停止所选范围的派发，取消待审批请求并中断相关任务。解除锁定不会自动重启任务。
        </Dialog.Description>
        <div className="m7DialogStack">
          {!choice ? (
            <>
              <Button
                variant={view.globalLocked ? "secondary" : "danger"}
                onClick={() => setChoice({ target: { scope: "global" }, lock: !view.globalLocked })}
              >
                {view.globalLocked ? "解除全局锁定" : "全局紧急停止"}
              </Button>
              {!view.globalLocked &&
                view.machines.map((m) => (
                  <Button
                    key={m.machineId}
                    variant="secondary"
                    onClick={() =>
                      setChoice({
                        target: { scope: "machine", machineId: m.machineId },
                        lock: !m.locked,
                      })
                    }
                  >
                    {m.locked ? "解除锁定" : "停止"} {m.name}
                    {!m.online && "（离线）"}
                  </Button>
                ))}
            </>
          ) : (
            <>
              {staleState && (
                <div className="m7InlineAlert" role="alert">
                  锁定状态已变化，请取消后重新选择。
                </div>
              )}
              <strong className="m7ConfirmScope">
                所选范围为：{all ? "全部设备" : (machine?.name ?? "已失效的设备")}
              </strong>
              <Button
                disabled={busy || !view.connected || staleState}
                variant={choice.lock ? "danger" : "primary"}
                data-collaboration-target={targetKey}
                data-dispatch-action={JSON.stringify(panic)}
                onClick={async () => {
                  if (!panic) return;
                  setError("");
                  const ok = await run(panic);
                  if (ok) close();
                  else setError("操作未确认，请刷新并核对结果。");
                }}
              >
                {choice.lock ? "确认停止" : "确认解除"}
              </Button>
            </>
          )}
          {error && (
            <div className="m7InlineAlert" role="alert">
              {error}
            </div>
          )}
          <div className="m7DialogFooter">
            {choice && (
              <Button variant="ghost" disabled={busy} onClick={() => setChoice(undefined)}>
                返回选择
              </Button>
            )}
            <Button variant="secondary" disabled={busy} onClick={close}>
              取消
            </Button>
          </div>
        </div>
      </Dialog.Content>
    </Dialog.Root>
  );
}

export function AssistantHeaderActions({
  assistant,
  targetKey,
  drawerOpen,
  onToggleDrawer,
  onOpenKanban,
  onDispatch,
}: {
  assistant?: AssistantData | undefined;
  targetKey?: string | undefined;
  drawerOpen: boolean;
  onToggleDrawer: () => void;
  onOpenKanban: () => void;
  onDispatch: (action: DispatchAction) => Promise<boolean>;
}) {
  if (!assistant) return null;
  const openTasksCount = assistant.tasks.tasks.filter(
    (t) => t.status !== "done" && t.status !== "cancelled",
  ).length;
  return (
    <div className="actions m7HeaderActions" data-assistant-header-actions="true">
      {!assistant.connected && (
        <span className="m7StatusPill offline" role="status">
          离线 · 仍可编辑草稿
        </span>
      )}
      <EmergencyStopButton
        key={assistant.dispatch.token}
        view={assistant.dispatch}
        targetKey={targetKey}
        run={onDispatch}
      />
      <Button
        size="sm"
        variant={drawerOpen ? "secondary" : "ghost"}
        aria-pressed={drawerOpen}
        data-task-drawer-toggle="true"
        onClick={onToggleDrawer}
      >
        <Icon name="panel-right" size="xs" />
        <span>{drawerOpen ? "收起任务抽屉" : "任务抽屉"}</span>
        {openTasksCount > 0 && <span className="m7HeaderCount">{openTasksCount}</span>}
      </Button>
      <Button
        size="sm"
        variant="ghost"
        data-open-kanban-btn="true"
        onClick={onOpenKanban}
        title="全屏任务看板（⇧⌘K）"
      >
        <Icon name="columns-2" size="xs" />
        <span>任务看板</span>
      </Button>
    </div>
  );
}

export function AssistantPinnedFocusBar({
  assistant,
  sources,
  disabled,
  onOpenSource,
  onUnpin,
}: {
  assistant: AssistantData;
  sources: readonly CollaborationSource[];
  disabled: boolean;
  onOpenSource: (uri: string) => void;
  onUnpin: (uri: string) => void;
}) {
  if (assistant.pinnedFocus.length === 0) return null;
  return (
    <div className="m7PinnedBar" data-pinned-focus-bar="true">
      <span className="m7PinnedLabel">
        <Icon name="pin" size="xs" />
        <span>固定上下文</span>
      </span>
      <div className="m7PinnedList">
        {assistant.pinnedFocus.map(({ uri }) => {
          const item = resolveCollaborationSource(sources, uri);
          return (
            <span key={uri} className="m7SourceChip pinned">
              <button type="button" className="m7SourceChipLink" onClick={() => onOpenSource(uri)}>
                {item?.title ?? "来源不可用"}
              </button>
              <button
                type="button"
                className="m7SourceChipAction"
                disabled={disabled}
                aria-label="取消固定"
                title="取消固定"
                onClick={() => onUnpin(uri)}
              >
                <Icon name="x" size="xs" />
              </button>
            </span>
          );
        })}
      </div>
    </div>
  );
}

function DispatchProposalCard({
  item,
  view,
  assistantName,
  targetKey,
  run,
}: {
  item: Proposal;
  view: DispatchViewData;
  assistantName: string;
  targetKey?: string | undefined;
  run: (action: DispatchAction) => Promise<boolean>;
}) {
  const [prompt, setPrompt] = useState(item.prompt);
  const [error, setError] = useState("");
  const allowed = RUNTIME_MODES.slice(0, RUNTIME_MODES.indexOf(item.mindMaxRuntimeMode) + 1);
  const [runtimeMode, setRuntimeMode] = useState(
    allowed.includes(item.requestedRuntimeMode)
      ? item.requestedRuntimeMode
      : item.mindMaxRuntimeMode,
  );
  const [now, setNow] = useState(Date.now);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const seconds = Math.max(0, Math.ceil((Date.parse(item.expiresAt) - now) / 1000));
  const blocked = !view.connected || seconds === 0 || view.pending.includes(item.proposalId);
  const machine = view.machines.find((m) => m.machineId === item.targetMachineId);
  const locked = Boolean(machine?.locked || view.globalLocked);
  const interrupt = item.action === "interrupt_coding_session";
  const base = { token: view.token, proposalId: item.proposalId };
  const approve = { ...base, kind: "approve", prompt, runtimeMode } as const;
  const reject = { ...base, kind: "reject" } as const;

  const workspaceLabel =
    item.workspace === "main"
      ? "项目主目录"
      : item.workspace === "new_worktree"
        ? "新建 Worktree"
        : "现有 Worktree";
  const dirtyLabel =
    item.dirty === undefined ? "工作区状态未知" : item.dirty ? "有未提交更改" : "工作区干净";

  async function submit(action: DispatchAction) {
    setError("");
    const ok = await run(action);
    if (!ok) setError("操作未确认，请刷新并核对结果。");
  }

  return (
    <article
      className="m7DispatchCard"
      data-dispatch-proposal={item.proposalId}
      aria-label={`${assistantName}派发请求`}
    >
      <div className="m7DispatchCardHead">
        <div className="m7DispatchCardTitle">
          <Icon name="corner-up-right" size="xs" />
          <strong>{assistantName}派发请求</strong>
          <span className="m7DispatchMeta">
            {DISPATCH_ACTION_LABELS[item.action]} · {item.targetMachineName} /{" "}
            {item.targetProjectName}
            {item.targetHarnessId ? ` · ${DISPATCH_TOOLS[item.targetHarnessId]}` : ""}
          </span>
        </div>
        <span className={`m7DispatchCountdown ${seconds === 0 ? "expired" : ""}`}>
          {seconds > 0
            ? `剩余 ${Math.floor(seconds / 60)} 分 ${String(seconds % 60).padStart(2, "0")} 秒`
            : "已过期"}
        </span>
      </div>
      <div className="m7DispatchSubmeta">
        {item.title && <span>{item.title}</span>}
        <span>{workspaceLabel}</span>
        {item.branch && <span>{item.branch}</span>}
        <span>{dirtyLabel}</span>
      </div>
      {!interrupt && (
        <div className="m7DispatchFields">
          <TextArea
            aria-label="任务内容"
            disabled={blocked}
            rows={3}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
          />
          <div className="m7DispatchPermissionRow">
            <span>执行权限</span>
            <Select.Root
              value={runtimeMode}
              disabled={blocked}
              onValueChange={(value) => {
                const mode = allowed.find((v) => v === value);
                if (mode) setRuntimeMode(mode);
              }}
            >
              <Select.Trigger aria-label="执行权限">
                <Select.Value />
                <Select.Icon />
              </Select.Trigger>
              <Select.Content>
                {allowed.map((mode, idx) => (
                  <Select.Item key={mode} value={mode}>
                    <Icon name={RUNTIME_ICONS[idx] ?? "shield"} size="sm" />
                    {runtimeNames[mode]}
                  </Select.Item>
                ))}
              </Select.Content>
            </Select.Root>
          </div>
        </div>
      )}
      {(!machine?.online || locked) && (
        <div className="m7InlineAlert" role="status">
          {locked ? "设备已锁定" : "目标设备离线"}，暂时无法批准。
        </div>
      )}
      {error && (
        <div className="m7InlineAlert" role="alert">
          {error}
        </div>
      )}
      <div className="m7DispatchActions">
        <Button
          size="sm"
          variant="primary"
          disabled={blocked || !machine?.online || locked || (!interrupt && !prompt.trim())}
          data-collaboration-target={targetKey}
          data-dispatch-action={JSON.stringify(approve)}
          onClick={() => void submit(approve)}
        >
          批准
        </Button>
        <Button
          size="sm"
          variant="secondary"
          disabled={blocked}
          data-collaboration-target={targetKey}
          data-dispatch-action={JSON.stringify(reject)}
          onClick={() => void submit(reject)}
        >
          拒绝
        </Button>
      </div>
    </article>
  );
}

export function AssistantDispatchSection({
  view,
  assistantName,
  targetKey,
  run,
  onOpenSession,
}: {
  view: DispatchViewData;
  assistantName: string;
  targetKey?: string | undefined;
  run: (action: DispatchAction) => Promise<boolean>;
  onOpenSession: (machineId: string, projectId: string, sessionId: string) => void;
}) {
  const pending = view.proposals.filter((p) => p.status === "pending");
  const resolved = view.proposals.filter((p) => p.status !== "pending");
  const hasAny =
    pending.length > 0 || resolved.length > 0 || Boolean(view.notice) || view.globalLocked;

  if (!hasAny) return null;

  return (
    <section className="m7DispatchSection" aria-label="待审批派发" data-dispatch-section="true">
      {view.globalLocked && (
        <div className="m7GlobalLockBanner" role="alert">
          <Icon name="lock" size="sm" />
          <span>已全局紧急停止，当前所有跨设备派发与审批均已暂停。</span>
        </div>
      )}
      {view.notice && (
        <div className="m7DispatchNotice" role="status">
          <span>{view.notice}</span>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => void run({ kind: "refresh", token: view.token })}
          >
            刷新派发
          </Button>
        </div>
      )}
      {pending.length > 0 && (
        <div className="m7DispatchPendingHead">
          <strong>待审批派发（{pending.length}）</strong>
          <Button
            size="sm"
            variant="ghost"
            disabled={!view.connected}
            onClick={() => void run({ kind: "refresh", token: view.token })}
          >
            刷新派发
          </Button>
        </div>
      )}
      {pending.map((proposal) => (
        <DispatchProposalCard
          key={`${view.token}:${proposal.proposalId}`}
          item={proposal}
          view={view}
          assistantName={assistantName}
          targetKey={targetKey}
          run={run}
        />
      ))}
      {resolved.length > 0 && (
        <details className="m7DispatchResolved">
          <summary>近期派发（{resolved.length}）</summary>
          <div className="m7DispatchResolvedList">
            {resolved.map((p) => {
              const sessionId = p.dispatchedSessionId ?? p.targetSessionId;
              return (
                <div key={p.proposalId} className="m7DispatchResolvedRow">
                  <span>
                    {p.targetMachineName} / {p.title ?? p.targetProjectName} ·{" "}
                    {DISPATCH_STATUS_LABELS[p.status]}
                  </span>
                  {sessionId && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => onOpenSession(p.targetMachineId, p.targetProjectId, sessionId)}
                    >
                      打开会话
                    </Button>
                  )}
                </div>
              );
            })}
          </div>
        </details>
      )}
    </section>
  );
}

export function AssistantRecoveryBanners({
  assistant,
  assistantError,
  targetKey,
  sources,
  onOpenSource,
  onAssistant,
}: {
  assistant: AssistantData;
  assistantError?: string | undefined;
  targetKey?: string | undefined;
  sources: readonly CollaborationSource[];
  onOpenSource: (uri: string) => void;
  onAssistant: (action: AssistantAction) => void;
}) {
  const [resolveConfirm, setResolveConfirm] = useState<string>();
  const [retryConfirm, setRetryConfirm] = useState<string>();
  const disabled = !assistant.connected || assistant.busy;
  const unknown = assistant.unknown;
  const resolveAction = unknown && { kind: "resolveUnknown" as const, ...unknown };
  const op = assistant.failed ?? assistant.pending;
  const isUnknownSend = Boolean(assistant.pending);

  return (
    <div className="m7RecoveryStack">
      {assistantError && (
        <div className="m7InlineAlert" role="alert">
          <Icon name="circle-alert" size="sm" />
          <span>{assistantError}</span>
        </div>
      )}

      {unknown && (
        <section className="m7RecoveryCard" role="status" data-assistant-unknown-turn="true">
          <div className="m7RecoveryBody">
            <strong>上次回复状态未知</strong>
            <p>请先核对记录。结束等待不会自动重发消息。</p>
          </div>
          <div className="m7RecoveryActions">
            <Button
              size="sm"
              variant="secondary"
              disabled={disabled}
              data-collaboration-target={targetKey}
              data-assistant-action={
                resolveConfirm === unknown.admissionId ? JSON.stringify(resolveAction) : undefined
              }
              onClick={() => {
                if (!resolveAction) return;
                if (resolveConfirm !== unknown.admissionId) {
                  setResolveConfirm(unknown.admissionId);
                  return;
                }
                setResolveConfirm(undefined);
                onAssistant(resolveAction);
              }}
            >
              {resolveConfirm === unknown.admissionId ? "确认结束等待" : "结束等待"}
            </Button>
          </div>
        </section>
      )}

      {op && (
        <section className="m7RecoveryCard" role="status" data-assistant-send-recovery="true">
          <div className="m7RecoveryBody">
            <strong>
              {assistant.busy
                ? "正在发送…"
                : isUnknownSend
                  ? "发送结果未知，请先核对记录"
                  : "发送失败"}
            </strong>
            {op.input.text && <p className="m7RecoveryText">{op.input.text}</p>}
            {(op.input.references.length > 0 || op.input.attachments.length > 0) && (
              <div className="m7RecoveryMeta">
                {op.input.references.map((ref) => {
                  const item = resolveCollaborationSource(sources, ref.uri);
                  return (
                    <button
                      type="button"
                      key={ref.uri}
                      className="m7SourceChipLink"
                      onClick={() => onOpenSource(ref.uri)}
                    >
                      {item?.title ?? "来源不可用"}
                    </button>
                  );
                })}
                {op.input.attachments.map((att) => (
                  <span key={att.id} className="m7RecoveryAttachment">
                    <Icon name="paperclip" size="xs" />
                    {att.filename}
                  </span>
                ))}
              </div>
            )}
            {isUnknownSend && retryConfirm === op.clientActionId && (
              <p className="m7RecoveryWarn">这条消息可能已送达，重发可能导致重复执行。</p>
            )}
          </div>
          {!assistant.busy && (
            <div className="m7RecoveryActions">
              {isUnknownSend && (
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={!assistant.connected}
                  onClick={() => onAssistant({ kind: "reconcile" })}
                >
                  核对记录
                </Button>
              )}
              {(!isUnknownSend || assistant.checked) && (
                <>
                  {(() => {
                    const retryAction = {
                      kind: "retry",
                      id: op.clientActionId,
                      confirmUnknown: isUnknownSend,
                    } as const;
                    const discardAction = {
                      kind: "discard",
                      id: op.clientActionId,
                      confirmUnknown: isUnknownSend,
                    } as const;
                    return (
                      <>
                        <Button
                          size="sm"
                          variant="primary"
                          disabled={!assistant.connected}
                          data-collaboration-target={targetKey}
                          data-assistant-action={
                            !isUnknownSend || retryConfirm === op.clientActionId
                              ? JSON.stringify(retryAction)
                              : undefined
                          }
                          onClick={() => {
                            if (isUnknownSend && retryConfirm !== op.clientActionId) {
                              setRetryConfirm(op.clientActionId);
                              return;
                            }
                            setRetryConfirm(undefined);
                            onAssistant(retryAction);
                          }}
                        >
                          {isUnknownSend
                            ? retryConfirm === op.clientActionId
                              ? "确认重发"
                              : "重新发送"
                            : "重试"}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          data-collaboration-target={targetKey}
                          data-assistant-action={JSON.stringify(discardAction)}
                          onClick={() => {
                            setRetryConfirm(undefined);
                            onAssistant(discardAction);
                          }}
                        >
                          丢弃此消息
                        </Button>
                      </>
                    );
                  })()}
                </>
              )}
            </div>
          )}
        </section>
      )}
    </div>
  );
}

export function AssistantComposerPanel({
  assistant,
  assistantName,
  targetKey,
  sources,
  nativePanelOpen,
  sendShortcut,
  onOpenSource,
  onAssistant,
}: {
  assistant: AssistantData;
  assistantName: string;
  targetKey?: string | undefined;
  sources: readonly CollaborationSource[];
  nativePanelOpen?: boolean | undefined;
  sendShortcut: "enter" | "mod-enter";
  onOpenSource: (uri: string) => void;
  onAssistant: (action: AssistantAction) => Promise<boolean>;
}) {
  const [edit, setEdit] = useState<{ text: string }>();
  const [problem, setProblem] = useState("");
  const text = edit?.text ?? assistant.draft.text;
  const { references, attachments } = assistant.draft;
  const running = assistant.status === "running" || Boolean(assistant.stream);
  const disabled = !assistant.connected || assistant.busy;
  const sendable =
    !disabled &&
    !running &&
    !(problem && edit) &&
    !assistant.unknown &&
    !assistant.failed &&
    !assistant.pending &&
    Boolean(text.trim() || references.length > 0 || attachments.length > 0);

  function fire(action: AssistantAction) {
    setProblem("");
    void onAssistant(action);
  }

  function send() {
    if (!sendable) return;
    setProblem("");
    void onAssistant({
      kind: "send",
      text,
      attachmentIds: attachments.map((file) => file.id),
      references: references.map((ref) => ref.uri),
    }).then((ok) => {
      if (ok) setEdit(undefined);
    });
  }

  const shortcutHint = sendShortcut === "mod-enter" ? "⌘Enter" : "Enter";

  return (
    <div className="composerArea m7ComposerArea">
      <div className="composerShell">
        <section
          className="composer composerBox expanded m7ComposerBox"
          data-composer=""
          data-assistant=""
          data-target-key={targetKey}
        >
          {(references.length > 0 || attachments.length > 0) && (
            <div className="m7ComposerChips" data-assistant-composer-chips="true">
              {references.map(({ uri }) => {
                const item = resolveCollaborationSource(sources, uri);
                return (
                  <span key={uri} className="m7SourceChip">
                    <button
                      type="button"
                      className="m7SourceChipLink"
                      onClick={() => onOpenSource(uri)}
                    >
                      {item?.title ?? "来源不可用"}
                    </button>
                    <button
                      type="button"
                      className="m7SourceChipAction"
                      disabled={disabled}
                      aria-label="固定为上下文"
                      title="固定为上下文"
                      onClick={() => fire({ kind: "pin", uri })}
                    >
                      <Icon name="pin" size="xs" />
                    </button>
                    <button
                      type="button"
                      className="m7SourceChipAction"
                      aria-label="移除引用"
                      title="移除引用"
                      onClick={() => fire({ kind: "removeReference", uri })}
                    >
                      <Icon name="x" size="xs" />
                    </button>
                  </span>
                );
              })}
              {attachments.map(({ id, filename }) => (
                <span key={id} className="m7AttachmentChip">
                  <Icon name="paperclip" size="xs" />
                  <span className="m7AttachmentChipName">{filename}</span>
                  <button
                    type="button"
                    className="m7SourceChipAction"
                    aria-label="移除附件"
                    title="移除附件"
                    onClick={() => fire({ kind: "removeAttachment", id })}
                  >
                    <Icon name="x" size="xs" />
                  </button>
                </span>
              ))}
            </div>
          )}

          <div className="composerExpandedStack">
            <div className="composerEditorLine">
              <ComposerEditor
                label={`发送给${assistantName}`}
                context={`mind:${assistant.sessionId ?? "primary"}`}
                value={text}
                panel={Boolean(nativePanelOpen)}
                placeholder={`向${assistantName}提问，输入 @ 引用跨设备项目、会话、任务或设备…`}
                modEnter={sendShortcut === "mod-enter"}
                complete={async ({ kind, query }) =>
                  kind !== "file"
                    ? []
                    : sources
                        .filter((source) =>
                          source.title.toLowerCase().includes(query.toLowerCase()),
                        )
                        .slice(0, 50)
                        .map((source) => ({ label: source.title, token: source.uri }))
                }
                onChange={(nextText) => {
                  const pending = { text: nextText };
                  setEdit(pending);
                  setProblem("");
                  void onAssistant({ kind: "draft", text: nextText }).then((ok) => {
                    if (ok) setEdit((prev) => (prev === pending ? undefined : prev));
                    else setProblem("草稿未保存，请检查输入后重试。");
                  });
                }}
                onPaste={(event) => {
                  const data = event.clipboardData;
                  const pastedText = data.getData("text/plain");
                  if (
                    data.files.length > 0 ||
                    data.types.includes("image/png") ||
                    data.getData("text/uri-list").startsWith("file:")
                  ) {
                    event.preventDefault();
                    fire({ kind: "pasteAttachment" });
                    return;
                  }
                  const size = pasteSize(pastedText);
                  if (size <= pasteThreshold) return;
                  event.preventDefault();
                  if (size > pasteLimit) {
                    setProblem("粘贴的文本超过 10 MiB，请缩短后再试。");
                  } else if (attachments.length >= maxPastes) {
                    setProblem("每条消息最多添加 5 个附件，请先移除部分附件。");
                  } else {
                    fire({ kind: "pasteText", text: pastedText });
                  }
                }}
                onSubmit={send}
                inline
              />
            </div>

            {problem && (
              <div className="m7InlineAlert" role="alert">
                {problem}
              </div>
            )}

            <div className="composerToolbar">
              <div className="composerToolbarLeft">
                <DropdownMenu.Root>
                  <DropdownMenu.Trigger asChild>
                    <button
                      type="button"
                      className="composerCircleBtn"
                      data-attach-button=""
                      aria-label="添加附件"
                      title="添加附件"
                    >
                      <Icon name="plus" size="base" />
                    </button>
                  </DropdownMenu.Trigger>
                  <DropdownMenu.Content side="top" align="start">
                    <DropdownMenu.Item onSelect={() => fire({ kind: "attachFile" })}>
                      <Icon name="paperclip" size="sm" />
                      <span>添加文件…</span>
                    </DropdownMenu.Item>
                    <DropdownMenu.Item
                      data-paste-attachment=""
                      data-composer=""
                      data-assistant=""
                      data-target-key={targetKey}
                      onSelect={() => fire({ kind: "pasteAttachment" })}
                    >
                      <Icon name="clipboard-paste" size="sm" />
                      <span>粘贴剪贴板图片</span>
                    </DropdownMenu.Item>
                  </DropdownMenu.Content>
                </DropdownMenu.Root>

                <Select.Root
                  value=""
                  disabled={sources.length === 0}
                  onValueChange={(uri) => {
                    if (uri) fire({ kind: "addReference", uri });
                  }}
                >
                  <Select.Trigger aria-label="添加引用" className="m7RefPickerTrigger">
                    <Icon name="at-sign" size="xs" />
                    <Select.Value placeholder="引用" />
                    <Select.Icon asChild>
                      <Icon name="chevron-down" size="xs" />
                    </Select.Icon>
                  </Select.Trigger>
                  <Select.Content>
                    {sources.map((item) => (
                      <Select.Item key={item.uri} value={item.uri}>
                        {item.title}
                      </Select.Item>
                    ))}
                  </Select.Content>
                </Select.Root>
              </div>

              <div className="composerToolbarRight">
                {running ? (
                  <button
                    type="button"
                    className="composerPrimaryBtn stop"
                    data-stop-button=""
                    aria-label={`停止${assistantName}回复`}
                    title={`停止${assistantName}回复`}
                    disabled={disabled}
                    onClick={() => fire({ kind: "interrupt" })}
                  >
                    <Icon name="stop" size="xs" />
                  </button>
                ) : (
                  <button
                    type="button"
                    className="composerPrimaryBtn"
                    data-send-button=""
                    aria-label={`发送给${assistantName}`}
                    title={`发送给${assistantName}（${shortcutHint}）`}
                    disabled={!sendable}
                    onClick={send}
                  >
                    <Icon name="arrow-up" size="base" />
                  </button>
                )}
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}

export function AssistantUnpairedView({
  assistantName,
  hubStatus,
  busy,
  onOpenServiceSettings,
  onReconnectHub,
}: {
  assistantName: string;
  hubStatus?: HubStatus | undefined;
  busy: boolean;
  onOpenServiceSettings: () => void;
  onReconnectHub: () => void;
}) {
  const needsReconnect = hubStatus === "offline" || hubStatus === "reconnect";
  return (
    <div className="m7UnpairedEmpty" data-assistant-unpaired="true">
      <div className="empty">
        <Icon name="sparkles" size="hero" />
        <h2>连接 Hub 以启用{assistantName}</h2>
        <p>
          {hubStatus === "reconnect"
            ? "Hub 配对凭证已失效，请前往「服务连接」重新配对。"
            : hubStatus === "offline"
              ? "当前无法连接到 Hub，重新连接后可继续使用跨设备任务与派发。"
              : `连接 Hub 后即可与${assistantName}对话、管理任务看板并向远程设备派发编码任务。`}
        </p>
      </div>
      <div className="m7UnpairedActions">
        {needsReconnect && hubStatus === "offline" && (
          <Button variant="primary" disabled={busy} onClick={onReconnectHub}>
            重连 Hub
          </Button>
        )}
        <Button
          variant={needsReconnect && hubStatus === "offline" ? "secondary" : "primary"}
          onClick={onOpenServiceSettings}
        >
          前往服务连接
        </Button>
      </div>
    </div>
  );
}

export function AssistantKanbanView({
  assistant,
  assistantName,
  focusUri,
  onBackToAssistant,
  onTask,
}: {
  assistant: AssistantData;
  assistantName: string;
  focusUri?: string | undefined;
  onBackToAssistant: () => void;
  onTask: (action: TaskAction) => Promise<void>;
}) {
  return (
    <div className="m7KanbanPage" data-kanban-page="true">
      <div className="m7KanbanPageHead">
        <Button size="sm" variant="ghost" onClick={onBackToAssistant}>
          <Icon name="chevron-left" size="xs" />
          <span>返回{assistantName}</span>
        </Button>
        {focusUri && assistant.tasks.stale && (
          <span className="m7InlineAlert" role="alert">
            任务看板尚未同步，请连接 Hub 后刷新。
          </span>
        )}
      </div>
      <div className="m7KanbanPageBody koto-scroll-area">
        <TaskBoard
          view={assistant.tasks}
          assistantName={assistantName}
          compact={false}
          focusUri={focusUri}
          onAssistant={onBackToAssistant}
          run={onTask}
        />
      </div>
    </div>
  );
}

export function CrossMachineHandoffModal({
  open,
  view,
  machineId,
  sessionId,
  targetKey: collaborationKey,
  onClose,
  onDispatch,
  onOpenSession,
}: {
  open: boolean;
  view: DispatchViewData;
  machineId: string;
  sessionId: string;
  targetKey?: string | undefined;
  onClose: () => void;
  onDispatch: (action: DispatchAction) => Promise<boolean>;
  onOpenSession: (machineId: string, projectId: string, sessionId: string) => void;
}) {
  const [selectedTarget, setSelectedTarget] = useState("");
  const [tool, setTool] = useState<HandoffHarness>("codex");
  const [note, setNote] = useState("");
  const [draft, setDraft] = useState<Draft>({ prompt: "" });
  const [autoStartTurn, setAutoStartTurn] = useState(true);
  const [review, setReview] = useState(false);
  const [error, setError] = useState("");

  const busy = view.pending.includes("handoff");
  const preview =
    view.preview?.machineId === machineId && view.preview.sessionId === sessionId
      ? view.preview
      : undefined;
  const recovery = view.unverified?.find(
    (item) => item.machineId === machineId && item.sessionId === sessionId,
  );
  const keyOf = (entry: { machineId: string; projectId: string }) =>
    JSON.stringify([entry.machineId, entry.projectId]);
  const target = preview?.targets.find((item) => keyOf(item) === selectedTarget);
  const ready = (id: string) =>
    !view.globalLocked && view.machines.some((m) => m.machineId === id && m.online && !m.locked);

  const initialPreviewAction = useMemo(
    () =>
      ({
        kind: "preview",
        machineId,
        sessionId,
        token: view.token,
        ...(recovery ? { reviewedId: recovery.id } : {}),
      }) as const,
    [machineId, sessionId, view.token, recovery],
  );

  const selection =
    preview && target
      ? {
          token: view.token,
          previewId: preview.previewId,
          targetMachineId: target.machineId,
          targetProjectId: target.projectId,
        }
      : undefined;
  const options =
    target &&
    view.options?.machineId === target.machineId &&
    view.options.projectId === target.projectId
      ? view.options
      : undefined;
  const prepared =
    review && view.prepared?.action.previewId === preview?.previewId ? view.prepared : undefined;
  const confirmAction =
    prepared &&
    ({
      kind: "handoff",
      token: view.token,
      confirmationId: prepared.confirmationId,
      confirmed: true,
    } as const);

  async function execute(action: DispatchAction) {
    setError("");
    const ok = await onDispatch(action);
    if (!ok) setError("操作未确认，请刷新并核对结果。");
    return ok;
  }

  function loadPreview() {
    setSelectedTarget("");
    setDraft({ prompt: "" });
    setReview(false);
    void execute(initialPreviewAction);
  }

  async function handlePrepare() {
    if (!selection) return;
    const create = draft.createWorktree;
    const createWorktree = create
      ? {
          createBranch: create.createBranch !== false,
          ...(create.branch ? { branch: create.branch } : {}),
          ...(create.baseBranch ? { baseBranch: create.baseBranch } : {}),
          ...(create.runSetupCommand !== undefined
            ? { runSetupCommand: create.runSetupCommand }
            : {}),
        }
      : undefined;
    const ok = await execute({
      kind: "prepare",
      ...selection,
      targetHarnessId: tool,
      autoStartTurn,
      note,
      ...(createWorktree ? { createWorktree } : {}),
      ...(draft.worktreeId ? { worktreeId: draft.worktreeId } : {}),
    });
    if (ok) setReview(true);
  }

  if (!open) return null;

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!busy && !next) onClose();
      }}
    >
      <Dialog.Content className="m7CrossHandoffDialog" data-cross-handoff-modal="true">
        <Dialog.Title>跨设备或切换智能体交接</Dialog.Title>
        <Dialog.Description>
          交接只传递会话摘要，不会同步源码。请核对目标工作目录，新会话默认需审批执行。
        </Dialog.Description>

        <div className="m7DialogStack">
          {recovery ? (
            <>
              <div className="m7InlineAlert" role="alert">
                {busy
                  ? "正在核对交接结果…"
                  : "未能确认交接结果。目标设备可能已创建会话，请先核对派生会话，避免重复交接。"}
              </div>
              {view.links
                .filter(
                  ({ parent, child }) =>
                    parent.machineId === machineId &&
                    parent.sessionId === sessionId &&
                    child.machineId === recovery.targetMachineId &&
                    child.projectId === recovery.targetProjectId,
                )
                .map(({ child }) => (
                  <Button
                    key={child.sessionId}
                    size="sm"
                    variant="secondary"
                    disabled={busy}
                    onClick={() => {
                      onClose();
                      onOpenSession(child.machineId, child.projectId, child.sessionId);
                    }}
                  >
                    打开派生会话 · {child.title}
                  </Button>
                ))}
              <div className="m7DialogFooter">
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={busy}
                  onClick={() => void execute({ kind: "refresh", token: view.token })}
                >
                  刷新派生会话
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  disabled={busy || !view.connected}
                  data-collaboration-target={collaborationKey}
                  data-dispatch-action={JSON.stringify(initialPreviewAction)}
                  onClick={loadPreview}
                >
                  已核对，重新预览
                </Button>
                <Button size="sm" variant="ghost" disabled={busy} onClick={onClose}>
                  取消
                </Button>
              </div>
            </>
          ) : (
            <>
              {!preview ? (
                <div className="m7HandoffLoadRow">
                  <span>读取来源会话摘要与可用目标设备后即可选择交接目标。</span>
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={busy || !view.connected}
                    data-collaboration-target={collaborationKey}
                    data-dispatch-action={JSON.stringify(initialPreviewAction)}
                    onClick={loadPreview}
                  >
                    读取交接目标
                  </Button>
                </div>
              ) : (
                <>
                  <div className="m7HandoffSourceSummary">
                    <strong>
                      {preview.title} {preview.branch && `· ${preview.branch}`}
                    </strong>
                    {!preview.verified && (
                      <div className="m7InlineAlert" role="status">
                        未能核实来源设备的工作目录，部分改动可能缺失。
                      </div>
                    )}
                    {preview.hasUncommittedChanges && (
                      <div className="m7InlineAlert" role="status">
                        有 {preview.changedFilesCount} 个文件未提交，请先核对改动。
                      </div>
                    )}
                    {preview.hasUnpushedCommits && (
                      <div className="m7InlineAlert" role="status">
                        有 {preview.unpushedCommitCount} 次提交未推送，目标设备可能缺少改动。
                      </div>
                    )}
                    {preview.unpushedCommitCount === undefined && (
                      <div className="m7InlineAlert" role="status">
                        无法核实是否有未推送的提交。
                      </div>
                    )}
                  </div>

                  {prepared ? (
                    <div className="m7HandoffPreviewBox">
                      <strong>交接简报预览</strong>
                      <pre className="m7HandoffBriefPre koto-scroll-area">
                        {prepared.renderedPrompt}
                      </pre>
                      <div className="m7HandoffPreviewMeta">
                        {draft.worktreeId
                          ? options?.worktrees.find((w) => w.id === draft.worktreeId)?.path
                          : draft.createWorktree
                            ? "新建 Worktree"
                            : "项目主目录"}{" "}
                        · {autoStartTurn ? "交接后立即开始" : "仅创建会话"}
                      </div>
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={busy}
                        onClick={() => setReview(false)}
                      >
                        修改设置
                      </Button>
                    </div>
                  ) : (
                    <div className="m7HandoffForm">
                      <div className="m7Field">
                        <span>目标设备与项目</span>
                        <Select.Root
                          value={selectedTarget}
                          onValueChange={(next) => {
                            setSelectedTarget(next);
                            setDraft({ prompt: "" });
                          }}
                          disabled={busy}
                        >
                          <Select.Trigger aria-label="目标设备与项目">
                            <Select.Value placeholder="选择目标设备与项目" />
                            <Select.Icon />
                          </Select.Trigger>
                          <Select.Content>
                            {preview.targets.map((t) => {
                              const m = view.machines.find(
                                (entry) => entry.machineId === t.machineId,
                              );
                              return (
                                <Select.Item
                                  key={keyOf(t)}
                                  value={keyOf(t)}
                                  disabled={!ready(t.machineId)}
                                >
                                  {m?.name ?? "未知设备"} · {t.name}（{t.path}）
                                  {!ready(t.machineId) && " · 离线或已锁定"}
                                </Select.Item>
                              );
                            })}
                          </Select.Content>
                        </Select.Root>
                      </div>

                      <div className="m7Field">
                        <span>目标智能体</span>
                        <Select.Root
                          value={tool}
                          onValueChange={(value) => {
                            if (Object.hasOwn(DISPATCH_TOOLS, value)) {
                              setTool(value as HandoffHarness);
                            }
                          }}
                          disabled={busy}
                        >
                          <Select.Trigger aria-label="目标智能体">
                            <Select.Value />
                            <Select.Icon />
                          </Select.Trigger>
                          <Select.Content>
                            {Object.entries(DISPATCH_TOOLS).map(([id, label]) => (
                              <Select.Item key={id} value={id}>
                                {label}
                              </Select.Item>
                            ))}
                          </Select.Content>
                        </Select.Root>
                      </div>

                      {selection && (
                        <WorkspaceOptionsEditor
                          options={options}
                          draft={draft}
                          change={(patch) => setDraft({ ...draft, ...patch })}
                          disabled={busy}
                          load={() => void execute({ kind: "options", ...selection })}
                        />
                      )}

                      <label className="m7CheckRow">
                        <input
                          type="checkbox"
                          checked={autoStartTurn}
                          disabled={busy}
                          onChange={(e) => setAutoStartTurn(e.target.checked)}
                        />
                        <span>交接后立即开始</span>
                      </label>

                      <div className="m7Field">
                        <span>交接备注</span>
                        <TextArea
                          aria-label="交接备注"
                          placeholder="补充交接说明（可选）"
                          disabled={busy}
                          rows={3}
                          value={note}
                          onChange={(e) => setNote(e.target.value)}
                        />
                      </div>
                    </div>
                  )}
                </>
              )}

              {error && (
                <div className="m7InlineAlert" role="alert">
                  {error}
                </div>
              )}

              <div className="m7DialogFooter">
                {preview && (
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={busy || !view.connected}
                    data-collaboration-target={collaborationKey}
                    data-dispatch-action={JSON.stringify(initialPreviewAction)}
                    onClick={loadPreview}
                  >
                    重新读取
                  </Button>
                )}
                {confirmAction ? (
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={busy || !view.connected || !target || !ready(target.machineId)}
                    data-collaboration-target={collaborationKey}
                    data-dispatch-action={JSON.stringify(confirmAction)}
                    onClick={async () => {
                      if (await execute(confirmAction)) {
                        setNote("");
                        onClose();
                      }
                    }}
                  >
                    确认交接
                  </Button>
                ) : (
                  preview && (
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={
                        busy ||
                        !view.connected ||
                        !target ||
                        !ready(target.machineId) ||
                        Boolean((draft.createWorktree || draft.worktreeId) && !options?.git) ||
                        Boolean(
                          draft.createWorktree?.createBranch === false &&
                            !draft.createWorktree.branch,
                        )
                      }
                      onClick={() => void handlePrepare()}
                    >
                      预览简报
                    </Button>
                  )
                )}
                <Button size="sm" variant="ghost" disabled={busy} onClick={onClose}>
                  取消
                </Button>
              </div>
            </>
          )}
        </div>
      </Dialog.Content>
    </Dialog.Root>
  );
}

function AssistantSettingsForm({
  bridge,
  view,
  initial,
  onToast,
}: {
  bridge: DesktopBridge;
  view: View;
  initial: AssistantPreferences;
  onToast: (toast: { message: string; tone?: "default" | "danger" }) => void;
}) {
  const id = useId();
  const [saved, setSaved] = useState(initial);
  const [draft, setDraft] = useState(initial);
  const [key, setKey] = useState<string>();
  const [saving, setSaving] = useState(false);

  const provider = mindKeyProvider(draft.provider);
  const configured =
    Boolean(provider) &&
    (saved.providers.find((item) => mindKeyProvider(item.provider) === provider)?.configured ??
      (provider === mindKeyProvider(saved.provider) && saved.configured));

  const patch: MindSettingsUpdateParams = {};
  for (const field of [
    "displayName",
    "model",
    "provider",
    "reasoningEffort",
    "soulMarkdown",
  ] as const) {
    const value = field === "soulMarkdown" ? draft[field] : draft[field].trim();
    if (saved[field] !== value) patch[field] = value;
  }
  if (key !== undefined && provider) {
    patch.apiKey = key;
    patch.apiKeyProvider = draft.provider.trim();
  }

  const request = { kind: "updateAssistant" as const, targetKey: view.targetKey ?? "", patch };
  const assistantName = view.assistantName?.trim() || "助理";

  function edit(change: Partial<AssistantPreferences>) {
    setDraft((prev) => ({ ...prev, ...change }));
    if (change.provider !== undefined) setKey(undefined);
  }

  async function save() {
    setSaving(true);
    try {
      const result = await bridge.settings?.(request);
      if (!result || !("assistant" in result)) throw Error("invalid_result");
      const next = { ...result.assistant, status: result.assistant.status ?? saved.status };
      setDraft(next);
      setSaved(next);
      setKey(undefined);
      onToast({ message: `已保存${assistantName}设置` });
    } catch {
      onToast({ message: "未保存，请检查模型服务、模型和连接后重试。", tone: "danger" });
    } finally {
      setSaving(false);
    }
  }

  const canSave =
    Object.keys(patch).length > 0 &&
    patch.model !== "" &&
    patch.provider !== "" &&
    !(key !== undefined && !provider);

  return (
    <div className="dailyAssistantForm" data-assistant-settings-form="true">
      <div className="formGroup" data-setting-id="assistant-status">
        <div className="row dailySettingsRow">
          <span className="dailySettingsRowText">
            <strong>{assistantName}服务状态</strong>
            <small>由已连接的 Hub 统一托管并同步至全部客户端</small>
          </span>
          <span className="m7StatusPill">
            {saved.status ? MIND_STATUS_LABELS[saved.status] : "未知"}
          </span>
        </div>
      </div>

      <h4>基础与模型</h4>
      <div className="formGroup">
        <div className="row dailySettingsRow" data-setting-id="assistant-name">
          <span className="dailySettingsRowText">
            <strong>显示名</strong>
            <small>界面中称呼{assistantName}的名称，留空则显示「助理」</small>
          </span>
          <Input
            id={`${id}-name`}
            aria-label={`${assistantName}显示名`}
            placeholder="助理"
            disabled={saving}
            value={draft.displayName}
            onChange={(e) => edit({ displayName: e.target.value })}
          />
        </div>
        <div className="row dailySettingsRow" data-setting-id="assistant-provider">
          <span className="dailySettingsRowText">
            <strong>模型服务</strong>
            <small>选择或输入驱动{assistantName}的模型服务提供商</small>
          </span>
          <div>
            <Input
              id={`${id}-provider`}
              aria-label="模型服务"
              list={`${id}-providers`}
              disabled={saving}
              value={draft.provider}
              onChange={(e) => edit({ provider: e.target.value })}
            />
            <datalist id={`${id}-providers`}>
              {mindKeyProviders.map((item) => (
                <option key={item} value={item} />
              ))}
            </datalist>
          </div>
        </div>
        <div className="row dailySettingsRow" data-setting-id="assistant-model">
          <span className="dailySettingsRowText">
            <strong>模型</strong>
            <small>当前{assistantName}对话使用的模型标识</small>
          </span>
          <Input
            id={`${id}-model`}
            aria-label={`${assistantName}模型`}
            disabled={saving}
            value={draft.model}
            onChange={(e) => edit({ model: e.target.value })}
          />
        </div>
        <div className="row dailySettingsRow" data-setting-id="assistant-reasoning">
          <span className="dailySettingsRowText">
            <strong>思考深度</strong>
            <small>控制{assistantName}回复时的推理深度</small>
          </span>
          <Select.Root
            value={draft.reasoningEffort || "__default__"}
            disabled={saving}
            onValueChange={(next) => edit({ reasoningEffort: next === "__default__" ? "" : next })}
          >
            <Select.Trigger aria-label="思考深度">
              <Select.Value />
              <Select.Icon />
            </Select.Trigger>
            <Select.Content>
              {REASONING_OPTIONS.map((opt) => (
                <Select.Item key={opt.value} value={opt.value}>
                  {opt.label}
                </Select.Item>
              ))}
            </Select.Content>
          </Select.Root>
        </div>
        <div className="row dailySettingsStack" data-setting-id="assistant-key">
          <span className="dailySettingsRowText">
            <strong>
              API Key · {key === "" ? "保存后清除" : configured ? "已配置" : "未配置"}
            </strong>
            <small>
              {provider ? "密钥仅保存于 Hub，用于当前模型服务" : "请选择支持配置密钥的模型服务"}
            </small>
          </span>
          <div className="dailyHubPairRow">
            <Input
              id={`${id}-key`}
              aria-label="API Key"
              disabled={!provider || saving}
              autoComplete="new-password"
              type="password"
              placeholder="留空保持原值"
              value={key ?? ""}
              onChange={(e) => setKey(e.target.value.trim() || undefined)}
            />
            <Button
              size="md"
              variant="secondary"
              disabled={!configured || saving}
              onClick={() => setKey(key === "" ? undefined : "")}
            >
              {key === "" ? "撤销清除" : "清除密钥"}
            </Button>
          </div>
        </div>
      </div>

      <h4>人格与长期原则</h4>
      <div className="formGroup" data-setting-id="assistant-principles">
        <div className="row dailySettingsStack">
          <span className="dailySettingsRowText">
            <strong>人格与长期原则</strong>
            <small>设定{assistantName}的长期沟通风格、边界与协作偏好</small>
          </span>
          <TextArea
            id={`${id}-principles`}
            aria-label="人格与长期原则"
            rows={6}
            disabled={saving}
            value={draft.soulMarkdown}
            onChange={(e) => edit({ soulMarkdown: e.target.value })}
          />
        </div>
      </div>

      <div className="dailySettingsActions">
        <Button
          size="sm"
          variant="secondary"
          disabled={saving || (!Object.keys(patch).length && key === undefined)}
          onClick={() => {
            setDraft(saved);
            setKey(undefined);
          }}
        >
          还原
        </Button>
        <Button
          size="sm"
          variant="primary"
          data-settings-action={settingsGesture(request)}
          disabled={saving || !canSave}
          loading={saving}
          onClick={() => void save()}
        >
          保存设置
        </Button>
      </div>
    </div>
  );
}

export function AssistantSettingsPanel({
  bridge,
  view,
  onToast,
  onOpenServiceSettings,
}: {
  bridge: DesktopBridge;
  view: View;
  onToast: (toast: { message: string; tone?: "default" | "danger" }) => void;
  onOpenServiceSettings?: () => void;
}) {
  const [data, setData] = useState<AssistantPreferences | null | undefined>(undefined);
  const targetKey = view.targetKey ?? "";
  const assistantName = view.assistantName?.trim() || "助理";

  const load = useCallback(() => {
    if (view.hubStatus !== "connected") return;
    setData(undefined);
    void bridge.settings?.({ kind: "assistant", targetKey }).then(
      (result) => {
        setData("assistant" in result ? result.assistant : null);
      },
      () => {
        setData(null);
      },
    );
  }, [bridge, targetKey, view.hubStatus]);

  useEffect(load, [load]);

  return (
    <div className="dailyAssistantPanel" data-settings-assistant="true">
      <h3>{assistantName}</h3>
      {view.hubStatus !== "connected" ? (
        <div className="formGroup">
          <div className="row dailySettingsRow">
            <span className="dailySettingsRowText">
              <strong>连接 Hub 以启用{assistantName}</strong>
              <small>请先在「服务连接」中完成 Hub 配对与连接</small>
            </span>
            {onOpenServiceSettings && (
              <Button size="sm" variant="primary" onClick={onOpenServiceSettings}>
                前往服务连接
              </Button>
            )}
          </div>
        </div>
      ) : data === undefined ? (
        <div className="formGroup">
          <div className="settingsEmptyRow">正在读取{assistantName}设置…</div>
        </div>
      ) : data === null ? (
        <div className="formGroup">
          <div className="row dailySettingsRow">
            <span className="dailySettingsRowText">
              <strong>无法读取{assistantName}设置</strong>
              <small>请检查 Hub 连接后重试</small>
            </span>
            <Button size="sm" variant="secondary" onClick={load}>
              重试
            </Button>
          </div>
        </div>
      ) : (
        <AssistantSettingsForm bridge={bridge} view={view} initial={data} onToast={onToast} />
      )}
    </div>
  );
}
