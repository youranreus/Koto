import {
  $createParagraphNode,
  $createTextNode,
  $getRoot,
  getNearestEditorFromDOMNode,
} from "lexical";

// jsdom has no native contenteditable text input. Replace the selection via Lexical.
export function editDraft(input: Element, text: string) {
  const editor = getNearestEditorFromDOMNode(input);
  if (!editor) throw Error("Missing editor");
  editor.update(
    () => {
      $getRoot()
        .clear()
        .append($createParagraphNode().append($createTextNode(text)))
        .selectEnd();
    },
    { discrete: true },
  );
}
