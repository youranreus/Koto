import { setTimeout as delay } from "node:timers/promises";
import type { ToolCallSummary } from "@koto/protocol";
import { isLocalTool } from "../mcp/catalog.ts";
import { type AcpJsonRpcClient, AcpJsonRpcError } from "./acp-jsonrpc.ts";
import type {
  HarnessPromptCallbacks,
  HarnessRuntimeContext,
  HarnessToolCallUpdate,
  KotoMcp,
} from "./adapter.ts";
import { asRecord } from "./shared.ts";

export function stdio({ command, args, env }: KotoMcp) {
  return { command, args, env };
}

export function withTools(context: HarnessRuntimeContext | undefined, mcp: KotoMcp | undefined) {
  const tools = mcp?.instructions();
  return context && tools
    ? { ...context, dynamic: [context.dynamic, tools].join("\n\n") }
    : context;
}

// Never retry a timeout or ambiguous transport failure: a session may already exist.
export async function registerSession<T>(
  proc: { client: AcpJsonRpcClient; kotoMcp?: KotoMcp },
  mcp: KotoMcp | undefined,
  open: (server?: KotoMcp) => Promise<T>,
) {
  if (!mcp) return open();
  try {
    proc.client.redact(mcp.env.KOTO_MCP_TOKEN);
    const response = await open(mcp);
    proc.kotoMcp = mcp;
    await waitForDiscovery(mcp);
    return response;
  } catch (error) {
    if (
      !(error instanceof AcpJsonRpcError) ||
      error.code !== -32602 ||
      !/mcp_servers|mcpServers|MCP server/i.test(error.message)
    )
      throw error;
    return open();
  }
}

type TimelineCall = HarnessToolCallUpdate | ToolCallSummary;
function queryDetails(call: TimelineCall, server: string) {
  if (call.kind && !["mcp", "other", "read", "search"].includes(call.kind)) return;
  const input = asRecord(call.rawInput);
  if (input?.server && input.server !== server) return;
  const title = typeof input?.tool === "string" ? input.tool : (call.title ?? "");
  const tool = title.replace(new RegExp(`^(?:mcp__${server}__|${server}[/:. ]+)`), "");
  if (server !== "koto" && title === tool && !input?.server) return;
  // Keep preview payloads out of the transcript without granting them the
  // automatic permission used for read-only local queries.
  if (tool === "html_preview" || tool === "html_render") {
    return {
      title: tool === "html_preview" ? "检查页面" : "展示页面",
      kind: "mcp",
      rawInput: { server: "koto", tool, arguments: {} },
    };
  }
  if (!isLocalTool(tool)) return;
  let args = input?.tool ? asRecord(input.arguments) : input;
  const proxy = tool === "koto_tool_call";
  const name = proxy && isLocalTool(args?.name) ? args.name : tool;
  if (proxy) args = asRecord(args?.arguments);
  const target: Record<string, string> = {};
  for (const key of ["projectId", "sessionId", "query", "level"]) {
    const value = args?.[key];
    if (typeof value === "string") target[key] = value.replace(/\s+/g, " ").slice(0, 96);
  }
  return {
    title: [name, ...Object.values(target)].join(" · "),
    kind: "mcp",
    rawInput: { server: "koto", tool: name, arguments: target },
  };
}

function resultSummary(call: TimelineCall) {
  if (call.status === "failed") return "查询失败";
  if (call.status === "cancelled") return "查询已取消";
  if (call.status !== "completed") return;
  const output = asRecord(call.rawOutput);
  const result = asRecord(output?.result) ?? output;
  const items = asRecord(result?.structuredContent)?.items ?? result?.items;
  return Array.isArray(items) ? `返回 ${items.length} 条记录` : "查询完成";
}

// Only keep the query target between events. ACP and Claude can deliver results
// without repeating the original tool name, or emit progress before completion.
export function summarizeQueries(
  callbacks: HarnessPromptCallbacks,
  server: string | undefined,
): HarnessPromptCallbacks {
  if (!server) return callbacks;
  const boundServer = server;
  const calls = new Map<string, NonNullable<ReturnType<typeof queryDetails>>>();
  function summarize(call: TimelineCall) {
    const previous = calls.get(call.toolCallId);
    const query =
      (call.rawInput || !previous ? queryDetails(call, boundServer) : undefined) ?? previous;
    if (!query) return;
    calls.set(call.toolCallId, query);
    const output = asRecord(call.rawOutput);
    const failed = output?.isError === true || asRecord(output?.result)?.isError === true;
    const status = failed ? "failed" : call.status;
    const result = query.rawInput.tool.startsWith("html_")
      ? undefined
      : failed
        ? "查询失败"
        : resultSummary(call);
    return {
      toolCallId: call.toolCallId,
      ...query,
      ...(status ? { status } : {}),
      ...(result ? { rawOutput: { result } } : {}),
    };
  }
  return {
    ...callbacks,
    onToolCall(call) {
      const safe = summarize(call);
      callbacks.onToolCall(safe ? { ...safe, status: safe.status ?? call.status } : call);
    },
    onToolCallUpdate(call) {
      callbacks.onToolCallUpdate(summarize(call) ?? call);
    },
  };
}

// Native clients can complete session startup before sending tools/list.
// Wait only once, and leave subsequent reconnects to the live readiness signal.
export async function waitForDiscovery(mcp: KotoMcp | undefined) {
  if (!mcp) return;
  for (let i = 0; i < 10 && !mcp.instructions(); i++) await delay(25);
}
