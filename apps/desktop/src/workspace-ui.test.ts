// @vitest-environment jsdom

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { DesktopBridge, Intent, View } from "./access.ts";
import { editDraft } from "./editor-fixture.ts";
import { Workspace } from "./workspace-ui.tsx";

it("binds each write to the visible machine, never shares same-named projects or late failures across switches", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const initial: View = {
    machineId: "A",
    targetKey: "A-view",
    mode: "remote",
    remote: true,
    hubStatus: "connected",
    machines: [
      { machineId: "A", name: "Studio", local: false, connected: true },
      { machineId: "B", name: "Mini", local: false, connected: false },
    ],
    revision: 2,
    connected: true,
    projectId: "p",
    projects: [{ id: "p", path: "/tmp/repo", name: "repo" }],
    session: { title: "任务", cwd: "/tmp/repo" },
    sessionId: "same",
    rows: [],
    harnesses: [],
    detail: "ready",
    pending: false,
  };
  const calls: Intent[] = [];
  let emit: (view: View) => void = () => {};
  const fail = Promise.withResolvers<View>();
  const bridge: DesktopBridge = {
    readStatus: vi.fn(),
    settings: vi.fn(async () => ({ update: { ok: true, message: "" } })),
    projects: vi.fn(async () => undefined),
    listen: (next) => {
      emit = next;
      return () => {};
    },
    local: async (intent) => {
      calls.push(intent);
      if (intent.kind === "draft") return fail.promise;
      if (intent.kind === "switch")
        return { ...initial, revision: 3, machineId: "B", targetKey: "B-view", connected: false };
      return initial;
    },
  };
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  try {
    await act(async () => root.render(createElement(Workspace, { bridge })));
    expect(bridge.readStatus).not.toHaveBeenCalled();
    expect(calls).toEqual([{ kind: "read" }]);
    const input = document.querySelector("[data-lexical-editor]");
    if (!input) throw Error("missing session editor");
    act(() => {
      editDraft(input, "A 的草稿");
    });
    expect(calls.at(-1)).toEqual({
      kind: "draft",
      prompt: "A 的草稿",
      projectId: "p",
      sessionId: "same",
      targetKey: "A-view",
    });
    await act(async () =>
      document.querySelector<HTMLButtonElement>('button[aria-label="设置"]')?.click(),
    );
    const hubTab = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(
      (tab) => tab.textContent === "Hub 与多机",
    );
    if (!hubTab) throw Error("missing Hub 与多机 tab");
    await act(async () => {
      hubTab.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
      hubTab.click();
    });
    await act(async () =>
      document.querySelector<HTMLButtonElement>("[role=radio][value=B]")?.click(),
    );
    expect(calls.at(-1)).toEqual({ kind: "switch", machineId: "B", targetKey: "A-view" });
    await act(async () => {
      emit({ ...initial, error: "上次错误" });
      fail.reject(Error("disconnected"));
    });
    expect(document.querySelector("[role=alert]")).toBeNull();
    expect(document.querySelector("[data-lexical-editor]")?.textContent).toBe("");
    expect(document.querySelector("[role=radio][value=B]")?.getAttribute("aria-checked")).toBe(
      "true",
    );
  } finally {
    act(() => root.unmount());
    document.body.replaceChildren();
    vi.unstubAllGlobals();
  }
});
