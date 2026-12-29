import { statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import type { HermesResolvedEndpoint } from "./control-socket.ts";
import { HermesControlSocketClient } from "./control-socket.ts";
import { HermesGatewayClient } from "./gateway-client.ts";

export async function discover(
  adapter: string | undefined,
  profile: string,
  home: string | undefined,
) {
  if (adapter && adapter !== "hermes") throw new Error("暂时仅支持 --adapter hermes");
  const choices: Array<{
    instance: string;
    base: string;
    profile: string;
    home: string;
    control: HermesControlSocketClient;
    endpoint: HermesResolvedEndpoint;
  }> = [];
  const homes = home ? [home] : [process.env.HERMES_HOME, join(homedir(), ".hermes")];
  for (const base of new Set(homes.filter((v): v is string => !!v).map((v) => resolve(v)))) {
    try {
      const control = new HermesControlSocketClient({ hermesHome: base });
      const info = statSync(control.resolveSocketPath());
      if (!info.isSocket() || info.uid !== process.getuid?.()) continue;
      const gateway = await control.identify();
      if (choices.some((item) => item.instance === gateway.instanceId)) continue;
      const selected =
        gateway.servedProfiles.find(
          (entry) =>
            entry.profileId === profile ||
            entry.home === join(gateway.hermesHome, "profiles", profile),
        ) ?? (gateway.profile === profile ? { home: gateway.hermesHome } : undefined);
      if (!selected) continue;
      const endpoint = await control.resolveProfile(selected.home);
      choices.push({
        instance: gateway.instanceId,
        base,
        profile,
        home: selected.home,
        control,
        endpoint,
      });
    } catch {
      /* Ignore unavailable candidates. */
    }
  }
  if (!choices.length)
    throw new Error(
      "未找到可用的 Hermes，请用同一用户运行 hermes gateway run，或用 --home 指定目录、--profile 指定配置。",
    );
  if (choices.length === 1 && choices[0]) return choices[0];
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    for (const [i, c] of choices.entries()) console.log(i + 1, c.base);
    if (process.stdin.isTTY) {
      const selected = choices[Number(await prompt.question("选择 Hermes 序号 ")) - 1];
      if (selected) return selected;
    }
    throw new Error("请用 --home 指定一个目录");
  } finally {
    prompt.close();
  }
}

export async function openHermes(
  candidate: Awaited<ReturnType<typeof discover>>,
  onDisconnect: () => void,
) {
  let live: string | undefined;
  let pending: ReturnType<typeof Promise.withResolvers<string>> | undefined;
  const gateway = new HermesGatewayClient({
    controlSocket: candidate.control,
    endpoint: candidate.endpoint,
    onDisconnect: () => {
      pending?.reject(new Error("Hermes 连接中断"));
      onDisconnect();
    },
    onEvent: ({ sessionId, type, payload }) => {
      if (!live || sessionId !== live || !pending) return;
      if (type === "message.complete" && typeof payload.text === "string")
        pending.resolve(payload.text);
      if (type === "error") pending.reject(new Error("Hermes 回复失败"));
    },
  });
  await gateway.connect();
  return {
    close() {
      pending?.reject(new Error("连接已关闭"));
      gateway.close();
    },
    async submit(
      text: string,
      submissionId: string,
      stored: string | undefined,
      save: (id: string) => void,
    ) {
      if (!live) {
        const created = stored
          ? await gateway.call("session.resume", { session_id: stored })
          : await gateway.call("session.create", { source: "gui", follow_profile_config: true });
        if (typeof created.session_id !== "string" || !created.session_id)
          throw new Error("无法打开 Hermes 会话");
        live = created.session_id;
        save(String(created.stored_session_id ?? stored ?? live));
      }
      pending = Promise.withResolvers<string>();
      const timer = setTimeout(() => pending?.reject(new Error("Hermes 回复超时")), 30 * 60 * 1000);
      try {
        const [, reply] = await Promise.all([
          gateway.call("prompt.submit", { session_id: live, text, submission_id: submissionId }),
          pending.promise,
        ]);
        return reply;
      } finally {
        clearTimeout(timer);
        pending = undefined;
      }
    },
  };
}
