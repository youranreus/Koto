import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { formatHubDoctorReport, runHubDoctor } from "./doctor.ts";
import { HubStore } from "./store.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("koto-hub doctor diagnostics", () => {
  it("passes all 4 checks on a healthy hardened Hub configuration", () => {
    const dir = makeTempDir("koto-hub-doctor-ok-");
    chmodSync(dir, 0o700);
    const dbPath = join(dir, "hub.db");
    const store = new HubStore({ dbPath });
    store.close();

    const report = runHubDoctor(
      {
        dataDir: dir,
        dbPath,
        host: "127.0.0.1",
        port: 8787,
        publicUrl: "https://hub.example.com",
        trustedProxies: "127.0.0.1,::1",
      },
      {},
    );

    expect(report.overallStatus).toBe("pass");
    expect(report.checks.map((c) => c.id)).toEqual([
      "data_dir",
      "sqlite",
      "config",
      "reverse_proxy",
    ]);
    for (const check of report.checks) {
      expect(check.status).toBe("pass");
    }

    const formatted = formatHubDoctorReport(report);
    expect(formatted).toContain("PASS");
    expect(formatted).toContain("data_dir");
    expect(formatted).toContain("sqlite");
    expect(formatted).toContain("reverse_proxy");
  });

  it("warns on overly permissive data directory permissions, wildcard trusted proxy, and legacy admin token env", () => {
    const dir = makeTempDir("koto-hub-doctor-warn-");
    chmodSync(dir, 0o755);
    const dbPath = join(dir, "hub.db");
    const store = new HubStore({ dbPath });
    store.close();

    const report = runHubDoctor(
      {
        dataDir: dir,
        dbPath,
        host: "0.0.0.0",
        port: 8787,
        publicUrl: "http://hub.example.com",
        trustedProxies: "0.0.0.0/0",
      },
      { HUB_ADMIN_TOKEN: "should-not-be-set" },
    );

    expect(report.overallStatus).toBe("warn");
    expect(report.checks.find((c) => c.id === "data_dir")?.status).toBe("warn");
    expect(report.checks.find((c) => c.id === "config")?.status).toBe("warn");
    expect(report.checks.find((c) => c.id === "reverse_proxy")?.status).toBe("warn");
  });

  it("fails on corrupted hub.db and invalid KOTO_TRUSTED_PROXIES entries", () => {
    const dir = makeTempDir("koto-hub-doctor-fail-");
    chmodSync(dir, 0o700);
    const dbPath = join(dir, "hub.db");
    writeFileSync(dbPath, "this is not a valid sqlite database file", "utf8");

    const report = runHubDoctor(
      {
        dataDir: dir,
        dbPath,
        publicUrl: "https://hub.example.com",
        trustedProxies: "127.0.0.1, invalid-proxy/999",
      },
      {},
    );

    expect(report.overallStatus).toBe("fail");
    expect(report.checks.find((c) => c.id === "sqlite")?.status).toBe("fail");
    expect(report.checks.find((c) => c.id === "reverse_proxy")?.status).toBe("fail");
  });
});
