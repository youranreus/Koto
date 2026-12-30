import { existsSync, readFileSync } from "node:fs";
import { hostname } from "node:os";
import {
  type AuthorizationLevel,
  authorizationLevelSchema,
  HARNESS_IDS,
  type HarnessConfigPatch,
  type HarnessConfigRecord,
  type HarnessCustomModel,
  type HarnessId,
  harnessConfigPatchSchema,
  harnessConfigRecordSchema,
  type MachineConfigView,
  machineConfigUpdateParamsSchema,
  machineConfigViewSchema,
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
  "saveTerminalHistory",
  "clearTerminalHistory",
]);

const ALLOWED_TOP_LEVEL_RPC_PATCH_KEYS = new Set<string>(["name", "harnesses"]);
const ALLOWED_HARNESS_PATCH_KEYS = new Set<string>([
  "harnessId",
  "enabled",
  "displayName",
  "cliPath",
  "cliArgs",
  "homeDir",
  "env",
  "defaultModel",
  "defaultThinkingLevel",
  "hiddenModels",
  "customModels",
]);

const ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

export type MachineHarnessConfigs = Readonly<Record<HarnessId, HarnessConfigRecord>>;

export interface MachineConfig {
  readonly name: string;
  readonly localCeiling: AuthorizationLevel;
  readonly maxRuntimeMode: RuntimeMode;
  readonly mindMaxRuntimeMode: RuntimeMode;
  readonly saveTerminalHistory?: boolean;
  readonly allowRemoteTerminal: boolean;
  readonly loopbackPort: number;
  readonly drainTimeoutMs: number;
  readonly harnesses: MachineHarnessConfigs;
}

export function createDefaultHarnessConfigs(
  overrides?: Partial<Record<HarnessId, Partial<HarnessConfigRecord>>>,
): MachineHarnessConfigs {
  const result = {} as Record<HarnessId, HarnessConfigRecord>;
  for (const harnessId of HARNESS_IDS) {
    const raw = overrides?.[harnessId];
    const displayName = normalizeOptionalString(raw?.displayName);
    const cliPath = normalizeOptionalString(raw?.cliPath);
    const cliArgs = normalizeOptionalArgs(raw?.cliArgs);
    const homeDir = normalizeOptionalString(raw?.homeDir);
    const env = normalizeOptionalEnv(raw?.env);
    const defaultModel = normalizeOptionalString(raw?.defaultModel);
    const defaultThinkingLevel = normalizeOptionalString(raw?.defaultThinkingLevel);
    const hiddenModels = normalizeOptionalUniqueIds(raw?.hiddenModels);
    const customModels = normalizeOptionalCustomModels(raw?.customModels);
    result[harnessId] = harnessConfigRecordSchema.parse({
      harnessId,
      enabled: typeof raw?.enabled === "boolean" ? raw.enabled : true,
      ...(displayName !== undefined ? { displayName } : {}),
      ...(cliPath !== undefined ? { cliPath } : {}),
      ...(cliArgs !== undefined ? { cliArgs } : {}),
      ...(homeDir !== undefined ? { homeDir } : {}),
      ...(env !== undefined ? { env } : {}),
      ...(defaultModel !== undefined ? { defaultModel } : {}),
      ...(defaultThinkingLevel !== undefined ? { defaultThinkingLevel } : {}),
      ...(hiddenModels !== undefined ? { hiddenModels } : {}),
      ...(customModels !== undefined ? { customModels } : {}),
    });
  }
  return result;
}

function normalizeOptionalString(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function normalizeOptionalArgs(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const filtered = value
    .filter((entry): entry is string => typeof entry === "string")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  return filtered.length > 0 ? filtered : undefined;
}

function normalizeOptionalEnv(value: unknown): Record<string, string> | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const out: Record<string, string> = {};
  for (const [rawKey, rawVal] of Object.entries(value as Record<string, unknown>)) {
    const key = rawKey.trim();
    if (!ENV_KEY_PATTERN.test(key) || typeof rawVal !== "string") {
      continue;
    }
    out[key] = rawVal;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function normalizeOptionalUniqueIds(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") continue;
    const trimmed = entry.trim();
    if (trimmed.length === 0 || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out.length > 0 ? out : undefined;
}

function normalizeOptionalCustomModels(value: unknown): HarnessCustomModel[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const seen = new Set<string>();
  const out: HarnessCustomModel[] = [];
  for (const entry of value) {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) continue;
    const rec = entry as Record<string, unknown>;
    const id = normalizeOptionalString(rec.id);
    if (id === undefined || seen.has(id)) continue;
    seen.add(id);
    const name = normalizeOptionalString(rec.name);
    out.push({ id, ...(name !== undefined ? { name } : {}) });
  }
  return out.length > 0 ? out : undefined;
}

function parseHarnessConfigs(raw: unknown): MachineHarnessConfigs {
  const overrides: Partial<Record<HarnessId, Partial<HarnessConfigRecord>>> = {};

  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (item !== null && typeof item === "object" && !Array.isArray(item)) {
        const rec = item as Record<string, unknown>;
        if (
          typeof rec.harnessId === "string" &&
          (HARNESS_IDS as readonly string[]).includes(rec.harnessId)
        ) {
          overrides[rec.harnessId as HarnessId] = rec as Partial<HarnessConfigRecord>;
        }
      }
    }
  } else if (raw !== null && typeof raw === "object") {
    const map = raw as Record<string, unknown>;
    for (const harnessId of HARNESS_IDS) {
      const item = map[harnessId];
      if (item !== null && typeof item === "object" && !Array.isArray(item)) {
        overrides[harnessId] = {
          ...(item as Partial<HarnessConfigRecord>),
          harnessId,
        };
      }
    }
  }

  return createDefaultHarnessConfigs(overrides);
}

export function createDefaultMachineConfig(overrides?: Partial<MachineConfig>): MachineConfig {
  return {
    name: overrides?.name ?? (hostname() || "koto-machine"),
    localCeiling: overrides?.localCeiling ?? "auto-dispatch",
    maxRuntimeMode: overrides?.maxRuntimeMode ?? "full-access",
    mindMaxRuntimeMode: overrides?.mindMaxRuntimeMode ?? "full-access",
    saveTerminalHistory: overrides?.saveTerminalHistory ?? true,
    allowRemoteTerminal: overrides?.allowRemoteTerminal ?? false,
    loopbackPort: overrides?.loopbackPort ?? 0,
    drainTimeoutMs: overrides?.drainTimeoutMs ?? DEFAULT_DRAIN_TIMEOUT_MS,
    harnesses: createDefaultHarnessConfigs(overrides?.harnesses),
  };
}

export function toMachineConfigView(config: MachineConfig): MachineConfigView {
  return machineConfigViewSchema.parse({
    name: config.name,
    localCeiling: config.localCeiling,
    maxRuntimeMode: config.maxRuntimeMode,
    mindMaxRuntimeMode: config.mindMaxRuntimeMode,
    saveTerminalHistory: config.saveTerminalHistory ?? true,
    allowRemoteTerminal: config.allowRemoteTerminal,
    harnesses: HARNESS_IDS.map((id) => config.harnesses[id]),
  });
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
  const harnesses = parseHarnessConfigs(obj.harnesses);

  return {
    name,
    localCeiling,
    maxRuntimeMode,
    mindMaxRuntimeMode,
    allowRemoteTerminal,
    saveTerminalHistory: obj.saveTerminalHistory !== false,
    loopbackPort,
    drainTimeoutMs,
    harnesses,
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

function mergeHarnessConfigPatch(
  current: HarnessConfigRecord,
  patch: HarnessConfigPatch,
): HarnessConfigRecord {
  const nextEnabled = patch.enabled !== undefined ? patch.enabled : current.enabled;
  const nextDisplayName =
    patch.displayName !== undefined
      ? normalizeOptionalString(patch.displayName)
      : current.displayName;
  const nextCliPath =
    patch.cliPath !== undefined ? normalizeOptionalString(patch.cliPath) : current.cliPath;
  const nextCliArgs =
    patch.cliArgs !== undefined ? normalizeOptionalArgs(patch.cliArgs) : current.cliArgs;
  const nextHomeDir =
    patch.homeDir !== undefined ? normalizeOptionalString(patch.homeDir) : current.homeDir;
  const nextEnv = patch.env !== undefined ? normalizeOptionalEnv(patch.env) : current.env;
  const nextDefaultModel =
    patch.defaultModel !== undefined
      ? normalizeOptionalString(patch.defaultModel)
      : current.defaultModel;
  const nextDefaultThinkingLevel =
    patch.defaultThinkingLevel !== undefined
      ? normalizeOptionalString(patch.defaultThinkingLevel)
      : current.defaultThinkingLevel;
  const nextHiddenModels =
    patch.hiddenModels !== undefined
      ? normalizeOptionalUniqueIds(patch.hiddenModels)
      : current.hiddenModels;
  const nextCustomModels =
    patch.customModels !== undefined
      ? normalizeOptionalCustomModels(patch.customModels)
      : current.customModels;

  return harnessConfigRecordSchema.parse({
    harnessId: current.harnessId,
    enabled: nextEnabled,
    ...(nextDisplayName !== undefined ? { displayName: nextDisplayName } : {}),
    ...(nextCliPath !== undefined ? { cliPath: nextCliPath } : {}),
    ...(nextCliArgs !== undefined ? { cliArgs: nextCliArgs } : {}),
    ...(nextHomeDir !== undefined ? { homeDir: nextHomeDir } : {}),
    ...(nextEnv !== undefined ? { env: nextEnv } : {}),
    ...(nextDefaultModel !== undefined ? { defaultModel: nextDefaultModel } : {}),
    ...(nextDefaultThinkingLevel !== undefined
      ? { defaultThinkingLevel: nextDefaultThinkingLevel }
      : {}),
    ...(nextHiddenModels !== undefined ? { hiddenModels: nextHiddenModels } : {}),
    ...(nextCustomModels !== undefined ? { customModels: nextCustomModels } : {}),
  });
}

export function applyRpcConfigPatch(
  configPath: string,
  current: MachineConfig,
  patch: Record<string, unknown>,
  diskSpaceCheck?: DiskSpaceCheckOptions,
  allowLocalSecurityPatch = false,
): MachineConfig {
  for (const key of Object.keys(patch)) {
    if (!allowLocalSecurityPatch && PROTECTED_CONFIG_KEYS.has(key)) {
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

  for (const key of Object.keys(patch)) {
    if (
      !ALLOWED_TOP_LEVEL_RPC_PATCH_KEYS.has(key) &&
      !(allowLocalSecurityPatch && PROTECTED_CONFIG_KEYS.has(key))
    ) {
      throw new KotoTransportError(
        createKotoError("invalid_request", `Unknown or unsupported config field "${key}"`, false, {
          field: key,
        }),
      );
    }
  }

  if (patch.harnesses !== undefined) {
    if (!Array.isArray(patch.harnesses)) {
      throw new KotoTransportError(
        createKotoError("invalid_request", 'Config field "harnesses" must be an array', false, {
          field: "harnesses",
        }),
      );
    }
    for (const entry of patch.harnesses) {
      if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
        throw new KotoTransportError(
          createKotoError("invalid_request", "Each harness config patch must be an object", false),
        );
      }
      for (const nestedKey of Object.keys(entry as Record<string, unknown>)) {
        if (PROTECTED_CONFIG_KEYS.has(nestedKey)) {
          throw new KotoTransportError(
            createKotoError(
              "forbidden",
              `Config field "${nestedKey}" is strictly read-only over RPC and can only be edited locally in config.json`,
              false,
              { field: nestedKey },
            ),
          );
        }
        if (!ALLOWED_HARNESS_PATCH_KEYS.has(nestedKey)) {
          throw new KotoTransportError(
            createKotoError(
              "invalid_request",
              `Unknown or unsupported harness config field "${nestedKey}"`,
              false,
              { field: nestedKey },
            ),
          );
        }
      }
      const parsedEntry = harnessConfigPatchSchema.safeParse(entry);
      if (!parsedEntry.success) {
        throw new KotoTransportError(
          createKotoError("invalid_request", parsedEntry.error.message, false),
        );
      }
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

  const nextHarnesses: Record<HarnessId, HarnessConfigRecord> = {
    ...current.harnesses,
  };
  if (parsed.data.harnesses !== undefined) {
    for (const harnessPatch of parsed.data.harnesses) {
      nextHarnesses[harnessPatch.harnessId] = mergeHarnessConfigPatch(
        nextHarnesses[harnessPatch.harnessId],
        harnessPatch,
      );
    }
  }

  const updated: MachineConfig = {
    ...current,
    name: nextName,
    localCeiling: parsed.data.localCeiling ?? current.localCeiling,
    maxRuntimeMode: parsed.data.maxRuntimeMode ?? current.maxRuntimeMode,
    mindMaxRuntimeMode: parsed.data.mindMaxRuntimeMode ?? current.mindMaxRuntimeMode,
    saveTerminalHistory: parsed.data.saveTerminalHistory ?? current.saveTerminalHistory ?? true,
    allowRemoteTerminal: parsed.data.allowRemoteTerminal ?? current.allowRemoteTerminal,
    harnesses: nextHarnesses,
  };
  saveMachineConfig(configPath, updated, diskSpaceCheck);
  return updated;
}
