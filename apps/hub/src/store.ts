import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  APNS_LIVE_ACTIVITY_MAX_ROWS,
  type ApnsActivityAggregateState,
  type ApnsActivityPhase,
  type ApnsActivityRow,
  type ApnsDeviceRegistration,
  type ApnsEnvironment,
  type ApnsNotificationPreferences,
  type ApprovalKind,
  type AttachmentKind,
  type AttachmentMetadata,
  type AttachmentSource,
  apnsActivityAggregateStateSchema,
  apnsActivityPhaseSchema,
  apnsActivityRowKindSchema,
  apnsActivityRowSchema,
  apnsDeviceRegistrationSchema,
  apnsEnvironmentSchema,
  apnsNotificationPreferencesSchema,
  attachmentMetadataSchema,
  type CodingSession,
  codingSessionSchema,
  DEFAULT_APNS_NOTIFICATION_PREFERENCES,
  type DeviceStatus,
  type DispatchProposal,
  type DispatchProposalListParams,
  type DispatchProposalListResult,
  type DispatchProposalStatus,
  dispatchProposalListResultSchema,
  dispatchProposalSchema,
  type EnrollRole,
  type EventFrame,
  eventFrameSchema,
  formatKotoUri,
  HUB_ENROLL_CODE_MAX_TTL_SECONDS,
  HUB_ENROLL_CODE_TTL_SECONDS,
  type HubDeviceSummary,
  type HubDirectorySnapshot,
  type HubEventType,
  type HubMachineSyncBatchParams,
  type HubMachineSyncBatchResult,
  type HubMachineSyncHelloParams,
  type HubMachineSyncHelloResult,
  type HubMachinesListParams,
  type HubMachinesListResult,
  type HubProjectsListParams,
  type HubProjectsListResult,
  type HubRepoGroup,
  type HubSearchHit,
  type HubSearchParams,
  type HubSearchResult,
  type HubSessionDiffSummaryParams,
  type HubSessionDiffSummaryRecord,
  type HubSessionDiffSummaryResult,
  type HubSessionsListParams,
  type HubSessionsListResult,
  type HubSessionTranscriptParams,
  type HubSessionTranscriptResult,
  type HubState,
  type HubTranscriptEntry,
  hubDeviceSummarySchema,
  hubDirectorySnapshotSchema,
  hubMachineSyncBatchResultSchema,
  hubMachineSyncHelloResultSchema,
  hubMachinesListResultSchema,
  hubProjectsListResultSchema,
  hubSearchResultSchema,
  hubSessionDiffSummaryRecordSchema,
  hubSessionDiffSummaryResultSchema,
  hubSessionsListResultSchema,
  hubSessionTranscriptResultSchema,
  type JsonObject,
  type MachineState,
  type MachineStatus,
  MIND_MAX_PINS_PER_SESSION,
  type MindContextReferenceKind,
  type MindMessage,
  type MindPinnedFocusItem,
  type MindTaskLink,
  machineStateSchema,
  mindPinnedFocusItemSchema,
  mindTaskLinkSchema,
  type PanicLockState,
  type Project,
  panicLockStateSchema,
  projectSchema,
  type RuntimeRequest,
  runtimeRequestSchema,
  sessionDiffUpdatedPayloadSchema,
  sessionTurnEndedPayloadSchema,
} from "@koto/protocol";
import {
  ConnectionHistory,
  createKotoError,
  EVENTS_CHANNEL,
  GLOBAL_EVENT_RETENTION_MAX_AGE_MS,
  GLOBAL_EVENT_RETENTION_MAX_COUNT,
  KotoTransportError,
  parseLogicalChannel,
} from "@koto/transport";
import { HtmlSnapshots } from "@koto/transport/html-snapshots";
import {
  ACTIVITY_RUNNING_TTL_MS,
  ACTIVITY_TERMINAL_TTL_MS,
  ACTIVITY_WAITING_TTL_MS,
  activityPhaseStatusLabel,
  buildApprovalDeepLink,
  buildSessionDeepLink,
  compareActivityRows,
  formatDispatchProposalActivityTitle,
  isActiveActivityPhase,
  isManualStopReason,
  isSubagentPayload,
} from "./apns/activity-state.ts";
import { MindRelay } from "./mind-binding.ts";

export const HUB_DB_SCHEMA_VERSION = 16;
export const HUB_CLIENT_ACTION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours per ADR-0008

const SCRYPT_KEYLEN = 32;
const SCRYPT_PARAMS = { N: 16_384, r: 8, p: 1 } as const;
const CREDENTIAL_PATTERN = /^koto_([cm])_([0-9a-f]{16})_([A-Za-z0-9_-]{32,})$/;

export interface HubStoreOptions {
  readonly onDeviceRevoked?: (deviceId: string) => void;
  readonly dbPath: string;
  readonly appVersion?: string;
  readonly retentionMaxCount?: number;
  readonly retentionMaxAgeMs?: number;
  readonly clientActionTtlMs?: number;
  readonly activityTerminalTtlMs?: number;
}

export interface IssueEnrollCodeInput {
  readonly role: EnrollRole;
  readonly issuedBy: "cli" | `client:${string}`;
  readonly label?: string;
  readonly ttlSeconds?: number;
  readonly nowMs?: number;
}

export interface IssuedEnrollCode {
  readonly codeId: string;
  readonly code: string;
  readonly role: EnrollRole;
  readonly label?: string;
  readonly ttlSeconds: number;
  readonly createdAt: string;
  readonly expiresAt: string;
}

export interface ConsumeEnrollCodeInput {
  readonly code: string;
  readonly role: EnrollRole;
  readonly deviceName: string;
  readonly deviceId?: string;
  readonly platform?: string;
  readonly arch?: string;
  readonly nowMs?: number;
}

export interface ConsumeEnrollCodeOutcome {
  readonly device: HubDeviceSummary;
  readonly credential: string;
  readonly event: EventFrame;
}

export interface HubEventRecord {
  readonly frame: EventFrame;
  readonly machineId?: string;
}

export interface StoredHubAttachmentRecord {
  readonly metadata: AttachmentMetadata;
  readonly storagePath: string | null;
  readonly uploadedByDeviceId: string | null;
  readonly createdAtMs: number;
  readonly expiresAtMs: number;
  readonly lastAccessedAtMs: number;
}

export interface CreateHubAttachmentInput {
  readonly attachmentId?: string;
  readonly filename: string;
  readonly mimeType: string;
  readonly kind: AttachmentKind;
  readonly source?: AttachmentSource;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly storagePath: string;
  readonly textPreview?: string;
  readonly uploadedByDeviceId?: string;
  readonly createdAtMs: number;
  readonly expiresAtMs: number;
  readonly forceRestore?: boolean;
}

export interface ActiveSituationSessionsResult {
  readonly active: readonly CodingSession[];
  readonly attention: readonly CodingSession[];
  readonly pendingApproval: readonly CodingSession[];
  readonly totalActiveCount: number;
  readonly totalAttentionCount: number;
  readonly totalPendingApprovalCount: number;
  readonly activeSessionCountByMachine: ReadonlyMap<string, number>;
}

export interface RemoveMindSessionPinTarget {
  readonly uri: string;
  readonly kind?: MindContextReferenceKind;
  readonly machineId?: string;
  readonly projectId?: string;
  readonly sessionId?: string;
  readonly taskId?: string;
}

interface MindSessionPinRow {
  uri: string;
  kind: string;
  label: string | null;
  machine_id: string | null;
  project_id: string | null;
  session_id: string | null;
  task_id: string | null;
  pinned_at: string;
}

interface HubAttachmentRow {
  attachment_id: string;
  filename: string;
  mime_type: string;
  kind: string;
  source: string | null;
  size_bytes: number;
  sha256: string;
  storage_path: string | null;
  status: string;
  text_preview: string | null;
  uploaded_by_device_id: string | null;
  created_at: string;
  expires_at: string;
  expired_at: string | null;
  last_accessed_at: string;
  created_at_ms: number;
  expires_at_ms: number;
  last_accessed_at_ms: number;
}

interface HubEventRow {
  seq: number;
  epoch_id: string;
  event: string;
  machine_id: string | null;
  payload_json: string;
  client_action_id: string | null;
  timestamp: string;
}

interface ClientActionRow {
  method: string;
  result_json: string;
  created_at_ms: number;
}

interface EnrollCodeRow {
  code_id: string;
  code_hash: string;
  role: string;
  issued_by: string;
  label: string | null;
  created_at: string;
  expires_at: string;
  expires_at_ms: number;
  consumed_at: string | null;
  consumed_by_device_id: string | null;
}

interface DeviceRow {
  device_id: string;
  role: string;
  name: string;
  platform: string | null;
  arch: string | null;
  token_id: string;
  credential_hash: string;
  status: string;
  created_at: string;
  last_seen_at: string | null;
  revoked_at: string | null;
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function generateDeviceCredential(role: EnrollRole): {
  readonly tokenId: string;
  readonly credential: string;
} {
  const tokenId = randomBytes(8).toString("hex");
  const secret = randomBytes(32).toString("base64url");
  const prefix = role === "client" ? "c" : "m";
  return {
    tokenId,
    credential: `koto_${prefix}_${tokenId}_${secret}`,
  };
}

function hashDeviceCredential(credential: string): string {
  const salt = randomBytes(16);
  const derived = scryptSync(credential, salt, SCRYPT_KEYLEN, SCRYPT_PARAMS);
  return `scrypt$${salt.toString("hex")}$${derived.toString("hex")}`;
}

function verifyDeviceCredentialHash(credential: string, storedHash: string): boolean {
  const parts = storedHash.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") {
    return false;
  }
  const saltHex = parts[1];
  const expectedHex = parts[2];
  if (saltHex === undefined || expectedHex === undefined) {
    return false;
  }
  const salt = Buffer.from(saltHex, "hex");
  const expected = Buffer.from(expectedHex, "hex");
  if (salt.length === 0 || expected.length !== SCRYPT_KEYLEN) {
    return false;
  }
  const actual = scryptSync(credential, salt, SCRYPT_KEYLEN, SCRYPT_PARAMS);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function parseCredentialTokenId(credential: string): {
  readonly rolePrefix: "c" | "m";
  readonly tokenId: string;
} | null {
  const match = CREDENTIAL_PATTERN.exec(credential);
  if (match === null) {
    return null;
  }
  const rolePrefix = match[1] as "c" | "m" | undefined;
  const tokenId = match[2];
  if (rolePrefix === undefined || tokenId === undefined) {
    return null;
  }
  return { rolePrefix, tokenId };
}

export interface IndexedRuntimeRequestRecord {
  readonly requestId: string;
  readonly machineId: string;
  readonly projectId: string;
  readonly sessionId: string;
  readonly turnId: string;
  readonly request: RuntimeRequest;
  readonly updatedAt: string;
}

interface ApnsDeviceTokenRow {
  device_token: string;
  device_id: string;
  environment: string;
  bundle_id: string | null;
  app_version: string | null;
  push_to_start_token: string | null;
  notifications_enabled: number;
  only_when_needed: number;
  live_activities_enabled: number;
  registered_at: string;
  updated_at: string;
}

export interface ApnsDevicePushProfile {
  readonly deviceId: string;
  readonly environment: ApnsEnvironment;
  readonly bundleId?: string;
  readonly pushToStartToken?: string;
  readonly preferences: ApnsNotificationPreferences;
  readonly updatedAt: string;
}

interface ApnsDevicePushProfileRow {
  device_id: string;
  environment: string;
  bundle_id: string | null;
  push_to_start_token: string | null;
  notifications_enabled: number;
  only_when_needed: number;
  live_activities_enabled: number;
  updated_at: string;
}

export interface ApnsActivityProjection {
  readonly aggregate: ApnsActivityAggregateState;
  readonly maxExpiresAtMs: number | null;
}

export interface ApnsLiveActivityRecord {
  readonly deviceId: string;
  readonly activityPushToken?: string;
  readonly activityId?: string;
  readonly environment: ApnsEnvironment;
  readonly bundleId?: string;
  readonly remoteStartQueuedAtMs?: number;
  readonly remoteStartedAtMs?: number;
  readonly lastAggregateJson?: string;
  readonly lastDeliveryAtMs?: number;
  readonly endedAtMs?: number;
  readonly endedBaselineJson?: string;
  readonly updatedAt: string;
}

interface ApnsLiveActivityRow {
  device_id: string;
  activity_push_token: string | null;
  activity_id: string | null;
  environment: string;
  bundle_id: string | null;
  remote_start_queued_at_ms: number | null;
  remote_started_at_ms: number | null;
  last_aggregate_json: string | null;
  last_delivery_at_ms: number | null;
  ended_at_ms: number | null;
  ended_baseline_json: string | null;
  updated_at: string;
}

interface SessionActivityStateRow {
  row_key: string;
  kind: string;
  machine_id: string;
  project_id: string | null;
  session_id: string | null;
  approval_id: string | null;
  phase: string;
  title: string;
  subtitle: string | null;
  deep_link: string;
  updated_at: string;
  updated_at_ms: number;
  expires_at_ms: number;
}

export interface LiveSessionTurnTerminalEvent {
  readonly eventKind: "turn_completed" | "turn_failed";
  readonly machineId: string;
  readonly projectId: string;
  readonly sessionId: string;
  readonly turnId: string;
  readonly status: string;
  readonly stopReason?: string;
  readonly completedAt: string;
  readonly hasVisibleAssistantReply: boolean;
  readonly isSubagent: boolean;
}

interface IndexedRuntimeRequestRow {
  request_id: string;
  machine_id: string;
  project_id: string;
  session_id: string;
  turn_id: string;
  status: string;
  request_json: string;
  created_at: string;
  resolved_at: string | null;
  updated_at: string;
}

export interface MachineSyncHelloOutcome {
  readonly result: HubMachineSyncHelloResult;
  readonly broadcastEvents: readonly EventFrame[];
  readonly deletedPendingRuntimeRequests: readonly IndexedRuntimeRequestRecord[];
}

export interface MachineSyncBatchOutcome {
  readonly result: HubMachineSyncBatchResult;
  readonly broadcastEvents: readonly EventFrame[];
  readonly liveRuntimeRequestsCreated: readonly IndexedRuntimeRequestRecord[];
  readonly runtimeRequestsResolved: readonly IndexedRuntimeRequestRecord[];
  readonly deletedPendingRuntimeRequests: readonly IndexedRuntimeRequestRecord[];
  readonly liveTurnTerminalEvents: readonly LiveSessionTurnTerminalEvent[];
}

interface MachineCursorRow {
  machine_id: string;
  machine_epoch_id: string;
  acked_machine_seq: number;
  hub_epoch_id: string;
  updated_at: string;
}

interface MachineSessionCursorRow {
  session_id: string;
  acked_session_seq: number;
}

interface TranscriptEventRow {
  machine_id: string;
  project_id: string;
  session_id: string;
  epoch_id: string;
  session_seq: number;
  event: string;
  turn_id: string | null;
  role: string | null;
  text_content: string | null;
  payload_json: string;
  timestamp: string;
}

interface DiffSummaryRow {
  session_id: string;
  machine_id: string;
  project_id: string;
  diff_hash: string;
  branch: string | null;
  files_json: string;
  total_additions: number;
  total_deletions: number;
  updated_at: string;
}

interface FtsSearchRow {
  kind: "transcript" | "diff" | "session";
  machine_id: string;
  project_id: string;
  session_id: string;
  repo_identity: string;
  session_title: string;
  event_type: string;
  session_seq: number | null;
  diff_hash: string;
  timestamp: string;
  snippet: string;
  rank: number;
}

interface PanicLockRow {
  scope: string;
  machine_id: string | null;
  active: number;
  reason: string | null;
  triggered_by: string | null;
  source: string | null;
  triggered_at: string | null;
  cleared_at: string | null;
  cleared_by: string | null;
}

const MAX_INDEXED_TEXT_CHARS = 32_000;

function truncateForIndex(text: string): string {
  return text.length <= MAX_INDEXED_TEXT_CHARS ? text : text.slice(0, MAX_INDEXED_TEXT_CHARS);
}

function buildFts5MatchQuery(rawQuery: string): string {
  const tokens = rawQuery
    .trim()
    .split(/\s+/)
    .map((part) => part.replaceAll('"', "").replaceAll("\0", "").trim())
    .filter((part) => part.length > 0);
  if (tokens.length === 0) {
    throw new KotoTransportError(
      createKotoError("invalid_request", "Search query must contain at least one term", false),
    );
  }
  return tokens.map((token) => `"${token}"`).join(" ");
}

function extractTranscriptMetadata(frame: EventFrame): {
  readonly turnId?: string;
  readonly role?: string;
  readonly text?: string;
  readonly indexableText?: string;
} {
  const payload = frame.payload;
  const turnId =
    typeof payload.turnId === "string" && payload.turnId.length > 0 ? payload.turnId : undefined;

  switch (frame.event) {
    case "session.user_message": {
      const text = typeof payload.text === "string" ? payload.text : "";
      return {
        ...(turnId !== undefined ? { turnId } : {}),
        role: "user",
        text,
        ...(text.trim().length > 0 ? { indexableText: truncateForIndex(text) } : {}),
      };
    }
    case "session.assistant_message": {
      const text = typeof payload.text === "string" ? payload.text : "";
      return {
        ...(turnId !== undefined ? { turnId } : {}),
        role: "assistant",
        text,
        ...(text.trim().length > 0 ? { indexableText: truncateForIndex(text) } : {}),
      };
    }
    case "session.thinking": {
      const text = typeof payload.text === "string" ? payload.text : "";
      return {
        ...(turnId !== undefined ? { turnId } : {}),
        role: "thinking",
        text,
        ...(text.trim().length > 0 ? { indexableText: truncateForIndex(text) } : {}),
      };
    }
    case "session.tool_call":
    case "session.tool_call.updated": {
      const tc =
        typeof payload.toolCall === "object" &&
        payload.toolCall !== null &&
        !Array.isArray(payload.toolCall)
          ? (payload.toolCall as Record<string, unknown>)
          : null;
      const title = typeof tc?.title === "string" ? tc.title : "";
      const kind = typeof tc?.kind === "string" ? tc.kind : "";
      const status = typeof tc?.status === "string" ? tc.status : "";
      const summary = [title, kind, status].filter((part) => part.length > 0).join(" ");
      return {
        ...(turnId !== undefined ? { turnId } : {}),
        role: "tool",
        ...(summary.length > 0 ? { text: summary, indexableText: truncateForIndex(summary) } : {}),
      };
    }
    case "session.plan.updated": {
      const explanation = typeof payload.explanation === "string" ? payload.explanation : "";
      const steps = Array.isArray(payload.steps)
        ? payload.steps
            .map((s) =>
              typeof s === "object" &&
              s !== null &&
              typeof (s as { step?: unknown }).step === "string"
                ? (s as { step: string }).step
                : "",
            )
            .filter((s) => s.length > 0)
        : [];
      const combined = [explanation, ...steps].filter((part) => part.length > 0).join("\n");
      return {
        ...(turnId !== undefined ? { turnId } : {}),
        role: "system",
        ...(combined.length > 0
          ? { text: combined, indexableText: truncateForIndex(combined) }
          : {}),
      };
    }
    case "session.context_compaction": {
      return {
        ...(turnId !== undefined ? { turnId } : {}),
        role: "system",
      };
    }
    case "session.handoff.received": {
      const brief =
        typeof payload.brief === "object" && payload.brief !== null && !Array.isArray(payload.brief)
          ? (payload.brief as Record<string, unknown>)
          : null;
      const rendered = typeof brief?.renderedPrompt === "string" ? brief.renderedPrompt : "";
      return {
        role: "system",
        ...(rendered.length > 0
          ? { text: rendered, indexableText: truncateForIndex(rendered) }
          : {}),
      };
    }
    default:
      return {
        ...(turnId !== undefined ? { turnId } : {}),
        role: "system",
      };
  }
}

export class HubStore {
  readonly htmlSnapshots: HtmlSnapshots;
  readonly dbPath: string;

  private readonly db: DatabaseSync;
  private readonly retentionMaxCount: number;
  private readonly retentionMaxAgeMs: number;
  private readonly clientActionTtlMs: number;
  private readonly activityTerminalTtlMs: number;
  private hubId: string;
  private epochId: string;
  private latestSeq: number;
  private closed = false;

  private readonly onDeviceRevoked: HubStoreOptions["onDeviceRevoked"];

  constructor(options: HubStoreOptions) {
    this.onDeviceRevoked = options.onDeviceRevoked;
    this.dbPath = options.dbPath;
    this.retentionMaxCount = options.retentionMaxCount ?? GLOBAL_EVENT_RETENTION_MAX_COUNT;
    this.retentionMaxAgeMs = options.retentionMaxAgeMs ?? GLOBAL_EVENT_RETENTION_MAX_AGE_MS;
    this.clientActionTtlMs = options.clientActionTtlMs ?? HUB_CLIENT_ACTION_TTL_MS;
    this.activityTerminalTtlMs = options.activityTerminalTtlMs ?? ACTIVITY_TERMINAL_TTL_MS;

    mkdirSync(dirname(this.dbPath), { recursive: true, mode: 0o700 });

    this.db = new DatabaseSync(this.dbPath);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.db.exec("PRAGMA busy_timeout = 5000;");

    this.migrateIfNeeded(options.appVersion ?? "0.1.0");
    this.htmlSnapshots = new HtmlSnapshots(this.db);
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS connection_events (source TEXT, at INTEGER, event TEXT)",
    );
    this.pruneConnectionEvents();
    // Incomplete uploads have no cursor. A reconnect replays them from Machine SQLite.
    this.db.exec("DELETE FROM transcript_parts WHERE transcript_id IS NULL");
    this.hubId = this.loadOrInitMeta("hub_id", () => randomUUID());
    this.epochId = this.loadOrInitMeta("epoch_id", () => randomUUID());
    this.latestSeq = this.loadOrInitLatestSeq();
  }

  private readonly histories = new Map<string, ConnectionHistory>();

  private pruneConnectionEvents() {
    this.db.prepare("DELETE FROM connection_events WHERE at <= ?").run(Date.now() - 86_400_000);
  }

  connectionHistory(source: string) {
    const existing = this.histories.get(source);
    if (existing) return existing;
    this.pruneConnectionEvents();
    const rows = this.db
      .prepare("SELECT event FROM connection_events WHERE source=? ORDER BY rowid")
      .all(source);
    const history = new ConnectionHistory(rows.map((row) => JSON.parse(String(row.event))));
    this.histories.set(source, history);
    history.onChange((events) => {
      const event = events.at(-1);
      if (!event || this.closed) return;
      try {
        this.pruneConnectionEvents();
        this.db
          .prepare("INSERT INTO connection_events VALUES(?,?,?)")
          .run(source, event.at, JSON.stringify(event));
      } catch {
        // A diagnostics write must never block connection cleanup.
      }
    });
    return history;
  }

  createMindRelay(now: () => number, publish: (event: HubEventType, payload: JsonObject) => void) {
    return new MindRelay(this.db, now, publish, this);
  }

  private migrateIfNeeded(appVersion: string): void {
    const versionRow = this.db.prepare("PRAGMA user_version").get() as
      | { user_version: number }
      | undefined;
    const currentVersion = versionRow?.user_version ?? 0;

    if (currentVersion > 0 && currentVersion < HUB_DB_SCHEMA_VERSION && existsSync(this.dbPath)) {
      // Flush WAL into main DB file so the .bak file is a complete standalone snapshot.
      this.db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
      const backupPath = `${this.dbPath}.pre-v${appVersion}.bak`;
      if (!existsSync(backupPath)) {
        copyFileSync(this.dbPath, backupPath);
      }
    }

    if (currentVersion < HUB_DB_SCHEMA_VERSION) {
      this.withTransaction(() => {
        if (currentVersion < 1) {
          this.db.exec(`
            CREATE TABLE IF NOT EXISTS hub_meta (
              key TEXT PRIMARY KEY,
              value TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS hub_events (
              seq INTEGER PRIMARY KEY,
              epoch_id TEXT NOT NULL,
              event TEXT NOT NULL,
              machine_id TEXT,
              payload_json TEXT NOT NULL,
              client_action_id TEXT,
              timestamp TEXT NOT NULL,
              created_at_ms INTEGER NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_hub_events_epoch_seq
              ON hub_events (epoch_id, seq);

            CREATE INDEX IF NOT EXISTS idx_hub_events_created_at_ms
              ON hub_events (created_at_ms);

            CREATE TABLE IF NOT EXISTS client_actions (
              client_action_id TEXT PRIMARY KEY,
              method TEXT NOT NULL,
              result_json TEXT NOT NULL,
              created_at_ms INTEGER NOT NULL
            );
          `);
        }

        if (currentVersion < 2) {
          this.db.exec(`
            CREATE TABLE IF NOT EXISTS devices (
              device_id TEXT PRIMARY KEY,
              role TEXT NOT NULL,
              name TEXT NOT NULL,
              platform TEXT,
              arch TEXT,
              token_id TEXT NOT NULL UNIQUE,
              credential_hash TEXT NOT NULL,
              status TEXT NOT NULL DEFAULT 'active',
              created_at TEXT NOT NULL,
              last_seen_at TEXT,
              revoked_at TEXT
            );

            CREATE INDEX IF NOT EXISTS idx_devices_role_status
              ON devices (role, status);

            CREATE TABLE IF NOT EXISTS enroll_codes (
              code_id TEXT PRIMARY KEY,
              code_hash TEXT NOT NULL UNIQUE,
              role TEXT NOT NULL,
              issued_by TEXT NOT NULL,
              label TEXT,
              created_at TEXT NOT NULL,
              expires_at TEXT NOT NULL,
              expires_at_ms INTEGER NOT NULL,
              consumed_at TEXT,
              consumed_by_device_id TEXT
            );

            CREATE INDEX IF NOT EXISTS idx_enroll_codes_expires_at_ms
              ON enroll_codes (expires_at_ms);

            CREATE TABLE IF NOT EXISTS machines (
              machine_id TEXT PRIMARY KEY,
              state_json TEXT NOT NULL,
              updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS projects (
              project_id TEXT PRIMARY KEY,
              machine_id TEXT NOT NULL,
              project_json TEXT NOT NULL,
              updated_at TEXT NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_projects_machine_id
              ON projects (machine_id);

            CREATE TABLE IF NOT EXISTS coding_sessions (
              session_id TEXT PRIMARY KEY,
              machine_id TEXT NOT NULL,
              project_id TEXT NOT NULL,
              session_json TEXT NOT NULL,
              updated_at TEXT NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_coding_sessions_machine_id
              ON coding_sessions (machine_id);
          `);
        }

        if (currentVersion < 3) {
          const cols = this.db
            .prepare("PRAGMA table_info(client_actions)")
            .all() as unknown as Array<{ name: string }>;
          const hasDeviceId = cols.some((col) => col.name === "device_id");
          if (cols.length === 0) {
            this.db.exec(`
              CREATE TABLE client_actions (
                device_id TEXT NOT NULL,
                client_action_id TEXT NOT NULL,
                method TEXT NOT NULL,
                result_json TEXT NOT NULL,
                created_at_ms INTEGER NOT NULL,
                PRIMARY KEY (device_id, client_action_id)
              );
            `);
          } else if (!hasDeviceId) {
            this.db.exec(`
              CREATE TABLE client_actions_v3 (
                device_id TEXT NOT NULL,
                client_action_id TEXT NOT NULL,
                method TEXT NOT NULL,
                result_json TEXT NOT NULL,
                created_at_ms INTEGER NOT NULL,
                PRIMARY KEY (device_id, client_action_id)
              );

              INSERT INTO client_actions_v3 (
                device_id, client_action_id, method, result_json, created_at_ms
              )
              SELECT
                '__legacy__',
                client_action_id,
                method,
                CASE
                  WHEN method IN ('hub.enroll.issue', 'hub.enroll.issue_machine')
                    THEN '{"redacted":true}'
                  ELSE result_json
                END,
                created_at_ms
              FROM client_actions;

              DROP TABLE client_actions;
              ALTER TABLE client_actions_v3 RENAME TO client_actions;
            `);
          }
          this.db.exec(`
            CREATE INDEX IF NOT EXISTS idx_client_actions_created_at_ms
              ON client_actions (created_at_ms);
          `);
        }

        if (currentVersion < 4) {
          this.db.exec(`
            CREATE TABLE IF NOT EXISTS machines (
              machine_id TEXT PRIMARY KEY,
              state_json TEXT NOT NULL,
              updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS projects (
              project_id TEXT PRIMARY KEY,
              machine_id TEXT NOT NULL,
              project_json TEXT NOT NULL,
              updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS coding_sessions (
              session_id TEXT PRIMARY KEY,
              machine_id TEXT NOT NULL,
              project_id TEXT NOT NULL,
              session_json TEXT NOT NULL,
              updated_at TEXT NOT NULL
            );
          `);

          const projectCols = this.db
            .prepare("PRAGMA table_info(projects)")
            .all() as unknown as Array<{ name: string }>;
          if (!projectCols.some((col) => col.name === "root_path")) {
            this.db.exec("ALTER TABLE projects ADD COLUMN root_path TEXT;");
          }
          if (!projectCols.some((col) => col.name === "repo_identity")) {
            this.db.exec("ALTER TABLE projects ADD COLUMN repo_identity TEXT;");
          }

          // Backfill root_path and repo_identity for any existing projects rows
          const existingProjects = this.db
            .prepare("SELECT project_id, project_json FROM projects")
            .all() as unknown as Array<{ project_id: string; project_json: string }>;
          for (const row of existingProjects) {
            try {
              const parsed = projectSchema.parse(JSON.parse(row.project_json));
              this.db
                .prepare(
                  "UPDATE projects SET root_path = ?, repo_identity = ? WHERE project_id = ?",
                )
                .run(parsed.rootPath, parsed.repoIdentity ?? null, row.project_id);
            } catch {
              // ignore malformed legacy row
            }
          }

          this.db.exec(`
            CREATE INDEX IF NOT EXISTS idx_projects_machine_root
              ON projects (machine_id, root_path);

            CREATE INDEX IF NOT EXISTS idx_projects_repo_identity
              ON projects (repo_identity);

            CREATE INDEX IF NOT EXISTS idx_coding_sessions_project_id
              ON coding_sessions (project_id);

            CREATE TABLE IF NOT EXISTS machine_cursors (
              machine_id TEXT PRIMARY KEY,
              machine_epoch_id TEXT NOT NULL,
              acked_machine_seq INTEGER NOT NULL DEFAULT 0,
              hub_epoch_id TEXT NOT NULL,
              updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS machine_session_cursors (
              machine_id TEXT NOT NULL,
              session_id TEXT NOT NULL,
              machine_epoch_id TEXT NOT NULL,
              acked_session_seq INTEGER NOT NULL DEFAULT 0,
              updated_at TEXT NOT NULL,
              PRIMARY KEY (machine_id, session_id)
            );

            CREATE TABLE IF NOT EXISTS machine_ingested_events (
              machine_id TEXT NOT NULL,
              epoch_id TEXT NOT NULL,
              seq INTEGER NOT NULL,
              event TEXT NOT NULL,
              received_at TEXT NOT NULL,
              PRIMARY KEY (machine_id, epoch_id, seq)
            );

            CREATE TABLE IF NOT EXISTS session_transcript_events (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              machine_id TEXT NOT NULL,
              project_id TEXT NOT NULL,
              session_id TEXT NOT NULL,
              epoch_id TEXT NOT NULL,
              session_seq INTEGER NOT NULL,
              event TEXT NOT NULL,
              turn_id TEXT,
              role TEXT,
              text_content TEXT,
              payload_json TEXT NOT NULL,
              timestamp TEXT NOT NULL,
              UNIQUE (machine_id, session_id, epoch_id, session_seq)
            );

            CREATE INDEX IF NOT EXISTS idx_transcript_session_seq
              ON session_transcript_events (session_id, session_seq);

            CREATE INDEX IF NOT EXISTS idx_transcript_machine_session
              ON session_transcript_events (machine_id, session_id, session_seq);

            CREATE TABLE IF NOT EXISTS session_diff_summaries (
              session_id TEXT PRIMARY KEY,
              machine_id TEXT NOT NULL,
              project_id TEXT NOT NULL,
              diff_hash TEXT NOT NULL,
              branch TEXT,
              files_json TEXT NOT NULL,
              total_additions INTEGER NOT NULL DEFAULT 0,
              total_deletions INTEGER NOT NULL DEFAULT 0,
              updated_at TEXT NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_diff_summaries_machine
              ON session_diff_summaries (machine_id);

            CREATE VIRTUAL TABLE IF NOT EXISTS context_fts USING fts5(
              doc_key UNINDEXED,
              kind UNINDEXED,
              machine_id UNINDEXED,
              project_id UNINDEXED,
              session_id UNINDEXED,
              repo_identity,
              session_title,
              event_type UNINDEXED,
              session_seq UNINDEXED,
              diff_hash UNINDEXED,
              timestamp UNINDEXED,
              content,
              tokenize = 'unicode61'
            );
          `);
        }

        if (currentVersion < 5) {
          this.db.exec(`
            CREATE TABLE IF NOT EXISTS attachments (
              attachment_id TEXT PRIMARY KEY,
              filename TEXT NOT NULL,
              mime_type TEXT NOT NULL,
              kind TEXT NOT NULL,
              source TEXT,
              size_bytes INTEGER NOT NULL,
              sha256 TEXT NOT NULL,
              storage_path TEXT,
              status TEXT NOT NULL,
              text_preview TEXT,
              uploaded_by_device_id TEXT,
              created_at TEXT NOT NULL,
              expires_at TEXT NOT NULL,
              expired_at TEXT,
              last_accessed_at TEXT NOT NULL,
              created_at_ms INTEGER NOT NULL,
              expires_at_ms INTEGER NOT NULL,
              last_accessed_at_ms INTEGER NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_hub_attachments_status_expires
              ON attachments (status, expires_at_ms);

            CREATE INDEX IF NOT EXISTS idx_hub_attachments_status_lru
              ON attachments (status, last_accessed_at_ms ASC, created_at_ms ASC, attachment_id ASC);
          `);
        }

        if (currentVersion < 6) {
          this.db.exec(`
            CREATE TABLE IF NOT EXISTS mind_task_links (
              task_id TEXT NOT NULL,
              mind_session_id TEXT NOT NULL,
              task_title TEXT,
              linked_at TEXT NOT NULL,
              PRIMARY KEY (task_id, mind_session_id)
            );

            CREATE INDEX IF NOT EXISTS idx_mind_task_links_session
              ON mind_task_links (mind_session_id, linked_at DESC);

            CREATE INDEX IF NOT EXISTS idx_mind_task_links_task
              ON mind_task_links (task_id, linked_at DESC);
          `);
        }

        if (currentVersion < 7) {
          this.db.exec(`
            CREATE TABLE IF NOT EXISTS mind_session_pins (
              mind_session_id TEXT NOT NULL,
              uri TEXT NOT NULL,
              kind TEXT NOT NULL,
              label TEXT,
              machine_id TEXT,
              project_id TEXT,
              session_id TEXT,
              task_id TEXT,
              position INTEGER NOT NULL DEFAULT 0,
              pinned_at TEXT NOT NULL,
              PRIMARY KEY (mind_session_id, uri)
            );

            CREATE INDEX IF NOT EXISTS idx_mind_session_pins_session
              ON mind_session_pins (mind_session_id, position ASC, pinned_at ASC);
          `);
        }

        if (currentVersion < 8) {
          this.db.exec(`
            CREATE TABLE IF NOT EXISTS dispatch_proposals (
              proposal_id TEXT PRIMARY KEY,
              status TEXT NOT NULL,
              action TEXT NOT NULL,
              source_mind_session_id TEXT NOT NULL,
              target_machine_id TEXT NOT NULL,
              target_project_id TEXT NOT NULL,
              target_session_id TEXT,
              source_session_id TEXT,
              proposal_json TEXT NOT NULL,
              created_at_ms INTEGER NOT NULL,
              expires_at_ms INTEGER NOT NULL,
              resolved_at_ms INTEGER,
              resolved_by_device_id TEXT,
              resolved_by_client_action_id TEXT,
              updated_at TEXT NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_dispatch_proposals_status_expires
              ON dispatch_proposals (status, expires_at_ms);

            CREATE INDEX IF NOT EXISTS idx_dispatch_proposals_machine_status
              ON dispatch_proposals (target_machine_id, status, created_at_ms DESC);

            CREATE INDEX IF NOT EXISTS idx_dispatch_proposals_mind_session
              ON dispatch_proposals (source_mind_session_id, created_at_ms DESC);
          `);
        }

        if (currentVersion < 9) {
          this.db.exec(`
            CREATE TABLE IF NOT EXISTS panic_locks (
              lock_key TEXT PRIMARY KEY,
              scope TEXT NOT NULL,
              machine_id TEXT,
              active INTEGER NOT NULL,
              reason TEXT,
              triggered_by TEXT,
              source TEXT,
              triggered_at TEXT,
              cleared_at TEXT,
              cleared_by TEXT,
              updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS mind_turn_auto_dispatch_counts (
              mind_session_id TEXT NOT NULL,
              mind_turn_id TEXT NOT NULL,
              dispatch_count INTEGER NOT NULL,
              updated_at_ms INTEGER NOT NULL,
              PRIMARY KEY (mind_session_id, mind_turn_id)
            );

            CREATE INDEX IF NOT EXISTS idx_mind_turn_auto_dispatch_updated
              ON mind_turn_auto_dispatch_counts (updated_at_ms);
          `);
        }

        if (currentVersion < 10) {
          this.db.exec(`
            CREATE TABLE IF NOT EXISTS apns_device_tokens (
              device_token TEXT PRIMARY KEY,
              device_id TEXT NOT NULL,
              environment TEXT NOT NULL,
              bundle_id TEXT,
              app_version TEXT,
              registered_at TEXT NOT NULL,
              updated_at TEXT NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_apns_device_tokens_device_id
              ON apns_device_tokens (device_id);

            CREATE TABLE IF NOT EXISTS indexed_runtime_requests (
              request_id TEXT PRIMARY KEY,
              machine_id TEXT NOT NULL,
              project_id TEXT NOT NULL,
              session_id TEXT NOT NULL,
              turn_id TEXT NOT NULL,
              status TEXT NOT NULL,
              request_json TEXT NOT NULL,
              created_at TEXT NOT NULL,
              resolved_at TEXT,
              updated_at TEXT NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_indexed_runtime_requests_session_status
              ON indexed_runtime_requests (session_id, status, created_at DESC);

            CREATE INDEX IF NOT EXISTS idx_indexed_runtime_requests_machine_status
              ON indexed_runtime_requests (machine_id, status, created_at DESC);

            CREATE TABLE IF NOT EXISTS apns_approval_deliveries (
              collapse_id TEXT PRIMARY KEY,
              kind TEXT NOT NULL,
              approval_id TEXT NOT NULL,
              pushed_at_ms INTEGER NOT NULL,
              withdrawn_at_ms INTEGER
            );

            CREATE INDEX IF NOT EXISTS idx_apns_approval_deliveries_pushed_at
              ON apns_approval_deliveries (pushed_at_ms);
          `);
        }

        if (currentVersion < 11) {
          this.db.exec(`
            CREATE TABLE IF NOT EXISTS transcript_parts (
              upload_id TEXT NOT NULL, part INTEGER NOT NULL, data BLOB NOT NULL,
              transcript_id INTEGER REFERENCES session_transcript_events(id) ON DELETE CASCADE,
              PRIMARY KEY (upload_id, part)
            );
            CREATE INDEX IF NOT EXISTS transcript_parts_entry ON transcript_parts(transcript_id, part);
          `);
        }
        if (currentVersion < 12) {
          this.db.exec(`
            CREATE TABLE IF NOT EXISTS read_progress(
              machine_id TEXT NOT NULL, session_id TEXT NOT NULL, epoch_id TEXT NOT NULL,
              completed_seq INTEGER NOT NULL,read_seq INTEGER NOT NULL DEFAULT 0,
              PRIMARY KEY(machine_id,session_id,epoch_id)
            );
            CREATE INDEX IF NOT EXISTS idx_session_replies
              ON session_transcript_events(machine_id,session_id,epoch_id,turn_id)
              WHERE event='session.assistant_message';
          `);
        }
        if (currentVersion < 13) {
          this.db.exec(`
            DELETE FROM context_fts WHERE session_id IS NOT NULL;
            DELETE FROM machine_session_cursors;
            DELETE FROM session_transcript_events;
            DELETE FROM session_diff_summaries;
            DELETE FROM indexed_runtime_requests;
            DELETE FROM read_progress;
            DELETE FROM coding_sessions;
            DELETE FROM client_actions WHERE method LIKE 'session.%';
            DELETE FROM hub_events WHERE event LIKE 'session.%';
            DELETE FROM hub_meta WHERE key='epoch_id';
          `);
        }
        if (currentVersion < 14)
          this.db.exec(`
          CREATE TABLE IF NOT EXISTS mind_timelines(session_id TEXT, turn_id TEXT, active INTEGER, rows_json TEXT, row_ids TEXT,
            PRIMARY KEY(session_id, turn_id));
          CREATE TABLE IF NOT EXISTS mind_child_events(id INTEGER PRIMARY KEY, session_id TEXT, thread_id TEXT,
            parent_id TEXT, event TEXT, payload TEXT);
          CREATE INDEX IF NOT EXISTS mind_child_thread ON mind_child_events(session_id,thread_id,id);
        `);
        if (currentVersion < 15) {
          const existingApnsTokenCols = new Set(
            (
              this.db.prepare("PRAGMA table_info(apns_device_tokens)").all() as Array<{
                name?: unknown;
              }>
            ).map((row) => String(row.name ?? "")),
          );
          if (!existingApnsTokenCols.has("push_to_start_token")) {
            this.db.exec("ALTER TABLE apns_device_tokens ADD COLUMN push_to_start_token TEXT;");
          }
          if (!existingApnsTokenCols.has("notifications_enabled")) {
            this.db.exec(
              "ALTER TABLE apns_device_tokens ADD COLUMN notifications_enabled INTEGER NOT NULL DEFAULT 1;",
            );
          }
          if (!existingApnsTokenCols.has("only_when_needed")) {
            this.db.exec(
              "ALTER TABLE apns_device_tokens ADD COLUMN only_when_needed INTEGER NOT NULL DEFAULT 0;",
            );
          }
          if (!existingApnsTokenCols.has("live_activities_enabled")) {
            this.db.exec(
              "ALTER TABLE apns_device_tokens ADD COLUMN live_activities_enabled INTEGER NOT NULL DEFAULT 1;",
            );
          }
          this.db.exec(`
            CREATE TABLE IF NOT EXISTS apns_live_activities (
              device_id TEXT PRIMARY KEY,
              activity_push_token TEXT,
              activity_id TEXT,
              environment TEXT NOT NULL,
              bundle_id TEXT,
              remote_start_queued_at_ms INTEGER,
              remote_started_at_ms INTEGER,
              last_aggregate_json TEXT,
              last_delivery_at_ms INTEGER,
              ended_at_ms INTEGER,
              ended_baseline_json TEXT,
              updated_at TEXT NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_apns_live_activities_token
              ON apns_live_activities (activity_push_token);

            CREATE TABLE IF NOT EXISTS session_activity_states (
              row_key TEXT PRIMARY KEY,
              kind TEXT NOT NULL,
              machine_id TEXT NOT NULL,
              project_id TEXT,
              session_id TEXT,
              approval_id TEXT,
              phase TEXT NOT NULL,
              title TEXT NOT NULL,
              subtitle TEXT,
              deep_link TEXT NOT NULL,
              updated_at TEXT NOT NULL,
              updated_at_ms INTEGER NOT NULL,
              expires_at_ms INTEGER NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_session_activity_states_phase_updated
              ON session_activity_states (phase, updated_at_ms DESC);

            CREATE INDEX IF NOT EXISTS idx_session_activity_states_expires
              ON session_activity_states (expires_at_ms);
          `);
        }
        if (currentVersion < 16) {
          this.db.exec(`
            CREATE TABLE IF NOT EXISTS apns_device_push_profiles (
              device_id TEXT PRIMARY KEY,
              environment TEXT NOT NULL,
              bundle_id TEXT,
              push_to_start_token TEXT,
              notifications_enabled INTEGER NOT NULL DEFAULT 1,
              only_when_needed INTEGER NOT NULL DEFAULT 0,
              live_activities_enabled INTEGER NOT NULL DEFAULT 1,
              updated_at TEXT NOT NULL
            );

            INSERT OR IGNORE INTO apns_device_push_profiles (
              device_id, environment, bundle_id, push_to_start_token,
              notifications_enabled, only_when_needed, live_activities_enabled, updated_at
            )
            SELECT t.device_id, t.environment, t.bundle_id, t.push_to_start_token,
                   t.notifications_enabled, t.only_when_needed, t.live_activities_enabled, t.updated_at
            FROM apns_device_tokens t
            WHERE t.updated_at = (
              SELECT MAX(t2.updated_at) FROM apns_device_tokens t2 WHERE t2.device_id = t.device_id
            );
          `);
        }
        this.db.exec(`PRAGMA user_version = ${HUB_DB_SCHEMA_VERSION};`);
      });
    }
  }

  private loadOrInitMeta(key: string, generate: () => string): string {
    const existing = this.db.prepare("SELECT value FROM hub_meta WHERE key = ?").get(key) as
      | { value: string }
      | undefined;
    if (existing !== undefined && existing.value.length > 0) {
      return existing.value;
    }
    const created = generate();
    this.db.prepare("INSERT OR REPLACE INTO hub_meta (key, value) VALUES (?, ?)").run(key, created);
    return created;
  }

  private loadOrInitLatestSeq(): number {
    const metaRow = this.db
      .prepare("SELECT value FROM hub_meta WHERE key = 'latest_hub_seq'")
      .get() as { value: string } | undefined;
    const maxEventRow = this.db
      .prepare("SELECT MAX(seq) AS max_seq FROM hub_events WHERE epoch_id = ?")
      .get(this.epochId) as { max_seq: number | null } | undefined;

    const metaSeq = metaRow !== undefined ? Number.parseInt(metaRow.value, 10) : 0;
    const eventSeq = maxEventRow?.max_seq ?? 0;
    const resolved = Math.max(Number.isInteger(metaSeq) && metaSeq >= 0 ? metaSeq : 0, eventSeq);
    this.db
      .prepare("INSERT OR REPLACE INTO hub_meta (key, value) VALUES ('latest_hub_seq', ?)")
      .run(String(resolved));
    return resolved;
  }

  private assertOpen(): void {
    if (this.closed) {
      throw new KotoTransportError(createKotoError("internal_error", "HubStore is closed", false));
    }
  }

  private withTransaction<T>(fn: () => T): T {
    const savedLatestSeq = this.latestSeq;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (err) {
      this.latestSeq = savedLatestSeq;
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // Ignore rollback failure when transaction is already aborted.
      }
      throw err;
    }
  }

  close(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.db.close();
  }

  getHubId(): string {
    return this.hubId;
  }

  getEpochId(): string {
    return this.epochId;
  }

  getLatestSeq(): number {
    return this.latestSeq;
  }

  getSchemaVersion(): number {
    this.assertOpen();
    const row = this.db.prepare("PRAGMA user_version").get() as
      | { user_version: number }
      | undefined;
    return row?.user_version ?? 0;
  }

  checkHealth(): {
    readonly ok: boolean;
    readonly integrityOk: boolean;
    readonly journalMode: string;
    readonly schemaVersion: number;
  } {
    if (this.closed) {
      return { ok: false, integrityOk: false, journalMode: "closed", schemaVersion: 0 };
    }
    try {
      const ping = this.db.prepare("SELECT 1 AS ok").get() as { ok: number } | undefined;
      const journal = this.db.prepare("PRAGMA journal_mode").get() as
        | { journal_mode: string }
        | undefined;
      const version = this.db.prepare("PRAGMA user_version").get() as
        | { user_version: number }
        | undefined;
      const integrity = this.db.prepare("PRAGMA quick_check").get() as
        | { quick_check: string }
        | undefined;
      const integrityOk = integrity?.quick_check === "ok";
      return {
        ok: ping?.ok === 1 && integrityOk,
        integrityOk,
        journalMode: journal?.journal_mode ?? "unknown",
        schemaVersion: version?.user_version ?? 0,
      };
    } catch {
      return { ok: false, integrityOk: false, journalMode: "error", schemaVersion: 0 };
    }
  }

  isReadable(): boolean {
    if (this.closed) {
      return false;
    }
    try {
      const row = this.db.prepare("SELECT 1 AS ok").get() as { ok: number } | undefined;
      return row?.ok === 1;
    } catch {
      return false;
    }
  }

  rotateEpoch(newEpochId: string = randomUUID()): string {
    this.assertOpen();
    this.withTransaction(() => {
      this.db.prepare("DELETE FROM hub_events").run();
      this.db
        .prepare("INSERT OR REPLACE INTO hub_meta (key, value) VALUES ('epoch_id', ?)")
        .run(newEpochId);
      this.db
        .prepare("INSERT OR REPLACE INTO hub_meta (key, value) VALUES ('latest_hub_seq', '0')")
        .run();
    });
    this.epochId = newEpochId;
    this.latestSeq = 0;
    return newEpochId;
  }

  getOldestRetainedSeq(nowMs?: number): number | undefined {
    this.assertOpen();
    const row = (
      nowMs !== undefined
        ? this.db
            .prepare(
              "SELECT MIN(seq) AS min_seq FROM hub_events WHERE epoch_id = ? AND created_at_ms >= ?",
            )
            .get(this.epochId, nowMs - this.retentionMaxAgeMs)
        : this.db
            .prepare("SELECT MIN(seq) AS min_seq FROM hub_events WHERE epoch_id = ?")
            .get(this.epochId)
    ) as { min_seq: number | null } | undefined;
    return row?.min_seq ?? undefined;
  }

  appendEvent(
    event: HubEventType,
    payload: JsonObject,
    options?: {
      readonly machineId?: string;
      readonly clientActionId?: string;
      readonly nowMs?: number;
    },
  ): EventFrame {
    this.assertOpen();
    const nowMs = options?.nowMs ?? Date.now();
    const frame = this.withTransaction(() => {
      const inserted = this.insertEventInTx(
        event,
        payload,
        nowMs,
        options?.machineId,
        options?.clientActionId,
      );
      this.pruneInTx(nowMs);
      return inserted;
    });
    this.latestSeq = frame.seq;
    return frame;
  }

  getEventsAfter(
    afterSeq: number,
    options?: {
      readonly excludeMachineIds?: readonly string[];
      readonly limit?: number;
      readonly nowMs?: number;
    },
  ): EventFrame[] {
    this.assertOpen();
    const excludedIds =
      options?.excludeMachineIds !== undefined && options.excludeMachineIds.length > 0
        ? [...new Set(options.excludeMachineIds)]
        : [];

    const conditions = ["epoch_id = ?", "seq > ?"];
    const params: Array<string | number> = [this.epochId, afterSeq];

    if (options?.nowMs !== undefined) {
      conditions.push("created_at_ms >= ?");
      params.push(options.nowMs - this.retentionMaxAgeMs);
    }

    if (excludedIds.length > 0) {
      const placeholders = excludedIds.map(() => "?").join(", ");
      conditions.push(`(machine_id IS NULL OR machine_id NOT IN (${placeholders}))`);
      params.push(...excludedIds);
    }

    let sql = `SELECT seq, epoch_id, event, machine_id, payload_json, client_action_id, timestamp
               FROM hub_events
               WHERE ${conditions.join(" AND ")}
               ORDER BY seq ASC`;

    if (options?.limit !== undefined) {
      sql += "\n               LIMIT ?";
      params.push(options.limit);
    }

    const rows = this.db.prepare(sql).all(...params) as unknown as HubEventRow[];

    const frames: EventFrame[] = [];
    for (const row of rows) {
      frames.push(
        eventFrameSchema.parse({
          type: "event",
          channel: EVENTS_CHANNEL,
          event: row.event,
          seq: row.seq,
          epochId: row.epoch_id,
          timestamp: row.timestamp,
          payload: JSON.parse(row.payload_json) as JsonObject,
          ...(row.client_action_id !== null ? { clientActionId: row.client_action_id } : {}),
        }),
      );
    }
    return frames;
  }

  pruneEvents(nowMs: number = Date.now()): void {
    this.assertOpen();
    this.withTransaction(() => {
      this.pruneInTx(nowMs);
    });
  }

  lookupClientAction(
    deviceId: string,
    clientActionId: string,
    method: string,
    nowMs: number = Date.now(),
  ): unknown | null {
    this.assertOpen();
    const row = this.db
      .prepare(
        `SELECT method, result_json, created_at_ms
         FROM client_actions
         WHERE device_id = ? AND client_action_id = ?`,
      )
      .get(deviceId, clientActionId) as unknown as ClientActionRow | undefined;

    if (row === undefined) {
      return null;
    }

    if (nowMs - row.created_at_ms > this.clientActionTtlMs) {
      this.db
        .prepare("DELETE FROM client_actions WHERE device_id = ? AND client_action_id = ?")
        .run(deviceId, clientActionId);
      return null;
    }

    if (row.method !== method) {
      throw new KotoTransportError(
        createKotoError(
          "conflict",
          `clientActionId "${clientActionId}" was already used for method "${row.method}"`,
          false,
          { deviceId, clientActionId, expectedMethod: row.method, requestedMethod: method },
        ),
      );
    }

    return JSON.parse(row.result_json) as unknown;
  }

  recordClientAction(
    deviceId: string,
    clientActionId: string,
    method: string,
    result: unknown,
    nowMs: number = Date.now(),
  ): void {
    this.assertOpen();
    this.withTransaction(() => {
      this.recordClientActionInTx(deviceId, clientActionId, method, result, nowMs);
      this.pruneClientActionsInTx(nowMs);
    });
  }

  issueEnrollCode(input: IssueEnrollCodeInput): IssuedEnrollCode {
    this.assertOpen();

    // Defense-in-depth enforcement of Invariant 10 / ADR-0009:
    // Client enroll codes may ONLY be issued locally via the VPS CLI.
    if (input.role === "client" && input.issuedBy !== "cli") {
      throw new KotoTransportError(
        createKotoError(
          "forbidden",
          "Issuing client enroll codes over the network is forbidden; use local VPS CLI `koto-hub enroll issue --role client`",
          false,
          { role: input.role, issuedBy: input.issuedBy },
        ),
      );
    }

    const ttlSeconds = input.ttlSeconds ?? HUB_ENROLL_CODE_TTL_SECONDS;
    if (
      !Number.isInteger(ttlSeconds) ||
      ttlSeconds <= 0 ||
      ttlSeconds > HUB_ENROLL_CODE_MAX_TTL_SECONDS
    ) {
      throw new KotoTransportError(
        createKotoError(
          "invalid_request",
          `ttlSeconds must be an integer between 1 and ${HUB_ENROLL_CODE_MAX_TTL_SECONDS}`,
          false,
          { ttlSeconds, maxTtlSeconds: HUB_ENROLL_CODE_MAX_TTL_SECONDS },
        ),
      );
    }

    const nowMs = input.nowMs ?? Date.now();
    const createdAt = new Date(nowMs).toISOString();
    const expiresAtMs = nowMs + ttlSeconds * 1000;
    const expiresAt = new Date(expiresAtMs).toISOString();
    const codeId = randomUUID();
    const code = randomBytes(24).toString("base64url");
    const codeHash = sha256Hex(code);
    const label = input.label?.trim() || undefined;

    this.withTransaction(() => {
      // Prune expired unconsumed codes older than 24 hours to keep table tidy
      this.db
        .prepare("DELETE FROM enroll_codes WHERE consumed_at IS NULL AND expires_at_ms < ?")
        .run(nowMs - HUB_CLIENT_ACTION_TTL_MS);

      this.db
        .prepare(
          `INSERT INTO enroll_codes (
            code_id, code_hash, role, issued_by, label, created_at, expires_at, expires_at_ms
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          codeId,
          codeHash,
          input.role,
          input.issuedBy,
          label ?? null,
          createdAt,
          expiresAt,
          expiresAtMs,
        );
    });

    return {
      codeId,
      code,
      role: input.role,
      ...(label !== undefined ? { label } : {}),
      ttlSeconds,
      createdAt,
      expiresAt,
    };
  }

  consumeEnrollCode(input: ConsumeEnrollCodeInput): ConsumeEnrollCodeOutcome {
    this.assertOpen();
    const nowMs = input.nowMs ?? Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const codeHash = sha256Hex(input.code);

    const outcome = this.withTransaction(() => {
      const row = this.db
        .prepare(
          `SELECT code_id, code_hash, role, issued_by, label, created_at, expires_at, expires_at_ms, consumed_at, consumed_by_device_id
           FROM enroll_codes
           WHERE code_hash = ?`,
        )
        .get(codeHash) as unknown as EnrollCodeRow | undefined;

      if (row === undefined) {
        throw new KotoTransportError(
          createKotoError("unauthorized", "Invalid enrollment code", false, {
            reason: "invalid_code",
          }),
        );
      }

      if (row.consumed_at !== null) {
        throw new KotoTransportError(
          createKotoError("conflict", "Enrollment code has already been consumed", false, {
            reason: "already_consumed",
          }),
        );
      }

      if (nowMs > row.expires_at_ms) {
        throw new KotoTransportError(
          createKotoError("unauthorized", "Enrollment code has expired", false, {
            reason: "expired",
          }),
        );
      }

      if (row.role !== input.role) {
        throw new KotoTransportError(
          createKotoError(
            "forbidden",
            `Enrollment code role mismatch: expected "${row.role}", got "${input.role}"`,
            false,
            { reason: "role_mismatch" },
          ),
        );
      }

      const deviceId = input.deviceId?.trim() || randomUUID();
      const existingDevice = this.db
        .prepare("SELECT device_id FROM devices WHERE device_id = ?")
        .get(deviceId) as { device_id: string } | undefined;
      if (existingDevice !== undefined) {
        throw new KotoTransportError(
          createKotoError("conflict", `Device "${deviceId}" is already enrolled`, false, {
            reason: "device_exists",
            deviceId,
          }),
        );
      }

      const { tokenId, credential } = generateDeviceCredential(input.role);
      const credentialHash = hashDeviceCredential(credential);

      // Atomic conditional update ensures single-use consumption even under concurrent contention
      const updateResult = this.db
        .prepare(
          `UPDATE enroll_codes
           SET consumed_at = ?, consumed_by_device_id = ?
           WHERE code_id = ? AND consumed_at IS NULL`,
        )
        .run(nowIso, deviceId, row.code_id);

      if (Number(updateResult.changes) !== 1) {
        throw new KotoTransportError(
          createKotoError("conflict", "Enrollment code has already been consumed", false, {
            reason: "already_consumed",
          }),
        );
      }

      const deviceName = input.deviceName.trim() || deviceId;
      const platform = input.platform?.trim() || undefined;
      const arch = input.arch?.trim() || undefined;

      this.db
        .prepare(
          `INSERT INTO devices (
            device_id, role, name, platform, arch, token_id, credential_hash, status, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?)`,
        )
        .run(
          deviceId,
          input.role,
          deviceName,
          platform ?? null,
          arch ?? null,
          tokenId,
          credentialHash,
          nowIso,
        );

      const device = hubDeviceSummarySchema.parse({
        deviceId,
        role: input.role,
        name: deviceName,
        ...(platform !== undefined ? { platform } : {}),
        ...(arch !== undefined ? { arch } : {}),
        status: "active",
        createdAt: nowIso,
      });

      const event = this.insertEventInTx(
        "device.enrolled",
        { device: device as unknown as JsonObject },
        nowMs,
        input.role === "machine" ? deviceId : undefined,
      );
      this.pruneInTx(nowMs);

      return { device, credential, event };
    });

    this.latestSeq = outcome.event.seq;
    return outcome;
  }

  verifyDeviceCredential(credential: string): HubDeviceSummary | null {
    this.assertOpen();
    const parsed = parseCredentialTokenId(credential);
    if (parsed === null) {
      return null;
    }

    const row = this.db
      .prepare(
        `SELECT device_id, role, name, platform, arch, token_id, credential_hash, status, created_at, last_seen_at, revoked_at
         FROM devices
         WHERE token_id = ? AND status = 'active'`,
      )
      .get(parsed.tokenId) as unknown as DeviceRow | undefined;

    if (row === undefined) {
      return null;
    }

    const expectedPrefix = row.role === "client" ? "c" : "m";
    if (parsed.rolePrefix !== expectedPrefix) {
      return null;
    }

    if (!verifyDeviceCredentialHash(credential, row.credential_hash)) {
      return null;
    }

    return this.rowToDeviceSummary(row);
  }

  touchDeviceLastSeen(deviceId: string, nowMs: number = Date.now()): void {
    this.assertOpen();
    const nowIso = new Date(nowMs).toISOString();
    this.db
      .prepare("UPDATE devices SET last_seen_at = ? WHERE device_id = ?")
      .run(nowIso, deviceId);
  }

  isActiveDevice(deviceId: string) {
    this.assertOpen();
    return !!this.db
      .prepare("SELECT 1 FROM devices WHERE device_id = ? AND status = 'active'")
      .get(deviceId);
  }

  revokeDevice(deviceId: string, nowMs: number = Date.now()): boolean {
    this.assertOpen();
    const nowIso = new Date(nowMs).toISOString();
    const revoked = this.withTransaction(() => {
      const res = this.db
        .prepare("UPDATE devices SET status = 'revoked', revoked_at = ? WHERE device_id = ?")
        .run(nowIso, deviceId);
      // Automatically clean up all APNs device tokens, push profiles & Live Activities bound to the revoked credential (#55, #180, #181)
      this.db.prepare("DELETE FROM apns_device_tokens WHERE device_id = ?").run(deviceId);
      this.db.prepare("DELETE FROM apns_device_push_profiles WHERE device_id = ?").run(deviceId);
      this.db.prepare("DELETE FROM apns_live_activities WHERE device_id = ?").run(deviceId);
      return Number(res.changes) > 0;
    });
    if (revoked) this.onDeviceRevoked?.(deviceId);
    return revoked;
  }

  listDevices(): HubDeviceSummary[] {
    this.assertOpen();
    const rows = this.db
      .prepare(
        `SELECT device_id, role, name, platform, arch, token_id, credential_hash, status, created_at, last_seen_at, revoked_at
         FROM devices
         ORDER BY created_at ASC, device_id ASC`,
      )
      .all() as unknown as DeviceRow[];
    return rows.map((row) => this.rowToDeviceSummary(row));
  }

  upsertMachine(machine: MachineState, nowMs: number = Date.now()): void {
    this.assertOpen();
    this.upsertMachineInTx(machine, nowMs);
  }

  upsertProject(project: Project, nowMs: number = Date.now()): void {
    this.assertOpen();
    this.upsertProjectInTx(project, nowMs);
  }

  upsertSession(session: CodingSession, nowMs: number = Date.now()): void {
    this.assertOpen();
    this.withTransaction(() => {
      this.upsertSessionInTx(session, nowMs);
    });
  }

  getMachine(machineId: string): MachineState | undefined {
    this.assertOpen();
    const row = this.db
      .prepare("SELECT state_json FROM machines WHERE machine_id = ?")
      .get(machineId) as { state_json: string } | undefined;
    return row !== undefined ? machineStateSchema.parse(JSON.parse(row.state_json)) : undefined;
  }

  getProject(projectId: string): Project | undefined {
    this.assertOpen();
    const row = this.db
      .prepare("SELECT project_json FROM projects WHERE project_id = ?")
      .get(projectId) as { project_json: string } | undefined;
    return row !== undefined ? projectSchema.parse(JSON.parse(row.project_json)) : undefined;
  }

  getSession(sessionId: string): CodingSession | undefined {
    this.assertOpen();
    const row = this.db
      .prepare("SELECT session_json FROM coding_sessions WHERE session_id = ?")
      .get(sessionId) as { session_json: string } | undefined;
    return row !== undefined ? codingSessionSchema.parse(JSON.parse(row.session_json)) : undefined;
  }

  getProjectMachineId(projectId: string): string | undefined {
    this.assertOpen();
    const row = this.db
      .prepare("SELECT machine_id FROM projects WHERE project_id = ?")
      .get(projectId) as { machine_id: string } | undefined;
    return row?.machine_id;
  }

  getSessionMachineId(sessionId: string): string | undefined {
    this.assertOpen();
    const row = this.db
      .prepare("SELECT machine_id FROM coding_sessions WHERE session_id = ?")
      .get(sessionId) as { machine_id: string } | undefined;
    return row?.machine_id;
  }

  markAllMachinesOfflineOnBoot(nowMs: number = Date.now()): void {
    this.assertOpen();
    const nowIso = new Date(nowMs).toISOString();
    this.withTransaction(() => {
      const rows = this.db
        .prepare("SELECT machine_id, state_json FROM machines")
        .all() as unknown as Array<{ machine_id: string; state_json: string }>;
      for (const row of rows) {
        const parsed = machineStateSchema.parse(JSON.parse(row.state_json));
        if (parsed.status !== "offline") {
          const updated: MachineState = { ...parsed, status: "offline" };
          this.db
            .prepare("UPDATE machines SET state_json = ?, updated_at = ? WHERE machine_id = ?")
            .run(JSON.stringify(updated), nowIso, row.machine_id);
        }
      }
    });
  }

  setMachineStatus(
    machineId: string,
    status: MachineStatus,
    nowMs: number = Date.now(),
  ): { readonly machine: MachineState; readonly events: readonly EventFrame[] } | null {
    this.assertOpen();
    const outcome = this.withTransaction(() => {
      const existing = this.getMachine(machineId);
      if (existing === undefined) {
        return null;
      }
      const prevStatus = existing.status;
      const updated: MachineState = machineStateSchema.parse({ ...existing, status });
      this.upsertMachineInTx(updated, nowMs);

      const events: EventFrame[] = [];
      if (status === "offline" && prevStatus !== "offline") {
        events.push(
          this.insertEventInTx(
            "machine.disconnected",
            { machine: updated as unknown as JsonObject },
            nowMs,
            machineId,
          ),
        );
      }
      if (prevStatus !== status) {
        events.push(
          this.insertEventInTx(
            "machine.status_changed",
            { machine: updated as unknown as JsonObject },
            nowMs,
            machineId,
          ),
        );
      }
      if (events.length > 0) {
        this.pruneInTx(nowMs);
      }
      return { machine: updated, events };
    });

    if (outcome !== null && outcome.events.length > 0) {
      const last = outcome.events[outcome.events.length - 1];
      if (last !== undefined) {
        this.latestSeq = last.seq;
      }
    }
    return outcome;
  }

  applyMachineSyncHello(
    input: HubMachineSyncHelloParams,
    nowMs: number = Date.now(),
  ): MachineSyncHelloOutcome {
    this.assertOpen();
    const nowIso = new Date(nowMs).toISOString();
    const machineId = input.machine.machineId;

    const outcome = this.withTransaction(() => {
      const prevMachine = this.getMachine(machineId);
      const updatedMachine = this.upsertMachineInTx(input.machine, nowMs);

      const broadcastEvents: EventFrame[] = [];
      const deletedPendingRuntimeRequests: IndexedRuntimeRequestRecord[] = [];

      // Reconcile projects strictly bound to (machineId, rootPath)
      const incomingProjectIds = new Set(input.projects.map((p) => p.projectId));
      const existingProjects = this.db
        .prepare("SELECT project_id, project_json FROM projects WHERE machine_id = ?")
        .all(machineId) as unknown as Array<{ project_id: string; project_json: string }>;
      const existingProjectMap = new Map<string, Project>();
      for (const row of existingProjects) {
        existingProjectMap.set(row.project_id, projectSchema.parse(JSON.parse(row.project_json)));
      }

      for (const project of input.projects) {
        if (project.machineId !== machineId) {
          continue;
        }
        const prev = existingProjectMap.get(project.projectId);
        if (!this.upsertProjectInTx(project, nowMs, machineId)) {
          continue;
        }
        if (prev === undefined) {
          broadcastEvents.push(
            this.insertEventInTx(
              "project.registered",
              { project: project as unknown as JsonObject },
              nowMs,
              machineId,
            ),
          );
        } else if (JSON.stringify(prev) !== JSON.stringify(project)) {
          broadcastEvents.push(
            this.insertEventInTx(
              "project.updated",
              { project: project as unknown as JsonObject },
              nowMs,
              machineId,
            ),
          );
        }
      }
      for (const [oldProjectId, oldProject] of existingProjectMap) {
        if (!incomingProjectIds.has(oldProjectId)) {
          if (this.deleteProjectInTx(oldProjectId, machineId, deletedPendingRuntimeRequests)) {
            broadcastEvents.push(
              this.insertEventInTx(
                "project.removed",
                {
                  projectId: oldProject.projectId,
                  machineId: oldProject.machineId,
                  rootPath: oldProject.rootPath,
                },
                nowMs,
                machineId,
              ),
            );
          }
        }
      }

      // Reconcile sessions for this machine
      const incomingSessionIds = new Set(input.sessions.map((s) => s.sessionId));
      const existingSessions = this.db
        .prepare("SELECT session_id, session_json FROM coding_sessions WHERE machine_id = ?")
        .all(machineId) as unknown as Array<{ session_id: string; session_json: string }>;
      const existingSessionMap = new Map<string, CodingSession>();
      for (const row of existingSessions) {
        existingSessionMap.set(
          row.session_id,
          codingSessionSchema.parse(JSON.parse(row.session_json)),
        );
      }

      for (const session of input.sessions) {
        if (session.machineId !== machineId) {
          continue;
        }
        const prev = existingSessionMap.get(session.sessionId);
        if (!this.upsertSessionInTx(session, nowMs, machineId)) {
          continue;
        }
        if (prev === undefined) {
          broadcastEvents.push(
            this.insertEventInTx(
              "session.created",
              { session: session as unknown as JsonObject },
              nowMs,
              machineId,
            ),
          );
        } else if (JSON.stringify(prev) !== JSON.stringify(session)) {
          broadcastEvents.push(
            this.insertEventInTx(
              "session.updated",
              { session: session as unknown as JsonObject },
              nowMs,
              machineId,
            ),
          );
        }
      }
      for (const [oldSessionId, oldSession] of existingSessionMap) {
        if (!incomingSessionIds.has(oldSessionId)) {
          if (this.deleteSessionInTx(oldSessionId, machineId, deletedPendingRuntimeRequests)) {
            broadcastEvents.push(
              this.insertEventInTx(
                "session.deleted",
                {
                  sessionId: oldSession.sessionId,
                  projectId: oldSession.projectId,
                  machineId: oldSession.machineId,
                },
                nowMs,
                machineId,
              ),
            );
          }
        }
      }

      // Upsert compact diff summaries if supplied
      if (input.diffSummaries !== undefined) {
        for (const summary of input.diffSummaries) {
          if (summary.machineId === machineId) {
            this.upsertDiffSummaryInTx(summary, machineId);
          }
        }
      }

      // Evaluate machine epoch & cursor continuity (also handles Hub epoch rotation after restore!)
      const cursorRow = this.db
        .prepare(
          `SELECT machine_id, machine_epoch_id, acked_machine_seq, hub_epoch_id, updated_at
           FROM machine_cursors WHERE machine_id = ?`,
        )
        .get(machineId) as unknown as MachineCursorRow | undefined;

      let ackedMachineSeq = 0;
      let needsFullBackfill = false;
      const ackedSessionSeqs: Record<string, number> = {};

      if (
        cursorRow === undefined ||
        cursorRow.machine_epoch_id !== input.epochId ||
        cursorRow.hub_epoch_id !== this.epochId
      ) {
        needsFullBackfill = true;
        if (cursorRow !== undefined && cursorRow.machine_epoch_id !== input.epochId) {
          // Machine rotated epoch (e.g., DB reset): clear stale epoch dedupe records
          this.db
            .prepare("DELETE FROM machine_ingested_events WHERE machine_id = ? AND epoch_id != ?")
            .run(machineId, input.epochId);
        }
        // Reset session cursors on full backfill so duplicate/new replay advances them cleanly
        this.db.prepare("DELETE FROM machine_session_cursors WHERE machine_id = ?").run(machineId);
        this.db
          .prepare(
            `INSERT OR REPLACE INTO machine_cursors (
              machine_id, machine_epoch_id, acked_machine_seq, hub_epoch_id, updated_at
            ) VALUES (?, ?, ?, ?, ?)`,
          )
          .run(machineId, input.epochId, 0, this.epochId, nowIso);
      } else {
        ackedMachineSeq = cursorRow.acked_machine_seq;
        const sessionCursorRows = this.db
          .prepare(
            `SELECT session_id, acked_session_seq
             FROM machine_session_cursors
             WHERE machine_id = ? AND machine_epoch_id = ?`,
          )
          .all(machineId, input.epochId) as unknown as MachineSessionCursorRow[];
        for (const row of sessionCursorRows) {
          ackedSessionSeqs[row.session_id] = row.acked_session_seq;
        }
      }

      // Broadcast online presence transition over hubSeq
      broadcastEvents.push(
        this.insertEventInTx(
          "machine.connected",
          { machine: updatedMachine as unknown as JsonObject },
          nowMs,
          machineId,
        ),
      );
      if (prevMachine === undefined || prevMachine.status !== updatedMachine.status) {
        broadcastEvents.push(
          this.insertEventInTx(
            "machine.status_changed",
            { machine: updatedMachine as unknown as JsonObject },
            nowMs,
            machineId,
          ),
        );
      }
      this.pruneInTx(nowMs);

      const latestHubSeq =
        broadcastEvents.length > 0
          ? (broadcastEvents[broadcastEvents.length - 1]?.seq ?? this.latestSeq)
          : this.latestSeq;

      const result = hubMachineSyncHelloResultSchema.parse({
        hubEpochId: this.epochId,
        hubSeq: latestHubSeq,
        machineEpochId: input.epochId,
        ackedMachineSeq,
        ackedSessionSeqs,
        needsFullBackfill,
      });

      return { result, broadcastEvents, deletedPendingRuntimeRequests };
    });

    if (outcome.broadcastEvents.length > 0) {
      const last = outcome.broadcastEvents[outcome.broadcastEvents.length - 1];
      if (last !== undefined) {
        this.latestSeq = last.seq;
      }
    }
    return outcome;
  }

  stageContentPart(uploadId: string, index: number, bytes: Buffer) {
    this.assertOpen();
    this.db
      .prepare("INSERT INTO transcript_parts (upload_id, part, data) VALUES (?, ?, ?)")
      .run(uploadId, index, bytes);
  }

  discardContentParts(uploadId: string) {
    if (!this.closed)
      this.db
        .prepare("DELETE FROM transcript_parts WHERE upload_id = ? AND transcript_id IS NULL")
        .run(uploadId);
  }

  readContentPart(
    machineId: string,
    sessionId: string,
    epochId: string,
    seq: number,
    index: number,
  ) {
    this.assertOpen();
    const row = this.db
      .prepare(`
      SELECT p.data FROM session_transcript_events e JOIN transcript_parts p ON p.transcript_id = e.id
      WHERE e.machine_id = ? AND e.session_id = ? AND e.epoch_id = ? AND e.session_seq = ? AND p.part = ?
    `)
      .get(machineId, sessionId, epochId, seq, index) as { data: Uint8Array } | undefined;
    if (!row)
      throw new KotoTransportError(createKotoError("not_found", "找不到这段会话内容", false));
    return { data: Buffer.from(row.data).toString("base64") };
  }

  applyMachineSyncBatch(
    input: HubMachineSyncBatchParams,
    nowMs: number = Date.now(),
    contentUploadId?: string,
  ): MachineSyncBatchOutcome {
    this.assertOpen();
    const nowIso = new Date(nowMs).toISOString();
    const machineId = input.machineId;

    const outcome = this.withTransaction(() => {
      const broadcastEvents: EventFrame[] = [];
      const liveCreatedById = new Map<string, IndexedRuntimeRequestRecord>();
      const resolvedById = new Map<string, IndexedRuntimeRequestRecord>();
      const deletedPendingById = new Map<string, IndexedRuntimeRequestRecord>();
      const rawLiveTurnTerminalEvents: LiveSessionTurnTerminalEvent[] = [];
      let acceptedCount = 0;
      let duplicateCount = 0;

      if (input.machine !== undefined && input.machine.machineId === machineId) {
        const prev = this.getMachine(machineId);
        const updated = this.upsertMachineInTx(input.machine, nowMs);
        if (
          prev !== undefined &&
          (prev.status !== updated.status || prev.formFactor !== updated.formFactor)
        ) {
          broadcastEvents.push(
            this.insertEventInTx(
              "machine.status_changed",
              { machine: updated as unknown as JsonObject },
              nowMs,
              machineId,
            ),
          );
        }
      }

      if (input.projects !== undefined) {
        for (const project of input.projects) {
          if (project.machineId === machineId) {
            this.upsertProjectInTx(project, nowMs, machineId);
          }
        }
      }

      if (input.sessions !== undefined) {
        for (const session of input.sessions) {
          if (session.machineId === machineId) {
            this.upsertSessionInTx(session, nowMs, machineId);
          }
        }
      }

      const cursorRow = this.db
        .prepare(
          `SELECT acked_machine_seq, machine_epoch_id FROM machine_cursors WHERE machine_id = ?`,
        )
        .get(machineId) as { acked_machine_seq: number; machine_epoch_id: string } | undefined;
      let ackedMachineSeq =
        cursorRow !== undefined && cursorRow.machine_epoch_id === input.epochId
          ? cursorRow.acked_machine_seq
          : 0;

      const ackedSessionSeqs: Record<string, number> = {};
      const existingSessionCursors = this.db
        .prepare(
          `SELECT session_id, acked_session_seq
           FROM machine_session_cursors
           WHERE machine_id = ? AND machine_epoch_id = ?`,
        )
        .all(machineId, input.epochId) as unknown as MachineSessionCursorRow[];
      for (const row of existingSessionCursors) {
        ackedSessionSeqs[row.session_id] = row.acked_session_seq;
      }

      for (const frame of input.events) {
        let parsedChannel: ReturnType<typeof parseLogicalChannel>;
        try {
          parsedChannel = parseLogicalChannel(frame.channel);
        } catch {
          continue;
        }

        if (parsedChannel.kind === "events") {
          const insertRes = this.db
            .prepare(
              `INSERT OR IGNORE INTO machine_ingested_events (
                machine_id, epoch_id, seq, event, received_at
              ) VALUES (?, ?, ?, ?, ?)`,
            )
            .run(machineId, frame.epochId, frame.seq, frame.event, nowIso);

          if (frame.epochId === input.epochId) {
            ackedMachineSeq = Math.max(ackedMachineSeq, frame.seq);
          }

          if (Number(insertRes.changes) === 0) {
            duplicateCount += 1;
            continue;
          }
          acceptedCount += 1;

          const deletedInEvent: IndexedRuntimeRequestRecord[] = [];
          this.applyGlobalMachineEventInTx(
            machineId,
            frame,
            nowMs,
            broadcastEvents,
            input.priority,
            deletedInEvent,
          );
          for (const deletedReq of deletedInEvent) {
            liveCreatedById.delete(deletedReq.requestId);
            if (!resolvedById.has(deletedReq.requestId)) {
              deletedPendingById.set(deletedReq.requestId, deletedReq);
            }
          }
        } else if (parsedChannel.kind === "session") {
          const sessionId = parsedChannel.sessionId;
          const applyOutcome = this.applySessionEventInTx(machineId, sessionId, frame, nowMs);
          if (applyOutcome.status === "rejected") {
            continue;
          }

          if (contentUploadId && applyOutcome.status === "inserted") {
            this.db
              .prepare(`
              UPDATE transcript_parts SET transcript_id = (
                SELECT id FROM session_transcript_events
                WHERE machine_id = ? AND session_id = ? AND epoch_id = ? AND session_seq = ?
              ) WHERE upload_id = ? AND transcript_id IS NULL
            `)
              .run(machineId, sessionId, frame.epochId, frame.seq, contentUploadId);
          }
          const currentSessionAck = ackedSessionSeqs[sessionId] ?? 0;
          if (frame.epochId === input.epochId) {
            const nextSessionAck = Math.max(currentSessionAck, frame.seq);
            if (nextSessionAck > currentSessionAck) {
              ackedSessionSeqs[sessionId] = nextSessionAck;
              this.db
                .prepare(
                  `INSERT OR REPLACE INTO machine_session_cursors (
                    machine_id, session_id, machine_epoch_id, acked_session_seq, updated_at
                  ) VALUES (?, ?, ?, ?, ?)`,
                )
                .run(machineId, sessionId, input.epochId, nextSessionAck, nowIso);
            }
          }

          if (applyOutcome.status === "duplicate") {
            duplicateCount += 1;
            continue;
          }
          acceptedCount += 1;

          // Only an actual reply can be acknowledged by a reader. In particular,
          // approval-only and empty turns have no visible text to mark as read.
          if (
            frame.event === "session.turn.completed" &&
            frame.epochId === input.epochId &&
            typeof frame.payload.turnId === "string" &&
            this.db
              .prepare(`SELECT 1 FROM session_transcript_events
              WHERE machine_id=? AND session_id=? AND epoch_id=? AND turn_id=?
              AND event='session.assistant_message' AND text_content <> '' LIMIT 1`)
              .get(machineId, sessionId, input.epochId, frame.payload.turnId)
          ) {
            const updated = this.db
              .prepare(`INSERT INTO read_progress(machine_id,session_id,epoch_id,completed_seq)
              VALUES (?,?,?,?) ON CONFLICT(machine_id,session_id,epoch_id) DO UPDATE
              SET completed_seq=excluded.completed_seq WHERE completed_seq<excluded.completed_seq`)
              .run(machineId, sessionId, frame.epochId, frame.seq);
            if (updated.changes) {
              const progress = this.readProgress(sessionId)[0];
              if (progress)
                broadcastEvents.push(this.insertEventInTx("read.updated", progress, nowMs));
            }
          }

          if (frame.event === "session.turn.queued" && !isSubagentPayload(frame.payload)) {
            const sess = this.getSession(sessionId);
            if (sess !== undefined && sess.status !== "settled" && sess.status !== "archived") {
              const existingState = this.db
                .prepare("SELECT phase FROM session_activity_states WHERE row_key = ?")
                .get(`session:${sessionId}`) as { phase: string } | undefined;
              if (
                existingState === undefined ||
                existingState.phase === "completed" ||
                existingState.phase === "failed" ||
                existingState.phase === "starting"
              ) {
                const queuedAt =
                  typeof frame.payload.queuedAt === "string"
                    ? frame.payload.queuedAt
                    : frame.timestamp;
                this.upsertCodingSessionActivityStateInTx({
                  machineId,
                  sessionId,
                  projectId: sess.projectId,
                  title: sess.title,
                  phase: "starting",
                  timestampIso: queuedAt,
                  ttlMs: ACTIVITY_RUNNING_TTL_MS,
                  nowMs,
                });
              }
            }
          } else if (frame.event === "session.turn.started" && !isSubagentPayload(frame.payload)) {
            const sess = this.getSession(sessionId);
            if (sess !== undefined && sess.status !== "settled" && sess.status !== "archived") {
              const startedAt =
                typeof frame.payload.startedAt === "string"
                  ? frame.payload.startedAt
                  : frame.timestamp;
              this.upsertCodingSessionActivityStateInTx({
                machineId,
                sessionId,
                projectId: sess.projectId,
                title: sess.title,
                phase: "running",
                timestampIso: startedAt,
                ttlMs: ACTIVITY_RUNNING_TTL_MS,
                nowMs,
              });
            }
          } else if (
            frame.event === "session.turn.cancelled" ||
            frame.event === "session.turn.interrupted"
          ) {
            this.db
              .prepare("DELETE FROM session_activity_states WHERE row_key = ?")
              .run(`session:${sessionId}`);
          } else if (
            frame.event === "session.turn.completed" ||
            frame.event === "session.turn.failed"
          ) {
            const parsedEnded = sessionTurnEndedPayloadSchema.safeParse(frame.payload);
            const turnId = parsedEnded.success
              ? parsedEnded.data.turnId
              : typeof frame.payload.turnId === "string"
                ? frame.payload.turnId
                : undefined;
            if (turnId !== undefined && turnId.length > 0) {
              const isSubagent = isSubagentPayload(frame.payload);
              const status = parsedEnded.success
                ? parsedEnded.data.status
                : typeof frame.payload.status === "string"
                  ? frame.payload.status
                  : frame.event === "session.turn.failed"
                    ? "failed"
                    : "completed";
              const stopReason = parsedEnded.success
                ? parsedEnded.data.stopReason
                : typeof frame.payload.stopReason === "string"
                  ? frame.payload.stopReason
                  : undefined;
              const completedAt = parsedEnded.success
                ? parsedEnded.data.completedAt
                : typeof frame.payload.completedAt === "string"
                  ? frame.payload.completedAt
                  : frame.timestamp;
              const hasVisibleAssistantReply =
                frame.event === "session.turn.completed"
                  ? this.hasVisibleMainAssistantReplyInTx(
                      machineId,
                      sessionId,
                      frame.epochId,
                      turnId,
                    )
                  : false;

              const sess = this.getSession(sessionId);
              const projectId =
                sess?.projectId ??
                (typeof frame.payload.projectId === "string" ? frame.payload.projectId : "unknown");

              if (
                !isSubagent &&
                sess !== undefined &&
                sess.status !== "settled" &&
                sess.status !== "archived"
              ) {
                if (frame.event === "session.turn.failed") {
                  this.upsertCodingSessionActivityStateInTx({
                    machineId,
                    sessionId,
                    projectId,
                    title: sess.title,
                    phase: "failed",
                    timestampIso: completedAt,
                    ttlMs: this.activityTerminalTtlMs,
                    nowMs,
                  });
                } else if (
                  status !== "cancelled" &&
                  status !== "interrupted" &&
                  !isManualStopReason(stopReason) &&
                  hasVisibleAssistantReply
                ) {
                  this.upsertCodingSessionActivityStateInTx({
                    machineId,
                    sessionId,
                    projectId,
                    title: sess.title,
                    phase: "completed",
                    timestampIso: completedAt,
                    ttlMs: this.activityTerminalTtlMs,
                    nowMs,
                  });
                } else {
                  this.db
                    .prepare(
                      `DELETE FROM session_activity_states
                       WHERE row_key = ? AND phase IN ('running', 'starting')`,
                    )
                    .run(`session:${sessionId}`);
                }
              }

              if (input.priority === "live") {
                rawLiveTurnTerminalEvents.push({
                  eventKind:
                    frame.event === "session.turn.failed" ? "turn_failed" : "turn_completed",
                  machineId,
                  projectId,
                  sessionId,
                  turnId,
                  status,
                  ...(stopReason !== undefined ? { stopReason } : {}),
                  completedAt,
                  hasVisibleAssistantReply,
                  isSubagent,
                });
              }
            }
          }
          if (applyOutcome.runtimeRequestEvent !== undefined) {
            const rrEvent = applyOutcome.runtimeRequestEvent;
            if (rrEvent.kind === "created" && rrEvent.record.request.status === "pending") {
              // Strictly gate APNs alert pushes to live batches (NEVER push backfill creations!)
              if (input.priority === "live" && !resolvedById.has(rrEvent.record.requestId)) {
                liveCreatedById.set(rrEvent.record.requestId, rrEvent.record);
              }
            } else if (rrEvent.kind === "resolved") {
              // Collect resolutions across BOTH live and backfill batches so previously pushed
              // live alerts resolved while offline are withdrawn via apns-collapse-id.
              liveCreatedById.delete(rrEvent.record.requestId);
              deletedPendingById.delete(rrEvent.record.requestId);
              resolvedById.set(rrEvent.record.requestId, rrEvent.record);
            }
          }
        }
      }

      this.db
        .prepare(
          `INSERT OR REPLACE INTO machine_cursors (
            machine_id, machine_epoch_id, acked_machine_seq, hub_epoch_id, updated_at
          ) VALUES (?, ?, ?, ?, ?)`,
        )
        .run(machineId, input.epochId, ackedMachineSeq, this.epochId, nowIso);

      if (broadcastEvents.length > 0) {
        this.pruneInTx(nowMs);
      }

      const latestHubSeq =
        broadcastEvents.length > 0
          ? (broadcastEvents[broadcastEvents.length - 1]?.seq ?? this.latestSeq)
          : this.latestSeq;

      const result = hubMachineSyncBatchResultSchema.parse({
        acceptedCount,
        duplicateCount,
        ackedMachineSeq,
        ackedSessionSeqs,
        hubEpochId: this.epochId,
        hubSeq: latestHubSeq,
      });

      const liveTurnTerminalEvents = rawLiveTurnTerminalEvents.filter((ev) => {
        const currentSession = this.getSession(ev.sessionId);
        if (currentSession === undefined) {
          return false;
        }
        return currentSession.status !== "settled" && currentSession.status !== "archived";
      });

      return {
        result,
        broadcastEvents,
        liveRuntimeRequestsCreated: [...liveCreatedById.values()],
        runtimeRequestsResolved: [...resolvedById.values()],
        deletedPendingRuntimeRequests: [...deletedPendingById.values()],
        liveTurnTerminalEvents,
      };
    });

    if (outcome.broadcastEvents.length > 0) {
      const last = outcome.broadcastEvents[outcome.broadcastEvents.length - 1];
      if (last !== undefined) {
        this.latestSeq = last.seq;
      }
    }
    return outcome;
  }

  listMachines(params?: HubMachinesListParams): HubMachinesListResult {
    this.assertOpen();
    const excluded =
      params?.excludeMachineIds !== undefined && params.excludeMachineIds.length > 0
        ? new Set(params.excludeMachineIds)
        : null;
    const rows = this.db
      .prepare("SELECT state_json FROM machines ORDER BY machine_id ASC")
      .all() as unknown as Array<{ state_json: string }>;
    const machines = rows
      .map((row) => machineStateSchema.parse(JSON.parse(row.state_json)))
      .filter((m) => excluded === null || !excluded.has(m.machineId))
      .filter((m) => params?.status === undefined || m.status === params.status);

    return hubMachinesListResultSchema.parse({
      machines,
      epochId: this.epochId,
      hubSeq: this.latestSeq,
    });
  }

  listProjects(params?: HubProjectsListParams): HubProjectsListResult {
    this.assertOpen();
    const excluded =
      params?.excludeMachineIds !== undefined && params.excludeMachineIds.length > 0
        ? new Set(params.excludeMachineIds)
        : null;

    const conditions: string[] = [];
    const sqlParams: Array<string> = [];
    if (params?.machineId !== undefined) {
      conditions.push("machine_id = ?");
      sqlParams.push(params.machineId);
    }
    if (params?.repoIdentity !== undefined) {
      conditions.push("repo_identity = ?");
      sqlParams.push(params.repoIdentity);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const rows = this.db
      .prepare(
        `SELECT project_json FROM projects ${whereClause} ORDER BY machine_id ASC, root_path ASC`,
      )
      .all(...sqlParams) as unknown as Array<{ project_json: string }>;

    const projects = rows
      .map((row) => projectSchema.parse(JSON.parse(row.project_json)))
      .filter((p) => excluded === null || !excluded.has(p.machineId));

    // Soft-aggregate projects sharing derived repoIdentity across machines (ADR-0002)
    const groupMap = new Map<string, Project[]>();
    for (const project of projects) {
      if (project.repoIdentity !== undefined && project.repoIdentity.length > 0) {
        const list = groupMap.get(project.repoIdentity) ?? [];
        list.push(project);
        groupMap.set(project.repoIdentity, list);
      }
    }

    const repoGroups: HubRepoGroup[] = [...groupMap.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([repoIdentity, groupedProjects]) => ({
        repoIdentity,
        projects: groupedProjects,
        machineIds: [...new Set(groupedProjects.map((p) => p.machineId))].sort(),
      }));

    return hubProjectsListResultSchema.parse({
      projects,
      repoGroups,
      epochId: this.epochId,
      hubSeq: this.latestSeq,
    });
  }

  listSessions(params?: HubSessionsListParams): HubSessionsListResult {
    this.assertOpen();
    const excluded =
      params?.excludeMachineIds !== undefined && params.excludeMachineIds.length > 0
        ? new Set(params.excludeMachineIds)
        : null;

    let rows: Array<{ session_json: string }>;
    if (params?.repoIdentity !== undefined) {
      rows = this.db
        .prepare(
          `SELECT cs.session_json
           FROM coding_sessions cs
           INNER JOIN projects p ON p.project_id = cs.project_id
           WHERE p.repo_identity = ?
           ORDER BY cs.updated_at DESC, cs.session_id ASC`,
        )
        .all(params.repoIdentity) as unknown as Array<{ session_json: string }>;
    } else {
      rows = this.db
        .prepare(
          "SELECT session_json FROM coding_sessions ORDER BY updated_at DESC, session_id ASC",
        )
        .all() as unknown as Array<{ session_json: string }>;
    }

    const filtered = rows
      .map((row) => codingSessionSchema.parse(JSON.parse(row.session_json)))
      .filter((s) => excluded === null || !excluded.has(s.machineId))
      .filter((s) => params?.machineId === undefined || s.machineId === params.machineId)
      .filter((s) => params?.projectId === undefined || s.projectId === params.projectId)
      .filter((s) => params?.status === undefined || s.status === params.status);

    const totalCount = filtered.length;
    const offset = params?.offset ?? 0;
    const limit = params?.limit ?? 100;
    const page = filtered.slice(offset, offset + limit);

    return hubSessionsListResultSchema.parse({
      sessions: page,
      totalCount,
      epochId: this.epochId,
      hubSeq: this.latestSeq,
    });
  }

  /**
   * Dedicated SQL query for live situation snapshots: filters out `settled` and `archived`
   * Coding Sessions directly in SQL so large historical session logs NEVER truncate or
   * undercount active, attention, or approval-pending sessions.
   */
  getSituationSessions(limits?: {
    readonly active?: number;
    readonly attention?: number;
    readonly pendingApproval?: number;
  }): ActiveSituationSessionsResult {
    this.assertOpen();
    const activeLimit = limits?.active ?? 10;
    const attentionLimit = limits?.attention ?? 10;
    const pendingLimit = limits?.pendingApproval ?? 10;

    const countsRow = this.db
      .prepare(
        `SELECT
           COALESCE(SUM(CASE
             WHEN json_extract(session_json, '$.status') = 'awaiting_approval'
               OR COALESCE(json_extract(session_json, '$.pendingRuntimeRequestCount'), 0) > 0
             THEN 1 ELSE 0 END), 0) AS pending_approval_count,
           COALESCE(SUM(CASE
             WHEN json_extract(session_json, '$.status') IN ('failed', 'interrupted')
               AND COALESCE(json_extract(session_json, '$.pendingRuntimeRequestCount'), 0) <= 0
             THEN 1 ELSE 0 END), 0) AS attention_count,
           COALESCE(SUM(CASE
             WHEN json_extract(session_json, '$.status') IN ('running', 'idle')
               AND COALESCE(json_extract(session_json, '$.pendingRuntimeRequestCount'), 0) <= 0
             THEN 1 ELSE 0 END), 0) AS active_count
         FROM coding_sessions
         WHERE json_extract(session_json, '$.status') NOT IN ('settled', 'archived')`,
      )
      .get() as unknown as {
      pending_approval_count: number;
      attention_count: number;
      active_count: number;
    };

    const machineActiveRows = this.db
      .prepare(
        `SELECT machine_id, COUNT(*) AS cnt
         FROM coding_sessions
         WHERE json_extract(session_json, '$.status') IN ('running', 'idle')
           AND COALESCE(json_extract(session_json, '$.pendingRuntimeRequestCount'), 0) <= 0
         GROUP BY machine_id`,
      )
      .all() as unknown as Array<{ machine_id: string; cnt: number }>;
    const activeSessionCountByMachine = new Map<string, number>();
    for (const row of machineActiveRows) {
      activeSessionCountByMachine.set(row.machine_id, row.cnt);
    }

    const pendingRows = this.db
      .prepare(
        `SELECT session_json
         FROM coding_sessions
         WHERE json_extract(session_json, '$.status') NOT IN ('settled', 'archived')
           AND (
             json_extract(session_json, '$.status') = 'awaiting_approval'
             OR COALESCE(json_extract(session_json, '$.pendingRuntimeRequestCount'), 0) > 0
           )
         ORDER BY updated_at DESC, session_id ASC
         LIMIT ?`,
      )
      .all(pendingLimit) as unknown as Array<{ session_json: string }>;

    const attentionRows = this.db
      .prepare(
        `SELECT session_json
         FROM coding_sessions
         WHERE json_extract(session_json, '$.status') IN ('failed', 'interrupted')
           AND COALESCE(json_extract(session_json, '$.pendingRuntimeRequestCount'), 0) <= 0
         ORDER BY updated_at DESC, session_id ASC
         LIMIT ?`,
      )
      .all(attentionLimit) as unknown as Array<{ session_json: string }>;

    const activeRows = this.db
      .prepare(
        `SELECT session_json
         FROM coding_sessions
         WHERE json_extract(session_json, '$.status') IN ('running', 'idle')
           AND COALESCE(json_extract(session_json, '$.pendingRuntimeRequestCount'), 0) <= 0
         ORDER BY updated_at DESC, session_id ASC
         LIMIT ?`,
      )
      .all(activeLimit) as unknown as Array<{ session_json: string }>;

    return {
      pendingApproval: pendingRows.map((row) =>
        codingSessionSchema.parse(JSON.parse(row.session_json)),
      ),
      attention: attentionRows.map((row) =>
        codingSessionSchema.parse(JSON.parse(row.session_json)),
      ),
      active: activeRows.map((row) => codingSessionSchema.parse(JSON.parse(row.session_json))),
      totalPendingApprovalCount: countsRow.pending_approval_count,
      totalAttentionCount: countsRow.attention_count,
      totalActiveCount: countsRow.active_count,
      activeSessionCountByMachine,
    };
  }

  searchContext(params: HubSearchParams): HubSearchResult {
    this.assertOpen();
    const matchExpr = buildFts5MatchQuery(params.query);
    const limit = params.limit ?? 20;
    const offset = params.offset ?? 0;

    const conditions = ["context_fts MATCH ?"];
    const sqlParams: Array<string | number> = [matchExpr];

    if (params.machineId !== undefined) {
      conditions.push("context_fts.machine_id = ?");
      sqlParams.push(params.machineId);
    }
    if (params.projectId !== undefined) {
      conditions.push("context_fts.project_id = ?");
      sqlParams.push(params.projectId);
    }
    if (params.repoIdentity !== undefined) {
      conditions.push("context_fts.repo_identity = ?");
      sqlParams.push(params.repoIdentity);
    }
    if (params.sessionId !== undefined) {
      conditions.push("context_fts.session_id = ?");
      sqlParams.push(params.sessionId);
    }
    if (params.scope !== undefined && params.scope !== "all") {
      conditions.push("context_fts.kind = ?");
      sqlParams.push(params.scope);
    }

    let joinSql = "";
    if (params.status !== undefined) {
      joinSql =
        "INNER JOIN coding_sessions cs ON cs.session_id = context_fts.session_id AND cs.machine_id = context_fts.machine_id";
      conditions.push("json_extract(cs.session_json, '$.status') = ?");
      sqlParams.push(params.status);
    }

    const whereSql = conditions.join(" AND ");
    const countRow = this.db
      .prepare(`SELECT COUNT(*) AS cnt FROM context_fts ${joinSql} WHERE ${whereSql}`)
      .get(...sqlParams) as { cnt: number };
    const totalCount = countRow.cnt;

    const rows = this.db
      .prepare(
        `SELECT
           context_fts.kind,
           context_fts.machine_id,
           context_fts.project_id,
           context_fts.session_id,
           context_fts.repo_identity,
           context_fts.session_title,
           context_fts.event_type,
           context_fts.session_seq,
           context_fts.diff_hash,
           context_fts.timestamp,
           snippet(context_fts, 11, '[', ']', '...', 16) AS snippet,
           bm25(context_fts) AS rank
         FROM context_fts
         ${joinSql}
         WHERE ${whereSql}
         ORDER BY bm25(context_fts) ASC, context_fts.timestamp DESC
         LIMIT ? OFFSET ?`,
      )
      .all(...sqlParams, limit, offset) as unknown as FtsSearchRow[];

    const hits: HubSearchHit[] = rows.map((row) => ({
      kind: row.kind,
      machineId: row.machine_id,
      projectId: row.project_id,
      sessionId: row.session_id,
      uri: formatKotoUri({
        kind: "session",
        machineId: row.machine_id,
        projectId: row.project_id,
        sessionId: row.session_id,
      }),
      sessionTitle: row.session_title || row.session_id,
      ...(row.repo_identity.length > 0 ? { repoIdentity: row.repo_identity } : {}),
      ...(typeof row.session_seq === "number" && row.session_seq >= 0
        ? { sessionSeq: row.session_seq }
        : {}),
      ...(row.event_type.length > 0 ? { eventType: row.event_type } : {}),
      ...(row.diff_hash.length > 0 ? { diffHash: row.diff_hash } : {}),
      snippet: row.snippet,
      timestamp: row.timestamp,
      rank: row.rank,
    }));

    return hubSearchResultSchema.parse({
      query: params.query,
      hits,
      totalCount,
      hasMore: offset + hits.length < totalCount,
      epochId: this.epochId,
    });
  }

  getSessionTranscript(
    params: HubSessionTranscriptParams,
    options?: { readonly nowMs?: number },
  ): HubSessionTranscriptResult {
    this.assertOpen();
    const nowMs = options?.nowMs ?? Date.now();
    const session = this.getSession(params.sessionId);
    const machineId = params.machineId ?? session?.machineId;
    if (machineId === undefined) {
      throw new KotoTransportError(
        createKotoError(
          "not_found",
          `Coding Session "${params.sessionId}" not found in Hub index`,
          false,
          {
            sessionId: params.sessionId,
          },
        ),
      );
    }

    const limit = params.limit ?? 50;
    const offset = params.offset ?? 0;

    const conditions = ["session_id = ?", "machine_id = ?"];
    const sqlParams: Array<string | number> = [params.sessionId, machineId];

    if (params.afterSeq !== undefined) {
      conditions.push("session_seq > ?");
      sqlParams.push(params.afterSeq);
    }
    if (params.beforeSeq !== undefined) {
      conditions.push("session_seq < ?");
      sqlParams.push(params.beforeSeq);
    }

    const whereSql = conditions.join(" AND ");
    const countRow = this.db
      .prepare(`SELECT COUNT(*) AS cnt FROM session_transcript_events WHERE ${whereSql}`)
      .get(...sqlParams) as { cnt: number };
    const totalCount = countRow.cnt;

    const rows = this.db
      .prepare(
        `SELECT machine_id, project_id, session_id, epoch_id, session_seq, event, turn_id, role, text_content, payload_json, timestamp
         FROM session_transcript_events
         WHERE ${whereSql}
         ORDER BY session_seq ASC
         LIMIT ? OFFSET ?`,
      )
      .all(...sqlParams, limit, offset) as unknown as TranscriptEventRow[];

    const parsedRows = rows.map((row) => ({
      row,
      payload: JSON.parse(row.payload_json) as JsonObject,
    }));

    const attachmentIds = new Set<string>();
    const parsedAttachmentsByRow = new Map<number, AttachmentMetadata[]>();
    for (let i = 0; i < parsedRows.length; i += 1) {
      const item = parsedRows[i];
      if (
        item === undefined ||
        (item.row.event !== "session.user_message" &&
          item.row.event !== "session.assistant_message") ||
        !Array.isArray(item.payload.attachments)
      ) {
        continue;
      }
      const validAttachments: AttachmentMetadata[] = [];
      for (const rawAtt of item.payload.attachments) {
        const res = attachmentMetadataSchema.safeParse(rawAtt);
        if (res.success) {
          validAttachments.push(res.data);
          attachmentIds.add(res.data.attachmentId);
        }
      }
      if (validAttachments.length > 0) {
        parsedAttachmentsByRow.set(i, validAttachments);
      }
    }

    const latestAttachments =
      attachmentIds.size > 0
        ? this.getAttachmentsByIds([...attachmentIds])
        : new Map<string, StoredHubAttachmentRecord>();

    const entries: HubTranscriptEntry[] = parsedRows.map(({ row, payload }, index) => {
      const parsedAttachments = parsedAttachmentsByRow.get(index);
      const hydratedPayload =
        parsedAttachments !== undefined
          ? this.hydrateTranscriptPayload(payload, parsedAttachments, latestAttachments, nowMs)
          : payload;
      return {
        sessionId: row.session_id,
        machineId: row.machine_id,
        sessionSeq: row.session_seq,
        epochId: row.epoch_id,
        event: row.event,
        ...(row.turn_id !== null ? { turnId: row.turn_id } : {}),
        ...(row.role !== null ? { role: row.role } : {}),
        ...(row.text_content !== null ? { text: row.text_content } : {}),
        payload: hydratedPayload,
        timestamp: row.timestamp,
      };
    });

    const lastEntry = entries[entries.length - 1];
    return hubSessionTranscriptResultSchema.parse({
      sessionId: params.sessionId,
      machineId,
      entries,
      totalCount,
      hasMore: offset + entries.length < totalCount,
      ...(lastEntry !== undefined ? { nextAfterSeq: lastEntry.sessionSeq } : {}),
    });
  }

  getSessionDiffSummary(params: HubSessionDiffSummaryParams): HubSessionDiffSummaryResult {
    this.assertOpen();
    const session = this.getSession(params.sessionId);
    const machineId = params.machineId ?? session?.machineId;
    if (machineId === undefined) {
      throw new KotoTransportError(
        createKotoError(
          "not_found",
          `Coding Session "${params.sessionId}" not found in Hub index`,
          false,
          {
            sessionId: params.sessionId,
          },
        ),
      );
    }

    const machine = this.getMachine(machineId);
    const machineStatus: MachineStatus = machine?.status ?? "offline";

    const row = this.db
      .prepare(
        `SELECT session_id, machine_id, project_id, diff_hash, branch, files_json, total_additions, total_deletions, updated_at
         FROM session_diff_summaries
         WHERE session_id = ? AND machine_id = ?`,
      )
      .get(params.sessionId, machineId) as unknown as DiffSummaryRow | undefined;

    const summary: HubSessionDiffSummaryRecord | undefined =
      row !== undefined
        ? hubSessionDiffSummaryRecordSchema.parse({
            sessionId: row.session_id,
            machineId: row.machine_id,
            projectId: row.project_id,
            diffHash: row.diff_hash,
            ...(row.branch !== null ? { branch: row.branch } : {}),
            files: JSON.parse(row.files_json) as unknown,
            totalAdditions: row.total_additions,
            totalDeletions: row.total_deletions,
            updatedAt: row.updated_at,
          })
        : undefined;

    return hubSessionDiffSummaryResultSchema.parse({
      ...(summary !== undefined ? { summary } : {}),
      machineStatus,
      stale: machineStatus !== "online",
    });
  }

  private upsertMachineInTx(machine: MachineState, nowMs: number): MachineState {
    const parsed = machineStateSchema.parse(machine);
    // An older daemon or a failed hardware probe must not erase a known category.
    if (!parsed.formFactor) {
      const previous = this.getMachine(parsed.machineId)?.formFactor;
      if (previous) parsed.formFactor = previous;
    }
    this.db
      .prepare(
        `INSERT OR REPLACE INTO machines (machine_id, state_json, updated_at)
         VALUES (?, ?, ?)`,
      )
      .run(parsed.machineId, JSON.stringify(parsed), new Date(nowMs).toISOString());
    return parsed;
  }

  private upsertProjectInTx(project: Project, nowMs: number, expectedMachineId?: string): boolean {
    const parsed = projectSchema.parse(project);
    if (expectedMachineId !== undefined && parsed.machineId !== expectedMachineId) {
      return false;
    }
    const existingOwner = this.db
      .prepare("SELECT machine_id FROM projects WHERE project_id = ?")
      .get(parsed.projectId) as { machine_id: string } | undefined;
    if (existingOwner !== undefined && existingOwner.machine_id !== parsed.machineId) {
      return false;
    }
    this.db
      .prepare(
        `INSERT OR REPLACE INTO projects (project_id, machine_id, root_path, repo_identity, project_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        parsed.projectId,
        parsed.machineId,
        parsed.rootPath,
        parsed.repoIdentity ?? null,
        JSON.stringify(parsed),
        new Date(nowMs).toISOString(),
      );
    return true;
  }

  private deleteProjectInTx(
    projectId: string,
    machineId: string,
    deletedPendingRuntimeRequests?: IndexedRuntimeRequestRecord[],
  ): boolean {
    const existingOwner = this.db
      .prepare("SELECT machine_id FROM projects WHERE project_id = ?")
      .get(projectId) as { machine_id: string } | undefined;
    if (existingOwner === undefined || existingOwner.machine_id !== machineId) {
      return false;
    }
    const sessionRows = this.db
      .prepare("SELECT session_id FROM coding_sessions WHERE project_id = ? AND machine_id = ?")
      .all(projectId, machineId) as unknown as Array<{ session_id: string }>;
    for (const row of sessionRows) {
      this.deleteSessionInTx(row.session_id, machineId, deletedPendingRuntimeRequests);
    }
    const res = this.db
      .prepare("DELETE FROM projects WHERE project_id = ? AND machine_id = ?")
      .run(projectId, machineId);
    return Number(res.changes) > 0;
  }

  private upsertSessionInTx(
    session: CodingSession,
    nowMs: number,
    expectedMachineId?: string,
  ): boolean {
    const parsed = codingSessionSchema.parse(session);
    if (expectedMachineId !== undefined && parsed.machineId !== expectedMachineId) {
      return false;
    }
    const existingOwner = this.db
      .prepare("SELECT machine_id FROM coding_sessions WHERE session_id = ?")
      .get(parsed.sessionId) as { machine_id: string } | undefined;
    if (existingOwner !== undefined && existingOwner.machine_id !== parsed.machineId) {
      return false;
    }
    const projectOwner = this.db
      .prepare("SELECT machine_id FROM projects WHERE project_id = ?")
      .get(parsed.projectId) as { machine_id: string } | undefined;
    if (projectOwner !== undefined && projectOwner.machine_id !== parsed.machineId) {
      return false;
    }
    this.db
      .prepare(
        `INSERT OR REPLACE INTO coding_sessions (session_id, machine_id, project_id, session_json, updated_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(
        parsed.sessionId,
        parsed.machineId,
        parsed.projectId,
        JSON.stringify(parsed),
        new Date(nowMs).toISOString(),
      );

    const project = this.getProject(parsed.projectId);
    const repoIdentity = project?.repoIdentity ?? "";
    const docKey = `session:${parsed.machineId}:${parsed.sessionId}`;
    this.db.prepare("DELETE FROM context_fts WHERE doc_key = ?").run(docKey);
    const searchableContent = [
      parsed.title,
      parsed.branch ?? "",
      parsed.harnessId,
      project?.name ?? "",
      repoIdentity,
    ]
      .filter((p) => p.length > 0)
      .join(" ");

    this.db
      .prepare(
        `INSERT INTO context_fts (
          doc_key, kind, machine_id, project_id, session_id, repo_identity,
          session_title, event_type, session_seq, diff_hash, timestamp, content
        ) VALUES (?, 'session', ?, ?, ?, ?, ?, '', NULL, '', ?, ?)`,
      )
      .run(
        docKey,
        parsed.machineId,
        parsed.projectId,
        parsed.sessionId,
        repoIdentity,
        parsed.title,
        parsed.updatedAt,
        truncateForIndex(searchableContent),
      );
    if (parsed.status === "settled" || parsed.status === "archived") {
      this.db
        .prepare("DELETE FROM session_activity_states WHERE session_id = ?")
        .run(parsed.sessionId);
    }
    return true;
  }

  private deleteSessionInTx(
    sessionId: string,
    machineId: string,
    deletedPendingRuntimeRequests?: IndexedRuntimeRequestRecord[],
  ): boolean {
    const existingOwner = this.db
      .prepare("SELECT machine_id FROM coding_sessions WHERE session_id = ?")
      .get(sessionId) as { machine_id: string } | undefined;
    if (existingOwner !== undefined && existingOwner.machine_id !== machineId) {
      return false;
    }
    if (deletedPendingRuntimeRequests !== undefined) {
      const pendingRows = this.db
        .prepare(
          `SELECT * FROM indexed_runtime_requests
           WHERE session_id = ? AND machine_id = ? AND status = 'pending'
           ORDER BY created_at ASC, request_id ASC`,
        )
        .all(sessionId, machineId) as unknown as IndexedRuntimeRequestRow[];
      for (const row of pendingRows) {
        deletedPendingRuntimeRequests.push(this.rowToIndexedRuntimeRequest(row));
      }
    }
    const sessDel = this.db
      .prepare("DELETE FROM coding_sessions WHERE session_id = ? AND machine_id = ?")
      .run(sessionId, machineId);
    const transcriptDel = this.db
      .prepare("DELETE FROM session_transcript_events WHERE session_id = ? AND machine_id = ?")
      .run(sessionId, machineId);
    const diffDel = this.db
      .prepare("DELETE FROM session_diff_summaries WHERE session_id = ? AND machine_id = ?")
      .run(sessionId, machineId);
    this.db
      .prepare("DELETE FROM machine_session_cursors WHERE session_id = ? AND machine_id = ?")
      .run(sessionId, machineId);
    this.db
      .prepare("DELETE FROM context_fts WHERE session_id = ? AND machine_id = ?")
      .run(sessionId, machineId);
    this.db
      .prepare("DELETE FROM indexed_runtime_requests WHERE session_id = ? AND machine_id = ?")
      .run(sessionId, machineId);
    this.db
      .prepare("DELETE FROM session_activity_states WHERE session_id = ? AND machine_id = ?")
      .run(sessionId, machineId);
    return (
      Number(sessDel.changes) > 0 ||
      Number(transcriptDel.changes) > 0 ||
      Number(diffDel.changes) > 0
    );
  }

  private upsertDiffSummaryInTx(
    summary: HubSessionDiffSummaryRecord,
    expectedMachineId?: string,
  ): boolean {
    const parsed = hubSessionDiffSummaryRecordSchema.parse(summary);
    if (expectedMachineId !== undefined && parsed.machineId !== expectedMachineId) {
      return false;
    }
    const existingDiffOwner = this.db
      .prepare("SELECT machine_id FROM session_diff_summaries WHERE session_id = ?")
      .get(parsed.sessionId) as { machine_id: string } | undefined;
    if (existingDiffOwner !== undefined && existingDiffOwner.machine_id !== parsed.machineId) {
      return false;
    }
    const session = this.getSession(parsed.sessionId);
    if (session !== undefined && session.machineId !== parsed.machineId) {
      return false;
    }
    const project = this.getProject(parsed.projectId);
    if (project !== undefined && project.machineId !== parsed.machineId) {
      return false;
    }
    this.db
      .prepare(
        `INSERT OR REPLACE INTO session_diff_summaries (
          session_id, machine_id, project_id, diff_hash, branch, files_json,
          total_additions, total_deletions, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        parsed.sessionId,
        parsed.machineId,
        parsed.projectId,
        parsed.diffHash,
        parsed.branch ?? null,
        JSON.stringify(parsed.files),
        parsed.totalAdditions,
        parsed.totalDeletions,
        parsed.updatedAt,
      );

    const repoIdentity = project?.repoIdentity ?? "";
    const docKey = `diff:${parsed.machineId}:${parsed.sessionId}`;
    this.db.prepare("DELETE FROM context_fts WHERE doc_key = ?").run(docKey);

    // Index ONLY compact Diff file paths, statuses, and diffHash — NEVER source repo code!
    const diffText = [
      parsed.diffHash,
      parsed.branch ?? "",
      ...parsed.files.map(
        (f) => `${f.status} ${f.path}${f.previousPath ? ` ${f.previousPath}` : ""}`,
      ),
    ]
      .filter((p) => p.length > 0)
      .join("\n");

    if (diffText.length > 0) {
      this.db
        .prepare(
          `INSERT INTO context_fts (
            doc_key, kind, machine_id, project_id, session_id, repo_identity,
            session_title, event_type, session_seq, diff_hash, timestamp, content
          ) VALUES (?, 'diff', ?, ?, ?, ?, ?, 'session.diff.updated', NULL, ?, ?, ?)`,
        )
        .run(
          docKey,
          parsed.machineId,
          parsed.projectId,
          parsed.sessionId,
          repoIdentity,
          session?.title ?? parsed.sessionId,
          parsed.diffHash,
          parsed.updatedAt,
          truncateForIndex(diffText),
        );
    }
    return true;
  }

  private applyGlobalMachineEventInTx(
    machineId: string,
    frame: EventFrame,
    nowMs: number,
    broadcastEvents: EventFrame[],
    priority: HubMachineSyncBatchParams["priority"] = "live",
    deletedPendingRuntimeRequests?: IndexedRuntimeRequestRecord[],
  ): void {
    const payload = frame.payload;
    switch (frame.event) {
      case "project.registered":
      case "project.updated": {
        const parsed = projectSchema.safeParse(payload.project);
        if (
          parsed.success &&
          parsed.data.machineId === machineId &&
          this.upsertProjectInTx(parsed.data, nowMs, machineId)
        ) {
          broadcastEvents.push(
            this.insertEventInTx(
              frame.event,
              { project: parsed.data as unknown as JsonObject },
              nowMs,
              machineId,
              frame.clientActionId,
            ),
          );
        }
        break;
      }

      case "project.removed": {
        const projectId = typeof payload.projectId === "string" ? payload.projectId : undefined;
        if (
          projectId !== undefined &&
          projectId.length > 0 &&
          this.deleteProjectInTx(projectId, machineId, deletedPendingRuntimeRequests)
        ) {
          broadcastEvents.push(
            this.insertEventInTx(
              "project.removed",
              payload,
              nowMs,
              machineId,
              frame.clientActionId,
            ),
          );
        }
        break;
      }

      case "session.created":
      case "session.updated": {
        const parsed = codingSessionSchema.safeParse(payload.session);
        if (
          parsed.success &&
          parsed.data.machineId === machineId &&
          this.upsertSessionInTx(parsed.data, nowMs, machineId)
        ) {
          broadcastEvents.push(
            this.insertEventInTx(
              frame.event,
              { session: parsed.data as unknown as JsonObject, machineSeq: frame.seq },
              nowMs,
              machineId,
              frame.clientActionId,
            ),
          );
        }
        break;
      }

      case "session.deleted": {
        const sessionId = typeof payload.sessionId === "string" ? payload.sessionId : undefined;
        if (
          sessionId !== undefined &&
          sessionId.length > 0 &&
          this.deleteSessionInTx(sessionId, machineId, deletedPendingRuntimeRequests)
        ) {
          broadcastEvents.push(
            this.insertEventInTx(
              "session.deleted",
              payload,
              nowMs,
              machineId,
              frame.clientActionId,
            ),
          );
        }
        break;
      }

      case "machine.status_changed": {
        if (priority === "backfill") {
          break;
        }
        const parsed = machineStateSchema.safeParse(payload.machine);
        if (parsed.success && parsed.data.machineId === machineId) {
          const prev = this.getMachine(machineId);
          const updated = this.upsertMachineInTx(parsed.data, nowMs);
          if (
            prev === undefined ||
            prev.status !== updated.status ||
            prev.name !== updated.name ||
            prev.formFactor !== updated.formFactor
          ) {
            broadcastEvents.push(
              this.insertEventInTx(
                "machine.status_changed",
                { machine: updated as unknown as JsonObject },
                nowMs,
                machineId,
              ),
            );
          }
        }
        break;
      }

      case "machine.policy.updated": {
        const parsed = machineStateSchema.safeParse(payload.machine);
        if (parsed.success && parsed.data.machineId === machineId) {
          const updated = this.upsertMachineInTx(parsed.data, nowMs);
          if (priority !== "backfill") {
            broadcastEvents.push(
              this.insertEventInTx(
                "machine.policy.updated",
                { ...payload, machine: updated as unknown as JsonObject },
                nowMs,
                machineId,
              ),
            );
          }
        }
        break;
      }

      case "panic.triggered":
      case "panic.cleared": {
        if (priority === "backfill") {
          break;
        }
        const parsed = machineStateSchema.safeParse(payload.machine);
        if (parsed.success && parsed.data.machineId === machineId) {
          this.upsertMachineInTx(parsed.data, nowMs);
        }
        break;
      }

      default:
        break;
    }
  }

  private applySessionEventInTx(
    machineId: string,
    sessionId: string,
    frame: EventFrame,
    nowMs: number,
  ): {
    readonly status: "inserted" | "duplicate" | "rejected";
    readonly runtimeRequestEvent?: {
      readonly kind: "created" | "resolved";
      readonly record: IndexedRuntimeRequestRecord;
    };
  } {
    const session = this.getSession(sessionId);
    if (session !== undefined && session.machineId !== machineId) {
      return { status: "rejected" };
    }
    const existingDiffOwner = this.db
      .prepare("SELECT machine_id FROM session_diff_summaries WHERE session_id = ?")
      .get(sessionId) as { machine_id: string } | undefined;
    if (existingDiffOwner !== undefined && existingDiffOwner.machine_id !== machineId) {
      return { status: "rejected" };
    }
    const foreignTranscript = this.db
      .prepare(
        "SELECT 1 FROM session_transcript_events WHERE session_id = ? AND machine_id != ? LIMIT 1",
      )
      .get(sessionId, machineId);
    if (foreignTranscript !== undefined) {
      return { status: "rejected" };
    }

    const projectId =
      session?.projectId ??
      (typeof frame.payload.projectId === "string" ? frame.payload.projectId : "unknown");
    const project = projectId !== "unknown" ? this.getProject(projectId) : undefined;
    if (project !== undefined && project.machineId !== machineId) {
      return { status: "rejected" };
    }
    const repoIdentity = project?.repoIdentity ?? "";
    const meta = extractTranscriptMetadata(frame);

    const insertRes = this.db
      .prepare(
        `INSERT OR IGNORE INTO session_transcript_events (
          machine_id, project_id, session_id, epoch_id, session_seq, event,
          turn_id, role, text_content, payload_json, timestamp
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        machineId,
        projectId,
        sessionId,
        frame.epochId,
        frame.seq,
        frame.event,
        meta.turnId ?? null,
        meta.role ?? null,
        meta.text ?? null,
        JSON.stringify(frame.payload),
        frame.timestamp,
      );

    if (Number(insertRes.changes) === 0) {
      return { status: "duplicate" };
    }

    if (meta.indexableText !== undefined && meta.indexableText.length > 0) {
      const docKey = `transcript:${machineId}:${sessionId}:${frame.epochId}:${frame.seq}`;
      this.db
        .prepare(
          `INSERT INTO context_fts (
            doc_key, kind, machine_id, project_id, session_id, repo_identity,
            session_title, event_type, session_seq, diff_hash, timestamp, content
          ) VALUES (?, 'transcript', ?, ?, ?, ?, ?, ?, ?, '', ?, ?)`,
        )
        .run(
          docKey,
          machineId,
          projectId,
          sessionId,
          repoIdentity,
          session?.title ?? sessionId,
          frame.event,
          frame.seq,
          frame.timestamp,
          meta.indexableText,
        );
    }

    if (frame.event === "session.diff.updated") {
      const parsedDiff = sessionDiffUpdatedPayloadSchema.safeParse(frame.payload);
      if (parsedDiff.success) {
        this.upsertDiffSummaryInTx(
          {
            sessionId,
            machineId,
            projectId,
            diffHash: parsedDiff.data.diffHash,
            ...(session?.branch !== undefined ? { branch: session.branch } : {}),
            files: parsedDiff.data.files,
            totalAdditions: parsedDiff.data.totalAdditions,
            totalDeletions: parsedDiff.data.totalDeletions,
            updatedAt: parsedDiff.data.updatedAt,
          },
          machineId,
        );
      }
    }

    let runtimeRequestEvent:
      | {
          readonly kind: "created" | "resolved";
          readonly record: IndexedRuntimeRequestRecord;
        }
      | undefined;

    if (
      frame.event === "session.runtime_request.created" ||
      frame.event === "session.runtime_request.resolved"
    ) {
      const parsedReq = runtimeRequestSchema.safeParse(frame.payload.request);
      if (parsedReq.success && parsedReq.data.sessionId === sessionId) {
        const record = this.upsertIndexedRuntimeRequestInTx(
          machineId,
          projectId,
          parsedReq.data,
          nowMs,
        );
        if (record !== undefined) {
          runtimeRequestEvent = {
            kind: frame.event === "session.runtime_request.created" ? "created" : "resolved",
            record,
          };
        }
      }
    }

    return {
      status: "inserted",
      ...(runtimeRequestEvent !== undefined ? { runtimeRequestEvent } : {}),
    };
  }

  buildDirectorySnapshot(
    hubState: HubState,
    options?: { readonly excludeMachineIds?: readonly string[]; readonly nowMs?: number },
  ): HubDirectorySnapshot {
    this.assertOpen();
    const excluded =
      options?.excludeMachineIds !== undefined && options.excludeMachineIds.length > 0
        ? new Set(options.excludeMachineIds)
        : null;

    const machineRows = this.db
      .prepare("SELECT state_json FROM machines ORDER BY machine_id ASC")
      .all() as unknown as Array<{ state_json: string }>;
    const machines = machineRows
      .map((row) => machineStateSchema.parse(JSON.parse(row.state_json)))
      .filter((m) => excluded === null || !excluded.has(m.machineId));

    const projectRows = this.db
      .prepare("SELECT project_json FROM projects ORDER BY project_id ASC")
      .all() as unknown as Array<{ project_json: string }>;
    const projects = projectRows
      .map((row) => projectSchema.parse(JSON.parse(row.project_json)))
      .filter((p) => excluded === null || !excluded.has(p.machineId));

    const sessionRows = this.db
      .prepare("SELECT session_json FROM coding_sessions ORDER BY session_id ASC")
      .all() as unknown as Array<{ session_json: string }>;
    const sessions = sessionRows
      .map((row) => codingSessionSchema.parse(JSON.parse(row.session_json)))
      .filter((s) => excluded === null || !excluded.has(s.machineId));

    const nowMs = options?.nowMs ?? Date.now();
    const pendingProposals = this.listPendingDispatchProposals(100, nowMs);
    const globalPanic = this.getGlobalPanicLock();
    const activeMachinePanics = this.listActiveMachinePanicLocks().filter(
      (p) => excluded === null || p.machineId === undefined || !excluded.has(p.machineId),
    );

    return hubDirectorySnapshotSchema.parse({
      epochId: this.epochId,
      hubSeq: this.latestSeq,
      hub: hubState,
      machines,
      projects,
      ...(sessions.length > 0 ? { sessions } : {}),
      ...(pendingProposals.length > 0 ? { pendingDispatchProposals: pendingProposals } : {}),
      ...(globalPanic.active ? { globalPanic } : {}),
      ...(activeMachinePanics.length > 0 ? { machinePanics: activeMachinePanics } : {}),
      ...(excluded !== null ? { excludedMachineIds: [...excluded] } : {}),
      generatedAt: new Date(nowMs).toISOString(),
    });
  }

  private rowToDeviceSummary(row: DeviceRow): HubDeviceSummary {
    return hubDeviceSummarySchema.parse({
      deviceId: row.device_id,
      role: row.role as EnrollRole,
      name: row.name,
      ...(row.platform !== null ? { platform: row.platform } : {}),
      ...(row.arch !== null ? { arch: row.arch } : {}),
      status: row.status as DeviceStatus,
      createdAt: row.created_at,
      ...(row.last_seen_at !== null ? { lastSeenAt: row.last_seen_at } : {}),
      ...(row.revoked_at !== null ? { revokedAt: row.revoked_at } : {}),
    });
  }

  // A Hub belongs to one owner. All paired Clients share the read position;
  // machine-scoped exclusions must not suppress these owner-level events.
  readProgress(sessionId?: string): JsonObject[] {
    return this.db
      .prepare(`SELECT r.machine_id AS machineId,r.session_id AS sessionId,
      r.epoch_id AS epochId,r.completed_seq AS completedSeq,r.read_seq AS readSeq
      FROM read_progress r JOIN coding_sessions s ON s.session_id=r.session_id AND s.machine_id=r.machine_id
      JOIN machine_cursors c ON c.machine_id=r.machine_id AND c.machine_epoch_id=r.epoch_id
      WHERE (? IS NULL OR r.session_id=?)`)
      .all(sessionId ?? null, sessionId ?? null) as JsonObject[];
  }

  advanceRead(machineId: string, sessionId: string, epochId: string, seq: number, nowMs: number) {
    return this.withTransaction(() => {
      const row = this.readProgress(sessionId)[0];
      if (
        !row ||
        row.machineId !== machineId ||
        row.epochId !== epochId ||
        seq > Number(row.completedSeq)
      ) {
        throw new KotoTransportError(
          createKotoError("conflict", "会话进度已变更，请稍后重试", true),
        );
      }
      if (Number(row.readSeq) >= seq) return { row };
      this.db
        .prepare(
          "UPDATE read_progress SET read_seq=? WHERE machine_id=? AND session_id=? AND epoch_id=?",
        )
        .run(seq, machineId, sessionId, epochId);
      row.readSeq = seq;
      return { row, event: this.insertEventInTx("read.updated", row, nowMs) };
    });
  }

  private insertEventInTx(
    event: HubEventType,
    payload: JsonObject,
    nowMs: number,
    machineId?: string,
    clientActionId?: string,
  ): EventFrame {
    const nextSeq = this.latestSeq + 1;
    const timestamp = new Date(nowMs).toISOString();

    this.db
      .prepare(
        `INSERT INTO hub_events (
          seq, epoch_id, event, machine_id, payload_json, client_action_id, timestamp, created_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        nextSeq,
        this.epochId,
        event,
        machineId ?? null,
        JSON.stringify(payload),
        clientActionId ?? null,
        timestamp,
        nowMs,
      );

    this.db
      .prepare("INSERT OR REPLACE INTO hub_meta (key, value) VALUES ('latest_hub_seq', ?)")
      .run(String(nextSeq));

    this.latestSeq = nextSeq;

    return eventFrameSchema.parse({
      type: "event",
      channel: EVENTS_CHANNEL,
      event,
      seq: nextSeq,
      epochId: this.epochId,
      timestamp,
      payload,
      ...(clientActionId !== undefined ? { clientActionId } : {}),
    });
  }

  private recordClientActionInTx(
    deviceId: string,
    clientActionId: string,
    method: string,
    result: unknown,
    nowMs: number,
  ): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO client_actions (
          device_id, client_action_id, method, result_json, created_at_ms
        ) VALUES (?, ?, ?, ?, ?)`,
      )
      .run(deviceId, clientActionId, method, JSON.stringify(result), nowMs);
  }

  private pruneClientActionsInTx(nowMs: number): void {
    const cutoff = nowMs - this.clientActionTtlMs;
    this.db.prepare("DELETE FROM client_actions WHERE created_at_ms < ?").run(cutoff);
  }

  private pruneInTx(nowMs: number): void {
    const ageCutoff = nowMs - this.retentionMaxAgeMs;
    this.db
      .prepare("DELETE FROM hub_events WHERE epoch_id = ? AND created_at_ms < ?")
      .run(this.epochId, ageCutoff);

    const countRow = this.db
      .prepare("SELECT COUNT(*) AS cnt FROM hub_events WHERE epoch_id = ?")
      .get(this.epochId) as { cnt: number };
    const excess = countRow.cnt - this.retentionMaxCount;
    if (excess > 0) {
      this.db
        .prepare(
          `DELETE FROM hub_events
           WHERE epoch_id = ? AND seq IN (
             SELECT seq FROM hub_events WHERE epoch_id = ? ORDER BY seq ASC LIMIT ?
           )`,
        )
        .run(this.epochId, this.epochId, excess);
    }

    this.pruneClientActionsInTx(nowMs);
  }

  // ---------------------------------------------------------------------------
  // Hub Attachments (Metadata, 30-Day TTL & 2 GiB LRU Eviction)
  // ---------------------------------------------------------------------------

  createOrRestoreAttachment(input: CreateHubAttachmentInput): {
    readonly record: StoredHubAttachmentRecord;
    readonly created: boolean;
  } {
    this.assertOpen();
    const attachmentId = input.attachmentId ?? randomUUID();
    const createdAt = new Date(input.createdAtMs).toISOString();
    const expiresAt = new Date(input.expiresAtMs).toISOString();

    return this.withTransaction(() => {
      const existingRow = this.db
        .prepare("SELECT * FROM attachments WHERE attachment_id = ?")
        .get(attachmentId) as unknown as HubAttachmentRow | undefined;

      if (existingRow !== undefined) {
        if (existingRow.sha256 !== input.sha256) {
          throw new KotoTransportError(
            createKotoError(
              "conflict",
              `Attachment "${attachmentId}" already exists with different content hash`,
              false,
              {
                reason: "attachment_id_conflict",
                attachmentId,
              },
            ),
          );
        }

        if (
          existingRow.status === "available" &&
          input.createdAtMs < existingRow.expires_at_ms &&
          existingRow.storage_path !== null &&
          input.forceRestore !== true
        ) {
          this.db
            .prepare(
              `UPDATE attachments
               SET last_accessed_at = ?, last_accessed_at_ms = ?
               WHERE attachment_id = ?`,
            )
            .run(createdAt, input.createdAtMs, attachmentId);
          const refreshed = this.db
            .prepare("SELECT * FROM attachments WHERE attachment_id = ?")
            .get(attachmentId) as unknown as HubAttachmentRow;
          return {
            record: this.rowToStoredHubAttachment(refreshed),
            created: false,
          };
        }

        // Previously expired, lazily past-TTL, or missing-blob attachment re-uploaded with matching SHA-256 -> restore & refresh TTL
        this.db
          .prepare(
            `UPDATE attachments
             SET storage_path = ?,
                 status = 'available',
                 expires_at = ?,
                 expires_at_ms = ?,
                 expired_at = NULL,
                 last_accessed_at = ?,
                 last_accessed_at_ms = ?
             WHERE attachment_id = ?`,
          )
          .run(
            input.storagePath,
            expiresAt,
            input.expiresAtMs,
            createdAt,
            input.createdAtMs,
            attachmentId,
          );
        const restored = this.db
          .prepare("SELECT * FROM attachments WHERE attachment_id = ?")
          .get(attachmentId) as unknown as HubAttachmentRow;
        return {
          record: this.rowToStoredHubAttachment(restored),
          created: true,
        };
      }

      const metadata = attachmentMetadataSchema.parse({
        attachmentId,
        filename: input.filename,
        mimeType: input.mimeType,
        kind: input.kind,
        ...(input.source !== undefined ? { source: input.source } : {}),
        sizeBytes: input.sizeBytes,
        sha256: input.sha256,
        status: "available",
        ...(input.textPreview !== undefined ? { textPreview: input.textPreview } : {}),
        createdAt,
        expiresAt,
        lastAccessedAt: createdAt,
      });

      this.db
        .prepare(
          `INSERT INTO attachments (
            attachment_id, filename, mime_type, kind, source, size_bytes, sha256,
            storage_path, status, text_preview, uploaded_by_device_id,
            created_at, expires_at, expired_at, last_accessed_at,
            created_at_ms, expires_at_ms, last_accessed_at_ms
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          metadata.attachmentId,
          metadata.filename,
          metadata.mimeType,
          metadata.kind,
          metadata.source ?? null,
          metadata.sizeBytes,
          metadata.sha256,
          input.storagePath,
          metadata.status,
          metadata.textPreview ?? null,
          input.uploadedByDeviceId ?? null,
          metadata.createdAt,
          metadata.expiresAt,
          null,
          createdAt,
          input.createdAtMs,
          input.expiresAtMs,
          input.createdAtMs,
        );

      return {
        record: {
          metadata,
          storagePath: input.storagePath,
          uploadedByDeviceId: input.uploadedByDeviceId ?? null,
          createdAtMs: input.createdAtMs,
          expiresAtMs: input.expiresAtMs,
          lastAccessedAtMs: input.createdAtMs,
        },
        created: true,
      };
    });
  }

  getAttachment(attachmentId: string): StoredHubAttachmentRecord | undefined {
    this.assertOpen();
    const row = this.db
      .prepare("SELECT * FROM attachments WHERE attachment_id = ?")
      .get(attachmentId) as unknown as HubAttachmentRow | undefined;
    return row !== undefined ? this.rowToStoredHubAttachment(row) : undefined;
  }

  getAttachmentsByIds(ids: readonly string[]): Map<string, StoredHubAttachmentRecord> {
    this.assertOpen();
    const map = new Map<string, StoredHubAttachmentRecord>();
    if (ids.length === 0) {
      return map;
    }
    const uniqueIds = [...new Set(ids)];
    const chunkSize = 500;
    for (let offset = 0; offset < uniqueIds.length; offset += chunkSize) {
      const chunk = uniqueIds.slice(offset, offset + chunkSize);
      const placeholders = chunk.map(() => "?").join(", ");
      const rows = this.db
        .prepare(`SELECT * FROM attachments WHERE attachment_id IN (${placeholders})`)
        .all(...chunk) as unknown as HubAttachmentRow[];
      for (const row of rows) {
        const record = this.rowToStoredHubAttachment(row);
        map.set(record.metadata.attachmentId, record);
      }
    }
    return map;
  }

  touchAttachmentAccess(
    attachmentId: string,
    nowMs: number = Date.now(),
  ): StoredHubAttachmentRecord | undefined {
    this.assertOpen();
    const accessedAtIso = new Date(nowMs).toISOString();
    this.withTransaction(() => {
      this.db
        .prepare(
          `UPDATE attachments
           SET last_accessed_at = ?, last_accessed_at_ms = ?
           WHERE attachment_id = ? AND status = 'available'`,
        )
        .run(accessedAtIso, nowMs, attachmentId);
    });
    return this.getAttachment(attachmentId);
  }

  listExpiredAvailableAttachments(nowMs: number = Date.now()): StoredHubAttachmentRecord[] {
    this.assertOpen();
    const rows = this.db
      .prepare(
        `SELECT * FROM attachments
         WHERE status = 'available' AND expires_at_ms <= ?
         ORDER BY expires_at_ms ASC, attachment_id ASC`,
      )
      .all(nowMs) as unknown as HubAttachmentRow[];
    return rows.map((row) => this.rowToStoredHubAttachment(row));
  }

  getAvailableAttachmentsTotalBytes(): number {
    this.assertOpen();
    const row = this.db
      .prepare(
        `SELECT COALESCE(SUM(size_bytes), 0) AS total_bytes
         FROM attachments
         WHERE status = 'available'`,
      )
      .get() as unknown as { total_bytes: number } | undefined;
    return row?.total_bytes ?? 0;
  }

  listAvailableAttachmentsOldestAccessed(limit?: number): StoredHubAttachmentRecord[] {
    this.assertOpen();
    const rows =
      limit !== undefined
        ? (this.db
            .prepare(
              `SELECT * FROM attachments
               WHERE status = 'available'
               ORDER BY last_accessed_at_ms ASC, created_at_ms ASC, attachment_id ASC
               LIMIT ?`,
            )
            .all(limit) as unknown as HubAttachmentRow[])
        : (this.db
            .prepare(
              `SELECT * FROM attachments
               WHERE status = 'available'
               ORDER BY last_accessed_at_ms ASC, created_at_ms ASC, attachment_id ASC`,
            )
            .all() as unknown as HubAttachmentRow[]);
    return rows.map((row) => this.rowToStoredHubAttachment(row));
  }

  markAttachmentExpired(
    attachmentId: string,
    expiredAtIso: string = new Date().toISOString(),
  ): StoredHubAttachmentRecord | undefined {
    this.assertOpen();
    this.withTransaction(() => {
      this.db
        .prepare(
          `UPDATE attachments
           SET status = 'expired',
               storage_path = NULL,
               expired_at = COALESCE(expired_at, ?)
           WHERE attachment_id = ?`,
        )
        .run(expiredAtIso, attachmentId);
    });
    return this.getAttachment(attachmentId);
  }

  private hydrateTranscriptPayload(
    payload: JsonObject,
    parsedAttachments: readonly AttachmentMetadata[],
    latestMap: ReadonlyMap<string, StoredHubAttachmentRecord>,
    nowMs: number,
  ): JsonObject {
    const hydrated = parsedAttachments.map((item) => {
      const latest = latestMap.get(item.attachmentId);
      if (latest === undefined) {
        return item;
      }
      if (latest.metadata.status === "available" && nowMs >= latest.expiresAtMs) {
        return {
          ...latest.metadata,
          status: "expired" as const,
          expiredAt: latest.metadata.expiredAt ?? latest.metadata.expiresAt,
        };
      }
      return latest.metadata.sha256 === item.sha256
        ? { ...item, ...latest.metadata }
        : latest.metadata;
    });
    return {
      ...payload,
      attachments: hydrated as unknown as JsonObject["attachments"],
    };
  }

  private rowToStoredHubAttachment(row: HubAttachmentRow): StoredHubAttachmentRecord {
    return {
      metadata: attachmentMetadataSchema.parse({
        attachmentId: row.attachment_id,
        filename: row.filename,
        mimeType: row.mime_type,
        kind: row.kind,
        ...(row.source !== null ? { source: row.source } : {}),
        sizeBytes: row.size_bytes,
        sha256: row.sha256,
        status: row.status,
        ...(row.text_preview !== null ? { textPreview: row.text_preview } : {}),
        createdAt: row.created_at,
        expiresAt: row.expires_at,
        ...(row.expired_at !== null ? { expiredAt: row.expired_at } : {}),
        lastAccessedAt: row.last_accessed_at,
      }),
      storagePath: row.storage_path,
      uploadedByDeviceId: row.uploaded_by_device_id,
      createdAtMs: row.created_at_ms,
      expiresAtMs: row.expires_at_ms,
      lastAccessedAtMs: row.last_accessed_at_ms,
    };
  }

  saveMindTimeline(
    sessionId: string,
    turnId: string,
    active: boolean,
    rows: MindMessage[],
    rowIds: number[] = [],
  ) {
    this.db
      .prepare("INSERT OR REPLACE INTO mind_timelines VALUES(?,?,?,?,?)")
      .run(sessionId, turnId, Number(active), JSON.stringify(rows), JSON.stringify(rowIds));
  }
  mindTimelines(sessionId: string) {
    return this.db
      .prepare(
        "SELECT turn_id,active,rows_json,row_ids FROM mind_timelines WHERE session_id=? ORDER BY rowid",
      )
      .all(sessionId)
      .map((row) => ({
        turnId: String(row.turn_id),
        active: Boolean(row.active),
        rowIds: JSON.parse(String(row.row_ids)) as number[],
        messages: JSON.parse(String(row.rows_json)) as MindMessage[],
      }));
  }
  appendMindChildEvent(
    sessionId: string,
    threadId: string,
    parentId: string,
    event: string,
    payload: unknown,
  ) {
    this.db
      .prepare(
        "INSERT INTO mind_child_events(session_id,thread_id,parent_id,event,payload) VALUES(?,?,?,?,?)",
      )
      .run(sessionId, threadId, parentId, event, JSON.stringify(payload));
  }
  readMindChildTimeline(sessionId: string, threadId: string) {
    return this.db
      .prepare(
        "SELECT parent_id,event,payload FROM mind_child_events WHERE session_id=? AND thread_id=? ORDER BY id",
      )
      .all(sessionId, threadId)
      .map((row) => ({
        parentId: row.parent_id,
        event: row.event,
        payload: JSON.parse(String(row.payload)),
      }));
  }
  clearMindTimelines(sessionId: string) {
    this.db.prepare("DELETE FROM mind_child_events WHERE session_id=?").run(sessionId);
    this.db.prepare("DELETE FROM mind_timelines WHERE session_id=?").run(sessionId);
  }

  upsertMindTaskLink(input: {
    readonly taskId: string;
    readonly mindSessionId: string;
    readonly taskTitle?: string;
    readonly nowMs?: number;
  }): MindTaskLink {
    this.assertOpen();
    const linkedAt = new Date(input.nowMs ?? Date.now()).toISOString();
    this.withTransaction(() => {
      this.db
        .prepare(
          `INSERT INTO mind_task_links (task_id, mind_session_id, task_title, linked_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(task_id, mind_session_id) DO UPDATE SET
             task_title = COALESCE(excluded.task_title, mind_task_links.task_title),
             linked_at = excluded.linked_at`,
        )
        .run(input.taskId, input.mindSessionId, input.taskTitle ?? null, linkedAt);
    });
    return mindTaskLinkSchema.parse({
      taskId: input.taskId,
      taskUri: formatKotoUri({ kind: "kanban", taskId: input.taskId }),
      mindSessionId: input.mindSessionId,
      linkedAt,
      ...(input.taskTitle !== undefined && input.taskTitle.length > 0
        ? { taskTitle: input.taskTitle }
        : {}),
    });
  }

  listLinkedMindSessionIds(taskId: string): string[] {
    this.assertOpen();
    const rows = this.db
      .prepare(
        `SELECT mind_session_id FROM mind_task_links
         WHERE task_id = ?
         ORDER BY linked_at DESC, mind_session_id ASC`,
      )
      .all(taskId) as Array<{ mind_session_id: string }>;
    return rows.map((r) => r.mind_session_id);
  }

  listLinkedTaskIds(mindSessionId: string): string[] {
    this.assertOpen();
    const rows = this.db
      .prepare(
        `SELECT task_id FROM mind_task_links
         WHERE mind_session_id = ?
         ORDER BY linked_at DESC, task_id ASC`,
      )
      .all(mindSessionId) as Array<{ task_id: string }>;
    return rows.map((r) => r.task_id);
  }

  deleteLinksForTask(taskId: string): void {
    this.assertOpen();
    this.withTransaction(() => {
      this.db.prepare("DELETE FROM mind_task_links WHERE task_id = ?").run(taskId);
    });
  }

  deleteLinksForMindSession(mindSessionId: string): void {
    this.assertOpen();
    this.withTransaction(() => {
      this.db.prepare("DELETE FROM mind_task_links WHERE mind_session_id = ?").run(mindSessionId);
    });
  }

  // ---------------------------------------------------------------------------
  // Mind Session Pinned Focus Items (@koto:// session-level focus)
  // ---------------------------------------------------------------------------

  private rowToMindPinnedFocusItem(row: MindSessionPinRow): MindPinnedFocusItem {
    return mindPinnedFocusItemSchema.parse({
      uri: row.uri,
      kind: row.kind,
      ...(row.label !== null && row.label.length > 0 ? { label: row.label } : {}),
      ...(row.machine_id !== null && row.machine_id.length > 0
        ? { machineId: row.machine_id }
        : {}),
      ...(row.project_id !== null && row.project_id.length > 0
        ? { projectId: row.project_id }
        : {}),
      ...(row.session_id !== null && row.session_id.length > 0
        ? { sessionId: row.session_id }
        : {}),
      ...(row.task_id !== null && row.task_id.length > 0 ? { taskId: row.task_id } : {}),
      pinnedAt: row.pinned_at,
    });
  }

  listMindSessionPins(mindSessionId: string): MindPinnedFocusItem[] {
    this.assertOpen();
    const rows = this.db
      .prepare(
        `SELECT uri, kind, label, machine_id, project_id, session_id, task_id, pinned_at
         FROM mind_session_pins
         WHERE mind_session_id = ?
         ORDER BY position ASC, pinned_at ASC, uri ASC`,
      )
      .all(mindSessionId) as unknown as MindSessionPinRow[];

    return rows.map((row) => this.rowToMindPinnedFocusItem(row));
  }

  upsertMindSessionPin(input: {
    readonly mindSessionId: string;
    readonly uri: string;
    readonly kind: MindContextReferenceKind;
    readonly label?: string;
    readonly machineId?: string;
    readonly projectId?: string;
    readonly sessionId?: string;
    readonly taskId?: string;
    readonly nowMs?: number;
  }): { readonly pinned: MindPinnedFocusItem; readonly pinnedFocus: MindPinnedFocusItem[] } {
    this.assertOpen();
    const pinnedAt = new Date(input.nowMs ?? Date.now()).toISOString();

    const pinned = this.withTransaction(() => {
      const existing = this.db
        .prepare(
          "SELECT position, pinned_at FROM mind_session_pins WHERE mind_session_id = ? AND uri = ?",
        )
        .get(input.mindSessionId, input.uri) as { position: number; pinned_at: string } | undefined;

      if (existing === undefined) {
        const countRow = this.db
          .prepare("SELECT COUNT(*) AS cnt FROM mind_session_pins WHERE mind_session_id = ?")
          .get(input.mindSessionId) as { cnt: number };
        if (countRow.cnt >= MIND_MAX_PINS_PER_SESSION) {
          throw new KotoTransportError(
            createKotoError(
              "invalid_request",
              `Mind session cannot exceed ${MIND_MAX_PINS_PER_SESSION} pinned focus items`,
              false,
              {
                sessionId: input.mindSessionId,
                maxPins: MIND_MAX_PINS_PER_SESSION,
              },
            ),
          );
        }
        const maxPosRow = this.db
          .prepare(
            "SELECT COALESCE(MAX(position), -1) AS max_pos FROM mind_session_pins WHERE mind_session_id = ?",
          )
          .get(input.mindSessionId) as { max_pos: number };
        const nextPos = maxPosRow.max_pos + 1;
        this.db
          .prepare(
            `INSERT INTO mind_session_pins (
              mind_session_id, uri, kind, label, machine_id, project_id, session_id, task_id, position, pinned_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            input.mindSessionId,
            input.uri,
            input.kind,
            input.label ?? null,
            input.machineId ?? null,
            input.projectId ?? null,
            input.sessionId ?? null,
            input.taskId ?? null,
            nextPos,
            pinnedAt,
          );
      } else {
        this.db
          .prepare(
            `UPDATE mind_session_pins
             SET kind = ?,
                 label = COALESCE(?, label),
                 machine_id = COALESCE(?, machine_id),
                 project_id = COALESCE(?, project_id),
                 session_id = COALESCE(?, session_id),
                 task_id = COALESCE(?, task_id)
             WHERE mind_session_id = ? AND uri = ?`,
          )
          .run(
            input.kind,
            input.label ?? null,
            input.machineId ?? null,
            input.projectId ?? null,
            input.sessionId ?? null,
            input.taskId ?? null,
            input.mindSessionId,
            input.uri,
          );
      }

      const row = this.db
        .prepare(
          `SELECT uri, kind, label, machine_id, project_id, session_id, task_id, pinned_at
           FROM mind_session_pins
           WHERE mind_session_id = ? AND uri = ?`,
        )
        .get(input.mindSessionId, input.uri) as unknown as MindSessionPinRow;

      return this.rowToMindPinnedFocusItem(row);
    });

    return {
      pinned,
      pinnedFocus: this.listMindSessionPins(input.mindSessionId),
    };
  }

  removeMindSessionPin(
    mindSessionId: string,
    target: string | RemoveMindSessionPinTarget,
  ): { readonly removed: boolean; readonly pinnedFocus: MindPinnedFocusItem[] } {
    this.assertOpen();
    const spec: RemoveMindSessionPinTarget = typeof target === "string" ? { uri: target } : target;

    const removed = this.withTransaction(() => {
      const exactRes = this.db
        .prepare("DELETE FROM mind_session_pins WHERE mind_session_id = ? AND uri = ?")
        .run(mindSessionId, spec.uri);
      if (Number(exactRes.changes) > 0) {
        return true;
      }

      if (spec.kind === "session" && spec.sessionId !== undefined) {
        const res = this.db
          .prepare(
            `DELETE FROM mind_session_pins
             WHERE mind_session_id = ?
               AND kind = 'session'
               AND session_id = ?
               AND (machine_id IS NULL OR ? IS NULL OR machine_id = ?)
               AND (project_id IS NULL OR ? IS NULL OR project_id = ?)`,
          )
          .run(
            mindSessionId,
            spec.sessionId,
            spec.machineId ?? null,
            spec.machineId ?? null,
            spec.projectId ?? null,
            spec.projectId ?? null,
          );
        return Number(res.changes) > 0;
      }

      if (spec.kind === "project" && spec.projectId !== undefined) {
        const res = this.db
          .prepare(
            `DELETE FROM mind_session_pins
             WHERE mind_session_id = ?
               AND kind = 'project'
               AND project_id = ?
               AND (machine_id IS NULL OR ? IS NULL OR machine_id = ?)`,
          )
          .run(mindSessionId, spec.projectId, spec.machineId ?? null, spec.machineId ?? null);
        return Number(res.changes) > 0;
      }

      if (spec.kind === "machine" && spec.machineId !== undefined) {
        const res = this.db
          .prepare(
            `DELETE FROM mind_session_pins
             WHERE mind_session_id = ? AND kind = 'machine' AND machine_id = ?`,
          )
          .run(mindSessionId, spec.machineId);
        return Number(res.changes) > 0;
      }

      if (spec.kind === "kanban" && spec.taskId !== undefined) {
        const res = this.db
          .prepare(
            `DELETE FROM mind_session_pins
             WHERE mind_session_id = ? AND kind = 'kanban' AND task_id = ?`,
          )
          .run(mindSessionId, spec.taskId);
        return Number(res.changes) > 0;
      }

      return false;
    });
    return {
      removed,
      pinnedFocus: this.listMindSessionPins(mindSessionId),
    };
  }

  setMindSessionPins(
    mindSessionId: string,
    items: ReadonlyArray<{
      readonly uri: string;
      readonly kind: MindContextReferenceKind;
      readonly label?: string;
      readonly machineId?: string;
      readonly projectId?: string;
      readonly sessionId?: string;
      readonly taskId?: string;
    }>,
    nowMs: number = Date.now(),
  ): MindPinnedFocusItem[] {
    this.assertOpen();
    if (items.length > MIND_MAX_PINS_PER_SESSION) {
      throw new KotoTransportError(
        createKotoError(
          "invalid_request",
          `Mind session cannot exceed ${MIND_MAX_PINS_PER_SESSION} pinned focus items`,
          false,
          { sessionId: mindSessionId, maxPins: MIND_MAX_PINS_PER_SESSION },
        ),
      );
    }

    const pinnedAt = new Date(nowMs).toISOString();
    this.withTransaction(() => {
      const existingTimestamps = new Map<string, string>();
      const existingRows = this.db
        .prepare("SELECT uri, pinned_at FROM mind_session_pins WHERE mind_session_id = ?")
        .all(mindSessionId) as Array<{ uri: string; pinned_at: string }>;
      for (const row of existingRows) {
        existingTimestamps.set(row.uri, row.pinned_at);
      }

      this.db.prepare("DELETE FROM mind_session_pins WHERE mind_session_id = ?").run(mindSessionId);

      const seen = new Set<string>();
      let pos = 0;
      const insertStmt = this.db.prepare(
        `INSERT INTO mind_session_pins (
          mind_session_id, uri, kind, label, machine_id, project_id, session_id, task_id, position, pinned_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const item of items) {
        if (seen.has(item.uri)) {
          continue;
        }
        seen.add(item.uri);
        insertStmt.run(
          mindSessionId,
          item.uri,
          item.kind,
          item.label ?? null,
          item.machineId ?? null,
          item.projectId ?? null,
          item.sessionId ?? null,
          item.taskId ?? null,
          pos,
          existingTimestamps.get(item.uri) ?? pinnedAt,
        );
        pos += 1;
      }
    });

    return this.listMindSessionPins(mindSessionId);
  }

  deletePinsForMindSession(mindSessionId: string): void {
    this.assertOpen();
    this.withTransaction(() => {
      this.db.prepare("DELETE FROM mind_session_pins WHERE mind_session_id = ?").run(mindSessionId);
    });
  }

  // ---------------------------------------------------------------------------
  // Dispatch Proposals & Atomic CAS (M4 / ADR-0005)
  // ---------------------------------------------------------------------------

  createDispatchProposal(
    proposal: DispatchProposal,
    expiresAtMs: number,
    nowMs: number = Date.now(),
  ): { readonly proposal: DispatchProposal; readonly event: EventFrame } {
    this.assertOpen();
    const parsed = dispatchProposalSchema.parse(proposal);
    const createdAtMs = Date.parse(parsed.createdAt) || nowMs;

    const event = this.withTransaction(() => {
      this.db
        .prepare(
          `INSERT INTO dispatch_proposals (
            proposal_id, status, action, source_mind_session_id,
            target_machine_id, target_project_id, target_session_id, source_session_id,
            proposal_json, created_at_ms, expires_at_ms, resolved_at_ms,
            resolved_by_device_id, resolved_by_client_action_id, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?)`,
        )
        .run(
          parsed.proposalId,
          parsed.status,
          parsed.action,
          parsed.sourceMindSessionId,
          parsed.targetMachineId,
          parsed.targetProjectId,
          parsed.targetSessionId ?? null,
          parsed.sourceSessionId ?? null,
          JSON.stringify(parsed),
          createdAtMs,
          expiresAtMs,
          parsed.updatedAt,
        );

      const inserted = this.insertEventInTx(
        "dispatch.proposal.created",
        { proposal: parsed as unknown as JsonObject },
        nowMs,
      );
      this.pruneInTx(nowMs);
      return inserted;
    });

    this.latestSeq = event.seq;
    return { proposal: parsed, event };
  }

  getDispatchProposal(proposalId: string): DispatchProposal | undefined {
    this.assertOpen();
    const row = this.db
      .prepare("SELECT proposal_json FROM dispatch_proposals WHERE proposal_id = ?")
      .get(proposalId) as { proposal_json: string } | undefined;
    if (row === undefined) {
      return undefined;
    }
    return dispatchProposalSchema.parse(JSON.parse(row.proposal_json));
  }

  listPendingDispatchProposals(limit = 100, nowMs: number = Date.now()): DispatchProposal[] {
    this.assertOpen();
    const rows = this.db
      .prepare(
        `SELECT proposal_json FROM dispatch_proposals
         WHERE status = 'pending' AND expires_at_ms > ?
         ORDER BY created_at_ms DESC, proposal_id ASC
         LIMIT ?`,
      )
      .all(nowMs, limit) as unknown as Array<{ proposal_json: string }>;
    return rows.map((r) => dispatchProposalSchema.parse(JSON.parse(r.proposal_json)));
  }

  countPendingDispatchProposals(nowMs: number = Date.now()): number {
    this.assertOpen();
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM dispatch_proposals
         WHERE status = 'pending' AND expires_at_ms > ?`,
      )
      .get(nowMs) as { cnt: number } | undefined;
    return row?.cnt ?? 0;
  }

  listDispatchProposals(
    params: DispatchProposalListParams = {},
    nowMs: number = Date.now(),
  ): DispatchProposalListResult {
    this.assertOpen();
    const clauses: string[] = [];
    const args: Array<string | number> = [];

    if (params.status !== undefined) {
      clauses.push("status = ?");
      args.push(params.status);
    }
    if (params.machineId !== undefined) {
      clauses.push("target_machine_id = ?");
      args.push(params.machineId);
    }
    if (params.projectId !== undefined) {
      clauses.push("target_project_id = ?");
      args.push(params.projectId);
    }
    if (params.sourceMindSessionId !== undefined) {
      clauses.push("source_mind_session_id = ?");
      args.push(params.sourceMindSessionId);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = params.limit ?? 50;
    const offset = params.offset ?? 0;

    const totalRow = this.db
      .prepare(`SELECT COUNT(*) AS cnt FROM dispatch_proposals ${where}`)
      .get(...args) as { cnt: number } | undefined;
    const totalCount = totalRow?.cnt ?? 0;

    const rows = this.db
      .prepare(
        `SELECT proposal_json FROM dispatch_proposals
         ${where}
         ORDER BY created_at_ms DESC, proposal_id ASC
         LIMIT ? OFFSET ?`,
      )
      .all(...args, limit, offset) as unknown as Array<{ proposal_json: string }>;

    const proposals = rows.map((r) => dispatchProposalSchema.parse(JSON.parse(r.proposal_json)));
    const pendingCount = this.countPendingDispatchProposals(nowMs);

    return dispatchProposalListResultSchema.parse({
      proposals,
      pendingCount,
      totalCount,
      epochId: this.epochId,
      hubSeq: this.latestSeq,
    });
  }

  expireDueDispatchProposals(
    nowMs: number = Date.now(),
  ): Array<{ readonly proposal: DispatchProposal; readonly event: EventFrame }> {
    this.assertOpen();
    const nowIso = new Date(nowMs).toISOString();

    const expired = this.withTransaction(() => {
      const dueRows = this.db
        .prepare(
          `SELECT proposal_id, proposal_json FROM dispatch_proposals
           WHERE status = 'pending' AND expires_at_ms <= ?
           ORDER BY expires_at_ms ASC`,
        )
        .all(nowMs) as unknown as Array<{ proposal_id: string; proposal_json: string }>;

      const outcomes: Array<{ readonly proposal: DispatchProposal; readonly event: EventFrame }> =
        [];

      for (const row of dueRows) {
        const current = dispatchProposalSchema.parse(JSON.parse(row.proposal_json));
        const nextProposal = dispatchProposalSchema.parse({
          ...current,
          status: "expired",
          resolvedAt: nowIso,
          resolutionReason: "ttl_expired",
          updatedAt: nowIso,
        });
        const res = this.db
          .prepare(
            `UPDATE dispatch_proposals
             SET status = 'expired',
                 proposal_json = ?,
                 resolved_at_ms = ?,
                 updated_at = ?
             WHERE proposal_id = ? AND status = 'pending'`,
          )
          .run(JSON.stringify(nextProposal), nowMs, nowIso, current.proposalId);

        if (Number(res.changes) === 1) {
          const ev = this.insertEventInTx(
            "dispatch.proposal.expired",
            { proposal: nextProposal as unknown as JsonObject },
            nowMs,
          );
          outcomes.push({ proposal: nextProposal, event: ev });
        }
      }

      if (outcomes.length > 0) {
        this.pruneInTx(nowMs);
      }
      return outcomes;
    });

    const last = expired[expired.length - 1];
    if (last !== undefined) {
      this.latestSeq = last.event.seq;
    }
    return expired;
  }

  /**
   * Strict atomic SQLite CAS for First-Response-Wins Dispatch Proposal resolution (ADR-0005 / ADR-0008).
   * At most ONE concurrent caller can ever observe `won: true` on a given pending proposal.
   */
  claimDispatchProposalCas(input: {
    readonly proposalId: string;
    readonly nextStatus: Extract<DispatchProposalStatus, "approved" | "rejected">;
    readonly deviceId: string;
    readonly clientActionId: string;
    readonly editedPrompt?: string;
    readonly approvedRuntimeMode?: DispatchProposal["approvedRuntimeMode"];
    readonly approvedInteractionMode?: DispatchProposal["approvedInteractionMode"];
    readonly resolutionReason?: string;
    readonly nowMs?: number;
  }):
    | { readonly won: true; readonly proposal: DispatchProposal }
    | {
        readonly won: false;
        readonly currentProposal?: DispatchProposal;
        readonly expiredEvent?: EventFrame;
      } {
    this.assertOpen();
    const nowMs = input.nowMs ?? Date.now();
    const nowIso = new Date(nowMs).toISOString();

    const outcome = this.withTransaction(() => {
      const row = this.db
        .prepare(
          "SELECT proposal_json, expires_at_ms FROM dispatch_proposals WHERE proposal_id = ?",
        )
        .get(input.proposalId) as { proposal_json: string; expires_at_ms: number } | undefined;

      if (row === undefined) {
        return { won: false as const };
      }

      const current = dispatchProposalSchema.parse(JSON.parse(row.proposal_json));

      if (current.status === "pending" && row.expires_at_ms <= nowMs) {
        const expiredProposal = dispatchProposalSchema.parse({
          ...current,
          status: "expired",
          resolvedAt: nowIso,
          resolutionReason: "ttl_expired",
          updatedAt: nowIso,
        });
        const expireRes = this.db
          .prepare(
            `UPDATE dispatch_proposals
             SET status = 'expired',
                 proposal_json = ?,
                 resolved_at_ms = ?,
                 updated_at = ?
             WHERE proposal_id = ? AND status = 'pending'`,
          )
          .run(JSON.stringify(expiredProposal), nowMs, nowIso, current.proposalId);

        if (Number(expireRes.changes) === 1) {
          const expiredEvent = this.insertEventInTx(
            "dispatch.proposal.expired",
            { proposal: expiredProposal as unknown as JsonObject },
            nowMs,
          );
          this.pruneInTx(nowMs);
          return {
            won: false as const,
            currentProposal: expiredProposal,
            expiredEvent,
          };
        }
      }

      if (current.status !== "pending") {
        return { won: false as const, currentProposal: current };
      }

      const claimed = dispatchProposalSchema.parse({
        ...current,
        status: input.nextStatus,
        ...(input.editedPrompt !== undefined ? { editedPrompt: input.editedPrompt } : {}),
        ...(input.approvedRuntimeMode !== undefined
          ? { approvedRuntimeMode: input.approvedRuntimeMode }
          : {}),
        ...(input.approvedInteractionMode !== undefined
          ? { approvedInteractionMode: input.approvedInteractionMode }
          : {}),
        resolvedAt: nowIso,
        resolvedByDeviceId: input.deviceId,
        resolvedByClientActionId: input.clientActionId,
        ...(input.resolutionReason !== undefined
          ? { resolutionReason: input.resolutionReason }
          : {}),
        updatedAt: nowIso,
      });

      const updateRes = this.db
        .prepare(
          `UPDATE dispatch_proposals
           SET status = ?,
               proposal_json = ?,
               resolved_at_ms = ?,
               resolved_by_device_id = ?,
               resolved_by_client_action_id = ?,
               updated_at = ?
           WHERE proposal_id = ? AND status = 'pending' AND expires_at_ms > ?`,
        )
        .run(
          claimed.status,
          JSON.stringify(claimed),
          nowMs,
          input.deviceId,
          input.clientActionId,
          nowIso,
          input.proposalId,
          nowMs,
        );

      if (Number(updateRes.changes) !== 1) {
        const latestRow = this.db
          .prepare("SELECT proposal_json FROM dispatch_proposals WHERE proposal_id = ?")
          .get(input.proposalId) as { proposal_json: string } | undefined;
        return {
          won: false as const,
          ...(latestRow !== undefined
            ? { currentProposal: dispatchProposalSchema.parse(JSON.parse(latestRow.proposal_json)) }
            : {}),
        };
      }

      return { won: true as const, proposal: claimed };
    });

    if (!outcome.won && outcome.expiredEvent !== undefined) {
      this.latestSeq = outcome.expiredEvent.seq;
    }
    return outcome;
  }

  finalizeDispatchProposal(
    proposal: DispatchProposal,
    options?: { readonly clientActionId?: string; readonly nowMs?: number },
  ): { readonly proposal: DispatchProposal; readonly event: EventFrame } {
    this.assertOpen();
    const nowMs = options?.nowMs ?? Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const parsed = dispatchProposalSchema.parse({
      ...proposal,
      updatedAt: nowIso,
    });

    const event = this.withTransaction(() => {
      this.db
        .prepare(
          `UPDATE dispatch_proposals
           SET status = ?,
               proposal_json = ?,
               updated_at = ?
           WHERE proposal_id = ?`,
        )
        .run(parsed.status, JSON.stringify(parsed), parsed.updatedAt, parsed.proposalId);

      const inserted = this.insertEventInTx(
        "dispatch.proposal.resolved",
        { proposal: parsed as unknown as JsonObject },
        nowMs,
        undefined,
        options?.clientActionId,
      );
      this.pruneInTx(nowMs);
      return inserted;
    });

    this.latestSeq = event.seq;
    return { proposal: parsed, event };
  }

  // ---------------------------------------------------------------------------
  // Panic Stop Locks & Per-Mind-Turn Auto-Dispatch Rate Cap (#53)
  // ---------------------------------------------------------------------------

  getGlobalPanicLock(): PanicLockState {
    this.assertOpen();
    const row = this.db
      .prepare(
        `SELECT scope, machine_id, active, reason, triggered_by, source, triggered_at, cleared_at, cleared_by
         FROM panic_locks WHERE lock_key = 'global'`,
      )
      .get() as PanicLockRow | undefined;

    if (row === undefined) {
      return panicLockStateSchema.parse({ active: false, scope: "global" });
    }
    return this.rowToPanicLockState(row);
  }

  getMachinePanicLock(machineId: string): PanicLockState | undefined {
    this.assertOpen();
    const row = this.db
      .prepare(
        `SELECT scope, machine_id, active, reason, triggered_by, source, triggered_at, cleared_at, cleared_by
         FROM panic_locks WHERE lock_key = ?`,
      )
      .get(`machine:${machineId}`) as PanicLockRow | undefined;

    if (row === undefined) {
      return undefined;
    }
    return this.rowToPanicLockState(row);
  }

  listActiveMachinePanicLocks(): PanicLockState[] {
    this.assertOpen();
    const rows = this.db
      .prepare(
        `SELECT scope, machine_id, active, reason, triggered_by, source, triggered_at, cleared_at, cleared_by
         FROM panic_locks
         WHERE scope = 'machine' AND active = 1
         ORDER BY machine_id ASC`,
      )
      .all() as unknown as PanicLockRow[];

    return rows.map((row) => this.rowToPanicLockState(row));
  }

  setPanicLock(lock: PanicLockState, nowMs: number = Date.now()): PanicLockState {
    this.assertOpen();
    const parsed = panicLockStateSchema.parse(lock);
    const lockKey =
      parsed.scope === "global" ? "global" : `machine:${parsed.machineId ?? "unknown"}`;
    const nowIso = new Date(nowMs).toISOString();

    this.withTransaction(() => {
      this.db
        .prepare(
          `INSERT INTO panic_locks (
            lock_key, scope, machine_id, active, reason, triggered_by, source,
            triggered_at, cleared_at, cleared_by, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(lock_key) DO UPDATE SET
            scope = excluded.scope,
            machine_id = excluded.machine_id,
            active = excluded.active,
            reason = excluded.reason,
            triggered_by = excluded.triggered_by,
            source = excluded.source,
            triggered_at = excluded.triggered_at,
            cleared_at = excluded.cleared_at,
            cleared_by = excluded.cleared_by,
            updated_at = excluded.updated_at`,
        )
        .run(
          lockKey,
          parsed.scope,
          parsed.machineId ?? null,
          parsed.active ? 1 : 0,
          parsed.reason ?? null,
          parsed.triggeredBy ?? null,
          parsed.source ?? null,
          parsed.triggeredAt ?? null,
          parsed.clearedAt ?? null,
          parsed.clearedBy ?? null,
          nowIso,
        );
    });

    return parsed;
  }

  /**
   * Atomically cancels ALL `pending` Dispatch Proposals in scope (global or specific Machine)
   * and emits a `dispatch.proposal.resolved` event (`status: "cancelled"`) for each one.
   */
  cancelPendingDispatchProposals(input: {
    readonly machineId?: string;
    readonly reason: string;
    readonly deviceId?: string;
    readonly clientActionId?: string;
    readonly nowMs?: number;
  }): Array<{ readonly proposal: DispatchProposal; readonly event: EventFrame }> {
    this.assertOpen();
    const nowMs = input.nowMs ?? Date.now();
    const nowIso = new Date(nowMs).toISOString();

    const cancelled = this.withTransaction(() => {
      const pendingRows = (input.machineId !== undefined
        ? this.db
            .prepare(
              `SELECT proposal_id, proposal_json FROM dispatch_proposals
                 WHERE status = 'pending' AND target_machine_id = ?
                 ORDER BY created_at_ms ASC, proposal_id ASC`,
            )
            .all(input.machineId)
        : this.db
            .prepare(
              `SELECT proposal_id, proposal_json FROM dispatch_proposals
                 WHERE status = 'pending'
                 ORDER BY created_at_ms ASC, proposal_id ASC`,
            )
            .all()) as unknown as Array<{ proposal_id: string; proposal_json: string }>;

      const outcomes: Array<{ readonly proposal: DispatchProposal; readonly event: EventFrame }> =
        [];

      for (const row of pendingRows) {
        const current = dispatchProposalSchema.parse(JSON.parse(row.proposal_json));
        const nextProposal = dispatchProposalSchema.parse({
          ...current,
          status: "cancelled",
          resolvedAt: nowIso,
          ...(input.deviceId !== undefined ? { resolvedByDeviceId: input.deviceId } : {}),
          ...(input.clientActionId !== undefined
            ? { resolvedByClientActionId: input.clientActionId }
            : {}),
          resolutionReason: input.reason,
          updatedAt: nowIso,
        });

        const res = this.db
          .prepare(
            `UPDATE dispatch_proposals
             SET status = 'cancelled',
                 proposal_json = ?,
                 resolved_at_ms = ?,
                 resolved_by_device_id = ?,
                 resolved_by_client_action_id = ?,
                 updated_at = ?
             WHERE proposal_id = ? AND status = 'pending'`,
          )
          .run(
            JSON.stringify(nextProposal),
            nowMs,
            input.deviceId ?? null,
            input.clientActionId ?? null,
            nowIso,
            current.proposalId,
          );

        if (Number(res.changes) === 1) {
          const ev = this.insertEventInTx(
            "dispatch.proposal.resolved",
            { proposal: nextProposal as unknown as JsonObject },
            nowMs,
            undefined,
            input.clientActionId,
          );
          outcomes.push({ proposal: nextProposal, event: ev });
        }
      }

      if (outcomes.length > 0) {
        this.pruneInTx(nowMs);
      }
      return outcomes;
    });

    const last = cancelled[cancelled.length - 1];
    if (last !== undefined) {
      this.latestSeq = last.event.seq;
    }
    return cancelled;
  }

  /**
   * Atomically checks and reserves one auto-dispatch slot for `(mindSessionId, mindTurnId)`
   * up to `maxCount` (default 3 per ADR-0005 / #53). Persisted across Hub restarts.
   */
  reserveMindTurnAutoDispatchSlot(input: {
    readonly mindSessionId: string;
    readonly mindTurnId: string;
    readonly maxCount: number;
    readonly nowMs?: number;
  }): { readonly allowed: boolean; readonly count: number } {
    this.assertOpen();
    const nowMs = input.nowMs ?? Date.now();
    return this.withTransaction(() => {
      const row = this.db
        .prepare(
          `SELECT dispatch_count FROM mind_turn_auto_dispatch_counts
           WHERE mind_session_id = ? AND mind_turn_id = ?`,
        )
        .get(input.mindSessionId, input.mindTurnId) as { dispatch_count: number } | undefined;
      const currentCount = row?.dispatch_count ?? 0;
      if (currentCount >= input.maxCount) {
        return { allowed: false, count: currentCount };
      }
      const nextCount = currentCount + 1;
      this.db
        .prepare(
          `INSERT INTO mind_turn_auto_dispatch_counts (
            mind_session_id, mind_turn_id, dispatch_count, updated_at_ms
          ) VALUES (?, ?, ?, ?)
          ON CONFLICT(mind_session_id, mind_turn_id) DO UPDATE SET
            dispatch_count = excluded.dispatch_count,
            updated_at_ms = excluded.updated_at_ms`,
        )
        .run(input.mindSessionId, input.mindTurnId, nextCount, nowMs);
      return { allowed: true, count: nextCount };
    });
  }

  // ---------------------------------------------------------------------------
  // APNs Device Tokens, Indexed Runtime Requests & Delivery Deduplication (#55)
  // ---------------------------------------------------------------------------

  registerApnsDeviceToken(input: {
    readonly deviceId: string;
    readonly deviceToken?: string;
    readonly environment: ApnsEnvironment;
    readonly bundleId?: string;
    readonly appVersion?: string;
    readonly pushToStartToken?: string;
    readonly preferences?: ApnsNotificationPreferences;
    readonly nowMs?: number;
  }): ApnsDeviceRegistration {
    this.assertOpen();
    const rawToken = input.deviceToken?.trim().toLowerCase();
    const normalizedToken = rawToken !== undefined && rawToken.length > 0 ? rawToken : undefined;
    const rawPushToStart = input.pushToStartToken?.trim().toLowerCase();
    const normalizedPushToStart =
      rawPushToStart !== undefined && rawPushToStart.length > 0 ? rawPushToStart : undefined;
    const nowIso = new Date(input.nowMs ?? Date.now()).toISOString();

    return this.withTransaction(() => {
      const existingByToken =
        normalizedToken !== undefined
          ? (this.db
              .prepare(
                `SELECT registered_at, push_to_start_token, notifications_enabled, only_when_needed, live_activities_enabled
                 FROM apns_device_tokens WHERE device_token = ?`,
              )
              .get(normalizedToken) as
              | {
                  registered_at: string;
                  push_to_start_token: string | null;
                  notifications_enabled: number;
                  only_when_needed: number;
                  live_activities_enabled: number;
                }
              | undefined)
          : undefined;
      const existingProfile = this.db
        .prepare(
          `SELECT bundle_id, push_to_start_token, notifications_enabled, only_when_needed, live_activities_enabled, updated_at
           FROM apns_device_push_profiles
           WHERE device_id = ?`,
        )
        .get(input.deviceId) as
        | {
            bundle_id: string | null;
            push_to_start_token: string | null;
            notifications_enabled: number;
            only_when_needed: number;
            live_activities_enabled: number;
            updated_at: string;
          }
        | undefined;
      const existingByDevice =
        existingByToken === undefined
          ? (this.db
              .prepare(
                `SELECT registered_at, push_to_start_token, notifications_enabled, only_when_needed, live_activities_enabled
                 FROM apns_device_tokens
                 WHERE device_id = ?
                 ORDER BY updated_at DESC
                 LIMIT 1`,
              )
              .get(input.deviceId) as
              | {
                  registered_at: string;
                  push_to_start_token: string | null;
                  notifications_enabled: number;
                  only_when_needed: number;
                  live_activities_enabled: number;
                }
              | undefined)
          : undefined;
      const inherited = existingByToken ?? existingProfile ?? existingByDevice;
      const registeredAt =
        existingByToken?.registered_at ??
        existingByDevice?.registered_at ??
        existingProfile?.updated_at ??
        nowIso;
      const resolvedBundleId = input.bundleId ?? existingProfile?.bundle_id ?? undefined;
      const pushToStartToken = normalizedPushToStart ?? inherited?.push_to_start_token ?? undefined;
      const preferences: ApnsNotificationPreferences =
        input.preferences !== undefined
          ? apnsNotificationPreferencesSchema.parse(input.preferences)
          : inherited !== undefined
            ? {
                notificationsEnabled: inherited.notifications_enabled === 1,
                onlyWhenNeeded: inherited.only_when_needed === 1,
                liveActivitiesEnabled: inherited.live_activities_enabled === 1,
              }
            : DEFAULT_APNS_NOTIFICATION_PREFERENCES;

      if (normalizedToken !== undefined) {
        this.db
          .prepare(
            `INSERT OR REPLACE INTO apns_device_tokens (
              device_token, device_id, environment, bundle_id, app_version,
              push_to_start_token, notifications_enabled, only_when_needed, live_activities_enabled,
              registered_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            normalizedToken,
            input.deviceId,
            input.environment,
            resolvedBundleId ?? null,
            input.appVersion ?? null,
            pushToStartToken ?? null,
            preferences.notificationsEnabled ? 1 : 0,
            preferences.onlyWhenNeeded ? 1 : 0,
            preferences.liveActivitiesEnabled ? 1 : 0,
            registeredAt,
            nowIso,
          );
      }

      this.db
        .prepare(
          `INSERT INTO apns_device_push_profiles (
            device_id, environment, bundle_id, push_to_start_token,
            notifications_enabled, only_when_needed, live_activities_enabled, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(device_id) DO UPDATE SET
            environment = excluded.environment,
            bundle_id = COALESCE(excluded.bundle_id, apns_device_push_profiles.bundle_id),
            push_to_start_token = excluded.push_to_start_token,
            notifications_enabled = excluded.notifications_enabled,
            only_when_needed = excluded.only_when_needed,
            live_activities_enabled = excluded.live_activities_enabled,
            updated_at = excluded.updated_at`,
        )
        .run(
          input.deviceId,
          input.environment,
          resolvedBundleId ?? null,
          pushToStartToken ?? null,
          preferences.notificationsEnabled ? 1 : 0,
          preferences.onlyWhenNeeded ? 1 : 0,
          preferences.liveActivitiesEnabled ? 1 : 0,
          nowIso,
        );

      if (normalizedToken === undefined) {
        this.db
          .prepare(
            `UPDATE apns_device_tokens
             SET push_to_start_token = ?,
                 notifications_enabled = ?,
                 only_when_needed = ?,
                 live_activities_enabled = ?,
                 updated_at = ?
             WHERE device_id = ?`,
          )
          .run(
            pushToStartToken ?? null,
            preferences.notificationsEnabled ? 1 : 0,
            preferences.onlyWhenNeeded ? 1 : 0,
            preferences.liveActivitiesEnabled ? 1 : 0,
            nowIso,
            input.deviceId,
          );
      } else if (input.preferences !== undefined || normalizedPushToStart !== undefined) {
        this.db
          .prepare(
            `UPDATE apns_device_tokens
             SET push_to_start_token = ?,
                 notifications_enabled = ?,
                 only_when_needed = ?,
                 live_activities_enabled = ?,
                 updated_at = ?
             WHERE device_id = ? AND device_token <> ?`,
          )
          .run(
            pushToStartToken ?? null,
            preferences.notificationsEnabled ? 1 : 0,
            preferences.onlyWhenNeeded ? 1 : 0,
            preferences.liveActivitiesEnabled ? 1 : 0,
            nowIso,
            input.deviceId,
            normalizedToken,
          );
      }

      return apnsDeviceRegistrationSchema.parse({
        deviceId: input.deviceId,
        ...(normalizedToken !== undefined ? { deviceToken: normalizedToken } : {}),
        environment: input.environment,
        ...(resolvedBundleId !== undefined ? { bundleId: resolvedBundleId } : {}),
        ...(input.appVersion !== undefined ? { appVersion: input.appVersion } : {}),
        ...(pushToStartToken !== undefined ? { pushToStartToken } : {}),
        preferences,
        registeredAt,
        updatedAt: nowIso,
      });
    });
  }

  unregisterApnsDeviceToken(input: {
    readonly deviceId: string;
    readonly deviceToken?: string;
  }): number {
    this.assertOpen();
    if (input.deviceToken !== undefined && input.deviceToken.trim().length > 0) {
      const normalizedToken = input.deviceToken.trim().toLowerCase();
      const res = this.db
        .prepare("DELETE FROM apns_device_tokens WHERE device_id = ? AND device_token = ?")
        .run(input.deviceId, normalizedToken);
      return Number(res.changes);
    }
    return this.withTransaction(() => {
      const resTokens = this.db
        .prepare("DELETE FROM apns_device_tokens WHERE device_id = ?")
        .run(input.deviceId);
      const resProfiles = this.db
        .prepare("DELETE FROM apns_device_push_profiles WHERE device_id = ?")
        .run(input.deviceId);
      const resLiveActivities = this.db
        .prepare("DELETE FROM apns_live_activities WHERE device_id = ?")
        .run(input.deviceId);
      return (
        Number(resTokens.changes) + Number(resProfiles.changes) + Number(resLiveActivities.changes)
      );
    });
  }

  deleteApnsDeviceToken(deviceToken: string): boolean {
    this.assertOpen();
    const normalizedToken = deviceToken.trim().toLowerCase();
    const res = this.db
      .prepare("DELETE FROM apns_device_tokens WHERE device_token = ?")
      .run(normalizedToken);
    return Number(res.changes) > 0;
  }

  clearApnsPushToStartToken(pushToStartToken: string): boolean {
    this.assertOpen();
    const normalized = pushToStartToken.trim().toLowerCase();
    return this.withTransaction(() => {
      const resTokens = this.db
        .prepare(
          "UPDATE apns_device_tokens SET push_to_start_token = NULL WHERE push_to_start_token = ?",
        )
        .run(normalized);
      const resProfiles = this.db
        .prepare(
          "UPDATE apns_device_push_profiles SET push_to_start_token = NULL WHERE push_to_start_token = ?",
        )
        .run(normalized);
      return Number(resTokens.changes) > 0 || Number(resProfiles.changes) > 0;
    });
  }

  getApnsDevicePushProfile(deviceId: string): ApnsDevicePushProfile | undefined {
    this.assertOpen();
    const row = this.db
      .prepare(
        `SELECT p.*
         FROM apns_device_push_profiles p
         INNER JOIN devices d ON d.device_id = p.device_id
         WHERE d.status = 'active' AND d.role = 'client' AND p.device_id = ?`,
      )
      .get(deviceId) as unknown as ApnsDevicePushProfileRow | undefined;
    return row !== undefined ? this.mapApnsDevicePushProfileRow(row) : undefined;
  }

  listActiveApnsDevicePushProfiles(): ApnsDevicePushProfile[] {
    this.assertOpen();
    const rows = this.db
      .prepare(
        `SELECT p.*
         FROM apns_device_push_profiles p
         INNER JOIN devices d ON d.device_id = p.device_id
         WHERE d.status = 'active' AND d.role = 'client'
         ORDER BY p.updated_at DESC, p.device_id ASC`,
      )
      .all() as unknown as ApnsDevicePushProfileRow[];
    return rows.map((row) => this.mapApnsDevicePushProfileRow(row));
  }

  private mapApnsDevicePushProfileRow(row: ApnsDevicePushProfileRow): ApnsDevicePushProfile {
    return {
      deviceId: row.device_id,
      environment: apnsEnvironmentSchema.parse(row.environment),
      ...(row.bundle_id !== null ? { bundleId: row.bundle_id } : {}),
      ...(row.push_to_start_token !== null ? { pushToStartToken: row.push_to_start_token } : {}),
      preferences: {
        notificationsEnabled: row.notifications_enabled === 1,
        onlyWhenNeeded: row.only_when_needed === 1,
        liveActivitiesEnabled: row.live_activities_enabled === 1,
      },
      updatedAt: row.updated_at,
    };
  }

  pruneExpiredEndedLiveActivityBaselines(cutoffMs: number, nowMs: number = Date.now()): number {
    this.assertOpen();
    const nowIso = new Date(nowMs).toISOString();
    const res = this.db
      .prepare(
        `UPDATE apns_live_activities
         SET ended_baseline_json = NULL,
             last_aggregate_json = NULL,
             updated_at = ?
         WHERE activity_push_token IS NULL
           AND ended_at_ms IS NOT NULL
           AND ended_at_ms <= ?
           AND (ended_baseline_json IS NOT NULL OR last_aggregate_json IS NOT NULL)`,
      )
      .run(nowIso, cutoffMs);
    return Number(res.changes);
  }

  listActiveApnsDeviceTokens(deviceId?: string): ApnsDeviceRegistration[] {
    this.assertOpen();
    const rows = (deviceId !== undefined
      ? this.db
          .prepare(
            `SELECT t.device_token, t.device_id, t.environment, t.bundle_id, t.app_version,
                    t.push_to_start_token, t.notifications_enabled, t.only_when_needed, t.live_activities_enabled,
                    t.registered_at, t.updated_at
               FROM apns_device_tokens t
               INNER JOIN devices d ON d.device_id = t.device_id
               WHERE d.status = 'active' AND d.role = 'client' AND t.device_id = ?
               ORDER BY t.updated_at DESC, t.device_token ASC`,
          )
          .all(deviceId)
      : this.db
          .prepare(
            `SELECT t.device_token, t.device_id, t.environment, t.bundle_id, t.app_version,
                    t.push_to_start_token, t.notifications_enabled, t.only_when_needed, t.live_activities_enabled,
                    t.registered_at, t.updated_at
               FROM apns_device_tokens t
               INNER JOIN devices d ON d.device_id = t.device_id
               WHERE d.status = 'active' AND d.role = 'client'
               ORDER BY t.updated_at DESC, t.device_token ASC`,
          )
          .all()) as unknown as ApnsDeviceTokenRow[];

    return rows.map((row) =>
      apnsDeviceRegistrationSchema.parse({
        deviceId: row.device_id,
        deviceToken: row.device_token,
        environment: row.environment,
        ...(row.bundle_id !== null ? { bundleId: row.bundle_id } : {}),
        ...(row.app_version !== null ? { appVersion: row.app_version } : {}),
        ...(row.push_to_start_token !== null ? { pushToStartToken: row.push_to_start_token } : {}),
        preferences: {
          notificationsEnabled: row.notifications_enabled === 1,
          onlyWhenNeeded: row.only_when_needed === 1,
          liveActivitiesEnabled: row.live_activities_enabled === 1,
        },
        registeredAt: row.registered_at,
        updatedAt: row.updated_at,
      }),
    );
  }

  registerApnsLiveActivity(input: {
    readonly deviceId: string;
    readonly activityPushToken: string;
    readonly activityId?: string;
    readonly environment: ApnsEnvironment;
    readonly bundleId?: string;
    readonly nowMs?: number;
  }): ApnsLiveActivityRecord {
    this.assertOpen();
    const normalizedToken = input.activityPushToken.trim().toLowerCase();
    const nowIso = new Date(input.nowMs ?? Date.now()).toISOString();

    return this.withTransaction(() => {
      const existing = this.db
        .prepare("SELECT * FROM apns_live_activities WHERE device_id = ?")
        .get(input.deviceId) as unknown as ApnsLiveActivityRow | undefined;

      this.db
        .prepare(
          `INSERT INTO apns_live_activities (
            device_id, activity_push_token, activity_id, environment, bundle_id,
            remote_start_queued_at_ms, remote_started_at_ms, last_aggregate_json,
            last_delivery_at_ms, ended_at_ms, ended_baseline_json, updated_at
          ) VALUES (?, ?, ?, ?, ?, NULL, NULL, ?, ?, NULL, ?, ?)
          ON CONFLICT(device_id) DO UPDATE SET
            activity_push_token = excluded.activity_push_token,
            activity_id = excluded.activity_id,
            environment = excluded.environment,
            bundle_id = excluded.bundle_id,
            remote_start_queued_at_ms = NULL,
            remote_started_at_ms = NULL,
            ended_at_ms = NULL,
            updated_at = excluded.updated_at`,
        )
        .run(
          input.deviceId,
          normalizedToken,
          input.activityId ?? existing?.activity_id ?? null,
          input.environment,
          input.bundleId ?? existing?.bundle_id ?? null,
          existing?.last_aggregate_json ?? null,
          existing?.last_delivery_at_ms ?? null,
          existing?.ended_baseline_json ?? null,
          nowIso,
        );

      const updated = this.db
        .prepare("SELECT * FROM apns_live_activities WHERE device_id = ?")
        .get(input.deviceId) as unknown as ApnsLiveActivityRow;
      return this.rowToApnsLiveActivity(updated);
    });
  }

  unregisterApnsLiveActivity(input: {
    readonly deviceId: string;
    readonly activityPushToken?: string;
    readonly activityId?: string;
  }): number {
    this.assertOpen();
    const token = input.activityPushToken?.trim().toLowerCase();
    const activityId = input.activityId?.trim();
    if (
      token !== undefined &&
      token.length > 0 &&
      activityId !== undefined &&
      activityId.length > 0
    ) {
      const res = this.db
        .prepare(
          `DELETE FROM apns_live_activities
           WHERE device_id = ? AND activity_push_token = ? AND activity_id = ?`,
        )
        .run(input.deviceId, token, activityId);
      return Number(res.changes);
    }
    if (token !== undefined && token.length > 0) {
      const res = this.db
        .prepare("DELETE FROM apns_live_activities WHERE device_id = ? AND activity_push_token = ?")
        .run(input.deviceId, token);
      return Number(res.changes);
    }
    if (activityId !== undefined && activityId.length > 0) {
      const res = this.db
        .prepare("DELETE FROM apns_live_activities WHERE device_id = ? AND activity_id = ?")
        .run(input.deviceId, activityId);
      return Number(res.changes);
    }
    const res = this.db
      .prepare("DELETE FROM apns_live_activities WHERE device_id = ?")
      .run(input.deviceId);
    return Number(res.changes);
  }

  clearApnsLiveActivityPushToken(activityPushToken: string, nowMs: number = Date.now()): boolean {
    this.assertOpen();
    const normalized = activityPushToken.trim().toLowerCase();
    const nowIso = new Date(nowMs).toISOString();
    const res = this.db
      .prepare(
        `UPDATE apns_live_activities
         SET activity_push_token = NULL, updated_at = ?
         WHERE activity_push_token = ?`,
      )
      .run(nowIso, normalized);
    return Number(res.changes) > 0;
  }

  getApnsLiveActivity(deviceId: string): ApnsLiveActivityRecord | undefined {
    this.assertOpen();
    const row = this.db
      .prepare("SELECT * FROM apns_live_activities WHERE device_id = ?")
      .get(deviceId) as unknown as ApnsLiveActivityRow | undefined;
    return row !== undefined ? this.rowToApnsLiveActivity(row) : undefined;
  }

  listActiveApnsLiveActivities(): ApnsLiveActivityRecord[] {
    this.assertOpen();
    const rows = this.db
      .prepare(
        `SELECT la.*
         FROM apns_live_activities la
         INNER JOIN devices d ON d.device_id = la.device_id
         WHERE d.status = 'active' AND d.role = 'client'
         ORDER BY la.updated_at DESC, la.device_id ASC`,
      )
      .all() as unknown as ApnsLiveActivityRow[];
    return rows.map((row) => this.rowToApnsLiveActivity(row));
  }

  updateApnsLiveActivityDeliveryState(input: {
    readonly deviceId: string;
    readonly environment: ApnsEnvironment;
    readonly bundleId?: string;
    readonly remoteStartQueuedAtMs?: number | null;
    readonly remoteStartedAtMs?: number | null;
    readonly lastAggregateJson?: string | null;
    readonly lastDeliveryAtMs?: number | null;
    readonly endedAtMs?: number | null;
    readonly endedBaselineJson?: string | null;
    readonly clearActivityPushToken?: boolean;
    readonly nowMs?: number;
  }): ApnsLiveActivityRecord {
    this.assertOpen();
    const nowIso = new Date(input.nowMs ?? Date.now()).toISOString();
    return this.withTransaction(() => {
      const existing = this.db
        .prepare("SELECT * FROM apns_live_activities WHERE device_id = ?")
        .get(input.deviceId) as unknown as ApnsLiveActivityRow | undefined;
      const nextToken =
        input.clearActivityPushToken === true ? null : (existing?.activity_push_token ?? null);
      const nextRemoteStartQueued =
        input.remoteStartQueuedAtMs !== undefined
          ? input.remoteStartQueuedAtMs
          : (existing?.remote_start_queued_at_ms ?? null);
      const nextRemoteStarted =
        input.remoteStartedAtMs !== undefined
          ? input.remoteStartedAtMs
          : (existing?.remote_started_at_ms ?? null);
      const nextLastAggregate =
        input.lastAggregateJson !== undefined
          ? input.lastAggregateJson
          : (existing?.last_aggregate_json ?? null);
      const nextLastDelivery =
        input.lastDeliveryAtMs !== undefined
          ? input.lastDeliveryAtMs
          : (existing?.last_delivery_at_ms ?? null);
      const nextEndedAt =
        input.endedAtMs !== undefined ? input.endedAtMs : (existing?.ended_at_ms ?? null);
      const nextEndedBaseline =
        input.endedBaselineJson !== undefined
          ? input.endedBaselineJson
          : (existing?.ended_baseline_json ?? null);

      this.db
        .prepare(
          `INSERT INTO apns_live_activities (
            device_id, activity_push_token, activity_id, environment, bundle_id,
            remote_start_queued_at_ms, remote_started_at_ms, last_aggregate_json,
            last_delivery_at_ms, ended_at_ms, ended_baseline_json, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(device_id) DO UPDATE SET
            activity_push_token = excluded.activity_push_token,
            environment = excluded.environment,
            bundle_id = excluded.bundle_id,
            remote_start_queued_at_ms = excluded.remote_start_queued_at_ms,
            remote_started_at_ms = excluded.remote_started_at_ms,
            last_aggregate_json = excluded.last_aggregate_json,
            last_delivery_at_ms = excluded.last_delivery_at_ms,
            ended_at_ms = excluded.ended_at_ms,
            ended_baseline_json = excluded.ended_baseline_json,
            updated_at = excluded.updated_at`,
        )
        .run(
          input.deviceId,
          nextToken,
          existing?.activity_id ?? null,
          input.environment,
          input.bundleId ?? existing?.bundle_id ?? null,
          nextRemoteStartQueued,
          nextRemoteStarted,
          nextLastAggregate,
          nextLastDelivery,
          nextEndedAt,
          nextEndedBaseline,
          nowIso,
        );

      const updated = this.db
        .prepare("SELECT * FROM apns_live_activities WHERE device_id = ?")
        .get(input.deviceId) as unknown as ApnsLiveActivityRow;
      return this.rowToApnsLiveActivity(updated);
    });
  }

  buildApnsActivityProjection(nowMs: number = Date.now()): ApnsActivityProjection {
    this.assertOpen();
    const nowIso = new Date(nowMs).toISOString();
    this.db.prepare("DELETE FROM session_activity_states WHERE expires_at_ms <= ?").run(nowMs);

    const rowsByKey = new Map<string, ApnsActivityRow>();
    const expiresAtMsByKey = new Map<string, number>();

    // 1. Pending Dispatch Proposals (highest priority: waiting_for_approval)
    const pendingProposals = this.listDispatchProposals({
      status: "pending",
      limit: 100,
    }).proposals;
    for (const proposal of pendingProposals) {
      const expiresAtMs = Date.parse(proposal.expiresAt);
      if (Number.isFinite(expiresAtMs) && expiresAtMs <= nowMs) {
        continue;
      }
      const createdAtMs = Date.parse(proposal.createdAt);
      const effectiveExpiresAtMs = Number.isFinite(expiresAtMs)
        ? expiresAtMs
        : (Number.isFinite(createdAtMs) ? createdAtMs : nowMs) + ACTIVITY_WAITING_TTL_MS;
      const rowKey = `dispatch:${proposal.proposalId}`;
      expiresAtMsByKey.set(rowKey, effectiveExpiresAtMs);
      rowsByKey.set(
        rowKey,
        apnsActivityRowSchema.parse({
          rowKey,
          kind: "dispatch_proposal",
          machineId: proposal.targetMachineId,
          machineName: proposal.targetMachineName,
          projectId: proposal.targetProjectId,
          projectName: proposal.targetProjectName,
          ...(proposal.targetSessionId !== undefined
            ? { sessionId: proposal.targetSessionId }
            : {}),
          approvalId: proposal.proposalId,
          title: formatDispatchProposalActivityTitle(proposal),
          subtitle: proposal.targetProjectName,
          phase: "waiting_for_approval",
          statusLabel: activityPhaseStatusLabel("waiting_for_approval"),
          updatedAt: proposal.createdAt,
          deepLink: buildApprovalDeepLink("dispatch_proposal", proposal.proposalId),
        }),
      );
    }

    // 2. Indexed pending Runtime Requests grouped by session
    const pendingRequestsBySession = new Map<string, IndexedRuntimeRequestRecord[]>();
    const pendingReqRows = this.db
      .prepare(
        `SELECT * FROM indexed_runtime_requests
         WHERE status = 'pending'
         ORDER BY created_at DESC, request_id ASC`,
      )
      .all() as unknown as IndexedRuntimeRequestRow[];
    for (const rawRow of pendingReqRows) {
      const rec = this.rowToIndexedRuntimeRequest(rawRow);
      const list = pendingRequestsBySession.get(rec.sessionId) ?? [];
      list.push(rec);
      pendingRequestsBySession.set(rec.sessionId, list);
    }

    // 3. Persisted session_activity_states (e.g., recent 15m completed/failed or active starting/running)
    const persistedBySession = new Map<string, SessionActivityStateRow>();
    const persistedRows = this.db
      .prepare("SELECT * FROM session_activity_states WHERE expires_at_ms > ?")
      .all(nowMs) as unknown as SessionActivityStateRow[];
    for (const row of persistedRows) {
      if (row.session_id !== null) {
        persistedBySession.set(row.session_id, row);
      }
    }

    // 4. Project non-settled, non-archived Coding Sessions
    const sessionRows = this.db
      .prepare(
        `SELECT session_json
         FROM coding_sessions
         WHERE json_extract(session_json, '$.status') NOT IN ('settled', 'archived')`,
      )
      .all() as unknown as Array<{ session_json: string }>;

    for (const { session_json } of sessionRows) {
      const session = codingSessionSchema.parse(JSON.parse(session_json));
      const pendingReqs = pendingRequestsBySession.get(session.sessionId) ?? [];
      const persisted = persistedBySession.get(session.sessionId);
      const parsedPersistedPhase =
        persisted !== undefined ? apnsActivityPhaseSchema.safeParse(persisted.phase) : undefined;
      const persistedPhase = parsedPersistedPhase?.success ? parsedPersistedPhase.data : undefined;
      const machine = this.getMachine(session.machineId);
      const project = this.getProject(session.projectId);
      const sessionUpdatedMs = Date.parse(session.updatedAt);
      const effectiveUpdatedMs = Number.isFinite(sessionUpdatedMs) ? sessionUpdatedMs : nowMs;

      let phase: ApnsActivityPhase | null = null;
      let approvalId: string | undefined;
      let updatedAt = session.updatedAt;
      let deepLink = buildSessionDeepLink(session.sessionId);
      let rowExpiresAtMs: number | undefined;

      if (pendingReqs.length > 0) {
        const permReq = pendingReqs.find((r) => r.request.kind === "permission");
        const primaryReq = permReq ?? pendingReqs[0];
        if (primaryReq !== undefined) {
          const reqCreatedMs = Date.parse(primaryReq.request.createdAt);
          const effectiveReqMs = Number.isFinite(reqCreatedMs) ? reqCreatedMs : nowMs;
          if (nowMs - effectiveReqMs <= ACTIVITY_WAITING_TTL_MS) {
            phase =
              primaryReq.request.kind === "elicitation"
                ? "waiting_for_input"
                : "waiting_for_approval";
            approvalId = primaryReq.requestId;
            updatedAt = primaryReq.request.createdAt;
            deepLink = buildApprovalDeepLink("runtime_request", primaryReq.requestId);
            rowExpiresAtMs = effectiveReqMs + ACTIVITY_WAITING_TTL_MS;
          }
        }
      } else if (session.status === "awaiting_approval") {
        if (nowMs - effectiveUpdatedMs <= ACTIVITY_WAITING_TTL_MS) {
          phase = "waiting_for_approval";
          rowExpiresAtMs = effectiveUpdatedMs + ACTIVITY_WAITING_TTL_MS;
        }
      } else if (
        persisted !== undefined &&
        persistedPhase !== undefined &&
        persisted.updated_at_ms >= effectiveUpdatedMs &&
        (persistedPhase === "completed" || persistedPhase === "failed")
      ) {
        // Recent turn terminal event takes precedence over stale session.status === "running"
        phase = persistedPhase;
        updatedAt = persisted.updated_at;
        rowExpiresAtMs = persisted.expires_at_ms;
      } else if (session.status === "running") {
        if (
          persisted !== undefined &&
          (persistedPhase === "running" || persistedPhase === "starting") &&
          persisted.updated_at_ms >= effectiveUpdatedMs
        ) {
          phase = persistedPhase;
          updatedAt = persisted.updated_at;
          rowExpiresAtMs = persisted.expires_at_ms;
        } else if (nowMs - effectiveUpdatedMs <= ACTIVITY_RUNNING_TTL_MS) {
          phase = session.harnessLoaded ? "running" : "starting";
          rowExpiresAtMs = effectiveUpdatedMs + ACTIVITY_RUNNING_TTL_MS;
        }
      } else if (session.status === "failed") {
        if (persisted !== undefined && persistedPhase === "failed") {
          phase = "failed";
          updatedAt = persisted.updated_at;
          rowExpiresAtMs = persisted.expires_at_ms;
        } else if (
          this.activityTerminalTtlMs > 0 &&
          nowMs - effectiveUpdatedMs <= this.activityTerminalTtlMs
        ) {
          phase = "failed";
          rowExpiresAtMs = effectiveUpdatedMs + this.activityTerminalTtlMs;
        }
      } else if (
        persisted !== undefined &&
        (persistedPhase === "completed" || persistedPhase === "failed")
      ) {
        // Keep recent 15m completed/failed rows visible even after session.status transitions to "idle"
        phase = persistedPhase;
        updatedAt = persisted.updated_at;
        rowExpiresAtMs = persisted.expires_at_ms;
      } else if (
        session.status !== "interrupted" &&
        session.status !== "idle" &&
        persisted !== undefined &&
        persistedPhase === "starting"
      ) {
        phase = "starting";
        updatedAt = persisted.updated_at;
        rowExpiresAtMs = persisted.expires_at_ms;
      } else if (
        session.status === "idle" &&
        persisted !== undefined &&
        (persistedPhase === "starting" || persistedPhase === "running") &&
        persisted.updated_at_ms >= effectiveUpdatedMs
      ) {
        // A turn event can precede the corresponding session snapshot.
        phase = persistedPhase;
        updatedAt = persisted.updated_at;
        rowExpiresAtMs = persisted.expires_at_ms;
      }

      if (phase === null) {
        continue;
      }

      const rowKey = `session:${session.sessionId}`;
      const projectName = project?.name;
      const title =
        session.title.trim().length > 0 ? session.title.trim() : (projectName ?? "会话");
      if (rowExpiresAtMs !== undefined) {
        expiresAtMsByKey.set(rowKey, rowExpiresAtMs);
      }
      rowsByKey.set(
        rowKey,
        apnsActivityRowSchema.parse({
          rowKey,
          kind: "coding_session",
          machineId: session.machineId,
          ...(machine?.name !== undefined ? { machineName: machine.name } : {}),
          projectId: session.projectId,
          ...(projectName !== undefined ? { projectName } : {}),
          sessionId: session.sessionId,
          ...(approvalId !== undefined ? { approvalId } : {}),
          title,
          ...(projectName !== undefined ? { subtitle: projectName } : {}),
          phase,
          statusLabel: activityPhaseStatusLabel(phase),
          updatedAt,
          deepLink,
        }),
      );
    }

    const sorted = [...rowsByKey.values()].sort(compareActivityRows);
    const activeCount = sorted.filter((row) => isActiveActivityPhase(row.phase)).length;
    const activities = sorted.slice(0, APNS_LIVE_ACTIVITY_MAX_ROWS);

    let maxExpiresAtMs: number | null = null;
    for (const row of activities) {
      const exp = expiresAtMsByKey.get(row.rowKey);
      if (exp !== undefined && (maxExpiresAtMs === null || exp > maxExpiresAtMs)) {
        maxExpiresAtMs = exp;
      }
    }

    const aggregate = apnsActivityAggregateStateSchema.parse({
      activeCount,
      updatedAt: nowIso,
      activities,
    });

    return { aggregate, maxExpiresAtMs };
  }

  buildApnsActivityAggregateState(nowMs: number = Date.now()): ApnsActivityAggregateState {
    return this.buildApnsActivityProjection(nowMs).aggregate;
  }

  private hasVisibleMainAssistantReplyInTx(
    machineId: string,
    sessionId: string,
    epochId: string,
    turnId: string,
  ): boolean {
    const rows = this.db
      .prepare(
        `SELECT text_content, payload_json
         FROM session_transcript_events
         WHERE machine_id = ? AND session_id = ? AND epoch_id = ? AND turn_id = ?
           AND event = 'session.assistant_message'`,
      )
      .all(machineId, sessionId, epochId, turnId) as unknown as Array<{
      text_content: string | null;
      payload_json: string;
    }>;

    for (const row of rows) {
      let payload: Record<string, unknown> | null = null;
      try {
        const parsed = JSON.parse(row.payload_json) as unknown;
        if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
          payload = parsed as Record<string, unknown>;
        }
      } catch {
        payload = null;
      }
      if (payload !== null && isSubagentPayload(payload)) {
        continue;
      }
      const trimmedText = (row.text_content ?? "").trim();
      if (trimmedText.length > 0) {
        return true;
      }
      if (payload !== null && payload.contentRef !== undefined && payload.contentRef !== null) {
        return true;
      }
    }
    return false;
  }

  private upsertCodingSessionActivityStateInTx(input: {
    readonly machineId: string;
    readonly sessionId: string;
    readonly projectId: string;
    readonly title: string;
    readonly phase: ApnsActivityPhase;
    readonly timestampIso: string;
    readonly ttlMs: number;
    readonly nowMs: number;
  }): void {
    const parsedMs = Date.parse(input.timestampIso);
    const tsMs = Number.isFinite(parsedMs) ? parsedMs : input.nowMs;
    const proj = input.projectId !== "unknown" ? this.getProject(input.projectId) : undefined;
    this.upsertSessionActivityStateInTx({
      rowKey: `session:${input.sessionId}`,
      kind: "coding_session",
      machineId: input.machineId,
      projectId: input.projectId,
      sessionId: input.sessionId,
      phase: input.phase,
      title: input.title,
      ...(proj?.name !== undefined ? { subtitle: proj.name } : {}),
      deepLink: buildSessionDeepLink(input.sessionId),
      updatedAt: new Date(tsMs).toISOString(),
      updatedAtMs: tsMs,
      expiresAtMs: tsMs + input.ttlMs,
    });
  }

  private upsertSessionActivityStateInTx(input: {
    readonly rowKey: string;
    readonly kind: "coding_session" | "dispatch_proposal";
    readonly machineId: string;
    readonly projectId?: string;
    readonly sessionId?: string;
    readonly approvalId?: string;
    readonly phase: ApnsActivityPhase;
    readonly title: string;
    readonly subtitle?: string;
    readonly deepLink: string;
    readonly updatedAt: string;
    readonly updatedAtMs: number;
    readonly expiresAtMs: number;
  }): void {
    apnsActivityRowKindSchema.parse(input.kind);
    apnsActivityPhaseSchema.parse(input.phase);
    this.db
      .prepare(
        `INSERT OR REPLACE INTO session_activity_states (
          row_key, kind, machine_id, project_id, session_id, approval_id,
          phase, title, subtitle, deep_link, updated_at, updated_at_ms, expires_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.rowKey,
        input.kind,
        input.machineId,
        input.projectId ?? null,
        input.sessionId ?? null,
        input.approvalId ?? null,
        input.phase,
        input.title,
        input.subtitle ?? null,
        input.deepLink,
        input.updatedAt,
        input.updatedAtMs,
        input.expiresAtMs,
      );
  }

  private rowToApnsLiveActivity(row: ApnsLiveActivityRow): ApnsLiveActivityRecord {
    return {
      deviceId: row.device_id,
      ...(row.activity_push_token !== null ? { activityPushToken: row.activity_push_token } : {}),
      ...(row.activity_id !== null ? { activityId: row.activity_id } : {}),
      environment: apnsEnvironmentSchema.parse(row.environment),
      ...(row.bundle_id !== null ? { bundleId: row.bundle_id } : {}),
      ...(row.remote_start_queued_at_ms !== null
        ? { remoteStartQueuedAtMs: row.remote_start_queued_at_ms }
        : {}),
      ...(row.remote_started_at_ms !== null ? { remoteStartedAtMs: row.remote_started_at_ms } : {}),
      ...(row.last_aggregate_json !== null ? { lastAggregateJson: row.last_aggregate_json } : {}),
      ...(row.last_delivery_at_ms !== null ? { lastDeliveryAtMs: row.last_delivery_at_ms } : {}),
      ...(row.ended_at_ms !== null ? { endedAtMs: row.ended_at_ms } : {}),
      ...(row.ended_baseline_json !== null ? { endedBaselineJson: row.ended_baseline_json } : {}),
      updatedAt: row.updated_at,
    };
  }

  upsertIndexedRuntimeRequest(input: {
    readonly machineId: string;
    readonly projectId: string;
    readonly request: RuntimeRequest;
    readonly nowMs?: number;
  }): IndexedRuntimeRequestRecord | undefined {
    this.assertOpen();
    return this.withTransaction(() =>
      this.upsertIndexedRuntimeRequestInTx(
        input.machineId,
        input.projectId,
        input.request,
        input.nowMs ?? Date.now(),
      ),
    );
  }

  getIndexedRuntimeRequest(requestId: string): IndexedRuntimeRequestRecord | undefined {
    this.assertOpen();
    const row = this.db
      .prepare("SELECT * FROM indexed_runtime_requests WHERE request_id = ?")
      .get(requestId) as unknown as IndexedRuntimeRequestRow | undefined;
    return row !== undefined ? this.rowToIndexedRuntimeRequest(row) : undefined;
  }

  listPendingIndexedRuntimeRequestsBySession(sessionId: string): IndexedRuntimeRequestRecord[] {
    this.assertOpen();
    const rows = this.db
      .prepare(
        `SELECT * FROM indexed_runtime_requests
         WHERE session_id = ? AND status = 'pending'
         ORDER BY created_at ASC, request_id ASC`,
      )
      .all(sessionId) as unknown as IndexedRuntimeRequestRow[];
    return rows.map((row) => this.rowToIndexedRuntimeRequest(row));
  }

  markApnsApprovalPushed(
    collapseId: string,
    kind: ApprovalKind,
    approvalId: string,
    nowMs: number = Date.now(),
  ): void {
    this.assertOpen();
    this.db
      .prepare(
        `INSERT INTO apns_approval_deliveries (
          collapse_id, kind, approval_id, pushed_at_ms, withdrawn_at_ms
        ) VALUES (?, ?, ?, ?, NULL)
        ON CONFLICT(collapse_id) DO UPDATE SET
          pushed_at_ms = excluded.pushed_at_ms`,
      )
      .run(collapseId, kind, approvalId, nowMs);
  }

  /**
   * Atomically claims the right to emit a cross-device APNs withdrawal for `collapseId`.
   * Returns true if a withdrawal should be sent (either first withdrawal after push, or `force=true`).
   */
  claimApnsApprovalWithdrawal(
    collapseId: string,
    kind: ApprovalKind,
    approvalId: string,
    options?: { readonly force?: boolean; readonly nowMs?: number },
  ): boolean {
    this.assertOpen();
    const nowMs = options?.nowMs ?? Date.now();
    const force = options?.force === true;

    return this.withTransaction(() => {
      const existing = this.db
        .prepare("SELECT withdrawn_at_ms FROM apns_approval_deliveries WHERE collapse_id = ?")
        .get(collapseId) as { withdrawn_at_ms: number | null } | undefined;

      if (existing === undefined) {
        if (!force) {
          return false;
        }
        this.db
          .prepare(
            `INSERT INTO apns_approval_deliveries (
              collapse_id, kind, approval_id, pushed_at_ms, withdrawn_at_ms
            ) VALUES (?, ?, ?, ?, ?)`,
          )
          .run(collapseId, kind, approvalId, nowMs, nowMs);
        return true;
      }

      if (existing.withdrawn_at_ms !== null && !force) {
        return false;
      }

      this.db
        .prepare("UPDATE apns_approval_deliveries SET withdrawn_at_ms = ? WHERE collapse_id = ?")
        .run(nowMs, collapseId);
      return true;
    });
  }

  private upsertIndexedRuntimeRequestInTx(
    machineId: string,
    projectId: string,
    request: RuntimeRequest,
    nowMs: number,
  ): IndexedRuntimeRequestRecord | undefined {
    const parsed = runtimeRequestSchema.parse(request);
    const existing = this.db
      .prepare("SELECT * FROM indexed_runtime_requests WHERE request_id = ?")
      .get(parsed.requestId) as unknown as IndexedRuntimeRequestRow | undefined;

    if (existing !== undefined && existing.machine_id !== machineId) {
      return undefined;
    }

    // Monotonic terminal state protection: never regress a resolved/cancelled request back to pending
    if (
      existing !== undefined &&
      (existing.status === "resolved" || existing.status === "cancelled") &&
      parsed.status === "pending"
    ) {
      return this.rowToIndexedRuntimeRequest(existing);
    }

    const nowIso = new Date(nowMs).toISOString();
    const resolvedProjectId =
      projectId !== "unknown" ? projectId : (existing?.project_id ?? "unknown");

    this.db
      .prepare(
        `INSERT OR REPLACE INTO indexed_runtime_requests (
          request_id, machine_id, project_id, session_id, turn_id, status,
          request_json, created_at, resolved_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        parsed.requestId,
        machineId,
        resolvedProjectId,
        parsed.sessionId,
        parsed.turnId,
        parsed.status,
        JSON.stringify(parsed),
        parsed.createdAt,
        parsed.resolvedAt ?? null,
        nowIso,
      );

    return {
      requestId: parsed.requestId,
      machineId,
      projectId: resolvedProjectId,
      sessionId: parsed.sessionId,
      turnId: parsed.turnId,
      request: parsed,
      updatedAt: nowIso,
    };
  }

  private rowToIndexedRuntimeRequest(row: IndexedRuntimeRequestRow): IndexedRuntimeRequestRecord {
    return {
      requestId: row.request_id,
      machineId: row.machine_id,
      projectId: row.project_id,
      sessionId: row.session_id,
      turnId: row.turn_id,
      request: runtimeRequestSchema.parse(JSON.parse(row.request_json)),
      updatedAt: row.updated_at,
    };
  }

  private rowToPanicLockState(row: PanicLockRow): PanicLockState {
    return panicLockStateSchema.parse({
      active: row.active === 1,
      scope: row.scope,
      ...(row.machine_id !== null ? { machineId: row.machine_id } : {}),
      ...(row.reason !== null ? { reason: row.reason } : {}),
      ...(row.triggered_by !== null ? { triggeredBy: row.triggered_by } : {}),
      ...(row.source !== null ? { source: row.source } : {}),
      ...(row.triggered_at !== null ? { triggeredAt: row.triggered_at } : {}),
      ...(row.cleared_at !== null ? { clearedAt: row.cleared_at } : {}),
      ...(row.cleared_by !== null ? { clearedBy: row.cleared_by } : {}),
    });
  }
}
