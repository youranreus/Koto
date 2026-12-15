import { Button, ChoiceGroup, TextArea } from "@koto/design";
import { useState } from "react";
import styles from "./onboarding.module.css";
import type { OnboardingProps } from "./onboarding-types.ts";
import { maxPastes, pasteLimit, pasteSize, pasteThreshold } from "./paste.ts";

interface Draft {
  pastedTexts?: string[] | undefined;
  prompt: string;
  harnessId?: string;
  model?: string;
}

export function Onboarding(props: OnboardingProps) {
  const { view, busy } = props;
  const [later, setLater] = useState(false);
  const [drafts, setDrafts] = useState(new Map<string, Draft>());
  const project = view.projects.find((item) => item.id === view.projectId);
  const draft = project ? (drafts.get(project.id) ?? view.failed) : undefined;
  const update = (next: Draft) => {
    if (project) setDrafts((current) => new Map(current).set(project.id, next));
  };
  const hasSession = Boolean(
    view.failed?.created || view.session || view.pending || view.detail !== "idle",
  );
  const editor = project && view.connected && !view.pending && (
    <Composer
      key={project.id}
      {...props}
      draft={draft ?? { prompt: "" }}
      projectId={project.id}
      update={update}
    />
  );
  return (
    <section className={styles.layout}>
      <aside className={styles.sidebar}>{props.status}</aside>
      <div className={styles.lane}>
        {props.error && (
          <p role="alert" className={styles.error}>
            {props.error}
          </p>
        )}
        {!view.connected &&
          !hasSession &&
          (later ? (
            <Button onClick={() => setLater(false)}>继续设置</Button>
          ) : (
            <>
              <h2>在这台 Mac 上开始</h2>
              <p>连接本机后台服务，选择项目文件夹后即可新建会话。</p>
              <div className={styles.actions}>
                <Button variant="primary" disabled={busy} onClick={props.onConnect}>
                  连接本机
                </Button>
                {props.onEnable && (
                  <Button disabled={busy} onClick={props.onEnable}>
                    启用本机后台服务
                  </Button>
                )}
                <Button variant="quiet" disabled={busy} onClick={() => setLater(true)}>
                  稍后设置
                </Button>
              </div>
            </>
          ))}
        {hasSession ? (
          <>
            <Transcript {...props} />
            {view.failed && !view.pending && (
              <>
                <p role="status">首条消息未发送，草稿已保留。</p>
                {editor}
              </>
            )}
          </>
        ) : (
          view.connected && (
            <>
              <h2>选择项目</h2>
              <ChoiceGroup.Root
                aria-label="项目"
                value={project?.id ?? ""}
                onValueChange={props.onSelectProject}
                disabled={busy}
              >
                {view.projects.map((item) => (
                  <ChoiceGroup.Item
                    key={item.id}
                    value={item.id}
                    title={item.path}
                    aria-label={`${item.name} ${item.path}`}
                  >
                    {item.name}
                  </ChoiceGroup.Item>
                ))}
              </ChoiceGroup.Root>
              <Button onClick={props.onAddProject} disabled={busy}>
                添加项目文件夹
              </Button>
              {project && (
                <>
                  <p className={styles.directory}>
                    工作目录 <bdi>{project.path}</bdi>
                  </p>
                  {editor}
                </>
              )}
            </>
          )
        )}
      </div>
    </section>
  );
}

function Composer({
  view,
  draft,
  projectId,
  update,
  busy,
  onSend,
}: OnboardingProps & {
  draft: Draft;
  projectId: string;
  update: (next: Draft) => void;
}) {
  const harness = view.harnesses.find((item) => item.id === draft.harnessId && !item.unavailable);
  const model = draft.model;
  const [pasteError, setPasteError] = useState("");
  const pastedTexts = draft.pastedTexts ?? [];
  const ready =
    !busy &&
    (!view.failed?.created || view.detail === "ready") &&
    harness &&
    (draft.prompt.trim() || pastedTexts.length > 0) &&
    (!model || harness.models.some((item) => item.id === model));
  function submit() {
    if (ready && harness)
      onSend({
        projectId,
        harnessId: harness.id,
        ...(model ? { model } : {}),
        prompt: draft.prompt,
        ...(pastedTexts.length ? { pastedTexts } : {}),
      });
  }
  return (
    <>
      <h3>智能体</h3>
      <ChoiceGroup.Root
        aria-label="智能体"
        value={harness?.id ?? ""}
        disabled={busy || view.failed?.created}
        onValueChange={(harnessId) => update({ prompt: draft.prompt, pastedTexts, harnessId })}
      >
        {view.harnesses.map((item) => (
          <ChoiceGroup.Item key={item.id} value={item.id} disabled={Boolean(item.unavailable)}>
            {item.name}
            {item.unavailable && ` · ${item.unavailable}`}
          </ChoiceGroup.Item>
        ))}
      </ChoiceGroup.Root>
      {view.harnesses.length === 0 && <p>没有可用的智能体，请先安装并登录。</p>}
      {harness && (
        <>
          <h3>模型</h3>
          <ChoiceGroup.Root
            aria-label="模型"
            value={model ?? ""}
            disabled={busy || view.failed?.created}
            onValueChange={(id) =>
              update({
                prompt: draft.prompt,
                pastedTexts,
                harnessId: harness.id,
                ...(id ? { model: id } : {}),
              })
            }
          >
            <ChoiceGroup.Item value="">默认</ChoiceGroup.Item>
            {harness.models.map((item) => (
              <ChoiceGroup.Item key={item.id} value={item.id}>
                {item.name}
              </ChoiceGroup.Item>
            ))}
          </ChoiceGroup.Root>
        </>
      )}
      <div className={styles.composer}>
        {pastedTexts.length > 0 && (
          <ul className={styles.pastes} aria-label="附件">
            {pastedTexts.map((text, index) => {
              const filename = `粘贴的文本-${index + 1}.txt`;
              return (
                <li key={filename}>
                  <span>
                    {filename} · {text.slice(0, 18)}…
                  </span>
                  <Button
                    variant="quiet"
                    size="sm"
                    disabled={busy}
                    aria-label={`移除${filename}`}
                    onClick={() => {
                      update({ ...draft, pastedTexts: pastedTexts.filter((_, i) => i !== index) });
                      setPasteError("");
                    }}
                  >
                    移除
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
        {pasteError && (
          <p role="alert" className={styles.error}>
            {pasteError}
          </p>
        )}
        <TextArea
          aria-label="首条消息"
          rows={3}
          placeholder="希望在这个项目里完成什么？"
          disabled={busy}
          value={draft.prompt}
          onChange={(event) => update({ ...draft, prompt: event.target.value })}
          onPaste={(event) => {
            const text = event.clipboardData.getData("text/plain");
            const size = pasteSize(text);
            setPasteError("");
            if (size <= pasteThreshold) return;
            event.preventDefault();
            if (size > pasteLimit) setPasteError("粘贴的文本超过 10 MiB，请缩短后再试。");
            else if (pastedTexts.length >= maxPastes)
              setPasteError("每条消息最多添加 5 个附件，请先移除部分附件。");
            else update({ ...draft, pastedTexts: [...pastedTexts, text] });
          }}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              !event.shiftKey &&
              !event.altKey &&
              !event.ctrlKey &&
              !event.nativeEvent.isComposing &&
              event.nativeEvent.keyCode !== 229
            ) {
              event.preventDefault();
              if (!event.repeat) submit();
            }
          }}
        />
        <Button variant="primary" disabled={!ready} onClick={submit}>
          发送
        </Button>
      </div>
    </>
  );
}

function Transcript({ view, busy, onRefresh, onConnect }: OnboardingProps) {
  return (
    <>
      <h2>{view.session?.title || "新建会话"}</h2>
      {view.session && (
        <p className={styles.directory}>
          工作目录 <bdi>{view.session.cwd}</bdi>
        </p>
      )}
      {!view.connected && (
        <div className={styles.actions}>
          <span>本机已断开，当前只能阅读</span>
          <Button onClick={onConnect} disabled={busy}>
            重新连接
          </Button>
        </div>
      )}
      <article aria-label="会话消息" className={styles.transcript}>
        {view.rows.map((row) => (
          <p data-kind={row.kind} key={row.id}>
            {row.text}
          </p>
        ))}
      </article>
      {view.pending && <p role="status">消息正在等待确认，请勿重复发送。</p>}
      {view.detail === "loading" && <p role="status">正在加载会话…</p>}
      {view.detail === "failed" && (
        <>
          <p role="status">会话已创建，暂时无法加载详情。</p>
          <Button disabled={!view.connected || busy} onClick={onRefresh}>
            重新加载
          </Button>
        </>
      )}
    </>
  );
}
