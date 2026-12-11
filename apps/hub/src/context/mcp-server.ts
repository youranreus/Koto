import { randomUUID } from "node:crypto";
import {
  CODING_SESSION_STATUSES,
  codingSessionStatusSchema,
  formatKotoUri,
  HUB_SEARCH_SCOPES,
  hubMachinesListParamsSchema,
  hubProjectsListParamsSchema,
  hubSearchScopeSchema,
  hubSessionDiffSummaryParamsSchema,
  hubSessionTranscriptParamsSchema,
  type JsonObject,
  type JsonValue,
  MACHINE_STATUSES,
  PROJECT_FILE_READ_MAX_BYTES,
  PROJECT_FILE_READ_MAX_LINES,
  projectFileReadParamsSchema,
  projectGitStatusParamsSchema,
} from "@koto/protocol";
import { createKotoError, isKotoTransportError, KotoTransportError } from "@koto/transport";
import type { MachineProxyRouter } from "../machine-proxy.ts";
import type { HubStore } from "../store.ts";

/**
 * Strictly read-only M3 Hub MCP tool catalog (ADR-0002, ADR-0003).
 *
 * M3 invariant: ZERO cross-machine write primitives and ZERO remote PTY tools are registered
 * or dispatched by this server.
 */
export const HUB_MCP_READ_ONLY_TOOL_NAMES = [
  "koto_list_machines",
  "koto_list_projects",
  "koto_search_sessions",
  "koto_get_session_transcript",
  "koto_get_session_diff_summary",
  "koto_read_project_file",
  "koto_get_project_git_status",
] as const;

export type HubMcpReadOnlyToolName = (typeof HUB_MCP_READ_ONLY_TOOL_NAMES)[number];

export const MCP_DEFAULT_PROTOCOL_VERSION = "2025-03-26";
export const MCP_MAX_ACTIVE_SESSIONS = 128;
export const MCP_SESSION_TTL_MS = 30 * 60 * 1000; // 30 minutes

function expectPlainObject(raw: unknown, toolName: string): Record<string, unknown> {
  if (raw === undefined || raw === null) {
    return {};
  }
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new KotoTransportError(
      createKotoError(
        "invalid_request",
        `Arguments for "${toolName}" must be a JSON object`,
        false,
        {
          toolName,
        },
      ),
    );
  }
  return raw as Record<string, unknown>;
}

function optionalNonEmptyString(
  obj: Record<string, unknown>,
  key: string,
  toolName: string,
): string | undefined {
  const val = obj[key];
  if (val === undefined) {
    return undefined;
  }
  if (typeof val !== "string" || val.trim().length === 0) {
    throw new KotoTransportError(
      createKotoError("invalid_request", `"${key}" must be a non-empty string`, false, {
        toolName,
        field: key,
      }),
    );
  }
  return val;
}

function optionalIntRange(
  obj: Record<string, unknown>,
  key: string,
  min: number,
  max: number,
  toolName: string,
): number | undefined {
  const val = obj[key];
  if (val === undefined) {
    return undefined;
  }
  if (typeof val !== "number" || !Number.isInteger(val) || val < min || val > max) {
    throw new KotoTransportError(
      createKotoError(
        "invalid_request",
        `"${key}" must be an integer between ${min} and ${max}`,
        false,
        {
          toolName,
          field: key,
        },
      ),
    );
  }
  return val;
}

function parseProtocolSchema<T>(
  schema: {
    readonly safeParse: (input: unknown) =>
      | { readonly success: true; readonly data: T }
      | {
          readonly success: false;
          readonly error: { readonly issues: ReadonlyArray<{ readonly message: string }> };
        };
  },
  rawArgs: unknown,
  toolName: string,
): T {
  const parsed = schema.safeParse(rawArgs ?? {});
  if (!parsed.success) {
    throw new KotoTransportError(
      createKotoError(
        "invalid_request",
        parsed.error.issues[0]?.message ?? `Invalid arguments for MCP tool "${toolName}"`,
        false,
        { toolName },
      ),
    );
  }
  return parsed.data;
}

interface McpToolDescriptor {
  readonly name: HubMcpReadOnlyToolName;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly annotations: {
    readonly readOnlyHint: true;
    readonly destructiveHint: false;
    readonly idempotentHint: true;
    readonly openWorldHint: false;
  };
}

const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

export const HUB_MCP_TOOL_DESCRIPTORS: readonly McpToolDescriptor[] = [
  {
    name: "koto_list_machines",
    description:
      "List all enrolled Koto Machines (online and offline) with status, platform, and canonical koto://machine/<machineId> URIs. Works offline from Hub SQLite index.",
    inputSchema: {
      type: "object",
      properties: {
        status: {
          type: "string",
          enum: [...MACHINE_STATUSES],
          description: "Optional Machine status filter.",
        },
      },
      additionalProperties: false,
    },
    annotations: READ_ONLY_ANNOTATIONS,
  },
  {
    name: "koto_list_projects",
    description:
      "List all registered Koto Projects across Machines together with cross-machine repoIdentity soft-aggregation groups. Works offline from Hub SQLite index.",
    inputSchema: {
      type: "object",
      properties: {
        machineId: { type: "string", description: "Optional Machine ID filter." },
        repoIdentity: {
          type: "string",
          description: "Optional derived repoIdentity filter (soft-aggregated across Machines).",
        },
      },
      additionalProperties: false,
    },
    annotations: READ_ONLY_ANNOTATIONS,
  },
  {
    name: "koto_search_sessions",
    description:
      "Search historical and active Coding Sessions via Hub SQLite FTS5 by keyword, project, machine, repoIdentity, or status (or list sessions when query is omitted). Works offline even when target Machines are disconnected.",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description:
            "Optional FTS5 full-text search query across transcripts, diffs, and titles.",
        },
        machineId: { type: "string", description: "Optional Machine ID filter." },
        projectId: { type: "string", description: "Optional Project ID filter." },
        repoIdentity: { type: "string", description: "Optional repoIdentity filter." },
        status: {
          type: "string",
          enum: [...CODING_SESSION_STATUSES],
          description: "Optional Coding Session status filter.",
        },
        scope: {
          type: "string",
          enum: [...HUB_SEARCH_SCOPES],
          description: "Optional FTS5 search scope (default: all).",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 50,
          description: "Maximum results to return (default: 20).",
        },
        offset: {
          type: "integer",
          minimum: 0,
          description: "Pagination offset (default: 0).",
        },
      },
      additionalProperties: false,
    },
    annotations: READ_ONLY_ANNOTATIONS,
  },
  {
    name: "koto_get_session_transcript",
    description:
      "Paginated read of a Coding Session's normalized transcript stored in Hub SQLite. Works offline even when the owning Machine is disconnected.",
    inputSchema: {
      type: "object",
      required: ["sessionId"],
      properties: {
        sessionId: { type: "string", description: "Target Coding Session ID." },
        machineId: { type: "string", description: "Optional Machine ID." },
        afterSeq: {
          type: "integer",
          minimum: 0,
          description: "Return entries with sessionSeq > afterSeq.",
        },
        beforeSeq: {
          type: "integer",
          minimum: 1,
          description: "Return entries with sessionSeq < beforeSeq.",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 100,
          description: "Maximum transcript entries per page (default: 30).",
        },
        offset: { type: "integer", minimum: 0, description: "Pagination offset (default: 0)." },
      },
      additionalProperties: false,
    },
    annotations: READ_ONLY_ANNOTATIONS,
  },
  {
    name: "koto_get_session_diff_summary",
    description:
      "Read the compact Diff summary (changed file paths, additions/deletions, diffHash, branch) cached in Hub SQLite for a Coding Session. Works offline and flags stale=true when the Machine is offline.",
    inputSchema: {
      type: "object",
      required: ["sessionId"],
      properties: {
        sessionId: { type: "string", description: "Target Coding Session ID." },
        machineId: { type: "string", description: "Optional Machine ID." },
      },
      additionalProperties: false,
    },
    annotations: READ_ONLY_ANNOTATIONS,
  },
  {
    name: "koto_read_project_file",
    description:
      "Online read-only deep read: fetch a bounded UTF-8 source file snippet (max 400 lines / 64 KiB) from a registered Project on a live connected Machine. Immediately returns a structured machine_disconnected error if the Machine is offline.",
    inputSchema: {
      type: "object",
      required: ["projectId", "path"],
      properties: {
        projectId: { type: "string", description: "Registered Project ID." },
        path: {
          type: "string",
          description: "Relative file path inside the Project root or Worktree.",
        },
        machineId: {
          type: "string",
          description: "Optional Machine ID (resolved automatically from projectId).",
        },
        sessionId: {
          type: "string",
          description: "Optional Coding Session ID to read from its managed Worktree cwd.",
        },
        startLine: { type: "integer", minimum: 1, description: "1-based start line (default: 1)." },
        endLine: {
          type: "integer",
          minimum: 1,
          description: `1-based end line (span capped at ${PROJECT_FILE_READ_MAX_LINES} lines).`,
        },
        maxBytes: {
          type: "integer",
          minimum: 1,
          maximum: PROJECT_FILE_READ_MAX_BYTES,
          description: `Maximum UTF-8 bytes to read (max ${PROJECT_FILE_READ_MAX_BYTES}).`,
        },
      },
      additionalProperties: false,
    },
    annotations: READ_ONLY_ANNOTATIONS,
  },
  {
    name: "koto_get_project_git_status",
    description:
      "Online read-only deep read: inspect live git status (branch, upstream, ahead/behind, staged/unstaged/untracked entries) on a live connected Machine. Immediately returns a structured machine_disconnected error if the Machine is offline.",
    inputSchema: {
      type: "object",
      required: ["projectId"],
      properties: {
        projectId: { type: "string", description: "Registered Project ID." },
        machineId: {
          type: "string",
          description: "Optional Machine ID (resolved automatically from projectId).",
        },
        sessionId: {
          type: "string",
          description: "Optional Coding Session ID to inspect its managed Worktree cwd.",
        },
      },
      additionalProperties: false,
    },
    annotations: READ_ONLY_ANNOTATIONS,
  },
];

export interface HubMcpServerOptions {
  readonly store: HubStore;
  readonly proxyRouter: MachineProxyRouter;
  readonly version: string;
  readonly now?: () => number;
  readonly maxSessions?: number;
  readonly sessionTtlMs?: number;
}

export interface McpJsonRpcResponse {
  readonly statusCode: number;
  readonly sessionId?: string;
  readonly body?: Record<string, unknown>;
}

interface McpToolCallResult {
  readonly content: ReadonlyArray<{ readonly type: "text"; readonly text: string }>;
  readonly structuredContent: Record<string, unknown>;
  readonly isError: boolean;
}

function makeToolSuccess(data: Record<string, unknown>): McpToolCallResult {
  return {
    content: [{ type: "text", text: JSON.stringify(data) }],
    structuredContent: data,
    isError: false,
  };
}

function makeToolError(error: {
  readonly code: string;
  readonly message: string;
  readonly retryable: boolean;
  readonly details?: Record<string, unknown>;
}): McpToolCallResult {
  const payload = { error };
  return {
    content: [{ type: "text", text: JSON.stringify(payload) }],
    structuredContent: payload,
    isError: true,
  };
}

export class HubReadOnlyMcpServer {
  private readonly store: HubStore;
  private readonly proxyRouter: MachineProxyRouter;
  private readonly version: string;
  private readonly now: () => number;
  private readonly maxSessions: number;
  private readonly sessionTtlMs: number;
  private readonly activeSessions = new Map<string, number>();

  constructor(options: HubMcpServerOptions) {
    this.store = options.store;
    this.proxyRouter = options.proxyRouter;
    this.version = options.version;
    this.now = options.now ?? (() => Date.now());
    this.maxSessions = Math.max(1, options.maxSessions ?? MCP_MAX_ACTIVE_SESSIONS);
    this.sessionTtlMs = Math.max(1_000, options.sessionTtlMs ?? MCP_SESSION_TTL_MS);
  }

  deleteSession(sessionId: string): void {
    this.activeSessions.delete(sessionId);
  }

  getActiveSessionCount(): number {
    this.pruneExpiredSessions(this.now());
    return this.activeSessions.size;
  }

  private pruneExpiredSessions(nowMs: number): void {
    for (const [sessionId, lastSeenMs] of this.activeSessions) {
      if (nowMs - lastSeenMs > this.sessionTtlMs) {
        this.activeSessions.delete(sessionId);
      }
    }
  }

  private touchSession(sessionId: string, nowMs: number): void {
    // Re-insert to maintain LRU ordering (oldest-seen first).
    this.activeSessions.delete(sessionId);
    this.activeSessions.set(sessionId, nowMs);
    while (this.activeSessions.size > this.maxSessions) {
      const oldestKey = this.activeSessions.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      this.activeSessions.delete(oldestKey);
    }
  }

  async handleJsonRpc(
    rawPayload: unknown,
    incomingSessionId?: string,
  ): Promise<McpJsonRpcResponse> {
    if (typeof rawPayload !== "object" || rawPayload === null || Array.isArray(rawPayload)) {
      return {
        statusCode: 400,
        body: {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32600, message: "Invalid JSON-RPC request object" },
        },
      };
    }

    const msg = rawPayload as Record<string, unknown>;
    if (msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
      return {
        statusCode: 400,
        body: {
          jsonrpc: "2.0",
          id: (msg.id as string | number | null | undefined) ?? null,
          error: { code: -32600, message: "Request must specify jsonrpc='2.0' and string method" },
        },
      };
    }

    const hasId = Object.hasOwn(msg, "id") && msg.id !== undefined;
    const id = hasId ? (msg.id as string | number | null) : undefined;
    const method = msg.method;
    const params =
      typeof msg.params === "object" && msg.params !== null && !Array.isArray(msg.params)
        ? (msg.params as Record<string, unknown>)
        : {};

    const nowMs = this.now();
    this.pruneExpiredSessions(nowMs);
    const trimmedSessionId = incomingSessionId?.trim();

    if (method !== "initialize" && trimmedSessionId !== undefined && trimmedSessionId.length > 0) {
      if (!this.activeSessions.has(trimmedSessionId)) {
        return {
          statusCode: 404,
          body: {
            jsonrpc: "2.0",
            id: id ?? null,
            error: {
              code: -32001,
              message: `MCP session "${trimmedSessionId}" is unknown or expired; re-initialize required`,
            },
          },
        };
      }
      this.touchSession(trimmedSessionId, nowMs);
    }

    // Notifications (no id) return HTTP 202 Accepted with empty body per MCP Streamable HTTP spec.
    if (!hasId) {
      return { statusCode: 202 };
    }

    switch (method) {
      case "initialize": {
        const requestedVersion =
          typeof params.protocolVersion === "string" && params.protocolVersion.trim().length > 0
            ? params.protocolVersion.trim()
            : MCP_DEFAULT_PROTOCOL_VERSION;
        const sessionId =
          trimmedSessionId !== undefined &&
          trimmedSessionId.length > 0 &&
          this.activeSessions.has(trimmedSessionId)
            ? trimmedSessionId
            : randomUUID();
        this.touchSession(sessionId, nowMs);
        return {
          statusCode: 200,
          sessionId,
          body: {
            jsonrpc: "2.0",
            id,
            result: {
              protocolVersion: requestedVersion,
              capabilities: {
                tools: { listChanged: false },
              },
              serverInfo: {
                name: "koto-hub-readonly",
                version: this.version,
              },
            },
          },
        };
      }

      case "ping": {
        return {
          statusCode: 200,
          body: {
            jsonrpc: "2.0",
            id,
            result: {},
          },
        };
      }

      case "tools/list": {
        return {
          statusCode: 200,
          body: {
            jsonrpc: "2.0",
            id,
            result: {
              tools: HUB_MCP_TOOL_DESCRIPTORS,
            },
          },
        };
      }

      case "tools/call": {
        const toolName = typeof params.name === "string" ? params.name : "";
        const rawArgs = params.arguments;
        const callResult = await this.callTool(toolName, rawArgs);
        return {
          statusCode: 200,
          body: {
            jsonrpc: "2.0",
            id,
            result: callResult,
          },
        };
      }

      default: {
        return {
          statusCode: 200,
          body: {
            jsonrpc: "2.0",
            id,
            error: {
              code: -32601,
              message: `Method "${method}" is not supported by Koto Hub read-only MCP server`,
            },
          },
        };
      }
    }
  }

  async callTool(toolName: string, rawArgs: unknown): Promise<McpToolCallResult> {
    try {
      switch (toolName) {
        case "koto_list_machines": {
          const obj = expectPlainObject(rawArgs, toolName);
          const args = parseProtocolSchema(
            hubMachinesListParamsSchema,
            obj.status !== undefined ? { status: obj.status } : {},
            toolName,
          );
          const listed = this.store.listMachines(args);
          const machines = listed.machines.map((m) => ({
            ...m,
            uri: formatKotoUri({ kind: "machine", machineId: m.machineId }),
          }));
          const onlineCount = machines.filter((m) => m.status === "online").length;
          return makeToolSuccess({
            machines,
            onlineCount,
            offlineCount: machines.length - onlineCount,
            epochId: listed.epochId,
            hubSeq: listed.hubSeq,
          });
        }

        case "koto_list_projects": {
          const obj = expectPlainObject(rawArgs, toolName);
          const args = parseProtocolSchema(
            hubProjectsListParamsSchema,
            {
              ...(obj.machineId !== undefined ? { machineId: obj.machineId } : {}),
              ...(obj.repoIdentity !== undefined ? { repoIdentity: obj.repoIdentity } : {}),
            },
            toolName,
          );
          const listed = this.store.listProjects(args);
          const projects = listed.projects.map((p) => ({
            ...p,
            uri: formatKotoUri({
              kind: "project",
              machineId: p.machineId,
              projectId: p.projectId,
            }),
          }));
          return makeToolSuccess({
            projects,
            repoGroups: listed.repoGroups,
            epochId: listed.epochId,
            hubSeq: listed.hubSeq,
          });
        }

        case "koto_search_sessions": {
          const obj = expectPlainObject(rawArgs, toolName);
          const query = optionalNonEmptyString(obj, "query", toolName);
          const machineId = optionalNonEmptyString(obj, "machineId", toolName);
          const projectId = optionalNonEmptyString(obj, "projectId", toolName);
          const repoIdentity = optionalNonEmptyString(obj, "repoIdentity", toolName);
          const status =
            obj.status !== undefined
              ? parseProtocolSchema(codingSessionStatusSchema, obj.status, toolName)
              : undefined;
          const scope =
            obj.scope !== undefined
              ? parseProtocolSchema(hubSearchScopeSchema, obj.scope, toolName)
              : undefined;
          const limit = optionalIntRange(obj, "limit", 1, 50, toolName) ?? 20;
          const offset = optionalIntRange(obj, "offset", 0, 10_000, toolName) ?? 0;

          if (query !== undefined) {
            const searched = this.store.searchContext({
              query,
              ...(machineId !== undefined ? { machineId } : {}),
              ...(projectId !== undefined ? { projectId } : {}),
              ...(repoIdentity !== undefined ? { repoIdentity } : {}),
              ...(status !== undefined ? { status } : {}),
              ...(scope !== undefined ? { scope } : {}),
              limit,
              offset,
            });
            const hits = searched.hits.map((hit) => {
              const session = this.store.getSession(hit.sessionId);
              return {
                ...hit,
                ...(session !== undefined
                  ? {
                      status: session.status,
                      harnessId: session.harnessId,
                      ...(session.branch !== undefined ? { branch: session.branch } : {}),
                    }
                  : {}),
              };
            });
            return makeToolSuccess({
              mode: "fts5",
              query: searched.query,
              hits,
              totalCount: searched.totalCount,
              hasMore: searched.hasMore,
              epochId: searched.epochId,
            });
          }

          const listed = this.store.listSessions({
            ...(machineId !== undefined ? { machineId } : {}),
            ...(projectId !== undefined ? { projectId } : {}),
            ...(repoIdentity !== undefined ? { repoIdentity } : {}),
            ...(status !== undefined ? { status } : {}),
            limit,
            offset,
          });
          const sessions = listed.sessions.map((s) => ({
            ...s,
            uri: formatKotoUri({
              kind: "session",
              machineId: s.machineId,
              projectId: s.projectId,
              sessionId: s.sessionId,
            }),
          }));
          return makeToolSuccess({
            mode: "list",
            sessions,
            totalCount: listed.totalCount,
            hasMore: offset + sessions.length < listed.totalCount,
            epochId: listed.epochId,
            hubSeq: listed.hubSeq,
          });
        }

        case "koto_get_session_transcript": {
          const obj = expectPlainObject(rawArgs, toolName);
          const args = parseProtocolSchema(hubSessionTranscriptParamsSchema, obj, toolName);
          const limit = Math.min(args.limit ?? 30, 100);
          const transcript = this.store.getSessionTranscript(
            {
              ...args,
              limit,
              offset: args.offset ?? 0,
            },
            { nowMs: this.now() },
          );
          const session = this.store.getSession(args.sessionId);
          return makeToolSuccess({
            ...transcript,
            ...(session !== undefined
              ? {
                  sessionTitle: session.title,
                  sessionStatus: session.status,
                  uri: formatKotoUri({
                    kind: "session",
                    machineId: session.machineId,
                    projectId: session.projectId,
                    sessionId: session.sessionId,
                  }),
                }
              : {}),
          });
        }

        case "koto_get_session_diff_summary": {
          const obj = expectPlainObject(rawArgs, toolName);
          const args = parseProtocolSchema(hubSessionDiffSummaryParamsSchema, obj, toolName);
          const diff = this.store.getSessionDiffSummary(args);
          const session = this.store.getSession(args.sessionId);
          return makeToolSuccess({
            ...diff,
            ...(session !== undefined
              ? {
                  sessionTitle: session.title,
                  uri: formatKotoUri({
                    kind: "session",
                    machineId: session.machineId,
                    projectId: session.projectId,
                    sessionId: session.sessionId,
                  }),
                }
              : {}),
          });
        }

        case "koto_read_project_file": {
          const obj = expectPlainObject(rawArgs, toolName);
          const explicitMachineId = optionalNonEmptyString(obj, "machineId", toolName);
          const parsedParams = parseProtocolSchema(projectFileReadParamsSchema, obj, toolName);
          if (
            parsedParams.startLine !== undefined &&
            parsedParams.endLine !== undefined &&
            parsedParams.endLine < parsedParams.startLine
          ) {
            throw new KotoTransportError(
              createKotoError("invalid_request", "endLine must be >= startLine", false, {
                startLine: parsedParams.startLine,
                endLine: parsedParams.endLine,
              }),
            );
          }
          const resolvedMachineId = this.resolveReadTargetMachineId(
            parsedParams.projectId,
            explicitMachineId,
            parsedParams.sessionId,
          );
          const effectiveEndLine =
            parsedParams.endLine !== undefined
              ? Math.min(
                  parsedParams.endLine,
                  (parsedParams.startLine ?? 1) + PROJECT_FILE_READ_MAX_LINES - 1,
                )
              : undefined;
          const rpcParams = projectFileReadParamsSchema.parse({
            ...parsedParams,
            ...(effectiveEndLine !== undefined ? { endLine: effectiveEndLine } : {}),
          });

          const rawResult = await this.proxyRouter.forwardRpc({
            store: this.store,
            machineId: resolvedMachineId,
            method: "project.file.read",
            params: rpcParams as unknown as JsonObject,
          });
          return makeToolSuccess(this.ensureObjectResult(rawResult, "project.file.read"));
        }

        case "koto_get_project_git_status": {
          const obj = expectPlainObject(rawArgs, toolName);
          const explicitMachineId = optionalNonEmptyString(obj, "machineId", toolName);
          const rpcParams = parseProtocolSchema(projectGitStatusParamsSchema, obj, toolName);
          const resolvedMachineId = this.resolveReadTargetMachineId(
            rpcParams.projectId,
            explicitMachineId,
            rpcParams.sessionId,
          );

          const rawResult = await this.proxyRouter.forwardRpc({
            store: this.store,
            machineId: resolvedMachineId,
            method: "project.git.status",
            params: rpcParams as unknown as JsonObject,
          });
          return makeToolSuccess(this.ensureObjectResult(rawResult, "project.git.status"));
        }

        default: {
          return makeToolError({
            code: "forbidden",
            message: `Tool "${toolName}" is not exposed by Koto Hub M3 read-only MCP server`,
            retryable: false,
            details: { toolName },
          });
        }
      }
    } catch (err) {
      if (isKotoTransportError(err)) {
        return makeToolError({
          code: err.kotoError.code,
          message: err.kotoError.message,
          retryable: err.kotoError.retryable,
          ...(err.kotoError.details !== undefined
            ? { details: err.kotoError.details as Record<string, unknown> }
            : {}),
        });
      }
      return makeToolError({
        code: "internal_error",
        message: err instanceof Error ? err.message : String(err),
        retryable: false,
      });
    }
  }

  private resolveReadTargetMachineId(
    projectId: string,
    explicitMachineId?: string,
    sessionId?: string,
  ): string {
    const project = this.store.getProject(projectId);
    if (project !== undefined) {
      if (explicitMachineId !== undefined && project.machineId !== explicitMachineId) {
        throw new KotoTransportError(
          createKotoError(
            "invalid_request",
            `Project "${projectId}" belongs to machine "${project.machineId}", not "${explicitMachineId}"`,
            false,
            { projectId, machineId: explicitMachineId, ownerMachineId: project.machineId },
          ),
        );
      }
      return project.machineId;
    }

    if (explicitMachineId !== undefined) {
      return explicitMachineId;
    }

    if (sessionId !== undefined) {
      const fromSession = this.store.getSessionMachineId(sessionId);
      if (fromSession !== undefined) {
        return fromSession;
      }
    }

    throw new KotoTransportError(
      createKotoError(
        "not_found",
        `Project "${projectId}" not found in Hub index; pass an explicit machineId or register the project`,
        false,
        { projectId },
      ),
    );
  }

  private ensureObjectResult(raw: JsonValue | undefined, method: string): Record<string, unknown> {
    if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
      return raw as Record<string, unknown>;
    }
    throw new KotoTransportError(
      createKotoError("protocol_error", `Machine RPC "${method}" returned non-object result`, true),
    );
  }
}
