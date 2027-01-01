import { connect, createServer, type Socket } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { expect, it, onTestFinished } from "vitest";
import { MachineStore } from "../store.ts";
import { LocalMcpService } from "./service.ts";

function setup(projectOnly?: () => boolean) {
  const store = new MachineStore({ dbPath: ":memory:", machineId: "local" });
  const { project } = store.registerProject({ rootPath: process.cwd(), name: "A" });
  const { session } = store.createSession({
    cwd: process.cwd(),
    projectId: project.projectId,
    harnessId: "codex",
    title: "Test",
    runtimeMode: "approval-required",
    interactionMode: "default",
    origin: "user",
    capabilities: {
      resumeSession: true,
      loadSession: true,
      listSessions: true,
      cancelTurn: true,
      steerTurn: false,
      requestPermission: true,
      thinkingStream: true,
      planStream: true,
      diffStream: true,
      imageInput: true,
      embeddedContext: true,
      rewindCheckpoint: false,
    },
  });
  const service = new LocalMcpService(store, undefined, projectOnly);
  return {
    store,
    service,
    session,
    close() {
      service.dispose();
      store.close();
    },
  };
}

it("advertises native tools only while connected and retires credentials on unload", async () => {
  const { session, service, close } = setup();
  onTestFinished(close);
  const options = await service.open(session);
  if (!options) throw new Error("Unavailable");
  expect(options.instructions()).toBeUndefined();
  const client = new Client({ name: "test", version: "1" });
  onTestFinished(() => client.close());
  await client.connect(new StdioClientTransport(options));
  const { tools } = await client.listTools();
  expect(tools.map((t) => t.name).sort()).toEqual([
    "koto_capabilities",
    "koto_project_list",
    "koto_project_read",
    "koto_session_list",
    "koto_session_read",
    "koto_session_search",
  ]);
  expect(options.instructions()).toContain("PA");
  expect(await client.callTool({ name: "koto_capabilities" })).toMatchObject({
    structuredContent: { machineId: "local", scope: "machine" },
  });
  service.revoke(session.sessionId);
  expect(options.instructions()).toBeUndefined();
  await expect(client.listTools()).rejects.toThrow();
  const resumed = await service.open(session);
  if (!resumed) throw new Error("Unavailable");
  const replay = new Client({ name: "replay", version: "1" });
  onTestFinished(() => replay.close());
  await expect(
    replay.connect(new StdioClientTransport(options), { timeout: 1500 }),
  ).rejects.toThrow();
  await client.close();
  await client.connect(new StdioClientTransport(resumed));
  expect((await client.listTools()).tools).toHaveLength(6);
  expect(options.instructions()).toBeUndefined();
  expect(resumed.instructions()).toContain("PA");
});

it.each(["proxy", "dynamic"] as const)(
  "discovers authorized tools via %s and checks scope at call time",
  async (mode) => {
    let delegated = false;
    const { session, service, close, store } = setup(() => delegated);
    onTestFinished(close);
    const other = store.registerProject({ rootPath: "/other", name: "Other" }).project;
    const options = await service.open(session, mode);
    if (!options) throw new Error("Unavailable");
    const client = new Client({ name: "test", version: "1" });
    onTestFinished(() => client.close());
    await client.connect(new StdioClientTransport(options));
    const names = async () => (await client.listTools()).tools.map((t) => t.name).sort();
    expect(await names()).toEqual([
      "koto_capabilities",
      ...(mode === "proxy" ? ["koto_tool_call"] : []),
      "koto_tool_search",
    ]);
    const target = { name: "koto_project_read", arguments: { projectId: other.projectId } };
    expect(await client.callTool(target)).toMatchObject({ isError: true });
    let changed = 0;
    client.setNotificationHandler(ToolListChangedNotificationSchema, () => {
      changed++;
    });
    expect(
      await client.callTool({ name: "koto_tool_search", arguments: { query: "project_read" } }),
    ).toMatchObject({ structuredContent: { tools: [{ name: "koto_project_read" }] } });
    if (mode === "dynamic") {
      expect(await names()).toContain("koto_project_read");
      expect(changed).toBe(1);
    }
    const request = mode === "dynamic" ? target : { name: "koto_tool_call", arguments: target };
    expect(await client.callTool(request)).toMatchObject({ structuredContent: { name: "Other" } });
    delegated = true;
    expect(await client.callTool(request)).toMatchObject({ isError: true });
    await client.close();
    await expect.poll(() => options.instructions()).toBeUndefined();
    await client.connect(new StdioClientTransport(options));
    expect(await names()).not.toContain("koto_project_read");
    expect(options.instructions()).toContain("koto_tool_search");
  },
);

it("recovers a dropped local link without restarting stdio or replaying tool calls", async () => {
  const { session, service, close } = setup();
  onTestFinished(close);
  const options = await service.open(session, "proxy");
  if (!options) throw new Error("Unavailable");
  options.enableDynamicDiscovery?.();
  const links = new Set<Socket>();
  let trace = "";
  const relay = createServer((socket) => {
    links.add(socket);
    const local = connect(Number(options.env.KOTO_MCP_PORT), "127.0.0.1");
    socket.on("data", (data) => {
      trace += data.toString();
    });
    socket.on("close", () => {
      links.delete(socket);
      local.destroy();
    });
    socket.pipe(local).pipe(socket);
  });
  await new Promise<void>((resolve) => relay.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => {
    relay.close();
    for (const link of links) link.destroy();
  });
  const address = relay.address();
  if (!address || typeof address === "string") throw new Error();
  const client = new Client({ name: "test", version: "1" });
  onTestFinished(() => client.close());
  await client.connect(
    new StdioClientTransport({
      ...options,
      env: { ...options.env, KOTO_MCP_PORT: String(address.port) },
    }),
  );
  let changes = 0;
  client.setNotificationHandler(ToolListChangedNotificationSchema, () => {
    changes++;
  });
  expect((await client.listTools()).tools).toHaveLength(2);
  await client.callTool({ name: "koto_capabilities" });
  for (const link of links) link.destroy();
  await expect.poll(() => trace.match(/"tools\/list"/g)?.length).toBe(2);
  await expect.poll(() => changes).toBe(1);
  expect(trace.match(/"tools\/call"/g)).toHaveLength(1);
  expect(options.instructions()).toContain("PA");
  expect(await client.callTool({ name: "koto_capabilities" })).toMatchObject({
    structuredContent: { scope: "machine" },
  });
});

it.each(["native", "dynamic", "proxy"] as const)(
  "announces HTML only after discovery in %s mode by default unless explicitly disabled",
  async (mode) => {
    const { vi } = await import("vitest");
    vi.stubEnv("KOTO_HTML_TOOLS", "0");
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    const { store, session, close } = setup();
    onTestFinished(close);
    const host = new LocalMcpService(store, undefined, undefined, undefined, () => {
      throw Error();
    });
    onTestFinished(() => host.dispose());
    const options = await host.open(session, mode);
    if (!options) throw Error();
    const client = new Client({ name: "test", version: "1" });
    onTestFinished(() => client.close());
    await client.connect(new StdioClientTransport(options));
    expect(options.instructions()).toBeUndefined();
    const list = async () => (await client.listTools()).tools.map((t) => t.name);
    expect(await list()).not.toContain("html_render");
    expect(options.instructions()).not.toContain("html_preview");
    vi.stubEnv("KOTO_HTML_TOOLS", undefined);
    expect(options.instructions()).not.toContain("html_render");
    expect(await list()).toEqual(expect.arrayContaining(["html_render", "html_preview"]));
    for (const example of [
      "html_preview",
      "html_render",
      "--koto-preview-fg",
      "voice.mp3",
      "demo.mp4",
      "report.pdf",
      "width",
      "path",
      "checked",
    ])
      expect(options.instructions()).toContain(example);
    vi.stubEnv("KOTO_HTML_TOOLS", "0");
    expect(options.instructions()).not.toContain("html_preview");
    expect(
      await client.callTool({ name: "html_render", arguments: { title: "test", html: "x" } }),
    ).toMatchObject({ isError: true });
  },
);
