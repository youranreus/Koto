// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import type { DesktopBridge } from "./access.ts";

const electron = vi.hoisted(() => ({
  contextBridge: { exposeInMainWorld: vi.fn() },
  ipcRenderer: { invoke: vi.fn(), on: vi.fn() },
  webUtils: { getPathForFile: vi.fn() },
}));
vi.mock("electron", () => electron);

it("never resolves synthetic paths or lets the renderer poll the OS clipboard", async () => {
  await import("./preload.ts");
  const bridge: DesktopBridge = electron.contextBridge.exposeInMainWorld.mock.calls[0]?.[1];
  const target = { projectId: "p", targetKey: "device" };
  const area = document.createElement("div");
  Object.assign(area.dataset, { ...target, composer: "" });
  const input = area.appendChild(document.createElement("textarea"));
  const button = area.appendChild(document.createElement("button"));
  button.dataset.pasteAttachment = "";
  document.body.appendChild(area);
  try {
    const paste = () => bridge.local({ ...target, kind: "pasteAttachment" });
    await expect(paste()).rejects.toThrow("拒绝访问");
    for (const [element, type] of [
      [input, "paste"],
      [button, "click"],
    ] as const) {
      let result: Promise<unknown> | undefined;
      element.addEventListener(type, () => {
        result = paste();
      });
      element.dispatchEvent(new Event(type, { bubbles: true }));
      await expect(result).rejects.toThrow("拒绝访问");
    }
    const event = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", { value: { files: [new File([""], "p")] } });
    input.dispatchEvent(event);
    expect(electron.webUtils.getPathForFile).not.toHaveBeenCalled();
    expect(electron.ipcRenderer.invoke).not.toHaveBeenCalled();
  } finally {
    area.remove();
  }
});

it("requires a real user gesture to open other applications", async () => {
  vi.resetModules();
  await import("./preload.ts");
  const bridge: DesktopBridge = electron.contextBridge.exposeInMainWorld.mock.calls[0]?.[1];
  const open = () =>
    bridge.system?.({ kind: "web", url: "https://example.org", targetKey: "active" });
  await expect(open()).rejects.toThrow("拒绝访问");
  let result: ReturnType<typeof open> | undefined;
  window.addEventListener(
    "click",
    () => {
      result = open();
    },
    { once: true },
  );
  window.dispatchEvent(new Event("click"));
  await expect(result).rejects.toThrow("拒绝访问");
  expect(electron.ipcRenderer.invoke).not.toHaveBeenCalled();
});
it("does not accept an unprompted destructive confirmation from renderer code", async () => {
  vi.resetModules();
  await import("./preload.ts");
  const bridge: DesktopBridge = electron.contextBridge.exposeInMainWorld.mock.calls[0]?.[1];
  await expect(
    bridge.local({
      kind: "deleteSession",
      projectId: "p",
      sessionId: "s",
      targetKey: "k",
      confirmed: true,
    }),
  ).rejects.toThrow("拒绝访问");
  await expect(
    bridge.local({
      kind: "removeWorktree",
      projectId: "p",
      worktreeId: "wt-1",
      targetKey: "k",
      confirmed: true,
    }),
  ).rejects.toThrow("拒绝访问");
});
it("does not grant assistant paste and destructive task access to scripts", async () => {
  vi.resetModules();
  await import("./preload.ts");
  const bridge: DesktopBridge = electron.contextBridge.exposeInMainWorld.mock.calls.at(-1)?.[1];
  await expect(
    bridge.local({ kind: "assistant", targetKey: "m", action: { kind: "pasteAttachment" } }),
  ).rejects.toThrow();
  await expect(
    bridge.local({
      kind: "assistant",
      targetKey: "m",
      action: { kind: "pasteText", text: "x".repeat(32769) },
    }),
  ).rejects.toThrow("拒绝访问");
  await expect(
    bridge.local({
      kind: "task",
      targetKey: "m",
      action: { kind: "delete", taskId: "x", scope: "s", updatedAt: "old", confirmed: true },
    }),
  ).rejects.toThrow();
});
it("refuses a Git write without a matching trusted control", async () => {
  vi.resetModules();
  await import("./preload.ts");
  const bridge: DesktopBridge = electron.contextBridge.exposeInMainWorld.mock.calls.at(-1)?.[1];
  const write = {
    kind: "file" as const,
    action: "discard" as const,
    confirmed: true as const,
    reviewId: "review",
    scope: "0".repeat(64),
    targetKey: "machine",
    sessionId: "session",
    path: "file",
  };
  await expect(bridge.diff?.(write)).rejects.toThrow();
  expect(electron.ipcRenderer.invoke).not.toHaveBeenCalled();
});
it("binds interactive shell input and launch to a trusted terminal gesture", async () => {
  vi.resetModules();
  await import("./preload.ts");
  const bridge: DesktopBridge = electron.contextBridge.exposeInMainWorld.mock.calls.at(-1)?.[1];
  const target = { scope: "e".repeat(64), targetKey: "machine", sessionId: "one" };
  const id = crypto.randomUUID();
  await expect(bridge.terminal?.({ ...target, kind: "open" })).rejects.toThrow();
  await expect(bridge.terminal?.({ ...target, kind: "input", id, data: "ls\r" })).rejects.toThrow();
  await expect(bridge.terminal?.({ ...target, kind: "close", id })).rejects.toThrow();
  expect(electron.ipcRenderer.invoke).not.toHaveBeenCalled();
});
it("blocks sensitive settings writes without a trusted click on the corresponding control", async () => {
  vi.resetModules();
  await import("./preload.ts");
  const bridge: DesktopBridge = electron.contextBridge.exposeInMainWorld.mock.calls[0]?.[1];
  for (const action of ["check", "local"] as const) {
    await expect(bridge.settings?.({ kind: "update", targetKey: "mac", action })).rejects.toThrow(
      "拒绝访问",
    );
  }
  await expect(
    bridge.settings?.({ kind: "service", targetKey: "mac", action: "reset" }),
  ).rejects.toThrow("拒绝访问");
  await expect(
    bridge.settings?.({
      kind: "tool",
      targetKey: "mac",
      patch: { harnessId: "codex", enabled: false },
    }),
  ).rejects.toThrow("拒绝访问");
  // Synthetic (untrusted) keydown/focusout events on a tool input must also be rejected
  const input = document.createElement("input");
  input.dataset.settingsAction = JSON.stringify(["mac", "codex"]);
  document.body.appendChild(input);
  try {
    let enterResult: Promise<unknown> | undefined;
    input.addEventListener("keydown", () => {
      enterResult = bridge.settings?.({
        kind: "tool",
        targetKey: "mac",
        patch: { harnessId: "codex", displayName: "Forged" },
      });
    });
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await expect(enterResult).rejects.toThrow("拒绝访问");

    let blurResult: Promise<unknown> | undefined;
    input.addEventListener("focusout", () => {
      blurResult = bridge.settings?.({
        kind: "tool",
        targetKey: "mac",
        patch: { harnessId: "codex", displayName: "Forged" },
      });
    });
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    await expect(blurResult).rejects.toThrow("拒绝访问");
  } finally {
    input.remove();
  }
});

it("authorizes pasteAttachment when paste fires on a nested node inside [data-lexical-editor]", async () => {
  vi.resetModules();
  electron.contextBridge.exposeInMainWorld.mockClear();
  electron.ipcRenderer.invoke.mockClear();
  electron.ipcRenderer.invoke.mockResolvedValue({ revision: 1 });
  const pasteListeners: EventListener[] = [];
  const origAdd = window.addEventListener.bind(window);
  const spy = vi.spyOn(window, "addEventListener").mockImplementation((type, listener, options) => {
    if (type === "paste" && typeof listener === "function") pasteListeners.push(listener);
    origAdd(type, listener, options);
  });
  try {
    await import("./preload.ts");
  } finally {
    spy.mockRestore();
  }
  const bridge: DesktopBridge = electron.contextBridge.exposeInMainWorld.mock.calls.at(-1)?.[1];
  const pasteAuthorize = pasteListeners.at(-1);
  expect(pasteAuthorize).toBeTypeOf("function");
  const target = { projectId: "p", sessionId: "s", targetKey: "device" };
  const area = document.createElement("div");
  Object.assign(area.dataset, { ...target, composer: "" });
  const editor = area.appendChild(document.createElement("div"));
  editor.setAttribute("data-lexical-editor", "true");
  const paragraph = editor.appendChild(document.createElement("p"));
  const textNode = paragraph.appendChild(document.createTextNode("hello"));
  document.body.appendChild(area);
  try {
    // Untrusted paste on nested node must still be rejected
    let untrustedResult: Promise<unknown> | undefined;
    paragraph.addEventListener(
      "paste",
      () => {
        untrustedResult = bridge.local({ ...target, kind: "pasteAttachment" });
      },
      { once: true },
    );
    paragraph.dispatchEvent(new Event("paste", { bubbles: true }));
    await expect(untrustedResult).rejects.toThrow("拒绝访问");

    // Trusted paste on a nested <p> or Text node inside [data-lexical-editor] must authorize!
    for (const node of [paragraph, textNode] as const) {
      const trustedEvent = {
        type: "paste",
        isTrusted: true,
        target: node,
        eventPhase: Event.CAPTURING_PHASE,
      } as unknown as Event;
      pasteAuthorize?.(trustedEvent);
      await expect(bridge.local({ ...target, kind: "pasteAttachment" })).resolves.toEqual({
        revision: 1,
      });
    }
    expect(electron.ipcRenderer.invoke).toHaveBeenCalledTimes(2);
  } finally {
    area.remove();
  }
});

it("enforces trusted button gestures on dispatch approval, panic stop, handoff, and assistant recovery", async () => {
  vi.resetModules();
  electron.contextBridge.exposeInMainWorld.mockClear();
  electron.ipcRenderer.invoke.mockClear();
  electron.ipcRenderer.invoke.mockResolvedValue({ revision: 2 });
  const clickListeners: EventListener[] = [];
  const origAdd = window.addEventListener.bind(window);
  const spy = vi.spyOn(window, "addEventListener").mockImplementation((type, listener, options) => {
    if (type === "click" && typeof listener === "function") clickListeners.push(listener);
    origAdd(type, listener, options);
  });
  try {
    await import("./preload.ts");
  } finally {
    spy.mockRestore();
  }
  const bridge: DesktopBridge = electron.contextBridge.exposeInMainWorld.mock.calls.at(-1)?.[1];
  expect(clickListeners.length).toBeGreaterThan(0);
  const fireTrustedClick = (target: Element) => {
    const event = {
      type: "click",
      isTrusted: true,
      target,
      eventPhase: Event.CAPTURING_PHASE,
    } as unknown as Event;
    for (const listener of clickListeners) listener(event);
  };

  const approveAction = {
    kind: "approve" as const,
    token: "tok-1",
    proposalId: "prop-1",
    prompt: "检查远程构建",
    runtimeMode: "approval-required" as const,
  };
  const panicAction = {
    kind: "panic" as const,
    token: "tok-1",
    target: { scope: "global" as const },
    lock: true,
    confirmed: true as const,
  };
  const retryAction = {
    kind: "retry" as const,
    id: "act-1",
    confirmUnknown: true,
  };

  const mindApproval = {
    kind: "approve" as const,
    input: {
      bindingId: "b",
      sessionId: "m",
      turnId: "t",
      requestId: "r",
      decision: "once" as const,
    },
  };
  await expect(
    bridge.local({ kind: "assistant", targetKey: "tk-1", action: mindApproval }),
  ).rejects.toThrow("拒绝访问");
  // Unprompted calls must be rejected
  await expect(
    bridge.local({ kind: "dispatch", targetKey: "tk-1", action: approveAction }),
  ).rejects.toThrow("拒绝访问");
  await expect(
    bridge.local({ kind: "dispatch", targetKey: "tk-1", action: panicAction }),
  ).rejects.toThrow("拒绝访问");
  await expect(
    bridge.local({ kind: "assistant", targetKey: "tk-1", action: retryAction }),
  ).rejects.toThrow("拒绝访问");

  // Trusted click on matching button authorizes exact intent and rejects tampered action/target
  const approveBtn = document.createElement("button");
  approveBtn.dataset.collaborationTarget = "tk-1";
  approveBtn.dataset.dispatchAction = JSON.stringify(approveAction);
  const retryBtn = document.createElement("button");
  retryBtn.dataset.collaborationTarget = "tk-1";
  retryBtn.dataset.assistantAction = JSON.stringify(retryAction);
  document.body.append(approveBtn, retryBtn);
  try {
    retryBtn.dataset.assistantAction = JSON.stringify(mindApproval);
    fireTrustedClick(retryBtn);
    await expect(
      bridge.local({ kind: "assistant", targetKey: "tk-1", action: mindApproval }),
    ).resolves.toBeDefined();
    retryBtn.dataset.assistantAction = JSON.stringify(retryAction);
    fireTrustedClick(approveBtn);
    await expect(
      bridge.local({
        kind: "dispatch",
        targetKey: "tk-1",
        action: { ...approveAction, prompt: "篡改内容" },
      }),
    ).rejects.toThrow("拒绝访问");

    fireTrustedClick(approveBtn);
    await expect(
      bridge.local({ kind: "dispatch", targetKey: "tk-1", action: approveAction }),
    ).resolves.toEqual({ revision: 2 });

    fireTrustedClick(retryBtn);
    await expect(
      bridge.local({ kind: "assistant", targetKey: "tk-1", action: retryAction }),
    ).resolves.toEqual({ revision: 2 });

    // Portaled assistant dropdown menu item ("粘贴剪贴板图片") must authorize when carrying composer/assistant metadata
    const portaledPasteItem = document.createElement("div");
    portaledPasteItem.dataset.pasteAttachment = "";
    portaledPasteItem.dataset.composer = "";
    portaledPasteItem.dataset.assistant = "";
    portaledPasteItem.dataset.targetKey = "tk-1";
    document.body.append(portaledPasteItem);
    try {
      fireTrustedClick(portaledPasteItem);
      await expect(
        bridge.local({ kind: "assistant", targetKey: "tk-1", action: { kind: "pasteAttachment" } }),
      ).resolves.toEqual({ revision: 2 });
    } finally {
      portaledPasteItem.remove();
    }
  } finally {
    approveBtn.remove();
    retryBtn.remove();
  }
});

it.each(["drop", "paste"])(
  "routes a trusted six-file %s as one batch with the appropriate grant",
  async (type) => {
    vi.resetModules();
    electron.ipcRenderer.invoke.mockClear().mockResolvedValue({ revision: 1 });
    electron.webUtils.getPathForFile.mockImplementation((file: File) => `/picked/${file.name}`);
    const listeners: EventListener[] = [];
    const spy = vi.spyOn(window, "addEventListener").mockImplementation((name, fn) => {
      if (name === type && typeof fn === "function") listeners.push(fn);
    });
    try {
      await import("./preload.ts");
    } finally {
      spy.mockRestore();
    }
    const { dropChannel, localChannel } = await import("./access.ts");
    const bridge: DesktopBridge = electron.contextBridge.exposeInMainWorld.mock.calls.at(-1)?.[1];
    const target = { targetKey: "device", projectId: "p", sessionId: "s" };
    const area = document.createElement("div");
    Object.assign(area.dataset, { composer: "", ...target });
    const input = area.appendChild(document.createElement("textarea"));
    const files = Array.from({ length: 6 }, (_, i) => new File([""], `${i}.txt`));
    const event = {
      type,
      target: input,
      isTrusted: true,
      eventPhase: Event.CAPTURING_PHASE,
      preventDefault: vi.fn(),
      [type === "drop" ? "dataTransfer" : "clipboardData"]: { files },
    } as unknown as Event;
    for (const fn of listeners) fn(event);
    if (type === "paste") await bridge.local({ ...target, kind: "pasteAttachment" });
    expect(electron.ipcRenderer.invoke).toHaveBeenCalledTimes(1);
    if (type === "paste") {
      expect(electron.ipcRenderer.invoke).toHaveBeenCalledWith(localChannel, {
        kind: "pasteAttachment",
        ...target,
      });
      return;
    }
    expect(electron.ipcRenderer.invoke).toHaveBeenCalledWith(
      dropChannel,
      { kind: "attachFile", ...target },
      files.map((f) => `/picked/${f.name}`),
    );
  },
);

it("commits only the user's edited project instructions on trusted blur", async () => {
  vi.resetModules();
  const listeners = new Map<string, EventListener>();
  const spy = vi.spyOn(window, "addEventListener").mockImplementation((name, fn) => {
    if ((name === "input" || name === "focusout") && typeof fn === "function")
      listeners.set(name, fn);
  });
  try {
    await import("./preload.ts");
  } finally {
    spy.mockRestore();
  }
  const bridge: DesktopBridge = electron.contextBridge.exposeInMainWorld.mock.calls.at(-1)?.[1];
  const target = document.createElement("textarea");
  target.value = "第一行\n第二行";
  const action = {
    kind: "instructions" as const,
    projectInstructions: target.value,
    projectId: "p",
    targetKey: "device",
    machineId: "mac",
    epochId: "epoch",
    rootPath: "/repo",
    updatedAt: "now",
  };
  target.dataset.projectsAction = JSON.stringify(action);
  const fire = (type: string, isTrusted = true) =>
    listeners.get(type)?.({
      type,
      isTrusted,
      target,
      eventPhase: Event.CAPTURING_PHASE,
    } as unknown as Event);
  fire("focusout");
  await expect(bridge.projects?.(action)).rejects.toThrow("拒绝访问");
  fire("input");
  fire("focusout", false);
  await expect(bridge.projects?.(action)).rejects.toThrow("拒绝访问");
  fire("focusout");
  await expect(bridge.projects?.({ ...action, projectInstructions: "篡改" })).rejects.toThrow(
    "拒绝访问",
  );
  fire("focusout");
  electron.ipcRenderer.invoke.mockResolvedValueOnce(undefined);
  await expect(bridge.projects?.(action)).resolves.toBeUndefined();
  await expect(bridge.projects?.(action)).rejects.toThrow("拒绝访问");
});

it("requires an actual user click for a service browser and external launch", async () => {
  vi.resetModules();
  await import("./preload.ts");
  const bridge: DesktopBridge = electron.contextBridge.exposeInMainWorld.mock.calls.at(-1)?.[1];
  const id = "test";
  await expect(
    bridge.devService?.({
      kind: "open",
      id,
      url: "http://localhost:7777",
      target: { targetKey: "k", sessionId: "s", scope: "w" },
    }),
  ).rejects.toThrow("拒绝访问");
  await expect(bridge.devService?.({ kind: "external", id })).rejects.toThrow("拒绝访问");
});
