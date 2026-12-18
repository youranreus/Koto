import { describe, expect, it } from "vitest";
import { nextSettingsNavIndex } from "./settings-nav.ts";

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
