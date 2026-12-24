import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InteractionUpdate, RunResult } from "@cursor/sdk";
import { afterEach, describe, expect, it } from "vitest";
import { HarnessProcessCrashError } from "./adapter.ts";
import {
  createCursorWorkerRuntime,
  isKnownCursorUnhandledRejection,
  readCursorCliUseHttp1ForAgent,
  scrubCursorWorkerEnvironment,
} from "./cursor-worker.ts";
import {
  deserializeCursorWorkerError,
  extractBlockedInlineMcpServers,
  isCursorSandboxUnsupportedError,
  ProcessCursorWorkerClient,
  serializeCursorWorkerError,
} from "./cursor-worker-client.ts";

describe("Cursor worker isolation, guards, store ref-counting, prewarm & crash handling", () => {
  const tempDirs: string[] = [];
  const clients: ProcessCursorWorkerClient[] = [];

  afterEach(async () => {
    while (clients.length > 0) {
      await clients
        .pop()
        ?.close()
        .catch(() => undefined);
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  function makeTempDir(prefix: string): string {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  it("scrubs ELECTRON_RUN_AS_NODE and AppImage runtime environment variables", () => {
    const env: NodeJS.ProcessEnv = {
      PATH: "/tmp/.mount_Koto/usr/bin:/usr/local/bin:/usr/bin",
      ELECTRON_RUN_AS_NODE: "1",
      APPIMAGE: "/opt/Koto.AppImage",
      APPDIR: "/tmp/.mount_Koto",
      OWD: "/home/alice",
      ARGV0: "koto",
      DESKTOPINTEGRATION: "1",
      LD_LIBRARY_PATH: "/tmp/.mount_Koto/usr/lib:/usr/lib",
      KEEP_ME: "ok",
    };

    scrubCursorWorkerEnvironment(env);

    expect(env.ELECTRON_RUN_AS_NODE).toBeUndefined();
    expect(env.APPIMAGE).toBeUndefined();
    expect(env.APPDIR).toBeUndefined();
    expect(env.OWD).toBeUndefined();
    expect(env.ARGV0).toBeUndefined();
    expect(env.DESKTOPINTEGRATION).toBeUndefined();
    expect(env.PATH).toBe("/usr/local/bin:/usr/bin");
    expect(env.LD_LIBRARY_PATH).toBe("/usr/lib");
    expect(env.KEEP_ME).toBe("ok");
  });

  it("identifies all three known @cursor/sdk unhandled rejections while rejecting unrelated errors", () => {
    // 1. Shell spawn state dump failure
    expect(
      isKnownCursorUnhandledRejection({
        syscall: "spawn /bin/zsh",
        code: "ENOENT",
        spawnargs: ["-c", "dump_zsh_state > /tmp/state"],
      }),
    ).toBe(true);
    expect(
      isKnownCursorUnhandledRejection({
        syscall: "spawn bash",
        code: "EACCES",
        spawnargs: ["-lc", "__CURSOR_SANDBOX_ENV_RESTORE=1 dump_bash_state"],
      }),
    ).toBe(true);

    // 2. Closed stream writes
    const closedWrite = new Error("iterable closed");
    closedWrite.name = "WriteIterableClosedError";
    expect(isKnownCursorUnhandledRejection(closedWrite)).toBe(true);

    const streamEndCause = Object.assign(new Error("write after end"), {
      code: "ERR_STREAM_WRITE_AFTER_END",
    });
    const connectErr = new Error("aborted", { cause: streamEndCause });
    connectErr.name = "ConnectError";
    expect(isKnownCursorUnhandledRejection(connectErr)).toBe(true);

    // 3. Stall detector AbortError
    const stallAbort = new Error("stalled");
    stallAbort.name = "AbortError";
    stallAbort.stack =
      "AbortError: stalled\n    at StallDetector.onStall (/sdk/dist/index.js:42:9)";
    expect(isKnownCursorUnhandledRejection(stallAbort)).toBe(true);

    // Unrelated AbortError or generic Error must NOT be swallowed
    const otherAbort = new Error("user abort");
    otherAbort.name = "AbortError";
    otherAbort.stack = "AbortError: user abort\n    at myFn (/app/index.ts:10:2)";
    expect(isKnownCursorUnhandledRejection(otherAbort)).toBe(false);
    expect(isKnownCursorUnhandledRejection(new Error("boom"))).toBe(false);
  });

  it("reads network.useHttp1ForAgent from CURSOR_CONFIG_DIR or ~/.cursor/cli-config.json", () => {
    const dir = makeTempDir("cursor-cli-cfg-");
    writeFileSync(
      join(dir, "cli-config.json"),
      JSON.stringify({ network: { useHttp1ForAgent: true } }),
      "utf8",
    );
    expect(readCursorCliUseHttp1ForAgent({ CURSOR_CONFIG_DIR: dir }, dir)).toBe(true);

    const xdgDir = makeTempDir("cursor-xdg-cfg-");
    mkdirSync(join(xdgDir, "cursor"), { recursive: true });
    writeFileSync(
      join(xdgDir, "cursor", "cli-config.json"),
      JSON.stringify({ network: { useHttp1ForAgent: false } }),
      "utf8",
    );
    expect(readCursorCliUseHttp1ForAgent({ XDG_CONFIG_HOME: xdgDir }, dir)).toBe(false);

    const emptyDir = makeTempDir("cursor-empty-cfg-");
    expect(readCursorCliUseHttp1ForAgent({}, emptyDir)).toBe(false);
  });

  it("preserves InlineMcpServersBlockedError and sandbox error metadata across worker serialization", () => {
    const inner = Object.assign(new Error("Inline MCP servers blocked by team policy"), {
      name: "InlineMcpServersBlockedError",
      servers: [{ name: "koto" }, { name: "custom-mcp" }],
    });
    const outer = new Error("Unknown agent error", { cause: inner });
    outer.name = "UnknownAgentError";

    const roundTripped = deserializeCursorWorkerError(serializeCursorWorkerError(outer));
    expect(extractBlockedInlineMcpServers(roundTripped)).toEqual(["koto", "custom-mcp"]);

    const sandboxErr = new Error("Local sandboxing is not supported on this host (AppArmor)");
    const roundTrippedSandbox = deserializeCursorWorkerError(
      serializeCursorWorkerError(sandboxErr),
    );
    expect(isCursorSandboxUnsupportedError(roundTrippedSandbox)).toBe(true);
  });

  it("ref-counts SqliteLocalAgentStore per workspace, prewarms sandbox once before full-access, and recovers abandoned active runs", async () => {
    let sqliteOpenCount = 0;
    let sqliteDisposeCount = 0;
    let persistedRunEventsFlag: boolean | undefined;
    let prewarmCount = 0;
    let configuredHttp1: boolean | null | undefined;
    let sendAttempts = 0;
    const cancelledRunIds: string[] = [];

    const mockStore = {
      agents: {},
      runs: {},
      checkpoints: {},
      runEvents: {},
      persistRunEvents: true,
      async dispose() {
        sqliteDisposeCount += 1;
      },
    };

    const mockPlatform = {
      async prewarmLocalWorkspace(opts: { local?: { sandboxOptions?: { enabled: boolean } } }) {
        expect(opts.local?.sandboxOptions?.enabled).toBe(true);
        prewarmCount += 1;
        return async () => {};
      },
      async resumeAgent(agentId: string) {
        return makeMockAgent(agentId);
      },
      async listRuns(_agentId: string, opts?: { cursor?: string }) {
        if (!opts?.cursor) {
          return {
            items: [{ id: "run-old-finished", status: "finished" }],
            nextCursor: "page-2",
          };
        }
        return {
          items: [{ id: "run-orphan-active", status: "running" }],
          nextCursor: undefined,
        };
      },
      async cancelRun(runId: string) {
        cancelledRunIds.push(runId);
      },
      checkpointStore: {
        async loadLatest() {
          return { tokenDetails: { usedTokens: 1200, maxTokens: 200_000 } };
        },
      },
      store: {
        async getRun(_agentId: string, runId: string) {
          return {
            runId,
            turnNumber: 1,
            startCheckpointRef: { blobId: "aaa" },
            latestCheckpointRef: { blobId: runId === "run-checkpointed" ? "bbb" : "aaa" },
          };
        },
        async listRuns() {
          return { items: [], nextCursor: undefined };
        },
      },
    };

    let nextAgentSeq = 0;
    function makeMockAgent(fixedId?: string) {
      const agentId = fixedId ?? `agent-${++nextAgentSeq}`;
      return {
        agentId,
        async send(
          message: string | { text: string },
          options?: { onDelta?: (arg: { update: InteractionUpdate }) => Promise<void> },
        ) {
          sendAttempts += 1;
          if (fixedId === "agent-orphan" && sendAttempts === 1) {
            throw new Error("Agent already has active run");
          }
          const text = typeof message === "string" ? message : message.text;
          return {
            id: `run-${sendAttempts}`,
            agentId,
            async wait(): Promise<RunResult> {
              await options?.onDelta?.({ update: { type: "text-delta", text: `echo:${text}` } });
              return { id: `run-${sendAttempts}`, status: "finished", result: `echo:${text}` };
            },
            async cancel() {},
            async steer() {
              return "complete_delivered" as const;
            },
          };
        },
        async summarize() {
          return {
            id: "run-sum",
            agentId,
            async wait(): Promise<RunResult> {
              return { id: "run-sum", status: "finished", result: "compacted summary" };
            },
            async cancel() {},
          };
        },
        close() {},
      };
    }

    const runtime = createCursorWorkerRuntime({
      useHttp1ForAgent: true,
      loadSdk: async () =>
        ({
          Cursor: {
            configure(opts: { local?: { useHttp1ForAgent?: boolean | null } }) {
              configuredHttp1 = opts.local?.useHttp1ForAgent;
            },
          },
          Agent: {
            async create(opts: { local?: { store?: { persistRunEvents?: boolean } } }) {
              persistedRunEventsFlag = opts.local?.store?.persistRunEvents;
              return makeMockAgent();
            },
            async resume(agentId: string) {
              return makeMockAgent(agentId);
            },
            listRuns: mockPlatform.listRuns,
            cancelRun: mockPlatform.cancelRun,
          },
          createAgentPlatform: async () => mockPlatform,
        }) as never,
      loadSqlite: async () =>
        ({
          SqliteLocalAgentStore: {
            async open() {
              sqliteOpenCount += 1;
              return mockStore;
            },
          },
        }) as never,
    });

    const frames: unknown[] = [];
    const emit = (frame: unknown) => {
      frames.push(frame);
    };

    // Open two concurrent full-access sessions in the same workspace
    await runtime.handleRequest(
      {
        id: 1,
        type: "open",
        operation: "create",
        options: {
          apiKey: "key-1",
          model: { id: "default" },
          local: { cwd: "/repo/a", sandboxOptions: { enabled: false } },
        },
      },
      emit,
    );
    await runtime.handleRequest(
      {
        id: 2,
        type: "open",
        operation: "create",
        options: {
          apiKey: "key-1",
          model: { id: "default" },
          local: { cwd: "/repo/a", sandboxOptions: { enabled: false } },
        },
      },
      emit,
    );

    expect(configuredHttp1).toBe(true);
    expect(prewarmCount).toBe(1);
    expect(sqliteOpenCount).toBe(1);
    expect(persistedRunEventsFlag).toBe(false);

    // Closing first session keeps store alive; closing second disposes it
    await runtime.handleRequest({ id: 3, type: "closeSession", sessionId: 1 }, emit);
    expect(sqliteDisposeCount).toBe(0);
    await runtime.handleRequest({ id: 4, type: "closeSession", sessionId: 2 }, emit);
    expect(sqliteDisposeCount).toBe(1);

    // Resume with abandoned active run -> paginates listRuns, cancels run-orphan-active, retries send
    await runtime.handleRequest(
      {
        id: 5,
        type: "open",
        operation: "resume",
        agentId: "agent-orphan",
        storeCwd: "/repo/a",
        options: {
          apiKey: "key-1",
          model: { id: "default" },
          local: { cwd: "/repo/a", sandboxOptions: { enabled: true } },
        },
      },
      emit,
    );
    await runtime.handleRequest(
      {
        id: 6,
        type: "send",
        sessionId: 5,
        message: "hello after crash",
      },
      emit,
    );

    expect(cancelledRunIds).toEqual(["run-orphan-active"]);
    expect(sendAttempts).toBe(2);
    // Let the background run.wait() microtask flush its runDone frame
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(frames).toContainEqual({
      type: "runDone",
      sendId: 6,
      ok: true,
      result: { id: "run-2", status: "finished", result: "echo:hello after crash" },
    });

    // Check runCheckpointed & readContextUsage
    frames.length = 0;
    await runtime.handleRequest(
      { id: 7, type: "runCheckpointed", sessionId: 5, runId: "run-checkpointed" },
      emit,
    );
    await runtime.handleRequest(
      { id: 8, type: "runCheckpointed", sessionId: 5, runId: "run-uncheckpointed" },
      emit,
    );
    await runtime.handleRequest({ id: 9, type: "readContextUsage", sessionId: 5 }, emit);
    expect(frames).toEqual([
      { type: "response", id: 7, ok: true, result: true },
      { type: "response", id: 8, ok: true, result: false },
      { type: "response", id: 9, ok: true, result: { usedTokens: 1200, maxTokens: 200_000 } },
    ]);

    // textGenerate works in worker
    frames.length = 0;
    await runtime.handleRequest(
      {
        id: 10,
        type: "textGenerate",
        prompt: "Generate a short title",
        apiKey: "key-1",
        model: { id: "default" },
        cwd: "/repo/a",
      },
      emit,
    );
    expect(frames[0]).toMatchObject({
      type: "response",
      id: 10,
      ok: true,
      result: { status: "finished", result: "echo:Generate a short title" },
    });

    await runtime.handleRequest({ id: 11, type: "close" }, emit);
    expect(configuredHttp1).toBeNull();
  });

  it("prewarms sandbox before textGenerate creates an unsandboxed agent and propagates non-default backendUrl before SDK load", async () => {
    const prevBackendUrl = process.env.CURSOR_BACKEND_URL;
    delete process.env.CURSOR_BACKEND_URL;

    try {
      const order: string[] = [];
      let envDuringSdkLoad: string | undefined;

      const runtime = createCursorWorkerRuntime({
        useHttp1ForAgent: false,
        loadSdk: async () => {
          order.push("loadSdk");
          envDuringSdkLoad = process.env.CURSOR_BACKEND_URL;
          return {
            Cursor: { configure() {} },
            Agent: {
              async create() {
                order.push("agentCreate");
                return {
                  agentId: "agent-tg",
                  async send() {
                    return {
                      id: "run-tg",
                      agentId: "agent-tg",
                      async wait(): Promise<RunResult> {
                        return { id: "run-tg", status: "finished", result: "short title" };
                      },
                      async cancel() {},
                    };
                  },
                  close() {},
                };
              },
            },
            createAgentPlatform: async () => ({
              async prewarmLocalWorkspace(opts: {
                local?: { sandboxOptions?: { enabled: boolean } };
              }) {
                expect(opts.local?.sandboxOptions?.enabled).toBe(true);
                order.push("prewarm");
                return async () => {};
              },
            }),
          } as never;
        },
      });

      const frames: unknown[] = [];
      await runtime.handleRequest(
        {
          id: 1,
          type: "textGenerate",
          prompt: "Title?",
          apiKey: "key-custom",
          model: { id: "default" },
          cwd: "/repo/tg",
          backendUrl: "https://enterprise.cursor.internal",
        },
        (msg) => frames.push(msg),
      );

      expect(envDuringSdkLoad).toBe("https://enterprise.cursor.internal");
      expect(order).toEqual(["loadSdk", "prewarm", "agentCreate"]);
      expect(frames[0]).toMatchObject({
        type: "response",
        id: 1,
        ok: true,
        result: { status: "finished", result: "short title" },
      });

      await runtime.closeAll();

      // Default backendUrl must NOT overwrite CURSOR_BACKEND_URL when opening a session
      delete process.env.CURSOR_BACKEND_URL;
      let envOnDefaultOpen: string | undefined = "sentinel";
      const defaultRuntime = createCursorWorkerRuntime({
        useHttp1ForAgent: false,
        loadSdk: async () => {
          envOnDefaultOpen = process.env.CURSOR_BACKEND_URL;
          return {
            Cursor: { configure() {} },
            Agent: {
              async create() {
                return { agentId: "agent-default", close() {} };
              },
            },
            createAgentPlatform: async () => ({
              async prewarmLocalWorkspace() {
                return async () => {};
              },
            }),
          } as never;
        },
        loadSqlite: async () =>
          ({
            SqliteLocalAgentStore: {
              async open() {
                return {
                  agents: {},
                  runs: {},
                  checkpoints: {},
                  runEvents: {},
                  async dispose() {},
                };
              },
            },
          }) as never,
      });

      await defaultRuntime.handleRequest(
        {
          id: 2,
          type: "open",
          operation: "create",
          backendUrl: "https://api.cursor.com",
          options: {
            apiKey: "key-default",
            model: { id: "default" },
            local: { cwd: "/repo/default", sandboxOptions: { enabled: true } },
          },
        } as never,
        () => {},
      );
      expect(envOnDefaultOpen).toBeUndefined();
      await defaultRuntime.closeAll();
    } finally {
      if (prevBackendUrl === undefined) {
        delete process.env.CURSOR_BACKEND_URL;
      } else {
        process.env.CURSOR_BACKEND_URL = prevBackendUrl;
      }
    }
  });

  it("isolates stdout pollution and propagates subprocess crash as HarnessProcessCrashError with clean respawn", async () => {
    const dir = makeTempDir("cursor-proc-worker-");
    const scriptPath = join(dir, "mock-worker.mjs");
    writeFileSync(
      scriptPath,
      `
      import { createInterface } from "node:readline";
      const rawWrite = process.stdout.write.bind(process.stdout);
      process.stdout.write = process.stderr.write.bind(process.stderr);
      console.log = console.error;

      // Deliberately emit noisy console.log + process.stdout.write that must NOT corrupt NDJSON
      console.log("NOISY SDK LOG ON BOOT");
      process.stdout.write("ANOTHER STRAY STDOUT LINE\\n");

      const rl = createInterface({ input: process.stdin });
      rl.on("line", (line) => {
        if (!line.trim()) return;
        const req = JSON.parse(line);
        if (req.type === "open") {
          rawWrite(JSON.stringify({ type: "response", id: req.id, ok: true, result: { agentId: "agent-proc-1" } }) + "\\n");
        } else if (req.type === "send") {
          rawWrite(JSON.stringify({ type: "response", id: req.id, ok: true, result: { runId: "run-proc-1", agentId: "agent-proc-1" } }) + "\\n");
          if (req.message === "CRASH_WORKER") {
            process.stderr.write("fatal worker panic\\n");
            process.exit(42);
          }
          rawWrite(JSON.stringify({ type: "delta", sendId: req.id, update: { type: "text-delta", text: "ok:" + req.message } }) + "\\n");
          rawWrite(JSON.stringify({ type: "runDone", sendId: req.id, ok: true, result: { id: "run-proc-1", status: "finished", result: "ok:" + req.message } }) + "\\n");
        } else if (req.type === "close") {
          rawWrite(JSON.stringify({ type: "response", id: req.id, ok: true, result: null }) + "\\n");
          process.exit(0);
        }
      });
      `,
      "utf8",
    );

    const crashErrors: Error[] = [];
    const client = new ProcessCursorWorkerClient({
      workerScriptPath: scriptPath,
      onCrash: (err) => crashErrors.push(err),
    });
    clients.push(client);

    // 1. Normal open & send succeed despite noisy console.log / stdout.write
    const opened = await client.open({
      operation: "create",
      options: { apiKey: "k", model: { id: "default" }, local: { cwd: dir } },
    });
    expect(opened.agentId).toBe("agent-proc-1");

    const deltas: InteractionUpdate[] = [];
    const run1 = await client.send({ sessionId: opened.sessionId, message: "hello" }, (u) =>
      deltas.push(u),
    );
    const res1 = await run1.wait;
    expect(res1.status).toBe("finished");
    expect(deltas).toEqual([{ type: "text-delta", text: "ok:hello" }]);

    // 2. Worker crash during active run rejects run.wait with HarnessProcessCrashError
    const run2 = await client.send({ sessionId: opened.sessionId, message: "CRASH_WORKER" });
    await expect(run2.wait).rejects.toBeInstanceOf(HarnessProcessCrashError);
    expect(crashErrors).toHaveLength(1);
    expect(crashErrors[0]).toBeInstanceOf(HarnessProcessCrashError);
    expect((crashErrors[0] as HarnessProcessCrashError).exitCode).toBe(42);
    expect((crashErrors[0] as HarnessProcessCrashError).stderrTail).toContain("fatal worker panic");

    // 3. Subsequent open transparently respawns a fresh worker
    const opened2 = await client.open({
      operation: "resume",
      agentId: "agent-proc-1",
      options: { apiKey: "k", model: { id: "default" }, local: { cwd: dir } },
    });
    const run3 = await client.send({ sessionId: opened2.sessionId, message: "recovered" });
    const res3 = await run3.wait;
    expect(res3.result).toBe("ok:recovered");
  });
});
