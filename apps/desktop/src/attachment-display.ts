import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

// Use ImageIO for bounded timeline previews and formats Chromium cannot
// decode. Saving and zooming still use the verified original.
export async function displayAttachment(uri: string, previewMaxPixel?: number) {
  if (!previewMaxPixel && !/^data:image\/(heic|heif|tiff);base64,/.test(uri)) return uri;
  const dir = await mkdtemp(join(tmpdir(), "koto-image-"));
  try {
    const input = join(dir, "original");
    const output = join(dir, "display.png");
    await writeFile(input, Buffer.from(uri.slice(uri.indexOf(",") + 1), "base64"));
    await promisify(execFile)(
      "/usr/bin/sips",
      [
        "-s",
        "format",
        "png",
        ...(previewMaxPixel ? ["-Z", String(previewMaxPixel)] : []),
        input,
        "--out",
        output,
      ],
      {
        timeout: 15000,
      },
    );
    return "data:image/png;base64," + (await readFile(output, "base64"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// One small in-memory thumbnail for the current draft. Switching drafts or
// sending invalidates pending work without making submission wait for ImageIO.
export class DraftThumbnail {
  private id: string | undefined;
  private uri: string | undefined;
  clear() {
    this.id = undefined;
    this.uri = undefined;
  }
  read(
    files: readonly { id: string; mimeType: string }[] | undefined,
    client: { draftImage(id: string): Promise<string | undefined> },
    refresh: () => void,
  ) {
    const image = files?.find((file) => file.mimeType.startsWith("image/"));
    if (this.id === image?.id) return this.uri;
    this.clear();
    if (!image) return;
    this.id = image.id;
    void client
      .draftImage(image.id)
      .then(async (original) => {
        if (!original || this.id !== image.id) return;
        const preview = await displayAttachment(original, 80);
        if (this.id === image.id) {
          this.uri = preview;
          refresh();
        }
      })
      .catch(() => {}); // The file name remains available if decoding fails.
  }
}
