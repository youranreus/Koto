import { useLexicalNodeSelection } from "@lexical/react/useLexicalNodeSelection";
import { DecoratorNode, type NodeKey, type SerializedLexicalNode } from "lexical";
import type { ReactNode } from "react";
import styles from "./composer.module.css";
import { FileIcon } from "./file-icon.tsx";
import { MachineIcon } from "./machine-icon.tsx";
import type { KotoReferenceKind } from "./mentions.ts";
import { Icon } from "./widgets.tsx";

export type MentionData = {
  kind: "skill" | "file" | "directory" | "command" | "quote" | KotoReferenceKind;
  label: string;
  token: string;
};
type SerializedMention = SerializedLexicalNode & { mention: MentionData };

function Mention({ nodeKey, mention }: { nodeKey: NodeKey; mention: MentionData }) {
  const [selected, select, clear] = useLexicalNodeSelection(nodeKey);
  return (
    <button
      type="button"
      tabIndex={-1}
      aria-pressed={selected}
      data-chip={mention.label}
      data-mention-kind={mention.kind}
      className={styles.chip}
      data-selected={selected}
      title={mention.kind === "quote" ? mention.label : mention.token}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => {
        clear();
        select(true);
      }}
    >
      {mention.kind === "file" ? (
        <FileIcon path={mention.label} />
      ) : mention.kind === "directory" || mention.kind === "project" ? (
        <Icon name="folder" size="sm" />
      ) : mention.kind === "machine" ? (
        <MachineIcon target={mention} size="sm" />
      ) : mention.kind === "session" ? (
        <Icon name="messages" size="sm" />
      ) : mention.kind === "task" ? (
        <Icon name="columns-2" size="sm" />
      ) : mention.kind === "quote" ? (
        <Icon name="undo-2" size="sm" />
      ) : (
        <Icon name={mention.kind === "skill" ? "zap" : "terminal"} size="sm" />
      )}
      <span>{mention.label}</span>
    </button>
  );
}

// The editor treats a mention as a single selectable object. Only its transport
// spelling (including the separator) is exposed to the prompt and clipboard.
export class MentionNode extends DecoratorNode<ReactNode> {
  __mention: MentionData;
  constructor(mention: MentionData = { kind: "file", label: "", token: "" }, key?: NodeKey) {
    super(key);
    this.__mention = mention;
  }
  static override getType() {
    return "koto-mention";
  }
  static override clone(node: MentionNode) {
    return new MentionNode(node.__mention, node.__key);
  }
  static override importJSON(value: SerializedMention) {
    return new MentionNode(value.mention);
  }
  override exportJSON(): SerializedMention {
    return { ...super.exportJSON(), mention: this.__mention };
  }
  override getTextContent() {
    return this.__mention.token;
  }
  override isInline() {
    return true;
  }
  override isKeyboardSelectable() {
    return true;
  }
  override createDOM() {
    return document.createElement("span");
  }
  override updateDOM() {
    return false;
  }
  override decorate() {
    return <Mention nodeKey={this.__key} mention={this.__mention} />;
  }
}
