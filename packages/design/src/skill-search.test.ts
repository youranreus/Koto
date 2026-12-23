import { expect, test } from "vitest";
import type { Completion } from "./composer.tsx";
import { filterSkills } from "./skill-search.ts";

test("skill search ranks names before descriptions and prefers project skills on ties", () => {
  const items: Completion[] = [
    { label: "a", token: "$a", detail: "review", scope: "project" },
    { label: "review-extra", token: "$review-extra", scope: "user" },
    { label: "review-project", token: "$review-project", scope: "project" },
    { label: "review", token: "$review", scope: "user" },
    { label: "check", token: "$check", displayName: "代码审查" },
  ];
  expect(filterSkills(items, "skill:REVIEW").map((item) => item.token)).toEqual([
    "$review",
    "$review-project",
    "$review-extra",
    "$a",
  ]);
  expect(filterSkills(items, "审查")).toEqual([items[4]]);
  expect(filterSkills(items, "missing")).toEqual([]);
});

test("clearing a query restores the full catalog including matches beyond the first 50", () => {
  const items = Array.from({ length: 65 }, (_, i) => ({
    label: `tool-${i}`,
    token: `$tool-${i}`,
    detail: "x".repeat(170) + (i === 64 ? "needle" : ""),
  }));
  expect(filterSkills(items, "needle")).toEqual([items[64]]);
  expect(filterSkills(items, "")).toHaveLength(65);
});
