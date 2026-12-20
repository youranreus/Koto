import { readFileSync } from "node:fs";
import type { HubServices } from "@koto/client-core";
import type { EventFrame } from "@koto/protocol";
import { expect, it } from "vitest";
import { ReadProgress } from "./read-progress.ts";

it("merges out-of-order completions and receipts using the shared read-progress samples", () => {
  const rows = JSON.parse(
    readFileSync(
      new URL("../../../packages/protocol/fixtures/read-progress.json", import.meta.url),
      "utf8",
    ),
  );
  const cache = new ReadProgress(() => {});
  let receive: ((frame: EventFrame) => void) | undefined;
  cache.connect({
    readProgress: true,
    onEvent(fn: (frame: EventFrame) => void) {
      receive = fn;
      return () => {};
    },
    request: async () => ({ items: [] }),
  } as unknown as HubServices);
  for (const [index, row] of rows.entries()) {
    const { completedSeq, readSeq, expectedCompleted, expectedRead } = row;
    receive?.({
      type: "event",
      event: "read.updated",
      channel: "events",
      seq: index + 1,
      epochId: "hub",
      timestamp: new Date().toISOString(),
      payload: { machineId: "m", sessionId: "one", epochId: "e", completedSeq, readSeq },
    });
    expect(cache.snapshot().one).toMatchObject({
      completedSeq: expectedCompleted,
      readSeq: expectedRead,
    });
  }
  cache.close();
});
