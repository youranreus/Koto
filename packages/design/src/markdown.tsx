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
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { highlight } from "./highlight.ts";
import styles from "./reader.module.css";
import { Icon } from "./widgets.tsx";

export type ReadingActions = {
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
const components: Components = {
  a: function RoutedLink({ href, children }) {
    const { onLink } = useContext(Actions);
    return href && onLink ? (
      <button className={styles.link} type="button" onClick={() => onLink(href)}>
        {children}
      </button>
    ) : (
      children
    );
  },
  img: ({ alt }) => <>{alt}</>,
  pre: function CodeBlock({ node, children }) {
    const { onCopy } = useContext(Actions);
    const block = node?.children[0];
    if (block?.type !== "element" || block.tagName !== "code") return <pre>{children}</pre>;
    const text = block.children
      .map((part) => (part.type === "text" ? part.value : ""))
      .join("")
      .replace(/\n$/, "");
    const lang =
      /language-([\w+-]+)/.exec(String(block.properties.className))?.[1]?.toLowerCase() ?? "";
    return (
      <div className={styles.block}>
        <pre>
          <Code text={text} lang={lang} />
        </pre>
        <CopyButton label="复制代码" text={text} onCopy={onCopy} />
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
          urlTransform={(href) => (/^(https?:\/\/|koto:\/\/)/i.test(href) ? href : "")}
        >
          {text}
        </ReactMarkdown>
      </div>
    </Actions.Provider>
  );
});
