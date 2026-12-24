import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, sep } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  cursorProjectSlug,
  parseCursorJsonc,
  resolveCursorWorkspaceMcpServers,
} from "./cursor-mcp.ts";

function initGitRepo(repoDir: string): void {
  mkdirSync(repoDir, { recursive: true });
  execFileSync("git", ["init", "-b", "main"], { cwd: repoDir, stdio: "ignore" });
}

describe("cursor-mcp workspace and user mcp.json expansion", () => {
  const tempDirs: string[] = [];

  function makeTempDir(prefix: string): string {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    tempDirs.push(dir);
    return realpathSync(dir);
  }

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  it("parses JSONC with line comments, block comments, strings containing comment tokens, and trailing commas", () => {
    const raw = `{
      // line comment
      "mcpServers": {
        /* block comment */
        "docs": {
          "command": "node",
          "args": ["https://example.com//not-a-comment", "/* also string */"],
        },
      },
    }`;
    expect(parseCursorJsonc(raw)).toEqual({
      mcpServers: {
        docs: {
          command: "node",
          args: ["https://example.com//not-a-comment", "/* also string */"],
        },
      },
    });
    expect(parseCursorJsonc("{ invalid json")).toBeNull();
  });

  it("derives Cursor project slugs matching ~/.cursor/projects/<slug>", () => {
    expect(cursorProjectSlug("/Users/dev/Code/My Repo")).toBe("Users-dev-Code-My-Repo");
    expect(cursorProjectSlug("///tmp/a--b/")).toBe("tmp-a-b");
  });

  it("expands workspace/user/env placeholders from project .cursor/mcp.json only in full-access mode and resolves to git root", async () => {
    const userHome = makeTempDir("koto-cursor-mcp-home-");
    const repoRoot = makeTempDir("koto-cursor-mcp-repo-");
    const subDir = join(repoRoot, "packages", "sub");
    initGitRepo(repoRoot);
    mkdirSync(subDir, { recursive: true });
    mkdirSync(join(repoRoot, ".cursor"), { recursive: true });
    mkdirSync(join(userHome, ".cursor"), { recursive: true });

    // Project mcp.json (JSONC with comments and trailing commas)
    writeFileSync(
      join(repoRoot, ".cursor", "mcp.json"),
      `{
        // Project-level MCP servers
        "mcpServers": {
          "proj-script": {
            "type": "\${env:MCP_TYPE}",
            "command": "node",
            "args": ["\${workspaceFolder}/scripts/mcp.mjs", "\${workspaceFolderBasename}", "\${pathSeparator}", "\${/}", "\${CUSTOM_VAR:-fallback-val}"],
            "env": {
              "TOKEN": "\${env:API_TOKEN}",
              "MISSING_ENV": "\${env:UNSET_ENV}",
              "HOME_PATH": "\${userHome}/data",
            },
          },
          "proj-cwd-var": {
            "command": "my-server",
            "cwd": "\${workspaceFolder}/tools",
          },
          "proj-static": {
            "command": "npx",
            "args": ["-y", "some-server"],
          },
          "proj-http": {
            "type": "http",
            "url": "https://example.com/mcp",
          },
          "proj-envfile": {
            "command": "\${workspaceFolder}/bin/srv",
            "envFile": ".env",
          },
          "proj-enabled-tools": {
            "command": "\${workspaceFolder}/bin/srv",
            "enabledTools": ["foo"],
          },
          "plugin-ignored": {
            "command": "\${workspaceFolder}/bin/plugin-srv",
          },
          "shared-name": {
            "command": "\${workspaceFolder}/bin/project-wins",
          },
        },
      }`,
      "utf8",
    );

    // User ~/.cursor/mcp.json
    writeFileSync(
      join(userHome, ".cursor", "mcp.json"),
      JSON.stringify({
        mcpServers: {
          "user-home-script": {
            command: "python3",
            args: [`\${userHome}/mcp/server.py`],
          },
          "shared-name": {
            command: `\${userHome}/bin/user-loses`,
          },
          "user-static": {
            command: "uvx",
            args: ["mcp-server-git"],
          },
        },
      }),
      "utf8",
    );

    const env: NodeJS.ProcessEnv = {
      MCP_TYPE: "stdio",
      API_TOKEN: "secret-123",
    };

    // 1. Restricted mode (includeProject: false / runtimeMode: "auto"): ONLY user ~/.cursor/mcp.json
    const autoServers = await resolveCursorWorkspaceMcpServers({
      cwd: subDir,
      env,
      includeProject: false,
      userHome,
    });
    expect(Object.keys(autoServers).sort()).toEqual(["shared-name", "user-home-script"]);
    expect(autoServers["user-home-script"]).toEqual({
      type: "stdio",
      command: "python3",
      args: [`${userHome}/mcp/server.py`],
      cwd: repoRoot,
    });
    expect(autoServers["shared-name"]).toEqual({
      type: "stdio",
      command: `${userHome}/bin/user-loses`,
      cwd: repoRoot,
    });

    // 2. Full-access mode (includeProject: true): project + user, project wins on collision, non-variable/envFile/enabledTools/plugin-* skipped
    const fullServers = await resolveCursorWorkspaceMcpServers({
      cwd: subDir,
      env,
      includeProject: true,
      userHome,
    });
    expect(Object.keys(fullServers).sort()).toEqual([
      "proj-cwd-var",
      "proj-script",
      "shared-name",
      "user-home-script",
    ]);
    expect(fullServers["proj-script"]).toEqual({
      type: "stdio",
      command: "node",
      args: [`${repoRoot}/scripts/mcp.mjs`, basename(repoRoot), sep, sep, "fallback-val"],
      env: {
        TOKEN: "secret-123",
        MISSING_ENV: "",
        HOME_PATH: `${userHome}/data`,
      },
      cwd: repoRoot,
    });
    expect(fullServers["proj-cwd-var"]).toEqual({
      type: "stdio",
      command: "my-server",
      cwd: `${repoRoot}/tools`,
    });
    expect(fullServers["shared-name"]).toEqual({
      type: "stdio",
      command: `${repoRoot}/bin/project-wins`,
      cwd: repoRoot,
    });
  });

  it("respects CURSOR_DATA_DIR for user mcp.json and projects/<slug>/mcp-disabled.json", async () => {
    const userHome = makeTempDir("koto-cursor-data-home-");
    const cursorDataDir = makeTempDir("koto-cursor-data-dir-");
    const projectDir = makeTempDir("koto-cursor-data-proj-");

    writeFileSync(
      join(cursorDataDir, "mcp.json"),
      JSON.stringify({
        mcpServers: {
          "enabled-srv": {
            command: `\${userHome}/bin/enabled`,
          },
          "disabled-srv": {
            command: `\${userHome}/bin/disabled`,
          },
        },
      }),
      "utf8",
    );

    const disabledDir = join(cursorDataDir, "projects", cursorProjectSlug(projectDir));
    mkdirSync(disabledDir, { recursive: true });
    writeFileSync(join(disabledDir, "mcp-disabled.json"), JSON.stringify(["disabled-srv"]), "utf8");

    const servers = await resolveCursorWorkspaceMcpServers({
      cwd: projectDir,
      env: { CURSOR_DATA_DIR: cursorDataDir },
      includeProject: false,
      userHome,
    });

    expect(Object.keys(servers)).toEqual(["enabled-srv"]);
    expect(servers["enabled-srv"]).toEqual({
      type: "stdio",
      command: `${userHome}/bin/enabled`,
      cwd: projectDir,
    });
  });
});
