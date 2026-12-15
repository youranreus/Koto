// Run with Node 26. The destination must be new, even on a repeat run.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const destination = process.argv[2];
if (!destination) throw new Error("Usage: node tests/fixtures/migration.ts <new-directory>");
const root = resolve(destination);
mkdirSync(root, { mode: 0o700 });

function git(dir: string, ...args: string[]) {
  // In particular, never inherit GIT_DIR or GIT_INDEX_FILE from a commit hook.
  execFileSync(
    "git",
    ["-c", "user.name=Koto", "-c", "user.email=fixture@example.invalid", ...args],
    {
      cwd: join(root, dir),
      env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
      stdio: "pipe",
    },
  );
}
function source(dir: string) {
  const lines = Array.from({ length: 926 }, (_, i) => `${dir} ${i + 1}`);
  writeFileSync(join(root, dir, "source.txt"), `${lines.join("\n")}\n`);
}
for (const dir of ["a", "b"]) {
  mkdirSync(join(root, dir));
  git(dir, "init", "-b", "main");
  source(dir);
  writeFileSync(join(root, dir, "large.md"), "baseline\n");
  git(dir, "add", ".");
  git(dir, "commit", "-m", "baseline");
}
for (const dir of ["left", "right"]) {
  git("a", "worktree", "add", "-b", dir, join(root, dir));
  source(dir);
}

const markdown = Array.from({ length: 65536 }, (_, i) => `${i + 1} ${"x".repeat(64)}\n`).join("");
writeFileSync(join(root, "left", "large.md"), markdown);
writeFileSync(join(root, "left", "long.txt"), `${"中".repeat(22000)}END\n`);
writeFileSync(join(root, "left", "invalid.txt"), Buffer.from([255, 255]));
const attachments = join(root, "attachments");
mkdirSync(attachments);
for (let i = 1; i <= 6; i++) writeFileSync(join(attachments, `${i}.txt`), `attachment ${i}\n`);
const limit = "x".repeat(10 * 1024 * 1024);
writeFileSync(join(attachments, "limit.txt"), limit);
writeFileSync(join(attachments, "too-large.txt"), `${limit}x`);
