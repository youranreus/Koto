import type { FileDiffMetadata, SelectedLineRange } from "@pierre/diffs";

export type DiffWebViewMode = "split" | "unified";
export type DiffWebTheme = "light" | "dark";
export type DiffWebLineSide = "additions" | "deletions";

export interface DiffWebRenderPayload {
  readonly patch: string;
  readonly scrollY?: number;
  readonly path?: string;
  readonly diffHash?: string;
  readonly viewMode: DiffWebViewMode;
  readonly theme: DiffWebTheme;
  readonly readOnly?: boolean;
  readonly allowLineQuote?: boolean;
}

export interface DiffWebLineSelection {
  readonly path: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly side: DiffWebLineSide;
  readonly snippet: string;
  readonly diffHash?: string;
}

export type DiffWebBridgeOutboundMessage =
  | { readonly type: "scroll"; readonly payload: { readonly y: number } }
  | {
      readonly type: "ready";
      readonly payload: { readonly version: string };
    }
  | {
      readonly type: "line_selection";
      readonly payload: DiffWebLineSelection | null;
    }
  | {
      readonly type: "quote_selection";
      readonly payload: DiffWebLineSelection;
    }
  | {
      readonly type: "render_error";
      readonly payload: { readonly message: string };
    };

/**
 * Normalizes a `@pierre/diffs` `SelectedLineRange` into ascending `startLine..endLine`
 * and extracts the matching source code snippet from `FileDiffMetadata`.
 */
export function extractLineSelectionFromFileDiff(
  fileDiff: FileDiffMetadata,
  range: SelectedLineRange,
  diffHash?: string,
): DiffWebLineSelection | null {
  const startLine = Math.min(range.start, range.end);
  const endLine = Math.max(range.start, range.end);
  const side: DiffWebLineSide = range.side === "deletions" ? "deletions" : "additions";

  if (range.endSide && range.endSide !== side) return null;
  const removed = side === "deletions";
  const sourceLines = removed ? fileDiff.deletionLines : fileDiff.additionLines;
  const collected: string[] = [];
  if (!fileDiff.isPartial) {
    if (startLine < 1 || endLine > sourceLines.length) return null;
    for (let line = startLine; line <= endLine; line++)
      collected.push((sourceLines[line - 1] ?? "").replace(/\r?\n$/, ""));
  } else
    for (const hunk of fileDiff.hunks) {
      const first = removed ? hunk.deletionStart : hunk.additionStart;
      const index = removed ? hunk.deletionLineIndex : hunk.additionLineIndex;
      const count = removed ? hunk.deletionCount : hunk.additionCount;
      for (let line = Math.max(first, startLine); line <= endLine && line < first + count; line++) {
        // A collapsed gap or a truncated patch cannot supply a contiguous snapshot.
        const content = sourceLines[index + line - first];
        if (line !== startLine + collected.length || content === undefined) return null;
        collected.push(content.replace(/\r?\n$/, ""));
      }
    }
  if (collected.length !== endLine - startLine + 1) return null;

  return {
    path: removed ? (fileDiff.prevName ?? fileDiff.name) : fileDiff.name,
    startLine,
    endLine,
    side,
    snippet: collected.join("\n"),
    ...(diffHash !== undefined ? { diffHash } : {}),
  };
}

export function formatLineSelectionQuote(selection: DiffWebLineSelection): string {
  const lineRange =
    selection.startLine === selection.endLine
      ? `L${selection.startLine}`
      : `L${selection.startLine}-L${selection.endLine}`;
  const sideTag = selection.side === "deletions" ? " (old)" : "";
  const header = `> \`${selection.path}:${lineRange}\`${sideTag}`;
  if (selection.snippet.trim().length === 0) {
    return `${header}\n`;
  }
  return `${header}\n\`\`\`\n${selection.snippet}\n\`\`\`\n`;
}
