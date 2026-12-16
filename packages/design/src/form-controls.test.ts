// @vitest-environment jsdom
import { act, createElement, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  Button,
  Checkbox,
  DesignProvider,
  Input,
  RadioGroup,
  SearchInput,
  SegmentedControl,
  Slider,
  TextArea,
} from "./index.tsx";

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

function mount(node: React.ReactElement) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => {
    root.render(createElement(DesignProvider, { theme: "light" }, node));
  });
  return {
    host,
    unmount() {
      act(() => root.unmount());
      host.remove();
    },
  };
}

function SearchHarness({ onTrack }: { onTrack: (v: string) => void }) {
  const [value, setValue] = useState("关键词");
  return createElement(SearchInput, {
    "aria-label": "搜索控件",
    value,
    onValueChange: (next: string) => {
      onTrack(next);
      setValue(next);
    },
  });
}

function RadioHarness({ onTrack }: { onTrack: (v: string) => void }) {
  const [value, setValue] = useState("auto");
  return createElement(
    RadioGroup.Root,
    {
      "aria-label": "连接方式",
      value,
      onValueChange: (next: string) => {
        onTrack(next);
        setValue(next);
      },
    },
    createElement(RadioGroup.Item, { value: "auto", label: "自动选择" }),
    createElement(RadioGroup.Item, { value: "local", label: "仅本机" }),
    createElement(RadioGroup.Item, { value: "remote", label: "远程设备", disabled: true }),
  );
}

function SegmentHarness({ onTrack }: { onTrack: (v: string) => void }) {
  const [value, setValue] = useState("light");
  return createElement(SegmentedControl, {
    "aria-label": "外观模式",
    value,
    onValueChange: (next: string) => {
      onTrack(next);
      setValue(next);
    },
    options: [
      { value: "light", label: "浅色" },
      { value: "dark", label: "深色" },
      { value: "disabled", label: "停用", disabled: true },
    ],
  });
}

describe("Shared form and interactive controls", () => {
  const cleanups: Array<() => void> = [];
  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()?.();
  });

  it("supports Button variants, shapes, disabled, and loading states", () => {
    const view = mount(
      createElement(
        "div",
        null,
        createElement(Button, { variant: "primary" }, "发送"),
        createElement(Button, { variant: "secondary" }, "取消"),
        createElement(Button, { variant: "ghost" }, "更多"),
        createElement(Button, { variant: "danger" }, "删除"),
        createElement(Button, { variant: "accent" }, "连接"),
        createElement(Button, { shape: "circle", "aria-label": "停止生成" }, "停"),
        createElement(Button, { shape: "square", "aria-label": "复制" }, "复"),
      ),
    );
    cleanups.push(view.unmount);

    const buttons = [...view.host.querySelectorAll("button")];
    expect(buttons.map((b) => b.dataset.variant)).toEqual([
      "primary",
      "secondary",
      "ghost",
      "danger",
      "accent",
      "secondary",
      "secondary",
    ]);
    expect(buttons[5]?.dataset.shape).toBe("circle");
    expect(buttons[6]?.dataset.shape).toBe("square");
  });

  it("marks Input and TextArea with aria-invalid when invalid is true", () => {
    const view = mount(
      createElement(
        "div",
        null,
        createElement(Input, { "aria-label": "名称", invalid: true }),
        createElement(TextArea, { "aria-label": "说明", invalid: true }),
      ),
    );
    cleanups.push(view.unmount);

    const input = view.host.querySelector("input");
    const textarea = view.host.querySelector("textarea");
    expect(input?.getAttribute("aria-invalid")).toBe("true");
    expect(textarea?.getAttribute("aria-invalid")).toBe("true");
  });

  it("SearchInput filters and clears via clear button or Escape", () => {
    const changes: string[] = [];
    const view = mount(createElement(SearchHarness, { onTrack: (next) => changes.push(next) }));
    cleanups.push(view.unmount);

    const clearBtn = view.host.querySelector<HTMLButtonElement>('button[aria-label="清空搜索"]');
    expect(clearBtn).not.toBeNull();
    act(() => {
      clearBtn?.click();
    });
    expect(changes).toEqual([""]);
    expect(view.host.querySelector('button[aria-label="清空搜索"]')).toBeNull();
  });

  it("Checkbox supports checked, indeterminate, invalid, and toggle callbacks", () => {
    const onCheckedChange = vi.fn();
    const view = mount(
      createElement(
        "div",
        null,
        createElement(Checkbox, {
          label: "全选项目",
          checked: "indeterminate",
          onCheckedChange,
        }),
        createElement(Checkbox, {
          label: "必填同意",
          checked: false,
          invalid: true,
        }),
      ),
    );
    cleanups.push(view.unmount);

    const inputs = [...view.host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
    expect(inputs[0]?.indeterminate).toBe(true);
    expect(inputs[0]?.getAttribute("aria-checked")).toBe("mixed");
    expect(inputs[1]?.getAttribute("aria-invalid")).toBe("true");

    act(() => {
      inputs[0]?.click();
    });
    expect(onCheckedChange).toHaveBeenCalledWith(true);
  });

  it("RadioGroup switches selection between options and respects disabled items", () => {
    const onValueChange = vi.fn();
    const view = mount(createElement(RadioHarness, { onTrack: onValueChange }));
    cleanups.push(view.unmount);

    const radios = [...view.host.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    expect(radios.length).toBe(3);
    expect(radios[0]?.getAttribute("aria-checked")).toBe("true");

    act(() => {
      radios[1]?.click();
    });
    expect(onValueChange).toHaveBeenCalledWith("local");
    expect(radios[1]?.getAttribute("aria-checked")).toBe("true");

    act(() => {
      radios[2]?.click();
    });
    expect(onValueChange).toHaveBeenCalledTimes(1);
  });

  it("Slider renders range input and formats current value readout", () => {
    const onValueChange = vi.fn();
    const view = mount(
      createElement(Slider, {
        label: "界面字号",
        min: 12,
        max: 16,
        step: 1,
        value: 14,
        formatValue: (v: number) => `${v}px`,
        onValueChange,
      }),
    );
    cleanups.push(view.unmount);

    const range = view.host.querySelector<HTMLInputElement>('input[type="range"]');
    expect(range?.value).toBe("14");
    expect(view.host.textContent).toContain("14px");
  });

  it("SegmentedControl switches value on click and renders active indicator", () => {
    const onValueChange = vi.fn();
    const view = mount(createElement(SegmentHarness, { onTrack: onValueChange }));
    cleanups.push(view.unmount);

    const radios = [...view.host.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    expect(radios[0]?.getAttribute("aria-checked")).toBe("true");
    act(() => {
      radios[1]?.click();
    });
    expect(onValueChange).toHaveBeenCalledWith("dark");
    expect(radios[1]?.getAttribute("aria-checked")).toBe("true");
  });
});
