import { createHash } from "node:crypto";
import { join } from "node:path";
import { PrivateJsonFile } from "@koto/client-core";
import type { View } from "./access.ts";
import { defaultLayout, parseLayout, type WorkspaceLayout } from "./layout.ts";

function verifiedScope(view: View, pairing: string | undefined) {
  const project = view.projects.find((p) => p.id === view.projectId);
  if (
    !view.connected ||
    view.detail !== "ready" ||
    !view.machineId ||
    !view.sessionId ||
    !view.session?.cwd ||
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
        view.sessionId,
        view.session.cwd,
      ]),
    )
    .digest("hex");
}

export class LayoutStore {
  private current?: { scope: string; layout: WorkspaceLayout };
  private readonly directory: string;
  constructor(root: string) {
    this.directory = join(root, "layouts");
  }
  private file(scope: string) {
    return new PrivateJsonFile(this.directory, `${scope}.json`, parseLayout);
  }
  open(view: View, pairing?: string) {
    const scope = verifiedScope(view, pairing);
    if (!scope) return;
    if (this.current?.scope !== scope)
      this.current = { scope, layout: this.file(scope).load() ?? defaultLayout() };
    return this.current;
  }
  save(view: View, pairing: string | undefined, scope: string, layout: WorkspaceLayout) {
    if (!scope || verifiedScope(view, pairing) !== scope) throw Error("wrong_layout_target");
    this.file(scope).save(layout);
    this.current = { scope, layout };
  }
}
