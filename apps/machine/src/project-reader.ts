import { execFile } from "node:child_process";
import { constants, lstatSync, readdirSync, realpathSync, statSync, watch } from "node:fs";
import { type FileHandle, open } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import {
  type ProjectDirectoryListParams,
  type ProjectDirectoryListResult,
  type ProjectFileChunkParams,
  type ProjectFileChunkResult,
  type ProjectFileReadParams,
  type ProjectFileReadResult,
  type ProjectGitStatusEntry,
  type ProjectGitStatusParams,
  type ProjectGitStatusResult,
  type ProjectSearchParams,
  projectFileReadResultSchema,
  projectGitStatusResultSchema,
} from "@koto/protocol";
import { createKotoError, KotoTransportError } from "@koto/transport";
import { readSourceChunk, readSourcePage } from "./source-page.ts";
import type { MachineStore } from "./store.ts";
import { WorkspaceSearches } from "./workspace-search.ts";

const execFileAsync = promisify(execFile);

export const DEFAULT_PROJECT_READ_GIT_TIMEOUT_MS = 15_000;

/**
 * Standard VCS and OS metadata entries hidden by default in file trees
 * (aligned with VS Code / Cursor `files.exclude` and Zed `file_scan_exclusions`).
 */
export const DEFAULT_HIDDEN_DIRECTORY_ENTRIES: ReadonlySet<string> = new Set([
  ".git",
  ".svn",
  ".hg",
  ".jj",
  "CVS",
  ".DS_Store",
  "Thumbs.db",
  "desktop.ini",
]);

export interface ProjectReadManagerOptions {
  readonly store: MachineStore;
  readonly getEnv: () => NodeJS.ProcessEnv;
  readonly gitTimeoutMs?: number;
}

function withSourceFileErrors<T>(operation: () => T): T {
  try {
    return operation();
  } catch (error) {
    return sourceFileError(error);
  }
}

function sourceFileError(error: unknown): never {
  const code = (error as NodeJS.ErrnoException)?.code;
  if (code === "EACCES" || code === "EPERM") {
    throw new KotoTransportError(
      createKotoError("forbidden", "Permission denied reading source", false),
    );
  }
  if (code === "ENOENT" || code === "ENOTDIR") {
    throw new KotoTransportError(createKotoError("not_found", "Source path not found", false));
  }
  throw error;
}

function isOutsideRoot(realRoot: string, targetPath: string): boolean {
  const rel = relative(realRoot, targetPath);
  return (
    rel.length === 0 ||
    rel === "." ||
    rel === ".." ||
    rel.startsWith("../") ||
    rel.startsWith("..\\") ||
    isAbsolute(rel)
  );
}

function parseBranchHeader(headerLine: string): {
  readonly branch?: string;
  readonly upstream?: string;
  readonly ahead: number;
  readonly behind: number;
} {
  // Format examples:
  // "## main"
  // "## main...origin/main"
  // "## main...origin/main [ahead 2, behind 1]"
  // "## No commits yet on main"
  // "## HEAD (no branch)"
  const body = headerLine.startsWith("## ") ? headerLine.slice(3).trim() : headerLine.trim();
  if (body.length === 0 || body.startsWith("HEAD (no branch)")) {
    return { ahead: 0, behind: 0 };
  }
  const unbornMatch = /^No commits yet on (.+)$/.exec(body);
  if (unbornMatch?.[1] !== undefined) {
    return { branch: unbornMatch[1].trim(), ahead: 0, behind: 0 };
  }

  let ahead = 0;
  let behind = 0;
  let branchPart = body;

  const bracketIdx = body.lastIndexOf(" [");
  if (bracketIdx !== -1 && body.endsWith("]")) {
    const trackingMeta = body.slice(bracketIdx + 2, -1);
    branchPart = body.slice(0, bracketIdx);
    const aheadMatch = /ahead (\d+)/.exec(trackingMeta);
    const behindMatch = /behind (\d+)/.exec(trackingMeta);
    if (aheadMatch?.[1] !== undefined) {
      ahead = Number.parseInt(aheadMatch[1], 10);
    }
    if (behindMatch?.[1] !== undefined) {
      behind = Number.parseInt(behindMatch[1], 10);
    }
  }

  const dotsIdx = branchPart.indexOf("...");
  if (dotsIdx !== -1) {
    const branch = branchPart.slice(0, dotsIdx).trim();
    const upstream = branchPart.slice(dotsIdx + 3).trim();
    return {
      ...(branch.length > 0 ? { branch } : {}),
      ...(upstream.length > 0 ? { upstream } : {}),
      ahead,
      behind,
    };
  }

  return {
    ...(branchPart.length > 0 ? { branch: branchPart } : {}),
    ahead,
    behind,
  };
}

// Pass true to verify registration without a client-supplied path.
export function resolveTargetDirectory(
  store: MachineStore,
  projectId: string,
  sessionId?: string,
  expectedCwd?: string | true,
): {
  readonly projectId: string;
  readonly machineId: string;
  readonly cwd: string;
} {
  const project = store.getProject(projectId);
  if (project === undefined) {
    throw new KotoTransportError(
      createKotoError("not_found", `Project "${projectId}" not found`, false, { projectId }),
    );
  }

  let cwd = project.rootPath;
  let worktreeId: string | undefined;
  if (sessionId !== undefined) {
    const session = store.getSession(sessionId) ?? store.draftWorkspace?.(sessionId);
    if (session === undefined) {
      throw new KotoTransportError(
        createKotoError("not_found", `Coding Session "${sessionId}" not found`, false, {
          sessionId,
        }),
      );
    }
    if (session.projectId !== project.projectId) {
      throw new KotoTransportError(
        createKotoError(
          "invalid_request",
          `Coding Session "${sessionId}" does not belong to Project "${projectId}"`,
          false,
          { projectId, sessionId },
        ),
      );
    }
    cwd = session.cwd;
    worktreeId = session.worktreeId;
    if (expectedCwd !== undefined) {
      const tree = worktreeId ? store.getWorktree(worktreeId) : undefined;
      if (
        project.machineId !== store.machineId ||
        session.machineId !== project.machineId ||
        (worktreeId
          ? !tree ||
            tree.machineId !== project.machineId ||
            tree.projectId !== projectId ||
            tree.status !== "active" ||
            tree.path !== cwd
          : project.rootPath !== cwd)
      )
        throw new KotoTransportError(
          createKotoError("conflict", "Workspace registration changed", false),
        );
    }
  }

  const actualCwd = withSourceFileErrors(() => realpathSync(cwd));
  // Check every path component, allowing only macOS system aliases.
  const registered =
    process.platform === "darwin"
      ? resolve(cwd).replace(/^\/(tmp|var|etc)(?=\/|$)/, "/private/$1")
      : resolve(cwd);
  if (
    expectedCwd !== undefined &&
    ((expectedCwd !== true && expectedCwd !== cwd) ||
      registered !== actualCwd ||
      !withSourceFileErrors(() => store.verifyOrBindDirectory(projectId, worktreeId, actualCwd)))
  ) {
    throw new KotoTransportError(createKotoError("conflict", "Workspace changed", false));
  }
  return {
    projectId: project.projectId,
    machineId: project.machineId,
    cwd: actualCwd,
  };
}

// Prevent inherited repository overrides and Git discovery above the registered root.
export function workspaceGitEnv(cwd: string, source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  if (lstatSync(resolve(cwd, ".git"), { throwIfNoEntry: false })?.isSymbolicLink())
    throw new KotoTransportError(createKotoError("conflict", "Workspace changed", false));
  const env: NodeJS.ProcessEnv = { ...source, GIT_CEILING_DIRECTORIES: dirname(cwd) };
  for (const key of [
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_COMMON_DIR",
    "GIT_INDEX_FILE",
    "GIT_OBJECT_DIRECTORY",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  ])
    delete env[key];
  return env;
}

export class ProjectReadManager {
  private readonly store: MachineStore;
  private readonly getEnv: () => NodeJS.ProcessEnv;
  private readonly gitTimeoutMs: number;

  constructor(options: ProjectReadManagerOptions) {
    this.store = options.store;
    this.getEnv = options.getEnv;
    this.gitTimeoutMs = options.gitTimeoutMs ?? DEFAULT_PROJECT_READ_GIT_TIMEOUT_MS;
  }

  readonly searches = new WorkspaceSearches();

  async searchProject(params: ProjectSearchParams) {
    const resolveTarget = () =>
      resolveTargetDirectory(this.store, params.projectId, params.sessionId, params.expectedCwd);
    const result = await this.searches.run(resolveTarget(), params);
    if (params.expectedCwd) resolveTarget();
    return result;
  }

  // One short-lived observer per authorized workspace. Only signal invalidation:
  // clients re-authorize each read, including after a timeout or a dropped event.
  private readonly watches = new Map<string, Promise<{ changed: boolean }>>();
  async watchDirectory(params: ProjectDirectoryListParams) {
    const { cwd } = resolveTargetDirectory(
      this.store,
      params.projectId,
      params.sessionId,
      params.expectedCwd,
    );
    if (params.path !== "." || !params.expectedCwd)
      throw new KotoTransportError(
        createKotoError("invalid_request", "Invalid workspace watch", false),
      );
    const pending = this.watches.get(cwd);
    if (pending) return pending;
    if (this.watches.size >= 32) return { changed: false };
    const observation = new Promise<{ changed: boolean }>((resolve) => {
      const observer = watch(
        cwd,
        { recursive: process.platform === "darwin", persistent: false },
        (_, name) => {
          if (name?.startsWith(".git/") && name !== ".git/HEAD" && name !== ".git/index") return;
          finish(true);
        },
      );
      const timeout = setTimeout(() => finish(false), 4000);
      function finish(changed: boolean) {
        clearTimeout(timeout);
        observer.close();
        resolve({ changed });
      }
      observer.once("error", () => finish(false));
    }).finally(() => this.watches.delete(cwd));
    this.watches.set(cwd, observation);
    return observation;
  }

  listDirectory(params: ProjectDirectoryListParams): ProjectDirectoryListResult {
    const { cwd, machineId } = resolveTargetDirectory(
      this.store,
      params.projectId,
      params.sessionId,
      params.expectedCwd,
    );
    const path = params.path;
    if (
      isAbsolute(path) ||
      path.includes("\0") ||
      path.includes("\\") ||
      path.split("/").includes("..")
    ) {
      throw new KotoTransportError(
        createKotoError("forbidden", "Invalid workspace directory", false),
      );
    }
    const directory = withSourceFileErrors(() => realpathSync(resolve(cwd, path)));
    if (directory !== cwd && isOutsideRoot(cwd, directory)) {
      throw new KotoTransportError(
        createKotoError("forbidden", "Directory outside workspace", false),
      );
    }
    const entries = withSourceFileErrors(() => readdirSync(directory, { withFileTypes: true }))
      .filter(
        (entry) =>
          !DEFAULT_HIDDEN_DIRECTORY_ENTRIES.has(entry.name) &&
          !entry.name.startsWith("._") &&
          (entry.isDirectory() || entry.isFile() || entry.isSymbolicLink()),
      )
      .map((entry) => ({ name: entry.name, directory: entry.isDirectory() }))
      .sort((a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name));
    return { projectId: params.projectId, sessionId: params.sessionId, path, machineId, entries };
  }

  readFileChunk(
    params: ProjectFileChunkParams,
    metadataOnly = false,
    options?: { allowOutsideWorkspace?: boolean },
  ): Promise<ProjectFileChunkResult> {
    return this.withFile(
      params,
      async (file, path, machineId) => ({
        projectId: params.projectId,
        sessionId: params.sessionId,
        machineId,
        path,
        ...(await readSourceChunk(file, params, metadataOnly)),
      }),
      options,
    );
  }

  readHtmlFile(
    session: { sessionId: string; projectId: string; cwd: string },
    path: string,
    limit: number,
  ) {
    const { sessionId, projectId, cwd } = session;
    return this.withFile({ sessionId, projectId, expectedCwd: cwd, path }, async (file) => {
      const { size } = await file.stat();
      if (size > limit)
        throw Error(
          /\.html?$/i.test(path) ? "HTML 内容超过 2 MiB。" : "页面和资源总计超过 50 MiB。",
        );
      const bytes = Buffer.alloc(size);
      let offset = 0;
      while (offset < size) {
        const { bytesRead } = await file.read(bytes, offset, size - offset, offset);
        if (!bytesRead) throw Error("文件已更改，请重试。");
        offset += bytesRead;
      }
      if ((await file.stat()).size !== size) throw Error("文件已更改，请重试。");
      return bytes;
    });
  }

  readProjectFile(params: ProjectFileReadParams): Promise<ProjectFileReadResult> {
    return this.withFile(
      params,
      async (file, path, machineId) =>
        projectFileReadResultSchema.parse({
          projectId: params.projectId,
          machineId,
          path,
          ...(await readSourcePage(file, { ...params, path })),
        }),
      { allowOutsideWorkspace: false },
    );
  }

  private async withFile<T>(
    params: {
      projectId: string;
      sessionId?: string | undefined;
      path: string;
      expectedCwd?: string;
    },
    read: (file: FileHandle, path: string, machineId: string) => Promise<T>,
    options?: { allowOutsideWorkspace?: boolean },
  ): Promise<T> {
    const allowOutsideWorkspace = options?.allowOutsideWorkspace === true;
    const target = resolveTargetDirectory(
      this.store,
      params.projectId,
      params.sessionId,
      params.expectedCwd,
    );
    const rawPath = params.path;

    if (
      rawPath.trim().length === 0 ||
      rawPath.includes("\0") ||
      (!allowOutsideWorkspace && (isAbsolute(rawPath) || rawPath.startsWith("~"))) ||
      (allowOutsideWorkspace && (rawPath === "~" || rawPath.includes("\\")))
    ) {
      throw new KotoTransportError(
        createKotoError("invalid_request", `Invalid relative file path "${params.path}"`, false, {
          path: params.path,
        }),
      );
    }

    const normalizedInput = allowOutsideWorkspace
      ? rawPath.startsWith("~/")
        ? join(homedir(), rawPath.slice(2))
        : rawPath
      : rawPath.replaceAll("\\", "/");
    const candidatePath = resolve(target.cwd, normalizedInput);
    if (!allowOutsideWorkspace && isOutsideRoot(target.cwd, candidatePath)) {
      throw new KotoTransportError(
        createKotoError(
          "forbidden",
          `Requested path "${params.path}" escapes registered project root`,
          false,
          { projectId: target.projectId, path: params.path },
        ),
      );
    }

    // Resolve every symlink component and re-verify containment when restricted.
    const realFilePath = withSourceFileErrors(() => realpathSync(candidatePath));
    if (!allowOutsideWorkspace && isOutsideRoot(target.cwd, realFilePath)) {
      throw new KotoTransportError(
        createKotoError(
          "forbidden",
          `Requested path "${params.path}" resolves outside registered project root via symlink`,
          false,
          { projectId: target.projectId, path: params.path },
        ),
      );
    }

    const st = withSourceFileErrors(() => statSync(realFilePath));
    if (!st.isFile()) {
      throw new KotoTransportError(
        createKotoError("invalid_request", `Path "${params.path}" is not a regular file`, false, {
          directory: st.isDirectory(),
          projectId: target.projectId,
          path: params.path,
        }),
      );
    }

    const file = await open(
      realFilePath,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    ).catch(sourceFileError);
    try {
      const opened = await file.stat();
      if (st.dev !== opened.dev || st.ino !== opened.ino) {
        throw new KotoTransportError(
          createKotoError("conflict", "File changed while opening", false),
        );
      }
      // Clients verify the original path on every chunk, including a relative
      // symlink inside the workspace. Source RPCs retain canonical paths.
      const path = allowOutsideWorkspace
        ? rawPath
        : relative(target.cwd, realFilePath).replaceAll("\\", "/");
      const result = await read(file, path, target.machineId);
      if (params.expectedCwd)
        resolveTargetDirectory(this.store, params.projectId, params.sessionId, params.expectedCwd);
      if (
        params.expectedCwd &&
        withSourceFileErrors(() => {
          const current = statSync(candidatePath);
          return (
            realpathSync(candidatePath) !== realFilePath ||
            current.dev !== opened.dev ||
            current.ino !== opened.ino
          );
        })
      )
        throw new KotoTransportError(createKotoError("conflict", "Source changed", false));
      return result;
    } finally {
      await file.close();
    }
  }

  async getProjectGitStatus(params: ProjectGitStatusParams): Promise<ProjectGitStatusResult> {
    const target = resolveTargetDirectory(this.store, params.projectId, params.sessionId, true);
    const generatedAt = new Date().toISOString();
    const env = workspaceGitEnv(target.cwd, this.getEnv());

    const insideCheck = await this.execGit(["rev-parse", "--show-toplevel"], target.cwd, env);
    if (insideCheck.exitCode !== 0 || insideCheck.stdout.replace(/\n$/, "") !== target.cwd) {
      return projectGitStatusResultSchema.parse({
        projectId: target.projectId,
        machineId: target.machineId,
        cwd: target.cwd,
        isGitRepository: false,
        ahead: 0,
        behind: 0,
        dirty: false,
        stagedCount: 0,
        unstagedCount: 0,
        untrackedCount: 0,
        entries: [],
        generatedAt,
      });
    }

    const statusRun = await this.execGit(["status", "--porcelain=v1", "-b", "-z"], target.cwd, env);
    if (statusRun.exitCode !== 0) {
      throw new KotoTransportError(
        createKotoError(
          "internal_error",
          `git status failed: ${statusRun.stderr.trim() || `exit code ${statusRun.exitCode}`}`,
          true,
          { projectId: target.projectId, cwd: target.cwd },
        ),
      );
    }

    const tokens = statusRun.stdout.split("\0");
    let branchInfo: ReturnType<typeof parseBranchHeader> = { ahead: 0, behind: 0 };
    const entries: ProjectGitStatusEntry[] = [];
    let stagedCount = 0;
    let unstagedCount = 0;
    let untrackedCount = 0;

    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i];
      if (token === undefined || token.length === 0) {
        continue;
      }
      if (i === 0 && token.startsWith("## ")) {
        branchInfo = parseBranchHeader(token);
        continue;
      }
      if (token.length < 4) {
        continue;
      }

      const x = token[0] ?? " ";
      const y = token[1] ?? " ";
      const filePath = token.slice(3);
      if (filePath.length === 0) {
        continue;
      }

      let previousPath: string | undefined;
      if (x === "R" || x === "C" || y === "R" || y === "C") {
        const oldPath = tokens[i + 1];
        if (oldPath !== undefined && oldPath.length > 0) {
          previousPath = oldPath;
          i += 1;
        }
      }

      const untracked = x === "?" && y === "?";
      const staged = !untracked && x !== " " && x !== "!";
      const unstaged = !untracked && y !== " " && y !== "!";

      if (untracked) {
        untrackedCount += 1;
      }
      if (staged) {
        stagedCount += 1;
      }
      if (unstaged) {
        unstagedCount += 1;
      }

      entries.push({
        path: filePath,
        ...(previousPath !== undefined ? { previousPath } : {}),
        indexStatus: x,
        worktreeStatus: y,
        staged,
        unstaged,
        untracked,
      });
    }

    let ahead = branchInfo.ahead;
    if (ahead === 0 && branchInfo.upstream === undefined && branchInfo.branch !== undefined) {
      const remotesRun = await this.execGit(["remote"], target.cwd, env);
      if (remotesRun.exitCode === 0 && remotesRun.stdout.trim().length > 0) {
        const unpushedRun = await this.execGit(
          ["rev-list", "--count", "HEAD", "--not", "--remotes"],
          target.cwd,
          env,
        );
        if (unpushedRun.exitCode === 0) {
          const parsedAhead = Number.parseInt(unpushedRun.stdout.trim(), 10);
          if (Number.isFinite(parsedAhead) && parsedAhead > 0) {
            ahead = parsedAhead;
          }
        }
      }
    }

    resolveTargetDirectory(this.store, params.projectId, params.sessionId, true);
    return projectGitStatusResultSchema.parse({
      projectId: target.projectId,
      machineId: target.machineId,
      cwd: target.cwd,
      isGitRepository: true,
      ...(branchInfo.branch !== undefined ? { branch: branchInfo.branch } : {}),
      ...(branchInfo.upstream !== undefined ? { upstream: branchInfo.upstream } : {}),
      ahead,
      behind: branchInfo.behind,
      dirty: entries.length > 0,
      stagedCount,
      unstagedCount,
      untrackedCount,
      entries,
      generatedAt,
    });
  }

  private async execGit(
    args: readonly string[],
    cwd: string,
    env: NodeJS.ProcessEnv,
  ): Promise<{ readonly stdout: string; readonly stderr: string; readonly exitCode: number }> {
    try {
      const { stdout, stderr } = await execFileAsync("git", [...args], {
        cwd,
        env,
        timeout: this.gitTimeoutMs,
        maxBuffer: 4 * 1024 * 1024,
      });
      return { stdout, stderr, exitCode: 0 };
    } catch (err) {
      const execErr = err as { stdout?: string; stderr?: string; code?: number | string };
      return {
        stdout: typeof execErr.stdout === "string" ? execErr.stdout : "",
        stderr:
          typeof execErr.stderr === "string"
            ? execErr.stderr
            : err instanceof Error
              ? err.message
              : String(err),
        exitCode: typeof execErr.code === "number" ? execErr.code : 1,
      };
    }
  }
}
