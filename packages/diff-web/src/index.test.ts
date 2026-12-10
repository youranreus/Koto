import { describe, expect, it } from "vitest";
import { createDiffWebAssets, DIFF_WEB_BUNDLE_VERSION } from "./index.ts";

describe("@koto/diff-web", () => {
  it("produces deterministic offline bundle assets", () => {
    const first = createDiffWebAssets();
    const second = createDiffWebAssets();

    expect(first).toEqual(second);
    expect(first["index.html"]).toContain(DIFF_WEB_BUNDLE_VERSION);
    expect(JSON.parse(first["manifest.json"])).toMatchObject({
      name: "@koto/diff-web",
      offline: true,
      entry: "index.html",
    });
  });
});
