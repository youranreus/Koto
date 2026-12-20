import { accessSync, constants, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join, resolve } from "node:path";
import type { HarnessPermissionOption, HarnessPromptAttachment } from "./adapter.ts";

export function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

// Leave headroom for base64, framing and the prompt. Excess inputs remain available by path.
export const EMBEDDED_ATTACHMENT_BUDGET = 8 * 1024 * 1024;

export function formatAttachmentFallbackNote(attachment: HarnessPromptAttachment): string {
  return `[Attachment: ${attachment.filename} (${attachment.mimeType}, ${attachment.sizeBytes} bytes) at ${attachment.filePath}]`;
}

export function buildStandardApprovalOptions(): HarnessPermissionOption[] {
  return [
    { optionId: "accept", name: "Allow Once", kind: "allow_once", decision: "accept" },
    {
      optionId: "acceptForSession",
      name: "Allow for Session",
      kind: "allow_session",
      decision: "acceptForSession",
    },
    {
      optionId: "acceptAlways",
      name: "Allow Always",
      kind: "allow_always",
      decision: "acceptAlways",
    },
    { optionId: "decline", name: "Decline", kind: "reject_once", decision: "decline" },
  ];
}

function isExecutableFile(filePath: string): boolean {
  try {
    const stat = statSync(filePath);
    if (!stat.isFile()) {
      return false;
    }
    accessSync(filePath, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolves a command name or path to an executable file on disk using the provided env PATH.
 */
export function expandHomePath(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (trimmed === "~") {
    return homedir();
  }
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return join(homedir(), trimmed.slice(2));
  }
  return trimmed;
}

export function mergeRuntimeEnv(
  baseEnv: NodeJS.ProcessEnv,
  customEnv?: Readonly<Record<string, string>>,
  homeEnvKey?: string,
  homeDir?: string,
): NodeJS.ProcessEnv {
  const merged: NodeJS.ProcessEnv = { ...baseEnv };
  if (homeEnvKey !== undefined && homeDir !== undefined && homeDir.trim().length > 0) {
    merged[homeEnvKey] = expandHomePath(homeDir);
  }
  if (customEnv !== undefined) {
    for (const [key, value] of Object.entries(customEnv)) {
      merged[key] = value;
    }
  }
  return merged;
}

export function resolveExecutablePath(
  command: string,
  env?: NodeJS.ProcessEnv,
): string | undefined {
  const trimmed = command.trim();
  if (trimmed.length === 0) {
    return undefined;
  }

  if (isAbsolute(trimmed) || trimmed.includes("/") || trimmed.includes("\\")) {
    const candidate = resolve(trimmed);
    return isExecutableFile(candidate) ? candidate : undefined;
  }

  const pathEnv = env?.PATH ?? process.env.PATH ?? "";
  for (const dir of pathEnv.split(delimiter)) {
    const cleanDir = dir.trim();
    if (cleanDir.length === 0) {
      continue;
    }
    const candidate = join(cleanDir, trimmed);
    if (isExecutableFile(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

const DISABLED_THINKING_LEVELS = new Set(["off", "disabled", "none"]);

export function isDisabledThinkingLevel(value: string): boolean {
  return DISABLED_THINKING_LEVELS.has(value.trim().toLowerCase());
}

export function formatThinkingLevelLabel(value: string): string {
  const normalized = value.trim().toLowerCase();
  if (isDisabledThinkingLevel(normalized)) {
    return "Off";
  }
  switch (normalized) {
    case "minimal":
      return "Minimal";
    case "low":
      return "Low";
    case "medium":
      return "Medium";
    case "high":
      return "High";
    case "xhigh":
      return "Extra";
    case "max":
      return "Max";
    case "adaptive":
      return "Adaptive";
    default:
      return value.length > 0 ? `${value.charAt(0).toUpperCase()}${value.slice(1)}` : value;
  }
}

const AUTH_ERROR_PATTERNS: readonly RegExp[] = [
  /\bauth_required\b/i,
  /\bunauthenticated\b/i,
  /\bunauthorized\b/i,
  /\bnot logged in\b/i,
  /\blogin required\b/i,
  /\bplease log in\b/i,
  /\bsign in\b/i,
  /\binvalid api key\b/i,
  /\bmissing api key\b/i,
  /\bauthentication required\b/i,
  /\brequires authentication\b/i,
  /\bnot authenticated\b/i,
];

export function isAuthErrorMessage(message: string): boolean {
  return AUTH_ERROR_PATTERNS.some((pattern) => pattern.test(message));
}
