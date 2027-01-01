import {
  AUTO_DISPATCH_MAX_PER_MIND_TURN,
  type AuthorizationLevel,
  type HarnessId,
  isAuthorizationLevelAtMost,
  isRuntimeModeAtMost,
  type JsonObject,
  type MindDispatchMetadata,
  minAuthorizationLevel,
  minRuntimeMode,
  type Project,
  type RpcActorKind,
  type RuntimeMode,
  type SessionOrigin,
} from "@koto/protocol";
import { createKotoError, KotoTransportError } from "@koto/transport";
import type { AppendOnlyAuditLogger } from "./audit-logger.ts";
import type { MachineConfig } from "./config.ts";
import { formatRuntimeModeZh } from "./harness/shared.ts";
import type { MachinePanicLockFile } from "./panic-lock.ts";
import type { MachineStore } from "./store.ts";

/**
 * Maximum acceptable age of an `approvedAt` timestamp on an `approved_proposal` dispatch
 * (15m Dispatch Proposal TTL + 5m clock skew allowance).
 */
export const DISPATCH_APPROVAL_MAX_AGE_MS = 20 * 60 * 1000;

/**
 * Maximum acceptable future clock skew for an `approvedAt` timestamp (5 minutes).
 */
export const DISPATCH_APPROVAL_MAX_FUTURE_SKEW_MS = 5 * 60 * 1000;

/**
 * Canonical detection of ANY Mind-attributed field on raw RPC parameters so that
 * write, RuntimeRequest, and online-read guards never miss a Mind-originated call
 * even before/after Zod strips unknown properties (ADR-0005).
 */
export function hasMindAttribution(raw: Record<string, unknown> | undefined): boolean {
  if (raw === undefined) {
    return false;
  }
  return (
    raw.actor === "mind" ||
    raw.origin === "mind" ||
    raw.mindDispatch !== undefined ||
    raw.sourceMindSessionId !== undefined ||
    raw.sourceDispatchProposalId !== undefined
  );
}

function extractRawStringField(
  raw: Record<string, unknown> | undefined,
  key: string,
): string | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const value = raw[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function extractRawMindDispatchField(
  raw: Record<string, unknown> | undefined,
  key: string,
): string | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const md = raw.mindDispatch;
  if (typeof md !== "object" || md === null || Array.isArray(md)) {
    return undefined;
  }
  const value = (md as Record<string, unknown>)[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

export interface EffectiveMachinePolicy {
  readonly localCeiling: AuthorizationLevel;
  readonly effectiveAuthorizationLevel: AuthorizationLevel;
  readonly maxRuntimeMode: RuntimeMode;
  readonly mindMaxRuntimeMode: RuntimeMode;
  readonly effectiveMindMaxRuntimeMode: RuntimeMode;
  readonly panicLocked: boolean;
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
  readonly harnessId?: HarnessId;
  readonly actor?: RpcActorKind;
  readonly origin?: SessionOrigin;
  readonly targetSessionOrigin?: SessionOrigin;
  readonly worktreeId?: string;
  readonly createWorktree?: unknown;
  readonly useMainWorkspace?: boolean;
  readonly inheritedWorktreeId?: string;
  readonly sourceMindSessionId?: string;
  readonly sourceDispatchProposalId?: string;
  readonly mindDispatch?: MindDispatchMetadata;
  readonly rawParams?: Record<string, unknown>;
  readonly requestedRuntimeMode?: RuntimeMode;
  readonly clientActionId?: string;
  readonly isLocal: boolean;
}

export interface MachineDispatchGuardOptions {
  readonly getMachineId: () => string;
  readonly getConfig: () => MachineConfig;
  readonly getStore: () => MachineStore;
  readonly getPanicLock?: () => MachinePanicLockFile | null;
  readonly audit: AppendOnlyAuditLogger;
  readonly now?: () => number;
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
  private readonly getPanicLock: () => MachinePanicLockFile | null;
  private readonly audit: AppendOnlyAuditLogger;
  private readonly now: () => number;

  constructor(options: MachineDispatchGuardOptions) {
    this.getMachineId = options.getMachineId;
    this.getConfig = options.getConfig;
    this.getStore = options.getStore;
    this.getPanicLock = options.getPanicLock ?? (() => null);
    this.audit = options.audit;
    this.now = options.now ?? (() => Date.now());
  }

  getActivePanicLock(): MachinePanicLockFile | null {
    return this.getPanicLock();
  }

  isPanicLocked(): boolean {
    return this.getPanicLock() !== null;
  }

  getEffectiveMachinePolicy(): EffectiveMachinePolicy {
    const config = this.getConfig();
    const stored = this.getStore().getEffectiveMachinePolicy();
    const panicLocked = this.isPanicLocked();

    const effectiveAuthorizationLevel = minAuthorizationLevel(
      config.localCeiling,
      stored.authorizationLevel ?? "context-only",
      panicLocked ? "read-only" : undefined,
    );
    const effectiveMindMaxRuntimeMode = minRuntimeMode(
      config.maxRuntimeMode,
      config.mindMaxRuntimeMode,
      stored.mindMaxRuntimeMode ?? "approval-required",
    );

    return {
      localCeiling: config.localCeiling,
      effectiveAuthorizationLevel,
      maxRuntimeMode: config.maxRuntimeMode,
      mindMaxRuntimeMode: config.mindMaxRuntimeMode,
      effectiveMindMaxRuntimeMode,
      panicLocked,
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
      this.isPanicLocked() &&
      input.authorizationLevel !== undefined &&
      !isAuthorizationLevelAtMost(input.authorizationLevel, "read-only")
    ) {
      this.audit.append({
        eventType: "policy.denied",
        outcome: "denied",
        machineId,
        method: "machine.policy.update",
        localCeiling: config.localCeiling,
        effectiveAuthorizationLevel: this.getEffectiveMachinePolicy().effectiveAuthorizationLevel,
        ...(input.clientActionId !== undefined ? { clientActionId: input.clientActionId } : {}),
        reason: "panic_stop_active",
        details: {
          requestedAuthorizationLevel: input.authorizationLevel,
          panicLocked: true,
        },
        nowMs: this.now(),
      });
      throw new KotoTransportError(
        createKotoError(
          "forbidden",
          `Machine is locked in Panic Stop (read-only); cannot set authorizationLevel to "${input.authorizationLevel}" until Panic Stop is explicitly cleared`,
          false,
          {
            reason: "panic_stop_active",
            requestedAuthorizationLevel: input.authorizationLevel,
            panicLocked: true,
          },
        ),
      );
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
      hasMindAttribution(input.rawParams) ||
      input.actor === "mind" ||
      input.mindDispatch !== undefined ||
      input.origin === "mind" ||
      input.sourceMindSessionId !== undefined ||
      input.sourceDispatchProposalId !== undefined
    );
  }

  /**
   * Independently verifies every inbound Mind cross-machine write request against
   * this Machine's local `localCeiling`, `mindMaxRuntimeMode`, Project tighten-only policy,
   * approval timestamp freshness, and SQLite-backed `sourceDispatchProposalId` replay protection.
   * Never trusts Hub claims when they violate local ceilings (ADR-0005).
   */
  assertMindWriteAllowed(input: MindWriteCheckInput): void {
    if (!this.isMindWriteRequest(input)) {
      return;
    }

    const nowMs = this.now();
    const machineId = this.getMachineId();
    const store = this.getStore();
    const project = input.projectId !== undefined ? store.getProject(input.projectId) : undefined;
    const policy =
      project !== undefined
        ? this.getEffectiveProjectPolicy(project)
        : this.getEffectiveMachinePolicy();

    const sourceMindSessionId =
      input.mindDispatch?.sourceMindSessionId ??
      input.sourceMindSessionId ??
      extractRawMindDispatchField(input.rawParams, "sourceMindSessionId") ??
      extractRawStringField(input.rawParams, "sourceMindSessionId");
    const topLevelProposalId =
      input.sourceDispatchProposalId ??
      extractRawStringField(input.rawParams, "sourceDispatchProposalId");
    const dispatchProposalId =
      input.mindDispatch?.sourceDispatchProposalId ??
      extractRawMindDispatchField(input.rawParams, "sourceDispatchProposalId");
    const proposalId = dispatchProposalId ?? topLevelProposalId;

    const deny = (
      reason: string,
      message: string,
      details?: JsonObject,
      errorCode: "forbidden" | "rate_limited" = "forbidden",
    ): never => {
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
        nowMs,
      });
      throw new KotoTransportError(
        createKotoError(errorCode, message, false, {
          reason,
          localCeiling: policy.localCeiling,
          effectiveAuthorizationLevel: policy.effectiveAuthorizationLevel,
          effectiveMindMaxRuntimeMode: policy.effectiveMindMaxRuntimeMode,
          ...(details ?? {}),
        }),
      );
    };

    // 0. Hard Panic Stop lock check (panic.lock is checked live on every Mind write!)
    const activePanic = this.getActivePanicLock();
    if (activePanic !== null) {
      deny(
        "panic_stop_active",
        `Mind cross-machine write "${input.action}" is blocked: Machine is locked by Panic Stop (reason="${activePanic.reason ?? "panic_stop_triggered"}")`,
        {
          panicLocked: true,
          panicScope: activePanic.scope,
          panicSource: activePanic.source,
          ...(activePanic.reason !== undefined ? { panicReason: activePanic.reason } : {}),
          panicTriggeredAt: activePanic.triggeredAt,
        },
      );
    }

    if (
      dispatchProposalId !== undefined &&
      topLevelProposalId !== undefined &&
      dispatchProposalId !== topLevelProposalId
    ) {
      deny(
        "mismatched_dispatch_proposal_id",
        `Mind write "${input.action}" carries conflicting sourceDispatchProposalId values`,
        {
          dispatchProposalId,
          topLevelProposalId,
        },
      );
    }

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
    const dispatch = input.mindDispatch;
    if (policy.effectiveAuthorizationLevel === "approve-required") {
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

    // 2b. Validate approvedAt freshness on any approved_proposal attestation (reject malformed, stale > 20m, or far-future > 5m)
    if (dispatch?.mode === "approved_proposal" || dispatch?.approvedAt !== undefined) {
      const approvedAtRaw = dispatch.approvedAt;
      const approvedAtMs =
        typeof approvedAtRaw === "string" ? Date.parse(approvedAtRaw) : Number.NaN;
      if (!Number.isFinite(approvedAtMs)) {
        deny(
          "malformed_dispatch_approval_timestamp",
          `Approved Dispatch Proposal carries malformed approvedAt timestamp for "${input.action}"`,
          ...(approvedAtRaw !== undefined ? [{ approvedAt: approvedAtRaw }] : []),
        );
      }
      const ageMs = nowMs - approvedAtMs;
      if (ageMs > DISPATCH_APPROVAL_MAX_AGE_MS) {
        deny(
          "stale_dispatch_approval_timestamp",
          `Approved Dispatch Proposal timestamp is stale (${Math.round(ageMs / 1000)}s old, max ${DISPATCH_APPROVAL_MAX_AGE_MS / 1000}s) for "${input.action}"`,
          {
            approvedAt: approvedAtRaw ?? "",
            ageMs,
            maxAgeMs: DISPATCH_APPROVAL_MAX_AGE_MS,
          },
        );
      }
      const futureSkewMs = approvedAtMs - nowMs;
      if (futureSkewMs > DISPATCH_APPROVAL_MAX_FUTURE_SKEW_MS) {
        deny(
          "future_dispatch_approval_timestamp",
          `Approved Dispatch Proposal timestamp is too far in the future (${Math.round(futureSkewMs / 1000)}s ahead, max ${DISPATCH_APPROVAL_MAX_FUTURE_SKEW_MS / 1000}s) for "${input.action}"`,
          {
            approvedAt: approvedAtRaw ?? "",
            futureSkewMs,
            maxFutureSkewMs: DISPATCH_APPROVAL_MAX_FUTURE_SKEW_MS,
          },
        );
      }
    }

    // 2c. Under auto-dispatch without an approved proposal, Machine independently enforces
    //     all auto-dispatch safety guardrails (Worktree preferred, no auto-interrupt of human
    //     sessions, and per-Mind-turn rate cap <= 3) even against a compromised Hub (ADR-0005 / #53).
    if (
      policy.effectiveAuthorizationLevel === "auto-dispatch" &&
      dispatch?.mode !== "approved_proposal"
    ) {
      if (dispatch === undefined || dispatch.mode !== "auto_dispatch") {
        deny(
          "missing_auto_dispatch_metadata",
          `Mind cross-machine write "${input.action}" under auto-dispatch requires explicit mindDispatch metadata`,
        );
        return;
      }

      // Guardrail 1: Managed Git Worktree preferred for create_coding_session & handoff_coding_session
      if (input.action === "create_coding_session" || input.action === "handoff_coding_session") {
        const usesManagedWorktree =
          input.useMainWorkspace !== true &&
          (input.worktreeId !== undefined ||
            input.createWorktree !== undefined ||
            input.inheritedWorktreeId !== undefined);
        const allowMainWorkspace = project?.allowMainWorkspaceDispatch === true;
        if (!usesManagedWorktree && !allowMainWorkspace) {
          deny(
            "auto_dispatch_main_workspace_forbidden",
            `Auto-dispatch "${input.action}" targeting main workspace is forbidden unless Project explicitly enables allowMainWorkspaceDispatch; use a managed Git Worktree or request human approval`,
            {
              allowMainWorkspaceDispatch: false,
              useMainWorkspace: input.useMainWorkspace === true,
            },
          );
        }
      }

      // Guardrail 2: Auto-interrupt ONLY allowed for origin === "mind" Coding Sessions
      if (input.action === "interrupt_coding_session") {
        const targetOrigin =
          input.targetSessionOrigin ??
          (input.sessionId !== undefined ? store.getSession(input.sessionId)?.origin : undefined);
        if (targetOrigin !== "mind") {
          deny(
            "auto_dispatch_human_session_interrupt_forbidden",
            `Auto-dispatch interrupt is forbidden on non-Mind Coding Session (origin="${targetOrigin ?? "unknown"}"); explicit Dispatch Proposal approval is required`,
            {
              targetSessionOrigin: targetOrigin ?? "unknown",
            },
          );
        }
      }

      // Guardrail 3: Per-Mind-turn auto-dispatch cap (<= 3 per turn), skipping idempotent retries
      const isIdempotentRetry =
        input.clientActionId !== undefined &&
        store.getCachedClientAction(input.clientActionId, input.method) !== null;
      if (!isIdempotentRetry) {
        const effectiveTurnId = dispatch.sourceMindTurnId ?? "__implicit_turn__";
        const slot = store.reserveMindTurnAutoDispatchSlot({
          mindSessionId: dispatch.sourceMindSessionId,
          mindTurnId: effectiveTurnId,
          maxCount: AUTO_DISPATCH_MAX_PER_MIND_TURN,
          nowMs,
        });
        if (!slot.allowed) {
          deny(
            "auto_dispatch_turn_limit_exceeded",
            `Auto-dispatch rate limit exceeded on Machine: max ${AUTO_DISPATCH_MAX_PER_MIND_TURN} auto-dispatches per Mind turn`,
            {
              sourceMindSessionId: dispatch.sourceMindSessionId,
              sourceMindTurnId: effectiveTurnId,
              count: slot.count,
              limit: AUTO_DISPATCH_MAX_PER_MIND_TURN,
            },
            "rate_limited",
          );
        }
      }
    }

    // 3. Hard mindMaxRuntimeMode privilege escalation check
    const effectiveRequestedRuntimeMode =
      input.requestedRuntimeMode ?? (input.harnessId === "cursor" ? "auto" : undefined);
    if (
      effectiveRequestedRuntimeMode !== undefined &&
      !isRuntimeModeAtMost(effectiveRequestedRuntimeMode, policy.effectiveMindMaxRuntimeMode)
    ) {
      deny(
        "mind_max_runtime_mode_exceeded",
        input.harnessId === "cursor" && input.requestedRuntimeMode === undefined
          ? `Grok Build 至少需要「自动执行」权限，但当前助理权限上限为「${formatRuntimeModeZh(policy.effectiveMindMaxRuntimeMode)}」，无法派发`
          : `Mind requested runtimeMode "${effectiveRequestedRuntimeMode}" exceeds hard mindMaxRuntimeMode ceiling "${policy.effectiveMindMaxRuntimeMode}"`,
        {
          requestedRuntimeMode: effectiveRequestedRuntimeMode,
          effectiveMindMaxRuntimeMode: policy.effectiveMindMaxRuntimeMode,
        },
      );
    }

    // 4. SQLite-backed replay protection for sourceDispatchProposalId (ADR-0005)
    if (proposalId !== undefined) {
      const claim = store.claimConsumedDispatchProposal({
        proposalId,
        clientActionId: input.clientActionId ?? "",
        method: input.method,
        ...(sourceMindSessionId !== undefined ? { sourceMindSessionId } : {}),
        nowMs,
      });
      if (!claim.claimed) {
        const isLegitimateIdempotentRetry =
          input.clientActionId !== undefined &&
          claim.existing.clientActionId === input.clientActionId &&
          claim.existing.method === input.method &&
          store.getCachedClientAction(input.clientActionId, input.method) !== null;
        if (!isLegitimateIdempotentRetry) {
          deny(
            "replayed_dispatch_proposal_id",
            `Dispatch Proposal "${proposalId}" was already consumed on this Machine and cannot be replayed for "${input.action}"`,
            {
              proposalId,
              originalMethod: claim.existing.method,
              consumedAt: claim.existing.consumedAt,
            },
          );
        }
      }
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
    if (!hasMindAttribution(rawParams)) {
      return;
    }

    const config = this.getConfig();
    const sessionId = extractRawStringField(rawParams, "sessionId");
    const requestId = extractRawStringField(rawParams, "requestId");
    const sourceMindSessionId =
      extractRawMindDispatchField(rawParams, "sourceMindSessionId") ??
      extractRawStringField(rawParams, "sourceMindSessionId");
    const proposalId =
      extractRawMindDispatchField(rawParams, "sourceDispatchProposalId") ??
      extractRawStringField(rawParams, "sourceDispatchProposalId");

    this.audit.append({
      eventType: "runtime_request.proxy_denied",
      outcome: "denied",
      machineId: this.getMachineId(),
      ...(sessionId !== undefined ? { sessionId } : {}),
      ...(proposalId !== undefined ? { proposalId } : {}),
      ...(sourceMindSessionId !== undefined ? { sourceMindSessionId } : {}),
      actor: "mind",
      ...(clientActionId !== undefined ? { clientActionId } : {}),
      method: "session.runtime_request.respond",
      localCeiling: config.localCeiling,
      reason: "mind_runtime_request_proxy_forbidden",
      ...(requestId !== undefined ? { details: { requestId } } : {}),
      nowMs: this.now(),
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
    readonly method:
      | "project.search"
      | "project.directory.watch"
      | "project.directory.list"
      | "project.file.stat"
      | "project.file.asset"
      | "project.file.chunk"
      | "project.file.read"
      | "project.git.status";
    readonly projectId: string;
    readonly sessionId?: string;
    readonly path?: string;
    readonly actor?: "user" | "mind";
    readonly sourceMindSessionId?: string;
    readonly rawParams?: Record<string, unknown>;
    readonly isLocal: boolean;
  }): void {
    const machineId = this.getMachineId();
    const store = this.getStore();
    const project = store.getProject(input.projectId);
    const policy =
      project !== undefined
        ? this.getEffectiveProjectPolicy(project)
        : this.getEffectiveMachinePolicy();

    const isMindRead =
      input.actor === "mind" ||
      input.sourceMindSessionId !== undefined ||
      hasMindAttribution(input.rawParams);
    const sourceMindSessionId =
      input.sourceMindSessionId ??
      extractRawMindDispatchField(input.rawParams, "sourceMindSessionId") ??
      extractRawStringField(input.rawParams, "sourceMindSessionId");
    const proposalId =
      extractRawMindDispatchField(input.rawParams, "sourceDispatchProposalId") ??
      extractRawStringField(input.rawParams, "sourceDispatchProposalId");

    if (isMindRead && policy.effectiveAuthorizationLevel === "context-only") {
      this.audit.append({
        eventType: "source_read.denied",
        outcome: "denied",
        machineId,
        projectId: input.projectId,
        ...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {}),
        ...(proposalId !== undefined ? { proposalId } : {}),
        ...(sourceMindSessionId !== undefined ? { sourceMindSessionId } : {}),
        actor: "mind",
        method: input.method,
        effectiveAuthorizationLevel: policy.effectiveAuthorizationLevel,
        localCeiling: policy.localCeiling,
        reason: "local_ceiling_context_only",
        details: {
          ...(input.path !== undefined ? { path: input.path } : {}),
          isLocal: input.isLocal,
        },
        nowMs: this.now(),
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
    readonly method:
      | "project.search"
      | "project.directory.watch"
      | "project.directory.list"
      | "project.file.stat"
      | "project.file.asset"
      | "project.file.chunk"
      | "project.file.read"
      | "project.git.status";
    readonly projectId: string;
    readonly sessionId?: string;
    readonly path?: string;
    readonly actor?: "user" | "mind";
    readonly sourceMindSessionId?: string;
    readonly rawParams?: Record<string, unknown>;
    readonly isLocal: boolean;
  }): void {
    const machineId = this.getMachineId();
    const store = this.getStore();
    const project = store.getProject(input.projectId);
    const policy =
      project !== undefined
        ? this.getEffectiveProjectPolicy(project)
        : this.getEffectiveMachinePolicy();

    const isMindRead =
      input.actor === "mind" ||
      input.sourceMindSessionId !== undefined ||
      hasMindAttribution(input.rawParams);
    const sourceMindSessionId =
      input.sourceMindSessionId ??
      extractRawMindDispatchField(input.rawParams, "sourceMindSessionId") ??
      extractRawStringField(input.rawParams, "sourceMindSessionId");
    const proposalId =
      extractRawMindDispatchField(input.rawParams, "sourceDispatchProposalId") ??
      extractRawStringField(input.rawParams, "sourceDispatchProposalId");

    this.audit.append({
      eventType: "source_read.allowed",
      outcome: "allowed",
      machineId,
      projectId: input.projectId,
      ...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {}),
      ...(proposalId !== undefined ? { proposalId } : {}),
      ...(sourceMindSessionId !== undefined ? { sourceMindSessionId } : {}),
      actor: isMindRead ? "mind" : (input.actor ?? "user"),
      method: input.method,
      effectiveAuthorizationLevel: policy.effectiveAuthorizationLevel,
      localCeiling: policy.localCeiling,
      details: {
        ...(input.path !== undefined ? { path: input.path } : {}),
        isLocal: input.isLocal,
      },
      nowMs: this.now(),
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
