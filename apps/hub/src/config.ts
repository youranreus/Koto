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

export interface HubConfigInput {
  readonly dataDir?: string;
  readonly dbPath?: string;
  readonly attachmentsDir?: string;
  readonly host?: string;
  readonly port?: number;
  readonly publicUrl?: string;
  readonly trustedProxies?: string | readonly string[];
  readonly drainTimeoutMs?: number;
  readonly version?: string;
  readonly rateLimit?: EnrollRateLimiterOptions;
}

export interface ResolvedHubConfig {
  readonly dataDir: string;
  readonly dbPath: string;
  readonly attachmentsDir: string;
  readonly host: string;
  readonly port: number;
  readonly publicUrl?: string;
  readonly trustedProxyRaw: string;
  readonly trustedProxies: readonly IpCidrRule[];
  readonly invalidTrustedProxies: readonly string[];
  readonly drainTimeoutMs: number;
  readonly version: string;
  readonly rateLimit?: EnrollRateLimiterOptions;
}

export function resolveHubConfig(
  input?: HubConfigInput,
  env: NodeJS.ProcessEnv = process.env,
): ResolvedHubConfig {
  const dataDir = input?.dataDir ?? env.KOTO_HUB_DATA_DIR ?? DEFAULT_HUB_DATA_DIR;
  const dbPath = input?.dbPath ?? env.KOTO_HUB_DB_PATH ?? join(dataDir, "hub.db");
  const attachmentsDir =
    input?.attachmentsDir ?? env.KOTO_HUB_ATTACHMENTS_DIR ?? join(dataDir, "attachments");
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

  return {
    dataDir,
    dbPath,
    attachmentsDir,
    host,
    port,
    ...(publicUrl !== undefined ? { publicUrl } : {}),
    trustedProxyRaw: rawTrustedProxies,
    trustedProxies: parsedProxies.valid,
    invalidTrustedProxies: parsedProxies.invalid,
    drainTimeoutMs,
    version,
    ...(input?.rateLimit !== undefined ? { rateLimit: input.rateLimit } : {}),
  };
}
