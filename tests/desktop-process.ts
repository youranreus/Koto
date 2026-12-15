import { spawn } from "node:child_process";
import { once } from "node:events";

// Each macOS scenario owns one process group. Never signal the runner's group.
export async function runIsolatedDriver(
  executable: string,
  args: string[],
  home: string,
  timeoutMs: number,
) {
  if (process.platform === "win32") throw Error("Requires POSIX process groups");
  const driver = spawn(executable, args, {
    cwd: home,
    env: { HOME: home, TMPDIR: home, PATH: "/usr/bin:/bin:/usr/sbin:/sbin" },
    detached: true,
    stdio: ["ignore", "pipe", "inherit"],
  });
  const pid = driver.pid;
  function reap() {
    if (pid === undefined || pid <= 1) return;
    try {
      process.kill(-pid, "SIGKILL");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
    }
  }
  // Descendants can inherit stdout and hold "close" open after an early driver exit.
  driver.once("exit", reap);
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    reap();
  }, timeoutMs);
  let output = "";
  driver.stdout.setEncoding("utf8").on("data", (chunk) => {
    output += chunk;
  });
  try {
    const [code, signal] = await once(driver, "close");
    if (timedOut) throw Error("Signed scenario timed out");
    if (code !== 0) throw Error(`Signed scenario failed (${signal ?? code}): ${output}`);
    return output;
  } finally {
    clearTimeout(timer);
  }
}
