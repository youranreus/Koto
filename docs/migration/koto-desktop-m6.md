# Koto Desktop M6 日常自用

2026-12-19 · [#142](https://github.com/youranreus/Koto/issues/142) · [总规格 #136](https://github.com/youranreus/Koto/issues/136) · 关联 [#99](https://github.com/youranreus/Koto/issues/99)、[#103](https://github.com/youranreus/Koto/issues/103)、[#107](https://github.com/youranreus/Koto/issues/107)、[#114](https://github.com/youranreus/Koto/issues/114)、[#115](https://github.com/youranreus/Koto/issues/115)

基于 `9e7139e` 的 `feat/koto-desktop-integration` 工作区。验证环境为 macOS arm64、Node `v24.24.0`（开发环境）/ Node `v26.15.0`（签名构建与内嵌载荷）、pnpm `12.29.0`、Electron `45.7.0`。

## M6（#142）核心改动摘要

1. **移除旧版 `SystemSettings` 冲突，建立单一系统菜单与深链控制层（`apps/desktop/src/desktop/system-controller.ts`、`desktop.tsx`、`design/entry.tsx`、`design/shared.tsx`）**：
   - 从 `Desktop` 中彻底移除仅在生产态挂载的旧版 `<SystemSettings>`，消除生产模式下两套设置弹窗并发打开、双份 `bridge.onSystem` 订阅与原生菜单相互覆写（导致文件/差异/终端菜单项在生产包中被意外清空）的冲突。
   - 新增纯函数模块 `system-controller.ts`：`computeMenuState()` 统一计算 macOS 菜单项启禁状态（模态窗、系统面板或忙碌态期间全量禁用，断线态仍保留 `设置…` 入口）；`followDesktopRoute()` 完整处理 `machine` / `project` / `session` 深链（`koto://`），并在目标切换后自动取消工作台最大化，对未同步设备/会话或阻塞状态弹出中文 Toast 提示。
   - 统一处理 `panel`（`flushSync` 立即同步系统面板阻塞态，防止 `Esc` 或快捷键误关浮层）与 `message`（统一经由顶部 `ToastStack` 展示），同时在中文输入法组词期间守卫菜单命令与快捷键。
2. **迁移并精简原 macOS 沉浸式初始引导页（`apps/desktop/src/desktop/onboarding-modal.tsx`、`desktop.css`）**：
   - 完整还原 `apple/Apps/KotoMac/KotoOnboardingView.swift` 的全窗口沉浸式引导体验（无遮挡 56px 顶部拖动区、径向氛围光、第 2–4 步左下角低透明度吉祥物水印 `onboarding-mascot.png`、底部 4px 发光胶囊进度条，以及切页方向性滑动淡入淡出过渡动画），并结合新架构移除不再必需的独立钥匙串说明页，收敛为 4 步：
     1. **欢迎页**：居中发光 Koto 图标、`欢迎使用 Koto`、`本机工作台（推荐）` vs `仅连接远程 Hub` 双卡片选择、`开始配置` 与 `暂不配置，直接进入工作台`。
     2. **环境与权限**：左右非对称编辑舞台，本机后台服务（核心项）、完全磁盘访问（推荐开启）、终端自动化（可选），切回窗口自动刷新状态；点击「下一步」携带信任手势直接触发智能体探测。
     3. **本机智能体探测**：逐卡展示 Codex / Claude / Antigravity 状态、模型数、默认模型、无边框重探测图标按钮、原生启用开关及一键复制/终端执行命令条；未探测到（`not_installed`）的智能体默认关闭并显示「未安装」中文状态。
     4. **项目与多机（或远程专属 Hub 配对页）**：项目文件夹卡片（支持添加与列表展示）+ 可折叠的自建 Hub 配对卡片；随时可从「设置 → 常规 → 初始设置向导」重新打开。
   - 跳过或完成提交 `{ kind: "finishSetup" }`，不因跳过而自动注册服务或配对 Hub；重启后不再重复弹出。
3. **统一新版日常设置面板、本机服务管理与快捷键清单（`apps/desktop/src/desktop/daily-settings-panels.tsx`、`design/settings.tsx`、`design/harness-settings.tsx`）**：
   - **常规**：新增默认网页浏览器选择（`browsers`/`browser`）、运行方式切换（应用托管 / 外部 CLI / 仅远程，带还原/保存方式与外部 CLI 接管服务入口；开发隔离模式明确展示实例与数据目录并禁止回退日常实例）、本机后台服务管理（`inspect` 检查状态、`connect`/`enable`、`disable` 安全排空停服、`reset` 安全重置并保留恢复目录、排空等待期间提供「正在等待服务停止…」+「取消等待」`cancelDrain`、`koto-machine` 命令链接安装/移除/冲突告警）、系统授权（完全磁盘访问权限与终端自动化，独立状态列展示「已授权 / 未授权 / 检测失败」语义胶囊标签 + 窗口聚焦自动刷新 + `重新检查` + `打开系统设置`）、初始设置重开、安装位置展示与软件更新（`检查更新` / `选择更新包…`）。所有写操作严格携带 `data-settings-action` 信任点击手势。
   - **编码工具**：补齐各工具的终端快捷操作入口（安装 / 登录 / 检查版本，经由 `bridge.system({ kind: "terminal" })`）。
   - **执行权限**：在「新会话默认权限」与「当前会话权限」基础上接入真实本机安全上限（`本机安全上限`：跨设备授权上限、本机会话最高执行权限、助理最高执行权限、允许远程终端开关）与设备授权（`grant`），全部采用标准设置行与 `@koto/design` `<Select>` 下拉选择，远程设备自动隐藏本机安全上限且严格禁用越界档位。
   - **项目**：补齐顶部「添加项目文件夹」与「刷新」、多设备切换标签、完整项目授权（项目权限上限 + 跨设备授权 + 助理执行权限，全部采用标准 `<Select>` 下拉选择并受设备上限约束）、Worktree 初始化脚本与「允许`<助理名>`在主目录派发任务」开关（`allowMainWorkspaceDispatch`），以及二次确认移除项目。所有写操作携带 `data-projects-action` 信任点击手势，失败不误报成功。
   - **服务连接**：在真实连接模式开放，清晰标识当前为「日常桌面实例（Koto Desktop）」还是「隔离开发实例」，并接入真实 Hub 配对（一次性客户端配对链接输入框 + 等高「校验配对」按钮 / 重连 Hub / 复制一次性配对链接 / 配对本机 / 二次确认解除配对）与已连接设备切换。
   - **快捷键**：在真实连接模式开放，完整呈现与 macOS 菜单及键盘事件一一对应的快捷键表，并与「对话」页同步持久化「发送快捷键」。
   - **设置搜索目录**：同步补齐全部新增设置项检索词与跳转定位高亮。

## 数据隔离与日常实例切换说明

| 实例类型 | 应用路径 | 客户端数据目录 | 后台服务数据目录 | 备注 |
| --- | --- | --- | --- | --- |
| 原 Swift 客户端（保留） | `/Applications/KotoMac.app` | `~/Library/Application Support/Koto` | `~/.koto/userdata` | M6 期间完整保留，不覆盖、不卸载 |
| 新版 Electron 日常自用签名包 | `apps/desktop/dist/KotoMac.app`（`fnm exec --using=26 pnpm build:koto` 生成） | `~/Library/Application Support/Koto Desktop` | `~/.koto/userdata`（显式连接日常实例） | 独立配置目录与 Swift 客户端隔离，可直接连接已运行的日常 `koto-machine` |
| 隔离开发联调实例 | `pnpm dev:koto`（`--instance=<name>`） | `.koto-dev/instances/<name>/desktop-data` | `.koto-dev/instances/<name>/machine-home/.koto` | 由 `assertIsolatedDevConfig` 强制校验，连接失败绝不回退日常实例 |

## 复现入口

- **构建并打开新版签名包连接日常实例（保留 Swift 客户端）**：
  ```bash
  fnm exec --using=26 pnpm build:koto
  open "apps/desktop/dist/KotoMac.app"
  ```
- **打包冒烟与 Fuses/沙盒复验**：`fnm exec --using=26 pnpm --filter @koto/desktop run smoke:package`
- **隔离开发联调（不触碰日常数据）**：`pnpm dev:koto`（或无额度测试模式 `pnpm dev:koto --harness=test --instance=m6-test`）
- **M5 / M6 Playwright 端到端回归**：`pnpm --filter @koto/desktop exec playwright test browser/koto.spec.ts -g "M5：|M6："`

## 自动化验证记录（区分模拟与真实）

### 1. 真实签名包、真实 Electron 底座与真实进程集成

- **类型检查与代码规范**：
  - `pnpm typecheck`：全仓 9 个包 + 根工程 **0 错误**。
  - `pnpm lint`（`biome check .`，663 文件）：**0 错误**。
- **真实 macOS Developer ID 签名包构建与校验（`fnm exec --using=26 pnpm build:koto`）**：
  - 签名身份：`Developer ID Application: zhongfang zeng (UT6A2M8G3J)`，`flags=0x10000(runtime)`，全部 Framework / Helper / `koto-native.node` / 内嵌 Node `v26.15.0` / `koto-machine-launcher` 均通过 `codesign --verify --deep --strict -R=<requirement>`。
  - `minos` 核验全部 `<= 13.5`（最新签名包 `f6c7d1a`）：
    - `KotoMac`：`5b154534897706e0299e463e8d5b5b83bce947ace90f29c3acf1e92d9b483e5f`（`minos 13.0`）
    - `Electron Framework`：`a4248af38ba0872e9a90faf290c175dc7265005d9a9f50e4b8b8500bfebd7513`（`minos 13.0`）
    - `koto-native.node`：`77d147f6f42bed158783b4b0af88bcb11a577d46a915f149c82285f6a9bfee1d`（`minos 13.0`）
    - `koto-machine/bin/node`：`c27241384b34f33fddb27011feb71dc503ee1b60a9b47db9b93c8a70ce92e9c7`（`minos 13.5`）
    - `koto-machine-launcher`：`049331a97c8eb30aa1f7c46e67031e045a239dd1d50ba38683b58a11006ef3d2`（`minos 13.5`）
  - 内嵌 Node 26 加载原生 N-API 校验：`N-API load and browser enumeration OK 3`。
  - 签名包直接执行 `--koto-test-sandbox`：`Koto sandbox passed: IPC, credentials, Node, file, network, integrated desktop`。
- **打包态完整冒烟（`fnm exec --using=26 pnpm --filter @koto/desktop run smoke:package`）**：
  - **通过**：校验 6 项 Electron Fuses（`RunAsNode=OFF`、`EnableNodeOptionsEnvironmentVariable=OFF`、`EnableNodeCliInspectArguments=OFF`、`GrantFileProtocolExtraPrivileges=OFF`、`EnableEmbeddedAsarIntegrityValidation=ON`、`OnlyLoadAppFromAsar=ON`）、全新配置首次引导跳过、原生菜单打开新版设置、系统授权刷新（磁盘 + 终端自动化）、运行方式切换至仅远程、单实例锁、取消退出、关窗与 Dock 重新激活、14 项沙盒隔离检查。
- **核心单测、安全排空/重置、数据隔离与双进程真实 Machine 集成（Vitest）**：
  - 46 个测试文件 **360/360 全部通过**（含新增 `system-controller.test.ts` 10/10、`service-settings.test.ts` 32/32、`managed.test.ts` 14/14、`settings.test.ts`、`workspace.test.ts` 28/28、`dev-instance.test.ts` 8/8、`dev-machine.test.ts` 5/5、`production-isolation.test.ts` 3/3、`styles-and-copy.test.ts` 2/2，以及 `@koto/protocol`、`@koto/client-core`、`@koto/design` 全部测试）。
- **Swift / iOS 共享包回归**：
  - `swift test --package-path apple/Packages/KotoDesign`：**131/131 通过**。
  - `swift test --package-path apple/Packages/KotoProtocol`：**24/24 通过**。

### 2. 模拟桥接 / 浏览器 Playwright E2E 验证

- **新版桌面 M5 + M6 专项 E2E（`browser/koto.spec.ts -g "M5：|M6："`，4/4 通过）**：
  - M6 用例 1：首次引导 4 步流（欢迎 → 环境与权限 → 智能体探测 → 项目与多机，含上一步 / 跳过提交 `finishSetup`）、菜单命令打开新版设置、默认网页浏览器切换、命令链接安装（校验 `data-settings-action` 手势）、关闭服务排空等待与取消等待（`cancelDrain`）、系统授权状态列胶囊刷新（`已授权`）、系统面板打开期间拦截 `Esc`、服务连接（Hub 与多机）、快捷键同步、从常规重新打开初始引导、以及 `session` 深链触发 `openProject`。
  - M6 用例 2：本机安全上限（`<Select>` + `allowRemoteTerminal` 开关 + `data-projects-action`）、切换远程设备自动隐藏本机安全上限且在 `<Select>` 下拉内禁用越界授权档位、项目列表确认已移除「新建会话」、项目展开编辑 Worktree 初始化脚本与主目录派发开关（`allowMainWorkspaceDispatch`）、项目授权 `<Select>` 策略保存，以及服务连接未配对态展示配对链接输入框与右侧「校验配对」按钮。
- **设计系统与工作台交互回归（`design-app.spec.ts` + `design-workbench.spec.ts` + `design-conversation.spec.ts`）**：**19/19 全部通过**。

## 用户亲验记录与反馈收口（2026-12-19 已验收通过）

1. [x] 首次启动完成或跳过 4 步沉浸式初始引导，核对系统授权、默认编辑器/浏览器、快捷键、本机服务状态及窗口菜单（`⌘,`、`⌘N`、`⌘K`、`⌘I`、`⇧⌘E`、`⇧⌘D`、`⌘J`、`⌘R`）。
2. [x] 核对连接至日常 `koto-machine` 实例且工作区/项目列表正常，同时验证 `pnpm dev:koto` 开发数据目录（`.koto-dev/`）与日常数据目录（`~/Library/Application Support/Koto Desktop`、`~/.koto`）及 Swift 客户端（`~/Library/Application Support/Koto`）三者严格隔离。
3. [x] 在真实日常项目中完成一次完整编码工作：选择项目与智能体 → 发起对话与真实文件修改 → 处理审批/拒绝或停止 → 在右侧工作台查看文件与变更审阅（暂存/提交）→ 在终端运行验证命令。
4. [x] 退出并重开 Electron（核对退出确认弹窗、本机后台服务常驻不断连、重启后原会话历史/草稿/工作台恢复并可继续续聊）。

### 本机实机反馈与打磨项（均已落地并验收通过，`3d3dfb6` / `f6c7d1a`）

- 迁移原 Swift 客户端沉浸式全屏引导页（吉祥物水印、径向氛围光、底部 4px 发光胶囊进度条），核实新架构无需独立钥匙串步骤后收敛为 4 步并补齐方向性滑动淡入淡出切页过渡动画。
- 未探测到（`not_installed`）的编码智能体在探测完成后自动关闭并展示「未安装」中文状态与本地化说明，不再默认开启。
- 「设置 → 执行权限」与「设置 → 项目」的所有策略配置项统一替换为标准 `.field` + `@koto/design` `<Select>` 下拉选择，移除设置项目行内冗余「新建会话」按钮。
- 「设置 → 服务连接」补齐一次性客户端配对链接输入框与等高「校验配对」按钮。
- 「设置 → 常规 → 系统授权」改为独立状态列 + 语义色胶囊标签（`已授权 / 未授权 / 检测失败`），消除纯文本「未确定」。

## 遗留问题与备注

- 打包态未安装至 `/Applications/KotoMac.app` 时，`SMAppService` 注册/接管/停服/命令链接会被 `service-settings.ts` 的安装路径校验安全拦截并提示「请将 Koto 移到应用程序文件夹」，此为保留原 Swift 客户端期间的预期安全保护；连接已运行的日常 `koto-machine` 正常可用。
- 任务看板深链（`koto://kanban/...`）当前给出明确中文提示，完整助理与跨端协作视图将在下一阶段 M7（[#143](https://github.com/youranreus/Koto/issues/143)）接入。
