import { createHash, randomUUID } from "node:crypto";
import {
  type DispatchProposal,
  dispatchProposalListResultSchema,
  dispatchProposalRespondResultSchema,
  harnessIdSchema,
  hubMachinesListResultSchema,
  hubSessionHandoffPreviewResultSchema,
  hubSessionHandoffResultSchema,
  isRuntimeModeAtMost,
  panicClearResultSchema,
  panicStatusResultSchema,
  panicTriggerResultSchema,
  runtimeModeSchema,
} from "@koto/protocol";
import { z } from "zod";
import { links, preview, summary, workspaceOptions } from "./dispatch-handoff.ts";
import type { HubServices } from "./hub-services.ts";
import { PrivateJsonFile } from "./storage.ts";

const id = z.string().trim().min(1).max(512);
const token = z.uuid();
const panicTarget = z.discriminatedUnion("scope", [
  z.strictObject({ scope: z.literal("global") }),
  z.strictObject({ scope: z.literal("machine"), machineId: id }),
]);
const pendingHandoffs = z.array(
  z.object({ id: token, machineId: id, sessionId: id, targetMachineId: id, targetProjectId: id }),
);
type PendingHandoffs = z.infer<typeof pendingHandoffs>;
const selection = { token, previewId: token, targetMachineId: id, targetProjectId: id };
const branch = id.regex(/^[^\r\n\0]+$/);
const actions = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("preview"),
    reviewedId: token.optional(),
    token,
    machineId: id,
    sessionId: id,
  }),
  z.strictObject({ kind: z.literal("options"), ...selection }),
  z.strictObject({
    kind: z.literal("prepare"),
    ...selection,
    targetHarnessId: harnessIdSchema,
    note: z.string().trim().max(8192).optional(),
    autoStartTurn: z.boolean(),
    worktreeId: id.optional(),
    createWorktree: z
      .strictObject({
        branch: branch.optional(),
        baseBranch: branch.optional(),
        createBranch: z.boolean(),
        runSetupCommand: z.boolean().optional(),
      })
      .optional(),
  }),
  z.strictObject({
    kind: z.literal("handoff"),
    token,
    confirmationId: token,
    confirmed: z.literal(true),
  }),
  z.strictObject({
    kind: z.literal("panic"),
    token,
    target: panicTarget,
    lock: z.boolean(),
    confirmed: z.literal(true),
  }),
  z.strictObject({ kind: z.literal("refresh"), token }),
  z.strictObject({
    kind: z.literal("approve"),
    token,
    proposalId: id,
    prompt: z.string().max(65536),
    runtimeMode: runtimeModeSchema,
  }),
  z.strictObject({ kind: z.literal("reject"), token, proposalId: id }),
]);
export type DispatchAction = z.infer<typeof actions>;
export function parseDispatchAction(raw: unknown): DispatchAction {
  const action = actions.safeParse(raw);
  if (!action.success) throw Error("操作无效，请刷新后重试。");
  return action.data;
}
function card({
  proposalId,
  sourceMindSessionId,
  status,
  action,
  prompt,
  editedPrompt,
  title,
  workspace,
  mindMaxRuntimeMode,
  requestedRuntimeMode,
  targetMachineId,
  targetMachineName,
  targetProjectId,
  targetProjectName,
  targetHarnessId,
  targetSessionId,
  dispatchedSessionId,
  expiresAt,
}: DispatchProposal) {
  return {
    proposalId,
    sourceMindSessionId,
    status,
    action,
    prompt: editedPrompt ?? prompt,
    title,
    workspace: workspace.target,
    branch: workspace.branch,
    dirty: workspace.dirty,
    mindMaxRuntimeMode,
    requestedRuntimeMode,
    targetMachineId,
    targetMachineName,
    targetProjectId,
    targetProjectName,
    targetHarnessId,
    targetSessionId,
    dispatchedSessionId,
    expiresAt,
  };
}
export type DispatchView = {
  unverified?: PendingHandoffs;
  token: string;
  connected: boolean;
  pending: string[];
  notice: string;
  machines: Array<{ machineId: string; name: string; online: boolean; locked: boolean }>;
  globalLocked: boolean;
  options?: Awaited<ReturnType<typeof workspaceOptions>> | undefined;
  prepared?:
    | {
        confirmationId: string;
        renderedPrompt: string;
        action: Extract<DispatchAction, { kind: "prepare" }>;
      }
    | undefined;
  preview?: Awaited<ReturnType<typeof preview>> | undefined;
  links: Awaited<ReturnType<typeof links>>;
  proposals: ReturnType<typeof card>[];
};
function initial(): DispatchView {
  return {
    token: randomUUID(),
    connected: false,
    pending: [],
    notice: "",
    machines: [],
    links: [],
    globalLocked: false,
    proposals: [],
  };
}
async function list(hub: HubServices) {
  const [directory, locks, pending, recent, lineage] = await Promise.all([
    hub.request("hub.machines.list", {}).then((v) => hubMachinesListResultSchema.parse(v)),
    hub.request("panic.status", {}).then((v) => panicStatusResultSchema.parse(v)),
    hub
      .request("dispatch.proposal.list", { status: "pending", limit: 200 })
      .then((v) => dispatchProposalListResultSchema.parse(v)),
    hub
      .request("dispatch.proposal.list", { limit: 32 })
      .then((v) => dispatchProposalListResultSchema.parse(v)),
    links(hub),
  ]);
  if ([directory, locks, pending, recent].some((r) => r.epochId !== hub.epochId))
    throw Error("连接已变更，请刷新。");
  const proposals = new Map(pending.proposals.map((p) => [p.proposalId, card(p)]));
  for (const p of recent.proposals) proposals.set(p.proposalId, card(p));
  return {
    links: lineage,
    machines: directory.machines.map((m) => ({
      machineId: m.machineId,
      name: m.name,
      online: m.status === "online",
      locked:
        !!m.panicLocked ||
        locks.machines.some((lock) => lock.active && lock.machineId === m.machineId),
    })),
    globalLocked: locks.global.active,
    proposals: [...proposals.values()],
  };
}

export class DispatchClient {
  private hub: HubServices | undefined;
  private readonly directory: string | undefined;
  private journal: PrivateJsonFile<PendingHandoffs> | undefined;
  constructor(directory?: string) {
    this.directory = directory;
  }
  private record(unverified: PendingHandoffs) {
    this.journal?.save(unverified);
    this.update({ unverified });
  }
  private view = initial();
  private listeners = new Set<() => void>();
  private subscriptions: (() => void)[] = [];
  private busy = new Set<string>();
  private refreshTask: Promise<void> | undefined;
  private dirty = false;
  subscribe(listener: () => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  snapshot(): DispatchView {
    return structuredClone({ ...this.view, pending: [...this.busy] });
  }
  private update(patch: Partial<DispatchView>) {
    Object.assign(this.view, patch);
    for (const listener of this.listeners) listener();
  }
  disconnect() {
    for (const stop of this.subscriptions.splice(0)) stop();
    this.hub = undefined;
    this.refreshTask = undefined;
    this.busy.clear();
    this.view = initial();
    this.update({});
  }
  async connect(hub: HubServices) {
    this.disconnect();
    if (this.directory) {
      const key = createHash("sha256")
        .update(JSON.stringify([hub.hubId, hub.deviceId]))
        .digest("hex");
      this.journal = new PrivateJsonFile(this.directory, `handoff-${key}.json`, (raw) =>
        pendingHandoffs.parse(raw),
      );
      this.view.unverified = this.journal.load() ?? [];
    }
    this.hub = hub;
    this.subscriptions.push(
      hub.onClose(() => {
        if (this.hub === hub) this.disconnect();
      }),
      hub.onEvent((frame) => {
        if (
          this.hub === hub &&
          /^(dispatch\.|panic\.|machine\.|session\.created|session\.deleted|sync\.)/.test(
            frame.event,
          )
        )
          void this.refresh(hub).catch(() => {});
      }),
    );
    if (hub.onLocalPresenceChange) {
      this.subscriptions.push(
        hub.onLocalPresenceChange(({ machineId, machine }) => {
          if (this.hub !== hub) return;
          if (!this.view.connected) {
            void this.refresh(hub).catch(() => {});
            return;
          }
          const existing = this.view.machines.find((m) => m.machineId === machineId);
          const nextOnline = machine?.status === "online";
          const nextLocked = Boolean(machine?.panicLocked);
          if (
            (machine &&
              (!existing ||
                existing.online !== nextOnline ||
                existing.name !== machine.name ||
                (!this.view.globalLocked && existing.locked !== nextLocked))) ||
            (!machine && existing)
          ) {
            void this.refresh(hub).catch(() => {});
          }
        }),
      );
    }
    await this.refresh(hub);
  }
  private refresh(hub: HubServices) {
    if (this.refreshTask) {
      this.dirty = true;
      return this.refreshTask;
    }
    this.refreshTask = (async () => {
      try {
        do {
          this.dirty = false;
          const state = await list(hub);
          if (hub !== this.hub || !hub.connected) return;
          const changed = this.view.proposals.some(
            (p) =>
              p.status === "pending" &&
              !this.busy.has(p.proposalId) &&
              !state.proposals.some((q) => q.proposalId === p.proposalId && q.status === "pending"),
          );
          this.update({
            ...state,
            connected: true,
            ...(changed ? { notice: "派发请求已处理或已过期。" } : {}),
          });
        } while (this.dirty);
      } catch {
        if (hub === this.hub)
          this.update({ connected: false, notice: "未能更新派发状态，请刷新。" });
        throw Error("未能更新派发状态，请刷新。");
      } finally {
        if (hub === this.hub) this.refreshTask = undefined;
      }
    })();
    return this.refreshTask;
  }
  async run(input: DispatchAction): Promise<void> {
    const action = parseDispatchAction(input);
    const hub = this.hub;
    if (!hub?.connected || action.token !== this.view.token) throw Error("连接已变更，请刷新。");
    if (action.kind === "refresh") return this.refresh(hub);
    if (!this.view.connected) throw Error("请先刷新派发状态。");
    const key =
      action.kind === "panic"
        ? "panic"
        : action.kind === "preview" ||
            action.kind === "handoff" ||
            action.kind === "prepare" ||
            action.kind === "options"
          ? "handoff"
          : action.proposalId;
    if (this.busy.has(key)) throw Error("正在核对结果。");
    this.busy.add(key);
    this.update({ notice: "" });
    try {
      switch (action.kind) {
        case "preview": {
          const pending = this.view.unverified?.find(
            (v) => v.machineId === action.machineId && v.sessionId === action.sessionId,
          );
          if (pending?.id !== action.reviewedId) throw Error("请先核对派生会话，避免重复交接。");
          this.update({ preview: undefined, prepared: undefined, options: undefined });
          const data = await preview(hub, action.machineId, action.sessionId);
          if (this.hub === hub) {
            if (pending)
              this.record((this.view.unverified ?? []).filter((v) => v.id !== pending.id));
            this.update({ preview: data });
          }
          break;
        }
        case "options":
        case "prepare":
        case "handoff":
          await this.handoff(hub, action);
          break;
        case "panic":
          await this.panic(hub, action);
          break;
        default:
          await this.decide(hub, action);
      }
    } finally {
      if (this.hub === hub) {
        await this.refresh(hub).catch(() => {});
        if (this.hub === hub) {
          this.busy.delete(key);
          this.update({});
        }
      }
    }
  }
  private async handoff(
    hub: HubServices,
    input: Extract<DispatchAction, { kind: "handoff" | "prepare" | "options" }>,
  ) {
    const previous = this.view.prepared;
    const a =
      input.kind === "handoff"
        ? previous?.confirmationId === input.confirmationId
          ? previous.action
          : undefined
        : input;
    if (!a) throw Error("请重新预览。");
    this.update({ prepared: undefined });
    const original = this.view.preview;
    if (!original || original.previewId !== a.previewId) throw Error("请先核对交接简报。");
    const { targetMachineId, targetProjectId } = a;
    const target = this.view.machines.find((m) => m.machineId === targetMachineId);
    if (!target?.online || target.locked || this.view.globalLocked)
      throw Error("目标设备离线或已锁定。");
    const findTarget = (data: Awaited<ReturnType<typeof summary>>) =>
      data.targets.find((p) => p.machineId === targetMachineId && p.projectId === targetProjectId);
    const project = findTarget(original);
    if (!project) throw Error("交接目标无效。");
    if (a.kind === "options") {
      this.update({ options: undefined });
      const options = await workspaceOptions(hub, targetMachineId, targetProjectId, project.path);
      if (hub === this.hub) this.update({ options });
      return;
    }
    const { targetHarnessId, worktreeId, createWorktree } = a;
    if (worktreeId || createWorktree) {
      const current = await workspaceOptions(hub, targetMachineId, targetProjectId, project.path);
      const prior = this.view.options;
      if (
        !current.git ||
        prior?.machineId !== targetMachineId ||
        prior.projectId !== targetProjectId ||
        prior.path !== current.path ||
        (worktreeId && createWorktree)
      )
        throw Error("请重新核对目标目录。");
      if (worktreeId) {
        const selected = prior.worktrees.find((w) => w.id === worktreeId);
        if (
          !selected ||
          !current.worktrees.some(
            (w) => w.id === worktreeId && w.path === selected.path && w.branch === selected.branch,
          )
        )
          throw Error("目标目录已变化。");
      }
      if (
        createWorktree &&
        ((!createWorktree.createBranch &&
          !current.branches.includes(createWorktree.branch ?? "")) ||
          (createWorktree.baseBranch && !current.branches.includes(createWorktree.baseBranch)))
      )
        throw Error("分支已变化。");
    }
    const { machineId: sourceMachineId, sessionId: sourceSessionId } = original;
    const fresh = await summary(hub, sourceMachineId, sourceSessionId);
    if (
      this.hub !== hub ||
      !hub.connected ||
      findTarget(fresh)?.path !== project.path ||
      fresh.projectId !== original.projectId ||
      fresh.sessionSeq !== original.sessionSeq ||
      fresh.verified !== original.verified ||
      fresh.changedFilesCount !== original.changedFilesCount ||
      fresh.unpushedCommitCount !== original.unpushedCommitCount ||
      fresh.branch !== original.branch
    )
      throw Error("交接信息已变化，请重新预览。");
    const params = {
      sourceMachineId,
      sourceSessionId,
      targetMachineId,
      targetProjectId,
      targetHarnessId,
      ...(a.note ? { note: a.note } : {}),
      ...(worktreeId
        ? { worktreeId }
        : createWorktree
          ? { createWorktree }
          : { useMainWorkspace: true }),
    };
    if (input.kind === "prepare") {
      const result = hubSessionHandoffPreviewResultSchema.parse(
        await hub.request("hub.session.handoff.preview", params),
      );
      if (
        this.hub !== hub ||
        !result.renderedPrompt ||
        result.sourceSession.machineId !== sourceMachineId ||
        result.sourceSession.sessionId !== sourceSessionId ||
        result.sourceSession.sessionSeq !== original.sessionSeq
      )
        throw Error("无法核对交接简报。");
      this.update({
        prepared: {
          confirmationId: randomUUID(),
          renderedPrompt: result.renderedPrompt,
          action: a,
        },
      });
      return;
    }
    if (!previous) throw Error("请先核对简报。");
    const actionId = previous.confirmationId;
    this.record([
      ...(this.view.unverified ?? []),
      {
        id: actionId,
        machineId: sourceMachineId,
        sessionId: sourceSessionId,
        targetMachineId,
        targetProjectId,
      },
    ]);
    this.update({ preview: undefined, prepared: undefined, options: undefined });
    try {
      const result = hubSessionHandoffResultSchema.parse(
        await hub.request(
          "hub.session.handoff",
          {
            ...params,
            expectedPrompt: previous.renderedPrompt,
            autoStartTurn: a.autoStartTurn,
            runtimeMode: "approval-required",
          },
          actionId,
        ),
      );
      const child = result.session;
      if (
        result.hubEpochId !== hub.epochId ||
        child.machineId !== targetMachineId ||
        child.projectId !== targetProjectId ||
        child.harnessId !== targetHarnessId ||
        child.handoffFromSessionId !== sourceSessionId
      )
        throw Error();
      if (this.hub === hub) {
        this.record((this.view.unverified ?? []).filter((v) => v.id !== actionId));
        this.update({ notice: "已交接，可打开派生会话。" });
      }
    } catch {
      if (this.hub === hub) this.update({ notice: "未收到交接结果，请先查看派生会话。" });
      throw Error("请先核对派生会话，避免重复交接。");
    }
  }
  private async panic(hub: HubServices, a: Extract<DispatchAction, { kind: "panic" }>) {
    const { target, lock } = a;
    const machineId = target.scope === "machine" ? target.machineId : undefined;
    const current =
      target.scope === "global"
        ? this.view.globalLocked
        : this.view.machines.find((m) => m.machineId === machineId)?.locked;
    if (current === undefined || current === lock || (machineId && this.view.globalLocked))
      throw Error("锁定状态已变化，请刷新。");
    try {
      const raw = await hub.request(lock ? "panic.trigger" : "panic.clear", target, randomUUID());
      const result = (lock ? panicTriggerResultSchema : panicClearResultSchema).parse(raw);
      if (
        result.epochId !== hub.epochId ||
        result.panic.active !== lock ||
        result.panic.scope !== target.scope ||
        result.panic.machineId !== machineId
      )
        throw Error();
      const missing = result.machineResults.filter(
        (m) => !!m.error || !m.reachable || m.locked !== lock,
      ).length;
      if (this.hub === hub)
        this.update({
          notice:
            (lock ? "已启用紧急停止。" : "已解除所选范围的锁定。") +
            (missing ? `仍有 ${missing} 台设备需要核对。` : ""),
        });
    } catch {
      throw Error("未能确认锁定状态，请刷新后核对。");
    }
  }
  private async decide(
    hub: HubServices,
    a: Extract<DispatchAction, { kind: "approve" | "reject" }>,
  ) {
    const proposal = this.view.proposals.find((p) => p.proposalId === a.proposalId);
    if (proposal?.status !== "pending" || Date.parse(proposal.expiresAt) <= Date.now())
      throw Error("此派发请求已处理或已过期。");
    const target = this.view.machines.find((m) => m.machineId === proposal.targetMachineId);
    if (a.kind === "approve") {
      if (!target?.online || target.locked || this.view.globalLocked)
        throw Error("设备离线或已锁定，暂时无法批准。");
      if (!isRuntimeModeAtMost(a.runtimeMode, proposal.mindMaxRuntimeMode))
        throw Error("执行权限超出允许范围。");
      if (proposal.action !== "interrupt_coding_session" && !a.prompt.trim())
        throw Error("请填写任务内容。");
    }
    try {
      const decision =
        a.kind === "approve"
          ? {
              decision: "approve",
              runtimeMode: a.runtimeMode,
              ...(proposal.action === "interrupt_coding_session" ? {} : { prompt: a.prompt }),
            }
          : { decision: "reject" };
      const result = dispatchProposalRespondResultSchema.parse(
        await hub.request(
          "dispatch.proposal.respond",
          { proposalId: a.proposalId, ...decision },
          randomUUID(),
        ),
      );
      if (
        result.epochId !== hub.epochId ||
        result.proposal.proposalId !== a.proposalId ||
        result.proposal.status !== (a.kind === "approve" ? "approved" : "rejected")
      )
        throw Error();
      if (this.hub === hub)
        this.update({
          notice:
            a.kind === "reject"
              ? "已拒绝派发请求。"
              : result.dispatched
                ? "已批准并派发。"
                : "已批准，请核对执行结果。",
        });
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "already_resolved") {
        const details = z
          .object({ currentStatus: z.string(), resolvedByDeviceId: z.string().optional() })
          .safeParse("details" in error ? error.details : undefined);
        const status = details.data?.currentStatus;
        const notice =
          status === "expired"
            ? "派发请求已过期。"
            : status === "cancelled"
              ? "派发请求已取消。"
              : (status === "approved" || status === "rejected") &&
                  details.data?.resolvedByDeviceId !== hub.deviceId
                ? "已在另一台设备处理。"
                : "派发请求已处理。";
        if (this.hub === hub)
          this.update({
            notice,
            proposals: this.view.proposals.filter((p) => p.proposalId !== a.proposalId),
          });
        throw Error(notice);
      }
      if (this.hub === hub) this.update({ notice: "请核对派发结果，其他设备可能已经处理。" });
      throw Error("未收到有效回执，请核对派发结果。");
    }
  }
}
