import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { scratchChunk } from "./media.ts";

it("reads only regular scratch media and pins revisions", async (ctx) => {
  const home = await realpath(await mkdtemp(join(tmpdir(), "koto-media-")));
  ctx.onTestFinished(() => rm(home, { recursive: true, force: true }));
  const dir = join(home, "cache/scratch");
  await mkdir(dir, { recursive: true });
  const path = join(dir, "flight.mp4");
  const request = { type: "mediaChunk" as const, sessionId: "s", requestId: "r", path, offset: 0 };
  await writeFile(path, Buffer.alloc(300000));
  const first = await scratchChunk(home, request);
  expect(Buffer.from(first.data, "base64")).toHaveLength(262144);
  await writeFile(path, "new");
  await expect(scratchChunk(home, { ...request, revision: first.revision })).rejects.toThrow();
  const link = join(dir, "link.mp4");
  await symlink(path, link);
  for (const name of [link, join(home, "secret.mp4"), join(dir, "private.txt")])
    await expect(scratchChunk(home, { ...request, path: name })).rejects.toThrow();
});
