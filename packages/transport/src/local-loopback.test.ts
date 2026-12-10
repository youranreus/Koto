import { afterEach, describe, expect, it } from "vitest";
import type { TransportConnection } from "./connection.ts";
import { isKotoTransportError } from "./errors.ts";
import { LocalLoopbackAdapter, LocalLoopbackServer } from "./local-loopback.ts";

describe("LocalLoopbackAdapter & LocalLoopbackServer", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn !== undefined) {
        await fn();
      }
    }
  });

  it("rejects non-127.0.0.1 host on server and non-127.0.0.1 URL on client", () => {
    expect(
      () =>
        new LocalLoopbackServer({
          // @ts-expect-error runtime guard for non-loopback host
          host: "0.0.0.0",
          auth: { token: "secret" },
        }),
    ).toThrow(/127\.0\.0\.1/);

    expect(
      () =>
        new LocalLoopbackAdapter({
          url: "ws://localhost:8787/ws",
          token: "secret",
        }),
    ).toThrow(/127\.0\.0\.1/);

    expect(
      () =>
        new LocalLoopbackAdapter({
          url: "ws://192.168.1.50:8787/ws",
          token: "secret",
        }),
    ).toThrow(/127\.0\.0\.1/);
  });

  it("rejects disallowed Origin with HTTP 403 and invalid/missing Bearer token with HTTP 401", async () => {
    const server = new LocalLoopbackServer({
      auth: { token: "loopback-one-time-token" },
      originPolicy: {
        allowedOrigins: ["koto://client"],
        allowMissingOrigin: false,
      },
      handshake: {
        role: "machine",
        epochId: "machine-epoch-1",
        capabilities: ["stream_mux", "pty_binary"],
        allowedPeerRoles: ["client"],
      },
    });
    const { url } = await server.listen();
    cleanups.push(() => server.close());

    // 1. Disallowed Origin -> 403 forbidden
    const badOriginClient = new LocalLoopbackAdapter({
      url,
      token: "loopback-one-time-token",
      origin: "https://evil.example",
    });
    await expect(badOriginClient.connect()).rejects.toSatisfy((err: unknown) => {
      return (
        isKotoTransportError(err) &&
        err.code === "forbidden" &&
        err.retryable === false &&
        err.details?.statusCode === 403
      );
    });

    // 2. Missing Origin when allowMissingOrigin=false -> 403 forbidden
    const missingOriginClient = new LocalLoopbackAdapter({
      url,
      token: "loopback-one-time-token",
    });
    await expect(missingOriginClient.connect()).rejects.toSatisfy((err: unknown) => {
      return (
        isKotoTransportError(err) &&
        err.code === "forbidden" &&
        err.retryable === false &&
        err.details?.statusCode === 403
      );
    });

    // 3. Invalid Bearer token with valid Origin -> 401 unauthorized
    const badTokenClient = new LocalLoopbackAdapter({
      url,
      token: "wrong-token",
      origin: "koto://client",
    });
    await expect(badTokenClient.connect()).rejects.toSatisfy((err: unknown) => {
      return (
        isKotoTransportError(err) &&
        err.code === "unauthorized" &&
        err.retryable === false &&
        err.details?.statusCode === 401
      );
    });

    // 4. Missing Bearer token with valid Origin -> 401 unauthorized
    const noTokenClient = new LocalLoopbackAdapter({
      url,
      origin: "koto://client",
    });
    await expect(noTokenClient.connect()).rejects.toSatisfy((err: unknown) => {
      return (
        isKotoTransportError(err) &&
        err.code === "unauthorized" &&
        err.retryable === false &&
        err.details?.statusCode === 401
      );
    });
  });

  it("supports one-time token consumption via verifyToken and mounts StreamMux on all 4 channels", async () => {
    let consumed = false;
    const oneTimeSecret = "otk-2026-koto";

    const server = new LocalLoopbackServer({
      auth: {
        verifyToken(token) {
          if (consumed || token !== oneTimeSecret) {
            return false;
          }
          consumed = true;
          return true;
        },
      },
      originPolicy: {
        allowedOrigins: ["koto://client"],
        allowMissingOrigin: true,
      },
      handshake: {
        role: "machine",
        epochId: "machine-epoch-9",
        capabilities: ["stream_mux", "pty_binary"],
        allowedPeerRoles: ["client"],
      },
    });

    const serverConnPromise = new Promise<TransportConnection>((resolve) => {
      server.onConnection(resolve);
    });

    const { url } = await server.listen();
    cleanups.push(() => server.close());

    // First connection succeeds
    const client = new LocalLoopbackAdapter({
      url,
      token: oneTimeSecret,
      origin: "koto://client",
      handshake: {
        role: "client",
        capabilities: ["stream_mux", "pty_binary", "mac_client"],
      },
    });
    const clientConn = await client.connect();
    cleanups.push(() => clientConn.close());

    const serverConn = await serverConnPromise;
    expect(clientConn.isLocal).toBe(true);
    expect(clientConn.handshake?.negotiatedCapabilities).toEqual(["stream_mux", "pty_binary"]);
    expect(serverConn.handshake?.peerRole).toBe("client");

    // Reusing consumed one-time token fails with 401
    const replayClient = new LocalLoopbackAdapter({
      url,
      token: oneTimeSecret,
      origin: "koto://client",
    });
    await expect(replayClient.connect()).rejects.toMatchObject({
      code: "unauthorized",
      retryable: false,
    });

    // Mount StreamMux on both sides and verify all 4 channels
    const clientMux = clientConn.createStreamMux({ heartbeat: { enabled: false } });
    const serverMux = serverConn.createStreamMux({ heartbeat: { enabled: false } });
    cleanups.push(() => {
      clientMux.close();
      serverMux.close();
    });

    // Channel 1: control RPC
    serverMux.onRequest((req) => ({ echo: req.method, params: req.params ?? null }));
    const rpcResult = await clientMux.request("project.list", { limit: 10 });
    expect(rpcResult).toEqual({ echo: "project.list", params: { limit: 10 } });

    // Channel 2: global events
    const globalEventPromise = new Promise<unknown>((resolve) => {
      clientMux.onChannelEvent("events", resolve);
    });
    await serverMux.sendEvent({
      type: "event",
      channel: "events",
      event: "project.registered",
      seq: 1,
      epochId: "machine-epoch-9",
      timestamp: "2026-12-10T13:10:00.000Z",
      payload: { projectId: "proj-1" },
    });
    expect(await globalEventPromise).toMatchObject({
      channel: "events",
      event: "project.registered",
      seq: 1,
    });

    // Channel 3: session:<id>
    const sessionEventPromise = new Promise<unknown>((resolve) => {
      clientMux.onChannelEvent("session:sess-42", resolve);
    });
    await serverMux.sendEvent({
      type: "event",
      channel: "session:sess-42",
      event: "turn.completed",
      seq: 1,
      epochId: "machine-epoch-9",
      timestamp: "2026-12-10T13:10:01.000Z",
      payload: { summary: "done" },
    });
    expect(await sessionEventPromise).toMatchObject({
      channel: "session:sess-42",
      event: "turn.completed",
    });

    // Channel 4: pty:<id> binary stream
    const serverPtyData = new Promise<Uint8Array>((resolve) => {
      serverMux.onPtyStream((stream) => {
        stream.onData((chunk) => {
          resolve(chunk);
        });
      });
    });
    const clientPty = clientMux.openPty("term-1");
    const payload = new Uint8Array([0x1b, 0x5b, 0x33, 0x32, 0x6d, 0x6f, 0x6b]);
    await clientPty.send(payload);
    expect(await serverPtyData).toEqual(payload);
  });
});
