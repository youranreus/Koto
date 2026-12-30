import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import {
  type EventFrame,
  type GitBranchInfo,
  type ManagedWorktree,
  type ProjectBranchesListResult,
  projectBranchesListResultSchema,
  type WorktreeCreateParams,
  type WorktreeCreateResult,
  type WorktreeListParams,
  type WorktreeListResult,
  type WorktreeRemoveParams,
  type WorktreeRemoveResult,
  worktreeCreateResultSchema,
  worktreeListResultSchema,
  worktreeRemoveResultSchema,
} from "@koto/protocol";
import { createKotoError, KotoTransportError } from "@koto/transport";
import type { MachineStore } from "./store.ts";

const execFileAsync = promisify(execFile);

export const DEFAULT_GIT_COMMAND_TIMEOUT_MS = 15_000;
export const DEFAULT_WORKTREE_SETUP_TIMEOUT_MS = 45_000;
export const MAX_SETUP_OUTPUT_BYTES = 16 * 1024;

export interface WorktreeManagerOptions {
  readonly store: MachineStore;
  readonly worktreesDir: string;
  readonly getEnv: () => NodeJS.ProcessEnv;
  readonly onMachineEvent: (event: EventFrame) => void;
  readonly gitTimeoutMs?: number;
  readonly setupCommandTimeoutMs?: number;
}

export interface WorktreeDirtyCheck {
  readonly existsOnDisk: boolean;
  readonly isDirty: boolean;
  readonly changedFilesCount: number;
  readonly dirtySummary: string;
}

interface GitExecResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
}

interface SetupCommandResult {
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  readonly output: string;
}

export function sanitizeWorktreeSlug(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/g, "");
  return cleaned.length > 0 ? cleaned : "wt";
}

export function generateAutoWorktreeBranch(options?: {
  readonly prompt?: string;
  readonly title?: string;
  readonly now?: Date;
  readonly suffix?: string;
}): string {
  const source = options?.prompt ?? options?.title ?? "";
  const firstLine = source
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  const asciiSlug =
    firstLine !== undefined
      ? firstLine
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-+|-+$/g, "")
          .slice(0, 32)
          .replace(/-+$/g, "")
      : "";
  const suffix = (options?.suffix ?? randomBytes(2).toString("hex"))
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .slice(0, 8);
  const safeSuffix = suffix.length > 0 ? suffix : "0001";

  if (asciiSlug.length >= 2) {
    return `koto/${asciiSlug}-${safeSuffix}`;
  }

  const now = options?.now ?? new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = [
    now.getUTCFullYear(),
    pad(now.getUTCMonth() + 1),
    pad(now.getUTCDate()),
    "-",
    pad(now.getUTCHours()),
    pad(now.getUTCMinutes()),
  ].join("");
  return `koto/${stamp}-${safeSuffix}`;
}

function validateExplicitSlug(slug: string): string {
  const trimmed = slug.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > 64 ||
    !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(trimmed) ||
    trimmed.includes("..")
  ) {
    throw new KotoTransportError(
      createKotoError(
        "invalid_request",
        `Invalid worktree slug "${slug}": must contain only letters, digits, '.', '_' or '-'`,
        false,
        { slug },
      ),
    );
  }
  return trimmed;
}

function assertSafeGitRefInput(name: string, field: string): string {
  const trimmed = name.trim();
  if (trimmed.length === 0 || trimmed.startsWith("-")) {
    throw new KotoTransportError(
      createKotoError("invalid_request", `Invalid Git ${field} "${name}"`, false, {
        [field]: name,
      }),
    );
  }
  return trimmed;
}

function truncateTail(input: string, maxBytes: number): string {
  const buf = Buffer.from(input, "utf8");
  if (buf.byteLength <= maxBytes) {
    return input;
  }
  return buf.subarray(buf.byteLength - maxBytes).toString("utf8");
}

function parsePorcelainWorktrees(stdout: string): Map<string, string> {
  // Maps short local branch name -> worktree path
  const branchToPath = new Map<string, string>();
  let currentPath: string | undefined;

  for (const line of stdout.split(stdout.includes("\0") ? "\0" : /\r?\n/)) {
    if (line.length === 0) {
      currentPath = undefined;
      continue;
    }
    if (line.startsWith("worktree ")) {
      currentPath = line.slice("worktree ".length);
    } else if (line.startsWith("branch ") && currentPath !== undefined) {
      const ref = line.slice("branch ".length).trim();
      const shortName = ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : ref;
      branchToPath.set(shortName, currentPath);
    }
  }

  return branchToPath;
}

export class WorktreeManager {
  private readonly store: MachineStore;
  private readonly worktreesDir: string;
  private readonly getEnv: () => NodeJS.ProcessEnv;
  private readonly onMachineEvent: (event: EventFrame) => void;
  private readonly gitTimeoutMs: number;
  private readonly setupCommandTimeoutMs: number;
  private readonly inFlightActions = new Map<string, Promise<unknown>>();

  constructor(options: WorktreeManagerOptions) {
    this.store = options.store;
    this.worktreesDir = resolve(options.worktreesDir);
    this.getEnv = options.getEnv;
    this.onMachineEvent = options.onMachineEvent;
    this.gitTimeoutMs = options.gitTimeoutMs ?? DEFAULT_GIT_COMMAND_TIMEOUT_MS;
    this.setupCommandTimeoutMs = options.setupCommandTimeoutMs ?? DEFAULT_WORKTREE_SETUP_TIMEOUT_MS;
  }

  private async runGit(
    cwd: string,
    args: readonly string[],
    timeoutMs: number = this.gitTimeoutMs,
  ): Promise<GitExecResult> {
    try {
      const { stdout, stderr } = await execFileAsync("git", ["-C", cwd, ...args], {
        env: this.getEnv(),
        encoding: "utf8",
        timeout: timeoutMs,
        maxBuffer: 4 * 1024 * 1024,
      });
      return { stdout, stderr, exitCode: 0 };
    } catch (err) {
      const e = err as {
        stdout?: string | Buffer;
        stderr?: string | Buffer;
        code?: number | string;
        killed?: boolean;
        signal?: string;
        message?: string;
      };
      const stdout = typeof e.stdout === "string" ? e.stdout : (e.stdout?.toString("utf8") ?? "");
      const stderr = typeof e.stderr === "string" ? e.stderr : (e.stderr?.toString("utf8") ?? "");
      if (e.killed || e.signal === "SIGTERM") {
        throw new KotoTransportError(
          createKotoError("timeout", `git ${args[0] ?? ""} timed out after ${timeoutMs}ms`, true, {
            args: [...args],
            timeoutMs,
          }),
        );
      }
      const exitCode = typeof e.code === "number" ? e.code : 1;
      return { stdout, stderr: stderr || e.message || "git command failed", exitCode };
    }
  }

  async isGitRepository(rootPath: string): Promise<boolean> {
    if (!existsSync(rootPath)) {
      return false;
    }
    const res = await this.runGit(rootPath, ["rev-parse", "--is-inside-work-tree"]);
    return res.exitCode === 0 && res.stdout.trim() === "true";
  }

  async getCurrentBranch(rootPath: string): Promise<string | undefined> {
    if (!existsSync(rootPath)) {
      return undefined;
    }
    const res = await this.runGit(rootPath, ["symbolic-ref", "--short", "HEAD"]);
    if (res.exitCode === 0) {
      const branch = res.stdout.trim();
      if (branch.length > 0) {
        return branch;
      }
    }
    return undefined;
  }

  /**
   * Throws a structured `conflict` (`reason: "worktree_dirty"`) error when the managed worktree
   * contains uncommitted changes on disk. Shared by `removeWorktree` and `session.delete` pre-checks.
   */
  async assertWorktreeClean(worktree: ManagedWorktree): Promise<WorktreeDirtyCheck> {
    const dirtyCheck = await this.inspectWorktreeDirty(worktree.path);
    if (dirtyCheck.isDirty) {
      throw new KotoTransportError(
        createKotoError(
          "conflict",
          `Managed Worktree "${worktree.slug}" has ${dirtyCheck.changedFilesCount} uncommitted change(s); confirm force removal to proceed`,
          false,
          {
            reason: "worktree_dirty",
            worktreeId: worktree.worktreeId,
            path: worktree.path,
            branch: worktree.branch,
            changedFilesCount: dirtyCheck.changedFilesCount,
            dirtySummary: dirtyCheck.dirtySummary,
          },
        ),
      );
    }
    return dirtyCheck;
  }

  async inspectWorktreeDirty(worktreePath: string): Promise<WorktreeDirtyCheck> {
    if (!existsSync(worktreePath)) {
      return {
        existsOnDisk: false,
        isDirty: false,
        changedFilesCount: 0,
        dirtySummary: "",
      };
    }

    const res = await this.runGit(worktreePath, [
      "status",
      "--porcelain=v1",
      "--untracked-files=all",
    ]);
    if (res.exitCode !== 0) {
      // If git status itself fails on an existing directory, treat as dirty to prevent silent data loss.
      return {
        existsOnDisk: true,
        isDirty: true,
        changedFilesCount: 1,
        dirtySummary: res.stderr.trim() || "Unable to inspect git status",
      };
    }

    const lines = res.stdout
      .split(/\r?\n/)
      .map((line) => line.trimEnd())
      .filter((line) => line.length > 0);
    const isDirty = lines.length > 0;
    const summaryLines = lines.slice(0, 10);
    const dirtySummary =
      lines.length > 10
        ? `${summaryLines.join("\n")}\n... (+${lines.length - 10} more)`
        : summaryLines.join("\n");

    return {
      existsOnDisk: true,
      isDirty,
      changedFilesCount: lines.length,
      dirtySummary,
    };
  }

  async inspectWorkspaceSummary(cwd: string): Promise<{
    readonly cwd: string;
    readonly branch?: string;
    readonly isGitRepository: boolean;
    readonly isDirty: boolean;
    readonly changedFilesCount: number;
    readonly dirtySummary?: string;
    readonly unpushedCommitCount?: number;
  }> {
    const isRepo = await this.isGitRepository(cwd);
    if (!isRepo) {
      return {
        cwd,
        isGitRepository: false,
        isDirty: false,
        changedFilesCount: 0,
      };
    }

    const [branch, dirty, unpushedRes] = await Promise.all([
      this.getCurrentBranch(cwd),
      this.inspectWorktreeDirty(cwd),
      this.runGit(cwd, ["rev-list", "--count", "@{upstream}..HEAD"]),
    ]);

    let unpushedCommitCount: number | undefined;
    if (unpushedRes.exitCode === 0) {
      const parsed = Number.parseInt(unpushedRes.stdout.trim(), 10);
      if (Number.isInteger(parsed) && parsed >= 0) {
        unpushedCommitCount = parsed;
      }
    }

    return {
      cwd,
      ...(branch !== undefined ? { branch } : {}),
      isGitRepository: true,
      isDirty: dirty.isDirty,
      changedFilesCount: dirty.changedFilesCount,
      ...(dirty.dirtySummary.length > 0 ? { dirtySummary: dirty.dirtySummary } : {}),
      ...(unpushedCommitCount !== undefined ? { unpushedCommitCount } : {}),
    };
  }

  async listProjectBranches(projectId: string): Promise<ProjectBranchesListResult> {
    const project = this.store.getProject(projectId);
    if (project === undefined) {
      throw new KotoTransportError(
        createKotoError("not_found", `Project "${projectId}" not found`, false, { projectId }),
      );
    }

    const isGitRepo = await this.isGitRepository(project.rootPath);
    if (!isGitRepo) {
      return projectBranchesListResultSchema.parse({
        projectId: project.projectId,
        isGitRepository: false,
        ...(project.defaultBranch !== undefined ? { defaultBranch: project.defaultBranch } : {}),
        branches: [],
      });
    }

    const [currentBranch, worktreeListRes, gitDirs, localRes, remoteRes] = await Promise.all([
      this.getCurrentBranch(project.rootPath),
      this.runGit(project.rootPath, ["worktree", "list", "--porcelain", "-z"]),
      this.runGit(project.rootPath, [
        "rev-parse",
        "--path-format=absolute",
        "--git-dir",
        "--git-common-dir",
      ]),
      this.runGit(project.rootPath, [
        "for-each-ref",
        "--sort=-committerdate",
        "--format=%(refname:short)\t%(objectname:short)\t%(upstream:short)",
        "refs/heads",
      ]),
      this.runGit(project.rootPath, [
        "for-each-ref",
        "--sort=-committerdate",
        "--format=%(refname:short)\t%(objectname:short)",
        "refs/remotes",
      ]),
    ]);

    const branchToWorktreePath =
      worktreeListRes.exitCode === 0
        ? parsePorcelainWorktrees(worktreeListRes.stdout)
        : new Map<string, string>();

    const branches: GitBranchInfo[] = [];

    if (localRes.exitCode === 0) {
      for (const line of localRes.stdout.split(/\r?\n/)) {
        if (line.trim().length === 0) continue;
        const [name, commitSha, upstream] = line.split("\t");
        if (!name) continue;
        const wtPath = branchToWorktreePath.get(name);
        branches.push({
          name,
          isCurrent: name === currentBranch,
          isRemote: false,
          ...(commitSha ? { commitSha } : {}),
          ...(upstream ? { upstream } : {}),
          ...(wtPath ? { worktreePath: wtPath } : {}),
        });
      }
    }

    if (remoteRes.exitCode === 0) {
      for (const line of remoteRes.stdout.split(/\r?\n/)) {
        if (line.trim().length === 0) continue;
        const [name, commitSha] = line.split("\t");
        if (!name || name.endsWith("/HEAD")) continue;
        branches.push({
          name,
          isCurrent: false,
          isRemote: true,
          ...(commitSha ? { commitSha } : {}),
        });
      }
    }

    const [gitDir, commonDir] = gitDirs.stdout.trimEnd().split("\n");
    return projectBranchesListResultSchema.parse({
      projectId: project.projectId,
      isGitRepository: true,
      ...(gitDirs.exitCode === 0 && commonDir && gitDir !== commonDir
        ? { isLinkedWorktree: true }
        : {}),
      ...(currentBranch !== undefined ? { currentBranch } : {}),
      ...(project.defaultBranch !== undefined
        ? { defaultBranch: project.defaultBranch }
        : currentBranch !== undefined
          ? { defaultBranch: currentBranch }
          : {}),
      branches,
    });
  }

  async listWorktrees(params: WorktreeListParams = {}): Promise<WorktreeListResult> {
    const records = this.store.listWorktrees(params.projectId);
    const includeDirty = params.includeDirtyStatus ?? true;

    let worktrees: ManagedWorktree[];
    if (includeDirty) {
      worktrees = await Promise.all(
        records.map(async (wt) => {
          const check = await this.inspectWorktreeDirty(wt.path);
          return {
            ...wt,
            isDirty: check.isDirty,
          };
        }),
      );
    } else {
      worktrees = records;
    }

    return worktreeListResultSchema.parse({
      ...(params.prepareDraft && params.projectId
        ? {
            draftWorkspaceId: this.store.reserveDraftWorkspace(
              params.projectId,
              params.draftWorktreeId,
            ),
          }
        : {}),
      worktrees,
      epochId: this.store.getEpochId(),
      machineSeq: this.store.getLatestSeq(),
    });
  }

  async createWorktree(
    params: WorktreeCreateParams,
    clientActionId?: string,
  ): Promise<WorktreeCreateResult> {
    const { result } = await this.createWorktreeWithMeta(params, clientActionId);
    return result;
  }

  async createWorktreeWithMeta(
    params: WorktreeCreateParams,
    clientActionId?: string,
  ): Promise<{ readonly result: WorktreeCreateResult; readonly createdBranch?: string }> {
    if (clientActionId !== undefined) {
      const cached = this.store.getCachedClientAction(clientActionId, "worktree.create");
      if (cached !== null) {
        return { result: worktreeCreateResultSchema.parse(cached) };
      }
      const key = `worktree.create:${clientActionId}`;
      const existing = this.inFlightActions.get(key);
      if (existing !== undefined) {
        return existing as Promise<{
          readonly result: WorktreeCreateResult;
          readonly createdBranch?: string;
        }>;
      }
      const promise = this.executeCreateWorktree(params, clientActionId).finally(() => {
        if (this.inFlightActions.get(key) === promise) {
          this.inFlightActions.delete(key);
        }
      });
      this.inFlightActions.set(key, promise);
      return promise;
    }
    return this.executeCreateWorktree(params, undefined);
  }

  private resolveManagedWorktreeLocation(
    projectId: string,
    branch: string,
    explicitSlug?: string,
  ): { readonly slug: string; readonly path: string } {
    const projectDir = resolve(this.worktreesDir, projectId);
    mkdirSync(projectDir, { recursive: true, mode: 0o755 });

    const baseSlug =
      explicitSlug !== undefined
        ? validateExplicitSlug(explicitSlug)
        : sanitizeWorktreeSlug(branch);

    let candidateSlug = baseSlug;
    let candidatePath = resolve(projectDir, candidateSlug);

    // Ensure strict containment under ~/.koto/worktrees/<project-id>/
    const rel = relative(projectDir, candidatePath);
    if (rel.startsWith("..") || rel === "" || rel.includes("/") || rel.includes("\\")) {
      throw new KotoTransportError(
        createKotoError("invalid_request", `Invalid worktree slug "${baseSlug}"`, false, {
          slug: baseSlug,
        }),
      );
    }

    if (explicitSlug !== undefined) {
      if (existsSync(candidatePath) || this.store.getWorktreeByPath(candidatePath) !== undefined) {
        throw new KotoTransportError(
          createKotoError(
            "conflict",
            `Managed Worktree slug "${candidateSlug}" already exists for this project`,
            false,
            { projectId, slug: candidateSlug, path: candidatePath },
          ),
        );
      }
      return { slug: candidateSlug, path: candidatePath };
    }

    let attempt = 0;
    while (existsSync(candidatePath) || this.store.getWorktreeByPath(candidatePath) !== undefined) {
      attempt += 1;
      const suffix = randomBytes(2).toString("hex");
      candidateSlug = `${baseSlug}-${suffix}`;
      candidatePath = resolve(projectDir, candidateSlug);
      if (attempt > 16) {
        throw new KotoTransportError(
          createKotoError("internal_error", "Failed to allocate unique worktree slug", true),
        );
      }
    }

    return { slug: candidateSlug, path: candidatePath };
  }

  private async executeCreateWorktree(
    params: WorktreeCreateParams,
    clientActionId?: string,
  ): Promise<{ readonly result: WorktreeCreateResult; readonly createdBranch?: string }> {
    const project = this.store.getProject(params.projectId);
    if (project === undefined) {
      throw new KotoTransportError(
        createKotoError("not_found", `Project "${params.projectId}" not found`, false, {
          projectId: params.projectId,
        }),
      );
    }

    if (!(await this.isGitRepository(project.rootPath))) {
      throw new KotoTransportError(
        createKotoError(
          "invalid_request",
          `Project "${project.name}" (${project.rootPath}) is not a Git repository`,
          false,
          { projectId: project.projectId, rootPath: project.rootPath },
        ),
      );
    }

    const branch = assertSafeGitRefInput(params.branch, "branch");
    if (params.existingPath) {
      const { branches } = await this.listProjectBranches(project.projectId);
      const path = branches.find((b) => !b.isRemote && b.name === branch)?.worktreePath;
      if (!path || path !== params.existingPath || path === project.rootPath || !existsSync(path))
        throw new KotoTransportError(createKotoError("conflict", "Worktree changed", false));
      const existing = this.store.getWorktreeByPath(path);
      if (existing?.status === "active" && existing.projectId === project.projectId)
        return {
          result: {
            worktree: existing,
            epochId: this.store.getEpochId(),
            machineSeq: this.store.getLatestSeq(),
          },
        };
      const id = "external-" + randomBytes(16).toString("hex");
      const outcome = this.store.createWorktreeRecord({
        worktreeId: id,
        projectId: project.projectId,
        path,
        branch,
        slug: id,
        ...(clientActionId ? { clientActionId } : {}),
      });
      if (outcome.event) this.onMachineEvent(outcome.event);
      return { result: worktreeCreateResultSchema.parse(outcome) };
    }
    const refCheck = await this.runGit(project.rootPath, ["check-ref-format", "--branch", branch]);
    if (refCheck.exitCode !== 0) {
      throw new KotoTransportError(
        createKotoError("invalid_request", `Invalid Git branch name "${branch}"`, false, {
          branch,
        }),
      );
    }

    let baseBranch: string | undefined;
    if (params.baseBranch !== undefined) {
      baseBranch = assertSafeGitRefInput(params.baseBranch, "baseBranch");
      const baseCheck = await this.runGit(project.rootPath, [
        "rev-parse",
        "--verify",
        "--quiet",
        `${baseBranch}^{commit}`,
      ]);
      if (baseCheck.exitCode !== 0) {
        throw new KotoTransportError(
          createKotoError("not_found", `Base branch or ref "${baseBranch}" does not exist`, false, {
            baseBranch,
          }),
        );
      }
    }

    const [localBranchRes, remoteBranchRes] = await Promise.all([
      this.runGit(project.rootPath, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`]),
      this.runGit(project.rootPath, [
        "show-ref",
        "--verify",
        "--quiet",
        `refs/remotes/origin/${branch}`,
      ]),
    ]);
    const localExists = localBranchRes.exitCode === 0;
    const remoteExists = remoteBranchRes.exitCode === 0;

    let gitArgs: string[];
    let createdBranch: string | undefined;
    if (params.createBranch === true) {
      if (localExists) {
        throw new KotoTransportError(
          createKotoError("conflict", `Branch "${branch}" already exists`, false, {
            projectId: project.projectId,
            branch,
          }),
        );
      }
      gitArgs = ["worktree", "add", "-b", branch];
      createdBranch = branch;
    } else if (params.createBranch === false) {
      if (localExists) {
        gitArgs = ["worktree", "add"];
      } else if (remoteExists) {
        gitArgs = ["worktree", "add", "--track", "-b", branch];
        createdBranch = branch;
      } else {
        throw new KotoTransportError(
          createKotoError("not_found", `Branch "${branch}" does not exist`, false, {
            projectId: project.projectId,
            branch,
          }),
        );
      }
    } else {
      // Auto mode: checkout existing local/remote branch if present, otherwise create new branch
      if (localExists) {
        gitArgs = ["worktree", "add"];
      } else if (remoteExists) {
        gitArgs = ["worktree", "add", "--track", "-b", branch];
        createdBranch = branch;
      } else {
        gitArgs = ["worktree", "add", "-b", branch];
        createdBranch = branch;
      }
    }

    const { slug, path: worktreePath } = this.resolveManagedWorktreeLocation(
      project.projectId,
      branch,
      params.slug,
    );

    if (gitArgs.includes("--track")) {
      gitArgs.push(worktreePath, `origin/${branch}`);
    } else if (gitArgs.includes("-b")) {
      gitArgs.push(worktreePath);
      if (baseBranch !== undefined) {
        gitArgs.push(baseBranch);
      }
    } else {
      gitArgs.push(worktreePath, branch);
    }

    const addRes = await this.runGit(project.rootPath, gitArgs);
    if (addRes.exitCode !== 0) {
      const stderr = addRes.stderr.trim();
      const isAlreadyUsed =
        stderr.includes("already used by worktree") || stderr.includes("already checked out");
      throw new KotoTransportError(
        createKotoError(
          isAlreadyUsed ? "conflict" : "internal_error",
          isAlreadyUsed
            ? `Branch "${branch}" is already checked out in another worktree`
            : `Failed to create Git worktree for branch "${branch}": ${stderr}`,
          false,
          {
            projectId: project.projectId,
            branch,
            path: worktreePath,
            stderr,
          },
        ),
      );
    }

    let setupCommand: string | undefined;
    let setupExitCode: number | undefined;
    let setupOutput: string | undefined;

    const shouldRunSetup = params.runSetupCommand ?? true;
    if (shouldRunSetup && project.worktreeSetupCommand !== undefined) {
      setupCommand = project.worktreeSetupCommand;
      const setupRes = await this.runWorktreeSetupCommand(
        setupCommand,
        worktreePath,
        project.rootPath,
        branch,
      );
      setupOutput = setupRes.output;
      if (setupRes.timedOut || setupRes.exitCode !== 0) {
        await this.cleanupFailedWorktree(project.rootPath, worktreePath, createdBranch);
        if (setupRes.timedOut) {
          throw new KotoTransportError(
            createKotoError(
              "timeout",
              `worktreeSetupCommand timed out after ${this.setupCommandTimeoutMs}ms`,
              true,
              {
                setupCommand,
                timeoutMs: this.setupCommandTimeoutMs,
                output: setupOutput,
              },
            ),
          );
        }
        throw new KotoTransportError(
          createKotoError(
            "internal_error",
            `worktreeSetupCommand exited with code ${setupRes.exitCode ?? -1}`,
            false,
            {
              setupCommand,
              exitCode: setupRes.exitCode ?? -1,
              output: setupOutput,
            },
          ),
        );
      }
      setupExitCode = setupRes.exitCode ?? 0;
    }

    let outcome: ReturnType<MachineStore["createWorktreeRecord"]>;
    try {
      outcome = this.store.createWorktreeRecord({
        projectId: project.projectId,
        slug,
        path: worktreePath,
        branch,
        ...(baseBranch !== undefined ? { baseBranch } : {}),
        ...(setupCommand !== undefined ? { setupCommand } : {}),
        ...(setupExitCode !== undefined ? { setupExitCode } : {}),
        ...(setupOutput !== undefined ? { setupOutput } : {}),
        ...(clientActionId !== undefined ? { clientActionId } : {}),
      });
    } catch (err) {
      await this.cleanupFailedWorktree(project.rootPath, worktreePath, createdBranch);
      throw err;
    }

    if (!outcome.deduplicated && outcome.event !== undefined) {
      this.onMachineEvent(outcome.event);
    }

    return {
      result: worktreeCreateResultSchema.parse({
        worktree: {
          ...outcome.worktree,
          isDirty: false,
        },
        epochId: outcome.epochId,
        machineSeq: outcome.machineSeq,
      }),
      ...(createdBranch !== undefined ? { createdBranch } : {}),
    };
  }

  private async runWorktreeSetupCommand(
    command: string,
    worktreePath: string,
    projectRootPath: string,
    branch: string,
  ): Promise<SetupCommandResult> {
    return new Promise((resolvePromise) => {
      const env: NodeJS.ProcessEnv = {
        ...this.getEnv(),
        KOTO_PROJECT_ROOT: projectRootPath,
        KOTO_WORKTREE_PATH: worktreePath,
        KOTO_WORKTREE_BRANCH: branch,
      };
      const isWindows = process.platform === "win32";
      const shell = isWindows ? "cmd.exe" : "/bin/sh";
      const shellArgs = isWindows ? ["/c", command] : ["-c", command];

      const child = spawn(shell, shellArgs, {
        cwd: worktreePath,
        env,
        stdio: ["ignore", "pipe", "pipe"],
        detached: !isWindows,
      });

      let output = "";
      let timedOut = false;
      let settled = false;
      let killTimer: NodeJS.Timeout | undefined;

      const appendChunk = (chunk: Buffer) => {
        output = truncateTail(output + chunk.toString("utf8"), MAX_SETUP_OUTPUT_BYTES);
      };

      child.stdout?.on("data", appendChunk);
      child.stderr?.on("data", appendChunk);

      const signalProcessTree = (signal: NodeJS.Signals) => {
        if (!isWindows && child.pid !== undefined) {
          try {
            process.kill(-child.pid, signal);
            return;
          } catch (err) {
            const code = (err as NodeJS.ErrnoException).code;
            if (code === "ESRCH") {
              return;
            }
          }
        }
        try {
          child.kill(signal);
        } catch {
          // Process already exited
        }
      };

      const timer = setTimeout(() => {
        timedOut = true;
        signalProcessTree("SIGTERM");
        killTimer = setTimeout(() => {
          if (!settled) {
            signalProcessTree("SIGKILL");
          }
        }, 2_000);
        killTimer.unref();
      }, this.setupCommandTimeoutMs);

      const finish = (exitCode: number | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (killTimer !== undefined) {
          clearTimeout(killTimer);
        }
        resolvePromise({
          exitCode,
          timedOut,
          output: output.trim(),
        });
      };

      child.once("error", (err) => {
        output = truncateTail(
          `${output}\n${err instanceof Error ? err.message : String(err)}`,
          MAX_SETUP_OUTPUT_BYTES,
        );
        finish(-1);
      });

      child.once("close", (code) => {
        finish(code);
      });
    });
  }

  private async cleanupFailedWorktree(
    projectRootPath: string,
    worktreePath: string,
    createdBranch?: string,
  ): Promise<void> {
    try {
      await this.runGit(projectRootPath, ["worktree", "remove", "--force", worktreePath]);
    } catch {
      // Fall through to filesystem cleanup
    }
    if (existsSync(worktreePath)) {
      try {
        rmSync(worktreePath, { recursive: true, force: true });
      } catch {
        // Best-effort cleanup
      }
    }
    try {
      await this.runGit(projectRootPath, ["worktree", "prune"]);
    } catch {
      // Best-effort prune
    }
    if (createdBranch !== undefined) {
      try {
        await this.runGit(projectRootPath, ["branch", "-D", "--", createdBranch]);
      } catch {
        // Best-effort branch cleanup
      }
    }
  }

  async removeWorktree(
    params: WorktreeRemoveParams,
    clientActionId?: string,
    options?: { readonly excludeSessionId?: string; readonly excludeBranches?: string[] },
  ): Promise<WorktreeRemoveResult> {
    if (clientActionId !== undefined) {
      const cached = this.store.getCachedClientAction(clientActionId, "worktree.remove");
      if (cached !== null) {
        const parsed = cached as {
          worktree: ManagedWorktree;
          epochId: string;
          machineSeq: number;
        };
        return worktreeRemoveResultSchema.parse({
          worktreeId: parsed.worktree.worktreeId,
          projectId: parsed.worktree.projectId,
          removed: true,
          forced: params.force ?? false,
          epochId: parsed.epochId,
          machineSeq: parsed.machineSeq,
        });
      }
    }

    if (params.worktreeId.startsWith("external-"))
      throw new KotoTransportError(createKotoError("forbidden", "External worktree", false));
    const worktree = this.store.getWorktree(params.worktreeId);
    if (worktree === undefined) {
      throw new KotoTransportError(
        createKotoError("not_found", `Managed Worktree "${params.worktreeId}" not found`, false, {
          worktreeId: params.worktreeId,
        }),
      );
    }

    const force = params.force ?? false;

    // Prevent removing a worktree that has an actively running Coding Session unless forced
    const boundSessions = this.store.listSessionsByWorktree(worktree.worktreeId);
    const activeSessions = boundSessions.filter(
      (s) =>
        s.sessionId !== options?.excludeSessionId &&
        !options?.excludeBranches?.includes(s.sessionId) &&
        (s.status === "running" || s.status === "awaiting_approval"),
    );
    if (activeSessions.length > 0 && !force) {
      throw new KotoTransportError(
        createKotoError(
          "conflict",
          `Managed Worktree "${worktree.slug}" is in use by ${activeSessions.length} active Coding Session(s)`,
          false,
          {
            reason: "worktree_in_use",
            worktreeId: worktree.worktreeId,
            activeSessionIds: activeSessions.map((s) => s.sessionId),
          },
        ),
      );
    }

    // Mandatory dirty check before removal (ADR-0004 / Issue #31)
    const dirtyCheck = force
      ? await this.inspectWorktreeDirty(worktree.path)
      : await this.assertWorktreeClean(worktree);

    const project = this.store.getProject(worktree.projectId);
    if (project !== undefined && (await this.isGitRepository(project.rootPath))) {
      if (dirtyCheck.existsOnDisk) {
        const removeArgs = force
          ? ["worktree", "remove", "--force", worktree.path]
          : ["worktree", "remove", worktree.path];
        const removeRes = await this.runGit(project.rootPath, removeArgs);
        if (removeRes.exitCode !== 0) {
          if (!force) {
            throw new KotoTransportError(
              createKotoError(
                "conflict",
                `Failed to remove Git worktree "${worktree.slug}": ${removeRes.stderr.trim()}`,
                false,
                {
                  reason: "worktree_remove_failed",
                  worktreeId: worktree.worktreeId,
                  stderr: removeRes.stderr.trim(),
                },
              ),
            );
          }
          rmSync(worktree.path, { recursive: true, force: true });
        }
      }

      // Always prune git worktree metadata so .git/worktrees stays clean
      await this.runGit(project.rootPath, ["worktree", "prune"]);

      if (params.deleteBranch === true) {
        const branchDeleteFlag = force ? "-D" : "-d";
        await this.runGit(project.rootPath, ["branch", branchDeleteFlag, worktree.branch]).catch(
          () => {},
        );
      }
    } else if (existsSync(worktree.path)) {
      rmSync(worktree.path, { recursive: true, force: true });
    }

    const outcome = this.store.removeWorktreeRecord({
      worktreeId: worktree.worktreeId,
      ...(clientActionId !== undefined ? { clientActionId } : {}),
    });

    if (!outcome.deduplicated && outcome.event !== undefined) {
      this.onMachineEvent(outcome.event);
    }

    // Clean up empty project worktrees parent directory if nothing remains
    const projectWorktreeDir = join(this.worktreesDir, worktree.projectId);
    if (existsSync(projectWorktreeDir)) {
      try {
        const remaining = this.store.listWorktrees(worktree.projectId);
        if (remaining.length === 0) {
          rmSync(projectWorktreeDir, { recursive: false });
        }
      } catch {
        // Non-empty or already removed — ignore
      }
    }

    return worktreeRemoveResultSchema.parse({
      worktreeId: worktree.worktreeId,
      projectId: worktree.projectId,
      removed: true,
      forced: force,
      epochId: outcome.epochId,
      machineSeq: outcome.machineSeq,
    });
  }
}
