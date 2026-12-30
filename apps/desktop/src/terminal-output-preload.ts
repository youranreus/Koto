import { ipcRenderer } from "electron";
import { type TerminalFrame, terminalConsumed, terminalData } from "./terminal-access.ts";
import { observeTerminalOutput } from "./terminal-preload.ts";

type Consumer = (frame: TerminalFrame) => void | Promise<void>;
const consumers = new Set<Consumer>();

// Keep the receipt in the isolated world. Frames for unmounted screens
// drain immediately, without retaining or replaying their contents.
ipcRenderer.on(terminalData, async (_event, frame: TerminalFrame, token: string) => {
  let retire: (() => void) | undefined;
  try {
    if (!frame.replay) retire = observeTerminalOutput(frame);
    await Promise.allSettled(Array.from(consumers, async (consume) => consume(frame)));
  } finally {
    retire?.();
    ipcRenderer.send(terminalConsumed, token);
  }
});

export function onTerminal(listener: Consumer) {
  consumers.add(listener);
  return () => {
    consumers.delete(listener);
  };
}
