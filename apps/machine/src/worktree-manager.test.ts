import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EventFrame } from "@koto/protocol";
import { isKotoTransportError } from "@koto/transport";
import { afterEach, describe, expect, it } from "vitest";
import { MachineStore } from "./store.ts";
import {
  generateAutoWorktreeBranch,
  sanitizeWorktreeSlug,
  WorktreeManager,
} from "./worktree-manager.ts";

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function initGitRepo(repoDir: string, initialBranch = "main"): void {
  mkdirSync(repoDir, { recursive: true });
  execFileSync("git", ["init", "-b", initialBranch], { cwd: repoDir, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Koto Test"], { cwd: repoDir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "test@koto.local"], {
    cwd: repoDir,
    stdio: "ignore",
  });
  writeFileSync(join(repoDir, "README.md"), "# Koto Test Repo\n", "utf8");
  execFileSync("git", ["add", "README.md"], { cwd: repoDir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "initial commit"], { cwd: repoDir, stdio: "ignore" });
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("WorktreeManager on real Git repositories", () => {
  it("sanitizes branch names into safe slugs", () => {
    expect(sanitizeWorktreeSlug("feat/Worktree_Support#31")).toBe("feat-worktree-support-31");
    expect(sanitizeWorktreeSlug("///")).toBe("wt");
  });

  it("generates safe auto worktree branch names from prompt or timestamp", () => {
    expect(
      generateAutoWorktreeBranch({
        prompt: "Fix Composer IME Enter handling\nSecond line ignored",
        suffix: "ab12",
      }),
    ).toBe("koto/fix-composer-ime-enter-handling-ab12");

    expect(
      generateAutoWorktreeBranch({
        prompt: "重构新建画布与上下文条",
        now: new Date("2026-12-11T10:25:00.000Z"),
        suffix: "cd34",
      }),
    ).toBe("koto/20261211-1025-cd34");

    expect(
      generateAutoWorktreeBranch({
        now: new Date("2026-12-11T08:05:00.000Z"),
        suffix: "ef56",
      }),
    ).toBe("koto/20261211-0805-ef56");
  });

  it("lists branches, creates managed worktrees under worktrees/<projectId>/<slug>, runs setup command, and enforces dirty-check removal", async () => {
    const baseDir = createTempDir("koto-wt-mgr-");
    const repoDir = join(baseDir, "repo");
    const worktreesDir = join(baseDir, "worktrees");
    initGitRepo(repoDir, "main");

    // Add a second local branch
    execFileSync("git", ["branch", "existing-feature"], { cwd: repoDir, stdio: "ignore" });

    const store = new MachineStore({
      dbPath: join(baseDir, "machine.db"),
      machineId: "machine-1",
    });
    const emittedEvents: EventFrame[] = [];

    try {
      const { project } = store.registerProject({
        rootPath: repoDir,
        name: "TestRepo",
        defaultBranch: "main",
        worktreeSetupCommand:
          'printf "setup-ok:%s:%s" "$KOTO_WORKTREE_BRANCH" "$(basename "$KOTO_PROJECT_ROOT")" > .koto-setup.txt && echo "setup done"',
      });

      const manager = new WorktreeManager({
        store,
        worktreesDir,
        getEnv: () => process.env,
        onMachineEvent: (event) => emittedEvents.push(event),
      });

      // 1. List branches
      const branchesRes = await manager.listProjectBranches(project.projectId);
      expect(branchesRes.isGitRepository).toBe(true);
      expect(branchesRes.currentBranch).toBe("main");
      expect(branchesRes.branches.map((b) => b.name)).toEqual(
        expect.arrayContaining(["main", "existing-feature"]),
      );

      // 2. Create managed worktree with new branch + setup command
      const created = await manager.createWorktree(
        {
          projectId: project.projectId,
          branch: "feat/isolated-loop",
          createBranch: true,
          baseBranch: "main",
        },
        "wt-create-1",
      );

      expect(created.worktree.slug).toBe("feat-isolated-loop");
      expect(created.worktree.path).toBe(
        join(worktreesDir, project.projectId, "feat-isolated-loop"),
      );
      expect(created.worktree.branch).toBe("feat/isolated-loop");
      expect(created.worktree.setupExitCode).toBe(0);
      expect(created.worktree.setupOutput).toContain("setup done");
      expect(existsSync(created.worktree.path)).toBe(true);

      // Verify setup command ran inside worktree with expected env
      const markerPath = join(created.worktree.path, ".koto-setup.txt");
      expect(readFileSync(markerPath, "utf8")).toBe("setup-ok:feat/isolated-loop:repo");

      // Clean up untracked marker so worktree starts clean
      rmSync(markerPath);

      // Verify idempotency on clientActionId
      const replayed = await manager.createWorktree(
        {
          projectId: project.projectId,
          branch: "feat/isolated-loop",
          createBranch: true,
        },
        "wt-create-1",
      );
      expect(replayed.worktree.worktreeId).toBe(created.worktree.worktreeId);

      // Verify worktree.created event emitted
      expect(emittedEvents.some((e) => e.event === "worktree.created")).toBe(true);

      // Verify git branch inside worktree
      const checkedOutBranch = execFileSync("git", ["symbolic-ref", "--short", "HEAD"], {
        cwd: created.worktree.path,
        encoding: "utf8",
      }).trim();
      expect(checkedOutBranch).toBe("feat/isolated-loop");

      // 3. Modify a file to make worktree dirty -> non-forced remove MUST be rejected
      writeFileSync(join(created.worktree.path, "dirty.txt"), "uncommitted change\n", "utf8");

      const listedDirty = await manager.listWorktrees({
        projectId: project.projectId,
        includeDirtyStatus: true,
      });
      expect(listedDirty.worktrees).toHaveLength(1);
      expect(listedDirty.worktrees[0]?.isDirty).toBe(true);

      let dirtyErr: unknown;
      try {
        await manager.removeWorktree({ worktreeId: created.worktree.worktreeId, force: false });
      } catch (err) {
        dirtyErr = err;
      }
      expect(isKotoTransportError(dirtyErr)).toBe(true);
      if (isKotoTransportError(dirtyErr)) {
        expect(dirtyErr.code).toBe("conflict");
        expect(dirtyErr.kotoError.details?.reason).toBe("worktree_dirty");
        expect(dirtyErr.kotoError.details?.changedFilesCount).toBe(1);
      }
      expect(existsSync(created.worktree.path)).toBe(true);

      // 4. Forced removal cleans up dirty worktree & git metadata
      const removed = await manager.removeWorktree(
        { worktreeId: created.worktree.worktreeId, force: true },
        "wt-remove-1",
      );
      expect(removed.removed).toBe(true);
      expect(removed.forced).toBe(true);
      expect(existsSync(created.worktree.path)).toBe(false);
      expect(emittedEvents.some((e) => e.event === "worktree.removed")).toBe(true);

      // Verify git worktree list no longer references the removed path
      const porcelain = execFileSync("git", ["worktree", "list", "--porcelain"], {
        cwd: repoDir,
        encoding: "utf8",
      });
      expect(porcelain).not.toContain(created.worktree.path);

      // 5. Checkout existing branch into a clean worktree and remove without force
      const existingWt = await manager.createWorktree({
        projectId: project.projectId,
        branch: "existing-feature",
        createBranch: false,
        runSetupCommand: false,
      });
      expect(existingWt.worktree.branch).toBe("existing-feature");
      const cleanRemoved = await manager.removeWorktree({
        worktreeId: existingWt.worktree.worktreeId,
      });
      expect(cleanRemoved.removed).toBe(true);
      expect(cleanRemoved.forced).toBe(false);
      expect(existsSync(existingWt.worktree.path)).toBe(false);
    } finally {
      store.close();
    }
  });

  it("rolls back worktree creation when worktreeSetupCommand fails or times out", async () => {
    const baseDir = createTempDir("koto-wt-setup-fail-");
    const repoDir = join(baseDir, "repo");
    const worktreesDir = join(baseDir, "worktrees");
    initGitRepo(repoDir, "main");

    const store = new MachineStore({
      dbPath: join(baseDir, "machine.db"),
      machineId: "machine-1",
    });

    try {
      const { project } = store.registerProject({
        rootPath: repoDir,
        name: "FailingSetupRepo",
        worktreeSetupCommand: 'echo "failing setup" >&2; exit 42',
      });

      const manager = new WorktreeManager({
        store,
        worktreesDir,
        getEnv: () => process.env,
        onMachineEvent: () => {},
        setupCommandTimeoutMs: 300,
      });

      // Non-zero exit should clean up worktree and newly created branch, then throw
      await expect(
        manager.createWorktree({
          projectId: project.projectId,
          branch: "feat/setup-fail",
          createBranch: true,
        }),
      ).rejects.toMatchObject({
        code: "internal_error",
      });
      expect(existsSync(join(worktreesDir, project.projectId, "feat-setup-fail"))).toBe(false);
      expect(store.listWorktrees(project.projectId)).toHaveLength(0);
      expect(() =>
        execFileSync("git", ["show-ref", "--verify", "--quiet", "refs/heads/feat/setup-fail"], {
          cwd: repoDir,
        }),
      ).toThrow();

      // Retrying with the same branch name after fixing/skipping setup MUST succeed
      const retriedAfterFail = await manager.createWorktree({
        projectId: project.projectId,
        branch: "feat/setup-fail",
        createBranch: true,
        runSetupCommand: false,
      });
      expect(retriedAfterFail.worktree.branch).toBe("feat/setup-fail");
      await manager.removeWorktree({ worktreeId: retriedAfterFail.worktree.worktreeId });

      // Timeout should clean up worktree and newly created branch, then throw timeout error.
      // Use a compound command so shells that exec-optimize a single command still fork a child
      // process, verifying that the entire process group is terminated on timeout.
      store.updateProject({
        projectId: project.projectId,
        worktreeSetupCommand: "sleep 5; echo should-not-run",
      });

      await expect(
        manager.createWorktree({
          projectId: project.projectId,
          branch: "feat/setup-timeout",
          createBranch: true,
        }),
      ).rejects.toMatchObject({
        code: "timeout",
      });
      expect(existsSync(join(worktreesDir, project.projectId, "feat-setup-timeout"))).toBe(false);
      expect(store.listWorktrees(project.projectId)).toHaveLength(0);
      expect(() =>
        execFileSync("git", ["show-ref", "--verify", "--quiet", "refs/heads/feat/setup-timeout"], {
          cwd: repoDir,
        }),
      ).toThrow();

      // Retrying with the same branch name after timeout rollback MUST succeed
      const retriedAfterTimeout = await manager.createWorktree({
        projectId: project.projectId,
        branch: "feat/setup-timeout",
        createBranch: true,
        runSetupCommand: false,
      });
      expect(retriedAfterTimeout.worktree.branch).toBe("feat/setup-timeout");
      await manager.removeWorktree({ worktreeId: retriedAfterTimeout.worktree.worktreeId });

      // Rollback on a pre-existing branch (createBranch: false) must NOT delete the existing branch
      execFileSync("git", ["branch", "pre-existing-branch"], { cwd: repoDir, stdio: "ignore" });
      store.updateProject({
        projectId: project.projectId,
        worktreeSetupCommand: "exit 1",
      });
      await expect(
        manager.createWorktree({
          projectId: project.projectId,
          branch: "pre-existing-branch",
          createBranch: false,
        }),
      ).rejects.toMatchObject({
        code: "internal_error",
      });
      expect(() =>
        execFileSync("git", ["show-ref", "--verify", "--quiet", "refs/heads/pre-existing-branch"], {
          cwd: repoDir,
        }),
      ).not.toThrow();
    } finally {
      store.close();
    }
  });

  it("handles non-git projects cleanly and rejects invalid branch/slug inputs", async () => {
    const baseDir = createTempDir("koto-wt-nongit-");
    const nonGitDir = join(baseDir, "plain-folder");
    mkdirSync(nonGitDir, { recursive: true });
    const repoDir = join(baseDir, "repo");
    initGitRepo(repoDir, "main");

    const store = new MachineStore({
      dbPath: join(baseDir, "machine.db"),
      machineId: "machine-1",
    });

    try {
      const { project: plainProject } = store.registerProject({
        rootPath: nonGitDir,
        name: "PlainFolder",
      });
      const { project: gitProject } = store.registerProject({
        rootPath: repoDir,
        name: "GitRepo",
      });

      const manager = new WorktreeManager({
        store,
        worktreesDir: join(baseDir, "worktrees"),
        getEnv: () => process.env,
        onMachineEvent: () => {},
      });

      const branches = await manager.listProjectBranches(plainProject.projectId);
      expect(branches.isGitRepository).toBe(false);
      expect(branches.branches).toEqual([]);

      await expect(
        manager.createWorktree({
          projectId: plainProject.projectId,
          branch: "feat/x",
        }),
      ).rejects.toMatchObject({ code: "invalid_request" });

      await expect(
        manager.createWorktree({
          projectId: gitProject.projectId,
          branch: "--orphan",
        }),
      ).rejects.toMatchObject({ code: "invalid_request" });

      await expect(
        manager.createWorktree({
          projectId: gitProject.projectId,
          branch: "feat/ok",
          slug: "../escape",
        }),
      ).rejects.toMatchObject({ code: "invalid_request" });
    } finally {
      store.close();
    }
  });
});

it("desktop draft uses the existing Git checkout without taking ownership of its files", async () => {
  const base = createTempDir("koto-draft-tree-");
  const repo = join(base, "repo");
  initGitRepo(repo);
  const path = join(base, "external");
  execFileSync("git", ["worktree", "add", "-b", "feature/draft", path], {
    cwd: repo,
    stdio: "ignore",
  });
  const store = new MachineStore({ dbPath: join(base, "db"), machineId: "machine-1" });
  try {
    const {
      project: { projectId },
    } = store.registerProject({ rootPath: repo, name: "TestRepo" });
    const manager = new WorktreeManager({
      store,
      worktreesDir: join(base, "managed"),
      getEnv: () => process.env,
      onMachineEvent: () => {},
    });
    const existingPath = (await manager.listProjectBranches(projectId)).branches.find(
      (b) => b.name === "feature/draft",
    )!.worktreePath!;
    const { worktree } = await manager.createWorktree({
      projectId,
      branch: "feature/draft",
      existingPath,
    });
    const { draftWorkspaceId } = await manager.listWorktrees({
      projectId,
      prepareDraft: true,
      draftWorktreeId: worktree.worktreeId,
    });
    expect(store.draftWorkspace(draftWorkspaceId!)?.cwd).toBe(existingPath);
    expect(store.getSession(draftWorkspaceId!)).toBeUndefined();
    await expect(
      manager.removeWorktree({ worktreeId: worktree.worktreeId, force: true }),
    ).rejects.toThrow();
    expect(existsSync(path)).toBe(true);
  } finally {
    store.close();
  }
});
