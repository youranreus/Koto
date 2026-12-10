import { chmodSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ensureMachineDirectories, resolveMachinePaths } from "./paths.ts";
import { deriveGitProjectMetadata } from "./repo-identity.ts";
import {
  loadShellEnvCacheSync,
  parseMarkerDelimitedEnv,
  ShellEnvManager,
  saveShellEnvCache,
} from "./shell-env.ts";

const tempDirs: string[] = [];

function makeTempHome(): string {
  const dir = mkdtempSync(join(tmpdir(), "koto-machine-env-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("ShellEnvManager (fast-start cache & async login shell refresh)", () => {
  it("loads shell-env-cache.json synchronously at startup and refreshes in background without blocking", async () => {
    const home = makeTempHome();
    const paths = resolveMachinePaths(home);
    ensureMachineDirectories(paths);

    // Pre-seed cache
    saveShellEnvCache(paths.shellEnvCachePath, {
      capturedAt: "2026-12-10T09:00:00.000Z",
      shell: "/bin/zsh",
      env: {
        PATH: "/cached/bin:/usr/bin",
        HTTPS_PROXY: "http://cached-proxy:8080",
      },
    });
    expect(statSync(paths.shellEnvCachePath).mode & 0o777).toBe(0o600);

    // Add service.env override
    writeFileSync(
      paths.serviceEnvPath,
      '# comment\nNO_PROXY=localhost,127.0.0.1,.corp.local\nHTTPS_PROXY="http://override-proxy:8443"\n',
      "utf8",
    );

    let resolveCapture: (val: Record<string, string>) => void = () => {
      throw new Error("capturer not started");
    };
    let captureStarted = false;
    const manager = new ShellEnvManager({
      cachePath: paths.shellEnvCachePath,
      serviceEnvPath: paths.serviceEnvPath,
      shell: "/bin/zsh",
      capturer: () =>
        new Promise<Record<string, string>>((resolve) => {
          captureStarted = true;
          resolveCapture = resolve;
        }),
    });

    // Zero-blocking sync load consumes cache + service.env immediately
    const initial = manager.loadCachedSync();
    expect(manager.isLoadedFromCache).toBe(true);
    expect(initial.PATH).toBe("/cached/bin:/usr/bin");
    expect(initial.HTTPS_PROXY).toBe("http://override-proxy:8443");
    expect(initial.NO_PROXY).toBe("localhost,127.0.0.1,.corp.local");

    // Start background refresh
    const refreshPromise = manager.refreshInBackground();
    expect(captureStarted).toBe(true);

    // Complete background refresh with proxy, CA, SSH_AUTH_SOCK, and stale FNM_MULTISHELL_PATH
    resolveCapture({
      PATH: "/fresh/bin:/usr/bin",
      HTTP_PROXY: "http://corp-proxy:8080",
      HTTPS_PROXY: "http://corp-proxy:8080",
      ALL_PROXY: "socks5://corp-proxy:1080",
      NODE_EXTRA_CA_CERTS: "/etc/ssl/corp-ca.pem",
      SSH_AUTH_SOCK: "/tmp/ssh-agent.sock",
      __MISE_DIFF: "keep-me",
      FNM_MULTISHELL_PATH: "/stale/fnm",
    });

    const refreshed = await refreshPromise;
    expect(refreshed).not.toBeNull();
    expect(refreshed?.PATH).toBe("/fresh/bin:/usr/bin");
    expect(refreshed?.HTTP_PROXY).toBe("http://corp-proxy:8080");
    // service.env override wins over shell capture
    expect(refreshed?.HTTPS_PROXY).toBe("http://override-proxy:8443");
    expect(refreshed?.ALL_PROXY).toBe("socks5://corp-proxy:1080");
    expect(refreshed?.NODE_EXTRA_CA_CERTS).toBe("/etc/ssl/corp-ca.pem");
    expect(refreshed?.SSH_AUTH_SOCK).toBe("/tmp/ssh-agent.sock");
    expect(refreshed?.__MISE_DIFF).toBe("keep-me");
    expect(refreshed?.FNM_MULTISHELL_PATH).toBeUndefined();

    // Persisted cache was updated atomically with 0600 permissions
    const persisted = loadShellEnvCacheSync(paths.shellEnvCachePath);
    expect(persisted?.env.PATH).toBe("/fresh/bin:/usr/bin");
    expect(persisted?.env.NODE_EXTRA_CA_CERTS).toBe("/etc/ssl/corp-ca.pem");
    expect(persisted?.env.SSH_AUTH_SOCK).toBe("/tmp/ssh-agent.sock");
    expect(persisted?.env.FNM_MULTISHELL_PATH).toBeUndefined();
    expect(statSync(paths.shellEnvCachePath).mode & 0o777).toBe(0o600);
  });

  it("parses marker-delimited env output ignoring noisy login banners", () => {
    const raw = [
      "Welcome to zsh!",
      "__KOTO_ENV_START__",
      "PATH=/opt/homebrew/bin:/usr/bin\0https_proxy=http://p:3128\0SSH_AUTH_SOCK=/tmp/sock\0FNM_MULTISHELL_PATH=/stale\0UNRELATED=1",
      "__KOTO_ENV_END__",
      "logout",
    ].join("\n");

    const parsed = parseMarkerDelimitedEnv(raw);
    expect(parsed).toEqual({
      PATH: "/opt/homebrew/bin:/usr/bin",
      https_proxy: "http://p:3128",
      SSH_AUTH_SOCK: "/tmp/sock",
    });
  });

  it("builds merged child env and passes it into deriveGitProjectMetadata", () => {
    const home = makeTempHome();
    const paths = resolveMachinePaths(home);
    ensureMachineDirectories(paths);

    const fakeBin = mkdtempSync(join(tmpdir(), "koto-fake-git-bin-"));
    tempDirs.push(fakeBin);
    const projectDir = mkdtempSync(join(tmpdir(), "koto-fake-git-proj-"));
    tempDirs.push(projectDir);

    const fakeGit = join(fakeBin, "git");
    writeFileSync(
      fakeGit,
      `#!/bin/sh
if [ "$KOTO_TEST_MARKER" != "present-from-service-env" ]; then
  exit 2
fi
if [ "$3" = "config" ]; then
  echo "https://github.com/koto-org/env-wired.git"
  exit 0
fi
if [ "$3" = "symbolic-ref" ]; then
  echo "develop"
  exit 0
fi
exit 1
`,
      "utf8",
    );
    chmodSync(fakeGit, 0o755);

    saveShellEnvCache(paths.shellEnvCachePath, {
      capturedAt: "2026-12-10T09:00:00.000Z",
      shell: "/bin/zsh",
      env: {
        PATH: `${fakeBin}:${process.env.PATH ?? "/usr/bin:/bin"}`,
      },
    });
    writeFileSync(paths.serviceEnvPath, "KOTO_TEST_MARKER=present-from-service-env\n", "utf8");

    const manager = new ShellEnvManager({
      cachePath: paths.shellEnvCachePath,
      serviceEnvPath: paths.serviceEnvPath,
    });
    manager.loadCachedSync();

    const childEnv = manager.buildChildEnv(undefined, {
      ...process.env,
      FNM_MULTISHELL_PATH: "/should/be/stripped",
    });
    expect(childEnv.FNM_MULTISHELL_PATH).toBeUndefined();
    expect(childEnv.KOTO_TEST_MARKER).toBe("present-from-service-env");

    const meta = deriveGitProjectMetadata(projectDir, { env: childEnv });
    expect(meta).toEqual({
      repoIdentity: "github.com/koto-org/env-wired",
      defaultBranch: "develop",
    });
  });
});
