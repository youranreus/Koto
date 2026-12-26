import type { ApnsActivityAggregateState, ApnsActivityRow } from "@koto/protocol";

export const APNS_LIVE_ACTIVITY_MAX_PAYLOAD_BYTES = 4096;
export const LIVE_ACTIVITY_ATTRIBUTES_TYPE = "KotoAgentActivityAttributes";
export const LIVE_ACTIVITY_ATTRIBUTES_URL = "koto://sessions";
export const LIVE_ACTIVITY_STALE_INTERVAL_SECONDS = 10 * 60; // 10 minutes
export const LIVE_ACTIVITY_END_DISMISSAL_WITH_CONTENT_SECONDS = 5 * 60; // 5 minutes
export const LIVE_ACTIVITY_END_DISMISSAL_EMPTY_SECONDS = 15; // 15 seconds

const MIN_SHRINK_CHARS = 8;

export interface LiveActivityAlertPayload {
  readonly alertURL?: string;
  readonly title: string;
  readonly body: string;
  readonly sound: "default";
}

export interface LiveActivityStartPayloadInput {
  readonly event: "start";
  readonly timestampSec: number;
  readonly staleDateSec: number;
  readonly aggregate: ApnsActivityAggregateState;
  readonly alert?: LiveActivityAlertPayload;
}

export interface LiveActivityUpdatePayloadInput {
  readonly event: "update";
  readonly timestampSec: number;
  readonly staleDateSec: number;
  readonly aggregate: ApnsActivityAggregateState;
  readonly alert?: LiveActivityAlertPayload;
}

export interface LiveActivityEndPayloadInput {
  readonly event: "end";
  readonly timestampSec: number;
  readonly dismissalDateSec: number;
  readonly aggregate?: ApnsActivityAggregateState;
  readonly alert?: LiveActivityAlertPayload;
}

export type LiveActivityPayloadInput =
  | LiveActivityStartPayloadInput
  | LiveActivityUpdatePayloadInput
  | LiveActivityEndPayloadInput;

export interface FittedLiveActivityPayload {
  readonly payload: Readonly<Record<string, unknown>>;
  readonly aggregate?: ApnsActivityAggregateState;
  readonly byteLength: number;
}

export function buildLiveActivityTopic(bundleId: string): string {
  return `${bundleId}.push-type.liveactivity`;
}

/**
 * Computes APNs Live Activity `stale-date` in epoch seconds:
 * - When any row is `running` or `starting`: `now + 10 * 60`
 * - Otherwise: `max(now + 10 * 60, aggregateExpiresAtSeconds)`
 */
export function computeLiveActivityStaleDateSeconds(
  aggregate: ApnsActivityAggregateState,
  maxExpiresAtMs: number | null,
  nowSec: number,
): number {
  const minStaleSec = nowSec + LIVE_ACTIVITY_STALE_INTERVAL_SECONDS;
  const hasRunningOrStarting = aggregate.activities.some(
    (row) => row.phase === "running" || row.phase === "starting",
  );
  if (hasRunningOrStarting || maxExpiresAtMs === null || !Number.isFinite(maxExpiresAtMs)) {
    return minStaleSec;
  }
  const aggregateExpiresAtSec = Math.floor(maxExpiresAtMs / 1000);
  return Math.max(minStaleSec, aggregateExpiresAtSec);
}

function truncateChars(value: string, maxChars: number): string {
  const chars = Array.from(value);
  if (chars.length <= maxChars) {
    return value;
  }
  if (maxChars <= 1) {
    return chars.slice(0, Math.max(0, maxChars)).join("");
  }
  return `${chars.slice(0, maxChars - 1).join("")}…`;
}

function shrinkField(value: string): { readonly next: string; readonly changed: boolean } {
  const chars = Array.from(value);
  if (chars.length <= MIN_SHRINK_CHARS) {
    return { next: value, changed: false };
  }
  let target = Math.max(MIN_SHRINK_CHARS, Math.floor(chars.length * 0.75));
  if (target >= chars.length) {
    target = Math.max(MIN_SHRINK_CHARS, chars.length - 1);
  }
  const next = truncateChars(value, target);
  return { next, changed: next !== value };
}

function shrinkRow(row: ApnsActivityRow): {
  readonly row: ApnsActivityRow;
  readonly changed: boolean;
} {
  let changed = false;
  const titleRes = shrinkField(row.title);
  if (titleRes.changed) changed = true;

  let nextSubtitle = row.subtitle;
  if (nextSubtitle !== undefined) {
    const subRes = shrinkField(nextSubtitle);
    if (subRes.changed) changed = true;
    nextSubtitle = subRes.next;
  }

  let nextProjectName = row.projectName;
  if (nextProjectName !== undefined) {
    const projRes = shrinkField(nextProjectName);
    if (projRes.changed) changed = true;
    nextProjectName = projRes.next;
  }

  let nextMachineName = row.machineName;
  if (nextMachineName !== undefined) {
    const machRes = shrinkField(nextMachineName);
    if (machRes.changed) changed = true;
    nextMachineName = machRes.next;
  }

  if (!changed) {
    return { row, changed: false };
  }
  return {
    changed: true,
    row: {
      ...row,
      title: titleRes.next,
      ...(nextSubtitle !== undefined ? { subtitle: nextSubtitle } : {}),
      ...(nextProjectName !== undefined ? { projectName: nextProjectName } : {}),
      ...(nextMachineName !== undefined ? { machineName: nextMachineName } : {}),
    },
  };
}

function shrinkAlert(alert: LiveActivityAlertPayload): {
  readonly alert: LiveActivityAlertPayload;
  readonly changed: boolean;
} {
  const titleRes = shrinkField(alert.title);
  const bodyRes = shrinkField(alert.body);
  if (!titleRes.changed && !bodyRes.changed) {
    return { alert, changed: false };
  }
  return {
    changed: true,
    alert: {
      ...alert,
      title: titleRes.next,
      body: bodyRes.next,
      sound: alert.sound,
    },
  };
}

function assemblePayload(
  input: LiveActivityPayloadInput,
  aggregate: ApnsActivityAggregateState | undefined,
  alert: LiveActivityAlertPayload | undefined,
): Readonly<Record<string, unknown>> {
  const contentState = {
    props: JSON.stringify(aggregate),
    ...(alert?.alertURL ? { alertURL: alert.alertURL } : {}),
  };
  const notification = alert
    ? { alert: { title: alert.title, body: alert.body, sound: alert.sound } }
    : {};
  if (input.event === "start") {
    return {
      aps: {
        timestamp: input.timestampSec,
        event: "start",
        "attributes-type": LIVE_ACTIVITY_ATTRIBUTES_TYPE,
        attributes: { url: LIVE_ACTIVITY_ATTRIBUTES_URL },
        "content-state": contentState,
        "stale-date": input.staleDateSec,
        ...notification,
      },
    };
  }
  if (input.event === "update") {
    return {
      aps: {
        timestamp: input.timestampSec,
        event: "update",
        "content-state": contentState,
        "stale-date": input.staleDateSec,
        ...notification,
      },
    };
  }
  return {
    aps: {
      timestamp: input.timestampSec,
      event: "end",
      ...(aggregate !== undefined ? { "content-state": contentState } : {}),
      ...notification,
      "dismissal-date": input.dismissalDateSec,
    },
  };
}

/**
 * Fits an APNs `liveactivity` payload strictly within Apple's 4096-byte UTF-8 ceiling:
 * 1. Iteratively shrinks row `title`, `subtitle`, `projectName`, `machineName` and `alert` text down to 8 chars.
 * 2. If still oversized, drops trailing lowest-priority rows one by one until it fits.
 */
export function buildFittedLiveActivityPayload(
  input: LiveActivityPayloadInput,
  maxBytes: number = APNS_LIVE_ACTIVITY_MAX_PAYLOAD_BYTES,
): FittedLiveActivityPayload {
  let aggregate = input.aggregate;
  let alert = input.alert;

  let payload = assemblePayload(input, aggregate, alert);
  let byteLength = Buffer.byteLength(JSON.stringify(payload), "utf8");
  if (byteLength <= maxBytes) {
    return {
      payload,
      ...(aggregate !== undefined ? { aggregate } : {}),
      byteLength,
    };
  }

  // Phase 1: Iteratively shrink text fields down to MIN_SHRINK_CHARS (8 chars)
  while (byteLength > maxBytes) {
    let anyChanged = false;
    if (aggregate !== undefined && aggregate.activities.length > 0) {
      const nextActivities: ApnsActivityRow[] = [];
      for (const row of aggregate.activities) {
        const res = shrinkRow(row);
        if (res.changed) {
          anyChanged = true;
        }
        nextActivities.push(res.row);
      }
      if (anyChanged) {
        aggregate = { ...aggregate, activities: nextActivities };
      }
    }
    if (alert !== undefined) {
      const alertRes = shrinkAlert(alert);
      if (alertRes.changed) {
        anyChanged = true;
        alert = alertRes.alert;
      }
    }
    if (!anyChanged) {
      break;
    }
    payload = assemblePayload(input, aggregate, alert);
    byteLength = Buffer.byteLength(JSON.stringify(payload), "utf8");
  }

  // Phase 2: Drop lowest-priority trailing rows one by one until payload fits
  while (byteLength > maxBytes && aggregate !== undefined && aggregate.activities.length > 0) {
    aggregate = {
      ...aggregate,
      activities: aggregate.activities.slice(0, -1),
    };
    payload = assemblePayload(input, aggregate, alert);
    byteLength = Buffer.byteLength(JSON.stringify(payload), "utf8");
  }

  // Phase 3: Final safety fallback if an extreme alert alone exceeds budget
  if (byteLength > maxBytes && alert !== undefined) {
    alert = undefined;
    payload = assemblePayload(input, aggregate, alert);
    byteLength = Buffer.byteLength(JSON.stringify(payload), "utf8");
  }

  return {
    payload,
    ...(aggregate !== undefined ? { aggregate } : {}),
    byteLength,
  };
}
