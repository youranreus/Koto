import { readFileSync } from "node:fs";
import { ephemeralFrameSchema, eventFrameSchema } from "@koto/protocol";
import { createInMemoryDuplexPair, StreamMux } from "@koto/transport";
import { expect, it } from "vitest";
import { subscriptions } from "./loopback.ts";

it("discards stale and untagged chunks and events after resubscribing at the same cursor", async () => {
  const sample = JSON.parse(
    readFileSync(
      new URL("../../protocol/fixtures/session-subscription.json", import.meta.url),
      "utf8",
    ),
  );
  const { left, right } = createInMemoryDuplexPair();
  const client = new StreamMux(left);
  const server = new StreamMux(right);
  const subscribe = subscriptions(client, "machine", "m", true);
  const ids = new Map<string, string>();
  server.onSubscribe(async ({ id, channel }) => {
    const key = ids.size ? "current" : "old";
    ids.set(key, id);
    await server.sendControlFrame({
      type: "res",
      id,
      ok: true,
      result: {
        status: "subscribed",
        mode: "up_to_date",
        epochId: "m",
        sessionId: "one",
        sessionSeq: 0,
        hasActiveTurn: false,
      },
    });
    await server.sendReliableEphemeral({
      type: "ephemeral",
      channel,
      event: "session.caught_up",
      subscriptionId: id,
      payload: { sessionId: "one", subscriptionId: id, epochId: "m", throughSeq: 0 },
    });
  });
  const received: unknown[] = [];
  try {
    await subscribe(
      "one",
      () => {},
      () => {},
      0,
    );
    const stop = await subscribe(
      "one",
      (f) => received.push(f.payload.delta ?? f.payload.text),
      () => {},
      0,
    );
    for (const frame of ephemeralFrameSchema.array().parse(sample.chunks))
      await server.sendReliableEphemeral({
        ...frame,
        subscriptionId: ids.get(frame.subscriptionId ?? ""),
      });
    for (const frame of eventFrameSchema.array().parse(sample.events))
      await server.sendEvent({ ...frame, subscriptionId: ids.get(frame.subscriptionId ?? "") });
    await expect.poll(() => received).toEqual(["新", "新"]);
    stop();
  } finally {
    client.close();
    server.close();
  }
});
