import { randomUUID } from "node:crypto";
import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  linkSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  statfsSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { KOTO_EXIT_CODE_LOCK_OR_CONFIG, MIN_FREE_DISK_BYTES } from "./paths.ts";

export type MachineExitReason =
  | "insufficient_disk_space"
  | "instance_lock_busy"
  | "instance_lock_failed";

export class MachineExitError extends Error {
  readonly exitCode: number;
  readonly reason: MachineExitReason;

  constructor(
    reason: MachineExitReason,
    message: string,
    exitCode: number = KOTO_EXIT_CODE_LOCK_OR_CONFIG,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "MachineExitError";
    this.reason = reason;
    this.exitCode = exitCode;
  }
}

export interface DiskSpaceCheckOptions {
  readonly minFreeBytes?: number;
  readonly getFreeBytes?: (dir: string) => number;
  readonly cacheTtlMs?: number;
}

export interface WriteFileAtomicOptions {
  readonly mode?: number;
  readonly diskSpaceCheck?: DiskSpaceCheckOptions | false;
}

export const DEFAULT_DISK_CHECK_CACHE_TTL_MS = 1_000;

export function getFreeDiskBytes(targetDir: string): number {
  const stats = statfsSync(targetDir);
  return Number(stats.bavail) * Number(stats.bsize);
}

export function assertSufficientDiskSpace(
  targetDir: string,
  options?: DiskSpaceCheckOptions,
): number {
  const minFreeBytes = options?.minFreeBytes ?? MIN_FREE_DISK_BYTES;
  const freeBytes = options?.getFreeBytes
    ? options.getFreeBytes(targetDir)
    : getFreeDiskBytes(targetDir);
  if (!Number.isFinite(freeBytes) || freeBytes < minFreeBytes) {
    throw new MachineExitError(
      "insufficient_disk_space",
      `Available disk space (${freeBytes} bytes) is below safety threshold (${minFreeBytes} bytes) for ${targetDir}`,
      KOTO_EXIT_CODE_LOCK_OR_CONFIG,
    );
  }
  return freeBytes;
}

export function createDiskSpaceGuard(
  options?: DiskSpaceCheckOptions,
): (targetDir: string) => number {
  const cacheTtlMs =
    options?.cacheTtlMs ??
    (options?.getFreeBytes !== undefined ? 0 : DEFAULT_DISK_CHECK_CACHE_TTL_MS);
  const checkOptions: DiskSpaceCheckOptions = {
    ...(options?.minFreeBytes !== undefined ? { minFreeBytes: options.minFreeBytes } : {}),
    ...(options?.getFreeBytes !== undefined ? { getFreeBytes: options.getFreeBytes } : {}),
  };

  let lastDir: string | null = null;
  let lastCheckedAt = 0;
  let lastFreeBytes = 0;

  return (targetDir: string): number => {
    const now = Date.now();
    if (cacheTtlMs > 0 && lastDir === targetDir && now - lastCheckedAt < cacheTtlMs) {
      return lastFreeBytes;
    }
    const freeBytes = assertSufficientDiskSpace(targetDir, checkOptions);
    lastDir = targetDir;
    lastCheckedAt = now;
    lastFreeBytes = freeBytes;
    return freeBytes;
  };
}

export function fsyncDirectory(dirPath: string): void {
  let fd: number | null = null;
  try {
    fd = openSync(dirPath, "r");
    fsyncSync(fd);
  } catch {
    // Some filesystems disallow fsync on directory descriptors; ignore safely.
  } finally {
    if (fd !== null) {
      closeSync(fd);
    }
  }
}

function resolveTargetPath(filePath: string): string {
  const parentReal = realpathSync(dirname(filePath));
  const candidate = join(parentReal, basename(filePath));
  if (existsSync(candidate)) {
    const stat = lstatSync(candidate);
    if (stat.isSymbolicLink()) {
      return realpathSync(candidate);
    }
  }
  return candidate;
}

function writeTempFileDurable(tmpPath: string, buffer: Buffer, mode: number): void {
  let fd: number | null = null;
  try {
    fd = openSync(tmpPath, "wx", mode);
    let offset = 0;
    while (offset < buffer.byteLength) {
      offset += writeSync(fd, buffer, offset, buffer.byteLength - offset);
    }
    fsyncSync(fd);
    closeSync(fd);
    fd = null;
    chmodSync(tmpPath, mode);
  } catch (err) {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // ignore
      }
    }
    try {
      unlinkSync(tmpPath);
    } catch {
      // ignore
    }
    throw err;
  }
}

export function writeFileAtomic(
  filePath: string,
  content: string | Uint8Array,
  options?: WriteFileAtomicOptions,
): void {
  const mode = options?.mode ?? 0o600;
  const targetPath = resolveTargetPath(filePath);
  const targetDir = dirname(targetPath);

  if (options?.diskSpaceCheck !== false) {
    assertSufficientDiskSpace(targetDir, options?.diskSpaceCheck);
  }

  const tmpPath = join(targetDir, `.${basename(targetPath)}.tmp-${process.pid}-${randomUUID()}`);
  const buffer = typeof content === "string" ? Buffer.from(content, "utf8") : Buffer.from(content);

  writeTempFileDurable(tmpPath, buffer, mode);
  try {
    renameSync(tmpPath, targetPath);
    fsyncDirectory(targetDir);
  } catch (err) {
    try {
      unlinkSync(tmpPath);
    } catch {
      // ignore
    }
    throw err;
  }
}

export function ensureExclusiveSecretFile(
  filePath: string,
  generateContent: () => string,
  mode = 0o600,
  diskSpaceCheck?: DiskSpaceCheckOptions | false,
): string {
  if (existsSync(filePath)) {
    return readFileSync(filePath, "utf8").trim();
  }

  const targetDir = realpathSync(dirname(filePath));
  if (diskSpaceCheck !== false) {
    assertSufficientDiskSpace(targetDir, diskSpaceCheck);
  }

  const targetPath = join(targetDir, basename(filePath));
  const tmpPath = join(targetDir, `.${basename(filePath)}.init-${process.pid}-${randomUUID()}`);
  const content = `${generateContent().trim()}\n`;
  const buffer = Buffer.from(content, "utf8");

  writeTempFileDurable(tmpPath, buffer, mode);
  try {
    try {
      linkSync(tmpPath, targetPath);
      fsyncDirectory(targetDir);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "EEXIST") {
        throw err;
      }
    }
  } finally {
    try {
      unlinkSync(tmpPath);
    } catch {
      // ignore
    }
  }

  return readFileSync(targetPath, "utf8").trim();
}
