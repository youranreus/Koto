import type { ServiceReport } from "./service-settings.ts";
export type Release = { version: string; payload: string; seal: string };
export type Slot = "installed" | "staged";
export interface UpdateHost {
  current(): boolean;
  inspect(slot: Slot): Promise<Release | undefined>;
  identifyOriginal?(slot: Slot): Promise<{ version: string; id: string }>;
  confirm(version: string, changed: boolean): boolean;
  prepare(changed: boolean): Promise<ServiceReport>;
  swap(): void;
  scheduleRestart(): void | Promise<void>;
  resume(): boolean;
}
export function newer(candidate: string, installed: string) {
  const pattern = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;
  if (!pattern.test(candidate) || !pattern.test(installed)) return false;
  const previous = installed.split(".");
  for (const [i, value] of candidate.split(".").entries()) {
    const difference = Number(value) - Number(previous[i]);
    if (difference) return difference > 0;
  }
  return false;
}

function same(actual: Release | undefined, expected: Release) {
  return (
    actual?.version === expected.version &&
    actual.payload === expected.payload &&
    actual.seal === expected.seal
  );
}
const repair = {
  ok: false,
  message: "没有可验证的旧版本。请停止更新，重新安装已签名并公证的新版 Koto。",
};
const uncertainExchange = {
  ok: false,
  message: "无法确认应用是否已替换。请停止更新，保留两个版本并核验签名后手动恢复。",
};
const invalid = { ok: false, message: "无法验证更新包，请重新下载后再试。" };
export async function installUpdate(
  host: UpdateHost,
): Promise<ServiceReport & { installed?: boolean; originalVerified?: boolean }> {
  const [previous, next] = await Promise.all([
    host.inspect("installed").catch(() => undefined),
    host.inspect("staged").catch(() => undefined),
  ]);
  // A known installation can be replaced without trusting it as executable code.
  // Never switch to identity-only checks after approval of a verified original.
  const target = previous
    ? undefined
    : await host.identifyOriginal?.("installed").catch(() => undefined);
  const original = previous ?? target;
  if (!original) return repair;
  if (!next || !newer(next.version, original.version)) return invalid;
  const changed = !previous || next.payload !== previous.payload;
  async function originalMatches(slot: Slot) {
    if (previous) return same(await host.inspect(slot), previous);
    const current = await host.identifyOriginal?.(slot);
    return !!current && current.id === target?.id && current.version === target.version;
  }
  if (!host.current() || !host.confirm(next.version, changed) || !host.current())
    return { ok: false, cancelled: true, message: "已取消更新。" };
  let swapped = false;
  try {
    const result = await host.prepare(changed);
    if (!result.ok) {
      if (!previous) return result;
      // A cancelled stop may have already disabled the service. Do not pass
      // along restart advice if the original disappeared during preparation.
      if (!same(await host.inspect("installed").catch(() => undefined), previous)) return repair;
      return { ...result, originalVerified: true };
    }
    const [active, staged] = await Promise.all([
      originalMatches("installed"),
      host.inspect("staged"),
    ]);
    if (!active || !same(staged, next) || !host.current()) throw Error();
    try {
      host.swap();
    } catch {
      return uncertainExchange;
    }
    swapped = true;
    const [updated, backup] = await Promise.all([
      host.inspect("installed"),
      originalMatches("staged"),
    ]);
    if (!same(updated, next) || !backup || !host.current()) throw Error();
    await host.scheduleRestart();
    return { ok: true, installed: true, message: "更新已安装，等待重新启动。" };
  } catch {
    if (!previous) {
      return {
        ok: false,
        message: swapped
          ? "应用已替换，但未能完成更新。旧版无法自动恢复，请手动安装新版 Koto。"
          : "安装前检查未通过，请重新安装新版 Koto。",
      };
    }
    if (swapped) {
      try {
        if (!same(await host.inspect("staged"), previous)) return repair;
        host.swap();
      } catch {
        return uncertainExchange;
      }
    }
    if (!same(await host.inspect("installed").catch(() => undefined), previous)) return repair;
    return {
      ok: false,
      originalVerified: true,
      message: host.resume()
        ? "更新未完成，已保留原版本。"
        : "已保留原版本，请在设置中重新启用本机后台服务。",
    };
  }
}

interface RecoveryHost extends Pick<UpdateHost, "inspect" | "swap"> {
  confirm(installed: Release, backup: Release): boolean | Promise<boolean>;
  checkIdle(changed: boolean): void;
}

// Only the interactive recovery command supplies this host. No IPC, receipt or
// launch hook can authorize a downgrade.
export async function recoverUpdate(host: RecoveryHost): Promise<ServiceReport> {
  const uncertain = {
    ok: false,
    message: "无法确认恢复结果。请保留两个应用和所有数据，停止操作并检查签名和安装位置。",
  };
  try {
    const current = await host.inspect("installed");
    const backup = await host.inspect("staged");
    if (!current || !backup || !newer(current.version, backup.version)) return repair;
    if (!(await host.confirm(current, backup))) return { ok: false, message: "已取消恢复。" };
    if (
      !same(await host.inspect("installed"), current) ||
      !same(await host.inspect("staged"), backup)
    )
      return repair;
    host.checkIdle(current.payload !== backup.payload);
    try {
      host.swap();
      if (
        !same(await host.inspect("installed"), backup) ||
        !same(await host.inspect("staged"), current)
      )
        return uncertain;
    } catch {
      return uncertain;
    }
    return {
      ok: true,
      message: `已恢复 Koto ${backup.version}。请从应用程序文件夹打开 Koto，核对项目和会话。如原先使用应用托管且服务已停止，请在设置中点「启用服务」。`,
    };
  } catch {
    return {
      ok: false,
      message:
        "无法验证应用或确认退出。请关闭 Koto，检查签名、公证和后台服务，保留所有数据后再试。",
    };
  }
}
