import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";

const full = process.argv.includes("--full");
const git = (...args: string[]) =>
  execFileSync("git", args, { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
const run = (...args: string[]) => execFileSync("pnpm", args, { stdio: "inherit" });
function base() {
  try {
    return git("merge-base", "HEAD", "@{upstream}").trim();
  } catch {
    return git("merge-base", "HEAD", "origin/master").trim();
  }
}
const files = full
  ? []
  : [
      ...new Set(
        [
          ...git("diff", "--no-renames", "--name-only", "-z", base(), "--").split("\0"),
          ...git("ls-files", "--others", "--exclude-standard", "-z").split("\0"),
        ].filter(Boolean),
      ),
    ];
const code = files.filter((path) => !path.endsWith(".md") && !path.startsWith("docs/"));
if (!full && !code.length) {
  console.log("没有待校验的代码变更。");
  process.exit(0);
}
const generated = [
  "packages/protocol/generated",
  "apple/Packages/KotoProtocol/Sources/KotoProtocol/Generated",
  "packages/design-tokens/generated",
  "apple/Packages/KotoDesign/Sources/KotoDesign/Generated",
  "apple/Packages/KotoDiffWeb/Resources",
];
if (
  full ||
  code.some(
    (path) =>
      /^(packages\/(protocol|design-tokens|diff-web)\/|pnpm-lock.yaml|package.json)/.test(path) ||
      generated.some((dir) => path.startsWith(`${dir}/`)),
  )
) {
  const dirty = () => git("status", "--porcelain", "--untracked-files=all", "--", ...generated);
  if (dirty()) throw Error("生成文件有未提交的改动，请先核对并提交。");
  for (const command of ["protocol:codegen", "design-tokens:codegen", "diff-web:build"])
    run(command);
  if (dirty()) throw Error("生成文件与源码不一致，请核对 git status。");
}
if (full) run("test:all");
else {
  run("typecheck");
  const paths = code.filter(existsSync).map((path) => `./${path}`);
  if (paths.length) run("exec", "biome", "check", "--no-errors-on-unmatched", ...paths);
  const sources = paths.filter((path) => /\.[cm]?[jt]sx?$/.test(path));
  if (sources.length) run("exec", "vitest", "related", "--run", "--passWithNoTests", ...sources);
}
