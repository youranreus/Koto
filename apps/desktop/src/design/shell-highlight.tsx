/**
 * Grok Build (Cursor 3.35.4) Shell Command Helpers & Syntax Highlighter (`Jr` / `Kr` / `yn`).
 */

const SHELL_TOKEN_RE =
  /"(?:[^"\\]|\\.)*"|'[^']*'|\$\{[^}]+\}|\$\w+|&&|\|\||>>|[|;><]|--?\w[\w-]*|\s+|\S+/g;

const SHELL_CHAIN_RE = /[|;&]|&&|\|\|/;

export function stripShellWrapper(raw: string): string {
  const unwrapped = raw.replace(/^(?:\S*\/)?(?:ba|z|fi)?sh\s+-[a-z]*c\s+/u, "").trim();
  if (
    (unwrapped.startsWith("'") && unwrapped.endsWith("'")) ||
    (unwrapped.startsWith('"') && unwrapped.endsWith('"'))
  ) {
    return unwrapped.slice(1, -1).trim();
  }
  return unwrapped;
}

/**
 * Grok Build `yn(cmd)`: simple standalone `ls` command renders inline-only without card or accordion.
 */
export function isSimpleLsCommand(raw?: string): boolean {
  if (!raw) return false;
  const clean = stripShellWrapper(raw).trim();
  if (!clean) return false;
  if (!/^\s*ls(?:\s|$)/i.test(clean)) return false;
  if (SHELL_CHAIN_RE.test(clean) || /\$\(|`/.test(clean) || /[><]/.test(clean)) return false;
  return true;
}

/**
 * Extract the primary executable keyword (e.g. `ls`, `pnpm`, `git`, `npm`) for the muted header tag.
 */
export function extractCommandKeyword(raw?: string): string {
  if (!raw) return "";
  const clean = stripShellWrapper(raw);
  const firstLine = (clean.split(/[\r\n]/u)[0] ?? "").trim();
  // Skip leading env assignments like FOO=bar
  const parts = firstLine.split(/\s+/u);
  for (const part of parts) {
    if (!part) continue;
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(part)) continue;
    const base = part.includes("/") ? (part.split("/").pop() ?? part) : part;
    return base.slice(0, 24);
  }
  return "";
}

export function ShellCommandLine({
  command,
  className,
}: {
  command: string;
  className?: string | undefined;
}) {
  const clean = stripShellWrapper(command);
  const rawTokens = clean.match(SHELL_TOKEN_RE) ?? [clean];
  let expectCommand = true;
  let offset = 0;

  const spans = rawTokens.map((tok) => {
    const start = offset;
    offset += tok.length;
    let cls: string | undefined;
    if (/^\s+$/.test(tok)) {
      cls = undefined;
    } else if (/^(?:&&|\|\||>>|[|;><])$/.test(tok)) {
      expectCommand = true;
      cls = "shellTokOp";
    } else if (expectCommand) {
      expectCommand = false;
      cls = "shellTokCmd";
    } else if (/^['"]/.test(tok)) {
      cls = "shellTokStr";
    } else if (/^\$/.test(tok)) {
      cls = "shellTokVar";
    } else if (/^--?\w/.test(tok)) {
      cls = "shellTokFlag";
    } else {
      cls = "shellTokArg";
    }
    return { key: `${start}:${tok}`, tok, cls };
  });

  return (
    <div className={className ? `stepShellCommand ${className}` : "stepShellCommand"}>
      <span className="stepShellPrompt" aria-hidden="true">
        $
      </span>
      <code className="stepShellCode">
        {spans.map((item) => (
          <span key={item.key} className={item.cls}>
            {item.tok}
          </span>
        ))}
      </code>
    </div>
  );
}
