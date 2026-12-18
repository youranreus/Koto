# Koto Desktop M7 助理与跨端协作

2026-12-19 · [#143](https://github.com/youranreus/Koto/issues/143) · [总规格 #136](https://github.com/youranreus/Koto/issues/136) · 关联 [#104](https://github.com/youranreus/Koto/issues/104)、[#105](https://github.com/youranreus/Koto/issues/105)、[#106](https://github.com/youranreus/Koto/issues/106)、[#109](https://github.com/youranreus/Koto/issues/109)、[#110](https://github.com/youranreus/Koto/issues/110)

基于 `f1e3b81` 的 `feat/koto-desktop-integration` 工作区。验证环境为 macOS arm64、Node `v24.24.0`（开发）/ Node `v26.15.0`（签名构建与原生插件）、pnpm `12.29.0`、Electron `45.7.0`。

## M7（#143）核心改动摘要

1. **协同控制层与菜单路由（`apps/desktop/src/desktop/assistant-controller.ts`、`system-controller.ts`、`assistant.ts`）**：
   - 新增纯函数模块 `assistant-controller.ts`：
     - `mapAssistantTranscript()`：将真实 `MindClient` 分组消息与流式增量（`groups`、`stream`、`status`）映射为新版 `AssistantTranscriptView` 数据，支持中间思考过程（`思考过程`）与工具/回复步骤（`工具操作` / `回复步骤`）、附件芯片、`koto://` 来源芯片、中断/错误标记及等待态切换。
     - `buildCollaborationSources()` / `resolveCollaborationSource()`：统一构建跨设备 `koto://` 来源（设备、项目、会话、任务）并支持别名解析与失效提示。
     - `mergeHandoffLineage()`：合并本机交接信息与 Hub 跨机 `dispatch.links`，去重展示上游/下游交接目标与设备名称。
     - `computeDeviceFooterLabel()` / `summarizeAssistantSidebar()`：聚合本机、纯远程与混合多机连接态、待审批派发计数与全局紧急停止锁定态。
   - `computeMenuState()`：在已配对 Hub 时启用 `assistant`（`⌘1`）与 `kanban`（`⇧⌘K`）原生菜单命令（即使本机编码会话离线也可切换助理与任务看板），并同步动态 `<助理名>`。
   - `AssistantDesktop.connect()`：修复同一 `HubServices` 链路下子客户端（Mind / Tasks / Dispatch）瞬时初始化失败后无法自动补连的边界问题。
2. **新版助理主对话、阅读与共享输入（`apps/desktop/src/desktop/assistant-panels.tsx`、`design/message-views.tsx`、`design/entry.tsx`、`desktop.tsx`）**：
   - 开放侧栏 `<助理名>` 入口（动态名称、Hub 在线态圆点、待审批派发徽章、全局锁定标记）及 `⌘1` / `⌘K` 快捷跳转，纯远程零本地项目场景下不再被「还没有项目」遮挡。
   - `AssistantTranscriptView` 支持可折叠推理/工具步骤（运行中与失败默认展开、完成默认折叠）、用户与助理消息上的可点击 `koto://` 来源芯片（失效弹出中文提示）及 HTML 隔离预览浮层。
   - `AssistantComposerPanel` 复用 `@koto/design` Lexical `ComposerEditor`（`data-composer="" data-assistant=""`），支持中文输入法、`Enter`/`⌘Enter` 发送、`Shift+Enter` 换行、`@` 跨设备来源补全、引用固定（`固定为上下文` / `取消固定`）、文件与图片附件、超 32 KiB 粘贴转附件（10 MiB / 5 件上限）、离线草稿编辑与中断回复（`停止<助理名>回复`）。
   - 接入 `AssistantRecoveryBanners`：未知轮次恢复（`结束等待` → `确认结束等待`）与失败/未知发送恢复（`核对记录`、`重试` / 二次确认 `确认重发`、`丢弃此消息`），所有高敏动作均携带 `data-collaboration-target` 与 `data-assistant-action` 信任点击手势。
3. **任务抽屉、全屏三列看板与深链（`assistant-panels.tsx`、`desktop.tsx`）**：
   - 助理页顶栏接入右侧「任务抽屉」开关与全屏「任务看板」入口（`⇧⌘K`），并接通 `koto://kanban/<taskId>` 深链直接打开任务看板并定位详情（替代原 M6 占位提示）。
   - 完整保留 `TaskBoard` 三列筛选、增改、状态流转、评论、定时挂起与清除、删除二次确认及「转入`<助理名>`」仅附一次任务引用不自动发送。
4. **跨端派发审批、紧急停止与跨机交接（`assistant-panels.tsx`、`dev-env-controls.tsx`、`desktop.tsx`）**：
   - `AssistantDispatchSection` 呈现待审批 `<助理名>派发请求` 卡片（实时倒计时、可调任务内容与受 `mindMaxRuntimeMode` 约束的执行权限 `<Select>`、目标离线或锁定禁批准、合法提案可拒绝、可展开「近期派发」一键「打开会话」）。
   - `EmergencyStopButton` 支持全局及单机「紧急停止」与「解除锁定」两步确认与过时状态守卫，严格绑定 `data-collaboration-target` + `data-dispatch-action`。
   - 编码会话顶部新增「跨设备交接」入口与 `CrossMachineHandoffModal`（目标设备/项目/智能体/Worktree 选项、未提交与未推送警告、不暗示同步源码说明、交接简报预览、确认交接及未核实交接恢复），并在 `HandoffLineageBanner` 展示 `<助理名>派发` 来源徽章与双向跨机交接血缘跳转。
5. **助理设置与侧栏多机底栏（`design/settings.tsx`、`design/navigation.tsx`、`daily-settings-panels.tsx`、`desktop.css`）**：
   - 设置弹窗新增「助理」分组（支持搜索定位），接入 `AssistantSettingsPanel`（`<助理名>服务状态`、显示名、模型服务、模型、思考深度 `<Select>`、API Key 配置/清除、人格与长期原则，保存携带 `data-settings-action` 信任手势）。
   - 启用侧栏底部设备按钮：展示多机连接汇总（`本机` / `N 台设备已连接` / `仅远程 · N 台设备` / `设备未连接`），点击直达「设置 → 服务连接」；快捷键清单补齐 `⌘1` 与 `⇧⌘K`。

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
  - `pnpm typecheck`：全仓 9 个包 + 根工程 **0 错误**。
  - `pnpm lint`（`biome check .`，666 文件）：**0 错误**。
- **真实 Hub + 双 Machine 跨端协作与三种运行方式集成（Vitest，12 文件 118/118 全部通过）**：
  - `tests/client-hub.integration.test.ts`（28/28）：本机/纯远程/混合路径、Hub 与本机去重（`excludeMachineIds`）、单边断线不改投、并发双端审批仅一次生效、重连去重与增量回放。
  - `tests/client-mind.integration.test.ts` + `tests/client-tasks.integration.test.ts` + `tests/client-dispatch.integration.test.ts`：真实 Hub 承载 Mind 流式回复/中断/重试/回执核对、任务看板跨端同步与单次转入、跨端派发审批竞争（仅一次生效）与全局/单机紧急停止、跨机交接简报与未核实恢复。
  - `tests/cross-machine-handoff.integration.test.ts`（2/2）+ `tests/multi-machine-hub.integration.test.ts`（2/2）：双机跨设备交接、未提交/未推送警告、血缘指针与 `clientActionId` 幂等。
  - `tests/client-runtime.integration.test.ts`（15/15）+ `tests/client-attachments.test.ts`（6/6）+ `packages/client-core/src/dual.test.ts`（5/5）+ `packages/client-core/src/shared-replay.test.ts`（3/3）。
  - `apps/desktop/src/workspace.test.ts`（28/28）+ `apps/desktop/src/preload.test.ts`（9/9，含新增派发审批/紧急停止/交接/助理恢复信任手势校验）+ `apps/desktop/src/desktop/system-controller.test.ts`（11/11）+ `apps/desktop/src/desktop/assistant-controller.test.ts`（8/8）+ `apps/desktop/src/styles-and-copy.test.ts`（2/2）。
- **真实 macOS Developer ID 签名包与打包冒烟（`fnm exec --using=26 pnpm build:koto` + `smoke:package`）**：
  - **通过**：`codesign --verify --deep --strict`、全部 `minos <= 13.5`（`KotoMac` `a7036dc1...`、`Electron Framework` `5c97008b...`、`koto-native.node` `ea5ed23e...`、`node` `8d920e4c...`、`koto-machine-launcher` `64fb550f...`）、N-API 加载（`N-API load and browser enumeration OK 3`）、6 项 Electron Fuses、14 项沙盒拦截与打包态全流程冒烟均通过。
- **Swift / iOS 共享包回归**：
  - `swift test --package-path apple/Packages/KotoDesign`：**131/131 通过**。
  - `swift test --package-path apple/Packages/KotoProtocol`：**24/24 通过**。

### 2. 模拟桥接 / 浏览器 Playwright E2E 验证

- **新版桌面 M5 + M6 + M7 专项 E2E（`browser/koto.spec.ts -g "M5：|M6：|M7："`，6/6 全部通过）**：
  - M7 用例 1：侧栏 `<助理名>` 入口与待审批计数、多机底栏文案、原生菜单 `assistant`/`kanban` 启用、助理气泡与可折叠推理/工具步骤、失效 `koto://` 来源提示、固定上下文（`pin`/`unpin`）、未知发送恢复二次确认（校验 `data-collaboration-target` 与 `data-assistant-action`）、共享 Lexical 输入与发送、任务抽屉「转入小琴」、`koto://kanban/task-1` 深链自动定位详情，以及 `⌘K` 搜索直达助理与任务看板。
  - M7 用例 2：纯远程设备底栏文案、`<助理名>派发` 徽章与跨机交接血缘展示、「跨设备交接」弹窗（未提交/未推送警告、目标选择、简报预览、信任手势确认）、全局紧急停止锁定与解除、派发审批卡片批准与「近期派发」、底栏设备按钮直达「服务连接」，以及「助理」设置页保存显示名（校验 `data-settings-action`）并实时更新侧栏。
- **设计系统与工作台回归（`design-app.spec.ts` 9/9 + `design-workbench.spec.ts` + `design-conversation.spec.ts` 10/10）**：**19/19 全部通过**。

## 用户亲验清单（待用户实机确认）

1. [ ] 在已配对 Hub 的环境中通过侧栏或 `⌘1` 进入 `<助理名>` 主对话，核对中文输入、流式回复、推理步骤折叠与 `@` 跨设备引用；打开任务抽屉及 `⇧⌘K` 全屏看板，核对任务增改、挂起与「转入`<助理名>`」。
2. [ ] 通过 `<助理名>` 向另一台设备派发编码任务，在另一端（桌面端或 iOS 端）审批该派发请求，观察两端结果同步、待审批计数消退及目标设备仅执行一次。
3. [ ] 实机验证本机、纯远程、混合三种运行方式，核对 Hub 与本机路径去重、单边断线不改投、离线冷启可读缓存与编辑草稿、重连恢复后无重复执行。
4. [ ] 实机核对「跨设备交接」（简报预览、未提交/未推送提示、来源与下游跳转）及「紧急停止 / 解除锁定」与「设置 → 助理」配置保存。

## 遗留问题与备注

- 全仓 `pnpm test` 中 3 个历史遗留旧版桌面单测（`system-main.test.ts`、`shell.test.ts`、`onboarding.test.ts`）涉及旧版 `legacy-app.tsx` / jsdom 缺少 `ClipboardEvent` 与 `app.setName` mock，与本次 M7 改动无关（M7 新增及全部 12 组真实多进程 Hub/Machine/client-core 集成测试均 100% 通过）；将在后续 M8/M9 清理旧版残留时统一收口。
- 真实跨物理机 / iOS 联调与用户视觉亲验待用户按上述清单实机体验后在 [#143](https://github.com/youranreus/Koto/issues/143) 记录反馈并确认放行进入 M8（[#144](https://github.com/youranreus/Koto/issues/144)）。
