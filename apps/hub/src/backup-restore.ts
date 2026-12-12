import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  chmodSync,
  closeSync,
  cpSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createTarZstBuffer, parseTarZstBuffer, type TarEntryInput } from "./archive-tar-zst.ts";
import { resolveHubConfig } from "./config.ts";
import { HubStore } from "./store.ts";
import {
  HUB_WRITER_LOCK_FILENAME,
  HubWriterLock,
  resolveHubWriterLockPath,
} from "./writer-lock.ts";

export const HUB_BACKUP_FORMAT = "koto-hub-backup" as const;
export const HUB_BACKUP_SCHEMA_VERSION = 1 as const;

const SQLITE_MAGIC_HEADER = Buffer.from("SQLite format 3\0", "ascii");
const WORK_DIR_PREFIX = ".koto-work-";

function isWorkDirName(name: string): boolean {
  return name.startsWith(WORK_DIR_PREFIX);
}

/**
 * Recursively restores owner write/traverse permissions (without following symlinks) before
 * removing a directory tree so read-only bundled assets copied into `/data/hermes` (e.g. mode
 * 0555/0444) never fail cleanup with EACCES under non-root UID 10001.
 */
function ensureOwnerWritableTree(targetPath: string): void {
  let stats: ReturnType<typeof lstatSync>;
  try {
    stats = lstatSync(targetPath);
  } catch {
    return;
  }
  if (stats.isSymbolicLink()) {
    return;
  }
  if (stats.isDirectory()) {
    try {
      chmodSync(targetPath, 0o700);
    } catch {
      // ignore and continue descending
    }
    let entries: string[];
    try {
      entries = readdirSync(targetPath);
    } catch {
      return;
    }
    for (const entry of entries) {
      ensureOwnerWritableTree(join(targetPath, entry));
    }
  } else if (stats.isFile()) {
    try {
      chmodSync(targetPath, (stats.mode & 0o700) | 0o600);
    } catch {
      // ignore
    }
  }
}

function removeTreeForceWritable(targetPath: string): void {
  if (!existsSync(targetPath)) {
    return;
  }
  ensureOwnerWritableTree(targetPath);
  rmSync(targetPath, { recursive: true, force: true });
}

/**
 * Creates a mode-0700 work directory on the SAME filesystem as `dataDir` (preferring a sibling
 * directory in `dirname(dataDir)`, e.g. `/data/.koto-work-*`, and falling back inside `dataDir`
 * if the parent directory is not writable). This keeps staging & rollback off `/tmp` tmpfs so
 * `renameSync` swaps `/data/hub` and `/data/hermes` atomically without EXDEV or 256m tmpfs ENOSPC.
 */
function createSameFsWorkDir(dataDir: string, purpose: string): string {
  const resolvedDataDir = resolve(dataDir);
  const parentDir = dirname(resolvedDataDir);
  const prefix = `${WORK_DIR_PREFIX}${purpose}-`;

  if (parentDir !== resolvedDataDir && existsSync(parentDir)) {
    try {
      const dir = mkdtempSync(join(parentDir, prefix));
      chmodSync(dir, 0o700);
      return dir;
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code !== "EACCES" && code !== "EPERM" && code !== "EROFS") {
        throw err;
      }
    }
  }

  mkdirSync(resolvedDataDir, { recursive: true, mode: 0o700 });
  const dir = mkdtempSync(join(resolvedDataDir, prefix));
  chmodSync(dir, 0o700);
  return dir;
}

const EXCLUDED_DIR_NAMES = new Set([
  "cache",
  "caches",
  "tmp",
  ".tmp",
  "__pycache__",
  ".pytest_cache",
  "logs",
  "run",
  "sockets",
  ".venv",
  "venv",
]);

const EXCLUDED_EXACT_FILENAMES = new Set([
  HUB_WRITER_LOCK_FILENAME,
  `${HUB_WRITER_LOCK_FILENAME}-wal`,
  `${HUB_WRITER_LOCK_FILENAME}-shm`,
  `${HUB_WRITER_LOCK_FILENAME}-journal`,
  "gateway.sock",
  "gateway.sock.path",
  "gateway.pid",
  ".DS_Store",
]);

const SENSITIVE_FILENAMES = new Set([
  ".env",
  "config.yaml",
  "SOUL.md",
  ".koto-seed-state.json",
  "hub.db",
]);

export interface HubBackupManifestFile {
  readonly path: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly mode: number;
  readonly kind: "sqlite" | "file";
}

export interface HubBackupManifest {
  readonly format: typeof HUB_BACKUP_FORMAT;
  readonly schemaVersion: typeof HUB_BACKUP_SCHEMA_VERSION;
  readonly createdAt: string;
  readonly hubId: string;
  readonly epochId: string;
  readonly hubSeq: number;
  readonly hubDbSchemaVersion: number;
  readonly includesAttachments: boolean;
  readonly sqliteDatabases: readonly string[];
  readonly files: readonly HubBackupManifestFile[];
}

export interface HubBackupOptions {
  readonly dataDir?: string;
  readonly dbPath?: string;
  readonly hermesHome?: string;
  readonly outputPath?: string;
  readonly includeAttachments?: boolean;
  readonly env?: NodeJS.ProcessEnv;
  readonly now?: () => number;
}

export interface HubBackupResult {
  readonly outputPath: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly createdAt: string;
  readonly hubId: string;
  readonly epochId: string;
  readonly hubSeq: number;
  readonly includesAttachments: boolean;
  readonly fileCount: number;
  readonly sqliteDatabases: readonly string[];
}

export interface HubRestoreOptions {
  readonly archivePath: string;
  readonly dataDir?: string;
  readonly dbPath?: string;
  readonly hermesHome?: string;
  readonly force?: boolean;
  readonly env?: NodeJS.ProcessEnv;
  readonly now?: () => number;
}

export interface HubRestoreResult {
  readonly archivePath: string;
  readonly dataDir: string;
  readonly dbPath: string;
  readonly hermesHome: string;
  readonly hubId: string;
  readonly previousEpochId: string;
  readonly newEpochId: string;
  readonly backupCreatedAt: string;
  readonly includesAttachments: boolean;
  readonly restoredFileCount: number;
  readonly restoredSqliteDatabases: readonly string[];
}

function sha256HexBuffer(buf: Uint8Array): string {
  return createHash("sha256").update(buf).digest("hex");
}

function fsyncDirectory(dirPath: string): void {
  let fd: number | null = null;
  try {
    fd = openSync(dirPath, "r");
    fsyncSync(fd);
  } catch {
    // Best-effort on filesystems without directory fsync support
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
}

function atomicWriteBinaryFile(filePath: string, data: Buffer, mode: number): void {
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmpPath = `${filePath}.tmp.${process.pid}.${randomBytes(6).toString("hex")}`;
  let fd: number | null = null;
  let renamed = false;
  try {
    fd = openSync(tmpPath, "wx", mode);
    let offset = 0;
    while (offset < data.byteLength) {
      offset += writeSync(fd, data, offset, data.byteLength - offset);
    }
    fsyncSync(fd);
    closeSync(fd);
    fd = null;
    try {
      chmodSync(tmpPath, mode);
    } catch {
      // ignore
    }
    renameSync(tmpPath, filePath);
    renamed = true;
    fsyncDirectory(dir);
  } catch (err) {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // ignore
      }
    }
    if (!renamed) {
      try {
        unlinkSync(tmpPath);
      } catch {
        // ignore
      }
    }
    throw err;
  }
}

function movePath(src: string, dest: string): void {
  try {
    renameSync(src, dest);
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code === "EACCES" || code === "EPERM") {
      // Moving a read-only directory across parents requires owner write permission to update `..`.
      ensureOwnerWritableTree(src);
      renameSync(src, dest);
      return;
    }
    if (code !== "EXDEV") {
      throw err;
    }
    cpSync(src, dest, { recursive: true, force: true });
    removeTreeForceWritable(src);
  }
}

function isExcludedTransientFilename(filename: string): boolean {
  if (EXCLUDED_EXACT_FILENAMES.has(filename)) {
    return true;
  }
  if (
    filename.endsWith("-wal") ||
    filename.endsWith("-shm") ||
    filename.endsWith("-journal") ||
    filename.endsWith(".pyc") ||
    filename.endsWith(".pyo") ||
    filename.endsWith(".lock") ||
    filename.endsWith(".tar.zst") ||
    filename.includes(".tmp.") ||
    /\.pre-v[^/]+\.bak$/.test(filename)
  ) {
    return true;
  }
  return false;
}

function hasSqliteMagicHeader(filePath: string): boolean {
  let fd: number | null = null;
  try {
    fd = openSync(filePath, "r");
    const header = Buffer.alloc(SQLITE_MAGIC_HEADER.byteLength);
    const bytesRead = readSync(fd, header, 0, header.byteLength, 0);
    return bytesRead === header.byteLength && header.equals(SQLITE_MAGIC_HEADER);
  } catch {
    return false;
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
}

function isSensitiveRestoredFile(relPath: string, kind: "sqlite" | "file"): boolean {
  if (kind === "sqlite") {
    return true;
  }
  const base = basename(relPath);
  if (SENSITIVE_FILENAMES.has(base)) {
    return true;
  }
  return base.endsWith(".db") || base.endsWith(".sqlite") || base.endsWith(".sqlite3");
}

function verifySqliteIntegrity(dbPath: string): void {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const row = db.prepare("PRAGMA integrity_check").get() as
      | { integrity_check: string }
      | undefined;
    if (row?.integrity_check !== "ok") {
      throw new Error(
        `SQLite integrity_check failed for "${dbPath}": ${row?.integrity_check ?? "unknown"}`,
      );
    }
  } finally {
    db.close();
  }
}

/**
 * Exports a live SQLite database (including active WAL writers) into a clean,
 * standalone transactionally-consistent snapshot using `VACUUM INTO`.
 */
function exportSqliteHotSnapshot(sourceDbPath: string, destDbPath: string): void {
  mkdirSync(dirname(destDbPath), { recursive: true, mode: 0o700 });
  const escapedDest = destDbPath.replaceAll("'", "''");
  const sql = `VACUUM INTO '${escapedDest}';`;

  let db: DatabaseSync | null = null;
  try {
    try {
      db = new DatabaseSync(sourceDbPath, { readOnly: true });
      db.exec("PRAGMA busy_timeout = 5000;");
      db.exec(sql);
    } catch (readOnlyErr) {
      if (db !== null) {
        try {
          db.close();
        } catch {
          // ignore
        }
        db = null;
      }
      // Fallback for WAL databases without an existing -shm index: open with query_only=ON.
      const msg = readOnlyErr instanceof Error ? readOnlyErr.message.toLowerCase() : "";
      if (
        !msg.includes("readonly") &&
        !msg.includes("unable to open") &&
        !msg.includes("cantopen")
      ) {
        throw readOnlyErr;
      }
      if (existsSync(destDbPath)) {
        rmSync(destDbPath, { force: true });
      }
      db = new DatabaseSync(sourceDbPath);
      db.exec("PRAGMA busy_timeout = 5000;");
      db.exec("PRAGMA query_only = ON;");
      db.exec(sql);
    }
  } finally {
    if (db !== null) {
      try {
        db.close();
      } catch {
        // ignore
      }
    }
  }

  verifySqliteIntegrity(destDbPath);
}

function readHubSnapshotMetadata(snapshotDbPath: string): {
  readonly hubId: string;
  readonly epochId: string;
  readonly hubSeq: number;
  readonly schemaVersion: number;
} {
  const db = new DatabaseSync(snapshotDbPath, { readOnly: true });
  try {
    const hubIdRow = db.prepare("SELECT value FROM hub_meta WHERE key = 'hub_id'").get() as
      | { value: string }
      | undefined;
    const epochIdRow = db.prepare("SELECT value FROM hub_meta WHERE key = 'epoch_id'").get() as
      | { value: string }
      | undefined;
    const seqRow = db.prepare("SELECT value FROM hub_meta WHERE key = 'latest_hub_seq'").get() as
      | { value: string }
      | undefined;
    const versionRow = db.prepare("PRAGMA user_version").get() as
      | { user_version: number }
      | undefined;

    const hubId = hubIdRow?.value?.trim() ?? "";
    const epochId = epochIdRow?.value?.trim() ?? "";
    if (hubId.length === 0 || epochId.length === 0) {
      throw new Error(`Hub database "${snapshotDbPath}" is missing hub_id or epoch_id metadata`);
    }
    const parsedSeq = seqRow !== undefined ? Number.parseInt(seqRow.value, 10) : 0;
    return {
      hubId,
      epochId,
      hubSeq: Number.isInteger(parsedSeq) && parsedSeq >= 0 ? parsedSeq : 0,
      schemaVersion: versionRow?.user_version ?? 0,
    };
  } finally {
    db.close();
  }
}

interface CollectedBackupFile {
  readonly archivePath: string;
  readonly content: Buffer;
  readonly mode: number;
  readonly mtimeMs: number;
  readonly kind: "sqlite" | "file";
}

function walkAndCollectFiles(options: {
  readonly rootDir: string;
  readonly archivePrefix: "hub" | "hermes";
  readonly stagingDir: string;
  readonly excludeTopLevelDirs?: ReadonlySet<string>;
  readonly skipAbsolutePaths?: ReadonlySet<string>;
}): CollectedBackupFile[] {
  const results: CollectedBackupFile[] = [];
  if (!existsSync(options.rootDir)) {
    return results;
  }

  const visit = (currentDir: string, depth: number): void => {
    const entries = readdirSync(currentDir).sort();
    for (const name of entries) {
      const fullPath = join(currentDir, name);
      if (options.skipAbsolutePaths?.has(resolve(fullPath))) {
        continue;
      }

      let st: ReturnType<typeof lstatSync>;
      try {
        st = lstatSync(fullPath);
      } catch {
        continue;
      }

      // Skip symlinks, sockets, FIFOs, and special device files.
      if (st.isSymbolicLink()) {
        continue;
      }
      if (st.isDirectory()) {
        if (EXCLUDED_DIR_NAMES.has(name) || isWorkDirName(name)) {
          continue;
        }
        if (depth === 0 && options.excludeTopLevelDirs?.has(name)) {
          continue;
        }
        visit(fullPath, depth + 1);
        continue;
      }
      if (!st.isFile()) {
        continue;
      }
      if (isExcludedTransientFilename(name) || isWorkDirName(name)) {
        continue;
      }

      const relFromRoot = relative(options.rootDir, fullPath).split("\\").join("/");
      const archivePath = `${options.archivePrefix}/${relFromRoot}`;
      const isSqlite = hasSqliteMagicHeader(fullPath);

      if (isSqlite) {
        const stagedDbPath = join(
          options.stagingDir,
          "sqlite",
          `${results.length}-${basename(fullPath)}`,
        );
        exportSqliteHotSnapshot(fullPath, stagedDbPath);
        const content = readFileSync(stagedDbPath);
        results.push({
          archivePath,
          content,
          mode: st.mode & 0o777 || 0o600,
          mtimeMs: st.mtimeMs,
          kind: "sqlite",
        });
      } else {
        const content = readFileSync(fullPath);
        results.push({
          archivePath,
          content,
          mode: st.mode & 0o777 || 0o600,
          mtimeMs: st.mtimeMs,
          kind: "file",
        });
      }
    }
  };

  visit(options.rootDir, 0);
  return results;
}

function defaultBackupFilename(nowMs: number): string {
  const iso = new Date(nowMs)
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d+Z$/, "Z");
  return `koto-hub-backup-${iso}.tar.zst`;
}

/**
 * Performs an online, hot-safe backup of Hub (`/data/hub`) and Hermes (`HERMES_HOME`)
 * into a standard `.tar.zst` archive with a SHA-256 manifest.
 */
export function runHubBackup(options: HubBackupOptions = {}): HubBackupResult {
  const nowMs = options.now?.() ?? Date.now();
  const resolved = resolveHubConfig(
    {
      ...(options.dataDir !== undefined ? { dataDir: options.dataDir } : {}),
      ...(options.dbPath !== undefined ? { dbPath: options.dbPath } : {}),
      ...(options.hermesHome !== undefined ? { hermesHome: options.hermesHome } : {}),
    },
    options.env ?? process.env,
  );

  const includeAttachments = options.includeAttachments ?? false;
  const outputPath = resolve(options.outputPath ?? defaultBackupFilename(nowMs));

  if (!existsSync(resolved.dbPath)) {
    throw new Error(`Hub SQLite database not found at "${resolved.dbPath}"`);
  }

  const stagingDir = createSameFsWorkDir(resolved.dataDir, "backup");
  try {
    // 1. Hot-export hub.db via VACUUM INTO and inspect transactional metadata from the snapshot.
    const stagedHubDb = join(stagingDir, "hub.db");
    exportSqliteHotSnapshot(resolved.dbPath, stagedHubDb);
    const hubMeta = readHubSnapshotMetadata(stagedHubDb);
    const hubDbStat = lstatSync(resolved.dbPath);
    const hubDbContent = readFileSync(stagedHubDb);

    const collected: CollectedBackupFile[] = [
      {
        archivePath: "hub/hub.db",
        content: hubDbContent,
        mode: 0o600,
        mtimeMs: hubDbStat.mtimeMs,
        kind: "sqlite",
      },
    ];

    // 2. Collect non-DB Hub files (audit/, config, and optionally attachments/).
    const resolvedDbAbs = resolve(resolved.dbPath);
    const skipHubAbs = new Set<string>([
      resolvedDbAbs,
      `${resolvedDbAbs}-wal`,
      `${resolvedDbAbs}-shm`,
      `${resolvedDbAbs}-journal`,
      resolve(resolveHubWriterLockPath(resolved.dbPath)),
    ]);
    const excludeHubTopDirs = includeAttachments ? undefined : new Set(["attachments"]);

    collected.push(
      ...walkAndCollectFiles({
        rootDir: resolved.dataDir,
        archivePrefix: "hub",
        stagingDir,
        ...(excludeHubTopDirs !== undefined ? { excludeTopLevelDirs: excludeHubTopDirs } : {}),
        skipAbsolutePaths: skipHubAbs,
      }),
    );

    // 3. Collect all Hermes files (hot-exporting every SQLite DB under HERMES_HOME via VACUUM INTO).
    collected.push(
      ...walkAndCollectFiles({
        rootDir: resolved.hermesHome,
        archivePrefix: "hermes",
        stagingDir,
      }),
    );

    collected.sort((a, b) => a.archivePath.localeCompare(b.archivePath));

    const manifestFiles: HubBackupManifestFile[] = collected.map((item) => ({
      path: item.archivePath,
      sizeBytes: item.content.byteLength,
      sha256: sha256HexBuffer(item.content),
      mode: item.mode,
      kind: item.kind,
    }));

    const sqliteDatabases = manifestFiles.filter((f) => f.kind === "sqlite").map((f) => f.path);

    const createdAt = new Date(nowMs).toISOString();
    const manifest: HubBackupManifest = {
      format: HUB_BACKUP_FORMAT,
      schemaVersion: HUB_BACKUP_SCHEMA_VERSION,
      createdAt,
      hubId: hubMeta.hubId,
      epochId: hubMeta.epochId,
      hubSeq: hubMeta.hubSeq,
      hubDbSchemaVersion: hubMeta.schemaVersion,
      includesAttachments: includeAttachments,
      sqliteDatabases,
      files: manifestFiles,
    };

    const manifestBuf = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, "utf8");
    const tarEntries: TarEntryInput[] = [
      {
        path: "manifest.json",
        content: manifestBuf,
        mode: 0o644,
        mtimeMs: nowMs,
      },
      ...collected.map((item) => ({
        path: item.archivePath,
        content: item.content,
        mode: item.mode,
        mtimeMs: item.mtimeMs,
      })),
    ];

    const archiveBuffer = createTarZstBuffer(tarEntries);
    atomicWriteBinaryFile(outputPath, archiveBuffer, 0o600);

    return {
      outputPath,
      sizeBytes: archiveBuffer.byteLength,
      sha256: sha256HexBuffer(archiveBuffer),
      createdAt,
      hubId: hubMeta.hubId,
      epochId: hubMeta.epochId,
      hubSeq: hubMeta.hubSeq,
      includesAttachments: includeAttachments,
      fileCount: manifestFiles.length,
      sqliteDatabases,
    };
  } finally {
    removeTreeForceWritable(stagingDir);
  }
}

function parseAndValidateManifest(raw: Buffer): HubBackupManifest {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.toString("utf8"));
  } catch (err) {
    throw new Error(
      `Backup manifest.json is not valid JSON: ${err instanceof Error ? err.message : String(err)}`,
      { cause: err },
    );
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("Backup manifest.json must be a JSON object");
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.format !== HUB_BACKUP_FORMAT) {
    throw new Error(`Unsupported backup format "${String(obj.format ?? "")}"`);
  }
  if (obj.schemaVersion !== HUB_BACKUP_SCHEMA_VERSION) {
    throw new Error(`Unsupported backup schemaVersion "${String(obj.schemaVersion ?? "")}"`);
  }
  if (typeof obj.hubId !== "string" || obj.hubId.trim().length === 0) {
    throw new Error("Backup manifest.json missing hubId");
  }
  if (typeof obj.epochId !== "string" || obj.epochId.trim().length === 0) {
    throw new Error("Backup manifest.json missing epochId");
  }
  if (typeof obj.createdAt !== "string" || obj.createdAt.trim().length === 0) {
    throw new Error("Backup manifest.json missing createdAt");
  }
  if (typeof obj.includesAttachments !== "boolean") {
    throw new Error("Backup manifest.json missing boolean includesAttachments");
  }
  if (!Array.isArray(obj.files)) {
    throw new Error("Backup manifest.json missing files array");
  }

  const files: HubBackupManifestFile[] = [];
  const seenPaths = new Set<string>();
  for (const item of obj.files) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      throw new Error("Backup manifest.json contains invalid file descriptor");
    }
    const f = item as Record<string, unknown>;
    if (
      typeof f.path !== "string" ||
      typeof f.sizeBytes !== "number" ||
      !Number.isInteger(f.sizeBytes) ||
      f.sizeBytes < 0 ||
      typeof f.sha256 !== "string" ||
      !/^[0-9a-f]{64}$/.test(f.sha256) ||
      typeof f.mode !== "number" ||
      (f.kind !== "sqlite" && f.kind !== "file")
    ) {
      throw new Error(`Invalid manifest entry for "${String(f.path ?? "")}"`);
    }
    if (f.path.includes("\\") || f.path.includes("\0")) {
      throw new Error(`Backup manifest.json contains invalid path characters in "${f.path}"`);
    }
    if (!f.path.startsWith("hub/") && !f.path.startsWith("hermes/")) {
      throw new Error(`Archive file "${f.path}" is outside allowed hub/ and hermes/ namespaces`);
    }
    const segments = f.path.split("/");
    if (segments.length < 2 || segments.some((seg) => seg === "" || seg === "." || seg === "..")) {
      throw new Error(`Backup manifest.json contains unsafe path "${f.path}"`);
    }
    if (segments.some((seg) => isWorkDirName(seg))) {
      throw new Error(`Backup manifest.json contains reserved work directory path "${f.path}"`);
    }
    const fileName = segments[segments.length - 1] ?? "";
    if (
      fileName === HUB_WRITER_LOCK_FILENAME ||
      fileName.startsWith(`${HUB_WRITER_LOCK_FILENAME}-`)
    ) {
      throw new Error(`Backup manifest.json contains reserved writer lock path "${f.path}"`);
    }
    if (
      !obj.includesAttachments &&
      (f.path === "hub/attachments" || f.path.startsWith("hub/attachments/"))
    ) {
      throw new Error(
        `Backup manifest.json declares attachment entry "${f.path}" while includesAttachments is false`,
      );
    }
    if (seenPaths.has(f.path)) {
      throw new Error(`Backup manifest.json contains duplicate file path "${f.path}"`);
    }
    seenPaths.add(f.path);
    files.push({
      path: f.path,
      sizeBytes: f.sizeBytes,
      sha256: f.sha256,
      mode: f.mode & 0o777,
      kind: f.kind,
    });
  }

  return {
    format: HUB_BACKUP_FORMAT,
    schemaVersion: HUB_BACKUP_SCHEMA_VERSION,
    createdAt: obj.createdAt,
    hubId: obj.hubId,
    epochId: obj.epochId,
    hubSeq: typeof obj.hubSeq === "number" ? obj.hubSeq : 0,
    hubDbSchemaVersion: typeof obj.hubDbSchemaVersion === "number" ? obj.hubDbSchemaVersion : 0,
    includesAttachments: obj.includesAttachments,
    sqliteDatabases: Array.isArray(obj.sqliteDatabases)
      ? obj.sqliteDatabases.filter((x): x is string => typeof x === "string")
      : files.filter((f) => f.kind === "sqlite").map((f) => f.path),
    files,
  };
}

function readExistingHubIdIfPresent(dbPath: string): string | null {
  if (!existsSync(dbPath)) {
    return null;
  }
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const row = db.prepare("SELECT value FROM hub_meta WHERE key = 'hub_id'").get() as
      | { value: string }
      | undefined;
    return row?.value?.trim() || null;
  } catch {
    return null;
  } finally {
    if (db !== null) {
      try {
        db.close();
      } catch {
        // ignore
      }
    }
  }
}

function rotateStagedHubEpoch(stagedHubDbPath: string): {
  readonly hubId: string;
  readonly previousEpochId: string;
  readonly newEpochId: string;
} {
  const store = new HubStore({ dbPath: stagedHubDbPath });
  let hubId: string;
  let previousEpochId: string;
  let newEpochId: string;
  try {
    hubId = store.getHubId();
    previousEpochId = store.getEpochId();
    newEpochId = randomUUID();
    while (newEpochId === previousEpochId) {
      newEpochId = randomUUID();
    }
    store.rotateEpoch(newEpochId);
  } finally {
    store.close();
  }

  // Checkpoint & remove WAL/SHM sidecars in staging so the restored hub.db is clean & standalone.
  const cleanupDb = new DatabaseSync(stagedHubDbPath);
  try {
    cleanupDb.exec("PRAGMA wal_checkpoint(TRUNCATE);");
  } finally {
    cleanupDb.close();
  }
  for (const suffix of ["-wal", "-shm", "-journal"]) {
    rmSync(`${stagedHubDbPath}${suffix}`, { force: true });
  }
  // Remove any pre-migration backup created by HubStore if the archive held an older schema DB.
  const stagedDir = dirname(stagedHubDbPath);
  const dbName = basename(stagedHubDbPath);
  for (const entryName of readdirSync(stagedDir)) {
    if (entryName.startsWith(`${dbName}.pre-v`) && entryName.endsWith(".bak")) {
      rmSync(join(stagedDir, entryName), { force: true });
    }
  }
  chmodSync(stagedHubDbPath, 0o600);

  return { hubId, previousEpochId, newEpochId };
}

function writeStagedFile(destPath: string, content: Buffer, mode: number): void {
  const parent = dirname(destPath);
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  atomicWriteBinaryFile(destPath, content, mode);
}

interface SwapJournalEntry {
  readonly livePath: string;
  readonly backupPath: string | null;
}

function rollbackSwapJournal(journal: readonly SwapJournalEntry[]): void {
  for (let i = journal.length - 1; i >= 0; i -= 1) {
    const entry = journal[i];
    if (entry === undefined) {
      continue;
    }
    try {
      removeTreeForceWritable(entry.livePath);
    } catch {
      // ignore
    }
    if (entry.backupPath !== null && existsSync(entry.backupPath)) {
      try {
        mkdirSync(dirname(entry.livePath), { recursive: true, mode: 0o700 });
        movePath(entry.backupPath, entry.livePath);
      } catch {
        // best-effort rollback
      }
    }
  }
}

/**
 * Restores a verified `.tar.zst` Hub backup offline (refusing if a live Hub holds the writer lock),
 * validates every SHA-256 digest and SQLite database BEFORE mutating `/data`, atomically swaps
 * `/data/hub` and `/data/hermes` with rollback on error, and **forcibly rotates `epochId`** to a
 * brand-new UUID so rollback never causes `hubSeq` cursor regression or sync split-brain (ADR-0009).
 */
export function runHubRestore(options: HubRestoreOptions): HubRestoreResult {
  const archivePath = resolve(options.archivePath);
  if (!existsSync(archivePath)) {
    throw new Error(`Backup archive not found at "${archivePath}"`);
  }

  const resolved = resolveHubConfig(
    {
      ...(options.dataDir !== undefined ? { dataDir: options.dataDir } : {}),
      ...(options.dbPath !== undefined ? { dbPath: options.dbPath } : {}),
      ...(options.hermesHome !== undefined ? { hermesHome: options.hermesHome } : {}),
    },
    options.env ?? process.env,
  );

  // 1. Offline / quiesced guard: acquire exclusive writer lock BEFORE touching anything.
  const writerLock = HubWriterLock.acquire(
    resolveHubWriterLockPath(resolved.dbPath),
    "koto-hub-restore",
  );

  let stagingDir: string | null = null;
  let rollbackDir: string | null = null;
  try {
    stagingDir = createSameFsWorkDir(resolved.dataDir, "restore-stage");
    rollbackDir = createSameFsWorkDir(resolved.dataDir, "restore-rollback");

    // 2. Decompress, validate tar safety, and verify manifest + EVERY file SHA-256 BEFORE mutation.
    const rawArchive = readFileSync(archivePath);
    const entries = parseTarZstBuffer(rawArchive);
    const entryMap = new Map(entries.map((entry) => [entry.path, entry]));

    const manifestEntry = entryMap.get("manifest.json");
    if (manifestEntry === undefined) {
      throw new Error("Backup archive is missing manifest.json");
    }
    const manifest = parseAndValidateManifest(manifestEntry.content);

    const manifestFileMap = new Map(manifest.files.map((f) => [f.path, f]));
    if (!manifestFileMap.has("hub/hub.db")) {
      throw new Error("Backup archive manifest is missing required hub/hub.db entry");
    }

    // Reject missing or unexpected unverified files.
    for (const entry of entries) {
      if (entry.path === "manifest.json") {
        continue;
      }
      if (!manifestFileMap.has(entry.path)) {
        throw new Error(`Archive contains unverified file not listed in manifest: "${entry.path}"`);
      }
    }

    for (const fileMeta of manifest.files) {
      const entry = entryMap.get(fileMeta.path);
      if (entry === undefined) {
        throw new Error(`Archive is missing file declared in manifest: "${fileMeta.path}"`);
      }
      if (entry.content.byteLength !== fileMeta.sizeBytes) {
        throw new Error(
          `Size mismatch for "${fileMeta.path}": expected ${fileMeta.sizeBytes} bytes, got ${entry.content.byteLength}`,
        );
      }
      const actualDigest = sha256HexBuffer(entry.content);
      if (actualDigest !== fileMeta.sha256) {
        throw new Error(
          `SHA-256 digest mismatch for "${fileMeta.path}": expected ${fileMeta.sha256}, got ${actualDigest}`,
        );
      }
    }

    // 3. Cross-Hub safety guard: refuse mismatched hubId unless --force is explicitly passed.
    const existingHubId = readExistingHubIdIfPresent(resolved.dbPath);
    if (existingHubId !== null && existingHubId !== manifest.hubId && options.force !== true) {
      throw new Error(
        `Refusing to restore backup from hubId "${manifest.hubId}" over existing hubId "${existingHubId}"; pass --force to override`,
      );
    }

    // 4. Materialize verified files into staging & validate every SQLite database integrity.
    const stagedHubDir = join(stagingDir, "hub");
    const stagedHermesDir = join(stagingDir, "hermes");
    mkdirSync(stagedHubDir, { recursive: true, mode: 0o700 });
    mkdirSync(stagedHermesDir, { recursive: true, mode: 0o700 });

    const restoredSqliteDatabases: string[] = [];
    let hasHermesFiles = false;

    for (const fileMeta of manifest.files) {
      const entry = entryMap.get(fileMeta.path);
      if (entry === undefined) {
        throw new Error(`Archive is missing file declared in manifest: "${fileMeta.path}"`);
      }
      const isHub = fileMeta.path.startsWith("hub/");
      const relPath = isHub
        ? fileMeta.path.slice("hub/".length)
        : fileMeta.path.slice("hermes/".length);
      if (!isHub) {
        hasHermesFiles = true;
      }

      const stagedTarget = join(isHub ? stagedHubDir : stagedHermesDir, relPath);
      const hardenedMode = isSensitiveRestoredFile(relPath, fileMeta.kind)
        ? 0o600
        : (fileMeta.mode & 0o700) | 0o600;
      writeStagedFile(stagedTarget, entry.content, hardenedMode);

      if (fileMeta.kind === "sqlite") {
        verifySqliteIntegrity(stagedTarget);
        restoredSqliteDatabases.push(fileMeta.path);
      }
    }

    // 5. MANDATORY epochId ROTATION in staging BEFORE swapping live /data (ADR-0009).
    const stagedHubDbPath = join(stagedHubDir, "hub.db");
    const rotation = rotateStagedHubEpoch(stagedHubDbPath);

    // 6. Atomic swap into live /data/hub and /data/hermes with rollback protection.
    mkdirSync(resolved.dataDir, { recursive: true, mode: 0o700 });
    chmodSync(resolved.dataDir, 0o700);
    mkdirSync(dirname(resolved.dbPath), { recursive: true, mode: 0o700 });

    const swapJournal: SwapJournalEntry[] = [];
    let rollbackIdx = 0;
    const stashAndRemove = (livePath: string): void => {
      if (!existsSync(livePath) || rollbackDir === null) {
        return;
      }
      const backupPath = join(rollbackDir, `bak-${rollbackIdx++}`);
      movePath(livePath, backupPath);
      swapJournal.push({ livePath, backupPath });
    };
    const replaceLive = (stagedPath: string, livePath: string): void => {
      let backupPath: string | null = null;
      if (existsSync(livePath) && rollbackDir !== null) {
        backupPath = join(rollbackDir, `bak-${rollbackIdx++}`);
        movePath(livePath, backupPath);
      }
      mkdirSync(dirname(livePath), { recursive: true, mode: 0o700 });
      movePath(stagedPath, livePath);
      swapJournal.push({ livePath, backupPath });
    };

    try {
      // Remove stale SQLite WAL/SHM/journal sidecars on live hub.db before swapping.
      for (const suffix of ["-wal", "-shm", "-journal"]) {
        stashAndRemove(`${resolved.dbPath}${suffix}`);
      }
      // Swap hub.db
      replaceLive(stagedHubDbPath, resolved.dbPath);

      // Swap all other top-level Hub directories/files (preserving .hub-writer.lock.sqlite and
      // preserving existing attachments/ when the backup excluded attachments).
      const liveHubEntries = new Set(readdirSync(resolved.dataDir));
      const stagedHubEntries = new Set(readdirSync(stagedHubDir));
      const dbBase = basename(resolved.dbPath);
      const dbInDataDir = resolve(dirname(resolved.dbPath)) === resolve(resolved.dataDir);

      for (const name of liveHubEntries) {
        if (
          isWorkDirName(name) ||
          name === HUB_WRITER_LOCK_FILENAME ||
          name.startsWith(`${HUB_WRITER_LOCK_FILENAME}-`) ||
          (dbInDataDir && name === dbBase) ||
          (!manifest.includesAttachments && name === "attachments")
        ) {
          continue;
        }
        if (stagedHubEntries.has(name)) {
          replaceLive(join(stagedHubDir, name), join(resolved.dataDir, name));
        } else if (
          name.endsWith("-wal") ||
          name.endsWith("-shm") ||
          name.endsWith("-journal") ||
          name === "audit" ||
          (manifest.includesAttachments && name === "attachments")
        ) {
          stashAndRemove(join(resolved.dataDir, name));
        }
      }
      for (const name of stagedHubEntries) {
        if (name === "hub.db" || liveHubEntries.has(name)) {
          continue;
        }
        replaceLive(join(stagedHubDir, name), join(resolved.dataDir, name));
      }

      // Swap HERMES_HOME if backup contains Hermes files or HERMES_HOME already exists.
      if (hasHermesFiles || existsSync(resolved.hermesHome)) {
        mkdirSync(resolved.hermesHome, { recursive: true, mode: 0o700 });
        chmodSync(resolved.hermesHome, 0o700);

        const liveHermesEntries = new Set(readdirSync(resolved.hermesHome));
        const stagedHermesEntries = new Set(readdirSync(stagedHermesDir));

        for (const name of liveHermesEntries) {
          if (isWorkDirName(name)) {
            continue;
          }
          if (stagedHermesEntries.has(name)) {
            replaceLive(join(stagedHermesDir, name), join(resolved.hermesHome, name));
          } else {
            stashAndRemove(join(resolved.hermesHome, name));
          }
        }
        for (const name of stagedHermesEntries) {
          if (!liveHermesEntries.has(name)) {
            replaceLive(join(stagedHermesDir, name), join(resolved.hermesHome, name));
          }
        }
      }

      // Re-harden top-level directory and DB permissions.
      chmodSync(resolved.dataDir, 0o700);
      chmodSync(resolved.dbPath, 0o600);
      if (existsSync(resolved.hermesHome)) {
        chmodSync(resolved.hermesHome, 0o700);
      }
      fsyncDirectory(resolved.dataDir);
      if (existsSync(resolved.hermesHome)) {
        fsyncDirectory(resolved.hermesHome);
      }
    } catch (swapErr) {
      rollbackSwapJournal(swapJournal);
      throw swapErr;
    }

    return {
      archivePath,
      dataDir: resolved.dataDir,
      dbPath: resolved.dbPath,
      hermesHome: resolved.hermesHome,
      hubId: rotation.hubId,
      previousEpochId: rotation.previousEpochId,
      newEpochId: rotation.newEpochId,
      backupCreatedAt: manifest.createdAt,
      includesAttachments: manifest.includesAttachments,
      restoredFileCount: manifest.files.length,
      restoredSqliteDatabases,
    };
  } finally {
    if (stagingDir !== null) {
      removeTreeForceWritable(stagingDir);
    }
    if (rollbackDir !== null) {
      removeTreeForceWritable(rollbackDir);
    }
    writerLock.release();
  }
}
