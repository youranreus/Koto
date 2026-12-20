import { describe, expect, test } from "vitest";
import {
  computeAssistantBubbleWidth,
  computeOrderedListExtraCh,
  getLineNumberDigits,
  getLongMessageMetrics,
  parseInlineMentions,
  serializeTableToHtml,
  serializeTableToMarkdown,
  serializeTableToTsv,
  splitStreamingCode,
  tokenizeCodeLine,
} from "./rich-content-utils.ts";

describe("rich-content-utils: streaming code, tables, long messages & bubble widths (Appendices B & C)", () => {
  test("matches Appendix C measurements.txt streaming code tail splits exactly", () => {
    expect(splitStreamingCode("", true)).toEqual({ lines: 1, prefix: "", tail: "" });
    expect(splitStreamingCode("", false)).toEqual({ lines: 1, prefix: "", tail: "" });
    expect(splitStreamingCode("abc", true)).toEqual({ lines: 1, prefix: "", tail: "abc" });
    expect(splitStreamingCode("abc", false)).toEqual({ lines: 1, prefix: "abc", tail: "" });
    expect(splitStreamingCode("abc\n", true)).toEqual({ lines: 1, prefix: "abc\n", tail: "" });
    expect(splitStreamingCode("甲\n乙", true)).toEqual({ lines: 2, prefix: "甲\n", tail: "乙" });
    expect(splitStreamingCode("甲\n乙", false)).toEqual({ lines: 2, prefix: "甲\n乙", tail: "" });
    expect(splitStreamingCode("x\n\ny", true)).toEqual({ lines: 3, prefix: "x\n\n", tail: "y" });
    expect(splitStreamingCode("😺\nz", true)).toEqual({ lines: 2, prefix: "😺\n", tail: "z" });

    expect(getLineNumberDigits(1, 5)).toBe(2);
    expect(getLineNumberDigits(1, 99)).toBe(2);
    expect(getLineNumberDigits(1, 100)).toBe(3);
  });

  test("serializes table to TSV, HTML, and Markdown faithfully", () => {
    const table = {
      headers: ["港口", "满潮", "潮高(m)"],
      rows: [
        ["东澳", "16:30", "2.4"],
        ["桂山", "16:48", "2.1"],
      ],
    };
    expect(serializeTableToTsv(table)).toBe(
      "港口\t满潮\t潮高(m)\n东澳\t16:30\t2.4\n桂山\t16:48\t2.1",
    );
    expect(serializeTableToHtml(table)).toContain("<table><thead><tr><th>港口</th>");
    expect(serializeTableToHtml(table)).toContain("<td>16:30</td>");
    expect(serializeTableToMarkdown(table)).toBe(
      "| 港口 | 满潮 | 潮高(m) |\n| --- | --- | --- |\n| 东澳 | 16:30 | 2.4 |\n| 桂山 | 16:48 | 2.1 |",
    );
  });

  test("matches Appendix B wide-table container/bubble/visible width table & ordered list ch gutter", () => {
    const containers = [360, 500, 699, 700, 764, 1184];
    expect(containers.map((w) => computeAssistantBubbleWidth(w).bubbleWidth)).toEqual([
      278, 400, 559, 560, 560, 560,
    ]);
    expect(containers.map((w) => computeAssistantBubbleWidth(w).visibleContentWidth)).toEqual([
      254, 376, 535, 536, 536, 536,
    ]);

    // Appendix B ordered list starting at 98 ending at 99/100/999/1000 -> 0/1/1/2 ch
    expect([99, 100, 999, 1000].map((end) => computeOrderedListExtraCh(98, end - 98 + 1))).toEqual([
      0, 1, 1, 2,
    ]);

    // Long message collapse metrics for 24px line-height
    expect(getLongMessageMetrics(24)).toEqual({
      probeHeightPx: 328,
      clampedHeightPx: 300,
      fadeHeightPx: 37,
    });
  });

  test("decodes a single attachment ID and escaped iOS label without interpreting arbitrary URLs", () => {
    expect(
      parseInlineMentions(String.raw`[照\[片\]\\1.png](koto-attachment://file/A%2Db_9)`),
    ).toEqual([{ kind: "attachment", id: "A-b_9", label: "照[片]\\1.png" }]);
    for (const value of ["bad%ZZ", "one%2Ftwo", "%252F", "id?a", "id#hash"]) {
      const text = `[x](koto-attachment://file/${value})`;
      expect(parseInlineMentions(text)).toEqual([{ kind: "text", text: "x" }]);
    }
  });
  test("parses inline file & skill mentions and highlights syntax tokens cleanly", () => {
    const segs = parseInlineMentions("[skill:潮汐核对] 请检查 @src/chart.ts:18", [
      "src/scale.ts:4",
    ]);
    expect(segs.filter((s) => s.kind !== "text")).toEqual([
      { kind: "file", path: "src/scale.ts", line: 4, label: "src/scale.ts:4" },
      { kind: "skill", name: "潮汐核对", label: "潮汐核对" },
      { kind: "file", path: "src/chart.ts", line: 18, label: "src/chart.ts:18" },
    ]);

    const htmlTokens = tokenizeCodeLine('<html lang="zh-CN">', "html");
    expect(htmlTokens.some((t) => t.kind === "tag" && t.text === "<html")).toBe(true);
    expect(htmlTokens.some((t) => t.kind === "attr" && t.text === "lang")).toBe(true);
    expect(htmlTokens.some((t) => t.kind === "string" && t.text === '"zh-CN"')).toBe(true);

    const tsTokens = tokenizeCodeLine("export function buildTide(x: number) {", "ts");
    expect(tsTokens.some((t) => t.kind === "keyword" && t.text === "export")).toBe(true);
    expect(tsTokens.some((t) => t.kind === "function" && t.text === "buildTide")).toBe(true);
  });
});
