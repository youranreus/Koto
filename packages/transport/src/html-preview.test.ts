import { expect, it } from "vitest";
import { collectHtmlResources } from "./html-preview.ts";

it("follows only referenced project assets relative to each document, once", async () => {
  const files: Record<string, string> = {
    "css/main.css": '@import "./extra.css"; .a{ background:url("../a%20b.png?a=1") }',
    "css/extra.css": "@font-face{src:url(./font.woff2)}",
    "css/font.woff2": "font",
    "a b.png": "image",
    "pages/app.js": 'import "./lib.js"',
    "pages/lib.js": "export default 2",
  };
  const html =
    '<link rel=stylesheet href=../css/main.css><script src=app.js></script><img src="../a%20b.png"><img src=https://cdn.test/a.png><!-- <img src=secret.png> --><a href=report.pdf>PDF</a>';
  const assets = await collectHtmlResources(html, "pages/home.html", async (path) =>
    Buffer.from(files[path]!),
  );
  expect(assets.map((a) => a.path).sort()).toEqual(Object.keys(files).sort());
  expect(assets.find((a) => a.mimeType === "font/woff2")?.base64).toBe("Zm9udA==");
});

it("rejects escaping paths before a read and enforces byte limits independently", async () => {
  const read = async () => {
    throw Error("unexpected read");
  };
  await expect(collectHtmlResources('<img src="%2e%2e/a.png">', "home.html", read)).rejects.toThrow(
    "项目",
  );
  const html = "é".repeat(1024 * 1024);
  expect(await collectHtmlResources(html, "index.html", read)).toEqual([]);
  await expect(collectHtmlResources(html + "x", "index.html", read)).rejects.toThrow("2 MiB");
  await expect(
    collectHtmlResources('<img src="a.png">', "index.html", async () =>
      Buffer.alloc(50 * 1024 * 1024),
    ),
  ).rejects.toThrow("50 MiB");
});

it("ignores examples inside CSS strings and includes SVG image references", async () => {
  const files = await collectHtmlResources(
    '<style>p:after{content:"url(ignored.png)"} @import url("real.css");</style><svg><image href="chart.png"/></svg>',
    "demo.html",
    async () => Buffer.from(""),
  );
  expect(files.map((asset) => asset.path).sort()).toEqual(["chart.png", "real.css"]);
});
