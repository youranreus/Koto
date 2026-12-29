import type { MindAvatar } from "@koto/protocol";
import {
  type AvatarHandle,
  BloubBot,
  type ExpressionId,
  type ShapeId,
} from "@meowsora/bloub-react";
import { useReducedMotion } from "motion/react";
import {
  type CSSProperties,
  type ReactNode,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { AvatarContext, type Mood } from "./avatar-state.tsx";
import "./avatar.css";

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
export function loadColor(): Color {
  try {
    const id = window.localStorage.getItem(STORAGE_KEY);
    return AVATAR_COLOR_OPTIONS.find((item) => item.id === id)?.id ?? "cream";
  } catch {
    return "cream";
  }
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

const rows = {
  idle: [0, 6],
  think: [8, 6],
  speak: [7, 6],
  work: [1, 8],
  review: [3, 4],
  ask: [6, 6],
  done: [4, 5],
  error: [5, 8],
  sleep: [0, 1],
} as const;
function Sprite({
  upload,
  mood,
  size,
  paused,
}: {
  upload: NonNullable<MindAvatar["upload"]>;
  mood: Mood;
  size: number;
  paused: boolean;
}) {
  const [row, count] = rows[mood];
  const width = (size * 192) / 208;
  return (
    <span
      style={
        {
          display: "block",
          margin: "auto",
          width,
          height: size,
          backgroundImage: "url(" + upload.image + ")",
          backgroundSize: "800% " + upload.rows * 100 + "%",
          backgroundPositionY: -row * size,
          animation:
            paused || count === 1 ? "none" : `petFrames ${count * 145}ms steps(${count}) infinite`,
          "--pet-distance": -width * count + "px",
        } as CSSProperties
      }
    />
  );
}
function Creation({
  design,
  mood,
  size,
  paused,
  fallback,
}: {
  design: MindAvatar["design"];
  mood: Mood;
  size: number;
  paused: boolean;
  fallback: ReactNode;
}) {
  const handle = useRef<AvatarHandle>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (paused) return;
    if (mood === "done") handle.current?.play("hop");
    if (mood === "ask") handle.current?.play("tilt");
    if (mood === "error") handle.current?.play("shake");
    if (mood === "review") {
      const timer = setInterval(() => handle.current?.play("wink"), 5600);
      return () => clearInterval(timer);
    }
  }, [mood, paused]);
  return failed ? (
    <>{fallback}</>
  ) : (
    <BloubBot
      ref={handle}
      size={size}
      paused={paused}
      follow={!paused}
      shape={design.shape as ShapeId}
      material={design.material === "plush" ? { type: "plush", brush: !paused } : design.material}
      color={design.color as `#${string}`}
      expression={
        mood === "error"
          ? "concern"
          : mood === "done"
            ? "smile"
            : mood === "ask"
              ? "curious"
              : (design.expression as ExpressionId)
      }
      state={
        mood === "ask" || mood === "review"
          ? "listen"
          : mood === "error" || mood === "done"
            ? "idle"
            : mood
      }
      onRenderStatus={(status) => setFailed(status === "error" || status === "unavailable")}
    />
  );
}
export function AssistantAvatar({
  size,
  avatar,
  still = false,
  appearance,
  mood,
}: {
  size: number;
  avatar?: string | null | undefined;
  appearance?: MindAvatar;
  still?: boolean;
  mood?: Mood;
}) {
  const context = useContext(AvatarContext);
  const config = appearance ?? context.appearance;
  const state = mood ?? context.mood;
  const systemMotion = useReducedMotion();
  const paused =
    still ||
    size <= 24 ||
    (typeof document !== "undefined" &&
      document.documentElement.dataset.reducedMotion === "reduce") ||
    !!systemMotion;
  const [failed, setFailed] = useState<string>();
  const robot = <RobotAvatar size={size} shellColor={config?.shell} mood={state} />;
  const source = config?.mode === "upload" ? config.upload?.image : avatar;
  const photo =
    source && failed !== source ? (
      <img
        className="assistantAvatar"
        src={source}
        width={size}
        height={size}
        alt=""
        style={{ borderRadius: "30%", objectFit: "cover" }}
        onError={() => setFailed(source)}
      />
    ) : (
      robot
    );
  return (
    <span
      className="paPortrait"
      data-mood={state}
      data-motion={!paused}
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      {config?.mode === "robot" ? (
        robot
      ) : config?.mode === "create" ? (
        <Creation
          design={config.design}
          size={size}
          mood={state}
          paused={paused}
          fallback={photo}
        />
      ) : config?.mode === "upload" && config.upload && config.upload.rows !== 1 ? (
        <Sprite upload={config.upload} size={size} paused={paused} mood={state} />
      ) : (
        photo
      )}
    </span>
  );
}
function RobotAvatar({
  size,
  shellColor,
  mood,
}: {
  size: number;
  shellColor: Color | undefined;
  mood: Mood;
}) {
  const color = shellColor ?? loadColor();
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
              {mood === "sleep" || mood === "done" ? (
                <path
                  stroke="currentColor"
                  color="#fffaf0"
                  strokeWidth="5"
                  strokeLinecap="round"
                  fill="none"
                  d={
                    mood === "done"
                      ? "M26 49Q33 38 40 49M60 49Q67 38 74 49"
                      : "M26 48Q33 53 40 48M60 48Q67 53 74 48"
                  }
                />
              ) : (
                <>
                  <rect x="30" y="40" width="6" height="15" rx="3" />
                  <rect x="64" y="40" width="6" height="15" rx="3" />
                </>
              )}
            </g>
            <path
              className="robotMouth"
              d={
                mood === "error"
                  ? "M44 59Q50 52 56 59"
                  : mood === "speak" || mood === "ask"
                    ? "M46 56a4 4 0 1 0 8 0a4 4 0 1 0 -8 0"
                    : mood === "sleep" || mood === "think"
                      ? "M47 56h6"
                      : "M44 54Q50 60 56 54"
              }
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
