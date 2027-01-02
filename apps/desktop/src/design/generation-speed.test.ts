// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, type TestContext, vi } from "vitest";
import { ComposerPanel, type ComposerPanelProps } from "./composer-panel.tsx";

const speed = {
  turnId: "turn-1",
  tps: 128.02,
  ttftMs: 1240,
  generationMs: 12600,
  outputTokens: 1613,
  estimated: true,
};

function composer({ onTestFinished }: TestContext) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  onTestFinished(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });
  const render = (
    usage: ComposerPanelProps["usage"],
    sessionKind: ComposerPanelProps["sessionKind"] = "coding",
  ) =>
    act(() => {
      root.render(
        createElement(ComposerPanel, {
          sessionId: "session",
          sessionKind,
          assistantName: "助理",
          device: "本机",
          draft: "",
          selectionStart: 0,
          selectionEnd: 0,
          attachments: [],
          references: [],
          expanded: false,
          model: "sample",
          effort: "high",
          usage,
          isRunning: false,
          disabled: false,
          sendShortcut: "enter",
          pendingApproval: null,
          queuedApprovalsBehind: 0,
          draftRef: { current: null },
          onChangeDraft: vi.fn(),
          onChangeSelection: vi.fn(),
          onChangeExpanded: vi.fn(),
          onAddAttachment: vi.fn(),
          onRemoveAttachment: vi.fn(),
          onAddReference: vi.fn(),
          onRemoveReference: vi.fn(),
          onChangeModel: vi.fn(),
          onChangeEffort: vi.fn(),
          onSend: vi.fn(),
          onSteer: vi.fn(),
          onStop: vi.fn(),
          onRespondApproval: vi.fn(),
        }),
      );
    });
  const click = (label: string) => {
    const button = Array.from(host.querySelectorAll("button")).find(
      (element) => element.textContent === label || element.getAttribute("aria-label") === label,
    );
    if (!button) throw Error("找不到按钮 " + label);
    act(() => button.click());
  };
  return { render, click, host };
}

test("生成速度与上下文用量各自打开独立浮窗", (context) => {
  const { render, click } = composer(context);
  render({ reportedTotal: 1800, capacity: 10000, generationSpeed: speed });
  click("128 TPS");
  const stats = document.querySelector('[role="dialog"]')?.textContent;
  expect(stats).toContain("生成速度128 TPS");
  expect(stats).toContain("首次输出1.24 秒");
  expect(stats).toContain("生成耗时12.60 秒");
  expect(stats).toContain("输出 Token1,613");
  expect(stats).toContain("根据流式输出估算");
  expect(stats).not.toContain("上下文占用");
  click("128 TPS");
  click("上下文用量 18%");
  const usage = document.querySelector('[role="dialog"]')?.textContent;
  expect(usage).toContain("上下文占用");
  expect(usage).not.toMatch(/TPS|首次输出/);
});

test("浮窗同步实时速率，省略未知的首次输出时间和原生计数的估算说明", (context) => {
  const { render, click } = composer(context);
  render({ generationSpeed: speed });
  click("128 TPS");
  render({
    generationSpeed: {
      turnId: speed.turnId,
      tps: 91.9,
      generationMs: 18_000,
      outputTokens: 1654,
      estimated: false,
    },
  });
  const stats = document.querySelector('[role="dialog"]')?.textContent;
  expect(stats).toContain("生成速度92 TPS");
  expect(stats).not.toMatch(/首次输出|估算/);
});

test("新一轮无数据时关闭统计并保留圆环，助理会话不显示速度", (context) => {
  const { render, click, host } = composer(context);
  const usage = { reportedTotal: 1800, capacity: 10000 };
  render({ ...usage, generationSpeed: speed });
  click("128 TPS");
  render(usage);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(host.textContent).not.toContain("TPS");
  expect(host.querySelector('[aria-label="上下文用量 18%"]')).not.toBeNull();
  render({ ...usage, generationSpeed: speed }, "assistant");
  expect(host.textContent).not.toContain("TPS");
});

test("速率取整为零时隐藏入口并关闭浮窗", (context) => {
  const { render, click, host } = composer(context);
  render({ generationSpeed: { ...speed, tps: 0.5 } });
  click("1 TPS");
  render({ generationSpeed: { ...speed, tps: 0.49 } });
  expect(host.textContent).not.toContain("TPS");
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});
