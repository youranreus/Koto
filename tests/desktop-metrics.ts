// Explicit local snapshots only. Never discover a target by name or read argv.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, statSync } from "node:fs";

export async function artifact(path: string) {
  assert(statSync(path).isFile(), "Expected an installer file");
  const hash = createHash("sha256");
  const stream = createReadStream(path);
  for await (const chunk of stream) hash.update(chunk);
  return { bytes: stream.bytesRead, sha256: hash.digest("hex") };
}

function rows(...args: string[]) {
  return execFileSync("/bin/ps", args, { encoding: "utf8", timeout: 1200, killSignal: "SIGKILL" })
    .trim()
    .split("\n")
    .map((line) => line.trim().split(/\s+/).map(Number));
}

function rss(client: number, machine: number | null) {
  for (const pid of [client, machine])
    if (pid !== null)
      assert(
        Number.isSafeInteger(pid) && pid > 1 && pid <= 2147483647 && pid !== process.pid,
        "Invalid PID",
      );
  assert.notEqual(client, machine);
  const parents = new Map<number, number>();
  assert(process.getuid);
  for (const [pid, ppid] of rows("-U", String(process.getuid()), "-o", "pid=,ppid=")) {
    assert(pid !== undefined && ppid !== undefined);
    parents.set(pid, ppid);
  }
  // Nearest named ancestor wins, including when the test driver hosts
  // Machine and spawns Electron. Ignore the sampler and its children.
  const groups = new Map<number, number>();
  for (const pid of parents.keys()) {
    let current: number | undefined = pid;
    while (current && current !== process.pid) {
      if (current === client || current === machine) {
        groups.set(pid, current);
        break;
      }
      current = parents.get(current);
    }
  }
  assert(groups.has(client) && (!machine || groups.has(machine)), "Target missing");
  const members = new Map<number, number>();
  for (const [pid, ppid, rss] of rows(
    "-p",
    [...groups.keys()].join(","),
    "-o",
    "pid=,ppid=,rss=",
  )) {
    assert(
      pid !== undefined &&
        groups.has(pid) &&
        ppid === parents.get(pid) &&
        rss !== undefined &&
        Number.isFinite(rss),
      "Process tree changed",
    );
    members.set(pid, rss);
  }
  assert.equal(members.size, groups.size, "Process exited while sampling");
  function group(root: number) {
    const selected = Array.from(members, ([pid, rssKiB]) => ({ pid, rssKiB })).filter(
      (p) => groups.get(p.pid) === root,
    );
    return { root, members: selected, rssKiB: selected.reduce((sum, p) => sum + p.rssKiB, 0) };
  }
  return {
    at: new Date().toISOString(),
    client: group(client),
    machine: machine ? group(machine) : null,
  };
}

if (import.meta.main) {
  const [mode, a, b] = process.argv.slice(2);
  if (mode === "artifact" && a && process.argv.length === 4)
    console.log(JSON.stringify(await artifact(a)));
  else {
    assert(
      mode === "rss" &&
        process.argv.length === 5 &&
        a &&
        /^\d+$/.test(a) &&
        b &&
        (b === "-" || /^\d+$/.test(b)),
      "artifact FILE | rss CLIENT_PID MACHINE_PID|-",
    );
    console.log(JSON.stringify(rss(Number(a), b === "-" ? null : Number(b))));
  }
}
