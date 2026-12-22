import { expect, it } from "vitest";
import { AntigravityHarnessAdapter } from "./antigravity-adapter.ts";
import { ClaudeHarnessAdapter, type ClaudeQueryFn } from "./claude-adapter.ts";
import { CodexHarnessAdapter } from "./codex-adapter.ts";
import { SubscriptionUsageCache } from "./subscription-usage.ts";

it("shares fresh windows, ignores old identities and marks failed refreshes stale", async () => {
  let now = 1000;
  const cache = new SubscriptionUsageCache(() => now);
  const windows = [{ id: "five_hour", usedPercent: 34 }];
  const first = cache.read("claude", "a", async () => windows);
  expect(
    await cache.read("claude", "b", async () => [{ ...windows[0]!, usedPercent: 9 }]),
  ).toMatchObject({ windows: [{ usedPercent: 9 }] });
  expect(await first).toEqual({ status: "hidden", windows: [] });
  const fail = async () => {
    throw Error();
  };
  expect(await cache.read("claude", "b", fail)).toMatchObject({
    status: "ready",
    windows: [{ usedPercent: 9 }],
  });
  now += 120000;
  expect(await cache.read("claude", "b", fail)).toMatchObject({
    status: "failed",
    updatedAt: 1000,
    windows: [{ usedPercent: 9 }],
  });
  expect(await cache.read("codex", "b", fail)).toEqual({ status: "failed", windows: [] });
});

it("reads both Antigravity groups and converts remaining fractions", async () => {
  const groups = ["Gemini Models", "Claude and GPT models"].map((name, i) => ({
    name,
    buckets: [
      {
        id: name,
        window: "weekly",
        remaining_fraction: i ? 1 : 0.36,
        reset_time: i ? "1970-01-01T00:00:00Z" : "2026-12-24T05:00:00Z",
      },
    ],
  }));
  const output = { status: "SUCCESS", command: { name: "usage", data: { groups } } };
  const adapter = new AntigravityHarnessAdapter({
    command: process.execPath,
    args: ["-e", `console.log(JSON.stringify(${JSON.stringify(output)}))`, "--"],
  });
  expect(await adapter.readSubscriptionUsage()).toMatchObject([
    {
      group: "Gemini",
      usedPercent: 64,
      windowDurationMins: 10080,
      resetsAt: "2026-12-24T05:00:00.000Z",
    },
    { group: "Claude 和 GPT", modelFamilies: ["claude", "gpt"], usedPercent: 0 },
  ]);
});

it("uses Claude SDK percentages without multiplying and tolerates missing API", async () => {
  const adapter = (supported: boolean) =>
    new ClaudeHarnessAdapter({
      queryFn: (() => ({
        accountInfo: async () => ({ email: "x", subscriptionType: "max" }),
        ...(supported
          ? {
              usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: async () => ({
                rate_limits: {
                  five_hour: { utilization: 0.5 },
                  seven_day_opus: { utilization: 35, resets_at: "2026-12-25T00:00:00Z" },
                },
              }),
            }
          : {}),
        close() {},
      })) as unknown as ClaudeQueryFn,
    });
  expect(await adapter(true).readSubscriptionUsage()).toMatchObject([
    { usedPercent: 0.5 },
    { group: "Opus", usedPercent: 35 },
  ]);
  await expect(adapter(false).readSubscriptionUsage()).rejects.toThrow();
});

it("reads Codex account limits with epoch reset and hides a changed login", async () => {
  const adapter = new CodexHarnessAdapter({
    command: process.execPath,
    args: [
      "-e",
      `
 require("readline").createInterface({input:process.stdin}).on("line",line=>{
 const {id,method}=JSON.parse(line);
 if(id==null)return;
 const result=method==="account/read"?{account:{type:"chatgpt",email:"current"}}:method==="account/rateLimits/read"?{rateLimits:{limitId:"internal-abc",primary:{usedPercent:74,windowDurationMins:300,resetsAt:1735689600}}}:{};
 console.log(JSON.stringify({id,jsonrpc:"2.0",result}));
 });
 `,
    ],
  });
  const usage = await adapter.readSubscriptionUsage({ email: "current" });
  expect(usage?.[0]?.group).toBeUndefined();
  expect(usage).toMatchObject([{ usedPercent: 74, resetsAt: "2025-01-01T00:00:00.000Z" }]);
  expect(await adapter.readSubscriptionUsage({ email: "other" })).toBeNull();
});

it("live updates survive slower reads and preserve unrelated windows", async () => {
  const cache = new SubscriptionUsageCache();
  await cache.read("claude", "a", async () => [{ id: "seven_day", usedPercent: 11 }]);
  const pending = cache.read(
    "claude",
    "a",
    async () => [{ id: "five_hour", usedPercent: 1 }],
    true,
  );
  cache.update("claude", "a", { limitId: "five_hour", primary: { usedPercent: 50 } });
  await pending;
  expect((await cache.read("claude", "a", async () => null)).windows).toMatchObject([
    { id: "seven_day", usedPercent: 11 },
    { id: "five_hour", usedPercent: 50 },
  ]);
});

it("fills missing periods from the pending read and expires independently of partial events", async () => {
  let now = 1000;
  const cache = new SubscriptionUsageCache(() => now);
  const pending = cache.read("claude", "a", async () => [
    { id: "five_hour", usedPercent: 10 },
    { id: "seven_day", usedPercent: 22 },
  ]);
  const event = { limitId: "five_hour", primary: { usedPercent: 50 } };
  cache.update("claude", "a", event);
  expect((await pending).windows).toEqual([
    { id: "five_hour", usedPercent: 50 },
    { id: "seven_day", usedPercent: 22 },
  ]);
  now += 59000;
  cache.update("claude", "a", event);
  now += 2000;
  expect((await cache.read("claude", "a", async () => null)).status).toBe("hidden");
});
