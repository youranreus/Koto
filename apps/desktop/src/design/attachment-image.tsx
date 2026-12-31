import { FileIcon, Icon, ToastStack, useToastQueue } from "@koto/design";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { FileBridge, FileTarget } from "../file-access.ts";
import { ReplyImage } from "./reply-image.tsx";

export interface BubbleAttachment {
  offsets?: number[] | undefined;
  id: string;
  name: string;
  kind: "file" | "image";
  expired?: boolean | undefined;
  open?: () => void;
  renderPreview?: (alt: string) => React.ReactNode;
  download?: { files: FileBridge; target: FileTarget };
  image?: {
    online?: boolean;
    waiting?: boolean;
    thumbnail?: boolean;
    expired?: boolean;
    width?: number | undefined;
    ratio: number;
    version: string;
    target: FileTarget;
    files: FileBridge;
  };
}

export function AttachmentImage({
  attachment,
  gallery = [attachment],
  alt,
}: {
  attachment: BubbleAttachment;
  gallery?: BubbleAttachment[];
  alt?: string;
}) {
  const { image, id, name } = attachment;
  if (!image) return null;
  const { targetKey, sessionId, scope } = image.target;
  const cacheKey = JSON.stringify([
    targetKey,
    sessionId,
    scope,
    id,
    image.version,
    window.devicePixelRatio,
  ]);
  return (
    <ScopedImage
      key={cacheKey}
      cacheKey={cacheKey}
      gallery={gallery}
      alt={alt}
      id={id}
      name={name}
      image={image}
    />
  );
}

type ImageSource = NonNullable<BubbleAttachment["image"]>;

function useRendition(image: ImageSource, id: string, thumbnail: boolean, enabled = true) {
  const [uri, setUri] = useState<string>();
  const [failure, setFailure] = useState<"expired" | "failed">();
  const {
    files,
    target: { targetKey, sessionId, scope },
    online = true,
    expired,
  } = image;
  useEffect(() => {
    if (
      !enabled ||
      !online ||
      expired ||
      uri ||
      failure ||
      (thumbnail && image.thumbnail === false)
    )
      return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let delay = 500;
    async function load() {
      try {
        const result = await files({
          kind: "attachmentImage",
          id,
          thumbnail,
          targetKey,
          sessionId,
          scope,
        });
        if (cancelled) return;
        if (result.kind === "attachmentImage") {
          if (result.uri) {
            setUri(result.uri);
            return;
          }
          if (delay <= 2000) {
            timer = setTimeout(load, delay);
            delay *= 2;
            return;
          }
        }
        setFailure(result.kind === "error" && result.expired ? "expired" : "failed");
      } catch {
        if (!cancelled) setFailure("failed");
      }
    }
    void load();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [
    enabled,
    online,
    expired,
    uri,
    failure,
    thumbnail,
    image.thumbnail,
    id,
    targetKey,
    sessionId,
    scope,
    files,
  ]);
  return {
    uri,
    expired: expired || failure === "expired",
    failed: !online || !!failure,
    retry: () => {
      setFailure(undefined);
      setUri(undefined);
    },
    broken: () => {
      setUri(undefined);
      setFailure("failed");
    },
  };
}

function ScopedImage({
  cacheKey,
  alt,
  id,
  name,
  image,
  gallery,
}: {
  cacheKey: string;
  id: string;
  name: string;
  image: ImageSource;
  gallery: BubbleAttachment[];
  alt?: string | undefined;
}) {
  const [selected, select] = useState<string>();
  const preview = useRendition(image, id, true, alt === undefined);
  const openingPreview = useRef<string | undefined>(undefined);
  const {
    target: { targetKey, sessionId, scope },
    files,
    width,
    ratio,
    thumbnail,
  } = image;
  const load = useCallback(
    async (signal: AbortSignal) => {
      // A 480px long-edge thumbnail loses nearly all horizontal detail on tall screenshots.
      const displayWidth = Math.min(width ?? 420, 420) * window.devicePixelRatio;
      const needsDetail = !width || Math.min(width, displayWidth) > 480 * Math.min(1, ratio);
      const read = async (small: boolean) => {
        for (const delay of [0, 500, 1000, 2000]) {
          if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
          signal.throwIfAborted();
          const result = await files({
            kind: "attachmentImage",
            id,
            targetKey,
            sessionId,
            scope,
            thumbnail: small,
            ...(!small && width && (width * width) / ratio > 4_000_000
              ? { previewMaxPixel: Math.min(4096, Math.ceil(displayWidth / Math.min(1, ratio))) }
              : {}),
          });
          if (result.kind === "error" && result.expired) return "expired";
          if (result.kind !== "attachmentImage") break;
          if (result.uri) return result.uri;
        }
        return null;
      };
      const small = thumbnail !== false && !needsDetail;
      const result = await read(small);
      return result ?? (thumbnail !== false ? read(!small) : null);
    },
    [files, targetKey, sessionId, scope, id, width, ratio, thumbnail],
  );
  const dialog = useRef<HTMLDialogElement>(null);
  const index = gallery.findIndex((item) => item.id === selected);
  const active = gallery[index];
  const open = !!active;
  useEffect(() => {
    if (open) dialog.current?.showModal();
  }, [open]);
  const move = (by: number) => select(gallery[index + by]?.id ?? selected);
  return (
    <>
      {alt !== undefined ? (
        <ReplyImage
          cacheKey={cacheKey}
          alt={alt}
          width={width}
          ratio={ratio}
          expired={image.expired}
          offline={image.online === false && !image.waiting}
          load={image.online === false ? undefined : load}
          onOpen={(uri) => {
            openingPreview.current = uri;
            select(id);
          }}
        >
          <span className="imageZoomHint">
            <Icon name="maximize" size="xs" />
          </span>
        </ReplyImage>
      ) : (
        <button
          type="button"
          className="inlineMentionTag"
          data-mention-kind="file"
          onClick={() => select(id)}
        >
          {preview.uri ? (
            <img
              src={preview.uri}
              onError={preview.broken}
              width={16}
              height={16}
              style={{ objectFit: "contain" }}
              alt=""
            />
          ) : (
            <FileIcon path={name} />
          )}
          <span>{name}</span>
        </button>
      )}
      {active?.image &&
        createPortal(
          <dialog
            className="imageViewer"
            aria-label={active.name}
            ref={dialog}
            onClose={() => select(undefined)}
            onClick={(event) => {
              if (event.target === event.currentTarget) select(undefined);
            }}
            onKeyDown={(event) => {
              if (event.key === "ArrowLeft") move(-1);
              if (event.key === "ArrowRight") move(1);
            }}
          >
            <Slide
              key={active.id}
              image={active.image}
              id={active.id}
              name={active.name}
              placeholder={active.id === id ? (openingPreview.current ?? preview.uri) : undefined}
            />
            <button
              className="imageClose"
              type="button"
              aria-label="关闭图片"
              onClick={() => select(undefined)}
            >
              <Icon name="x" />
            </button>
            {gallery.length > 1 && (
              <>
                <button
                  className="imagePrevious"
                  type="button"
                  aria-label="上一张"
                  disabled={!index}
                  onClick={() => move(-1)}
                >
                  <Icon name="chevron-left" />
                </button>
                <button
                  className="imageNext"
                  type="button"
                  aria-label="下一张"
                  disabled={index === gallery.length - 1}
                  onClick={() => move(1)}
                >
                  <Icon name="chevron-right" />
                </button>
                <span className="imageCount">
                  {index + 1} / {gallery.length}
                </span>
              </>
            )}
          </dialog>,
          document.body,
        )}
    </>
  );
}

function Slide({
  image,
  id,
  name,
  placeholder,
}: {
  image: ImageSource;
  id: string;
  name: string;
  placeholder: string | undefined;
}) {
  const original = useRendition(image, id, false);
  const toast = useToastQueue();
  const [zoom, setZoom] = useState<number>();
  const [size, setSize] = useState({ width: 1, height: 1 });
  const [offset, pan] = useState({ x: 0, y: 0 });
  const drag = useRef<{ x: number; y: number } | null>(null);
  const [bounds, resize] = useState({ width: window.innerWidth, height: window.innerHeight });
  const fit = Math.min(1, (bounds.width - 112) / size.width, (bounds.height - 148) / size.height);
  const scale = zoom ?? fit;
  const change = (value?: number) => {
    setZoom(value === undefined ? undefined : Math.min(16, Math.max(Math.min(fit, 0.1), value)));
    pan({ x: 0, y: 0 });
  };
  const limit = (position: number, extent: number) =>
    Math.sign(position) * Math.min(Math.abs(position), Math.max(0, extent / 2));
  const x = limit(offset.x, size.width * scale - bounds.width + 112);
  const y = limit(offset.y, size.height * scale - bounds.height + 148);
  const node = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const update = () => resize({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);
  useEffect(() => {
    if (!original.uri && !placeholder) return;
    const img = node.current;
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      setZoom((previous) =>
        Math.max(Math.min(0.1, fit), Math.min(16, (previous ?? fit) * Math.exp(-e.deltaY * 0.01))),
      );
    };
    img?.addEventListener("wheel", wheel, { passive: false });
    return () => img?.removeEventListener("wheel", wheel);
  }, [fit, original.uri, placeholder]);
  const save = async () => {
    try {
      const result = await image.files({ ...image.target, id, kind: "saveAttachment" });
      if (result.kind === "error") toast.push({ tone: "danger", message: "保存失败，请重试" });
    } catch {
      toast.push({ tone: "danger", message: "保存失败，请重试" });
    }
  };
  if (original.expired) return <span>图片已过期</span>;
  return (
    <>
      {(original.uri || placeholder) && (
        <img
          ref={node}
          src={original.uri ?? placeholder}
          alt={name}
          draggable={false}
          onLoad={({ currentTarget: img }) =>
            setSize({ width: img.naturalWidth, height: img.naturalHeight })
          }
          onError={original.uri ? original.broken : undefined}
          style={{
            width: size.width * scale,
            height: size.height * scale,
            transform: `translate(${x}px,${y}px)`,
            cursor: scale > fit ? "grab" : "zoom-in",
          }}
          onDoubleClick={() => change(scale > fit ? undefined : Math.max(1, fit * 2))}
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            drag.current = { x: e.clientX - x, y: e.clientY - y };
          }}
          onLostPointerCapture={() => {
            drag.current = null;
          }}
          onPointerMove={(e) => {
            if (drag.current) pan({ x: e.clientX - drag.current.x, y: e.clientY - drag.current.y });
          }}
        />
      )}
      <ToastStack
        className="imageNotice"
        items={toast.items}
        onDismiss={toast.dismiss}
        onPause={toast.pause}
        onResume={toast.resume}
      />
      <div className="imageTools">
        {original.failed ? (
          <>
            <span>图片暂不可用</span>
            <button type="button" aria-label="重试" onClick={original.retry}>
              重试
            </button>
          </>
        ) : !original.uri ? (
          <span role="status">正在加载原图…</span>
        ) : (
          <>
            <button type="button" aria-label="缩小" onClick={() => change(scale / 1.25)}>
              <Icon name="circle-minus" />
            </button>
            <button type="button" aria-label="放大" onClick={() => change(scale * 1.25)}>
              <Icon name="circle-plus" />
            </button>
            <button type="button" onClick={() => change(1)}>
              实际大小
            </button>
            <button type="button" onClick={() => change()}>
              适应窗口
            </button>
            <button type="button" aria-label="保存图片" onClick={() => void save()}>
              保存图片
            </button>
          </>
        )}
      </div>
    </>
  );
}

export function AttachmentFile({ attachment }: { attachment: BubbleAttachment }) {
  const toast = useToastQueue();
  const download = async () => {
    const source = attachment.download;
    if (!source) return;
    try {
      const result = await source.files({
        ...source.target,
        kind: "saveAttachment",
        id: attachment.id,
      });
      if (result.kind === "error") toast.push({ tone: "danger", message: result.message });
    } catch {
      toast.push({ tone: "danger", message: "无法打开附件，请重试" });
    }
  };
  return (
    <>
      <button
        type="button"
        className="inlineMentionTag"
        data-mention-kind="file"
        onClick={() => void download()}
      >
        <FileIcon path={attachment.name} />
        <span>{attachment.name}</span>
      </button>
      <ToastStack
        floating
        items={toast.items}
        onDismiss={toast.dismiss}
        onPause={toast.pause}
        onResume={toast.resume}
      />
    </>
  );
}
