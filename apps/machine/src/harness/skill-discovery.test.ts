import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CodexHarnessAdapter } from "./codex-adapter.ts";
import { HarnessSkillDiscoveryService, parseSkillFrontmatter } from "./skill-discovery.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const FAKE_CODEX_SERVER = resolve(__dirname, "fake-codex-server.mjs");

function writeSkill(rootDir: string, folderName: string, content: string): string {
  const dir = join(rootDir, folderName);
  mkdirSync(dir, { recursive: true });
  const filePath = join(dir, "SKILL.md");
  writeFileSync(filePath, content, "utf8");
  return filePath;
}

describe("parseSkillFrontmatter", () => {
  it("tolerantly parses colons in unquoted scalars and YAML 1.1 booleans", () => {
    const parsed = parseSkillFrontmatter(
      [
        "---",
        "name: deploy-check",
        "description: Fix: handle foo: bar: baz cleanly",
        "user-invocable: yes",
        "disable-model-invocation: on",
        "---",
        "# Body",
      ].join("\n"),
    );

    expect(parsed.name).toBe("deploy-check");
    expect(parsed.description).toBe("Fix: handle foo: bar: baz cleanly");
    expect(parsed.userInvocable).toBe(true);
    expect(parsed.disableModelInvocation).toBe(true);
  });

  it("recognizes YAML 1.1 falsy values for user-invocable", () => {
    for (const falsy of ["false", "False", "no", "NO", "off", "OFF", "n"]) {
      const parsed = parseSkillFrontmatter(
        ["---", "name: hidden-skill", `user-invocable: ${falsy}`, "---"].join("\n"),
      );
      expect(parsed.userInvocable).toBe(false);
    }
  });
});

describe("HarnessSkillDiscoveryService", () => {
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

  it("discovers Claude skills with managed -> user -> project first-wins priority, tolerant frontmatter, and user-invocable filtering", async () => {
    const homeDir = makeTempDir("koto-skill-home-");
    const managedDir = makeTempDir("koto-skill-managed-");
    const projectDir = makeTempDir("koto-skill-proj-");

    // Managed (highest priority, user scope)
    const managedSharedPath = writeSkill(
      managedDir,
      "shared-skill",
      [
        "---",
        "name: shared-skill",
        "description: Managed: wins over user and project",
        "---",
        "Managed body",
      ].join("\n"),
    );

    // User ~/.claude/skills (second priority, user scope)
    const userSkillsDir = join(homeDir, ".claude", "skills");
    writeSkill(
      userSkillsDir,
      "shared-skill",
      ["---", "name: shared-skill", "description: User duplicate should lose", "---"].join("\n"),
    );
    const userOnlyPath = writeSkill(
      userSkillsDir,
      "user-only",
      [
        "---",
        "description: Fallback to dir name: with colon",
        "disable-model-invocation: yes",
        "---",
      ].join("\n"),
    );
    writeSkill(
      userSkillsDir,
      "hidden-by-no",
      [
        "---",
        "name: hidden-by-no",
        "description: Should be filtered",
        "user-invocable: no",
        "---",
      ].join("\n"),
    );

    // Project <cwd>/.claude/skills (third priority, project scope)
    const projectSkillsDir = join(projectDir, ".claude", "skills");
    writeSkill(
      projectSkillsDir,
      "shared-skill",
      ["---", "name: shared-skill", "description: Project duplicate should lose", "---"].join("\n"),
    );
    const projectOnlyPath = writeSkill(
      projectSkillsDir,
      "project-review",
      [
        "---",
        'name: "project-review"',
        'description: "Review PRs: carefully"',
        "user-invocable: true",
        "disable-model-invocation: off",
        "---",
      ].join("\n"),
    );
    writeSkill(
      projectSkillsDir,
      "hidden-by-false",
      ["---", "name: hidden-by-false", "description: Hidden", "user-invocable: false", "---"].join(
        "\n",
      ),
    );

    const service = new HarnessSkillDiscoveryService({
      getHomeDir: () => homeDir,
      getEnv: () => ({}),
      claudeManagedDirs: [managedDir],
    });

    const result = await service.listSkills({ harnessId: "claude", cwd: projectDir });

    expect(result.harnessId).toBe("claude");
    expect(result.cwd).toBe(projectDir);
    expect(result.refreshedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(result.skills).toEqual([
      {
        name: "shared-skill",
        description: "Managed: wins over user and project",
        scope: "user",
        path: managedSharedPath,
        userInvocationOnly: false,
      },
      {
        name: "user-only",
        description: "Fallback to dir name: with colon",
        scope: "user",
        path: userOnlyPath,
        userInvocationOnly: true,
      },
      {
        name: "project-review",
        description: "Review PRs: carefully",
        scope: "project",
        path: projectOnlyPath,
        userInvocationOnly: false,
      },
    ]);
  });

  it("respects CLAUDE_CONFIG_DIR when discovering Claude user skills", async () => {
    const homeDir = makeTempDir("koto-skill-home-");
    const customConfigDir = makeTempDir("koto-claude-cfg-");
    const projectDir = makeTempDir("koto-skill-proj-");

    const customSkillPath = writeSkill(
      join(customConfigDir, "skills"),
      "custom-cfg-skill",
      ["---", "name: custom-cfg-skill", "description: From CLAUDE_CONFIG_DIR", "---"].join("\n"),
    );
    writeSkill(
      join(homeDir, ".claude", "skills"),
      "default-home-skill",
      ["---", "name: default-home-skill", "description: Should not be read", "---"].join("\n"),
    );

    const service = new HarnessSkillDiscoveryService({
      getHomeDir: () => homeDir,
      getEnv: () => ({ CLAUDE_CONFIG_DIR: customConfigDir }),
      claudeManagedDirs: [],
    });

    const result = await service.listSkills({ harnessId: "claude", cwd: projectDir });
    expect(result.skills).toEqual([
      {
        name: "custom-cfg-skill",
        description: "From CLAUDE_CONFIG_DIR",
        scope: "user",
        path: customSkillPath,
        userInvocationOnly: false,
      },
    ]);
  });

  it("discovers Antigravity skills across project and user directories with first-wins dedup", async () => {
    const homeDir = makeTempDir("koto-agy-home-");
    const projectDir = makeTempDir("koto-agy-proj-");

    const projAgentsSkill = writeSkill(
      join(projectDir, ".agents", "skills"),
      "tdd",
      ["---", "name: tdd", "description: Project .agents tdd", "---"].join("\n"),
    );
    const projGeminiSkill = writeSkill(
      join(projectDir, ".gemini", "skills"),
      "gemini-local",
      ["---", "name: gemini-local", "description: Project .gemini skill", "---"].join("\n"),
    );
    // Duplicate in user dir should lose to project dir
    writeSkill(
      join(homeDir, ".gemini", "antigravity", "skills"),
      "tdd",
      ["---", "name: tdd", "description: User duplicate tdd", "---"].join("\n"),
    );
    const userAgySkill = writeSkill(
      join(homeDir, ".gemini", "antigravity", "skills"),
      "agy-global",
      [
        "---",
        "name: agy-global",
        "description: Global antigravity skill",
        "disable-model-invocation: true",
        "---",
      ].join("\n"),
    );

    const service = new HarnessSkillDiscoveryService({
      getHomeDir: () => homeDir,
      getEnv: () => ({}),
    });

    const result = await service.listSkills({ harnessId: "antigravity", cwd: projectDir });
    expect(result.skills).toEqual([
      {
        name: "tdd",
        description: "Project .agents tdd",
        scope: "project",
        path: projAgentsSkill,
        userInvocationOnly: false,
      },
      {
        name: "gemini-local",
        description: "Project .gemini skill",
        scope: "project",
        path: projGeminiSkill,
        userInvocationOnly: false,
      },
      {
        name: "agy-global",
        description: "Global antigravity skill",
        scope: "user",
        path: userAgySkill,
        userInvocationOnly: true,
      },
    ]);
  });

  it("discovers ACP skills from <cwd>/.agents/skills and ~/.agents/skills with first-wins dedup", async () => {
    const homeDir = makeTempDir("koto-acp-home-");
    const projectDir = makeTempDir("koto-acp-proj-");

    const projSkill = writeSkill(
      join(projectDir, ".agents", "skills"),
      "shared",
      ["---", "name: shared", "description: Project ACP skill", "---"].join("\n"),
    );
    writeSkill(
      join(homeDir, ".agents", "skills"),
      "shared",
      ["---", "name: shared", "description: User ACP duplicate", "---"].join("\n"),
    );
    const userSkill = writeSkill(
      join(homeDir, ".agents", "skills"),
      "user-acp",
      ["---", "name: user-acp", "description: User ACP skill", "---"].join("\n"),
    );

    const service = new HarnessSkillDiscoveryService({
      getHomeDir: () => homeDir,
      getEnv: () => ({}),
    });

    const result = await service.listSkills({ harnessId: "acp", cwd: projectDir });
    expect(result.skills).toEqual([
      {
        name: "shared",
        description: "Project ACP skill",
        scope: "project",
        path: projSkill,
        userInvocationOnly: false,
      },
      {
        name: "user-acp",
        description: "User ACP skill",
        scope: "user",
        path: userSkill,
        userInvocationOnly: false,
      },
    ]);
  });

  it("discovers Codex skills via codex app-server skills/list RPC and degrades gracefully on failure", async () => {
    const projectDir = makeTempDir("koto-codex-proj-");
    const repoSkillPath = join(projectDir, ".agents", "skills", "repo-lint", "SKILL.md");
    const userSkillPath = "/Users/dev/.codex/skills/global-doc/SKILL.md";

    const fakeSkillsPayload = [
      {
        name: "repo-lint",
        description: "Run repo linter",
        path: repoSkillPath,
        scope: "repo",
        enabled: true,
      },
      {
        name: "global-doc",
        description: "Generate docs",
        path: userSkillPath,
        scope: "user",
        enabled: true,
        disableModelInvocation: true,
      },
      {
        name: "disabled-skill",
        description: "Should be filtered",
        path: "/Users/dev/.codex/skills/disabled/SKILL.md",
        scope: "user",
        enabled: false,
      },
    ];

    const codexAdapter = new CodexHarnessAdapter({
      command: process.execPath,
      args: [FAKE_CODEX_SERVER],
      getEnv: () => ({
        ...process.env,
        FAKE_CODEX_SKILLS_JSON: JSON.stringify(fakeSkillsPayload),
      }),
    });

    const service = new HarnessSkillDiscoveryService({
      codexAdapter,
    });

    const result = await service.listSkills({ harnessId: "codex", cwd: projectDir });
    expect(result.skills).toEqual([
      {
        name: "repo-lint",
        description: "Run repo linter",
        scope: "project",
        path: repoSkillPath,
        userInvocationOnly: false,
      },
      {
        name: "global-doc",
        description: "Generate docs",
        scope: "user",
        path: userSkillPath,
        userInvocationOnly: true,
      },
    ]);

    const named = new HarnessSkillDiscoveryService({
      listCodexSkills: async () => [{ name: "ask-matt", interface: { displayName: "Ask Matt" } }],
    });
    expect(
      (await named.listSkills({ harnessId: "codex", cwd: projectDir })).skills[0],
    ).toMatchObject({ name: "ask-matt", displayName: "Ask Matt" });

    // Graceful degradation when codex RPC fails
    const failingService = new HarnessSkillDiscoveryService({
      listCodexSkills: async () => {
        throw new Error("codex app-server unavailable");
      },
    });
    const emptyResult = await failingService.listSkills({ harnessId: "codex", cwd: projectDir });
    expect(emptyResult.skills).toEqual([]);
  });

  it("caches discovery results per (harnessId, cwd) for TTL and bypasses cache on forceRefresh", async () => {
    const homeDir = makeTempDir("koto-cache-home-");
    const projectDir = makeTempDir("koto-cache-proj-");
    let currentTime = 1_700_000_000_000;

    writeSkill(
      join(projectDir, ".agents", "skills"),
      "first-skill",
      ["---", "name: first-skill", "description: First", "---"].join("\n"),
    );

    const service = new HarnessSkillDiscoveryService({
      getHomeDir: () => homeDir,
      getEnv: () => ({}),
      cacheTtlMs: 30_000,
      now: () => currentTime,
    });

    const first = await service.listSkills({ harnessId: "acp", cwd: projectDir });
    expect(first.skills.map((s) => s.name)).toEqual(["first-skill"]);

    // Add second skill while within TTL
    writeSkill(
      join(projectDir, ".agents", "skills"),
      "second-skill",
      ["---", "name: second-skill", "description: Second", "---"].join("\n"),
    );
    currentTime += 5_000;

    const cached = await service.listSkills({ harnessId: "acp", cwd: projectDir });
    expect(cached.skills.map((s) => s.name)).toEqual(["first-skill"]);
    expect(cached.refreshedAt).toBe(first.refreshedAt);

    // forceRefresh bypasses cache immediately
    const forced = await service.listSkills({
      harnessId: "acp",
      cwd: projectDir,
      forceRefresh: true,
    });
    expect(forced.skills.map((s) => s.name)).toEqual(["first-skill", "second-skill"]);

    // TTL expiration refreshes automatically
    writeSkill(
      join(projectDir, ".agents", "skills"),
      "third-skill",
      ["---", "name: third-skill", "description: Third", "---"].join("\n"),
    );
    currentTime += 31_000;
    const expired = await service.listSkills({ harnessId: "acp", cwd: projectDir });
    expect(expired.skills.map((s) => s.name)).toEqual([
      "first-skill",
      "second-skill",
      "third-skill",
    ]);

    vi.restoreAllMocks();
  });

  it("discovers Cursor skills across ancestor-to-git-root, user dirs, skills-cursor, and plugins with surfaces/frontmatter filtering and symlink safety", async () => {
    const homeDir = realpathSync(makeTempDir("koto-cursor-skill-home-"));
    const repoRoot = realpathSync(makeTempDir("koto-cursor-skill-repo-"));
    const nestedCwd = join(repoRoot, "apps", "web");
    mkdirSync(join(repoRoot, ".git"), { recursive: true });
    mkdirSync(nestedCwd, { recursive: true });

    // 1. Closest cwd wins over repoRoot, which wins over user & skills-cursor
    const closestPath = writeSkill(
      join(nestedCwd, ".cursor", "skills"),
      "shared",
      ["---", "name: Shared Closest", "description: Closest wins", "---", "# Body"].join("\n"),
    );
    writeSkill(
      join(repoRoot, ".agents", "skills"),
      "shared",
      ["---", "description: Repo root duplicate loses", "---"].join("\n"),
    );
    const repoCodexPath = writeSkill(
      join(repoRoot, ".codex", "skills"),
      "repo-codex",
      [
        "---",
        "description: Visible on CLI",
        "metadata:",
        "  surfaces:",
        "    - cli",
        "    - desktop",
        "---",
      ].join("\n"),
    );
    // Non-cli surface must be filtered out
    writeSkill(
      join(repoRoot, ".claude", "skills"),
      "ide-only",
      ["---", "description: Hidden from CLI", "metadata:", "  surfaces: [ide, web]", "---"].join(
        "\n",
      ),
    );
    // user-invocable: false must be filtered out
    writeSkill(
      join(repoRoot, ".cursor", "skills"),
      "not-user-invocable",
      ["---", "description: Hidden", "user-invocable: false", "---"].join("\n"),
    );
    // node_modules must be skipped
    writeSkill(
      join(repoRoot, ".cursor", "skills", "node_modules"),
      "dep-skill",
      ["---", "description: Inside node_modules", "---"].join("\n"),
    );

    // 2. User-level dirs & built-in skills-cursor
    const userClaudePath = writeSkill(
      join(homeDir, ".claude", "skills"),
      "user-claude",
      ["---", "description: User Claude skill", "disable-model-invocation: true", "---"].join("\n"),
    );
    const builtinPath = writeSkill(
      join(homeDir, ".cursor", "skills-cursor"),
      "builtin-sync",
      ["---", "description: Built-in synced skill", "---"].join("\n"),
    );
    writeSkill(
      join(homeDir, ".cursor", "skills-cursor"),
      "shared",
      ["---", "description: Built-in duplicate loses", "---"].join("\n"),
    );

    // 3. Symlink loop inside .cursor/skills must not hang; outside-root symlink exposes only its own SKILL.md
    const outsideDir = realpathSync(makeTempDir("koto-cursor-outside-"));
    const outsideSkillPath = join(outsideDir, "SKILL.md");
    writeFileSync(
      outsideSkillPath,
      ["---", "description: Direct outside symlink skill", "---"].join("\n"),
      "utf8",
    );
    writeSkill(
      outsideDir,
      "nested-outside-child",
      ["---", "description: Must NOT be traversed", "---"].join("\n"),
    );
    const cursorSkillsDir = join(nestedCwd, ".cursor", "skills");
    symlinkSync(cursorSkillsDir, join(cursorSkillsDir, "loop-back"));
    symlinkSync(outsideDir, join(cursorSkillsDir, "linked-outside"));

    // 4. Local plugin (.cursor-plugin/plugin.json) & cached enabled plugins (cursor-public vs third-party)
    const localPluginDir = join(homeDir, ".cursor", "plugins", "local", "my-local-plug");
    mkdirSync(join(localPluginDir, ".cursor-plugin"), { recursive: true });
    writeFileSync(
      join(localPluginDir, ".cursor-plugin", "plugin.json"),
      JSON.stringify({ skills: ["custom-skills", "../escape-attempt"] }),
      "utf8",
    );
    const localPluginSkill = writeSkill(
      join(localPluginDir, "custom-skills"),
      "plug-skill",
      ["---", "name: Plug Skill", "description: Local plugin skill", "---"].join("\n"),
    );

    // Cached plugin: older complete v1, newer complete v2, newer INCOMPLETE v3 (no .cache-complete)
    const cachedPluginBase = join(homeDir, ".cursor", "plugins", "cache", "acme-corp", "deploy");
    const v1 = join(cachedPluginBase, "1.0.0");
    const v2 = join(cachedPluginBase, "2.0.0");
    const v3 = join(cachedPluginBase, "3.0.0");
    mkdirSync(v1, { recursive: true });
    mkdirSync(v2, { recursive: true });
    mkdirSync(v3, { recursive: true });
    writeFileSync(join(v1, ".cache-complete"), "", "utf8");
    writeFileSync(join(v2, ".cache-complete"), "", "utf8");
    utimesSync(
      join(v1, ".cache-complete"),
      new Date(1_700_000_000_000),
      new Date(1_700_000_000_000),
    );
    utimesSync(
      join(v2, ".cache-complete"),
      new Date(1_700_000_010_000),
      new Date(1_700_000_010_000),
    );
    writeSkill(join(v1, "skills"), "acme-deploy", ["---", "description: Old v1", "---"].join("\n"));
    const v2Skill = writeSkill(
      join(v2, "skills"),
      "acme-deploy",
      ["---", "description: Latest v2", "---"].join("\n"),
    );
    writeSkill(
      join(v3, "skills"),
      "acme-deploy",
      ["---", "description: Incomplete v3", "---"].join("\n"),
    );

    // Public marketplace plugin should NOT force userInvocationOnly
    const pubBase = join(
      homeDir,
      ".cursor",
      "plugins",
      "cache",
      "cursor-public",
      "pub-plug",
      "1.0",
    );
    mkdirSync(pubBase, { recursive: true });
    writeFileSync(join(pubBase, ".cache-complete"), "", "utf8");
    writeFileSync(
      join(pubBase, "SKILL.md"),
      ["---", "description: Public single skill", "---"].join("\n"),
      "utf8",
    );

    const service = new HarnessSkillDiscoveryService({
      getHomeDir: () => homeDir,
      getEnv: () => ({}),
      listCursorEnabledPlugins: async () => [
        { name: "deploy", marketplace: "acme-corp" },
        { name: "pub-plug", marketplace: "cursor-public" },
      ],
    });

    const result = await service.listSkills({ harnessId: "cursor", cwd: nestedCwd });
    const byName = new Map(result.skills.map((s) => [s.name, s]));

    expect([...byName.keys()].sort()).toEqual([
      "acme-deploy",
      "builtin-sync",
      "linked-outside",
      "plug-skill",
      "pub-plug",
      "repo-codex",
      "shared",
      "user-claude",
    ]);
    expect(byName.get("shared")).toEqual({
      name: "shared",
      displayName: "Shared Closest",
      description: "Closest wins",
      scope: "project",
      path: closestPath,
      userInvocationOnly: false,
    });
    expect(byName.get("repo-codex")).toMatchObject({
      scope: "project",
      path: repoCodexPath,
    });
    expect(byName.get("user-claude")).toMatchObject({
      scope: "user",
      path: userClaudePath,
      userInvocationOnly: true,
    });
    expect(byName.get("builtin-sync")).toMatchObject({
      scope: "user",
      path: builtinPath,
    });
    expect(byName.get("plug-skill")).toMatchObject({
      name: "plug-skill",
      displayName: "Plug Skill",
      scope: "user",
      path: localPluginSkill,
      userInvocationOnly: false,
    });
    // Non-cursor-public plugin forces userInvocationOnly: true
    expect(byName.get("acme-deploy")).toMatchObject({
      description: "Latest v2",
      scope: "user",
      path: v2Skill,
      userInvocationOnly: true,
    });
    // cursor-public plugin does not force userInvocationOnly
    expect(byName.get("pub-plug")).toMatchObject({
      description: "Public single skill",
      scope: "user",
      userInvocationOnly: false,
    });
    expect(byName.has("ide-only")).toBe(false);
    expect(byName.has("not-user-invocable")).toBe(false);
    expect(byName.has("dep-skill")).toBe(false);
    expect(byName.has("nested-outside-child")).toBe(false);
  });

  it("keeps $HOME skills in user scope when $HOME itself is a dotfiles git repo", async () => {
    const homeDir = realpathSync(makeTempDir("koto-cursor-dotfile-home-"));
    mkdirSync(join(homeDir, ".git"), { recursive: true });
    const projectDir = join(homeDir, "work", "app");
    mkdirSync(projectDir, { recursive: true });

    const homeSkillPath = writeSkill(
      join(homeDir, ".cursor", "skills"),
      "home-dotfile-skill",
      ["---", "description: Home dotfiles skill", "---"].join("\n"),
    );

    const service = new HarnessSkillDiscoveryService({
      getHomeDir: () => homeDir,
      getEnv: () => ({}),
    });

    const result = await service.listSkills({ harnessId: "cursor", cwd: projectDir });
    expect(result.skills).toEqual([
      {
        name: "home-dotfile-skill",
        description: "Home dotfiles skill",
        scope: "user",
        path: homeSkillPath,
        userInvocationOnly: false,
      },
    ]);
  });

  it("uses default Cursor enabled-plugins reader via GetEffectiveUserPlugins API when credentials are present (respecting pluginChecks and marketplaces)", async () => {
    const homeDir = realpathSync(makeTempDir("koto-cursor-default-api-home-"));
    const projectDir = realpathSync(makeTempDir("koto-cursor-default-api-proj-"));

    // Cached plugins: 1 enabled public, 1 enabled team (via marketplaceId), 1 disabled, 1 blocked by pluginChecks
    const makeCachedPlugin = (marketplace: string, plugin: string, skillName: string) => {
      const verDir = join(homeDir, ".cursor", "plugins", "cache", marketplace, plugin, "1.0.0");
      mkdirSync(verDir, { recursive: true });
      writeFileSync(join(verDir, ".cache-complete"), "", "utf8");
      return writeSkill(
        join(verDir, "skills"),
        skillName,
        ["---", `description: Skill from ${plugin}`, "---"].join("\n"),
      );
    };
    const pubPath = makeCachedPlugin("cursor-public", "pub-tool", "pub-skill");
    const teamPath = makeCachedPlugin("acme-team", "team-tool", "team-skill");
    makeCachedPlugin("acme-team", "disabled-tool", "disabled-skill");
    makeCachedPlugin("acme-team", "blocked-tool", "blocked-skill");

    const requests: Array<{ url: string; auth: string | null }> = [];
    const fetchFn: typeof fetch = async (input, init) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const headers = new Headers(init?.headers);
      requests.push({ url, auth: headers.get("authorization") });
      if (url.endsWith("/auth/exchange_user_api_key")) {
        return new Response(JSON.stringify({ accessToken: "exchanged-jwt" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.endsWith("/aiserver.v1.DashboardService/GetEffectiveUserPlugins")) {
        return new Response(
          JSON.stringify({
            marketplaces: [{ id: 42, name: "acme-team" }],
            pluginChecks: [{ pluginName: "Blocked-Tool" }],
            plugins: [
              {
                isEnabled: true,
                plugin: { name: "pub-tool", marketplace: { name: "cursor-public" } },
              },
              {
                isEnabled: true,
                plugin: { name: "team-tool", marketplaceId: 42 },
              },
              {
                isEnabled: false,
                plugin: { name: "disabled-tool", marketplaceId: 42 },
              },
              {
                isEnabled: true,
                plugin: { name: "blocked-tool", marketplaceId: 42 },
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("not found", { status: 404 });
    };

    const service = new HarnessSkillDiscoveryService({
      getHomeDir: () => homeDir,
      getEnv: () => ({ CURSOR_API_KEY: "sk-cursor-test" }),
      cursorPluginsFetchFn: fetchFn,
    });

    const result = await service.listSkills({ harnessId: "cursor", cwd: projectDir });
    expect(requests.map((r) => new URL(r.url).pathname)).toEqual([
      "/auth/exchange_user_api_key",
      "/aiserver.v1.DashboardService/GetEffectiveUserPlugins",
    ]);
    expect(requests[1]?.auth).toBe("Bearer exchanged-jwt");
    expect(result.skills).toEqual([
      {
        name: "pub-skill",
        description: "Skill from pub-tool",
        scope: "user",
        path: pubPath,
        userInvocationOnly: false,
      },
      {
        name: "team-skill",
        description: "Skill from team-tool",
        scope: "user",
        path: teamPath,
        userInvocationOnly: true,
      },
    ]);
  });

  it("falls back to local installed_plugins.json and ~/.cursor/plugins/cache/.cache-complete when offline or API fails", async () => {
    const homeDir = realpathSync(makeTempDir("koto-cursor-offline-home-"));
    const projectDir = realpathSync(makeTempDir("koto-cursor-offline-proj-"));

    const enabledVer = join(
      homeDir,
      ".cursor",
      "plugins",
      "cache",
      "cursor-public",
      "local-enabled",
      "1.0.0",
    );
    mkdirSync(enabledVer, { recursive: true });
    writeFileSync(join(enabledVer, ".cache-complete"), "", "utf8");
    const enabledPath = writeSkill(
      join(enabledVer, "skills"),
      "offline-ok",
      ["---", "description: Enabled offline", "---"].join("\n"),
    );

    const disabledVer = join(
      homeDir,
      ".cursor",
      "plugins",
      "cache",
      "cursor-public",
      "local-disabled",
      "1.0.0",
    );
    mkdirSync(disabledVer, { recursive: true });
    writeFileSync(join(disabledVer, ".cache-complete"), "", "utf8");
    writeSkill(
      join(disabledVer, "skills"),
      "offline-skip",
      ["---", "description: Disabled offline", "---"].join("\n"),
    );

    // 1. With installed_plugins.json present and API throwing network error -> respects local state
    writeFileSync(
      join(homeDir, ".cursor", "plugins", "installed_plugins.json"),
      JSON.stringify({
        plugins: {
          "local-enabled@cursor-public": { enabled: true },
          "local-disabled@cursor-public": { enabled: false },
        },
      }),
      "utf8",
    );

    const serviceWithState = new HarnessSkillDiscoveryService({
      getHomeDir: () => homeDir,
      getEnv: () => ({ CURSOR_API_KEY: "sk-offline" }),
      cursorPluginsFetchFn: async () => {
        throw new Error("ENETUNREACH");
      },
    });
    const res1 = await serviceWithState.listSkills({ harnessId: "cursor", cwd: projectDir });
    expect(res1.skills).toEqual([
      {
        name: "offline-ok",
        description: "Enabled offline",
        scope: "user",
        path: enabledPath,
        userInvocationOnly: false,
      },
    ]);

    // 2. Without installed_plugins.json and without credentials -> discovers complete cache entries safely
    rmSync(join(homeDir, ".cursor", "plugins", "installed_plugins.json"));
    const incompleteVer = join(
      homeDir,
      ".cursor",
      "plugins",
      "cache",
      "acme-corp",
      "incomplete-plug",
      "1.0.0",
    );
    mkdirSync(incompleteVer, { recursive: true });
    writeSkill(
      join(incompleteVer, "skills"),
      "should-ignore",
      ["---", "description: Incomplete", "---"].join("\n"),
    );

    const serviceNoState = new HarnessSkillDiscoveryService({
      getHomeDir: () => homeDir,
      getEnv: () => ({}),
    });
    const res2 = await serviceNoState.listSkills({ harnessId: "cursor", cwd: projectDir });
    expect(res2.skills.map((s) => s.name)).toEqual(["offline-ok", "offline-skip"]);
  });
});
