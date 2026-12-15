import { Button } from "@koto/design";
import type { PDFDocumentLoadingTask, PDFDocumentProxy, PDFWorker, RenderTask } from "pdfjs-dist";
import { useEffect, useRef, useState } from "react";
import styles from "./file-reader.module.css";
import type { FileReaderProps } from "./file-reader.tsx";

function Unavailable() {
  return <p role="alert">无法预览此文件，请重新打开。</p>;
}

// The worker parses local bytes only. Never mount a PDF viewer, scripting manager,
// annotation layer or a document-provided URL in the desktop page.
function Pdf({ url, line, onLine }: { url: string } & Pick<FileReaderProps, "line" | "onLine">) {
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
      const response = await fetch(url, {
        signal: controller.signal,
        redirect: "error",
        credentials: "omit",
      });
      if (!response.ok || response.headers.get("Content-Type") !== "application/pdf") throw Error();
      const data = new Uint8Array(await response.arrayBuffer());
      const { PDFWorker, getDocument } = await import("pdfjs-dist");
      if (controller.signal.aborted) return;
      port = new Worker("./pdf.worker.mjs", { type: "module" });
      port.onerror = () => setFailed(true);
      worker = PDFWorker.create({ port });
      task = getDocument({
        data,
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
  }, [url]);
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
  if (failed) return <Unavailable />;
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
      </div>
      <div className={styles.preview}>
        <canvas key={page} ref={canvas} aria-label={`第 ${page} 页`} />
      </div>
    </div>
  );
}
export function BinaryReader({
  doc,
  line,
  onLine,
}: Pick<FileReaderProps, "line" | "onLine"> & {
  doc: Exclude<FileReaderProps["document"], { kind: "text" }>;
}) {
  const [failed, setFailed] = useState(false);
  if (
    failed ||
    !/^koto-preview:\/\/document\/[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(doc.url)
  )
    return <Unavailable />;
  if (doc.kind === "pdf" && doc.mime === "application/pdf")
    return <Pdf url={doc.url} line={line} onLine={onLine} />;
  if (doc.kind === "image" && /^image\/(png|jpeg|gif|webp|heic|heif|avif|bmp|tiff)$/.test(doc.mime))
    return (
      <div className={styles.preview}>
        <img src={doc.url} alt={doc.path} onError={() => setFailed(true)} />
      </div>
    );
  return <Unavailable />;
}
