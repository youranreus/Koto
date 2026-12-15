// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { View } from "./access.ts";
import { Devices } from "./devices.tsx";

const view: View = {
  targetKey: "target-A",
  mode: "remote",
  revision: 1,
  connected: false,
  projects: [],
  harnesses: [],
  rows: [],
  detail: "idle",
  pending: false,
  hubStatus: "unpaired",
};
let root: ReturnType<typeof createRoot>;
const onIntent = vi.fn();
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  onIntent.mockClear();
});
afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});
function render(overrides: Partial<View> = {}) {
  act(() =>
    root.render(createElement(Devices, { view: { ...view, ...overrides }, busy: false, onIntent })),
  );
}
function click(label: string) {
  const button = Array.from(document.querySelectorAll("button")).find(
    (item) => item.textContent?.trim() === label,
  );
  if (!button) throw Error(`missing ${label}`);
  act(() => button.click());
}
it("uses an explicit pairing action with no renderer-supplied URL or credentials", () => {
  render({ takeoverAvailable: true });
  expect(document.body.textContent).not.toContain("接管");
  expect(onIntent).not.toHaveBeenCalled();
  click("粘贴配对链接");
  expect(onIntent).toHaveBeenCalledWith({ kind: "pair" });
  render({ hubStatus: "reconnect" });
  expect(document.body.textContent).toContain("重新配对");
  click("重新配对");
  expect(onIntent).toHaveBeenCalledTimes(2);
});
it("only sends mode and takeover actions by choice, without exposing online buttons for local services in remote mode", () => {
  render({ mode: "cli", hubStatus: "offline", takeoverAvailable: true });
  expect(onIntent).not.toHaveBeenCalled();
  click("接管服务");
  expect(onIntent).toHaveBeenLastCalledWith({ kind: "takeover" });
  click("重连 Hub");
  expect(onIntent).toHaveBeenLastCalledWith({ kind: "reconnectHub" });
  click("仅远程");
  expect(onIntent).toHaveBeenLastCalledWith({ kind: "mode", mode: "remote" });
});
it("allows reading cached offline devices while keeping the selected machine explicit", () => {
  render({
    hubStatus: "offline",
    mode: "embedded",
    machineId: "local",
    machines: [
      { machineId: "local", name: "Mac", local: true, connected: true },
      { machineId: "other", name: "Studio", local: false, connected: false },
    ],
  });
  expect(document.querySelector("[role=radio][value=local]")?.getAttribute("aria-checked")).toBe(
    "true",
  );
  click("Studio · 离线");
  expect(onIntent).toHaveBeenCalledWith({ kind: "switch", machineId: "other" });
});

it("disambiguates devices with identical names and avoids claiming an unopened route is offline", () => {
  render({
    hubStatus: "connected",
    machineId: "a",
    machines: [
      { machineId: "a", name: "Studio", local: false, connected: true },
      { machineId: "b", name: "Studio", local: false, connected: false },
    ],
  });
  click("Studio（b） · 未连接");
  expect(onIntent).toHaveBeenCalledWith({ kind: "switch", machineId: "b" });
});
