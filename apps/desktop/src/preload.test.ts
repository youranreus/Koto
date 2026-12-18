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
