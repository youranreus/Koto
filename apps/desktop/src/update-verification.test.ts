import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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
      writeFileSync(path, Buffer.from("cffaedfe", "hex"));
    }
    for (const name of ["Electron Framework.framework", "Helper.app"])
      mkdirSync(join(contents, "Frameworks", name), { recursive: true });
    const inspect = bundleInspector();
    const initial = await inspect(root);
    online = false;
    writeFileSync(node, Buffer.from("cffaedfe01", "hex"));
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

test("both fresh and cached inspections reject untrusted nested Mach-O code regardless of filename or mode", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "koto-release-")));
  const contents = join(root, "Contents");
  const framework = "Frameworks/Electron Framework.framework/Versions/A";
  const sdk = "claude-agent-sdk-darwin-arm64";
  const vendor = `Resources/koto-machine/app/node_modules/.pnpm/@anthropic-ai+${sdk}@0.3.340/node_modules/@anthropic-ai/${sdk}/claude`;
  const paths = [
    [`${framework}/Helpers/app_shim_loader`, "UT6A2M8G3J"],
    [`${framework}/Libraries/libffmpeg.dylib`, "UT6A2M8G3J"],
    ["Resources/koto-machine/app/other/claude", "UT6A2M8G3J"],
    [vendor, "Q6L2SF6YDW"],
  ] as const;
  let rejected = "";
  let runtime = true;
  const seen = new Set<string>();
  tools.mockImplementation(async (_tool: string, args: string[]) => {
    const file = args.at(-1);
    if (file?.includes("vendor-alias/")) throw Error("duplicate vendor inspection");
    const match = paths.find(([name]) => file === join(contents, name));
    if (match && args.includes("--verify")) {
      const [name, team] = match;
      const requirement = args.join(" ");
      if (
        !requirement.includes(team) ||
        (name === vendor && !requirement.includes('identifier "com.anthropic.claude-code"'))
      )
        throw Error("wrong policy");
      seen.add(name);
      if (name === rejected && runtime) throw Error("wrong signer");
    }
    if (_tool === "/usr/bin/lipo") return { stdout: "arm64 x86_64" };
    const flags =
      !runtime && match?.[0] === rejected && (!file?.endsWith(".dylib") || args.includes("x86_64"))
        ? "0x0(none)"
        : "0x10000(runtime)";
    const stdout =
      args[1] === "CFBundleExecutable"
        ? "KotoMac"
        : args[1] === "CFBundleIdentifier"
          ? "dev.koto.mac"
          : "1.0.1";
    return { stdout, stderr: `CodeDirectory v=20500 flags=${flags}\nCDHash=${"a".repeat(40)}\n` };
  });
  try {
    for (const item of [
      "MacOS/KotoMac",
      "Library/LaunchAgents/dev.koto.machine.plist",
      "Resources/koto-native.node",
      "Resources/koto-machine/bin/node",
      "Resources/koto-machine/koto-machine-launcher",
      "Resources/koto-machine/app/apps/machine/src/cli.ts",
      ...paths.map(([name]) => name),
    ]) {
      const path = join(contents, item);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, Buffer.from(item.endsWith(".dylib") ? "cafebabe" : "cffaedfe", "hex"), {
        mode: 0o600,
      });
    }
    mkdirSync(join(contents, "Frameworks/Helper.app"));
    symlinkSync(dirname(join(contents, vendor)), join(contents, "vendor-alias"));
    const inspect = bundleInspector();
    await inspect(root);
    expect(seen).toEqual(new Set(paths.map(([name]) => name)));
    for (const [name] of paths) {
      rejected = name;
      runtime = true;
      await expect(inspect(root)).rejects.toThrow("wrong signer");
      runtime = false;
      await expect(bundleInspector()(root)).rejects.toThrow();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
