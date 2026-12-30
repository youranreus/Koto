import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it, vi } from "vitest";
import WebSocket from "ws";
import { deliver } from "../../pa/src/delivery.ts";
import { MindRelay } from "./mind-binding.ts";

it("pins CLI delivery to a paired chat, preserves turns and replays receipts after restart", async ({
  onTestFinished,
}) => {
  const home = mkdtempSync(join(tmpdir(), "pa-delivery-"));
  const file = join(home, "hub.db");
  let db = new DatabaseSync(file);
  const publish = vi.fn();
  let relay = new MindRelay(db, Date.now, publish);
  const server = createServer();
  server.on("upgrade", (req, socket, head) => relay.handleUpgrade(req, socket, head));
  onTestFinished(() => {
    relay.close();
    server.close();
    db.close();
    rmSync(home, { recursive: true, force: true });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw Error("no port");
  const url = `ws://127.0.0.1:${address.port}/mind`;
  const worker = new WebSocket(url);
  await once(worker, "open");
  worker.send(
    JSON.stringify({ type: "pair", code: relay.issue().code, adapter: "hermes", capabilities: [] }),
  );
  const { token, sessionId, bindingId } = JSON.parse(String((await once(worker, "message"))[0]));
  const request = {
    type: "deliver" as const,
    sessionId,
    bindingId,
    token,
    key: "diary:2026-12-30",
    text: "日记已完成",
  };
  mkdirSync(join(home, ".koto-pa"));
  writeFileSync(
    join(home, ".koto-pa", "connection.json"),
    JSON.stringify({ url, token, sessionId, bindingId }),
  );
  async function cli(key = request.key, text = request.text) {
    const child = spawn(
      process.execPath,
      ["apps/pa/src/cli.ts", "deliver", "--session", sessionId, "--key", key],
      { env: { HOME: home } },
    );
    let output = "";
    child.stdout.on("data", (chunk) => {
      output += chunk;
    });
    child.stdin.end(text);
    const [code] = await once(child, "close");
    expect(output).not.toContain(token);
    return { code, ...JSON.parse(output) };
  }
  for (const change of [
    { token: "0".repeat(64) },
    { bindingId: randomUUID() },
    { sessionId: randomUUID() },
  ])
    expect(await deliver(url, { ...request, ...change })).toEqual({ status: "denied" });
  expect(await cli("bad key")).toMatchObject({ code: 1, status: "invalid" });
  expect(relay.getMindSession({ sessionId }).messages).toEqual([]);
  const frames = vi.fn();
  worker.on("message", frames);
  const receipt = await cli();
  expect(receipt).toMatchObject({ code: 0, status: "accepted", sessionId });
  expect(frames).not.toHaveBeenCalled();
  expect(publish).toHaveBeenCalledWith(
    "mind.turn.completed",
    expect.objectContaining({
      message: expect.objectContaining({ messageId: receipt.messageId, role: "assistant" }),
    }),
  );
  const prompt = once(worker, "message");
  const { turnId } = relay.sendMindMessage({ sessionId, text: "展开说说" });
  expect(JSON.parse(String((await prompt)[0]))).toMatchObject({
    type: "prompt",
    turnId,
    text: "展开说说",
  });
  expect(await cli()).toMatchObject({ code: 0, status: "duplicate", messageId: receipt.messageId });
  expect(await cli(request.key, "修改")).toMatchObject({ code: 1, status: "conflict" });
  expect(await cli("review")).toMatchObject({ code: 75, status: "busy" });
  expect(relay.getActiveTurnId(sessionId)).toBe(turnId);
  expect(frames).toHaveBeenCalledTimes(1);
  worker.send(
    JSON.stringify({
      type: "result",
      turnId,
      sessionId,
      eventId: "end",
      text: "",
      status: "unknown",
    }),
  );
  await vi.waitFor(() =>
    expect(relay.getMindSession({ sessionId }).session.status).toBe("unknown_turn"),
  );
  expect(await cli("review")).toMatchObject({ code: 75, status: "busy" });
  relay.resolveUnknownPrompt({ sessionId, admissionId: turnId, executionGeneration: 1 });
  worker.close();
  await once(worker, "close");
  relay.close();
  db.close();
  db = new DatabaseSync(file);
  relay = new MindRelay(db, Date.now, publish);
  expect(await cli()).toMatchObject({ code: 0, status: "duplicate", messageId: receipt.messageId });
  expect(publish.mock.calls.filter(([name]) => name === "mind.turn.completed")).toHaveLength(1);
  expect(relay.getStatus().status).toBe("offline");
  expect(await cli("review", "复查提醒")).toMatchObject({ code: 0, status: "accepted" });
  expect(relay.getMindSession({ sessionId }).messages.map((m) => [m.role, m.text])).toEqual([
    ["assistant", request.text],
    ["user", "展开说说"],
    ["assistant", ""],
    ["assistant", "复查提醒"],
  ]);
  relay.disconnect(bindingId);
  expect(await cli()).toMatchObject({ code: 1, status: "denied" });
  server.close();
  expect(await cli()).toMatchObject({ code: 75, status: "unavailable" });
}, 20000);
