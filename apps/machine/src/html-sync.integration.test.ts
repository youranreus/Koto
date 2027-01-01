import { rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hubSessionTranscriptResultSchema } from "@koto/protocol";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { expect, it, vi } from "vitest";
import { fixture } from "../../../tests/session-sync-fixture.ts";
import { createDefaultCodexCapabilities } from "./harness/codex-adapter.ts";

it("syncs a multi-chunk HTML page before its timeline event and serves it offline", {
  timeout: 45000,
}, async ({ onTestFinished }) => {
  vi.stubEnv("KOTO_HTML_TOOLS", "1");
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  const page = { title: "Demo", path: "index.html" };
  const html = '<img src="a.png">';
  const bytes = Buffer.alloc(
    process.env.KOTO_TEST_HTML_LIMIT ? 50 * 1024 * 1024 - Buffer.byteLength(html) : 1200000,
    123,
  );
  const rejected = Promise.withResolvers<unknown>();
  const published = Promise.withResolvers<string>();
  const { b, remote, streamId, auth } = await fixture(undefined, undefined, {
    harnessId: "codex",
    getDefaultCapabilities: createDefaultCodexCapabilities,
    async createSession() {
      return {
        harnessId: "codex",
        harnessSessionId: crypto.randomUUID(),
        capabilities: createDefaultCodexCapabilities(),
      };
    },
    async resumeSession() {
      throw Error();
    },
    async prompt({ kotoMcp }) {
      const client = new Client({ name: "test", version: "1" });
      try {
        if (!kotoMcp) throw Error();
        await client.connect(new StdioClientTransport(kotoMcp));
        rejected.resolve(
          await client.callTool({
            name: "html_render",
            arguments: { ...page, path: "escape.html" },
          }),
        );
        const reply = await client.callTool({ name: "html_render", arguments: page });
        published.resolve((reply.structuredContent as { snapshotId: string }).snapshotId);
      } catch (error) {
        published.reject(error);
      } finally {
        await client.close();
      }
      return { stopReason: "end_turn" };
    },
    async cancel() {},
    async unloadSession() {},
    isSessionLoaded() {
      return true;
    },
    async dispose() {},
  });
  writeFileSync(join(b.project, "index.html"), html);
  writeFileSync(join(b.project, "escape.html"), '<img src="escape.png">');
  writeFileSync(join(b.project, "a.png"), bytes);
  writeFileSync(join(b.project, "unused.png"), "private");
  writeFileSync(join(b.project, "..", "outside.png"), "secret");
  symlinkSync("../outside.png", join(b.project, "escape.png"));
  await b.local.request(
    "session.prompt",
    { sessionId: streamId, prompt: "show" },
    crypto.randomUUID(),
  );
  const snapshotId = await published.promise;
  expect(await rejected.promise).toMatchObject({ isError: true });
  rmSync(join(b.project, "index.html"));
  rmSync(join(b.project, "a.png"));
  const params = { sessionId: streamId, snapshotId, offset: 0 };
  const local = await b.local.request("html.snapshot.chunk", params);
  await expect
    .poll(() => remote.request("html.snapshot.chunk", params), { timeout: 20000 })
    .toEqual(local);
  const readRefs = async () =>
    hubSessionTranscriptResultSchema
      .parse(
        await auth.services?.request("hub.session.transcript", {
          sessionId: streamId,
          afterSeq: 0,
          limit: 30,
        }),
      )
      .entries.filter((e) => e.event === "session.tool_call")
      .map((e) => e.payload.toolCall);
  await expect
    .poll(readRefs)
    .toMatchObject([{ kind: "html_render", rawOutput: { snapshotId, title: "Demo" } }]);
  await b.machine.shutdown({ drainTimeoutMs: 1000 });
  expect(await readRefs()).toMatchObject([
    { kind: "html_render", rawOutput: { snapshotId, title: "Demo" } },
  ]);
  const buffers: Buffer[] = [];
  for (let offset = 0; ; ) {
    const chunk = (await remote.request("html.snapshot.chunk", { ...params, offset })) as {
      size: number;
      data: string;
    };
    const data = Buffer.from(chunk.data, "base64");
    buffers.push(data);
    offset += data.length;
    if (offset === chunk.size) break;
  }
  expect(JSON.parse(Buffer.concat(buffers).toString())).toMatchObject({
    html,
    resources: [{ path: "a.png", base64: bytes.toString("base64") }],
  });
});
