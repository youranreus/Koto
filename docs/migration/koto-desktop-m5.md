# Koto Desktop M5 编码工作台

2026-12-18 · [#141](https://github.com/youranreus/Koto/issues/141) · [总规格 #136](https://github.com/youranreus/Koto/issues/136) · 关联 [#111](https://github.com/youranreus/Koto/issues/111)、[#112](https://github.com/youranreus/Koto/issues/112)、[#113](https://github.com/youranreus/Koto/issues/113)、[#115](https://github.com/youranreus/Koto/issues/115)、[#134](https://github.com/youranreus/Koto/issues/134)

基于 `5121c76` 的 `feat/koto-desktop-integration` 工作区。验证环境为 macOS arm64、Node `v24.24.0`、pnpm `12.29.0`、Electron `45.7.0`。

## M5（#141）核心改动摘要

1. **新版桌面工作台外壳与持久化控制层（`apps/desktop/src/desktop/workbench-controller.ts`、`live-workbench-panel.tsx`、`desktop.tsx`、`design/entry.tsx`）**：
   - 解除 `entry.tsx` 在真实模式下对顶栏工作台开关和右侧 `<aside aria-label="工作台">` 的禁用门控，在保持 `#134` 已验收视觉外壳（40px 页签栏、居中 5:4 工具卡片空状态、斜体临时预览/双击与拖动固定、同名文件副路径消歧、中键关闭、右键批量关闭始终保留终端、最大化与分割线拖动）的基础上接入真实 `DesktopBridge`。
   - 建立 `workbench-controller.ts` 纯函数状态适配层，直接持久化至 `LayoutStore`（`bridge.local({ kind: "layout", targetKey, scope, layout })`）：重启后按会话 `scope`（含 `machineId / projectId / sessionId / cwd` 摘要）恢复固定页签顺序、选中项、宽度、目录展开状态、阅读位置与审阅进度，自动丢弃未固定的临时斜体预览与 HTML 临时页签，不破坏 `parseLayout()` 严格校验。
   - 补齐真实模式快捷键（`⇧⌘E` 文件、`⇧⌘D` / `⇧⌘G` 变更审阅、`⌘J` 终端、`Esc` 收起工作台且终端聚焦时不误关）与 macOS 原生菜单同步（`bridge.system({ kind: "menu" })`，联动 `files` / `diff` / `terminal` / `refresh` / `settings` / `info` / `search` / `newSession`）。
   - 贯通对话流联动：消息中的文件路径链接（`path:line`、`file:`、`codeBlock` 文件头、工具活动行）直接定位打开工作台文件页签；回合变更摘要卡启用「变更审阅」直达 Diff 页签；HTML 代码块在真实模式启用「预览 HTML」（右侧独立 `<iframe sandbox="allow-scripts">` 隔离页签，支持刷新/停止/源码切换）。
2. **文件树、检索、全文阅读与隔离预览（`apps/desktop/src/desktop/live-workbench-files.tsx`、`source-view.ts`、`file-reader.tsx`、`apps/machine/src/project-reader.ts`）**：
   - 接入 `bridge.files`：`list` 懒加载目录树（默认过滤 `.git`、`.svn`、`.hg`、`.DS_Store`、`Thumbs.db` 等 VCS/系统元数据项）、`search` 支持文件名与区分大小写内容检索、`read` 自动经 `koto-preview://` + `decodeSource` 解码超 256 KiB 分块全文并支持切换/卸载时 `cancelRead` 取消。
   - 复用并增强 `FileReaderPane`（CodeMirror 6 Shadow DOM 只读源码视图，新增 `Compartment` 实时切换 `行号` 与 `自动换行`、`转到行…`、`⌘F` 全文查找、保留原换行符的选区引用）、Markdown 预览统一接入对话同款 `RichMarkdown` 并移除多余外框、`StaticVector`（被动 SVG 白名单净化）与 `BinaryReader`（图片与沙箱 PDF 画布）。
   - 保留 479/480px 浮层/停靠目录边界与 `...` 选项菜单（`添加到对话`、`复制路径`、`复制相对路径`、本地已加载文件的 `在 Finder 中显示` / `用外部编辑器打开`、`行号`、`自动换行`、`转到行…`）；选区引用与路径引用均保留原输入框草稿。
3. **连续差异审阅与安全 Git 操作（`apps/desktop/src/desktop/live-workbench-diff.tsx`、`live-workbench-panel.tsx`）**：
   - 以 1:1 对齐 `#134` 已验收视觉规格的方式重建真实差异审阅组件（44px 极简工具栏：`[± 未提交 +N -M ⌄]` + `[分支 ⌄]` + `[...]` + `[sidebar]`；36px 吸顶文件头仅保留悬停折叠/路径/统计/复制/已创建/丢弃/暂存复选；右侧变更文件树仅保留搜索框、统计、目录分组、暂存复选与状态徽章，去除历史原型多余次级工具栏与图标按钮），底层完整接入 `bridge.diff`（`summary` / `patch` / `validate` / `file` / `commit` / `close`）与 `@pierre/diffs` 连续虚拟化审阅引擎。
   - 全部写入操作（暂存、取消暂存、确认丢弃、提交与推送）严格以真实 `<button>` 携带 `data-git-action={gitGesture(...)}` 通过 `preload.ts` 信任点击手势校验；只读分支比较、无有效 `git-review-v2` 版本、确认期间文件改版与子模块丢弃均禁止写入；审阅进度按 `{ path, scope, version }` 持久化并在版本变化时自动失效。
   - 选区引用统一回写至输入框并保留原草稿，旧侧行引用附带 `(old)` 标记。
4. **右侧多终端、Run Actions 与会话恢复（`apps/desktop/src/desktop/live-workbench-terminal.tsx`、`live-workbench-panel.tsx`、`terminal-dock.tsx`、`desktop.tsx`）**：
   - 在 `ConnectedWindow` 外层挂载 `TerminalProvider`，以右侧工作台多页签承载真实 PTY（严格遵循 `#134` 无底部抽屉设计与极简终端工具栏：仅保留 `[重命名] [清屏] [运行操作]`，工作目录以 `data-terminal-cwd` 与提示承载不挤占顶栏），复用 `TerminalEmulator`（xterm.js v6 + 后台常驻宿主池 + 流控回执 `desktop:terminal-consumed`）。
   - 全部终端控制与输入严格携带 `data-terminal-action` / `data-terminal-aux-action` / `data-terminal-input` 手势鉴权属性；集成 `TerminalRunActionsPopover`（项目脚本与自定义运行操作）、支持行内重命名、清屏、报错路径跳转文件页签、断线重连/进程退出手动重启（不自动重跑旧命令）。
   - 文件页签批量关闭始终保留存活终端；重启恢复原终端实例；会话标记完成后按 `#113` 规则释放终端资源。
5. **实机验收精修与全局交互补齐（`session-info-popover.tsx`、`message-scroller-rail.tsx`、`packages/design/src/feedback.tsx`、`form-controls.module.css`、`style.css`）**：
   - **细节抛光**：修复全仓 `Switch` 开关开启态滑块行程与右对齐、页签关闭按钮固定占位防 hover 宽度抖动、文件启动器「文件名 / 内容」切换不换行、默认文件图标统一替换为 `file-text`。
   - **会话信息浮层面板**：点击顶栏 `i` 打开贴右侧浮层，严格聚焦 3 项核心信息（运行机器名、带真实编辑器 Logo 与独立浮窗下拉的外部打开按钮、本机实时 CPU / 内存 / 磁盘条），单像素清晰外环；窗口留白充足时常驻不因点外部消失，空间不足或遮挡正文时自动切换为可点击外部关闭模式；主进程补齐 `kind: "directory"` 目录打开与 `kind: "metrics"` 指标采样。
   - **全应用统一顶部悬浮 Toast 栈**：重构 `@koto/design` `ToastStack` 并新增 `useToastQueue`，以顶部居中向下堆叠的紧凑胶囊/卡片浮层（悬停向下展开并暂停自动消失、支持滑动关闭）统一替代工作台、外链、会话信息面板、设置与系统通知（移除所有占文档流的 `.inlineToast` 与 `infoNotice`）。
   - **消息列表左侧导航条**：新增 `MessageScrollerRail`，在编码与助理会话（≥2 轮）左侧提供波浪放大刻度、滚动位置同步、悬停浮层预览卡与点击平滑跳转，并在打开右侧工作台收窄时自动留出安全内边距避免与正文重叠。

## 规格边界与明确决策

1. **差异比较范围**：真实模式展示后端已完整支持的工作区三范围（`全部未提交` / `未暂存` / `已暂存`）与只读分支比较（`baseRef`）及提交/推送，隐藏尚无后端 RPC 的模拟项（按单条提交筛选、智能体上一轮独立补丁），符合 `#136`「未接入能力隐藏或禁用」约定。
2. **终端停靠位置**：遵循已验收 `#134` 交互规范，所有多终端实例统一停靠于右侧工作台多页签，不提供底部抽屉。

## 复现入口

- **真实智能体与真实工作台实机亲验**：运行 `pnpm dev:koto`，在真实 Git 项目中打开右侧工作台，依次体验文件树/搜索/全文阅读/Markdown 与 SVG 预览/引用回输入框、差异三范围/只读分支比较/暂存/丢弃确认/提交、右侧多终端实际目录输出/Run Actions/重启恢复与跨会话隔离。
- **隔离测试智能体模式（无额度消耗）**：`pnpm dev:koto --harness=test --instance=m5-test`。
- **真实双进程自动化集成（真实磁盘 / Git / PTY / SQLite）**：`pnpm --filter @koto/desktop exec vitest run dev/dev-machine.test.ts`。
- **独立打包沙箱与集成冒烟**：`pnpm --filter @koto/desktop run smoke`。

## 自动化验证记录（区分模拟与真实）

### 1. 真实执行与真实 Electron 底座验证

- **类型检查与构建**：
  - `pnpm typecheck`：全仓 9 个包 + 根工程 **0 错误**。
  - `pnpm exec biome check`（全部 14 个本次新增与改动文件）：**0 错误**。
  - `pnpm --filter @koto/desktop build`：构建通过。
- **真实 Electron 进程沙箱与集成冒烟**（`pnpm --filter @koto/desktop run smoke`）：
  - **通过**：验证原生菜单状态、取消退出、关闭重激活、14/14 沙箱检查（`window.koto` 12 个导出键完整、`gitDenied` / `fileDenied` / `completionDenied` / `localDenied` / `illegal` / `evalBlocked` / `file:` & `https:` CSP 拦截、`node: false` 与新版集成桌面渲染）。
- **双进程真实 Machine + DesktopWorkspace 集成测试**（`dev/dev-machine.test.ts`，**5/5 通过**，含新增 M5 专项用例）：
  - **真实文件（#111）**：真实磁盘目录列举、区分大小写内容检索（`NeedleUpper` 命中第 1 行、不误中 `needlelower`）、950 行文件（覆盖 926 行跨 400 分块）、单行 >64 KiB 长行、>2.25 MiB 文本经 `PreviewStore` (`koto-preview://`) + `decodeSource` 完整还原、SVG 源码与魔数校验 PDF（`application/pdf`）。
  - **真实 Git 差异与安全操作（#112）**：真实双分支仓库只读分支比较（`baseRef`）写入直接抛出 `此视图仅供阅读` 拒绝；确认期间改盘后旧 `reviewId` 丢弃被拒绝且磁盘内容未丢失；fresh summary 下暂存 / 取消暂存 / 确认丢弃均与 `git status --porcelain` 与磁盘内容逐项一致；提交未跟踪文件后 `git log -1` 一致。
  - **真实多 PTY 与重启恢复（#113 / #115）**：同会话创建 2 个真实 PTY，分别核对 `pwd` 输出等于真实仓库路径与各自独立输出互不串写；持久化含 420 行阅读位置、审阅标记与双终端的 `WorkspaceLayout` 后关闭并重建 `DesktopWorkspace`（模拟 Electron 重启），验证原布局、阅读行号、审阅标记与原有 2 个 PTY 实例 ID 完整恢复且未新建重复终端；标记会话完成后终端全部释放。
- **桌面核心单测与共享包/Swift 回归**：
  - `@koto/desktop` 核心与安全套件（`workbench-controller.test.ts` 7/7、`styles-and-copy.test.ts` 2/2、`layout.test.ts` 5/5、`file-tabs.test.ts` 6/6、`file-access.test.ts` 3/3、`diff-access.test.ts` 12/12、`terminal-dock.test.ts` 1/1、`terminal-preload.test.ts` 10/10、`preload.test.ts` 8/8、`access.test.ts` 7/7、`dev-machine.test.ts` 5/5）：**11/11 文件（66/66 用例）通过**。
  - `@koto/protocol`、`@koto/client-core`、`@koto/design` 全量测试：**全部通过**。
  - Swift 包回归：`KotoDesign` **131/131 通过**、`KotoProtocol` **24/24 通过**。

### 2. 模拟桥接 / 浏览器 Playwright E2E 验证

- **新版桌面真实模式工作台 E2E**（`apps/desktop/browser/koto.spec.ts -g "M5："`，**2/2 通过**）：
  - 文件流：顶栏开关与 5:4 空态卡片、懒加载目录树、单击斜体临时预览与双击固定不产生重复页签、同名文件 `chart/index.ts` 与 `cache/index.ts` 副路径消歧、区分大小写内容检索、Markdown 预览/源码切换、`...` 菜单「添加到对话」保留原有草稿、对话文件链接定位、HTML 代码块右侧隔离沙箱预览与停止卸载、479/480px 目录浮层/停靠边界。
  - 差异与终端流：`⇧⌘D` 打开审阅、`data-git-action` 暂存与确认丢弃弹窗、只读分支比较隐藏全部写操作、右侧多终端展示实际目录与 Run Actions 列表、终端聚焦按 `Esc` 不误关工作台、`关闭全部` 保留双终端。
- **既有设计系统与工作台交互回归**（`design-app.spec.ts` + `design-workbench.spec.ts` + `design-conversation.spec.ts`）：**19/19 全部通过**。

## #115 对照检查摘要

| 对照维度 | 验收项 | 本阶段验证方式与结论 |
| --- | --- | --- |
| 文件浏览与全文阅读（#111） | 目录树、文件名/区分大小写内容检索、926 行/>64 KiB/>2 MiB 分块、SVG/PDF/Markdown 隔离、独立历史与阅读位置恢复、引用保留草稿 | 双进程真实磁盘测试 + Playwright E2E + `workbench-controller` 单测全过 |
| 连续差异审阅与 Git 操作（#112） | 三范围 + 只读分支比较、连续单/双栏、吸顶、变更树、按版本恢复进度、暂存/取消/确认丢弃/提交推送、只读与改版禁写 | 双进程真实 Git 测试 + Playwright E2E（含 `data-git-action` 核验）全过 |
| 多终端与恢复（#113 / #115） | 右侧多 PTY 独立输入输出、Run Actions、报错跳转、重启仅连原实例、批关文件不杀终端、会话完成释放 | 双进程真实 PTY 重启恢复测试 + `terminal-preload`/`terminal-dock` 鉴权测试 + Playwright E2E 全过 |
| 打包沙箱与跨端回归 | Electron 14 项沙箱隔离、样式零裸色值、`KotoDesign`/`KotoProtocol` Swift 套件 | `pnpm --filter @koto/desktop run smoke`、`styles-and-copy.test.ts` 与 Swift 测试全过 |

## 实机验收结论与后续方向

- **用户实机验收**：已通过。
- **既有基线说明（非 M5 引入）**：
  - `browser/koto.spec.ts:2824`（M4 某旧按钮断言 `立即补充`，已在 M4 验收后按用户反馈合并至圆形发送/回复按钮）与历史 jsdom 用例（`onboarding.test.ts`、`shell.test.ts`、`system-main.test.ts`、`update-macos.test.ts`）为本次改动前基线即存在的已知状态。
- **后续方向**：按 `#136` 阶段交付约定，所有提交保留在 `feat/koto-desktop-integration` 分支，暂不合入 `master`，继续推进 M6 日常自用（[#142](https://github.com/youranreus/Koto/issues/142)）。
