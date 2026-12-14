import { execFileSync } from "node:child_process";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import {
  accessSync,
  constants,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createSecureServer, type Http2SecureServer, type ServerHttp2Stream } from "node:http2";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { buildApnsCollapseId } from "../apps/hub/src/apns/collapse-id.ts";
import { runHubBackup, runHubRestore } from "../apps/hub/src/backup-restore.ts";
import { HubDaemon } from "../apps/hub/src/daemon.ts";
import { MachineDaemon } from "../apps/machine/src/daemon.ts";
import type {
  HarnessAdapter,
  HarnessCreateSessionInput,
  HarnessPromptCallbacks,
  HarnessPromptInput,
  HarnessPromptResult,
  HarnessResumeSessionInput,
  HarnessSessionHandle,
} from "../apps/machine/src/harness/adapter.ts";
import { enrollMachineWithHub } from "../apps/machine/src/hub-credentials.ts";
import {
  type AuthorizationLevel,
  dispatchProposalRespondResultSchema,
  type EventFrame,
  type HarnessCapabilities,
  type HarnessId,
  panicStatusResultSchema,
  panicTriggerResultSchema,
  type SessionCreateResult,
} from "../packages/protocol/src/index.ts";
import {
  EVENTS_CHANNEL,
  isKotoTransportError,
  LocalLoopbackAdapter,
  WssOutboundAdapter,
} from "../packages/transport/src/index.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "..");

const FAKE_CAPABILITIES: HarnessCapabilities = {
  resumeSession: true,
  loadSession: true,
  listSessions: false,
  cancelTurn: true,
  steerTurn: false,
  requestPermission: false,
  thinkingStream: true,
  planStream: false,
  diffStream: true,
  imageInput: false,
  embeddedContext: false,
  rewindCheckpoint: false,
};

interface FakeAdapterHandle {
  readonly adapter: HarnessAdapter;
  readonly activeRuns: Set<string>;
  readonly cancelledSessionIds: string[];
}

function createFakeAdapter(harnessId: HarnessId): FakeAdapterHandle {
  let seq = 0;
  const loaded = new Set<string>();
  const activeRuns = new Set<string>();
  const cancelledSessionIds: string[] = [];
  const cancelResolvers = new Map<string, () => void>();

  const adapter: HarnessAdapter = {
    harnessId,
    getDefaultCapabilities: () => FAKE_CAPABILITIES,
    async probe() {
      return {
        status: "ready",
        models: [
          { id: `${harnessId}-default`, name: `${harnessId} Default`, supportedThinkingLevels: [] },
        ],
        capabilities: FAKE_CAPABILITIES,
      };
    },
    async createSession(input: HarnessCreateSessionInput): Promise<HarnessSessionHandle> {
      seq += 1;
      loaded.add(input.sessionId);
      return {
        harnessId,
        harnessSessionId: `${harnessId}-sess-${seq}`,
        capabilities: FAKE_CAPABILITIES,
      };
    },
    async resumeSession(input: HarnessResumeSessionInput): Promise<HarnessSessionHandle> {
      loaded.add(input.sessionId);
      return {
        harnessId,
        harnessSessionId: input.harnessSessionId,
        capabilities: FAKE_CAPABILITIES,
      };
    },
    async prompt(
      input: HarnessPromptInput,
      callbacks: HarnessPromptCallbacks,
    ): Promise<HarnessPromptResult> {
      callbacks.onTextDelta(`[${harnessId}] ${input.prompt}`);
      if (input.prompt.includes("[HOLD]")) {
        activeRuns.add(input.sessionId);
        await new Promise<void>((resolveWait) => {
          cancelResolvers.set(input.sessionId, () => {
            activeRuns.delete(input.sessionId);
            resolveWait();
          });
        });
        return { stopReason: "cancelled" };
      }
      return { stopReason: "end_turn" };
    },
    async cancel(sessionId: string) {
      cancelledSessionIds.push(sessionId);
      cancelResolvers.get(sessionId)?.();
      cancelResolvers.delete(sessionId);
    },
    async unloadSession(sessionId: string) {
      loaded.delete(sessionId);
    },
    isSessionLoaded(sessionId: string) {
      return loaded.has(sessionId);
    },
    async dispose() {
      for (const resolveWait of cancelResolvers.values()) {
        resolveWait();
      }
      cancelResolvers.clear();
      activeRuns.clear();
      loaded.clear();
    },
  };

  return { adapter, activeRuns, cancelledSessionIds };
}

function initGitRepo(repoDir: string): void {
  mkdirSync(repoDir, { recursive: true });
  execFileSync("git", ["init", "-q", "-b", "master"], { cwd: repoDir });
  execFileSync("git", ["config", "user.email", "v1@koto.local"], { cwd: repoDir });
  execFileSync("git", ["config", "user.name", "Koto Acceptance"], { cwd: repoDir });
  writeFileSync(join(repoDir, "README.md"), "# Koto v1.0 Acceptance\n", "utf8");
  execFileSync("git", ["add", "README.md"], { cwd: repoDir });
  execFileSync("git", ["commit", "-q", "-m", "initial"], { cwd: repoDir });
}

async function waitFor<T>(
  predicate: () => T | null | undefined | false,
  timeoutMs = 8_000,
  label = "condition",
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = predicate();
    if (val) {
      return val;
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label}`);
}

interface CapturedApnsPush {
  readonly deviceToken: string;
  readonly apnsPushType: string;
  readonly apnsCollapseId: string;
  readonly body: {
    readonly aps: Record<string, unknown>;
    readonly koto: Record<string, unknown>;
  };
}

async function startMockApnsServer(tempDir: string): Promise<{
  readonly endpoint: string;
  readonly ca: Buffer;
  readonly privateKeyPem: string;
  readonly pushes: CapturedApnsPush[];
  close(): Promise<void>;
}> {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const privateKeyPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();

  const keyPath = join(tempDir, "apns-key.pem");
  const certPath = join(tempDir, "apns-cert.pem");
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:prime256v1",
      "-nodes",
      "-keyout",
      keyPath,
      "-out",
      certPath,
      "-days",
      "1",
      "-subj",
      "/CN=127.0.0.1",
      "-addext",
      "subjectAltName=IP:127.0.0.1",
    ],
    { stdio: "pipe" },
  );

  const key = readFileSync(keyPath);
  const cert = readFileSync(certPath);
  const pushes: CapturedApnsPush[] = [];

  const server: Http2SecureServer = createSecureServer({ key, cert });
  server.on("stream", (stream: ServerHttp2Stream, headers) => {
    const chunks: Buffer[] = [];
    stream.on("data", (chunk: Buffer) => chunks.push(chunk));
    stream.on("end", () => {
      const path = String(headers[":path"] ?? "");
      const deviceToken = decodeURIComponent(path.replace(/^\/3\/device\//, ""));
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
        aps: Record<string, unknown>;
        koto: Record<string, unknown>;
      };
      pushes.push({
        deviceToken,
        apnsPushType: String(headers["apns-push-type"] ?? ""),
        apnsCollapseId: String(headers["apns-collapse-id"] ?? ""),
        body,
      });
      stream.respond({ ":status": 200 });
      stream.end();
    });
  });

  await new Promise<void>((resolveListen) => {
    server.listen(0, "127.0.0.1", () => resolveListen());
  });
  const port = (server.address() as AddressInfo).port;

  return {
    endpoint: `https://127.0.0.1:${port}`,
    ca: cert,
    privateKeyPem,
    pushes,
    async close() {
      await new Promise<void>((resolveClose) => {
        server.close(() => resolveClose());
      });
    },
  };
}

function walkSwiftFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir)) {
    const fullPath = join(dir, entry);
    const info = statSync(fullPath);
    if (info.isDirectory()) {
      results.push(...walkSwiftFiles(fullPath));
    } else if (entry.endsWith(".swift")) {
      results.push(fullPath);
    }
  }
  return results;
}

describe("Koto v1.0 Release Gate & Full-Chain Acceptance (#59)", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      await fn?.();
    }
  });

  it("enforces Apple v1.0 delivery configuration, entitlements, URL schemes, and zero #available baseline", () => {
    const pbxproj = readFileSync(join(REPO_ROOT, "apple/Koto.xcodeproj/project.pbxproj"), "utf8");
    expect(pbxproj).toContain("MARKETING_VERSION = 1.0.0;");
    expect(pbxproj).not.toContain("MARKETING_VERSION = 0.1.0;");
    expect(pbxproj).toContain("ENABLE_HARDENED_RUNTIME = YES;");
    expect(pbxproj).toContain("CODE_SIGN_ENTITLEMENTS = Apps/KotoMac/KotoMac.entitlements;");
    expect(pbxproj).toContain("INFOPLIST_FILE = Apps/KotoMac/Info.plist;");
    expect(pbxproj).toContain("CODE_SIGN_ENTITLEMENTS = Apps/KotoIOS/KotoIOS.entitlements;");
    expect(pbxproj).toContain(
      "CODE_SIGN_ENTITLEMENTS = Apps/KotoIOS/KotoIOS.Release.entitlements;",
    );

    const macInfoPlist = readFileSync(join(REPO_ROOT, "apple/Apps/KotoMac/Info.plist"), "utf8");
    expect(macInfoPlist).toContain("<string>koto</string>");
    expect(macInfoPlist).toContain("public.app-category.developer-tools");

    const macEntitlements = readFileSync(
      join(REPO_ROOT, "apple/Apps/KotoMac/KotoMac.entitlements"),
      "utf8",
    );
    expect(macEntitlements).toContain("<key>com.apple.security.app-sandbox</key>");
    expect(macEntitlements).toContain("<false/>");

    const iosInfoPlist = readFileSync(join(REPO_ROOT, "apple/Apps/KotoIOS/Info.plist"), "utf8");
    expect(iosInfoPlist).toContain("<string>koto</string>");
    expect(iosInfoPlist).toContain("<string>remote-notification</string>");
    expect(iosInfoPlist).toContain("<key>ITSAppUsesNonExemptEncryption</key>");
    expect(iosInfoPlist).toContain("<false/>");

    const iosDebugEnt = readFileSync(
      join(REPO_ROOT, "apple/Apps/KotoIOS/KotoIOS.entitlements"),
      "utf8",
    );
    expect(iosDebugEnt).toContain("<string>development</string>");

    const iosReleaseEnt = readFileSync(
      join(REPO_ROOT, "apple/Apps/KotoIOS/KotoIOS.Release.entitlements"),
      "utf8",
    );
    expect(iosReleaseEnt).toContain("<string>production</string>");

    // ExportOptions templates must contain placeholders only (never hardcoded personal Team IDs)
    const macTemplate = readFileSync(
      join(REPO_ROOT, "deploy/apple/ExportOptions-macOS-DeveloperID.plist.template"),
      "utf8",
    );
    expect(macTemplate).toContain("__APPLE_TEAM_ID__");
    expect(macTemplate).toContain("<string>developer-id</string>");

    const iosTemplate = readFileSync(
      join(REPO_ROOT, "deploy/apple/ExportOptions-iOS-TestFlight.plist.template"),
      "utf8",
    );
    expect(iosTemplate).toContain("__APPLE_TEAM_ID__");
    expect(iosTemplate).toContain("<string>app-store-connect</string>");

    // Executable archive scripts and release runbook must exist
    for (const rel of [
      "deploy/scripts/archive-macos.sh",
      "deploy/scripts/archive-ios-testflight.sh",
    ]) {
      accessSync(join(REPO_ROOT, rel), constants.X_OK);
    }
    expect(readFileSync(join(REPO_ROOT, "docs/release/apple-delivery.md"), "utf8")).toContain(
      "archive-macos.sh --dry-run",
    );

    // Zero legacy #available branches across ALL Apple apps and SwiftPM packages (macOS 26 / iOS 26 baseline)
    const packageRoot = join(REPO_ROOT, "apple/Packages");
    const packageNames = readdirSync(packageRoot)
      .filter((name) => statSync(join(packageRoot, name)).isDirectory())
      .sort();
    expect(packageNames).toEqual(["KotoCore", "KotoDesign", "KotoDiffWeb", "KotoProtocol"]);

    const swiftFiles = [...walkSwiftFiles(join(REPO_ROOT, "apple/Apps"))];
    for (const pkg of packageNames) {
      const pkgSources = walkSwiftFiles(join(packageRoot, pkg, "Sources"));
      expect(
        pkgSources.length,
        `Expected Swift sources in apple/Packages/${pkg}/Sources`,
      ).toBeGreaterThan(0);
      swiftFiles.push(...pkgSources);
    }
    expect(swiftFiles.length).toBeGreaterThan(50);
    for (const file of swiftFiles) {
      const content = readFileSync(file, "utf8");
      expect(content, `Unexpected legacy #available check in ${file}`).not.toMatch(
        /#available\s*\(/,
      );
    }
  });

  it("verifies unified M0-M4 live topology: dual-route exclusion, 3-track harnesses, localCeiling, macOS/iOS CAS + APNs collapse withdrawal, Panic Stop, and backup/restore epochId rotation", {
    timeout: 30_000,
  }, async () => {
    const rootDir = mkdtempSync(join(tmpdir(), "koto-v1-acceptance-"));
    cleanups.push(() => rmSync(rootDir, { recursive: true, force: true }));

    const mockApns = await startMockApnsServer(rootDir);
    cleanups.push(() => mockApns.close());

    const hubDataDir = join(rootDir, "hub-data");
    const hub = new HubDaemon({
      dataDir: hubDataDir,
      host: "127.0.0.1",
      port: 0,
      hermesEnabled: false,
      apns: {
        teamId: "TEAM123456",
        keyId: "KEY1234567",
        bundleId: "dev.koto.ios",
        environment: "sandbox",
        privateKeyPem: mockApns.privateKeyPem,
        endpoint: mockApns.endpoint,
        ca: mockApns.ca,
      },
    });
    const hubListen = await hub.start();
    cleanups.push(async () => {
      await hub.shutdown({ drainTimeoutMs: 2_000 });
    });

    const originalHubEpochId = hub.getEpochId();

    // 1. Zero-fingerprint /healthz
    const healthRes = await fetch(`${hubListen.httpUrl}/healthz`);
    expect(healthRes.status).toBe(200);
    expect(await healthRes.text()).toBe("ok");
    expect(healthRes.headers.get("x-powered-by")).toBeNull();

    // 2. Boot Machine A (local Mac, approve-required), Machine B (remote, read-only), and Machine C (remote, auto-dispatch)
    const startEnrolledMachine = async (opts: {
      readonly slug: string;
      readonly name: string;
      readonly localCeiling: AuthorizationLevel;
    }) => {
      const baseDir = join(rootDir, `machine-${opts.slug}`);
      const repoDir = join(rootDir, `repo-${opts.slug}`);
      initGitRepo(repoDir);

      const userdataDir = join(baseDir, "userdata");
      mkdirSync(userdataDir, { recursive: true, mode: 0o700 });
      writeFileSync(
        join(userdataDir, "config.json"),
        JSON.stringify(
          {
            name: opts.name,
            localCeiling: opts.localCeiling,
            maxRuntimeMode: "full-access",
            mindMaxRuntimeMode: "auto-accept-edits",
            allowRemoteTerminal: false,
            loopbackPort: 0,
          },
          null,
          2,
        ),
        { mode: 0o600 },
      );

      const issued = hub.issueLocalEnrollCode({ role: "machine", label: opts.name });
      const enrolled = await enrollMachineWithHub({
        baseDir,
        enrollUri: issued.enrollUri,
        deviceName: opts.name,
      });

      const antigravity = createFakeAdapter("antigravity");
      const codex = createFakeAdapter("codex");
      const claude = createFakeAdapter("claude");

      const daemon = new MachineDaemon({
        baseDir,
        port: 0,
        shellCapturer: async () => ({ PATH: process.env.PATH ?? "/usr/bin:/bin" }),
        autoProbeHarnessesOnStart: false,
        hubBackoff: { initialDelayMs: 30, maxDelayMs: 100, jitterRatio: 0 },
        hubBackfillYieldMs: 0,
        harnessAdapters: new Map<HarnessId, HarnessAdapter>([
          ["antigravity", antigravity.adapter],
          ["codex", codex.adapter],
          ["claude", claude.adapter],
        ]),
      });
      const started = await daemon.start();
      cleanups.push(async () => {
        await daemon.shutdown({ drainTimeoutMs: 2_000 });
      });

      await daemon.waitForHubSynced(6_000);
      const local = await new LocalLoopbackAdapter({
        url: started.wsUrl,
        token: started.loopbackToken,
        handshake: { role: "client", capabilities: ["stream-mux"] },
      }).connect();
      const localMux = local.createStreamMux({ heartbeat: { enabled: false } });
      try {
        await localMux.request(
          "machine.policy.update",
          {
            authorizationLevel: opts.localCeiling,
            mindMaxRuntimeMode: "auto-accept-edits",
          },
          { clientActionId: "initial-machine-grant" },
        );
      } finally {
        localMux.close();
        local.close();
      }
      await waitFor(
        () =>
          hub.getStore().getMachine(enrolled.machineId)?.effectiveAuthorizationLevel ===
          opts.localCeiling,
      );
      return {
        baseDir,
        repoDir,
        daemon,
        machineId: enrolled.machineId,
        epochId: started.epochId,
        adapters: { antigravity, codex, claude },
      };
    };

    const machineA = await startEnrolledMachine({
      slug: "a",
      name: "Local MacBook",
      localCeiling: "approve-required",
    });
    const machineB = await startEnrolledMachine({
      slug: "b",
      name: "Remote Linux Box",
      localCeiling: "read-only",
    });
    const machineC = await startEnrolledMachine({
      slug: "c",
      name: "Remote Auto Runner",
      localCeiling: "auto-dispatch",
    });

    // 3. Connect macOS Client via dual routes: LocalLoopbackAdapter (Machine A) + Hub WSS excluding Machine A
    const daemonJsonPath = join(machineA.baseDir, "userdata", "daemon.json");
    const daemonInfo = JSON.parse(readFileSync(daemonJsonPath, "utf8")) as {
      host: string;
      port: number;
      loopbackToken: string;
      machineId: string;
    };
    const loopbackAdapter = new LocalLoopbackAdapter({
      url: `ws://${daemonInfo.host}:${daemonInfo.port}/ws`,
      token: daemonInfo.loopbackToken,
      handshake: {
        role: "client",
        deviceId: "client-mac-loopback",
        capabilities: ["stream-mux"],
      },
    });
    const loopbackConn = await loopbackAdapter.connect();
    cleanups.push(() => loopbackConn.close());
    const loopbackMux = loopbackConn.createStreamMux();
    const loopbackEvents: EventFrame[] = [];
    loopbackMux.onEvent((ev) => loopbackEvents.push(ev));
    await loopbackMux.subscribe({
      id: "sub-local-a",
      channel: EVENTS_CHANNEL,
      epochId: machineA.epochId,
      afterSeq: 0,
    });

    const connectHubClient = async (deviceName: string) => {
      const issued = hub.issueLocalEnrollCode({ role: "client", label: deviceName });
      const enrollRes = await fetch(`${hubListen.httpUrl}/api/v1/enroll`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          code: issued.code,
          role: "client",
          deviceName,
          platform: deviceName.includes("iOS") ? "ios" : "darwin",
          arch: "arm64",
        }),
      });
      expect(enrollRes.status).toBe(200);
      const creds = (await enrollRes.json()) as { deviceId: string; credential: string };
      const adapter = new WssOutboundAdapter({
        url: hubListen.wsUrl,
        allowInsecureLoopbackWs: true,
        role: "client",
        token: creds.credential,
        deviceId: creds.deviceId,
        capabilities: ["stream-mux"],
      });
      const conn = await adapter.connect();
      cleanups.push(() => conn.close());
      const mux = conn.createStreamMux();
      return { ...creds, mux };
    };

    const macHubClient = await connectHubClient("KotoMac");
    const iosHubClient = await connectHubClient("KotoIOS");

    const macHubEvents: EventFrame[] = [];
    macHubClient.mux.onEvent((ev) => macHubEvents.push(ev));
    await macHubClient.mux.subscribe({
      id: "sub-mac-hub",
      channel: EVENTS_CHANNEL,
      epochId: originalHubEpochId,
      afterSeq: 0,
      excludeMachineIds: [machineA.machineId],
    });

    const iosHubEvents: EventFrame[] = [];
    iosHubClient.mux.onEvent((ev) => iosHubEvents.push(ev));
    await iosHubClient.mux.subscribe({
      id: "sub-ios-hub",
      channel: EVENTS_CHANNEL,
      epochId: originalHubEpochId,
      afterSeq: 0,
    });

    // Register Projects on Machine A (via loopback), Machine B, and Machine C (via Hub proxy)
    const projA = (await loopbackMux.request("project.register", {
      rootPath: machineA.repoDir,
      name: "Koto-Local",
    })) as { project: { projectId: string } };
    const projB = (await iosHubClient.mux.request("project.register", {
      machineId: machineB.machineId,
      rootPath: machineB.repoDir,
      name: "Koto-Remote",
    })) as { project: { projectId: string } };
    const projC = (await macHubClient.mux.request("project.register", {
      machineId: machineC.machineId,
      rootPath: machineC.repoDir,
      name: "Koto-Auto",
    })) as { project: { projectId: string } };

    // Create an active human (origin: user) session on Machine A via loopback; verify dual-route mutual exclusion
    const localSession = (await loopbackMux.request(
      "session.create",
      {
        projectId: projA.project.projectId,
        harnessId: "antigravity",
        title: "Local Loopback Session",
        origin: "user",
        prompt: "[HOLD] Human coding in progress on MacBook",
      },
      { clientActionId: "act-local-sess-1" },
    )) as SessionCreateResult;
    expect(localSession.session.origin).toBe("user");
    await waitFor(
      () => machineA.adapters.antigravity.activeRuns.has(localSession.session.sessionId),
      5_000,
      "active human session turn on Machine A",
    );

    await waitFor(
      () =>
        loopbackEvents.some(
          (e) =>
            e.event === "session.created" &&
            (e.payload.session as { sessionId?: string } | undefined)?.sessionId ===
              localSession.session.sessionId,
        ),
      5_000,
      "loopback session.created event",
    );
    await waitFor(
      () =>
        iosHubEvents.some(
          (e) =>
            e.event === "session.created" &&
            (e.payload.session as { sessionId?: string } | undefined)?.sessionId ===
              localSession.session.sessionId,
        ),
      5_000,
      "iOS Hub session.created event",
    );

    // macOS Hub channel MUST NOT receive Machine A events (ADR-0001 excludeMachineIds invariant)
    expect(
      macHubEvents.some(
        (e) =>
          e.event === "session.created" &&
          (e.payload.session as { sessionId?: string } | undefined)?.sessionId ===
            localSession.session.sessionId,
      ),
    ).toBe(false);

    // 4. Register iOS APNs device token
    const iosDeviceToken = "ab".repeat(32);
    const apnsReg = await fetch(`${hubListen.httpUrl}/api/v1/apns/devices`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${iosHubClient.credential}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ deviceToken: iosDeviceToken, platform: "ios" }),
    });
    expect(apnsReg.status).toBe(200);

    // Helper for internal Hub MCP calls (Mind write primitives)
    const internalInfo = hub.getInternalLoopbackInfo();
    if (internalInfo === null) {
      throw new Error("Missing Hub internal loopback info");
    }
    const mcpCall = async (name: string, args: Record<string, unknown>) => {
      const res = await fetch(internalInfo.mcpUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${internalInfo.authToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: randomUUID(),
          method: "tools/call",
          params: { name, arguments: args },
        }),
      });
      expect(res.status).toBe(200);
      return (await res.json()) as {
        result: { isError: boolean; structuredContent: Record<string, unknown> };
      };
    };

    // 5. Machine B (localCeiling = read-only) MUST reject Mind write dispatch
    const deniedOnB = await mcpCall("create_coding_session", {
      projectId: projB.project.projectId,
      harnessId: "codex",
      title: "Unauthorized Remote Write",
      prompt: "Should be blocked",
      sourceMindSessionId: "mind-v1-check",
    });
    expect(deniedOnB.result.isError).toBe(true);

    // 6. Machine A (localCeiling = approve-required) creates Dispatch Proposal + emits APNs alert push
    const createdProposalRes = await mcpCall("create_coding_session", {
      projectId: projA.project.projectId,
      harnessId: "claude",
      title: "Mind Dispatched Claude Session",
      prompt: "[HOLD] Implement v1.0 release polish",
      sourceMindSessionId: "mind-v1-check",
    });
    expect(createdProposalRes.result.isError).toBe(false);
    const proposalId = String(createdProposalRes.result.structuredContent.proposalId);
    expect(proposalId).toBeTruthy();

    const expectedCollapseId = buildApnsCollapseId("dispatch_proposal", proposalId);
    await waitFor(
      () =>
        mockApns.pushes.some(
          (p) =>
            p.deviceToken === iosDeviceToken &&
            p.apnsPushType === "alert" &&
            p.apnsCollapseId === expectedCollapseId,
        ),
      5_000,
      "APNs alert push for Dispatch Proposal",
    );

    // 7. Concurrent macOS + iOS approval race -> atomic CAS First-Response-Wins + APNs collapse withdrawal
    const [macOutcome, iosOutcome] = await Promise.allSettled([
      macHubClient.mux.request(
        "dispatch.proposal.respond",
        {
          proposalId,
          decision: "approve",
          runtimeMode: "auto-accept-edits",
          interactionMode: "default",
        },
        { clientActionId: "mac-approve-v1" },
      ),
      iosHubClient.mux.request(
        "dispatch.proposal.respond",
        {
          proposalId,
          decision: "approve",
          runtimeMode: "auto-accept-edits",
          interactionMode: "default",
        },
        { clientActionId: "ios-approve-v1" },
      ),
    ]);

    const fulfilled = [macOutcome, iosOutcome].filter((r) => r.status === "fulfilled");
    const rejected = [macOutcome, iosOutcome].filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);

    const winner = dispatchProposalRespondResultSchema.parse(
      (fulfilled[0] as PromiseFulfilledResult<unknown>).value,
    );
    expect(winner.proposal.status).toBe("approved");
    expect(winner.dispatched).toBe(true);
    expect(winner.session?.sessionId).toBeTruthy();
    const loserReason = (rejected[0] as PromiseRejectedResult).reason;
    expect(isKotoTransportError(loserReason)).toBe(true);
    if (isKotoTransportError(loserReason)) {
      expect(loserReason.kotoError.code).toBe("already_resolved");
    }

    const approvedMindSessionId = winner.session?.sessionId;
    expect(approvedMindSessionId).toBeTruthy();
    if (!approvedMindSessionId) {
      throw new Error("Expected approved Mind sessionId");
    }
    await waitFor(
      () => machineA.adapters.claude.activeRuns.has(approvedMindSessionId),
      5_000,
      "approved origin:mind session active on Machine A",
    );

    // Verify APNs silent withdrawal push with identical apns-collapse-id
    await waitFor(
      () =>
        mockApns.pushes.some(
          (p) =>
            p.deviceToken === iosDeviceToken &&
            p.apnsPushType === "background" &&
            p.apnsCollapseId === expectedCollapseId,
        ),
      5_000,
      "APNs silent withdrawal push with matching apns-collapse-id",
    );

    // 7b. Machine C (localCeiling = auto-dispatch): Worktree guardrail downgrade + managed Worktree auto-dispatch
    const mainWsDowngradeRes = await mcpCall("create_coding_session", {
      projectId: projC.project.projectId,
      harnessId: "codex",
      title: "Main Workspace Attempt",
      prompt: "Should downgrade to proposal due to Worktree guardrail",
      sourceMindSessionId: "mind-v1-auto",
      sourceMindTurnId: "mind-turn-v1-auto",
    });
    expect(mainWsDowngradeRes.result.isError).toBe(false);
    expect(mainWsDowngradeRes.result.structuredContent.status).toBe("pending_approval");
    const guardrailProposal = mainWsDowngradeRes.result.structuredContent.proposal as {
      proposalId: string;
      status: string;
      reason: string;
    };
    expect(guardrailProposal.status).toBe("pending");
    expect(guardrailProposal.reason).toBe("guardrail_main_workspace_requires_approval");
    const pendingGuardrailProposalId = guardrailProposal.proposalId;

    const autoWorktreeRes = await mcpCall("create_coding_session", {
      projectId: projC.project.projectId,
      harnessId: "codex",
      title: "Auto Worktree Mind Session",
      prompt: "[HOLD] Autonomous Mind work inside managed worktree",
      createWorktree: { branch: "koto/v1-auto-wt" },
      sourceMindSessionId: "mind-v1-auto",
      sourceMindTurnId: "mind-turn-v1-auto",
    });
    expect(autoWorktreeRes.result.isError).toBe(false);
    expect(autoWorktreeRes.result.structuredContent.status).toBe("dispatched");
    const autoMindSession = autoWorktreeRes.result.structuredContent.session as {
      sessionId: string;
      origin: string;
      worktreeId?: string;
    };
    expect(autoMindSession.origin).toBe("mind");
    expect(autoMindSession.worktreeId).toBeTruthy();
    await waitFor(
      () => machineC.adapters.codex.activeRuns.has(autoMindSession.sessionId),
      5_000,
      "auto-dispatched origin:mind session active on Machine C",
    );

    // 8. Global Panic Stop locks Machines to read-only, cancels pending proposals, interrupts origin:mind sessions, and preserves human origin:user sessions
    const panicRes = panicTriggerResultSchema.parse(
      await macHubClient.mux.request(
        "panic.trigger",
        {
          scope: "global",
          reason: "v1.0 acceptance drill",
        },
        { clientActionId: "panic-v1-drill" },
      ),
    );
    expect(panicRes.panic.active).toBe(true);
    expect(panicRes.cancelledProposalIds).toContain(pendingGuardrailProposalId);
    expect(hub.getStore().getDispatchProposal(pendingGuardrailProposalId)?.status).toBe(
      "cancelled",
    );
    expect(panicRes.interruptedSessionIds).toContain(approvedMindSessionId);
    expect(panicRes.interruptedSessionIds).toContain(autoMindSession.sessionId);
    expect(panicRes.interruptedSessionIds).not.toContain(localSession.session.sessionId);

    // Verify origin:mind sessions were cancelled while human origin:user session remains untouched
    await waitFor(
      () =>
        !machineA.adapters.claude.activeRuns.has(approvedMindSessionId) &&
        !machineC.adapters.codex.activeRuns.has(autoMindSession.sessionId),
      5_000,
      "origin:mind sessions interrupted by Global Panic Stop",
    );
    expect(machineA.adapters.claude.cancelledSessionIds).toContain(approvedMindSessionId);
    expect(machineC.adapters.codex.cancelledSessionIds).toContain(autoMindSession.sessionId);
    expect(machineA.adapters.antigravity.activeRuns.has(localSession.session.sessionId)).toBe(true);
    expect(machineA.adapters.antigravity.cancelledSessionIds).not.toContain(
      localSession.session.sessionId,
    );

    // Verify Machines are locked to read-only and reject subsequent Mind writes even with managed Worktree
    const panicStatus = panicStatusResultSchema.parse(
      await macHubClient.mux.request("panic.status", {}),
    );
    expect(panicStatus.global.active).toBe(true);
    expect(existsSync(join(machineA.baseDir, "userdata", "panic.lock"))).toBe(true);
    expect(existsSync(join(machineC.baseDir, "userdata", "panic.lock"))).toBe(true);
    await waitFor(
      () =>
        hub.getStore().getMachine(machineC.machineId)?.effectiveAuthorizationLevel ===
          "read-only" &&
        hub.getStore().getMachine(machineA.machineId)?.effectiveAuthorizationLevel === "read-only",
      5_000,
      "Machines locked to read-only effectiveAuthorizationLevel",
    );

    const blockedAfterPanic = await mcpCall("create_coding_session", {
      projectId: projC.project.projectId,
      harnessId: "codex",
      title: "Blocked Under Global Panic",
      prompt: "Must be rejected under Global Panic Stop",
      createWorktree: { branch: "koto/v1-blocked-panic" },
      sourceMindSessionId: "mind-v1-after-panic",
    });
    expect(blockedAfterPanic.result.isError).toBe(true);
    expect(
      (blockedAfterPanic.result.structuredContent.error as { code?: string } | undefined)?.code,
    ).toBe("forbidden");

    // 9. Hot Backup -> Shutdown -> Offline Restore -> Mandatory epochId Rotation
    const backupFile = join(rootDir, "koto-hub-v1-backup.tar.zst");
    const hermesHomeDir = join(rootDir, "hermes-home");
    mkdirSync(hermesHomeDir, { recursive: true });
    writeFileSync(join(hermesHomeDir, "SOUL.md"), "# Koto Mind\n", "utf8");

    await runHubBackup({
      dataDir: hubDataDir,
      hermesHome: hermesHomeDir,
      outputPath: backupFile,
    });

    await hub.shutdown({ drainTimeoutMs: 2_000 });

    const restoredHubDir = join(rootDir, "hub-restored");
    const restoredHermesDir = join(rootDir, "hermes-restored");
    const restoreSummary = await runHubRestore({
      archivePath: backupFile,
      dataDir: restoredHubDir,
      hermesHome: restoredHermesDir,
      force: true,
    });

    expect(restoreSummary.previousEpochId).toBe(originalHubEpochId);
    expect(restoreSummary.newEpochId).not.toBe(originalHubEpochId);
  });
});
