import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
  MACHINE_DRAIN_TIMEOUT_MS,
  machineDrainBusy,
  machineDrainPreflightSchema,
} from "@koto/protocol";
import type { LocalConnection } from "./types.ts";

export async function preflightLocalStop(connection: LocalConnection) {
  if (!connection.connected || !connection.requestDrain) return;
  try {
    const result = await connection.requestDrain({ action: "preflight" });
    if (connection.connected) return machineDrainPreflightSchema.parse(result);
  } catch {
    // Old versions, malformed replies and disconnects all fail closed.
    return;
  }
}

/** "accepted" acknowledges the stop request only. Verify process exit before replacement. */
export async function requestLocalStop(
  connection: LocalConnection,
  {
    mode = "defer",
    signal,
  }: { mode?: "defer" | "wait" | "confirmed-force"; signal?: AbortSignal } = {},
): Promise<"accepted" | "unsupported" | "busy" | "cancelled" | "timeout"> {
  if (signal?.aborted) return "cancelled";
  const state = await preflightLocalStop(connection);
  if (!state || !connection.requestDrain) return "unsupported";
  if (signal?.aborted) return "cancelled";
  const force = mode === "confirmed-force";
  const wait = mode === "wait";
  if (state.draining || (!wait && !force && machineDrainBusy(state))) return "busy";

  const lease = randomUUID();
  const deadline = Date.now() + MACHINE_DRAIN_TIMEOUT_MS;
  let release = true;
  try {
    const started = await connection.requestDrain({ action: "begin", lease, wait: wait || force });
    if (started !== "started") return started === "busy" ? "busy" : "unsupported";
    while (connection.connected) {
      if (signal?.aborted) return "cancelled";
      if (Date.now() >= deadline) return "timeout";
      // Only send the irreversible request once. The server checks again atomically.
      if (wait) {
        const current = await preflightLocalStop(connection);
        if (!current) return "unsupported";
        if (!current.draining || Date.now() >= deadline) return "timeout";
        if (signal?.aborted) return "cancelled";
        if (machineDrainBusy(current)) {
          await delay(Math.min(250, deadline - Date.now()), undefined, { signal });
          continue;
        }
      }
      const result = await connection.requestDrain({
        action: "commit",
        lease,
        ...(force ? { confirmInterrupt: true } : {}),
      });
      if (result === "accepted") {
        release = false;
        return "accepted";
      }
      if (result === "expired") return "timeout";
      return result === "busy" ? "busy" : "unsupported";
    }
    return "unsupported";
  } catch (error) {
    if (signal?.aborted && error instanceof Error && error.name === "AbortError")
      return "cancelled";
    throw error;
  } finally {
    if (release && connection.connected) {
      // Disconnect and the server's fixed deadline also revoke the lease if this reply is lost.
      await connection.requestDrain({ action: "cancel", lease }).catch(() => {});
    }
  }
}
