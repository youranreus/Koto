import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isKotoTransportError } from "@koto/transport";
import { afterEach, describe, expect, it } from "vitest";
import { ProjectFileManager } from "./project-files.ts";

// Valid 1x1 transparent PNG
const TINY_PNG_BYTES = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

describe("ProjectFileManager", () => {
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

  it("indexes git repos honoring .gitignore and excluding .git internals, with fuzzy relevance ranking and truncation", async () => {
    const repoDir = makeTempDir("koto-ws-git-");
    execFileSync("git", ["init", "-q"], { cwd: repoDir });
    writeFileSync(join(repoDir, ".gitignore"), "ignored.log\nbuild/\n", "utf8");
    mkdirSync(join(repoDir, "src/components"), { recursive: true });
    mkdirSync(join(repoDir, "assets"), { recursive: true });
    mkdirSync(join(repoDir, "build"), { recursive: true });

    writeFileSync(join(repoDir, "README.md"), "# Hello\n", "utf8");
    writeFileSync(join(repoDir, "src/auth.ts"), "export const auth = 1;\n", "utf8");
    writeFileSync(join(repoDir, "src/components/AuthButton.tsx"), "export {};\n", "utf8");
    writeFileSync(join(repoDir, "src/components/oauth_helper.ts"), "export {};\n", "utf8");
    writeFileSync(join(repoDir, "assets/logo.png"), TINY_PNG_BYTES);
    writeFileSync(join(repoDir, "ignored.log"), "secret log\n", "utf8");
    writeFileSync(join(repoDir, "build/bundle.js"), "console.log(1)\n", "utf8");

    execFileSync("git", ["add", ".gitignore", "README.md", "src/auth.ts"], { cwd: repoDir });

    const manager = new ProjectFileManager({ getEnv: () => process.env });

    // Empty query returns all non-ignored tracked + untracked files, excluding .git/ and ignored files
    const allResult = await manager.searchFiles({ cwd: repoDir, query: "" });
    const allPaths = allResult.files.map((f) => f.relativePath);
    expect(allPaths).toContain("README.md");
    expect(allPaths).toContain("src/auth.ts");
    expect(allPaths).toContain("src/components/AuthButton.tsx");
    expect(allPaths).toContain("assets/logo.png");
    expect(allPaths).not.toContain("ignored.log");
    expect(allPaths).not.toContain("build/bundle.js");
    expect(allPaths.some((p) => p.startsWith(".git/"))).toBe(false);

    // Check image entry metadata
    const logoEntry = allResult.files.find((f) => f.relativePath === "assets/logo.png");
    expect(logoEntry).toEqual({
      relativePath: "assets/logo.png",
      basename: "logo.png",
      directory: "assets",
      isImage: true,
      fileExtension: "png",
    });

    // Fuzzy relevance ranking: exact basename > prefix basename > substring basename
    const authResult = await manager.searchFiles({ cwd: repoDir, query: "auth" });
    expect(authResult.files.map((f) => f.relativePath)).toEqual([
      "src/auth.ts",
      "src/components/AuthButton.tsx",
      "src/components/oauth_helper.ts",
    ]);
    expect(authResult.truncated).toBe(false);

    // Limit & truncated flag
    const limited = await manager.searchFiles({ cwd: repoDir, query: "auth", limit: 2 });
    expect(limited.files).toHaveLength(2);
    expect(limited.truncated).toBe(true);
  });

  it("falls back to recursive directory traversal in non-Git directories with default ignores and hard cap", async () => {
    const dir = makeTempDir("koto-ws-nongit-");
    mkdirSync(join(dir, "src"), { recursive: true });
    mkdirSync(join(dir, "node_modules/pkg"), { recursive: true });
    mkdirSync(join(dir, "dist"), { recursive: true });

    writeFileSync(join(dir, "src/index.ts"), "export {};\n", "utf8");
    writeFileSync(join(dir, "src/diagram.webp"), Buffer.from("RIFF", "utf8"));
    writeFileSync(join(dir, "node_modules/pkg/index.js"), "module.exports = {};\n", "utf8");
    writeFileSync(join(dir, "dist/app.js"), "console.log(1);\n", "utf8");

    const manager = new ProjectFileManager({ getEnv: () => process.env });
    const res = await manager.searchFiles({ cwd: dir, query: "" });
    const paths = res.files.map((f) => f.relativePath);
    expect(paths).toEqual(["src/diagram.webp", "src/index.ts"]);

    const webp = res.files.find((f) => f.relativePath === "src/diagram.webp");
    expect(webp?.isImage).toBe(true);
    expect(webp?.fileExtension).toBe("webp");

    // Hard entry cap prevents hanging on huge directories
    const cappedManager = new ProjectFileManager({
      getEnv: () => process.env,
      maxIndexedFiles: 1,
    });
    const capped = await cappedManager.searchFiles({ cwd: dir, query: "" });
    expect(capped.files).toHaveLength(1);
  });

  it("includes matching workspace directories when includeDirectories is true while keeping default file-only behavior", async () => {
    const repoDir = makeTempDir("koto-ws-dirs-");
    execFileSync("git", ["init", "-q"], { cwd: repoDir });
    writeFileSync(join(repoDir, ".gitignore"), "build/\n", "utf8");
    mkdirSync(join(repoDir, "src/components"), { recursive: true });
    mkdirSync(join(repoDir, "build/assets"), { recursive: true });
    writeFileSync(join(repoDir, "src/components/Button.tsx"), "export {};\n", "utf8");
    writeFileSync(join(repoDir, "build/assets/out.js"), "console.log(1);\n", "utf8");

    const manager = new ProjectFileManager({ getEnv: () => process.env });

    const defaultRes = await manager.searchFiles({ cwd: repoDir, query: "components" });
    expect(defaultRes.files.some((f) => f.isDirectory)).toBe(false);

    const dirRes = await manager.searchFiles({
      cwd: repoDir,
      query: "components",
      includeDirectories: true,
    });
    expect(dirRes.files).toContainEqual({
      relativePath: "src/components",
      basename: "components",
      directory: "src",
      isImage: false,
      isDirectory: true,
    });
    expect(dirRes.files.some((f) => f.relativePath.startsWith("build"))).toBe(false);
  });

  it("reads valid image thumbnails and strictly rejects traversal, symlink escapes, non-images, and oversized files", async () => {
    const projectDir = makeTempDir("koto-thumb-proj-");
    const outsideDir = makeTempDir("koto-thumb-outside-");

    mkdirSync(join(projectDir, "images"), { recursive: true });
    writeFileSync(join(projectDir, "images/tiny.png"), TINY_PNG_BYTES);
    writeFileSync(join(projectDir, "images/code.ts"), "export const x = 1;\n", "utf8");
    writeFileSync(join(projectDir, "images/huge.png"), Buffer.alloc(4096, 0x41));

    const outsidePng = join(outsideDir, "secret.png");
    writeFileSync(outsidePng, TINY_PNG_BYTES);
    symlinkSync(outsidePng, join(projectDir, "images/escape.png"));

    const manager = new ProjectFileManager({
      getEnv: () => process.env,
      maxThumbnailRawBytes: 1024,
    });

    // 1. Valid image read
    const thumb = await manager.readImageThumbnail({
      cwd: projectDir,
      relativePath: "images/tiny.png",
      maxDimension: 64,
    });
    expect(thumb.cwd).toBe(projectDir);
    expect(thumb.relativePath).toBe("images/tiny.png");
    expect(thumb.mimeType).toBe("image/png");
    expect(thumb.byteSize).toBe(TINY_PNG_BYTES.byteLength);
    expect(Buffer.from(thumb.base64Data, "base64").equals(TINY_PNG_BYTES)).toBe(true);

    // 2. Path traversal rejected
    await expect(
      manager.readImageThumbnail({ cwd: projectDir, relativePath: "../secret.png" }),
    ).rejects.toSatisfy(
      (err: unknown) => isKotoTransportError(err) && err.kotoError.code === "forbidden",
    );

    // 3. Symlink escape rejected
    await expect(
      manager.readImageThumbnail({ cwd: projectDir, relativePath: "images/escape.png" }),
    ).rejects.toSatisfy(
      (err: unknown) => isKotoTransportError(err) && err.kotoError.code === "forbidden",
    );

    // 4. Non-image extension rejected
    await expect(
      manager.readImageThumbnail({ cwd: projectDir, relativePath: "images/code.ts" }),
    ).rejects.toSatisfy(
      (err: unknown) => isKotoTransportError(err) && err.kotoError.code === "invalid_request",
    );

    // 5. Oversized image rejected
    await expect(
      manager.readImageThumbnail({ cwd: projectDir, relativePath: "images/huge.png" }),
    ).rejects.toSatisfy(
      (err: unknown) => isKotoTransportError(err) && err.kotoError.code === "invalid_request",
    );
  });
});
