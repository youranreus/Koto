import { isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";

export type NativeAttachment =
  | { paths: readonly string[] }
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

export function validDroppedPaths(paths: unknown): paths is string[] {
  return (
    Array.isArray(paths) &&
    paths.length > 0 &&
    Array.from(paths).every(
      (path) => typeof path === "string" && isAbsolute(path) && !path.includes("\0"),
    )
  );
}

function fileType(item: Item) {
  return (
    item.types.find((type) =>
      /^electron application\/osclipboard;\s*format="public\.file-url"$/i.test(type),
    ) ?? item.types.find((type) => type === "text/uri-list")
  );
}

// Only native clipboard file URLs (not plain text) can grant access to files.
// Validate every entry before confirming a batch, never silently paste a subset.
export async function pastedAttachment(
  items: readonly Item[],
  confirm: (paths: readonly string[]) => boolean,
): Promise<NativeAttachment | undefined> {
  const [item] = items;
  if (!item) throw Error("invalid_clipboard");
  if (fileType(item)) {
    const paths = new Set<string>();
    for (const entry of items) {
      const file = fileType(entry);
      if (!file) throw Error("invalid_clipboard");
      const value = await entry.getType(file);
      if (!(value instanceof Blob) || (file !== "text/uri-list" && value.size > 32768))
        throw Error("invalid_clipboard");
      const text = (await value.text()).trim();
      const urls = file === "text/uri-list" ? text.split(/\r?\n/u) : [text];
      for (const raw of urls) {
        if (!/^file:\/\/\//i.test(raw) || /[\p{Cc}\p{Cf}?#]/u.test(raw))
          throw Error("invalid_clipboard");
        const path = fileURLToPath(raw);
        if (/[\p{Cc}\p{Cf}]/u.test(path)) throw Error("invalid_clipboard");
        paths.add(path);
      }
    }
    const files = [...paths];
    return confirm(files) ? { paths: files } : undefined;
  }
  if (items.length !== 1) throw Error("invalid_clipboard");
  if (!item.types.includes("image/png")) throw Error("invalid_clipboard");
  const image = await item.getType("image/png");
  if (!(image instanceof Blob) || !image.size) throw Error("invalid_attachment_size");
  return {
    filename: "粘贴的图片.png",
    mimeType: "image/png",
    source: "paste_image",
    bytes: new Uint8Array(await image.arrayBuffer()),
  };
}
