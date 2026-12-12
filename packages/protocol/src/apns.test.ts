import { describe, expect, it } from "vitest";
import {
  APNS_CATEGORY_DISPATCH_PROPOSAL,
  APNS_CATEGORY_RUNTIME_REQUEST,
  APNS_COLLAPSE_ID_MAX_BYTES,
  apnsApprovalNotificationPayloadSchema,
  apnsDeviceRegisterParamsSchema,
  apnsDeviceRegisterResultSchema,
  apnsDeviceUnregisterParamsSchema,
  apnsDeviceUnregisterResultSchema,
  approvalQuickDeclineRequestSchema,
  approvalQuickDeclineResponseSchema,
  approvalSnapshotResponseSchema,
} from "./apns.ts";

describe("APNs & 1-RTT Approval Protocol Schemas", () => {
  it("validates APNs device token registration and unregistration payloads", () => {
    const validToken = "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90";
    const parsedReq = apnsDeviceRegisterParamsSchema.parse({
      deviceToken: validToken,
      environment: "sandbox",
      bundleId: "dev.koto.ios",
      appVersion: "1.0.0",
    });
    expect(parsedReq.deviceToken).toBe(validToken);
    expect(parsedReq.environment).toBe("sandbox");

    expect(() =>
      apnsDeviceRegisterParamsSchema.parse({
        deviceToken: "not-a-hex-token!",
      }),
    ).toThrow();

    const parsedRes = apnsDeviceRegisterResultSchema.parse({
      registered: true,
      apnsEnabled: true,
      registration: {
        deviceId: "client-ios-1",
        deviceToken: validToken,
        environment: "sandbox",
        bundleId: "dev.koto.ios",
        appVersion: "1.0.0",
        registeredAt: "2026-12-12T06:00:00.000Z",
        updatedAt: "2026-12-12T06:00:00.000Z",
      },
    });
    expect(parsedRes.registered).toBe(true);

    const unregReq = apnsDeviceUnregisterParamsSchema.parse({});
    expect(unregReq.deviceToken).toBeUndefined();

    const unregRes = apnsDeviceUnregisterResultSchema.parse({
      unregistered: true,
      removedCount: 2,
    });
    expect(unregRes.removedCount).toBe(2);
  });

  it("validates APNs custom koto notification and withdrawal payloads", () => {
    expect(APNS_CATEGORY_DISPATCH_PROPOSAL).toBe("KOTO_APPROVAL_DISPATCH_PROPOSAL");
    expect(APNS_CATEGORY_RUNTIME_REQUEST).toBe("KOTO_APPROVAL_RUNTIME_REQUEST");
    expect(APNS_COLLAPSE_ID_MAX_BYTES).toBe(64);

    const notifyPayload = apnsApprovalNotificationPayloadSchema.parse({
      action: "notify",
      kind: "dispatch_proposal",
      approvalId: "dp_1234",
      collapseId: "koto-dp-dp_1234",
      machineId: "machine-1",
      machineName: "Mac Studio",
      projectId: "proj-1",
      projectName: "Koto",
      category: APNS_CATEGORY_DISPATCH_PROPOSAL,
      status: "pending",
      summary: "Create Coding Session on Koto",
      expiresAt: "2026-12-12T06:15:00.000Z",
      timestamp: "2026-12-12T06:00:00.000Z",
    });
    expect(notifyPayload.action).toBe("notify");

    const withdrawPayload = apnsApprovalNotificationPayloadSchema.parse({
      action: "withdraw",
      kind: "runtime_request",
      approvalId: "rr_999",
      collapseId: "koto-rr-rr_999",
      machineId: "machine-1",
      sessionId: "sess-1",
      category: APNS_CATEGORY_RUNTIME_REQUEST,
      status: "resolved",
      timestamp: "2026-12-12T06:02:00.000Z",
    });
    expect(withdrawPayload.action).toBe("withdraw");
  });

  it("validates 1-RTT quick-decline request/response and approval snapshot response", () => {
    const req = approvalQuickDeclineRequestSchema.parse({
      kind: "dispatch_proposal",
      approvalId: "dp_1234",
      clientActionId: "act-ios-1",
      reason: "Lock-screen quick decline",
    });
    expect(req.kind).toBe("dispatch_proposal");

    const res = approvalQuickDeclineResponseSchema.parse({
      outcome: "already_resolved",
      code: "already_resolved",
      kind: "dispatch_proposal",
      approvalId: "dp_1234",
      status: "approved",
      collapseId: "koto-dp-dp_1234",
      resolvedAt: "2026-12-12T06:01:00.000Z",
      resolvedByClientActionId: "act-mac-1",
      epochId: "hub-epoch-1",
      hubSeq: 42,
    });
    expect(res.outcome).toBe("already_resolved");
    expect(res.code).toBe("already_resolved");

    const snap = approvalSnapshotResponseSchema.parse({
      kind: "runtime_request",
      approvalId: "rr_1",
      status: "pending",
      collapseId: "koto-rr-rr_1",
      machineId: "machine-1",
      machineName: "Mac Studio",
      machineStatus: "online",
      machineOnline: true,
      projectId: "proj-1",
      projectName: "Koto",
      sessionId: "sess-1",
      sessionTitle: "Fix APNs push",
      epochId: "hub-epoch-1",
      hubSeq: 43,
      fetchedAt: "2026-12-12T06:01:05.000Z",
    });
    expect(snap.machineOnline).toBe(true);
  });
});
