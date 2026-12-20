import { setTimeout as sleep } from "node:timers/promises";

// Keep a background POST from filling the uplink in one write. A busy Machine
// leaves headroom on a 20 Mbps link, and a slow socket provides backpressure.
export function backupBody(
  bytes: Uint8Array,
  signal: AbortSignal,
  interactive: () => boolean,
  wait: (ms: number) => Promise<void> = (ms) => sleep(ms, undefined, { signal }),
) {
  let offset = 0;
  const body = new ReadableStream<Uint8Array<ArrayBuffer>>(
    {
      async pull(controller) {
        signal.throwIfAborted();
        if (offset && interactive()) await wait(18);
        signal.throwIfAborted();
        const end = Math.min(bytes.length, offset + 32 * 1024);
        controller.enqueue(new Uint8Array(bytes.subarray(offset, end)));
        offset = end;
        if (offset === bytes.length) controller.close();
      },
    },
    { highWaterMark: 0 },
  );
  return { body, duplex: "half" as const };
}
