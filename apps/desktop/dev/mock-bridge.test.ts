import { describe, expect, it, vi } from "vitest";
import type { View } from "../src/access.ts";
import type { TerminalFrame } from "../src/terminal-access.ts";
import {
  buildScenarioUrl,
  createInitialMockBridge,
  createMockScenarioController,
  MOCK_SCENARIOS,
  parseScenarioId,
} from "./mock-bridge.ts";

function decodeFrames(frames: readonly TerminalFrame[]): string {
  const decoder = new TextDecoder();
  return frames.map((frame) => decoder.decode(frame.data)).join("");
}

describe("mock scenario catalog and URL helpers", () => {
  it("exposes scenarios covering normal, streaming, approval, offline, failure, and workbench flows", () => {
    const ids = MOCK_SCENARIOS.map((item) => item.id);
    expect(ids).toEqual(["default", "streaming", "approval", "offline", "failure", "workbench"]);
    expect(parseScenarioId("approval")).toBe("approval");
    expect(parseScenarioId("unknown", "default")).toBe("default");
    expect(buildScenarioUrl("/app", { scenario: "approval", theme: "dark" })).toBe(
      "/app?scenario=approval&theme=dark",
    );
    expect(buildScenarioUrl("http://127.0.0.1:5173/app", { scenario: "default" })).toBe(
      "http://127.0.0.1:5173/app?scenario=default",
    );
  });
});

describe("createInitialMockBridge", () => {
  it("returns the shared initial mock scenario with projects, harnesses, directory, and rows", async () => {
    const bridge = createInitialMockBridge();
    const view = await bridge.local({ kind: "read" });

    expect(view.revision).toBeGreaterThanOrEqual(1);
    expect(view.connected).toBe(true);
    expect(view.needsSetup).toBe(false);
    expect(view.targetKey).toBeTruthy();
    expect(view.projects.length).toBeGreaterThanOrEqual(2);
    expect(view.harnesses.length).toBeGreaterThanOrEqual(2);
    expect(view.directory?.items.length).toBeGreaterThanOrEqual(2);
    expect(view.session?.title).toBeTruthy();
    expect(view.rows.length).toBeGreaterThanOrEqual(2);
    expect(view.workbench?.layout).toBeDefined();
    expect(view.terminals?.items.length).toBeGreaterThanOrEqual(1);
    expect(view.changedFilesCount).toBeGreaterThan(0);
  });
});

describe("createMockScenarioController", () => {
  it("supports switching projects, creating a new session, and streaming replies cleanly", async () => {
    vi.useFakeTimers();
    try {
      const controller = createMockScenarioController({
        initialScenario: "default",
        stepDelayMs: 40,
      });
      const { bridge } = controller;
      const seen: View[] = [];
      const stopListen = bridge.listen((next) => seen.push(next));

      const initial = await bridge.local({ kind: "read" });
      const targetKey = initial.targetKey ?? "";
      const secondProject = initial.projects[1];
      expect(secondProject).toBeDefined();
      if (!secondProject) return;

      const switched = await bridge.local({
        kind: "select",
        targetKey,
        projectId: secondProject.id,
      });
      expect(switched.projectId).toBe(secondProject.id);
      expect(switched.sessionId).toBeUndefined();

      const started = await bridge.local({
        kind: "startSession",
        targetKey,
        machineId: initial.machineId ?? "mock-mac",
        projectId: secondProject.id,
        projectPath: secondProject.path,
      });
      expect(started.projectId).toBe(secondProject.id);
      expect(started.sessionId).toBeUndefined();

      const sent = await bridge.local({
        kind: "send",
        targetKey,
        projectId: secondProject.id,
        harnessId: "claude",
        prompt: "帮我检查组件文档结构",
      });
      expect(sent.sessionId).toBeTruthy();
      expect(sent.turnActive).toBe(true);
      expect(sent.stopTarget).toBeDefined();
      expect(
        sent.rows.some((row) => row.kind === "user" && row.text === "帮我检查组件文档结构"),
      ).toBe(true);

      // Advance streaming ticks and confirm progressive assistant output completes.
      await vi.advanceTimersByTimeAsync(400);
      const latest = await bridge.local({ kind: "read" });
      expect(latest.turnActive).toBe(false);
      expect(latest.stopTarget).toBeUndefined();
      const assistant = latest.rows.findLast((row) => row.kind === "assistant");
      expect(assistant?.text).toContain("帮我检查组件文档结构");
      expect(assistant?.durationMs).toBeGreaterThan(0);
      expect(seen.length).toBeGreaterThanOrEqual(4);

      stopListen();
      controller.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("handles permission approval and decline paths cleanly", async () => {
    vi.useFakeTimers();
    try {
      const controller = createMockScenarioController({
        initialScenario: "approval",
        stepDelayMs: 30,
      });
      const { bridge } = controller;

      // Path 1: Accept permission
      const start = await bridge.local({ kind: "read" });
      const request = start.requests?.[0];
      expect(request?.kind).toBe("permission");
      if (!request) return;

      const approved = await bridge.local({
        kind: "answer",
        targetKey: start.targetKey ?? "",
        sessionId: request.sessionId,
        turnId: request.turnId,
        requestId: request.requestId,
        decision: "accept",
      });
      expect(approved.requests ?? []).toHaveLength(0);
      expect(approved.turnActive).toBe(true);

      await vi.advanceTimersByTimeAsync(400);
      const afterApprove = await bridge.local({ kind: "read" });
      expect(afterApprove.turnActive).toBe(false);
      expect(
        afterApprove.rows.some((row) => row.kind === "assistant" && row.text.includes("允许")),
      ).toBe(true);

      // Path 2: Reset and decline permission
      const resetView = controller.reset();
      const resetReq = resetView.requests?.[0];
      expect(resetReq?.kind).toBe("permission");
      if (!resetReq) return;

      const declined = await bridge.local({
        kind: "answer",
        targetKey: resetView.targetKey ?? "",
        sessionId: resetReq.sessionId,
        turnId: resetReq.turnId,
        requestId: resetReq.requestId,
        decision: "decline",
      });
      expect(declined.requests ?? []).toHaveLength(0);
      expect(declined.turnActive).toBe(false);
      expect(
        declined.rows.some((row) => row.kind === "assistant" && row.text.includes("拒绝")),
      ).toBe(true);

      controller.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("supports offline draft editing and preserves the draft after reconnecting", async () => {
    vi.useFakeTimers();
    try {
      const controller = createMockScenarioController({
        initialScenario: "offline",
        stepDelayMs: 30,
      });
      const { bridge } = controller;

      const start = await bridge.local({ kind: "read" });
      expect(start.connected).toBe(false);
      expect(start.projectId).toBeTruthy();
      expect(start.sessionId).toBeTruthy();

      const drafted = await bridge.local({
        kind: "draft",
        targetKey: start.targetKey ?? "",
        projectId: start.projectId ?? "koto",
        ...(start.sessionId ? { sessionId: start.sessionId } : {}),
        prompt: "离线期间补充的排查思路",
      });
      expect(drafted.connected).toBe(false);
      expect(drafted.composer?.prompt).toBe("离线期间补充的排查思路");

      const reconnected = await bridge.local({
        kind: "connect",
        targetKey: start.targetKey ?? "",
      });
      expect(reconnected.connected).toBe(true);
      expect(reconnected.composer?.prompt).toBe("离线期间补充的排查思路");

      controller.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("supports failed message retry and discard flows", async () => {
    vi.useFakeTimers();
    try {
      const controller = createMockScenarioController({
        initialScenario: "failure",
        stepDelayMs: 30,
      });
      const { bridge } = controller;

      // Path 1: Retry failed message
      const start = await bridge.local({ kind: "read" });
      expect(start.failed?.id).toBeTruthy();
      expect(start.failed?.prompt).toBeTruthy();

      const retried = await bridge.local({
        kind: "retryFailed",
        targetKey: start.targetKey ?? "",
        projectId: start.projectId ?? "koto",
        ...(start.sessionId ? { sessionId: start.sessionId } : {}),
        failedId: start.failed?.id ?? "",
      });
      expect(retried.failed).toBeUndefined();
      expect(retried.turnActive).toBe(true);

      await vi.advanceTimersByTimeAsync(400);
      const afterRetry = await bridge.local({ kind: "read" });
      expect(afterRetry.turnActive).toBe(false);
      expect(
        afterRetry.rows.some((row) => row.kind === "assistant" && row.text.includes("重试")),
      ).toBe(true);

      // Path 2: Replay restores failure, then discard clears it without sending
      const replayed = controller.replay();
      expect(replayed.failed?.id).toBeTruthy();
      const rowCountBeforeDiscard = replayed.rows.length;

      const discarded = await bridge.local({
        kind: "discardFailed",
        targetKey: replayed.targetKey ?? "",
        projectId: replayed.projectId ?? "koto",
        ...(replayed.sessionId ? { sessionId: replayed.sessionId } : {}),
        failedId: replayed.failed?.id ?? "",
      });
      expect(discarded.failed).toBeUndefined();
      expect(discarded.rows.length).toBe(rowCountBeforeDiscard);

      controller.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("provides mock files, search, git diff operations, and simulated user terminal output", async () => {
    vi.useFakeTimers();
    try {
      const controller = createMockScenarioController({
        initialScenario: "workbench",
        stepDelayMs: 25,
      });
      const { bridge } = controller;
      const view = await bridge.local({ kind: "read" });
      const target = {
        targetKey: view.targetKey ?? "",
        sessionId: view.sessionId ?? "",
        scope: view.workbench?.scope ?? "",
      };

      // Mock files: list, nested list, search, read
      const rootList = await bridge.files?.({ ...target, kind: "list", path: "." });
      expect(rootList?.kind).toBe("list");
      if (rootList?.kind === "list") {
        expect(rootList.entries.some((entry) => entry.name === "packages" && entry.directory)).toBe(
          true,
        );
      }

      const searchText = await bridge.files?.({
        ...target,
        kind: "search",
        query: "DesignProvider",
        mode: "text",
      });
      expect(searchText?.kind).toBe("search");
      if (searchText?.kind === "search") {
        expect(searchText.matches.length).toBeGreaterThan(0);
      }

      const fileRead = await bridge.files?.({
        ...target,
        kind: "read",
        readId: "r-1",
        path: "README.md",
      });
      expect(fileRead?.kind).toBe("read");
      if (fileRead?.kind === "read" && fileRead.document.kind === "text") {
        expect(fileRead.document.text.length).toBeGreaterThan(20);
      }

      // Mock diff: summary, patch, validate, stage/unstage
      const summary = await bridge.diff?.({ ...target, kind: "summary" });
      expect(summary?.kind).toBe("summary");
      if (summary?.kind !== "summary") return;
      expect(summary.summary.files.length).toBeGreaterThanOrEqual(2);
      const firstFile = summary.summary.files[0];
      expect(firstFile).toBeDefined();
      if (!firstFile) return;

      const patch = await bridge.diff?.({
        ...target,
        kind: "patch",
        reviewId: summary.reviewId,
        path: firstFile.path,
        range: "all",
        context: true,
      });
      expect(patch?.kind).toBe("patch");
      if (patch?.kind === "patch") {
        expect(patch.patch.patch).toContain("@@");
      }

      const validated = await bridge.diff?.({
        ...target,
        kind: "validate",
        reviewId: summary.reviewId,
        path: firstFile.path,
        range: "all",
      });
      expect(validated?.kind).toBe("validated");

      // Mock terminal: initial buffered output + simulated command input
      const frames: TerminalFrame[] = [];
      const stopTerm = bridge.onTerminal?.((frame) => {
        frames.push(frame);
      });
      await vi.advanceTimersByTimeAsync(100);
      expect(decodeFrames(frames)).toContain("模拟终端");

      const termId = view.terminals?.activeId ?? "term-1";
      await bridge.terminal?.({
        ...target,
        kind: "input",
        id: termId,
        data: "git status\r",
      });
      await vi.advanceTimersByTimeAsync(100);
      expect(decodeFrames(frames)).toContain("feat/electron-dev-environment");

      const scripts = await bridge.terminal?.({ ...target, kind: "scripts" });
      expect((scripts?.length ?? 0) > 0).toBe(true);

      stopTerm?.();
      controller.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("isolates mid-stream reset and scenario switch so stale timers or subscriptions never write back, and replay restores the flow", async () => {
    vi.useFakeTimers();
    try {
      const controller = createMockScenarioController({
        initialScenario: "streaming",
        stepDelayMs: 50,
      });
      const { bridge } = controller;

      const streamingView = await bridge.local({ kind: "read" });
      expect(streamingView.turnActive).toBe(true);
      const oldTargetKey = streamingView.targetKey;
      const oldRevision = streamingView.revision;

      // Let one tick progress mid-stream.
      await vi.advanceTimersByTimeAsync(60);
      const midStream = await bridge.local({ kind: "read" });
      expect(midStream.revision).toBeGreaterThan(oldRevision);

      // Register a subscription and then unsubscribe it before switching.
      const unsubscribedSeen: View[] = [];
      const stopOld = bridge.listen((next) => unsubscribedSeen.push(next));
      stopOld();

      // Switch to offline scenario mid-stream.
      const receivedAfterSwitch: View[] = [];
      const stopNew = bridge.listen((next) => receivedAfterSwitch.push(next));

      const offlineView = controller.selectScenario("offline");
      expect(offlineView.connected).toBe(false);
      expect(offlineView.turnActive).toBeFalsy();
      expect(offlineView.targetKey).not.toBe(oldTargetKey);
      expect(offlineView.revision).toBeGreaterThan(midStream.revision);

      // Advance well past all old streaming timers; offline view must remain untouched.
      await vi.advanceTimersByTimeAsync(2000);
      const afterWait = await bridge.local({ kind: "read" });
      expect(afterWait.revision).toBe(offlineView.revision);
      expect(afterWait.targetKey).toBe(offlineView.targetKey);
      expect(afterWait.connected).toBe(false);
      expect(afterWait.turnActive).toBeFalsy();
      expect(unsubscribedSeen).toEqual([]);
      // Only the switch event itself should have been emitted, zero stale stream updates.
      expect(receivedAfterSwitch.map((v) => v.targetKey)).toEqual([offlineView.targetKey]);

      // Now switch back to streaming, advance partially, reset mid-stream, and replay.
      const streamAgain = controller.selectScenario("streaming");
      await vi.advanceTimersByTimeAsync(60);
      const midAgain = await bridge.local({ kind: "read" });
      const resetStream = controller.reset();
      expect(resetStream.targetKey).not.toBe(streamAgain.targetKey);
      expect(resetStream.revision).toBeGreaterThan(midAgain.revision);

      // Let reset run to completion and snapshot the final assistant text.
      await vi.advanceTimersByTimeAsync(2000);
      const finishedFirst = await bridge.local({ kind: "read" });
      expect(finishedFirst.turnActive).toBe(false);
      const firstFinalText = finishedFirst.rows.findLast((r) => r.kind === "assistant")?.text;
      expect(firstFinalText).toBeTruthy();

      // Replay restores the exact same starting state & final streaming result.
      const replayedStart = controller.replay();
      expect(replayedStart.turnActive).toBe(true);
      expect(replayedStart.targetKey).not.toBe(finishedFirst.targetKey);
      await vi.advanceTimersByTimeAsync(2000);
      const finishedReplay = await bridge.local({ kind: "read" });
      expect(finishedReplay.turnActive).toBe(false);
      const replayFinalText = finishedReplay.rows.findLast((r) => r.kind === "assistant")?.text;
      expect(replayFinalText).toBe(firstFinalText);

      stopNew();
      controller.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops streaming immediately without further stale updates and supports diff staging/commit", async () => {
    vi.useFakeTimers();
    try {
      const controller = createMockScenarioController({
        initialScenario: "streaming",
        stepDelayMs: 50,
      });
      const { bridge } = controller;
      expect((await bridge.local({ kind: "read" })).turnActive).toBe(true);
      await vi.advanceTimersByTimeAsync(60);
      const mid = await bridge.local({ kind: "read" });
      expect(mid.stopTarget).toBeDefined();
      if (!mid.stopTarget) return;

      const stopped = await bridge.local({
        kind: "stop",
        targetKey: mid.targetKey ?? "",
        sessionId: mid.stopTarget.sessionId,
        turnId: mid.stopTarget.turnId,
      });
      expect(stopped.turnActive).toBe(false);
      expect(stopped.stopTarget).toBeUndefined();

      await vi.advanceTimersByTimeAsync(1000);
      const afterWait = await bridge.local({ kind: "read" });
      expect(afterWait.revision).toBe(stopped.revision);

      // Diff stage + commit
      const target = {
        targetKey: stopped.targetKey ?? "",
        sessionId: stopped.sessionId ?? "",
        scope: stopped.workbench?.scope ?? "",
      };
      const summary = await bridge.diff?.({ ...target, kind: "summary" });
      expect(summary?.kind).toBe("summary");
      if (summary?.kind !== "summary") return;
      const unstaged = summary.summary.files.find((f) => f.unstaged);
      expect(unstaged).toBeDefined();
      if (!unstaged) return;

      const stagedRes = await bridge.diff?.({
        ...target,
        kind: "file",
        reviewId: summary.reviewId,
        path: unstaged.path,
        action: "stage",
      });
      expect(stagedRes).toEqual({ kind: "closed" });

      const afterStage = await bridge.diff?.({ ...target, kind: "summary" });
      expect(afterStage?.kind).toBe("summary");
      if (afterStage?.kind === "summary") {
        expect(afterStage.summary.stagedCount).toBe(2);
        expect(afterStage.summary.unstagedCount).toBe(0);
      }

      controller.dispose();
      // Disposing cleans up all timers and prevents further state mutations.
      const seenAfterDispose: View[] = [];
      bridge.listen((next) => seenAfterDispose.push(next));
      await vi.advanceTimersByTimeAsync(500);
      expect(seenAfterDispose).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("handles newSession project switching, rejects stale targetKey intents, and supports deferred autoStart", async () => {
    vi.useFakeTimers();
    try {
      const controller = createMockScenarioController({
        initialScenario: "streaming",
        stepDelayMs: 40,
        autoStart: false,
        autoReplayTerminal: false,
      });
      const { bridge } = controller;

      // With autoStart: false, timers stay paused until selectScenario is called.
      const beforeStart = await bridge.local({ kind: "read" });
      await vi.advanceTimersByTimeAsync(500);
      expect((await bridge.local({ kind: "read" })).revision).toBe(beforeStart.revision);

      // With autoReplayTerminal: false, subscribing does not auto-emit until replayTerminalOutputs().
      const termFrames: TerminalFrame[] = [];
      const stopTerm = bridge.onTerminal?.((frame) => {
        termFrames.push(frame);
      });
      await vi.advanceTimersByTimeAsync(100);
      expect(termFrames).toHaveLength(0);
      controller.replayTerminalOutputs();
      await vi.advanceTimersByTimeAsync(50);
      expect(termFrames).toHaveLength(1);
      stopTerm?.();

      // Switch to default and verify newSession switches projects on the New Session screen.
      const defaultView = controller.selectScenario("default");
      const oldTargetKey = defaultView.targetKey ?? "";
      const draftStart = await bridge.local({
        kind: "startSession",
        targetKey: oldTargetKey,
        machineId: defaultView.machineId ?? "mock-mac",
        projectId: "koto",
        projectPath: "/mock/workspace/koto",
      });
      expect(draftStart.projectId).toBe("koto");
      expect(draftStart.sessionId).toBeUndefined();

      const switchedProject = await bridge.local({
        kind: "newSession",
        targetKey: oldTargetKey,
        projectId: "docs",
      });
      expect(switchedProject.projectId).toBe("docs");
      expect(switchedProject.sessionId).toBeUndefined();
      expect(switchedProject.notice).toBeUndefined();

      // Reset creates a fresh targetKey; late intents carrying oldTargetKey must not mutate state.
      const offlineView = controller.selectScenario("offline");
      const staleSend = await bridge.local({
        kind: "send",
        targetKey: oldTargetKey,
        projectId: "docs",
        harnessId: "claude",
        prompt: "延迟到达的旧消息",
      });
      expect(staleSend.targetKey).toBe(offlineView.targetKey);
      expect(staleSend.revision).toBe(offlineView.revision);
      expect(staleSend.connected).toBe(false);

      const staleDiff = await bridge.diff?.({
        targetKey: oldTargetKey,
        sessionId: "mock-session-1",
        scope: offlineView.workbench?.scope ?? "",
        kind: "commit",
        reviewId: "old-review",
        message: "stale",
        stageAll: true,
        push: false,
        confirmed: true,
      });
      expect(staleDiff).toEqual({ kind: "closed" });
      expect((await bridge.local({ kind: "read" })).changedFilesCount).toBe(2);

      const staleFiles = await bridge.files?.({
        targetKey: oldTargetKey,
        sessionId: "mock-session-1",
        scope: offlineView.workbench?.scope ?? "",
        kind: "read",
        readId: "old-read",
        path: "README.md",
      });
      expect(staleFiles).toEqual({ kind: "cancelled" });

      controller.dispose();
    } finally {
      vi.useRealTimers();
    }
  });
});
