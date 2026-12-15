import type { ServiceReport } from "./service-settings.ts";
export type Release = { version: string; payload: string; seal: string };
export type Slot = "installed" | "staged";
export interface UpdateHost {
  current(): boolean;
  inspect(slot: Slot): Promise<Release | undefined>;
  confirm(version: string, changed: boolean): boolean;
  prepare(changed: boolean): Promise<ServiceReport>;
  swap(): void;
  launch(): Promise<void>;
  scheduleRestart(): void;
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
const invalid = { ok: false, message: "无法验证更新包，请重新下载后再试。" };
export async function installUpdate(
  host: UpdateHost,
): Promise<ServiceReport & { installed?: boolean }> {
  const previous = await host.inspect("installed").catch(() => undefined);
  if (!previous) return repair;
  const next = await host.inspect("staged").catch(() => undefined);
  if (!next || !newer(next.version, previous.version)) return invalid;
  const changed = next.payload !== previous.payload;
  if (!host.current() || !host.confirm(next.version, changed) || !host.current())
    return { ok: false, message: "已取消更新。" };
  let swapped = false;
  try {
    const result = await host.prepare(changed);
    if (!result.ok) return result;
    if (
      !same(await host.inspect("installed"), previous) ||
      !same(await host.inspect("staged"), next) ||
      !host.current()
    )
      throw Error();
    host.swap();
    swapped = true;
    if (!same(await host.inspect("installed"), next)) throw Error();
    await host.launch();
    if (!host.current() || !same(await host.inspect("installed"), next) || !host.current())
      throw Error();
    host.scheduleRestart();
    return { ok: true, installed: true, message: "已安装更新。" };
  } catch {
    if (swapped) {
      try {
        if (!same(await host.inspect("staged"), previous)) return repair;
        host.swap();
      } catch {
        return repair;
      }
    }
    if (!same(await host.inspect("installed").catch(() => undefined), previous)) return repair;
    return {
      ok: false,
      message: host.resume()
        ? "更新未完成，已保留原版本。"
        : "已保留原版本，请在设置中重新启用本机后台服务。",
    };
  }
}
