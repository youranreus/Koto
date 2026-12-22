import { useState } from "react";
import { ComposerEditor, DesignProvider } from "../src/index.tsx";
export default { title: "Composer" };
function Example({ name }: { name: string }) {
  const [value, set] = useState("");
  const [sent, send] = useState("");
  return (
    <>
      <ComposerEditor
        value={value}
        label={name}
        placeholder="输入消息"
        onChange={set}
        onSubmit={() => {
          send(value);
          set("");
        }}
        complete={async ({ kind }) =>
          kind === "file"
            ? [{ label: "app.ts", token: "[app.ts](src/app.ts)" }]
            : [{ label: "test", token: "$test" }]
        }
      />
      <output data-testid={name}>{sent}</output>
    </>
  );
}
export function Both() {
  return (
    <DesignProvider>
      <div style={{ paddingTop: "30vh" }}>
        <Example name="编码" />
        <Example name="助理" />
      </div>
    </DesignProvider>
  );
}

export function Restored() {
  const [names, load] = useState<string[]>([]);
  const [value, set] = useState("$PATH $ns:review [file.md](src/file.md)");
  return (
    <DesignProvider>
      <ComposerEditor
        label="恢复消息"
        placeholder="输入消息"
        value={value}
        skillNames={names}
        onChange={set}
        onSubmit={() => {}}
      />
      <button type="button" onClick={() => load(["ns:review", "lint"])}>
        加载技能
      </button>
    </DesignProvider>
  );
}

const INLINE_SKILL_NAMES = ["review"] as const;
const INLINE_SKILLS = new Map([["review", "Code Review"]]);

export function InlineMentions() {
  const [value, set] = useState("");
  const [sent, send] = useState("");
  return (
    <DesignProvider>
      <div style={{ marginTop: "30vh", position: "relative" }}>
        <ComposerEditor
          inline
          modEnter
          value={value}
          label="内联输入"
          placeholder="输入消息"
          skillNames={INLINE_SKILL_NAMES}
          inlineSkills={INLINE_SKILLS}
          onChange={set}
          onSubmit={() => {
            send(value);
            set("");
          }}
          complete={async ({ kind }) => {
            if (kind === "file") {
              return [
                { kind: "directory", label: "src/", token: "[src/](src/)", detail: "src/" },
                { kind: "file", label: "app.ts", token: "[app.ts](src/app.ts)", detail: "src" },
              ];
            }
            if (kind === "skill") {
              return [
                { kind: "skill", label: "Code Review", token: "$review", detail: "审查代码" },
              ];
            }
            return [
              { kind: "command", label: "/compact", token: "/compact", detail: "压缩上下文" },
            ];
          }}
        />
        <button type="button" onClick={() => set(sent)}>
          恢复草稿
        </button>
        <output data-testid="inline-sent">{sent}</output>
      </div>
    </DesignProvider>
  );
}
