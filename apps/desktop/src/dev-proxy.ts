import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, type IncomingMessage, request, type ServerResponse } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { Duplex } from "node:stream";
import { type ServiceCommand, serviceChunk, serviceURL } from "@koto/protocol/dev-service";

type Send = (cmd: ServiceCommand) => Promise<Record<string, unknown>>;

// Node's HTTP parser handles framing, streaming response bodies and protocol upgrades.
// Read only on demand. A suspended browser must not buffer an unlimited response.
function transport(send: Send, id: string) {
  return new Duplex({
    read() {
      const poll = async () => {
        while (!this.destroyed) {
          const { data, eof } = await send({ op: "read", id });
          if (eof) {
            this.push(null);
            return;
          }
          if (typeof data !== "string") throw Error();
          if (data) {
            this.push(Buffer.from(data, "base64"));
            return;
          }
        }
      };
      void poll().catch(() => this.destroy(Error("Service disconnected")));
    },
    write(bytes: Buffer, _encoding, done) {
      const write = async () => {
        for (let i = 0; i < bytes.length; i += serviceChunk) {
          await send({
            op: "write",
            id,
            data: bytes.subarray(i, i + serviceChunk).toString("base64"),
          });
        }
      };
      void write().then(() => done(), done);
    },
    destroy(error, done) {
      void send({ op: "close", id }).catch(() => {});
      done(error);
    },
  });
}

export async function openDevProxy(target: URL, send: Send, onExpire?: () => void) {
  if (!serviceURL(target.href)) throw Error();
  const server = createServer();
  const sockets = new Set<Socket>();
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  const tickets = new Map<string, string>();
  const credential = "koto-" + randomUUID() + "=" + randomUUID();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const host = "127.0.0.1:" + (server.address() as AddressInfo).port;
  const origin = "http://" + host;
  function allowed(req: IncomingMessage) {
    const h = req.headers;
    return (
      h.host === host &&
      (!h.origin || h.origin === origin) &&
      (!h["sec-fetch-site"] || ["same-origin", "none"].includes(String(h["sec-fetch-site"]))) &&
      h.cookie?.split(/;\s*/).includes(credential) &&
      /^\/(?![/\\])/.test(req.url ?? "")
    );
  }
  async function forward(req: IncomingMessage, down: Duplex, res?: ServerResponse, head?: Buffer) {
    const { id } = await send({ op: "open" });
    if (typeof id !== "string") throw Error();
    const stream = transport(send, id);
    if (down.destroyed) {
      stream.destroy();
      return;
    }
    const headers: import("node:http").OutgoingHttpHeaders = {
      ...req.headers,
      host: target.host,
      connection: res ? "close" : "Upgrade",
    };
    for (const name of [
      "cookie",
      "authorization",
      "proxy-authorization",
      "referer",
      "proxy-connection",
    ])
      delete headers[name];
    if (headers.origin) headers.origin = target.origin;
    const upstream = request({
      method: req.method,
      path: req.url,
      headers,
      createConnection: () => stream as Socket,
    });
    const stop = () => stream.destroy();
    down.once("close", stop);
    const fail = () => {
      stop();
      down.destroy();
    };
    upstream.on("error", fail);
    if (res) {
      upstream.on("response", (reply) => {
        const h = reply.headers;
        delete h["set-cookie"];
        delete h["clear-site-data"];
        if (h.location) {
          const url = URL.parse(h.location, new URL(target.origin + (req.url ?? "/")));
          if (!url || url.origin !== target.origin) {
            reply.destroy();
            res.writeHead(403).end();
            return;
          }
          h.location = origin + url.pathname + url.search + url.hash;
        }
        res.writeHead(reply.statusCode ?? 502, {
          ...h,
          "referrer-policy": "no-referrer",
          "x-frame-options": "DENY",
          connection: "close",
        });
        reply.on("error", fail).pipe(res);
      });
      req.pipe(upstream);
    } else {
      upstream.on("response", fail);
      upstream.on("upgrade", (reply, peer, rest) => {
        peer.on("error", fail);
        down.on("error", stop);
        down.write("HTTP/1.1 101 Switching Protocols\r\n");
        for (const name of [
          "upgrade",
          "connection",
          "sec-websocket-accept",
          "sec-websocket-extensions",
          "sec-websocket-protocol",
        ]) {
          if (reply.headers[name]) down.write(name + ": " + reply.headers[name] + "\r\n");
        }
        down.write("\r\n");
        if (rest.length) down.write(rest);
        if (head?.length) peer.write(head);
        peer.pipe(down).pipe(peer);
      });
      upstream.end();
    }
  }
  server.on("request", (req, res) => {
    const ticket = req.url ?? "";
    const path = tickets.get(ticket);
    if (path && req.headers.host === host && req.method === "GET") {
      tickets.delete(ticket);
      res
        .writeHead(303, {
          "set-cookie": credential + "; HttpOnly; SameSite=Strict; Path=/; Max-Age=3600",
          "cache-control": "no-store",
          "referrer-policy": "no-referrer",
          location: origin + path,
        })
        .end();
      return;
    }
    if (!allowed(req)) {
      res.writeHead(403).end();
      return;
    }
    void forward(req, req.socket, res).catch(() => res.destroy());
  });
  server.on("upgrade", (req, socket, head) => {
    if (
      !allowed(req) ||
      req.headers.upgrade?.toLowerCase() !== "websocket" ||
      req.headers.origin !== origin
    ) {
      socket.destroy();
      return;
    }
    void forward(req, socket, undefined, head).catch(() => socket.destroy());
  });
  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(expiry);
    server.close();
    tickets.clear();
    for (const socket of sockets) socket.destroy();
  }
  const expiry = setTimeout(() => {
    close();
    onExpire?.();
  }, 3600_000).unref();
  return {
    origin,
    launch(path: string) {
      if (closed || !path.startsWith("/") || tickets.size >= 32) throw Error();
      const ticket = "/" + randomUUID();
      tickets.set(ticket, path);
      setTimeout(() => tickets.delete(ticket), 30000).unref();
      return origin + ticket;
    },
    close,
  };
}
