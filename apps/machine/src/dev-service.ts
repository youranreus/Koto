import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { connect, type Socket } from "node:net";
import { connect as connectTLS } from "node:tls";
import type { JsonObject } from "@koto/protocol";
import { serviceChunk, serviceURL } from "@koto/protocol/dev-service";

interface Stream {
  socket: Socket;
  owner: object;
  key: string;
  reading: boolean;
  writing: boolean;
}

export class ServiceStreams {
  private streams = new Map<string, Stream>();
  disconnect(owner: object) {
    for (const [id, s] of this.streams) if (s.owner === owner) this.close(id, s);
  }
  private close(id: string, s: Stream) {
    this.streams.delete(id);
    s.socket.destroy();
  }

  async request(owner: object, params: object): Promise<JsonObject> {
    const { sessionId, machineId, url, client, id, op, data } = params as Record<string, unknown>;
    const target = typeof url === "string" && url.length <= 8192 && serviceURL(url);
    if (!target || typeof sessionId !== "string" || typeof machineId !== "string")
      throw Error("Invalid service");
    const key = JSON.stringify([client, sessionId, machineId, target.href]);
    if (op === "open") {
      if (this.streams.size >= 64) throw Error("Too many connections");
      const host = target.hostname.replace(/^\[|\]$|\.$/g, "");
      const secure = target.protocol === "https:";
      const options = {
        host,
        port: Number(target.port || (secure ? 443 : 80)),
        ...(host === "localhost" ? { lookup: loopback } : {}),
        autoSelectFamily: true,
      };
      const socket = secure
        ? connectTLS({ ...options, rejectUnauthorized: true })
        : connect(options);
      const token = randomUUID();
      const stream = { owner, socket, key, reading: false, writing: false };
      this.streams.set(token, stream);
      socket.on("error", () => {});
      socket.once("close", () => {
        setTimeout(() => this.streams.delete(token), 30000).unref();
      });
      socket.setTimeout(8000, () => this.close(token, stream));
      try {
        await once(socket, secure ? "secureConnect" : "connect", {
          signal: AbortSignal.timeout(8500),
        });
        socket.setTimeout(30000);
        return { id: token };
      } catch (error) {
        this.close(token, stream);
        throw error;
      }
    }
    if (typeof id !== "string") throw Error("Invalid stream");
    const stream = this.streams.get(id);
    if (!stream || stream.owner !== owner || stream.key !== key) throw Error("Invalid stream");
    const { socket } = stream;
    if (op === "close") {
      this.close(id, stream);
      return {};
    }
    if (
      op === "write" &&
      !stream.writing &&
      typeof data === "string" &&
      data.length <= Math.ceil(serviceChunk / 3) * 4
    ) {
      const bytes = Buffer.from(data, "base64");
      if (bytes.length > serviceChunk || !bytes.length) throw Error("Invalid chunk");
      stream.writing = true;
      try {
        await new Promise<void>((resolve, reject) =>
          socket.write(bytes, (error) => (error ? reject(error) : resolve())),
        );
        return {};
      } finally {
        stream.writing = false;
      }
    }
    if (op === "read" && !stream.reading) {
      stream.reading = true;
      try {
        socket.read(0);
        if (!socket.readableLength && !socket.destroyed && !socket.readableEnded) {
          await new Promise<void>((resolve) => {
            const timer = setTimeout(done, 8000);
            function done() {
              clearTimeout(timer);
              socket.off("readable", done).off("close", done).off("end", done);
              resolve();
            }
            socket.once("readable", done).once("close", done).once("end", done);
          });
        }
        if (socket.errored) throw socket.errored;
        const bytes = socket.read(Math.min(serviceChunk, socket.readableLength)) as Buffer | null;
        const eof = !bytes && (socket.readableEnded || socket.destroyed);
        if (eof) this.close(id, stream);
        else socket.setTimeout(30000);
        return { data: bytes?.toString("base64") ?? "", eof };
      } finally {
        stream.reading = false;
      }
    }
    throw Error("Invalid stream operation");
  }
}

// Never resolve localhost via system DNS. Node's family selection tries both listeners.
const loopback: import("node:net").LookupFunction = (_host, options, callback) => {
  if (options.all)
    callback(null, [
      { address: "127.0.0.1", family: 4 },
      { address: "::1", family: 6 },
    ]);
  else callback(null, "127.0.0.1", 4);
};
