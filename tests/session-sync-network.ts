import { writeFileSync } from "node:fs";
import { connect, createServer, type Socket } from "node:net";
import { cleanup } from "./session-sync-fixture.ts";
import { distribution } from "./session-sync-queues.ts";

// One FIFO per direction, shared by every TCP connection on this leg.
// Arrival time = serialization finish + propagation. Delay is pipelined,
// never charged again per chunk already in flight.
function direction() {
  let available = 0,
    bytes = 0;
  const jitter: number[] = [];
  const fifoWait = process.env.KOTO_SYNC_QUEUES === "1" ? ([] as number[]) : undefined;
  function pipe(source: Socket, target: Socket) {
    const queue: { ready: boolean; send: () => void }[] = [];
    let pending = 0,
      ended = false,
      blocked = false;
    source.on("end", () => {
      ended = true;
      if (!pending) target.end();
    });
    target.on("drain", () => {
      blocked = false;
      if (pending < 131072) source.resume();
    });
    source.on("data", (data: Buffer) => {
      const now = performance.now();
      for (let i = 0; i < data.length; i += 16384) {
        const block = data.subarray(i, i + 16384);
        fifoWait?.push(Math.max(0, available - now));
        available = Math.max(now, available) + block.length / 2500;
        const due = available + 15;
        pending += block.length;
        if (pending >= 131072) source.pause();
        // Node timers with different durations can wake out of order.
        const item = {
          ready: false,
          send: () => {
            pending -= block.length;
            if (target.destroyed) return;
            jitter.push(performance.now() - due);
            bytes += block.length;
            if (!target.write(block)) blocked = true;
            if (!blocked && pending < 131072) source.resume();
            if (!pending && ended) target.end();
          },
        };
        queue.push(item);
        setTimeout(
          () => {
            item.ready = true;
            while (queue[0]?.ready) queue.shift()?.send();
          },
          Math.ceil(due - now),
        );
      }
    });
  }
  function report() {
    jitter.sort((a, b) => a - b);
    return {
      bytes,
      blocks: jitter.length,
      ...(fifoWait ? { fifoWaitMs: distribution(fifoWait) } : {}),
      min: jitter[0],
      p95: jitter[Math.ceil(jitter.length * 0.95) - 1],
      max: jitter.at(-1),
    };
  }
  return { pipe, report };
}

export function networkRoute(group: "sync" | "actions", loaded: boolean) {
  const prefix = process.env.KOTO_SYNC_NETWORK;
  if (!prefix) return;
  const run = `${prefix}-${group}-${loaded ? "loaded" : "idle"}`;
  return (hubUrl: string, leg: "machine" | "client") => shape(hubUrl, `${run}-${leg}.json`);
}

async function shape(hubUrl: string, report: string) {
  const up = direction(),
    down = direction();
  const sockets = new Set<Socket>();
  const proxy = createServer({ allowHalfOpen: true }, (client) => {
    const hub = connect({
      host: "127.0.0.1",
      port: Number(new URL(hubUrl).port),
      allowHalfOpen: true,
    });
    for (const socket of [client, hub]) {
      socket.setNoDelay(true);
      sockets.add(socket);
      socket.on("error", () => socket.destroy());
      socket.on("close", () => {
        sockets.delete(socket);
        client.destroy();
        hub.destroy();
      });
    }
    up.pipe(client, hub);
    down.pipe(hub, client);
  });
  await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  cleanup.push(() => {
    for (const socket of sockets) socket.destroy();
    proxy.close();
    writeFileSync(report, JSON.stringify({ up: up.report(), down: down.report() }));
  });
  const address = proxy.address();
  if (!address || typeof address === "string") throw Error("missing proxy");
  const host = `127.0.0.1:${address.port}`;
  return { hubUrl: `http://${host}`, wsUrl: `ws://${host}/ws` };
}
