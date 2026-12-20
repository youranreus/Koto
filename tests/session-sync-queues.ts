import { channel } from "node:diagnostics_channel";
import { writeFileSync } from "node:fs";

export function distribution(values: number[]) {
  const sorted = values.toSorted((a, b) => a - b);
  const rank = (p: number) => sorted[Math.ceil(sorted.length * p) - 1] ?? null;
  return { n: sorted.length, p50: rank(0.5), p95: rank(0.95), max: rank(1) };
}

export function captureQueues() {
  const samples = new Map(
    ["control", "directory", "session", "delta", "pty", "files", "history", "backup"].map(
      (lane) => [lane, [] as number[]] as const,
    ),
  );
  const diagnostics = channel("koto.stream-mux.queue");
  const listener = (value: unknown) => {
    const { lane, waitMs } = value as { lane: string; waitMs: number };
    samples.get(lane)?.push(waitMs);
  };
  diagnostics.subscribe(listener);
  return {
    stop: () => diagnostics.unsubscribe(listener),
    write: (output: string) => {
      diagnostics.unsubscribe(listener);
      const report = Object.fromEntries(
        [...samples].map(([lane, times]) => [lane, distribution(times)]),
      );
      writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`);
      return report;
    },
  };
}
