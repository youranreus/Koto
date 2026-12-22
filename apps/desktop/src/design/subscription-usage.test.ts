import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { UsageSection } from "./subscription-usage.tsx";

it("prioritizes the selected model and keeps stale readings visibly dated", () => {
  const html = renderToStaticMarkup(
    createElement(UsageSection, {
      model: "claude-opus",
      retry: () => {},
      usage: {
        status: "failed",
        updatedAt: 10000,
        windows: [
          { id: "a", group: "Gemini", usedPercent: 30 },
          {
            id: "b",
            group: "Claude 和 GPT",
            modelFamilies: ["claude", "gpt"],
            windowDurationMins: 300,
            usedPercent: 95,
            resetsAt: "2026-12-24T00:00:00Z",
          },
        ],
      },
    }),
  );
  expect(html).toContain("Claude 和 GPT");
  expect(html).toContain("Gemini");
  expect(html.indexOf("Claude")).toBeLessThan(html.indexOf("Gemini"));
  expect(html).toContain("95%");
  expect(html).toContain("暂无重置时间");
  expect(html).toContain(" 重置");
  expect(html).toContain("更新于");
  expect(html).toContain("is-danger");
});
