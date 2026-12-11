import { describe, expect, it } from "vitest";
import {
  codingSessionSchema,
  gitBranchInfoSchema,
  machineDirectorySnapshotSchema,
  machineEventTypeSchema,
  managedWorktreeSchema,
  projectBranchesListParamsSchema,
  projectBranchesListResultSchema,
  projectRegisterParamsSchema,
  projectSchema,
  projectUpdateParamsSchema,
  sessionCreateParamsSchema,
  worktreeCreatedPayloadSchema,
  worktreeCreateParamsSchema,
  worktreeCreateResultSchema,
  worktreeListParamsSchema,
  worktreeListResultSchema,
  worktreeRemovedPayloadSchema,
  worktreeRemoveParamsSchema,
  worktreeRemoveResultSchema,
  worktreeStatusSchema,
} from "./index.ts";

describe("@koto/protocol worktree and branch schemas", () => {
  it("validates ManagedWorktree, GitBranchInfo, and Project worktreeSetupCommand", () => {
    const project = projectSchema.parse({
      projectId: "proj-1",
      machineId: "machine-1",
      rootPath: "/Users/dev/Koto",
      name: "Koto",
      defaultBranch: "main",
      worktreeSetupCommand: "pnpm install --frozen-lockfile",
      createdAt: "2026-12-10T10:00:00.000Z",
      updatedAt: "2026-12-10T10:00:00.000Z",
    });
    expect(project.worktreeSetupCommand).toBe("pnpm install --frozen-lockfile");

    expect(
      projectRegisterParamsSchema.parse({
        rootPath: "/tmp/repo",
        worktreeSetupCommand: "npm ci",
      }).worktreeSetupCommand,
    ).toBe("npm ci");

    expect(
      projectUpdateParamsSchema.parse({
        projectId: "proj-1",
        worktreeSetupCommand: "",
      }).worktreeSetupCommand,
    ).toBe("");

    const branch = gitBranchInfoSchema.parse({
      name: "feat/worktree",
      isCurrent: true,
      isRemote: false,
      commitSha: "abc1234",
      upstream: "origin/feat/worktree",
      worktreePath: "/Users/dev/.koto/worktrees/proj-1/feat-worktree",
    });
    expect(branch.name).toBe("feat/worktree");

    const worktree = managedWorktreeSchema.parse({
      worktreeId: "wt-1",
      projectId: "proj-1",
      machineId: "machine-1",
      slug: "feat-worktree",
      path: "/Users/dev/.koto/worktrees/proj-1/feat-worktree",
      branch: "feat/worktree",
      baseBranch: "main",
      status: "active",
      isDirty: false,
      setupCommand: "pnpm install",
      setupExitCode: 0,
      setupOutput: "Done in 1.2s",
      createdAt: "2026-12-10T10:00:00.000Z",
      updatedAt: "2026-12-10T10:00:00.000Z",
    });
    expect(worktree.status).toBe("active");
    expect(worktreeStatusSchema.parse("removed")).toBe("removed");

    expect(machineEventTypeSchema.parse("worktree.created")).toBe("worktree.created");
    expect(machineEventTypeSchema.parse("worktree.removed")).toBe("worktree.removed");
    expect(worktreeCreatedPayloadSchema.parse({ worktree }).worktree.worktreeId).toBe("wt-1");
    expect(
      worktreeRemovedPayloadSchema.parse({
        worktreeId: "wt-1",
        projectId: "proj-1",
        machineId: "machine-1",
        path: worktree.path,
        branch: worktree.branch,
      }).worktreeId,
    ).toBe("wt-1");

    expect(
      machineDirectorySnapshotSchema.parse({
        epochId: "epoch-1",
        machineSeq: 3,
        machine: {
          machineId: "machine-1",
          name: "Dev Mac",
          platform: "darwin",
          arch: "arm64",
          status: "online",
          epochId: "epoch-1",
          machineSeq: 3,
          localCeiling: "read-only",
          maxRuntimeMode: "approval-required",
          mindMaxRuntimeMode: "approval-required",
          allowRemoteTerminal: false,
          startedAt: "2026-12-10T10:00:00.000Z",
        },
        projects: [project],
        worktrees: [worktree],
        generatedAt: "2026-12-10T10:01:00.000Z",
      }).worktrees,
    ).toHaveLength(1);
  });

  it("validates Worktree & Branch RPC params/results and CodingSession worktree bindings", () => {
    expect(projectBranchesListParamsSchema.parse({ projectId: "proj-1" }).projectId).toBe("proj-1");
    expect(
      projectBranchesListResultSchema.parse({
        projectId: "proj-1",
        isGitRepository: true,
        currentBranch: "main",
        defaultBranch: "main",
        branches: [{ name: "main", isCurrent: true, isRemote: false }],
      }).branches,
    ).toHaveLength(1);

    expect(
      worktreeListParamsSchema.parse({ projectId: "proj-1", includeDirtyStatus: true }),
    ).toEqual({
      projectId: "proj-1",
      includeDirtyStatus: true,
    });
    expect(
      worktreeListResultSchema.parse({
        worktrees: [],
        epochId: "epoch-1",
        machineSeq: 1,
      }).worktrees,
    ).toEqual([]);

    expect(
      worktreeCreateParamsSchema.parse({
        projectId: "proj-1",
        branch: "feat/new-branch",
        createBranch: true,
        baseBranch: "main",
      }).createBranch,
    ).toBe(true);

    const wt = managedWorktreeSchema.parse({
      worktreeId: "wt-2",
      projectId: "proj-1",
      machineId: "machine-1",
      slug: "feat-new-branch",
      path: "/Users/dev/.koto/worktrees/proj-1/feat-new-branch",
      branch: "feat/new-branch",
      status: "active",
      createdAt: "2026-12-10T10:00:00.000Z",
      updatedAt: "2026-12-10T10:00:00.000Z",
    });
    expect(
      worktreeCreateResultSchema.parse({
        worktree: wt,
        epochId: "epoch-1",
        machineSeq: 2,
      }).worktree.slug,
    ).toBe("feat-new-branch");

    expect(
      worktreeRemoveParamsSchema.parse({
        worktreeId: "wt-2",
        force: true,
        deleteBranch: false,
      }).force,
    ).toBe(true);
    expect(
      worktreeRemoveResultSchema.parse({
        worktreeId: "wt-2",
        projectId: "proj-1",
        removed: true,
        forced: true,
        epochId: "epoch-1",
        machineSeq: 3,
      }).forced,
    ).toBe(true);

    const createWithNewWorktree = sessionCreateParamsSchema.parse({
      projectId: "proj-1",
      harnessId: "codex",
      createWorktree: {
        branch: "feat/isolated",
        createBranch: true,
        baseBranch: "main",
      },
    });
    expect(createWithNewWorktree.createWorktree?.branch).toBe("feat/isolated");

    const createWithAutoBranchWorktree = sessionCreateParamsSchema.parse({
      projectId: "proj-1",
      harnessId: "antigravity",
      createWorktree: {
        createBranch: true,
        baseBranch: "main",
      },
    });
    expect(createWithAutoBranchWorktree.createWorktree?.branch).toBeUndefined();
    expect(createWithAutoBranchWorktree.createWorktree?.createBranch).toBe(true);

    expect(() =>
      worktreeCreateParamsSchema.parse({
        projectId: "proj-1",
        createBranch: true,
      }),
    ).toThrow();

    const createWithExistingWorktree = sessionCreateParamsSchema.parse({
      projectId: "proj-1",
      worktreeId: "wt-2",
    });
    expect(createWithExistingWorktree.worktreeId).toBe("wt-2");

    const session = codingSessionSchema.parse({
      sessionId: "sess-1",
      projectId: "proj-1",
      machineId: "machine-1",
      harnessId: "codex",
      title: "Isolated Session",
      cwd: wt.path,
      worktreeId: wt.worktreeId,
      worktreePath: wt.path,
      branch: wt.branch,
      status: "idle",
      runtimeMode: "approval-required",
      interactionMode: "default",
      origin: "user",
      capabilities: {
        resumeSession: true,
        loadSession: false,
        listSessions: false,
        cancelTurn: true,
        steerTurn: true,
        requestPermission: true,
        thinkingStream: true,
        planStream: true,
        diffStream: true,
        imageInput: false,
        embeddedContext: false,
        rewindCheckpoint: false,
      },
      sessionSeq: 0,
      queuedTurnCount: 0,
      pendingRuntimeRequestCount: 0,
      harnessLoaded: true,
      createdAt: "2026-12-10T10:00:00.000Z",
      updatedAt: "2026-12-10T10:00:00.000Z",
      lastActivityAt: "2026-12-10T10:00:00.000Z",
    });
    expect(session.worktreeId).toBe("wt-2");
    expect(session.branch).toBe("feat/new-branch");
  });
});
