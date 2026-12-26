import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  APNS_JWT_REFRESH_INTERVAL_MS,
  type ApnsEnvironment,
  apnsEnvironmentSchema,
  HUB_DRAIN_TIMEOUT_MS,
} from "@koto/protocol";
import { DEFAULT_APNS_REQUEST_TIMEOUT_MS } from "./apns/client.ts";
import { parseApnsPrivateKey } from "./apns/jwt.ts";
import {
  type EnrollRateLimiterOptions,
  type IpCidrRule,
  parseTrustedProxies,
} from "./network-security.ts";

export const DEFAULT_HUB_DATA_DIR = "/data/hub";
export const DEFAULT_HUB_HOST = "127.0.0.1";
export const DEFAULT_HUB_PORT = 8787;
export const DEFAULT_HUB_VERSION: string = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
).version;
export const DEFAULT_HERMES_BIN = "hermes";
export const DEFAULT_HERMES_HOME = "/data/hermes";
export const DEFAULT_HERMES_MANAGED_DIR = "/opt/koto/hermes-managed";
export const DEFAULT_HERMES_GATEWAY_SOCKET_PATH = "/run/koto/gateway.sock";
export const DEFAULT_APNS_KEY_PATH = "/run/secrets/apns.p8";
export const DEFAULT_APNS_ENVIRONMENT: ApnsEnvironment = "production";

export interface HubApnsConfigInput {
  readonly enabled?: boolean;
  readonly teamId?: string;
  readonly keyId?: string;
  readonly bundleId?: string;
  readonly environment?: ApnsEnvironment;
  readonly privateKeyPath?: string;
  readonly privateKeyBase64?: string;
  readonly privateKeyPem?: string;
  readonly endpoint?: string;
  readonly ca?: string | Buffer;
  readonly rejectUnauthorized?: boolean;
  readonly jwtRefreshIntervalMs?: number;
  readonly requestTimeoutMs?: number;
}

export type ApnsDisabledReason =
  | "explicitly_disabled"
  | "invalid_apns_environment"
  | "incomplete_apns_config"
  | "unreadable_apns_private_key"
  | "missing_apns_private_key"
  | "invalid_apns_private_key";

export interface ResolvedHubApnsConfig {
  readonly enabled: boolean;
  readonly configured: boolean;
  readonly disabledReason?: ApnsDisabledReason;
  readonly teamId?: string;
  readonly keyId?: string;
  readonly bundleId?: string;
  readonly environment: ApnsEnvironment;
  readonly privateKeyPath?: string;
  readonly privateKeyPem?: string;
  readonly endpoint?: string;
  readonly ca?: string | Buffer;
  readonly rejectUnauthorized: boolean;
  readonly jwtRefreshIntervalMs: number;
  readonly requestTimeoutMs: number;
}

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
  readonly apns?: HubApnsConfigInput;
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
  readonly apns: ResolvedHubApnsConfig;
}

function readTrimmedString(value: string | undefined): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function resolveApnsConfig(
  input: HubApnsConfigInput | undefined,
  env: NodeJS.ProcessEnv = process.env,
): ResolvedHubApnsConfig {
  const jwtRefreshIntervalMs = input?.jwtRefreshIntervalMs ?? APNS_JWT_REFRESH_INTERVAL_MS;
  const requestTimeoutMs = input?.requestTimeoutMs ?? DEFAULT_APNS_REQUEST_TIMEOUT_MS;
  const rejectUnauthorized = input?.rejectUnauthorized ?? true;
  const baseTransport = {
    ...(input?.endpoint !== undefined ? { endpoint: input.endpoint } : {}),
    ...(input?.ca !== undefined ? { ca: input.ca } : {}),
    rejectUnauthorized,
    jwtRefreshIntervalMs,
    requestTimeoutMs,
  };

  const disabledApnsConfig = (
    disabledReason?: ApnsDisabledReason,
    extra?: {
      readonly configured?: boolean;
      readonly teamId?: string | undefined;
      readonly keyId?: string | undefined;
      readonly bundleId?: string | undefined;
      readonly environment?: ApnsEnvironment;
      readonly privateKeyPath?: string | undefined;
    },
  ): ResolvedHubApnsConfig => ({
    enabled: false,
    configured: extra?.configured ?? false,
    ...(disabledReason !== undefined ? { disabledReason } : {}),
    ...(extra?.teamId !== undefined ? { teamId: extra.teamId } : {}),
    ...(extra?.keyId !== undefined ? { keyId: extra.keyId } : {}),
    ...(extra?.bundleId !== undefined ? { bundleId: extra.bundleId } : {}),
    environment: extra?.environment ?? DEFAULT_APNS_ENVIRONMENT,
    ...(extra?.privateKeyPath !== undefined ? { privateKeyPath: extra.privateKeyPath } : {}),
    ...baseTransport,
  });

  if (input?.enabled === false) {
    return disabledApnsConfig("explicitly_disabled");
  }

  const teamId = readTrimmedString(input?.teamId ?? env.KOTO_APNS_TEAM_ID);
  const keyId = readTrimmedString(input?.keyId ?? env.KOTO_APNS_KEY_ID);
  const bundleId = readTrimmedString(input?.bundleId ?? env.KOTO_APNS_BUNDLE_ID);
  const rawEnvironment = readTrimmedString(input?.environment ?? env.KOTO_APNS_ENVIRONMENT);
  const rawKeyBase64 = readTrimmedString(
    input?.privateKeyBase64 ?? env.KOTO_APNS_PRIVATE_KEY_BASE64 ?? env.KOTO_APNS_KEY_BASE64,
  );
  const rawKeyPath = readTrimmedString(
    input?.privateKeyPath ?? env.KOTO_APNS_PRIVATE_KEY_PATH ?? env.KOTO_APNS_KEY_PATH,
  );
  const directPem = readTrimmedString(input?.privateKeyPem);

  const anyConfigured =
    teamId !== undefined ||
    keyId !== undefined ||
    bundleId !== undefined ||
    rawKeyBase64 !== undefined ||
    rawKeyPath !== undefined ||
    directPem !== undefined;

  if (!anyConfigured) {
    return disabledApnsConfig();
  }

  let environment: ApnsEnvironment = DEFAULT_APNS_ENVIRONMENT;
  if (rawEnvironment !== undefined) {
    const parsedEnv = apnsEnvironmentSchema.safeParse(rawEnvironment.toLowerCase());
    if (!parsedEnv.success) {
      return disabledApnsConfig("invalid_apns_environment", {
        configured: true,
        teamId,
        keyId,
        bundleId,
        privateKeyPath: rawKeyPath,
      });
    }
    environment = parsedEnv.data;
  }

  if (teamId === undefined || keyId === undefined || bundleId === undefined) {
    return disabledApnsConfig("incomplete_apns_config", {
      configured: true,
      teamId,
      keyId,
      bundleId,
      environment,
      privateKeyPath: rawKeyPath,
    });
  }

  let privateKeyPem: string | undefined;
  let resolvedKeyPath: string | undefined = rawKeyPath;

  if (directPem !== undefined) {
    privateKeyPem = directPem;
  } else if (rawKeyBase64 !== undefined) {
    try {
      privateKeyPem = Buffer.from(rawKeyBase64, "base64").toString("utf8");
    } catch {
      return disabledApnsConfig("invalid_apns_private_key", {
        configured: true,
        teamId,
        keyId,
        bundleId,
        environment,
      });
    }
  } else {
    const candidatePath = rawKeyPath ?? DEFAULT_APNS_KEY_PATH;
    if (existsSync(candidatePath)) {
      try {
        privateKeyPem = readFileSync(candidatePath, "utf8");
        resolvedKeyPath = candidatePath;
      } catch {
        return disabledApnsConfig("unreadable_apns_private_key", {
          configured: true,
          teamId,
          keyId,
          bundleId,
          environment,
          privateKeyPath: candidatePath,
        });
      }
    }
  }

  if (privateKeyPem === undefined || privateKeyPem.trim().length === 0) {
    return disabledApnsConfig("missing_apns_private_key", {
      configured: true,
      teamId,
      keyId,
      bundleId,
      environment,
      privateKeyPath: resolvedKeyPath,
    });
  }

  try {
    parseApnsPrivateKey(privateKeyPem);
  } catch {
    return disabledApnsConfig("invalid_apns_private_key", {
      configured: true,
      teamId,
      keyId,
      bundleId,
      environment,
      privateKeyPath: resolvedKeyPath,
    });
  }

  return {
    enabled: true,
    configured: true,
    teamId,
    keyId,
    bundleId,
    environment,
    ...(resolvedKeyPath !== undefined ? { privateKeyPath: resolvedKeyPath } : {}),
    privateKeyPem,
    ...baseTransport,
  };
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
    apns: resolveApnsConfig(input?.apns, env),
  };
}
