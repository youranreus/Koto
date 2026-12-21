import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { FileLocalStorage, type LocalRecord } from "./index.ts";

const record: LocalRecord = {
  version: 1,
  epochId: "epoch",
  project: {
    projectId: "p",
    machineId: "m",
    rootPath: "/repo",
    name: "repo",
    createdAt: "2026-12-15T00:00:00.000Z",
    updatedAt: "2026-12-15T00:00:00.000Z",
  },
};

test("private local state survives reopen, rejects damage and links without overwriting", ({
  onTestFinished,
}) => {
  const root = mkdtempSync(join(tmpdir(), "koto-core-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, "state");
  const file = join(path, "local.json");
  const store = new FileLocalStorage(path);
  expect(store.load()).toBeUndefined();
  store.save(record);
  expect(statSync(path).mode & 0o777).toBe(0o700);
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(new FileLocalStorage(path).load()).toEqual({ ...record, timelineVersion: 2 });
  chmodSync(file, 0o644);
  expect(() => store.load()).toThrow();
  chmodSync(file, 0o600);
  writeFileSync(file, "{");
  expect(() => store.load()).toThrow();
  expect(readFileSync(file, "utf8")).toBe("{");
  rmSync(file);
  symlinkSync(join(root, "missing"), file);
  expect(() => store.load()).toThrow();
  expect(() => store.save(record)).toThrow();
});
