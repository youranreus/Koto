import { expect, it, vi } from "vitest";
import { TerminalOutput } from "./terminal-output.ts";

it("matches individual receipts and releases pending writes on renderer replacement", async () => {
  const output = new TerminalOutput();
  const first = vi.fn(),
    second = vi.fn();
  const pending = output.send(first);
  const other = output.send(second);
  const received = vi.fn();
  void pending.then(received);
  output.consumed(second.mock.calls[0]?.[0]);
  await other;
  expect(received).not.toHaveBeenCalled();
  output.reset();
  await pending;
  expect(received).toHaveBeenCalledOnce();
});
