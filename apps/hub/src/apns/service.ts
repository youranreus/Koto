import {
  APNS_CATEGORY_DISPATCH_PROPOSAL,
  APNS_CATEGORY_RUNTIME_REQUEST,
  type ApnsDeviceRegistration,
  type ApprovalKind,
  type ApprovalSnapshotStatus,
  apnsApprovalNotificationPayloadSchema,
  type DispatchProposal,
  type DispatchProposalAction,
} from "@koto/protocol";
import type { ResolvedHubApnsConfig } from "../config.ts";
import type { HubStore, IndexedRuntimeRequestRecord } from "../store.ts";
import { ApnsHttp2Client, type ApnsSendRequest } from "./client.ts";
import { buildApnsCollapseId } from "./collapse-id.ts";

export interface ApnsPushServiceOptions {
  readonly config: ResolvedHubApnsConfig;
  readonly store: HubStore;
  readonly now?: () => number;
}

export interface ApnsWithdrawApprovalInput {
  readonly kind: ApprovalKind;
  readonly approvalId: string;
  readonly status: ApprovalSnapshotStatus;
  readonly machineId: string;
  readonly machineName?: string;
  readonly projectId?: string;
  readonly projectName?: string;
  readonly sessionId?: string;
  readonly turnId?: string;
  readonly force?: boolean;
}

export function normalizeKnownProjectId(projectId: string | undefined): string | undefined {
  return projectId !== undefined && projectId !== "unknown" ? projectId : undefined;
}

function truncateText(value: string, maxChars: number): string {
  const normalized = value.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxChars) {
    return normalized;
  }
  return `${normalized.slice(0, Math.max(1, maxChars - 1))}…`;
}

function formatDispatchActionLabel(action: DispatchProposalAction): string {
  switch (action) {
    case "create_coding_session":
      return "新建会话";
    case "continue_coding_session":
      return "续写会话";
    case "handoff_coding_session":
      return "跨机 Handoff";
    case "interrupt_coding_session":
      return "中断会话";
    default:
      return "跨机派发";
  }
}

export class ApnsPushService {
  readonly config: ResolvedHubApnsConfig;

  private readonly store: HubStore;
  private readonly now: () => number;
  private readonly client: ApnsHttp2Client | null;
  private readonly inFlight = new Set<Promise<void>>();
  private readonly collapseQueues = new Map<string, Promise<void>>();

  constructor(options: ApnsPushServiceOptions) {
    this.config = options.config;
    this.store = options.store;
    this.now = options.now ?? (() => Date.now());

    if (
      options.config.enabled &&
      options.config.teamId !== undefined &&
      options.config.keyId !== undefined &&
      options.config.bundleId !== undefined &&
      options.config.privateKeyPem !== undefined
    ) {
      this.client = new ApnsHttp2Client({
        teamId: options.config.teamId,
        keyId: options.config.keyId,
        bundleId: options.config.bundleId,
        environment: options.config.environment,
        privateKeyPem: options.config.privateKeyPem,
        ...(options.config.endpoint !== undefined ? { endpoint: options.config.endpoint } : {}),
        ...(options.config.ca !== undefined ? { ca: options.config.ca } : {}),
        rejectUnauthorized: options.config.rejectUnauthorized,
        jwtRefreshIntervalMs: options.config.jwtRefreshIntervalMs,
        requestTimeoutMs: options.config.requestTimeoutMs,
        now: this.now,
      });
    } else {
      this.client = null;
    }
  }

  isEnabled(): boolean {
    return this.client !== null;
  }

  /**
   * Fires an APNs alert push ONLY for a newly created pending Dispatch Proposal.
   */
  notifyDispatchProposalCreated(proposal: DispatchProposal): void {
    if (this.client === null || proposal.status !== "pending") {
      return;
    }
    const collapseId = buildApnsCollapseId("dispatch_proposal", proposal.proposalId);
    this.enqueueByCollapseId(collapseId, () =>
      this.sendDispatchProposalCreated(proposal, collapseId),
    );
  }

  /**
   * Fires an APNs alert push ONLY for a live pending Runtime Request.
   */
  notifyRuntimeRequestCreated(record: IndexedRuntimeRequestRecord): void {
    if (this.client === null || record.request.status !== "pending") {
      return;
    }
    const collapseId = buildApnsCollapseId("runtime_request", record.requestId);
    this.enqueueByCollapseId(collapseId, () => this.sendRuntimeRequestCreated(record, collapseId));
  }

  /**
   * Fires a silent background push carrying the exact same `apns-collapse-id` so iOS
   * collapses and removes the lock-screen approval banner across devices.
   */
  withdrawApproval(input: ApnsWithdrawApprovalInput): void {
    if (this.client === null) {
      return;
    }
    const collapseId = buildApnsCollapseId(input.kind, input.approvalId);
    this.enqueueByCollapseId(collapseId, () => this.sendWithdrawal(input, collapseId));
  }

  async flushPending(): Promise<void> {
    while (this.inFlight.size > 0) {
      await Promise.allSettled([...this.inFlight]);
    }
  }

  async close(): Promise<void> {
    await this.flushPending();
    if (this.client !== null) {
      await this.client.close();
    }
  }

  /**
   * Strictly serializes notify and withdrawal pushes sharing the same `apns-collapse-id`
   * in FIFO order so a silent withdrawal can never overtake an in-flight alert push.
   */
  private enqueueByCollapseId(collapseId: string, task: () => Promise<void>): void {
    const previous = this.collapseQueues.get(collapseId) ?? Promise.resolve();
    const run = previous
      .then(async () => {
        await task();
      })
      .catch(() => {
        // Never propagate APNs network/push errors into Hub RPC/sync critical paths.
      });

    this.collapseQueues.set(collapseId, run);
    this.inFlight.add(run);
    void run.finally(() => {
      this.inFlight.delete(run);
      if (this.collapseQueues.get(collapseId) === run) {
        this.collapseQueues.delete(collapseId);
      }
    });
  }

  private async sendDispatchProposalCreated(
    proposal: DispatchProposal,
    collapseId: string,
  ): Promise<void> {
    const tokens = this.listActiveTokensSafe();
    if (tokens.length === 0) {
      return;
    }

    const nowMs = this.now();
    try {
      this.store.markApnsApprovalPushed(
        collapseId,
        "dispatch_proposal",
        proposal.proposalId,
        nowMs,
      );
    } catch {
      return;
    }

    const actionLabel = formatDispatchActionLabel(proposal.action);
    const promptPreview = truncateText(
      proposal.editedPrompt ?? proposal.prompt ?? proposal.title ?? actionLabel,
      140,
    );
    const summary = promptPreview.length > 0 ? `${actionLabel}: ${promptPreview}` : actionLabel;

    const kotoPayload = apnsApprovalNotificationPayloadSchema.parse({
      action: "notify",
      kind: "dispatch_proposal",
      approvalId: proposal.proposalId,
      collapseId,
      machineId: proposal.targetMachineId,
      machineName: proposal.targetMachineName,
      projectId: proposal.targetProjectId,
      projectName: proposal.targetProjectName,
      ...(proposal.targetSessionId !== undefined ? { sessionId: proposal.targetSessionId } : {}),
      category: APNS_CATEGORY_DISPATCH_PROPOSAL,
      status: "pending",
      summary,
      expiresAt: proposal.expiresAt,
      timestamp: new Date(nowMs).toISOString(),
    });

    const expiresAtMs = Date.parse(proposal.expiresAt);
    const expirationEpochSeconds = Number.isFinite(expiresAtMs)
      ? Math.max(0, Math.floor(expiresAtMs / 1000))
      : undefined;

    const body: Record<string, unknown> = {
      aps: {
        alert: {
          title: `Mind 跨机审批 · ${proposal.targetMachineName}`,
          subtitle: proposal.targetProjectName,
          body: summary,
        },
        sound: "default",
        category: APNS_CATEGORY_DISPATCH_PROPOSAL,
        "interruption-level": "time-sensitive",
        "mutable-content": 1,
        "thread-id": `koto-approval-machine-${proposal.targetMachineId}`,
      },
      koto: kotoPayload,
    };

    await this.deliverToTokens(tokens, {
      pushType: "alert",
      priority: 10,
      collapseId,
      ...(expirationEpochSeconds !== undefined ? { expirationEpochSeconds } : {}),
      payload: body,
    });
  }

  private async sendRuntimeRequestCreated(
    record: IndexedRuntimeRequestRecord,
    collapseId: string,
  ): Promise<void> {
    const tokens = this.listActiveTokensSafe();
    if (tokens.length === 0) {
      return;
    }

    const nowMs = this.now();
    try {
      this.store.markApnsApprovalPushed(collapseId, "runtime_request", record.requestId, nowMs);
    } catch {
      return;
    }

    const machine = this.getMachineSafe(record.machineId);
    const knownProjectId = normalizeKnownProjectId(record.projectId);
    const project = knownProjectId !== undefined ? this.getProjectSafe(knownProjectId) : undefined;
    const machineName = machine?.name ?? record.machineId;
    const projectName = project?.name;
    const summary = truncateText(
      record.request.message !== undefined && record.request.message.trim().length > 0
        ? `${record.request.title}: ${record.request.message}`
        : record.request.title,
      140,
    );

    const kotoPayload = apnsApprovalNotificationPayloadSchema.parse({
      action: "notify",
      kind: "runtime_request",
      approvalId: record.requestId,
      collapseId,
      machineId: record.machineId,
      machineName,
      ...(knownProjectId !== undefined ? { projectId: knownProjectId } : {}),
      ...(projectName !== undefined ? { projectName } : {}),
      sessionId: record.sessionId,
      turnId: record.turnId,
      category: APNS_CATEGORY_RUNTIME_REQUEST,
      status: "pending",
      summary,
      timestamp: new Date(nowMs).toISOString(),
    });

    const body: Record<string, unknown> = {
      aps: {
        alert: {
          title: `会话审批 · ${machineName}`,
          ...(projectName !== undefined ? { subtitle: projectName } : {}),
          body: summary,
        },
        sound: "default",
        category: APNS_CATEGORY_RUNTIME_REQUEST,
        "interruption-level": "time-sensitive",
        "mutable-content": 1,
        "thread-id": `koto-approval-session-${record.sessionId}`,
      },
      koto: kotoPayload,
    };

    await this.deliverToTokens(tokens, {
      pushType: "alert",
      priority: 10,
      collapseId,
      payload: body,
    });
  }

  private async sendWithdrawal(
    input: ApnsWithdrawApprovalInput,
    collapseId: string,
  ): Promise<void> {
    const nowMs = this.now();

    let shouldWithdraw = false;
    try {
      shouldWithdraw = this.store.claimApnsApprovalWithdrawal(
        collapseId,
        input.kind,
        input.approvalId,
        { force: input.force === true, nowMs },
      );
    } catch {
      return;
    }

    if (!shouldWithdraw) {
      return;
    }

    const tokens = this.listActiveTokensSafe();
    if (tokens.length === 0) {
      return;
    }

    const category =
      input.kind === "dispatch_proposal"
        ? APNS_CATEGORY_DISPATCH_PROPOSAL
        : APNS_CATEGORY_RUNTIME_REQUEST;

    const kotoPayload = apnsApprovalNotificationPayloadSchema.parse({
      action: "withdraw",
      kind: input.kind,
      approvalId: input.approvalId,
      collapseId,
      machineId: input.machineId,
      ...(input.machineName !== undefined ? { machineName: input.machineName } : {}),
      ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
      ...(input.projectName !== undefined ? { projectName: input.projectName } : {}),
      ...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {}),
      ...(input.turnId !== undefined ? { turnId: input.turnId } : {}),
      category,
      status: input.status,
      timestamp: new Date(nowMs).toISOString(),
    });

    const body: Record<string, unknown> = {
      aps: {
        "content-available": 1,
      },
      koto: kotoPayload,
    };

    await this.deliverToTokens(tokens, {
      pushType: "background",
      priority: 5,
      collapseId,
      payload: body,
    });
  }

  private async deliverToTokens(
    tokens: readonly ApnsDeviceRegistration[],
    template: Omit<ApnsSendRequest, "deviceToken" | "environment" | "bundleId">,
  ): Promise<void> {
    if (this.client === null) {
      return;
    }
    const client = this.client;
    await Promise.allSettled(
      tokens.map(async (reg) => {
        const res = await client.send({
          ...template,
          deviceToken: reg.deviceToken,
          environment: reg.environment,
          ...(reg.bundleId !== undefined ? { bundleId: reg.bundleId } : {}),
        });
        if (res.isInvalidToken) {
          try {
            this.store.deleteApnsDeviceToken(reg.deviceToken);
          } catch {
            // Store may be closing during shutdown
          }
        }
      }),
    );
  }

  private listActiveTokensSafe(): ApnsDeviceRegistration[] {
    try {
      return this.store.listActiveApnsDeviceTokens();
    } catch {
      return [];
    }
  }

  private getMachineSafe(machineId: string) {
    try {
      return this.store.getMachine(machineId);
    } catch {
      return undefined;
    }
  }

  private getProjectSafe(projectId: string) {
    const knownProjectId = normalizeKnownProjectId(projectId);
    if (knownProjectId === undefined) {
      return undefined;
    }
    try {
      return this.store.getProject(knownProjectId);
    } catch {
      return undefined;
    }
  }
}
