import { parsePatchFiles } from "@pierre/diffs";
import { describe, expect, it } from "vitest";
import {
  createDiffWebAssets,
  DIFF_WEB_BUNDLE_VERSION,
  extractLineSelectionFromFileDiff,
  formatLineSelectionQuote,
} from "./index.ts";

const SAMPLE_PATCH = [
  "diff --git a/src/hello.ts b/src/hello.ts",
  "index 1111111..2222222 100644",
  "--- a/src/hello.ts",
  "+++ b/src/hello.ts",
  "@@ -1,3 +1,4 @@",
  " export function greet(name: string) {",
  '-  return "hi " + name;',
  "+  const normalized = name.trim();",
  '+  return "hello " + normalized;',
  " }",
  "",
].join("\n");

describe("@koto/diff-web", () => {
  it("produces deterministic offline asset bundle", () => {
    const first = createDiffWebAssets("console.log('koto');");
    const second = createDiffWebAssets("console.log('koto');");

    expect(first).toEqual(second);
    expect(first["index.html"]).toContain(DIFF_WEB_BUNDLE_VERSION);
    expect(first["index.html"]).toContain('<script src="./diff-web.js"></script>');
    expect(first["index.html"]).not.toMatch(/https?:\/\//);

    const manifest = JSON.parse(first["manifest.json"]) as {
      name: string;
      offline: boolean;
      renderer: string;
      assets: string[];
    };
    expect(manifest.name).toBe("@koto/diff-web");
    expect(manifest.offline).toBe(true);
    expect(manifest.renderer).toBe("@pierre/diffs");
    expect(manifest.assets).toEqual(["index.html", "diff-web.css", "diff-web.js"]);
  });

  it("extracts line selection snippet from @pierre/diffs FileDiffMetadata", () => {
    const parsed = parsePatchFiles(SAMPLE_PATCH);
    const fileDiff = parsed[0]?.files[0];
    expect(fileDiff).toBeDefined();
    if (!fileDiff) {
      throw new Error("Expected parsed FileDiffMetadata");
    }

    const additionSelection = extractLineSelectionFromFileDiff(
      fileDiff,
      { start: 3, end: 2, side: "additions" },
      "hash-123",
    );
    expect(additionSelection).toEqual({
      path: "src/hello.ts",
      startLine: 2,
      endLine: 3,
      side: "additions",
      snippet: '  const normalized = name.trim();\n  return "hello " + normalized;',
      diffHash: "hash-123",
    });

    if (!additionSelection) throw new Error("Expected added lines");
    const formatted = formatLineSelectionQuote(additionSelection);
    expect(formatted).toContain("`src/hello.ts:L2-L3`");
    expect(formatted).toContain("const normalized = name.trim();");

    const deletionSelection = extractLineSelectionFromFileDiff(fileDiff, {
      start: 2,
      end: 2,
      side: "deletions",
    });
    if (!deletionSelection) throw new Error("Expected removed lines");
    expect(deletionSelection.side).toBe("deletions");
    expect(deletionSelection.snippet).toBe('  return "hi " + name;');
    expect(formatLineSelectionQuote(deletionSelection)).toContain("`src/hello.ts:L2` (old)");
  });
});

it("quotes the original path and only consecutive visible lines of a single version", () => {
  const patch = [
    "diff --git a/old.ts b/new.ts",
    "similarity index 80%",
    "rename from old.ts",
    "rename to new.ts",
    "--- a/old.ts",
    "+++ b/new.ts",
    "@@ -5,1 +5,1 @@",
    "-old",
    "+new",
    "@@ -45,1 +45,1 @@",
    "-last",
    "+after",
    "",
  ].join("\n");
  const file = parsePatchFiles(patch)[0]?.files[0];
  if (!file) throw new Error("Expected parsed rename");
  expect(
    extractLineSelectionFromFileDiff(file, { start: 45, end: 45, side: "deletions" }, "v1"),
  ).toEqual({
    path: "old.ts",
    startLine: 45,
    endLine: 45,
    side: "deletions",
    snippet: "last",
    diffHash: "v1",
  });
  expect(extractLineSelectionFromFileDiff(file, { start: 5, end: 45 })).toBeNull();
  expect(
    extractLineSelectionFromFileDiff(file, {
      start: 5,
      end: 5,
      side: "deletions",
      endSide: "additions",
    }),
  ).toBeNull();
});
