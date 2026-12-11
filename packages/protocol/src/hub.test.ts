import { describe, expect, it } from "vitest";
import {
  DEVICE_STATUSES,
  HUB_DRAIN_TIMEOUT_MS,
  HUB_ENROLL_CODE_MAX_TTL_SECONDS,
  HUB_ENROLL_CODE_TTL_SECONDS,
  HUB_EVENT_TYPES,
  HUB_HEALTH_STATUSES,
  HUB_STATUSES,
  HUB_SUBSCRIBE_MODES,
  hubDeviceEnrolledPayloadSchema,
  hubDeviceSummarySchema,
  hubDirectorySnapshotSchema,
  hubEnrollIssueMachineParamsSchema,
  hubEnrollIssueMachineResultSchema,
  hubEnrollRequestSchema,
  hubEnrollResponseSchema,
  hubEventsSubscribeParamsSchema,
  hubResyncRequiredPayloadSchema,
  hubStateSchema,
  hubStatusChangedPayloadSchema,
  hubStatusResultSchema,
  hubSubscribeAckResultSchema,
  PROTOCOL_VERSION,
} from "./index.ts";

const NOW = "2026-12-11T10:00:00.000Z";

const sampleHubState = {
  hubId: "hub-1",
  status: "ok" as const,
  epochId: "hub-epoch-1",
  hubSeq: 42,
  protocolVersion: PROTOCOL_VERSION,
  connectedMachineCount: 2,
  connectedClientCount: 1,
  startedAt: NOW,
  version: "0.1.0",
};

const sampleMachineState = {
  machineId: "machine-1",
  name: "Work Mac",
  platform: "darwin",
  arch: "arm64",
  status: "online" as const,
  epochId: "machine-epoch-1",
  machineSeq: 7,
  localCeiling: "read-only" as const,
  maxRuntimeMode: "auto-accept-edits" as const,
  mindMaxRuntimeMode: "approval-required" as const,
  allowRemoteTerminal: false,
  startedAt: NOW,
};

const sampleProject = {
  projectId: "proj-1",
  machineId: "machine-1",
  rootPath: "/Users/dev/Koto",
  name: "Koto",
  repoIdentity: "github.com/youranreus/Koto",
  defaultBranch: "master",
  createdAt: NOW,
  updatedAt: NOW,
};

describe("Hub base wire protocol schemas", () => {
  it("exposes canonical Hub enums and constants", () => {
    expect(HUB_STATUSES).toEqual(["ok", "draining", "degraded", "offline"]);
    expect(HUB_HEALTH_STATUSES).toEqual(["ok", "degraded"]);
    expect(HUB_SUBSCRIBE_MODES).toEqual(["up_to_date", "incremental"]);
    expect(DEVICE_STATUSES).toEqual(["active", "revoked"]);
    expect(HUB_EVENT_TYPES).toContain("hub.status_changed");
    expect(HUB_EVENT_TYPES).toContain("device.enrolled");
    expect(HUB_EVENT_TYPES).toContain("sync.resync_required");
    expect(HUB_ENROLL_CODE_TTL_SECONDS).toBe(600);
    expect(HUB_ENROLL_CODE_MAX_TTL_SECONDS).toBe(600);
    expect(HUB_DRAIN_TIMEOUT_MS).toBe(60_000);
  });

  it("validates HubState, HubStatusResult, and HubStatusChangedPayload", () => {
    const state = hubStateSchema.parse(sampleHubState);
    expect(state.hubId).toBe("hub-1");
    expect(state.hubSeq).toBe(42);

    const statusResult = hubStatusResultSchema.parse({ hub: sampleHubState });
    expect(statusResult.hub.status).toBe("ok");

    const statusChanged = hubStatusChangedPayloadSchema.parse({
      hub: { ...sampleHubState, status: "draining" },
    });
    expect(statusChanged.hub.status).toBe("draining");
  });

  it("validates HubDirectorySnapshot, HubEventsSubscribeParams, HubSubscribeAckResult, and HubResyncRequiredPayload", () => {
    const subParams = hubEventsSubscribeParamsSchema.parse({
      afterSeq: 12,
      epochId: "hub-epoch-1",
      excludeMachineIds: ["machine-local-1"],
    });
    expect(subParams.excludeMachineIds).toEqual(["machine-local-1"]);

    const ack = hubSubscribeAckResultSchema.parse({
      status: "subscribed",
      mode: "incremental",
      epochId: "hub-epoch-1",
      hubSeq: 42,
      replayCount: 5,
      excludedMachineIds: ["machine-local-1"],
    });
    expect(ack.mode).toBe("incremental");
    expect(ack.replayCount).toBe(5);

    const snapshot = hubDirectorySnapshotSchema.parse({
      epochId: "hub-epoch-1",
      hubSeq: 42,
      hub: sampleHubState,
      machines: [sampleMachineState],
      projects: [sampleProject],
      excludedMachineIds: ["machine-local-1"],
      generatedAt: NOW,
    });
    expect(snapshot.machines).toHaveLength(1);
    expect(snapshot.projects).toHaveLength(1);

    const resync = hubResyncRequiredPayloadSchema.parse({
      reason: "lag_exceeded",
      expectedEpochId: "hub-epoch-1",
      requestedEpochId: "hub-epoch-0",
      latestHubSeq: 42,
      snapshot,
    });
    expect(resync.reason).toBe("lag_exceeded");
    expect(resync.snapshot.hubSeq).toBe(42);
  });

  it("validates device enrollment HTTP request/response and paired-Client machine enroll RPC", () => {
    const req = hubEnrollRequestSchema.parse({
      code: "one-time-code-xyz",
      role: "client",
      deviceName: "MacBook Pro",
      platform: "darwin",
      arch: "arm64",
    });
    expect(req.role).toBe("client");

    const res = hubEnrollResponseSchema.parse({
      deviceId: "dev-client-1",
      role: "client",
      credential: "koto_c_tokenid_secret",
      hubId: "hub-1",
      epochId: "hub-epoch-1",
      hubUrl: "https://hub.example.com",
      wsUrl: "wss://hub.example.com/ws",
      enrolledAt: NOW,
    });
    expect(res.deviceId).toBe("dev-client-1");

    const deviceSummary = hubDeviceSummarySchema.parse({
      deviceId: "dev-client-1",
      role: "client",
      name: "MacBook Pro",
      platform: "darwin",
      arch: "arm64",
      status: "active",
      createdAt: NOW,
      lastSeenAt: NOW,
    });
    const enrolledEvent = hubDeviceEnrolledPayloadSchema.parse({ device: deviceSummary });
    expect(enrolledEvent.device.status).toBe("active");

    const issueParams = hubEnrollIssueMachineParamsSchema.parse({
      role: "machine",
      label: "Home Linux Box",
      ttlSeconds: 300,
    });
    expect(issueParams.role).toBe("machine");

    const issueResult = hubEnrollIssueMachineResultSchema.parse({
      code: "machine-one-time-code",
      role: "machine",
      enrollUri:
        "koto://enroll?hub=https%3A%2F%2Fhub.example.com&code=machine-one-time-code&role=machine",
      hubUrl: "https://hub.example.com",
      expiresAt: "2026-12-11T10:10:00.000Z",
      ttlSeconds: 600,
      label: "Home Linux Box",
    });
    expect(issueResult.role).toBe("machine");
  });

  it("rejects invalid Hub payloads", () => {
    expect(
      hubEnrollRequestSchema.safeParse({ code: "", role: "client", deviceName: "X" }).success,
    ).toBe(false);
    expect(
      hubEnrollRequestSchema.safeParse({ code: "abc", role: "hub", deviceName: "X" }).success,
    ).toBe(false);
    expect(hubEventsSubscribeParamsSchema.safeParse({ afterSeq: -1 }).success).toBe(false);
    expect(hubEnrollIssueMachineParamsSchema.safeParse({ ttlSeconds: 0 }).success).toBe(false);
  });
});
