import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { updateReceipt } from "./update-macos.ts";
import { preparedInspector } from "./update-preparation.ts";
import { enterWorkspace } from "./update-supervisor.ts";

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "koto-ready-")));
  const bundle = join(root, "KotoMac.app");
  mkdirSync(join(bundle, "Contents"), { recursive: true });
  writeFileSync(join(bundle, "Contents", "binary"), "one");
  return { root, bundle, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test("a moved bundle retains its check but an in-place nested edit invalidates it", async () => {
  const { root, bundle, cleanup } = fixture();
  try {
    const inspect = vi.fn(async () => ({ version: "1.2.3", payload: "p", seal: "s" }));
    const check = preparedInspector(inspect);
    await check(bundle);
    const moved = join(root, "moved.app");
    renameSync(bundle, moved);
    await check(moved);
    expect(inspect).toHaveBeenCalledOnce();
    writeFileSync(join(moved, "Contents", "binary"), "two");
    await check(moved);
    expect(inspect).toHaveBeenCalledTimes(2);
  } finally {
    cleanup();
  }
});
test("a change during inspection cannot authorize the modified bundle", async () => {
  const { bundle, cleanup } = fixture();
  try {
    const check = preparedInspector(async () => {
      writeFileSync(join(bundle, "Contents", "other"), "data");
      return { version: "1.2.3", payload: "p", seal: "s" };
    });
    await expect(check(bundle)).rejects.toThrow();
  } finally {
    cleanup();
  }
});
test("workspace access and a rollback claim are mutually exclusive", () => {
  const { root, cleanup } = fixture();
  try {
    const proof = "a".repeat(64);
    updateReceipt(root).save({
      version: "1.2.3",
      phase: "restarting",
      backup: ".koto-update-AbC123",
      proof,
    });
    enterWorkspace(root);
    const gate = join(root, proof + ".started");
    expect(readFileSync(gate, "utf8")).toBe("started");
    expect(() => writeFileSync(gate, "rollback", { flag: "wx" })).toThrow();
    writeFileSync(gate, "rollback");
    expect(() => enterWorkspace(root)).toThrow();
  } finally {
    cleanup();
  }
});
