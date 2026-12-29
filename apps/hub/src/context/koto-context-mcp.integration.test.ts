import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type StreamMux, WssOutboundAdapter } from "@koto/transport";
import { afterEach, describe, expect, it } from "vitest";
import { HubDaemon } from "../daemon.ts";
import { startTestMcp } from "./test-helpers/mcp-http.ts";

describe("Hub MCP over a live Machine connection", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      await fn?.();
    }
  });

  async function startHub(): Promise<{
    readonly baseDir: string;
    readonly hub: HubDaemon;
    readonly httpUrl: string;
    readonly wsUrl: string;
  }> {
    const baseDir = mkdtempSync(join(tmpdir(), "koto-hub-ctx-e2e-"));
    cleanups.push(() => rmSync(baseDir, { recursive: true, force: true }));

    const dataDir = join(baseDir, "hub-data");

    const hub = new HubDaemon({
      dataDir,
      host: "127.0.0.1",
      port: 0,
    });

    const listen = await hub.start();
    cleanups.push(async () => {
      await hub.shutdown({ drainTimeoutMs: 2_000 });
    });

    return {
      baseDir,
      hub,
      httpUrl: listen.httpUrl,
      wsUrl: listen.wsUrl,
    };
  }

  async function enrollAndConnect(
    hub: HubDaemon,
    httpUrl: string,
    wsUrl: string,
    role: "client" | "machine",
    deviceName: string,
  ): Promise<{
    readonly deviceId: string;
    readonly adapter: WssOutboundAdapter;
    readonly mux: StreamMux;
  }> {
    const issued = hub.issueLocalEnrollCode({ role, label: deviceName });
    const res = await fetch(`${httpUrl}/api/v1/enroll`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: issued.code, role, deviceName }),
    });
    expect(res.status).toBe(200);
    const enrolled = (await res.json()) as { deviceId: string; credential: string };

    const adapter = new WssOutboundAdapter({
      url: wsUrl,
      token: enrolled.credential,
      allowInsecureLoopbackWs: true,
      role,
      deviceId: enrolled.deviceId,
      capabilities: ["stream-mux"],
      autoReconnect: false,
    });
    const connection = await adapter.connect();
    const mux = connection.createStreamMux({ heartbeat: { enabled: false } });
    cleanups.push(() => {
      mux.close();
      adapter.close();
    });

    return { deviceId: enrolled.deviceId, adapter, mux };
  }

  it("immediately returns machine_disconnected from MCP if target Machine disconnects mid-call", async () => {
    const { hub, httpUrl, wsUrl } = await startHub();
    const machine = await enrollAndConnect(hub, httpUrl, wsUrl, "machine", "Flaky Mac");
    const internalInfo = await startTestMcp(hub);
    expect(internalInfo).not.toBeNull();
    if (internalInfo === null) {
      throw new Error("Missing internal loopback info");
    }

    const nowIso = new Date().toISOString();
    await machine.mux.request("hub.machine.sync.hello", {
      machine: {
        machineId: machine.deviceId,
        name: "Flaky Mac",
        platform: "darwin",
        arch: "arm64",
        status: "online",
        epochId: "ep-flaky-1",
        machineSeq: 1,
        localCeiling: "read-only",
        effectiveAuthorizationLevel: "read-only",
        maxRuntimeMode: "auto-accept-edits",
        mindMaxRuntimeMode: "approval-required",
        allowRemoteTerminal: false,
        startedAt: nowIso,
      },
      epochId: "ep-flaky-1",
      machineSeq: 1,
      projects: [
        {
          projectId: "proj-flaky",
          machineId: machine.deviceId,
          rootPath: "/Users/dev/flaky",
          name: "Flaky",
          createdAt: nowIso,
          updatedAt: nowIso,
        },
      ],
      sessions: [],
    });

    // Machine receives project.file.read and abruptly drops its connection mid-call!
    machine.mux.onRequest(async () => {
      setTimeout(() => {
        machine.mux.close();
        machine.adapter.close();
      }, 20);
      return await new Promise(() => {
        // Never resolves because connection drops mid-call
      });
    });

    const startedAt = Date.now();
    const res = await fetch(internalInfo.mcpUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${internalInfo.authToken}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "koto_read_project_file",
          arguments: { projectId: "proj-flaky", path: "README.md" },
        },
      }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      result: { isError: boolean; structuredContent: { error: { code: string } } };
    };
    expect(body.result.isError).toBe(true);
    expect(body.result.structuredContent.error.code).toBe("machine_disconnected");
    expect(Date.now() - startedAt).toBeLessThan(3_000);
  });
});
