import { expect, it, vi } from "vitest";
import { terminalConsumed, terminalData } from "./terminal-access.ts";

const ipc = vi.hoisted(() => ({ send: vi.fn(), on: vi.fn() }));
vi.mock("electron", () => ({ ipcRenderer: ipc }));
vi.mock("./terminal-preload.ts", () => ({ observeTerminalOutput: vi.fn() }));
it("confirms only after xterm finishes and drains frames without a mounted drawer", async () => {
  const { onTerminal } = await import("./terminal-output-preload.ts");
  const gate = Promise.withResolvers<void>();
  const stop = onTerminal(() => gate.promise);
  const deliver = ipc.on.mock.calls.find(([channel]) => channel === terminalData)?.[1];
  const first = deliver({}, {}, "one");
  expect(ipc.send).not.toHaveBeenCalled();
  gate.resolve();
  await first;
  expect(ipc.send).toHaveBeenCalledWith(terminalConsumed, "one");
  stop();
  await deliver({}, {}, "two");
  expect(ipc.send).toHaveBeenCalledWith(terminalConsumed, "two");
});
