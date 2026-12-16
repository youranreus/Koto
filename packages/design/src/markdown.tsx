import {
  type CSSProperties,
  createContext,
  Fragment,
  memo,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import ReactMarkdown, { type Components, type ExtraProps } from "react-markdown";
import remarkGfm from "remark-gfm";
import { FileIcon } from "./file-icon.tsx";
import { highlight } from "./highlight.ts";
import { skillMentions, workspacePath } from "./mentions.ts";
import styles from "./reader.module.css";
import { Icon } from "./widgets.tsx";

export type ReadingActions = {
  renderDiff?: (patch: string) => import("react").ReactNode;
  renderCommandAction?: (command: string) => import("react").ReactNode;
  skillNames?: readonly string[] | undefined;
  onLink?: (href: string) => void;
  onCopy?: (text: string) => Promise<void>;
};
const Actions = createContext<ReadingActions>({});
export function CopyButton({
  text,
  label,
  onCopy,
}: {
  text: string;
  label: string;
  onCopy?: ReadingActions["onCopy"];
}) {
  const [result, setResult] = useState<"success" | "error">();
  useEffect(() => {
    if (!result) return;
    const timer = setTimeout(() => setResult(undefined), 2000);
    return () => clearTimeout(timer);
  }, [result]);
  return (
    <button
      className={styles.copy}
      type="button"
      aria-label={label}
      title={result === "error" ? "复制失败，请重新选择文本" : label}
      onClick={async () => {
        try {
          await (onCopy ? onCopy(text) : navigator.clipboard.writeText(text));
          setResult("success");
        } catch {
          setResult("error");
        }
      }}
    >
      <Icon name={result === "success" ? "check" : "copy"} size="sm" />
      {result === "error" && <span role="alert">复制失败</span>}
    </button>
  );
}

type Tokens = Awaited<ReturnType<typeof highlight>>;
const Code = memo(function Code({ text, lang }: { text: string; lang: string }) {
  const [paint, setPaint] = useState<{ text: string; tokens: Tokens }>();
  const node = useRef<HTMLElement>(null);
  useEffect(() => {
    let active = true;
    let release: (() => void) | undefined;
    const request = setTimeout(() => {
      highlight(text, lang)
        ?.then((tokens) => {
          function apply() {
            if (!active) return;
            if (
              node.current &&
              !document.getSelection()?.isCollapsed &&
              document.getSelection()?.containsNode(node.current, true)
            )
              return;
            document.removeEventListener("selectionchange", apply);
            setPaint({ text, tokens });
          }
          if (active) {
            release = () => document.removeEventListener("selectionchange", apply);
            document.addEventListener("selectionchange", apply);
            apply();
          }
        })
        .catch(() => {});
    }, 45);
    return () => {
      active = false;
      release?.();
      clearTimeout(request);
    };
  }, [lang, text]);
  return (
    <code ref={node}>
      {paint?.text === text && paint.tokens
        ? paint.tokens.map((line, index) => (
            <Fragment key={line[0]?.offset ?? `empty-${index}`}>
              {index > 0 ? "\n" : ""}
              {line.map((token) => (
                <span
                  key={token.offset}
                  style={
                    {
                      "--light": token.variants.light?.color,
                      "--dark": token.variants.dark?.color,
                    } as CSSProperties
                  }
                >
                  {token.content}
                </span>
              ))}
            </Fragment>
          ))
        : text}
    </code>
  );
});
type ElementNode = NonNullable<ExtraProps["node"]>;
function sourceMarks(skills: readonly string[]) {
  // Track Markdown offsets, not DOM offsets. A fully selected formatted span
  // includes its delimiters while partial selections stay within the text.
  function visit(parent: Pick<ElementNode, "children">) {
    for (const [index, node] of parent.children.entries()) {
      const position = node.position;
      if (node.type === "element") {
        if (position) {
          node.properties["data-md-start"] = position.start.offset;
          node.properties["data-md-end"] = position.end.offset;
        }
        if (node.tagName !== "pre" && node.tagName !== "code") visit(node);
      } else if (node.type === "text" && position && node.value) {
        const children: ElementNode["children"] = [];
        let cursor = 0;
        for (const { start, end } of skillMentions(node.value, skills)) {
          if (start > cursor)
            children.push({ type: "text", value: node.value.slice(cursor, start) });
          children.push({
            type: "element",
            tagName: "span",
            properties: { className: [styles.mention ?? ""], "data-skill": true },
            children: [{ type: "text", value: node.value.slice(start, end) }],
          });
          cursor = end;
        }
        if (cursor < node.value.length)
          children.push({ type: "text", value: node.value.slice(cursor) });
        parent.children[index] = {
          type: "element",
          tagName: "span",
          properties: {
            "data-md-start": position.start.offset,
            "data-md-end": position.end.offset,
          },
          children,
        };
      }
    }
  }
  return visit;
}
// File destinations are inert buttons. The workspace checks the decoded path
// against the active checkout before requesting anything from its owner.
function documentPath(href: string) {
  const relative = href.replace(/^(?:file:\/\/)?\/(?!\/)|^koto-session-file:\/(?!\/)/, "");
  return workspacePath(relative.replace(/:\d+$/, "")) ? href : undefined;
}
const components: Components = {
  a: function RoutedLink({ href, children, node, ...props }) {
    const { onLink } = useContext(Actions);
    const path = href && documentPath(href);
    const glyph =
      path &&
      (path.endsWith("/") ? (
        <Icon name="folder" size="sm" />
      ) : (
        <FileIcon path={decodeURIComponent(path.replace(/(?:#|:)L?\d+(?:-L?\d+)?$/, ""))} />
      ));
    return href && onLink ? (
      <button
        data-md-start={node?.position?.start.offset}
        data-md-end={node?.position?.end.offset}
        className={path ? styles.mention : styles.link}
        type="button"
        title={path}
        onClick={() => onLink(href)}
      >
        {glyph}
        {children}
      </button>
    ) : (
      <span {...props} className={path ? styles.mention : undefined} title={path || undefined}>
        {glyph}
        {children}
      </span>
    );
  },
  img: ({ alt }) => <>{alt}</>,
  pre: function CodeBlock({ node, children }) {
    const { onCopy, renderDiff, renderCommandAction } = useContext(Actions);
    const block = node?.children[0];
    if (block?.type !== "element" || block.tagName !== "code") return <pre>{children}</pre>;
    const text = block.children
      .map((part) => (part.type === "text" ? part.value : ""))
      .join("")
      .replace(/\n$/, "");
    const lang =
      /language-([\w+-]+)/.exec(String(block.properties.className))?.[1]?.toLowerCase() ?? "";
    const shell =
      renderCommandAction &&
      text.trim() &&
      ["bash", "sh", "shell", "zsh", "console", "terminal"].includes(lang);
    return (
      <div
        className={styles.block}
        data-md-start={node?.position?.start.offset}
        data-md-end={node?.position?.end.offset}
      >
        {renderDiff && (lang === "diff" || lang === "patch") ? (
          renderDiff(text)
        ) : (
          <pre>
            <Code text={text} lang={lang} />
          </pre>
        )}
        <CopyButton label="复制代码" text={text} onCopy={onCopy} />
        {shell ? <div className={styles.commandAction}>{renderCommandAction(text)}</div> : null}
      </div>
    );
  },
};
const plugins = [remarkGfm];
export const Markdown = memo(function Markdown({
  text,
  ...actions
}: { text: string } & ReadingActions) {
  // Preserve whitespace at stream boundaries before the Markdown parser trims it.
  if (/^ {1,3}[\p{Letter}\p{Number} ]+$/u.test(text))
    return (
      <div className={styles.markdown}>
        <p>{text}</p>
      </div>
    );
  return (
    <Actions.Provider value={actions}>
      <div className={styles.markdown}>
        <ReactMarkdown
          skipHtml
          components={components}
          remarkPlugins={plugins}
          rehypePlugins={[[sourceMarks, actions.skillNames ?? []]]}
          urlTransform={(href) =>
            /^(https?:\/\/|koto:\/\/)/i.test(href) ? href : (documentPath(href) ?? "")
          }
        >
          {text}
        </ReactMarkdown>
      </div>
    </Actions.Provider>
  );
});
