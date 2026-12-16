import { describe, expect, it } from "vitest";
import { createInitialMockBridge } from "./mock-bridge.ts";

describe("createInitialMockBridge", () => {
  it("returns the shared initial mock scenario with projects, harnesses, directory, and rows", async () => {
    const bridge = createInitialMockBridge();
    const view = await bridge.local({ kind: "read" });

    expect(view.revision).toBe(1);
    expect(view.connected).toBe(true);
    expect(view.needsSetup).toBe(false);
    expect(view.targetKey).toBeTruthy();
    expect(view.projects.length).toBeGreaterThanOrEqual(2);
    expect(view.harnesses.length).toBeGreaterThanOrEqual(2);
    expect(view.directory?.items.length).toBeGreaterThanOrEqual(2);
    expect(view.session?.title).toBeTruthy();
    expect(view.rows.length).toBeGreaterThanOrEqual(2);
    expect(view.workbench?.layout).toBeDefined();
  });

  it("supports switching to new session, saving drafts, sending messages, and notifying listeners", async () => {
    const bridge = createInitialMockBridge();
    const received: number[] = [];
    const stop = bridge.listen((next) => received.push(next.revision));

    const initial = await bridge.local({ kind: "read" });
    const targetKey = initial.targetKey ?? "";
    const project = initial.projects[0];
    expect(project).toBeDefined();
    if (!project) return;

    const draftView = await bridge.local({
      kind: "startSession",
      targetKey,
      machineId: initial.machineId ?? "mock-mac",
      projectId: project.id,
      projectPath: project.path,
    });
    expect(draftView.sessionId).toBeUndefined();
    expect(draftView.session).toBeUndefined();
    expect(draftView.revision).toBeGreaterThan(initial.revision);

    const savedDraft = await bridge.local({
      kind: "draft",
      targetKey,
      projectId: project.id,
      prompt: "验证热更新",
      harnessId: "claude",
      runtimeMode: "auto-accept-edits",
    });
    expect(savedDraft.composer?.prompt).toBe("验证热更新");
    expect(savedDraft.composer?.runtimeMode).toBe("auto-accept-edits");

    const sent = await bridge.local({
      kind: "send",
      targetKey,
      projectId: project.id,
      harnessId: "claude",
      prompt: "请检查组件样式",
    });
    expect(sent.sessionId).toBeTruthy();
    expect(sent.rows.some((row) => row.kind === "user" && row.text === "请检查组件样式")).toBe(
      true,
    );
    expect(sent.rows.some((row) => row.kind === "assistant")).toBe(true);
    expect(received.length).toBeGreaterThanOrEqual(2);

    stop();
  });

  it("provides mock status, completions, and layout updates without touching external services", async () => {
    const bridge = createInitialMockBridge();
    const status = await bridge.readStatus();
    expect(status).toEqual({
      service: "enabled",
      automation: "granted",
      disk: "granted",
      browserCount: 1,
    });

    const initial = await bridge.local({ kind: "read" });
    const items = await bridge.complete?.({
      kind: "file",
      targetKey: initial.targetKey ?? "dev-mock-m1",
      projectId: initial.projectId ?? "koto",
      query: "controls",
    });
    expect(Array.isArray(items)).toBe(true);
    expect((items?.length ?? 0) > 0).toBe(true);
  });
});
