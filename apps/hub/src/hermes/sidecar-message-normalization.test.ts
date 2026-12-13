import { describe, expect, it } from "vitest";
import { normalizeMindHistoryMessage, stripInjectedMindContextBlock } from "./sidecar-service.ts";

describe("Hub Mind history message normalization (#65)", () => {
  const fallbackIso = "2026-12-13T05:00:00.000Z";

  describe("stripInjectedMindContextBlock", () => {
    it("leaves plain user messages untouched", () => {
      const plain = "帮我检查一下今天的构建状态";
      expect(stripInjectedMindContextBlock(plain)).toBe(plain);
    });

    it("leaves inline mentions of the header string untouched when not at the start", () => {
      const inline = "Why does [Koto Focused Context References] appear in logs?";
      expect(stripInjectedMindContextBlock(inline)).toBe(inline);
    });

    it("strips a single-line or multi-line injected context block and preserves multi-paragraph user text", () => {
      const injected = [
        "[Koto Focused Context References]",
        "The user attached or pinned the following cross-machine Koto objects for this turn:",
        "- [project | pinned] Koto (koto://machine/m1/project/p1)",
        "  machine:MacBook (online) | root:/Users/dev/Koto",
        '- [session | referenced] "Fix UI" (koto://machine/m1/project/p1/session/s1)',
        "  Status: idle | Harness: claude",
        "",
        "帮我总结一下当前进度",
        "",
        "顺便列出下一步计划",
      ].join("\n");

      expect(stripInjectedMindContextBlock(injected)).toBe(
        "帮我总结一下当前进度\n\n顺便列出下一步计划",
      );
    });

    it("handles CRLF line endings cleanly", () => {
      const injected =
        "[Koto Focused Context References]\r\nThe user attached or pinned:\r\n- [machine | pinned] Mac\r\n\r\n你好";
      expect(stripInjectedMindContextBlock(injected)).toBe("你好");
    });
  });

  describe("normalizeMindHistoryMessage", () => {
    it("strips injected context block only for user messages", () => {
      const injectedContent = [
        "[Koto Focused Context References]",
        "The user attached or pinned the following cross-machine Koto objects for this turn:",
        "- [machine | pinned] Mac (koto://machine/m1)",
        "",
        "列出所有项目",
      ].join("\n");

      const userMsg = normalizeMindHistoryMessage(
        "sess-1",
        {
          id: "m-1",
          role: "user",
          content: injectedContent,
          timestamp: fallbackIso,
        },
        0,
        fallbackIso,
      );
      expect(userMsg.role).toBe("user");
      expect(userMsg.text).toBe("列出所有项目");

      const assistantMsg = normalizeMindHistoryMessage(
        "sess-1",
        {
          id: "m-2",
          role: "assistant",
          content: injectedContent,
          timestamp: fallbackIso,
        },
        1,
        fallbackIso,
      );
      expect(assistantMsg.role).toBe("assistant");
      expect(assistantMsg.text).toBe(injectedContent);
    });

    it("resolves toolName using tool_name ?? name ?? tool fallback for tool messages", () => {
      const fromToolName = normalizeMindHistoryMessage(
        "sess-1",
        { id: "t-1", role: "tool", tool_name: "koto_list_projects", content: "ok" },
        0,
        fallbackIso,
      );
      expect(fromToolName.toolName).toBe("koto_list_projects");

      const fromName = normalizeMindHistoryMessage(
        "sess-1",
        { id: "t-2", role: "tool", name: "koto_get_diff", content: "ok" },
        1,
        fallbackIso,
      );
      expect(fromName.toolName).toBe("koto_get_diff");

      const fromTool = normalizeMindHistoryMessage(
        "sess-1",
        { id: "t-3", role: "tool", tool_name: "", tool: "web_search", content: "ok" },
        2,
        fallbackIso,
      );
      expect(fromTool.toolName).toBe("web_search");

      const userWithName = normalizeMindHistoryMessage(
        "sess-1",
        { id: "u-1", role: "user", name: "alice", content: "hi" },
        3,
        fallbackIso,
      );
      expect(userWithName.toolName).toBeUndefined();
    });
  });
});
