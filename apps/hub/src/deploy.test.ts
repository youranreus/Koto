import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const REPO_ROOT = resolve(fileURLToPath(new URL("../../..", import.meta.url)));

function readRepoFile(relPath: string): string {
  const fullPath = resolve(REPO_ROOT, relPath);
  expect(existsSync(fullPath), `Expected deployment artifact to exist: ${relPath}`).toBe(true);
  return readFileSync(fullPath, "utf8");
}

function parseGracePeriodSeconds(composeText: string): number | null {
  const match = /stop_grace_period:\s*(\d+)s/.exec(composeText);
  if (match?.[1] === undefined) {
    return null;
  }
  return Number.parseInt(match[1], 10);
}

describe("Hub single-container deployment deliverables & ADR-0009 compliance (#51)", () => {
  it("delivers multi-arch Dockerfile implementing 3-layer isolation, locked Hermes Python 3.14 build, non-root koto user, and /healthz check", () => {
    const dockerfile = readRepoFile("deploy/hub/Dockerfile");
    const lock = JSON.parse(readRepoFile("hermes/hermes-version.lock")) as {
      repository: string;
      releaseTag: string;
      commitSha: string;
      pythonVersion: string;
    };
    const managedConfig = readRepoFile("hermes/managed/config.yaml");

    // Node.js 26 Active LTS base + uv multi-arch toolchain
    expect(dockerfile).toMatch(/FROM\s+node:26-bookworm-slim/);
    expect(dockerfile).toMatch(/ghcr\.io\/astral-sh\/uv:/);

    // Strictly driven by hermes/hermes-version.lock (repository, releaseTag, commitSha, pythonVersion)
    expect(dockerfile).toContain("hermes/hermes-version.lock");
    expect(dockerfile).toContain("commitSha");
    expect(dockerfile).toContain("releaseTag");
    expect(dockerfile).toContain("pythonVersion");
    expect(dockerfile).toContain("uv sync");
    expect(dockerfile).toContain("--frozen");
    expect(lock.pythonVersion).toBe("3.14");
    expect(managedConfig).toContain("allow_lazy_installs: false");

    // 3-layer layout: read-only /opt/koto, 0700 tmpfs /run/koto, single /data volume
    expect(dockerfile).toContain("/opt/koto");
    expect(dockerfile).toContain("HERMES_MANAGED_DIR=/opt/koto/hermes-managed");
    expect(dockerfile).toContain("KOTO_HERMES_PLUGINS_DIR=/opt/koto/hermes-plugins");
    expect(dockerfile).toContain("KOTO_HERMES_GATEWAY_SOCK=/run/koto/gateway.sock");
    expect(dockerfile).toContain("KOTO_HUB_DATA_DIR=/data/hub");
    expect(dockerfile).toContain("HERMES_HOME=/data/hermes");
    expect(dockerfile).toContain("KOTO_HUB_DRAIN_TIMEOUT_MS=60000");
    expect(dockerfile).toContain('VOLUME ["/data"]');

    // Non-root fixed UID/GID koto user, SIGTERM stop signal, /healthz healthcheck, entrypoint
    expect(dockerfile).toContain("10001");
    expect(dockerfile).toMatch(/^USER\s+10001:10001$/m);
    expect(dockerfile).toMatch(/^STOPSIGNAL\s+SIGTERM$/m);
    expect(dockerfile).toContain("/healthz");
    expect(dockerfile).toContain('ENTRYPOINT ["/opt/koto/bin/entrypoint.sh"]');
    expect(dockerfile).toContain('CMD ["serve"]');

    // .dockerignore exists to keep build context clean
    const dockerignore = readRepoFile(".dockerignore");
    expect(dockerignore).toContain("node_modules");
    expect(dockerignore).toContain(".git");
  });

  it("delivers executable non-root entrypoint.sh with 0700 /data & /run/koto setup and PID 1 exec", () => {
    const rel = "deploy/hub/entrypoint.sh";
    const fullPath = resolve(REPO_ROOT, rel);
    const script = readRepoFile(rel);

    expect(statSync(fullPath).mode & 0o111).toBeGreaterThan(0);
    execFileSync("bash", ["-n", fullPath]);

    expect(script).toContain("set -euo pipefail");
    expect(script).toContain("umask 077");
    expect(script).toContain("/data/hub");
    expect(script).toContain("/data/hermes");
    expect(script).toContain("/run/koto");
    expect(script).toContain("chmod 0700");
    expect(script).toContain("koto-context");
    expect(script).toMatch(/\bexec\s+\/opt\/koto\/bin\/koto-hub\b/);
  });

  it("delivers official docker-compose.yml (bundled Caddy 2) and bypass override enforcing >=70s grace period, read_only, 0700 tmpfs /run/koto, single /data volume, and zero static admin tokens", () => {
    const compose = readRepoFile("deploy/hub/docker-compose.yml");
    const bypass = readRepoFile("deploy/hub/docker-compose.bypass.yml");

    // stop_grace_period >= 70s
    const graceSec = parseGracePeriodSeconds(compose);
    expect(graceSec).not.toBeNull();
    expect(graceSec ?? 0).toBeGreaterThanOrEqual(70);

    // Non-root, read_only rootfs, cap_drop ALL, no-new-privileges
    expect(compose).toContain('user: "10001:10001"');
    expect(compose).toContain("read_only: true");
    expect(compose).toContain("no-new-privileges:true");
    expect(compose).toContain("- ALL");

    // 0700 tmpfs /run/koto with non-root uid/gid and single /data volume
    expect(compose).toMatch(/\/run\/koto:.*mode=0700.*uid=10001.*gid=10001/);
    expect(compose).toMatch(/koto_data:\/data/);
    expect(compose).toContain("/healthz");
    expect(compose).toContain("KOTO_TRUSTED_PROXIES");
    expect(compose).toContain("KOTO_PUBLIC_URL");
    expect(compose).toContain("KOTO_HUB_DRAIN_TIMEOUT_MS");

    // Bounded stdout log rotation (separate from /data/hub/audit/)
    expect(compose).toContain("max-size:");
    expect(compose).toContain("max-file:");

    // Bundled Caddy 2 service on 80/443
    expect(compose).toMatch(/image:\s*caddy:2/);
    expect(compose).toContain("./Caddyfile:/etc/caddy/Caddyfile:ro");
    expect(compose).toContain('"443:443"');

    // No forbidden static admin password env vars
    for (const forbidden of [
      "HUB_ADMIN_TOKEN",
      "KOTO_ADMIN_TOKEN",
      "KOTO_ADMIN_PASSWORD",
      "KOTO_HUB_ADMIN_PASSWORD",
    ]) {
      expect(compose).not.toContain(forbidden);
    }

    // Host-sidecar bypass override binds strictly loopback 127.0.0.1:8787
    expect(bypass).toContain("127.0.0.1:8787:8787");
  });

  it("enforces all 4 mandatory ADR-0009 reverse-proxy baselines across Caddyfile, Caddyfile.bypass, and nginx.conf.template", () => {
    const caddyBundled = readRepoFile("deploy/hub/Caddyfile");
    const caddyBypass = readRepoFile("deploy/hub/Caddyfile.bypass");
    const nginx = readRepoFile("deploy/hub/nginx.conf.template");

    for (const [name, content] of [
      ["Caddyfile", caddyBundled],
      ["Caddyfile.bypass", caddyBypass],
    ] as const) {
      // 1. 12 MiB request body limit
      expect(content, `${name} missing 12MB max_size`).toMatch(/max_size\s+12MB/);
      // 2. Buffering disabled
      expect(content, `${name} missing flush_interval -1`).toContain("flush_interval -1");
      // 3. 300s read/write timeouts
      expect(content, `${name} missing read_timeout 300s`).toContain("read_timeout 300s");
      expect(content, `${name} missing write_timeout 300s`).toContain("write_timeout 300s");
      // 4. Disable perMessageDeflate + accurate forwarding headers
      expect(content, `${name} missing Sec-WebSocket-Extensions strip`).toContain(
        "header_up -Sec-WebSocket-Extensions",
      );
      expect(content, `${name} missing compression off`).toContain("compression off");
      expect(content, `${name} missing X-Forwarded-For`).toContain("X-Forwarded-For");
      expect(content, `${name} missing X-Forwarded-Proto`).toContain("X-Forwarded-Proto");
    }

    expect(caddyBundled).toContain("koto-hub:8787");
    expect(caddyBypass).toContain("127.0.0.1:8787");

    // Nginx template enforces all 4 baselines
    expect(nginx).toContain("client_max_body_size 12m;");
    expect(nginx).toContain("proxy_buffering off;");
    expect(nginx).toContain("proxy_request_buffering off;");
    expect(nginx).toContain("proxy_read_timeout 300s;");
    expect(nginx).toContain("proxy_send_timeout 300s;");
    expect(nginx).toContain('proxy_set_header Sec-WebSocket-Extensions "";');
    expect(nginx).toContain("gzip off;");
    expect(nginx).toContain("proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;");
    expect(nginx).toContain("proxy_set_header X-Forwarded-Proto $scheme;");
    expect(nginx).toContain("127.0.0.1:8787");
  });

  it("delivers .env.example, executable verify-container.sh, and hub-container.yml CI workflow", () => {
    const envExample = readRepoFile("deploy/hub/.env.example");
    expect(envExample).toContain("KOTO_DOMAIN=");
    expect(envExample).toContain("KOTO_TRUSTED_PROXIES=");
    expect(envExample).toContain("KOTO_HUB_DRAIN_TIMEOUT_MS=60000");
    expect(envExample).toContain("KOTO_HERMES_ENABLED=true");
    expect(envExample).toContain("KOTO_MIND_PROVIDER");
    expect(envExample).toContain("KOTO_APNS_TEAM_ID");
    expect(envExample).not.toMatch(/^\s*HUB_ADMIN_TOKEN=/m);
    expect(envExample).not.toMatch(/^\s*KOTO_ADMIN_PASSWORD=/m);

    const verifyScriptRel = "deploy/scripts/verify-container.sh";
    const verifyScriptPath = resolve(REPO_ROOT, verifyScriptRel);
    const verifyScript = readRepoFile(verifyScriptRel);
    expect(statSync(verifyScriptPath).mode & 0o111).toBeGreaterThan(0);
    execFileSync("bash", ["-n", verifyScriptPath]);
    expect(verifyScript).toContain("/healthz");
    expect(verifyScript).toContain("koto-hub doctor");
    expect(verifyScript).toContain("koto-hub backup");
    expect(verifyScript).toContain("koto-hub restore");
    expect(verifyScript).toContain("gateway.sock");
    expect(verifyScript).toContain("koto-context");
    expect(verifyScript).toContain("koto_list_machines");
    expect(verifyScript).toContain("allow_lazy_installs");

    const workflow = readRepoFile(".github/workflows/hub-container.yml");
    expect(workflow).toContain("deploy/hub/Dockerfile");
    expect(workflow).toContain("deploy/scripts/verify-container.sh");
  });
});
