import { spawn } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { hubEnrollResponseSchema, parseKotoUri } from "@koto/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { runHubCli } from "./cli.ts";
import { HubDaemon } from "./daemon.ts";
import type { HubDoctorReport } from "./doctor.ts";

const tempDirs: string[] = [];
const cleanups: Array<() => Promise<void> | void> = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createBufferStreams(): {
  readonly stdout: { write(chunk: string): boolean };
  readonly stderr: { write(chunk: string): boolean };
  getStdout(): string;
  getStderr(): string;
} {
  let out = "";
  let err = "";
  return {
    stdout: {
      write(chunk: string): boolean {
        out += chunk;
        return true;
      },
    },
    stderr: {
      write(chunk: string): boolean {
        err += chunk;
        return true;
      },
    },
    getStdout: () => out,
    getStderr: () => err,
  };
}

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) {
    try {
      await fn();
    } catch {
      // ignore
    }
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("koto-hub CLI (enroll issue, doctor, serve + SIGTERM drain)", () => {
  it("issues client and machine enroll codes, renders koto://enroll URI + QR code, and works end-to-end with HubDaemon", async () => {
    const dir = makeTempDir("koto-hub-cli-enroll-");
    chmodSync(dir, 0o700);
    const dbPath = join(dir, "hub.db");

    // Issue client enroll code in human-readable terminal mode (with QR code)
    const io1 = createBufferStreams();
    const exit1 = await runHubCli(
      [
        "enroll",
        "issue",
        "--role",
        "client",
        "--data-dir",
        dir,
        "--db-path",
        dbPath,
        "--hub-url",
        "https://hub.example.com",
      ],
      { stdout: io1.stdout, stderr: io1.stderr, env: {} },
    );
    expect(exit1).toBe(0);
    const textOutput = io1.getStdout();
    const uriMatch = /koto:\/\/enroll\?\S+/.exec(textOutput);
    expect(uriMatch).not.toBeNull();
    const parsedUri = parseKotoUri(uriMatch?.[0] ?? "");
    expect(parsedUri.kind).toBe("enroll");
    if (parsedUri.kind !== "enroll") {
      throw new Error("Expected enroll URI");
    }
    expect(parsedUri.role).toBe("client");
    expect(parsedUri.hub).toBe("https://hub.example.com");
    // Terminal QR code rendered using Unicode half-block characters
    expect(/[▀▄█]/.test(textOutput)).toBe(true);

    // Issue machine enroll code in --json mode
    const io2 = createBufferStreams();
    const exit2 = await runHubCli(
      [
        "enroll",
        "issue",
        "--role",
        "machine",
        "--data-dir",
        dir,
        "--db-path",
        dbPath,
        "--hub-url",
        "https://hub.example.com",
        "--json",
      ],
      { stdout: io2.stdout, stderr: io2.stderr, env: {} },
    );
    expect(exit2).toBe(0);
    const jsonIssued = JSON.parse(io2.getStdout()) as {
      role: string;
      code: string;
      enrollUri: string;
      qr: string;
    };
    expect(jsonIssued.role).toBe("machine");
    expect(parseKotoUri(jsonIssued.enrollUri)).toEqual({
      kind: "enroll",
      hub: "https://hub.example.com",
      code: jsonIssued.code,
      role: "machine",
    });
    expect(/[▀▄█]/.test(jsonIssued.qr)).toBe(true);

    // Start HubDaemon against the same hub.db and redeem the CLI-issued client code via HTTP
    const daemon = new HubDaemon({
      dataDir: dir,
      dbPath,
      host: "127.0.0.1",
      port: 0,
      publicUrl: "https://hub.example.com",
    });
    const listen = await daemon.start();
    cleanups.push(async () => {
      await daemon.shutdown({ drainTimeoutMs: 1_000 });
    });

    const enrollRes = await fetch(`${listen.httpUrl}/api/v1/enroll`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code: parsedUri.code,
        role: "client",
        deviceName: "CLI Paired Mac",
      }),
    });
    expect(enrollRes.status).toBe(200);
    const enrolled = hubEnrollResponseSchema.parse(await enrollRes.json());
    expect(enrolled.role).toBe("client");

    // Reject invalid role
    const io3 = createBufferStreams();
    const exit3 = await runHubCli(["enroll", "issue", "--role", "admin", "--data-dir", dir], {
      stdout: io3.stdout,
      stderr: io3.stderr,
      env: {},
    });
    expect(exit3).toBe(1);
    expect(io3.getStderr()).toContain("role");
  });

  it("runs `koto-hub doctor --json` and returns structured diagnostics", async () => {
    const dir = makeTempDir("koto-hub-cli-doctor-");
    chmodSync(dir, 0o700);
    const dbPath = join(dir, "hub.db");

    // Initialize DB via enroll issue first
    const initIo = createBufferStreams();
    await runHubCli(
      [
        "enroll",
        "issue",
        "--role",
        "client",
        "--data-dir",
        dir,
        "--db-path",
        dbPath,
        "--hub-url",
        "https://hub.example.com",
      ],
      { stdout: initIo.stdout, stderr: initIo.stderr, env: {} },
    );

    const io = createBufferStreams();
    const exitCode = await runHubCli(
      [
        "doctor",
        "--data-dir",
        dir,
        "--db-path",
        dbPath,
        "--public-url",
        "https://hub.example.com",
        "--trusted-proxies",
        "127.0.0.1,::1",
        "--json",
      ],
      { stdout: io.stdout, stderr: io.stderr, env: {} },
    );

    expect(exitCode).toBe(0);
    const report = JSON.parse(io.getStdout()) as HubDoctorReport;
    expect(report.overallStatus).toBe("pass");
    expect(report.checks).toHaveLength(4);

    // Flag before subcommand (`--json doctor`) and explicit `--json=true` / `--json=false`
    const ioBefore = createBufferStreams();
    const exitBefore = await runHubCli(
      [
        "--json",
        "doctor",
        "--data-dir",
        dir,
        "--db-path",
        dbPath,
        "--public-url",
        "https://hub.example.com",
        "--trusted-proxies",
        "127.0.0.1,::1",
      ],
      { stdout: ioBefore.stdout, stderr: ioBefore.stderr, env: {} },
    );
    expect(exitBefore).toBe(0);
    const reportBefore = JSON.parse(ioBefore.getStdout()) as HubDoctorReport;
    expect(reportBefore.overallStatus).toBe("pass");

    const ioEqTrue = createBufferStreams();
    const exitEqTrue = await runHubCli(
      [
        "--json=true",
        "doctor",
        "--data-dir",
        dir,
        "--db-path",
        dbPath,
        "--public-url",
        "https://hub.example.com",
        "--trusted-proxies",
        "127.0.0.1,::1",
      ],
      { stdout: ioEqTrue.stdout, stderr: ioEqTrue.stderr, env: {} },
    );
    expect(exitEqTrue).toBe(0);
    expect((JSON.parse(ioEqTrue.getStdout()) as HubDoctorReport).overallStatus).toBe("pass");

    const ioEqFalse = createBufferStreams();
    const exitEqFalse = await runHubCli(
      [
        "doctor",
        "--json=false",
        "--data-dir",
        dir,
        "--db-path",
        dbPath,
        "--public-url",
        "https://hub.example.com",
        "--trusted-proxies",
        "127.0.0.1,::1",
      ],
      { stdout: ioEqFalse.stdout, stderr: ioEqFalse.stderr, env: {} },
    );
    expect(exitEqFalse).toBe(0);
    expect(ioEqFalse.getStdout()).toContain("koto-hub doctor (PASS)");
  });

  it("formats IPv6 --host ::1 with brackets in hubUrl and enrollUri, and rejects unknown flags cleanly", async () => {
    const dir = makeTempDir("koto-hub-cli-ipv6-");
    chmodSync(dir, 0o700);
    const dbPath = join(dir, "hub.db");

    const io = createBufferStreams();
    const exitCode = await runHubCli(
      [
        "enroll",
        "issue",
        "--role",
        "client",
        "--data-dir",
        dir,
        "--db-path",
        dbPath,
        "--host",
        "::1",
        "--port",
        "8787",
        "--json",
      ],
      { stdout: io.stdout, stderr: io.stderr, env: {} },
    );
    expect(exitCode).toBe(0);
    const parsed = JSON.parse(io.getStdout()) as {
      hubUrl: string;
      enrollUri: string;
      code: string;
      role: string;
    };
    expect(parsed.hubUrl).toBe("http://[::1]:8787");
    expect(parseKotoUri(parsed.enrollUri)).toEqual({
      kind: "enroll",
      hub: "http://[::1]:8787",
      code: parsed.code,
      role: "client",
    });

    const badIo = createBufferStreams();
    const badExit = await runHubCli(["doctor", "--unknown-flag"], {
      stdout: badIo.stdout,
      stderr: badIo.stderr,
      env: {},
    });
    expect(badExit).toBe(1);
    expect(badIo.getStderr().length).toBeGreaterThan(0);
  });

  it("starts `koto-hub serve` as a child process, serves /healthz, and exits cleanly on SIGTERM", async () => {
    const dir = makeTempDir("koto-hub-cli-serve-");
    chmodSync(dir, 0o700);
    const cliPath = resolve(fileURLToPath(new URL("./cli.ts", import.meta.url)));

    const child = spawn(
      process.execPath,
      [
        cliPath,
        "serve",
        "--data-dir",
        dir,
        "--host",
        "127.0.0.1",
        "--port",
        "0",
        "--public-url",
        "https://hub.example.com",
      ],
      {
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env },
      },
    );
    cleanups.push(() => {
      if (child.exitCode === null && !child.killed) {
        child.kill("SIGKILL");
      }
    });

    const ready = await new Promise<{ httpUrl: string; hubId: string; epochId: string }>(
      (resolveReady, rejectReady) => {
        let stdoutBuf = "";
        let stderrBuf = "";
        const timer = setTimeout(() => {
          rejectReady(new Error(`Timed out waiting for koto-hub serve ready. stderr=${stderrBuf}`));
        }, 8_000);
        child.stdout.on("data", (chunk: Buffer) => {
          stdoutBuf += chunk.toString("utf8");
          const newlineIdx = stdoutBuf.indexOf("\n");
          if (newlineIdx !== -1) {
            const line = stdoutBuf.slice(0, newlineIdx).trim();
            clearTimeout(timer);
            try {
              const parsed = JSON.parse(line) as {
                event: string;
                hub: { httpUrl: string; hubId: string; epochId: string };
              };
              resolveReady(parsed.hub);
            } catch (err) {
              rejectReady(err);
            }
          }
        });
        child.stderr.on("data", (chunk: Buffer) => {
          stderrBuf += chunk.toString("utf8");
        });
        child.once("exit", (code) => {
          clearTimeout(timer);
          rejectReady(new Error(`koto-hub exited prematurely with code ${code}: ${stderrBuf}`));
        });
      },
    );

    const healthRes = await fetch(`${ready.httpUrl}/healthz`);
    expect(healthRes.status).toBe(200);
    expect(await healthRes.text()).toBe("ok");

    const exitPromise = new Promise<number | null>((resolveExit) => {
      child.once("exit", (code) => resolveExit(code));
    });
    child.kill("SIGTERM");
    const exitCode = await exitPromise;
    expect(exitCode).toBe(0);
  });
});
