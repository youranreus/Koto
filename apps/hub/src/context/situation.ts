import { type CodingSession, type DispatchProposal, formatKotoUri } from "@koto/protocol";
import type { DispatchEngine } from "../dispatch/dispatch-engine.ts";
import type { HubStore } from "../store.ts";

export interface SituationTaskSummary {
  readonly pendingReviewCount: number;
  readonly inProgressCount: number;
  readonly scheduledCount: number;
  readonly openCount: number;
  readonly available: boolean;
}

export interface SituationMachineSummary {
  readonly machineId: string;
  readonly name: string;
  readonly status: string;
  readonly platform: string;
  readonly arch: string;
  readonly projectCount: number;
  readonly activeSessionCount: number;
  readonly uri: string;
}

export interface SituationCodingSessionSummary {
  readonly sessionId: string;
  readonly machineId: string;
  readonly projectId: string;
  readonly projectName: string;
  readonly title: string;
  readonly status: string;
  readonly harnessId: string;
  readonly branch?: string;
  readonly pendingRuntimeRequestCount: number;
  readonly uri: string;
  readonly updatedAt: string;
}

export interface SituationDispatchProposalSummary {
  readonly proposalId: string;
  readonly action: string;
  readonly targetMachineId: string;
  readonly targetMachineName: string;
  readonly targetProjectId: string;
  readonly targetProjectName: string;
  readonly sourceMindSessionId: string;
  readonly expiresAt: string;
}

export interface HubSituationSnapshot {
  readonly generatedAt: string;
  readonly hubEpochId: string;
  readonly hubSeq: number;
  readonly machines: readonly SituationMachineSummary[];
  readonly codingSessions: {
    readonly active: readonly SituationCodingSessionSummary[];
    readonly attention: readonly SituationCodingSessionSummary[];
    readonly pendingApproval: readonly SituationCodingSessionSummary[];
    readonly totalActiveCount: number;
    readonly totalAttentionCount: number;
    readonly totalPendingApprovalCount: number;
  };
  readonly dispatchProposals: {
    readonly pendingCount: number;
    readonly pending: readonly SituationDispatchProposalSummary[];
  };
  readonly panic: {
    readonly globalActive: boolean;
    readonly globalReason?: string;
    readonly lockedMachineIds: readonly string[];
  };
  readonly tasks: SituationTaskSummary;
}

const MAX_ACTIVE_SESSIONS_IN_SNAPSHOT = 10;
const MAX_ATTENTION_SESSIONS_IN_SNAPSHOT = 10;
const MAX_PENDING_APPROVAL_SESSIONS_IN_SNAPSHOT = 10;
const MAX_PENDING_PROPOSALS_IN_SNAPSHOT = 10;

function toDispatchProposalSummary(proposal: DispatchProposal): SituationDispatchProposalSummary {
  return {
    proposalId: proposal.proposalId,
    action: proposal.action,
    targetMachineId: proposal.targetMachineId,
    targetMachineName: proposal.targetMachineName,
    targetProjectId: proposal.targetProjectId,
    targetProjectName: proposal.targetProjectName,
    sourceMindSessionId: proposal.sourceMindSessionId,
    expiresAt: proposal.expiresAt,
  };
}

function toSessionSummary(
  session: CodingSession,
  projectNameById: ReadonlyMap<string, string>,
): SituationCodingSessionSummary {
  return {
    sessionId: session.sessionId,
    machineId: session.machineId,
    projectId: session.projectId,
    projectName: projectNameById.get(session.projectId) ?? session.projectId,
    title: session.title,
    status: session.status,
    harnessId: session.harnessId,
    ...(session.branch !== undefined && session.branch.length > 0
      ? { branch: session.branch }
      : {}),
    pendingRuntimeRequestCount: session.pendingRuntimeRequestCount,
    uri: formatKotoUri({
      kind: "session",
      machineId: session.machineId,
      projectId: session.projectId,
      sessionId: session.sessionId,
    }),
    updatedAt: session.updatedAt,
  };
}

export async function buildHubSituationSnapshot(options: {
  readonly store: HubStore;
  readonly dispatchEngine?: DispatchEngine;
  readonly getTaskSummary?: () => Promise<SituationTaskSummary> | SituationTaskSummary;
  readonly nowMs?: number;
}): Promise<HubSituationSnapshot> {
  const { store } = options;
  const effectiveNowMs = options.nowMs ?? Date.now();
  const nowIso = new Date(effectiveNowMs).toISOString();

  if (options.dispatchEngine !== undefined) {
    options.dispatchEngine.expireDueProposals();
  } else {
    store.expireDueDispatchProposals(effectiveNowMs);
  }
  const pendingProposalCount = store.countPendingDispatchProposals(effectiveNowMs);
  const pendingProposals = store
    .listPendingDispatchProposals(MAX_PENDING_PROPOSALS_IN_SNAPSHOT, effectiveNowMs)
    .map(toDispatchProposalSummary);

  const { machines } = store.listMachines({});
  const { projects } = store.listProjects({});
  const situationSessions = store.getSituationSessions({
    active: MAX_ACTIVE_SESSIONS_IN_SNAPSHOT,
    attention: MAX_ATTENTION_SESSIONS_IN_SNAPSHOT,
    pendingApproval: MAX_PENDING_APPROVAL_SESSIONS_IN_SNAPSHOT,
  });

  const projectCountByMachine = new Map<string, number>();
  const projectNameById = new Map<string, string>();
  for (const project of projects) {
    projectNameById.set(project.projectId, project.name);
    projectCountByMachine.set(
      project.machineId,
      (projectCountByMachine.get(project.machineId) ?? 0) + 1,
    );
  }

  const active = situationSessions.active.map((session) =>
    toSessionSummary(session, projectNameById),
  );
  const attention = situationSessions.attention.map((session) =>
    toSessionSummary(session, projectNameById),
  );
  const pendingApproval = situationSessions.pendingApproval.map((session) =>
    toSessionSummary(session, projectNameById),
  );

  const machineSummaries: SituationMachineSummary[] = machines.map((m) => ({
    machineId: m.machineId,
    name: m.name,
    status: m.status,
    platform: m.platform,
    arch: m.arch,
    projectCount: projectCountByMachine.get(m.machineId) ?? 0,
    activeSessionCount: situationSessions.activeSessionCountByMachine.get(m.machineId) ?? 0,
    uri: formatKotoUri({ kind: "machine", machineId: m.machineId }),
  }));

  let tasks: SituationTaskSummary = {
    pendingReviewCount: 0,
    inProgressCount: 0,
    scheduledCount: 0,
    openCount: 0,
    available: false,
  };
  if (options.getTaskSummary !== undefined) {
    try {
      tasks = await options.getTaskSummary();
    } catch {
      tasks = {
        pendingReviewCount: 0,
        inProgressCount: 0,
        scheduledCount: 0,
        openCount: 0,
        available: false,
      };
    }
  }

  const globalPanic = store.getGlobalPanicLock();
  const lockedMachineIdSet = new Set<string>();
  for (const lock of store.listActiveMachinePanicLocks()) {
    if (lock.machineId !== undefined) {
      lockedMachineIdSet.add(lock.machineId);
    }
  }
  for (const m of machines) {
    if (m.panicLocked === true) {
      lockedMachineIdSet.add(m.machineId);
    }
  }
  const lockedMachineIds = [...lockedMachineIdSet].sort();

  return {
    generatedAt: nowIso,
    hubEpochId: store.getEpochId(),
    hubSeq: store.getLatestSeq(),
    machines: machineSummaries,
    codingSessions: {
      active,
      attention,
      pendingApproval,
      totalActiveCount: situationSessions.totalActiveCount,
      totalAttentionCount: situationSessions.totalAttentionCount,
      totalPendingApprovalCount: situationSessions.totalPendingApprovalCount,
    },
    dispatchProposals: {
      pendingCount: pendingProposalCount,
      pending: pendingProposals,
    },
    panic: {
      globalActive: globalPanic.active,
      ...(globalPanic.active && globalPanic.reason !== undefined
        ? { globalReason: globalPanic.reason }
        : {}),
      lockedMachineIds,
    },
    tasks,
  };
}
