import {
  APNS_CATEGORY_DISPATCH_PROPOSAL,
  APNS_CATEGORY_MIND_APPROVAL,
  APNS_CATEGORY_MIND_QUESTION,
  APNS_CATEGORY_RUNTIME_REQUEST,
  APNS_CATEGORY_TURN_NOTIFICATION,
  APNS_TERMINAL_NOTIFICATION_FRESHNESS_MS,
  type ApnsActivityAggregateState,
  type ApnsActivityRow,
  type ApnsDeviceRegistration,
  type ApnsEnvironment,
  type ApnsNotificationPreferences,
  type ApprovalKind,
  type ApprovalSnapshotStatus,
  apnsActivityAggregateStateSchema,
  apnsApprovalNotificationPayloadSchema,
  apnsTurnNotificationPayloadSchema,
  DEFAULT_APNS_NOTIFICATION_PREFERENCES,
  type DispatchProposal,
} from "@koto/protocol";
import type { ResolvedHubApnsConfig } from "../config.ts";
import type {
  ApnsDevicePushProfile,
  ApnsLiveActivityRecord,
  HubStore,
  IndexedRuntimeRequestRecord,
  LiveSessionTurnTerminalEvent,
} from "../store.ts";
import {
  activityPhaseStatusLabel,
  buildMindSessionDeepLink,
  buildSessionDeepLink,
  formatDispatchActionLabel,
  isManualStopReason,
} from "./activity-state.ts";
import { ApnsHttp2Client, type ApnsSendRequest } from "./client.ts";
import { buildApnsCollapseId, buildApnsTurnCollapseId } from "./collapse-id.ts";
import {
  buildFittedLiveActivityPayload,
  buildLiveActivityTopic,
  computeLiveActivityStaleDateSeconds,
  LIVE_ACTIVITY_END_DISMISSAL_EMPTY_SECONDS,
  LIVE_ACTIVITY_END_DISMISSAL_WITH_CONTENT_SECONDS,
  type LiveActivityAlertPayload,
} from "./live-activity-payload.ts";

export const TERMINAL_NOTIFICATION_FRESHNESS_MS = APNS_TERMINAL_NOTIFICATION_FRESHNESS_MS;
export const LIVE_ACTIVITY_UPDATE_THROTTLE_MS = 15 * 1000; // 15 seconds
export const LIVE_ACTIVITY_REMOTE_START_DEDUP_MS = 60 * 1000; // 60 seconds
export const LIVE_ACTIVITY_FRESHLY_ARMED_GRACE_MS = 2 * 60 * 1000; // 2 minutes
export const LIVE_ACTIVITY_ENDED_BASELINE_RETENTION_MS = 60 * 60 * 1000; // 60 minutes
export const LIVE_ACTIVITY_IDLE_SWEEP_INTERVAL_MS = 60 * 1000; // 60 seconds

export interface ApnsPushServiceOptions {
  readonly config: ResolvedHubApnsConfig;
  readonly store: HubStore;
  readonly now?: () => number;
  readonly idleSweepIntervalMs?: number;
}

export interface ApnsWithdrawApprovalInput {
  readonly kind: ApprovalKind;
  readonly approvalId: string;
  readonly status: ApprovalSnapshotStatus;
  readonly machineId: string;
  readonly machineName?: string;
  readonly projectId?: string;
  readonly projectName?: string;
  readonly sessionId?: string;
  readonly turnId?: string;
  readonly force?: boolean;
}

export interface ApnsMindTurnNotificationInput {
  readonly eventKind: "turn_completed" | "turn_failed";
  readonly sessionId: string;
  readonly turnId?: string;
  readonly sessionTitle?: string;
  readonly assistantDisplayName?: string;
  readonly updatedAt?: string;
}

interface ClientApnsDeviceState {
  readonly deviceId: string;
  readonly deviceTokens: readonly ApnsDeviceRegistration[];
  readonly pushToStartToken?: string;
  readonly preferences: ApnsNotificationPreferences;
  readonly environment: ApnsEnvironment;
  readonly bundleId?: string;
  readonly liveActivity?: ApnsLiveActivityRecord;
}

interface ResolvedTerminalAlertItem {
  readonly event: LiveSessionTurnTerminalEvent;
  readonly title: string;
  readonly projectName?: string;
  readonly updatedAt: string;
  readonly dedupKey: string;
}

const GENERIC_MIND_TITLES = new Set(["mind", "mind session"]);

export function normalizeKnownProjectId(projectId: string | undefined): string | undefined {
  return projectId !== undefined && projectId !== "unknown" ? projectId : undefined;
}

function truncateText(value: string, maxChars: number): string {
  const normalized = value.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxChars) {
    return normalized;
  }
  return `${normalized.slice(0, Math.max(1, maxChars - 1))}…`;
}

function parseAggregateJsonSafe(raw: string | undefined): ApnsActivityAggregateState | null {
  if (raw === undefined || raw.length === 0) {
    return null;
  }
  try {
    const parsed = apnsActivityAggregateStateSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function areActivityRowsEqual(a: ApnsActivityRow, b: ApnsActivityRow): boolean {
  return (
    a.rowKey === b.rowKey &&
    a.kind === b.kind &&
    a.machineId === b.machineId &&
    a.machineName === b.machineName &&
    a.projectId === b.projectId &&
    a.projectName === b.projectName &&
    a.sessionId === b.sessionId &&
    a.approvalId === b.approvalId &&
    a.title === b.title &&
    a.subtitle === b.subtitle &&
    a.phase === b.phase &&
    a.statusLabel === b.statusLabel &&
    a.updatedAt === b.updatedAt &&
    a.deepLink === b.deepLink
  );
}

function areAggregatesStructurallyEqual(
  prev: ApnsActivityAggregateState | null,
  next: ApnsActivityAggregateState,
): boolean {
  if (prev === null) {
    return false;
  }
  if (prev.activeCount !== next.activeCount || prev.activities.length !== next.activities.length) {
    return false;
  }
  for (let i = 0; i < prev.activities.length; i += 1) {
    const a = prev.activities[i];
    const b = next.activities[i];
    if (a === undefined || b === undefined || !areActivityRowsEqual(a, b)) {
      return false;
    }
  }
  return true;
}

function shouldBypassLiveActivityThrottle(
  prev: ApnsActivityAggregateState | null,
  next: ApnsActivityAggregateState,
): boolean {
  if (prev === null) {
    return true;
  }
  if (prev.activeCount !== next.activeCount) {
    return true;
  }
  if (prev.activities.length !== next.activities.length) {
    return true;
  }
  const prevByKey = new Map(prev.activities.map((row) => [row.rowKey, row]));
  for (const row of next.activities) {
    const prevRow = prevByKey.get(row.rowKey);
    if (prevRow === undefined) {
      return true;
    }
    if (prevRow.phase !== row.phase) {
      return true;
    }
    if (
      (row.phase === "waiting_for_approval" || row.phase === "waiting_for_input") &&
      (prevRow.approvalId !== row.approvalId || prevRow.updatedAt !== row.updatedAt)
    ) {
      return true;
    }
  }
  return false;
}

function hasTerminalDisplayContent(aggregate: ApnsActivityAggregateState | null): boolean {
  if (aggregate === null || aggregate.activities.length === 0 || aggregate.activeCount > 0) {
    return false;
  }
  return aggregate.activities.some((row) => row.phase === "completed" || row.phase === "failed");
}

function buildLiveActivityAlertPayload(
  items: readonly ResolvedTerminalAlertItem[],
): LiveActivityAlertPayload | undefined {
  if (items.length === 0) {
    return undefined;
  }
  const failed = items.filter((item) => item.event.eventKind === "turn_failed");
  const completed = items.filter((item) => item.event.eventKind === "turn_completed");

  if (failed.length > 0) {
    const onlyFailed = failed[0];
    if (failed.length === 1 && onlyFailed !== undefined) {
      const body =
        onlyFailed.projectName !== undefined && onlyFailed.projectName.trim().length > 0
          ? `执行失败 · ${onlyFailed.projectName.trim()}`
          : "执行失败";
      return {
        title: onlyFailed.title,
        body,
        sound: "default",
        alertURL: buildSessionDeepLink(onlyFailed.event.sessionId),
      };
    }
    return {
      alertURL: "koto://sessions",
      title: `${failed.length} 个会话执行失败`,
      body: failed.map((item) => item.title).join("，"),
      sound: "default",
    };
  }

  const onlyCompleted = completed[0];
  if (completed.length === 1 && onlyCompleted !== undefined) {
    const body =
      onlyCompleted.projectName !== undefined && onlyCompleted.projectName.trim().length > 0
        ? `已完成 · ${onlyCompleted.projectName.trim()}`
        : "已完成";
    return {
      title: onlyCompleted.title,
      body,
      sound: "default",
      alertURL: buildSessionDeepLink(onlyCompleted.event.sessionId),
    };
  }

  return {
    alertURL: "koto://sessions",
    title: `${completed.length} 个会话已完成`,
    body: completed.map((item) => item.title).join("，"),
    sound: "default",
  };
}

export class ApnsPushService {
  readonly config: ResolvedHubApnsConfig;

  private readonly store: HubStore;
  private readonly now: () => number;
  private readonly client: ApnsHttp2Client | null;
  private readonly inFlight = new Set<Promise<void>>();
  private readonly collapseQueues = new Map<string, Promise<void>>();
  private readonly liveActivityQueues = new Map<string, Promise<void>>();
  private readonly armedAtMsByDevice = new Map<string, number>();
  private readonly alertedTurnKeysByDevice = new Map<string, Set<string>>();
  private idleSweepTimer: ReturnType<typeof setInterval> | null = null;
  private beforeIdleEndRecheckHook: ((deviceId: string) => Promise<void> | void) | null = null;

  constructor(options: ApnsPushServiceOptions) {
    this.config = options.config;
    this.store = options.store;
    this.now = options.now ?? (() => Date.now());

    if (
      options.config.enabled &&
      options.config.teamId !== undefined &&
      options.config.keyId !== undefined &&
      options.config.bundleId !== undefined &&
      options.config.privateKeyPem !== undefined
    ) {
      this.client = new ApnsHttp2Client({
        teamId: options.config.teamId,
        keyId: options.config.keyId,
        bundleId: options.config.bundleId,
        environment: options.config.environment,
        privateKeyPem: options.config.privateKeyPem,
        ...(options.config.endpoint !== undefined ? { endpoint: options.config.endpoint } : {}),
        ...(options.config.ca !== undefined ? { ca: options.config.ca } : {}),
        rejectUnauthorized: options.config.rejectUnauthorized,
        jwtRefreshIntervalMs: options.config.jwtRefreshIntervalMs,
        requestTimeoutMs: options.config.requestTimeoutMs,
        now: this.now,
      });

      const sweepIntervalMs = options.idleSweepIntervalMs ?? LIVE_ACTIVITY_IDLE_SWEEP_INTERVAL_MS;
      if (sweepIntervalMs > 0) {
        this.idleSweepTimer = setInterval(() => {
          void this.sweepIdleLiveActivities();
        }, sweepIntervalMs);
        this.idleSweepTimer.unref();
      }
    } else {
      this.client = null;
    }
  }

  isEnabled(): boolean {
    return this.client !== null;
  }

  /**
   * Optional test hook invoked right between the first idle check and the second
   * re-verification check before sending `event: "end"`.
   */
  setBeforeIdleEndRecheckHook(hook: ((deviceId: string) => Promise<void> | void) | null): void {
    this.beforeIdleEndRecheckHook = hook;
  }

  /**
   * Fires an APNs alert push ONLY for a newly created pending Dispatch Proposal,
   * and silently updates/starts Live Activities (never attaching a Live Activity alert).
   */
  notifyDispatchProposalCreated(proposal: DispatchProposal): void {
    if (this.client === null || proposal.status !== "pending") {
      return;
    }
    const collapseId = buildApnsCollapseId("dispatch_proposal", proposal.proposalId);
    this.enqueueByCollapseId(collapseId, () =>
      this.sendDispatchProposalCreated(proposal, collapseId),
    );
    this.reconcileLiveActivities();
  }

  /**
   * Fires an APNs alert push ONLY for a live pending Runtime Request,
   * and silently updates/starts Live Activities (never attaching a Live Activity alert).
   */
  notifyRuntimeRequestCreated(record: IndexedRuntimeRequestRecord): void {
    if (this.client === null || record.request.status !== "pending") {
      return;
    }
    const collapseId = buildApnsCollapseId("runtime_request", record.requestId);
    this.enqueueByCollapseId(collapseId, () => this.sendRuntimeRequestCreated(record, collapseId));
    this.reconcileLiveActivities();
  }

  /**
   * Fires a privacy-safe single-ring notification for a live Coding Session turn end,
   * coordinating with active Live Activities to prevent double-ringing.
   */
  notifyCodingSessionTurnEnded(event: LiveSessionTurnTerminalEvent): void {
    this.handleCodingSessionTurnBatch([event]);
  }

  /**
   * Coordinates a batch of live Coding Session turn completions/failures with Live Activities
   * across all client devices so each device rings at most once:
   * - Active Live Activity `update`: attaches `aps.alert` (single/multi-completion) and skips regular Push.
   * - Live Activity `end`: sends regular Push + silent `end` when regular push is enabled,
   *   or attaches fallback `alert` to `end` when regular push is not enabled.
   * - No active Live Activity: sends regular APNs Alert Push as in #180.
   */
  handleCodingSessionTurnBatch(events: readonly LiveSessionTurnTerminalEvent[]): void {
    if (this.client === null) {
      return;
    }
    const devices = this.listClientDeviceStates();
    if (devices.length === 0) {
      return;
    }
    const qualifiedRaw = events.filter((event) => {
      if (event.isSubagent) {
        return false;
      }
      if (event.eventKind === "turn_completed") {
        if (
          event.status === "cancelled" ||
          event.status === "interrupted" ||
          isManualStopReason(event.stopReason) ||
          !event.hasVisibleAssistantReply
        ) {
          return false;
        }
      }
      return true;
    });

    for (const device of devices) {
      this.enqueueForDevice(device.deviceId, () =>
        this.reconcileDeviceLiveActivity(device.deviceId, {
          terminalEvents: qualifiedRaw,
        }),
      );
    }
  }

  /**
   * Fires a privacy-safe APNs alert push for Mind Session turn completion/failure
   * using the dynamic assistant display name (defaulting to "助理", never exposing "Mind").
   * Mind Sessions never enter Live Activity rows.
   */
  notifyMindSessionTurnEnded(input: ApnsMindTurnNotificationInput): void {
    if (this.client === null) {
      return;
    }
    const collapseId = buildApnsTurnCollapseId("mind", input.sessionId, input.turnId);
    this.enqueueByCollapseId(collapseId, () => this.sendMindSessionTurnEnded(input, collapseId));
  }

  notifyMindRequest(input: ApnsWithdrawApprovalInput, expiresAt?: string) {
    if (this.client === null) return;
    const { kind, approvalId } = input;
    const collapseId = buildApnsCollapseId(kind, approvalId);
    this.enqueueByCollapseId(collapseId, async () => {
      const tokens = this.filterAlertTokens(this.listActiveTokensSafe(), "approval");
      if (!tokens.length) return;
      const now = this.now();
      if (expiresAt && Date.parse(expiresAt) <= now) return;
      this.store.markApnsApprovalPushed(collapseId, kind, approvalId, now);
      const category =
        kind === "mind_approval" ? APNS_CATEGORY_MIND_APPROVAL : APNS_CATEGORY_MIND_QUESTION;
      const summary = kind === "mind_approval" ? "有一项权限请求待处理" : "有一组问题待回复";
      const koto = apnsApprovalNotificationPayloadSchema.parse({
        ...input,
        collapseId,
        category,
        summary,
        action: "notify",
        expiresAt,
        timestamp: new Date(now).toISOString(),
      });
      await this.deliverToTokens(tokens, {
        pushType: "alert",
        priority: 10,
        collapseId,
        ...(expiresAt ? { expirationEpochSeconds: Math.floor(Date.parse(expiresAt) / 1000) } : {}),
        payload: {
          aps: {
            alert: { title: input.machineName, body: summary },
            category,
            sound: "default",
            "interruption-level": "time-sensitive",
            "thread-id": "koto-approval-session-" + input.sessionId,
          },
          koto,
        },
      });
    });
  }

  /**
   * Fires a silent background push carrying the exact same `apns-collapse-id` so iOS
   * collapses and removes the lock-screen approval banner across devices,
   * and silently reconciles Live Activities.
   */
  withdrawApproval(input: ApnsWithdrawApprovalInput): void {
    if (this.client === null) {
      return;
    }
    const collapseId = buildApnsCollapseId(input.kind, input.approvalId);
    this.enqueueByCollapseId(collapseId, () => this.sendWithdrawal(input, collapseId));
    this.reconcileLiveActivities();
  }

  /**
   * Triggers silent Live Activity reconciliation (Push-to-Start / throttled update / end)
   * across all client devices (or a single target deviceId).
   */
  reconcileLiveActivities(options?: { readonly deviceId?: string }): void {
    if (this.client === null) {
      return;
    }
    if (options?.deviceId !== undefined) {
      const targetDeviceId = options.deviceId;
      this.enqueueForDevice(targetDeviceId, () =>
        this.reconcileDeviceLiveActivity(targetDeviceId, {}),
      );
      return;
    }
    const devices = this.listClientDeviceStates();
    for (const device of devices) {
      this.enqueueForDevice(device.deviceId, () =>
        this.reconcileDeviceLiveActivity(device.deviceId, {}),
      );
    }
  }

  /**
   * Called immediately after a client registers a new `activityPushToken`.
   * Starts the 2-minute freshly-armed grace window and sends an immediate SILENT replay
   * (`alert: null`) to align the Live Activity card.
   */
  handleLiveActivityRegistered(deviceId: string): void {
    this.armedAtMsByDevice.set(deviceId, this.now());
    if (this.client === null) {
      return;
    }
    this.enqueueForDevice(deviceId, () =>
      this.reconcileDeviceLiveActivity(deviceId, { isReplay: true }),
    );
  }

  handleLiveActivityUnregistered(deviceId: string): void {
    this.armedAtMsByDevice.delete(deviceId);
  }

  /**
   * Called after `apns.device.register`.
   * - If `liveActivitiesEnabled` is toggled to `false` and an `activityPushToken` exists,
   *   immediately sends a contentless `event: "end"` (`dismissal-date: now + 15`).
   * - Otherwise reconciles the device (e.g., Push-to-Start if active work already exists).
   */
  handleDeviceRegistrationUpdated(registration: ApnsDeviceRegistration): void {
    if (this.client === null) {
      return;
    }
    const prefs = registration.preferences ?? DEFAULT_APNS_NOTIFICATION_PREFERENCES;
    if (!prefs.liveActivitiesEnabled) {
      this.enqueueForDevice(registration.deviceId, () =>
        this.endLiveActivityForDisabledDevice(registration.deviceId),
      );
      return;
    }
    if (registration.pushToStartToken !== undefined) {
      this.enqueueForDevice(registration.deviceId, () =>
        this.reconcileDeviceLiveActivity(registration.deviceId, {}),
      );
    }
  }

  /**
   * Periodic (and directly testable) idle sweep:
   * 1. Prunes ended baselines older than 60 minutes.
   * 2. Finds armed Live Activities past their display TTL and grace window,
   *    re-checks current activity right before ending to prevent prematurely closing
   *    newly started work, and sends `event: "end"`.
   */
  async sweepIdleLiveActivities(): Promise<void> {
    if (this.client === null) {
      return;
    }
    const nowMs = this.now();
    try {
      this.store.pruneExpiredEndedLiveActivityBaselines(
        nowMs - LIVE_ACTIVITY_ENDED_BASELINE_RETENTION_MS,
        nowMs,
      );
    } catch {
      return;
    }

    let activeActivities: ApnsLiveActivityRecord[] = [];
    try {
      activeActivities = this.store
        .listActiveApnsLiveActivities()
        .filter((la) => la.activityPushToken !== undefined);
    } catch {
      return;
    }

    const tasks: Promise<void>[] = [];
    for (const la of activeActivities) {
      tasks.push(
        this.enqueueForDevice(la.deviceId, () => this.sweepIdleLiveActivityForDevice(la.deviceId)),
      );
    }
    await Promise.allSettled(tasks);
  }

  async flushPending(): Promise<void> {
    while (this.inFlight.size > 0) {
      await Promise.allSettled([...this.inFlight]);
    }
  }

  async close(): Promise<void> {
    if (this.idleSweepTimer !== null) {
      clearInterval(this.idleSweepTimer);
      this.idleSweepTimer = null;
    }
    await this.flushPending();
    if (this.client !== null) {
      await this.client.close();
    }
  }

  /**
   * Strictly serializes notify and withdrawal pushes sharing the same `apns-collapse-id`
   * in FIFO order so a silent withdrawal can never overtake an in-flight alert push.
   */
  private enqueueByCollapseId(collapseId: string, task: () => Promise<void>): void {
    const previous = this.collapseQueues.get(collapseId) ?? Promise.resolve();
    const run = previous
      .then(async () => {
        await task();
      })
      .catch(() => {
        // Never propagate APNs network/push errors into Hub RPC/sync critical paths.
      });

    this.collapseQueues.set(collapseId, run);
    this.inFlight.add(run);
    void run.finally(() => {
      this.inFlight.delete(run);
      if (this.collapseQueues.get(collapseId) === run) {
        this.collapseQueues.delete(collapseId);
      }
    });
  }

  /**
   * Strictly serializes Live Activity & coordinated turn notification operations per deviceId.
   */
  private enqueueForDevice(deviceId: string, task: () => Promise<void>): Promise<void> {
    const previous = this.liveActivityQueues.get(deviceId) ?? Promise.resolve();
    const run = previous
      .then(async () => {
        await task();
      })
      .catch(() => {
        // Never propagate APNs network/push errors into Hub RPC/sync critical paths.
      });

    this.liveActivityQueues.set(deviceId, run);
    this.inFlight.add(run);
    void run.finally(() => {
      this.inFlight.delete(run);
      if (this.liveActivityQueues.get(deviceId) === run) {
        this.liveActivityQueues.delete(deviceId);
      }
    });
    return run;
  }

  private async reconcileDeviceLiveActivity(
    deviceId: string,
    options: {
      readonly isReplay?: boolean;
      readonly terminalEvents?: readonly LiveSessionTurnTerminalEvent[];
    },
  ): Promise<void> {
    if (this.client === null) {
      return;
    }
    const device = this.getClientDeviceState(deviceId);
    if (device === undefined) {
      return;
    }

    const nowMs = this.now();
    const nowSec = Math.floor(nowMs / 1000);
    let projection: {
      readonly aggregate: ApnsActivityAggregateState;
      readonly maxExpiresAtMs: number | null;
    };
    try {
      projection = this.store.buildApnsActivityProjection(nowMs);
    } catch {
      return;
    }

    const { aggregate, maxExpiresAtMs } = projection;
    const liveActivity = device.liveActivity;
    const prevAggregate = parseAggregateJsonSafe(liveActivity?.lastAggregateJson);
    const rawEndedBaseline = parseAggregateJsonSafe(liveActivity?.endedBaselineJson);
    const endedBaselineRefMs =
      liveActivity?.endedAtMs ??
      (rawEndedBaseline !== null ? Date.parse(rawEndedBaseline.updatedAt) : Number.NaN);
    const endedBaseline =
      rawEndedBaseline !== null &&
      Number.isFinite(endedBaselineRefMs) &&
      nowMs - endedBaselineRefMs < LIVE_ACTIVITY_ENDED_BASELINE_RETENTION_MS
        ? rawEndedBaseline
        : null;

    const terminalItems = this.resolveQualifiedTerminalItems(
      device.deviceId,
      options.terminalEvents ?? [],
      device.preferences,
      prevAggregate,
      endedBaseline,
      nowMs,
    );

    const hasRegularPush =
      device.preferences.notificationsEnabled && device.deviceTokens.length > 0;
    const activeToken = liveActivity?.activityPushToken;

    // 1. Live Activities disabled on this device -> end any stale activity token, regular push handles turns
    if (!device.preferences.liveActivitiesEnabled) {
      if (activeToken !== undefined) {
        await this.sendContentlessEnd(device, activeToken, nowMs);
      }
      if (hasRegularPush && terminalItems.length > 0) {
        await this.deliverRegularTurnAlertsToDevice(device, terminalItems, nowMs);
      }
      return;
    }

    // 2. Device has an armed Live Activity (activityPushToken present)
    if (activeToken !== undefined) {
      // 2a. Immediate silent replay after apns.live_activity.register (always sends update, never ends)
      if (options.isReplay === true) {
        await this.sendLiveActivityUpdate({
          device,
          activityPushToken: activeToken,
          aggregate,
          maxExpiresAtMs,
          nowMs,
          nowSec,
        });
        return;
      }

      // 2b. Aggregate is currently empty
      if (aggregate.activities.length === 0) {
        const armedAtMs = this.armedAtMsByDevice.get(deviceId);
        const insideGraceWindow =
          armedAtMs !== undefined && nowMs - armedAtMs < LIVE_ACTIVITY_FRESHLY_ARMED_GRACE_MS;

        if (insideGraceWindow) {
          // Honor 2m freshly-armed grace window: do not end prematurely.
          // If the card previously showed rows (e.g. session was just settled), send silent update to clear them.
          if (prevAggregate !== null && prevAggregate.activities.length > 0) {
            await this.sendLiveActivityUpdate({
              device,
              activityPushToken: activeToken,
              aggregate,
              maxExpiresAtMs,
              nowMs,
              nowSec,
            });
          }
          // If fresh terminal events occurred while inside grace window and couldn't update terminal rows,
          // coordinate via regular Push if enabled.
          if (hasRegularPush && terminalItems.length > 0) {
            await this.deliverRegularTurnAlertsToDevice(device, terminalItems, nowMs);
          }
          return;
        }

        // Outside freshly-armed grace window -> transition Live Activity to event: "end".
        // Do NOT fall back to prevAggregate when aggregate is empty (e.g. last completed session
        // was marked Settled or terminal rows expired): send a contentless end (dismissal +15s).
        const terminalEndAggregate =
          terminalItems.length > 0
            ? this.buildTerminalAggregateForEnd(terminalItems, nowMs)
            : undefined;

        const alertPayload =
          !hasRegularPush && terminalItems.length > 0
            ? buildLiveActivityAlertPayload(terminalItems)
            : undefined;

        if (hasRegularPush && terminalItems.length > 0) {
          await this.deliverRegularTurnAlertsToDevice(device, terminalItems, nowMs);
        }

        await this.sendLiveActivityEnd({
          device,
          activityPushToken: activeToken,
          ...(terminalEndAggregate !== undefined ? { endAggregate: terminalEndAggregate } : {}),
          ...(alertPayload !== undefined ? { alert: alertPayload } : {}),
          baselineJson:
            terminalEndAggregate !== undefined
              ? JSON.stringify(terminalEndAggregate)
              : (liveActivity?.lastAggregateJson ?? null),
          nowMs,
          nowSec,
        });
        if (alertPayload !== undefined) {
          this.markTurnItemsAlerted(device.deviceId, terminalItems);
        }
        return;
      }

      // 2c. Aggregate has displayable rows -> event: "update"
      const updateAlert =
        device.preferences.notificationsEnabled && terminalItems.length > 0
          ? buildLiveActivityAlertPayload(terminalItems)
          : undefined;

      const bypassThrottle =
        updateAlert !== undefined || shouldBypassLiveActivityThrottle(prevAggregate, aggregate);

      if (!bypassThrottle) {
        if (areAggregatesStructurallyEqual(prevAggregate, aggregate)) {
          return;
        }
        const lastDelivery = liveActivity?.lastDeliveryAtMs;
        if (lastDelivery !== undefined && nowMs - lastDelivery < LIVE_ACTIVITY_UPDATE_THROTTLE_MS) {
          return;
        }
      }

      // A new turn must replace the previous completion promptly, without ringing.
      // Keep routine edits and approval updates on the low-priority path.
      const workStarted = aggregate.activities.some(
        (row) =>
          (row.phase === "starting" || row.phase === "running") &&
          !prevAggregate?.activities.some(
            (old) =>
              old.rowKey === row.rowKey && (old.phase === "starting" || old.phase === "running"),
          ),
      );
      const updateResult = await this.sendLiveActivityUpdate({
        workStarted,
        device,
        activityPushToken: activeToken,
        aggregate,
        maxExpiresAtMs,
        ...(updateAlert !== undefined ? { alert: updateAlert } : {}),
        nowMs,
        nowSec,
      });

      if (updateResult.ok && updateAlert !== undefined) {
        this.markTurnItemsAlerted(device.deviceId, terminalItems);
      } else if (updateResult.isInvalidToken && hasRegularPush && terminalItems.length > 0) {
        // Stale activityPushToken was cleared; fall back to regular Push so the user doesn't miss the alert.
        await this.deliverRegularTurnAlertsToDevice(device, terminalItems, nowMs);
      }
      return;
    }

    // 3. Device has NO active Live Activity
    // 3a. Deliver regular APNs Alert Push for any qualifying terminal events (as in #180)
    if (hasRegularPush && terminalItems.length > 0) {
      await this.deliverRegularTurnAlertsToDevice(device, terminalItems, nowMs);
    }

    // 3b. Attempt Push-to-Start if pushToStartToken exists and activeCount > 0
    if (device.pushToStartToken !== undefined && aggregate.activeCount > 0) {
      await this.maybeSendPushToStart({
        device,
        pushToStartToken: device.pushToStartToken,
        aggregate,
        maxExpiresAtMs,
        nowMs,
        nowSec,
      });
    }
  }

  private async endLiveActivityForDisabledDevice(deviceId: string): Promise<void> {
    if (this.client === null) {
      return;
    }
    const device = this.getClientDeviceState(deviceId);
    const activeToken = device?.liveActivity?.activityPushToken;
    if (device === undefined || activeToken === undefined) {
      this.armedAtMsByDevice.delete(deviceId);
      return;
    }
    await this.sendContentlessEnd(device, activeToken, this.now());
  }

  private async sendContentlessEnd(
    device: ClientApnsDeviceState,
    activityPushToken: string,
    nowMs: number,
  ): Promise<void> {
    await this.sendLiveActivityEnd({
      device,
      activityPushToken,
      baselineJson: device.liveActivity?.lastAggregateJson ?? null,
      nowMs,
      nowSec: Math.floor(nowMs / 1000),
    });
  }

  private async sweepIdleLiveActivityForDevice(deviceId: string): Promise<void> {
    if (this.client === null) {
      return;
    }
    const nowMs = this.now();
    const initialDevice = this.getClientDeviceState(deviceId);
    const initialToken = initialDevice?.liveActivity?.activityPushToken;
    if (initialDevice === undefined || initialToken === undefined) {
      return;
    }

    // Respect 2-minute freshly-armed grace window
    const armedAtMs = this.armedAtMsByDevice.get(deviceId);
    if (armedAtMs !== undefined && nowMs - armedAtMs < LIVE_ACTIVITY_FRESHLY_ARMED_GRACE_MS) {
      return;
    }

    // First check: if active or within 15m terminal TTL, do not end
    let firstProjection: {
      readonly aggregate: ApnsActivityAggregateState;
      readonly maxExpiresAtMs: number | null;
    };
    try {
      firstProjection = this.store.buildApnsActivityProjection(nowMs);
    } catch {
      return;
    }
    if (
      firstProjection.aggregate.activeCount > 0 ||
      firstProjection.aggregate.activities.length > 0
    ) {
      return;
    }

    // Allow tests to inject concurrent newly-started work before the re-check
    if (this.beforeIdleEndRecheckHook !== null) {
      await this.beforeIdleEndRecheckHook(deviceId);
    }

    // Second re-check right before sending `event: "end"` so newly started work is never closed prematurely
    const recheckNowMs = this.now();
    const latestDevice = this.getClientDeviceState(deviceId);
    const latestToken = latestDevice?.liveActivity?.activityPushToken;
    if (latestDevice === undefined || latestToken === undefined || latestToken !== initialToken) {
      return;
    }

    let recheckProjection: {
      readonly aggregate: ApnsActivityAggregateState;
      readonly maxExpiresAtMs: number | null;
    };
    try {
      recheckProjection = this.store.buildApnsActivityProjection(recheckNowMs);
    } catch {
      return;
    }
    if (
      recheckProjection.aggregate.activeCount > 0 ||
      recheckProjection.aggregate.activities.length > 0
    ) {
      // Newly started work appeared before end -> update the Live Activity instead of ending!
      await this.sendLiveActivityUpdate({
        device: latestDevice,
        activityPushToken: latestToken,
        aggregate: recheckProjection.aggregate,
        maxExpiresAtMs: recheckProjection.maxExpiresAtMs,
        nowMs: recheckNowMs,
        nowSec: Math.floor(recheckNowMs / 1000),
      });
      return;
    }

    const prevAggregate = parseAggregateJsonSafe(latestDevice.liveActivity?.lastAggregateJson);
    const prevHasUnsettledTerminal =
      prevAggregate !== null &&
      hasTerminalDisplayContent(prevAggregate) &&
      prevAggregate.activities.every((row) => {
        if (row.kind !== "coding_session" || row.sessionId === undefined) {
          return true;
        }
        const session = this.getSessionSafe(row.sessionId);
        return (
          session !== undefined && session.status !== "settled" && session.status !== "archived"
        );
      });
    const endAggregate = prevHasUnsettledTerminal ? prevAggregate : undefined;

    await this.sendLiveActivityEnd({
      device: latestDevice,
      activityPushToken: latestToken,
      ...(endAggregate !== undefined ? { endAggregate } : {}),
      baselineJson: latestDevice.liveActivity?.lastAggregateJson ?? null,
      nowMs: recheckNowMs,
      nowSec: Math.floor(recheckNowMs / 1000),
    });
  }

  private async maybeSendPushToStart(input: {
    readonly device: ClientApnsDeviceState;
    readonly pushToStartToken: string;
    readonly aggregate: ApnsActivityAggregateState;
    readonly maxExpiresAtMs: number | null;
    readonly nowMs: number;
    readonly nowSec: number;
  }): Promise<void> {
    if (this.client === null) {
      return;
    }
    const { device, pushToStartToken, aggregate, maxExpiresAtMs, nowMs, nowSec } = input;
    const bundleId = device.bundleId ?? this.config.bundleId;
    if (bundleId === undefined) {
      return;
    }

    const queuedAt = device.liveActivity?.remoteStartQueuedAtMs;
    const startedAt = device.liveActivity?.remoteStartedAtMs;
    if (
      (queuedAt !== undefined && nowMs - queuedAt < LIVE_ACTIVITY_REMOTE_START_DEDUP_MS) ||
      (startedAt !== undefined && nowMs - startedAt < LIVE_ACTIVITY_REMOTE_START_DEDUP_MS)
    ) {
      return;
    }

    try {
      this.store.updateApnsLiveActivityDeliveryState({
        deviceId: device.deviceId,
        environment: device.environment,
        bundleId,
        remoteStartQueuedAtMs: nowMs,
        nowMs,
      });
    } catch {
      return;
    }

    const staleDateSec = computeLiveActivityStaleDateSeconds(aggregate, maxExpiresAtMs, nowSec);
    const fitted = buildFittedLiveActivityPayload({
      event: "start",
      timestampSec: nowSec,
      staleDateSec,
      aggregate,
    });

    const res = await this.client.send({
      deviceToken: pushToStartToken,
      environment: device.environment,
      bundleId,
      topic: buildLiveActivityTopic(bundleId),
      pushType: "liveactivity",
      priority: 10,
      payload: fitted.payload,
    });

    if (res.ok) {
      try {
        this.store.updateApnsLiveActivityDeliveryState({
          deviceId: device.deviceId,
          environment: device.environment,
          bundleId,
          remoteStartedAtMs: nowMs,
          lastAggregateJson: JSON.stringify(fitted.aggregate ?? aggregate),
          lastDeliveryAtMs: nowMs,
          endedAtMs: null,
          nowMs,
        });
      } catch {
        // Store may be closing
      }
      return;
    }

    if (res.isInvalidToken) {
      try {
        this.store.clearApnsPushToStartToken(pushToStartToken);
        this.store.updateApnsLiveActivityDeliveryState({
          deviceId: device.deviceId,
          environment: device.environment,
          bundleId,
          remoteStartQueuedAtMs: null,
          nowMs,
        });
      } catch {
        // Store may be closing
      }
      return;
    }

    // Transient failure: clear queued dedup timestamp so a subsequent trigger may retry
    try {
      this.store.updateApnsLiveActivityDeliveryState({
        deviceId: device.deviceId,
        environment: device.environment,
        bundleId,
        remoteStartQueuedAtMs: null,
        nowMs,
      });
    } catch {
      // Store may be closing
    }
  }

  private async sendLiveActivityUpdate(input: {
    readonly device: ClientApnsDeviceState;
    readonly activityPushToken: string;
    readonly aggregate: ApnsActivityAggregateState;
    readonly maxExpiresAtMs: number | null;
    readonly workStarted?: boolean;
    readonly alert?: LiveActivityAlertPayload;
    readonly nowMs: number;
    readonly nowSec: number;
  }): Promise<{ readonly ok: boolean; readonly isInvalidToken: boolean }> {
    if (this.client === null) {
      return { ok: false, isInvalidToken: false };
    }
    const { device, activityPushToken, aggregate, maxExpiresAtMs, alert, nowMs, nowSec } = input;
    const bundleId = device.bundleId ?? this.config.bundleId;
    if (bundleId === undefined) {
      return { ok: false, isInvalidToken: false };
    }

    const staleDateSec = computeLiveActivityStaleDateSeconds(aggregate, maxExpiresAtMs, nowSec);
    const fitted = buildFittedLiveActivityPayload({
      event: "update",
      timestampSec: nowSec,
      staleDateSec,
      aggregate,
      ...(alert !== undefined ? { alert } : {}),
    });

    const res = await this.client.send({
      deviceToken: activityPushToken,
      environment: device.environment,
      bundleId,
      topic: buildLiveActivityTopic(bundleId),
      pushType: "liveactivity",
      priority: alert !== undefined || input.workStarted === true ? 10 : 5,
      payload: fitted.payload,
    });

    if (res.ok) {
      try {
        this.store.updateApnsLiveActivityDeliveryState({
          deviceId: device.deviceId,
          environment: device.environment,
          bundleId,
          lastAggregateJson: JSON.stringify(fitted.aggregate ?? aggregate),
          lastDeliveryAtMs: nowMs,
          endedAtMs: null,
          nowMs,
        });
      } catch {
        // Store may be closing
      }
      return { ok: true, isInvalidToken: false };
    }

    if (res.isInvalidToken) {
      this.armedAtMsByDevice.delete(device.deviceId);
      try {
        this.store.clearApnsLiveActivityPushToken(activityPushToken, nowMs);
      } catch {
        // Store may be closing
      }
      return { ok: false, isInvalidToken: true };
    }

    return { ok: false, isInvalidToken: false };
  }

  private async sendLiveActivityEnd(input: {
    readonly device: ClientApnsDeviceState;
    readonly activityPushToken: string;
    readonly endAggregate?: ApnsActivityAggregateState;
    readonly alert?: LiveActivityAlertPayload;
    readonly baselineJson: string | null;
    readonly nowMs: number;
    readonly nowSec: number;
  }): Promise<void> {
    if (this.client === null) {
      return;
    }
    const { device, activityPushToken, endAggregate, alert, baselineJson, nowMs, nowSec } = input;
    const bundleId = device.bundleId ?? this.config.bundleId;
    if (bundleId === undefined) {
      return;
    }

    const dismissalDateSec =
      endAggregate !== undefined
        ? nowSec + LIVE_ACTIVITY_END_DISMISSAL_WITH_CONTENT_SECONDS
        : nowSec + LIVE_ACTIVITY_END_DISMISSAL_EMPTY_SECONDS;

    const fitted = buildFittedLiveActivityPayload({
      event: "end",
      timestampSec: nowSec,
      dismissalDateSec,
      ...(endAggregate !== undefined ? { aggregate: endAggregate } : {}),
      ...(alert !== undefined ? { alert } : {}),
    });

    const res = await this.client.send({
      deviceToken: activityPushToken,
      environment: device.environment,
      bundleId,
      topic: buildLiveActivityTopic(bundleId),
      pushType: "liveactivity",
      priority: 10,
      payload: fitted.payload,
    });

    this.armedAtMsByDevice.delete(device.deviceId);
    if (res.isInvalidToken) {
      try {
        this.store.clearApnsLiveActivityPushToken(activityPushToken, nowMs);
      } catch {
        // Store may be closing
      }
    }

    try {
      this.store.updateApnsLiveActivityDeliveryState({
        deviceId: device.deviceId,
        environment: device.environment,
        bundleId,
        clearActivityPushToken: true,
        remoteStartQueuedAtMs: null,
        remoteStartedAtMs: null,
        lastDeliveryAtMs: nowMs,
        endedAtMs: nowMs,
        endedBaselineJson: baselineJson,
        nowMs,
      });
    } catch {
      // Store may be closing
    }
  }

  private resolveQualifiedTerminalItems(
    deviceId: string,
    events: readonly LiveSessionTurnTerminalEvent[],
    preferences: ApnsNotificationPreferences,
    prevAggregate: ApnsActivityAggregateState | null,
    endedBaseline: ApnsActivityAggregateState | null,
    nowMs: number,
  ): ResolvedTerminalAlertItem[] {
    const alertedKeys = this.alertedTurnKeysByDevice.get(deviceId);
    const items: ResolvedTerminalAlertItem[] = [];
    const seenSessionIds = new Set<string>();

    for (const event of events) {
      if (preferences.onlyWhenNeeded && event.eventKind === "turn_completed") {
        continue;
      }
      if (!this.isWithinTerminalFreshness(event.completedAt, nowMs)) {
        continue;
      }
      const session = this.getSessionSafe(event.sessionId);
      if (session === undefined || session.status === "settled" || session.status === "archived") {
        continue;
      }

      const dedupKey = `${event.sessionId}:${event.turnId}:${event.eventKind}`;
      if (alertedKeys?.has(dedupKey)) {
        continue;
      }

      const expectedPhase = event.eventKind === "turn_failed" ? "failed" : "completed";
      const updatedAt = Number.isFinite(Date.parse(event.completedAt))
        ? event.completedAt
        : new Date(nowMs).toISOString();

      const rowKey = `session:${event.sessionId}`;
      const alreadyInPrev = prevAggregate?.activities.some(
        (row) =>
          row.rowKey === rowKey && row.phase === expectedPhase && row.updatedAt === updatedAt,
      );
      const alreadyInEnded = endedBaseline?.activities.some(
        (row) =>
          row.rowKey === rowKey && row.phase === expectedPhase && row.updatedAt === updatedAt,
      );
      if (alreadyInPrev === true || alreadyInEnded === true) {
        continue;
      }

      if (seenSessionIds.has(event.sessionId)) {
        continue;
      }
      seenSessionIds.add(event.sessionId);

      const knownProjectId = normalizeKnownProjectId(event.projectId);
      const project =
        knownProjectId !== undefined ? this.getProjectSafe(knownProjectId) : undefined;
      const projectName = project?.name;
      const sessionTitle = session.title.trim();
      const title = sessionTitle.length > 0 ? sessionTitle : (projectName ?? "会话");

      items.push({
        event,
        title,
        ...(projectName !== undefined ? { projectName } : {}),
        updatedAt,
        dedupKey,
      });
    }

    return items;
  }

  private markTurnItemsAlerted(
    deviceId: string,
    items: readonly ResolvedTerminalAlertItem[],
  ): void {
    let set = this.alertedTurnKeysByDevice.get(deviceId);
    if (set === undefined) {
      set = new Set<string>();
      this.alertedTurnKeysByDevice.set(deviceId, set);
    }
    for (const item of items) {
      set.add(item.dedupKey);
    }
    if (set.size > 512) {
      const trimmed = [...set].slice(-256);
      this.alertedTurnKeysByDevice.set(deviceId, new Set(trimmed));
    }
  }

  private buildTerminalAggregateForEnd(
    items: readonly ResolvedTerminalAlertItem[],
    nowMs: number,
  ): ApnsActivityAggregateState {
    const rows: ApnsActivityRow[] = items.slice(0, 5).map((item) => {
      const phase = item.event.eventKind === "turn_failed" ? "failed" : "completed";
      const machine = this.getMachineSafe(item.event.machineId);
      const knownProjectId = normalizeKnownProjectId(item.event.projectId);
      return {
        rowKey: `session:${item.event.sessionId}`,
        kind: "coding_session",
        machineId: item.event.machineId,
        ...(machine?.name !== undefined ? { machineName: machine.name } : {}),
        ...(knownProjectId !== undefined ? { projectId: knownProjectId } : {}),
        ...(item.projectName !== undefined ? { projectName: item.projectName } : {}),
        sessionId: item.event.sessionId,
        title: item.title,
        ...(item.projectName !== undefined ? { subtitle: item.projectName } : {}),
        phase,
        statusLabel: activityPhaseStatusLabel(phase),
        updatedAt: item.updatedAt,
        deepLink: buildSessionDeepLink(item.event.sessionId),
      };
    });
    return apnsActivityAggregateStateSchema.parse({
      activeCount: 0,
      updatedAt: new Date(nowMs).toISOString(),
      activities: rows,
    });
  }

  private async deliverRegularTurnAlertsToDevice(
    device: ClientApnsDeviceState,
    items: readonly ResolvedTerminalAlertItem[],
    nowMs: number,
  ): Promise<void> {
    const failedItems = items.filter((item) => item.event.eventKind === "turn_failed");
    const completedItems = items.filter((item) => item.event.eventKind === "turn_completed");

    // Coalesce multiple turn_completed items in the same sync batch into a single alert
    // matching buildLiveActivityAlertPayload, while keeping turn_failed alerts clear & intact.
    if (completedItems.length > 1) {
      const firstCompleted = completedItems[0];
      if (firstCompleted !== undefined) {
        const title = `${completedItems.length} 个会话已完成`;
        const bodyText = completedItems.map((item) => item.title).join("，");
        const deepLink = "koto://sessions";
        const sortedSessionIds = completedItems
          .map((item) => item.event.sessionId)
          .sort()
          .join(",");
        const sortedTurnIds = completedItems
          .map((item) => item.event.turnId)
          .sort()
          .join(",");
        const collapseId = buildApnsTurnCollapseId("coding", sortedSessionIds, sortedTurnIds);
        const kotoPayload = apnsTurnNotificationPayloadSchema.parse({
          action: "notify",
          eventKind: "turn_completed",
          sessionKind: "coding",
          sessionId: firstCompleted.event.sessionId,
          title,
          body: bodyText,
          deepLink,
          updatedAt: firstCompleted.updatedAt,
          timestamp: new Date(nowMs).toISOString(),
        });

        await this.deliverToTokens(device.deviceTokens, {
          pushType: "alert",
          priority: 10,
          collapseId,
          payload: {
            aps: {
              alert: {
                title,
                body: bodyText,
              },
              sound: "default",
              category: APNS_CATEGORY_TURN_NOTIFICATION,
              "interruption-level": "active",
              "thread-id": "koto-sessions-completed",
            },
            koto: kotoPayload,
          },
        });
      }
    }

    const singleItems =
      completedItems.length === 1 ? [...failedItems, ...completedItems] : failedItems;

    for (const item of singleItems) {
      const event = item.event;
      const collapseId = buildApnsTurnCollapseId("coding", event.sessionId, event.turnId);
      const machine = this.getMachineSafe(event.machineId);
      const knownProjectId = normalizeKnownProjectId(event.projectId);
      const machineName = machine?.name;
      const projectName = item.projectName;
      const statusText = event.eventKind === "turn_completed" ? "已完成" : "执行失败";
      const bodyText =
        projectName !== undefined && projectName.trim().length > 0
          ? `${statusText} · ${projectName.trim()}`
          : statusText;
      const deepLink = buildSessionDeepLink(event.sessionId);

      const kotoPayload = apnsTurnNotificationPayloadSchema.parse({
        action: "notify",
        eventKind: event.eventKind,
        sessionKind: "coding",
        machineId: event.machineId,
        ...(machineName !== undefined ? { machineName } : {}),
        ...(knownProjectId !== undefined ? { projectId: knownProjectId } : {}),
        ...(projectName !== undefined ? { projectName } : {}),
        sessionId: event.sessionId,
        turnId: event.turnId,
        title: item.title,
        body: bodyText,
        deepLink,
        updatedAt: item.updatedAt,
        timestamp: new Date(nowMs).toISOString(),
      });

      const payload: Record<string, unknown> = {
        aps: {
          alert: {
            title: item.title,
            body: bodyText,
          },
          sound: "default",
          category: APNS_CATEGORY_TURN_NOTIFICATION,
          "interruption-level": "active",
          "thread-id": `koto-session-${event.sessionId}`,
        },
        koto: kotoPayload,
      };

      await this.deliverToTokens(device.deviceTokens, {
        pushType: "alert",
        priority: 10,
        collapseId,
        payload,
      });
    }
    this.markTurnItemsAlerted(device.deviceId, items);
  }

  private async sendDispatchProposalCreated(
    proposal: DispatchProposal,
    collapseId: string,
  ): Promise<void> {
    const tokens = this.filterAlertTokens(this.listActiveTokensSafe(), "approval");
    if (tokens.length === 0) {
      return;
    }

    const nowMs = this.now();
    try {
      this.store.markApnsApprovalPushed(
        collapseId,
        "dispatch_proposal",
        proposal.proposalId,
        nowMs,
      );
    } catch {
      return;
    }

    const actionLabel = formatDispatchActionLabel(proposal.action);
    const promptPreview = truncateText(
      proposal.editedPrompt ?? proposal.prompt ?? proposal.title ?? actionLabel,
      140,
    );
    const summary = promptPreview.length > 0 ? `${actionLabel}: ${promptPreview}` : actionLabel;

    const kotoPayload = apnsApprovalNotificationPayloadSchema.parse({
      action: "notify",
      kind: "dispatch_proposal",
      approvalId: proposal.proposalId,
      collapseId,
      machineId: proposal.targetMachineId,
      machineName: proposal.targetMachineName,
      projectId: proposal.targetProjectId,
      projectName: proposal.targetProjectName,
      ...(proposal.targetSessionId !== undefined ? { sessionId: proposal.targetSessionId } : {}),
      category: APNS_CATEGORY_DISPATCH_PROPOSAL,
      status: "pending",
      summary,
      expiresAt: proposal.expiresAt,
      timestamp: new Date(nowMs).toISOString(),
    });

    const expiresAtMs = Date.parse(proposal.expiresAt);
    const expirationEpochSeconds = Number.isFinite(expiresAtMs)
      ? Math.max(0, Math.floor(expiresAtMs / 1000))
      : undefined;

    const body: Record<string, unknown> = {
      aps: {
        alert: {
          title: `Mind 跨机审批 · ${proposal.targetMachineName}`,
          subtitle: proposal.targetProjectName,
          body: summary,
        },
        sound: "default",
        category: APNS_CATEGORY_DISPATCH_PROPOSAL,
        "interruption-level": "time-sensitive",
        "mutable-content": 1,
        "thread-id": `koto-approval-machine-${proposal.targetMachineId}`,
      },
      koto: kotoPayload,
    };

    await this.deliverToTokens(tokens, {
      pushType: "alert",
      priority: 10,
      collapseId,
      ...(expirationEpochSeconds !== undefined ? { expirationEpochSeconds } : {}),
      payload: body,
    });
  }

  private async sendRuntimeRequestCreated(
    record: IndexedRuntimeRequestRecord,
    collapseId: string,
  ): Promise<void> {
    const tokens = this.filterAlertTokens(this.listActiveTokensSafe(), "approval");
    if (tokens.length === 0) {
      return;
    }

    const nowMs = this.now();
    try {
      this.store.markApnsApprovalPushed(collapseId, "runtime_request", record.requestId, nowMs);
    } catch {
      return;
    }

    const machine = this.getMachineSafe(record.machineId);
    const knownProjectId = normalizeKnownProjectId(record.projectId);
    const project = knownProjectId !== undefined ? this.getProjectSafe(knownProjectId) : undefined;
    const machineName = machine?.name ?? record.machineId;
    const projectName = project?.name;
    const summary = truncateText(
      record.request.message !== undefined && record.request.message.trim().length > 0
        ? `${record.request.title}: ${record.request.message}`
        : record.request.title,
      140,
    );

    const kotoPayload = apnsApprovalNotificationPayloadSchema.parse({
      action: "notify",
      kind: "runtime_request",
      approvalId: record.requestId,
      collapseId,
      machineId: record.machineId,
      machineName,
      ...(knownProjectId !== undefined ? { projectId: knownProjectId } : {}),
      ...(projectName !== undefined ? { projectName } : {}),
      sessionId: record.sessionId,
      turnId: record.turnId,
      category: APNS_CATEGORY_RUNTIME_REQUEST,
      status: "pending",
      summary,
      timestamp: new Date(nowMs).toISOString(),
    });

    const body: Record<string, unknown> = {
      aps: {
        alert: {
          title: `会话审批 · ${machineName}`,
          ...(projectName !== undefined ? { subtitle: projectName } : {}),
          body: summary,
        },
        sound: "default",
        category: APNS_CATEGORY_RUNTIME_REQUEST,
        "interruption-level": "time-sensitive",
        "mutable-content": 1,
        "thread-id": `koto-approval-session-${record.sessionId}`,
      },
      koto: kotoPayload,
    };

    await this.deliverToTokens(tokens, {
      pushType: "alert",
      priority: 10,
      collapseId,
      payload: body,
    });
  }

  private async sendWithdrawal(
    input: ApnsWithdrawApprovalInput,
    collapseId: string,
  ): Promise<void> {
    const nowMs = this.now();

    let shouldWithdraw = false;
    try {
      shouldWithdraw = this.store.claimApnsApprovalWithdrawal(
        collapseId,
        input.kind,
        input.approvalId,
        { force: input.force === true, nowMs },
      );
    } catch {
      return;
    }

    if (!shouldWithdraw) {
      return;
    }

    const tokens = this.listActiveTokensSafe();
    if (tokens.length === 0) {
      return;
    }

    const category = {
      dispatch_proposal: APNS_CATEGORY_DISPATCH_PROPOSAL,
      runtime_request: APNS_CATEGORY_RUNTIME_REQUEST,
      mind_approval: APNS_CATEGORY_MIND_APPROVAL,
      mind_question: APNS_CATEGORY_MIND_QUESTION,
    }[input.kind];

    const kotoPayload = apnsApprovalNotificationPayloadSchema.parse({
      action: "withdraw",
      kind: input.kind,
      approvalId: input.approvalId,
      collapseId,
      machineId: input.machineId,
      ...(input.machineName !== undefined ? { machineName: input.machineName } : {}),
      ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
      ...(input.projectName !== undefined ? { projectName: input.projectName } : {}),
      ...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {}),
      ...(input.turnId !== undefined ? { turnId: input.turnId } : {}),
      category,
      status: input.status,
      timestamp: new Date(nowMs).toISOString(),
    });

    const body: Record<string, unknown> = {
      aps: {
        "content-available": 1,
      },
      koto: kotoPayload,
    };

    await this.deliverToTokens(tokens, {
      pushType: "background",
      priority: 5,
      collapseId,
      payload: body,
    });
  }

  private async deliverToTokens(
    tokens: readonly ApnsDeviceRegistration[],
    template: Omit<ApnsSendRequest, "deviceToken" | "environment" | "bundleId">,
  ): Promise<void> {
    if (this.client === null) {
      return;
    }
    const client = this.client;
    await Promise.allSettled(
      tokens.map(async (reg) => {
        if (reg.deviceToken === undefined) {
          return;
        }
        const res = await client.send({
          ...template,
          deviceToken: reg.deviceToken,
          environment: reg.environment,
          ...(reg.bundleId !== undefined ? { bundleId: reg.bundleId } : {}),
        });
        if (res.isInvalidToken) {
          try {
            // Isolated cleanup: deletes ONLY deviceToken, preserving pushToStartToken & activityPushToken
            this.store.deleteApnsDeviceToken(reg.deviceToken);
          } catch {
            // Store may be closing during shutdown
          }
        }
      }),
    );
  }

  private async sendMindSessionTurnEnded(
    input: ApnsMindTurnNotificationInput,
    collapseId: string,
  ): Promise<void> {
    const nowMs = this.now();
    if (!this.isWithinTerminalFreshness(input.updatedAt, nowMs)) {
      return;
    }

    const tokens = this.filterAlertTokens(this.listActiveTokensSafe(), input.eventKind);
    if (tokens.length === 0) {
      return;
    }

    const assistantName =
      input.assistantDisplayName !== undefined && input.assistantDisplayName.trim().length > 0
        ? input.assistantDisplayName.trim()
        : "助理";
    const rawSessionTitle = input.sessionTitle?.trim() ?? "";
    const title =
      rawSessionTitle.length > 0 && !GENERIC_MIND_TITLES.has(rawSessionTitle.toLowerCase())
        ? rawSessionTitle
        : assistantName;
    const bodyText = input.eventKind === "turn_completed" ? "已完成" : "执行失败";
    const deepLink = buildMindSessionDeepLink(input.sessionId);
    const updatedAt =
      input.updatedAt !== undefined && Number.isFinite(Date.parse(input.updatedAt))
        ? input.updatedAt
        : new Date(nowMs).toISOString();

    const kotoPayload = apnsTurnNotificationPayloadSchema.parse({
      action: "notify",
      eventKind: input.eventKind,
      sessionKind: "mind",
      sessionId: input.sessionId,
      ...(input.turnId !== undefined && input.turnId.length > 0 ? { turnId: input.turnId } : {}),
      title,
      body: bodyText,
      deepLink,
      updatedAt,
      timestamp: new Date(nowMs).toISOString(),
    });

    const payload: Record<string, unknown> = {
      aps: {
        alert: {
          title,
          body: bodyText,
        },
        sound: "default",
        category: APNS_CATEGORY_TURN_NOTIFICATION,
        "interruption-level": "active",
        "thread-id": `koto-mind-${input.sessionId}`,
      },
      koto: kotoPayload,
    };

    await this.deliverToTokens(tokens, {
      pushType: "alert",
      priority: 10,
      collapseId,
      payload,
    });
  }

  private listClientDeviceStates(): ClientApnsDeviceState[] {
    const tokens = this.listActiveTokensSafe();
    const profiles = this.listActiveProfilesSafe();
    const liveActivities = this.listActiveLiveActivitiesSafe();

    const tokensByDevice = new Map<string, ApnsDeviceRegistration[]>();
    for (const token of tokens) {
      const list = tokensByDevice.get(token.deviceId) ?? [];
      list.push(token);
      tokensByDevice.set(token.deviceId, list);
    }
    const profileByDevice = new Map<string, ApnsDevicePushProfile>();
    for (const profile of profiles) {
      profileByDevice.set(profile.deviceId, profile);
    }
    const laByDevice = new Map<string, ApnsLiveActivityRecord>();
    for (const la of liveActivities) {
      laByDevice.set(la.deviceId, la);
    }

    const deviceIds = new Set<string>([
      ...tokensByDevice.keys(),
      ...profileByDevice.keys(),
      ...laByDevice.keys(),
    ]);

    const states: ClientApnsDeviceState[] = [];
    for (const deviceId of deviceIds) {
      const state = this.composeClientDeviceState(
        deviceId,
        tokensByDevice.get(deviceId) ?? [],
        profileByDevice.get(deviceId),
        laByDevice.get(deviceId),
      );
      states.push(state);
    }
    return states;
  }

  private getClientDeviceState(deviceId: string): ClientApnsDeviceState | undefined {
    let deviceTokens: ApnsDeviceRegistration[] = [];
    let profile: ApnsDevicePushProfile | undefined;
    let liveActivity: ApnsLiveActivityRecord | undefined;
    try {
      deviceTokens = this.store.listActiveApnsDeviceTokens(deviceId);
      profile = this.store.getApnsDevicePushProfile(deviceId);
      const rawLa = this.store.getApnsLiveActivity(deviceId);
      if (rawLa !== undefined) {
        const activeIds = new Set(
          this.store.listActiveApnsLiveActivities().map((item) => item.deviceId),
        );
        if (activeIds.has(deviceId)) {
          liveActivity = rawLa;
        }
      }
    } catch {
      return undefined;
    }

    if (deviceTokens.length === 0 && profile === undefined && liveActivity === undefined) {
      return undefined;
    }
    return this.composeClientDeviceState(deviceId, deviceTokens, profile, liveActivity);
  }

  private composeClientDeviceState(
    deviceId: string,
    deviceTokens: readonly ApnsDeviceRegistration[],
    profile: ApnsDevicePushProfile | undefined,
    liveActivity: ApnsLiveActivityRecord | undefined,
  ): ClientApnsDeviceState {
    const primaryToken = deviceTokens[0];
    const pushToStartToken = profile?.pushToStartToken ?? primaryToken?.pushToStartToken;
    const preferences =
      profile?.preferences ?? primaryToken?.preferences ?? DEFAULT_APNS_NOTIFICATION_PREFERENCES;
    const environment =
      liveActivity?.environment ??
      profile?.environment ??
      primaryToken?.environment ??
      this.config.environment;
    const bundleId =
      liveActivity?.bundleId ?? profile?.bundleId ?? primaryToken?.bundleId ?? this.config.bundleId;

    return {
      deviceId,
      deviceTokens,
      ...(pushToStartToken !== undefined ? { pushToStartToken } : {}),
      preferences,
      environment,
      ...(bundleId !== undefined ? { bundleId } : {}),
      ...(liveActivity !== undefined ? { liveActivity } : {}),
    };
  }

  private isWithinTerminalFreshness(timestampIso: string | undefined, nowMs: number): boolean {
    if (timestampIso === undefined) {
      return true;
    }
    const parsedMs = Date.parse(timestampIso);
    if (!Number.isFinite(parsedMs)) {
      return true;
    }
    return nowMs - parsedMs <= TERMINAL_NOTIFICATION_FRESHNESS_MS;
  }

  private filterAlertTokens(
    tokens: readonly ApnsDeviceRegistration[],
    alertKind: "approval" | "turn_completed" | "turn_failed",
  ): ApnsDeviceRegistration[] {
    return tokens.filter((reg) => {
      const prefs = reg.preferences ?? DEFAULT_APNS_NOTIFICATION_PREFERENCES;
      if (!prefs.notificationsEnabled) {
        return false;
      }
      if (alertKind === "turn_completed" && prefs.onlyWhenNeeded) {
        return false;
      }
      return true;
    });
  }

  private getSessionSafe(sessionId: string) {
    try {
      return this.store.getSession(sessionId);
    } catch {
      return undefined;
    }
  }

  private listActiveTokensSafe(): ApnsDeviceRegistration[] {
    try {
      return this.store.listActiveApnsDeviceTokens();
    } catch {
      return [];
    }
  }

  private listActiveProfilesSafe(): ApnsDevicePushProfile[] {
    try {
      return this.store.listActiveApnsDevicePushProfiles();
    } catch {
      return [];
    }
  }

  private listActiveLiveActivitiesSafe(): ApnsLiveActivityRecord[] {
    try {
      return this.store.listActiveApnsLiveActivities();
    } catch {
      return [];
    }
  }

  private getMachineSafe(machineId: string) {
    try {
      return this.store.getMachine(machineId);
    } catch {
      return undefined;
    }
  }

  private getProjectSafe(projectId: string) {
    const knownProjectId = normalizeKnownProjectId(projectId);
    if (knownProjectId === undefined) {
      return undefined;
    }
    try {
      return this.store.getProject(knownProjectId);
    } catch {
      return undefined;
    }
  }
}
