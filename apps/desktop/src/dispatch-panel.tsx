import type { DispatchAction, DispatchView } from "@koto/client-core";
import { Button, Dialog, Icon, type IconName, Select, TextArea } from "@koto/design";
import { useEffect, useState } from "react";
import styles from "./dispatch-panel.module.css";
import { resolveRuntimeModeForHarness } from "./harness-permissions.ts";
import { runtimeNames } from "./session-actions.ts";

import { type Draft, WorkspaceOptionsEditor } from "./session-options.tsx";

type Props = {
  targetKey?: string | undefined;
  view: DispatchView;
  run: (a: DispatchAction) => Promise<void>;
  onSession: (machineId: string, projectId: string, sessionId: string) => void;
};
type Proposal = DispatchView["proposals"][number];
type Panic = Extract<DispatchAction, { kind: "panic" }>;
type Harness = Extract<DispatchAction, { kind: "prepare" }>["targetHarnessId"];
const tools = {
  codex: "Codex",
  claude: "Claude",
  antigravity: "Antigravity",
  cursor: "Grok Build",
  acp: "ACP",
} satisfies Record<Harness, string>;
const labels = {
  create_coding_session: "新建会话",
  continue_coding_session: "继续会话",
  interrupt_coding_session: "中断会话",
  handoff_coding_session: "交接会话",
};
const states = {
  approved: "已批准",
  rejected: "已拒绝",
  cancelled: "已取消",
  expired: "已过期",
  pending: "待审批",
};
const modeIcons: Record<
  "approval-required" | "auto-accept-edits" | "auto" | "full-access",
  IconName
> = {
  "approval-required": "shield",
  "auto-accept-edits": "pencil",
  auto: "terminal",
  "full-access": "laugh",
};

function useRun(run: Props["run"]) {
  const [error, setError] = useState("");
  async function execute(action: DispatchAction) {
    setError("");
    try {
      await run(action);
      return true;
    } catch {
      setError("操作未确认，请刷新并核对结果。");
      return false;
    }
  }
  return {
    execute,
    error: error && (
      <div className={styles.error} role="alert">
        {error}
      </div>
    ),
  };
}
function Request({
  item,
  view,
  run,
  assistantName,
  targetKey,
}: Pick<Props, "view" | "run" | "targetKey"> & { item: Proposal; assistantName: string }) {
  const { execute, error } = useRun(run);
  const [prompt, setPrompt] = useState(item.prompt);
  const permissionResolution = resolveRuntimeModeForHarness(
    item.requestedRuntimeMode,
    item.mindMaxRuntimeMode,
    { harnessId: item.targetHarnessId },
  );
  const allowed = permissionResolution.allowed;
  const [runtimeMode, setMode] = useState(permissionResolution.mode ?? item.mindMaxRuntimeMode);
  const permissionBlockedReason =
    item.action !== "interrupt_coding_session" ? permissionResolution.blockedReason : undefined;
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.ceil((Date.parse(item.expiresAt) - now) / 1000));
  const blocked = !view.connected || seconds === 0 || view.pending.includes(item.proposalId);
  const machine = view.machines.find((m) => m.machineId === item.targetMachineId);
  const locked = machine?.locked || view.globalLocked;
  const interrupt = item.action === "interrupt_coding_session";
  const base = { token: view.token, proposalId: item.proposalId };
  const approve = { ...base, kind: "approve", prompt, runtimeMode } as const;
  const reject = { ...base, kind: "reject" } as const;
  return (
    <article className={styles.card}>
      <div className={styles.actions}>
        <strong>{assistantName}派发请求</strong>
        <span className={styles.warning}>
          {seconds ? `剩余 ${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒` : "已过期"}
        </span>
      </div>
      <div>
        {labels[item.action]} · {item.targetMachineName} / {item.targetProjectName}{" "}
        {item.targetHarnessId && tools[item.targetHarnessId]}
      </div>
      <div className={styles.detail}>
        {item.title}{" "}
        {item.workspace === "main"
          ? "项目主目录"
          : item.workspace === "new_worktree"
            ? "新建 Worktree"
            : "现有 Worktree"}{" "}
        {item.branch}{" "}
        {item.dirty === undefined ? "工作区状态未知" : item.dirty ? "有未提交更改" : "工作区干净"}
      </div>
      {!interrupt && (
        <>
          <TextArea
            aria-label="任务内容"
            disabled={blocked}
            value={prompt}
            onChange={(event) => setPrompt(event.target.value)}
          />
          <div className={styles.actions}>
            执行权限
            <Select.Root
              value={runtimeMode}
              disabled={blocked || Boolean(permissionBlockedReason)}
              onValueChange={(value) => {
                const mode = allowed.find((v) => v === value);
                if (mode) setMode(mode);
              }}
            >
              <Select.Trigger aria-label="执行权限">
                <Select.Value />
                <Select.Icon />
              </Select.Trigger>
              <Select.Content>
                {allowed.map((mode) => (
                  <Select.Item key={mode} value={mode}>
                    <Icon name={modeIcons[mode]} size="sm" />
                    {runtimeNames[mode]}
                  </Select.Item>
                ))}
              </Select.Content>
            </Select.Root>
          </div>
          {permissionBlockedReason && (
            <span className={styles.warning} role="alert">
              {permissionBlockedReason}
            </span>
          )}
        </>
      )}
      {(!machine?.online || locked) && (
        <span className={styles.warning}>
          {locked ? "设备已锁定" : "目标设备离线"}，暂时无法批准。
        </span>
      )}
      <div className={styles.actions}>
        <Button
          variant="primary"
          disabled={
            blocked ||
            !machine?.online ||
            locked ||
            Boolean(permissionBlockedReason) ||
            (!interrupt && !prompt.trim())
          }
          data-collaboration-target={targetKey}
          data-dispatch-action={JSON.stringify(approve)}
          onClick={() => void execute(approve)}
        >
          批准
        </Button>
        <Button
          disabled={blocked}
          data-collaboration-target={targetKey}
          data-dispatch-action={JSON.stringify(reject)}
          onClick={() => void execute(reject)}
        >
          拒绝
        </Button>
      </div>
      {error}
    </article>
  );
}
function Emergency({ view, run, targetKey }: Pick<Props, "view" | "run" | "targetKey">) {
  const [choice, choose] = useState<Pick<Panic, "target" | "lock">>();
  const panic =
    choice && ({ kind: "panic", ...choice, confirmed: true, token: view.token } as const);
  const selected = choice?.target;
  const [open, setOpen] = useState(false);
  const { execute, error } = useRun(run);
  const machine =
    selected?.scope === "machine"
      ? view.machines.find((m) => m.machineId === selected.machineId)
      : undefined;
  const all = selected?.scope === "global";
  const locked = all ? view.globalLocked : machine?.locked;
  const busy = view.pending.includes("panic");
  function close() {
    setOpen(false);
    choose(undefined);
  }
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(v) => {
        if (!busy) {
          if (v) setOpen(true);
          else close();
        }
      }}
    >
      <Dialog.Trigger asChild>
        <Button size="sm" disabled={!view.connected} className={styles.error}>
          {view.globalLocked ? "解除锁定" : "紧急停止"}
        </Button>
      </Dialog.Trigger>
      <Dialog.Content dismissOnOutside={false}>
        <Dialog.Title>紧急停止与解除锁定</Dialog.Title>
        <Dialog.Description>
          停止所选范围的派发，取消待审批请求并中断相关任务。解除锁定不会自动重启任务。
        </Dialog.Description>
        <div className={styles.stack}>
          {!choice ? (
            <>
              <Button
                onClick={() => choose({ target: { scope: "global" }, lock: !view.globalLocked })}
              >
                {view.globalLocked ? "解除全局锁定" : "全局紧急停止"}
              </Button>
              {!view.globalLocked &&
                view.machines.map((m) => (
                  <Button
                    key={m.machineId}
                    onClick={() =>
                      choose({
                        target: { scope: "machine", machineId: m.machineId },
                        lock: !m.locked,
                      })
                    }
                  >
                    {m.locked ? "解除锁定" : "停止"}
                    {m.name}
                    {!m.online && "（离线）"}
                  </Button>
                ))}
            </>
          ) : (
            <>
              {(locked !== !choice.lock || (!all && view.globalLocked)) && (
                <span role="alert">锁定状态已变化，请取消后重新选择。</span>
              )}
              <strong>所选范围为{all ? "全部设备" : (machine?.name ?? "已失效的设备")}</strong>
              <Button
                disabled={
                  busy || !view.connected || locked !== !choice.lock || (!all && view.globalLocked)
                }
                variant="primary"
                data-collaboration-target={targetKey}
                data-dispatch-action={JSON.stringify(panic)}
                onClick={async () => {
                  if (panic && (await execute(panic))) close();
                }}
              >
                {choice.lock ? "确认停止" : "确认解除"}
              </Button>
            </>
          )}
          {error}
          <Button disabled={busy} onClick={close}>
            取消
          </Button>
        </div>
      </Dialog.Content>
    </Dialog.Root>
  );
}
export function DispatchPanel({
  view,
  run,
  onSession,
  assistantName,
  targetKey,
}: Props & { assistantName: string }) {
  const resolved = view.proposals.filter((p) => p.status !== "pending");
  const { execute, error } = useRun(run);
  return (
    <section className={styles.stack} aria-label="派发请求">
      <div className={styles.actions}>
        <Emergency targetKey={targetKey} key={view.token} view={view} run={run} />
        <Button
          size="sm"
          variant="quiet"
          onClick={() => void execute({ kind: "refresh", token: view.token })}
        >
          刷新派发
        </Button>
      </div>
      {view.notice && <div role="status">{view.notice}</div>}
      {error}
      {view.proposals
        .filter((p) => p.status === "pending")
        .map((p) => (
          <Request
            key={view.token + p.proposalId}
            item={p}
            targetKey={targetKey}
            view={view}
            run={run}
            assistantName={assistantName}
          />
        ))}
      {!!resolved.length && (
        <details>
          <summary>近期派发</summary>
          {resolved.map((p) => {
            const session = p.dispatchedSessionId ?? p.targetSessionId;
            return (
              <div key={p.proposalId} className={styles.actions}>
                {p.targetMachineName} / {p.title ?? p.targetProjectName} · {states[p.status]}
                {session && (
                  <Button
                    size="sm"
                    onClick={() => onSession(p.targetMachineId, p.targetProjectId, session)}
                  >
                    打开会话
                  </Button>
                )}
              </div>
            );
          })}
        </details>
      )}
    </section>
  );
}
type HandoffProps = Props & { machineId: string; sessionId: string };
function Transfer({
  view,
  run,
  sessionId,
  machineId,
  onSession,
  targetKey: collaborationKey,
}: HandoffProps) {
  const { execute, error } = useRun(run);
  const [open, setOpen] = useState(false);
  const [targetKey, select] = useState("");
  const [tool, setTool] = useState<Harness>("codex");
  const [note, setNote] = useState("");
  const busy = view.pending.includes("handoff");
  const preview =
    view.preview?.machineId === machineId && view.preview.sessionId === sessionId
      ? view.preview
      : undefined;
  const key = (p: { machineId: string; projectId: string }) =>
    JSON.stringify([p.machineId, p.projectId]);
  const target = preview?.targets.find((t) => key(t) === targetKey);
  const ready = (id: string) =>
    !view.globalLocked && view.machines.some((m) => m.machineId === id && m.online && !m.locked);
  const [draft, setDraft] = useState<Draft>({ prompt: "" });
  const [autoStartTurn, start] = useState(true);
  const [review, showReview] = useState(false);
  const prepared =
    review && view.prepared?.action.previewId === preview?.previewId ? view.prepared : undefined;
  const recovery = view.unverified?.find(
    (v) => v.machineId === machineId && v.sessionId === sessionId,
  );
  const initial = {
    kind: "preview",
    machineId,
    sessionId,
    token: view.token,
    ...(recovery ? { reviewedId: recovery.id } : {}),
  } as const;
  const selection = preview &&
    target && {
      token: view.token,
      previewId: preview.previewId,
      targetMachineId: target.machineId,
      targetProjectId: target.projectId,
    };
  const options =
    target &&
    view.options?.machineId === target.machineId &&
    view.options.projectId === target.projectId
      ? view.options
      : undefined;
  const confirm =
    prepared &&
    ({
      kind: "handoff",
      token: view.token,
      confirmationId: prepared.confirmationId,
      confirmed: true,
    } as const);
  function load() {
    select("");
    setDraft({ prompt: "" });
    showReview(false);
    void execute(initial);
  }
  async function prepare() {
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
    if (
      await execute({
        kind: "prepare",
        ...selection,
        targetHarnessId: tool,
        autoStartTurn,
        note,
        ...(createWorktree ? { createWorktree } : {}),
        ...(draft.worktreeId ? { worktreeId: draft.worktreeId } : {}),
      })
    )
      showReview(true);
  }
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(v) => {
        if (busy) return;
        setOpen(v);
      }}
    >
      <Dialog.Trigger asChild>
        <Button
          size="sm"
          disabled={!view.connected}
          onClick={recovery ? undefined : load}
          data-collaboration-target={collaborationKey}
          data-dispatch-action={recovery ? undefined : JSON.stringify(initial)}
        >
          交接会话
        </Button>
      </Dialog.Trigger>
      <Dialog.Content className={styles.transfer}>
        <Dialog.Title>跨设备或切换智能体交接</Dialog.Title>
        <Dialog.Description>
          交接只传递会话摘要，不会同步源码。请核对目标工作目录，执行操作需审批。
        </Dialog.Description>
        <div className={styles.stack}>
          {recovery ? (
            <>
              <div role="alert">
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
                    disabled={busy}
                    onClick={() => {
                      setOpen(false);
                      onSession(child.machineId, child.projectId, child.sessionId);
                    }}
                  >
                    打开派生会话 · {child.title}
                  </Button>
                ))}
              <Button
                disabled={busy}
                onClick={() => void execute({ kind: "refresh", token: view.token })}
              >
                刷新派生会话
              </Button>
              <Button
                disabled={busy || !view.connected}
                data-collaboration-target={collaborationKey}
                data-dispatch-action={JSON.stringify(initial)}
                onClick={load}
              >
                已核对，重新预览
              </Button>
              <Button disabled={busy} onClick={() => setOpen(false)}>
                取消
              </Button>
            </>
          ) : (
            <>
              {preview && (
                <>
                  <strong>
                    {preview.title} {preview.branch}
                  </strong>
                  {!preview.verified && (
                    <span className={styles.warning}>
                      未能核实来源设备的工作目录，部分改动可能缺失。
                    </span>
                  )}
                  {preview.hasUncommittedChanges && (
                    <span className={styles.warning}>
                      有 {preview.changedFilesCount} 个文件未提交，请先核对改动。
                    </span>
                  )}
                  {preview.hasUnpushedCommits && (
                    <span className={styles.warning}>
                      有 {preview.unpushedCommitCount} 次提交未推送，目标设备可能缺少改动。
                    </span>
                  )}
                  {preview.unpushedCommitCount === undefined && (
                    <span className={styles.warning}>无法核实是否有未推送的提交。</span>
                  )}
                  {prepared ? (
                    <>
                      <strong>交接简报预览</strong>
                      <div className={styles.scroll}>{prepared.renderedPrompt}</div>
                      <div>
                        {draft.worktreeId
                          ? options?.worktrees.find((w) => w.id === draft.worktreeId)?.path
                          : draft.createWorktree
                            ? "新建 Worktree"
                            : "项目主目录"}{" "}
                        · {autoStartTurn ? "交接后立即开始" : "仅创建会话"}
                      </div>
                      <Button disabled={busy} onClick={() => showReview(false)}>
                        修改设置
                      </Button>
                    </>
                  ) : (
                    <>
                      <Select.Root
                        value={targetKey}
                        onValueChange={(next) => {
                          select(next);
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
                                key={key(t)}
                                value={key(t)}
                                disabled={!ready(t.machineId)}
                              >
                                {m?.name ?? "未知设备"} · {t.name} {t.path}
                                {!ready(t.machineId) && "（离线或已锁定）"}
                              </Select.Item>
                            );
                          })}
                        </Select.Content>
                      </Select.Root>
                      <Select.Root
                        value={tool}
                        onValueChange={(value) => {
                          if (Object.hasOwn(tools, value)) setTool(value as Harness);
                        }}
                        disabled={busy}
                      >
                        <Select.Trigger aria-label="目标智能体">
                          <Select.Value />
                          <Select.Icon />
                        </Select.Trigger>
                        <Select.Content>
                          {Object.entries(tools).map(([id, name]) => (
                            <Select.Item key={id} value={id}>
                              {name}
                            </Select.Item>
                          ))}
                        </Select.Content>
                      </Select.Root>
                      {selection && (
                        <WorkspaceOptionsEditor
                          options={options}
                          draft={draft}
                          change={(patch) => setDraft({ ...draft, ...patch })}
                          disabled={busy}
                          load={() => void execute({ kind: "options", ...selection })}
                        />
                      )}
                      <label>
                        <input
                          type="checkbox"
                          checked={autoStartTurn}
                          disabled={busy}
                          onChange={(e) => start(e.target.checked)}
                        />
                        交接后立即开始
                      </label>
                      <TextArea
                        aria-label="交接备注"
                        placeholder="补充交接说明"
                        disabled={busy}
                        value={note}
                        onChange={(e) => setNote(e.target.value)}
                      />
                    </>
                  )}
                </>
              )}
              {error}
              <div className={styles.actions}>
                <Button
                  disabled={busy || !view.connected}
                  data-collaboration-target={collaborationKey}
                  data-dispatch-action={JSON.stringify(initial)}
                  onClick={load}
                >
                  重新读取
                </Button>
                {confirm ? (
                  <Button
                    variant="primary"
                    disabled={busy || !view.connected || !target || !ready(target.machineId)}
                    data-collaboration-target={collaborationKey}
                    data-dispatch-action={JSON.stringify(confirm)}
                    onClick={async () => {
                      if (await execute(confirm)) {
                        setOpen(false);
                        setNote("");
                      }
                    }}
                  >
                    确认交接
                  </Button>
                ) : (
                  <Button
                    variant="primary"
                    disabled={
                      busy ||
                      !view.connected ||
                      !target ||
                      !ready(target.machineId) ||
                      !!((draft.createWorktree || draft.worktreeId) && !options?.git) ||
                      !!(
                        draft.createWorktree?.createBranch === false && !draft.createWorktree.branch
                      )
                    }
                    onClick={() => void prepare()}
                  >
                    预览简报
                  </Button>
                )}
                <Button disabled={busy} onClick={() => setOpen(false)}>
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
export function HandoffPanel(props: HandoffProps) {
  const { view, machineId, sessionId, onSession } = props;
  function matches(d: { machineId: string; sessionId: string }) {
    return d.machineId === machineId && d.sessionId === sessionId;
  }
  return (
    <div className={styles.actions}>
      <Transfer key={JSON.stringify([view.token, machineId, sessionId])} {...props} />
      {view.links.map(({ parent, child }) => {
        const link = matches(parent) ? child : matches(child) ? parent : undefined;
        return (
          link && (
            <Button
              key={JSON.stringify([parent.sessionId, child.sessionId])}
              size="sm"
              variant="quiet"
              onClick={() => onSession(link.machineId, link.projectId, link.sessionId)}
            >
              {link === parent ? "交接自" : "派生会话"} · {link.title}
            </Button>
          )
        );
      })}
    </div>
  );
}
