import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  type CodingSession,
  codingSessionSchema,
  type DeviceStatus,
  type EnrollRole,
  type EventFrame,
  eventFrameSchema,
  HUB_ENROLL_CODE_MAX_TTL_SECONDS,
  HUB_ENROLL_CODE_TTL_SECONDS,
  type HubDeviceSummary,
  type HubDirectorySnapshot,
  type HubEventType,
  type HubState,
  hubDeviceSummarySchema,
  hubDirectorySnapshotSchema,
  type JsonObject,
  type MachineState,
  machineStateSchema,
  type Project,
  projectSchema,
} from "@koto/protocol";
import {
  createKotoError,
  EVENTS_CHANNEL,
  GLOBAL_EVENT_RETENTION_MAX_AGE_MS,
  GLOBAL_EVENT_RETENTION_MAX_COUNT,
  KotoTransportError,
} from "@koto/transport";

export const HUB_DB_SCHEMA_VERSION = 3;
export const HUB_CLIENT_ACTION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours per ADR-0008

const SCRYPT_KEYLEN = 32;
const SCRYPT_PARAMS = { N: 16_384, r: 8, p: 1 } as const;
const CREDENTIAL_PATTERN = /^koto_([cm])_([0-9a-f]{16})_([A-Za-z0-9_-]{32,})$/;

export interface HubStoreOptions {
  readonly dbPath: string;
  readonly appVersion?: string;
  readonly retentionMaxCount?: number;
  readonly retentionMaxAgeMs?: number;
  readonly clientActionTtlMs?: number;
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

export class HubStore {
  readonly dbPath: string;

  private readonly db: DatabaseSync;
  private readonly retentionMaxCount: number;
  private readonly retentionMaxAgeMs: number;
  private readonly clientActionTtlMs: number;
  private hubId: string;
  private epochId: string;
  private latestSeq: number;
  private closed = false;

  constructor(options: HubStoreOptions) {
    this.dbPath = options.dbPath;
    this.retentionMaxCount = options.retentionMaxCount ?? GLOBAL_EVENT_RETENTION_MAX_COUNT;
    this.retentionMaxAgeMs = options.retentionMaxAgeMs ?? GLOBAL_EVENT_RETENTION_MAX_AGE_MS;
    this.clientActionTtlMs = options.clientActionTtlMs ?? HUB_CLIENT_ACTION_TTL_MS;

    mkdirSync(dirname(this.dbPath), { recursive: true, mode: 0o700 });

    this.db = new DatabaseSync(this.dbPath);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.db.exec("PRAGMA busy_timeout = 5000;");

    this.migrateIfNeeded(options.appVersion ?? "0.1.0");
    this.hubId = this.loadOrInitMeta("hub_id", () => randomUUID());
    this.epochId = this.loadOrInitMeta("epoch_id", () => randomUUID());
    this.latestSeq = this.loadOrInitLatestSeq();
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
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (err) {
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
    const parsed = machineStateSchema.parse(machine);
    this.db
      .prepare(
        `INSERT OR REPLACE INTO machines (machine_id, state_json, updated_at)
         VALUES (?, ?, ?)`,
      )
      .run(parsed.machineId, JSON.stringify(parsed), new Date(nowMs).toISOString());
  }

  upsertProject(project: Project, nowMs: number = Date.now()): void {
    this.assertOpen();
    const parsed = projectSchema.parse(project);
    this.db
      .prepare(
        `INSERT OR REPLACE INTO projects (project_id, machine_id, project_json, updated_at)
         VALUES (?, ?, ?, ?)`,
      )
      .run(
        parsed.projectId,
        parsed.machineId,
        JSON.stringify(parsed),
        new Date(nowMs).toISOString(),
      );
  }

  upsertSession(session: CodingSession, nowMs: number = Date.now()): void {
    this.assertOpen();
    const parsed = codingSessionSchema.parse(session);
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

    return hubDirectorySnapshotSchema.parse({
      epochId: this.epochId,
      hubSeq: this.latestSeq,
      hub: hubState,
      machines,
      projects,
      ...(sessions.length > 0 ? { sessions } : {}),
      ...(excluded !== null ? { excludedMachineIds: [...excluded] } : {}),
      generatedAt: new Date(options?.nowMs ?? Date.now()).toISOString(),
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
}
