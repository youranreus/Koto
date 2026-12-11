import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { parseTarZstBuffer } from "../apps/hub/src/archive-tar-zst.ts";
import { runHubBackup, runHubRestore } from "../apps/hub/src/backup-restore.ts";
import { HubDaemon } from "../apps/hub/src/daemon.ts";
import { HubStore } from "../apps/hub/src/store.ts";
import { MachineDaemon } from "../apps/machine/src/daemon.ts";
import type {
  HarnessAdapter,
  HarnessCreateSessionInput,
  HarnessPromptCallbacks,
  HarnessPromptInput,
  HarnessPromptResult,
  HarnessResumeSessionInput,
  HarnessSessionHandle,
} from "../apps/machine/src/harness/adapter.ts";
import { enrollMachineWithHub } from "../apps/machine/src/hub-credentials.ts";
import type {
  EventFrame,
  HarnessCapabilities,
  HubSearchResult,
  HubSessionsListResult,
  HubSessionTranscriptResult,
  ResFrame,
  SessionCreateResult,
} from "../packages/protocol/src/index.ts";
import { hubResyncRequiredPayloadSchema } from "../packages/protocol/src/index.ts";
import {
  EVENTS_CHANNEL,
  type StreamMux,
  WssOutboundAdapter,
} from "../packages/transport/src/index.ts";

const FAKE_CAPABILITIES: HarnessCapabilities = {
  resumeSession: true,
  loadSession: true,
  listSessions: false,
  cancelTurn: true,
  steerTurn: false,
  requestPermission: false,
  thinkingStream: true,
  planStream: false,
  diffStream: true,
  imageInput: false,
  embeddedContext: false,
  rewindCheckpoint: false,
};

function createFakeHarnessAdapter(): HarnessAdapter {
  let counter = 0;
  const loadedSessions = new Set<string>();

  return {
    harnessId: "antigravity",
    getDefaultCapabilities: () => FAKE_CAPABILITIES,
    async probe() {
      return {
        status: "ready",
        models: [{ id: "fake-model", name: "Fake Model", supportedThinkingLevels: [] }],
        capabilities: FAKE_CAPABILITIES,
      };
    },
    async createSession(input: HarnessCreateSessionInput): Promise<HarnessSessionHandle> {
      counter += 1;
      loadedSessions.add(input.sessionId);
      return {
        harnessId: "antigravity",
        harnessSessionId: `dr-sess-${counter}`,
        capabilities: FAKE_CAPABILITIES,
      };
    },
    async resumeSession(input: HarnessResumeSessionInput): Promise<HarnessSessionHandle> {
      loadedSessions.add(input.sessionId);
      return {
        harnessId: "antigravity",
        harnessSessionId: input.harnessSessionId,
        capabilities: FAKE_CAPABILITIES,
      };
    },
    async prompt(
      input: HarnessPromptInput,
      callbacks: HarnessPromptCallbacks,
    ): Promise<HarnessPromptResult> {
      callbacks.onTextDelta(`Reply for: ${input.prompt}`);
      return { stopReason: "end_turn" };
    },
    async cancel() {},
    async unloadSession(sessionId: string) {
      loadedSessions.delete(sessionId);
    },
    isSessionLoaded(sessionId: string) {
      return loadedSessions.has(sessionId);
    },
    async dispose() {
      loadedSessions.clear();
    },
  };
}

function initGitRepo(dir: string): void {
  mkdirSync(join(dir, "src"), { recursive: true });
  execFileSync("git", ["init", "-b", "master"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "dr@example.com"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Koto DR"], { cwd: dir });
  writeFileSync(join(dir, "src/index.ts"), "export const ok = true;\n", "utf8");
  execFileSync("git", ["add", "."], { cwd: dir });
  execFileSync("git", ["commit", "-m", "initial"], { cwd: dir });
}

function sendSubAndAwaitRes(
  mux: StreamMux,
  sub: {
    readonly id: string;
    readonly epochId?: string;
    readonly afterSeq?: number;
  },
): Promise<ResFrame> {
  return new Promise<ResFrame>((resolve, reject) => {
    const unsub = mux.onControlFrame((frame) => {
      if (frame.type === "res" && frame.id === sub.id) {
        unsub();
        resolve(frame);
      }
    });
    void mux
      .subscribe({
        id: sub.id,
        channel: EVENTS_CHANNEL,
        ...(sub.epochId !== undefined ? { epochId: sub.epochId } : {}),
        ...(sub.afterSeq !== undefined ? { afterSeq: sub.afterSeq } : {}),
      })
      .catch((err) => {
        unsub();
        reject(err);
      });
  });
}

async function waitForCondition(
  check: () => boolean | Promise<boolean>,
  timeoutMs = 10_000,
  intervalMs = 30,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(`Condition not met within ${timeoutMs}ms`);
}

describe("Hub Backup -> Mutate -> Restore (forced epochId rotation) -> Converge DR drill (#51)", () => {
  const tempDirs: string[] = [];
  const cleanups: Array<() => Promise<void> | void> = [];

  function makeTempDir(prefix: string): string {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    chmodSync(dir, 0o700);
    tempDirs.push(dir);
    return dir;
  }

  afterEach(async () => {
    for (const fn of cleanups.splice(0).reverse()) {
      try {
        await fn();
      } catch {
        // ignore cleanup error
      }
    }
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("executes full DR drill: live hot backup, post-backup writes, offline restore with forced epochId rotation, Client resync_required, and Machine automatic idempotent delta backfill", {
    timeout: 30_000,
  }, async () => {
    const root = makeTempDir("koto-dr-drill-");
    const hubDataDir = join(root, "data", "hub");
    const hermesHome = join(root, "data", "hermes");
    const machineDir = join(root, "machine-a");
    const projectDir = join(root, "repo-alpha");
    mkdirSync(hubDataDir, { recursive: true, mode: 0o700 });
    mkdirSync(hermesHome, { recursive: true, mode: 0o700 });
    initGitRepo(projectDir);

    // Seed simulated HERMES_HOME (active SQLite WAL DBs + SOUL.md + .env)
    writeFileSync(join(hermesHome, "SOUL.md"), "# Soul Pre-Backup\n", { mode: 0o600 });
    writeFileSync(join(hermesHome, ".env"), "ANTHROPIC_API_KEY=sk-ant-dr-drill-secret\n", {
      mode: 0o600,
    });
    const hermesStateDb = new DatabaseSync(join(hermesHome, "state.db"));
    hermesStateDb.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE memory_notes (id TEXT PRIMARY KEY, body TEXT NOT NULL);
      INSERT INTO memory_notes VALUES ('m1', 'pre-backup-memory');
    `);
    const hermesKanbanDb = new DatabaseSync(join(hermesHome, "kanban.db"));
    hermesKanbanDb.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE kanban_tasks (id TEXT PRIMARY KEY, title TEXT NOT NULL);
      INSERT INTO kanban_tasks VALUES ('t1', 'pre-backup-task');
    `);
    let hermesDbsClosed = false;
    cleanups.push(() => {
      if (!hermesDbsClosed) {
        hermesStateDb.close();
        hermesKanbanDb.close();
      }
    });

    // === STEP 1: Start Hub, enroll Machine + Client, push initial events & attachment ===
    const hub1 = new HubDaemon({
      dataDir: hubDataDir,
      hermesHome,
      host: "127.0.0.1",
      port: 0,
      drainTimeoutMs: 1_500,
    });
    const hub1Info = await hub1.start();
    const hubPort = hub1Info.port;
    const epochE1 = hub1Info.epochId;
    const hubId = hub1Info.hubId;
    let hub1Stopped = false;
    cleanups.push(async () => {
      if (!hub1Stopped) {
        await hub1.shutdown({ drainTimeoutMs: 1_000 });
      }
    });

    const machineEnroll = hub1.issueLocalEnrollCode({ role: "machine", label: "DR-Mac" });
    const clientEnroll = hub1.issueLocalEnrollCode({ role: "client", label: "DR-Client" });

    const enrolledMachine = await enrollMachineWithHub({
      enrollUri: machineEnroll.enrollUri,
      baseDir: machineDir,
      deviceName: "DR-Mac",
    });

    const clientEnrollRes = await fetch(`${hub1Info.httpUrl}/api/v1/enroll`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code: clientEnroll.code,
        role: "client",
        deviceName: "DR-Client",
      }),
    });
    expect(clientEnrollRes.status).toBe(200);
    const clientCreds = (await clientEnrollRes.json()) as {
      deviceId: string;
      credential: string;
      wsUrl: string;
    };

    // Start MachineDaemon with fast reconnect backoff so Step 5 auto-reconnects promptly
    const machine = new MachineDaemon({
      baseDir: machineDir,
      port: 0,
      shellCapturer: async () => ({ PATH: process.env.PATH ?? "/usr/bin:/bin" }),
      autoProbeHarnessesOnStart: false,
      harnessAdapters: new Map([["antigravity", createFakeHarnessAdapter()]]),
      hubBackoff: { initialDelayMs: 40, maxDelayMs: 150, jitterRatio: 0 },
      hubBackfillYieldMs: 0,
    });
    await machine.start();
    cleanups.push(() => machine.shutdown({ drainTimeoutMs: 1_000 }).then(() => undefined));

    await machine.waitForHubSynced(5_000);

    // Connect Client #1 & subscribe to Hub events under epoch E1
    const client1Adapter = new WssOutboundAdapter({
      url: clientCreds.wsUrl,
      allowInsecureLoopbackWs: true,
      role: "client",
      deviceId: clientCreds.deviceId,
      token: clientCreds.credential,
      autoReconnect: false,
    });
    const client1Conn = await client1Adapter.connect();
    const client1Mux = client1Conn.createStreamMux();
    cleanups.push(() => client1Adapter.close());

    const client1Events: EventFrame[] = [];
    client1Mux.onEvent((ev) => client1Events.push(ev));
    await client1Mux.subscribe({
      id: "client1-sub-e1",
      channel: EVENTS_CHANNEL,
      epochId: epochE1,
      afterSeq: 0,
    });

    // Register Project & create Session #1 + Turn #1 via real Client -> Hub -> Machine RPC
    const regProj = (await client1Mux.request(
      "project.register",
      {
        machineId: enrolledMachine.machineId,
        rootPath: projectDir,
        name: "Repo Alpha",
      },
      { clientActionId: randomUUID() },
    )) as unknown as { project: { projectId: string } };
    const projectId = regProj.project.projectId;

    const session1Created = (await client1Mux.request(
      "session.create",
      {
        machineId: enrolledMachine.machineId,
        projectId,
        harnessId: "antigravity",
        title: "Session One Pre-Backup",
      },
      { clientActionId: randomUUID() },
    )) as unknown as SessionCreateResult;
    const session1Id = session1Created.session.sessionId;

    await waitForCondition(async () => {
      const res = (await client1Mux.request("hub.sessions.list", {
        machineId: enrolledMachine.machineId,
      })) as unknown as HubSessionsListResult;
      return res.sessions.some((s) => s.sessionId === session1Id);
    });

    await client1Mux.request(
      "session.prompt",
      {
        sessionId: session1Id,
        prompt: "alpha-pre-backup-turn-one",
      },
      { clientActionId: randomUUID() },
    );

    // Wait until Turn #1 transcript & Session #1 are indexed in Hub and seen by Client #1
    await waitForCondition(async () => {
      const res = (await client1Mux.request("hub.session.transcript", {
        sessionId: session1Id,
      })) as unknown as HubSessionTranscriptResult;
      return res.entries.some((ev) => ev.text?.includes("Reply for: alpha-pre-backup-turn-one"));
    });

    // Upload an attachment blob to Hub via authenticated HTTP API
    const attUploadRes = await fetch(`${hub1Info.httpUrl}/api/v1/attachments`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${clientCreds.credential}`,
        "Content-Type": "text/plain; charset=utf-8",
        "X-Koto-Filename": "dr-evidence.txt",
        "X-Koto-Attachment-Source": "paste",
      },
      body: "pre-backup-attachment-payload",
    });
    expect(attUploadRes.status).toBe(201);
    const uploadedAtt = (await attUploadRes.json()) as {
      attachment: { attachmentId: string };
    };
    const attachmentId = uploadedAtt.attachment.attachmentId;

    const hubSeqAtBackup = hub1.getStore().getLatestSeq();
    expect(hubSeqAtBackup).toBeGreaterThan(0);

    // === STEP 2: Run live HOT backups (both default without attachments AND --include-attachments) ===
    const defaultArchivePath = join(root, "dr-default.tar.zst");
    const defaultBackup = runHubBackup({
      dataDir: hubDataDir,
      hermesHome,
      outputPath: defaultArchivePath,
      includeAttachments: false,
    });
    expect(defaultBackup.epochId).toBe(epochE1);
    expect(defaultBackup.includesAttachments).toBe(false);
    expect(
      parseTarZstBuffer(readFileSync(defaultArchivePath)).some((e) =>
        e.path.startsWith("hub/attachments/"),
      ),
    ).toBe(false);

    const fullArchivePath = join(root, "dr-with-attachments.tar.zst");
    const fullBackup = runHubBackup({
      dataDir: hubDataDir,
      hermesHome,
      outputPath: fullArchivePath,
      includeAttachments: true,
    });
    expect(fullBackup.epochId).toBe(epochE1);
    expect(fullBackup.includesAttachments).toBe(true);
    expect(fullBackup.sqliteDatabases).toContain("hub/hub.db");
    expect(fullBackup.sqliteDatabases).toContain("hermes/state.db");
    expect(fullBackup.sqliteDatabases).toContain("hermes/kanban.db");
    expect(
      parseTarZstBuffer(readFileSync(fullArchivePath)).some((e) =>
        e.path.startsWith("hub/attachments/"),
      ),
    ).toBe(true);

    // === STEP 3: Write NEW post-backup events on Machine + mutate HERMES_HOME ===
    await client1Mux.request(
      "session.prompt",
      {
        sessionId: session1Id,
        prompt: "beta-post-backup-turn-two",
      },
      { clientActionId: randomUUID() },
    );

    const session2Created = (await client1Mux.request(
      "session.create",
      {
        machineId: enrolledMachine.machineId,
        projectId,
        harnessId: "antigravity",
        title: "Session Two Post-Backup",
      },
      { clientActionId: randomUUID() },
    )) as unknown as SessionCreateResult;
    const session2Id = session2Created.session.sessionId;

    await waitForCondition(async () => {
      const res = (await client1Mux.request("hub.sessions.list", {
        machineId: enrolledMachine.machineId,
      })) as unknown as HubSessionsListResult;
      return res.sessions.some((s) => s.sessionId === session2Id);
    });

    await client1Mux.request(
      "session.prompt",
      {
        sessionId: session2Id,
        prompt: "gamma-post-backup-session-two",
      },
      { clientActionId: randomUUID() },
    );

    await waitForCondition(async () => {
      const s2 = (await client1Mux.request("hub.session.transcript", {
        sessionId: session2Id,
      })) as unknown as HubSessionTranscriptResult;
      return s2.entries.some((ev) => ev.text?.includes("Reply for: gamma-post-backup-session-two"));
    });

    const hubSeqPostBackup = hub1.getStore().getLatestSeq();
    expect(hubSeqPostBackup).toBeGreaterThan(hubSeqAtBackup);

    // Also mutate HERMES_HOME after backup
    hermesStateDb.exec("INSERT INTO memory_notes VALUES ('m2', 'post-backup-memory');");
    hermesKanbanDb.exec("INSERT INTO kanban_tasks VALUES ('t2', 'post-backup-task');");
    writeFileSync(join(hermesHome, "SOUL.md"), "# Soul Post-Backup Mutated\n", { mode: 0o600 });

    // Capture Client #1's last seen hubSeq before Hub goes down
    const clientLastSeqUnderE1 = Math.max(
      hubSeqPostBackup,
      client1Events.reduce((max, ev) => Math.max(max, ev.seq), 0),
    );
    await client1Adapter.close();

    // Verify restore refuses while Hub is still live
    expect(() =>
      runHubRestore({
        archivePath: fullArchivePath,
        dataDir: hubDataDir,
        hermesHome,
      }),
    ).toThrow(/running|lock|stop/i);

    // === STEP 4: Stop Hub, run offline `koto-hub restore`, verify forced epochId rotation ===
    await hub1.shutdown({ drainTimeoutMs: 1_500 });
    hub1Stopped = true;
    hermesStateDb.close();
    hermesKanbanDb.close();
    hermesDbsClosed = true;

    const restoreResult = runHubRestore({
      archivePath: fullArchivePath,
      dataDir: hubDataDir,
      hermesHome,
    });
    const epochE2 = restoreResult.newEpochId;
    expect(restoreResult.hubId).toBe(hubId);
    expect(restoreResult.previousEpochId).toBe(epochE1);
    expect(epochE2).not.toBe(epochE1);

    // Inspect restored state BEFORE restarting Hub: strictly pre-Step 3 snapshot + rotated epochId
    const preRestartStore = new HubStore({ dbPath: join(hubDataDir, "hub.db") });
    try {
      expect(preRestartStore.getEpochId()).toBe(epochE2);
      expect(preRestartStore.getLatestSeq()).toBe(0);
      expect(preRestartStore.getSession(session1Id)).toBeDefined();
      expect(preRestartStore.getSession(session2Id)).toBeUndefined();
    } finally {
      preRestartStore.close();
    }

    // Verify HERMES_HOME rolled back to exact backup point with hardened permissions
    expect(readFileSync(join(hermesHome, "SOUL.md"), "utf8")).toBe("# Soul Pre-Backup\n");
    expect(statSync(join(hermesHome, ".env")).mode & 0o777).toBe(0o600);

    const checkStateDb = new DatabaseSync(join(hermesHome, "state.db"), { readOnly: true });
    try {
      const notes = checkStateDb.prepare("SELECT id FROM memory_notes ORDER BY id").all() as Array<{
        id: string;
      }>;
      expect(notes.map((n) => n.id)).toEqual(["m1"]);
    } finally {
      checkStateDb.close();
    }

    const checkKanbanDb = new DatabaseSync(join(hermesHome, "kanban.db"), { readOnly: true });
    try {
      const tasks = checkKanbanDb
        .prepare("SELECT id FROM kanban_tasks ORDER BY id")
        .all() as Array<{ id: string }>;
      expect(tasks.map((t) => t.id)).toEqual(["t1"]);
    } finally {
      checkKanbanDb.close();
    }

    // === STEP 5: Restart Hub on same port; verify Client resync_required & Machine delta backfill ===
    const hub2 = new HubDaemon({
      dataDir: hubDataDir,
      hermesHome,
      host: "127.0.0.1",
      port: hubPort,
      drainTimeoutMs: 1_500,
    });
    const hub2Info = await hub2.start();
    cleanups.push(() => hub2.shutdown({ drainTimeoutMs: 1_000 }).then(() => undefined));
    expect(hub2Info.hubId).toBe(hubId);
    expect(hub2Info.epochId).toBe(epochE2);

    // Reconnect Client carrying stale epochId=E1 & afterSeq=clientLastSeqUnderE1
    const client2Adapter = new WssOutboundAdapter({
      url: clientCreds.wsUrl,
      allowInsecureLoopbackWs: true,
      role: "client",
      deviceId: clientCreds.deviceId,
      token: clientCreds.credential,
      autoReconnect: false,
    });
    const client2Conn = await client2Adapter.connect();
    const client2Mux = client2Conn.createStreamMux();
    cleanups.push(() => client2Adapter.close());

    const client2Events: EventFrame[] = [];
    client2Mux.onEvent((ev) => client2Events.push(ev));

    const resyncRes = await sendSubAndAwaitRes(client2Mux, {
      id: "client2-sub-stale-e1",
      epochId: epochE1,
      afterSeq: clientLastSeqUnderE1,
    });
    expect(resyncRes.ok).toBe(false);
    expect(resyncRes.error?.code).toBe("resync_required");
    const resyncPayload = hubResyncRequiredPayloadSchema.parse(resyncRes.error?.details);
    expect(resyncPayload.reason).toBe("epoch_mismatch");
    expect(resyncPayload.expectedEpochId).toBe(epochE2);
    expect(resyncPayload.requestedEpochId).toBe(epochE1);
    expect(resyncPayload.snapshot.epochId).toBe(epochE2);

    // Wait for online Machine to auto-reconnect, detect rotated epochId=E2 (needsFullBackfill: true),
    // and idempotently backfill all post-backup delta events!
    await waitForCondition(async () => {
      const stats = machine.getHubSyncClient()?.getStats();
      if (stats?.lastHubEpochId !== epochE2 || machine.getHubSyncClient()?.isSynced !== true) {
        return false;
      }
      const sessionsList = (await client2Mux.request("hub.sessions.list", {
        machineId: enrolledMachine.machineId,
      })) as HubSessionsListResult;
      const hasS1 = sessionsList.sessions.some((s) => s.sessionId === session1Id);
      const hasS2 = sessionsList.sessions.some((s) => s.sessionId === session2Id);
      if (!hasS1 || !hasS2) {
        return false;
      }
      const s1Tx = (await client2Mux.request("hub.session.transcript", {
        sessionId: session1Id,
      })) as unknown as HubSessionTranscriptResult;
      const s2Tx = (await client2Mux.request("hub.session.transcript", {
        sessionId: session2Id,
      })) as unknown as HubSessionTranscriptResult;
      return (
        s1Tx.entries.some((ev) => ev.text?.includes("Reply for: beta-post-backup-turn-two")) &&
        s2Tx.entries.some((ev) => ev.text?.includes("Reply for: gamma-post-backup-session-two"))
      );
    }, 12_000);

    // Verify Machine tracked the new Hub epochId and executed backfill batches
    const syncClient = machine.getHubSyncClient();
    expect(syncClient).not.toBeNull();
    const syncStats = syncClient?.getStats();
    expect(syncStats?.lastHubEpochId).toBe(epochE2);
    expect(syncStats?.backfillBatchesSent ?? 0).toBeGreaterThanOrEqual(1);

    // Verify ZERO lost events and ZERO duplicates on Session #1 transcript (pre-backup + post-backup)
    const s1Transcript = (await client2Mux.request("hub.session.transcript", {
      sessionId: session1Id,
    })) as unknown as HubSessionTranscriptResult;
    const s1Seqs = s1Transcript.entries.map((e) => e.sessionSeq);
    expect(new Set(s1Seqs).size).toBe(s1Seqs.length); // Zero duplicates!
    const preBackupReplies = s1Transcript.entries.filter((e) =>
      e.text?.includes("Reply for: alpha-pre-backup-turn-one"),
    );
    const postBackupReplies = s1Transcript.entries.filter((e) =>
      e.text?.includes("Reply for: beta-post-backup-turn-two"),
    );
    expect(preBackupReplies).toHaveLength(1);
    expect(postBackupReplies).toHaveLength(1);

    // Verify Session #2 transcript converged with ZERO duplicates
    const s2Transcript = (await client2Mux.request("hub.session.transcript", {
      sessionId: session2Id,
    })) as unknown as HubSessionTranscriptResult;
    const s2Seqs = s2Transcript.entries.map((e) => e.sessionSeq);
    expect(new Set(s2Seqs).size).toBe(s2Seqs.length);
    expect(
      s2Transcript.entries.filter((e) =>
        e.text?.includes("Reply for: gamma-post-backup-session-two"),
      ),
    ).toHaveLength(1);

    // Verify Hub FTS5 search indexes both pre-backup & post-backup turns after convergence
    const preSearch = (await client2Mux.request("hub.search", {
      query: "alpha-pre-backup-turn-one",
    })) as HubSearchResult;
    expect(preSearch.hits.some((h) => h.sessionId === session1Id)).toBe(true);

    const postSearch = (await client2Mux.request("hub.search", {
      query: "gamma-post-backup-session-two",
    })) as HubSearchResult;
    expect(postSearch.hits.some((h) => h.sessionId === session2Id)).toBe(true);

    // Verify Client #2 received live events strictly tagged with new epochId=E2 (never E1!)
    for (const ev of client2Events) {
      expect(ev.epochId).toBe(epochE2);
    }

    // Verify restored attachment blob is downloadable from restarted Hub
    const attDownloadRes = await fetch(`${hub2Info.httpUrl}/api/v1/attachments/${attachmentId}`, {
      headers: { Authorization: `Bearer ${clientCreds.credential}` },
    });
    expect(attDownloadRes.status).toBe(200);
    expect(await attDownloadRes.text()).toBe("pre-backup-attachment-payload");
  });
});
