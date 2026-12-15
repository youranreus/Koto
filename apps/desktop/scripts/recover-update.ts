// Run from a trusted checkout, never from the backup or the failed application.
// No discovery from receipts, no relaunch, no service registration or shutdown.
import { execFileSync } from "node:child_process";
import { lstatSync, realpathSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { checkStopped } from "../src/managed.ts";
import { freeLoginDomain } from "../src/native.ts";
import { recoverUpdate } from "../src/update.ts";
import { bundleInspector, exchangeBundles } from "../src/update-macos.ts";

async function main() {
  const name = process.argv[2];
  if (
    process.platform !== "darwin" ||
    !process.stdin.isTTY ||
    !process.stdout.isTTY ||
    process.argv.length !== 3 ||
    !name ||
    !/^\.koto-update-[a-zA-Z0-9]{6}$/.test(name) ||
    !process.versions.node.startsWith("26.")
  )
    throw Error();
  const root = join("/Applications", name);
  const { uid, homedir } = userInfo();
  function checkDirectory() {
    const dir = lstatSync(root);
    if (
      uid <= 0 ||
      dir.uid !== uid ||
      !dir.isDirectory() ||
      dir.mode & 0o077 ||
      realpathSync(root) !== root
    )
      throw Error();
  }
  checkDirectory();
  const installed = "/Applications/KotoMac.app";
  const staged = join(root, "KotoMac.app");
  const inspect = bundleInspector();
  const result = await recoverUpdate({
    inspect: (slot) => inspect(slot === "installed" ? installed : staged),
    async confirm(current, backup) {
      const prompt = createInterface({ input: process.stdin, output: process.stdout });
      try {
        const reply = await prompt.question(
          `已核验应用签名和公证。\n当前版本 ${current.version}，${installed}\n待恢复版本 ${backup.version}，${staged}\n请核对这是上次更新前使用的版本，并退出 Koto。只交换这两个应用，保留所有数据。输入待恢复的版本号确认，直接回车取消。\n`,
        );
        return reply === backup.version;
      } finally {
        prompt.close();
      }
    },
    checkIdle(changed) {
      checkDirectory();
      if (changed) {
        if (!freeLoginDomain()) throw Error();
        checkStopped(homedir);
      }
      const processes = execFileSync("/bin/ps", ["-axww", "-o", "comm="], {
        encoding: "utf8",
        timeout: 5000,
      });
      if (!processes.trim() || /(?:^|\/)KotoMac\s*$/m.test(processes)) throw Error();
    },
    swap() {
      exchangeBundles(process.execPath, installed, staged);
    },
  });
  console.log(result.message);
  if (!result.ok) process.exitCode = 1;
}
main().catch(() => {
  console.error(
    "请在终端中使用 Node.js 26 和更新时记录的文件夹名称运行恢复命令，确认目录安全且属于当前用户。",
  );
  process.exitCode = 1;
});
