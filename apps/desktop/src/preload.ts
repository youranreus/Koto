import { contextBridge, ipcRenderer, webUtils } from "electron";
import {
  type DesktopBridge,
  dropChannel,
  localChannel,
  parseIntent,
  sandboxFlag,
  statusChannel,
  updatesChannel,
  type View,
} from "./access.ts";
import { parseSystemIntent, systemChannel, systemEvent } from "./system-access.ts";
import type { SystemEvent } from "./system-types.ts";

function composerTarget(event: Event) {
  if (!event.isTrusted || !(event.target instanceof Element)) return;
  const area = event.target.closest<HTMLElement>("[data-composer]");
  if (!area) return;
  const { targetKey, projectId, sessionId } = area.dataset;
  if (targetKey && area.dataset.assistant !== undefined)
    return { targetKey, assistant: true } as const;
  if (targetKey && projectId) return { targetKey, projectId, ...(sessionId ? { sessionId } : {}) };
}

// A click/paste grants one synchronous clipboard action in that editor only.
let gesture: { event: Event; target: NonNullable<ReturnType<typeof composerTarget>> } | undefined;
function authorize(event: Event) {
  if (
    !(event.target instanceof Element) ||
    !(event.type === "paste"
      ? event.target.matches("textarea")
      : event.target.closest("[data-paste-attachment]"))
  )
    return;
  const target = composerTarget(event);
  if (!target) return;
  gesture = { event, target };
  // Native dispatch can run microtasks between capture and the editor handler.
  // Release unconsumed clipboard events once dispatch has finished.
  setTimeout(() => {
    if (gesture?.event === event) gesture = undefined;
  }, 0);
}
window.addEventListener("click", authorize, true);
window.addEventListener("paste", authorize, true);
const listeners = new Set<(view: View) => void>();
window.addEventListener(
  "dragover",
  (event) => {
    if (event.dataTransfer?.types.includes("Files")) event.preventDefault();
  },
  true,
);
window.addEventListener(
  "drop",
  (event) => {
    if (!event.dataTransfer?.files.length) return;
    event.preventDefault();
    const target = composerTarget(event);
    if (!target) return;
    const files = event.dataTransfer.files;
    // Never expose the native path or import a subset of a multi-file drop.
    const path = files.length === 1 && files[0] ? webUtils.getPathForFile(files[0]) : "";
    const intent =
      "assistant" in target
        ? { kind: "assistant", targetKey: target.targetKey, action: { kind: "attachFile" } }
        : { kind: "attachFile", ...target };
    void ipcRenderer.invoke(dropChannel, intent, path).then(
      (view: View) => {
        for (const listener of listeners) listener(view);
      },
      () => {}, // A closed window or obsolete target cannot receive updates.
    );
  },
  true,
);

let activation: Event | undefined;
function activate(event: Event) {
  if (!event.isTrusted) return;
  activation = event;
  setTimeout(() => {
    if (activation === event) activation = undefined;
  }, 0);
}
window.addEventListener("click", activate, true);
window.addEventListener(
  "keydown",
  (event) => {
    if (!event.isComposing && !event.repeat && (event.key === "Enter" || event.key === " "))
      activate(event);
  },
  true,
);
contextBridge.exposeInMainWorld("koto", {
  local: async (...args: unknown[]) => {
    if (args.length !== 1) throw Error("拒绝访问");
    const intent = parseIntent(args[0]);
    if (intent.kind !== "read" && !intent.targetKey) throw Error("拒绝访问");
    if (intent.kind === "deleteSession") {
      const current = activation;
      activation = undefined;
      const button =
        current?.target instanceof Element
          ? current.target.closest<HTMLElement>("[data-delete-session]")
          : null;
      if (
        current?.type !== "click" ||
        current.eventPhase === Event.NONE ||
        !button ||
        button.dataset.deleteSession !== intent.sessionId ||
        button.dataset.projectId !== intent.projectId ||
        button.dataset.targetKey !== intent.targetKey ||
        button.dataset.confirmedWorktreeId !== intent.confirmedWorktreeId
      )
        throw Error("拒绝访问");
    }
    if (
      (intent.kind === "dispatch" && intent.action.kind !== "refresh") ||
      (intent.kind === "assistant" &&
        ["resolveUnknown", "discard", "retry"].includes(intent.action.kind))
    ) {
      const current = activation;
      activation = undefined;
      if (
        current?.type !== "click" ||
        current.eventPhase === Event.NONE ||
        !(current.target instanceof Element) ||
        !current.target.closest("button")
      )
        throw Error("拒绝访问");
    }
    if (intent.kind === "task" && intent.action.kind === "delete") {
      const current = activation;
      activation = undefined;
      const el =
        current?.target instanceof Element
          ? current.target.closest<HTMLElement>("[data-delete-task]")
          : undefined;
      if (
        current?.type !== "click" ||
        current.eventPhase === Event.NONE ||
        !el ||
        el.dataset.deleteTask !== intent.action.taskId ||
        el.dataset.taskScope !== intent.action.scope
      )
        throw Error("拒绝访问");
    }
    if (
      intent.kind === "pasteAttachment" ||
      (intent.kind === "assistant" && intent.action.kind === "pasteAttachment")
    ) {
      const current = gesture;
      gesture = undefined;
      if (
        !current ||
        current.event.eventPhase === Event.NONE ||
        current.target.targetKey !== intent.targetKey ||
        (intent.kind === "assistant"
          ? !("assistant" in current.target)
          : !("projectId" in current.target) ||
            current.target.projectId !== intent.projectId ||
            current.target.sessionId !== intent.sessionId)
      )
        throw Error("拒绝访问");
    }
    return ipcRenderer.invoke(localChannel, intent);
  },
  listen: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, view: View) => listener(view);
    listeners.add(listener);
    ipcRenderer.on(updatesChannel, handler);
    return () => {
      listeners.delete(listener);
      ipcRenderer.off(updatesChannel, handler);
    };
  },
  readStatus: async (...args: unknown[]) => {
    if (args.length !== 0) {
      // A fixed invalid intent exercises the real Main guard during isolation tests.
      // Never forward any renderer-supplied payload.
      if (process.argv.includes(sandboxFlag)) {
        return ipcRenderer.invoke(statusChannel, { path: "credentials" });
      }
      throw Error("拒绝访问");
    }
    return ipcRenderer.invoke(statusChannel);
  },
  system: async (...args: unknown[]) => {
    if (args.length !== 1) throw Error("拒绝访问");
    const intent = parseSystemIntent(args[0]);
    if (intent.kind !== "menu" && intent.kind !== "browsers") {
      const click = activation;
      activation = undefined;
      if (!click || click.eventPhase === Event.NONE) throw Error("拒绝访问");
    }
    return ipcRenderer.invoke(systemChannel, intent);
  },
  onSystem: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, event: SystemEvent) => listener(event);
    ipcRenderer.on(systemEvent, handler);
    return () => {
      ipcRenderer.off(systemEvent, handler);
    };
  },
} satisfies DesktopBridge);
