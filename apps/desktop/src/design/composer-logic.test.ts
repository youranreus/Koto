import { describe, expect, test } from "vitest";
import {
  classifyComposerKey,
  computeContextUsage,
  evaluateComposerCompact,
} from "./composer-logic.ts";

describe("composer-logic: auto-expand shape boundaries (Appendix A)", () => {
  test("checks component width 0 / 499 / 500 / 501 threshold strictly (0 < w < 500)", () => {
    const base = {
      text: "短句",
      attachmentCount: 0,
      hasCodeBlock: false,
      wasExpanded: false,
      contentHeightPx: 24,
      singleLineHeightPx: 24,
      scrollWidthPx: 200,
      clientWidthPx: 200,
    };
    // 0 is skipped (does not force narrow)
    expect(evaluateComposerCompact({ ...base, componentWidthPx: 0 })).toBe(true);
    // 499 is strictly < 500 -> narrow -> expanded (compact = false)
    expect(evaluateComposerCompact({ ...base, componentWidthPx: 499 })).toBe(false);
    // 500 and 501 -> wide -> stays compact
    expect(evaluateComposerCompact({ ...base, componentWidthPx: 500 })).toBe(true);
    expect(evaluateComposerCompact({ ...base, componentWidthPx: 501 })).toBe(true);
  });

  test("checks single-line height 24/25px, horizontal overflow, hard newline, code block, and attachments", () => {
    const base = {
      componentWidthPx: 600,
      text: "hello",
      attachmentCount: 0,
      hasCodeBlock: false,
      wasExpanded: false,
      singleLineHeightPx: 24,
      scrollWidthPx: 200,
      clientWidthPx: 200,
    };
    expect(evaluateComposerCompact({ ...base, contentHeightPx: 24 })).toBe(true);
    expect(evaluateComposerCompact({ ...base, contentHeightPx: 25 })).toBe(false);
    expect(evaluateComposerCompact({ ...base, contentHeightPx: 24, scrollWidthPx: 201 })).toBe(
      false,
    );
    expect(evaluateComposerCompact({ ...base, contentHeightPx: 24, text: "第一行\n第二行" })).toBe(
      false,
    );
    expect(evaluateComposerCompact({ ...base, contentHeightPx: 24, hasCodeBlock: true })).toBe(
      false,
    );
    expect(evaluateComposerCompact({ ...base, contentHeightPx: 24, attachmentCount: 1 })).toBe(
      false,
    );
  });

  test("stays expanded when shortened to a single short word, collapses only when completely cleared", () => {
    const expanded = {
      componentWidthPx: 600,
      attachmentCount: 0,
      hasCodeBlock: false,
      wasExpanded: true,
      contentHeightPx: 20,
      singleLineHeightPx: 24,
      scrollWidthPx: 100,
      clientWidthPx: 400,
    };
    // Shortened back to 1 character -> remains expanded
    expect(evaluateComposerCompact({ ...expanded, text: "好" })).toBe(false);
    // Single whitespace / empty -> returns to compact!
    expect(evaluateComposerCompact({ ...expanded, text: "   " })).toBe(true);
    expect(evaluateComposerCompact({ ...expanded, text: "" })).toBe(true);
  });
});

describe("composer-logic: IME guard and send shortcut classifier", () => {
  test("never submits during IME composition or keyCode 229", () => {
    expect(
      classifyComposerKey({
        key: "Enter",
        isComposing: true,
        keyCode: 13,
        shiftKey: false,
        modKey: false,
        altKey: false,
        sendShortcut: "enter",
        isRunning: false,
        canSteer: true,
        hasContent: true,
      }),
    ).toBe("ime");

    expect(
      classifyComposerKey({
        key: "Enter",
        isComposing: false,
        keyCode: 229,
        shiftKey: false,
        modKey: false,
        altKey: false,
        sendShortcut: "enter",
        isRunning: false,
        canSteer: true,
        hasContent: true,
      }),
    ).toBe("ime");
  });

  test("maps Enter vs Mod+Enter modes across idle and running states", () => {
    const base = {
      key: "Enter",
      isComposing: false,
      keyCode: 13,
      shiftKey: false,
      modKey: false,
      altKey: false,
      canSteer: true,
      hasContent: true,
    };
    expect(classifyComposerKey({ ...base, sendShortcut: "enter", isRunning: false })).toBe(
      "submit",
    );
    expect(
      classifyComposerKey({ ...base, sendShortcut: "enter", isRunning: false, shiftKey: true }),
    ).toBe("newline");
    expect(classifyComposerKey({ ...base, sendShortcut: "enter", isRunning: true })).toBe("queue");
    expect(
      classifyComposerKey({ ...base, sendShortcut: "enter", isRunning: true, modKey: true }),
    ).toBe("steer");

    // Mod+Enter mode
    expect(classifyComposerKey({ ...base, sendShortcut: "mod-enter", isRunning: false })).toBe(
      "newline",
    );
    expect(
      classifyComposerKey({ ...base, sendShortcut: "mod-enter", isRunning: false, modKey: true }),
    ).toBe("submit");
    expect(
      classifyComposerKey({ ...base, sendShortcut: "mod-enter", isRunning: true, modKey: true }),
    ).toBe("queue");
    expect(
      classifyComposerKey({
        ...base,
        sendShortcut: "mod-enter",
        isRunning: true,
        modKey: true,
        altKey: true,
      }),
    ).toBe("steer");
  });
});

describe("composer-logic: context usage calculation (Appendix A fsr)", () => {
  test("matches Appendix A verified numbers (58427 categories, 256000 capacity, 58000/65000/50000)", () => {
    const cats = [
      { id: "system", label: "系统指令", tokens: 12000 },
      { id: "history", label: "对话历史", tokens: 34427 },
      { id: "tools", label: "工具输出", tokens: 12000 },
      { id: "empty", label: "空分类", tokens: 0 },
    ];
    const r1 = computeContextUsage({ reportedTotal: 58000, capacity: 256000, categories: cats });
    expect(r1).toMatchObject({ showRing: true, totalTokens: 58427, percent: 23 });
    expect(r1.categories.find((c) => c.id === "uncategorized")).toBeUndefined();

    const r2 = computeContextUsage({ reportedTotal: 65000, capacity: 256000, categories: cats });
    expect(r2).toMatchObject({ showRing: true, totalTokens: 65000, percent: 25 });
    expect(r2.categories.find((c) => c.id === "uncategorized")?.tokens).toBe(6573);

    const r3 = computeContextUsage({ reportedTotal: 50000, capacity: 256000, categories: cats });
    expect(r3).toMatchObject({ showRing: true, totalTokens: 58427, percent: 23 });

    // Missing reliable capacity hides ring
    const unavailable = computeContextUsage({
      reportedTotal: 12000,
      capacity: undefined,
      categories: [],
    });
    expect(unavailable.showRing).toBe(false);
  });
});
