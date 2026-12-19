import { expect, test } from "vitest";
import { validateVersion } from "../deploy/scripts/release.ts";

test("only fresh desktop versions can be released", () => {
  const tags = ["hub-v9.0.0", "v1.9.1", "v1.8.0"];
  expect(() => validateVersion("1.10.0", tags)).not.toThrow();
  for (const version of ["0.0.0", "1.9.1", "1.9.0", "1.09.2", "../dev", "1.10.0-rc"])
    expect(() => validateVersion(version, tags)).toThrow();
});
