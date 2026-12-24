import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { HarnessSkillEntry } from "@koto/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { AcpHarnessAdapter, translateAcpSkillPrompt } from "./acp-adapter.ts";
import { ClaudeHarnessAdapter, translateClaudeSkillPrompt } from "./claude-adapter.ts";
import { CodexHarnessAdapter } from "./codex-adapter.ts";
import { CursorHarnessAdapter, translateCursorSkillPrompt } from "./cursor-adapter.ts";
import { createFakeClaudeSdk } from "./fake-claude-sdk.ts";
import { createFakeCursorSdk } from "./fake-cursor-sdk.ts";
import { HarnessSkillDiscoveryService } from "./skill-discovery.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const FAKE_CODEX_SERVER = resolve(__dirname, "fake-codex-server.mjs");
const FAKE_ACP_SERVER = resolve(__dirname, "fake-acp-server.mjs");

const SAMPLE_SKILLS: readonly HarnessSkillEntry[] = [
  {
    name: "review",
    description: "Review code changes",
    scope: "project",
    path: "/repo/.claude/skills/review/SKILL.md",
    userInvocationOnly: false,
  },
  {
    name: "tdd",
    description: "Test-driven development",
    scope: "project",
    path: "/repo/.claude/skills/tdd/SKILL.md",
    userInvocationOnly: false,
  },
  {
    name: "deploy-prod",
    description: "Deploy to production",
    scope: "user",
    path: "/Users/dev/.claude/skills/deploy-prod/SKILL.md",
    userInvocationOnly: true,
  },
];

describe("translateClaudeSkillPrompt", () => {
  it("translates known $skill-name to /skill-name while leaving shell variables, currency, and unknown $tokens untouched", () => {
    const out = translateClaudeSkillPrompt(
      "$review check $PATH, $HOME, $5, and $unknown-token",
      SAMPLE_SKILLS,
    );
    expect(out).toBe("/review check $PATH, $HOME, $5, and $unknown-token");
  });

  it("supports Chinese punctuation boundaries before $skill-name", () => {
    const out = translateClaudeSkillPrompt("请用，$review 检查代码", SAMPLE_SKILLS);
    expect(out).toBe("请用，/review 检查代码");
  });

  it("trims trailing ASCII period and colon from $skill-name while preserving internal punctuation", () => {
    const withNamespacedSkills: readonly HarnessSkillEntry[] = [
      ...SAMPLE_SKILLS,
      {
        name: "ns:review",
        description: "Namespaced review",
        scope: "project",
        path: "/repo/.claude/skills/ns-review/SKILL.md",
        userInvocationOnly: false,
      },
      {
        name: "v1.0",
        description: "Versioned skill",
        scope: "project",
        path: "/repo/.claude/skills/v1/SKILL.md",
        userInvocationOnly: false,
      },
    ];

    expect(translateClaudeSkillPrompt("Please run $review.", SAMPLE_SKILLS)).toBe(
      "Please run /review.",
    );
    expect(translateClaudeSkillPrompt("$review: check auth.ts", SAMPLE_SKILLS)).toBe(
      "/review: check auth.ts",
    );
    expect(translateClaudeSkillPrompt("Use $ns:review.", withNamespacedSkills)).toBe(
      "Use /ns:review.",
    );
    expect(translateClaudeSkillPrompt("Check $v1.0: details", withNamespacedSkills)).toBe(
      "Check /v1.0: details",
    );
  });

  it("translates leading userInvocationOnly skill directly and adds path guidance when embedded mid-sentence", () => {
    const leading = translateClaudeSkillPrompt("$deploy-prod now", SAMPLE_SKILLS);
    expect(leading).toBe("/deploy-prod now");

    const embedded = translateClaudeSkillPrompt(
      "Please run $deploy-prod after tests",
      SAMPLE_SKILLS,
    );
    expect(embedded).toContain("Please run /deploy-prod after tests");
    expect(embedded).toContain("/Users/dev/.claude/skills/deploy-prod/SKILL.md");
  });

  it("translates multiple skills and appends explicit SKILL.md path references", () => {
    const out = translateClaudeSkillPrompt(
      "$review and $tdd on src/app.ts while keeping $PATH intact",
      SAMPLE_SKILLS,
    );
    expect(out).toContain("/review and /tdd on src/app.ts while keeping $PATH intact");
    expect(out).toContain("/repo/.claude/skills/review/SKILL.md");
    expect(out).toContain("/repo/.claude/skills/tdd/SKILL.md");
  });
});

describe("Per-harness $skill-name dispatch", () => {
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

  it("ClaudeHarnessAdapter translates $skill-name to /skill-name using discovered skills for session cwd", async () => {
    const homeDir = makeTempDir("koto-claude-disp-home-");
    const projectDir = makeTempDir("koto-claude-disp-proj-");
    const reviewDir = join(projectDir, ".claude", "skills", "review");
    mkdirSync(reviewDir, { recursive: true });
    writeFileSync(
      join(reviewDir, "SKILL.md"),
      ["---", "name: review", "description: Code review", "---"].join("\n"),
      "utf8",
    );

    const skillDiscovery = new HarnessSkillDiscoveryService({
      getHomeDir: () => homeDir,
      getEnv: () => ({}),
      claudeManagedDirs: [],
    });

    const fakeSdk = createFakeClaudeSdk();
    const adapter = new ClaudeHarnessAdapter({
      queryFn: fakeSdk.queryFn,
      listSkills: async (cwd) =>
        (await skillDiscovery.listSkills({ harnessId: "claude", cwd })).skills,
    });

    try {
      const handle = await adapter.createSession({
        sessionId: "sess-claude-skill-1",
        cwd: projectDir,
        runtimeMode: "approval-required",
        interactionMode: "default",
      });

      await adapter.prompt(
        {
          sessionId: "sess-claude-skill-1",
          harnessSessionId: handle.harnessSessionId,
          prompt: "$review check $PATH in auth.ts",
          runtimeMode: "approval-required",
          interactionMode: "default",
        },
        {
          onTextDelta: () => {},
          onThinkingDelta: () => {},
          onToolCall: () => {},
          onToolCallUpdate: () => {},
        },
      );

      expect(fakeSdk.receivedPrompts).toEqual(["/review check $PATH in auth.ts"]);
    } finally {
      await adapter.dispose();
    }
  });

  it("CodexHarnessAdapter and AcpHarnessAdapter (antigravity, acp) pass $skill-name through natively", async () => {
    const projectDir = makeTempDir("koto-native-disp-proj-");

    // 1. Codex passthrough
    const codex = new CodexHarnessAdapter({
      command: process.execPath,
      args: [FAKE_CODEX_SERVER],
    });
    try {
      const handle = await codex.createSession({
        sessionId: "sess-codex-skill-1",
        cwd: projectDir,
        runtimeMode: "approval-required",
        interactionMode: "default",
      });
      let streamed = "";
      await codex.prompt(
        {
          sessionId: "sess-codex-skill-1",
          harnessSessionId: handle.harnessSessionId,
          prompt: "$review check auth.ts",
          runtimeMode: "approval-required",
          interactionMode: "default",
        },
        {
          onTextDelta: (d) => {
            streamed += d;
          },
          onThinkingDelta: () => {},
          onToolCall: () => {},
          onToolCallUpdate: () => {},
        },
      );
      expect(streamed).toContain("$review check auth.ts");
    } finally {
      await codex.dispose();
    }

    // 2. Antigravity & ACP passthrough
    for (const harnessId of ["antigravity", "acp"] as const) {
      const acp = new AcpHarnessAdapter({
        harnessId,
        command: process.execPath,
        args: [FAKE_ACP_SERVER],
      });
      try {
        const handle = await acp.createSession({
          sessionId: `sess-${harnessId}-skill-1`,
          cwd: projectDir,
          runtimeMode: "approval-required",
          interactionMode: "default",
        });
        let streamed = "";
        await acp.prompt(
          {
            sessionId: `sess-${harnessId}-skill-1`,
            harnessSessionId: handle.harnessSessionId,
            prompt: "$tdd write tests",
            runtimeMode: "approval-required",
            interactionMode: "default",
          },
          {
            onTextDelta: (d) => {
              streamed += d;
            },
            onThinkingDelta: () => {},
            onToolCall: () => {},
            onToolCallUpdate: () => {},
          },
        );
        expect(streamed).toContain("$tdd write tests");
      } finally {
        await acp.dispose();
      }
    }
  });

  it("translateAcpSkillPrompt and AcpHarnessAdapter with listSkills inject explicit SKILL.md paths for user-invocation-only skills", async () => {
    const out = translateAcpSkillPrompt("$deploy-prod 这些呢 $PATH $5", SAMPLE_SKILLS);
    expect(out).toContain("/deploy-prod 这些呢 $PATH $5");
    expect(out).toContain("/Users/dev/.claude/skills/deploy-prod/SKILL.md");
    expect(out).toContain("user-invocation-only");

    const projectDir = makeTempDir("koto-acp-skill-proj-");
    const askMattDir = join(projectDir, ".agents", "skills", "ask-matt");
    mkdirSync(askMattDir, { recursive: true });
    const skillFile = join(askMattDir, "SKILL.md");
    writeFileSync(
      skillFile,
      [
        "---",
        "name: ask-matt",
        "description: Ask Matt workflow",
        "disable-model-invocation: true",
        "---",
        "# Ask Matt",
      ].join("\n"),
      "utf8",
    );

    const skillDiscovery = new HarnessSkillDiscoveryService({
      getHomeDir: () => makeTempDir("koto-acp-skill-home-"),
    });
    const acp = new AcpHarnessAdapter({
      harnessId: "antigravity",
      command: process.execPath,
      args: [FAKE_ACP_SERVER],
      listSkills: async (cwd) =>
        (await skillDiscovery.listSkills({ harnessId: "antigravity", cwd })).skills,
    });
    try {
      const handle = await acp.createSession({
        sessionId: "sess-agy-skill-1",
        cwd: projectDir,
        runtimeMode: "approval-required",
        interactionMode: "default",
      });
      let streamed = "";
      await acp.prompt(
        {
          sessionId: "sess-agy-skill-1",
          harnessSessionId: handle.harnessSessionId,
          prompt: "$ask-matt 这些呢",
          runtimeMode: "approval-required",
          interactionMode: "default",
        },
        {
          onTextDelta: (d) => {
            streamed += d;
          },
          onThinkingDelta: () => {},
          onToolCall: () => {},
          onToolCallUpdate: () => {},
        },
      );
      expect(streamed).toContain("/ask-matt 这些呢");
      expect(streamed).toContain(skillFile);
      expect(streamed).toContain("user-invocation-only");
    } finally {
      await acp.dispose();
    }
  });

  it("translateCursorSkillPrompt and CursorHarnessAdapter rewrite $skill to /skill and inline SKILL.md body for userInvocationOnly skills", async () => {
    const homeDir = makeTempDir("koto-cursor-disp-home-");
    const projectDir = makeTempDir("koto-cursor-disp-proj-");

    // Regular project skill
    const reviewDir = join(projectDir, ".cursor", "skills", "review");
    mkdirSync(reviewDir, { recursive: true });
    const reviewFile = join(reviewDir, "SKILL.md");
    writeFileSync(
      reviewFile,
      ["---", "name: review", "description: Code review", "---", "Review instructions."].join("\n"),
      "utf8",
    );

    // userInvocationOnly skill (disable-model-invocation: true)
    const deployDir = join(homeDir, ".cursor", "skills", "deploy-prod");
    mkdirSync(deployDir, { recursive: true });
    const deployFile = join(deployDir, "SKILL.md");
    writeFileSync(
      deployFile,
      [
        "---",
        "name: deploy-prod",
        "description: Production deployment",
        "disable-model-invocation: true",
        "---",
        "# Deploy Steps",
        "1. Run smoke checks",
        "2. Tag release",
      ].join("\n"),
      "utf8",
    );

    // Direct function check
    const direct = translateCursorSkillPrompt("请用，$review 和 $deploy-prod 检查 $PATH $5", [
      {
        name: "review",
        description: "Code review",
        scope: "project",
        path: reviewFile,
        userInvocationOnly: false,
      },
      {
        name: "deploy-prod",
        description: "Production deployment",
        scope: "user",
        path: deployFile,
        userInvocationOnly: true,
      },
    ]);
    expect(direct).toContain("请用，/review 和 /deploy-prod 检查 $PATH $5");
    expect(direct).toContain('<skill name="deploy-prod">');
    expect(direct).toContain("# Deploy Steps\n1. Run smoke checks\n2. Tag release");
    expect(direct).not.toContain("disable-model-invocation");
    expect(direct).not.toContain('<skill name="review">');

    // Adapter E2E dispatch with skill discovery
    const skillDiscovery = new HarnessSkillDiscoveryService({
      getHomeDir: () => homeDir,
      getEnv: () => ({}),
    });
    const fakeSdk = createFakeCursorSdk();
    const adapter = new CursorHarnessAdapter({
      authPath: join(homeDir, "cursor-auth.json"),
      store: fakeSdk.store,
      workerClient: fakeSdk.workerClient,
      listSkills: async (cwd) =>
        (await skillDiscovery.listSkills({ harnessId: "cursor", cwd })).skills,
    });

    try {
      const handle = await adapter.createSession({
        sessionId: "sess-cursor-skill-1",
        cwd: projectDir,
        runtimeMode: "auto",
        interactionMode: "default",
      });

      await adapter.prompt(
        {
          sessionId: "sess-cursor-skill-1",
          harnessSessionId: handle.harnessSessionId,
          prompt: "$review and $deploy-prod check $PATH",
          runtimeMode: "auto",
          interactionMode: "default",
        },
        {
          onTextDelta: () => {},
          onThinkingDelta: () => {},
          onToolCall: () => {},
          onToolCallUpdate: () => {},
        },
      );

      const sent = fakeSdk.sendCalls[0]?.message;
      const sentText = typeof sent === "string" ? sent : sent?.text;
      expect(sentText).toContain("/review and /deploy-prod check $PATH");
      expect(sentText).toContain('<skill name="deploy-prod">');
      expect(sentText).toContain("1. Run smoke checks");
      expect(sentText).not.toContain('<skill name="review">');
    } finally {
      await adapter.dispose();
    }
  });
});
