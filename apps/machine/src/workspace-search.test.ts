import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MAX_TEXT_FRAME_BYTES } from "@koto/transport";
import { expect, test } from "vitest";
import { WorkspaceSearches } from "./workspace-search.ts";

test("large escaped search excerpts yield a usable partial result instead of an oversized frame", async () => {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "koto-excerpts-")));
  try {
    writeFileSync(
      join(cwd, "sample.txt"),
      `needle${String.fromCharCode(1).repeat(4100)}\n`.repeat(200),
    );
    const result = await new WorkspaceSearches().run(
      { cwd, machineId: "m" },
      { sessionId: "session", searchId: "query", projectId: "p", mode: "text", query: "needle" },
    );
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThan(MAX_TEXT_FRAME_BYTES);
    expect(result.truncated).toBe(true);
    expect(result.matches[0]).toMatchObject({ path: "sample.txt", line: 1 });
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
