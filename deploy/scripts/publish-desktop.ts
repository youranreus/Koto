import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { newer } from "../../apps/desktop/src/update.ts";
import {
  assetUrl,
  type Feed,
  maxFeed,
  parseFeed,
  website,
} from "../../apps/desktop/src/update-feed.ts";

const snapshot = "apps/website/public/updates/latest.json";
const repo = "youranreus/Koto";
const name = "KotoMac-arm64.dmg";
const read = (file: string) => parseFeed(JSON.parse(readFileSync(file, "utf8")));
const serialize = (feed: Feed) =>
  JSON.stringify(feed, null, 2).replace(/"urls": \[\n    ("[^"]+")\n  \]/, '"urls": [$1]') + "\n";
const digest = (bytes: string) => "sha256:" + createHash("sha256").update(bytes).digest("hex");

export function prepareFeed(
  directory: string,
  version: string,
  notes: string,
  size: number,
  sha: string,
) {
  const previous = read(snapshot);
  assert(newer(version, previous.version), "请先核对官网版本");
  const path = join(directory, "latest.json");
  const value = parseFeed({
    version,
    notes,
    size,
    sha: "sha256:" + sha,
    date: new Date().toISOString(),
    arch: "arm64",
    urls: [assetUrl(version, "arm64")],
    history: [previous, ...previous.history],
  });
  const body = serialize(value);
  assert(Buffer.byteLength(body) <= maxFeed, "版本清单超出客户端限制");
  writeFileSync(path, body);
  return path;
}
const gh = (...args: string[]) =>
  execFileSync("gh", ["release", ...args, "--repo", repo], { encoding: "utf8" }).trim();
export function attachFeed(tag: string, path: string, existing?: { digest: string }) {
  if (!existing) {
    gh("upload", tag, path);
    return;
  }
  const remote = gh("download", tag, "-p", "latest.json", "-O", "-");
  const saved = parseFeed(JSON.parse(remote));
  assert.deepEqual({ ...read(path), date: saved.date }, saved, "草稿清单与候选包不符");
  assert.equal(digest(serialize(saved)), existing.digest);
  writeFileSync(path, serialize(saved));
}
function release(tag?: string) {
  return JSON.parse(
    gh("view", ...(tag ? [tag] : []), "--json", "tagName,isDraft,isPrerelease,assets,body"),
  ) as {
    tagName: string;
    isDraft: boolean;
    isPrerelease: boolean;
    assets: { name: string; size: number; digest: string }[];
    body: string;
  };
}
async function sync(version: string, publish: boolean) {
  assert(newer(version, "0.0.0"));
  const tag = "v" + version;
  const otherChanges = execFileSync(
    "git",
    ["status", "--porcelain", "--", "apps/website", ":(exclude)" + snapshot],
    { encoding: "utf8" },
  );
  assert(!otherChanges.trim(), "官网存在未提交改动，请先核对整站部署内容。");
  const info = release(tag);
  assert(!info.isPrerelease && info.tagName === tag);
  const image = info.assets.find((a) => a.name === name);
  const json = info.assets.find((a) => a.name === "latest.json");
  assert(image && json, "请核对安装包和版本清单");
  const feed = parseFeed(JSON.parse(gh("download", tag, "-p", "latest.json", "-O", "-")));
  const body = serialize(feed);
  assert.equal(feed.version, version);
  assert.equal(json.digest, digest(body));
  assert.equal(feed.sha, image.digest);
  assert.equal(feed.size, image.size);
  assert.equal(
    info.body.replaceAll("\r\n", "\n").split("\n\nSHA-256 (")[0]?.trim(),
    feed.notes.replaceAll("\r\n", "\n"),
  );
  assert(!newer(read(snapshot).version, version), "禁止回退官网版本");
  if (publish) {
    assert(info.isDraft, "只允许公开已确认的草稿");
    assert(newer(version, release().tagName.slice(1)));
    gh("edit", tag, "--draft=false", "--latest");
    console.log("已公开", tag, "。若官网同步失败，请单独重试 pnpm release:sync", version);
  }
  assert.equal(release().tagName, tag, "只能同步当前公开的正式版本");
  writeFileSync(snapshot, body);
  execFileSync("pnpm", ["--filter", "@koto/website", "build"], { stdio: "inherit" });
  const temp = mkdtempSync(join(tmpdir(), "koto-site-"));
  try {
    const archive = join(temp, "koto-app.zip");
    const cwd = resolve("apps/website/out");
    assert.equal(readFileSync(join(cwd, "updates/latest.json"), "utf8"), body);
    execFileSync("zip", ["-qr", archive, ".", "-x", "*.DS_Store"], { cwd });
    assert.equal(release().tagName, tag);
    execFileSync(
      "pnpm",
      [
        "dlx",
        "edgeone@1.7.15",
        "makers",
        "deploy",
        archive,
        "-n",
        "koto-app",
        "-a",
        "global",
        "-e",
        "production",
      ],
      {
        stdio: "inherit",
        env: {
          ...process.env,
          CI: "true",
          pnpm_config_dangerously_allow_all_builds: "true",
        },
      },
    );
    const online = await fetch(website + "/updates/latest.json", {
      signal: AbortSignal.timeout(20000),
    });
    assert(online.ok && (await online.text()) === body, "官网清单尚未同步，请检查缓存");
    const response = await fetch(assetUrl(version, "arm64"), {
      method: "HEAD",
      signal: AbortSignal.timeout(20000),
    });
    assert(
      response.ok && Number(response.headers.get("content-length")) === feed.size,
      "下载地址验证失败",
    );
    console.log("官网与安装包已核对，请提交官网清单快照。");
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
if (import.meta.main) {
  const [action, version] = process.argv.slice(2);
  assert(version && (action === "publish" || action === "sync"));
  await sync(version, action === "publish");
}
