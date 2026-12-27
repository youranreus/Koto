// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { CascadingModelPicker } from "./composer-panel.tsx";

test("快速模式按模型能力显示，选中后收起菜单并保留思考深度", ({ onTestFinished }) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("requestAnimationFrame", () => 0);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  onTestFinished(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });
  const onChangeFastMode = vi.fn();
  const onChangeEffort = vi.fn();
  const render = (fastMode?: boolean) =>
    act(() => {
      root.render(
        createElement(CascadingModelPicker, {
          sessionKind: "coding",
          model: "sample",
          effort: "high",
          levels: [{ value: "high", label: "High" }],
          onChangeModel: vi.fn(),
          onChangeEffort,
          onChangeFastMode,
          ...(fastMode !== undefined ? { fastMode } : {}),
        }),
      );
    });
  const click = (selector: string) =>
    act(() => {
      const button = host.querySelector<HTMLButtonElement>(selector);
      if (!button) throw Error(selector);
      button.click();
    });
  const trigger = "[data-model-picker-trigger]";
  const first = ".rootPanel > .cascadeRowAnchor:first-child > button";
  render();
  click(trigger);
  expect(host.querySelector(first)?.textContent).toContain("思考深度");
  render(false);
  expect(host.querySelector(`${first} .cascadeRowLabel svg`)).toBeNull();
  expect(host.querySelector(first)?.textContent).toContain("快速模式关闭");
  click(first);
  expect(host.querySelector('[aria-checked="true"]')?.textContent).toBe("关闭");
  click('[data-cascade-submenu="fast"] button:last-child');
  expect(onChangeFastMode).toHaveBeenCalledWith(true);
  expect(host.querySelector(".rootPanel")).toBeNull();
  render(true);
  expect(
    host.querySelector('.modelTriggerMeta + svg[data-variant="fill"]')?.getAttribute("width"),
  ).toBe("var(--koto-icon-size-base)");
  expect(host.querySelector(trigger)?.getAttribute("aria-label")).toContain("快速模式已开启");
  expect(host.querySelector(trigger)?.textContent).toContain("High");
  click(trigger);
  click(first);
  expect(host.querySelector('[aria-checked="true"]')?.textContent).toBe("开启");
  click('[data-cascade-submenu="fast"] button:first-child');
  expect(onChangeFastMode).toHaveBeenLastCalledWith(false);
  expect(onChangeEffort).not.toHaveBeenCalled();
});
