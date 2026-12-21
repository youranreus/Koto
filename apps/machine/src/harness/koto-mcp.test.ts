import { expect, it, onTestFinished } from "vitest";
import { AcpHarnessAdapter } from "./acp-adapter.ts";
import { AntigravityHarnessAdapter } from "./antigravity-adapter.ts";
import { ClaudeHarnessAdapter } from "./claude-adapter.ts";
import { CodexHarnessAdapter } from "./codex-adapter.ts";
import { createFakeClaudeSdk } from "./fake-claude-sdk.ts";

const targets = ["codex", "claude", "acp", "agy"] as const;
async function connect(target: (typeof targets)[number], flag?: string) {
  const sdk = createFakeClaudeSdk();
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
              if (flag === "--reject-mcp" && params.options?.mcpServers)
                throw new TypeError("Invalid mcpServers");
              return sdk.queryFn(params);
            },
          })
        : target === "agy"
          ? new AntigravityHarnessAdapter(options)
          : new AcpHarnessAdapter({ ...options, harnessId: "acp" });
  onTestFinished(() => adapter.dispose());
  let online = true;
  const input = {
    sessionId: "mcp",
    cwd: process.cwd(),
    runtimeMode: "approval-required",
    interactionMode: "default",
    runtimeContext: { stable: "host", dynamic: "branch" },
    kotoMcp: {
      command: "node",
      args: Array.of("bridge"),
      env: { KOTO_MCP_TOKEN: "private-token" },
      instructions: () => (online ? "Local tools" : undefined),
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
      expect(servers).toEqual(["koto"]);
      expect(context).toContain("branch");
      expect(context.includes("Local tools")).toBe(connected);
      expect(context).not.toContain("private-token");
    }
    await client.resume();
    expect((await client.send()).servers).toEqual(["koto"]);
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
});
