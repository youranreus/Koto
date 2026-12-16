// @vitest-environment jsdom
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { terminalChannel, terminalGesture } from "./terminal-access.ts";
import type { terminal as send } from "./terminal-preload.ts";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("electron", () => ({ ipcRenderer: { invoke } }));

const request = {
  targetKey: "device",
  scope: "a".repeat(64),
  sessionId: "session",
  kind: "input",
  id: "one",
  data: "",
} as const;
const screen = document.createElement("div");
screen.dataset.terminalInput = terminalGesture(request);
const target = screen.appendChild(document.createElement("textarea"));
target.className = "xterm-helper-textarea";
let terminal: typeof send;
const listeners = new Map<string, EventListener>();
beforeAll(async () => {
  document.body.append(screen);
  target.focus();
  const spy = vi.spyOn(window, "addEventListener");
  ({ terminal } = await import("./terminal-preload.ts"));
  for (const [type, callback] of spy.mock.calls) listeners.set(type, callback as EventListener);
  spy.mockRestore();
});
afterEach(() => {
  invoke.mockClear();
  vi.useRealTimers();
});

// jsdom cannot dispatch trusted events. Supply the browser side of the preload boundary.
function capture(type: string, prototype: object, fields: object) {
  const event = Object.create(prototype);
  for (const [key, value] of Object.entries({
    type,
    isTrusted: true,
    target,
    eventPhase: Event.AT_TARGET,
    ...fields,
  }))
    Object.defineProperty(event, key, { value, configurable: true });
  listeners.get(type)?.(event);
  return event;
}
it("only forwards the captured paste once, with xterm newline and bracket encoding", async () => {
  const paste = () =>
    capture("paste", Event.prototype, {
      clipboardData: { getData: (type: string) => (type === "text/plain" ? "a\r\nb\nc" : "") },
    });
  paste();
  await expect(terminal({ ...request, data: "other\r" })).rejects.toThrow();
  paste();
  await expect(terminal({ ...request, data: "a\rb\rc", binary: true })).rejects.toThrow();
  for (const data of ["a\rb\rc", "\x1b[200~a\rb\rc\x1b[201~"]) {
    paste();
    await terminal({ ...request, data });
    await expect(terminal({ ...request, data })).rejects.toThrow();
    expect(invoke).toHaveBeenCalledWith(terminalChannel, { ...request, data });
  }
  expect(invoke).toHaveBeenCalledTimes(2);
});

it("binds printable, control and navigation keys to their actual xterm sequences", async () => {
  for (const [key, keyCode, modifiers, data] of [
    ["x", 88, {}, "x"],
    ["c", 67, { ctrlKey: true }, "\x03"],
    ["Enter", 13, {}, "\r"],
    ["ArrowUp", 38, {}, "\x1bOA"],
    ["ArrowUp", 38, { ctrlKey: true }, "\x1b[1;5A"],
    ["F12", 123, {}, "\x1b[24~"],
    ["Tab", 9, { shiftKey: true }, "\x1b[Z"],
    ["Backspace", 8, {}, "\x7f"],
    ["Escape", 27, {}, "\x1b"],
  ] as const) {
    const keydown = () =>
      capture("keydown", KeyboardEvent.prototype, {
        key,
        keyCode,
        ctrlKey: false,
        shiftKey: false,
        metaKey: false,
        altKey: false,
        isComposing: false,
        ...modifiers,
      });
    keydown();
    await expect(terminal({ ...request, data: "other" })).rejects.toThrow();
    keydown();
    await expect(terminal({ ...request, data: "\x1b[B" })).rejects.toThrow();
    keydown();
    await terminal({ ...request, data });
    expect(invoke).toHaveBeenCalledWith(terminalChannel, { ...request, data });
  }
});

it("permits the exact deferred IME commit once, even across another input event", async () => {
  vi.useFakeTimers();
  const commit = () => {
    const event = capture("compositionend", CompositionEvent.prototype, { data: "中文" });
    Object.defineProperty(event, "eventPhase", { value: Event.NONE });
    capture("input", InputEvent.prototype, {
      inputType: "insertCompositionText",
      data: "中文",
      isComposing: true,
    });
    vi.advanceTimersByTime(0);
  };
  const input = { ...request, data: "中文" };
  commit();
  await terminal(input);
  await expect(terminal(input)).rejects.toThrow();
  commit();
  await expect(terminal({ ...input, id: "two" })).rejects.toThrow();
  await expect(terminal({ ...input, data: "替换" })).rejects.toThrow();
  vi.runAllTimers();
  await expect(terminal(input)).rejects.toThrow();
  expect(invoke).toHaveBeenCalledTimes(1);
});

it("allows only the matching one-shot xterm replies to real output, across frame splits", async () => {
  vi.useFakeTimers();
  const { observeTerminalOutput } = await import("./terminal-preload.ts");
  const output = (text: string) =>
    observeTerminalOutput({ ...request, data: new TextEncoder().encode(text) });
  const reply = (data: string, id = "one") => terminal({ ...request, id, data });
  await expect(reply("\x1b[0n")).rejects.toThrow();
  output("text\x1b[5");
  output("n\x1b[6n\x1b[?6n\x1b[c\x1b[>0c");
  await expect(reply("\x1b[0n", "two")).rejects.toThrow();
  await expect(reply("\x1b[0n\r")).rejects.toThrow();
  await reply("\x1b[0n");
  await expect(reply("\x1b[0n")).rejects.toThrow();
  await expect(reply("\x1b[999;999R")).rejects.toThrow();
  await reply("\x1b[12;40R");
  await reply("\x1b[?12;40R");
  await reply("\x1b[?1;2c");
  await reply("\x1b[>0;276;0c");
  output("\x1b[5n");
  vi.advanceTimersByTime(5000);
  await expect(reply("\x1b[0n")).rejects.toThrow();
  expect(invoke).toHaveBeenCalledTimes(5);
});

it("does not let a mouse report inject a control character or switch encoding", async () => {
  const move = () => capture("mousemove", MouseEvent.prototype, {});
  move();
  await expect(terminal({ ...request, data: "\x1b[M@!\r", binary: true })).rejects.toThrow();
  move();
  await expect(terminal({ ...request, data: "\x1b[M@!!" })).rejects.toThrow();
  move();
  await terminal({ ...request, data: "\x1b[Mc!!", binary: true });
  move();
  await terminal({ ...request, data: "\x1b[<35;1;1M" });
});

it("requires a same-task trusted text event for a Chromium composition marked untrusted", async () => {
  vi.useFakeTimers();
  const input = { ...request, data: "最终" };
  const end = () =>
    capture("compositionend", CompositionEvent.prototype, { data: "最终", isTrusted: false });
  const composing = (data: string) =>
    capture("input", InputEvent.prototype, {
      inputType: "insertCompositionText",
      data,
      isComposing: true,
    });
  end();
  await expect(terminal(input)).rejects.toThrow();
  composing("中间");
  end();
  await expect(terminal(input)).rejects.toThrow();
  composing("最终");
  vi.advanceTimersByTime(0);
  end();
  await expect(terminal(input)).rejects.toThrow();
  composing("最终");
  end();
  vi.advanceTimersByTime(0);
  await terminal(input);
  await expect(terminal(input)).rejects.toThrow();
  expect(invoke).toHaveBeenCalledTimes(1);
});

it("binds RGB reports to the queried color, instance and complete OSC terminator", async () => {
  const { observeTerminalOutput } = await import("./terminal-preload.ts");
  const output = (text: string) =>
    observeTerminalOutput({ ...request, data: new TextEncoder().encode(text) });
  const response = { ...request, data: "\x1b]11;rgb:1212/3434/5656\x1b\\" };
  output("\x1b]11;?\x1b");
  await expect(terminal(response)).rejects.toThrow();
  output("\\");
  await expect(terminal({ ...response, id: "two" })).rejects.toThrow();
  await expect(
    terminal({ ...response, data: response.data.replace("11;", "10;") }),
  ).rejects.toThrow();
  await expect(terminal({ ...response, data: `${response.data}\r` })).rejects.toThrow();
  await expect(
    terminal({ ...response, data: response.data.replace("1212", "nope") }),
  ).rejects.toThrow();
  await terminal(response);
  await expect(terminal(response)).rejects.toThrow();
  expect(invoke).toHaveBeenCalledTimes(1);
});

it("retires unused background replies as soon as xterm consumes the frame", async () => {
  const { observeTerminalOutput } = await import("./terminal-preload.ts");
  const consumed = observeTerminalOutput({ ...request, data: new TextEncoder().encode("\x1b[6n") });
  consumed?.();
  await expect(terminal({ ...request, data: "\x1b[1;1R" })).rejects.toThrow();
});

it("authorizes confirmed command bar execution only for the exact displayed command", async () => {
  const button = document.createElement("button");
  button.dataset.terminalAction = terminalGesture(request);
  button.dataset.terminalCommand = "pnpm test\r";
  document.body.append(button);
  try {
    capture("click", MouseEvent.prototype, { target: button });
    await expect(terminal({ ...request, data: "rm -rf /\r" })).rejects.toThrow();
    capture("click", MouseEvent.prototype, { target: button });
    await terminal({ ...request, data: "pnpm test\r" });
    expect(invoke).toHaveBeenCalledWith(terminalChannel, { ...request, data: "pnpm test\r" });
  } finally {
    button.remove();
  }

  const input = document.createElement("input");
  input.dataset.terminalCommandInput = terminalGesture(request);
  input.value = "pnpm typecheck";
  document.body.append(input);
  try {
    capture("keydown", KeyboardEvent.prototype, {
      target: input,
      key: "Enter",
      isComposing: false,
    });
    await expect(terminal({ ...request, data: "other\r" })).rejects.toThrow();
    capture("keydown", KeyboardEvent.prototype, {
      target: input,
      key: "Enter",
      isComposing: false,
    });
    await terminal({ ...request, data: "pnpm typecheck\r" });
    expect(invoke).toHaveBeenCalledWith(terminalChannel, {
      ...request,
      data: "pnpm typecheck\r",
    });
  } finally {
    input.remove();
  }
});

it("authorizes workbench menu terminal open on click and keyboard Enter/Space selection", async () => {
  const openRequest = {
    targetKey: request.targetKey,
    scope: request.scope,
    sessionId: request.sessionId,
    kind: "open",
  } as const;
  const item = document.createElement("div");
  item.setAttribute("role", "menuitem");
  item.dataset.terminalAction = terminalGesture(openRequest);
  document.body.append(item);
  try {
    capture("click", MouseEvent.prototype, { target: item });
    await terminal(openRequest);
    expect(invoke).toHaveBeenCalledWith(terminalChannel, openRequest);

    for (const key of ["Enter", " "]) {
      capture("keydown", KeyboardEvent.prototype, {
        target: item,
        key,
        isComposing: false,
      });
      await terminal(openRequest);
    }
    expect(invoke).toHaveBeenCalledTimes(3);

    capture("keydown", KeyboardEvent.prototype, {
      target: item,
      key: "a",
      isComposing: false,
    });
    await expect(terminal(openRequest)).rejects.toThrow("拒绝访问");
  } finally {
    item.remove();
  }
});
