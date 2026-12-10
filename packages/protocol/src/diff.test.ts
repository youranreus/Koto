import { describe, expect, it } from "vitest";
import {
  buildProtocolJsonSchema,
  diffViewModeSchema,
  gitDiffFileSummarySchema,
  gitFileActionSchema,
  gitFileScopeSchema,
  sessionDiffPatchParamsSchema,
  sessionDiffPatchResultSchema,
  sessionDiffSummaryParamsSchema,
  sessionDiffSummaryResultSchema,
  sessionDiffUpdatedPayloadSchema,
  sessionGitCheckoutParamsSchema,
  sessionGitCheckoutResultSchema,
  sessionGitCommitPushParamsSchema,
  sessionGitCommitPushResultSchema,
  sessionGitFileActionParamsSchema,
  sessionGitFileActionResultSchema,
} from "./index.ts";

describe("diff & file-level git schemas", () => {
  it("parses git file scopes, actions, and view modes", () => {
    expect(gitFileScopeSchema.parse("all")).toBe("all");
    expect(gitFileScopeSchema.parse("staged")).toBe("staged");
    expect(gitFileScopeSchema.parse("unstaged")).toBe("unstaged");

    expect(gitFileActionSchema.parse("stage")).toBe("stage");
    expect(gitFileActionSchema.parse("unstage")).toBe("unstage");
    expect(gitFileActionSchema.parse("discard")).toBe("discard");

    expect(diffViewModeSchema.parse("split")).toBe("split");
    expect(diffViewModeSchema.parse("unified")).toBe("unified");
  });

  it("validates session diff summary, patch, and git file action RPC payloads", () => {
    const fileSummary = gitDiffFileSummarySchema.parse({
      path: "src/app.ts",
      status: "modified",
      staged: false,
      unstaged: true,
      untracked: false,
      additions: 4,
      deletions: 1,
      diffHash: "a".repeat(64),
    });

    const summaryParams = sessionDiffSummaryParamsSchema.parse({ sessionId: "sess-1" });
    expect(summaryParams.sessionId).toBe("sess-1");

    const summaryResult = sessionDiffSummaryResultSchema.parse({
      sessionId: "sess-1",
      cwd: "/tmp/repo",
      branch: "main",
      isGitRepository: true,
      diffHash: "b".repeat(64),
      files: [fileSummary],
      totalAdditions: 4,
      totalDeletions: 1,
      stagedCount: 0,
      unstagedCount: 1,
      generatedAt: "2026-04-12T10:00:00.000Z",
    });
    expect(summaryResult.files).toHaveLength(1);

    const patchParams = sessionDiffPatchParamsSchema.parse({
      sessionId: "sess-1",
      diffHash: "a".repeat(64),
      path: "src/app.ts",
      scope: "all",
    });
    expect(patchParams.scope).toBe("all");

    const patchResult = sessionDiffPatchResultSchema.parse({
      sessionId: "sess-1",
      diffHash: "a".repeat(64),
      path: "src/app.ts",
      scope: "all",
      patch: "diff --git a/src/app.ts b/src/app.ts\n",
      isBinary: false,
      truncated: false,
      byteLength: 35,
      generatedAt: "2026-04-12T10:00:00.000Z",
    });
    expect(patchResult.isBinary).toBe(false);

    const actionParams = sessionGitFileActionParamsSchema.parse({
      sessionId: "sess-1",
      path: "src/app.ts",
      action: "discard",
      confirmDiscard: true,
    });
    expect(actionParams.confirmDiscard).toBe(true);

    const actionResult = sessionGitFileActionResultSchema.parse({
      sessionId: "sess-1",
      path: "src/app.ts",
      action: "discard",
      summary: summaryResult,
      epochId: "epoch-1",
      sessionSeq: 12,
    });
    expect(actionResult.sessionSeq).toBe(12);
  });

  it("allows session.diff.updated without turnId for manual git operations", () => {
    const payload = sessionDiffUpdatedPayloadSchema.parse({
      sessionId: "sess-1",
      diffHash: "c".repeat(64),
      files: [],
      totalAdditions: 0,
      totalDeletions: 0,
      updatedAt: "2026-04-12T10:00:00.000Z",
    });
    expect(payload.turnId).toBeUndefined();
  });

  it("exports all diff and git schemas into JSON Schema $defs", () => {
    const schema = buildProtocolJsonSchema();
    const defs = schema.$defs as Record<string, unknown>;
    for (const defName of [
      "GitFileScope",
      "GitFileAction",
      "DiffViewMode",
      "GitDiffFileSummary",
      "SessionDiffSummaryParams",
      "SessionDiffSummaryResult",
      "SessionDiffPatchParams",
      "SessionDiffPatchResult",
      "SessionGitFileActionParams",
      "SessionGitFileActionResult",
      "SessionGitCommitPushParams",
      "SessionGitCommitPushResult",
      "SessionGitCheckoutParams",
      "SessionGitCheckoutResult",
    ]) {
      expect(defs[defName]).toBeDefined();
    }
  });

  it("validates commit-and-push and checkout RPC schemas", () => {
    const commitParams = sessionGitCommitPushParamsSchema.parse({
      sessionId: "sess-1",
      message: "feat: implement popover actions",
      stageAll: true,
      push: true,
    });
    expect(commitParams.stageAll).toBe(true);
    expect(() =>
      sessionGitCommitPushParamsSchema.parse({ sessionId: "sess-1", message: "" }),
    ).toThrow();

    const summary = sessionDiffSummaryResultSchema.parse({
      sessionId: "sess-1",
      cwd: "/tmp/repo",
      branch: "main",
      isGitRepository: true,
      diffHash: "d".repeat(64),
      files: [],
      totalAdditions: 0,
      totalDeletions: 0,
      stagedCount: 0,
      unstagedCount: 0,
      generatedAt: "2026-04-12T10:00:00.000Z",
    });

    const commitResult = sessionGitCommitPushResultSchema.parse({
      sessionId: "sess-1",
      branch: "main",
      commitSha: "abcdef1234567890",
      commitMessage: "feat: implement popover actions",
      stagedFilesCount: 2,
      pushed: true,
      remote: "origin",
      upstream: "origin/main",
      summary,
      epochId: "epoch-1",
      sessionSeq: 15,
    });
    expect(commitResult.pushed).toBe(true);

    const checkoutParams = sessionGitCheckoutParamsSchema.parse({
      sessionId: "sess-1",
      branch: "feature/popover",
      createBranch: true,
    });
    expect(checkoutParams.createBranch).toBe(true);

    const checkoutResult = sessionGitCheckoutResultSchema.parse({
      sessionId: "sess-1",
      cwd: "/tmp/repo",
      previousBranch: "main",
      branch: "feature/popover",
      summary,
      epochId: "epoch-1",
      machineSeq: 8,
      sessionSeq: 16,
    });
    expect(checkoutResult.branch).toBe("feature/popover");
  });
});
