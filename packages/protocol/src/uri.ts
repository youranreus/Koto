import { z } from "zod";

export const ENROLL_ROLES = ["client", "machine"] as const;
export const enrollRoleSchema = z.enum(ENROLL_ROLES);
export type EnrollRole = z.infer<typeof enrollRoleSchema>;

export class KotoUriError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "KotoUriError";
  }
}

function isSafePathSegment(value: string): boolean {
  if (value.length === 0 || value === "." || value === "..") {
    return false;
  }
  if (value.includes("/") || value.includes("\\")) {
    return false;
  }
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f || /\s/.test(value[i] ?? "")) {
      return false;
    }
  }
  return true;
}

function isValidHubUrl(value: string): boolean {
  if (value.length === 0) {
    return false;
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  return (
    (parsed.protocol === "https:" || parsed.protocol === "http:") && parsed.hostname.length > 0
  );
}

const safeSegmentSchema = z.string().refine(isSafePathSegment, {
  message: "Invalid Koto URI path segment",
});

const hubUrlSchema = z.string().refine(isValidHubUrl, {
  message: "Enrollment hub must be a valid http(s) URL",
});

export const kotoUriSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("project"),
    machineId: safeSegmentSchema,
    projectId: safeSegmentSchema,
  }),
  z.object({
    kind: z.literal("session"),
    machineId: safeSegmentSchema,
    projectId: safeSegmentSchema,
    sessionId: safeSegmentSchema,
  }),
  z.object({
    kind: z.literal("kanban"),
    taskId: safeSegmentSchema,
  }),
  z.object({
    kind: z.literal("enroll"),
    hub: hubUrlSchema,
    code: z.string().min(1),
    role: enrollRoleSchema,
  }),
]);
export type KotoUri = z.infer<typeof kotoUriSchema>;

function decodeSegment(raw: string, label: string): string {
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    throw new KotoUriError(`Malformed percent-encoding in ${label}`);
  }
  if (!isSafePathSegment(decoded)) {
    throw new KotoUriError(`Invalid ${label} segment: "${decoded}"`);
  }
  return decoded;
}

function splitRawPath(rawPath: string): string[] {
  if (rawPath === "" || rawPath === "/") {
    return [];
  }
  if (!rawPath.startsWith("/")) {
    throw new KotoUriError(`Unexpected path format: "${rawPath}"`);
  }
  const body = rawPath.slice(1);
  if (body.endsWith("/")) {
    throw new KotoUriError("Koto URI must not end with a trailing slash");
  }
  const segments = body.split("/");
  if (segments.some((seg) => seg.length === 0)) {
    throw new KotoUriError("Koto URI must not contain empty path segments");
  }
  return segments;
}

function parseEnrollQuery(rawQuery: string): KotoUri {
  if (rawQuery.length === 0) {
    throw new KotoUriError("koto://enroll requires hub, code, and role query parameters");
  }

  const seen = new Set<string>();
  const params = new Map<string, string>();
  const allowedKeys = new Set(["hub", "code", "role"]);

  for (const pair of rawQuery.split("&")) {
    const eqIndex = pair.indexOf("=");
    if (eqIndex <= 0) {
      throw new KotoUriError(`Malformed query parameter: "${pair}"`);
    }
    const rawKey = pair.slice(0, eqIndex);
    const rawVal = pair.slice(eqIndex + 1);

    let key: string;
    let value: string;
    try {
      key = decodeURIComponent(rawKey);
      value = decodeURIComponent(rawVal);
    } catch {
      throw new KotoUriError(`Malformed percent-encoding in query parameter "${rawKey}"`);
    }

    if (!allowedKeys.has(key)) {
      throw new KotoUriError(`Unexpected query parameter "${key}" in koto://enroll URI`);
    }
    if (seen.has(key)) {
      throw new KotoUriError(`Duplicate query parameter "${key}" in koto://enroll URI`);
    }
    seen.add(key);
    params.set(key, value);
  }

  const hub = params.get("hub");
  const code = params.get("code");
  const role = params.get("role");

  if (hub === undefined || code === undefined || role === undefined) {
    throw new KotoUriError("koto://enroll requires hub, code, and role query parameters");
  }

  const parsed = kotoUriSchema.safeParse({
    kind: "enroll",
    hub,
    code,
    role,
  });
  if (!parsed.success) {
    throw new KotoUriError(parsed.error.issues[0]?.message ?? "Invalid koto://enroll URI");
  }
  return parsed.data;
}

export function parseKotoUri(input: string): KotoUri {
  if (typeof input !== "string" || input.length === 0) {
    throw new KotoUriError("Koto URI must be a non-empty string");
  }

  if (input.includes("#")) {
    throw new KotoUriError("Koto URI must not contain a fragment");
  }

  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//.exec(input);
  if (!schemeMatch) {
    throw new KotoUriError(`Invalid URI format: "${input}"`);
  }

  const scheme = (schemeMatch[1] ?? "").toLowerCase();
  if (scheme !== "koto") {
    throw new KotoUriError(`Unsupported URI scheme "${scheme}": expected "koto"`);
  }

  const remainder = input.slice(schemeMatch[0].length);
  const queryIndex = remainder.indexOf("?");
  const authorityAndPath = queryIndex === -1 ? remainder : remainder.slice(0, queryIndex);
  const rawQuery = queryIndex === -1 ? "" : remainder.slice(queryIndex + 1);

  const slashIndex = authorityAndPath.indexOf("/");
  const authority = slashIndex === -1 ? authorityAndPath : authorityAndPath.slice(0, slashIndex);
  const rawPath = slashIndex === -1 ? "" : authorityAndPath.slice(slashIndex);

  if (authority.length === 0 || authority.includes("@") || authority.includes(":")) {
    throw new KotoUriError(`Invalid Koto URI authority: "${authority}"`);
  }

  const kindHost = authority.toLowerCase();

  if (kindHost === "enroll") {
    if (rawPath !== "") {
      throw new KotoUriError(`koto://enroll must not include a path: "${rawPath}"`);
    }
    return parseEnrollQuery(rawQuery);
  }

  if (queryIndex !== -1) {
    throw new KotoUriError(`koto://${kindHost} must not include query parameters`);
  }

  const segments = splitRawPath(rawPath);

  if (kindHost === "kanban") {
    if (segments.length !== 1) {
      throw new KotoUriError("koto://kanban URI must match koto://kanban/<taskId>");
    }
    const taskId = decodeSegment(segments[0] ?? "", "taskId");
    return { kind: "kanban", taskId };
  }

  if (kindHost === "machine") {
    if (segments.length === 3 && segments[1] === "project") {
      const machineId = decodeSegment(segments[0] ?? "", "machineId");
      const projectId = decodeSegment(segments[2] ?? "", "projectId");
      return { kind: "project", machineId, projectId };
    }
    if (segments.length === 5 && segments[1] === "project" && segments[3] === "session") {
      const machineId = decodeSegment(segments[0] ?? "", "machineId");
      const projectId = decodeSegment(segments[2] ?? "", "projectId");
      const sessionId = decodeSegment(segments[4] ?? "", "sessionId");
      return { kind: "session", machineId, projectId, sessionId };
    }
    throw new KotoUriError(
      "koto://machine URI must match koto://machine/<machineId>/project/<projectId>[/session/<sessionId>]",
    );
  }

  throw new KotoUriError(`Unknown Koto URI target "${authority}"`);
}

export function safeParseKotoUri(
  input: string,
): { ok: true; value: KotoUri } | { ok: false; error: string } {
  try {
    return { ok: true, value: parseKotoUri(input) };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export function formatKotoUri(uri: KotoUri): string {
  const validated = kotoUriSchema.safeParse(uri);
  if (!validated.success) {
    throw new KotoUriError(validated.error.issues[0]?.message ?? "Invalid Koto URI object");
  }

  const value = validated.data;
  switch (value.kind) {
    case "project":
      return `koto://machine/${encodeURIComponent(value.machineId)}/project/${encodeURIComponent(value.projectId)}`;
    case "session":
      return `koto://machine/${encodeURIComponent(value.machineId)}/project/${encodeURIComponent(value.projectId)}/session/${encodeURIComponent(value.sessionId)}`;
    case "kanban":
      return `koto://kanban/${encodeURIComponent(value.taskId)}`;
    case "enroll":
      return `koto://enroll?hub=${encodeURIComponent(value.hub)}&code=${encodeURIComponent(value.code)}&role=${encodeURIComponent(value.role)}`;
  }
}

export const kotoUriStringSchema = z.string().superRefine((value, ctx) => {
  const result = safeParseKotoUri(value);
  if (!result.ok) {
    ctx.addIssue({
      code: "custom",
      message: result.error,
    });
  }
});
