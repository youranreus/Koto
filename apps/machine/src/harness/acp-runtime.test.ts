import { expect, it, onTestFinished } from "vitest";
import { AcpHarnessAdapter } from "./acp-adapter.ts";
import { AntigravityHarnessAdapter } from "./antigravity-adapter.ts";

const base = {
  sessionId: "runtime",
  cwd: process.cwd(),
  runtimeMode: "approval-required",
  interactionMode: "default",
  runtimeContext: { stable: "host", dynamic: "main" },
} as const;

async function connect(agy = false, env = {}) {
  const options = {
    command: process.execPath,
    args: [`${import.meta.dirname}/fake-acp-server.mjs`],
    getEnv: () => ({ ...process.env, FAKE_ECHO_RUNTIME: "1", ...env }),
  };
  const adapter = agy
    ? new AntigravityHarnessAdapter(options)
    : new AcpHarnessAdapter({ ...options, harnessId: "acp" });
  onTestFinished(() => adapter.dispose());
  const { harnessSessionId } = await adapter.createSession(base);
  return async (prompt: string, dynamic = "main", projectInstructions?: string) => {
    let response = "";
    await adapter.prompt(
      {
        ...base,
        harnessSessionId,
        prompt,
        runtimeContext: {
          ...base.runtimeContext,
          dynamic,
          ...(projectInstructions === undefined ? {} : { projectInstructions }),
        },
      },
      {
        onTextDelta: (t) => {
          response += t;
        },
        onThinkingDelta() {},
        onToolCall() {},
        onToolCallUpdate() {},
      },
    );
    return JSON.parse(response);
  };
}

it("defers context across special inputs and failed turns, then sends only changes", async () => {
  const send = await connect();
  for (const text of ["", "/help", "$my-skill hello"]) {
    expect((await send(text)).prompt).toEqual([{ type: "text", text }]);
  }
  await expect(send("FAIL_TURN")).rejects.toThrow("Simulated");
  const text = "  <koto_context>host</koto_context>\n ";
  expect((await send(text)).prompt).toEqual([
    expect.objectContaining({ type: "text", text: "host\n\nmain" }),
    { type: "text", text },
  ]);
  expect((await send(text)).prompt).toEqual([{ type: "text", text }]);
  expect((await send(text, "topic")).prompt[0].text).toBe("topic");
  await expect(send("FAIL_TURN", "other")).rejects.toThrow("Simulated");
  expect((await send(text, "topic")).prompt[0].text).toBe("topic");
  await send("ECHO_RUNTIME_COMPACT", "other");
  expect((await send(text, "other")).prompt[0].text).toBe("host\n\nother");
});

it("uses Koto prompt metadata only when declared and refreshes after compact", async () => {
  const send = await connect(false, { FAKE_KOTO_RUNTIME: "1" });
  const expected = { runtime: "host\n\nmain", prompt: [{ type: "text", text: "hello" }] };
  expect(await send("hello")).toMatchObject(expected);
  expect((await send("hello")).runtime).toBeUndefined();
  expect((await send("/compact")).runtime).toBeUndefined();
  expect(await send("hello")).toMatchObject(expected);
});

it("appends stable context without a settings file and falls back on older Antigravity", async () => {
  const send = await connect(true);
  const legacy = await connect(true, { FAKE_NO_SYSTEM: "1" });
  const current = await send("hello");
  expect(current.extras.system).toBe("host");
  expect(current.prompt[0].text).toBe("main");
  expect((await legacy("hello")).prompt[0].text).toBe("host\n\nmain");
});

it.each([false, true])(
  "updates project instructions independently for Antigravity=%s",
  async (agy) => {
    const send = await connect(agy);
    const instructions = "  A\nB  ";
    expect((await send("hello", "main", instructions)).prompt[0].text).toContain(instructions);
    expect((await send("hello", "other", instructions)).prompt[0].text).toBe("other");
    expect((await send("hello", "other", "new")).prompt[0].text).toContain("new");
    expect((await send("hello", "other", "")).prompt[0].text).toContain("cleared");
    expect((await send("hello", "other", "")).prompt).toHaveLength(1);
  },
);
