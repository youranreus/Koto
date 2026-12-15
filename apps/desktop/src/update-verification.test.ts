import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, test, vi } from "vitest";
import { bundleInspector } from "./update-macos.ts";

const tools = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", async (importActual) => {
  const original = await importActual<typeof import("node:child_process")>();
  const { promisify } = await import("node:util");
  return { ...original, execFile: Object.assign(() => {}, { [promisify.custom]: tools }) };
});

test("offline rollback revalidates local signatures and only trusts a previously notarized seal", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "koto-release-")));
  const contents = join(root, "Contents");
  const payload = join(contents, "Resources/koto-machine");
  const node = join(payload, "bin/node");
  let online = true;
  let seal = "a".repeat(40);
  let valid = true;
  tools.mockImplementation(async (_tool: string, args: string[]) => {
    if (args.includes("--check-notarization") && !online) throw Error();
    if (args.includes("--verify") && !valid) throw Error();
    const stdout =
      args[1] === "CFBundleExecutable"
        ? "KotoMac"
        : args[1] === "CFBundleIdentifier"
          ? "dev.koto.mac"
          : "1.0.1";
    return { stdout, stderr: `CodeDirectory v=20500 flags=0x10000(runtime)\nCDHash=${seal}\n` };
  });
  try {
    for (const item of [
      "MacOS/KotoMac",
      "Library/LaunchAgents/dev.koto.machine.plist",
      "Resources/koto-native.node",
      "Resources/koto-machine/bin/node",
      "Resources/koto-machine/koto-machine-launcher",
      "Resources/koto-machine/app/apps/machine/src/cli.ts",
    ]) {
      const path = join(contents, item);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, "initial");
    }
    for (const name of ["Electron Framework.framework", "Helper.app"])
      mkdirSync(join(contents, "Frameworks", name), { recursive: true });
    const inspect = bundleInspector();
    const initial = await inspect(root);
    online = false;
    writeFileSync(node, "re-signed, identical code directory");
    expect(await inspect(root)).toEqual(initial);
    writeFileSync(join(payload, "app/apps/machine/src/cli.ts"), "new service");
    expect((await inspect(root)).payload).not.toBe(initial.payload);
    valid = false;
    await expect(inspect(root)).rejects.toThrow();
    valid = true;
    seal = "b".repeat(40);
    await expect(inspect(root)).rejects.toThrow();
    seal = "a".repeat(40);
    await expect(bundleInspector()(root)).rejects.toThrow();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
