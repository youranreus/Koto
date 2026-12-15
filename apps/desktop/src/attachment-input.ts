import { fileURLToPath } from "node:url";
import { pasteLimit } from "./paste.ts";

export type NativeAttachment =
  | { path: string }
  | {
      filename: string;
      source: "paste_image";
      mimeType: "image/png";
      bytes: Uint8Array;
    };
export interface AttachmentServices {
  attachment?(
    action: "attachFile" | "pasteAttachment",
    current: () => boolean,
  ): Promise<NativeAttachment | undefined>;
}
interface Item {
  types: readonly string[];
  getType(type: string): Promise<unknown>;
}

// Electron supplies native pasteboard entries as OS clipboard MIME types.
// Plain text (even if it looks like a file path) is never a file grant.
export async function pastedAttachment(
  items: readonly Item[],
  confirm: (path: string) => boolean,
): Promise<NativeAttachment | undefined> {
  const [item] = items;
  if (!item || items.length !== 1) throw Error("single_attachment");
  const file =
    item.types.find((type) =>
      /^electron application\/osclipboard;\s*format="public\.file-url"$/i.test(type),
    ) ?? item.types.find((type) => type === "text/uri-list");
  if (file) {
    const value = await item.getType(file);
    if (!(value instanceof Blob) || value.size > 32768) throw Error("invalid_clipboard");
    const raw = (await value.text()).trim();
    if (!/^file:\/\/\//i.test(raw) || /[\r\n?#]/.test(raw)) throw Error("invalid_clipboard");
    const path = fileURLToPath(raw);
    if (/[\p{Cc}\p{Cf}]/u.test(path)) throw Error("invalid_clipboard");
    return confirm(path) ? { path } : undefined;
  }
  if (!item.types.includes("image/png")) throw Error("invalid_clipboard");
  const image = await item.getType("image/png");
  if (!(image instanceof Blob) || !image.size || image.size > pasteLimit)
    throw Error("invalid_attachment_size");
  return {
    filename: "粘贴的图片.png",
    mimeType: "image/png",
    source: "paste_image",
    bytes: new Uint8Array(await image.arrayBuffer()),
  };
}
