import { randomUUID } from "node:crypto";
import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { hubEnrollRequestSchema, hubEnrollResponseSchema, parseKotoUri } from "@koto/protocol";
import { loadOrCreateMachineConfig } from "./config.ts";
import {
  assertSufficientDiskSpace,
  type DiskSpaceCheckOptions,
  ensureExclusiveSecretFile,
  writeFileAtomic,
} from "./fs-atomic.ts";
import { ensureMachineDirectories, type MachinePaths, resolveMachinePaths } from "./paths.ts";

export interface MachineHubCredentials {
  readonly hubId: string;
  readonly hubUrl: string;
  readonly wsUrl: string;
  readonly deviceId: string;
  readonly credential: string;
  readonly epochId: string;
  readonly enrolledAt: string;
}

function assertNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`Invalid Hub credentials field "${field}": expected non-empty string`);
  }
  return value.trim();
}

export function parseMachineHubCredentials(raw: unknown): MachineHubCredentials {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Hub credentials file must contain a JSON object");
  }
  const rec = raw as Record<string, unknown>;
  const hubUrl = assertNonEmptyString(rec.hubUrl, "hubUrl");
  const wsUrl = assertNonEmptyString(rec.wsUrl, "wsUrl");
  const parsedHubUrl = new URL(hubUrl);
  if (parsedHubUrl.protocol !== "http:" && parsedHubUrl.protocol !== "https:") {
    throw new Error(`Invalid hubUrl protocol "${parsedHubUrl.protocol}"`);
  }
  const parsedWsUrl = new URL(wsUrl);
  if (parsedWsUrl.protocol !== "ws:" && parsedWsUrl.protocol !== "wss:") {
    throw new Error(`Invalid wsUrl protocol "${parsedWsUrl.protocol}"`);
  }

  return {
    hubId: assertNonEmptyString(rec.hubId, "hubId"),
    hubUrl,
    wsUrl,
    deviceId: assertNonEmptyString(rec.deviceId, "deviceId"),
    credential: assertNonEmptyString(rec.credential, "credential"),
    epochId: assertNonEmptyString(rec.epochId, "epochId"),
    enrolledAt: assertNonEmptyString(rec.enrolledAt, "enrolledAt"),
  };
}

export interface SaveHubCredentialsOptions {
  readonly force?: boolean;
  readonly diskSpaceCheck?: DiskSpaceCheckOptions | false;
}

export interface EnrollMachineOptions {
  readonly enrollUri: string;
  readonly baseDir?: string;
  readonly paths?: MachinePaths;
  readonly deviceName?: string;
  readonly force?: boolean;
  readonly fetchFn?: typeof fetch;
  readonly diskSpaceCheck?: DiskSpaceCheckOptions | false;
}

export interface EnrollMachineResult {
  readonly machineId: string;
  readonly deviceName: string;
  readonly hubId: string;
  readonly hubUrl: string;
  readonly wsUrl: string;
  readonly epochId: string;
  readonly enrolledAt: string;
  readonly credentialsPath: string;
}

function fsyncDirBestEffort(dirPath: string): void {
  let fd: number | null = null;
  try {
    fd = openSync(dirPath, "r");
    fsyncSync(fd);
  } catch {
    // Some filesystems do not support fsync on directory fds.
  } finally {
    if (fd !== null) {
      closeSync(fd);
    }
  }
}

export function loadHubCredentials(filePath: string): MachineHubCredentials | null {
  if (!existsSync(filePath)) {
    return null;
  }
  const raw = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
  return parseMachineHubCredentials(raw);
}

/**
 * Atomically persists Hub credentials into 0700/0600 protected `~/.koto/userdata/secrets/`.
 * When `force` is false (default cold-start enrollment), uses `open("wx", 0o600) -> fsync -> linkSync`
 * so concurrent cold-start writers can NEVER silently overwrite each other.
 * When `force` is true (explicit re-enroll), uses `open("wx", 0o600) -> fsync -> rename -> dir fsync`.
 */
export function saveHubCredentials(
  filePath: string,
  credentials: MachineHubCredentials,
  options: SaveHubCredentialsOptions = {},
): void {
  const validated = parseMachineHubCredentials(credentials);
  const parentDir = dirname(filePath);
  mkdirSync(parentDir, { recursive: true, mode: 0o700 });
  chmodSync(parentDir, 0o700);

  const serialized = `${JSON.stringify(validated, null, 2)}\n`;

  if (options.force === true) {
    writeFileAtomic(filePath, serialized, {
      mode: 0o600,
      ...(options.diskSpaceCheck !== undefined ? { diskSpaceCheck: options.diskSpaceCheck } : {}),
    });
    return;
  }

  const realParent = realpathSync(parentDir);
  if (options.diskSpaceCheck !== false) {
    assertSufficientDiskSpace(realParent, options.diskSpaceCheck);
  }

  const targetPath = join(realParent, basename(filePath));
  const tmpPath = join(realParent, `.${basename(filePath)}.wx-${process.pid}-${randomUUID()}`);
  const buffer = Buffer.from(serialized, "utf8");

  let fd: number | null = null;
  try {
    fd = openSync(tmpPath, "wx", 0o600);
    let offset = 0;
    while (offset < buffer.byteLength) {
      offset += writeSync(fd, buffer, offset, buffer.byteLength - offset);
    }
    fsyncSync(fd);
    closeSync(fd);
    fd = null;
    chmodSync(tmpPath, 0o600);

    try {
      linkSync(tmpPath, targetPath);
      fsyncDirBestEffort(realParent);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "EEXIST") {
        throw new Error(
          `Hub credentials already exist at "${targetPath}". Pass --force to replace existing Hub pairing.`,
        );
      }
      throw err;
    }
  } finally {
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
  }
}

export async function enrollMachineWithHub(
  options: EnrollMachineOptions,
): Promise<EnrollMachineResult> {
  const parsedUri = parseKotoUri(options.enrollUri.trim());
  if (parsedUri.kind !== "enroll") {
    throw new Error(`Expected a koto://enroll?... URI, got kind "${parsedUri.kind}"`);
  }
  if (parsedUri.role !== "machine") {
    throw new Error(
      `koto-machine enroll requires a "machine" enrollment code, got role "${parsedUri.role}"`,
    );
  }

  const paths = options.paths ?? resolveMachinePaths(options.baseDir);
  ensureMachineDirectories(paths);

  if (existsSync(paths.hubCredentialsPath) && options.force !== true) {
    throw new Error(
      `This machine is already enrolled at "${paths.hubCredentialsPath}". Pass --force to re-enroll.`,
    );
  }

  const diskSpaceCheck = options.diskSpaceCheck;
  const config = loadOrCreateMachineConfig(
    paths.configPath,
    undefined,
    diskSpaceCheck === false ? undefined : diskSpaceCheck,
  );
  const machineId = ensureExclusiveSecretFile(
    paths.machineIdPath,
    () => randomUUID(),
    0o600,
    diskSpaceCheck,
  );
  const deviceName = options.deviceName?.trim() || config.name;

  const enrollEndpoint = new URL("/api/v1/enroll", `${parsedUri.hub.replace(/\/+$/, "")}/`);
  const requestBody = hubEnrollRequestSchema.parse({
    code: parsedUri.code,
    role: "machine",
    deviceName,
    deviceId: machineId,
    platform: process.platform,
    arch: process.arch,
  });

  const fetchImpl = options.fetchFn ?? globalThis.fetch;
  const response = await fetchImpl(enrollEndpoint.toString(), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(requestBody),
  });

  let rawBody: unknown;
  try {
    rawBody = (await response.json()) as unknown;
  } catch {
    rawBody = null;
  }

  if (!response.ok) {
    const errObj =
      rawBody !== null && typeof rawBody === "object" && "error" in rawBody
        ? (rawBody as { error?: { message?: unknown; code?: unknown } }).error
        : undefined;
    const detail =
      typeof errObj?.message === "string"
        ? `${typeof errObj.code === "string" ? `[${errObj.code}] ` : ""}${errObj.message}`
        : `HTTP ${response.status} ${response.statusText}`;
    throw new Error(`Hub enrollment failed: ${detail}`);
  }

  const enrollResponse = hubEnrollResponseSchema.parse(rawBody);
  if (enrollResponse.role !== "machine") {
    throw new Error(`Hub returned unexpected role "${enrollResponse.role}" for machine enroll`);
  }

  const credentials: MachineHubCredentials = {
    hubId: enrollResponse.hubId,
    hubUrl: enrollResponse.hubUrl,
    wsUrl: enrollResponse.wsUrl,
    deviceId: enrollResponse.deviceId,
    credential: enrollResponse.credential,
    epochId: enrollResponse.epochId,
    enrolledAt: enrollResponse.enrolledAt,
  };

  saveHubCredentials(paths.hubCredentialsPath, credentials, {
    ...(options.force !== undefined ? { force: options.force } : {}),
    ...(diskSpaceCheck !== undefined ? { diskSpaceCheck } : {}),
  });

  return {
    machineId: credentials.deviceId,
    deviceName,
    hubId: credentials.hubId,
    hubUrl: credentials.hubUrl,
    wsUrl: credentials.wsUrl,
    epochId: credentials.epochId,
    enrolledAt: credentials.enrolledAt,
    credentialsPath: paths.hubCredentialsPath,
  };
}
