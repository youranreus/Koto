import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { createTarZstBuffer, parseTarZstBuffer } from "./archive-tar-zst.ts";
import {
  HUB_BACKUP_FORMAT,
  HUB_BACKUP_SCHEMA_VERSION,
  type HubBackupManifest,
  type HubBackupResult,
  type HubRestoreResult,
  runHubBackup,
  runHubRestore,
} from "./backup-restore.ts";
import { runHubCli } from "./cli.ts";
import { HubDaemon } from "./daemon.ts";
import { HubStore } from "./store.ts";

const tempDirs: string[] = [];
const cleanups: Array<() => Promise<void> | void> = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  chmodSync(dir, 0o700);
  tempDirs.push(dir);
  return dir;
}

function createBufferStreams() {
  let out = "";
  let err = "";
  return {
    stdout: {
      write(chunk: string): boolean {
        out += chunk;
        return true;
      },
    },
    stderr: {
      write(chunk: string): boolean {
        err += chunk;
        return true;
      },
    },
    getStdout: () => out,
    getStderr: () => err,
  };
}

function createSampleHermesHome(hermesHome: string): {
  readonly stateDb: DatabaseSync;
  readonly kanbanDb: DatabaseSync;
} {
  mkdirSync(join(hermesHome, "cron"), { recursive: true, mode: 0o700 });
  mkdirSync(join(hermesHome, "memory"), { recursive: true, mode: 0o700 });
  mkdirSync(join(hermesHome, "cache"), { recursive: true, mode: 0o700 });
  mkdirSync(join(hermesHome, "tmp"), { recursive: true, mode: 0o700 });

  writeFileSync(join(hermesHome, "SOUL.md"), "# Mind Soul v1\nFocus on clean code.\n", {
    mode: 0o600,
  });
  writeFileSync(join(hermesHome, "config.yaml"), 'model:\n  default: "claude-sonnet-4"\n', {
    mode: 0o600,
  });
  writeFileSync(join(hermesHome, ".env"), "ANTHROPIC_API_KEY=sk-ant-backup-test-1234\n", {
    mode: 0o600,
  });
  writeFileSync(join(hermesHome, "memory", "notes.md"), "Remember Koto invariants.\n", {
    mode: 0o600,
  });
  writeFileSync(join(hermesHome, "cron", "jobs.json"), '[{"id":"daily-check"}]\n', {
    mode: 0o600,
  });
  // Transient artifacts that must be excluded from backup
  writeFileSync(join(hermesHome, "cache", "ephemeral.bin"), "cache-junk");
  writeFileSync(join(hermesHome, "tmp", "scratch.txt"), "tmp-junk");
  writeFileSync(join(hermesHome, "gateway.sock.path"), "/run/koto/gateway.sock\n");
  writeFileSync(join(hermesHome, "gateway.pid"), "99999\n");

  const stateDb = new DatabaseSync(join(hermesHome, "state.db"));
  stateDb.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE mind_sessions (id TEXT PRIMARY KEY, summary TEXT NOT NULL);
    INSERT INTO mind_sessions VALUES ('ms-1', 'Initial architecture review');
  `);

  const kanbanDb = new DatabaseSync(join(hermesHome, "kanban.db"));
  kanbanDb.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE tasks (id TEXT PRIMARY KEY, title TEXT NOT NULL, status TEXT NOT NULL);
    INSERT INTO tasks VALUES ('task-1', 'Finish M3 DR drill', 'in_progress');
  `);

  // Also test a SQLite database without a .db extension (detected by magic header!)
  const customDb = new DatabaseSync(join(hermesHome, "memory", "custom-index.dat"));
  customDb.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE entries (k TEXT PRIMARY KEY, v TEXT NOT NULL);
    INSERT INTO entries VALUES ('k1', 'v1');
  `);
  customDb.close();

  return { stateDb, kanbanDb };
}

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) {
    try {
      await fn();
    } catch {
      // ignore
    }
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("koto-hub backup & restore (hot VACUUM INTO + SHA-256 manifest + forced epochId rotation)", () => {
  it("performs hot online backup while HubDaemon and Hermes WAL DBs are live, excluding attachments by default and including them with --include-attachments", async () => {
    const root = makeTempDir("koto-hub-hot-backup-");
    const hubDir = join(root, "hub");
    const hermesHome = join(root, "hermes");
    mkdirSync(join(hubDir, "audit"), { recursive: true, mode: 0o700 });
    mkdirSync(join(hubDir, "attachments"), { recursive: true, mode: 0o700 });

    const daemon = new HubDaemon({
      dataDir: hubDir,
      hermesHome,
      host: "127.0.0.1",
      port: 0,
      drainTimeoutMs: 1_000,
    });
    const listen = await daemon.start();
    cleanups.push(() => daemon.shutdown({ drainTimeoutMs: 1_000 }).then(() => undefined));

    // Seed live Hub events, audit log, and an attachment blob
    daemon.publishEvent("hub.status_changed", { note: "pre-backup-event" });
    writeFileSync(
      join(hubDir, "audit", "2026-12-11.jsonl"),
      '{"event":"enroll.issued","role":"client"}\n',
      { mode: 0o600 },
    );
    writeFileSync(
      join(hubDir, "attachments", "att-001.bin"),
      Buffer.from("binary-attachment-data"),
    );

    // Keep Hermes SQLite WAL writers actively open during hot backup!
    const { stateDb, kanbanDb } = createSampleHermesHome(hermesHome);
    cleanups.push(() => {
      stateDb.close();
      kanbanDb.close();
    });

    const defaultArchivePath = join(root, "backup-default.tar.zst");
    const defaultResult = runHubBackup({
      dataDir: hubDir,
      hermesHome,
      outputPath: defaultArchivePath,
      includeAttachments: false,
    });

    expect(defaultResult.outputPath).toBe(defaultArchivePath);
    expect(defaultResult.hubId).toBe(listen.hubId);
    expect(defaultResult.epochId).toBe(listen.epochId);
    expect(defaultResult.hubSeq).toBeGreaterThanOrEqual(1);
    expect(defaultResult.includesAttachments).toBe(false);
    expect(defaultResult.sqliteDatabases).toContain("hub/hub.db");
    expect(defaultResult.sqliteDatabases).toContain("hermes/state.db");
    expect(defaultResult.sqliteDatabases).toContain("hermes/kanban.db");
    expect(defaultResult.sqliteDatabases).toContain("hermes/memory/custom-index.dat");

    // Inspect default archive contents & verify manifest SHA-256 digests
    const defaultEntries = parseTarZstBuffer(readFileSync(defaultArchivePath));
    const entryMap = new Map(defaultEntries.map((e) => [e.path, e]));
    expect(entryMap.has("manifest.json")).toBe(true);
    expect(entryMap.has("hub/hub.db")).toBe(true);
    expect(entryMap.has("hub/audit/2026-12-11.jsonl")).toBe(true);
    expect(entryMap.has("hub/attachments/att-001.bin")).toBe(false);
    expect(entryMap.has("hub/.hub-writer.lock.sqlite")).toBe(false);
    expect(entryMap.has("hermes/state.db")).toBe(true);
    expect(entryMap.has("hermes/kanban.db")).toBe(true);
    expect(entryMap.has("hermes/SOUL.md")).toBe(true);
    expect(entryMap.has("hermes/.env")).toBe(true);
    expect(entryMap.has("hermes/config.yaml")).toBe(true);
    expect(entryMap.has("hermes/cache/ephemeral.bin")).toBe(false);
    expect(entryMap.has("hermes/tmp/scratch.txt")).toBe(false);
    expect(entryMap.has("hermes/gateway.sock.path")).toBe(false);
    expect(entryMap.has("hermes/gateway.pid")).toBe(false);

    const manifest = JSON.parse(
      entryMap.get("manifest.json")?.content.toString("utf8") ?? "{}",
    ) as HubBackupManifest;
    expect(manifest.format).toBe(HUB_BACKUP_FORMAT);
    expect(manifest.schemaVersion).toBe(HUB_BACKUP_SCHEMA_VERSION);
    expect(manifest.hubId).toBe(listen.hubId);
    expect(manifest.epochId).toBe(listen.epochId);
    expect(manifest.includesAttachments).toBe(false);

    for (const fileMeta of manifest.files) {
      const entry = entryMap.get(fileMeta.path);
      expect(entry).toBeDefined();
      if (entry === undefined) {
        continue;
      }
      const digest = createHash("sha256").update(entry.content).digest("hex");
      expect(digest).toBe(fileMeta.sha256);
      expect(entry.content.byteLength).toBe(fileMeta.sizeBytes);
    }

    // Now test --include-attachments
    const withAttPath = join(root, "backup-with-attachments.tar.zst");
    const withAttResult = runHubBackup({
      dataDir: hubDir,
      hermesHome,
      outputPath: withAttPath,
      includeAttachments: true,
    });
    expect(withAttResult.includesAttachments).toBe(true);
    const withAttEntries = parseTarZstBuffer(readFileSync(withAttPath));
    expect(withAttEntries.some((e) => e.path === "hub/attachments/att-001.bin")).toBe(true);
  });

  it("refuses restore while HubDaemon is running and rejects tampered archives without mutating live /data", async () => {
    const root = makeTempDir("koto-hub-restore-guards-");
    const hubDir = join(root, "hub");
    const hermesHome = join(root, "hermes");

    const daemon = new HubDaemon({
      dataDir: hubDir,
      hermesHome,
      host: "127.0.0.1",
      port: 0,
      drainTimeoutMs: 1_000,
    });
    await daemon.start();
    const { stateDb, kanbanDb } = createSampleHermesHome(hermesHome);

    const archivePath = join(root, "good.tar.zst");
    runHubBackup({
      dataDir: hubDir,
      hermesHome,
      outputPath: archivePath,
    });

    // 1. Live Hub guard: MUST refuse restore even with force=true while HubDaemon is running!
    expect(() =>
      runHubRestore({
        archivePath,
        dataDir: hubDir,
        hermesHome,
        force: true,
      }),
    ).toThrow(/running|lock|stop/i);

    // Stop Hub and Hermes DBs for offline restore tests
    await daemon.shutdown({ drainTimeoutMs: 1_000 });
    stateDb.close();
    kanbanDb.close();

    // Mutate live SOUL.md so we can prove failed restores never mutate live /data
    writeFileSync(join(hermesHome, "SOUL.md"), "# Live Unchanged Soul\n", { mode: 0o600 });

    // 2. Tamper with a file inside the archive (breaks manifest SHA-256 verification)
    const goodEntries = parseTarZstBuffer(readFileSync(archivePath));
    const tamperedEntries = goodEntries.map((entry) =>
      entry.path === "hermes/SOUL.md"
        ? { ...entry, content: Buffer.from("# TAMPERED SOUL\n", "utf8") }
        : entry,
    );
    const tamperedArchivePath = join(root, "tampered.tar.zst");
    writeFileSync(tamperedArchivePath, createTarZstBuffer(tamperedEntries));

    expect(() =>
      runHubRestore({
        archivePath: tamperedArchivePath,
        dataDir: hubDir,
        hermesHome,
      }),
    ).toThrow(/sha-?256|checksum|digest|mismatch|size/i);

    // Live SOUL.md must remain completely untouched
    expect(readFileSync(join(hermesHome, "SOUL.md"), "utf8")).toBe("# Live Unchanged Soul\n");

    // 3. Cross-Hub safety guard: restoring onto a directory with a different hubId requires --force
    const otherHubDir = join(root, "other-hub");
    const otherStore = new HubStore({ dbPath: join(otherHubDir, "hub.db") });
    const otherHubId = otherStore.getHubId();
    otherStore.close();
    expect(otherHubId).not.toBe("");

    expect(() =>
      runHubRestore({
        archivePath,
        dataDir: otherHubDir,
        hermesHome: join(root, "other-hermes"),
        force: false,
      }),
    ).toThrow(/hubId|mismatch|--force/i);

    // With force=true, cross-Hub restore succeeds and rotates epochId
    const forced = runHubRestore({
      archivePath,
      dataDir: otherHubDir,
      hermesHome: join(root, "other-hermes"),
      force: true,
    });
    expect(forced.newEpochId).not.toBe(forced.previousEpochId);
  });

  it("restores offline backup, forcibly rotates epochId, cleans WAL/SHM, preserves 0600/0700 perms, and works via koto-hub CLI", async () => {
    const root = makeTempDir("koto-hub-cli-backup-restore-");
    const hubDir = join(root, "hub");
    const hermesHome = join(root, "hermes");
    mkdirSync(join(hubDir, "audit"), { recursive: true, mode: 0o700 });
    mkdirSync(join(hubDir, "attachments"), { recursive: true, mode: 0o700 });

    const daemon = new HubDaemon({
      dataDir: hubDir,
      hermesHome,
      host: "127.0.0.1",
      port: 0,
      drainTimeoutMs: 1_000,
    });
    const listen = await daemon.start();
    const originalEpochId = listen.epochId;
    const originalHubId = listen.hubId;

    daemon.publishEvent("hub.status_changed", { stage: "before-backup" });
    writeFileSync(join(hubDir, "audit", "audit.jsonl"), '{"seq":1}\n', { mode: 0o600 });
    writeFileSync(join(hubDir, "attachments", "blob.txt"), "att-v1", { mode: 0o600 });

    const { stateDb, kanbanDb } = createSampleHermesHome(hermesHome);

    // Run `koto-hub backup --include-attachments --json` via CLI while Hub is LIVE
    const archivePath = join(root, "cli-backup.tar.zst");
    const backupIo = createBufferStreams();
    const backupExit = await runHubCli(
      [
        "backup",
        "--data-dir",
        hubDir,
        "--hermes-home",
        hermesHome,
        "--output",
        archivePath,
        "--include-attachments",
        "--json",
      ],
      { stdout: backupIo.stdout, stderr: backupIo.stderr, env: {} },
    );
    expect(backupExit).toBe(0);
    const backupReport = JSON.parse(backupIo.getStdout()) as HubBackupResult;
    expect(backupReport.epochId).toBe(originalEpochId);
    expect(backupReport.includesAttachments).toBe(true);

    // Mutate state AFTER backup
    daemon.publishEvent("hub.status_changed", { stage: "after-backup" });
    writeFileSync(join(hubDir, "attachments", "blob.txt"), "att-v2-mutated");
    stateDb.exec("INSERT INTO mind_sessions VALUES ('ms-2', 'Post-backup session');");
    kanbanDb.exec("INSERT INTO tasks VALUES ('task-2', 'Post-backup task', 'open');");
    writeFileSync(join(hermesHome, "SOUL.md"), "# Mutated Soul v2\n");

    // Stop Hub & close Hermes DBs
    await daemon.shutdown({ drainTimeoutMs: 1_000 });
    stateDb.close();
    kanbanDb.close();

    // Plant stale -wal/-shm files to confirm restore removes them cleanly
    writeFileSync(join(hubDir, "hub.db-wal"), "stale-wal-bytes");
    writeFileSync(join(hubDir, "hub.db-shm"), "stale-shm-bytes");
    writeFileSync(join(hermesHome, "state.db-wal"), "stale-hermes-wal");

    // Run `koto-hub restore <archive.tar.zst> --json` via CLI
    const restoreIo = createBufferStreams();
    const restoreExit = await runHubCli(
      ["restore", archivePath, "--data-dir", hubDir, "--hermes-home", hermesHome, "--json"],
      { stdout: restoreIo.stdout, stderr: restoreIo.stderr, env: {} },
    );
    expect(restoreExit).toBe(0);
    const restoreReport = JSON.parse(restoreIo.getStdout()) as HubRestoreResult;
    expect(restoreReport.hubId).toBe(originalHubId);
    expect(restoreReport.previousEpochId).toBe(originalEpochId);
    expect(restoreReport.newEpochId).not.toBe(originalEpochId);
    expect(restoreReport.newEpochId).toMatch(/^[0-9a-f-]{36}$/i);

    // Stale WAL/SHM files must be gone
    expect(existsSync(join(hubDir, "hub.db-wal"))).toBe(false);
    expect(existsSync(join(hubDir, "hub.db-shm"))).toBe(false);
    expect(existsSync(join(hermesHome, "state.db-wal"))).toBe(false);

    // Verify permissions hardened (0700 dirs, 0600 secrets & DBs)
    expect(statSync(hubDir).mode & 0o777).toBe(0o700);
    expect(statSync(hermesHome).mode & 0o777).toBe(0o700);
    expect(statSync(join(hubDir, "hub.db")).mode & 0o777).toBe(0o600);
    expect(statSync(join(hermesHome, ".env")).mode & 0o777).toBe(0o600);

    // Verify Hub DB has rotated epochId, reset hubSeq=0, and preserved hubId
    const restoredStore = new HubStore({ dbPath: join(hubDir, "hub.db") });
    try {
      expect(restoredStore.getHubId()).toBe(originalHubId);
      expect(restoredStore.getEpochId()).toBe(restoreReport.newEpochId);
      expect(restoredStore.getLatestSeq()).toBe(0);
    } finally {
      restoredStore.close();
    }

    // Verify restored attachments & Hermes DBs match backup point (pre-mutation)
    expect(readFileSync(join(hubDir, "attachments", "blob.txt"), "utf8")).toBe("att-v1");
    expect(readFileSync(join(hermesHome, "SOUL.md"), "utf8")).toBe(
      "# Mind Soul v1\nFocus on clean code.\n",
    );

    const restoredStateDb = new DatabaseSync(join(hermesHome, "state.db"), { readOnly: true });
    try {
      const rows = restoredStateDb.prepare("SELECT id FROM mind_sessions").all() as Array<{
        id: string;
      }>;
      expect(rows.map((r) => r.id)).toEqual(["ms-1"]);
    } finally {
      restoredStateDb.close();
    }

    const restoredKanbanDb = new DatabaseSync(join(hermesHome, "kanban.db"), { readOnly: true });
    try {
      const rows = restoredKanbanDb.prepare("SELECT id FROM tasks").all() as Array<{ id: string }>;
      expect(rows.map((r) => r.id)).toEqual(["task-1"]);
    } finally {
      restoredKanbanDb.close();
    }
  });

  it("stages backup and restore work directories on the dataDir filesystem (never os.tmpdir()) and cleans up cleanly", async () => {
    const root = makeTempDir("koto-hub-samefs-");
    const dataRoot = join(root, "data");
    const hubDir = join(dataRoot, "hub");
    const hermesHome = join(dataRoot, "hermes");
    const isolatedTmp = join(root, "isolated-tmpdir");
    mkdirSync(hubDir, { recursive: true, mode: 0o700 });
    mkdirSync(hermesHome, { recursive: true, mode: 0o700 });
    mkdirSync(isolatedTmp, { recursive: true, mode: 0o700 });

    const store = new HubStore({ dbPath: join(hubDir, "hub.db") });
    store.close();
    writeFileSync(join(hermesHome, "SOUL.md"), "# Same-FS Soul\n", { mode: 0o600 });

    // Plant a stray leftover work directory inside hubDir to confirm backup ignores it
    mkdirSync(join(hubDir, ".koto-work-stale"), { recursive: true, mode: 0o700 });
    writeFileSync(join(hubDir, ".koto-work-stale", "ignored.txt"), "ignore-me");

    const archivePath = join(root, "samefs.tar.zst");
    const previousTmpdir = process.env.TMPDIR;
    // Point os.tmpdir() to an isolated empty directory and assert backup/restore never create work dirs in it
    process.env.TMPDIR = isolatedTmp;
    // Make isolatedTmp read-only so any attempt to mkdtempSync(tmpdir(), ...) fails hard!
    chmodSync(isolatedTmp, 0o500);
    try {
      const backupRes = runHubBackup({
        dataDir: hubDir,
        hermesHome,
        outputPath: archivePath,
      });
      expect(backupRes.fileCount).toBeGreaterThanOrEqual(2);
      const entries = parseTarZstBuffer(readFileSync(archivePath));
      expect(entries.some((e) => e.path.includes(".koto-work-"))).toBe(false);
      expect(readdirSync(isolatedTmp)).toEqual([]);

      const restoreRes = runHubRestore({
        archivePath,
        dataDir: hubDir,
        hermesHome,
      });
      expect(restoreRes.newEpochId).not.toBe(restoreRes.previousEpochId);
      expect(readdirSync(isolatedTmp)).toEqual([]);
    } finally {
      chmodSync(isolatedTmp, 0o700);
      if (previousTmpdir === undefined) {
        delete process.env.TMPDIR;
      } else {
        process.env.TMPDIR = previousTmpdir;
      }
    }

    // No leftover .koto-work-* directories remain in dataRoot or hubDir
    expect(readdirSync(dataRoot).filter((n) => n.startsWith(".koto-work-"))).toEqual([]);
    expect(
      readdirSync(hubDir).filter((n) => n.startsWith(".koto-work-") && n !== ".koto-work-stale"),
    ).toEqual([]);

    // Also verify fallback inside dataDir when dirname(dataDir) is read-only
    const roParent = join(root, "ro-parent");
    const roHubDir = join(roParent, "hub");
    const roHermesDir = join(root, "ro-hermes");
    mkdirSync(roHubDir, { recursive: true, mode: 0o700 });
    mkdirSync(roHermesDir, { recursive: true, mode: 0o700 });
    const roStore = new HubStore({ dbPath: join(roHubDir, "hub.db") });
    roStore.close();

    const roArchive = join(root, "ro-parent-backup.tar.zst");
    chmodSync(roParent, 0o500);
    try {
      const roBackup = runHubBackup({
        dataDir: roHubDir,
        hermesHome: roHermesDir,
        outputPath: roArchive,
      });
      expect(roBackup.fileCount).toBeGreaterThanOrEqual(1);
      const roRestore = runHubRestore({
        archivePath: roArchive,
        dataDir: roHubDir,
        hermesHome: roHermesDir,
      });
      expect(roRestore.newEpochId).not.toBe(roRestore.previousEpochId);
      expect(readdirSync(roHubDir).filter((n) => n.startsWith(".koto-work-"))).toEqual([]);
    } finally {
      chmodSync(roParent, 0o700);
    }
  });

  it("hardens manifest validation against duplicate paths, reserved writer lock files, and unexpected attachments", () => {
    const root = makeTempDir("koto-hub-manifest-hardening-");
    const hubDir = join(root, "hub");
    const hermesHome = join(root, "hermes");
    mkdirSync(hubDir, { recursive: true, mode: 0o700 });
    mkdirSync(hermesHome, { recursive: true, mode: 0o700 });

    const store = new HubStore({ dbPath: join(hubDir, "hub.db") });
    store.close();
    writeFileSync(join(hermesHome, "SOUL.md"), "# Original Safe Soul\n", { mode: 0o600 });

    const goodArchive = join(root, "good.tar.zst");
    runHubBackup({ dataDir: hubDir, hermesHome, outputPath: goodArchive });
    const baseEntries = parseTarZstBuffer(readFileSync(goodArchive));
    const baseManifest = JSON.parse(
      baseEntries.find((e) => e.path === "manifest.json")?.content.toString("utf8") ?? "{}",
    ) as HubBackupManifest;

    const writeCraftedArchive = (
      name: string,
      manifest: HubBackupManifest,
      extraEntries: Array<{ path: string; content: Buffer; mode?: number }> = [],
    ): string => {
      const outPath = join(root, name);
      const tarEntries = [
        {
          path: "manifest.json",
          content: Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, "utf8"),
          mode: 0o644,
        },
        ...baseEntries.filter((e) => e.path !== "manifest.json"),
        ...extraEntries.map((e) => ({ ...e, mode: e.mode ?? 0o600 })),
      ];
      writeFileSync(outPath, createTarZstBuffer(tarEntries));
      return outPath;
    };

    // 1. Duplicate files[].path in manifest.json
    const firstManifestFile = baseManifest.files[0];
    expect(firstManifestFile).toBeDefined();
    if (firstManifestFile === undefined) {
      throw new Error("Expected at least one file in base manifest");
    }
    const dupManifest: HubBackupManifest = {
      ...baseManifest,
      files: [...baseManifest.files, firstManifestFile],
    };
    const dupArchive = writeCraftedArchive("dup.tar.zst", dupManifest);
    expect(() => runHubRestore({ archivePath: dupArchive, dataDir: hubDir, hermesHome })).toThrow(
      /duplicate/i,
    );

    // 2. Reserved writer lock paths in manifest.json
    for (const lockRelPath of ["hub/.hub-writer.lock.sqlite", "hub/.hub-writer.lock.sqlite-wal"]) {
      const lockBytes = Buffer.from("fake-lock");
      const lockManifest: HubBackupManifest = {
        ...baseManifest,
        files: [
          ...baseManifest.files,
          {
            path: lockRelPath,
            sizeBytes: lockBytes.byteLength,
            sha256: createHash("sha256").update(lockBytes).digest("hex"),
            mode: 0o600,
            kind: "file",
          },
        ],
      };
      const lockArchive = writeCraftedArchive(
        `lock-${lockRelPath.replaceAll("/", "_")}.tar.zst`,
        lockManifest,
        [{ path: lockRelPath, content: lockBytes }],
      );
      expect(() =>
        runHubRestore({ archivePath: lockArchive, dataDir: hubDir, hermesHome }),
      ).toThrow(/reserved|lock/i);
    }

    // 3. hub/attachments/* declared when includesAttachments === false
    const attBytes = Buffer.from("unexpected-attachment");
    const attManifest: HubBackupManifest = {
      ...baseManifest,
      includesAttachments: false,
      files: [
        ...baseManifest.files,
        {
          path: "hub/attachments/sneaky.bin",
          sizeBytes: attBytes.byteLength,
          sha256: createHash("sha256").update(attBytes).digest("hex"),
          mode: 0o600,
          kind: "file",
        },
      ],
    };
    const attArchive = writeCraftedArchive("unexpected-att.tar.zst", attManifest, [
      { path: "hub/attachments/sneaky.bin", content: attBytes },
    ]);
    expect(() => runHubRestore({ archivePath: attArchive, dataDir: hubDir, hermesHome })).toThrow(
      /attachments|includesAttachments/i,
    );

    // Confirm live data stayed untouched across all rejected restores
    expect(readFileSync(join(hermesHome, "SOUL.md"), "utf8")).toBe("# Original Safe Soul\n");
  });

  it("does not leave stray .pre-v*.bak migration artifacts behind when rotating epochId on an older-schema hub.db", () => {
    const root = makeTempDir("koto-hub-restore-no-prebak-");
    const hubDir = join(root, "hub");
    const hermesHome = join(root, "hermes");
    mkdirSync(hubDir, { recursive: true, mode: 0o700 });
    mkdirSync(hermesHome, { recursive: true, mode: 0o700 });

    const store = new HubStore({ dbPath: join(hubDir, "hub.db") });
    store.close();

    // Downgrade user_version by 1 so opening HubStore in staging triggers pre-v*.bak creation
    const rawDb = new DatabaseSync(join(hubDir, "hub.db"));
    try {
      const row = rawDb.prepare("PRAGMA user_version").get() as { user_version: number };
      expect(row.user_version).toBeGreaterThan(1);
      rawDb.exec(`PRAGMA user_version = ${row.user_version - 1};`);
    } finally {
      rawDb.close();
    }

    const archivePath = join(root, "older-schema.tar.zst");
    runHubBackup({ dataDir: hubDir, hermesHome, outputPath: archivePath });

    const restoreRes = runHubRestore({
      archivePath,
      dataDir: hubDir,
      hermesHome,
    });
    expect(restoreRes.newEpochId).not.toBe(restoreRes.previousEpochId);

    const remainingFiles = readdirSync(hubDir);
    expect(remainingFiles.filter((name) => /\.pre-v.+\.bak$/.test(name))).toEqual([]);
  });

  it("cleans up rollback trees containing read-only (0500/0400) HERMES_HOME subdirectories without EACCES", () => {
    const root = makeTempDir("koto-hub-restore-readonly-cleanup-");
    const hubDir = join(root, "hub");
    const hermesHome = join(root, "hermes");
    const roDir = join(hermesHome, "bundled-readonly");
    mkdirSync(hubDir, { recursive: true, mode: 0o700 });
    mkdirSync(roDir, { recursive: true, mode: 0o700 });

    const store = new HubStore({ dbPath: join(hubDir, "hub.db") });
    store.close();

    const roFile = join(roDir, "manifest.yaml");
    writeFileSync(roFile, "readonly: true\n", { mode: 0o400 });
    chmodSync(roFile, 0o400);
    chmodSync(roDir, 0o500);

    try {
      const archivePath = join(root, "ro-hermes.tar.zst");
      runHubBackup({ dataDir: hubDir, hermesHome, outputPath: archivePath });

      const restoreRes = runHubRestore({
        archivePath,
        dataDir: hubDir,
        hermesHome,
      });
      expect(restoreRes.newEpochId).not.toBe(restoreRes.previousEpochId);
      // Rollback and staging work dirs must be completely removed without EACCES
      const parentEntries = readdirSync(root);
      expect(parentEntries.filter((name) => name.startsWith(".koto-work-"))).toEqual([]);
      // Restored file must be readable & owner-writable
      expect(readFileSync(roFile, "utf8")).toBe("readonly: true\n");
      expect(statSync(roFile).mode & 0o600).toBe(0o600);
    } finally {
      try {
        chmodSync(roDir, 0o700);
        chmodSync(roFile, 0o600);
      } catch {
        // ignore
      }
    }
  });
});
