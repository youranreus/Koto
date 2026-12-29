"use client";
import { useSearchContext } from "fumadocs-ui/contexts/search";
import { useTheme } from "fumadocs-ui/provider/base";
import { RootProvider } from "fumadocs-ui/provider/next";
import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

function Search({ open, onOpenChange, index }) {
  const ref = useRef(null),
    [query, set] = useState("");
  useEffect(() => {
    if (open) {
      ref.current.showModal();
      ref.current.querySelector("input").focus();
    } else ref.current.close();
  }, [open]);
  const terms = query.trim().toLowerCase().split(/\s+/);
  const matches = index.filter((p) =>
    terms.every((t) => (p.name + p.text).toLowerCase().includes(t)),
  );
  return (
    <dialog className="finder" ref={ref} onClose={() => onOpenChange(false)} closedby="any">
      <div>
        <input
          type="search"
          placeholder="搜索文档和更新日志"
          aria-label="搜索文档和更新日志"
          value={query}
          onChange={(e) => set(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && matches.length) location.href = matches[0].url;
          }}
        />
        <button type="button" onClick={() => onOpenChange(false)}>
          关闭
        </button>
      </div>
      {matches.map((p) => {
        const i = Math.max(0, p.text.toLowerCase().indexOf(terms[0]) - 20);
        return (
          <a key={p.id} href={p.url} onClick={() => onOpenChange(false)}>
            {p.name}
            <small>{p.text.slice(i, i + 68)}…</small>
          </a>
        );
      })}
      {!matches.length && <p>没有找到相关内容，试试「配对」或「会话」。</p>}
    </dialog>
  );
}
export function Providers({ children, index }) {
  return (
    <RootProvider
      theme={{ defaultTheme: "light" }}
      i18n={{
        locale: "zh-CN",
        translations: {
          "Search(search trigger)": "搜索文档",
          "Open Search(search trigger)(aria-label)": "打开搜索",
          "On this page(table of contents)": "本页目录",
          "Previous Page(pagination)": "上一篇",
          "Next Page(pagination)": "下一篇",
          "Toggle Theme(theme switcher)(aria-label)": "切换主题",
          "Light(theme switcher)(aria-label)": "浅色",
          "Dark(theme switcher)(aria-label)": "深色",
        },
      }}
      search={{ preload: false, SearchDialog: Search, options: { index } }}
    >
      {children}
    </RootProvider>
  );
}
export function FloatingHeader({ children }) {
  const [floating, setFloating] = useState(false);

  useEffect(() => {
    // Keep a small dead zone so trackpad bounce cannot toggle the bar repeatedly.
    function update() {
      if (window.scrollY > 64) setFloating(true);
      else if (window.scrollY < 16) setFloating(false);
    }
    update();
    window.addEventListener("scroll", update, { passive: true });
    return () => window.removeEventListener("scroll", update);
  }, []);

  return (
    <header className="top" data-floating={floating}>
      {children}
    </header>
  );
}

export function Tools() {
  const { setOpenSearch } = useSearchContext(),
    { setTheme } = useTheme();

  function toggleTheme() {
    const toggle = () =>
      setTheme(document.documentElement.classList.contains("dark") ? "light" : "dark");
    if (!document.startViewTransition || matchMedia("(prefers-reduced-motion: reduce)").matches) {
      toggle();
      return;
    }
    document.startViewTransition(() => flushSync(toggle));
  }

  return (
    <>
      <button type="button" onClick={() => setOpenSearch(true)}>
        搜索 <kbd>⌘ K</kbd>
      </button>
      <button type="button" aria-label="切换明暗主题" onClick={toggleTheme}>
        <span className="mode" />
      </button>
    </>
  );
}
export function Preview({ label, children }) {
  const dialog = useRef(null);
  return (
    <>
      <button
        type="button"
        className="zoom"
        aria-label={"放大查看" + label}
        onClick={() => dialog.current.showModal()}
      >
        {children}
      </button>
      <dialog className="zoomed" ref={dialog} aria-label={label} closedby="any">
        <button type="button" aria-label="关闭大图" onClick={() => dialog.current.close()}>
          {children}
        </button>
      </dialog>
    </>
  );
}
