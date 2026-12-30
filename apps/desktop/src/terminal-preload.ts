import { ipcRenderer } from "electron";
import { parseTerminal, terminalChannel, terminalGesture } from "./terminal-access.ts";
import { terminalKey } from "./terminal-key.ts";
import { consumeTerminalReply } from "./terminal-replies.ts";

export { observeTerminalOutput } from "./terminal-replies.ts";

type Composition = { control: string; data: string; target: Element };
let composing: Composition | undefined;
let commit: Composition | undefined;
let gesture:
  | { event: Event; control: string; paste: string | undefined; command: string | undefined }
  | undefined;
for (const type of [
  "click",
  "auxclick",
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
      if (!(event.target instanceof Element)) return;
      if (!event.isTrusted && !(type === "compositionend" && event instanceof CompositionEvent))
        return;
      const actionEl =
        type === "click"
          ? event.target.closest<HTMLElement>("[data-terminal-action]")
          : type === "auxclick" && event instanceof MouseEvent && event.button === 1
            ? event.target.closest<HTMLElement>("[data-terminal-aux-action]")
            : type === "keydown" &&
                event instanceof KeyboardEvent &&
                !event.isComposing &&
                (event.key === "Enter" || event.key === " ")
              ? event.target.closest<HTMLElement>('[role="menuitem"][data-terminal-action]')
              : null;
      const commandInputEl =
        type === "keydown" &&
        event instanceof KeyboardEvent &&
        event.key === "Enter" &&
        !event.isComposing &&
        event.target instanceof HTMLInputElement &&
        event.target.dataset.terminalCommandInput
          ? event.target
          : null;
      const control = actionEl
        ? type === "auxclick"
          ? actionEl.dataset.terminalAuxAction
          : actionEl.dataset.terminalAction
        : commandInputEl
          ? commandInputEl.dataset.terminalCommandInput
          : event.target.closest<HTMLElement>("[data-terminal-input]")?.dataset.terminalInput;
      if (!control) return;
      if (
        !actionEl &&
        !commandInputEl &&
        type !== "click" &&
        !(event instanceof MouseEvent) &&
        (!event.target.matches("textarea.xterm-helper-textarea") ||
          event.target !== document.activeElement)
      )
        return;
      if (event instanceof InputEvent && event.inputType === "insertCompositionText") {
        // Chromium can mark compositionend untrusted while the immediately
        // preceding insertCompositionText carries the trusted committed text.
        const input = { control, data: event.data ?? "", target: event.target };
        composing = input;
        setTimeout(() => {
          if (composing === input) composing = undefined;
        }, 0);
        return;
      }
      if (type === "compositionend" && event instanceof CompositionEvent) {
        if (
          !event.isTrusted &&
          (!composing ||
            composing.control !== control ||
            composing.target !== event.target ||
            composing.data !== event.data)
        )
          return;
        composing = undefined;
        // xterm queues its send from a later listener on this same event.
        // Keep just this committed text through that timer, independently of keydown.
        const pending = { control, data: event.data, target: event.target };
        commit = pending;
        setTimeout(
          () =>
            setTimeout(() => {
              if (commit === pending) commit = undefined;
            }, 0),
          0,
        );
        return;
      }
      const paste =
        type === "paste"
          ? (event as ClipboardEvent).clipboardData?.getData("text/plain").replace(/\r?\n/g, "\r")
          : undefined;
      const command = actionEl?.dataset.terminalCommand
        ? actionEl.dataset.terminalCommand
        : commandInputEl
          ? `${commandInputEl.value.trim()}\r`
          : undefined;
      gesture = { event, control, paste, command };
      setTimeout(() => {
        if (gesture?.event === event) gesture = undefined;
      }, 0);
    },
    true,
  );
}
function validInput(event: Event, data: string, binary: boolean, paste: string | undefined) {
  if (event instanceof MouseEvent) {
    if (binary)
      return (
        data.startsWith("\x1b[M") &&
        data.length === 6 &&
        [...data.slice(3)].every(
          (char, i) => char.charCodeAt(0) >= (i ? 33 : 32) && char.charCodeAt(0) <= 255,
        )
      );
    if (event instanceof WheelEvent && event.deltaY) {
      const direction = event.deltaY < 0 ? "A" : "B";
      if (data === `\x1b[${direction}` || data === `\x1bO${direction}`) return true;
    }
    return data.startsWith("\x1b[<") && /^\d{1,3};\d{1,6};\d{1,6}[mM]$/.test(data.slice(3));
  }
  if (binary) return false;
  if (event instanceof KeyboardEvent) return terminalKey(event, data);
  if (event instanceof InputEvent)
    return !event.isComposing && event.inputType === "insertText" && data === event.data;
  return !!paste && (data === paste || data === `\x1b[200~${paste}\x1b[201~`);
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
  else if (request.kind !== "restore" && request.kind !== "resize" && request.kind !== "scripts") {
    if (request.kind === "input" && consumeTerminalReply(request))
      return ipcRenderer.invoke(terminalChannel, request);
    if (
      request.kind === "input" &&
      !request.binary &&
      commit &&
      commit.control === terminalGesture(request) &&
      commit.data === request.data &&
      commit.target === document.activeElement &&
      commit.target.closest<HTMLElement>("[data-terminal-input]")?.dataset.terminalInput ===
        commit.control
    ) {
      commit = undefined;
      return ipcRenderer.invoke(terminalChannel, request);
    }
    const token = gesture;
    gesture = undefined;
    if (
      !token ||
      token.control !== terminalGesture(request) ||
      (request.kind === "link"
        ? token.event.type !== "mouseup"
        : request.kind === "input"
          ? token.command !== undefined
            ? !!request.binary ||
              request.data !== token.command ||
              (token.event.type !== "click" && token.event.type !== "keydown")
            : !validInput(token.event, request.data, !!request.binary, token.paste)
          : token.event.type !== "click" &&
            token.event.type !== "auxclick" &&
            token.event.type !== "keydown") ||
      token.event.eventPhase === Event.NONE
    )
      throw Error("拒绝访问");
  }
  return ipcRenderer.invoke(terminalChannel, request);
}
