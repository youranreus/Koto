import { expect, test } from "vitest";
import { parseCompletion } from "./access.ts";

test("completion only takes the current target and query, never a renderer path or RPC", () => {
  const query = { targetKey: "key", projectId: "p", sessionId: "s", kind: "file", query: "src" };
  expect(parseCompletion([query])).toEqual(query);
  for (const bad of [
    [{ ...query, cwd: "/" }],
    [{ ...query, kind: "project.files.search" }],
    [{ ...query, query: "a".repeat(201) }],
    [query, query],
  ])
    expect(() => parseCompletion(bad)).toThrow();
});
