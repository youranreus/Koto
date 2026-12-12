import { join } from "node:path";
import { HUB_DRAIN_TIMEOUT_MS } from "@koto/protocol";
import {
  type EnrollRateLimiterOptions,
  type IpCidrRule,
  parseTrustedProxies,
} from "./network-security.ts";

export const DEFAULT_HUB_DATA_DIR = "/data/hub";
export const DEFAULT_HUB_HOST = "127.0.0.1";
export const DEFAULT_HUB_PORT = 8787;
export const DEFAULT_HUB_VERSION = "0.1.0";
export const DEFAULT_HERMES_BIN = "hermes";
export const DEFAULT_HERMES_HOME = "/data/hermes";
export const DEFAULT_HERMES_MANAGED_DIR = "/opt/koto/hermes-managed";
export const DEFAULT_HERMES_GATEWAY_SOCKET_PATH = "/run/koto/gateway.sock";

export interface HubConfigInput {
  readonly dataDir?: string;
  readonly dbPath?: string;
  readonly attachmentsDir?: string;
  readonly auditDir?: string;
  readonly host?: string;
  readonly port?: number;
  readonly publicUrl?: string;
  readonly trustedProxies?: string | readonly string[];
  readonly drainTimeoutMs?: number;
  readonly version?: string;
  readonly rateLimit?: EnrollRateLimiterOptions;
  readonly hermesEnabled?: boolean;
  readonly hermesBin?: string;
  readonly hermesEnsureArgs?: readonly string[];
  readonly hermesHome?: string;
  readonly hermesManagedDir?: string;
  readonly hermesManagedPluginsDir?: string;
  readonly hermesGatewaySocketPath?: string;
  readonly hermesEnsureTimeoutMs?: number;
  readonly hermesStopGraceMs?: number;
  readonly hermesRestartInitialBackoffMs?: number;
  readonly hermesRestartMaxBackoffMs?: number;
  readonly hermesMaxRestartsInWindow?: number;
  readonly hermesEnv?: Readonly<Record<string, string | undefined>>;
}

export interface ResolvedHubConfig {
  readonly dataDir: string;
  readonly dbPath: string;
  readonly attachmentsDir: string;
  readonly auditDir: string;
  readonly host: string;
  readonly port: number;
  readonly publicUrl?: string;
  readonly trustedProxyRaw: string;
  readonly trustedProxies: readonly IpCidrRule[];
  readonly invalidTrustedProxies: readonly string[];
  readonly drainTimeoutMs: number;
  readonly version: string;
  readonly rateLimit?: EnrollRateLimiterOptions;
  readonly hermesEnabled: boolean;
  readonly hermesBin: string;
  readonly hermesEnsureArgs?: readonly string[];
  readonly hermesHome: string;
  readonly hermesManagedDir: string;
  readonly hermesManagedPluginsDir?: string;
  readonly hermesGatewaySocketPath: string;
  readonly hermesEnsureTimeoutMs?: number;
  readonly hermesStopGraceMs?: number;
  readonly hermesRestartInitialBackoffMs?: number;
  readonly hermesRestartMaxBackoffMs?: number;
  readonly hermesMaxRestartsInWindow?: number;
  readonly hermesEnv?: Readonly<Record<string, string | undefined>>;
}

export function resolveHubConfig(
  input?: HubConfigInput,
  env: NodeJS.ProcessEnv = process.env,
): ResolvedHubConfig {
  const dataDir = input?.dataDir ?? env.KOTO_HUB_DATA_DIR ?? DEFAULT_HUB_DATA_DIR;
  const dbPath = input?.dbPath ?? env.KOTO_HUB_DB_PATH ?? join(dataDir, "hub.db");
  const attachmentsDir =
    input?.attachmentsDir ?? env.KOTO_HUB_ATTACHMENTS_DIR ?? join(dataDir, "attachments");
  const auditDir = input?.auditDir ?? env.KOTO_HUB_AUDIT_DIR ?? join(dataDir, "audit");
  const host = input?.host ?? env.KOTO_HUB_HOST ?? DEFAULT_HUB_HOST;

  const envPortRaw = env.KOTO_HUB_PORT;
  const envPort = envPortRaw !== undefined ? Number.parseInt(envPortRaw, 10) : undefined;
  const port =
    input?.port ??
    (envPort !== undefined && Number.isInteger(envPort) && envPort >= 0
      ? envPort
      : DEFAULT_HUB_PORT);

  const rawPublicUrl = input?.publicUrl ?? env.KOTO_PUBLIC_URL;
  const publicUrl =
    rawPublicUrl !== undefined && rawPublicUrl.trim().length > 0
      ? rawPublicUrl.trim().replace(/\/+$/, "")
      : undefined;

  const rawTrustedProxies =
    input?.trustedProxies !== undefined
      ? typeof input.trustedProxies === "string"
        ? input.trustedProxies
        : input.trustedProxies.join(",")
      : (env.KOTO_TRUSTED_PROXIES ?? "");
  const parsedProxies = parseTrustedProxies(rawTrustedProxies);

  const envDrainRaw = env.KOTO_HUB_DRAIN_TIMEOUT_MS;
  const envDrain = envDrainRaw !== undefined ? Number.parseInt(envDrainRaw, 10) : undefined;
  const drainTimeoutMs =
    input?.drainTimeoutMs ??
    (envDrain !== undefined && Number.isInteger(envDrain) && envDrain > 0
      ? envDrain
      : HUB_DRAIN_TIMEOUT_MS);

  const version = input?.version ?? env.KOTO_HUB_VERSION ?? DEFAULT_HUB_VERSION;

  const envHermesEnabledRaw = env.KOTO_HERMES_ENABLED?.trim().toLowerCase();
  const hermesEnabled =
    input?.hermesEnabled ?? (envHermesEnabledRaw === "1" || envHermesEnabledRaw === "true");
  const hermesBin = input?.hermesBin ?? env.KOTO_HERMES_BIN ?? DEFAULT_HERMES_BIN;
  const hermesHome =
    input?.hermesHome ?? env.HERMES_HOME ?? env.KOTO_HERMES_HOME ?? DEFAULT_HERMES_HOME;
  const hermesManagedDir =
    input?.hermesManagedDir ??
    env.HERMES_MANAGED_DIR ??
    env.KOTO_HERMES_MANAGED_DIR ??
    DEFAULT_HERMES_MANAGED_DIR;
  const rawManagedPluginsDir =
    input?.hermesManagedPluginsDir ?? env.KOTO_HERMES_PLUGINS_DIR ?? env.HERMES_MANAGED_PLUGINS_DIR;
  const hermesManagedPluginsDir =
    rawManagedPluginsDir !== undefined && rawManagedPluginsDir.trim().length > 0
      ? rawManagedPluginsDir.trim()
      : undefined;
  const hermesGatewaySocketPath =
    input?.hermesGatewaySocketPath ??
    env.KOTO_HERMES_GATEWAY_SOCK ??
    env.HERMES_GATEWAY_SOCK ??
    DEFAULT_HERMES_GATEWAY_SOCKET_PATH;

  return {
    dataDir,
    dbPath,
    attachmentsDir,
    auditDir,
    host,
    port,
    ...(publicUrl !== undefined ? { publicUrl } : {}),
    trustedProxyRaw: rawTrustedProxies,
    trustedProxies: parsedProxies.valid,
    invalidTrustedProxies: parsedProxies.invalid,
    drainTimeoutMs,
    version,
    ...(input?.rateLimit !== undefined ? { rateLimit: input.rateLimit } : {}),
    hermesEnabled,
    hermesBin,
    ...(input?.hermesEnsureArgs !== undefined ? { hermesEnsureArgs: input.hermesEnsureArgs } : {}),
    hermesHome,
    hermesManagedDir,
    ...(hermesManagedPluginsDir !== undefined ? { hermesManagedPluginsDir } : {}),
    hermesGatewaySocketPath,
    ...(input?.hermesEnsureTimeoutMs !== undefined
      ? { hermesEnsureTimeoutMs: input.hermesEnsureTimeoutMs }
      : {}),
    ...(input?.hermesStopGraceMs !== undefined
      ? { hermesStopGraceMs: input.hermesStopGraceMs }
      : {}),
    ...(input?.hermesRestartInitialBackoffMs !== undefined
      ? { hermesRestartInitialBackoffMs: input.hermesRestartInitialBackoffMs }
      : {}),
    ...(input?.hermesRestartMaxBackoffMs !== undefined
      ? { hermesRestartMaxBackoffMs: input.hermesRestartMaxBackoffMs }
      : {}),
    ...(input?.hermesMaxRestartsInWindow !== undefined
      ? { hermesMaxRestartsInWindow: input.hermesMaxRestartsInWindow }
      : {}),
    ...(input?.hermesEnv !== undefined ? { hermesEnv: input.hermesEnv } : {}),
  };
}
