import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { importLegacyPairing, parseLegacyMigrationPayload } from "./migrate-legacy.ts";
import { DesktopProfile } from "./profile.ts";

const roots: string[] = [];
function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), "koto-migrate-legacy-"));
  roots.push(dir);
  return dir;
}

afterEach(() => {
  while (roots.length > 0) {
    const dir = roots.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

const fakeCipher = {
  isEncryptionAvailable: () => true,
  encryptString: (plain: string) => Buffer.from(`sealed:${plain}`, "utf8"),
  decryptString: (buf: Buffer) => {
    const text = buf.toString("utf8");
    if (!text.startsWith("sealed:")) throw Error("bad_ciphertext");
    return text.slice("sealed:".length);
  },
};

const sampleCredential = {
  hubId: "fb335bf2-2c07-404b-8c1f-a742418a50c5",
  deviceId: "client-dev-1",
  role: "client" as const,
  credential: "koto_secret_token_do_not_leak",
  hubUrl: "https://hub.example.com:8443",
  wsUrl: "wss://hub.example.com:8443/ws",
  epochId: "aae748ff-221d-4a15-99fb-191928a1dcd2",
  enrolledAt: "2026-12-12T01:57:54.000Z",
};

describe("parseLegacyMigrationPayload", () => {
  it("accepts wrapped payload with credential JSON and machine list", () => {
    const parsed = parseLegacyMigrationPayload(
      JSON.stringify({
        credential: sampleCredential,
        machines: [
          { machineId: "m-1", name: "virtues.local" },
          { machineId: "m-2", name: "GN-002" },
        ],
      }),
    );
    expect(parsed.credential.hubId).toBe(sampleCredential.hubId);
    expect(parsed.machines).toEqual([
      { machineId: "m-1", name: "virtues.local" },
      { machineId: "m-2", name: "GN-002" },
    ]);
  });

  it("rejects non-client role and insecure non-loopback URLs", () => {
    expect(() =>
      parseLegacyMigrationPayload(
        JSON.stringify({ credential: { ...sampleCredential, role: "machine" } }),
      ),
    ).toThrow(/role/i);
    expect(() =>
      parseLegacyMigrationPayload(
        JSON.stringify({
          credential: { ...sampleCredential, hubUrl: "http://hub.example.com" },
        }),
      ),
    ).toThrow(/https/i);
  });
});

describe("importLegacyPairing", () => {
  it("seals legacy credential into DesktopProfile, preserves local settings, and never leaks secret", () => {
    const dir = tempDir();
    const existing = new DesktopProfile(dir, fakeCipher);
    existing.save({
      machines: [],
      mode: "embedded",
      localId: "da64a654-eafc-4a53-9550-b885d253d2bf",
      setupComplete: true,
    });

    const result = importLegacyPairing(
      dir,
      fakeCipher,
      JSON.stringify({
        credential: sampleCredential,
        machines: [
          { machineId: "da64a654-eafc-4a53-9550-b885d253d2bf", name: "virtues.local" },
          { machineId: "8d100cbc-cf61-475a-a17e-9e4c1d922731", name: "GN-002" },
        ],
      }),
    );

    expect(result).toEqual({
      status: "migrated",
      hubId: sampleCredential.hubId,
      hubOrigin: "https://hub.example.com:8443",
      deviceId: sampleCredential.deviceId,
      migratedMachines: 2,
    });
    expect(JSON.stringify(result)).not.toContain(sampleCredential.credential);

    // Reload from disk and verify credential decrypts cleanly and localId/mode remain intact
    const reloaded = new DesktopProfile(dir, fakeCipher);
    expect(reloaded.credentials).toEqual(sampleCredential);
    expect(reloaded.current.localId).toBe("da64a654-eafc-4a53-9550-b885d253d2bf");
    expect(reloaded.current.mode).toBe("embedded");
    expect(reloaded.current.setupComplete).toBe(true);
    expect(reloaded.current.machines).toHaveLength(2);
  });

  it("refuses to overwrite an existing pairing unless force is true", () => {
    const dir = tempDir();
    const initial = new DesktopProfile(dir, fakeCipher);
    initial.pair(sampleCredential);

    const skipped = importLegacyPairing(
      dir,
      fakeCipher,
      JSON.stringify({ credential: { ...sampleCredential, deviceId: "other-dev" } }),
    );
    expect(skipped.status).toBe("already_paired");
    expect(new DesktopProfile(dir, fakeCipher).credentials?.deviceId).toBe("client-dev-1");

    const forced = importLegacyPairing(
      dir,
      fakeCipher,
      JSON.stringify({ credential: { ...sampleCredential, deviceId: "other-dev" } }),
      { force: true },
    );
    expect(forced.status).toBe("migrated");
    expect(new DesktopProfile(dir, fakeCipher).credentials?.deviceId).toBe("other-dev");
  });
});
