// Stable within the ordered paste list. Markdown links use a separate, one-based index.
const prefix = "paste-";
export function pasteUploadId(index: number) {
  return `${prefix}${index}`;
}
export function isPasteUpload(id: string) {
  return id.startsWith(prefix) && /^\d+$/.test(id.slice(prefix.length));
}
