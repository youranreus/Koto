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
