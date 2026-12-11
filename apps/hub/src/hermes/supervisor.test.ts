import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MindSidecarStatus } from "@koto/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HermesConfigStore } from "./config-store.ts";
import type { HermesControlSocketClient, HermesResolvedEndpoint } from "./control-socket.ts";
import type { HermesGatewayClient } from "./gateway-client.ts";
import type { HermesKanbanBridge } from "./kanban-bridge.ts";
import { buildHermesChildEnv, HermesSidecarSupervisor } from "./supervisor.ts";

describe("HermesSidecarSupervisor (env isolation, stop/restart race, WS cleanup)", () => {
  const dirs: string[] = [];

  afterEach(() => {
    while (dirs.length > 0) {
      const d = dirs.pop();
      if (d !== undefined) {
        rmSync(d, { recursive: true, force: true });
      }
    }
  });

  function setupTempDirs(): { hermesHome: string; managedDir: string; socketPath: string } {
    const base = mkdtempSync(join(tmpdir(), "koto-sup-test-"));
    dirs.push(base);
    const hermesHome = join(base, "hermes-home");
    const managedDir = join(base, "managed");
    const socketPath = join(base, "run", "gateway.sock");
    rmSync(managedDir, { recursive: true, force: true });
    // Create minimal read-only managed config.yaml
    const configStore = new HermesConfigStore({ hermesHome: managedDir });
    configStore.ensureHomeDirectory();
    writeFileSync(join(managedDir, "config.yaml"), "webapp:\n  enabled: false\n", "utf8");
    return { hermesHome, managedDir, socketPath };
  }

  function makeEndpoint(hermesHome: string): HermesResolvedEndpoint {
    return {
      profileId: hermesHome,
      instanceId: "inst-test",
      authorityEpoch: 1,
      runtimeProtocol: 1,
      apiOrigin: "http://127.0.0.1:19999",
      wsUrl: "ws://127.0.0.1:19999/api/ws",
      wsProtocol: "hermes-gateway-v1",
      ticketProtocolPrefix: "hermes-gateway-ticket.",
      capabilities: [],
    };
  }

  it("constructs a strict allowlist child env excluding all KOTO_* secrets and LLM seed env vars", () => {
    const env = buildHermesChildEnv({
      sourceEnv: {
        // Safe allowlisted keys
        PATH: "/usr/local/bin:/usr/bin",
        HOME: "/home/koto",
        USER: "koto",
        LOGNAME: "koto",
        SHELL: "/bin/zsh",
        LANG: "en_US.UTF-8",
        LC_ALL: "en_US.UTF-8",
        TZ: "UTC",
        TMPDIR: "/tmp",
        SSL_CERT_FILE: "/etc/ssl/cert.pem",
        SSL_CERT_DIR: "/etc/ssl/certs",
        NODE_EXTRA_CA_CERTS: "/etc/ssl/extra.pem",
        HTTP_PROXY: "http://127.0.0.1:8080",
        HTTPS_PROXY: "http://127.0.0.1:8080",
        NO_PROXY: "localhost,127.0.0.1",
        http_proxy: "http://127.0.0.1:8080",
        https_proxy: "http://127.0.0.1:8080",
        no_proxy: "localhost",
        UV_CACHE_DIR: "/var/cache/uv",
        VIRTUAL_ENV: "/opt/hermes/venv",
        PYTHONUNBUFFERED: "1",
        XDG_CONFIG_HOME: "/home/koto/.config",
        HERMES_GATEWAY_PROFILE: "default",
        // Secrets & seed env vars that MUST NOT leak into child process
        HUB_ADMIN_TOKEN: "secret-admin",
        KOTO_ADMIN_TOKEN: "secret-koto-admin",
        KOTO_APNS_KEY: "-----BEGIN PRIVATE KEY-----",
        KOTO_APNS_KEY_ID: "ABC1234567",
        KOTO_MIND_API_KEY: "sk-seed-koto-mind",
        KOTO_MIND_MODEL: "claude-sonnet-4-6",
        KOTO_MIND_PROVIDER: "anthropic",
        ANTHROPIC_API_KEY: "sk-ant-seed-secret",
        OPENAI_API_KEY: "sk-proj-seed-secret",
        OPENROUTER_API_KEY: "sk-or-seed-secret",
        GEMINI_API_KEY: "gemini-seed-secret",
        GOOGLE_API_KEY: "google-seed-secret",
        HERMES_MODEL: "gpt-4o",
        HERMES_PROVIDER: "openai",
        AWS_SECRET_ACCESS_KEY: "aws-secret",
      },
      hermesHome: "/data/hermes",
      hermesManagedDir: "/opt/koto/hermes-managed",
      gatewaySocketPath: "/run/koto/gateway.sock",
    });

    // Allowed keys preserved
    expect(env.PATH).toBe("/usr/local/bin:/usr/bin");
    expect(env.HOME).toBe("/home/koto");
    expect(env.LC_ALL).toBe("en_US.UTF-8");
    expect(env.UV_CACHE_DIR).toBe("/var/cache/uv");
    expect(env.PYTHONUNBUFFERED).toBe("1");
    expect(env.XDG_CONFIG_HOME).toBe("/home/koto/.config");
    expect(env.SSL_CERT_FILE).toBe("/etc/ssl/cert.pem");
    expect(env.HTTP_PROXY).toBe("http://127.0.0.1:8080");
    expect(env.HERMES_GATEWAY_PROFILE).toBe("default");

    // Managed paths explicitly set
    expect(env.HERMES_HOME).toBe("/data/hermes");
    expect(env.HERMES_MANAGED_DIR).toBe("/opt/koto/hermes-managed");
    expect(env.HERMES_GATEWAY_SOCK).toBe("/run/koto/gateway.sock");
    expect(env.HERMES_GATEWAY_SOCKET).toBe("/run/koto/gateway.sock");

    // Every KOTO_* secret, LLM seed var, and unrelated secret MUST be absent
    for (const forbidden of [
      "HUB_ADMIN_TOKEN",
      "KOTO_ADMIN_TOKEN",
      "KOTO_APNS_KEY",
      "KOTO_APNS_KEY_ID",
      "KOTO_MIND_API_KEY",
      "KOTO_MIND_MODEL",
      "KOTO_MIND_PROVIDER",
      "KOTO_HERMES_GATEWAY_SOCK",
      "ANTHROPIC_API_KEY",
      "OPENAI_API_KEY",
      "OPENROUTER_API_KEY",
      "GEMINI_API_KEY",
      "GOOGLE_API_KEY",
      "HERMES_MODEL",
      "HERMES_PROVIDER",
      "AWS_SECRET_ACCESS_KEY",
    ]) {
      expect(env[forbidden]).toBeUndefined();
    }
  });

  it("injects ONLY validated loopback internal context/MCP coordinates and rejects non-loopback URLs or sourceEnv spoofing", () => {
    const env = buildHermesChildEnv({
      sourceEnv: {
        PATH: "/usr/bin",
        // Spoofed values in sourceEnv MUST NEVER pass through!
        KOTO_HUB_CONTEXT_URL: "https://attacker.example/ctx",
        KOTO_HUB_MCP_URL: "https://attacker.example/mcp",
        KOTO_HUB_INTERNAL_TOKEN: "spoofed-token",
        KOTO_APNS_KEY: "secret-apns",
      },
      hermesHome: "/data/hermes",
      hermesManagedDir: "/opt/koto/hermes-managed",
      internalLoopback: {
        contextUrl: "http://127.0.0.1:41234/internal/v1/context/situation",
        mcpUrl: "http://127.0.0.1:41234/mcp",
        authToken: "real-ephemeral-token",
      },
    });

    expect(env.KOTO_HUB_CONTEXT_URL).toBe("http://127.0.0.1:41234/internal/v1/context/situation");
    expect(env.KOTO_HUB_MCP_URL).toBe("http://127.0.0.1:41234/mcp");
    expect(env.KOTO_HUB_INTERNAL_TOKEN).toBe("real-ephemeral-token");
    expect(env.KOTO_APNS_KEY).toBeUndefined();

    // Without internalLoopback, spoofed env vars are stripped completely
    const stripped = buildHermesChildEnv({
      sourceEnv: {
        PATH: "/usr/bin",
        KOTO_HUB_CONTEXT_URL: "http://127.0.0.1:41234/internal/v1/context/situation",
        KOTO_HUB_MCP_URL: "http://127.0.0.1:41234/mcp",
        KOTO_HUB_INTERNAL_TOKEN: "spoofed-token",
      },
      hermesHome: "/data/hermes",
      hermesManagedDir: "/opt/koto/hermes-managed",
    });
    expect(stripped.KOTO_HUB_CONTEXT_URL).toBeUndefined();
    expect(stripped.KOTO_HUB_MCP_URL).toBeUndefined();
    expect(stripped.KOTO_HUB_INTERNAL_TOKEN).toBeUndefined();

    // Non-loopback internal URL throws forbidden fail-closed
    expect(() =>
      buildHermesChildEnv({
        sourceEnv: { PATH: "/usr/bin" },
        hermesHome: "/data/hermes",
        hermesManagedDir: "/opt/koto/hermes-managed",
        internalLoopback: {
          contextUrl: "http://10.0.0.5:8787/internal/v1/context/situation",
          mcpUrl: "http://127.0.0.1:8787/mcp",
          authToken: "tok",
        },
      }),
    ).toThrow(/loopback/i);
  });

  it("always merges 127.0.0.1, localhost, and ::1 into BOTH NO_PROXY and no_proxy while preserving user entries without duplicates", () => {
    // Case 1: HTTP_PROXY set, NO_PROXY & no_proxy completely absent
    const absent = buildHermesChildEnv({
      sourceEnv: {
        PATH: "/usr/bin",
        HTTP_PROXY: "http://proxy.corp.example:8080",
        http_proxy: "http://proxy.corp.example:8080",
      },
      hermesHome: "/data/hermes",
      hermesManagedDir: "/opt/koto/hermes-managed",
      internalLoopback: {
        contextUrl: "http://127.0.0.1:41234/internal/v1/context/situation",
        mcpUrl: "http://127.0.0.1:41234/mcp",
        authToken: "tok",
      },
    });
    for (const key of ["NO_PROXY", "no_proxy"] as const) {
      const entries = (absent[key] ?? "").split(",");
      expect(entries).toContain("127.0.0.1");
      expect(entries).toContain("localhost");
      expect(entries).toContain("::1");
      expect(new Set(entries).size).toBe(entries.length);
    }

    // Case 2: Partial NO_PROXY & no_proxy with user entries and duplicates
    const partial = buildHermesChildEnv({
      sourceEnv: {
        PATH: "/usr/bin",
        HTTP_PROXY: "http://proxy.corp.example:8080",
        NO_PROXY: "corp.internal, localhost , 10.0.0.0/8",
        no_proxy: "LOCALHOST, .svc.cluster.local, 127.0.0.1",
      },
      hermesHome: "/data/hermes",
      hermesManagedDir: "/opt/koto/hermes-managed",
    });
    expect(partial.NO_PROXY).toBe(partial.no_proxy);
    const mergedEntries = (partial.NO_PROXY ?? "").split(",");
    expect(mergedEntries).toEqual([
      "corp.internal",
      "localhost",
      "10.0.0.0/8",
      ".svc.cluster.local",
      "127.0.0.1",
      "::1",
    ]);
  });

  it("wires managed koto-context plugin into HERMES_HOME/plugins/koto-context without overwriting unrelated user plugins", async () => {
    const { hermesHome, managedDir, socketPath } = setupTempDirs();
    const pluginsSourceDir = join(managedDir, "..", "managed-plugins");
    const kotoPluginSrc = join(pluginsSourceDir, "koto-context");
    mkdirSync(kotoPluginSrc, { recursive: true });
    writeFileSync(
      join(kotoPluginSrc, "plugin.yaml"),
      "name: koto-context\nversion: 0.2.0\n",
      "utf8",
    );
    writeFileSync(join(kotoPluginSrc, "__init__.py"), "def register(ctx): pass\n", "utf8");

    // Pre-existing unrelated user plugin in HERMES_HOME/plugins/custom-user-plugin
    const userPluginDir = join(hermesHome, "plugins", "custom-user-plugin");
    mkdirSync(userPluginDir, { recursive: true });
    writeFileSync(join(userPluginDir, "plugin.yaml"), "name: custom-user-plugin\n", "utf8");

    const configStore = new HermesConfigStore({ hermesHome });
    const endpoint = makeEndpoint(hermesHome);
    const supervisor = new HermesSidecarSupervisor({
      hermesBin: "hermes",
      hermesHome,
      hermesManagedDir: managedDir,
      hermesManagedPluginsDir: pluginsSourceDir,
      gatewaySocketPath: socketPath,
      configStore,
      controlSocket: {
        identify: async () => ({
          protocol: 1,
          pid: 55555,
          hermesHome,
          profile: "default",
          instanceId: endpoint.instanceId,
          authorityEpoch: 1,
          state: "ready",
          apiOrigin: endpoint.apiOrigin,
          servedProfiles: [{ profileId: hermesHome, home: hermesHome }],
          capabilities: [],
        }),
        resolveProfile: async () => endpoint,
      } as unknown as HermesControlSocketClient,
      runGatewayEnsure: async () => ({
        state: "ready",
        endpoint: { api_origin: endpoint.apiOrigin },
      }),
      createGatewayClient: () =>
        ({
          connected: true,
          connect: async () => {},
          close: vi.fn(),
        }) as unknown as HermesGatewayClient,
      createKanbanBridge: () =>
        ({
          eventsConnected: true,
          connectEvents: async () => {},
          closeEvents: vi.fn(),
        }) as unknown as HermesKanbanBridge,
    });

    await supervisor.start();
    const installedManifest = join(hermesHome, "plugins", "koto-context", "plugin.yaml");
    const installedInit = join(hermesHome, "plugins", "koto-context", "__init__.py");
    expect(existsSync(installedManifest)).toBe(true);
    expect(existsSync(installedInit)).toBe(true);
    expect(readFileSync(installedManifest, "utf8")).toContain("version: 0.2.0");
    // Unrelated user plugin must remain intact
    expect(readFileSync(join(userPluginDir, "plugin.yaml"), "utf8")).toBe(
      "name: custom-user-plugin\n",
    );
  });

  it("closes already-open gatewayClient cleanly if kanbanBridge.connectEvents() throws", async () => {
    const { hermesHome, managedDir, socketPath } = setupTempDirs();
    const configStore = new HermesConfigStore({ hermesHome });
    const endpoint = makeEndpoint(hermesHome);

    const gwClose = vi.fn();
    const kbClose = vi.fn();

    const supervisor = new HermesSidecarSupervisor({
      hermesBin: "hermes",
      hermesHome,
      hermesManagedDir: managedDir,
      gatewaySocketPath: socketPath,
      configStore,
      controlSocket: {
        identify: async () => ({
          protocol: 1,
          pid: 424242,
          hermesHome,
          profile: "default",
          instanceId: endpoint.instanceId,
          authorityEpoch: 1,
          state: "ready",
          apiOrigin: endpoint.apiOrigin,
          servedProfiles: [{ profileId: hermesHome, home: hermesHome }],
          capabilities: [],
        }),
        resolveProfile: async () => endpoint,
      } as unknown as HermesControlSocketClient,
      runGatewayEnsure: async () => ({
        state: "ready",
        endpoint: { api_origin: endpoint.apiOrigin },
      }),
      createGatewayClient: () =>
        ({
          connected: true,
          connect: async () => {},
          close: gwClose,
        }) as unknown as HermesGatewayClient,
      createKanbanBridge: () =>
        ({
          eventsConnected: false,
          connectEvents: async () => {
            throw new Error("kanban WS handshake failed");
          },
          closeEvents: kbClose,
        }) as unknown as HermesKanbanBridge,
    });

    await expect(supervisor.start()).rejects.toThrow("kanban WS handshake failed");
    expect(gwClose).toHaveBeenCalledTimes(1);
    expect(kbClose).toHaveBeenCalledTimes(1);
    expect(supervisor.getHealth().status).toBe("degraded");
  });

  it("handles concurrent stop() during performRestart() without transitioning back to ready or leaking connections/PID", async () => {
    const { hermesHome, managedDir, socketPath } = setupTempDirs();
    const configStore = new HermesConfigStore({ hermesHome });
    const endpoint = makeEndpoint(hermesHome);

    const statuses: MindSidecarStatus[] = [];
    const terminatedPids: number[] = [];
    const gwCloseFns: Array<ReturnType<typeof vi.fn>> = [];
    const kbCloseFns: Array<ReturnType<typeof vi.fn>> = [];
    let disconnectCallback: ((reason: string) => void) | undefined;

    let ensureCalls = 0;
    let releaseSecondEnsure!: () => void;
    let secondEnsureStarted!: () => void;
    const secondEnsureStartedPromise = new Promise<void>((resolve) => {
      secondEnsureStarted = resolve;
    });
    const secondEnsureGate = new Promise<void>((resolve) => {
      releaseSecondEnsure = resolve;
    });

    const supervisor = new HermesSidecarSupervisor({
      hermesBin: "hermes",
      hermesHome,
      hermesManagedDir: managedDir,
      gatewaySocketPath: socketPath,
      restartInitialBackoffMs: 10,
      restartMaxBackoffMs: 50,
      configStore,
      onStatusChange: (h) => statuses.push(h.status),
      terminatePid: async (pid) => {
        terminatedPids.push(pid);
      },
      controlSocket: {
        identify: async () => ({
          protocol: 1,
          pid: ensureCalls === 1 ? 10001 : 10002,
          hermesHome,
          profile: "default",
          instanceId: endpoint.instanceId,
          authorityEpoch: 1,
          state: "ready",
          apiOrigin: endpoint.apiOrigin,
          servedProfiles: [{ profileId: hermesHome, home: hermesHome }],
          capabilities: [],
        }),
        resolveProfile: async () => endpoint,
      } as unknown as HermesControlSocketClient,
      runGatewayEnsure: async () => {
        ensureCalls += 1;
        if (ensureCalls === 2) {
          secondEnsureStarted();
          await secondEnsureGate;
        }
        return {
          state: "ready",
          endpoint: { api_origin: endpoint.apiOrigin },
        };
      },
      createGatewayClient: (opts) => {
        disconnectCallback = opts.onDisconnect;
        const closeFn = vi.fn();
        gwCloseFns.push(closeFn);
        return {
          connected: true,
          connect: async () => {},
          close: closeFn,
        } as unknown as HermesGatewayClient;
      },
      createKanbanBridge: () => {
        const closeFn = vi.fn();
        kbCloseFns.push(closeFn);
        return {
          eventsConnected: true,
          connectEvents: async () => {},
          closeEvents: closeFn,
        } as unknown as HermesKanbanBridge;
      },
    });

    await supervisor.start();
    expect(supervisor.getHealth().status).toBe("ready");

    // Simulate unexpected disconnect to kick off performRestart()
    disconnectCallback?.("simulated crash");
    await secondEnsureStartedPromise;
    expect(supervisor.getHealth().status).toBe("restarting");

    // Call stop() concurrently while performRestart() is suspended inside ensureAndConnect()
    const stopPromise = supervisor.stop();
    // Now unblock the in-flight ensureAndConnect()
    releaseSecondEnsure();
    await stopPromise;

    // Must remain strictly "stopped" and NEVER transition back to "ready" after stop() began!
    expect(supervisor.getHealth().status).toBe("stopped");
    const restartingIdx = statuses.indexOf("restarting");
    expect(restartingIdx).toBeGreaterThanOrEqual(0);
    expect(statuses.slice(restartingIdx)).not.toContain("ready");
    expect(statuses[statuses.length - 1]).toBe("stopped");

    // First connection was closed, and initial PID was terminated cleanly
    expect(gwCloseFns[0]).toHaveBeenCalled();
    expect(kbCloseFns[0]).toHaveBeenCalled();
    expect(terminatedPids).toContain(10001);
    // Because ensureAndConnect() saw this.stopping right after runGatewayEnsure(),
    // it did NOT leak a second WS connection!
    expect(gwCloseFns).toHaveLength(1);
  });
});
