import { expect, it } from "vitest";
import { HtmlStore } from "./html-store.ts";

it("issues isolated, revocable HTML URLs, injects theme before author CSS without head and serves only the document assets", async () => {
  const store = new HtmlStore();
  const url = store.open(
    {
      title: "test",
      html: '<!DOCTYPE html><html lang="zh"><body><style>body{color:red}</style></body></html>',
      entry: "pages/a.html",
      resources: [{ path: "a.js", base64: "MQ==", mimeType: "text/javascript" }],
    },
    "dark",
  );
  const page = store.serve(new Request(url));
  expect(page.headers.get("Content-Security-Policy")).toContain("sandbox allow-scripts");
  const text = await page.text();
  expect(text).toContain('lang="zh" data-theme="dark"');
  expect(text.indexOf("--koto-preview-bg")).toBeGreaterThan(0);
  expect(text.indexOf("--koto-preview-bg")).toBeLessThan(text.indexOf("body{color:red}"));
  expect(await store.serve(new Request(new URL("../a.js?v=1", url))).text()).toBe("1");
  expect(store.serve(new Request(new URL("../b.js", url))).ok).toBe(false);
  expect(store.allows(url, "https://cdn.test/a", "script")).toBe(true);
  expect(store.allows(url, "koto-app://desktop/index.html", "xhr")).toBe(false);
  expect(store.allows(url, "https://cdn.test/a", "subFrame")).toBe(false);
  store.close(url);
  expect(store.serve(new Request(url)).ok).toBe(false);
});
