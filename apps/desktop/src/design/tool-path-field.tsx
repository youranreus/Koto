import { Button, Icon, Input } from "@koto/design";
import { useState } from "react";
import { settingsGesture } from "../settings-access.ts";

type PathKind = "cliPath" | "homeDir";
export type PickToolPath = (field: PathKind) => Promise<string | null>;

function compact(path: string, home?: string) {
  const short = home && path.startsWith(home + "/") ? "~" + path.slice(home.length) : path;
  return short.length > 48 ? `${short.slice(0, 17)}…${short.slice(-28)}` : short;
}

export function ToolPathField({
  id,
  label,
  field,
  saved,
  detected,
  placeholder,
  disabled,
  gesture,
  targetKey,
  home,
  pick,
  save,
  copy,
  onPickError,
}: {
  id: string;
  label: string;
  field: PathKind;
  saved: string;
  detected: string | undefined;
  placeholder: string;
  disabled: boolean;
  gesture: string | undefined;
  targetKey: string | undefined;
  home: string | undefined;
  pick: PickToolPath | undefined;
  save: (value: string) => Promise<boolean>;
  copy: (path: string) => void;
  onPickError: () => void;
}) {
  const [edit, setEdit] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const path = picked ?? (saved || detected || "");
  async function commit(value: string) {
    const next = value.trim();
    setEdit(null);
    if (saved === next) {
      setPicked(null);
      return;
    }
    setSaving(true);
    try {
      if (await save(next)) setPicked(null);
    } finally {
      setSaving(false);
    }
  }
  return (
    <div className="row harnessPathRow" data-harness-home-field={field === "homeDir" || undefined}>
      <div className="harnessPathTitle">
        <label htmlFor={id}>{label}</label>
        <small>{picked !== null ? "待应用" : saved ? "自定义" : "自动检测"}</small>
      </div>
      <div className="harnessPathControl">
        <Input
          id={id}
          data-settings-action={gesture}
          title={path}
          value={edit ?? compact(path, home)}
          placeholder={detected || placeholder}
          disabled={disabled || saving}
          readOnly={picked !== null}
          data-escape-clears={edit !== null || picked !== null ? "true" : undefined}
          onFocus={() => {
            if (picked === null) setEdit(saved);
          }}
          onChange={(e) => setEdit(e.target.value)}
          onBlur={() => {
            if (edit !== null) void commit(edit);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Escape") {
              e.stopPropagation();
              e.preventDefault();
              setEdit(saved);
              setPicked(null);
            } else if (e.key === "Enter") {
              e.preventDefault();
              if (picked !== null) void commit(picked);
              else e.currentTarget.blur();
            }
          }}
        />
        {picked !== null ? (
          <>
            <Button size="sm" variant="ghost" disabled={saving} onClick={() => setPicked(null)}>
              取消
            </Button>
            <Button
              size="sm"
              variant="secondary"
              data-settings-action={gesture}
              disabled={disabled || saving}
              onClick={() => void commit(picked)}
            >
              应用
            </Button>
          </>
        ) : (
          <>
            {saved && (
              <Button
                size="sm"
                variant="ghost"
                data-settings-action={gesture}
                disabled={disabled || saving}
                onClick={() => void commit("")}
              >
                恢复自动
              </Button>
            )}
            {path && (
              <Button
                size="sm"
                shape="square"
                variant="ghost"
                aria-label={`复制${label}`}
                title="复制路径"
                onClick={() => copy(path)}
              >
                <Icon name="copy" />
              </Button>
            )}
            {pick && targetKey && (
              <Button
                size="sm"
                shape="square"
                variant="ghost"
                aria-label={`选择${label}`}
                title={field === "homeDir" ? "选择目录" : "选择文件"}
                disabled={disabled || saving}
                data-settings-action={settingsGesture({ targetKey, kind: "pickToolPath", field })}
                onClick={async () => {
                  try {
                    const next = await pick(field);
                    if (next) setPicked(next);
                  } catch {
                    onPickError();
                  }
                }}
              >
                <Icon name="folder-open" />
              </Button>
            )}
          </>
        )}
      </div>
    </div>
  );
}
