import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { PROTOCOL_VERSION } from "@koto/protocol";
import { KotoTransportError } from "@koto/transport";
import { afterEach, describe, expect, it } from "vitest";
import { HUB_DB_SCHEMA_VERSION, HubStore } from "./store.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("HubStore (hub.db persistence, migrations, hubSeq, clientActionId, hashed devices)", () => {
  it("initializes hub.db, persists hubId/epochId/hubSeq across restarts, and skips .bak on fresh DB", () => {
    const dir = makeTempDir("koto-hub-store-");
    const dbPath = join(dir, "nested", "hub.db");

    const store = new HubStore({ dbPath, appVersion: "1.2.3" });
    const hubId = store.getHubId();
    const epochId = store.getEpochId();
    expect(hubId.length).toBeGreaterThan(0);
    expect(epochId.length).toBeGreaterThan(0);
    expect(store.getLatestSeq()).toBe(0);
    expect(existsSync(`${dbPath}.pre-v1.2.3.bak`)).toBe(false);

    const ev1 = store.appendEvent("hub.status_changed", { status: "ok" });
    expect(ev1.seq).toBe(1);
    expect(ev1.epochId).toBe(epochId);
    expect(store.getLatestSeq()).toBe(1);
    store.close();

    const reopened = new HubStore({ dbPath, appVersion: "1.2.3" });
    expect(reopened.getHubId()).toBe(hubId);
    expect(reopened.getEpochId()).toBe(epochId);
    expect(reopened.getLatestSeq()).toBe(1);
    expect(reopened.getEventsAfter(0).map((e) => e.seq)).toEqual([1]);
    reopened.close();
  });

  it("creates a valid .pre-vX.Y.Z.bak snapshot before migrating an existing older schema version", () => {
    const dir = makeTempDir("koto-hub-migrate-");
    const dbPath = join(dir, "hub.db");

    // Seed an existing v1 database with persisted hub_meta
    const seedDb = new DatabaseSync(dbPath);
    seedDb.exec("PRAGMA journal_mode = WAL;");
    seedDb.exec(`
      CREATE TABLE hub_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      INSERT INTO hub_meta (key, value) VALUES ('hub_id', 'hub-legacy-1');
      INSERT INTO hub_meta (key, value) VALUES ('epoch_id', 'epoch-legacy-1');
      INSERT INTO hub_meta (key, value) VALUES ('latest_hub_seq', '0');
      PRAGMA user_version = 1;
    `);
    seedDb.close();

    const store = new HubStore({ dbPath, appVersion: "0.9.0" });
    expect(store.getHubId()).toBe("hub-legacy-1");
    expect(store.getEpochId()).toBe("epoch-legacy-1");
    expect(store.getSchemaVersion()).toBe(HUB_DB_SCHEMA_VERSION);
    store.close();

    const backupPath = `${dbPath}.pre-v0.9.0.bak`;
    expect(existsSync(backupPath)).toBe(true);

    // Backup must be a valid SQLite DB at schema version 1 preserving legacy data
    const backupDb = new DatabaseSync(backupPath);
    const versionRow = backupDb.prepare("PRAGMA user_version").get() as { user_version: number };
    expect(versionRow.user_version).toBe(1);
    const metaRow = backupDb.prepare("SELECT value FROM hub_meta WHERE key = 'epoch_id'").get() as {
      value: string;
    };
    expect(metaRow.value).toBe("epoch-legacy-1");
    backupDb.close();
  });

  it("enforces retention (max count + max age), excludeMachineIds filtering, and epoch rotation", () => {
    const dir = makeTempDir("koto-hub-retention-");
    const dbPath = join(dir, "hub.db");

    const store = new HubStore({
      dbPath,
      retentionMaxCount: 5,
      retentionMaxAgeMs: 1_000,
    });

    const baseTime = 1_700_000_000_000;
    for (let i = 1; i <= 8; i += 1) {
      store.appendEvent(
        "project.updated",
        { n: i },
        {
          machineId: i % 2 === 0 ? "machine-local" : "machine-remote",
          nowMs: baseTime + i * 10,
        },
      );
    }

    expect(store.getLatestSeq()).toBe(8);
    expect(store.getOldestRetainedSeq()).toBe(4);
    expect(store.getEventsAfter(0).map((e) => e.seq)).toEqual([4, 5, 6, 7, 8]);
    expect(
      store.getEventsAfter(0, { excludeMachineIds: ["machine-local"] }).map((e) => e.seq),
    ).toEqual([5, 7]);

    // Age-based pruning never regresses latestSeq
    store.pruneEvents(baseTime + 2_000);
    expect(store.getOldestRetainedSeq()).toBeUndefined();
    expect(store.getEventsAfter(0)).toEqual([]);
    expect(store.getLatestSeq()).toBe(8);

    // Epoch rotation resets seq and changes epochId
    const oldEpoch = store.getEpochId();
    const newEpoch = store.rotateEpoch();
    expect(newEpoch).not.toBe(oldEpoch);
    expect(store.getLatestSeq()).toBe(0);
    store.close();
  });

  it("enforces 24h clientActionId idempotency and rejects cross-method reuse", () => {
    const dir = makeTempDir("koto-hub-idem-");
    const dbPath = join(dir, "hub.db");
    const store = new HubStore({ dbPath, clientActionTtlMs: 1_000 });

    const t0 = 1_700_000_000_000;
    store.recordClientAction("act-1", "hub.enroll.issue_machine", { code: "c1" }, t0);

    expect(store.lookupClientAction("act-1", "hub.enroll.issue_machine", t0 + 500)).toEqual({
      code: "c1",
    });

    // Cross-method reuse throws conflict
    expect(() => store.lookupClientAction("act-1", "hub.other_method", t0 + 500)).toThrow(
      KotoTransportError,
    );

    // Expired after TTL returns null
    expect(store.lookupClientAction("act-1", "hub.enroll.issue_machine", t0 + 1_500)).toBeNull();
    store.close();
  });

  it("enforces tiered one-time enroll codes and stores ONLY credential/code hashes in SQLite", () => {
    const dir = makeTempDir("koto-hub-enroll-");
    const dbPath = join(dir, "hub.db");
    const store = new HubStore({ dbPath });
    const t0 = 1_700_000_000_000;

    // Hard reject issuing client code from non-CLI source
    expect(() =>
      store.issueEnrollCode({
        role: "client",
        issuedBy: "client:dev-1",
        nowMs: t0,
      }),
    ).toThrow(/forbidden|CLI/i);

    // CLI can issue client enroll code
    const clientCode = store.issueEnrollCode({
      role: "client",
      issuedBy: "cli",
      label: "Primary Mac",
      nowMs: t0,
    });
    expect(clientCode.role).toBe("client");
    expect(clientCode.ttlSeconds).toBe(600);

    // Role mismatch fails without consuming code
    expect(() =>
      store.consumeEnrollCode({
        code: clientCode.code,
        role: "machine",
        deviceName: "Wrong Role",
        nowMs: t0 + 1_000,
      }),
    ).toThrow(KotoTransportError);

    // Valid consume succeeds
    const enrolled = store.consumeEnrollCode({
      code: clientCode.code,
      role: "client",
      deviceName: "Primary Mac",
      platform: "darwin",
      arch: "arm64",
      nowMs: t0 + 2_000,
    });
    expect(enrolled.device.role).toBe("client");
    expect(enrolled.device.status).toBe("active");
    expect(enrolled.credential.length).toBeGreaterThan(32);
    expect(enrolled.event.event).toBe("device.enrolled");

    // Verify device credential succeeds; tampered credential fails
    const verified = store.verifyDeviceCredential(enrolled.credential);
    expect(verified?.deviceId).toBe(enrolled.device.deviceId);
    expect(verified?.role).toBe("client");
    expect(store.verifyDeviceCredential(`${enrolled.credential}x`)).toBeNull();
    expect(store.verifyDeviceCredential("not-a-valid-token")).toBeNull();

    // Replay of consumed code is rejected
    expect(() =>
      store.consumeEnrollCode({
        code: clientCode.code,
        role: "client",
        deviceName: "Replay Mac",
        nowMs: t0 + 3_000,
      }),
    ).toThrow(/already/i);

    // Paired client can issue machine enroll code
    const machineCode = store.issueEnrollCode({
      role: "machine",
      issuedBy: `client:${enrolled.device.deviceId}`,
      label: "Linux Server",
      nowMs: t0 + 4_000,
    });
    expect(machineCode.role).toBe("machine");

    // Expired code (> 10 minutes) is rejected
    expect(() =>
      store.consumeEnrollCode({
        code: machineCode.code,
        role: "machine",
        deviceName: "Late Machine",
        nowMs: t0 + 4_000 + 601_000,
      }),
    ).toThrow(/expired/i);

    store.close();

    // Critical security check: neither plaintext enroll codes nor plaintext device credential exist in hub.db
    const rawDbText = readFileSync(dbPath).toString("latin1");
    expect(rawDbText).not.toContain(clientCode.code);
    expect(rawDbText).not.toContain(machineCode.code);
    expect(rawDbText).not.toContain(enrolled.credential);
  });

  it("filters HubDirectorySnapshot machines, projects, and sessions by excludeMachineIds", () => {
    const dir = makeTempDir("koto-hub-snapshot-");
    const dbPath = join(dir, "hub.db");
    const store = new HubStore({ dbPath });
    const now = "2026-12-11T10:00:00.000Z";

    store.upsertMachine({
      machineId: "m-local",
      name: "Local Mac",
      platform: "darwin",
      arch: "arm64",
      status: "online",
      epochId: "me-1",
      machineSeq: 1,
      localCeiling: "read-only",
      maxRuntimeMode: "auto-accept-edits",
      mindMaxRuntimeMode: "approval-required",
      allowRemoteTerminal: false,
      startedAt: now,
    });
    store.upsertMachine({
      machineId: "m-remote",
      name: "Cloud Linux",
      platform: "linux",
      arch: "x64",
      status: "online",
      epochId: "me-2",
      machineSeq: 3,
      localCeiling: "approve-required",
      maxRuntimeMode: "auto",
      mindMaxRuntimeMode: "approval-required",
      allowRemoteTerminal: false,
      startedAt: now,
    });
    store.upsertProject({
      projectId: "p-local",
      machineId: "m-local",
      rootPath: "/Users/dev/local",
      name: "local",
      createdAt: now,
      updatedAt: now,
    });
    store.upsertProject({
      projectId: "p-remote",
      machineId: "m-remote",
      rootPath: "/srv/remote",
      name: "remote",
      createdAt: now,
      updatedAt: now,
    });

    const snapshot = store.buildDirectorySnapshot(
      {
        hubId: store.getHubId(),
        status: "ok",
        epochId: store.getEpochId(),
        hubSeq: store.getLatestSeq(),
        protocolVersion: PROTOCOL_VERSION,
        connectedMachineCount: 2,
        connectedClientCount: 1,
        startedAt: now,
      },
      { excludeMachineIds: ["m-local"] },
    );

    expect(snapshot.machines.map((m) => m.machineId)).toEqual(["m-remote"]);
    expect(snapshot.projects.map((p) => p.projectId)).toEqual(["p-remote"]);
    expect(snapshot.excludedMachineIds).toEqual(["m-local"]);
    store.close();
  });
});
