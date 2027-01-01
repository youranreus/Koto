import { describe, expect, test } from "vitest";
import {
  type AssistantMessage,
  computeAssistantBubbleLayout,
  formatDayDivider,
  resolveAssistantWaitingState,
  shouldInsertTimeSeparator,
} from "./assistant-bubble.ts";

describe("assistant-bubble: 3-layer grouping, separators & waiting states (Appendix A)", () => {
  test("matches Appendix A bot-probe 6-bit grouping semantics", () => {
    const t0 = Date.UTC(2026, 11, 17, 1, 0, 0);
    const messages: AssistantMessage[] = [
      { id: "u1", role: "user", text: "今天潮位怎么看？", timestampMs: t0 },
      { id: "a1", role: "assistant", text: "我先帮你核对下潮汐表。", timestampMs: t0 + 5_000 },
      { id: "a2", role: "assistant", text: "今天下午 16:30 是满潮。", timestampMs: t0 + 10_000 },
      {
        id: "a3",
        role: "assistant",
        text: "",
        mediaOnly: true,
        imageCaption: "潮位实拍",
        timestampMs: t0 + 15_000,
      },
      { id: "a4", role: "assistant", text: "出门前记得看风向。", timestampMs: t0 + 20_000 },
    ];

    const layout = computeAssistantBubbleLayout(messages, { hasActiveWaitingBubble: true });

    // u1: standalone user bubble (no group-start extra margin on very first item)
    expect(layout[0]).toMatchObject({
      isContinuedFromPrev: false,
      isContinuedToNext: false,
      isGroupStart: false,
      isRunStart: true,
    });
    // a1: starts assistant group (+12px margin), connects forward to a2
    expect(layout[1]).toMatchObject({
      isContinuedFromPrev: false,
      isContinuedToNext: true,
      isGroupStart: true,
      isRunStart: true,
      extraTopMarginPx: 12,
    });
    // a2: connects from a1, does NOT connect to media-only a3
    expect(layout[2]).toMatchObject({
      isContinuedFromPrev: true,
      isContinuedToNext: false,
      isGroupStart: false,
    });
    // a3: mediaOnly never connects prose corners
    expect(layout[3]).toMatchObject({
      isContinuedFromPrev: false,
      isContinuedToNext: false,
    });
    // a4: last assistant prose bubble connects forward to active waiting bubble
    expect(layout[4]).toMatchObject({
      isContinuedFromPrev: false,
      isContinuedToNext: true,
    });
  });

  test("breaks bubble connection across time/day separators (900000ms & midnight)", () => {
    const base = new Date(2026, 11, 16, 23, 59, 59, 999).getTime();
    expect(shouldInsertTimeSeparator(undefined, base)).toBe(true);
    expect(shouldInsertTimeSeparator(base - 899_999, base)).toBe(false);
    expect(shouldInsertTimeSeparator(base - 900_000, base)).toBe(true);
    // Cross midnight by 1ms
    expect(shouldInsertTimeSeparator(base, base + 1)).toBe(true);

    const day1 = new Date(2026, 11, 16, 18, 0, 0).getTime();
    const day2 = new Date(2026, 11, 17, 9, 0, 0).getTime();
    const layout = computeAssistantBubbleLayout([
      { id: "a1", role: "assistant", text: "昨晚的记录", timestampMs: day1 },
      { id: "a2", role: "assistant", text: "早安，继续整理", timestampMs: day2 },
    ]);
    expect(layout[1]?.showSeparatorBefore).toBe(true);
    expect(layout[0]?.isContinuedToNext).toBe(false);
    expect(layout[1]?.isContinuedFromPrev).toBe(false);
  });

  test("formats relative day dividers for today, yesterday, same year, and cross year", () => {
    const now = new Date(2026, 11, 17, 10, 0, 0).getTime();
    expect(formatDayDivider(new Date(2026, 11, 17, 9, 30, 0).getTime(), now)).toBe("今天 09:30");
    expect(formatDayDivider(new Date(2026, 11, 16, 21, 5, 0).getTime(), now)).toBe("昨天 21:05");
    expect(formatDayDivider(new Date(2026, 10, 8, 14, 20, 0).getTime(), now)).toBe("11月8日 14:20");
    expect(formatDayDivider(new Date(2025, 11, 31, 23, 59, 0).getTime(), now)).toBe(
      "2025年12月31日 23:59",
    );
  });

  test("resolves waiting indicator states: none / working / typing", () => {
    expect(resolveAssistantWaitingState({ isRunning: false, phase: "idle" })).toBe("none");
    expect(resolveAssistantWaitingState({ isRunning: true, phase: "working" })).toBe("working");
    expect(resolveAssistantWaitingState({ isRunning: true, phase: "composing" })).toBe("typing");
    expect(resolveAssistantWaitingState({ isRunning: true, phase: "unknown" })).toBe("typing");
    expect(
      resolveAssistantWaitingState({ isRunning: true, phase: "working", usageHold: true }),
    ).toBe("none");
  });
});

test("媒体和表格打断相邻助理气泡的连续圆角", () => {
  for (const text of ["![图](a.png)", "![声音](b.mp3)", "|名称|\n|---|\n|航线|"]) {
    const rows = computeAssistantBubbleLayout(
      ["前文", text, "后文"].map((text, i) => ({
        id: String(i),
        role: "assistant",
        timestampMs: 1,
        text,
      })),
    );
    expect(rows[0]?.isContinuedToNext).toBe(false);
    expect(rows[2]?.isContinuedFromPrev).toBe(false);
  }
});
