import { ipcRenderer } from "electron";
import {
  parseTerminal,
  type TerminalFrame,
  terminalChannel,
  terminalData,
  terminalGesture,
} from "./terminal-access.ts";

let gesture: { event: Event; control: string } | undefined;
for (const type of [
  "click",
  "keydown",
  "keypress",
  "input",
  "paste",
  "compositionend",
  "mousedown",
  "mouseup",
  "mousemove",
  "wheel",
]) {
  window.addEventListener(
    type,
    (event) => {
      if (!event.isTrusted || !(event.target instanceof Element)) return;
      const control =
        type === "click"
          ? event.target.closest("button")?.dataset.terminalAction
          : event.target.closest<HTMLElement>("[data-terminal-input]")?.dataset.terminalInput;
      if (!control) return;
      gesture = { event, control };
      setTimeout(() => {
        if (gesture?.event === event) gesture = undefined;
      }, 0);
    },
    true,
  );
}
function validInput(event: Event, data: string) {
  if (event instanceof MouseEvent) {
    // Mouse reporting must never be usable to type a command, even on hover.
    return (
      data.startsWith("\x1b") && /^(?:\[M[\s\S]{3}|\[<?\d+;\d+;\d+[mM]|\[[AB])$/.test(data.slice(1))
    );
  }
  if (event instanceof KeyboardEvent)
    return data.length <= 32 && (!/[\r\n]/.test(data) || event.key === "Enter" || event.ctrlKey);
  if (event instanceof CompositionEvent) return data === event.data;
  if (event instanceof InputEvent) return !!event.data && data === event.data;
  return event.type === "paste";
}
let menu = false;
export function receiveTerminalMenu(send: () => void) {
  menu = true;
  try {
    send();
  } finally {
    menu = false;
  }
}
export async function terminal(...args: unknown[]) {
  const request = parseTerminal(args);
  if (request.kind === "toggle" && menu) menu = false;
  else if (request.kind !== "resize" && request.kind !== "scripts") {
    const token = gesture;
    gesture = undefined;
    if (
      !token ||
      token.control !== terminalGesture(request) ||
      (request.kind === "link"
        ? token.event.type !== "mouseup"
        : request.kind === "input"
          ? !validInput(token.event, request.data)
          : token.event.type !== "click") ||
      (token.event.eventPhase === Event.NONE && token.event.type !== "compositionend")
    )
      throw Error("拒绝访问");
  }
  return ipcRenderer.invoke(terminalChannel, request);
}
export function onTerminal(listener: (frame: TerminalFrame) => void) {
  const handler = (_event: Electron.IpcRendererEvent, frame: TerminalFrame) => listener(frame);
  ipcRenderer.on(terminalData, handler);
  return () => {
    ipcRenderer.off(terminalData, handler);
  };
}
