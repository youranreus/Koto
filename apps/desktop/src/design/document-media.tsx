import { useCallback, useEffect, useId, useRef, useState } from "react";
import { MediaPlayer } from "../binary-reader.tsx";
import {
  assistantMediaPath,
  type FileBridge,
  type FileTarget,
  fileLocation,
} from "../file-access.ts";
import { ReplyImage } from "./reply-image.tsx";
import type { RichContentCallbacks } from "./rich-content.tsx";

export function documentLocation(href: string, cwd: string, document?: string) {
  if (!document || /^(?:\/|~\/|[a-z][\w+.-]*:\/)/i.test(href)) return fileLocation(href, cwd);
  const directory = document.slice(0, document.lastIndexOf("/") + 1);
  const prefix = directory.split("/").map(encodeURIComponent).join("/");
  return fileLocation(prefix + href.replace(/^(?:\.\/)+/, ""), cwd);
}

type Zoom = RichContentCallbacks["onZoom"];
export function documentMedia(
  files: FileBridge | undefined,
  target: FileTarget | undefined,
  cwd: string,
  onZoom: Zoom,
  document?: string,
  revision?: string,
): RichContentCallbacks["renderMedia"] {
  if (!files || !target) return;
  return (src, alt) => {
    const path = /^https?:\/\//i.test(src)
      ? src
      : target.scope === "assistant"
        ? assistantMediaPath(src)
          ? src
          : undefined
        : documentLocation(src, cwd, document)?.path;
    if (!path) return <span className="imageFallback">{alt}（无法访问此文件）</span>;
    const key = JSON.stringify([target.targetKey, target.sessionId, target.scope, path, revision]);
    return (
      <DocumentMedia
        key={key}
        files={files}
        target={target}
        path={path}
        alt={alt}
        onZoom={onZoom}
      />
    );
  };
}

function DocumentMedia({
  files,
  target,
  path,
  alt,
  onZoom,
}: {
  files: FileBridge;
  target: FileTarget;
  path: string;
  alt: string;
  onZoom: Zoom;
}) {
  const key = useId();
  const [player, setPlayer] = useState<{ kind: "audio" | "video"; url: string }>();
  const { targetKey, sessionId, scope } = target;
  const release = useRef<() => void>(undefined);
  useEffect(() => () => release.current?.(), []);
  const load = useCallback(
    async (signal: AbortSignal) => {
      release.current?.();
      const readId = crypto.randomUUID();
      const base = { targetKey, sessionId, scope, readId };
      let closed = false;
      const cancel = () => {
        if (closed) return;
        closed = true;
        void files({ ...base, kind: "cancelRead" }).catch(() => {});
      };
      release.current = cancel;
      signal.addEventListener("abort", cancel, { once: true });
      try {
        const result = await files({ ...base, kind: "media", path });
        if (!closed && result.kind === "read" && result.document.kind === "image")
          return result.document.url;
        if (!closed && result.kind === "read") {
          const doc = result.document;
          if (
            (doc.kind === "audio" || doc.kind === "video") &&
            doc.mime.startsWith(doc.kind + "/")
          ) {
            setPlayer({ kind: doc.kind, url: doc.url });
            return null;
          }
        }
        cancel();
        return null;
      } finally {
        signal.removeEventListener("abort", cancel);
      }
    },
    [targetKey, sessionId, scope, path, files],
  );
  if (player) return <MediaPlayer {...player} label={alt} onRetry={() => setPlayer(undefined)} />;
  return (
    <ReplyImage
      cacheKey={key}
      alt={alt}
      load={load}
      onOpen={(src) => {
        if (src) onZoom?.({ kind: "image", title: alt, src });
      }}
    />
  );
}
