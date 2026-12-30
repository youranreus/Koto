import { Button, Dialog, Icon, Select } from "@koto/design";
import type { MindAvatar, MindBindingStatus } from "@koto/protocol";
import { EXPRESSIONS, MATERIALS, SHAPES } from "@meowsora/bloub-react";
import { useContext, useEffect, useRef, useState } from "react";
import type { DesktopBridge } from "../access.ts";
import { settingsGesture } from "../settings-access.ts";
import { AssistantAvatar, AVATAR_COLOR_OPTIONS, loadColor } from "./assistant-avatar.tsx";
import { AvatarColorPicker } from "./avatar-color-picker.tsx";
import { center, poster, prepareUpload, readUpload } from "./avatar-image.ts";
import { AvatarContext, type Mood, moods } from "./avatar-state.tsx";

const defaults: MindAvatar = {
  mode: "robot",
  shell: "cream",
  design: { shape: "cloud", material: "flat", color: "#92b9ef", expression: "natural" },
};
const modes = { robot: "原生头像", create: "创作头像", upload: "上传头像" };
const shapes = Object.fromEntries(
  SHAPES.map(({ id }, i) => [
    id,
    "圆形 三角 菱形 圆角方形 胶囊 六边形 鹅卵石 云朵 水滴 幽灵 星芒 五边形 章鱼 花朵".split(" ")[
      i
    ] ?? id,
  ]),
);
const expressions = Object.fromEntries(
  EXPRESSIONS.map(({ id }, i) => [
    id,
    "自然 专注 好奇 犹豫 微笑 惊讶 担心 坚定 困倦".split(" ")[i] ?? id,
  ]),
);
const materials = { flat: "平面", plush: "毛绒", sticker: "贴纸", matrix: "矩阵" };
function random<T>(items: readonly T[]) {
  return items[Math.floor(Math.random() * items.length)]!;
}
function Choice({
  title,
  value,
  options,
  change,
}: {
  title: string;
  value: string;
  options: Record<string, string>;
  change: (value: string) => void;
}) {
  return (
    <div className="paField">
      <span>{title}</span>
      <Select.Root value={value} onValueChange={change}>
        <Select.Trigger aria-label={title}>
          <Select.Value />
          <Select.Icon />
        </Select.Trigger>
        <Select.Content>
          {Object.entries(options).map(([id, label]) => (
            <Select.Item key={id} value={id}>
              {label}
            </Select.Item>
          ))}
        </Select.Content>
      </Select.Root>
    </div>
  );
}
type Props = {
  bridge: DesktopBridge;
  targetKey: string;
  binding: MindBindingStatus | undefined;
  size: number;
};
export function AvatarEditor(props: Props) {
  const { binding, size } = props;
  const [open, setOpen] = useState(false);
  const { appearance } = useContext(AvatarContext);
  const loading = !!binding?.avatarRevision && !appearance;
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger asChild>
        <button
          type="button"
          disabled={!binding?.bindingId || loading}
          className="assistantPhoto m7AvatarTrigger"
          aria-label="更换头像"
          title={loading ? "正在加载头像" : "更换头像"}
          data-assistant-avatar-trigger="true"
        >
          <AssistantAvatar size={size} avatar={binding?.avatar} />
          <span className="m7AvatarTriggerOverlay" aria-hidden="true">
            <Icon name="pencil" size="xs" />
          </span>
        </button>
      </Dialog.Trigger>
      {open && binding?.bindingId && (
        <Editor
          key={binding.bindingId}
          {...props}
          bindingId={binding.bindingId}
          close={() => setOpen(false)}
        />
      )}
    </Dialog.Root>
  );
}
function Editor({
  bridge,
  targetKey,
  binding,
  bindingId,
  close,
}: Props & { bindingId: string; close: () => void }) {
  const { appearance } = useContext(AvatarContext);
  const [draft, setDraft] = useState<MindAvatar>(
    () =>
      appearance ?? {
        ...defaults,
        shell: loadColor(),
        ...(binding?.avatar ? { mode: "upload", upload: { rows: 1, image: binding.avatar } } : {}),
      },
  );
  const [mood, setMood] = useState<Mood>("idle");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [pets, setPets] = useState<{ id: string; name: string }[]>();
  const [source, setSource] = useState<Awaited<ReturnType<typeof readUpload>>>();
  const [crop, setCrop] = useState(center);
  const [preview, setPreview] = useState<{ draft: MindAvatar; image: string }>();
  const [stage, setStage] = useState<HTMLDivElement | null>(null);
  const picker = useRef<HTMLInputElement>(null),
    folder = useRef<HTMLInputElement>(null);
  const { mode, design } = draft;
  const patch = (value: Partial<MindAvatar["design"]>) =>
    setDraft({ ...draft, design: { ...design, ...value } });
  useEffect(() => () => source?.bitmap.close(), [source]);
  useEffect(() => {
    if (!stage || (!draft.upload && draft.mode === "upload")) return;
    let stale = false;
    setError("");
    const timer = setTimeout(() => {
      poster(draft, stage).then(
        (image) => {
          if (!stale) setPreview({ draft, image });
        },
        () => {
          if (!stale) setError("无法生成头像预览，请重新选择");
        },
      );
    }, 180);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [draft, stage]);
  async function choose(files: File[]) {
    if (!files.length) return;
    setBusy(true);
    try {
      const next = await readUpload(files);
      let upload: NonNullable<MindAvatar["upload"]>;
      try {
        upload = prepareUpload(next, center);
      } catch (error) {
        next.bitmap.close();
        throw error;
      }
      setCrop(center);
      setSource(next);
      setDraft((old) => ({ ...old, mode: "upload", upload }));
    } catch {
      setError("无法导入。请选择 12 MB 以内的图片，或包含有效雪碧图的 Codex 宠物。");
    } finally {
      setBusy(false);
    }
  }
  const list = { kind: "petList", targetKey } as const;
  const request = {
    kind: "updateAssistant",
    targetKey,
    patch: { bindingId, avatar: preview?.image ?? null, appearance: draft },
  } as const;
  const ready = preview?.draft === draft;
  async function save() {
    setBusy(true);
    try {
      const result = await bridge.settings?.(request);
      if (!result || !("assistant" in result)) throw Error();
      close();
    } catch {
      setError("未能保存头像，请检查连接和服务版本后重试");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog.Content className="paEditor" dismissOnOutside={false}>
      <Dialog.Title>自定义头像</Dialog.Title>
      <div className="paStage">
        {mode === "upload" && !draft.upload ? (
          <div className="paEmpty">
            <strong>选择图片或 Codex 宠物</strong>
            <small>支持 JPG、PNG、WebP 和宠物雪碧图</small>
          </div>
        ) : (
          <AssistantAvatar key={mood} size={128} mood={mood} appearance={draft} />
        )}
        <div ref={setStage} className="paPoster" aria-hidden="true">
          {!ready && mode !== "upload" && (
            <AssistantAvatar size={128} mood="idle" appearance={draft} still />
          )}
        </div>
      </div>
      <Choice title="预览状态" value={mood} options={moods} change={(v) => setMood(v as Mood)} />
      <div className="paModes">
        {(Object.keys(modes) as MindAvatar["mode"][]).map((id) => (
          <Button
            key={id}
            size="sm"
            disabled={busy}
            aria-pressed={id === mode}
            variant="ghost"
            onClick={() => setDraft({ ...draft, mode: id })}
          >
            {modes[id]}
          </Button>
        ))}
      </div>
      {mode === "create" && (
        <>
          <Choice
            title="外形"
            value={design.shape}
            options={shapes}
            change={(shape) => patch({ shape })}
          />
          <Choice
            title="材质"
            value={design.material}
            options={materials}
            change={(material) => patch({ material: material as typeof design.material })}
          />
          <Choice
            title="表情"
            value={design.expression}
            options={expressions}
            change={(expression) => patch({ expression })}
          />
          <div className="paField">
            <Button
              size="sm"
              onClick={() =>
                patch({
                  shape: random(SHAPES).id,
                  material: random(MATERIALS),
                  expression: random(EXPRESSIONS).id,
                  color: random(AVATAR_COLOR_OPTIONS).fill,
                })
              }
            >
              随机外观
            </Button>
            <AvatarColorPicker value={design.color} onChange={(color) => patch({ color })} />
          </div>
        </>
      )}
      {mode !== "upload" ? (
        <div className="paSwatches">
          {AVATAR_COLOR_OPTIONS.map((item) => (
            <button
              type="button"
              key={item.id}
              style={{ backgroundColor: item.fill }}
              title={item.label}
              aria-label={item.label}
              aria-pressed={mode === "robot" ? draft.shell === item.id : design.color === item.fill}
              onClick={() =>
                mode === "robot"
                  ? setDraft({ ...draft, shell: item.id })
                  : patch({ color: item.fill })
              }
            />
          ))}
        </div>
      ) : (
        <>
          <input
            hidden
            type="file"
            ref={picker}
            accept="image/png,image/jpeg,image/webp,.zip"
            onChange={(e) => {
              void choose(Array.from(e.target.files ?? []));
              e.target.value = "";
            }}
          />
          <input
            hidden
            type="file"
            ref={folder}
            {...{ webkitdirectory: "" }}
            onChange={(e) => {
              void choose(Array.from(e.target.files ?? []));
              e.target.value = "";
            }}
          />
          <div className="paImports">
            <Button size="sm" disabled={busy} onClick={() => picker.current?.click()}>
              <Icon name="image" size="lg" />
              图片或 ZIP
            </Button>
            <Button size="sm" disabled={busy} onClick={() => folder.current?.click()}>
              <Icon name="folder" size="lg" />
              宠物文件夹
            </Button>
            <Button
              size="sm"
              disabled={busy}
              data-settings-action={settingsGesture(list)}
              onClick={async () => {
                try {
                  const r = await bridge.settings?.(list);
                  if (r && "pets" in r) setPets(r.pets);
                } catch {
                  setError("无法读取本机宠物");
                }
              }}
            >
              <Icon name="monitor" size="lg" />
              本机宠物
            </Button>
          </div>
          {pets?.length === 0 && <small>未找到本机 Codex 宠物</small>}
          {pets?.map((pet) => {
            const input = { kind: "petImport", targetKey, id: pet.id } as const;
            return (
              <Button
                size="sm"
                key={pet.id}
                disabled={busy}
                data-settings-action={settingsGesture(input)}
                onClick={async () => {
                  setBusy(true);
                  try {
                    const r = await bridge.settings?.(input);
                    if (!r || !("sheet" in r)) throw Error();
                    await choose([new File([new Uint8Array(r.sheet)], "pet.webp")]);
                    setPets(undefined);
                  } catch {
                    setError("无法导入这个宠物");
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                {pet.name}
              </Button>
            );
          })}
          {source?.rows === 1 &&
            (["zoom", "x", "y"] as const).map((key) => (
              <label className="paField" key={key}>
                {{ zoom: "缩放", x: "水平位置", y: "垂直位置" }[key]}
                <input
                  type="range"
                  min={key === "zoom" ? 1 : 0}
                  max={key === "zoom" ? 4 : 100}
                  step={key === "zoom" ? 0.05 : 1}
                  value={crop[key]}
                  onChange={(e) => {
                    const next = { ...crop, [key]: Number(e.target.value) };
                    setCrop(next);
                    setDraft({ ...draft, upload: prepareUpload(source, next) });
                  }}
                />
              </label>
            ))}
          {draft.upload && (
            <Button
              size="sm"
              variant="ghost"
              className="paRemove"
              disabled={busy}
              onClick={() => {
                setSource(undefined);
                setDraft({ ...draft, upload: undefined });
              }}
            >
              移除上传的头像
            </Button>
          )}
        </>
      )}
      {error && <small role="alert">{error}</small>}
      <div className="paActions">
        <Button
          variant="ghost"
          size="sm"
          disabled={busy}
          onClick={() => {
            setSource(undefined);
            setMood("idle");
            setDraft({ ...defaults });
          }}
        >
          恢复默认
        </Button>
        <Button size="sm" disabled={busy} onClick={close}>
          取消
        </Button>
        <Button
          size="sm"
          variant="primary"
          disabled={!ready || busy}
          data-settings-action={ready ? settingsGesture(request) : undefined}
          onClick={() => void save()}
        >
          保存
        </Button>
      </div>
    </Dialog.Content>
  );
}
