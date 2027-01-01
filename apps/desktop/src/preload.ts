import { contextBridge, ipcRenderer, webUtils } from "electron";
import {
  childChannel,
  completionChannel,
  type DesktopBridge,
  dropChannel,
  localChannel,
  parseChildQuery,
  parseCompletion,
  parseIntent,
  parseSide,
  parseUsage,
  projectChannel,
  sandboxFlag,
  sideChannel,
  statusChannel,
  updatesChannel,
  usageChannel,
  type View,
} from "./access.ts";
import { copyChannel } from "./clipboard.ts";
import { devChannel } from "./dev-access.ts";
import { diffChannel, gitGesture, parseDiffRequest } from "./diff-access.ts";
import { fileChannel, parseFileRequest } from "./file-access.ts";
import { htmlChannel } from "./html-access.ts";
import { parseSettings, settingsChannel, settingsGesture } from "./settings-access.ts";
import { parseSystemIntent, systemChannel, systemEvent } from "./system-access.ts";
import type { SystemEvent } from "./system-types.ts";
import { onTerminal } from "./terminal-output-preload.ts";
import { receiveTerminalMenu, terminal } from "./terminal-preload.ts";
import { type UpdateState, updateChannel } from "./update-feed.ts";

function targetElement(event: Event): Element | null {
  if (event.target instanceof Element) return event.target;
  if (event.target instanceof Node) return event.target.parentElement;
  return null;
}

function composerTarget(event: Event) {
  const el = targetElement(event);
  if (!event.isTrusted || !el) return;
  const area = el.closest<HTMLElement>("[data-composer]");
  if (!area) return;
  const { targetKey, projectId, sessionId } = area.dataset;
  if (targetKey && area.dataset.assistant !== undefined)
    return { targetKey, assistant: true } as const;
  if (targetKey && projectId) return { targetKey, projectId, ...(sessionId ? { sessionId } : {}) };
}

// A click/paste grants one synchronous clipboard action in that editor only.
let gesture: { event: Event; target: NonNullable<ReturnType<typeof composerTarget>> } | undefined;
function authorize(event: Event) {
  const el = targetElement(event);
  if (
    !el ||
    !(event.type === "paste"
      ? el.closest("textarea,[data-lexical-editor]")
      : el.closest("[data-paste-attachment]"))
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
    if (event.dataTransfer?.types.includes("Files")) {
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
    }
  },
  true,
);
// Only native File objects from the trusted event cross this boundary.
// Never accept a path supplied by the renderer or silently drop a file.
function importFiles(target: NonNullable<ReturnType<typeof composerTarget>>, files: FileList) {
  const paths = Array.from(files, (file) => webUtils.getPathForFile(file));
  const intent =
    "assistant" in target
      ? { kind: "assistant", targetKey: target.targetKey, action: { kind: "attachFile" } }
      : { kind: "attachFile", ...target };
  return ipcRenderer.invoke(dropChannel, intent, paths);
}

window.addEventListener(
  "drop",
  (event) => {
    if (!event.dataTransfer?.files.length) return;
    event.preventDefault();
    const target = composerTarget(event);
    if (!target) return;
    void importFiles(target, event.dataTransfer.files).then(
      (view: View) => {
        if (!view.sideLease) for (const listener of listeners) listener(view);
      },
      () => {}, // A closed window or obsolete target cannot receive updates.
    );
  },
  true,
);

function captureActivation(event: Event) {
  // Snapshot the visible control before a renderer handler can relabel it.
  const button = event.target instanceof Element ? event.target.closest("button") : null;
  const settingsControl =
    button ??
    (event.target instanceof HTMLInputElement && event.target.dataset.settingsAction
      ? event.target
      : null);
  return {
    event,
    targetKey: button?.dataset.collaborationTarget,
    dispatch: button?.dataset.dispatchAction,
    settings: settingsControl?.dataset.settingsAction,
    settingsFromInput: settingsControl instanceof HTMLInputElement,
    git: button?.dataset.gitAction,
    assistant: button?.dataset.assistantAction,
    projects:
      button?.dataset.projectsAction ??
      ((event.type === "focusout" ||
        (event.type === "keydown" && event instanceof KeyboardEvent && event.key === "Enter")) &&
      (event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLInputElement)
        ? event.target.dataset.projectsAction
        : undefined),
  };
}
let activation: ReturnType<typeof captureActivation> | undefined;
function activate(event: Event) {
  if (!event.isTrusted) return;
  activation = captureActivation(event);
  setTimeout(() => {
    if (activation?.event === event) activation = undefined;
  }, 0);
}
const editedInstructions = new WeakMap<HTMLTextAreaElement, string>();
const editedProjectInputs = new WeakMap<HTMLInputElement, string>();
const editedSettingsActions = new Set<string>();
window.addEventListener("click", activate, true);
window.addEventListener(
  "input",
  (event) => {
    if (
      event.isTrusted &&
      event.target instanceof HTMLTextAreaElement &&
      event.target.dataset.projectsAction
    )
      editedInstructions.set(event.target, event.target.value);
    if (
      event.isTrusted &&
      event.target instanceof HTMLInputElement &&
      event.target.dataset.projectsAction
    )
      editedProjectInputs.set(event.target, event.target.value);
    if (
      event.isTrusted &&
      event.target instanceof HTMLInputElement &&
      event.target.dataset.settingsAction
    ) {
      editedSettingsActions.add(event.target.dataset.settingsAction);
    }
  },
  true,
);
window.addEventListener(
  "focusout",
  (event) => {
    if (
      event.isTrusted &&
      event.target instanceof HTMLTextAreaElement &&
      editedInstructions.get(event.target) === event.target.value
    )
      activate(event);
    if (
      event.isTrusted &&
      event.target instanceof HTMLInputElement &&
      event.target.dataset.projectsAction &&
      editedProjectInputs.get(event.target) === event.target.value
    )
      activate(event);
    if (
      event.isTrusted &&
      event.target instanceof HTMLInputElement &&
      event.target.dataset.settingsAction &&
      editedSettingsActions.has(event.target.dataset.settingsAction)
    ) {
      activate(event);
    }
  },
  true,
);
window.addEventListener(
  "keydown",
  (event) => {
    if (!event.isComposing && !event.repeat && (event.key === "Enter" || event.key === " ")) {
      activate(event);
    }
  },
  true,
);

contextBridge.exposeInMainWorld("koto", {
  async copy(text: string, html?: string) {
    const event = activation?.event;
    activation = undefined;
    if (
      !event ||
      event.eventPhase === Event.NONE ||
      (event.type !== "click" && event.type !== "keydown") ||
      !targetElement(event)?.closest("button, [role=button], [role=menuitem], a, input") ||
      typeof text !== "string"
    )
      throw Error("拒绝访问");
    await ipcRenderer.invoke(copyChannel, text, ...(html === undefined ? [] : [html]));
  },
  terminal,
  onTerminal,
  onUpdates(listener) {
    let active = true;
    let seen = false;
    const receive = (_: unknown, state: UpdateState) => {
      seen = true;
      listener(state);
    };
    ipcRenderer.on(updateChannel, receive);
    void ipcRenderer.invoke(updateChannel).then(
      (state) => {
        if (active && !seen && state) listener(state);
      },
      () => {},
    );
    return () => {
      active = false;
      ipcRenderer.removeListener(updateChannel, receive);
    };
  },
  settings: async (...args: unknown[]) => {
    const input = parseSettings(args);
    const needed = settingsGesture(input);
    if (needed) {
      const click = activation;
      activation = undefined;
      const validClick = click?.event.type === "click";
      const validInputCommit =
        (input.kind === "tool" || input.kind === "updateAssistant") &&
        click?.settingsFromInput === true &&
        ((click.event.type === "keydown" &&
          click.event instanceof KeyboardEvent &&
          click.event.key === "Enter") ||
          click.event.type === "focusout");
      if (
        (!validClick && !validInputCommit) ||
        click.event.eventPhase === Event.NONE ||
        click.settings !== needed
      )
        throw Error("拒绝访问");
      if (validInputCommit) editedSettingsActions.delete(needed);
    }
    return ipcRenderer.invoke(settingsChannel, input);
  },
  projects: async (...args: unknown[]) => {
    if (args.length !== 1) throw Error("拒绝访问");
    if ((args[0] as { kind?: string })?.kind !== "read") {
      const click = activation;
      activation = undefined;
      if (
        !click ||
        (click.event.type !== "click" &&
          !(
            click.event.type === "focusout" &&
            click.event.target instanceof HTMLTextAreaElement &&
            (args[0] as { kind?: string })?.kind === "instructions" &&
            editedInstructions.get(click.event.target) ===
              (args[0] as { projectInstructions?: string }).projectInstructions
          ) &&
          !(
            (args[0] as { kind?: string })?.kind === "renameMachine" &&
            click.event.target instanceof HTMLInputElement &&
            ((click.event.type === "keydown" &&
              click.event instanceof KeyboardEvent &&
              click.event.key === "Enter") ||
              click.event.type === "focusout") &&
            editedProjectInputs.get(click.event.target) === click.event.target.value &&
            click.event.target.value.trim() === (args[0] as { name?: string }).name
          )) ||
        click.event.eventPhase === Event.NONE ||
        !click.projects ||
        click.projects !== JSON.stringify(args[0])
      )
        throw Error("拒绝访问");
    }
    return ipcRenderer.invoke(projectChannel, args[0]);
  },
  diff: async (...args: unknown[]) => {
    const request = parseDiffRequest(args);
    if (request.kind === "file" || request.kind === "commit") {
      const click = activation;
      activation = undefined;
      if (
        click?.event.type !== "click" ||
        click.event.eventPhase === Event.NONE ||
        click.git !== gitGesture(request)
      )
        throw Error("拒绝访问");
    }
    return ipcRenderer.invoke(diffChannel, request);
  },
  devService: async (input) => {
    if (input.kind === "open" || input.kind === "external") {
      const event = activation?.event;
      activation = undefined;
      if (!event || !["click", "keydown"].includes(event.type)) throw Error("拒绝访问");
    }
    return ipcRenderer.invoke(devChannel, input);
  },
  html: (input) => ipcRenderer.invoke(htmlChannel, input),
  files: async (...args: unknown[]) => ipcRenderer.invoke(fileChannel, parseFileRequest(args)),
  subscriptionUsage: async (...args: unknown[]) =>
    ipcRenderer.invoke(usageChannel, parseUsage(args)),
  complete: async (...args: unknown[]) =>
    ipcRenderer.invoke(completionChannel, parseCompletion(args)),
  local: async (...args: unknown[]) => {
    if (args.length !== 1) throw Error("拒绝访问");
    const intent = parseIntent(args[0]);
    if (intent.kind !== "read" && !intent.targetKey) throw Error("拒绝访问");
    if (
      intent.kind === "draftAction" &&
      (intent.action === "discard" || intent.action === "confirmDiscard")
    ) {
      const current = activation?.event;
      activation = undefined;
      const button =
        current?.target instanceof Element
          ? current.target.closest<HTMLElement>("[data-discard-draft]")
          : null;
      if (
        current?.type !== "click" ||
        current.eventPhase === Event.NONE ||
        !button ||
        button.dataset.discardDraft !== intent.id ||
        button.dataset.targetKey !== intent.targetKey ||
        (intent.action === "confirmDiscard" &&
          !button.closest('[role="alertdialog"][data-koto-layer]'))
      )
        throw Error("拒绝访问");
    }
    if (intent.kind === "deleteSession") {
      const current = activation?.event;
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
    if (intent.kind === "removeWorktree") {
      const current = activation?.event;
      activation = undefined;
      const button =
        current?.target instanceof Element
          ? current.target.closest<HTMLElement>("[data-remove-worktree]")
          : null;
      if (
        current?.type !== "click" ||
        current.eventPhase === Event.NONE ||
        !button ||
        button.dataset.removeWorktree !== intent.worktreeId ||
        button.dataset.projectId !== intent.projectId ||
        button.dataset.targetKey !== intent.targetKey ||
        (intent.force === true) !== (button.dataset.forceRemoveWorktree === "true")
      )
        throw Error("拒绝访问");
    }
    if (
      (intent.kind === "dispatch" &&
        !["refresh", "prepare", "options"].includes(intent.action.kind)) ||
      (intent.kind === "assistant" &&
        ["approve", "resolveUnknown", "discard", "retry"].includes(intent.action.kind))
    ) {
      const current = activation;
      activation = undefined;
      if (
        current?.event.type !== "click" ||
        current.event.eventPhase === Event.NONE ||
        current.targetKey !== intent.targetKey ||
        current[intent.kind] !== JSON.stringify(intent.action)
      )
        throw Error("拒绝访问");
    }
    if (intent.kind === "task" && intent.action.kind === "delete") {
      const current = activation?.event;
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
      (intent.kind === "assistant" &&
        (intent.action.kind === "pasteAttachment" || intent.action.kind === "pasteText"))
    ) {
      const current = gesture;
      gesture = undefined;
      if (
        !current ||
        current.event.eventPhase === Event.NONE ||
        current.target.targetKey !== intent.targetKey ||
        (intent.kind === "assistant" &&
          intent.action.kind === "pasteText" &&
          (!(current.event instanceof ClipboardEvent) ||
            current.event.clipboardData?.getData("text/plain") !== intent.action.text)) ||
        (intent.kind === "assistant"
          ? !("assistant" in current.target)
          : !("projectId" in current.target) ||
            current.target.projectId !== intent.projectId ||
            current.target.sessionId !== intent.sessionId)
      )
        throw Error("拒绝访问");
      // Paste always goes through Main's native clipboard confirmation,
      // including multi-file selections. Only drop grants paths directly.
    }
    return ipcRenderer.invoke(localChannel, intent);
  },
  side: async (...args: unknown[]) => ipcRenderer.invoke(sideChannel, parseSide(args)),
  listenSide: (listener) => {
    const handler = (_: Electron.IpcRendererEvent, v: View) => {
      if (v.sideLease) listener(v);
    };
    ipcRenderer.on(updatesChannel, handler);
    return () => ipcRenderer.off(updatesChannel, handler);
  },
  subagents: async (...args: unknown[]) => ipcRenderer.invoke(childChannel, parseChildQuery(args)),
  listen: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, view: View) => {
      if (!view.sideLease) listener(view);
    };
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
    if (intent.kind !== "menu" && intent.kind !== "browsers" && intent.kind !== "metrics") {
      const click = activation?.event;
      activation = undefined;
      if (!click || click.eventPhase === Event.NONE) throw Error("拒绝访问");
    }
    return ipcRenderer.invoke(systemChannel, intent);
  },
  onSystem: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, event: SystemEvent) => {
      if (event.kind === "command" && event.command === "terminal")
        receiveTerminalMenu(() => listener(event));
      else listener(event);
    };
    ipcRenderer.on(systemEvent, handler);
    return () => {
      ipcRenderer.off(systemEvent, handler);
    };
  },
} satisfies DesktopBridge);
