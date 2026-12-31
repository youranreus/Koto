import { type EventFrame, jsonObjectSchema, type MachineState } from "@koto/protocol";
import { expect, test, vi } from "vitest";
import { DispatchClient } from "./dispatch-client.ts";
import type { HubServices } from "./hub-services.ts";

function machineState(
  machineId: string,
  status: MachineState["status"],
  panicLocked = false,
): MachineState {
  return {
    machineId,
    name: machineId,
    platform: "darwin",
    arch: "arm64",
    status,
    epochId: "e",
    machineSeq: 1,
    localCeiling: "auto-dispatch",
    maxRuntimeMode: "approval-required",
    mindMaxRuntimeMode: "approval-required",
    allowRemoteTerminal: true,
    panicLocked,
    startedAt: "2026-01-01T00:00:00.000Z",
  };
}

test("DispatchClient refreshes machines from live Hub machine events including local machine", async () => {
  let localStatus: MachineState["status"] = "offline";
  let localLocked = false;
  let listCalls = 0;
  let seq = 1;
  const eventListeners = new Set<(frame: EventFrame) => void>();

  const emitMachineEvent = (event: string, machine: MachineState) => {
    const frame: EventFrame = {
      type: "event",
      channel: "events",
      epochId: "e",
      seq: ++seq,
      event,
      timestamp: "2026-01-01T00:00:00.000Z",
      payload: jsonObjectSchema.parse({ machine }),
    };
    for (const listener of eventListeners) listener(frame);
  };

  const hub: HubServices = {
    hubId: "h",
    deviceId: "client",
    epochId: "e",
    connected: true,
    onClose: () => () => {},
    onEvent: (listener) => {
      eventListeners.add(listener);
      return () => eventListeners.delete(listener);
    },
    subscribeMind: async () => () => {},
    uploadAttachment: async () => ({}),
    request: vi.fn(async (method: string) => {
      if (method === "hub.machines.list") {
        listCalls++;
        return {
          machines: [machineState("local-mac", localStatus, localLocked)],
          epochId: "e",
          hubSeq: seq,
        };
      }
      if (method === "panic.status") {
        return {
          global: { active: false, scope: "global" },
          machines: [],
          epochId: "e",
          seq,
        };
      }
      if (method === "dispatch.proposal.list") {
        return {
          proposals: [],
          pendingCount: 0,
          totalCount: 0,
          epochId: "e",
          hubSeq: seq,
        };
      }
      if (method === "hub.sessions.list") {
        return {
          sessions: [],
          totalCount: 0,
          epochId: "e",
          hubSeq: seq,
        };
      }
      throw Error(`unexpected_request:${method}`);
    }),
  };

  const client = new DispatchClient();
  await client.connect(hub);
  expect(client.snapshot().machines).toEqual([
    { machineId: "local-mac", name: "local-mac", online: false, locked: false },
  ]);
  expect(listCalls).toBe(1);

  // Transitioning local machine to online via live Hub event triggers a refresh.
  localStatus = "online";
  emitMachineEvent("machine.connected", machineState("local-mac", "online", false));
  await vi.waitFor(() => {
    expect(client.snapshot().machines[0]?.online).toBe(true);
  });
  expect(listCalls).toBe(2);

  // Lock change on local machine via live Hub event also triggers a refresh.
  localLocked = true;
  emitMachineEvent("machine.status_changed", machineState("local-mac", "online", true));
  await vi.waitFor(() => {
    expect(client.snapshot().machines[0]?.locked).toBe(true);
  });
  expect(listCalls).toBe(3);

  client.disconnect();
});
