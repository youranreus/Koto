import { createHash } from "node:crypto";
import { lstatSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";

export function remoteDirectory(root: string, scope: string, id: string) {
  const hash = createHash("sha256")
    .update(JSON.stringify([scope, id]))
    .digest("hex");
  return join(root, "remote-" + hash);
}

// Drafts, attachments, live terminal identifiers and unconfirmed operations share
// these directories. Delete only disposable files created by FileLocalStorage.
export function historyBytes(directories: string[], clear: boolean) {
  let bytes = 0;
  for (const dir of directories) {
    const root = lstatSync(dir, { throwIfNoEntry: false });
    if (!root?.isDirectory() || root.uid !== process.getuid?.() || (root.mode & 0o077) !== 0)
      continue;
    for (const name of readdirSync(dir)) {
      if (!/^(?:timeline-[a-f0-9]{64}|session-directory-v2|composer-models)\.json$/.test(name))
        continue;
      const file = join(dir, name);
      const stat = lstatSync(file, { throwIfNoEntry: false });
      if (!stat?.isFile() || stat.uid !== root.uid || stat.nlink !== 1) continue;
      if (clear) rmSync(file, { force: true });
      else bytes += stat.size;
    }
  }
  return bytes;
}
