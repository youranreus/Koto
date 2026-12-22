import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { expect, it, onTestFinished } from "vitest";
import type { HarnessAdapter } from "./harness/adapter.ts";
import { CodexHarnessAdapter } from "./harness/codex-adapter.ts";
import { SessionManager } from "./session-manager.ts";
import { MachineStore } from "./store.ts";

it("limits the live MCP connection to the project during a Mind turn and retires it on settle", async () => {
  const store = new MachineStore({ machineId: "local", dbPath: ":memory:" });
  const a = store.registerProject({ name: "A", rootPath: process.cwd() }).project;
  const b = store.registerProject({ name: "B", rootPath: "/other" }).project;
  const capabilities = new CodexHarnessAdapter().getDefaultCapabilities();
  const other = store.createSession({
    projectId: b.projectId,
    cwd: b.rootPath,
    title: "Retry",
    harnessId: "codex",
    runtimeMode: "approval-required",
    interactionMode: "default",
    origin: "user",
    capabilities,
  }).session;
  store.appendSessionEvent(other.sessionId, "session.assistant_message", { text: "Use backoff" });
  store.updateSession(other.sessionId, { status: "settled" });

  const client = new Client({ name: "test", version: "1" });
  const search = { name: "koto_session_search", arguments: { query: "backoff" } };
  const read = (sessionId: string) =>
    client.callTool({ name: "koto_session_read", arguments: { sessionId } });
  async function query(sessionId: string) {
    return {
      tools: (await client.listTools()).tools.map((tool) => tool.name),
      matches: (await client.callTool(search)).structuredContent,
      other: await read(other.sessionId),
      own: (await read(sessionId)).structuredContent,
    };
  }

  const results: Awaited<ReturnType<typeof query>>[] = [];
  const modes: string[] = [];
  const instructions: (string | undefined)[] = [];
  let mindLimit: "full-access" | "approval-required" = "full-access";
  const adapter: HarnessAdapter = {
    harnessId: "codex",
    getDefaultCapabilities: () => capabilities,
    async createSession({ sessionId }) {
      return { harnessId: "codex", harnessSessionId: sessionId, capabilities };
    },
    async resumeSession(input) {
      return this.createSession(input);
    },
    async prompt({ sessionId, kotoMcp, runtimeMode, runtimeContext }, callbacks) {
      instructions.push(runtimeContext?.projectInstructions);
      modes.push(runtimeMode);
      if (kotoMcp && results.length === 0) await client.connect(new StdioClientTransport(kotoMcp));
      if (client.transport) results.push(await query(sessionId));
      callbacks.onTextDelta("ok");
      return { stopReason: "end_turn" };
    },
    isSessionLoaded: () => true,
    async cancel() {},
    async unloadSession() {},
    async dispose() {},
  };
  let turn: Promise<unknown> | undefined;
  const manager = new SessionManager({
    store,
    adapters: new Map([["codex", adapter]]),
    getMaxRuntimeMode: () => "full-access",
    getMindMaxRuntimeMode: () => mindLimit,
    trackActiveTurn: (_, promise) => (turn = promise),
    onMachineEvent() {},
    onSessionEvent() {},
    onSessionEphemeral() {},
  });
  onTestFinished(async () => {
    await client.close();
    await manager.dispose();
    store.close();
  });

  const {
    session: { sessionId },
  } = await manager.createSession({
    projectId: a.projectId,
    harnessId: "codex",
    title: "Retry",
  });
  await manager.promptSession({ sessionId, prompt: "First question" });
  store.updateProject({ projectId: a.projectId, projectInstructions: "backoff private policy" });
  const delegated = await manager.promptSession({
    deliveryMode: "queue",
    sessionId,
    prompt: "Delegated",
    runtimeMode: "full-access",
    mindDispatch: { actor: "mind", mode: "approved_proposal", sourceMindSessionId: "private" },
  });
  expect(delegated.queued).toBe(true);
  mindLimit = "approval-required";
  await turn;
  expect(results[0]).toMatchObject({
    tools: expect.arrayContaining(["koto_session_search", "koto_session_read"]),
    matches: { items: [{ sessionId: other.sessionId, snippet: "Use backoff" }] },
    other: { structuredContent: { items: [{ text: "Use backoff" }] } },
  });

  await expect.poll(() => modes[1]).toBe("approval-required");
  await turn;
  expect(await read(other.sessionId)).toMatchObject({ isError: true });
  expect(instructions[1]).toBe("backoff private policy");
  expect(JSON.stringify(results[1])).not.toContain("backoff private policy");
  expect(results[1]).toMatchObject({
    matches: { items: [] },
    other: { isError: true },
    own: { items: expect.arrayContaining([expect.objectContaining({ text: "First question" })]) },
  });

  store.updateProject({ projectId: a.projectId, projectInstructions: "" });
  await manager.promptSession({ sessionId, prompt: "Continue" });
  await turn;
  expect(instructions[2]).toBe("");
  expect(results[2]).toMatchObject({
    other: { structuredContent: { items: [{ text: "Use backoff" }] } },
    own: { items: expect.arrayContaining([expect.objectContaining({ text: "First question" })]) },
  });
  await manager.settleSession({ sessionId });
  await expect(client.listTools()).rejects.toThrow();
});
