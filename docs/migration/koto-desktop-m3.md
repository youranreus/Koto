# Koto Desktop M3 会话管理与恢复 & 多智能体适配器接入

2026-12-18 · [#139](https://github.com/youranreus/Koto/issues/139) · [总规格 #136](https://github.com/youranreus/Koto/issues/136)

基于 `1b21d7c` 的 `feat/koto-desktop-integration` 工作区。验证环境为 macOS arm64、Node `v24.24.0`、pnpm `12.29.0`、Electron `45.7.0`、`codex-cli 0.178.0`、`agy 1.5.32`（本机未安装 `claude` CLI）。

## M3（#139）核心改动摘要

1. **会话生命周期管理与分组归类**：
   - `packages/client-core/src/index.ts` 与 `apps/desktop/src/local.ts` 扩展 `renameSession` 与 `deleteSession`，支持原地操作非当前选中会话（与 `settleSession`/`reopenSession` 保持一致）。
   - `apps/desktop/dev/design/navigation.tsx`、`entry.tsx` 与 `apps/desktop/dev/desktop/desktop.tsx` 补齐右键菜单与「会话信息」弹窗内的 **重命名会话**、**确认删除会话**（默认不删除关联 Git Worktree，仅当会话存在 `worktreeId` 且用户显式勾选时传入 `confirmedWorktreeId`）。
   - 修正活跃待审批/待介入会话的分组规则：`attentionRows` 收纳所有 `group === "需要关注"` 的会话（不再因 `turnActive` 被分流至「工作中」），同时禁用待办/运行中会话的「标记为已完成」入口。
2. **会话隔离、草稿持久化与阅读位置稳定**：
   - `desktop.tsx` 对会话草稿接入静默防抖持久化与切换/卸载前即时落盘（`{ kind: "draft" }`），草稿按 `(targetKey, projectId, sessionId)` 隔离并随 `LocalClient` 持久化跨 Electron 重启恢复；新建草稿在 `DraftControls` 中切换机器/项目时保留未发送文本。
   - `entry.tsx` 在实时模式切换会话前快照保存 `scrollPositionsRef[active]`，首次打开未访问的长会话自动滚底并正确同步 `caughtUp`，优化长会话「回到底部」滚动窗口与滚底后恢复自动跟随逻辑，并统一适配 Lexical 输入框焦点恢复。
3. **Electron 重启与 Renderer 崩溃重建恢复**：
   - `apps/desktop/dev/dev-main.ts` 补齐 `render-process-gone` 自动重建机制（带 30 秒连续崩溃熔断保护，绝不重放上一条 IPC，重建后直接读取 Main 存活的 `DesktopWorkspace` 快照与本地草稿）。
   - `desktop.tsx` 增加历史截断时的「加载更早的记录」入口（`view.historyTruncated` → `{ kind: "refresh" }`）。
4. **独立重启 Machine：中断标记与不可恢复上下文显式告知**：
   - `apps/machine/src/store.ts` 启动恢复（`recoverInterruptedSessionsOnBoot`）同步清理崩溃前遗留的 `queued` 回合并归零 `queued_turn_count`，不静默重放任何未完成回合。
   - `apps/machine/src/harness/adapter.ts` 新增 `HarnessUnresumableContextError`；`codex-adapter.ts`、`claude-adapter.ts`、`acp-adapter.ts` 严格校验恢复后的底层会话/线程 ID 与原 `harnessSessionId` 一致（不一致或不支持 resume/load 时直接抛出 `HarnessUnresumableContextError`）；`session-manager.ts` 在恢复失败或已有历史回合却缺失 `harnessSessionId` 时显式拒绝，绝不回落新建上下文伪装续聊。
   - `apps/desktop/src/local.ts` 与 `packages/client-core/src/record.ts` 修复 `session.turn.failed` / `session.turn.interrupted` 透传 `payload.errorMessage`；`desktop.tsx` 与 `message-views.tsx` 将后台重启中断（`turn_interrupted`）与用户主动停止（`turn_cancelled`）拆分为独立提示，并对不可恢复上下文展示明确中文告警与新建会话指引。
5. **断线丢回执与操作标识对账**：
   - `desktop.tsx` 新增 `PendingReceiptBanner`：当 `view.pending` 为真时不再锁死侧栏切换，展示「消息正在等待确认，请勿重复发送」、提供「核对发送结果」（`{ kind: "refresh" }`）与二次确认「退回编辑」（`{ kind: "returnToDraft" }`）；修正 `<Failure>` 渲染与草稿回填竞争。
   - `packages/client-core/src/receipts.ts` 放行已携带相同 `clientActionId` 的 steered 消息对账，防止引导消息丢回执后误判为 `incomplete`。

## 剩余 Harness 适配器（Claude Code、Antigravity、Custom ACP）与多智能体接入摘要

1. **`ClaudeHarnessAdapter`（`apps/machine/src/harness/claude-adapter.ts`）**：
   - 补齐工具类型映射（`Glob`/`Grep` → `search`、`LS` → `ls`、`WebFetch` → `fetch`、`Agent`/`Task` → `task`、`PowerShell` → `execute`）。
   - 标准化工具 `rawInput` / `rawOutput`：`mcp__<server>__<tool>` 解析为 `{ server, tool, arguments }`，`Edit`/`MultiEdit`/`Write` 合成 unified diff `changes` 并在 `tool_result` 解析 `structuredPatch`，`Bash` 合并 `stdout`/`stderr` 到 `output`，拒绝授权时标记 `{ declined: true }`。
   - 接入 `AskUserQuestion` → `kind: "elicitation"` 结构化追问回传 `updatedInput.answers`，接入 `tool_progress` / `task_*` 实时进度、图片附件原生 base64 块、`slash_commands` 与 `contextTokens` 用量遥测，以及 `system/init` 严格续聊 `session_id` 校验。
2. **`AcpHarnessAdapter` 与 `AntigravityHarnessAdapter`（`apps/machine/src/harness/acp-adapter.ts`、`antigravity-adapter.ts`）**：
   - 解析 ACP 标准 `locations` 与 `content`（`diff` 块合成 unified diff `changes`、文本块提取至 `output`），支持 `sessionUpdate: "plan"` 计划流与 `usage_update` / `session/prompt` `usage` 遥测，拒绝权限时写入 `{ declined: true }`。
   - 规范 Elicitation 选项为 `choice`，支持 `thinkingLevel: null` 清除，缺少 `resumeSession`/`loadSession` 时显式抛出 `HarnessUnresumableContextError`；`AntigravityHarnessAdapter` 在 `full-access` 模式下支持 `allow_once` → `allow_session` → `allow_always` 回退。
3. **Desktop 多智能体界面与开发测试适配器**：
   - 新增 `apps/desktop/dev/design/harness-meta.tsx`（统一渲染 `harness-codex.png`、`harness-claude.png`、`harness-antigravity.png` 与 Kubai `cpu` 图标），彻底移除 `desktop.tsx` 中的 Codex 硬编码过滤与发信限制；侧栏展示全部 4 类智能体会话，`DraftControls` 与 `CascadingModelPicker` 支持动态切换智能体与按智能体分组选模型，设置页「编码工具」展示全部 4 类智能体状态与重新探测按钮。
   - `apps/desktop/dev/dev-test-harness.ts` 与 `dev-machine.ts` 在 `--harness=test` 模式下同时注册 `codex`、`claude`、`antigravity`、`acp` 4 套隔离测试适配器，支持无额度消耗的端到端自动化验证。

## 复现入口

- **真实多智能体实机验收（Codex / Antigravity / Claude Code）**：运行 `pnpm dev:koto`，新建并切换不同智能体会话，亲验重命名、完成/重开、确认删除（默认保留 Worktree）、长会话滚读与草稿隔离、关闭重建窗口与独立重启 Machine 后的中断/续聊表现。
- **隔离测试智能体模式（覆盖 4 类 Harness，不消耗模型额度）**：`pnpm dev:koto --harness=test --instance=m3-test`。
- **分步独立重启 Machine 调试**：分别运行 `pnpm dev:machine -- --instance=m3-real --harness=real` 与 `pnpm dev:connect -- --instance=m3-real --harness=real`，在回合执行中停止并重启 `dev:machine` 观察中断与续聊行为。

## 自动化验证记录（区分模拟与真实）

- **类型、静态检查与产物构建**：
  - `pnpm typecheck` 全仓通过；`pnpm lint` 零错误（无新增警告）；`pnpm --filter @koto/desktop build` 通过。
  - `swift test --package-path apple/Packages/KotoDesign`：**131/131** 通过。
- **Machine 单元测试与适配器契约（含模拟子进程与 Fake SDK）**：
  - `apps/machine/src/` 全量运行：**38/38 测试文件（235/235 用例）通过**（`agy-acp.e2e.test.ts` 默认跳过实时模型调用），含新增 `claude-tools.test.ts`（2 项）与 `acp-tools.test.ts`（3 项），覆盖 Claude/ACP/Antigravity 工具链、Diff、Elicitation、遥测、Plan 与不可恢复上下文错误。
- **Client-Core、协议、设计包与双进程集成（`--harness=test`，真实磁盘与真实进程，未调用真实模型）**：
  - `packages/protocol/src/`、`packages/design-tokens/src/`、`packages/design/src/`：**20/20 测试文件（100/100 用例）通过**。
  - `packages/client-core/src/`、`apps/desktop/src/`（`local` / `local-recovery` / `workspace` / `session-actions` / `session-search`）与 `apps/desktop/dev/`：**32/32 测试文件（265/265 用例）通过**，其中 `dev-machine.test.ts`（3/3）启动真实隔离 `MachineDaemon` + `DesktopWorkspace` 验证多智能体会话、非当前会话重命名/删除（保留磁盘目录）、跨重启草稿与上下文恢复、独立重启 Machine 中断标记与不可恢复上下文显式拒绝。
- **桌面浏览器 Playwright E2E（模拟桥接）**：
  - `koto.spec.ts`（16 项）、`design-app.spec.ts`、`design-conversation.spec.ts`、`session-picker.spec.ts`：**35/35 全部通过**，覆盖 M3 重命名/删除（默认不勾选删 Worktree）、待审批归入「需要关注」、中断/不可恢复中文提示、丢回执恢复条与二次确认退回编辑、多智能体侧栏展示与新会话切换 Antigravity 发送。

## 待用户亲验项与遗留说明

- 本阶段自动化已覆盖双进程集成、模拟桥接 E2E 与全部 4 类适配器契约；**真实模型（Codex / Antigravity / Claude Code）实机亲验**（包含重启 Electron 核对前一轮独有上下文、独立重启真实 Machine 与本机断线实测）待用户在本地运行 `pnpm dev:koto` 亲验确认后，再关闭 [#139](https://github.com/youranreus/Koto/issues/139) 并推进 M4。
- 本机环境未安装 `claude` CLI，Claude Code 真机端到端回归待在已安装并登录 Claude Code 的环境补充亲验。
