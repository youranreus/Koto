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
