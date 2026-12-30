import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rmdir } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { setImmediate } from "node:timers/promises";
import type { Release } from "./update.ts";
import type { Feed } from "./update-feed.ts";
import { bundleFiles, bundleFs } from "./update-fs.ts";
import { bundleInspector, systemTool } from "./update-macos.ts";

export const installed = "/Applications/KotoMac.app";
export const stagedPath = (image: string) => image + ".prepared/KotoMac.app";

// Only reuse checks performed in this process. Directory mtimes alone miss
// edits to nested files. ctime changes even if an edit restores the mtime.
export async function fingerprint(root: string) {
  if (bundleFs.realpathSync(root) !== root) throw Error();
  const hash = createHash("sha256");
  const pending = [root];
  let count = 0;
  for (const path of pending) {
    const stat = bundleFs.lstatSync(path, { bigint: true });
    if (path === root && !stat.isDirectory()) throw Error();
    // renamex_np changes the root ctime, but preserves its inode and children.
    hash.update(
      JSON.stringify([
        relative(root, path),
        String(stat.dev),
        String(stat.ino),
        String(stat.mode),
        String(stat.uid),
        String(stat.gid),
        String(stat.size),
        String(stat.mtimeNs),
        path === root ? "" : String(stat.ctimeNs),
      ]),
    );
    if (stat.isDirectory()) {
      for (const name of bundleFs.readdirSync(path).sort()) pending.push(join(path, name));
    }
    if (++count % 512 === 0) await setImmediate();
  }
  return hash.digest("hex");
}

export function preparedInspector(inspect = bundleInspector()) {
  const checked = new Map<string, Release>();
  return async (path: string, cachedOnly = false) => {
    const key = await fingerprint(path);
    const hit = checked.get(key);
    if (hit) return hit;
    if (cachedOnly) throw Error();
    const release = await inspect(path);
    if (key !== (await fingerprint(path))) throw Error("应用内容已变化");
    checked.set(key, release);
    return release;
  };
}

export async function copyBundle(source: string, destination: string) {
  if (
    !source.endsWith("/KotoMac.app") ||
    (await bundleFiles.realpath(source)) !== source ||
    !bundleFs.lstatSync(source).isDirectory()
  )
    throw Error();
  await systemTool("/usr/bin/ditto", ["--noacl", source, destination]);
}

async function expand(image: string, staged: string, signal: AbortSignal) {
  const dir = dirname(staged);
  await bundleFiles.rm(dir, { recursive: true, force: true });
  await mkdir(dir, { mode: 0o700 });
  const mount = await mkdtemp(join(dirname(image), "volume-"));
  // Keep the mount outside the cache tree that cancellation can remove.
  await systemTool("/usr/bin/hdiutil", [
    "attach",
    "-readonly",
    "-nobrowse",
    "-noautoopen",
    "-mountpoint",
    mount,
    image,
  ]);
  try {
    signal.throwIfAborted();
    await copyBundle(join(mount, "KotoMac.app"), staged);
  } finally {
    await systemTool("/usr/bin/hdiutil", ["detach", mount]);
    await rmdir(mount);
  }
}

export async function prepareBundles(
  feed: Feed,
  image: string,
  signal: AbortSignal,
  reuse: boolean,
) {
  const inspect = preparedInspector();
  const staged = stagedPath(image);
  async function next() {
    if (reuse) {
      const cached = await inspect(staged).catch(() => undefined);
      if (cached?.version === feed.version) return;
    }
    signal.throwIfAborted();
    await expand(image, staged, signal);
    signal.throwIfAborted();
    if ((await inspect(staged)).version !== feed.version) throw Error();
  }
  // Warm rollback evidence in parallel. A slow or unsigned original must not
  // delay preparation of a valid replacement.
  void inspect(installed).catch(() => {});
  await next();
  return inspect;
}
