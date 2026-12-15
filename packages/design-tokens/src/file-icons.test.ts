import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { it } from "vitest";

it("ships matching offline file icons and attribution for Apple and Web", () => {
  const script = fileURLToPath(new URL("../scripts/file-icons.mjs", import.meta.url));
  execFileSync(process.execPath, [script, "--check"]);
});
