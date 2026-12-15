import { randomUUID } from "node:crypto";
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
import { isAbsolute, join } from "node:path";
import { type LocalRecord, type LocalStorage, localRecordSchema } from "./record.ts";

/** Main supplies a dedicated subdirectory of the new desktop profile. */
export class FileLocalStorage implements LocalStorage {
  private readonly directory: string;
  private readonly file: string;
  constructor(directory: string) {
    if (!isAbsolute(directory)) throw new Error("invalid_local_directory");
    this.directory = directory;
    this.file = join(directory, "local.json");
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
      return localRecordSchema.parse(JSON.parse(readFileSync(fd, "utf8")));
    } finally {
      closeSync(fd);
    }
  }
  save(record: LocalRecord) {
    const json = JSON.stringify(localRecordSchema.parse(record));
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
