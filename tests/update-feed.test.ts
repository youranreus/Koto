import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { assetUrl, parseFeed } from "../apps/desktop/src/update-feed.ts";
import { prepareFeed } from "../deploy/scripts/publish-desktop.ts";

test("a draft extends public history without changing the live snapshot", () => {
  const snapshot = "apps/website/public/updates/latest.json";
  const original = readFileSync(snapshot, "utf8");
  const current = parseFeed(JSON.parse(original));
  const dir = mkdtempSync(join(tmpdir(), "koto-release-"));
  try {
    const version = "999999999.0.0";
    const path = prepareFeed(dir, version, "## 测试", 9876, "1".repeat(64));
    const draft = parseFeed(JSON.parse(readFileSync(path, "utf8")));
    expect(draft.history.map((n) => n.version)).toEqual([
      current.version,
      ...current.history.map((n) => n.version),
    ]);
    expect(draft.urls).toEqual([assetUrl(version, "arm64")]);
    expect(draft.size).toBe(9876);
    expect(readFileSync(snapshot, "utf8")).toBe(original);
    expect(() => prepareFeed(dir, current.version, "重复", 1, "0".repeat(64))).toThrow();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
