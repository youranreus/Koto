import type { HelloFrame } from "@koto/protocol";
import { createHelloFrame } from "@koto/transport";

export function createHubHandshake(capabilities: readonly string[] = []): HelloFrame {
  return createHelloFrame("hub", capabilities);
}

export {
  DEFAULT_HUB_ATTACHMENT_CLEANUP_INTERVAL_MS,
  HubAttachmentManager,
  type HubAttachmentManagerOptions,
  type HubRetentionSweepResult,
} from "./attachment-manager.ts";
export { type HubCliIo, runHubCli } from "./cli.ts";
export {
  DEFAULT_HUB_DATA_DIR,
  DEFAULT_HUB_HOST,
  DEFAULT_HUB_PORT,
  DEFAULT_HUB_VERSION,
  type HubConfigInput,
  type ResolvedHubConfig,
  resolveHubConfig,
} from "./config.ts";
export {
  HUB_DAEMON_CAPABILITIES,
  HubDaemon,
  type HubDaemonOptions,
  type HubListenResult,
  type HubShutdownResult,
} from "./daemon.ts";
export {
  type DoctorCheckId,
  type DoctorCheckResult,
  type DoctorCheckStatus,
  formatHubDoctorReport,
  type HubDoctorReport,
  runHubDoctor,
} from "./doctor.ts";
export {
  type ConnectedMachineHandle,
  FORBIDDEN_REMOTE_RPC_METHODS,
  isForbiddenRemoteRpcMethod,
  isProxiableMachineRpcMethod,
  isPtyRpcMethod,
  isWorktreeProxyMethod,
  MachineProxyRouter,
  type MachineProxyRouterOptions,
  PROXIABLE_MACHINE_RPC_METHODS,
} from "./machine-proxy.ts";
export {
  DEFAULT_ENROLL_CIRCUIT_OPEN_MS,
  DEFAULT_ENROLL_FAILURE_THRESHOLD,
  DEFAULT_ENROLL_FAILURE_WINDOW_MS,
  DEFAULT_ENROLL_MAX_REQUESTS_PER_WINDOW,
  DEFAULT_ENROLL_WINDOW_MS,
  EnrollRateLimiter,
  type EnrollRateLimiterOptions,
  type IpCidrRule,
  isIpTrusted,
  normalizeIpAddress,
  type ParsedTrustedProxies,
  parseTrustedProxies,
  parseTrustedProxyRule,
  type RateLimitDecision,
  type ResolvedRequestOrigin,
  resolveRequestOrigin,
} from "./network-security.ts";
export { encodeQrMatrix, type QrMatrix, renderQrTerminal } from "./qr.ts";
export {
  type ConsumeEnrollCodeInput,
  type ConsumeEnrollCodeOutcome,
  type CreateHubAttachmentInput,
  HUB_CLIENT_ACTION_TTL_MS,
  HUB_DB_SCHEMA_VERSION,
  type HubEventRecord,
  HubStore,
  type HubStoreOptions,
  type IssuedEnrollCode,
  type IssueEnrollCodeInput,
  type StoredHubAttachmentRecord,
} from "./store.ts";
