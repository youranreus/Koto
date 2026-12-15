import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { audit, expectUnnotarized } from "../deploy/scripts/desktop-release.ts";

const command = vi.hoisted(() =>
  vi.fn<(tool: string, args: string[]) => { stdout: string; stderr: string }>(),
);
vi.mock("node:child_process", async (importOriginal) => {
  const { promisify } = await import("node:util");
  return {
    ...(await importOriginal<typeof import("node:child_process")>()),
    execFile: Object.assign(
      () => {
        throw Error();
      },
      { [promisify.custom]: async (tool: string, args: string[]) => command(tool, args) },
    ),
  };
});
const arch = process.arch === "arm64" ? "arm64" : "x86_64";
let root: string;
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  command.mockReset();
});
function bundle(failure = "") {
  root = realpathSync(mkdtempSync(join(tmpdir(), "koto-audit-")));
  const machine = "Resources/koto-machine";
  for (const name of [
    "MacOS/KotoMac",
    "Resources/koto-native.node",
    `${machine}/bin/node`,
    `${machine}/koto-machine-launcher`,
    `${machine}/app/apps/machine/src/cli.ts`,
    "Library/LaunchAgents/dev.koto.machine.plist",
    "Frameworks/Electron Framework.framework/Electron Framework",
    "Frameworks/Helper.app/helper",
    `${machine}/app/hidden`,
  ]) {
    const file = join(root, "Contents", name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, Buffer.from("feedfacf", "hex"));
  }
  writeFileSync(
    join(root, "Contents", machine, "manifest.json"),
    JSON.stringify({ version: "1.0.0", platform: "darwin", arch, nodeVersion: "26.1.0" }),
  );
  command.mockImplementation((tool, args) => {
    const hidden = args.at(-1)?.endsWith("/hidden");
    if (tool.endsWith("plutil"))
      return {
        stdout:
          (
            {
              CFBundleIdentifier: "dev.koto.mac",
              CFBundleExecutable: "KotoMac",
              CFBundleShortVersionString: "1.2.3",
            } as Record<string, string>
          )[args[1] ?? ""] ?? "",
        stderr: "",
      };
    if (tool.endsWith("lipo"))
      return { stdout: hidden && failure === "arch" ? "i386" : arch, stderr: "" };
    if (tool.endsWith("codesign"))
      return {
        stdout: "",
        stderr:
          "CDHash=" +
          "1".repeat(40) +
          "\nCodeDirectory flags=runtime\n" +
          (hidden && failure === "timestamp" ? "Timestamp=none" : "Timestamp=Dec 16, 2026"),
      };
    throw Error(tool);
  });
  return root;
}
test.each([
  ["arch", /missing architecture .*hidden/],
  ["timestamp", /missing timestamp .*hidden/],
] as const)("rejects a nested Mach-O with invalid %s", async (reason, rejection) => {
  await expect(audit("signed", bundle(reason), "1.2.3", "1.0.0")).rejects.toThrow(rejection);
});

test("reuse requires an approved payload from a notarized earlier release and identical output", async () => {
  const app = bundle();
  const approved = await audit("signed", app, "1.2.3", "1.0.0");
  await expect(audit("source", app, "1.2.4", "1.0.0", approved.payload)).rejects.toThrow(/spctl/);
  const tools = command.getMockImplementation();
  if (!tools) throw Error();
  command.mockImplementation((tool, args) =>
    tool.endsWith("spctl") ? { stdout: "", stderr: "" } : tools(tool, args),
  );
  expect(await audit("source", app, "1.2.4", "1.0.0", approved.payload)).toEqual(approved);
  await expect(audit("source", app, "1.2.3", "1.0.0", approved.payload)).rejects.toThrow();
  await expect(audit("source", app, "1.2.4", "1.0.1", approved.payload)).rejects.toThrow();
  await expect(audit("source", app, "1.2.4", "1.0.0", "0".repeat(64))).rejects.toThrow();
  writeFileSync(join(app, "Contents/Resources/koto-machine/new"), "drift");
  await expect(audit("signed", app, "1.2.3", "1.0.0", approved.payload)).rejects.toThrow();
});

function historicalSample(failure = "") {
  const app = bundle();
  const tools = command.getMockImplementation();
  if (!tools) throw Error();
  command.mockImplementation((tool, args) => {
    if (!tool.endsWith("spctl")) return tools(tool, args);
    if (failure === "accepted") return { stdout: "", stderr: "" };
    if (failure === "tool") throw Error("access denied");
    const source =
      args.includes("-vvv") && failure !== "other" ? "source=Unnotarized Developer ID\n" : "";
    throw Object.assign(Error("rejected"), {
      cmd: [tool, ...args].join(" "),
      code: failure === "exit" ? 1 : 3,
      stderr: `${app}: rejected\n${source}`,
    });
  });
  return expectUnnotarized(app, "1.2.3", "1.0.0");
}

test("historical sample requires Gatekeeper rejection confirmed as unnotarized", async () => {
  await expect(historicalSample()).resolves.toContain("Unnotarized Developer ID");
});

test.each(["tool", "exit", "other", "accepted"])(
  "historical sample fails on unexpected Gatekeeper result %s",
  async (result) => {
    await expect(historicalSample(result)).rejects.toThrow();
  },
);
