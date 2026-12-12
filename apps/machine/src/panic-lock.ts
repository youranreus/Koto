import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  unlinkSync,
} from "node:fs";
import { dirname } from "node:path";
import {
  type PanicLockState,
  type PanicScope,
  type PanicSource,
  panicLockStateSchema,
  panicScopeSchema,
  panicSourceSchema,
} from "@koto/protocol";
import { writeFileAtomic } from "./fs-atomic.ts";

export interface MachinePanicLockFile {
  readonly version: 1;
  readonly active: true;
  readonly scope: PanicScope;
  readonly machineId?: string;
  readonly reason?: string;
  readonly triggeredBy?: string;
  readonly source: PanicSource;
  readonly triggeredAt: string;
}

export interface WritePanicLockInput {
  readonly scope?: PanicScope;
  readonly machineId?: string;
  readonly reason?: string;
  readonly triggeredBy?: string;
  readonly source: PanicSource;
  readonly triggeredAt?: string;
}

function parsePanicLockFile(raw: unknown): MachinePanicLockFile | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  if (obj.version !== 1 || obj.active !== true) {
    return null;
  }
  const scope = panicScopeSchema.safeParse(obj.scope);
  const source = panicSourceSchema.safeParse(obj.source);
  if (!scope.success || !source.success) {
    return null;
  }
  const validatedState = panicLockStateSchema.safeParse({
    active: true,
    scope: scope.data,
    ...(typeof obj.machineId === "string" && obj.machineId.length > 0
      ? { machineId: obj.machineId }
      : {}),
    ...(typeof obj.reason === "string" && obj.reason.length > 0 ? { reason: obj.reason } : {}),
    ...(typeof obj.triggeredBy === "string" && obj.triggeredBy.length > 0
      ? { triggeredBy: obj.triggeredBy }
      : {}),
    source: source.data,
    triggeredAt: obj.triggeredAt,
  });
  if (!validatedState.success || validatedState.data.triggeredAt === undefined) {
    return null;
  }
  return {
    version: 1,
    active: true,
    scope: validatedState.data.scope,
    ...(validatedState.data.machineId !== undefined
      ? { machineId: validatedState.data.machineId }
      : {}),
    ...(validatedState.data.reason !== undefined ? { reason: validatedState.data.reason } : {}),
    ...(validatedState.data.triggeredBy !== undefined
      ? { triggeredBy: validatedState.data.triggeredBy }
      : {}),
    source: source.data,
    triggeredAt: validatedState.data.triggeredAt,
  };
}

function fsyncParentDirectory(filePath: string): void {
  let fd: number | null = null;
  try {
    fd = openSync(dirname(filePath), "r");
    fsyncSync(fd);
  } catch {
    // Ignore on filesystems that disallow directory fsync
  } finally {
    if (fd !== null) {
      closeSync(fd);
    }
  }
}

/**
 * Reads `~/.koto/userdata/panic.lock` with strict fail-closed semantics:
 * - Absent file => `null` (not locked)
 * - Valid JSON => parsed `MachinePanicLockFile`
 * - Corrupt / unreadable file => fail-closed active lock record so a damaged lock
 *   file can NEVER silently unlock a panicked Machine (ADR-0005 / ADR-0009).
 */
export function readPanicLock(panicLockPath: string): MachinePanicLockFile | null {
  if (!existsSync(panicLockPath)) {
    return null;
  }
  try {
    const raw = readFileSync(panicLockPath, "utf8");
    const parsed = parsePanicLockFile(JSON.parse(raw));
    if (parsed !== null) {
      return parsed;
    }
  } catch {
    // Fall through to fail-closed lock
  }
  return {
    version: 1,
    active: true,
    scope: "machine",
    reason: "corrupted_panic_lock_fail_closed",
    triggeredBy: "system",
    source: "machine_cli",
    triggeredAt: new Date(0).toISOString(),
  };
}

/**
 * Atomically persists `~/.koto/userdata/panic.lock` (`0600`) via temp -> fsync -> rename -> dir fsync.
 * Explicitly bypasses low-disk-space blocking so emergency Panic Stop ALWAYS succeeds.
 */
export function writePanicLockAtomic(
  panicLockPath: string,
  input: WritePanicLockInput,
): MachinePanicLockFile {
  mkdirSync(dirname(panicLockPath), { recursive: true, mode: 0o700 });
  const candidate: MachinePanicLockFile = {
    version: 1,
    active: true,
    scope: input.scope ?? "machine",
    ...(input.machineId !== undefined ? { machineId: input.machineId } : {}),
    reason:
      input.reason !== undefined && input.reason.trim().length > 0
        ? input.reason.trim()
        : "panic_stop_triggered",
    ...(input.triggeredBy !== undefined ? { triggeredBy: input.triggeredBy } : {}),
    source: input.source,
    triggeredAt: input.triggeredAt ?? new Date().toISOString(),
  };
  const record = parsePanicLockFile(candidate);
  if (record === null) {
    throw new Error("Invalid Machine panic lock record");
  }

  writeFileAtomic(panicLockPath, `${JSON.stringify(record, null, 2)}\n`, {
    mode: 0o600,
    diskSpaceCheck: false,
  });
  return record;
}

/**
 * Removes `~/.koto/userdata/panic.lock` atomically and fsyncs the parent directory.
 * Returns `true` if a lock file existed and was cleared, `false` if already clear.
 */
export function clearPanicLockAtomic(panicLockPath: string): boolean {
  if (!existsSync(panicLockPath)) {
    return false;
  }
  try {
    unlinkSync(panicLockPath);
    fsyncParentDirectory(panicLockPath);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return false;
    }
    throw err;
  }
}

export function toPanicLockState(
  record: MachinePanicLockFile | null,
  machineId?: string,
  clearedMeta?: {
    readonly clearedAt: string;
    readonly clearedBy?: string;
    readonly reason?: string;
    readonly source?: PanicSource;
  },
): PanicLockState {
  if (record !== null) {
    return panicLockStateSchema.parse({
      active: true,
      scope: record.scope,
      ...(record.machineId !== undefined
        ? { machineId: record.machineId }
        : machineId !== undefined
          ? { machineId }
          : {}),
      ...(record.reason !== undefined ? { reason: record.reason } : {}),
      ...(record.triggeredBy !== undefined ? { triggeredBy: record.triggeredBy } : {}),
      source: record.source,
      triggeredAt: record.triggeredAt,
    });
  }

  return panicLockStateSchema.parse({
    active: false,
    scope: "machine",
    ...(machineId !== undefined ? { machineId } : {}),
    ...(clearedMeta?.reason !== undefined ? { reason: clearedMeta.reason } : {}),
    ...(clearedMeta?.source !== undefined ? { source: clearedMeta.source } : {}),
    ...(clearedMeta?.clearedAt !== undefined ? { clearedAt: clearedMeta.clearedAt } : {}),
    ...(clearedMeta?.clearedBy !== undefined ? { clearedBy: clearedMeta.clearedBy } : {}),
  });
}
