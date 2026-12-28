import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CodingSession, EventFrame, Project, SessionSnapshot } from "@koto/protocol";
import { describe, expect, it } from "vitest";
import {
  FileLocalStorage,
  fetchHubTranscriptPage,
  LocalClient,
  type LocalConnection,
} from "./index.ts";

const now = "2026-12-28T00:00:00.000Z";
const project: Project = {
  projectId: "p",
  machineId: "m1",
  name: "Koto",
  rootPath: "/repo",
  createdAt: now,
  updatedAt: now,
};
const baseSession: CodingSession = {
  sessionId: "s1",
  machineId: "m1",
  projectId: "p",
  harnessId: "claude",
  title: "Long session",
  status: "idle",
  origin: "user",
  runtimeMode: "approval-required",
  interactionMode: "default",
  cwd: "/repo",
  harnessLoaded: true,
  queuedTurnCount: 0,
  pendingRuntimeRequestCount: 0,
  capabilities: {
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
  },
  sessionSeq: 650,
  createdAt: now,
  updatedAt: now,
  lastActivityAt: now,
};

function makeEvent(seq: number): EventFrame {
  return {
    type: "event",
    channel: "session:s1",
    event: "session.user_message",
    seq,
    epochId: "epoch-1",
    timestamp: now,
    payload: { sessionId: "s1", turnId: `t${seq}`, text: `msg-${seq}` },
  };
}

describe("LocalClient history paging and bounded disk cache", () => {
  it("prepends older pages in memory while capping persisted disk history to 500 events", async () => {
    const dir = mkdtempSync(join(tmpdir(), "koto-paging-"));
    const storage = new FileLocalStorage(dir);
    const all = Array.from({ length: 650 }, (_, i) => makeEvent(i + 1));
    const snapshot: SessionSnapshot = {
      epochId: "epoch-1",
      sessionSeq: 650,
      session: baseSession,
      queuedTurns: [],
      pendingRuntimeRequests: [],
      recentEvents: all.slice(450), // seq 451..650
      generatedAt: now,
    };

    const conn: LocalConnection = {
      machineId: "m1",
      epochId: "epoch-1",
      connected: true,
      request: async (method) => {
        if (method === "project.list")
          return { projects: [project], epochId: "epoch-1", machineSeq: 1 };
        if (method === "session.list")
          return { sessions: [baseSession], epochId: "epoch-1", machineSeq: 1 };
        throw new Error(`unexpected ${method}`);
      },
      loadOlderEvents: async (_sessionId, beforeSeq) => {
        const start = Math.max(0, beforeSeq - 1 - 250);
        const end = beforeSeq - 1;
        return {
          epochId: "epoch-1",
          events: all.slice(start, end),
          hasMore: start > 0,
        };
      },
      subscribe: async (_id, _onFrame, onSnapshot) => {
        onSnapshot(snapshot);
        return () => {};
      },
      onClose: () => () => {},
      close: () => {},
    };

    const client = new LocalClient({ storage });
    await client.connect(conn);
    await client.requestSessions();
    await client.selectSession("s1");

    expect(client.snapshot().events).toHaveLength(200);
    expect(client.snapshot().oldestSeq).toBe(451);
    expect(client.snapshot().historyTruncated).toBe(true);

    // Load page 1 (201..450)
    expect(await client.loadOlderHistory()).toBe(true);
    expect(client.snapshot().events).toHaveLength(450);
    expect(client.snapshot().oldestSeq).toBe(201);
    expect(client.snapshot().historyTruncated).toBe(true);

    // Load page 2 (1..200) -> complete in memory (650 events)
    expect(await client.loadOlderHistory()).toBe(true);
    expect(client.snapshot().events).toHaveLength(650);
    expect(client.snapshot().oldestSeq).toBe(1);
    expect(client.snapshot().historyTruncated).toBe(false);

    // Disk cache only persists the latest 500 events (seq 151..650).
    const persisted = storage.history.load("s1");
    expect(persisted?.events).toHaveLength(500);
    expect(persisted?.events[0]?.seq).toBe(151);
    expect(persisted?.events.at(-1)?.seq).toBe(650);
  });

  it("discards an in-flight older page if a resync snapshot replaces the feed boundary", async () => {
    const deferred = Promise.withResolvers<{
      epochId: string;
      events: EventFrame[];
      hasMore: boolean;
    }>();
    let emitSnapshot: ((snap: SessionSnapshot) => void) | undefined;
    const all = Array.from({ length: 300 }, (_, i) => makeEvent(i + 1));

    const conn: LocalConnection = {
      machineId: "m1",
      epochId: "epoch-1",
      connected: true,
      request: async (method) => {
        if (method === "project.list")
          return { projects: [project], epochId: "epoch-1", machineSeq: 1 };
        if (method === "session.list")
          return {
            sessions: [{ ...baseSession, sessionSeq: 300 }],
            epochId: "epoch-1",
            machineSeq: 1,
          };
        throw new Error(`unexpected ${method}`);
      },
      loadOlderEvents: () => deferred.promise,
      subscribe: async (_id, _onFrame, onSnapshot) => {
        emitSnapshot = onSnapshot;
        onSnapshot({
          epochId: "epoch-1",
          sessionSeq: 300,
          session: { ...baseSession, sessionSeq: 300 },
          queuedTurns: [],
          pendingRuntimeRequests: [],
          recentEvents: all.slice(100), // 101..300
          generatedAt: now,
        });
        return () => {};
      },
      onClose: () => () => {},
      close: () => {},
    };

    const client = new LocalClient({ storage: { load: () => undefined, save: () => {} } });
    await client.connect(conn);
    await client.requestSessions();
    await client.selectSession("s1");

    const pendingLoad = client.loadOlderHistory();
    expect(client.snapshot().historyLoading).toBe(true);

    // Resync snapshot arrives mid-flight with a shifted boundary (151..300).
    emitSnapshot?.({
      epochId: "epoch-1",
      sessionSeq: 300,
      session: { ...baseSession, sessionSeq: 300 },
      queuedTurns: [],
      pendingRuntimeRequests: [],
      recentEvents: all.slice(150),
      generatedAt: now,
    });

    deferred.resolve({ epochId: "epoch-1", events: all.slice(0, 100), hasMore: false });
    expect(await pendingLoad).toBe(false);
    expect(client.snapshot().events[0]?.seq).toBe(101);
    expect(client.snapshot().events).toHaveLength(200);
  });

  it("loads offline remote history via Hub transcript and flags unsynced gaps", async () => {
    // Hub only has seq 1..50 and 90..100 synced (gap 51..89).
    const hubEntries = [
      ...Array.from({ length: 50 }, (_, i) => i + 1),
      ...Array.from({ length: 11 }, (_, i) => i + 90),
    ].map((seq) => ({
      sessionId: "s1",
      machineId: "m1",
      sessionSeq: seq,
      epochId: "epoch-1",
      event: "session.user_message",
      payload: { sessionId: "s1", text: `h-${seq}` },
      timestamp: now,
    }));
    const hubRequest = async (method: string, params: Record<string, unknown>) => {
      expect(method).toBe("hub.session.transcript");
      const afterSeq = typeof params.afterSeq === "number" ? params.afterSeq : undefined;
      const beforeSeq = typeof params.beforeSeq === "number" ? params.beforeSeq : undefined;
      const offset = typeof params.offset === "number" ? params.offset : 0;
      const limit = typeof params.limit === "number" ? params.limit : 50;
      const filtered = hubEntries.filter(
        (e) =>
          (afterSeq === undefined || e.sessionSeq > afterSeq) &&
          (beforeSeq === undefined || e.sessionSeq < beforeSeq),
      );
      const page = filtered.slice(offset, offset + limit);
      return {
        sessionId: "s1",
        machineId: "m1",
        entries: page,
        totalCount: filtered.length,
        hasMore: offset + page.length < filtered.length,
      };
    };

    const initial = await fetchHubTranscriptPage(hubRequest, {
      sessionId: "s1",
      machineId: "m1",
      expectedSessionSeq: 100,
      limit: 10,
    });
    expect(initial?.events.map((e) => e.seq)).toEqual([91, 92, 93, 94, 95, 96, 97, 98, 99, 100]);
    expect(initial?.hasMore).toBe(true);
    expect(initial?.incomplete).toBe(false);

    const older = await fetchHubTranscriptPage(hubRequest, {
      sessionId: "s1",
      machineId: "m1",
      epochId: "epoch-1",
      beforeSeq: 91,
      limit: 20,
    });
    // seq 90 is in fast window [71..90], detects gap vs 20 requested entries -> incomplete: true.
    expect(older?.events.map((e) => e.seq)).toEqual([90]);
    expect(older?.incomplete).toBe(true);
    expect(older?.hasMore).toBe(true);

    // Next page beforeSeq=90 finds fast window [70..89] empty, falls back to probe and returns 31..50!
    const acrossGap = await fetchHubTranscriptPage(hubRequest, {
      sessionId: "s1",
      machineId: "m1",
      epochId: "epoch-1",
      beforeSeq: 90,
      limit: 20,
    });
    expect(acrossGap?.events[0]?.seq).toBe(31);
    expect(acrossGap?.events.at(-1)?.seq).toBe(50);
    expect(acrossGap?.incomplete).toBe(true);
    expect(acrossGap?.hasMore).toBe(true);
  });
});
