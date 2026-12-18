import { createHash } from "node:crypto";
import type { DiffFileStatus, SessionDiffFileSummary } from "@koto/protocol";
import type { HarnessDiffUpdate } from "./adapter.ts";

function stripDiffPrefix(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (trimmed.startsWith("a/") || trimmed.startsWith("b/")) {
    return trimmed.slice(2);
  }
  return trimmed;
}

/**
 * Parses an aggregated unified diff string (from `turn/diff/updated`) into a compact
 * per-file summary with deterministic `diffHash` per ADR-0008 (never pushing raw diff bytes).
 */
export function parseUnifiedDiffSummary(diff: string): HarnessDiffUpdate {
  const diffHash = createHash("sha256").update(diff, "utf8").digest("hex");
  const lines = diff.split(/\r?\n/);

  interface MutableFile {
    path: string;
    previousPath?: string;
    status: DiffFileStatus;
    additions: number;
    deletions: number;
  }

  const files: MutableFile[] = [];
  let current: MutableFile | null = null;

  const commitCurrent = () => {
    if (current !== null && current.path.length > 0) {
      files.push(current);
    }
    current = null;
  };

  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      commitCurrent();
      const match = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
      const aPath = match?.[1] ?? "";
      const bPath = match?.[2] ?? "";
      current = {
        path: bPath || aPath,
        ...(aPath && bPath && aPath !== bPath ? { previousPath: aPath } : {}),
        status: aPath && bPath && aPath !== bPath ? "renamed" : "modified",
        additions: 0,
        deletions: 0,
      };
      continue;
    }

    if (current === null && line.startsWith("--- ")) {
      const fromPath = line.slice(4).trim();
      current = {
        path: fromPath === "/dev/null" ? "" : stripDiffPrefix(fromPath),
        status: fromPath === "/dev/null" ? "added" : "modified",
        additions: 0,
        deletions: 0,
      };
      continue;
    }

    if (current === null) {
      continue;
    }

    if (line.startsWith("new file mode ")) {
      current.status = "added";
    } else if (line.startsWith("deleted file mode ")) {
      current.status = "deleted";
    } else if (line.startsWith("rename from ")) {
      current.status = "renamed";
      current.previousPath = line.slice("rename from ".length).trim();
    } else if (line.startsWith("rename to ")) {
      current.status = "renamed";
      current.path = line.slice("rename to ".length).trim();
    } else if (line.startsWith("--- ")) {
      const fromPath = line.slice(4).trim();
      if (fromPath === "/dev/null") {
        current.status = "added";
      } else if (current.path.length === 0) {
        current.path = stripDiffPrefix(fromPath);
      }
    } else if (line.startsWith("+++ ")) {
      const toPath = line.slice(4).trim();
      if (toPath === "/dev/null") {
        current.status = "deleted";
      } else {
        current.path = stripDiffPrefix(toPath);
      }
    } else if (line.startsWith("+") && !line.startsWith("+++")) {
      current.additions += 1;
    } else if (line.startsWith("-") && !line.startsWith("---")) {
      current.deletions += 1;
    }
  }

  commitCurrent();

  let totalAdditions = 0;
  let totalDeletions = 0;
  const normalizedFiles: SessionDiffFileSummary[] = files.map((file) => {
    totalAdditions += file.additions;
    totalDeletions += file.deletions;
    return {
      path: file.path,
      ...(file.previousPath !== undefined ? { previousPath: file.previousPath } : {}),
      status: file.status,
      additions: file.additions,
      deletions: file.deletions,
    };
  });

  return {
    diffHash,
    files: normalizedFiles,
    totalAdditions,
    totalDeletions,
  };
}

const MAX_SYNTHETIC_DIFF_CHARS = 65_536;
const SYNTHETIC_DIFF_CONTEXT_LINES = 3;

function splitDiffLines(text: string): string[] {
  if (text.length === 0) return [];
  const normalized = text.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

/**
 * Synthesizes a compact unified diff hunk from old/new text snippets (e.g. Claude Edit/Write
 * or ACP diff content blocks) so Desktop inline diff previews and +N/-M counters work uniformly
 * across all Harnesses.
 */
export function buildUnifiedDiffFromTexts(
  oldText: string | undefined,
  newText: string | undefined,
  maxChars = MAX_SYNTHETIC_DIFF_CHARS,
): string | undefined {
  if (oldText === undefined && newText === undefined) return undefined;
  const oldLines = oldText !== undefined ? splitDiffLines(oldText) : [];
  const newLines = newText !== undefined ? splitDiffLines(newText) : [];
  if (oldLines.length === 0 && newLines.length === 0) return undefined;

  let prefix = 0;
  const minLen = Math.min(oldLines.length, newLines.length);
  while (prefix < minLen && oldLines[prefix] === newLines[prefix]) {
    prefix += 1;
  }

  let suffix = 0;
  while (
    suffix < oldLines.length - prefix &&
    suffix < newLines.length - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  if (prefix === oldLines.length && prefix === newLines.length) {
    return undefined;
  }

  const ctxStart = Math.max(0, prefix - SYNTHETIC_DIFF_CONTEXT_LINES);
  const ctxEndCount = Math.min(suffix, SYNTHETIC_DIFF_CONTEXT_LINES);
  const oldBodyStart = prefix;
  const oldBodyEnd = oldLines.length - suffix;
  const newBodyStart = prefix;
  const newBodyEnd = newLines.length - suffix;

  const oldSliceCount = oldBodyEnd - ctxStart + ctxEndCount;
  const newSliceCount = newBodyEnd - ctxStart + ctxEndCount;
  const oldHeaderStart = oldSliceCount === 0 ? 0 : ctxStart + 1;
  const newHeaderStart = newSliceCount === 0 ? 0 : ctxStart + 1;

  const out: string[] = [
    `@@ -${oldHeaderStart},${oldSliceCount} +${newHeaderStart},${newSliceCount} @@`,
  ];
  for (let i = ctxStart; i < prefix; i += 1) {
    out.push(` ${oldLines[i] ?? ""}`);
  }
  for (let i = oldBodyStart; i < oldBodyEnd; i += 1) {
    out.push(`-${oldLines[i] ?? ""}`);
  }
  for (let i = newBodyStart; i < newBodyEnd; i += 1) {
    out.push(`+${newLines[i] ?? ""}`);
  }
  for (let i = 0; i < ctxEndCount; i += 1) {
    out.push(` ${oldLines[oldBodyEnd + i] ?? ""}`);
  }

  const joined = out.join("\n");
  return joined.length > maxChars ? `${joined.slice(0, maxChars)}\n` : `${joined}\n`;
}

export interface StructuredPatchHunk {
  readonly oldStart?: number;
  readonly oldLines?: number;
  readonly newStart?: number;
  readonly newLines?: number;
  readonly lines?: readonly string[];
}

export function formatStructuredPatchHunks(
  hunks: unknown,
  maxChars = MAX_SYNTHETIC_DIFF_CHARS,
): string | undefined {
  if (!Array.isArray(hunks) || hunks.length === 0) return undefined;
  const parts: string[] = [];
  for (const rawHunk of hunks) {
    if (typeof rawHunk !== "object" || rawHunk === null || Array.isArray(rawHunk)) continue;
    const hunk = rawHunk as StructuredPatchHunk;
    if (!Array.isArray(hunk.lines) || hunk.lines.length === 0) continue;
    const oldStart = typeof hunk.oldStart === "number" ? hunk.oldStart : 1;
    const oldLines = typeof hunk.oldLines === "number" ? hunk.oldLines : 0;
    const newStart = typeof hunk.newStart === "number" ? hunk.newStart : 1;
    const newLines = typeof hunk.newLines === "number" ? hunk.newLines : 0;
    parts.push(`@@ -${oldStart},${oldLines} +${newStart},${newLines} @@`);
    for (const line of hunk.lines) {
      if (typeof line === "string") parts.push(line);
    }
  }
  if (parts.length === 0) return undefined;
  const joined = `${parts.join("\n")}\n`;
  return joined.length > maxChars ? `${joined.slice(0, maxChars)}\n` : joined;
}
