import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, statSync } from "node:fs";
import { basename, dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  type AttachmentKind,
  type AttachmentMetadata,
  type AttachmentSource,
  type AuthorizationLevel,
  attachmentMetadataSchema,
  authorizationLevelSchema,
  type CodingSession,
  type CodingSessionStatus,
  codingSessionSchema,
  type EventFrame,
  eventFrameSchema,
  type HandoffSourceSummary,
  type HarnessCapabilities,
  type HarnessId,
  type HarnessThinkingOption,
  handoffSourceSummarySchema,
  harnessCapabilitiesSchema,
  harnessThinkingOptionSchema,
  type InteractionMode,
  type JsonObject,
  jsonObjectSchema,
  type MachineEventType,
  type ManagedWorktree,
  managedWorktreeSchema,
  type Project,
  type ProjectQuickScript,
  projectQuickScriptSchema,
  projectSchema,
  type RuntimeMode,
  type RuntimeRequest,
  type RuntimeRequestDecision,
  type RuntimeRequestKind,
  type RuntimeRequestOption,
  type RuntimeRequestStatus,
  runtimeModeSchema,
  runtimeRequestSchema,
  type SessionCreationGetResult,
  type SessionEventType,
  type SessionOrigin,
  type SessionRuntimeRequestRespondResult,
  type SessionTurn,
  sessionPlanUpdatedPayloadSchema,
  sessionRuntimeRequestRespondResultSchema,
  sessionTelemetryUpdatedPayloadSchema,
  sessionTurnSchema,
  type ToolCallSummary,
  type TurnStatus,
} from "@koto/protocol";
import {
  createKotoError,
  EVENTS_CHANNEL,
  GLOBAL_EVENT_RETENTION_MAX_AGE_MS,
  GLOBAL_EVENT_RETENTION_MAX_COUNT,
  KotoTransportError,
  sessionChannel,
} from "@koto/transport";
import { HtmlSnapshots } from "@koto/transport/html-snapshots";
import { createDiskSpaceGuard, type DiskSpaceCheckOptions } from "./fs-atomic.ts";
import { firstQuestionTitle } from "./session-title.ts";
import {
  applySubagentAutoTitle,
  childPage,
  interruptRunningSubagents,
  migrateSubagents,
  type PublishedPages,
  projectChild,
  readSubagents,
  type SubagentTitleCandidate,
} from "./subagents.ts";

export const MACHINE_DB_SCHEMA_VERSION = 21;
export const CLIENT_ACTION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours per ADR-0008

export interface MachineStoreOptions {
  readonly dbPath: string;
  readonly machineId: string;
  readonly retentionMaxCount?: number;
  readonly retentionMaxAgeMs?: number;
  readonly appVersion?: string;
  readonly diskSpaceCheck?: DiskSpaceCheckOptions;
}

interface ProjectRow {
  project_id: string;
  machine_id: string;
  root_path: string;
  name: string;
  repo_identity: string | null;
  default_branch: string | null;
  max_runtime_mode: string | null;
  authorization_level: string | null;
  mind_max_runtime_mode: string | null;
  allow_main_workspace_dispatch: number | null;
  project_instructions: string | null;
  worktree_setup_command: string | null;
  quick_scripts_json: string | null;
  created_at: string;
  updated_at: string;
}

interface EventRow {
  seq: number;
  epoch_id: string;
  event: string;
  payload_json: string;
  client_action_id: string | null;
  timestamp: string;
}

interface ClientActionRow {
  method: string;
  result_json: string;
  created_at_ms: number;
}

interface CodingSessionRow {
  session_id: string;
  project_id: string;
  machine_id: string;
  harness_id: string;
  harness_session_id: string | null;
  title: string;
  awaiting_title: number;
  cwd: string;
  worktree_id: string | null;
  worktree_path: string | null;
  branch: string | null;
  status: string;
  runtime_mode: string;
  interaction_mode: string;
  model: string | null;
  context_window: string | null;
  fast_mode: number;
  thinking_level: string | null;
  available_thinking_levels_json: string | null;
  origin: string;
  source_mind_session_id: string | null;
  source_dispatch_proposal_id: string | null;
  handoff_from_session_id: string | null;
  side_chat_json: string | null;
  handoff_source_json: string | null;
  capabilities_json: string;
  latest_session_seq: number;
  active_turn_id: string | null;
  queued_turn_count: number;
  pending_runtime_request_count: number;
  harness_loaded: number;
  created_at: string;
  updated_at: string;
  last_activity_at: string;
}

interface ManagedWorktreeRow {
  worktree_id: string;
  project_id: string;
  machine_id: string;
  slug: string;
  path: string;
  branch: string;
  base_branch: string | null;
  status: string;
  setup_command: string | null;
  setup_exit_code: number | null;
  setup_output: string | null;
  created_at: string;
  updated_at: string;
}

interface SessionTurnRow {
  turn_id: string;
  session_id: string;
  status: string;
  prompt: string;
  attachments_json: string | null;
  runtime_mode: string;
  interaction_mode: string;
  model: string | null;
  context_window: string | null;
  fast_mode: number;
  thinking_level: string | null;
  client_action_id: string | null;
  stop_reason: string | null;
  error_message: string | null;
  created_at: string;
  started_at: string | null;
  completed_at: string | null;
  queue_order: number;
}

export type AttachmentOrigin = "local" | "hub";
export type AttachmentHubBackupStatus = "pending" | "synced" | "not_needed";

interface AttachmentRow {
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
  created_at: string;
  expires_at: string;
  expired_at: string | null;
  created_at_ms: number;
  expires_at_ms: number;
  origin: string;
  hub_backup_status: string;
  hub_backed_up_at: string | null;
}

export interface StoredAttachmentRecord {
  readonly metadata: AttachmentMetadata;
  readonly storagePath: string | null;
  readonly createdAtMs: number;
  readonly expiresAtMs: number;
  readonly origin: AttachmentOrigin;
  readonly hubBackupStatus: AttachmentHubBackupStatus;
  readonly hubBackedUpAt?: string;
}

export interface CreateAttachmentRecordInput {
  readonly attachmentId?: string;
  readonly filename: string;
  readonly mimeType: string;
  readonly kind: AttachmentKind;
  readonly source?: AttachmentSource;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly storagePath: string;
  readonly textPreview?: string;
  readonly createdAtMs: number;
  readonly expiresAtMs: number;
  readonly origin?: AttachmentOrigin;
  readonly hubBackupStatus?: AttachmentHubBackupStatus;
  readonly hubBackedUpAt?: string;
}

const synchronousRequest =
  "(kind <> 'elicitation' OR json_type(requested_schema_json, '$.async') IS NOT 'true')";

interface RuntimeRequestRow {
  request_id: string;
  session_id: string;
  turn_id: string;
  kind: string;
  status: string;
  title: string;
  message: string | null;
  tool_call_json: string | null;
  options_json: string;
  requested_schema_json: string | null;
  decision: string | null;
  selected_option_id: string | null;
  response_payload_json: string | null;
  resolved_by_client_action_id: string | null;
  resolution_reason: string | null;
  created_at: string;
  resolved_at: string | null;
}

export interface CreateRuntimeRequestInput {
  readonly requestId?: string;
  readonly sessionId: string;
  readonly turnId: string;
  readonly kind: RuntimeRequestKind;
  readonly title: string;
  readonly message?: string;
  readonly toolCall?: ToolCallSummary;
  readonly options: readonly RuntimeRequestOption[];
  readonly requestedSchema?: JsonObject;
}

export interface CreateRuntimeRequestOutcome {
  readonly request: RuntimeRequest;
  readonly session: CodingSession;
  readonly sessionEvent: EventFrame;
  readonly machineEvent: EventFrame;
}

export interface ResolveRuntimeRequestCasInput {
  readonly sessionId: string;
  readonly requestId: string;
  readonly decision: RuntimeRequestDecision;
  readonly selectedOptionId?: string;
  readonly responsePayload?: JsonObject;
  readonly resolutionReason: string;
  readonly clientActionId?: string;
}

export interface ResolveRuntimeRequestCasOutcome {
  readonly request: RuntimeRequest;
  readonly session?: CodingSession;
  readonly sessionEvent?: EventFrame;
  readonly machineEvent?: EventFrame;
  readonly result: SessionRuntimeRequestRespondResult;
  readonly deduplicated: boolean;
}

export interface CancelPendingRuntimeRequestsOutcome {
  readonly cancelledRequests: RuntimeRequest[];
  readonly sessionEvents: EventFrame[];
  readonly machineEvent?: EventFrame;
}

export interface CreateCodingSessionInput {
  readonly sideChat?: CodingSession["sideChat"];
  readonly inheritedContext?: string;
  readonly sessionId?: string;
  readonly projectId: string;
  readonly harnessId: HarnessId;
  readonly harnessSessionId?: string;
  readonly title: string;
  readonly awaitingTitle?: boolean;
  readonly cwd: string;
  readonly worktreeId?: string;
  readonly worktreePath?: string;
  readonly branch?: string;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: InteractionMode;
  readonly model?: string;
  readonly contextWindow?: string;
  readonly fastMode?: boolean;
  readonly thinkingLevel?: string;
  readonly availableThinkingLevels?: readonly HarnessThinkingOption[];
  readonly origin: SessionOrigin;
  readonly sourceMindSessionId?: string;
  readonly sourceDispatchProposalId?: string;
  readonly handoffFromSessionId?: string;
  readonly handoffSource?: HandoffSourceSummary;
  readonly capabilities: HarnessCapabilities;
  readonly harnessLoaded?: boolean;
  readonly clientActionId?: string;
}

export interface CreateCodingSessionOutcome {
  readonly session: CodingSession;
  readonly epochId: string;
  readonly machineSeq: number;
  readonly event?: EventFrame;
  readonly deduplicated: boolean;
}

export interface UpdateCodingSessionPatch {
  readonly nativeFork?: boolean;
  readonly harnessSessionId?: string | null;
  readonly title?: string;
  readonly branch?: string | null;
  readonly status?: CodingSessionStatus;
  readonly runtimeMode?: RuntimeMode;
  readonly interactionMode?: InteractionMode;
  readonly model?: string | null;
  readonly contextWindow?: string;
  readonly fastMode?: boolean;
  readonly thinkingLevel?: string | null;
  readonly availableThinkingLevels?: readonly HarnessThinkingOption[] | null;
  readonly capabilities?: HarnessCapabilities;
  readonly activeTurnId?: string | null;
  readonly queuedTurnCount?: number;
  readonly harnessLoaded?: boolean;
  readonly lastActivityAt?: string;
}

export interface EnqueueSessionTurnInput {
  readonly sessionId: string;
  readonly prompt: string;
  readonly attachments?: readonly AttachmentMetadata[];
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: InteractionMode;
  readonly model?: string;
  readonly contextWindow?: string;
  readonly fastMode?: boolean;
  readonly thinkingLevel?: string;
  readonly queued: boolean;
  readonly action?: "session.create" | "session.prompt" | "session.compact";
  readonly clientActionId?: string;
}

export interface DeleteCodingSessionOutcome {
  readonly sessionId: string;
  readonly projectId: string;
  readonly worktreeRemoved: boolean;
  readonly removedWorktreeId?: string;
  readonly epochId: string;
  readonly machineSeq: number;
  readonly event?: EventFrame;
  readonly deduplicated: boolean;
}

export interface EnqueueSessionTurnOutcome {
  readonly claimedTitle?: boolean;
  readonly session: CodingSession;
  readonly turn: SessionTurn;
  readonly queued: boolean;
  readonly epochId: string;
  readonly sessionSeq: number;
  readonly sessionEvents: EventFrame[];
  readonly machineEvent?: EventFrame;
  readonly deduplicated: boolean;
}

export interface UpdateTurnPatch {
  readonly status?: TurnStatus;
  readonly runtimeMode?: RuntimeMode;
  readonly interactionMode?: SessionTurn["interactionMode"];
  readonly stopReason?: string;
  readonly errorMessage?: string;
  readonly startedAt?: string;
  readonly completedAt?: string;
}

export interface InterruptedTurnRecovery {
  readonly sessionId: string;
  readonly turnId: string;
  readonly sessionEvent: EventFrame;
  readonly machineEvent: EventFrame;
}

export interface RegisterProjectInput {
  readonly rootPath: string;
  readonly name?: string;
  readonly repoIdentity?: string;
  readonly defaultBranch?: string;
  readonly maxRuntimeMode?: RuntimeMode;
  readonly authorizationLevel?: AuthorizationLevel;
  readonly mindMaxRuntimeMode?: RuntimeMode;
  readonly allowMainWorkspaceDispatch?: boolean;
  readonly projectInstructions?: string;
  readonly worktreeSetupCommand?: string;
  readonly quickScripts?: readonly ProjectQuickScript[];
  readonly clientActionId?: string;
}

export interface UpdateProjectInput {
  readonly projectId: string;
  readonly name?: string;
  readonly maxRuntimeMode?: RuntimeMode;
  readonly authorizationLevel?: AuthorizationLevel;
  readonly mindMaxRuntimeMode?: RuntimeMode;
  readonly allowMainWorkspaceDispatch?: boolean;
  readonly projectInstructions?: string;
  readonly worktreeSetupCommand?: string;
  readonly quickScripts?: readonly ProjectQuickScript[];
  readonly clientActionId?: string;
}

export interface CreateWorktreeRecordInput {
  readonly worktreeId?: string;
  readonly projectId: string;
  readonly slug: string;
  readonly path: string;
  readonly branch: string;
  readonly baseBranch?: string;
  readonly setupCommand?: string;
  readonly setupExitCode?: number;
  readonly setupOutput?: string;
  readonly clientActionId?: string;
}

export interface CreateWorktreeRecordOutcome {
  readonly worktree: ManagedWorktree;
  readonly epochId: string;
  readonly machineSeq: number;
  readonly event?: EventFrame;
  readonly deduplicated: boolean;
}

export interface RemoveWorktreeRecordOutcome {
  readonly worktree: ManagedWorktree;
  readonly epochId: string;
  readonly machineSeq: number;
  readonly event?: EventFrame;
  readonly deduplicated: boolean;
}

export interface UpdateProjectOutcome {
  readonly project: Project;
  readonly epochId: string;
  readonly machineSeq: number;
  readonly event?: EventFrame;
  readonly deduplicated: boolean;
}

export interface RegisterProjectOutcome {
  readonly project: Project;
  readonly epochId: string;
  readonly machineSeq: number;
  readonly event?: EventFrame;
  readonly deduplicated: boolean;
}

export interface RemoveProjectOutcome {
  readonly projectId: string;
  readonly rootPath: string;
  readonly epochId: string;
  readonly machineSeq: number;
  readonly event?: EventFrame;
  readonly deduplicated: boolean;
}

function directoryIdentity(path: string) {
  const stat = statSync(path, { bigint: true, throwIfNoEntry: false });
  return stat?.isDirectory() ? `${stat.dev}:${stat.ino}` : undefined;
}

export class MachineStore {
  readonly htmlSnapshots: HtmlSnapshots;
  lastCompletedWindow(sessionId: string, model: string | undefined): string {
    const row = this.db
      .prepare(`SELECT context_window FROM session_turns
      WHERE session_id = ? AND model IS ? AND status = 'completed'
      ORDER BY completed_at DESC LIMIT 1`)
      .get(sessionId, model ?? null);
    return typeof row?.context_window === "string" ? row.context_window : "default";
  }

  readonly dbPath: string;
  readonly machineId: string;

  private readonly db: DatabaseSync;
  private readonly dbDir: string;
  private readonly checkDiskSpace: (targetDir: string) => number;
  private readonly retentionMaxCount: number;
  private readonly retentionMaxAgeMs: number;
  private epochId: string;
  private latestSeq: number;
  private closed = false;

  constructor(options: MachineStoreOptions) {
    this.dbPath = options.dbPath;
    this.dbDir = dirname(this.dbPath);
    this.machineId = options.machineId;
    this.checkDiskSpace = createDiskSpaceGuard(options.diskSpaceCheck);
    this.retentionMaxCount = options.retentionMaxCount ?? GLOBAL_EVENT_RETENTION_MAX_COUNT;
    this.retentionMaxAgeMs = options.retentionMaxAgeMs ?? GLOBAL_EVENT_RETENTION_MAX_AGE_MS;

    this.db = new DatabaseSync(this.dbPath);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.db.exec("PRAGMA busy_timeout = 5000;");

    this.migrateIfNeeded(options.appVersion ?? "0.1.0");
    this.htmlSnapshots = new HtmlSnapshots(this.db);
    this.db.exec(`CREATE TABLE IF NOT EXISTS pending_html_uploads(
      hub TEXT NOT NULL, session_id TEXT NOT NULL, snapshot_id TEXT NOT NULL, turn_id TEXT NOT NULL,
      PRIMARY KEY(hub, session_id, snapshot_id),
      FOREIGN KEY(session_id, snapshot_id) REFERENCES html_snapshots(session_id, id) ON DELETE CASCADE
    )`);
    this.db.exec(`CREATE INDEX IF NOT EXISTS idx_session_plan
      ON session_events(session_id, epoch_id, seq) WHERE event = 'session.plan.updated'`);
    this.db.exec(`CREATE INDEX IF NOT EXISTS idx_session_speed
      ON session_events(session_id, epoch_id, seq)
      WHERE event IN ('session.turn.started', 'session.telemetry.updated')`);
    this.epochId = this.loadOrInitEpochId();
    this.latestSeq = this.loadOrInitLatestSeq();
  }

  private migrateIfNeeded(appVersion: string): void {
    const versionRow = this.db.prepare("PRAGMA user_version").get() as { user_version: number };
    const currentVersion = versionRow?.user_version ?? 0;

    if (
      currentVersion > 0 &&
      currentVersion < MACHINE_DB_SCHEMA_VERSION &&
      existsSync(this.dbPath)
    ) {
      const backupPath = `${this.dbPath}.pre-v${appVersion}.bak`;
      if (!existsSync(backupPath)) {
        copyFileSync(this.dbPath, backupPath);
      }
    }

    if (currentVersion < MACHINE_DB_SCHEMA_VERSION) {
      this.withTransaction(() => {
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS machine_meta (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
          );

          CREATE TABLE IF NOT EXISTS projects (
            project_id TEXT PRIMARY KEY,
            machine_id TEXT NOT NULL,
            root_path TEXT NOT NULL UNIQUE,
            name TEXT NOT NULL,
            repo_identity TEXT,
            default_branch TEXT,
            max_runtime_mode TEXT,
            worktree_setup_command TEXT,
            quick_scripts_json TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );

          CREATE TABLE IF NOT EXISTS machine_events (
            seq INTEGER PRIMARY KEY,
            epoch_id TEXT NOT NULL,
            event TEXT NOT NULL,
            payload_json TEXT NOT NULL,
            client_action_id TEXT,
            timestamp TEXT NOT NULL,
            created_at_ms INTEGER NOT NULL
          );

          CREATE INDEX IF NOT EXISTS idx_machine_events_epoch_seq
            ON machine_events (epoch_id, seq);

          CREATE INDEX IF NOT EXISTS idx_machine_events_created_at_ms
            ON machine_events (created_at_ms);

          CREATE TABLE IF NOT EXISTS client_actions (
            client_action_id TEXT PRIMARY KEY,
            method TEXT NOT NULL,
            result_json TEXT NOT NULL,
            created_at_ms INTEGER NOT NULL
          );
        `);
        if (currentVersion < 2) {
          this.db.exec(`
            CREATE TABLE IF NOT EXISTS coding_sessions (
              session_id TEXT PRIMARY KEY,
              project_id TEXT NOT NULL,
              machine_id TEXT NOT NULL,
              harness_id TEXT NOT NULL,
              harness_session_id TEXT,
              title TEXT NOT NULL,
              cwd TEXT NOT NULL,
              worktree_id TEXT,
              worktree_path TEXT,
              branch TEXT,
              status TEXT NOT NULL,
              runtime_mode TEXT NOT NULL,
              interaction_mode TEXT NOT NULL,
              model TEXT,
              thinking_level TEXT,
              available_thinking_levels_json TEXT,
              origin TEXT NOT NULL,
              handoff_from_session_id TEXT,
              handoff_source_json TEXT,
              capabilities_json TEXT NOT NULL,
              latest_session_seq INTEGER NOT NULL DEFAULT 0,
              active_turn_id TEXT,
              queued_turn_count INTEGER NOT NULL DEFAULT 0,
              pending_runtime_request_count INTEGER NOT NULL DEFAULT 0,
              harness_loaded INTEGER NOT NULL DEFAULT 0,
              created_at TEXT NOT NULL,
              updated_at TEXT NOT NULL,
              last_activity_at TEXT NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_coding_sessions_project
              ON coding_sessions (project_id, updated_at);

            CREATE TABLE IF NOT EXISTS session_turns (
              turn_id TEXT PRIMARY KEY,
              session_id TEXT NOT NULL,
              status TEXT NOT NULL,
              prompt TEXT NOT NULL,
              attachments_json TEXT,
              runtime_mode TEXT NOT NULL,
              interaction_mode TEXT NOT NULL,
              model TEXT,
              thinking_level TEXT,
              client_action_id TEXT,
              stop_reason TEXT,
              error_message TEXT,
              created_at TEXT NOT NULL,
              started_at TEXT,
              completed_at TEXT,
              queue_order INTEGER NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_session_turns_session_status_order
              ON session_turns (session_id, status, queue_order);

            CREATE TABLE IF NOT EXISTS session_events (
              session_id TEXT NOT NULL,
              seq INTEGER NOT NULL,
              epoch_id TEXT NOT NULL,
              event TEXT NOT NULL,
              payload_json TEXT NOT NULL,
              client_action_id TEXT,
              timestamp TEXT NOT NULL,
              created_at_ms INTEGER NOT NULL,
              PRIMARY KEY (session_id, seq)
            );

            CREATE INDEX IF NOT EXISTS idx_session_events_session_epoch_seq
              ON session_events (session_id, epoch_id, seq);
          `);
        }

        if (currentVersion < 3) {
          if (currentVersion > 0) {
            const projectCols = this.db.prepare("PRAGMA table_info(projects)").all() as Array<{
              name: string;
            }>;
            if (!projectCols.some((c) => c.name === "max_runtime_mode")) {
              this.db.exec("ALTER TABLE projects ADD COLUMN max_runtime_mode TEXT;");
            }
            const sessionCols = this.db
              .prepare("PRAGMA table_info(coding_sessions)")
              .all() as Array<{ name: string }>;
            if (!sessionCols.some((c) => c.name === "pending_runtime_request_count")) {
              this.db.exec(
                "ALTER TABLE coding_sessions ADD COLUMN pending_runtime_request_count INTEGER NOT NULL DEFAULT 0;",
              );
            }
          }

          this.db.exec(`
            CREATE TABLE IF NOT EXISTS runtime_requests (
              request_id TEXT PRIMARY KEY,
              session_id TEXT NOT NULL,
              turn_id TEXT NOT NULL,
              kind TEXT NOT NULL,
              status TEXT NOT NULL,
              title TEXT NOT NULL,
              message TEXT,
              tool_call_json TEXT,
              options_json TEXT NOT NULL,
              requested_schema_json TEXT,
              decision TEXT,
              selected_option_id TEXT,
              response_payload_json TEXT,
              resolved_by_client_action_id TEXT,
              resolution_reason TEXT,
              created_at TEXT NOT NULL,
              resolved_at TEXT
            );

            CREATE INDEX IF NOT EXISTS idx_runtime_requests_session_status
              ON runtime_requests (session_id, status, created_at);

            CREATE TABLE IF NOT EXISTS runtime_approval_rules (
              rule_key TEXT PRIMARY KEY,
              project_id TEXT NOT NULL,
              harness_id TEXT NOT NULL,
              decision TEXT NOT NULL,
              created_at TEXT NOT NULL
            );
          `);
        }

        if (currentVersion < 4) {
          if (currentVersion > 0) {
            const projectCols = this.db.prepare("PRAGMA table_info(projects)").all() as Array<{
              name: string;
            }>;
            if (!projectCols.some((c) => c.name === "worktree_setup_command")) {
              this.db.exec("ALTER TABLE projects ADD COLUMN worktree_setup_command TEXT;");
            }
            const sessionCols = this.db
              .prepare("PRAGMA table_info(coding_sessions)")
              .all() as Array<{ name: string }>;
            if (!sessionCols.some((c) => c.name === "worktree_id")) {
              this.db.exec("ALTER TABLE coding_sessions ADD COLUMN worktree_id TEXT;");
            }
            if (!sessionCols.some((c) => c.name === "worktree_path")) {
              this.db.exec("ALTER TABLE coding_sessions ADD COLUMN worktree_path TEXT;");
            }
            if (!sessionCols.some((c) => c.name === "branch")) {
              this.db.exec("ALTER TABLE coding_sessions ADD COLUMN branch TEXT;");
            }
          }

          this.db.exec(`
            CREATE TABLE IF NOT EXISTS managed_worktrees (
              worktree_id TEXT PRIMARY KEY,
              project_id TEXT NOT NULL,
              machine_id TEXT NOT NULL,
              slug TEXT NOT NULL,
              path TEXT NOT NULL UNIQUE,
              branch TEXT NOT NULL,
              base_branch TEXT,
              status TEXT NOT NULL,
              setup_command TEXT,
              setup_exit_code INTEGER,
              setup_output TEXT,
              created_at TEXT NOT NULL,
              updated_at TEXT NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_managed_worktrees_project_status
              ON managed_worktrees (project_id, status, created_at);
          `);
        }

        if (currentVersion < 5) {
          if (currentVersion > 0) {
            const sessionCols = this.db
              .prepare("PRAGMA table_info(coding_sessions)")
              .all() as Array<{ name: string }>;
            if (!sessionCols.some((c) => c.name === "handoff_source_json")) {
              this.db.exec("ALTER TABLE coding_sessions ADD COLUMN handoff_source_json TEXT;");
            }
          }

          this.db.exec(`
            CREATE INDEX IF NOT EXISTS idx_coding_sessions_handoff_from
              ON coding_sessions (handoff_from_session_id);
          `);
        }

        if (currentVersion < 6) {
          if (currentVersion > 0) {
            const turnCols = this.db.prepare("PRAGMA table_info(session_turns)").all() as Array<{
              name: string;
            }>;
            if (!turnCols.some((c) => c.name === "attachments_json")) {
              this.db.exec("ALTER TABLE session_turns ADD COLUMN attachments_json TEXT;");
            }
          }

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
              created_at TEXT NOT NULL,
              expires_at TEXT NOT NULL,
              expired_at TEXT,
              created_at_ms INTEGER NOT NULL,
              expires_at_ms INTEGER NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_attachments_status_expires
              ON attachments (status, expires_at_ms);
          `);
        }

        if (currentVersion < 7) {
          if (currentVersion > 0) {
            const projectCols = this.db.prepare("PRAGMA table_info(projects)").all() as Array<{
              name: string;
            }>;
            if (!projectCols.some((c) => c.name === "quick_scripts_json")) {
              this.db.exec("ALTER TABLE projects ADD COLUMN quick_scripts_json TEXT;");
            }
          }
        }

        if (currentVersion < 8) {
          if (currentVersion > 0) {
            const sessionCols = this.db
              .prepare("PRAGMA table_info(coding_sessions)")
              .all() as Array<{ name: string }>;
            if (!sessionCols.some((c) => c.name === "model")) {
              this.db.exec("ALTER TABLE coding_sessions ADD COLUMN model TEXT;");
            }
            if (!sessionCols.some((c) => c.name === "thinking_level")) {
              this.db.exec("ALTER TABLE coding_sessions ADD COLUMN thinking_level TEXT;");
            }
            if (!sessionCols.some((c) => c.name === "available_thinking_levels_json")) {
              this.db.exec(
                "ALTER TABLE coding_sessions ADD COLUMN available_thinking_levels_json TEXT;",
              );
            }
            const turnCols = this.db.prepare("PRAGMA table_info(session_turns)").all() as Array<{
              name: string;
            }>;
            if (!turnCols.some((c) => c.name === "model")) {
              this.db.exec("ALTER TABLE session_turns ADD COLUMN model TEXT;");
            }
            if (!turnCols.some((c) => c.name === "thinking_level")) {
              this.db.exec("ALTER TABLE session_turns ADD COLUMN thinking_level TEXT;");
            }
          }
        }

        if (currentVersion < 9) {
          const attCols = this.db.prepare("PRAGMA table_info(attachments)").all() as Array<{
            name: string;
          }>;
          if (!attCols.some((c) => c.name === "origin")) {
            this.db.exec(
              "ALTER TABLE attachments ADD COLUMN origin TEXT NOT NULL DEFAULT 'local';",
            );
          }
          if (!attCols.some((c) => c.name === "hub_backup_status")) {
            this.db.exec(
              "ALTER TABLE attachments ADD COLUMN hub_backup_status TEXT NOT NULL DEFAULT 'pending';",
            );
          }
          if (!attCols.some((c) => c.name === "hub_backed_up_at")) {
            this.db.exec("ALTER TABLE attachments ADD COLUMN hub_backed_up_at TEXT;");
          }
          this.db.exec(`
            CREATE INDEX IF NOT EXISTS idx_attachments_hub_backup
              ON attachments (hub_backup_status, status, created_at_ms);
          `);
        }

        if (currentVersion < 10) {
          const projectCols = this.db.prepare("PRAGMA table_info(projects)").all() as Array<{
            name: string;
          }>;
          if (!projectCols.some((c) => c.name === "authorization_level")) {
            this.db.exec("ALTER TABLE projects ADD COLUMN authorization_level TEXT;");
          }
          if (!projectCols.some((c) => c.name === "mind_max_runtime_mode")) {
            this.db.exec("ALTER TABLE projects ADD COLUMN mind_max_runtime_mode TEXT;");
          }
          if (!projectCols.some((c) => c.name === "allow_main_workspace_dispatch")) {
            this.db.exec("ALTER TABLE projects ADD COLUMN allow_main_workspace_dispatch INTEGER;");
          }

          const sessionCols = this.db.prepare("PRAGMA table_info(coding_sessions)").all() as Array<{
            name: string;
          }>;
          if (!sessionCols.some((c) => c.name === "source_mind_session_id")) {
            this.db.exec("ALTER TABLE coding_sessions ADD COLUMN source_mind_session_id TEXT;");
          }
          if (!sessionCols.some((c) => c.name === "source_dispatch_proposal_id")) {
            this.db.exec(
              "ALTER TABLE coding_sessions ADD COLUMN source_dispatch_proposal_id TEXT;",
            );
          }
        }

        if (currentVersion < 11) {
          this.db.exec(`
            CREATE TABLE IF NOT EXISTS consumed_dispatch_proposals (
              proposal_id TEXT PRIMARY KEY,
              client_action_id TEXT NOT NULL,
              method TEXT NOT NULL,
              source_mind_session_id TEXT,
              consumed_at TEXT NOT NULL,
              consumed_at_ms INTEGER NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_consumed_dispatch_proposals_consumed_at
              ON consumed_dispatch_proposals (consumed_at_ms);
          `);
        }

        if (currentVersion < 12) {
          this.db.exec(`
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

        if (currentVersion < 13) {
          // Keep only the creation identity with the session. Full action responses
          // still expire after 24 hours, even if a phone stays offline longer.
          this.db.exec(`
            ALTER TABLE coding_sessions ADD COLUMN creation_action_id TEXT;
            CREATE UNIQUE INDEX idx_session_creation_action ON coding_sessions(creation_action_id);
          `);
        }

        if (currentVersion < 14) {
          this.db.exec(`
            CREATE TABLE deleted_session_creations (
              action_id TEXT PRIMARY KEY,
              first_turn_accepted INTEGER NOT NULL
            );
          `);
        }

        if (currentVersion < 15) {
          this.db.exec(`
            CREATE TABLE IF NOT EXISTS child_events (
              id INTEGER PRIMARY KEY,session_id TEXT NOT NULL REFERENCES coding_sessions(session_id) ON DELETE CASCADE,
              turn_id TEXT NOT NULL,thread_id TEXT NOT NULL,parent_id TEXT NOT NULL,event_json TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS child_timeline ON child_events(session_id,thread_id,id);
            CREATE TABLE IF NOT EXISTS streaming_messages (
              session_id TEXT NOT NULL REFERENCES coding_sessions(session_id) ON DELETE CASCADE,
              turn_id TEXT NOT NULL,kind TEXT NOT NULL,item_id TEXT NOT NULL,after_seq INTEGER NOT NULL,
              first_chunk INTEGER NOT NULL,body TEXT NOT NULL,
              PRIMARY KEY(turn_id,kind,item_id)
            );
            DELETE FROM deleted_session_creations;
            DELETE FROM runtime_requests;
            DELETE FROM session_events;
            DELETE FROM session_turns;
            DELETE FROM coding_sessions;
            DELETE FROM client_actions WHERE method LIKE 'session.%';
            DELETE FROM machine_events WHERE event LIKE 'session.%';
            DELETE FROM machine_meta WHERE key='epoch_id';
          `);
        }
        if (currentVersion < 16)
          this.db.exec("ALTER TABLE projects ADD COLUMN project_instructions TEXT");
        if (currentVersion < 17)
          this.db.exec(
            "ALTER TABLE coding_sessions ADD COLUMN awaiting_title INTEGER NOT NULL DEFAULT 0",
          );
        if (currentVersion < 18) {
          this.db.exec(`
            ALTER TABLE coding_sessions ADD COLUMN fast_mode INTEGER NOT NULL DEFAULT 0;
            ALTER TABLE session_turns ADD COLUMN fast_mode INTEGER NOT NULL DEFAULT 0;
          `);
        }
        if (currentVersion < 19)
          this.db.exec(`
          ALTER TABLE coding_sessions ADD COLUMN side_chat_json TEXT;
          ALTER TABLE coding_sessions ADD COLUMN inherited_context TEXT;
        `);
        if (currentVersion < 20) migrateSubagents(this.db);
        if (currentVersion < 21)
          this.db.exec(`
          ALTER TABLE coding_sessions ADD COLUMN context_window TEXT;
          ALTER TABLE session_turns ADD COLUMN context_window TEXT;
        `);
        this.db.exec(`PRAGMA user_version = ${MACHINE_DB_SCHEMA_VERSION};`);
      });
    }
  }

  private loadOrInitEpochId(): string {
    const row = this.db.prepare("SELECT value FROM machine_meta WHERE key = 'epoch_id'").get() as
      | { value: string }
      | undefined;
    if (row?.value) {
      return row.value;
    }
    const newEpochId = randomUUID();
    this.db.prepare("INSERT INTO machine_meta (key, value) VALUES ('epoch_id', ?)").run(newEpochId);
    return newEpochId;
  }

  private loadOrInitLatestSeq(): number {
    const row = this.db
      .prepare("SELECT value FROM machine_meta WHERE key = 'latest_machine_seq'")
      .get() as { value: string } | undefined;
    if (row?.value !== undefined) {
      const parsed = Number.parseInt(row.value, 10);
      if (Number.isInteger(parsed) && parsed >= 0) {
        return parsed;
      }
    }
    this.db
      .prepare(
        "INSERT OR REPLACE INTO machine_meta (key, value) VALUES ('latest_machine_seq', '0')",
      )
      .run();
    return 0;
  }

  getEpochId(): string {
    return this.epochId;
  }

  getLatestSeq(): number {
    return this.latestSeq;
  }

  getEffectiveMachinePolicy(): {
    readonly authorizationLevel?: AuthorizationLevel;
    readonly mindMaxRuntimeMode?: RuntimeMode;
  } {
    this.assertOpen();
    const authRow = this.db
      .prepare("SELECT value FROM machine_meta WHERE key = 'effective_authorization_level'")
      .get() as { value: string } | undefined;
    const modeRow = this.db
      .prepare("SELECT value FROM machine_meta WHERE key = 'effective_mind_max_runtime_mode'")
      .get() as { value: string } | undefined;
    const parsedAuth =
      authRow?.value !== undefined ? authorizationLevelSchema.safeParse(authRow.value) : null;
    const parsedMode =
      modeRow?.value !== undefined ? runtimeModeSchema.safeParse(modeRow.value) : null;
    return {
      ...(parsedAuth?.success === true ? { authorizationLevel: parsedAuth.data } : {}),
      ...(parsedMode?.success === true ? { mindMaxRuntimeMode: parsedMode.data } : {}),
    };
  }

  setEffectiveMachinePolicy(patch: {
    readonly authorizationLevel?: AuthorizationLevel;
    readonly mindMaxRuntimeMode?: RuntimeMode;
  }): void {
    this.assertOpen();
    this.withTransaction(() => {
      if (patch.authorizationLevel !== undefined) {
        this.db
          .prepare(
            "INSERT OR REPLACE INTO machine_meta (key, value) VALUES ('effective_authorization_level', ?)",
          )
          .run(patch.authorizationLevel);
      }
      if (patch.mindMaxRuntimeMode !== undefined) {
        this.db
          .prepare(
            "INSERT OR REPLACE INTO machine_meta (key, value) VALUES ('effective_mind_max_runtime_mode', ?)",
          )
          .run(patch.mindMaxRuntimeMode);
      }
    });
  }

  getConsumedDispatchProposal(proposalId: string):
    | {
        readonly proposalId: string;
        readonly clientActionId: string;
        readonly method: string;
        readonly sourceMindSessionId?: string;
        readonly consumedAt: string;
        readonly consumedAtMs: number;
      }
    | undefined {
    this.assertOpen();
    const row = this.db
      .prepare(
        `SELECT proposal_id, client_action_id, method, source_mind_session_id, consumed_at, consumed_at_ms
         FROM consumed_dispatch_proposals
         WHERE proposal_id = ?`,
      )
      .get(proposalId) as
      | {
          proposal_id: string;
          client_action_id: string;
          method: string;
          source_mind_session_id: string | null;
          consumed_at: string;
          consumed_at_ms: number;
        }
      | undefined;
    if (row === undefined) {
      return undefined;
    }
    return {
      proposalId: row.proposal_id,
      clientActionId: row.client_action_id,
      method: row.method,
      ...(row.source_mind_session_id !== null
        ? { sourceMindSessionId: row.source_mind_session_id }
        : {}),
      consumedAt: row.consumed_at,
      consumedAtMs: row.consumed_at_ms,
    };
  }

  /**
   * Atomically claims a `sourceDispatchProposalId` in Machine SQLite so a compromised Hub
   * can never replay a previously approved Dispatch Proposal ID for a second write (ADR-0005).
   */
  claimConsumedDispatchProposal(input: {
    readonly proposalId: string;
    readonly clientActionId: string;
    readonly method: string;
    readonly sourceMindSessionId?: string;
    readonly nowMs?: number;
  }):
    | { readonly claimed: true }
    | {
        readonly claimed: false;
        readonly existing: {
          readonly proposalId: string;
          readonly clientActionId: string;
          readonly method: string;
          readonly sourceMindSessionId?: string;
          readonly consumedAt: string;
          readonly consumedAtMs: number;
        };
      } {
    this.assertOpen();
    const nowMs = input.nowMs ?? Date.now();
    const consumedAt = new Date(nowMs).toISOString();

    return this.withTransaction(() => {
      const insertRes = this.db
        .prepare(
          `INSERT OR IGNORE INTO consumed_dispatch_proposals (
            proposal_id, client_action_id, method, source_mind_session_id, consumed_at, consumed_at_ms
          ) VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.proposalId,
          input.clientActionId,
          input.method,
          input.sourceMindSessionId ?? null,
          consumedAt,
          nowMs,
        );

      if (Number(insertRes.changes) === 1) {
        return { claimed: true as const };
      }

      const existing = this.getConsumedDispatchProposal(input.proposalId);
      if (existing === undefined) {
        return { claimed: true as const };
      }
      return { claimed: false as const, existing };
    });
  }

  /**
   * Independent Machine-side per-Mind-turn auto-dispatch rate cap (<= 3 per turn, ADR-0005 / #53).
   * Atomically checks and increments the count so even a compromised Hub cannot flood auto-dispatches.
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

  getOldestRetainedSeq(): number | undefined {
    const row = this.db
      .prepare("SELECT MIN(seq) AS min_seq FROM machine_events WHERE epoch_id = ?")
      .get(this.epochId) as { min_seq: number | null } | undefined;
    if (row?.min_seq === null || row?.min_seq === undefined) {
      return undefined;
    }
    return row.min_seq;
  }

  /**
   * Rotates `epochId`, clearing prior epoch's event log and resetting `machineSeq` to 0.
   * Clients holding the previous `epochId` will receive `resync_required` with a fresh snapshot.
   */
  rotateEpoch(newEpochId: string = randomUUID()): string {
    this.assertOpen();
    this.withTransaction(() => {
      this.db.prepare("DELETE FROM machine_events").run();
      this.db.prepare("DELETE FROM session_events").run();
      this.db.prepare("UPDATE coding_sessions SET latest_session_seq = 0").run();
      this.db
        .prepare("INSERT OR REPLACE INTO machine_meta (key, value) VALUES ('epoch_id', ?)")
        .run(newEpochId);
      this.db
        .prepare(
          "INSERT OR REPLACE INTO machine_meta (key, value) VALUES ('latest_machine_seq', '0')",
        )
        .run();
    });
    this.epochId = newEpochId;
    this.latestSeq = 0;
    return newEpochId;
  }

  listProjects(): Project[] {
    this.assertOpen();
    const rows = this.db
      .prepare(
        `SELECT project_id, machine_id, root_path, name, repo_identity, default_branch, max_runtime_mode, authorization_level, mind_max_runtime_mode, allow_main_workspace_dispatch, worktree_setup_command, project_instructions, quick_scripts_json, created_at, updated_at
         FROM projects
         ORDER BY created_at ASC, project_id ASC`,
      )
      .all() as unknown as ProjectRow[];
    return rows.map((row) => this.rowToProject(row));
  }

  getProject(projectId: string): Project | undefined {
    this.assertOpen();
    const row = this.db
      .prepare(
        `SELECT project_id, machine_id, root_path, name, repo_identity, default_branch, max_runtime_mode, authorization_level, mind_max_runtime_mode, allow_main_workspace_dispatch, worktree_setup_command, project_instructions, quick_scripts_json, created_at, updated_at
         FROM projects
         WHERE project_id = ?`,
      )
      .get(projectId) as unknown as ProjectRow | undefined;
    return row !== undefined ? this.rowToProject(row) : undefined;
  }

  private registerDirectoryInTx(key: string, path: string) {
    // Keep offline registrations possible, but never silently rebind a known directory.
    const identity = directoryIdentity(path);
    if (identity)
      this.db.prepare("INSERT INTO machine_meta (key,value) VALUES (?,?)").run(key, identity);
  }

  verifyOrBindDirectory(projectId: string, worktreeId: string | undefined, path: string) {
    this.assertOpen();
    const identity = directoryIdentity(path);
    if (!identity) return false;
    const key = worktreeId ? `worktree-dir:${worktreeId}` : `project-dir:${projectId}`;
    const stored = this.db.prepare("SELECT value FROM machine_meta WHERE key = ?").get(key);
    if (stored) return stored.value === identity;
    // Legacy registrations have no inode history. Bind at first scoped access only.
    return (
      this.db
        .prepare("INSERT OR IGNORE INTO machine_meta (key,value) VALUES (?,?)")
        .run(key, identity).changes === 1
    );
  }

  registerProject(input: RegisterProjectInput, nowMs: number = Date.now()): RegisterProjectOutcome {
    this.assertOpen();

    if (input.clientActionId !== undefined) {
      const cached = this.lookupClientAction(input.clientActionId, "project.register", nowMs);
      if (cached !== null) {
        const parsed = cached as {
          project: Project;
          epochId: string;
          machineSeq: number;
        };
        return {
          project: projectSchema.parse(parsed.project),
          epochId: parsed.epochId,
          machineSeq: parsed.machineSeq,
          deduplicated: true,
        };
      }
    }

    const existing = this.db
      .prepare("SELECT project_id FROM projects WHERE root_path = ?")
      .get(input.rootPath) as { project_id: string } | undefined;
    if (existing !== undefined) {
      throw new KotoTransportError(
        createKotoError(
          "conflict",
          `Project at "${input.rootPath}" is already registered (${existing.project_id})`,
          false,
          { rootPath: input.rootPath, projectId: existing.project_id },
        ),
      );
    }

    const nowIso = new Date(nowMs).toISOString();
    const normalizedQuickScripts =
      input.quickScripts !== undefined && input.quickScripts.length > 0
        ? input.quickScripts.map((script) => projectQuickScriptSchema.parse(script))
        : undefined;

    const project: Project = projectSchema.parse({
      projectId: randomUUID(),
      machineId: this.machineId,
      rootPath: input.rootPath,
      name: input.name?.trim() || basename(input.rootPath) || input.rootPath,
      ...(input.repoIdentity !== undefined ? { repoIdentity: input.repoIdentity } : {}),
      ...(input.defaultBranch !== undefined ? { defaultBranch: input.defaultBranch } : {}),
      ...(input.maxRuntimeMode !== undefined ? { maxRuntimeMode: input.maxRuntimeMode } : {}),
      ...(input.authorizationLevel !== undefined
        ? { authorizationLevel: input.authorizationLevel }
        : {}),
      ...(input.mindMaxRuntimeMode !== undefined
        ? { mindMaxRuntimeMode: input.mindMaxRuntimeMode }
        : {}),
      ...(input.allowMainWorkspaceDispatch !== undefined
        ? { allowMainWorkspaceDispatch: input.allowMainWorkspaceDispatch }
        : {}),
      ...(input.projectInstructions !== undefined
        ? { projectInstructions: input.projectInstructions }
        : {}),
      ...(input.worktreeSetupCommand !== undefined && input.worktreeSetupCommand.trim().length > 0
        ? { worktreeSetupCommand: input.worktreeSetupCommand.trim() }
        : {}),
      ...(normalizedQuickScripts !== undefined ? { quickScripts: normalizedQuickScripts } : {}),
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    const event = this.withTransaction(() => {
      this.db
        .prepare(
          `INSERT INTO projects (
            project_id, machine_id, root_path, name, repo_identity, default_branch, max_runtime_mode, authorization_level, mind_max_runtime_mode, allow_main_workspace_dispatch, worktree_setup_command, project_instructions, quick_scripts_json, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          project.projectId,
          project.machineId,
          project.rootPath,
          project.name,
          project.repoIdentity ?? null,
          project.defaultBranch ?? null,
          project.maxRuntimeMode ?? null,
          project.authorizationLevel ?? null,
          project.mindMaxRuntimeMode ?? null,
          project.allowMainWorkspaceDispatch !== undefined
            ? project.allowMainWorkspaceDispatch
              ? 1
              : 0
            : null,
          project.worktreeSetupCommand ?? null,
          project.projectInstructions ?? null,
          project.quickScripts !== undefined ? JSON.stringify(project.quickScripts) : null,
          project.createdAt,
          project.updatedAt,
        );

      this.registerDirectoryInTx(`project-dir:${project.projectId}`, project.rootPath);
      const inserted = this.insertEventInTx(
        "project.registered",
        { project: project as unknown as JsonObject },
        nowMs,
        input.clientActionId,
      );

      if (input.clientActionId !== undefined) {
        this.recordClientActionInTx(
          input.clientActionId,
          "project.register",
          { project, epochId: this.epochId, machineSeq: inserted.seq },
          nowMs,
        );
      }

      this.pruneInTx(nowMs);
      return inserted;
    });

    this.latestSeq = event.seq;
    return {
      project,
      epochId: this.epochId,
      machineSeq: event.seq,
      event,
      deduplicated: false,
    };
  }

  updateProject(input: UpdateProjectInput, nowMs: number = Date.now()): UpdateProjectOutcome {
    this.assertOpen();

    if (input.clientActionId !== undefined) {
      const cached = this.lookupClientAction(input.clientActionId, "project.update", nowMs);
      if (cached !== null) {
        const parsed = cached as {
          project: Project;
          epochId: string;
          machineSeq: number;
        };
        return {
          project: projectSchema.parse(parsed.project),
          epochId: parsed.epochId,
          machineSeq: parsed.machineSeq,
          deduplicated: true,
        };
      }
    }

    const existing = this.getProject(input.projectId);
    if (existing === undefined) {
      throw new KotoTransportError(
        createKotoError("not_found", `Project "${input.projectId}" not found`, false, {
          projectId: input.projectId,
        }),
      );
    }

    const nowIso = new Date(nowMs).toISOString();
    const nextSetupCommand =
      input.worktreeSetupCommand !== undefined
        ? input.worktreeSetupCommand.trim().length > 0
          ? input.worktreeSetupCommand.trim()
          : undefined
        : existing.worktreeSetupCommand;
    const nextQuickScripts =
      input.quickScripts !== undefined
        ? input.quickScripts.length > 0
          ? input.quickScripts.map((script) => projectQuickScriptSchema.parse(script))
          : undefined
        : existing.quickScripts;
    const {
      worktreeSetupCommand: _prevSetup,
      quickScripts: _prevScripts,
      ...existingBase
    } = existing;
    const updatedProject = projectSchema.parse({
      ...existingBase,
      ...(input.projectInstructions !== undefined
        ? { projectInstructions: input.projectInstructions }
        : {}),
      ...(input.name !== undefined && input.name.trim().length > 0
        ? { name: input.name.trim() }
        : {}),
      ...(input.maxRuntimeMode !== undefined ? { maxRuntimeMode: input.maxRuntimeMode } : {}),
      ...(input.authorizationLevel !== undefined
        ? { authorizationLevel: input.authorizationLevel }
        : {}),
      ...(input.mindMaxRuntimeMode !== undefined
        ? { mindMaxRuntimeMode: input.mindMaxRuntimeMode }
        : {}),
      ...(input.allowMainWorkspaceDispatch !== undefined
        ? { allowMainWorkspaceDispatch: input.allowMainWorkspaceDispatch }
        : {}),
      ...(nextSetupCommand !== undefined ? { worktreeSetupCommand: nextSetupCommand } : {}),
      ...(nextQuickScripts !== undefined ? { quickScripts: nextQuickScripts } : {}),
      updatedAt: nowIso,
    });

    const event = this.withTransaction(() => {
      this.db
        .prepare(
          `UPDATE projects
           SET name = ?, max_runtime_mode = ?, authorization_level = ?, mind_max_runtime_mode = ?, allow_main_workspace_dispatch = ?, worktree_setup_command = ?, project_instructions = ?, quick_scripts_json = ?, updated_at = ?
           WHERE project_id = ?`,
        )
        .run(
          updatedProject.name,
          updatedProject.maxRuntimeMode ?? null,
          updatedProject.authorizationLevel ?? null,
          updatedProject.mindMaxRuntimeMode ?? null,
          updatedProject.allowMainWorkspaceDispatch !== undefined
            ? updatedProject.allowMainWorkspaceDispatch
              ? 1
              : 0
            : null,
          updatedProject.worktreeSetupCommand ?? null,
          updatedProject.projectInstructions ?? null,
          updatedProject.quickScripts !== undefined
            ? JSON.stringify(updatedProject.quickScripts)
            : null,
          updatedProject.updatedAt,
          updatedProject.projectId,
        );

      const inserted = this.insertEventInTx(
        "project.updated",
        { project: updatedProject as unknown as JsonObject },
        nowMs,
        input.clientActionId,
      );

      if (input.clientActionId !== undefined) {
        this.recordClientActionInTx(
          input.clientActionId,
          "project.update",
          { project: updatedProject, epochId: this.epochId, machineSeq: inserted.seq },
          nowMs,
        );
      }

      this.pruneInTx(nowMs);
      return inserted;
    });

    this.latestSeq = event.seq;
    return {
      project: updatedProject,
      epochId: this.epochId,
      machineSeq: event.seq,
      event,
      deduplicated: false,
    };
  }

  removeProject(
    input: { readonly projectId: string; readonly clientActionId?: string },
    nowMs: number = Date.now(),
  ): RemoveProjectOutcome {
    this.assertOpen();

    if (input.clientActionId !== undefined) {
      const cached = this.lookupClientAction(input.clientActionId, "project.remove", nowMs);
      if (cached !== null) {
        const parsed = cached as {
          projectId: string;
          rootPath: string;
          epochId: string;
          machineSeq: number;
        };
        return {
          projectId: parsed.projectId,
          rootPath: parsed.rootPath,
          epochId: parsed.epochId,
          machineSeq: parsed.machineSeq,
          deduplicated: true,
        };
      }
    }

    const existing = this.getProject(input.projectId);
    if (existing === undefined) {
      throw new KotoTransportError(
        createKotoError("not_found", `Project "${input.projectId}" not found`, false, {
          projectId: input.projectId,
        }),
      );
    }

    const event = this.withTransaction(() => {
      this.db.prepare("DELETE FROM projects WHERE project_id = ?").run(input.projectId);
      this.db
        .prepare("DELETE FROM machine_meta WHERE key = ?")
        .run(`project-dir:${input.projectId}`);
      this.db
        .prepare(
          "DELETE FROM machine_meta WHERE key IN (SELECT 'worktree-dir:' || worktree_id FROM managed_worktrees WHERE project_id = ?)",
        )
        .run(input.projectId);

      const inserted = this.insertEventInTx(
        "project.removed",
        {
          projectId: existing.projectId,
          machineId: existing.machineId,
          rootPath: existing.rootPath,
        },
        nowMs,
        input.clientActionId,
      );

      if (input.clientActionId !== undefined) {
        this.recordClientActionInTx(
          input.clientActionId,
          "project.remove",
          {
            projectId: existing.projectId,
            rootPath: existing.rootPath,
            epochId: this.epochId,
            machineSeq: inserted.seq,
          },
          nowMs,
        );
      }

      this.pruneInTx(nowMs);
      return inserted;
    });

    this.latestSeq = event.seq;
    return {
      projectId: existing.projectId,
      rootPath: existing.rootPath,
      epochId: this.epochId,
      machineSeq: event.seq,
      event,
      deduplicated: false,
    };
  }

  appendEvent(
    eventName: MachineEventType,
    payload: JsonObject,
    options?: { readonly clientActionId?: string; readonly nowMs?: number },
  ): EventFrame {
    this.assertOpen();
    const nowMs = options?.nowMs ?? Date.now();
    const event = this.withTransaction(() => {
      const inserted = this.insertEventInTx(eventName, payload, nowMs, options?.clientActionId);
      this.pruneInTx(nowMs);
      return inserted;
    });
    this.latestSeq = event.seq;
    return event;
  }

  getEventsAfter(afterSeq: number, limit?: number): EventFrame[] {
    this.assertOpen();
    const rows = (limit !== undefined
      ? this.db
          .prepare(
            `SELECT seq, epoch_id, event, payload_json, client_action_id, timestamp
               FROM machine_events
               WHERE epoch_id = ? AND seq > ?
               ORDER BY seq ASC
               LIMIT ?`,
          )
          .all(this.epochId, afterSeq, limit)
      : this.db
          .prepare(
            `SELECT seq, epoch_id, event, payload_json, client_action_id, timestamp
               FROM machine_events
               WHERE epoch_id = ? AND seq > ?
               ORDER BY seq ASC`,
          )
          .all(this.epochId, afterSeq)) as unknown as EventRow[];

    return rows.map((row) =>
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

  pruneEvents(nowMs: number = Date.now()): void {
    this.assertOpen();
    this.withTransaction(
      () => {
        this.pruneInTx(nowMs);
      },
      { checkDiskSpace: false },
    );
  }

  // ---------------------------------------------------------------------------
  // Coding Sessions, Turns & sessionSeq Events
  // ---------------------------------------------------------------------------

  getCachedClientAction(
    clientActionId: string,
    expectedMethod: string,
    nowMs: number = Date.now(),
  ): unknown | null {
    this.assertOpen();
    return this.lookupClientAction(clientActionId, expectedMethod, nowMs);
  }

  saveClientAction(
    clientActionId: string,
    method: string,
    result: unknown,
    nowMs: number = Date.now(),
  ): void {
    this.assertOpen();
    this.withTransaction(() => {
      this.recordClientActionInTx(clientActionId, method, result, nowMs);
    });
  }

  listSessions(projectId?: string): CodingSession[] {
    this.assertOpen();
    const rows = (projectId !== undefined
      ? this.db
          .prepare(
            `SELECT * FROM coding_sessions
               WHERE project_id = ?
               ORDER BY updated_at DESC, session_id ASC`,
          )
          .all(projectId)
      : this.db
          .prepare(
            `SELECT * FROM coding_sessions
               ORDER BY updated_at DESC, session_id ASC`,
          )
          .all()) as unknown as CodingSessionRow[];
    return rows.map((row) => this.rowToCodingSession(row));
  }

  // Stable creation order keeps new activity from shifting subsequent pages.
  *localSessionHeaders(projectId?: string, resumeId?: string) {
    this.assertOpen();
    const rows = this.db
      .prepare(
        `SELECT session_id AS sessionId, project_id AS projectId, title, status, updated_at AS updatedAt
         FROM coding_sessions
         WHERE machine_id = ? AND (? IS NULL OR project_id = ?)
         AND (? IS NULL OR rowid <= (SELECT rowid FROM coding_sessions WHERE session_id = ?))
         ORDER BY rowid DESC`,
      )
      .iterate(
        this.machineId,
        projectId ?? null,
        projectId ?? null,
        resumeId ?? null,
        resumeId ?? null,
      );
    for (const row of rows)
      yield row as Pick<
        CodingSession,
        "sessionId" | "projectId" | "title" | "status" | "updatedAt"
      >;
  }

  // Only directory-scoped operations can resolve a reservation. It is never
  // listed as a session and cannot run an agent or subscribe to a timeline.
  private readonly draftWorkspaces = new Map<
    string,
    {
      sessionId: string;
      projectId: string;
      machineId: string;
      cwd: string;
      worktreeId?: string;
      worktreePath?: string;
      status: "idle";
    }
  >();

  reserveDraftWorkspace(projectId: string, worktreeId?: string) {
    const project = this.getProject(projectId);
    const tree = worktreeId ? this.getWorktree(worktreeId) : undefined;
    if (
      !project ||
      (worktreeId && (!tree || tree.projectId !== projectId || tree.status !== "active"))
    )
      throw Error("invalid_draft_workspace");
    const sessionId = randomUUID();
    this.draftWorkspaces.set(sessionId, {
      sessionId,
      projectId,
      machineId: this.machineId,
      status: "idle",
      cwd: tree?.path ?? project.rootPath,
      ...(tree ? { worktreeId: tree.worktreeId, worktreePath: tree.path } : {}),
    });
    if (this.draftWorkspaces.size > 4096)
      this.draftWorkspaces.delete(this.draftWorkspaces.keys().next().value!);
    return sessionId;
  }

  draftWorkspace(id: string) {
    return this.draftWorkspaces.get(id);
  }

  getSession(sessionId: string): CodingSession | undefined {
    this.assertOpen();
    const row = this.db
      .prepare("SELECT * FROM coding_sessions WHERE session_id = ?")
      .get(sessionId) as unknown as CodingSessionRow | undefined;
    return row !== undefined ? this.rowToCodingSession(row) : undefined;
  }

  inheritedContext(sessionId: string) {
    return this.db
      .prepare("SELECT inherited_context FROM coding_sessions WHERE session_id = ?")
      .get(sessionId)?.inherited_context as string | null;
  }
  deletedCreation(clientActionId: string): SessionCreationGetResult | undefined {
    const deleted = this.db
      .prepare("SELECT first_turn_accepted FROM deleted_session_creations WHERE action_id = ?")
      .get(clientActionId);
    return deleted
      ? { deleted: true, firstTurnAccepted: !!deleted.first_turn_accepted }
      : undefined;
  }

  getSessionCreation(clientActionId: string): SessionCreationGetResult {
    const row = this.db
      .prepare("SELECT session_id FROM coding_sessions WHERE creation_action_id = ?")
      .get(clientActionId) as { session_id: string } | undefined;
    if (!row) return this.deletedCreation(clientActionId) ?? { created: false };
    const session = this.getSession(row.session_id);
    const turn = this.db
      .prepare("SELECT 1 FROM session_turns WHERE session_id = ? AND client_action_id = ?")
      .get(row.session_id, clientActionId);
    return { session, firstTurnAccepted: !!turn };
  }

  createSession(
    input: CreateCodingSessionInput,
    nowMs: number = Date.now(),
  ): CreateCodingSessionOutcome {
    this.assertOpen();

    if (input.clientActionId !== undefined) {
      const cached = this.lookupClientAction(input.clientActionId, "session.create", nowMs);
      if (cached !== null) {
        const parsed = cached as {
          session: CodingSession;
          epochId: string;
          machineSeq: number;
        };
        return {
          session: codingSessionSchema.parse(parsed.session),
          epochId: parsed.epochId,
          machineSeq: parsed.machineSeq,
          deduplicated: true,
        };
      }
    }

    const nowIso = new Date(nowMs).toISOString();
    const session = codingSessionSchema.parse({
      ...(input.sideChat ? { sideChat: input.sideChat } : {}),
      sessionId: input.sessionId ?? randomUUID(),
      projectId: input.projectId,
      machineId: this.machineId,
      harnessId: input.harnessId,
      ...(input.harnessSessionId !== undefined ? { harnessSessionId: input.harnessSessionId } : {}),
      title: input.title,
      cwd: input.cwd,
      ...(input.worktreeId !== undefined ? { worktreeId: input.worktreeId } : {}),
      ...(input.worktreePath !== undefined ? { worktreePath: input.worktreePath } : {}),
      ...(input.branch !== undefined ? { branch: input.branch } : {}),
      status: "idle",
      runtimeMode: input.runtimeMode,
      interactionMode: input.interactionMode,
      ...(input.model !== undefined ? { model: input.model } : {}),
      ...(input.contextWindow ? { contextWindow: input.contextWindow } : {}),
      ...(input.fastMode ? { fastMode: true } : {}),
      ...(input.thinkingLevel !== undefined ? { thinkingLevel: input.thinkingLevel } : {}),
      ...(input.availableThinkingLevels !== undefined
        ? { availableThinkingLevels: [...input.availableThinkingLevels] }
        : {}),
      origin: input.origin,
      ...(input.sourceMindSessionId !== undefined
        ? { sourceMindSessionId: input.sourceMindSessionId }
        : {}),
      ...(input.sourceDispatchProposalId !== undefined
        ? { sourceDispatchProposalId: input.sourceDispatchProposalId }
        : {}),
      ...(input.handoffFromSessionId !== undefined
        ? { handoffFromSessionId: input.handoffFromSessionId }
        : {}),
      ...(input.handoffSource !== undefined ? { handoffSource: input.handoffSource } : {}),
      capabilities: input.capabilities,
      sessionSeq: 0,
      queuedTurnCount: 0,
      pendingRuntimeRequestCount: 0,
      harnessLoaded: input.harnessLoaded ?? false,
      createdAt: nowIso,
      updatedAt: nowIso,
      lastActivityAt: nowIso,
    });

    const event = this.withTransaction(() => {
      this.db
        .prepare(
          `INSERT INTO coding_sessions (
            session_id, project_id, machine_id, harness_id, harness_session_id,
            title, cwd, worktree_id, worktree_path, branch, status, runtime_mode, interaction_mode,
            model, context_window, fast_mode, thinking_level, available_thinking_levels_json, origin,
            source_mind_session_id, source_dispatch_proposal_id,
            handoff_from_session_id, handoff_source_json, capabilities_json, latest_session_seq,
            active_turn_id, queued_turn_count, pending_runtime_request_count, harness_loaded,
            created_at, updated_at, last_activity_at, awaiting_title
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          session.sessionId,
          session.projectId,
          session.machineId,
          session.harnessId,
          session.harnessSessionId ?? null,
          session.title,
          session.cwd,
          session.worktreeId ?? null,
          session.worktreePath ?? null,
          session.branch ?? null,
          session.status,
          session.runtimeMode,
          session.interactionMode,
          session.model ?? null,
          session.contextWindow ?? null,
          Number(!!session.fastMode),
          session.thinkingLevel ?? null,
          session.availableThinkingLevels !== undefined
            ? JSON.stringify(session.availableThinkingLevels)
            : null,
          session.origin,
          session.sourceMindSessionId ?? null,
          session.sourceDispatchProposalId ?? null,
          session.handoffFromSessionId ?? null,
          session.handoffSource !== undefined ? JSON.stringify(session.handoffSource) : null,
          JSON.stringify(session.capabilities),
          session.sessionSeq,
          session.activeTurnId ?? null,
          session.queuedTurnCount,
          session.pendingRuntimeRequestCount,
          session.harnessLoaded ? 1 : 0,
          session.createdAt,
          session.updatedAt,
          session.lastActivityAt,
          input.awaitingTitle ? 1 : 0,
        );

      if (input.sideChat)
        this.db
          .prepare(
            "UPDATE coding_sessions SET side_chat_json=?, inherited_context=? WHERE session_id=?",
          )
          .run(JSON.stringify(input.sideChat), input.inheritedContext ?? null, session.sessionId);
      const inserted = this.insertEventInTx(
        "session.created",
        { session: session as unknown as JsonObject },
        nowMs,
        input.clientActionId,
      );

      if (input.clientActionId !== undefined) {
        this.db
          .prepare("UPDATE coding_sessions SET creation_action_id = ? WHERE session_id = ?")
          .run(input.clientActionId, session.sessionId);
        this.recordClientActionInTx(
          input.clientActionId,
          "session.create",
          {
            session,
            epochId: this.epochId,
            machineSeq: inserted.seq,
            sessionSeq: session.sessionSeq,
          },
          nowMs,
        );
      }

      this.pruneInTx(nowMs);
      return inserted;
    });

    this.latestSeq = event.seq;
    this.draftWorkspaces.delete(session.sessionId);
    return {
      session,
      epochId: this.epochId,
      machineSeq: event.seq,
      event,
      deduplicated: false,
    };
  }

  // Sessions persisted by older Machines predate the optional capability.
  backfillCompactCapability(harnessId: HarnessId): void {
    this.db
      .prepare(`UPDATE coding_sessions SET capabilities_json =
      json_set(capabilities_json, '$.compactContext', json('true'))
      WHERE harness_id = ? AND json_type(capabilities_json, '$.compactContext') IS NULL`)
      .run(harnessId);
  }

  updateSession(
    sessionId: string,
    patch: UpdateCodingSessionPatch,
    options?: {
      readonly emitMachineEvent?: boolean;
      readonly nowMs?: number;
      readonly detachedHarness?: boolean;
      readonly mutation?: {
        method: "session.settle" | "session.reopen" | "session.rename";
        clientActionId: string | undefined;
      };
    },
  ): {
    readonly session: CodingSession;
    readonly machineEvent?: EventFrame;
    readonly unloaded?: EventFrame;
  } {
    this.assertOpen();
    const nowMs = options?.nowMs ?? Date.now();
    const nowIso = new Date(nowMs).toISOString();

    const result = this.withTransaction(() => {
      const existing = this.getSessionRowInTx(sessionId);
      if (existing === undefined) {
        throw new KotoTransportError(
          createKotoError("not_found", `Coding Session "${sessionId}" not found`, false, {
            sessionId,
          }),
        );
      }

      if (patch.nativeFork)
        this.db
          .prepare(
            "UPDATE coding_sessions SET side_chat_json=json_set(side_chat_json,'$.context','native'),inherited_context=NULL WHERE session_id=?",
          )
          .run(sessionId);
      const harnessSessionId =
        patch.harnessSessionId === undefined ? existing.harness_session_id : patch.harnessSessionId;
      const title = patch.title ?? existing.title;
      const branch = patch.branch === undefined ? existing.branch : patch.branch;
      const status = patch.status ?? existing.status;
      const runtimeMode = patch.runtimeMode ?? existing.runtime_mode;
      const interactionMode = patch.interactionMode ?? existing.interaction_mode;
      const model = patch.model === undefined ? existing.model : patch.model;
      const thinkingLevel =
        patch.thinkingLevel === undefined ? existing.thinking_level : patch.thinkingLevel;
      const availableThinkingLevelsJson =
        patch.availableThinkingLevels === undefined
          ? existing.available_thinking_levels_json
          : patch.availableThinkingLevels === null
            ? null
            : JSON.stringify(patch.availableThinkingLevels);
      const capabilitiesJson =
        patch.capabilities !== undefined
          ? JSON.stringify(patch.capabilities)
          : existing.capabilities_json;
      const activeTurnId =
        patch.activeTurnId === undefined ? existing.active_turn_id : patch.activeTurnId;
      const queuedTurnCount = patch.queuedTurnCount ?? existing.queued_turn_count;
      const harnessLoaded =
        patch.harnessLoaded !== undefined ? (patch.harnessLoaded ? 1 : 0) : existing.harness_loaded;
      const lastActivityAt = patch.lastActivityAt ?? existing.last_activity_at;

      this.db
        .prepare(
          `UPDATE coding_sessions
           SET harness_session_id = ?,
               title = ?,
               awaiting_title = ?,
               branch = ?,
               status = ?,
               runtime_mode = ?,
               interaction_mode = ?,
               model = ?,
               context_window = ?, fast_mode = ?,
               thinking_level = ?,
               available_thinking_levels_json = ?,
               capabilities_json = ?,
               active_turn_id = ?,
               queued_turn_count = ?,
               harness_loaded = ?,
               updated_at = ?,
               last_activity_at = ?
           WHERE session_id = ?`,
        )
        .run(
          harnessSessionId,
          title,
          patch.title === undefined ? existing.awaiting_title : 0,
          branch,
          status,
          runtimeMode,
          interactionMode,
          model,
          patch.contextWindow ?? existing.context_window,
          patch.fastMode === undefined ? existing.fast_mode : Number(patch.fastMode),
          thinkingLevel,
          availableThinkingLevelsJson,
          capabilitiesJson,
          activeTurnId,
          queuedTurnCount,
          harnessLoaded,
          nowIso,
          lastActivityAt,
          sessionId,
        );

      const unloaded = options?.detachedHarness
        ? this.insertSessionEventInTx(
            sessionId,
            "session.harness.unloaded",
            {
              sessionId,
              harnessId: existing.harness_id,
              ...(harnessSessionId ? { harnessSessionId } : {}),
              reason: "session_settled",
            },
            nowMs,
          )
        : undefined;
      const updatedRow = this.getSessionRowInTx(sessionId);
      if (updatedRow === undefined) {
        throw new Error(`Session "${sessionId}" disappeared after update`);
      }
      const updated = this.rowToCodingSession(updatedRow);

      let machineEvent: EventFrame | undefined;
      if (options?.emitMachineEvent) {
        machineEvent = this.insertEventInTx(
          "session.updated",
          { session: updated as unknown as JsonObject },
          nowMs,
          options.mutation?.clientActionId,
        );
        const mutation = options.mutation;
        if (mutation?.clientActionId !== undefined) {
          this.recordClientActionInTx(
            mutation.clientActionId,
            mutation.method,
            {
              session: updated,
              epochId: this.epochId,
              machineSeq: machineEvent.seq,
              sessionSeq: updated.sessionSeq,
            },
            nowMs,
          );
        }
        this.pruneInTx(nowMs);
      }

      return {
        session: updated,
        ...(unloaded ? { unloaded } : {}),
        ...(machineEvent !== undefined ? { machineEvent } : {}),
      };
    });

    if (result.machineEvent !== undefined) {
      this.latestSeq = result.machineEvent.seq;
    }

    return result;
  }

  enqueueSessionTurn(
    input: EnqueueSessionTurnInput,
    nowMs: number = Date.now(),
  ): EnqueueSessionTurnOutcome {
    this.assertOpen();

    if (input.clientActionId !== undefined && input.action === "session.create") {
      const receipt = this.lookupClientAction(input.clientActionId, "session.create", nowMs) as {
        session: CodingSession;
        turn?: SessionTurn;
      } | null;
      if (receipt?.session.sessionId !== input.sessionId || receipt.turn !== undefined) {
        throw new KotoTransportError(
          createKotoError("conflict", "Invalid initial turn reservation", false),
        );
      }
    } else if (input.clientActionId !== undefined && input.action !== "session.compact") {
      const cached = this.lookupClientAction(input.clientActionId, "session.prompt", nowMs);
      if (cached !== null) {
        const parsed = cached as {
          sessionId: string;
          turn: SessionTurn;
          queued: boolean;
          epochId: string;
          sessionSeq: number;
        };
        const currentSession = this.getSession(parsed.sessionId);
        if (currentSession === undefined) {
          throw new KotoTransportError(
            createKotoError("not_found", `Coding Session "${parsed.sessionId}" not found`, false, {
              sessionId: parsed.sessionId,
            }),
          );
        }
        return {
          session: currentSession,
          turn: sessionTurnSchema.parse(parsed.turn),
          queued: parsed.queued,
          epochId: parsed.epochId,
          sessionSeq: parsed.sessionSeq,
          sessionEvents: [],
          deduplicated: true,
        };
      }
    }

    const nowIso = new Date(nowMs).toISOString();
    const outcome = this.withTransaction(() => {
      const existingRow = this.getSessionRowInTx(input.sessionId);
      if (existingRow === undefined) {
        throw new KotoTransportError(
          createKotoError("not_found", `Coding Session "${input.sessionId}" not found`, false, {
            sessionId: input.sessionId,
          }),
        );
      }

      const maxOrderRow = this.db
        .prepare(
          "SELECT COALESCE(MAX(queue_order), 0) AS max_order FROM session_turns WHERE session_id = ?",
        )
        .get(input.sessionId) as { max_order: number };
      const nextOrder = (maxOrderRow?.max_order ?? 0) + 1;

      const turn = sessionTurnSchema.parse({
        turnId: randomUUID(),
        sessionId: input.sessionId,
        status: input.queued ? "queued" : "running",
        prompt: input.prompt,
        ...(input.attachments !== undefined && input.attachments.length > 0
          ? { attachments: [...input.attachments] }
          : {}),
        runtimeMode: input.runtimeMode,
        interactionMode: input.interactionMode,
        ...(input.model !== undefined ? { model: input.model } : {}),
        ...(input.contextWindow ? { contextWindow: input.contextWindow } : {}),
        ...(input.fastMode ? { fastMode: true } : {}),
        ...(input.thinkingLevel !== undefined ? { thinkingLevel: input.thinkingLevel } : {}),
        ...(input.clientActionId !== undefined ? { clientActionId: input.clientActionId } : {}),
        createdAt: nowIso,
        ...(!input.queued ? { startedAt: nowIso } : {}),
      });

      this.db
        .prepare(
          `INSERT INTO session_turns (
            turn_id, session_id, status, prompt, attachments_json, runtime_mode, interaction_mode,
            model, context_window, fast_mode, thinking_level, client_action_id, stop_reason, error_message, created_at,
            started_at, completed_at, queue_order
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          turn.turnId,
          turn.sessionId,
          turn.status,
          turn.prompt,
          turn.attachments !== undefined ? JSON.stringify(turn.attachments) : null,
          turn.runtimeMode,
          turn.interactionMode,
          turn.model ?? null,
          turn.contextWindow ?? null,
          Number(!!turn.fastMode),
          turn.thinkingLevel ?? null,
          turn.clientActionId ?? null,
          null,
          null,
          turn.createdAt,
          turn.startedAt ?? null,
          null,
          nextOrder,
        );

      const sessionEvents: EventFrame[] = [];
      if (input.action !== "session.compact") {
        const userMsgEvent = this.insertSessionEventInTx(
          input.sessionId,
          "session.user_message",
          {
            sessionId: input.sessionId,
            turnId: turn.turnId,
            text: turn.prompt,
            ...(turn.attachments !== undefined
              ? { attachments: turn.attachments as unknown as JsonObject["attachments"] }
              : {}),
            ...(turn.clientActionId !== undefined ? { clientActionId: turn.clientActionId } : {}),
          },
          nowMs,
          input.clientActionId,
        );
        sessionEvents.push(userMsgEvent);
      }

      if (input.queued) {
        const queuedEv = this.insertSessionEventInTx(
          input.sessionId,
          "session.turn.queued",
          {
            sessionId: input.sessionId,
            turn: turn as unknown as JsonObject,
          },
          nowMs,
          input.clientActionId,
        );
        sessionEvents.push(queuedEv);
      } else {
        const startedEv = this.insertSessionEventInTx(
          input.sessionId,
          "session.turn.started",
          {
            sessionId: input.sessionId,
            turnId: turn.turnId,
            startedAt: nowIso,
          },
          nowMs,
          input.clientActionId,
        );
        sessionEvents.push(startedEv);
      }

      const queuedCount = this.countQueuedTurnsInTx(input.sessionId);
      const nextActiveTurnId = input.queued ? existingRow.active_turn_id : turn.turnId;
      const nextStatus: CodingSessionStatus = input.queued
        ? (existingRow.status as CodingSessionStatus)
        : "running";
      // Claim the first meaningful prompt in the same transaction as its turn.
      const autoTitle = existingRow.awaiting_title ? firstQuestionTitle(input.prompt) : undefined;
      const claimedTitle = autoTitle !== undefined;
      const nextTitle = autoTitle ?? existingRow.title;

      this.db
        .prepare(
          `UPDATE coding_sessions
           SET title = ?,
               awaiting_title = ?,
               status = ?,
               runtime_mode = ?,
               interaction_mode = ?,
               active_turn_id = ?,
               queued_turn_count = ?,
               updated_at = ?,
               last_activity_at = ?
           WHERE session_id = ?`,
        )
        .run(
          nextTitle,
          claimedTitle ? 0 : existingRow.awaiting_title,
          nextStatus,
          input.runtimeMode,
          input.interactionMode,
          nextActiveTurnId,
          queuedCount,
          nowIso,
          nowIso,
          input.sessionId,
        );

      const updatedRow = this.getSessionRowInTx(input.sessionId);
      if (updatedRow === undefined) {
        throw new Error(`Session "${input.sessionId}" disappeared after enqueue`);
      }
      const session = this.rowToCodingSession(updatedRow);
      const latestSessionSeq = session.sessionSeq;

      const machineEvent = this.insertEventInTx(
        "session.updated",
        { session: session as unknown as JsonObject },
        nowMs,
        input.clientActionId,
      );

      if (input.clientActionId !== undefined) {
        this.recordClientActionInTx(
          input.clientActionId,
          input.action ?? "session.prompt",
          input.action === "session.compact"
            ? { accepted: true }
            : input.action === "session.create"
              ? {
                  session,
                  turn,
                  epochId: this.epochId,
                  machineSeq: machineEvent.seq,
                  sessionSeq: latestSessionSeq,
                }
              : {
                  sessionId: input.sessionId,
                  turn,
                  queued: input.queued,
                  epochId: this.epochId,
                  sessionSeq: latestSessionSeq,
                },
          nowMs,
        );
      }

      this.pruneInTx(nowMs);
      return {
        session,
        turn,
        queued: input.queued,
        epochId: this.epochId,
        sessionSeq: latestSessionSeq,
        claimedTitle,
        sessionEvents,
        machineEvent,
        deduplicated: false,
      };
    });

    if (outcome.machineEvent !== undefined) {
      this.latestSeq = outcome.machineEvent.seq;
    }
    return outcome;
  }

  // A prompt may publish many cumulative snapshots, including a duplicate at completion.
  previousUsageTotal(sessionId: string, turnId: string, cumulative: boolean): number {
    this.assertOpen();
    const rows = this.db
      .prepare(`
      SELECT json_extract(payload_json, '$.turnId') AS turnId,
             json_extract(payload_json, '$.tokenUsage.sessionTokens') AS sessionTotal,
             json_extract(payload_json, '$.tokenUsage.totalTokens') AS total
      FROM session_events
      WHERE session_id = ? AND epoch_id = ? AND event = 'session.telemetry.updated'
        AND json_extract(payload_json, '$.tokenUsage.totalTokens') IS NOT NULL
        AND COALESCE(json_extract(payload_json, '$.tokenUsage.scope'), '') != 'context'
        AND json_extract(payload_json, '$.turnId') != ?
        AND NOT (
          json_extract(payload_json, '$.tokenUsage.scope') IS NULL
          AND COALESCE(json_extract(payload_json, '$.tokenUsage.outputTokens'), 0) = 0
          AND json_extract(payload_json, '$.tokenUsage.totalTokens') =
              COALESCE(json_extract(payload_json, '$.tokenUsage.contextTokens'), -1)
        )
      ORDER BY seq DESC
    `)
      .iterate(sessionId, this.epochId, turnId);
    const seen = new Set<string>();
    let sum = 0;
    for (const row of rows) {
      if (typeof row.total !== "number" || typeof row.turnId !== "string") continue;
      if (cumulative) return row.total;
      if (typeof row.sessionTotal === "number") return sum + row.sessionTotal;
      if (seen.has(row.turnId)) continue;
      seen.add(row.turnId);
      sum += row.total;
    }
    return sum;
  }

  countTurnsForSession(sessionId: string): number {
    this.assertOpen();
    const row = this.db
      .prepare("SELECT COUNT(*) AS cnt FROM session_turns WHERE session_id = ?")
      .get(sessionId) as { cnt: number };
    return row?.cnt ?? 0;
  }

  deleteSession(
    input: {
      readonly sessionId: string;
      readonly branches?: readonly CodingSession[];
      readonly removedWorktreeId?: string;
      readonly clientActionId?: string;
    },
    nowMs: number = Date.now(),
  ): DeleteCodingSessionOutcome & { branchEvents?: EventFrame[] } {
    this.assertOpen();

    if (input.clientActionId !== undefined) {
      const cached = this.lookupClientAction(input.clientActionId, "session.delete", nowMs);
      if (cached !== null) {
        const parsed = cached as {
          sessionId: string;
          projectId?: string;
          worktreeRemoved?: boolean;
          removedWorktreeId?: string;
          epochId: string;
          machineSeq: number;
        };
        return {
          sessionId: parsed.sessionId,
          projectId: parsed.projectId ?? "",
          worktreeRemoved: parsed.worktreeRemoved ?? false,
          ...(parsed.removedWorktreeId !== undefined
            ? { removedWorktreeId: parsed.removedWorktreeId }
            : {}),
          epochId: parsed.epochId,
          machineSeq: parsed.machineSeq,
          deduplicated: true,
        };
      }
    }

    const existing = this.getSession(input.sessionId);
    if (existing === undefined) {
      throw new KotoTransportError(
        createKotoError("not_found", `Coding Session "${input.sessionId}" not found`, false, {
          sessionId: input.sessionId,
        }),
      );
    }

    const worktreeRemoved = input.removedWorktreeId !== undefined;
    const payloadWorktreeId = input.removedWorktreeId ?? existing.worktreeId;

    const branchEvents: EventFrame[] = [];
    const event = this.withTransaction(() => {
      const deleteMember = (sessionId: string) => {
        // Keep only the outcome for phones reconciling a lost receipt after deletion.
        this.db
          .prepare(`INSERT INTO deleted_session_creations (action_id, first_turn_accepted)
          SELECT creation_action_id, EXISTS (
            SELECT 1 FROM session_turns WHERE session_id = coding_sessions.session_id
              AND client_action_id = creation_action_id
          ) FROM coding_sessions WHERE session_id = ? AND creation_action_id IS NOT NULL`)
          .run(sessionId);
        this.db.prepare("DELETE FROM runtime_requests WHERE session_id = ?").run(sessionId);
        this.db.prepare("DELETE FROM session_events WHERE session_id = ?").run(sessionId);
        this.db.prepare("DELETE FROM session_turns WHERE session_id = ?").run(sessionId);
        this.db.prepare("DELETE FROM coding_sessions WHERE session_id = ?").run(sessionId);
      };
      for (const branch of input.branches ?? []) {
        if (branch.sideChat?.parentSessionId !== input.sessionId) throw Error("wrong_session");
        deleteMember(branch.sessionId);
        branchEvents.push(
          this.insertEventInTx(
            "session.deleted",
            {
              sessionId: branch.sessionId,
              projectId: branch.projectId,
              machineId: branch.machineId,
              ...(branch.worktreeId ? { worktreeId: branch.worktreeId } : {}),
              removedWorktree: false,
            },
            nowMs,
            undefined,
            this.latestSeq + branchEvents.length + 1,
          ),
        );
      }
      deleteMember(input.sessionId);
      const inserted = this.insertEventInTx(
        "session.deleted",
        {
          sessionId: existing.sessionId,
          projectId: existing.projectId,
          machineId: existing.machineId,
          ...(payloadWorktreeId !== undefined ? { worktreeId: payloadWorktreeId } : {}),
          removedWorktree: worktreeRemoved,
        },
        nowMs,
        input.clientActionId,
        this.latestSeq + branchEvents.length + 1,
      );

      if (input.clientActionId !== undefined) {
        this.recordClientActionInTx(
          input.clientActionId,
          "session.delete",
          {
            sessionId: existing.sessionId,
            deleted: true,
            worktreeRemoved,
            ...(input.removedWorktreeId !== undefined
              ? { removedWorktreeId: input.removedWorktreeId }
              : {}),
            epochId: this.epochId,
            machineSeq: inserted.seq,
          },
          nowMs,
        );
      }

      this.pruneInTx(nowMs);
      return inserted;
    });

    this.latestSeq = event.seq;
    return {
      sessionId: existing.sessionId,
      projectId: existing.projectId,
      worktreeRemoved,
      ...(input.removedWorktreeId !== undefined
        ? { removedWorktreeId: input.removedWorktreeId }
        : {}),
      epochId: this.epochId,
      machineSeq: event.seq,
      event,
      branchEvents,
      deduplicated: false,
    };
  }

  getTurn(turnId: string): SessionTurn | undefined {
    this.assertOpen();
    const row = this.db
      .prepare("SELECT * FROM session_turns WHERE turn_id = ?")
      .get(turnId) as unknown as SessionTurnRow | undefined;
    return row !== undefined ? this.rowToSessionTurn(row) : undefined;
  }

  getActiveTurn(sessionId: string): SessionTurn | undefined {
    this.assertOpen();
    const session = this.getSession(sessionId);
    if (session?.activeTurnId === undefined) {
      return undefined;
    }
    return this.getTurn(session.activeTurnId);
  }

  listQueuedTurns(sessionId: string): SessionTurn[] {
    this.assertOpen();
    const rows = this.db
      .prepare(
        `SELECT * FROM session_turns
         WHERE session_id = ? AND status = 'queued'
         ORDER BY queue_order ASC`,
      )
      .all(sessionId) as unknown as SessionTurnRow[];
    return rows.map((row) => this.rowToSessionTurn(row));
  }

  startNextQueuedTurn(
    sessionId: string,
    nowMs: number = Date.now(),
  ): {
    readonly session: CodingSession;
    readonly turn: SessionTurn;
    readonly sessionEvent: EventFrame;
    readonly machineEvent: EventFrame;
  } | null {
    this.assertOpen();
    const nowIso = new Date(nowMs).toISOString();
    const result = this.withTransaction(() => {
      const nextRow = this.db
        .prepare(
          `SELECT * FROM session_turns
           WHERE session_id = ? AND status = 'queued'
           ORDER BY queue_order ASC
           LIMIT 1`,
        )
        .get(sessionId) as unknown as SessionTurnRow | undefined;
      if (nextRow === undefined) {
        return null;
      }

      this.db
        .prepare("UPDATE session_turns SET status = 'running', started_at = ? WHERE turn_id = ?")
        .run(nowIso, nextRow.turn_id);

      const sessionEvent = this.insertSessionEventInTx(
        sessionId,
        "session.turn.started",
        {
          sessionId,
          turnId: nextRow.turn_id,
          startedAt: nowIso,
        },
        nowMs,
      );

      const queuedCount = this.countQueuedTurnsInTx(sessionId);
      this.db
        .prepare(
          `UPDATE coding_sessions
           SET status = 'running',
               runtime_mode = ?,
               interaction_mode = ?,
               active_turn_id = ?,
               queued_turn_count = ?,
               updated_at = ?,
               last_activity_at = ?
           WHERE session_id = ?`,
        )
        .run(
          nextRow.runtime_mode,
          nextRow.interaction_mode,
          nextRow.turn_id,
          queuedCount,
          nowIso,
          nowIso,
          sessionId,
        );

      const updatedSessionRow = this.getSessionRowInTx(sessionId);
      const updatedTurnRow = this.db
        .prepare("SELECT * FROM session_turns WHERE turn_id = ?")
        .get(nextRow.turn_id) as unknown as SessionTurnRow;
      if (updatedSessionRow === undefined) {
        throw new Error(`Session "${sessionId}" disappeared during dequeue`);
      }
      const session = this.rowToCodingSession(updatedSessionRow);
      const turn = this.rowToSessionTurn(updatedTurnRow);
      const machineEvent = this.insertEventInTx(
        "session.updated",
        { session: session as unknown as JsonObject },
        nowMs,
      );
      this.pruneInTx(nowMs);
      return { session, turn, sessionEvent, machineEvent };
    });

    if (result !== null) {
      this.latestSeq = result.machineEvent.seq;
    }
    return result;
  }

  updateTurn(turnId: string, patch: UpdateTurnPatch): SessionTurn {
    this.assertOpen();
    return this.withTransaction(() => {
      const existing = this.db
        .prepare("SELECT * FROM session_turns WHERE turn_id = ?")
        .get(turnId) as unknown as SessionTurnRow | undefined;
      if (existing === undefined) {
        throw new KotoTransportError(
          createKotoError("not_found", `Turn "${turnId}" not found`, false, { turnId }),
        );
      }

      const status = patch.status ?? existing.status;
      const runtimeMode = patch.runtimeMode ?? existing.runtime_mode;
      const interactionMode = patch.interactionMode ?? existing.interaction_mode;
      const stopReason = patch.stopReason ?? existing.stop_reason;
      const errorMessage = patch.errorMessage ?? existing.error_message;
      const startedAt = patch.startedAt ?? existing.started_at;
      const completedAt = patch.completedAt ?? existing.completed_at;

      this.db
        .prepare(
          `UPDATE session_turns
           SET status = ?, runtime_mode = ?, interaction_mode = ?, stop_reason = ?, error_message = ?, started_at = ?, completed_at = ?
           WHERE turn_id = ?`,
        )
        .run(
          status,
          runtimeMode,
          interactionMode,
          stopReason,
          errorMessage,
          startedAt,
          completedAt,
          turnId,
        );

      const updated = this.db
        .prepare("SELECT * FROM session_turns WHERE turn_id = ?")
        .get(turnId) as unknown as SessionTurnRow;
      return this.rowToSessionTurn(updated);
    });
  }

  updateQueuedTurnPrompt(
    input: {
      readonly sessionId: string;
      readonly turnId: string;
      readonly prompt: string;
      readonly clientActionId?: string;
    },
    nowMs: number = Date.now(),
  ): {
    readonly turn: SessionTurn;
    readonly sessionEvent: EventFrame;
  } {
    this.assertOpen();
    return this.withTransaction(() => {
      const existing = this.db
        .prepare("SELECT * FROM session_turns WHERE turn_id = ? AND session_id = ?")
        .get(input.turnId, input.sessionId) as unknown as SessionTurnRow | undefined;
      if (existing === undefined) {
        throw new KotoTransportError(
          createKotoError("not_found", `Queued turn "${input.turnId}" not found`, false, {
            sessionId: input.sessionId,
            turnId: input.turnId,
          }),
        );
      }
      if (existing.status !== "queued") {
        throw new KotoTransportError(
          createKotoError(
            "invalid_request",
            `Turn "${input.turnId}" is no longer queued (status: ${existing.status})`,
            false,
            { sessionId: input.sessionId, turnId: input.turnId, status: existing.status },
          ),
        );
      }

      this.db
        .prepare("UPDATE session_turns SET prompt = ? WHERE turn_id = ? AND status = 'queued'")
        .run(input.prompt, input.turnId);

      const updatedRow = this.db
        .prepare("SELECT * FROM session_turns WHERE turn_id = ?")
        .get(input.turnId) as unknown as SessionTurnRow;
      const turn = this.rowToSessionTurn(updatedRow);
      const sessionEvent = this.insertSessionEventInTx(
        input.sessionId,
        "session.turn.updated",
        {
          sessionId: input.sessionId,
          turn: turn as unknown as JsonObject,
        },
        nowMs,
        input.clientActionId,
      );
      this.pruneInTx(nowMs);
      return { turn, sessionEvent };
    });
  }

  appendChildEvent(
    sessionId: string,
    turnId: string,
    threadId: string,
    parentId: string,
    event: unknown,
    firstChunk = 0,
    pages?: PublishedPages,
  ): SubagentTitleCandidate[] {
    if (
      this.closed ||
      !this.db.prepare("SELECT 1 FROM coding_sessions WHERE session_id=?").get(sessionId)
    )
      return [];
    const page = pages && childPage(event, threadId, pages);
    if (page) event = page.event;
    return this.withTransaction(() => {
      this.db
        .prepare(
          "INSERT INTO child_events(session_id,turn_id,thread_id,parent_id,event_json) VALUES (?,?,?,?,?)",
        )
        .run(sessionId, turnId, threadId, parentId, JSON.stringify(event));
      return projectChild(
        this.db,
        {
          sessionId,
          turnId,
          startedAt: new Date().toISOString(),
          afterSeq: this.getLatestSessionSeq(sessionId),
          firstChunk,
        },
        threadId,
        parentId,
        event,
        { htmlSnapshot: page?.ref },
      );
    });
  }

  setSubagentAutoTitle(sessionId: string, threadId: string, title: string): boolean {
    if (this.closed) return false;
    return this.withTransaction(() => applySubagentAutoTitle(this.db, sessionId, threadId, title));
  }

  interruptRunningSubagents(sessionId?: string, nowMs: number = Date.now()): number {
    if (this.closed) return 0;
    const endedAt = new Date(nowMs).toISOString();
    return this.withTransaction(() => interruptRunningSubagents(this.db, endedAt, sessionId));
  }

  childTitle(sessionId: string, threadId: string) {
    const row = this.db
      .prepare(
        "SELECT json_extract(state,'$.summary.title') AS title FROM subagents WHERE session=? AND thread=?",
      )
      .get(sessionId, threadId);
    return typeof row?.title === "string" ? row.title : undefined;
  }

  subagentPage(params: Parameters<typeof readSubagents>[2]) {
    if (!this.getSession(params.sessionId)) return;
    return readSubagents(this.db, this.getEpochId(), params);
  }

  readChildTimeline(sessionId: string, threadId: string) {
    return this.db
      .prepare(
        "SELECT turn_id,parent_id,event_json FROM child_events WHERE session_id=? AND thread_id=? ORDER BY id",
      )
      .all(sessionId, threadId)
      .map((row) => ({
        turnId: row.turn_id,
        parentId: row.parent_id,
        event: JSON.parse(String(row.event_json)) as unknown,
      }));
  }

  checkpointMessage(
    sessionId: string,
    turnId: string,
    item: import("@koto/protocol").TimelineMessage,
    delta: string,
    replace: boolean,
  ) {
    this.db
      .prepare(`INSERT INTO streaming_messages VALUES(?,?,?,?,?,?,?)
      ON CONFLICT(turn_id,kind,item_id) DO UPDATE SET body=CASE WHEN ? THEN excluded.body ELSE body || excluded.body END`)
      .run(
        sessionId,
        turnId,
        item.kind,
        item.itemId,
        item.afterSeq,
        item.firstChunk,
        delta,
        Number(replace),
      );
  }

  private promoteMessages(
    sessionId: string,
    turnId: string,
    nowMs: number,
    images?: ReadonlyMap<string, import("./reply-images.ts").ReplyImages>,
  ) {
    const messages = this.db
      .prepare(
        "SELECT * FROM streaming_messages WHERE turn_id=? AND body <> '' ORDER BY first_chunk",
      )
      .all(turnId);
    const frames = messages.map((m) =>
      this.insertSessionEventInTx(
        sessionId,
        m.kind === "text" ? "session.assistant_message" : "session.thinking",
        {
          sessionId,
          turnId,
          itemId: String(m.item_id),
          kind: String(m.kind),
          afterSeq: Number(m.after_seq),
          firstChunk: Number(m.first_chunk),
          text: String(m.body),
          ...(m.kind === "text" && images?.has(String(m.item_id))
            ? jsonObjectSchema.parse(images.get(String(m.item_id)))
            : undefined),
        },
        nowMs,
      ),
    );
    this.db.prepare("DELETE FROM streaming_messages WHERE turn_id=?").run(turnId);
    return frames;
  }

  finishMessages(
    sessionId: string,
    turnId: string,
    images?: ReadonlyMap<string, import("./reply-images.ts").ReplyImages>,
  ) {
    return this.withTransaction(() => this.promoteMessages(sessionId, turnId, Date.now(), images));
  }

  deferHtmlUpload(hub: string, sessionId: string, snapshotId: string, turnId: string) {
    this.db
      .prepare(`INSERT OR IGNORE INTO pending_html_uploads
      SELECT ?,session_id,id,? FROM html_snapshots WHERE session_id=? AND id=?`)
      .run(hub, turnId, sessionId, snapshotId);
  }

  pendingHtmlUploads(hub: string) {
    return this.db
      .prepare(`SELECT session_id AS sessionId,snapshot_id AS snapshotId,turn_id AS turnId
      FROM pending_html_uploads WHERE hub=?`)
      .all(hub) as { sessionId: string; snapshotId: string; turnId: string }[];
  }

  finishHtmlUpload(hub: string, sessionId: string, snapshotId: string) {
    this.db
      .prepare("DELETE FROM pending_html_uploads WHERE hub=? AND session_id=? AND snapshot_id=?")
      .run(hub, sessionId, snapshotId);
  }

  publishHtml(
    sessionId: string,
    turnId: string,
    page: import("@koto/protocol/html-preview").HtmlPreview,
  ) {
    return this.withTransaction(() => {
      const { ref, inserted } = this.htmlSnapshots.save(sessionId, turnId, page);
      if (!inserted) return { ref };
      const position = this.getLatestSessionSeq(sessionId) + 1;
      const toolCall = {
        position,
        toolCallId: `html:${ref.snapshotId}`,
        kind: "html_render",
        title: ref.title,
        status: "completed" as const,
        rawOutput: ref,
      };
      const event = this.insertSessionEventInTx(
        sessionId,
        "session.tool_call",
        { sessionId, turnId, toolCall, afterSeq: position },
        Date.now(),
      );
      return { ref, toolCall, event };
    });
  }
  appendSessionEvent(
    sessionId: string,
    eventName: SessionEventType,
    payload: JsonObject,
    options?: { readonly clientActionId?: string; readonly nowMs?: number },
  ): EventFrame {
    this.assertOpen();
    const nowMs = options?.nowMs ?? Date.now();
    return this.withTransaction(() => {
      return this.insertSessionEventInTx(
        sessionId,
        eventName,
        payload,
        nowMs,
        options?.clientActionId,
      );
    });
  }

  getLatestSessionSeq(sessionId: string): number {
    this.assertOpen();
    const row = this.db
      .prepare("SELECT latest_session_seq FROM coding_sessions WHERE session_id = ?")
      .get(sessionId) as { latest_session_seq: number } | undefined;
    if (row === undefined) {
      throw new KotoTransportError(
        createKotoError("not_found", `Coding Session "${sessionId}" not found`, false, {
          sessionId,
        }),
      );
    }
    return row.latest_session_seq;
  }

  getOldestRetainedSessionSeq(sessionId: string): number | undefined {
    this.assertOpen();
    const row = this.db
      .prepare(
        "SELECT MIN(seq) AS min_seq FROM session_events WHERE session_id = ? AND epoch_id = ?",
      )
      .get(sessionId, this.epochId) as { min_seq: number | null } | undefined;
    if (row?.min_seq === null || row?.min_seq === undefined) {
      return undefined;
    }
    return row.min_seq;
  }

  // Read the persisted transcript incrementally, without hydrating attachment metadata.
  *transcript(sessionId: string, includeTools: boolean, afterSeq = 0) {
    this.assertOpen();
    const events = ["session.user_message", "session.assistant_message"];
    if (includeTools) events.push("session.tool_call", "session.tool_call.updated");
    const rows = this.db
      .prepare(
        `SELECT seq, event, payload_json, timestamp FROM session_events
        WHERE session_id = ? AND epoch_id = ? AND seq > ?
        AND event IN (${events.map(() => "?").join(",")})
        ORDER BY seq ASC`,
      )
      .iterate(sessionId, this.epochId, afterSeq, ...events);
    // An automatic handoff turn stores the generated brief as a user message.
    const handoff = this.db
      .prepare(
        `SELECT json_extract(payload_json, '$.brief.renderedPrompt') AS prompt
         FROM session_events WHERE session_id = ? AND epoch_id = ?
         AND event = 'session.handoff.received' LIMIT 1`,
      )
      .get(sessionId, this.epochId);
    for (const row of rows) {
      const payload = JSON.parse(row.payload_json as string) as JsonObject;
      if (row.event === "session.user_message" && handoff && payload.text === handoff.prompt)
        continue;
      yield {
        seq: row.seq as number,
        event: row.event as string,
        timestamp: row.timestamp as string,
        payload,
      };
    }
  }

  getSessionEventsAfter(sessionId: string, afterSeq: number, limit?: number): EventFrame[] {
    this.assertOpen();
    const channel = sessionChannel(sessionId);
    const rows = (limit !== undefined
      ? this.db
          .prepare(
            `SELECT seq, epoch_id, event, payload_json, client_action_id, timestamp
               FROM session_events
               WHERE session_id = ? AND epoch_id = ? AND seq > ?
               ORDER BY seq ASC
               LIMIT ?`,
          )
          .all(sessionId, this.epochId, afterSeq, limit)
      : this.db
          .prepare(
            `SELECT seq, epoch_id, event, payload_json, client_action_id, timestamp
               FROM session_events
               WHERE session_id = ? AND epoch_id = ? AND seq > ?
               ORDER BY seq ASC`,
          )
          .all(sessionId, this.epochId, afterSeq)) as unknown as EventRow[];

    return rows.map((row) =>
      eventFrameSchema.parse({
        type: "event",
        channel,
        event: row.event,
        seq: row.seq,
        epochId: row.epoch_id,
        timestamp: row.timestamp,
        payload: this.hydrateSessionEventPayload(
          row.event,
          JSON.parse(row.payload_json) as JsonObject,
        ),
        ...(row.client_action_id !== null ? { clientActionId: row.client_action_id } : {}),
      }),
    );
  }

  getLatestContextTokens(sessionId: string): number | undefined {
    const row = this.db
      .prepare(`SELECT json_extract(payload_json, '$.tokenUsage.contextTokens') AS tokens
      FROM session_events WHERE session_id = ? AND epoch_id = ? AND event = 'session.telemetry.updated'
      AND json_extract(payload_json, '$.tokenUsage.contextTokens') IS NOT NULL
      ORDER BY seq DESC LIMIT 1`)
      .get(sessionId, this.epochId);
    return typeof row?.tokens === "number" ? row.tokens : undefined;
  }

  // A turn start supersedes every earlier result, even when the new turn has no samples.
  getGenerationSpeed(sessionId: string) {
    const row = this.db
      .prepare(`SELECT event, payload_json FROM session_events
        WHERE session_id = ? AND epoch_id = ?
          AND event IN ('session.turn.started', 'session.telemetry.updated')
          AND (event = 'session.turn.started' OR json_type(payload_json, '$.generationSpeed') IS NOT NULL)
        ORDER BY seq DESC LIMIT 1`)
      .get(sessionId, this.epochId);
    if (row?.event !== "session.telemetry.updated" || typeof row.payload_json !== "string") return;
    return (
      sessionTelemetryUpdatedPayloadSchema.parse(JSON.parse(row.payload_json)).generationSpeed ??
      undefined
    );
  }

  // The plan may predate the contiguous replay window by many turns.
  getSessionPlan(sessionId: string) {
    const row = this.db
      .prepare(`SELECT seq, payload_json FROM session_events
      WHERE session_id = ? AND epoch_id = ? AND event = 'session.plan.updated'
      ORDER BY seq DESC LIMIT 1`)
      .get(sessionId, this.epochId);
    if (!row || typeof row.payload_json !== "string") return;
    const plan = sessionPlanUpdatedPayloadSchema.parse(JSON.parse(row.payload_json));
    if (!plan.steps.length) return;
    if (
      plan.steps.every((step) => step.status === "completed") &&
      this.db
        .prepare(
          `SELECT 1 FROM session_events WHERE session_id=? AND epoch_id=? AND seq>? AND event='session.turn.started' LIMIT 1`,
        )
        .get(sessionId, this.epochId, Number(row.seq))
    )
      return;
    return plan;
  }

  getRecentSessionEvents(sessionId: string, limit = 200): EventFrame[] {
    this.assertOpen();
    const channel = sessionChannel(sessionId);
    const rows = this.db
      .prepare(
        `SELECT seq, epoch_id, event, payload_json, client_action_id, timestamp
         FROM (
           SELECT seq, epoch_id, event, payload_json, client_action_id, timestamp
           FROM session_events
           WHERE session_id = ? AND epoch_id = ?
           ORDER BY seq DESC
           LIMIT ?
         )
         ORDER BY seq ASC`,
      )
      .all(sessionId, this.epochId, limit) as unknown as EventRow[];

    return rows.map((row) =>
      eventFrameSchema.parse({
        type: "event",
        channel,
        event: row.event,
        seq: row.seq,
        epochId: row.epoch_id,
        timestamp: row.timestamp,
        payload: this.hydrateSessionEventPayload(
          row.event,
          JSON.parse(row.payload_json) as JsonObject,
        ),
        ...(row.client_action_id !== null ? { clientActionId: row.client_action_id } : {}),
      }),
    );
  }

  getSessionEventsDesc(sessionId: string, limit: number, beforeSeq?: number): EventFrame[] {
    this.assertOpen();
    const channel = sessionChannel(sessionId);
    const rows = (beforeSeq !== undefined
      ? this.db
          .prepare(
            `SELECT seq, epoch_id, event, payload_json, client_action_id, timestamp
               FROM session_events
               WHERE session_id = ? AND epoch_id = ? AND seq < ?
               ORDER BY seq DESC
               LIMIT ?`,
          )
          .all(sessionId, this.epochId, beforeSeq, limit)
      : this.db
          .prepare(
            `SELECT seq, epoch_id, event, payload_json, client_action_id, timestamp
               FROM session_events
               WHERE session_id = ? AND epoch_id = ?
               ORDER BY seq DESC
               LIMIT ?`,
          )
          .all(sessionId, this.epochId, limit)) as unknown as EventRow[];

    return rows.map((row) =>
      eventFrameSchema.parse({
        type: "event",
        channel,
        event: row.event,
        seq: row.seq,
        epochId: row.epoch_id,
        timestamp: row.timestamp,
        payload: this.hydrateSessionEventPayload(
          row.event,
          JSON.parse(row.payload_json) as JsonObject,
        ),
        ...(row.client_action_id !== null ? { clientActionId: row.client_action_id } : {}),
      }),
    );
  }

  // ---------------------------------------------------------------------------
  // Runtime Requests & Atomic CAS Approval
  // ---------------------------------------------------------------------------

  createRuntimeRequest(
    input: CreateRuntimeRequestInput,
    nowMs: number = Date.now(),
  ): CreateRuntimeRequestOutcome {
    this.assertOpen();
    const nowIso = new Date(nowMs).toISOString();
    const request = runtimeRequestSchema.parse({
      requestId: input.requestId ?? randomUUID(),
      sessionId: input.sessionId,
      turnId: input.turnId,
      kind: input.kind,
      status: "pending",
      title: input.title,
      ...(input.message !== undefined ? { message: input.message } : {}),
      ...(input.toolCall !== undefined ? { toolCall: input.toolCall } : {}),
      options: [...input.options],
      ...(input.requestedSchema !== undefined ? { requestedSchema: input.requestedSchema } : {}),
      createdAt: nowIso,
    });

    const outcome = this.withTransaction(() => {
      const sessionRow = this.getSessionRowInTx(input.sessionId);
      if (sessionRow === undefined) {
        throw new KotoTransportError(
          createKotoError("not_found", `Coding Session "${input.sessionId}" not found`, false, {
            sessionId: input.sessionId,
          }),
        );
      }

      this.db
        .prepare(
          `INSERT INTO runtime_requests (
            request_id, session_id, turn_id, kind, status, title, message,
            tool_call_json, options_json, requested_schema_json, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          request.requestId,
          request.sessionId,
          request.turnId,
          request.kind,
          request.status,
          request.title,
          request.message ?? null,
          request.toolCall !== undefined ? JSON.stringify(request.toolCall) : null,
          JSON.stringify(request.options),
          request.requestedSchema !== undefined ? JSON.stringify(request.requestedSchema) : null,
          request.createdAt,
        );

      const sessionEvent = this.insertSessionEventInTx(
        input.sessionId,
        "session.runtime_request.created",
        {
          sessionId: input.sessionId,
          turnId: input.turnId,
          request: request as unknown as JsonObject,
        },
        nowMs,
      );

      const reconciled = this.reconcileSessionApprovalStateInTx(input.sessionId, nowMs, {
        touchLastActivity: true,
      });
      if (reconciled === undefined) {
        throw new Error(`Coding Session "${input.sessionId}" disappeared during transaction`);
      }
      const { session, machineEvent } = reconciled;

      this.pruneInTx(nowMs);
      return { request, session, sessionEvent, machineEvent };
    });

    this.latestSeq = outcome.machineEvent.seq;
    return outcome;
  }

  resolveRuntimeRequestCas(
    input: ResolveRuntimeRequestCasInput,
    nowMs: number = Date.now(),
  ): ResolveRuntimeRequestCasOutcome {
    this.assertOpen();

    if (input.clientActionId !== undefined) {
      const cached = this.lookupClientAction(
        input.clientActionId,
        "session.runtime_request.respond",
        nowMs,
      );
      if (cached !== null) {
        const result = sessionRuntimeRequestRespondResultSchema.parse(cached);
        return {
          request: result.request,
          result,
          deduplicated: true,
        };
      }
    }

    const nowIso = new Date(nowMs).toISOString();
    const outcome = this.withTransaction(() => {
      const existingRow = this.db
        .prepare("SELECT * FROM runtime_requests WHERE request_id = ?")
        .get(input.requestId) as unknown as RuntimeRequestRow | undefined;

      if (existingRow === undefined || existingRow.session_id !== input.sessionId) {
        throw new KotoTransportError(
          createKotoError("not_found", `Runtime Request "${input.requestId}" not found`, false, {
            requestId: input.requestId,
            sessionId: input.sessionId,
          }),
        );
      }

      // Atomic CAS: only transition from 'pending' -> 'resolved' once (First-Response-Wins)
      const updateResult = this.db
        .prepare(
          `UPDATE runtime_requests
           SET status = 'resolved',
               decision = ?,
               selected_option_id = ?,
               response_payload_json = ?,
               resolved_by_client_action_id = ?,
               resolution_reason = ?,
               resolved_at = ?
           WHERE request_id = ? AND session_id = ? AND status = 'pending'`,
        )
        .run(
          input.decision,
          input.selectedOptionId ?? null,
          input.responsePayload !== undefined ? JSON.stringify(input.responsePayload) : null,
          input.clientActionId ?? null,
          input.resolutionReason,
          nowIso,
          input.requestId,
          input.sessionId,
        );

      if (Number(updateResult.changes) === 0) {
        throw new KotoTransportError(
          createKotoError(
            "already_resolved",
            `Runtime Request "${input.requestId}" was already resolved`,
            false,
            {
              requestId: input.requestId,
              sessionId: input.sessionId,
              status: existingRow.status,
              ...(existingRow.decision !== null ? { decision: existingRow.decision } : {}),
              ...(existingRow.resolved_at !== null ? { resolvedAt: existingRow.resolved_at } : {}),
              ...(existingRow.resolved_by_client_action_id !== null
                ? { resolvedByClientActionId: existingRow.resolved_by_client_action_id }
                : {}),
            },
          ),
        );
      }

      const updatedReqRow = this.db
        .prepare("SELECT * FROM runtime_requests WHERE request_id = ?")
        .get(input.requestId) as unknown as RuntimeRequestRow;
      const request = this.rowToRuntimeRequest(updatedReqRow);

      const sessionEvent = this.insertSessionEventInTx(
        input.sessionId,
        "session.runtime_request.resolved",
        {
          sessionId: input.sessionId,
          turnId: request.turnId,
          request: request as unknown as JsonObject,
        },
        nowMs,
        input.clientActionId,
      );

      const reconciled = this.reconcileSessionApprovalStateInTx(input.sessionId, nowMs, {
        touchLastActivity: true,
        ...(input.clientActionId !== undefined ? { clientActionId: input.clientActionId } : {}),
      });
      if (reconciled === undefined) {
        throw new Error(`Coding Session "${input.sessionId}" disappeared during transaction`);
      }
      const { session, machineEvent } = reconciled;

      const result = sessionRuntimeRequestRespondResultSchema.parse({
        sessionId: input.sessionId,
        request,
        epochId: this.epochId,
        sessionSeq: sessionEvent.seq,
      });

      if (input.clientActionId !== undefined) {
        this.recordClientActionInTx(
          input.clientActionId,
          "session.runtime_request.respond",
          result,
          nowMs,
        );
      }

      this.pruneInTx(nowMs);
      return {
        request,
        session,
        sessionEvent,
        machineEvent,
        result,
        deduplicated: false,
      };
    });

    this.latestSeq = outcome.machineEvent.seq;
    return outcome;
  }

  cancelPendingRuntimeRequestsForSession(
    sessionId: string,
    reason: string,
    nowMs: number = Date.now(),
    requestId?: string,
  ): CancelPendingRuntimeRequestsOutcome {
    this.assertOpen();
    const nowIso = new Date(nowMs).toISOString();

    const outcome = this.withTransaction(() => {
      const pendingRows = this.db
        .prepare(
          `SELECT * FROM runtime_requests
           WHERE session_id = ? AND status = 'pending' AND ${synchronousRequest}
             AND (? IS NULL OR request_id = ?)
           ORDER BY created_at ASC, request_id ASC`,
        )
        .all(sessionId, requestId ?? null, requestId ?? null) as unknown as RuntimeRequestRow[];

      if (pendingRows.length === 0) {
        return { cancelledRequests: [], sessionEvents: [] } as CancelPendingRuntimeRequestsOutcome;
      }

      const cancelledRequests: RuntimeRequest[] = [];
      const sessionEvents: EventFrame[] = [];

      for (const row of pendingRows) {
        const updateRes = this.db
          .prepare(
            `UPDATE runtime_requests
             SET status = 'cancelled',
                 resolution_reason = ?,
                 resolved_at = ?
             WHERE request_id = ? AND status = 'pending'`,
          )
          .run(reason, nowIso, row.request_id);

        if (Number(updateRes.changes) === 0) {
          continue;
        }

        const updatedRow = this.db
          .prepare("SELECT * FROM runtime_requests WHERE request_id = ?")
          .get(row.request_id) as unknown as RuntimeRequestRow;
        const req = this.rowToRuntimeRequest(updatedRow);
        cancelledRequests.push(req);

        const ev = this.insertSessionEventInTx(
          sessionId,
          "session.runtime_request.resolved",
          {
            sessionId,
            turnId: req.turnId,
            request: req as unknown as JsonObject,
          },
          nowMs,
        );
        sessionEvents.push(ev);
      }

      const reconciled = this.reconcileSessionApprovalStateInTx(sessionId, nowMs);
      const machineEvent = reconciled?.machineEvent;

      this.pruneInTx(nowMs);
      return {
        cancelledRequests,
        sessionEvents,
        ...(machineEvent !== undefined ? { machineEvent } : {}),
      };
    });

    if (outcome.machineEvent !== undefined) {
      this.latestSeq = outcome.machineEvent.seq;
    }
    return outcome;
  }

  listRuntimeRequests(filter?: {
    readonly sessionId?: string;
    readonly status?: RuntimeRequestStatus;
  }): RuntimeRequest[] {
    this.assertOpen();
    const clauses: string[] = [];
    const params: string[] = [];
    if (filter?.sessionId !== undefined) {
      clauses.push("session_id = ?");
      params.push(filter.sessionId);
    }
    if (filter?.status !== undefined) {
      clauses.push("status = ?");
      params.push(filter.status);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(
        `SELECT * FROM runtime_requests
         ${where}
         ORDER BY created_at ASC, request_id ASC`,
      )
      .all(...params) as unknown as RuntimeRequestRow[];
    return rows.map((row) => this.rowToRuntimeRequest(row));
  }

  getRuntimeRequest(requestId: string): RuntimeRequest | undefined {
    this.assertOpen();
    const row = this.db
      .prepare("SELECT * FROM runtime_requests WHERE request_id = ?")
      .get(requestId) as unknown as RuntimeRequestRow | undefined;
    return row !== undefined ? this.rowToRuntimeRequest(row) : undefined;
  }

  hasAlwaysAllowRule(ruleKey: string): boolean {
    this.assertOpen();
    const row = this.db
      .prepare("SELECT rule_key FROM runtime_approval_rules WHERE rule_key = ?")
      .get(ruleKey) as { rule_key: string } | undefined;
    return row !== undefined;
  }

  saveAlwaysAllowRule(input: {
    readonly ruleKey: string;
    readonly projectId: string;
    readonly harnessId: HarnessId;
    readonly decision: RuntimeRequestDecision;
  }): void {
    this.assertOpen();
    this.withTransaction(() => {
      this.db
        .prepare(
          `INSERT OR REPLACE INTO runtime_approval_rules (
            rule_key, project_id, harness_id, decision, created_at
          ) VALUES (?, ?, ?, ?, ?)`,
        )
        .run(
          input.ruleKey,
          input.projectId,
          input.harnessId,
          input.decision,
          new Date().toISOString(),
        );
    });
  }

  /**
   * Crash recovery on daemon startup (ADR-0004):
   * Any turn left in `running` state from a prior crashed daemon/subprocess is marked `interrupted`
   * and NEVER silently replayed. All `harness_loaded` flags are reset to false.
   */
  recoverInterruptedSessionsOnBoot(nowMs: number = Date.now()): InterruptedTurnRecovery[] {
    this.assertOpen();
    const nowIso = new Date(nowMs).toISOString();
    const recoveries = this.withTransaction(() => {
      const results: InterruptedTurnRecovery[] = [];
      const runningTurns = this.db
        .prepare("SELECT * FROM session_turns WHERE status = 'running' ORDER BY queue_order ASC")
        .all() as unknown as SessionTurnRow[];

      for (const turn of runningTurns) {
        this.promoteMessages(turn.session_id, turn.turn_id, nowMs);
        const latest = this.db
          .prepare(`SELECT payload_json FROM session_events
          WHERE session_id=? AND epoch_id=? AND event='session.context_compaction'
          AND json_extract(payload_json, '$.turnId')=? ORDER BY seq DESC LIMIT 1`)
          .get(turn.session_id, this.epochId, turn.turn_id);
        if (typeof latest?.payload_json === "string") {
          const item = JSON.parse(latest.payload_json) as JsonObject;
          if (item.status === "running")
            this.insertSessionEventInTx(
              turn.session_id,
              "session.context_compaction",
              { ...item, status: "interrupted", updatedAt: nowIso },
              nowMs,
            );
        }
        const errorMessage = "Machine daemon restarted while turn was in progress";
        this.db
          .prepare(
            `UPDATE session_turns
             SET status = 'interrupted', error_message = ?, completed_at = ?
             WHERE turn_id = ?`,
          )
          .run(errorMessage, nowIso, turn.turn_id);

        const sessionEvent = this.insertSessionEventInTx(
          turn.session_id,
          "session.turn.interrupted",
          {
            sessionId: turn.session_id,
            turnId: turn.turn_id,
            status: "interrupted",
            errorMessage,
            completedAt: nowIso,
          },
          nowMs,
        );

        const queuedCount = this.countQueuedTurnsInTx(turn.session_id);
        this.db
          .prepare(
            `UPDATE coding_sessions
             SET status = 'interrupted',
                 active_turn_id = NULL,
                 queued_turn_count = ?,
                 harness_loaded = 0,
                 updated_at = ?
             WHERE session_id = ?`,
          )
          .run(queuedCount, nowIso, turn.session_id);

        const sessionRow = this.getSessionRowInTx(turn.session_id);
        if (sessionRow !== undefined) {
          const session = this.rowToCodingSession(sessionRow);
          const machineEvent = this.insertEventInTx(
            "session.updated",
            { session: session as unknown as JsonObject },
            nowMs,
          );
          results.push({
            sessionId: turn.session_id,
            turnId: turn.turn_id,
            sessionEvent,
            machineEvent,
          });
        }
      }

      // Cancel any pending Runtime Requests orphaned by a prior daemon crash
      const orphanedRequests = this.db
        .prepare(
          `SELECT * FROM runtime_requests
           WHERE status = 'pending' AND ${synchronousRequest}
           ORDER BY created_at ASC, request_id ASC`,
        )
        .all() as unknown as RuntimeRequestRow[];

      for (const reqRow of orphanedRequests) {
        this.db
          .prepare(
            `UPDATE runtime_requests
             SET status = 'cancelled',
                 resolution_reason = 'daemon_restarted',
                 resolved_at = ?
             WHERE request_id = ? AND status = 'pending'`,
          )
          .run(nowIso, reqRow.request_id);

        const updatedReqRow = this.db
          .prepare("SELECT * FROM runtime_requests WHERE request_id = ?")
          .get(reqRow.request_id) as unknown as RuntimeRequestRow;
        const cancelledReq = this.rowToRuntimeRequest(updatedReqRow);

        this.insertSessionEventInTx(
          reqRow.session_id,
          "session.runtime_request.resolved",
          {
            sessionId: reqRow.session_id,
            turnId: reqRow.turn_id,
            request: cancelledReq as unknown as JsonObject,
          },
          nowMs,
        );
      }

      // Mark any queued turns orphaned by a prior daemon crash/restart as interrupted
      const queuedTurns = this.db
        .prepare("SELECT * FROM session_turns WHERE status = 'queued' ORDER BY queue_order ASC")
        .all() as unknown as SessionTurnRow[];

      for (const turn of queuedTurns) {
        const errorMessage = "Machine daemon restarted while turn was queued";
        this.db
          .prepare(
            `UPDATE session_turns
             SET status = 'interrupted', error_message = ?, completed_at = ?
             WHERE turn_id = ?`,
          )
          .run(errorMessage, nowIso, turn.turn_id);

        this.insertSessionEventInTx(
          turn.session_id,
          "session.turn.interrupted",
          {
            sessionId: turn.session_id,
            turnId: turn.turn_id,
            status: "interrupted",
            errorMessage,
            completedAt: nowIso,
          },
          nowMs,
        );
      }

      // Reset any remaining stale harness_loaded flags or running statuses without active turns
      this.db
        .prepare(
          `UPDATE coding_sessions
           SET harness_loaded = 0,
               status = CASE WHEN status IN ('running', 'awaiting_approval') THEN 'interrupted' ELSE status END,
               active_turn_id = NULL,
               queued_turn_count = 0,
               pending_runtime_request_count = (SELECT COUNT(*) FROM runtime_requests WHERE session_id = coding_sessions.session_id AND status='pending'),
               updated_at = ?
           WHERE harness_loaded = 1 OR status IN ('running', 'awaiting_approval') OR pending_runtime_request_count > 0 OR queued_turn_count > 0`,
        )
        .run(nowIso);

      // Reconcile any subagents left in running/unknown state from a prior daemon/subprocess.
      interruptRunningSubagents(this.db, nowIso);

      return results;
    });

    const lastRecovery = recoveries[recoveries.length - 1];
    if (lastRecovery !== undefined) {
      this.latestSeq = lastRecovery.machineEvent.seq;
    }
    return recoveries;
  }

  close(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.db.close();
  }

  private withTransaction<T>(fn: () => T, options?: { readonly checkDiskSpace?: boolean }): T {
    if (options?.checkDiskSpace !== false) {
      this.checkDiskSpace(this.dbDir);
    }
    this.db.exec("BEGIN IMMEDIATE;");
    try {
      const result = fn();
      this.db.exec("COMMIT;");
      return result;
    } catch (err) {
      this.db.exec("ROLLBACK;");
      throw err;
    }
  }

  private assertOpen(): void {
    if (this.closed) {
      throw new Error("MachineStore is closed");
    }
  }

  private insertEventInTx(
    eventName: MachineEventType,
    payload: JsonObject,
    nowMs: number,
    clientActionId?: string,
    nextSeq = this.latestSeq + 1,
  ): EventFrame {
    const timestamp = new Date(nowMs).toISOString();
    const frame = eventFrameSchema.parse({
      type: "event",
      channel: EVENTS_CHANNEL,
      event: eventName,
      seq: nextSeq,
      epochId: this.epochId,
      timestamp,
      payload,
      ...(clientActionId !== undefined ? { clientActionId } : {}),
    });

    this.db
      .prepare(
        `INSERT INTO machine_events (
          seq, epoch_id, event, payload_json, client_action_id, timestamp, created_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        frame.seq,
        frame.epochId,
        frame.event,
        JSON.stringify(frame.payload),
        frame.clientActionId ?? null,
        frame.timestamp,
        nowMs,
      );

    this.db
      .prepare("INSERT OR REPLACE INTO machine_meta (key, value) VALUES ('latest_machine_seq', ?)")
      .run(String(nextSeq));

    return frame;
  }

  private lookupClientAction(
    clientActionId: string,
    expectedMethod: string,
    nowMs: number,
  ): unknown | null {
    const row = this.db
      .prepare(
        `SELECT method, result_json, created_at_ms
         FROM client_actions
         WHERE client_action_id = ?`,
      )
      .get(clientActionId) as unknown as ClientActionRow | undefined;

    if (row === undefined) {
      return null;
    }
    if (nowMs - row.created_at_ms > CLIENT_ACTION_TTL_MS) {
      return null;
    }
    if (row.method !== expectedMethod) {
      throw new KotoTransportError(
        createKotoError(
          "conflict",
          `clientActionId "${clientActionId}" was already used for "${row.method}"`,
          false,
          { clientActionId, existingMethod: row.method },
        ),
      );
    }
    return JSON.parse(row.result_json) as unknown;
  }

  private recordClientActionInTx(
    clientActionId: string,
    method: string,
    result: unknown,
    nowMs: number,
  ): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO client_actions (client_action_id, method, result_json, created_at_ms)
         VALUES (?, ?, ?, ?)`,
      )
      .run(clientActionId, method, JSON.stringify(result), nowMs);
  }

  private pruneInTx(nowMs: number): void {
    const cutoffMs = nowMs - this.retentionMaxAgeMs;
    this.db.prepare("DELETE FROM machine_events WHERE created_at_ms < ?").run(cutoffMs);

    const countRow = this.db
      .prepare("SELECT COUNT(*) AS cnt FROM machine_events WHERE epoch_id = ?")
      .get(this.epochId) as { cnt: number };
    const count = countRow?.cnt ?? 0;
    if (count > this.retentionMaxCount) {
      const excess = count - this.retentionMaxCount;
      this.db
        .prepare(
          `DELETE FROM machine_events
           WHERE seq IN (
             SELECT seq FROM machine_events
             WHERE epoch_id = ?
             ORDER BY seq ASC
             LIMIT ?
           )`,
        )
        .run(this.epochId, excess);
    }

    const actionCutoff = nowMs - CLIENT_ACTION_TTL_MS;
    this.db.prepare("DELETE FROM client_actions WHERE created_at_ms < ?").run(actionCutoff);
  }

  private rowToProject(row: ProjectRow): Project {
    let quickScripts: ProjectQuickScript[] | undefined;
    if (row.quick_scripts_json !== null && row.quick_scripts_json.length > 0) {
      const parsed = JSON.parse(row.quick_scripts_json) as unknown;
      if (Array.isArray(parsed) && parsed.length > 0) {
        quickScripts = parsed.map((item) => projectQuickScriptSchema.parse(item));
      }
    }
    return projectSchema.parse({
      projectId: row.project_id,
      machineId: row.machine_id,
      rootPath: row.root_path,
      name: row.name,
      ...(row.repo_identity !== null ? { repoIdentity: row.repo_identity } : {}),
      ...(row.default_branch !== null ? { defaultBranch: row.default_branch } : {}),
      ...(row.max_runtime_mode !== null ? { maxRuntimeMode: row.max_runtime_mode } : {}),
      ...(row.authorization_level !== null ? { authorizationLevel: row.authorization_level } : {}),
      ...(row.mind_max_runtime_mode !== null
        ? { mindMaxRuntimeMode: row.mind_max_runtime_mode }
        : {}),
      ...(row.allow_main_workspace_dispatch !== null
        ? { allowMainWorkspaceDispatch: row.allow_main_workspace_dispatch === 1 }
        : {}),
      ...(row.project_instructions !== null
        ? { projectInstructions: row.project_instructions }
        : {}),
      ...(row.worktree_setup_command !== null
        ? { worktreeSetupCommand: row.worktree_setup_command }
        : {}),
      ...(quickScripts !== undefined ? { quickScripts } : {}),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    });
  }

  private getSessionRowInTx(sessionId: string): CodingSessionRow | undefined {
    return this.db
      .prepare("SELECT * FROM coding_sessions WHERE session_id = ?")
      .get(sessionId) as unknown as CodingSessionRow | undefined;
  }

  private countQueuedTurnsInTx(sessionId: string): number {
    const row = this.db
      .prepare(
        "SELECT COUNT(*) AS cnt FROM session_turns WHERE session_id = ? AND status = 'queued'",
      )
      .get(sessionId) as { cnt: number };
    return row?.cnt ?? 0;
  }

  private countPendingRuntimeRequestsInTx(sessionId: string): number {
    const row = this.db
      .prepare(
        "SELECT COUNT(*) AS cnt FROM runtime_requests WHERE session_id = ? AND status = 'pending'",
      )
      .get(sessionId) as { cnt: number };
    return row?.cnt ?? 0;
  }

  private reconcileSessionApprovalStateInTx(
    sessionId: string,
    nowMs: number,
    options?: {
      readonly touchLastActivity?: boolean;
      readonly clientActionId?: string;
    },
  ): { readonly session: CodingSession; readonly machineEvent: EventFrame } | undefined {
    const sessionRow = this.getSessionRowInTx(sessionId);
    if (sessionRow === undefined) {
      return undefined;
    }

    const pendingCount = this.countPendingRuntimeRequestsInTx(sessionId);
    const nextStatus: CodingSessionStatus =
      pendingCount > 0 &&
      this.db
        .prepare(
          `SELECT 1 FROM runtime_requests WHERE session_id = ? AND status='pending' AND ${synchronousRequest}`,
        )
        .get(sessionId)
        ? "awaiting_approval"
        : sessionRow.status === "awaiting_approval"
          ? sessionRow.active_turn_id !== null
            ? "running"
            : "idle"
          : (sessionRow.status as CodingSessionStatus);

    const nowIso = new Date(nowMs).toISOString();
    if (options?.touchLastActivity) {
      this.db
        .prepare(
          `UPDATE coding_sessions
           SET status = ?,
               pending_runtime_request_count = ?,
               updated_at = ?,
               last_activity_at = ?
           WHERE session_id = ?`,
        )
        .run(nextStatus, pendingCount, nowIso, nowIso, sessionId);
    } else {
      this.db
        .prepare(
          `UPDATE coding_sessions
           SET status = ?,
               pending_runtime_request_count = ?,
               updated_at = ?
           WHERE session_id = ?`,
        )
        .run(nextStatus, pendingCount, nowIso, sessionId);
    }

    const updatedSessionRow = this.getSessionRowInTx(sessionId);
    if (updatedSessionRow === undefined) {
      return undefined;
    }
    const session = this.rowToCodingSession(updatedSessionRow);
    const machineEvent = this.insertEventInTx(
      "session.updated",
      { session: session as unknown as JsonObject },
      nowMs,
      options?.clientActionId,
    );
    return { session, machineEvent };
  }

  private rowToRuntimeRequest(row: RuntimeRequestRow): RuntimeRequest {
    return runtimeRequestSchema.parse({
      requestId: row.request_id,
      sessionId: row.session_id,
      turnId: row.turn_id,
      kind: row.kind,
      status: row.status,
      title: row.title,
      ...(row.message !== null ? { message: row.message } : {}),
      ...(row.tool_call_json !== null
        ? { toolCall: JSON.parse(row.tool_call_json) as ToolCallSummary }
        : {}),
      options: JSON.parse(row.options_json) as RuntimeRequestOption[],
      ...(row.requested_schema_json !== null
        ? { requestedSchema: JSON.parse(row.requested_schema_json) as JsonObject }
        : {}),
      ...(row.decision !== null ? { decision: row.decision as RuntimeRequestDecision } : {}),
      ...(row.selected_option_id !== null ? { selectedOptionId: row.selected_option_id } : {}),
      ...(row.response_payload_json !== null
        ? { responsePayload: JSON.parse(row.response_payload_json) as JsonObject }
        : {}),
      ...(row.resolved_by_client_action_id !== null
        ? { resolvedByClientActionId: row.resolved_by_client_action_id }
        : {}),
      ...(row.resolution_reason !== null ? { resolutionReason: row.resolution_reason } : {}),
      createdAt: row.created_at,
      ...(row.resolved_at !== null ? { resolvedAt: row.resolved_at } : {}),
    });
  }

  private insertSessionEventInTx(
    sessionId: string,
    eventName: SessionEventType,
    payload: JsonObject,
    nowMs: number,
    clientActionId?: string,
  ): EventFrame {
    const sessionRow = this.getSessionRowInTx(sessionId);
    if (sessionRow === undefined) {
      throw new KotoTransportError(
        createKotoError("not_found", `Coding Session "${sessionId}" not found`, false, {
          sessionId,
        }),
      );
    }

    const nextSeq = sessionRow.latest_session_seq + 1;
    const timestamp = new Date(nowMs).toISOString();
    const frame = eventFrameSchema.parse({
      type: "event",
      channel: sessionChannel(sessionId),
      event: eventName,
      seq: nextSeq,
      epochId: this.epochId,
      timestamp,
      payload,
      ...(clientActionId !== undefined ? { clientActionId } : {}),
    });

    this.db
      .prepare(
        `INSERT INTO session_events (
          session_id, seq, epoch_id, event, payload_json, client_action_id, timestamp, created_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        sessionId,
        frame.seq,
        frame.epochId,
        frame.event,
        JSON.stringify(frame.payload),
        frame.clientActionId ?? null,
        frame.timestamp,
        nowMs,
      );

    this.db
      .prepare(
        "UPDATE coding_sessions SET latest_session_seq = ?, updated_at = ? WHERE session_id = ?",
      )
      .run(nextSeq, timestamp, sessionId);

    return frame;
  }

  private rowToCodingSession(row: CodingSessionRow): CodingSession {
    return codingSessionSchema.parse({
      sessionId: row.session_id,
      projectId: row.project_id,
      machineId: row.machine_id,
      harnessId: row.harness_id,
      ...(row.harness_session_id !== null ? { harnessSessionId: row.harness_session_id } : {}),
      title: row.title,
      cwd: row.cwd,
      ...(row.worktree_id !== null ? { worktreeId: row.worktree_id } : {}),
      ...(row.worktree_path !== null ? { worktreePath: row.worktree_path } : {}),
      ...(row.branch !== null ? { branch: row.branch } : {}),
      status: row.status,
      runtimeMode: row.runtime_mode,
      interactionMode: row.interaction_mode,
      ...(row.model !== null ? { model: row.model } : {}),
      ...(row.context_window ? { contextWindow: row.context_window } : {}),
      ...(row.fast_mode ? { fastMode: true } : {}),
      ...(row.thinking_level !== null ? { thinkingLevel: row.thinking_level } : {}),
      ...(row.available_thinking_levels_json !== null
        ? {
            availableThinkingLevels: (
              JSON.parse(row.available_thinking_levels_json) as unknown[]
            ).map((opt) => harnessThinkingOptionSchema.parse(opt)),
          }
        : {}),
      origin: row.origin,
      ...(row.source_mind_session_id !== null
        ? { sourceMindSessionId: row.source_mind_session_id }
        : {}),
      ...(row.source_dispatch_proposal_id !== null
        ? { sourceDispatchProposalId: row.source_dispatch_proposal_id }
        : {}),
      ...(row.handoff_from_session_id !== null
        ? { handoffFromSessionId: row.handoff_from_session_id }
        : {}),
      ...(row.side_chat_json ? { sideChat: JSON.parse(row.side_chat_json) } : {}),
      ...(row.handoff_source_json !== null
        ? { handoffSource: handoffSourceSummarySchema.parse(JSON.parse(row.handoff_source_json)) }
        : {}),
      capabilities: harnessCapabilitiesSchema.parse(JSON.parse(row.capabilities_json)),
      sessionSeq: row.latest_session_seq,
      ...(row.active_turn_id !== null ? { activeTurnId: row.active_turn_id } : {}),
      queuedTurnCount: row.queued_turn_count,
      pendingRuntimeRequestCount: row.pending_runtime_request_count,
      harnessLoaded: row.harness_loaded === 1,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      lastActivityAt: row.last_activity_at,
    });
  }

  // ---------------------------------------------------------------------------
  // Managed Git Worktrees
  // ---------------------------------------------------------------------------

  listWorktrees(projectId?: string): ManagedWorktree[] {
    this.assertOpen();
    const rows = (projectId !== undefined
      ? this.db
          .prepare(
            `SELECT * FROM managed_worktrees
             WHERE project_id = ? AND status = 'active'
             ORDER BY created_at ASC, worktree_id ASC`,
          )
          .all(projectId)
      : this.db
          .prepare(
            `SELECT * FROM managed_worktrees
             WHERE status = 'active'
             ORDER BY created_at ASC, worktree_id ASC`,
          )
          .all()) as unknown as ManagedWorktreeRow[];
    return rows.map((row) => this.rowToManagedWorktree(row));
  }

  getWorktree(worktreeId: string): ManagedWorktree | undefined {
    this.assertOpen();
    const row = this.db
      .prepare("SELECT * FROM managed_worktrees WHERE worktree_id = ?")
      .get(worktreeId) as unknown as ManagedWorktreeRow | undefined;
    return row !== undefined ? this.rowToManagedWorktree(row) : undefined;
  }

  getWorktreeByPath(path: string): ManagedWorktree | undefined {
    this.assertOpen();
    const row = this.db
      .prepare("SELECT * FROM managed_worktrees WHERE path = ?")
      .get(path) as unknown as ManagedWorktreeRow | undefined;
    return row !== undefined ? this.rowToManagedWorktree(row) : undefined;
  }

  listSessionsByWorktree(worktreeId: string): CodingSession[] {
    this.assertOpen();
    const rows = this.db
      .prepare(
        `SELECT * FROM coding_sessions
         WHERE worktree_id = ?
         ORDER BY updated_at DESC, session_id ASC`,
      )
      .all(worktreeId) as unknown as CodingSessionRow[];
    return rows.map((row) => this.rowToCodingSession(row));
  }

  createWorktreeRecord(
    input: CreateWorktreeRecordInput,
    nowMs: number = Date.now(),
  ): CreateWorktreeRecordOutcome {
    this.assertOpen();

    if (input.clientActionId !== undefined) {
      const cached = this.lookupClientAction(input.clientActionId, "worktree.create", nowMs);
      if (cached !== null) {
        const parsed = cached as {
          worktree: ManagedWorktree;
          epochId: string;
          machineSeq: number;
        };
        return {
          worktree: managedWorktreeSchema.parse(parsed.worktree),
          epochId: parsed.epochId,
          machineSeq: parsed.machineSeq,
          deduplicated: true,
        };
      }
    }

    const nowIso = new Date(nowMs).toISOString();
    const worktree = managedWorktreeSchema.parse({
      worktreeId: input.worktreeId ?? randomUUID(),
      projectId: input.projectId,
      machineId: this.machineId,
      slug: input.slug,
      path: input.path,
      branch: input.branch,
      ...(input.baseBranch !== undefined ? { baseBranch: input.baseBranch } : {}),
      status: "active",
      ...(input.setupCommand !== undefined ? { setupCommand: input.setupCommand } : {}),
      ...(input.setupExitCode !== undefined ? { setupExitCode: input.setupExitCode } : {}),
      ...(input.setupOutput !== undefined ? { setupOutput: input.setupOutput } : {}),
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    const event = this.withTransaction(() => {
      this.db
        .prepare(
          `INSERT INTO managed_worktrees (
            worktree_id, project_id, machine_id, slug, path, branch, base_branch,
            status, setup_command, setup_exit_code, setup_output, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          worktree.worktreeId,
          worktree.projectId,
          worktree.machineId,
          worktree.slug,
          worktree.path,
          worktree.branch,
          worktree.baseBranch ?? null,
          worktree.status,
          worktree.setupCommand ?? null,
          worktree.setupExitCode ?? null,
          worktree.setupOutput ?? null,
          worktree.createdAt,
          worktree.updatedAt,
        );

      this.registerDirectoryInTx(`worktree-dir:${worktree.worktreeId}`, worktree.path);
      const inserted = this.insertEventInTx(
        "worktree.created",
        { worktree: worktree as unknown as JsonObject },
        nowMs,
        input.clientActionId,
      );

      if (input.clientActionId !== undefined) {
        this.recordClientActionInTx(
          input.clientActionId,
          "worktree.create",
          { worktree, epochId: this.epochId, machineSeq: inserted.seq },
          nowMs,
        );
      }

      this.pruneInTx(nowMs);
      return inserted;
    });

    this.latestSeq = event.seq;
    return {
      worktree,
      epochId: this.epochId,
      machineSeq: event.seq,
      event,
      deduplicated: false,
    };
  }

  removeWorktreeRecord(
    input: { readonly worktreeId: string; readonly clientActionId?: string },
    nowMs: number = Date.now(),
  ): RemoveWorktreeRecordOutcome {
    this.assertOpen();

    if (input.clientActionId !== undefined) {
      const cached = this.lookupClientAction(input.clientActionId, "worktree.remove", nowMs);
      if (cached !== null) {
        const parsed = cached as {
          worktree: ManagedWorktree;
          epochId: string;
          machineSeq: number;
        };
        return {
          worktree: managedWorktreeSchema.parse(parsed.worktree),
          epochId: parsed.epochId,
          machineSeq: parsed.machineSeq,
          deduplicated: true,
        };
      }
    }

    const existing = this.getWorktree(input.worktreeId);
    if (existing === undefined) {
      throw new KotoTransportError(
        createKotoError("not_found", `Managed Worktree "${input.worktreeId}" not found`, false, {
          worktreeId: input.worktreeId,
        }),
      );
    }

    const event = this.withTransaction(() => {
      this.db.prepare("DELETE FROM managed_worktrees WHERE worktree_id = ?").run(input.worktreeId);
      this.db
        .prepare("DELETE FROM machine_meta WHERE key = ?")
        .run(`worktree-dir:${input.worktreeId}`);

      const inserted = this.insertEventInTx(
        "worktree.removed",
        {
          worktreeId: existing.worktreeId,
          projectId: existing.projectId,
          machineId: existing.machineId,
          path: existing.path,
          branch: existing.branch,
        },
        nowMs,
        input.clientActionId,
      );

      if (input.clientActionId !== undefined) {
        this.recordClientActionInTx(
          input.clientActionId,
          "worktree.remove",
          { worktree: existing, epochId: this.epochId, machineSeq: inserted.seq },
          nowMs,
        );
      }

      this.pruneInTx(nowMs);
      return inserted;
    });

    this.latestSeq = event.seq;
    return {
      worktree: existing,
      epochId: this.epochId,
      machineSeq: event.seq,
      event,
      deduplicated: false,
    };
  }

  private rowToManagedWorktree(row: ManagedWorktreeRow): ManagedWorktree {
    return managedWorktreeSchema.parse({
      worktreeId: row.worktree_id,
      projectId: row.project_id,
      machineId: row.machine_id,
      slug: row.slug,
      path: row.path,
      branch: row.branch,
      ...(row.base_branch !== null ? { baseBranch: row.base_branch } : {}),
      status: row.status,
      ...(row.setup_command !== null ? { setupCommand: row.setup_command } : {}),
      ...(row.setup_exit_code !== null ? { setupExitCode: row.setup_exit_code } : {}),
      ...(row.setup_output !== null ? { setupOutput: row.setup_output } : {}),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    });
  }

  // ---------------------------------------------------------------------------
  // Attachments (Metadata & 7-Day TTL Lifecycle)
  // ---------------------------------------------------------------------------

  createAttachment(input: CreateAttachmentRecordInput): StoredAttachmentRecord {
    this.assertOpen();
    this.checkDiskSpace(this.dbDir);

    const attachmentId = input.attachmentId ?? randomUUID();
    const createdAt = new Date(input.createdAtMs).toISOString();
    const expiresAt = new Date(input.expiresAtMs).toISOString();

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
    });

    const origin: AttachmentOrigin = input.origin ?? "local";
    const hubBackupStatus: AttachmentHubBackupStatus =
      input.hubBackupStatus ?? (origin === "hub" ? "not_needed" : "pending");

    this.withTransaction(() => {
      this.db
        .prepare(
          `INSERT INTO attachments (
            attachment_id, filename, mime_type, kind, source, size_bytes, sha256,
            storage_path, status, text_preview, created_at, expires_at, expired_at,
            created_at_ms, expires_at_ms, origin, hub_backup_status, hub_backed_up_at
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
          metadata.createdAt,
          metadata.expiresAt,
          null,
          input.createdAtMs,
          input.expiresAtMs,
          origin,
          hubBackupStatus,
          input.hubBackedUpAt ?? null,
        );
    });

    return {
      metadata,
      storagePath: input.storagePath,
      createdAtMs: input.createdAtMs,
      expiresAtMs: input.expiresAtMs,
      origin,
      hubBackupStatus,
      ...(input.hubBackedUpAt !== undefined ? { hubBackedUpAt: input.hubBackedUpAt } : {}),
    };
  }

  upsertDownloadedHubAttachment(
    input: CreateAttachmentRecordInput & { readonly attachmentId: string },
  ): StoredAttachmentRecord {
    this.assertOpen();
    this.checkDiskSpace(this.dbDir);

    const createdAt = new Date(input.createdAtMs).toISOString();
    const expiresAt = new Date(input.expiresAtMs).toISOString();
    const metadata = attachmentMetadataSchema.parse({
      attachmentId: input.attachmentId,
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
    });

    this.withTransaction(() => {
      this.db
        .prepare(
          `INSERT OR REPLACE INTO attachments (
            attachment_id, filename, mime_type, kind, source, size_bytes, sha256,
            storage_path, status, text_preview, created_at, expires_at, expired_at,
            created_at_ms, expires_at_ms, origin, hub_backup_status, hub_backed_up_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'hub', 'not_needed', NULL)`,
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
          metadata.createdAt,
          metadata.expiresAt,
          null,
          input.createdAtMs,
          input.expiresAtMs,
        );
    });

    return {
      metadata,
      storagePath: input.storagePath,
      createdAtMs: input.createdAtMs,
      expiresAtMs: input.expiresAtMs,
      origin: "hub",
      hubBackupStatus: "not_needed",
    };
  }

  upsertExpiredAttachmentPlaceholder(
    metadata: AttachmentMetadata,
    nowMs: number = Date.now(),
  ): StoredAttachmentRecord {
    this.assertOpen();
    this.checkDiskSpace(this.dbDir);

    const parsed = attachmentMetadataSchema.parse({
      ...metadata,
      status: "expired",
      expiredAt: metadata.expiredAt ?? new Date(nowMs).toISOString(),
    });
    const createdAtMs = Date.parse(parsed.createdAt) || nowMs;
    const expiresAtMs = Date.parse(parsed.expiresAt) || nowMs;

    this.withTransaction(() => {
      this.db
        .prepare(
          `INSERT OR REPLACE INTO attachments (
            attachment_id, filename, mime_type, kind, source, size_bytes, sha256,
            storage_path, status, text_preview, created_at, expires_at, expired_at,
            created_at_ms, expires_at_ms, origin, hub_backup_status, hub_backed_up_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 'expired', ?, ?, ?, ?, ?, ?, 'hub', 'not_needed', NULL)`,
        )
        .run(
          parsed.attachmentId,
          parsed.filename,
          parsed.mimeType,
          parsed.kind,
          parsed.source ?? null,
          parsed.sizeBytes,
          parsed.sha256,
          parsed.textPreview ?? null,
          parsed.createdAt,
          parsed.expiresAt,
          parsed.expiredAt ?? new Date(nowMs).toISOString(),
          createdAtMs,
          expiresAtMs,
        );
    });

    return {
      metadata: parsed,
      storagePath: null,
      createdAtMs,
      expiresAtMs,
      origin: "hub",
      hubBackupStatus: "not_needed",
    };
  }

  listPendingHubBackupAttachments(nowMs: number = Date.now()): StoredAttachmentRecord[] {
    this.assertOpen();
    const rows = this.db
      .prepare(
        `SELECT * FROM attachments
         WHERE hub_backup_status = 'pending' AND status = 'available' AND expires_at_ms > ?
         ORDER BY created_at_ms ASC, attachment_id ASC`,
      )
      .all(nowMs) as unknown as AttachmentRow[];
    return rows.map((row) => this.rowToStoredAttachment(row));
  }

  markAttachmentHubBackedUp(
    attachmentId: string,
    backedUpAtIso: string = new Date().toISOString(),
  ): StoredAttachmentRecord | undefined {
    this.assertOpen();
    this.withTransaction(() => {
      this.db
        .prepare(
          `UPDATE attachments
           SET hub_backup_status = 'synced',
               hub_backed_up_at = ?
           WHERE attachment_id = ?`,
        )
        .run(backedUpAtIso, attachmentId);
    });
    return this.getAttachment(attachmentId);
  }

  markAttachmentHubBackupNotNeeded(attachmentId: string): void {
    this.assertOpen();
    this.withTransaction(() => {
      this.db
        .prepare(
          `UPDATE attachments
           SET hub_backup_status = 'not_needed'
           WHERE attachment_id = ?`,
        )
        .run(attachmentId);
    });
  }

  getAttachment(attachmentId: string): StoredAttachmentRecord | undefined {
    this.assertOpen();
    const row = this.db
      .prepare("SELECT * FROM attachments WHERE attachment_id = ?")
      .get(attachmentId) as AttachmentRow | undefined;
    return row !== undefined ? this.rowToStoredAttachment(row) : undefined;
  }

  getAttachmentsByIds(ids: readonly string[]): Map<string, StoredAttachmentRecord> {
    this.assertOpen();
    const map = new Map<string, StoredAttachmentRecord>();
    if (ids.length === 0) {
      return map;
    }
    const uniqueIds = [...new Set(ids)];
    const placeholders = uniqueIds.map(() => "?").join(", ");
    const rows = this.db
      .prepare(`SELECT * FROM attachments WHERE attachment_id IN (${placeholders})`)
      .all(...uniqueIds) as unknown as AttachmentRow[];
    for (const row of rows) {
      const record = this.rowToStoredAttachment(row);
      map.set(record.metadata.attachmentId, record);
    }
    return map;
  }

  listExpiredAvailableAttachments(nowMs: number = Date.now()): StoredAttachmentRecord[] {
    this.assertOpen();
    const rows = this.db
      .prepare(
        `SELECT * FROM attachments
         WHERE status = 'available' AND expires_at_ms <= ?
         ORDER BY expires_at_ms ASC`,
      )
      .all(nowMs) as unknown as AttachmentRow[];
    return rows.map((row) => this.rowToStoredAttachment(row));
  }

  markAttachmentExpired(
    attachmentId: string,
    expiredAtIso: string = new Date().toISOString(),
  ): StoredAttachmentRecord | undefined {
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

  private hydrateAttachmentMetadataList(raw: readonly AttachmentMetadata[]): AttachmentMetadata[] {
    if (raw.length === 0) {
      return [];
    }
    const latestMap = this.getAttachmentsByIds(raw.map((a) => a.attachmentId));
    return raw.map((item) => {
      const latest = latestMap.get(item.attachmentId);
      if (latest === undefined) {
        return item;
      }
      return latest.metadata.sha256 === item.sha256
        ? { ...item, ...latest.metadata }
        : latest.metadata;
    });
  }

  private hydrateSessionEventPayload(event: string, payload: JsonObject): JsonObject {
    if (
      (event !== "session.user_message" && event !== "session.assistant_message") ||
      !Array.isArray(payload.attachments)
    ) {
      return payload;
    }
    const parsed: AttachmentMetadata[] = [];
    for (const item of payload.attachments) {
      const res = attachmentMetadataSchema.safeParse(item);
      if (res.success) {
        parsed.push(res.data);
      }
    }
    if (parsed.length === 0) {
      return payload;
    }
    const hydrated = this.hydrateAttachmentMetadataList(parsed);
    return {
      ...payload,
      attachments: hydrated as unknown as JsonObject["attachments"],
    };
  }

  private rowToStoredAttachment(row: AttachmentRow): StoredAttachmentRecord {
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
      }),
      storagePath: row.storage_path,
      createdAtMs: row.created_at_ms,
      expiresAtMs: row.expires_at_ms,
      origin: row.origin === "hub" ? "hub" : "local",
      hubBackupStatus:
        row.hub_backup_status === "synced"
          ? "synced"
          : row.hub_backup_status === "not_needed"
            ? "not_needed"
            : "pending",
      ...(row.hub_backed_up_at !== null ? { hubBackedUpAt: row.hub_backed_up_at } : {}),
    };
  }

  private rowToSessionTurn(row: SessionTurnRow): SessionTurn {
    let attachments: AttachmentMetadata[] | undefined;
    if (row.attachments_json !== null) {
      const parsed = JSON.parse(row.attachments_json) as unknown;
      if (Array.isArray(parsed)) {
        const valid = parsed
          .map((item) => attachmentMetadataSchema.safeParse(item))
          .filter((r) => r.success)
          .map((r) => r.data);
        if (valid.length > 0) {
          attachments = this.hydrateAttachmentMetadataList(valid);
        }
      }
    }
    return sessionTurnSchema.parse({
      turnId: row.turn_id,
      sessionId: row.session_id,
      status: row.status,
      prompt: row.prompt,
      ...(attachments !== undefined ? { attachments } : {}),
      runtimeMode: row.runtime_mode,
      interactionMode: row.interaction_mode,
      ...(row.model !== null ? { model: row.model } : {}),
      ...(row.context_window ? { contextWindow: row.context_window } : {}),
      ...(row.fast_mode ? { fastMode: true } : {}),
      ...(row.thinking_level !== null ? { thinkingLevel: row.thinking_level } : {}),
      ...(row.client_action_id !== null ? { clientActionId: row.client_action_id } : {}),
      ...(row.stop_reason !== null ? { stopReason: row.stop_reason } : {}),
      ...(row.error_message !== null ? { errorMessage: row.error_message } : {}),
      createdAt: row.created_at,
      ...(row.started_at !== null ? { startedAt: row.started_at } : {}),
      ...(row.completed_at !== null ? { completedAt: row.completed_at } : {}),
    });
  }
}
