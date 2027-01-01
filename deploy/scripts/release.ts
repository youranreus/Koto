import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  createReadStream,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { newer } from "../../apps/desktop/src/update.ts";
import { verifyImage } from "../../apps/desktop/src/update-macos.ts";
import { audit } from "./desktop-release.ts";
import { attachFeed, prepareFeed } from "./publish-desktop.ts";

const repo = "youranreus/Koto";
const manifest = "apps/desktop/package.json";
const name = "KotoMac-arm64.dmg";
const output = (cmd: string, ...args: string[]) =>
  execFileSync(cmd, args, { encoding: "utf8" }).trim();
const git = (...args: string[]) => output("git", ...args);
const run = (cmd: string, ...args: string[]) => execFileSync(cmd, args, { stdio: "inherit" });
const gh = (...args: string[]) => output("gh", "release", ...args, "--repo", repo);
async function digest(file: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}
export function validateVersion(version: string, tags: string[]) {
  assert(newer(version, "0.0.0"), "请指定正式版本号，例如 pnpm release 1.0.0");
  for (const tag of tags)
    if (tag.startsWith("v") && newer(tag.slice(1), "0.0.0"))
      assert(newer(version, tag.slice(1)), `版本必须高于 ${tag}`);
}
async function mounted(image: string, dir: string, visit: (app: string) => Promise<void>) {
  run("xcrun", "stapler", "validate", image);
  await verifyImage(image);
  const mount = join(dir, "volume");
  mkdirSync(mount, { recursive: true });
  run("hdiutil", "attach", "-readonly", "-nobrowse", "-noautoopen", "-mountpoint", mount, image);
  try {
    const app = join(mount, "KotoMac.app");
    await visit(app);
  } finally {
    run("hdiutil", "detach", mount);
  }
}
async function verifyPackage(image: string, dir: string, version: string, machine: string) {
  let payload = "";
  await mounted(image, dir, async (app) => {
    payload = (await audit("notarized", app, version, machine)).payload;
    assert(
      output(join(app, "Contents/MacOS/KotoMac"), "--koto-test-sandbox").includes(
        "Koto sandbox passed",
      ),
    );
  });
  assert(payload);
  return payload;
}
async function build(version: string, previous: string | undefined, dir: string) {
  const script = "deploy/scripts/desktop-dmg.sh";
  // Reuse the last signed service only when its build inputs and verified image agree.
  const inputs = [
    "apps/machine",
    "apps/hub/package.json",
    "packages/protocol",
    "packages/transport",
    "packages/design-tokens/package.json",
    "packages/design-tokens/generated/tokens.ts",
    "packages/diff-web/package.json",
    "deploy/apple",
    "deploy/scripts/build-machine-payload.sh",
    "deploy/scripts/sign-desktop.sh",
    "package.json",
    "pnpm-lock.yaml",
    "pnpm-workspace.yaml",
    "tsconfig.json",
    "tsconfig.base.json",
  ];
  if (previous) {
    const prior = join(dir, "..", previous);
    const state = join(prior, "candidate.json");
    const image = join(prior, name);
    if (
      existsSync(state) &&
      existsSync(image) &&
      !git("diff", "--name-only", previous, "HEAD", "--", ...inputs)
    ) {
      const saved = JSON.parse(readFileSync(state, "utf8"));
      if (saved.nodeVersion !== process.version || !saved.payload) {
        run("bash", script, "--release", version, version);
        return version;
      }
      assert.equal(saved.commit, git("rev-parse", `${previous}^{commit}`));
      assert.equal(saved.sha, await digest(image));
      await mounted(image, dir, async (app) => {
        await audit("notarized", app, previous.slice(1), saved.machine, saved.payload);
        run("bash", script, "--release", version, saved.machine, app, saved.payload);
      });
      return saved.machine;
    }
  }
  run("bash", script, "--release", version, version);
  return version;
}
export function signingIdentity(list: string, requested?: string) {
  const matches = new Map<string, string>();
  for (const line of list.split("\n")) {
    const match =
      /^\s*\d+\)\s+([a-fA-F0-9]{40})\s+"(Developer ID Application: .+ \(UT6A2M8G3J\))"\s*$/.exec(
        line,
      );
    if (match?.[1] && match[2] && (!requested || requested === match[2]))
      matches.set(match[1], match[2]);
  }
  const [identity] = matches.values();
  if (!identity)
    throw Error(
      requested
        ? "指定的签名证书不可用，请核对 DEVELOPER_ID_APPLICATION。"
        : "未找到有效的 Developer ID Application 证书，请检查团队 UT6A2M8G3J 的证书和私钥。",
    );
  if (matches.size !== 1)
    throw Error(
      "找到多个有效签名身份，请用 DEVELOPER_ID_APPLICATION 指定唯一的完整证书名称，或在钥匙串中处理同名证书。",
    );
  return identity;
}

const profile = process.env.KOTO_NOTARY_PROFILE || "Koto";
function preflight() {
  const errors: string[] = [];
  const options = {
    encoding: "utf8",
    timeout: 30000,
    env: { ...process.env, GH_PROMPT_DISABLED: "1" },
  } as const;
  const keys = spawnSync("security", ["find-identity", "-v", "-p", "codesigning"], options);
  let identity: string | undefined;
  try {
    if (keys.status !== 0) throw Error("无法读取钥匙串，请检查登录钥匙串是否已解锁。");
    identity = signingIdentity(keys.stdout, process.env.DEVELOPER_ID_APPLICATION);
    console.log("签名证书可用。");
  } catch (error) {
    errors.push((error as Error).message);
  }
  const apple = spawnSync(
    "xcrun",
    ["notarytool", "history", "--keychain-profile", profile, "--output-format", "json"],
    { ...options, stdio: ["ignore", "ignore", "pipe"] },
  );
  if (apple.status === 0) console.log("Apple 公证凭据验证通过。");
  else
    errors.push(
      apple.stderr?.includes("No Keychain password item found")
        ? `未找到公证配置「${profile}」。请运行 xcrun notarytool store-credentials Koto，或用 KOTO_NOTARY_PROFILE 指定已有配置。`
        : `无法验证公证配置「${profile}」，请检查 Xcode、网络和 Apple 凭据。`,
    );
  const github = spawnSync(
    "gh",
    ["api", `repos/${repo}`, "--jq", ".permissions.push and (.archived | not)"],
    options,
  );
  if (github.status !== 0) errors.push("无法访问 GitHub 仓库，请检查网络和 gh auth status。");
  else if (github.stdout.trim() !== "true")
    errors.push("GitHub 仓库不可写，请核对账号权限和仓库归档状态。");
  else console.log("GitHub 仓库写入权限检查通过。");
  if (!identity || errors.length) throw Error(errors.join("\n"));
  return identity;
}

async function release(version: string) {
  validateVersion(version, []);
  assert(process.platform === "darwin" && process.arch === "arm64", "请使用 Apple Silicon Mac");
  process.env.DEVELOPER_ID_APPLICATION = preflight();
  const tag = `v${version}`;
  const dir = resolve(".koto-dev/releases", tag);
  mkdirSync(dir, { recursive: true });
  const image = join(dir, name);
  const notes = join(dir, "notes.md");
  const state = join(dir, "candidate.json");
  assert(
    [
      `git@github.com:${repo}.git`,
      `https://github.com/${repo}.git`,
      `https://github.com/${repo}`,
    ].includes(git("remote", "get-url", "origin")),
    "请核对 origin",
  );
  assert.equal(git("branch", "--show-current"), "master");
  assert(!git("status", "--porcelain"), "请先提交本地改动");
  run("git", "fetch", "origin", "master", "--tags");
  const head = git("rev-parse", "HEAD");
  const remote = git("rev-parse", "origin/master");
  const releases = JSON.parse(gh("list", "--limit", "1000", "--json", "tagName,isDraft")) as {
    tagName: string;
    isDraft: boolean;
  }[];
  const draft = releases.find((entry) => entry.tagName === tag);
  assert(!draft || draft.isDraft, "禁止覆盖已公开版本");
  const tags = git("tag", "--list", "v*", "--sort=-v:refname").split("\n");
  const saved = existsSync(state) ? JSON.parse(readFileSync(state, "utf8")) : undefined;
  const retry =
    !!saved &&
    saved.commit === head &&
    (!tags.includes(tag) || git("rev-parse", `${tag}^{commit}`) === head);
  validateVersion(version, [
    ...tags.filter((t) => !retry || t !== tag),
    ...releases.filter((r) => !r.isDraft).map((r) => r.tagName),
  ]);
  assert(remote === head || (retry && remote === saved.base), "请先同步 master");
  assert(!draft || retry, "同名草稿已存在，请先核对");
  const previous = tags.find((t) => t !== tag && newer(t.slice(1), "0.0.0"));
  const source = join(dir, "changes.md");
  if (!existsSync(source) && !previous) {
    writeFileSync(
      source,
      "Koto 是面向多台设备的个人工作台，可以管理项目、查看会话、使用终端并审阅代码改动。\n\n## 安装\n\n适用于 Apple Silicon Mac，需 macOS 13.5 或更高版本。打开 KotoMac-arm64.dmg，将 Koto 拖入「应用程序」文件夹后启动。后续请优先在应用内检查更新。手动覆盖前请先停止本机后台服务并退出 Koto。",
    );
  }
  if (!existsSync(source)) {
    console.log(git("log", "--format=%s", previous ? `${previous}..HEAD` : "HEAD", "-50"));
    throw Error(`请将中文发布说明写入 ${source}`);
  }
  const changes = readFileSync(source, "utf8").trim();
  assert(changes, "发布说明不能为空");
  const original = readFileSync(manifest, "utf8");
  const pkg = JSON.parse(original);
  const reuse = retry || saved?.base === head;
  if (reuse) {
    assert.equal(await digest(image), saved.sha, "安装包已改变，请核对产物");
  } else {
    assert(!saved, "已有其他提交的候选包，请先核对并移走旧目录");
    assert(newer(version, pkg.version));
  }
  let machine = reuse ? saved.machine : version;
  if (!retry) {
    try {
      pkg.version = version;
      writeFileSync(manifest, `${JSON.stringify(pkg, null, 2)}\n`);
      if (!reuse) {
        run("pnpm", "verify");
        machine = await build(version, previous, dir);
        copyFileSync(`apps/desktop/dist/${name}`, image);
      }
      const candidate = saved ?? {
        base: head,
        machine,
        nodeVersion: process.version,
        sha: await digest(image),
      };
      const save = () => writeFileSync(state, JSON.stringify(candidate, null, 2));
      const notary = (action: string, arg: string) =>
        JSON.parse(
          output(
            "xcrun",
            "notarytool",
            action,
            arg,
            "--keychain-profile",
            profile,
            "--output-format",
            "json",
            ...(action === "wait" ? ["--timeout", "30m"] : []),
          ),
        );
      if (!candidate.id) {
        candidate.id = notary("submit", image).id;
        assert(candidate.id);
        save();
      }
      console.log("Apple 公证提交 ID", candidate.id);
      if (!candidate.stapled) {
        let status: string;
        try {
          status = notary("wait", candidate.id).status;
        } catch (error) {
          status = notary("info", candidate.id).status;
          if (status === "In Progress") throw error;
        }
        if (status !== "Accepted") {
          if (status === "Invalid" || status === "Rejected") {
            const log = output(
              "xcrun",
              "notarytool",
              "log",
              candidate.id,
              "--keychain-profile",
              profile,
            );
            writeFileSync(join(dir, "notary.log"), log);
            console.error(log);
          }
          throw Error(`公证未通过 ${status}`);
        }
        run("xcrun", "stapler", "staple", image);
        candidate.sha = await digest(image);
        candidate.stapled = true;
        save();
      }
      candidate.payload = await verifyPackage(image, dir, version, machine);
      assert.equal(git("rev-parse", "HEAD"), head);
      assert.equal(git("status", "--porcelain").trim(), `M ${manifest}`);
      assert.equal(readFileSync(manifest, "utf8"), `${JSON.stringify(pkg, null, 2)}\n`);
      assert.equal(git("branch", "--show-current"), "master");
      run("git", "commit", "-m", `release(desktop): ${tag}`, "--", manifest);
      candidate.commit = git("rev-parse", "HEAD");
      save();
      run("git", "tag", tag, candidate.commit);
    } finally {
      if (
        git("rev-parse", "HEAD") === head &&
        readFileSync(manifest, "utf8") === `${JSON.stringify(pkg, null, 2)}\n`
      )
        writeFileSync(manifest, original);
    }
  }
  if (retry && !tags.includes(tag)) run("git", "tag", tag, head);
  const sha = await digest(image);
  assert.equal(sha, JSON.parse(readFileSync(state, "utf8")).sha);
  writeFileSync(notes, `${changes}\n\nSHA-256 (\`${name}\`) \`${sha}\`\n`);
  const feedPath = prepareFeed(dir, version, changes, statSync(image).size, sha);
  const commit = git("rev-parse", `${tag}^{commit}`);
  assert.equal(commit, git("rev-parse", "HEAD"));
  assert.equal(git("remote", "get-url", "--push", "origin"), git("remote", "get-url", "origin"));
  run("git", "push", "--atomic", "origin", `${commit}:refs/heads/master`, `refs/tags/${tag}`);
  if (!draft)
    gh(
      "create",
      tag,
      "--draft",
      "--verify-tag",
      "--title",
      `Koto ${version}`,
      "--notes-file",
      notes,
    );
  const info = JSON.parse(gh("view", tag, "--json", "isDraft,url,assets,body"));
  assert(info.isDraft);
  assert.equal(
    info.body.trim(),
    readFileSync(notes, "utf8").trim(),
    "草稿内容已变化，请核对更新说明和摘要",
  );
  const asset = info.assets.find((item: { name: string }) => item.name === name);
  if (!asset) gh("upload", tag, image);
  else assert.equal(asset.digest, `sha256:${sha}`, "请核对草稿中的同名文件");
  attachFeed(
    tag,
    feedPath,
    info.assets.find((item: { name: string }) => item.name === "latest.json"),
  );
  console.log(
    "Koto",
    version,
    "签名、公证、安装包启动验证通过",
    image,
    statSync(image).size,
    "bytes",
    info.url,
  );
  console.log(readFileSync(notes, "utf8"));
  console.log("请完成验收并确认后再公开草稿。");
}
if (import.meta.main) {
  const version = process.argv[2] ?? "";
  try {
    if (version === "--check") preflight();
    else await release(version);
  } catch (error) {
    if (newer(version, "0.0.0")) {
      const dir = resolve(".koto-dev/releases", `v${version}`);
      if (existsSync(dir)) writeFileSync(join(dir, "failure.log"), String(error));
    }
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
