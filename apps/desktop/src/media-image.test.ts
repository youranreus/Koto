import { expect, it } from "vitest";
import { previewImage } from "./media-image.ts";

it("admits bounded images and rejects forged images and active XML", async () => {
  const bytes = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/w8AAukB9pNShkAAAAAASUVORK5CYII=",
    "base64",
  );
  expect(await previewImage(bytes)).toMatchObject({ mime: "image/png" });
  bytes.writeUInt32BE(50000000, 16);
  await expect(previewImage(bytes)).rejects.toThrow();
  await expect(previewImage(Buffer.from("<html>"))).rejects.toThrow();
  await expect(previewImage(Buffer.from("<!DOCTYPE svg><svg/>"))).rejects.toThrow();
  expect(
    await previewImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"/>')),
  ).toMatchObject({ mime: "image/svg+xml" });
});

it.runIf(process.platform === "darwin")(
  "converts TIFF and HEIC for Chromium without upscaling tiny images",
  async () => {
    const { execFileSync } = await import("node:child_process");
    const { mkdtemp, rm, readFile } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { imageSize } = await import("image-size");
    const { fileURLToPath } = await import("node:url");
    const directory = await mkdtemp(join(tmpdir(), "media-image-test-"));
    try {
      const source = fileURLToPath(new URL("../assets/app-icon/icon-128.png", import.meta.url));
      for (const format of ["tiff", "heic"]) {
        const path = join(directory, "file." + format);
        execFileSync("/usr/bin/sips", ["-s", "format", format, source, "--out", path]);
        const image = await previewImage(await readFile(path));
        expect(image.mime).toBe("image/png");
        expect(imageSize(image.bytes)).toMatchObject({ width: 128, height: 128 });
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
);

it("refuses oversized SVG viewports before handing the document to Chromium", async () => {
  await expect(previewImage(Buffer.from('<svg width="40000" height="40000"/>'))).rejects.toThrow();
});
