import { chmodSync, existsSync, mkdirSync, readFileSync, unlinkSync } from "node:fs";
import { dirname } from "node:path";
import type { SdkCredentialStore, StoredSdkCredentials } from "@cursor/sdk";
import type { HarnessAuthSource } from "@koto/protocol";
import { type DiskSpaceCheckOptions, writeFileAtomic } from "../fs-atomic.ts";

export interface CursorFileCredentialStoreOptions {
  readonly diskSpaceCheck?: DiskSpaceCheckOptions | false;
}

export interface ResolvedCursorCredential {
  readonly apiKey: string;
  readonly source: Extract<HarnessAuthSource, "api_key" | "oauth">;
  readonly email?: string;
  readonly backendUrl?: string;
  readonly apiKeyExpiresAtMs?: number;
}

export interface ResolveCursorCredentialOptions {
  readonly store: SdkCredentialStore;
  readonly processEnv?: NodeJS.ProcessEnv;
  readonly runtimeEnv?: Readonly<Record<string, string>>;
  readonly nowMs?: number;
}

function nonEmptyTrimmed(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function parseCursorCredentials(raw: unknown): StoredSdkCredentials | undefined {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return undefined;
  }
  const rec = raw as Record<string, unknown>;
  if (rec.version !== 1) {
    return undefined;
  }
  const backendUrl = nonEmptyTrimmed(rec.backendUrl);
  const apiKey = nonEmptyTrimmed(rec.apiKey);
  if (backendUrl === undefined || apiKey === undefined) {
    return undefined;
  }
  if (typeof rec.createdAtMs !== "number" || !Number.isFinite(rec.createdAtMs)) {
    return undefined;
  }
  if (
    rec.apiKeyExpiresAtMs !== undefined &&
    (typeof rec.apiKeyExpiresAtMs !== "number" || !Number.isFinite(rec.apiKeyExpiresAtMs))
  ) {
    return undefined;
  }
  if (rec.email !== undefined && typeof rec.email !== "string") {
    return undefined;
  }

  const email = nonEmptyTrimmed(rec.email);
  return {
    version: 1,
    backendUrl,
    apiKey,
    createdAtMs: rec.createdAtMs,
    ...(rec.apiKeyExpiresAtMs !== undefined ? { apiKeyExpiresAtMs: rec.apiKeyExpiresAtMs } : {}),
    ...(email !== undefined ? { email } : {}),
  };
}

export function isCursorCredentialExpired(
  credentials: Pick<StoredSdkCredentials, "apiKeyExpiresAtMs">,
  nowMs: number = Date.now(),
): boolean {
  return credentials.apiKeyExpiresAtMs !== undefined && credentials.apiKeyExpiresAtMs <= nowMs;
}

export class CursorFileCredentialStore implements SdkCredentialStore {
  readonly filePath: string;
  private readonly diskSpaceCheck?: DiskSpaceCheckOptions | false;

  constructor(filePath: string, options: CursorFileCredentialStoreOptions = {}) {
    this.filePath = filePath;
    if (options.diskSpaceCheck !== undefined) {
      this.diskSpaceCheck = options.diskSpaceCheck;
    }
  }

  loadSync(): StoredSdkCredentials | undefined {
    if (!existsSync(this.filePath)) {
      return undefined;
    }
    try {
      const raw = JSON.parse(readFileSync(this.filePath, "utf8")) as unknown;
      return parseCursorCredentials(raw);
    } catch {
      return undefined;
    }
  }

  saveSync(credentials: StoredSdkCredentials): void {
    const validated = parseCursorCredentials(credentials);
    if (validated === undefined) {
      throw new Error("Invalid Grok Build credential payload");
    }
    const parentDir = dirname(this.filePath);
    mkdirSync(parentDir, { recursive: true, mode: 0o700 });
    chmodSync(parentDir, 0o700);
    writeFileAtomic(this.filePath, `${JSON.stringify(validated, null, 2)}\n`, {
      mode: 0o600,
      ...(this.diskSpaceCheck !== undefined ? { diskSpaceCheck: this.diskSpaceCheck } : {}),
    });
  }

  clearSync(): void {
    try {
      unlinkSync(this.filePath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
        throw err;
      }
    }
  }

  async load(): Promise<StoredSdkCredentials | undefined> {
    return this.loadSync();
  }

  async save(credentials: StoredSdkCredentials): Promise<void> {
    this.saveSync(credentials);
  }

  async clear(): Promise<void> {
    this.clearSync();
  }
}

export function resolveCursorApiKeyOverride(
  processEnv?: NodeJS.ProcessEnv,
  runtimeEnv?: Readonly<Record<string, string>>,
): string | undefined {
  return nonEmptyTrimmed(runtimeEnv?.CURSOR_API_KEY) ?? nonEmptyTrimmed(processEnv?.CURSOR_API_KEY);
}

export function hasCursorApiKeyOverride(
  processEnv?: NodeJS.ProcessEnv,
  runtimeEnv?: Readonly<Record<string, string>>,
): boolean {
  return resolveCursorApiKeyOverride(processEnv, runtimeEnv) !== undefined;
}

export async function resolveCursorCredential(
  options: ResolveCursorCredentialOptions,
): Promise<ResolvedCursorCredential | null> {
  const overrideKey = resolveCursorApiKeyOverride(options.processEnv, options.runtimeEnv);
  if (overrideKey !== undefined) {
    return {
      apiKey: overrideKey,
      source: "api_key",
    };
  }

  const stored = await options.store.load();
  if (stored === undefined) {
    return null;
  }
  const validated = parseCursorCredentials(stored);
  if (validated === undefined) {
    return null;
  }
  if (isCursorCredentialExpired(validated, options.nowMs ?? Date.now())) {
    return null;
  }
  return {
    apiKey: validated.apiKey,
    source: "oauth",
    backendUrl: validated.backendUrl,
    ...(validated.email !== undefined ? { email: validated.email } : {}),
    ...(validated.apiKeyExpiresAtMs !== undefined
      ? { apiKeyExpiresAtMs: validated.apiKeyExpiresAtMs }
      : {}),
  };
}
