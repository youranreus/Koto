import { useLayoutEffect, useRef, useState } from "react";
import type { DesktopBridge } from "./access.ts";
import { settingsGesture } from "./settings-access.ts";

export function useAssistantName(
  bridge: DesktopBridge,
  targetKey: string,
  current: string,
  onToast: ((toast: { message: string; tone?: "default" | "danger" }) => void) | undefined,
) {
  const [draft, setDraft] = useState<string>();
  const [submitted, setSubmitted] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const ref = useRef<HTMLInputElement>(null);
  const editing = draft !== undefined;
  useLayoutEffect(() => {
    if (editing) ref.current?.focus({ preventScroll: true });
  }, [editing]);
  // IPC may acknowledge a write before the matching workspace snapshot arrives.
  useLayoutEffect(() => {
    if (!saving && submitted === current) setSubmitted(undefined);
  }, [current, submitted, saving]);
  const name = submitted ?? current;
  const request = {
    kind: "updateAssistant",
    targetKey,
    patch: { displayName: draft?.trim() ?? "" },
  } as const;
  async function commit() {
    const next = request.patch.displayName;
    setDraft(undefined);
    if (!next || next === name || saving) return;
    setSubmitted(next);
    setSaving(true);
    try {
      const result = await bridge.settings?.(request);
      if (!result || !("assistant" in result) || result.assistant.displayName !== next)
        throw Error();
      onToast?.({ message: "已更新助理名称" });
    } catch {
      setSubmitted(undefined);
      const message = "名称未保存，请检查 Hub 连接后重试";
      if (onToast) onToast({ message, tone: "danger" });
      else setError(message);
    } finally {
      setSaving(false);
    }
  }
  return {
    name,
    saving,
    error,
    editing,
    edit() {
      if (!saving) {
        setError("");
        setDraft(name);
      }
    },
    input: (className: string, label: string) => (
      <input
        ref={ref}
        type="text"
        className={className}
        aria-label={label}
        maxLength={128}
        value={draft ?? ""}
        data-settings-action={settingsGesture(request)}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => void commit()}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Enter") {
            e.preventDefault();
            e.currentTarget.blur();
          }
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            setDraft(undefined);
          }
        }}
      />
    ),
  };
}
