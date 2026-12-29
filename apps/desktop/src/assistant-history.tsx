import { Select } from "@koto/design";
import type { View } from "./access.ts";
import type { AssistantAction } from "./assistant-actions.ts";

export function AssistantHistory({
  data,
  act,
}: {
  data: NonNullable<View["assistant"]>;
  act: (action: AssistantAction) => void;
}) {
  if (!data.sessions) return null;
  return (
    <Select.Root
      value={data.sessionId ?? ""}
      onValueChange={(id) => {
        if (id) act({ kind: "selectSession", id });
      }}
    >
      <Select.Trigger aria-label="切换会话">
        <Select.Value />
        <Select.Icon />
      </Select.Trigger>
      <Select.Content>
        {data.sessions.map((s) => (
          <Select.Item key={s.sessionId} value={s.sessionId}>
            {s.title} · {new Date(s.createdAt).toLocaleString("zh-CN")}
          </Select.Item>
        ))}
      </Select.Content>
    </Select.Root>
  );
}
