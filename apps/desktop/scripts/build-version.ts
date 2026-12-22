import { execFileSync } from "node:child_process";
import manifest from "../package.json" with { type: "json" };

export function desktopVersion() {
  const commit = execFileSync("git", ["rev-parse", "--short", "HEAD"], {
    cwd: import.meta.dirname,
    encoding: "utf8",
  }).trim();
  return { __KOTO_VERSION__: JSON.stringify(`${manifest.version} · ${commit}`) };
}
