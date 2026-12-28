import { newer } from "./update.ts";

export type Notes = { version: string; date: string; notes: string };
export type Feed = Notes & {
  size: number;
  sha: string;
  arch: string;
  urls: string[];
  history: Notes[];
};
export const repository = "https://github.com/youranreus/Koto/releases";
export const website = "https://koto-app.imouto.tech";
export const sources = [
  website + "/updates/latest.json",
  repository + "/latest/download/latest.json",
];
export const assetUrl = (version: string, arch: string) =>
  repository + "/download/v" + version + "/KotoMac-" + arch + ".dmg";
export const maxFeed = 1024 * 1024;

function note(value: unknown): Notes {
  const item = value as Notes;
  if (
    !item ||
    typeof item.version !== "string" ||
    !newer(item.version, "0.0.0") ||
    typeof item.date !== "string" ||
    !Number.isFinite(Date.parse(item.date)) ||
    typeof item.notes !== "string" ||
    !item.notes.trim()
  )
    throw Error("版本说明异常");
  return { version: item.version, date: item.date, notes: item.notes };
}
export function parseFeed(value: unknown): Feed {
  const item = value as Feed;
  const latest = note(item);
  if (
    item.arch !== "arm64" ||
    !Number.isSafeInteger(item.size) ||
    item.size <= 0 ||
    item.size > 4 * 1024 ** 3 ||
    typeof item.sha !== "string" ||
    !/^sha256:[a-f0-9]{64}$/.test(item.sha) ||
    !Array.isArray(item.urls) ||
    !item.urls.includes(assetUrl(latest.version, item.arch)) ||
    !Array.isArray(item.history)
  )
    throw Error("版本清单异常");
  let last = latest.version;
  const history = item.history.map((value) => {
    const n = note(value);
    if (!newer(last, n.version)) throw Error("版本顺序异常");
    last = n.version;
    return n;
  });
  // Only built-in origins can be selected, even if a future feed advertises more mirrors.
  return {
    ...latest,
    arch: item.arch,
    size: item.size,
    sha: item.sha,
    urls: [assetUrl(latest.version, item.arch)],
    history,
  };
}
export type UpdateState = {
  installed: string;
  automatic: boolean;
  checked: number;
  skipped: string;
  latest: Feed | null;
  ready: Feed | null;
  preparing?: Feed;
  partial: Feed | null;
  completed: Feed | null;
  checking: boolean;
  stage: "idle" | "download" | "verify" | "install";
  bytes: number;
  rate: number;
  error: string;
  detail: string;
};
export const updateCommands = [
  "check",
  "local",
  "enable",
  "disable",
  "skip",
  "download",
  "resume",
  "background",
  "cancel",
  "install",
  "history",
] as const;
export type UpdateCommand = (typeof updateCommands)[number];
export const updateChannel = "koto:updates";
