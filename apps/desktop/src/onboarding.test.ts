// @vitest-environment jsdom

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { editDraft } from "./editor-fixture.ts";
import { Onboarding } from "./onboarding.tsx";
import type { LocalView, OnboardingProps } from "./onboarding-types.ts";

const view: LocalView = {
  connected: false,
  projects: [],
  harnesses: [],
  rows: [],
  detail: "idle",
  pending: false,
};
let props: OnboardingProps;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ClipboardEvent", Event);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  props = {
    status: createElement("button", { type: "button" }, "重新检查"),
    view,
    busy: false,
    onEnable: vi.fn(),
    onConnect: vi.fn(),
    onAddProject: vi.fn(),
    onSelectProject: vi.fn(),
    onSend: vi.fn(),
    onRefresh: vi.fn(),
  };
});
afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});
function render(update: Partial<LocalView> = {}) {
  props.view = { ...props.view, ...update };
  act(() => root.render(createElement(Onboarding, props)));
}
function click(label: string) {
  const button = Array.from(document.querySelectorAll("button")).find(
    (item) => item.textContent?.trim() === label,
  );
  if (!button) throw new Error(`Missing ${label}`);
  act(() => button.click());
}
function chooseMenuItem(triggerSelector: string, label: string) {
  const trigger = document.querySelector<HTMLButtonElement>(triggerSelector);
  if (!trigger) throw new Error(`Missing trigger ${triggerSelector}`);
  act(() => {
    trigger.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true, button: 0, ctrlKey: false }),
    );
  });
  const item = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find(
    (el) => el.textContent?.trim() === label,
  );
  if (!item) throw new Error(`Missing menuitem ${label}`);
  act(() => item.click());
}
function chooseModel(harness: string, model?: string) {
  const trigger = document.querySelector<HTMLButtonElement>('[aria-label="模型与思考深度"]');
  if (!trigger) throw new Error("Missing model cascade trigger");
  act(() => trigger.click());
  const harnessItem = Array.from(
    document.querySelectorAll<HTMLButtonElement>('[role="menuitem"], [role="menuitemradio"]'),
  ).find((item) => item.textContent?.trim() === harness);
  if (!harnessItem) throw new Error(`Missing cascade harness ${harness}`);
  if (!model) {
    act(() => harnessItem.click());
    return;
  }
  act(() => {
    harnessItem.dispatchEvent(new PointerEvent("pointerenter", { bubbles: true }));
  });
  const modelItem = Array.from(
    document.querySelectorAll<HTMLButtonElement>('[role="menuitem"], [role="menuitemradio"]'),
  ).find((item) => item.textContent?.trim() === model);
  if (!modelItem) throw new Error(`Missing cascade model ${model}`);
  act(() => modelItem.click());
}
it("never starts or writes automatically and lets the user postpone setup", () => {
  render();
  expect(document.querySelector("button")?.textContent).toBe("重新检查");
  expect(props.onConnect).not.toHaveBeenCalled();
  expect(props.onEnable).not.toHaveBeenCalled();
  expect(document.querySelector("[data-lexical-editor]")).toBeNull();
  click("稍后设置");
  click("继续设置");
  click("连接本机");
  expect(props.onConnect).toHaveBeenCalledTimes(1);
  click("启用本机后台服务");
  expect(props.onEnable).toHaveBeenCalledTimes(1);
});

const project = { id: "one", name: "Koto", path: "/tmp/one" };
const second = { id: "two", name: "Other", path: "/tmp/two" };
const connected = {
  connected: true,
  projects: [project, second],
  harnesses: [
    { id: "claude", name: "Claude", unavailable: "尚未安装", models: [] },
    { id: "codex", name: "Codex", models: [{ id: "small", name: "Small" }] },
  ],
};
function typeDraft(text: string) {
  const input = document.querySelector("[data-lexical-editor]");
  if (!input) throw new Error("Missing composer");
  act(() => {
    editDraft(input, text);
  });
  return input;
}
it("uses the selected directory and waits for the confirmed project before enabling send", () => {
  render(connected);
  click("添加项目文件夹");
  expect(props.onAddProject).toHaveBeenCalledOnce();
  click("Koto");
  expect(props.onSelectProject).toHaveBeenCalledWith("one");
  expect(document.querySelector("[data-lexical-editor]")).toBeNull();
  render({ projectId: project.id });
  expect(document.querySelector("[data-new-session-title]")?.textContent).toContain("在");
  expect(document.querySelector("[data-new-session-title]")?.textContent).toContain(project.name);
  expect(document.querySelector("[data-new-session-title]")?.textContent).toContain("中开始");
  expect(document.querySelector("[data-workspace-kind]")?.getAttribute("title")).toBe(project.path);
  chooseModel("Codex", "Small");
  const input = typeDraft("检查测试");
  for (const modifier of [{ isComposing: true }, { shiftKey: true }]) {
    act(() => {
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, ...modifier }),
      );
    });
  }
  expect(props.onSend).not.toHaveBeenCalled();
  click("发送");
  expect(props.onSend).toHaveBeenCalledWith({
    projectId: "one",
    harnessId: "codex",
    model: "small",
    prompt: "检查测试",
  });
});
it("isolates unsent messages and selected models per project", () => {
  render({ ...connected, projectId: project.id });
  chooseModel("Codex", "Small");
  typeDraft("first");
  render({ projectId: second.id });
  expect(document.querySelector("[data-lexical-editor]")?.textContent).toBe("");
  typeDraft("second");
  render({ projectId: project.id });
  expect(document.querySelector("[data-lexical-editor]")?.textContent).toBe("first");
  expect(document.querySelector('[aria-label="模型与思考深度"]')?.textContent).toContain("Small");
});
it("shows ordered updates and the actual working directory, without offering a second creation", () => {
  render({
    ...connected,
    projectId: project.id,
    session: { title: "新会话", cwd: "/tmp/worktree" },
    detail: "failed",
    rows: [
      { id: "1", kind: "user", text: "check" },
      { id: "2", kind: "step", text: "checking" },
      { id: "3", kind: "assistant", text: "done" },
    ],
  });
  expect(document.querySelector("[data-lexical-editor]")).toBeNull();
  expect(document.querySelector("[data-workspace-kind]")?.getAttribute("title")).toBe(
    "/tmp/worktree",
  );
  expect(Array.from(document.querySelectorAll("article p"), (node) => node.textContent)).toEqual([
    "check",
    "checking",
    "done",
  ]);
  click("重新加载");
  expect(props.onRefresh).toHaveBeenCalledOnce();
  expect(props.onSend).not.toHaveBeenCalled();
  render({ connected: false });
  click("重新加载");
  expect(props.onRefresh).toHaveBeenCalledOnce();
  expect(document.body.textContent).toContain("done");
});
it("disables new writes while confirmation is pending, including after a disconnect", () => {
  props.onDraft = vi.fn();
  render({ ...connected, projectId: project.id });
  typeDraft("上条消息");
  render({ pending: true });
  expect(document.querySelector("[data-lexical-editor]")?.textContent).toBe("");
  chooseModel("Codex", "Small");
  typeDraft("下条消息");
  const text = "文".repeat(10923);
  expect(paste(text)).toBe(true);
  click("发送");
  expect(props.onSend).not.toHaveBeenCalled();
  expect(props.onDraft).toHaveBeenLastCalledWith({
    projectId: project.id,
    prompt: "下条消息",
    harnessId: "codex",
    model: "small",
    pastedTexts: [text],
  });
  expect(document.body.textContent).toContain("等待确认");
  render({ connected: false });
  expect(document.body.textContent).toContain("等待确认");
  click("Other");
  expect(props.onSelectProject).toHaveBeenCalledWith("two");
});

function paste(text: string) {
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", {
    value: { getData: (name: string) => (name === "text/plain" ? text : "") },
  });
  act(() => {
    document.querySelector("[data-lexical-editor]")?.dispatchEvent(event);
  });
  return event.defaultPrevented;
}
it("keeps a 32 KiB paste inline but sends larger pastes as removable, project-scoped text attachments", () => {
  render({ ...connected, projectId: project.id });
  const inlineText = "x".repeat(32 * 1024);
  paste(inlineText);
  expect(document.body.textContent).not.toContain("粘贴的文本-1.txt");
  const beforeLargePaste = document.querySelector("[data-lexical-editor]")?.textContent ?? "";
  const text = "文".repeat(10923);
  expect(paste(text)).toBe(true);
  expect(document.querySelector("[data-lexical-editor]")?.textContent).toBe(beforeLargePaste);
  expect(document.body.textContent).toContain("粘贴的文本-1.txt");
  render({ projectId: second.id });
  expect(document.body.textContent).not.toContain("粘贴的文本-1.txt");
  render({ projectId: project.id });
  click("移除");
  expect(document.body.textContent).not.toContain("粘贴的文本-1.txt");
  paste(text);
  chooseModel("Codex", "Small");
  expect(props.onSend).not.toHaveBeenCalled();
  click("发送");
  expect(props.onSend).toHaveBeenCalledWith({
    harnessId: "codex",
    model: "small",
    prompt: "",
    projectId: "one",
    pastedTexts: [text],
  });
  render({ connected: false });
  render({ connected: true });
  expect(document.body.textContent).toContain("粘贴的文本-1.txt");
});
it("shows a paste limit and retains the previous prompt and attachments for editing", () => {
  render({ ...connected, projectId: project.id });
  chooseModel("Codex");
  typeDraft("请核对");
  const text = "x".repeat(32769);
  for (let i = 0; i < 6; i++) expect(paste(text)).toBe(true);
  expect(document.querySelector("[role=alert]")?.textContent).toContain("5 个附件");
  expect(document.querySelectorAll("li")).toHaveLength(5);
  expect(paste("a".repeat(10485761))).toBe(true);
  expect(document.querySelector("[role=alert]")?.textContent).toContain("10 MiB");
  expect(document.querySelector("[data-lexical-editor]")?.textContent).toBe("请核对");
  click("移除");
  expect(document.querySelector("[role=alert]")).toBeNull();
  click("发送");
  expect(props.onSend).toHaveBeenCalledWith({
    harnessId: "codex",
    projectId: "one",
    prompt: "请核对",
    pastedTexts: Array(4).fill(text),
  });
});

it("allows editing an offline cold draft without writing to Machine and only checks unknown sends", () => {
  props.onDraft = vi.fn();
  const composer = { projectId: "one", prompt: "离线", harnessId: "codex", model: "small" };
  render({ projectId: "one", projects: [project], composer });
  expect(document.querySelector("[data-lexical-editor]")?.textContent).toBe("离线");
  expect(props.onDraft).not.toHaveBeenCalled();
  typeDraft("编辑");
  expect(props.onDraft).toHaveBeenCalledWith({ ...composer, prompt: "编辑" });
  click("发送");
  expect(props.onSend).not.toHaveBeenCalled();
  render({ ...connected, pending: true });
  click("核对发送结果");
  expect(props.onRefresh).toHaveBeenCalledOnce();
  expect(props.onSend).not.toHaveBeenCalled();
});

const turn = { sessionId: "s", turnId: "t" };
const request = { ...turn, requestId: "r" };
const active = {
  ...connected,
  session: { title: "审查", cwd: "/work" },
  detail: "ready" as const,
  stopTarget: turn,
};

it("keeps the request until a receipt, limits permissions and binds stop to one turn", () => {
  props.onAnswer = vi.fn();
  props.onStop = vi.fn();
  render({
    ...active,
    requests: [
      {
        ...request,
        kind: "permission",
        title: "修改文件",
        decisions: ["acceptForSession", "decline"],
      },
    ],
  });
  expect(document.body.textContent).not.toContain("始终允许");
  click("本会话允许");
  expect(props.onAnswer).toHaveBeenCalledWith({ ...request, decision: "acceptForSession" });
  expect(document.body.textContent).toContain("修改文件");
  click("拒绝");
  expect(props.onAnswer).toHaveBeenLastCalledWith({ ...request, decision: "decline" });
  click("停止");
  expect(props.onStop).toHaveBeenCalledWith(turn);
  render({ connected: false });
  click("停止");
  click("拒绝");
  expect(props.onStop).toHaveBeenCalledOnce();
  expect(props.onAnswer).toHaveBeenCalledTimes(2);
  render({ requests: [], stopTarget: undefined });
  expect(document.body.textContent).not.toContain("修改文件");
});
function answer(text: string) {
  const input = document.querySelector("textarea");
  if (!input) throw Error("missing answer");
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
it("answers questions with a choice or text, and isolates drafts by request", () => {
  props.onAnswer = vi.fn();
  const question = {
    ...request,
    kind: "elicitation" as const,
    title: "选择范围",
    choices: [{ id: "a", name: "项目内" }],
  };
  render({ ...active, requests: [question] });
  click("项目内");
  expect(props.onAnswer).not.toHaveBeenCalled();
  click("提交回答");
  expect(props.onAnswer).toHaveBeenCalledWith({
    ...request,
    decision: "accept",
    selectedOptionId: "a",
  });
  answer("之前的回答");
  render({ requests: [{ ...question, requestId: "r2" }] });
  expect(document.querySelector("textarea")?.value).toBe("");
  answer("只读");
  click("提交回答");
  expect(props.onAnswer).toHaveBeenLastCalledWith({
    ...request,
    requestId: "r2",
    decision: "accept",
    text: "只读",
  });
});

it("clears the editor cache after confirmation and never restores content into a changed directory", () => {
  render({ ...connected, projectId: project.id });
  typeDraft("原项目草稿");
  render({ projects: [{ ...project, path: "/replacement" }] });
  expect(document.querySelector("[data-lexical-editor]")?.textContent).toBe("");
  render(connected);
  typeDraft("已发送的消息");
  render({ session: { title: "已创建", cwd: "/tmp/one" }, detail: "ready" });
  render({ session: undefined, detail: "idle" });
  expect(document.querySelector("[data-lexical-editor]")?.textContent).toBe("");
});

it("requires one answer per question and submits the note with the selected option", () => {
  props.onAnswer = vi.fn();
  render({
    ...active,
    requests: [
      {
        ...request,
        kind: "elicitation",
        title: "部署",
        choices: [],
        questions: [
          { id: "env", question: "选择环境", options: [{ label: "测试环境" }] },
          { id: "reason", question: "说明原因" },
        ],
      },
    ],
  });
  click("测试环境");
  answer("只读");
  click("提交回答");
  expect(props.onAnswer).not.toHaveBeenCalled();
  const input = document.querySelectorAll("textarea")[1];
  if (!input) throw Error("missing question");
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
      input,
      "检查差异",
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  click("提交回答");
  expect(props.onAnswer).toHaveBeenCalledWith({
    ...request,
    decision: "accept",
    answers: [
      { id: "env", selectedOptionId: "测试环境", text: "只读" },
      { id: "reason", text: "检查差异" },
    ],
  });
});

it("never offers a local picker, connection or service activation for remote targets", () => {
  render({ remote: true });
  expect(document.body.textContent).not.toContain("连接本机");
  expect(document.body.textContent).not.toContain("启用本机");
  render({ connected: true });
  expect(document.body.textContent).toContain("该设备上还没有项目");
  expect(document.body.textContent).not.toContain("添加项目文件夹");
  render({ ...connected, remote: true });
  click("Koto");
  expect(props.onSelectProject).toHaveBeenCalledWith("one");
  expect(document.body.textContent).not.toContain("添加项目文件夹");
});
it("keeps a session's offline follow-up isolated from other sessions and sends only when ready", () => {
  props.onDraft = vi.fn();
  props.onPrompt = vi.fn();
  render({
    ...active,
    projectId: "one",
    stopTarget: undefined,
    remote: true,
    sessionId: "A",
    connected: false,
  });
  expect(document.body.textContent).not.toContain("本机已断开");
  typeDraft("继续核对");
  expect(props.onDraft).toHaveBeenCalledWith({
    projectId: "one",
    sessionId: "A",
    prompt: "继续核对",
  });
  click("发送");
  expect(props.onPrompt).not.toHaveBeenCalled();
  render({ sessionId: "B", connected: true });
  expect(document.querySelector("[data-lexical-editor]")?.textContent).toBe("");
  render({ sessionId: "A" });
  expect(document.querySelector("[data-lexical-editor]")?.textContent).toBe("继续核对");
  click("发送");
  expect(props.onPrompt).toHaveBeenCalledWith({ sessionId: "A", prompt: "继续核对" });
  expect(props.onSend).not.toHaveBeenCalled();
  render({ pending: true });
  render({ pending: false });
  expect(document.querySelector("[data-lexical-editor]")?.textContent).toBe("");
});

it("keeps the next draft editable during a turn even when the device cannot stop it", () => {
  props.onPrompt = vi.fn();
  render({ ...active, projectId: "one", sessionId: "A", turnActive: true, stopTarget: undefined });
  typeDraft("追加信息");
  click("发送");
  expect(props.onPrompt).not.toHaveBeenCalled();
  render({ turnActive: false });
  click("发送");
  expect(props.onPrompt).toHaveBeenCalledWith({ sessionId: "A", prompt: "追加信息" });
});

it("offers a retry on a remote device without cached projects", () => {
  render({ remote: true, machineId: "A" });
  click("重新连接");
  expect(props.onConnect).toHaveBeenCalledOnce();
});

it("switches cached projects offline with and without a session and keeps the next draft while waiting", () => {
  props.onDraft = vi.fn();
  props.onPrompt = vi.fn();
  render({ ...connected, connected: false, projectId: project.id });
  click("Other");
  expect(props.onSelectProject).toHaveBeenCalledWith("two");
  props.busy = true;
  render({ ...active, connected: false, sessionId: "A", pending: true, stopTarget: undefined });
  const input = typeDraft("下条");
  expect(input.getAttribute("contenteditable") !== "true").toBe(false);
  expect(props.onDraft).toHaveBeenCalledWith({ sessionId: "A", projectId: "one", prompt: "下条" });
  render({ session: { ...active.session } });
  expect(input.textContent).toBe("下条");
  click("Other");
  expect(props.onSelectProject).toHaveBeenCalledTimes(2);
  props.busy = false;
  render({ connected: true });
  click("发送");
  expect(props.onPrompt).not.toHaveBeenCalled();
  render({ pending: false });
  click("发送");
  expect(props.onPrompt).toHaveBeenCalledWith({ sessionId: "A", prompt: "下条" });
  click("Other");
  expect(props.onSelectProject).toHaveBeenCalledTimes(3);
});

it("labels incomplete history offline and offers replay only once connected", () => {
  render({ ...active, connected: false, historyTruncated: true });
  expect(document.body.textContent).toContain("仅显示最近的会话记录");
  click("加载更早的记录");
  expect(props.onRefresh).not.toHaveBeenCalled();
  render({ connected: true });
  click("加载更早的记录");
  expect(props.onRefresh).toHaveBeenCalledOnce();
  render({ historyTruncated: false });
  expect(document.body.textContent).not.toContain("仅显示最近的会话记录");
});

const fileCopy = {
  id: "a",
  filename: "计划.png",
  sizeBytes: 2050,
  mimeType: "image/png",
  sha256: "a".repeat(64),
  source: "upload" as const,
};
const initialDraft = { projectId: "one", harnessId: "codex", prompt: "", attachments: [fileCopy] };
it("picks, pastes and removes local copies offline, sends just IDs even after editing", () => {
  props.onComposerAction = vi.fn();
  props.onDraft = vi.fn();
  render({ ...connected, projectId: "one", connected: false, composer: initialDraft });
  expect(document.body.textContent).toContain(fileCopy.filename);
  chooseMenuItem("[data-attach-button]", "添加文件…");
  chooseMenuItem("[data-attach-button]", "粘贴剪贴板图片");
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: { files: [new File(["x"], "s.png")] } });
  act(() => {
    document.querySelector("[data-lexical-editor]")?.dispatchEvent(event);
  });
  expect(event.defaultPrevented).toBe(true);
  click("移除");
  expect(vi.mocked(props.onComposerAction).mock.calls.map(([action]) => action)).toEqual([
    { kind: "attachFile", projectId: "one" },
    { kind: "pasteAttachment", projectId: "one" },
    { kind: "pasteAttachment", projectId: "one" },
    { kind: "removeAttachment", projectId: "one", attachmentId: "a" },
  ]);
  typeDraft("临时");
  typeDraft("");
  expect(props.onDraft).toHaveBeenLastCalledWith({
    projectId: "one",
    harnessId: "codex",
    prompt: "",
  });
  render({ connected: true });
  click("发送");
  expect(props.onSend).toHaveBeenCalledWith({
    projectId: "one",
    harnessId: "codex",
    prompt: "",
    attachmentIds: ["a"],
  });
  render({ composer: { ...initialDraft, attachments: [] } });
  click("发送");
  expect(props.onSend).toHaveBeenCalledOnce();
});
it("counts both file copies and pasted text against the limit", () => {
  props.onComposerAction = vi.fn();
  render({
    ...connected,
    projectId: "one",
    composer: {
      ...initialDraft,
      attachments: Array.from({ length: 5 }, (_, i) => ({ ...fileCopy, id: String(i) })),
    },
  });
  expect(paste("文".repeat(10923))).toBe(true);
  expect(document.querySelector("[role=alert]")?.textContent).toContain("5 个附件");
  expect(document.querySelectorAll("li")).toHaveLength(5);
});
it("quotes only authoritative messages and sends a quote without typed text", () => {
  props.onComposerAction = vi.fn();
  props.onPrompt = vi.fn();
  const target = { projectId: "one", sessionId: "s" };
  render({
    ...active,
    ...target,
    stopTarget: undefined,
    rows: [
      { kind: "step", id: "1", text: "工具", seq: 1 },
      { kind: "assistant", id: "2", text: "回答", seq: 2 },
      { kind: "user", id: "3", text: "未确认" },
    ],
  });
  expect(document.querySelector("[data-kind=assistant]")?.textContent).toBe("回答");
  click("引用");
  expect(props.onComposerAction).toHaveBeenCalledWith({ ...target, kind: "quoteMessage", seq: 2 });
  render({
    composer: { ...target, prompt: "", references: [{ sessionId: "s", seq: 2, text: "回答" }] },
  });
  click("发送");
  expect(props.onPrompt).toHaveBeenCalledWith({ sessionId: "s", prompt: "", referenceSeqs: [2] });
  click("移除");
  expect(props.onComposerAction).toHaveBeenLastCalledWith({
    ...target,
    kind: "removeReference",
    seq: 2,
  });
  render({
    composer: {
      ...target,
      prompt: "",
      references: [{ sessionId: "other", seq: 2, text: "其他会话" }],
    },
  });
  click("发送");
  expect(document.body.textContent).not.toContain("其他会话");
  expect(props.onPrompt).toHaveBeenCalledOnce();
});
it("keeps failed messages apart from the new draft and requires explicit decisions", () => {
  props.onComposerAction = vi.fn();
  const failed = { id: "old", created: false, prompt: "原文", attachments: [fileCopy] };
  render({
    ...connected,
    projectId: "one",
    failed,
    composer: { ...initialDraft, attachments: [], prompt: "新稿" },
  });
  expect(document.body.textContent).toContain("原文");
  expect(document.body.textContent).toContain(fileCopy.filename);
  expect(document.querySelector("[data-lexical-editor]")?.textContent).toBe("新稿");
  expect(props.onComposerAction).not.toHaveBeenCalled();
  click("重试发送");
  expect(props.onComposerAction).toHaveBeenCalledWith({
    kind: "retryFailed",
    projectId: "one",
    failedId: "old",
  });
  render({ failed: undefined, pending: true });
  expect(document.querySelector("[data-lexical-editor]")?.textContent).toBe("新稿");
  render({ pending: false, failed: { ...failed, unconfirmed: true } });
  expect(document.body.textContent).not.toContain("重试发送");
  click("重新发送");
  expect(document.body.textContent).toContain("可能会重复执行");
  expect(props.onComposerAction).toHaveBeenCalledTimes(1);
  click("取消");
  click("重新发送");
  render({ turnActive: true });
  click("确认重发");
  expect(props.onComposerAction).toHaveBeenCalledTimes(1);
  render({ turnActive: false });
  click("确认重发");
  expect(props.onComposerAction).toHaveBeenCalledTimes(2);
  expect(props.onComposerAction).toHaveBeenLastCalledWith({
    kind: "retryFailed",
    projectId: "one",
    failedId: "old",
  });
  expect(document.querySelector("[data-lexical-editor]")?.textContent).toBe("新稿");
  click("丢弃消息");
  click("确认丢弃");
  expect(props.onComposerAction).toHaveBeenLastCalledWith({
    kind: "discardFailed",
    projectId: "one",
    failedId: "old",
  });
  expect(document.querySelector("[data-lexical-editor]")?.textContent).toBe("新稿");
});

it("drops echoed edits when a fast receipt skips the intermediate pending render", () => {
  props.onPrompt = vi.fn();
  props.onDraft = vi.fn();
  const target = { projectId: "one", sessionId: "s" };
  render({ ...active, ...target, stopTarget: undefined, composerTarget: target });
  typeDraft("原消息");
  render({ composer: { ...target, prompt: "原消息" } });
  click("发送");
  render({ composer: undefined, failed: { created: true, id: "failed", prompt: "原消息" } });
  expect(document.querySelector("[data-lexical-editor]")?.textContent).toBe("");
  typeDraft("新稿");
  render({ composer: { ...target, prompt: "旧回包" } });
  expect(document.querySelector("[data-lexical-editor]")?.textContent).toBe("新稿");
});

it("blocks sending a new project draft over an uncertain first prompt in a created session", () => {
  props.onComposerAction = vi.fn();
  render({
    ...active,
    stopTarget: undefined,
    sessionId: "s",
    projectId: "one",
    composerTarget: { projectId: "one" },
    composer: { ...initialDraft, prompt: "new" },
    failed: { created: true, id: "old", prompt: "old", unconfirmed: true },
  });
  click("发送");
  expect(props.onSend).not.toHaveBeenCalled();
  expect(document.querySelector("[data-lexical-editor]")?.textContent).toBe("new");
  click("重新发送");
  click("确认重发");
  expect(props.onComposerAction).toHaveBeenCalledWith({
    kind: "retryFailed",
    projectId: "one",
    failedId: "old",
  });
});
it("keeps branch, permission and thinking level while editing the first prompt after recovery", () => {
  props.onDraft = vi.fn();
  props.onSessionAction = vi.fn();
  const composer = {
    projectId: "one",
    harnessId: "codex",
    model: "small",
    prompt: "old",
    runtimeMode: "auto" as const,
    thinkingLevel: "high",
    createWorktree: { branch: "fix", baseBranch: "main", createBranch: true },
  };
  render({
    ...connected,
    projectId: "one",
    composer,
    workspaceOptions: {
      projectId: "one",
      path: project.path,
      branches: ["main"],
      git: true,
      worktrees: [],
    },
    harnesses: [
      {
        id: "codex",
        name: "Codex",
        models: [{ id: "small", name: "Small", levels: [{ value: "high", label: "high" }] }],
      },
    ],
  });
  expect(document.querySelector<HTMLInputElement>('[aria-label="分支名"]')?.value).toBe("fix");
  typeDraft("second");
  expect(props.onDraft).toHaveBeenLastCalledWith({ ...composer, prompt: "second" });
});
it("does not send with old permissions if the settings draft was not saved", () => {
  props.onDraft = vi.fn();
  props.onSessionAction = vi.fn();
  render({
    ...connected,
    projectId: "one",
    composer: { projectId: "one", harnessId: "codex", prompt: "old", runtimeMode: "auto" },
  });
  chooseMenuItem("[data-workspace-trigger]", "新建 Worktree");
  const field = document.querySelector<HTMLInputElement>('[aria-label="分支名"]');
  if (!field) throw Error("branch");
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
      field,
      "feature",
    );
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  click("发送");
  expect(props.onSend).not.toHaveBeenCalled();
});

it.each([true, false])(
  "allows an empty branch only for a newly generated name (create %s)",
  (createBranch) => {
    props.onSessionAction = vi.fn();
    render({
      ...connected,
      projectId: "one",
      composer: {
        projectId: "one",
        harnessId: "codex",
        prompt: "go",
        createWorktree: { createBranch },
      },
    });
    click("发送");
    expect(props.onSend).toHaveBeenCalledTimes(createBranch ? 1 : 0);
  },
);

it("renders a centered welcome card when disconnected and omits redundant session headers in coding view", () => {
  props.status = undefined;
  render();
  const card = document.querySelector("[data-welcome-card]");
  expect(card).toBeTruthy();
  expect(card?.textContent).toContain("在这台 Mac 上开始");
  click("稍后设置");
  expect(document.querySelector("[data-welcome-card]")?.textContent).toContain("继续设置");
  click("继续设置");

  render({
    ...connected,
    projectId: project.id,
    sessionId: "s1",
    session: { title: "顶部标题不应重复", cwd: "/tmp/worktree" },
    detail: "ready",
    rows: [
      {
        id: "a1",
        kind: "assistant",
        text: "已完成修改",
        timestamp: Date.parse("2026-12-15T10:27:00.000Z"),
        durationMs: 38_000,
      },
    ],
  });
  expect(document.querySelector("h2")).toBeNull();
  expect(document.querySelector("[data-workspace-kind]")?.getAttribute("title")).toBe(
    "/tmp/worktree",
  );
  expect(document.querySelector("[role=tooltip]")?.textContent).toContain("已工作 38秒");
});

it("keeps attachments, runtime mode, CascadeMenu model selector, and send/stop inside [data-composer]", () => {
  props.onComposerAction = vi.fn();
  props.onSessionAction = vi.fn();
  props.onPrompt = vi.fn();
  props.onStop = vi.fn();
  render({
    ...connected,
    projectId: project.id,
    sessionId: "s1",
    session: { title: "测试会话", cwd: "/tmp/one" },
    detail: "ready",
    stopTarget: turn,
    harnesses: [
      {
        id: "codex",
        name: "Codex",
        models: [
          { id: "small", name: "Small", levels: [{ value: "high", label: "high" }] },
          { id: "large", name: "Large", levels: [{ value: "medium", label: "medium" }] },
        ],
      },
    ],
    strategy: {
      harnessId: "codex",
      model: "small",
      thinkingLevel: "high",
      runtimeMode: "approval-required",
      levels: [{ value: "high", label: "high" }],
      settled: false,
    },
  });
  const composer = document.querySelector("[data-composer]");
  expect(composer).toBeTruthy();
  expect(composer?.querySelector('[aria-label="执行权限"]')).toBeTruthy();
  expect(composer?.querySelector('[aria-label="执行权限"]')?.textContent).not.toContain("▼");
  expect(composer?.querySelector('[aria-label="模型与思考深度"]')).toBeTruthy();
  expect(composer?.querySelector("[data-attach-button]")).toBeTruthy();
  expect(composer?.querySelector("[data-send-button]")).toBeTruthy();
  expect(composer?.querySelector("[data-stop-button]")).toBeTruthy();
});

it("displays workspace kind (主工作区 / Worktree) with path tooltip and branch in existing-session [data-context-bar]", () => {
  props.onPrompt = vi.fn();
  render({
    ...connected,
    projectId: project.id,
    sessionId: "s1",
    session: { title: "主目录会话", cwd: "/tmp/one", branch: "main" },
    detail: "ready",
  });
  const mainBar = document.querySelector("[data-context-bar]")?.textContent ?? "";
  expect(mainBar).toContain("主工作区");
  expect(mainBar).toContain("main");
  expect(mainBar).not.toContain("/tmp/one");
  expect(document.querySelector("[data-workspace-kind]")?.getAttribute("title")).toBe("/tmp/one");

  render({
    ...connected,
    projectId: project.id,
    sessionId: "s2",
    session: {
      title: "Worktree 会话",
      cwd: "/tmp/wt-feat",
      worktreeId: "wt-1",
      branch: "feat/review-fixes",
    },
    detail: "ready",
  });
  const wtBar = document.querySelector("[data-context-bar]")?.textContent ?? "";
  expect(wtBar).toContain("Worktree");
  expect(wtBar).toContain("feat/review-fixes");
  expect(wtBar).not.toContain("/tmp/wt-feat");
  expect(document.querySelector("[data-workspace-kind]")?.getAttribute("title")).toBe(
    "/tmp/wt-feat",
  );
});
