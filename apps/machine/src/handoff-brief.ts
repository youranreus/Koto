import {
  type CodingSession,
  type EventFrame,
  type HandoffBrief,
  type HandoffTranscriptEntry,
  type HandoffWorkspaceSummary,
  type HarnessId,
  handoffBriefSchema,
  type SessionDiffFileSummary,
  sessionAssistantMessagePayloadSchema,
  sessionDiffUpdatedPayloadSchema,
  sessionToolCallPayloadSchema,
  sessionUserMessagePayloadSchema,
} from "@koto/protocol";

export const MAX_HANDOFF_TRANSCRIPT_ENTRIES = 16;
export const MAX_HANDOFF_ENTRY_CHARS = 1_200;
export const MAX_HANDOFF_PROMPT_CHARS = 12_000;

export interface BuildHandoffBriefInput {
  readonly sourceSession: CodingSession;
  readonly sourceEvents: readonly EventFrame[];
  readonly workspace: Omit<HandoffWorkspaceSummary, "diffFiles">;
  readonly targetHarnessId: HarnessId;
  readonly targetCwd: string;
  readonly targetBranch?: string;
  readonly sourceMachineId?: string;
  readonly sourceMachineName?: string;
  readonly targetMachineId?: string;
  readonly targetMachineName?: string;
  readonly note?: string;
  readonly generatedAt?: string;
}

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

export function extractHandoffTranscript(
  events: readonly EventFrame[],
  maxEntries: number = MAX_HANDOFF_TRANSCRIPT_ENTRIES,
): {
  readonly entries: HandoffTranscriptEntry[];
  readonly latestDiffFiles?: SessionDiffFileSummary[];
} {
  const rawEntries: HandoffTranscriptEntry[] = [];
  let latestDiffFiles: SessionDiffFileSummary[] | undefined;

  for (const frame of events) {
    switch (frame.event) {
      case "session.user_message": {
        const parsed = sessionUserMessagePayloadSchema.safeParse(frame.payload);
        if (parsed.success && parsed.data.text.trim().length > 0) {
          rawEntries.push({
            role: "user",
            text: truncateText(parsed.data.text, MAX_HANDOFF_ENTRY_CHARS),
            turnId: parsed.data.turnId,
            timestamp: frame.timestamp,
          });
        }
        break;
      }

      case "session.assistant_message": {
        const parsed = sessionAssistantMessagePayloadSchema.safeParse(frame.payload);
        if (parsed.success && parsed.data.text.trim().length > 0) {
          rawEntries.push({
            role: "assistant",
            text: truncateText(parsed.data.text, MAX_HANDOFF_ENTRY_CHARS),
            turnId: parsed.data.turnId,
            timestamp: frame.timestamp,
          });
        }
        break;
      }

      case "session.tool_call":
      case "session.tool_call.updated": {
        const parsed = sessionToolCallPayloadSchema.safeParse(frame.payload);
        if (
          parsed.success &&
          (parsed.data.toolCall.status === "completed" || parsed.data.toolCall.status === "failed")
        ) {
          const tool = parsed.data.toolCall;
          const summary = `[${tool.status}] ${tool.title}${tool.kind ? ` (${tool.kind})` : ""}`;
          rawEntries.push({
            role: "tool",
            text: truncateText(summary, 300),
            turnId: parsed.data.turnId,
            timestamp: frame.timestamp,
          });
        }
        break;
      }

      case "session.diff.updated": {
        const parsed = sessionDiffUpdatedPayloadSchema.safeParse(frame.payload);
        if (parsed.success && parsed.data.files.length > 0) {
          latestDiffFiles = parsed.data.files;
        }
        break;
      }

      default:
        break;
    }
  }

  const entries = rawEntries.length > maxEntries ? rawEntries.slice(-maxEntries) : rawEntries;
  return {
    entries,
    ...(latestDiffFiles !== undefined ? { latestDiffFiles } : {}),
  };
}

export function renderHandoffPrompt(input: {
  readonly sourceSession: CodingSession;
  readonly targetHarnessId: HarnessId;
  readonly targetCwd: string;
  readonly targetBranch?: string;
  readonly sourceMachineId?: string;
  readonly sourceMachineName?: string;
  readonly targetMachineId?: string;
  readonly targetMachineName?: string;
  readonly workspace: HandoffWorkspaceSummary;
  readonly recentTranscript: readonly HandoffTranscriptEntry[];
  readonly note?: string;
}): string {
  const sections: string[] = [];
  const isCrossMachine =
    input.sourceMachineId !== undefined &&
    input.targetMachineId !== undefined &&
    input.sourceMachineId !== input.targetMachineId;

  sections.push(
    [
      "# Structured Handoff Brief",
      "",
      isCrossMachine
        ? `You are continuing work handed off from another Machine's Koto Coding Session.`
        : `You are continuing work handed off from a prior Koto Coding Session.`,
      `- **Source Session**: ${input.sourceSession.title} (\`${input.sourceSession.sessionId}\`)`,
      ...(input.sourceMachineId !== undefined
        ? [
            `- **Source Machine**: ${input.sourceMachineName ?? input.sourceMachineId} (\`${input.sourceMachineId}\`)`,
          ]
        : []),
      ...(input.targetMachineId !== undefined
        ? [
            `- **Target Machine**: ${input.targetMachineName ?? input.targetMachineId} (\`${input.targetMachineId}\`)`,
          ]
        : []),
      `- **Source Harness**: ${harnessDisplayName(input.sourceSession.harnessId)} (\`${input.sourceSession.harnessId}\`)`,
      `- **Target Harness**: ${harnessDisplayName(input.targetHarnessId)} (\`${input.targetHarnessId}\`)`,
      `- **Source Working Directory**: \`${input.sourceSession.cwd}\``,
      ...(input.sourceSession.branch !== undefined
        ? [`- **Source Branch**: \`${input.sourceSession.branch}\``]
        : []),
      `- **Target Working Directory**: \`${input.targetCwd}\``,
      ...(input.targetBranch !== undefined
        ? [`- **Target Branch**: \`${input.targetBranch}\``]
        : []),
    ].join("\n"),
  );

  // Workspace status & uncommitted changes
  const wsLines: string[] = ["## Workspace & Git Status"];
  if (
    input.workspace.workspaceVerified === false ||
    input.workspace.sourceMachineOnline === false
  ) {
    wsLines.push(
      "- **WARNING (Source Machine Offline / Unverified Workspace)**: The source Machine was offline when this handoff was created, so live uncommitted changes and unpushed commits could NOT be verified. Context below is built from Hub's persisted transcript and compact Diff summary.",
    );
  }
  if (!input.workspace.isGitRepository) {
    wsLines.push("- Not a Git repository.");
  } else {
    wsLines.push(`- **Branch**: \`${input.workspace.branch ?? "(detached HEAD)"}\``);
    wsLines.push(
      input.workspace.isDirty
        ? `- **Uncommitted Changes**: YES (${input.workspace.changedFilesCount} file(s))${
            isCrossMachine ? " — NOT automatically synced to target Machine" : ""
          }`
        : "- **Uncommitted Changes**: Clean working tree",
    );
    if (input.workspace.unpushedCommitCount !== undefined) {
      wsLines.push(
        `- **Unpushed Commits**: ${input.workspace.unpushedCommitCount}${
          isCrossMachine && input.workspace.unpushedCommitCount > 0
            ? " — may not yet be pushed to remote or available on target Machine"
            : ""
        }`,
      );
    }
    if (input.workspace.dirtySummary) {
      wsLines.push("", "```text", input.workspace.dirtySummary, "```");
    }
  }
  if (input.workspace.diffFiles && input.workspace.diffFiles.length > 0) {
    wsLines.push("", "### Recent Diff Summary");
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

  // Optional user note / instructions
  const trimmedNote = input.note?.trim();
  if (trimmedNote && trimmedNote.length > 0) {
    sections.push(`## Handoff Instructions\n${trimmedNote}`);
  } else {
    sections.push(
      "## Handoff Instructions\nReview the handoff context above, briefly confirm your understanding of the current state, and continue the task.",
    );
  }

  const combined = sections.join("\n\n");
  return truncateText(combined, MAX_HANDOFF_PROMPT_CHARS);
}

export function buildHandoffBrief(input: BuildHandoffBriefInput): HandoffBrief {
  const { entries, latestDiffFiles } = extractHandoffTranscript(input.sourceEvents);
  const workspace: HandoffWorkspaceSummary = {
    ...input.workspace,
    ...(latestDiffFiles !== undefined ? { diffFiles: latestDiffFiles } : {}),
  };

  const trimmedNote = input.note?.trim();
  const sourceMachineId = input.sourceMachineId ?? input.sourceSession.machineId;
  const renderedPrompt = renderHandoffPrompt({
    sourceSession: input.sourceSession,
    targetHarnessId: input.targetHarnessId,
    targetCwd: input.targetCwd,
    ...(input.targetBranch !== undefined ? { targetBranch: input.targetBranch } : {}),
    sourceMachineId,
    ...(input.sourceMachineName !== undefined
      ? { sourceMachineName: input.sourceMachineName }
      : {}),
    ...(input.targetMachineId !== undefined ? { targetMachineId: input.targetMachineId } : {}),
    ...(input.targetMachineName !== undefined
      ? { targetMachineName: input.targetMachineName }
      : {}),
    workspace,
    recentTranscript: entries,
    ...(trimmedNote && trimmedNote.length > 0 ? { note: trimmedNote } : {}),
  });

  return handoffBriefSchema.parse({
    sourceSessionId: input.sourceSession.sessionId,
    sourceMachineId,
    ...(input.sourceMachineName !== undefined
      ? { sourceMachineName: input.sourceMachineName }
      : {}),
    ...(input.targetMachineId !== undefined ? { targetMachineId: input.targetMachineId } : {}),
    ...(input.targetMachineName !== undefined
      ? { targetMachineName: input.targetMachineName }
      : {}),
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
    workspace,
    recentTranscript: entries,
    ...(trimmedNote && trimmedNote.length > 0 ? { note: trimmedNote } : {}),
    renderedPrompt,
    generatedAt: input.generatedAt ?? new Date().toISOString(),
  });
}
