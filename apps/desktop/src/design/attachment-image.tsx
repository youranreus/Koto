import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { FileBridge, FileTarget } from "../file-access.ts";

export interface BubbleAttachment {
  id: string;
  name: string;
  kind: "file" | "image";
  image?: {
    ratio: number;
    version: string;
    target: FileTarget;
    files: FileBridge;
  };
}

export function AttachmentImage({ attachment }: { attachment: BubbleAttachment }) {
  const { id, name, image } = attachment;
  const [preview, setPreview] = useState<string>();
  const [original, setOriginal] = useState<string>();
  const [open, setOpen] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const files = image?.files;
  const targetKey = image?.target.targetKey;
  const sessionId = image?.target.sessionId;
  const scope = image?.target.scope;
  useEffect(() => {
    if (!files || !targetKey || !sessionId || !scope) return;
    let cancelled = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let delay = 500;
    async function load() {
      if (cancelled || !files || !targetKey || !sessionId || !scope) return;
      try {
        const response = await files({
          kind: "attachmentImage",
          id,
          thumbnail: true,
          targetKey,
          sessionId,
          scope,
        });
        if (cancelled || response.kind !== "attachmentImage") return;
        if (response.uri) {
          setPreview(response.uri);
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
  }, [id, files, targetKey, sessionId, scope]);
  useEffect(() => {
    if (open) dialog.current?.showModal();
  }, [open]);
  if (!image) return null;
  const width = Math.max(44, Math.min(240, 160 * image.ratio));
  const height = Math.max(44, Math.min(160, 240 / image.ratio));
  return (
    <>
      <button
        type="button"
        disabled={!preview}
        style={{ width, height, overflow: "hidden", verticalAlign: "middle" }}
        onClick={() => {
          setOpen(true);
          void image
            .files({ ...image.target, kind: "attachmentImage", id, thumbnail: false })
            .then((result) => {
              if (result.kind === "attachmentImage") setOriginal(result.uri);
            })
            .catch(() => {});
        }}
      >
        {preview ? (
          <img
            src={preview}
            width={width}
            height={height}
            style={{ objectFit: "contain" }}
            alt={name}
          />
        ) : (
          name
        )}
      </button>
      {open &&
        preview &&
        createPortal(
          <dialog ref={dialog} onClose={() => setOpen(false)}>
            <button type="button" aria-label="关闭图片" onClick={() => dialog.current?.close()}>
              <img
                src={original ?? preview}
                alt={name}
                style={{ maxWidth: "85vw", maxHeight: "85vh", objectFit: "contain" }}
              />
            </button>
          </dialog>,
          document.body,
        )}
    </>
  );
}
