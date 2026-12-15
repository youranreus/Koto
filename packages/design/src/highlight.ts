import { createHighlighterCore } from "shiki/core";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";

const aliases = new Map(
  Object.entries({
    ts: "typescript",
    tsx: "tsx",
    js: "javascript",
    jsx: "javascript",
    py: "python",
    sh: "shellscript",
    bash: "shellscript",
  }),
);
const loaders = {
  typescript: () => import("shiki/langs/typescript.mjs"),
  tsx: () => import("shiki/langs/tsx.mjs"),
  javascript: () => import("shiki/langs/javascript.mjs"),
  json: () => import("shiki/langs/json.mjs"),
  css: () => import("shiki/langs/css.mjs"),
  html: () => import("shiki/langs/html.mjs"),
  swift: () => import("shiki/langs/swift.mjs"),
  python: () => import("shiki/langs/python.mjs"),
  shellscript: () => import("shiki/langs/shellscript.mjs"),
  rust: () => import("shiki/langs/rust.mjs"),
  go: () => import("shiki/langs/go.mjs"),
  diff: () => import("shiki/langs/diff.mjs"),
};
function initialize() {
  return createHighlighterCore({
    engine: createJavaScriptRegexEngine({ forgiving: true }),
    themes: [import("shiki/themes/github-light.mjs"), import("shiki/themes/github-dark.mjs")],
    langs: [],
  });
}
let engine: ReturnType<typeof initialize> | undefined;
async function tokenize(code: string, lang: keyof typeof loaders) {
  engine ??= initialize();
  const highlighter = await engine;
  if (!highlighter.getLoadedLanguages().includes(lang))
    await highlighter.loadLanguage(loaders[lang]());
  return highlighter.codeToTokensWithThemes(code, {
    lang,
    themes: { light: "github-light", dark: "github-dark" },
  });
}
const cache = new Map<string, ReturnType<typeof tokenize>>();
export function highlight(code: string, language: string) {
  const lang = aliases.get(language) ?? language;
  if (!Object.hasOwn(loaders, lang)) return;
  const key = `${lang}\0${code}`;
  const hit = cache.get(key);
  if (hit) return hit;
  if (cache.size >= 32) cache.delete(cache.keys().next().value ?? "");
  const result = tokenize(code, lang as keyof typeof loaders);
  if (code.length <= 64 * 1024) cache.set(key, result);
  return result;
}
