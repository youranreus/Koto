import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { DesktopProfile } from "./profile.ts";

test("pairing stores only encrypted credentials and retains directory after key loss", ({
  onTestFinished,
}) => {
  const directory = mkdtempSync(join(tmpdir(), "desktop-profile-"));
  onTestFinished(() => rmSync(directory, { force: true, recursive: true }));
  let clear = "";
  const secret = {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => {
      clear = s;
      return Buffer.from("opaque");
    },
    decryptString: () => clear,
  };
  const profile = new DesktopProfile(directory, secret);
  const auth = {
    deviceId: "client",
    role: "client" as const,
    credential: "unpublishable",
    hubId: "h",
    epochId: "e",
    hubUrl: "https://hub.example",
    wsUrl: "wss://hub.example/ws",
    enrolledAt: "2026-12-15T00:00:00.000Z",
  };
  profile.pair(auth);
  profile.save({
    ...profile.current,
    mode: "remote",
    machines: [{ machineId: "m", name: "My device" }],
    selected: "m",
  });
  const path = join(directory, "desktop.json");
  expect(readFileSync(path, "utf8")).not.toContain(auth.credential);
  expect(statSync(path).mode & 0o777).toBe(0o600);
  expect(new DesktopProfile(directory, secret).credentials).toEqual(auth);
  clear = "bad";
  const restored = new DesktopProfile(directory, secret);
  expect(restored.credentials).toBeUndefined();
  expect(restored.current.selected).toBe("m");
  expect(restored.current.machines[0]?.machineId).toBe("m");
  const priorScope = restored.current.pairing?.scope;
  restored.pair({ ...auth, deviceId: "new-client" });
  expect(restored.current.pairing?.scope).not.toBe(priorScope);
  expect(restored.current.selected).toBe("m");
  restored.pair({ ...auth, hubId: "other-hub" });
  expect(restored.current.selected).toBeUndefined();
  expect(restored.current.machines).toEqual([]);
  chmodSync(path, 0o644);
  expect(() => new DesktopProfile(directory, secret)).toThrow();
});
