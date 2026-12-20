import { randomUUID } from "node:crypto";
import type { HubServices } from "@koto/client-core";

export type Progress = {
  machineId: string;
  sessionId: string;
  epochId: string;
  completedSeq: number;
  readSeq: number;
};
function valid(row: unknown): row is Progress {
  if (!row || typeof row !== "object") return false;
  const p = row as Partial<Progress>;
  return (
    typeof p.machineId === "string" &&
    typeof p.sessionId === "string" &&
    typeof p.epochId === "string" &&
    typeof p.completedSeq === "number" &&
    Number.isSafeInteger(p.completedSeq) &&
    typeof p.readSeq === "number" &&
    Number.isSafeInteger(p.readSeq) &&
    p.readSeq >= 0 &&
    p.readSeq <= p.completedSeq
  );
}

function merge(previous: Progress | undefined, update: Progress): Progress {
  if (previous?.machineId !== update.machineId || previous.epochId !== update.epochId)
    return update;
  const completedSeq = Math.max(previous.completedSeq, update.completedSeq);
  const readSeq = Math.max(previous.readSeq, update.readSeq);
  if (completedSeq === previous.completedSeq && readSeq === previous.readSeq) return previous;
  return { ...update, completedSeq, readSeq };
}

export class ReadProgress {
  private hub: HubServices | undefined;
  private off: (() => void) | undefined;
  private entries = new Map<string, Progress>();
  private lastSeq = new Map<string, number>();
  private pending = new Set<string>();
  private changed: () => void;
  constructor(changed: () => void) {
    this.changed = changed;
  }
  close() {
    this.off?.();
    this.hub = undefined;
    this.entries.clear();
    this.lastSeq.clear();
    this.pending.clear();
  }
  connect(hub: HubServices) {
    if (this.hub === hub) return;
    this.close();
    if (!hub.readProgress) return;
    this.hub = hub;
    const apply = (value: unknown, seq: number) => {
      if (this.hub !== hub || !valid(value)) return;
      const key = value.sessionId;
      if ((this.lastSeq.get(key) ?? -1) >= seq) return;
      this.lastSeq.set(key, seq);
      const prev = this.entries.get(key);
      const next = merge(prev, value);
      if (next === prev) return;
      this.entries.set(key, next);
      return true;
    };
    this.off = hub.onEvent((frame) => {
      if (frame.event === "read.updated" && apply(frame.payload, frame.seq)) this.changed();
    });
    void hub
      .request("read.list", {})
      .then((result) => {
        if (
          !result ||
          typeof result !== "object" ||
          !("items" in result) ||
          !Array.isArray(result.items)
        )
          return;
        let changed = false;
        for (const row of result.items) if (apply(row, 0)) changed = true;
        if (changed) this.changed();
      })
      .catch(() => {});
  }
  snapshot() {
    return Object.fromEntries(this.entries);
  }
  async mark(machineId: string, sessionId: string, epochId: string, seq: number) {
    const row = this.entries.get(sessionId);
    const hub = this.hub;
    if (
      !row ||
      row.machineId !== machineId ||
      row.epochId !== epochId ||
      !hub?.connected ||
      row.readSeq >= seq ||
      seq !== row.completedSeq
    )
      return;
    const key = JSON.stringify([sessionId, seq]);
    if (this.pending.has(key)) return;
    this.pending.add(key);
    try {
      const updated = await hub.request(
        "read.advance",
        { machineId, sessionId, epochId, seq },
        randomUUID(),
      );
      const current = this.entries.get(sessionId);
      if (
        this.hub === hub &&
        valid(updated) &&
        updated.sessionId === sessionId &&
        updated.machineId === machineId &&
        updated.epochId === epochId &&
        current?.epochId === epochId &&
        current.machineId === machineId
      ) {
        this.entries.set(sessionId, merge(current, updated));
        this.changed();
      }
    } finally {
      this.pending.delete(key);
    }
  }
}
