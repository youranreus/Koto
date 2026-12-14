import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type KanbanTask,
  type MachineState,
  MIND_MAX_REFERENCES_PER_MESSAGE,
  type Project,
} from "@koto/protocol";
import {
  createKotoError,
  KotoTransportError,
  type StreamMux,
  type TransportConnection,
} from "@koto/transport";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MachineProxyRouter } from "../machine-proxy.ts";
import { HubStore } from "../store.ts";
import { HubInternalLoopbackServer } from "./internal-loopback-server.ts";
import { HUB_MCP_READ_ONLY_TOOL_NAMES } from "./mcp-server.ts";
import { canonicalizeMindPinInput, resolveMindContextReferences } from "./reference-resolver.ts";
import { buildHubSituationSnapshot } from "./situation.ts";

const defaultCaps = {
  resumeSession: true,
  loadSession: true,
  listSessions: true,
  cancelTurn: true,
  steerTurn: false,
  requestPermission: true,
  thinkingStream: true,
  planStream: false,
  diffStream: true,
  imageInput: true,
  embeddedContext: true,
  rewindCheckpoint: false,
};

function seedCrossMachineStore(store: HubStore): {
  readonly machineOnline: MachineState;
  readonly machineOffline: MachineState;
  readonly projOnline: Project;
  readonly projOffline: Project;
} {
  const now = "2026-12-11T18:00:00.000Z";
  const machineOnline: MachineState = {
    machineId: "m-online",
    name: "Mac Studio",
    platform: "darwin",
    arch: "arm64",
    status: "online",
    epochId: "ep-on",
    machineSeq: 5,
    localCeiling: "read-only",
    effectiveAuthorizationLevel: "read-only",
    maxRuntimeMode: "auto-accept-edits",
    mindMaxRuntimeMode: "approval-required",
    allowRemoteTerminal: false,
    startedAt: now,
  };
  const machineOffline: MachineState = {
    machineId: "m-offline",
    name: "Cloud Linux",
    platform: "linux",
    arch: "x64",
    status: "online",
    epochId: "ep-off",
    machineSeq: 4,
    localCeiling: "read-only",
    effectiveAuthorizationLevel: "read-only",
    maxRuntimeMode: "auto-accept-edits",
    mindMaxRuntimeMode: "approval-required",
    allowRemoteTerminal: false,
    startedAt: now,
  };

  const projOnline: Project = {
    projectId: "proj-mac",
    machineId: "m-online",
    rootPath: "/Users/dev/koto",
    name: "Koto Mac",
    repoIdentity: "github.com/youranreus/Koto",
    defaultBranch: "master",
    createdAt: now,
    updatedAt: now,
  };
  const projOffline: Project = {
    projectId: "proj-cloud",
    machineId: "m-offline",
    rootPath: "/srv/koto",
    name: "Koto Cloud",
    repoIdentity: "github.com/youranreus/Koto",
    defaultBranch: "feat/wal",
    createdAt: now,
    updatedAt: now,
  };

  store.applyMachineSyncHello({
    machine: machineOnline,
    epochId: "ep-on",
    machineSeq: 5,
    projects: [projOnline],
    sessions: [
      {
        sessionId: "sess-run",
        projectId: "proj-mac",
        machineId: "m-online",
        harnessId: "codex",
        title: "Build Hub MCP Server",
        cwd: "/Users/dev/koto",
        branch: "master",
        status: "running",
        runtimeMode: "approval-required",
        interactionMode: "default",
        origin: "user",
        capabilities: defaultCaps,
        sessionSeq: 3,
        queuedTurnCount: 0,
        pendingRuntimeRequestCount: 0,
        harnessLoaded: true,
        createdAt: now,
        updatedAt: now,
        lastActivityAt: now,
      },
      {
        sessionId: "sess-approval",
        projectId: "proj-mac",
        machineId: "m-online",
        harnessId: "claude",
        title: "Run DB Migration",
        cwd: "/Users/dev/koto",
        branch: "feat/migrate",
        status: "awaiting_approval",
        runtimeMode: "approval-required",
        interactionMode: "default",
        origin: "user",
        capabilities: defaultCaps,
        sessionSeq: 1,
        queuedTurnCount: 0,
        pendingRuntimeRequestCount: 1,
        harnessLoaded: true,
        createdAt: now,
        updatedAt: now,
        lastActivityAt: now,
      },
      {
        sessionId: "sess-settled",
        projectId: "proj-mac",
        machineId: "m-online",
        harnessId: "antigravity",
        title: "Old Completed Refactor",
        cwd: "/Users/dev/koto",
        branch: "master",
        status: "settled",
        runtimeMode: "approval-required",
        interactionMode: "default",
        origin: "user",
        capabilities: defaultCaps,
        sessionSeq: 1,
        queuedTurnCount: 0,
        pendingRuntimeRequestCount: 0,
        harnessLoaded: false,
        createdAt: now,
        updatedAt: now,
        lastActivityAt: now,
      },
    ],
    diffSummaries: [
      {
        sessionId: "sess-run",
        machineId: "m-online",
        projectId: "proj-mac",
        diffHash: "diff-run-123",
        branch: "master",
        files: [
          {
            path: "apps/hub/src/context/mcp-server.ts",
            status: "added",
            additions: 120,
            deletions: 0,
          },
        ],
        totalAdditions: 120,
        totalDeletions: 0,
        updatedAt: now,
      },
    ],
  });

  store.applyMachineSyncBatch({
    machineId: "m-online",
    epochId: "ep-on",
    priority: "live",
    batchId: "batch-on-1",
    events: [
      {
        type: "event",
        channel: "session:sess-run",
        event: "session.user_message",
        seq: 1,
        epochId: "ep-on",
        timestamp: now,
        payload: { sessionId: "sess-run", turnId: "t1", text: "Implement loopback MCP server" },
      },
      {
        type: "event",
        channel: "session:sess-run",
        event: "session.assistant_message",
        seq: 2,
        epochId: "ep-on",
        timestamp: now,
        payload: {
          sessionId: "sess-run",
          turnId: "t1",
          text: "Implemented Streamable HTTP read-only MCP endpoint with FTS5 search.",
        },
      },
    ],
  });

  store.applyMachineSyncHello({
    machine: machineOffline,
    epochId: "ep-off",
    machineSeq: 4,
    projects: [projOffline],
    sessions: [
      {
        sessionId: "sess-failed",
        projectId: "proj-cloud",
        machineId: "m-offline",
        harnessId: "codex",
        title: "Debug SQLite WAL Checkpoint",
        cwd: "/srv/koto",
        branch: "feat/wal",
        status: "failed",
        runtimeMode: "approval-required",
        interactionMode: "default",
        origin: "user",
        capabilities: defaultCaps,
        sessionSeq: 2,
        queuedTurnCount: 0,
        pendingRuntimeRequestCount: 0,
        harnessLoaded: false,
        createdAt: now,
        updatedAt: now,
        lastActivityAt: now,
      },
    ],
    diffSummaries: [
      {
        sessionId: "sess-failed",
        machineId: "m-offline",
        projectId: "proj-cloud",
        diffHash: "diff-wal-999",
        branch: "feat/wal",
        files: [
          {
            path: "apps/hub/src/store.ts",
            status: "modified",
            additions: 18,
            deletions: 5,
          },
        ],
        totalAdditions: 18,
        totalDeletions: 5,
        updatedAt: now,
      },
    ],
  });

  store.applyMachineSyncBatch({
    machineId: "m-offline",
    epochId: "ep-off",
    priority: "live",
    batchId: "batch-off-1",
    events: [
      {
        type: "event",
        channel: "session:sess-failed",
        event: "session.user_message",
        seq: 1,
        epochId: "ep-off",
        timestamp: now,
        payload: {
          sessionId: "sess-failed",
          turnId: "t1",
          text: "Investigate WAL checkpoint stall on Linux",
        },
      },
      {
        type: "event",
        channel: "session:sess-failed",
        event: "session.assistant_message",
        seq: 2,
        epochId: "ep-off",
        timestamp: now,
        payload: {
          sessionId: "sess-failed",
          turnId: "t1",
          text: "Found busy timeout contention during checkpoint under heavy backfill.",
        },
      },
    ],
  });

  // Now mark m-offline as offline in HubStore
  store.setMachineStatus("m-offline", "offline");

  return {
    machineOnline,
    machineOffline: { ...machineOffline, status: "offline" },
    projOnline,
    projOffline,
  };
}

describe("Hub Context Situation, @koto:// Resolver, Pin Persistence, and Loopback Read-Only MCP Server (#47)", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      await fn?.();
    }
  });

  function makeStore(): HubStore {
    const dir = mkdtempSync(join(tmpdir(), "koto-ctx-test-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const store = new HubStore({ dbPath: join(dir, "hub.db") });
    cleanups.push(() => store.close());
    return store;
  }

  it("builds compact live situation snapshots covering online/offline machines, session buckets, and task counts", async () => {
    const store = makeStore();
    seedCrossMachineStore(store);

    const snapshot = await buildHubSituationSnapshot({
      store,
      getTaskSummary: () => ({
        pendingReviewCount: 2,
        inProgressCount: 1,
        scheduledCount: 1,
        openCount: 4,
        available: true,
      }),
    });

    expect(snapshot.machines.map((m) => [m.machineId, m.status])).toEqual([
      ["m-offline", "offline"],
      ["m-online", "online"],
    ]);
    // Settled session excluded; pendingApproval / attention / active properly categorized
    expect(snapshot.codingSessions.totalActiveCount).toBe(1);
    expect(snapshot.codingSessions.active[0]?.sessionId).toBe("sess-run");
    expect(snapshot.codingSessions.totalPendingApprovalCount).toBe(1);
    expect(snapshot.codingSessions.pendingApproval[0]?.sessionId).toBe("sess-approval");
    expect(snapshot.codingSessions.totalAttentionCount).toBe(1);
    expect(snapshot.codingSessions.attention[0]?.sessionId).toBe("sess-failed");
    expect(snapshot.tasks.pendingReviewCount).toBe(2);
    expect(snapshot.tasks.available).toBe(true);
  });

  it("persists mind_session_pins in SQLite and resolves explicit, inline, and pinned @koto:// references with deduplication", async () => {
    const store = makeStore();
    seedCrossMachineStore(store);

    // Canonicalize shorthand project & session URIs to canonical koto://machine/... URIs
    const pinProject = canonicalizeMindPinInput(store, { uri: "koto://project/proj-mac" });
    expect(pinProject.uri).toBe("koto://machine/m-online/project/proj-mac");
    expect(pinProject.kind).toBe("project");

    const pinSession = canonicalizeMindPinInput(store, { uri: "@koto://session/sess-failed" });
    expect(pinSession.uri).toBe("koto://machine/m-offline/project/proj-cloud/session/sess-failed");

    const added1 = store.upsertMindSessionPin({ mindSessionId: "mind-1", ...pinProject });
    expect(added1.pinnedFocus).toHaveLength(1);
    const added2 = store.upsertMindSessionPin({ mindSessionId: "mind-1", ...pinSession });
    expect(added2.pinnedFocus).toHaveLength(2);

    // Duplicate upsert keeps length 2
    const dup = store.upsertMindSessionPin({ mindSessionId: "mind-1", ...pinProject });
    expect(dup.pinnedFocus).toHaveLength(2);

    const fakeTask: KanbanTask = {
      taskId: "task-7",
      uri: "koto://kanban/task-7",
      title: "Review WAL checkpoint fix",
      description: "Verify Linux backfill latency",
      status: "review",
      priority: "high",
      labels: ["hub", "sqlite"],
      parentIds: [],
      assignee: "default",
      comments: [
        {
          commentId: "c1",
          taskId: "task-7",
          author: "user",
          body: "Needs benchmark before merge",
          createdAt: "2026-12-11T18:01:00.000Z",
        },
      ],
      linkedMindSessionIds: [],
      createdAt: "2026-12-11T17:00:00.000Z",
      updatedAt: "2026-12-11T18:01:00.000Z",
    };

    const resolved = await resolveMindContextReferences({
      store,
      text: "Check @koto://session/sess-run and @koto://kanban/task-7 plus @koto://machine/m-offline and duplicate @koto://project/proj-mac",
      explicitReferences: [
        { uri: "koto://machine/m-online/project/proj-mac/session/sess-run" },
        { uri: "koto://machine/missing-box" },
      ],
      pinnedFocus: store.listMindSessionPins("mind-1"),
      getKanbanTask: async (id) => (id === "task-7" ? fakeTask : undefined),
    });

    // Deduplicated across explicit + inline + session pins:
    // 1. sess-run (explicit), 2. missing-box (explicit/unresolved), 3. task-7 (inline),
    // 4. m-offline (inline), 5. proj-mac (inline/pin dedup), 6. sess-failed (pin)
    expect(resolved.references).toHaveLength(6);
    expect(resolved.references[0]).toMatchObject({
      canonicalUri: "koto://machine/m-online/project/proj-mac/session/sess-run",
      resolved: true,
      source: "message_explicit",
    });
    expect(resolved.references[1]).toMatchObject({
      canonicalUri: "koto://machine/missing-box",
      resolved: false,
    });
    expect(resolved.contextBlock).toContain("[Koto Focused Context References]");
    expect(resolved.contextBlock).toContain("Build Hub MCP Server");
    expect(resolved.contextBlock).toContain("diff-run-123");
    expect(resolved.contextBlock).toContain("Review WAL checkpoint fix");
    expect(resolved.contextBlock).toContain("Debug SQLite WAL Checkpoint");
    expect(resolved.contextBlock).toContain("diff-wal-999");

    // Remove & set pins cleanly
    const removed = store.removeMindSessionPin(
      "mind-1",
      "koto://machine/m-online/project/proj-mac",
    );
    expect(removed.removed).toBe(true);
    expect(removed.pinnedFocus).toHaveLength(1);

    const replaced = store.setMindSessionPins("mind-1", [
      canonicalizeMindPinInput(store, { uri: "koto://machine/m-online" }),
    ]);
    expect(replaced).toHaveLength(1);
    expect(replaced[0]?.kind).toBe("machine");

    store.deletePinsForMindSession("mind-1");
    expect(store.listMindSessionPins("mind-1")).toHaveLength(0);
  });

  it("serves loopback-only internal situation + strictly read-only MCP (offline FTS5 + online proxy + machine_disconnected + zero write/PTY tools)", async () => {
    const store = makeStore();
    seedCrossMachineStore(store);

    const proxyRouter = new MachineProxyRouter({ defaultTimeoutMs: 2_000 });
    const mockRequest = vi.fn(async (method: string, params?: Record<string, unknown>) => {
      if (method === "project.file.read") {
        return {
          projectId: params?.projectId ?? "proj-mac",
          machineId: "m-online",
          path: params?.path ?? "README.md",
          startLine: 1,
          endLine: 3,
          totalLines: 3,
          content: "line1\nline2\nline3",
          truncated: false,
          byteLength: 17,
          encoding: "utf-8",
        };
      }
      if (method === "project.git.status") {
        return {
          projectId: params?.projectId ?? "proj-mac",
          machineId: "m-online",
          cwd: "/Users/dev/koto",
          isGitRepository: true,
          branch: "master",
          upstream: "origin/master",
          ahead: 1,
          behind: 0,
          dirty: true,
          stagedCount: 1,
          unstagedCount: 0,
          untrackedCount: 0,
          entries: [],
          generatedAt: "2026-12-11T18:00:00.000Z",
        };
      }
      throw new KotoTransportError(createKotoError("not_found", `Unexpected ${method}`, false));
    });

    const onlineConn = {} as TransportConnection;
    proxyRouter.registerMachine({
      machineId: "m-online",
      connection: onlineConn,
      mux: { state: "open", request: mockRequest } as unknown as StreamMux,
      connectedAt: "2026-12-11T18:00:00.000Z",
      status: "online",
      allowRemoteTerminal: false,
    });

    const internalServer = new HubInternalLoopbackServer({
      store,
      proxyRouter,
      version: "0.1.0",
      getTaskSummary: () => ({
        pendingReviewCount: 3,
        inProgressCount: 0,
        scheduledCount: 1,
        openCount: 4,
        available: true,
      }),
    });
    const info = await internalServer.start();
    cleanups.push(() => internalServer.stop());

    expect(info.host).toBe("127.0.0.1");

    // 1. Auth & Origin gates
    expect((await fetch(info.contextUrl)).status).toBe(401);
    expect(
      (
        await fetch(info.contextUrl, {
          headers: {
            Authorization: `Bearer ${info.authToken}`,
            Origin: "https://evil.example",
          },
        })
      ).status,
    ).toBe(403);

    // 2. Internal situation endpoint
    const sitRes = await fetch(info.contextUrl, {
      headers: { Authorization: `Bearer ${info.authToken}` },
    });
    expect(sitRes.status).toBe(200);
    const sitJson = (await sitRes.json()) as {
      machines: Array<{ machineId: string; status: string }>;
      tasks: { pendingReviewCount: number };
    };
    expect(sitJson.machines).toHaveLength(2);
    expect(sitJson.tasks.pendingReviewCount).toBe(3);

    // Helper for MCP JSON-RPC calls
    let nextId = 1;
    let mcpSessionId = "";
    const mcpCall = async (method: string, params?: Record<string, unknown>) => {
      const res = await fetch(info.mcpUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${info.authToken}`,
          ...(mcpSessionId ? { "Mcp-Session-Id": mcpSessionId } : {}),
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: nextId++,
          method,
          ...(params !== undefined ? { params } : {}),
        }),
      });
      expect(res.status).toBe(200);
      const headerSid = res.headers.get("mcp-session-id");
      if (headerSid) {
        mcpSessionId = headerSid;
      }
      return (await res.json()) as {
        result?: Record<string, unknown>;
        error?: Record<string, unknown>;
      };
    };

    // 3. MCP initialize + notifications/initialized + ping
    const init = await mcpCall("initialize", { protocolVersion: "2025-03-26" });
    expect((init.result?.serverInfo as { name: string } | undefined)?.name).toBe(
      "koto-hub-readonly",
    );
    expect(mcpSessionId.length).toBeGreaterThan(0);

    const notifRes = await fetch(info.mcpUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${info.authToken}`,
        "Mcp-Session-Id": mcpSessionId,
      },
      body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    });
    expect(notifRes.status).toBe(202);

    const ping = await mcpCall("ping");
    expect(ping.result).toEqual({});

    // 4. tools/list: strictly read-only M3 catalog — ZERO write primitives, ZERO PTY tools!
    const listed = await mcpCall("tools/list");
    const tools = listed.result?.tools as Array<{
      name: string;
      annotations: { readOnlyHint: boolean; destructiveHint: boolean };
    }>;
    const toolNames = tools.map((t) => t.name);
    expect(toolNames).toEqual([...HUB_MCP_READ_ONLY_TOOL_NAMES]);
    for (const tool of tools) {
      expect(tool.annotations.readOnlyHint).toBe(true);
      expect(tool.annotations.destructiveHint).toBe(false);
      expect(tool.name).not.toMatch(
        /create|continue|handoff|interrupt|write|delete|pty|terminal|exec|shell/i,
      );
    }

    // 5. Offline tier: list machines & projects (including repoIdentity soft-aggregation)
    const machinesRes = await mcpCall("tools/call", {
      name: "koto_list_machines",
      arguments: {},
    });
    const machinesPayload = machinesRes.result?.structuredContent as {
      onlineCount: number;
      offlineCount: number;
      machines: Array<{ machineId: string }>;
    };
    expect(machinesPayload.onlineCount).toBe(1);
    expect(machinesPayload.offlineCount).toBe(1);

    const projectsRes = await mcpCall("tools/call", {
      name: "koto_list_projects",
      arguments: {},
    });
    const projectsPayload = projectsRes.result?.structuredContent as {
      projects: Array<{ projectId: string }>;
      repoGroups: Array<{ repoIdentity: string; machineIds: string[] }>;
    };
    expect(projectsPayload.projects).toHaveLength(2);
    expect(projectsPayload.repoGroups).toEqual([
      expect.objectContaining({
        repoIdentity: "github.com/youranreus/Koto",
        machineIds: ["m-offline", "m-online"],
      }),
    ]);

    // 6. Offline tier: FTS5 search with status filter (hits OFFLINE machine's failed session!)
    const ftsRes = await mcpCall("tools/call", {
      name: "koto_search_sessions",
      arguments: {
        query: "checkpoint",
        status: "failed",
      },
    });
    const ftsPayload = ftsRes.result?.structuredContent as {
      hits: Array<{ sessionId: string; status: string }>;
      totalCount: number;
    };
    expect(ftsPayload.totalCount).toBeGreaterThanOrEqual(1);
    expect(
      ftsPayload.hits.every((h) => h.sessionId === "sess-failed" && h.status === "failed"),
    ).toBe(true);

    // 7. Offline tier: paginated transcript & compact diff summary for OFFLINE machine
    const page1 = await mcpCall("tools/call", {
      name: "koto_get_session_transcript",
      arguments: { sessionId: "sess-failed", limit: 1, offset: 0 },
    });
    const page1Payload = page1.result?.structuredContent as {
      entries: Array<{ sessionSeq: number; text?: string }>;
      hasMore: boolean;
      nextAfterSeq: number;
    };
    expect(page1Payload.entries).toHaveLength(1);
    expect(page1Payload.hasMore).toBe(true);

    const page2 = await mcpCall("tools/call", {
      name: "koto_get_session_transcript",
      arguments: { sessionId: "sess-failed", afterSeq: page1Payload.nextAfterSeq, limit: 10 },
    });
    const page2Payload = page2.result?.structuredContent as {
      entries: Array<{ text?: string }>;
      hasMore: boolean;
    };
    expect(page2Payload.entries).toHaveLength(1);
    expect(page2Payload.entries[0]?.text).toContain("busy timeout contention");
    expect(page2Payload.hasMore).toBe(false);

    const diffRes = await mcpCall("tools/call", {
      name: "koto_get_session_diff_summary",
      arguments: { sessionId: "sess-failed" },
    });
    const diffPayload = diffRes.result?.structuredContent as {
      stale: boolean;
      machineStatus: string;
      summary: { diffHash: string; totalAdditions: number };
    };
    expect(diffPayload.stale).toBe(true);
    expect(diffPayload.machineStatus).toBe("offline");
    expect(diffPayload.summary.diffHash).toBe("diff-wal-999");
    expect(diffPayload.summary.totalAdditions).toBe(18);

    // 8. Online tier: file read + live git status on online Machine
    const fileRes = await mcpCall("tools/call", {
      name: "koto_read_project_file",
      arguments: { projectId: "proj-mac", path: "README.md", startLine: 1, endLine: 10 },
    });
    expect(fileRes.result?.isError).toBe(false);
    expect(
      (fileRes.result?.structuredContent as { content: string } | undefined)?.content,
    ).toContain("line1");

    const gitRes = await mcpCall("tools/call", {
      name: "koto_get_project_git_status",
      arguments: { projectId: "proj-mac" },
    });
    expect(gitRes.result?.isError).toBe(false);
    expect((gitRes.result?.structuredContent as { branch: string } | undefined)?.branch).toBe(
      "master",
    );

    // 9. Online tier against OFFLINE machine -> immediate structured `machine_disconnected` error!
    const offlineFileRes = await mcpCall("tools/call", {
      name: "koto_read_project_file",
      arguments: { projectId: "proj-cloud", path: "apps/hub/src/store.ts" },
    });
    expect(offlineFileRes.result?.isError).toBe(true);
    expect(
      (offlineFileRes.result?.structuredContent as { error: { code: string } } | undefined)?.error
        .code,
    ).toBe("machine_disconnected");

    const offlineGitRes = await mcpCall("tools/call", {
      name: "koto_get_project_git_status",
      arguments: { projectId: "proj-cloud" },
    });
    expect(offlineGitRes.result?.isError).toBe(true);
    expect(
      (offlineGitRes.result?.structuredContent as { error: { code: string } } | undefined)?.error
        .code,
    ).toBe("machine_disconnected");

    // 10. Attempting any write/PTY tool is explicitly forbidden
    for (const forbiddenTool of [
      "create_coding_session",
      "continue_coding_session",
      "handoff_coding_session",
      "interrupt_coding_session",
      "pty.spawn",
    ]) {
      const denied = await mcpCall("tools/call", {
        name: forbiddenTool,
        arguments: {},
      });
      expect(denied.result?.isError).toBe(true);
      expect(
        (denied.result?.structuredContent as { error: { code: string } } | undefined)?.error.code,
      ).toBe("forbidden");
    }
  });

  it("never truncates or undercounts active/attention/awaiting_approval sessions behind >200 settled sessions", async () => {
    const store = makeStore();
    seedCrossMachineStore(store);

    // Insert 210 settled sessions with NEWER updatedAt timestamps than the seeded active/approval/failed sessions
    const baseMs = Date.parse("2026-12-12T00:00:00.000Z");
    for (let i = 0; i < 210; i += 1) {
      const ts = new Date(baseMs + i * 1_000).toISOString();
      store.upsertSession(
        {
          sessionId: `sess-settled-bulk-${i}`,
          projectId: "proj-mac",
          machineId: "m-online",
          harnessId: "codex",
          title: `Historical Settled Session ${i}`,
          cwd: "/Users/dev/koto",
          branch: "master",
          status: "settled",
          runtimeMode: "approval-required",
          interactionMode: "default",
          origin: "user",
          capabilities: defaultCaps,
          sessionSeq: 1,
          queuedTurnCount: 0,
          pendingRuntimeRequestCount: 0,
          harnessLoaded: false,
          createdAt: ts,
          updatedAt: ts,
          lastActivityAt: ts,
        },
        baseMs + i * 1_000,
      );
    }

    const snapshot = await buildHubSituationSnapshot({ store });
    expect(snapshot.codingSessions.totalActiveCount).toBe(1);
    expect(snapshot.codingSessions.active.map((s) => s.sessionId)).toEqual(["sess-run"]);
    expect(snapshot.codingSessions.totalPendingApprovalCount).toBe(1);
    expect(snapshot.codingSessions.pendingApproval.map((s) => s.sessionId)).toEqual([
      "sess-approval",
    ]);
    expect(snapshot.codingSessions.totalAttentionCount).toBe(1);
    expect(snapshot.codingSessions.attention.map((s) => s.sessionId)).toEqual(["sess-failed"]);
    const macMachine = snapshot.machines.find((m) => m.machineId === "m-online");
    expect(macMachine?.activeSessionCount).toBe(1);
  });

  it("caps and deduplicates inline @koto:// references BEFORE invoking async resolution", async () => {
    const store = makeStore();
    seedCrossMachineStore(store);

    const lookedUpTaskIds: string[] = [];
    const getKanbanTask = vi.fn(async (taskId: string): Promise<KanbanTask | undefined> => {
      lookedUpTaskIds.push(taskId);
      return {
        taskId,
        uri: `koto://kanban/${taskId}`,
        title: `Task ${taskId}`,
        description: "",
        status: "todo",
        priority: "normal",
        labels: [],
        parentIds: [],
        assignee: "default",
        comments: [],
        linkedMindSessionIds: [],
        createdAt: "2026-12-11T18:00:00.000Z",
        updatedAt: "2026-12-11T18:00:00.000Z",
      };
    });

    // Build a message containing 50 unique inline kanban URIs + duplicate mentions + explicit overlap
    const inlineMentions: string[] = [];
    for (let i = 1; i <= 50; i += 1) {
      inlineMentions.push(`@koto://kanban/task-${i}`);
    }
    inlineMentions.push("@koto://kanban/task-1", "@koto://kanban/task-2");
    inlineMentions.push("@koto://session/sess-run");

    const resolved = await resolveMindContextReferences({
      store,
      text: `Please inspect ${inlineMentions.join(" ")}`,
      explicitReferences: [
        { uri: "koto://kanban/task-1" },
        { uri: "koto://machine/m-online/project/proj-mac/session/sess-run" },
      ],
      getKanbanTask,
    });

    expect(resolved.references).toHaveLength(MIND_MAX_REFERENCES_PER_MESSAGE);
    // 1 explicit session + 19 unique kanban tasks (task-1..task-19) = 20 total message refs;
    // task-1 was NOT looked up twice, and task-20..task-50 were NEVER queried!
    expect(getKanbanTask).toHaveBeenCalledTimes(19);
    expect(new Set(lookedUpTaskIds).size).toBe(19);
    expect(lookedUpTaskIds).not.toContain("task-20");
    expect(lookedUpTaskIds).not.toContain("task-50");
  });

  it("bounds MCP active session tracking (max 128 + TTL eviction) and returns 404 on unknown/evicted Mcp-Session-Id while allowing stateless calls", async () => {
    const store = makeStore();
    seedCrossMachineStore(store);
    const proxyRouter = new MachineProxyRouter({ defaultTimeoutMs: 2_000 });
    let currentTimeMs = Date.parse("2026-12-11T18:00:00.000Z");

    const internalServer = new HubInternalLoopbackServer({
      store,
      proxyRouter,
      version: "0.1.0",
      now: () => currentTimeMs,
    });
    const info = await internalServer.start();
    cleanups.push(() => internalServer.stop());

    const postMcp = async (body: Record<string, unknown>, sessionId?: string) => {
      return await fetch(info.mcpUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${info.authToken}`,
          ...(sessionId !== undefined ? { "Mcp-Session-Id": sessionId } : {}),
        },
        body: JSON.stringify(body),
      });
    };

    // Create 135 sessions without DELETE -> oldest 7 must be evicted and size capped at 128
    const sessionIds: string[] = [];
    for (let i = 0; i < 135; i += 1) {
      currentTimeMs += 10;
      const res = await postMcp({
        jsonrpc: "2.0",
        id: i + 1,
        method: "initialize",
        params: { protocolVersion: "2025-03-26" },
      });
      expect(res.status).toBe(200);
      const sid = res.headers.get("mcp-session-id");
      expect(sid).toBeTruthy();
      sessionIds.push(sid as string);
    }

    expect(internalServer.mcpServer.getActiveSessionCount()).toBe(128);

    // Oldest (evicted) session returns HTTP 404
    const evictedRes = await postMcp(
      { jsonrpc: "2.0", id: 200, method: "tools/list" },
      sessionIds[0],
    );
    expect(evictedRes.status).toBe(404);

    // Completely unknown Mcp-Session-Id returns HTTP 404
    const unknownRes = await postMcp(
      {
        jsonrpc: "2.0",
        id: 201,
        method: "tools/call",
        params: { name: "koto_list_machines", arguments: {} },
      },
      "non-existent-session-id",
    );
    expect(unknownRes.status).toBe(404);

    // Most recent session works
    const newestSid = sessionIds[sessionIds.length - 1] as string;
    const okRes = await postMcp({ jsonrpc: "2.0", id: 202, method: "tools/list" }, newestSid);
    expect(okRes.status).toBe(200);

    // Advancing clock beyond TTL (e.g. +2 hours) evicts the session -> HTTP 404
    currentTimeMs += 2 * 60 * 60 * 1_000;
    const expiredRes = await postMcp(
      {
        jsonrpc: "2.0",
        id: 203,
        method: "tools/call",
        params: { name: "koto_list_machines", arguments: {} },
      },
      newestSid,
    );
    expect(expiredRes.status).toBe(404);
    expect(internalServer.mcpServer.getActiveSessionCount()).toBe(0);

    // Stateless call (no Mcp-Session-Id header) still succeeds
    const statelessRes = await postMcp({ jsonrpc: "2.0", id: 204, method: "tools/list" });
    expect(statelessRes.status).toBe(200);
  });

  it("removes pins across shorthand and canonical URI forms in both directions", () => {
    const store = makeStore();
    seedCrossMachineStore(store);

    // 1. Pin stored BEFORE session is indexed (shorthand URI) -> remove using canonical URI
    const preIndexPin = canonicalizeMindPinInput(store, { uri: "koto://session/sess-future" });
    expect(preIndexPin.uri).toBe("koto://session/sess-future");
    store.upsertMindSessionPin({ mindSessionId: "mind-pin-test", ...preIndexPin });
    expect(store.listMindSessionPins("mind-pin-test")).toHaveLength(1);

    const removedByCanonical = store.removeMindSessionPin("mind-pin-test", {
      uri: "koto://machine/m-online/project/proj-mac/session/sess-future",
      kind: "session",
      machineId: "m-online",
      projectId: "proj-mac",
      sessionId: "sess-future",
    });
    expect(removedByCanonical.removed).toBe(true);
    expect(removedByCanonical.pinnedFocus).toHaveLength(0);

    // 2. Pin stored AFTER indexing (canonical URI) -> remove using shorthand URI
    const postIndexPin = canonicalizeMindPinInput(store, {
      uri: "koto://machine/m-online/project/proj-mac/session/sess-run",
    });
    store.upsertMindSessionPin({ mindSessionId: "mind-pin-test", ...postIndexPin });
    expect(store.listMindSessionPins("mind-pin-test")).toHaveLength(1);

    const removedByShorthand = store.removeMindSessionPin("mind-pin-test", {
      uri: "koto://session/sess-run",
      kind: "session",
      sessionId: "sess-run",
    });
    expect(removedByShorthand.removed).toBe(true);
    expect(removedByShorthand.pinnedFocus).toHaveLength(0);

    // 3. Project pin: wrong machineId must NOT delete another machine's project pin
    const projPin = canonicalizeMindPinInput(store, {
      uri: "koto://machine/m-online/project/proj-mac",
    });
    store.upsertMindSessionPin({ mindSessionId: "mind-pin-test", ...projPin });
    const wrongMachineRemove = store.removeMindSessionPin("mind-pin-test", {
      uri: "koto://machine/m-offline/project/proj-mac",
      kind: "project",
      machineId: "m-offline",
      projectId: "proj-mac",
    });
    expect(wrongMachineRemove.removed).toBe(false);
    expect(wrongMachineRemove.pinnedFocus).toHaveLength(1);

    const rightShorthandRemove = store.removeMindSessionPin("mind-pin-test", {
      uri: "koto://project/proj-mac",
      kind: "project",
      projectId: "proj-mac",
    });
    expect(rightShorthandRemove.removed).toBe(true);
    expect(rightShorthandRemove.pinnedFocus).toHaveLength(0);
  });
});
