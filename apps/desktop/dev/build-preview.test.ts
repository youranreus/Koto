import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildDesignSystemPreview } from "./build-preview.ts";

describe("buildDesignSystemPreview", () => {
  it("bundles Koto Design System into a self-contained offline single-file HTML", async () => {
    const dir = await mkdtemp(join(tmpdir(), "koto-preview-build-"));
    const outFile = join(dir, "koto-design-system.html");
    try {
      const result = await buildDesignSystemPreview({ outFile });
      expect(result.outFile).toBe(outFile);
      expect(result.bytes).toBeGreaterThan(10_000);

      const html = await readFile(outFile, "utf8");
      expect(html).toContain("<title>Koto Design System</title>");
      expect(html).toContain("<style>");
      expect(html).toContain("--koto-bg-canvas");
      expect(html).toContain("--koto-motion-normal");
      expect(html).toContain("<script");
      expect(html).not.toMatch(/<script[^>]+src=/i);
      expect(html).not.toMatch(/<link[^>]+rel=["']stylesheet["']/i);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 30_000);
});
