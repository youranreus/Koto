import { existsSync, readFileSync } from "node:fs";
import { hostname } from "node:os";
import {
  type AuthorizationLevel,
  authorizationLevelSchema,
  machineConfigUpdateParamsSchema,
  type RuntimeMode,
  runtimeModeSchema,
} from "@koto/protocol";
import { createKotoError, KotoTransportError } from "@koto/transport";
import { type DiskSpaceCheckOptions, writeFileAtomic } from "./fs-atomic.ts";

export const DEFAULT_DRAIN_TIMEOUT_MS = 60_000;

export const PROTECTED_CONFIG_KEYS = new Set<string>([
  "localCeiling",
  "maxRuntimeMode",
  "mindMaxRuntimeMode",
  "allowRemoteTerminal",
]);

export interface MachineConfig {
  readonly name: string;
  readonly localCeiling: AuthorizationLevel;
  readonly maxRuntimeMode: RuntimeMode;
  readonly mindMaxRuntimeMode: RuntimeMode;
  readonly allowRemoteTerminal: boolean;
  readonly loopbackPort: number;
  readonly drainTimeoutMs: number;
}

export function createDefaultMachineConfig(overrides?: Partial<MachineConfig>): MachineConfig {
  return {
    name: overrides?.name ?? (hostname() || "koto-machine"),
    localCeiling: overrides?.localCeiling ?? "read-only",
    maxRuntimeMode: overrides?.maxRuntimeMode ?? "approval-required",
    mindMaxRuntimeMode: overrides?.mindMaxRuntimeMode ?? "approval-required",
    allowRemoteTerminal: overrides?.allowRemoteTerminal ?? false,
    loopbackPort: overrides?.loopbackPort ?? 0,
    drainTimeoutMs: overrides?.drainTimeoutMs ?? DEFAULT_DRAIN_TIMEOUT_MS,
  };
}

function parseMachineConfig(raw: unknown): MachineConfig {
  const defaults = createDefaultMachineConfig();
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("config.json must contain a JSON object");
  }
  const obj = raw as Record<string, unknown>;

  const name =
    typeof obj.name === "string" && obj.name.trim().length > 0 ? obj.name.trim() : defaults.name;
  const localCeiling =
    obj.localCeiling !== undefined
      ? authorizationLevelSchema.parse(obj.localCeiling)
      : defaults.localCeiling;
  const maxRuntimeMode =
    obj.maxRuntimeMode !== undefined
      ? runtimeModeSchema.parse(obj.maxRuntimeMode)
      : defaults.maxRuntimeMode;
  const mindMaxRuntimeMode =
    obj.mindMaxRuntimeMode !== undefined
      ? runtimeModeSchema.parse(obj.mindMaxRuntimeMode)
      : defaults.mindMaxRuntimeMode;
  const allowRemoteTerminal =
    typeof obj.allowRemoteTerminal === "boolean"
      ? obj.allowRemoteTerminal
      : defaults.allowRemoteTerminal;
  const loopbackPort =
    typeof obj.loopbackPort === "number" &&
    Number.isInteger(obj.loopbackPort) &&
    obj.loopbackPort >= 0 &&
    obj.loopbackPort <= 65535
      ? obj.loopbackPort
      : defaults.loopbackPort;
  const drainTimeoutMs =
    typeof obj.drainTimeoutMs === "number" &&
    Number.isInteger(obj.drainTimeoutMs) &&
    obj.drainTimeoutMs > 0
      ? obj.drainTimeoutMs
      : defaults.drainTimeoutMs;

  return {
    name,
    localCeiling,
    maxRuntimeMode,
    mindMaxRuntimeMode,
    allowRemoteTerminal,
    loopbackPort,
    drainTimeoutMs,
  };
}

export function saveMachineConfig(
  configPath: string,
  config: MachineConfig,
  diskSpaceCheck?: DiskSpaceCheckOptions,
): void {
  writeFileAtomic(configPath, `${JSON.stringify(config, null, 2)}\n`, {
    mode: 0o600,
    ...(diskSpaceCheck !== undefined ? { diskSpaceCheck } : {}),
  });
}

export function loadOrCreateMachineConfig(
  configPath: string,
  defaultsOverride?: Partial<MachineConfig>,
  diskSpaceCheck?: DiskSpaceCheckOptions,
): MachineConfig {
  if (!existsSync(configPath)) {
    const initial = createDefaultMachineConfig(defaultsOverride);
    saveMachineConfig(configPath, initial, diskSpaceCheck);
    return initial;
  }

  const raw = JSON.parse(readFileSync(configPath, "utf8")) as unknown;
  return parseMachineConfig(raw);
}

export function applyRpcConfigPatch(
  configPath: string,
  current: MachineConfig,
  patch: Record<string, unknown>,
  diskSpaceCheck?: DiskSpaceCheckOptions,
): MachineConfig {
  for (const key of Object.keys(patch)) {
    if (PROTECTED_CONFIG_KEYS.has(key)) {
      throw new KotoTransportError(
        createKotoError(
          "forbidden",
          `Config field "${key}" is strictly read-only over RPC and can only be edited locally in config.json`,
          false,
          { field: key },
        ),
      );
    }
  }

  const allowedKeys = new Set(["name"]);
  for (const key of Object.keys(patch)) {
    if (!allowedKeys.has(key)) {
      throw new KotoTransportError(
        createKotoError("invalid_request", `Unknown or unsupported config field "${key}"`, false, {
          field: key,
        }),
      );
    }
  }

  const parsed = machineConfigUpdateParamsSchema.safeParse(patch);
  if (!parsed.success) {
    throw new KotoTransportError(createKotoError("invalid_request", parsed.error.message, false));
  }

  let nextName = current.name;
  if (parsed.data.name !== undefined) {
    const trimmed = parsed.data.name.trim();
    if (trimmed.length === 0) {
      throw new KotoTransportError(
        createKotoError("invalid_request", 'Config field "name" must be a non-empty string', false),
      );
    }
    nextName = trimmed;
  }

  const updated: MachineConfig = {
    ...current,
    name: nextName,
  };
  saveMachineConfig(configPath, updated, diskSpaceCheck);
  return updated;
}
