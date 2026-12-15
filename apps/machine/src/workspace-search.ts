import { constants } from "node:fs";
import { open, opendir, realpath } from "node:fs/promises";
import { join } from "node:path";
import type {
  ProjectSearchCancelParams,
  ProjectSearchParams,
  ProjectSearchResult,
} from "@koto/protocol";
import { createKotoError, KotoTransportError, MAX_TEXT_FRAME_BYTES } from "@koto/transport";

const maxMatches = 200;
const maxLine = 4096;

function key({ projectId, sessionId, searchId }: ProjectSearchCancelParams) {
  return JSON.stringify([projectId, sessionId, searchId]);
}

type Matches = ProjectSearchResult["matches"];

// Keep one bounded excerpt per matching line, including across UTF-8 block boundaries.
async function scan(
  path: string,
  absolute: string,
  query: string,
  signal: AbortSignal,
  limit: number,
) {
  const file = await open(
    absolute,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  const matches: Matches = [];
  try {
    if (!(await file.stat()).isFile()) return [];
    const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
    let line = 1;
    let prefix = "";
    let skippedBytes = 0;
    let lineByteOffset = 0;
    let excerpt: string | undefined;
    let partial = false;
    let afterCR = false;
    const bytes = Buffer.allocUnsafe(65536);
    while (!signal.aborted) {
      const { bytesRead } = await file.read(bytes);
      const chunk = bytes.subarray(0, bytesRead);
      if (chunk.includes(0)) return [];
      const decoded = decoder.decode(chunk, { stream: bytesRead > 0 });
      const text = (afterCR && decoded.startsWith("\n") ? decoded.slice(1) : decoded).replace(
        /\r\n?/g,
        "\n",
      );
      if (decoded) afterCR = decoded.endsWith("\r");
      let start = 0;
      while (start < text.length || !bytesRead) {
        const end = text.indexOf("\n", start);
        const whole = prefix + text.slice(start, end < 0 ? undefined : end);
        if (excerpt === undefined) {
          const offset = whole.indexOf(query);
          if (offset >= 0) {
            lineByteOffset = skippedBytes + Buffer.byteLength(whole.slice(0, offset));
            const from = Math.max(0, offset - 120);
            excerpt = whole.length > maxLine ? whole.slice(from, from + maxLine) : whole;
          }
        } else if (!partial) {
          excerpt = whole.slice(0, maxLine);
        }
        partial ||= whole.length > maxLine;
        if (end < 0 && bytesRead) {
          // Keep the overlap on a scalar boundary so byte counts survive split emoji.
          let cut = Math.max(0, whole.length - maxLine);
          if (cut && /[\uDC00-\uDFFF]/.test(whole.charAt(cut))) cut--;
          skippedBytes += Buffer.byteLength(whole.slice(0, cut));
          prefix = whole.slice(cut);
          break;
        }
        if (excerpt !== undefined) {
          matches.push({
            path,
            line,
            lineByteOffset,
            text: excerpt.toWellFormed(),
            partial,
          });
          if (matches.length >= limit) return matches;
        }
        if (!bytesRead) return matches;
        prefix = "";
        skippedBytes = 0;
        partial = false;
        excerpt = undefined;
        line++;
        start = end + 1;
      }
    }
    return [];
  } finally {
    await file.close();
  }
}

export class WorkspaceSearches {
  private readonly active = new Map<string, AbortController>();
  cancel(params: ProjectSearchCancelParams) {
    const job = this.active.get(key(params));
    job?.abort();
    return job !== undefined;
  }
  stop() {
    for (const job of this.active.values()) job.abort();
  }

  async run(
    { cwd, machineId }: { cwd: string; machineId: string },
    params: ProjectSearchParams,
  ): Promise<ProjectSearchResult> {
    const id = key(params);
    if (this.active.has(id))
      throw new KotoTransportError(createKotoError("conflict", "Duplicate search", false));
    const job = new AbortController();
    this.active.set(id, job);
    const { projectId, sessionId, searchId, mode, query } = params;
    const matches: Matches = [];
    const pending = [""];
    const needle = query.toLowerCase();
    let truncated = false;
    try {
      while (pending.length && !job.signal.aborted && matches.length < maxMatches) {
        const folder = pending.pop() ?? "";
        const directory = join(cwd, folder);
        try {
          if ((await realpath(directory)) !== directory) continue;
          for await (const entry of await opendir(directory)) {
            if (job.signal.aborted || matches.length >= maxMatches) break;
            const path = folder ? `${folder}/${entry.name}` : entry.name;
            if (entry.isDirectory()) {
              if (![".git", "node_modules", ".build", "DerivedData"].includes(entry.name))
                pending.push(path);
            } else if (entry.isFile()) {
              const absolute = join(cwd, path);
              try {
                if ((await realpath(absolute)) !== absolute) continue;
                if (mode === "name") {
                  if (path.toLowerCase().includes(needle)) matches.push({ path });
                } else {
                  matches.push(
                    ...(await scan(path, absolute, query, job.signal, maxMatches - matches.length)),
                  );
                }
              } catch (error) {
                if (!(error instanceof TypeError)) truncated = true;
              }
            }
          }
        } catch (error) {
          if (!folder) throw error;
          truncated = true;
        }
      }
      // A control character may occupy six bytes in JSON. Limit the encoded
      // excerpts too, leaving room for the RPC envelope and Hub forwarding.
      let budget = MAX_TEXT_FRAME_BYTES * 0.75;
      for (const [index, match] of matches.entries()) {
        budget -= Buffer.byteLength(JSON.stringify(match)) + 1;
        if (budget < 0) {
          matches.length = index;
          truncated = true;
          break;
        }
      }
      const cancelled = job.signal.aborted;
      return {
        projectId,
        sessionId,
        machineId,
        searchId,
        cancelled,
        matches: cancelled ? [] : matches,
        truncated: truncated || matches.length >= maxMatches,
      };
    } finally {
      this.active.delete(id);
    }
  }
}
