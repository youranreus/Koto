import {
  type ConnectionDiagnostics,
  connectionEventSchema,
  hubConnectionDiagnosticsResultSchema,
} from "@koto/protocol";
import { ConnectionHistory, type StreamMux } from "@koto/transport";
import type { HubServices } from "./hub-services.ts";
import { PrivateJsonFile } from "./storage.ts";

type Timing = { at: number; totalMs: number; hubMs?: number; machineMs?: number };
export type ConnectionDetails = {
  refreshFailed?: boolean;
  client: ConnectionDiagnostics;
  machines: Record<string, ConnectionDiagnostics>;
  mind?: ConnectionDiagnostics;
  requests: Record<string, Timing>;
};

export class ConnectionMonitor {
  private readonly history: ConnectionHistory;
  private readonly requests = new Map<string, Timing>();
  private stopTiming: (() => void) | undefined;
  constructor(directory: string) {
    const file = new PrivateJsonFile(directory, "connection.json", (value) =>
      connectionEventSchema.array().parse(value),
    );
    let saved: ConnectionDiagnostics["events"] = [];
    try {
      saved = file.load() ?? [];
    } catch {
      /* Discard unreadable diagnostics. */
    }
    this.history = new ConnectionHistory(saved);
    this.history.onChange((events) => {
      try {
        file.save(events);
      } catch {
        /* Diagnostics must never prevent recovery. */
      }
    });
  }
  attach(mux: StreamMux) {
    this.history.attach(mux);
    this.stopTiming?.();
    this.stopTiming = mux.onRequestTiming(
      ({ machineId, method, at, totalMs, hubMs, machineMs }) => {
        if (!machineId || !method.startsWith("session.")) return;
        this.requests.set(machineId, {
          at,
          totalMs,
          ...(hubMs !== undefined && { hubMs }),
          ...(machineMs !== undefined && { machineMs }),
        });
      },
    );
  }
  record(kind: "retry" | "network" | "suspended") {
    this.history.record(kind);
  }
  async read(
    services: HubServices | undefined,
    ids: string[],
    paired: boolean,
  ): Promise<ConnectionDetails> {
    const machines: ConnectionDetails["machines"] = Object.create(null);
    const requests: ConnectionDetails["requests"] = Object.create(null);
    const result = services?.connected
      ? hubConnectionDiagnosticsResultSchema.safeParse(
          await services.request("hub.connection.diagnostics", {}).catch(() => undefined),
        ).data
      : undefined;
    if (result && services?.connected) {
      for (const id of ids) {
        const report = result.machines[id];
        if (!Object.hasOwn(result.machines, id) || !report) continue;
        machines[id] = report;
        const request = this.requests.get(id);
        if (request && request.at > Date.now() - 86400000) requests[id] = request;
      }
    }
    return {
      ...(!result && { refreshFailed: true }),
      client: this.history.snapshot(),
      machines,
      requests,
      ...(paired && services?.connected && result?.mind && { mind: result.mind }),
    };
  }
}
