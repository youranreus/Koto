import { expect, it } from "vitest";
import { renderSource } from "./source.ts";

it.each([
  ["main.swift", "let n = 2"],
  ["config.json", '{"key": true}'],
  ["deploy.yaml", "name: value"],
])("highlights an offline source page with absolute line numbers in %s", async (path, line) => {
  const html = await renderSource(path, `${line}\n<script>alert(1)</script>`, 402);
  expect(html).toContain("--diffs-token-light");
  expect(html).toContain("--diffs-token-dark");
  expect(html).toContain('data-line="402"');
  expect(html).toContain(">403</span>");
  expect(html).not.toContain("<script>");
});
