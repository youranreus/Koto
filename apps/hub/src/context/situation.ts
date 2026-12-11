import { type CodingSession, formatKotoUri } from "@koto/protocol";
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
  readonly tasks: SituationTaskSummary;
}

const MAX_ACTIVE_SESSIONS_IN_SNAPSHOT = 10;
const MAX_ATTENTION_SESSIONS_IN_SNAPSHOT = 10;
const MAX_PENDING_APPROVAL_SESSIONS_IN_SNAPSHOT = 10;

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
  readonly getTaskSummary?: () => Promise<SituationTaskSummary> | SituationTaskSummary;
  readonly nowMs?: number;
}): Promise<HubSituationSnapshot> {
  const { store } = options;
  const nowIso = new Date(options.nowMs ?? Date.now()).toISOString();

  const { machines } = store.listMachines({});
  const { projects } = store.listProjects({});
  const { sessions } = store.listSessions({ limit: 200 });

  const projectCountByMachine = new Map<string, number>();
  const projectNameById = new Map<string, string>();
  for (const project of projects) {
    projectNameById.set(project.projectId, project.name);
    projectCountByMachine.set(
      project.machineId,
      (projectCountByMachine.get(project.machineId) ?? 0) + 1,
    );
  }

  const activeSessionCountByMachine = new Map<string, number>();
  const active: SituationCodingSessionSummary[] = [];
  const attention: SituationCodingSessionSummary[] = [];
  const pendingApproval: SituationCodingSessionSummary[] = [];

  for (const session of sessions) {
    if (session.status === "settled" || session.status === "archived") {
      continue;
    }

    const summary = toSessionSummary(session, projectNameById);
    const isPendingApproval =
      session.status === "awaiting_approval" || session.pendingRuntimeRequestCount > 0;
    const isAttention = session.status === "failed" || session.status === "interrupted";

    if (isPendingApproval) {
      pendingApproval.push(summary);
    } else if (isAttention) {
      attention.push(summary);
    } else if (session.status === "running" || session.status === "idle") {
      active.push(summary);
      activeSessionCountByMachine.set(
        session.machineId,
        (activeSessionCountByMachine.get(session.machineId) ?? 0) + 1,
      );
    }
  }

  const machineSummaries: SituationMachineSummary[] = machines.map((m) => ({
    machineId: m.machineId,
    name: m.name,
    status: m.status,
    platform: m.platform,
    arch: m.arch,
    projectCount: projectCountByMachine.get(m.machineId) ?? 0,
    activeSessionCount: activeSessionCountByMachine.get(m.machineId) ?? 0,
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

  return {
    generatedAt: nowIso,
    hubEpochId: store.getEpochId(),
    hubSeq: store.getLatestSeq(),
    machines: machineSummaries,
    codingSessions: {
      active: active.slice(0, MAX_ACTIVE_SESSIONS_IN_SNAPSHOT),
      attention: attention.slice(0, MAX_ATTENTION_SESSIONS_IN_SNAPSHOT),
      pendingApproval: pendingApproval.slice(0, MAX_PENDING_APPROVAL_SESSIONS_IN_SNAPSHOT),
      totalActiveCount: active.length,
      totalAttentionCount: attention.length,
      totalPendingApprovalCount: pendingApproval.length,
    },
    tasks,
  };
}
