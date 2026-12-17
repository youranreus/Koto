import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
});
