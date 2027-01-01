import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { AcpHarnessAdapter } from "./acp-adapter.ts";
import { AntigravityHarnessAdapter } from "./antigravity-adapter.ts";
import { ClaudeHarnessAdapter } from "./claude-adapter.ts";
import { CodexHarnessAdapter } from "./codex-adapter.ts";
import { CursorHarnessAdapter } from "./cursor-adapter.ts";
import { createFakeClaudeSdk } from "./fake-claude-sdk.ts";
import { createFakeCursorSdk } from "./fake-cursor-sdk.ts";

const targets = ["codex", "claude", "acp", "agy", "cursor"] as const;
async function connect(target: (typeof targets)[number], flag?: string) {
  const sdk = createFakeClaudeSdk();
  const cursorDir = target === "cursor" ? mkdtempSync(join(tmpdir(), "koto-mcp-cursor-")) : "";
  if (cursorDir) {
    onTestFinished(() => rmSync(cursorDir, { recursive: true, force: true }));
  }
  const cursorSdk = createFakeCursorSdk({
    ...(flag === "--reject-mcp" ? { blockedMcpServers: ["koto"] } : {}),
  });
  const options = {
    command: process.execPath,
    args: [
      `${import.meta.dirname}/fake-${target === "codex" ? "codex" : "acp"}-server.mjs`,
      ...(flag ? [flag] : []),
    ],
  };
  const adapter =
    target === "codex"
      ? new CodexHarnessAdapter(options)
      : target === "claude"
        ? new ClaudeHarnessAdapter({
            queryFn: (params) => {
              if ((flag === "--recover" || flag === "--reject-mcp") && params.options?.mcpServers)
                throw new TypeError("Invalid mcpServers");
              const query = sdk.queryFn(params);
              if (flag === "--recover") {
                query.setMcpServers = async (servers) => {
                  if (params.options) params.options.mcpServers = servers;
                  return { added: Object.keys(servers), removed: [], errors: {} };
                };
              }
              return query;
            },
          })
        : target === "cursor"
          ? new CursorHarnessAdapter({
              authPath: join(cursorDir, "cursor-auth.json"),
              store: cursorSdk.store,
              workerClient: cursorSdk.workerClient,
              userHome: cursorDir,
            })
          : target === "agy"
            ? new AntigravityHarnessAdapter(options)
            : new AcpHarnessAdapter({ ...options, harnessId: "acp" });
  onTestFinished(() => adapter.dispose());
  let online = true;
  let dynamic = false;
  const input = {
    sessionId: "mcp",
    cwd: process.cwd(),
    runtimeMode: target === "cursor" ? "auto" : "approval-required",
    interactionMode: "default",
    runtimeContext: { stable: "host", dynamic: "branch" },
    kotoMcp: {
      command: "node",
      args: Array.of("bridge"),
      env: { KOTO_MCP_TOKEN: "private-token" },
      enableDynamicDiscovery: () => {
        dynamic = true;
      },
      instructions: () => (online ? (dynamic ? "Dynamic tools" : "Local tools") : undefined),
    },
  } as const;
  const { harnessSessionId } = await adapter.createSession(input);
  const session = { ...input, harnessSessionId };
  return {
    resume: () => adapter.resumeSession(session),
    async send(connected = true, prompt = "ECHO_RUNTIME") {
      online = connected;
      let text = "";
      const events: unknown[] = [];
      await adapter.prompt(
        { ...session, prompt },
        {
          onTextDelta: (t) => {
            text += t;
          },
          onThinkingDelta() {},
          onToolCall: (e) => events.push(e),
          onToolCallUpdate: (e) => events.push(e),
        },
      );
      const wire =
        target === "claude"
          ? {
              servers: Object.keys(sdk.capturedOptions.at(-1)?.mcpServers ?? {}),
              prompt: sdk.receivedPrompts.at(-1),
            }
          : target === "cursor"
            ? {
                servers: Object.keys(cursorSdk.sendCalls.at(-1)?.options?.mcpServers ?? {}),
                prompt: cursorSdk.sendCalls.at(-1)?.message,
              }
            : prompt.includes("PERMISSION")
              ? { text }
              : JSON.parse(text || "{}");
      return {
        servers: wire.servers ?? wire.extras?.servers,
        context: JSON.stringify(wire),
        events,
      };
    },
  };
}
it.each(targets)(
  "%s registers once per session and refreshes instructions as availability changes",
  async (target) => {
    const client = await connect(target);
    for (const connected of [true, false, true]) {
      const { servers, context } = await client.send(connected);
      expect(servers).toEqual([
        target === "claude" ? expect.stringMatching(/^koto_[a-f0-9]+$/) : "koto",
      ]);
      expect(context).toContain("branch");
      expect(context.includes("Local tools")).toBe(connected);
      expect(context).not.toContain("private-token");
    }
    await client.resume();
    expect((await client.send()).servers).toEqual([
      target === "claude" ? expect.stringMatching(/^koto_[a-f0-9]+$/) : "koto",
    ]);
  },
);
it.each(targets)(
  "%s reports direct or proxied query results without copying transcripts or cursors",
  async (target) => {
    const client = await connect(target);
    for (const failed of [false, true]) {
      const { events } = await client.send(true, `ECHO_RUNTIME KOTO_CALL ${failed ? "ERROR" : ""}`);
      expect(events.at(-1)).toMatchObject({
        status: failed ? "failed" : "completed",
        rawOutput: { result: expect.any(String) },
      });
      const serialized = JSON.stringify(events);
      expect(serialized).toContain("target-b");
      expect(serialized).toContain("koto_session_read");
      expect(serialized).not.toContain("private-");
    }
  },
);

it.each(targets)(
  "%s keeps host context when the client rejects MCP registration",
  async (target) => {
    const client = await connect(target, "--reject-mcp");
    const { servers, context } = await client.send();
    expect(servers).toEqual([]);
    expect(context).toContain("branch");
    expect(context).not.toContain("Local tools");
  },
);

it("leaves a user-provided Codex server named koto intact", async () => {
  const client = await connect("codex", "--user-koto");
  const { servers, context } = await client.send();
  expect(servers).toEqual([]);
  expect(context).not.toContain("Local tools");
  expect(JSON.stringify((await client.send(true, "ECHO_RUNTIME KOTO_CALL")).events)).toContain(
    "private-transcript",
  );
});

it("opts into dynamic discovery only when ACP declares support for tool list changes", async () => {
  const client = await connect("acp", "--koto-meta");
  expect((await client.send()).context).toContain("Dynamic tools");
});
it("approves only bound, structured ACP reads once, never a matching title", async () => {
  const client = await connect("acp");
  expect((await client.send(true, "PERMISSION LOCAL_READ")).context).toContain(
    "selected:allow_once",
  );
  for (const fake of ["TITLE", "OTHER", "UNKNOWN", "html_preview", "html_render"]) {
    expect((await client.send(true, `PERMISSION LOCAL_READ ${fake}`)).context).toContain(
      "selected:reject_once",
    );
  }
  expect((await client.send(false, "PERMISSION LOCAL_READ")).context).toContain(
    "selected:reject_once",
  );
});

it("Claude restores rejected startup registration in place via the live SDK", async () => {
  const client = await connect("claude", "--recover");
  const { context, servers } = await client.send();
  expect(servers).toHaveLength(1);
  expect(context).toContain("Local tools");
  expect((await client.send()).servers).toEqual(servers);
});

it("keeps HTML and screenshots out of ordinary tool logs, including partial updates", async () => {
  const { summarizeQueries } = await import("./koto-mcp.ts");
  const events: unknown[] = [];
  const callbacks = summarizeQueries(
    {
      onTextDelta() {},
      onThinkingDelta() {},
      onToolCall: (e) => events.push(e),
      onToolCallUpdate: (e) => events.push(e),
    },
    "koto",
  );
  callbacks.onToolCall({
    toolCallId: "preview",
    title: "mcp__koto__html_preview",
    status: "in_progress",
    rawInput: { html: "private-page" },
  });
  callbacks.onToolCallUpdate({
    toolCallId: "preview",
    status: "completed",
    rawOutput: { content: [{ type: "image", data: "private-shot" }] },
  });
  callbacks.onToolCall({
    toolCallId: "render",
    title: "html_render",
    status: "completed",
    rawInput: { server: "koto", tool: "html_render", arguments: { html: "private-page" } },
  });
  expect(JSON.stringify(events)).not.toContain("private-");
  expect(events).toMatchObject([
    { toolCallId: "preview", status: "in_progress" },
    { toolCallId: "preview", status: "completed" },
    { toolCallId: "render", status: "completed" },
  ]);
});
