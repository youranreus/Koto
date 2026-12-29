## Agent skills

### Issue tracker

本仓库使用 GitHub Issues 追踪任务与需求（通过 `gh` CLI 操作）。详见 `docs/agents/issue-tracker.md`。

### Triage labels

分诊标签使用中文映射（`待分诊`、`待补充信息`、`可由Agent处理`、`需人工处理`、`不予处理`）。详见 `docs/agents/triage-labels.md`。

### Domain docs

单上下文（single-context）结构：根目录 `GLOSSARY.md` 与 `docs/adr/`。详见 `docs/agents/domain.md`。

### Design system

修改 `apps/desktop/`、`packages/design/`、`apple/`、`packages/diff-web/` 界面、设置项控件或 `packages/design-tokens/` 令牌前，先读 `docs/agents/design-system.md`（事实源为 `packages/design-tokens/tokens.json`，多选设置项统一使用 `Select`，交互预览运行 `pnpm preview:design-system`）。

### Icons

使用 UI 图标、菜单/状态栏图标，或向 `packages/design-tokens/icons-manifest.json` / `custom-icons/` 增改图标前，先读 `docs/agents/icons.md`（统一使用 `KotoIcon` / `KotoIconLabel` 与 Kubai Icons `line` 风格）。

### UI copy

编写或修改任何面向用户的界面文案、提示语、菜单或报错信息前，先读 `docs/agents/ui-copy.md`（内部领域术语仅用于代码与架构文档，面向用户的文案必须遵循自然中文与产品术语映射，不得暴露内部术语、协议字段或 ADR 编号）。

### 本地校验与发布

按 [ADR 0019](docs/adr/0019-local-checks-and-desktop-release.md) 执行。用户明确指定的流程优先。普通改动可在 master 直接提交和推送，无需强制 Issue、分支、PR 或等待 Actions。

- 编辑、任务收尾和提交不自动跑测试、类型检查、Lint 或构建。调试时只运行针对性检查，失败优先修复和复测对应项。用户要求测试时按要求执行。
- 单独跑 Vitest 用例时从仓库根目录执行 `pnpm exec vitest run <测试文件>`。它与 `pnpm check` 共用 [Vitest 配置](vitest.config.ts)，自动隔离 Koto 终端继承的生产模式、Cursor 凭据和桌面托管参数。遇到 `act is not a function` 时，先确认加载了这份配置并用原用例复测。
- 推送前运行 `pnpm check`，纯文档跳过。同一任务中输入和配置未变的成功结果可复用。失败暂停推送，除非用户明确要求跳过。没有 Git Hook，直接 git push 不会触发校验。
- 正式发布前按[桌面发布说明](docs/release/desktop.md)准备中文说明，运行 `pnpm release X.Y.Z`，由脚本重新完整校验。只上传草稿，展示版本、说明、文件大小、签名与公证结果和链接。用户确认后才公开。体验包用 `pnpm build:dmg`。
