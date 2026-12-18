import { Button, Dialog, Icon, Switch, TextArea } from "@koto/design";
import { isGitReviewVersion } from "@koto/protocol";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { type DiffBridge, type DiffResult, gitGesture, type WriteChange } from "./diff-access.ts";
import styles from "./diff-panel.module.css";
import { DiffReview, type ReviewState } from "./diff-review.tsx";
import type { FileTarget } from "./file-access.ts";
import { codeQuote } from "./file-panel.tsx";
import type { WorkspaceLayout } from "./layout.ts";

type Saved = NonNullable<WorkspaceLayout["review"]>;
type Snapshot = Extract<DiffResult, { kind: "summary" }>;
const empty: ReviewState = { scope: "all", split: false, pendingOnly: false, reviewed: [] };

export function DiffPanel({
  target,
  bridge,
  saved,
  save,
  append,
  onQuoteReference,
  open,
}: {
  target: FileTarget;
  bridge: DiffBridge;
  saved: Saved[];
  save: (review: Saved, scrolling?: boolean) => void;
  append: (text: string) => void;
  onQuoteReference?: (reference: string, snippet?: string) => void;
  open: (path: string) => void;
}) {
  const [current, setCurrent] = useState<Snapshot>();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [confirmation, confirm] = useState<Snapshot["summary"]["files"][number] | "commit">();
  const [message, setMessage] = useState("");
  const [stageAll, setStageAll] = useState(false);
  const [push, setPush] = useState(false);
  const generation = useRef(0);
  const handle = useRef("");
  const remember = useEffectEvent((summary: Snapshot["summary"]) => {
    const branch = summary.branch ?? "",
      baseRef = summary.baseRef ?? "";
    if (saved[0]?.branch !== branch || saved[0]?.baseRef !== baseRef)
      save(
        saved.find((item) => item.branch === branch && item.baseRef === baseRef) ?? {
          branch,
          baseRef,
          state: empty,
        },
      );
  });
  async function refresh(ref = "", write?: WriteChange) {
    const token = ++generation.current;
    setCurrent(undefined);
    confirm(undefined);
    setError("");
    setNotice("");
    if (write) {
      const result = await bridge({ ...target, ...write }).catch(() => undefined);
      if (token !== generation.current) return;
      if (result?.kind === "closed") {
        setNotice(
          write.kind === "file" ? "文件变更已更新。" : write.push ? "已提交并推送。" : "已提交。",
        );
        if (write.kind === "commit") setMessage("");
      } else
        setNotice(result?.kind === "error" ? result.message : "操作未确认，请核对分支和变更。");
    }
    const result = await bridge({ ...target, kind: "summary", ...(ref && { baseRef: ref }) }).catch(
      () => undefined,
    );
    if (token !== generation.current) {
      if (result?.kind === "summary")
        void bridge({ ...target, kind: "close", reviewId: result.reviewId }).catch(() => {});
      return;
    }
    if (result?.kind !== "summary") {
      setError("无法读取变更，请核对分支和工作目录。");
      return;
    }
    handle.current = result.reviewId;
    remember(result.summary);
    setCurrent(result);
  }
  const start = useEffectEvent(() => {
    void refresh(saved[0]?.baseRef);
  });
  useEffect(() => {
    start();
    return () => {
      generation.current++;
      if (handle.current)
        void bridge({
          sessionId: target.sessionId,
          targetKey: target.targetKey,
          scope: target.scope,
          kind: "close",
          reviewId: handle.current,
        }).catch(() => {});
    };
  }, [bridge, target.sessionId, target.targetKey, target.scope]);
  if (!current)
    return (
      <div role="status" className={styles.status}>
        {notice}
        {error ? (
          <>
            {error}
            <Button onClick={() => void refresh()}>返回工作区</Button>
          </>
        ) : (
          "正在更新变更…"
        )}
      </div>
    );
  const { summary, reviewId } = current;
  const { files, branch = "", baseRef = "" } = summary;
  const state = saved.find((item) => item.baseRef === baseRef && item.branch === branch)?.state;
  const writable =
    summary.isGitRepository && !baseRef && isGitReviewVersion(summary.workspaceVersion);
  const commitAllowed =
    writable &&
    !!branch &&
    files.length > 0 &&
    files.every((f) => f.actionVersion && f.actionVersion !== "unavailable");

  function confirmAction(label: string, write: WriteChange, disabled = false) {
    return (
      <Button
        size="sm"
        disabled={disabled}
        data-git-action={gitGesture({ ...target, ...write })}
        onClick={() => void refresh("", write)}
      >
        {label}
      </Button>
    );
  }

  function headerIconAction(
    label: string,
    icon: "circle-plus" | "circle-minus",
    write: WriteChange,
  ) {
    return (
      <Button
        size="sm"
        variant="quiet"
        className={styles.headerAction}
        aria-label={label}
        title={label}
        data-git-action={gitGesture({ ...target, ...write })}
        onClick={() => void refresh("", write)}
      >
        <Icon name={icon} size="sm" />
      </Button>
    );
  }

  return (
    <div className={styles.panel}>
      {!summary.isGitRepository ? (
        <p className={styles.status}>此目录没有 Git 仓库。</p>
      ) : (
        <>
          {!writable && !baseRef && <p className={styles.banner}>无法确认版本，仅可查看变更。</p>}
          <div className={styles.body}>
            <DiffReview
              key={reviewId}
              summary={summary}
              state={state}
              notice={notice}
              onState={(next, scrolling) => save({ baseRef, branch, state: next }, scrolling)}
              onQuote={(path, first, last, text, side) => {
                if (onQuoteReference) {
                  const range = first === last ? `${first}` : `${first}-${last}`;
                  const sideTag = side === "deletions" ? " (old)" : "";
                  onQuoteReference(`${path}:${range}${sideTag}`, text);
                } else {
                  append(codeQuote(path, first, last, text, side));
                }
              }}
              onOpen={open}
              onSelectBaseRef={(ref) => void refresh(ref)}
              onRefresh={() => void refresh(baseRef)}
              commitAllowed={commitAllowed}
              onCommit={() => {
                setStageAll(!summary.stagedCount);
                setPush(false);
                confirm("commit");
              }}
              validate={async (path, range) => {
                const result = await bridge({ ...target, kind: "validate", reviewId, path, range });
                if (result.kind !== "validated") throw Error();
              }}
              load={async (path, range, context) => {
                const result = await bridge({
                  ...target,
                  kind: "patch",
                  reviewId,
                  path,
                  range,
                  context,
                });
                if (result.kind !== "patch") throw Error();
                return result.patch;
              }}
              actions={(file) =>
                writable &&
                file.actionVersion !== "unavailable" && (
                  <>
                    {file.staged &&
                      headerIconAction("取消暂存", "circle-minus", {
                        kind: "file",
                        reviewId,
                        path: file.path,
                        action: "unstage",
                      })}
                    {file.unstaged &&
                      headerIconAction("暂存", "circle-plus", {
                        kind: "file",
                        reviewId,
                        path: file.path,
                        action: "stage",
                      })}
                    {(file.unstaged || file.staged) && !file.submodule && (
                      <Button
                        size="sm"
                        variant="quiet"
                        className={styles.headerAction}
                        aria-label="丢弃更改…"
                        title="丢弃更改…"
                        onClick={() => confirm(file)}
                      >
                        <Icon name="undo-2" size="sm" />
                      </Button>
                    )}
                  </>
                )
              }
            />
          </div>
        </>
      )}
      {confirmation && (
        <Dialog.Root
          open
          onOpenChange={(value) => {
            if (!value) confirm(undefined);
          }}
        >
          <Dialog.Content className={styles.dialog} dismissOnOutside={false}>
            <Dialog.Title>
              {confirmation === "commit" ? "确认提交" : "丢弃此文件的全部更改？"}
            </Dialog.Title>
            <Dialog.Description>
              {branch || "未选择分支"} · {summary.cwd}
            </Dialog.Description>
            {confirmation === "commit" ? (
              <>
                <TextArea
                  aria-label="提交说明"
                  placeholder="填写提交说明"
                  maxLength={16384}
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                />
                <label htmlFor="git-stage">
                  <Switch
                    id="git-stage"
                    aria-label="暂存全部变更"
                    checked={stageAll}
                    onCheckedChange={setStageAll}
                  />{" "}
                  暂存全部变更（含未跟踪的文件）
                </label>
                <label htmlFor="git-push">
                  <Switch aria-label="提交后推送" checked={push} onCheckedChange={setPush} />{" "}
                  提交后推送到远程仓库
                </label>
                <div>
                  {stageAll ? files.length : summary.stagedCount} 个文件将提交到 {branch}
                </div>
              </>
            ) : (
              <p>
                <bdi>{confirmation.path}</bdi> · 将丢弃此文件已暂存和未暂存的全部更改。
                {confirmation.previousPath ? (
                  <>
                    将移除新路径并恢复原路径 <bdi>{confirmation.previousPath}</bdi>。
                  </>
                ) : confirmation.status === "added" ? (
                  "文件将被永久删除。"
                ) : confirmation.untracked ? (
                  "将移除同名的新文件，并恢复到上次提交的版本。"
                ) : (
                  "文件将恢复到上次提交的版本。"
                )}
                此操作无法撤销。
              </p>
            )}
            <div className={styles.dialogActions}>
              <Dialog.Close asChild>
                <Button>取消</Button>
              </Dialog.Close>
              {confirmation === "commit"
                ? confirmAction(
                    push ? "确认提交并推送" : "确认提交",
                    { kind: "commit", message, stageAll, push, reviewId, confirmed: true },
                    !message.trim() || (!stageAll && !summary.stagedCount),
                  )
                : confirmAction("确认丢弃", {
                    kind: "file",
                    path: confirmation.path,
                    reviewId,
                    action: "discard",
                    confirmed: true,
                  })}
            </div>
          </Dialog.Content>
        </Dialog.Root>
      )}
    </div>
  );
}
