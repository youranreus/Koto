import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { AttachmentVault } from "./attachments.ts";
import {
  type History,
  historySchema,
  type LocalRecord,
  type LocalStorage,
  localRecordSchema,
  sessionDirectorySchema,
} from "./record.ts";
import { terminalRecoverySchema } from "./terminals.ts";

// Each machine has its own private directory. Only disposable transcripts
// share this budget. Drafts, attachments and outstanding receipts are separate.
async function pruneHistory(directory: string, maxBytes: number) {
  const entries = [];
  for (const name of await readdir(directory)) {
    if (!/^timeline-[a-f0-9]{64}\.json$/.test(name)) continue;
    const path = join(directory, name);
    const stat = await lstat(path);
    if (stat.isFile() && stat.nlink === 1 && stat.uid === process.getuid?.())
      entries.push({ path, stat });
  }
  entries.sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs);
  let bytes = 0;
  let retained = 0;
  for (const { path, stat } of entries) {
    if (retained < 64 && bytes + stat.size <= maxBytes) {
      retained++;
      bytes += stat.size;
      continue;
    }
    // An atomic save may have replaced this file during the scan.
    if (lstatSync(path, { throwIfNoEntry: false })?.ino === stat.ino) rmSync(path, { force: true });
  }
}

/** Main supplies a dedicated subdirectory of the new desktop profile. */
export class PrivateJsonFile<T> {
  private readonly directory: string;
  private readonly file: string;
  private readonly parse: (value: unknown) => T;
  constructor(directory: string, name: string, parse: (value: unknown) => T) {
    if (!/^[a-z0-9-]+\.json$/.test(name)) throw Error("invalid_file_name");
    this.parse = parse;
    if (!isAbsolute(directory)) throw new Error("invalid_local_directory");
    this.directory = directory;
    this.file = join(directory, name);
  }
  private check() {
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    const directory = lstatSync(this.directory);
    const file = lstatSync(this.file, { throwIfNoEntry: false });
    const uid = process.getuid?.();
    if (
      !directory.isDirectory() ||
      directory.uid !== uid ||
      (directory.mode & 0o077) !== 0 ||
      (file &&
        (!file.isFile() || file.uid !== uid || file.nlink !== 1 || (file.mode & 0o077) !== 0))
    )
      throw new Error("unsafe_local_state");
    return file !== undefined;
  }
  load() {
    if (!this.check()) return undefined;
    const fd = openSync(this.file, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      return this.parse(JSON.parse(readFileSync(fd, "utf8")));
    } finally {
      closeSync(fd);
    }
  }
  save(record: T) {
    const json = JSON.stringify(this.parse(record));
    this.check();
    const staging = join(this.directory, `${randomUUID()}.tmp`);
    const fd = openSync(staging, "wx", 0o600);
    try {
      try {
        writeFileSync(fd, json);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      renameSync(staging, this.file);
      const directory = openSync(this.directory, "r");
      try {
        fsyncSync(directory);
      } finally {
        closeSync(directory);
      }
    } finally {
      rmSync(staging, { force: true });
    }
  }
}

export class FileLocalStorage extends PrivateJsonFile<LocalRecord> implements LocalStorage {
  readonly terminals: NonNullable<LocalStorage["terminals"]>;
  readonly attachments: AttachmentVault;
  readonly directoryCache: NonNullable<LocalStorage["directoryCache"]>;
  readonly history: NonNullable<LocalStorage["history"]>;
  override save(record: LocalRecord) {
    super.save({ ...record, timelineVersion: 2 });
  }
  constructor(directory: string, { historyBytes = 128 * 1024 * 1024 } = {}) {
    super(directory, "local.json", (value) => {
      const record = localRecordSchema.parse(value);
      if (record.timelineVersion === 2) return record;
      // Preserve project selection and unsent composer drafts, never replay a
      // pending action or a cursor pointing into the retired session generation.
      const { version, project, directory, drafts } = record;
      return {
        version,
        project,
        directory,
        drafts,
        epochId: "retired",
        failed: record.failed?.sessionId ? undefined : record.failed,
        inactive: record.inactive?.flatMap(({ project, failed }) =>
          failed && !failed.sessionId ? [{ project, epochId: "retired", failed }] : [],
        ),
        otherFailures: record.otherFailures?.filter(({ failed }) => !failed.sessionId),
      };
    });
    this.terminals = new PrivateJsonFile(directory, "terminals.json", (value) =>
      terminalRecoverySchema.parse(value),
    );
    this.directoryCache = new PrivateJsonFile(directory, "session-directory-v2.json", (value) =>
      sessionDirectorySchema.parse(value),
    );
    this.attachments = new AttachmentVault(directory);
    const parse = (value: unknown) => historySchema.parse(value);

    const file = (sessionId: string) => {
      const id = createHash("sha256").update(sessionId).digest("hex");
      return new PrivateJsonFile(directory, `timeline-${id}.json`, parse);
    };
    let scheduled = false;
    this.history = {
      load: (sessionId) => file(sessionId).load(),
      save: (history: History) => {
        file(history.session.sessionId).save(history);
        if (scheduled) return;
        scheduled = true;
        setTimeout(() => {
          scheduled = false;
          void pruneHistory(directory, historyBytes).catch(() => {});
        }, 500).unref();
      },
    };
  }
}
