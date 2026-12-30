import { type ConnectionDiagnostics, connectionEventSchema } from "@koto/protocol";
import type { StreamMux } from "./stream-mux.ts";

type Events = ConnectionDiagnostics["events"];
type Event = Events[number];
const minute = 60_000;
const hour = 60 * minute;
const grades = ["excellent", "good", "fair", "poor"] as const;

export class ConnectionHistory {
  private events: Events;
  private listeners = new Set<(events: Events) => void>();
  private samples: ConnectionDiagnostics["samples"] = [];
  private misses: number[] = [];
  private lastCommunicationAt?: number;
  private latest?: ConnectionDiagnostics["latest"];
  private connectedAt?: number;
  private disconnectedAt: number | undefined;
  private current: StreamMux | undefined;
  private detach: (() => void) | undefined;

  attach(mux: StreamMux) {
    if (mux.state !== "open" || this.current === mux) return;
    this.current = mux;
    this.detach?.();
    const detach = mux.observeConnection(this);
    this.detach = detach;
    mux.onClose(() => {
      if (this.detach === detach) {
        this.detach = undefined;
        this.current = undefined;
      }
    });
    this.record("connected");
  }

  constructor(events: Events = []) {
    this.events = connectionEventSchema.array().catch([]).parse(events);
    this.prune();
    const last = this.events.findLast(
      (e) =>
        e.kind === "closed" ||
        e.kind === "disconnected" ||
        e.kind === "connected" ||
        e.kind === "recovered",
    );
    if (last?.kind === "closed" || last?.kind === "disconnected") {
      this.disconnectedAt = last.at;
      const start = this.events.findLast((e) => e.kind === "connected" || e.kind === "recovered");
      if (start) this.connectedAt = start.at;
    }
  }
  private prune() {
    const now = Date.now();
    this.events = this.events.filter((e) => e.at > now - 24 * hour);
    this.samples = this.samples.filter((e) => e.at > now - minute);
    this.misses = this.misses.filter((at) => at > now - minute);
  }
  record(kind: Event["kind"], reason?: Event["reason"]) {
    this.prune();
    const at = Date.now();
    const event: Event = { at, kind, ...(reason ? { reason } : {}) };
    if (kind === "connected") {
      const previous = this.events.findLast((e) =>
        ["connected", "recovered", "disconnected", "closed"].includes(e.kind),
      );
      if (previous?.kind === "disconnected") {
        event.kind = "recovered";
        event.durationMs = Math.max(0, at - previous.at);
      }
      this.connectedAt = at;
      this.disconnectedAt = undefined;
      this.communication();
    }
    if (kind === "closed" || kind === "disconnected") this.disconnectedAt = at;
    this.events.push(event);
    // An in-flight probe already owns the deadline, so a network change
    // never resets the timeout or forces a healthy connection to close.
    if (kind === "network") void this.current?.ping().catch(() => {});
    for (const listener of this.listeners) listener([...this.events]);
  }
  onChange(listener: (events: Events) => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  communication() {
    this.lastCommunicationAt = Date.now();
  }
  sample(ms: number) {
    this.prune();
    this.communication();
    this.latest = { at: Date.now(), ms };
    this.samples.push(this.latest);
  }
  timeout() {
    this.prune();
    this.misses.push(Date.now());
  }
  snapshot(): ConnectionDiagnostics {
    this.prune();
    const result: ConnectionDiagnostics = {
      ...(this.connectedAt !== undefined ? { connectedAt: this.connectedAt } : {}),
      ...(this.disconnectedAt !== undefined ? { disconnectedAt: this.disconnectedAt } : {}),
      ...(this.lastCommunicationAt !== undefined
        ? { lastCommunicationAt: this.lastCommunicationAt }
        : {}),
      ...(this.latest ? { latest: this.latest } : {}),
      samples: [...this.samples],
      timeouts: this.misses.length,
      events: [...this.events],
      disconnects24h: this.events.filter((e) => e.kind === "disconnected").length,
      reconnects1h: this.events.filter((e) => e.kind === "recovered" && e.at > Date.now() - hour)
        .length,
    };
    if (result.samples.length) {
      const values = result.samples.map((s) => s.ms);
      const average = values.reduce((a, b) => a + b, 0) / values.length;
      result.averageMs = average;
      result.peakMs = Math.max(...values);
      if (values.length >= 2 && this.disconnectedAt === undefined) {
        const level = average < 80 ? 0 : average < 200 ? 1 : average < 500 ? 2 : 3;
        const unstable =
          values.filter((v) => Math.abs(v - average) > Math.max(80, average / 2)).length >= 2;
        result.quality =
          grades[
            Math.min(
              3,
              level + Number(unstable || result.timeouts >= 2 || result.reconnects1h >= 3),
            )
          ] ?? "poor";
      }
    }
    return result;
  }
}
