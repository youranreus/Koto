import { type ReactNode, useState } from "react";
import { CopyButton, Markdown, type ReadingActions } from "./markdown.tsx";
import styles from "./reader.module.css";
import { useReadingWindow } from "./reading-window.ts";
import { Icon } from "./widgets.tsx";

export type TranscriptRow = {
  id: string;
  kind: "user" | "assistant" | "step";
  text: string;
  title?: string;
  status?: "running" | "success" | "failed" | "pending";
  extra?: ReactNode;
  actions?: ReactNode;
  timestamp?: number;
};
type TranscriptProps = ReadingActions & {
  rows: readonly TranscriptRow[];
  mode: "coding" | "assistant";
};
function Step({
  row,
  manual,
  setOpen,
  ...actions
}: {
  row: TranscriptRow;
  manual: boolean | undefined;
  setOpen: (value: boolean) => void;
} & ReadingActions) {
  const open = manual ?? row.status !== "success";
  return (
    <div className={styles.step} data-state={row.status}>
      <button type="button" data-kind="step" aria-expanded={open} onClick={() => setOpen(!open)}>
        {row.title ?? (row.text.split("\n")[0] || "执行步骤")}
        <Icon name={open ? "chevron-down" : "chevron-right"} size="xs" />
      </button>
      {open && (
        <section
          aria-label="步骤详情"
          className={styles.details}
          onPointerDown={() => setOpen(true)}
          onWheel={() => setOpen(true)}
          onFocus={() => setOpen(true)}
        >
          <Markdown text={row.text} {...actions} />
        </section>
      )}
    </div>
  );
}

export function Transcript({ rows, mode, ...actions }: TranscriptProps) {
  const [choices, setChoices] = useState(new Map<string, boolean>());
  const win = useReadingWindow(rows);
  return (
    <div className={styles.transcript} data-mode={mode}>
      <section
        ref={win.ref}
        onScroll={win.onScroll}
        onPointerDown={win.onPointerDown}
        onCopy={win.onCopy}
        aria-label="消息记录"
        className={styles.viewport}
      >
        <div className={styles.track} style={{ height: win.size }}>
          {win.positions.map(({ index, start }) => {
            const source = rows[index];
            if (!source) return null;
            const text = win.selection.get(source.id);
            const row = text === undefined ? source : { ...source, text };
            const group = mode === "assistant" && row.kind === rows[index - 1]?.kind;
            return (
              <div
                key={row.id}
                ref={win.measure}
                data-index={index}
                style={
                  win.size === undefined
                    ? undefined
                    : { position: "absolute", insetInline: 0, top: start }
                }
                data-row={row.kind}
                data-message-id={row.id}
                data-grouped={group}
                className={styles.row}
              >
                <div className={styles.message}>
                  {row.kind === "step" ? (
                    <Step
                      row={row}
                      manual={text !== undefined ? true : choices.get(row.id)}
                      setOpen={(value) =>
                        setChoices((prev) =>
                          prev.get(row.id) === value ? prev : new Map(prev).set(row.id, value),
                        )
                      }
                      {...actions}
                    />
                  ) : (
                    <div data-kind={row.kind}>
                      <Markdown text={row.text} {...actions} />
                    </div>
                  )}
                  {row.extra}
                </div>
                <div className={styles.actions}>
                  {row.kind === "assistant" && row.text && row.status !== "running" && (
                    <CopyButton label="复制回复" text={row.text} onCopy={actions.onCopy} />
                  )}
                  {row.timestamp !== undefined && (
                    <time title={new Date(row.timestamp).toLocaleString("zh-CN")}>
                      {new Date(row.timestamp).toLocaleTimeString("zh-CN", {
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </time>
                  )}
                  {row.actions}
                </div>
              </div>
            );
          })}
        </div>
      </section>
      {!win.follow && (
        <button type="button" className={styles.back} onClick={win.back}>
          回到底部
        </button>
      )}
    </div>
  );
}
