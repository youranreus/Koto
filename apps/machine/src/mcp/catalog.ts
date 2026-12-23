import { queryTools } from "./queries.ts";
export type Mode = "native" | "dynamic" | "proxy";
export const capabilities = {
  name: "koto_capabilities",
  description: "Show this machine and the scope of read-only project and coding session queries.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
};

export const search = {
  name: "koto_tool_search",
  description:
    "Find read-only local project and coding session tools by keyword. Use an empty query to list all.",
  inputSchema: {
    type: "object",
    properties: { query: { type: "string", maxLength: 128 } },
    required: ["query"],
    additionalProperties: false,
  },
};
export const proxy = {
  name: "koto_tool_call",
  description: "Run a local tool by the name and arguments found via koto_tool_search.",
  inputSchema: {
    type: "object",
    properties: { name: { type: "string" }, arguments: { type: "object" } },
    required: ["name"],
    additionalProperties: false,
  },
};

export function catalog(mode: Mode, visible: Set<string>) {
  if (mode === "native") return [capabilities, ...queryTools];
  if (mode === "proxy") return [capabilities, search, proxy];
  return [capabilities, search, ...queryTools.filter((t) => visible.has(t.name))];
}

const names = new Set([capabilities, search, proxy, ...queryTools].map((tool) => tool.name));
export function isLocalTool(name: unknown): name is string {
  return typeof name === "string" && names.has(name);
}

export const askUser = {
  name: "koto_ask_user",
  description:
    "Ask the user one or more questions in this session only when native questions are unavailable. Waits for answers keyed by question id.",
  inputSchema: {
    type: "object",
    required: ["questions"],
    additionalProperties: false,
    properties: {
      dismissible: { type: "boolean" },
      questions: {
        type: "array",
        minItems: 1,
        items: {
          type: "object",
          required: ["id", "question"],
          properties: {
            id: { type: "string" },
            question: { type: "string" },
            header: { type: "string" },
            multiSelect: { type: "boolean" },
            required: { type: "boolean" },
            allowCustom: { type: "boolean" },
            options: {
              type: "array",
              items: {
                type: "object",
                required: ["label"],
                properties: {
                  label: { type: "string" },
                  value: { type: "string" },
                  description: { type: "string" },
                },
              },
            },
          },
        },
      },
    },
  },
};
