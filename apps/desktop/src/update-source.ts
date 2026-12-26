import { createHash } from "node:crypto";
import { constants, createReadStream } from "node:fs";
import { open, rm, stat } from "node:fs/promises";
import { newer } from "./update.ts";
import { type Feed, maxFeed, parseFeed, repository, sources } from "./update-feed.ts";

export class UpdateFailure extends Error {}
export function describeUpdateFailure(error: unknown) {
  if (error instanceof UpdateFailure) return error.message;
  if (error instanceof Error && error.name === "TimeoutError") return "连接超时";
  if (error instanceof Error && "code" in error && error.code === "ENOSPC") return "磁盘空间不足";
  return "网络连接中断或无法访问服务器";
}

async function request(url: string, signal: AbortSignal, fetcher: typeof fetch, offset = 0) {
  const options = {
    redirect: "manual",
    credentials: "omit",
    cache: "no-cache",
    signal,
    headers: offset ? { Range: "bytes=" + offset + "-" } : {},
  } as const;
  let response = await fetcher(url, options);
  for (let i = 0; i < 2 && [301, 302, 303, 307, 308].includes(response.status); i++) {
    await response.body?.cancel();
    const location = response.headers.get("location");
    if (!location) throw new UpdateFailure("下载地址异常");
    const target = new URL(location, url);
    const github = url.startsWith(repository + "/");
    const versioned =
      url === sources[1] &&
      target.href.startsWith(repository + "/download/") &&
      target.pathname.endsWith("/latest.json");
    if (
      !github ||
      target.username ||
      target.password ||
      !(target.origin === "https://release-assets.githubusercontent.com" || versioned)
    )
      throw new UpdateFailure("下载地址异常");
    url = target.href;
    response = await fetcher(url, options);
  }
  if (!response.body || (response.status !== 200 && !(offset && response.status === 206))) {
    await response.body?.cancel();
    const limited =
      response.status === 429 ||
      (response.status === 403 && response.headers.get("x-ratelimit-remaining") === "0");
    throw new UpdateFailure(
      (limited ? "请求过于频繁" : "服务器响应异常") + "（HTTP " + response.status + "）",
    );
  }
  return { body: response.body, headers: response.headers, status: response.status };
}
export async function readFeed(fetcher: typeof fetch = fetch, manualVersion?: string) {
  let primary: Feed | undefined;
  const failures: string[] = [];
  for (const [i, url] of sources.entries()) {
    try {
      const response = await request(url, AbortSignal.timeout(primary ? 2000 : 12000), fetcher);
      const chunks: Uint8Array[] = [];
      let length = 0;
      for await (const chunk of response.body) {
        length += chunk.length;
        if (length > maxFeed) throw new UpdateFailure("版本清单过大");
        chunks.push(chunk);
      }
      try {
        const feed = parseFeed(JSON.parse(Buffer.concat(chunks).toString()));
        // A successful but stale site deployment can lag the public Release.
        if (i === 0 && manualVersion && !newer(feed.version, manualVersion)) {
          primary = feed;
          continue;
        }
        return primary && !newer(feed.version, primary.version) ? primary : feed;
      } catch {
        throw new UpdateFailure("版本清单格式异常");
      }
    } catch (error) {
      failures.push((i ? "GitHub" : "官网") + " · " + describeUpdateFailure(error));
    }
  }
  if (primary) return primary;
  throw new UpdateFailure(failures.join("\n"));
}

export async function receiveImage(
  feed: Feed,
  path: string,
  signal: AbortSignal,
  progress: (bytes: number) => void,
  fetcher: typeof fetch = fetch,
) {
  let offset = (await stat(path).catch(() => null))?.size ?? 0;
  if (offset === feed.size) return;
  if (offset > feed.size) offset = 0;
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(600000)]);
  const url = feed.urls[0];
  if (!url) throw new UpdateFailure("缺少下载地址");
  let response = await request(url, timeout, fetcher, offset);
  if (
    response.status === 206 &&
    response.headers.get("content-range") !==
      "bytes " + offset + "-" + (feed.size - 1) + "/" + feed.size
  ) {
    await response.body?.cancel();
    response = await request(url, timeout, fetcher);
  }
  if (response.status === 200) offset = 0;
  const file = await open(
    path,
    constants.O_NOFOLLOW |
      constants.O_WRONLY |
      (offset ? constants.O_APPEND : constants.O_CREAT | constants.O_TRUNC),
    0o600,
  );
  try {
    progress(offset);
    for await (const chunk of response.body) {
      signal.throwIfAborted();
      offset += chunk.length;
      if (offset > feed.size) {
        await rm(path, { force: true });
        throw new UpdateFailure("更新包大小异常");
      }
      await file.writeFile(chunk);
      progress(offset);
    }
    if (offset !== feed.size) throw new UpdateFailure("下载中断");
  } finally {
    await file.close();
  }
}
export async function verifyDigest(feed: Feed, path: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  if ("sha256:" + hash.digest("hex") !== feed.sha) throw new UpdateFailure("更新包不完整");
}
