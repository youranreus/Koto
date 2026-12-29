import { describe, expect, test } from "vitest";
import {
  classifyComposerKey,
  composerUsage,
  computeContextUsage,
  evaluateComposerCompact,
  formatCompactTokens,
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
      hasContent: true,
    };
    expect(classifyComposerKey({ ...base, sendShortcut: "enter", isRunning: false })).toBe(
      "submit",
    );
    expect(
      classifyComposerKey({ ...base, sendShortcut: "enter", isRunning: false, shiftKey: true }),
    ).toBe("newline");
    expect(classifyComposerKey({ ...base, sendShortcut: "enter", isRunning: true })).toBe("steer");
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
    ).toBe("steer");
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

describe("composer-logic: context usage calculation & compact formatting", () => {
  test("computes percent, threshold tones, and hides ring without capacity", () => {
    expect(computeContextUsage({ reportedTotal: 58427, capacity: 256000 })).toEqual({
      showRing: true,
      totalTokens: 58427,
      capacityTokens: 256000,
      percent: 23,
      tone: "neutral",
    });

    expect(computeContextUsage({ reportedTotal: 217600, capacity: 256000 })).toMatchObject({
      showRing: true,
      percent: 85,
      tone: "attention",
    });

    expect(computeContextUsage({ reportedTotal: 243200, capacity: 256000 })).toMatchObject({
      showRing: true,
      percent: 95,
      tone: "danger",
    });

    expect(computeContextUsage({ reportedTotal: 12000, capacity: undefined }).showRing).toBe(false);
  });

  test("formats compact K/M token counts cleanly", () => {
    expect(formatCompactTokens(0)).toBe("0");
    expect(formatCompactTokens(850)).toBe("850");
    expect(formatCompactTokens(1_000)).toBe("1K");
    expect(formatCompactTokens(140_327)).toBe("140.3K");
    expect(formatCompactTokens(200_000)).toBe("200K");
    expect(formatCompactTokens(279_497)).toBe("279.5K");
    expect(formatCompactTokens(999_950)).toBe("1M");
    expect(formatCompactTokens(1_048_576)).toBe("1M");
    expect(formatCompactTokens(1_250_000)).toBe("1.3M");
  });
});

test("usage details preserve scope and count cache reads once", () => {
  const sample = {
    inputTokens: 211629,
    cachedInputTokens: 2050468,
    outputTokens: 7425,
    totalTokens: 2269522,
    contextTokens: 199366,
  };
  const legacy = composerUsage(sample, "antigravity");
  expect(legacy.turnTokens).toBe(2269522);
  expect(legacy.cumulativeTokens).toBeUndefined();
  expect(legacy.details?.inputTokens).toBe(2262097);
  const normalized = { ...sample, inputTokens: 2262097, sessionTokens: 3000000 };
  for (const id of ["antigravity", "claude", "cursor"]) {
    expect(composerUsage({ ...normalized, scope: "turn" }, id)).toMatchObject({
      turnTokens: 2269522,
      cumulativeTokens: 3000000,
      details: { scope: "turn", inputTokens: 2262097 },
    });
  }
  expect(composerUsage({ ...sample, scope: "session", turnTokens: 123 }, "codex")).toMatchObject({
    cumulativeTokens: 2269522,
    turnTokens: 123,
    details: { scope: "session" },
  });
  const snapshot = composerUsage({ ...sample, scope: "context" }, "antigravity");
  expect(snapshot.details).toBeUndefined();
  expect(snapshot.turnTokens).toBeUndefined();
  expect(snapshot.cumulativeTokens).toBeUndefined();
});
