import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AntigravityHarnessAdapter } from "./harness/antigravity-adapter.ts";
import { CursorHarnessAdapter } from "./harness/cursor-adapter.ts";
import { createFakeCursorSdk } from "./harness/fake-cursor-sdk.ts";
import { generateSessionTitle } from "./session-title.ts";

describe("session title generation", () => {
  const dirs: string[] = [];

  afterEach(() => {
    while (dirs.length > 0) {
      const dir = dirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  it("extracts title when the model wraps JSON in markdown code fences", async () => {
    const controller = new AbortController();
    const title = await generateSessionTitle(
      async () => '```json\n{"title": "优化按钮置灰、上下文样式与列表识别"}\n```\n',
      "$grill-with-docs 现在我想来优化以下问题",
      undefined,
      controller,
    );
    expect(title).toBe("优化按钮置灰、上下文样式与列表识别");
  });

  it("invokes Antigravity CLI via stream-json stdin and parses NDJSON result", async () => {
    const dir = mkdtempSync(join(tmpdir(), "koto-agy-title-test-"));
    dirs.push(dir);
    const fakeAgy = join(dir, "fake-agy.mjs");
    writeFileSync(
      fakeAgy,
      `#!${process.execPath}
import { readFileSync } from "node:fs";
const args = process.argv.slice(2);
if (args.includes("--print")) {
  console.error('Error: --print took next flag as prompt');
  process.exit(1);
}
const inputFmtIdx = args.indexOf("--input-format");
const outputFmtIdx = args.indexOf("--output-format");
if (inputFmtIdx < 0 || args[inputFmtIdx + 1] !== "stream-json" || outputFmtIdx < 0 || args[outputFmtIdx + 1] !== "stream-json") {
  console.error("missing stream-json flags:", args);
  process.exit(1);
}
const stdin = readFileSync(0, "utf8").trim();
const payload = JSON.parse(stdin);
if (payload.event !== "user" || typeof payload.message?.content !== "string") {
  console.error("invalid stream-json input:", payload);
  process.exit(1);
}
console.log(JSON.stringify({ event: "init", conversation_id: "c1" }));
console.log(JSON.stringify({
  event: "result",
  result: {
    status: "SUCCESS",
    response: '\`\`\`json\\n{"title":"自动标题测试"}\\n\`\`\`\\n',
  },
}));
`,
      "utf8",
    );
    chmodSync(fakeAgy, 0o755);

    const adapter = new AntigravityHarnessAdapter({
      command: fakeAgy,
      args: ["acp"],
    });
    const controller = new AbortController();
    const title = await generateSessionTitle(
      adapter.generateTitle.bind(adapter),
      "测试自动重命名",
      "gemini-4-neon",
      controller,
    );
    expect(title).toBe("自动标题测试");
  });

  it("generates a session title via CursorHarnessAdapter worker textGenerate and falls back cleanly on abort/error", async () => {
    const dir = mkdtempSync(join(tmpdir(), "koto-cursor-title-test-"));
    dirs.push(dir);
    const fake = createFakeCursorSdk({
      textGenerateHandler: async (input) => {
        if (input.prompt.includes("TRIGGER_ERROR")) {
          return { id: "err-1", status: "error", error: { message: "transient failure" } };
        }
        return {
          id: "ok-1",
          status: "finished",
          result: '```json\n{"title": "重构 Grok Build 用量与标题"}\n```',
        };
      },
    });
    const adapter = new CursorHarnessAdapter({
      authPath: join(dir, "cursor-auth.json"),
      store: fake.store,
      workerClient: fake.workerClient,
    });
    try {
      const okController = new AbortController();
      const title = await generateSessionTitle(
        adapter.generateTitle.bind(adapter),
        "请帮我重构 Grok Build 的订阅用量与自动标题",
        "grok-code",
        okController,
      );
      expect(title).toBe("重构 Grok Build 用量与标题");
      expect(fake.textGenerateCalls[0]?.model).toEqual({ id: "grok-code" });

      // Error status returns undefined cleanly
      const errController = new AbortController();
      const errTitle = await generateSessionTitle(
        adapter.generateTitle.bind(adapter),
        "TRIGGER_ERROR",
        "grok-code",
        errController,
      );
      expect(errTitle).toBeUndefined();

      // Pre-aborted controller returns undefined without invoking worker
      const abortedController = new AbortController();
      abortedController.abort();
      const countBefore = fake.textGenerateCalls.length;
      const abortedTitle = await generateSessionTitle(
        adapter.generateTitle.bind(adapter),
        "已取消的请求",
        "grok-code",
        abortedController,
      );
      expect(abortedTitle).toBeUndefined();
      expect(fake.textGenerateCalls.length).toBe(countBefore);
    } finally {
      await adapter.dispose();
    }
  });
});
