import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { isKotoTransportError } from "@koto/transport";
import { afterEach, describe, expect, it } from "vitest";
import type { HermesControlSocketClient, HermesResolvedEndpoint } from "./control-socket.ts";
import { HermesKanbanBridge } from "./kanban-bridge.ts";

describe("HermesKanbanBridge response error handling", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  it("rejects cleanly with machine_disconnected when the upstream HTTP response stream aborts mid-body", async () => {
    const server = createServer((_req, res) => {
      // Send headers with a larger Content-Length and abruptly destroy socket mid-body
      res.writeHead(200, {
        "Content-Type": "application/json",
        "Content-Length": "1024",
      });
      res.write('{"columns":[');
      setTimeout(() => {
        res.socket?.destroy();
      }, 10);
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    cleanups.push(async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    const addr = server.address() as AddressInfo;
    const endpoint: HermesResolvedEndpoint = {
      profileId: "/tmp/test-hermes",
      instanceId: "inst-kb",
      authorityEpoch: 1,
      runtimeProtocol: 1,
      apiOrigin: `http://127.0.0.1:${addr.port}`,
      wsUrl: `ws://127.0.0.1:${addr.port}/api/ws`,
      wsProtocol: "hermes-gateway-v1",
      ticketProtocolPrefix: "hermes-gateway-ticket.",
      capabilities: [],
    };
    const fakeControlSocket = {
      mintSessionTicket: async () => ({
        ticket: "native-http-test-ticket",
        expiresInSeconds: 30,
        instanceId: endpoint.instanceId,
        profileId: endpoint.profileId,
        runtimeProtocol: 1,
      }),
    } as unknown as HermesControlSocketClient;

    const bridge = new HermesKanbanBridge({
      controlSocket: fakeControlSocket,
      endpoint,
      requestTimeoutMs: 2_000,
    });

    await expect(bridge.getBoard()).rejects.toSatisfy(
      (err: unknown) => isKotoTransportError(err) && err.kotoError.code === "machine_disconnected",
    );
  });
});
