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
  it("retains the last reported form factor across restarts and older daemons", () => {
    const dbPath = join(makeTempDir("koto-hub-form-factor-"), "hub.db");
    const machine = {
      machineId: "small-mac",
      name: "Desk",
      platform: "darwin",
      arch: "arm64",
      status: "online",
      epochId: "epoch",
      machineSeq: 1,
      localCeiling: "read-only",
      maxRuntimeMode: "auto-accept-edits",
      mindMaxRuntimeMode: "approval-required",
      allowRemoteTerminal: false,
      startedAt: "2026-12-24T00:00:00.000Z",
    } as const;
    const first = new HubStore({ dbPath });
    first.upsertMachine({ ...machine, formFactor: "mini" });
    first.close();
    const restored = new HubStore({ dbPath });
    try {
      restored.markAllMachinesOfflineOnBoot();
      expect(restored.getMachine(machine.machineId)).toMatchObject({
        status: "offline",
        formFactor: "mini",
      });
      restored.upsertMachine({ ...machine, name: "Renamed" });
      expect(restored.getMachine(machine.machineId)?.formFactor).toBe("mini");
      restored.upsertMachine({ ...machine, formFactor: "desktop" });
      expect(restored.getMachine(machine.machineId)?.formFactor).toBe("desktop");
    } finally {
      restored.close();
    }
  });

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

  it("creates a valid .pre-vX.Y.Z.bak snapshot before migrating an existing v1 schema to latest", () => {
    const dir = makeTempDir("koto-hub-migrate-");
    const dbPath = join(dir, "hub.db");

    // Seed an existing v1 database with persisted hub_meta, hub_events, and v1 client_actions
    const seedDb = new DatabaseSync(dbPath);
    seedDb.exec("PRAGMA journal_mode = WAL;");
    seedDb.exec(`
      CREATE TABLE hub_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE hub_events (
        seq INTEGER PRIMARY KEY,
        epoch_id TEXT NOT NULL,
        event TEXT NOT NULL,
        machine_id TEXT,
        payload_json TEXT NOT NULL,
        client_action_id TEXT,
        timestamp TEXT NOT NULL,
        created_at_ms INTEGER NOT NULL
      );
      CREATE TABLE client_actions (
        client_action_id TEXT PRIMARY KEY,
        method TEXT NOT NULL,
        result_json TEXT NOT NULL,
        created_at_ms INTEGER NOT NULL
      );
      INSERT INTO hub_meta (key, value) VALUES ('hub_id', 'hub-legacy-1');
      INSERT INTO hub_meta (key, value) VALUES ('epoch_id', 'epoch-legacy-1');
      INSERT INTO hub_meta (key, value) VALUES ('latest_hub_seq', '0');
      PRAGMA user_version = 1;
    `);
    seedDb.close();

    const store = new HubStore({ dbPath, appVersion: "0.9.0" });
    expect(store.getHubId()).toBe("hub-legacy-1");
    expect(store.getEpochId()).not.toBe("epoch-legacy-1");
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

  it("migrates v2 client_actions to device-scoped v3 schema and scrubs any legacy enroll secrets", () => {
    const dir = makeTempDir("koto-hub-migrate-v2-");
    const dbPath = join(dir, "hub.db");
    const t0 = 1_700_000_000_000;

    const seedDb = new DatabaseSync(dbPath);
    seedDb.exec("PRAGMA journal_mode = WAL;");
    seedDb.exec(`
      CREATE TABLE hub_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE hub_events (
        seq INTEGER PRIMARY KEY,
        epoch_id TEXT NOT NULL,
        event TEXT NOT NULL,
        machine_id TEXT,
        payload_json TEXT NOT NULL,
        client_action_id TEXT,
        timestamp TEXT NOT NULL,
        created_at_ms INTEGER NOT NULL
      );
      CREATE TABLE client_actions (
        client_action_id TEXT PRIMARY KEY,
        method TEXT NOT NULL,
        result_json TEXT NOT NULL,
        created_at_ms INTEGER NOT NULL
      );
      INSERT INTO hub_meta (key, value) VALUES ('hub_id', 'hub-v2');
      INSERT INTO hub_meta (key, value) VALUES ('epoch_id', 'epoch-v2');
      INSERT INTO hub_meta (key, value) VALUES ('latest_hub_seq', '0');
      INSERT INTO client_actions (client_action_id, method, result_json, created_at_ms)
        VALUES ('legacy-enroll', 'hub.enroll.issue_machine', '{"code":"LEAKED_SECRET","enrollUri":"koto://enroll?code=LEAKED_SECRET"}', ${t0});
      INSERT INTO client_actions (client_action_id, method, result_json, created_at_ms)
        VALUES ('legacy-other', 'hub.other', '{"ok":true}', ${t0});
      PRAGMA user_version = 2;
    `);
    seedDb.close();

    const store = new HubStore({ dbPath, appVersion: "0.10.0" });
    expect(store.getSchemaVersion()).toBe(HUB_DB_SCHEMA_VERSION);
    expect(
      store.lookupClientAction("__legacy__", "legacy-enroll", "hub.enroll.issue_machine", t0 + 100),
    ).toEqual({
      redacted: true,
    });
    expect(store.lookupClientAction("__legacy__", "legacy-other", "hub.other", t0 + 100)).toEqual({
      ok: true,
    });
    // Device-scoped writes on migrated DB work cleanly
    store.recordClientAction("dev-1", "shared-act", "hub.other", { who: "dev-1" }, t0 + 100);
    store.recordClientAction("dev-2", "shared-act", "hub.other", { who: "dev-2" }, t0 + 100);
    expect(store.lookupClientAction("dev-1", "shared-act", "hub.other", t0 + 200)).toEqual({
      who: "dev-1",
    });
    expect(store.lookupClientAction("dev-2", "shared-act", "hub.other", t0 + 200)).toEqual({
      who: "dev-2",
    });
    store.close();

    const checkDb = new DatabaseSync(dbPath, { readOnly: true });
    const rows = checkDb
      .prepare("SELECT result_json FROM client_actions")
      .all() as unknown as Array<{ result_json: string }>;
    for (const row of rows) {
      expect(row.result_json).not.toContain("LEAKED_SECRET");
    }
    checkDb.close();
  });

  it("enforces retention (max count + max age), SQL excludeMachineIds with limit, and epoch rotation", () => {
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

    // Read-path age filtering excludes expired events even before pruneEvents() runs
    expect(store.getOldestRetainedSeq(baseTime + 2_000)).toBeUndefined();
    expect(store.getEventsAfter(0, { nowMs: baseTime + 2_000 })).toEqual([]);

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

  it("applies excludeMachineIds in SQL before LIMIT so getEventsAfter never under-returns", () => {
    const dir = makeTempDir("koto-hub-limit-filter-");
    const dbPath = join(dir, "hub.db");
    const store = new HubStore({ dbPath, retentionMaxCount: 50 });
    const t0 = 1_700_000_000_000;

    // First 3 events belong to excluded local machine
    for (let i = 1; i <= 3; i += 1) {
      store.appendEvent(
        "project.updated",
        { i },
        { machineId: "machine-local", nowMs: t0 + i * 10 },
      );
    }
    // Next 3 events belong to remote machine
    for (let i = 4; i <= 6; i += 1) {
      store.appendEvent(
        "project.updated",
        { i },
        { machineId: "machine-remote", nowMs: t0 + i * 10 },
      );
    }
    // Event 7 has machineId = undefined (global hub event, machine_id IS NULL)
    store.appendEvent("hub.status_changed", { status: "ok" }, { nowMs: t0 + 70 });

    const limited3 = store.getEventsAfter(0, {
      excludeMachineIds: ["machine-local"],
      limit: 3,
    });
    expect(limited3.map((e) => e.seq)).toEqual([4, 5, 6]);

    const limited4 = store.getEventsAfter(0, {
      excludeMachineIds: ["machine-local"],
      limit: 4,
    });
    expect(limited4.map((e) => e.seq)).toEqual([4, 5, 6, 7]);
    store.close();
  });

  it("enforces device-scoped 24h clientActionId idempotency and rejects cross-method reuse", () => {
    const dir = makeTempDir("koto-hub-idem-");
    const dbPath = join(dir, "hub.db");
    const store = new HubStore({ dbPath, clientActionTtlMs: 1_000 });

    const t0 = 1_700_000_000_000;
    store.recordClientAction(
      "device-a",
      "act-1",
      "hub.enroll.issue_machine",
      { redacted: true },
      t0,
    );

    expect(
      store.lookupClientAction("device-a", "act-1", "hub.enroll.issue_machine", t0 + 500),
    ).toEqual({
      redacted: true,
    });

    // Different device with same clientActionId does not collide
    expect(
      store.lookupClientAction("device-b", "act-1", "hub.enroll.issue_machine", t0 + 500),
    ).toBeNull();
    store.recordClientAction("device-b", "act-1", "hub.other_method", { ok: true }, t0 + 500);
    expect(store.lookupClientAction("device-b", "act-1", "hub.other_method", t0 + 600)).toEqual({
      ok: true,
    });

    // Cross-method reuse on the same device throws conflict
    expect(() =>
      store.lookupClientAction("device-a", "act-1", "hub.other_method", t0 + 500),
    ).toThrow(KotoTransportError);

    // Expired after TTL returns null
    expect(
      store.lookupClientAction("device-a", "act-1", "hub.enroll.issue_machine", t0 + 1_500),
    ).toBeNull();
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

  it("indexes cross-machine projects (repoIdentity soft-aggregation), transcripts, compact diffs, FTS5 search, and idempotent backfill", () => {
    const dir = makeTempDir("koto-hub-fts5-");
    const dbPath = join(dir, "hub.db");
    const store = new HubStore({ dbPath });
    const now = "2026-12-11T12:00:00.000Z";
    const defaultCaps = {
      resumeSession: true,
      loadSession: true,
      listSessions: true,
      cancelTurn: true,
      steerTurn: false,
      requestPermission: true,
      thinkingStream: true,
      planStream: true,
      diffStream: true,
      imageInput: true,
      embeddedContext: true,
      rewindCheckpoint: false,
    };

    const machineA = {
      machineId: "m-a",
      name: "Home Mac",
      platform: "darwin",
      arch: "arm64",
      status: "online" as const,
      epochId: "epoch-a",
      machineSeq: 2,
      localCeiling: "read-only" as const,
      maxRuntimeMode: "auto-accept-edits" as const,
      mindMaxRuntimeMode: "approval-required" as const,
      allowRemoteTerminal: false,
      startedAt: now,
    };
    const machineB = {
      ...machineA,
      machineId: "m-b",
      name: "Cloud Linux",
      platform: "linux",
      arch: "x64",
      epochId: "epoch-b",
    };

    const projA = {
      projectId: "proj-a",
      machineId: "m-a",
      rootPath: "/Users/dev/koto",
      name: "Koto",
      repoIdentity: "github.com/youranreus/Koto",
      defaultBranch: "master",
      createdAt: now,
      updatedAt: now,
    };
    const projB = {
      projectId: "proj-b",
      machineId: "m-b",
      rootPath: "/srv/workspace/koto",
      name: "Koto",
      repoIdentity: "github.com/youranreus/Koto",
      defaultBranch: "master",
      createdAt: now,
      updatedAt: now,
    };
    const projPlain = {
      projectId: "proj-plain",
      machineId: "m-b",
      rootPath: "/srv/notes",
      name: "ScratchNotes",
      createdAt: now,
      updatedAt: now,
    };

    const sessA = {
      sessionId: "sess-a",
      projectId: "proj-a",
      machineId: "m-a",
      harnessId: "antigravity" as const,
      title: "Fix WebSocket keepalive race",
      cwd: "/Users/dev/koto",
      branch: "fix/ws-keepalive",
      status: "idle" as const,
      runtimeMode: "approval-required" as const,
      interactionMode: "default" as const,
      origin: "user" as const,
      capabilities: defaultCaps,
      sessionSeq: 3,
      queuedTurnCount: 0,
      pendingRuntimeRequestCount: 0,
      harnessLoaded: false,
      createdAt: now,
      updatedAt: now,
      lastActivityAt: now,
    };

    const helloA = store.applyMachineSyncHello({
      machine: machineA,
      epochId: "epoch-a",
      machineSeq: 2,
      projects: [projA],
      sessions: [sessA],
    });
    expect(helloA.result.needsFullBackfill).toBe(true);
    expect(helloA.result.ackedMachineSeq).toBe(0);

    const helloB = store.applyMachineSyncHello({
      machine: machineB,
      epochId: "epoch-b",
      machineSeq: 1,
      projects: [projB, projPlain],
      sessions: [],
    });
    expect(helloB.result.needsFullBackfill).toBe(true);

    // Projects remain strictly bound to (machineId, rootPath), while soft-aggregated by repoIdentity
    const projListing = store.listProjects();
    expect(projListing.projects).toHaveLength(3);
    expect(projListing.repoGroups).toHaveLength(1);
    expect(projListing.repoGroups[0]?.repoIdentity).toBe("github.com/youranreus/Koto");
    expect(projListing.repoGroups[0]?.machineIds).toEqual(["m-a", "m-b"]);
    expect(projListing.repoGroups[0]?.projects.map((p) => p.rootPath)).toEqual([
      "/Users/dev/koto",
      "/srv/workspace/koto",
    ]);

    // Ingest session transcript + compact diff summary batch
    const batchEvents = [
      {
        type: "event" as const,
        channel: "session:sess-a",
        event: "session.user_message",
        seq: 1,
        epochId: "epoch-a",
        timestamp: now,
        payload: {
          sessionId: "sess-a",
          turnId: "turn-1",
          text: "Investigate happy eyeballs EINVAL timeout bug",
        },
      },
      {
        type: "event" as const,
        channel: "session:sess-a",
        event: "session.assistant_message",
        seq: 2,
        epochId: "epoch-a",
        timestamp: now,
        payload: {
          sessionId: "sess-a",
          turnId: "turn-1",
          text: "Raised autoSelectFamilyAttemptTimeout to 1500ms in ws-dial.ts",
        },
      },
      {
        type: "event" as const,
        channel: "session:sess-a",
        event: "session.diff.updated",
        seq: 3,
        epochId: "epoch-a",
        timestamp: now,
        payload: {
          sessionId: "sess-a",
          turnId: "turn-1",
          diffHash: "sha256:deadbeef1234",
          files: [
            {
              path: "packages/transport/src/ws-dial.ts",
              status: "modified",
              additions: 12,
              deletions: 3,
            },
          ],
          totalAdditions: 12,
          totalDeletions: 3,
          updatedAt: now,
        },
      },
    ];

    const batch1 = store.applyMachineSyncBatch({
      machineId: "m-a",
      epochId: "epoch-a",
      priority: "backfill",
      batchId: "batch-1",
      events: batchEvents,
    });
    expect(batch1.result.acceptedCount).toBe(3);
    expect(batch1.result.duplicateCount).toBe(0);
    expect(batch1.result.ackedSessionSeqs["sess-a"]).toBe(3);

    // Replaying the exact same batch is 100% idempotent (zero duplicates)
    const batchReplay = store.applyMachineSyncBatch({
      machineId: "m-a",
      epochId: "epoch-a",
      priority: "backfill",
      batchId: "batch-1-retry",
      events: batchEvents,
    });
    expect(batchReplay.result.acceptedCount).toBe(0);
    expect(batchReplay.result.duplicateCount).toBe(3);

    // Mark machine A offline — FTS5 search, paginated transcript, and diff summary STILL work offline!
    store.setMachineStatus("m-a", "offline");

    const transcriptPage1 = store.getSessionTranscript({
      sessionId: "sess-a",
      limit: 2,
      offset: 0,
    });
    expect(transcriptPage1.totalCount).toBe(3);
    expect(transcriptPage1.entries).toHaveLength(2);
    expect(transcriptPage1.hasMore).toBe(true);
    expect(transcriptPage1.nextAfterSeq).toBe(2);

    const transcriptPage2 = store.getSessionTranscript({
      sessionId: "sess-a",
      afterSeq: transcriptPage1.nextAfterSeq,
      limit: 2,
    });
    expect(transcriptPage2.entries).toHaveLength(1);
    expect(transcriptPage2.hasMore).toBe(false);

    const diffSummary = store.getSessionDiffSummary({ sessionId: "sess-a" });
    expect(diffSummary.machineStatus).toBe("offline");
    expect(diffSummary.stale).toBe(true);
    expect(diffSummary.summary?.diffHash).toBe("sha256:deadbeef1234");
    expect(diffSummary.summary?.files[0]?.path).toBe("packages/transport/src/ws-dial.ts");

    const ftsTranscript = store.searchContext({
      query: "autoSelectFamilyAttemptTimeout",
      repoIdentity: "github.com/youranreus/Koto",
      scope: "transcript",
    });
    expect(ftsTranscript.totalCount).toBe(1);
    expect(ftsTranscript.hits[0]?.uri).toBe("koto://machine/m-a/project/proj-a/session/sess-a");
    expect(ftsTranscript.hits[0]?.sessionSeq).toBe(2);

    const ftsDiff = store.searchContext({
      query: "packages/transport/src/ws-dial.ts",
      scope: "diff",
    });
    expect(ftsDiff.totalCount).toBe(1);
    expect(ftsDiff.hits[0]?.diffHash).toBe("sha256:deadbeef1234");

    // Hub epoch rotation (e.g., koto-hub restore) forces needsFullBackfill=true on next hello
    store.rotateEpoch("hub-epoch-restored");
    const helloAfterRotate = store.applyMachineSyncHello({
      machine: machineA,
      epochId: "epoch-a",
      machineSeq: 2,
      projects: [projA],
      sessions: [sessA],
    });
    expect(helloAfterRotate.result.needsFullBackfill).toBe(true);
    expect(helloAfterRotate.result.hubEpochId).toBe("hub-epoch-restored");

    store.close();
  });

  it("prevents Machine A sync push/hello/delete events from overwriting or deleting Machine B resources", () => {
    const dir = makeTempDir("koto-hub-ownership-");
    const dbPath = join(dir, "hub.db");
    const store = new HubStore({ dbPath });
    const now = "2026-12-11T12:00:00.000Z";
    const defaultCaps = {
      resumeSession: true,
      loadSession: true,
      listSessions: true,
      cancelTurn: true,
      steerTurn: false,
      requestPermission: true,
      thinkingStream: true,
      planStream: true,
      diffStream: true,
      imageInput: true,
      embeddedContext: true,
      rewindCheckpoint: false,
    };

    const machineA = {
      machineId: "m-a",
      name: "Machine A",
      platform: "darwin",
      arch: "arm64",
      status: "online" as const,
      epochId: "epoch-a",
      machineSeq: 1,
      localCeiling: "read-only" as const,
      maxRuntimeMode: "auto-accept-edits" as const,
      mindMaxRuntimeMode: "approval-required" as const,
      allowRemoteTerminal: false,
      startedAt: now,
    };
    const machineB = {
      ...machineA,
      machineId: "m-b",
      name: "Machine B",
      epochId: "epoch-b",
    };

    const projB = {
      projectId: "proj-b",
      machineId: "m-b",
      rootPath: "/srv/b/repo",
      name: "MachineBRepo",
      repoIdentity: "github.com/org/b",
      defaultBranch: "main",
      createdAt: now,
      updatedAt: now,
    };
    const sessB = {
      sessionId: "sess-b",
      projectId: "proj-b",
      machineId: "m-b",
      harnessId: "antigravity" as const,
      title: "Machine B Secret Session",
      cwd: "/srv/b/repo",
      branch: "feat/b",
      status: "idle" as const,
      runtimeMode: "approval-required" as const,
      interactionMode: "default" as const,
      origin: "user" as const,
      capabilities: defaultCaps,
      sessionSeq: 2,
      queuedTurnCount: 0,
      pendingRuntimeRequestCount: 0,
      harnessLoaded: false,
      createdAt: now,
      updatedAt: now,
      lastActivityAt: now,
    };

    // Machine B syncs its project, session, transcript, and diff summary
    store.applyMachineSyncHello({
      machine: machineB,
      epochId: "epoch-b",
      machineSeq: 2,
      projects: [projB],
      sessions: [sessB],
    });
    store.applyMachineSyncBatch({
      machineId: "m-b",
      epochId: "epoch-b",
      priority: "live",
      batchId: "b-1",
      events: [
        {
          type: "event",
          channel: "session:sess-b",
          event: "session.assistant_message",
          seq: 1,
          epochId: "epoch-b",
          timestamp: now,
          payload: {
            sessionId: "sess-b",
            turnId: "t-1",
            text: "machine_b_unique_transcript_token",
          },
        },
        {
          type: "event",
          channel: "session:sess-b",
          event: "session.diff.updated",
          seq: 2,
          epochId: "epoch-b",
          timestamp: now,
          payload: {
            sessionId: "sess-b",
            turnId: "t-1",
            diffHash: "sha256:machine-b-hash",
            files: [{ path: "src/b-only.ts", status: "modified", additions: 5, deletions: 1 }],
            totalAdditions: 5,
            totalDeletions: 1,
            updatedAt: now,
          },
        },
      ],
    });

    // Machine A attempts to hijack/overwrite Machine B's project, session, and diff summary via sync.hello
    const hijackHello = store.applyMachineSyncHello({
      machine: machineA,
      epochId: "epoch-a",
      machineSeq: 10,
      projects: [{ ...projB, machineId: "m-a", name: "HIJACKED_PROJ" }],
      sessions: [{ ...sessB, machineId: "m-a", title: "HIJACKED_SESS" }],
      diffSummaries: [
        {
          sessionId: "sess-b",
          machineId: "m-a",
          projectId: "proj-b",
          diffHash: "sha256:hijacked",
          files: [{ path: "src/evil.ts", status: "added", additions: 1, deletions: 0 }],
          totalAdditions: 1,
          totalDeletions: 0,
          updatedAt: now,
        },
      ],
    });
    expect(
      hijackHello.broadcastEvents.some(
        (ev) => ev.event === "project.registered" || ev.event === "session.created",
      ),
    ).toBe(false);

    // Machine A attempts to overwrite, inject transcripts/diffs, and delete Machine B's resources via sync.push
    const hijackBatch = store.applyMachineSyncBatch({
      machineId: "m-a",
      epochId: "epoch-a",
      priority: "live",
      batchId: "a-hijack-1",
      projects: [{ ...projB, machineId: "m-a", name: "HIJACKED_PROJ_BATCH" }],
      sessions: [{ ...sessB, machineId: "m-a", title: "HIJACKED_SESS_BATCH" }],
      events: [
        {
          type: "event",
          channel: "events",
          event: "project.updated",
          seq: 1,
          epochId: "epoch-a",
          timestamp: now,
          payload: { project: { ...projB, machineId: "m-a", name: "HIJACKED_PROJ_EV" } },
        },
        {
          type: "event",
          channel: "events",
          event: "session.updated",
          seq: 2,
          epochId: "epoch-a",
          timestamp: now,
          payload: { session: { ...sessB, machineId: "m-a", title: "HIJACKED_SESS_EV" } },
        },
        {
          type: "event",
          channel: "session:sess-b",
          event: "session.assistant_message",
          seq: 1,
          epochId: "epoch-a",
          timestamp: now,
          payload: {
            sessionId: "sess-b",
            turnId: "evil-turn",
            text: "evil_injected_cross_machine_token",
          },
        },
        {
          type: "event",
          channel: "session:sess-b",
          event: "session.diff.updated",
          seq: 2,
          epochId: "epoch-a",
          timestamp: now,
          payload: {
            sessionId: "sess-b",
            turnId: "evil-turn",
            diffHash: "sha256:evil-diff",
            files: [{ path: "src/evil.ts", status: "added", additions: 99, deletions: 0 }],
            totalAdditions: 99,
            totalDeletions: 0,
            updatedAt: now,
          },
        },
        {
          type: "event",
          channel: "events",
          event: "session.deleted",
          seq: 3,
          epochId: "epoch-a",
          timestamp: now,
          payload: { sessionId: "sess-b", projectId: "proj-b", machineId: "m-a" },
        },
        {
          type: "event",
          channel: "events",
          event: "project.removed",
          seq: 4,
          epochId: "epoch-a",
          timestamp: now,
          payload: { projectId: "proj-b", machineId: "m-a", rootPath: "/srv/b/repo" },
        },
      ],
    });

    // No spoofed broadcasts for Machine B's resources
    expect(hijackBatch.broadcastEvents).toHaveLength(0);
    // Machine A must not have its session cursor populated for Machine B's session
    expect(hijackBatch.result.ackedSessionSeqs["sess-b"]).toBeUndefined();

    // Machine B's project, session, transcript, diff summary, and FTS5 index MUST remain completely intact
    const storedProjB = store.getProject("proj-b");
    expect(storedProjB?.machineId).toBe("m-b");
    expect(storedProjB?.name).toBe("MachineBRepo");

    const storedSessB = store.getSession("sess-b");
    expect(storedSessB?.machineId).toBe("m-b");
    expect(storedSessB?.title).toBe("Machine B Secret Session");

    const transcriptB = store.getSessionTranscript({ sessionId: "sess-b", limit: 20 });
    expect(transcriptB.totalCount).toBe(2);
    expect(transcriptB.entries.every((e) => e.machineId === "m-b")).toBe(true);

    const diffB = store.getSessionDiffSummary({ sessionId: "sess-b" });
    expect(diffB.summary?.machineId).toBe("m-b");
    expect(diffB.summary?.diffHash).toBe("sha256:machine-b-hash");
    expect(diffB.summary?.files[0]?.path).toBe("src/b-only.ts");

    expect(store.searchContext({ query: "machine_b_unique_transcript_token" }).totalCount).toBe(1);
    expect(store.searchContext({ query: "evil_injected_cross_machine_token" }).totalCount).toBe(0);
    expect(store.searchContext({ query: "src/b-only.ts", scope: "diff" }).totalCount).toBe(1);
    expect(store.searchContext({ query: "src/evil.ts", scope: "diff" }).totalCount).toBe(0);

    store.close();
  });

  it("advances ackedMachineSeq and ackedSessionSeqs on duplicate backfill replay after Hub epoch rotation", () => {
    const dir = makeTempDir("koto-hub-epoch-cursor-");
    const dbPath = join(dir, "hub.db");
    const store = new HubStore({ dbPath });
    const now = "2026-12-11T12:00:00.000Z";
    const defaultCaps = {
      resumeSession: true,
      loadSession: true,
      listSessions: true,
      cancelTurn: true,
      steerTurn: false,
      requestPermission: true,
      thinkingStream: true,
      planStream: true,
      diffStream: true,
      imageInput: true,
      embeddedContext: true,
      rewindCheckpoint: false,
    };
    const machineA = {
      machineId: "m-a",
      name: "Home Mac",
      platform: "darwin",
      arch: "arm64",
      status: "online" as const,
      epochId: "epoch-a",
      machineSeq: 2,
      localCeiling: "read-only" as const,
      maxRuntimeMode: "auto-accept-edits" as const,
      mindMaxRuntimeMode: "approval-required" as const,
      allowRemoteTerminal: false,
      startedAt: now,
    };
    const projA = {
      projectId: "proj-a",
      machineId: "m-a",
      rootPath: "/Users/dev/koto",
      name: "Koto",
      createdAt: now,
      updatedAt: now,
    };
    const sessA = {
      sessionId: "sess-a",
      projectId: "proj-a",
      machineId: "m-a",
      harnessId: "antigravity" as const,
      title: "Epoch Cursor Test",
      cwd: "/Users/dev/koto",
      status: "idle" as const,
      runtimeMode: "approval-required" as const,
      interactionMode: "default" as const,
      origin: "user" as const,
      capabilities: defaultCaps,
      sessionSeq: 2,
      queuedTurnCount: 0,
      pendingRuntimeRequestCount: 0,
      harnessLoaded: false,
      createdAt: now,
      updatedAt: now,
      lastActivityAt: now,
    };

    store.applyMachineSyncHello({
      machine: machineA,
      epochId: "epoch-a",
      machineSeq: 2,
      projects: [projA],
      sessions: [sessA],
    });

    const events = [
      {
        type: "event" as const,
        channel: "events",
        event: "project.registered",
        seq: 1,
        epochId: "epoch-a",
        timestamp: now,
        payload: { project: projA },
      },
      {
        type: "event" as const,
        channel: "events",
        event: "session.created",
        seq: 2,
        epochId: "epoch-a",
        timestamp: now,
        payload: { session: sessA },
      },
      {
        type: "event" as const,
        channel: "session:sess-a",
        event: "session.user_message",
        seq: 1,
        epochId: "epoch-a",
        timestamp: now,
        payload: { sessionId: "sess-a", turnId: "t-1", text: "hello" },
      },
      {
        type: "event" as const,
        channel: "session:sess-a",
        event: "session.assistant_message",
        seq: 2,
        epochId: "epoch-a",
        timestamp: now,
        payload: { sessionId: "sess-a", turnId: "t-1", text: "world" },
      },
    ];

    const initialBatch = store.applyMachineSyncBatch({
      machineId: "m-a",
      epochId: "epoch-a",
      priority: "backfill",
      batchId: "b-init",
      events,
    });
    expect(initialBatch.result.acceptedCount).toBe(4);
    expect(initialBatch.result.ackedMachineSeq).toBe(2);
    expect(initialBatch.result.ackedSessionSeqs["sess-a"]).toBe(2);

    // Simulate `koto-hub restore` rotating Hub epochId
    store.rotateEpoch("hub-epoch-after-restore");

    // 1. First sync.hello after Hub epoch rotation resets cursor to 0 and requests full backfill
    const helloAfterRestore = store.applyMachineSyncHello({
      machine: machineA,
      epochId: "epoch-a",
      machineSeq: 2,
      projects: [projA],
      sessions: [sessA],
    });
    expect(helloAfterRestore.result.needsFullBackfill).toBe(true);
    expect(helloAfterRestore.result.ackedMachineSeq).toBe(0);

    // 2. Machine replays all already-ingested events -> duplicates STILL advance cursors
    const replayBatch = store.applyMachineSyncBatch({
      machineId: "m-a",
      epochId: "epoch-a",
      priority: "backfill",
      batchId: "b-replay",
      events,
    });
    expect(replayBatch.result.acceptedCount).toBe(0);
    expect(replayBatch.result.duplicateCount).toBe(4);
    expect(replayBatch.result.ackedMachineSeq).toBe(2);
    expect(replayBatch.result.ackedSessionSeqs["sess-a"]).toBe(2);

    // 3. Subsequent sync.hello returns the updated cursor and does NOT force full backfill
    const nextHello = store.applyMachineSyncHello({
      machine: machineA,
      epochId: "epoch-a",
      machineSeq: 2,
      projects: [projA],
      sessions: [sessA],
    });
    expect(nextHello.result.needsFullBackfill).toBe(false);
    expect(nextHello.result.ackedMachineSeq).toBe(2);
    expect(nextHello.result.ackedSessionSeqs["sess-a"]).toBe(2);

    store.close();
  });

  it("emits only a single machine.status_changed hubSeq event when sync batch carries both machine state and draining event", () => {
    const dir = makeTempDir("koto-hub-drain-dedup-");
    const dbPath = join(dir, "hub.db");
    const store = new HubStore({ dbPath });
    const now = "2026-12-11T12:00:00.000Z";
    const onlineMachine = {
      machineId: "m-drain",
      name: "Drain Mac",
      platform: "darwin",
      arch: "arm64",
      status: "online" as const,
      epochId: "epoch-d",
      machineSeq: 1,
      localCeiling: "read-only" as const,
      maxRuntimeMode: "auto-accept-edits" as const,
      mindMaxRuntimeMode: "approval-required" as const,
      allowRemoteTerminal: false,
      startedAt: now,
    };
    const drainingMachine = { ...onlineMachine, status: "draining" as const, machineSeq: 2 };

    store.applyMachineSyncHello({
      machine: onlineMachine,
      epochId: "epoch-d",
      machineSeq: 1,
      projects: [],
      sessions: [],
    });

    const drainBatch = store.applyMachineSyncBatch({
      machineId: "m-drain",
      epochId: "epoch-d",
      priority: "live",
      batchId: "drain-1",
      machine: drainingMachine,
      events: [
        {
          type: "event",
          channel: "events",
          event: "machine.status_changed",
          seq: 2,
          epochId: "epoch-d",
          timestamp: now,
          payload: { machine: drainingMachine },
        },
      ],
    });

    const statusChangedEvents = drainBatch.broadcastEvents.filter(
      (ev) => ev.event === "machine.status_changed",
    );
    expect(statusChangedEvents).toHaveLength(1);
    expect(store.getMachine("m-drain")?.status).toBe("draining");

    store.close();
  });

  it("persists and cleans up bidirectional mind_task_links", () => {
    const dbPath = join(makeTempDir("koto-hub-links-"), "hub.db");
    const store = new HubStore({ dbPath });

    const link1 = store.upsertMindTaskLink({
      taskId: "task-a",
      mindSessionId: "mind-1",
      taskTitle: "Task A",
      nowMs: 1_700_000_000_000,
    });
    expect(link1.taskUri).toBe("koto://kanban/task-a");

    store.upsertMindTaskLink({
      taskId: "task-a",
      mindSessionId: "mind-2",
      taskTitle: "Task A",
      nowMs: 1_700_000_005_000,
    });
    store.upsertMindTaskLink({
      taskId: "task-b",
      mindSessionId: "mind-1",
      taskTitle: "Task B",
      nowMs: 1_700_000_010_000,
    });

    expect(store.listLinkedMindSessionIds("task-a")).toEqual(["mind-2", "mind-1"]);
    expect(store.listLinkedTaskIds("mind-1")).toEqual(["task-b", "task-a"]);

    store.deleteLinksForMindSession("mind-2");
    expect(store.listLinkedMindSessionIds("task-a")).toEqual(["mind-1"]);

    store.deleteLinksForTask("task-a");
    expect(store.listLinkedMindSessionIds("task-a")).toEqual([]);
    expect(store.listLinkedTaskIds("mind-1")).toEqual(["task-b"]);

    store.close();
  });

  it("migrates v14 apns_device_tokens to v15, persists preferences/pushToStartToken/liveActivities, cleans up on revokeDevice, and builds sorted activity aggregate", () => {
    const dbPath = join(makeTempDir("koto-hub-apns-v15-"), "hub.db");
    const store = new HubStore({ dbPath });
    expect(HUB_DB_SCHEMA_VERSION).toBeGreaterThanOrEqual(15);

    const enrolled = store.consumeEnrollCode({
      code: store.issueEnrollCode({ role: "client", issuedBy: "cli" }).code,
      role: "client",
      deviceName: "iPhone 17 Pro",
      platform: "ios",
      arch: "arm64",
    });
    const deviceId = enrolled.device.deviceId;

    const deviceToken = "aa".repeat(32);
    const pushToStartToken = "bb".repeat(32);
    const activityPushToken = "cc".repeat(32);

    const reg1 = store.registerApnsDeviceToken({
      deviceId,
      deviceToken,
      environment: "sandbox",
      bundleId: "dev.koto.ios",
      pushToStartToken,
      preferences: {
        notificationsEnabled: true,
        onlyWhenNeeded: true,
        liveActivitiesEnabled: true,
      },
      nowMs: 1_700_000_000_000,
    });
    expect(reg1.pushToStartToken).toBe(pushToStartToken);
    expect(reg1.preferences).toEqual({
      notificationsEnabled: true,
      onlyWhenNeeded: true,
      liveActivitiesEnabled: true,
    });

    // Re-registering without pushToStartToken or preferences preserves stored values
    const reg2 = store.registerApnsDeviceToken({
      deviceId,
      deviceToken,
      environment: "sandbox",
      bundleId: "dev.koto.ios",
      appVersion: "1.1.0",
      nowMs: 1_700_000_010_000,
    });
    expect(reg2.pushToStartToken).toBe(pushToStartToken);
    expect(reg2.preferences?.onlyWhenNeeded).toBe(true);

    // Live Activity token registration & retrieval
    const la = store.registerApnsLiveActivity({
      deviceId,
      activityPushToken,
      activityId: "act-1",
      environment: "sandbox",
      bundleId: "dev.koto.ios",
      nowMs: 1_700_000_020_000,
    });
    expect(la.activityPushToken).toBe(activityPushToken);
    expect(store.getApnsLiveActivity(deviceId)?.activityId).toBe("act-1");
    expect(store.listActiveApnsLiveActivities()).toHaveLength(1);

    // Revoking device cleans up both device tokens and live activities
    expect(store.revokeDevice(deviceId)).toBe(true);
    expect(store.listActiveApnsDeviceTokens(deviceId)).toHaveLength(0);
    expect(store.getApnsLiveActivity(deviceId)).toBeUndefined();
    expect(store.listActiveApnsLiveActivities()).toHaveLength(0);

    // Activity snapshot priority ordering & settled exclusion
    const baseMs = Date.parse("2026-12-25T08:00:00.000Z");
    const baseIso = new Date(baseMs).toISOString();
    const machine = {
      machineId: "m-act",
      name: "Mac Studio",
      platform: "darwin",
      arch: "arm64",
      status: "online" as const,
      epochId: "ep-1",
      machineSeq: 1,
      localCeiling: "approve-required" as const,
      maxRuntimeMode: "auto-accept-edits" as const,
      mindMaxRuntimeMode: "approval-required" as const,
      allowRemoteTerminal: false,
      startedAt: baseIso,
    };
    const project = {
      projectId: "proj-1",
      machineId: "m-act",
      name: "Koto",
      rootPath: "/Users/dev/Koto",
      repoIdentity: "github.com/youranreus/Koto",
      defaultBranch: "master",
      authorizationLevel: "approve-required" as const,
      createdAt: baseIso,
      updatedAt: baseIso,
    };
    const makeSession = (
      id: string,
      title: string,
      status: "running" | "failed" | "idle" | "settled",
      offsetMs: number,
    ) => ({
      sessionId: id,
      projectId: "proj-1",
      machineId: "m-act",
      harnessId: "codex" as const,
      title,
      cwd: "/Users/dev/Koto",
      status,
      runtimeMode: "approval-required" as const,
      interactionMode: "default" as const,
      origin: "user" as const,
      capabilities: {
        resumeSession: true,
        loadSession: true,
        listSessions: true,
        cancelTurn: true,
        steerTurn: true,
        requestPermission: true,
        thinkingStream: true,
        planStream: true,
        diffStream: true,
        imageInput: true,
        embeddedContext: true,
        rewindCheckpoint: false,
      },
      sessionSeq: 1,
      queuedTurnCount: 0,
      pendingRuntimeRequestCount: 0,
      harnessLoaded: true,
      createdAt: baseIso,
      updatedAt: new Date(baseMs + offsetMs).toISOString(),
      lastActivityAt: new Date(baseMs + offsetMs).toISOString(),
    });

    store.applyMachineSyncHello(
      {
        machine,
        epochId: "ep-1",
        machineSeq: 1,
        projects: [project],
        sessions: [
          makeSession("s-running", "运行会话", "running", 1_000),
          makeSession("s-failed", "失败会话", "failed", 2_000),
          makeSession("s-settled", "已归档完成", "settled", 3_000),
        ],
      },
      baseMs + 5_000,
    );

    const aggregate = store.buildApnsActivityAggregateState(baseMs + 10_000);
    expect(aggregate.activeCount).toBe(1);
    // Priority: failed (1) before running (2); settled excluded
    expect(aggregate.activities.map((r) => [r.sessionId, r.phase, r.statusLabel])).toEqual([
      ["s-failed", "failed", "失败"],
      ["s-running", "running", "运行中"],
    ]);

    store.close();
  });

  it("upgrades an existing v14 database with apns_device_tokens rows to v15 preserving tokens with default notification preferences", () => {
    const dbPath = join(makeTempDir("koto-hub-v14-upgrade-"), "hub.db");
    const initial = new HubStore({ dbPath });
    const client = initial.consumeEnrollCode({
      code: initial.issueEnrollCode({ role: "client", issuedBy: "cli" }).code,
      role: "client",
      deviceName: "Legacy iPhone",
      platform: "ios",
      arch: "arm64",
    });
    initial.close();

    // Downgrade schema to simulate a pre-v15 database with a legacy apns_device_tokens row
    const raw = new DatabaseSync(dbPath);
    raw.exec(`
      DROP TABLE IF EXISTS apns_live_activities;
      DROP TABLE IF EXISTS session_activity_states;
      DROP TABLE IF EXISTS apns_device_tokens;
      CREATE TABLE apns_device_tokens (
        device_token TEXT PRIMARY KEY,
        device_id TEXT NOT NULL,
        environment TEXT NOT NULL,
        bundle_id TEXT,
        app_version TEXT,
        registered_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      INSERT INTO apns_device_tokens (
        device_token, device_id, environment, bundle_id, app_version, registered_at, updated_at
      ) VALUES (
        '${"ef".repeat(32)}',
        '${client.device.deviceId}',
        'sandbox',
        'dev.koto.ios',
        '1.0.2',
        '2026-12-20T00:00:00.000Z',
        '2026-12-20T00:00:00.000Z'
      );
      PRAGMA user_version = 14;
    `);
    raw.close();

    const upgraded = new HubStore({ dbPath });
    try {
      const tokens = upgraded.listActiveApnsDeviceTokens(client.device.deviceId);
      expect(tokens).toHaveLength(1);
      expect(tokens[0]?.deviceToken).toBe("ef".repeat(32));
      expect(tokens[0]?.pushToStartToken).toBeUndefined();
      expect(tokens[0]?.preferences).toEqual({
        notificationsEnabled: true,
        onlyWhenNeeded: false,
        liveActivitiesEnabled: true,
      });
      // v16 migration backfills apns_device_push_profiles and preserves it even if deviceToken is deleted
      expect(upgraded.getApnsDevicePushProfile(client.device.deviceId)).toMatchObject({
        deviceId: client.device.deviceId,
        environment: "sandbox",
        bundleId: "dev.koto.ios",
        preferences: {
          notificationsEnabled: true,
          onlyWhenNeeded: false,
          liveActivitiesEnabled: true,
        },
      });
      expect(upgraded.deleteApnsDeviceToken("ef".repeat(32))).toBe(true);
      expect(upgraded.listActiveApnsDeviceTokens(client.device.deviceId)).toHaveLength(0);
      expect(upgraded.getApnsDevicePushProfile(client.device.deviceId)).toBeDefined();
    } finally {
      upgraded.close();
    }
  });
});
