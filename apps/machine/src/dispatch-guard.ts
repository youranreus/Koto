import {
  type AuthorizationLevel,
  isAuthorizationLevelAtMost,
  isRuntimeModeAtMost,
  type JsonObject,
  type MindDispatchMetadata,
  minAuthorizationLevel,
  minRuntimeMode,
  type Project,
  type RuntimeMode,
  type SessionOrigin,
} from "@koto/protocol";
import { createKotoError, KotoTransportError } from "@koto/transport";
import type { AppendOnlyAuditLogger } from "./audit-logger.ts";
import type { MachineConfig } from "./config.ts";
import type { MachineStore } from "./store.ts";

export interface EffectiveMachinePolicy {
  readonly localCeiling: AuthorizationLevel;
  readonly effectiveAuthorizationLevel: AuthorizationLevel;
  readonly maxRuntimeMode: RuntimeMode;
  readonly mindMaxRuntimeMode: RuntimeMode;
  readonly effectiveMindMaxRuntimeMode: RuntimeMode;
}

export interface EffectiveProjectPolicy extends EffectiveMachinePolicy {
  readonly projectId: string;
  readonly projectAuthorizationLevel?: AuthorizationLevel;
  readonly projectMindMaxRuntimeMode?: RuntimeMode;
  readonly projectMaxRuntimeMode?: RuntimeMode;
  readonly allowMainWorkspaceDispatch: boolean;
}

export interface MindWriteCheckInput {
  readonly method: string;
  readonly action: string;
  readonly projectId?: string;
  readonly sessionId?: string;
  readonly origin?: SessionOrigin;
  readonly sourceMindSessionId?: string;
  readonly sourceDispatchProposalId?: string;
  readonly mindDispatch?: MindDispatchMetadata;
  readonly requestedRuntimeMode?: RuntimeMode;
  readonly clientActionId?: string;
  readonly isLocal: boolean;
}

export interface MachineDispatchGuardOptions {
  readonly getMachineId: () => string;
  readonly getConfig: () => MachineConfig;
  readonly getStore: () => MachineStore;
  readonly audit: AppendOnlyAuditLogger;
}

/**
 * Independent local final authority for Mind cross-machine authorization,
 * `localCeiling` / `mindMaxRuntimeMode` hard caps, Project tighten-only inheritance,
 * RuntimeRequest proxy-approval red-line blocking, and remote PTY auditing (ADR-0005).
 */
export class MachineDispatchGuard {
  private readonly getMachineId: () => string;
  private readonly getConfig: () => MachineConfig;
  private readonly getStore: () => MachineStore;
  private readonly audit: AppendOnlyAuditLogger;

  constructor(options: MachineDispatchGuardOptions) {
    this.getMachineId = options.getMachineId;
    this.getConfig = options.getConfig;
    this.getStore = options.getStore;
    this.audit = options.audit;
  }

  getEffectiveMachinePolicy(): EffectiveMachinePolicy {
    const config = this.getConfig();
    const stored = this.getStore().getEffectiveMachinePolicy();

    const effectiveAuthorizationLevel = minAuthorizationLevel(
      config.localCeiling,
      stored.authorizationLevel,
    );
    const effectiveMindMaxRuntimeMode = minRuntimeMode(
      config.maxRuntimeMode,
      config.mindMaxRuntimeMode,
      stored.mindMaxRuntimeMode,
    );

    return {
      localCeiling: config.localCeiling,
      effectiveAuthorizationLevel,
      maxRuntimeMode: config.maxRuntimeMode,
      mindMaxRuntimeMode: config.mindMaxRuntimeMode,
      effectiveMindMaxRuntimeMode,
    };
  }

  getEffectiveProjectPolicy(project: Project): EffectiveProjectPolicy {
    const machinePolicy = this.getEffectiveMachinePolicy();
    const effectiveAuthorizationLevel = minAuthorizationLevel(
      machinePolicy.effectiveAuthorizationLevel,
      project.authorizationLevel,
    );
    const effectiveMindMaxRuntimeMode = minRuntimeMode(
      machinePolicy.effectiveMindMaxRuntimeMode,
      project.maxRuntimeMode,
      project.mindMaxRuntimeMode,
    );

    return {
      ...machinePolicy,
      projectId: project.projectId,
      effectiveAuthorizationLevel,
      effectiveMindMaxRuntimeMode,
      ...(project.authorizationLevel !== undefined
        ? { projectAuthorizationLevel: project.authorizationLevel }
        : {}),
      ...(project.mindMaxRuntimeMode !== undefined
        ? { projectMindMaxRuntimeMode: project.mindMaxRuntimeMode }
        : {}),
      ...(project.maxRuntimeMode !== undefined
        ? { projectMaxRuntimeMode: project.maxRuntimeMode }
        : {}),
      allowMainWorkspaceDispatch: project.allowMainWorkspaceDispatch === true,
    };
  }

  assertMachinePolicyTightenAllowed(input: {
    readonly rawParams: Record<string, unknown>;
    readonly authorizationLevel?: AuthorizationLevel;
    readonly mindMaxRuntimeMode?: RuntimeMode;
    readonly clientActionId?: string;
  }): void {
    const config = this.getConfig();
    const machineId = this.getMachineId();

    const forbiddenKeys = ["localCeiling", "maxRuntimeMode", "allowRemoteTerminal", "loopbackPort"];
    for (const key of forbiddenKeys) {
      if (Object.hasOwn(input.rawParams, key) && input.rawParams[key] !== undefined) {
        this.audit.append({
          eventType: "policy.denied",
          outcome: "denied",
          machineId,
          method: "machine.policy.update",
          localCeiling: config.localCeiling,
          ...(input.clientActionId !== undefined ? { clientActionId: input.clientActionId } : {}),
          reason: `protected_field_${key}`,
          details: { field: key },
        });
        throw new KotoTransportError(
          createKotoError(
            "forbidden",
            `Protected machine config field "${key}" cannot be modified via policy RPC; edit local config.json directly`,
            false,
            { field: key },
          ),
        );
      }
    }

    if (
      input.authorizationLevel !== undefined &&
      !isAuthorizationLevelAtMost(input.authorizationLevel, config.localCeiling)
    ) {
      this.audit.append({
        eventType: "policy.denied",
        outcome: "denied",
        machineId,
        method: "machine.policy.update",
        localCeiling: config.localCeiling,
        effectiveAuthorizationLevel: this.getEffectiveMachinePolicy().effectiveAuthorizationLevel,
        ...(input.clientActionId !== undefined ? { clientActionId: input.clientActionId } : {}),
        reason: "exceeds_local_ceiling",
        details: {
          requestedAuthorizationLevel: input.authorizationLevel,
          localCeiling: config.localCeiling,
        },
      });
      throw new KotoTransportError(
        createKotoError(
          "forbidden",
          `Machine authorizationLevel "${input.authorizationLevel}" cannot loosen beyond localCeiling "${config.localCeiling}"`,
          false,
          {
            requestedAuthorizationLevel: input.authorizationLevel,
            localCeiling: config.localCeiling,
          },
        ),
      );
    }

    const hardMindMax = minRuntimeMode(config.maxRuntimeMode, config.mindMaxRuntimeMode);
    if (
      input.mindMaxRuntimeMode !== undefined &&
      !isRuntimeModeAtMost(input.mindMaxRuntimeMode, hardMindMax)
    ) {
      this.audit.append({
        eventType: "policy.denied",
        outcome: "denied",
        machineId,
        method: "machine.policy.update",
        localCeiling: config.localCeiling,
        requestedRuntimeMode: input.mindMaxRuntimeMode,
        ...(input.clientActionId !== undefined ? { clientActionId: input.clientActionId } : {}),
        reason: "exceeds_mind_max_runtime_mode",
        details: {
          requestedMindMaxRuntimeMode: input.mindMaxRuntimeMode,
          machineMindMaxRuntimeMode: hardMindMax,
        },
      });
      throw new KotoTransportError(
        createKotoError(
          "forbidden",
          `Machine mindMaxRuntimeMode "${input.mindMaxRuntimeMode}" cannot loosen beyond local ceiling "${hardMindMax}"`,
          false,
          {
            requestedMindMaxRuntimeMode: input.mindMaxRuntimeMode,
            machineMindMaxRuntimeMode: hardMindMax,
          },
        ),
      );
    }
  }

  assertProjectPolicyTightenAllowed(input: {
    readonly rawParams?: Record<string, unknown>;
    readonly projectId?: string;
    readonly existingProject?: Project;
    readonly authorizationLevel?: AuthorizationLevel;
    readonly maxRuntimeMode?: RuntimeMode;
    readonly mindMaxRuntimeMode?: RuntimeMode;
    readonly method: string;
    readonly clientActionId?: string;
  }): void {
    const config = this.getConfig();
    const machineId = this.getMachineId();
    const machinePolicy = this.getEffectiveMachinePolicy();

    if (input.rawParams !== undefined) {
      for (const key of ["localCeiling", "allowRemoteTerminal"]) {
        if (Object.hasOwn(input.rawParams, key) && input.rawParams[key] !== undefined) {
          this.audit.append({
            eventType: "policy.denied",
            outcome: "denied",
            machineId,
            ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
            method: input.method,
            localCeiling: config.localCeiling,
            ...(input.clientActionId !== undefined ? { clientActionId: input.clientActionId } : {}),
            reason: `protected_field_${key}`,
            details: { field: key },
          });
          throw new KotoTransportError(
            createKotoError(
              "forbidden",
              `Protected config field "${key}" cannot be modified via ${input.method}`,
              false,
              { field: key },
            ),
          );
        }
      }
    }

    if (
      input.authorizationLevel !== undefined &&
      !isAuthorizationLevelAtMost(
        input.authorizationLevel,
        machinePolicy.effectiveAuthorizationLevel,
      )
    ) {
      this.audit.append({
        eventType: "policy.denied",
        outcome: "denied",
        machineId,
        ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
        method: input.method,
        localCeiling: config.localCeiling,
        effectiveAuthorizationLevel: machinePolicy.effectiveAuthorizationLevel,
        ...(input.clientActionId !== undefined ? { clientActionId: input.clientActionId } : {}),
        reason: "project_exceeds_machine_authorization_ceiling",
        details: {
          requestedAuthorizationLevel: input.authorizationLevel,
          machineEffectiveAuthorizationLevel: machinePolicy.effectiveAuthorizationLevel,
          localCeiling: config.localCeiling,
        },
      });
      throw new KotoTransportError(
        createKotoError(
          "forbidden",
          `Project authorizationLevel "${input.authorizationLevel}" cannot loosen beyond machine effective ceiling "${machinePolicy.effectiveAuthorizationLevel}" (localCeiling="${config.localCeiling}")`,
          false,
          {
            requestedAuthorizationLevel: input.authorizationLevel,
            machineEffectiveAuthorizationLevel: machinePolicy.effectiveAuthorizationLevel,
            localCeiling: config.localCeiling,
          },
        ),
      );
    }

    if (
      input.maxRuntimeMode !== undefined &&
      !isRuntimeModeAtMost(input.maxRuntimeMode, config.maxRuntimeMode)
    ) {
      this.audit.append({
        eventType: "policy.denied",
        outcome: "denied",
        machineId,
        ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
        method: input.method,
        localCeiling: config.localCeiling,
        requestedRuntimeMode: input.maxRuntimeMode,
        ...(input.clientActionId !== undefined ? { clientActionId: input.clientActionId } : {}),
        reason: "project_exceeds_max_runtime_mode",
        details: {
          requestedMaxRuntimeMode: input.maxRuntimeMode,
          machineMaxRuntimeMode: config.maxRuntimeMode,
        },
      });
      throw new KotoTransportError(
        createKotoError(
          "forbidden",
          `Project maxRuntimeMode "${input.maxRuntimeMode}" cannot loosen beyond machine maxRuntimeMode "${config.maxRuntimeMode}"`,
          false,
          {
            requested: input.maxRuntimeMode,
            machineMaxRuntimeMode: config.maxRuntimeMode,
          },
        ),
      );
    }

    const effectiveProjectMaxRuntime = minRuntimeMode(
      config.maxRuntimeMode,
      input.maxRuntimeMode ?? input.existingProject?.maxRuntimeMode,
    );
    const hardMindCeiling = minRuntimeMode(
      machinePolicy.effectiveMindMaxRuntimeMode,
      effectiveProjectMaxRuntime,
    );

    if (
      input.mindMaxRuntimeMode !== undefined &&
      !isRuntimeModeAtMost(input.mindMaxRuntimeMode, hardMindCeiling)
    ) {
      this.audit.append({
        eventType: "policy.denied",
        outcome: "denied",
        machineId,
        ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
        method: input.method,
        localCeiling: config.localCeiling,
        requestedRuntimeMode: input.mindMaxRuntimeMode,
        ...(input.clientActionId !== undefined ? { clientActionId: input.clientActionId } : {}),
        reason: "project_exceeds_mind_max_runtime_mode",
        details: {
          requestedMindMaxRuntimeMode: input.mindMaxRuntimeMode,
          hardMindCeiling,
        },
      });
      throw new KotoTransportError(
        createKotoError(
          "forbidden",
          `Project mindMaxRuntimeMode "${input.mindMaxRuntimeMode}" cannot loosen beyond ceiling "${hardMindCeiling}"`,
          false,
          {
            requestedMindMaxRuntimeMode: input.mindMaxRuntimeMode,
            hardMindCeiling,
          },
        ),
      );
    }
  }

  isMindWriteRequest(input: MindWriteCheckInput): boolean {
    return (
      input.mindDispatch !== undefined ||
      input.origin === "mind" ||
      input.sourceMindSessionId !== undefined ||
      input.sourceDispatchProposalId !== undefined
    );
  }

  /**
   * Independently verifies every inbound Mind cross-machine write request against
   * this Machine's local `localCeiling`, `mindMaxRuntimeMode`, and Project tighten-only policy.
   * Never trusts Hub claims when they violate local ceilings (ADR-0005).
   */
  assertMindWriteAllowed(input: MindWriteCheckInput): void {
    if (!this.isMindWriteRequest(input)) {
      return;
    }

    const machineId = this.getMachineId();
    const store = this.getStore();
    const project = input.projectId !== undefined ? store.getProject(input.projectId) : undefined;
    const policy =
      project !== undefined
        ? this.getEffectiveProjectPolicy(project)
        : this.getEffectiveMachinePolicy();

    const sourceMindSessionId =
      input.mindDispatch?.sourceMindSessionId ?? input.sourceMindSessionId;
    const proposalId =
      input.mindDispatch?.sourceDispatchProposalId ?? input.sourceDispatchProposalId;

    const deny = (reason: string, message: string, details?: JsonObject): never => {
      this.audit.append({
        eventType: "dispatch.denied",
        outcome: "denied",
        machineId,
        ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
        ...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {}),
        ...(proposalId !== undefined ? { proposalId } : {}),
        ...(sourceMindSessionId !== undefined ? { sourceMindSessionId } : {}),
        actor: "mind",
        ...(input.clientActionId !== undefined ? { clientActionId: input.clientActionId } : {}),
        method: input.method,
        action: input.action,
        ...(input.requestedRuntimeMode !== undefined
          ? { requestedRuntimeMode: input.requestedRuntimeMode }
          : {}),
        effectiveAuthorizationLevel: policy.effectiveAuthorizationLevel,
        localCeiling: policy.localCeiling,
        reason,
        ...(details !== undefined ? { details } : {}),
      });
      throw new KotoTransportError(
        createKotoError("forbidden", message, false, {
          reason,
          localCeiling: policy.localCeiling,
          effectiveAuthorizationLevel: policy.effectiveAuthorizationLevel,
          effectiveMindMaxRuntimeMode: policy.effectiveMindMaxRuntimeMode,
          ...(details ?? {}),
        }),
      );
    };

    // 1. Hard localCeiling / effective authorization level check
    if (
      policy.effectiveAuthorizationLevel === "context-only" ||
      policy.effectiveAuthorizationLevel === "read-only"
    ) {
      deny(
        `local_ceiling_${policy.effectiveAuthorizationLevel}`,
        `Mind cross-machine write "${input.action}" is denied: Machine/Project effective policy is "${policy.effectiveAuthorizationLevel}" (localCeiling="${policy.localCeiling}")`,
      );
    }

    // 2. Under approve-required, reject any unapproved / auto_dispatch attempt
    if (policy.effectiveAuthorizationLevel === "approve-required") {
      const dispatch = input.mindDispatch;
      if (dispatch === undefined) {
        deny(
          "missing_dispatch_approval",
          `Mind cross-machine write "${input.action}" requires explicit approved Dispatch Proposal under policy "approve-required"`,
        );
        return;
      }
      if (dispatch.mode !== "approved_proposal") {
        deny(
          "auto_dispatch_blocked_by_ceiling",
          `Unapproved "${dispatch.mode}" dispatch denied: Machine/Project policy is "approve-required"`,
          { requestedMode: dispatch.mode },
        );
        return;
      }
      if (
        !dispatch.sourceDispatchProposalId ||
        !dispatch.approvedByDeviceId ||
        !dispatch.approvedAt
      ) {
        deny(
          "incomplete_dispatch_approval_attestation",
          `Approved Dispatch Proposal metadata is incomplete for "${input.action}" under policy "approve-required"`,
        );
        return;
      }
    }

    // 3. Hard mindMaxRuntimeMode privilege escalation check
    if (
      input.requestedRuntimeMode !== undefined &&
      !isRuntimeModeAtMost(input.requestedRuntimeMode, policy.effectiveMindMaxRuntimeMode)
    ) {
      deny(
        "mind_max_runtime_mode_exceeded",
        `Mind requested runtimeMode "${input.requestedRuntimeMode}" exceeds hard mindMaxRuntimeMode ceiling "${policy.effectiveMindMaxRuntimeMode}"`,
        {
          requestedRuntimeMode: input.requestedRuntimeMode,
          effectiveMindMaxRuntimeMode: policy.effectiveMindMaxRuntimeMode,
        },
      );
    }
  }

  recordMindWriteExecuted(input: {
    readonly method: string;
    readonly action: string;
    readonly projectId?: string;
    readonly sessionId?: string;
    readonly sourceMindSessionId?: string;
    readonly sourceDispatchProposalId?: string;
    readonly requestedRuntimeMode?: RuntimeMode;
    readonly clientActionId?: string;
    readonly deviceId?: string;
  }): void {
    const machineId = this.getMachineId();
    const store = this.getStore();
    const project = input.projectId !== undefined ? store.getProject(input.projectId) : undefined;
    const policy =
      project !== undefined
        ? this.getEffectiveProjectPolicy(project)
        : this.getEffectiveMachinePolicy();

    this.audit.append({
      eventType: "dispatch.executed",
      outcome: "allowed",
      machineId,
      ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
      ...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {}),
      ...(input.sourceDispatchProposalId !== undefined
        ? { proposalId: input.sourceDispatchProposalId }
        : {}),
      ...(input.sourceMindSessionId !== undefined
        ? { sourceMindSessionId: input.sourceMindSessionId }
        : {}),
      actor: "mind",
      ...(input.deviceId !== undefined ? { deviceId: input.deviceId } : {}),
      ...(input.clientActionId !== undefined ? { clientActionId: input.clientActionId } : {}),
      method: input.method,
      action: input.action,
      ...(input.requestedRuntimeMode !== undefined
        ? { requestedRuntimeMode: input.requestedRuntimeMode }
        : {}),
      effectiveAuthorizationLevel: policy.effectiveAuthorizationLevel,
      localCeiling: policy.localCeiling,
    });
  }

  /**
   * Two-layer permission decoupling red line (ADR-0005):
   * Mind is NEVER permitted to proxy-approve or respond to Harness Runtime Requests.
   */
  assertRuntimeRequestNotFromMind(
    rawParams: Record<string, unknown>,
    clientActionId?: string,
  ): void {
    const isMind =
      rawParams.actor === "mind" ||
      rawParams.origin === "mind" ||
      rawParams.mindDispatch !== undefined ||
      rawParams.sourceMindSessionId !== undefined;

    if (!isMind) {
      return;
    }

    const config = this.getConfig();
    const sessionId = typeof rawParams.sessionId === "string" ? rawParams.sessionId : undefined;
    const requestId = typeof rawParams.requestId === "string" ? rawParams.requestId : undefined;
    const mindDispatch =
      typeof rawParams.mindDispatch === "object" && rawParams.mindDispatch !== null
        ? (rawParams.mindDispatch as Record<string, unknown>)
        : undefined;
    const sourceMindSessionId =
      typeof mindDispatch?.sourceMindSessionId === "string"
        ? mindDispatch.sourceMindSessionId
        : typeof rawParams.sourceMindSessionId === "string"
          ? rawParams.sourceMindSessionId
          : undefined;

    this.audit.append({
      eventType: "runtime_request.proxy_denied",
      outcome: "denied",
      machineId: this.getMachineId(),
      ...(sessionId !== undefined ? { sessionId } : {}),
      ...(sourceMindSessionId !== undefined ? { sourceMindSessionId } : {}),
      actor: "mind",
      ...(clientActionId !== undefined ? { clientActionId } : {}),
      method: "session.runtime_request.respond",
      localCeiling: config.localCeiling,
      reason: "mind_runtime_request_proxy_forbidden",
      ...(requestId !== undefined ? { details: { requestId } } : {}),
    });

    throw new KotoTransportError(
      createKotoError(
        "forbidden",
        "Mind is strictly forbidden from approving or responding to Harness Runtime Requests (ADR-0005 two-layer permission decoupling)",
        false,
        {
          reason: "mind_runtime_request_proxy_forbidden",
          ...(requestId !== undefined ? { requestId } : {}),
        },
      ),
    );
  }

  assertOnlineSourceReadAllowed(input: {
    readonly method: "project.file.read" | "project.git.status";
    readonly projectId: string;
    readonly sessionId?: string;
    readonly path?: string;
    readonly actor?: "user" | "mind";
    readonly sourceMindSessionId?: string;
    readonly isLocal: boolean;
  }): void {
    const machineId = this.getMachineId();
    const store = this.getStore();
    const project = store.getProject(input.projectId);
    const policy =
      project !== undefined
        ? this.getEffectiveProjectPolicy(project)
        : this.getEffectiveMachinePolicy();

    const isMindRead = input.actor === "mind" || input.sourceMindSessionId !== undefined;
    if (isMindRead && policy.effectiveAuthorizationLevel === "context-only") {
      this.audit.append({
        eventType: "source_read.denied",
        outcome: "denied",
        machineId,
        projectId: input.projectId,
        ...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {}),
        ...(input.sourceMindSessionId !== undefined
          ? { sourceMindSessionId: input.sourceMindSessionId }
          : {}),
        actor: "mind",
        method: input.method,
        effectiveAuthorizationLevel: policy.effectiveAuthorizationLevel,
        localCeiling: policy.localCeiling,
        reason: "local_ceiling_context_only",
        details: {
          ...(input.path !== undefined ? { path: input.path } : {}),
          isLocal: input.isLocal,
        },
      });
      throw new KotoTransportError(
        createKotoError(
          "forbidden",
          `Online source read "${input.method}" is forbidden under "context-only" policy`,
          false,
          {
            reason: "local_ceiling_context_only",
            localCeiling: policy.localCeiling,
            effectiveAuthorizationLevel: policy.effectiveAuthorizationLevel,
          },
        ),
      );
    }
  }

  recordOnlineSourceReadAllowed(input: {
    readonly method: "project.file.read" | "project.git.status";
    readonly projectId: string;
    readonly sessionId?: string;
    readonly path?: string;
    readonly actor?: "user" | "mind";
    readonly sourceMindSessionId?: string;
    readonly isLocal: boolean;
  }): void {
    const machineId = this.getMachineId();
    const store = this.getStore();
    const project = store.getProject(input.projectId);
    const policy =
      project !== undefined
        ? this.getEffectiveProjectPolicy(project)
        : this.getEffectiveMachinePolicy();

    this.audit.append({
      eventType: "source_read.allowed",
      outcome: "allowed",
      machineId,
      projectId: input.projectId,
      ...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {}),
      ...(input.sourceMindSessionId !== undefined
        ? { sourceMindSessionId: input.sourceMindSessionId }
        : {}),
      actor: input.actor ?? (input.sourceMindSessionId !== undefined ? "mind" : "user"),
      method: input.method,
      effectiveAuthorizationLevel: policy.effectiveAuthorizationLevel,
      localCeiling: policy.localCeiling,
      details: {
        ...(input.path !== undefined ? { path: input.path } : {}),
        isLocal: input.isLocal,
      },
    });
  }

  recordRemotePtyDenied(input: {
    readonly method: string;
    readonly adapterId?: string;
    readonly ptyId?: string;
    readonly projectId?: string;
    readonly sessionId?: string;
  }): void {
    const config = this.getConfig();
    this.audit.append({
      eventType: "remote_pty.denied",
      outcome: "denied",
      machineId: this.getMachineId(),
      ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
      ...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {}),
      method: input.method,
      localCeiling: config.localCeiling,
      reason: "remote_terminal_disabled",
      details: {
        allowRemoteTerminal: false,
        ...(input.adapterId !== undefined ? { adapterId: input.adapterId } : {}),
        ...(input.ptyId !== undefined ? { ptyId: input.ptyId } : {}),
      },
    });
  }

  recordPolicyUpdated(input: {
    readonly method: string;
    readonly projectId?: string;
    readonly effectiveAuthorizationLevel: AuthorizationLevel;
    readonly effectiveMindMaxRuntimeMode: RuntimeMode;
    readonly clientActionId?: string;
  }): void {
    const config = this.getConfig();
    this.audit.append({
      eventType: "policy.updated",
      outcome: "allowed",
      machineId: this.getMachineId(),
      ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
      ...(input.clientActionId !== undefined ? { clientActionId: input.clientActionId } : {}),
      method: input.method,
      effectiveAuthorizationLevel: input.effectiveAuthorizationLevel,
      localCeiling: config.localCeiling,
      requestedRuntimeMode: input.effectiveMindMaxRuntimeMode,
    });
  }

  recordConfigDenied(input: {
    readonly method: string;
    readonly reason: string;
    readonly field?: string;
    readonly clientActionId?: string;
  }): void {
    const config = this.getConfig();
    this.audit.append({
      eventType: "policy.denied",
      outcome: "denied",
      machineId: this.getMachineId(),
      ...(input.clientActionId !== undefined ? { clientActionId: input.clientActionId } : {}),
      method: input.method,
      localCeiling: config.localCeiling,
      reason: input.reason,
      ...(input.field !== undefined ? { details: { field: input.field } } : {}),
    });
  }
}
