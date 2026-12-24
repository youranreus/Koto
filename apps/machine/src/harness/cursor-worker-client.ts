import { type ChildProcess, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import type {
  AgentModeOption,
  AgentOptions,
  InteractionUpdate,
  McpServerConfig,
  ModelSelection,
  RunResult,
  SDKUserMessage,
  SendOptions,
} from "@cursor/sdk";
import { HarnessProcessCrashError } from "./adapter.ts";

export interface SerializedWorkerError {
  readonly name?: string;
  readonly message: string;
  readonly code?: string;
  readonly status?: number;
  readonly stack?: string;
  readonly servers?: readonly { readonly name: string }[];
  readonly cause?: SerializedWorkerError;
}

export type CursorWorkerAgentOptions = Omit<AgentOptions, "apiKey"> & {
  readonly apiKey?: string;
};

export type CursorWorkerSendOptions = Omit<SendOptions, "onDelta" | "signal"> & {
  readonly model?: ModelSelection;
  readonly mode?: AgentModeOption;
  readonly mcpServers?: Record<string, McpServerConfig>;
};

export interface CursorWorkerOpenInput {
  readonly operation: "create" | "resume";
  readonly agentId?: string;
  readonly storeCwd?: string;
  readonly options: CursorWorkerAgentOptions;
}

export interface CursorWorkerSendInput {
  readonly sessionId: number;
  readonly message: string | SDKUserMessage;
  readonly options?: CursorWorkerSendOptions;
}

export interface CursorWorkerTextGenerateInput {
  readonly prompt: string;
  readonly apiKey: string;
  readonly model: ModelSelection;
  readonly cwd: string;
  readonly stateRoot?: string;
  readonly backendUrl?: string;
}

export interface CursorWorkerContextUsage {
  readonly usedTokens: number;
  readonly maxTokens: number;
}

export type CursorWorkerSteerOutcome = "complete_delivered" | "revert_to_followup" | "queued";

export interface CursorWorkerRunHandle {
  readonly sendId: number;
  readonly runId: string;
  readonly agentId: string;
  readonly wait: Promise<RunResult>;
  cancel(): Promise<void>;
  steer(text: string): Promise<CursorWorkerSteerOutcome>;
}

export type CursorWorkerRequest =
  | {
      readonly id: number;
      readonly type: "open";
      readonly operation: "create" | "resume";
      readonly agentId?: string;
      readonly storeCwd?: string;
      readonly options: CursorWorkerAgentOptions;
    }
  | {
      readonly id: number;
      readonly type: "send";
      readonly sessionId: number;
      readonly message: string | SDKUserMessage;
      readonly options?: CursorWorkerSendOptions;
    }
  | {
      readonly id: number;
      readonly type: "summarize";
      readonly sessionId: number;
    }
  | {
      readonly id: number;
      readonly type: "steer";
      readonly sendId: number;
      readonly text: string;
    }
  | {
      readonly id: number;
      readonly type: "cancel";
      readonly sendId: number;
    }
  | {
      readonly id: number;
      readonly type: "readContextUsage";
      readonly sessionId: number;
    }
  | {
      readonly id: number;
      readonly type: "runCheckpointed";
      readonly sessionId: number;
      readonly runId?: string;
    }
  | {
      readonly id: number;
      readonly type: "closeSession";
      readonly sessionId: number;
    }
  | {
      readonly id: number;
      readonly type: "textGenerate";
      readonly prompt: string;
      readonly apiKey: string;
      readonly model: ModelSelection;
      readonly cwd: string;
      readonly stateRoot?: string;
      readonly backendUrl?: string;
    }
  | {
      readonly id: number;
      readonly type: "cancelTextGenerate";
      readonly textGenerateId: number;
    }
  | {
      readonly id: number;
      readonly type: "close";
    };

export type CursorWorkerMessage =
  | {
      readonly type: "response";
      readonly id: number;
      readonly ok: true;
      readonly result: unknown;
    }
  | {
      readonly type: "response";
      readonly id: number;
      readonly ok: false;
      readonly error: SerializedWorkerError;
    }
  | {
      readonly type: "delta";
      readonly sendId: number;
      readonly update: InteractionUpdate;
    }
  | {
      readonly type: "runDone";
      readonly sendId: number;
      readonly ok: true;
      readonly result: RunResult;
    }
  | {
      readonly type: "runDone";
      readonly sendId: number;
      readonly ok: false;
      readonly error: SerializedWorkerError;
    };

export interface CursorWorkerClient {
  open(
    input: CursorWorkerOpenInput,
  ): Promise<{ readonly sessionId: number; readonly agentId: string }>;
  send(
    input: CursorWorkerSendInput,
    onDelta?: (update: InteractionUpdate) => void,
  ): Promise<CursorWorkerRunHandle>;
  summarize(
    sessionId: number,
    onDelta?: (update: InteractionUpdate) => void,
  ): Promise<CursorWorkerRunHandle>;
  steer(sendId: number, text: string): Promise<CursorWorkerSteerOutcome>;
  cancel(sendId: number): Promise<void>;
  readContextUsage(sessionId: number): Promise<CursorWorkerContextUsage | null>;
  runCheckpointed(sessionId: number, runId?: string): Promise<boolean>;
  closeSession(sessionId: number): Promise<void>;
  textGenerate(input: CursorWorkerTextGenerateInput, signal?: AbortSignal): Promise<RunResult>;
  onCrash(listener: (error: HarnessProcessCrashError) => void): () => void;
  isAlive(): boolean;
  close(): Promise<void>;
}

const MAX_ERROR_CAUSE_DEPTH = 6;
const MAX_STDERR_TAIL_BYTES = 8 * 1024;
const CLOSE_GRACE_MS = 3_000;

export function serializeCursorWorkerError(
  error: unknown,
  depth = 0,
  seen = new Set<unknown>(),
): SerializedWorkerError {
  if (typeof error !== "object" || error === null) {
    return { message: String(error) };
  }
  if (seen.has(error)) {
    return { message: "[Circular error]" };
  }
  seen.add(error);

  const name =
    typeof Reflect.get(error, "name") === "string" ? String(Reflect.get(error, "name")) : undefined;
  const rawMessage = Reflect.get(error, "message");
  const message =
    typeof rawMessage === "string" && rawMessage.length > 0
      ? rawMessage
      : error instanceof Error
        ? error.name
        : String(error);
  const code =
    typeof Reflect.get(error, "code") === "string" ? String(Reflect.get(error, "code")) : undefined;
  const status =
    typeof Reflect.get(error, "status") === "number"
      ? Number(Reflect.get(error, "status"))
      : undefined;
  const stack =
    typeof Reflect.get(error, "stack") === "string"
      ? String(Reflect.get(error, "stack"))
      : undefined;

  const rawServers = Reflect.get(error, "servers");
  let servers: Array<{ readonly name: string }> | undefined;
  if (Array.isArray(rawServers)) {
    servers = [];
    for (const entry of rawServers) {
      if (typeof entry === "object" && entry !== null) {
        const serverName = Reflect.get(entry, "name");
        if (typeof serverName === "string" && serverName.length > 0) {
          servers.push({ name: serverName });
        }
      }
    }
    if (servers.length === 0) {
      servers = undefined;
    }
  }

  const rawCause = Reflect.get(error, "cause");
  const cause =
    rawCause !== undefined && depth < MAX_ERROR_CAUSE_DEPTH
      ? serializeCursorWorkerError(rawCause, depth + 1, seen)
      : undefined;

  return {
    ...(name !== undefined ? { name } : {}),
    message,
    ...(code !== undefined ? { code } : {}),
    ...(status !== undefined ? { status } : {}),
    ...(stack !== undefined ? { stack } : {}),
    ...(servers !== undefined ? { servers } : {}),
    ...(cause !== undefined ? { cause } : {}),
  };
}

export function deserializeCursorWorkerError(serialized: SerializedWorkerError): Error {
  const cause =
    serialized.cause !== undefined ? deserializeCursorWorkerError(serialized.cause) : undefined;
  const err = new Error(serialized.message, cause !== undefined ? { cause } : undefined);
  if (serialized.name !== undefined) {
    err.name = serialized.name;
  }
  if (serialized.code !== undefined) {
    Reflect.set(err, "code", serialized.code);
  }
  if (serialized.status !== undefined) {
    Reflect.set(err, "status", serialized.status);
  }
  if (serialized.servers !== undefined) {
    Reflect.set(err, "servers", serialized.servers);
  }
  if (serialized.stack !== undefined) {
    err.stack = serialized.stack;
  }
  return err;
}

export function extractBlockedInlineMcpServers(cause: unknown): string[] {
  const seen = new Set<unknown>();
  let current: unknown = cause;
  while (typeof current === "object" && current !== null && !seen.has(current)) {
    seen.add(current);
    const name = Reflect.get(current, "name");
    const servers = Reflect.get(current, "servers");
    if (name === "InlineMcpServersBlockedError" && Array.isArray(servers)) {
      const names: string[] = [];
      for (const entry of servers) {
        if (typeof entry === "object" && entry !== null) {
          const serverName = Reflect.get(entry, "name");
          if (typeof serverName === "string" && serverName.length > 0) {
            names.push(serverName);
          }
        }
      }
      return names;
    }
    current = Reflect.get(current, "cause");
  }
  return [];
}

const SANDBOX_ERROR_PATTERN =
  /sandboxing is not supported|cursorsandbox|apparmor|sandbox(?:\s+helper|\s+init|\s+startup|\s+binary)?.*(?:unsupported|unavailable|failed|blocked|denied|not found)/i;

export function isCursorSandboxUnsupportedError(cause: unknown): boolean {
  const seen = new Set<unknown>();
  let current: unknown = cause;
  while (typeof current === "object" && current !== null && !seen.has(current)) {
    seen.add(current);
    const name = Reflect.get(current, "name");
    if (name === "CursorSandboxUnavailableError") {
      return true;
    }
    const message = Reflect.get(current, "message");
    if (typeof message === "string" && SANDBOX_ERROR_PATTERN.test(message)) {
      return true;
    }
    current = Reflect.get(current, "cause");
  }
  return false;
}

export function isCursorModelUnavailableError(cause: unknown): boolean {
  const seen = new Set<unknown>();
  let current: unknown = cause;
  while (typeof current === "object" && current !== null && !seen.has(current)) {
    seen.add(current);
    const name = Reflect.get(current, "name");
    const message = Reflect.get(current, "message");
    if (
      name === "ConfigurationError" &&
      typeof message === "string" &&
      message.startsWith("Cannot use this model:")
    ) {
      return true;
    }
    current = Reflect.get(current, "cause");
  }
  return false;
}

const CURSOR_USAGE_LIMIT_CODE =
  /^(?:resource_exhausted|rate_limited(?:_changeable)?|\w*_usage_limit|\w*_rate_limit(?:_exceeded)?)$/i;

export function isCursorUsageLimitError(cause: unknown): boolean {
  const seen = new Set<unknown>();
  let current: unknown = cause;
  while (typeof current === "object" && current !== null && !seen.has(current)) {
    seen.add(current);
    const name = Reflect.get(current, "name");
    const status = Reflect.get(current, "status");
    const code = Reflect.get(current, "code");
    if (
      name === "RateLimitError" ||
      status === 429 ||
      (typeof code === "string" && CURSOR_USAGE_LIMIT_CODE.test(code))
    ) {
      return true;
    }
    current = Reflect.get(current, "cause");
  }
  return false;
}

export function isCursorCancellationError(cause: unknown): boolean {
  const seen = new Set<unknown>();
  let current: unknown = cause;
  while (typeof current === "object" && current !== null && !seen.has(current)) {
    seen.add(current);
    if (Reflect.get(current, "name") === "AbortError") {
      return true;
    }
    current = Reflect.get(current, "cause");
  }
  return false;
}

export interface ProcessCursorWorkerClientOptions {
  readonly workerScriptPath?: string;
  readonly workerArgs?: readonly string[];
  readonly getEnv?: () => NodeJS.ProcessEnv;
  readonly onCrash?: (error: HarnessProcessCrashError) => void;
}

interface PendingRpc {
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
}

interface ActiveRunEntry {
  readonly onDelta: ((update: InteractionUpdate) => void) | undefined;
  readonly resolve: (result: RunResult) => void;
  readonly reject: (error: Error) => void;
}

const DEFAULT_WORKER_SCRIPT_PATH = fileURLToPath(new URL("./cursor-worker.ts", import.meta.url));

/**
 * Manages a long-lived Node child process hosting `@cursor/sdk` over NDJSON stdio.
 * Unexpected crashes reject all in-flight RPCs/runs with `HarnessProcessCrashError`
 * and clear the child handle so subsequent requests cleanly respawn a fresh worker.
 */
export class ProcessCursorWorkerClient implements CursorWorkerClient {
  private readonly workerScriptPath: string;
  private readonly workerArgs: readonly string[];
  private readonly getEnv: () => NodeJS.ProcessEnv;
  private readonly crashListeners = new Set<(error: HarnessProcessCrashError) => void>();

  private child: ChildProcess | null = null;
  private closingGracefully = false;
  private nextId = 1;
  private stderrTail = "";
  private readonly pendingRpcs = new Map<number, PendingRpc>();
  private readonly activeRuns = new Map<number, ActiveRunEntry>();

  constructor(options: ProcessCursorWorkerClientOptions = {}) {
    this.workerScriptPath = options.workerScriptPath ?? DEFAULT_WORKER_SCRIPT_PATH;
    this.workerArgs = options.workerArgs ?? [];
    this.getEnv = options.getEnv ?? (() => process.env);
    if (options.onCrash !== undefined) {
      this.crashListeners.add(options.onCrash);
    }
  }

  onCrash(listener: (error: HarnessProcessCrashError) => void): () => void {
    this.crashListeners.add(listener);
    return () => {
      this.crashListeners.delete(listener);
    };
  }

  isAlive(): boolean {
    return this.child !== null && !this.child.killed && this.child.exitCode === null;
  }

  private ensureWorker(): ChildProcess {
    if (this.isAlive() && this.child !== null) {
      return this.child;
    }

    this.closingGracefully = false;
    this.stderrTail = "";

    const env = { ...this.getEnv() };
    delete env.ELECTRON_RUN_AS_NODE;

    const child = spawn(process.execPath, [this.workerScriptPath, ...this.workerArgs], {
      stdio: ["pipe", "pipe", "pipe"],
      env,
    });
    this.child = child;

    child.stderr?.on("data", (chunk: Buffer | string) => {
      const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
      this.stderrTail += text;
      if (this.stderrTail.length > MAX_STDERR_TAIL_BYTES) {
        this.stderrTail = this.stderrTail.slice(-MAX_STDERR_TAIL_BYTES);
      }
    });

    child.stdin?.on("error", () => {
      // Handled via exit/close/error below.
    });

    if (child.stdout !== null) {
      const rl = createInterface({ input: child.stdout });
      rl.on("line", (line) => {
        if (this.child !== child) {
          return;
        }
        const trimmed = line.trim();
        if (trimmed.length === 0) {
          return;
        }
        let parsed: CursorWorkerMessage;
        try {
          parsed = JSON.parse(trimmed) as CursorWorkerMessage;
        } catch {
          return;
        }
        this.handleWorkerMessage(parsed);
      });
      rl.on("error", () => {
        // Handled via child close/error.
      });
    }

    const handleTermination = (
      exitCode: number | null,
      signal: NodeJS.Signals | null,
      spawnError?: Error,
    ) => {
      if (this.child !== child) {
        return;
      }
      this.child = null;
      const wasGraceful = this.closingGracefully;
      this.closingGracefully = false;

      const message =
        spawnError !== undefined
          ? `Grok Build worker failed to start: ${spawnError.message}`
          : `Grok Build worker exited unexpectedly (code=${exitCode ?? "null"}, signal=${signal ?? "null"})`;
      const crashErr = new HarnessProcessCrashError(message, exitCode, signal, this.stderrTail);

      const pending = Array.from(this.pendingRpcs.values());
      this.pendingRpcs.clear();
      for (const entry of pending) {
        entry.reject(crashErr);
      }

      const runs = Array.from(this.activeRuns.values());
      this.activeRuns.clear();
      for (const run of runs) {
        run.reject(crashErr);
      }

      if (!wasGraceful) {
        for (const listener of [...this.crashListeners]) {
          try {
            listener(crashErr);
          } catch {
            // Listener failures must not interfere with crash cleanup.
          }
        }
      }
    };

    child.once("error", (err) => {
      handleTermination(null, null, err);
    });
    child.once("close", (code, signal) => {
      handleTermination(code, signal);
    });

    return child;
  }

  private handleWorkerMessage(msg: CursorWorkerMessage): void {
    switch (msg.type) {
      case "response": {
        const pending = this.pendingRpcs.get(msg.id);
        if (pending === undefined) {
          return;
        }
        this.pendingRpcs.delete(msg.id);
        if (msg.ok) {
          pending.resolve(msg.result);
        } else {
          pending.reject(deserializeCursorWorkerError(msg.error));
        }
        return;
      }
      case "delta": {
        const run = this.activeRuns.get(msg.sendId);
        if (run?.onDelta !== undefined) {
          try {
            run.onDelta(msg.update);
          } catch {
            // Downstream callback errors are handled by caller.
          }
        }
        return;
      }
      case "runDone": {
        const run = this.activeRuns.get(msg.sendId);
        if (run === undefined) {
          return;
        }
        this.activeRuns.delete(msg.sendId);
        if (msg.ok) {
          run.resolve(msg.result);
        } else {
          run.reject(deserializeCursorWorkerError(msg.error));
        }
        return;
      }
    }
  }

  private sendRequest<T>(request: CursorWorkerRequest): Promise<T> {
    const child = this.ensureWorker();
    return new Promise<T>((resolve, reject) => {
      if (child.stdin === null || child.stdin.destroyed) {
        reject(
          new HarnessProcessCrashError(
            "Grok Build worker stdin is closed",
            null,
            null,
            this.stderrTail,
          ),
        );
        return;
      }
      this.pendingRpcs.set(request.id, {
        resolve: resolve as (value: unknown) => void,
        reject,
      });
      try {
        child.stdin.write(`${JSON.stringify(request)}\n`);
      } catch (err) {
        this.pendingRpcs.delete(request.id);
        reject(
          new HarnessProcessCrashError(
            `Failed to write to Grok Build worker: ${err instanceof Error ? err.message : String(err)}`,
            null,
            null,
            this.stderrTail,
          ),
        );
      }
    });
  }

  async open(
    input: CursorWorkerOpenInput,
  ): Promise<{ readonly sessionId: number; readonly agentId: string }> {
    const id = this.nextId++;
    const result = await this.sendRequest<{ readonly agentId: string }>({
      id,
      type: "open",
      operation: input.operation,
      ...(input.agentId !== undefined ? { agentId: input.agentId } : {}),
      ...(input.storeCwd !== undefined ? { storeCwd: input.storeCwd } : {}),
      options: input.options,
    });
    return { sessionId: id, agentId: result.agentId };
  }

  private async startRunRequest(
    request:
      | {
          readonly id: number;
          readonly type: "send";
          readonly sessionId: number;
          readonly message: string | SDKUserMessage;
          readonly options?: CursorWorkerSendOptions;
        }
      | {
          readonly id: number;
          readonly type: "summarize";
          readonly sessionId: number;
        },
    onDelta?: (update: InteractionUpdate) => void,
  ): Promise<CursorWorkerRunHandle> {
    let resolveRun!: (result: RunResult) => void;
    let rejectRun!: (error: Error) => void;
    const wait = new Promise<RunResult>((resolve, reject) => {
      resolveRun = resolve;
      rejectRun = reject;
    });

    // Register before writing the request so early deltas or runDone frames are never lost.
    this.activeRuns.set(request.id, {
      onDelta,
      resolve: resolveRun,
      reject: rejectRun,
    });

    let started: { readonly runId: string; readonly agentId: string };
    try {
      started = await this.sendRequest<{ readonly runId: string; readonly agentId: string }>(
        request,
      );
    } catch (err) {
      this.activeRuns.delete(request.id);
      // Avoid unhandled rejection on the internal wait promise since caller receives the send rejection.
      wait.catch(() => undefined);
      rejectRun(err instanceof Error ? err : new Error(String(err)));
      throw err;
    }

    return {
      sendId: request.id,
      runId: started.runId,
      agentId: started.agentId,
      wait,
      cancel: () => this.cancel(request.id),
      steer: (text: string) => this.steer(request.id, text),
    };
  }

  async send(
    input: CursorWorkerSendInput,
    onDelta?: (update: InteractionUpdate) => void,
  ): Promise<CursorWorkerRunHandle> {
    const id = this.nextId++;
    return this.startRunRequest(
      {
        id,
        type: "send",
        sessionId: input.sessionId,
        message: input.message,
        ...(input.options !== undefined ? { options: input.options } : {}),
      },
      onDelta,
    );
  }

  async summarize(
    sessionId: number,
    onDelta?: (update: InteractionUpdate) => void,
  ): Promise<CursorWorkerRunHandle> {
    const id = this.nextId++;
    return this.startRunRequest(
      {
        id,
        type: "summarize",
        sessionId,
      },
      onDelta,
    );
  }

  async steer(sendId: number, text: string): Promise<CursorWorkerSteerOutcome> {
    const id = this.nextId++;
    return this.sendRequest<CursorWorkerSteerOutcome>({
      id,
      type: "steer",
      sendId,
      text,
    });
  }

  async cancel(sendId: number): Promise<void> {
    if (!this.isAlive()) {
      return;
    }
    const id = this.nextId++;
    await this.sendRequest<null>({
      id,
      type: "cancel",
      sendId,
    });
  }

  async readContextUsage(sessionId: number): Promise<CursorWorkerContextUsage | null> {
    if (!this.isAlive()) {
      return null;
    }
    const id = this.nextId++;
    return this.sendRequest<CursorWorkerContextUsage | null>({
      id,
      type: "readContextUsage",
      sessionId,
    });
  }

  async runCheckpointed(sessionId: number, runId?: string): Promise<boolean> {
    if (!this.isAlive()) {
      return false;
    }
    const id = this.nextId++;
    return this.sendRequest<boolean>({
      id,
      type: "runCheckpointed",
      sessionId,
      ...(runId !== undefined ? { runId } : {}),
    });
  }

  async closeSession(sessionId: number): Promise<void> {
    if (!this.isAlive()) {
      return;
    }
    const id = this.nextId++;
    await this.sendRequest<null>({
      id,
      type: "closeSession",
      sessionId,
    });
  }

  async textGenerate(
    input: CursorWorkerTextGenerateInput,
    signal?: AbortSignal,
  ): Promise<RunResult> {
    if (signal?.aborted) {
      const abortErr = new Error("Text generation aborted");
      abortErr.name = "AbortError";
      throw abortErr;
    }
    const id = this.nextId++;
    const onAbort = () => {
      if (!this.isAlive()) return;
      const cancelId = this.nextId++;
      void this.sendRequest<null>({
        id: cancelId,
        type: "cancelTextGenerate",
        textGenerateId: id,
      }).catch(() => undefined);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      return await this.sendRequest<RunResult>({
        id,
        type: "textGenerate",
        prompt: input.prompt,
        apiKey: input.apiKey,
        model: input.model,
        cwd: input.cwd,
        ...(input.stateRoot !== undefined ? { stateRoot: input.stateRoot } : {}),
        ...(input.backendUrl !== undefined ? { backendUrl: input.backendUrl } : {}),
      });
    } finally {
      signal?.removeEventListener("abort", onAbort);
    }
  }

  async close(): Promise<void> {
    const child = this.child;
    if (child === null) {
      return;
    }
    this.closingGracefully = true;
    const id = this.nextId++;
    try {
      await Promise.race([
        this.sendRequest<null>({ id, type: "close" }),
        new Promise<void>((resolve) => setTimeout(resolve, CLOSE_GRACE_MS)),
      ]);
    } catch {
      // Ignore errors while shutting down.
    }
    if (this.child === child && child.exitCode === null) {
      try {
        child.kill("SIGTERM");
      } catch {
        // Already gone.
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          try {
            child.kill("SIGKILL");
          } catch {
            // Ignore.
          }
          resolve();
        }, 1_000);
        child.once("close", () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    this.child = null;
  }
}
