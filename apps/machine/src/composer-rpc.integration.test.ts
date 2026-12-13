import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  harnessSkillsListResultSchema,
  type ProjectRegisterResult,
  projectFilesSearchResultSchema,
  projectImageThumbnailResultSchema,
  sessionCreateResultSchema,
  sessionPromptResultSchema,
} from "@koto/protocol";
import {
  isKotoTransportError,
  LocalLoopbackAdapter,
  type StreamMux,
  type TransportConnection,
} from "@koto/transport";
import { afterEach, describe, expect, it } from "vitest";
import { MachineDaemon } from "./daemon.ts";
import { createFakeClaudeSdk } from "./harness/fake-claude-sdk.ts";

const currentDir = dirname(fileURLToPath(import.meta.url));
const FAKE_CODEX_SERVER = resolve(currentDir, "harness/fake-codex-server.mjs");

const TINY_PNG_BYTES = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

describe("MachineDaemon composer mentions & skill RPCs (Issue #69)", () => {
  const cleanups: Array<() => unknown> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) {
        await fn();
      }
    }
  });

  async function connectClient(
    url: string,
    token: string,
  ): Promise<{ conn: TransportConnection; mux: StreamMux }> {
    const adapter = new LocalLoopbackAdapter({ url, token });
    const conn = await adapter.connect();
    const mux = conn.createStreamMux();
    return { conn, mux };
  }

  it("dispatches harness.skills.list, project.files.search, project.image.thumbnail, and Claude $skill-name translation end-to-end", async () => {
    const tmpRoot = mkdtempSync(join(tmpdir(), "koto-composer-rpc-"));
    const baseDir = join(tmpRoot, "koto-home");
    const homeDir = join(tmpRoot, "user-home");
    const repoDir = join(tmpRoot, "repo");
    cleanups.push(() => rmSync(tmpRoot, { recursive: true, force: true }));

    mkdirSync(repoDir, { recursive: true });
    execFileSync("git", ["init", "-q"], { cwd: repoDir });
    writeFileSync(join(repoDir, ".gitignore"), "secret.log\n", "utf8");
    mkdirSync(join(repoDir, "src"), { recursive: true });
    mkdirSync(join(repoDir, "assets"), { recursive: true });
    writeFileSync(join(repoDir, "src/auth.ts"), "export const ok = true;\n", "utf8");
    writeFileSync(join(repoDir, "assets/icon.png"), TINY_PNG_BYTES);
    writeFileSync(join(repoDir, "secret.log"), "ignored\n", "utf8");

    // Claude project skill
    const claudeSkillDir = join(repoDir, ".claude", "skills", "review");
    mkdirSync(claudeSkillDir, { recursive: true });
    writeFileSync(
      join(claudeSkillDir, "SKILL.md"),
      ["---", "name: review", "description: Review: PR changes", "---"].join("\n"),
      "utf8",
    );

    // ACP / Antigravity user skill
    const acpUserSkillDir = join(homeDir, ".agents", "skills", "tdd");
    mkdirSync(acpUserSkillDir, { recursive: true });
    writeFileSync(
      join(acpUserSkillDir, "SKILL.md"),
      ["---", "name: tdd", "description: Test driven dev", "---"].join("\n"),
      "utf8",
    );

    const fakeClaude = createFakeClaudeSdk();
    const daemon = new MachineDaemon({
      baseDir,
      autoConnectHub: false,
      codexOptions: {
        command: process.execPath,
        args: [FAKE_CODEX_SERVER],
      },
      claudeOptions: {
        queryFn: fakeClaude.queryFn,
      },
      skillDiscoveryOptions: {
        getHomeDir: () => homeDir,
        claudeManagedDirs: [],
      },
    });
    cleanups.push(() => daemon.shutdown({ reason: "test_cleanup" }));
    await daemon.start();

    const discovery = daemon.getDiscoveryInfo();
    if (discovery === null) {
      throw new Error("Expected daemon discovery info");
    }
    const { conn, mux } = await connectClient(discovery.wsUrl, discovery.loopbackToken);
    cleanups.push(() => conn.close());

    // 1. harness.skills.list for claude & acp
    const claudeSkillsRaw = await mux.request("harness.skills.list", {
      harnessId: "claude",
      cwd: repoDir,
    });
    const claudeSkills = harnessSkillsListResultSchema.parse(claudeSkillsRaw);
    expect(claudeSkills.skills.map((s) => s.name)).toEqual(["review"]);
    expect(claudeSkills.skills[0]?.scope).toBe("project");

    const acpSkillsRaw = await mux.request("harness.skills.list", {
      harnessId: "acp",
      cwd: repoDir,
    });
    const acpSkills = harnessSkillsListResultSchema.parse(acpSkillsRaw);
    expect(acpSkills.skills.map((s) => s.name)).toEqual(["tdd"]);
    expect(acpSkills.skills[0]?.scope).toBe("user");

    // Invalid harnessId rejected
    await expect(
      mux.request("harness.skills.list", { harnessId: "invalid", cwd: repoDir }),
    ).rejects.toSatisfy(
      (err: unknown) => isKotoTransportError(err) && err.kotoError.code === "invalid_request",
    );

    // 2. project.files.search
    const searchRaw = await mux.request("project.files.search", {
      cwd: repoDir,
      query: "auth",
      limit: 10,
    });
    const search = projectFilesSearchResultSchema.parse(searchRaw);
    expect(search.files.map((f) => f.relativePath)).toEqual(["src/auth.ts"]);
    expect(search.truncated).toBe(false);

    // 3. project.image.thumbnail
    const thumbRaw = await mux.request("project.image.thumbnail", {
      cwd: repoDir,
      relativePath: "assets/icon.png",
      maxDimension: 64,
    });
    const thumb = projectImageThumbnailResultSchema.parse(thumbRaw);
    expect(thumb.mimeType).toBe("image/png");
    expect(thumb.byteSize).toBe(TINY_PNG_BYTES.byteLength);

    // Path traversal rejected
    await expect(
      mux.request("project.image.thumbnail", {
        cwd: repoDir,
        relativePath: "../escape.png",
      }),
    ).rejects.toSatisfy(
      (err: unknown) => isKotoTransportError(err) && err.kotoError.code === "forbidden",
    );

    // Non-image rejected
    await expect(
      mux.request("project.image.thumbnail", {
        cwd: repoDir,
        relativePath: "src/auth.ts",
      }),
    ).rejects.toSatisfy(
      (err: unknown) => isKotoTransportError(err) && err.kotoError.code === "invalid_request",
    );

    // 4. session.prompt through Claude adapter translates $review -> /review while keeping $PATH
    const regResult = (await mux.request("project.register", {
      rootPath: repoDir,
      name: "ComposerRepo",
    })) as ProjectRegisterResult;

    const createResult = sessionCreateResultSchema.parse(
      await mux.request(
        "session.create",
        {
          projectId: regResult.project.projectId,
          harnessId: "claude",
        },
        { clientActionId: "act-create-claude-1" },
      ),
    );

    const promptResult = sessionPromptResultSchema.parse(
      await mux.request(
        "session.prompt",
        {
          sessionId: createResult.session.sessionId,
          prompt: "$review check $PATH in [auth.ts](src/auth.ts)",
        },
        { clientActionId: "act-prompt-claude-1" },
      ),
    );
    expect(promptResult.turn.turnId).toBeTruthy();

    // Wait briefly for the fake Claude SDK turn to receive the prompt
    const deadline = Date.now() + 5_000;
    while (fakeClaude.receivedPrompts.length === 0 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(fakeClaude.receivedPrompts[0]).toBe("/review check $PATH in [auth.ts](src/auth.ts)");
  });
});
