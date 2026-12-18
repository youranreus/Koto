import { describe, expect, it } from "vitest";
import { buildCrossPreviewHref } from "../src/design/preview-links.ts";

describe("buildCrossPreviewHref", () => {
  it("builds HTTP preview links carrying theme and typography params", () => {
    expect(
      buildCrossPreviewHref(
        "design-system",
        { theme: "dark", uiSize: 16, msgSize: 18, codeSize: 14 },
        "http:",
      ),
    ).toBe("/design-system?theme=dark&uiSize=16&msgSize=18&codeSize=14");

    expect(
      buildCrossPreviewHref("design", { theme: "light", uiSize: 13, msgSize: 15 }, "https:"),
    ).toBe("/design?theme=light&uiSize=13&msgSize=15");
  });

  it("builds standalone file:// sibling HTML links carrying query params", () => {
    expect(
      buildCrossPreviewHref("design-system", { theme: "dark", uiSize: 14, msgSize: 18 }, "file:"),
    ).toBe("./koto-design-system.html?theme=dark&uiSize=14&msgSize=18");

    expect(
      buildCrossPreviewHref("design", { theme: "light", uiSize: 13, msgSize: 15 }, "file:"),
    ).toBe("./koto-design.html?theme=light&uiSize=13&msgSize=15");
  });
});
