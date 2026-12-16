// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import type { DesktopBridge, View } from "./access.ts";
import { defaultLayout } from "./layout.ts";
import { terminalChannel } from "./terminal-access.ts";
import type { terminal as send } from "./terminal-preload.ts";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("electron", () => ({ ipcRenderer: { invoke } }));
vi.mock("./terminal-emulator.ts", () => ({
  emulator: () => ({
    update: () => {},
    write: () => {},
    focus: () => {},
    dispose: () => {},
  }),
}));

let preloadTerminal: typeof send;
const listeners = new Map<string, EventListener>();

beforeAll(async () => {
  const spy = vi.spyOn(window, "addEventListener");
  ({ terminal: preloadTerminal } = await import("./terminal-preload.ts"));
  for (const [type, callback] of spy.mock.calls) listeners.set(type, callback as EventListener);
  spy.mockRestore();
});

afterEach(() => {
  invoke.mockReset();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

function clickTrusted(button: HTMLElement) {
  const event = Object.create(MouseEvent.prototype);
  for (const [key, value] of Object.entries({
    type: "click",
    isTrusted: true,
    target: button,
    eventPhase: Event.AT_TARGET,
  })) {
    Object.defineProperty(event, key, { value, configurable: true });
  }
  listeners.get("click")?.(event);
  button.click();
}

const target = {
  targetKey: "device",
  sessionId: "session-1",
  scope: "a".repeat(64),
} as const;

function makeView(terminals: NonNullable<View["terminals"]>): View {
  return {
    machineId: "m1",
    targetKey: target.targetKey,
    remote: false,
    machines: [{ machineId: "m1", name: "Local", local: true, connected: true }],
    revision: 1,
    connected: true,
    projectId: "p1",
    projects: [{ id: "p1", name: "repo", path: "/tmp/repo" }],
    sessionId: target.sessionId,
    session: { title: "会话", cwd: "/tmp/repo" },
    workbench: { scope: target.scope, layout: defaultLayout() },
    terminals,
    rows: [],
    harnesses: [],
    detail: "ready",
    pending: false,
  };
}

it("authorizes Run Action and custom staging against real terminal-preload both when no terminal exists (open) and when a terminal exists (select)", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const { TerminalProvider, TerminalTools } = await import("./terminal-dock.tsx");
  const reported: string[] = [];
  const commands = {
    report: (message: string) => reported.push(message),
    open: () => {},
    board: () => {},
    files: () => {},
    diff: () => {},
    settings: () => {},
    newSession: () => {},
    sessions: () => {},
    search: () => {},
  } as unknown as Parameters<typeof TerminalTools>[0]["commands"];

  invoke.mockImplementation(async (_channel, req) => {
    if (req.kind === "scripts") {
      return [{ id: "dev", name: "dev", command: "pnpm dev", directory: "", custom: false }];
    }
    return undefined;
  });

  const bridge: DesktopBridge = {
    readStatus: vi.fn(),
    settings: vi.fn(),
    projects: vi.fn(),
    listen: () => () => {},
    local: vi.fn(),
    terminal: (req) => preloadTerminal(req),
  };

  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);

  const renderCase = async (terminals: NonNullable<View["terminals"]>) => {
    const view = makeView(terminals);
    await act(async () =>
      root.render(
        createElement(
          TerminalProvider,
          {
            view,
            bridge,
            commands,
            appendReference: () => {},
            unmaximizeWorkbench: () => {},
            openRightTerminal: () => {},
          },
          createElement(TerminalTools, { view, bridge, commands }),
        ),
      ),
    );
  };

  const setInputValue = (el: HTMLInputElement | HTMLTextAreaElement | null, value: string) => {
    if (!el) throw Error("missing input element");
    const proto =
      el instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    setter?.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  };

  try {
    // Case 1: no terminals exist yet -> dispatches kind: "open"
    await renderCase({ collapsed: true, dock: "bottom", items: [] });
    await act(async () => {
      document.querySelector<HTMLButtonElement>('button[aria-label="运行操作"]')?.click();
    });
    const runDevOpen = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
      (btn) => btn.textContent?.includes("运行 dev"),
    );
    if (!runDevOpen) throw Error("missing 运行 dev button");
    await act(async () => clickTrusted(runDevOpen));
    expect(reported).toEqual([]);
    expect(invoke).toHaveBeenCalledWith(terminalChannel, { ...target, kind: "open" });

    // Custom command "填入终端" when no terminals exist -> dispatches kind: "open"
    invoke.mockClear();
    await act(async () => {
      document.querySelector<HTMLButtonElement>('button[aria-label="运行操作"]')?.click();
    });
    await act(async () => {
      setInputValue(document.querySelector<HTMLInputElement>('input[aria-label="名称"]'), "check");
      setInputValue(
        document.querySelector<HTMLTextAreaElement>('textarea[aria-label="命令"]'),
        "pnpm check",
      );
    });
    const stageCustomOpen = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
      (btn) => btn.textContent === "填入终端",
    );
    if (!stageCustomOpen) throw Error("missing 填入终端 button");
    await act(async () => clickTrusted(stageCustomOpen));
    expect(reported).toEqual([]);
    expect(invoke).toHaveBeenCalledWith(terminalChannel, { ...target, kind: "open" });

    // Case 2: terminal already exists and is collapsed -> dispatches kind: "select", id: "t1"
    invoke.mockClear();
    await renderCase({
      collapsed: true,
      dock: "bottom",
      activeId: "t1",
      items: [{ id: "t1", status: "live", cols: 80, rows: 24 }],
    });
    await act(async () => {
      document.querySelector<HTMLButtonElement>('button[aria-label="运行操作"]')?.click();
    });
    const runDevSelect = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
      (btn) => btn.textContent?.includes("运行 dev"),
    );
    if (!runDevSelect) throw Error("missing 运行 dev button (existing terminal)");
    await act(async () => clickTrusted(runDevSelect));
    expect(reported).toEqual([]);
    expect(invoke).toHaveBeenCalledWith(terminalChannel, { ...target, kind: "select", id: "t1" });

    // Custom command "填入终端" when terminal already exists -> dispatches kind: "select", id: "t1"
    invoke.mockClear();
    await act(async () => {
      document.querySelector<HTMLButtonElement>('button[aria-label="运行操作"]')?.click();
    });
    await act(async () => {
      setInputValue(document.querySelector<HTMLInputElement>('input[aria-label="名称"]'), "check");
      setInputValue(
        document.querySelector<HTMLTextAreaElement>('textarea[aria-label="命令"]'),
        "pnpm check",
      );
    });
    const stageCustomSelect = Array.from(
      document.querySelectorAll<HTMLButtonElement>("button"),
    ).find((btn) => btn.textContent === "填入终端");
    if (!stageCustomSelect) throw Error("missing 填入终端 button (existing terminal)");
    await act(async () => clickTrusted(stageCustomSelect));
    expect(reported).toEqual([]);
    expect(invoke).toHaveBeenCalledWith(terminalChannel, { ...target, kind: "select", id: "t1" });
  } finally {
    act(() => root.unmount());
  }
});
