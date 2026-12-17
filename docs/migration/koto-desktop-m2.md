# Koto Desktop M2 首次真实编码

2026-12-17 · [#138](https://github.com/youranreus/Koto/issues/138) · [总规格 #136](https://github.com/youranreus/Koto/issues/136)

基于 `4c67479` 的 `feat/koto-desktop-integration` 工作区。验证环境为 macOS arm64、Node v24.24.0、pnpm 12.29.0、Electron 45.7.0、`codex-cli 0.178.0`。

## Grok Build 3.35.4 取证对齐摘要

使用 REA 7.1.0 对本机 `/Applications/Cursor.app/Contents/Resources/app/molten/dist/renderer/`（`<title>Grok Build</title>`，`startup-packages`、`startup-shared`、`agent-transcript-tool-views`、`agent-conversation-copy`）完成静态取证，并严格按其工具链、工具展示与生成态状态逻辑实现：

1. **工具链与底座数据透出**：
   - `CodexHarnessAdapter`（`apps/machine/src/harness/codex-adapter.ts`）完整接入 `codex-cli 0.178.0` 协议：`commandExecution` 保留 `commandActions`、`durationMs` 并流式刷新 `item/commandExecution/outputDelta`（250ms 节流、64KB 尾部限长）；`fileChange` 保留逐文件 `changes` 与 unified diff、接入 `item/fileChange/patchUpdated`，并在 `item/fileChange/requestApproval` 到达时补齐已追踪的文件变更预览；`mcpToolCall` 保留 `server`、`tool`、`arguments`、`result`、`error` 并接入 `item/mcpToolCall/progress`；同时支持 `webSearch`、`imageView`、`collabAgentToolCall` 与 `dynamicToolCall`。
   - `apps/desktop/src/local.ts` 通过白名单结构化投影 `LocalToolData`（不裸露任意未验证原始字符串），保留 `toolCallId`、`toolStatus`、`startedAtMs`、`completedAtMs`、审批 `RequestCard.toolCall` 与 `session.turn.cancelled`/`interrupted`/`failed`/`diff`/`runtime_request.resolved` 结构化事件，并在轮次被停止/中断时将未完成工具标记为 `aborted`。
2. **工具展示规则**：
   - 双层折叠严格对齐 Grok Build：生成中不套外层 `WorkGroup`；完成后若最终正文前存在多步工作，聚合为 `已工作 用时 Xs`，仅刚在眼前看完整条生成过程的最新轮次默认保持展开（`unfoldLatestTurn`），历史与重载默认收起，失败步骤始终保留展开与摘要；单条独立工具不套娃。
   - 内层 `ActivityGroup` 按 Grok Build `kL` 优先级汇总（纯思考 / 纯浏览 / 纯命令 / 全跳过 / 编辑主导带完成后彩色 `+A -D` / 探索混合按规范槽位顺序拼接），去除旋转圈与成功绿勾，运行中采用纯中性 Shimmer 扫光，并在未手动展开时提供 `144px` 限高自动滚底实时预览窗（`zL`），点击预览或其中单步即固定展开保留用户阅读内容。
   - 思考块（`CL`）解析 Codex 粗体/标题行（`**...**` / `# ...`），运行中默认展开，完成后自动收起并仅保留标题或 `思考了 Xs/片刻`，用户手动展开选择持久保留。
   - 单步工具按类型呈现真实参数、实时输出、结果与错误：Shell 命令展开 `$ command` + `cwd` + 去除 ANSI 的 200px 自动滚底输出与退出码；文件变更展开行内 Diff（带行号与词级增删高亮）并汇总至轮次底部变更卡片；MCP 展示可切换 JSON 参数、实时进度与输出/错误；子任务运行态采用 3×3 点阵指示器。
3. **生成态状态展示规则**：
   - 按 Grok Build `computeTailStatus` 优先级阶梯计算尾部状态：`blocking`（`等待审批` / `等待回复`） > `running`（`正在读取/运行/编辑 ...`） > `generating`（`思考中`） > `planning`（默认 `正在规划下一步`，停止中切为 `正在停止…`，重连中切为 `正在重新连接…`）。
   - 严格遵守抑制与归位规则：助手正文流式输出非空文本时隐藏（`Mit`）；独立运行中工具/思考或已展开活动组内已有运行中步骤时隐藏（`Pit`）；活动组已展开且工具间隙进入规划态时，将 `正在规划下一步` 渲染在活动组内部末尾（`IY` `planningInGroup`）；活动组折叠时点击尾部状态行直接展开该组。
4. **待审批与补充提问提升**：
   - 待处理审批卡从 `WorkGroup` / `ActivityGroup` 提升至轮次底部独立展示（`HoistedRequests`），展示排队数量、真实命令或文件 Diff 预览，严格按底座 `decisions` 能力展示 `拒绝` / `本会话允许` / `始终允许` / `允许本次`；补充提问支持单/多题选项与自由回答；提交中防重复点击、停止中/离线/失效禁用，回执到达后即时更新状态，拒绝/停止/单轮结束均不自动完成会话，可继续追问。

## 复现入口

- **真实 Codex 实机验收**：在仓库根目录运行 `pnpm dev:koto`。可在设置中将「新会话默认权限」或「当前会话」切为「需要审批」，向隔离示例项目（`.koto-dev/instances/koto/`）发起修改文件与执行命令请求，逐项亲验允许写入一次、拒绝另一项操作与停止运行中任务。
- **独立测试智能体（不消耗真实模型额度）**：`pnpm dev:koto --harness=test --instance=m2-test`。
- **纯浏览器模拟场景**：访问开发日志中的 `/app?desktop=mock` 或 `/design`。

## 自动化验证记录（区分模拟与真实）

- **类型与静态检查**：`pnpm typecheck` 全仓通过；`pnpm lint` 零错误（46 条既有 CSS 警告，无新增警告）。
- **单元测试（模拟协议与状态机）**：
  - `apps/machine/src/harness/codex-tools.test.ts`（1 项）、`adapter-contract.test.ts`（30 项）、`model-thinking.test.ts`（7 项）全部通过，覆盖 Fake Codex `commandActions`、`outputDelta` 流式输出、`fileChange` 审批 Diff 补齐与 MCP 进度/错误。
  - `apps/desktop/src/local.test.ts`（30 项）、`apps/desktop/dev/design/conversation-engine.test.ts`（14 项）、`apps/desktop/dev/desktop/tool-activity.test.ts`（4 项）全部通过，覆盖 `LocalToolData` 白名单投影、`aborted`/`skipped` 区分、Grok Build `kL` 汇总、思考标题解析、`computeTailStatus` 优先级与抑制规则以及 unified diff 解析。
  - 全仓 `pnpm test` 运行 184 个测试文件：1165 项通过、1 项跳过；并发运行 Playwright 时 `tests/desktop-release.test.ts` 超时，单独复跑 3/3 通过；`apps/desktop/src/update-macos.test.ts` 中 macOS `exchangeBundles` 用例在当前沙箱环境受限失败（与本里程碑改动无关）。
- **独立真实进程 + 真实磁盘集成（`--harness=test`，未调用真实模型）**：
  - `apps/desktop/dev/dev-machine.test.ts`（2 项）全部通过：启动两套独立 `MachineDaemon` 与 `DesktopWorkspace`，验证审批允许写入一次（`src/demo.ts` 仅写入 1 次）、跨重启恢复与追问、拒绝写入（`src/demo.ts` 字节级未改动且 `settled === false`）、运行中/待审批态停止任务（取消待审批请求、写入 `turn_cancelled`、目标文件未改动且会话仍保持开放）。
- **桌面浏览器 Playwright（模拟桥接）**：
  - `apps/desktop/browser/koto.spec.ts` + `apps/desktop/browser/design-conversation.spec.ts` 共 16 项全部通过，覆盖 144px 实时预览窗、点击预览固定展开、ANSI 清理与 Shell 输出卡、文件审批 Diff 预览、自由回答与选项提交、离线禁用、停止中止与继续追问。

## 2026-12-17/18 亲验反馈与收尾验收通过

用户启动 `pnpm dev:koto` 使用真实 Codex 模式完成实机亲验并持续反馈细节，逐项对齐后确认验收通过：

1. **审批卡片与工具展示彻底对齐 Grok Build**：
   - 在 `/design-system#tool-approval-prototype` 建立 5 类审批卡片原型（Shell 命令、MCP 工具 JSON 参数、文件编辑/删除 Diff、只读主体与补充提问）并落地至真实窗口 `HoistedRequests`：统一单层 `.tCard` 外壳、Kubai 图标与对齐操作标签（`跳过` / `本会话允许` / `始终运行 <cmd>` / `运行` / `允许` / `提交`），并消除与输入框 `.approvalCard` 的样式冲突。
   - 重构 Shell/MCP 折叠卡片与语法高亮（`dev/design/shell-highlight.tsx`）：去除多余外框与 `cwd` 栏、精简空白与空正文行、去掉工具条状态图标 / 退出码徽标 / 悬停色块；`WorkGroup` 标题严格遵循 Grok Build `rY` 文案规则，统一展示 `已工作 用时 <duration>`。
2. **外观、控件与桌面品牌细节**：
   - 修正小号 Switch 滑块位移溢出与单行用户气泡复制按钮垂直居中。
   - 接入 macOS 系统浅色/深色外观自动跟随（`data-theme-mode="system"`，实时桌面默认「跟随系统」）。
   - 替换 Electron 开发窗口名称为「Koto」并生成 macOS 圆角矩形 Dock 图标（`apps/desktop/scripts/app-icon.ts`）。
3. **侧边栏会话状态流转、实时状态与 Motion 过渡**：
   - 支持原地完成/恢复非当前会话（`LocalClient.toggleListedSession` + `runQuiet`），重复点击当前会话无刷新；侧栏采用 T3 Code 布局（顶部 `需要关注`/`进行中`，底部 `工作中` 与默认收起向上展开的 `已完成`，去除底部分割线并补充行间与组间呼吸间隙）。
   - 修正 `LocalClient` 收到 `session.turn.*` / `session.runtime_request.*` 实时事件后即时同步 `this.sessions`，并为后台运行会话补充轻量静默同步，解决跑完后侧栏状态不自动刷新的问题；统一按 `lastActivityAt` 降序 + `sessionId` 确定性排序，杜绝恢复后切换会话时列表顺序互换。
   - 工作中会话移除蓝点，改为旋转 Kubai `circle-dashed` 图标与实时耗时（`工作中 X 秒/分钟/小时`）；收起的「工作中」与「已完成」分组在选中其中会话时仍将当前会话露在外面；后台/失焦窗口中生成完成回到上方列表时显示绿色未读状态字「已生成」，点击即标为已读并持久化。
   - 使用 `motion/react`（`LayoutGroup` + `layout="position"` + `layoutId` + `AnimatePresence mode="popLayout"`）实现纯位移跨组滑行与目标收起时的定向淡出，滑行期间锁定未溢出容器的临时滚动条防止宽度缩窄跳动，悬停切换会话不闪烁时间。

### 末轮验证记录

- `pnpm icons:sync` 同步 133 枚 Kubai Line 图标；`swift test --package-path apple/Packages/KotoDesign` `131/131` 通过。
- `pnpm typecheck`、`pnpm lint`（零错误）与 `pnpm --filter @koto/desktop build` 均通过。
- Vitest（`packages/client-core/src/`、`apps/desktop/src/local.test.ts`、`workspace.test.ts`、`session-search.test.ts`、`dev/desktop/tool-activity.test.ts`、`dev/dev-machine.test.ts`）：`176/176` 通过。
- Playwright（`koto.spec.ts`、`design-app.spec.ts`、`design-conversation.spec.ts`、`session-picker.spec.ts`）：全部 `34/34` 通过（含审批、工具流、跟随系统深浅外观、原地完成/恢复、稳定排序、实时状态同步、耗时与收起露出、绿色「已生成」未读与滑行期间零宽度抖动回归；模拟桥接用于逐帧与状态机回归，真实 Codex 实机流程已由用户亲验通过）。

## 遗留问题

- 工作区实时文件面板、右侧 Diff 审阅抽屉与草稿跨窗口重启恢复留待 M3/后续里程碑。
- 按 #136 阶段交付约定，本次收尾提交推送至 `feat/koto-desktop-integration`，暂不合入 `master`。
