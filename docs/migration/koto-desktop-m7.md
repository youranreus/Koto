# Koto Desktop M7 助理与跨端协作

2026-12-19 · [#143](https://github.com/youranreus/Koto/issues/143) · [总规格 #136](https://github.com/youranreus/Koto/issues/136) · 关联 [#104](https://github.com/youranreus/Koto/issues/104)、[#105](https://github.com/youranreus/Koto/issues/105)、[#106](https://github.com/youranreus/Koto/issues/106)、[#109](https://github.com/youranreus/Koto/issues/109)、[#110](https://github.com/youranreus/Koto/issues/110)

基于 `f1e3b81` 的 `feat/koto-desktop-integration` 工作区。验证环境为 macOS arm64、Node `v24.24.0`（开发）/ Node `v26.15.0`（签名构建与原生插件）、pnpm `12.29.0`、Electron `45.7.0`。

## M7（#143）核心改动摘要

1. **协同控制层与菜单路由（`apps/desktop/src/desktop/assistant-controller.ts`、`system-controller.ts`、`assistant.ts`）**：
   - 新增纯函数模块 `assistant-controller.ts`：
     - `mapAssistantTranscript()`：将真实 `MindClient` 分组消息与流式增量（`groups`、`stream`、`status`）映射为新版 `AssistantTranscriptView` 数据，仅输出最终回复正文、附件与 `koto://` 引用、中断/错误标记及等待态三个点指示器，不在任何界面展示助理内部思考过程或中间工具步骤。
     - `buildCollaborationSources()` / `resolveCollaborationSource()`：统一构建跨设备 `koto://` 来源（设备、项目、会话、任务）并支持别名解析与失效提示。
     - `mergeHandoffLineage()`：合并本机交接信息与 Hub 跨机 `dispatch.links`，去重展示上游/下游交接目标与设备名称。
     - `computeDeviceFooterLabel()` / `summarizeAssistantSidebar()`：聚合本机、纯远程与混合多机连接态、待审批派发计数与全局紧急停止锁定态。
   - `computeMenuState()`：在已配对 Hub 时启用 `assistant`（`⌘1`）与 `kanban`（`⇧⌘K`）原生菜单命令（即使本机编码会话离线也可切换助理与任务看板），并同步动态 `<助理名>`。
   - `AssistantDesktop`：修复同一 `HubServices` 链路下子客户端自动补连边界；`send` 使用 `@koto/protocol` 的 `extractInlineKotoReferenceUris` 校验并同步内联 `@` 引用，配合渲染层串行草稿队列彻底消除快速回车或带内联引用发送时的 `draft_changed` 误报；`pin` 支持直接固定任意有效设备/项目/任务 URI。
2. **新版助理主对话、Grok Bot 风格顶栏/可拖拽右侧抽屉与 ADE 同款共享输入（`packages/design/src/composer.tsx`、`mention-node.tsx`、`mentions.ts`、`apps/desktop/src/desktop/assistant-panels.tsx`、`assistant-avatar.tsx`、`design/composer-panel.tsx`、`design/message-views.tsx`、`design/rich-content-utils.ts`、`design/rich-content.tsx`、`design/entry.tsx`、`desktop.tsx`）**：
   - 开放侧栏 `<助理名>` 入口（自定义头像同步、动态名称、Hub 在线态圆点、待审批派发徽章、全局锁定标记）及 `⌘1` / `⌘K` 快捷跳转，纯远程零本地项目场景下不再被「还没有项目」遮挡。
   - 对话顶栏收口为居中悬浮身份胶囊（参考 Grok Bot：单层清晰描边、hover 渐显右箭头 `>`，点击展开/收起右侧抽屉），隐藏助理视图左侧消息刻度轨，保持干净对话画布。
   - 右侧抽屉（`AssistantInspectorDrawer`）融合 Grok Bot 布局与旧版 Swift 助理抽屉：对齐 Grok Bot 顶部 52px 条与 34×34px 细描边圆形按钮（左上齿轮直达「设置 → 助理」、右上关闭）、单条可拖拽分割线 `<ResizeSash>`（300–640px 持久化宽度）、居中 64px 圆润的机器人头像（哑光面板，机身随指针轻微转动，眼睛跟随并眨眼）。「减少动态效果」仅在选择「跟随系统」时读取系统偏好，「始终减少」仅保留眼睛跟随，「从不减少」启用完整动效，点击头像展开八色面板，选色立即在本机侧栏、顶栏和抽屉同步，再次点击头像或在面板外点击即可收起。点击显示名原位编辑，回车或失焦保存，Esc 取消。下方为「概览（待审批派发、近期派发、已固定上下文、全局紧急停止）」「设备状态（设备列表、内联引用/固定、单机紧急停止）」「任务看板（紧凑看板 + 全屏看板入口）」三页签；「近期派发」移入抽屉不再打断对话流。
   - 助理输入框直接复用 ADE 同款 `ComposerPanel`（`data-composer="" data-assistant=""`，空草稿默认单行紧凑胶囊态），`@` 补全支持跨设备项目/会话/任务/设备，选中后直接以 Lexical `MentionNode` 内联富文本蓝色标签插入输入框（与 `@文件`/`$技能` 交互一致，无额外上方胶囊条），发出后的用户消息与助理回复统一使用 `.inlineMentionTag` 渲染且自动去重；保留 `+` 附件/粘贴剪贴板图片菜单、超 32 KiB 粘贴转附件与停止回复按钮。
   - 接入 `AssistantRecoveryBanners`：未知轮次恢复与失败/未知发送恢复，所有高敏动作均携带 `data-collaboration-target` 与 `data-assistant-action` 信任点击手势。
3. **全屏三列看板与深链（`assistant-panels.tsx`、`desktop.tsx`）**：
   - 抽屉「任务看板」页签与 `⇧⌘K` 快捷键均可直达全屏三列看板，`koto://kanban/<taskId>` 深链直接打开看板并定位任务详情。
   - 完整保留 `TaskBoard` 三列筛选、增改、状态流转、评论、定时挂起与清除、删除二次确认及「转入`<助理名>`」仅附一次任务引用不自动发送。
4. **跨端派发审批、紧急停止与跨机交接（`assistant-panels.tsx`、`dev-env-controls.tsx`、`desktop.tsx`）**：
   - 活跃待审批 `<助理名>派发请求` 卡片支持实时倒计时、可调任务内容与受 `mindMaxRuntimeMode` 约束的执行权限 `<Select>`；全局与单机紧急停止/解除锁定收纳至右侧抽屉两步确认，严格绑定 `data-collaboration-target` + `data-dispatch-action`。
   - 编码会话顶部保持干净（仅 `ⓘ` 会话信息与工作台按钮），跨设备交接复用侧栏会话右键菜单「交接会话…」打开 `CrossMachineHandoffModal`，并在 `HandoffLineageBanner` 展示 `<助理名>派发` 来源徽章与双向跨机交接血缘跳转。
5. **设置页规范化、旧版配对迁移与侧栏多机底栏（`design/settings.tsx`、`design/navigation.tsx`、`daily-settings-panels.tsx`、`desktop.css`、`scripts/migrate-legacy.ts`）**：
   - 「常规」设置：将「运行方式」改为标准下拉选择框 `<Select>`，将「本机后台服务」拆分为单行清晰的连接/关闭服务/重置数据/命令链接设置项。
   - 「助理」设置：页面标题、状态、说明文案统一使用「助理」而非动态自定义名，右侧输入框统一固定 220px 宽度，移除浏览器原生 `<datalist>` 倒三角提示并改为按服务商动态 placeholder。
   - 「服务连接」设置：「复制配对链接」按钮升级为品牌强调蓝（`Button variant="accent"`），移除已连接设备中的「切换设备」按钮；侧栏底部设备按钮点击直达「服务连接」。
   - 新增旧版 Swift 客户端 Hub 配对迁移脚本（`apps/desktop/scripts/migrate-legacy.ts`），支持将旧版已配对 Hub 凭据安全导入新版 Electron `safeStorage`。

## 复现入口

- **构建并打开新版签名包连接日常实例（保留 Swift 客户端）**：
  ```bash
  fnm exec --using=26 pnpm build:koto
  open "apps/desktop/dist/KotoMac.app"
  ```
- **打包冒烟与沙盒复验**：`fnm exec --using=26 pnpm --filter @koto/desktop run smoke:package`
- **真实 Hub / 双 Machine / 跨端审批 / 离线恢复集成测试**：
  ```bash
  pnpm exec vitest run --maxWorkers=1 \
    tests/client-mind.integration.test.ts \
    tests/client-tasks.integration.test.ts \
    tests/client-dispatch.integration.test.ts \
    tests/client-hub.integration.test.ts \
    tests/client-attachments.test.ts \
    tests/client-runtime.integration.test.ts \
    tests/cross-machine-handoff.integration.test.ts \
    tests/multi-machine-hub.integration.test.ts \
    apps/desktop/src/workspace.test.ts \
    apps/desktop/src/preload.test.ts \
    packages/client-core/src/dual.test.ts \
    packages/client-core/src/shared-replay.test.ts
  ```
- **新版桌面 M5–M7 Playwright E2E 回归**：
  ```bash
  pnpm --filter @koto/desktop exec playwright test browser/koto.spec.ts -g "M5：|M6：|M7："
  ```

## 自动化验证记录（区分模拟与真实）

### 1. 真实多进程 Hub + 双 Machine、真实签名包与底座集成

- **类型检查与代码规范**：
  - `pnpm typecheck`：全仓 **0 错误**。
  - `pnpm exec biome check --diagnostic-level=error .`（670 文件）：**0 错误**。
- **真实 Hub + 双 Machine 跨端协作与三种运行方式集成（Vitest，12 文件 118/118 全部通过）**：
  - `tests/client-hub.integration.test.ts`（28/28）：本机/纯远程/混合路径、Hub 与本机去重（`excludeMachineIds`）、单边断线不改投、并发双端审批仅一次生效、重连去重与增量回放。
  - `tests/client-mind.integration.test.ts` + `tests/client-tasks.integration.test.ts` + `tests/client-dispatch.integration.test.ts`：真实 Hub 承载 Mind 流式回复/中断/重试/回执核对、任务看板跨端同步与单次转入、跨端派发审批竞争（仅一次生效）与全局/单机紧急停止、跨机交接简报与未核实恢复。
  - `tests/cross-machine-handoff.integration.test.ts`（2/2）+ `tests/multi-machine-hub.integration.test.ts`（2/2）：双机跨设备交接、未提交/未推送警告、血缘指针与 `clientActionId` 幂等。
  - `tests/client-runtime.integration.test.ts`（15/15）+ `tests/client-attachments.test.ts`（6/6）+ `packages/client-core/src/dual.test.ts`（5/5）+ `packages/client-core/src/shared-replay.test.ts`（3/3）。
  - `apps/desktop/src/workspace.test.ts`（28/28，含内联 `@` 引用发送与草稿变更校验回归）+ `apps/desktop/src/preload.test.ts`（9/9）+ `apps/desktop/src/desktop/system-controller.test.ts`（11/11）+ `apps/desktop/src/desktop/assistant-controller.test.ts`（8/8，验证不展示思考/工具步骤）+ `apps/desktop/src/styles-and-copy.test.ts`（2/2）。
- **真实 macOS Developer ID 签名包与打包冒烟（`fnm exec --using=26 pnpm build:koto` + `smoke:package`）**：
  - **通过**：`codesign --verify --deep --strict`、全部 `minos <= 13.5`（`KotoMac` `d1127942...`、`Electron Framework` `22851703...`、`koto-native.node` `0ff4a58e...`、`node` `b9cf2fcd...`、`koto-machine-launcher` `e1663ce9...`）、N-API 加载（`N-API load and browser enumeration OK 3`）、6 项 Electron Fuses、14 项沙盒拦截与打包态全流程冒烟均通过。
- **Swift / iOS 共享包回归**：
  - `swift test --package-path apple/Packages/KotoDesign`：**131/131 通过**。
  - `swift test --package-path apple/Packages/KotoProtocol`：**24/24 通过**。

### 2. 模拟桥接 / 浏览器 Playwright E2E 验证

- **新版桌面 M6 + M7 专项 E2E（`browser/koto.spec.ts -g "M7|M6"`，4/4 全部通过）**：
  - M7 用例 1：侧栏 `<助理名>` 入口与待审批计数、多机底栏文案、原生菜单 `assistant`/`kanban` 启用、不展示思考过程/处理步骤、失效 `koto://` 来源提示、固定上下文条、未知发送恢复二次确认、共享 Lexical 单行紧凑输入与 `@` 内联 `MentionNode` 插入/发送后 `.inlineMentionTag` 统一渲染、Grok Bot 风格右侧抽屉可拖拽调节宽度（`slider`）与「转入小琴」、`koto://kanban/task-1` 深链自动定位详情，以及 `⌘K` 搜索直达助理与任务看板。
  - M7 用例 2：纯远程设备底栏文案、`<助理名>派发` 徽章与跨机交接血缘展示、顶栏无「跨设备交接」按钮且通过侧栏右键「交接会话…」打开跨机交接弹窗（未提交/未推送警告、目标选择、简报预览、信任手势确认）、右侧抽屉全局紧急停止锁定与解除、派发审批卡片批准与抽屉「近期派发」、底栏设备按钮直达「服务连接」（无「切换设备」按钮），以及「助理」设置页保存显示名并实时更新侧栏。
- **设计系统回归（`design-app.spec.ts` 9/9）**：**9/9 全部通过**。

## 用户亲验记录（已验收通过）

用户已完成实机验收与四轮细节打磨（原有 `/Applications/KotoMac.app` Swift 客户端完整保留，日常数据与开发数据隔离），核心提交已推送至 `feat/koto-desktop-integration`：

- `2a49869` 接入新版助理主对话、任务看板、派发审批、紧急停止与跨机交接
- `a8343d7` 修复代码审查发现的令牌、文案、Portal 粘贴手势、离线 Hub 隔离与抽屉 Esc 焦点问题
- `2169165` 新增旧版 Swift Hub 配对迁移脚本（`migrate-legacy.ts`）并完成本机历史配对导入
- `0dc5d44` 第一轮实机打磨：常规/助理/服务连接设置规范化、Grok Bot 悬浮顶栏胶囊与三页签右侧抽屉、迁移「近期派发」至抽屉、复用 ADE 共享输入框、隐藏助理消息刻度轨
- `cfeffb7` 第二轮实机打磨：修复悬浮胶囊单层清晰描边、移除原生 `<datalist>` 黑色倒三角、恢复助理输入框初始单行紧凑态与 `@` 补全适配、对齐 Grok Bot 抽屉顶栏按钮、消除双分割线并支持拖拽调宽、移除「切换设备」按钮
- `638e7eb` 第三轮实机打磨：移除编码会话顶部「跨设备交接」按钮（复用侧栏右键菜单）、彻底取消助理思考过程与处理步骤展示、将 `@` 引用升级为输入框内联 `MentionNode` 富文本标签并统一发出消息 `.inlineMentionTag` 渲染
- `fcbf1ed` 修复内联 `@` 引用与快速回车发送触发 `draft_changed` 误报及抽屉直接固定设备上下文问题

## 遗留问题与备注

- 全仓 `pnpm test` 中 3 个历史遗留旧版桌面单测（`system-main.test.ts`、`shell.test.ts`、`onboarding.test.ts`）涉及旧版 `legacy-app.tsx` / jsdom 缺少 `ClipboardEvent` 与 `app.setName` mock，与本次 M7 改动无关；将在后续 M8/M9 清理旧版残留时统一收口。
- 按 [#136](https://github.com/youranreus/Koto/issues/136) 阶段交付约定，M7（[#143](https://github.com/youranreus/Koto/issues/143)）已验收关闭，继续在 `feat/koto-desktop-integration` 推进后续里程碑 M8（[#144](https://github.com/youranreus/Koto/issues/144)），暂不合入 `master`。
