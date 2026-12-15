import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  daemonDiscoveryInfoSchema,
  type HarnessId,
  harnessCapabilitiesSchema,
  machineEnrollResultSchema,
  machineShutdownResultSchema,
} from "@koto/protocol";
import { LocalLoopbackAdapter, type StreamMux, type TransportConnection } from "@koto/transport";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MachineDaemon } from "./daemon.ts";
import type { HarnessAdapter } from "./harness/adapter.ts";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "koto-app-managed-"));
  tempDirs.push(dir);
  return dir;
}

async function connectLoopback(
  wsUrl: string,
  loopbackToken: string,
): Promise<{ readonly connection: TransportConnection; readonly mux: StreamMux }> {
  const adapter = new LocalLoopbackAdapter({
    url: wsUrl,
    token: loopbackToken,
  });
  const connection = await adapter.connect();
  const mux = connection.createStreamMux();
  return { connection, mux };
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("App-managed koto-machine discovery metadata and loopback lifecycle RPCs", () => {
  it("publishes managedBy, executablePath, and version in userdata/daemon.json", async () => {
    const baseDir = createTempDir();
    const daemon = new MachineDaemon({
      baseDir,
      port: 0,
      autoConnectHub: false,
      autoProbeHarnessesOnStart: false,
      shellCapturer: async () => ({}),
      managedBy: "app",
      executablePath:
        "/Applications/KotoMac.app/Contents/Helpers/koto-machine/koto-machine-launcher",
      version: "1.0.0",
    });

    try {
      const discovery = await daemon.start();
      expect(discovery.managedBy).toBe("app");
      expect(discovery.executablePath).toBe(
        "/Applications/KotoMac.app/Contents/Helpers/koto-machine/koto-machine-launcher",
      );
      expect(discovery.version).toBe("1.0.0");

      const persisted = daemonDiscoveryInfoSchema.parse(
        JSON.parse(readFileSync(join(baseDir, "userdata", "daemon.json"), "utf8")),
      );
      expect(persisted.managedBy).toBe("app");
      expect(persisted.executablePath).toBe(discovery.executablePath);
      expect(persisted.version).toBe("1.0.0");
    } finally {
      await daemon.shutdown({ reason: "test_cleanup" });
    }
  });

  it("enrolls the running daemon via local loopback machine.enroll RPC", async () => {
    const baseDir = createTempDir();
    const enrolledAt = "2026-12-12T12:00:00.000Z";
    const daemon = new MachineDaemon({
      baseDir,
      port: 0,
      autoConnectHub: false,
      autoProbeHarnessesOnStart: false,
      shellCapturer: async () => ({}),
      managedBy: "app",
      enrollFetchFn: async (input) => {
        expect(String(input)).toBe("https://hub.example.test/api/v1/enroll");
        return new Response(
          JSON.stringify({
            hubId: "hub-test-1",
            hubUrl: "https://hub.example.test",
            role: "machine",
            deviceId: "machine-enrolled-1",
            credential: "cred-secret-token",
            wsUrl: "wss://hub.example.test/ws",
            epochId: "epoch-hub-1",
            enrolledAt,
          }),
          {
            status: 200,
            headers: { "content-type": "application/json" },
          },
        );
      },
    });

    let conn: TransportConnection | null = null;
    try {
      const discovery = await daemon.start();
      const connected = await connectLoopback(discovery.wsUrl, discovery.loopbackToken);
      conn = connected.connection;

      const rawResult = await connected.mux.request("machine.enroll", {
        enrollUri:
          "koto://enroll?hub=https%3A%2F%2Fhub.example.test&code=onetime-code-123&role=machine",
        deviceName: "Work MacBook Pro",
      });
      const result = machineEnrollResultSchema.parse(rawResult);
      expect(result.hubId).toBe("hub-test-1");
      expect(result.hubUrl).toBe("https://hub.example.test");
      expect(result.wsUrl).toBe("wss://hub.example.test/ws");
      expect(result.deviceName).toBe("Work MacBook Pro");
      expect(result.enrolledAt).toBe(enrolledAt);
    } finally {
      await conn?.close();
      await daemon.shutdown({ reason: "test_cleanup" });
    }
  });

  it("accepts machine.shutdown over local loopback and invokes onShutdownRequested", async () => {
    const baseDir = createTempDir();
    let requestedReason: string | null = null;
    const daemon = new MachineDaemon({
      baseDir,
      port: 0,
      autoConnectHub: false,
      autoProbeHarnessesOnStart: false,
      shellCapturer: async () => ({}),
      managedBy: "cli",
      onShutdownRequested: (reason) => {
        requestedReason = reason;
      },
    });

    let conn: TransportConnection | null = null;
    try {
      const discovery = await daemon.start();
      const connected = await connectLoopback(discovery.wsUrl, discovery.loopbackToken);
      conn = connected.connection;

      const rawResult = await connected.mux.request("machine.shutdown", {
        reason: "app_takeover",
        drainTimeoutMs: 500,
      });
      const result = machineShutdownResultSchema.parse(rawResult);
      expect(result.accepted).toBe(true);
      expect(result.activeTurnCount).toBe(0);

      await new Promise((resolve) => setTimeout(resolve, 60));
      expect(requestedReason).toBe("app_takeover");
    } finally {
      await conn?.close();
      await daemon.shutdown({ reason: "test_cleanup" });
    }
  });

  it("defers initial app-managed harness probe until explicit refresh and awaits shell env capture first", async () => {
    const baseDir = createTempDir();
    let probeCount = 0;
    let observedPathAtProbe: string | undefined;
    let resolveShellCapture!: (env: Record<string, string>) => void;
    const shellCapturePromise = new Promise<Record<string, string>>((resolve) => {
      resolveShellCapture = resolve;
    });

    const stubCapabilities = harnessCapabilitiesSchema.parse({
      resumeSession: true,
      loadSession: false,
      listSessions: false,
      cancelTurn: true,
      steerTurn: false,
      requestPermission: true,
      thinkingStream: false,
      planStream: false,
      diffStream: false,
      imageInput: false,
      embeddedContext: false,
      rewindCheckpoint: false,
    });

    const daemon = new MachineDaemon({
      baseDir,
      port: 0,
      autoConnectHub: false,
      autoProbeHarnessesOnStart: true,
      managedBy: "app",
      shellCapturer: async () => await shellCapturePromise,
      harnessAdapters: new Map<HarnessId, HarnessAdapter>([
        [
          "codex",
          {
            harnessId: "codex",
            getDefaultCapabilities: () => stubCapabilities,
            probe: async () => {
              probeCount += 1;
              observedPathAtProbe = daemon.getShellEnv().PATH;
              return {
                status: "ready",
                capabilities: stubCapabilities,
                models: [
                  {
                    id: "gpt-5-codex",
                    name: "GPT-5 Codex",
                    isDefault: true,
                    supportedThinkingLevels: [],
                  },
                ],
              };
            },
            createSession: async () => {
              throw new Error("not used");
            },
            resumeSession: async () => {
              throw new Error("not used");
            },
            prompt: async () => {
              throw new Error("not used");
            },
            cancel: async () => undefined,
            unloadSession: async () => undefined,
            isSessionLoaded: () => false,
            dispose: async () => undefined,
          },
        ],
      ]),
    });

    let conn: TransportConnection | null = null;
    try {
      const discovery = await daemon.start();
      await new Promise((resolve) => setTimeout(resolve, 40));
      // Must NOT auto-probe on first-ever app-managed launch before Keychain primer
      expect(probeCount).toBe(0);

      const connected = await connectLoopback(discovery.wsUrl, discovery.loopbackToken);
      conn = connected.connection;

      const refreshPromise = connected.mux.request("harness.catalog.refresh", {
        harnessIds: ["codex"],
      });
      await new Promise((resolve) => setTimeout(resolve, 30));
      // Still waiting on initial login-shell PATH capture
      expect(probeCount).toBe(0);

      resolveShellCapture({ PATH: "/opt/custom-shell-bin:/usr/bin" });
      await refreshPromise;

      expect(probeCount).toBe(1);
      expect(observedPathAtProbe).toBe("/opt/custom-shell-bin:/usr/bin");
    } finally {
      await conn?.close();
      await daemon.shutdown({ reason: "test_cleanup" });
    }
  });
});

async function localService(
  run: (daemon: MachineDaemon, mux: StreamMux, connect: () => Promise<StreamMux>) => Promise<void>,
) {
  const daemon = new MachineDaemon({
    baseDir: createTempDir(),
    port: 0,
    autoConnectHub: false,
    autoProbeHarnessesOnStart: false,
    shellCapturer: async () => ({}),
    managedBy: "app",
  });
  const discovery = await daemon.start();
  const clients: TransportConnection[] = [];
  async function connect() {
    const { connection, mux } = await connectLoopback(discovery.wsUrl, discovery.loopbackToken);
    clients.push(connection);
    return mux;
  }
  try {
    await run(daemon, await connect(), connect);
  } finally {
    for (const client of clients) await client.close();
    await daemon.shutdown({ drainTimeoutMs: 1 });
  }
}

it("preflight reports active turns without scheduling a shutdown or blocking admission", () =>
  localService(async (daemon, mux) => {
    const turn = Promise.withResolvers<void>();
    void daemon.trackActiveTurn("running", turn.promise);
    const preflight = () => mux.request("machine.drain", { action: "preflight" });
    expect(await preflight()).toEqual({
      activeTurns: 1,
      pendingApprovals: 0,
      activeTerminals: 0,
      inFlight: 0,
      draining: false,
    });
    turn.resolve();
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(await preflight()).toMatchObject({ activeTurns: 0, draining: false });
  }));

it("only the lease owner can cancel, and expiry never schedules shutdown", () =>
  localService(async (daemon, mux, connect) => {
    const peer = await connect();
    const lease = crypto.randomUUID();
    const begin = { action: "begin", lease };
    const cancel = { action: "cancel", lease };
    const probe = () => peer.request("machine.drain", { action: "preflight" });
    const turn = Promise.withResolvers<void>();
    void daemon.trackActiveTurn("running", turn.promise);
    expect(await mux.request("machine.drain", begin)).toBe("busy");
    expect(await mux.request("machine.drain", { ...begin, wait: true })).toBe("started");
    expect(await peer.request("machine.drain", cancel)).toBe("expired");
    expect(await probe()).toMatchObject({ draining: true });
    for (const method of [
      "session.create",
      "session.prompt",
      "pty.spawn",
      "project.scripts.run",
      "machine.shutdown",
    ]) {
      await expect(peer.request(method, {})).rejects.toMatchObject({ code: "conflict" });
    }
    expect(await mux.request("machine.drain", cancel)).toBe("cancelled");
    expect(await probe()).toMatchObject({ draining: false });
    const next = { action: "begin", lease: crypto.randomUUID(), wait: true };
    expect(await mux.request("machine.drain", next)).toBe("started");
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now + 60_001);
    try {
      expect(await probe()).toMatchObject({ draining: false });
      expect(await mux.request("machine.drain", { action: "commit", lease: next.lease })).toBe(
        "expired",
      );
    } finally {
      clock.mockRestore();
      turn.resolve();
    }
    await expect(peer.request("session.create", {})).rejects.toMatchObject({
      code: "invalid_request",
    });
  }));

it("commits only after work finishes or a separate explicit force confirmation", () =>
  localService(async (daemon, mux) => {
    const lease = crypto.randomUUID();
    const turn = Promise.withResolvers<void>();
    void daemon.trackActiveTurn("running", turn.promise);
    expect(await mux.request("machine.drain", { action: "begin", lease, wait: true })).toBe(
      "started",
    );
    const commit = { action: "commit", lease };
    expect(await mux.request("machine.drain", commit)).toBe("busy");
    await expect(
      mux.request("machine.drain", { ...commit, confirmInterrupt: "true" }),
    ).rejects.toMatchObject({ code: "invalid_request" });
    expect(await mux.request("machine.drain", { ...commit, confirmInterrupt: true })).toBe(
      "accepted",
    );
    await vi.waitFor(() => expect(mux.state).toBe("closed"));
    turn.resolve();
  }));

it("releases a disconnected owner's lease but never on a peer disconnect", () =>
  localService(async (_daemon, mux, connect) => {
    const owner = await connect();
    expect(
      await owner.request("machine.drain", { action: "begin", lease: crypto.randomUUID() }),
    ).toBe("started");
    const peer = await connect();
    peer.close();
    const check = () => mux.request("machine.drain", { action: "preflight" });
    expect(await check()).toMatchObject({ draining: true });
    owner.close();
    await vi.waitFor(async () => expect(await check()).toMatchObject({ draining: false }));
  }));
