// The sandbox cannot import the Node transport. Main also checks the protocol
// limits before sending bytes to the authenticated Machine.
export const pasteThreshold = 32 * 1024;
export const pasteLimit = 10 * 1024 * 1024;
export const maxPastes = 5;
export function pasteSize(text: string) {
  return new TextEncoder().encode(text).length;
}
export function validPastes(input: unknown): input is string[] {
  if (!Array.isArray(input) || !input.length || input.length > maxPastes) return false;
  for (const text of input) {
    if (typeof text !== "string" || text.length > pasteLimit) return false;
    const size = pasteSize(text);
    if (size <= pasteThreshold || size > pasteLimit) return false;
  }
  return true;
}
