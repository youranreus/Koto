import { randomUUID } from "node:crypto";
import {
  type CodingSession,
  type EventFrame,
  type HandoffBrief,
  type HandoffSourceSummary,
  type HandoffTranscriptEntry,
  type HandoffWorkspaceSummary,
  type HarnessId,
  type HubSessionHandoffParams,
  type HubSessionHandoffPreviewParams,
  type HubSessionHandoffPreviewResult,
  type HubSessionHandoffResult,
  type HubTranscriptEntry,
  handoffBriefSchema,
  hubSessionHandoffPreviewResultSchema,
  hubSessionHandoffResultSchema,
  type JsonObject,
  type MachineState,
  type Project,
  type ProjectGitStatusResult,
  projectGitStatusResultSchema,
  type SessionDiffFileSummary,
  type SessionHandoffReceiveParams,
  sessionAssistantMessagePayloadSchema,
  sessionDiffUpdatedPayloadSchema,
  sessionHandoffReceiveParamsSchema,
  sessionHandoffResultSchema,
  sessionSnapshotSchema,
  sessionToolCallPayloadSchema,
  sessionUserMessagePayloadSchema,
} from "@koto/protocol";
import { createKotoError, isKotoTransportError, KotoTransportError } from "@koto/transport";
import type { HubAppendOnlyAuditLogger } from "./audit-logger.ts";
import type { MachineProxyRouter } from "./machine-proxy.ts";
import type { HubStore } from "./store.ts";

const MAX_HANDOFF_TRANSCRIPT_ENTRIES = 16;
const MAX_HANDOFF_ENTRY_CHARS = 1_200;
const MAX_HANDOFF_PROMPT_CHARS = 12_000;

function truncateText(text: string, maxChars: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) {
    return trimmed;
  }
  return `${trimmed.slice(0, Math.max(0, maxChars - 1))}…`;
}

function harnessDisplayName(harnessId: HarnessId): string {
  switch (harnessId) {
    case "antigravity":
      return "Antigravity";
    case "codex":
      return "Codex";
    case "claude":
      return "Claude Code";
    case "cursor":
      return "Grok Build";
    case "acp":
      return "ACP";
  }
}

function formatGitStatusDirtySummary(gitStatus: ProjectGitStatusResult): string | undefined {
  if (gitStatus.entries.length === 0) {
    return undefined;
  }
  const lines = gitStatus.entries.map(
    (entry) => `${entry.indexStatus}${entry.worktreeStatus} ${entry.path}`,
  );
  const head = lines.slice(0, 10);
  if (lines.length > 10) {
    return `${head.join("\n")}\n... (+${lines.length - 10} more)`;
  }
  return head.join("\n");
}

function extractTranscriptFromHubEntries(
  entries: readonly HubTranscriptEntry[],
  maxEntries: number = MAX_HANDOFF_TRANSCRIPT_ENTRIES,
): {
  readonly entries: HandoffTranscriptEntry[];
  readonly latestDiffFiles?: SessionDiffFileSummary[];
} {
  const raw: HandoffTranscriptEntry[] = [];
  let latestDiffFiles: SessionDiffFileSummary[] | undefined;

  for (const item of entries) {
    switch (item.event) {
      case "session.user_message": {
        const parsed = sessionUserMessagePayloadSchema.safeParse(item.payload);
        const text = parsed.success ? parsed.data.text : (item.text ?? "");
        if (text.trim().length > 0) {
          raw.push({
            role: "user",
            text: truncateText(text, MAX_HANDOFF_ENTRY_CHARS),
            ...(item.turnId !== undefined ? { turnId: item.turnId } : {}),
            timestamp: item.timestamp,
          });
        }
        break;
      }

      case "session.assistant_message": {
        const parsed = sessionAssistantMessagePayloadSchema.safeParse(item.payload);
        const text = parsed.success ? parsed.data.text : (item.text ?? "");
        if (text.trim().length > 0) {
          raw.push({
            role: "assistant",
            text: truncateText(text, MAX_HANDOFF_ENTRY_CHARS),
            ...(item.turnId !== undefined ? { turnId: item.turnId } : {}),
            timestamp: item.timestamp,
          });
        }
        break;
      }

      case "session.tool_call":
      case "session.tool_call.updated": {
        const parsed = sessionToolCallPayloadSchema.safeParse(item.payload);
        if (
          parsed.success &&
          (parsed.data.toolCall.status === "completed" || parsed.data.toolCall.status === "failed")
        ) {
          const tool = parsed.data.toolCall;
          const summary = `[${tool.status}] ${tool.title}${tool.kind ? ` (${tool.kind})` : ""}`;
          raw.push({
            role: "tool",
            text: truncateText(summary, 300),
            turnId: parsed.data.turnId,
            timestamp: item.timestamp,
          });
        }
        break;
      }

      case "session.diff.updated": {
        const parsed = sessionDiffUpdatedPayloadSchema.safeParse(item.payload);
        if (parsed.success && parsed.data.files.length > 0) {
          latestDiffFiles = parsed.data.files;
        }
        break;
      }

      default:
        break;
    }
  }

  const bounded = raw.length > maxEntries ? raw.slice(-maxEntries) : raw;
  return {
    entries: bounded,
    ...(latestDiffFiles !== undefined ? { latestDiffFiles } : {}),
  };
}

function extractTranscriptFromEventFrames(
  frames: readonly EventFrame[],
  maxEntries: number = MAX_HANDOFF_TRANSCRIPT_ENTRIES,
): {
  readonly entries: HandoffTranscriptEntry[];
  readonly latestDiffFiles?: SessionDiffFileSummary[];
} {
  const synthetic: HubTranscriptEntry[] = frames.map((frame) => ({
    sessionId: "",
    machineId: "",
    sessionSeq: frame.seq,
    epochId: frame.epochId,
    event: frame.event,
    payload: frame.payload,
    timestamp: frame.timestamp,
  }));
  return extractTranscriptFromHubEntries(synthetic, maxEntries);
}

export function sortRecommendedTargetProjects(input: {
  readonly projects: readonly Project[];
  readonly machinesById: ReadonlyMap<string, MachineState>;
  readonly sourceProject?: Project;
  readonly sourceMachineId: string;
}): Project[] {
  const sourceRepoIdentity = input.sourceProject?.repoIdentity?.trim();
  const hasSourceRepo = sourceRepoIdentity !== undefined && sourceRepoIdentity.length > 0;

  const rankOf = (project: Project): number => {
    const machine = input.machinesById.get(project.machineId);
    const isOnline = machine !== undefined && machine.status !== "offline";
    if (!isOnline) {
      return 4;
    }
    const isSameRepo =
      hasSourceRepo &&
      project.repoIdentity !== undefined &&
      project.repoIdentity.trim() === sourceRepoIdentity;
    const isCrossMachine = project.machineId !== input.sourceMachineId;

    if (isSameRepo && isCrossMachine) {
      return 0;
    }
    if (isSameRepo) {
      return 1;
    }
    if (isCrossMachine) {
      return 2;
    }
    return 3;
  };

  return [...input.projects].sort((lhs, rhs) => {
    const rankDiff = rankOf(lhs) - rankOf(rhs);
    if (rankDiff !== 0) {
      return rankDiff;
    }
    const nameDiff = lhs.name.localeCompare(rhs.name, undefined, { sensitivity: "base" });
    if (nameDiff !== 0) {
      return nameDiff;
    }
    return lhs.projectId.localeCompare(rhs.projectId);
  });
}

export function buildWorkspaceWarnings(input: {
  readonly sourceMachineName: string;
  readonly sourceMachineOnline: boolean;
  readonly workspaceVerified: boolean;
  readonly workspace: HandoffWorkspaceSummary;
}): string[] {
  const warnings: string[] = [];

  if (!input.sourceMachineOnline) {
    warnings.push(
      `源 Machine「${input.sourceMachineName}」当前离线，无法实时验证原机工作区的未提交改动与未推送提交；交接简报仅基于 Hub 已持久化的历史转录与紧凑 Diff 摘要生成。`,
    );
  } else if (!input.workspaceVerified) {
    warnings.push(
      `源 Machine「${input.sourceMachineName}」在线，但实时检查原机工作区 Git 状态失败（目录可能已被移动、删除或 Git 不可用）；无法验证未提交改动与未推送提交，交接简报仅基于 Hub 已持久化的历史转录与紧凑 Diff 摘要生成。`,
    );
  }

  if (input.workspace.isDirty && input.workspace.changedFilesCount > 0) {
    if (input.workspaceVerified) {
      warnings.push(
        `源 Machine「${input.sourceMachineName}」存在 ${input.workspace.changedFilesCount} 个未提交改动文件；跨机 Handoff 不会静默同步未提交源码，请确认是否需要先在原机 commit / push。`,
      );
    } else {
      warnings.push(
        `根据 Hub 最近索引的 Diff 摘要，源会话曾有 ${input.workspace.changedFilesCount} 个变更文件，跨机 Handoff 不会自动同步未提交源码。`,
      );
    }
  }

  const unpushed = input.workspace.unpushedCommitCount ?? 0;
  if (unpushed > 0) {
    const branchSuffix = input.workspace.branch ? `（分支 ${input.workspace.branch}）` : "";
    warnings.push(
      `源 Machine「${input.sourceMachineName}」存在 ${unpushed} 次未 push 的本地提交${branchSuffix}，目标 Machine 可能尚未拉取这些提交。`,
    );
  }

  return warnings;
}

export function buildCrossMachineHandoffBrief(input: {
  readonly sourceSession: CodingSession;
  readonly sourceMachine: MachineState;
  readonly targetMachine: MachineState;
  readonly targetProject: Project;
  readonly targetHarnessId: HarnessId;
  readonly targetBranch?: string;
  readonly workspace: HandoffWorkspaceSummary;
  readonly recentTranscript: readonly HandoffTranscriptEntry[];
  readonly note?: string;
  readonly generatedAt: string;
}): HandoffBrief {
  const isCrossMachine = input.sourceMachine.machineId !== input.targetMachine.machineId;
  const sections: string[] = [];

  sections.push(
    [
      "# Structured Cross-Machine Handoff Brief",
      "",
      isCrossMachine
        ? "You are continuing work handed off across Machines from a prior Koto Coding Session."
        : "You are continuing work handed off from a prior Koto Coding Session.",
      `- **Source Session**: ${input.sourceSession.title} (\`${input.sourceSession.sessionId}\`)`,
      `- **Source Machine**: ${input.sourceMachine.name} (\`${input.sourceMachine.machineId}\`) — ${
        input.workspace.sourceMachineOnline === false ? "OFFLINE" : "ONLINE"
      }`,
      `- **Target Machine**: ${input.targetMachine.name} (\`${input.targetMachine.machineId}\`)`,
      `- **Source Harness**: ${harnessDisplayName(input.sourceSession.harnessId)} (\`${input.sourceSession.harnessId}\`)`,
      `- **Target Harness**: ${harnessDisplayName(input.targetHarnessId)} (\`${input.targetHarnessId}\`)`,
      `- **Source Working Directory**: \`${input.sourceSession.cwd}\``,
      ...(input.sourceSession.branch !== undefined
        ? [`- **Source Branch**: \`${input.sourceSession.branch}\``]
        : []),
      `- **Target Project**: ${input.targetProject.name} (\`${input.targetProject.rootPath}\`)`,
      ...(input.targetBranch !== undefined
        ? [`- **Target Branch**: \`${input.targetBranch}\``]
        : []),
    ].join("\n"),
  );

  // Explicit workspace status & non-synced uncommitted/unpushed warnings
  const wsLines: string[] = ["## Source Workspace & Git Status"];
  if (input.workspace.sourceMachineOnline === false) {
    wsLines.push(
      `- **WARNING (Source Machine Offline / Unverified Workspace)**: Source Machine "${input.sourceMachine.name}" was offline at handoff time. Live uncommitted changes and unpushed commits could NOT be verified. This briefing was built from Hub's persisted transcript and compact Diff summary.`,
    );
  } else if (input.workspace.workspaceVerified === false) {
    wsLines.push(
      `- **WARNING (Workspace Verification Failed on Online Source Machine)**: Source Machine "${input.sourceMachine.name}" was online, but live workspace/Git inspection failed (directory may have been moved, deleted, or Git failed). Uncommitted changes and unpushed commits could NOT be verified. This briefing was built from Hub's persisted transcript and compact Diff summary.`,
    );
  }
  if (!input.workspace.isGitRepository) {
    wsLines.push("- Source workspace is not a Git repository (or Git metadata was unavailable).");
  } else {
    wsLines.push(`- **Source Branch**: \`${input.workspace.branch ?? "(detached HEAD)"}\``);
    wsLines.push(
      input.workspace.isDirty
        ? `- **Uncommitted Changes**: YES (${input.workspace.changedFilesCount} file(s)) — NOT automatically synced across Machines`
        : input.workspace.sourceMachineOnline === false
          ? "- **Uncommitted Changes**: Unverified (source Machine offline)"
          : input.workspace.workspaceVerified === false
            ? "- **Uncommitted Changes**: Unverified (workspace inspection failed on online source Machine)"
            : "- **Uncommitted Changes**: Clean working tree (verified live)",
    );
    const unpushed = input.workspace.unpushedCommitCount;
    if (unpushed !== undefined) {
      wsLines.push(
        unpushed > 0
          ? `- **Unpushed Commits**: ${unpushed} — NOT yet pushed to remote; target Machine may be behind`
          : "- **Unpushed Commits**: 0",
      );
    }
    if (input.workspace.dirtySummary) {
      wsLines.push("", "```text", input.workspace.dirtySummary, "```");
    }
  }

  if (input.workspace.diffFiles && input.workspace.diffFiles.length > 0) {
    wsLines.push("", "### Compact Diff Summary");
    for (const file of input.workspace.diffFiles.slice(0, 20)) {
      wsLines.push(`- \`${file.path}\` (${file.status}, +${file.additions}/-${file.deletions})`);
    }
  }
  sections.push(wsLines.join("\n"));

  // Normalized transcript
  if (input.recentTranscript.length > 0) {
    const transcriptLines: string[] = ["## Prior Session Transcript"];
    for (const item of input.recentTranscript) {
      const label =
        item.role === "user" ? "User" : item.role === "assistant" ? "Assistant" : "Tool";
      transcriptLines.push(`- **${label}**: ${item.text}`);
    }
    sections.push(transcriptLines.join("\n"));
  } else {
    sections.push("## Prior Session Transcript\n- No prior turns recorded in source session.");
  }

  const trimmedNote = input.note?.trim();
  if (trimmedNote && trimmedNote.length > 0) {
    sections.push(`## Handoff Instructions\n${trimmedNote}`);
  } else {
    sections.push(
      "## Handoff Instructions\nReview the cross-Machine handoff context and workspace warnings above, verify the target repository state, and continue the task.",
    );
  }

  const renderedPrompt = truncateText(sections.join("\n\n"), MAX_HANDOFF_PROMPT_CHARS);

  return handoffBriefSchema.parse({
    sourceSessionId: input.sourceSession.sessionId,
    sourceMachineId: input.sourceMachine.machineId,
    sourceMachineName: input.sourceMachine.name,
    targetMachineId: input.targetMachine.machineId,
    targetMachineName: input.targetMachine.name,
    sourceHarnessId: input.sourceSession.harnessId,
    sourceTitle: input.sourceSession.title,
    sourceProjectId: input.sourceSession.projectId,
    sourceCwd: input.sourceSession.cwd,
    ...(input.sourceSession.branch !== undefined
      ? { sourceBranch: input.sourceSession.branch }
      : {}),
    ...(input.sourceSession.worktreeId !== undefined
      ? { sourceWorktreeId: input.sourceSession.worktreeId }
      : {}),
    workspace: input.workspace,
    recentTranscript: [...input.recentTranscript],
    ...(trimmedNote && trimmedNote.length > 0 ? { note: trimmedNote } : {}),
    renderedPrompt,
    generatedAt: input.generatedAt,
  });
}

export interface CrossMachineHandoffOrchestratorOptions {
  readonly store: HubStore;
  readonly proxyRouter: MachineProxyRouter;
  readonly audit?: HubAppendOnlyAuditLogger;
  readonly now: () => number;
  readonly onSessionCreated: (session: CodingSession) => void;
}

export class CrossMachineHandoffOrchestrator {
  private readonly store: HubStore;
  private readonly proxyRouter: MachineProxyRouter;
  private readonly audit?: HubAppendOnlyAuditLogger;
  private readonly now: () => number;
  private readonly onSessionCreated: (session: CodingSession) => void;

  constructor(options: CrossMachineHandoffOrchestratorOptions) {
    this.store = options.store;
    this.proxyRouter = options.proxyRouter;
    if (options.audit !== undefined) {
      this.audit = options.audit;
    }
    this.now = options.now;
    this.onSessionCreated = options.onSessionCreated;
  }

  async preview(params: HubSessionHandoffPreviewParams): Promise<HubSessionHandoffPreviewResult> {
    const sourceSession = this.requireSourceSession(params.sourceSessionId, params.sourceMachineId);
    const sourceMachine = this.requireMachine(sourceSession.machineId, "Source");
    const sourceProject = this.store.getProject(sourceSession.projectId);

    const inspection = await this.inspectSourceWorkspace(sourceSession, sourceMachine);
    const allMachines = this.store.listMachines().machines;
    const machinesById = new Map<string, MachineState>(allMachines.map((m) => [m.machineId, m]));
    const allProjects = this.store.listProjects().projects;
    const recommendedTargetProjects = sortRecommendedTargetProjects({
      projects: allProjects,
      machinesById,
      ...(sourceProject !== undefined ? { sourceProject } : {}),
      sourceMachineId: sourceMachine.machineId,
    });

    const warnings = buildWorkspaceWarnings({
      sourceMachineName: sourceMachine.name,
      sourceMachineOnline: inspection.sourceMachineOnline,
      workspaceVerified: inspection.workspaceVerified,
      workspace: inspection.workspace,
    });

    let renderedPrompt: string | undefined;
    if (params.targetMachineId && params.targetProjectId && params.targetHarnessId) {
      const targetMachine = this.requireMachine(params.targetMachineId, "Target");
      const project = recommendedTargetProjects.find(
        (p) => p.machineId === targetMachine.machineId && p.projectId === params.targetProjectId,
      );
      if (!project)
        throw new KotoTransportError(
          createKotoError("invalid_request", "Invalid target project", false),
        );
      const brief = await this.generateBrief(
        { ...params, targetHarnessId: params.targetHarnessId },
        sourceSession,
        sourceMachine,
        targetMachine,
        project,
        inspection,
      );
      renderedPrompt = brief.renderedPrompt;
    }
    return hubSessionHandoffPreviewResultSchema.parse({
      ...(renderedPrompt ? { renderedPrompt } : {}),
      sourceSession,
      sourceMachine,
      ...(sourceProject !== undefined ? { sourceProject } : {}),
      sourceMachineOnline: inspection.sourceMachineOnline,
      workspaceVerified: inspection.workspaceVerified,
      workspace: inspection.workspace,
      hasUncommittedChanges: inspection.workspace.isDirty,
      hasUnpushedCommits: (inspection.workspace.unpushedCommitCount ?? 0) > 0,
      warnings,
      recommendedTargetProjects,
      generatedAt: new Date(this.now()).toISOString(),
    });
  }

  private async generateBrief(
    params: HubSessionHandoffPreviewParams & { targetHarnessId: HarnessId },
    sourceSession: CodingSession,
    sourceMachine: MachineState,
    targetMachine: MachineState,
    targetProject: Project,
    inspection: { workspace: HandoffWorkspaceSummary; sourceMachineOnline: boolean },
  ) {
    // 2. Gather recent normalized transcript from Hub persisted index (with online snapshot fallback if Hub index is empty)
    const indexedTranscript = this.store.getSessionTranscript(
      {
        sessionId: sourceSession.sessionId,
        machineId: sourceMachine.machineId,
        limit: 200,
      },
      { nowMs: this.now() },
    );
    let extracted = extractTranscriptFromHubEntries(indexedTranscript.entries);

    if (extracted.entries.length === 0 && inspection.sourceMachineOnline) {
      try {
        const rawSnapshot = await this.proxyRouter.forwardRpc({
          store: this.store,
          machineId: sourceMachine.machineId,
          method: "session.snapshot",
          params: { sessionId: sourceSession.sessionId },
        });
        const snapshot = sessionSnapshotSchema.parse(rawSnapshot);
        extracted = extractTranscriptFromEventFrames(snapshot.recentEvents);
      } catch {
        // Non-fatal: continue with persisted transcript if source disconnected mid-flight
      }
    }

    const mergedWorkspace: HandoffWorkspaceSummary = {
      ...inspection.workspace,
      ...(inspection.workspace.diffFiles === undefined && extracted.latestDiffFiles !== undefined
        ? { diffFiles: extracted.latestDiffFiles }
        : {}),
    };

    const generatedAt = new Date(this.now()).toISOString();
    // The registered default branch may differ from the target checkout's current HEAD.
    const targetBranchHint = params.createWorktree?.branch;

    const brief = buildCrossMachineHandoffBrief({
      sourceSession,
      sourceMachine,
      targetMachine,
      targetProject,
      targetHarnessId: params.targetHarnessId,
      ...(targetBranchHint !== undefined ? { targetBranch: targetBranchHint } : {}),
      workspace: mergedWorkspace,
      recentTranscript: extracted.entries,
      ...(params.note !== undefined ? { note: params.note } : {}),
      generatedAt,
    });

    return brief;
  }

  async execute(
    params: HubSessionHandoffParams,
    clientActionId?: string,
  ): Promise<HubSessionHandoffResult> {
    const sourceSession = this.requireSourceSession(params.sourceSessionId, params.sourceMachineId);
    const sourceMachine = this.requireMachine(sourceSession.machineId, "Source");
    const targetMachine = this.requireMachine(params.targetMachineId, "Target");
    const targetProject = this.store.getProject(params.targetProjectId);

    if (targetProject === undefined) {
      throw new KotoTransportError(
        createKotoError(
          "not_found",
          `Target Project "${params.targetProjectId}" not found`,
          false,
          {
            projectId: params.targetProjectId,
          },
        ),
      );
    }

    if (targetProject.machineId !== targetMachine.machineId) {
      throw new KotoTransportError(
        createKotoError(
          "invalid_request",
          `Target Project "${params.targetProjectId}" belongs to machine "${targetProject.machineId}", not "${targetMachine.machineId}"`,
          false,
          {
            projectId: params.targetProjectId,
            expectedMachineId: targetMachine.machineId,
            actualMachineId: targetProject.machineId,
          },
        ),
      );
    }

    // Target Machine MUST be online (ADR-0002 Invariant 2: never silently queue writes for offline Machine)
    const liveTarget = this.proxyRouter.getConnectedMachine(targetMachine.machineId);
    if (
      liveTarget === undefined ||
      liveTarget.mux.state !== "open" ||
      liveTarget.status === "offline"
    ) {
      throw new KotoTransportError(
        createKotoError(
          "machine_disconnected",
          `Target Machine "${targetMachine.name}" (${targetMachine.machineId}) is offline; cannot execute cross-Machine Handoff`,
          true,
          { machineId: targetMachine.machineId, method: "hub.session.handoff" },
        ),
      );
    }

    const effectiveClientActionId =
      clientActionId !== undefined && clientActionId.trim().length > 0
        ? clientActionId
        : randomUUID();

    // Same-machine path via hub.session.handoff: delegate cleanly to target Machine's native session.handoff
    // Confirmed previews use the same brief renderer even when changing tools locally.
    if (
      sourceMachine.machineId === targetMachine.machineId &&
      params.expectedPrompt === undefined
    ) {
      const sameMachineParams: JsonObject = {
        sourceSessionId: sourceSession.sessionId,
        targetHarnessId: params.targetHarnessId,
        targetProjectId: targetProject.projectId,
        ...(params.title !== undefined ? { title: params.title } : {}),
        ...(params.runtimeMode !== undefined ? { runtimeMode: params.runtimeMode } : {}),
        ...(params.interactionMode !== undefined
          ? { interactionMode: params.interactionMode }
          : {}),
        ...(params.model !== undefined ? { model: params.model } : {}),
        ...(params.thinkingLevel !== undefined ? { thinkingLevel: params.thinkingLevel } : {}),
        ...(params.origin !== undefined ? { origin: params.origin } : {}),
        ...(params.sourceMindSessionId !== undefined
          ? { sourceMindSessionId: params.sourceMindSessionId }
          : {}),
        ...(params.sourceDispatchProposalId !== undefined
          ? { sourceDispatchProposalId: params.sourceDispatchProposalId }
          : {}),
        ...(params.mindDispatch !== undefined
          ? { mindDispatch: params.mindDispatch as unknown as JsonObject }
          : {}),
        ...(params.worktreeId !== undefined ? { worktreeId: params.worktreeId } : {}),
        ...(params.createWorktree !== undefined
          ? { createWorktree: params.createWorktree as unknown as JsonObject }
          : {}),
        ...(params.useMainWorkspace !== undefined
          ? { useMainWorkspace: params.useMainWorkspace }
          : {}),
        ...(params.note !== undefined ? { note: params.note } : {}),
        ...(params.autoStartTurn !== undefined ? { autoStartTurn: params.autoStartTurn } : {}),
      };
      const rawSame = await this.proxyRouter.forwardRpc({
        store: this.store,
        machineId: targetMachine.machineId,
        method: "session.handoff",
        params: sameMachineParams,
        clientActionId: effectiveClientActionId,
      });
      const parsedSame = sessionHandoffResultSchema.parse(rawSame);
      this.store.upsertSession(parsedSame.session, this.now());
      this.onSessionCreated(parsedSame.session);
      const warnings = buildWorkspaceWarnings({
        sourceMachineName: sourceMachine.name,
        sourceMachineOnline: true,
        workspaceVerified: true,
        workspace: parsedSame.brief.workspace,
      });
      return hubSessionHandoffResultSchema.parse({
        session: parsedSame.session,
        brief: parsedSame.brief,
        ...(parsedSame.turn !== undefined ? { turn: parsedSame.turn } : {}),
        sourceMachineOnline: true,
        workspaceVerified: true,
        warnings,
        hubEpochId: this.store.getEpochId(),
        hubSeq: this.store.getLatestSeq(),
      });
    }

    // Cross-Machine Handoff orchestration:
    // 1. Inspect source Machine workspace (live check when online; offline fallback when offline)
    const isMindHandoff =
      params.origin === "mind" ||
      params.mindDispatch !== undefined ||
      params.sourceMindSessionId !== undefined ||
      params.sourceDispatchProposalId !== undefined;
    const mindSessionId = params.mindDispatch?.sourceMindSessionId ?? params.sourceMindSessionId;
    const inspection = await this.inspectSourceWorkspace(
      sourceSession,
      sourceMachine,
      isMindHandoff
        ? {
            actor: "mind",
            ...(mindSessionId !== undefined ? { sourceMindSessionId: mindSessionId } : {}),
          }
        : undefined,
    );

    const brief = await this.generateBrief(
      params,
      sourceSession,
      sourceMachine,
      targetMachine,
      targetProject,
      inspection,
    );
    if (params.expectedPrompt !== undefined && params.expectedPrompt !== brief.renderedPrompt)
      throw new KotoTransportError(
        createKotoError("invalid_request", "Handoff preview has changed", false),
      );
    const mergedWorkspace = brief.workspace;

    const handoffSource: HandoffSourceSummary = {
      sessionId: sourceSession.sessionId,
      machineId: sourceMachine.machineId,
      machineName: sourceMachine.name,
      harnessId: sourceSession.harnessId,
      title: sourceSession.title,
      projectId: sourceSession.projectId,
      ...(sourceSession.branch !== undefined ? { branch: sourceSession.branch } : {}),
      ...(sourceSession.worktreeId !== undefined ? { worktreeId: sourceSession.worktreeId } : {}),
    };

    const receiveParams: SessionHandoffReceiveParams = sessionHandoffReceiveParamsSchema.parse({
      targetProjectId: targetProject.projectId,
      targetHarnessId: params.targetHarnessId,
      handoffSource,
      brief,
      ...(params.title !== undefined ? { title: params.title } : {}),
      ...(params.runtimeMode !== undefined ? { runtimeMode: params.runtimeMode } : {}),
      ...(params.interactionMode !== undefined ? { interactionMode: params.interactionMode } : {}),
      ...(params.model !== undefined ? { model: params.model } : {}),
      ...(params.thinkingLevel !== undefined ? { thinkingLevel: params.thinkingLevel } : {}),
      origin: params.origin ?? "handoff",
      ...(params.sourceMindSessionId !== undefined
        ? { sourceMindSessionId: params.sourceMindSessionId }
        : {}),
      ...(params.sourceDispatchProposalId !== undefined
        ? { sourceDispatchProposalId: params.sourceDispatchProposalId }
        : {}),
      ...(params.mindDispatch !== undefined ? { mindDispatch: params.mindDispatch } : {}),
      ...(params.worktreeId !== undefined ? { worktreeId: params.worktreeId } : {}),
      ...(params.createWorktree !== undefined ? { createWorktree: params.createWorktree } : {}),
      ...(params.useMainWorkspace !== undefined
        ? { useMainWorkspace: params.useMainWorkspace }
        : {}),
      ...(params.autoStartTurn !== undefined ? { autoStartTurn: params.autoStartTurn } : {}),
    });

    const rawReceiveResult = await this.proxyRouter.forwardRpc({
      store: this.store,
      machineId: targetMachine.machineId,
      method: "session.handoff.receive",
      params: receiveParams as unknown as JsonObject,
      clientActionId: effectiveClientActionId,
    });

    const parsedReceive = sessionHandoffResultSchema.parse(rawReceiveResult);

    // Immediately index the new Coding Session in HubStore and broadcast session.created so Clients
    // see the cross-machine session & bidirectional lineage instantly without waiting for backfill.
    this.store.upsertSession(parsedReceive.session, this.now());
    this.onSessionCreated(parsedReceive.session);

    const warnings = buildWorkspaceWarnings({
      sourceMachineName: sourceMachine.name,
      sourceMachineOnline: inspection.sourceMachineOnline,
      workspaceVerified: inspection.workspaceVerified,
      workspace: mergedWorkspace,
    });

    return hubSessionHandoffResultSchema.parse({
      session: parsedReceive.session,
      brief: parsedReceive.brief,
      ...(parsedReceive.turn !== undefined ? { turn: parsedReceive.turn } : {}),
      sourceMachineOnline: inspection.sourceMachineOnline,
      workspaceVerified: inspection.workspaceVerified,
      warnings,
      hubEpochId: this.store.getEpochId(),
      hubSeq: this.store.getLatestSeq(),
    });
  }

  private requireSourceSession(sessionId: string, expectedMachineId?: string): CodingSession {
    const session = this.store.getSession(sessionId);
    if (session === undefined) {
      throw new KotoTransportError(
        createKotoError(
          "not_found",
          `Source Coding Session "${sessionId}" not found in Hub index`,
          false,
          {
            sessionId,
          },
        ),
      );
    }
    if (expectedMachineId !== undefined && session.machineId !== expectedMachineId) {
      throw new KotoTransportError(
        createKotoError(
          "invalid_request",
          `Source Coding Session "${sessionId}" belongs to machine "${session.machineId}", not "${expectedMachineId}"`,
          false,
          { sessionId, expectedMachineId, actualMachineId: session.machineId },
        ),
      );
    }
    return session;
  }

  private requireMachine(machineId: string, label: "Source" | "Target"): MachineState {
    const machine = this.store.getMachine(machineId);
    if (machine === undefined) {
      throw new KotoTransportError(
        createKotoError("not_found", `${label} Machine "${machineId}" not found in Hub`, false, {
          machineId,
        }),
      );
    }
    return machine;
  }

  private async inspectSourceWorkspace(
    sourceSession: CodingSession,
    sourceMachine: MachineState,
    mindAttribution?: {
      readonly actor: "mind";
      readonly sourceMindSessionId?: string;
    },
  ): Promise<{
    readonly sourceMachineOnline: boolean;
    readonly workspaceVerified: boolean;
    readonly workspace: HandoffWorkspaceSummary;
  }> {
    const persistedDiff = this.store.getSessionDiffSummary({
      sessionId: sourceSession.sessionId,
      machineId: sourceMachine.machineId,
    }).summary;

    const liveHandle = this.proxyRouter.getConnectedMachine(sourceMachine.machineId);
    const isConnected =
      liveHandle !== undefined &&
      liveHandle.mux.state === "open" &&
      liveHandle.status !== "offline";
    let sourceMachineOnline = isConnected;

    if (isConnected) {
      try {
        const rawGitStatus = await this.proxyRouter.forwardRpc({
          store: this.store,
          machineId: sourceMachine.machineId,
          method: "project.git.status",
          params: {
            projectId: sourceSession.projectId,
            sessionId: sourceSession.sessionId,
            ...(mindAttribution !== undefined ? { actor: mindAttribution.actor } : {}),
            ...(mindAttribution?.sourceMindSessionId !== undefined
              ? { sourceMindSessionId: mindAttribution.sourceMindSessionId }
              : {}),
          },
        });
        const gitStatus = projectGitStatusResultSchema.parse(rawGitStatus);
        if (mindAttribution !== undefined) {
          this.audit?.append({
            eventType: "source_read.allowed",
            outcome: "allowed",
            machineId: sourceMachine.machineId,
            projectId: sourceSession.projectId,
            sessionId: sourceSession.sessionId,
            ...(mindAttribution.sourceMindSessionId !== undefined
              ? { sourceMindSessionId: mindAttribution.sourceMindSessionId }
              : {}),
            actor: "mind",
            method: "project.git.status",
            nowMs: this.now(),
          });
        }
        const dirtySummary = formatGitStatusDirtySummary(gitStatus);
        const workspace: HandoffWorkspaceSummary = {
          cwd: gitStatus.cwd,
          ...(gitStatus.branch !== undefined
            ? { branch: gitStatus.branch }
            : sourceSession.branch !== undefined
              ? { branch: sourceSession.branch }
              : {}),
          isGitRepository: gitStatus.isGitRepository,
          isDirty: gitStatus.dirty,
          changedFilesCount: gitStatus.entries.length,
          ...(dirtySummary !== undefined ? { dirtySummary } : {}),
          ...(gitStatus.isGitRepository ? { unpushedCommitCount: gitStatus.ahead } : {}),
          ...(persistedDiff !== undefined && persistedDiff.files.length > 0
            ? { diffFiles: persistedDiff.files }
            : {}),
          sourceMachineOnline: true,
          workspaceVerified: true,
        };
        return {
          sourceMachineOnline: true,
          workspaceVerified: true,
          workspace,
        };
      } catch (err) {
        if (
          mindAttribution !== undefined &&
          isKotoTransportError(err) &&
          err.kotoError.code === "forbidden"
        ) {
          this.audit?.append({
            eventType: "source_read.denied",
            outcome: "denied",
            machineId: sourceMachine.machineId,
            projectId: sourceSession.projectId,
            sessionId: sourceSession.sessionId,
            ...(mindAttribution.sourceMindSessionId !== undefined
              ? { sourceMindSessionId: mindAttribution.sourceMindSessionId }
              : {}),
            actor: "mind",
            method: "project.git.status",
            reason: "machine_denied_source_read",
            nowMs: this.now(),
          });
        }
        const isConnectivityError =
          isKotoTransportError(err) &&
          (err.kotoError.code === "machine_disconnected" || err.kotoError.code === "timeout");
        if (isConnectivityError) {
          sourceMachineOnline = false;
        }
        // For non-connectivity git errors (e.g. deleted directory / git failure on an online Machine),
        // keep sourceMachineOnline = true while degrading cleanly with workspaceVerified = false.
      }
    }

    // Fallback: build from persisted Hub metadata + compact Diff summary, explicitly unverified
    const diffFiles = persistedDiff?.files;
    const workspace: HandoffWorkspaceSummary = {
      cwd: sourceSession.cwd,
      ...(persistedDiff?.branch !== undefined
        ? { branch: persistedDiff.branch }
        : sourceSession.branch !== undefined
          ? { branch: sourceSession.branch }
          : {}),
      isGitRepository: persistedDiff !== undefined || sourceSession.branch !== undefined,
      isDirty: (diffFiles?.length ?? 0) > 0,
      changedFilesCount: diffFiles?.length ?? 0,
      ...(diffFiles !== undefined && diffFiles.length > 0 ? { diffFiles } : {}),
      sourceMachineOnline,
      workspaceVerified: false,
    };

    return {
      sourceMachineOnline,
      workspaceVerified: false,
      workspace,
    };
  }
}
