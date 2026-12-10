import { chmodSync, existsSync, statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { MachineExitError } from "./fs-atomic.ts";
import { KOTO_EXIT_CODE_LOCK_OR_CONFIG } from "./paths.ts";

export const DEFAULT_LOCK_WATCHDOG_INTERVAL_MS = 5_000;

export interface SingleInstanceLockOptions {
  readonly dbPath: string;
  readonly ownerId: string;
  readonly watchdogIntervalMs?: number;
  readonly onLockLost?: (reason: string) => void;
}

export class SingleInstanceLock {
  readonly dbPath: string;
  readonly ownerId: string;

  private db: DatabaseSync | null = null;
  private released = false;
  private watchdogTimer: ReturnType<typeof setInterval> | null = null;
  private expectedIno: number | null = null;
  private expectedDev: number | null = null;
  private readonly onLockLost: ((reason: string) => void) | undefined;

  private constructor(options: SingleInstanceLockOptions) {
    this.dbPath = options.dbPath;
    this.ownerId = options.ownerId;
    this.onLockLost = options.onLockLost;
  }

  static acquire(options: SingleInstanceLockOptions): SingleInstanceLock {
    const lock = new SingleInstanceLock(options);
    lock.openAndLock(options.watchdogIntervalMs ?? DEFAULT_LOCK_WATCHDOG_INTERVAL_MS);
    return lock;
  }

  get isHeld(): boolean {
    return !this.released && this.db !== null;
  }

  private openAndLock(watchdogIntervalMs: number): void {
    const db = new DatabaseSync(this.dbPath);
    try {
      // Fail immediately if another process holds the exclusive lock.
      db.exec("PRAGMA busy_timeout = 0;");
      db.exec("PRAGMA journal_mode = DELETE;");
      db.exec("BEGIN EXCLUSIVE;");
      db.exec(`
        CREATE TABLE IF NOT EXISTS daemon_owner (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          owner_id TEXT NOT NULL,
          pid INTEGER NOT NULL,
          started_at TEXT NOT NULL
        );
      `);
      db.prepare(
        `INSERT INTO daemon_owner (id, owner_id, pid, started_at)
         VALUES (1, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           owner_id = excluded.owner_id,
           pid = excluded.pid,
           started_at = excluded.started_at`,
      ).run(this.ownerId, process.pid, new Date().toISOString());

      // Keep the BEGIN EXCLUSIVE transaction open for the entire daemon lifetime.
      // POSIX fcntl lock is released automatically by the kernel on process crash / SIGKILL.
      if (existsSync(this.dbPath)) {
        chmodSync(this.dbPath, 0o600);
        const st = statSync(this.dbPath);
        this.expectedIno = st.ino;
        this.expectedDev = st.dev;
      }

      this.db = db;
      this.startWatchdog(watchdogIntervalMs);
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

      const message = err instanceof Error ? err.message : String(err);
      if (isSqliteLockError(err)) {
        throw new MachineExitError(
          "instance_lock_busy",
          `Another koto-machine instance already holds ${this.dbPath}`,
          KOTO_EXIT_CODE_LOCK_OR_CONFIG,
          { cause: err },
        );
      }
      throw new MachineExitError(
        "instance_lock_failed",
        `Failed to acquire single-instance lock at ${this.dbPath}: ${message}`,
        KOTO_EXIT_CODE_LOCK_OR_CONFIG,
        { cause: err },
      );
    }
  }

  private startWatchdog(intervalMs: number): void {
    if (intervalMs <= 0 || this.expectedIno === null || this.expectedDev === null) {
      return;
    }
    this.watchdogTimer = setInterval(() => {
      if (this.released) {
        return;
      }
      try {
        const st = statSync(this.dbPath);
        if (st.ino !== this.expectedIno || st.dev !== this.expectedDev) {
          this.onLockLost?.("daemon-owner.sqlite inode changed externally");
        }
      } catch {
        this.onLockLost?.("daemon-owner.sqlite disappeared externally");
      }
    }, intervalMs);
    this.watchdogTimer.unref();
  }

  release(): void {
    if (this.released) {
      return;
    }
    this.released = true;

    if (this.watchdogTimer !== null) {
      clearInterval(this.watchdogTimer);
      this.watchdogTimer = null;
    }

    if (this.db !== null) {
      const db = this.db;
      this.db = null;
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
    // IMPORTANT per ADR-0009: NEVER unlink daemon-owner.sqlite!
  }
}

function isSqliteLockError(err: unknown): boolean {
  if (!(err instanceof Error)) {
    return false;
  }
  const msg = err.message.toLowerCase();
  const code = (err as { errcode?: number; code?: string }).errcode;
  return (
    code === 5 || // SQLITE_BUSY
    code === 6 || // SQLITE_LOCKED
    msg.includes("database is locked") ||
    msg.includes("database is busy") ||
    msg.includes("sqlite_busy")
  );
}
