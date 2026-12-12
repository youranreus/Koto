import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import {
  type DaemonDiscoveryInfo,
  daemonDiscoveryInfoSchema,
  type PanicClearResult,
  type PanicLockState,
  type PanicTriggerResult,
  panicClearResultSchema,
  panicTriggerResultSchema,
} from "@koto/protocol";
import { LocalLoopbackAdapter } from "@koto/transport";
import { AppendOnlyAuditLogger } from "./audit-logger.ts";
import {
  clearPanicLockAtomic,
  readPanicLock,
  toPanicLockState,
  writePanicLockAtomic,
} from "./panic-lock.ts";
import { resolveMachinePaths } from "./paths.ts";

const DEFAULT_LOOPBACK_TIMEOUT_MS = 5_000;

export interface MachinePanicTriggerCliOptions {
  readonly baseDir?: string;
  readonly reason?: string;
  readonly timeoutMs?: number;
}

export interface MachinePanicTriggerCliResult {
  readonly locked: true;
  readonly daemonNotified: boolean;
  readonly panicLockPath: string;
  readonly panic: PanicLockState;
  readonly interruptedSessionIds: readonly string[];
  readonly skippedHumanSessionIds: readonly string[];
}

export interface MachinePanicStatusCliOptions {
  readonly baseDir?: string;
  readonly timeoutMs?: number;
}

export interface MachinePanicStatusCliResult {
  readonly locked: boolean;
  readonly daemonRunning: boolean;
  readonly panicLockPath: string;
  readonly panic: PanicLockState;
}

export interface MachinePanicClearCliOptions {
  readonly baseDir?: string;
  readonly reason?: string;
  readonly timeoutMs?: number;
}

export interface MachinePanicClearCliResult {
  readonly locked: false;
  readonly wasLocked: boolean;
  readonly daemonNotified: boolean;
  readonly panicLockPath: string;
  readonly panic: PanicLockState;
}

function readOptionalMachineId(machineIdPath: string): string | undefined {
  try {
    if (!existsSync(machineIdPath)) {
      return undefined;
    }
    const id = readFileSync(machineIdPath, "utf8").trim();
    return id.length > 0 ? id : undefined;
  } catch {
    return undefined;
  }
}

function readDiscoveryInfo(daemonJsonPath: string): DaemonDiscoveryInfo | null {
  try {
    if (!existsSync(daemonJsonPath)) {
      return null;
    }
    const raw = readFileSync(daemonJsonPath, "utf8");
    const parsed = daemonDiscoveryInfoSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

async function callLiveDaemonLoopback<TResult>(
  discovery: DaemonDiscoveryInfo,
  method: string,
  params: Record<string, unknown>,
  parseResult: (raw: unknown) => TResult,
  timeoutMs: number,
  clientActionId?: string,
): Promise<TResult> {
  const adapter = new LocalLoopbackAdapter({
    url: discovery.wsUrl,
    token: discovery.loopbackToken,
    handshake: { role: "client", capabilities: ["stream-mux"] },
  });

  const conn = await Promise.race([
    adapter.connect(),
    new Promise<never>((_, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`Timed out connecting to local koto-machine daemon`)),
        timeoutMs,
      );
      timer.unref();
    }),
  ]);
  const mux = conn.createStreamMux({
    heartbeat: { enabled: false },
    defaultRpcTimeoutMs: timeoutMs,
  });
  try {
    const raw = await mux.request(method, params as never, {
      timeoutMs,
      ...(clientActionId !== undefined ? { clientActionId } : {}),
    });
    return parseResult(raw);
  } finally {
    mux.close();
    conn.close();
  }
}

/**
 * Offline-capable CLI Panic Stop (`koto-machine panic`):
 * 1. Immediately writes `~/.koto/userdata/panic.lock` atomically (`0600`) so even a frozen or
 *    stopped daemon cannot accept Mind writes on restart.
 * 2. If a local `koto-machine` daemon is running (discovered via `userdata/daemon.json`), connects
 *    over loopback WS (zero Hub dependency!) to immediately interrupt all active `origin: "mind"`
 *    Coding Sessions while preserving human sessions, and broadcasts `panic.triggered`.
 * 3. If no daemon is running, writes an append-only Machine audit entry directly.
 */
export async function runMachinePanicTrigger(
  options: MachinePanicTriggerCliOptions = {},
): Promise<MachinePanicTriggerCliResult> {
  const paths = resolveMachinePaths(options.baseDir);
  mkdirSync(paths.userdataDir, { recursive: true, mode: 0o700 });
  mkdirSync(paths.auditDir, { recursive: true, mode: 0o700 });

  const reason = options.reason?.trim() || "offline_cli_panic";
  const timeoutMs = options.timeoutMs ?? DEFAULT_LOOPBACK_TIMEOUT_MS;
  const machineId = readOptionalMachineId(paths.machineIdPath);

  // Step 1: Always persist panic.lock atomically BEFORE attempting IPC
  const lockRecord = writePanicLockAtomic(paths.panicLockPath, {
    scope: "machine",
    ...(machineId !== undefined ? { machineId } : {}),
    reason,
    triggeredBy: "cli",
    source: "machine_cli",
  });

  // Step 2: If live daemon is reachable over loopback, interrupt all active Mind sessions immediately
  const discovery = readDiscoveryInfo(paths.daemonJsonPath);
  if (discovery !== null) {
    try {
      const result: PanicTriggerResult = await callLiveDaemonLoopback(
        discovery,
        "panic.trigger",
        {
          scope: "machine",
          reason,
          source: "machine_cli",
        },
        (raw) => panicTriggerResultSchema.parse(raw),
        timeoutMs,
        `cli-panic-trigger-${randomUUID()}`,
      );
      return {
        locked: true,
        daemonNotified: true,
        panicLockPath: paths.panicLockPath,
        panic: result.panic,
        interruptedSessionIds: result.interruptedSessionIds,
        skippedHumanSessionIds: result.machineResults[0]?.skippedHumanSessionIds ?? [],
      };
    } catch {
      // Daemon not reachable (stale daemon.json or stopped); fall through with durable panic.lock
    }
  }

  // Step 3: Daemon stopped/unreachable — persist Machine append-only audit directly
  const audit = new AppendOnlyAuditLogger({ auditDir: paths.auditDir, side: "machine" });
  audit.append({
    eventType: "panic.triggered",
    outcome: "allowed",
    ...(machineId !== undefined ? { machineId } : {}),
    method: "cli.panic",
    effectiveAuthorizationLevel: "read-only",
    reason,
    details: {
      source: "machine_cli",
      daemonNotified: false,
      panicLockPath: paths.panicLockPath,
    },
  });

  return {
    locked: true,
    daemonNotified: false,
    panicLockPath: paths.panicLockPath,
    panic: toPanicLockState(lockRecord, machineId),
    interruptedSessionIds: [],
    skippedHumanSessionIds: [],
  };
}

/**
 * Inspects local Panic Stop lock status (works fully offline with or without a running daemon).
 */
export async function runMachinePanicStatus(
  options: MachinePanicStatusCliOptions = {},
): Promise<MachinePanicStatusCliResult> {
  const paths = resolveMachinePaths(options.baseDir);
  const timeoutMs = options.timeoutMs ?? DEFAULT_LOOPBACK_TIMEOUT_MS;
  const machineId = readOptionalMachineId(paths.machineIdPath);
  const lockRecord = readPanicLock(paths.panicLockPath);

  let daemonRunning = false;
  const discovery = readDiscoveryInfo(paths.daemonJsonPath);
  if (discovery !== null) {
    try {
      await callLiveDaemonLoopback(
        discovery,
        "panic.status",
        {},
        (raw) => raw,
        Math.min(timeoutMs, 2_000),
      );
      daemonRunning = true;
    } catch {
      daemonRunning = false;
    }
  }

  return {
    locked: lockRecord !== null,
    daemonRunning,
    panicLockPath: paths.panicLockPath,
    panic: toPanicLockState(lockRecord, machineId),
  };
}

/**
 * Explicitly clears `~/.koto/userdata/panic.lock` via live daemon loopback RPC (so Hub and local
 * Clients converge immediately) or directly on disk when the daemon is stopped.
 */
export async function runMachinePanicClear(
  options: MachinePanicClearCliOptions = {},
): Promise<MachinePanicClearCliResult> {
  const paths = resolveMachinePaths(options.baseDir);
  mkdirSync(paths.userdataDir, { recursive: true, mode: 0o700 });
  mkdirSync(paths.auditDir, { recursive: true, mode: 0o700 });

  const reason = options.reason?.trim() || "cli_panic_clear";
  const timeoutMs = options.timeoutMs ?? DEFAULT_LOOPBACK_TIMEOUT_MS;
  const machineId = readOptionalMachineId(paths.machineIdPath);
  const wasLockedBefore = readPanicLock(paths.panicLockPath) !== null;

  const discovery = readDiscoveryInfo(paths.daemonJsonPath);
  if (discovery !== null) {
    try {
      const result: PanicClearResult = await callLiveDaemonLoopback(
        discovery,
        "panic.clear",
        {
          scope: "machine",
          reason,
          source: "machine_cli",
        },
        (raw) => panicClearResultSchema.parse(raw),
        timeoutMs,
        `cli-panic-clear-${randomUUID()}`,
      );
      return {
        locked: false,
        wasLocked: wasLockedBefore,
        daemonNotified: true,
        panicLockPath: paths.panicLockPath,
        panic: result.panic,
      };
    } catch {
      // Daemon unreachable; clear lock file directly on disk
    }
  }

  const removed = clearPanicLockAtomic(paths.panicLockPath);
  const nowIso = new Date().toISOString();
  const audit = new AppendOnlyAuditLogger({ auditDir: paths.auditDir, side: "machine" });
  audit.append({
    eventType: "panic.cleared",
    outcome: "allowed",
    ...(machineId !== undefined ? { machineId } : {}),
    method: "cli.panic.clear",
    reason,
    details: {
      source: "machine_cli",
      daemonNotified: false,
      wasLocked: removed || wasLockedBefore,
    },
  });

  return {
    locked: false,
    wasLocked: removed || wasLockedBefore,
    daemonNotified: false,
    panicLockPath: paths.panicLockPath,
    panic: toPanicLockState(null, machineId, {
      clearedAt: nowIso,
      clearedBy: "cli",
      reason,
      source: "machine_cli",
    }),
  };
}
