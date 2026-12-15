// Tree-shake the native controller so the renderer uses only the patch model.

export { type DiffWebLineSelection, extractLineSelectionFromFileDiff } from "./bridge.ts";
export { parse as parseReviewPatch } from "./review.ts";
