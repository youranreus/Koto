import { type ReactNode, useEffect, useRef, useState } from "react";

type Result = string | null;
type Size = { width: number; ratio: number };
type Preview = { uri: string; size?: Size | undefined };
const previews = new Map<string, Preview>();
type Loader = (signal: AbortSignal) => Promise<Result>;
const pending = new Map<
  string,
  { request: Promise<Result>; controller: AbortController; users: number }
>();
let retained = 0;

// UIKit scrolls the whole WKWebView, so its IntersectionObserver alone sees
// every loaded history page. Check the native viewport without rerendering rows.
const waitingImages = new Map<HTMLElement, (visible: boolean) => void>();
let nativeWindow: { top: number; bottom: number } | undefined;
export function setImageWindow(top: number, bottom: number) {
  nativeWindow = { top, bottom };
  refreshImageWindow();
}

// DOMRect already includes CSS zoom. UIKit sends bounds in the same viewport
// coordinates. A React placement commit can move rows after the bridge call.
function inWindow(element: HTMLElement) {
  if (!nativeWindow || element.closest<HTMLElement>(".readerRow")?.style.visibility === "hidden")
    return false;
  const bounds = element.getBoundingClientRect();
  return bounds.bottom >= nativeWindow.top && bounds.top <= nativeWindow.bottom;
}
export function refreshImageWindow() {
  for (const [element, show] of waitingImages) show(inWindow(element));
}

function forget(key: string) {
  const old = previews.get(key);
  if (old) retained -= old.uri.length;
  previews.delete(key);
}

// Keep only display copies. The native bridge still authorizes every cache miss.
function retain(key: string, value: Preview) {
  forget(key);
  const budget = 32 * 1024 * 1024;
  if (value.uri.length > budget) return;
  for (const oldest of previews.keys()) {
    if (retained + value.uri.length <= budget) break;
    forget(oldest);
  }
  retained += value.uri.length;
  previews.set(key, value);
}

export function ReplyImage({
  cacheKey,
  width,
  ratio,
  alt,
  load,
  expired,
  offline,
  onOpen,
  children,
}: {
  cacheKey: string;
  width?: number | undefined;
  ratio?: number | undefined;
  alt: string;
  load?: Loader | undefined;
  expired?: boolean | undefined;
  offline?: boolean;
  onOpen: (uri?: string) => void;
  children?: ReactNode;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const [preview, setPreview] = useState(() => previews.get(cacheKey));
  const [failure, setFailure] = useState<"failed" | "expired">();
  const [visible, setVisible] = useState(false);
  const size = width && width > 0 && ratio && ratio > 0 ? { width, ratio } : preview?.size;
  const gone = expired || failure === "expired";
  const uri = !gone && preview?.uri;
  const failed = failure === "failed";

  useEffect(() => {
    const el = button.current;
    if (!el || gone || preview) return;
    const update = (next: boolean) => {
      setVisible(next);
      if (!next) setFailure((previous) => (previous === "failed" ? undefined : previous));
    };
    if (nativeWindow) {
      waitingImages.set(el, update);
      update(inWindow(el));
      return () => {
        waitingImages.delete(el);
      };
    }
    if (typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        update(!!entry?.isIntersecting);
      },
      { rootMargin: "320px 0px" },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [gone, preview]);

  useEffect(() => {
    if (gone) {
      forget(cacheKey);
      setPreview(undefined);
      return;
    }
    if (preview) {
      retain(cacheKey, preview);
      return;
    }
    if (!load || !visible || failed) return;
    let cancelled = false;
    let job = pending.get(cacheKey);
    if (!job) {
      const controller = new AbortController();
      const request = load(controller.signal)
        .catch(() => null)
        .finally(() => {
          if (pending.get(cacheKey)?.controller === controller) pending.delete(cacheKey);
        });
      job = { request, controller, users: 0 };
      pending.set(cacheKey, job);
    }
    job.users++;
    const current = job;
    void job.request.then((src) => {
      if (cancelled) return;
      if (!src || src === "expired") setFailure(src === "expired" ? "expired" : "failed");
      else setPreview({ uri: src });
    });
    return () => {
      cancelled = true;
      if (--current.users === 0 && pending.get(cacheKey) === current) {
        pending.delete(cacheKey);
        current.controller.abort();
      }
    };
  }, [cacheKey, load, visible, gone, failed, preview]);

  return (
    <span className="richFigure">
      <button
        ref={button}
        type="button"
        className={size ? "imageTrigger sizedReplyImage" : "imageTrigger"}
        style={size ? { width: size.width, aspectRatio: String(size.ratio) } : undefined}
        aria-label={failed && !uri ? "重试加载图片" : `放大图片：${alt}`}
        disabled={!!gone || (!load && !uri)}
        onClick={() => {
          if (failed && !uri) setFailure(undefined);
          else onOpen(uri || undefined);
        }}
      >
        {uri ? (
          <img
            src={uri}
            alt={alt}
            decoding="async"
            onLoad={({ currentTarget }) => {
              if (size || !currentTarget.naturalHeight) return;
              const actual = {
                width: currentTarget.naturalWidth,
                ratio: currentTarget.naturalWidth / currentTarget.naturalHeight,
              };
              setPreview({ uri, size: actual });
            }}
            onError={() => {
              forget(cacheKey);
              setPreview(undefined);
              setFailure("failed");
            }}
          />
        ) : (
          <span className="imageFallback">
            {gone
              ? "图片已过期"
              : offline
                ? "图片暂不可用"
                : failed
                  ? "图片加载失败，点此重试"
                  : "正在加载图片…"}
          </span>
        )}
        {uri && children}
      </button>
    </span>
  );
}
