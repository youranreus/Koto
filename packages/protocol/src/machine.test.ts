import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  authorizationLevelSchema,
  daemonDiscoveryInfoSchema,
  machineConfigGetResultSchema,
  machineConfigUpdateParamsSchema,
  machineConfigUpdateResultSchema,
  machineConfigViewSchema,
  machineDirectorySnapshotSchema,
  machineEventTypeSchema,
  machineStateSchema,
  machineStatusSchema,
  machineSubscribeAckResultSchema,
  machineSubscribeModeSchema,
  projectRegisterParamsSchema,
  projectRegisterResultSchema,
  projectRemoveParamsSchema,
  projectRemoveResultSchema,
  projectSchema,
  resyncReasonSchema,
  resyncRequiredPayloadSchema,
  runtimeModeSchema,
} from "./index.ts";

interface MachineGoldenVectors {
  machineDirectorySnapshots: Array<{ name: string; snapshot: unknown }>;
  resyncPayloads: Array<{ name: string; payload: unknown }>;
}

const fixturesPath = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../fixtures/golden-vectors.json",
);

describe("@koto/protocol machine, project, and sync schemas", () => {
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
});
