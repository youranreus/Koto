import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { relative, resolve, sep } from "node:path";
import type { Writable } from "node:stream";
import {
  type JsonObject,
  type PtyCloseParams,
  type PtyCloseReason,
  type PtyCloseResult,
  type PtyExitedPayload,
  type PtyResizeParams,
  type PtyResizeResult,
  type PtySpawnParams,
  type PtySpawnResult,
  ptyCloseResultSchema,
  ptyExitedPayloadSchema,
  ptyResizeResultSchema,
  ptySpawnResultSchema,
} from "@koto/protocol";
import {
  createKotoError,
  isKotoTransportError,
  KotoTransportError,
  type PtyStream,
  ptyChannel,
  type StreamMux,
  type TransportConnection,
} from "@koto/transport";
import type { MachineStore } from "./store.ts";

const DEFAULT_PTY_COLS = 80;
const DEFAULT_PTY_ROWS = 24;
const DEFAULT_PTY_TERM = "xterm-256color";
const KILL_ESCALATION_MS = 1_500;

export interface PtyProcessExitInfo {
  readonly exitCode?: number;
  readonly signal?: string;
}

export interface PtyProcess {
  readonly pid: number;
  write(data: Uint8Array): void;
  resize(cols: number, rows: number): void;
  pause(): void;
  resume(): void;
  kill(signal?: string): void;
  onData(listener: (chunk: Uint8Array) => void): () => void;
  onExit(listener: (info: PtyProcessExitInfo) => void): () => void;
  waitForExit(timeoutMs?: number): Promise<void>;
}

export interface PtySpawnBackendOptions {
  readonly shell: string;
  readonly cwd: string;
  readonly cols: number;
  readonly rows: number;
  readonly env: NodeJS.ProcessEnv;
}

export interface PtyBackend {
  spawn(options: PtySpawnBackendOptions): PtyProcess;
}

const PYTHON_PTY_HELPER_SCRIPT = String.raw`
import errno
import fcntl
import json
import os
import pty
import select
import signal
import struct
import sys
import termios

shell = sys.argv[1]
cwd = sys.argv[2]
rows = int(sys.argv[3])
cols = int(sys.argv[4])

pid, master_fd = pty.fork()
if pid == 0:
    os.chdir(cwd)
    try:
        fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))
    except OSError:
        pass
    argv0 = "-" + os.path.basename(shell)
    os.execvpe(shell, [argv0], os.environ)
    os._exit(127)

def set_winsize(r, c):
    try:
        fcntl.ioctl(master_fd, termios.TIOCSWINSZ, struct.pack("HHHH", r, c, 0, 0))
    except OSError:
        pass

set_winsize(rows, cols)

def write_all(fd, data):
    view = memoryview(data)
    written = 0
    while written < len(data):
        try:
            n = os.write(fd, view[written:])
            if n <= 0:
                return False
            written += n
        except InterruptedError:
            continue
        except OSError:
            return False
    return True

def signal_child(sig_name):
    sig_map = {
        "SIGHUP": signal.SIGHUP,
        "SIGINT": signal.SIGINT,
        "SIGTERM": signal.SIGTERM,
        "SIGKILL": signal.SIGKILL,
    }
    sig = sig_map.get(sig_name, signal.SIGTERM)
    try:
        os.killpg(pid, sig)
    except ProcessLookupError:
        pass
    except OSError:
        try:
            os.kill(pid, sig)
        except OSError:
            pass

def emit_exit(status):
    exit_payload = {"type": "exit"}
    if os.WIFEXITED(status):
        exit_payload["exitCode"] = os.WEXITSTATUS(status)
    elif os.WIFSIGNALED(status):
        sig_num = os.WTERMSIG(status)
        try:
            exit_payload["signal"] = signal.Signals(sig_num).name
        except Exception:
            exit_payload["signal"] = f"SIG{sig_num}"
    try:
        os.write(2, (json.dumps(exit_payload) + "\n").encode("utf-8"))
    except OSError:
        pass

def handle_parent_signal(signum, _frame):
    try:
        os.killpg(pid, signum)
    except OSError:
        pass

signal.signal(signal.SIGTERM, handle_parent_signal)
signal.signal(signal.SIGHUP, handle_parent_signal)
signal.signal(signal.SIGINT, handle_parent_signal)

stdin_open = True
ctrl_open = True
ctrl_buf = b""
master_open = True

while master_open:
    read_fds = [master_fd]
    if stdin_open:
        read_fds.append(0)
    if ctrl_open:
        read_fds.append(3)

    try:
        ready, _, _ = select.select(read_fds, [], [], 0.25)
    except InterruptedError:
        continue
    except OSError:
        break

    if master_fd in ready:
        try:
            chunk = os.read(master_fd, 16384)
            if not chunk:
                master_open = False
            else:
                if not write_all(1, chunk):
                    signal_child("SIGHUP")
                    master_open = False
        except OSError as e:
            if e.errno in (errno.EIO, errno.EBADF):
                master_open = False
            elif e.errno != errno.EINTR:
                master_open = False

    if stdin_open and 0 in ready:
        try:
            data = os.read(0, 16384)
            if not data:
                stdin_open = False
            else:
                if not write_all(master_fd, data):
                    master_open = False
        except OSError:
            stdin_open = False

    if ctrl_open and 3 in ready:
        try:
            data = os.read(3, 4096)
            if not data:
                ctrl_open = False
            else:
                ctrl_buf += data
                while b"\n" in ctrl_buf:
                    line, ctrl_buf = ctrl_buf.split(b"\n", 1)
                    line = line.strip()
                    if not line:
                        continue
                    try:
                        msg = json.loads(line.decode("utf-8"))
                    except Exception:
                        continue
                    msg_type = msg.get("type")
                    if msg_type == "resize":
                        r = int(msg.get("rows", rows))
                        c = int(msg.get("cols", cols))
                        if r >= 1 and c >= 2:
                            rows, cols = r, c
                            set_winsize(rows, cols)
                            try:
                                os.killpg(pid, signal.SIGWINCH)
                            except OSError:
                                pass
                    elif msg_type == "signal":
                        signal_child(str(msg.get("signal", "SIGTERM")))
        except OSError:
            ctrl_open = False

    try:
        waited_pid, status = os.waitpid(pid, os.WNOHANG)
        if waited_pid == pid:
            # Drain any remaining buffered output from master_fd
            while True:
                try:
                    r_drain, _, _ = select.select([master_fd], [], [], 0.02)
                    if not r_drain:
                        break
                    tail = os.read(master_fd, 16384)
                    if not tail:
                        break
                    write_all(1, tail)
                except OSError:
                    break
            emit_exit(status)
            try:
                os.close(master_fd)
            except OSError:
                pass
            sys.exit(0)
    except ChildProcessError:
        break

# Master closed before child reaped; wait for child to exit
try:
    _, status = os.waitpid(pid, 0)
    emit_exit(status)
except ChildProcessError:
    pass
finally:
    try:
        os.close(master_fd)
    except OSError:
        pass
`;

class PythonPtyProcess implements PtyProcess {
  readonly pid: number;
  private readonly child: ChildProcess;
  private readonly controlStream: Writable | null;
  private readonly dataListeners = new Set<(chunk: Uint8Array) => void>();
  private readonly exitListeners = new Set<(info: PtyProcessExitInfo) => void>();
  private exited = false;
  private exitResolve: (() => void) | null = null;
  private readonly exitPromise: Promise<void>;
  private stderrBuffer = "";
  private reportedExit: PtyProcessExitInfo | null = null;
  private killTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(child: ChildProcess) {
    this.child = child;
    this.pid = child.pid ?? 0;
    const rawControl = child.stdio[3];
    this.controlStream =
      rawControl !== null && rawControl !== undefined && "write" in rawControl
        ? (rawControl as Writable)
        : null;

    this.exitPromise = new Promise<void>((resolve) => {
      this.exitResolve = resolve;
    });

    this.child.stdin?.on("error", () => {
      // Ignore EPIPE when PTY exits while input is being written
    });
    this.controlStream?.on("error", () => {
      // Ignore EPIPE when PTY exits while control command is being written
    });

    this.child.stdout?.on("data", (chunk: Buffer) => {
      const bytes = new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
      for (const listener of [...this.dataListeners]) {
        listener(bytes);
      }
    });

    this.child.stderr?.on("data", (chunk: Buffer) => {
      this.stderrBuffer += chunk.toString("utf8");
      const lines = this.stderrBuffer.split("\n");
      this.stderrBuffer = lines.pop() ?? "";
      for (const line of lines) {
        this.tryParseExitLine(line);
      }
    });

    this.child.once("exit", (code, signal) => {
      if (this.stderrBuffer.trim().length > 0) {
        this.tryParseExitLine(this.stderrBuffer);
        this.stderrBuffer = "";
      }
      const fallback: PtyProcessExitInfo = {
        ...(typeof code === "number" ? { exitCode: code } : {}),
        ...(typeof signal === "string" ? { signal } : {}),
      };
      this.finishExit(this.reportedExit ?? fallback);
    });

    this.child.once("error", () => {
      this.finishExit({ exitCode: 1 });
    });
  }

  private tryParseExitLine(line: string): void {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) {
      return;
    }
    try {
      const parsed = JSON.parse(trimmed) as {
        type?: unknown;
        exitCode?: unknown;
        signal?: unknown;
      };
      if (parsed.type === "exit") {
        this.reportedExit = {
          ...(typeof parsed.exitCode === "number" ? { exitCode: parsed.exitCode } : {}),
          ...(typeof parsed.signal === "string" ? { signal: parsed.signal } : {}),
        };
      }
    } catch {
      // Ignore non-JSON stderr diagnostics
    }
  }

  private finishExit(info: PtyProcessExitInfo): void {
    if (this.exited) {
      return;
    }
    this.exited = true;
    if (this.killTimer !== null) {
      clearTimeout(this.killTimer);
      this.killTimer = null;
    }
    for (const listener of [...this.exitListeners]) {
      listener(info);
    }
    this.exitResolve?.();
  }

  write(data: Uint8Array): void {
    if (this.exited || this.child.stdin === null || this.child.stdin.destroyed) {
      return;
    }
    try {
      this.child.stdin.write(data);
    } catch {
      // Ignore write after close
    }
  }

  resize(cols: number, rows: number): void {
    if (this.exited || this.controlStream === null || this.controlStream.destroyed) {
      return;
    }
    try {
      this.controlStream.write(`${JSON.stringify({ type: "resize", cols, rows })}\n`);
    } catch {
      // Ignore write after close
    }
  }

  pause(): void {
    this.child.stdout?.pause();
  }

  resume(): void {
    this.child.stdout?.resume();
  }

  kill(signalName = "SIGTERM"): void {
    if (this.exited) {
      return;
    }
    if (this.controlStream !== null && !this.controlStream.destroyed) {
      try {
        this.controlStream.write(`${JSON.stringify({ type: "signal", signal: signalName })}\n`);
      } catch {
        // Ignore
      }
    }
    try {
      const nodeSignal: NodeJS.Signals =
        signalName === "SIGKILL" ||
        signalName === "SIGHUP" ||
        signalName === "SIGINT" ||
        signalName === "SIGTERM"
          ? signalName
          : "SIGTERM";
      this.child.kill(nodeSignal);
    } catch {
      // Ignore
    }

    if (this.killTimer === null && signalName !== "SIGKILL") {
      this.killTimer = setTimeout(() => {
        this.killTimer = null;
        if (!this.exited) {
          try {
            this.child.kill("SIGKILL");
          } catch {
            // Ignore
          }
        }
      }, KILL_ESCALATION_MS);
      this.killTimer.unref();
    }
  }

  onData(listener: (chunk: Uint8Array) => void): () => void {
    this.dataListeners.add(listener);
    return () => {
      this.dataListeners.delete(listener);
    };
  }

  onExit(listener: (info: PtyProcessExitInfo) => void): () => void {
    this.exitListeners.add(listener);
    return () => {
      this.exitListeners.delete(listener);
    };
  }

  async waitForExit(timeoutMs = 2_000): Promise<void> {
    if (this.exited) {
      return;
    }
    let timer: ReturnType<typeof setTimeout> | null = null;
    await Promise.race([
      this.exitPromise,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
        timer.unref();
      }),
    ]);
    if (timer !== null) {
      clearTimeout(timer);
    }
  }
}

export class PythonPtyBackend implements PtyBackend {
  private readonly pythonExecutable: string;

  constructor(pythonExecutable = "python3") {
    this.pythonExecutable = pythonExecutable;
  }

  spawn(options: PtySpawnBackendOptions): PtyProcess {
    const child = spawn(
      this.pythonExecutable,
      [
        "-u",
        "-c",
        PYTHON_PTY_HELPER_SCRIPT,
        options.shell,
        options.cwd,
        String(options.rows),
        String(options.cols),
      ],
      {
        cwd: options.cwd,
        env: options.env,
        stdio: ["pipe", "pipe", "pipe", "pipe"],
      },
    );
    if (child.pid === undefined) {
      throw new KotoTransportError(
        createKotoError("internal_error", "Failed to spawn PTY helper process", true),
      );
    }
    return new PythonPtyProcess(child);
  }
}

interface ManagedPtyEntry {
  readonly ptyId: string;
  readonly channel: ReturnType<typeof ptyChannel>;
  readonly sessionId?: string;
  readonly projectId?: string;
  readonly cwd: string;
  readonly shell: string;
  cols: number;
  rows: number;
  readonly connection: TransportConnection;
  readonly mux: StreamMux;
  readonly stream: PtyStream;
  readonly process: PtyProcess;
  closeReason: PtyCloseReason | null;
  disposed: boolean;
  readonly unsubData: () => void;
  readonly unsubExit: () => void;
  readonly unsubStreamData: () => void;
  readonly unsubStreamClose: () => void;
}

export interface PtyManagerOptions {
  readonly store: MachineStore;
  readonly getChildProcessEnv: (
    extraEnv?: Readonly<Record<string, string | undefined>>,
  ) => NodeJS.ProcessEnv;
  readonly getAllowRemoteTerminal: () => boolean;
  readonly defaultShell?: string;
  readonly backend?: PtyBackend;
}

export function resolveInteractiveShell(requestedShell?: string, defaultShell?: string): string {
  const candidates = [
    requestedShell,
    defaultShell,
    process.env.SHELL,
    "/bin/zsh",
    "/bin/bash",
    "/bin/sh",
  ];
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim().length > 0 && existsSync(candidate)) {
      return candidate;
    }
  }
  return "/bin/sh";
}

export class PtyManager {
  private readonly store: MachineStore;
  private readonly getChildProcessEnv: PtyManagerOptions["getChildProcessEnv"];
  private readonly getAllowRemoteTerminal: () => boolean;
  private readonly defaultShell: string | undefined;
  private readonly backend: PtyBackend;
  private readonly entries = new Map<string, ManagedPtyEntry>();
  private readonly ptyIdsByConnection = new Map<TransportConnection, Set<string>>();

  constructor(options: PtyManagerOptions) {
    this.store = options.store;
    this.getChildProcessEnv = options.getChildProcessEnv;
    this.getAllowRemoteTerminal = options.getAllowRemoteTerminal;
    this.defaultShell = options.defaultShell;
    this.backend = options.backend ?? new PythonPtyBackend();
  }

  getActivePtyCount(): number {
    return this.entries.size;
  }

  assertConnectionAllowed(connection: TransportConnection): void {
    if (connection.isLocal) {
      return;
    }
    if (!this.getAllowRemoteTerminal()) {
      throw new KotoTransportError(
        createKotoError(
          "forbidden",
          "Remote interactive PTY is disabled on this machine (allowRemoteTerminal=false)",
          false,
          {
            allowRemoteTerminal: false,
            adapterId: connection.adapterId,
          },
        ),
      );
    }
  }

  spawnPty(
    params: PtySpawnParams,
    connection: TransportConnection,
    mux: StreamMux,
    hubPtyId?: unknown,
  ): PtySpawnResult {
    this.assertConnectionAllowed(connection);

    const { cwd, sessionId, projectId } = this.resolveTargetDirectory(params);
    const cols = params.cols ?? DEFAULT_PTY_COLS;
    const rows = params.rows ?? DEFAULT_PTY_ROWS;
    const shell = resolveInteractiveShell(params.shell, this.defaultShell);
    const term = params.term ?? DEFAULT_PTY_TERM;

    const env = this.getChildProcessEnv({
      TERM: term,
      COLORTERM: "truecolor",
      SHELL: shell,
      ...(process.env.LANG === undefined ? { LANG: "en_US.UTF-8" } : {}),
    });

    const ptyId =
      !connection.isLocal && typeof hubPtyId === "string" && /^pty_[0-9a-f]{32}$/.test(hubPtyId)
        ? hubPtyId
        : `pty_${randomUUID().replaceAll("-", "")}`;
    if (this.entries.has(ptyId) || mux.getPty(ptyId)) {
      throw new KotoTransportError(createKotoError("forbidden", "终端已存在", false));
    }
    const channel = ptyChannel(ptyId);
    const startedAt = new Date().toISOString();

    const stream = mux.openPty(ptyId);
    let proc: PtyProcess;
    try {
      proc = this.backend.spawn({ shell, cwd, cols, rows, env });
    } catch (err) {
      stream.close(
        isKotoTransportError(err)
          ? err.kotoError
          : createKotoError(
              "internal_error",
              err instanceof Error ? err.message : "Failed to spawn PTY",
              true,
            ),
      );
      throw err;
    }

    const entry: ManagedPtyEntry = {
      ptyId,
      channel,
      ...(sessionId !== undefined ? { sessionId } : {}),
      ...(projectId !== undefined ? { projectId } : {}),
      cwd,
      shell,
      cols,
      rows,
      connection,
      mux,
      stream,
      process: proc,
      closeReason: null,
      disposed: false,
      unsubData: () => {},
      unsubExit: () => {},
      unsubStreamData: () => {},
      unsubStreamClose: () => {},
    };

    const unsubStreamData = stream.onData((chunk) => {
      if (!entry.disposed && (connection.isLocal || this.getAllowRemoteTerminal())) {
        proc.write(chunk);
      }
    });

    const unsubData = proc.onData((chunk) => {
      if (entry.disposed || stream.state !== "open") {
        return;
      }
      const sendPromise = stream.send(chunk);
      if (stream.availableSendCreditBytes === 0) {
        proc.pause();
      }
      void sendPromise.then(
        () => {
          if (!entry.disposed && stream.state === "open" && stream.availableSendCreditBytes > 0) {
            proc.resume();
          }
        },
        (err) => {
          if (entry.disposed) {
            return;
          }
          const isSlowConsumer =
            isKotoTransportError(err) && err.kotoError.code === "slow_consumer";
          entry.closeReason = isSlowConsumer ? "slow_consumer" : "disconnected";
          proc.kill("SIGHUP");
        },
      );
    });

    const unsubStreamClose = stream.onClose((ev) => {
      if (entry.disposed) {
        return;
      }
      if (entry.closeReason === null) {
        if (ev.error?.code === "slow_consumer") {
          entry.closeReason = "slow_consumer";
        } else if (ev.initiatedBy === "remote") {
          entry.closeReason = "closed";
        } else {
          entry.closeReason = "disconnected";
        }
      }
      proc.kill("SIGHUP");
    });

    const unsubExit = proc.onExit((info) => {
      this.finalizeEntry(entry, info);
    });

    Object.assign(entry, {
      unsubData,
      unsubExit,
      unsubStreamData,
      unsubStreamClose,
    });

    this.entries.set(ptyId, entry);
    let connSet = this.ptyIdsByConnection.get(connection);
    if (connSet === undefined) {
      connSet = new Set();
      this.ptyIdsByConnection.set(connection, connSet);
    }
    connSet.add(ptyId);

    return ptySpawnResultSchema.parse({
      ptyId,
      channel,
      ...(sessionId !== undefined ? { sessionId } : {}),
      ...(projectId !== undefined ? { projectId } : {}),
      cwd,
      shell,
      cols,
      rows,
      pid: Math.max(1, proc.pid),
      startedAt,
    });
  }

  resizePty(params: PtyResizeParams, connection: TransportConnection): PtyResizeResult {
    this.assertConnectionAllowed(connection);
    const entry = this.requireOwnedEntry(params.ptyId, connection);
    entry.cols = params.cols;
    entry.rows = params.rows;
    entry.process.resize(params.cols, params.rows);
    return ptyResizeResultSchema.parse({
      ptyId: entry.ptyId,
      cols: entry.cols,
      rows: entry.rows,
    });
  }

  closePty(params: PtyCloseParams, connection: TransportConnection): PtyCloseResult {
    this.assertConnectionAllowed(connection);
    let entry: ManagedPtyEntry;
    try {
      entry = this.requireOwnedEntry(params.ptyId, connection);
    } catch (err) {
      if (isKotoTransportError(err) && err.kotoError.code === "not_found") {
        return ptyCloseResultSchema.parse({
          ptyId: params.ptyId,
          closed: false,
        });
      }
      throw err;
    }
    entry.closeReason = "closed";
    entry.process.kill(params.signal ?? "SIGHUP");
    return ptyCloseResultSchema.parse({
      ptyId: entry.ptyId,
      closed: true,
    });
  }

  async closeAllForConnection(connection: TransportConnection): Promise<void> {
    const ptyIds = this.ptyIdsByConnection.get(connection);
    if (ptyIds === undefined || ptyIds.size === 0) {
      return;
    }
    const exits: Promise<void>[] = [];
    for (const ptyId of [...ptyIds]) {
      const entry = this.entries.get(ptyId);
      if (entry === undefined) {
        continue;
      }
      if (entry.closeReason === null) {
        entry.closeReason = "disconnected";
      }
      entry.process.kill("SIGHUP");
      exits.push(entry.process.waitForExit(2_000));
    }
    await Promise.allSettled(exits);
    this.ptyIdsByConnection.delete(connection);
  }

  revokeRemoteTerminals(): void {
    for (const entry of this.entries.values()) {
      if (!entry.connection.isLocal) {
        entry.closeReason = "closed";
        entry.stream.close();
      }
    }
  }

  async closeAllForSession(sessionId: string, reason: PtyCloseReason = "closed"): Promise<number> {
    const matching: ManagedPtyEntry[] = [];
    for (const entry of this.entries.values()) {
      if (entry.sessionId === sessionId) {
        matching.push(entry);
      }
    }
    if (matching.length === 0) {
      return 0;
    }
    const exits: Promise<void>[] = [];
    for (const entry of matching) {
      if (entry.closeReason === null) {
        entry.closeReason = reason;
      }
      entry.process.kill("SIGHUP");
      exits.push(entry.process.waitForExit(2_000));
    }
    await Promise.allSettled(exits);
    return matching.length;
  }

  async dispose(): Promise<void> {
    const exits: Promise<void>[] = [];
    for (const entry of [...this.entries.values()]) {
      if (entry.closeReason === null) {
        entry.closeReason = "disconnected";
      }
      entry.process.kill("SIGTERM");
      exits.push(entry.process.waitForExit(2_000));
    }
    await Promise.allSettled(exits);
    for (const entry of [...this.entries.values()]) {
      this.finalizeEntry(entry, {});
    }
    this.entries.clear();
    this.ptyIdsByConnection.clear();
  }

  private requireOwnedEntry(ptyId: string, connection: TransportConnection): ManagedPtyEntry {
    const entry = this.entries.get(ptyId);
    if (entry === undefined || entry.disposed) {
      throw new KotoTransportError(
        createKotoError("not_found", `PTY "${ptyId}" not found`, false, { ptyId }),
      );
    }
    if (entry.connection !== connection) {
      throw new KotoTransportError(
        createKotoError("forbidden", `PTY "${ptyId}" belongs to another connection`, false, {
          ptyId,
        }),
      );
    }
    return entry;
  }

  private finalizeEntry(entry: ManagedPtyEntry, info: PtyProcessExitInfo): void {
    if (entry.disposed) {
      return;
    }
    entry.disposed = true;
    entry.unsubData();
    entry.unsubExit();
    entry.unsubStreamData();
    entry.unsubStreamClose();

    this.entries.delete(entry.ptyId);
    const connSet = this.ptyIdsByConnection.get(entry.connection);
    if (connSet !== undefined) {
      connSet.delete(entry.ptyId);
      if (connSet.size === 0) {
        this.ptyIdsByConnection.delete(entry.connection);
      }
    }

    const reason: PtyCloseReason = entry.closeReason ?? "exited";
    const payload: PtyExitedPayload = ptyExitedPayloadSchema.parse({
      ptyId: entry.ptyId,
      ...(entry.sessionId !== undefined ? { sessionId: entry.sessionId } : {}),
      ...(info.exitCode !== undefined ? { exitCode: info.exitCode } : {}),
      ...(info.signal !== undefined ? { signal: info.signal } : {}),
      reason,
      exitedAt: new Date().toISOString(),
    });

    if (entry.mux.state === "open") {
      try {
        entry.mux.sendEphemeral({
          type: "ephemeral",
          channel: entry.channel,
          event: "pty.exited",
          payload: payload as unknown as JsonObject,
          timestamp: payload.exitedAt,
        });
      } catch {
        // Ignore if mux closed concurrently
      }
    }

    if (entry.stream.state === "open") {
      entry.stream.close();
    }
  }

  private resolveTargetDirectory(params: PtySpawnParams): {
    readonly cwd: string;
    readonly sessionId?: string;
    readonly projectId?: string;
  } {
    if (params.sessionId !== undefined) {
      const session = this.store.getSession(params.sessionId);
      if (session === undefined) {
        throw new KotoTransportError(
          createKotoError("not_found", `Session "${params.sessionId}" not found`, false, {
            sessionId: params.sessionId,
          }),
        );
      }
      if (
        session.status === "settled" ||
        session.status === "archived" ||
        (params.projectId !== undefined && params.projectId !== session.projectId)
      ) {
        throw new KotoTransportError(createKotoError("forbidden", "当前会话无法使用终端", false));
      }
      return {
        cwd: this.workspaceDirectory(session.cwd, params.cwd),
        sessionId: session.sessionId,
        projectId: session.projectId,
      };
    }

    if (params.projectId !== undefined) {
      const project = this.store.getProject(params.projectId);
      if (project === undefined) {
        throw new KotoTransportError(
          createKotoError("not_found", `Project "${params.projectId}" not found`, false, {
            projectId: params.projectId,
          }),
        );
      }
      return {
        cwd: this.workspaceDirectory(project.rootPath, params.cwd),
        projectId: project.projectId,
      };
    }

    const fallback = params.cwd ?? homedir();
    return {
      cwd: this.assertExistingDirectory(fallback),
    };
  }

  private workspaceDirectory(workspace: string, requested?: string): string {
    const root = this.assertExistingDirectory(workspace);
    if (requested === undefined) return root;
    const cwd = this.assertExistingDirectory(resolve(root, requested));
    const path = relative(root, cwd);
    if (path === ".." || path.startsWith(`..${sep}`)) {
      throw new KotoTransportError(createKotoError("forbidden", "请在工作目录内打开终端", false));
    }
    return cwd;
  }

  private assertExistingDirectory(rawPath: string): string {
    if (!existsSync(rawPath)) {
      throw new KotoTransportError(
        createKotoError("not_found", `PTY working directory does not exist: ${rawPath}`, false, {
          cwd: rawPath,
        }),
      );
    }
    const resolved = realpathSync(rawPath);
    if (!statSync(resolved).isDirectory()) {
      throw new KotoTransportError(
        createKotoError(
          "invalid_request",
          `PTY working directory is not a directory: ${rawPath}`,
          false,
          {
            cwd: rawPath,
          },
        ),
      );
    }
    return resolved;
  }
}
