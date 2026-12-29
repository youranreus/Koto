import type { HelloFrame } from "@koto/protocol";
import { createHelloFrame } from "@koto/transport";

export function createHubHandshake(capabilities: readonly string[] = []): HelloFrame {
  return createHelloFrame("hub", capabilities);
}

export {
  APNS_PRODUCTION_ENDPOINT,
  APNS_SANDBOX_ENDPOINT,
  ApnsHttp2Client,
  type ApnsHttp2ClientOptions,
  type ApnsSendRequest,
  type ApnsSendResult,
  DEFAULT_APNS_REQUEST_TIMEOUT_MS,
  resolveApnsEndpoint,
} from "./apns/client.ts";
export { buildApnsCollapseId } from "./apns/collapse-id.ts";
export {
  ApnsJwtProvider,
  type ApnsJwtProviderOptions,
  parseApnsPrivateKey,
} from "./apns/jwt.ts";
export {
  ApnsPushService,
  type ApnsPushServiceOptions,
  type ApnsWithdrawApprovalInput,
} from "./apns/service.ts";
export {
  createTarBuffer,
  createTarZstBuffer,
  normalizeAndValidateArchivePath,
  type ParseTarOptions,
  parseTarBuffer,
  parseTarZstBuffer,
  type TarEntry,
  type TarEntryInput,
} from "./archive-tar-zst.ts";
export {
  DEFAULT_HUB_ATTACHMENT_CLEANUP_INTERVAL_MS,
  HubAttachmentManager,
  type HubAttachmentManagerOptions,
  type HubRetentionSweepResult,
} from "./attachment-manager.ts";
export {
  HUB_BACKUP_FORMAT,
  HUB_BACKUP_SCHEMA_VERSION,
  type HubBackupManifest,
  type HubBackupManifestFile,
  type HubBackupOptions,
  type HubBackupResult,
  type HubRestoreOptions,
  type HubRestoreResult,
  runHubBackup,
  runHubRestore,
} from "./backup-restore.ts";
export { type HubCliIo, runHubCli } from "./cli.ts";
export {
  DEFAULT_APNS_ENVIRONMENT,
  DEFAULT_APNS_KEY_PATH,
  DEFAULT_HUB_DATA_DIR,
  DEFAULT_HUB_HOST,
  DEFAULT_HUB_PORT,
  DEFAULT_HUB_VERSION,
  type HubApnsConfigInput,
  type HubConfigInput,
  type ResolvedHubApnsConfig,
  type ResolvedHubConfig,
  resolveApnsConfig,
  resolveHubConfig,
} from "./config.ts";
export {
  HUB_MCP_READ_ONLY_TOOL_NAMES,
  HUB_MCP_TOOL_DESCRIPTORS,
  type HubMcpReadOnlyToolName,
  HubMcpServer,
  type HubMcpServerOptions,
  MCP_DEFAULT_PROTOCOL_VERSION,
  MCP_MAX_ACTIVE_SESSIONS,
  MCP_SESSION_TTL_MS,
  type McpJsonRpcResponse,
} from "./context/mcp-server.ts";
export {
  type CanonicalizedPinTarget,
  canonicalizeMindPinInput,
  type ResolvedContextBundle,
  resolveMindContextReferences,
} from "./context/reference-resolver.ts";
export {
  buildHubSituationSnapshot,
  type HubSituationSnapshot,
  type SituationCodingSessionSummary,
  type SituationMachineSummary,
  type SituationTaskSummary,
} from "./context/situation.ts";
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
  type ActiveSituationSessionsResult,
  type ConsumeEnrollCodeInput,
  type ConsumeEnrollCodeOutcome,
  type CreateHubAttachmentInput,
  HUB_CLIENT_ACTION_TTL_MS,
  HUB_DB_SCHEMA_VERSION,
  type HubEventRecord,
  HubStore,
  type HubStoreOptions,
  type IndexedRuntimeRequestRecord,
  type IssuedEnrollCode,
  type IssueEnrollCodeInput,
  type RemoveMindSessionPinTarget,
  type StoredHubAttachmentRecord,
} from "./store.ts";
export {
  HUB_WRITER_LOCK_FILENAME,
  HubWriterLock,
  HubWriterLockBusyError,
  resolveHubWriterLockPath,
} from "./writer-lock.ts";
