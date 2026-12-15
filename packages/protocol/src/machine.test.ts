import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  authorizationLevelSchema,
  buildProtocolJsonSchema,
  daemonDiscoveryInfoSchema,
  machineConfigGetResultSchema,
  machineConfigUpdateParamsSchema,
  machineConfigUpdateResultSchema,
  machineConfigViewSchema,
  machineDirectorySnapshotSchema,
  machineDrainParamsSchema,
  machineDrainResultSchema,
  machineEphemeralEventTypeSchema,
  machineEventTypeSchema,
  machineMetricsSnapshotSchema,
  machineMetricsSubscribeParamsSchema,
  machineMetricsSubscribeResultSchema,
  machineMetricsUnsubscribeResultSchema,
  machineStateSchema,
  machineStatusSchema,
  machineSubscribeAckResultSchema,
  machineSubscribeModeSchema,
  PROJECT_FILE_READ_MAX_BYTES,
  PROJECT_FILE_READ_MAX_LINES,
  projectFileChunkParamsSchema,
  projectFileChunkResultSchema,
  projectFileReadParamsSchema,
  projectFileReadResultSchema,
  projectFileSearchEntrySchema,
  projectFilesSearchParamsSchema,
  projectFilesSearchResultSchema,
  projectGitStatusParamsSchema,
  projectGitStatusResultSchema,
  projectImageThumbnailParamsSchema,
  projectImageThumbnailResultSchema,
  projectQuickScriptSchema,
  projectRegisterParamsSchema,
  projectRegisterResultSchema,
  projectRemoveParamsSchema,
  projectRemoveResultSchema,
  projectSchema,
  projectScriptRunParamsSchema,
  projectScriptRunResultSchema,
  projectScriptsUpdateParamsSchema,
  resyncReasonSchema,
  resyncRequiredPayloadSchema,
  runtimeModeSchema,
} from "./index.ts";

interface MachineGoldenVectors {
  fileChunks: Array<{ params: unknown; result: unknown }>;
  machineDirectorySnapshots: Array<{ name: string; snapshot: unknown }>;
  resyncPayloads: Array<{ name: string; payload: unknown }>;
}

const fixturesPath = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../fixtures/golden-vectors.json",
);

describe("@koto/protocol machine, project, and sync schemas", () => {
  it("publishes machine.drain actions and both existing reply shapes", () => {
    expect(buildProtocolJsonSchema().$defs).toMatchObject({
      MachineDrainParams: {
        oneOf: ["Preflight", "Begin", "Cancel", "Commit"].map((action) => ({
          $ref: `#/$defs/MachineDrain${action}Params`,
        })),
      },
      MachineDrainResult: {
        anyOf: [{ $ref: "#/$defs/MachineDrainPreflight" }, { $ref: "#/$defs/MachineDrainStatus" }],
      },
    });
    const state = {
      activeTurns: 0,
      pendingApprovals: 0,
      activeTerminals: 1,
      inFlight: 0,
      draining: false,
    };
    expect(machineDrainResultSchema.parse({ ...state, future: true })).toEqual(state);
    for (const status of ["started", "busy", "expired", "cancelled", "accepted"]) {
      expect(machineDrainResultSchema.parse(status)).toBe(status);
    }
    expect(machineDrainResultSchema.safeParse("unknown").success).toBe(false);
    expect(machineDrainResultSchema.safeParse({ ...state, activeTurns: -1 }).success).toBe(false);
    const lease = crypto.randomUUID();
    expect(
      machineDrainParamsSchema.safeParse({ action: "begin", lease, confirmInterrupt: true })
        .success,
    ).toBe(false);
    expect(
      machineDrainParamsSchema.safeParse({ action: "commit", lease, confirmInterrupt: false })
        .success,
    ).toBe(false);
  });

  it("validates MachineState, Project, DaemonDiscoveryInfo, and RPC payloads", () => {
    const machine = machineStateSchema.parse({
      machineId: "machine-1",
      name: "Dev Mac",
      platform: "darwin",
      arch: "arm64",
      status: "online",
      epochId: "epoch-1",
      machineSeq: 0,
      localCeiling: "read-only",
      maxRuntimeMode: "approval-required",
      mindMaxRuntimeMode: "approval-required",
      allowRemoteTerminal: false,
      startedAt: "2026-12-10T10:00:00.000Z",
    });
    expect(machine.localCeiling).toBe("read-only");

    const project = projectSchema.parse({
      projectId: "proj-1",
      machineId: "machine-1",
      rootPath: "/Users/dev/Koto",
      name: "Koto",
      repoIdentity: "github.com/youranreus/Koto",
      createdAt: "2026-12-10T10:00:00.000Z",
      updatedAt: "2026-12-10T10:00:00.000Z",
    });
    expect(project.repoIdentity).toBe("github.com/youranreus/Koto");

    const discovery = daemonDiscoveryInfoSchema.parse({
      ownerId: "owner-1",
      machineId: "machine-1",
      pid: 12345,
      host: "127.0.0.1",
      port: 49152,
      wsUrl: "ws://127.0.0.1:49152/ws",
      loopbackToken: "secret-token",
      epochId: "epoch-1",
      protocolVersion: 1,
      startedAt: "2026-12-10T10:00:00.000Z",
    });
    expect(discovery.port).toBe(49152);

    expect(projectRegisterParamsSchema.parse({ rootPath: "/tmp/repo" }).rootPath).toBe("/tmp/repo");
    expect(
      projectRegisterResultSchema.parse({
        project,
        epochId: "epoch-1",
        machineSeq: 1,
      }).machineSeq,
    ).toBe(1);
    expect(projectRemoveParamsSchema.parse({ projectId: "proj-1" }).projectId).toBe("proj-1");
    expect(
      projectRemoveResultSchema.parse({
        projectId: "proj-1",
        removed: true,
        epochId: "epoch-1",
        machineSeq: 2,
      }).removed,
    ).toBe(true);

    const configView = machineConfigViewSchema.parse({
      name: "Dev Mac",
      localCeiling: "read-only",
      maxRuntimeMode: "approval-required",
      mindMaxRuntimeMode: "approval-required",
      allowRemoteTerminal: false,
    });
    expect(machineConfigGetResultSchema.parse({ config: configView }).config.name).toBe("Dev Mac");
    expect(machineConfigUpdateParamsSchema.parse({ name: "Studio Mac" }).name).toBe("Studio Mac");
    expect(machineConfigUpdateParamsSchema.parse({}).name).toBeUndefined();
    expect(machineConfigUpdateResultSchema.parse({ config: configView }).config.localCeiling).toBe(
      "read-only",
    );
    expect(
      machineSubscribeAckResultSchema.parse({
        status: "subscribed",
        mode: "incremental",
        epochId: "epoch-1",
        machineSeq: 5,
        replayCount: 2,
      }).replayCount,
    ).toBe(2);
    expect(machineSubscribeModeSchema.parse("up_to_date")).toBe("up_to_date");
  });

  it("enforces strict enums and rejects invalid values", () => {
    expect(authorizationLevelSchema.parse("read-only")).toBe("read-only");
    expect(runtimeModeSchema.parse("auto-accept-edits")).toBe("auto-accept-edits");
    expect(machineStatusSchema.parse("draining")).toBe("draining");
    expect(resyncReasonSchema.parse("epoch_mismatch")).toBe("epoch_mismatch");
    expect(machineEventTypeSchema.parse("project.registered")).toBe("project.registered");

    expect(() => authorizationLevelSchema.parse("super-admin")).toThrow();
    expect(() => runtimeModeSchema.parse("yolo")).toThrow();
    expect(() => machineStatusSchema.parse("crashed")).toThrow();
    expect(() => resyncReasonSchema.parse("unknown")).toThrow();
    expect(() =>
      projectSchema.parse({
        projectId: "",
        machineId: "m1",
        rootPath: "/tmp",
        name: "bad",
        createdAt: "2026-12-10T10:00:00.000Z",
        updatedAt: "2026-12-10T10:00:00.000Z",
      }),
    ).toThrow();
  });

  it("round-trips machine directory snapshot and resync golden vectors losslessly", () => {
    const vectors = JSON.parse(readFileSync(fixturesPath, "utf8")) as MachineGoldenVectors;
    expect(vectors.fileChunks.length).toBeGreaterThan(0);
    for (const { params, result } of vectors.fileChunks) {
      expect(projectFileChunkParamsSchema.parse(params)).toEqual(params);
      expect(projectFileChunkResultSchema.parse(result)).toEqual(result);
    }
    expect(vectors.machineDirectorySnapshots.length).toBeGreaterThan(0);
    expect(vectors.resyncPayloads.length).toBeGreaterThan(0);

    for (const entry of vectors.machineDirectorySnapshots) {
      const parsed = machineDirectorySnapshotSchema.parse(entry.snapshot);
      expect(JSON.parse(JSON.stringify(parsed)), entry.name).toEqual(entry.snapshot);
    }

    for (const entry of vectors.resyncPayloads) {
      const parsed = resyncRequiredPayloadSchema.parse(entry.payload);
      expect(JSON.parse(JSON.stringify(parsed)), entry.name).toEqual(entry.payload);
    }
  });

  it("validates project quick scripts and machine performance metrics schemas", () => {
    const script = projectQuickScriptSchema.parse({
      scriptId: "script-test",
      name: "Run Tests",
      command: "pnpm test",
      workingDirectory: "packages/protocol",
      timeoutMs: 30_000,
    });
    expect(script.name).toBe("Run Tests");

    const updateParams = projectScriptsUpdateParamsSchema.parse({
      projectId: "proj-1",
      scripts: [script],
    });
    expect(updateParams.scripts).toHaveLength(1);

    const runParams = projectScriptRunParamsSchema.parse({
      projectId: "proj-1",
      scriptId: "script-test",
      sessionId: "sess-1",
    });
    expect(runParams.scriptId).toBe("script-test");

    const runResult = projectScriptRunResultSchema.parse({
      projectId: "proj-1",
      scriptId: "script-test",
      name: "Run Tests",
      command: "pnpm test",
      cwd: "/tmp/repo/packages/protocol",
      exitCode: 0,
      stdout: "ok\n",
      stderr: "",
      timedOut: false,
      truncated: false,
      durationMs: 120,
      startedAt: "2026-12-10T10:00:00.000Z",
      completedAt: "2026-12-10T10:00:00.120Z",
    });
    expect(runResult.exitCode).toBe(0);

    expect(machineEphemeralEventTypeSchema.parse("machine.metrics.updated")).toBe(
      "machine.metrics.updated",
    );

    const snapshot = machineMetricsSnapshotSchema.parse({
      machineId: "machine-1",
      cpuUsagePercent: 24.5,
      cpuCoreCount: 10,
      loadAverage1m: 1.8,
      memoryUsedBytes: 8_589_934_592,
      memoryTotalBytes: 17_179_869_184,
      memoryUsagePercent: 50,
      diskUsedBytes: 250_000_000_000,
      diskTotalBytes: 500_000_000_000,
      diskUsagePercent: 50,
      diskMountPath: "/",
      sampledAt: "2026-12-10T10:00:00.000Z",
    });
    expect(snapshot.cpuCoreCount).toBe(10);

    expect(machineMetricsSubscribeParamsSchema.parse({ intervalMs: 2500 }).intervalMs).toBe(2500);
    expect(() => machineMetricsSubscribeParamsSchema.parse({ intervalMs: 500 })).toThrow();
    expect(() => machineMetricsSubscribeParamsSchema.parse({ intervalMs: 5000 })).toThrow();

    const subResult = machineMetricsSubscribeResultSchema.parse({
      subscribed: true,
      intervalMs: 2500,
      activeSubscribers: 1,
      initialSnapshot: snapshot,
    });
    expect(subResult.subscribed).toBe(true);

    const unsubResult = machineMetricsUnsubscribeResultSchema.parse({
      subscribed: false,
      activeSubscribers: 0,
    });
    expect(unsubResult.activeSubscribers).toBe(0);

    const schema = buildProtocolJsonSchema();
    const defs = schema.$defs as Record<string, unknown>;
    for (const defName of [
      "MachineEphemeralEventType",
      "ProjectQuickScript",
      "ProjectScriptsUpdateParams",
      "ProjectScriptsUpdateResult",
      "ProjectScriptRunParams",
      "ProjectScriptRunResult",
      "MachineMetricsSnapshot",
      "MachineMetricsSubscribeParams",
      "MachineMetricsSubscribeResult",
      "MachineMetricsUnsubscribeResult",
      "ProjectFileChunkParams",
      "ProjectFileChunkResult",
      "ProjectFileReadParams",
      "ProjectFileReadResult",
      "ProjectGitStatusEntry",
      "ProjectGitStatusParams",
      "ProjectGitStatusResult",
    ]) {
      expect(defs[defName]).toBeDefined();
    }
  });

  it("validates controlled online read-only project deep-read schemas", () => {
    expect(PROJECT_FILE_READ_MAX_BYTES).toBe(64 * 1024);
    expect(PROJECT_FILE_READ_MAX_LINES).toBe(400);

    const readParams = projectFileReadParamsSchema.parse({
      projectId: "proj-1",
      path: "src/index.ts",
      startLine: 1,
      endLine: 50,
      maxBytes: 8192,
    });
    expect(readParams.path).toBe("src/index.ts");
    expect(
      projectFileReadParamsSchema.safeParse({
        projectId: "proj-1",
        path: "src/index.ts",
        maxBytes: PROJECT_FILE_READ_MAX_BYTES + 1,
      }).success,
    ).toBe(false);

    const readResult = projectFileReadResultSchema.parse({
      projectId: "proj-1",
      machineId: "machine-1",
      path: "src/index.ts",
      startLine: 1,
      endLine: 2,
      totalLines: 2,
      content: "const a = 1;\nconst b = 2;",
      truncated: false,
      byteLength: 25,
      encoding: "utf-8",
    });
    expect(readResult.encoding).toBe("utf-8");

    const statusParams = projectGitStatusParamsSchema.parse({
      projectId: "proj-1",
      sessionId: "sess-1",
    });
    expect(statusParams.sessionId).toBe("sess-1");

    const statusResult = projectGitStatusResultSchema.parse({
      projectId: "proj-1",
      machineId: "machine-1",
      cwd: "/tmp/repo",
      isGitRepository: true,
      branch: "master",
      upstream: "origin/master",
      ahead: 1,
      behind: 0,
      dirty: true,
      stagedCount: 1,
      unstagedCount: 0,
      untrackedCount: 1,
      entries: [
        {
          path: "src/index.ts",
          indexStatus: "M",
          worktreeStatus: " ",
          staged: true,
          unstaged: false,
          untracked: false,
        },
      ],
      generatedAt: "2026-12-11T10:00:00.000Z",
    });
    expect(statusResult.dirty).toBe(true);
  });

  it("validates project.files.search params, entries, result, and schema registration", () => {
    const entry = projectFileSearchEntrySchema.parse({
      relativePath: "apps/mac/Logo.png",
      basename: "Logo.png",
      directory: "apps/mac",
      isImage: true,
      fileExtension: "png",
    });
    expect(entry.isImage).toBe(true);
    expect(entry.fileExtension).toBe("png");

    const rootEntry = projectFileSearchEntrySchema.parse({
      relativePath: "Makefile",
      basename: "Makefile",
      directory: "",
      isImage: false,
    });
    expect(rootEntry.directory).toBe("");
    expect(rootEntry.fileExtension).toBeUndefined();

    expect(
      projectFileSearchEntrySchema.safeParse({
        relativePath: "",
        basename: "a.ts",
        directory: "",
        isImage: false,
      }).success,
    ).toBe(false);
    expect(
      projectFileSearchEntrySchema.safeParse({
        relativePath: "a.ts",
        basename: "",
        directory: "",
        isImage: false,
      }).success,
    ).toBe(false);

    const params = projectFilesSearchParamsSchema.parse({
      cwd: "/Users/dev/Koto",
      query: "Logo",
      limit: 50,
    });
    expect(params.limit).toBe(50);
    expect(
      projectFilesSearchParamsSchema.parse({
        cwd: "/Users/dev/Koto",
        query: "",
      }).limit,
    ).toBeUndefined();

    expect(
      projectFilesSearchParamsSchema.safeParse({
        cwd: "",
        query: "a",
      }).success,
    ).toBe(false);
    expect(
      projectFilesSearchParamsSchema.safeParse({
        cwd: "/Users/dev/Koto",
        query: "a",
        limit: 0,
      }).success,
    ).toBe(false);
    expect(
      projectFilesSearchParamsSchema.safeParse({
        cwd: "/Users/dev/Koto",
        query: "a",
        limit: 201,
      }).success,
    ).toBe(false);
    expect(
      projectFilesSearchParamsSchema.safeParse({
        cwd: "/Users/dev/Koto",
        query: "a",
        limit: 12.5,
      }).success,
    ).toBe(false);

    const result = projectFilesSearchResultSchema.parse({
      cwd: "/Users/dev/Koto",
      query: "Logo",
      files: [entry, rootEntry],
      truncated: false,
    });
    expect(result.files).toHaveLength(2);
    expect(result.truncated).toBe(false);
    expect(
      projectFilesSearchResultSchema.safeParse({
        cwd: "",
        query: "Logo",
        files: [],
        truncated: false,
      }).success,
    ).toBe(false);

    const schema = buildProtocolJsonSchema();
    const defs = schema.$defs as Record<string, unknown>;
    for (const defName of [
      "ProjectFileSearchEntry",
      "ProjectFilesSearchParams",
      "ProjectFilesSearchResult",
    ]) {
      expect(defs[defName], defName).toBeDefined();
    }
  });

  it("validates project.image.thumbnail params, result, and schema registration", () => {
    const params = projectImageThumbnailParamsSchema.parse({
      cwd: "/Users/dev/Koto",
      relativePath: "assets/banner.png",
      maxDimension: 128,
    });
    expect(params.maxDimension).toBe(128);
    expect(
      projectImageThumbnailParamsSchema.parse({
        cwd: "/Users/dev/Koto",
        relativePath: "assets/banner.png",
      }).maxDimension,
    ).toBeUndefined();

    expect(
      projectImageThumbnailParamsSchema.safeParse({
        cwd: "",
        relativePath: "assets/banner.png",
      }).success,
    ).toBe(false);
    expect(
      projectImageThumbnailParamsSchema.safeParse({
        cwd: "/Users/dev/Koto",
        relativePath: "",
      }).success,
    ).toBe(false);
    expect(
      projectImageThumbnailParamsSchema.safeParse({
        cwd: "/Users/dev/Koto",
        relativePath: "assets/banner.png",
        maxDimension: 15,
      }).success,
    ).toBe(false);
    expect(
      projectImageThumbnailParamsSchema.safeParse({
        cwd: "/Users/dev/Koto",
        relativePath: "assets/banner.png",
        maxDimension: 257,
      }).success,
    ).toBe(false);
    expect(
      projectImageThumbnailParamsSchema.safeParse({
        cwd: "/Users/dev/Koto",
        relativePath: "assets/banner.png",
        maxDimension: 64.5,
      }).success,
    ).toBe(false);

    const result = projectImageThumbnailResultSchema.parse({
      cwd: "/Users/dev/Koto",
      relativePath: "assets/banner.png",
      mimeType: "image/png",
      base64Data: "iVBORw0KGgo=",
      byteSize: 8,
    });
    expect(result.mimeType).toBe("image/png");
    expect(result.byteSize).toBe(8);

    expect(
      projectImageThumbnailResultSchema.safeParse({
        cwd: "/Users/dev/Koto",
        relativePath: "assets/banner.png",
        mimeType: "",
        base64Data: "iVBORw0KGgo=",
        byteSize: 8,
      }).success,
    ).toBe(false);
    expect(
      projectImageThumbnailResultSchema.safeParse({
        cwd: "/Users/dev/Koto",
        relativePath: "assets/banner.png",
        mimeType: "image/png",
        base64Data: "",
        byteSize: 0,
      }).success,
    ).toBe(false);
    expect(
      projectImageThumbnailResultSchema.safeParse({
        cwd: "/Users/dev/Koto",
        relativePath: "assets/banner.png",
        mimeType: "image/png",
        base64Data: "iVBORw0KGgo=",
        byteSize: -1,
      }).success,
    ).toBe(false);

    const schema = buildProtocolJsonSchema();
    const defs = schema.$defs as Record<string, unknown>;
    for (const defName of ["ProjectImageThumbnailParams", "ProjectImageThumbnailResult"]) {
      expect(defs[defName], defName).toBeDefined();
    }
  });
});
