import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { HarnessProcessCrashError } from "./adapter.ts";

export interface JsonRpcErrorObject {
  readonly code: number;
  readonly message: string;
  readonly data?: unknown;
}

export class AcpJsonRpcError extends Error {
  readonly code: number;
  readonly data?: unknown;

  constructor(error: JsonRpcErrorObject) {
    super(error.message);
    this.name = "AcpJsonRpcError";
    this.code = error.code;
    this.data = error.data;
  }
}

export class AcpProcessCrashError extends HarnessProcessCrashError {
  constructor(
    message: string,
    exitCode: number | null,
    signal: NodeJS.Signals | null,
    stderrTail: string,
  ) {
    super(message, exitCode, signal, stderrTail);
    this.name = "AcpProcessCrashError";
  }
}

export interface AcpJsonRpcClientOptions {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly requestTimeoutMs?: number;
  readonly onNotification?: (method: string, params: unknown) => void;
  readonly onRequest?: (method: string, params: unknown, signal: AbortSignal) => Promise<unknown>;
  readonly onUnexpectedExit?: (error: AcpProcessCrashError) => void;
}

interface PendingRequest {
  readonly method: string;
  readonly resolve: (value: unknown) => void;
  readonly reject: (err: Error) => void;
  readonly timer: ReturnType<typeof setTimeout> | null;
}

const MAX_STDERR_TAIL_CHARS = 4096;

export class AcpJsonRpcClient {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly requestTimeoutMs: number;
  private readonly onNotification: ((method: string, params: unknown) => void) | undefined;
  private readonly incoming = new Map<unknown, AbortController>();
  private readonly onRequest:
    | ((method: string, params: unknown, signal: AbortSignal) => Promise<unknown>)
    | undefined;
  private readonly onUnexpectedExit: ((error: AcpProcessCrashError) => void) | undefined;

  private readonly pending = new Map<number, PendingRequest>();
  private nextId = 1;
  private stdoutBuffer = "";
  private stderrTail = "";
  private secret: string | undefined;

  redact(secret: string | undefined) {
    this.secret = secret;
  }

  private sanitized(text: string) {
    return this.secret ? text.replaceAll(this.secret, "[redacted]") : text;
  }

  private closing = false;
  private exited = false;

  constructor(options: AcpJsonRpcClientOptions) {
    this.requestTimeoutMs = options.requestTimeoutMs ?? 120_000;
    this.onNotification = options.onNotification;
    this.onRequest = options.onRequest;
    this.onUnexpectedExit = options.onUnexpectedExit;

    this.child = spawn(options.command, [...options.args], {
      cwd: options.cwd,
      env: options.env,
      stdio: ["pipe", "pipe", "pipe"],
    });

    this.child.stdout.setEncoding("utf8");
    this.child.stdout.on("data", (chunk: string) => {
      this.handleStdoutChunk(chunk);
    });

    this.child.stderr.setEncoding("utf8");
    this.child.stderr.on("data", (chunk: string) => {
      this.stderrTail = this.sanitized(this.stderrTail + chunk).slice(-MAX_STDERR_TAIL_CHARS);
    });

    this.child.on("error", (err) => {
      const crashErr = new AcpProcessCrashError(
        `ACP child process error: ${err.message}`,
        null,
        null,
        this.stderrTail,
      );
      this.handleExit(crashErr);
    });

    this.child.on("exit", (code, signal) => {
      const crashErr = new AcpProcessCrashError(
        `ACP child process exited unexpectedly (code=${code ?? "null"}, signal=${signal ?? "null"})`,
        code,
        signal,
        this.stderrTail,
      );
      this.handleExit(crashErr);
    });
  }

  get pid(): number | undefined {
    return this.child.pid;
  }

  isAlive(): boolean {
    return !this.exited && !this.closing;
  }

  request<T = unknown>(method: string, params?: unknown, timeoutMs?: number): Promise<T> {
    if (this.exited || this.closing) {
      return Promise.reject(
        new AcpProcessCrashError(
          `Cannot send JSON-RPC request "${method}": ACP process is not running`,
          null,
          null,
          this.stderrTail,
        ),
      );
    }

    const id = this.nextId++;
    const effectiveTimeout = timeoutMs ?? this.requestTimeoutMs;

    return new Promise<T>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      if (effectiveTimeout > 0) {
        timer = setTimeout(() => {
          this.pending.delete(id);
          reject(
            new Error(`ACP JSON-RPC request "${method}" timed out after ${effectiveTimeout}ms`),
          );
        }, effectiveTimeout);
        timer.unref();
      }

      this.pending.set(id, {
        method,
        resolve: resolve as (value: unknown) => void,
        reject,
        timer,
      });

      const payload =
        params !== undefined
          ? { jsonrpc: "2.0", id, method, params }
          : { jsonrpc: "2.0", id, method };

      this.writeLine(payload, (err) => {
        if (err) {
          const entry = this.pending.get(id);
          if (entry) {
            if (entry.timer !== null) {
              clearTimeout(entry.timer);
            }
            this.pending.delete(id);
            reject(err);
          }
        }
      });
    });
  }

  notify(method: string, params?: unknown): void {
    if (this.exited || this.closing) {
      return;
    }
    const payload =
      params !== undefined ? { jsonrpc: "2.0", method, params } : { jsonrpc: "2.0", method };
    this.writeLine(payload);
  }

  async close(graceMs = 500): Promise<void> {
    if (this.exited) {
      this.closing = true;
      return;
    }
    this.closing = true;
    this.rejectAllPending(new Error("ACP JSON-RPC client closed"));

    try {
      this.child.stdin.end();
    } catch {
      // ignore
    }

    await new Promise<void>((resolve) => {
      if (this.exited) {
        resolve();
        return;
      }

      const onDone = () => {
        clearTimeout(killTimer);
        clearTimeout(hardTimer);
        resolve();
      };

      this.child.once("exit", onDone);

      try {
        this.child.kill("SIGTERM");
      } catch {
        onDone();
        return;
      }

      const killTimer = setTimeout(() => {
        if (!this.exited) {
          try {
            this.child.kill("SIGKILL");
          } catch {
            // ignore
          }
        }
      }, graceMs);
      killTimer.unref();

      const hardTimer = setTimeout(() => {
        this.child.off("exit", onDone);
        resolve();
      }, graceMs + 500);
      hardTimer.unref();
    });
  }

  private writeLine(payload: unknown, onError?: (err: Error) => void): void {
    if (
      this.closing ||
      this.exited ||
      this.child.stdin.destroyed ||
      this.child.stdin.writableEnded
    ) {
      if (onError) {
        onError(new Error("ACP process stdin is closed"));
      }
      return;
    }
    const serialized = `${JSON.stringify(payload)}\n`;
    try {
      this.child.stdin.write(serialized, "utf8", (err) => {
        if (err && onError) {
          onError(err);
        }
      });
    } catch (err) {
      if (onError) {
        onError(err instanceof Error ? err : new Error(String(err)));
      }
    }
  }

  private handleStdoutChunk(chunk: string): void {
    this.stdoutBuffer += chunk;
    let newlineIndex = this.stdoutBuffer.indexOf("\n");
    while (newlineIndex !== -1) {
      const line = this.stdoutBuffer.slice(0, newlineIndex).trim();
      this.stdoutBuffer = this.stdoutBuffer.slice(newlineIndex + 1);
      if (line.length > 0) {
        this.handleLine(line);
      }
      newlineIndex = this.stdoutBuffer.indexOf("\n");
    }
  }

  private handleLine(line: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(this.sanitized(line));
    } catch {
      // Ignore non-JSON diagnostic lines written to stdout by external CLIs
      return;
    }

    if (typeof parsed !== "object" || parsed === null) {
      return;
    }

    const msg = parsed as Record<string, unknown>;
    const hasId = "id" in msg && msg.id !== undefined && msg.id !== null;
    const hasMethod = typeof msg.method === "string";

    // Response to one of our outgoing requests
    if (hasId && !hasMethod && typeof msg.id === "number") {
      const entry = this.pending.get(msg.id);
      if (!entry) {
        return;
      }
      this.pending.delete(msg.id);
      if (entry.timer !== null) {
        clearTimeout(entry.timer);
      }
      if (
        "error" in msg &&
        msg.error !== undefined &&
        typeof msg.error === "object" &&
        msg.error !== null
      ) {
        const errObj = msg.error as Record<string, unknown>;
        entry.reject(
          new AcpJsonRpcError({
            code: typeof errObj.code === "number" ? errObj.code : -32000,
            message: typeof errObj.message === "string" ? errObj.message : "ACP JSON-RPC error",
            data: errObj.data,
          }),
        );
      } else {
        entry.resolve(msg.result);
      }
      return;
    }

    // Incoming agent -> client request (e.g. session/request_permission)
    if (hasId && hasMethod) {
      const reqId = msg.id;
      const method = msg.method as string;
      const params = msg.params;
      if (this.onRequest === undefined) {
        this.writeLine({
          jsonrpc: "2.0",
          id: reqId,
          error: { code: -32601, message: `Method "${method}" not supported by client` },
        });
        return;
      }
      const controller = new AbortController();
      this.incoming.set(reqId, controller);
      void this.onRequest(method, params, controller.signal)
        .finally(() => this.incoming.delete(reqId))
        .then((result) => {
          this.writeLine({ jsonrpc: "2.0", id: reqId, result });
        })
        .catch((err) => {
          this.writeLine({
            jsonrpc: "2.0",
            id: reqId,
            error: {
              code: -32000,
              message: err instanceof Error ? err.message : String(err),
            },
          });
        });
      return;
    }

    // Incoming notification (e.g. session/update)
    if (!hasId && hasMethod) {
      if (
        msg.method === "serverRequest/resolved" ||
        msg.method === "$/cancelRequest" ||
        msg.method === "notifications/cancelled"
      ) {
        const params = msg.params as { id?: unknown; requestId?: unknown } | undefined;
        this.incoming.get(params?.requestId ?? params?.id)?.abort();
      }
      this.onNotification?.(msg.method as string, msg.params);
    }
  }

  private handleExit(crashErr: AcpProcessCrashError): void {
    if (this.exited) {
      return;
    }
    this.exited = true;
    const wasIntentional = this.closing;
    this.rejectAllPending(crashErr);
    if (!wasIntentional) {
      this.onUnexpectedExit?.(crashErr);
    }
  }

  private rejectAllPending(err: Error): void {
    for (const [id, entry] of this.pending) {
      if (entry.timer !== null) {
        clearTimeout(entry.timer);
      }
      this.pending.delete(id);
      entry.reject(err);
    }
  }
}
