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
   - 待处理审批卡从 `WorkGroup` / `ActivityGroup` 提升至轮次底部独立展示（`HoistedRequests`），展示排队数量、真实命令或文件 Diff 预览，严格按底座 `decisions` 能力展示 `拒绝` / `本会话允许` / `始终允许` / `允许运行|允许修改|允许本次`；补充提问支持单/多题选项与自由回答；提交中防重复点击、离线/失效禁用，回执到达后即时更新状态，拒绝/停止/单轮结束均不自动完成会话，可继续追问。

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

## 待用户亲验项（真实 Codex，尚未消耗真实模型额度）

请启动 `pnpm dev:koto` 后按 #138 第 3–4 项完成亲验：

1. 将权限模式切至「需要审批」，让 Codex 修改隔离项目中的某个文件，核对审批卡中的目标路径/Diff 预览后点击「允许修改」，核对磁盘文件内容仅被写入一次且 Diff 吻合。
2. 发起另一项写入或命令操作并点击「拒绝」，核对目标文件未被该操作修改，且会话未结束、可继续追问。
3. 发起一个较长任务并在执行中点击「停止生成」，核对已发生的副作用与中止状态展示，并确认仍可在同一会话中继续追问。

## 遗留问题

- 工作区实时文件面板、右侧 Diff 审阅抽屉与草稿跨窗口重启恢复留待 M3/后续里程碑。
- 真实 Codex 实机亲验反馈待用户亲测后补充。
