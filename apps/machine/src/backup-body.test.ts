import { expect, it } from "vitest";
import { backupBody } from "./backup-body.ts";

it("yields between backup writes only while a turn is active and respects cancellation", async () => {
  let active = true;
  const waits: number[] = [];
  const controller = new AbortController();
  const data = Buffer.alloc(200_000, 19);
  const request = backupBody(
    data,
    controller.signal,
    () => active,
    async (ms) => {
      waits.push(ms);
    },
  );
  const reader = request.body.getReader();
  const a = await reader.read();
  expect(a.value?.length).toBeLessThanOrEqual(32768);
  const b = await reader.read();
  expect(waits.length).toBeGreaterThan(0);
  active = false;
  const pending = waits.length;
  if (a.done || b.done) throw Error("expected at least two backup chunks");
  const chunks = [a.value, b.value];
  while (true) {
    const next = await reader.read();
    if (next.done) break;
    chunks.push(next.value);
  }
  expect(waits).toHaveLength(pending);
  expect(Buffer.concat(chunks).equals(data)).toBe(true);
  controller.abort();
  await expect(
    backupBody(data, controller.signal, () => true)
      .body.getReader()
      .read(),
  ).rejects.toThrow();
});
