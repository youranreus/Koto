import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import type { HermesControlSocketClient, HermesResolvedEndpoint } from "./control-socket.ts";
import { HermesGatewayClient } from "./gateway-client.ts";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

interface TestWsConn {
  sendJson: (obj: unknown) => void;
  close: () => void;
}

function writeWsFrame(socket: Socket, opcode: number, payload: Buffer): void {
  if (socket.destroyed) {
    return;
  }
  const len = payload.length;
  let header: Buffer;
  if (len < 126) {
    header = Buffer.from([0x80 | opcode, len]);
  } else {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  }
  socket.write(Buffer.concat([header, payload]));
}

async function startMockGatewayWs(
  onClientConnected: (conn: TestWsConn, received: Record<string, unknown>[]) => void,
): Promise<{ server: Server; endpoint: HermesResolvedEndpoint; closeAll: () => Promise<void> }> {
  const sockets = new Set<Socket>();
  const server = createServer((_req, res) => {
    res.writeHead(404);
    res.end();
  });

  server.on("upgrade", (req, socket: Socket) => {
    sockets.add(socket);
    const key = String(req.headers["sec-websocket-key"] ?? "");
    const accept = createHash("sha1").update(`${key}${WS_GUID}`, "ascii").digest("base64");
    socket.write(
      [
        "HTTP/1.1 101 Switching Protocols",
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Accept: ${accept}`,
        "Sec-WebSocket-Protocol: hermes-gateway-v1",
        "",
        "",
      ].join("\r\n"),
    );

    const received: Record<string, unknown>[] = [];
    let buf = Buffer.alloc(0);

    const conn: TestWsConn = {
      sendJson: (obj) => writeWsFrame(socket, 0x1, Buffer.from(JSON.stringify(obj), "utf8")),
      close: () => {
        writeWsFrame(socket, 0x8, Buffer.from([0x03, 0xe8]));
        socket.end();
      },
    };

    socket.on("data", (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length >= 2) {
        const opcode = (buf[0] ?? 0) & 0x0f;
        const masked = ((buf[1] ?? 0) & 0x80) !== 0;
        let len = (buf[1] ?? 0) & 0x7f;
        let offset = 2;
        if (len === 126) {
          if (buf.length < 4) return;
          len = buf.readUInt16BE(2);
          offset = 4;
        }
        const maskLen = masked ? 4 : 0;
        if (buf.length < offset + maskLen + len) return;
        const mask = masked ? buf.subarray(offset, offset + 4) : null;
        offset += maskLen;
        const payload = Buffer.from(buf.subarray(offset, offset + len));
        buf = buf.subarray(offset + len);
        if (mask !== null) {
          for (let i = 0; i < payload.length; i += 1) {
            payload[i] = (payload[i] ?? 0) ^ (mask[i % 4] ?? 0);
          }
        }
        if (opcode === 0x1) {
          const parsed = JSON.parse(payload.toString("utf8")) as Record<string, unknown>;
          received.push(parsed);
          if (parsed.method === "client.capabilities" && typeof parsed.id === "number") {
            conn.sendJson({
              jsonrpc: "2.0",
              id: parsed.id,
              result: { server_requests: ["approval", "clarify"] },
            });
          }
        }
      }
    });

    socket.on("close", () => sockets.delete(socket));

    // Send mandatory gateway.ready
    conn.sendJson({
      jsonrpc: "2.0",
      method: "event",
      params: { type: "gateway.ready", payload: { session_authority: true } },
    });

    onClientConnected(conn, received);
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as AddressInfo;
  const endpoint: HermesResolvedEndpoint = {
    profileId: "/tmp/test-hermes",
    instanceId: "inst-1",
    authorityEpoch: 1,
    runtimeProtocol: 1,
    apiOrigin: `http://127.0.0.1:${addr.port}`,
    wsUrl: `ws://127.0.0.1:${addr.port}/api/ws`,
    wsProtocol: "hermes-gateway-v1",
    ticketProtocolPrefix: "hermes-gateway-ticket.",
    capabilities: [],
  };

  return {
    server,
    endpoint,
    closeAll: async () => {
      for (const s of sockets) {
        s.destroy();
      }
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function makeFakeControlSocket(): HermesControlSocketClient {
  return {
    mintSessionTicket: async () => ({
      ticket: "test-ticket",
      expiresInSeconds: 30,
      instanceId: "inst-1",
      profileId: "/tmp/test-hermes",
      runtimeProtocol: 1,
    }),
  } as unknown as HermesControlSocketClient;
}

async function waitFor<T>(fn: () => T | undefined | false, timeoutMs = 3_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = fn();
    if (val) return val;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error("Timed out waiting for condition");
}

describe("HermesGatewayClient server_requests handling", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  it("replies with structured fail-closed responses to approval, clarify, and unknown server_requests by default", async () => {
    let serverConn: TestWsConn | undefined;
    let received: Record<string, unknown>[] = [];
    const mock = await startMockGatewayWs((conn, recv) => {
      serverConn = conn;
      received = recv;
    });
    cleanups.push(mock.closeAll);

    const client = new HermesGatewayClient({
      controlSocket: makeFakeControlSocket(),
      endpoint: mock.endpoint,
    });
    cleanups.push(() => client.close());
    await client.connect();

    serverConn?.sendJson({
      jsonrpc: "2.0",
      id: "srv-approval-1",
      method: "approval",
      params: { command: "rm -rf /tmp/foo" },
    });
    serverConn?.sendJson({
      jsonrpc: "2.0",
      id: "srv-clarify-2",
      method: "clarify",
      params: { questions: [{ id: "q1", prompt: "Continue?" }] },
    });
    serverConn?.sendJson({
      jsonrpc: "2.0",
      id: 99,
      method: "device.exec",
      params: { script: "echo hi" },
    });

    const approvalReply = await waitFor(() => received.find((m) => m.id === "srv-approval-1"));
    expect(approvalReply.result).toEqual({
      choice: "deny",
      reason: "No interactive approval handler attached",
    });

    const clarifyReply = await waitFor(() => received.find((m) => m.id === "srv-clarify-2"));
    expect(clarifyReply.result).toEqual({
      answers: null,
      outcome: "cancelled",
    });

    const unsupportedReply = await waitFor(() => received.find((m) => m.id === 99));
    expect((unsupportedReply.error as { code?: number }).code).toBe(-32601);
  });

  it("dispatches incoming server_requests to custom onServerRequest handler and converts thrown errors into JSON-RPC errors", async () => {
    let serverConn: TestWsConn | undefined;
    let received: Record<string, unknown>[] = [];
    const mock = await startMockGatewayWs((conn, recv) => {
      serverConn = conn;
      received = recv;
    });
    cleanups.push(mock.closeAll);

    const client = new HermesGatewayClient({
      controlSocket: makeFakeControlSocket(),
      endpoint: mock.endpoint,
      onServerRequest: async (req) => {
        if (req.method === "approval") {
          return { choice: "once" };
        }
        throw new Error("handler refused");
      },
    });
    cleanups.push(() => client.close());
    await client.connect();

    serverConn?.sendJson({
      jsonrpc: "2.0",
      id: "srv-custom-1",
      method: "approval",
      params: { command: "ls" },
    });
    serverConn?.sendJson({
      jsonrpc: "2.0",
      id: "srv-custom-2",
      method: "clarify",
      params: {},
    });

    const okReply = await waitFor(() => received.find((m) => m.id === "srv-custom-1"));
    expect(okReply.result).toEqual({ choice: "once" });

    const errReply = await waitFor(() => received.find((m) => m.id === "srv-custom-2"));
    expect((errReply.error as { code?: number; message?: string }).code).toBe(-32000);
    expect((errReply.error as { message?: string }).message).toBe("handler refused");
  });
});
