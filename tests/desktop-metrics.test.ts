import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";

const measure = (...args: string[]) =>
  JSON.parse(
    execFileSync(process.execPath, ["tests/desktop-metrics.ts", ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }),
  );

test("the named service subtree is separate from client helpers, with no command lines", async () => {
  const parent = spawn(process.execPath, [
    "-e",
    `
const start=()=>require("node:child_process").spawn("/bin/sleep",["30"]);
const helper=start(),service=start();
process.on("exit",()=>{helper.kill();service.kill()});
process.stdin.resume().on("end",()=>process.exit());
console.log(helper.pid,service.pid)
`,
    "private-fixture",
  ]);
  try {
    const [data] = await once(parent.stdout, "data");
    const [helper, service] = data.toString().trim().split(" ");
    const result = measure("rss", String(parent.pid), service);
    expect(result.client.members.map((p: { pid: number }) => p.pid).sort()).toEqual(
      [parent.pid, Number(helper)].sort(),
    );
    expect(result.machine.members).toEqual([{ pid: Number(service), rssKiB: expect.any(Number) }]);
    expect(result.client.rssKiB).toBe(
      result.client.members[0].rssKiB + result.client.members[1].rssKiB,
    );
    const remote = measure("rss", String(parent.pid), "-");
    expect(remote.machine).toBeNull();
    expect(remote.client.members).toHaveLength(3);
    expect(JSON.stringify(result)).not.toContain("private-fixture");
  } finally {
    parent.stdin.end();
    await once(parent, "close");
  }
});
test("artifact reports exact bytes and a stable identity", () => {
  const home = mkdtempSync(join(tmpdir(), "koto-artifact-"));
  try {
    const path = join(home, "sample package");
    writeFileSync(path, "abc");
    expect(measure("artifact", path)).toEqual({
      bytes: 3,
      sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
test("invalid or repeated process roots fail instead of silently undercounting", () => {
  for (const arg of ["1", "-1", "0", "2147483647", String(process.pid)])
    expect(() => measure("rss", String(process.pid), arg)).toThrow();
});
