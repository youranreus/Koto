import { randomUUID } from "node:crypto";
import {
  AUTO_DISPATCH_MAX_PER_MIND_TURN,
  type AuthorizationLevel,
  type CodingSession,
  DISPATCH_PROPOSAL_DEFAULT_TTL_MS,
  DISPATCH_PROPOSAL_DEFAULT_TTL_SECONDS,
  type DispatchProposal,
  type DispatchProposalAction,
  type DispatchProposalGetParams,
  type DispatchProposalGetResult,
  type DispatchProposalListParams,
  type DispatchProposalListResult,
  type DispatchProposalRespondParams,
  type DispatchProposalRespondResult,
  type DispatchProposalWorkspace,
  dispatchProposalGetResultSchema,
  dispatchProposalRespondResultSchema,
  dispatchProposalSchema,
  type EventFrame,
  type HarnessId,
  type InteractionMode,
  isAuthorizationLevelAtMost,
  isRuntimeModeAtMost,
  type JsonObject,
  type MachinePolicyUpdateParams,
  type MachinePolicyUpdateResult,
  type MachineState,
  type MindDispatchMetadata,
  machinePolicyUpdateResultSchema,
  minAuthorizationLevel,
  minRuntimeMode,
  type PanicClearParams,
  type PanicClearResult,
  type PanicLockState,
  type PanicMachineInterruptionSummary,
  type PanicScope,
  type PanicSource,
  type PanicStatusParams,
  type PanicStatusResult,
  type PanicTriggerParams,
  type PanicTriggerResult,
  type Project,
  type ProjectPolicyUpdateParams,
  type ProjectPolicyUpdateResult,
  type ProjectUpdateResult,
  panicClearResultSchema,
  panicStatusResultSchema,
  panicTriggerResultSchema,
  projectGitStatusResultSchema,
  projectPolicyUpdateResultSchema,
  projectUpdateParamsSchema,
  projectUpdateResultSchema,
  type RuntimeMode,
  type SessionCreateWorktreeSpec,
  type SessionTurn,
  sessionCancelResultSchema,
  sessionCreateResultSchema,
  sessionPromptResultSchema,
} from "@koto/protocol";
import { createKotoError, isKotoTransportError, KotoTransportError } from "@koto/transport";
import type { HubAppendOnlyAuditLogger } from "../audit-logger.ts";
import type { CrossMachineHandoffOrchestrator } from "../handoff.ts";
import type { MachineProxyRouter } from "../machine-proxy.ts";
import type { HubStore } from "../store.ts";

const DEFAULT_TTL_SWEEP_INTERVAL_MS = 10_000;
const PANIC_MACHINE_RPC_TIMEOUT_MS = 5_000;
const GROK_BUILD_CEILING_TOO_LOW_MESSAGE =
  "当前设备或项目的权限上限低于自动执行，无法使用 Grok Build";
const GROK_BUILD_UNSUPPORTED_MODE_MESSAGE =
  "Grok Build 仅支持自动执行或完全访问，不支持所选执行权限";

function isCursorSupportedRuntimeMode(mode: RuntimeMode): boolean {
  return mode === "auto" || mode === "full-access";
}

export interface EffectiveHubTargetPolicy {
  readonly localCeiling: AuthorizationLevel;
  readonly effectiveAuthorizationLevel: AuthorizationLevel;
  readonly effectiveMindMaxRuntimeMode: RuntimeMode;
  readonly allowMainWorkspaceDispatch: boolean;
  readonly panicActive: boolean;
}

export interface MindCreateSessionWriteInput {
  readonly projectId: string;
  readonly machineId?: string;
  readonly harnessId?: HarnessId;
  readonly title?: string;
  readonly prompt: string;
  readonly runtimeMode?: RuntimeMode;
  readonly interactionMode?: InteractionMode;
  readonly model?: string;
  readonly thinkingLevel?: string;
  readonly worktreeId?: string;
  readonly createWorktree?: SessionCreateWorktreeSpec;
  readonly useMainWorkspace?: boolean;
  readonly sourceMindSessionId: string;
  readonly sourceMindTurnId?: string;
  readonly trustedChannel?: boolean;
}

export interface MindContinueSessionWriteInput {
  readonly sessionId: string;
  readonly machineId?: string;
  readonly prompt: string;
  readonly runtimeMode?: RuntimeMode;
  readonly interactionMode?: InteractionMode;
  readonly model?: string;
  readonly thinkingLevel?: string;
  readonly sourceMindSessionId: string;
  readonly sourceMindTurnId?: string;
  readonly trustedChannel?: boolean;
}

export interface MindHandoffSessionWriteInput {
  readonly sourceSessionId: string;
  readonly sourceMachineId?: string;
  readonly targetMachineId?: string;
  readonly targetProjectId: string;
  readonly targetHarnessId: HarnessId;
  readonly title?: string;
  readonly note?: string;
  readonly prompt?: string;
  readonly runtimeMode?: RuntimeMode;
  readonly interactionMode?: InteractionMode;
  readonly model?: string;
  readonly thinkingLevel?: string;
  readonly worktreeId?: string;
  readonly createWorktree?: SessionCreateWorktreeSpec;
  readonly useMainWorkspace?: boolean;
  readonly autoStartTurn?: boolean;
  readonly sourceMindSessionId: string;
  readonly sourceMindTurnId?: string;
  readonly trustedChannel?: boolean;
}

export interface MindInterruptSessionWriteInput {
  readonly sessionId: string;
  readonly machineId?: string;
  readonly turnId?: string;
  readonly reason?: string;
  readonly sourceMindSessionId: string;
  readonly sourceMindTurnId?: string;
  readonly trustedChannel?: boolean;
}

export interface MindWriteDispatchResponse {
  readonly status: "pending_approval" | "dispatched";
  readonly proposalId?: string;
  readonly expiresAt?: string;
  readonly proposal?: DispatchProposal;
  readonly session?: CodingSession;
  readonly turn?: SessionTurn;
  readonly cancelled?: boolean;
}

export interface DispatchEngineOptions {
  readonly store: HubStore;
  readonly proxyRouter: MachineProxyRouter;
  readonly handoffOrchestrator: CrossMachineHandoffOrchestrator;
  readonly audit: HubAppendOnlyAuditLogger;
  readonly now: () => number;
  readonly ttlMs?: number;
  readonly ttlSweepIntervalMs?: number;
  readonly autoDispatchMaxPerTurn?: number;
  readonly allowsMindAccess?: (sessionId: string, machineId: string) => boolean;
  readonly resolveActiveMindTurnId?: (mindSessionId: string) => string | undefined;
  readonly onBroadcastEvent: (frame: EventFrame, machineId?: string) => void;
  readonly onHubPanicStateChanged?: () => void;
}

export class DispatchEngine {
  private readonly store: HubStore;
  private readonly proxyRouter: MachineProxyRouter;
  private readonly handoffOrchestrator: CrossMachineHandoffOrchestrator;
  private readonly audit: HubAppendOnlyAuditLogger;
  private readonly now: () => number;
  private readonly ttlMs: number;
  private readonly ttlSweepIntervalMs: number;
  private readonly autoDispatchMaxPerTurn: number;
  private readonly allowsMindAccess: DispatchEngineOptions["allowsMindAccess"];
  private readonly resolveActiveMindTurnId:
    | ((mindSessionId: string) => string | undefined)
    | undefined;
  private readonly onBroadcastEvent: (frame: EventFrame, machineId?: string) => void;
  private readonly onHubPanicStateChanged: (() => void) | undefined;
  private sweepTimer: ReturnType<typeof setInterval> | null = null;

  constructor(options: DispatchEngineOptions) {
    this.store = options.store;
    this.proxyRouter = options.proxyRouter;
    this.handoffOrchestrator = options.handoffOrchestrator;
    this.audit = options.audit;
    this.now = options.now;
    this.ttlMs = options.ttlMs ?? DISPATCH_PROPOSAL_DEFAULT_TTL_MS;
    this.ttlSweepIntervalMs = options.ttlSweepIntervalMs ?? DEFAULT_TTL_SWEEP_INTERVAL_MS;
    this.autoDispatchMaxPerTurn = options.autoDispatchMaxPerTurn ?? AUTO_DISPATCH_MAX_PER_MIND_TURN;
    this.allowsMindAccess = options.allowsMindAccess;
    this.resolveActiveMindTurnId = options.resolveActiveMindTurnId;
    this.onBroadcastEvent = options.onBroadcastEvent;
    this.onHubPanicStateChanged = options.onHubPanicStateChanged;
  }

  start(): void {
    if (this.sweepTimer !== null) {
      return;
    }
    this.sweepTimer = setInterval(() => {
      try {
        this.expireDueProposals();
      } catch {
        // Ignore sweep error during shutdown
      }
    }, this.ttlSweepIntervalMs);
    this.sweepTimer.unref();
  }

  stop(): void {
    if (this.sweepTimer !== null) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
  }

  isPanicActiveForMachine(machine: Pick<MachineState, "machineId" | "panicLocked">): boolean {
    if (this.store.getGlobalPanicLock().active) {
      return true;
    }
    if (this.store.getMachinePanicLock(machine.machineId)?.active === true) {
      return true;
    }
    return machine.panicLocked === true;
  }

  computeEffectivePolicy(machine: MachineState, project?: Project): EffectiveHubTargetPolicy {
    const panicActive = this.isPanicActiveForMachine(machine);
    const effectiveAuthorizationLevel = minAuthorizationLevel(
      machine.localCeiling,
      machine.effectiveAuthorizationLevel ?? "context-only",
      project?.authorizationLevel,
      panicActive ? "read-only" : undefined,
    );
    const effectiveMindMaxRuntimeMode = minRuntimeMode(
      machine.maxRuntimeMode,
      machine.mindMaxRuntimeMode,
      machine.effectiveMindMaxRuntimeMode ?? "approval-required",
      project?.maxRuntimeMode,
      project?.mindMaxRuntimeMode,
    );

    return {
      localCeiling: machine.localCeiling,
      effectiveAuthorizationLevel,
      effectiveMindMaxRuntimeMode,
      allowMainWorkspaceDispatch: project?.allowMainWorkspaceDispatch === true,
      panicActive,
    };
  }

  cancelMindProposals(machineId?: string) {
    for (const item of this.store.cancelPendingDispatchProposals({
      ...(machineId ? { machineId } : {}),
      reason: "mind_access_revoked",
      nowMs: this.now(),
    }))
      this.onBroadcastEvent(item.event);
  }
  assertMindAccess(sessionId: string, machineId: string) {
    if (this.allowsMindAccess?.(sessionId, machineId) === false)
      throw new KotoTransportError(createKotoError("forbidden", "请重新授权此设备", false));
  }
  expireDueProposals(): DispatchProposal[] {
    const nowMs = this.now();
    const expired = this.store.expireDueDispatchProposals(nowMs);
    for (const item of expired) {
      this.onBroadcastEvent(item.event);
      this.audit.append({
        eventType: "dispatch.proposal.expired",
        outcome: "expired",
        machineId: item.proposal.targetMachineId,
        projectId: item.proposal.targetProjectId,
        ...(item.proposal.targetSessionId !== undefined
          ? { sessionId: item.proposal.targetSessionId }
          : {}),
        proposalId: item.proposal.proposalId,
        sourceMindSessionId: item.proposal.sourceMindSessionId,
        actor: "mind",
        action: item.proposal.action,
        reason: "ttl_expired",
        nowMs,
      });
    }
    return expired.map((e) => e.proposal);
  }

  // ---------------------------------------------------------------------------
  // Policy Tightening RPCs (strictly <= localCeiling & mindMaxRuntimeMode)
  // ---------------------------------------------------------------------------

  async updateMachinePolicy(
    params: MachinePolicyUpdateParams,
    rawParams: Record<string, unknown>,
    deviceId: string,
    clientActionId: string,
  ): Promise<MachinePolicyUpdateResult> {
    const nowMs = this.now();
    const machineId = params.machineId;
    if (machineId === undefined || machineId.trim().length === 0) {
      throw new KotoTransportError(
        createKotoError(
          "invalid_request",
          "machineId is required for machine.policy.update",
          false,
        ),
      );
    }

    const machine = this.store.getMachine(machineId);
    if (machine === undefined) {
      throw new KotoTransportError(
        createKotoError("not_found", `Machine "${machineId}" not found`, false, { machineId }),
      );
    }

    for (const key of ["localCeiling", "maxRuntimeMode", "allowRemoteTerminal", "loopbackPort"]) {
      if (Object.hasOwn(rawParams, key) && rawParams[key] !== undefined) {
        this.audit.append({
          eventType: "policy.denied",
          outcome: "denied",
          machineId,
          deviceId,
          clientActionId,
          method: "machine.policy.update",
          localCeiling: machine.localCeiling,
          reason: `protected_field_${key}`,
          details: { field: key },
          nowMs,
        });
        throw new KotoTransportError(
          createKotoError(
            "forbidden",
            `Protected machine config field "${key}" cannot be modified over Hub RPC`,
            false,
            { field: key },
          ),
        );
      }
    }

    if (
      params.authorizationLevel !== undefined &&
      this.isPanicActiveForMachine(machine) &&
      !isAuthorizationLevelAtMost(params.authorizationLevel, "read-only")
    ) {
      this.audit.append({
        eventType: "policy.denied",
        outcome: "denied",
        machineId,
        deviceId,
        clientActionId,
        method: "machine.policy.update",
        localCeiling: machine.localCeiling,
        effectiveAuthorizationLevel:
          this.computeEffectivePolicy(machine).effectiveAuthorizationLevel,
        reason: "panic_stop_active",
        details: {
          requestedAuthorizationLevel: params.authorizationLevel,
          panicActive: true,
        },
        nowMs,
      });
      throw new KotoTransportError(
        createKotoError(
          "forbidden",
          `Machine "${machine.name}" is locked by Panic Stop (read-only); cannot set authorizationLevel to "${params.authorizationLevel}" until Panic Stop is cleared`,
          false,
          {
            reason: "panic_stop_active",
            requestedAuthorizationLevel: params.authorizationLevel,
            panicActive: true,
          },
        ),
      );
    }

    if (
      params.authorizationLevel !== undefined &&
      !isAuthorizationLevelAtMost(params.authorizationLevel, machine.localCeiling)
    ) {
      this.audit.append({
        eventType: "policy.denied",
        outcome: "denied",
        machineId,
        deviceId,
        clientActionId,
        method: "machine.policy.update",
        localCeiling: machine.localCeiling,
        reason: "exceeds_local_ceiling",
        details: {
          requestedAuthorizationLevel: params.authorizationLevel,
          localCeiling: machine.localCeiling,
        },
        nowMs,
      });
      throw new KotoTransportError(
        createKotoError(
          "forbidden",
          `Machine authorizationLevel "${params.authorizationLevel}" cannot exceed localCeiling "${machine.localCeiling}"`,
          false,
          {
            requestedAuthorizationLevel: params.authorizationLevel,
            localCeiling: machine.localCeiling,
          },
        ),
      );
    }

    const hardMindMax = minRuntimeMode(machine.maxRuntimeMode, machine.mindMaxRuntimeMode);
    if (
      params.mindMaxRuntimeMode !== undefined &&
      !isRuntimeModeAtMost(params.mindMaxRuntimeMode, hardMindMax)
    ) {
      this.audit.append({
        eventType: "policy.denied",
        outcome: "denied",
        machineId,
        deviceId,
        clientActionId,
        method: "machine.policy.update",
        localCeiling: machine.localCeiling,
        requestedRuntimeMode: params.mindMaxRuntimeMode,
        reason: "exceeds_mind_max_runtime_mode",
        details: {
          requestedMindMaxRuntimeMode: params.mindMaxRuntimeMode,
          machineMindMaxRuntimeMode: hardMindMax,
        },
        nowMs,
      });
      throw new KotoTransportError(
        createKotoError(
          "forbidden",
          `Machine mindMaxRuntimeMode "${params.mindMaxRuntimeMode}" cannot exceed local ceiling "${hardMindMax}"`,
          false,
          {
            requestedMindMaxRuntimeMode: params.mindMaxRuntimeMode,
            machineMindMaxRuntimeMode: hardMindMax,
          },
        ),
      );
    }

    const forwardedParams: JsonObject = {
      ...(params.authorizationLevel !== undefined
        ? { authorizationLevel: params.authorizationLevel }
        : {}),
      ...(params.mindMaxRuntimeMode !== undefined
        ? { mindMaxRuntimeMode: params.mindMaxRuntimeMode }
        : {}),
    };

    const rawResult = await this.proxyRouter.forwardRpc({
      store: this.store,
      machineId,
      method: "machine.policy.update",
      params: forwardedParams,
      clientActionId,
    });
    const parsedMachineResult = machinePolicyUpdateResultSchema.parse(rawResult);

    const updatedMachine: MachineState =
      parsedMachineResult.machine ??
      ({
        ...machine,
        effectiveAuthorizationLevel: parsedMachineResult.effectiveAuthorizationLevel,
        effectiveMindMaxRuntimeMode: parsedMachineResult.effectiveMindMaxRuntimeMode,
      } satisfies MachineState);

    this.store.upsertMachine(updatedMachine, nowMs);

    const policyEvent = this.store.appendEvent(
      "dispatch.policy.updated",
      {
        machineId,
        localCeiling: updatedMachine.localCeiling,
        effectiveAuthorizationLevel: parsedMachineResult.effectiveAuthorizationLevel,
        effectiveMindMaxRuntimeMode: parsedMachineResult.effectiveMindMaxRuntimeMode,
        machine: updatedMachine as unknown as JsonObject,
        updatedAt: new Date(nowMs).toISOString(),
      },
      { clientActionId, nowMs },
    );
    this.onBroadcastEvent(policyEvent);

    this.audit.append({
      eventType: "policy.updated",
      outcome: "allowed",
      machineId,
      deviceId,
      clientActionId,
      method: "machine.policy.update",
      localCeiling: updatedMachine.localCeiling,
      effectiveAuthorizationLevel: parsedMachineResult.effectiveAuthorizationLevel,
      requestedRuntimeMode: parsedMachineResult.effectiveMindMaxRuntimeMode,
      nowMs,
    });

    return machinePolicyUpdateResultSchema.parse({
      ...parsedMachineResult,
      machine: updatedMachine,
      epochId: this.store.getEpochId(),
      seq: policyEvent.seq,
    });
  }

  async updateProjectPolicy(
    params: ProjectPolicyUpdateParams,
    rawParams: Record<string, unknown>,
    deviceId: string,
    clientActionId: string,
  ): Promise<ProjectPolicyUpdateResult> {
    const nowMs = this.now();
    const project = this.store.getProject(params.projectId);
    if (project === undefined) {
      throw new KotoTransportError(
        createKotoError("not_found", `Project "${params.projectId}" not found`, false, {
          projectId: params.projectId,
        }),
      );
    }

    const machineId = params.machineId ?? project.machineId;
    if (machineId !== project.machineId) {
      throw new KotoTransportError(
        createKotoError(
          "invalid_request",
          `Project "${project.projectId}" belongs to machine "${project.machineId}", not "${machineId}"`,
          false,
        ),
      );
    }

    const machine = this.store.getMachine(machineId);
    if (machine === undefined) {
      throw new KotoTransportError(
        createKotoError("not_found", `Machine "${machineId}" not found`, false, { machineId }),
      );
    }

    for (const key of ["localCeiling", "allowRemoteTerminal"]) {
      if (Object.hasOwn(rawParams, key) && rawParams[key] !== undefined) {
        this.audit.append({
          eventType: "policy.denied",
          outcome: "denied",
          machineId,
          projectId: project.projectId,
          deviceId,
          clientActionId,
          method: "project.policy.update",
          localCeiling: machine.localCeiling,
          reason: `protected_field_${key}`,
          details: { field: key },
          nowMs,
        });
        throw new KotoTransportError(
          createKotoError(
            "forbidden",
            `Protected config field "${key}" cannot be modified via project.policy.update`,
            false,
            { field: key },
          ),
        );
      }
    }

    const machinePolicy = this.computeEffectivePolicy(machine);
    if (
      params.authorizationLevel !== undefined &&
      !isAuthorizationLevelAtMost(
        params.authorizationLevel,
        machinePolicy.effectiveAuthorizationLevel,
      )
    ) {
      this.audit.append({
        eventType: "policy.denied",
        outcome: "denied",
        machineId,
        projectId: project.projectId,
        deviceId,
        clientActionId,
        method: "project.policy.update",
        localCeiling: machine.localCeiling,
        effectiveAuthorizationLevel: machinePolicy.effectiveAuthorizationLevel,
        reason: "project_exceeds_machine_authorization_ceiling",
        details: {
          requestedAuthorizationLevel: params.authorizationLevel,
          machineEffectiveAuthorizationLevel: machinePolicy.effectiveAuthorizationLevel,
        },
        nowMs,
      });
      throw new KotoTransportError(
        createKotoError(
          "forbidden",
          `Project authorizationLevel "${params.authorizationLevel}" cannot exceed machine ceiling "${machinePolicy.effectiveAuthorizationLevel}"`,
          false,
          {
            requestedAuthorizationLevel: params.authorizationLevel,
            machineEffectiveAuthorizationLevel: machinePolicy.effectiveAuthorizationLevel,
          },
        ),
      );
    }

    if (
      params.maxRuntimeMode !== undefined &&
      !isRuntimeModeAtMost(params.maxRuntimeMode, machine.maxRuntimeMode)
    ) {
      this.audit.append({
        eventType: "policy.denied",
        outcome: "denied",
        machineId,
        projectId: project.projectId,
        deviceId,
        clientActionId,
        method: "project.policy.update",
        localCeiling: machine.localCeiling,
        requestedRuntimeMode: params.maxRuntimeMode,
        reason: "project_exceeds_max_runtime_mode",
        nowMs,
      });
      throw new KotoTransportError(
        createKotoError(
          "forbidden",
          `Project maxRuntimeMode "${params.maxRuntimeMode}" cannot exceed machine maxRuntimeMode "${machine.maxRuntimeMode}"`,
          false,
        ),
      );
    }

    const effectiveProjectMaxRuntime = minRuntimeMode(
      machine.maxRuntimeMode,
      params.maxRuntimeMode ?? project.maxRuntimeMode,
    );
    const hardMindCeiling = minRuntimeMode(
      machinePolicy.effectiveMindMaxRuntimeMode,
      effectiveProjectMaxRuntime,
    );
    if (
      params.mindMaxRuntimeMode !== undefined &&
      !isRuntimeModeAtMost(params.mindMaxRuntimeMode, hardMindCeiling)
    ) {
      this.audit.append({
        eventType: "policy.denied",
        outcome: "denied",
        machineId,
        projectId: project.projectId,
        deviceId,
        clientActionId,
        method: "project.policy.update",
        localCeiling: machine.localCeiling,
        requestedRuntimeMode: params.mindMaxRuntimeMode,
        reason: "project_exceeds_mind_max_runtime_mode",
        nowMs,
      });
      throw new KotoTransportError(
        createKotoError(
          "forbidden",
          `Project mindMaxRuntimeMode "${params.mindMaxRuntimeMode}" cannot exceed ceiling "${hardMindCeiling}"`,
          false,
        ),
      );
    }

    const forwardedParams: JsonObject = {
      projectId: project.projectId,
      ...(params.authorizationLevel !== undefined
        ? { authorizationLevel: params.authorizationLevel }
        : {}),
      ...(params.mindMaxRuntimeMode !== undefined
        ? { mindMaxRuntimeMode: params.mindMaxRuntimeMode }
        : {}),
      ...(params.maxRuntimeMode !== undefined ? { maxRuntimeMode: params.maxRuntimeMode } : {}),
      ...(params.allowMainWorkspaceDispatch !== undefined
        ? { allowMainWorkspaceDispatch: params.allowMainWorkspaceDispatch }
        : {}),
    };

    const rawResult = await this.proxyRouter.forwardRpc({
      store: this.store,
      machineId,
      method: "project.policy.update",
      params: forwardedParams,
      clientActionId,
    });
    const parsedProjectResult = projectPolicyUpdateResultSchema.parse(rawResult);

    this.store.upsertProject(parsedProjectResult.project, nowMs);

    const policyEvent = this.store.appendEvent(
      "dispatch.policy.updated",
      {
        machineId,
        projectId: parsedProjectResult.projectId,
        localCeiling: parsedProjectResult.localCeiling,
        effectiveAuthorizationLevel: parsedProjectResult.effectiveAuthorizationLevel,
        effectiveMindMaxRuntimeMode: parsedProjectResult.effectiveMindMaxRuntimeMode,
        project: parsedProjectResult.project as unknown as JsonObject,
        updatedAt: new Date(nowMs).toISOString(),
      },
      { clientActionId, nowMs },
    );
    this.onBroadcastEvent(policyEvent);

    this.audit.append({
      eventType: "policy.updated",
      outcome: "allowed",
      machineId,
      projectId: parsedProjectResult.projectId,
      deviceId,
      clientActionId,
      method: "project.policy.update",
      localCeiling: parsedProjectResult.localCeiling,
      effectiveAuthorizationLevel: parsedProjectResult.effectiveAuthorizationLevel,
      requestedRuntimeMode: parsedProjectResult.effectiveMindMaxRuntimeMode,
      nowMs,
    });

    return projectPolicyUpdateResultSchema.parse({
      ...parsedProjectResult,
      epochId: this.store.getEpochId(),
      seq: policyEvent.seq,
    });
  }

  /**
   * Policy-guarded, dual-side-audited Hub handler for `project.update` so clients
   * cannot mutate `authorizationLevel` / `mindMaxRuntimeMode` / `maxRuntimeMode` /
   * `allowMainWorkspaceDispatch` or pass protected keys (`localCeiling`, `allowRemoteTerminal`)
   * without Hub validation and `policy.updated` / `policy.denied` audit entries.
   */
  async updateProjectViaHub(
    rawParams: JsonObject | undefined,
    deviceId: string,
    clientActionId?: string,
  ): Promise<ProjectUpdateResult> {
    const nowMs = this.now();
    const rawObj = (rawParams ?? {}) as Record<string, unknown>;
    const { machineId, forwardedParams } = this.proxyRouter.resolveTargetMachineId(
      this.store,
      rawParams,
    );
    const machine = this.store.getMachine(machineId);
    const rawProjectId =
      typeof rawObj.projectId === "string" && rawObj.projectId.length > 0
        ? rawObj.projectId
        : undefined;

    for (const key of ["localCeiling", "allowRemoteTerminal"]) {
      if (Object.hasOwn(rawObj, key) && rawObj[key] !== undefined) {
        this.audit.append({
          eventType: "policy.denied",
          outcome: "denied",
          machineId,
          ...(rawProjectId !== undefined ? { projectId: rawProjectId } : {}),
          deviceId,
          ...(clientActionId !== undefined ? { clientActionId } : {}),
          method: "project.update",
          ...(machine !== undefined ? { localCeiling: machine.localCeiling } : {}),
          reason: `protected_field_${key}`,
          details: { field: key },
          nowMs,
        });
        throw new KotoTransportError(
          createKotoError(
            "forbidden",
            `Protected config field "${key}" cannot be modified via project.update`,
            false,
            { field: key },
          ),
        );
      }
    }

    const parsedParams = projectUpdateParamsSchema.safeParse(forwardedParams);
    if (!parsedParams.success) {
      throw new KotoTransportError(
        createKotoError("invalid_request", parsedParams.error.message, false),
      );
    }

    const params = parsedParams.data;
    const hasPolicyMutation =
      params.authorizationLevel !== undefined ||
      params.maxRuntimeMode !== undefined ||
      params.mindMaxRuntimeMode !== undefined ||
      params.allowMainWorkspaceDispatch !== undefined;

    if (hasPolicyMutation && machine !== undefined) {
      const existingProject = this.store.getProject(params.projectId);
      const machinePolicy = this.computeEffectivePolicy(machine);

      if (
        params.authorizationLevel !== undefined &&
        !isAuthorizationLevelAtMost(
          params.authorizationLevel,
          machinePolicy.effectiveAuthorizationLevel,
        )
      ) {
        this.audit.append({
          eventType: "policy.denied",
          outcome: "denied",
          machineId,
          projectId: params.projectId,
          deviceId,
          ...(clientActionId !== undefined ? { clientActionId } : {}),
          method: "project.update",
          localCeiling: machine.localCeiling,
          effectiveAuthorizationLevel: machinePolicy.effectiveAuthorizationLevel,
          reason: "project_exceeds_machine_authorization_ceiling",
          details: {
            requestedAuthorizationLevel: params.authorizationLevel,
            machineEffectiveAuthorizationLevel: machinePolicy.effectiveAuthorizationLevel,
          },
          nowMs,
        });
        throw new KotoTransportError(
          createKotoError(
            "forbidden",
            `Project authorizationLevel "${params.authorizationLevel}" cannot exceed machine ceiling "${machinePolicy.effectiveAuthorizationLevel}"`,
            false,
            {
              requestedAuthorizationLevel: params.authorizationLevel,
              machineEffectiveAuthorizationLevel: machinePolicy.effectiveAuthorizationLevel,
            },
          ),
        );
      }

      if (
        params.maxRuntimeMode !== undefined &&
        !isRuntimeModeAtMost(params.maxRuntimeMode, machine.maxRuntimeMode)
      ) {
        this.audit.append({
          eventType: "policy.denied",
          outcome: "denied",
          machineId,
          projectId: params.projectId,
          deviceId,
          ...(clientActionId !== undefined ? { clientActionId } : {}),
          method: "project.update",
          localCeiling: machine.localCeiling,
          requestedRuntimeMode: params.maxRuntimeMode,
          reason: "project_exceeds_max_runtime_mode",
          nowMs,
        });
        throw new KotoTransportError(
          createKotoError(
            "forbidden",
            `Project maxRuntimeMode "${params.maxRuntimeMode}" cannot exceed machine maxRuntimeMode "${machine.maxRuntimeMode}"`,
            false,
          ),
        );
      }

      const effectiveProjectMaxRuntime = minRuntimeMode(
        machine.maxRuntimeMode,
        params.maxRuntimeMode ?? existingProject?.maxRuntimeMode,
      );
      const hardMindCeiling = minRuntimeMode(
        machinePolicy.effectiveMindMaxRuntimeMode,
        effectiveProjectMaxRuntime,
      );
      if (
        params.mindMaxRuntimeMode !== undefined &&
        !isRuntimeModeAtMost(params.mindMaxRuntimeMode, hardMindCeiling)
      ) {
        this.audit.append({
          eventType: "policy.denied",
          outcome: "denied",
          machineId,
          projectId: params.projectId,
          deviceId,
          ...(clientActionId !== undefined ? { clientActionId } : {}),
          method: "project.update",
          localCeiling: machine.localCeiling,
          requestedRuntimeMode: params.mindMaxRuntimeMode,
          reason: "project_exceeds_mind_max_runtime_mode",
          nowMs,
        });
        throw new KotoTransportError(
          createKotoError(
            "forbidden",
            `Project mindMaxRuntimeMode "${params.mindMaxRuntimeMode}" cannot exceed ceiling "${hardMindCeiling}"`,
            false,
          ),
        );
      }
    }

    const rawResult = await this.proxyRouter.forwardRpc({
      store: this.store,
      machineId,
      method: "project.update",
      params: forwardedParams,
      ...(clientActionId !== undefined ? { clientActionId } : {}),
    });
    const parsedResult = projectUpdateResultSchema.parse(rawResult);
    this.store.upsertProject(parsedResult.project, nowMs);

    if (hasPolicyMutation) {
      const refreshedMachine = this.store.getMachine(machineId) ?? machine;
      const effectivePolicy =
        refreshedMachine !== undefined
          ? this.computeEffectivePolicy(refreshedMachine, parsedResult.project)
          : undefined;
      if (effectivePolicy !== undefined) {
        const policyEvent = this.store.appendEvent(
          "dispatch.policy.updated",
          {
            machineId,
            projectId: parsedResult.project.projectId,
            localCeiling: effectivePolicy.localCeiling,
            effectiveAuthorizationLevel: effectivePolicy.effectiveAuthorizationLevel,
            effectiveMindMaxRuntimeMode: effectivePolicy.effectiveMindMaxRuntimeMode,
            project: parsedResult.project as unknown as JsonObject,
            updatedAt: new Date(nowMs).toISOString(),
          },
          { ...(clientActionId !== undefined ? { clientActionId } : {}), nowMs },
        );
        this.onBroadcastEvent(policyEvent);
      }

      this.audit.append({
        eventType: "policy.updated",
        outcome: "allowed",
        machineId,
        projectId: parsedResult.project.projectId,
        deviceId,
        ...(clientActionId !== undefined ? { clientActionId } : {}),
        method: "project.update",
        ...(effectivePolicy !== undefined
          ? {
              localCeiling: effectivePolicy.localCeiling,
              effectiveAuthorizationLevel: effectivePolicy.effectiveAuthorizationLevel,
              requestedRuntimeMode: effectivePolicy.effectiveMindMaxRuntimeMode,
            }
          : {}),
        nowMs,
      });
    }

    return parsedResult;
  }

  // ---------------------------------------------------------------------------
  // 4 Managed Coding Session Write Primitives (called exclusively by Hub MCP)
  // ---------------------------------------------------------------------------

  async requestCreateCodingSession(
    input: MindCreateSessionWriteInput,
  ): Promise<MindWriteDispatchResponse> {
    const project = this.requireProject(input.projectId, input.machineId);
    const machine = this.requireMachine(project.machineId);
    const policy = this.assertOnlineAndPolicyForMindWrite({
      action: "create_coding_session",
      machine,
      project,
      sourceMindSessionId: input.sourceMindSessionId,
      ...(input.runtimeMode !== undefined ? { requestedRuntimeMode: input.runtimeMode } : {}),
    });

    const requestedRuntimeMode = this.resolveHarnessMindRuntimeMode({
      harnessId: input.harnessId,
      requestedRuntimeMode: input.runtimeMode,
      defaultRuntimeMode: "approval-required",
      effectiveMindMaxRuntimeMode: policy.effectiveMindMaxRuntimeMode,
      action: "create_coding_session",
      machine,
      project,
      policy,
      sourceMindSessionId: input.sourceMindSessionId,
    });
    const requestedInteractionMode: InteractionMode = "default";
    const workspace = await this.buildWorkspaceSummary({
      machine,
      project,
      sourceMindSessionId: input.sourceMindSessionId,
      ...(input.worktreeId !== undefined ? { worktreeId: input.worktreeId } : {}),
      ...(input.createWorktree !== undefined ? { createWorktree: input.createWorktree } : {}),
      ...(input.useMainWorkspace !== undefined ? { useMainWorkspace: input.useMainWorkspace } : {}),
    });

    this.assertMindAccess(input.sourceMindSessionId, machine.machineId);
    if (policy.effectiveAuthorizationLevel === "auto-dispatch") {
      const guardrail = this.evaluateAutoDispatchGuardrails({
        trustedChannel: input.trustedChannel === true,
        action: "create_coding_session",
        machine,
        project,
        policy,
        workspace,
        ...(input.useMainWorkspace !== undefined
          ? { useMainWorkspace: input.useMainWorkspace }
          : {}),
        sourceMindSessionId: input.sourceMindSessionId,
        ...(input.sourceMindTurnId !== undefined
          ? { sourceMindTurnId: input.sourceMindTurnId }
          : {}),
        requestedRuntimeMode,
      });
      if (!guardrail.allowed) {
        return this.createPendingProposal({
          action: "create_coding_session",
          sourceMindSessionId: input.sourceMindSessionId,
          ...(input.sourceMindTurnId !== undefined
            ? { sourceMindTurnId: input.sourceMindTurnId }
            : {}),
          machine,
          project,
          ...(input.harnessId !== undefined ? { targetHarnessId: input.harnessId } : {}),
          ...(input.title !== undefined ? { title: input.title } : {}),
          prompt: input.prompt,
          workspace,
          requestedRuntimeMode,
          requestedInteractionMode,
          mindMaxRuntimeMode: policy.effectiveMindMaxRuntimeMode,
          effectiveAuthorizationLevel: policy.effectiveAuthorizationLevel,
          ...(input.model !== undefined ? { model: input.model } : {}),
          ...(input.thinkingLevel !== undefined ? { thinkingLevel: input.thinkingLevel } : {}),
          reason: guardrail.reason,
        });
      }

      const mindDispatch: MindDispatchMetadata = {
        actor: "mind",
        mode: "auto_dispatch",
        sourceMindSessionId: input.sourceMindSessionId,
        sourceMindTurnId: guardrail.effectiveTurnId,
      };
      const clientActionId = `auto-dispatch-${randomUUID()}`;
      const created = await this.dispatchCreateSession({
        machineId: machine.machineId,
        projectId: project.projectId,
        ...(input.harnessId !== undefined ? { harnessId: input.harnessId } : {}),
        ...(input.title !== undefined ? { title: input.title } : {}),
        prompt: input.prompt,
        runtimeMode: requestedRuntimeMode,
        interactionMode: requestedInteractionMode,
        ...(input.model !== undefined ? { model: input.model } : {}),
        ...(input.thinkingLevel !== undefined ? { thinkingLevel: input.thinkingLevel } : {}),
        workspace,
        mindDispatch,
        clientActionId,
      });

      this.audit.append({
        eventType: "dispatch.executed",
        outcome: "allowed",
        machineId: machine.machineId,
        projectId: project.projectId,
        sessionId: created.session.sessionId,
        sourceMindSessionId: input.sourceMindSessionId,
        actor: "mind",
        clientActionId,
        action: "create_coding_session",
        requestedRuntimeMode,
        effectiveAuthorizationLevel: policy.effectiveAuthorizationLevel,
        localCeiling: policy.localCeiling,
        details: {
          mode: "auto_dispatch",
          sourceMindTurnId: guardrail.effectiveTurnId,
          turnDispatchCount: guardrail.turnDispatchCount,
          workspaceTarget: workspace.target,
        },
        nowMs: this.now(),
      });

      return {
        status: "dispatched",
        session: created.session,
        ...(created.turn !== undefined ? { turn: created.turn } : {}),
      };
    }

    return this.createPendingProposal({
      action: "create_coding_session",
      sourceMindSessionId: input.sourceMindSessionId,
      ...(input.sourceMindTurnId !== undefined ? { sourceMindTurnId: input.sourceMindTurnId } : {}),
      machine,
      project,
      ...(input.harnessId !== undefined ? { targetHarnessId: input.harnessId } : {}),
      ...(input.title !== undefined ? { title: input.title } : {}),
      prompt: input.prompt,
      workspace,
      requestedRuntimeMode,
      requestedInteractionMode,
      mindMaxRuntimeMode: policy.effectiveMindMaxRuntimeMode,
      effectiveAuthorizationLevel: policy.effectiveAuthorizationLevel,
      ...(input.model !== undefined ? { model: input.model } : {}),
      ...(input.thinkingLevel !== undefined ? { thinkingLevel: input.thinkingLevel } : {}),
      reason: "approve_required_policy",
    });
  }

  async requestContinueCodingSession(
    input: MindContinueSessionWriteInput,
  ): Promise<MindWriteDispatchResponse> {
    const session = this.requireSession(input.sessionId, input.machineId);
    const project = this.requireProject(session.projectId, session.machineId);
    const machine = this.requireMachine(session.machineId);
    const policy = this.assertOnlineAndPolicyForMindWrite({
      action: "continue_coding_session",
      machine,
      project,
      sessionId: session.sessionId,
      sourceMindSessionId: input.sourceMindSessionId,
      ...(input.runtimeMode !== undefined ? { requestedRuntimeMode: input.runtimeMode } : {}),
    });

    const requestedRuntimeMode = this.resolveHarnessMindRuntimeMode({
      harnessId: session.harnessId,
      requestedRuntimeMode: input.runtimeMode,
      defaultRuntimeMode: session.runtimeMode,
      effectiveMindMaxRuntimeMode: policy.effectiveMindMaxRuntimeMode,
      action: "continue_coding_session",
      machine,
      project,
      sessionId: session.sessionId,
      policy,
      sourceMindSessionId: input.sourceMindSessionId,
    });
    const requestedInteractionMode: InteractionMode = "default";
    const workspace = await this.buildWorkspaceSummary({
      machine,
      project,
      session,
      sourceMindSessionId: input.sourceMindSessionId,
    });

    this.assertMindAccess(input.sourceMindSessionId, machine.machineId);
    if (policy.effectiveAuthorizationLevel === "auto-dispatch") {
      const guardrail = this.evaluateAutoDispatchGuardrails({
        trustedChannel: input.trustedChannel === true,
        action: "continue_coding_session",
        machine,
        project,
        policy,
        workspace,
        targetSession: session,
        sourceMindSessionId: input.sourceMindSessionId,
        ...(input.sourceMindTurnId !== undefined
          ? { sourceMindTurnId: input.sourceMindTurnId }
          : {}),
        requestedRuntimeMode,
      });
      if (!guardrail.allowed) {
        return this.createPendingProposal({
          action: "continue_coding_session",
          sourceMindSessionId: input.sourceMindSessionId,
          ...(input.sourceMindTurnId !== undefined
            ? { sourceMindTurnId: input.sourceMindTurnId }
            : {}),
          machine,
          project,
          targetSessionId: session.sessionId,
          targetHarnessId: session.harnessId,
          title: session.title,
          prompt: input.prompt,
          workspace,
          requestedRuntimeMode,
          requestedInteractionMode,
          mindMaxRuntimeMode: policy.effectiveMindMaxRuntimeMode,
          effectiveAuthorizationLevel: policy.effectiveAuthorizationLevel,
          ...(input.model !== undefined ? { model: input.model } : {}),
          ...(input.thinkingLevel !== undefined ? { thinkingLevel: input.thinkingLevel } : {}),
          reason: guardrail.reason,
        });
      }

      const mindDispatch: MindDispatchMetadata = {
        actor: "mind",
        mode: "auto_dispatch",
        sourceMindSessionId: input.sourceMindSessionId,
        sourceMindTurnId: guardrail.effectiveTurnId,
      };
      const clientActionId = `auto-dispatch-${randomUUID()}`;
      const continued = await this.dispatchContinueSession({
        machineId: machine.machineId,
        sessionId: session.sessionId,
        prompt: input.prompt,
        runtimeMode: requestedRuntimeMode,
        interactionMode: requestedInteractionMode,
        ...(input.model !== undefined ? { model: input.model } : {}),
        ...(input.thinkingLevel !== undefined ? { thinkingLevel: input.thinkingLevel } : {}),
        mindDispatch,
        clientActionId,
      });

      this.audit.append({
        eventType: "dispatch.executed",
        outcome: "allowed",
        machineId: machine.machineId,
        projectId: project.projectId,
        sessionId: session.sessionId,
        sourceMindSessionId: input.sourceMindSessionId,
        actor: "mind",
        clientActionId,
        action: "continue_coding_session",
        requestedRuntimeMode,
        effectiveAuthorizationLevel: policy.effectiveAuthorizationLevel,
        localCeiling: policy.localCeiling,
        details: {
          mode: "auto_dispatch",
          sourceMindTurnId: guardrail.effectiveTurnId,
          turnDispatchCount: guardrail.turnDispatchCount,
        },
        nowMs: this.now(),
      });

      return {
        status: "dispatched",
        turn: continued.turn,
      };
    }

    return this.createPendingProposal({
      action: "continue_coding_session",
      sourceMindSessionId: input.sourceMindSessionId,
      ...(input.sourceMindTurnId !== undefined ? { sourceMindTurnId: input.sourceMindTurnId } : {}),
      machine,
      project,
      targetSessionId: session.sessionId,
      targetHarnessId: session.harnessId,
      title: session.title,
      prompt: input.prompt,
      workspace,
      requestedRuntimeMode,
      requestedInteractionMode,
      mindMaxRuntimeMode: policy.effectiveMindMaxRuntimeMode,
      effectiveAuthorizationLevel: policy.effectiveAuthorizationLevel,
      ...(input.model !== undefined ? { model: input.model } : {}),
      ...(input.thinkingLevel !== undefined ? { thinkingLevel: input.thinkingLevel } : {}),
      reason: "approve_required_policy",
    });
  }

  async requestHandoffCodingSession(
    input: MindHandoffSessionWriteInput,
  ): Promise<MindWriteDispatchResponse> {
    const sourceSession = this.requireSession(input.sourceSessionId, input.sourceMachineId);
    const targetProject = this.requireProject(input.targetProjectId, input.targetMachineId);
    const targetMachine = this.requireMachine(targetProject.machineId);
    const policy = this.assertOnlineAndPolicyForMindWrite({
      action: "handoff_coding_session",
      machine: targetMachine,
      project: targetProject,
      sessionId: sourceSession.sessionId,
      sourceMindSessionId: input.sourceMindSessionId,
      ...(input.runtimeMode !== undefined ? { requestedRuntimeMode: input.runtimeMode } : {}),
    });

    const requestedRuntimeMode = this.resolveHarnessMindRuntimeMode({
      harnessId: input.targetHarnessId,
      requestedRuntimeMode: input.runtimeMode,
      defaultRuntimeMode: "approval-required",
      effectiveMindMaxRuntimeMode: policy.effectiveMindMaxRuntimeMode,
      action: "handoff_coding_session",
      machine: targetMachine,
      project: targetProject,
      sessionId: sourceSession.sessionId,
      policy,
      sourceMindSessionId: input.sourceMindSessionId,
    });
    const requestedInteractionMode: InteractionMode = "default";
    const promptNote = input.note ?? input.prompt ?? "";
    const inheritedWorktreeId =
      input.useMainWorkspace !== true &&
      input.worktreeId === undefined &&
      input.createWorktree === undefined &&
      sourceSession.machineId === targetMachine.machineId &&
      sourceSession.projectId === targetProject.projectId &&
      sourceSession.worktreeId !== undefined
        ? sourceSession.worktreeId
        : undefined;
    const effectiveWorktreeId = input.worktreeId ?? inheritedWorktreeId;
    const workspace = await this.buildWorkspaceSummary({
      machine: targetMachine,
      project: targetProject,
      sourceMindSessionId: input.sourceMindSessionId,
      ...(effectiveWorktreeId !== undefined ? { worktreeId: effectiveWorktreeId } : {}),
      ...(input.createWorktree !== undefined ? { createWorktree: input.createWorktree } : {}),
      ...(input.useMainWorkspace !== undefined ? { useMainWorkspace: input.useMainWorkspace } : {}),
    });

    this.assertMindAccess(input.sourceMindSessionId, targetMachine.machineId);
    if (policy.effectiveAuthorizationLevel === "auto-dispatch") {
      const guardrail = this.evaluateAutoDispatchGuardrails({
        trustedChannel: input.trustedChannel === true,
        action: "handoff_coding_session",
        machine: targetMachine,
        project: targetProject,
        policy,
        workspace,
        ...(input.useMainWorkspace !== undefined
          ? { useMainWorkspace: input.useMainWorkspace }
          : {}),
        sourceMindSessionId: input.sourceMindSessionId,
        ...(input.sourceMindTurnId !== undefined
          ? { sourceMindTurnId: input.sourceMindTurnId }
          : {}),
        requestedRuntimeMode,
      });
      if (!guardrail.allowed) {
        return this.createPendingProposal({
          action: "handoff_coding_session",
          sourceMindSessionId: input.sourceMindSessionId,
          ...(input.sourceMindTurnId !== undefined
            ? { sourceMindTurnId: input.sourceMindTurnId }
            : {}),
          machine: targetMachine,
          project: targetProject,
          sourceSessionId: sourceSession.sessionId,
          sourceMachineId: sourceSession.machineId,
          targetHarnessId: input.targetHarnessId,
          ...(input.autoStartTurn !== undefined ? { autoStartTurn: input.autoStartTurn } : {}),
          ...(input.title !== undefined ? { title: input.title } : {}),
          prompt: promptNote,
          workspace,
          requestedRuntimeMode,
          requestedInteractionMode,
          mindMaxRuntimeMode: policy.effectiveMindMaxRuntimeMode,
          effectiveAuthorizationLevel: policy.effectiveAuthorizationLevel,
          ...(input.model !== undefined ? { model: input.model } : {}),
          ...(input.thinkingLevel !== undefined ? { thinkingLevel: input.thinkingLevel } : {}),
          reason: guardrail.reason,
        });
      }

      const mindDispatch: MindDispatchMetadata = {
        actor: "mind",
        mode: "auto_dispatch",
        sourceMindSessionId: input.sourceMindSessionId,
        sourceMindTurnId: guardrail.effectiveTurnId,
      };
      const clientActionId = `auto-dispatch-${randomUUID()}`;
      const handedOff = await this.handoffOrchestrator.execute(
        {
          sourceSessionId: sourceSession.sessionId,
          sourceMachineId: sourceSession.machineId,
          targetMachineId: targetMachine.machineId,
          targetProjectId: targetProject.projectId,
          targetHarnessId: input.targetHarnessId,
          ...(input.title !== undefined ? { title: input.title } : {}),
          runtimeMode: requestedRuntimeMode,
          interactionMode: requestedInteractionMode,
          ...(input.model !== undefined ? { model: input.model } : {}),
          ...(input.thinkingLevel !== undefined ? { thinkingLevel: input.thinkingLevel } : {}),
          origin: "mind",
          sourceMindSessionId: input.sourceMindSessionId,
          mindDispatch,
          ...(workspace.worktreeId !== undefined ? { worktreeId: workspace.worktreeId } : {}),
          ...(workspace.createWorktree !== undefined
            ? { createWorktree: workspace.createWorktree }
            : {}),
          ...(workspace.useMainWorkspace !== undefined
            ? { useMainWorkspace: workspace.useMainWorkspace }
            : {}),
          ...(promptNote.length > 0 ? { note: promptNote } : {}),
          ...(input.autoStartTurn !== undefined ? { autoStartTurn: input.autoStartTurn } : {}),
        },
        clientActionId,
      );

      this.audit.append({
        eventType: "dispatch.executed",
        outcome: "allowed",
        machineId: targetMachine.machineId,
        projectId: targetProject.projectId,
        sessionId: handedOff.session.sessionId,
        sourceMindSessionId: input.sourceMindSessionId,
        actor: "mind",
        clientActionId,
        action: "handoff_coding_session",
        requestedRuntimeMode,
        effectiveAuthorizationLevel: policy.effectiveAuthorizationLevel,
        localCeiling: policy.localCeiling,
        details: {
          mode: "auto_dispatch",
          sourceSessionId: sourceSession.sessionId,
          sourceMindTurnId: guardrail.effectiveTurnId,
          turnDispatchCount: guardrail.turnDispatchCount,
          workspaceTarget: workspace.target,
        },
        nowMs: this.now(),
      });

      return {
        status: "dispatched",
        session: handedOff.session,
        ...(handedOff.turn !== undefined ? { turn: handedOff.turn } : {}),
      };
    }

    return this.createPendingProposal({
      action: "handoff_coding_session",
      sourceMindSessionId: input.sourceMindSessionId,
      ...(input.sourceMindTurnId !== undefined ? { sourceMindTurnId: input.sourceMindTurnId } : {}),
      machine: targetMachine,
      project: targetProject,
      sourceSessionId: sourceSession.sessionId,
      sourceMachineId: sourceSession.machineId,
      targetHarnessId: input.targetHarnessId,
      ...(input.autoStartTurn !== undefined ? { autoStartTurn: input.autoStartTurn } : {}),
      ...(input.title !== undefined ? { title: input.title } : {}),
      prompt: promptNote,
      workspace,
      requestedRuntimeMode,
      requestedInteractionMode,
      mindMaxRuntimeMode: policy.effectiveMindMaxRuntimeMode,
      effectiveAuthorizationLevel: policy.effectiveAuthorizationLevel,
      ...(input.model !== undefined ? { model: input.model } : {}),
      ...(input.thinkingLevel !== undefined ? { thinkingLevel: input.thinkingLevel } : {}),
      reason: "approve_required_policy",
    });
  }

  async requestInterruptCodingSession(
    input: MindInterruptSessionWriteInput,
  ): Promise<MindWriteDispatchResponse> {
    const session = this.requireSession(input.sessionId, input.machineId);
    const project = this.requireProject(session.projectId, session.machineId);
    const machine = this.requireMachine(session.machineId);
    const policy = this.assertOnlineAndPolicyForMindWrite({
      action: "interrupt_coding_session",
      machine,
      project,
      sessionId: session.sessionId,
      sourceMindSessionId: input.sourceMindSessionId,
    });

    const workspace = await this.buildWorkspaceSummary({
      machine,
      project,
      session,
      sourceMindSessionId: input.sourceMindSessionId,
    });

    this.assertMindAccess(input.sourceMindSessionId, machine.machineId);
    if (policy.effectiveAuthorizationLevel === "auto-dispatch") {
      const guardrail = this.evaluateAutoDispatchGuardrails({
        trustedChannel: input.trustedChannel === true,
        action: "interrupt_coding_session",
        machine,
        project,
        policy,
        workspace,
        targetSession: session,
        sourceMindSessionId: input.sourceMindSessionId,
        ...(input.sourceMindTurnId !== undefined
          ? { sourceMindTurnId: input.sourceMindTurnId }
          : {}),
      });
      if (!guardrail.allowed) {
        return this.createPendingProposal({
          action: "interrupt_coding_session",
          sourceMindSessionId: input.sourceMindSessionId,
          ...(input.sourceMindTurnId !== undefined
            ? { sourceMindTurnId: input.sourceMindTurnId }
            : {}),
          machine,
          project,
          targetSessionId: session.sessionId,
          ...(input.turnId !== undefined ? { turnId: input.turnId } : {}),
          targetHarnessId: session.harnessId,
          title: session.title,
          prompt: input.reason?.trim() || `Interrupt active turn on "${session.title}"`,
          workspace,
          requestedRuntimeMode: minRuntimeMode(
            session.runtimeMode,
            policy.effectiveMindMaxRuntimeMode,
          ),
          requestedInteractionMode: "default",
          mindMaxRuntimeMode: policy.effectiveMindMaxRuntimeMode,
          effectiveAuthorizationLevel: policy.effectiveAuthorizationLevel,
          reason: guardrail.reason,
        });
      }

      const mindDispatch: MindDispatchMetadata = {
        actor: "mind",
        mode: "auto_dispatch",
        sourceMindSessionId: input.sourceMindSessionId,
        sourceMindTurnId: guardrail.effectiveTurnId,
      };
      const clientActionId = `auto-dispatch-${randomUUID()}`;
      const interrupted = await this.dispatchInterruptSession({
        machineId: machine.machineId,
        sessionId: session.sessionId,
        ...(input.turnId !== undefined ? { turnId: input.turnId } : {}),
        mindDispatch,
        clientActionId,
      });

      this.audit.append({
        eventType: "dispatch.executed",
        outcome: "allowed",
        machineId: machine.machineId,
        projectId: project.projectId,
        sessionId: session.sessionId,
        sourceMindSessionId: input.sourceMindSessionId,
        actor: "mind",
        clientActionId,
        action: "interrupt_coding_session",
        effectiveAuthorizationLevel: policy.effectiveAuthorizationLevel,
        localCeiling: policy.localCeiling,
        details: {
          mode: "auto_dispatch",
          sourceMindTurnId: guardrail.effectiveTurnId,
          turnDispatchCount: guardrail.turnDispatchCount,
          cancelled: interrupted.cancelled,
        },
        nowMs: this.now(),
      });

      return {
        status: "dispatched",
        cancelled: interrupted.cancelled,
      };
    }

    return this.createPendingProposal({
      action: "interrupt_coding_session",
      sourceMindSessionId: input.sourceMindSessionId,
      ...(input.sourceMindTurnId !== undefined ? { sourceMindTurnId: input.sourceMindTurnId } : {}),
      machine,
      project,
      targetSessionId: session.sessionId,
      ...(input.turnId !== undefined ? { turnId: input.turnId } : {}),
      targetHarnessId: session.harnessId,
      title: session.title,
      prompt: input.reason?.trim() || `Interrupt active turn on "${session.title}"`,
      workspace,
      requestedRuntimeMode: minRuntimeMode(session.runtimeMode, policy.effectiveMindMaxRuntimeMode),
      requestedInteractionMode: "default",
      mindMaxRuntimeMode: policy.effectiveMindMaxRuntimeMode,
      effectiveAuthorizationLevel: policy.effectiveAuthorizationLevel,
      reason: "approve_required_policy",
    });
  }

  // ---------------------------------------------------------------------------
  // Dispatch Proposal Query / Snapshot / Atomic CAS Respond RPCs (Client-only)
  // ---------------------------------------------------------------------------

  listProposals(params: DispatchProposalListParams = {}): DispatchProposalListResult {
    this.expireDueProposals();
    return this.store.listDispatchProposals(params, this.now());
  }

  getProposal(params: DispatchProposalGetParams): DispatchProposalGetResult {
    this.expireDueProposals();
    const proposal = this.store.getDispatchProposal(params.proposalId);
    if (proposal === undefined) {
      throw new KotoTransportError(
        createKotoError("not_found", `Dispatch Proposal "${params.proposalId}" not found`, false, {
          proposalId: params.proposalId,
        }),
      );
    }
    const targetMachine = this.store.getMachine(proposal.targetMachineId);
    return dispatchProposalGetResultSchema.parse({
      proposal,
      targetMachineStatus: targetMachine?.status ?? "offline",
      epochId: this.store.getEpochId(),
      hubSeq: this.store.getLatestSeq(),
    });
  }

  async respondProposal(
    params: DispatchProposalRespondParams,
    deviceId: string,
    clientActionId: string,
  ): Promise<DispatchProposalRespondResult> {
    const nowMs = this.now();
    this.expireDueProposals();

    const current = this.store.getDispatchProposal(params.proposalId);
    if (current === undefined) {
      throw new KotoTransportError(
        createKotoError("not_found", `Dispatch Proposal "${params.proposalId}" not found`, false, {
          proposalId: params.proposalId,
        }),
      );
    }

    if (current.status !== "pending") {
      throw this.makeAlreadyResolvedError(current);
    }

    this.assertMindAccess(current.sourceMindSessionId, current.targetMachineId);
    const machine = this.store.getMachine(current.targetMachineId);
    const project = this.store.getProject(current.targetProjectId);

    const editedPrompt = params.prompt !== undefined ? params.prompt : current.prompt;
    let approvedRuntimeMode = params.runtimeMode ?? current.requestedRuntimeMode;
    const approvedInteractionMode = "default";

    if (params.decision === "approve") {
      if (machine === undefined) {
        throw new KotoTransportError(
          createKotoError(
            "machine_disconnected",
            `Target Machine "${current.targetMachineId}" not found or offline`,
            true,
            { machineId: current.targetMachineId, proposalId: current.proposalId },
          ),
        );
      }

      const livePolicy = this.computeEffectivePolicy(machine, project);

      if (
        livePolicy.panicActive ||
        livePolicy.effectiveAuthorizationLevel === "context-only" ||
        livePolicy.effectiveAuthorizationLevel === "read-only"
      ) {
        const denyReason = livePolicy.panicActive
          ? "panic_stop_active"
          : `policy_tightened_to_${livePolicy.effectiveAuthorizationLevel}`;
        this.audit.append({
          eventType: "dispatch.denied",
          outcome: "denied",
          machineId: machine.machineId,
          projectId: current.targetProjectId,
          proposalId: current.proposalId,
          sourceMindSessionId: current.sourceMindSessionId,
          deviceId,
          clientActionId,
          action: current.action,
          effectiveAuthorizationLevel: livePolicy.effectiveAuthorizationLevel,
          localCeiling: livePolicy.localCeiling,
          reason: denyReason,
          nowMs,
        });
        throw new KotoTransportError(
          createKotoError(
            "forbidden",
            livePolicy.panicActive
              ? `Cannot approve Dispatch Proposal: Panic Stop is active on "${machine.name}"`
              : `Cannot approve Dispatch Proposal: target Machine/Project policy is now "${livePolicy.effectiveAuthorizationLevel}"`,
            false,
            {
              proposalId: current.proposalId,
              effectiveAuthorizationLevel: livePolicy.effectiveAuthorizationLevel,
              localCeiling: livePolicy.localCeiling,
              ...(livePolicy.panicActive ? { panicActive: true } : {}),
            },
          ),
        );
      }

      if (
        params.runtimeMode !== undefined &&
        !isRuntimeModeAtMost(params.runtimeMode, livePolicy.effectiveMindMaxRuntimeMode)
      ) {
        this.audit.append({
          eventType: "dispatch.denied",
          outcome: "denied",
          machineId: machine.machineId,
          projectId: current.targetProjectId,
          proposalId: current.proposalId,
          sourceMindSessionId: current.sourceMindSessionId,
          deviceId,
          clientActionId,
          action: current.action,
          requestedRuntimeMode: params.runtimeMode,
          effectiveAuthorizationLevel: livePolicy.effectiveAuthorizationLevel,
          localCeiling: livePolicy.localCeiling,
          reason: "mind_max_runtime_mode_exceeded",
          nowMs,
        });
        throw new KotoTransportError(
          createKotoError(
            "forbidden",
            `Selected runtimeMode "${params.runtimeMode}" exceeds hard mindMaxRuntimeMode ceiling "${livePolicy.effectiveMindMaxRuntimeMode}"`,
            false,
            {
              proposalId: current.proposalId,
              requestedRuntimeMode: params.runtimeMode,
              mindMaxRuntimeMode: livePolicy.effectiveMindMaxRuntimeMode,
            },
          ),
        );
      }
      approvedRuntimeMode = minRuntimeMode(
        approvedRuntimeMode,
        livePolicy.effectiveMindMaxRuntimeMode,
      );

      if (
        current.targetHarnessId === "cursor" &&
        !isCursorSupportedRuntimeMode(approvedRuntimeMode)
      ) {
        const ceilingTooLow = !isRuntimeModeAtMost("auto", livePolicy.effectiveMindMaxRuntimeMode);
        this.audit.append({
          eventType: "dispatch.denied",
          outcome: "denied",
          machineId: machine.machineId,
          projectId: current.targetProjectId,
          proposalId: current.proposalId,
          sourceMindSessionId: current.sourceMindSessionId,
          deviceId,
          clientActionId,
          action: current.action,
          requestedRuntimeMode: approvedRuntimeMode,
          effectiveAuthorizationLevel: livePolicy.effectiveAuthorizationLevel,
          localCeiling: livePolicy.localCeiling,
          reason: ceilingTooLow ? "cursor_ceiling_below_auto" : "cursor_unsupported_runtime_mode",
          nowMs,
        });
        throw new KotoTransportError(
          createKotoError(
            ceilingTooLow ? "forbidden" : "invalid_request",
            ceilingTooLow
              ? GROK_BUILD_CEILING_TOO_LOW_MESSAGE
              : GROK_BUILD_UNSUPPORTED_MODE_MESSAGE,
            false,
            {
              proposalId: current.proposalId,
              requestedRuntimeMode: approvedRuntimeMode,
              mindMaxRuntimeMode: livePolicy.effectiveMindMaxRuntimeMode,
            },
          ),
        );
      }

      // Target Machine MUST be online at the instant of approval — never silently queue!
      if (!this.isMachineOnline(machine.machineId)) {
        this.audit.append({
          eventType: "dispatch.denied",
          outcome: "denied",
          machineId: machine.machineId,
          projectId: current.targetProjectId,
          proposalId: current.proposalId,
          sourceMindSessionId: current.sourceMindSessionId,
          deviceId,
          clientActionId,
          action: current.action,
          reason: "machine_offline_at_approval",
          nowMs,
        });
        throw new KotoTransportError(
          createKotoError(
            "machine_disconnected",
            `Target Machine "${machine.name}" (${machine.machineId}) is offline at approval time; dispatch rejected immediately`,
            true,
            {
              machineId: machine.machineId,
              proposalId: current.proposalId,
            },
          ),
        );
      }
    }

    // Strict synchronous SQLite atomic CAS — First-Response-Wins!
    const claim = this.store.claimDispatchProposalCas({
      proposalId: current.proposalId,
      nextStatus: params.decision === "approve" ? "approved" : "rejected",
      deviceId,
      clientActionId,
      ...(params.decision === "approve" && params.prompt !== undefined ? { editedPrompt } : {}),
      ...(params.decision === "approve"
        ? {
            approvedRuntimeMode,
            approvedInteractionMode,
          }
        : {}),
      ...(params.reason !== undefined ? { resolutionReason: params.reason } : {}),
      nowMs,
    });

    if (!claim.won) {
      if (claim.expiredEvent !== undefined && claim.currentProposal !== undefined) {
        this.onBroadcastEvent(claim.expiredEvent);
        this.audit.append({
          eventType: "dispatch.proposal.expired",
          outcome: "expired",
          machineId: claim.currentProposal.targetMachineId,
          projectId: claim.currentProposal.targetProjectId,
          proposalId: claim.currentProposal.proposalId,
          sourceMindSessionId: claim.currentProposal.sourceMindSessionId,
          action: claim.currentProposal.action,
          reason: "ttl_expired",
          nowMs,
        });
      }
      if (claim.currentProposal === undefined) {
        throw new KotoTransportError(
          createKotoError("not_found", `Dispatch Proposal "${params.proposalId}" not found`, false),
        );
      }
      throw this.makeAlreadyResolvedError(claim.currentProposal);
    }

    if (params.decision === "reject") {
      const finalized = this.store.finalizeDispatchProposal(claim.proposal, {
        clientActionId,
        nowMs,
      });
      this.onBroadcastEvent(finalized.event);
      this.audit.append({
        eventType: "dispatch.proposal.rejected",
        outcome: "rejected",
        machineId: finalized.proposal.targetMachineId,
        projectId: finalized.proposal.targetProjectId,
        ...(finalized.proposal.targetSessionId !== undefined
          ? { sessionId: finalized.proposal.targetSessionId }
          : {}),
        proposalId: finalized.proposal.proposalId,
        sourceMindSessionId: finalized.proposal.sourceMindSessionId,
        deviceId,
        clientActionId,
        action: finalized.proposal.action,
        ...(params.reason !== undefined ? { reason: params.reason } : {}),
        nowMs,
      });

      return dispatchProposalRespondResultSchema.parse({
        proposal: finalized.proposal,
        dispatched: false,
        epochId: this.store.getEpochId(),
        hubSeq: finalized.event.seq,
      });
    }

    // CAS won with decision === "approve": immediately audit dispatch.proposal.approved!
    // Once CAS commits status = "approved", it is terminal and MUST NEVER flip back to "rejected".
    this.audit.append({
      eventType: "dispatch.proposal.approved",
      outcome: "approved",
      machineId: claim.proposal.targetMachineId,
      projectId: claim.proposal.targetProjectId,
      ...(claim.proposal.targetSessionId !== undefined
        ? { sessionId: claim.proposal.targetSessionId }
        : {}),
      proposalId: claim.proposal.proposalId,
      sourceMindSessionId: claim.proposal.sourceMindSessionId,
      actor: "mind",
      deviceId,
      clientActionId,
      action: claim.proposal.action,
      requestedRuntimeMode: approvedRuntimeMode,
      ...(machine !== undefined ? { localCeiling: machine.localCeiling } : {}),
      nowMs,
    });

    // Winner executes dispatch to the live target Machine!
    const approvedAt = claim.proposal.resolvedAt ?? new Date(nowMs).toISOString();
    const mindDispatch: MindDispatchMetadata = {
      actor: "mind",
      mode: "approved_proposal",
      sourceMindSessionId: claim.proposal.sourceMindSessionId,
      sourceDispatchProposalId: claim.proposal.proposalId,
      approvedByDeviceId: deviceId,
      approvedAt,
    };

    const effectiveModel = params.model ?? claim.proposal.model;
    const effectiveThinkingLevel = params.thinkingLevel ?? claim.proposal.thinkingLevel;

    try {
      let session: CodingSession | undefined;
      let turn: SessionTurn | undefined;
      let cancelled: boolean | undefined;

      switch (claim.proposal.action) {
        case "create_coding_session": {
          const created = await this.dispatchCreateSession({
            machineId: claim.proposal.targetMachineId,
            projectId: claim.proposal.targetProjectId,
            ...(claim.proposal.targetHarnessId !== undefined
              ? { harnessId: claim.proposal.targetHarnessId }
              : {}),
            ...(claim.proposal.title !== undefined ? { title: claim.proposal.title } : {}),
            prompt: editedPrompt,
            runtimeMode: approvedRuntimeMode,
            interactionMode: approvedInteractionMode,
            ...(effectiveModel !== undefined ? { model: effectiveModel } : {}),
            ...(effectiveThinkingLevel !== undefined
              ? { thinkingLevel: effectiveThinkingLevel }
              : {}),
            workspace: claim.proposal.workspace,
            mindDispatch,
            clientActionId: `dispatch-exec-${claim.proposal.proposalId}`,
          });
          session = created.session;
          turn = created.turn;
          break;
        }

        case "continue_coding_session": {
          if (claim.proposal.targetSessionId === undefined) {
            throw new KotoTransportError(
              createKotoError(
                "invalid_request",
                "Missing targetSessionId on continue proposal",
                false,
              ),
            );
          }
          const continued = await this.dispatchContinueSession({
            machineId: claim.proposal.targetMachineId,
            sessionId: claim.proposal.targetSessionId,
            prompt: editedPrompt,
            runtimeMode: approvedRuntimeMode,
            interactionMode: approvedInteractionMode,
            ...(effectiveModel !== undefined ? { model: effectiveModel } : {}),
            ...(effectiveThinkingLevel !== undefined
              ? { thinkingLevel: effectiveThinkingLevel }
              : {}),
            mindDispatch,
            clientActionId: `dispatch-exec-${claim.proposal.proposalId}`,
          });
          turn = continued.turn;
          break;
        }

        case "handoff_coding_session": {
          if (
            claim.proposal.sourceSessionId === undefined ||
            claim.proposal.targetHarnessId === undefined
          ) {
            throw new KotoTransportError(
              createKotoError(
                "invalid_request",
                "Missing sourceSessionId or targetHarnessId on handoff proposal",
                false,
              ),
            );
          }
          const handedOff = await this.handoffOrchestrator.execute(
            {
              sourceSessionId: claim.proposal.sourceSessionId,
              ...(claim.proposal.sourceMachineId !== undefined
                ? { sourceMachineId: claim.proposal.sourceMachineId }
                : {}),
              targetMachineId: claim.proposal.targetMachineId,
              targetProjectId: claim.proposal.targetProjectId,
              targetHarnessId: claim.proposal.targetHarnessId,
              ...(claim.proposal.title !== undefined ? { title: claim.proposal.title } : {}),
              runtimeMode: approvedRuntimeMode,
              interactionMode: approvedInteractionMode,
              ...(effectiveModel !== undefined ? { model: effectiveModel } : {}),
              ...(effectiveThinkingLevel !== undefined
                ? { thinkingLevel: effectiveThinkingLevel }
                : {}),
              origin: "mind",
              sourceMindSessionId: claim.proposal.sourceMindSessionId,
              sourceDispatchProposalId: claim.proposal.proposalId,
              mindDispatch,
              ...(claim.proposal.workspace.worktreeId !== undefined
                ? { worktreeId: claim.proposal.workspace.worktreeId }
                : {}),
              ...(claim.proposal.workspace.createWorktree !== undefined
                ? { createWorktree: claim.proposal.workspace.createWorktree }
                : {}),
              ...(claim.proposal.workspace.useMainWorkspace !== undefined
                ? { useMainWorkspace: claim.proposal.workspace.useMainWorkspace }
                : {}),
              ...(editedPrompt.length > 0 ? { note: editedPrompt } : {}),
              ...(claim.proposal.autoStartTurn !== undefined
                ? { autoStartTurn: claim.proposal.autoStartTurn }
                : {}),
            },
            `dispatch-exec-${claim.proposal.proposalId}`,
          );
          session = handedOff.session;
          turn = handedOff.turn;
          break;
        }

        case "interrupt_coding_session": {
          if (claim.proposal.targetSessionId === undefined) {
            throw new KotoTransportError(
              createKotoError(
                "invalid_request",
                "Missing targetSessionId on interrupt proposal",
                false,
              ),
            );
          }
          const interrupted = await this.dispatchInterruptSession({
            machineId: claim.proposal.targetMachineId,
            sessionId: claim.proposal.targetSessionId,
            ...(claim.proposal.turnId !== undefined ? { turnId: claim.proposal.turnId } : {}),
            mindDispatch,
            clientActionId: `dispatch-exec-${claim.proposal.proposalId}`,
          });
          cancelled = interrupted.cancelled;
          break;
        }
      }

      const finalized = this.store.finalizeDispatchProposal(
        {
          ...claim.proposal,
          ...(session !== undefined ? { dispatchedSessionId: session.sessionId } : {}),
          ...(turn !== undefined ? { dispatchedTurnId: turn.turnId } : {}),
        },
        { clientActionId, nowMs: this.now() },
      );
      this.onBroadcastEvent(finalized.event);

      this.audit.append({
        eventType: "dispatch.executed",
        outcome: "approved",
        machineId: finalized.proposal.targetMachineId,
        projectId: finalized.proposal.targetProjectId,
        ...(session?.sessionId !== undefined
          ? { sessionId: session.sessionId }
          : finalized.proposal.targetSessionId !== undefined
            ? { sessionId: finalized.proposal.targetSessionId }
            : {}),
        proposalId: finalized.proposal.proposalId,
        sourceMindSessionId: finalized.proposal.sourceMindSessionId,
        actor: "mind",
        deviceId,
        clientActionId,
        action: finalized.proposal.action,
        requestedRuntimeMode: approvedRuntimeMode,
        nowMs: this.now(),
      });

      return dispatchProposalRespondResultSchema.parse({
        proposal: finalized.proposal,
        dispatched: true,
        ...(session !== undefined ? { session } : {}),
        ...(turn !== undefined ? { turn } : {}),
        ...(cancelled !== undefined ? { cancelled } : {}),
        epochId: this.store.getEpochId(),
        hubSeq: finalized.event.seq,
      });
    } catch (err) {
      const errorCode = isKotoTransportError(err) ? err.kotoError.code : "internal_error";
      const errorMessage = isKotoTransportError(err)
        ? err.kotoError.message
        : err instanceof Error
          ? err.message
          : String(err);
      const reason = `dispatch_failed_${errorCode}`;
      // NEVER flip status from "approved" back to "rejected": CAS already committed "approved"
      // and concurrent callers may have observed already_resolved(currentStatus="approved").
      const failedFinalized = this.store.finalizeDispatchProposal(
        {
          ...claim.proposal,
          status: "approved",
          resolutionReason: reason,
        },
        { clientActionId, nowMs: this.now() },
      );
      this.onBroadcastEvent(failedFinalized.event);
      this.audit.append({
        eventType: "dispatch.executed",
        outcome: "failed",
        machineId: claim.proposal.targetMachineId,
        projectId: claim.proposal.targetProjectId,
        ...(claim.proposal.targetSessionId !== undefined
          ? { sessionId: claim.proposal.targetSessionId }
          : {}),
        proposalId: claim.proposal.proposalId,
        sourceMindSessionId: claim.proposal.sourceMindSessionId,
        actor: "mind",
        deviceId,
        clientActionId,
        action: claim.proposal.action,
        requestedRuntimeMode: approvedRuntimeMode,
        reason,
        details: {
          errorCode,
          errorMessage,
        },
        nowMs: this.now(),
      });
      throw err;
    }
  }

  // ---------------------------------------------------------------------------
  // Level 2 Emergency Kill Switch: Global & Machine Panic Stop (#53)
  // ---------------------------------------------------------------------------

  getPanicStatus(params: PanicStatusParams = {}): PanicStatusResult {
    const global = this.store.getGlobalPanicLock();
    const machines =
      params.machineId !== undefined
        ? [
            this.store.getMachinePanicLock(params.machineId) ?? {
              active: false,
              scope: "machine" as const,
              machineId: params.machineId,
            },
          ]
        : this.store.listActiveMachinePanicLocks();

    return panicStatusResultSchema.parse({
      global,
      machines,
      epochId: this.store.getEpochId(),
      seq: this.store.getLatestSeq(),
    });
  }

  async triggerPanicStop(
    params: PanicTriggerParams,
    deviceId: string,
    clientActionId: string,
  ): Promise<PanicTriggerResult> {
    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();
    const scope: PanicScope =
      params.scope ?? (params.machineId !== undefined ? "machine" : "global");

    if (
      scope === "machine" &&
      (params.machineId === undefined || params.machineId.trim().length === 0)
    ) {
      throw new KotoTransportError(
        createKotoError(
          "invalid_request",
          'machineId is required when panic scope is "machine"',
          false,
        ),
      );
    }

    const targetMachineId = scope === "machine" ? params.machineId : undefined;
    if (targetMachineId !== undefined) {
      this.requireMachine(targetMachineId);
    }

    const reason =
      params.reason?.trim() || (scope === "global" ? "global_panic_stop" : "machine_panic_stop");
    const source = params.source ?? "hub_rpc";

    // 1. Persist panic lock in Hub SQLite FIRST (survives Hub restarts!)
    const lock: PanicLockState = this.store.setPanicLock(
      {
        active: true,
        scope,
        ...(targetMachineId !== undefined ? { machineId: targetMachineId } : {}),
        reason,
        triggeredBy: deviceId,
        source,
        triggeredAt: nowIso,
      },
      nowMs,
    );

    // 2. Batch-cancel ALL pending Dispatch Proposals in scope and broadcast resolved events
    const cancelledProposals = this.store.cancelPendingDispatchProposals({
      ...(targetMachineId !== undefined ? { machineId: targetMachineId } : {}),
      reason: scope === "global" ? "panic_stop_global" : "panic_stop_machine",
      deviceId,
      clientActionId,
      nowMs,
    });
    const cancelledProposalIds: string[] = [];
    for (const item of cancelledProposals) {
      cancelledProposalIds.push(item.proposal.proposalId);
      this.onBroadcastEvent(item.event);
      this.audit.append({
        eventType: "dispatch.proposal.cancelled",
        outcome: "cancelled",
        machineId: item.proposal.targetMachineId,
        projectId: item.proposal.targetProjectId,
        ...(item.proposal.targetSessionId !== undefined
          ? { sessionId: item.proposal.targetSessionId }
          : {}),
        proposalId: item.proposal.proposalId,
        sourceMindSessionId: item.proposal.sourceMindSessionId,
        deviceId,
        clientActionId,
        action: item.proposal.action,
        reason: item.proposal.resolutionReason ?? reason,
        nowMs,
      });
    }

    // 3. Identify all target Machines and lock their Hub-indexed policy to read-only immediately
    const targetMachines: MachineState[] =
      targetMachineId !== undefined
        ? [this.requireMachine(targetMachineId)]
        : this.store.listMachines({}).machines;

    for (const m of targetMachines) {
      const lockedMachine: MachineState = {
        ...m,
        effectiveAuthorizationLevel: minAuthorizationLevel(
          m.localCeiling,
          m.effectiveAuthorizationLevel,
          "read-only",
        ),
        panicLocked: true,
        panicReason: reason,
        panicTriggeredAt: nowIso,
      };
      this.store.upsertMachine(lockedMachine, nowMs);
    }

    // 4. Broadcast panic.trigger to all online target Machines IN PARALLEL (sub-second cutoff!)
    const interruptedSessionIds: string[] = [];
    const machineResults: PanicMachineInterruptionSummary[] = [];

    const rpcOutcomes = await Promise.all(
      targetMachines.map(async (m): Promise<PanicMachineInterruptionSummary> => {
        if (!this.isMachineOnline(m.machineId)) {
          return {
            machineId: m.machineId,
            reachable: false,
            locked: true,
            interruptedSessionIds: [],
          };
        }
        try {
          const raw = await this.proxyRouter.forwardRpc({
            store: this.store,
            machineId: m.machineId,
            method: "panic.trigger",
            params: {
              scope,
              machineId: m.machineId,
              reason,
              source: "hub_rpc",
            },
            clientActionId: `hub-panic-trigger-${clientActionId}-${m.machineId}`,
            timeoutMs: PANIC_MACHINE_RPC_TIMEOUT_MS,
          });
          const parsed = panicTriggerResultSchema.parse(raw);
          if (parsed.machine !== undefined) {
            this.store.upsertMachine(parsed.machine, this.now());
          }
          return {
            machineId: m.machineId,
            reachable: true,
            locked: true,
            interruptedSessionIds: parsed.interruptedSessionIds,
            ...(parsed.machineResults[0]?.skippedHumanSessionIds !== undefined
              ? { skippedHumanSessionIds: parsed.machineResults[0].skippedHumanSessionIds }
              : {}),
          };
        } catch (err) {
          return {
            machineId: m.machineId,
            reachable: false,
            locked: true,
            interruptedSessionIds: [],
            error: err instanceof Error ? err.message : String(err),
          };
        }
      }),
    );

    for (const summary of rpcOutcomes) {
      machineResults.push(summary);
      for (const sid of summary.interruptedSessionIds) {
        interruptedSessionIds.push(sid);
        this.audit.append({
          eventType: "panic.session_interrupted",
          outcome: "cancelled",
          machineId: summary.machineId,
          sessionId: sid,
          deviceId,
          clientActionId,
          method: "panic.trigger",
          reason,
          details: { scope },
          nowMs: this.now(),
        });
      }
    }

    const updatedTargetMachine =
      targetMachineId !== undefined ? this.store.getMachine(targetMachineId) : undefined;

    const panicEvent = this.store.appendEvent(
      "panic.triggered",
      {
        panic: lock as unknown as JsonObject,
        cancelledProposalIds,
        interruptedSessionIds,
        machineResults: machineResults as unknown as JsonObject[],
        ...(updatedTargetMachine !== undefined
          ? { machine: updatedTargetMachine as unknown as JsonObject }
          : {}),
        timestamp: nowIso,
      },
      {
        ...(targetMachineId !== undefined ? { machineId: targetMachineId } : {}),
        clientActionId,
        nowMs: this.now(),
      },
    );
    this.onBroadcastEvent(panicEvent);
    if (scope === "global") {
      this.onHubPanicStateChanged?.();
    }

    this.audit.append({
      eventType: "panic.triggered",
      outcome: "allowed",
      ...(targetMachineId !== undefined ? { machineId: targetMachineId } : {}),
      deviceId,
      clientActionId,
      method: "panic.trigger",
      effectiveAuthorizationLevel: "read-only",
      reason,
      details: {
        scope,
        source,
        cancelledProposalIds,
        interruptedSessionIds,
        machineCount: targetMachines.length,
      },
      nowMs: this.now(),
    });

    return panicTriggerResultSchema.parse({
      panic: lock,
      cancelledProposalIds,
      interruptedSessionIds,
      machineResults,
      ...(updatedTargetMachine !== undefined ? { machine: updatedTargetMachine } : {}),
      epochId: this.store.getEpochId(),
      seq: panicEvent.seq,
    });
  }

  async clearPanicStop(
    params: PanicClearParams,
    deviceId: string,
    clientActionId: string,
  ): Promise<PanicClearResult> {
    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();
    const scope: PanicScope =
      params.scope ?? (params.machineId !== undefined ? "machine" : "global");

    if (
      scope === "machine" &&
      (params.machineId === undefined || params.machineId.trim().length === 0)
    ) {
      throw new KotoTransportError(
        createKotoError(
          "invalid_request",
          'machineId is required when panic clear scope is "machine"',
          false,
        ),
      );
    }

    const targetMachineId = scope === "machine" ? params.machineId : undefined;
    const existingTargetMachineLock =
      targetMachineId !== undefined ? this.store.getMachinePanicLock(targetMachineId) : undefined;
    if (targetMachineId !== undefined) {
      this.requireMachine(targetMachineId);
      if (
        existingTargetMachineLock?.active === true &&
        existingTargetMachineLock.source === "machine_cli"
      ) {
        this.audit.append({
          eventType: "policy.denied",
          outcome: "denied",
          machineId: targetMachineId,
          deviceId,
          clientActionId,
          method: "panic.clear",
          effectiveAuthorizationLevel: "read-only",
          reason: "remote_cannot_clear_machine_cli_panic_lock",
          details: {
            scope,
            lockSource: existingTargetMachineLock.source,
          },
          nowMs,
        });
        throw new KotoTransportError(
          createKotoError(
            "forbidden",
            'Cannot clear local CLI panic.lock (source="machine_cli") remotely over Hub; run "koto-machine panic clear" locally',
            false,
            {
              reason: "remote_cannot_clear_machine_cli_panic_lock",
              machineId: targetMachineId,
              lockSource: existingTargetMachineLock.source,
            },
          ),
        );
      }
    }

    const reason = params.reason?.trim() || "panic_stop_cleared";
    const source = params.source ?? "hub_rpc";

    const clearedLock: PanicLockState = this.store.setPanicLock(
      {
        active: false,
        scope,
        ...(targetMachineId !== undefined ? { machineId: targetMachineId } : {}),
        reason,
        source,
        clearedAt: nowIso,
        clearedBy: deviceId,
      },
      nowMs,
    );

    const globalStillActive = this.store.getGlobalPanicLock().active;
    const targetMachines: MachineState[] =
      targetMachineId !== undefined
        ? [this.requireMachine(targetMachineId)]
        : this.store.listMachines({}).machines;

    let singleMachineForbiddenError: KotoTransportError | null = null;
    const machineResults = await Promise.all(
      targetMachines.map(async (m): Promise<PanicMachineInterruptionSummary> => {
        // Keep Machine locked if another scope's lock is still active (including any machine_cli lock)
        const machineLock = this.store.getMachinePanicLock(m.machineId);
        const stillLockedByOtherScope =
          scope === "global" ? machineLock?.active === true : globalStillActive;
        if (stillLockedByOtherScope) {
          return {
            machineId: m.machineId,
            reachable: this.isMachineOnline(m.machineId),
            locked: true,
            interruptedSessionIds: [],
          };
        }

        if (!this.isMachineOnline(m.machineId)) {
          // Clear Hub-scoped panic state on offline Machines too (except Machines locked by
          // `machine_cli`, which were already kept locked via `stillLockedByOtherScope` above)
          // so `isPanicActiveForMachine` does not remain stuck `true` after global/Hub clear.
          if (m.panicLocked === true) {
            const {
              panicReason: _panicReason,
              panicTriggeredAt: _panicTriggeredAt,
              ...restMachine
            } = m;
            this.store.upsertMachine(
              {
                ...restMachine,
                panicLocked: false,
              },
              this.now(),
            );
          }
          return {
            machineId: m.machineId,
            reachable: false,
            locked: false,
            interruptedSessionIds: [],
          };
        }

        try {
          const raw = await this.proxyRouter.forwardRpc({
            store: this.store,
            machineId: m.machineId,
            method: "panic.clear",
            params: {
              scope,
              machineId: m.machineId,
              reason,
              source: "hub_rpc",
            },
            clientActionId: `hub-panic-clear-${clientActionId}-${m.machineId}`,
            timeoutMs: PANIC_MACHINE_RPC_TIMEOUT_MS,
          });
          const parsed = panicClearResultSchema.parse(raw);
          if (parsed.machine !== undefined) {
            this.store.upsertMachine(parsed.machine, this.now());
          }
          return {
            machineId: m.machineId,
            reachable: true,
            locked: false,
            interruptedSessionIds: [],
          };
        } catch (err) {
          const isForbidden = isKotoTransportError(err) && err.kotoError.code === "forbidden";
          if (isForbidden && scope === "machine") {
            singleMachineForbiddenError = err;
          }
          return {
            machineId: m.machineId,
            reachable: isForbidden,
            locked: isForbidden ? true : m.panicLocked === true,
            interruptedSessionIds: [],
            error: err instanceof Error ? err.message : String(err),
          };
        }
      }),
    );

    if (singleMachineForbiddenError !== null && targetMachineId !== undefined) {
      if (existingTargetMachineLock !== undefined) {
        this.store.setPanicLock(existingTargetMachineLock, this.now());
      } else {
        this.store.setPanicLock(
          {
            active: true,
            scope: "machine",
            machineId: targetMachineId,
            reason: "machine_cli_panic_lock_preserved",
            source: "machine_cli",
            triggeredAt: nowIso,
          },
          this.now(),
        );
      }
      throw singleMachineForbiddenError;
    }

    const updatedTargetMachine =
      targetMachineId !== undefined ? this.store.getMachine(targetMachineId) : undefined;

    const clearedEvent = this.store.appendEvent(
      "panic.cleared",
      {
        panic: clearedLock as unknown as JsonObject,
        machineResults: machineResults as unknown as JsonObject[],
        ...(updatedTargetMachine !== undefined
          ? { machine: updatedTargetMachine as unknown as JsonObject }
          : {}),
        timestamp: nowIso,
      },
      {
        ...(targetMachineId !== undefined ? { machineId: targetMachineId } : {}),
        clientActionId,
        nowMs: this.now(),
      },
    );
    this.onBroadcastEvent(clearedEvent);
    if (scope === "global") {
      this.onHubPanicStateChanged?.();
    }

    this.audit.append({
      eventType: "panic.cleared",
      outcome: "allowed",
      ...(targetMachineId !== undefined ? { machineId: targetMachineId } : {}),
      deviceId,
      clientActionId,
      method: "panic.clear",
      reason,
      details: {
        scope,
        source,
        machineCount: targetMachines.length,
      },
      nowMs: this.now(),
    });

    return panicClearResultSchema.parse({
      panic: clearedLock,
      machineResults,
      ...(updatedTargetMachine !== undefined ? { machine: updatedTargetMachine } : {}),
      epochId: this.store.getEpochId(),
      seq: clearedEvent.seq,
    });
  }

  /**
   * Reconciles panic lock state between Hub and a Machine on `hub.machine.sync.hello`
   * (reconnect convergence) and `hub.machine.sync.push` (live local CLI trigger/clear):
   * - If Machine reports `panicLocked: true` (e.g. offline `koto-machine panic` + restart + reconnect):
   *   Hub NEVER auto-clears it; Hub converges to locked, cancels pending proposals for that Machine,
   *   broadcasts `panic.triggered`, and writes Hub audit.
   * - If Machine reports `panicLocked !== true` while Hub holds an active Global Panic or Hub-level
   *   Machine Panic (`source: "hub_rpc"`): Hub pushes `panic.trigger` to lock the Machine.
   * - If Machine reports `panicLocked !== true` while Hub only held a Machine-synced (`source: "hub_sync"`)
   *   lock and Global Panic is inactive: Hub clears the synced lock and broadcasts `panic.cleared`.
   */
  async reconcileMachinePanicState(machine: MachineState): Promise<void> {
    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();
    const existingMachineLock = this.store.getMachinePanicLock(machine.machineId);
    const globalLock = this.store.getGlobalPanicLock();

    if (machine.panicLocked === true) {
      let remotePanicSource: PanicSource | undefined;
      if (this.isMachineOnline(machine.machineId)) {
        try {
          const rawStatus = await this.proxyRouter.forwardRpc({
            store: this.store,
            machineId: machine.machineId,
            method: "panic.status",
            params: {},
            timeoutMs: PANIC_MACHINE_RPC_TIMEOUT_MS,
          });
          const parsedStatus = panicStatusResultSchema.parse(rawStatus);
          const remoteMachineLock =
            parsedStatus.machines.find((item) => item.machineId === machine.machineId) ??
            parsedStatus.machines[0];
          if (remoteMachineLock?.active === true) {
            remotePanicSource = remoteMachineLock.source;
          }
        } catch {
          // Fail-closed: if we cannot inspect remote panic.lock source, treat as local lock.
        }
      }

      // If Machine's persisted panic.lock originated from Hub (`source === "hub_rpc"`):
      // - When Hub's panic is still active (global or per-machine), keep it locked without
      //   creating a synthetic `hub_sync` per-machine lock that would block later global clear.
      // - When Hub's panic has since been cleared while Machine was offline, clear it now!
      if (remotePanicSource === "hub_rpc") {
        if (globalLock.active || existingMachineLock?.active === true) {
          return;
        }
        try {
          const rawClear = await this.proxyRouter.forwardRpc({
            store: this.store,
            machineId: machine.machineId,
            method: "panic.clear",
            params: {
              scope: "machine",
              machineId: machine.machineId,
              reason: "hub_panic_cleared_while_offline",
              source: "hub_rpc",
            },
            clientActionId: `hub-panic-reconcile-clear-${machine.machineId}-${nowMs}`,
            timeoutMs: PANIC_MACHINE_RPC_TIMEOUT_MS,
          });
          const parsedClear = panicClearResultSchema.parse(rawClear);
          if (parsedClear.machine !== undefined) {
            this.store.upsertMachine(parsedClear.machine, this.now());
          }
          return;
        } catch {
          // Fail-closed: if clearing failed (e.g., race with local CLI lock), fall through to lock sync
        }
      }

      const wasActive = existingMachineLock?.active === true;
      const resolvedSource: PanicSource =
        remotePanicSource === "machine_cli" || remotePanicSource === "machine_rpc"
          ? remotePanicSource
          : existingMachineLock?.active === true
            ? (existingMachineLock.source ?? "hub_sync")
            : "hub_sync";
      const syncedLock = this.store.setPanicLock(
        {
          active: true,
          scope: "machine",
          machineId: machine.machineId,
          reason: machine.panicReason ?? existingMachineLock?.reason ?? "machine_panic_lock_synced",
          triggeredBy: existingMachineLock?.triggeredBy ?? `machine:${machine.machineId}`,
          source: resolvedSource,
          triggeredAt: machine.panicTriggeredAt ?? existingMachineLock?.triggeredAt ?? nowIso,
        },
        nowMs,
      );

      const cancelledProposals = this.store.cancelPendingDispatchProposals({
        machineId: machine.machineId,
        reason: "panic_stop_machine_sync",
        nowMs,
      });
      const cancelledProposalIds: string[] = [];
      for (const item of cancelledProposals) {
        cancelledProposalIds.push(item.proposal.proposalId);
        this.onBroadcastEvent(item.event);
        this.audit.append({
          eventType: "dispatch.proposal.cancelled",
          outcome: "cancelled",
          machineId: machine.machineId,
          projectId: item.proposal.targetProjectId,
          proposalId: item.proposal.proposalId,
          sourceMindSessionId: item.proposal.sourceMindSessionId,
          action: item.proposal.action,
          reason: "panic_stop_machine_sync",
          nowMs,
        });
      }

      if (!wasActive || cancelledProposalIds.length > 0) {
        const panicEvent = this.store.appendEvent(
          "panic.triggered",
          {
            panic: syncedLock as unknown as JsonObject,
            cancelledProposalIds,
            interruptedSessionIds: [],
            machine: machine as unknown as JsonObject,
            timestamp: nowIso,
          },
          { machineId: machine.machineId, nowMs },
        );
        this.onBroadcastEvent(panicEvent);
        this.audit.append({
          eventType: "panic.triggered",
          outcome: "allowed",
          machineId: machine.machineId,
          method: "hub.machine.sync.hello",
          effectiveAuthorizationLevel: "read-only",
          reason: syncedLock.reason ?? "machine_panic_lock_synced",
          details: {
            source: "hub_sync",
            cancelledProposalIds,
          },
          nowMs,
        });
      }
      return;
    }

    // Machine reports NOT panic-locked
    if (
      globalLock.active ||
      (existingMachineLock?.active === true && existingMachineLock.source === "hub_rpc")
    ) {
      const effectiveReason =
        (globalLock.active ? globalLock.reason : existingMachineLock?.reason) ??
        "hub_panic_enforced_on_reconnect";
      if (this.isMachineOnline(machine.machineId)) {
        try {
          const raw = await this.proxyRouter.forwardRpc({
            store: this.store,
            machineId: machine.machineId,
            method: "panic.trigger",
            params: {
              scope: globalLock.active ? "global" : "machine",
              machineId: machine.machineId,
              reason: effectiveReason,
              source: "hub_rpc",
            },
            clientActionId: `hub-panic-reconcile-${machine.machineId}-${nowMs}`,
            timeoutMs: PANIC_MACHINE_RPC_TIMEOUT_MS,
          });
          const parsed = panicTriggerResultSchema.parse(raw);
          if (parsed.machine !== undefined) {
            this.store.upsertMachine(parsed.machine, this.now());
          }
        } catch {
          // Machine disconnected mid-reconcile; Hub lock remains persisted and authoritative
        }
      }
      return;
    }

    // If Hub previously held a Machine-synced/local lock and Machine explicitly cleared it -> converge!
    if (existingMachineLock?.active === true && existingMachineLock.source !== "hub_rpc") {
      const clearedLock = this.store.setPanicLock(
        {
          active: false,
          scope: "machine",
          machineId: machine.machineId,
          reason: "machine_panic_cleared_synced",
          source: "hub_sync",
          clearedAt: nowIso,
          clearedBy: `machine:${machine.machineId}`,
        },
        nowMs,
      );
      const clearedEvent = this.store.appendEvent(
        "panic.cleared",
        {
          panic: clearedLock as unknown as JsonObject,
          machine: machine as unknown as JsonObject,
          timestamp: nowIso,
        },
        { machineId: machine.machineId, nowMs },
      );
      this.onBroadcastEvent(clearedEvent);
      this.audit.append({
        eventType: "panic.cleared",
        outcome: "allowed",
        machineId: machine.machineId,
        method: "hub.machine.sync",
        reason: "machine_panic_cleared_synced",
        details: { source: "hub_sync" },
        nowMs,
      });
    }
  }

  // ---------------------------------------------------------------------------
  // Private helpers
  // ---------------------------------------------------------------------------

  /**
   * Evaluates all forced `auto-dispatch` guardrails (ADR-0005 / #53):
   * - Guardrail 1: New session & Handoff MUST use a managed Git Worktree unless Project explicitly
   *   enables `allowMainWorkspaceDispatch: true`, otherwise downgrade to Dispatch Proposal.
   * - Guardrail 2: `interrupt_coding_session` may ONLY auto-interrupt `origin: "mind"` sessions;
   *   attempting to interrupt a human session downgrades to Dispatch Proposal.
   * - Guardrail 3: Per-Mind-turn auto-dispatch cap `<= 3`; 4th+ attempt downgrades to Dispatch Proposal.
   * (Guardrail 4 — offline immediate rejection — is already enforced in `assertOnlineAndPolicyForMindWrite`.)
   */
  private evaluateAutoDispatchGuardrails(input: {
    readonly action: DispatchProposalAction;
    readonly machine: MachineState;
    readonly project: Project;
    readonly policy: EffectiveHubTargetPolicy;
    readonly workspace: DispatchProposalWorkspace;
    readonly useMainWorkspace?: boolean;
    readonly targetSession?: CodingSession;
    readonly sourceMindSessionId: string;
    readonly sourceMindTurnId?: string;
    readonly trustedChannel?: boolean;
    readonly requestedRuntimeMode?: RuntimeMode;
  }):
    | {
        readonly allowed: true;
        readonly effectiveTurnId: string;
        readonly turnDispatchCount: number;
      }
    | { readonly allowed: false; readonly reason: string } {
    const nowMs = this.now();

    const downgrade = (reason: string, details?: JsonObject) => {
      this.audit.append({
        eventType: "dispatch.guardrail.downgraded",
        outcome: "pending_approval",
        machineId: input.machine.machineId,
        projectId: input.project.projectId,
        ...(input.targetSession !== undefined ? { sessionId: input.targetSession.sessionId } : {}),
        sourceMindSessionId: input.sourceMindSessionId,
        actor: "mind",
        action: input.action,
        ...(input.requestedRuntimeMode !== undefined
          ? { requestedRuntimeMode: input.requestedRuntimeMode }
          : {}),
        effectiveAuthorizationLevel: input.policy.effectiveAuthorizationLevel,
        localCeiling: input.policy.localCeiling,
        reason,
        ...(details !== undefined ? { details } : {}),
        nowMs,
      });
      return { allowed: false as const, reason };
    };

    // Guardrail 1: Managed Worktree preferred for create_coding_session & handoff_coding_session
    if (input.action === "create_coding_session" || input.action === "handoff_coding_session") {
      const usesManagedWorktree =
        input.useMainWorkspace !== true &&
        (input.workspace.target === "new_worktree" ||
          input.workspace.target === "existing_worktree");
      if (!usesManagedWorktree && !input.policy.allowMainWorkspaceDispatch) {
        return downgrade("guardrail_main_workspace_requires_approval", {
          workspaceTarget: input.workspace.target,
          allowMainWorkspaceDispatch: false,
        });
      }
    }

    // Guardrail 2: Never auto-interrupt human (non-mind) active Coding Sessions
    if (input.action === "interrupt_coding_session") {
      const origin = input.targetSession?.origin ?? "user";
      if (origin !== "mind") {
        return downgrade("guardrail_human_session_interrupt_requires_approval", {
          targetSessionOrigin: origin,
        });
      }
    }

    // Guardrail 3: Per-Mind-turn auto-dispatch cap <= 3 (atomic SQLite counter).
    // ALWAYS prefer the Hub-authoritative active Mind turn ID over caller/LLM-supplied
    // `sourceMindTurnId` so a prompt-injected Mind cannot bypass the cap by passing fresh
    // turn IDs on each MCP call during one active Mind turn.
    // Only the authenticated relay can mark external calls. Their budget is
    // independent of the Koto conversation, including while it is active.
    if (input.trustedChannel && !input.sourceMindTurnId)
      return downgrade("guardrail_missing_channel_turn");
    const authoritativeTurnId = input.trustedChannel
      ? undefined
      : this.resolveActiveMindTurnId?.(input.sourceMindSessionId);
    const effectiveTurnId =
      authoritativeTurnId !== undefined && authoritativeTurnId.length > 0
        ? authoritativeTurnId
        : (input.sourceMindTurnId ?? "__implicit_turn__");
    const slot = this.store.reserveMindTurnAutoDispatchSlot({
      mindSessionId: input.sourceMindSessionId,
      mindTurnId: effectiveTurnId,
      maxCount: this.autoDispatchMaxPerTurn,
      nowMs,
    });
    if (!slot.allowed) {
      return downgrade("guardrail_turn_auto_dispatch_limit_exceeded", {
        sourceMindTurnId: effectiveTurnId,
        count: slot.count,
        limit: this.autoDispatchMaxPerTurn,
      });
    }

    return {
      allowed: true,
      effectiveTurnId,
      turnDispatchCount: slot.count,
    };
  }

  private isMachineOnline(machineId: string): boolean {
    const live = this.proxyRouter.getConnectedMachine(machineId);
    return live !== undefined && live.mux.state === "open" && live.status !== "offline";
  }

  private requireMachine(machineId: string): MachineState {
    const machine = this.store.getMachine(machineId);
    if (machine === undefined) {
      throw new KotoTransportError(
        createKotoError("not_found", `Machine "${machineId}" not found in Hub`, false, {
          machineId,
        }),
      );
    }
    return machine;
  }

  private requireProject(projectId: string, expectedMachineId?: string): Project {
    const project = this.store.getProject(projectId);
    if (project === undefined) {
      throw new KotoTransportError(
        createKotoError("not_found", `Project "${projectId}" not found in Hub`, false, {
          projectId,
        }),
      );
    }
    if (expectedMachineId !== undefined && project.machineId !== expectedMachineId) {
      throw new KotoTransportError(
        createKotoError(
          "invalid_request",
          `Project "${projectId}" belongs to machine "${project.machineId}", not "${expectedMachineId}"`,
          false,
          { projectId, machineId: expectedMachineId, ownerMachineId: project.machineId },
        ),
      );
    }
    return project;
  }

  private requireSession(sessionId: string, expectedMachineId?: string): CodingSession {
    const session = this.store.getSession(sessionId);
    if (session === undefined) {
      throw new KotoTransportError(
        createKotoError("not_found", `Coding Session "${sessionId}" not found in Hub`, false, {
          sessionId,
        }),
      );
    }
    if (expectedMachineId !== undefined && session.machineId !== expectedMachineId) {
      throw new KotoTransportError(
        createKotoError(
          "invalid_request",
          `Coding Session "${sessionId}" belongs to machine "${session.machineId}", not "${expectedMachineId}"`,
          false,
          { sessionId, machineId: expectedMachineId, ownerMachineId: session.machineId },
        ),
      );
    }
    return session;
  }

  private resolveHarnessMindRuntimeMode(input: {
    readonly harnessId: HarnessId | undefined;
    readonly requestedRuntimeMode: RuntimeMode | undefined;
    readonly defaultRuntimeMode: RuntimeMode;
    readonly effectiveMindMaxRuntimeMode: RuntimeMode;
    readonly action: DispatchProposalAction;
    readonly machine: MachineState;
    readonly project: Project;
    readonly sessionId?: string;
    readonly policy: EffectiveHubTargetPolicy;
    readonly sourceMindSessionId: string;
  }): RuntimeMode {
    if (input.harnessId !== "cursor") {
      return (
        input.requestedRuntimeMode ??
        minRuntimeMode(input.defaultRuntimeMode, input.effectiveMindMaxRuntimeMode)
      );
    }

    const nowMs = this.now();
    if (!isRuntimeModeAtMost("auto", input.effectiveMindMaxRuntimeMode)) {
      this.audit.append({
        eventType: "dispatch.denied",
        outcome: "denied",
        machineId: input.machine.machineId,
        projectId: input.project.projectId,
        ...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {}),
        sourceMindSessionId: input.sourceMindSessionId,
        actor: "mind",
        action: input.action,
        ...(input.requestedRuntimeMode !== undefined
          ? { requestedRuntimeMode: input.requestedRuntimeMode }
          : {}),
        effectiveAuthorizationLevel: input.policy.effectiveAuthorizationLevel,
        localCeiling: input.policy.localCeiling,
        reason: "cursor_ceiling_below_auto",
        nowMs,
      });
      throw new KotoTransportError(
        createKotoError("forbidden", GROK_BUILD_CEILING_TOO_LOW_MESSAGE, false, {
          harnessId: "cursor",
          effectiveMindMaxRuntimeMode: input.effectiveMindMaxRuntimeMode,
        }),
      );
    }

    if (input.requestedRuntimeMode !== undefined) {
      if (!isCursorSupportedRuntimeMode(input.requestedRuntimeMode)) {
        this.audit.append({
          eventType: "dispatch.denied",
          outcome: "denied",
          machineId: input.machine.machineId,
          projectId: input.project.projectId,
          ...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {}),
          sourceMindSessionId: input.sourceMindSessionId,
          actor: "mind",
          action: input.action,
          requestedRuntimeMode: input.requestedRuntimeMode,
          effectiveAuthorizationLevel: input.policy.effectiveAuthorizationLevel,
          localCeiling: input.policy.localCeiling,
          reason: "cursor_unsupported_runtime_mode",
          nowMs,
        });
        throw new KotoTransportError(
          createKotoError("invalid_request", GROK_BUILD_UNSUPPORTED_MODE_MESSAGE, false, {
            harnessId: "cursor",
            requestedRuntimeMode: input.requestedRuntimeMode,
          }),
        );
      }
      return input.requestedRuntimeMode;
    }

    const preferred = isCursorSupportedRuntimeMode(input.defaultRuntimeMode)
      ? input.defaultRuntimeMode
      : "auto";
    return minRuntimeMode(preferred, input.effectiveMindMaxRuntimeMode);
  }

  private assertOnlineAndPolicyForMindWrite(input: {
    readonly action: DispatchProposalAction;
    readonly machine: MachineState;
    readonly project: Project;
    readonly sessionId?: string;
    readonly sourceMindSessionId: string;
    readonly requestedRuntimeMode?: RuntimeMode;
  }): EffectiveHubTargetPolicy {
    const nowMs = this.now();
    this.assertMindAccess(input.sourceMindSessionId, input.machine.machineId);
    const policy = this.computeEffectivePolicy(input.machine, input.project);

    // 1. Target Machine offline -> immediate rejection (never silently queue!)
    if (!this.isMachineOnline(input.machine.machineId)) {
      this.audit.append({
        eventType: "dispatch.denied",
        outcome: "denied",
        machineId: input.machine.machineId,
        projectId: input.project.projectId,
        ...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {}),
        sourceMindSessionId: input.sourceMindSessionId,
        actor: "mind",
        action: input.action,
        effectiveAuthorizationLevel: policy.effectiveAuthorizationLevel,
        localCeiling: policy.localCeiling,
        reason: "machine_offline",
        nowMs,
      });
      throw new KotoTransportError(
        createKotoError(
          "machine_disconnected",
          `Target Machine "${input.machine.name}" (${input.machine.machineId}) is offline; cannot execute "${input.action}"`,
          true,
          { machineId: input.machine.machineId, action: input.action },
        ),
      );
    }

    // 2. Policy gate: Panic Stop, context-only, and read-only deny all cross-machine writes immediately
    if (
      policy.panicActive ||
      policy.effectiveAuthorizationLevel === "context-only" ||
      policy.effectiveAuthorizationLevel === "read-only"
    ) {
      const denyReason = policy.panicActive
        ? "panic_stop_active"
        : `policy_${policy.effectiveAuthorizationLevel}`;
      this.audit.append({
        eventType: "dispatch.denied",
        outcome: "denied",
        machineId: input.machine.machineId,
        projectId: input.project.projectId,
        ...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {}),
        sourceMindSessionId: input.sourceMindSessionId,
        actor: "mind",
        action: input.action,
        effectiveAuthorizationLevel: policy.effectiveAuthorizationLevel,
        localCeiling: policy.localCeiling,
        reason: denyReason,
        ...(policy.panicActive ? { details: { panicActive: true } } : {}),
        nowMs,
      });
      throw new KotoTransportError(
        createKotoError(
          "forbidden",
          policy.panicActive
            ? `Mind write "${input.action}" denied: Panic Stop is active (locked to read-only)`
            : `Mind write "${input.action}" denied: target Machine/Project effective policy is "${policy.effectiveAuthorizationLevel}" (localCeiling="${policy.localCeiling}")`,
          false,
          {
            machineId: input.machine.machineId,
            projectId: input.project.projectId,
            effectiveAuthorizationLevel: policy.effectiveAuthorizationLevel,
            localCeiling: policy.localCeiling,
            ...(policy.panicActive ? { panicActive: true, reason: "panic_stop_active" } : {}),
          },
        ),
      );
    }

    // 3. Explicit runtimeMode escalation above effective mindMaxRuntimeMode -> immediate denial
    if (
      input.requestedRuntimeMode !== undefined &&
      !isRuntimeModeAtMost(input.requestedRuntimeMode, policy.effectiveMindMaxRuntimeMode)
    ) {
      this.audit.append({
        eventType: "dispatch.denied",
        outcome: "denied",
        machineId: input.machine.machineId,
        projectId: input.project.projectId,
        ...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {}),
        sourceMindSessionId: input.sourceMindSessionId,
        actor: "mind",
        action: input.action,
        requestedRuntimeMode: input.requestedRuntimeMode,
        effectiveAuthorizationLevel: policy.effectiveAuthorizationLevel,
        localCeiling: policy.localCeiling,
        reason: "mind_max_runtime_mode_exceeded",
        nowMs,
      });
      throw new KotoTransportError(
        createKotoError(
          "forbidden",
          `Requested runtimeMode "${input.requestedRuntimeMode}" exceeds effective mindMaxRuntimeMode "${policy.effectiveMindMaxRuntimeMode}"`,
          false,
          {
            requestedRuntimeMode: input.requestedRuntimeMode,
            effectiveMindMaxRuntimeMode: policy.effectiveMindMaxRuntimeMode,
          },
        ),
      );
    }

    return policy;
  }

  private async buildWorkspaceSummary(input: {
    readonly machine: MachineState;
    readonly project: Project;
    readonly session?: CodingSession;
    readonly sourceMindSessionId: string;
    readonly worktreeId?: string;
    readonly createWorktree?: SessionCreateWorktreeSpec;
    readonly useMainWorkspace?: boolean;
  }): Promise<DispatchProposalWorkspace> {
    let branch = input.session?.branch ?? input.project.defaultBranch;
    let dirty: boolean | undefined;
    let changedFilesCount: number | undefined;

    try {
      const rawGit = await this.proxyRouter.forwardRpc({
        store: this.store,
        machineId: input.machine.machineId,
        method: "project.git.status",
        params: {
          projectId: input.project.projectId,
          ...(input.session !== undefined ? { sessionId: input.session.sessionId } : {}),
          actor: "mind",
          sourceMindSessionId: input.sourceMindSessionId,
        },
      });
      const git = projectGitStatusResultSchema.parse(rawGit);
      this.audit.append({
        eventType: "source_read.allowed",
        outcome: "allowed",
        machineId: input.machine.machineId,
        projectId: input.project.projectId,
        ...(input.session !== undefined ? { sessionId: input.session.sessionId } : {}),
        sourceMindSessionId: input.sourceMindSessionId,
        actor: "mind",
        method: "project.git.status",
        nowMs: this.now(),
      });
      if (git.branch !== undefined) {
        branch = git.branch;
      }
      dirty = git.dirty;
      changedFilesCount = git.entries.length;
    } catch (err) {
      if (isKotoTransportError(err) && err.kotoError.code === "forbidden") {
        this.audit.append({
          eventType: "source_read.denied",
          outcome: "denied",
          machineId: input.machine.machineId,
          projectId: input.project.projectId,
          ...(input.session !== undefined ? { sessionId: input.session.sessionId } : {}),
          sourceMindSessionId: input.sourceMindSessionId,
          actor: "mind",
          method: "project.git.status",
          reason: "machine_denied_source_read",
          nowMs: this.now(),
        });
      }
      // Best-effort live git inspection; fallback to indexed metadata
      if (input.session !== undefined) {
        const diff = this.store.getSessionDiffSummary({
          sessionId: input.session.sessionId,
          machineId: input.machine.machineId,
        }).summary;
        if (diff !== undefined) {
          dirty = diff.files.length > 0;
          changedFilesCount = diff.files.length;
          branch = diff.branch ?? branch;
        }
      }
    }

    const effectiveWorktreeId = input.worktreeId ?? input.session?.worktreeId;
    const target: DispatchProposalWorkspace["target"] =
      input.createWorktree !== undefined
        ? "new_worktree"
        : effectiveWorktreeId !== undefined
          ? "existing_worktree"
          : "main";

    return {
      target,
      ...(branch !== undefined ? { branch } : {}),
      ...(dirty !== undefined ? { dirty } : {}),
      ...(changedFilesCount !== undefined ? { changedFilesCount } : {}),
      ...(effectiveWorktreeId !== undefined ? { worktreeId: effectiveWorktreeId } : {}),
      ...(input.createWorktree !== undefined ? { createWorktree: input.createWorktree } : {}),
      ...(input.useMainWorkspace !== undefined ? { useMainWorkspace: input.useMainWorkspace } : {}),
    };
  }

  private createPendingProposal(input: {
    readonly action: DispatchProposalAction;
    readonly sourceMindSessionId: string;
    readonly sourceMindTurnId?: string;
    readonly machine: MachineState;
    readonly project: Project;
    readonly targetSessionId?: string;
    readonly turnId?: string;
    readonly sourceSessionId?: string;
    readonly sourceMachineId?: string;
    readonly targetHarnessId?: HarnessId;
    readonly autoStartTurn?: boolean;
    readonly title?: string;
    readonly prompt: string;
    readonly workspace: DispatchProposalWorkspace;
    readonly requestedRuntimeMode: RuntimeMode;
    readonly requestedInteractionMode: InteractionMode;
    readonly mindMaxRuntimeMode: RuntimeMode;
    readonly effectiveAuthorizationLevel: AuthorizationLevel;
    readonly model?: string;
    readonly thinkingLevel?: string;
    readonly reason: string;
  }): MindWriteDispatchResponse {
    const nowMs = this.now();
    const expiresAtMs = nowMs + this.ttlMs;
    const nowIso = new Date(nowMs).toISOString();
    const expiresAtIso = new Date(expiresAtMs).toISOString();
    const ttlSeconds = Math.max(1, Math.round(this.ttlMs / 1_000));

    const proposal = dispatchProposalSchema.parse({
      proposalId: `prop_${randomUUID().replaceAll("-", "")}`,
      status: "pending",
      action: input.action,
      sourceMindSessionId: input.sourceMindSessionId,
      ...(input.sourceMindTurnId !== undefined ? { sourceMindTurnId: input.sourceMindTurnId } : {}),
      targetMachineId: input.machine.machineId,
      targetMachineName: input.machine.name,
      targetProjectId: input.project.projectId,
      targetProjectName: input.project.name,
      ...(input.targetSessionId !== undefined ? { targetSessionId: input.targetSessionId } : {}),
      ...(input.turnId !== undefined ? { turnId: input.turnId } : {}),
      ...(input.sourceSessionId !== undefined ? { sourceSessionId: input.sourceSessionId } : {}),
      ...(input.sourceMachineId !== undefined ? { sourceMachineId: input.sourceMachineId } : {}),
      ...(input.targetHarnessId !== undefined ? { targetHarnessId: input.targetHarnessId } : {}),
      ...(input.autoStartTurn !== undefined ? { autoStartTurn: input.autoStartTurn } : {}),
      ...(input.title !== undefined ? { title: input.title } : {}),
      prompt: input.prompt,
      workspace: input.workspace,
      requestedRuntimeMode: input.requestedRuntimeMode,
      requestedInteractionMode: input.requestedInteractionMode,
      mindMaxRuntimeMode: input.mindMaxRuntimeMode,
      ...(input.model !== undefined ? { model: input.model } : {}),
      ...(input.thinkingLevel !== undefined ? { thinkingLevel: input.thinkingLevel } : {}),
      reason: input.reason,
      ttlSeconds: ttlSeconds || DISPATCH_PROPOSAL_DEFAULT_TTL_SECONDS,
      createdAt: nowIso,
      expiresAt: expiresAtIso,
      updatedAt: nowIso,
    });

    const created = this.store.createDispatchProposal(proposal, expiresAtMs, nowMs);
    this.onBroadcastEvent(created.event);

    this.audit.append({
      eventType: "dispatch.proposal.created",
      outcome: "pending_approval",
      machineId: proposal.targetMachineId,
      projectId: proposal.targetProjectId,
      ...(proposal.targetSessionId !== undefined ? { sessionId: proposal.targetSessionId } : {}),
      proposalId: proposal.proposalId,
      sourceMindSessionId: proposal.sourceMindSessionId,
      actor: "mind",
      action: proposal.action,
      requestedRuntimeMode: proposal.requestedRuntimeMode,
      effectiveAuthorizationLevel: input.effectiveAuthorizationLevel,
      localCeiling: input.machine.localCeiling,
      reason: input.reason,
      nowMs,
    });

    return {
      status: "pending_approval",
      proposalId: created.proposal.proposalId,
      expiresAt: created.proposal.expiresAt,
      proposal: created.proposal,
    };
  }

  private async dispatchCreateSession(input: {
    readonly machineId: string;
    readonly projectId: string;
    readonly harnessId?: HarnessId;
    readonly title?: string;
    readonly prompt: string;
    readonly runtimeMode: RuntimeMode;
    readonly interactionMode: InteractionMode;
    readonly model?: string;
    readonly thinkingLevel?: string;
    readonly workspace: DispatchProposalWorkspace;
    readonly mindDispatch: MindDispatchMetadata;
    readonly clientActionId: string;
  }) {
    const rpcParams: JsonObject = {
      projectId: input.projectId,
      ...(input.harnessId !== undefined ? { harnessId: input.harnessId } : {}),
      ...(input.title !== undefined ? { title: input.title } : {}),
      prompt: input.prompt,
      runtimeMode: input.runtimeMode,
      interactionMode: input.interactionMode,
      ...(input.model !== undefined ? { model: input.model } : {}),
      ...(input.thinkingLevel !== undefined ? { thinkingLevel: input.thinkingLevel } : {}),
      origin: "mind",
      sourceMindSessionId: input.mindDispatch.sourceMindSessionId,
      ...(input.mindDispatch.sourceDispatchProposalId !== undefined
        ? { sourceDispatchProposalId: input.mindDispatch.sourceDispatchProposalId }
        : {}),
      mindDispatch: input.mindDispatch as unknown as JsonObject,
      ...(input.workspace.worktreeId !== undefined
        ? { worktreeId: input.workspace.worktreeId }
        : {}),
      ...(input.workspace.createWorktree !== undefined
        ? { createWorktree: input.workspace.createWorktree as unknown as JsonObject }
        : {}),
    };

    const raw = await this.proxyRouter.forwardRpc({
      store: this.store,
      machineId: input.machineId,
      method: "session.create",
      params: rpcParams,
      clientActionId: input.clientActionId,
    });
    const parsed = sessionCreateResultSchema.parse(raw);
    this.store.upsertSession(parsed.session, this.now());
    return parsed;
  }

  private async dispatchContinueSession(input: {
    readonly machineId: string;
    readonly sessionId: string;
    readonly prompt: string;
    readonly runtimeMode: RuntimeMode;
    readonly interactionMode: InteractionMode;
    readonly model?: string;
    readonly thinkingLevel?: string;
    readonly mindDispatch: MindDispatchMetadata;
    readonly clientActionId: string;
  }) {
    const rpcParams: JsonObject = {
      sessionId: input.sessionId,
      prompt: input.prompt,
      runtimeMode: input.runtimeMode,
      interactionMode: input.interactionMode,
      ...(input.model !== undefined ? { model: input.model } : {}),
      ...(input.thinkingLevel !== undefined ? { thinkingLevel: input.thinkingLevel } : {}),
      mindDispatch: input.mindDispatch as unknown as JsonObject,
    };

    const raw = await this.proxyRouter.forwardRpc({
      store: this.store,
      machineId: input.machineId,
      method: "session.prompt",
      params: rpcParams,
      clientActionId: input.clientActionId,
    });
    return sessionPromptResultSchema.parse(raw);
  }

  private async dispatchInterruptSession(input: {
    readonly machineId: string;
    readonly sessionId: string;
    readonly turnId?: string;
    readonly mindDispatch: MindDispatchMetadata;
    readonly clientActionId: string;
  }) {
    const rpcParams: JsonObject = {
      sessionId: input.sessionId,
      ...(input.turnId !== undefined ? { turnId: input.turnId } : {}),
      mindDispatch: input.mindDispatch as unknown as JsonObject,
    };

    const raw = await this.proxyRouter.forwardRpc({
      store: this.store,
      machineId: input.machineId,
      method: "session.cancel",
      params: rpcParams,
      clientActionId: input.clientActionId,
    });
    return sessionCancelResultSchema.parse(raw);
  }

  private makeAlreadyResolvedError(proposal: DispatchProposal): KotoTransportError {
    return new KotoTransportError(
      createKotoError(
        "already_resolved",
        `Dispatch Proposal "${proposal.proposalId}" is already ${proposal.status}`,
        false,
        {
          proposalId: proposal.proposalId,
          currentStatus: proposal.status,
          ...(proposal.resolvedAt !== undefined ? { resolvedAt: proposal.resolvedAt } : {}),
          ...(proposal.resolvedByDeviceId !== undefined
            ? { resolvedByDeviceId: proposal.resolvedByDeviceId }
            : {}),
          ...(proposal.resolvedByClientActionId !== undefined
            ? { resolvedByClientActionId: proposal.resolvedByClientActionId }
            : {}),
        },
      ),
    );
  }
}
