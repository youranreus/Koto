import { Icon, type IconName } from "@koto/design";
import { useEffect, useState } from "react";
import defaultLogo from "../../../../apple/Apps/KotoMac/Assets.xcassets/AppIcon.appiconset/icon-128.png";

export type AssistantAvatarGlyph =
  | "logo"
  | "initial"
  | "sparkles"
  | "brain"
  | "zap"
  | "cpu"
  | "message-square";

export type AssistantAvatarColorPreset =
  | "blue"
  | "purple"
  | "cyan"
  | "green"
  | "orange"
  | "neutral";

export interface AssistantAvatarConfig {
  readonly mode: "default" | "glyph" | "image";
  readonly glyph: AssistantAvatarGlyph;
  readonly color: AssistantAvatarColorPreset;
  readonly imageDataUrl?: string | undefined;
}

const STORAGE_KEY = "koto.assistant.avatar.config.v1";
const CHANGE_EVENT = "koto:assistant-avatar-changed";

export const DEFAULT_ASSISTANT_AVATAR: AssistantAvatarConfig = {
  mode: "default",
  glyph: "sparkles",
  color: "blue",
};

export const AVATAR_GLYPH_OPTIONS: readonly {
  readonly id: Exclude<AssistantAvatarGlyph, "logo">;
  readonly label: string;
  readonly icon?: IconName;
}[] = [
  { id: "initial", label: "首字" },
  { id: "sparkles", label: "星光", icon: "sparkles" },
  { id: "brain", label: "思考", icon: "brain" },
  { id: "zap", label: "闪电", icon: "zap" },
  { id: "cpu", label: "核心", icon: "cpu" },
  { id: "message-square", label: "对话", icon: "message-square" },
];

export const AVATAR_COLOR_OPTIONS: readonly {
  readonly id: AssistantAvatarColorPreset;
  readonly label: string;
}[] = [
  { id: "blue", label: "蓝色" },
  { id: "purple", label: "紫色" },
  { id: "cyan", label: "青色" },
  { id: "green", label: "绿色" },
  { id: "orange", label: "橙色" },
  { id: "neutral", label: "石墨" },
];

export function loadAssistantAvatarConfig(): AssistantAvatarConfig {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_ASSISTANT_AVATAR;
    const parsed = JSON.parse(raw) as Partial<AssistantAvatarConfig>;
    const mode =
      parsed.mode === "glyph" || parsed.mode === "image" || parsed.mode === "default"
        ? parsed.mode
        : "default";
    const glyph: AssistantAvatarGlyph =
      parsed.glyph === "initial" ||
      parsed.glyph === "sparkles" ||
      parsed.glyph === "brain" ||
      parsed.glyph === "zap" ||
      parsed.glyph === "cpu" ||
      parsed.glyph === "message-square"
        ? parsed.glyph
        : "sparkles";
    const color: AssistantAvatarColorPreset =
      parsed.color === "blue" ||
      parsed.color === "purple" ||
      parsed.color === "cyan" ||
      parsed.color === "green" ||
      parsed.color === "orange" ||
      parsed.color === "neutral"
        ? parsed.color
        : "blue";
    const imageDataUrl =
      typeof parsed.imageDataUrl === "string" && parsed.imageDataUrl.startsWith("data:image/")
        ? parsed.imageDataUrl
        : undefined;
    if (mode === "image" && !imageDataUrl) {
      return { mode: "default", glyph, color };
    }
    return { mode, glyph, color, ...(imageDataUrl ? { imageDataUrl } : {}) };
  } catch {
    return DEFAULT_ASSISTANT_AVATAR;
  }
}

export function saveAssistantAvatarConfig(next: AssistantAvatarConfig): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors
  }
  window.dispatchEvent(new CustomEvent(CHANGE_EVENT, { detail: next }));
}

export function useAssistantAvatar(): [
  AssistantAvatarConfig,
  (next: AssistantAvatarConfig) => void,
] {
  const [config, setConfig] = useState<AssistantAvatarConfig>(() => loadAssistantAvatarConfig());

  useEffect(() => {
    const onChange = (event: Event) => {
      const detail = (event as CustomEvent<AssistantAvatarConfig>).detail;
      setConfig(detail ?? loadAssistantAvatarConfig());
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === STORAGE_KEY) setConfig(loadAssistantAvatarConfig());
    };
    window.addEventListener(CHANGE_EVENT, onChange);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(CHANGE_EVENT, onChange);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  return [config, saveAssistantAvatarConfig];
}

export async function readImageFileAsAvatarDataUrl(file: File): Promise<string> {
  const rawUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") resolve(reader.result);
      else reject(Error("invalid_image"));
    };
    reader.onerror = () => reject(Error("read_failed"));
    reader.readAsDataURL(file);
  });

  if (typeof document === "undefined") return rawUrl;
  return await new Promise<string>((resolve) => {
    const img = new Image();
    img.onload = () => {
      const maxDim = 256;
      const side = Math.min(img.width || maxDim, img.height || maxDim);
      const sx = Math.max(0, ((img.width || maxDim) - side) / 2);
      const sy = Math.max(0, ((img.height || maxDim) - side) / 2);
      const out = Math.min(maxDim, side || maxDim);
      const canvas = document.createElement("canvas");
      canvas.width = out;
      canvas.height = out;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        resolve(rawUrl);
        return;
      }
      ctx.drawImage(img, sx, sy, side, side, 0, 0, out, out);
      try {
        resolve(canvas.toDataURL("image/png"));
      } catch {
        resolve(rawUrl);
      }
    };
    img.onerror = () => resolve(rawUrl);
    img.src = rawUrl;
  });
}

export function AssistantAvatar({
  name,
  size = 24,
  config: configOverride,
  className = "",
}: {
  name: string;
  size?: number;
  config?: AssistantAvatarConfig | undefined;
  className?: string;
}) {
  const [stored] = useAssistantAvatar();
  const config = configOverride ?? stored;
  const initial = Array.from(name.trim() || "助")[0] ?? "助";
  const fontSize = Math.max(11, Math.round(size * 0.44));
  const iconSize = size >= 52 ? "lg" : size >= 36 ? "base" : "xs";

  if (config.mode === "image" && config.imageDataUrl) {
    return (
      <span
        className={`assistantAvatar isImage ${className}`}
        style={{ width: size, height: size }}
        aria-hidden="true"
      >
        <img src={config.imageDataUrl} width={size} height={size} alt="" />
      </span>
    );
  }

  if (config.mode === "glyph") {
    const glyphOption = AVATAR_GLYPH_OPTIONS.find((item) => item.id === config.glyph);
    return (
      <span
        className={`assistantAvatar isGlyph color-${config.color} ${className}`}
        style={{ width: size, height: size, fontSize }}
        aria-hidden="true"
      >
        {glyphOption?.icon ? <Icon name={glyphOption.icon} size={iconSize} /> : initial}
      </span>
    );
  }

  return (
    <span
      className={`assistantAvatar isDefault ${className}`}
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      <img src={defaultLogo} width={size} height={size} alt="" />
    </span>
  );
}
