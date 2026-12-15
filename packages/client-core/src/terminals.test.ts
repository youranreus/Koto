import { createInMemoryDuplexPair, ptyChannel, StreamMux } from "@koto/transport";
import { expect, it, vi } from "vitest";
import { Terminals } from "./terminals.ts";

function fixture() {
  const { left, right } = createInMemoryDuplexPair();
  const options = { heartbeat: { enabled: false }, pty: { initialCreditBytes: 65536 } };
  const machine = new StreamMux(left, options),
    desktop = new StreamMux(right, options);
  const items = ["slow", "fast"].map(() => ({
    id: crypto.randomUUID(),
    instanceId: crypto.randomUUID(),
    projectId: "project",
    cwd: "/app",
    cols: 80,
    rows: 24,
  }));
  const terminals = new Terminals(
    () => {
      throw Error("unexpected selection");
    },
    {
      load: () => ({
        machineId: "device",
        scope: "scope",
        panels: [{ sessionId: "session", dock: "right", collapsed: true, items }],
      }),
      save() {},
    },
  );
  const connection = {
    machineId: "device",
    terminalScope: "scope",
    epochId: "epoch",
    connected: true,
    request: async (_method: string, params: Record<string, unknown>) => {
      const ptyId = params.instanceId === items[0]?.instanceId ? "slow" : "fast";
      return {
        ...items[0],
        sessionId: "session",
        ptyId,
        channel: ptyChannel(ptyId),
        pid: 1,
        shell: "/bin/sh",
        startedAt: new Date().toISOString(),
      };
    },
    openPty: (id: string) => desktop.openPty(id),
    subscribe: async () => () => {},
    onClose: () => () => {},
    close: () => desktop.close(),
  };
  return { machine, terminals, connection };
}
it("keeps the slow terminal's credit until consumption without blocking a second stream", async () => {
  const { machine, terminals, connection } = fixture();
  const slow = machine.openPty("slow"),
    fast = machine.openPty("fast");
  const gate = Promise.withResolvers<void>();
  const output: number[] = [];
  terminals.onData((_sid, _id, data) => {
    output.push(data[0] ?? 0);
    if (data[0] === 1) return gate.promise;
  });
  terminals.connect(connection);
  try {
    await vi.waitFor(() =>
      expect(terminals.list("session").items.every((item) => item.status === "live")).toBe(true),
    );
    await slow.send(new Uint8Array(65536).fill(1));
    await fast.send(new Uint8Array(32768).fill(2));
    await vi.waitFor(() => expect(output).toContain(2));
    expect(output.filter((n) => n === 1)).toHaveLength(1);
    expect(slow.availableSendCreditBytes).toBe(0);
    gate.resolve();
    await vi.waitFor(() => expect(slow.availableSendCreditBytes).toBe(65536));
  } finally {
    gate.resolve();
    connection.close();
    machine.close();
  }
});

it("flushes the last partial batch when the shell exits during a slow write", async () => {
  const { machine, terminals, connection } = fixture();
  const slow = machine.openPty("slow");
  const gate = Promise.withResolvers<void>();
  const output: number[] = [];
  terminals.onData((_sid, _id, data) => {
    output.push(data[0] ?? 0);
    if (data[0] === 1) return gate.promise;
  });
  terminals.connect(connection);
  try {
    await vi.waitFor(() =>
      expect(terminals.list("session").items.every((item) => item.status === "live")).toBe(true),
    );
    await slow.send(new Uint8Array(32768).fill(1));
    await vi.waitFor(() => expect(output).toEqual([1]));
    await slow.send(Uint8Array.of(2));
    slow.close();
    gate.resolve();
    await vi.waitFor(() => expect(output).toEqual([1, 2]));
  } finally {
    gate.resolve();
    connection.close();
    machine.close();
  }
});

it("keeps a denied instance for reconnect and only expires one confirmed missing", async () => {
  const { machine, terminals, connection } = fixture();
  const { KotoTransportError } = await import("@koto/transport");
  const request = vi.fn(connection.request);
  request.mockRejectedValueOnce(
    new KotoTransportError({ code: "forbidden", message: "Denied", retryable: false }),
  );
  request.mockRejectedValueOnce(
    new KotoTransportError({ code: "not_found", message: "Gone", retryable: false }),
  );
  try {
    terminals.connect({ ...connection, request });
    await vi.waitFor(() =>
      expect(terminals.list("session").items.map((item) => item.status)).toEqual([
        "unavailable",
        "expired",
      ]),
    );
    await expect(
      terminals.close("session", terminals.list("session").items[0]?.id ?? ""),
    ).rejects.toThrow();
    terminals.disconnect();
    terminals.connect({ ...connection, request });
    await vi.waitFor(() =>
      expect(terminals.list("session").items.map((item) => item.status)).toEqual([
        "live",
        "expired",
      ]),
    );
    expect(request.mock.calls[2]).toEqual(request.mock.calls[0]);
  } finally {
    connection.close();
    machine.close();
  }
});
