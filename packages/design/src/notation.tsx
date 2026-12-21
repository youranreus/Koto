import katex from "katex";
import { memo, useEffect, useState } from "react";

export const Formula = memo(function Formula({
  text,
  display = false,
}: {
  text: string;
  display?: boolean;
}) {
  try {
    const math = katex.renderToString(text, {
      output: "mathml",
      displayMode: display,
      trust: false,
      maxSize: 20,
    });
    // biome-ignore lint/security/noDangerouslySetInnerHtml: KaTeX MathML with trusted commands disabled.
    return <span role="math" dangerouslySetInnerHTML={{ __html: math }} />;
  } catch {
    return <code>{text}</code>;
  }
});

let sequence = 0;
export const Diagram = memo(function Diagram({ text }: { text: string }) {
  const [image, setImage] = useState<{ source: string; url: string }>();
  useEffect(() => {
    let active = true;
    async function draw() {
      const { default: mermaid } = await import("mermaid");
      if (!active) return;
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: "strict",
        suppressErrorRendering: true,
      });
      const { svg } = await mermaid.render(`diagram${++sequence}`, text);
      if (active)
        setImage({
          source: text,
          url: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`,
        });
    }
    draw().catch(() => {});
    return () => {
      active = false;
    };
  }, [text]);
  return image?.source === text ? <img alt={text} src={image.url} /> : <pre>{text}</pre>;
});
