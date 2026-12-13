# Composer Mentions and Per-Harness Skill Dispatch

In macOS **Coding Session** composers and transcripts, workspace file mentions (`@`) and **Skill** invocations (`$` and `/skill:xxx`) use plain-text Markdown as the single source of truth (`[basename](relativePath)` for files/images and `$skill-name` for skills), with inline chips rendered purely as a view projection. **Machine** discovers **Skill** entries per **Harness** using each runtime's native rules and normalizes them into a unified `project | user` catalog, while each **Harness** adapter translates `$skill-name` into its native invocation syntax at dispatch time.

## Considered Options

- **Structured mention arrays in the wire protocol**: Carrying separate `mentions[]` / `skills[]` fields alongside plain prompt text was rejected because it duplicates positional state, complicates copy/paste and IME editing in `NSTextView`, and forces **Handoff** transcript serialization to maintain two parallel representations.
- **Uploading `@`-referenced workspace images as HTTP Blob attachments**: Reusing `/api/v1/attachments` for repository images was rejected because workspace files already exist on the target **Machine**; treating `@` as a pure workspace path reference avoids burning attachment quotas, avoids redundant uploads, and keeps binary attachments orthogonal to repository references (with bounded on-demand thumbnail fetching for remote **Machine** rendering).
- **Single unified `.agents/skills` scanner for all Harnesses**: Ignoring per-**Harness** discovery paths was rejected because each **Harness** (`codex` via `codex app-server` `skills/list`, `claude` via managed/`~/.claude/skills`/`<cwd>/.claude/skills`, `antigravity` via Gemini/Antigravity/Agents skill directories, `acp` via `.agents/skills`) only executes skills it actually recognizes; native per-**Harness** discovery guarantees that every selectable **Skill** is runnable in that **Coding Session**.

## Consequences

- **Client** composers (`KotoComposerNSTextView`) and message rows (`KotoUserMessageRowView`) share one parser: `$name` is rendered as a **Skill** chip only when it matches the active session's discovered **Skill** catalog (preventing false positives on shell variables like `$PATH`), and copying text always yields lossless plain-text Markdown.
- `ClaudeHarnessAdapter` must translate `$skill-name` to `/skill-name` (handling multi-skill and `disable-model-invocation` cases), whereas `CodexHarnessAdapter` and `AcpHarnessAdapter` pass `$skill-name` through natively.
- Phase 1 `/` completion exposes `/skill:xxx` only while reserving the command slot in the picker model for Phase 2 built-in and **Harness** slash commands.
