import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { syncPlugin } from "./context.ts";

const home = mkdtempSync(join(tmpdir(), "koto-pa-plugin-"));
const plugin = join(home, "plugins/koto-context");
afterEach(() => rmSync(home, { recursive: true, force: true }));

it("updates a managed plugin, retries a failed reload and skips identical files", async () => {
  mkdirSync(plugin, { recursive: true });
  writeFileSync(join(plugin, ".koto-pa"), "");
  writeFileSync(join(plugin, "__init__.py"), "old");
  const reload = vi.fn(async () => {}).mockRejectedValueOnce(new Error("offline"));
  await expect(syncPlugin(home, reload, false)).rejects.toThrow("offline");
  await syncPlugin(home, reload, false);
  await syncPlugin(home, reload, false);
  expect(reload).toHaveBeenCalledTimes(2);
  for (const file of ["__init__.py", "plugin.yaml"]) {
    expect(readFileSync(join(plugin, file))).toEqual(
      readFileSync(join(import.meta.dirname, "koto-context", file)),
    );
  }
});

it("preserves an unmanaged extension during startup and pairing", async () => {
  mkdirSync(plugin, { recursive: true });
  writeFileSync(join(plugin, "__init__.py"), "external");
  const reload = vi.fn(async () => {});
  await syncPlugin(home, reload, false);
  await expect(syncPlugin(home, reload, true)).rejects.toThrow("同名");
  expect(readFileSync(join(plugin, "__init__.py"), "utf8")).toBe("external");
  expect(reload).not.toHaveBeenCalled();
});
