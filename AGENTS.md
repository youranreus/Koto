## Agent skills

### Issue tracker

本仓库使用 GitHub Issues 追踪任务与需求（通过 `gh` CLI 操作）。详见 `docs/agents/issue-tracker.md`。

### Triage labels

分诊标签使用中文映射（`待分诊`、`待补充信息`、`可由Agent处理`、`需人工处理`、`不予处理`）。详见 `docs/agents/triage-labels.md`。

### Domain docs

单上下文（single-context）结构：根目录 `GLOSSARY.md` 与 `docs/adr/`。详见 `docs/agents/domain.md`。

### Design system

修改 `apps/desktop/`、`packages/design/`、`apple/`、`packages/diff-web/` 界面、设置项控件或 `packages/design-tokens/` 令牌前，先读 `docs/agents/design-system.md`（事实源为 `packages/design-tokens/tokens.json`，多选设置项统一使用 `Select`，交互预览见 `docs/design/design-system-demo.html`）。

### Icons

使用 UI 图标、菜单/状态栏图标，或向 `packages/design-tokens/icons-manifest.json` / `custom-icons/` 增改图标前，先读 `docs/agents/icons.md`（统一使用 `KotoIcon` / `KotoIconLabel` 与 Kubai Icons `line` 风格）。

### UI copy

编写或修改任何面向用户的界面文案、提示语、菜单或报错信息前，先读 `docs/agents/ui-copy.md`（内部领域术语仅用于代码与架构文档，面向用户的文案必须遵循自然中文与产品术语映射，不得暴露内部术语、协议字段或 ADR 编号）。
