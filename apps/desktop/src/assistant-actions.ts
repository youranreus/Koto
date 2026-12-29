import type { RuntimeAnswer, TaskAction } from "@koto/client-core";
import { validPastes } from "./paste.ts";

export type AssistantAction =
  | { kind: "answerQuestion"; answer: RuntimeAnswer }
  | { kind: "refresh" | "reconcile" | "interrupt" | "attachFile" | "pasteAttachment" }
  | { kind: "draft"; text: string }
  | { kind: "pasteText"; text: string }
  | { kind: "send"; text: string; attachmentIds: string[]; references: string[] }
  | { kind: "selectSession" | "removeAttachment"; id: string }
  | { kind: "addReference" | "removeReference" | "pin" | "unpin"; uri: string }
  | { kind: "retry" | "discard" | "editFailed"; id: string; confirmUnknown: boolean }
  | { kind: "resolveUnknown"; admissionId: string; executionGeneration: number };

export type CollaborationIntent =
  | { kind: "assistant"; action: AssistantAction }
  | { kind: "task"; action: TaskAction }
  | { kind: "dispatch"; action: import("@koto/client-core").DispatchAction };

function id(s: unknown): s is string {
  return typeof s === "string" && !!s.trim() && s.length <= 8192 && !s.includes("\0");
}
export function assistantAction(input: Record<string, unknown>): AssistantAction | undefined {
  const { kind, text, uri, confirmUnknown, admissionId, executionGeneration } = input;
  const count = Object.keys(input).length;
  switch (kind) {
    case "interrupt":
    case "reconcile":
    case "refresh":
    case "attachFile":
    case "pasteAttachment":
      return count === 1 ? { kind } : undefined;
    case "send": {
      const { attachmentIds, references } = input;
      if (
        count === 4 &&
        typeof text === "string" &&
        text.length <= 1024 * 1024 &&
        Array.isArray(attachmentIds) &&
        attachmentIds.length <= 5 &&
        attachmentIds.every(id) &&
        Array.isArray(references) &&
        references.length <= 20 &&
        references.every(id)
      )
        return { kind, text, attachmentIds, references };
      return;
    }
    case "draft":
      return count === 2 && typeof text === "string" && text.length <= 1024 * 1024
        ? { kind, text }
        : undefined;
    case "pasteText":
      return count === 2 && typeof text === "string" && validPastes([text])
        ? { kind, text }
        : undefined;
    case "selectSession":
    case "removeAttachment":
      return count === 2 && id(input.id) ? { kind, id: input.id } : undefined;
    case "addReference":
    case "removeReference":
    case "pin":
    case "unpin":
      return count === 2 && id(uri) ? { kind, uri } : undefined;
    case "retry":
    case "discard":
    case "editFailed":
      return count === 3 && id(input.id) && typeof confirmUnknown === "boolean"
        ? { kind, id: input.id, confirmUnknown }
        : undefined;
    case "resolveUnknown":
      return count === 3 &&
        id(admissionId) &&
        typeof executionGeneration === "number" &&
        Number.isSafeInteger(executionGeneration) &&
        executionGeneration >= 0
        ? { kind, admissionId, executionGeneration }
        : undefined;
  }
}
