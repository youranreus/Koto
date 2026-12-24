import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  CursorFileCredentialStore,
  hasCursorApiKeyOverride,
  isCursorCredentialExpired,
  parseCursorCredentials,
  resolveCursorCredential,
} from "./cursor-credentials.ts";

describe("cursor-credentials", () => {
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

  it("saves credentials atomically with 0600 permissions and loads them back cleanly", async () => {
    const dir = makeTempDir("koto-cursor-creds-");
    const secretsDir = join(dir, "secrets");
    const authPath = join(secretsDir, "cursor-auth.json");
    const store = new CursorFileCredentialStore(authPath, { diskSpaceCheck: false });

    expect(await store.load()).toBeUndefined();

    await store.save({
      version: 1,
      backendUrl: "https://api.cursor.com",
      apiKey: "key_live_secret_123",
      createdAtMs: 1_700_000_000_000,
      apiKeyExpiresAtMs: 1_800_000_000_000,
      email: "dev@example.com",
    });

    expect(existsSync(authPath)).toBe(true);
    expect(statSync(secretsDir).mode & 0o777).toBe(0o700);
    expect(statSync(authPath).mode & 0o777).toBe(0o600);

    const loaded = await store.load();
    expect(loaded).toEqual({
      version: 1,
      backendUrl: "https://api.cursor.com",
      apiKey: "key_live_secret_123",
      createdAtMs: 1_700_000_000_000,
      apiKeyExpiresAtMs: 1_800_000_000_000,
      email: "dev@example.com",
    });

    // Clear removes the file idempotently
    await store.clear();
    expect(existsSync(authPath)).toBe(false);
    await store.clear();
    expect(await store.load()).toBeUndefined();
  });

  it("returns undefined for missing, malformed, or foreign-shaped credential files without throwing", async () => {
    const dir = makeTempDir("koto-cursor-creds-bad-");
    const authPath = join(dir, "cursor-auth.json");
    const store = new CursorFileCredentialStore(authPath, { diskSpaceCheck: false });

    writeFileSync(authPath, "{not-valid-json", "utf8");
    expect(await store.load()).toBeUndefined();

    writeFileSync(authPath, JSON.stringify({ version: 2, apiKey: "abc" }), "utf8");
    expect(await store.load()).toBeUndefined();

    expect(
      parseCursorCredentials({ version: 1, backendUrl: "", apiKey: "k", createdAtMs: 1 }),
    ).toBeUndefined();
    expect(
      parseCursorCredentials({
        version: 1,
        backendUrl: "https://api.cursor.com",
        apiKey: "",
        createdAtMs: 1,
      }),
    ).toBeUndefined();
    expect(
      parseCursorCredentials({
        version: 1,
        backendUrl: "https://api.cursor.com",
        apiKey: "k",
        createdAtMs: Number.NaN,
      }),
    ).toBeUndefined();
  });

  it("tightens loose file permissions to 0600 on save and strips undefined optional fields", async () => {
    const dir = makeTempDir("koto-cursor-creds-perm-");
    const authPath = join(dir, "cursor-auth.json");
    writeFileSync(authPath, "{}", "utf8");
    chmodSync(authPath, 0o644);

    const store = new CursorFileCredentialStore(authPath, { diskSpaceCheck: false });
    // Simulate runtime payload where SDK provides explicit undefined optional fields
    await store.save({
      version: 1,
      backendUrl: "https://api.cursor.com",
      apiKey: "key_2",
      createdAtMs: 1000,
      email: undefined,
      apiKeyExpiresAtMs: undefined,
    } as unknown as Parameters<typeof store.save>[0]);

    expect(statSync(authPath).mode & 0o777).toBe(0o600);
    const raw = JSON.parse(readFileSync(authPath, "utf8")) as Record<string, unknown>;
    expect("email" in raw).toBe(false);
    expect("apiKeyExpiresAtMs" in raw).toBe(false);
  });

  it("enforces credential expiration and CURSOR_API_KEY precedence (runtimeEnv > processEnv > stored)", async () => {
    const dir = makeTempDir("koto-cursor-creds-resolve-");
    const authPath = join(dir, "cursor-auth.json");
    const store = new CursorFileCredentialStore(authPath, { diskSpaceCheck: false });

    await store.save({
      version: 1,
      backendUrl: "https://api.cursor.com",
      apiKey: "stored_key",
      createdAtMs: 1000,
      apiKeyExpiresAtMs: 5000,
      email: "oauth@example.com",
    });

    expect(isCursorCredentialExpired({ apiKeyExpiresAtMs: 5000 }, 4999)).toBe(false);
    expect(isCursorCredentialExpired({ apiKeyExpiresAtMs: 5000 }, 5000)).toBe(true);

    // 1. runtimeEnv overrides processEnv and stored
    expect(
      await resolveCursorCredential({
        store,
        processEnv: { CURSOR_API_KEY: "proc_key" },
        runtimeEnv: { CURSOR_API_KEY: "  runtime_key  " },
        nowMs: 2000,
      }),
    ).toEqual({
      apiKey: "runtime_key",
      source: "api_key",
    });
    expect(
      hasCursorApiKeyOverride({ CURSOR_API_KEY: "proc_key" }, { CURSOR_API_KEY: "runtime_key" }),
    ).toBe(true);

    // 2. processEnv overrides stored when runtimeEnv has no key
    expect(
      await resolveCursorCredential({
        store,
        processEnv: { CURSOR_API_KEY: "proc_key" },
        runtimeEnv: { CURSOR_API_KEY: "   " },
        nowMs: 2000,
      }),
    ).toEqual({
      apiKey: "proc_key",
      source: "api_key",
    });

    // 3. Stored credential used when no env override and not expired
    expect(
      await resolveCursorCredential({
        store,
        processEnv: {},
        runtimeEnv: {},
        nowMs: 4999,
      }),
    ).toEqual({
      apiKey: "stored_key",
      source: "oauth",
      email: "oauth@example.com",
      backendUrl: "https://api.cursor.com",
      apiKeyExpiresAtMs: 5000,
    });
    expect(hasCursorApiKeyOverride({}, {})).toBe(false);

    // 4. Expired stored credential resolves to null
    expect(
      await resolveCursorCredential({
        store,
        processEnv: {},
        runtimeEnv: {},
        nowMs: 5000,
      }),
    ).toBeNull();
  });
});
