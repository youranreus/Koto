import type { LocalDraft, RuntimeAnswer, TurnTarget } from "@koto/client-core";
import type { NativeStatus } from "./native.ts";
import { type FirstMessage, isDecision, type LocalView } from "./onboarding-types.ts";
import { validPastes } from "./paste.ts";

export const page = "koto-app://desktop/index.html";
export const sandboxFlag = "--koto-test-sandbox";
export const statusChannel = "desktop:status";
export type Snapshot = Pick<NativeStatus, "service" | "automation" | "disk"> & {
  browserCount: number;
};
export const localChannel = "desktop:local";
export const updatesChannel = "desktop:local-changed";
export type Mode = "embedded" | "cli" | "remote";
export type HubStatus = "unpaired" | "reconnect" | "offline" | "connected" | "waiting";
export type Device = { machineId: string; name: string; local: boolean; connected: boolean };
export type Intent = { targetKey?: string } & (
  | { kind: "mode"; mode: Mode }
  | { kind: "switch"; machineId: string }
  | { kind: "pair" | "reconnectHub" | "takeover" }
  | { kind: "prompt"; sessionId: string; prompt: string; pastedTexts?: string[] }
  | { kind: "read" | "enable" | "connect" | "pick" | "refresh" }
  | { kind: "select"; projectId: string }
  | { kind: "returnToDraft"; projectId: string; pendingId: string }
  | ({ kind: "draft" } & LocalDraft)
  | ({ kind: "answer" } & RuntimeAnswer)
  | ({ kind: "stop" } & TurnTarget)
  | ({ kind: "send" } & FirstMessage)
);
export type View = LocalView & {
  revision: number;
  targetKey?: string | undefined;
  mode?: Mode | undefined;
  machines?: readonly Device[] | undefined;
  hubStatus?: HubStatus | undefined;
  takeoverAvailable?: boolean | undefined;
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
function validAnswers(value: unknown): value is NonNullable<RuntimeAnswer["answers"]> {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every(
      (item) =>
        !!item &&
        typeof item === "object" &&
        !Array.isArray(item) &&
        Object.keys(item).every((key) => ["id", "selectedOptionId", "text"].includes(key)) &&
        nonempty(item.id) &&
        (item.selectedOptionId === undefined || nonempty(item.selectedOptionId)) &&
        (item.text === undefined || nonempty(item.text)) &&
        (item.selectedOptionId !== undefined || item.text !== undefined),
    )
  );
}

export function localIntent(
  owner: Sender | undefined,
  event: Request,
  args: readonly unknown[],
): Intent {
  if (!trusted(owner, event) || args.length !== 1) throw new StatusDenied("拒绝访问");
  return parseIntent(args[0]);
}

export function parseIntent(request: unknown): Intent {
  if (!request || typeof request !== "object" || Array.isArray(request))
    throw new StatusDenied("拒绝访问");
  const { targetKey, ...payload } = request as Record<string, unknown>;
  const intent = parsePayload(payload);
  if (!Object.hasOwn(request, "targetKey")) {
    if (
      ["mode", "switch", "pair", "takeover", "reconnectHub", "prompt"].includes(intent.kind) ||
      (intent.kind === "draft" && intent.sessionId !== undefined)
    )
      throw new StatusDenied("拒绝访问");
    return intent;
  }
  if (!nonempty(targetKey) || intent.kind === "read") throw new StatusDenied("拒绝访问");
  return { ...intent, targetKey };
}
function parsePayload(request: Record<string, unknown>): Intent {
  const keys = Object.keys(request);
  const { kind, projectId, harnessId, model, prompt, pastedTexts } = request as Record<
    string,
    unknown
  >;
  const { sessionId, turnId, requestId, decision, selectedOptionId, text, answers } =
    request as Record<string, unknown>;
  switch (kind) {
    case "mode": {
      const mode = request.mode;
      if (keys.length === 2 && (mode === "embedded" || mode === "cli" || mode === "remote"))
        return { kind, mode };
      break;
    }
    case "switch":
      if (keys.length === 2 && nonempty(request.machineId))
        return { kind, machineId: request.machineId };
      break;
    case "prompt":
      if (
        keys.every((key) => ["kind", "sessionId", "prompt", "pastedTexts"].includes(key)) &&
        nonempty(sessionId) &&
        typeof prompt === "string" &&
        (pastedTexts === undefined || validPastes(pastedTexts)) &&
        (nonempty(prompt) || pastedTexts)
      )
        return { kind, sessionId, prompt, ...(pastedTexts ? { pastedTexts } : {}) };
      break;
    case "stop":
      if (keys.length === 3 && nonempty(sessionId) && nonempty(turnId))
        return { kind, sessionId, turnId };
      break;
    case "answer":
      if (
        keys.every((k) =>
          [
            "kind",
            "sessionId",
            "turnId",
            "requestId",
            "decision",
            "selectedOptionId",
            "answers",
            "text",
          ].includes(k),
        ) &&
        nonempty(sessionId) &&
        nonempty(turnId) &&
        nonempty(requestId) &&
        isDecision(decision) &&
        (answers === undefined ||
          (decision === "accept" &&
            selectedOptionId === undefined &&
            text === undefined &&
            validAnswers(answers))) &&
        (selectedOptionId === undefined || nonempty(selectedOptionId)) &&
        (text === undefined || nonempty(text)) &&
        (decision === "accept" || (selectedOptionId === undefined && text === undefined))
      )
        return {
          kind,
          sessionId,
          turnId,
          requestId,
          decision,
          ...(answers ? { answers } : {}),
          ...(selectedOptionId ? { selectedOptionId } : {}),
          ...(text ? { text } : {}),
        };
      break;
    case "read":
    case "pair":
    case "takeover":
    case "reconnectHub":
    case "enable":
    case "connect":
    case "pick":
    case "refresh":
      if (keys.length === 1) return { kind };
      break;
    case "returnToDraft": {
      const { pendingId } = request as Record<string, unknown>;
      if (keys.length === 3 && nonempty(projectId) && nonempty(pendingId))
        return { kind, projectId, pendingId };
      break;
    }
    case "select":
      if (keys.length === 2 && nonempty(projectId)) return { kind, projectId };
      break;
    case "draft":
    case "send":
      if (
        keys.every(
          (key) =>
            (key === "sessionId" && kind === "draft" && nonempty(sessionId)) ||
            ["kind", "projectId", "harnessId", "prompt", "model", "pastedTexts"].includes(key),
        ) &&
        nonempty(projectId) &&
        (nonempty(harnessId) ||
          (kind === "draft" && harnessId === undefined && model === undefined)) &&
        typeof prompt === "string" &&
        (pastedTexts === undefined || validPastes(pastedTexts)) &&
        (kind === "draft" || nonempty(prompt) || pastedTexts !== undefined) &&
        (model === undefined || nonempty(model))
      ) {
        const message = {
          projectId,
          prompt,
          ...(pastedTexts ? { pastedTexts } : {}),
          ...(model ? { model } : {}),
        };
        if (kind === "draft")
          return {
            kind,
            ...message,
            ...(nonempty(sessionId) ? { sessionId } : {}),
            ...(harnessId ? { harnessId } : {}),
          };
        if (harnessId) return { kind, ...message, harnessId };
      }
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
