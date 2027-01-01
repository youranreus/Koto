import { Button } from "@koto/design";
import type { PDFDocumentLoadingTask, PDFDocumentProxy, PDFWorker, RenderTask } from "pdfjs-dist";
import { useEffect, useRef, useState } from "react";
import styles from "./file-reader.module.css";
import type { FileReaderProps } from "./file-reader.tsx";

function Unavailable({ retry }: { retry?: () => void }) {
  return (
    <span role="alert">
      无法读取文件，请检查连接和文件格式。
      {retry && (
        <Button size="sm" onClick={retry}>
          重试
        </Button>
      )}
    </span>
  );
}

export async function readPdfRange(
  url: string,
  begin: number,
  end: number,
  total: number,
  signal: AbortSignal,
  request: typeof fetch = fetch,
) {
  const response = await request(url, {
    headers: { Range: `bytes=${begin}-${end - 1}` },
    signal,
    redirect: "error",
    credentials: "omit",
  });
  if (
    response.status !== 206 ||
    response.headers.get("Content-Type") !== "application/pdf" ||
    response.headers.get("Content-Range") !== `bytes ${begin}-${end - 1}/${total}` ||
    Number(response.headers.get("Content-Length")) !== end - begin
  ) {
    await response.body?.cancel();
    throw Error("invalid_range");
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength !== end - begin) throw Error("invalid_range");
  return bytes;
}

// The worker parses only bytes from the authorized handle. Never mount a PDF
// viewer, scripting manager, annotation layer or document-provided URL.
function Pdf({
  url,
  line,
  onLine,
  size,
  retry,
}: { url: string; size: number; retry: () => void } & Pick<FileReaderProps, "line" | "onLine">) {
  const [zoom, setZoom] = useState(100);
  const [pdf, setPdf] = useState<PDFDocumentProxy>();
  const page = Math.min(line, pdf?.numPages ?? 1);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    let port: Worker | undefined;
    let worker: PDFWorker | undefined;
    let task: PDFDocumentLoadingTask | undefined;
    async function load() {
      const { PDFWorker, getDocument, PDFDataRangeTransport } = await import("pdfjs-dist");
      if (controller.signal.aborted) return;
      class FileRanges extends PDFDataRangeTransport {
        override requestDataRange(begin: number, end: number) {
          void readPdfRange(url, begin, end, size, controller.signal)
            .then((data) => {
              if (!controller.signal.aborted) this.onDataRange(begin, data);
            })
            .catch(() => {
              if (!controller.signal.aborted) {
                setFailed(true);
                controller.abort();
                void task?.destroy().catch(() => {});
              }
            });
        }
        override abort() {
          controller.abort();
        }
      }
      port = new Worker("./pdf.worker.mjs", { type: "module" });
      port.onerror = () => setFailed(true);
      worker = PDFWorker.create({ port });
      task = getDocument({
        range: new FileRanges(size, null),
        rangeChunkSize: 256 * 1024,
        disableAutoFetch: true,
        disableStream: true,
        maxImageSize: 32000000,
        worker,
        disableFontFace: true,
        enableXfa: false,
        disableWorkerRendering: true,
        useWorkerFetch: false,
        useWasm: false,
        stopAtErrors: true,
      });
      const result = await task.promise;
      if (!controller.signal.aborted) setPdf(result);
    }
    void load().catch(() => {
      if (!controller.signal.aborted) setFailed(true);
    });
    return () => {
      controller.abort();
      if (task) void task.destroy().catch(() => {});
      worker?.destroy();
      port?.terminate();
    };
  }, [url, size]);
  useEffect(() => {
    if (!pdf) return;
    let active = true;
    let task: RenderTask | undefined;
    void pdf
      .getPage(page)
      .then(async (sheet) => {
        if (!active || !canvas.current) return;
        const { width, height } = sheet.getViewport({ scale: 1 });
        if (!Number.isFinite(width + height) || Math.min(width, height) <= 0) throw Error();
        const viewport = sheet.getViewport({ scale: Math.min(2, 3200 / Math.max(width, height)) });
        const target = canvas.current;
        target.width = Math.ceil(viewport.width);
        target.height = Math.ceil(viewport.height);
        task = sheet.render({ canvas: target, viewport, annotationMode: 0 });
        await task.promise;
        sheet.cleanup();
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
      task?.cancel();
    };
  }, [pdf, page]);
  if (failed) return <Unavailable retry={retry} />;
  if (!pdf) return <p role="status">正在打开文件…</p>;
  return (
    <div className={styles.pane}>
      <div className={styles.tools}>
        <Button size="sm" disabled={page <= 1} onClick={() => onLine(page - 1)}>
          上一页
        </Button>
        <span>
          {page} / {pdf.numPages}
        </span>
        <Button size="sm" disabled={page >= pdf.numPages} onClick={() => onLine(page + 1)}>
          下一页
        </Button>
        <Button size="sm" disabled={zoom <= 50} onClick={() => setZoom(zoom - 25)}>
          缩小
        </Button>
        <Button size="sm" aria-label="重置缩放" onClick={() => setZoom(100)}>
          {zoom}%
        </Button>
        <Button size="sm" disabled={zoom >= 300} onClick={() => setZoom(zoom + 25)}>
          放大
        </Button>
      </div>
      <div className={styles.preview}>
        <canvas
          style={{ maxWidth: "none", width: zoom + "%" }}
          key={page}
          ref={canvas}
          aria-label={`第 ${page} 页`}
        />
      </div>
    </div>
  );
}
export function MediaPlayer({
  kind,
  url,
  label,
  onRetry,
}: {
  kind: "audio" | "video";
  url: string;
  label: string;
  onRetry?: (() => void) | undefined;
}) {
  const [failed, setFailed] = useState(false);
  if (!/^koto-preview:\/\/document\/[a-f0-9-]{36}$/.test(url)) return <Unavailable />;
  if (failed) return <Unavailable retry={onRetry ?? (() => setFailed(false))} />;
  const props = {
    className: styles.player,
    src: url,
    controls: true,
    preload: "metadata" as const,
    "aria-label": label,
    onError: () => setFailed(true),
    controlsList: "nodownload noremoteplayback",
  };
  return kind === "audio" ? <audio {...props} /> : <video {...props} playsInline />;
}
export function BinaryReader({
  doc,
  line,
  onLine,
}: Pick<FileReaderProps, "line" | "onLine"> & {
  doc: Exclude<FileReaderProps["document"], { kind: "text" }>;
}) {
  const [failed, setFailed] = useState(false);
  const [attempt, retry] = useState(0);
  if (failed) return <Unavailable retry={() => setFailed(false)} />;
  if (!/^koto-preview:\/\/document\/[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(doc.url))
    return <Unavailable />;
  if ((doc.kind === "audio" || doc.kind === "video") && doc.mime.startsWith(doc.kind + "/"))
    return (
      <div className={styles.preview}>
        <MediaPlayer kind={doc.kind} url={doc.url} label={doc.path} />
      </div>
    );
  if (doc.kind === "pdf" && doc.mime === "application/pdf")
    return (
      <Pdf
        key={attempt}
        retry={() => retry(attempt + 1)}
        size={doc.byteLength}
        url={doc.url}
        line={line}
        onLine={onLine}
      />
    );
  if (doc.kind === "image" && /^image\/(png|jpeg|gif|webp|heic|heif|avif|bmp|tiff)$/.test(doc.mime))
    return (
      <div className={styles.preview}>
        <img src={doc.url} alt={doc.path} onError={() => setFailed(true)} />
      </div>
    );
  return <Unavailable />;
}
