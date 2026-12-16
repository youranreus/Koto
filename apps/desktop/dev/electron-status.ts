export type DevRuntimeMode = "web:mock" | "desktop:mock" | "desktop:dev";

export interface ElectronInstanceInfo {
  mode: "desktop:mock" | "desktop:dev";
  windows: number;
}

export interface ElectronStatusSnapshot {
  connected: boolean;
  count: number;
  windows: number;
  mode: DevRuntimeMode;
  updatedAt: string;
}

export class ElectronStatusTracker {
  private readonly instances = new Map<string, ElectronInstanceInfo>();
  private readonly listeners = new Set<(snapshot: ElectronStatusSnapshot) => void>();
  private updatedAt = new Date().toISOString();

  upsert(id: string, info: ElectronInstanceInfo): ElectronStatusSnapshot {
    this.instances.set(id, {
      mode: info.mode,
      windows: Math.max(0, Math.floor(info.windows)),
    });
    this.updatedAt = new Date().toISOString();
    return this.broadcast();
  }

  update(id: string, info: ElectronInstanceInfo): ElectronStatusSnapshot {
    if (!this.instances.has(id)) return this.snapshot();
    return this.upsert(id, info);
  }

  remove(id: string): ElectronStatusSnapshot {
    if (!this.instances.delete(id)) return this.snapshot();
    this.updatedAt = new Date().toISOString();
    return this.broadcast();
  }

  snapshot(): ElectronStatusSnapshot {
    let windows = 0;
    let mode: DevRuntimeMode = "web:mock";
    for (const entry of this.instances.values()) {
      windows += entry.windows;
      if (entry.mode === "desktop:dev") {
        mode = "desktop:dev";
      } else if (mode === "web:mock") {
        mode = entry.mode;
      }
    }
    const count = this.instances.size;
    return {
      connected: count > 0,
      count,
      windows,
      mode: count > 0 ? mode : "web:mock",
      updatedAt: this.updatedAt,
    };
  }

  subscribe(listener: (snapshot: ElectronStatusSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private broadcast(): ElectronStatusSnapshot {
    const snap = this.snapshot();
    for (const listener of this.listeners) {
      listener(snap);
    }
    return snap;
  }
}
