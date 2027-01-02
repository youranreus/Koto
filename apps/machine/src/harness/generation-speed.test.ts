import { expect, test } from "vitest";
import type { HarnessTelemetryUpdate } from "./adapter.ts";
import { GenerationSampler } from "./generation-speed.ts";

function sampleTurn() {
  let now = 0;
  const updates: HarnessTelemetryUpdate[] = [];
  const sampler = new GenerationSampler(
    (update) => updates.push(update),
    () => now,
  );
  return {
    sampler,
    updates,
    at(ms: number) {
      now = ms;
    },
  };
}

test("扣除首批输出，空事件和末尾用量不参与计时", () => {
  const { sampler, updates, at } = sampleTurn();
  sampler.startRequest(0);
  at(100);
  sampler.output("", 0);
  at(1200);
  sampler.output("first", 20);
  at(3200);
  sampler.output("last", 120);
  at(4500);
  sampler.endRequest(120);
  sampler.finish();
  expect(updates.at(-1)).toEqual({
    generationSpeedFinal: true,
    generationSpeed: {
      tps: 50,
      outputTokens: 100,
      generationMs: 2000,
      ttftMs: 1200,
      estimated: false,
    },
  });
});

test("工具执行时冻结，跨请求按生成时长加权，后续请求不能补首次等待", () => {
  const { sampler, updates, at } = sampleTurn();
  sampler.startRequest();
  sampler.output("first", 20);
  at(2000);
  sampler.output("last", 120);
  sampler.endRequest();
  at(32000);
  sampler.startRequest(31000);
  sampler.output("next", 10);
  expect(updates.at(-1)?.generationSpeed?.tps).toBe(50);
  at(35000);
  sampler.output("done", 310);
  expect(updates.at(-1)?.generationSpeed?.tps).toBe(100);
  sampler.finish();
  expect(updates.at(-1)?.generationSpeed).toEqual({
    tps: 80,
    outputTokens: 400,
    generationMs: 5000,
    estimated: false,
  });
});

test("生成中仅使用最近三秒，结束时保留更早的有效输出", () => {
  const { sampler, updates, at } = sampleTurn();
  sampler.startRequest(0);
  sampler.output("a", 2);
  at(2000);
  sampler.output("b", 22);
  at(5000);
  sampler.output("c", 322);
  expect(updates.at(-1)?.generationSpeed?.tps).toBe(100);
  sampler.finish();
  expect(updates.at(-1)?.generationSpeed?.tps).toBe(64);
});

test("单批、短窗口、异常速度、缓冲突发和累计计数回退都不提供读数", () => {
  for (const batches of [
    [[0, 10]],
    [
      [0, 10],
      [50, 12],
    ],
    [
      [0, 10],
      [200, 3010],
    ],
    [
      [0, 10],
      [1000, 11],
      [1010, 211],
    ],
    [
      [0, 10],
      [2000, 9],
    ],
  ] as const) {
    const { sampler, updates, at } = sampleTurn();
    sampler.startRequest();
    for (const [time, count] of batches) {
      at(time);
      sampler.output("chunk", count);
    }
    sampler.finish();
    expect(updates.at(-1)?.generationSpeed).toBeNull();
  }
});

test("未指定模型时也能增量分词，扣除首批并跨分块处理未完成的单词", () => {
  const { sampler, updates, at } = sampleTurn();
  sampler.output("hello");
  at(500);
  sampler.output(" wor");
  at(1000);
  sampler.output("ld!");
  expect(updates[0]?.generationSpeed?.estimated).toBe(true);
  sampler.finish();
  expect(updates.at(-1)?.generationSpeed).toEqual({
    tps: 2,
    outputTokens: 2,
    generationMs: 1000,
    estimated: true,
  });
});

test("实时读数最多每 250 毫秒一次，结束仍立即发出最终统计", () => {
  const { sampler, updates, at } = sampleTurn();
  sampler.startRequest();
  sampler.output("a", 1);
  at(200);
  sampler.output("b", 5);
  at(300);
  sampler.output("c", 7);
  sampler.finish();
  expect(updates.map((u) => u.generationSpeed?.outputTokens)).toEqual([4, 6]);
});

test("不同来源的计数不能直接相减，原生首批和末批可用于同范围校正", () => {
  const { sampler, updates, at } = sampleTurn();
  sampler.startRequest();
  sampler.output("hello");
  at(1000);
  sampler.output(" world", 100);
  sampler.endRequest();
  sampler.startRequest();
  sampler.output("first", 20);
  at(3000);
  sampler.output("last", 119);
  sampler.endRequest(120);
  sampler.finish();
  expect(updates.at(-1)?.generationSpeed).toEqual({
    tps: 50,
    outputTokens: 100,
    generationMs: 2000,
    estimated: false,
  });
});

test("大量小分块集中在同一时刻到达时丢弃缓冲样本", () => {
  const { sampler, updates, at } = sampleTurn();
  sampler.output("a", 1);
  at(1000);
  for (let count = 2; count <= 250; count++) sampler.output("b", count);
  sampler.finish();
  expect(updates.at(-1)?.generationSpeed).toBeNull();
});

test("累计计数回退时立即撤回实时读数，保留先前有效段", () => {
  const { sampler, updates, at } = sampleTurn();
  sampler.output("a", 1);
  at(1000);
  sampler.output("b", 11);
  sampler.output("c", 9);
  expect(updates.at(-1)).toEqual({ generationSpeed: null });

  sampler.startRequest();
  sampler.output("a", 1);
  at(2000);
  sampler.output("b", 21);
  const valid = updates.at(-1);
  sampler.startRequest();
  sampler.observe(1, true);
  at(3000);
  sampler.observe(31, true);
  expect(updates.at(-1)?.generationSpeed?.tps).toBe(30);
  sampler.observe(32, false);
  expect(updates.at(-1)).toEqual(valid);
});

test("10 毫秒滑窗包含窗内第一批增量，突发时立即撤回并丢弃该段", () => {
  const { sampler, updates } = sampleTurn();
  sampler.observe(1, false, 0);
  sampler.observe(101, false, 1000);
  expect(updates.at(-1)?.generationSpeed?.tps).toBe(100);
  sampler.observe(201, false, 1001);
  expect(updates.at(-1)).toEqual({ generationSpeed: null });
  sampler.finish();
  expect(updates.at(-1)?.generationSpeed).toBeNull();
});

test("SDK 的思考计数与同块文本重复时只采用 SDK 计数", () => {
  const { sampler, updates, at } = sampleTurn();
  sampler.observe(20, true);
  sampler.output("hello");
  at(1000);
  sampler.observe(40, true);
  sampler.output(" world!");
  sampler.endRequest();
  sampler.output("hello");
  at(2000);
  sampler.output(" world!");
  sampler.finish();
  expect(updates.at(-1)?.generationSpeed).toEqual({
    tps: 11,
    outputTokens: 22,
    generationMs: 2000,
    estimated: true,
  });
});
