import { useState } from "react";
import { createRoot } from "react-dom/client";
import "../src/app.css";
import { FileReaderPane, type FileReaderProps } from "../src/file-reader.tsx";

function ReaderFixture() {
  const [line, setLine] = useState(location.hash === "#pdf" ? 1 : 390);
  const [section, setSection] = useState<number>();
  const [offset, setOffset] = useState<number>();
  const [generation, bump] = useState(0);
  const [quote, setQuote] = useState("");
  const [doc] = useState<FileReaderProps["document"]>(() => {
    const sample = location.hash.slice(1);
    if (sample === "pdf" || sample === "broken" || sample === "bad") {
      return {
        kind: "pdf",
        path: "sample.pdf",
        revision: "4",
        byteLength: 100,
        url:
          sample === "bad"
            ? "https://example.invalid/book.pdf"
            : "koto-preview://document/12233445-0000-4111-a222-000000000001",
        mime: "application/pdf",
      };
    }
    if (sample === "svg" || sample === "entities") {
      const text =
        (sample === "entities"
          ? '<!DOCTYPE svg [<!ENTITY custom SYSTEM "https://example.invalid/entity">]>'
          : "") +
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 80" onload="alert(1)"><script>alert(1)</script><image href="https://example.invalid/img"/><foreignObject/><path fill="red" d="M 0 0 L 10 0 L 10 10 Z" stroke="url(https://example.invalid/paint)" /></svg>';
      return { kind: "text", path: "vector.svg", revision: "5", byteLength: text.length, text };
    }
    if (sample === "dense") {
      const text = Array.from(
        { length: 650 },
        (_, i) => `## 标题 ${i}\n\n${"小段落 ".repeat(20)}\n\n`,
      ).join("");
      return {
        kind: "text",
        text,
        path: "dense.md",
        byteLength: new TextEncoder().encode(text).length,
        revision: "dense",
      };
    }
    if (sample === "book") {
      const text = `# 首节\n\n${Array.from({ length: 1200 }, (_, i) => `## 小节 ${i}\n\n${"内容 ".repeat(620)}\n\n`).join("")}# 末节`;
      return {
        kind: "text",
        path: "book.md",
        text,
        revision: "book",
        byteLength: new TextEncoder().encode(text).length,
      };
    }
    if (sample === "large") {
      const text = `${"a".repeat(70000)}前端\n${"1234567890  ".repeat(210000)}\n尾部内容`;
      return { kind: "text", path: "example.txt", revision: "2", byteLength: text.length, text };
    }
    if (sample === "markdown") {
      const text =
        "# 说明\n\n[外链](https://example.invalid) ![禁止访问](https://example.invalid/img) <iframe src='https://example.invalid'></iframe>\n\n**结束**";
      return { kind: "text", path: "readme.md", revision: "3", byteLength: text.length, text };
    }
    const text = Array.from({ length: 926 }, (_, i) => `const value = ${i + 1}`).join("\r\n");
    return { kind: "text", path: "example.ts", revision: "1", byteLength: text.length, text };
  });
  return (
    <>
      <section style={{ height: "600px" }}>
        <FileReaderPane
          key={generation}
          previewTop={offset}
          previewOffset={section}
          onPreview={(top, id) => {
            setOffset(top);
            setSection(id);
          }}
          document={doc}
          line={line}
          onLine={setLine}
          onQuote={(start, end, text) => setQuote(JSON.stringify({ start, end, text }))}
        />
      </section>
      <button type="button" onClick={() => bump(generation + 1)}>
        重建
      </button>
      <output>{quote}</output>
    </>
  );
}
const main = document.querySelector("main");
if (main) createRoot(main).render(<ReaderFixture />);
