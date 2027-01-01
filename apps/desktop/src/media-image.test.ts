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
