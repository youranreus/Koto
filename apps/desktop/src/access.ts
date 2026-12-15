import type { NativeStatus } from "./native.ts";

export const page = "koto-app://desktop/index.html";
export const sandboxFlag = "--koto-test-sandbox";
export const statusChannel = "desktop:status";
export type Snapshot = Pick<NativeStatus, "service" | "automation" | "disk"> & {
  browserCount: number;
};
export interface DesktopBridge {
  readStatus(): Promise<Snapshot>;
}

type Frame = { url: string };
type Sender = { mainFrame: Frame };

export class StatusDenied extends Error {}

export async function readStatus(
  owner: Sender | undefined,
  event: { sender: Sender; senderFrame: Frame | null },
  args: readonly unknown[],
  probe: () => Promise<NativeStatus>,
): Promise<Snapshot> {
  if (
    !owner ||
    owner !== event.sender ||
    !event.senderFrame ||
    event.senderFrame !== owner.mainFrame ||
    event.senderFrame.url !== page ||
    args.length !== 0
  ) {
    throw new StatusDenied("拒绝访问");
  }
  const { service, automation, disk, browsers } = await probe();
  return { service, automation, disk, browserCount: browsers.length };
}
