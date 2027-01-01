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
import remarkMath from "remark-math";
import { FileIcon } from "./file-icon.tsx";
import { highlight } from "./highlight.ts";
import { skillMentions, workspacePath } from "./mentions.ts";
import { Diagram, Formula } from "./notation.tsx";
import styles from "./reader.module.css";
import { Icon } from "./widgets.tsx";

export type ReadingActions = {
  proseClassName?: string | undefined;
  attachmentNames?: readonly string[] | undefined;
  decorate?:
    | ((parts: string[]) => {
        before: React.ReactNode;
        parts: React.ReactNode[];
        after: React.ReactNode;
      })
    | undefined;
  streaming?: boolean | undefined;
  renderImage?: (src: string, alt: string, offset?: number) => React.ReactNode;
  renderCode?: (
    code: string,
    lang: string,
    source: string,
    highlighted: import("react").ReactNode,
  ) => import("react").ReactNode;
  renderTable?: (rows: string[][], table: import("react").ReactNode) => import("react").ReactNode;
  renderDiff?: (patch: string) => import("react").ReactNode;
  renderCommandAction?: (command: string) => import("react").ReactNode;
  skillNames?: readonly string[] | undefined;
  renderWebLink?: (href: string, element: React.ReactElement) => React.ReactNode;
  renderFileLink?:
    | ((link: { href: string; path: string; element: React.ReactElement }) => React.ReactNode)
    | undefined;
  onLink?: (href: string) => void;
  onCopy?: (text: string) => Promise<void>;
};
const Source = createContext("");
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
  const [paint, setPaint] = useState<{ text: string; lang: string; tokens: Tokens }>();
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
            setPaint({ text, lang, tokens });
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
  const prefix = paint?.lang === lang && text.startsWith(paint.text) ? paint : undefined;
  return (
    <code ref={node}>
      {prefix?.tokens
        ? prefix.tokens.map((line, index) => (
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
        : null}
      {text.slice(prefix?.text.length ?? 0)}
    </code>
  );
});
type ElementNode = NonNullable<ExtraProps["node"]>;
type Child = ElementNode["children"][number];

// Group parsed blocks without reparsing fragments or losing link definitions and source offsets.
function separateMediaBlocks(root: Pick<ElementNode, "children">, className: string) {
  function containsMedia(node: Child): boolean {
    if (node.type !== "element") return false;
    if (node.tagName === "img" || node.tagName === "table") return true;
    return node.children.some(containsMedia);
  }
  const blocks: Child[] = [];
  let prose: ElementNode | undefined;
  function append(block: Child, standalone: boolean) {
    if (standalone) {
      prose = undefined;
      blocks.push(block);
      return;
    }
    if (!prose) {
      prose = {
        type: "element",
        tagName: "div",
        properties: { className: [styles.markdown ?? ""] },
        children: [],
      };
      blocks.push({
        type: "element",
        tagName: "div",
        properties: { className: className.split(/\s+/).filter(Boolean) },
        children: [prose],
      });
    }
    prose.children.push(block);
  }
  for (const block of root.children) {
    if (block.type === "text" && !block.value.trim()) continue;
    const standalone = containsMedia(block);
    if (!standalone || block.type !== "element" || block.tagName !== "p") {
      append(block, standalone);
      continue;
    }
    // Keep lists and tables intact. Split a mixed paragraph only at embedded media.
    let pending: Child[] = [];
    const flush = () => {
      const visible = (part: Child) =>
        part.type === "element" ? part.tagName !== "br" : part.type === "text" && part.value.trim();
      const start = pending.findIndex(visible);
      if (start >= 0) {
        const children = pending.slice(start, pending.findLastIndex(visible) + 1);
        append({ type: "element", tagName: "p", properties: {}, children }, false);
      }
      pending = [];
    };
    for (const part of block.children) {
      if (containsMedia(part)) {
        flush();
        append(
          {
            type: "element",
            tagName: "div",
            properties: {},
            children: [part],
          },
          true,
        );
      } else {
        pending.push(part);
      }
    }
    flush();
  }
  root.children = blocks;
}

// Only parsed text and internal links are decorated. Collect them in source order
// so one attachment cannot be claimed twice, even across different paragraphs.
type DecoratedNode = ElementNode & { decoration?: React.ReactNode };
function sourceMarks(
  skills: readonly string[],
  decorate: ReadingActions["decorate"],
  source: string,
  attachmentNames: readonly string[],
  proseClassName?: ReadingActions["proseClassName"],
) {
  const targets: { node: DecoratedNode; value: string }[] = [];
  function slot(content: React.ReactNode): ElementNode {
    const node: DecoratedNode = {
      type: "element",
      tagName: "span",
      properties: {},
      children: [],
      decoration: content,
    };
    return node;
  }
  // Track Markdown offsets, not DOM offsets. A fully selected formatted span
  // includes its delimiters while partial selections stay within the text.
  function visit(parent: Pick<ElementNode, "children">, inLink = false) {
    for (const [index, node] of parent.children.entries()) {
      const position = node.position;
      if (node.type === "element") {
        if (position) {
          node.properties["data-md-start"] = position.start.offset;
          node.properties["data-md-end"] = position.end.offset;
        }
        // Two dollar-prefixed mentions can be parsed as one formula, hiding
        // attachments or skills between them. Recover only that span from the source.
        if (
          position &&
          node.tagName === "code" &&
          String(node.properties.className).includes("math-inline")
        ) {
          const raw = source.slice(position.start.offset, position.end.offset);
          if (
            decorate &&
            (/\]\((?:#att-|koto-attachment:)/.test(raw) || skillMentions(raw, skills).length > 0)
          ) {
            // The closing dollar belongs to the next token. Keep it with its
            // text so the decorator can recognize both names in one pass.
            const next = parent.children[index + 1];
            let value = raw;
            if (
              next?.type === "text" &&
              next.position &&
              next.position.start.offset === position.end.offset
            ) {
              value += next.value;
              node.properties["data-md-end"] = next.position.end.offset;
              parent.children.splice(index + 1, 1);
            }
            delete node.properties.className;
            targets.push({ node, value });
            continue;
          }
          if (!decorate && skillMentions(raw, skills).length > 0) {
            node.tagName = "span";
            node.properties = {
              "data-md-start": position.start.offset,
              "data-md-end": position.end.offset,
            };
            const children: ElementNode["children"] = [];
            let cursor = 0;
            for (const { start, end } of skillMentions(raw, skills)) {
              if (start > cursor) children.push({ type: "text", value: raw.slice(cursor, start) });
              children.push({
                type: "element",
                tagName: "span",
                properties: { className: [styles.mention ?? ""], "data-skill": true },
                children: [{ type: "text", value: raw.slice(start, end) }],
              });
              cursor = end;
            }
            if (cursor < raw.length) children.push({ type: "text", value: raw.slice(cursor) });
            node.children = children;
            continue;
          }
        }
        if (node.tagName === "a") {
          if (decorate) {
            const label = node.children.length === 1 ? node.children[0] : undefined;
            const attachment =
              label?.type === "text" &&
              attachmentNames.includes(label.value) &&
              (workspacePath(String(node.properties.href)) ||
                /^\/(?!\/)/.test(String(node.properties.href))) &&
              !/[#:]/.test(String(node.properties.href));
            if (
              position &&
              (attachment ||
                /^(?:koto(?:-attachment)?:|#(?:att|paste|msg|selection)-)/.test(
                  String(node.properties.href),
                ))
            ) {
              targets.push({
                node,
                value: source.slice(position.start.offset, position.end.offset),
              });
              continue;
            }
          }
          visit(node, true);
          continue;
        }
        if (node.tagName !== "pre" && node.tagName !== "code") visit(node, inLink);
      } else if (node.type === "text" && position && node.value) {
        if (inLink) {
          parent.children[index] = {
            type: "element",
            tagName: "span",
            properties: {
              "data-md-start": position.start.offset,
              "data-md-end": position.end.offset,
            },
            children: [{ type: "text", value: node.value }],
          };
          continue;
        }
        if (decorate && /[@$[]/.test(node.value)) {
          const replacement = slot(null);
          replacement.properties = {
            "data-md-start": position.start.offset,
            "data-md-end": position.end.offset,
          };
          parent.children[index] = replacement;
          targets.push({ node: replacement, value: node.value });
          continue;
        }
        const children: ElementNode["children"] = [];
        let cursor = 0;
        const marks = skillMentions(node.value, skills).map((mark) => ({ ...mark, href: "" }));
        for (const match of node.value.matchAll(
          /(?<!\S)[\w./-]+:L?\d+(?:-L?\d+)?(?=$|[\s,，。])/g,
        )) {
          const href = documentPath(match[0]);
          if (href) marks.push({ start: match.index, end: match.index + href.length, href });
        }
        for (const { start, end, href } of marks.sort((a, b) => a.start - b.start)) {
          if (start > cursor)
            children.push({ type: "text", value: node.value.slice(cursor, start) });
          children.push({
            type: "element",
            tagName: href ? "a" : "span",
            properties: href ? { href } : { className: [styles.mention ?? ""], "data-skill": true },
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
  return (root: Pick<ElementNode, "children">) => {
    if (proseClassName) separateMediaBlocks(root, proseClassName);
    visit(root);
    if (!decorate) return;
    const result = decorate(targets.map((t) => t.value));
    targets.forEach(({ node }, i) => {
      node.tagName = "span";
      delete node.properties.href;
      node.decoration = result.parts[i];
      node.children = [];
    });
    root.children.unshift(slot(result.before));
    root.children.push(slot(result.after));
  };
}
// File destinations are inert buttons. The workspace checks the decoded path
// against the active checkout before requesting anything from its owner.
function documentPath(href: string) {
  if (/^file:\/\/(?!\/)/i.test(href)) return;
  const relative = href.replace(/^(?:file:(?:\/\/)?\/?|\/(?!\/)|koto-session-file:\/(?!\/))/, "");
  const path = relative.replace(/:L?\d+(?:-L?\d+)?$/, "");
  // A bare name followed by a colon is also a URI scheme. Only accept
  // conventional extensionless filenames in this ambiguous form.
  if (
    path !== relative &&
    /^[a-z][a-z\d+-]*$/i.test(path) &&
    !/^(README|LICENSE|Makefile|Dockerfile|CHANGELOG|CONTRIBUTING|NOTICE)$/i.test(path)
  )
    return;
  // Preserve explicit parent references for the authorized file resolver.
  // Validate the remaining path too, including encoded separators and schemes.
  return workspacePath(path.replace(/^(?:\.\.\/)+/, ""))
    ? href.replace(/^file:(?!\/)/, "")
    : undefined;
}
// Keep earlier text nodes mounted while appending. Bound the animated tail,
// but defer coalescing selected nodes until the selection is released.
function StreamingText({ text, active }: { text: string; active: boolean }) {
  const node = useRef<HTMLSpanElement>(null);
  const [run, setRun] = useState(() => ({ text, starts: [0] }));
  if (text !== run.text) {
    const selected = node.current && document.getSelection()?.containsNode(node.current, true);
    const starts =
      text.startsWith(run.text) && run.text
        ? [...(selected ? run.starts : run.starts.slice(-15)), run.text.length]
        : [0];
    setRun({ text, starts });
  }
  return (
    <span ref={node}>
      {text.slice(0, run.starts[0])}
      {run.starts.map((start, i) => (
        <span key={start} className={active ? "streamDelta" : undefined}>
          {text.slice(start, run.starts[i + 1])}
        </span>
      ))}
    </span>
  );
}
const components: Components = {
  span: function Mark({ children, node, ...props }) {
    const { streaming } = useContext(Actions);
    if (node && "decoration" in node) return <>{(node as DecoratedNode).decoration}</>;
    return (
      <span {...props}>
        {typeof children === "string" && streaming !== undefined ? (
          <StreamingText text={children} active={streaming} />
        ) : (
          children
        )}
      </span>
    );
  },
  a: function RoutedLink({ href, children, node, ...props }) {
    const { onLink, renderFileLink, renderWebLink } = useContext(Actions);
    const source = useContext(Source);
    const start = node?.position?.start.offset;
    // GFM also recognizes a bare URL inside an unfinished link destination.
    if (start !== undefined && source.slice(Math.max(0, start - 2), start) === "](")
      return <>{children}</>;
    const path = href && documentPath(href);
    const glyph =
      path &&
      (path.endsWith("/") ? (
        <Icon name="folder" size="sm" />
      ) : (
        <FileIcon path={decodeURIComponent(path.replace(/(?:#|:)L?\d+(?:-L?\d+)?$/, ""))} />
      ));
    if (href && onLink) {
      const button = (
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
      );
      if (renderWebLink && /^https?:\/\//i.test(href)) return renderWebLink(href, button);
      return path && renderFileLink ? renderFileLink({ href, path, element: button }) : button;
    }
    return (
      <span {...props} className={path ? styles.mention : undefined} title={path || undefined}>
        {glyph}
        {children}
      </span>
    );
  },
  table: function Table({ node, children, ...props }) {
    const { renderTable } = useContext(Actions);
    const table = <table {...props}>{children}</table>;
    if (!node || !renderTable) return table;
    const rows: string[][] = [];
    function content(el: ElementNode): string {
      return el.children
        .map((child) =>
          child.type === "text" ? child.value : child.type === "element" ? content(child) : "",
        )
        .join("");
    }
    for (const section of node.children)
      if (section.type === "element")
        for (const row of section.children)
          if (row.type === "element" && row.tagName === "tr")
            rows.push(
              row.children.flatMap((cell) => (cell.type === "element" ? [content(cell)] : [])),
            );
    return renderTable(rows, table);
  },
  code: function InlineCode({ children, className }) {
    if (className?.includes("math-inline") && typeof children === "string")
      return <Formula text={children} />;
    return <code className={className}>{children}</code>;
  },
  img: function Image({ src, alt, node }) {
    const { renderImage } = useContext(Actions);
    const title = alt || "图片";
    return renderImage ? (
      renderImage(typeof src === "string" ? src : "", title, node?.position?.start.offset)
    ) : (
      <>{title}</>
    );
  },
  pre: function CodeBlock({ node, children }) {
    const { onCopy, renderCode, renderDiff, renderCommandAction } = useContext(Actions);
    const source = useContext(Source).slice(
      node?.position?.start.offset,
      node?.position?.end.offset,
    );
    const block = node?.children[0];
    if (block?.type !== "element" || block.tagName !== "code") return <pre>{children}</pre>;
    const text = block.children
      .map((part) => (part.type === "text" ? part.value : ""))
      .join("")
      .replace(/\n$/, "");
    const lang =
      /language-([\w+-]+)/.exec(String(block.properties.className))?.[1]?.toLowerCase() ?? "";
    if (String(block.properties.className).includes("math-display")) {
      const fence = /^\s*(\$\$+)/.exec(source)?.[1];
      return fence &&
        source.includes("\n") &&
        source.trimEnd().split("\n").at(-1)?.trim() === fence ? (
        <div className={styles.formula}>
          <Formula text={text} display />
        </div>
      ) : (
        <pre>{source}</pre>
      );
    }
    const marker = /^\s*(`{3,}|~{3,})/.exec(source)?.[1];
    const diagram =
      lang === "mermaid" &&
      marker &&
      source.includes("\n") &&
      new RegExp(`^ *${marker[0]}{${marker.length},} *$`).test(
        source.trimEnd().split("\n").at(-1) ?? "",
      );
    if (renderCode && lang !== "mermaid")
      return renderCode(text, lang, source, <Code text={text} lang={lang} />);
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
        {lang && <span className={styles.language}>{lang}</span>}
        {diagram ? (
          <Diagram text={text} />
        ) : renderDiff && (lang === "diff" || lang === "patch") ? (
          renderDiff(text)
        ) : (
          <pre title={lang || undefined}>
            <Code text={text} lang={lang} />
          </pre>
        )}
        <CopyButton label="复制代码" text={text} onCopy={onCopy} />
        {shell ? <div className={styles.commandAction}>{renderCommandAction(text)}</div> : null}
      </div>
    );
  },
};
const plugins = [remarkGfm, remarkMath];
const ParsedMarkdown = memo(function ParsedMarkdown({
  proseClassName,
  text,
  skillNames,
  decorate,
  attachmentNames,
}: {
  proseClassName?: ReadingActions["proseClassName"];
  attachmentNames?: ReadingActions["attachmentNames"];
  decorate?: ReadingActions["decorate"];
  text: string;
  skillNames?: readonly string[] | undefined;
}) {
  return (
    <ReactMarkdown
      skipHtml
      components={components}
      remarkPlugins={plugins}
      rehypePlugins={[
        [sourceMarks, skillNames ?? [], decorate, text, attachmentNames ?? [], proseClassName],
      ]}
      urlTransform={(href, key) =>
        key === "src"
          ? href === "tide-coast" ||
            /^https?:\/\//i.test(href) ||
            documentPath(href) ||
            /^data:image\/(?:png|jpe?g|webp|gif);base64,[a-z0-9+/]+=*$/i.test(href)
            ? href
            : ""
          : /^(https?:\/\/|koto:\/\/)/i.test(href)
            ? href
            : (documentPath(href) ?? "")
      }
    >
      {text}
    </ReactMarkdown>
  );
});
export const Markdown = memo(function Markdown({
  text,
  ...actions
}: { text: string } & ReadingActions) {
  // Preserve whitespace at stream boundaries before the Markdown parser trims it.
  if (
    !actions.proseClassName &&
    !actions.decorate &&
    /^ {1,3}[\p{Letter}\p{Number} ]+$/u.test(text)
  )
    return (
      <div className={styles.markdown}>
        <p>{text}</p>
      </div>
    );
  return (
    <Source.Provider value={text}>
      <Actions.Provider value={actions}>
        <div className={styles.markdown}>
          <ParsedMarkdown
            proseClassName={actions.proseClassName}
            attachmentNames={actions.attachmentNames}
            decorate={actions.decorate}
            text={text}
            skillNames={actions.skillNames}
          />
        </div>
      </Actions.Provider>
    </Source.Provider>
  );
});
