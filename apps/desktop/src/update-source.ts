import { open, rm } from "node:fs/promises";
import { join } from "node:path";
import { newer } from "./update.ts";

async function receive(
  response: Response,
  max: number,
  write: (bytes: Uint8Array) => Promise<void>,
) {
  const length = response.headers.get("content-length");
  if (!response.body || response.status !== 200 || Number(length) > max) throw Error();
  const reader = response.body.getReader();
  let size = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.length;
      if (size > max) throw Error();
      await write(chunk.value);
    }
    if (
      !size ||
      (length !== null && !response.headers.has("content-encoding") && size !== Number(length))
    )
      throw Error();
  } finally {
    await reader.cancel();
  }
}

export async function downloadRelease(
  directory: string,
  installed: string,
  confirm: (version: string) => boolean,
  request: (url: string, options: RequestInit) => Promise<Response> = fetch,
  signal?: AbortSignal,
) {
  const timeout = (ms: number) =>
    AbortSignal.any([AbortSignal.timeout(ms), ...(signal ? [signal] : [])]);
  const repository = "youranreus/Koto";
  const metadata = await request(`https://api.github.com/repos/${repository}/releases/latest`, {
    redirect: "error",
    credentials: "omit",
    signal: timeout(15000),
  });
  const chunks: Uint8Array[] = [];
  await receive(metadata, 512 * 1024, async (bytes) => {
    chunks.push(bytes);
  });
  const release = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (
    release.draft ||
    release.prerelease ||
    typeof release.tag_name !== "string" ||
    !release.tag_name.startsWith("v")
  )
    throw Error();
  const version = release.tag_name.slice(1);
  if (!newer(version, "0.0.0")) throw Error();
  if (!newer(version, installed)) return null;
  const name = `KotoMac-${process.arch}.dmg`;
  if (
    Array.isArray(release.assets) &&
    !release.assets.some((asset: { name: string }) => asset.name === name)
  )
    return null;
  if (!confirm(version)) return;
  const options = {
    redirect: "manual",
    credentials: "omit",
    signal: timeout(600000),
  } as const;
  let image = await request(
    `https://github.com/${repository}/releases/download/v${version}/${name}`,
    options,
  );
  if ([301, 302, 303, 307, 308].includes(image.status)) {
    await image.body?.cancel();
    const target = new URL(image.headers.get("location") ?? "");
    if (
      target.origin !== "https://release-assets.githubusercontent.com" ||
      target.password ||
      target.username
    )
      throw Error();
    image = await request(target.href, options);
  }
  const path = join(directory, name);
  const file = await open(path, "wx", 0o600);
  try {
    await receive(image, 4 * 1024 ** 3, (bytes) => file.writeFile(bytes));
  } catch (error) {
    await rm(path, { force: true });
    throw error;
  } finally {
    await file.close();
  }
  return { path, version };
}
