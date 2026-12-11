import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { isKotoTransportError } from "./errors.ts";
import {
  createRawWebSocketServer,
  dialLoopbackRawWebSocket,
  type RawWebSocketClient,
} from "./loopback-ws.ts";

describe("loopback raw WebSocket helper", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      await fn?.();
    }
  });

  it("enforces strict 127.0.0.1 loopback URL", async () => {
    await expect(
      dialLoopbackRawWebSocket({ url: "ws://example.com:8080/api/ws" }),
    ).rejects.toSatisfy(
      (err: unknown) => isKotoTransportError(err) && err.kotoError.code === "protocol_error",
    );
  });

  it("dials with subprotocols and headers without sending Origin, and surfaces HTTP 403", async () => {
    const observedHeaders: Array<IncomingMessage["headers"]> = [];
    const wss = createRawWebSocketServer({
      selectProtocol: (protocols) =>
        protocols.has("hermes-gateway-v1") ? "hermes-gateway-v1" : false,
    });
    const server = createServer();
    server.on("upgrade", (req, socket, head) => {
      observedHeaders.push(req.headers);
      if (req.url === "/reject") {
        socket.write("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n");
        socket.destroy();
        return;
      }
      wss.handleUpgrade(req, socket, head, (client) => {
        client.onMessage((msg) => {
          client.sendText(`echo:${msg}`);
        });
      });
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;
    cleanups.push(async () => {
      await wss.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    const client: RawWebSocketClient = await dialLoopbackRawWebSocket({
      url: `ws://127.0.0.1:${port}/api/ws`,
      protocols: ["hermes-gateway-v1", "hermes-gateway-ticket.tok-1"],
      headers: { "X-Custom-Test": "ok" },
    });
    cleanups.push(() => client.close());

    expect(client.protocol).toBe("hermes-gateway-v1");
    expect(observedHeaders[0]?.origin).toBeUndefined();
    expect(observedHeaders[0]?.["x-custom-test"]).toBe("ok");

    const received = new Promise<string>((resolve) => {
      client.onMessage(resolve);
    });
    client.sendText("ping");
    expect(await received).toBe("echo:ping");

    await expect(
      dialLoopbackRawWebSocket({ url: `ws://127.0.0.1:${port}/reject` }),
    ).rejects.toSatisfy(
      (err: unknown) => isKotoTransportError(err) && err.kotoError.code === "forbidden",
    );
  });
});
