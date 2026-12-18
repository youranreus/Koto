import { describe, expect, it, vi } from "vitest";
import type { View } from "../access.ts";
import { computeMenuState, followDesktopRoute } from "./system-controller.ts";

function makeView(overrides: Partial<View> = {}): View {
  return {
    revision: 1,
    connected: true,
    detail: "ready",
    targetKey: "target-1",
    machineId: "m-local",
    projectId: "p-1",
    sessionId: "s-1",
    projects: [{ id: "p-1", name: "Koto", path: "/tmp/koto" }],
    harnesses: [],
    rows: [],
    machines: [
      { machineId: "m-local", name: "本机", local: true, connected: true },
      { machineId: "m-remote", name: "Mac Studio", local: false, connected: true },
    ],
    ...overrides,
  } as View;
}

describe("computeMenuState", () => {
  it("enables workbench and session commands when connected with an active session", () => {
    const state = computeMenuState({
      connected: true,
      hasTargetKey: true,
      hasWorkbenchTarget: true,
      hasTerminals: true,
      hasSettings: true,
      busy: false,
      modalOpen: false,
      nativePanelOpen: false,
      assistantName: "小琴",
    });
    expect(state).toEqual({
      kind: "menu",
      activeSession: true,
      modal: false,
      assistantName: "小琴",
      enabled: ["settings", "refresh", "newSession", "search", "info", "files", "diff", "terminal"],
    });
  });

  it("disables all commands when a modal or native OS panel is open", () => {
    const modalState = computeMenuState({
      connected: true,
      hasTargetKey: true,
      hasWorkbenchTarget: true,
      hasTerminals: true,
      hasSettings: true,
      busy: false,
      modalOpen: true,
      nativePanelOpen: false,
    });
    expect(modalState.modal).toBe(true);
    expect(modalState.enabled).toEqual([]);

    const panelState = computeMenuState({
      connected: true,
      hasTargetKey: true,
      hasWorkbenchTarget: true,
      hasTerminals: true,
      hasSettings: true,
      busy: false,
      modalOpen: false,
      nativePanelOpen: true,
    });
    expect(panelState.modal).toBe(true);
    expect(panelState.enabled).toEqual([]);
  });

  it("keeps settings enabled when disconnected but disables refresh and workbench commands even with an active session", () => {
    const state = computeMenuState({
      connected: false,
      hasTargetKey: true,
      hasWorkbenchTarget: true,
      hasTerminals: true,
      hasSettings: true,
      busy: false,
      modalOpen: false,
      nativePanelOpen: false,
    });
    expect(state).toEqual({
      kind: "menu",
      activeSession: true,
      modal: false,
      enabled: ["settings"],
    });
  });

  it("omits terminal when terminals capability is unavailable on an active session", () => {
    const state = computeMenuState({
      connected: true,
      hasTargetKey: true,
      hasWorkbenchTarget: true,
      hasTerminals: false,
      hasSettings: true,
      busy: false,
      modalOpen: false,
      nativePanelOpen: false,
    });
    expect(state.enabled).not.toContain("terminal");
    expect(state.enabled).toContain("files");
    expect(state.enabled).toContain("diff");
    expect(state.enabled).toContain("info");
  });

  it("enables assistant and kanban menu commands when paired even if coding session is offline", () => {
    const paired = computeMenuState({
      connected: false,
      hasTargetKey: true,
      hasWorkbenchTarget: false,
      hasTerminals: false,
      hasSettings: true,
      hasAssistant: true,
      busy: false,
      modalOpen: false,
      nativePanelOpen: false,
      assistantName: "小琴",
    });
    expect(paired.enabled).toContain("assistant");
    expect(paired.enabled).toContain("kanban");
    expect(paired.enabled).toContain("refresh");
    expect(paired.enabled).toContain("search");
    expect(paired.enabled).toContain("settings");
    expect(paired.assistantName).toBe("小琴");

    const busyPaired = computeMenuState({
      connected: true,
      hasTargetKey: true,
      hasWorkbenchTarget: true,
      hasTerminals: true,
      hasSettings: true,
      hasAssistant: true,
      busy: true,
      modalOpen: false,
      nativePanelOpen: false,
    });
    expect(busyPaired.enabled).toEqual([]);
  });
});

describe("followDesktopRoute", () => {
  it("rejects deep links while a modal, native panel, or busy operation is active", async () => {
    const run = vi.fn();
    const res = await followDesktopRoute(
      makeView(),
      { kind: "machine", machineId: "m-remote" },
      { blocked: true, run },
    );
    expect(res).toEqual({ ok: false, message: "请完成当前操作后再打开链接。" });
    expect(run).not.toHaveBeenCalled();
  });

  it("returns localized error when target machine is unknown", async () => {
    const run = vi.fn();
    const res = await followDesktopRoute(
      makeView(),
      { kind: "machine", machineId: "m-missing" },
      { blocked: false, run },
    );
    expect(res).toEqual({ ok: false, message: "设备尚未同步，请刷新后重试。" });
    expect(run).not.toHaveBeenCalled();
  });

  it("switches machine for a valid machine deep link", async () => {
    const run = vi.fn().mockResolvedValue(makeView({ machineId: "m-remote" }));
    const res = await followDesktopRoute(
      makeView(),
      { kind: "machine", machineId: "m-remote" },
      { blocked: false, run },
    );
    expect(res).toEqual({ ok: true });
    expect(run).toHaveBeenCalledWith({ kind: "switch", machineId: "m-remote" });
  });

  it("opens project and session for a session deep link and verifies target match", async () => {
    const run = vi
      .fn()
      .mockResolvedValue(makeView({ machineId: "m-remote", projectId: "p-2", sessionId: "s-9" }));
    const res = await followDesktopRoute(
      makeView(),
      { kind: "session", machineId: "m-remote", projectId: "p-2", sessionId: "s-9" },
      { blocked: false, run },
    );
    expect(res).toEqual({ ok: true });
    expect(run).toHaveBeenCalledWith({
      kind: "openProject",
      machineId: "m-remote",
      projectId: "p-2",
      sessionId: "s-9",
    });
  });

  it("reports session sync failure when returned view does not match requested session", async () => {
    const run = vi
      .fn()
      .mockResolvedValue(makeView({ machineId: "m-remote", projectId: "p-2", sessionId: "s-1" }));
    const res = await followDesktopRoute(
      makeView(),
      { kind: "session", machineId: "m-remote", projectId: "p-2", sessionId: "s-9" },
      { blocked: false, run },
    );
    expect(res).toEqual({ ok: false, message: "会话尚未同步，请刷新后重试。" });
  });

  it("is a no-op when already on the exact target session", async () => {
    const run = vi.fn();
    const res = await followDesktopRoute(
      makeView({ machineId: "m-local", projectId: "p-1", sessionId: "s-1" }),
      { kind: "session", machineId: "m-local", projectId: "p-1", sessionId: "s-1" },
      { blocked: false, run },
    );
    expect(res).toEqual({ ok: true });
    expect(run).not.toHaveBeenCalled();
  });
});
