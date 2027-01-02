import { createRequire } from "node:module";
import type { IncrementalTokenCounter } from "gpt-tokenizer/encoding/o200k_base";
import type { HarnessTelemetryUpdate } from "./adapter.ts";

interface Point {
  ms: number;
  tokens: number;
}

function credible(ms: number, count: number) {
  return ms >= 100 && count > 0 && count <= ms * 10;
}

interface Request {
  started: number | undefined;
  burst: Point[];
  invalid?: boolean;
  published?: boolean;
  window: Point[];
  counter?: IncrementalTokenCounter;
  estimated?: boolean;
  first?: Point;
  last?: Point;
}

export class GenerationSampler {
  static forStream(
    publish: ((update: HarnessTelemetryUpdate) => void) | undefined,
    model?: string,
  ) {
    if (!publish) return;
    const sampler = new GenerationSampler((update) => {
      // A turn starts empty. Only clear a reading if we previously showed one.
      if (update.generationSpeed || Number.isFinite(sampler.lastPublished)) publish(update);
    });
    sampler.model = model;
    // Resolve the vocabulary before sending the prompt so cold loading cannot skew arrival times.
    if (model) sampler.startRequest(undefined, model);
    return sampler;
  }

  private model: string | undefined;
  private request: Request | undefined;
  private firstRequest = true;
  private ttftMs: number | undefined;
  private generationMs = 0;
  private outputTokens = 0;

  private lastPublished = -Infinity;
  private estimated = false;
  private readonly publish: (update: HarnessTelemetryUpdate) => void;
  private readonly now: () => number;

  constructor(publish: (update: HarnessTelemetryUpdate) => void, now = () => performance.now()) {
    this.now = now;
    this.publish = publish;
  }

  startRequest(started?: number, model?: string, ttftMs?: number) {
    this.endRequest();
    this.request = { started, window: [], burst: [] };
    if (this.firstRequest && ttftMs !== undefined && Number.isFinite(ttftMs) && ttftMs >= 0)
      this.ttftMs = ttftMs;
    if (model && /^(?:gpt-(?:4o|4\.1|5)|o[134]|codex-mini)(?:[-.]|$)/i.test(model)) {
      try {
        // Keep the literal require for esbuild's CJS bundle and resolve from this file in Node ESM.
        const tokenizer: typeof import("gpt-tokenizer/encoding/o200k_base") =
          typeof require === "function"
            ? require("gpt-tokenizer/encoding/o200k_base")
            : createRequire(import.meta.url)("gpt-tokenizer/encoding/o200k_base");
        this.request.counter = tokenizer.createIncrementalCounter({ disallowedSpecial: new Set() });
      } catch {
        // Native counts remain usable when the optional estimate is unavailable.
      }
    }
  }

  output(text: string, nativeCount?: number) {
    if (!text) return;
    if (!this.request) this.startRequest(undefined, this.model);
    const r = this.request;
    if (!r || r.invalid) return;
    const msNow = this.now();
    let tokens = nativeCount;
    if (tokens === undefined && r.counter) {
      try {
        tokens = r.counter.append(text);
      } catch {
        return this.invalidate(r);
      }
    }
    if (tokens === undefined) return;
    this.observe(tokens, nativeCount === undefined, msNow);
  }

  observe(tokens: number, estimated: boolean, msNow = this.now()) {
    if (!this.request) this.startRequest();
    const r = this.request;
    if (!r || r.invalid) return;
    r.estimated ??= estimated;
    if (!estimated && !r.estimated && tokens === r.last?.tokens) return;
    // Keep the count *before* each batch to include the oldest increment.
    while (r.burst[0] && msNow - r.burst[0].ms > 10) r.burst.shift();
    const oldest = r.burst[0];
    if (
      r.estimated !== estimated ||
      (oldest && tokens - oldest.tokens > 128) ||
      !Number.isSafeInteger(tokens) ||
      tokens <= 0 ||
      (r.last &&
        ((!r.estimated && tokens < r.last.tokens) ||
          tokens - r.last.tokens > Math.max(128, (msNow - r.last.ms) * 10)))
    ) {
      this.invalidate(r);
      return;
    }
    if (r.last) r.burst.push({ ms: msNow, tokens: r.last.tokens });
    r.last = { ms: msNow, tokens };
    r.window.push(r.last);
    while (r.window[0] && r.window[0].ms < r.last.ms - 3000) r.window.shift();
    if (!r.first) {
      r.first = r.last;
      if (this.firstRequest && r.started !== undefined) this.ttftMs = r.first.ms - r.started;
      return;
    }
    const ms = r.last.ms - r.first.ms;
    const count = tokens - r.first.tokens;
    const from = r.window[0];
    if (!from || !credible(r.last.ms - from.ms, tokens - from.tokens) || !credible(ms, count))
      return;
    if (msNow - this.lastPublished < 250) return;
    r.published = true;
    this.lastPublished = msNow;
    const tps = ((tokens - from.tokens) * 1000) / (r.last.ms - from.ms);
    this.publish({
      generationSpeed: this.snapshot(this.generationMs + ms, this.outputTokens + count, tps),
    });
  }

  endRequest(tokens?: number) {
    const r = this.request;
    if (!r) return;
    this.firstRequest = false;
    this.request = undefined;
    if (r.invalid || !r.first || !r.last) return;
    const ms = r.last.ms - r.first.ms;
    // An authoritative correction is only usable with an authoritative first batch.
    const total =
      !r.estimated && tokens !== undefined && Number.isSafeInteger(tokens) && tokens > 0
        ? tokens
        : r.last.tokens;
    const count = total - r.first.tokens;
    if (!credible(ms, count)) return this.invalidate(r);
    this.estimated ||= !!r.estimated;
    this.generationMs += ms;
    this.outputTokens += count;
  }

  private invalidate(r: Request) {
    r.invalid = true;
    if (r.published) this.publish({ generationSpeed: this.summary() });
  }

  private summary() {
    return this.generationMs
      ? this.snapshot(
          this.generationMs,
          this.outputTokens,
          (this.outputTokens * 1000) / this.generationMs,
          this.estimated,
        )
      : null;
  }

  private snapshot(
    generationMs: number,
    outputTokens: number,
    tps: number,
    estimated = this.estimated || !!this.request?.estimated,
  ) {
    return {
      tps,
      generationMs,
      outputTokens,
      ...(this.ttftMs !== undefined ? { ttftMs: this.ttftMs } : {}),
      estimated,
    };
  }

  finish() {
    this.endRequest();
    this.publish({
      generationSpeedFinal: true,
      generationSpeed: this.summary(),
    });
  }
}
