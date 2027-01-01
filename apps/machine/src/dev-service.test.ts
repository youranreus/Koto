import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, it } from "vitest";
import { ServiceStreams } from "./dev-service.ts";

it("opens a loopback HTTP stream scoped to the client, machine, session and service", async () => {
  const server = createServer((req, res) => res.end("service " + req.url)).listen(0, "127.0.0.1");
  await once(server, "listening");
  const streams = new ServiceStreams();
  const owner = {};
  const target = {
    machineId: "m",
    sessionId: "s",
    url: "http://127.0.0.1:" + (server.address() as AddressInfo).port,
  };
  const call = (params: object, client = owner) =>
    streams.request(client, { ...target, ...params });
  try {
    for (const url of [
      "http://localhost@example.com",
      "http://10.0.0.1",
      "http://localhost.invalid",
      "file:///tmp/a",
    ])
      await expect(call({ op: "open", url })).rejects.toThrow();
    const { id } = await call({ op: "open" });
    expect(id).toBeTruthy();
    const read = { id, op: "read" };
    for (const swapped of [
      { sessionId: "t" },
      { machineId: "n" },
      { url: "http://localhost:9999" },
    ])
      await expect(call({ ...read, ...swapped })).rejects.toThrow();
    await expect(call(read, {})).rejects.toThrow();
    await call({
      id,
      op: "write",
      data: Buffer.from("GET /app HTTP/1.0\r\n\r\n").toString("base64"),
    });
    let result = "";
    for (;;) {
      const part = await call(read);
      if (part.eof) break;
      result += Buffer.from(String(part.data), "base64");
    }
    expect(result).toContain("service /app");
    streams.disconnect(owner);
    await expect(call(read)).rejects.toThrow();
  } finally {
    streams.disconnect(owner);
    server.close();
  }
});
