import { expect, test } from "vitest";
import { signingIdentity, validateVersion } from "../deploy/scripts/release.ts";

test("only fresh desktop versions can be released", () => {
  const tags = ["hub-v9.0.0", "v1.9.1", "v1.8.0"];
  expect(() => validateVersion("1.10.0", tags)).not.toThrow();
  for (const version of ["0.0.0", "1.9.1", "1.9.0", "1.09.2", "../dev", "1.10.0-rc"])
    expect(() => validateVersion(version, tags)).toThrow();
});

test("release selects only an unambiguous valid team identity", () => {
  const first = "Developer ID Application: One (UT6A2M8G3J)";
  const second = "Developer ID Application: Two (UT6A2M8G3J)";
  const row = (id: string, name: string) => `  1) ${id.repeat(40)} "${name}"`;
  const list = [
    row("A", first),
    row("A", first),
    row("B", first.replace("UT6A2M8G3J", "OTHER")),
    row("C", first.replace("Application", "Installer")),
  ].join("\n");
  expect(signingIdentity(list)).toBe(first);
  expect(() => signingIdentity("", first)).toThrow();
  expect(() => signingIdentity(list, second)).toThrow();
  const multiple = `${list}\n${row("D", second)}`;
  expect(() => signingIdentity(multiple)).toThrow();
  expect(signingIdentity(multiple, second)).toBe(second);
  expect(() => signingIdentity(`${list}\n${row("D", first)}`, first)).toThrow();
});
