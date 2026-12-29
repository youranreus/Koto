import { useEffect, useId, useRef, useState } from "react";

export const AVATAR_COLOR_OPTIONS = [
  { id: "cream", label: "奶油白", fill: "#e5d4bb" },
  { id: "neutral", label: "石墨黑", fill: "#525765" },
  { id: "blue", label: "雾蓝", fill: "#92b9ef" },
  { id: "purple", label: "薰衣草", fill: "#baa3ed" },
  { id: "green", label: "薄荷绿", fill: "#88d3b9" },
  { id: "orange", label: "杏橙", fill: "#f5ab79" },
  { id: "pink", label: "樱花粉", fill: "#f3a7bd" },
  { id: "yellow", label: "柠檬黄", fill: "#f1d662" },
] as const;

type Color = (typeof AVATAR_COLOR_OPTIONS)[number]["id"];
const STORAGE_KEY = "koto.assistant.avatar.color.v2";
const CHANGE_EVENT = "koto:assistant-avatar-changed";

function loadColor(): Color {
  try {
    const id = window.localStorage.getItem(STORAGE_KEY);
    return AVATAR_COLOR_OPTIONS.find((item) => item.id === id)?.id ?? "cream";
  } catch {
    return "cream";
  }
}

function saveColor(color: Color) {
  try {
    window.localStorage.setItem(STORAGE_KEY, color);
  } catch {
    // Still update the current window when storage is unavailable.
  }
  window.dispatchEvent(new CustomEvent(CHANGE_EVENT, { detail: color }));
}

export function useAssistantAvatar() {
  const [color, setColor] = useState(loadColor);
  useEffect(() => {
    const change = (event: Event) => setColor((event as CustomEvent<Color>).detail);
    const storage = (event: StorageEvent) => {
      if (event.key === STORAGE_KEY || event.key === null) setColor(loadColor());
    };
    window.addEventListener(CHANGE_EVENT, change);
    window.addEventListener("storage", storage);
    return () => {
      window.removeEventListener(CHANGE_EVENT, change);
      window.removeEventListener("storage", storage);
    };
  }, []);
  return [color, saveColor] as const;
}

function useGaze(size: number) {
  const ref = useRef<SVGSVGElement>(null);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    let frame = 0;
    let x = 0;
    let y = 0;
    function reset() {
      cancelAnimationFrame(frame);
      frame = 0;
      node?.style.removeProperty("--look-x");
      node?.style.removeProperty("--look-y");
    }
    const track = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      x = event.clientX;
      y = event.clientY;
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const bounds = node.getBoundingClientRect();
        const dx = x - bounds.left - bounds.width / 2;
        const dy = y - bounds.top - bounds.height / 2;
        const scale = (size <= 24 ? 0.65 : 1) / Math.hypot(110, dx, dy);
        node.style.setProperty("--look-x", String(dx * scale));
        node.style.setProperty("--look-y", String(dy * scale));
      });
    };
    window.addEventListener("pointermove", track, { passive: true });
    document.documentElement.addEventListener("pointerleave", reset);
    window.addEventListener("blur", reset);
    return () => {
      reset();
      window.removeEventListener("pointermove", track);
      document.documentElement.removeEventListener("pointerleave", reset);
      window.removeEventListener("blur", reset);
    };
  }, [size]);
  return ref;
}

export function AssistantAvatar({
  size,
  avatar,
}: {
  size: number;
  avatar?: string | null | undefined;
}) {
  const [failed, setFailed] = useState<string>();
  if (!avatar || avatar === failed) return <RobotAvatar size={size} />;
  return (
    <img
      className="assistantAvatar"
      src={avatar}
      width={size}
      height={size}
      alt=""
      style={{ borderRadius: "30%", objectFit: "cover" }}
      onError={() => setFailed(avatar)}
    />
  );
}

function RobotAvatar({ size }: { size: number }) {
  const [color] = useAssistantAvatar();
  const ref = useGaze(size);
  const id = useId();
  const shell = AVATAR_COLOR_OPTIONS.find((item) => item.id === color)?.fill;
  return (
    <svg
      ref={ref}
      className="assistantAvatar"
      data-color={color}
      width={size}
      height={size}
      viewBox="0 0 100 100"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={id + "case"} x2="0" y2="1">
          <stop stopColor="white" stopOpacity=".18" />
          <stop offset=".6" stopColor="white" stopOpacity="0" />
          <stop offset="1" stopColor="#382b29" stopOpacity=".16" />
        </linearGradient>
        <path
          id={id + "body"}
          d="M50 5C81 5 90 10 94 32C96 43 97 55 97 64C97 87 86 94 50 94S3 87 3 64C3 55 4 43 6 32C10 10 19 5 50 5Z"
        />
      </defs>
      <g className="robotHead">
        <use href={"#" + id + "body"} fill={shell} />
        <use href={"#" + id + "body"} fill={"url(#" + id + "case)"} />
        <g className="robotScreen">
          <path
            fill="#272c37"
            d="M50 18C80 18 87 23 88 49C89 76 83 81 50 81S11 76 12 49C13 23 20 18 50 18Z"
          />
          <g className="robotFace" fill="#fffaf0">
            <g className="robotEyes">
              <rect x="30" y="40" width="6" height="15" rx="3" />
              <rect x="64" y="40" width="6" height="15" rx="3" />
            </g>
            <path
              d="M44 54Q50 60 56 54"
              fill="none"
              stroke="#fffaf0"
              strokeWidth="2.6"
              strokeLinecap="round"
            />
          </g>
        </g>
      </g>
    </svg>
  );
}
