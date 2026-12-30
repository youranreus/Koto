import { type ChildProcess, execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, realpathSync, statSync } from "node:fs";
import { readlink } from "node:fs/promises";
import { homedir } from "node:os";
import { relative, resolve, sep } from "node:path";
import type { Writable } from "node:stream";
import {
  type HubPtyAttachParams,
  type HubPtySpawnParams,
  type JsonObject,
  type PtyAttachParams,
  type PtyCloseParams,
  type PtyCloseReason,
  type PtyCloseResult,
  type PtyExitedPayload,
  type PtyResizeParams,
  type PtyResizeResult,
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
import { resolveTargetDirectory } from "./project-reader.ts";
import type { MachineStore } from "./store.ts";
import { TerminalArchive, TerminalHistory } from "./terminal-history.ts";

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
  shellPid?: number;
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
  readonly directoryId?: string;
  readonly runCommand?: string;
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
# Validate the inherited cwd before either a login shell or a run action.
# The path may have been replaced after the Machine checked its registration.
current = os.stat(".")
if sys.argv[5] and (os.getcwd() != cwd or sys.argv[5] != f"{current.st_dev}:{current.st_ino}"):
    os._exit(126)

# Apply the initial geometry exactly once, before the child can run. A
# second ioctl in the child could overwrite a resize already sent by Main.
ready_read, ready_write = os.pipe()
pid, master_fd = pty.fork()
if pid == 0:
    os.close(ready_write)
    if not os.read(ready_read, 1):
        os._exit(126)
    os.close(ready_read)
    if len(sys.argv) > 6:
        os.execve("/bin/sh", ["sh", "-c", "--", sys.argv[6]], os.environ)
    argv0 = "-" + os.path.basename(shell)
    os.execvpe(shell, [argv0], os.environ)
    os._exit(127)

def set_winsize(r, c):
    try:
        fcntl.ioctl(master_fd, termios.TIOCSWINSZ, struct.pack("HHHH", r, c, 0, 0))
    except OSError:
        pass

os.close(ready_read)
print(json.dumps({"type":"shell","pid":pid}), file=sys.stderr, flush=True)
set_winsize(rows, cols)
os.write(ready_write, b"1")
os.close(ready_write)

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
  shellPid?: number;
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
        pid?: unknown;
        exitCode?: unknown;
        signal?: unknown;
      };
      if (parsed.type === "shell" && typeof parsed.pid === "number") this.shellPid = parsed.pid;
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
        "-I",
        "-u",
        "-c",
        PYTHON_PTY_HELPER_SCRIPT,
        options.shell,
        options.cwd,
        String(options.rows),
        String(options.cols),
        options.directoryId ?? "",
        ...(options.runCommand === undefined ? [] : [options.runCommand]),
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

// Keep draining detached shells. Only output produced without a binding is retained.
class DetachedOutput {
  private readonly bytes = new Uint8Array(64 * 1024);
  private end = 0;
  private size = 0;

  append(chunk: Uint8Array) {
    const tail = chunk.subarray(-this.bytes.length);
    const split = this.bytes.length - this.end;
    this.bytes.set(tail.subarray(0, split), this.end);
    this.bytes.set(tail.subarray(split));
    this.end = (this.end + tail.length) % this.bytes.length;
    this.size = Math.min(this.bytes.length, this.size + tail.length);
  }

  read() {
    if (this.size < this.bytes.length) return this.bytes.subarray(0, this.size);
    const ordered = new Uint8Array(this.size);
    ordered.set(this.bytes.subarray(this.end));
    ordered.set(this.bytes.subarray(0, this.end), this.size - this.end);
    return ordered;
  }
}

interface ManagedPtyEntry {
  detached?: { output: DetachedOutput; unsubscribe: () => void };
  readonly instanceId: string | undefined;
  readonly local: boolean;
  readonly deviceId: string | undefined;
  readonly startedAt: string;
  readonly sessionId?: string;
  readonly projectId?: string;
  readonly cwd: string;
  readonly shell: string;
  cols: number;
  rows: number;
  binding: {
    start: number;
    connection: TransportConnection;
    mux: StreamMux;
    stream: PtyStream;
    unsubscribe: () => void;
  } | null;
  history?: TerminalHistory;
  historyBusy?: boolean;
  historyKey?: string;
  unrecord?: () => void;
  cwdTimer?: NodeJS.Timeout;
  readonly process: PtyProcess;
  closeReason: PtyCloseReason | null;
  disposed: boolean;
  unsubExit: () => void;
}

export interface PtyManagerOptions {
  historyPath?: string;
  saveHistory?: () => boolean;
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
  private readonly entries = new Set<ManagedPtyEntry>();
  private readonly instances = new Map<string, ManagedPtyEntry>();
  private readonly streams = new Map<string, ManagedPtyEntry>();

  private archive?: TerminalArchive;
  private readonly saveHistory: () => boolean;
  private readonly finishing = new Map<string, Promise<void>>();
  private readonly pages = new Map<
    string,
    { key: string; data: string; offset: number; cols: number; rows: number; expires: number }
  >();
  constructor(options: PtyManagerOptions) {
    this.saveHistory = options.saveHistory ?? (() => true);
    if (options.historyPath) {
      try {
        this.archive = new TerminalArchive(options.historyPath);
      } catch {
        /* Storage failures must not prevent a shell from starting. */
      }
    }
    this.store = options.store;
    this.getChildProcessEnv = options.getChildProcessEnv;
    this.getAllowRemoteTerminal = options.getAllowRemoteTerminal;
    this.defaultShell = options.defaultShell;
    this.backend = options.backend ?? new PythonPtyBackend();
  }

  forgetSession(sessionId: string) {
    for (const entry of this.entries) if (entry.sessionId === sessionId) entry.history?.discard();
    this.archive?.removeSession(sessionId);
  }
  setHistorySaving(enabled: boolean) {
    for (const entry of this.entries) entry.history?.setSaving(enabled);
  }
  clearHistory() {
    this.pages.clear();
    this.archive?.clear();
  }
  async waitForHistory(session: string, device: string | null, instance: string) {
    await this.finishing.get(JSON.stringify([session, device, instance]));
  }
  async historyPage(
    params: {
      sessionId: string;
      instanceId: string;
      hubDeviceId?: string | undefined;
      ptyId?: string | undefined;
      cursor?: string | undefined;
      remove?: boolean | undefined;
    },
    connection: TransportConnection,
  ): Promise<JsonObject> {
    this.assertConnectionAllowed(connection);
    const { sessionId, instanceId, hubDeviceId, ptyId, cursor } = params;
    const denied = () =>
      new KotoTransportError(createKotoError("forbidden", "无法访问此终端", false));
    if (!connection.isLocal && !hubDeviceId) throw denied();
    this.requireActiveSession(sessionId, undefined);
    const key = JSON.stringify([sessionId, connection.isLocal ? null : hubDeviceId, instanceId]);
    const entry = this.instances.get(instanceId);
    if (
      entry &&
      (entry.historyKey !== key ||
        !ptyId ||
        entry.binding?.stream.ptyId !== ptyId ||
        entry.binding.connection !== connection)
    )
      throw denied();
    if (this.finishing.has(key)) await this.finishing.get(key);
    if (params.remove) {
      if (this.instances.has(instanceId)) throw denied();
      this.archive?.remove(key);
      return { removed: true };
    }
    for (const [id, page] of this.pages) if (page.expires < Date.now()) this.pages.delete(id);
    let page = cursor ? this.pages.get(cursor) : undefined;
    if (cursor) {
      if (!page || page.key !== key) throw denied();
      this.pages.delete(cursor);
    } else {
      const start = entry?.binding?.start ?? 0;
      const saved = entry?.history ? await entry.history.snapshot(true) : this.archive?.read(key);
      if (!saved)
        throw new KotoTransportError(createKotoError("not_found", "没有可恢复的终端内容", false));
      page = {
        key,
        data: saved.data,
        cols: saved.cols,
        rows: saved.rows,
        offset: "offset" in saved ? Number(saved.offset) - start : 0,
        expires: Date.now() + 30000,
      };
    }
    this.assertConnectionAllowed(connection);
    if (!page || (entry && entry.binding?.stream.ptyId !== ptyId)) throw denied();
    const { cols, rows, offset } = page;
    const data = page.data.slice(0, 512 * 1024);
    if (data.length === page.data.length) return { cols, rows, offset, data };
    const next = randomUUID();
    const oldest = this.pages.keys().next().value;
    if (this.pages.size >= 8 && oldest) this.pages.delete(oldest);
    this.pages.set(next, {
      ...page,
      data: page.data.slice(data.length),
      expires: Date.now() + 30000,
    });
    const expiry = setTimeout(() => this.pages.delete(next), 30000);
    expiry.unref();
    return { cols, rows, offset, data, cursor: next };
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
    params: HubPtySpawnParams,
    connection: TransportConnection,
    mux: StreamMux,
  ): PtySpawnResult {
    this.assertConnectionAllowed(connection);

    let { cwd, sessionId, projectId } = this.resolveTargetDirectory(params);
    const key =
      params.instanceId && sessionId && (connection.isLocal || params.hubDeviceId)
        ? JSON.stringify([
            sessionId,
            connection.isLocal ? null : params.hubDeviceId,
            params.instanceId,
          ])
        : undefined;
    const previous =
      key && this.saveHistory() && params.restore && !params.runCommand
        ? this.archive?.read(key)
        : undefined;
    if (previous) {
      try {
        cwd = this.workspaceDirectory(cwd, previous.cwd);
      } catch {
        /* The last working directory disappeared or left this workspace. */
      }
    }
    const directory = statSync(cwd, { bigint: true });
    if (projectId) resolveTargetDirectory(this.store, projectId, sessionId, true);
    const cols = params.cols ?? DEFAULT_PTY_COLS;
    const rows = params.rows ?? DEFAULT_PTY_ROWS;
    const { runCommand } = params;
    if (runCommand !== undefined && (!sessionId || runCommand.includes("\0"))) {
      throw new KotoTransportError(createKotoError("invalid_request", "无效的会话运行操作", false));
    }
    const shell =
      runCommand === undefined
        ? resolveInteractiveShell(params.shell, this.defaultShell)
        : "/bin/sh";
    const term = params.term ?? DEFAULT_PTY_TERM;

    const env = this.getChildProcessEnv({
      TERM: term,
      COLORTERM: "truecolor",
      SHELL: shell,
      ...(process.env.LANG === undefined ? { LANG: "en_US.UTF-8" } : {}),
    });

    if (runCommand !== undefined) {
      env.PWD = cwd;
      delete env.ENV;
      delete env.BASH_ENV;
    }

    // Older Hubs reserve a stream but do not attest a device. Allow the
    // session to run, with legacy disconnect cleanup and no later attachment.
    const instanceId = connection.isLocal || params.hubDeviceId ? params.instanceId : undefined;
    if (instanceId && (!sessionId || this.instances.has(instanceId))) {
      throw new KotoTransportError(createKotoError("forbidden", "无法创建此终端", false));
    }
    const stream = this.openStream(mux, connection.isLocal ? undefined : params.hubPtyId);
    let proc: PtyProcess;
    try {
      proc = this.backend.spawn({
        directoryId: `${directory.dev}:${directory.ino}`,
        shell,
        cwd,
        cols,
        rows,
        env,
        ...(runCommand === undefined ? {} : { runCommand }),
      });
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
      instanceId,
      deviceId: connection.isLocal ? undefined : params.hubDeviceId,
      local: connection.isLocal,
      startedAt: new Date().toISOString(),
      ...(sessionId !== undefined ? { sessionId } : {}),
      ...(projectId !== undefined ? { projectId } : {}),
      cwd,
      shell,
      cols,
      rows,
      binding: null,
      process: proc,
      closeReason: null,
      disposed: false,
      unsubExit: () => {},
    };
    if (key && sessionId && this.archive) {
      const sid = sessionId;
      entry.historyKey = key;
      const history = new TerminalHistory(
        this.archive.worker(),
        cols,
        rows,
        cwd,
        previous,
        (value) => {
          if (this.saveHistory() && this.store.getSession(sid)) this.archive?.save(key, sid, value);
        },
        (busy) => {
          if (entry.disposed) return;
          entry.historyBusy = busy;
          const bound = entry.binding?.stream;
          if (busy) proc.pause();
          else if (!bound || bound.availableSendCreditBytes > bound.bufferedSendBytes)
            proc.resume();
        },
      );
      history.setSaving(this.saveHistory());
      entry.history = history;
      entry.unrecord = proc.onData((chunk) => history.write(chunk));
    }
    this.entries.add(entry);
    if (entry.instanceId) this.instances.set(entry.instanceId, entry);
    entry.unsubExit = proc.onExit((info) => this.finalizeEntry(entry, info));
    const result = this.bind(entry, connection, mux, stream);
    return runCommand === undefined ? result : { ...result, runStarted: true };
  }

  attachPty(
    params: PtyAttachParams | HubPtyAttachParams,
    connection: TransportConnection,
    mux: StreamMux,
  ): PtySpawnResult {
    this.assertConnectionAllowed(connection);
    const entry = this.instances.get(params.instanceId);
    if (!entry || entry.closeReason || entry.disposed) {
      throw new KotoTransportError(createKotoError("not_found", "原终端已失效", false));
    }
    if (
      entry.sessionId !== params.sessionId ||
      entry.local !== connection.isLocal ||
      (!connection.isLocal && (!("hubDeviceId" in params) || params.hubDeviceId !== entry.deviceId))
    ) {
      throw new KotoTransportError(createKotoError("forbidden", "无法连接此终端", false));
    }
    // A running shell survives a moved workspace. Recheck ownership, not the spawn path.
    this.requireActiveSession(params.sessionId, entry.projectId);
    const stream = this.openStream(mux, "hubPtyId" in params ? params.hubPtyId : undefined);
    this.detach(entry);
    return this.bind(entry, connection, mux, stream);
  }

  private openStream(mux: StreamMux, reserved?: string) {
    const id = reserved ?? `pty_${randomUUID().replaceAll("-", "")}`;
    if (this.streams.has(id) || mux.getPty(id))
      throw new KotoTransportError(createKotoError("forbidden", "终端已连接", false));
    return mux.openPty(id);
  }

  // Shell integration is optional. Only sample the child shell after Enter,
  // never poll every terminal or use the helper process's own working directory.
  private sampleDirectory(entry: ManagedPtyEntry) {
    if (!entry.history || !this.saveHistory() || entry.history.hasDirectoryReports) return;
    clearTimeout(entry.cwdTimer);
    entry.cwdTimer = setTimeout(() => {
      const pid = entry.process.shellPid;
      if (!pid || entry.disposed || entry.history?.hasDirectoryReports) return;
      const update = (path: string) => {
        if (!entry.disposed && path.startsWith("/")) entry.history?.directory(path);
      };
      if (process.platform === "linux") void readlink(`/proc/${pid}/cwd`).then(update, () => {});
      if (process.platform === "darwin")
        execFile(
          "/usr/sbin/lsof",
          ["-nP", "-a", "-p", String(pid), "-d", "cwd", "-Fn"],
          { timeout: 1500 },
          (err, stdout) => {
            if (!err)
              update(
                stdout
                  .split("\n")
                  .find((line) => line.startsWith("n/"))
                  ?.slice(1) ?? "",
              );
          },
        );
    }, 300).unref();
  }

  private bind(
    entry: ManagedPtyEntry,
    connection: TransportConnection,
    mux: StreamMux,
    stream: PtyStream,
  ): PtySpawnResult {
    const proc = entry.process;
    const ptyId = stream.ptyId;
    const unsubInput = stream.onData((chunk) => {
      if (
        entry.binding?.stream === stream &&
        !entry.closeReason &&
        (connection.isLocal || this.getAllowRemoteTerminal())
      ) {
        proc.write(chunk);
        if (chunk.includes(13) || chunk.includes(10)) this.sampleDirectory(entry);
      }
    });
    // The final write can settle at zero credit. Only a later CREDIT frame
    // can make the process writable again, even with no pending writes.
    const unsubCredit = stream.onSendCredit(() => {
      if (entry.binding?.stream === stream && !entry.historyBusy) proc.resume();
    });
    const sendOutput = (chunk: Uint8Array) => {
      if (entry.binding?.stream !== stream || stream.state !== "open") return;
      const sending = stream.send(chunk);
      if (stream.availableSendCreditBytes <= stream.bufferedSendBytes) proc.pause();
      void sending.catch((err) => {
        if (entry.binding?.stream === stream)
          this.disconnectStream(
            entry,
            isKotoTransportError(err) && err.kotoError.code === "slow_consumer",
          );
      });
    };
    const detached = entry.detached;
    detached?.unsubscribe();
    delete entry.detached;
    const unsubOutput = proc.onData(sendOutput);
    const unsubClose = stream.onClose((ev) => {
      if (entry.binding?.stream === stream)
        this.disconnectStream(entry, ev.error?.code === "slow_consumer");
    });
    entry.binding = {
      start: entry.history?.bytes ?? 0,
      connection,
      mux,
      stream,
      unsubscribe: () => {
        unsubInput();
        unsubOutput();
        unsubCredit();
        unsubClose();
      },
    };
    this.streams.set(ptyId, entry);
    const output = detached?.output.read();
    if (output?.length) sendOutput(output);
    return ptySpawnResultSchema.parse({
      ptyId,
      ...(entry.history ? { history: true as const } : {}),
      channel: ptyChannel(ptyId),
      ...(entry.sessionId ? { sessionId: entry.sessionId } : {}),
      ...(entry.projectId ? { projectId: entry.projectId } : {}),
      cwd: entry.cwd,
      shell: entry.shell,
      cols: entry.cols,
      rows: entry.rows,
      pid: Math.max(1, proc.pid),
      startedAt: entry.startedAt,
    });
  }

  private detach(entry: ManagedPtyEntry) {
    const binding = entry.binding;
    if (!binding) return;
    entry.binding = null;
    this.streams.delete(binding.stream.ptyId);
    binding.unsubscribe();
    if (binding.stream.state === "open") binding.stream.close();
    // Detached processes must continue draining output without retaining old connections.
    if (!entry.disposed) {
      if (entry.instanceId) {
        const output = new DetachedOutput();
        entry.detached = {
          output,
          unsubscribe: entry.process.onData((chunk) => output.append(chunk)),
        };
      }
      if (!entry.historyBusy) entry.process.resume();
    }
  }

  private disconnectStream(entry: ManagedPtyEntry, slow = false) {
    if (!slow) this.detach(entry);
    // Draft tabs are never restored after the desktop exits. Detached
    // processes only belong to sessions that can reconnect to them.
    const temporary = entry.sessionId && this.store.draftWorkspace?.(entry.sessionId);
    if (!entry.closeReason && (slow || !entry.instanceId || temporary)) {
      entry.closeReason = slow ? "slow_consumer" : "disconnected";
      entry.process.kill("SIGHUP");
    }
  }

  resizePty(params: PtyResizeParams, connection: TransportConnection): PtyResizeResult {
    this.assertConnectionAllowed(connection);
    const entry = this.requireOwnedEntry(params.ptyId, connection);
    entry.cols = params.cols;
    entry.rows = params.rows;
    entry.history?.resize(params.cols, params.rows);
    entry.process.resize(params.cols, params.rows);
    return ptyResizeResultSchema.parse({
      ptyId: params.ptyId,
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
    entry.history?.discard();
    if (entry.historyKey) {
      this.archive?.remove(entry.historyKey);
      for (const [id, page] of this.pages) if (page.key === entry.historyKey) this.pages.delete(id);
    }
    entry.process.kill(params.signal ?? "SIGHUP");
    return ptyCloseResultSchema.parse({
      ptyId: params.ptyId,
      closed: true,
    });
  }

  disconnect(connection: TransportConnection): void {
    for (const entry of this.entries) {
      if (entry.binding?.connection === connection) this.disconnectStream(entry);
    }
  }

  revokeRemoteTerminals(): void {
    for (const entry of this.entries) {
      if (!entry.local) {
        entry.closeReason = "closed";
        this.detach(entry);
        entry.process.kill("SIGHUP");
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
    await Promise.allSettled(this.finishing.values());
    this.archive?.close();
    this.pages.clear();
    this.entries.clear();
    this.streams.clear();
    this.instances.clear();
  }

  private requireOwnedEntry(ptyId: string, connection: TransportConnection): ManagedPtyEntry {
    const entry = this.streams.get(ptyId);
    if (entry === undefined || entry.disposed) {
      throw new KotoTransportError(
        createKotoError("not_found", `PTY "${ptyId}" not found`, false, { ptyId }),
      );
    }
    if (entry.binding?.connection !== connection) {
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
    entry.unsubExit();
    entry.detached?.unsubscribe();
    delete entry.detached;
    clearTimeout(entry.cwdTimer);
    entry.unrecord?.();
    if (entry.history && entry.historyKey) {
      const key = entry.historyKey;
      const done = entry.history.finish().finally(() => {
        if (this.finishing.get(key) === done) this.finishing.delete(key);
      });
      this.finishing.set(key, done);
    }
    this.entries.delete(entry);
    if (entry.instanceId) this.instances.delete(entry.instanceId);
    if (!entry.binding) return;
    const { mux, stream } = entry.binding;
    const ptyId = stream.ptyId;
    const reason: PtyCloseReason = entry.closeReason ?? "exited";
    const payload: PtyExitedPayload = ptyExitedPayloadSchema.parse({
      ptyId,
      ...(entry.sessionId !== undefined ? { sessionId: entry.sessionId } : {}),
      ...(info.exitCode !== undefined ? { exitCode: info.exitCode } : {}),
      ...(info.signal !== undefined ? { signal: info.signal } : {}),
      reason,
      exitedAt: new Date().toISOString(),
    });

    if (mux.state === "open") {
      try {
        mux.sendEphemeral({
          type: "ephemeral",
          channel: ptyChannel(ptyId),
          event: "pty.exited",
          payload: payload as unknown as JsonObject,
          timestamp: payload.exitedAt,
        });
      } catch {
        // Ignore if mux closed concurrently
      }
    }

    this.detach(entry);
  }

  private requireActiveSession(sessionId: string, projectId: string | undefined) {
    const session = this.store.getSession(sessionId) ?? this.store.draftWorkspace?.(sessionId);
    if (session === undefined) {
      throw new KotoTransportError(
        createKotoError("not_found", `Session "${sessionId}" not found`, false, { sessionId }),
      );
    }
    if (
      session.status === "settled" ||
      session.status === "archived" ||
      (projectId !== undefined && projectId !== session.projectId)
    ) {
      throw new KotoTransportError(createKotoError("forbidden", "当前会话无法使用终端", false));
    }
    return session;
  }

  private resolveTargetDirectory(params: HubPtySpawnParams): {
    readonly cwd: string;
    readonly sessionId?: string;
    readonly projectId?: string;
  } {
    if (params.sessionId !== undefined) {
      const session = this.requireActiveSession(params.sessionId, params.projectId);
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
