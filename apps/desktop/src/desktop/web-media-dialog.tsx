import { Button } from "@koto/design";
import { useEffect, useState } from "react";
import { BinaryReader } from "../binary-reader.tsx";
import { Modal } from "../design/shared.tsx";
import type { FileBridge, FileDocument, FileTarget } from "../file-access.ts";

export function WebMediaDialog({
  target,
  files,
  path,
  close,
  external,
}: {
  target: FileTarget;
  files: FileBridge;
  path: string;
  close: () => void;
  external: () => void;
}) {
  const { scope, targetKey, sessionId } = target;
  const [doc, setDoc] = useState<Exclude<FileDocument, { kind: "text" }>>();
  const [line, setLine] = useState(1);
  const [attempt, retry] = useState(0);
  const [failed, fail] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: retry requests a fresh media handle.
  useEffect(() => {
    const base = { scope, targetKey, sessionId, readId: crypto.randomUUID() };
    let disposed = false;
    fail(false);
    setDoc(undefined);
    void files({ ...base, kind: "media", path }).then(
      (result) => {
        if (disposed) return;
        if (
          result.kind === "read" &&
          (result.document.kind === "image" ||
            result.document.kind === "pdf" ||
            result.document.kind === "audio" ||
            result.document.kind === "video")
        )
          setDoc(result.document);
        else fail(true);
      },
      () => {
        if (!disposed) fail(true);
      },
    );
    return () => {
      disposed = true;
      void files({ ...base, kind: "cancelRead" }).catch(() => {});
    };
  }, [attempt, path, scope, targetKey, sessionId, files]);
  return (
    <Modal title="文件预览" wide close={close}>
      <div className="webMediaDialog">
        {/^https?:\/\//i.test(path) && (
          <div className="wbToolbar">
            <Button size="sm" onClick={external}>
              在浏览器中打开
            </Button>
          </div>
        )}
        {doc ? (
          <BinaryReader doc={doc} line={line} onLine={setLine} />
        ) : failed ? (
          <div role="alert">
            无法加载文件，请检查连接后重试。
            <Button size="sm" onClick={() => retry((n) => n + 1)}>
              重试
            </Button>
          </div>
        ) : (
          <span role="status">正在打开文件…</span>
        )}
      </div>
    </Modal>
  );
}
