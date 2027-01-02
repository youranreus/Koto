import type { LocalClient, LocalDraft, RuntimeAnswer, TurnTarget } from "@koto/client-core";
import type { AssistantDesktop } from "./assistant.ts";
import { assistantAction, type CollaborationIntent } from "./assistant-actions.ts";
import { parseLayout, type WorkspaceLayout } from "./layout.ts";
import type { NativeStatus } from "./native.ts";
import {
  type ComposerAction,
  type FirstMessage,
  type Followup,
  isDecision,
  type LocalView,
} from "./onboarding-types.ts";
import { validPastes } from "./paste.ts";
import {
  optionFields,
  type SessionIntent,
  sessionIntent,
  validOptions,
} from "./session-actions.ts";
import type { SystemBridge } from "./system-types.ts";

export const page = "koto-app://desktop/index.html";
export const sandboxFlag = "--koto-test-sandbox";
export const statusChannel = "desktop:status";
export type Snapshot = Pick<NativeStatus, "service" | "disk"> & {
  browserCount: number;
};
export const projectChannel = "desktop:projects";
export const dropChannel = "koto:drop";
export const localChannel = "desktop:local";
export const updatesChannel = "desktop:local-changed";
export type Mode = "embedded" | "cli" | "remote";
export type HubStatus = "unpaired" | "reconnect" | "offline" | "connected" | "waiting";
export type Device = {
  formFactor?: import("@koto/protocol").MachineFormFactor | undefined;
  hubPresence?: import("@koto/protocol").MachineState["status"] | "unknown";
  presence?: import("@koto/protocol").MachineState["status"] | "disconnected" | "unknown";
  machineId: string;
  name: string;
  local: boolean;
  connected: boolean;
};
export type Intent = { targetKey?: string } & (
  | {
      kind: "draftAction";
      id: string;
      action: "resume" | "discard" | "confirmDiscard" | "undo" | "prepare" | "list" | "reset";
    }
  | { kind: "moveDraft"; machineId: string; projectId: string }
  | { kind: "chooseTree"; branch: string; path: string }
  | { kind: "layout"; scope: string; layout: WorkspaceLayout }
  | { kind: "mode"; mode: Mode }
  | { kind: "markRead"; sessionId: string; seq: number }
  | { kind: "startMachineSession"; machineId: string }
  | { kind: "switch"; machineId: string }
  | { kind: "loadSessions" | "finishSetup" }
  | { kind: "startSession"; machineId: string; projectId: string; projectPath: string }
  | { kind: "openCreation"; machineId: string; actionId: string }
  | { kind: "openProject"; machineId: string; projectId: string; sessionId?: string }
  | {
      kind:
        | "cacheUsage"
        | "clearCache"
        | "connectionDetails"
        | "pair"
        | "reconnectHub"
        | "takeover";
    }
  | CollaborationIntent
  | SessionIntent
  | ComposerAction
  | ({ kind: "prompt" } & Followup)
  | { kind: "retryTurn"; sessionId: string; prompt: string; attachmentIds?: string[] }
  | {
      kind: "read" | "enable" | "connect" | "pick" | "refreshWorkspace" | "loadOlderHistory";
    }
  | { kind: "refresh"; pendingId?: string }
  | { kind: "select"; projectId: string }
  | { kind: "returnToDraft"; projectId: string; pendingId: string }
  | ({ kind: "draft" } & LocalDraft)
  | ({ kind: "answer" } & RuntimeAnswer)
  | ({ kind: "stop" } & TurnTarget)
  | ({ kind: "send" } & FirstMessage)
);
export type View = LocalView & {
  draftLaunchScope?: string | undefined;
  sideLease?: string;
  deletedSessions?: ReturnType<LocalClient["deletedSessions"]>;
  readProgress?: Record<string, import("./read-progress.ts").Progress>;
  installationPath?: string;
  backgroundTerminals?: import("./terminal-screens.ts").ScreenGroup[];
  terminals?: import("@koto/client-core").TerminalLayout | undefined;
  layoutPreview?:
    | {
        scope: string;
        right: WorkspaceLayout["right"];
        sessionInfoOpen: boolean;
        terminalId?: string;
      }
    | undefined;
  workbench?: { scope: string; layout: WorkspaceLayout } | undefined;
  changedFilesCount?: number | undefined;
  revision: number;
  needsSetup?: boolean;
  editor?: import("./settings-access.ts").Editor;
  targetKey?: string | undefined;
  mode?: Mode | undefined;
  directory?: ReturnType<typeof import("./session-directory.ts").sessionDirectory>;
  machines?: readonly Device[] | undefined;
  localEnrolled?: boolean | undefined;
  cacheBytes?: number;
  diagnostics?: import("@koto/client-core").ConnectionDetails;
  recovery?: "retrying" | "unreachable" | undefined;
  hubStatus?: HubStatus | undefined;
  assistant?: ReturnType<AssistantDesktop["view"]> | undefined;
  assistantError?: string | undefined;
  assistantName?: string | undefined;
  takeoverAvailable?: boolean | undefined;
  notice?: string | undefined;
  error?: string | undefined;
};
export type ProjectSettingsRequest =
  | import("@koto/client-core").ProjectRequest
  | { targetKey: string; kind: "copyLink" | "unpair" | "enrollLocal" };
export interface DesktopBridge extends Partial<SystemBridge> {
  devService?: import("./dev-access.ts").ServiceBridge;
  html?: import("./html-access.ts").HtmlBridge;
  side?(query: SideQuery): Promise<View | undefined>;
  listenSide?(listener: (view: View) => void): () => void;
  subagents?(
    query: ChildQuery,
  ): Promise<import("@koto/protocol").SubagentSummary[] | import("@koto/protocol").SubagentDetail>;
  copy?(text: string, html?: string): Promise<void>;
  terminal?: import("./terminal-access.ts").TerminalBridge;
  onTerminal?(
    listener: (frame: import("./terminal-access.ts").TerminalFrame) => void | Promise<void>,
  ): () => void;
  onUpdates?(listener: (state: import("./update-feed.ts").UpdateState) => void): () => void;
  settings?: (
    input: import("./settings-access.ts").SettingsRequest,
  ) => Promise<import("./settings-access.ts").SettingsResult>;
  projects?(
    request: ProjectSettingsRequest,
  ): Promise<import("@koto/client-core").ProjectSettingsData | undefined>;
  diff?: import("./diff-access.ts").DiffBridge;
  files?: import("./file-access.ts").FileBridge;
  subscriptionUsage?(input: UsageRequest): Promise<import("@koto/protocol").SubscriptionUsage>;
  complete?(input: CompletionQuery): ReturnType<CompletionRequest>;
  local(intent: Intent): Promise<View>;
  listen(listener: (view: View) => void): () => void;
  readStatus(): Promise<Snapshot>;
}

type Frame = { url: string };
type Sender = { mainFrame: Frame };

export class StatusDenied extends Error {}

type Request = { sender: Sender; senderFrame: Frame | null };
export function trusted(owner: Sender | undefined, event: Request) {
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
function validSeq(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}
function uniqueList<T>(value: unknown, valid: (entry: unknown) => entry is T): value is T[] {
  if (!Array.isArray(value) || !value.length) return false;
  for (const entry of value) if (!valid(entry)) return false;
  return new Set(value).size === value.length;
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
        Object.keys(item).every((key) =>
          ["id", "selectedOptionId", "selectedOptionIds", "text"].includes(key),
        ) &&
        nonempty(item.id) &&
        (item.selectedOptionId === undefined || nonempty(item.selectedOptionId)) &&
        (item.text === undefined || nonempty(item.text)) &&
        (item.selectedOptionIds === undefined ||
          (Array.isArray(item.selectedOptionIds) &&
            item.selectedOptionIds.length > 0 &&
            item.selectedOptionIds.every(nonempty) &&
            item.selectedOptionId === undefined)) &&
        (item.selectedOptionId !== undefined ||
          item.selectedOptionIds !== undefined ||
          item.text !== undefined),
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
      sessionIntent(payload) ||
      "interactionMode" in payload ||
      optionFields.some((k) => k in payload)
    )
      throw new StatusDenied("拒绝访问");
    if (
      [
        "assistant",
        "task",
        "dispatch",
        "draftAction",
        "moveDraft",
        "chooseTree",
        "layout",
        "refreshWorkspace",
        "mode",
        "markRead",
        "startMachineSession",
        "switch",
        "loadSessions",
        "finishSetup",
        "startSession",
        "openCreation",
        "openProject",
        "pair",
        "takeover",
        "clearCache",
        "cacheUsage",
        "connectionDetails",
        "reconnectHub",
        "prompt",
        "retryTurn",
        "attachFile",
        "pasteAttachment",
        "retryAttachment",
        "removeAttachment",
        "quoteMessage",
        "removeReference",
        "retryFailed",
        "discardFailed",
      ].includes(intent.kind) ||
      (intent.kind === "draft" && intent.sessionId !== undefined) ||
      (intent.kind === "send" && intent.attachmentIds)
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
  const { attachmentIds, referenceSeqs } = request;
  if (attachmentIds !== undefined && !uniqueList(attachmentIds, nonempty))
    throw new StatusDenied("拒绝访问");
  if (referenceSeqs !== undefined && !uniqueList(referenceSeqs, validSeq))
    throw new StatusDenied("拒绝访问");
  const action = sessionIntent(request);
  if (action) return action;
  switch (kind) {
    case "assistant":
    case "dispatch":
    case "task": {
      const data = request.action;
      if (keys.length !== 2 || !data || typeof data !== "object" || Array.isArray(data)) break;
      if (kind === "task" || kind === "dispatch") {
        // Main parses this envelope against the strict command schema before any operation.
        if (!("kind" in data) || typeof data.kind !== "string") break;
        return kind === "task"
          ? { kind, action: data as import("@koto/client-core").TaskAction }
          : { kind, action: data as import("@koto/client-core").DispatchAction };
      }
      if (
        "kind" in data &&
        data.kind === "answerQuestion" &&
        "answer" in data &&
        Object.keys(data).length === 2 &&
        data.answer &&
        typeof data.answer === "object" &&
        !Array.isArray(data.answer)
      ) {
        const parsed = parsePayload({ ...data.answer, kind: "answer" });
        if (parsed.kind !== "answer") break;
        const { kind: _kind, ...answer } = parsed;
        return { kind, action: { kind: "answerQuestion", answer } };
      }
      const action = assistantAction(data as Record<string, unknown>);
      if (action) return { kind, action };
      break;
    }
    case "draftAction": {
      const { id, action } = request;
      if (
        keys.length === 3 &&
        nonempty(id) &&
        (action === "resume" ||
          action === "discard" ||
          action === "confirmDiscard" ||
          action === "undo" ||
          action === "prepare" ||
          action === "list" ||
          action === "reset")
      )
        return { kind, id, action };
      break;
    }
    case "moveDraft":
      if (keys.length === 3 && nonempty(request.machineId) && typeof projectId === "string")
        return { kind, machineId: request.machineId, projectId };
      break;
    case "chooseTree":
      if (keys.length === 3 && nonempty(request.branch) && nonempty(request.path))
        return { kind, branch: request.branch, path: request.path };
      break;
    case "layout":
      if (
        keys.length === 3 &&
        typeof request.scope === "string" &&
        /^[0-9a-f]{64}$/.test(request.scope)
      ) {
        try {
          return { kind, scope: request.scope, layout: parseLayout(request.layout) };
        } catch {
          break;
        }
      }
      break;
    case "mode": {
      const mode = request.mode;
      if (keys.length === 2 && (mode === "embedded" || mode === "cli" || mode === "remote"))
        return { kind, mode };
      break;
    }
    case "finishSetup":
    case "loadSessions":
      if (keys.length === 1) return { kind };
      break;
    case "startSession":
      if (
        keys.length === 4 &&
        nonempty(request.machineId) &&
        nonempty(projectId) &&
        nonempty(request.projectPath)
      )
        return { kind, machineId: request.machineId, projectId, projectPath: request.projectPath };
      break;
    case "openCreation":
      if (keys.length === 3 && nonempty(request.machineId) && nonempty(request.actionId))
        return { kind, machineId: request.machineId, actionId: request.actionId };
      break;
    case "openProject":
      if (nonempty(request.machineId) && nonempty(projectId)) {
        if (keys.length === 3) return { kind, machineId: request.machineId, projectId };
        if (keys.length === 4 && nonempty(sessionId))
          return { kind, machineId: request.machineId, projectId, sessionId };
      }
      break;
    case "markRead":
      if (keys.length === 3 && nonempty(sessionId) && validSeq(request.seq))
        return { kind, sessionId, seq: request.seq };
      break;
    case "startMachineSession":
    case "switch":
      if (keys.length === 2 && nonempty(request.machineId))
        return { kind, machineId: request.machineId };
      break;
    case "attachFile":
    case "pasteAttachment":
    case "retryAttachment":
    case "removeAttachment":
    case "quoteMessage":
    case "removeReference":
    case "retryFailed":
    case "discardFailed": {
      if (!nonempty(projectId) || (Object.hasOwn(request, "sessionId") && !nonempty(sessionId)))
        break;
      const target = { projectId, ...(nonempty(sessionId) ? { sessionId } : {}) };
      const { attachmentId, failedId, seq } = request;
      if (kind === "attachFile" || kind === "pasteAttachment") {
        if (keys.length === 1 + Object.keys(target).length) return { kind, ...target };
        break;
      }
      if (keys.length !== 2 + Object.keys(target).length) break;
      if ((kind === "removeAttachment" || kind === "retryAttachment") && nonempty(attachmentId))
        return { kind, ...target, attachmentId };
      if ((kind === "retryFailed" || kind === "discardFailed") && nonempty(failedId))
        return { kind, ...target, failedId };
      if (
        (kind === "quoteMessage" || kind === "removeReference") &&
        nonempty(sessionId) &&
        validSeq(seq)
      )
        return { kind, projectId, sessionId, seq };
      break;
    }
    case "prompt": {
      const deliveryMode = request.deliveryMode;
      const validDelivery =
        deliveryMode === undefined ||
        deliveryMode === "auto" ||
        deliveryMode === "steer" ||
        deliveryMode === "queue";
      if (
        keys.every((key) =>
          [
            "kind",
            "sessionId",
            "prompt",
            "pastedTexts",
            "attachmentIds",
            "referenceSeqs",
            "deliveryMode",
          ].includes(key),
        ) &&
        validDelivery &&
        nonempty(sessionId) &&
        typeof prompt === "string" &&
        (pastedTexts === undefined || validPastes(pastedTexts)) &&
        (nonempty(prompt) || pastedTexts || attachmentIds || referenceSeqs)
      )
        return {
          kind,
          sessionId,
          prompt,
          ...(attachmentIds ? { attachmentIds } : {}),
          ...(referenceSeqs ? { referenceSeqs } : {}),
          ...(pastedTexts ? { pastedTexts } : {}),
          ...(deliveryMode ? { deliveryMode } : {}),
        };
      break;
    }
    case "retryTurn": {
      if (
        keys.every((key) => ["kind", "sessionId", "prompt", "attachmentIds"].includes(key)) &&
        nonempty(sessionId) &&
        typeof prompt === "string" &&
        (nonempty(prompt) || attachmentIds)
      )
        return {
          kind,
          sessionId,
          prompt,
          ...(attachmentIds ? { attachmentIds } : {}),
        };
      break;
    }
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
    case "cacheUsage":
    case "clearCache":
    case "connectionDetails":
    case "reconnectHub":
    case "enable":
    case "connect":
    case "pick":
    case "refreshWorkspace":
    case "loadOlderHistory":
      if (keys.length === 1) return { kind };
      break;
    case "refresh": {
      const { pendingId } = request as Record<string, unknown>;
      if (keys.length === 1) return { kind };
      if (keys.length === 2 && nonempty(pendingId)) return { kind, pendingId };
      break;
    }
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
            (key === "attachmentIds" && kind === "send") ||
            (kind === "draft" &&
              !sessionId &&
              (optionFields.includes(key) ||
                (key === "interactionMode" &&
                  (request.interactionMode === "plan" ||
                    request.interactionMode === "default")))) ||
            (key === "sessionId" && kind === "draft" && nonempty(sessionId)) ||
            ["kind", "projectId", "harnessId", "prompt", "model", "pastedTexts"].includes(key),
        ) &&
        nonempty(projectId) &&
        (nonempty(harnessId) ||
          (kind === "draft" && harnessId === undefined && model === undefined)) &&
        typeof prompt === "string" &&
        (pastedTexts === undefined || validPastes(pastedTexts)) &&
        (kind === "draft" || nonempty(prompt) || pastedTexts !== undefined || attachmentIds) &&
        (model === undefined || nonempty(model)) &&
        validOptions(request)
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
            ...(request.interactionMode === "plan" || request.interactionMode === "default"
              ? { interactionMode: request.interactionMode }
              : {}),
            ...(request.runtimeMode ? { runtimeMode: request.runtimeMode } : {}),
            ...(request.contextWindow ? { contextWindow: request.contextWindow } : {}),
            ...(request.fastMode !== undefined ? { fastMode: request.fastMode } : {}),
            ...(request.thinkingLevel ? { thinkingLevel: request.thinkingLevel } : {}),
            ...(request.worktreeId ? { worktreeId: request.worktreeId } : {}),
            ...(request.createWorktree ? { createWorktree: request.createWorktree } : {}),
            ...(nonempty(sessionId) ? { sessionId } : {}),
            ...(harnessId ? { harnessId } : {}),
          };
        if (harnessId)
          return { kind, ...message, harnessId, ...(attachmentIds ? { attachmentIds } : {}) };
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
  const { service, disk, browsers } = await probe();
  return { service, disk, browserCount: browsers.length };
}

export const usageChannel = "desktop:subscription-usage";
export interface UsageRequest {
  cacheOnly?: boolean;
  targetKey: string;
  sessionId: string;
  force: boolean;
}
export function parseUsage(args: unknown[]): UsageRequest {
  const input = args[0] as UsageRequest;
  if (
    args.length !== 1 ||
    !input ||
    !nonempty(input.targetKey) ||
    !nonempty(input.sessionId) ||
    typeof input.force !== "boolean" ||
    ("cacheOnly" in input && typeof input.cacheOnly !== "boolean") ||
    Object.keys(input).some(
      (key) => !["cacheOnly", "targetKey", "sessionId", "force"].includes(key),
    )
  )
    throw new StatusDenied("拒绝访问");
  return {
    targetKey: input.targetKey,
    sessionId: input.sessionId,
    force: input.force,
    cacheOnly: input.cacheOnly ?? false,
  };
}
export const completionChannel = "desktop:completion";
type CompletionRequest = import("@koto/client-core").LocalClient["complete"];
export type CompletionQuery = Parameters<CompletionRequest>[0] & { targetKey: string };
export function parseCompletion(args: unknown[]): CompletionQuery {
  const input = args[0] as CompletionQuery;
  if (
    args.length !== 1 ||
    !input ||
    Array.isArray(input) ||
    typeof input !== "object" ||
    !Object.keys(input).every((key) =>
      ["targetKey", "projectId", "sessionId", "harnessId", "worktreeId", "kind", "query"].includes(
        key,
      ),
    ) ||
    !nonempty(input.targetKey) ||
    !nonempty(input.projectId) ||
    ![input.harnessId, input.sessionId, input.worktreeId].every(
      (id) => id === undefined || nonempty(id),
    ) ||
    !["file", "slash", "skill", "catalog"].includes(input.kind) ||
    (input.kind === "catalog" && input.query !== "") ||
    typeof input.query !== "string" ||
    input.query.length > 200
  )
    throw new StatusDenied("拒绝访问");
  return input;
}

export const childChannel = "desktop:subagents";
type ChildQuery = { targetKey: string; sessionId: string; threadId?: string };
export function parseChildQuery(args: unknown[]): ChildQuery {
  const q = args[0] as ChildQuery;
  if (
    args.length !== 1 ||
    !q ||
    !nonempty(q.targetKey) ||
    !nonempty(q.sessionId) ||
    (q.threadId !== undefined && !nonempty(q.threadId)) ||
    Object.keys(q).some((k) => !["targetKey", "sessionId", "threadId"].includes(k))
  )
    throw new StatusDenied();
  return q;
}
export const sideChannel = "desktop:side-chat";
export type SideQuery = {
  targetKey: string;
  sessionId: string;
  draftId: string;
  lease: string;
  close: boolean;
};
export function parseSide(args: unknown[]): SideQuery {
  const q = args[0] as SideQuery;
  if (
    args.length !== 1 ||
    !q ||
    Object.keys(q).length !== 5 ||
    ![q.targetKey, q.sessionId, q.draftId, q.lease].every(nonempty) ||
    typeof q.close !== "boolean"
  )
    throw new StatusDenied();
  return q;
}
