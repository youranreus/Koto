# Koto Desktop M4 完整输入与开发环境选择

2026-12-18 · [#140](https://github.com/youranreus/Koto/issues/140) · [总规格 #136](https://github.com/youranreus/Koto/issues/136)

基于 `fc1fd41` 的 `feat/koto-desktop-integration` 工作区。验证环境为 macOS arm64、Node `v22.23.2`、pnpm `12.29.0`、Electron `45.7.0`。

## M4（#140）核心改动摘要

1. **协议与 Machine RPC 扩展（`packages/protocol`、`apps/machine`、`apple/Packages/KotoProtocol`、`KotoCore`）**：
   - `project.files.search` 支持可选参数 `includeDirectories`（默认 `false` 保持既有纯文件调用方兼容），返回目录项 `isDirectory: true`；同步通过 `pnpm protocol:codegen` 更新 `schema.json` 与 `KotoProtocolGenerated.swift`。
   - `session.prompt` 新增可选 `deliveryMode: "auto" | "steer" | "queue"`，允许前端在生成中显式区分「立即补充」与「加入队列」（`deliveryMode === "queue"` 时跳过原生 `steerTurn` 直接排队）。
   - 新增 `session.turn.update`（编辑排队中的待发内容，发出 `session.turn.updated` 事件，拒绝修改非 `queued` 回合）与只读 `session.handoff.preview`（在不创建新会话的前提下生成结构化交接摘要预览）。
   - `apple/Packages/KotoCore/Sources/KotoCore/KotoStore.swift` 同步处理 `.sessionTurnUpdated` 事件，保证 Swift 包编译与全量测试通过。
2. **Client-Core 与 Desktop 桥接（`packages/client-core`、`apps/desktop/src`）**：
   - `SessionFeed` 与 `LocalClient` 追踪 `queuedTurns` 全生命周期（入队、编辑更新、开始执行、取消且不误断当前活跃回合），聚合暴露 `maxRuntimeMode` 有效权限上限（`min(machine, project)`），并提供 `requestMachineConfig()`、`updateQueuedTurn()`、`cancelQueuedTurn()`、`removeWorktree()`、`previewHandoff()`、`handoffSession()`。
   - `LocalClient.complete()` 查询文件补全时携带 `includeDirectories: true`，将目录映射为 `kind: "directory"` 与 `[dir/](path/)`。
   - `apps/desktop/src/local.ts`、`session-actions.ts`、`access.ts`、`preload.ts` 扩展并校验 `deliveryMode`、`editQueued`、`cancelQueued`（支持 `returnToDraft: true` 撤回至草稿）、`removeWorktree`（强校验 `data-remove-worktree` / `data-project-id` / `data-target-key` / `data-force-remove-worktree` 信任点击手势）、`previewHandoff`、`handoffSession`；同时补齐 `entry.tsx` 删除会话确认按钮的 `preload.ts` 手势属性。
   - `local.ts` 在 `transcript()` 中过滤尚未开始的排队回合与排队期取消的回合，避免未发出内容提前进入主消息流。
3. **完整输入框、引用与生成中追加 / 排队管理（`packages/design`、`apps/desktop/dev/design`、`apps/desktop/dev/desktop`）**：
   - `packages/design/src/composer.tsx` 与 `mention-node.tsx` 支持 `@` 目录引用（Kubai `folder` 图标与 `data-mention-kind="directory"`），并修复 `inline` 模式下 `$` 技能触发正则（同时保留 `aaa/` 与 `@src/a` 既有内联触发行为）。
   - `composer-panel.tsx` 与 `desktop.tsx` 补齐 Electron 拖拽/粘贴容器属性（`data-composer` / `data-target-key` / `data-project-id` / `data-session-id`），支持 `+` 选取图片/文件、剪贴板粘贴图片与超 32 KiB 大段粘贴文本芯片（`粘贴的文本-N.txt`）、代码片段引用、用户/助手消息引用（`quoteMessage` / `referenceSeqs`）及变更文件行引用。
   - 生成中提供显式「立即补充」与「加入队列」按钮，下方托盘展示 `queuedTurns` 并支持行内编辑、「撤回草稿」（`returnToDraft`）、「立即补充」与删除。
4. **会话搜索与快速跳转（`⌘K` / `⌘1–9`）**：
   - 启用实时模式侧栏搜索按钮与 `⌘K` 全局快捷键；`conversation-search.tsx` 接入 `searchSessions()` 支持多关键词跨标题、项目、路径、设备、分支与智能体过滤，按「需要关注 / 进行中 / 已完成」分组展示、标记离线状态与实际路径，支持键盘上下选择、`⌘1–9` 直达、空态提示与外部切换作用域时自动失效关闭。
5. **开发环境选择、权限上限与智能体切换 / 交接**：
   - 新增 `apps/desktop/dev/desktop/dev-env-controls.tsx`：
     - `WorkspaceTargetPicker`：新会话默认落到项目原目录并兼容非 Git 项目（给出非 Git 提示），Git 项目支持选择已有 Worktree 或基于指定分支新建/检出 Worktree，底部状态栏实时展示实际执行路径（`cwd`）；删除 Worktree 通过独立 `RemoveWorktreeModal` 二次确认（支持勾选强制移除未提交改动）。
     - `PermissionPicker`：在新会话顶部控制条（`DraftControls`）与活跃会话底栏（`composerFooter`）展示并调整执行权限，严格按后端 `maxRuntimeMode` 上限禁用越权档位。
     - `HarnessSwitchHandoffModal` 与 `HandoffLineageBanner`：在已有会话内切换其他智能体模型或通过右键「切换智能体 / 交接…」进入切换弹窗，明确区分「新建空白会话」与「携带上下文交接」，支持实时预览结构化交接摘要、选择目标目录与权限，并在交接后展示来源/下游血缘链接、可折叠摘要，原会话历史完整保留。

## 复现入口

- **真实智能体实机验收（Codex / Antigravity / Claude Code）**：运行 `pnpm dev:koto`，在真实 Git 与非 Git 项目中体验 `@` 目录/文件、`/` 命令、`$` 技能、大段粘贴、图片拖拽/粘贴、代码与消息引用、生成中追加/排队/编辑/撤回草稿、`⌘K` 搜索跳转、新建/选择/单独确认删除 Worktree、权限上限约束及跨智能体交接。
- **隔离测试智能体模式（无额度消耗，完整覆盖 `steerTurn` 与多智能体交接）**：`pnpm dev:koto --harness=test --instance=m4-test`。
- **双进程集成验证**：`pnpm --filter @koto/desktop exec vitest run dev/dev-machine.test.ts`。

## 自动化验证记录（区分模拟与真实）

- **类型、静态检查与产物构建**：
  - `pnpm lint`（Biome）：0 错误。
  - `pnpm typecheck`：全仓全部包通过。
  - `pnpm --filter @koto/desktop build`：构建通过。
  - `swift test --package-path apple/Packages/KotoDesign`：**131/131** 通过；`swift test --package-path apple/Packages/KotoProtocol`：**24/24** 通过。
- **协议、Machine、Client-Core、设计包与双进程集成（`--harness=test`，真实磁盘/SQLite/Git Worktree/进程间 Socket，未调用真实云端模型）**：
  - M4 涉及全量 Vitest 套件（`apps/machine/src/`、`packages/protocol/src/`、`packages/client-core/src/`、`packages/design/src/`、`apps/desktop/src/`、`apps/desktop/dev/dev-machine.test.ts`）：**72/72 活跃测试文件（521/521 用例）全部通过**（1 个实时模型文件 `agy-acp.e2e.test.ts` 默认跳过；其中 `git-diff.integration.test.ts` 在与 Swift 编译并行跑时偶发单条 5s 超时，独立重跑 35/35 全过）。
  - `apps/desktop/dev/dev-machine.test.ts`（**4/4 通过**）：新增 M4 端到端双进程用例，针对真实 `MachineDaemon` + `DesktopWorkspace` 验证非 Git 项目默认原目录、Git 项目 `@` 目录与文件补全、基于指定分支新建 Worktree 与真实 `cwd`、生成中显式排队/编辑/撤回草稿/实时追加、下轮模型与思考深度生效、通过真实 `machine.config.update` RPC 收紧 `maxRuntimeMode` 权限上限、跨智能体 `previewHandoff` + `handoffSession` 血缘与原历史保留，以及脏 Worktree 拒绝普通删除 + `force: true` 真实删除磁盘目录。
  - 全仓 `pnpm test`：**182/185 文件（1180 用例）通过**；其余 3 处失败均为非 M4 改动引入的既有环境/并发用例（`apps/desktop/src/system-main.test.ts`、`apps/desktop/src/update-macos.test.ts`、`apps/hub/src/apns/apns-client.test.ts`）。
- **浏览器 Playwright E2E（模拟桥接 / Storybook）**：
  - `packages/design` 全量浏览器测试（含 `composer.spec.ts` 新增 `inline` `@` 目录 / `$` 技能 / `/` 命令测试）：**20/20 全部通过**。
  - `apps/desktop/browser/koto.spec.ts`：**21/21 全部通过**（含新增 3 组 M4 综合用例，覆盖完整输入与大段粘贴/引用/追加排队编辑撤回草稿、`⌘K` 多字段搜索/分组/离线/空态/`⌘1–9` 跳转、权限上限禁用、独立删除 Worktree 确认及智能体切换交接摘要预览与来源跳转）。
  - `apps/desktop/browser/design-app.spec.ts`、`design-conversation.spec.ts`、`session-picker.spec.ts`：**19/19 通过**。
  - 注：仓库基线 `fc1fd41` 上存在既有未更新的 6 项无关测试（`design-system.spec.ts` 图标数 132 vs 133、`design-acceptance.spec.ts:217` 已在 `fc1fd41` 移除的旧顶栏工具选择器、`workspace.spec.ts` 3 项旧面板用例），本里程碑未改动这些页面。

## 待用户亲验项与遗留说明

- **实机亲验清单（建议运行 `pnpm dev:koto`）**：
  1. 在中文输入法下验证多行换行、组词确认不误发、`@` 选择目录/文件、`/` 命令、`$` 技能、拖拽文件与 `⌘V` 粘贴图片及大段文本。
  2. 在真实 Codex / Antigravity 生成过程中验证「立即补充」「加入队列」、编辑排队内容与「撤回草稿」。
  3. 使用 `⌘K` 按标题、项目、路径、设备、分支、智能体搜索并使用 `⌘1–9` 直达，确认空态与离线标记。
  4. 分别在非 Git 文件夹与 Git 仓库中新建会话，验证新建 Worktree、真实路径展示、单独确认删除 Worktree，以及调整 Machine `maxRuntimeMode` 后前端禁用越权权限。
  5. 在已有会话中切换到另一智能体，验证「新建空白会话」与「携带上下文交接」（摘要预览、来源/下游跳转与原会话历史保留）。
- **后续项**：本机未安装 `claude` CLI 时，跨 Codex ↔ Claude Code 真实模型交接需在已安装 Claude Code 的环境补充真机亲验；移动端 / 远端同步与通知类能力留待后续里程碑推进。
