import { accessSync, constants, existsSync, readFileSync, statSync } from "node:fs";
import net from "node:net";
import { DatabaseSync } from "node:sqlite";
import {
  daemonDiscoveryInfoSchema,
  type HarnessCatalogEntry,
  harnessCatalogEntrySchema,
  harnessCatalogSnapshotSchema,
} from "@koto/protocol";
import { getFreeDiskBytes } from "./fs-atomic.ts";
import { loadHubCredentials, type MachineHubCredentials } from "./hub-credentials.ts";
import { MIN_HAPPY_EYEBALLS_TIMEOUT_MS, resolveProxyEnvSummary } from "./outbound-stability.ts";
import { type MachinePaths, MIN_FREE_DISK_BYTES, resolveMachinePaths } from "./paths.ts";
import { loadShellEnvCacheSync } from "./shell-env.ts";

export type MachineDoctorStatus = "pass" | "warn" | "fail";
export type MachineDoctorCheckId =
  | "directories"
  | "instance_lock"
  | "shell_env_cache"
  | "harnesses"
  | "hub_connectivity"
  | "outbound_stability";

export interface MachineDoctorCheckResult {
  readonly id: MachineDoctorCheckId;
  readonly status: MachineDoctorStatus;
  readonly summary: string;
  readonly details: Readonly<Record<string, unknown>>;
  readonly remediation?: string;
}

export interface MachineDoctorReport {
  readonly overallStatus: MachineDoctorStatus;
  readonly checkedAt: string;
  readonly baseDir: string;
  readonly checks: readonly MachineDoctorCheckResult[];
}

export interface RunMachineDoctorOptions {
  readonly baseDir?: string;
  readonly paths?: MachinePaths;
  readonly env?: NodeJS.ProcessEnv;
  readonly checkHub?: boolean;
  readonly hubProbeTimeoutMs?: number;
  readonly fetchFn?: typeof fetch;
}

const DEFAULT_HUB_PROBE_TIMEOUT_MS = 3_000;

function canAccess(targetPath: string, mode: number): boolean {
  try {
    accessSync(targetPath, mode);
    return true;
  } catch {
    return false;
  }
}

function formatOctalMode(mode: number): string {
  return `0${(mode & 0o777).toString(8)}`;
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

function checkDirectoriesAndPermissions(paths: MachinePaths): MachineDoctorCheckResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const inspected: Record<string, unknown> = {};

  const privateDirs: Array<[string, string]> = [
    ["userdataDir", paths.userdataDir],
    ["secretsDir", paths.secretsDir],
  ];

  for (const [label, dirPath] of privateDirs) {
    if (!existsSync(dirPath)) {
      warnings.push(`${label} ("${dirPath}") does not exist yet`);
      inspected[label] = { path: dirPath, exists: false };
      continue;
    }
    try {
      const st = statSync(dirPath);
      if (!st.isDirectory()) {
        errors.push(`${label} ("${dirPath}") is not a directory`);
        inspected[label] = { path: dirPath, isDirectory: false };
        continue;
      }
      const rw = canAccess(dirPath, constants.R_OK | constants.W_OK | constants.X_OK);
      const mode = st.mode & 0o777;
      inspected[label] = {
        path: dirPath,
        exists: true,
        readableWritable: rw,
        mode: formatOctalMode(mode),
      };
      if (!rw) {
        errors.push(`${label} ("${dirPath}") is not readable/writable`);
      } else if ((mode & 0o077) !== 0) {
        warnings.push(`${label} has broad permissions ${formatOctalMode(mode)} (expected 0700)`);
      }
    } catch (err) {
      errors.push(
        `Cannot stat ${label} ("${dirPath}"): ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  const secretFiles: Array<[string, string]> = [
    ["configJson", paths.configPath],
    ["machineId", paths.machineIdPath],
    ["hubCredentials", paths.hubCredentialsPath],
    ["cursorAuth", paths.cursorAuthPath],
  ];

  for (const [label, filePath] of secretFiles) {
    if (!existsSync(filePath)) {
      inspected[label] = { path: filePath, exists: false };
      continue;
    }
    try {
      const st = statSync(filePath);
      const mode = st.mode & 0o777;
      inspected[label] = {
        path: filePath,
        exists: true,
        mode: formatOctalMode(mode),
      };
      if ((mode & 0o077) !== 0) {
        errors.push(
          `${label} ("${filePath}") has insecure permissions ${formatOctalMode(mode)} (expected 0600)`,
        );
      }
    } catch (err) {
      errors.push(
        `Cannot stat ${label} ("${filePath}"): ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  let freeDiskBytes: number | null = null;
  const diskTarget = existsSync(paths.userdataDir)
    ? paths.userdataDir
    : existsSync(paths.rootDir)
      ? paths.rootDir
      : null;
  if (diskTarget !== null) {
    try {
      freeDiskBytes = getFreeDiskBytes(diskTarget);
      inspected.freeDiskBytes = freeDiskBytes;
      if (freeDiskBytes < MIN_FREE_DISK_BYTES) {
        errors.push(
          `Available disk space (${freeDiskBytes} bytes) is below 64 MiB safety threshold`,
        );
      }
    } catch {
      // Non-fatal if statfs unsupported
    }
  }

  if (errors.length > 0) {
    return {
      id: "directories",
      status: "fail",
      summary: `Directory/permission check failed: ${errors.join("; ")}`,
      details: inspected,
      remediation: `chmod 700 "${paths.userdataDir}" "${paths.secretsDir}" && chmod 600 "${paths.configPath}" "${paths.hubCredentialsPath}"`,
    };
  }

  if (warnings.length > 0) {
    return {
      id: "directories",
      status: "warn",
      summary: `Directory/permission warnings: ${warnings.join("; ")}`,
      details: inspected,
      remediation: `Start koto-machine or run chmod 700 "${paths.userdataDir}" "${paths.secretsDir}"`,
    };
  }

  return {
    id: "directories",
    status: "pass",
    summary: `Directories and secret files are hardened (0700/0600)${freeDiskBytes !== null ? `, freeDisk=${Math.round(freeDiskBytes / (1024 * 1024))}MiB` : ""}`,
    details: inspected,
  };
}

function checkInstanceLock(paths: MachinePaths): MachineDoctorCheckResult {
  const lockExists = existsSync(paths.daemonOwnerDbPath);
  const discoveryExists = existsSync(paths.daemonJsonPath);

  let lockHeld = false;
  let lockProbeError: string | null = null;
  let ownerRow: { owner_id: string; pid: number; started_at: string } | null = null;

  if (lockExists) {
    let db: DatabaseSync | null = null;
    try {
      db = new DatabaseSync(paths.daemonOwnerDbPath);
      db.exec("PRAGMA busy_timeout = 0;");
      try {
        db.exec("BEGIN IMMEDIATE;");
        try {
          const row = db
            .prepare("SELECT owner_id, pid, started_at FROM daemon_owner WHERE id = 1")
            .get() as { owner_id: string; pid: number; started_at: string } | undefined;
          ownerRow = row ?? null;
        } catch {
          // Table may not exist yet
        }
        db.exec("ROLLBACK;");
        lockHeld = false;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.toLowerCase().includes("locked") || msg.toLowerCase().includes("busy")) {
          lockHeld = true;
        } else {
          lockProbeError = msg;
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.toLowerCase().includes("locked") || msg.toLowerCase().includes("busy")) {
        lockHeld = true;
      } else {
        lockProbeError = msg;
      }
    } finally {
      try {
        db?.close();
      } catch {
        // ignore
      }
    }
  }

  let discoveryPid: number | null = null;
  let discoveryPort: number | null = null;
  let discoveryValid = false;
  if (discoveryExists) {
    try {
      const parsed = daemonDiscoveryInfoSchema.parse(
        JSON.parse(readFileSync(paths.daemonJsonPath, "utf8")) as unknown,
      );
      discoveryPid = parsed.pid;
      discoveryPort = parsed.port;
      discoveryValid = true;
    } catch {
      discoveryValid = false;
    }
  }

  const details = {
    lockDbPath: paths.daemonOwnerDbPath,
    lockDbExists: lockExists,
    lockHeld,
    daemonJsonPath: paths.daemonJsonPath,
    daemonJsonExists: discoveryExists,
    daemonJsonValid: discoveryValid,
    discoveryPid,
    discoveryPort,
    lastRecordedOwnerPid: ownerRow?.pid ?? null,
    ...(lockProbeError !== null ? { lockProbeError } : {}),
  };

  if (lockProbeError !== null) {
    return {
      id: "instance_lock",
      status: "fail",
      summary: `Failed to inspect single-instance lock: ${lockProbeError}`,
      details,
    };
  }

  if (lockHeld) {
    return {
      id: "instance_lock",
      status: "pass",
      summary: `Single-instance lock is actively held by running koto-machine daemon${discoveryPid !== null ? ` (pid=${discoveryPid}, port=${discoveryPort})` : ""}`,
      details,
    };
  }

  if (
    discoveryExists &&
    (!discoveryValid || (discoveryPid !== null && !isProcessAlive(discoveryPid)))
  ) {
    return {
      id: "instance_lock",
      status: "warn",
      summary: `Lock is free, but stale daemon.json remains at "${paths.daemonJsonPath}"`,
      details,
      remediation: "Restart koto-machine to refresh daemon.json",
    };
  }

  return {
    id: "instance_lock",
    status: "pass",
    summary: lockExists
      ? "Single-instance lock file is healthy and currently unlocked (daemon stopped)"
      : "Single-instance lock is not initialized yet (daemon has not started)",
    details,
  };
}

function checkShellEnvCache(paths: MachinePaths): MachineDoctorCheckResult {
  if (!existsSync(paths.shellEnvCachePath)) {
    return {
      id: "shell_env_cache",
      status: "warn",
      summary: `Login shell environment cache "${paths.shellEnvCachePath}" is not populated yet`,
      details: { cachePath: paths.shellEnvCachePath, exists: false },
      remediation: "Start koto-machine once to populate shell-env-cache.json",
    };
  }

  const cached = loadShellEnvCacheSync(paths.shellEnvCachePath);
  if (cached === null) {
    return {
      id: "shell_env_cache",
      status: "fail",
      summary: `Shell environment cache "${paths.shellEnvCachePath}" is unreadable or malformed`,
      details: { cachePath: paths.shellEnvCachePath, exists: true, valid: false },
      remediation: "Remove corrupt shell-env-cache.json and restart koto-machine",
    };
  }

  const st = statSync(paths.shellEnvCachePath);
  const mode = st.mode & 0o777;
  const envKeys = Object.keys(cached.env);
  const hasPath = typeof cached.env.PATH === "string" && cached.env.PATH.length > 0;
  const details = {
    cachePath: paths.shellEnvCachePath,
    mode: formatOctalMode(mode),
    shell: cached.shell,
    capturedAt: cached.capturedAt,
    keyCount: envKeys.length,
    hasPath,
  };

  if ((mode & 0o077) !== 0) {
    return {
      id: "shell_env_cache",
      status: "warn",
      summary: `Shell environment cache has broad permissions ${formatOctalMode(mode)} (expected 0600)`,
      details,
      remediation: `chmod 600 "${paths.shellEnvCachePath}"`,
    };
  }

  if (!hasPath) {
    return {
      id: "shell_env_cache",
      status: "warn",
      summary: "Shell environment cache is missing PATH entry",
      details,
    };
  }

  return {
    id: "shell_env_cache",
    status: "pass",
    summary: `Shell environment cache is valid (${envKeys.length} keys captured from ${cached.shell})`,
    details,
  };
}

function checkHarnesses(paths: MachinePaths): MachineDoctorCheckResult {
  if (!existsSync(paths.harnessCatalogCachePath)) {
    return {
      id: "harnesses",
      status: "warn",
      summary: "Harness catalog cache has not been probed yet",
      details: {
        catalogCachePath: paths.harnessCatalogCachePath,
        exists: false,
      },
      remediation: "Start koto-machine or run harness catalog refresh to probe installed Harnesses",
    };
  }

  try {
    const raw = JSON.parse(readFileSync(paths.harnessCatalogCachePath, "utf8")) as unknown;
    let entries: HarnessCatalogEntry[];
    let updatedAt: string | null = null;

    if (raw !== null && typeof raw === "object" && !Array.isArray(raw)) {
      const obj = raw as Record<string, unknown>;
      if (Array.isArray(obj.harnesses)) {
        const snapshot = harnessCatalogSnapshotSchema.parse(raw);
        entries = snapshot.harnesses;
        updatedAt = snapshot.updatedAt;
      } else if (
        obj.entries !== null &&
        typeof obj.entries === "object" &&
        !Array.isArray(obj.entries)
      ) {
        entries = Object.values(obj.entries as Record<string, unknown>).map((item) =>
          harnessCatalogEntrySchema.parse(item),
        );
        updatedAt = typeof obj.updatedAt === "string" ? obj.updatedAt : null;
      } else {
        throw new Error("Unrecognized harness catalog cache format");
      }
    } else {
      throw new Error("Harness catalog cache must be a JSON object");
    }

    const readyHarnesses = entries
      .filter((entry) => entry.enabled && entry.status === "ready")
      .map((entry) => entry.harnessId);
    const enabledCount = entries.filter((entry) => entry.enabled).length;
    const statuses = Object.fromEntries(
      entries.map((entry) => [
        entry.harnessId,
        {
          enabled: entry.enabled,
          status: entry.status,
          resolvedCliPath: entry.resolvedCliPath ?? null,
        },
      ]),
    );

    const details = {
      catalogCachePath: paths.harnessCatalogCachePath,
      updatedAt,
      enabledCount,
      readyHarnesses,
      harnesses: statuses,
    };

    if (readyHarnesses.length === 0) {
      return {
        id: "harnesses",
        status: "warn",
        summary: `No enabled Harness is currently ready (${enabledCount} enabled in catalog)`,
        details,
        remediation:
          "Install/authenticate at least one Harness (agy, codex, claude, or Grok Build)",
      };
    }

    return {
      id: "harnesses",
      status: "pass",
      summary: `${readyHarnesses.length} Harness(es) ready: ${readyHarnesses.join(", ")}`,
      details,
    };
  } catch (err) {
    return {
      id: "harnesses",
      status: "fail",
      summary: `Harness catalog cache is malformed: ${err instanceof Error ? err.message : String(err)}`,
      details: { catalogCachePath: paths.harnessCatalogCachePath },
    };
  }
}

async function checkHubConnectivity(
  paths: MachinePaths,
  options: RunMachineDoctorOptions,
): Promise<MachineDoctorCheckResult> {
  if (!existsSync(paths.hubCredentialsPath)) {
    return {
      id: "hub_connectivity",
      status: "warn",
      summary: "Machine is not paired with a Hub yet (standalone local loopback mode)",
      details: {
        enrolled: false,
        credentialsPath: paths.hubCredentialsPath,
      },
      remediation: "Run `koto-machine enroll <koto://enroll?...>` to pair with your Hub",
    };
  }

  let creds: MachineHubCredentials;
  try {
    const loaded = loadHubCredentials(paths.hubCredentialsPath);
    if (loaded === null) {
      return {
        id: "hub_connectivity",
        status: "warn",
        summary: "Hub credentials file is missing",
        details: { enrolled: false, credentialsPath: paths.hubCredentialsPath },
      };
    }
    creds = loaded;
  } catch (err) {
    return {
      id: "hub_connectivity",
      status: "fail",
      summary: `Hub credentials file is corrupted: ${err instanceof Error ? err.message : String(err)}`,
      details: { enrolled: true, credentialsPath: paths.hubCredentialsPath, valid: false },
      remediation: "Re-enroll using `koto-machine enroll <uri> --force`",
    };
  }

  const baseDetails: Record<string, unknown> = {
    enrolled: true,
    hubId: creds.hubId,
    hubUrl: creds.hubUrl,
    wsUrl: creds.wsUrl,
    deviceId: creds.deviceId,
    enrolledAt: creds.enrolledAt,
  };

  if (options.checkHub === false) {
    return {
      id: "hub_connectivity",
      status: "pass",
      summary: `Enrolled with Hub ${creds.hubUrl} (live connectivity probe skipped)`,
      details: { ...baseDetails, probed: false },
    };
  }

  const healthUrl = new URL("/healthz", `${creds.hubUrl.replace(/\/+$/, "")}/`).toString();
  const fetchImpl = options.fetchFn ?? globalThis.fetch;
  const timeoutMs = options.hubProbeTimeoutMs ?? DEFAULT_HUB_PROBE_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref();

  const startedAt = Date.now();
  try {
    const res = await fetchImpl(healthUrl, {
      method: "GET",
      signal: controller.signal,
    });
    const latencyMs = Date.now() - startedAt;
    const body = (await res.text()).trim();

    if (res.ok && body === "ok") {
      return {
        id: "hub_connectivity",
        status: "pass",
        summary: `Hub ${creds.hubUrl} is reachable (/healthz=ok, ${latencyMs}ms)`,
        details: { ...baseDetails, probed: true, httpStatus: res.status, health: body, latencyMs },
      };
    }

    return {
      id: "hub_connectivity",
      status: "warn",
      summary: `Hub ${creds.hubUrl} responded with status ${res.status} (${body || "empty"})`,
      details: { ...baseDetails, probed: true, httpStatus: res.status, health: body, latencyMs },
      remediation: "Run `koto-hub doctor` on the Hub host to inspect Hub health",
    };
  } catch (err) {
    return {
      id: "hub_connectivity",
      status: "fail",
      summary: `Cannot reach Hub at ${healthUrl}: ${err instanceof Error ? err.message : String(err)}`,
      details: { ...baseDetails, probed: true, healthUrl, reachable: false },
      remediation: "Verify Hub is running, DNS/TLS is reachable, and proxy env vars are configured",
    };
  } finally {
    clearTimeout(timer);
  }
}

function checkOutboundStability(env: NodeJS.ProcessEnv): MachineDoctorCheckResult {
  const happyTimeout =
    typeof net.getDefaultAutoSelectFamilyAttemptTimeout === "function"
      ? net.getDefaultAutoSelectFamilyAttemptTimeout()
      : null;
  const proxySummary = resolveProxyEnvSummary(env);
  const compliant = happyTimeout === null || happyTimeout >= MIN_HAPPY_EYEBALLS_TIMEOUT_MS;

  const details = {
    nodeVersion: process.version,
    platform: process.platform,
    happyEyeballsTimeoutMs: happyTimeout,
    happyEyeballsCompliant: compliant,
    proxyEnvConfigured: proxySummary.configured,
    proxyEnvKeys: proxySummary.keys,
  };

  if (!compliant) {
    return {
      id: "outbound_stability",
      status: "warn",
      summary: `Happy Eyeballs timeout is ${happyTimeout}ms (< ${MIN_HAPPY_EYEBALLS_TIMEOUT_MS}ms); patches will raise it on daemon startup`,
      details,
    };
  }

  return {
    id: "outbound_stability",
    status: "pass",
    summary: `Outbound stability baseline ready (Node ${process.version}, Happy Eyeballs=${happyTimeout ?? "n/a"}ms${proxySummary.configured ? `, proxy env=${proxySummary.keys.join(",")}` : ""})`,
    details,
  };
}

export async function runMachineDoctor(
  options: RunMachineDoctorOptions = {},
): Promise<MachineDoctorReport> {
  const env = options.env ?? process.env;
  const paths = options.paths ?? resolveMachinePaths(options.baseDir ?? env.KOTO_HOME);

  const checks: MachineDoctorCheckResult[] = [
    checkDirectoriesAndPermissions(paths),
    checkInstanceLock(paths),
    checkShellEnvCache(paths),
    checkHarnesses(paths),
    await checkHubConnectivity(paths, options),
    checkOutboundStability(env),
  ];

  let overallStatus: MachineDoctorStatus = "pass";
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
    baseDir: paths.rootDir,
    checks,
  };
}

export function formatMachineDoctorReport(report: MachineDoctorReport): string {
  const lines: string[] = [
    `koto-machine doctor (${report.overallStatus.toUpperCase()}) @ ${report.checkedAt}`,
    `  baseDir: ${report.baseDir}`,
  ];
  for (const check of report.checks) {
    lines.push(`  [${check.status.toUpperCase()}] ${check.id}: ${check.summary}`);
    if (check.remediation !== undefined) {
      lines.push(`         remediation: ${check.remediation}`);
    }
  }
  return `${lines.join("\n")}\n`;
}
