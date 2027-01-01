import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { JsonObject, MindBindingStatus, MindConnectorFrame } from "@koto/protocol";
import {
  htmlEnabled,
  htmlInstructions,
  htmlTools,
  previewHtml,
  renderHtml,
} from "@koto/transport/html-snapshots";
import {
  HUB_MCP_TOOL_DESCRIPTORS,
  HUB_MCP_WRITE_TOOL_NAMES,
  HubMcpServer,
  type HubMcpServerOptions,
} from "./mcp-server.ts";
import { buildHubSituationSnapshot } from "./situation.ts";

type Tool = Extract<MindConnectorFrame, { type: "tool" }>;
export function toolDenied() {
  return { isError: true, content: [{ type: "text", text: "当前请求无法使用此工具" }] };
}
export class MindTools {
  private readonly server: HubMcpServer;
  private readonly options: HubMcpServerOptions;
  private readonly db: DatabaseSync;
  constructor(db: DatabaseSync, options: HubMcpServerOptions) {
    this.db = db;
    this.options = options;
    this.server = new HubMcpServer(options);
  }
  cancel(machineId?: string) {
    this.options.dispatchEngine?.cancelMindProposals(machineId);
  }
  grants(enabled: (id: string) => boolean) {
    const { store, dispatchEngine } = this.options;
    if (!dispatchEngine) return [];
    const { projects } = store.listProjects();
    const grouped = Map.groupBy(projects, (p) => p.machineId);
    return store.listMachines().machines.flatMap((machine) => {
      const machineId = machine.machineId;
      const active = enabled(machineId);
      return [undefined, ...(grouped.get(machineId) ?? [])].map((project) => {
        const policy = dispatchEngine.computeEffectivePolicy(machine, project);
        return {
          machineId,
          ...(project ? { projectId: project.projectId } : {}),
          name: project?.name ?? machine.name,
          authorizationLevel: policy.effectiveAuthorizationLevel,
          mindMaxRuntimeMode: policy.effectiveMindMaxRuntimeMode,
          enabled: active,
        };
      });
    });
  }
  async call(
    status: MindBindingStatus,
    frame: Tool,
    activeTurn: string | undefined,
    publish?: Parameters<typeof renderHtml>[1],
    scratchMedia = false,
  ): Promise<JsonObject> {
    const { bindingId, sessionId, capabilities } = status;
    const { source, name, requestId } = frame;
    if (!bindingId || !sessionId) return toolDenied();
    if (
      source.kind === "koto"
        ? source.sessionId !== sessionId || source.turnId !== activeTurn
        : !status.trustedChannels
    )
      return toolDenied();
    const write = (key: string) => HUB_MCP_WRITE_TOOL_NAMES.some((n) => n === key);
    const allowed = (key: string) => capabilities.includes(write(key) ? "dispatch" : "context");
    const pages = source.kind === "koto" && publish && allowed("html_render") && htmlEnabled();
    if (name === "tools/list")
      return JSON.parse(
        JSON.stringify({
          tools: [
            ...HUB_MCP_TOOL_DESCRIPTORS.filter((t) => allowed(t.name)),
            ...(pages ? htmlTools() : []),
          ],
        }),
      );
    if (!allowed(name)) return toolDenied();
    if (name === "html_preview" && pages)
      return JSON.parse(JSON.stringify(await previewHtml(frame.arguments)));
    if (name === "html_render" && pages)
      return JSON.parse(JSON.stringify(await renderHtml(frame.arguments, publish)));
    if (name === "situation") {
      if (source.kind !== "koto") return toolDenied();
      // Only the authenticated private turn can see these assistant messages.
      const recentAssistantNotices = this.db
        .prepare(
          "SELECT json_extract(message,'$.text') AS text, json_extract(message,'$.createdAt') AS createdAt FROM mind_visible_messages WHERE session_id=? AND role='assistant' AND turn_id GLOB 'delivery-*' ORDER BY rowid DESC LIMIT 3",
        )
        .all(sessionId)
        .map((row) => ({ createdAt: row.createdAt, text: String(row.text).slice(0, 1500) }));
      return JSON.parse(
        JSON.stringify({
          ...(pages && {
            previewInstructions:
              htmlInstructions() +
              (scratchMedia
                ? " For private files you create, use $HERMES_HOME/cache/scratch/ and reference the actual absolute path in Markdown. Embed images, audio and video with ![label](path) and link PDFs with [label](path). Files must remain available on the assistant host."
                : ""),
          }),
          ...(recentAssistantNotices.length && { recentAssistantNotices }),
          ...(await buildHubSituationSnapshot(this.options)),
        }),
      );
    }
    const trustedChannel = source.kind === "trusted";
    const sourceMindTurnId =
      trustedChannel && source.turnId
        ? "channel-" +
          createHash("sha256")
            .update(JSON.stringify([source.channel, source.senderId, source.turnId]))
            .digest("hex")
        : source.turnId;
    const invoke = async () =>
      JSON.parse(
        JSON.stringify(
          await this.server.callTool(
            name,
            {
              ...frame.arguments,
              sourceMindSessionId: sessionId,
              sourceMindTurnId,
            },
            trustedChannel,
          ),
        ),
      );
    if (!write(name)) return invoke();
    // Reserve before the first asynchronous operation. An interrupted write stays uncertain.
    const input = JSON.stringify(frame);
    const row = this.db
      .prepare("SELECT input,result FROM mind_tool_receipts WHERE binding=? AND request=?")
      .get(bindingId, requestId);
    if (row)
      return row.input === input && row.result ? JSON.parse(String(row.result)) : toolDenied();
    this.db
      .prepare("INSERT INTO mind_tool_receipts VALUES(?,?,?,NULL)")
      .run(bindingId, requestId, input);
    const result = await invoke();
    this.db
      .prepare("UPDATE mind_tool_receipts SET result=? WHERE binding=? AND request=?")
      .run(JSON.stringify(result), bindingId, requestId);
    return result;
  }
}
