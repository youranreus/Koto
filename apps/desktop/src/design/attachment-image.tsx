import { FileIcon } from "@koto/design";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { FileBridge, FileTarget } from "../file-access.ts";

export interface BubbleAttachment {
  id: string;
  name: string;
  kind: "file" | "image";
  image?: {
    online?: boolean;
    ratio: number;
    version: string;
    target: FileTarget;
    files: FileBridge;
  };
}

export function AttachmentImage({ attachment }: { attachment: BubbleAttachment }) {
  const { image, id, name } = attachment;
  if (!image) return null;
  const { targetKey, sessionId, scope } = image.target;
  return (
    <ScopedImage
      key={JSON.stringify([targetKey, sessionId, scope, id, image.version])}
      id={id}
      name={name}
      image={image}
    />
  );
}

type ImageSource = NonNullable<BubbleAttachment["image"]>;

function useRendition(image: ImageSource, id: string, thumbnail: boolean, enabled: boolean) {
  const [uri, setUri] = useState<string>();
  const {
    files,
    target: { targetKey, sessionId, scope },
  } = image;
  useEffect(() => {
    if (!enabled || uri) return;
    let cancelled = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let delay = 500;
    async function load() {
      if (cancelled) return;
      try {
        const response = await files({
          kind: "attachmentImage",
          id,
          thumbnail,
          targetKey,
          sessionId,
          scope,
        });
        if (cancelled || response.kind !== "attachmentImage") return;
        if (response.uri) {
          setUri(response.uri);
          return;
        }
        retry = setTimeout(load, delay);
        delay = Math.min(30000, delay * 2);
      } catch {
        /* An unavailable rendition leaves the fixed filename placeholder. */
      }
    }
    void load();
    return () => {
      cancelled = true;
      clearTimeout(retry);
    };
  }, [id, files, targetKey, sessionId, scope, enabled, thumbnail, uri]);
  return uri;
}

function ScopedImage({ id, name, image }: { id: string; name: string; image: ImageSource }) {
  const [open, setOpen] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const online = image.online ?? true;
  const preview = useRendition(image, id, true, online);
  const original = useRendition(image, id, false, open && online);
  useEffect(() => {
    if (open) dialog.current?.showModal();
  }, [open]);
  return (
    <>
      <button
        type="button"
        className="inlineMentionTag"
        data-mention-kind="file"
        disabled={!online && !preview && !original}
        onClick={() => setOpen(true)}
      >
        {preview ? (
          <img src={preview} width={16} height={16} style={{ objectFit: "contain" }} alt="" />
        ) : (
          <FileIcon path={name} />
        )}
        <span>{name}</span>
      </button>
      {open &&
        createPortal(
          <dialog ref={dialog} onClose={() => setOpen(false)}>
            <button type="button" aria-label="关闭图片" onClick={() => dialog.current?.close()}>
              {original || preview ? (
                <img
                  src={original ?? preview}
                  alt={name}
                  style={{ maxWidth: "85vw", maxHeight: "85vh", objectFit: "contain" }}
                />
              ) : (
                name
              )}
            </button>
          </dialog>,
          document.body,
        )}
    </>
  );
}
