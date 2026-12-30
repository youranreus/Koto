import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { newer } from "./update.ts";
import { type Feed, parseFeed, type UpdateState } from "./update-feed.ts";
import { bundleFiles } from "./update-fs.ts";
import { verifyImage } from "./update-macos.ts";
import { prepareBundles } from "./update-preparation.ts";
import {
  describeUpdateFailure,
  readFeed,
  receiveImage,
  UpdateFailure,
  verifyDigest,
} from "./update-source.ts";

const interval = 6 * 3600000;
export function createUpdates(
  root: string,
  installed: string,
  notify: (state: UpdateState) => void,
  automaticAllowed: boolean,
  arch: string = process.arch,
  prepare: typeof prepareBundles = prepareBundles,
) {
  const directory = join(root, "downloads");
  const storage = join(directory, "updates.json");
  const image = (feed: Feed) => join(directory, feed.sha.slice(7) + ".dmg");
  let timing = { verifyMs: 0, prepareMs: 0 };
  let inspector: Awaited<ReturnType<typeof prepareBundles>> | undefined;
  function remove(feed: Feed) {
    try {
      rmSync(image(feed), { force: true });
    } catch {
      /* Orphaned cache, never used as authorization. */
    }
    void bundleFiles
      .rm(image(feed) + ".prepared", { force: true, recursive: true })
      .catch(() => {});
  }
  const state: UpdateState = {
    installed,
    automatic: true,
    checked: 0,
    skipped: "",
    latest: null,
    ready: null,
    partial: null,
    completed: null,
    checking: false,
    stage: "idle",
    bytes: 0,
    rate: 0,
    error: "",
    detail: "",
  };
  let restarted: Feed | null = null;
  const compatible = (feed: Feed) => feed.arch === arch && newer(feed.version, installed);
  try {
    const saved = JSON.parse(readFileSync(storage, "utf8"));
    state.automatic = saved.automatic !== false;
    if (Number.isSafeInteger(saved.checked) && saved.checked <= Date.now())
      state.checked = saved.checked;
    if (typeof saved.skipped === "string") state.skipped = saved.skipped;
    for (const key of ["latest", "ready", "partial"] as const) {
      if (!saved[key]) continue;
      const feed = parseFeed(saved[key]);
      if (key === "ready" && feed.version === installed) restarted = feed;
      if (!compatible(feed)) {
        if (key !== "latest") remove(feed);
        continue;
      }
      if (key === "latest" || existsSync(image(feed))) state[key] = feed;
    }
    if (state.ready && statSync(image(state.ready)).size !== state.ready.size) {
      remove(state.ready);
      state.ready = null;
    }
    if (state.partial) state.bytes = statSync(image(state.partial)).size;
  } catch {
    /* A missing or invalid cache cannot authorize installation. */
  }
  function publish(save = false) {
    if (save) {
      try {
        mkdirSync(directory, { recursive: true, mode: 0o700 });
        const { automatic, checked, skipped, latest, ready, partial } = state;
        writeFileSync(
          storage + ".tmp",
          JSON.stringify({
            automatic,
            checked,
            skipped,
            latest,
            ready: ready ?? state.preparing ?? null,
            partial,
          }),
          { mode: 0o600 },
        );
        renameSync(storage + ".tmp", storage);
      } catch {
        state.error = "无法保存更新状态，请检查存储空间。";
      }
    }
    notify(state);
  }
  let timer: NodeJS.Timeout | undefined;
  let retry = 60000;
  function schedule(ms: number) {
    clearTimeout(timer);
    if (automaticAllowed && state.automatic) timer = setTimeout(() => void check(false), ms);
  }
  schedule(Math.max(30000, state.checked + interval - Date.now()));
  let checking: Promise<boolean> | undefined;
  function check(manual = true) {
    if (checking) return checking;
    state.checking = true;
    publish();
    checking = readFeed(fetch, manual ? installed : undefined)
      .then((feed) => {
        state.checked = Date.now();
        if (compatible(feed) && (!state.latest || !newer(state.latest.version, feed.version)))
          state.latest = feed;
        if (!state.partial && state.stage === "idle") {
          state.error = "";
          state.detail = "";
        }
        retry = 60000;
        schedule(interval);
        return true;
      })
      .catch((error) => {
        state.detail = describeUpdateFailure(error);
        schedule(retry);
        retry = Math.min(interval, retry * 2);
        return false;
      })
      .finally(() => {
        state.checking = false;
        checking = undefined;
        publish(true);
      });
    return checking;
  }
  let controller: AbortController | undefined;
  // Authorization belongs only to this download. Never restore it from disk.
  let installAfterDownload = false;
  async function verify(feed: Feed, signal: AbortSignal, reuse: boolean) {
    const path = image(feed);
    const started = Date.now();
    const results = await Promise.allSettled([verifyDigest(feed, path), verifyImage(path)]);
    for (const result of results) if (result.status === "rejected") throw result.reason;
    signal.throwIfAborted();
    const verified = Date.now();
    const inspect = await prepare(feed, path, signal, reuse);
    signal.throwIfAborted();
    timing = {
      verifyMs: verified - started,
      prepareMs: Date.now() - verified,
    };
    return inspect;
  }
  async function restore(feed: Feed) {
    const task = new AbortController();
    controller = task;
    state.stage = "verify";
    state.preparing = feed;
    try {
      inspector = await verify(feed, task.signal, true);
      state.ready = feed;
    } catch {
      if (!task.signal.aborted) state.error = "无法准备更新，请重新下载。";
      if (task.signal.aborted) remove(feed);
      else if (!state.partial) state.partial = feed;
    } finally {
      delete state.preparing;
      controller = undefined;
      state.stage = "idle";
      publish(true);
    }
  }
  const savedReady = state.ready;
  if (savedReady) state.ready = null;
  const restoring = savedReady ? restore(savedReady) : Promise.resolve();
  async function download(feed: Feed) {
    const task = new AbortController();
    controller = task;
    installAfterDownload = true;
    const signal = task.signal;
    const path = image(feed);
    state.stage = "download";
    state.error = "";
    state.detail = "";
    state.rate = 0;
    try {
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      if (state.partial && state.partial.sha !== feed.sha) remove(state.partial);
      state.partial = feed;
      state.bytes = 0;
      publish(true);
      for (let attempt = 0; ; attempt++) {
        let last = 0,
          start = 0;
        try {
          await receiveImage(feed, path, signal, (bytes) => {
            const now = Date.now();
            if (!start || now - start >= 300 || bytes === feed.size) {
              state.rate = start
                ? Math.max(0, ((bytes - last) * 1000) / Math.max(1, now - start))
                : 0;
              state.bytes = last = bytes;
              start = now;
              publish();
            }
          });
          break;
        } catch (error) {
          if (attempt >= 3 || signal.aborted) throw error;
          await delay(1000 * 2 ** attempt, undefined, { signal });
        }
      }
      signal.throwIfAborted();
      state.stage = "verify";
      publish();
      const checked = await verify(feed, signal, false);
      if (state.ready && state.ready.sha !== feed.sha) remove(state.ready);
      inspector = checked;
      state.ready = feed;
      state.partial = null;
      return installAfterDownload;
    } catch (error) {
      if (signal.aborted || state.stage === "verify") {
        state.partial = null;
        state.bytes = 0;
        remove(feed);
      }
      if (!signal.aborted) {
        const noSpace = error instanceof Error && "code" in error && error.code === "ENOSPC";
        const verifying = state.stage === "verify";
        state.error = noSpace
          ? "存储空间不足，请腾出空间后重试。"
          : verifying
            ? "无法验证或准备更新，请重试。"
            : "下载中断，请重试。";
        if (noSpace) state.detail = describeUpdateFailure(error);
        else if (!verifying) state.detail = "GitHub · " + describeUpdateFailure(error);
        else state.detail = error instanceof UpdateFailure ? error.message : "更新包验证或展开失败";
      }
      return false;
    } finally {
      installAfterDownload = false;
      controller = undefined;
      state.stage = "idle";
      publish(true);
    }
  }
  return {
    state,
    image,
    restoring,
    get timing() {
      return timing;
    },
    inspect(path: string, cachedOnly = false) {
      if (!inspector) throw Error();
      return inspector(path, cachedOnly);
    },
    check,
    automatic(value: boolean) {
      state.automatic = value;
      schedule(Math.max(0, state.checked + interval - Date.now()));
      publish(true);
    },
    skip(version: string) {
      if (state.latest?.version !== version) throw Error();
      state.skipped = version;
      publish(true);
    },
    download(version: string, resume: boolean) {
      const feed = resume ? state.partial : state.latest;
      if (
        !feed ||
        feed.version !== version ||
        state.stage !== "idle" ||
        feed.version === state.ready?.version
      )
        throw Error();
      state.skipped = "";
      return download(feed);
    },
    background() {
      installAfterDownload = false;
    },
    cancel() {
      controller?.abort();
    },
    confirmRestart() {
      if (!restarted) return false;
      state.completed = restarted;
      restarted = null;
      publish(true);
      return true;
    },
    discardReady() {
      const ready = state.ready;
      state.ready = null;
      if (ready) remove(ready);
      publish(true);
    },
    installing(value: boolean) {
      state.stage = value ? "install" : "idle";
      publish();
    },
  };
}
