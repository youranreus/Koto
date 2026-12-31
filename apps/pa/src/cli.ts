#!/usr/bin/env node
import { fork } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { getAsset, isSea } from "node:sea";
import { parseArgs } from "node:util";
import { disconnect, hubUrl, online, readBinding, serve } from "./connection.ts";
import { deliverFromStdin } from "./delivery.ts";
import { adapterInfo, discover, openHermes } from "./hermes/adapter.ts";

async function main() {
  if (["--version", "-v"].includes(process.argv[2] ?? "")) {
    console.log(
      isSea()
        ? getAsset("version", "utf8")
        : JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version,
    );
    return;
  }
  if (["--help", "-h"].includes(process.argv[2] ?? "")) {
    console.log(
      "koto-pa connect --hub <地址> --code <配对码> [--home <目录>] [--profile <配置名>]\nkoto-pa doctor | status | serve | disconnect\nkoto-pa deliver --session <会话> --key <投递标识>",
    );
    return;
  }
  if (process.argv[2] === "deliver") {
    const receipt = await (async () => {
      const { values } = parseArgs({
        args: process.argv.slice(3),
        options: { session: { type: "string" }, key: { type: "string" } },
      });
      return deliverFromStdin(values.session, values.key);
    })().catch(() => ({ status: "invalid" }));
    console.log(JSON.stringify(receipt));
    if (["busy", "unavailable"].includes(receipt.status)) process.exitCode = 75;
    else if (!["accepted", "duplicate"].includes(receipt.status)) process.exitCode = 1;
    return;
  }
  const {
    positionals: [command],
    values,
  } = parseArgs({
    allowPositionals: true,
    options: {
      adapter: { type: "string" },
      profile: { type: "string" },
      home: { type: "string" },
      hub: { type: "string" },
      code: { type: "string" },
    },
  });
  if (command === "serve" && process.connected) {
    const [target] = await once(process, "message");
    return serve(target, () => {
      if (process.connected) {
        process.send?.({ ok: true });
        process.disconnect?.();
      }
    });
  }
  const current = readBinding();
  if (command === "doctor") {
    const candidate = await discover(
      values.adapter,
      values.profile ?? current?.profile ?? "default",
      values.home ?? current?.base,
    );
    const adapter = await openHermes(candidate, () => {});
    adapter.close();
    console.log(`${adapterInfo.displayName} 连接正常`, candidate.home);
  } else if (command === "connect") {
    if (!values.code || !values.hub) throw new Error("请提供 --hub 和 --code");
    const url = hubUrl(values.hub);
    const { base, profile } = await discover(
      values.adapter,
      values.profile ?? "default",
      values.home,
    );
    if (current && current.url !== url)
      throw new Error("请先执行 koto-pa disconnect 解除与原 Hub 的配对");
    // A standalone executable already supplies its own entry point.
    const worker = fork(isSea() ? "serve" : import.meta.filename, isSea() ? [] : ["serve"], {
      detached: true,
      stdio: "ignore",
      execArgv: [],
    });
    const message = await new Promise<{ ok: boolean; error?: string }>((resolve, reject) => {
      worker.once("message", (msg) => resolve(msg as { ok: boolean; error?: string }));
      worker.once("error", reject);
      worker.once("exit", () => reject(new Error("后台连接失败")));
      worker.send({ base, profile, url, code: values.code });
    });
    worker.unref();
    if (!message.ok) throw new Error(message.error);
    console.log("已连接 Hub，正在后台运行");
    return;
  } else if (!["status", "serve", "disconnect"].includes(command ?? ""))
    throw new Error(
      "用法：koto-pa connect --hub <地址> --code <配对码> [--adapter hermes] [--profile default] [--home <目录>] 或 koto-pa status|doctor|serve|disconnect",
    );
  if (!current) {
    if (command === "serve") throw new Error("请先执行 koto-pa connect 配对");
    console.log("未配对");
    return;
  }
  if (command === "disconnect") {
    await disconnect(current);
    console.log("已解除配对");
  } else if (command === "serve") {
    await serve(current);
  } else
    console.log(
      online(current) ? "在线" : "离线",
      current.url,
      adapterInfo.displayName,
      current.profile,
      current.sessionId,
    );
}
main().catch((e) => {
  const error = /^[\u4e00-\u9fff]/.test(e.message)
    ? e.message
    : "连接失败，请检查参数、网关和 Hub 地址";
  if (process.connected) {
    process.send?.({ ok: false, error });
    process.disconnect?.();
  }
  console.error(error);
  process.exitCode = 1;
});
