import type { NativeStatus } from "./native.ts";
import type { FirstMessage, LocalView } from "./onboarding-types.ts";
import { validPastes } from "./paste.ts";

export const page = "koto-app://desktop/index.html";
export const sandboxFlag = "--koto-test-sandbox";
export const statusChannel = "desktop:status";
export type Snapshot = Pick<NativeStatus, "service" | "automation" | "disk"> & {
  browserCount: number;
};
export const localChannel = "desktop:local";
export const updatesChannel = "desktop:local-changed";
export type Intent =
  | { kind: "read" | "enable" | "connect" | "pick" | "refresh" }
  | { kind: "select"; projectId: string }
  | ({ kind: "send" } & FirstMessage);
export type View = LocalView & {
  revision: number;
  machineId?: string | undefined;
  error?: string | undefined;
};
export interface DesktopBridge {
  local(intent: Intent): Promise<View>;
  listen(listener: (view: View) => void): () => void;
  readStatus(): Promise<Snapshot>;
}

type Frame = { url: string };
type Sender = { mainFrame: Frame };

export class StatusDenied extends Error {}

type Request = { sender: Sender; senderFrame: Frame | null };
function trusted(owner: Sender | undefined, event: Request) {
  return (
    !!owner &&
    owner === event.sender &&
    !!event.senderFrame &&
    event.senderFrame === owner.mainFrame &&
    event.senderFrame.url === page
  );
}
function nonempty(value: unknown): value is string {
  return typeof value === "string" && !!value.trim();
}
export function localIntent(
  owner: Sender | undefined,
  event: Request,
  args: readonly unknown[],
): Intent {
  const [request] = args;
  if (
    !trusted(owner, event) ||
    args.length !== 1 ||
    !request ||
    typeof request !== "object" ||
    Array.isArray(request)
  )
    throw new StatusDenied("拒绝访问");
  const keys = Object.keys(request);
  const { kind, projectId, harnessId, model, prompt, pastedTexts } = request as Record<
    string,
    unknown
  >;
  switch (kind) {
    case "read":
    case "enable":
    case "connect":
    case "pick":
    case "refresh":
      if (keys.length === 1) return { kind };
      break;
    case "select":
      if (keys.length === 2 && nonempty(projectId)) return { kind, projectId };
      break;
    case "send":
      if (
        keys.every((key) =>
          ["kind", "projectId", "harnessId", "prompt", "model", "pastedTexts"].includes(key),
        ) &&
        nonempty(projectId) &&
        nonempty(harnessId) &&
        typeof prompt === "string" &&
        (pastedTexts === undefined || validPastes(pastedTexts)) &&
        (nonempty(prompt) || pastedTexts !== undefined) &&
        (model === undefined || nonempty(model))
      )
        return {
          kind,
          projectId,
          harnessId,
          prompt,
          ...(pastedTexts ? { pastedTexts } : {}),
          ...(model ? { model } : {}),
        };
  }
  throw new StatusDenied("拒绝访问");
}

export async function readStatus(
  owner: Sender | undefined,
  event: { sender: Sender; senderFrame: Frame | null },
  args: readonly unknown[],
  probe: () => Promise<NativeStatus>,
): Promise<Snapshot> {
  if (!trusted(owner, event) || args.length !== 0) {
    throw new StatusDenied("拒绝访问");
  }
  const { service, automation, disk, browsers } = await probe();
  return { service, automation, disk, browserCount: browsers.length };
}
