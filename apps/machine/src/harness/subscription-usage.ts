import {
  type HarnessId,
  type SubscriptionUsage,
  type SubscriptionWindow,
  subscriptionUsageSchema,
} from "@koto/protocol";

type Slot = { identity: string; value?: SubscriptionUsage; pending?: Promise<SubscriptionUsage> };
const hidden: SubscriptionUsage = { status: "hidden", windows: [] };

// One instance per Machine. Keep only the current login for each tool.
export class SubscriptionUsageCache {
  private slots = new Map<HarnessId, Slot>();
  private readonly now: () => number;
  constructor(now = Date.now) {
    this.now = now;
  }
  clear(id: HarnessId) {
    this.slots.delete(id);
  }
  update(id: HarnessId, identity: string, quota: import("@koto/protocol").SessionQuotaTelemetry) {
    const changes = quotaWindows(id, quota);
    if (!changes.length) return;
    const slot = this.slots.get(id);
    const keep = slot?.identity === identity ? (slot.value?.windows ?? []) : [];
    const windows = new Map(keep.map((w) => [w.id, w]));
    for (const change of changes) windows.set(change.id, change);
    this.slots.set(id, {
      identity,
      value: { status: "ready", updatedAt: this.now(), windows: [...windows.values()] },
    });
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
      now - (previous.updatedAt ?? 0) < 60000 &&
      !previous.windows.some((w) => w.resetsAt && Date.parse(w.resetsAt) <= now)
    )
      return previous;
    slot.pending = load()
      .then((windows) => {
        if (!windows) return hidden;
        if (!windows.length) throw Error();
        return subscriptionUsageSchema.parse({ status: "ready", windows, updatedAt: this.now() });
      })
      .catch(
        (): SubscriptionUsage => ({
          ...previous,
          status: "failed",
          windows: previous?.windows ?? [],
        }),
      )
      .then((result) => {
        const current = this.slots.get(id);
        if (current !== slot)
          return current?.identity === identity ? (current.value ?? hidden) : hidden;
        delete slot.pending;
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
  const group = quota.limitName ?? (id === "codex" && key !== "codex" ? key : undefined);
  return (["primary", "secondary"] as const).flatMap((period) => {
    const window = quota[period];
    return window
      ? [{ id: id === "claude" ? key : `${key}/${period}`, ...(group ? { group } : {}), ...window }]
      : [];
  });
}
