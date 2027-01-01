import { describe, expect, it } from "vitest";
import type { View } from "../access.ts";
import { assistantReferences } from "../assistant-references.ts";
import {
  buildCollaborationSources,
  computeDeviceFooter,
  mapAssistantTranscript,
  mergeHandoffLineage,
  resolveCollaborationSource,
  summarizeAssistantSidebar,
} from "./assistant-controller.ts";
import { avatarMood } from "./avatar-state.tsx";

type AssistantData = NonNullable<View["assistant"]>;

function makeAssistant(overrides: Partial<AssistantData> = {}): AssistantData {
  return {
    connected: true,
    busy: false,
    checked: false,
    status: "idle",
    sessionId: "mind-1",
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
    ...overrides,
  };
}

function makeView(overrides: Partial<View> = {}): View {
  return {
    revision: 1,
    connected: true,
    detail: "ready",
    targetKey: "target-1",
    mode: "embedded",
    hubStatus: "connected",
    machineId: "m-local",
    projectId: "p-1",
    sessionId: "s-1",
    projects: [{ id: "p-1", name: "Koto", path: "/tmp/koto" }],
    harnesses: [],
    rows: [],
    machines: [
      { machineId: "m-local", name: "本机", local: true, connected: true },
      { machineId: "m-remote", name: "Mac Studio", local: false, connected: true },
    ],
    directory: {
      locations: [
        {
          machineId: "m-local",
          machine: "本机",
          online: true,
          projects: [{ id: "p-1", name: "Koto", path: "/tmp/koto" }],
        },
        {
          machineId: "m-remote",
          machine: "Mac Studio",
          online: true,
          projects: [{ id: "p-2", name: "API", path: "/srv/api" }],
        },
      ],
      items: [
        {
          machineId: "m-local",
          machine: "本机",
          online: true,
          projectId: "p-1",
          project: "Koto",
          projectPath: "/tmp/koto",
          path: "/tmp/koto",
          sessionId: "s-1",
          title: "修复构建",
          tool: "Codex",
          running: false,
          settled: false,
          attention: false,
          updatedAt: "2026-12-19T01:00:00.000Z",
        },
      ],
    },
    assistantName: "小琴",
    assistant: makeAssistant({
      tasks: {
        scope: "hub-1",
        connected: true,
        busy: false,
        stale: false,
        tasks: [
          {
            taskId: "t-1",
            uri: "koto://kanban/t-1",
            title: "核对多机同步",
            description: "",
            status: "todo",
            priority: "high",
            labels: ["M7"],
            comments: [],
            updatedAt: "2026-12-19T01:00:00.000Z",
          },
        ],
      },
    }),
    ...overrides,
  } as View;
}

describe("computeDeviceFooter", () => {
  const local = { machineId: "local", name: "MBP", local: true, connected: true };
  const remote = { machineId: "remote", name: "Mac Studio", local: false, connected: true };

  it("counts online devices when selecting an offline remote session", () => {
    const machines = [local, { ...remote, connected: false, presence: "online" as const }];
    const selected = makeView({ machines, remote: true, connected: false, machineId: "remote" });
    expect(computeDeviceFooter(selected)).toEqual(computeDeviceFooter({ machines }));
    expect(computeDeviceFooter(selected)).toEqual({ status: "connected", label: "2 台设备在线" });
  });

  it("counts actual connections even while the local service is starting", () => {
    expect(computeDeviceFooter(makeView()).label).toBe("2 台设备在线");
    expect(computeDeviceFooter({ machines: [remote], connectingLocal: true })).toEqual({
      status: "connected",
      label: "1 台设备在线",
    });
  });

  it("distinguishes startup from no connections regardless of the active view", () => {
    expect(computeDeviceFooter({ machines: [], connectingLocal: true }).status).toBe("connecting");
    expect(computeDeviceFooter(makeView({ machines: [], connected: true }))).toEqual({
      status: "offline",
      label: "设备未连接",
    });
  });
});

describe("buildCollaborationSources & resolveCollaborationSource", () => {
  it("offers and names only references supported by the connected assistant", () => {
    const sources = buildCollaborationSources(makeView());
    const context = assistantReferences("小满", ["context"]);
    expect(context.placeholder).toBe("向小满提问，输入 @ 引用跨设备项目、会话或设备…");
    expect(sources.filter(context.accepts)).toHaveLength(5);
    const tasks = assistantReferences("小满", ["kanban"]);
    expect(tasks.placeholder).toBe("向小满提问，输入 @ 引用任务…");
    expect(sources.filter(tasks.accepts).map((s) => s.uri)).toEqual(["koto://kanban/t-1"]);
    expect(assistantReferences("小满", []).placeholder).toBe("向小满提问…");
  });
  it("builds machine, project, session, and task sources and resolves aliases", () => {
    const sources = buildCollaborationSources(makeView());
    expect(sources.map((s) => s.uri)).toEqual([
      "koto://machine/m-local",
      "koto://machine/m-local/project/p-1",
      "koto://machine/m-remote",
      "koto://machine/m-remote/project/p-2",
      "koto://machine/m-local/project/p-1/session/s-1",
      "koto://kanban/t-1",
    ]);

    expect(resolveCollaborationSource(sources, "koto://kanban/t-1")?.title).toBe("核对多机同步");
    expect(resolveCollaborationSource(sources, "koto://project/p-2")?.title).toBe(
      "Mac Studio / API",
    );
    expect(resolveCollaborationSource(sources, "koto://session/s-1")?.route).toEqual({
      kind: "session",
      machineId: "m-local",
      projectId: "p-1",
      sessionId: "s-1",
    });
    expect(resolveCollaborationSource(sources, "koto://kanban/missing")).toBeUndefined();
  });
});

describe("mapAssistantTranscript", () => {
  it("shows the submitted message while waiting and through uncertain delivery", () => {
    const pending = {
      clientActionId: "op",
      input: {
        text: "看看截图",
        references: [],
        attachments: [{ id: "img", filename: "shot.png", sizeBytes: 10 }],
      },
    };
    const sending = mapAssistantTranscript(makeAssistant({ busy: true, pending }));
    expect(sending.waitingVariant).toBe("working");
    expect(sending.messages).toMatchObject([
      { role: "user", text: "看看截图", attachments: [{ name: "shot.png", kind: "image" }] },
    ]);
    // Even if reasoning/stream arrives before send settles, user message still renders before waiting dots
    const sendingWithReasoning = mapAssistantTranscript(
      makeAssistant({
        busy: true,
        pending,
        stream: { turnId: "t-early", reasoning: "正在思考", text: "" },
      }),
    );
    expect(sendingWithReasoning.waitingVariant).toBe("working");
    expect(sendingWithReasoning.messages).toMatchObject([{ role: "user", text: "看看截图" }]);
    const sendingWithText = mapAssistantTranscript(
      makeAssistant({
        busy: true,
        pending,
        stream: { turnId: "t-early", reasoning: "", text: "收到，我来看一下" },
      }),
    );
    expect(sendingWithText.waitingVariant).toBe("none");
    expect(sendingWithText.messages).toMatchObject([
      { role: "user", text: "看看截图" },
      { role: "assistant", text: "收到，我来看一下", streaming: true },
    ]);
    expect(mapAssistantTranscript(makeAssistant({ pending }))).toMatchObject({
      messages: sending.messages.map(({ text, attachments }) => ({ text, attachments })),
      waitingVariant: "working",
    });
  });

  it("hides tool/system messages while preserving interim replies and active stream", () => {
    const assistant = makeAssistant({
      status: "running",
      groups: [
        {
          role: "user",
          messages: [
            {
              messageId: "u-1",
              sessionId: "mind-1",
              role: "user",
              text: "帮我检查 API 仓库",
              status: "complete",
              createdAt: "2026-12-19T01:00:00.000Z",
              references: ["koto://machine/m-remote/project/p-2"],
              attachments: [
                {
                  attachmentId: "a-B_2",
                  filename: "log.txt",
                  mimeType: "text/plain",
                  sizeBytes: 128,
                },
              ],
            },
          ],
        },
        {
          role: "system",
          messages: [
            {
              messageId: "sys-1",
              sessionId: "mind-1",
              role: "system",
              text: "内部系统提示",
              status: "complete",
              createdAt: "2026-12-19T01:00:01.000Z",
              references: [],
              attachments: [],
            },
          ],
        },
        {
          role: "assistant",
          finalReplyId: "a-2",
          messages: [
            {
              messageId: "a-0",
              sessionId: "mind-1",
              turnId: "turn-1",
              role: "assistant",
              text: "我先核对一下仓库状态。",
              status: "complete",
              createdAt: "2026-12-19T01:00:03.000Z",
              references: [],
              attachments: [],
            },
            {
              messageId: "a-1",
              sessionId: "mind-1",
              turnId: "turn-1",
              role: "tool",
              text: "读取远程项目列表",
              reasoning: "先核对目标设备在线状态",
              status: "complete",
              createdAt: "2026-12-19T01:00:05.000Z",
              references: [],
              attachments: [],
            },
            {
              messageId: "a-2",
              sessionId: "mind-1",
              turnId: "turn-1",
              role: "assistant",
              text: "已发起派发请求，请在下方确认。",
              status: "complete",
              createdAt: "2026-12-19T01:00:10.000Z",
              references: ["koto://kanban/t-1"],
              attachments: [],
            },
          ],
        },
      ],
      stream: {
        turnId: "turn-2",
        reasoning: "整理下一次派发建议",
        text: "正在同步最新结果…",
      },
    });

    const mapped = mapAssistantTranscript(assistant);
    expect(mapped.waitingVariant).toBe("none");
    expect(mapped.messages).toHaveLength(4);
    expect(mapped.messages.some((m) => m.systemNote)).toBe(false);
    expect(mapped.messages[0]).toMatchObject({
      role: "user",
      text: "帮我检查 API 仓库",
      references: ["koto://machine/m-remote/project/p-2"],
    });
    expect(mapped.messages[0]?.attachments?.[0]).toMatchObject({
      id: "a-B_2",
      name: "log.txt",
      kind: "file",
    });
    expect(mapped.messages[1]).toMatchObject({
      role: "assistant",
      text: "我先核对一下仓库状态。",
    });
    expect(mapped.messages[2]).toMatchObject({
      role: "assistant",
      text: "已发起派发请求，请在下方确认。",
      references: ["koto://kanban/t-1"],
    });
    expect("steps" in (mapped.messages[2] ?? {})).toBe(false);
    expect(mapped.messages[3]).toMatchObject({
      id: "stream:turn-2",
      role: "assistant",
      text: "正在同步最新结果…",
      streaming: true,
    });
    expect("steps" in (mapped.messages[3] ?? {})).toBe(false);

    // Reasoning-only stream never produces a visible thinking bubble
    const reasoningOnly = mapAssistantTranscript(
      makeAssistant({
        status: "running",
        stream: { turnId: "turn-3", reasoning: "内部思考", text: "" },
      }),
    );
    expect(reasoningOnly.messages).toEqual([]);
    expect(reasoningOnly.waitingVariant).toBe("working");
  });

  it("shows working indicator during hidden tool gaps and hides it while prose streams", () => {
    // 1. Interim reply complete, tools running in background
    const interimToolGap = mapAssistantTranscript(
      makeAssistant({
        status: "running",
        groups: [
          {
            role: "assistant",
            messages: [
              {
                messageId: "m-1",
                sessionId: "mind-1",
                turnId: "t-1",
                role: "assistant",
                text: "我先查一下今年的铁道事故统计。",
                status: "complete",
                createdAt: "2026-12-23T02:29:00.000Z",
                references: [],
                attachments: [],
              },
              {
                messageId: "m-2",
                sessionId: "mind-1",
                turnId: "t-1",
                role: "tool",
                text: "web_search",
                status: "streaming",
                createdAt: "2026-12-23T02:29:01.000Z",
                references: [],
                attachments: [],
              },
            ],
          },
        ],
      }),
    );
    expect(interimToolGap.messages.map((m) => m.text)).toEqual(["我先查一下今年的铁道事故统计。"]);
    expect(interimToolGap.waitingVariant).toBe("working");

    // 2. Mid-segment streaming paused for a running tool (no message.interim)
    const midSegmentToolPause = mapAssistantTranscript(
      makeAssistant({
        status: "running",
        groups: [
          {
            role: "assistant",
            messages: [
              {
                messageId: "m-1",
                sessionId: "mind-1",
                turnId: "t-1",
                role: "assistant",
                text: "适配",
                status: "streaming",
                createdAt: "2026-12-23T02:29:00.000Z",
                references: [],
                attachments: [],
              },
              {
                messageId: "m-2",
                sessionId: "mind-1",
                turnId: "t-1",
                role: "tool",
                text: "web_search",
                status: "streaming",
                createdAt: "2026-12-23T02:29:01.000Z",
                references: [],
                attachments: [],
              },
            ],
          },
        ],
      }),
    );
    expect(midSegmentToolPause.messages.map((m) => m.text)).toEqual(["适配"]);
    expect(midSegmentToolPause.waitingVariant).toBe("working");

    // 3. Final reply actively streaming after hidden tools -> hide waiting dots
    const streamingAfterTools = mapAssistantTranscript(
      makeAssistant({
        status: "running",
        groups: [
          {
            role: "assistant",
            messages: [
              {
                messageId: "m-1",
                sessionId: "mind-1",
                turnId: "t-1",
                role: "assistant",
                text: "我先查一下。",
                status: "complete",
                createdAt: "2026-12-23T02:29:00.000Z",
                references: [],
                attachments: [],
              },
              {
                messageId: "m-2",
                sessionId: "mind-1",
                turnId: "t-1",
                role: "tool",
                text: "web_search",
                status: "complete",
                createdAt: "2026-12-23T02:29:01.000Z",
                references: [],
                attachments: [],
              },
              {
                messageId: "m-3",
                sessionId: "mind-1",
                turnId: "t-1",
                role: "assistant",
                text: "截至今天共有 10 起。",
                status: "streaming",
                createdAt: "2026-12-23T02:29:05.000Z",
                references: [],
                attachments: [],
              },
            ],
          },
        ],
      }),
    );
    expect(streamingAfterTools.messages.map((m) => m.text)).toEqual([
      "我先查一下。",
      "截至今天共有 10 起。",
    ]);
    expect(streamingAfterTools.waitingVariant).toBe("none");

    // 4. Tool-only failed / interrupted turn still surfaces assistant status without tool names
    const toolOnlyFailed = mapAssistantTranscript(
      makeAssistant({
        status: "idle",
        groups: [
          {
            role: "assistant",
            messages: [
              {
                messageId: "m-tool",
                sessionId: "mind-1",
                turnId: "t-2",
                role: "tool",
                text: "web_search",
                status: "error",
                createdAt: "2026-12-23T02:30:00.000Z",
                references: [],
                attachments: [],
              },
              {
                messageId: "m-err",
                sessionId: "mind-1",
                turnId: "t-2",
                role: "assistant",
                text: "",
                status: "error",
                createdAt: "2026-12-23T02:30:02.000Z",
                references: [],
                attachments: [],
              },
            ],
          },
        ],
      }),
    );
    expect(toolOnlyFailed.messages).toHaveLength(1);
    expect(toolOnlyFailed.messages[0]).toMatchObject({
      role: "assistant",
      text: "",
      errorKind: "technical",
      errorMessage: "回复未完成，请稍后重试",
    });
  });

  it("shows working waiting indicator when Mind is running without streamed text yet", () => {
    const mapped = mapAssistantTranscript(
      makeAssistant({
        status: "running",
        stream: undefined,
      }),
    );
    expect(mapped.waitingVariant).toBe("working");
    expect(mapped.messages).toEqual([]);
  });

  it("shows optimistic user bubble and three-dot indicator immediately before pending IPC arrives", () => {
    const { sessionId: _, ...withoutSession } = makeAssistant();
    const mapped = mapAssistantTranscript(withoutSession, undefined, undefined, {
      text: "帮我总结今天的进展",
      references: ["koto://kanban/t-1"],
      attachments: [{ id: "att-1", filename: "notes.txt", sizeBytes: 12 }],
      timestampMs: 1_700_000_000_000,
    });
    expect(mapped.waitingVariant).toBe("working");
    expect(mapped.messages).toMatchObject([
      {
        role: "user",
        text: "帮我总结今天的进展",
        references: ["koto://kanban/t-1"],
        attachments: [{ id: "att-1", name: "notes.txt", kind: "file" }],
      },
    ]);
  });

  it("renders explicit send failure as a retained user bubble with failedDelivery and no working indicator", () => {
    const mapped = mapAssistantTranscript(
      makeAssistant({
        busy: false,
        status: "idle",
        failed: {
          clientActionId: "fail-mind-1",
          errorMessage: "权限不足，无法发送此消息",
          input: {
            text: "请帮我检查远端日志",
            references: [{ uri: "koto://machine/m-remote" }],
            attachments: [{ id: "att-2", filename: "shot.png", sizeBytes: 42 }],
          },
        },
      }),
    );
    expect(mapped.waitingVariant).toBe("none");
    expect(mapped.messages).toMatchObject([
      {
        id: "failed:fail-mind-1",
        role: "user",
        text: "请帮我检查远端日志",
        references: ["koto://machine/m-remote"],
        attachments: [{ id: "att-2", name: "shot.png", kind: "image" }],
        failedDelivery: {
          id: "fail-mind-1",
          errorMessage: "权限不足，无法发送此消息",
          canRetry: true,
          canEdit: true,
        },
      },
    ]);
  });
});

describe("mergeHandoffLineage & summarizeAssistantSidebar", () => {
  it("merges cross-machine Hub handoff links with local lineage without duplicates", () => {
    const lineage = mergeHandoffLineage({
      machineId: "m-local",
      sessionId: "s-2",
      localSource: {
        sessionId: "s-1",
        projectId: "p-1",
        title: "原始会话",
        harnessId: "codex",
      },
      localDownstream: [{ sessionId: "s-3", title: "本地下游", tool: "Claude" }],
      dispatchLinks: [
        {
          parent: {
            machineId: "m-local",
            projectId: "p-1",
            sessionId: "s-1",
            title: "原始会话",
          },
          child: {
            machineId: "m-local",
            projectId: "p-1",
            sessionId: "s-2",
            title: "当前会话",
          },
        },
        {
          parent: {
            machineId: "m-local",
            projectId: "p-1",
            sessionId: "s-2",
            title: "当前会话",
          },
          child: {
            machineId: "m-remote",
            projectId: "p-2",
            sessionId: "s-remote-1",
            title: "远端继续排查",
          },
        },
      ],
      machines: [
        { machineId: "m-local", name: "本机", local: true, connected: true },
        { machineId: "m-remote", name: "Mac Studio", local: false, connected: true },
      ],
    });

    expect(lineage.parent).toEqual({
      machineId: "m-local",
      projectId: "p-1",
      sessionId: "s-1",
      title: "原始会话",
      tool: "Codex",
      machineName: undefined,
    });
    expect(lineage.downstream).toEqual([
      {
        machineId: "m-local",
        projectId: undefined,
        sessionId: "s-3",
        title: "本地下游",
        tool: "Claude",
        machineName: undefined,
      },
      {
        machineId: "m-remote",
        projectId: "p-2",
        sessionId: "s-remote-1",
        title: "远端继续排查",
        tool: undefined,
        machineName: "Mac Studio",
      },
    ]);
  });

  it("requires a paired assistant even when the Hub is connected", () => {
    expect(summarizeAssistantSidebar(makeView({ assistant: makeAssistant() })).paired).toBe(false);
    const binding = {
      displayName: "小满",
      capabilities: [],
      status: "offline",
      bindingId: "b",
    } as const;
    expect(
      summarizeAssistantSidebar(
        makeView({ assistant: makeAssistant({ binding: { ...binding, capabilities: [] } }) }),
      ),
    ).toMatchObject({ paired: true, online: false });
  });

  it("summarizes pending proposals and global lock for sidebar Mind button", () => {
    const summary = summarizeAssistantSidebar(
      makeView({
        assistant: makeAssistant({
          binding: { bindingId: "b", status: "online", displayName: "小满", capabilities: [] },
          dispatch: {
            token: "tok-1",
            connected: true,
            pending: [],
            notice: "",
            machines: [],
            globalLocked: true,
            links: [],
            proposals: [
              {
                proposalId: "prop-1",
                sourceMindSessionId: "mind-1",
                status: "pending",
                action: "create_coding_session",
                targetMachineId: "m-remote",
                targetMachineName: "Mac Studio",
                targetProjectId: "p-2",
                targetProjectName: "API",
                title: "检查日志",
                branch: "main",
                dirty: false,
                prompt: "检查日志",
                requestedRuntimeMode: "approval-required",
                mindMaxRuntimeMode: "auto-accept-edits",
                workspace: "main",
                targetHarnessId: "codex",
                targetSessionId: undefined,
                dispatchedSessionId: undefined,
                expiresAt: "2026-12-19T02:00:00.000Z",
              },
              {
                proposalId: "prop-2",
                sourceMindSessionId: "mind-1",
                status: "approved",
                action: "continue_coding_session",
                targetMachineId: "m-remote",
                targetMachineName: "Mac Studio",
                targetProjectId: "p-2",
                targetProjectName: "API",
                title: "继续排查",
                branch: "main",
                dirty: false,
                prompt: "继续",
                requestedRuntimeMode: "approval-required",
                mindMaxRuntimeMode: "auto-accept-edits",
                workspace: "main",
                targetHarnessId: "codex",
                targetSessionId: "s-9",
                dispatchedSessionId: "s-9",
                expiresAt: "2026-12-19T02:00:00.000Z",
              },
            ],
          },
        }),
      }),
    );

    expect(summary).toEqual({
      paired: true,
      online: true,
      pendingProposals: 1,
      globalLocked: true,
      running: false,
      attention: true,
    });
  });
});

it("routes historical images through the assistant session even without a coding project", () => {
  const assistant = makeAssistant({
    groups: [
      {
        role: "user",
        messages: [
          {
            role: "user",
            messageId: "u",
            sessionId: "mind-1",
            status: "complete",
            createdAt: "2026-12-19T01:00:00.000Z",
            text: "[图](koto-attachment://file/a)",
            references: [],
            attachments: [
              { attachmentId: "a", filename: "photo.heic", sizeBytes: 9, mimeType: "image/heic" },
            ],
          },
        ],
      },
    ],
  });
  const { messages } = mapAssistantTranscript(assistant, "target", async () => ({
    kind: "cancelled",
  }));
  expect(messages[0]?.attachments?.[0]).toMatchObject({
    id: "a",
    image: { target: { targetKey: "target", sessionId: "mind-1", scope: "assistant" } },
  });
});

it("keeps completed Mind questions with no prose in the visible conversation", () => {
  const assistant = makeAssistant({
    questionHistory: { q: "选哪个？\n甲" },
    groups: [
      {
        role: "assistant",
        messages: [
          {
            messageId: "q",
            sessionId: "mind-1",
            role: "assistant",
            text: "",
            createdAt: "2026-12-23T12:00:00Z",
            attachments: [],
            references: [],
          },
        ],
      },
    ],
  });
  expect(mapAssistantTranscript(assistant).messages).toMatchObject([
    { questionHistory: "选哪个？\n甲" },
  ]);
});

describe("assistant avatar priority", () => {
  it("distinguishes work from an unread response and interrupts animation while offline", () => {
    const a = makeAssistant({
      binding: { bindingId: "b", status: "online", displayName: "小满", capabilities: [] },
    });
    expect(avatarMood(a, false, false)).toBe("idle");
    expect(avatarMood(a, false, true)).toBe("review");
    expect(avatarMood(a, true, true)).toBe("done");
    expect(avatarMood({ ...a, status: "running" }, false, true)).toBe("think");
    expect(
      avatarMood({ ...a, stream: { turnId: "t", text: "你好", reasoning: "" } }, false, true),
    ).toBe("speak");
    expect(
      avatarMood(
        {
          ...a,
          binding: { bindingId: "b", status: "offline", displayName: "小满", capabilities: [] },
        },
        true,
        true,
      ),
    ).toBe("sleep");
  });
});

it("keeps stages, command approvals and busy input receipts separate", () => {
  const base = {
    sessionId: "mind-1",
    turnId: "t",
    createdAt: "2026-12-31T00:00:00Z",
    references: [],
    attachments: [],
  };
  const approval = {
    ...base,
    bindingId: "b",
    messageId: "a",
    requestId: "r",
    title: "读取目录",
    target: "src",
    impact: "只读",
    command: "ls src",
    status: "pending" as const,
    choices: ["deny" as const],
  };
  const { messages } = mapAssistantTranscript(
    makeAssistant({
      groups: [
        {
          role: "assistant",
          messages: [
            { ...base, messageId: "s", text: "我先核对目录", role: "assistant" },
            { ...base, messageId: "a", text: "", role: "assistant", approval },
          ],
        },
        {
          role: "user",
          messages: [
            { ...base, messageId: "q", text: "继续", role: "user", status: "queued" },
            { ...base, messageId: "e", text: "修改", role: "user", status: "steered" },
          ],
        },
      ],
    }),
  );
  expect(messages).toMatchObject([
    { text: "我先核对目录" },
    { approval: { command: "ls src" } },
    { delivery: "排队中" },
    { delivery: "已补充" },
  ]);
});

it("keeps one complete assistant snapshot across replay without promoting ordinary messages", () => {
  const htmlSnapshot = { snapshotId: "a".repeat(64), title: "示例", height: 421 };
  const message = {
    messageId: "html:" + htmlSnapshot.snapshotId,
    sessionId: "mind-1",
    turnId: "turn-1",
    role: "assistant" as const,
    status: "complete" as const,
    text: htmlSnapshot.title,
    createdAt: "2026-12-19T01:00:03.000Z",
    references: [],
    attachments: [],
    htmlSnapshot,
  };
  const { messages } = mapAssistantTranscript(
    makeAssistant({
      groups: [
        { role: "assistant", messages: [message, message, { ...message, messageId: "normal" }] },
      ],
    }),
  );
  expect(messages.map((m) => m.htmlSnapshot)).toEqual([htmlSnapshot, undefined]);
});
