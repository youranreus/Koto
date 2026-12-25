import { describe, expect, it } from "vitest";
import {
  APNS_ACTIVITY_PHASES,
  APNS_ACTIVITY_ROW_KINDS,
  APNS_CATEGORY_DISPATCH_PROPOSAL,
  APNS_CATEGORY_RUNTIME_REQUEST,
  APNS_CATEGORY_TURN_NOTIFICATION,
  APNS_COLLAPSE_ID_MAX_BYTES,
  APNS_LIVE_ACTIVITY_MAX_ROWS,
  APNS_TERMINAL_NOTIFICATION_FRESHNESS_MS,
  APNS_TURN_NOTIFICATION_EVENT_KINDS,
  APNS_TURN_NOTIFICATION_SESSION_KINDS,
  apnsActivityAggregateStateSchema,
  apnsActivityRowSchema,
  apnsActivitySnapshotResultSchema,
  apnsApprovalNotificationPayloadSchema,
  apnsDeviceRegisterParamsSchema,
  apnsDeviceRegisterResultSchema,
  apnsDeviceUnregisterParamsSchema,
  apnsDeviceUnregisterResultSchema,
  apnsLiveActivityRegisterParamsSchema,
  apnsLiveActivityRegisterResultSchema,
  apnsLiveActivityUnregisterParamsSchema,
  apnsLiveActivityUnregisterResultSchema,
  apnsNotificationPreferencesSchema,
  apnsTurnNotificationPayloadSchema,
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

  it("validates notification preferences, pushToStartToken, and Live Activity token schemas", () => {
    const deviceToken = "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90";
    const pushToStartToken = "11223344556677889900aabbccddeeff11223344556677889900aabbccddeeff";
    const activityPushToken = "ffeeddccbbaa00998877665544332211ffeeddccbbaa00998877665544332211";

    const prefs = apnsNotificationPreferencesSchema.parse({
      notificationsEnabled: true,
      onlyWhenNeeded: true,
      liveActivitiesEnabled: false,
    });
    expect(prefs).toEqual({
      notificationsEnabled: true,
      onlyWhenNeeded: true,
      liveActivitiesEnabled: false,
    });

    const regParams = apnsDeviceRegisterParamsSchema.parse({
      deviceToken,
      pushToStartToken,
      preferences: prefs,
    });
    expect(regParams.pushToStartToken).toBe(pushToStartToken);
    expect(regParams.preferences?.onlyWhenNeeded).toBe(true);

    // Live-Activity-only / preference-only registration without deviceToken
    const profileOnlyParams = apnsDeviceRegisterParamsSchema.parse({
      pushToStartToken,
      preferences: {
        notificationsEnabled: false,
        onlyWhenNeeded: false,
        liveActivitiesEnabled: true,
      },
    });
    expect(profileOnlyParams.deviceToken).toBeUndefined();
    expect(profileOnlyParams.pushToStartToken).toBe(pushToStartToken);

    const profileOnlyRes = apnsDeviceRegisterResultSchema.parse({
      registered: true,
      apnsEnabled: true,
      registration: {
        deviceId: "client-ios-la-only",
        environment: "sandbox",
        pushToStartToken,
        preferences: {
          notificationsEnabled: false,
          onlyWhenNeeded: false,
          liveActivitiesEnabled: true,
        },
        registeredAt: "2026-12-25T08:00:00.000Z",
        updatedAt: "2026-12-25T08:00:00.000Z",
      },
    });
    expect(profileOnlyRes.registration.deviceToken).toBeUndefined();
    expect(profileOnlyRes.registration.pushToStartToken).toBe(pushToStartToken);

    expect(() =>
      apnsDeviceRegisterParamsSchema.parse({
        deviceToken,
        pushToStartToken: "bad-token!",
      }),
    ).toThrow();

    const regRes = apnsDeviceRegisterResultSchema.parse({
      registered: true,
      apnsEnabled: true,
      registration: {
        deviceId: "client-ios-1",
        deviceToken,
        environment: "sandbox",
        pushToStartToken,
        preferences: prefs,
        registeredAt: "2026-12-25T08:00:00.000Z",
        updatedAt: "2026-12-25T08:00:00.000Z",
      },
    });
    expect(regRes.registration.pushToStartToken).toBe(pushToStartToken);
    expect(regRes.registration.preferences?.liveActivitiesEnabled).toBe(false);

    const laRegParams = apnsLiveActivityRegisterParamsSchema.parse({
      activityPushToken,
      activityId: "act-live-1",
      environment: "sandbox",
      bundleId: "dev.koto.ios",
    });
    expect(laRegParams.activityPushToken).toBe(activityPushToken);

    expect(() =>
      apnsLiveActivityRegisterParamsSchema.parse({
        activityPushToken: "short",
      }),
    ).toThrow();

    const laRegRes = apnsLiveActivityRegisterResultSchema.parse({
      registered: true,
      apnsEnabled: true,
      deviceId: "client-ios-1",
      activityPushToken,
      activityId: "act-live-1",
      environment: "sandbox",
      bundleId: "dev.koto.ios",
      updatedAt: "2026-12-25T08:01:00.000Z",
    });
    expect(laRegRes.registered).toBe(true);

    const laUnregParams = apnsLiveActivityUnregisterParamsSchema.parse({
      activityPushToken,
    });
    expect(laUnregParams.activityPushToken).toBe(activityPushToken);

    const laUnregRes = apnsLiveActivityUnregisterResultSchema.parse({
      unregistered: true,
      removedCount: 1,
    });
    expect(laUnregRes.removedCount).toBe(1);
  });

  it("validates Live Activity aggregate state, activity snapshot, and turn notification payloads", () => {
    expect(APNS_ACTIVITY_PHASES).toEqual([
      "starting",
      "running",
      "waiting_for_approval",
      "waiting_for_input",
      "completed",
      "failed",
      "stale",
    ]);
    expect(APNS_ACTIVITY_ROW_KINDS).toEqual(["coding_session", "dispatch_proposal"]);
    expect(APNS_TURN_NOTIFICATION_EVENT_KINDS).toEqual(["turn_completed", "turn_failed"]);
    expect(APNS_TURN_NOTIFICATION_SESSION_KINDS).toEqual(["coding", "mind"]);
    expect(APNS_CATEGORY_TURN_NOTIFICATION).toBe("KOTO_TURN_NOTIFICATION");
    expect(APNS_LIVE_ACTIVITY_MAX_ROWS).toBe(5);
    expect(APNS_TERMINAL_NOTIFICATION_FRESHNESS_MS).toBe(120_000);

    const row = apnsActivityRowSchema.parse({
      rowKey: "session:sess-1",
      kind: "coding_session",
      machineId: "machine-1",
      machineName: "Mac Studio",
      projectId: "proj-koto",
      projectName: "Koto",
      sessionId: "sess-1",
      title: "实现通知闭环",
      subtitle: "Koto",
      phase: "running",
      statusLabel: "运行中",
      updatedAt: "2026-12-25T08:02:00.000Z",
      deepLink: "koto://session/sess-1",
    });
    expect(row.phase).toBe("running");

    const aggregate = apnsActivityAggregateStateSchema.parse({
      activeCount: 1,
      updatedAt: "2026-12-25T08:02:00.000Z",
      activities: [row],
    });
    expect(aggregate.activities).toHaveLength(1);

    const snapshot = apnsActivitySnapshotResultSchema.parse({
      apnsEnabled: true,
      aggregate,
      epochId: "hub-epoch-1",
      hubSeq: 88,
      fetchedAt: "2026-12-25T08:02:01.000Z",
    });
    expect(snapshot.aggregate.activeCount).toBe(1);

    const codingTurn = apnsTurnNotificationPayloadSchema.parse({
      action: "notify",
      eventKind: "turn_completed",
      sessionKind: "coding",
      machineId: "machine-1",
      machineName: "Mac Studio",
      projectId: "proj-koto",
      projectName: "Koto",
      sessionId: "sess-1",
      turnId: "turn-1",
      title: "实现通知闭环",
      body: "已完成 · Koto",
      deepLink: "koto://session/sess-1",
      updatedAt: "2026-12-25T08:03:00.000Z",
      timestamp: "2026-12-25T08:03:01.000Z",
    });
    expect(codingTurn.eventKind).toBe("turn_completed");

    const mindTurn = apnsTurnNotificationPayloadSchema.parse({
      action: "notify",
      eventKind: "turn_failed",
      sessionKind: "mind",
      sessionId: "mind-sess-1",
      turnId: "mind-turn-1",
      title: "助理",
      body: "执行失败",
      deepLink: "koto://mind/mind-sess-1",
      updatedAt: "2026-12-25T08:04:00.000Z",
      timestamp: "2026-12-25T08:04:01.000Z",
    });
    expect(mindTurn.sessionKind).toBe("mind");
    expect(mindTurn.machineId).toBeUndefined();
  });
});
