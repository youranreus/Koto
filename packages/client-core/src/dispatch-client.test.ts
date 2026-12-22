import type { MachineState } from "@koto/protocol";
import { expect, test, vi } from "vitest";
import { DispatchClient } from "./dispatch-client.ts";
import type { HubServices, LocalPresenceUpdate } from "./hub-services.ts";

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

test("DispatchClient refreshes machines when excluded local presence changes", async () => {
  let localStatus: MachineState["status"] = "offline";
  let localLocked = false;
  let listCalls = 0;
  const presenceListeners = new Set<(update: LocalPresenceUpdate) => void>();

  const hub: HubServices = {
    hubId: "h",
    deviceId: "client",
    epochId: "e",
    connected: true,
    onClose: () => () => {},
    onEvent: () => () => {},
    onLocalPresenceChange: (listener) => {
      presenceListeners.add(listener);
      return () => presenceListeners.delete(listener);
    },
    subscribeMind: async () => () => {},
    uploadAttachment: async () => ({}),
    request: vi.fn(async (method: string) => {
      if (method === "hub.machines.list") {
        listCalls++;
        return {
          machines: [machineState("local-mac", localStatus, localLocked)],
          epochId: "e",
          hubSeq: 1,
        };
      }
      if (method === "panic.status") {
        return {
          global: { active: false, scope: "global" },
          machines: [],
          epochId: "e",
          seq: 1,
        };
      }
      if (method === "dispatch.proposal.list") {
        return {
          proposals: [],
          pendingCount: 0,
          totalCount: 0,
          epochId: "e",
          hubSeq: 1,
        };
      }
      if (method === "hub.sessions.list") {
        return {
          sessions: [],
          totalCount: 0,
          epochId: "e",
          hubSeq: 1,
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

  // Matching status should not trigger a redundant refresh.
  for (const listener of presenceListeners) {
    listener({ machineId: "local-mac", machine: machineState("local-mac", "offline", false) });
  }
  await Promise.resolve();
  expect(listCalls).toBe(1);

  // Transitioning excluded local machine to online triggers a refresh.
  localStatus = "online";
  for (const listener of presenceListeners) {
    listener({ machineId: "local-mac", machine: machineState("local-mac", "online", false) });
  }
  await vi.waitFor(() => {
    expect(client.snapshot().machines[0]?.online).toBe(true);
  });
  expect(listCalls).toBe(2);

  // Lock change on excluded local machine also triggers a refresh.
  localLocked = true;
  for (const listener of presenceListeners) {
    listener({ machineId: "local-mac", machine: machineState("local-mac", "online", true) });
  }
  await vi.waitFor(() => {
    expect(client.snapshot().machines[0]?.locked).toBe(true);
  });
  expect(listCalls).toBe(3);

  client.disconnect();
});
