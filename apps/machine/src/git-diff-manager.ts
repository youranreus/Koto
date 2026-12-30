import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, existsSync, realpathSync, rmSync } from "node:fs";
import { copyFile, lstat, mkdtemp, readlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { promisify } from "node:util";
import {
  type DiffFileStatus,
  type EventFrame,
  type GitDiffFileSummary,
  type GitFileScope,
  type JsonObject,
  type SessionDiffChunkParams,
  type SessionDiffChunkResult,
  type SessionDiffFileSummary,
  type SessionDiffPatchParams,
  type SessionDiffPatchResult,
  type SessionDiffSummaryParams,
  type SessionDiffSummaryResult,
  type SessionGitCheckoutParams,
  type SessionGitCheckoutResult,
  type SessionGitCommitPushParams,
  type SessionGitCommitPushResult,
  type SessionGitFileActionParams,
  type SessionGitFileActionResult,
  sessionDiffPatchResultSchema,
  sessionDiffSummaryResultSchema,
  sessionDiffUpdatedPayloadSchema,
  sessionGitCheckoutResultSchema,
  sessionGitCommitPushResultSchema,
  sessionGitFileActionResultSchema,
} from "@koto/protocol";
import { createKotoError, KotoTransportError } from "@koto/transport";
import { supportsCommitGuard, withCommitGuard } from "./git-commit-guard.ts";
import { PatchSpool } from "./patch-spool.ts";
import { resolveTargetDirectory, workspaceGitEnv } from "./project-reader.ts";
import type { MachineStore } from "./store.ts";

const execFileAsync = promisify(execFile);

export const DEFAULT_GIT_DIFF_TIMEOUT_MS = 15_000;
export const MAX_PATCH_BYTES = 2 * 1024 * 1024;
export const DEFAULT_PATCH_CACHE_MAX_ENTRIES = 128;

export interface GitDiffManagerOptions {
  readonly store: MachineStore;
  readonly getEnv: () => NodeJS.ProcessEnv;
  readonly onSessionEvent: (sessionId: string, event: EventFrame) => void;
  readonly onMachineEvent?: (event: EventFrame) => void;
  readonly gitTimeoutMs?: number;
  readonly maxPatchBytes?: number;
  readonly maxCacheEntries?: number;
}

interface GitExecResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
}

interface ParsedStatusEntry {
  readonly path: string;
  readonly previousPath?: string;
  readonly gitlink?: string;
  readonly head?: string;
  readonly index?: string;
  readonly staged: boolean;
  readonly unstaged: boolean;
  readonly untracked: boolean;
  readonly status: DiffFileStatus;
}

interface ComputedPatch {
  readonly patch: string;
  readonly isBinary: boolean;
  readonly truncated: boolean;
  readonly byteLength: number;
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function formatEntryHashPart(entry: ParsedStatusEntry, fileDiffHash: string): string {
  return `${entry.path}|${entry.status}|${entry.staged ? "S" : "-"}|${entry.unstaged ? "U" : "-"}|${fileDiffHash}`;
}

function normalizeRelativeRepoPath(rawPath: string, repoRoot: string): string {
  const trimmed = rawPath.trim();
  if (
    trimmed.length === 0 ||
    trimmed.includes("\0") ||
    trimmed.startsWith("-") ||
    isAbsolute(trimmed)
  ) {
    throw new KotoTransportError(
      createKotoError("invalid_request", `Invalid file path "${rawPath}"`, false, {
        path: rawPath,
      }),
    );
  }

  const normalized = trimmed.replaceAll("\\", "/");
  const realRoot = existsSync(repoRoot) ? realpathSync(repoRoot) : resolve(repoRoot);
  const candidate = resolve(realRoot, normalized);
  const rel = relative(realRoot, candidate);
  if (rel.length === 0 || rel.startsWith("..") || isAbsolute(rel)) {
    throw new KotoTransportError(
      createKotoError("invalid_request", `Path "${rawPath}" escapes repository root`, false, {
        path: rawPath,
      }),
    );
  }
  return rel.replaceAll("\\", "/");
}

function mergeNumstat(
  stdout: string,
  stats: Map<string, { additions: number; deletions: number; binary: boolean }>,
) {
  const tokens = stdout.split("\0");
  for (let i = 0; i < tokens.length; i++) {
    const match = tokens[i]?.match(/^(\d+|-)\t(\d+|-)\t([\s\S]*)$/);
    if (!match) continue;
    // A rename has an empty path followed by the old and new names.
    if (!match[3]) i += 2;
    const path = match[3] || tokens[i];
    if (!path) continue;
    const previous = stats.get(path);
    stats.set(path, {
      additions: (previous?.additions ?? 0) + (Number(match[1]) || 0),
      deletions: (previous?.deletions ?? 0) + (Number(match[2]) || 0),
      binary: previous?.binary || match[1] === "-",
    });
  }
}

function parsePorcelainStatusZ(stdout: string): ParsedStatusEntry[] {
  const tokens = stdout.split("\0");
  const entries = new Map<string, ParsedStatusEntry>();

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token === undefined || token.length < 3) {
      continue;
    }
    // Porcelain v2 exposes full HEAD and index object IDs without reading patches.
    const fields = token.split(" ");
    const kind = fields[0];
    const xy = kind === "?" ? "??" : fields[1];
    if (!xy || !["1", "2", "?", "u"].includes(kind ?? "")) continue;
    const x = xy[0],
      y = xy[1];
    const path = fields
      .slice(kind === "?" ? 1 : kind === "2" ? 9 : kind === "u" ? 10 : 8)
      .join(" ");
    if (!path) continue;
    let previousPath: string | undefined;
    const objects =
      kind === "?"
        ? {}
        : kind === "u"
          ? { head: "conflict", index: fields.slice(3, 10).join(" ") }
          : { head: `${fields[3]}:${fields[6]}`, index: `${fields[4]}:${fields[7]}` };
    if (x === "R" || x === "C" || y === "R" || y === "C") {
      const oldPath = tokens[i + 1];
      if (oldPath !== undefined && oldPath.length > 0) {
        previousPath = oldPath;
        i += 1;
      }
    }

    const untracked = x === "?" && y === "?";

    const staged = !untracked && x !== ".";
    const unstaged = untracked || y !== ".";

    let status: DiffFileStatus = "modified";
    if (untracked || x === "A" || y === "A") {
      status = "added";
    } else if (x === "D" || y === "D") {
      status = "deleted";
    } else if (x === "R" || y === "R" || previousPath !== undefined) {
      status = "renamed";
    }

    // Git emits both "D  path" and "?? path" after removing a file from
    // the index and recreating it. A review row represents the whole path.
    if (entries.has(path)) {
      entries.set(path, {
        ...entries.get(path),
        ...objects,
        path,
        status: "modified",
        staged: true,
        unstaged: true,
        untracked: true,
      });
      continue;
    }
    entries.set(path, {
      ...objects,
      ...(kind !== "?" && fields[2]?.startsWith("S") ? { gitlink: fields[2] } : {}),
      path,
      ...(previousPath !== undefined ? { previousPath } : {}),
      staged,
      unstaged,
      untracked,
      status,
    });
  }

  return [...entries.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

function truncatePatchUtf8(
  rawPatch: string,
  maxBytes: number,
): { readonly patch: string; readonly truncated: boolean; readonly byteLength: number } {
  const buf = Buffer.from(rawPatch, "utf8");
  if (buf.byteLength <= maxBytes) {
    return { patch: rawPatch, truncated: false, byteLength: buf.byteLength };
  }
  // Pierre treats an unterminated final line as selectable source.
  const prefix = buf.subarray(0, maxBytes);
  const sliced = prefix.subarray(0, prefix.lastIndexOf(0x0a) + 1).toString("utf8");
  return {
    patch: sliced,
    truncated: true,
    byteLength: buf.byteLength,
  };
}

// Combine only a contiguous prefix. A truncated per-file patch must not lose
// its warning when the already shortened text fits in the session response.
class PatchPreview {
  private readonly parts: string[] = [];
  private byteLength = 0;

  private readonly limit: number;

  constructor(limit: number) {
    this.limit = limit;
  }

  append(file: ComputedPatch): void {
    if (file.byteLength === 0) return;
    if (this.byteLength < this.limit) this.parts.push(file.patch);
    this.byteLength += file.byteLength + (this.byteLength > 0 ? 1 : 0);
  }

  result() {
    const { patch } = truncatePatchUtf8(this.parts.join("\n"), this.limit);
    return { patch, truncated: this.byteLength > this.limit, byteLength: this.byteLength };
  }
}

function isSubmodule(entry: ParsedStatusEntry) {
  return !!(
    entry.gitlink ||
    entry.head?.startsWith("160000:") ||
    entry.index?.startsWith("160000:")
  );
}

function staleDiff() {
  return new KotoTransportError(
    createKotoError("conflict", "Git review changed", false, { staleVersion: true }),
  );
}
interface PatchTransfer {
  id: string;
  key: string;
  spool: PatchSpool;
  revision: string;
  timer: NodeJS.Timeout;
  isBinary: boolean;
  generatedAt: string;
  next: number;
}
export class GitDiffManager {
  private readonly transfers = new Map<string, PatchTransfer>();
  private readonly store: MachineStore;
  private readonly getEnv: () => NodeJS.ProcessEnv;
  private readonly onSessionEvent: (sessionId: string, event: EventFrame) => void;
  private readonly onMachineEvent: ((event: EventFrame) => void) | undefined;
  private readonly gitTimeoutMs: number;
  private readonly maxPatchBytes: number;
  private readonly maxCacheEntries: number;
  private readonly withContext = new WeakSet<SessionDiffPatchResult>();
  private readonly patchCache = new Map<string, SessionDiffPatchResult>();

  constructor(options: GitDiffManagerOptions) {
    this.store = options.store;
    this.getEnv = options.getEnv;
    this.onSessionEvent = options.onSessionEvent;
    this.onMachineEvent = options.onMachineEvent;
    this.gitTimeoutMs = options.gitTimeoutMs ?? DEFAULT_GIT_DIFF_TIMEOUT_MS;
    this.maxPatchBytes = options.maxPatchBytes ?? MAX_PATCH_BYTES;
    this.maxCacheEntries = options.maxCacheEntries ?? DEFAULT_PATCH_CACHE_MAX_ENTRIES;
  }

  private cacheKey(
    sessionId: string,
    diffHash: string,
    path: string | undefined,
    scope: GitFileScope,
  ): string {
    return `${sessionId}\0${diffHash}\0${path ?? ""}\0${scope}`;
  }

  private setCachedPatch(result: SessionDiffPatchResult): void {
    const key = this.cacheKey(result.sessionId, result.diffHash, result.path, result.scope);
    if (this.patchCache.has(key)) {
      this.patchCache.delete(key);
    }
    this.patchCache.set(key, result);
    while (this.patchCache.size > this.maxCacheEntries) {
      const oldestKey = this.patchCache.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      this.patchCache.delete(oldestKey);
    }
  }

  private getCachedPatch(
    sessionId: string,
    diffHash: string,
    path: string | undefined,
    scope: GitFileScope,
  ): SessionDiffPatchResult | undefined {
    const key = this.cacheKey(sessionId, diffHash, path, scope);
    const existing = this.patchCache.get(key);
    if (existing !== undefined) {
      this.patchCache.delete(key);
      this.patchCache.set(key, existing);
    }
    return existing;
  }

  private async runGit(
    cwd: string,
    args: readonly string[],
    options?: {
      readonly allowExitCodes?: readonly number[];
      readonly indexFile?: string;
      readonly guardEnv?: NodeJS.ProcessEnv;
    },
  ): Promise<GitExecResult> {
    try {
      const { stdout, stderr } = await execFileAsync("git", [...args], {
        cwd,
        env: {
          ...workspaceGitEnv(cwd, this.getEnv()),
          GIT_TERMINAL_PROMPT: "0",
          GIT_LITERAL_PATHSPECS: "1",
          ...options?.guardEnv,
          ...(options?.indexFile ? { GIT_INDEX_FILE: options.indexFile } : {}),
        },
        timeout: this.gitTimeoutMs,
        maxBuffer: Math.max(this.maxPatchBytes * 4, 8 * 1024 * 1024),
      });
      return { stdout, stderr, exitCode: 0 };
    } catch (error) {
      const err = error as NodeJS.ErrnoException & {
        stdout?: string;
        stderr?: string;
        code?: number | string;
        killed?: boolean;
      };
      const exitCode = typeof err.code === "number" ? err.code : 1;
      if (typeof err.code === "number" && options?.allowExitCodes?.includes(exitCode)) {
        return {
          stdout: err.stdout ?? "",
          stderr: err.stderr ?? "",
          exitCode,
        };
      }
      if (err.killed) {
        throw new KotoTransportError(
          createKotoError("timeout", `Git command timed out: git ${args.join(" ")}`, true),
        );
      }
      const message = (err.stderr ?? err.message ?? "Git command failed").trim();
      throw new KotoTransportError(
        createKotoError("internal_error", `Git command failed: ${message}`, false, {
          args: [...args],
          exitCode,
        }),
      );
    }
  }

  private resolveSessionWorkingDirectory(sessionId: string): {
    readonly sessionId: string;
    readonly cwd: string;
  } {
    const session = this.store.getSession(sessionId) ?? this.store.draftWorkspace?.(sessionId);
    if (session === undefined) {
      throw new KotoTransportError(
        createKotoError("not_found", `Coding Session "${sessionId}" not found`, false, {
          sessionId,
        }),
      );
    }
    return {
      sessionId: session.sessionId,
      cwd: resolveTargetDirectory(
        this.store,
        session.projectId,
        sessionId,
        session.worktreePath ?? session.cwd,
      ).cwd,
    };
  }

  private async inspectRepo(cwd: string): Promise<{
    readonly isGitRepository: boolean;
    readonly repoRoot: string;
    readonly branch?: string;
    readonly head?: string;
    readonly hasHead: boolean;
  }> {
    if (!existsSync(cwd)) {
      return { isGitRepository: false, repoRoot: cwd, hasHead: false };
    }
    const check = await this.runGit(cwd, ["rev-parse", "--is-inside-work-tree"], {
      allowExitCodes: [128, 1],
    });
    if (check.exitCode !== 0 || check.stdout.trim() !== "true") {
      return { isGitRepository: false, repoRoot: cwd, hasHead: false };
    }

    const topLevel = await this.runGit(cwd, ["rev-parse", "--show-toplevel"]);
    const repoRoot = topLevel.stdout.replace(/\n$/, "");
    if (repoRoot !== cwd) throw staleDiff();

    const headCheck = await this.runGit(repoRoot, ["rev-parse", "--verify", "HEAD"], {
      allowExitCodes: [128, 1],
    });
    const hasHead = headCheck.exitCode === 0;

    let branch: string | undefined;
    const sym = await this.runGit(repoRoot, ["symbolic-ref", "--short", "HEAD"], {
      allowExitCodes: [128, 1],
    });
    if (sym.exitCode === 0 && sym.stdout.trim().length > 0) {
      branch = sym.stdout.trim();
    } else if (hasHead) {
      const sha = await this.runGit(repoRoot, ["rev-parse", "--short", "HEAD"], {
        allowExitCodes: [128, 1],
      });
      if (sha.exitCode === 0 && sha.stdout.trim().length > 0) {
        branch = sha.stdout.trim();
      }
    }

    return {
      isGitRepository: true,
      repoRoot,
      ...(branch !== undefined ? { branch } : {}),
      hasHead,
      ...(hasHead ? { head: headCheck.stdout.trim() } : {}),
    };
  }

  private async branchTips(root: string) {
    const refs = await this.runGit(root, [
      "for-each-ref",
      "--format=%(refname)%09%(objectname)%09%(symref)",
      "refs/heads",
      "refs/remotes",
    ]);
    const commits = new Map<string, string>();
    let primary: string | undefined;
    for (const line of refs.stdout.split("\n")) {
      const [name, sha, target] = line.split("\t");
      if (!name || !sha) continue;
      if (!target) commits.set(name, sha);
      else if (name.endsWith("/HEAD") && (!primary || name === "refs/remotes/origin/HEAD"))
        primary = target;
    }
    return { commits, primary };
  }

  // Resolve both ends once. A branch moving while we read files must not produce
  // a summary assembled from multiple commits. Never evaluate a user revision.
  private async compareBranches(
    sessionId: string,
    root: string,
    current: string | undefined,
    requested?: string,
  ) {
    const { commits, primary } = await this.branchTips(root);
    const session = this.store.getSession(sessionId) ?? this.store.draftWorkspace?.(sessionId);
    const registered = session && this.store.getProject(session.projectId)?.defaultBranch;
    const configured = await this.runGit(root, ["config", "--get", "init.defaultBranch"], {
      allowExitCodes: [1],
    });
    // Registration records the checked-out HEAD. If it still points to our
    // current branch, prefer known defaults before assuming a self-comparison.
    const registeredRef = registered && `refs/heads/${registered}`;
    const candidates = [
      primary,
      registered !== current ? registeredRef : undefined,
      `refs/heads/${configured.stdout.trim()}`,
      "refs/heads/main",
      "refs/heads/master",
      registeredRef,
    ];
    const baseRef =
      requested ??
      candidates.find((name) => name && commits.has(name)) ??
      commits.keys().next().value;
    const commit = baseRef && commits.get(baseRef);
    if (!baseRef || !commit) {
      throw new KotoTransportError(
        createKotoError("invalid_request", "Unknown comparison branch", false),
      );
    }
    const head = (await this.runGit(root, ["rev-parse", "--verify", "HEAD"])).stdout.trim();
    const ancestor = (
      await this.runGit(root, ["merge-base", commit, head], { allowExitCodes: [1] })
    ).stdout.trim();
    const revisions = [ancestor || commit, head];
    const names = await this.runGit(root, [
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      "--no-renames",
      "--raw",
      "--no-abbrev",
      "-z",
      ...revisions,
      "--",
    ]);
    const tokens = names.stdout.split("\0");
    const entries: ParsedStatusEntry[] = [];
    for (let i = 0; i < tokens.length - 1; i += 2) {
      const [oldMode, newMode, oldBlob, newBlob, status] = tokens[i]?.split(" ") ?? [];
      const path = tokens[i + 1];
      if (!path) continue;
      entries.push({
        path,
        head: `${oldMode}:${oldBlob}`,
        index: `${newMode}:${newBlob}`,
        staged: false,
        unstaged: false,
        untracked: false,
        status: status === "A" ? "added" : status === "D" ? "deleted" : "modified",
      });
    }
    return { baseRef, branchRefs: [...commits.keys()], entries, revisions };
  }

  // Hash raw bytes (including binary and untracked files), never timestamps or
  // abbreviated blob IDs. A symlink is reviewed as its link text.
  private async workspaceVersion(root: string, entry: ParsedStatusEntry) {
    const path = resolve(root, entry.path);
    // A deleted directory can be replaced by a link. Never follow that link
    // while fingerprinting a removed child.
    if (
      entry.path.includes("/") &&
      existsSync(dirname(path)) &&
      realpathSync(dirname(path)) !== dirname(path)
    ) {
      throw new Error("Workspace directory changed");
    }
    const stat = await lstat(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return undefined;
    });
    const hash = createHash("sha256");
    let lines = 0,
      binary = false,
      size = 0,
      last = 0;
    if (stat) {
      hash.update(`${stat.mode}:`);
      if (stat.isSymbolicLink()) hash.update(await readlink(path, { encoding: "buffer" }));
      else if (stat.isFile()) {
        for await (const chunk of createReadStream(path)) {
          const bytes: Buffer = chunk;
          hash.update(bytes);
          if (entry.untracked) {
            if (size < 8000 && bytes.subarray(0, 8000 - size).includes(0)) binary = true;
            if (!binary) for (const b of bytes) if (b === 10) lines++;
            last = bytes[bytes.length - 1] ?? 0;
            size += bytes.length;
          }
        }
      } else if (stat.isDirectory() && entry.gitlink) {
        // Only inspect a Git-reported submodule. An uninitialized one has no
        // .git and must never fall back to the parent repository's HEAD.
        const head = existsSync(resolve(path, ".git"))
          ? (
              await this.runGit(path, ["--git-dir=.git", "rev-parse", "--verify", "HEAD"])
            ).stdout.trim()
          : entry.index;
        hash.update(JSON.stringify([head, entry.gitlink.slice(2)]));
      } else throw new Error("Unsupported Git file");
    }
    const work = hash.digest("hex");
    const actionVersion = sha256Hex(JSON.stringify([entry, work]));
    return {
      work,
      actionVersion,
      binary,
      additions: binary ? 0 : lines + Number(size > 0 && last !== 10),
    };
  }

  // Keep the all-scope identity independent of partial staging. The action
  // version above deliberately binds both sides, even when HEAD..work is fixed.
  private async fileVersions(
    root: string,
    entry: ParsedStatusEntry,
    comparison: boolean,
    hasHead: boolean,
  ) {
    const state = comparison ? undefined : await this.workspaceVersion(root, entry);
    const identity = [entry.path, entry.previousPath];
    const version = (...parts: unknown[]) => sha256Hex(JSON.stringify([...identity, ...parts]));
    const work = state?.work ?? entry.index;
    const all = comparison
      ? version("branch", entry.head, work)
      : version(
          entry.head,
          work,
          !hasHead || (entry.untracked && entry.staged) ? entry.index : null,
        );
    return {
      all,
      staged: version(entry.head, entry.index),
      unstaged: version(entry.index, work),
      state,
    };
  }

  private async workspaceEntries(root: string) {
    const status = await this.runGit(root, ["status", "--porcelain=v2", "-z", "-uall"]);
    return parsePorcelainStatusZ(status.stdout);
  }

  private async computeFilePatch(
    repoRoot: string,
    hasHead: boolean,
    entry: ParsedStatusEntry,
    scope: GitFileScope,
    revisions?: readonly string[],
    fullContext = false,
    spool?: PatchSpool,
  ): Promise<ComputedPatch> {
    const diff = (args: string[], options?: { allowExitCodes: number[] }) =>
      spool
        ? spool.append(
            repoRoot,
            args,
            workspaceGitEnv(repoRoot, this.getEnv()),
            this.gitTimeoutMs,
            options?.allowExitCodes,
          )
        : this.runGit(repoRoot, args, options);
    const options = [
      "--no-textconv",
      "--full-index",
      "--src-prefix=a/",
      "--dst-prefix=b/",
      // Keep the patch bound to the gitlink, even with diff.submodule=diff.
      ...(!entry.untracked ? ["--submodule=short"] : []),
      ...(fullContext ? ["--unified=2147483647"] : []),
    ];
    let rawPatch = "";

    if (revisions) {
      rawPatch = (
        await diff([
          "--literal-pathspecs",
          "diff",
          "--no-renames",
          "--no-ext-diff",
          "--no-color",
          ...options,
          ...revisions,
          "--",
          entry.path,
        ])
      ).stdout;
    } else if (entry.untracked) {
      if (entry.staged && scope !== "unstaged") {
        rawPatch = (
          await diff([
            "--literal-pathspecs",
            "diff",
            "--cached",
            "--no-ext-diff",
            "--no-color",
            ...options,
            "--",
            entry.path,
          ])
        ).stdout;
      }
      if (scope !== "staged") {
        // `git diff --no-index` exits 1 when differences exist, 0 when identical
        const diffRes = await diff(
          [
            "diff",
            "--no-index",
            "--no-ext-diff",
            "--no-color",
            ...options,
            "--",
            "/dev/null",
            entry.path,
          ],
          { allowExitCodes: [0, 1] },
        );
        rawPatch += diffRes.stdout;
      }
    } else if (scope === "staged") {
      const args = [
        "diff",
        "--cached",
        "--no-ext-diff",
        "--no-color",
        ...options,
        "--",
        entry.path,
      ];
      if (entry.previousPath !== undefined) {
        args.push(entry.previousPath);
      }
      rawPatch = (await diff(args)).stdout;
    } else if (scope === "unstaged") {
      rawPatch = (await diff(["diff", "--no-ext-diff", "--no-color", ...options, "--", entry.path]))
        .stdout;
    } else {
      // scope === "all"
      if (hasHead) {
        const args = ["diff", "--no-ext-diff", "--no-color", ...options, "HEAD", "--", entry.path];
        if (entry.previousPath !== undefined) {
          args.push(entry.previousPath);
        }
        rawPatch = (await diff(args)).stdout;
      } else {
        const stagedRes = await diff([
          "diff",
          "--cached",
          "--no-ext-diff",
          "--no-color",
          ...options,
          "--",
          entry.path,
        ]);
        const unstagedRes = await diff([
          "diff",
          "--no-ext-diff",
          "--no-color",
          ...options,
          "--",
          entry.path,
        ]);
        rawPatch = [stagedRes.stdout, unstagedRes.stdout].filter((s) => s.length > 0).join("\n");
      }
    }

    const { patch, truncated, byteLength } = truncatePatchUtf8(rawPatch, this.maxPatchBytes);

    return {
      patch,
      isBinary: /^(Binary files |GIT binary patch)/m.test(rawPatch),
      truncated,
      byteLength,
    };
  }

  // Bind each transfer to one selected file and one Git version. Never build a
  // later segment from a second git diff invocation, even for the same path.
  private async selectedDiff(params: SessionDiffChunkParams) {
    const { sessionId, path, baseRef, scope, diffHash } = params;
    const { cwd } = this.resolveSessionWorkingDirectory(sessionId);
    const repo = await this.inspectRepo(cwd);
    if (
      !repo.isGitRepository ||
      repo.repoRoot !== params.cwd ||
      (params.expectedBranch !== undefined && (repo.branch ?? "") !== params.expectedBranch) ||
      normalizeRelativeRepoPath(path, repo.repoRoot) !== path ||
      (baseRef && scope !== "all")
    ) {
      throw staleDiff();
    }
    const comparison = baseRef
      ? await this.compareBranches(sessionId, repo.repoRoot, repo.branch, baseRef)
      : undefined;
    const entries = comparison?.entries ?? (await this.workspaceEntries(repo.repoRoot));
    const entry = entries.find((e) => e.path === path);
    if (!entry || (scope !== "all" && !entry[scope])) throw staleDiff();
    const versions = await this.fileVersions(repo.repoRoot, entry, !!comparison, repo.hasHead);
    if (versions[scope] !== diffHash) throw staleDiff();
    this.resolveSessionWorkingDirectory(sessionId);
    return {
      repo,
      entry,
      comparison,
      revision: JSON.stringify([repo.branch, repo.head, comparison?.revisions]),
    };
  }

  private finishTransfer(id: string) {
    const transfer = this.transfers.get(id);
    if (!transfer) return;
    this.transfers.delete(id);
    clearTimeout(transfer.timer);
    transfer.spool.close();
  }

  private disposed = false;
  dispose() {
    this.disposed = true;
    for (const id of this.transfers.keys()) this.finishTransfer(id);
  }

  private async startTransfer(params: SessionDiffChunkParams, key: string): Promise<PatchTransfer> {
    const { repo, entry, comparison, revision } = await this.selectedDiff(params);
    const spool = new PatchSpool();
    try {
      await this.computeFilePatch(
        repo.repoRoot,
        repo.hasHead,
        entry,
        params.scope,
        comparison?.revisions,
        params.fullContext,
        spool,
      );
      if (this.disposed) throw staleDiff();
      const id = randomUUID();
      const transfer = {
        id,
        key,
        revision,
        spool,
        next: 0,
        isBinary: /^(Binary files |GIT binary patch)/m.test(spool.read(0).toString("utf8")),
        generatedAt: new Date().toISOString(),
        timer: setTimeout(() => this.finishTransfer(id), 60_000).unref(),
      };
      this.transfers.set(id, transfer);
      return transfer;
    } catch (error) {
      spool.close();
      throw error;
    }
  }

  async getSessionDiffChunk(params: SessionDiffChunkParams): Promise<SessionDiffChunkResult> {
    const { offset, transferId, ...selection } = params;
    const { cwd } = this.resolveSessionWorkingDirectory(params.sessionId);
    if (this.disposed || cwd !== params.cwd) throw staleDiff();
    const key = JSON.stringify(selection);
    const transfer = transferId
      ? this.transfers.get(transferId)
      : offset === 0
        ? await this.startTransfer(params, key)
        : undefined;
    if (!transfer || transfer.key !== key || offset !== transfer.next) throw staleDiff();
    try {
      this.resolveSessionWorkingDirectory(params.sessionId);
      const bytes = transfer.spool.read(offset);
      const byteLength = transfer.spool.size;
      transfer.next += bytes.length;
      if (transfer.next === byteLength) {
        // Check content at both endpoints rather than rehashing the entire
        // file for every block. Do not publish the last bytes of a stale file.
        this.finishTransfer(transfer.id);
        if ((await this.selectedDiff(params)).revision !== transfer.revision) throw staleDiff();
      } else {
        transfer.timer.refresh();
        while (this.transfers.size > 32) {
          const oldest = this.transfers.keys().next().value;
          if (oldest) this.finishTransfer(oldest);
        }
      }
      return {
        ...params,
        transferId: transfer.id,
        byteLength,
        isBinary: transfer.isBinary,
        data: bytes.toString("base64"),
        generatedAt: transfer.generatedAt,
      };
    } catch (error) {
      this.finishTransfer(transfer.id);
      throw error;
    }
  }

  async getSessionDiffSummary({
    sessionId,
    compare,
    baseRef,
  }: SessionDiffSummaryParams): Promise<SessionDiffSummaryResult> {
    const { cwd } = this.resolveSessionWorkingDirectory(sessionId);
    const repo = await this.inspectRepo(cwd);
    const generatedAt = new Date().toISOString();

    if (!repo.isGitRepository) {
      return sessionDiffSummaryResultSchema.parse({
        sessionId,
        cwd,
        isGitRepository: false,
        diffHash: sha256Hex(""),
        files: [],
        totalAdditions: 0,
        totalDeletions: 0,
        stagedCount: 0,
        unstagedCount: 0,
        generatedAt,
      });
    }

    const comparison =
      compare || baseRef
        ? await this.compareBranches(sessionId, repo.repoRoot, repo.branch, baseRef)
        : undefined;
    const entries = comparison?.entries ?? (await this.workspaceEntries(repo.repoRoot));

    const files: GitDiffFileSummary[] = [];
    // Match computeFilePatch: before the first commit the preview concatenates
    // the index patch and the worktree patch, including edits to staged files.
    const ranges = comparison
      ? [["--no-renames", ...comparison.revisions]]
      : repo.hasHead
        ? [["HEAD"]]
        : [["--cached"], []];
    const stats = new Map<string, { additions: number; deletions: number; binary: boolean }>();
    for (const range of ranges) {
      const result = await this.runGit(repo.repoRoot, [
        "diff",
        "--numstat",
        "--submodule=short",
        "-z",
        "--no-ext-diff",
        "--no-textconv",
        ...range,
        "--",
      ]).catch(() => undefined);
      if (result) mergeNumstat(result.stdout, stats);
    }
    const hashParts: string[] = [],
      stagedParts: string[] = [],
      unstagedParts: string[] = [];
    let totalAdditions = 0,
      totalDeletions = 0;
    // Bound open file descriptors while retaining Git's display order.
    for (let offset = 0; offset < entries.length; offset += 16) {
      const batch = await Promise.all(
        entries.slice(offset, offset + 16).map(async (entry) => ({
          entry,
          versions: await this.fileVersions(repo.repoRoot, entry, !!comparison, repo.hasHead).catch(
            () => undefined,
          ),
        })),
      );
      for (const { entry, versions } of batch) {
        const counts = stats.get(entry.path);
        const state = versions?.state;
        const additions = (counts?.additions ?? 0) + (state?.additions ?? 0);
        const deletions = counts?.deletions ?? 0;
        totalAdditions += additions;
        totalDeletions += deletions;
        const diffHash = versions?.all ?? "unavailable";
        const stagedHash = versions?.staged ?? "unavailable";
        const unstagedHash = versions?.unstaged ?? "unavailable";
        hashParts.push(formatEntryHashPart(entry, diffHash));
        if (entry.staged) stagedParts.push(formatEntryHashPart(entry, stagedHash));
        if (entry.unstaged) unstagedParts.push(formatEntryHashPart(entry, unstagedHash));
        files.push({
          path: entry.path,
          status: entry.status,
          staged: entry.staged,
          unstaged: entry.unstaged,
          untracked: entry.untracked,
          ...(isSubmodule(entry) ? { submodule: true } : {}),
          ...(entry.previousPath ? { previousPath: entry.previousPath } : {}),
          ...(state ? { actionVersion: state.actionVersion } : {}),
          ...(entry.staged ? { stagedHash } : {}),
          ...(entry.unstaged ? { unstagedHash } : {}),
          ...(counts?.binary || state?.binary ? { binary: true } : {}),
          additions,
          deletions,
          diffHash,
        });
      }
    }
    const stagedCount = stagedParts.length,
      unstagedCount = unstagedParts.length;
    const summaryDiffHash = sha256Hex(hashParts.join("\n"));

    const branchRefs = comparison?.branchRefs ?? [
      ...(await this.branchTips(repo.repoRoot)).commits.keys(),
    ];
    this.resolveSessionWorkingDirectory(sessionId);
    return sessionDiffSummaryResultSchema.parse({
      sessionId,
      cwd: repo.repoRoot,
      ...(repo.branch !== undefined ? { branch: repo.branch } : {}),
      isGitRepository: true,
      ...(comparison ? { baseRef: comparison.baseRef } : {}),
      branchRefs,
      diffHash: summaryDiffHash,
      ...(!comparison
        ? {
            workspaceVersion: `git-review-v2:${sha256Hex(
              JSON.stringify([
                sessionId,
                repo.repoRoot,
                repo.branch,
                repo.head,
                files.map((file) => [file.path, file.actionVersion]),
              ]),
            )}`,
          }
        : {}),
      ...(stagedCount ? { stagedHash: sha256Hex(stagedParts.join("\n")) } : {}),
      ...(unstagedCount ? { unstagedHash: sha256Hex(unstagedParts.join("\n")) } : {}),
      files,
      totalAdditions,
      totalDeletions,
      stagedCount,
      unstagedCount,
      generatedAt,
    });
  }

  async getSessionDiffPatch(params: SessionDiffPatchParams): Promise<SessionDiffPatchResult> {
    const scope: GitFileScope = params.scope ?? "all";
    if (params.baseRef && scope !== "all") {
      throw new KotoTransportError(
        createKotoError("invalid_request", "Invalid branch comparison scope", false),
      );
    }
    const { cwd } = this.resolveSessionWorkingDirectory(params.sessionId);

    const repo = await this.inspectRepo(cwd);
    const normalizedPath =
      params.path !== undefined ? normalizeRelativeRepoPath(params.path, repo.repoRoot) : undefined;

    if (params.diffHash !== undefined && !params.includeContext) {
      const cached = this.getCachedPatch(params.sessionId, params.diffHash, normalizedPath, scope);
      if (cached !== undefined) {
        this.resolveSessionWorkingDirectory(params.sessionId);
        return cached;
      }
    }

    const generatedAt = new Date().toISOString();
    if (!repo.isGitRepository) {
      return sessionDiffPatchResultSchema.parse({
        sessionId: params.sessionId,
        diffHash: sha256Hex(""),
        ...(normalizedPath !== undefined ? { path: normalizedPath } : {}),
        scope,
        patch: "",
        isBinary: false,
        truncated: false,
        byteLength: 0,
        generatedAt,
      });
    }

    const comparison = params.baseRef
      ? await this.compareBranches(params.sessionId, repo.repoRoot, repo.branch, params.baseRef)
      : undefined;
    const entries = comparison?.entries ?? (await this.workspaceEntries(repo.repoRoot));

    if (normalizedPath !== undefined) {
      const entry = entries.find((e) => e.path === normalizedPath);
      if (entry === undefined) {
        // File might have no diff in requested scope or is clean
        const emptyResult = sessionDiffPatchResultSchema.parse({
          sessionId: params.sessionId,
          diffHash: sha256Hex(""),
          path: normalizedPath,
          scope,
          patch: "",
          isBinary: false,
          truncated: false,
          byteLength: 0,
          generatedAt,
        });
        return emptyResult;
      }

      const version = async (current: ParsedStatusEntry) =>
        (await this.fileVersions(repo.repoRoot, current, !!comparison, repo.hasHead))[scope];
      const diffHash = await version(entry);
      const cached = this.getCachedPatch(params.sessionId, diffHash, normalizedPath, scope);
      if (cached && (!params.includeContext || this.withContext.has(cached))) {
        this.resolveSessionWorkingDirectory(params.sessionId);
        return cached;
      }
      const computed =
        cached ??
        (await this.computeFilePatch(
          repo.repoRoot,
          repo.hasHead,
          entry,
          scope,
          comparison?.revisions,
        ));
      // Match both Git object IDs. A concurrent index/worktree edit must never
      // splice new context into an older patch. Keep oversized previews usable.
      let contextPatch: string | undefined;
      const index = computed.patch.match(/^index [a-f0-9]+\.\.[a-f0-9]+/gm);
      if (
        params.includeContext &&
        !computed.isBinary &&
        !computed.truncated &&
        index?.length === 1 &&
        !entry.untracked &&
        (!params.diffHash || diffHash === params.diffHash)
      ) {
        const full = await this.computeFilePatch(
          repo.repoRoot,
          repo.hasHead,
          entry,
          scope,
          comparison?.revisions,
          true,
        ).catch(() => undefined);
        if (
          full &&
          !full.truncated &&
          full.byteLength + computed.byteLength <= this.maxPatchBytes &&
          full.patch.match(/^index [a-f0-9]+\.\.[a-f0-9]+/gm)?.join() === index[0]
        ) {
          contextPatch = full.patch;
        }
      }
      if (!comparison) {
        const current = (await this.workspaceEntries(repo.repoRoot)).find(
          (e) => e.path === normalizedPath,
        );
        if (!current || (await version(current)) !== diffHash)
          throw new KotoTransportError(
            createKotoError("invalid_request", "File version changed", false),
          );
      }
      const result = sessionDiffPatchResultSchema.parse({
        ...(contextPatch ? { contextPatch } : {}),
        sessionId: params.sessionId,
        diffHash,
        path: normalizedPath,
        scope,
        patch: computed.patch,
        isBinary: computed.isBinary,
        truncated: computed.truncated,
        byteLength: computed.byteLength,
        generatedAt,
      });
      if (params.includeContext && (!params.diffHash || diffHash === params.diffHash))
        this.withContext.add(result);
      this.resolveSessionWorkingDirectory(params.sessionId);
      this.setCachedPatch(result);
      return result;
    }

    // Whole-session patch for the requested scope
    const patches = new PatchPreview(this.maxPatchBytes);
    const hashParts: string[] = [];
    let incomplete = false;
    const versionFor = async (entry: ParsedStatusEntry) =>
      this.fileVersions(repo.repoRoot, entry, !!comparison, repo.hasHead)
        .then((versions) => versions[scope])
        .catch(() => "unavailable");
    let anyBinary = false;
    for (const entry of entries) {
      if (scope !== "all" && !entry[scope]) continue;
      const version = await versionFor(entry);
      hashParts.push(formatEntryHashPart(entry, version));
      // Never pass an unverified directory to diff --no-index, which recurses.
      if (version === "unavailable") {
        incomplete = true;
        continue;
      }
      const computed = await this.computeFilePatch(
        repo.repoRoot,
        repo.hasHead,
        entry,
        scope,
        comparison?.revisions,
      ).catch(() => undefined);
      if (!computed) {
        incomplete = true;
        continue;
      }
      anyBinary ||= computed.isBinary;
      patches.append(computed);
    }

    const { patch, truncated, byteLength } = patches.result();
    const diffHash = sha256Hex(hashParts.join("\n"));
    // Never cache a mixed whole-session patch if a file or the index moved
    // while assembling it. Branch revisions are already pinned to commits.
    if (!comparison) {
      const current = await this.workspaceEntries(repo.repoRoot);
      const currentParts: string[] = [];
      for (const entry of current) {
        if (scope !== "all" && !entry[scope]) continue;
        currentParts.push(formatEntryHashPart(entry, await versionFor(entry)));
      }
      if (sha256Hex(currentParts.join("\n")) !== diffHash)
        throw new KotoTransportError(
          createKotoError("invalid_request", "File version changed", false),
        );
    }

    const result = sessionDiffPatchResultSchema.parse({
      sessionId: params.sessionId,
      diffHash,
      scope,
      patch,
      isBinary: anyBinary,
      truncated: truncated || incomplete,
      byteLength,
      generatedAt,
    });
    this.resolveSessionWorkingDirectory(params.sessionId);
    if (!incomplete) this.setCachedPatch(result);
    return result;
  }

  // Legacy clients retain their existing write contract. A desktop review
  // always pins the repository identity, HEAD, index and working contents.
  private async verifyReview(sessionId: string, expected: string, committing = false) {
    const summary = await this.getSessionDiffSummary({ sessionId });
    if (
      summary.workspaceVersion !== expected ||
      (committing && summary.files.some((file) => !file.actionVersion))
    )
      throw staleDiff();
  }

  async performGitFileAction(
    params: SessionGitFileActionParams,
    clientActionId: string,
  ): Promise<SessionGitFileActionResult> {
    const { cwd } = this.resolveSessionWorkingDirectory(params.sessionId);
    const cached = this.store.getCachedClientAction(clientActionId, "session.git.file_action");
    if (cached !== null) {
      return sessionGitFileActionResultSchema.parse(cached);
    }

    if (params.action === "discard" && params.confirmDiscard !== true) {
      throw new KotoTransportError(
        createKotoError(
          "invalid_request",
          "Explicit confirmation (confirmDiscard: true) is required before discarding file changes",
          false,
          { path: params.path, action: params.action },
        ),
      );
    }

    const repo = await this.inspectRepo(cwd);
    if (!repo.isGitRepository) {
      throw new KotoTransportError(
        createKotoError(
          "invalid_request",
          "Session working directory is not a Git repository",
          false,
          {
            sessionId: params.sessionId,
            cwd,
          },
        ),
      );
    }

    const filePath = normalizeRelativeRepoPath(params.path, repo.repoRoot);

    if (params.expectedWorkspaceVersion) {
      if (!params.expectedVersion || params.path !== filePath) throw staleDiff();
      await this.verifyReview(params.sessionId, params.expectedWorkspaceVersion);
    }
    // Legacy clients may still stage/unstage. Discard always needs a review.
    const verify = async () => {
      const entry = (await this.workspaceEntries(repo.repoRoot)).find((e) => e.path === filePath);
      const current =
        entry && (await this.workspaceVersion(repo.repoRoot, entry).catch(() => undefined));
      if (
        !entry ||
        !current ||
        !params.expectedVersion ||
        params.expectedVersion !== current.actionVersion
      ) {
        throw new KotoTransportError(
          createKotoError("invalid_request", "File version changed", false, { staleVersion: true }),
        );
      }
      return entry;
    };
    const checkOriginal = async (original: string) => {
      // A replacement (even an ignored file or broken symlink) is a separate change.
      const occupied = await lstat(resolve(repo.repoRoot, original)).catch(
        (error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") throw error;
        },
      );
      if (occupied || (await this.runGit(repo.repoRoot, ["ls-files", "--", original])).stdout)
        throw staleDiff();
    };
    switch (params.action) {
      case "stage": {
        if (params.expectedVersion) await verify();
        this.resolveSessionWorkingDirectory(params.sessionId);
        await this.runGit(repo.repoRoot, ["add", "--", filePath]);
        break;
      }

      case "unstage": {
        const entry = params.expectedVersion
          ? await verify()
          : (await this.workspaceEntries(repo.repoRoot)).find((e) => e.path === filePath);
        if (entry?.previousPath) await checkOriginal(entry.previousPath);
        this.resolveSessionWorkingDirectory(params.sessionId);
        // The implicit HEAD resets to the empty tree on an unborn branch.
        await this.runGit(repo.repoRoot, [
          "reset",
          "-q",
          "--",
          filePath,
          ...(entry?.previousPath ? [entry.previousPath] : []),
        ]);
        break;
      }

      case "discard": {
        const entry = await verify();
        if (isSubmodule(entry)) {
          throw new KotoTransportError(
            createKotoError("invalid_request", "Cannot discard submodule changes", false),
          );
        }
        this.resolveSessionWorkingDirectory(params.sessionId);
        // HEAD can still contain a path deleted in the index, including when
        // an untracked replacement now occupies that same path.
        if (entry.previousPath) {
          const original = entry.previousPath;
          await checkOriginal(original);
          this.resolveSessionWorkingDirectory(params.sessionId);
          await this.runGit(repo.repoRoot, [
            "restore",
            "--source=HEAD",
            "--staged",
            "--worktree",
            "--",
            original,
            filePath,
          ]);
        } else if (entry.head && !entry.head.startsWith("000000:")) {
          await this.runGit(repo.repoRoot, ["checkout", "HEAD", "--", filePath]);
        } else if (entry.untracked) {
          rmSync(resolve(repo.repoRoot, filePath), { force: true });
        } else {
          await this.runGit(repo.repoRoot, ["rm", "-f", "--", filePath]);
        }
        break;
      }
    }

    const summary = await this.getSessionDiffSummary({ sessionId: params.sessionId });

    // Emit compact session.diff.updated event (ONLY file summaries + diffHash, NEVER raw patch bytes)
    const eventFrame = await this.emitDiffUpdatedEvent(params.sessionId, summary, clientActionId);

    const result = sessionGitFileActionResultSchema.parse({
      sessionId: params.sessionId,
      path: filePath,
      action: params.action,
      summary,
      epochId: this.store.getEpochId(),
      sessionSeq: eventFrame.seq,
    });

    this.store.saveClientAction(clientActionId, "session.git.file_action", result);
    return result;
  }

  private async emitDiffUpdatedEvent(
    sessionId: string,
    summary: SessionDiffSummaryResult,
    clientActionId: string,
  ): Promise<EventFrame> {
    const compactFiles: SessionDiffFileSummary[] = summary.files.map((file) => ({
      path: file.path,
      ...(file.previousPath !== undefined ? { previousPath: file.previousPath } : {}),
      status: file.status,
      additions: file.additions,
      deletions: file.deletions,
    }));

    const eventPayload = sessionDiffUpdatedPayloadSchema.parse({
      sessionId,
      diffHash: summary.diffHash,
      files: compactFiles,
      totalAdditions: summary.totalAdditions,
      totalDeletions: summary.totalDeletions,
      updatedAt: summary.generatedAt,
    });

    const eventFrame = this.store.appendSessionEvent(
      sessionId,
      "session.diff.updated",
      eventPayload as unknown as JsonObject,
      { clientActionId },
    );
    this.onSessionEvent(sessionId, eventFrame);
    return eventFrame;
  }

  // Compute the exact tree on a private index, including Git clean filters,
  // before mutating the real index. Recheck the review after this dry run.
  private async reviewedTree(root: string, stageAll: boolean) {
    const dir = await mkdtemp(resolve(tmpdir(), "koto-review-"));
    try {
      const indexFile = resolve(dir, "index");
      const index = (await this.runGit(root, ["rev-parse", "--git-path", "index"])).stdout.replace(
        /\n$/,
        "",
      );
      const source = resolve(root, index);
      if (existsSync(source)) await copyFile(source, indexFile);
      // User hooks belong to the real operation only.
      const dryRun = ["-c", "core.hooksPath=/dev/null"];
      if (stageAll) await this.runGit(root, [...dryRun, "add", "-A"], { indexFile });
      return (await this.runGit(root, [...dryRun, "write-tree"], { indexFile })).stdout.trim();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  private async verifyCommitTarget(root: string, branch: string, head: string | undefined) {
    const ref = await this.runGit(root, ["symbolic-ref", "HEAD"], { allowExitCodes: [128, 1] });
    const sha = await this.runGit(root, ["rev-parse", "--verify", "HEAD"], {
      allowExitCodes: [128, 1],
    });
    if (ref.stdout.trim() !== `refs/heads/${branch}` || (sha.stdout.trim() || undefined) !== head)
      throw staleDiff();
  }

  async commitAndPush(
    params: SessionGitCommitPushParams,
    clientActionId: string,
  ): Promise<SessionGitCommitPushResult> {
    const { cwd } = this.resolveSessionWorkingDirectory(params.sessionId);
    const cached = this.store.getCachedClientAction(clientActionId, "session.git.commit_push");
    if (cached !== null) {
      return sessionGitCommitPushResultSchema.parse(cached);
    }

    const message = params.message.trim();
    if (message.length === 0) {
      throw new KotoTransportError(
        createKotoError("invalid_request", "Commit message must not be empty", false),
      );
    }

    const repo = await this.inspectRepo(cwd);
    if (!repo.isGitRepository) {
      throw new KotoTransportError(
        createKotoError(
          "invalid_request",
          "Session working directory is not a Git repository",
          false,
          { sessionId: params.sessionId, cwd },
        ),
      );
    }

    // Detect unmerged/conflicted paths before attempting commit
    const unmergedRes = await this.runGit(
      repo.repoRoot,
      ["diff", "--name-only", "--diff-filter=U"],
      { allowExitCodes: [0, 1] },
    );
    const conflictedPaths = unmergedRes.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    if (conflictedPaths.length > 0) {
      throw new KotoTransportError(
        createKotoError(
          "conflict",
          `Cannot commit while ${conflictedPaths.length} file(s) have unresolved merge conflicts`,
          false,
          {
            reason: "merge_conflict",
            conflictedFiles: conflictedPaths,
          },
        ),
      );
    }

    // Require an attached branch (not detached HEAD)
    const branchRes = await this.runGit(repo.repoRoot, ["symbolic-ref", "--short", "HEAD"], {
      allowExitCodes: [0, 1, 128],
    });
    const currentBranch = branchRes.exitCode === 0 ? branchRes.stdout.trim() : "";
    if (currentBranch.length === 0) {
      throw new KotoTransportError(
        createKotoError(
          "conflict",
          "Cannot commit and push from a detached HEAD; checkout a branch first",
          false,
          { reason: "detached_head" },
        ),
      );
    }

    const stageAll = params.stageAll ?? true;
    let reviewedTree: string | undefined;
    if (params.expectedWorkspaceVersion) {
      if (params.branch || params.remote || currentBranch !== repo.branch) throw staleDiff();
      const supported = await supportsCommitGuard((dir, args) =>
        this.runGit(dir, args, { allowExitCodes: [1, 128] }),
      );
      if (!supported)
        throw new KotoTransportError(
          createKotoError(
            "conflict",
            "当前 Git 环境无法安全提交，请检查 Git 版本和临时目录的执行权限。",
            false,
          ),
        );
      await this.verifyReview(params.sessionId, params.expectedWorkspaceVersion, true);
      reviewedTree = await this.reviewedTree(repo.repoRoot, stageAll);
      await this.verifyReview(params.sessionId, params.expectedWorkspaceVersion, true);
    }
    if (stageAll) {
      this.resolveSessionWorkingDirectory(params.sessionId);
      await this.runGit(repo.repoRoot, ["add", "-A"]);
    }

    const stagedRes = await this.runGit(repo.repoRoot, ["diff", "--cached", "--name-only"], {
      allowExitCodes: [0, 1],
    });
    const stagedFiles = stagedRes.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    if (stagedFiles.length === 0) {
      throw new KotoTransportError(
        createKotoError(
          "conflict",
          stageAll
            ? "Working tree is clean; there are no changes to commit"
            : "No staged changes to commit",
          false,
          { reason: "nothing_to_commit" },
        ),
      );
    }

    if (reviewedTree) {
      const index = await this.runGit(repo.repoRoot, ["write-tree"]);
      if (index.stdout.trim() !== reviewedTree) throw staleDiff();
      await this.verifyCommitTarget(repo.repoRoot, currentBranch, repo.head);
    }
    const commit = async (hooksPath?: string, guardEnv?: NodeJS.ProcessEnv) => {
      this.resolveSessionWorkingDirectory(params.sessionId);
      return this.runGit(
        repo.repoRoot,
        [...(hooksPath ? ["-c", `core.hooksPath=${hooksPath}`] : []), "commit", "-m", message],
        { allowExitCodes: [0, 1, 128], ...(guardEnv ? { guardEnv } : {}) },
      );
    };
    const guarded = reviewedTree
      ? await withCommitGuard(
          resolve(
            repo.repoRoot,
            (await this.runGit(repo.repoRoot, ["rev-parse", "--git-path", "hooks"])).stdout.replace(
              /\n$/,
              "",
            ),
          ),
          currentBranch,
          reviewedTree,
          repo.head,
          commit,
        )
      : undefined;
    if (guarded?.stale) throw staleDiff();
    const commitRes = guarded ? guarded.result : await commit();
    if (commitRes.exitCode !== 0) {
      throw new KotoTransportError(
        createKotoError(
          "conflict",
          commitRes.stderr.trim() || commitRes.stdout.trim() || "git commit failed",
          false,
          {
            reason: "commit_failed",
            stderr: commitRes.stderr.trim(),
          },
        ),
      );
    }

    const shaRes = await this.runGit(repo.repoRoot, ["rev-parse", "HEAD"]);
    const commitSha = shaRes.stdout.trim();

    if (reviewedTree) {
      if (guarded?.sha !== commitSha) throw staleDiff();
      // Hooks may have changed the tree or moved HEAD inside git commit.
      const committed = await this.runGit(repo.repoRoot, [
        "--no-replace-objects",
        "show",
        "--no-show-signature",
        "-s",
        "--format=%T %P",
        commitSha,
      ]);
      if (committed.stdout.trim() !== [reviewedTree, repo.head].filter(Boolean).join(" "))
        throw staleDiff();
      await this.verifyCommitTarget(repo.repoRoot, currentBranch, commitSha);
    }

    const shouldPush = params.push ?? true;
    let pushed = false;
    let remoteName: string | undefined;
    let upstream: string | undefined;
    let pushOutput: string | undefined;

    if (shouldPush) {
      const targetBranch = params.branch?.trim() || currentBranch;
      if (params.remote?.trim()) {
        remoteName = params.remote.trim();
      } else {
        const configuredRemote = await this.runGit(
          repo.repoRoot,
          ["config", "--get", `branch.${currentBranch}.remote`],
          { allowExitCodes: [0, 1] },
        );
        if (configuredRemote.exitCode === 0 && configuredRemote.stdout.trim().length > 0) {
          remoteName = configuredRemote.stdout.trim();
        } else {
          const remotesRes = await this.runGit(repo.repoRoot, ["remote"], {
            allowExitCodes: [0, 1],
          });
          const remotes = remotesRes.stdout
            .split(/\r?\n/)
            .map((line) => line.trim())
            .filter((line) => line.length > 0);
          remoteName = remotes.includes("origin") ? "origin" : remotes[0];
        }
      }

      if (!remoteName) {
        // Still update diff summary so client sees the committed state
        const summaryAfterCommit = await this.getSessionDiffSummary({
          sessionId: params.sessionId,
        });
        await this.emitDiffUpdatedEvent(params.sessionId, summaryAfterCommit, clientActionId);
        throw new KotoTransportError(
          createKotoError(
            "conflict",
            `Committed ${commitSha.slice(0, 7)}, but no Git remote is configured to push`,
            false,
            {
              reason: "no_remote",
              commitSha,
              branch: currentBranch,
            },
          ),
        );
      }

      const upstreamCheck = await this.runGit(
        repo.repoRoot,
        ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"],
        { allowExitCodes: [0, 128] },
      );
      if (reviewedTree) await this.verifyCommitTarget(repo.repoRoot, currentBranch, commitSha);
      const pushArgs = reviewedTree
        ? ["push", "--no-follow-tags", "--", remoteName, `${commitSha}:refs/heads/${targetBranch}`]
        : upstreamCheck.exitCode === 0
          ? ["push", remoteName, targetBranch]
          : ["push", "-u", remoteName, targetBranch];

      this.resolveSessionWorkingDirectory(params.sessionId);
      const pushRes = await this.runGit(repo.repoRoot, pushArgs, {
        allowExitCodes: [0, 1, 128],
      });
      if (pushRes.exitCode !== 0) {
        const summaryAfterCommit = await this.getSessionDiffSummary({
          sessionId: params.sessionId,
        });
        await this.emitDiffUpdatedEvent(params.sessionId, summaryAfterCommit, clientActionId);
        const rawErr = (pushRes.stderr || pushRes.stdout).trim();
        const isRejected = /rejected|non-fast-forward|fetch first|failed to push some refs/i.test(
          rawErr,
        );
        throw new KotoTransportError(
          createKotoError(
            "conflict",
            `Committed ${commitSha.slice(0, 7)}, but push to ${remoteName}/${targetBranch} failed: ${rawErr || "unknown git push error"}`,
            false,
            {
              reason: isRejected ? "push_rejected" : "push_failed",
              commitSha,
              branch: currentBranch,
              remote: remoteName,
              stderr: rawErr,
            },
          ),
        );
      }

      // A raw SHA refspec cannot set upstream with -u. Track the explicit
      // destination after success, without changing whichever branch is current.
      if (reviewedTree && upstreamCheck.exitCode !== 0) {
        await this.runGit(
          repo.repoRoot,
          [
            "branch",
            `--set-upstream-to=refs/remotes/${remoteName}/${targetBranch}`,
            "--",
            currentBranch,
          ],
          { allowExitCodes: [1, 128] },
        );
      }
      pushed = true;
      upstream = `${remoteName}/${targetBranch}`;
      const combinedOut = [pushRes.stdout.trim(), pushRes.stderr.trim()]
        .filter((s) => s.length > 0)
        .join("\n");
      if (combinedOut.length > 0) {
        pushOutput = combinedOut;
      }
    }

    const summary = await this.getSessionDiffSummary({ sessionId: params.sessionId });
    const eventFrame = await this.emitDiffUpdatedEvent(params.sessionId, summary, clientActionId);

    const result = sessionGitCommitPushResultSchema.parse({
      sessionId: params.sessionId,
      branch: currentBranch,
      commitSha,
      commitMessage: message,
      stagedFilesCount: stagedFiles.length,
      pushed,
      ...(remoteName !== undefined ? { remote: remoteName } : {}),
      ...(upstream !== undefined ? { upstream } : {}),
      ...(pushOutput !== undefined ? { pushOutput } : {}),
      summary,
      epochId: this.store.getEpochId(),
      sessionSeq: eventFrame.seq,
    });

    this.store.saveClientAction(clientActionId, "session.git.commit_push", result);
    return result;
  }

  async checkoutBranch(
    params: SessionGitCheckoutParams,
    clientActionId: string,
  ): Promise<SessionGitCheckoutResult> {
    const { cwd } = this.resolveSessionWorkingDirectory(params.sessionId);
    const cached = this.store.getCachedClientAction(clientActionId, "session.git.checkout");
    if (cached !== null) {
      return sessionGitCheckoutResultSchema.parse(cached);
    }

    const targetBranch = params.branch.trim();
    if (targetBranch.length === 0 || targetBranch.startsWith("-") || /\s|\0/.test(targetBranch)) {
      throw new KotoTransportError(
        createKotoError("invalid_request", `Invalid branch name "${params.branch}"`, false, {
          branch: params.branch,
        }),
      );
    }

    const repo = await this.inspectRepo(cwd);
    if (!repo.isGitRepository) {
      throw new KotoTransportError(
        createKotoError(
          "invalid_request",
          "Session working directory is not a Git repository",
          false,
          { sessionId: params.sessionId, cwd },
        ),
      );
    }

    const previousBranch = repo.branch;
    const checkoutArgs = params.createBranch
      ? ["checkout", "-b", targetBranch]
      : ["checkout", targetBranch, "--"];
    this.resolveSessionWorkingDirectory(params.sessionId);
    const checkoutRes = await this.runGit(repo.repoRoot, checkoutArgs, {
      allowExitCodes: [0, 1, 128],
    });
    if (checkoutRes.exitCode !== 0) {
      throw new KotoTransportError(
        createKotoError(
          "conflict",
          checkoutRes.stderr.trim() ||
            checkoutRes.stdout.trim() ||
            `Failed to checkout branch "${targetBranch}"`,
          false,
          {
            reason: "checkout_failed",
            branch: targetBranch,
            stderr: checkoutRes.stderr.trim(),
          },
        ),
      );
    }

    const updated = this.store.updateSession(
      params.sessionId,
      { branch: targetBranch },
      { emitMachineEvent: true },
    );
    if (updated.machineEvent !== undefined) {
      this.onMachineEvent?.(updated.machineEvent);
    }

    const summary = await this.getSessionDiffSummary({ sessionId: params.sessionId });
    const sessionEvent = await this.emitDiffUpdatedEvent(params.sessionId, summary, clientActionId);

    const result = sessionGitCheckoutResultSchema.parse({
      sessionId: params.sessionId,
      cwd,
      ...(previousBranch !== undefined ? { previousBranch } : {}),
      branch: targetBranch,
      summary,
      epochId: this.store.getEpochId(),
      machineSeq: this.store.getLatestSeq(),
      sessionSeq: sessionEvent.seq,
    });

    this.store.saveClientAction(clientActionId, "session.git.checkout", result);
    return result;
  }
}
