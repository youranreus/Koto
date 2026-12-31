// @vitest-environment jsdom

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DesktopBridge, Intent, View } from "../access.ts";
import { editDraft } from "../editor-fixture.ts";
import { defaultLayout } from "../layout.ts";
import Desktop from "./desktop.tsx";

const claudeHarness = {
  id: "claude",
  name: "Claude",
  enabled: true,
  status: "ready" as const,
  defaultModel: "sonnet",
  capabilities: { steerTurn: true, planStream: false, diffStream: false },
  models: [{ id: "sonnet", name: "Claude Sonnet", levels: [] }],
};

const codexHarness = {
  id: "codex",
  name: "Codex",
  enabled: true,
  status: "ready" as const,
  defaultModel: "gpt-5",
  capabilities: { steerTurn: true, planStream: true, diffStream: false },
  models: [{ id: "gpt-5", name: "GPT-5", levels: [] }],
};

function makeBaseView(overrides: Partial<View> = {}): View {
  return {
    revision: 1,
    machineId: "m-local",
    targetKey: "target-1",
    mode: "embedded",
    hubStatus: "connected",
    machines: [{ machineId: "m-local", name: "本机", local: true, connected: true }],
    connected: true,
    projectId: "p-1",
    projects: [{ id: "p-1", name: "Koto", path: "/tmp/koto" }],
    harnesses: [claudeHarness, codexHarness],
    rows: [],
    detail: "idle",
    pending: false,
    assistantName: "助理",
    assistant: {
      binding: { bindingId: "b", status: "online", displayName: "助理", capabilities: [] },
      connected: true,
      busy: false,
      checked: false,
      status: "idle",
      sessionId: undefined,
      draft: { text: "", references: [], attachments: [] },
      pending: undefined,
      failed: undefined,
      pinnedFocus: [],
      groups: [],
      stream: undefined,
      unknown: undefined,
      tasks: { scope: "hub-1", connected: true, busy: false, stale: false, tasks: [] },
      dispatch: {
        token: "tok-1",
        connected: true,
        pending: [],
        notice: "",
        machines: [],
        globalLocked: false,
        links: [],
        proposals: [],
      },
    },
    ...overrides,
  } as View;
}

function mountWorkspace(
  initial: View,
  handler?: (intent: Intent, current: View) => Promise<View> | View,
) {
  let current = initial;
  const calls: Intent[] = [];
  let emit: (view: View) => void = () => {};
  const bridge: DesktopBridge = {
    readStatus: vi.fn(),
    settings: vi.fn(async () => ({ update: { ok: true, message: "" } })),
    projects: vi.fn(async () => undefined),
    listen: (next) => {
      emit = (view) => {
        current = view;
        next(view);
      };
      return () => {};
    },
    local: async (intent) => {
      calls.push(intent);
      if (intent.kind === "read") return current;
      if (handler) {
        const next = await handler(intent, current);
        current = next;
        return next;
      }
      return current;
    },
  };
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  return {
    calls,
    emit: (view: View) => act(() => emit(view)),
    render: () =>
      act(async () => root.render(createElement(Desktop, { bridge, runtime: "production" }))),
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}

function requireEditor(): Element {
  const editor = document.querySelector("[data-lexical-editor]");
  if (!editor) throw Error("missing composer");
  return editor;
}

function findButton(label: string) {
  return Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
    (b) => b.textContent?.trim() === label || b.getAttribute("aria-label") === label,
  );
}

describe("Mac Coding & Mind unified send working states and failure recovery (ADR 0027)", () => {
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    if (typeof Range !== "undefined" && !Range.prototype.getBoundingClientRect) {
      Range.prototype.getBoundingClientRect = () => new DOMRect();
    }
  });

  afterEach(() => {
    document.body.replaceChildren();
    vi.unstubAllGlobals();
  });

  it("queues an offline first message with a locally staged paste", async () => {
    const initial = makeBaseView({
      connected: false,
      remote: true,
      hubStatus: "offline",
      catalogStatus: "ready",
      composer: {
        projectId: "p-1",
        prompt: "",
        harnessId: "codex",
        model: "gpt-5",
        pastedTexts: ["离线内容"],
      },
      attachmentUploads: {},
    });
    const app = mountWorkspace(initial, (_, curr) => curr);
    try {
      await app.render();
      const send = findButton("等待连接后发送");
      expect(send?.disabled).toBe(false);
      expect(document.body.textContent).not.toContain("暂时无法发送消息");
      await act(async () => send?.click());
      expect(app.calls).toContainEqual(
        expect.objectContaining({ kind: "send", pastedTexts: ["离线内容"] }),
      );
    } finally {
      app.unmount();
    }
  });

  it("desktop draft keeps the pane mounted while preparing files and drops only tabs on a directory change", async () => {
    const initial = makeBaseView({
      activeDraftId: "draft-1",
      draftLaunchScope: "a".repeat(64),
      composer: { projectId: "p-1", prompt: "", harnessId: "claude", model: "sonnet" },
    });
    const app = mountWorkspace(initial);
    try {
      await app.render();
      await act(async () => findButton("工作台")!.click());
      const pane = document.querySelector("[data-workbench-shell]");
      expect(pane).toBeTruthy();
      const isOpen = () => findButton("工作台")?.getAttribute("aria-pressed");
      expect(isOpen()).toBe("true");
      app.emit({
        ...initial,
        revision: 2,
        draftLaunchScope: undefined,
        draftWorkspace: { sessionId: "draft-workspace", cwd: "/tmp/koto" },
        workbench: {
          scope: "b".repeat(64),
          layout: { ...defaultLayout(), pinned: ["files"], selected: "files" },
        },
      });
      expect(document.querySelector("[data-workbench-shell]")).toBe(pane);
      expect(isOpen()).toBe("true");
      expect(pane?.querySelector('[role="tab"]')).toBeTruthy();
      app.emit({ ...initial, revision: 3, draftLaunchScope: "c".repeat(64) });
      expect(document.querySelector("[data-workbench-shell]")).toBe(pane);
      expect(isOpen()).toBe("true");
      expect(pane?.querySelector("[data-workbench-empty]")).toBeTruthy();
      await act(async () => findButton("工作台")!.click());
      app.emit({ ...initial, revision: 4 });
      expect(isOpen()).toBe("false");
    } finally {
      app.unmount();
    }
  });

  it("lets the reader queue and cancel a follow-up while the Hub is unavailable", async () => {
    const initial = makeBaseView({
      remote: true,
      connected: false,
      hubStatus: "offline",
      detail: "idle",
      sessionId: "s-1",
      turnActive: false,
      harnesses: [],
      strategy: {
        harnessId: "codex",
        model: "gpt-5",
        runtimeMode: "approval-required",
        levels: [],
        settled: false,
        capabilities: { steerTurn: true },
      },
      session: { title: "旧会话", cwd: "/tmp/koto", harnessLoaded: false },
      rows: [{ id: "1", kind: "user", text: "上一条", seq: 1, timestamp: 1000 }],
    });
    const app = mountWorkspace(initial, (intent, curr) =>
      intent.kind === "prompt" ? { ...curr, pending: true, unsentId: "queued", revision: 2 } : curr,
    );
    try {
      await app.render();
      const attach = document.querySelector<HTMLButtonElement>("[data-attach-button]");
      expect(attach?.disabled).toBe(false);
      await act(async () => attach?.click());
      expect(app.calls).toContainEqual(
        expect.objectContaining({ kind: "attachFile", sessionId: "s-1" }),
      );
      act(() => {
        editDraft(requireEditor(), "等网络恢复");
      });
      const send = findButton("等待连接后发送");
      expect(send?.disabled).toBe(false);
      const start = performance.now();
      await act(async () => {
        send?.click();
      });
      const cancel = findButton("取消待发并编辑");
      const elapsed = performance.now() - start;
      expect(cancel).toBeDefined();
      if (process.env.KOTO_MEASURE_FEEDBACK === "1") process.stdout.write(`dom ${elapsed}\n`);
      expect(app.calls).toContainEqual(
        expect.objectContaining({ kind: "prompt", prompt: "等网络恢复" }),
      );
      await act(async () => cancel?.click());
      expect(app.calls).toContainEqual(
        expect.objectContaining({ kind: "returnToDraft", pendingId: "queued" }),
      );
    } finally {
      app.unmount();
    }
  });

  it("desktop draft opens the workbench lazily and confirms termination in a Koto layer", async () => {
    const app = mountWorkspace(
      makeBaseView({
        activeDraftId: "draft-1",
        draftLaunchScope: "a".repeat(64),
        sessionDrafts: [
          {
            id: "draft-2",
            machineId: "m-local",
            machine: "本机",
            projectId: "p-1",
            project: "Koto",
            text: "后台服务",
            running: true,
            updatedAt: 1,
          },
        ],
        composer: { projectId: "p-1", prompt: "", harnessId: "claude", model: "sonnet" },
      }),
    );
    try {
      await app.render();
      const draft = document.querySelector(
        '[data-session-group="进行中"] .sessionRow[data-draft-id]',
      );
      expect(draft?.querySelector(".session > span > span")?.textContent).toBe("后台服务");
      expect(draft?.querySelector(".session > small")?.textContent).toBe("Koto · 本机");
      expect(draft?.querySelector(".session svg")).toBeNull();
      expect(draft?.querySelector(".sessionStatusAction")).toBe(findButton("废弃草稿"));
      await act(async () => findButton("工作台")!.click());
      expect(document.querySelector("[data-workbench-empty]")).toBeTruthy();
      expect(app.calls.some((i) => i.kind === "draftAction")).toBe(false);
      await act(async () => findButton("废弃草稿")!.click());
      expect(document.querySelector('[role="alertdialog"][data-koto-layer]')).toBeTruthy();
      expect(document.activeElement?.textContent).toBe("取消");
      await act(async () => findButton("取消")!.click());
      expect(app.calls.some((i) => i.kind === "draftAction")).toBe(false);
      await act(async () => findButton("废弃草稿")!.click());
      await act(async () => findButton("结束终端并废弃")!.click());
      expect(app.calls).toContainEqual(
        expect.objectContaining({ kind: "draftAction", id: "draft-2", action: "confirmDiscard" }),
      );
      await act(async () => findButton("新建会话")!.click());
      expect(app.calls.some((i) => i.kind === "newSession")).toBe(true);
    } finally {
      app.unmount();
    }
  });

  it("shows 正在启动 <Harness> from the exact click instant on new Coding session without flashing 正在规划下一步", async () => {
    const sendGate = Promise.withResolvers<View>();
    const initial = makeBaseView({
      composer: { projectId: "p-1", prompt: "", harnessId: "claude", model: "sonnet" },
    });
    const app = mountWorkspace(initial, async (intent, curr) => {
      if (intent.kind === "send") return sendGate.promise;
      return curr;
    });
    try {
      await app.render();
      const input = document.querySelector("[data-lexical-editor]");
      if (!input) throw Error("missing composer");
      act(() => {
        editDraft(input, "帮我看看这个项目");
      });

      const sendBtn = findButton("发送");
      if (!sendBtn) throw Error("missing send button");
      act(() => {
        sendBtn.click();
      });

      // Micro-gap check: BEFORE send IPC resolves or view.pending arrives
      expect(document.querySelector("[data-lexical-editor]")?.textContent).toBe("");
      expect(document.querySelector(".draftControls")).toBeNull();
      expect(document.querySelector(".userBubbleBody")?.textContent).toContain("帮我看看这个项目");
      expect(document.querySelector(".tailStatusRow .shimmerText")?.textContent).toBe(
        "正在启动 Claude",
      );

      // Pending arrives while session.create is still running
      app.emit({
        ...initial,
        revision: 2,
        pending: true,
        rows: [{ id: "pending", kind: "user", text: "帮我看看这个项目", timestamp: Date.now() }],
      });
      expect(document.querySelector(".tailStatusRow .shimmerText")?.textContent).toBe(
        "正在启动 Claude",
      );

      // Creation completes with harnessLoaded: true -> transitions cleanly to 正在规划下一步
      const createdView: View = {
        ...initial,
        revision: 3,
        pending: false,
        detail: "ready",
        sessionId: "s-1",
        turnActive: true,
        strategy: {
          harnessId: "claude",
          model: "sonnet",
          runtimeMode: "approval-required",
          levels: [],
          settled: false,
          capabilities: { steerTurn: true },
        },
        session: { title: "新会话", cwd: "/tmp/koto", harnessLoaded: true },
        rows: [{ id: "1", kind: "user", text: "帮我看看这个项目", seq: 1, timestamp: Date.now() }],
      };
      await act(async () => {
        sendGate.resolve(createdView);
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(
        document.querySelector('[data-reading-session="s-1"] .tailStatusRow .shimmerText')
          ?.textContent,
      ).toBe("正在规划下一步");
    } finally {
      app.unmount();
    }
  });

  it("shows 正在启动 <Harness> when resuming an idle-unloaded session and transitions smoothly on harnessLoaded or first activity; warm session goes straight to 正在规划下一步", async () => {
    const promptGate = Promise.withResolvers<View>();
    const unloadedView = makeBaseView({
      detail: "ready",
      sessionId: "s-1",
      turnActive: false,
      strategy: {
        harnessId: "codex",
        model: "gpt-5",
        runtimeMode: "approval-required",
        levels: [],
        settled: false,
        capabilities: { steerTurn: true },
      },
      session: { title: "旧会话", cwd: "/tmp/koto", harnessLoaded: false },
      rows: [
        { id: "1", kind: "user", text: "第一轮", seq: 1, timestamp: 1000 },
        { id: "2", kind: "assistant", text: "已完成", seq: 2, timestamp: 2000 },
      ],
    });
    const app = mountWorkspace(unloadedView, async (intent, curr) => {
      if (intent.kind === "prompt") return promptGate.promise;
      return curr;
    });
    try {
      await app.render();
      const input = document.querySelector("[data-lexical-editor]");
      if (!input) throw Error("missing composer");
      act(() => {
        editDraft(input, "继续排查");
      });
      const send = findButton("发送");
      const start = performance.now();
      act(() => {
        send?.click();
      });

      // Immediately shows starting label while harnessLoaded === false
      const status = document.querySelector(".tailStatusRow .shimmerText")?.textContent;
      const elapsed = performance.now() - start;
      expect(status).toBe("正在启动 Codex");
      if (process.env.KOTO_MEASURE_FEEDBACK === "1") process.stdout.write(`online ${elapsed}\n`);

      // Still unloaded after turn starts
      await act(async () => {
        promptGate.resolve({
          ...unloadedView,
          revision: 2,
          turnActive: true,
          rows: [
            ...unloadedView.rows,
            { id: "3", kind: "user", text: "继续排查", seq: 3, timestamp: 3000 },
          ],
        });
      });
      expect(document.querySelector(".tailStatusRow .shimmerText")?.textContent).toBe(
        "正在启动 Codex",
      );

      // First content/activity event while harnessLoaded is still false transitions immediately to activity state.
      // When stepPeek is visible (default collapseToolCalls: false), the running thinking item is shown
      // inside stepPeek without duplicating a second tail status row below it.
      app.emit({
        ...unloadedView,
        revision: 3,
        turnActive: true,
        session: { title: "旧会话", cwd: "/tmp/koto", harnessLoaded: false },
        rows: [
          ...unloadedView.rows,
          { id: "3", kind: "user", text: "继续排查", seq: 3, timestamp: 3000 },
          {
            id: "t-1",
            kind: "step",
            text: "读取文件",
            toolTitle: "读取文件",
            toolKind: "read",
            toolStatus: "completed",
            status: "success",
            timestamp: 3100,
          },
          {
            id: "th-1",
            kind: "step",
            title: "思考过程",
            text: "分析日志",
            status: "running",
            timestamp: 3200,
          },
        ],
      });
      expect(document.querySelector('[data-step-peek="true"] .shimmerText')?.textContent).toBe(
        "思考中",
      );
      expect(document.querySelector(".tailStatusRow")).toBeNull();

      // harnessLoaded flips true with no reply items yet -> transitions to 正在规划下一步
      app.emit({
        ...unloadedView,
        revision: 4,
        turnActive: true,
        session: { title: "旧会话", cwd: "/tmp/koto", harnessLoaded: true },
        rows: [
          ...unloadedView.rows,
          { id: "3", kind: "user", text: "继续排查", seq: 3, timestamp: 3000 },
        ],
      });
      expect(
        document.querySelector('[data-reading-session="s-1"] .tailStatusRow .shimmerText')
          ?.textContent,
      ).toBe("正在规划下一步");

      // Warm session (harnessLoaded: true) goes straight to 正在规划下一步
      app.emit({
        ...unloadedView,
        revision: 5,
        turnActive: false,
        session: { title: "旧会话", cwd: "/tmp/koto", harnessLoaded: true },
        rows: [
          ...unloadedView.rows,
          { id: "3", kind: "user", text: "继续排查", seq: 3, timestamp: 3000 },
          { id: "4", kind: "assistant", text: "查完了", seq: 4, timestamp: 4000 },
        ],
      });
      act(() => {
        editDraft(requireEditor(), "热会话追问");
      });
      act(() => {
        findButton("发送")?.click();
      });
      expect(
        document.querySelector('[data-reading-session="s-1"] .tailStatusRow .shimmerText')
          ?.textContent,
      ).toBe("正在规划下一步");
    } finally {
      app.unmount();
    }
  });

  it("shows optimistic user bubble immediately on mid-turn Steer without duplicate tail status and adds 引导 badge after confirmation", async () => {
    const steerGate = Promise.withResolvers<View>();
    const runningView = makeBaseView({
      detail: "ready",
      sessionId: "s-1",
      turnActive: true,
      stopTarget: { sessionId: "s-1", turnId: "t-1" },
      strategy: {
        harnessId: "codex",
        model: "gpt-5",
        runtimeMode: "approval-required",
        levels: [],
        settled: false,
        capabilities: { steerTurn: true },
      },
      session: { title: "运行中会话", cwd: "/tmp/koto", harnessLoaded: true },
      rows: [
        { id: "1", kind: "user", text: "重构模块", seq: 1, timestamp: 1000 },
        {
          id: "2",
          kind: "step",
          text: "读取文件",
          toolTitle: "读取文件",
          toolKind: "read",
          toolStatus: "in_progress",
          status: "running",
          timestamp: 1500,
        },
      ],
    });
    const app = mountWorkspace(runningView, async (intent, curr) => {
      if (intent.kind === "prompt") return steerGate.promise;
      return curr;
    });
    try {
      await app.render();
      act(() => {
        editDraft(requireEditor(), "顺便补上单测");
      });
      act(() => {
        findButton("发送")?.click();
      });

      // Optimistic user bubble appears immediately with cleared composer,
      // does NOT steal isGenerating from the active turn, and does NOT spawn "正在规划下一步" under Steer.
      expect(document.querySelector("[data-lexical-editor]")?.textContent).toBe("");
      const userBodies = Array.from(document.querySelectorAll(".userBubbleBody")).map((el) =>
        el.textContent?.trim(),
      );
      expect(userBodies).toContain("顺便补上单测");
      expect(
        document.querySelector('[data-coding-turn="1"]')?.getAttribute("data-generating"),
      ).toBe("true");
      expect(
        document.querySelector('[data-coding-turn="pending"]')?.getAttribute("data-generating"),
      ).toBe("false");
      expect(document.querySelector('[data-coding-turn="pending"] .tailStatusRow')).toBeNull();
      expect(document.body.textContent).not.toContain("正在规划下一步");
      expect(document.querySelectorAll(".tailStatusRow").length).toBeLessThanOrEqual(1);
      expect(document.querySelector(".steerBadge")).toBeNull();

      // Confirmed steered message adds 引导 badge while keeping active turn generating intact
      await act(async () => {
        steerGate.resolve({
          ...runningView,
          revision: 2,
          rows: [
            ...runningView.rows,
            { id: "3", kind: "user", text: "顺便补上单测", seq: 3, steered: true, timestamp: 2000 },
          ],
        });
      });
      expect(document.querySelector(".steerBadge")?.textContent).toBe("引导");
      expect(
        document.querySelector('[data-coding-turn="1"]')?.getAttribute("data-generating"),
      ).toBe("true");
      expect(
        document.querySelector('[data-coding-turn="3"]')?.getAttribute("data-generating"),
      ).toBe("false");
      expect(document.querySelector('[data-coding-turn="3"] .tailStatusRow')).toBeNull();
      expect(document.body.textContent).not.toContain("正在规划下一步");
      expect(document.querySelectorAll(".tailStatusRow").length).toBeLessThanOrEqual(1);
    } finally {
      app.unmount();
    }
  });

  it("keeps active turn streaming prose generating when mid-turn Steer is sent and persisted", async () => {
    const steerGate = Promise.withResolvers<View>();
    const streamingView = makeBaseView({
      detail: "ready",
      sessionId: "s-1",
      turnActive: true,
      stopTarget: { sessionId: "s-1", turnId: "t-1" },
      strategy: {
        harnessId: "codex",
        model: "gpt-5",
        runtimeMode: "approval-required",
        levels: [],
        settled: false,
        capabilities: { steerTurn: true },
      },
      session: { title: "流式回复会话", cwd: "/tmp/koto", harnessLoaded: true },
      rows: [
        { id: "1", kind: "user", text: "解释一下架构", seq: 1, timestamp: 1000 },
        {
          id: "2",
          kind: "assistant",
          text: "正在分步骤说明核心模块……",
          status: "running",
          seq: 2,
          timestamp: 1500,
        },
      ],
    });
    const app = mountWorkspace(streamingView, async (intent, curr) => {
      if (intent.kind === "prompt") return steerGate.promise;
      return curr;
    });
    try {
      await app.render();
      act(() => {
        editDraft(requireEditor(), "重点讲下状态同步");
      });
      act(() => {
        findButton("发送")?.click();
      });

      expect(
        document.querySelector('[data-coding-turn="1"]')?.getAttribute("data-generating"),
      ).toBe("true");
      expect(document.querySelector('[data-coding-turn="1"] .turnFooter')).toBeNull();
      expect(
        document.querySelector('[data-coding-turn="pending"]')?.getAttribute("data-generating"),
      ).toBe("false");
      expect(document.querySelector(".tailStatusRow")).toBeNull();

      await act(async () => {
        steerGate.resolve({
          ...streamingView,
          revision: 2,
          rows: [
            ...streamingView.rows,
            {
              id: "3",
              kind: "user",
              text: "重点讲下状态同步",
              seq: 3,
              steered: true,
              timestamp: 2000,
            },
          ],
        });
      });
      expect(
        document.querySelector('[data-coding-turn="1"]')?.getAttribute("data-generating"),
      ).toBe("true");
      expect(document.querySelector('[data-coding-turn="1"] .turnFooter')).toBeNull();
      expect(
        document.querySelector('[data-coding-turn="3"]')?.getAttribute("data-generating"),
      ).toBe("false");
      expect(document.querySelector(".steerBadge")?.textContent).toBe("引导");
      expect(document.body.textContent).not.toContain("正在规划下一步");
    } finally {
      app.unmount();
    }
  });

  it("retains failed Coding user bubble with inline Chinese error and 重试/退回编辑 (no composer auto-refill), and removes working state on unknown outcome", async () => {
    const initial = makeBaseView({
      detail: "ready",
      sessionId: "s-1",
      turnActive: false,
      strategy: {
        harnessId: "claude",
        model: "sonnet",
        runtimeMode: "approval-required",
        levels: [],
        settled: false,
        capabilities: { steerTurn: true },
      },
      session: { title: "测试会话", cwd: "/tmp/koto", harnessLoaded: true },
      rows: [{ id: "1", kind: "user", text: "历史消息", seq: 1, timestamp: 1000 }],
    });
    const app = mountWorkspace(initial, async (intent, curr) => {
      if (intent.kind === "prompt") {
        return {
          ...curr,
          revision: curr.revision + 1,
          pending: false,
          turnActive: false,
          failed: {
            id: "fail-1",
            created: true,
            prompt: "这条会失败",
            errorMessage: "权限不足，无法发送此消息",
          },
        };
      }
      if (intent.kind === "editFailed") {
        return {
          ...curr,
          revision: curr.revision + 1,
          failed: undefined,
          composer: { projectId: "p-1", sessionId: "s-1", prompt: "这条会失败" },
        };
      }
      return curr;
    });
    try {
      await app.render();
      act(() => {
        editDraft(requireEditor(), "这条会失败");
      });
      await act(async () => {
        findButton("发送")?.click();
      });

      // Explicit failure: no working shimmer, no composer auto-refill, inline failed bubble with 重试 & 退回编辑
      expect(document.querySelector(".tailStatusRow")).toBeNull();
      expect(document.querySelector("[data-lexical-editor]")?.textContent).toBe("");
      expect(document.querySelector('section[aria-label="上次发送"]')).toBeNull();
      const failedBar = document.querySelector('[data-failed-delivery="fail-1"]');
      expect(failedBar?.textContent).toContain("权限不足，无法发送此消息");
      expect(failedBar?.textContent).toContain("重试");
      expect(failedBar?.textContent).toContain("退回编辑");

      // Clicking 重试 dispatches retryFailed
      const retryBtn = Array.from(failedBar?.querySelectorAll("button") ?? []).find(
        (b) => b.textContent?.trim() === "重试",
      );
      await act(async () => {
        retryBtn?.click();
      });
      expect(app.calls.at(-1)).toMatchObject({
        kind: "retryFailed",
        projectId: "p-1",
        sessionId: "s-1",
        failedId: "fail-1",
      });

      // Clicking 退回编辑 refills composer
      const editBtn = Array.from(failedBar?.querySelectorAll("button") ?? []).find(
        (b) => b.textContent?.trim() === "退回编辑",
      );
      await act(async () => {
        editBtn?.click();
      });
      expect(app.calls.at(-1)).toMatchObject({
        kind: "editFailed",
        projectId: "p-1",
        sessionId: "s-1",
        failedId: "fail-1",
      });
      expect(document.querySelector("[data-lexical-editor]")?.textContent).toBe("这条会失败");

      // Unknown outcome (timeout/disconnect): removes shimmer and displays PendingReceiptBanner
      app.emit({
        ...initial,
        revision: 10,
        pending: true,
        turnActive: false,
        returnableId: "pending-op-1",
        rows: [
          ...initial.rows,
          { id: "pending", kind: "user", text: "结果未知的消息", timestamp: 5000 },
        ],
      });
      expect(document.querySelector(".tailStatusRow")).toBeNull();
      const banner = document.querySelector('[data-pending-receipt="true"]');
      expect(banner?.textContent).toContain("核对发送结果");
      expect(banner?.textContent).toContain("退回编辑");
    } finally {
      app.unmount();
    }
  });

  it("lists an unconfirmed parked creation in sidebar 需要关注 instead of a composer banner and opens it via openCreation", async () => {
    const initial = makeBaseView({
      sessionCreations: [
        {
          id: "old",
          machineId: "m-1",
          machine: "本机",
          projectId: "p-1",
          project: "koto",
          projectPath: "/repo/koto",
          cwd: "/repo/koto",
          harnessId: "codex",
          title: "上一条消息",
          createdAt: "2026-12-31T07:00:00Z",
          status: "attention",
          selected: false,
        },
      ],
    });
    const app = mountWorkspace(initial, async (_, curr) => curr);
    try {
      await app.render();
      expect(document.querySelector(".pendingReceiptBanner")).toBeNull();
      expect(document.querySelector("[data-lexical-editor]")?.getAttribute("contenteditable")).toBe(
        "true",
      );
      const attentionGroup = document.querySelector('[data-session-group="需要关注"]');
      expect(attentionGroup?.textContent).toContain("上一条消息");
      const rowBtn = attentionGroup?.querySelector<HTMLButtonElement>("button.session");
      await act(async () => {
        rowBtn?.click();
      });
      expect(app.calls.at(-1)).toMatchObject({
        kind: "openCreation",
        machineId: "m-1",
        actionId: "old",
      });
    } finally {
      app.unmount();
    }
  });

  it("places starting creations in 工作中, keeps switching unblocked, supports discarding failed creations, and shows queued creations in 进行中", async () => {
    const initial = makeBaseView({
      pending: true,
      pendingId: "act-1",
      pendingSending: true,
      rows: [{ id: "pending", kind: "user", text: "修复侧栏切换阻塞", timestamp: 1000 }],
      directory: {
        locations: [
          {
            machineId: "m-1",
            machine: "本机",
            online: true,
            projects: [{ id: "p-1", name: "koto", path: "/repo/koto" }],
          },
        ],
        items: [
          {
            machineId: "m-1",
            machine: "本机",
            online: true,
            projectId: "p-1",
            project: "koto",
            projectPath: "/repo/koto",
            path: "/repo/koto",
            sessionId: "s-other",
            title: "其他已有会话",
            tool: "Codex",
            running: false,
            settled: false,
            attention: false,
            updatedAt: "2026-12-31T06:50:00Z",
          },
        ],
      },
      sessionCreations: [
        {
          id: "act-1",
          machineId: "m-1",
          machine: "本机",
          projectId: "p-1",
          project: "koto",
          projectPath: "/repo/koto",
          cwd: "/repo/koto",
          harnessId: "codex",
          title: "修复侧栏切换阻塞",
          createdAt: "2026-12-31T07:00:00Z",
          status: "starting",
          selected: true,
        },
        {
          id: "act-queued",
          machineId: "m-remote",
          machine: "远程机",
          projectId: "p-r",
          project: "api",
          projectPath: "/srv/api",
          cwd: "/srv/api",
          harnessId: "claude",
          title: "离线排队消息",
          createdAt: "2026-12-31T06:55:00Z",
          status: "queued",
          selected: false,
        },
      ],
    });
    const app = mountWorkspace(initial, async (_, curr) => curr);
    try {
      await app.render();
      const workingGroup = document.querySelector('[data-session-group="工作中"]');
      expect(workingGroup?.textContent).toContain("修复侧栏切换阻塞");
      expect(document.querySelector(".tailStatusRow .shimmerText")?.textContent).toBe(
        "正在启动 Codex",
      );

      const activeGroup = document.querySelector('[data-session-group="进行中"]');
      expect(activeGroup?.textContent).toContain("离线排队消息");
      expect(activeGroup?.textContent).toContain("等待连接");

      // Switching to another session is immediately clickable while creation is starting.
      const otherBtn = Array.from(
        document.querySelectorAll<HTMLButtonElement>("button.session"),
      ).find((btn) => btn.textContent?.includes("其他已有会话"));
      expect(otherBtn?.getAttribute("aria-disabled")).toBeNull();
      await act(async () => {
        otherBtn?.click();
      });
      expect(app.calls.at(-1)).toMatchObject({
        kind: "openProject",
        machineId: "m-1",
        projectId: "p-1",
        sessionId: "s-other",
      });

      // Explicit failure exposes 放弃 alongside 重试/退回编辑 and dispatches discardFailed.
      app.emit({
        ...initial,
        revision: 3,
        pending: false,
        pendingId: undefined,
        pendingSending: false,
        rows: [],
        failed: {
          id: "act-1",
          prompt: "修复侧栏切换阻塞",
          created: false,
          errorMessage: "权限不足，无法发送此消息",
        },
        sessionCreations: [
          {
            ...initial.sessionCreations![0]!,
            status: "attention",
          },
        ],
      });
      const discardBtn = Array.from(
        document.querySelectorAll<HTMLButtonElement>(".userDeliveryFailedBtn"),
      ).find((b) => b.textContent?.trim() === "放弃");
      expect(discardBtn).toBeTruthy();
      await act(async () => {
        discardBtn?.click();
      });
      expect(app.calls.at(-1)).toMatchObject({
        kind: "discardFailed",
        projectId: "p-1",
        failedId: "act-1",
      });
    } finally {
      app.unmount();
    }
  });

  it("opens the topology from the footer and separates client and device diagnostics", async () => {
    const initial = makeBaseView({
      machines: [
        { machineId: "mac", name: "Mac mini", local: true, connected: true, hubPresence: "online" },
      ],
    });
    const report = { samples: [], events: [], timeouts: 0, disconnects24h: 0, reconnects1h: 0 };
    const app = mountWorkspace(initial, (intent, curr) =>
      intent.kind === "connectionDetails"
        ? {
            ...curr,
            diagnostics: {
              client: { ...report, latest: { at: Date.now(), ms: 123 } },
              machines: { mac: { ...report, latest: { at: Date.now(), ms: 456 } } },
              requests: { mac: { at: Date.now(), totalMs: 892, hubMs: 520, machineMs: 200 } },
            },
          }
        : curr,
    );
    try {
      await app.render();
      await act(async () =>
        document.querySelector<HTMLButtonElement>("[data-sidebar-devices]")?.click(),
      );
      const machine = document.querySelector<HTMLButtonElement>(".hubBranch");
      expect(document.querySelector(".connectionReport")).toBeNull();
      expect(machine?.textContent).toContain("456 ms");
      act(() => machine?.click());
      const details = document.querySelector(".connectionReport")?.textContent;
      expect(details).not.toContain("123 ms");
      expect(details).toContain("456 ms");
      expect(details).toContain("892 ms");
      expect(details).toContain("复制脱敏日志");
      await act(async () =>
        document.querySelector<HTMLButtonElement>('[aria-label="关闭连接详情"]')?.click(),
      );
      expect(document.querySelector(".connectionReport")).toBeNull();
      await act(async () => document.querySelector<HTMLButtonElement>(".hubRoot")?.click());
      const client = document.querySelector(".connectionReport")?.textContent;
      expect(client).toContain("123 ms");
      expect(client).not.toContain("456 ms");
    } finally {
      app.unmount();
    }
  });
  it("shows an offline assistant message as waiting without a working indicator", async () => {
    const initial = makeBaseView({ hubStatus: "offline" });
    if (!initial.assistant) throw Error("fixture");
    const assistant = {
      ...initial.assistant,
      connected: false,
      sessionId: "mind",
      binding: {
        bindingId: "b",
        sessionId: "mind",
        displayName: "助理",
        status: "offline" as const,
        capabilities: [],
      },
    };
    const app = mountWorkspace({ ...initial, assistant }, (intent, curr) => {
      if (intent.kind === "assistant" && intent.action.kind === "send") {
        return {
          ...curr,
          revision: curr.revision + 1,
          assistant: {
            ...assistant,
            pending: {
              waiting: true,
              clientActionId: "id",
              input: { text: "离线问题", references: [], attachments: [] },
            },
          },
        };
      }
      return curr;
    });
    try {
      await app.render();
      act(() => document.querySelector<HTMLButtonElement>("button.mind")?.click());
      act(() => {
        editDraft(requireEditor(), "离线问题");
      });
      await act(async () => findButton("发送给助理")?.click());
      expect(findButton("取消待发并编辑")).toBeTruthy();
      expect(document.querySelector(".userBubbleBody")?.textContent).toContain("离线问题");
      expect(document.querySelector(".assistantWaitingBubble")).toBeNull();
    } finally {
      app.unmount();
    }
  });
  it("shows optimistic bubble + 3 dots on Mind send, inline failure with 重试/退回编辑 without auto-refill, and removes 3 dots on unknown outcome", async () => {
    const sendGate = Promise.withResolvers<View>();
    const initial = makeBaseView();
    const initialAssistant = initial.assistant;
    if (!initialAssistant) throw Error("missing assistant fixture");
    const app = mountWorkspace(initial, async (intent, curr) => {
      if (intent.kind === "assistant" && intent.action.kind === "send") {
        return sendGate.promise;
      }
      if (intent.kind === "assistant" && intent.action.kind === "editFailed") {
        return {
          ...curr,
          revision: curr.revision + 1,
          assistant: {
            ...(curr.assistant ?? initialAssistant),
            failed: undefined,
            draft: { text: "帮我整理今天的工作", references: [], attachments: [] },
          },
        };
      }
      return curr;
    });
    try {
      await app.render();
      // Navigate to Mind (助理) surface
      const mindNav = document.querySelector<HTMLButtonElement>("button.mind");
      if (!mindNav) throw Error("missing mind nav button");
      act(() => {
        mindNav.click();
      });

      const input = document.querySelector("[data-lexical-editor]");
      if (!input) throw Error("missing mind composer");
      act(() => {
        editDraft(input, "帮我整理今天的工作");
      });
      act(() => {
        findButton("发送给助理")?.click();
      });

      // Immediately shows user bubble + 3-dot working bubble and cleared composer
      expect(document.querySelector("[data-lexical-editor]")?.textContent).toBe("");
      expect(document.querySelector(".userBubbleBody")?.textContent).toContain(
        "帮我整理今天的工作",
      );
      expect(document.querySelector(".assistantWaitingBubble .threeDots.working")).toBeTruthy();

      // Explicit failure: drops 3-dot bubble, keeps failed bubble inline, does NOT auto-refill composer
      await act(async () => {
        sendGate.resolve({
          ...initial,
          revision: 2,
          assistant: {
            ...initialAssistant,
            busy: false,
            pending: undefined,
            failed: {
              clientActionId: "mind-fail-1",
              errorMessage: "权限不足，无法发送此消息",
              input: { text: "帮我整理今天的工作", references: [], attachments: [] },
            },
          },
        });
      });
      expect(document.querySelector(".assistantWaitingBubble")).toBeNull();
      expect(document.querySelector("[data-lexical-editor]")?.textContent).toBe("");
      expect(document.querySelector('[data-assistant-send-recovery="true"]')).toBeNull();
      const failedBar = document.querySelector('[data-failed-delivery="mind-fail-1"]');
      expect(failedBar?.textContent).toContain("权限不足，无法发送此消息");
      expect(failedBar?.textContent).toContain("重试");
      expect(failedBar?.textContent).toContain("退回编辑");

      // Clicking 重试 dispatches assistant retry
      const retryBtn = Array.from(failedBar?.querySelectorAll("button") ?? []).find(
        (b) => b.textContent?.trim() === "重试",
      );
      await act(async () => {
        retryBtn?.click();
      });
      expect(app.calls.at(-1)).toMatchObject({
        kind: "assistant",
        action: { kind: "retry", id: "mind-fail-1", confirmUnknown: false },
      });

      // Clicking 退回编辑 restores composer text
      const editBtn = Array.from(failedBar?.querySelectorAll("button") ?? []).find(
        (b) => b.textContent?.trim() === "退回编辑",
      );
      await act(async () => {
        editBtn?.click();
      });
      expect(app.calls.at(-1)).toMatchObject({
        kind: "assistant",
        action: { kind: "editFailed", id: "mind-fail-1", confirmUnknown: false },
      });
      expect(document.querySelector("[data-lexical-editor]")?.textContent).toBe(
        "帮我整理今天的工作",
      );

      // Unknown outcome (even BEFORE checked === true): removes 3-dot bubble and shows recovery banner
      // with BOTH 核对发送结果 & 退回编辑 (with confirmation guard before dispatching editFailed).
      app.emit({
        ...initial,
        revision: 4,
        assistant: {
          ...initialAssistant,
          busy: false,
          checked: false,
          pending: {
            clientActionId: "mind-pending-1",
            input: { text: "超时消息", references: [], attachments: [] },
          },
          failed: undefined,
        },
      });
      expect(document.querySelector(".assistantWaitingBubble")).toBeNull();
      const recovery = document.querySelector('[data-assistant-send-recovery="true"]');
      expect(recovery?.textContent).toContain("核对发送结果");
      expect(recovery?.textContent).toContain("退回编辑");
      expect(recovery?.textContent).not.toContain("重新发送");

      const callsBeforeConfirm = app.calls.length;
      const recoveryEditBtn = Array.from(recovery?.querySelectorAll("button") ?? []).find(
        (b) => b.textContent?.trim() === "退回编辑",
      );
      act(() => {
        recoveryEditBtn?.click();
      });
      // First click only opens inline confirmation guard without dispatching editFailed
      expect(app.calls.length).toBe(callsBeforeConfirm);
      expect(recovery?.textContent).toContain("确认退回编辑");
      expect(recovery?.textContent).toContain("这条消息可能已送达，再次发送可能导致重复执行。");

      const confirmEditBtn = Array.from(recovery?.querySelectorAll("button") ?? []).find(
        (b) => b.textContent?.trim() === "确认退回编辑",
      );
      await act(async () => {
        confirmEditBtn?.click();
      });
      expect(app.calls.at(-1)).toMatchObject({
        kind: "assistant",
        action: { kind: "editFailed", id: "mind-pending-1", confirmUnknown: true },
      });
    } finally {
      app.unmount();
    }
  });

  it("ignores rapid double-Enter on Coding Session without restoring the sent text into the composer", async () => {
    const promptGate = Promise.withResolvers<View>();
    const initial = makeBaseView({
      detail: "ready",
      sessionId: "s-1",
      turnActive: false,
      strategy: {
        harnessId: "codex",
        model: "gpt-5",
        runtimeMode: "approval-required",
        levels: [],
        settled: false,
        capabilities: { steerTurn: true },
      },
      session: { title: "测试会话", cwd: "/tmp/koto", harnessLoaded: true },
      rows: [{ id: "1", kind: "user", text: "历史消息", seq: 1, timestamp: 1000 }],
    });
    const app = mountWorkspace(initial, async (intent, curr) => {
      if (intent.kind === "prompt") return promptGate.promise;
      return curr;
    });
    try {
      await app.render();
      const input = requireEditor();
      const message = "确认一下，相关 harness 已经全部更新，改动也已经全部提到 dev 环境了吧?";
      act(() => {
        editDraft(input, message);
      });

      // Fire two rapid distinct Enter presses in the same tick before React commits disabled=true
      act(() => {
        input.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
        );
        input.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
        );
      });

      const promptCalls = app.calls.filter((call) => call.kind === "prompt");
      expect(promptCalls).toHaveLength(1);
      expect(requireEditor().textContent).toBe("");
      expect(
        Array.from(document.querySelectorAll(".userBubbleBody")).at(-1)?.textContent,
      ).toContain(message);

      await act(async () => {
        promptGate.resolve({
          ...initial,
          revision: 2,
          turnActive: true,
          stopTarget: { sessionId: "s-1", turnId: "t-2" },
          composer: undefined,
          rows: [
            ...initial.rows,
            { id: "2", kind: "user", text: message, seq: 2, timestamp: 2000 },
          ],
        });
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      expect(requireEditor().textContent).toBe("");
      expect(document.querySelector(".tailStatusRow .shimmerText")?.textContent).toBe(
        "正在规划下一步",
      );
    } finally {
      app.unmount();
    }
  });

  it("does not passively resurrect stale server composer text after sending or clearing, while returnToDraft hydrates explicitly", async () => {
    const initial = makeBaseView({
      detail: "ready",
      sessionId: "s-1",
      turnActive: false,
      strategy: {
        harnessId: "codex",
        model: "gpt-5",
        runtimeMode: "approval-required",
        levels: [],
        settled: false,
        capabilities: { steerTurn: true },
      },
      session: { title: "测试会话", cwd: "/tmp/koto", harnessLoaded: true },
      composer: { projectId: "p-1", sessionId: "s-1", prompt: "旧草稿内容" },
      rows: [{ id: "1", kind: "user", text: "历史消息", seq: 1, timestamp: 1000 }],
    });
    const app = mountWorkspace(initial, async (intent, curr) => {
      if (intent.kind === "prompt") {
        return {
          ...curr,
          revision: curr.revision + 1,
          turnActive: true,
          composer: undefined,
          rows: [
            ...curr.rows,
            { id: "2", kind: "user", text: "旧草稿内容", seq: 2, timestamp: 2000 },
          ],
        };
      }
      if (intent.kind === "returnToDraft") {
        return {
          ...curr,
          revision: curr.revision + 1,
          pending: false,
          returnableId: undefined,
          composer: { projectId: "p-1", sessionId: "s-1", prompt: "退回的消息" },
        };
      }
      return curr;
    });
    try {
      await app.render();
      expect(requireEditor().textContent).toBe("旧草稿内容");

      await act(async () => {
        findButton("发送")?.click();
      });
      expect(requireEditor().textContent).toBe("");

      // Even if a subsequent view push carries a fresh composer object with stale text,
      // the emptied composer must NOT auto-resurrect it.
      app.emit({
        ...initial,
        revision: 5,
        turnActive: true,
        composer: { projectId: "p-1", sessionId: "s-1", prompt: "旧草稿内容" },
        rows: [
          ...initial.rows,
          { id: "2", kind: "user", text: "旧草稿内容", seq: 2, timestamp: 2000 },
        ],
      });
      expect(requireEditor().textContent).toBe("");

      // Explicit returnToDraft still hydrates the composer as expected.
      app.emit({
        ...initial,
        revision: 6,
        pending: true,
        turnActive: false,
        returnableId: "pending-op-2",
        rows: [
          ...initial.rows,
          { id: "pending", kind: "user", text: "退回的消息", timestamp: 3000 },
        ],
      });
      const banner = document.querySelector('[data-pending-receipt="true"]');
      const returnBtn = Array.from(banner?.querySelectorAll("button") ?? []).find(
        (b) => b.textContent?.trim() === "退回编辑",
      );
      act(() => {
        returnBtn?.click();
      });
      const confirmBtn = Array.from(banner?.querySelectorAll("button") ?? []).find(
        (b) => b.textContent?.trim() === "确认退回编辑",
      );
      await act(async () => {
        confirmBtn?.click();
      });
      expect(requireEditor().textContent).toBe("退回的消息");
    } finally {
      app.unmount();
    }
  });

  it("ignores rapid double-Enter on Mind Session without clearing the optimistic send or duplicating requests", async () => {
    const sendGate = Promise.withResolvers<View>();
    const initial = makeBaseView();
    const initialAssistant = initial.assistant;
    if (!initialAssistant) throw Error("missing assistant fixture");
    const app = mountWorkspace(initial, async (intent, curr) => {
      if (intent.kind === "assistant" && intent.action.kind === "send") {
        return sendGate.promise;
      }
      return curr;
    });
    try {
      await app.render();
      const mindNav = document.querySelector<HTMLButtonElement>("button.mind");
      if (!mindNav) throw Error("missing mind nav button");
      act(() => {
        mindNav.click();
      });

      const input = requireEditor();
      act(() => {
        editDraft(input, "帮我看一下今天进度");
      });
      act(() => {
        input.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
        );
        input.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
        );
      });

      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      const sendCalls = app.calls.filter(
        (call) => call.kind === "assistant" && call.action.kind === "send",
      );
      expect(sendCalls).toHaveLength(1);
      expect(requireEditor().textContent).toBe("");

      await act(async () => {
        sendGate.resolve({
          ...initial,
          revision: 2,
          assistant: {
            ...initialAssistant,
            status: "running",
            draft: { text: "", references: [], attachments: [] },
            groups: [
              {
                role: "user",
                messages: [
                  {
                    messageId: "m-1",
                    sessionId: "mind-1",
                    role: "user",
                    text: "帮我看一下今天进度",
                    status: "complete",
                    createdAt: "2026-12-28T00:00:00.000Z",
                    attachments: [],
                    references: [],
                  },
                ],
              },
            ],
          },
        });
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(requireEditor().textContent).toBe("");
    } finally {
      app.unmount();
    }
  });

  it("displays async attachment turn_failed reason with 重试 (preserving attachmentIds) and 退回编辑, hiding 重试 when an attachment is expired", async () => {
    const failedTurnView = makeBaseView({
      detail: "ready",
      sessionId: "s-1",
      turnActive: false,
      strategy: {
        harnessId: "codex",
        model: "gpt-5",
        runtimeMode: "approval-required",
        levels: [],
        settled: false,
        capabilities: { steerTurn: true },
      },
      session: { title: "远端会话", cwd: "/tmp/koto", harnessLoaded: true },
      rows: [
        {
          id: "1",
          kind: "user",
          text: "帮我分析这张截图\nshot.png",
          body: "帮我分析这张截图",
          seq: 1,
          timestamp: 1000,
          attachments: [{ id: "hub-att-1", filename: "shot.png" }],
        },
        {
          id: "2",
          kind: "step",
          text: "本次执行失败",
          eventKind: "turn_failed",
          errorMessage: "附件拉取失败，已中止本轮执行，请重试或退回编辑。",
          timestamp: 1200,
        },
      ],
    });
    const app = mountWorkspace(failedTurnView, (_, curr) => curr);
    try {
      await app.render();
      const statusTag = document.querySelector('[data-turn-status="technical"]');
      expect(statusTag).toBeTruthy();
      expect(statusTag?.textContent).toContain("附件拉取失败，已中止本轮执行，请重试或退回编辑。");

      const retryBtn = Array.from(statusTag?.querySelectorAll("button") ?? []).find(
        (b) => b.textContent?.trim() === "重试",
      );
      const editBtn = Array.from(statusTag?.querySelectorAll("button") ?? []).find(
        (b) => b.textContent?.trim() === "退回编辑",
      );
      expect(retryBtn).toBeTruthy();
      expect(editBtn).toBeTruthy();

      await act(async () => {
        retryBtn?.click();
      });
      expect(app.calls.at(-1)).toMatchObject({
        kind: "retryTurn",
        sessionId: "s-1",
        prompt: "帮我分析这张截图",
        attachmentIds: ["hub-att-1"],
      });

      await act(async () => {
        editBtn?.click();
      });
      expect(requireEditor().textContent).toBe("帮我分析这张截图");
      expect(app.calls).toContainEqual(
        expect.objectContaining({
          kind: "draft",
          projectId: "p-1",
          sessionId: "s-1",
          prompt: "帮我分析这张截图",
        }),
      );
      expect(document.body.textContent).toContain("已将文本退回编辑，原有附件需重新添加。");

      // Attachment-only failed turn: 退回编辑 preserves any existing composer draft and notifies user to re-add attachments
      app.emit({
        ...failedTurnView,
        revision: 2,
        rows: [
          {
            id: "1",
            kind: "user",
            text: "shot.png",
            body: "",
            seq: 1,
            timestamp: 1000,
            attachments: [{ id: "hub-att-1", filename: "shot.png" }],
          },
          {
            id: "2",
            kind: "step",
            text: "本次执行失败",
            eventKind: "turn_failed",
            errorMessage: "附件拉取失败，已中止本轮执行，请重试或退回编辑。",
            timestamp: 1200,
          },
        ],
      });
      const attachOnlyTag = document.querySelector('[data-turn-status="technical"]');
      const attachOnlyEditBtn = Array.from(attachOnlyTag?.querySelectorAll("button") ?? []).find(
        (b) => b.textContent?.trim() === "退回编辑",
      );
      await act(async () => {
        attachOnlyEditBtn?.click();
      });
      expect(requireEditor().textContent).toBe("帮我分析这张截图");
      expect(document.body.textContent).toContain("原有附件无法直接退回草稿，请重新添加附件。");

      // Expired attachment: hide 重试 so user never retries with expired/missing attachment, keep 退回编辑
      app.emit({
        ...failedTurnView,
        revision: 3,
        rows: [
          {
            id: "1",
            kind: "user",
            text: "帮我分析这张截图\nshot.png",
            body: "帮我分析这张截图",
            seq: 1,
            timestamp: 1000,
            attachments: [{ id: "hub-att-1", filename: "shot.png", expired: true }],
          },
          {
            id: "2",
            kind: "step",
            text: "本次执行失败",
            eventKind: "turn_failed",
            errorMessage: "附件已过期，已中止本轮执行，请重新添加附件后重试。",
            timestamp: 1200,
          },
        ],
      });
      const expiredTag = document.querySelector('[data-turn-status="technical"]');
      expect(expiredTag?.textContent).toContain(
        "附件已过期，已中止本轮执行，请重新添加附件后重试。",
      );
      const expiredRetryBtn = Array.from(expiredTag?.querySelectorAll("button") ?? []).find(
        (b) => b.textContent?.trim() === "重试",
      );
      const expiredEditBtn = Array.from(expiredTag?.querySelectorAll("button") ?? []).find(
        (b) => b.textContent?.trim() === "退回编辑",
      );
      expect(expiredRetryBtn).toBeUndefined();
      expect(expiredEditBtn).toBeTruthy();
    } finally {
      app.unmount();
    }
  });

  it("pending receipt banner keeps timeline live for other clients' messages and displays real pending createdAt timestamp", async () => {
    const tenMinutesAgo = Date.now() - 10 * 60_000;
    const initial = makeBaseView({
      detail: "ready",
      sessionId: "s-1",
      turnActive: false,
      pending: true,
      pendingId: "act-pending",
      pendingSending: false,
      returnableId: "act-pending",
      strategy: {
        harnessId: "codex",
        model: "gpt-5",
        runtimeMode: "approval-required",
        levels: [],
        settled: false,
        capabilities: { steerTurn: true },
      },
      session: { title: "远端会话", cwd: "/tmp/koto", harnessLoaded: true },
      rows: [
        { id: "1", kind: "user", text: "第一轮", seq: 1, timestamp: tenMinutesAgo - 60_000 },
        { id: "pending", kind: "user", text: "待确认追问", timestamp: tenMinutesAgo },
      ],
    });
    const app = mountWorkspace(initial);
    try {
      await app.render();
      // PendingReceiptBanner is shown AND pending bubble displays real timestamp (not "刚刚")
      expect(findButton("退回编辑")).toBeTruthy();
      expect(document.body.textContent).toContain("待确认追问");
      expect(document.body.textContent).not.toContain("刚刚");

      // Another Client (e.g. iOS) appends a new live turn -> renders immediately without freezing!
      app.emit({
        ...initial,
        revision: 2,
        rows: [
          { id: "1", kind: "user", text: "第一轮", seq: 1, timestamp: tenMinutesAgo - 60_000 },
          { id: "2", kind: "user", text: "来自 iOS 的实时消息", seq: 2, timestamp: Date.now() },
          {
            id: "t-ios:reply",
            kind: "assistant",
            text: "已实时收到并回复",
            seq: 3,
            timestamp: Date.now(),
          },
          { id: "pending", kind: "user", text: "待确认追问", timestamp: tenMinutesAgo },
        ],
      });
      expect(document.body.textContent).toContain("来自 iOS 的实时消息");
      expect(document.body.textContent).toContain("已实时收到并回复");
      expect(document.body.textContent).toContain("待确认追问");
      expect(findButton("退回编辑")).toBeTruthy();
    } finally {
      app.unmount();
    }
  });
});
