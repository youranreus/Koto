import { constants, existsSync } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { join } from "node:path";
import { daemonDiscoveryInfoSchema } from "@koto/client-core";

// Only an explicit local connection reads the Machine's current discovery file.
// Do not resolve KOTO_HOME or any path provided by the page.
export async function readDiscovery(home: string) {
  const root = join(home, ".koto");
  const data = join(root, "userdata");
  const uid = process.getuid?.();
  for (const dir of [root, data]) {
    const stat = await lstat(dir);
    if (!stat.isDirectory() || stat.uid !== uid || stat.mode & (dir === root ? 0o022 : 0o077))
      throw Error("unsafe_directory");
  }
  const handle = await open(
    join(data, "daemon.json"),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = await handle.stat();
    if (
      !stat.isFile() ||
      stat.uid !== uid ||
      stat.mode & 0o077 ||
      stat.nlink !== 1 ||
      stat.size > 64 * 1024
    )
      throw Error("unsafe_discovery");
    return daemonDiscoveryInfoSchema.parse(JSON.parse(await handle.readFile("utf8")));
  } finally {
    await handle.close();
  }
}

// Match the Machine enrollment guard without reading any secret contents.
export function localMachineEnrolled(home: string) {
  return existsSync(join(home, ".koto", "userdata", "secrets", "hub-credentials.json"));
}
