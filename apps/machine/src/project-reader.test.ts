import { execFileSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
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

  function createSession(store: MachineStore, projectId: string, cwd: string, worktreeId?: string) {
    const { session } = store.createSession({
      projectId,
      ...(worktreeId ? { worktreeId, worktreePath: cwd } : {}),
      cwd,
      harnessId: "codex",
      title: "Code",
      runtimeMode: "approval-required",
      interactionMode: "default",
      origin: "user",
      capabilities: {
        resumeSession: true,
        loadSession: true,
        listSessions: true,
        cancelTurn: true,
        steerTurn: false,
        requestPermission: true,
        thinkingStream: true,
        planStream: true,
        diffStream: true,
        imageInput: true,
        embeddedContext: true,
        rewindCheckpoint: false,
      },
    });
    return session;
  }

  it.each(["project", "worktree"])(
    "rejects a different directory replacing the %s before first access, even after restart",
    async (kind) => {
      const root = makeTempDir("koto-replaced-");
      const options = { dbPath: join(root, "store.db"), machineId: "m" };
      let store = new MachineStore(options);
      try {
        const main = join(root, "main");
        mkdirSync(main);
        const {
          project: { projectId },
        } = store.registerProject({ rootPath: main, name: "Main" });
        const cwd = kind === "worktree" ? join(root, "checkout") : main;
        if (kind === "worktree") mkdirSync(cwd);
        const worktreeId =
          kind === "worktree"
            ? store.createWorktreeRecord({
                projectId,
                slug: "checkout",
                path: cwd,
                branch: "feature",
              }).worktree.worktreeId
            : undefined;
        const { sessionId } = createSession(store, projectId, cwd, worktreeId);
        const target = { projectId, sessionId, expectedCwd: cwd };
        const chunk = { ...target, path: "same.txt", offset: 0 };
        writeFileSync(join(cwd, chunk.path), "original");
        store.close();
        const old = join(root, "old");
        renameSync(cwd, old);
        mkdirSync(cwd);
        writeFileSync(join(cwd, chunk.path), "replacement");
        store = new MachineStore(options);
        const reader = new ProjectReadManager({ store, getEnv: () => process.env });
        await expect(reader.readFileChunk(chunk)).rejects.toMatchObject({ code: "conflict" });
        expect(() => reader.listDirectory({ ...target, path: "." })).toThrow();
        await expect(
          reader.searchProject({ ...target, searchId: "find", query: "replacement", mode: "text" }),
        ).rejects.toMatchObject({ code: "conflict" });
        renameSync(cwd, join(root, "other"));
        renameSync(old, cwd);
        expect(Buffer.from((await reader.readFileChunk(chunk)).data, "base64").toString()).toBe(
          "original",
        );
      } finally {
        store.close();
      }
    },
  );

  it("pins an unrecorded directory at first scoped access and allows explicit re-registration", async () => {
    const root = makeTempDir("koto-legacy-");
    const options = { dbPath: join(root, "store.db"), machineId: "m" };
    let store = new MachineStore(options);
    try {
      const cwd = join(root, "project");
      const register = () => {
        const {
          project: { projectId },
        } = store.registerProject({ rootPath: cwd, name: "Project" });
        const { sessionId } = createSession(store, projectId, cwd);
        return { projectId, sessionId, expectedCwd: cwd, path: "file.ts", offset: 0 };
      };
      const request = register();
      mkdirSync(cwd);
      writeFileSync(join(cwd, "file.ts"), "initial");
      const reader = () => new ProjectReadManager({ store, getEnv: () => process.env });
      await reader().readFileChunk(request);
      store.close();
      renameSync(cwd, join(root, "old"));
      mkdirSync(cwd);
      writeFileSync(join(cwd, "file.ts"), "new");
      store = new MachineStore(options);
      await expect(reader().readFileChunk(request)).rejects.toMatchObject({ code: "conflict" });
      store.removeProject({ projectId: request.projectId });
      const next = register();
      await expect(reader().readFileChunk(request)).rejects.toMatchObject({ code: "not_found" });
      expect(Buffer.from((await reader().readFileChunk(next)).data, "base64").toString()).toBe(
        "new",
      );
    } finally {
      store.close();
    }
  });

  it("refuses a substituted ancestor when a checkout has an identically named file", async () => {
    const root = makeTempDir("koto-scope-");
    const store = new MachineStore({ dbPath: join(root, "store.db"), machineId: "m" });
    try {
      const cwd = join(root, "managed", "branch");
      for (const name of ["managed", "other"]) {
        const dir = join(root, name, "branch");
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, "file.ts"), name);
      }
      const { project } = store.registerProject({ rootPath: cwd, name: "Branch" });
      const session = createSession(store, project.projectId, cwd);
      const manager = new ProjectReadManager({ store, getEnv: () => process.env });
      const request = {
        projectId: project.projectId,
        sessionId: session.sessionId,
        expectedCwd: cwd,
        path: "file.ts",
        offset: 0,
      };
      expect(Buffer.from((await manager.readFileChunk(request)).data, "base64").toString()).toBe(
        "managed",
      );
      renameSync(join(root, "managed"), join(root, "old"));
      symlinkSync(join(root, "other"), join(root, "managed"));
      await expect(manager.readFileChunk(request)).rejects.toMatchObject({ code: "conflict" });
      expect(() => manager.listDirectory({ ...request, path: "." })).toThrow();
    } finally {
      store.close();
    }
  });

  it("pages beyond 2 MiB, finds matches in both directions and rejects stale pages", async () => {
    const root = makeTempDir("koto-page-");
    const store = new MachineStore({ dbPath: join(root, "machine.db"), machineId: "page-reader" });
    try {
      const { project } = store.registerProject({ rootPath: root, name: "Page" });
      const reader = new ProjectReadManager({ store, getEnv: () => process.env });
      const file = { projectId: project.projectId, path: "large.log" };
      const path = join(root, file.path);
      writeFileSync(path, `first match\n${"x".repeat(2097151)}中\n你好match\nlast match`);
      const page = await reader.readProjectFile({ ...file, startLine: 3, maxBytes: 4 });
      expect(page.content).toBe("你");
      expect(page.lastLinePartial).toBe(true);
      expect(page.revision).toBeTruthy();
      const next = await reader.readProjectFile({
        ...file,
        startLine: 3,
        lineByteOffset: 3,
        revision: page.revision,
      });
      expect(next.content).toBe("好match\nlast match");
      expect(next.firstLinePartial).toBe(true);
      const found = await reader.readProjectFile({ ...file, findText: "match", startLine: 2 });
      expect(found.startLine).toBe(3);
      const back = await reader.readProjectFile({
        ...file,
        findText: "match",
        startLine: 2,
        backwards: true,
      });
      expect(back.startLine).toBe(1);
      writeFileSync(path, `${"x".repeat(65530)}\n完整的一行`);
      const boundary = await reader.readProjectFile(file);
      expect(boundary.endLine).toBe(1);
      expect(boundary.lastLinePartial).toBe(false);
      expect(boundary.truncated).toBe(true);
      writeFileSync(path, "new");
      await expect(
        reader.readProjectFile({ ...file, revision: page.revision }),
      ).rejects.toMatchObject({ code: "conflict" });
      writeFileSync(path, Buffer.from([255, 255]));
      await expect(reader.readProjectFile(file)).rejects.toMatchObject({ code: "invalid_request" });
    } finally {
      store.close();
    }
  });

  it("reads immediately before a deep jump across byte-limited pages, CRLF and long UTF-8 lines", async () => {
    const root = makeTempDir("koto-reverse-");
    const store = new MachineStore({ dbPath: join(root, "machine.db"), machineId: "page-reader" });
    try {
      const { project } = store.registerProject({ rootPath: root, name: "Page" });
      const reader = new ProjectReadManager({ store, getEnv: () => process.env });
      const file = { projectId: project.projectId, path: "large.log" };
      const prefix = "中".repeat(50000);
      const lines = [
        ...Array.from({ length: 500 }, (_, n) => String(n).padStart(1024, "x")),
        `${prefix}MATCH`,
        "end",
      ];
      writeFileSync(join(root, file.path), lines.join("\r\n"));
      const page = await reader.readProjectFile({ ...file, backwards: true, startLine: 501 });
      expect(page.endLine).toBe(500);
      expect(page.startLine).toBeGreaterThan(400);
      expect(page.content).toBe(lines.slice(page.startLine - 1, 500).join("\n"));
      const tail = await reader.readProjectFile({ ...file, backwards: true, startLine: 502 });
      expect(tail.startLine).toBe(501);
      expect(tail.content.endsWith("中MATCH")).toBe(true);
      expect(tail.firstLinePartial).toBe(true);
      expect(tail.lastLinePartial).toBe(false);
      const adjacent = await reader.readProjectFile({
        ...file,
        backwards: true,
        startLine: 501,
        lineByteOffset: tail.lineByteOffset,
      });
      expect(adjacent.lastLinePartial).toBe(true);
      expect(adjacent.content).not.toContain("�");
      expect((adjacent.lineByteOffset ?? 0) + adjacent.byteLength).toBe(tail.lineByteOffset);
      const next = await reader.readProjectFile({
        ...file,
        startLine: 501,
        lineByteOffset: (adjacent.lineByteOffset ?? 0) + adjacent.byteLength,
      });
      expect(next.content.startsWith(tail.content)).toBe(true);
      const match = await reader.readProjectFile({
        ...file,
        startLine: 501,
        lineByteOffset: 150000,
      });
      expect(match.content).toBe("MATCH\nend");
    } finally {
      store.close();
    }
  });

  it("reads bounded file snippets and enforces strict path traversal and symlink escape protection", async () => {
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
      const snippet = await reader.readProjectFile({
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
      const truncated = await reader.readProjectFile({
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
        await reader.readProjectFile({ projectId: project.projectId, path: "src/binary.bin" });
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
          await reader.readProjectFile({ projectId: project.projectId, path: badPath });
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
        await reader.readProjectFile({ projectId: project.projectId, path: secretOutside });
        expect.unreachable("Should reject absolute path");
      } catch (err) {
        expect(isKotoTransportError(err)).toBe(true);
        if (isKotoTransportError(err)) {
          expect(err.kotoError.code).toBe("invalid_request");
        }
      }

      // 6. File symlink escaping project root rejected
      try {
        await reader.readProjectFile({ projectId: project.projectId, path: "src/escape-file.txt" });
        expect.unreachable("Should reject file symlink escape");
      } catch (err) {
        expect(isKotoTransportError(err)).toBe(true);
        if (isKotoTransportError(err)) {
          expect(err.kotoError.code).toBe("forbidden");
        }
      }

      // 7. Directory symlink escaping project root rejected for readProjectFile
      try {
        await reader.readProjectFile({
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

      // 8. User workbench readFileChunk allows outside-workspace paths & symlinks when explicitly permitted,
      // while default/Mind mode keeps them blocked.
      const { sessionId } = createSession(store, project.projectId, projectDir);
      const chunkTarget = { projectId: project.projectId, sessionId, expectedCwd: projectDir };
      // A client pins the requested path alongside the revision on every range.
      symlinkSync("binary.bin", join(projectDir, "src/alias.bin"));
      const alias = { ...chunkTarget, path: "src/alias.bin", offset: 0 };
      const first = await reader.readFileChunk(alias, false, { allowOutsideWorkspace: true });
      expect(first.path).toBe("src/alias.bin");
      const tail = await reader.readFileChunk(
        { ...alias, offset: 3, revision: first.revision },
        false,
        { allowOutsideWorkspace: true },
      );
      expect(tail.path).toBe("src/alias.bin");
      expect(Buffer.from(tail.data, "base64")).toEqual(Buffer.from([0x00, 0x0d]));
      const outsideChunk = await reader.readFileChunk(
        { ...chunkTarget, path: secretOutside, offset: 0 },
        false,
        { allowOutsideWorkspace: true },
      );
      expect(outsideChunk.path).toBe(secretOutside);
      expect(Buffer.from(outsideChunk.data, "base64").toString("utf8")).toContain("TOP SECRET");
      const symlinkChunk = await reader.readFileChunk(
        { ...chunkTarget, path: "src/escape-file.txt", offset: 0 },
        false,
        { allowOutsideWorkspace: true },
      );
      expect(symlinkChunk.path).toBe("src/escape-file.txt");
      expect(Buffer.from(symlinkChunk.data, "base64").toString("utf8")).toContain("TOP SECRET");
      await expect(
        reader.readFileChunk({ ...chunkTarget, path: secretOutside, offset: 0 }, false, {
          allowOutsideWorkspace: false,
        }),
      ).rejects.toMatchObject({ kotoError: { code: "invalid_request" } });
    } finally {
      store.close();
    }
  });

  it("distinguishes an unreadable file from a missing file", async () => {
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
      expect((await read(" spaced.txt ")).content).toBe("exact filename");
      await expect(read("missing.txt")).rejects.toThrow(
        expect.objectContaining({ code: "not_found" }),
      );
      if (process.platform !== "win32" && process.getuid?.() !== 0) {
        chmodSync(protectedPath, 0o000);
        await expect(read("protected.txt")).rejects.toThrow(
          expect.objectContaining({ code: "forbidden" }),
        );
      }
    } finally {
      store.close();
    }
  });

  it("allows valid in-root filenames starting with '..' like '..config' while still blocking parent traversal", async () => {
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

      const rootDotDot = await reader.readProjectFile({
        projectId: project.projectId,
        path: "..config",
      });
      expect(rootDotDot.path).toBe("..config");
      expect(rootDotDot.content).toContain("root_double_dot=true");
      expect(rootDotDot.truncated).toBe(false);

      const nestedDotDot = await reader.readProjectFile({
        projectId: project.projectId,
        path: "src/..config",
      });
      expect(nestedDotDot.path).toBe("src/..config");
      expect(nestedDotDot.content).toContain("nested_double_dot=true");

      // Bare ".." and "../..config" MUST still be rejected as parent traversal
      for (const badPath of ["..", "../..config"]) {
        try {
          await reader.readProjectFile({ projectId: project.projectId, path: badPath });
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

  it("reports truncated=true when endLine is omitted on a file with more than 400 lines", async () => {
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
      const firstPage = await reader.readProjectFile({
        projectId: project.projectId,
        path: "long.txt",
      });
      expect(firstPage.startLine).toBe(1);
      expect(firstPage.endLine).toBe(400);
      expect(firstPage.totalLines).toBe(450);
      expect(firstPage.truncated).toBe(true);
      expect(firstPage.lastLinePartial).toBe(false);

      // Starting at line 51 with omitted endLine reaches line 450 (exact 400 lines, hits EOF) -> truncated MUST be false
      const tailPage = await reader.readProjectFile({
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

      const nested = join(repoDir, "nested");
      mkdirSync(nested);
      const { project } = store.registerProject({ rootPath: nested, name: "Nested" });
      const inherited = new ProjectReadManager({
        store,
        getEnv: () => ({ ...process.env, GIT_DIR: join(repoDir, ".git"), GIT_WORK_TREE: repoDir }),
      });
      await expect(
        inherited.getProjectGitStatus({ projectId: project.projectId }),
      ).resolves.toMatchObject({ isGitRepository: false, entries: [] });
      renameSync(nested, join(repoDir, "old"));
      mkdirSync(nested);
      await expect(
        reader.getProjectGitStatus({ projectId: project.projectId }),
      ).rejects.toMatchObject({ kotoError: { code: "conflict" } });
    } finally {
      store.close();
    }
  });

  it("hides standard VCS and OS metadata entries (.git, .DS_Store, etc.) from listDirectory while keeping normal dotfiles", () => {
    const root = makeTempDir("koto-hidden-tree-");
    const repoDir = join(root, "repo");
    mkdirSync(repoDir, { recursive: true });
    mkdirSync(join(repoDir, ".git"));
    mkdirSync(join(repoDir, ".svn"));
    mkdirSync(join(repoDir, ".hg"));
    mkdirSync(join(repoDir, ".jj"));
    mkdirSync(join(repoDir, "CVS"));
    mkdirSync(join(repoDir, ".github"));
    mkdirSync(join(repoDir, "src"));
    writeFileSync(join(repoDir, ".DS_Store"), "", "utf8");
    writeFileSync(join(repoDir, "Thumbs.db"), "", "utf8");
    writeFileSync(join(repoDir, "desktop.ini"), "", "utf8");
    writeFileSync(join(repoDir, "._README.md"), "", "utf8");
    writeFileSync(join(repoDir, ".gitignore"), "dist/\n", "utf8");
    writeFileSync(join(repoDir, "README.md"), "# Hello\n", "utf8");

    const store = new MachineStore({ dbPath: join(root, "store.db"), machineId: "m-hidden" });
    try {
      const { project } = store.registerProject({ rootPath: repoDir, name: "Repo" });
      const { sessionId } = createSession(store, project.projectId, repoDir);
      const reader = new ProjectReadManager({ store, getEnv: () => process.env });
      const result = reader.listDirectory({
        projectId: project.projectId,
        sessionId,
        path: ".",
      });
      expect(result.entries).toEqual([
        { name: ".github", directory: true },
        { name: "src", directory: true },
        { name: ".gitignore", directory: false },
        { name: "README.md", directory: false },
      ]);
    } finally {
      store.close();
    }
  });
});
