import { describe, expect, it } from "vitest";
import {
  applyNodeOutboundStabilityPatches,
  MIN_HAPPY_EYEBALLS_TIMEOUT_MS,
  resolveProxyEnvSummary,
  type SocketLikePrototype,
  TARGET_HAPPY_EYEBALLS_TIMEOUT_MS,
} from "./outbound-stability.ts";

describe("Node.js 26 outbound stability patches (ADR-0009)", () => {
  it("suppresses EINVAL on macOS Socket.prototype.setTypeOfService while rethrowing other errors", () => {
    const calls: number[] = [];
    const mockProto: SocketLikePrototype = {
      setTypeOfService(this: unknown, tos: number) {
        calls.push(tos);
        if (tos === 0x10) {
          const err = new Error("setsockopt EINVAL") as NodeJS.ErrnoException;
          err.code = "EINVAL";
          throw err;
        }
        if (tos === 0x20) {
          const err = new Error("bad fd") as NodeJS.ErrnoException;
          err.code = "EBADF";
          throw err;
        }
        return this;
      },
    };

    const report = applyNodeOutboundStabilityPatches({
      platform: "darwin",
      socketPrototype: mockProto,
      netApi: {},
      httpGlobalAgent: { keepAlive: true },
      httpsGlobalAgent: { keepAlive: true },
      globalTarget: {},
      env: {},
    });

    try {
      expect(report.setTypeOfService.status).toBe("applied");

      const fakeSocket = { id: "sock-1" };
      // EINVAL is swallowed and returns receiver
      expect(mockProto.setTypeOfService?.call(fakeSocket, 0x10)).toBe(fakeSocket);
      expect(report.setTypeOfService.getSuppressedEinvalCount()).toBe(1);

      // Normal call still succeeds
      expect(mockProto.setTypeOfService?.call(fakeSocket, 0x04)).toBe(fakeSocket);

      // Non-EINVAL errors are NOT swallowed
      expect(() => mockProto.setTypeOfService?.call(fakeSocket, 0x20)).toThrow("bad fd");
      expect(calls).toEqual([0x10, 0x04, 0x20]);

      // Re-applying is idempotent
      const second = applyNodeOutboundStabilityPatches({
        platform: "darwin",
        socketPrototype: mockProto,
        netApi: {},
        httpGlobalAgent: { keepAlive: true },
        httpsGlobalAgent: { keepAlive: true },
        globalTarget: {},
        env: {},
      });
      expect(second.setTypeOfService.status).toBe("already_applied");
    } finally {
      report.restore();
    }

    // Restored cleanly
    expect(() => mockProto.setTypeOfService?.call({}, 0x10)).toThrow("EINVAL");
  });

  it("skips setTypeOfService patch on non-darwin platforms", () => {
    const mockProto: SocketLikePrototype = {
      setTypeOfService() {
        const err = new Error("EINVAL") as NodeJS.ErrnoException;
        err.code = "EINVAL";
        throw err;
      },
    };

    const report = applyNodeOutboundStabilityPatches({
      platform: "linux",
      socketPrototype: mockProto,
      netApi: {},
      httpGlobalAgent: { keepAlive: true },
      httpsGlobalAgent: { keepAlive: true },
      globalTarget: {},
      env: {},
    });

    expect(report.setTypeOfService.status).toBe("skipped_non_darwin");
    expect(() => mockProto.setTypeOfService?.call({}, 0x10)).toThrow("EINVAL");
  });

  it("raises Happy Eyeballs autoSelectFamilyAttemptTimeout to >= 1000ms and preserves higher values", () => {
    let currentTimeout = 250;
    const netApi = {
      getDefaultAutoSelectFamilyAttemptTimeout: () => currentTimeout,
      setDefaultAutoSelectFamilyAttemptTimeout: (v: number) => {
        currentTimeout = v;
      },
    };

    const report = applyNodeOutboundStabilityPatches({
      platform: "linux",
      socketPrototype: {},
      netApi,
      httpGlobalAgent: { keepAlive: true },
      httpsGlobalAgent: { keepAlive: true },
      globalTarget: {},
      env: {},
    });

    expect(report.happyEyeballs.status).toBe("raised");
    expect(report.happyEyeballs.previousTimeoutMs).toBe(250);
    expect(report.happyEyeballs.currentTimeoutMs).toBe(TARGET_HAPPY_EYEBALLS_TIMEOUT_MS);
    expect(currentTimeout).toBeGreaterThanOrEqual(MIN_HAPPY_EYEBALLS_TIMEOUT_MS);

    // Calling again when already >= target leaves it intact
    currentTimeout = 2_500;
    const second = applyNodeOutboundStabilityPatches({
      platform: "linux",
      socketPrototype: {},
      netApi,
      httpGlobalAgent: { keepAlive: true },
      httpsGlobalAgent: { keepAlive: true },
      globalTarget: {},
      env: {},
    });
    expect(second.happyEyeballs.status).toBe("already_compliant");
    expect(second.happyEyeballs.currentTimeoutMs).toBe(2_500);

    report.restore();
    expect(currentTimeout).toBe(250);
  });

  it("preserves EnvHttpProxyAgent dispatcher and HTTP/1.1 keep-alive connection pooling", () => {
    class EnvHttpProxyAgent {
      readonly pooled = true;
    }
    const existingDispatcher = new EnvHttpProxyAgent();
    const dispatcherSym = Symbol.for("undici.globalDispatcher.1");
    const globalTarget: Record<PropertyKey, unknown> = {
      [dispatcherSym]: existingDispatcher,
    };
    const httpGlobalAgent = { keepAlive: false };
    const httpsGlobalAgent = { keepAlive: false };
    const env: NodeJS.ProcessEnv = {
      HTTPS_PROXY: "http://proxy.corp.internal:8080",
      NO_PROXY: "127.0.0.1,localhost",
    };

    const report = applyNodeOutboundStabilityPatches({
      platform: "darwin",
      socketPrototype: {},
      netApi: {},
      httpGlobalAgent,
      httpsGlobalAgent,
      globalTarget,
      env,
    });

    try {
      expect(report.envHttpProxyPooling.status).toBe("preserved_env_proxy");
      expect(report.envHttpProxyPooling.dispatcherName).toBe("EnvHttpProxyAgent");
      expect(report.envHttpProxyPooling.envProxyConfigured).toBe(true);
      expect(report.envHttpProxyPooling.nodeUseEnvProxyEnabled).toBe(true);
      expect(report.envHttpProxyPooling.httpKeepAlive).toBe(true);
      expect(report.envHttpProxyPooling.httpsKeepAlive).toBe(true);
      expect(httpGlobalAgent.keepAlive).toBe(true);
      expect(httpsGlobalAgent.keepAlive).toBe(true);
      // EnvHttpProxyAgent instance must NEVER be clobbered
      expect(globalTarget[dispatcherSym]).toBe(existingDispatcher);
      expect(env.NODE_USE_ENV_PROXY).toBe("1");

      const proxySummary = resolveProxyEnvSummary(env);
      expect(proxySummary.configured).toBe(true);
      expect(proxySummary.httpsProxy).toBe("http://proxy.corp.internal:8080");
      expect(proxySummary.noProxy).toBe("127.0.0.1,localhost");
    } finally {
      report.restore();
    }

    expect(httpGlobalAgent.keepAlive).toBe(false);
    expect(httpsGlobalAgent.keepAlive).toBe(false);
    expect(env.NODE_USE_ENV_PROXY).toBeUndefined();
  });
});
