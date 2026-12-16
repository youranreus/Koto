import { expect, it } from "vitest";
import { findDiagnosticLinks } from "./terminal-emulator.ts";

it("extracts diagnostic file paths with line and optional column numbers while ignoring web URLs", () => {
  expect(
    findDiagnosticLinks(
      "src/Reader.tsx:12:5 - error TS2345: see https://example.com:8080/docs and ./apps/desktop/src/shell.tsx:42",
    ),
  ).toEqual([
    { start: 1, end: 19, text: "src/Reader.tsx:12:5", href: "src/Reader.tsx:12" },
    {
      start: 75,
      end: 105,
      text: "./apps/desktop/src/shell.tsx:42",
      href: "./apps/desktop/src/shell.tsx:42",
    },
  ]);

  expect(findDiagnosticLinks("  at /workspace/koto/src/app.ts(18,3)")).toEqual([
    {
      start: 6,
      end: 37,
      text: "/workspace/koto/src/app.ts(18,3)",
      href: "/workspace/koto/src/app.ts:18",
    },
  ]);
});
