// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { Onboarding } from "./onboarding.tsx";
import type { OnboardingProps } from "./onboarding-types.ts";

test("failed first prompt reopens the saved draft in its original session without sending", ({
  onTestFinished,
}) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  onTestFinished(() => {
    act(() => root.unmount());
    document.body.replaceChildren();
    vi.unstubAllGlobals();
  });
  const props: OnboardingProps = {
    status: null,
    busy: false,
    onConnect: vi.fn(),
    onAddProject: vi.fn(),
    onSelectProject: vi.fn(),
    onSend: vi.fn(),
    onRefresh: vi.fn(),
    view: {
      projects: [{ id: "p", name: "Project", path: "/repo" }],
      projectId: "p",
      connected: true,
      session: { title: "existing", cwd: "/repo" },
      rows: [],
      detail: "failed",
      pending: false,
      harnesses: [{ id: "codex", name: "Codex", models: [{ id: "small", name: "Small" }] }],
      failed: { created: true, prompt: "请修改", harnessId: "codex", model: "small" },
    },
  };
  act(() => root.render(createElement(Onboarding, props)));
  const input = document.querySelector("[data-lexical-editor]");
  expect(input?.textContent).toBe("请修改");
  expect(input?.getAttribute("contenteditable") !== "true").toBe(false);
  expect(
    document.querySelector('[role="radio"][value="small"]')?.getAttribute("aria-checked"),
  ).toBe("true");
  expect(document.querySelector('[role="radio"][value="small"]')?.hasAttribute("disabled")).toBe(
    true,
  );
  expect(props.onSend).not.toHaveBeenCalled();
  const find = (label: string) =>
    Array.from(document.querySelectorAll("button")).find((b) => b.textContent === label);
  act(() => find("重新加载")?.click());
  expect(props.onRefresh).toHaveBeenCalledOnce();
  expect(props.onSend).not.toHaveBeenCalled();
  expect(find("发送")?.disabled).toBe(true);
  act(() =>
    root.render(createElement(Onboarding, { ...props, view: { ...props.view, detail: "ready" } })),
  );
  act(() => find("发送")?.click());
  expect(props.onSend).toHaveBeenCalledWith({
    projectId: "p",
    harnessId: "codex",
    model: "small",
    prompt: "请修改",
  });
});

test("unknown messages need an explicit warning before editing and cannot be retried offline", ({
  onTestFinished,
}) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  onTestFinished(() => {
    act(() => root.unmount());
    document.body.replaceChildren();
    vi.unstubAllGlobals();
  });
  const props: OnboardingProps = {
    status: null,
    busy: false,
    onConnect: vi.fn(),
    onRefresh: vi.fn(),
    onSend: vi.fn(),
    onReturnToDraft: vi.fn(),
    onSelectProject: vi.fn(),
    onAddProject: vi.fn(),
    view: {
      projects: [{ id: "p", name: "Project", path: "/repo" }],
      projectId: "p",
      connected: true,
      rows: [],
      detail: "idle",
      pending: true,
      harnesses: [],
    },
  };
  const render = () => act(() => root.render(createElement(Onboarding, props)));
  const find = (label: string) =>
    Array.from(document.querySelectorAll("button")).find((b) => b.textContent === label);
  render();
  expect(find("退回编辑")).toBeUndefined();
  props.view = { ...props.view, returnableId: "a" };
  render();
  expect(find("退回编辑")).toBeDefined();
  act(() => find("退回编辑")?.click());
  expect(document.body.textContent).toContain("重复执行");
  expect(props.onReturnToDraft).not.toHaveBeenCalled();
  act(() => find("取消")?.click());
  expect(props.onReturnToDraft).not.toHaveBeenCalled();
  act(() => find("退回编辑")?.click());
  props.view = { ...props.view, returnableId: "b" };
  render();
  expect(find("确认退回")).toBeUndefined();
  act(() => find("退回编辑")?.click());
  act(() => find("确认退回")?.click());
  expect(props.onReturnToDraft).toHaveBeenCalledWith("p", "b");
  expect(props.onSend).not.toHaveBeenCalled();
  props.view = { ...props.view, returnableId: undefined, manualReturnId: "review" };
  render();
  expect(find("核对发送结果")).toBeUndefined();
  expect(document.body.textContent).toContain("请先手动核对");
  act(() => find("退回编辑")?.click());
  expect(props.onReturnToDraft).toHaveBeenCalledTimes(1);
  act(() => find("确认退回")?.click());
  expect(props.onReturnToDraft).toHaveBeenCalledWith("p", "review");
  expect(props.onSend).not.toHaveBeenCalled();
  props.view = { ...props.view, connected: false };
  render();
  expect(find("退回编辑")).toBeUndefined();
});

test("returning to edit accepts only an exact project and message target", async () => {
  const { parseIntent } = await import("./access.ts");
  const intent = { kind: "returnToDraft", projectId: "p", pendingId: "id" };
  expect(parseIntent(intent)).toEqual(intent);
  for (const change of [
    { projectId: "" },
    { pendingId: 42 },
    { prompt: "change" },
    { autoSend: true },
  ]) {
    expect(() => parseIntent({ ...intent, ...change })).toThrow();
  }
});
