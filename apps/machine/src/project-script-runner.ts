import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import {
  type ProjectScriptRunParams,
  type ProjectScriptRunResult,
  projectScriptRunResultSchema,
} from "@koto/protocol";
import { createKotoError, KotoTransportError } from "@koto/transport";
import type { MachineStore } from "./store.ts";

export const DEFAULT_SCRIPT_TIMEOUT_MS = 30_000;
export const MAX_SCRIPT_TIMEOUT_MS = 120_000;
export const MAX_SCRIPT_OUTPUT_BYTES = 64 * 1024;

export interface ProjectScriptRunnerOptions {
  readonly store: MachineStore;
  readonly getEnv: () => NodeJS.ProcessEnv;
  readonly defaultTimeoutMs?: number;
  readonly maxTimeoutMs?: number;
  readonly maxOutputBytes?: number;
}

function resolveSafeWorkingDirectory(baseCwd: string, workingDirectory?: string): string {
  const realBase = existsSync(baseCwd) ? realpathSync(baseCwd) : resolve(baseCwd);
  if (workingDirectory === undefined || workingDirectory.trim().length === 0) {
    return realBase;
  }

  const trimmed = workingDirectory.trim();
  if (trimmed.includes("\0") || isAbsolute(trimmed)) {
    throw new KotoTransportError(
      createKotoError(
        "invalid_request",
        `Script workingDirectory "${workingDirectory}" must be a relative path inside the project`,
        false,
        { workingDirectory },
      ),
    );
  }

  const candidate = resolve(realBase, trimmed);
  const rel = relative(realBase, candidate);
  if (rel.startsWith("..") || isAbsolute(rel)) {
    throw new KotoTransportError(
      createKotoError(
        "invalid_request",
        `Script workingDirectory "${workingDirectory}" escapes project root`,
        false,
        { workingDirectory },
      ),
    );
  }

  if (!existsSync(candidate) || !statSync(candidate).isDirectory()) {
    throw new KotoTransportError(
      createKotoError(
        "not_found",
        `Script workingDirectory "${workingDirectory}" does not exist`,
        false,
        { workingDirectory, cwd: candidate },
      ),
    );
  }

  return realpathSync(candidate);
}

function killProcessGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  const pid = child.pid;
  if (pid === undefined) {
    return;
  }
  try {
    process.kill(-pid, signal);
  } catch {
    try {
      child.kill(signal);
    } catch {
      // Already exited
    }
  }
}

export class ProjectScriptRunner {
  private readonly store: MachineStore;
  private readonly getEnv: () => NodeJS.ProcessEnv;
  private readonly defaultTimeoutMs: number;
  private readonly maxTimeoutMs: number;
  private readonly maxOutputBytes: number;
  private readonly activeChildren = new Set<ChildProcess>();

  constructor(options: ProjectScriptRunnerOptions) {
    this.store = options.store;
    this.getEnv = options.getEnv;
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? DEFAULT_SCRIPT_TIMEOUT_MS;
    this.maxTimeoutMs = options.maxTimeoutMs ?? MAX_SCRIPT_TIMEOUT_MS;
    this.maxOutputBytes = options.maxOutputBytes ?? MAX_SCRIPT_OUTPUT_BYTES;
  }

  async runScript(params: ProjectScriptRunParams): Promise<ProjectScriptRunResult> {
    const project = this.store.getProject(params.projectId);
    if (project === undefined) {
      throw new KotoTransportError(
        createKotoError("not_found", `Project "${params.projectId}" not found`, false, {
          projectId: params.projectId,
        }),
      );
    }

    const script = (project.quickScripts ?? []).find((item) => item.scriptId === params.scriptId);
    if (script === undefined) {
      throw new KotoTransportError(
        createKotoError(
          "not_found",
          `Quick script "${params.scriptId}" is not configured on project "${project.name}"`,
          false,
          { projectId: params.projectId, scriptId: params.scriptId },
        ),
      );
    }

    let baseCwd = project.rootPath;
    if (params.sessionId !== undefined) {
      const session = this.store.getSession(params.sessionId);
      if (session === undefined) {
        throw new KotoTransportError(
          createKotoError("not_found", `Coding Session "${params.sessionId}" not found`, false, {
            sessionId: params.sessionId,
          }),
        );
      }
      if (session.projectId !== project.projectId) {
        throw new KotoTransportError(
          createKotoError(
            "invalid_request",
            `Coding Session "${params.sessionId}" does not belong to project "${project.projectId}"`,
            false,
            { projectId: project.projectId, sessionId: params.sessionId },
          ),
        );
      }
      baseCwd = session.cwd;
    }

    const cwd = resolveSafeWorkingDirectory(baseCwd, script.workingDirectory);
    const requestedTimeout = params.timeoutMs ?? script.timeoutMs ?? this.defaultTimeoutMs;
    const timeoutMs = Math.min(Math.max(100, requestedTimeout), this.maxTimeoutMs);

    const env = this.getEnv();
    const shell =
      typeof env.SHELL === "string" && env.SHELL.trim().length > 0 ? env.SHELL.trim() : "/bin/sh";

    const startedAtMs = Date.now();
    const startedAt = new Date(startedAtMs).toISOString();

    return await new Promise<ProjectScriptRunResult>((resolvePromise, rejectPromise) => {
      const child = spawn(shell, ["-lc", script.command], {
        cwd,
        env,
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
      this.activeChildren.add(child);

      let stdoutChunks: Buffer[] = [];
      let stderrChunks: Buffer[] = [];
      let stdoutBytes = 0;
      let stderrBytes = 0;
      let truncated = false;
      let timedOut = false;
      let settled = false;
      let killEscalationTimer: ReturnType<typeof setTimeout> | undefined;

      const appendChunk = (chunk: Buffer, target: Buffer[], currentBytes: number): number => {
        if (currentBytes >= this.maxOutputBytes) {
          truncated = true;
          return currentBytes;
        }
        const remaining = this.maxOutputBytes - currentBytes;
        if (chunk.byteLength > remaining) {
          target.push(chunk.subarray(0, remaining));
          truncated = true;
          return this.maxOutputBytes;
        }
        target.push(chunk);
        return currentBytes + chunk.byteLength;
      };

      child.stdout?.on("data", (chunk: Buffer) => {
        stdoutBytes = appendChunk(chunk, stdoutChunks, stdoutBytes);
      });
      child.stderr?.on("data", (chunk: Buffer) => {
        stderrBytes = appendChunk(chunk, stderrChunks, stderrBytes);
      });

      const timeoutTimer = setTimeout(() => {
        timedOut = true;
        killProcessGroup(child, "SIGTERM");
        killEscalationTimer = setTimeout(() => {
          killProcessGroup(child, "SIGKILL");
        }, 500);
        killEscalationTimer.unref?.();
      }, timeoutMs);
      timeoutTimer.unref?.();

      const cleanup = () => {
        clearTimeout(timeoutTimer);
        if (killEscalationTimer !== undefined) {
          clearTimeout(killEscalationTimer);
        }
        this.activeChildren.delete(child);
      };

      child.on("error", (err) => {
        if (settled) {
          return;
        }
        settled = true;
        cleanup();
        rejectPromise(
          new KotoTransportError(
            createKotoError(
              "internal_error",
              `Failed to execute script "${script.name}": ${err.message}`,
              false,
              {
                projectId: project.projectId,
                scriptId: script.scriptId,
              },
            ),
          ),
        );
      });

      child.on("close", (code, signal) => {
        if (settled) {
          return;
        }
        settled = true;
        cleanup();

        const completedAtMs = Date.now();
        const completedAt = new Date(completedAtMs).toISOString();
        const stdout = Buffer.concat(stdoutChunks).toString("utf8");
        const stderr = Buffer.concat(stderrChunks).toString("utf8");
        stdoutChunks = [];
        stderrChunks = [];

        resolvePromise(
          projectScriptRunResultSchema.parse({
            projectId: project.projectId,
            scriptId: script.scriptId,
            name: script.name,
            command: script.command,
            cwd,
            ...(code !== null ? { exitCode: code } : {}),
            ...(signal !== null ? { signal } : {}),
            stdout,
            stderr,
            timedOut,
            truncated,
            durationMs: Math.max(0, completedAtMs - startedAtMs),
            startedAt,
            completedAt,
          }),
        );
      });
    });
  }

  stop(): void {
    for (const child of this.activeChildren) {
      killProcessGroup(child, "SIGTERM");
    }
    this.activeChildren.clear();
  }
}
