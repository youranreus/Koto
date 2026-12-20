import { useLayoutEffect, useRef, useState } from "react";
import type { View } from "../access.ts";

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
function replaySuffix(visible: string, authoritative: string) {
  if (!authoritative.startsWith(visible)) return "";
  // The next chunk can finish the last visible grapheme. Complete it in
  // place, then animate only the entirely new graphemes.
  const segments = segmenter.segment(authoritative);
  const boundary = visible.length ? segments.containing(visible.length - 1) : undefined;
  const offset = boundary ? boundary.index + boundary.segment.length : 0;
  return authoritative.slice(offset);
}

export function replaySegments(visible: string, authoritative: string) {
  return Array.from(segmenter.segment(replaySuffix(visible, authoritative)), (s) => s.segment);
}

type Row = View["rows"][number];
const key = (row: Row) => row.id.replace(/:reply:\d+$/, ":reply");
function contents(rows: View["rows"]) {
  const parts = new Map<string, string>();
  for (const row of rows)
    if (row.kind === "assistant" || row.id.endsWith(":thinking"))
      parts.set(key(row), (parts.get(key(row)) ?? "") + row.text);
  return parts;
}

// Only delay recovered text. Controls and the directory always use the latest view.
export class VisibleReplay {
  private previous = new Map<string, string>();
  private target = "";
  private recovering = false;
  private playing = false;
  private seen = false;
  private lastRevision = -1;
  private backlog = new Map<
    string,
    { text: string; ends: number[]; start: number; prefix: number }
  >();
  project(
    view: Pick<
      View,
      "rows" | "revision" | "machineId" | "sessionId" | "sessionEpoch" | "connected" | "detail"
    >,
  ) {
    const target = JSON.stringify([view.machineId, view.sessionId, view.sessionEpoch]);
    if (target !== this.target) {
      this.target = target;
      this.lastRevision = -1;
      this.previous.clear();
      this.backlog.clear();
      this.seen = this.recovering = this.playing = false;
    }
    if (!view.connected || view.detail !== "ready") {
      if (this.seen) this.recovering = true;
      else if (view.rows.length) {
        this.previous = contents(view.rows);
        this.seen = true;
        this.recovering = true;
      }
      if (!this.recovering || !this.seen) return { rows: view.rows, playing: false };
      return { rows: this.crop(view.rows), playing: false };
    }
    if (view.revision !== this.lastRevision) {
      this.lastRevision = view.revision;
      const full = contents(view.rows);
      if (!this.recovering && !this.playing) {
        this.previous = full;
      } else {
        for (const [id, text] of full) {
          const last = this.previous.get(id) ?? "";
          if (last === text) {
            this.backlog.delete(id);
            continue;
          }
          const pending = this.backlog.get(id);
          if (pending?.text === text) continue;
          if (pending && text.startsWith(pending.text)) {
            // The last queued grapheme can still absorb a modifier or a ZWJ.
            pending.ends.pop();
            let end = pending.ends.at(-1) ?? pending.prefix;
            for (const part of segmenter.segment(text.slice(end))) {
              end += part.segment.length;
              pending.ends.push(end);
            }
            pending.text = text;
            continue;
          }
          const suffix = replaySuffix(last, text);
          if (!suffix.length) {
            this.previous.set(id, text);
            this.backlog.delete(id);
            continue;
          }
          const prefix = text.length - suffix.length;
          this.backlog.set(id, {
            text,
            prefix,
            ends: Array.from(
              segmenter.segment(suffix),
              ({ index, segment }) => prefix + index + segment.length,
            ),
            start: 0,
          });
        }
        for (const id of this.backlog.keys()) if (!full.has(id)) this.backlog.delete(id);
      }
      this.seen = true;
      this.recovering = false;
    }
    const next = this.backlog.entries().next().value;
    if (next) {
      const [id, entry] = next;
      entry.start = Math.min(entry.ends.length, entry.start + Math.ceil(entry.ends.length / 36));
      this.previous.set(id, entry.text.slice(0, entry.ends[entry.start - 1]));
      if (entry.start === entry.ends.length) this.backlog.delete(id);
    }
    this.playing = this.backlog.size > 0;
    return { rows: this.playing ? this.crop(view.rows) : view.rows, playing: this.playing };
  }
  private crop(rows: View["rows"]) {
    const remaining = new Map(this.previous);
    const shown: Row[] = [];
    let cut = false;
    for (const row of rows) {
      // Keep local echo independent of the replay cursor. Approval controls
      // and session state live outside the transcript and remain current.
      if (cut && row.id !== "pending") continue;
      if (row.kind !== "assistant" && !row.id.endsWith(":thinking")) {
        shown.push(row);
        continue;
      }
      const id = key(row);
      const visible = remaining.get(id) ?? "";
      remaining.set(id, visible.slice(row.text.length));
      if (visible) shown.push({ ...row, text: row.text.slice(0, visible.length) });
      if (visible.length < row.text.length && this.backlog.has(id)) cut = true;
    }
    return shown;
  }
}

export function useVisibleReplay(input: View | undefined) {
  const projection = useRef(new VisibleReplay());
  const [current, setCurrent] = useState<View>();
  useLayoutEffect(() => {
    if (!input) {
      setCurrent(undefined);
      return;
    }
    let frame = 0;
    const update = () => {
      const { rows, playing } = projection.current.project(input);
      setCurrent(playing || rows !== input.rows ? { ...input, rows, replaying: playing } : input);
      if (playing) frame = requestAnimationFrame(update);
    };
    update();
    return () => cancelAnimationFrame(frame);
  }, [input]);
  return current;
}
