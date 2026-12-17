import { describe, expect, it } from "vitest";
import { buildCrossPreviewHref, nextSettingsNavIndex } from "./settings-nav.ts";

describe("nextSettingsNavIndex (Appendix C settings-sidebar ue)", () => {
  it("matches Build 3.35.4 clamped ArrowDown / ArrowUp / Home / End / Enter table", () => {
    expect([0, 1, 2].map((i) => nextSettingsNavIndex(i, 3, "ArrowDown"))).toEqual([1, 2, 2]);
    expect([0, 1, 2].map((i) => nextSettingsNavIndex(i, 3, "ArrowUp"))).toEqual([0, 0, 1]);
    expect([0, 1, 2].map((i) => nextSettingsNavIndex(i, 3, "Home"))).toEqual([0, 0, 0]);
    expect([0, 1, 2].map((i) => nextSettingsNavIndex(i, 3, "End"))).toEqual([2, 2, 2]);
    expect([0, 1, 2].map((i) => nextSettingsNavIndex(i, 3, "Enter"))).toEqual([null, null, null]);
  });

  it("returns null for empty lists or unrelated keys", () => {
    expect(nextSettingsNavIndex(0, 0, "ArrowDown")).toBeNull();
    expect(nextSettingsNavIndex(1, 3, "Tab")).toBeNull();
  });
});

describe("buildCrossPreviewHref", () => {
  it("builds HTTP preview links carrying theme and typography params", () => {
    expect(
      buildCrossPreviewHref("design-system", "http:", {
        theme: "dark",
        uiSize: 16,
        msgSize: 18,
        codeSize: 14,
      }),
    ).toBe("/design-system?theme=dark&uiSize=16&msgSize=18&codeSize=14");

    expect(
      buildCrossPreviewHref("design", "https:", {
        theme: "light",
        uiSize: 13,
        msgSize: 15,
      }),
    ).toBe("/design?theme=light&uiSize=13&msgSize=15");
  });

  it("builds standalone file:// sibling HTML links carrying query params", () => {
    expect(
      buildCrossPreviewHref("design-system", "file:", {
        theme: "dark",
        uiSize: 14,
        msgSize: 18,
      }),
    ).toBe("./koto-design-system.html?theme=dark&uiSize=14&msgSize=18");

    expect(
      buildCrossPreviewHref("design", "file:", {
        theme: "light",
        uiSize: 13,
        msgSize: 15,
      }),
    ).toBe("./koto-design.html?theme=light&uiSize=13&msgSize=15");
  });
});
