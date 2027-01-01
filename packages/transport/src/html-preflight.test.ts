import { existsSync } from "node:fs";
import { expect, it } from "vitest";
import { previewHtml } from "./html-snapshots.ts";

it.runIf(
  existsSync(
    process.env.KOTO_HTML_BROWSER ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  ),
)(
  "captures a sandboxed dark page, script errors and rejected requests",
  async () => {
    const result = await previewHtml({
      theme: "dark",
      width: 412,
      html: `<body style="margin:0">
 <div style="height:820px"></div>
 <img src="http://127.0.0.1:1234/private">
 <script>console.error("test:"+innerWidth+":"+matchMedia("(prefers-color-scheme: dark)").matches)</script>`,
    });
    expect(result).toMatchObject({
      structuredContent: {
        checked: true,
        errors: expect.arrayContaining(["test:412:true"]),
        missing: expect.arrayContaining(["http://127.0.0.1:1234/private"]),
      },
      content: expect.arrayContaining([
        expect.objectContaining({
          type: "image",
          mimeType: "image/png",
          data: expect.stringMatching(/^iVBOR/),
        }),
      ]),
    });
    expect((result.structuredContent as { height?: number })?.height).toBeGreaterThanOrEqual(820);
  },
  20000,
);
