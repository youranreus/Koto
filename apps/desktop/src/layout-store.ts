import { createHash } from "node:crypto";
import { join } from "node:path";
import { PrivateJsonFile } from "@koto/client-core";
import type { View } from "./access.ts";
import { defaultLayout, parseLayout, type WorkspaceLayout } from "./layout.ts";

function workspaceScope(view: View, pairing: string | undefined) {
  const project = view.projects.find((p) => p.id === view.projectId);
  if (
    !view.machineId ||
    !(view.sessionId ?? view.draftWorkspace?.sessionId) ||
    !(view.session?.cwd ?? view.draftWorkspace?.cwd) ||
    !project?.path ||
    (view.remote && !pairing)
  )
    return;
  return createHash("sha256")
    .update(
      JSON.stringify([
        pairing ?? null,
        view.machineId,
        project.id,
        project.path,
        view.sessionId ?? view.draftWorkspace?.sessionId,
        view.session?.cwd ?? view.draftWorkspace?.cwd,
      ]),
    )
    .digest("hex");
}

export class LayoutStore {
  private readonly drafts = new Map<string, WorkspaceLayout>();
  private current?: { scope: string; layout: WorkspaceLayout };
  private staged: { scope: string; layout: WorkspaceLayout } | undefined;
  private readonly directory: string;
  constructor(root: string) {
    this.directory = join(root, "layouts");
  }
  private file(scope: string) {
    return new PrivateJsonFile(this.directory, `${scope}.json`, parseLayout);
  }
  // Geometry can be restored before a workspace can service file and terminal requests.
  preview(view: View, pairing?: string): View["layoutPreview"] {
    const scope = workspaceScope(view, pairing);
    if (!scope || !view.connected || (view.detail !== "idle" && view.detail !== "loading")) return;
    if (this.staged?.scope !== scope) {
      this.staged =
        this.current?.scope === scope
          ? this.current
          : { scope, layout: this.file(scope).load() ?? defaultLayout() };
    }
    const { right, sessionInfoOpen, selected } = this.staged.layout;
    return {
      scope,
      right,
      sessionInfoOpen: Boolean(sessionInfoOpen),
      ...(right.mode !== "collapsed" && selected?.startsWith("terminal:")
        ? { terminalId: selected.slice("terminal:".length) }
        : {}),
    };
  }
  open(view: View, pairing?: string) {
    const scope = workspaceScope(view, pairing);
    if (!scope) return;
    if (view.draftWorkspace && !view.sessionId && view.connected) {
      const layout = this.drafts.get(scope) ?? defaultLayout();
      this.drafts.set(scope, layout);
      return { scope, layout };
    }
    const inherited = this.drafts.get(scope);
    if (inherited && view.sessionId) {
      this.file(scope).save(inherited);
      this.drafts.delete(scope);
      this.current = { scope, layout: inherited };
      this.staged = undefined;
    }
    // Follow-up prompts briefly resubscribe. Dropping this scope would dispose
    // the terminal screen while its PTY keeps running. Never load a new route here.
    if (!view.connected || view.detail === "loading")
      return this.current?.scope === scope ? this.current : undefined;
    if (view.detail !== "ready") return;
    if (this.current?.scope !== scope)
      this.current =
        this.staged?.scope === scope
          ? this.staged
          : { scope, layout: this.file(scope).load() ?? defaultLayout() };
    this.staged = undefined;
    return this.current;
  }
  save(view: View, pairing: string | undefined, scope: string, layout: WorkspaceLayout) {
    if (
      !scope ||
      !view.connected ||
      (!view.draftWorkspace && view.detail !== "ready") ||
      workspaceScope(view, pairing) !== scope
    )
      throw Error("wrong_layout_target");
    if (view.draftWorkspace && !view.sessionId) {
      this.drafts.set(scope, layout);
      return;
    }
    this.file(scope).save(layout);
    this.staged = undefined;
    this.current = { scope, layout };
  }
}
