import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isKotoTransportError } from "@koto/transport";
import { afterEach, describe, expect, it } from "vitest";
import { ProjectReadManager } from "./project-reader.ts";
import { MachineStore } from "./store.ts";

describe("ProjectReadManager controlled online deep-read RPCs", () => {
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

  it("reads bounded file snippets and enforces strict path traversal and symlink escape protection", () => {
    const baseDir = makeTempDir("koto-reader-db-");
    const projectDir = makeTempDir("koto-reader-proj-");
    const outsideDir = makeTempDir("koto-reader-outside-");

    mkdirSync(join(projectDir, "src"), { recursive: true });
    writeFileSync(
      join(projectDir, "src/example.ts"),
      "line 1\nline 2\nline 3 中文\nline 4\nline 5\n",
      "utf8",
    );
    writeFileSync(join(projectDir, "src/binary.bin"), Buffer.from([0x89, 0x50, 0x4e, 0x00, 0x0d]));

    const secretOutside = join(outsideDir, "secret.txt");
    writeFileSync(secretOutside, "TOP SECRET", "utf8");
    symlinkSync(secretOutside, join(projectDir, "src/escape-file.txt"));
    symlinkSync(outsideDir, join(projectDir, "src/escape-dir"));

    const store = new MachineStore({
      dbPath: join(baseDir, "machine.db"),
      machineId: "machine-read-1",
    });

    try {
      const { project } = store.registerProject({ rootPath: projectDir, name: "TestProj" });
      const reader = new ProjectReadManager({ store, getEnv: () => process.env });

      // 1. Valid bounded line slice
      const snippet = reader.readProjectFile({
        projectId: project.projectId,
        path: "src/example.ts",
        startLine: 2,
        endLine: 4,
      });
      expect(snippet.path).toBe("src/example.ts");
      expect(snippet.startLine).toBe(2);
      expect(snippet.endLine).toBe(4);
      expect(snippet.content).toBe("line 2\nline 3 中文\nline 4");
      expect(snippet.truncated).toBe(false);
      expect(snippet.encoding).toBe("utf-8");

      // 2. Byte truncation without corrupting UTF-8
      const truncated = reader.readProjectFile({
        projectId: project.projectId,
        path: "src/example.ts",
        startLine: 1,
        endLine: 5,
        maxBytes: 18,
      });
      expect(truncated.truncated).toBe(true);
      expect(truncated.lastLinePartial).toBe(true);
      expect(truncated.byteLength).toBeLessThanOrEqual(18);
      expect(truncated.content).not.toContain("\uFFFD");

      // 3. Binary file rejected
      try {
        reader.readProjectFile({ projectId: project.projectId, path: "src/binary.bin" });
        expect.unreachable("Should reject binary file");
      } catch (err) {
        expect(isKotoTransportError(err)).toBe(true);
        if (isKotoTransportError(err)) {
          expect(err.kotoError.code).toBe("invalid_request");
        }
      }

      // 4. Relative path traversal rejected
      for (const badPath of ["../secret.txt", "src/../../outside.txt"]) {
        try {
          reader.readProjectFile({ projectId: project.projectId, path: badPath });
          expect.unreachable(`Should reject traversal path ${badPath}`);
        } catch (err) {
          expect(isKotoTransportError(err)).toBe(true);
          if (isKotoTransportError(err)) {
            expect(err.kotoError.code).toBe("forbidden");
          }
        }
      }

      // 5. Absolute path rejected
      try {
        reader.readProjectFile({ projectId: project.projectId, path: secretOutside });
        expect.unreachable("Should reject absolute path");
      } catch (err) {
        expect(isKotoTransportError(err)).toBe(true);
        if (isKotoTransportError(err)) {
          expect(err.kotoError.code).toBe("invalid_request");
        }
      }

      // 6. File symlink escaping project root rejected
      try {
        reader.readProjectFile({ projectId: project.projectId, path: "src/escape-file.txt" });
        expect.unreachable("Should reject file symlink escape");
      } catch (err) {
        expect(isKotoTransportError(err)).toBe(true);
        if (isKotoTransportError(err)) {
          expect(err.kotoError.code).toBe("forbidden");
        }
      }

      // 7. Directory symlink escaping project root rejected
      try {
        reader.readProjectFile({
          projectId: project.projectId,
          path: "src/escape-dir/secret.txt",
        });
        expect.unreachable("Should reject directory symlink escape");
      } catch (err) {
        expect(isKotoTransportError(err)).toBe(true);
        if (isKotoTransportError(err)) {
          expect(err.kotoError.code).toBe("forbidden");
        }
      }
    } finally {
      store.close();
    }
  });

  it("distinguishes an unreadable file from a missing file", () => {
    const baseDir = makeTempDir("koto-reader-permission-db-");
    const projectDir = makeTempDir("koto-reader-permission-proj-");
    const protectedPath = join(projectDir, "protected.txt");
    writeFileSync(protectedPath, "private contents");
    writeFileSync(join(projectDir, " spaced.txt "), "exact filename");
    writeFileSync(join(projectDir, "spaced.txt"), "different filename");
    const store = new MachineStore({
      dbPath: join(baseDir, "machine.db"),
      machineId: "machine-read-permission",
    });
    try {
      const { project } = store.registerProject({ rootPath: projectDir, name: "Permissions" });
      const reader = new ProjectReadManager({ store, getEnv: () => process.env });
      const read = (path: string) => reader.readProjectFile({ projectId: project.projectId, path });
      expect(read(" spaced.txt ").content).toBe("exact filename");
      expect(() => read("missing.txt")).toThrow(expect.objectContaining({ code: "not_found" }));
      if (process.platform !== "win32" && process.getuid?.() !== 0) {
        chmodSync(protectedPath, 0o000);
        expect(() => read("protected.txt")).toThrow(expect.objectContaining({ code: "forbidden" }));
      }
    } finally {
      store.close();
    }
  });

  it("allows valid in-root filenames starting with '..' like '..config' while still blocking parent traversal", () => {
    const baseDir = makeTempDir("koto-reader-dotdot-db-");
    const projectDir = makeTempDir("koto-reader-dotdot-proj-");

    mkdirSync(join(projectDir, "src"), { recursive: true });
    writeFileSync(join(projectDir, "..config"), "root_double_dot=true\n", "utf8");
    writeFileSync(join(projectDir, "src/..config"), "nested_double_dot=true\n", "utf8");

    const store = new MachineStore({
      dbPath: join(baseDir, "machine.db"),
      machineId: "machine-read-dotdot",
    });

    try {
      const { project } = store.registerProject({ rootPath: projectDir, name: "DotDotProj" });
      const reader = new ProjectReadManager({ store, getEnv: () => process.env });

      const rootDotDot = reader.readProjectFile({
        projectId: project.projectId,
        path: "..config",
      });
      expect(rootDotDot.path).toBe("..config");
      expect(rootDotDot.content).toContain("root_double_dot=true");
      expect(rootDotDot.truncated).toBe(false);

      const nestedDotDot = reader.readProjectFile({
        projectId: project.projectId,
        path: "src/..config",
      });
      expect(nestedDotDot.path).toBe("src/..config");
      expect(nestedDotDot.content).toContain("nested_double_dot=true");

      // Bare ".." and "../..config" MUST still be rejected as parent traversal
      for (const badPath of ["..", "../..config"]) {
        try {
          reader.readProjectFile({ projectId: project.projectId, path: badPath });
          expect.unreachable(`Should reject traversal path ${badPath}`);
        } catch (err) {
          expect(isKotoTransportError(err)).toBe(true);
          if (isKotoTransportError(err)) {
            expect(err.kotoError.code).toBe("forbidden");
          }
        }
      }
    } finally {
      store.close();
    }
  });

  it("reports truncated=true when endLine is omitted on a file with more than 400 lines", () => {
    const baseDir = makeTempDir("koto-reader-long-db-");
    const projectDir = makeTempDir("koto-reader-long-proj-");

    const lines = Array.from({ length: 450 }, (_, idx) => `line-${idx + 1}`);
    writeFileSync(join(projectDir, "long.txt"), lines.join("\n"), "utf8");

    const store = new MachineStore({
      dbPath: join(baseDir, "machine.db"),
      machineId: "machine-read-long",
    });

    try {
      const { project } = store.registerProject({ rootPath: projectDir, name: "LongFileProj" });
      const reader = new ProjectReadManager({ store, getEnv: () => process.env });

      // Omitted endLine on 450-line file caps at 400 lines -> truncated MUST be true
      const firstPage = reader.readProjectFile({
        projectId: project.projectId,
        path: "long.txt",
      });
      expect(firstPage.startLine).toBe(1);
      expect(firstPage.endLine).toBe(400);
      expect(firstPage.totalLines).toBe(450);
      expect(firstPage.truncated).toBe(true);
      expect(firstPage.lastLinePartial).toBe(false);

      // Starting at line 51 with omitted endLine reaches line 450 (exact 400 lines, hits EOF) -> truncated MUST be false
      const tailPage = reader.readProjectFile({
        projectId: project.projectId,
        path: "long.txt",
        startLine: 51,
      });
      expect(tailPage.startLine).toBe(51);
      expect(tailPage.endLine).toBe(450);
      expect(tailPage.totalLines).toBe(450);
      expect(tailPage.truncated).toBe(false);
    } finally {
      store.close();
    }
  });

  it("reports live git status for git repositories and clean non-git fallback", async () => {
    const baseDir = makeTempDir("koto-gitstatus-db-");
    const repoDir = makeTempDir("koto-gitstatus-repo-");
    const plainDir = makeTempDir("koto-gitstatus-plain-");

    execFileSync("git", ["init", "-b", "main"], { cwd: repoDir });
    execFileSync("git", ["config", "user.email", "dev@example.com"], { cwd: repoDir });
    execFileSync("git", ["config", "user.name", "Dev"], { cwd: repoDir });
    writeFileSync(join(repoDir, "tracked.txt"), "initial\n", "utf8");
    execFileSync("git", ["add", "tracked.txt"], { cwd: repoDir });
    execFileSync("git", ["commit", "-m", "initial"], { cwd: repoDir });

    const store = new MachineStore({
      dbPath: join(baseDir, "machine.db"),
      machineId: "machine-git-1",
    });

    try {
      const { project: gitProject } = store.registerProject({ rootPath: repoDir, name: "GitRepo" });
      const { project: plainProject } = store.registerProject({
        rootPath: plainDir,
        name: "PlainDir",
      });
      const reader = new ProjectReadManager({ store, getEnv: () => process.env });

      const clean = await reader.getProjectGitStatus({ projectId: gitProject.projectId });
      expect(clean.isGitRepository).toBe(true);
      expect(clean.branch).toBe("main");
      expect(clean.dirty).toBe(false);
      expect(clean.entries).toHaveLength(0);

      // Modify tracked (unstaged), add staged file, add untracked file
      writeFileSync(join(repoDir, "tracked.txt"), "modified\n", "utf8");
      writeFileSync(join(repoDir, "staged.txt"), "staged\n", "utf8");
      execFileSync("git", ["add", "staged.txt"], { cwd: repoDir });
      writeFileSync(join(repoDir, "untracked.txt"), "untracked\n", "utf8");

      const dirty = await reader.getProjectGitStatus({ projectId: gitProject.projectId });
      expect(dirty.isGitRepository).toBe(true);
      expect(dirty.dirty).toBe(true);
      expect(dirty.stagedCount).toBe(1);
      expect(dirty.unstagedCount).toBe(1);
      expect(dirty.untrackedCount).toBe(1);
      expect(dirty.entries.map((e) => e.path).sort()).toEqual([
        "staged.txt",
        "tracked.txt",
        "untracked.txt",
      ]);

      const nonGit = await reader.getProjectGitStatus({ projectId: plainProject.projectId });
      expect(nonGit.isGitRepository).toBe(false);
      expect(nonGit.dirty).toBe(false);
      expect(nonGit.entries).toEqual([]);
    } finally {
      store.close();
    }
  });
});
