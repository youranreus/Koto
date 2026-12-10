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
