import type { Meta } from "@storybook/react-vite";
import { useState } from "react";
import { DesignProvider, Markdown, Transcript } from "../src/index.tsx";

const meta: Meta = {
  title: "Reader",
  decorators: [
    (Story) => (
      <DesignProvider>
        <Story />
      </DesignProvider>
    ),
  ],
  parameters: { layout: "fullscreen" },
};
export default meta;
export function Document() {
  const [copy, setCopy] = useState("");
  return (
    <article>
      <Markdown
        text={
          '~~旧条目~~\n\n|工作|\n|---|\n|校验|\n\n![图](https://example.org/private.png) [链接](https://example.org) <iframe src="https://example.org"></iframe>\n\n```ts\nconst value = 1\n```'
        }
        onCopy={async (text) => setCopy(text)}
      />
      <output>{copy}</output>
    </article>
  );
}

export function Steps() {
  const [done, finish] = useState(false);
  const status = done ? "success" : "running";
  return (
    <div style={{ height: 480 }}>
      <button type="button" onClick={() => finish(true)}>
        完成
      </button>
      <Transcript
        mode="coding"
        rows={[
          { kind: "user", text: "帮我核对今天的修改", id: "in" },
          { kind: "step", title: "读取目录", text: "查看应用与测试目录", status, id: "list" },
          { kind: "step", title: "运行检查", text: "检查工作区修改", status, id: "test" },
          { kind: "step", title: "检查失败", text: "权限不足", status: "failed", id: "fail" },
          { kind: "step", title: "等待审批", text: "请确认操作", status: "pending", id: "pending" },
          {
            kind: "assistant",
            text: "测试还在进行，先列出 **已检查** 的部分。\n\n```ts\nconst ready = true",
            id: "out",
          },
        ]}
      />
    </div>
  );
}
export function History() {
  const [history, prepend] = useState(false);
  const [preview, show] = useState(false);
  const [tick, append] = useState(0);
  const [copy, setCopy] = useState("");
  const rows = Array.from({ length: history ? 320 : 300 }, (_, i) => {
    const n = i - (history ? 20 : 0);
    return {
      kind: "assistant" as const,
      id: `row-${n}`,
      text: `消息 ${n} 的正文${n === 299 ? "\n流式片段".repeat(tick * 10) : ""}`,
      extra:
        preview && n % 2 === 0 ? (
          <>
            {n === 278 && <Markdown text={"```ts\nconst loaded = true\n```"} />}
            <img
              width={96}
              height={72}
              src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2ioAAAAASUVORK5CYII="
              alt="附件预览"
            />
          </>
        ) : null,
    };
  });
  return (
    <>
      <button type="button" onClick={() => prepend(true)}>
        补入历史
      </button>
      <button type="button" onClick={() => show(true)}>
        显示图片
      </button>
      <button type="button" onClick={() => append((n) => n + 1)}>
        追加
      </button>
      <div style={{ height: 380 }}>
        <Transcript rows={rows} mode="assistant" onCopy={async (value) => setCopy(value)} />
      </div>
      <output>{copy}</output>
    </>
  );
}

export function Conversation() {
  const [copied, setCopy] = useState("");
  const rows = [
    {
      id: "query",
      kind: "user" as const,
      text: "可以帮我看看今天的改动吗？",
      extra: <small>任务清单.md</small>,
    },
    {
      id: "read",
      kind: "step" as const,
      title: "读取文件",
      text: "任务清单.md",
      status: "success" as const,
    },
    {
      id: "summary",
      kind: "assistant" as const,
      text: "**两项变更**已完成，清单已更新。",
      extra: <small>修改了 1 个文件</small>,
    },
    {
      id: "detail",
      kind: "assistant" as const,
      text: "\n\n```diff\n- 核对清单\n+ 清单已核对\n```",
    },
    { id: "more", kind: "assistant" as const, text: " done", status: "running" as const },
  ];
  return (
    <>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", height: 540 }}>
        {(["coding", "assistant"] as const).map((mode) => (
          <Transcript key={mode} mode={mode} rows={rows} onCopy={async (value) => setCopy(value)} />
        ))}
      </div>
      <output>{copied}</output>
    </>
  );
}

export function Sources() {
  const [url, setUrl] = useState("");
  return (
    <div style={{ height: 480 }}>
      <Transcript
        mode="coding"
        skillNames={["lint"]}
        onLink={setUrl}
        rows={[
          { id: "entity", kind: "user", text: "A &amp; B" },
          { id: "escaped", kind: "assistant", text: "C \\* D" },
          { id: "src", kind: "user", text: "请参考 **示例** [app.ts](src/app.ts) $lint $PATH" },
          { id: "dst", kind: "assistant", text: "还有 [文档](https://example.org/doc) 和注释" },
          {
            id: "escape",
            kind: "assistant",
            text: "[越界](%2e%2e/private) [非法](javascript:foo)",
          },
        ]}
      />
      <output>{url}</output>
    </div>
  );
}

export function BigBlock() {
  return (
    <Markdown
      text={
        "\n```ts\n//" +
        "x".repeat(65537) +
        "\nconst sample = 2;\n```\n\n```ts\nconst ready = 1;\n```"
      }
    />
  );
}

export function Finalize() {
  const [done, finish] = useState(false);
  return (
    <div style={{ height: 480 }}>
      <button type="button" onClick={() => finish(true)}>
        收到正式回复
      </button>
      <Transcript
        mode="coding"
        rows={
          done
            ? [{ id: "answer", kind: "assistant", text: "合并后的正文" }]
            : [
                { id: "start", kind: "assistant", text: "开始的内容" },
                { id: "tail", kind: "assistant", text: "后续的内容" },
              ]
        }
      />
    </div>
  );
}

export function InlineLinks() {
  const [link, open] = useState("");
  return (
    <article>
      <Markdown
        text="`src/a.ts:42` [文件](src/a.ts:42) [链接](https://example.org)"
        onLink={open}
      />
      <output>{link}</output>
    </article>
  );
}
