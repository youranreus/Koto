import { randomUUID } from "node:crypto";
import {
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
  type Project,
  type ProjectPolicyUpdateParams,
  type ProjectPolicyUpdateResult,
  type ProjectUpdateResult,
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

export interface EffectiveHubTargetPolicy {
  readonly localCeiling: AuthorizationLevel;
  readonly effectiveAuthorizationLevel: AuthorizationLevel;
  readonly effectiveMindMaxRuntimeMode: RuntimeMode;
  readonly allowMainWorkspaceDispatch: boolean;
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
}

export interface MindInterruptSessionWriteInput {
  readonly sessionId: string;
  readonly machineId?: string;
  readonly turnId?: string;
  readonly reason?: string;
  readonly sourceMindSessionId: string;
  readonly sourceMindTurnId?: string;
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
  readonly onBroadcastEvent: (frame: EventFrame, machineId?: string) => void;
}

export class DispatchEngine {
  private readonly store: HubStore;
  private readonly proxyRouter: MachineProxyRouter;
  private readonly handoffOrchestrator: CrossMachineHandoffOrchestrator;
  private readonly audit: HubAppendOnlyAuditLogger;
  private readonly now: () => number;
  private readonly ttlMs: number;
  private readonly ttlSweepIntervalMs: number;
  private readonly onBroadcastEvent: (frame: EventFrame, machineId?: string) => void;
  private sweepTimer: ReturnType<typeof setInterval> | null = null;

  constructor(options: DispatchEngineOptions) {
    this.store = options.store;
    this.proxyRouter = options.proxyRouter;
    this.handoffOrchestrator = options.handoffOrchestrator;
    this.audit = options.audit;
    this.now = options.now;
    this.ttlMs = options.ttlMs ?? DISPATCH_PROPOSAL_DEFAULT_TTL_MS;
    this.ttlSweepIntervalMs = options.ttlSweepIntervalMs ?? DEFAULT_TTL_SWEEP_INTERVAL_MS;
    this.onBroadcastEvent = options.onBroadcastEvent;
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

  computeEffectivePolicy(machine: MachineState, project?: Project): EffectiveHubTargetPolicy {
    const effectiveAuthorizationLevel = minAuthorizationLevel(
      machine.localCeiling,
      machine.effectiveAuthorizationLevel,
      project?.authorizationLevel,
    );
    const effectiveMindMaxRuntimeMode = minRuntimeMode(
      machine.maxRuntimeMode,
      machine.mindMaxRuntimeMode,
      machine.effectiveMindMaxRuntimeMode,
      project?.maxRuntimeMode,
      project?.mindMaxRuntimeMode,
    );

    return {
      localCeiling: machine.localCeiling,
      effectiveAuthorizationLevel,
      effectiveMindMaxRuntimeMode,
      allowMainWorkspaceDispatch: project?.allowMainWorkspaceDispatch === true,
    };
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

    const requestedRuntimeMode =
      input.runtimeMode ?? minRuntimeMode("approval-required", policy.effectiveMindMaxRuntimeMode);
    const requestedInteractionMode: InteractionMode = input.interactionMode ?? "default";
    const workspace = await this.buildWorkspaceSummary({
      machine,
      project,
      sourceMindSessionId: input.sourceMindSessionId,
      ...(input.worktreeId !== undefined ? { worktreeId: input.worktreeId } : {}),
      ...(input.createWorktree !== undefined ? { createWorktree: input.createWorktree } : {}),
      ...(input.useMainWorkspace !== undefined ? { useMainWorkspace: input.useMainWorkspace } : {}),
    });

    // ADR-0005 safety: auto-dispatch guardrails land in #53; until then both
    // approve-required and auto-dispatch safely create an explicit Dispatch Proposal.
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
      reason:
        policy.effectiveAuthorizationLevel === "auto-dispatch"
          ? "auto_dispatch_deferred_to_approval"
          : "approve_required_policy",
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

    const requestedRuntimeMode =
      input.runtimeMode ?? minRuntimeMode(session.runtimeMode, policy.effectiveMindMaxRuntimeMode);
    const requestedInteractionMode: InteractionMode =
      input.interactionMode ?? session.interactionMode;
    const workspace = await this.buildWorkspaceSummary({
      machine,
      project,
      session,
      sourceMindSessionId: input.sourceMindSessionId,
    });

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
      reason:
        policy.effectiveAuthorizationLevel === "auto-dispatch"
          ? "auto_dispatch_deferred_to_approval"
          : "approve_required_policy",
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

    const requestedRuntimeMode =
      input.runtimeMode ?? minRuntimeMode("approval-required", policy.effectiveMindMaxRuntimeMode);
    const requestedInteractionMode: InteractionMode = input.interactionMode ?? "default";
    const promptNote = input.note ?? input.prompt ?? "";
    const workspace = await this.buildWorkspaceSummary({
      machine: targetMachine,
      project: targetProject,
      sourceMindSessionId: input.sourceMindSessionId,
      ...(input.worktreeId !== undefined ? { worktreeId: input.worktreeId } : {}),
      ...(input.createWorktree !== undefined ? { createWorktree: input.createWorktree } : {}),
      ...(input.useMainWorkspace !== undefined ? { useMainWorkspace: input.useMainWorkspace } : {}),
    });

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
      reason:
        policy.effectiveAuthorizationLevel === "auto-dispatch"
          ? "auto_dispatch_deferred_to_approval"
          : "approve_required_policy",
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
      requestedInteractionMode: session.interactionMode,
      mindMaxRuntimeMode: policy.effectiveMindMaxRuntimeMode,
      effectiveAuthorizationLevel: policy.effectiveAuthorizationLevel,
      reason:
        policy.effectiveAuthorizationLevel === "auto-dispatch"
          ? "auto_dispatch_deferred_to_approval"
          : "approve_required_policy",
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

    const machine = this.store.getMachine(current.targetMachineId);
    const project = this.store.getProject(current.targetProjectId);

    const editedPrompt = params.prompt !== undefined ? params.prompt : current.prompt;
    let approvedRuntimeMode = params.runtimeMode ?? current.requestedRuntimeMode;
    const approvedInteractionMode = params.interactionMode ?? current.requestedInteractionMode;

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
        livePolicy.effectiveAuthorizationLevel === "context-only" ||
        livePolicy.effectiveAuthorizationLevel === "read-only"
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
          effectiveAuthorizationLevel: livePolicy.effectiveAuthorizationLevel,
          localCeiling: livePolicy.localCeiling,
          reason: `policy_tightened_to_${livePolicy.effectiveAuthorizationLevel}`,
          nowMs,
        });
        throw new KotoTransportError(
          createKotoError(
            "forbidden",
            `Cannot approve Dispatch Proposal: target Machine/Project policy is now "${livePolicy.effectiveAuthorizationLevel}"`,
            false,
            {
              proposalId: current.proposalId,
              effectiveAuthorizationLevel: livePolicy.effectiveAuthorizationLevel,
              localCeiling: livePolicy.localCeiling,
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
  // Private helpers
  // ---------------------------------------------------------------------------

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

  private assertOnlineAndPolicyForMindWrite(input: {
    readonly action: DispatchProposalAction;
    readonly machine: MachineState;
    readonly project: Project;
    readonly sessionId?: string;
    readonly sourceMindSessionId: string;
    readonly requestedRuntimeMode?: RuntimeMode;
  }): EffectiveHubTargetPolicy {
    const nowMs = this.now();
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

    // 2. Policy gate: context-only and read-only deny all cross-machine writes immediately
    if (
      policy.effectiveAuthorizationLevel === "context-only" ||
      policy.effectiveAuthorizationLevel === "read-only"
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
        effectiveAuthorizationLevel: policy.effectiveAuthorizationLevel,
        localCeiling: policy.localCeiling,
        reason: `policy_${policy.effectiveAuthorizationLevel}`,
        nowMs,
      });
      throw new KotoTransportError(
        createKotoError(
          "forbidden",
          `Mind write "${input.action}" denied: target Machine/Project effective policy is "${policy.effectiveAuthorizationLevel}" (localCeiling="${policy.localCeiling}")`,
          false,
          {
            machineId: input.machine.machineId,
            projectId: input.project.projectId,
            effectiveAuthorizationLevel: policy.effectiveAuthorizationLevel,
            localCeiling: policy.localCeiling,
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
