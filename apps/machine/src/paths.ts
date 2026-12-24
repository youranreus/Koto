import { chmodSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

export const KOTO_EXIT_CODE_LOCK_OR_CONFIG = 78 as const;
export const MIN_FREE_DISK_BYTES = 64 * 1024 * 1024; // 64 MiB per ADR-0009

export interface MachinePaths {
  readonly rootDir: string;
  readonly binDir: string;
  readonly runtimeDir: string;
  readonly worktreesDir: string;
  readonly cachesDir: string;
  readonly tmpAttachmentsDir: string;
  readonly logsDir: string;
  readonly serviceEnvPath: string;
  readonly userdataDir: string;
  readonly configPath: string;
  readonly secretsDir: string;
  readonly machineIdPath: string;
  readonly hubCredentialsPath: string;
  readonly cursorAuthPath: string;
  readonly daemonJsonPath: string;
  readonly daemonOwnerDbPath: string;
  readonly machineDbPath: string;
  readonly shellEnvCachePath: string;
  readonly harnessCatalogCachePath: string;
  readonly auditDir: string;
  readonly panicLockPath: string;
}

export function resolveMachinePaths(baseDir?: string): MachinePaths {
  const rootDir = resolve(baseDir ?? process.env.KOTO_HOME ?? join(homedir(), ".koto"));
  const userdataDir = join(rootDir, "userdata");
  const secretsDir = join(userdataDir, "secrets");

  return {
    rootDir,
    binDir: join(rootDir, "bin"),
    runtimeDir: join(rootDir, "runtime"),
    worktreesDir: join(rootDir, "worktrees"),
    cachesDir: join(rootDir, "caches"),
    tmpAttachmentsDir: join(rootDir, "tmp", "attachments"),
    logsDir: join(rootDir, "logs"),
    serviceEnvPath: join(rootDir, "service.env"),
    userdataDir,
    configPath: join(userdataDir, "config.json"),
    secretsDir,
    machineIdPath: join(secretsDir, "machine-id"),
    hubCredentialsPath: join(secretsDir, "hub-credentials.json"),
    cursorAuthPath: join(secretsDir, "cursor-auth.json"),
    daemonJsonPath: join(userdataDir, "daemon.json"),
    daemonOwnerDbPath: join(userdataDir, "daemon-owner.sqlite"),
    machineDbPath: join(userdataDir, "machine.db"),
    shellEnvCachePath: join(userdataDir, "shell-env-cache.json"),
    harnessCatalogCachePath: join(userdataDir, "harness-catalog-cache.json"),
    auditDir: join(userdataDir, "audit"),
    panicLockPath: join(userdataDir, "panic.lock"),
  };
}

export function ensureMachineDirectories(paths: MachinePaths): void {
  const publicDirs = [
    paths.rootDir,
    paths.binDir,
    paths.runtimeDir,
    paths.worktreesDir,
    paths.cachesDir,
    paths.logsDir,
  ];

  for (const dir of publicDirs) {
    mkdirSync(dir, { recursive: true, mode: 0o755 });
  }

  const privateDirs = [
    paths.userdataDir,
    paths.secretsDir,
    paths.auditDir,
    paths.tmpAttachmentsDir,
  ];
  for (const dir of privateDirs) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    // Always enforce 0700 on every startup per ADR-0009
    chmodSync(dir, 0o700);
  }
}
