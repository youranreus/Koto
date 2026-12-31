import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildProtocolJsonSchema } from "../src/index.ts";

interface JsonSchemaNode {
  $ref?: string;
  type?: string;
  const?: string;
  enum?: string[];
  items?: JsonSchemaNode;
  properties?: Record<string, JsonSchemaNode>;
  required?: string[];
  additionalProperties?: boolean | JsonSchemaNode;
  oneOf?: JsonSchemaNode[];
  anyOf?: JsonSchemaNode[];
}

interface ProtocolJsonSchema {
  $schema: string;
  title: string;
  protocolVersion: number;
  $ref?: string;
  $defs: Record<string, JsonSchemaNode>;
}

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDir, "../../..");

const jsonSchemaPath = resolve(repoRoot, "packages/protocol/generated/schema.json");
const swiftOutputPath = resolve(
  repoRoot,
  "apple/Packages/KotoProtocol/Sources/KotoProtocol/Generated/KotoProtocolGenerated.swift",
);

const SWIFT_KEYWORDS = new Set([
  "associatedtype",
  "class",
  "deinit",
  "enum",
  "extension",
  "fileprivate",
  "func",
  "import",
  "init",
  "inout",
  "internal",
  "let",
  "open",
  "operator",
  "private",
  "protocol",
  "public",
  "rethrows",
  "static",
  "struct",
  "subscript",
  "typealias",
  "var",
  "break",
  "case",
  "continue",
  "default",
  "defer",
  "do",
  "else",
  "fallthrough",
  "for",
  "guard",
  "if",
  "in",
  "repeat",
  "return",
  "switch",
  "where",
  "while",
  "as",
  "false",
  "is",
  "nil",
  "self",
  "Self",
  "super",
  "throw",
  "throws",
  "true",
  "try",
]);

function stableStringify(value: unknown): string {
  const sortValue = (input: unknown): unknown => {
    if (Array.isArray(input)) {
      return input.map(sortValue);
    }
    if (input !== null && typeof input === "object") {
      const entries = Object.entries(input as Record<string, unknown>).sort(([a], [b]) =>
        a < b ? -1 : a > b ? 1 : 0,
      );
      return Object.fromEntries(entries.map(([key, val]) => [key, sortValue(val)]));
    }
    return input;
  };
  return `${JSON.stringify(sortValue(value), null, 2)}\n`;
}

function toSwiftTypeName(defName: string): string {
  if (defName === "JsonValue") {
    return "KotoJSONValue";
  }
  return defName.startsWith("Koto") ? defName : `Koto${defName}`;
}

function toCamelCase(raw: string): string {
  const parts = raw.split(/[-_.]+/).filter((part) => part.length > 0);
  if (parts.length === 0) {
    throw new Error(`Cannot convert empty string to Swift identifier`);
  }
  const [first, ...rest] = parts;
  if (rest.length === 0 && first !== undefined && /^[a-z][a-zA-Z0-9]*$/.test(first)) {
    return escapeSwiftIdentifier(first);
  }
  const camel =
    (first ?? "").toLowerCase() +
    rest.map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase()).join("");
  return escapeSwiftIdentifier(camel);
}

function escapeSwiftIdentifier(name: string): string {
  return SWIFT_KEYWORDS.has(name) ? `\`${name}\`` : name;
}

function resolveRefName(ref: string): string {
  const prefix = "#/$defs/";
  if (!ref.startsWith(prefix)) {
    throw new Error(`Unsupported JSON Schema $ref: "${ref}"`);
  }
  return ref.slice(prefix.length);
}

function mapSchemaNodeToSwiftType(
  contextName: string,
  node: JsonSchemaNode,
  defs: Record<string, JsonSchemaNode>,
): string {
  if (node.$ref) {
    const refName = resolveRefName(node.$ref);
    if (!(refName in defs)) {
      throw new Error(`Unresolved $ref "${node.$ref}" in ${contextName}`);
    }
    return toSwiftTypeName(refName);
  }
  // Optional nullable fields need an explicit .null in addition to omission.
  if (node.anyOf?.some((member) => member.type === "null")) return "KotoJSONValue";
  if (node.type === "string" || typeof node.const === "string") {
    return "String";
  }
  if (node.type === "integer") {
    return "Int";
  }
  if (node.type === "number") {
    return "Double";
  }
  if (node.type === "boolean") {
    return "Bool";
  }
  if (node.type === "array" && node.items) {
    return `[${mapSchemaNodeToSwiftType(`${contextName}[]`, node.items, defs)}]`;
  }
  if (
    node.type === "object" &&
    node.additionalProperties &&
    typeof node.additionalProperties === "object"
  ) {
    const valueType = mapSchemaNodeToSwiftType(
      `${contextName}[value]`,
      node.additionalProperties,
      defs,
    );
    return `[String: ${valueType}]`;
  }
  throw new Error(`Unsupported JSON Schema node at "${contextName}": ${JSON.stringify(node)}`);
}

function renderJsonValueEnum(): string {
  return `public enum KotoJSONValue: Codable, Sendable, Equatable {
    case null
    case bool(Bool)
    case int(Int)
    case double(Double)
    case string(String)
    case array([KotoJSONValue])
    case object([String: KotoJSONValue])

    public init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() {
            self = .null
        } else if let boolValue = try? container.decode(Bool.self) {
            self = .bool(boolValue)
        } else if let intValue = try? container.decode(Int.self) {
            self = .int(intValue)
        } else if let doubleValue = try? container.decode(Double.self) {
            self = .double(doubleValue)
        } else if let stringValue = try? container.decode(String.self) {
            self = .string(stringValue)
        } else if let arrayValue = try? container.decode([KotoJSONValue].self) {
            self = .array(arrayValue)
        } else if let objectValue = try? container.decode([String: KotoJSONValue].self) {
            self = .object(objectValue)
        } else {
            throw DecodingError.dataCorruptedError(
                in: container,
                debugDescription: "Unsupported JSON value"
            )
        }
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .null:
            try container.encodeNil()
        case .bool(let value):
            try container.encode(value)
        case .int(let value):
            try container.encode(value)
        case .double(let value):
            try container.encode(value)
        case .string(let value):
            try container.encode(value)
        case .array(let value):
            try container.encode(value)
        case .object(let value):
            try container.encode(value)
        }
    }
}`;
}

function renderOpenEnum(defName: string, values: readonly string[]): string {
  if (values.length === 0) {
    throw new Error(`Enum "${defName}" must define at least one value`);
  }
  const typeName = toSwiftTypeName(defName);
  const cases = values.map((val) => ({
    raw: val,
    swiftCase: toCamelCase(val),
  }));

  const caseDecls = cases.map((c) => `    case ${c.swiftCase}`).join("\n");
  const decodeCases = cases
    .map((c) => `        case "${c.raw}":\n            self = .${c.swiftCase}`)
    .join("\n");
  const encodeCases = cases
    .map((c) => `        case .${c.swiftCase}:\n            try container.encode("${c.raw}")`)
    .join("\n");

  return `public enum ${typeName}: Codable, Sendable, Equatable {
${caseDecls}
    case unknown(String)

    public init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        let rawValue = try container.decode(String.self)
        switch rawValue {
${decodeCases}
        default:
            self = .unknown(rawValue)
        }
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
${encodeCases}
        case .unknown(let rawValue):
            try container.encode(rawValue)
        }
    }
}`;
}

function renderStruct(
  defName: string,
  node: JsonSchemaNode,
  defs: Record<string, JsonSchemaNode>,
): string {
  const typeName = toSwiftTypeName(defName);
  const properties = node.properties ?? {};
  const requiredFields = new Set(node.required ?? []);
  const propEntries = Object.entries(properties);
  if (propEntries.length === 0) {
    return `public struct ${typeName}: Codable, Sendable, Equatable {
    public init() {}
}`;
  }

  const fields = propEntries.map(([name, propNode]) => {
    const baseType = mapSchemaNodeToSwiftType(`${defName}.${name}`, propNode, defs);
    const isRequired = requiredFields.has(name);
    const swiftType = isRequired ? baseType : `${baseType}?`;
    const swiftName = escapeSwiftIdentifier(name);

    let defaultExpr: string | undefined;
    if (typeof propNode.const === "string") {
      defaultExpr = `"${propNode.const}"`;
    } else if (name === "protocolVersion" && isRequired) {
      defaultExpr = "KotoProtocolMetadata.protocolVersion";
    } else if (name === "capabilities" && swiftType === "[String]") {
      defaultExpr = "[]";
    } else if (!isRequired) {
      defaultExpr = "nil";
    }

    return { name, swiftName, swiftType, defaultExpr };
  });

  const storedProperties = fields
    .map((field) => `    public let ${field.swiftName}: ${field.swiftType}`)
    .join("\n");

  const initParams = fields
    .map((field) =>
      field.defaultExpr !== undefined
        ? `        ${field.swiftName}: ${field.swiftType} = ${field.defaultExpr}`
        : `        ${field.swiftName}: ${field.swiftType}`,
    )
    .join(",\n");

  const initAssignments = fields
    .map((field) => `        self.${field.swiftName} = ${field.swiftName}`)
    .join("\n");

  return `public struct ${typeName}: Codable, Sendable, Equatable {
${storedProperties}

    public init(
${initParams}
    ) {
${initAssignments}
    }
}`;
}

function renderDiscriminatedUnion(
  defName: string,
  node: JsonSchemaNode,
  defs: Record<string, JsonSchemaNode>,
): string {
  const typeName = toSwiftTypeName(defName);
  const key = node.oneOf?.every(
    (member) => member.$ref && defs[resolveRefName(member.$ref)]?.properties?.action?.const,
  )
    ? "action"
    : "type";
  const variants = (node.oneOf ?? []).map((member) => {
    if (!member.$ref) {
      throw new Error(`Discriminated union "${defName}" member must use $ref`);
    }
    const memberName = resolveRefName(member.$ref);
    const memberDef = defs[memberName];
    const discriminator = memberDef?.properties?.[key]?.const;
    if (typeof discriminator !== "string" || discriminator.length === 0) {
      throw new Error(
        `Discriminated union "${defName}" member "${memberName}" must define string const "${key}"`,
      );
    }
    return {
      discriminator,
      caseName: toCamelCase(discriminator),
      swiftType: toSwiftTypeName(memberName),
    };
  });

  if (variants.length === 0) {
    throw new Error(`Discriminated union "${defName}" must define oneOf members`);
  }

  const caseDecls = variants.map((v) => `    case ${v.caseName}(${v.swiftType})`).join("\n");
  const decodeCases = variants
    .map(
      (v) =>
        `        case "${v.discriminator}":\n            self = .${v.caseName}(try ${v.swiftType}(from: decoder))`,
    )
    .join("\n");
  const encodeCases = variants
    .map(
      (v) =>
        `        case .${v.caseName}(let payload):\n            try payload.encode(to: encoder)`,
    )
    .join("\n");

  return `public enum ${typeName}: Codable, Sendable, Equatable {
${caseDecls}

    private enum DiscriminatorKey: String, CodingKey {
        case ${key}
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: DiscriminatorKey.self)
        let frameType = try container.decode(String.self, forKey: .${key})
        switch frameType {
${decodeCases}
        default:
            throw DecodingError.dataCorruptedError(
                forKey: .${key},
                in: container,
                debugDescription: "Unknown ${typeName} ${key}: \\(frameType)"
            )
        }
    }

    public func encode(to encoder: Encoder) throws {
        switch self {
${encodeCases}
        }
    }
}`;
}

// A bare string status and an object payload have disjoint wire representations.
function renderObjectOrStatus(
  defName: string,
  node: JsonSchemaNode,
  defs: Record<string, JsonSchemaNode>,
): string {
  const members = (node.anyOf ?? []).map((member) => {
    if (!member.$ref) throw new Error(`Union "${defName}" member must use $ref`);
    return resolveRefName(member.$ref);
  });
  const object = members.find((name) => defs[name]?.type === "object");
  const status = members.find((name) => defs[name]?.type === "string" && defs[name]?.enum);
  if (members.length !== 2 || !object || !status) {
    throw new Error(`Union "${defName}" must contain an object and a string enum`);
  }
  return `public enum ${toSwiftTypeName(defName)}: Codable, Sendable, Equatable {
    case payload(${toSwiftTypeName(object)})
    case status(${toSwiftTypeName(status)})

    public init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if let status = try? container.decode(${toSwiftTypeName(status)}.self) {
            self = .status(status)
        } else {
            self = .payload(try container.decode(${toSwiftTypeName(object)}.self))
        }
    }

    public func encode(to encoder: Encoder) throws {
        switch self {
        case .payload(let payload):
            try payload.encode(to: encoder)
        case .status(let status):
            try status.encode(to: encoder)
        }
    }
}`;
}

function generateSwiftSource(schema: ProtocolJsonSchema): string {
  const defs = schema.$defs;
  const defNames = Object.keys(defs).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const sections: string[] = [
    `// DO NOT EDIT — generated by \`pnpm protocol:codegen\`.
// Source of truth: packages/protocol/src/ -> packages/protocol/generated/schema.json

import Foundation

public enum KotoProtocolMetadata: Sendable {
    public static let protocolVersion: Int = ${schema.protocolVersion}
}`,
  ];

  if ("JsonValue" in defs) {
    sections.push(renderJsonValueEnum());
  }

  const enumDefs: [string, JsonSchemaNode][] = [];
  const structDefs: [string, JsonSchemaNode][] = [];
  const unionDefs: [string, JsonSchemaNode][] = [];

  for (const name of defNames) {
    if (name === "JsonValue") {
      continue;
    }
    const def = defs[name];
    if (!def) {
      continue;
    }
    if (def.type === "string" && Array.isArray(def.enum)) {
      enumDefs.push([name, def]);
    } else if (def.type === "object" && def.properties) {
      structDefs.push([name, def]);
    } else if (Array.isArray(def.oneOf) || Array.isArray(def.anyOf)) {
      unionDefs.push([name, def]);
    } else {
      throw new Error(`Unsupported $defs entry "${name}": ${JSON.stringify(def)}`);
    }
  }

  for (const [name, def] of enumDefs) {
    sections.push(renderOpenEnum(name, def.enum ?? []));
  }
  for (const [name, def] of structDefs) {
    sections.push(renderStruct(name, def, defs));
  }
  for (const [name, def] of unionDefs) {
    sections.push(
      def.anyOf ? renderObjectOrStatus(name, def, defs) : renderDiscriminatedUnion(name, def, defs),
    );
  }

  return `${sections.join("\n\n")}\n`;
}

const protocolJsonSchema = buildProtocolJsonSchema() as unknown as ProtocolJsonSchema;

mkdirSync(dirname(jsonSchemaPath), { recursive: true });
writeFileSync(jsonSchemaPath, stableStringify(protocolJsonSchema), "utf8");

mkdirSync(dirname(swiftOutputPath), { recursive: true });
writeFileSync(swiftOutputPath, generateSwiftSource(protocolJsonSchema), "utf8");

console.log(`Generated ${jsonSchemaPath}`);
console.log(`Generated ${swiftOutputPath}`);
