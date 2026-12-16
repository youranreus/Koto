import { describe, expect, it } from "vitest";
import { DevDiagnosticsStore, redactSensitiveText } from "./dev-diagnostics.ts";

describe("dev-diagnostics redaction and store", () => {
  it("redacts bearer tokens, API keys, enrollment codes, cookies, and JSON secret fields", () => {
    const raw = [
      "Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload.sig",
      "koto://enroll?hub=https://hub.example.com&role=client&code=secret-enroll-code-123",
      'daemon={"token":"0123456789abcdef0123456789abcdef","loopbackToken":"lb-secret-987654321","apiKey":"sk-ant-api03-secretvalue123456"}',
      "loopback_token=lb-query-secret-555",
      "Cookie: session=super-secret-cookie-value",
      "password=my-top-secret-pass",
    ].join("\n");

    const cleaned = redactSensitiveText(raw);
    expect(cleaned).not.toContain("eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9");
    expect(cleaned).not.toContain("secret-enroll-code-123");
    expect(cleaned).not.toContain("0123456789abcdef0123456789abcdef");
    expect(cleaned).not.toContain("lb-secret-987654321");
    expect(cleaned).not.toContain("lb-query-secret-555");
    expect(cleaned).not.toContain("sk-ant-api03-secretvalue123456");
    expect(cleaned).not.toContain("super-secret-cookie-value");
    expect(cleaned).not.toContain("my-top-secret-pass");
    expect(cleaned).toContain("[已脱敏]");
  });

  it("tracks default web:mock diagnostics without requiring Hub and updates from Electron reports", () => {
    const store = new DevDiagnosticsStore();
    const initial = store.snapshot();

    expect(initial.mode).toBe("web:mock");
    expect(initial.versions.node).toBe(process.version);
    expect(initial.hub.required).toBe(false);
    expect(initial.hub.status).toBe("unpaired");
    expect(initial.window.connected).toBe(false);
    expect(initial.ipc.originChecked).toBe(true);
    expect(initial.harnesses).toEqual([]);

    store.updateElectron("win-dev", {
      mode: "desktop:dev",
      electronVersion: "45.7.0",
      machineVersion: "0.1.0",
      window: {
        connected: true,
        count: 1,
        windows: 1,
        url: "http://127.0.0.1:5173/app",
        sandbox: true,
        contextIsolation: true,
      },
      ipc: {
        channels: ["desktop:local", "desktop:files", "desktop:diff", "desktop:terminal"],
        totalCalls: 14,
        errorCount: 1,
        lastError: "Authorization: Bearer super-secret-token",
        originChecked: true,
      },
      machine: {
        instance: "default",
        harnessMode: "test",
        discoveryHome: "/tmp/koto-dev/default/machine-home",
        desktopDataDir: "/tmp/koto-dev/default/desktop-data",
        workspaceDir: "/tmp/koto-dev/default/workspace",
        logsDir: "/tmp/koto-dev/default/logs",
        connected: true,
        fallbackBlocked: true,
        machineId: "machine-dev-1",
        epochId: "epoch-1",
        pid: 12345,
        managedBy: "cli",
        lastError: null,
      },
      hub: {
        status: "unpaired",
        required: false,
        note: "当前联调无须启动真实 Hub",
      },
      sessionSync: {
        projectCount: 1,
        sessionCount: 2,
        activeProjectId: "proj-1",
        activeSessionId: "sess-1",
        detail: "ready",
        revision: 9,
        pendingRequests: 1,
        turnActive: false,
      },
      harnesses: [
        {
          id: "codex",
          name: "Codex（开发测试）",
          available: true,
          unavailableReason: null,
          modelCount: 1,
          models: ["dev-test-model"],
        },
      ],
      logs: [
        {
          timestamp: "2026-12-16T12:00:00.000Z",
          level: "info",
          source: "main",
          message: "Connected with token=abcd1234efgh5678",
        },
      ],
    });

    const live = store.snapshot();
    expect(live.mode).toBe("desktop:dev");
    expect(live.versions.electron).toBe("45.7.0");
    expect(live.versions.machine).toBe("0.1.0");
    expect(live.machine.connected).toBe(true);
    expect(live.machine.fallbackBlocked).toBe(true);
    expect(live.ipc.lastError).not.toContain("super-secret-token");
    expect(live.ipc.lastError).toContain("[已脱敏]");
    expect(live.sessionSync.sessionCount).toBe(2);
    expect(live.harnesses).toHaveLength(1);
    expect(live.logs[0]?.message).not.toContain("abcd1234efgh5678");
    expect(live.logs[0]?.message).toContain("[已脱敏]");

    // A second concurrent desktop:dev instance appears in instances and takes active focus on update.
    store.updateElectron("win-dev-2", {
      mode: "desktop:dev",
      electronVersion: "45.7.0",
      machineVersion: "0.1.0",
      window: {
        connected: true,
        count: 1,
        windows: 1,
        url: "http://127.0.0.1:5173/app",
        sandbox: true,
        contextIsolation: true,
      },
      ipc: {
        channels: ["desktop:local"],
        totalCalls: 3,
        errorCount: 0,
        lastError: null,
        originChecked: true,
      },
      machine: {
        instance: "beta",
        harnessMode: "test",
        discoveryHome: "/tmp/koto-dev/beta/machine-home",
        desktopDataDir: "/tmp/koto-dev/beta/desktop-data",
        workspaceDir: "/tmp/koto-dev/beta/workspace",
        logsDir: "/tmp/koto-dev/beta/logs",
        connected: true,
        fallbackBlocked: true,
        machineId: "machine-dev-2",
        epochId: "epoch-2",
        pid: 23456,
        managedBy: "cli",
        lastError: null,
      },
      hub: {
        status: "unpaired",
        required: false,
        note: "当前联调无须启动真实 Hub",
      },
      sessionSync: {
        projectCount: 0,
        sessionCount: 0,
        activeProjectId: null,
        activeSessionId: null,
        detail: "idle",
        revision: 1,
        pendingRequests: 0,
        turnActive: false,
      },
      harnesses: [],
      logs: [],
    });

    const dual = store.snapshot();
    expect(dual.instances).toHaveLength(2);
    expect(dual.instances.map((i) => i.instance)).toEqual(["default", "beta"]);
    expect(dual.machine.instance).toBe("beta");

    store.removeElectron("win-dev");
    store.removeElectron("win-dev-2");
    const afterDisconnect = store.snapshot();
    expect(afterDisconnect.mode).toBe("web:mock");
    expect(afterDisconnect.window.connected).toBe(false);
    expect(afterDisconnect.machine.connected).toBe(false);
  });
});
