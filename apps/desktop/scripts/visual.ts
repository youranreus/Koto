// Run pnpm --filter @koto/desktop visual /absolute/output/directory from a clean checkout.
import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readdir, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";

const root = process.argv[2];
if (!root || !isAbsolute(root)) throw Error("请指定存放截图的绝对路径。");
const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8" }).trim();
const revision = git("rev-parse", "HEAD");
const dirty = git("status", "--porcelain") ? "（含本地修改）" : "";
await mkdir(root, { recursive: true });
const run = await mkdtemp(join(root, `${revision.slice(0, 10)}-`));
const results = join(run, "results");
const log = execFileSync(
  "pnpm",
  ["exec", "playwright", "test", "visual.spec.ts", "--output", results, "--reporter=list"],
  { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] },
);
console.log(log);
await writeFile(join(run, "checks.txt"), log);
const paths = await readdir(results, { recursive: true });
const sections = [];
for (const [scene, label] of Object.entries({
  welcome: "未连接欢迎引导页",
  coding: "编码会话与级联菜单",
  "new-session": "新建会话",
  "workbench-files": "工作台 · 文件浏览（宽屏右树）",
  "workbench-files-narrow": "工作台 · 文件浏览（479pt 窄屏浮层）",
  "workbench-diff-unified": "工作台 · 变更审阅（单栏）",
  "workbench-diff-split": "工作台 · 变更审阅（双栏）",
  "workbench-terminal-bottom": "工作台 · 终端（底部停靠）",
  "workbench-terminal-right": "工作台 · 终端（右侧工作台）",
  assistant: "助理视图",
  "settings-general": "设置 · 通用",
  "settings-assistant": "设置 · 助理",
})) {
  const figures = [];
  for (const [theme, title] of Object.entries({ light: "浅色", dark: "深色" })) {
    const file = `${scene}-${theme}.png`;
    const matches = paths.filter((path) => path.endsWith(`/${file}`));
    if (matches.length !== 1 || !matches[0]) throw Error(file);
    await copyFile(join(results, matches[0]), join(run, file));
    figures.push(
      `<figure><figcaption>${title}</figcaption><a href="${file}"><img width="1280" height="800" src="${file}" alt="${label} · ${title}原图"></a></figure>`,
    );
  }
  sections.push(`<section><h2>${label}</h2><div>${figures.join("")}</div></section>`);
}
const html = `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Koto 浅深色对照 · 待用户确认</title>
<style>
:root{color-scheme:light dark;font:16px/1.6 system-ui}body{max-width:2620px;margin:3vw auto;padding:0 3vw}
div{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,540px),1fr));gap:1.5rem}
section{margin-top:2.5rem}figure{margin:0}img{width:100%;height:auto;outline:1px solid GrayText}
figcaption{margin-bottom:.5rem}code{overflow-wrap:anywhere}
</style>
<h1>Koto 浅深色对照</h1>
<p><strong>两种外观均待用户确认。</strong>点击图片查看原图，核对分栏、文字层级和设置页保存栏。</p>
<p>样本 <code>${revision}</code>${dirty} · ${new Date().toISOString()} · <a href="checks.txt">自动化记录</a></p>
<p>本地 Chromium 无头浏览器 · 1280 × 800 · 1 倍 · 简体中文 · 减少动态效果。使用示例会话，无真实用户数据。旧版同尺寸对照和签名应用实测待补。</p>
${sections.join("\n")}</html>`;
const index = join(run, "index.html");
await writeFile(index, html);
console.log(pathToFileURL(index).href);
