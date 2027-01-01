import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { BinaryReader, readPdfRange } from "./binary-reader.tsx";

it("offers native controls without autoplay only for approved media URLs", () => {
  const url = "koto-preview://document/" + crypto.randomUUID();
  function render(kind: "audio" | "video", src = url) {
    return renderToStaticMarkup(
      createElement(BinaryReader, {
        line: 1,
        onLine: () => {},
        doc: {
          kind,
          url: src,
          path: "Demo",
          mime: kind === "video" ? "video/mp4" : "audio/mpeg",
          byteLength: 100,
          revision: "1",
        },
      }),
    );
  }
  for (const kind of ["video", "audio"] as const) {
    const html = render(kind);
    expect(html).toContain("<" + kind);
    expect(html).toContain("controls");
    expect(html).toContain('preload="metadata"');
    expect(html).not.toMatch(/autoplay/i);
    expect(render(kind, "file:///test.mp4")).not.toContain("<" + kind);
  }
});

it("requests just the needed PDF bytes and refuses an unbounded server response", async () => {
  const signal = new AbortController().signal;
  const url = "koto-preview://document/" + crypto.randomUUID();
  const bytes = await readPdfRange(url, 123, 126, 1000, signal, async (_, init) => {
    expect(new Headers(init?.headers).get("range")).toBe("bytes=123-125");
    return new Response("abc", {
      status: 206,
      headers: {
        "Content-Range": "bytes 123-125/1000",
        "Content-Type": "application/pdf",
        "Content-Length": "3",
      },
    });
  });
  expect(new TextDecoder().decode(bytes)).toBe("abc");
  await expect(
    readPdfRange(url, 123, 126, 1000, signal, async () => new Response("abc")),
  ).rejects.toThrow();
});

it("opens SVG in static preview while honoring source line navigation", async () => {
  const { resolveInitialMode } = await import("./file-reader.tsx");
  expect(resolveInitialMode("icon.svg", 1, undefined, undefined, undefined)).toBe("preview");
  expect(resolveInitialMode("icon.svg", 2, undefined, undefined, undefined)).toBe("source");
});
