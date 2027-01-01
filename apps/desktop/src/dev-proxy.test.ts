import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, it, vi } from "vitest";
import { ServiceStreams } from "../../machine/src/dev-service.ts";
import { openDevProxy } from "./dev-proxy.ts";

it("forwards authenticated browser requests to the clicked service without forwarding browser credentials", async () => {
  const origin = createServer((req, res) =>
    res.end(JSON.stringify({ path: req.url, cookies: req.headers.cookie, host: req.headers.host })),
  ).listen(0, "127.0.0.1");
  await once(origin, "listening");
  const target = new URL(
    "http://localhost:" + (origin.address() as AddressInfo).port + "/entry?debug=1",
  );
  const streams = new ServiceStreams();
  const owner = {};
  const proxy = await openDevProxy(target, (cmd) =>
    streams.request(owner, { machineId: "m", sessionId: "s", url: target.href, ...cmd }),
  );
  try {
    const entry = await fetch(proxy.launch(target.pathname + target.search), {
      redirect: "manual",
    });
    const cookie = entry.headers.get("set-cookie")?.split(";")[0] ?? "";
    const url = String(entry.headers.get("location"));
    expect((await fetch(url)).status).toBe(403);
    expect(
      (await fetch(url, { headers: { cookie, origin: "https://other.invalid" } })).status,
    ).toBe(403);
    expect(
      await (await fetch(url, { headers: { cookie: cookie + "; unrelated=other" } })).json(),
    ).toEqual({ path: "/entry?debug=1", host: target.host });
  } finally {
    proxy.close();
    streams.disconnect(owner);
    origin.close();
  }
});

it("keeps WebSocket upgrade bytes and subsequent hot updates bidirectional", async () => {
  const http = await import("node:http");
  const server = http.createServer().listen(0, "127.0.0.1");
  server.on("upgrade", (_req, peer) => {
    peer.write(
      "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\nready",
    );
    peer.on("data", (chunk) => peer.write(chunk));
    peer.on("end", () => peer.end());
  });
  await once(server, "listening");
  const target = new URL("http://127.0.0.1:" + (server.address() as AddressInfo).port);
  const streams = new ServiceStreams();
  const owner = {};
  const proxy = await openDevProxy(target, (cmd) =>
    streams.request(owner, { machineId: "m", sessionId: "s", url: target.href, ...cmd }),
  );
  try {
    const entry = await fetch(proxy.launch("/"), { redirect: "manual" });
    const cookie = entry.headers.get("set-cookie")?.split(";")[0] ?? "";
    const upgrade = http.request(proxy.origin + "/hmr", {
      headers: { cookie, connection: "Upgrade", upgrade: "websocket", origin: proxy.origin },
    });
    upgrade.end();
    const [, socket, head] = await once(upgrade, "upgrade");
    try {
      expect((head.length ? head : (await once(socket, "data"))[0]).toString()).toBe("ready");
      socket.write("update");
      expect((await once(socket, "data"))[0].toString()).toBe("update");
    } finally {
      socket.destroy();
    }
  } finally {
    proxy.close();
    streams.disconnect(owner);
    server.close();
  }
});

it("expires the service connection even when no main-frame navigation occurs", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const disconnected = vi.fn();
  const proxy = await openDevProxy(
    new URL("http://localhost:5173"),
    async () => ({}),
    disconnected,
  );
  try {
    vi.advanceTimersByTime(3600000);
    expect(disconnected).toHaveBeenCalledOnce();
    expect(() => proxy.launch("/")).toThrow();
  } finally {
    proxy.close();
    vi.useRealTimers();
  }
});
