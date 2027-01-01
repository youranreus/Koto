import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { expect, it, vi } from "vitest";
import { fixture } from "../../../tests/session-sync-fixture.ts";
import { createDefaultCodexCapabilities } from "./harness/codex-adapter.ts";

it("syncs a multi-chunk HTML page before its timeline event and serves it offline", async ({
  onTestFinished,
}) => {
  vi.stubEnv("KOTO_HTML_TOOLS", "1");
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  const page = { title: "Demo", html: "x".repeat(1200000) };
  const published = Promise.withResolvers<string>();
  const { b, remote, streamId } = await fixture(undefined, undefined, {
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
  await b.local.request(
    "session.prompt",
    { sessionId: streamId, prompt: "show" },
    crypto.randomUUID(),
  );
  const snapshotId = await published.promise;
  const params = { sessionId: streamId, snapshotId, offset: 0 };
  const local = await b.local.request("html.snapshot.chunk", params);
  await expect
    .poll(() => remote.request("html.snapshot.chunk", params), { timeout: 3500 })
    .toEqual(local);
  await b.machine.shutdown({ drainTimeoutMs: 1000 });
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
  expect(JSON.parse(Buffer.concat(buffers).toString())).toMatchObject(page);
});
