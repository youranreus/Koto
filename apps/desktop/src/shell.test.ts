// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DesktopBridge, Intent, View } from "./access.ts";
import { defaultLayout } from "./layout.ts";
import type { SystemEvent, SystemIntent } from "./system-types.ts";
import { Workspace } from "./workspace-ui.tsx";

let root: ReturnType<typeof createRoot>;
let view: View;
let emit: (v: View) => void;
let dispatch: (event: SystemEvent) => void;
let calls: Intent[];
let system: SystemIntent[];
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  root = createRoot(document.body.appendChild(document.createElement("div")));
  calls = [];
  system = [];
  view = {
    targetKey: "machine",
    revision: 1,
    machineId: "m",
    mode: "remote",
    remote: true,
    machines: [{ machineId: "m", name: "Mac", local: false, connected: true }],
    session: { title: "任务", cwd: "/branch" },
    sessionId: "s",
    connected: true,
    projects: [{ id: "p", name: "项目", path: "/repo" }],
    projectId: "p",
    rows: [],
    pending: false,
    detail: "ready",
    harnesses: [],
    workbench: { scope: "a".repeat(64), layout: defaultLayout() },
  };
  const bridge: DesktopBridge = {
    readStatus: vi.fn(),
    listen(fn) {
      emit = fn;
      return () => {};
    },
    onSystem(fn) {
      dispatch = fn;
      return () => {};
    },
    async local(input) {
      calls.push(input);
      return view;
    },
    async system(input) {
      system.push(input);
      return {};
    },
  };
  await act(async () => root.render(createElement(Workspace, { bridge })));
});
afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});
async function click(label: string) {
  const button = document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  if (!button) throw Error(`missing ${label}`);
  await act(async () => button.click());
}
it("persists only pinned tabs, restores order and selection, and forgets temporary previews on switch", async () => {
  await click("展开工作台");
  await click("固定页签");
  await click("打开项目信息");
  expect(calls.at(-1)).toMatchObject({
    kind: "layout",
    layout: { pinned: ["session"], selected: "session" },
  });
  await click("固定页签");
  await click("向左移动");
  await click("最大化工作台");
  const saved = calls.at(-1);
  expect(saved).toMatchObject({
    targetKey: "machine",
    kind: "layout",
    layout: { pinned: ["project", "session"], selected: "project", right: { mode: "maximized" } },
  });
  if (saved?.kind !== "layout") throw Error();
  await act(async () =>
    emit({
      ...view,
      revision: 2,
      sessionId: "s2",
      workbench: { scope: "b".repeat(64), layout: defaultLayout() },
    }),
  );
  expect(document.querySelector('[aria-label="展开工作台"]')).toBeTruthy();
  await act(async () =>
    emit({ ...view, revision: 3, workbench: { scope: saved.scope, layout: saved.layout } }),
  );
  expect(Array.from(document.querySelectorAll('[role="tab"]'), (el) => el.textContent)).toEqual([
    "项目",
    "会话",
  ]);
  expect(document.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe("项目");
  await click("还原工作台");
  await click("关闭页签");
  expect(calls.at(-1)).toMatchObject({
    kind: "layout",
    layout: { pinned: ["session"], selected: "session" },
  });
});

it("only dispatches mounted commands, suppresses composition and native panels, and reports absent targets", async () => {
  expect(system.at(-1)).toMatchObject({
    kind: "menu",
    enabled: ["info", "refresh", "newSession", "search"],
    modal: false,
    activeSession: true,
  });
  const editor = document.querySelector("[data-lexical-editor]");
  if (!editor) throw Error();
  await act(async () =>
    editor.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true })),
  );
  expect(system.at(-1)).toMatchObject({ modal: true });
  await act(async () => dispatch({ kind: "command", command: "refresh" }));
  await act(async () =>
    editor.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true })),
  );
  await act(async () => dispatch({ kind: "panel", open: true }));
  await act(async () => dispatch({ kind: "command", command: "refresh" }));
  await act(async () => dispatch({ kind: "panel", open: false }));
  await act(async () => dispatch({ kind: "command", command: "settings" }));
  expect(calls).toEqual([{ kind: "read" }]);
  await act(async () => dispatch({ kind: "command", command: "info" }));
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("/branch");
  await act(async () => dispatch({ kind: "command", command: "info" }));
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  await act(async () =>
    dispatch({ kind: "session", machineId: "m", projectId: "p", sessionId: "missing" }),
  );
  expect(document.body.textContent).toContain("会话尚未同步");
  await act(async () => dispatch({ kind: "machine", machineId: "missing" }));
  expect(document.body.textContent).toContain("设备尚未同步");
  expect(calls.at(-1)).toMatchObject({
    kind: "openProject",
    sessionId: "missing",
    machineId: "m",
    projectId: "p",
  });
  await act(async () => dispatch({ kind: "command", command: "refresh" }));
  expect(calls.at(-1)).toEqual({ kind: "refreshWorkspace", targetKey: "machine" });
  await act(async () =>
    emit({ ...view, session: undefined, sessionId: undefined, workbench: undefined, revision: 3 }),
  );
  expect(system.at(-1)).toMatchObject({
    activeSession: false,
    enabled: ["refresh", "newSession", "search"],
  });
});

it("synchronizes renamed and cleared assistant labels independently of menu enablement", async () => {
  for (const [i, name] of ["小满", "小雨", undefined].entries()) {
    await act(async () => emit({ ...view, revision: i + 2, assistantName: name }));
    const menu = system.at(-1);
    if (menu?.kind !== "menu") throw Error();
    expect(menu.assistantName).toBe(name);
  }
});

it("opens a linked session even when the workbench is maximized", async () => {
  await click("展开工作台");
  await click("最大化工作台");
  expect(document.querySelector("[data-lexical-editor]")?.closest("[hidden]")).toBeTruthy();
  await act(async () =>
    dispatch({ kind: "session", machineId: "m", projectId: "p", sessionId: "s" }),
  );
  expect(document.querySelector("[data-lexical-editor]")?.closest("[hidden]")).toBeNull();
  expect(calls.at(-1)).toMatchObject({ kind: "layout", layout: { right: { mode: "split" } } });
});
it("opens the new session and search interfaces via their menu commands and disables navigation while searching", async () => {
  await act(async () => dispatch({ kind: "command", command: "newSession" }));
  expect(document.body.textContent).toContain("选择设备和项目");
  await click("关闭新建会话");
  await act(async () => dispatch({ kind: "command", command: "search" }));
  expect(system.at(-1)).toMatchObject({ modal: true });
});
it("enables the assistant and board commands only for a paired scope and opens the named conversation", async () => {
  const { AssistantDesktop } = await import("./assistant.ts");
  const { tmpdir } = await import("node:os");
  const assistant = new AssistantDesktop(
    tmpdir(),
    crypto.randomUUID(),
    crypto.randomUUID(),
    () => {},
  );
  await act(async () =>
    emit({ ...view, revision: 2, assistantName: "小满", assistant: assistant.view() }),
  );
  expect(system.at(-1)).toMatchObject({ enabled: expect.arrayContaining(["assistant", "kanban"]) });
  await act(async () => dispatch({ kind: "command", command: "assistant" }));
  expect(document.body.textContent).toContain("发送给小满");
  await act(async () => dispatch({ kind: "command", command: "kanban" }));
  expect(document.body.textContent).toContain("任务看板");
  assistant.close();
});

it("opens files via the enabled shortcut and restores a pinned file without saving a preview", async ({
  onTestFinished,
}) => {
  // jsdom has no Range geometry. Exercise CodeMirror's first measurement
  // frame with the same empty layout jsdom provides for elements.
  for (const name of ["getClientRects", "getBoundingClientRect"] as const) {
    if (name in Range.prototype) continue;
    Object.defineProperty(Range.prototype, name, {
      configurable: true,
      value: () => document.body[name](),
    });
    onTestFinished(() => {
      Reflect.deleteProperty(Range.prototype, name);
    });
  }
  const files = vi.fn(
    async (
      input: import("./file-access.ts").FileRequest,
    ): Promise<import("./file-access.ts").FileResult> => {
      if (input.kind === "list")
        return { kind: "list", entries: [{ name: "note.md", directory: false }] };
      return {
        kind: "read",
        document: { path: "note.md", kind: "text", byteLength: 1, text: "x", revision: "first" },
      };
    },
  );
  const bridge: DesktopBridge = {
    files,
    readStatus: vi.fn(),
    listen: () => () => {},
    onSystem(fn) {
      dispatch = fn;
      return () => {};
    },
    local: async (input) => {
      calls.push(input);
      return view;
    },
    system: async (input) => {
      system.push(input);
      return {};
    },
  };
  await act(async () => root.render(createElement(Workspace, { bridge })));
  expect(system.at(-1)).toMatchObject({ enabled: expect.arrayContaining(["files"]) });
  await act(async () => dispatch({ kind: "command", command: "files" }));
  await click("打开 note.md");
  await act(async () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
  expect(files).toHaveBeenCalledWith({
    kind: "read",
    readId: expect.any(String),
    targetKey: "machine",
    sessionId: "s",
    scope: "a".repeat(64),
    path: "note.md",
  });
  expect(JSON.stringify(calls)).not.toContain("note.md");
  await click("固定页签");
  expect(calls.at(-1)).toMatchObject({
    kind: "layout",
    layout: { files: [{ history: [{ path: "note.md", line: 1, revision: "first" }] }] },
  });
  const read = files.mock.calls.at(-1)?.[0];
  await click("关闭全部文件");
  if (read?.kind !== "read") throw Error("expected an active read");
  expect(files).toHaveBeenCalledWith({
    targetKey: read.targetKey,
    scope: read.scope,
    sessionId: read.sessionId,
    kind: "cancelRead",
    readId: read.readId,
  });
  expect(calls.at(-1)).toMatchObject({ kind: "layout", layout: { pinned: [] } });
});

it("drops late workspace reads and never reuses a result from a same-named file on another checkout", async () => {
  const waiting = Promise.withResolvers<import("./file-access.ts").FileResult>();
  const files: import("./file-access.ts").FileBridge = async (input) => {
    if (input.kind === "list")
      return { kind: "list", entries: [{ name: "same.md", directory: false }] };
    if (input.scope === "a".repeat(64)) return waiting.promise;
    return { kind: "error", message: "无法打开此文件。" };
  };
  const bridge: DesktopBridge = {
    files,
    readStatus: vi.fn(),
    listen(fn) {
      emit = fn;
      return () => {};
    },
    local: async (input) => {
      calls.push(input);
      return view;
    },
  };
  await act(async () => root.render(createElement(Workspace, { bridge })));
  await click("浏览会话文件");
  await click("打开 same.md");
  await click("固定页签");
  expect(document.body.textContent).toContain("正在打开文件");
  view = {
    ...view,
    revision: 2,
    sessionId: "s2",
    session: { title: "分支", cwd: "/branch2" },
    workbench: { scope: "b".repeat(64), layout: defaultLayout() },
  };
  await act(async () => emit(view));
  await click("浏览会话文件");
  await click("打开 same.md");
  await act(async () =>
    waiting.resolve({
      kind: "read",
      document: { kind: "text", path: "same.md", revision: "old", byteLength: 7, text: "foreign" },
    }),
  );
  expect(document.body.textContent).toContain("无法打开此文件");
  expect(JSON.stringify(calls)).not.toContain("old");
  expect(document.body.textContent).not.toContain("foreign");
});
