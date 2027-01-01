import { randomBytes } from "node:crypto";
import { createServer, type Socket } from "node:net";
import type { CodingSession } from "@koto/protocol";
import {
  htmlEnabled,
  htmlInstructions,
  htmlTools,
  previewHtml,
  renderHtml,
} from "@koto/transport/html-snapshots";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import type { HarnessPermissionHandler, KotoMcp } from "../harness/adapter.ts";
import { ProjectReadManager } from "../project-reader.ts";
import { questionsFrom } from "../questions.ts";
import type { MachineStore } from "../store.ts";
import { askUser, capabilities, catalog, type Mode, proxy, search } from "./catalog.ts";
import { canReadAllProjects, queryTools, runQuery } from "./queries.ts";

interface Binding {
  sessionId: string;
  mode: Mode;
  sockets: Set<Socket>;
  ready: Map<Socket, boolean>;
  config: KotoMcp;
}

// Use the same Node executable as Machine, including the desktop payload.
// The first line is private to the bridge and never comes from MCP input.
// Keep stdio alive across transient loopback failures. Only initialization
// and discovery may be replayed. A lost request always fails explicitly.
const bridge = String.raw`
const { connect } = require("node:net");
const { createInterface } = require("node:readline");
const pending = new Set();
let dynamic = false;
let socket, initialize, list, restoring = false, attempts = 0;
function fail(id) {
  process.stdout.write(JSON.stringify({jsonrpc:"2.0", id, error:{code:-32000,message:"Disconnected"}}) + "\n");
}
function open() {
  const link = socket = connect(Number(process.env.KOTO_MCP_PORT), "127.0.0.1");
  link.on("error", () => link.destroy());
  link.on("close", () => {
    for (const id of pending) fail(id);
    pending.clear();
    if (!initialize || !list || ++attempts > 3) process.exit();
    restoring = true;
    setTimeout(open, attempts * 100);
  });
  link.write(process.env.KOTO_MCP_TOKEN + "\n");
  if (restoring) {
    link.setTimeout(1000, () => link.destroy());
    link.write(initialize + "\n");
  }
  const output = createInterface({ input: link });
  output.on("error", () => link.destroy());
  output.on("line", line => {
    if (link.destroyed) return;
    const msg = JSON.parse(line);
    if (restoring) {
      if (msg.error) return link.destroy();
      if (msg.result?.protocolVersion) {
        dynamic = msg.result.capabilities?.tools?.listChanged === true;
        link.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n' + list + "\n");
      } else if (msg.result?.tools) {
        restoring = false;
        attempts = 0;
        link.setTimeout(0);
        if (dynamic) process.stdout.write('{"jsonrpc":"2.0","method":"notifications/tools/list_changed"}\n');
      }
      return;
    }
    pending.delete(msg.id);
    process.stdout.write(line + "\n");
  });
}
open();
const input = createInterface({input: process.stdin});
input.on("close", () => process.exit());
input.on("line", line => {
  if (line.length > 13631488) process.exit(1);
  const msg = JSON.parse(line);
  if (restoring || socket.destroyed) {
    if (msg.id != null) fail(msg.id);
    return;
  }
  if (msg.method === "initialize") initialize = line;
  if (msg.method === "tools/list") list = line;
  if (msg.id != null && msg.method) pending.add(msg.id);
  socket.write(line + "\n");
});
`;

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export class LocalMcpService {
  private readonly ask: ((sessionId: string) => HarnessPermissionHandler) | undefined;
  private readonly store: MachineStore;
  private readonly getMachineName: (() => string | undefined) | undefined;
  private readonly projectOnly: (id: string) => boolean;
  private readonly bindings = new Map<string, Binding>();
  private readonly credentials = new Map<string, Binding>();
  private readonly server = createServer((socket) => this.connect(socket));
  private starting: Promise<number | undefined> | undefined;
  private disposed = false;

  private readonly publish:
    | ((
        session: CodingSession,
        page: import("@koto/protocol/html-preview").HtmlPreview,
      ) => { snapshotId: string; title: string; height?: number })
    | undefined;
  constructor(
    store: MachineStore,
    getMachineName?: () => string | undefined,
    projectOnly: (id: string) => boolean = () => false,
    ask?: (sessionId: string) => HarnessPermissionHandler,
    publish?: LocalMcpService["publish"],
  ) {
    this.publish = publish;
    this.ask = ask;
    this.store = store;
    this.getMachineName = getMachineName;
    this.projectOnly = projectOnly;
    this.server.on("error", () => {
      this.starting = undefined;
    });
  }

  private listen() {
    this.starting ??= new Promise<number | undefined>((resolve) => {
      const failed = () => {
        this.server.off("listening", ready);
        resolve(undefined);
      };
      const ready = () => {
        this.server.off("error", failed);
        const address = this.server.address();
        resolve(address && typeof address === "object" ? address.port : undefined);
      };
      this.server.once("error", failed).once("listening", ready).listen(0, "127.0.0.1").unref();
    });
    return this.starting;
  }

  async open(
    session: CodingSession,
    mode: Mode = session.harnessId === "codex" || session.harnessId === "claude"
      ? "native"
      : "proxy",
  ): Promise<KotoMcp | undefined> {
    if (this.disposed) return;
    const port = await this.listen().catch(() => undefined);
    if (!port || this.disposed) return;
    const sessionId = session.sessionId;
    const existing = this.bindings.get(sessionId);
    if (existing) return existing.config;
    const token = randomBytes(32).toString("hex");
    const ready = new Map<Socket, boolean>();
    const config: KotoMcp = {
      enableDynamicDiscovery: () => {
        if (binding.mode === "proxy" && !binding.sockets.size) binding.mode = "dynamic";
      },
      command: process.execPath,
      args: ["-e", bridge],
      env: { KOTO_MCP_PORT: String(port), KOTO_MCP_TOKEN: token },
      instructions: () =>
        ready.size
          ? `For permitted local projects and coding sessions, ${binding.mode === "native" ? "use native tool search for koto tools" : binding.mode === "dynamic" ? "use koto_tool_search to reveal tools" : "use koto_tool_search then koto_tool_call"}. Ask PA about other machines. Ordinary coding needs no Koto tools.` +
            (htmlEnabled() && [...ready.values()].includes(true)
              ? "\n" + htmlInstructions(true)
              : "")
          : undefined,
    };
    const binding: Binding = { sessionId, mode, ready, sockets: new Set<Socket>(), config };
    this.bindings.set(sessionId, binding);
    this.credentials.set(token, binding);
    return config;
  }

  revoke(sessionId: string) {
    const binding = this.bindings.get(sessionId);
    if (!binding) return;
    this.bindings.delete(sessionId);
    this.credentials.delete(binding.config.env.KOTO_MCP_TOKEN ?? "");
    binding.ready.clear();
    for (const socket of binding.sockets) socket.destroy();
  }

  dispose() {
    this.disposed = true;
    for (const id of this.bindings.keys()) this.revoke(id);
    this.server.close();
  }

  private connect(socket: Socket) {
    socket.unref().setTimeout(5000, () => socket.destroy());
    socket.on("error", () => socket.destroy());
    // Read just the 64 hex characters and newline. A pipelined initialize
    // request stays in the socket buffer for the SDK's stdio parser.
    const authenticate = () => {
      const header: Buffer | null = socket.read(65);
      if (!header) return;
      socket.off("readable", authenticate);
      const binding = this.credentials.get(header.toString("utf8", 0, 64));
      if (!binding || header[64] !== 10) {
        socket.destroy();
        return;
      }
      socket.setTimeout(0);
      binding.sockets.add(socket);
      void this.serve(socket, binding).catch(() => socket.destroy());
    };
    socket.on("readable", authenticate);
  }

  private async serve(socket: Socket, binding: Binding) {
    const visible = new Set<string>();
    const server = new Server(
      { name: "koto", version: "1.0.0" },
      {
        capabilities: { tools: { listChanged: binding.mode === "dynamic" } },
      },
    );
    const transport = new StdioServerTransport(socket, socket, { maxBufferSize: 13 * 1024 * 1024 });
    const connection = new AbortController();
    socket.on("close", () => {
      connection.abort();
      binding.ready.delete(socket);
      binding.sockets.delete(socket);
      void transport.close();
    });
    server.onerror = () => socket.destroy();

    const authenticatedCaller = () => {
      const caller = this.store.getSession(binding.sessionId);
      if (
        socket.destroyed ||
        !caller ||
        caller.status === "settled" ||
        caller.machineId !== this.store.machineId ||
        this.store.getProject(caller.projectId)?.machineId !== this.store.machineId ||
        socket.writableLength > 4 * 1024 * 1024
      ) {
        socket.destroy();
        throw new Error();
      }
      return this.projectOnly(caller.sessionId) ? { ...caller, origin: "mind" as const } : caller;
    };

    server.setRequestHandler(ListToolsRequestSchema, () => {
      authenticatedCaller();
      const tools = catalog(binding.mode, visible);
      const pages = this.publish ? htmlTools(true) : [];
      binding.ready.set(socket, pages.length > 0);
      return {
        tools: [
          ...tools.map((t) => ({ ...t, annotations: { readOnlyHint: true } })),
          ...(this.ask ? [askUser] : []),
          ...pages,
        ],
      };
    });
    server.setRequestHandler(CallToolRequestSchema, async ({ params }, { signal }) => {
      try {
        const before = visible.size;
        const caller = authenticatedCaller();
        if (
          (params.name === "html_preview" || params.name === "html_render") &&
          this.publish &&
          htmlEnabled() &&
          caller.activeTurnId
        ) {
          const publish = this.publish;
          const reader = new ProjectReadManager({ store: this.store, getEnv: () => ({}) });
          if (params.name === "html_preview")
            return await previewHtml(params.arguments, (path, remaining) =>
              reader.readHtmlFile(caller, path, remaining),
            );
          return await renderHtml(
            params.arguments,
            (page) => {
              if (signal.aborted || authenticatedCaller().activeTurnId !== caller.activeTurnId)
                throw Error();
              return publish(caller, page);
            },
            (path, remaining) => reader.readHtmlFile(caller, path, remaining),
          );
        }
        const result =
          params.name === askUser.name
            ? await this.askUser(
                caller,
                params.arguments,
                AbortSignal.any([connection.signal, signal]),
              )
            : this.call(caller, params, binding.mode, visible);
        if (!object(result)) throw new Error();
        if (visible.size !== before) await server.sendToolListChanged();
        return {
          content: [{ type: "text", text: JSON.stringify(result) }],
          structuredContent: result,
        };
      } catch {
        return {
          isError: true,
          content: [{ type: "text", text: "请检查查询条件，并确认项目或会话在访问范围内。" }],
        };
      }
    });
    await server.connect(transport);
    socket.resume();
  }

  private async askUser(caller: CodingSession, args: unknown, signal: AbortSignal) {
    if (
      !this.ask ||
      !caller.activeTurnId ||
      !object(args) ||
      Object.keys(args).some((k) => !["questions", "dismissible"].includes(k))
    )
      throw new Error();
    const questions = questionsFrom(args.questions);
    if (
      !Array.isArray(args.questions) ||
      !questions.length ||
      questions.length !== args.questions.length ||
      questions.some((q) => new Set(q.options.map((o) => o.value)).size !== q.options.length) ||
      questions.some((q, i) => q.id !== (args.questions as Record<string, unknown>[])[i]?.id)
    )
      throw new Error();
    const decision = await this.ask(caller.sessionId)({
      signal,
      harnessSessionId: caller.harnessSessionId ?? caller.sessionId,
      kind: "elicitation",
      title: "补充提问",
      options: [],
      requestedSchema: { type: "object", questions, dismissible: args.dismissible === true },
    });
    if (decision.outcome !== "elicitation_response") throw new Error();
    return { action: decision.action, ...(decision.content ? { content: decision.content } : {}) };
  }

  private call(
    caller: CodingSession,
    params: Record<string, unknown>,
    mode: Mode,
    visible: Set<string>,
  ) {
    const args = params.arguments ?? {};
    if (!object(args)) throw new Error();
    if (params.name === capabilities.name) {
      if (Object.keys(args).length) throw new Error();
      return {
        machineId: caller.machineId,
        machineName: this.getMachineName?.(),
        projectId: caller.projectId,
        sessionId: caller.sessionId,
        harnessId: caller.harnessId,
        scope: canReadAllProjects(caller) ? "machine" : "project",
        discovery: mode,
        readOnly: true,
      };
    }
    if (mode !== "native" && params.name === search.name) {
      if (
        typeof args.query !== "string" ||
        args.query.length > 128 ||
        Object.keys(args).length !== 1
      )
        throw new Error();
      const words = args.query.trim().toLowerCase().split(/\s+/);
      const tools = queryTools.filter((tool) =>
        words.every((word) => `${tool.name} ${tool.description}`.toLowerCase().includes(word)),
      );
      if (mode === "dynamic") for (const t of tools) visible.add(t.name);
      return { tools };
    }
    if (mode === "proxy") {
      if (
        params.name !== proxy.name ||
        Object.keys(args).some((k) => k !== "name" && k !== "arguments")
      )
        throw new Error();
      const tool = queryTools.find((t) => t.name === args.name);
      const input = args.arguments ?? {};
      if (!tool || !object(input)) throw new Error();
      return runQuery(this.store, caller, tool.name, input);
    }
    const tool = queryTools.find(
      (t) => t.name === params.name && (mode === "native" || visible.has(t.name)),
    );
    if (!tool) throw new Error();
    return runQuery(this.store, caller, tool.name, args);
  }
}
