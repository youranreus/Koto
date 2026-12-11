import { chmodSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

export const HUB_WRITER_LOCK_FILENAME = ".hub-writer.lock.sqlite";

export function resolveHubWriterLockPath(dbPath: string): string {
  return join(dirname(dbPath), HUB_WRITER_LOCK_FILENAME);
}

export class HubWriterLockBusyError extends Error {
  readonly lockPath: string;

  constructor(lockPath: string, message?: string, options?: { readonly cause?: unknown }) {
    super(
      message ??
        `Hub writer lock is currently held at "${lockPath}" (koto-hub daemon or another restore is active); stop koto-hub before restoring`,
      options,
    );
    this.name = "HubWriterLockBusyError";
    this.lockPath = lockPath;
  }
}

function isSqliteLockError(err: unknown): boolean {
  if (!(err instanceof Error)) {
    return false;
  }
  const msg = err.message.toLowerCase();
  const code = (err as { errcode?: number }).errcode;
  return (
    code === 5 || // SQLITE_BUSY
    code === 6 || // SQLITE_LOCKED
    msg.includes("database is locked") ||
    msg.includes("database is busy") ||
    msg.includes("sqlite_busy")
  );
}

/**
 * Kernel-backed single-writer lock for a Hub data directory using SQLite `BEGIN EXCLUSIVE`.
 *
 * Mirrors `koto-machine`'s `SingleInstanceLock` (ADR-0009):
 * - Held by `HubDaemon` while serving and by `koto-hub restore` while offline-restoring.
 * - Never unlinked so inode identity remains stable; auto-released by the OS kernel on SIGKILL.
 * - NOT acquired by `koto-hub backup` (hot-safe online SQLite `VACUUM INTO`).
 */
export class HubWriterLock {
  readonly lockPath: string;

  private db: DatabaseSync | null = null;
  private released = false;

  private constructor(lockPath: string) {
    this.lockPath = lockPath;
  }

  static acquire(lockPath: string, ownerLabel = "koto-hub"): HubWriterLock {
    const lock = new HubWriterLock(lockPath);
    lock.openAndLock(ownerLabel);
    return lock;
  }

  get isHeld(): boolean {
    return !this.released && this.db !== null;
  }

  private openAndLock(ownerLabel: string): void {
    mkdirSync(dirname(this.lockPath), { recursive: true, mode: 0o700 });
    const db = new DatabaseSync(this.lockPath);
    try {
      db.exec("PRAGMA busy_timeout = 0;");
      db.exec("PRAGMA journal_mode = DELETE;");
      db.exec("BEGIN EXCLUSIVE;");
      db.exec(`
        CREATE TABLE IF NOT EXISTS hub_writer_owner (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          owner_label TEXT NOT NULL,
          pid INTEGER NOT NULL,
          acquired_at TEXT NOT NULL
        );
      `);
      db.prepare(
        `INSERT INTO hub_writer_owner (id, owner_label, pid, acquired_at)
         VALUES (1, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           owner_label = excluded.owner_label,
           pid = excluded.pid,
           acquired_at = excluded.acquired_at`,
      ).run(ownerLabel, process.pid, new Date().toISOString());

      if (existsSync(this.lockPath)) {
        try {
          chmodSync(this.lockPath, 0o600);
        } catch {
          // Best-effort permission hardening
        }
      }
      this.db = db;
    } catch (err) {
      try {
        db.exec("ROLLBACK;");
      } catch {
        // ignore if no transaction started
      }
      try {
        db.close();
      } catch {
        // ignore
      }
      if (isSqliteLockError(err)) {
        throw new HubWriterLockBusyError(this.lockPath, undefined, { cause: err });
      }
      throw err;
    }
  }

  release(): void {
    if (this.released) {
      return;
    }
    this.released = true;
    const db = this.db;
    this.db = null;
    if (db !== null) {
      try {
        db.exec("COMMIT;");
      } catch {
        try {
          db.exec("ROLLBACK;");
        } catch {
          // ignore
        }
      }
      try {
        db.close();
      } catch {
        // ignore
      }
    }
    // Never unlink lockPath so concurrent waiters always synchronize on the same inode.
  }
}
