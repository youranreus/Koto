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
): DiffWebLineSelection {
  const startLine = Math.min(range.start, range.end);
  const endLine = Math.max(range.start, range.end);
  const side: DiffWebLineSide = range.side === "deletions" ? "deletions" : "additions";

  const lineMap = new Map<number, string>();
  const sourceLines = side === "deletions" ? fileDiff.deletionLines : fileDiff.additionLines;

  for (const hunk of fileDiff.hunks) {
    const lineNo = side === "deletions" ? hunk.deletionStart : hunk.additionStart;
    const arrayIdx = side === "deletions" ? hunk.deletionLineIndex : hunk.additionLineIndex;
    const count = side === "deletions" ? hunk.deletionCount : hunk.additionCount;

    for (let offset = 0; offset < count; offset += 1) {
      const content = sourceLines[arrayIdx + offset];
      if (content !== undefined) {
        lineMap.set(lineNo + offset, content.replace(/\r?\n$/, ""));
      }
    }
  }

  const collected: string[] = [];
  for (let line = startLine; line <= endLine; line += 1) {
    const text = lineMap.get(line);
    if (text !== undefined) {
      collected.push(text);
    }
  }

  return {
    path: fileDiff.name,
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
