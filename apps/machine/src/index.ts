import type { HelloFrame } from "@koto/protocol";
import { createHelloFrame } from "@koto/transport";

export function createMachineHandshake(capabilities: readonly string[] = []): HelloFrame {
  return createHelloFrame("machine", capabilities);
}

export {
  applyRpcConfigPatch,
  createDefaultMachineConfig,
  DEFAULT_DRAIN_TIMEOUT_MS,
  loadOrCreateMachineConfig,
  type MachineConfig,
  PROTECTED_CONFIG_KEYS,
  saveMachineConfig,
} from "./config.ts";
export {
  MACHINE_DAEMON_CAPABILITIES,
  MachineDaemon,
  type MachineDaemonOptions,
  type ShutdownResult,
} from "./daemon.ts";
export {
  assertSufficientDiskSpace,
  createDiskSpaceGuard,
  DEFAULT_DISK_CHECK_CACHE_TTL_MS,
  type DiskSpaceCheckOptions,
  ensureExclusiveSecretFile,
  getFreeDiskBytes,
  MachineExitError,
  type MachineExitReason,
  type WriteFileAtomicOptions,
  writeFileAtomic,
} from "./fs-atomic.ts";
export {
  DEFAULT_LOCK_WATCHDOG_INTERVAL_MS,
  SingleInstanceLock,
  type SingleInstanceLockOptions,
} from "./instance-lock.ts";
export {
  ensureMachineDirectories,
  KOTO_EXIT_CODE_LOCK_OR_CONFIG,
  type MachinePaths,
  MIN_FREE_DISK_BYTES,
  resolveMachinePaths,
} from "./paths.ts";
export {
  type DeriveGitProjectMetadataOptions,
  deriveGitProjectMetadata,
  type GitProjectMetadata,
  normalizeGitRemoteUrl,
} from "./repo-identity.ts";
export {
  buildShellCaptureCommand,
  CAPTURED_ENV_KEYS,
  captureLoginShellEnv,
  filterCapturedEnv,
  type LoginShellCapturer,
  loadShellEnvCacheSync,
  parseMarkerDelimitedEnv,
  parseServiceEnvFile,
  type ShellEnvCachePayload,
  ShellEnvManager,
  type ShellEnvManagerOptions,
  STRIPPED_STALE_ENV_KEYS,
  saveShellEnvCache,
} from "./shell-env.ts";
export {
  CLIENT_ACTION_TTL_MS,
  MACHINE_DB_SCHEMA_VERSION,
  MachineStore,
  type MachineStoreOptions,
  type RegisterProjectInput,
  type RegisterProjectOutcome,
  type RemoveProjectOutcome,
} from "./store.ts";
