import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync } from "node:fs";
import { basename, dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  type EventFrame,
  eventFrameSchema,
  type JsonObject,
  type MachineEventType,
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
import { createDiskSpaceGuard, type DiskSpaceCheckOptions } from "./fs-atomic.ts";

export const MACHINE_DB_SCHEMA_VERSION = 1;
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

export interface RegisterProjectInput {
  readonly rootPath: string;
  readonly name?: string;
  readonly repoIdentity?: string;
  readonly defaultBranch?: string;
  readonly clientActionId?: string;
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

export class MachineStore {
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
        `SELECT project_id, machine_id, root_path, name, repo_identity, default_branch, created_at, updated_at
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
        `SELECT project_id, machine_id, root_path, name, repo_identity, default_branch, created_at, updated_at
         FROM projects
         WHERE project_id = ?`,
      )
      .get(projectId) as unknown as ProjectRow | undefined;
    return row !== undefined ? this.rowToProject(row) : undefined;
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
    const project: Project = projectSchema.parse({
      projectId: randomUUID(),
      machineId: this.machineId,
      rootPath: input.rootPath,
      name: input.name?.trim() || basename(input.rootPath) || input.rootPath,
      ...(input.repoIdentity !== undefined ? { repoIdentity: input.repoIdentity } : {}),
      ...(input.defaultBranch !== undefined ? { defaultBranch: input.defaultBranch } : {}),
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    const event = this.withTransaction(() => {
      this.db
        .prepare(
          `INSERT INTO projects (
            project_id, machine_id, root_path, name, repo_identity, default_branch, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          project.projectId,
          project.machineId,
          project.rootPath,
          project.name,
          project.repoIdentity ?? null,
          project.defaultBranch ?? null,
          project.createdAt,
          project.updatedAt,
        );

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
  ): EventFrame {
    const nextSeq = this.latestSeq + 1;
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
    return projectSchema.parse({
      projectId: row.project_id,
      machineId: row.machine_id,
      rootPath: row.root_path,
      name: row.name,
      ...(row.repo_identity !== null ? { repoIdentity: row.repo_identity } : {}),
      ...(row.default_branch !== null ? { defaultBranch: row.default_branch } : {}),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    });
  }
}
