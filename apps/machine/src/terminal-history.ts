import { chmodSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { MessageChannel, type MessagePort, Worker } from "node:worker_threads";

const limit = 10 * 1024 * 1024;
export type Saved = { cols: number; rows: number; cwd: string; data: string };

export class TerminalArchive {
  private db: DatabaseSync;
  private thread?: Worker;
  worker() {
    if (!this.thread) {
      const worker = new Worker(new URL("./terminal-history-worker.ts", import.meta.url));
      worker.on("error", () => {
        if (this.thread === worker) delete this.thread;
      });
      this.thread = worker;
    }
    return this.thread;
  }
  constructor(path: string) {
    this.db = new DatabaseSync(path);
    if (path !== ":memory:") chmodSync(path, 0o600);
    this.db.exec(`PRAGMA secure_delete=ON; CREATE TABLE IF NOT EXISTS screens (
      identity TEXT PRIMARY KEY, session TEXT, cols INTEGER, rows INTEGER,
      cwd TEXT, data TEXT, size INTEGER, updated INTEGER)`);
  }
  read(key: string) {
    return this.db.prepare("SELECT cols, rows, cwd, data FROM screens WHERE identity=?").get(key) as
      | Saved
      | undefined;
  }
  save(key: string, session: string, screen: Saved) {
    const size = Buffer.byteLength(screen.data);
    if (size > limit) return;
    this.db
      .prepare("INSERT OR REPLACE INTO screens VALUES (?,?,?,?,?,?,?,?)")
      .run(key, session, screen.cols, screen.rows, screen.cwd, screen.data, size, Date.now());
    this.db
      .prepare(`DELETE FROM screens WHERE identity IN
      (SELECT identity FROM (SELECT identity, sum(size) OVER (ORDER BY updated DESC, rowid DESC) AS used
       FROM screens) WHERE used > ?)`)
      .run(500 * 1024 * 1024);
  }
  remove(key: string) {
    this.db.prepare("DELETE FROM screens WHERE identity=?").run(key);
  }
  removeSession(session: string) {
    this.db.prepare("DELETE FROM screens WHERE session=?").run(session);
  }
  clear() {
    this.db.exec("DELETE FROM screens");
  }
  close() {
    void this.thread?.terminate();
    this.db.close();
  }
}

// Owned by the process, independent of the current transport binding.
export type Request =
  | { op: "data"; chunk: Uint8Array }
  | { op: "resize"; cols: number; rows: number }
  | { op: "reset" }
  | { op: "cwd"; path: string }
  | { op: "snapshot"; id: number; live: boolean };

export class TerminalHistory {
  private readonly port: MessagePort;
  private readonly requests = new Map<number, (value?: Saved & { offset: number }) => void>();
  private seq = 0;
  private outstanding = 0;
  private offset = 0;
  private generation = 0;
  private timer: NodeJS.Timeout | undefined;
  private dirty = false;
  private enabled = true;
  private discarded = false;
  private closed = false;
  private readonly persist: (screen: Saved) => void;
  hasDirectoryReports = false;
  constructor(
    worker: Worker,
    cols: number,
    rows: number,
    cwd: string,
    previous: Saved | undefined,
    persist: (screen: Saved) => void,
    pressure: (busy: boolean) => void,
  ) {
    this.persist = persist;
    const { port1, port2 } = new MessageChannel();
    this.port = port1;
    worker.postMessage({ port: port2, cols, rows, cwd, previous }, [port2]);
    port1.on("message", (msg) => {
      if (msg.bytes) {
        this.hasDirectoryReports = msg.reported;
        const before = this.outstanding;
        this.outstanding -= msg.bytes;
        if (before >= 1024 * 1024 && this.outstanding < 1024 * 1024) pressure(false);
      } else {
        this.requests.get(msg.id)?.(msg.screen);
        this.requests.delete(msg.id);
      }
    });
    port1.on("close", () => {
      this.closed = true;
      for (const resolve of this.requests.values()) resolve();
      this.requests.clear();
      pressure(false);
    });
    this.pause = () => pressure(true);
  }
  private readonly pause: () => void;
  private saving: Promise<void> | undefined;
  private send(message: Request) {
    this.port.postMessage(message);
  }
  setSaving(enabled: boolean) {
    if (enabled === this.enabled) return;
    this.enabled = enabled;
    this.generation++;
    this.dirty = false;
    clearTimeout(this.timer);
    this.timer = undefined;
    // A later opt-in must not persist anything printed while recording was off.
    if (enabled) this.send({ op: "reset" });
  }
  private changed() {
    if (!this.enabled) return;
    this.dirty = true;
    if (!this.timer && !this.discarded)
      this.timer = setTimeout(() => {
        this.timer = undefined;
        this.saving = this.flush();
      }, 10000).unref();
  }
  get bytes() {
    return this.offset;
  }
  directory(path: string) {
    this.send({ op: "cwd", path });
    this.changed();
  }
  resize(cols: number, rows: number) {
    this.send({ op: "resize", cols, rows });
    this.changed();
  }
  write(chunk: Uint8Array) {
    if (this.closed) return;
    this.offset += chunk.byteLength;
    this.outstanding += chunk.byteLength;
    if (this.outstanding >= 2 * 1024 * 1024) this.pause();
    this.send({ op: "data", chunk: Uint8Array.from(chunk) });
    this.changed();
  }
  snapshot(live: boolean) {
    return new Promise<Saved & { offset: number }>((resolve, reject) => {
      if (this.closed) return reject(Error("history_closed"));
      const id = ++this.seq;
      this.requests.set(id, (screen) =>
        screen ? resolve(screen) : reject(Error("history_unavailable")),
      );
      this.send({ op: "snapshot", live, id });
    });
  }
  private async flush() {
    const generation = this.generation;
    if (!this.dirty || this.discarded) return;
    this.dirty = false;
    try {
      const value = await this.snapshot(false);
      if (!this.discarded && generation === this.generation && this.enabled) this.persist(value);
    } catch {
      this.dirty = true;
    }
  }
  discard() {
    this.discarded = true;
  }
  async finish() {
    clearTimeout(this.timer);
    await this.saving;
    await this.flush();
    this.port.close();
  }
}
