import { execFile } from "node:child_process";
import { closeSync, openSync, readdirSync, readSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { promisify } from "node:util";
import {
  PROJECT_FILE_READ_MAX_BYTES,
  PROJECT_FILE_READ_MAX_LINES,
  type ProjectDirectoryListParams,
  type ProjectDirectoryListResult,
  type ProjectFileReadParams,
  type ProjectFileReadResult,
  type ProjectGitStatusEntry,
  type ProjectGitStatusParams,
  type ProjectGitStatusResult,
  projectFileReadResultSchema,
  projectGitStatusResultSchema,
} from "@koto/protocol";
import { createKotoError, KotoTransportError } from "@koto/transport";
import type { MachineStore } from "./store.ts";

const execFileAsync = promisify(execFile);

export const DEFAULT_PROJECT_READ_GIT_TIMEOUT_MS = 15_000;
const MAX_SOURCE_SCAN_BYTES = 2 * 1024 * 1024; // 2 MiB hard read cap per RPC

export interface ProjectReadManagerOptions {
  readonly store: MachineStore;
  readonly getEnv: () => NodeJS.ProcessEnv;
  readonly gitTimeoutMs?: number;
}

function truncateUtf8ToBytes(
  text: string,
  maxBytes: number,
): {
  readonly text: string;
  readonly truncated: boolean;
  readonly byteLength: number;
} {
  const buf = Buffer.from(text, "utf8");
  if (buf.byteLength <= maxBytes) {
    return { text, truncated: false, byteLength: buf.byteLength };
  }
  // Walk backwards from maxBytes to avoid splitting a multi-byte UTF-8 sequence.
  let cut = maxBytes;
  while (cut > 0 && ((buf[cut] ?? 0) & 0xc0) === 0x80) {
    cut -= 1;
  }
  const sliced = buf.subarray(0, cut).toString("utf8");
  return {
    text: sliced,
    truncated: true,
    byteLength: Buffer.byteLength(sliced, "utf8"),
  };
}

function withSourceFileErrors<T>(operation: () => T): T {
  try {
    return operation();
  } catch (error) {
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

export class ProjectReadManager {
  private readonly store: MachineStore;
  private readonly getEnv: () => NodeJS.ProcessEnv;
  private readonly gitTimeoutMs: number;

  constructor(options: ProjectReadManagerOptions) {
    this.store = options.store;
    this.getEnv = options.getEnv;
    this.gitTimeoutMs = options.gitTimeoutMs ?? DEFAULT_PROJECT_READ_GIT_TIMEOUT_MS;
  }

  private resolveTargetDirectory(
    projectId: string,
    sessionId?: string,
  ): {
    readonly projectId: string;
    readonly machineId: string;
    readonly cwd: string;
  } {
    const project = this.store.getProject(projectId);
    if (project === undefined) {
      throw new KotoTransportError(
        createKotoError("not_found", `Project "${projectId}" not found`, false, { projectId }),
      );
    }

    let cwd = project.rootPath;
    if (sessionId !== undefined) {
      const session = this.store.getSession(sessionId);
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
    }

    return {
      projectId: project.projectId,
      machineId: project.machineId,
      cwd: withSourceFileErrors(() => realpathSync(cwd)),
    };
  }

  listDirectory(params: ProjectDirectoryListParams): ProjectDirectoryListResult {
    const { cwd, machineId } = this.resolveTargetDirectory(params.projectId, params.sessionId);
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
      .filter((entry) => entry.isDirectory() || entry.isFile() || entry.isSymbolicLink())
      .map((entry) => ({ name: entry.name, directory: entry.isDirectory() }))
      .sort((a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name));
    return { ...params, machineId, entries };
  }

  readProjectFile(params: ProjectFileReadParams): ProjectFileReadResult {
    const target = this.resolveTargetDirectory(params.projectId, params.sessionId);
    const rawPath = params.path;

    if (
      rawPath.trim().length === 0 ||
      rawPath.includes("\0") ||
      isAbsolute(rawPath) ||
      rawPath.startsWith("~")
    ) {
      throw new KotoTransportError(
        createKotoError("invalid_request", `Invalid relative file path "${params.path}"`, false, {
          path: params.path,
        }),
      );
    }

    const normalizedInput = rawPath.replaceAll("\\", "/");
    const candidatePath = resolve(target.cwd, normalizedInput);
    if (isOutsideRoot(target.cwd, candidatePath)) {
      throw new KotoTransportError(
        createKotoError(
          "forbidden",
          `Requested path "${params.path}" escapes registered project root`,
          false,
          { projectId: target.projectId, path: params.path },
        ),
      );
    }

    // Resolve every symlink component and re-verify containment.
    const realFilePath = withSourceFileErrors(() => realpathSync(candidatePath));
    if (isOutsideRoot(target.cwd, realFilePath)) {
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
          projectId: target.projectId,
          path: params.path,
        }),
      );
    }

    const startLine = params.startLine ?? 1;
    const maxAllowedEndLine = startLine + PROJECT_FILE_READ_MAX_LINES - 1;
    if (params.endLine !== undefined && params.endLine < startLine) {
      throw new KotoTransportError(
        createKotoError(
          "invalid_request",
          `endLine (${params.endLine}) must be >= startLine (${startLine})`,
          false,
        ),
      );
    }
    const effectiveEndLine =
      params.endLine === undefined
        ? maxAllowedEndLine
        : Math.min(params.endLine, maxAllowedEndLine);
    const maxBytes = Math.min(
      params.maxBytes ?? PROJECT_FILE_READ_MAX_BYTES,
      PROJECT_FILE_READ_MAX_BYTES,
    );

    const bytesToRead = Math.min(st.size, MAX_SOURCE_SCAN_BYTES);
    const rawBuffer = Buffer.allocUnsafe(bytesToRead);
    let bytesRead = 0;
    let fd: number | null = null;
    try {
      fd = withSourceFileErrors(() => openSync(realFilePath, "r"));
      while (bytesRead < bytesToRead) {
        const n = readSync(fd, rawBuffer, bytesRead, bytesToRead - bytesRead, bytesRead);
        if (n <= 0) {
          break;
        }
        bytesRead += n;
      }
    } finally {
      if (fd !== null) {
        closeSync(fd);
      }
    }

    const sampled = rawBuffer.subarray(0, bytesRead);
    // Reject binary files containing NUL bytes
    if (sampled.includes(0)) {
      throw new KotoTransportError(
        createKotoError(
          "invalid_request",
          `File "${params.path}" appears to be binary and cannot be read as UTF-8 text`,
          false,
          { projectId: target.projectId, path: params.path },
        ),
      );
    }

    const scanTruncated = st.size > MAX_SOURCE_SCAN_BYTES;
    const decoded = sampled.toString("utf8");
    const allLines = decoded.length === 0 ? [] : decoded.split(/\r?\n/);
    const totalLines = allLines.length;

    const slicedLines =
      startLine > totalLines ? [] : allLines.slice(startLine - 1, effectiveEndLine);
    const joined = slicedLines.join("\n");
    const bounded = truncateUtf8ToBytes(joined, maxBytes);

    const actualEndLine =
      slicedLines.length === 0
        ? 0
        : startLine +
          (bounded.truncated ? bounded.text.split("\n").length : slicedLines.length) -
          1;
    const lineCapped =
      params.endLine === undefined
        ? startLine <= totalLines && actualEndLine < totalLines
        : params.endLine > maxAllowedEndLine && totalLines > maxAllowedEndLine;
    const lastLinePartial =
      actualEndLine > 0 &&
      ((bounded.truncated &&
        bounded.text.length < joined.length &&
        joined[bounded.text.length] !== "\n") ||
        (scanTruncated && actualEndLine === totalLines));
    const normalizedRelPath = relative(target.cwd, realFilePath).replaceAll("\\", "/");

    return projectFileReadResultSchema.parse({
      projectId: target.projectId,
      machineId: target.machineId,
      path: normalizedRelPath,
      startLine,
      endLine: actualEndLine,
      totalLines,
      lastLinePartial,
      content: bounded.text,
      truncated: bounded.truncated || lineCapped || scanTruncated,
      byteLength: bounded.byteLength,
      encoding: "utf-8",
    });
  }

  async getProjectGitStatus(params: ProjectGitStatusParams): Promise<ProjectGitStatusResult> {
    const target = this.resolveTargetDirectory(params.projectId, params.sessionId);
    const generatedAt = new Date().toISOString();
    const env = this.getEnv();

    const insideCheck = await this.execGit(["rev-parse", "--is-inside-work-tree"], target.cwd, env);
    if (insideCheck.exitCode !== 0 || insideCheck.stdout.trim() !== "true") {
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
