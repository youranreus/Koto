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
  const input = document.querySelector("textarea");
  expect(input?.value).toBe("请修改");
  expect(input?.disabled).toBe(false);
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
