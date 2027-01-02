import {
  createIncrementalCounter,
  type IncrementalTokenCounter,
} from "gpt-tokenizer/encoding/o200k_base";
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
  burstStart?: Point;
  invalid?: boolean;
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
    this.request = { started, window: [] };
    if (this.firstRequest && ttftMs !== undefined && Number.isFinite(ttftMs) && ttftMs >= 0)
      this.ttftMs = ttftMs;
    if (model && /^(?:gpt-(?:4o|4\.1|5)|o[134]|codex-mini)(?:[-.]|$)/i.test(model)) {
      this.request.counter = createIncrementalCounter({ disallowedSpecial: new Set() });
    }
  }

  output(text: string, nativeCount?: number) {
    if (!text) return;
    if (!this.request) this.startRequest(undefined, this.model);
    const r = this.request;
    if (!r || r.invalid) return;
    const msNow = this.now();
    const tokens = nativeCount ?? r.counter?.append(text);
    if (tokens === undefined) return;
    this.observe(tokens, nativeCount === undefined, msNow);
  }

  observe(tokens: number, estimated: boolean, msNow = this.now()) {
    if (!this.request) this.startRequest();
    const r = this.request;
    if (!r || r.invalid) return;
    r.estimated ??= estimated;
    if (
      r.estimated !== estimated ||
      (r.burstStart && msNow - r.burstStart.ms <= 10 && tokens - r.burstStart.tokens > 128) ||
      !Number.isSafeInteger(tokens) ||
      tokens <= 0 ||
      (r.last &&
        ((!r.estimated && tokens < r.last.tokens) ||
          tokens - r.last.tokens > Math.max(128, (msNow - r.last.ms) * 10)))
    ) {
      r.invalid = true;
      return;
    }
    if (!r.estimated && tokens === r.last?.tokens) return;
    r.last = { ms: msNow, tokens };
    if (!r.burstStart || msNow - r.burstStart.ms > 10) r.burstStart = r.last;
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
    if (!credible(ms, count)) return;
    this.estimated ||= !!r.estimated;
    this.generationMs += ms;
    this.outputTokens += count;
  }

  private snapshot(generationMs: number, outputTokens: number, tps: number) {
    return {
      tps,
      generationMs,
      outputTokens,
      ...(this.ttftMs !== undefined ? { ttftMs: this.ttftMs } : {}),
      estimated: this.estimated || !!this.request?.estimated,
    };
  }

  finish() {
    this.endRequest();
    this.publish({
      generationSpeedFinal: true,
      generationSpeed: !this.generationMs
        ? null
        : this.snapshot(
            this.generationMs,
            this.outputTokens,
            (this.outputTokens * 1000) / this.generationMs,
          ),
    });
  }
}
