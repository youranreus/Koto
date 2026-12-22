import {
  type HarnessId,
  type SubscriptionUsage,
  type SubscriptionWindow,
  subscriptionUsageSchema,
} from "@koto/protocol";

type Slot = {
  identity: string;
  fullReadAt?: number;
  events?: Map<string, SubscriptionWindow>;
  value?: SubscriptionUsage;
  pending?: Promise<SubscriptionUsage>;
};
const hidden: SubscriptionUsage = { status: "hidden", windows: [] };

// One instance per Machine. Keep only the current login for each tool.
export class SubscriptionUsageCache {
  private slots = new Map<HarnessId, Slot>();
  private readonly now: () => number;
  constructor(now = Date.now) {
    this.now = now;
  }
  peek(id: HarnessId, identity: string) {
    const slot = this.slots.get(id);
    return slot?.identity === identity ? (slot.value ?? hidden) : hidden;
  }
  clear(id: HarnessId) {
    this.slots.delete(id);
  }
  update(id: HarnessId, identity: string, quota: import("@koto/protocol").SessionQuotaTelemetry) {
    const changes = quotaWindows(id, quota);
    if (!changes.length) return;
    const old = this.slots.get(id);
    const slot: Slot = old?.identity === identity ? old : { identity };
    const windows = new Map(slot.value?.windows.map((w) => [w.id, w]));
    for (const change of changes) {
      windows.set(change.id, change);
      slot.events?.set(change.id, change);
    }
    slot.value = { status: "ready", updatedAt: this.now(), windows: [...windows.values()] };
    this.slots.set(id, slot);
  }
  async read(
    id: HarnessId,
    identity: string,
    load: () => Promise<SubscriptionWindow[] | null>,
    force = false,
  ): Promise<SubscriptionUsage> {
    const old = this.slots.get(id);
    const slot: Slot = old?.identity === identity ? old : { identity };
    this.slots.set(id, slot);
    if (slot.pending) return slot.pending;
    const previous = slot.value;
    const now = this.now();
    if (
      !force &&
      previous?.status === "ready" &&
      slot.fullReadAt !== undefined &&
      now - slot.fullReadAt < 60000 &&
      !previous.windows.some((w) => w.resetsAt && Date.parse(w.resetsAt) <= now)
    )
      return previous;
    const events = new Map<string, SubscriptionWindow>();
    slot.events = events;
    slot.pending = load()
      .then((windows) => {
        if (!windows) return hidden;
        if (!windows.length) throw Error();
        return subscriptionUsageSchema.parse({ status: "ready", windows, updatedAt: this.now() });
      })
      .catch(
        (): SubscriptionUsage => ({
          ...slot.value,
          status: "failed",
          windows: slot.value?.windows ?? [],
        }),
      )
      .then((result) => {
        const current = this.slots.get(id);
        if (current !== slot) return hidden;
        delete slot.pending;
        delete slot.events;
        if (result.status === "ready") {
          slot.fullReadAt = result.updatedAt ?? this.now();
          if (events.size) {
            const merged = new Map(previous?.windows.map((w) => [w.id, w]));
            for (const row of result.windows) merged.set(row.id, row);
            for (const row of events.values()) merged.set(row.id, row);
            result.windows = [...merged.values()];
          }
        }
        slot.value = result;
        return result;
      });
    return slot.pending;
  }
}

export function resetTime(value: unknown) {
  const ms =
    typeof value === "number" ? value * 1000 : typeof value === "string" ? Date.parse(value) : NaN;
  return ms > 0 && ms <= 8.64e15 ? { resetsAt: new Date(ms).toISOString() } : {};
}

export function quotaWindows(
  id: HarnessId,
  quota: import("@koto/protocol").SessionQuotaTelemetry,
): SubscriptionWindow[] {
  const key = quota.limitId ?? id;
  const group = quota.limitName;
  return (["primary", "secondary"] as const).flatMap((period) => {
    const window = quota[period];
    return window
      ? [{ id: id === "claude" ? key : `${key}/${period}`, ...(group ? { group } : {}), ...window }]
      : [];
  });
}
