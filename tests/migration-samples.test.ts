import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

it("creates isolated desktop comparison repositories and distinguishes identical paths", () => {
  const root = mkdtempSync(join(tmpdir(), "koto-comparison-"));
  try {
    const run = () =>
      execFileSync(process.execPath, ["tests/fixtures/migration.ts", join(root, "sample")], {
        stdio: "pipe",
      });
    run();
    const sample = join(root, "sample");
    const git = (dir: string, ...args: string[]) =>
      execFileSync("git", args, {
        cwd: join(sample, dir),
        env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
        encoding: "utf8",
      });
    const worktrees = git("a", "worktree", "list", "--porcelain");
    expect(worktrees).toContain("branch refs/heads/left");
    expect(worktrees).toContain("branch refs/heads/right");
    for (const dir of ["left", "right", "b"]) {
      const lines = readFileSync(join(sample, dir, "source.txt"), "utf8")
        .trimEnd()
        .split("\n");
      expect(lines).toHaveLength(926);
      expect(lines.slice(399, 401)).toEqual([`${dir} 400`, `${dir} 401`]);
      expect(lines.at(-1)).toBe(`${dir} 926`);
    }
    const size = (path: string) => statSync(join(sample, path)).size;
    expect(size("left/large.md")).toBeGreaterThan(4 * 1024 * 1024);
    expect(size("left/long.txt")).toBeGreaterThan(65536);
    expect(size("attachments/limit.txt")).toBe(10485760);
    expect(size("attachments/too-large.txt")).toBe(10485761);
    for (let i = 1; i <= 6; i++) expect(size(`attachments/${i}.txt`)).toBeGreaterThan(0);
    expect(git("left", "diff", "--numstat", "large.md")).toContain("65536\t1\tlarge.md");
    expect(git("left", "status", "--porcelain")).toContain("?? long.txt");
    expect(run).toThrow();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
