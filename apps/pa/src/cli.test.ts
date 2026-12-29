import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

it("guides users without a gateway before submitting the pairing code", ({ onTestFinished }) => {
  const home = mkdtempSync(join(tmpdir(), "pa-"));
  onTestFinished(() => rmSync(home, { recursive: true, force: true }));
  expect(() =>
    execFileSync(
      process.execPath,
      ["apps/pa/src/cli.ts", "connect", "--hub", "https://example.invalid", "--code", "123456"],
      { env: { HOME: home }, stdio: "pipe" },
    ),
  ).toThrow(/hermes gateway run/);
});

it("rejects cleartext pairing outside loopback", () => {
  expect(() =>
    execFileSync(
      process.execPath,
      ["apps/pa/src/cli.ts", "connect", "--hub", "http://example.invalid", "--code", "123456"],
      { stdio: "pipe" },
    ),
  ).toThrow(/HTTPS/);
});
