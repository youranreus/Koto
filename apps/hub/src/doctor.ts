import { accessSync, constants, existsSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type HubConfigInput, type ResolvedHubConfig, resolveHubConfig } from "./config.ts";
import { HUB_DB_SCHEMA_VERSION } from "./store.ts";

export type DoctorCheckStatus = "pass" | "warn" | "fail";
export type DoctorCheckId = "data_dir" | "sqlite" | "config" | "reverse_proxy";

export interface DoctorCheckResult {
  readonly id: DoctorCheckId;
  readonly status: DoctorCheckStatus;
  readonly summary: string;
  readonly details: Readonly<Record<string, unknown>>;
  readonly remediation?: string;
}

export interface HubDoctorReport {
  readonly overallStatus: DoctorCheckStatus;
  readonly checkedAt: string;
  readonly checks: readonly DoctorCheckResult[];
}

const FORBIDDEN_STATIC_ADMIN_ENV_KEYS = [
  "HUB_ADMIN_TOKEN",
  "KOTO_ADMIN_TOKEN",
  "KOTO_ADMIN_PASSWORD",
  "KOTO_HUB_ADMIN_PASSWORD",
] as const;

function checkDataDirectory(config: ResolvedHubConfig): DoctorCheckResult {
  const dir = config.dataDir;
  if (!existsSync(dir)) {
    const parent = dirname(dir);
    const parentWritable = existsSync(parent) && canAccess(parent, constants.W_OK | constants.X_OK);
    return {
      id: "data_dir",
      status: parentWritable ? "warn" : "fail",
      summary: parentWritable
        ? `Data directory "${dir}" does not exist yet (will be created on start)`
        : `Data directory "${dir}" does not exist and parent directory is not writable`,
      details: {
        dataDir: dir,
        exists: false,
        parentWritable,
      },
      remediation: `mkdir -p "${dir}" && chmod 700 "${dir}"`,
    };
  }

  let stat: ReturnType<typeof statSync>;
  try {
    stat = statSync(dir);
  } catch (err) {
    return {
      id: "data_dir",
      status: "fail",
      summary: `Cannot stat data directory "${dir}"`,
      details: { dataDir: dir, error: err instanceof Error ? err.message : String(err) },
    };
  }

  if (!stat.isDirectory()) {
    return {
      id: "data_dir",
      status: "fail",
      summary: `Data path "${dir}" is not a directory`,
      details: { dataDir: dir, isDirectory: false },
    };
  }

  const readableWritable = canAccess(dir, constants.R_OK | constants.W_OK | constants.X_OK);
  if (!readableWritable) {
    return {
      id: "data_dir",
      status: "fail",
      summary: `Data directory "${dir}" is not readable/writable by current user`,
      details: { dataDir: dir, readableWritable: false },
      remediation: `Ensure ownership and run: chmod 700 "${dir}"`,
    };
  }

  const mode = stat.mode & 0o777;
  const modeOctal = `0${mode.toString(8)}`;
  const hasGroupOrWorldAccess = (mode & 0o077) !== 0;

  if (hasGroupOrWorldAccess) {
    return {
      id: "data_dir",
      status: "warn",
      summary: `Data directory "${dir}" has overly broad permissions (${modeOctal}); expected 0700`,
      details: { dataDir: dir, mode: modeOctal, recommendedMode: "0700" },
      remediation: `chmod 700 "${dir}"`,
    };
  }

  return {
    id: "data_dir",
    status: "pass",
    summary: `Data directory "${dir}" is readable, writable, and hardened (${modeOctal})`,
    details: { dataDir: dir, mode: modeOctal },
  };
}

function checkSqliteHealth(config: ResolvedHubConfig): DoctorCheckResult {
  const dbPath = config.dbPath;
  if (!existsSync(dbPath)) {
    const dbDir = dirname(dbPath);
    const canCreate = existsSync(dbDir) && canAccess(dbDir, constants.W_OK | constants.X_OK);
    return {
      id: "sqlite",
      status: canCreate ? "warn" : "fail",
      summary: canCreate
        ? `SQLite database "${dbPath}" is not initialized yet`
        : `SQLite database "${dbPath}" is missing and directory "${dbDir}" is not writable`,
      details: { dbPath, exists: false, canCreate },
      remediation:
        "Run `koto-hub serve` or `koto-hub enroll issue --role client` to initialize hub.db",
    };
  }

  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const integrityRow = db.prepare("PRAGMA integrity_check").get() as
      | { integrity_check: string }
      | undefined;
    const journalRow = db.prepare("PRAGMA journal_mode").get() as
      | { journal_mode: string }
      | undefined;
    const versionRow = db.prepare("PRAGMA user_version").get() as
      | { user_version: number }
      | undefined;

    const integrityOk = integrityRow?.integrity_check === "ok";
    const journalMode = (journalRow?.journal_mode ?? "unknown").toLowerCase();
    const schemaVersion = versionRow?.user_version ?? 0;

    if (!integrityOk) {
      return {
        id: "sqlite",
        status: "fail",
        summary: `SQLite integrity check failed for "${dbPath}"`,
        details: {
          dbPath,
          integrityCheck: integrityRow?.integrity_check ?? "unknown",
          journalMode,
          schemaVersion,
        },
        remediation: "Restore from the latest verified backup or `.pre-vX.Y.Z.bak` snapshot",
      };
    }

    let epochId: string | null = null;
    let latestHubSeq: number | null = null;
    try {
      const epochRow = db.prepare("SELECT value FROM hub_meta WHERE key = 'epoch_id'").get() as
        | { value: string }
        | undefined;
      const seqRow = db.prepare("SELECT value FROM hub_meta WHERE key = 'latest_hub_seq'").get() as
        | { value: string }
        | undefined;
      epochId = epochRow?.value ?? null;
      latestHubSeq = seqRow !== undefined ? Number.parseInt(seqRow.value, 10) : null;
    } catch {
      // Schema may be pre-migration
    }

    const warnings: string[] = [];
    if (journalMode !== "wal") {
      warnings.push(`journal_mode=${journalMode} (expected wal)`);
    }
    if (schemaVersion < HUB_DB_SCHEMA_VERSION) {
      warnings.push(
        `schema_version=${schemaVersion} < current ${HUB_DB_SCHEMA_VERSION} (migration pending)`,
      );
    }
    if (epochId === null || epochId.length === 0) {
      warnings.push("epochId not initialized");
    }

    if (warnings.length > 0) {
      return {
        id: "sqlite",
        status: "warn",
        summary: `SQLite "${dbPath}" passed integrity check with warnings: ${warnings.join("; ")}`,
        details: {
          dbPath,
          integrityOk: true,
          journalMode,
          schemaVersion,
          expectedSchemaVersion: HUB_DB_SCHEMA_VERSION,
          hasEpochId: epochId !== null && epochId.length > 0,
          latestHubSeq,
        },
      };
    }

    return {
      id: "sqlite",
      status: "pass",
      summary: `SQLite "${dbPath}" is healthy (WAL, schema v${schemaVersion}, hubSeq=${latestHubSeq ?? 0})`,
      details: {
        dbPath,
        integrityOk: true,
        journalMode,
        schemaVersion,
        hasEpochId: true,
        latestHubSeq: latestHubSeq ?? 0,
      },
    };
  } catch (err) {
    return {
      id: "sqlite",
      status: "fail",
      summary: `Failed to open or verify SQLite database "${dbPath}"`,
      details: {
        dbPath,
        error: err instanceof Error ? err.message : String(err),
      },
      remediation: "Inspect file permissions or restore hub.db from backup",
    };
  } finally {
    try {
      db?.close();
    } catch {
      // ignore
    }
  }
}

function checkConfigBaseline(config: ResolvedHubConfig, env: NodeJS.ProcessEnv): DoctorCheckResult {
  const warnings: string[] = [];
  const errors: string[] = [];

  if (!Number.isInteger(config.port) || config.port < 0 || config.port > 65535) {
    errors.push(`Invalid port: ${config.port}`);
  }

  let publicUrlParsed: URL | null = null;
  if (config.publicUrl === undefined) {
    warnings.push("KOTO_PUBLIC_URL is not configured");
  } else {
    try {
      publicUrlParsed = new URL(config.publicUrl);
      if (publicUrlParsed.protocol !== "https:") {
        warnings.push(`KOTO_PUBLIC_URL uses "${publicUrlParsed.protocol}" instead of https:`);
      }
    } catch {
      errors.push(`KOTO_PUBLIC_URL is not a valid URL: "${config.publicUrl}"`);
    }
  }

  if (config.host === "0.0.0.0" || config.host === "::") {
    warnings.push(
      `Binding "${config.host}" exposes plaintext HTTP/WS beyond loopback; prefer 127.0.0.1 behind a TLS reverse proxy`,
    );
  }

  const forbiddenEnvPresent = FORBIDDEN_STATIC_ADMIN_ENV_KEYS.filter(
    (key) => typeof env[key] === "string" && env[key].trim().length > 0,
  );
  if (forbiddenEnvPresent.length > 0) {
    warnings.push(
      `Static admin password env var(s) detected (${forbiddenEnvPresent.join(", ")}); ADR-0009 forbids public static admin passwords`,
    );
  }

  if (config.apns.configured && !config.apns.enabled) {
    warnings.push(
      `APNs push is partially or invalidly configured (${config.apns.disabledReason ?? "disabled"}); push notifications will be gracefully disabled`,
    );
  }

  const details = {
    host: config.host,
    port: config.port,
    publicUrl: config.publicUrl ?? null,
    drainTimeoutMs: config.drainTimeoutMs,
    staticAdminEnvDetected: forbiddenEnvPresent,
    apnsEnabled: config.apns.enabled,
    apnsConfigured: config.apns.configured,
    apnsEnvironment: config.apns.environment,
    ...(config.apns.disabledReason !== undefined
      ? { apnsDisabledReason: config.apns.disabledReason }
      : {}),
  };

  if (errors.length > 0) {
    return {
      id: "config",
      status: "fail",
      summary: `Configuration invalid: ${errors.join("; ")}`,
      details,
    };
  }

  if (warnings.length > 0) {
    return {
      id: "config",
      status: "warn",
      summary: `Configuration warnings: ${warnings.join("; ")}`,
      details,
      remediation:
        "Set KOTO_PUBLIC_URL=https://<domain>, bind 127.0.0.1 behind Caddy/Nginx, and unset any static admin password env vars",
    };
  }

  return {
    id: "config",
    status: "pass",
    summary: `Configuration adheres to ADR-0009 baseline (host=${config.host}, port=${config.port}, https publicUrl)`,
    details,
  };
}

function checkReverseProxyBaseline(config: ResolvedHubConfig): DoctorCheckResult {
  const details = {
    trustedProxies: config.trustedProxies.map((rule) => rule.raw),
    invalidTrustedProxies: config.invalidTrustedProxies,
    requiredProxyBaseline: {
      maxBodySize: "12MiB",
      proxyBuffering: false,
      readWriteTimeoutSeconds: 300,
      perMessageDeflate: false,
    },
  };

  if (config.invalidTrustedProxies.length > 0) {
    return {
      id: "reverse_proxy",
      status: "fail",
      summary: `Invalid KOTO_TRUSTED_PROXIES entries: ${config.invalidTrustedProxies.join(", ")}`,
      details,
      remediation:
        "Provide comma-separated valid IPs or CIDRs in KOTO_TRUSTED_PROXIES (e.g. 127.0.0.1,::1,172.16.0.0/12)",
    };
  }

  const hasWildcard = config.trustedProxies.some((rule) => rule.prefixLength === 0);
  if (hasWildcard) {
    return {
      id: "reverse_proxy",
      status: "warn",
      summary:
        "KOTO_TRUSTED_PROXIES contains a /0 wildcard, allowing any client to spoof X-Forwarded-For",
      details,
      remediation:
        "Restrict KOTO_TRUSTED_PROXIES strictly to your reverse proxy loopback or container subnet",
    };
  }

  if (config.trustedProxies.length === 0) {
    return {
      id: "reverse_proxy",
      status: "warn",
      summary:
        "KOTO_TRUSTED_PROXIES is empty (X-Forwarded-For / X-Forwarded-Proto headers will be ignored)",
      details,
      remediation:
        "If running behind Caddy/Nginx, set KOTO_TRUSTED_PROXIES to the proxy IP/CIDR (e.g. 127.0.0.1,::1)",
    };
  }

  return {
    id: "reverse_proxy",
    status: "pass",
    summary: `Reverse proxy trust allowlist validated (${config.trustedProxies.length} rule(s))`,
    details,
  };
}

function canAccess(path: string, mode: number): boolean {
  try {
    accessSync(path, mode);
    return true;
  } catch {
    return false;
  }
}

export function runHubDoctor(
  input?: HubConfigInput,
  env: NodeJS.ProcessEnv = process.env,
): HubDoctorReport {
  const config = resolveHubConfig(input, env);
  const checks: DoctorCheckResult[] = [
    checkDataDirectory(config),
    checkSqliteHealth(config),
    checkConfigBaseline(config, env),
    checkReverseProxyBaseline(config),
  ];

  let overallStatus: DoctorCheckStatus = "pass";
  for (const check of checks) {
    if (check.status === "fail") {
      overallStatus = "fail";
      break;
    }
    if (check.status === "warn") {
      overallStatus = "warn";
    }
  }

  return {
    overallStatus,
    checkedAt: new Date().toISOString(),
    checks,
  };
}

export function formatHubDoctorReport(report: HubDoctorReport): string {
  const lines: string[] = [
    `koto-hub doctor (${report.overallStatus.toUpperCase()}) @ ${report.checkedAt}`,
  ];
  for (const check of report.checks) {
    lines.push(`  [${check.status.toUpperCase()}] ${check.id}: ${check.summary}`);
    if (check.remediation !== undefined) {
      lines.push(`         remediation: ${check.remediation}`);
    }
  }
  return `${lines.join("\n")}\n`;
}
