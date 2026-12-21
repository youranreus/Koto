import type { LocalFileChange, LocalToolAction, LocalToolData } from "../onboarding-types.ts";
export function asPlainObject(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

const MAX_TOOL_OUTPUT_CHARS = 65_536;
const MAX_TOOL_DIFF_CHARS = 131_072;

function clampTail(text: string, maxChars: number): string {
  return text.length > maxChars ? text.slice(text.length - maxChars) : text;
}

function parseCommandActions(raw: unknown): LocalToolAction[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const actions: LocalToolAction[] = [];
  for (const entry of raw) {
    const rec = asPlainObject(entry);
    if (!rec || typeof rec.type !== "string") continue;
    actions.push({
      type: rec.type,
      ...(typeof rec.command === "string" ? { command: rec.command } : {}),
      ...(typeof rec.path === "string" || rec.path === null ? { path: rec.path } : {}),
      ...(typeof rec.query === "string" || rec.query === null ? { query: rec.query } : {}),
      ...(typeof rec.name === "string" ? { name: rec.name } : {}),
    });
  }
  return actions.length > 0 ? actions : undefined;
}

function parseFileChanges(raw: unknown): LocalFileChange[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const changes: LocalFileChange[] = [];
  for (const entry of raw) {
    const rec = asPlainObject(entry);
    if (!rec || typeof rec.path !== "string" || !rec.path) continue;
    const rawKind = rec.kind;
    let kind: "add" | "delete" | "update" = "update";
    let movePath: string | undefined;
    if (typeof rawKind === "string") {
      if (rawKind === "add" || rawKind === "create" || rawKind === "added") kind = "add";
      else if (rawKind === "delete" || rawKind === "deleted") kind = "delete";
    } else {
      const kindObj = asPlainObject(rawKind);
      if (kindObj?.type === "add") kind = "add";
      else if (kindObj?.type === "delete") kind = "delete";
      if (typeof kindObj?.move_path === "string" && kindObj.move_path) {
        movePath = kindObj.move_path;
      }
    }
    const diff =
      typeof rec.diff === "string" && rec.diff.length > 0
        ? rec.diff.slice(0, MAX_TOOL_DIFF_CHARS)
        : undefined;
    changes.push({
      path: rec.path,
      kind,
      ...(movePath ? { movePath } : {}),
      ...(diff ? { diff } : {}),
    });
  }
  return changes.length > 0 ? changes : undefined;
}

export function extractToolData(
  rawInput: unknown,
  rawOutput: unknown,
  previous?: LocalToolData,
): LocalToolData | undefined {
  const input = asPlainObject(rawInput);
  const output = asPlainObject(rawOutput);
  const next: LocalToolData = { ...(previous ?? {}) };
  if (input) {
    if (typeof input.command === "string" && input.command) next.command = input.command;
    else if (typeof input.cmd === "string" && input.cmd) next.command = input.cmd;
    if (typeof input.cwd === "string" && input.cwd) next.cwd = input.cwd;
    if (typeof input.path === "string" && input.path) next.path = input.path;
    else if (typeof input.file_path === "string" && input.file_path) next.path = input.file_path;
    else if (typeof input.filePath === "string" && input.filePath) next.path = input.filePath;
    else if (typeof input.file === "string" && input.file) next.path = input.file;
    if (typeof input.query === "string" && input.query) next.query = input.query;
    else if (typeof input.pattern === "string" && input.pattern) next.query = input.pattern;
    else if (typeof input.url === "string" && input.url) next.query = input.url;
    if (typeof input.grantRoot === "string" && input.grantRoot) next.grantRoot = input.grantRoot;
    if (typeof input.server === "string" && input.server) next.server = input.server;
    if (typeof input.tool === "string" && input.tool) next.tool = input.tool;
    if (typeof input.prompt === "string" && input.prompt) next.prompt = input.prompt;
    if (typeof input.model === "string" && input.model) next.model = input.model;
    if (input.arguments !== undefined) next.arguments = input.arguments;
    const actions = parseCommandActions(input.commandActions);
    if (actions) next.commandActions = actions;
    const changes = parseFileChanges(input.changes);
    if (changes) next.changes = changes;
  }
  if (output) {
    if (typeof output.output === "string") {
      next.output = clampTail(output.output, MAX_TOOL_OUTPUT_CHARS);
    } else if (typeof output.stdout === "string" || typeof output.stderr === "string") {
      const stdout = typeof output.stdout === "string" ? output.stdout : "";
      const stderr = typeof output.stderr === "string" ? output.stderr : "";
      const combined = [stdout, stderr].filter(Boolean).join(stdout.endsWith("\n") ? "" : "\n");
      if (combined) next.output = clampTail(combined, MAX_TOOL_OUTPUT_CHARS);
    }
    if (typeof output.exitCode === "number") next.exitCode = output.exitCode;
    if (typeof output.error === "string" && output.error) next.error = output.error;
    if (typeof output.progress === "string" && output.progress) next.progress = output.progress;
    if (typeof output.durationMs === "number" && output.durationMs >= 0)
      next.durationMs = output.durationMs;
    if (typeof output.declined === "boolean") next.declined = output.declined;
    if (typeof output.path === "string" && output.path && !next.path) next.path = output.path;
    if (output.result !== undefined) next.result = output.result;
    if (typeof output.success === "boolean") next.success = output.success;
    const outputChanges = parseFileChanges(output.changes);
    if (outputChanges) next.changes = outputChanges;
  }
  return Object.keys(next).length > 0 ? next : undefined;
}
