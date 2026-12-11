import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { formatKotoUri } from "@koto/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { runMachineCli } from "./cli.ts";
import { MachineDaemon } from "./daemon.ts";
import { runMachineDoctor } from "./doctor.ts";
import { writeFileAtomic } from "./fs-atomic.ts";
import { loadHubCredentials, saveHubCredentials } from "./hub-credentials.ts";
import { ensureMachineDirectories, resolveMachinePaths } from "./paths.ts";

function createCapturedIo(fetchFn?: typeof fetch) {
  let stdout = "";
  let stderr = "";
  return {
    io: {
      stdout: {
        write(chunk: string) {
          stdout += chunk;
          return true;
        },
      },
      stderr: {
        write(chunk: string) {
          stderr += chunk;
          return true;
        },
      },
      env: { ...process.env },
      ...(fetchFn !== undefined ? { fetchFn } : {}),
    },
    getStdout: () => stdout,
    getStderr: () => stderr,
  };
}

describe("koto-machine enroll & doctor CLI", () => {
  const tempDirs: string[] = [];

  function makeTempBaseDir(): string {
    const dir = mkdtempSync(join(tmpdir(), "koto-machine-cli-"));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("enrolls with a machine URI, atomically persists 0700/0600 credentials, refuses overwrite without --force, and never prints raw secret", async () => {
    const baseDir = makeTempBaseDir();
    const rawCredential = "koto_m_0123456789abcdef_SuperSecretTokenValue1234567890abcd";
    let receivedRequestBody: Record<string, unknown> | null = null;

    const fakeFetch: typeof fetch = async (_input, init) => {
      receivedRequestBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          deviceId: receivedRequestBody.deviceId,
          role: "machine",
          credential: rawCredential,
          hubId: "hub-test-1",
          epochId: "hub-epoch-1",
          hubUrl: "https://hub.example.com",
          wsUrl: "wss://hub.example.com/ws",
          enrolledAt: "2026-12-11T12:00:00.000Z",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    const uri = formatKotoUri({
      kind: "enroll",
      hub: "https://hub.example.com",
      code: "one-time-machine-code",
      role: "machine",
    });

    const cap = createCapturedIo(fakeFetch);
    const exitCode = await runMachineCli(
      ["enroll", uri, "--base-dir", baseDir, "--name", "Workstation-A", "--json"],
      cap.io,
    );

    expect(exitCode).toBe(0);
    expect(cap.getStderr()).toBe("");
    // Raw credential MUST NEVER appear in CLI stdout
    expect(cap.getStdout()).not.toContain(rawCredential);

    const parsedOut = JSON.parse(cap.getStdout()) as Record<string, unknown>;
    expect(parsedOut.hubId).toBe("hub-test-1");
    expect(parsedOut.deviceName).toBe("Workstation-A");

    const paths = resolveMachinePaths(baseDir);
    const machineId = readFileSync(paths.machineIdPath, "utf8").trim();
    const capturedBody = receivedRequestBody as Record<string, unknown> | null;
    expect(capturedBody?.deviceId).toBe(machineId);
    expect(capturedBody?.role).toBe("machine");

    // Verify 0700 on userdata/secrets and 0600 on hub-credentials.json
    expect(statSync(paths.userdataDir).mode & 0o777).toBe(0o700);
    expect(statSync(paths.secretsDir).mode & 0o777).toBe(0o700);
    expect(statSync(paths.hubCredentialsPath).mode & 0o777).toBe(0o600);

    const saved = loadHubCredentials(paths.hubCredentialsPath);
    expect(saved?.credential).toBe(rawCredential);
    expect(saved?.deviceId).toBe(machineId);

    // Refuses concurrent/duplicate enroll without --force (does NOT call Hub)
    let calledAgain = false;
    const cap2 = createCapturedIo(async () => {
      calledAgain = true;
      return new Response("{}", { status: 500 });
    });
    const secondExit = await runMachineCli(["enroll", uri, "--base-dir", baseDir], cap2.io);
    expect(secondExit).toBe(1);
    expect(calledAgain).toBe(false);
    expect(cap2.getStderr()).toContain("--force");

    // Rejects client role enroll URIs
    const clientUri = formatKotoUri({
      kind: "enroll",
      hub: "https://hub.example.com",
      code: "client-code",
      role: "client",
    });
    const capClient = createCapturedIo(fakeFetch);
    const clientExit = await runMachineCli(
      ["enroll", clientUri, "--base-dir", makeTempBaseDir()],
      capClient.io,
    );
    expect(clientExit).toBe(1);
    expect(capClient.getStderr()).toContain('requires a "machine" enrollment code');
  });

  it("saveHubCredentials without force uses exclusive wx/link and rejects overwriting existing file", () => {
    const baseDir = makeTempBaseDir();
    const paths = resolveMachinePaths(baseDir);
    ensureMachineDirectories(paths);

    const creds = {
      hubId: "hub-1",
      hubUrl: "https://hub.example.com",
      wsUrl: "wss://hub.example.com/ws",
      deviceId: "machine-1",
      credential: "koto_m_0123456789abcdef_secretsecretsecretsecretsecret",
      epochId: "epoch-1",
      enrolledAt: "2026-12-11T12:00:00.000Z",
    };

    saveHubCredentials(paths.hubCredentialsPath, creds);
    expect(() => saveHubCredentials(paths.hubCredentialsPath, creds)).toThrow(/already exist/i);

    // With force=true, atomically replaces credentials while keeping 0600
    saveHubCredentials(paths.hubCredentialsPath, { ...creds, hubId: "hub-2" }, { force: true });
    expect(loadHubCredentials(paths.hubCredentialsPath)?.hubId).toBe("hub-2");
    expect(statSync(paths.hubCredentialsPath).mode & 0o777).toBe(0o600);
  });

  it("koto-machine doctor reports directories, instance lock, shell env, harnesses, and Hub connectivity", async () => {
    const baseDir = makeTempBaseDir();
    const paths = resolveMachinePaths(baseDir);

    const daemon = new MachineDaemon({
      baseDir,
      shellCapturer: async () => ({ PATH: "/usr/bin:/bin", HTTPS_PROXY: "http://proxy:8080" }),
      autoProbeHarnessesOnStart: false,
    });
    await daemon.start();

    try {
      // Populate shell env cache and harness catalog cache + hub credentials
      writeFileAtomic(
        paths.shellEnvCachePath,
        `${JSON.stringify({ capturedAt: "2026-12-11T12:00:00.000Z", shell: "/bin/zsh", env: { PATH: "/usr/bin" } })}\n`,
        { mode: 0o600 },
      );
      writeFileAtomic(
        paths.harnessCatalogCachePath,
        `${JSON.stringify({
          version: 1,
          updatedAt: "2026-12-11T12:00:00.000Z",
          entries: {
            antigravity: {
              harnessId: "antigravity",
              displayName: "Antigravity",
              enabled: true,
              status: "ready",
              resolvedCliPath: "/usr/local/bin/agy",
              models: [],
              capabilities: {
                resumeSession: true,
                loadSession: true,
                listSessions: true,
                cancelTurn: true,
                steerTurn: false,
                requestPermission: true,
                thinkingStream: true,
                planStream: false,
                diffStream: false,
                imageInput: true,
                embeddedContext: true,
                rewindCheckpoint: false,
              },
            },
          },
        })}\n`,
        { mode: 0o600 },
      );
      saveHubCredentials(paths.hubCredentialsPath, {
        hubId: "hub-1",
        hubUrl: "https://hub.example.com",
        wsUrl: "wss://hub.example.com/ws",
        deviceId: daemon.getMachineState().machineId,
        credential: "koto_m_0123456789abcdef_secretsecretsecretsecretsecret",
        epochId: "hub-epoch-1",
        enrolledAt: "2026-12-11T12:00:00.000Z",
      });

      const okFetch: typeof fetch = async () => new Response("ok", { status: 200 });
      const cap = createCapturedIo(okFetch);
      const code = await runMachineCli(["doctor", "--base-dir", baseDir, "--json"], cap.io);
      expect(code).toBe(0);

      const report = JSON.parse(cap.getStdout()) as Awaited<ReturnType<typeof runMachineDoctor>>;
      expect(report.overallStatus).toBe("pass");
      expect(report.checks.find((c) => c.id === "directories")?.status).toBe("pass");
      expect(report.checks.find((c) => c.id === "instance_lock")?.details.lockHeld).toBe(true);
      expect(report.checks.find((c) => c.id === "shell_env_cache")?.status).toBe("pass");
      expect(report.checks.find((c) => c.id === "harnesses")?.status).toBe("pass");
      expect(report.checks.find((c) => c.id === "hub_connectivity")?.status).toBe("pass");

      // Broad permissions on hub-credentials.json fail directory check
      chmodSync(paths.hubCredentialsPath, 0o644);
      const badPermsReport = await runMachineDoctor({ baseDir, fetchFn: okFetch });
      expect(badPermsReport.checks.find((c) => c.id === "directories")?.status).toBe("fail");
      expect(badPermsReport.overallStatus).toBe("fail");

      // Restore permissions and simulate unreachable Hub
      chmodSync(paths.hubCredentialsPath, 0o600);
      const unreachableReport = await runMachineDoctor({
        baseDir,
        fetchFn: async () => {
          throw new Error("ECONNREFUSED");
        },
      });
      expect(unreachableReport.checks.find((c) => c.id === "hub_connectivity")?.status).toBe(
        "fail",
      );
    } finally {
      await daemon.shutdown({ drainTimeoutMs: 1_000 });
    }
  });
});
