import { describe, expect, it } from "vitest";
import { parseMacOsVmStatUsedBytes } from "./metrics-monitor.js";

describe("parseMacOsVmStatUsedBytes", () => {
  it("computes macOS Activity Monitor memory used (App + Wired + Compressed) excluding file cache", () => {
    const sample = [
      "Mach Virtual Memory Statistics: (page size of 16384 bytes)",
      "Pages free:                                    74272.",
      "Pages active:                                 706529.",
      "Pages inactive:                               713190.",
      "Pages wired down:                             364544.",
      "Pages purgeable:                               37867.",
      "File-backed pages:                            543058.",
      "Anonymous pages:                              877712.",
      "Pages occupied by compressor:                 447524.",
    ].join("\n");

    const totalBytes = 38_654_705_664; // 36 GiB
    const used = parseMacOsVmStatUsedBytes(sample, totalBytes);
    // (877712 - 37867 + 364544 + 447524) * 16384 = 27,064,942,592 (~25.2 GiB / 36 GiB = 70%)
    expect(used).toBe(27_064_942_592);
  });

  it("returns null on unparseable output so caller falls back safely", () => {
    expect(parseMacOsVmStatUsedBytes("invalid", 1024)).toBeNull();
  });
});
