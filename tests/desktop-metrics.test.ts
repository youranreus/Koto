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

const fixture = `
const start=()=>require("node:child_process").spawn("/bin/sleep",["30"]);
const helper=start(),service=start();
process.on("exit",()=>{helper.kill();service.kill()});
process.stdin.resume().on("end",()=>process.exit());
console.log(helper.pid,service.pid)
`;

async function withFixture(
  script: string,
  check: (pid: string, helper: string, service: string) => void,
) {
  const parent = spawn(process.execPath, ["-e", script, "private-fixture"]);
  const closed = once(parent, "close");
  try {
    const [data] = await Promise.race([
      once(parent.stdout, "data"),
      closed.then(([code, signal]) => {
        throw Error(`Fixture exited before reporting PIDs (${signal ?? code})`);
      }),
    ]);
    const [helper, service] = data.toString().trim().split(" ");
    check(String(parent.pid), helper, service);
  } finally {
    parent.stdin.end();
    await closed;
  }
}

test("a fixture exiting before announcing its PIDs rejects promptly", async () => {
  await expect(withFixture("process.exit(2)", () => {})).rejects.toThrow("before reporting PIDs");
}, 1500);

test("the named service subtree is separate from client helpers, with no command lines", async () => {
  await withFixture(fixture, (pid, helper, service) => {
    const result = measure("rss", pid, service);
    expect(result.client.members.map((p: { pid: number }) => p.pid).sort()).toEqual(
      [Number(pid), Number(helper)].sort(),
    );
    expect(result.machine.members).toEqual([{ pid: Number(service), rssKiB: expect.any(Number) }]);
    expect(result.client.rssKiB).toBe(
      result.client.members[0].rssKiB + result.client.members[1].rssKiB,
    );
    const remote = measure("rss", pid, "-");
    expect(remote.machine).toBeNull();
    expect(remote.client.members).toHaveLength(3);
    expect(JSON.stringify(result)).not.toContain("private-fixture");
  });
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
